/* Problem-agnostic dynamic TopologyRuntime: synthesizes from live mounted catalog, compiles via 8-check guard, mounts/amends/unmounts with CAS + 3-state drain receipts, and preserves reusable saved templates. */
import type {
  ActivationKind,
  AtomicNodeIR,
  Budget,
  CheckName,
  CompileCatalog,
  CompileContext,
  ComponentDecl,
  Edge,
  GrantSnapshot,
  Id,
  InputPort,
  JsonValue,
  OrchestrationLimits,
  OutputPort,
  PipelineIR,
  PortExport,
  RejectReason,
  SessionDeliveryMode,
  SessionRelation,
  WorkspaceRelation,
} from './ir.ts'
import type { ControlReceipt } from './envelope.ts'
import { createReceipt } from './envelope.ts'
import { compile } from './compile.ts'
import { isSubSchema } from './schema.ts'
import type { AssembleResult, TaskConstraints } from './assembler.ts'
import { assemblePipeline } from './assembler.ts'

export type MountedTopologyStatus = 'active' | 'draining' | 'unmounted'
export type TopologyRunMode = 'run-once' | 'continuous'
export type TopologyInterruptDomain = 'foreground-dialog' | 'background-topology'

export interface PlanIRNodeProposal {
  readonly nodeId: Id
  readonly capabilityId: Id
  readonly version?: string
  readonly activation?: ActivationKind
  readonly config?: Readonly<Record<string, JsonValue>>
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly budget?: Partial<Budget>
}

export type EdgeDeliveryMode = 'data' | 'inject' | 'steer' | 'followup'

export interface TopologyLoopBackSpec {
  readonly fromNodeId: Id
  readonly toNodeId: Id
  readonly maxRounds: number
  readonly exitField?: string
  readonly exitValue?: JsonValue
}

export interface PlanIREdgeProposal {
  readonly fromNodeId: Id
  readonly fromPort?: Id
  readonly toNodeId: Id
  readonly toPort?: Id
  readonly window?: number
  readonly deliveryMode?: EdgeDeliveryMode
}

export interface PlanIRWorkspaceRelationProposal {
  readonly relationId?: Id
  readonly nodeId: Id
  readonly subjectId?: Id
  readonly taskScope?: Id
  readonly readFields?: readonly Id[]
  readonly writeKinds?: readonly Id[]
  readonly writeFields?: readonly Id[]
  readonly maxBytes?: number
}

export interface PlanIRSessionRelationProposal {
  readonly relationId?: Id
  readonly fromNodeId: Id
  readonly toNodeId?: Id
  readonly toSessionId?: Id
  readonly toGeneration?: number
  readonly delivery?: SessionDeliveryMode
  readonly messageKinds?: readonly Id[]
  readonly fields?: readonly Id[]
  readonly maxPayloadBytes?: number
  readonly maxMessages?: number
  readonly maxHops?: number
  readonly ttlMs?: number
}

export const DEFAULT_MAX_NETWORK_LIFETIME_MS = 604_800_000
export const DEFAULT_TOPOLOGY_RENEW_MARGIN_MS = 300_000

/** Four strictly separated time bounds for five independent lifecycles (Network / Run / Session / MediaEdge / Artifact). */
export interface TopologyLifetimes {
  readonly networkExpiresAt: number
  readonly runTimeoutMs: number
  readonly callTimeoutMs: number
  readonly grantExpiresAt: number
}

export interface PlanIRProposalInput {
  readonly topologyId?: Id
  readonly label?: string
  readonly goal?: string
  readonly runMode?: TopologyRunMode
  readonly interruptDomain?: TopologyInterruptDomain
  readonly nodes: readonly PlanIRNodeProposal[]
  readonly edges?: readonly PlanIREdgeProposal[]
  readonly workspaceRelations?: readonly PlanIRWorkspaceRelationProposal[]
  readonly sessionRelations?: readonly PlanIRSessionRelationProposal[]
  readonly loopBack?: TopologyLoopBackSpec | null
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly budget?: Partial<Budget>
  readonly lifetimeMs?: number
  readonly lifetimes?: {
    readonly networkExpiresAt?: number
    readonly runTimeoutMs?: number
    readonly callTimeoutMs?: number
    readonly grantExpiresAt?: number
  }
  readonly createdBy?: 'model' | 'user' | 'config'
}

export interface MountedTopology {
  readonly topologyId: Id
  readonly label: string
  readonly revision: number
  readonly status: MountedTopologyStatus
  readonly runMode: TopologyRunMode
  readonly interruptDomain: TopologyInterruptDomain
  readonly compiledDirectPlanIR: boolean
  readonly constraints: TaskConstraints
  readonly pipeline: PipelineIR
  readonly lifetimes: TopologyLifetimes
  readonly selectedCapabilities: readonly Id[]
  readonly nodeConfigs: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
  readonly nodeTargetBindings: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
  readonly edgeDeliveryModes: Readonly<Record<string, EdgeDeliveryMode>>
  readonly loopBack: TopologyLoopBackSpec | null
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly catalogDigest: string
  readonly checksRun: readonly CheckName[]
  readonly savedTemplateId: Id | null
  readonly runsCount: number
  readonly lastRunMs: number | null
  readonly createdAt: number
  readonly updatedAt: number
}

export type TopologyPermissionPreset = 'read-only' | 'workspace-write' | 'auto' | 'danger-full-access' | string
export type TopologyRiskLevel = 'low-readonly' | 'standard' | 'sensitive' | 'high-irreversible'

export interface TopologyPermissionGateInput {
  readonly permissionPreset?: TopologyPermissionPreset
  readonly riskLevel?: TopologyRiskLevel
  readonly isExternalProbe?: boolean
  readonly approved?: boolean
  /** True ONLY when matched against a host-recorded human approval receipt (never trusted from LLM tool args). */
  readonly hostApprovalVerified?: boolean
  readonly createdBy?: 'model' | 'user' | 'config'
  readonly selectedComponents?: readonly ComponentDecl[]
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly nodeConfigs?: Readonly<Record<string, unknown>> | null
  readonly initialInputs?: Readonly<Record<string, JsonValue>> | null
  readonly trialInputs?: Readonly<Record<string, JsonValue>> | null
  readonly workspaceId?: string | null
  readonly defaultWorkspaceId?: string | null
  readonly allowedWorkspaceIds?: readonly string[] | null
}

export interface TopologyPermissionGateDecision {
  readonly ok: boolean
  readonly tier: 1 | 2
  readonly code?: 'secret-crossing' | 'workspace-out-of-bounds' | 'approval-required'
  readonly r5Blocked?: boolean
  readonly requiresApproval?: boolean
  readonly autoTrialRun?: boolean
  readonly autoDrainOnError?: boolean
  readonly effectiveRiskLevel?: TopologyRiskLevel
  readonly effectiveExternalProbe?: boolean
  readonly message: string
}

const SECRET_BINDING_KEY_RE = /^(secret|api[_-]?key|password|passwd|private[_-]?key|access[_-]?token|auth[_-]?token|credential)$/i
const RISK_RANK: Readonly<Record<TopologyRiskLevel, number>> = Object.freeze({
  'low-readonly': 0,
  standard: 1,
  sensitive: 2,
  'high-irreversible': 3,
})

function maxRiskLevel(a: TopologyRiskLevel, b: TopologyRiskLevel): TopologyRiskLevel {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b
}

function computeMechanicalRiskFloor(
  selectedComponents: readonly ComponentDecl[] | undefined,
  targetBinding: Readonly<Record<string, JsonValue>> | null | undefined,
): { readonly riskFloor: TopologyRiskLevel; readonly externalProbe: boolean } {
  let riskFloor: TopologyRiskLevel = 'low-readonly'
  let externalProbe = false

  if (Array.isArray(selectedComponents)) {
    for (const comp of selectedComponents) {
      if (comp.category === 'output-channel') {
        if (comp.trustTier === 'external-public' || comp.trustTier === 'external-trusted') {
          riskFloor = maxRiskLevel(riskFloor, 'sensitive')
          externalProbe = true
        } else if (/(^ext|^external|webhook|remote|http|api)/i.test(comp.audienceScope)) {
          riskFloor = maxRiskLevel(riskFloor, 'sensitive')
          externalProbe = true
        }
      } else if (comp.category === 'input-channel') {
        if (/(^src\.ext|external|webhook|remote|http|api)/i.test(comp.sourceId)) {
          riskFloor = maxRiskLevel(riskFloor, 'sensitive')
          externalProbe = true
        }
      }
    }
  }

  if (targetBinding && typeof targetBinding === 'object') {
    const rec = targetBinding as Record<string, unknown>
    if (rec['irreversible'] === true || rec['destructive'] === true) {
      riskFloor = maxRiskLevel(riskFloor, 'high-irreversible')
      externalProbe = true
    } else if (
      rec['write'] === true ||
      rec['mode'] === 'write' ||
      typeof rec['url'] === 'string' ||
      typeof rec['endpoint'] === 'string' ||
      typeof rec['host'] === 'string' ||
      /^(api|webhook|remote|external|exec|ssh)$/i.test(String(rec['kind'] ?? ''))
    ) {
      riskFloor = maxRiskLevel(riskFloor, 'sensitive')
      externalProbe = true
    }
  }

  return { riskFloor, externalProbe }
}

function containsForbiddenSecretField(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((item) => containsForbiddenSecretField(item, depth + 1))
  const rec = value as Record<string, unknown>
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'secret' && v === true) return true
    if (SECRET_BINDING_KEY_RE.test(k) && v !== false && v !== null && v !== undefined && v !== '') return true
    if (containsForbiddenSecretField(v, depth + 1)) return true
  }
  return false
}

/** Mechanical two-tier permission gate mapping DSH 4 native permission presets:
 *  - read-only / workspace-write / auto -> Tier 1 (approval required for sensitive or new external probes)
 *  - danger-full-access -> Tier 2 (auto trial-run & drain for low-risk/read-only probes)
 *  - R-5 physical red lines (secret:true crossing, out-of-bounds workspace, anti-self-approval, mechanical risk floor)
 *    enforced in ALL tiers. */
export function evaluateTopologyPermissionGate(input: TopologyPermissionGateInput): TopologyPermissionGateDecision {
  const normalizedPreset = String(input.permissionPreset || 'auto').trim().toLowerCase()
  const tier: 1 | 2 = normalizedPreset === 'danger-full-access' ? 2 : 1

  /* R-5 Mechanical Guard #1: secret:true / secret keys NEVER cross any topology edge, binding, node config, or input payload. */
  if (
    containsForbiddenSecretField(input.targetBinding) ||
    containsForbiddenSecretField(input.nodeConfigs) ||
    containsForbiddenSecretField(input.initialInputs) ||
    containsForbiddenSecretField(input.trialInputs)
  ) {
    return Object.freeze({
      ok: false,
      tier,
      code: 'secret-crossing',
      r5Blocked: true,
      message: 'R-5 mechanical reject: secret:true or credential fields are forbidden in topology bindings/configs/inputs.',
    })
  }

  /* R-5 Mechanical Guard #2: Workspace fence enforced in ALL tiers when allowedWorkspaceIds is configured.
   * Omitting workspaceId when workspace/targetBinding context is present falls back to defaultWorkspaceId and NEVER bypasses the fence. */
  const allowed = Array.isArray(input.allowedWorkspaceIds)
    ? input.allowedWorkspaceIds.map((id) => String(id || '').trim()).filter(Boolean)
    : []
  const reqWs = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
  const defWs = typeof input.defaultWorkspaceId === 'string' ? input.defaultWorkspaceId.trim() : ''
  if (allowed.length > 0) {
    if (reqWs.length > 0 && !allowed.includes(reqWs)) {
      return Object.freeze({
        ok: false,
        tier,
        code: 'workspace-out-of-bounds',
        r5Blocked: true,
        message: `R-5 mechanical reject: workspace "${reqWs}" is outside allowedWorkspaceIds.`,
      })
    }
    if (reqWs.length === 0 && (Boolean(input.targetBinding) || defWs.length > 0)) {
      if (!defWs || !allowed.includes(defWs)) {
        return Object.freeze({
          ok: false,
          tier,
          code: 'workspace-out-of-bounds',
          r5Blocked: true,
          message: 'R-5 mechanical reject: omitted workspaceId with binding/workspace context has no valid allowed defaultWorkspaceId.',
        })
      }
    }
  }

  /* R-5 Mechanical Guard #3: Host-computed risk floor; model-supplied riskLevel/isExternalProbe can ONLY raise risk, NEVER lower it. */
  const mech = computeMechanicalRiskFloor(input.selectedComponents, input.targetBinding)
  const requestedRisk: TopologyRiskLevel = input.riskLevel ?? 'standard'
  const effectiveRiskLevel = maxRiskLevel(mech.riskFloor, requestedRisk)
  const effectiveExternalProbe = mech.externalProbe || Boolean(input.isExternalProbe)

  /* R-5 Mechanical Guard #4: Anti-self-approval — model-originated proposals NEVER self-approve with a raw boolean. */
  const effectiveApproved =
    input.createdBy === 'model'
      ? input.hostApprovalVerified === true
      : Boolean(input.approved || input.hostApprovalVerified)

  const needsExternalCheck =
    effectiveExternalProbe || effectiveRiskLevel === 'sensitive' || effectiveRiskLevel === 'high-irreversible'

  if (tier === 1) {
    if (needsExternalCheck && !effectiveApproved) {
      return Object.freeze({
        ok: false,
        tier: 1,
        code: 'approval-required',
        requiresApproval: true,
        effectiveRiskLevel,
        effectiveExternalProbe,
        message: `Tier-1 (${normalizedPreset}) requires host-verified human approval before mounting sensitive or external probe topology (effectiveRisk=${effectiveRiskLevel}).`,
      })
    }
    return Object.freeze({
      ok: true,
      tier: 1,
      autoTrialRun: false,
      autoDrainOnError: true,
      effectiveRiskLevel,
      effectiveExternalProbe,
      message: `Tier-1 (${normalizedPreset}) admitted.`,
    })
  }

  /* Tier 2 (danger-full-access): auto-admit non-irreversible probes with automatic drain on error; irreversible still needs human approval. */
  if (effectiveRiskLevel === 'high-irreversible' && !effectiveApproved) {
    return Object.freeze({
      ok: false,
      tier: 2,
      code: 'approval-required',
      requiresApproval: true,
      effectiveRiskLevel,
      effectiveExternalProbe,
      message: 'High-irreversible external action still requires host-verified human confirmation.',
    })
  }
  return Object.freeze({
    ok: true,
    tier: 2,
    autoTrialRun: true,
    autoDrainOnError: true,
    effectiveRiskLevel,
    effectiveExternalProbe,
    message: 'Tier-2 (danger-full-access) admitted with auto trial-run & drain guard.',
  })
}

export interface SavedTopologyTemplate {
  readonly templateId: Id
  readonly label: string
  readonly description: string
  readonly constraints: TaskConstraints
  readonly createdAt: number
}

export interface DynamicGoalSynthesisInput {
  readonly goal: string
  readonly topologyId?: Id
  readonly label?: string
  readonly preferredInputCapabilityId?: Id
  readonly preferredOutputScope?: Id
  readonly preferredOutputCapabilityId?: Id
  readonly bypassDeliberation?: boolean
  readonly excludeGenericDialog?: boolean
  readonly requiredCapabilities?: readonly Id[]
  readonly extraObserveCapabilities?: readonly Id[]
  readonly attachObserveBranch?: boolean
  readonly attachWorkspaceRelation?: boolean
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly targetSessionId?: Id | null
  readonly sessionDelivery?: SessionDeliveryMode
}

export interface MountTopologyOutcome {
  readonly ok: boolean
  readonly topology?: MountedTopology
  readonly receipts: readonly ControlReceipt[]
  readonly assembled?: AssembleResult
  readonly rejectReasons?: readonly RejectReason[]
  readonly compiledDirectPlanIR?: boolean
  readonly code?: string
  readonly message?: string
}

export interface AmendTopologyOutcome {
  readonly ok: boolean
  readonly topology?: MountedTopology
  readonly previousRevision?: number
  readonly drained?: boolean
  readonly untouchedNodeIds?: readonly Id[]
  readonly drainedNodeIds?: readonly Id[]
  readonly receipts: readonly ControlReceipt[]
  readonly assembled?: AssembleResult
  readonly rejectReasons?: readonly RejectReason[]
  readonly compiledDirectPlanIR?: boolean
  readonly code?: 'not-found' | 'revision-mismatch' | 'compile-rejected' | 'assemble-failed' | 'disposed'
  readonly message?: string
}

export interface UnmountTopologyOutcome {
  readonly ok: boolean
  readonly topologyId: Id
  readonly drained?: boolean
  readonly receipts: readonly ControlReceipt[]
  readonly error?: string
}

export interface SettleDrainOutcome {
  readonly settled: boolean
  readonly topologyId: Id
  readonly remainingInFlight: number
  readonly receipts: readonly ControlReceipt[]
}

interface MutableMountedTopology {
  readonly topologyId: Id
  label: string
  revision: number
  status: MountedTopologyStatus
  runMode: TopologyRunMode
  interruptDomain: TopologyInterruptDomain
  compiledDirectPlanIR: boolean
  constraints: TaskConstraints
  pipeline: PipelineIR
  lifetimes: TopologyLifetimes
  selectedCapabilities: readonly Id[]
  nodeConfigs: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
  nodeTargetBindings: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
  edgeDeliveryModes: Readonly<Record<string, EdgeDeliveryMode>>
  loopBack: TopologyLoopBackSpec | null
  targetBinding: Readonly<Record<string, JsonValue>> | null
  catalogDigest: string
  checksRun: readonly CheckName[]
  savedTemplateId: Id | null
  runsCount: number
  lastRunMs: number | null
  lastProposal?: PlanIRProposalInput | null
  readonly createdAt: number
  updatedAt: number
}

const safeId = (raw: string, fallback: string): Id => {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '').slice(0, 72)
  return cleaned.length > 0 && /^[A-Za-z0-9]/.test(cleaned) ? cleaned : fallback
}

const freezeTopology = (t: MutableMountedTopology): MountedTopology =>
  Object.freeze({
    topologyId: t.topologyId,
    label: t.label,
    revision: t.revision,
    status: t.status,
    runMode: t.runMode,
    interruptDomain: t.interruptDomain,
    compiledDirectPlanIR: t.compiledDirectPlanIR,
    constraints: t.constraints,
    pipeline: t.pipeline,
    lifetimes: Object.freeze({ ...t.lifetimes }),
    selectedCapabilities: Object.freeze([...t.selectedCapabilities]),
    nodeConfigs: Object.freeze({ ...t.nodeConfigs }),
    nodeTargetBindings: Object.freeze({ ...t.nodeTargetBindings }),
    edgeDeliveryModes: Object.freeze({ ...t.edgeDeliveryModes }),
    loopBack: t.loopBack ? Object.freeze({ ...t.loopBack }) : null,
    ...(t.targetBinding ? { targetBinding: Object.freeze({ ...t.targetBinding }) } : { targetBinding: null }),
    catalogDigest: t.catalogDigest,
    checksRun: Object.freeze([...t.checksRun]),
    savedTemplateId: t.savedTemplateId,
    runsCount: t.runsCount,
    lastRunMs: t.lastRunMs,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  })

const scoreComponentAgainstGoal = (comp: ComponentDecl, goalLower: string): number => {
  let score = 0
  const tokens = [
    comp.componentId,
    comp.capabilityId,
    comp.category === 'input-channel' ? comp.sourceId : '',
    comp.category === 'output-channel' ? comp.audienceScope : '',
  ]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .filter((tok) => tok.length >= 2 && !['cap', 'src', 'amadeus', 'stage', 'channel', 'local', 'in', 'out'].includes(tok))

  for (const tok of new Set(tokens)) {
    if (goalLower.includes(tok)) score += 10 + tok.length
  }
  return score
}

/**
 * Pure catalog-driven synthesis: derives TaskConstraints dynamically from ANY currently mounted
 * input-channel / processing / output-channel components without hardcoded site or preset tables.
 */
export function synthesizeConstraintsFromCatalog(
  input: DynamicGoalSynthesisInput,
  catalog: CompileCatalog,
  options: {
    readonly version?: string
    readonly generation?: number
    readonly createdBy?: 'model' | 'user' | 'config'
  } = {},
): {
  readonly ok: true
  readonly constraints: TaskConstraints
  readonly matchedInput: ComponentDecl
  readonly matchedOutput: ComponentDecl
  readonly reasoning: string
} | {
  readonly ok: false
  readonly message: string
} {
  const goal = String(input.goal ?? '').trim()
  const goalLower = goal.toLowerCase()
  const inputChannels = catalog.components.filter((c) => c.category === 'input-channel')
  const outputChannels = catalog.components.filter((c) => c.category === 'output-channel')
  const processingNodes = catalog.components.filter((c) => c.category === 'processing')

  if (inputChannels.length === 0 || outputChannels.length === 0) {
    return {
      ok: false,
      message: '当前挂载目录缺少可用的输入通道或输出通道组件，无法动态装配拓扑。',
    }
  }

  /* 1. Select best matching mounted input-channel dynamically from live catalog. */
  let chosenInput =
    (input.preferredInputCapabilityId
      ? inputChannels.find((c) => c.capabilityId === input.preferredInputCapabilityId)
      : undefined) ?? undefined

  if (!chosenInput) {
    const scoredInputs = inputChannels
      .map((c) => ({ c, score: scoreComponentAgainstGoal(c, goalLower) }))
      .sort((a, b) => b.score - a.score || (a.c.capabilityId < b.c.capabilityId ? -1 : 1))
    if (scoredInputs[0]!.score > 0) {
      chosenInput = scoredInputs[0]!.c
    } else if (/(语音|说话|麦克风|听|音频|voice|mic|audio)/i.test(goal)) {
      chosenInput =
        inputChannels.find((c) => c.outputs.some((p) => /audio/i.test(p.eventType))) ?? inputChannels[0]!
    } else {
      /* Prefer a live non-audio message/transcript/text input channel when goal is text/web-chat oriented. */
      chosenInput =
        inputChannels.find((c) => c.outputs.some((p) => /transcript|chat|message/i.test(p.eventType))) ??
        inputChannels.find((c) => c.outputs.some((p) => /text/i.test(p.eventType))) ??
        inputChannels[0]!
    }
  }

  /* 2. Select best matching mounted output-channel dynamically from live catalog. */
  let chosenOutput =
    (input.preferredOutputCapabilityId
      ? outputChannels.find((c) => c.capabilityId === input.preferredOutputCapabilityId)
      : undefined) ??
    (input.preferredOutputScope
      ? outputChannels.find(
          (c) => c.category === 'output-channel' && c.audienceScope === input.preferredOutputScope,
        )
      : undefined) ??
    undefined

  if (!chosenOutput) {
    const scoredOutputs = outputChannels
      .map((c) => ({ c, score: scoreComponentAgainstGoal(c, goalLower) }))
      .sort((a, b) => b.score - a.score || (a.c.capabilityId < b.c.capabilityId ? -1 : 1))
    if (scoredOutputs[0]!.score > 0) {
      chosenOutput = scoredOutputs[0]!.c
    } else if (/(语音|播报|朗读|扬声器|voice|speak|speaker|tts)/i.test(goal)) {
      chosenOutput =
        outputChannels.find((c) => c.category === 'output-channel' && /audio/i.test(c.audienceScope)) ??
        outputChannels[0]!
    } else {
      /* Match the same site/channel family as chosenInput if one exists (e.g. cap.channel.discord.in -> cap.channel.discord.out). */
      const inputPrefix = chosenInput.capabilityId.replace(/\.in$/, '')
      chosenOutput =
        outputChannels.find((c) => c.capabilityId === `${inputPrefix}.out`) ??
        outputChannels.find((c) => c.category === 'output-channel' && !/audio/i.test(c.audienceScope)) ??
        outputChannels[0]!
    }
  }

  const inputEventType = chosenInput.outputs[0]?.eventType
  const outputScope = chosenOutput.category === 'output-channel' ? chosenOutput.audienceScope : undefined
  if (!inputEventType || !outputScope) {
    return { ok: false, message: '选中的输入或输出通道缺少公开端口或受众作用域声明。' }
  }

  /* 3. Determine dynamically whether to bypass slow deliberation, attach parallel observe branch, and bind Workspace/Session relations. */
  const delibNode = processingNodes.find((c) => /deliberation/i.test(c.capabilityId))
  const speechNode = processingNodes.find((c) => /speech/i.test(c.capabilityId))

  const wantsFastDirect =
    input.bypassDeliberation ??
    /(快回|快速|直连|直接回复|跳过思考|不走智能体|不调用工具|低延迟|快通道|fast|direct|bypass)/i.test(goal)
  const wantsFullDelib =
    !wantsFastDirect && /(深度思考|完整思考|全双工|需要规划|deliberation|full)/i.test(goal)
  const wantsObserveBranch =
    input.attachObserveBranch ??
    /(旁路|观察|双轨|同时.*工作空间|同时.*思考|hybrid|fan-out|observe|并行)/i.test(goal)
  const wantsWorkspace =
    input.attachWorkspaceRelation ??
    (wantsObserveBranch || /(工作空间|共享|同步|上下文|workspace|focus)/i.test(goal))
  const wantsSessionSteer =
    Boolean(input.targetSessionId) || /(纠偏|会话|steer|inject|followup|探查)/i.test(goal)

  const excludeGenericDialog =
    input.excludeGenericDialog ??
    /(不走通用对话|无需通用对话|专职组件|结构化抽取|风险审计|专业管线|no-dialog|specialist|specialized)/i.test(goal)

  const excludeCapabilities: Id[] = []
  /* Always pin the matched input-channel capability so multiple sites sharing the same eventType never cross-wire lexicographically. */
  const requiredCapabilities: Id[] = [chosenInput.capabilityId]
  const observeBranches: { readonly capabilityId: Id; readonly fromEventType?: Id }[] = []

  if (Array.isArray(input.requiredCapabilities)) {
    for (const capId of input.requiredCapabilities) {
      if (!requiredCapabilities.includes(capId)) requiredCapabilities.push(capId)
    }
  }

  /* Match specialized processing components from the live catalog directly against the task goal (enables multi-specialist pipelines without generic dialog). */
  const specializedMatches = processingNodes
    .filter((c) => c !== delibNode && c !== speechNode)
    .map((c) => ({ c, score: scoreComponentAgainstGoal(c, goalLower) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.c.capabilityId < b.c.capabilityId ? -1 : 1))
  for (const matched of specializedMatches.slice(0, 4)) {
    if (!requiredCapabilities.includes(matched.c.capabilityId)) {
      requiredCapabilities.push(matched.c.capabilityId)
    }
  }

  if (excludeGenericDialog) {
    if (speechNode && !requiredCapabilities.includes(speechNode.capabilityId)) {
      excludeCapabilities.push(speechNode.capabilityId)
    }
    if (delibNode && !requiredCapabilities.includes(delibNode.capabilityId)) {
      excludeCapabilities.push(delibNode.capabilityId)
    }
  } else if (delibNode) {
    if (wantsFastDirect || wantsObserveBranch) {
      /* Exclude deliberation from the primary synchronous chain so input reaches speech directly! */
      excludeCapabilities.push(delibNode.capabilityId)
      if (wantsObserveBranch && delibNode.inputs.some((p) => p.eventType === inputEventType)) {
        observeBranches.push({ capabilityId: delibNode.capabilityId, fromEventType: inputEventType })
      }
    } else if (wantsFullDelib) {
      requiredCapabilities.push(delibNode.capabilityId)
      if (speechNode) requiredCapabilities.push(speechNode.capabilityId)
    }
  }

  if (Array.isArray(input.extraObserveCapabilities)) {
    for (const obsCap of input.extraObserveCapabilities) {
      const comp = processingNodes.find((c) => c.capabilityId === obsCap)
      if (comp && !observeBranches.some((b) => b.capabilityId === obsCap)) {
        observeBranches.push({ capabilityId: obsCap, fromEventType: inputEventType })
      }
    }
  }

  const workspaceRelations: NonNullable<TaskConstraints['workspaceRelations']> extends readonly (infer T)[]
    ? T[]
    : never = []
  if (wantsWorkspace) {
    if (speechNode && !excludeCapabilities.includes(speechNode.capabilityId)) {
      workspaceRelations.push({
        relationId: `ws-read-${safeId(speechNode.componentId, 'speech')}`.slice(0, 64),
        capabilityId: speechNode.capabilityId,
        taskScope: safeId(outputScope, 'foreground'),
        readFields: ['focus', 'peripheral', 'intents'],
        writeKinds: ['observation'],
        writeFields: ['utteranceSummary'],
        maxReadBytes: 4096,
        maxWriteBytes: 2048,
      })
    }
    if (delibNode && !excludeGenericDialog && (wantsObserveBranch || wantsFullDelib)) {
      workspaceRelations.push({
        relationId: `ws-coord-${safeId(delibNode.componentId, 'delib')}`.slice(0, 64),
        capabilityId: delibNode.capabilityId,
        taskScope: 'workspace-all',
        readFields: ['focus', 'activities', 'situation'],
        writeKinds: ['candidate', 'intent'],
        writeFields: ['goalSummary', 'speechDirective'],
        maxReadBytes: 8192,
        maxWriteBytes: 4096,
      })
    }
    for (const matched of specializedMatches.slice(0, 2)) {
      workspaceRelations.push({
        relationId: `ws-spec-${safeId(matched.c.componentId, 'worker')}`.slice(0, 64),
        capabilityId: matched.c.capabilityId,
        taskScope: safeId(outputScope, 'workspace-all'),
        readFields: ['focus', 'situation', 'intents'],
        writeKinds: ['observation', 'candidate'],
        writeFields: ['structuredFacts', 'auditVerdict'],
        maxReadBytes: 4096,
        maxWriteBytes: 2048,
      })
    }
  }

  const sessionRelations: NonNullable<TaskConstraints['sessionRelations']> extends readonly (infer T)[]
    ? T[]
    : never = []
  if (wantsSessionSteer && delibNode && (wantsObserveBranch || wantsFullDelib)) {
    const targetSid = safeId(input.targetSessionId || 'session-active-dsh', 'session-active-dsh')
    sessionRelations.push({
      relationId: `sess-${safeId(delibNode.componentId, 'delib')}-${targetSid.slice(0, 24)}`.slice(0, 64),
      fromCapabilityId: delibNode.capabilityId,
      toSessionId: targetSid,
      toGeneration: options.generation ?? 1,
      delivery: input.sessionDelivery ?? 'steer',
      messageKinds: ['intent-patch'],
      fields: ['goalSummary', 'constraints'],
      maxPayloadBytes: 4096,
      maxMessages: 8,
      maxHops: 2,
      ttlMs: 60_000,
    })
  }

  const pipelineId = safeId(
    input.topologyId ?? `pipe.dyn.${chosenInput.componentId}.${chosenOutput.componentId}`,
    'pipe.dyn.auto',
  )

  const constraints: TaskConstraints = {
    goalId: safeId(`goal-${pipelineId}`, 'goal-dyn'),
    targetPipelineId: pipelineId,
    targetVersion: options.version ?? '1.0.0',
    requiredInputEventType: inputEventType,
    requiredOutputScope: outputScope,
    ...(requiredCapabilities.length > 0 ? { requiredCapabilities } : {}),
    ...(excludeCapabilities.length > 0 ? { excludeCapabilities } : {}),
    ...(observeBranches.length > 0 ? { observeBranches } : {}),
    ...(workspaceRelations.length > 0 ? { workspaceRelations } : {}),
    ...(sessionRelations.length > 0 ? { sessionRelations } : {}),
    directBypass: wantsFastDirect,
    createdBy: options.createdBy ?? 'user',
  }

  const modeDesc = wantsObserveBranch
    ? '主路直连 + 旁路分叉观察'
    : wantsFastDirect
      ? '低延迟直连旁路（零工作空间阻塞）'
      : '标准协作编排'
  const reasoning = `从实时目录匹配输入 ${chosenInput.capabilityId} -> 输出 ${chosenOutput.capabilityId} (scope=${outputScope})，拓扑形态=${modeDesc}`

  return {
    ok: true,
    constraints,
    matchedInput: chosenInput,
    matchedOutput: chosenOutput,
    reasoning,
  }
}

export function createTopologyRuntime(options: {
  readonly principalId: Id
  readonly getGeneration: () => number
  readonly getCatalog: () => CompileCatalog
  readonly limits: OrchestrationLimits
  readonly getInFlightCount?: (topologyId: Id) => number
  readonly maxNetworkMs?: number
}) {
  const { principalId, getGeneration, getCatalog, limits, getInFlightCount } = options
  const defaultMaxNetworkMs =
    typeof options.maxNetworkMs === 'number' && Number.isFinite(options.maxNetworkMs) && options.maxNetworkMs > 0
      ? Math.floor(options.maxNetworkMs)
      : DEFAULT_MAX_NETWORK_LIFETIME_MS
  const mounted = new Map<Id, MutableMountedTopology>()
  const templates = new Map<Id, SavedTopologyTemplate>()
  const pendingDrains = new Map<
    Id,
    { readonly requestMessageId: Id; readonly operation: 'amend' | 'unmount'; readonly reason: string }
  >()
  let seq = 0
  let disposed = false

  const buildCompileContext = (
    constraints: TaskConstraints,
    grants: GrantSnapshot,
    nowMs: number,
    baselineVersion: string | null,
    baselineRevision: number,
  ): CompileContext => {
    const catalog = getCatalog()
    const classificationIds = [
      ...new Set([
        ...catalog.components.flatMap((c) => c.classifications),
        ...catalog.sources.map((s) => s.classification),
        'local-text',
        'voice-audio-raw',
        'voice-audio-out',
        'speech-transcript',
        'speech-intent',
        'speech-utterance',
        'vision-summary',
        'dsh-checkpoint',
        'dsh-activity-progress',
      ]),
    ]
    return {
      nowMs,
      expectedGrantRevision: grants.revision,
      grants,
      baseline: {
        kind: 'pipeline',
        id: constraints.targetPipelineId,
        version: baselineVersion,
        revision: baselineRevision,
      },
      catalog,
      classificationIds,
      limits,
      budgetCaps: {
        run: {
          maxSteps: constraints.maxSteps ?? 64,
          maxWallMs: constraints.maxWallMs ?? 30_000,
          maxTokens: constraints.maxTokens ?? 16_384,
        },
        lineage: {
          maxSteps: 512,
          maxWallMs: 300_000,
          maxTokens: 131_072,
          maxDepth: limits.maxLineageDepth,
          maxRuns: limits.maxRunsPerLineage,
          maxExternalJobs: limits.maxExternalJobs,
        },
        network: {
          maxSteps: 1024,
          maxWallMs: 600_000,
          maxTokens: 262_144,
          maxActiveRuns: limits.maxActiveRuns,
          maxActiveLineages: limits.maxActiveLineages,
          maxExternalJobs: limits.maxExternalJobs,
        },
      },
    }
  }

  const makeReceipts = (
    requestMessageId: Id,
    targetId: Id,
    states: readonly ('receive' | 'control-applied' | 'quiescent')[],
    reason: string,
    nowMs: number,
  ): readonly ControlReceipt[] =>
    Object.freeze(
      states.map((state) => {
        seq += 1
        return createReceipt({
          state,
          receiptId: `topo-rcpt-${seq}-${nowMs}`,
          requestMessageId,
          correlationId: requestMessageId,
          participantId: 'amadeus-topology-runtime',
          targetId,
          frameRevision: 0,
          generation: getGeneration(),
          recordedAt: nowMs,
          ...(state === 'receive' ? { disposition: 'accepted' as const } : {}),
          reason,
        })
      }),
    )

  const mount = (input: {
    readonly topologyId?: Id
    readonly label?: string
    readonly constraints: TaskConstraints
    readonly grants: GrantSnapshot
    readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
    readonly nowMs?: number
    readonly savedTemplateId?: Id | null
  }): MountTopologyOutcome => {
    if (disposed) {
      return { ok: false, receipts: [], code: 'disposed', message: 'topology runtime is disposed' }
    }
    const nowMs = input.nowMs ?? Date.now()
    const topologyId = safeId(input.topologyId ?? input.constraints.targetPipelineId, `topo-${++seq}`)
    const existing = mounted.get(topologyId)
    const baselineRev = existing ? existing.revision : 0
    const baselineVer = existing ? existing.pipeline.version : null
    const nextVersion = existing
      ? `${baselineRev + 1}.0.0`
      : input.constraints.targetVersion || '1.0.0'
    const normalizedConstraints: TaskConstraints = {
      ...input.constraints,
      targetPipelineId: topologyId,
      targetVersion: nextVersion,
    }
    const compileCtx = buildCompileContext(normalizedConstraints, input.grants, nowMs, baselineVer, baselineRev)
    const assembled = assemblePipeline(normalizedConstraints, compileCtx)
    if (!assembled.ok) {
      return {
        ok: false,
        receipts: [],
        assembled,
        code: assembled.code,
        message: assembled.message,
      }
    }

    const record: MutableMountedTopology = {
      topologyId,
      label: (input.label || normalizedConstraints.goalId).slice(0, 80),
      revision: assembled.pipeline.revision,
      status: 'active',
      runMode: 'run-once',
      interruptDomain: 'background-topology',
      compiledDirectPlanIR: false,
      constraints: normalizedConstraints,
      pipeline: assembled.pipeline,
      lifetimes: Object.freeze({
        networkExpiresAt: assembled.pipeline.expiresAt,
        runTimeoutMs: assembled.pipeline.budget.maxWallMs,
        callTimeoutMs: Math.min(30_000, assembled.pipeline.budget.maxWallMs),
        grantExpiresAt: input.grants.expiresAt,
      }),
      selectedCapabilities: assembled.selectedCapabilities,
      nodeConfigs: Object.freeze({}),
      nodeTargetBindings: Object.freeze({}),
      edgeDeliveryModes: Object.freeze({}),
      loopBack: null,
      targetBinding: input.targetBinding ?? existing?.targetBinding ?? null,
      catalogDigest: assembled.catalogDigest,
      checksRun: assembled.compiled.checksRun,
      savedTemplateId: input.savedTemplateId ?? existing?.savedTemplateId ?? null,
      runsCount: existing?.runsCount ?? 0,
      lastRunMs: existing?.lastRunMs ?? null,
      lastProposal: null,
      createdAt: existing?.createdAt ?? nowMs,
      updatedAt: nowMs,
    }
    mounted.set(topologyId, record)
    const receipts = makeReceipts(
      `mount-${topologyId}-r${record.revision}`,
      topologyId,
      ['receive', 'control-applied'],
      'topology-mounted',
      nowMs,
    )
    return { ok: true, topology: freezeTopology(record), receipts, assembled }
  }

  const amend = (input: {
    readonly topologyId: Id
    readonly expectedRevision: number
    readonly label?: string
    readonly nextConstraints: TaskConstraints
    readonly grants: GrantSnapshot
    readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
    readonly nowMs?: number
  }): AmendTopologyOutcome => {
    if (disposed) {
      return { ok: false, receipts: [], code: 'disposed', message: 'topology runtime is disposed' }
    }
    const existing = mounted.get(input.topologyId)
    if (!existing || existing.status === 'unmounted') {
      return { ok: false, receipts: [], code: 'not-found', message: `未找到已挂载拓扑 ${input.topologyId}` }
    }
    if (existing.revision !== input.expectedRevision) {
      return {
        ok: false,
        receipts: [],
        code: 'revision-mismatch',
        message: `CAS 修订不匹配：期望 rev#${input.expectedRevision}，当前为 rev#${existing.revision}`,
      }
    }
    const nowMs = input.nowMs ?? Date.now()
    const nextVersion = `${existing.revision + 1}.0.0`
    const normalizedConstraints: TaskConstraints = {
      ...input.nextConstraints,
      targetPipelineId: existing.topologyId,
      targetVersion: nextVersion,
    }
    const compileCtx = buildCompileContext(
      normalizedConstraints,
      input.grants,
      nowMs,
      existing.pipeline.version,
      existing.revision,
    )
    const assembled = assemblePipeline(normalizedConstraints, compileCtx)
    if (!assembled.ok) {
      return {
        ok: false,
        receipts: [],
        assembled,
        code: assembled.stage === 'compile' ? 'compile-rejected' : 'assemble-failed',
        message: assembled.message,
      }
    }

    const previousRevision = existing.revision
    existing.label = (input.label || existing.label).slice(0, 80)
    existing.revision = assembled.pipeline.revision
    existing.constraints = normalizedConstraints
    existing.pipeline = assembled.pipeline
    existing.lifetimes = Object.freeze({
      networkExpiresAt: assembled.pipeline.expiresAt,
      runTimeoutMs: assembled.pipeline.budget.maxWallMs,
      callTimeoutMs: Math.min(30_000, assembled.pipeline.budget.maxWallMs),
      grantExpiresAt: Math.min(existing.lifetimes.grantExpiresAt, input.grants.expiresAt),
    })
    existing.selectedCapabilities = assembled.selectedCapabilities
    if (input.targetBinding !== undefined) existing.targetBinding = input.targetBinding
    existing.catalogDigest = assembled.catalogDigest
    existing.checksRun = assembled.compiled.checksRun
    existing.updatedAt = nowMs

    const requestMessageId = `amend-${existing.topologyId}-r${existing.revision}`
    const remainingInFlight = Math.max(0, getInFlightCount?.(existing.topologyId) ?? 0)
    const drained = remainingInFlight === 0
    const reason = `topology-amended-r${previousRevision}-to-r${existing.revision}`
    const states: readonly ('receive' | 'control-applied' | 'quiescent')[] = drained
      ? ['receive', 'control-applied', 'quiescent']
      : ['receive', 'control-applied']
    if (!drained) {
      pendingDrains.set(existing.topologyId, { requestMessageId, operation: 'amend', reason })
    } else {
      pendingDrains.delete(existing.topologyId)
    }

    const receipts = makeReceipts(requestMessageId, existing.topologyId, states, reason, nowMs)
    return {
      ok: true,
      topology: freezeTopology(existing),
      previousRevision,
      drained,
      receipts,
      assembled,
    }
  }

  /**
   * First-class PlanIR direct compiler (bypasses legacy regex constraint synthesizer!):
   * Translates explicit model/user node+edge+workspaceRelation+sessionRelation proposals directly into
   * PipelineIR and executes ALL 8 mechanical compile.ts checks atomically.
   */
  const buildAndCompilePlanIR = (input: {
    readonly topologyId: Id
    readonly version: string
    readonly nextRevision: number
    readonly baselineVersion: string | null
    readonly baselineRevision: number
    readonly proposal: PlanIRProposalInput
    readonly grants: GrantSnapshot
    readonly nowMs: number
  }):
    | {
        readonly ok: true
        readonly pipeline: PipelineIR
        readonly lifetimes: TopologyLifetimes
        readonly checksRun: readonly CheckName[]
        readonly selectedCapabilities: readonly Id[]
        readonly nodeConfigs: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
        readonly nodeTargetBindings: Readonly<Record<Id, Readonly<Record<string, JsonValue>>>>
        readonly edgeDeliveryModes: Readonly<Record<string, EdgeDeliveryMode>>
        readonly loopBack: TopologyLoopBackSpec | null
        readonly catalogDigest: string
        readonly synthConstraints: TaskConstraints
      }
    | {
        readonly ok: false
        readonly code: 'compile-rejected'
        readonly message: string
        readonly rejectReasons: readonly RejectReason[]
      } => {
    const catalog = getCatalog()
    const { proposal, topologyId, version, nextRevision, baselineVersion, baselineRevision, grants, nowMs } = input
    const runMode: TopologyRunMode = proposal.runMode === 'continuous' ? 'continuous' : 'run-once'
    const rawNodes = Array.isArray(proposal.nodes) ? proposal.nodes : []
    if (rawNodes.length === 0) {
      return {
        ok: false,
        code: 'compile-rejected',
        message: 'PlanIR proposal requires at least 1 node in nodes[]',
        rejectReasons: Object.freeze([
          { check: 'topology', code: 'invalid-value', path: '/nodes', message: 'nodes[] cannot be empty', retryable: false },
        ]),
      }
    }

    const nodeDecls = new Map<Id, ComponentDecl>()
    const atomicNodes: AtomicNodeIR[] = []
    const nodeConfigsMut: Record<Id, Readonly<Record<string, JsonValue>>> = {}
    const nodeTargetBindingsMut: Record<Id, Readonly<Record<string, JsonValue>>> = {}
    const selectedCaps = new Set<Id>()
    const missingNodeReasons: RejectReason[] = []

    const maxRunSteps = Math.max(8, Math.min(256, Number(proposal.budget?.maxSteps) || 64))
    const maxRunWallMs = Math.max(5_000, Math.min(600_000, Number(proposal.budget?.maxWallMs) || 120_000))
    const maxRunTokens = Math.max(2_048, Math.min(262_144, Number(proposal.budget?.maxTokens) || 65_536))

    for (let idx = 0; idx < rawNodes.length; idx += 1) {
      const n = rawNodes[idx]!
      const nodeId = safeId(String(n.nodeId || `node_${idx + 1}`), `node_${idx + 1}`)
      const comp = catalog.components.find(
        (c) => c.capabilityId === n.capabilityId && (!n.version || c.version === n.version),
      )
      if (!comp) {
        missingNodeReasons.push({
          check: 'existence',
          code: 'missing-reference',
          path: `/nodes/${idx}/capabilityId`,
          message: `unknown capability: ${String(n.capabilityId || '')}`,
          retryable: false,
        })
        continue
      }
      if (nodeDecls.has(nodeId)) {
        missingNodeReasons.push({
          check: 'topology',
          code: 'duplicate-id',
          path: `/nodes/${idx}/nodeId`,
          message: `duplicate nodeId: ${nodeId}`,
          retryable: false,
        })
        continue
      }
      nodeDecls.set(nodeId, comp)
      selectedCaps.add(comp.capabilityId)
      if (n.config && typeof n.config === 'object') {
        nodeConfigsMut[nodeId] = Object.freeze({ ...n.config })
      }
      if (n.targetBinding && typeof n.targetBinding === 'object') {
        nodeTargetBindingsMut[nodeId] = Object.freeze({ ...n.targetBinding })
      }

      const activation: ActivationKind =
        n.activation && comp.activations.includes(n.activation)
          ? n.activation
          : runMode === 'continuous' && comp.activations.includes('event-driven')
            ? 'event-driven'
            : (comp.activations[0] ?? 'finite')

      const nodeBudget: Budget = {
        maxSteps:
          n.budget?.maxSteps !== undefined
            ? Number(n.budget.maxSteps)
            : Math.max(1, Math.min(comp.budget.maxSteps, 16)),
        maxWallMs:
          n.budget?.maxWallMs !== undefined
            ? Number(n.budget.maxWallMs)
            : Math.max(1_000, Math.min(comp.budget.maxWallMs, 30_000)),
        maxTokens:
          n.budget?.maxTokens !== undefined
            ? Number(n.budget.maxTokens)
            : Math.max(0, Math.min(comp.budget.maxTokens, 16_384)),
      }

      atomicNodes.push({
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
        revision: nextRevision,
      })
    }

    if (missingNodeReasons.length > 0) {
      return {
        ok: false,
        code: 'compile-rejected',
        message: missingNodeReasons.map((r) => r.message).join('; '),
        rejectReasons: Object.freeze(missingNodeReasons),
      }
    }

    const edges: Edge[] = []
    const edgeErrors: RejectReason[] = []
    const edgeDeliveryModesMut: Record<string, EdgeDeliveryMode> = {}
    const incomingPortKeys = new Set<string>()
    const outgoingNodeIds = new Set<Id>()
    const rawEdges = Array.isArray(proposal.edges) ? proposal.edges : []

    for (let idx = 0; idx < rawEdges.length; idx += 1) {
      const e = rawEdges[idx]!
      const fromNodeId = safeId(String(e.fromNodeId || ''), '')
      const toNodeId = safeId(String(e.toNodeId || ''), '')
      const fromComp = nodeDecls.get(fromNodeId)
      const toComp = nodeDecls.get(toNodeId)
      if (!fromComp || !toComp) {
        edgeErrors.push({
          check: 'existence',
          code: 'missing-reference',
          path: `/edges/${idx}`,
          message: `edge references unknown node (${fromNodeId} -> ${toNodeId})`,
          retryable: false,
        })
        continue
      }
      let outPort: OutputPort | undefined = e.fromPort
        ? fromComp.outputs.find((p) => p.name === e.fromPort)
        : undefined
      let inPort: InputPort | undefined = e.toPort
        ? toComp.inputs.find((p) => p.name === e.toPort)
        : undefined
      if (!outPort || !inPort) {
        outer: for (const candidateOut of outPort ? [outPort] : fromComp.outputs) {
          for (const candidateIn of inPort ? [inPort] : toComp.inputs) {
            if (
              candidateOut.eventType === candidateIn.eventType &&
              candidateOut.classification === candidateIn.classification &&
              candidateOut.maxPayloadBytes <= candidateIn.maxPayloadBytes &&
              isSubSchema(candidateOut.schema, candidateIn.schema)
            ) {
              outPort = candidateOut
              inPort = candidateIn
              break outer
            }
          }
        }
        /* Fallback to first declared ports so compile.ts check #3 reports exact type mismatch reasons! */
        if (!outPort) outPort = fromComp.outputs[0]
        if (!inPort) inPort = toComp.inputs[0]
      }
      if (!outPort || !inPort) {
        edgeErrors.push({
          check: 'typing',
          code: 'missing-reference',
          path: `/edges/${idx}`,
          message: `no compatible ports between ${fromNodeId} and ${toNodeId}`,
          retryable: false,
        })
        continue
      }
      edges.push({
        relation: 'data',
        from: { nodeId: fromNodeId, port: outPort.name },
        to: { nodeId: toNodeId, port: inPort.name },
        window: Math.max(1, Math.min(32, Number(e.window) || 4)),
      })
      const dm: EdgeDeliveryMode =
        e.deliveryMode === 'inject' || e.deliveryMode === 'steer' || e.deliveryMode === 'followup' ? e.deliveryMode : 'data'
      edgeDeliveryModesMut[`${fromNodeId}.${outPort.name}->${toNodeId}.${inPort.name}`] = dm
      incomingPortKeys.add(`${toNodeId}:${inPort.name}`)
      outgoingNodeIds.add(fromNodeId)
    }

    /* Optional bounded inter-round loopBack hook: single round remains strict DAG, compile-time caps 1 <= maxRounds <= 5. */
    let validatedLoopBack: TopologyLoopBackSpec | null = null
    if (proposal.loopBack && typeof proposal.loopBack === 'object') {
      const lbFrom = safeId(String(proposal.loopBack.fromNodeId || ''), '')
      const lbTo = safeId(String(proposal.loopBack.toNodeId || ''), '')
      const maxR = Number(proposal.loopBack.maxRounds)
      if (!nodeDecls.has(lbFrom) || !nodeDecls.has(lbTo)) {
        edgeErrors.push({
          check: 'existence',
          code: 'missing-reference',
          path: '/loopBack',
          message: `loopBack references unknown node (${lbFrom} -> ${lbTo})`,
          retryable: false,
        })
      } else if (!Number.isSafeInteger(maxR) || maxR < 1 || maxR > 5) {
        edgeErrors.push({
          check: 'bounds',
          code: 'limit-exceeded',
          path: '/loopBack/maxRounds',
          message: `loopBack.maxRounds must be an integer in [1, 5] (received ${String(proposal.loopBack.maxRounds)})`,
          retryable: false,
        })
      } else {
        validatedLoopBack = Object.freeze({
          fromNodeId: lbFrom,
          toNodeId: lbTo,
          maxRounds: maxR,
          ...(typeof proposal.loopBack.exitField === 'string' && proposal.loopBack.exitField.trim()
            ? { exitField: proposal.loopBack.exitField.trim() }
            : {}),
          ...(proposal.loopBack.exitValue !== undefined ? { exitValue: proposal.loopBack.exitValue } : {}),
        })
      }
    }

    if (edgeErrors.length > 0) {
      return {
        ok: false,
        code: 'compile-rejected',
        message: edgeErrors.map((r) => r.message).join('; '),
        rejectReasons: Object.freeze(edgeErrors),
      }
    }

    const portsIn: InputPort[] = []
    const portsOut: OutputPort[] = []
    const exportsList: PortExport[] = []
    const usedInPortNames = new Set<string>()
    const usedOutPortNames = new Set<string>()

    for (const node of atomicNodes) {
      for (const inP of node.inputs) {
        if (incomingPortKeys.has(`${node.nodeId}:${inP.name}`)) continue
        const expName = usedInPortNames.has(inP.name) ? safeId(`${node.nodeId}_${inP.name}`, `in_${portsIn.length}`) : inP.name
        usedInPortNames.add(expName)
        portsIn.push({ ...inP, name: expName, required: false })
        exportsList.push({ direction: 'in', port: expName, nodeId: node.nodeId, nodePort: inP.name })
      }
      if (!outgoingNodeIds.has(node.nodeId)) {
        for (const outP of node.outputs) {
          const expName = usedOutPortNames.has(outP.name) ? safeId(`${node.nodeId}_${outP.name}`, `out_${portsOut.length}`) : outP.name
          usedOutPortNames.add(expName)
          portsOut.push({ ...outP, name: expName })
          exportsList.push({ direction: 'out', port: expName, nodeId: node.nodeId, nodePort: outP.name })
        }
      }
    }

    const propGrantExp =
      typeof proposal.lifetimes?.grantExpiresAt === 'number' && Number.isFinite(proposal.lifetimes.grantExpiresAt)
        ? Math.floor(proposal.lifetimes.grantExpiresAt)
        : undefined
    const effectiveGrantExpiresAt =
      propGrantExp !== undefined
        ? typeof grants.expiresAt === 'number' && Number.isFinite(grants.expiresAt)
          ? Math.min(propGrantExp, grants.expiresAt)
          : propGrantExp
        : typeof grants.expiresAt === 'number' && Number.isFinite(grants.expiresAt)
          ? grants.expiresAt
          : nowMs + defaultMaxNetworkMs
    const requestedLifetimeMs =
      typeof proposal.lifetimeMs === 'number' && Number.isFinite(proposal.lifetimeMs) && proposal.lifetimeMs > 0
        ? Math.floor(proposal.lifetimeMs)
        : defaultMaxNetworkMs
    const rawExpiresAt =
      typeof proposal.lifetimes?.networkExpiresAt === 'number' &&
      Number.isFinite(proposal.lifetimes.networkExpiresAt) &&
      proposal.lifetimes.networkExpiresAt > nowMs
        ? Math.floor(proposal.lifetimes.networkExpiresAt)
        : nowMs + requestedLifetimeMs
    const expiresAt =
      effectiveGrantExpiresAt > nowMs && effectiveGrantExpiresAt < rawExpiresAt
        ? effectiveGrantExpiresAt
        : rawExpiresAt

    /* D2/Rv-3 Strict GW Bidirectional Control Reachability:
     * NEVER auto-attach default workspaceRelations on new continuous topologies!
     * Omitting workspaceRelations passes [] to compile.ts so missing GW ingress/control is mechanically rejected.
     * Legacy persisted topologies are handled exclusively by the explicit one-shot migration flow (legacy-migration.ts). */
    const effectiveWsProposals: readonly PlanIRWorkspaceRelationProposal[] =
      Array.isArray(proposal.workspaceRelations) ? proposal.workspaceRelations : []
    const workspaceRelations: WorkspaceRelation[] = effectiveWsProposals.map((wr, idx) => ({
      relationId: safeId(String(wr.relationId || `ws-rel-${idx + 1}`), `ws-rel-${idx + 1}`),
      relation: 'workspace',
      node: { nodePath: safeId(String(wr.nodeId), `node_${idx + 1}`) },
      readScope: {
        subjectId: safeId(String(wr.subjectId || principalId), 'local-user'),
        taskScope: safeId(String(wr.taskScope || topologyId), topologyId),
        fields: Object.freeze((wr.readFields !== undefined ? wr.readFields : ['focus', 'intents']).map(String)),
        maxBytes: Math.max(256, Math.min(4096, Number(wr.maxBytes) || 2048)),
      },
      writeCandidate: {
        kinds: Object.freeze((wr.writeKinds !== undefined ? wr.writeKinds : ['summary']).map(String)),
        fields: Object.freeze((wr.writeFields !== undefined ? wr.writeFields : ['summary', 'handleId']).map(String)),
        maxBytes: Math.max(256, Math.min(4096, Number(wr.maxBytes) || 2048)),
      },
      expiresAt,
    }))

    const sessionRelations: SessionRelation[] = (proposal.sessionRelations ?? []).map((sr, idx) => ({
      relationId: safeId(String(sr.relationId || `sess-rel-${idx + 1}`), `sess-rel-${idx + 1}`),
      relation: 'session',
      from: { nodePath: safeId(String(sr.fromNodeId), `node_${idx + 1}`) },
      to: sr.toNodeId
        ? { nodePath: safeId(String(sr.toNodeId), `node_to_${idx + 1}`) }
        : {
            sessionId: safeId(String(sr.toSessionId || 'session-target'), 'session-target'),
            generation: Math.max(1, Number(sr.toGeneration) || getGeneration()),
          },
      messageKinds: Object.freeze((sr.messageKinds && sr.messageKinds.length > 0 ? sr.messageKinds : ['artifact-handoff']).map(String)),
      fields: Object.freeze((sr.fields && sr.fields.length > 0 ? sr.fields : ['text', 'handleId']).map(String)),
      maxPayloadBytes: Math.max(256, Math.min(4096, Number(sr.maxPayloadBytes) || 4096)),
      maxMessages: Math.max(1, Math.min(32, Number(sr.maxMessages) || 8)),
      maxHops: Math.max(1, Math.min(4, Number(sr.maxHops) || 2)),
      ttlMs: Math.max(1_000, Math.min(300_000, Number(sr.ttlMs) || 60_000)),
      delivery: sr.delivery === 'inject' || sr.delivery === 'steer' || sr.delivery === 'followup' ? sr.delivery : 'followup',
    }))

    const sumNodeSteps = atomicNodes.reduce((acc, n) => acc + n.budget.maxSteps, 0)
    const sumNodeWallMs = atomicNodes.reduce((acc, n) => acc + n.budget.maxWallMs, 0)
    const sumNodeTokens = atomicNodes.reduce((acc, n) => acc + n.budget.maxTokens, 0)
    const effectiveRunSteps =
      proposal.budget?.maxSteps !== undefined ? Number(proposal.budget.maxSteps) : Math.max(maxRunSteps, sumNodeSteps)
    const effectiveRunWallMs =
      proposal.budget?.maxWallMs !== undefined ? Number(proposal.budget.maxWallMs) : Math.max(maxRunWallMs, sumNodeWallMs)
    const effectiveRunTokens =
      proposal.budget?.maxTokens !== undefined ? Number(proposal.budget.maxTokens) : Math.max(maxRunTokens, sumNodeTokens)
    const runTimeoutMs =
      typeof proposal.lifetimes?.runTimeoutMs === 'number' &&
      Number.isFinite(proposal.lifetimes.runTimeoutMs) &&
      proposal.lifetimes.runTimeoutMs > 0
        ? Math.floor(proposal.lifetimes.runTimeoutMs)
        : effectiveRunWallMs
    const callTimeoutMs =
      typeof proposal.lifetimes?.callTimeoutMs === 'number' &&
      Number.isFinite(proposal.lifetimes.callTimeoutMs) &&
      proposal.lifetimes.callTimeoutMs > 0
        ? Math.floor(proposal.lifetimes.callTimeoutMs)
        : Math.min(30_000, runTimeoutMs)
    const lifetimes: TopologyLifetimes = Object.freeze({
      networkExpiresAt: expiresAt,
      runTimeoutMs,
      callTimeoutMs,
      grantExpiresAt: effectiveGrantExpiresAt,
    })

    const pipeline: PipelineIR = {
      kind: 'pipeline',
      id: topologyId,
      version,
      revision: nextRevision,
      createdBy: proposal.createdBy ?? 'model',
      runMode,
      expiresAt,
      nodes: Object.freeze(atomicNodes),
      edges: Object.freeze(edges),
      portsIn: Object.freeze(portsIn),
      portsOut: Object.freeze(portsOut),
      exports: Object.freeze(exportsList),
      workspaceRelations: Object.freeze(workspaceRelations),
      sessionRelations: Object.freeze(sessionRelations),
      budget: {
        maxSteps: effectiveRunSteps,
        maxWallMs: effectiveRunWallMs,
        maxTokens: effectiveRunTokens,
      },
    }

    const synthConstraints: TaskConstraints = {
      goalId: safeId(`plan-${topologyId}`, 'plan-ir'),
      targetPipelineId: topologyId,
      targetVersion: version,
      requiredInputEventType: portsIn[0]?.eventType ?? 'amadeus.envelope',
      requiredOutputScope:
        [...nodeDecls.values()].find((c) => c.category === 'output-channel')?.audienceScope ?? 'local-workspace',
      requiredCapabilities: Object.freeze([...selectedCaps]),
      maxSteps: effectiveRunSteps,
      maxWallMs: effectiveRunWallMs,
      maxTokens: effectiveRunTokens,
      createdBy: proposal.createdBy ?? 'model',
    }

    const compileCtx = buildCompileContext(synthConstraints, grants, nowMs, baselineVersion, baselineRevision)
    const compiled = compile(pipeline, compileCtx)
    if (!compiled.ok) {
      return {
        ok: false,
        code: 'compile-rejected',
        message: compiled.reasons.map((r) => `${r.check}:${r.code}@${r.path}`).join('; '),
        rejectReasons: compiled.reasons,
      }
    }

    const catalogDigest = [...selectedCaps].sort().join('|')
    return {
      ok: true,
      pipeline,
      lifetimes,
      checksRun: compiled.checksRun,
      selectedCapabilities: Object.freeze([...selectedCaps]),
      nodeConfigs: Object.freeze(nodeConfigsMut),
      nodeTargetBindings: Object.freeze(nodeTargetBindingsMut),
      edgeDeliveryModes: Object.freeze(edgeDeliveryModesMut),
      loopBack: validatedLoopBack,
      catalogDigest,
      synthConstraints,
    }
  }

  const mountPlanIR = (input: {
    readonly proposal: PlanIRProposalInput
    readonly grants: GrantSnapshot
    readonly nowMs?: number
    readonly savedTemplateId?: Id | null
  }): MountTopologyOutcome => {
    if (disposed) {
      return { ok: false, receipts: [], code: 'disposed', message: 'topology runtime is disposed' }
    }
    const nowMs = input.nowMs ?? Date.now()
    const topologyId = safeId(input.proposal.topologyId ?? `topo.plan.${++seq}`, `topo-${++seq}`)
    const existing = mounted.get(topologyId)
    const baselineRev = existing ? existing.revision : 0
    const baselineVer = existing ? existing.pipeline.version : null
    const nextRevision = baselineRev + 1
    const nextVersion = `${nextRevision}.0.0`

    const compiled = buildAndCompilePlanIR({
      topologyId,
      version: nextVersion,
      nextRevision,
      baselineVersion: baselineVer,
      baselineRevision: baselineRev,
      proposal: input.proposal,
      grants: input.grants,
      nowMs,
    })
    if (!compiled.ok) {
      return {
        ok: false,
        receipts: [],
        code: compiled.code,
        message: compiled.message,
        rejectReasons: compiled.rejectReasons,
        compiledDirectPlanIR: true,
      }
    }

    const record: MutableMountedTopology = {
      topologyId,
      label: (input.proposal.label || input.proposal.goal || topologyId).slice(0, 80),
      revision: compiled.pipeline.revision,
      status: 'active',
      runMode: input.proposal.runMode === 'continuous' ? 'continuous' : 'run-once',
      interruptDomain: input.proposal.interruptDomain === 'foreground-dialog' ? 'foreground-dialog' : 'background-topology',
      compiledDirectPlanIR: true,
      constraints: compiled.synthConstraints,
      pipeline: compiled.pipeline,
      lifetimes: compiled.lifetimes,
      selectedCapabilities: compiled.selectedCapabilities,
      nodeConfigs: compiled.nodeConfigs,
      nodeTargetBindings: compiled.nodeTargetBindings,
      edgeDeliveryModes: compiled.edgeDeliveryModes,
      loopBack: compiled.loopBack,
      targetBinding: input.proposal.targetBinding ?? existing?.targetBinding ?? null,
      catalogDigest: compiled.catalogDigest,
      checksRun: compiled.checksRun,
      savedTemplateId: input.savedTemplateId ?? existing?.savedTemplateId ?? null,
      runsCount: existing?.runsCount ?? 0,
      lastRunMs: existing?.lastRunMs ?? null,
      lastProposal: input.proposal,
      createdAt: existing?.createdAt ?? nowMs,
      updatedAt: nowMs,
    }
    mounted.set(topologyId, record)
    const receipts = makeReceipts(
      `mount-plan-${topologyId}-r${record.revision}`,
      topologyId,
      ['receive', 'control-applied'],
      'plan-ir-mounted',
      nowMs,
    )
    return {
      ok: true,
      topology: freezeTopology(record),
      receipts,
      compiledDirectPlanIR: true,
    }
  }

  const amendPlanIR = (input: {
    readonly topologyId: Id
    readonly expectedRevision: number
    readonly proposal: PlanIRProposalInput
    readonly grants: GrantSnapshot
    readonly nowMs?: number
  }): AmendTopologyOutcome => {
    if (disposed) {
      return { ok: false, receipts: [], code: 'disposed', message: 'topology runtime is disposed' }
    }
    const existing = mounted.get(input.topologyId)
    if (!existing || existing.status === 'unmounted') {
      return { ok: false, receipts: [], code: 'not-found', message: `未找到已挂载拓扑 ${input.topologyId}` }
    }
    if (existing.revision !== input.expectedRevision) {
      return {
        ok: false,
        receipts: [],
        code: 'revision-mismatch',
        message: `CAS 修订不匹配：期望 rev#${input.expectedRevision}，当前为 rev#${existing.revision}`,
      }
    }
    const nowMs = input.nowMs ?? Date.now()
    const nextRevision = existing.revision + 1
    const nextVersion = `${nextRevision}.0.0`
    const compiled = buildAndCompilePlanIR({
      topologyId: existing.topologyId,
      version: nextVersion,
      nextRevision,
      baselineVersion: existing.pipeline.version,
      baselineRevision: existing.revision,
      proposal: input.proposal,
      grants: input.grants,
      nowMs,
    })
    if (!compiled.ok) {
      return {
        ok: false,
        receipts: [],
        code: 'compile-rejected',
        message: compiled.message,
        rejectReasons: compiled.rejectReasons,
        compiledDirectPlanIR: true,
      }
    }
    /* Partial CAS hot-amend diff: identify untouched vs changed/removed nodes (including incoming edges) so unaffected branches are preserved. */
    const prevNodeMap = new Map(existing.pipeline.nodes.map((n) => [n.nodeId, n]))
    const nextNodeMap = new Map(compiled.pipeline.nodes.map((n) => [n.nodeId, n]))
    const incomingEdgeDigest = (pipe: PipelineIR, nid: Id): string =>
      pipe.edges
        .filter((e) => e.to.nodeId === nid)
        .map((e) => `${e.from.nodeId}.${e.from.port}->${e.to.port}:${e.window}`)
        .sort()
        .join('|')
    const untouchedNodeIds: Id[] = []
    const drainedNodeIds: Id[] = []
    for (const [nid, nextNode] of nextNodeMap) {
      const prevNode = prevNodeMap.get(nid)
      if (!prevNode) {
        drainedNodeIds.push(nid)
        continue
      }
      const sameCap = prevNode.capabilityId === nextNode.capabilityId && prevNode.capabilityVersion === nextNode.capabilityVersion
      const sameCfg = JSON.stringify(existing.nodeConfigs[nid] ?? {}) === JSON.stringify(compiled.nodeConfigs[nid] ?? {})
      const sameTb = JSON.stringify(existing.nodeTargetBindings[nid] ?? {}) === JSON.stringify(compiled.nodeTargetBindings[nid] ?? {})
      const sameInEdges = incomingEdgeDigest(existing.pipeline, nid) === incomingEdgeDigest(compiled.pipeline, nid)
      if (sameCap && sameCfg && sameTb && sameInEdges) {
        untouchedNodeIds.push(nid)
      } else {
        drainedNodeIds.push(nid)
      }
    }
    for (const prevNid of prevNodeMap.keys()) {
      if (!nextNodeMap.has(prevNid)) drainedNodeIds.push(prevNid)
    }

    const previousRevision = existing.revision
    existing.label = (input.proposal.label || existing.label).slice(0, 80)
    existing.revision = compiled.pipeline.revision
    existing.runMode = input.proposal.runMode ?? existing.runMode
    existing.interruptDomain = input.proposal.interruptDomain ?? existing.interruptDomain
    existing.compiledDirectPlanIR = true
    existing.constraints = compiled.synthConstraints
    existing.pipeline = compiled.pipeline
    existing.lifetimes = compiled.lifetimes
    existing.selectedCapabilities = compiled.selectedCapabilities
    existing.nodeConfigs = compiled.nodeConfigs
    existing.nodeTargetBindings = compiled.nodeTargetBindings
    existing.edgeDeliveryModes = compiled.edgeDeliveryModes
    existing.loopBack = compiled.loopBack
    if (input.proposal.targetBinding !== undefined) existing.targetBinding = input.proposal.targetBinding
    existing.catalogDigest = compiled.catalogDigest
    existing.checksRun = compiled.checksRun
    existing.lastProposal = input.proposal
    existing.updatedAt = nowMs

    const requestMessageId = `amend-plan-${existing.topologyId}-r${existing.revision}`
    const remainingInFlight = Math.max(0, getInFlightCount?.(existing.topologyId) ?? 0)
    const drained = remainingInFlight === 0
    const reason = `plan-ir-amended-r${previousRevision}-to-r${existing.revision}`
    const states: readonly ('receive' | 'control-applied' | 'quiescent')[] = drained
      ? ['receive', 'control-applied', 'quiescent']
      : ['receive', 'control-applied']
    if (!drained) {
      pendingDrains.set(existing.topologyId, { requestMessageId, operation: 'amend', reason })
    } else {
      pendingDrains.delete(existing.topologyId)
    }
    const receipts = makeReceipts(requestMessageId, existing.topologyId, states, reason, nowMs)
    return {
      ok: true,
      topology: freezeTopology(existing),
      previousRevision,
      drained,
      untouchedNodeIds: Object.freeze(untouchedNodeIds),
      drainedNodeIds: Object.freeze(drainedNodeIds),
      receipts,
      compiledDirectPlanIR: true,
    }
  }

  const unmount = (topologyId: Id, nowMs: number = Date.now()): UnmountTopologyOutcome => {
    const existing = mounted.get(topologyId)
    if (!existing) {
      return { ok: false, topologyId, drained: false, receipts: [], error: `未找到拓扑 ${topologyId}` }
    }
    const requestMessageId = `unmount-${topologyId}-r${existing.revision}`
    const remainingInFlight = Math.max(0, getInFlightCount?.(topologyId) ?? 0)
    const drained = remainingInFlight === 0
    existing.updatedAt = nowMs

    if (drained) {
      existing.status = 'unmounted'
      mounted.delete(topologyId)
      pendingDrains.delete(topologyId)
      const receipts = makeReceipts(
        requestMessageId,
        topologyId,
        ['receive', 'control-applied', 'quiescent'],
        'topology-unmounted-and-drained',
        nowMs,
      )
      return { ok: true, topologyId, drained: true, receipts }
    }

    /* R-1/R-6: Never fabricate quiescent while executions remain in-flight; enter draining state until settled. */
    existing.status = 'draining'
    pendingDrains.set(topologyId, {
      requestMessageId,
      operation: 'unmount',
      reason: 'topology-unmount-draining',
    })
    const receipts = makeReceipts(
      requestMessageId,
      topologyId,
      ['receive', 'control-applied'],
      'topology-unmount-draining',
      nowMs,
    )
    return { ok: true, topologyId, drained: false, receipts }
  }

  const settleDrain = (topologyId: Id, nowMs: number = Date.now()): SettleDrainOutcome => {
    const pending = pendingDrains.get(topologyId)
    const remainingInFlight = Math.max(0, getInFlightCount?.(topologyId) ?? 0)
    if (!pending) {
      return Object.freeze({
        settled: remainingInFlight === 0,
        topologyId,
        remainingInFlight,
        receipts: Object.freeze([]),
      })
    }
    if (remainingInFlight > 0) {
      return Object.freeze({
        settled: false,
        topologyId,
        remainingInFlight,
        receipts: Object.freeze([]),
      })
    }
    pendingDrains.delete(topologyId)
    const existing = mounted.get(topologyId)
    if (pending.operation === 'unmount' && existing) {
      existing.status = 'unmounted'
      existing.updatedAt = nowMs
      mounted.delete(topologyId)
    }
    const receipts = makeReceipts(
      pending.requestMessageId,
      topologyId,
      ['quiescent'],
      `${pending.reason}:settled`,
      nowMs,
    )
    return Object.freeze({
      settled: true,
      topologyId,
      remainingInFlight: 0,
      receipts,
    })
  }

  const recordRun = (topologyId: Id, elapsedMs: number): void => {
    const existing = mounted.get(topologyId)
    if (!existing) return
    existing.runsCount += 1
    existing.lastRunMs = Math.max(0, Math.round(elapsedMs))
    existing.updatedAt = Date.now()
  }

  const renewTopologyIfExpiring = (
    topologyId: Id,
    input: {
      readonly grants: GrantSnapshot
      readonly nowMs?: number
      readonly renewMarginMs?: number
    },
  ): {
    readonly renewed: boolean
    readonly grantExpired?: boolean
    readonly code?: 'grant-expired' | 'disposed' | 'compile-rejected'
    readonly topology?: MountedTopology
    readonly error?: string
  } => {
    if (disposed) return { renewed: false, code: 'disposed', error: 'disposed' }
    const existing = mounted.get(topologyId)
    if (!existing || existing.status !== 'active') return { renewed: false }
    const isLongLived = existing.runMode === 'continuous' || existing.interruptDomain === 'foreground-dialog'
    if (!isLongLived) return { renewed: false, topology: freezeTopology(existing) }
    const nowMs = input.nowMs ?? Date.now()
    const effectiveGrantCap = Math.min(
      existing.lifetimes.grantExpiresAt,
      typeof input.grants.expiresAt === 'number' && Number.isFinite(input.grants.expiresAt)
        ? input.grants.expiresAt
        : existing.lifetimes.grantExpiresAt,
    )
    if (nowMs >= effectiveGrantCap) {
      return {
        renewed: false,
        grantExpired: true,
        code: 'grant-expired',
        topology: freezeTopology(existing),
        error: `grant-expired: external authorization window expired at ${effectiveGrantCap}`,
      }
    }
    const margin =
      typeof input.renewMarginMs === 'number' && Number.isFinite(input.renewMarginMs) && input.renewMarginMs >= 0
        ? input.renewMarginMs
        : DEFAULT_TOPOLOGY_RENEW_MARGIN_MS
    if (existing.pipeline.expiresAt > nowMs + margin) {
      return { renewed: false, topology: freezeTopology(existing) }
    }
    const nextRevision = existing.revision + 1
    const nextVersion = `${nextRevision}.0.0`
    if (existing.compiledDirectPlanIR && existing.lastProposal) {
      const renewalProposal: PlanIRProposalInput = {
        ...existing.lastProposal,
        /* On automatic renewal of a continuous topology, refresh up to the configured maxNetworkMs capped by grantExpiresAt. */
        lifetimeMs: defaultMaxNetworkMs,
        lifetimes: {
          runTimeoutMs: existing.lifetimes.runTimeoutMs,
          callTimeoutMs: existing.lifetimes.callTimeoutMs,
          grantExpiresAt: effectiveGrantCap,
        },
      }
      const recompiled = buildAndCompilePlanIR({
        topologyId: existing.topologyId,
        version: nextVersion,
        nextRevision,
        baselineVersion: existing.pipeline.version,
        baselineRevision: existing.revision,
        proposal: renewalProposal,
        grants: input.grants,
        nowMs,
      })
      if (!recompiled.ok) {
        return { renewed: false, code: 'compile-rejected', error: recompiled.message }
      }
      existing.revision = recompiled.pipeline.revision
      existing.pipeline = recompiled.pipeline
      existing.lifetimes = recompiled.lifetimes
      existing.constraints = recompiled.synthConstraints
      existing.selectedCapabilities = recompiled.selectedCapabilities
      existing.nodeConfigs = recompiled.nodeConfigs
      existing.nodeTargetBindings = recompiled.nodeTargetBindings
      existing.edgeDeliveryModes = recompiled.edgeDeliveryModes
      existing.loopBack = recompiled.loopBack
      existing.catalogDigest = recompiled.catalogDigest
      existing.checksRun = recompiled.checksRun
      existing.lastProposal = renewalProposal
      existing.updatedAt = nowMs
      return { renewed: true, topology: freezeTopology(existing) }
    }
    const nextConstraints: TaskConstraints = { ...existing.constraints, targetVersion: nextVersion }
    const compileCtx = buildCompileContext(
      nextConstraints,
      input.grants,
      nowMs,
      existing.pipeline.version,
      existing.revision,
    )
    const assembled = assemblePipeline(nextConstraints, compileCtx)
    if (!assembled.ok) {
      return { renewed: false, code: 'compile-rejected', error: assembled.message }
    }
    existing.revision = assembled.pipeline.revision
    existing.constraints = nextConstraints
    existing.pipeline = assembled.pipeline
    existing.lifetimes = Object.freeze({
      ...existing.lifetimes,
      networkExpiresAt: assembled.pipeline.expiresAt,
      grantExpiresAt: effectiveGrantCap,
    })
    existing.selectedCapabilities = assembled.selectedCapabilities
    existing.catalogDigest = assembled.catalogDigest
    existing.checksRun = assembled.compiled.checksRun
    existing.updatedAt = nowMs
    return { renewed: true, topology: freezeTopology(existing) }
  }

  const saveTemplate = (input: {
    readonly templateId?: Id
    readonly label: string
    readonly description?: string
    readonly constraints: TaskConstraints
    readonly sourceTopologyId?: Id
  }): SavedTopologyTemplate => {
    const nowMs = Date.now()
    const templateId = safeId(input.templateId ?? `tpl-${++seq}-${input.label}`, `tpl-${++seq}`)
    const tpl: SavedTopologyTemplate = Object.freeze({
      templateId,
      label: input.label.trim().slice(0, 64) || templateId,
      description: (input.description || input.constraints.goalId).slice(0, 180),
      constraints: input.constraints,
      createdAt: nowMs,
    })
    templates.set(templateId, tpl)
    if (input.sourceTopologyId) {
      const m = mounted.get(input.sourceTopologyId)
      if (m) m.savedTemplateId = templateId
    }
    return tpl
  }

  const deleteTemplate = (templateId: Id): boolean => templates.delete(templateId)

  const getTopology = (topologyId: Id): MountedTopology | undefined => {
    const entry = mounted.get(topologyId)
    return entry ? freezeTopology(entry) : undefined
  }

  const listTopologies = (): readonly MountedTopology[] =>
    Object.freeze(
      [...mounted.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(freezeTopology),
    )

  const listTemplates = (): readonly SavedTopologyTemplate[] =>
    Object.freeze([...templates.values()].sort((a, b) => b.createdAt - a.createdAt))

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    mounted.clear()
    pendingDrains.clear()
    templates.clear()
  }

  return {
    principalId,
    mount,
    mountPlanIR,
    amend,
    amendPlanIR,
    unmount,
    settleDrain,
    recordRun,
    renewTopologyIfExpiring,
    saveTemplate,
    deleteTemplate,
    getTopology,
    listTopologies,
    listTemplates,
    dispose,
  }
}

export type TopologyRuntime = ReturnType<typeof createTopologyRuntime>
export type TopologyExecutionInputs = Readonly<Record<string, JsonValue>>
