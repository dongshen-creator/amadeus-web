/* Problem-agnostic deterministic dynamic assembler: synthesizes minimum-node DAG from trusted catalog and gates via compile(). */
import type {
  AtomicNodeIR,
  Budget,
  CompileContext,
  CompileResult,
  ComponentDecl,
  Edge,
  Id,
  InputPort,
  OutputPort,
  PipelineIR,
  PortExport,
  RejectReason,
  SessionDeliveryMode,
  SessionRelation,
  Version,
  WorkspaceRelation,
} from './ir.ts'
import { compile } from './compile.ts'
import { isSubSchema } from './schema.ts'

export interface ObserveBranchConstraint {
  readonly capabilityId: Id
  readonly fromEventType?: Id
}

export interface WorkspaceRelationConstraint {
  readonly relationId?: Id
  readonly capabilityId: Id
  readonly taskScope: Id
  readonly readFields: readonly Id[]
  readonly writeKinds: readonly Id[]
  readonly writeFields: readonly Id[]
  readonly maxReadBytes?: number
  readonly maxWriteBytes?: number
}

export interface SessionRelationConstraint {
  readonly relationId?: Id
  readonly fromCapabilityId: Id
  readonly toCapabilityId?: Id
  readonly toSessionId?: Id
  readonly toGeneration?: number
  readonly delivery: SessionDeliveryMode
  readonly messageKinds: readonly Id[]
  readonly fields: readonly Id[]
  readonly maxPayloadBytes?: number
  readonly maxMessages?: number
  readonly maxHops?: number
  readonly ttlMs?: number
}

export interface TaskConstraints {
  readonly goalId: Id
  readonly targetPipelineId: Id
  readonly targetVersion: Version
  readonly requiredInputEventType?: Id
  readonly requiredOutputEventType?: Id
  readonly requiredOutputScope?: Id
  readonly preferredInputCapabilityId?: Id
  readonly preferredOutputCapabilityId?: Id
  readonly requiredCapabilities?: readonly Id[]
  readonly excludeCapabilities?: readonly Id[]
  readonly requiredEventTypes?: readonly Id[]
  readonly observeBranches?: readonly ObserveBranchConstraint[]
  readonly workspaceRelations?: readonly WorkspaceRelationConstraint[]
  readonly sessionRelations?: readonly SessionRelationConstraint[]
  readonly directBypass?: boolean
  readonly maxSteps?: number
  readonly maxWallMs?: number
  readonly maxTokens?: number
  readonly createdBy: 'model' | 'user' | 'config'
}

export type AssembleResult =
  | {
      readonly ok: true
      readonly pipeline: PipelineIR
      readonly compiled: Extract<CompileResult, { readonly ok: true }>
      readonly selectedCapabilities: readonly Id[]
      readonly catalogDigest: string
    }
  | {
      readonly ok: false
      readonly stage: 'assemble' | 'compile'
      readonly code: 'no-valid-topology' | 'missing-capability' | 'compile-rejected'
      readonly message: string
      readonly compileReasons: readonly RejectReason[]
    }

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const isAuthorizedComponent = (component: ComponentDecl, context: CompileContext): boolean => {
  if (component.expiresAt <= context.nowMs) return false
  const capGranted = context.grants.capabilityRefs.some(
    (ref) => ref.id === component.capabilityId && ref.version === component.version,
  )
  if (!capGranted) return false
  if (component.category === 'input-channel') {
    const srcExists = context.catalog.sources.some(
      (s) => s.sourceId === component.sourceId && s.expiresAt > context.nowMs,
    )
    if (!srcExists || !context.grants.sourceIds.includes(component.sourceId)) return false
  }
  if (component.category === 'output-channel') {
    if (!context.grants.outputScopes.includes(component.audienceScope)) return false
  }
  return true
}

const portsCompatible = (from: OutputPort, to: InputPort): boolean =>
  from.eventType === to.eventType &&
  from.classification === to.classification &&
  isSubSchema(from.schema, to.schema)

interface LinkChoice {
  readonly fromPort: OutputPort
  readonly toPort: InputPort
}

const findLink = (from: ComponentDecl, to: ComponentDecl): LinkChoice | undefined => {
  const fromPorts = [...from.outputs].sort((a, b) => compareStr(a.name, b.name))
  const toPorts = [...to.inputs].sort((a, b) => compareStr(a.name, b.name))
  for (const out of fromPorts) {
    for (const inp of toPorts) {
      if (portsCompatible(out, inp)) return { fromPort: out, toPort: inp }
    }
  }
  return undefined
}

const computeCatalogDigest = (components: readonly ComponentDecl[]): string => {
  const entries = [...components]
    .map((c) => `${c.category}:${c.capabilityId}@${c.version}`)
    .sort(compareStr)
  return entries.join('|')
}

interface SearchState {
  readonly chain: readonly ComponentDecl[]
  readonly links: readonly LinkChoice[]
}

const chainKey = (chain: readonly ComponentDecl[]): string =>
  chain.map((c) => `${c.capabilityId}@${c.version}`).join('->')

const satisfiesGoal = (
  chain: readonly ComponentDecl[],
  links: readonly LinkChoice[],
  constraints: TaskConstraints,
): boolean => {
  if (chain.length === 0) return false
  const caps = new Set(chain.map((c) => c.capabilityId))
  if (constraints.requiredCapabilities !== undefined) {
    for (const req of constraints.requiredCapabilities) {
      if (!caps.has(req)) return false
    }
  }
  if (constraints.requiredEventTypes !== undefined) {
    const produced = new Set<string>()
    for (const c of chain) {
      for (const p of c.outputs) produced.add(p.eventType)
    }
    for (const link of links) {
      produced.add(link.fromPort.eventType)
      produced.add(link.toPort.eventType)
    }
    for (const evt of constraints.requiredEventTypes) {
      if (!produced.has(evt)) return false
    }
  }
  const last = chain[chain.length - 1]!
  if (
    constraints.preferredOutputCapabilityId !== undefined &&
    last.capabilityId !== constraints.preferredOutputCapabilityId
  ) {
    return false
  }
  const lastLink = links.length > 0 ? links[links.length - 1] : undefined
  const outputChannelCarriesEvent = (eventType: Id): boolean =>
    lastLink !== undefined
      ? lastLink.toPort.eventType === eventType
      : last.inputs.some((p) => p.eventType === eventType)

  if (constraints.requiredOutputScope !== undefined) {
    if (last.category !== 'output-channel' || last.audienceScope !== constraints.requiredOutputScope) return false
    if (
      constraints.requiredOutputEventType !== undefined &&
      !outputChannelCarriesEvent(constraints.requiredOutputEventType)
    ) {
      return false
    }
    return true
  }
  if (constraints.requiredOutputEventType !== undefined) {
    return (
      last.outputs.some((p) => p.eventType === constraints.requiredOutputEventType) ||
      (last.category === 'output-channel' && outputChannelCarriesEvent(constraints.requiredOutputEventType))
    )
  }
  return true
}

const clampBudget = (declared: Budget, cap: Budget): Budget => ({
  maxSteps: Math.min(declared.maxSteps, cap.maxSteps),
  maxWallMs: Math.min(declared.maxWallMs, cap.maxWallMs),
  maxTokens: Math.min(declared.maxTokens, cap.maxTokens),
})

export function assemblePipeline(
  constraints: TaskConstraints,
  context: CompileContext,
): AssembleResult {
  const allAuthorized = [...context.catalog.components]
    .filter((c) => isAuthorizedComponent(c, context))
    .sort((a, b) => compareStr(a.capabilityId, b.capabilityId) || compareStr(a.version, b.version))

  const excludedSet = new Set(constraints.excludeCapabilities ?? [])
  const authorized = allAuthorized.filter((c) => !excludedSet.has(c.capabilityId))

  if (constraints.requiredCapabilities !== undefined) {
    for (const req of constraints.requiredCapabilities) {
      if (!authorized.some((c) => c.capabilityId === req)) {
        return {
          ok: false,
          stage: 'assemble',
          code: 'missing-capability',
          message: `required capability not authorized or absent: ${req}`,
          compileReasons: [],
        }
      }
    }
  }

  /* Deterministic BFS: minimum node count first, stable lexicographic tie-break. */
  const maxDepth = Math.min(context.limits.maxAtomicNodes, 8)
  const starts = authorized.filter((c) => {
    if (
      constraints.preferredInputCapabilityId !== undefined &&
      c.capabilityId !== constraints.preferredInputCapabilityId
    ) {
      return false
    }
    if (constraints.requiredInputEventType !== undefined) {
      return (
        (c.category === 'input-channel' && c.outputs.some((p) => p.eventType === constraints.requiredInputEventType)) ||
        (c.inputs.length === 0 && c.outputs.some((p) => p.eventType === constraints.requiredInputEventType))
      )
    }
    return c.inputs.every((p) => !p.required)
  })

  const queue: SearchState[] = starts.map((c) => ({ chain: [c], links: [] }))
  const visited = new Set<string>(starts.map((c) => chainKey([c])))
  let winning: SearchState | undefined

  while (queue.length > 0) {
    const current = queue.shift()!
    if (satisfiesGoal(current.chain, current.links, constraints)) {
      winning = current
      break
    }
    if (current.chain.length >= maxDepth) continue

    const tail = current.chain[current.chain.length - 1]!
    const usedIds = new Set(current.chain.map((c) => c.componentId))
    for (const next of authorized) {
      if (usedIds.has(next.componentId)) continue
      const link = findLink(tail, next)
      if (link === undefined) continue
      const nextChain = [...current.chain, next]
      const key = chainKey(nextChain)
      if (visited.has(key)) continue
      visited.add(key)
      queue.push({ chain: nextChain, links: [...current.links, link] })
    }
  }

  if (winning === undefined) {
    return {
      ok: false,
      stage: 'assemble',
      code: 'no-valid-topology',
      message: `no authorized component path satisfies goal ${constraints.goalId}`,
      compileReasons: [],
    }
  }

  /* Resolve optional parallel observeBranches (multi-branch fan-out DAG) against allAuthorized catalog. */
  const extraBranches: {
    readonly comp: ComponentDecl
    readonly upstreamIndex: number
    readonly link: LinkChoice
  }[] = []
  const primaryCompIds = new Set(winning.chain.map((c) => c.componentId))
  for (const branch of constraints.observeBranches ?? []) {
    const branchComp = allAuthorized.find(
      (c) => c.capabilityId === branch.capabilityId && !primaryCompIds.has(c.componentId),
    )
    if (branchComp === undefined) {
      return {
        ok: false,
        stage: 'assemble',
        code: 'missing-capability',
        message: `observe branch capability not authorized or absent: ${branch.capabilityId}`,
        compileReasons: [],
      }
    }
    let matchedUpstream = -1
    let matchedLink: LinkChoice | undefined
    for (let u = 0; u < winning.chain.length; u += 1) {
      const upstreamComp = winning.chain[u]!
      if (
        branch.fromEventType !== undefined &&
        !upstreamComp.outputs.some((p) => p.eventType === branch.fromEventType)
      ) {
        continue
      }
      const candidateLink = findLink(upstreamComp, branchComp)
      if (
        candidateLink !== undefined &&
        (branch.fromEventType === undefined || candidateLink.fromPort.eventType === branch.fromEventType)
      ) {
        matchedUpstream = u
        matchedLink = candidateLink
        break
      }
    }
    if (matchedUpstream < 0 || matchedLink === undefined) {
      return {
        ok: false,
        stage: 'assemble',
        code: 'no-valid-topology',
        message: `cannot link observe branch ${branch.capabilityId} from primary pipeline`,
        compileReasons: [],
      }
    }
    primaryCompIds.add(branchComp.componentId)
    extraBranches.push({ comp: branchComp, upstreamIndex: matchedUpstream, link: matchedLink })
  }

  /* Materialize PipelineIR strictly within context.budgetCaps.run. */
  const runCap: Budget = {
    maxSteps: Math.min(constraints.maxSteps ?? context.budgetCaps.run.maxSteps, context.budgetCaps.run.maxSteps),
    maxWallMs: Math.min(constraints.maxWallMs ?? context.budgetCaps.run.maxWallMs, context.budgetCaps.run.maxWallMs),
    maxTokens: Math.min(constraints.maxTokens ?? context.budgetCaps.run.maxTokens, context.budgetCaps.run.maxTokens),
  }

  const allSelectedComps = [...winning.chain, ...extraBranches.map((b) => b.comp)]
  const nodeCount = allSelectedComps.length
  const perNodeCap: Budget = {
    maxSteps: Math.max(1, Math.floor(runCap.maxSteps / nodeCount)),
    maxWallMs: Math.max(1, Math.floor(runCap.maxWallMs / nodeCount)),
    maxTokens: Math.floor(runCap.maxTokens / nodeCount),
  }

  const nodes: AtomicNodeIR[] = []
  const edges: Edge[] = []
  const portsIn: InputPort[] = []
  const portsOut: OutputPort[] = []
  const exportsList: PortExport[] = []
  const capToNodeId = new Map<Id, Id>()
  let sumSteps = 0
  let sumWall = 0
  let sumTokens = 0

  for (let i = 0; i < winning.chain.length; i += 1) {
    const comp = winning.chain[i]!
    const nodeId = `n${i}-${comp.componentId.replace(/[^A-Za-z0-9._-]/g, '-')}`
    const nodeBudget = clampBudget(comp.budget, perNodeCap)
    sumSteps += nodeBudget.maxSteps
    sumWall += nodeBudget.maxWallMs
    sumTokens += nodeBudget.maxTokens
    const activation = comp.activations.includes('finite') ? 'finite' : comp.activations[0]!

    nodes.push({
      kind: 'atomic',
      nodeId,
      capabilityId: comp.capabilityId,
      capabilityVersion: comp.version,
      inputs: comp.inputs,
      outputs: comp.outputs,
      activation,
      sourceBinding: null,
      budget: nodeBudget,
      retry: null,
      revision: 1,
    })
    capToNodeId.set(comp.capabilityId, nodeId)

    if (i > 0) {
      const link = winning.links[i - 1]!
      edges.push({
        relation: 'data',
        from: { nodeId: nodes[i - 1]!.nodeId, port: link.fromPort.name },
        to: { nodeId, port: link.toPort.name },
        window: 1,
      })
    }
  }

  for (let b = 0; b < extraBranches.length; b += 1) {
    const branch = extraBranches[b]!
    const comp = branch.comp
    const nodeId = `b${b}-${comp.componentId.replace(/[^A-Za-z0-9._-]/g, '-')}`
    const nodeBudget = clampBudget(comp.budget, perNodeCap)
    sumSteps += nodeBudget.maxSteps
    sumWall += nodeBudget.maxWallMs
    sumTokens += nodeBudget.maxTokens
    const activation = comp.activations.includes('finite') ? 'finite' : comp.activations[0]!

    nodes.push({
      kind: 'atomic',
      nodeId,
      capabilityId: comp.capabilityId,
      capabilityVersion: comp.version,
      inputs: comp.inputs,
      outputs: comp.outputs,
      activation,
      sourceBinding: null,
      budget: nodeBudget,
      retry: null,
      revision: 1,
    })
    capToNodeId.set(comp.capabilityId, nodeId)
    edges.push({
      relation: 'data',
      from: { nodeId: nodes[branch.upstreamIndex]!.nodeId, port: branch.link.fromPort.name },
      to: { nodeId, port: branch.link.toPort.name },
      window: 1,
    })
  }

  /* Export any unconnected required input of the first node and terminal outputs of the primary tail node. */
  const firstNode = nodes[0]!
  for (const inp of firstNode.inputs) {
    if (inp.required) {
      portsIn.push(inp)
      exportsList.push({ direction: 'in', port: inp.name, nodeId: firstNode.nodeId, nodePort: inp.name })
    }
  }
  const lastPrimaryNode = nodes[winning.chain.length - 1]!
  for (const out of lastPrimaryNode.outputs) {
    portsOut.push(out)
    exportsList.push({ direction: 'out', port: out.name, nodeId: lastPrimaryNode.nodeId, nodePort: out.name })
  }

  const minExpiresAt = Math.min(
    context.grants.expiresAt,
    ...allSelectedComps.map((c) => c.expiresAt),
  )

  const workspaceRelations: WorkspaceRelation[] = []
  for (let i = 0; i < (constraints.workspaceRelations ?? []).length; i += 1) {
    const spec = constraints.workspaceRelations![i]!
    const targetNodeId = capToNodeId.get(spec.capabilityId)
    if (targetNodeId === undefined) continue
    workspaceRelations.push({
      relationId: spec.relationId ?? `ws-rel-${i}-${targetNodeId}`.slice(0, 96),
      relation: 'workspace',
      node: { nodePath: targetNodeId },
      readScope: {
        subjectId: context.grants.principalId,
        taskScope: spec.taskScope,
        fields: spec.readFields,
        maxBytes: Math.min(spec.maxReadBytes ?? 4096, context.limits.maxFrameBytes),
      },
      writeCandidate: {
        kinds: spec.writeKinds,
        fields: spec.writeFields,
        maxBytes: Math.min(spec.maxWriteBytes ?? 4096, context.limits.maxEnvelopeBytes),
      },
      expiresAt: minExpiresAt,
    })
  }

  const sessionRelations: SessionRelation[] = []
  for (let i = 0; i < (constraints.sessionRelations ?? []).length; i += 1) {
    const spec = constraints.sessionRelations![i]!
    const fromNodeId = capToNodeId.get(spec.fromCapabilityId)
    if (fromNodeId === undefined) continue
    const toTarget =
      spec.toCapabilityId !== undefined && capToNodeId.get(spec.toCapabilityId) !== undefined
        ? { nodePath: capToNodeId.get(spec.toCapabilityId)! }
        : spec.toSessionId !== undefined
          ? { sessionId: spec.toSessionId, generation: spec.toGeneration ?? 1 }
          : undefined
    if (toTarget === undefined) continue
    sessionRelations.push({
      relationId: spec.relationId ?? `sess-rel-${i}-${fromNodeId}`.slice(0, 96),
      relation: 'session',
      from: { nodePath: fromNodeId },
      to: toTarget,
      messageKinds: spec.messageKinds,
      fields: spec.fields,
      maxPayloadBytes: Math.min(spec.maxPayloadBytes ?? 4096, context.limits.maxEnvelopeBytes),
      maxMessages: spec.maxMessages ?? 8,
      maxHops: spec.maxHops ?? 2,
      ttlMs: spec.ttlMs ?? 60_000,
      delivery: spec.delivery,
    })
  }

  const proposed: PipelineIR = {
    kind: 'pipeline',
    id: constraints.targetPipelineId,
    version: constraints.targetVersion,
    revision: context.baseline.revision + 1,
    createdBy: constraints.createdBy,
    expiresAt: minExpiresAt,
    nodes,
    edges,
    portsIn,
    portsOut,
    exports: exportsList,
    workspaceRelations,
    sessionRelations,
    budget: {
      maxSteps: Math.min(runCap.maxSteps, Math.max(1, sumSteps)),
      maxWallMs: Math.min(runCap.maxWallMs, Math.max(1, sumWall)),
      maxTokens: Math.min(runCap.maxTokens, sumTokens),
    },
  }

  const compiled = compile(proposed, context)
  if (!compiled.ok) {
    return {
      ok: false,
      stage: 'compile',
      code: 'compile-rejected',
      message: 'assembled pipeline failed eight-check compile guard',
      compileReasons: compiled.reasons,
    }
  }

  return {
    ok: true,
    pipeline: compiled.input as PipelineIR,
    compiled,
    selectedCapabilities: allSelectedComps.map((c) => c.capabilityId),
    catalogDigest: computeCatalogDigest(allAuthorized),
  }
}
