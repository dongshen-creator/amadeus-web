/* Phase C2 (Rv-5) Decommissioned Execution Authority:
 * Independent parallel run-kernel scheduling authority is RETIRED.
 * This module serves strictly as a default situational topology definition & compatibility facade
 * delegating active topology lifecycle and execution to TopologyRuntime + GlobalWorkspace. */
import type { ControlReceipt } from './envelope.ts'
import { createReceipt } from './envelope.ts'
import type { CompileCatalog, GrantSnapshot, Id, SessionDeliveryMode } from './ir.ts'
import type { RouteMode } from './route-gate.ts'
import type { MountedTopology, TopologyRuntime } from './topology-runtime.ts'
import { synthesizeConstraintsFromCatalog } from './topology-runtime.ts'

export const SELF_PIPELINE_DECOMMISSION_MODE = 'topology-definition-facade' as const

export type DataFrameKind = 'utterance' | 'transcript' | 'vision-summary' | 'session-probe' | 'speech-chunk'
export type ControlFrameKind = 'InterruptionFrame' | 'SteeringFrame' | 'CheckpointFrame' | 'TopologyReconfigFrame'

export interface PipelineDataFrame<TPayload = unknown> {
  readonly plane: 'data'
  readonly frameId: Id
  readonly kind: DataFrameKind
  readonly generation: number
  readonly correlationId: Id
  readonly recordedAt: number
  readonly payload: TPayload
}

export interface PipelineControlFrame<TPayload = unknown> {
  readonly plane: 'control'
  readonly frameId: Id
  readonly kind: ControlFrameKind
  readonly generation: number
  readonly correlationId: Id
  readonly recordedAt: number
  readonly priority: 'immediate' | 'high'
  readonly reason: string
  readonly payload?: TPayload
}

export type PipelineFrame<TPayload = unknown> = PipelineDataFrame<TPayload> | PipelineControlFrame<TPayload>

export interface FrameStageContext {
  readonly principalId: Id
  readonly getGeneration: () => number
  readonly signal?: AbortSignal
}

export interface FrameStageOutput<TOut = unknown> {
  readonly stageId: Id
  readonly ok: boolean
  readonly output?: TOut
  readonly skipped?: boolean
  readonly error?: string
}

export interface FrameProcessor<TIn = unknown, TOut = unknown> {
  readonly stageId: Id
  readonly onData: (
    frame: PipelineDataFrame<TIn>,
    ctx: FrameStageContext,
  ) => Promise<FrameStageOutput<TOut>> | FrameStageOutput<TOut>
  readonly onControl?: (
    frame: PipelineControlFrame,
    ctx: FrameStageContext,
  ) => ControlReceipt | readonly ControlReceipt[] | void
}

export interface ParallelBranchRunResult<TOut = unknown> {
  readonly frameId: Id
  readonly generation: number
  readonly abortedByGeneration: boolean
  readonly results: readonly FrameStageOutput<TOut>[]
  readonly controlReceipts: readonly ControlReceipt[]
}

/**
 * Clean-room Pipecat-inspired ParallelPipeline runner:
 * - Fans out a DataFrame across independent branches concurrently with generation fencing.
 * - Priority ControlFrames bypass data queues and propagate synchronously to ALL branches.
 */
export class ParallelFramePipeline {
  private readonly stages: FrameProcessor[] = []
  private readonly principalId: Id
  private readonly getGeneration: () => number

  constructor(options: { readonly principalId: Id; readonly getGeneration: () => number }) {
    this.principalId = options.principalId
    this.getGeneration = options.getGeneration
  }

  addBranch(processor: FrameProcessor): () => void {
    this.stages.push(processor)
    return () => {
      const idx = this.stages.indexOf(processor)
      if (idx >= 0) this.stages.splice(idx, 1)
    }
  }

  branchIds(): readonly Id[] {
    return Object.freeze(this.stages.map((s) => s.stageId))
  }

  broadcastControl(frame: PipelineControlFrame, signal?: AbortSignal): readonly ControlReceipt[] {
    const receipts: ControlReceipt[] = []
    const ctx: FrameStageContext = {
      principalId: this.principalId,
      getGeneration: this.getGeneration,
      ...(signal ? { signal } : {}),
    }
    for (const stage of [...this.stages]) {
      if (typeof stage.onControl === 'function') {
        const res = stage.onControl(frame, ctx)
        if (Array.isArray(res)) {
          receipts.push(...(res as readonly ControlReceipt[]))
        } else if (res) {
          receipts.push(res as ControlReceipt)
        }
      } else {
        receipts.push(
          createReceipt({
            state: 'receive',
            receiptId: `ctrl-rx-${stage.stageId}-${frame.recordedAt}`,
            requestMessageId: frame.frameId,
            correlationId: frame.correlationId,
            participantId: stage.stageId,
            targetId: stage.stageId,
            frameRevision: 0,
            generation: frame.generation,
            recordedAt: frame.recordedAt,
            disposition: 'accepted',
            reason: `${frame.kind}:${frame.reason}`,
          }),
        )
      }
    }
    return Object.freeze(receipts)
  }

  async runParallel<TIn = unknown, TOut = unknown>(
    frame: PipelineDataFrame<TIn>,
    signal?: AbortSignal,
  ): Promise<ParallelBranchRunResult<TOut>> {
    const ctx: FrameStageContext = {
      principalId: this.principalId,
      getGeneration: this.getGeneration,
      ...(signal ? { signal } : {}),
    }
    if (signal?.aborted || frame.generation < this.getGeneration()) {
      return Object.freeze({
        frameId: frame.frameId,
        generation: frame.generation,
        abortedByGeneration: true,
        results: Object.freeze([]),
        controlReceipts: Object.freeze([]),
      })
    }
    const outputs = await Promise.all(
      [...this.stages].map(async (stage): Promise<FrameStageOutput<TOut>> => {
        if (signal?.aborted || frame.generation < this.getGeneration()) {
          return { stageId: stage.stageId, ok: false, skipped: true, error: 'stale-generation' }
        }
        try {
          const out = await stage.onData(frame as PipelineDataFrame<unknown>, ctx)
          return out as FrameStageOutput<TOut>
        } catch (err) {
          return {
            stageId: stage.stageId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }),
    )
    return Object.freeze({
      frameId: frame.frameId,
      generation: frame.generation,
      abortedByGeneration: Boolean(signal?.aborted || frame.generation < this.getGeneration()),
      results: Object.freeze(outputs),
      controlReceipts: Object.freeze([]),
    })
  }
}

export type SelfTopologyProfile =
  | 'direct-speech'
  | 'voice-full-duplex'
  | 'parallel-session-steer'
  | 'parallel-work-orchestration'
  | 'vision-sensory-attached'
  | 'checkpoint-guard'

export interface SelfSituationInput {
  readonly interactionMode?: 'text' | 'voice-full-duplex'
  readonly routeMode: RouteMode
  readonly steeringHint?: boolean
  readonly hasVisualObservation?: boolean
  readonly hasActiveTasks?: boolean
  readonly pendingCheckpointsCount?: number
  readonly targetSessionId?: Id | null
  readonly sessionDelivery?: SessionDeliveryMode
  readonly reasonHint?: string
  readonly nowMs?: number
}

export interface SelfTopologyBranchView {
  readonly branchId: Id
  readonly role: 'foreground-expression' | 'deliberation-steer' | 'sensory-vision' | 'checkpoint-guard' | 'voice-media'
  readonly stages: readonly string[]
  readonly relationKind: 'direct-data' | 'workspace-projection' | 'session-control' | 'media-edge'
}

export interface SelfTopologyTransition {
  readonly revision: number
  readonly profile: SelfTopologyProfile
  readonly previousProfile: SelfTopologyProfile | null
  readonly reason: string
  readonly targetSessionId: Id | null
  readonly compiledOnRuntime: boolean
  readonly mountedRevision: number | null
  readonly activeComponents: readonly Id[]
  readonly branches: readonly SelfTopologyBranchView[]
  readonly frameKind: ControlFrameKind
  readonly recordedAt: number
}

export interface ControlFrameAuditEntry {
  readonly frameId: Id
  readonly kind: ControlFrameKind
  readonly generation: number
  readonly reason: string
  readonly receiptCount: number
  readonly recordedAt: number
}

export interface SelfPipelineSnapshot {
  readonly topologyId: Id
  readonly profile: SelfTopologyProfile
  readonly revision: number
  readonly generation: number
  readonly interactionMode: 'text' | 'voice-full-duplex'
  readonly targetSessionId: Id | null
  readonly reason: string
  readonly activeComponents: readonly Id[]
  readonly branches: readonly SelfTopologyBranchView[]
  readonly mountedTopology: MountedTopology | null
  readonly lastControlFrame: ControlFrameAuditEntry | null
  readonly recentControlFrames: readonly ControlFrameAuditEntry[]
  readonly history: readonly SelfTopologyTransition[]
  readonly updatedAt: number
}

export interface SituationalTopologyController {
  reconfigure(input: SelfSituationInput): {
    readonly changed: boolean
    readonly snapshot: SelfPipelineSnapshot
    readonly receipts: readonly ControlReceipt[]
  }
  dispatchControlFrame(input: {
    readonly kind: ControlFrameKind
    readonly reason: string
    readonly correlationId?: Id
    readonly nowMs?: number
  }): {
    readonly frame: PipelineControlFrame
    readonly drained: boolean
    readonly receipts: readonly ControlReceipt[]
    readonly snapshot: SelfPipelineSnapshot
  }
  settleControlFrame(
    frameId: Id,
    nowMs?: number,
  ): {
    readonly settled: boolean
    readonly receipts: readonly ControlReceipt[]
  }
  syncMountedTopology(
    topology: MountedTopology | null,
    reason?: string,
    nowMs?: number,
  ): SelfPipelineSnapshot
  snapshot(): SelfPipelineSnapshot
}

export const SELF_PIPELINE_TOPOLOGY_ID: Id = 'amadeus-self-pipeline'

const MAX_HISTORY = 16
const MAX_CONTROL_LOG = 16

const chooseSelfProfile = (input: SelfSituationInput): { readonly profile: SelfTopologyProfile; readonly reason: string } => {
  if (input.routeMode === 'checkpoint-negotiate' || (input.pendingCheckpointsCount ?? 0) > 0 && input.routeMode !== 'fast-direct') {
    return {
      profile: 'checkpoint-guard',
      reason: input.reasonHint || '检测到 1B 机械检查点，优先挂载机械守卫并阻断高风险下游执行',
    }
  }
  if (input.steeringHint) {
    return {
      profile: 'parallel-session-steer',
      reason: input.reasonHint || '检测到会话探查或纠偏意图，自动并行挂载 deliberation + SessionRelation(steer) 与前台语言支路',
    }
  }
  if (input.hasVisualObservation && input.routeMode === 'fast-direct') {
    return {
      profile: 'vision-sensory-attached',
      reason: input.reasonHint || '挂载单帧视觉感知支路（原图隔离于 edge.vision.raw-frames，仅向工作空间投影推理摘要）',
    }
  }
  if (input.routeMode === 'hybrid-orchestrated') {
    return {
      profile: 'parallel-work-orchestration',
      reason: input.reasonHint || '需要跨会话工作编排，自动切换为 Pipecat 双轨并行（前台语言表达 || 后台思维与工作空间同步）',
    }
  }
  if (input.interactionMode === 'voice-full-duplex') {
    return {
      profile: 'voice-full-duplex',
      reason: input.reasonHint || '全双工语音对话情境，启用音频直连边与 InterruptionFrame 抢话排干通道',
    }
  }
  return {
    profile: 'direct-speech',
    reason: input.reasonHint || '低延迟闲聊情境，旁路 deliberation 保持三节点直连（1x LLM）',
  }
}

const buildBranchesForProfile = (
  profile: SelfTopologyProfile,
  interactionMode: 'text' | 'voice-full-duplex',
  targetSessionId: Id | null,
  hasVisual: boolean,
): readonly SelfTopologyBranchView[] => {
  const branches: SelfTopologyBranchView[] = []
  if (interactionMode === 'voice-full-duplex' || profile === 'voice-full-duplex') {
    branches.push(
      Object.freeze({
        branchId: 'branch-voice-in',
        role: 'voice-media',
        stages: Object.freeze(['mic-in', 'vad', 'local-whisper-asr']),
        relationKind: 'media-edge',
      }),
    )
  }

  if (profile === 'checkpoint-guard') {
    branches.push(
      Object.freeze({
        branchId: 'branch-1b-guard',
        role: 'checkpoint-guard',
        stages: Object.freeze(['route-gate', '1b-mechanical-guard', 'workspace-reintegrate']),
        relationKind: 'workspace-projection',
      }),
      Object.freeze({
        branchId: 'branch-fg-speech',
        role: 'foreground-expression',
        stages: Object.freeze(['speech-composer', interactionMode === 'voice-full-duplex' ? 'tts -> speaker -> avatar' : 'ui-stream']),
        relationKind: 'direct-data',
      }),
    )
  } else if (profile === 'parallel-session-steer') {
    branches.push(
      Object.freeze({
        branchId: 'branch-fg-speech',
        role: 'foreground-expression',
        stages: Object.freeze(['input', 'speech-composer', interactionMode === 'voice-full-duplex' ? 'tts -> speaker -> avatar' : 'ui-stream']),
        relationKind: 'direct-data',
      }),
      Object.freeze({
        branchId: 'branch-session-steer',
        role: 'deliberation-steer',
        stages: Object.freeze([
          'probe-session-live',
          'deliberation',
          `session-steer(${targetSessionId ? targetSessionId.slice(0, 12) : 'active'})`,
          'workspace-intent-rev',
        ]),
        relationKind: 'session-control',
      }),
    )
  } else if (profile === 'parallel-work-orchestration') {
    branches.push(
      Object.freeze({
        branchId: 'branch-fg-speech',
        role: 'foreground-expression',
        stages: Object.freeze(['input', 'speech-composer', interactionMode === 'voice-full-duplex' ? 'tts -> speaker -> avatar' : 'ui-stream']),
        relationKind: 'direct-data',
      }),
      Object.freeze({
        branchId: 'branch-work-coord',
        role: 'deliberation-steer',
        stages: Object.freeze(['deliberation', 'workspace-projection', 'dsh-session-dispatch']),
        relationKind: 'workspace-projection',
      }),
    )
  } else {
    branches.push(
      Object.freeze({
        branchId: 'branch-fg-direct',
        role: 'foreground-expression',
        stages: Object.freeze(['input', 'speech-composer (1x LLM direct)', interactionMode === 'voice-full-duplex' ? 'tts -> speaker -> avatar' : 'ui-stream']),
        relationKind: 'direct-data',
      }),
    )
  }

  if (hasVisual || profile === 'vision-sensory-attached') {
    branches.push(
      Object.freeze({
        branchId: 'branch-sensory-vision',
        role: 'sensory-vision',
        stages: Object.freeze(['native-single-frame-camera', 'edge.vision.raw-frames', 'vision-observer (inference)', 'workspace-projection']),
        relationKind: 'media-edge',
      }),
    )
  }

  return Object.freeze(branches)
}

export function createSituationalTopologyController(options: {
  readonly principalId: Id
  readonly getGeneration: () => number
  readonly getCatalog: () => CompileCatalog
  readonly topologyRuntime: TopologyRuntime
  readonly buildGrants: (pipelineId: Id, nowMs: number) => GrantSnapshot
  readonly getInFlightCount?: () => number
}): SituationalTopologyController {
  let profile: SelfTopologyProfile = 'direct-speech'
  let revision = 0
  let interactionMode: 'text' | 'voice-full-duplex' = 'text'
  let targetSessionId: Id | null = null
  let reason = '初始低延迟直连自适配管线'
  let activeComponents: readonly Id[] = Object.freeze(['cap.cognition.speech-composer'])
  let branches: readonly SelfTopologyBranchView[] = buildBranchesForProfile('direct-speech', 'text', null, false)
  let updatedAt = Date.now()
  let frameSeq = 0
  let syncedDynamicTopologyId: Id | null = null
  const history: SelfTopologyTransition[] = []
  const controlLog: ControlFrameAuditEntry[] = []
  const pendingFrames = new Map<Id, { readonly correlationId: Id; readonly kind: ControlFrameKind }>()

  const buildSnapshot = (): SelfPipelineSnapshot => {
    const syncedTopo = syncedDynamicTopologyId ? options.topologyRuntime.getTopology(syncedDynamicTopologyId) : undefined
    const mounted =
      (syncedTopo && syncedTopo.status === 'active' ? syncedTopo : null) ??
      options.topologyRuntime.getTopology(SELF_PIPELINE_TOPOLOGY_ID) ??
      options.topologyRuntime.listTopologies().find((t) => t.status === 'active') ??
      null
    return Object.freeze({
      topologyId: mounted?.topologyId ?? SELF_PIPELINE_TOPOLOGY_ID,
      profile,
      revision,
      generation: options.getGeneration(),
      interactionMode,
      targetSessionId,
      reason,
      activeComponents,
      branches,
      mountedTopology: mounted,
      lastControlFrame: controlLog.length > 0 ? controlLog[controlLog.length - 1]! : null,
      recentControlFrames: Object.freeze([...controlLog]),
      history: Object.freeze([...history]),
      updatedAt,
    })
  }

  const reconfigure = (input: SelfSituationInput) => {
    const nowMs = input.nowMs ?? Date.now()
    const nextMode = input.interactionMode ?? interactionMode
    const nextTargetSid = input.targetSessionId !== undefined ? input.targetSessionId : targetSessionId
    const chosen = chooseSelfProfile({ ...input, interactionMode: nextMode })
    const nextBranches = buildBranchesForProfile(
      chosen.profile,
      nextMode,
      nextTargetSid,
      Boolean(input.hasVisualObservation),
    )

    const sameState =
      revision > 0 &&
      chosen.profile === profile &&
      nextMode === interactionMode &&
      nextTargetSid === targetSessionId &&
      nextBranches.length === branches.length
    if (sameState) {
      return Object.freeze({ changed: false, snapshot: buildSnapshot(), receipts: Object.freeze([]) })
    }

    const previousProfile = revision > 0 ? profile : null
    const catalog = options.getCatalog()
    const receipts: ControlReceipt[] = []
    let compiledOnRuntime = false
    let mountedRevision: number | null = null
    let nextComponents: readonly Id[] = activeComponents

    /* Attempt real catalog-driven 8-check compilation & CAS mount/amend of Amadeus's OWN self-pipeline. */
    const wantsObserve =
      chosen.profile === 'parallel-session-steer' ||
      chosen.profile === 'parallel-work-orchestration' ||
      chosen.profile === 'checkpoint-guard'
    const wantsDirectBypass =
      chosen.profile === 'direct-speech' ||
      chosen.profile === 'voice-full-duplex' ||
      chosen.profile === 'vision-sensory-attached'

    const synthGoal =
      chosen.profile === 'parallel-session-steer'
        ? '旁路双轨纠偏与会话探查并行工作空间同步'
        : chosen.profile === 'parallel-work-orchestration'
          ? '旁路双轨跨会话协作工作空间同步'
          : chosen.profile === 'voice-full-duplex'
            ? '全双工语音快速直连低延迟回复'
            : chosen.profile === 'vision-sensory-attached'
              ? '快速直连并挂载视觉推理工作空间同步'
              : chosen.profile === 'checkpoint-guard'
                ? '机械检查点工作空间旁路守卫'
                : '快速直连跳过思考低延迟回复'

    /* Prefer Amadeus's own cognitive/audio channels over demo sample-text counter when synthesizing self-pipeline. */
    const speechCap = catalog.components.find((c) => /speech/i.test(c.capabilityId))
    const preferredInputComp =
      speechCap
        ? catalog.components.find(
            (c) =>
              c.category === 'input-channel' &&
              c.capabilityId !== 'cap.text.in' &&
              c.outputs.some((o) => speechCap.inputs.some((i) => i.eventType === o.eventType)),
          ) ??
          catalog.components.find((c) => c.category === 'input-channel' && c.capabilityId !== 'cap.text.in')
        : undefined
    const preferredOutputComp =
      speechCap
        ? catalog.components.find(
            (c) =>
              c.category === 'output-channel' &&
              c.capabilityId !== 'cap.text.out' &&
              c.inputs.some((i) => speechCap.outputs.some((o) => o.eventType === i.eventType)),
          ) ??
          catalog.components.find((c) => c.category === 'output-channel' && c.capabilityId !== 'cap.text.out')
        : undefined

    const synth = synthesizeConstraintsFromCatalog(
      {
        goal: synthGoal,
        topologyId: SELF_PIPELINE_TOPOLOGY_ID,
        ...(preferredInputComp ? { preferredInputCapabilityId: preferredInputComp.capabilityId } : {}),
        ...(preferredOutputComp ? { preferredOutputCapabilityId: preferredOutputComp.capabilityId } : {}),
        bypassDeliberation: wantsDirectBypass,
        attachObserveBranch: wantsObserve,
        attachWorkspaceRelation: wantsObserve || chosen.profile === 'vision-sensory-attached',
        ...(chosen.profile === 'parallel-session-steer' && nextTargetSid
          ? { targetSessionId: nextTargetSid, sessionDelivery: input.sessionDelivery ?? 'steer' }
          : {}),
      },
      catalog,
      { generation: options.getGeneration(), createdBy: 'model' },
    )

    if (synth.ok) {
      const existing = options.topologyRuntime.getTopology(SELF_PIPELINE_TOPOLOGY_ID)
      const grants = options.buildGrants(SELF_PIPELINE_TOPOLOGY_ID, nowMs)
      if (!existing) {
        const mounted = options.topologyRuntime.mount({
          topologyId: SELF_PIPELINE_TOPOLOGY_ID,
          label: `Amadeus 自适配管线 (${chosen.profile})`,
          constraints: synth.constraints,
          grants,
          nowMs,
        })
        if (mounted.ok && mounted.topology) {
          compiledOnRuntime = true
          mountedRevision = mounted.topology.revision
          nextComponents = mounted.topology.selectedCapabilities
          receipts.push(...mounted.receipts)
        }
      } else {
        const amended = options.topologyRuntime.amend({
          topologyId: SELF_PIPELINE_TOPOLOGY_ID,
          expectedRevision: existing.revision,
          label: `Amadeus 自适配管线 (${chosen.profile})`,
          nextConstraints: synth.constraints,
          grants,
          nowMs,
        })
        if (amended.ok && amended.topology) {
          compiledOnRuntime = true
          mountedRevision = amended.topology.revision
          nextComponents = amended.topology.selectedCapabilities
          receipts.push(...amended.receipts)
        }
      }
    }

    if (!compiledOnRuntime) {
      /* R-1/R-6: Never fabricate control-applied when runtime compilation failed; emit honest receive(deferred) only. */
      nextComponents = Object.freeze(
        nextBranches.flatMap((b) => b.stages).filter((v, idx, arr) => arr.indexOf(v) === idx),
      )
      const gen = options.getGeneration()
      frameSeq += 1
      const fid = `self-reconfig-${frameSeq}`
      receipts.push(
        createReceipt({
          state: 'receive',
          receiptId: `rcpt-rx-${fid}`,
          requestMessageId: fid,
          correlationId: SELF_PIPELINE_TOPOLOGY_ID,
          participantId: 'amadeus-self-pipeline',
          targetId: SELF_PIPELINE_TOPOLOGY_ID,
          frameRevision: revision,
          generation: gen,
          recordedAt: nowMs,
          disposition: 'deferred',
          reason: `compile-unavailable:${chosen.profile}`,
        }),
      )
    }

    revision += 1
    profile = chosen.profile
    interactionMode = nextMode
    targetSessionId = nextTargetSid
    reason = chosen.reason
    activeComponents = nextComponents
    branches = nextBranches
    updatedAt = nowMs

    const transition: SelfTopologyTransition = Object.freeze({
      revision,
      profile,
      previousProfile,
      reason,
      targetSessionId,
      compiledOnRuntime,
      mountedRevision,
      activeComponents,
      branches,
      frameKind: 'TopologyReconfigFrame',
      recordedAt: nowMs,
    })
    history.push(transition)
    while (history.length > MAX_HISTORY) history.shift()

    frameSeq += 1
    controlLog.push(
      Object.freeze({
        frameId: `ctrl-reconfig-${frameSeq}`,
        kind: 'TopologyReconfigFrame',
        generation: options.getGeneration(),
        reason: `${previousProfile ?? 'init'} -> ${profile}: ${reason}`,
        receiptCount: receipts.length,
        recordedAt: nowMs,
      }),
    )
    while (controlLog.length > MAX_CONTROL_LOG) controlLog.shift()

    return Object.freeze({
      changed: true,
      snapshot: buildSnapshot(),
      receipts: Object.freeze(receipts),
    })
  }

  const dispatchControlFrame = (input: {
    readonly kind: ControlFrameKind
    readonly reason: string
    readonly correlationId?: Id
    readonly nowMs?: number
  }) => {
    const nowMs = input.nowMs ?? Date.now()
    const gen = options.getGeneration()
    frameSeq += 1
    const frame: PipelineControlFrame = Object.freeze({
      plane: 'control',
      frameId: `ctrl-${input.kind.toLowerCase()}-${frameSeq}`,
      kind: input.kind,
      generation: gen,
      correlationId: input.correlationId ?? SELF_PIPELINE_TOPOLOGY_ID,
      recordedAt: nowMs,
      priority: input.kind === 'InterruptionFrame' ? 'immediate' : 'high',
      reason: input.reason,
    })
    const remainingInFlight = Math.max(0, options.getInFlightCount?.() ?? 0)
    const drained = remainingInFlight === 0
    const receipts: ControlReceipt[] = [
      createReceipt({
        state: 'receive',
        receiptId: `rcpt-rx-${frame.frameId}`,
        requestMessageId: frame.frameId,
        correlationId: frame.correlationId,
        participantId: 'amadeus-self-pipeline',
        targetId: SELF_PIPELINE_TOPOLOGY_ID,
        frameRevision: revision,
        generation: gen,
        recordedAt: nowMs,
        disposition: 'accepted',
        reason: `${input.kind}:${input.reason}`,
      }),
      createReceipt({
        state: 'control-applied',
        receiptId: `rcpt-ap-${frame.frameId}`,
        requestMessageId: frame.frameId,
        correlationId: frame.correlationId,
        participantId: 'amadeus-self-pipeline',
        targetId: SELF_PIPELINE_TOPOLOGY_ID,
        frameRevision: revision,
        generation: gen,
        recordedAt: nowMs,
        reason: `${input.kind}:applied`,
      }),
    ]
    if (drained) {
      receipts.push(
        createReceipt({
          state: 'quiescent',
          receiptId: `rcpt-qu-${frame.frameId}`,
          requestMessageId: frame.frameId,
          correlationId: frame.correlationId,
          participantId: 'amadeus-self-pipeline',
          targetId: SELF_PIPELINE_TOPOLOGY_ID,
          frameRevision: revision,
          generation: gen,
          recordedAt: nowMs,
          reason: `${input.kind}:drained`,
        }),
      )
    } else {
      pendingFrames.set(frame.frameId, { correlationId: frame.correlationId, kind: frame.kind })
    }
    controlLog.push(
      Object.freeze({
        frameId: frame.frameId,
        kind: frame.kind,
        generation: gen,
        reason: frame.reason,
        receiptCount: receipts.length,
        recordedAt: nowMs,
      }),
    )
    while (controlLog.length > MAX_CONTROL_LOG) controlLog.shift()
    updatedAt = nowMs

    return Object.freeze({
      frame,
      drained,
      receipts: Object.freeze(receipts),
      snapshot: buildSnapshot(),
    })
  }

  const settleControlFrame = (frameId: Id, nowMs: number = Date.now()) => {
    const pending = pendingFrames.get(frameId)
    const remainingInFlight = Math.max(0, options.getInFlightCount?.() ?? 0)
    if (!pending || remainingInFlight > 0) {
      return Object.freeze({ settled: false, receipts: Object.freeze([]) })
    }
    pendingFrames.delete(frameId)
    const receipt = createReceipt({
      state: 'quiescent',
      receiptId: `rcpt-qu-${frameId}`,
      requestMessageId: frameId,
      correlationId: pending.correlationId,
      participantId: 'amadeus-self-pipeline',
      targetId: SELF_PIPELINE_TOPOLOGY_ID,
      frameRevision: revision,
      generation: options.getGeneration(),
      recordedAt: nowMs,
      reason: `${pending.kind}:drained`,
    })
    return Object.freeze({ settled: true, receipts: Object.freeze([receipt]) })
  }

  const syncMountedTopology = (
    topology: MountedTopology | null,
    syncReason = 'dynamic-topology-sync',
    nowMs: number = Date.now(),
  ): SelfPipelineSnapshot => {
    revision += 1
    updatedAt = nowMs
    if (topology && topology.status === 'active') {
      syncedDynamicTopologyId = topology.topologyId
      reason = syncReason
      const caps = topology.pipeline.nodes
        .map((n) => (n.kind === 'atomic' ? n.capabilityId : n.nodeId))
        .filter((x): x is Id => typeof x === 'string' && x.length > 0)
      if (caps.length > 0) activeComponents = Object.freeze([...caps])
      history.push(
        Object.freeze({
          revision,
          profile,
          previousProfile: profile,
          reason: syncReason,
          targetSessionId,
          compiledOnRuntime: true,
          mountedRevision: topology.revision,
          activeComponents,
          branches,
          frameKind: 'TopologyReconfigFrame' as const,
          recordedAt: nowMs,
        }),
      )
      while (history.length > MAX_HISTORY) history.shift()
    } else {
      syncedDynamicTopologyId = null
      reason = syncReason
    }
    return buildSnapshot()
  }

  return {
    reconfigure,
    dispatchControlFrame,
    settleControlFrame,
    syncMountedTopology,
    snapshot: buildSnapshot,
  }
}
