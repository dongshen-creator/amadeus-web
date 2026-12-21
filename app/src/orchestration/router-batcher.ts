/* Spec 026 · G2 (IR-2B): Router Trigger Batcher (V3), Honest Continuation Progress Tracker,
 * and 3-Way Perception Arbiter (Attention / Action / Expression) retiring global in-flight drops
 * and 2-way silent_absorb/proactive_speak brains.
 *
 * Guarantees (100% problem-agnostic, R-1 ~ R-6):
 *  - Triggers arriving while Router is in-flight coalesce into a single next batch (bounded queue -> `busy`).
 *  - Latency metrics (`lastBatchWallMs`, `amortizedDecisionMs`) are strictly real measured values (`null` before first run).
 *  - `inject` returning ok without real Worker execution NEVER counts as progressed (`stage: 'injected-unexecuted', progressed: false`).
 *  - Perception events ALWAYS commit to GW first (verifying `submitTemporalPacket` result), queue cleanly when slow cognition is in-flight,
 *    never disguise as user turns (`disguisedAsUserTurn: false`), and allow quiet/cooldown expression suppression alongside active authorized actions.
 */
import { createTemporalFoldedPacket } from './envelope.ts'
import type { Id } from './ir.ts'
import type { GlobalWorkspace } from './workspace.ts'

export interface RouterBatchMetrics {
  readonly inFlight: boolean
  readonly pendingQueueSize: number
  readonly batchesCompleted: number
  readonly batchesFailed: number
  readonly totalTriggersProcessed: number
  readonly lastBatchSize: number
  readonly lastBatchWallMs: number | null
  readonly amortizedDecisionMs: number | null
}

export interface RouterTriggerBatcherOptions<T> {
  readonly maxQueue?: number
  readonly now?: () => number
  readonly onDispatchBatch: (batch: readonly T[]) => Promise<{ readonly ok: boolean; readonly decisions?: number }>
}

export interface RouterTriggerBatcher<T> {
  enqueue(trigger: T): Promise<{ readonly ok: boolean; readonly code?: 'ok' | 'busy' | 'dispatch-error'; readonly batchSize?: number }>
  getMetrics(): RouterBatchMetrics
}

export function createRouterTriggerBatcher<T>(options: RouterTriggerBatcherOptions<T>): RouterTriggerBatcher<T> {
  const maxQueue = Math.max(1, Math.min(256, Math.floor(options.maxQueue ?? 32)))
  const now = options.now ?? (() => Date.now())

  interface PendingEntry {
    readonly trigger: T
    readonly resolve: (res: { readonly ok: boolean; readonly code?: 'ok' | 'busy' | 'dispatch-error'; readonly batchSize?: number }) => void
  }

  const queue: PendingEntry[] = []
  let inFlight = false
  let batchesCompleted = 0
  let batchesFailed = 0
  let totalTriggersProcessed = 0
  let lastBatchSize = 0
  let lastBatchWallMs: number | null = null
  let amortizedDecisionMs: number | null = null

  const pump = async (): Promise<void> => {
    if (inFlight || queue.length === 0) return
    inFlight = true
    try {
      while (queue.length > 0) {
        const batchEntries = queue.splice(0, queue.length)
        const triggers = batchEntries.map((e) => e.trigger)
        const t0 = now()
        let ok = false
        try {
          const out = await options.onDispatchBatch(Object.freeze(triggers))
          ok = Boolean(out?.ok)
        } catch {
          ok = false
        }
        const elapsed = Math.max(0, now() - t0)
        if (ok) {
          batchesCompleted += 1
          totalTriggersProcessed += triggers.length
          lastBatchSize = triggers.length
          lastBatchWallMs = elapsed
          amortizedDecisionMs = triggers.length > 0 ? Number((elapsed / triggers.length).toFixed(2)) : null
        } else {
          batchesFailed += 1
        }
        for (const entry of batchEntries) {
          entry.resolve(Object.freeze({ ok, code: ok ? 'ok' : 'dispatch-error', batchSize: triggers.length }))
        }
      }
    } finally {
      inFlight = false
    }
  }

  return {
    enqueue(trigger) {
      if (queue.length >= maxQueue) {
        return Promise.resolve(Object.freeze({ ok: false, code: 'busy' as const }))
      }
      return new Promise((resolve) => {
        queue.push({ trigger, resolve })
        if (!inFlight) {
          void pump()
        }
      })
    },

    getMetrics() {
      return Object.freeze({
        inFlight,
        pendingQueueSize: queue.length,
        batchesCompleted,
        batchesFailed,
        totalTriggersProcessed,
        lastBatchSize,
        lastBatchWallMs,
        amortizedDecisionMs,
      })
    },
  }
}

export type ContinuationStage =
  | 'requested'
  | 'injected-unexecuted'
  | 'woken'
  | 'started'
  | 'verified'
  | 'failed'
  | 'cancelled'

export interface ContinuationRecord {
  readonly continuationId: Id
  readonly workId: Id
  readonly sessionId: Id
  readonly stage: ContinuationStage
  readonly progressed: boolean
  readonly requestedAt: number
  readonly injectedAt: number | null
  readonly wokenAt: number | null
  readonly startedAt: number | null
  readonly verifiedAt: number | null
  readonly stepId: string | null
  readonly verifiedEvidenceId: Id | null
  readonly summary: string | null
  readonly updatedAt: number
}

export interface ContinuationProgressTracker {
  requestContinuation(input: { readonly workId: Id; readonly sessionId: Id; readonly nowMs?: number }): ContinuationRecord
  recordInjected(continuationId: Id, nowMs?: number): ContinuationRecord | null
  recordWoken(continuationId: Id, nowMs?: number): ContinuationRecord | null
  recordExecutionStarted(continuationId: Id, stepId: string, nowMs?: number): ContinuationRecord | null
  recordVerifiedOutcome(continuationId: Id, evidenceId: Id, summary: string, nowMs?: number): ContinuationRecord | null
  recordFailure(continuationId: Id, reason: string, nowMs?: number): ContinuationRecord | null
  recordCancelled(continuationId: Id, reason?: string, nowMs?: number): ContinuationRecord | null
  getStatus(continuationId: Id): ContinuationRecord | null
  listAll(): readonly ContinuationRecord[]
}

const TERMINAL_CONTINUATION_STAGES: ReadonlySet<ContinuationStage> = new Set(['verified', 'failed', 'cancelled'])

export function createContinuationProgressTracker(options: { readonly maxEntries?: number } = {}): ContinuationProgressTracker {
  const maxEntries = Math.max(16, Math.min(1024, Math.floor(options.maxEntries ?? 256)))
  const records = new Map<Id, ContinuationRecord>()
  let seq = 0

  const prune = (): void => {
    while (records.size > maxEntries) {
      const oldest = records.keys().next().value
      if (oldest === undefined) break
      records.delete(oldest)
    }
  }

  return {
    requestContinuation(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const continuationId = `cont-${++seq}-${ts}`
      const rec: ContinuationRecord = Object.freeze({
        continuationId,
        workId: input.workId,
        sessionId: input.sessionId,
        stage: 'requested',
        progressed: false,
        requestedAt: ts,
        injectedAt: null,
        wokenAt: null,
        startedAt: null,
        verifiedAt: null,
        stepId: null,
        verifiedEvidenceId: null,
        summary: null,
        updatedAt: ts,
      })
      records.set(continuationId, rec)
      prune()
      return rec
    },

    recordInjected(continuationId, nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      /* Injecting text into a session inbox NEVER proves the worker actually started executing! */
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: prev.stage === 'requested' ? 'injected-unexecuted' : prev.stage,
        progressed: prev.stage === 'started',
        injectedAt: prev.injectedAt ?? nowMs,
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    recordWoken(continuationId, nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: prev.stage === 'requested' || prev.stage === 'injected-unexecuted' ? 'woken' : prev.stage,
        progressed: prev.stage === 'started',
        wokenAt: prev.wokenAt ?? nowMs,
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    recordExecutionStarted(continuationId, stepId, nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: 'started',
        progressed: true,
        startedAt: prev.startedAt ?? nowMs,
        stepId: String(stepId || 'step').slice(0, 80),
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    recordVerifiedOutcome(continuationId, evidenceId, summary, nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      /* Cannot jump directly from unexecuted/requested to verified without started/woken execution! */
      if (prev.stage === 'requested' || prev.stage === 'injected-unexecuted') return prev
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: 'verified',
        progressed: true,
        verifiedAt: nowMs,
        verifiedEvidenceId: evidenceId,
        summary: String(summary || '').slice(0, 240),
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    recordFailure(continuationId, reason, nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: 'failed',
        progressed: false,
        summary: String(reason || 'failed').slice(0, 240),
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    recordCancelled(continuationId, reason = 'cancelled', nowMs = Date.now()) {
      const prev = records.get(continuationId)
      if (!prev || TERMINAL_CONTINUATION_STAGES.has(prev.stage)) return prev ?? null
      const next: ContinuationRecord = Object.freeze({
        ...prev,
        stage: 'cancelled',
        progressed: false,
        summary: String(reason || 'cancelled').slice(0, 240),
        updatedAt: nowMs,
      })
      records.set(continuationId, next)
      return next
    },

    getStatus(continuationId) {
      return records.get(continuationId) ?? null
    },

    listAll() {
      return Object.freeze([...records.values()])
    },
  }
}

export type PerceptionAttentionDecision = 'ignore' | 'fold-to-bucket' | 'focus'
export type PerceptionActionDecision = 'none' | 'dispatch-worker' | 'modulate-attention'
export type PerceptionExpressionDecision = 'silent' | 'defer' | 'text-only' | 'speak'

export interface PerceptionThreeWayEvent {
  readonly eventId: Id
  readonly sourceNodeId: Id
  readonly summary: string
  readonly salienceScore: number
  readonly priority?: 'normal' | 'high' | 'urgent'
  readonly inCooldown?: boolean
  readonly quietMode?: boolean
  readonly ttsEnabled?: boolean
  readonly hasAuthorizedCommitment?: boolean
  readonly commitmentId?: Id | null
  readonly nowMs?: number
}

export interface PerceptionThreeWayResult {
  readonly ok: boolean
  readonly eventId: Id
  readonly admittedToGw: boolean
  readonly droppedWhileInFlight: boolean
  readonly disguisedAsUserTurn: false
  readonly attentionDecision: PerceptionAttentionDecision
  readonly actionDecision: PerceptionActionDecision
  readonly expressionDecision: PerceptionExpressionDecision
  readonly reason: string
}

export interface PerceptionThreeWayArbiterOptions {
  readonly workspace: GlobalWorkspace
  readonly maxQueue?: number
  readonly onEvaluate?: (ev: PerceptionThreeWayEvent) => Promise<{
    readonly attention: PerceptionAttentionDecision
    readonly action: PerceptionActionDecision
    readonly expression: PerceptionExpressionDecision
    readonly reason?: string
  }>
}

export interface PerceptionThreeWayArbiter {
  submit(ev: PerceptionThreeWayEvent): Promise<PerceptionThreeWayResult>
  getQueueSize(): number
}

export function createPerceptionThreeWayArbiter(options: PerceptionThreeWayArbiterOptions): PerceptionThreeWayArbiter {
  const maxQueue = Math.max(4, Math.min(128, Math.floor(options.maxQueue ?? 32)))
  interface QueuedPerception {
    readonly ev: PerceptionThreeWayEvent
    readonly resolve: (res: PerceptionThreeWayResult) => void
  }
  const pending: QueuedPerception[] = []
  let inFlight = false

  const admitImmediatelyToGw = (ev: PerceptionThreeWayEvent): { readonly ok: boolean; readonly code?: string } => {
    const ts = typeof ev.nowMs === 'number' && Number.isFinite(ev.nowMs) ? ev.nowMs : Date.now()
    const pkt = createTemporalFoldedPacket({
      tier: 'component-gw',
      nodeId: ev.sourceNodeId,
      messageId: ev.eventId,
      correlationId: ev.commitmentId ?? `corr-perc-${ev.eventId}`,
      generation: options.workspace.snapshot().generation,
      observedAt: ts,
      expiresAt: ts + 300_000,
      stage: 'observed',
      summary: ev.summary.slice(0, 220),
      provenance: 'inference',
      salience: {
        mode: ev.hasAuthorizedCommitment ? 'prompted-target' : 'unprompted-anomaly',
        score: Math.max(0, Math.min(1, ev.salienceScore)),
      },
      dataPurpose: 'internal-record',
    })
    const admitted = options.workspace.submitTemporalPacket(pkt, { nowMs: ts })
    return admitted.ok ? { ok: true } : { ok: false, code: admitted.code }
  }

  const processOne = async (ev: PerceptionThreeWayEvent): Promise<PerceptionThreeWayResult> => {
    /* Step 2: 3 independent decisions (attention / action / expression) — quiet/cooldown ONLY gates expression, NEVER blocks authorized action! */
    const mechanicallySilenced = Boolean((ev.quietMode || ev.inCooldown) && ev.priority !== 'urgent')
    const wantSpeak = ev.hasAuthorizedCommitment || ev.salienceScore >= 0.85
    let attentionDecision: PerceptionAttentionDecision = ev.salienceScore >= 0.7 ? 'focus' : 'fold-to-bucket'
    let actionDecision: PerceptionActionDecision = ev.hasAuthorizedCommitment ? 'dispatch-worker' : 'none'
    let expressionDecision: PerceptionExpressionDecision = mechanicallySilenced
      ? 'silent'
      : wantSpeak
        ? ev.ttsEnabled === false
          ? 'text-only'
          : 'speak'
        : 'silent'
    let reason = 'deterministic-three-way'

    if (typeof options.onEvaluate === 'function') {
      try {
        const custom = await options.onEvaluate(ev)
        if (custom) {
          attentionDecision = custom.attention
          actionDecision = custom.action
          expressionDecision = custom.expression
          reason = custom.reason || 'evaluated-three-way'
        }
      } catch (err) {
        reason = `evaluator-error:${err instanceof Error ? err.message : String(err)}`
      }
    }

    /* R-5 mechanical guard precedence: custom LLM evaluator CANNOT bypass quietMode/inCooldown or TTS-off! */
    if (mechanicallySilenced && (expressionDecision === 'speak' || expressionDecision === 'text-only')) {
      expressionDecision = 'silent'
      reason = `${reason}|r5-restraint-clamped`
    } else if (ev.ttsEnabled === false && expressionDecision === 'speak') {
      expressionDecision = 'text-only'
      reason = `${reason}|tts-off-text-only`
    }

    return Object.freeze({
      ok: true,
      eventId: ev.eventId,
      admittedToGw: true,
      droppedWhileInFlight: false,
      disguisedAsUserTurn: false as const,
      attentionDecision,
      actionDecision,
      expressionDecision,
      reason,
    })
  }

  const drain = async (): Promise<void> => {
    if (inFlight) return
    inFlight = true
    try {
      while (pending.length > 0) {
        const next = pending.shift()!
        const res = await processOne(next.ev)
        next.resolve(res)
      }
    } finally {
      inFlight = false
    }
  }

  return {
    submit(ev) {
      /* Step 1: Mechanical GW admission happens IMMEDIATELY on arrival — even while slow cognition is in-flight or queue is full! */
      const admitted = admitImmediatelyToGw(ev)
      if (!admitted.ok) {
        return Promise.resolve(
          Object.freeze({
            ok: false,
            eventId: ev.eventId,
            admittedToGw: false,
            droppedWhileInFlight: false,
            disguisedAsUserTurn: false as const,
            attentionDecision: 'ignore' as const,
            actionDecision: 'none' as const,
            expressionDecision: 'silent' as const,
            reason: `gw-admission-rejected:${admitted.code ?? 'rejected'}`,
          }),
        )
      }
      if (pending.length >= maxQueue) {
        /* If queue is full and incoming is urgent/high, evict oldest normal item rather than dropping urgent event */
        const isHigh = ev.priority === 'urgent' || ev.priority === 'high' || ev.hasAuthorizedCommitment
        const normalIdx = isHigh ? pending.findIndex((p) => p.ev.priority !== 'urgent' && p.ev.priority !== 'high' && !p.ev.hasAuthorizedCommitment) : -1
        if (normalIdx >= 0) {
          const [evicted] = pending.splice(normalIdx, 1)
          evicted!.resolve(
            Object.freeze({
              ok: false,
              eventId: evicted!.ev.eventId,
              admittedToGw: true,
              droppedWhileInFlight: true,
              disguisedAsUserTurn: false as const,
              attentionDecision: 'fold-to-bucket',
              actionDecision: 'none',
              expressionDecision: 'silent',
              reason: 'queue-backpressure-evicted-low-priority',
            }),
          )
        } else {
          return Promise.resolve(
            Object.freeze({
              ok: false,
              eventId: ev.eventId,
              admittedToGw: true,
              droppedWhileInFlight: true,
              disguisedAsUserTurn: false as const,
              attentionDecision: 'fold-to-bucket',
              actionDecision: 'none',
              expressionDecision: 'silent',
              reason: 'queue-full-busy',
            }),
          )
        }
      }
      return new Promise((resolve) => {
        pending.push({ ev, resolve })
        if (!inFlight) void drain()
      })
    },

    getQueueSize: () => pending.length,
  }
}
