/* Spec 026 · Group G8: Three-Timescale Immediate Reflex, Slow Deliberation Validation & GW-Disconnected Degraded Autonomy.
 *
 * Architectural guarantees (R-1~R-6, D1~D4, zero domain terms):
 * - Three timescales strictly decoupled:
 *     1. `local-reflex`: synchronous fast deterministic local reaction; NEVER awaits slow GW deliberation.
 *     2. `context-sync`: bounded projection into GW when connected, or bounded local evidence buffer when degraded.
 *     3. `gw-deliberation`: asynchronous slow model deliberation; late results validate connectivity epoch, generation,
 *        frame revision, evidence integrity, grant validity, GW reachability, and secret cleanliness BEFORE applying.
 * - Declarative degraded autonomy: when GW is disconnected or admission-blocked, ONLY explicitly declared safe local
 *   capabilities (`local-observe`, `local-compute`, `safety-protect`, `resource-release`, `bounded-evidence-buffer`)
 *   may run. ALL new subject commitments, external expressions, and external side effects are mechanically suspended.
 * - Reconnect reconciliation: latched once degraded until `reconnectAndReconcile()` succeeds; verifies GW reachability,
 *   generation, grants, latest intent, and state; reconciles bounded degraded local evidence back into GW; NEVER
 *   replays stale degraded expressions, actions, or commitments (zero split-brain second personality).
 * - Honest telemetry: latency p50/p95 are computed exclusively from genuine measurements (`null` / `'unmeasured'` when 0 samples).
 */
import { createTemporalFoldedPacket, utf8ByteLength } from './envelope.ts'
import type { Id, JsonValue } from './ir.ts'
import type { GlobalWorkspace } from './workspace.ts'

export type TimescaleKind = 'local-reflex' | 'context-sync' | 'gw-deliberation'

export type LocalAutonomousCapability =
  | 'local-observe'
  | 'local-compute'
  | 'safety-protect'
  | 'resource-release'
  | 'bounded-evidence-buffer'

export type DegradedBlockedKind = 'subject-commitment' | 'external-expression' | 'external-side-effect'

export const ALL_SAFE_LOCAL_CAPABILITIES: readonly LocalAutonomousCapability[] = Object.freeze([
  'local-observe',
  'local-compute',
  'safety-protect',
  'resource-release',
  'bounded-evidence-buffer',
])

const SAFE_LOCAL_CAPABILITY_SET: ReadonlySet<string> = new Set(ALL_SAFE_LOCAL_CAPABILITIES)

const SECRET_KEY_RE =
  /(?:secret|password|passwd|api[_-]?key|private[_-]?key|credential|(?:access|auth|bearer|refresh)[_-]?token)/i
const SECRET_VALUE_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{16,}\b|\bAKIA[0-9A-Z]{16,}\b|\bgh[pousr]_[a-zA-Z0-9]{20,}\b|\bgithub_pat_[a-zA-Z0-9_]{20,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{16,}|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:password|passwd|api[_-]?key|secret|access[_-]?token|auth[_-]?token)\s*[:=]\s*['"]?\S{6,}))/i

function containsSecretMaterial(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 12) return true /* fail-closed on excessively deep nested objects */
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return SECRET_VALUE_RE.test(value)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsSecretMaterial(item, depth + 1, seen)) return true
    }
    return false
  }
  const obj = value as Record<string, unknown>
  if (obj.secret === true) return true
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) return true
    if (containsSecretMaterial(v, depth + 1, seen)) return true
  }
  return false
}

export interface DeclarativeAutonomousPolicy {
  readonly allowedLocalCapabilities: readonly LocalAutonomousCapability[]
  readonly maxDegradedEvidenceItems?: number
  readonly maxDegradedEvidenceBytes?: number
  readonly maxSuspendedAttempts?: number
  readonly maxPendingDeliberations?: number
  readonly maxLatencySamples?: number
}

export interface LocalReflexInput {
  readonly reflexId: Id
  readonly capability: LocalAutonomousCapability
  readonly triggerKind: string
  readonly payload?: JsonValue
  readonly secret?: boolean
  readonly recordEvidence?: boolean
  readonly handler: () => JsonValue | void
}

export interface LocalReflexResult {
  readonly ok: boolean
  readonly timescale: 'local-reflex'
  readonly reflexId: Id
  readonly code?: 'capability-not-declared' | 'secret-prohibited' | 'disposed' | 'reflex-handler-error'
  readonly degradedMode: boolean
  readonly measuredDurationMs: number | null
  readonly output?: JsonValue
  readonly bufferedEvidenceId?: Id
  readonly blockedBySlowDeliberation: false
  readonly inFlightDeliberationsAtStart: number
  readonly error?: string
}

export interface ContextSyncInput {
  readonly syncId: Id
  readonly sourceComponentId: Id
  readonly summary: string
  readonly salience?: 'routine' | 'notable' | 'urgent'
  readonly evidenceRef?: Id
  readonly secret?: boolean
  readonly data?: JsonValue
}

export interface ContextSyncResult {
  readonly ok: boolean
  readonly timescale: 'context-sync'
  readonly syncId: Id
  readonly mode: 'projected-to-gw' | 'buffered-degraded' | 'rejected'
  readonly code?: 'secret-prohibited' | 'capability-not-declared' | 'evidence-too-large' | 'disposed' | 'gw-rejected'
  readonly evidenceId?: Id
  readonly frameRevision?: number
}

export interface GwDeliberationProposal {
  readonly summary: string
  readonly proposedAction?: 'none' | 'adopt-commitment' | 'issue-speech-intent' | 'external-side-effect'
  readonly actionPayload?: JsonValue
  readonly secret?: boolean
}

export interface GwDeliberationInput {
  readonly deliberationId: Id
  readonly topic: string
  readonly expectedEvidenceIds?: readonly Id[]
  readonly requiredGrantIds?: readonly Id[]
  readonly allowFrameRevisionAdvance?: boolean
  readonly runSlowModel: (signal: AbortSignal) => Promise<GwDeliberationProposal>
}

export type DeliberationDropReason =
  | 'generation-changed'
  | 'frame-revision-stale'
  | 'evidence-invalidated'
  | 'grant-revoked'
  | 'gw-disconnected'
  | 'gw-rejected'
  | 'secret-prohibited'
  | 'disposed'
  | 'aborted'
  | 'pending-limit-exceeded'
  | 'duplicate-deliberation-id'
  | 'model-error'

export interface GwDeliberationOutcome {
  readonly ok: boolean
  readonly timescale: 'gw-deliberation'
  readonly deliberationId: Id
  readonly status: 'applied' | 'dropped-stale' | 'suspended-gw-disconnected' | 'aborted' | 'failed'
  readonly actionAdoptionState?: 'none' | 'proposal-recorded-awaiting-gw-adoption'
  readonly dropReason?: DeliberationDropReason
  readonly startedAtFrameRevision: number
  readonly settledAtFrameRevision: number
  readonly startedGeneration: number
  readonly settledGeneration: number
  readonly measuredDurationMs: number | null
  readonly proposal?: GwDeliberationProposal
  readonly error?: string
}

export interface DegradedSubjectAttemptInput {
  readonly attemptId: Id
  readonly kind: DegradedBlockedKind
  readonly summary: string
  readonly targetAudience?: string
  readonly requiredGrantId?: Id
  readonly expiresAtMs?: number
  readonly secret?: boolean
}

export interface DegradedSubjectAttemptResult {
  readonly ok: boolean
  readonly accepted: boolean
  readonly suspended: boolean
  readonly code:
    | 'accepted-online'
    | 'gw-disconnected-suspended'
    | 'grant-revoked'
    | 'expired'
    | 'secret-prohibited'
    | 'disposed'
  readonly attemptId: Id
}

export interface ReconnectReconcileInput {
  readonly activeGrantIds?: readonly Id[]
  readonly latestIntentId?: Id | null
  readonly nowMs?: number
}

export interface DroppedDegradedAttempt {
  readonly attemptId: Id
  readonly kind: DegradedBlockedKind
  readonly reason: string
}

export interface ReconnectReconcileResult {
  readonly ok: boolean
  readonly reconnected: boolean
  readonly code?: 'gw-still-unavailable' | 'disposed'
  readonly gwGeneration: number
  readonly gwFrameRevision: number
  readonly latestIntentId: Id | null
  readonly reconciledEvidenceCount: number
  readonly droppedEvidenceCount: number
  readonly droppedStaleSpeechCount: number
  readonly droppedStaleActionCount: number
  readonly droppedStaleCommitmentCount: number
  readonly replayedStaleAttempts: 0
  readonly droppedAttempts: readonly DroppedDegradedAttempt[]
}

export interface LatencyPercentileMetrics {
  readonly sampleCount: number
  readonly minMs: number | null
  readonly p50Ms: number | null
  readonly p95Ms: number | null
  readonly maxMs: number | null
  readonly measurementSource: 'real-measured' | 'unmeasured'
}

export interface ReflexAndDegradedSnapshot {
  readonly gwConnected: boolean
  readonly degradedMode: boolean
  readonly reconciliationRequired: boolean
  readonly degradedSinceMs: number | null
  readonly disconnectReason: string | null
  readonly declaredAutonomousScope: readonly LocalAutonomousCapability[]
  readonly inFlightDeliberations: number
  readonly bufferedEvidenceCount: number
  readonly bufferedEvidenceBytes: number
  readonly suspendedAttemptCount: number
  readonly reflexLatency: LatencyPercentileMetrics
  readonly deliberationLatency: LatencyPercentileMetrics
  readonly staleDeliberationsDropped: number
  readonly reconcileCount: number
  readonly totalDroppedStaleReplays: number
}

export interface ReflexAndDegradedRuntimeOptions {
  readonly workspace: GlobalWorkspace
  readonly principalId?: Id
  readonly policy?: Partial<DeclarativeAutonomousPolicy>
  readonly isGwAvailable?: () => boolean
  readonly now?: () => number
  readonly highResNow?: () => number
}

export interface ReflexAndDegradedRuntime {
  triggerLocalReflex(input: LocalReflexInput): LocalReflexResult
  syncContext(input: ContextSyncInput): ContextSyncResult
  startGwDeliberation(input: GwDeliberationInput): Promise<GwDeliberationOutcome>
  submitSubjectDecisionOrSideEffect(input: DegradedSubjectAttemptInput): DegradedSubjectAttemptResult
  setGwConnected(connected: boolean, reason?: string): ReconnectReconcileResult | void
  isGwConnected(): boolean
  reconnectAndReconcile(input?: ReconnectReconcileInput): ReconnectReconcileResult
  invalidateEvidence(evidenceId: Id, reason?: string): void
  revokeGrant(grantId: Id): void
  getSnapshot(): ReflexAndDegradedSnapshot
  dispose(): void
}

interface BufferedDegradedEvidence {
  readonly evidenceId: Id
  readonly sourceComponentId: Id
  readonly summary: string
  readonly salience: 'routine' | 'notable' | 'urgent'
  readonly observedAt: number
  readonly generationAtCapture: number
  readonly bytes: number
}

interface SuspendedDegradedAttempt {
  readonly attemptId: Id
  readonly kind: DegradedBlockedKind
  readonly summary: string
  readonly targetAudience?: string
  readonly requiredGrantId?: Id
  readonly expiresAtMs?: number
  readonly capturedAtMs: number
  readonly generationAtCapture: number
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  const n = Math.floor(raw)
  return Math.max(min, Math.min(max, n))
}

function computeLatencyPercentiles(samples: readonly number[]): LatencyPercentileMetrics {
  const valid = samples.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
  if (valid.length === 0) {
    return Object.freeze({
      sampleCount: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      measurementSource: 'unmeasured',
    })
  }
  const sorted = [...valid].sort((a, b) => a - b)
  const n = sorted.length
  const p50Idx = Math.max(0, Math.min(n - 1, Math.ceil(0.5 * n) - 1))
  const p95Idx = Math.max(0, Math.min(n - 1, Math.ceil(0.95 * n) - 1))
  return Object.freeze({
    sampleCount: n,
    minMs: Number(sorted[0]!.toFixed(4)),
    p50Ms: Number(sorted[p50Idx]!.toFixed(4)),
    p95Ms: Number(sorted[p95Idx]!.toFixed(4)),
    maxMs: Number(sorted[n - 1]!.toFixed(4)),
    measurementSource: 'real-measured',
  })
}

export function createReflexAndDegradedRuntime(
  options: ReflexAndDegradedRuntimeOptions,
): ReflexAndDegradedRuntime {
  const workspace = options.workspace
  const principalId = String(options.principalId || 'owner').trim() || 'owner'
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const highResNow =
    typeof options.highResNow === 'function'
      ? options.highResNow
      : () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  const isGwAvailableProbe = typeof options.isGwAvailable === 'function' ? options.isGwAvailable : () => true

  const rawCaps = options.policy?.allowedLocalCapabilities ?? ALL_SAFE_LOCAL_CAPABILITIES
  const allowedCaps: LocalAutonomousCapability[] = []
  for (const cap of rawCaps) {
    if (!SAFE_LOCAL_CAPABILITY_SET.has(cap)) {
      throw new RangeError(`Illegal non-local capability in DeclarativeAutonomousPolicy: ${String(cap)}`)
    }
    if (!allowedCaps.includes(cap)) allowedCaps.push(cap)
  }
  const declaredAutonomousScope: readonly LocalAutonomousCapability[] = Object.freeze(allowedCaps)
  const allowedCapSet: ReadonlySet<LocalAutonomousCapability> = new Set(allowedCaps)

  const maxDegradedEvidenceItems = clampInt(options.policy?.maxDegradedEvidenceItems, 128, 1, 1024)
  const maxDegradedEvidenceBytes = clampInt(options.policy?.maxDegradedEvidenceBytes, 65_536, 256, 262_144)
  const maxSuspendedAttempts = clampInt(options.policy?.maxSuspendedAttempts, 128, 1, 1024)
  const maxPendingDeliberations = clampInt(options.policy?.maxPendingDeliberations, 32, 1, 128)
  const maxLatencySamples = clampInt(options.policy?.maxLatencySamples, 256, 8, 2048)

  let disposed = false
  let gwConnectedFlag = true
  let reconciliationRequired = false
  let connectivityEpoch = 1
  let degradedSinceMs: number | null = null
  let disconnectReason: string | null = null
  let seq = 0
  let staleDeliberationsDropped = 0
  let reconcileCount = 0
  let totalDroppedStaleReplays = 0

  const degradedEvidence: BufferedDegradedEvidence[] = []
  let degradedEvidenceBytes = 0
  const suspendedAttempts: SuspendedDegradedAttempt[] = []
  const invalidatedEvidenceIds = new Set<Id>()
  const revokedGrantIds = new Set<Id>()
  const inFlightDeliberations = new Map<Id, AbortController>()
  const reflexSamples: number[] = []
  const deliberationSamples: number[] = []

  const probeGwReachable = (): boolean => {
    if (disposed) return false
    if (workspace.isDisposed() || workspace.isAdmissionBlocked()) return false
    try {
      return Boolean(isGwAvailableProbe())
    } catch {
      return false
    }
  }

  const enterDegradedMode = (reason: string): void => {
    const wasOnline = gwConnectedFlag && !reconciliationRequired
    if (wasOnline || degradedSinceMs === null) {
      degradedSinceMs = now()
      connectivityEpoch += 1
    }
    gwConnectedFlag = false
    reconciliationRequired = true
    disconnectReason = reason || disconnectReason || 'gw-disconnected'
    /* Abort all in-flight slow deliberations immediately so they cannot commit across a GW partition */
    for (const ctrl of inFlightDeliberations.values()) {
      try {
        if (!ctrl.signal.aborted) ctrl.abort('gw-disconnected')
      } catch {
        /* ignore */
      }
    }
  }

  const isEffectiveGwConnected = (): boolean => {
    if (disposed) return false
    if (!probeGwReachable()) {
      enterDegradedMode(disconnectReason || 'gw-probe-unavailable')
      return false
    }
    if (!gwConnectedFlag || reconciliationRequired) return false
    if (suspendedAttempts.length > 0 || degradedEvidence.length > 0) {
      reconciliationRequired = true
      return false
    }
    return true
  }

  const recordSample = (bucket: number[], ms: number): void => {
    if (disposed || !Number.isFinite(ms) || ms < 0) return
    bucket.push(ms)
    if (bucket.length > maxLatencySamples) {
      bucket.splice(0, bucket.length - maxLatencySamples)
    }
  }

  const enqueueDegradedEvidence = (item: BufferedDegradedEvidence): boolean => {
    if (item.bytes > maxDegradedEvidenceBytes) return false
    degradedEvidence.push(item)
    degradedEvidenceBytes += item.bytes
    while (
      degradedEvidence.length > maxDegradedEvidenceItems ||
      (degradedEvidenceBytes > maxDegradedEvidenceBytes && degradedEvidence.length > 0)
    ) {
      const removed = degradedEvidence.shift()
      if (removed) degradedEvidenceBytes = Math.max(0, degradedEvidenceBytes - removed.bytes)
    }
    return true
  }

  const triggerLocalReflex = (input: LocalReflexInput): LocalReflexResult => {
    const reflexId = String(input.reflexId || `reflex-${++seq}`).trim() || `reflex-${++seq}`
    const degradedMode = !isEffectiveGwConnected()
    const inFlightAtStart = inFlightDeliberations.size
    if (disposed) {
      return Object.freeze({
        ok: false,
        timescale: 'local-reflex',
        reflexId,
        code: 'disposed',
        degradedMode,
        measuredDurationMs: null,
        blockedBySlowDeliberation: false,
        inFlightDeliberationsAtStart: inFlightAtStart,
      })
    }
    if (!allowedCapSet.has(input.capability)) {
      return Object.freeze({
        ok: false,
        timescale: 'local-reflex',
        reflexId,
        code: 'capability-not-declared',
        degradedMode,
        measuredDurationMs: null,
        blockedBySlowDeliberation: false,
        inFlightDeliberationsAtStart: inFlightAtStart,
      })
    }
    if (
      input.secret === true ||
      containsSecretMaterial(reflexId) ||
      containsSecretMaterial(input.triggerKind) ||
      containsSecretMaterial(input.payload)
    ) {
      return Object.freeze({
        ok: false,
        timescale: 'local-reflex',
        reflexId,
        code: 'secret-prohibited',
        degradedMode,
        measuredDurationMs: null,
        blockedBySlowDeliberation: false,
        inFlightDeliberationsAtStart: inFlightAtStart,
      })
    }

    const startHr = highResNow()
    let output: JsonValue | undefined
    try {
      const rawOut = input.handler()
      output = rawOut === undefined ? undefined : rawOut
    } catch (err) {
      return Object.freeze({
        ok: false,
        timescale: 'local-reflex',
        reflexId,
        code: 'reflex-handler-error',
        degradedMode,
        measuredDurationMs: null,
        blockedBySlowDeliberation: false,
        inFlightDeliberationsAtStart: inFlightAtStart,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    const endHr = highResNow()
    const measuredDurationMs =
      Number.isFinite(startHr) && Number.isFinite(endHr) && endHr >= startHr
        ? Number((endHr - startHr).toFixed(4))
        : null
    if (measuredDurationMs !== null) {
      recordSample(reflexSamples, measuredDurationMs)
    }

    if (containsSecretMaterial(output)) {
      return Object.freeze({
        ok: false,
        timescale: 'local-reflex',
        reflexId,
        code: 'secret-prohibited',
        degradedMode,
        measuredDurationMs,
        blockedBySlowDeliberation: false,
        inFlightDeliberationsAtStart: inFlightAtStart,
      })
    }

    let bufferedEvidenceId: Id | undefined
    if (degradedMode && input.recordEvidence && allowedCapSet.has('bounded-evidence-buffer')) {
      const sourceComponentId = `local-reflex:${input.capability}`
      const summary = `local-reflex(${input.capability}:${input.triggerKind})`
      const evId = `deg-reflex-${++seq}`
      const bytes = utf8ByteLength(summary) + utf8ByteLength(sourceComponentId)
      if (
        enqueueDegradedEvidence({
          evidenceId: evId,
          sourceComponentId,
          summary,
          salience: 'routine',
          observedAt: now(),
          generationAtCapture: workspace.snapshot().generation,
          bytes,
        })
      ) {
        bufferedEvidenceId = evId
      }
    }

    return Object.freeze({
      ok: true,
      timescale: 'local-reflex',
      reflexId,
      degradedMode,
      measuredDurationMs,
      ...(output !== undefined ? { output } : {}),
      ...(bufferedEvidenceId ? { bufferedEvidenceId } : {}),
      blockedBySlowDeliberation: false,
      inFlightDeliberationsAtStart: inFlightAtStart,
    })
  }

  const syncContext = (input: ContextSyncInput): ContextSyncResult => {
    const syncId = String(input.syncId || `sync-${++seq}`).trim() || `sync-${++seq}`
    if (disposed) {
      return Object.freeze({
        ok: false,
        timescale: 'context-sync',
        syncId,
        mode: 'rejected',
        code: 'disposed',
      })
    }
    if (
      input.secret === true ||
      containsSecretMaterial(syncId) ||
      containsSecretMaterial(input.sourceComponentId) ||
      containsSecretMaterial(input.evidenceRef) ||
      containsSecretMaterial(input.summary) ||
      containsSecretMaterial(input.data)
    ) {
      return Object.freeze({
        ok: false,
        timescale: 'context-sync',
        syncId,
        mode: 'rejected',
        code: 'secret-prohibited',
      })
    }

    const ts = now()
    const summary = String(input.summary || '').trim().slice(0, 240)
    const salience = input.salience ?? 'routine'

    if (!isEffectiveGwConnected()) {
      if (!allowedCapSet.has('bounded-evidence-buffer')) {
        return Object.freeze({
          ok: false,
          timescale: 'context-sync',
          syncId,
          mode: 'rejected',
          code: 'capability-not-declared',
        })
      }
      const evId = input.evidenceRef || `deg-ev-${++seq}`
      const bytes = utf8ByteLength(summary) + utf8ByteLength(input.sourceComponentId)
      const ok = enqueueDegradedEvidence({
        evidenceId: evId,
        sourceComponentId: input.sourceComponentId,
        summary,
        salience,
        observedAt: ts,
        generationAtCapture: workspace.snapshot().generation,
        bytes,
      })
      if (!ok) {
        return Object.freeze({
          ok: false,
          timescale: 'context-sync',
          syncId,
          mode: 'rejected',
          code: 'evidence-too-large',
        })
      }
      return Object.freeze({
        ok: true,
        timescale: 'context-sync',
        syncId,
        mode: 'buffered-degraded',
        evidenceId: evId,
      })
    }

    const snap = workspace.snapshot()
    const packet = createTemporalFoldedPacket({
      messageId: `ctx-sync-${syncId}-${++seq}`,
      correlationId: `corr-sync-${syncId}`,
      causationId: null,
      lineageId: `lin-sync-${input.sourceComponentId}`,
      tier: 'component-gw',
      nodeId: input.sourceComponentId,
      instanceId: input.sourceComponentId,
      generation: snap.generation,
      observedAt: ts,
      ttlMs: 300_000,
      stage: 'context-sync',
      summary,
      provenance: 'fact',
      dataPurpose: 'internal-record',
      evidenceIds: input.evidenceRef ? [input.evidenceRef] : [syncId],
      ...(salience !== 'routine'
        ? { salience: { mode: 'prompted-target' as const, score: salience === 'urgent' ? 0.92 : 0.72 } }
        : {}),
    })
    const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
    if (!admitted.ok) {
      return Object.freeze({
        ok: false,
        timescale: 'context-sync',
        syncId,
        mode: 'rejected',
        code: 'gw-rejected',
      })
    }
    return Object.freeze({
      ok: true,
      timescale: 'context-sync',
      syncId,
      mode: 'projected-to-gw',
      evidenceId: input.evidenceRef || syncId,
      frameRevision: workspace.snapshot().frameRevision,
    })
  }

  const startGwDeliberation = async (input: GwDeliberationInput): Promise<GwDeliberationOutcome> => {
    const deliberationId = String(input.deliberationId || `delib-${++seq}`).trim() || `delib-${++seq}`
    const startSnap = workspace.snapshot()
    const startedGeneration = startSnap.generation
    const startedAtFrameRevision = startSnap.frameRevision

    if (disposed) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'aborted',
        dropReason: 'disposed',
        startedAtFrameRevision,
        settledAtFrameRevision: startedAtFrameRevision,
        startedGeneration,
        settledGeneration: startedGeneration,
        measuredDurationMs: null,
      })
    }
    if (containsSecretMaterial(deliberationId) || containsSecretMaterial(input.topic)) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'secret-prohibited',
        startedAtFrameRevision,
        settledAtFrameRevision: startedAtFrameRevision,
        startedGeneration,
        settledGeneration: startedGeneration,
        measuredDurationMs: null,
      })
    }
    if (!isEffectiveGwConnected()) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'suspended-gw-disconnected',
        dropReason: 'gw-disconnected',
        startedAtFrameRevision,
        settledAtFrameRevision: startedAtFrameRevision,
        startedGeneration,
        settledGeneration: startedGeneration,
        measuredDurationMs: null,
      })
    }
    if (inFlightDeliberations.has(deliberationId)) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'failed',
        dropReason: 'duplicate-deliberation-id',
        startedAtFrameRevision,
        settledAtFrameRevision: startedAtFrameRevision,
        startedGeneration,
        settledGeneration: startedGeneration,
        measuredDurationMs: null,
      })
    }
    if (inFlightDeliberations.size >= maxPendingDeliberations) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'failed',
        dropReason: 'pending-limit-exceeded',
        startedAtFrameRevision,
        settledAtFrameRevision: startedAtFrameRevision,
        startedGeneration,
        settledGeneration: startedGeneration,
        measuredDurationMs: null,
      })
    }

    const startedConnectivityEpoch = connectivityEpoch
    const ctrl = new AbortController()
    inFlightDeliberations.set(deliberationId, ctrl)
    const startHr = highResNow()
    let proposal: GwDeliberationProposal
    try {
      proposal = await input.runSlowModel(ctrl.signal)
    } catch (err) {
      inFlightDeliberations.delete(deliberationId)
      const endSnap = workspace.snapshot()
      if (ctrl.signal.aborted && ctrl.signal.reason === 'gw-disconnected') {
        staleDeliberationsDropped += 1
        return Object.freeze({
          ok: false,
          timescale: 'gw-deliberation',
          deliberationId,
          status: 'suspended-gw-disconnected',
          dropReason: 'gw-disconnected',
          startedAtFrameRevision,
          settledAtFrameRevision: endSnap.frameRevision,
          startedGeneration,
          settledGeneration: endSnap.generation,
          measuredDurationMs: null,
        })
      }
      const wasAborted = disposed || ctrl.signal.aborted
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: wasAborted ? 'aborted' : 'failed',
        dropReason: disposed ? 'disposed' : wasAborted ? 'aborted' : 'model-error',
        startedAtFrameRevision,
        settledAtFrameRevision: endSnap.frameRevision,
        startedGeneration,
        settledGeneration: endSnap.generation,
        measuredDurationMs: null,
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      if (inFlightDeliberations.get(deliberationId) === ctrl) {
        inFlightDeliberations.delete(deliberationId)
      }
    }

    const endSnap = workspace.snapshot()
    const settledGeneration = endSnap.generation
    const settledAtFrameRevision = endSnap.frameRevision

    /* Check disposal/abort/partition BEFORE recording any latency sample so post-dispose state stays zero-leak */
    if (disposed) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'aborted',
        dropReason: 'disposed',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs: null,
      })
    }
    if (ctrl.signal.aborted && ctrl.signal.reason === 'gw-disconnected') {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'suspended-gw-disconnected',
        dropReason: 'gw-disconnected',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs: null,
      })
    }
    if (ctrl.signal.aborted) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'aborted',
        dropReason: 'aborted',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs: null,
      })
    }

    const endHr = highResNow()
    const measuredDurationMs =
      Number.isFinite(startHr) && Number.isFinite(endHr) && endHr >= startHr
        ? Number((endHr - startHr).toFixed(4))
        : null
    if (measuredDurationMs !== null) {
      recordSample(deliberationSamples, measuredDurationMs)
    }

    if (!isEffectiveGwConnected() || connectivityEpoch !== startedConnectivityEpoch) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'suspended-gw-disconnected',
        dropReason: 'gw-disconnected',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }

    /* Post-deliberation validation against live generation, evidence, grants, frame revision, and secret safety */
    if (settledGeneration !== startedGeneration) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'generation-changed',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }
    if (input.expectedEvidenceIds?.some((id) => invalidatedEvidenceIds.has(id))) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'evidence-invalidated',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }
    if (input.requiredGrantIds?.some((gid) => revokedGrantIds.has(gid))) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'grant-revoked',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }
    if (!input.allowFrameRevisionAdvance && settledAtFrameRevision !== startedAtFrameRevision) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'frame-revision-stale',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }
    if (
      !proposal ||
      proposal.secret === true ||
      containsSecretMaterial(proposal.summary) ||
      containsSecretMaterial(proposal.actionPayload)
    ) {
      staleDeliberationsDropped += 1
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'dropped-stale',
        dropReason: 'secret-prohibited',
        startedAtFrameRevision,
        settledAtFrameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
      })
    }

    const ts = now()
    const hasSideEffectingProposal =
      proposal.proposedAction !== undefined && proposal.proposedAction !== 'none'
    const rawSummary = String(proposal.summary || '').trim()
    const foldedSummary = hasSideEffectingProposal
      ? `[proposal:${proposal.proposedAction}] ${rawSummary}`.slice(0, 240)
      : rawSummary.slice(0, 240)

    const packet = createTemporalFoldedPacket({
      messageId: `delib-applied-${deliberationId}-${++seq}`,
      correlationId: `corr-delib-${deliberationId}`,
      causationId: null,
      lineageId: `lin-delib-${input.topic}`,
      tier: 'component-gw',
      nodeId: `gw-deliberation:${principalId}`,
      instanceId: `gw-deliberation:${deliberationId}`,
      generation: settledGeneration,
      observedAt: ts,
      ttlMs: 300_000,
      stage: hasSideEffectingProposal ? 'deliberation-proposal-recorded' : 'deliberation-applied',
      summary: foldedSummary,
      provenance: 'inference',
      dataPurpose: 'internal-record',
      evidenceIds: input.expectedEvidenceIds ? [...input.expectedEvidenceIds] : [deliberationId],
    })
    const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
    if (!admitted.ok) {
      return Object.freeze({
        ok: false,
        timescale: 'gw-deliberation',
        deliberationId,
        status: 'failed',
        dropReason: 'gw-rejected',
        startedAtFrameRevision,
        settledAtFrameRevision: workspace.snapshot().frameRevision,
        startedGeneration,
        settledGeneration,
        measuredDurationMs,
        error: admitted.message,
      })
    }

    return Object.freeze({
      ok: true,
      timescale: 'gw-deliberation',
      deliberationId,
      status: 'applied',
      actionAdoptionState: hasSideEffectingProposal ? 'proposal-recorded-awaiting-gw-adoption' : 'none',
      startedAtFrameRevision,
      settledAtFrameRevision: workspace.snapshot().frameRevision,
      startedGeneration,
      settledGeneration,
      measuredDurationMs,
      proposal: Object.freeze({ ...proposal }),
    })
  }

  const submitSubjectDecisionOrSideEffect = (
    input: DegradedSubjectAttemptInput,
  ): DegradedSubjectAttemptResult => {
    const attemptId = String(input.attemptId || `att-${++seq}`).trim() || `att-${++seq}`
    if (disposed) {
      return Object.freeze({
        ok: false,
        accepted: false,
        suspended: false,
        code: 'disposed',
        attemptId,
      })
    }
    if (
      input.secret === true ||
      containsSecretMaterial(attemptId) ||
      containsSecretMaterial(input.summary) ||
      containsSecretMaterial(input.targetAudience) ||
      containsSecretMaterial(input.requiredGrantId)
    ) {
      return Object.freeze({
        ok: false,
        accepted: false,
        suspended: false,
        code: 'secret-prohibited',
        attemptId,
      })
    }
    const ts = now()
    if (!isEffectiveGwConnected()) {
      suspendedAttempts.push({
        attemptId,
        kind: input.kind,
        summary: String(input.summary || '').trim().slice(0, 200),
        targetAudience: input.targetAudience,
        requiredGrantId: input.requiredGrantId,
        expiresAtMs: input.expiresAtMs,
        capturedAtMs: ts,
        generationAtCapture: workspace.snapshot().generation,
      })
      if (suspendedAttempts.length > maxSuspendedAttempts) {
        suspendedAttempts.splice(0, suspendedAttempts.length - maxSuspendedAttempts)
      }
      return Object.freeze({
        ok: false,
        accepted: false,
        suspended: true,
        code: 'gw-disconnected-suspended',
        attemptId,
      })
    }
    if (input.requiredGrantId && revokedGrantIds.has(input.requiredGrantId)) {
      return Object.freeze({
        ok: false,
        accepted: false,
        suspended: false,
        code: 'grant-revoked',
        attemptId,
      })
    }
    if (input.expiresAtMs !== undefined && Number.isFinite(input.expiresAtMs) && ts >= input.expiresAtMs) {
      return Object.freeze({
        ok: false,
        accepted: false,
        suspended: false,
        code: 'expired',
        attemptId,
      })
    }
    return Object.freeze({
      ok: true,
      accepted: true,
      suspended: false,
      code: 'accepted-online',
      attemptId,
    })
  }

  const reconnectAndReconcile = (input: ReconnectReconcileInput = {}): ReconnectReconcileResult => {
    const snapBefore = workspace.snapshot()
    if (disposed) {
      return Object.freeze({
        ok: false,
        reconnected: false,
        code: 'disposed',
        gwGeneration: snapBefore.generation,
        gwFrameRevision: snapBefore.frameRevision,
        latestIntentId: input.latestIntentId ?? null,
        reconciledEvidenceCount: 0,
        droppedEvidenceCount: 0,
        droppedStaleSpeechCount: 0,
        droppedStaleActionCount: 0,
        droppedStaleCommitmentCount: 0,
        replayedStaleAttempts: 0,
        droppedAttempts: Object.freeze([]),
      })
    }
    if (!probeGwReachable()) {
      return Object.freeze({
        ok: false,
        reconnected: false,
        code: 'gw-still-unavailable',
        gwGeneration: snapBefore.generation,
        gwFrameRevision: snapBefore.frameRevision,
        latestIntentId: input.latestIntentId ?? null,
        reconciledEvidenceCount: 0,
        droppedEvidenceCount: 0,
        droppedStaleSpeechCount: 0,
        droppedStaleActionCount: 0,
        droppedStaleCommitmentCount: 0,
        replayedStaleAttempts: 0,
        droppedAttempts: Object.freeze([]),
      })
    }

    const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
    gwConnectedFlag = true
    reconciliationRequired = false
    degradedSinceMs = null
    disconnectReason = null
    connectivityEpoch += 1
    reconcileCount += 1

    const activeGrantSet = input.activeGrantIds ? new Set(input.activeGrantIds) : null
    const liveSnap = workspace.snapshot()
    const liveActiveIntent = [...liveSnap.intents].reverse().find((it) => it.status === 'active')
    const resolvedLatestIntentId =
      input.latestIntentId !== undefined ? input.latestIntentId : (liveActiveIntent?.intentId ?? null)

    /* 1. Drop ALL stale degraded subject commitments, external expressions, and side effects — ZERO blind replay! */
    const droppedAttempts: DroppedDegradedAttempt[] = []
    let droppedStaleSpeechCount = 0
    let droppedStaleActionCount = 0
    let droppedStaleCommitmentCount = 0

    for (const att of suspendedAttempts.splice(0)) {
      let reason: string
      if (att.expiresAtMs !== undefined && ts >= att.expiresAtMs) {
        reason = 'expired-before-reconnect'
      } else if (
        att.requiredGrantId &&
        (revokedGrantIds.has(att.requiredGrantId) || (activeGrantSet && !activeGrantSet.has(att.requiredGrantId)))
      ) {
        reason = 'grant-revoked-or-inactive'
      } else if (att.generationAtCapture !== liveSnap.generation) {
        reason = 'generation-changed-never-replayed'
      } else if (att.kind === 'external-expression') {
        reason = 'degraded-stale-expression-never-replayed'
      } else if (att.kind === 'external-side-effect') {
        reason = 'degraded-stale-action-never-replayed'
      } else {
        reason = 'degraded-stale-commitment-requires-fresh-gw-deliberation'
      }

      if (att.kind === 'external-expression') droppedStaleSpeechCount += 1
      else if (att.kind === 'external-side-effect') droppedStaleActionCount += 1
      else droppedStaleCommitmentCount += 1

      totalDroppedStaleReplays += 1
      droppedAttempts.push(Object.freeze({ attemptId: att.attemptId, kind: att.kind, reason }))
    }

    /* 2. Reconcile bounded local degraded evidence back into GW as sanitized internal-record facts.
     * Preserve genuine observedAt while setting expiresAt relative to reconnect time ts so long outages (>5 min) still reconcile cleanly. */
    let reconciledEvidenceCount = 0
    let droppedEvidenceCount = 0
    for (const ev of degradedEvidence.splice(0)) {
      if (
        invalidatedEvidenceIds.has(ev.evidenceId) ||
        containsSecretMaterial(ev.summary) ||
        containsSecretMaterial(ev.sourceComponentId)
      ) {
        droppedEvidenceCount += 1
        continue
      }
      const packet = createTemporalFoldedPacket({
        messageId: `deg-reconcile-${ev.evidenceId}-${++seq}`,
        correlationId: `corr-reconcile-${reconcileCount}`,
        causationId: null,
        lineageId: `lin-degraded-reconcile-${ev.sourceComponentId}`,
        tier: 'component-gw',
        nodeId: ev.sourceComponentId,
        instanceId: ev.sourceComponentId,
        generation: liveSnap.generation,
        observedAt: ev.observedAt,
        expiresAt: Math.max(ev.observedAt, ts) + 300_000,
        stage: 'degraded-reconciled',
        summary: ev.summary,
        provenance: 'fact',
        dataPurpose: 'internal-record',
        evidenceIds: [ev.evidenceId],
        ...(ev.salience !== 'routine'
          ? { salience: { mode: 'prompted-target' as const, score: ev.salience === 'urgent' ? 0.9 : 0.7 } }
          : {}),
      })
      const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
      if (admitted.ok) reconciledEvidenceCount += 1
      else droppedEvidenceCount += 1
    }
    degradedEvidenceBytes = 0

    const finalSnap = workspace.snapshot()
    return Object.freeze({
      ok: true,
      reconnected: true,
      gwGeneration: finalSnap.generation,
      gwFrameRevision: finalSnap.frameRevision,
      latestIntentId: resolvedLatestIntentId,
      reconciledEvidenceCount,
      droppedEvidenceCount,
      droppedStaleSpeechCount,
      droppedStaleActionCount,
      droppedStaleCommitmentCount,
      replayedStaleAttempts: 0,
      droppedAttempts: Object.freeze(droppedAttempts),
    })
  }

  const setGwConnected = (connected: boolean, reason?: string): ReconnectReconcileResult | void => {
    if (disposed) return
    if (!connected) {
      enterDegradedMode(reason || 'gw-disconnected')
      return
    }
    /* Re-enabling GW MUST always pass through reconnectAndReconcile — never bypass reconciliation or orphan degraded state! */
    return reconnectAndReconcile()
  }

  const invalidateEvidence = (evidenceId: Id): void => {
    if (disposed) return
    const id = String(evidenceId || '').trim()
    if (!id) return
    invalidatedEvidenceIds.add(id)
    if (invalidatedEvidenceIds.size > 1024) {
      const oldest = invalidatedEvidenceIds.values().next().value
      if (oldest !== undefined) invalidatedEvidenceIds.delete(oldest)
    }
  }

  const revokeGrant = (grantId: Id): void => {
    if (disposed) return
    const id = String(grantId || '').trim()
    if (!id) return
    revokedGrantIds.add(id)
    if (revokedGrantIds.size > 1024) {
      const oldest = revokedGrantIds.values().next().value
      if (oldest !== undefined) revokedGrantIds.delete(oldest)
    }
  }

  const getSnapshot = (): ReflexAndDegradedSnapshot => {
    const connected = isEffectiveGwConnected()
    return Object.freeze({
      gwConnected: connected,
      degradedMode: !connected,
      reconciliationRequired,
      degradedSinceMs: connected ? null : degradedSinceMs,
      disconnectReason: connected ? null : disconnectReason,
      declaredAutonomousScope,
      inFlightDeliberations: inFlightDeliberations.size,
      bufferedEvidenceCount: degradedEvidence.length,
      bufferedEvidenceBytes: degradedEvidenceBytes,
      suspendedAttemptCount: suspendedAttempts.length,
      reflexLatency: computeLatencyPercentiles(reflexSamples),
      deliberationLatency: computeLatencyPercentiles(deliberationSamples),
      staleDeliberationsDropped,
      reconcileCount,
      totalDroppedStaleReplays,
    })
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    for (const ctrl of inFlightDeliberations.values()) {
      try {
        ctrl.abort('disposed')
      } catch {
        /* ignore */
      }
    }
    inFlightDeliberations.clear()
    degradedEvidence.length = 0
    degradedEvidenceBytes = 0
    suspendedAttempts.length = 0
    invalidatedEvidenceIds.clear()
    revokedGrantIds.clear()
    reflexSamples.length = 0
    deliberationSamples.length = 0
  }

  return Object.freeze({
    triggerLocalReflex,
    syncContext,
    startGwDeliberation,
    submitSubjectDecisionOrSideEffect,
    setGwConnected,
    isGwConnected: isEffectiveGwConnected,
    reconnectAndReconcile,
    invalidateEvidence,
    revokeGrant,
    getSnapshot,
    dispose,
  })
}
