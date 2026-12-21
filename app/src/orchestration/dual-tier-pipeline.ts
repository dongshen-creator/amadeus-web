/* M2 Closure Group A (A6): Dual-Tier Self-Built Pipeline Builder.
 * - Fast Tier (Main-Brain Direct Build, ZERO new DSH Session):
 *   Exposes 4 ultra-thin primitives (`catalogList`, `topologyMount`, `nodeInspect`, `topologyUnmount`)
 *   to compose existing AmadeusNodes / Components across standard channels, validated by mechanical checks
 *   with clean R-1/R-5 `cancelAndDrain` + `quiescent` receipts.
 * - Steady Tier (DSH Session Assisted Build):
 *   When a required capability/node is missing, Fast Tier hits an obstacle (e.g. GPU window black screen),
 *   or a multi-hop custom probe is needed, delegates to an ephemeral DSH Session to author/verify the probe,
 *   hot-mounts it into the live network, and automatically archives the ephemeral session upon completion. */

import type {
  AmadeusNode,
  AmadeusNodeControlCommand,
  AmadeusNodeControlResult,
  AmadeusNodeInspectQuery,
  AmadeusNodeInspectResult,
} from './amadeus-node.ts'
import type { ControlReceipt } from './envelope.ts'

export interface DualTierHostLike {
  listNodes(): readonly {
    readonly nodeId: string
    readonly category: string
    readonly label: string
    readonly channels: readonly string[]
  }[]
  getNode(nodeId: string): AmadeusNode | undefined
  inspectNode(nodeId: string, query?: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult>
  controlNode(nodeId: string, cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult>
  catalogSnapshot?: () => { readonly components: readonly { readonly componentId: string; readonly category: string; readonly capabilityId: string }[] }
}

export interface SteadyBuildDelegationRequest {
  readonly pipelineId: string
  readonly goal: string
  readonly reason: string
  readonly missingNodeIds: readonly string[]
  readonly observedFailure?: string
}

export interface SteadyBuildDelegationResult {
  readonly ok: boolean
  readonly ephemeralSessionId: string
  readonly probeNodeId?: string
  readonly verifiedSummary?: string
  readonly autoArchived?: boolean
  readonly onArchive?: () => void
  readonly error?: string
}

export interface MountedFastPipeline {
  readonly pipelineId: string
  readonly tier: 'fast' | 'steady'
  readonly nodeIds: readonly string[]
  readonly reason: string
  readonly mountedAt: number
  readonly ephemeralSessionId?: string
}

export interface DualTierPipelineBuilderOptions {
  readonly amadeus: DualTierHostLike
  readonly delegateSteadyBuild?: (req: SteadyBuildDelegationRequest) => Promise<SteadyBuildDelegationResult>
  readonly now?: () => number
}

export interface DualTierPipelineBuilder {
  catalogList(): {
    readonly nodes: readonly {
      readonly nodeId: string
      readonly category: string
      readonly label: string
      readonly channels: readonly string[]
    }[]
    readonly components: readonly { readonly componentId: string; readonly category: string; readonly capabilityId: string }[]
    readonly mountedPipelines: readonly MountedFastPipeline[]
  }
  topologyMount(input: {
    readonly pipelineId: string
    readonly nodeIds: readonly string[]
    readonly reason?: string
  }): Promise<{
    readonly ok: boolean
    readonly tier: 'fast'
    readonly pipeline?: MountedFastPipeline
    readonly missingNodeIds?: readonly string[]
    readonly receipts: readonly ControlReceipt[]
    readonly error?: string
  }>
  nodeInspect(nodeId: string, query?: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult>
  topologyUnmount(
    pipelineId: string,
    reason?: string,
  ): Promise<{
    readonly ok: boolean
    readonly pipelineId: string
    readonly receipts: readonly ControlReceipt[]
    readonly error?: string
  }>
  buildAdaptive(input: {
    readonly pipelineId: string
    readonly goal: string
    readonly candidateNodeIds?: readonly string[]
    readonly observedFailure?: string
  }): Promise<{
    readonly ok: boolean
    readonly tier: 'fast' | 'steady'
    readonly pipeline?: MountedFastPipeline
    readonly ephemeralSessionId?: string
    readonly probeNodeId?: string
    readonly verifiedSummary?: string
    readonly autoArchived?: boolean
    readonly error?: string
  }>
  listMountedPipelines(): readonly MountedFastPipeline[]
}

export function createDualTierPipelineBuilder(
  options: DualTierPipelineBuilderOptions,
): DualTierPipelineBuilder {
  const { amadeus, delegateSteadyBuild } = options
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const mounted = new Map<string, MountedFastPipeline>()

  const catalogList = () => {
    const nodes = amadeus.listNodes()
    const components =
      typeof amadeus.catalogSnapshot === 'function'
        ? amadeus.catalogSnapshot().components.map((c) => ({
            componentId: c.componentId,
            category: c.category,
            capabilityId: c.capabilityId,
          }))
        : []
    return {
      nodes,
      components,
      mountedPipelines: [...mounted.values()],
    }
  }

  const topologyMount: DualTierPipelineBuilder['topologyMount'] = async ({ pipelineId, nodeIds, reason = 'fast-tier-mount' }) => {
    const pid = String(pipelineId || `pipe-${now()}`).trim()
    const cleanIds = [...new Set((nodeIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
    if (cleanIds.length === 0) {
      return { ok: false, tier: 'fast', receipts: [], error: 'at least one nodeId is required' }
    }
    if (cleanIds.length > 8) {
      return { ok: false, tier: 'fast', receipts: [], error: 'exceeds R-4 maxNodes=8 structural bound' }
    }
    const missing = cleanIds.filter((id) => !amadeus.getNode(id))
    if (missing.length > 0) {
      return {
        ok: false,
        tier: 'fast',
        missingNodeIds: missing,
        receipts: [],
        error: `missing nodes in catalog: ${missing.join(', ')}`,
      }
    }
    const receipts: ControlReceipt[] = []
    for (const nid of cleanIds) {
      const ctrlRes = await amadeus.controlNode(nid, {
        action: 'start',
        requestMessageId: `dt-start-${pid}-${nid}-${now()}`,
        reason,
      })
      if (Array.isArray(ctrlRes.receipts)) receipts.push(...ctrlRes.receipts)
    }
    const rec: MountedFastPipeline = Object.freeze({
      pipelineId: pid,
      tier: 'fast',
      nodeIds: Object.freeze(cleanIds),
      reason,
      mountedAt: now(),
    })
    mounted.set(pid, rec)
    return { ok: true, tier: 'fast', pipeline: rec, receipts }
  }

  const nodeInspect: DualTierPipelineBuilder['nodeInspect'] = async (nodeId, query) => {
    return amadeus.inspectNode(nodeId, query)
  }

  const topologyUnmount: DualTierPipelineBuilder['topologyUnmount'] = async (pipelineId, reason = 'topology-unmount') => {
    const pid = String(pipelineId || '').trim()
    const existing = mounted.get(pid)
    if (!existing) {
      return { ok: false, pipelineId: pid, receipts: [], error: `pipeline not mounted: ${pid}` }
    }
    const receipts: ControlReceipt[] = []
    for (const nid of existing.nodeIds) {
      const res = await amadeus.controlNode(nid, {
        action: 'cancelAndDrain',
        requestMessageId: `dt-unmount-${pid}-${nid}-${now()}`,
        reason,
      })
      if (Array.isArray(res.receipts)) receipts.push(...res.receipts)
    }
    mounted.delete(pid)
    return { ok: true, pipelineId: pid, receipts }
  }

  const buildAdaptive: DualTierPipelineBuilder['buildAdaptive'] = async ({
    pipelineId,
    goal,
    candidateNodeIds = [],
    observedFailure,
  }) => {
    const pid = String(pipelineId || `pipe-${now()}`).trim()
    const cleanCandidates = candidateNodeIds.map((x) => String(x || '').trim()).filter(Boolean)
    const missing = cleanCandidates.filter((id) => !amadeus.getNode(id))

    /* Try Fast Tier first ONLY when all candidate nodes exist AND no prior probe failure was reported */
    if (!observedFailure && cleanCandidates.length > 0 && missing.length === 0) {
      const fastRes = await topologyMount({ pipelineId: pid, nodeIds: cleanCandidates, reason: goal })
      if (fastRes.ok && fastRes.pipeline) {
        return { ok: true, tier: 'fast', pipeline: fastRes.pipeline }
      }
    }

    /* Escalate cleanly to Steady Tier (ephemeral DSH Session builds & verifies custom probe, then auto-archives) */
    if (typeof delegateSteadyBuild !== 'function') {
      return {
        ok: false,
        tier: 'steady',
        error: observedFailure
          ? `steady-tier unavailable for failure: ${observedFailure}`
          : `steady-tier unavailable for missing nodes: ${missing.join(', ') || 'none'}`,
      }
    }
    const steadyReason = observedFailure || (missing.length > 0 ? `missing-nodes:${missing.join(',')}` : 'complex-probe')
    const delegated = await delegateSteadyBuild({
      pipelineId: pid,
      goal,
      reason: steadyReason,
      missingNodeIds: missing,
      observedFailure,
    })
    if (!delegated.ok) {
      return {
        ok: false,
        tier: 'steady',
        ephemeralSessionId: delegated.ephemeralSessionId,
        error: delegated.error || 'steady-tier-build-failed',
      }
    }
    const rec: MountedFastPipeline = Object.freeze({
      pipelineId: pid,
      tier: 'steady',
      nodeIds: Object.freeze(delegated.probeNodeId ? [delegated.probeNodeId] : cleanCandidates),
      reason: goal,
      mountedAt: now(),
      ephemeralSessionId: delegated.ephemeralSessionId,
    })
    mounted.set(pid, rec)
    if (delegated.autoArchived && typeof delegated.onArchive === 'function') {
      try {
        delegated.onArchive()
      } catch {
        /* isolate archive hook */
      }
    }
    return {
      ok: true,
      tier: 'steady',
      pipeline: rec,
      ephemeralSessionId: delegated.ephemeralSessionId,
      probeNodeId: delegated.probeNodeId,
      verifiedSummary: delegated.verifiedSummary,
      autoArchived: Boolean(delegated.autoArchived),
    }
  }

  return {
    catalogList,
    topologyMount,
    nodeInspect,
    topologyUnmount,
    buildAdaptive,
    listMountedPipelines: () => [...mounted.values()],
  }
}
