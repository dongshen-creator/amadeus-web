/* M2-G2 MOSS-VL-Style Spatiotemporal Salience Gating & Async Main-Brain Proactive Engine.
 * - Normalizes ALL variable-FPS node observations with absolute timestamps (absTime, deltaT, duration)
 * - Dual-path salience gating:
 *     1. Top-down prompted-target matching (keywords/description/nodeIds)
 *     2. Bottom-up unprompted spatiotemporal anomaly (error-spike / abnormal-stall by wall duration / change-spike)
 * - Wakes an async high-freedom main-brain evaluator returning:
 *     'speak-now' | 'absorb-silently' | 'act-proactively'
 * - Mechanically enforces anti-storm refractory spacing, R-6 secret redaction, and R-5 DND guardrail. */
import type { Id } from './ir.ts'
import type { SalienceIgnitionMode, SalienceIgnitionSignal } from './amadeus-node.ts'
import { redactInspectPayload } from './amadeus-node.ts'

export type SpatiotemporalAnomalyKind = 'error-spike' | 'abnormal-stall' | 'change-spike' | 'node-salience'
export type MainBrainProactiveAction = 'speak-now' | 'absorb-silently' | 'act-proactively'

export interface PromptedSalienceTarget {
  readonly targetId: Id
  readonly description: string
  readonly keywords: readonly string[]
  readonly nodeIds?: readonly Id[]
  readonly minScore?: number
  readonly createdAt: number
  readonly expiresAt?: number
}

export interface AddPromptedTargetInput {
  readonly targetId: Id
  readonly description: string
  readonly keywords: readonly string[]
  readonly nodeIds?: readonly Id[]
  readonly minScore?: number
  readonly ttlMs?: number
  readonly nowMs?: number
}

export interface SpatiotemporalObservationInput {
  readonly nodeId: Id
  readonly absTime?: number
  readonly summary: string
  readonly activityState?: 'idle' | 'running' | 'waiting' | 'completed' | 'error'
  readonly stateHash?: string
  readonly isError?: boolean
  readonly changeScore?: number
  readonly inspectCursor?: string | number
  readonly stallThresholdMs?: number
  readonly changeThreshold?: number
  readonly doNotDisturb?: boolean
  readonly emergency?: boolean
  readonly bypassRefractory?: boolean
}

export interface MainBrainDecisionInput {
  readonly action: MainBrainProactiveAction
  readonly reason?: string
  readonly utterance?: string
  readonly proactiveTask?: Readonly<Record<string, unknown>>
}

export interface EffectiveMainBrainDecision {
  readonly action: MainBrainProactiveAction
  readonly effectiveAction: MainBrainProactiveAction
  readonly reason: string
  readonly dndDeferred: boolean
  readonly utterance?: string
  readonly proactiveTask?: Readonly<Record<string, unknown>>
}

export interface SpatiotemporalIgnitionEvent {
  readonly ignitionId: string
  readonly nodeId: Id
  readonly absTime: number
  readonly deltaT: number
  readonly duration: number
  readonly mode: SalienceIgnitionMode
  readonly score: number
  readonly summary: string
  readonly inspectCursor?: string | number
  readonly matchedTargetId?: Id
  readonly anomalyKind?: SpatiotemporalAnomalyKind
  readonly brainDecision?: EffectiveMainBrainDecision
}

export interface SpatiotemporalEvaluationResult {
  readonly ok: boolean
  readonly ignited: boolean
  readonly suppressedReason?: string
  readonly nodeId: Id
  readonly absTime: number
  readonly deltaT: number
  readonly duration: number
  readonly mode?: SalienceIgnitionMode
  readonly score: number
  readonly matchedTargetId?: Id
  readonly anomalyKind?: SpatiotemporalAnomalyKind
  readonly ignition?: SpatiotemporalIgnitionEvent
  readonly brainDecision?: EffectiveMainBrainDecision
}

export interface SpatiotemporalSalienceMetrics {
  readonly totalObservations: number
  readonly totalIgnitions: number
  readonly promptedIgnitions: number
  readonly anomalyIgnitions: number
  readonly refractorySuppressed: number
  readonly activeTargets: number
  readonly trackedNodes: number
  readonly recentIgnitions: readonly SpatiotemporalIgnitionEvent[]
}

export type MainBrainEvaluator = (
  ignition: SpatiotemporalIgnitionEvent,
) => Promise<MainBrainDecisionInput | null | undefined> | MainBrainDecisionInput | null | undefined

export interface SpatiotemporalSalienceEngine {
  addPromptedTarget(input: AddPromptedTargetInput): PromptedSalienceTarget
  removePromptedTarget(targetId: Id): boolean
  listPromptedTargets(nowMs?: number): readonly PromptedSalienceTarget[]
  setMainBrainEvaluator(evaluator: MainBrainEvaluator | null): void
  setDefaultDnd(dnd: boolean): void
  evaluateObservation(input: SpatiotemporalObservationInput): Promise<SpatiotemporalEvaluationResult>
  ingestNodeIgnition(signal: SalienceIgnitionSignal, opts?: { readonly doNotDisturb?: boolean }): Promise<SpatiotemporalEvaluationResult>
  subscribeIgnitions(listener: (event: SpatiotemporalIgnitionEvent) => void): () => void
  getMetrics(): SpatiotemporalSalienceMetrics
  dispose(): void
}

interface PerNodeTemporalState {
  lastAbsTime: number
  stateEnteredAt: number
  lastStateHash: string
  lastActivityState: string
  lastIgnitionAt: number
}

const ERROR_SPIKE_RE =
  /(?:\b(?:fatal|error|exception|crash|panic|failed|econnrefused|econnreset|etimedout|oom|segfault)\b|TS\d{4}|报错|崩溃|失败|超时|异常终止)/i

const DEFAULT_STALL_THRESHOLD_MS = 45_000
const DEFAULT_CHANGE_THRESHOLD = 0.32
const DEFAULT_REFRACTORY_MS = 800
const MAX_RECENT_IGNITIONS = 64

export function createSpatiotemporalSalienceEngine(options?: {
  readonly minIgnitionGapMs?: number
  readonly defaultStallThresholdMs?: number
  readonly defaultChangeThreshold?: number
}): SpatiotemporalSalienceEngine {
  const minIgnitionGapMs = Math.max(0, options?.minIgnitionGapMs ?? DEFAULT_REFRACTORY_MS)
  const defaultStallThresholdMs = Math.max(1000, options?.defaultStallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS)
  const defaultChangeThreshold = Math.max(0.05, Math.min(0.95, options?.defaultChangeThreshold ?? DEFAULT_CHANGE_THRESHOLD))

  let disposed = false
  let defaultDnd = false
  let ignitionSeq = 0
  let totalObservations = 0
  let totalIgnitions = 0
  let promptedIgnitions = 0
  let anomalyIgnitions = 0
  let refractorySuppressed = 0
  let mainBrainEvaluator: MainBrainEvaluator | null = null

  const targets = new Map<Id, PromptedSalienceTarget>()
  const nodeStates = new Map<Id, PerNodeTemporalState>()
  const recentIgnitions: SpatiotemporalIgnitionEvent[] = []
  const listeners = new Set<(event: SpatiotemporalIgnitionEvent) => void>()

  const pruneExpiredTargets = (nowMs: number): void => {
    for (const [id, tgt] of targets) {
      if (tgt.expiresAt !== undefined && tgt.expiresAt <= nowMs) {
        targets.delete(id)
      }
    }
  }

  const matchPromptedTarget = (
    nodeId: Id,
    summaryLower: string,
    nowMs: number,
  ): { readonly target: PromptedSalienceTarget; readonly score: number } | null => {
    pruneExpiredTargets(nowMs)
    for (const tgt of targets.values()) {
      if (tgt.nodeIds && tgt.nodeIds.length > 0 && !tgt.nodeIds.includes(nodeId)) continue
      for (const kw of tgt.keywords) {
        if (kw && summaryLower.includes(kw)) {
          return { target: tgt, score: Math.max(0.9, tgt.minScore ?? 0.85) }
        }
      }
    }
    return null
  }

  const dispatchToMainBrain = async (
    baseEvent: SpatiotemporalIgnitionEvent,
    dndActive: boolean,
    emergency: boolean,
  ): Promise<EffectiveMainBrainDecision> => {
    let raw: MainBrainDecisionInput | null | undefined = null
    if (mainBrainEvaluator) {
      try {
        raw = await mainBrainEvaluator(baseEvent)
      } catch {
        raw = null
      }
    }
    const chosenAction: MainBrainProactiveAction =
      raw?.action === 'speak-now' || raw?.action === 'absorb-silently' || raw?.action === 'act-proactively'
        ? raw.action
        : baseEvent.score >= 0.85
          ? 'speak-now'
          : 'absorb-silently'
    const dndDeferred = dndActive && !emergency && chosenAction === 'speak-now'
    const effectiveAction: MainBrainProactiveAction = dndDeferred ? 'absorb-silently' : chosenAction
    return Object.freeze({
      action: chosenAction,
      effectiveAction,
      reason: String(raw?.reason || (dndDeferred ? 'dnd-deferred-to-silent-absorb' : 'salience-threshold-crossed')).slice(0, 200),
      dndDeferred,
      ...(typeof raw?.utterance === 'string' && raw.utterance.trim()
        ? { utterance: String(redactInspectPayload(raw.utterance).value).slice(0, 600) }
        : {}),
      ...(raw?.proactiveTask ? { proactiveTask: raw.proactiveTask } : {}),
    })
  }

  const recordAndEmit = (ev: SpatiotemporalIgnitionEvent): void => {
    recentIgnitions.push(ev)
    while (recentIgnitions.length > MAX_RECENT_IGNITIONS) recentIgnitions.shift()
    for (const fn of listeners) {
      try {
        fn(ev)
      } catch {
        /* isolate subscriber */
      }
    }
  }

  const evaluateObservation = async (
    input: SpatiotemporalObservationInput,
  ): Promise<SpatiotemporalEvaluationResult> => {
    const absTime =
      typeof input.absTime === 'number' && Number.isFinite(input.absTime) && input.absTime > 0
        ? input.absTime
        : Date.now()
    if (disposed) {
      return Object.freeze({
        ok: false,
        ignited: false,
        suppressedReason: 'disposed',
        nodeId: input.nodeId,
        absTime,
        deltaT: 0,
        duration: 0,
        score: 0,
      })
    }

    totalObservations += 1
    const cleanSummary = String(redactInspectPayload(String(input.summary ?? '')).value).trim().slice(0, 400)
    const summaryLower = cleanSummary.toLowerCase()
    const actState = input.activityState ?? 'idle'
    const hash = input.stateHash ?? `${actState}:${cleanSummary.slice(0, 96)}`

    const prev = nodeStates.get(input.nodeId)
    let deltaT = 0
    let duration = 0
    if (!prev) {
      nodeStates.set(input.nodeId, {
        lastAbsTime: absTime,
        stateEnteredAt: absTime,
        lastStateHash: hash,
        lastActivityState: actState,
        lastIgnitionAt: 0,
      })
    } else {
      deltaT = Math.max(0, absTime - prev.lastAbsTime)
      if (hash === prev.lastStateHash && actState === prev.lastActivityState) {
        duration = Math.max(0, absTime - prev.stateEnteredAt)
      } else {
        prev.stateEnteredAt = absTime
        prev.lastStateHash = hash
        prev.lastActivityState = actState
        duration = 0
      }
      prev.lastAbsTime = absTime
    }
    const stateRef = nodeStates.get(input.nodeId)!

    /* Path 1 (Top-Down): Prompted-target matching */
    let mode: SalienceIgnitionMode | undefined
    let score = 0
    let matchedTargetId: Id | undefined
    let anomalyKind: SpatiotemporalAnomalyKind | undefined

    const matched = matchPromptedTarget(input.nodeId, summaryLower, absTime)
    if (matched) {
      mode = 'prompted-target'
      score = matched.score
      matchedTargetId = matched.target.targetId
    } else {
      /* Path 2 (Bottom-Up): Unprompted spatiotemporal anomaly */
      const isErr = Boolean(input.isError) || actState === 'error' || ERROR_SPIKE_RE.test(cleanSummary)
      const stallMs = Math.max(1000, input.stallThresholdMs ?? defaultStallThresholdMs)
      const isStalled = (actState === 'running' || actState === 'waiting') && duration >= stallMs
      const chgScore = typeof input.changeScore === 'number' && Number.isFinite(input.changeScore) ? Math.max(0, Math.min(1, input.changeScore)) : 0
      const chgThresh = Math.max(0.05, Math.min(0.95, input.changeThreshold ?? defaultChangeThreshold))

      if (isErr) {
        mode = 'unprompted-anomaly'
        anomalyKind = 'error-spike'
        score = 0.92
      } else if (isStalled) {
        mode = 'unprompted-anomaly'
        anomalyKind = 'abnormal-stall'
        score = Number(Math.min(0.95, 0.72 + 0.15 * (duration / stallMs - 1)).toFixed(3))
      } else if (chgScore >= chgThresh) {
        mode = 'unprompted-anomaly'
        anomalyKind = 'change-spike'
        score = chgScore
      }
    }

    if (!mode) {
      return Object.freeze({
        ok: true,
        ignited: false,
        nodeId: input.nodeId,
        absTime,
        deltaT,
        duration,
        score,
      })
    }

    /* Anti-storm refractory guard (allows second-level ignition while preventing millisecond floods). */
    if (
      !input.bypassRefractory &&
      !input.emergency &&
      stateRef.lastIgnitionAt > 0 &&
      absTime - stateRef.lastIgnitionAt < minIgnitionGapMs
    ) {
      refractorySuppressed += 1
      return Object.freeze({
        ok: true,
        ignited: false,
        suppressedReason: 'refractory-window',
        nodeId: input.nodeId,
        absTime,
        deltaT,
        duration,
        mode,
        score,
        ...(matchedTargetId ? { matchedTargetId } : {}),
        ...(anomalyKind ? { anomalyKind } : {}),
      })
    }

    stateRef.lastIgnitionAt = absTime
    ignitionSeq += 1
    totalIgnitions += 1
    if (mode === 'prompted-target') promptedIgnitions += 1
    else anomalyIgnitions += 1

    const baseEvent: SpatiotemporalIgnitionEvent = Object.freeze({
      ignitionId: `ign-${ignitionSeq}-${absTime}`,
      nodeId: input.nodeId,
      absTime,
      deltaT,
      duration,
      mode,
      score,
      summary: cleanSummary,
      ...(input.inspectCursor !== undefined ? { inspectCursor: input.inspectCursor } : {}),
      ...(matchedTargetId ? { matchedTargetId } : {}),
      ...(anomalyKind ? { anomalyKind } : {}),
    })

    const dndActive = input.doNotDisturb !== undefined ? Boolean(input.doNotDisturb) : defaultDnd
    const brainDecision = await dispatchToMainBrain(baseEvent, dndActive, Boolean(input.emergency))
    const finalEvent: SpatiotemporalIgnitionEvent = Object.freeze({
      ...baseEvent,
      brainDecision,
    })
    recordAndEmit(finalEvent)

    return Object.freeze({
      ok: true,
      ignited: true,
      nodeId: input.nodeId,
      absTime,
      deltaT,
      duration,
      mode,
      score,
      ...(matchedTargetId ? { matchedTargetId } : {}),
      ...(anomalyKind ? { anomalyKind } : {}),
      ignition: finalEvent,
      brainDecision,
    })
  }

  const ingestNodeIgnition = async (
    signal: SalienceIgnitionSignal,
    opts?: { readonly doNotDisturb?: boolean },
  ): Promise<SpatiotemporalEvaluationResult> => {
    return await evaluateObservation({
      nodeId: signal.nodeId,
      absTime: signal.absTime,
      summary: signal.summary,
      changeScore: signal.score,
      ...(signal.inspectCursor !== undefined ? { inspectCursor: signal.inspectCursor } : {}),
      ...(opts?.doNotDisturb !== undefined ? { doNotDisturb: opts.doNotDisturb } : {}),
      changeThreshold: 0.5,
    })
  }

  return {
    addPromptedTarget: (input) => {
      const now = input.nowMs ?? Date.now()
      const target: PromptedSalienceTarget = Object.freeze({
        targetId: input.targetId.trim(),
        description: String(input.description || '').trim().slice(0, 240),
        keywords: Object.freeze(
          (input.keywords ?? [])
            .map((k) => String(k || '').trim().toLowerCase())
            .filter(Boolean)
            .slice(0, 16),
        ),
        ...(input.nodeIds && input.nodeIds.length > 0 ? { nodeIds: Object.freeze([...input.nodeIds]) } : {}),
        ...(typeof input.minScore === 'number' ? { minScore: Math.max(0.1, Math.min(1, input.minScore)) } : {}),
        createdAt: now,
        ...(typeof input.ttlMs === 'number' && input.ttlMs > 0 ? { expiresAt: now + input.ttlMs } : {}),
      })
      targets.set(target.targetId, target)
      return target
    },
    removePromptedTarget: (targetId) => targets.delete(targetId),
    listPromptedTargets: (nowMs = Date.now()) => {
      pruneExpiredTargets(nowMs)
      return Object.freeze([...targets.values()])
    },
    setMainBrainEvaluator: (evaluator) => {
      mainBrainEvaluator = evaluator
    },
    setDefaultDnd: (dnd) => {
      defaultDnd = Boolean(dnd)
    },
    evaluateObservation,
    ingestNodeIgnition,
    subscribeIgnitions: (listener) => {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getMetrics: () =>
      Object.freeze({
        totalObservations,
        totalIgnitions,
        promptedIgnitions,
        anomalyIgnitions,
        refractorySuppressed,
        activeTargets: targets.size,
        trackedNodes: nodeStates.size,
        recentIgnitions: Object.freeze(recentIgnitions.slice(-16)),
      }),
    dispose: () => {
      disposed = true
      mainBrainEvaluator = null
      listeners.clear()
      targets.clear()
      nodeStates.clear()
      recentIgnitions.length = 0
    },
  }
}
