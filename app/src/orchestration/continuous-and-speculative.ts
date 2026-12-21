/* Spec 026 · Group G9: Continuous Behavior & Speculative Execution (V7).
 *
 * Architectural guarantees (R-1~R-6, D1~D4, zero domain terms):
 * - Continuous behavior is decoupled from single Sessions and single-round Goals; backed by GW AdoptedCommitment,
 *   grant refs, checkpoints, and stage evidence, and reconciled against live GW commitment/revocation state.
 * - Supports all 6 canonical decisions:
 *     'continue' | 'switch-approach' | 'revise-goal' | 'wait-condition' | 'wrap-up' | 'request-human'
 * - Mechanical guardrails:
 *     - Authorized local continuation inside declared scopes; out-of-scope escalations return
 *       `out-of-scope-reauth-required` + `needsGwReevaluation: true`.
 *     - 0-token idle wait when no new effective evidence arrives (`modelWakeups: 0`).
 *     - Anti-repeat failure wall: identical failure signature with zero new evidence never spins the model and
 *       auto-transitions to `waiting-condition`.
 *     - Per-concern step & failure budgets enforced consistently across advance/resume/idle; preserved immutable
 *       `rootLineageId` (never infinitely recreates causal roots).
 *     - Durable state export/restore surviving Worker release & host restart: unions tombstones (never clears),
 *       reconciles against GW stopped/revoked state, re-adopts live concerns into fresh GW, and validates secrets/bounds.
 *     - Human takeover pauses self-driven progression; handback requires active human-takeover and reconciles cleanly.
 *     - Post-completion extension check never mutates finished root.
 * - Speculative Execution (V7):
 *     - Budgeted (both active slot count & total budget units, bounded history), tagged `speculative: true`,
 *       `adoptedAsFact: false`, `adoptedAsCommitment: false`.
 *     - Fail-closed allowlist for local preparatory actions ONLY; forbids ALL external sends/mutations
 *       (`speculative-external-side-effect-forbidden`).
 *     - Silent discard (`silent: true, speechEmitted: false, externalSideEffects: 0`) when unused; enters GW ONLY
 *       via explicit `adoptSpeculativeArtifact` verified against live GW availability, collision check & admission.
 */
import { createTemporalFoldedPacket } from './envelope.ts'
import type { Id, JsonValue } from './ir.ts'
import type { CommitmentGrantRef, GlobalWorkspace } from './workspace.ts'

export type ContinuousDecisionKind =
  | 'continue'
  | 'switch-approach'
  | 'revise-goal'
  | 'wait-condition'
  | 'wrap-up'
  | 'request-human'

const ALLOWED_DECISIONS: ReadonlySet<string> = new Set([
  'continue',
  'switch-approach',
  'revise-goal',
  'wait-condition',
  'wrap-up',
  'request-human',
])

export type ContinuousConcernStatus =
  | 'active'
  | 'waiting-condition'
  | 'waiting-human'
  | 'human-takeover'
  | 'wrapped-up'
  | 'cancelled'

export type SpeculativeTaskKind = 'verify' | 'gather' | 'draft'
export type SpeculativeActionKind = 'local-verify' | 'local-gather' | 'local-draft' | 'external-send' | 'external-mutation'
export type SpeculativeArtifactStatus = 'prepared' | 'adopted' | 'discarded'

const ALLOWED_SPECULATIVE_LOCAL_ACTIONS: ReadonlySet<string> = new Set([
  'local-verify',
  'local-gather',
  'local-draft',
])

const SECRET_KEY_RE =
  /(?:secret|password|passwd|api[_-]?key|private[_-]?key|credential|(?:access|auth|bearer|refresh)[_-]?token)/i
const SECRET_VALUE_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{12,}\b|\bAKIA[0-9A-Z]{16,}\b|\bgh[pousr]_[a-zA-Z0-9]{16,}\b|\bgithub_pat_[a-zA-Z0-9_]{16,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:password|passwd|api[_-]?key|secret|private[_-]?key|credential|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?\S{4,}))/i
const SECRET_REDACT_RE = new RegExp(SECRET_VALUE_RE.source, 'gi')

function redactSecretsInText(raw: string): string {
  return String(raw || '').replace(SECRET_REDACT_RE, '[REDACTED_SECRET]').trim()
}

function containsSecretMaterial(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 12) return true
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

export interface ContinuousDecisionRecord {
  readonly decisionId: Id
  readonly decision: ContinuousDecisionKind
  readonly reason: string
  readonly evidenceIds: readonly Id[]
  readonly requestedScope: string
  readonly frameRevision: number
  readonly generation: number
  readonly decidedAt: number
}

export interface ContinuousConcernRecord {
  readonly concernId: Id
  readonly commitmentId: Id
  readonly rootLineageId: Id
  readonly objective: string
  readonly status: ContinuousConcernStatus
  readonly allowedScopes: readonly string[]
  readonly grantRef: CommitmentGrantRef
  readonly boundWorkerSessionId: Id | null
  readonly stepsExecuted: number
  readonly maxSteps: number
  readonly failureCount: number
  readonly maxFailures: number
  readonly lastFailureSignature: string | null
  readonly lastFailureEvidenceKey: string | null
  readonly seenEvidenceIds: readonly Id[]
  readonly decisionHistory: readonly ContinuousDecisionRecord[]
  readonly createdAt: number
  readonly updatedAt: number
  readonly stopReason: string | null
}

export interface RegisterConcernInput {
  readonly concernId: Id
  readonly commitmentId: Id
  readonly rootLineageId: Id
  readonly objective: string
  readonly allowedScopes: readonly string[]
  readonly grantRef: CommitmentGrantRef
  readonly boundWorkerSessionId?: Id | null
  readonly maxSteps?: number
  readonly maxFailures?: number
  readonly evidenceIds?: readonly Id[]
}

export interface AdvanceConcernInput {
  readonly concernId: Id
  readonly decision: ContinuousDecisionKind
  readonly requestedScope: string
  readonly evidenceIds: readonly Id[]
  readonly reason: string
  readonly revisedObjective?: string
}

export interface ConcernActionResult {
  readonly ok: boolean
  readonly code?:
    | 'disposed'
    | 'gw-unavailable'
    | 'secret-prohibited'
    | 'not-found'
    | 'concern-cancelled-non-resurrectable'
    | 'concern-already-completed'
    | 'human-takeover-active'
    | 'out-of-scope-reauth-required'
    | 'grant-expired'
    | 'grant-revoked'
    | 'budget-exhausted'
    | 'duplicate-concern-id'
    | 'invalid-input'
  readonly needsGwReevaluation?: boolean
  readonly concern?: ContinuousConcernRecord
  readonly error?: string
}

export interface StageFailureInput {
  readonly concernId: Id
  readonly failureSignature: string
  readonly evidenceIds: readonly Id[]
  readonly detail?: string
}

export interface StageFailureResult {
  readonly ok: boolean
  readonly code?:
    | 'disposed'
    | 'not-found'
    | 'concern-cancelled-non-resurrectable'
    | 'concern-already-completed'
    | 'human-takeover-active'
    | 'secret-prohibited'
    | 'repeat-failure-wall'
    | 'failure-budget-exhausted'
  readonly spinningBlocked: boolean
  readonly autoTransitionedToWait: boolean
  readonly concern?: ContinuousConcernRecord
}

export interface IdleCycleResult {
  readonly ok: boolean
  readonly concernId: Id
  readonly modelWakeups: 0 | 1
  readonly status: ContinuousConcernStatus | 'not-found'
  readonly code?: 'secret-prohibited' | 'grant-revoked' | 'grant-expired' | 'budget-exhausted'
}

export interface ResumeOnNewEvidenceInput {
  readonly concernId: Id
  readonly evidenceIds: readonly Id[]
  readonly newWorkerSessionId?: Id | null
  readonly summary: string
}

export interface ExtensionCheckInput {
  readonly followUpEvidenceIds: readonly Id[]
  readonly proposedFollowUpObjective: string
}

export interface ExtensionCheckResult {
  readonly ok: boolean
  readonly code?: 'disposed' | 'not-found' | 'not-completed' | 'secret-prohibited'
  readonly extensionRecommended: boolean
  readonly requiresSeparateGwAdoption: true
  readonly rootConcernRemainsWrappedUp: boolean
  readonly proposedFollowUpObjective?: string
}

export interface PersistedContinuousState {
  readonly schemaVersion: 1
  readonly concerns: readonly ContinuousConcernRecord[]
  readonly cancelledConcernIds: readonly Id[]
  readonly revokedGrantIds: readonly Id[]
}

export interface RestoreStateResult {
  readonly ok: boolean
  readonly code?: 'disposed' | 'invalid-state' | 'secret-prohibited'
  readonly restoredCount: number
  readonly cancelledByReconciliationCount: number
  readonly readoptedCount: number
}

export interface SpeculativeTaskInput {
  readonly specId: Id
  readonly kind: SpeculativeTaskKind
  readonly topic: string
  readonly budgetUnits: number
  readonly outputSummary: string
  readonly evidenceIds?: readonly Id[]
  readonly draftPayload?: JsonValue
  readonly secret?: boolean
}

export interface SpeculativeArtifact {
  readonly specId: Id
  readonly kind: SpeculativeTaskKind
  readonly topic: string
  readonly speculative: true
  readonly status: SpeculativeArtifactStatus
  readonly budgetUnits: number
  readonly outputSummary: string
  readonly evidenceIds: readonly Id[]
  readonly adoptedAsFact: boolean
  readonly adoptedAsCommitment: boolean
  readonly adoptedByGwDecisionId: Id | null
  readonly externalSideEffects: 0
  readonly createdAt: number
  readonly settledAt: number | null
}

export interface SpeculativeStartResult {
  readonly ok: boolean
  readonly code?:
    | 'disposed'
    | 'secret-prohibited'
    | 'speculative-budget-exceeded'
    | 'duplicate-spec-id'
    | 'invalid-input'
  readonly artifact?: SpeculativeArtifact
}

export interface SpeculativeActionAttemptInput {
  readonly specId: Id
  readonly actionKind: SpeculativeActionKind
  readonly detail: string
}

export interface SpeculativeActionAttemptResult {
  readonly ok: boolean
  readonly code?: 'disposed' | 'not-found' | 'speculative-not-active' | 'speculative-external-side-effect-forbidden' | 'secret-prohibited'
  readonly allowed: boolean
}

export interface SpeculativeDiscardResult {
  readonly ok: boolean
  readonly code?: 'disposed' | 'not-found' | 'already-adopted'
  readonly discarded: boolean
  readonly silent: true
  readonly speechEmitted: false
  readonly externalSideEffects: 0
}

export interface AdoptSpeculativeInput {
  readonly specId: Id
  readonly gwDecisionId: Id
  readonly adoptAs: 'fact' | 'commitment'
  readonly commitmentId?: Id
}

export interface AdoptSpeculativeResult {
  readonly ok: boolean
  readonly code?:
    | 'disposed'
    | 'gw-unavailable'
    | 'not-found'
    | 'speculative-already-discarded'
    | 'speculative-already-adopted'
    | 'commitment-id-collision'
    | 'gw-rejected'
    | 'secret-prohibited'
    | 'invalid-input'
  readonly artifact?: SpeculativeArtifact
  readonly error?: string
}

export interface ContinuousAndSpeculativeRuntimeOptions {
  readonly workspace: GlobalWorkspace
  readonly principalId?: Id
  readonly isGwAvailable?: () => boolean
  readonly maxActiveSpeculative?: number
  readonly maxSpeculativeBudgetUnits?: number
  readonly now?: () => number
}

export interface ContinuousAndSpeculativeRuntime {
  registerConcern(input: RegisterConcernInput): ConcernActionResult
  advanceConcern(input: AdvanceConcernInput): ConcernActionResult
  recordStageFailure(input: StageFailureInput): StageFailureResult
  evaluateIdleCycle(concernId: Id, input: { readonly hasNewEvidence: boolean; readonly newEvidenceIds?: readonly Id[] }): IdleCycleResult
  humanTakeover(concernId: Id, reason: string): ConcernActionResult
  humanHandback(concernId: Id, input: { readonly summary: string; readonly evidenceIds: readonly Id[] }): ConcernActionResult
  releaseBoundWorker(concernId: Id, workerSessionId?: Id): ConcernActionResult
  resumeOnNewEvidence(input: ResumeOnNewEvidenceInput): ConcernActionResult
  checkExtensionAfterCompletion(concernId: Id, input: ExtensionCheckInput): ExtensionCheckResult
  stopConcern(concernId: Id, reason: string): ConcernActionResult
  emergencyStopAll(reason: string): { readonly ok: boolean; readonly stoppedCount: number; readonly stoppedConcernIds: readonly Id[] }
  revokeGrant(grantId: Id): void
  getConcern(concernId: Id): ContinuousConcernRecord | null
  listConcerns(): readonly ContinuousConcernRecord[]
  exportState(): PersistedContinuousState
  restoreState(state: PersistedContinuousState): RestoreStateResult
  startSpeculativeTask(input: SpeculativeTaskInput): SpeculativeStartResult
  attemptSpeculativeAction(input: SpeculativeActionAttemptInput): SpeculativeActionAttemptResult
  discardSpeculative(specId: Id, reason?: string): SpeculativeDiscardResult
  adoptSpeculativeArtifact(input: AdoptSpeculativeInput): AdoptSpeculativeResult
  getSpeculativeArtifact(specId: Id): SpeculativeArtifact | null
  listSpeculativeArtifacts(): readonly SpeculativeArtifact[]
  dispose(): void
}

interface MutableConcern {
  readonly concernId: Id
  readonly commitmentId: Id
  readonly rootLineageId: Id
  objective: string
  status: ContinuousConcernStatus
  readonly allowedScopes: readonly string[]
  readonly grantRef: CommitmentGrantRef
  boundWorkerSessionId: Id | null
  stepsExecuted: number
  readonly maxSteps: number
  failureCount: number
  readonly maxFailures: number
  lastFailureSignature: string | null
  lastFailureEvidenceKey: string | null
  readonly seenEvidenceIds: Set<Id>
  readonly decisionHistory: ContinuousDecisionRecord[]
  readonly createdAt: number
  updatedAt: number
  stopReason: string | null
}

interface MutableSpeculative {
  readonly specId: Id
  readonly kind: SpeculativeTaskKind
  readonly topic: string
  status: SpeculativeArtifactStatus
  readonly budgetUnits: number
  readonly outputSummary: string
  readonly evidenceIds: readonly Id[]
  adoptedAsFact: boolean
  adoptedAsCommitment: boolean
  adoptedByGwDecisionId: Id | null
  readonly createdAt: number
  settledAt: number | null
}

const MAX_HISTORY_PER_CONCERN = 64
const MAX_SEEN_EVIDENCE = 256
const MAX_CONCERNS = 128
const MAX_SPECULATIVE_HISTORY = 256
const MAX_TOMBSTONES = 1024

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.floor(raw)))
}

function normalizeEvidenceIds(ids: readonly Id[] | undefined): Id[] {
  if (!Array.isArray(ids)) return []
  const out: Id[] = []
  for (const raw of ids) {
    const t = String(raw || '').trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

function hasNovelEvidence(c: MutableConcern, ids: readonly Id[] | undefined): boolean {
  const norm = normalizeEvidenceIds(ids)
  return norm.some((id) => !c.seenEvidenceIds.has(id))
}

function freezeConcern(c: MutableConcern): ContinuousConcernRecord {
  return Object.freeze({
    concernId: c.concernId,
    commitmentId: c.commitmentId,
    rootLineageId: c.rootLineageId,
    objective: c.objective,
    status: c.status,
    allowedScopes: Object.freeze([...c.allowedScopes]),
    grantRef: Object.freeze({ ...c.grantRef, scope: Object.freeze([...c.grantRef.scope]) }),
    boundWorkerSessionId: c.boundWorkerSessionId,
    stepsExecuted: c.stepsExecuted,
    maxSteps: c.maxSteps,
    failureCount: c.failureCount,
    maxFailures: c.maxFailures,
    lastFailureSignature: c.lastFailureSignature,
    lastFailureEvidenceKey: c.lastFailureEvidenceKey,
    seenEvidenceIds: Object.freeze([...c.seenEvidenceIds]),
    decisionHistory: Object.freeze(
      c.decisionHistory.map((d) => Object.freeze({ ...d, evidenceIds: Object.freeze([...d.evidenceIds]) })),
    ),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    stopReason: c.stopReason,
  })
}

function freezeSpeculative(s: MutableSpeculative): SpeculativeArtifact {
  return Object.freeze({
    specId: s.specId,
    kind: s.kind,
    topic: s.topic,
    speculative: true,
    status: s.status,
    budgetUnits: s.budgetUnits,
    outputSummary: s.outputSummary,
    evidenceIds: Object.freeze([...s.evidenceIds]),
    adoptedAsFact: s.adoptedAsFact,
    adoptedAsCommitment: s.adoptedAsCommitment,
    adoptedByGwDecisionId: s.adoptedByGwDecisionId,
    externalSideEffects: 0,
    createdAt: s.createdAt,
    settledAt: s.settledAt,
  })
}

export function createContinuousAndSpeculativeRuntime(
  options: ContinuousAndSpeculativeRuntimeOptions,
): ContinuousAndSpeculativeRuntime {
  const workspace = options.workspace
  const principalId = String(options.principalId || 'owner').trim() || 'owner'
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const isGwAvailableProbe = typeof options.isGwAvailable === 'function' ? options.isGwAvailable : () => true
  const maxActiveSpeculative = clampInt(options.maxActiveSpeculative, 4, 1, 32)
  const maxSpeculativeBudgetUnits = clampInt(options.maxSpeculativeBudgetUnits, 16, 1, 256)

  let disposed = false
  let seq = 0
  const concerns = new Map<Id, MutableConcern>()
  const cancelledConcernIds = new Set<Id>()
  const revokedGrantIds = new Set<Id>()
  const speculatives = new Map<Id, MutableSpeculative>()
  const discardedSpecIds = new Set<Id>()

  const isGwReachable = (): boolean => {
    if (disposed || workspace.isDisposed() || workspace.isAdmissionBlocked()) return false
    try {
      return Boolean(isGwAvailableProbe())
    } catch {
      return false
    }
  }

  const readGwCommitmentGuards = (): { readonly stopped: ReadonlySet<Id>; readonly revoked: ReadonlySet<Id> } => {
    if (workspace.isDisposed()) return { stopped: new Set(), revoked: new Set() }
    try {
      const snap = workspace.exportCommitmentState()
      const stopped = new Set<Id>(snap.stoppedCommitmentIds ?? [])
      for (const cm of snap.commitments ?? []) {
        if (cm.status === 'cancelled' || cm.stoppedByHuman) stopped.add(cm.commitmentId)
      }
      const revoked = new Set<Id>(snap.revokedGrantIds ?? [])
      return { stopped, revoked }
    } catch {
      return { stopped: new Set(), revoked: new Set() }
    }
  }

  const reconcileConcernAgainstGw = (c: MutableConcern, ts: number): 'ok' | 'stopped' | 'grant-revoked' => {
    const gwGuards = readGwCommitmentGuards()
    if (gwGuards.stopped.has(c.commitmentId)) {
      c.status = 'cancelled'
      c.boundWorkerSessionId = null
      c.stopReason = c.stopReason || 'stopped-in-gw'
      c.updatedAt = ts
      cancelledConcernIds.add(c.concernId)
      return 'stopped'
    }
    if (revokedGrantIds.has(c.grantRef.grantId) || gwGuards.revoked.has(c.grantRef.grantId)) {
      revokedGrantIds.add(c.grantRef.grantId)
      if (c.status !== 'cancelled' && c.status !== 'wrapped-up') {
        c.status = 'waiting-human'
        c.updatedAt = ts
      }
      return 'grant-revoked'
    }
    return 'ok'
  }

  const recordEvidenceIds = (c: MutableConcern, ids: readonly Id[]): void => {
    for (const id of normalizeEvidenceIds(ids)) {
      c.seenEvidenceIds.add(id)
      if (c.seenEvidenceIds.size > MAX_SEEN_EVIDENCE) {
        const oldest = c.seenEvidenceIds.values().next().value
        if (oldest !== undefined) c.seenEvidenceIds.delete(oldest)
      }
    }
  }

  const pushDecision = (c: MutableConcern, rec: ContinuousDecisionRecord): void => {
    c.decisionHistory.push(rec)
    if (c.decisionHistory.length > MAX_HISTORY_PER_CONCERN) {
      c.decisionHistory.splice(0, c.decisionHistory.length - MAX_HISTORY_PER_CONCERN)
    }
  }

  const countActiveSpeculative = (): { readonly activeCount: number; readonly usedUnits: number } => {
    let activeCount = 0
    let usedUnits = 0
    for (const s of speculatives.values()) {
      if (s.status === 'prepared') {
        activeCount += 1
        usedUnits += s.budgetUnits
      }
    }
    return { activeCount, usedUnits }
  }

  const pruneSettledSpeculatives = (): void => {
    while (speculatives.size > MAX_SPECULATIVE_HISTORY) {
      let evictedKey: Id | null = null
      for (const [k, s] of speculatives) {
        if (s.status !== 'prepared') {
          evictedKey = k
          break
        }
      }
      if (!evictedKey) break
      const evicted = speculatives.get(evictedKey)
      if (evicted?.status === 'discarded') {
        discardedSpecIds.add(evictedKey)
        if (discardedSpecIds.size > MAX_TOMBSTONES) {
          const oldest = discardedSpecIds.values().next().value
          if (oldest !== undefined) discardedSpecIds.delete(oldest)
        }
      }
      speculatives.delete(evictedKey)
    }
  }

  const registerConcern = (input: RegisterConcernInput): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    const concernId = String(input.concernId || '').trim()
    const commitmentId = String(input.commitmentId || '').trim()
    const rootLineageId = String(input.rootLineageId || '').trim()
    const objective = String(input.objective || '').trim()
    if (!concernId || !commitmentId || !rootLineageId || !objective) {
      return Object.freeze({ ok: false, code: 'invalid-input' })
    }
    if (containsSecretMaterial(input)) {
      return Object.freeze({ ok: false, code: 'secret-prohibited' })
    }
    if (cancelledConcernIds.has(concernId)) {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable' })
    }
    if (concerns.has(concernId)) {
      return Object.freeze({ ok: false, code: 'duplicate-concern-id' })
    }
    if (!isGwReachable()) {
      return Object.freeze({ ok: false, code: 'gw-unavailable' })
    }
    const ts = now()
    const gwGuards = readGwCommitmentGuards()
    if (gwGuards.stopped.has(commitmentId)) {
      cancelledConcernIds.add(concernId)
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable' })
    }
    if (revokedGrantIds.has(input.grantRef.grantId) || gwGuards.revoked.has(input.grantRef.grantId)) {
      revokedGrantIds.add(input.grantRef.grantId)
      return Object.freeze({ ok: false, code: 'grant-revoked', needsGwReevaluation: true })
    }
    if (typeof input.grantRef.expiresAt === 'number' && Number.isFinite(input.grantRef.expiresAt) && ts >= input.grantRef.expiresAt) {
      return Object.freeze({ ok: false, code: 'grant-expired', needsGwReevaluation: true })
    }

    /* Check capacity BEFORE adopting in GW; evict ONLY terminal concerns, never silently orphan active concerns! */
    if (concerns.size >= MAX_CONCERNS) {
      let evictKey: Id | null = null
      for (const [k, existing] of concerns) {
        if (existing.status === 'wrapped-up' || existing.status === 'cancelled') {
          evictKey = k
          break
        }
      }
      if (!evictKey) {
        return Object.freeze({ ok: false, code: 'budget-exhausted', needsGwReevaluation: true })
      }
      const evicted = concerns.get(evictKey)
      if (evicted?.status === 'cancelled') cancelledConcernIds.add(evictKey)
      concerns.delete(evictKey)
    }

    const normEv = normalizeEvidenceIds(input.evidenceIds)
    const adopted = workspace.adoptCommitment({
      commitmentId,
      summary: objective.slice(0, 220),
      evidenceIds: normEv.length > 0 ? normEv : [concernId],
      boundSessionId: input.boundWorkerSessionId ?? null,
      grantRef: input.grantRef,
      correlationId: `corr-concern-${concernId}`,
      nowMs: ts,
    })
    if (!adopted.ok) {
      const mappedCode =
        adopted.code === 'commitment-stopped'
          ? 'concern-cancelled-non-resurrectable'
          : adopted.code === 'unauthorized'
            ? 'grant-revoked'
            : adopted.code === 'expired'
              ? 'grant-expired'
              : 'gw-unavailable'
      if (adopted.code === 'commitment-stopped') cancelledConcernIds.add(concernId)
      return Object.freeze({
        ok: false,
        code: mappedCode,
        ...(mappedCode === 'grant-revoked' || mappedCode === 'grant-expired' ? { needsGwReevaluation: true } : {}),
        error: adopted.message,
      })
    }

    const rec: MutableConcern = {
      concernId,
      commitmentId,
      rootLineageId,
      objective,
      status: 'active',
      allowedScopes: [...new Set(input.allowedScopes.map((s) => String(s || '').trim()).filter(Boolean))],
      grantRef: { ...input.grantRef, scope: [...input.grantRef.scope] },
      boundWorkerSessionId: input.boundWorkerSessionId ?? null,
      stepsExecuted: 0,
      maxSteps: clampInt(input.maxSteps, 16, 1, 256),
      failureCount: 0,
      maxFailures: clampInt(input.maxFailures, 5, 1, 32),
      lastFailureSignature: null,
      lastFailureEvidenceKey: null,
      seenEvidenceIds: new Set<Id>(normEv),
      decisionHistory: [],
      createdAt: ts,
      updatedAt: ts,
      stopReason: null,
    }
    concerns.set(concernId, rec)
    return Object.freeze({ ok: true, concern: freezeConcern(rec) })
  }

  const advanceConcern = (input: AdvanceConcernInput): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    if (!ALLOWED_DECISIONS.has(input.decision)) {
      return Object.freeze({ ok: false, code: 'invalid-input' })
    }
    if (containsSecretMaterial(input)) {
      return Object.freeze({ ok: false, code: 'secret-prohibited' })
    }
    const c = concerns.get(input.concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    if (c.status === 'cancelled' || cancelledConcernIds.has(c.concernId)) {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (c.status === 'wrapped-up') {
      return Object.freeze({ ok: false, code: 'concern-already-completed', concern: freezeConcern(c) })
    }
    if (c.status === 'human-takeover') {
      return Object.freeze({ ok: false, code: 'human-takeover-active', concern: freezeConcern(c) })
    }

    const ts = now()
    const gwCheck = reconcileConcernAgainstGw(c, ts)
    if (gwCheck === 'stopped') {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (gwCheck === 'grant-revoked') {
      return Object.freeze({ ok: false, code: 'grant-revoked', needsGwReevaluation: true, concern: freezeConcern(c) })
    }
    if (typeof c.grantRef.expiresAt === 'number' && Number.isFinite(c.grantRef.expiresAt) && ts >= c.grantRef.expiresAt) {
      c.status = 'waiting-human'
      c.updatedAt = ts
      return Object.freeze({ ok: false, code: 'grant-expired', needsGwReevaluation: true, concern: freezeConcern(c) })
    }

    const scope = String(input.requestedScope || '').trim()
    if (!scope || !c.allowedScopes.includes(scope) || !c.grantRef.scope.includes(scope)) {
      return Object.freeze({
        ok: false,
        code: 'out-of-scope-reauth-required',
        needsGwReevaluation: true,
        concern: freezeConcern(c),
      })
    }

    const isExitOrPause =
      input.decision === 'wrap-up' || input.decision === 'wait-condition' || input.decision === 'request-human'
    if (!isExitOrPause && (c.stepsExecuted >= c.maxSteps || c.failureCount >= c.maxFailures)) {
      c.status = 'waiting-condition'
      c.updatedAt = ts
      return Object.freeze({
        ok: false,
        code: 'budget-exhausted',
        needsGwReevaluation: true,
        concern: freezeConcern(c),
      })
    }

    if (input.decision === 'revise-goal') {
      const nextObj = String(input.revisedObjective || '').trim()
      if (!nextObj) return Object.freeze({ ok: false, code: 'invalid-input', concern: freezeConcern(c) })
      if (!isGwReachable()) return Object.freeze({ ok: false, code: 'gw-unavailable', concern: freezeConcern(c) })
    }

    const normEv = normalizeEvidenceIds(input.evidenceIds)
    const decisionId = `cdec-${c.concernId}-${++seq}`

    /* For wrap-up, GW commitment receipt MUST succeed BEFORE mutating local status (zero split truth!) */
    if (input.decision === 'wrap-up') {
      if (!isGwReachable()) {
        return Object.freeze({ ok: false, code: 'gw-unavailable', concern: freezeConcern(c) })
      }
      const rcpt = workspace.recordCommitmentReceipt({
        commitmentId: c.commitmentId,
        status: 'completed',
        receiptId: decisionId,
        evidenceIds: normEv,
        correlationId: `corr-concern-${c.concernId}`,
        nowMs: ts,
      })
      if (!rcpt.ok) {
        if (rcpt.code === 'commitment-stopped') {
          c.status = 'cancelled'
          c.boundWorkerSessionId = null
          cancelledConcernIds.add(c.concernId)
          return Object.freeze({
            ok: false,
            code: 'concern-cancelled-non-resurrectable',
            concern: freezeConcern(c),
            error: rcpt.message,
          })
        }
        return Object.freeze({
          ok: false,
          code: 'gw-unavailable',
          concern: freezeConcern(c),
          error: rcpt.message,
        })
      }
    }

    /* For revise-goal, sync revision packet to GW BEFORE mutating objective */
    if (input.decision === 'revise-goal') {
      const snapPre = workspace.snapshot()
      const revPacket = createTemporalFoldedPacket({
        messageId: `concern-revise-${c.concernId}-${++seq}`,
        correlationId: `corr-concern-${c.concernId}`,
        causationId: decisionId,
        lineageId: c.rootLineageId,
        tier: 'component-gw',
        nodeId: `continuous:${principalId}`,
        instanceId: `concern:${c.concernId}`,
        generation: snapPre.generation,
        observedAt: ts,
        ttlMs: 300_000,
        stage: 'concern-goal-revised',
        summary: `Revised objective: ${String(input.revisedObjective).trim().slice(0, 200)}`,
        provenance: 'fact',
        dataPurpose: 'internal-record',
        evidenceIds: normEv.length > 0 ? normEv : [decisionId],
      })
      const admitted = workspace.submitTemporalPacket(revPacket, { nowMs: ts })
      if (!admitted.ok) {
        return Object.freeze({
          ok: false,
          code: 'gw-unavailable',
          concern: freezeConcern(c),
          error: admitted.message,
        })
      }
    }

    const snap = workspace.snapshot()
    c.stepsExecuted += 1
    c.updatedAt = ts
    recordEvidenceIds(c, normEv)
    if (input.decision === 'revise-goal' && input.revisedObjective) {
      c.objective = input.revisedObjective.trim()
    }
    if (input.decision === 'wait-condition') c.status = 'waiting-condition'
    else if (input.decision === 'request-human') c.status = 'waiting-human'
    else if (input.decision === 'wrap-up') c.status = 'wrapped-up'
    else c.status = 'active'

    pushDecision(c, {
      decisionId,
      decision: input.decision,
      reason: String(input.reason || '').trim().slice(0, 240),
      evidenceIds: normEv,
      requestedScope: scope,
      frameRevision: snap.frameRevision,
      generation: snap.generation,
      decidedAt: ts,
    })

    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const recordStageFailure = (input: StageFailureInput): StageFailureResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed', spinningBlocked: false, autoTransitionedToWait: false })
    if (containsSecretMaterial(input)) {
      return Object.freeze({ ok: false, code: 'secret-prohibited', spinningBlocked: false, autoTransitionedToWait: false })
    }
    const c = concerns.get(input.concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found', spinningBlocked: false, autoTransitionedToWait: false })
    if (c.status === 'cancelled' || cancelledConcernIds.has(c.concernId)) {
      return Object.freeze({
        ok: false,
        code: 'concern-cancelled-non-resurrectable',
        spinningBlocked: true,
        autoTransitionedToWait: false,
        concern: freezeConcern(c),
      })
    }
    if (c.status === 'wrapped-up') {
      return Object.freeze({
        ok: false,
        code: 'concern-already-completed',
        spinningBlocked: true,
        autoTransitionedToWait: false,
        concern: freezeConcern(c),
      })
    }
    if (c.status === 'human-takeover') {
      return Object.freeze({
        ok: false,
        code: 'human-takeover-active',
        spinningBlocked: true,
        autoTransitionedToWait: false,
        concern: freezeConcern(c),
      })
    }

    const sig = String(input.failureSignature || '').trim()
    const normEv = normalizeEvidenceIds(input.evidenceIds)
    const evKey = [...normEv].sort().join('|')
    const novel = normEv.some((id) => !c.seenEvidenceIds.has(id))
    const ts = now()

    /* Anti-repeat failure wall: same failure signature + zero novel evidence => block spinning immediately & auto-wait */
    if (c.lastFailureSignature === sig && (!novel || c.lastFailureEvidenceKey === evKey)) {
      c.status = 'waiting-condition'
      c.updatedAt = ts
      return Object.freeze({
        ok: false,
        code: 'repeat-failure-wall',
        spinningBlocked: true,
        autoTransitionedToWait: true,
        concern: freezeConcern(c),
      })
    }

    c.failureCount += 1
    c.lastFailureSignature = sig
    c.lastFailureEvidenceKey = evKey
    c.updatedAt = ts
    recordEvidenceIds(c, normEv)

    if (c.failureCount >= c.maxFailures) {
      c.status = 'waiting-condition'
      return Object.freeze({
        ok: false,
        code: 'failure-budget-exhausted',
        spinningBlocked: true,
        autoTransitionedToWait: true,
        concern: freezeConcern(c),
      })
    }

    return Object.freeze({
      ok: true,
      spinningBlocked: false,
      autoTransitionedToWait: false,
      concern: freezeConcern(c),
    })
  }

  const evaluateIdleCycle = (
    concernId: Id,
    input: { readonly hasNewEvidence: boolean; readonly newEvidenceIds?: readonly Id[] },
  ): IdleCycleResult => {
    const c = concerns.get(concernId)
    if (!c || disposed) {
      return Object.freeze({ ok: false, concernId, modelWakeups: 0, status: 'not-found' })
    }
    if (containsSecretMaterial(input)) {
      return Object.freeze({ ok: false, concernId, modelWakeups: 0, status: c.status, code: 'secret-prohibited' })
    }
    if (
      c.status === 'cancelled' ||
      c.status === 'wrapped-up' ||
      c.status === 'human-takeover' ||
      c.status === 'waiting-human'
    ) {
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: c.status })
    }
    const ts = now()
    const gwCheck = reconcileConcernAgainstGw(c, ts)
    if (gwCheck === 'stopped') {
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: 'cancelled' })
    }
    if (gwCheck === 'grant-revoked') {
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: 'waiting-human', code: 'grant-revoked' })
    }
    if (typeof c.grantRef.expiresAt === 'number' && Number.isFinite(c.grantRef.expiresAt) && ts >= c.grantRef.expiresAt) {
      c.status = 'waiting-human'
      c.updatedAt = ts
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: 'waiting-human', code: 'grant-expired' })
    }
    if (c.stepsExecuted >= c.maxSteps || c.failureCount >= c.maxFailures) {
      c.status = 'waiting-condition'
      c.updatedAt = ts
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: 'waiting-condition', code: 'budget-exhausted' })
    }

    const genuinelyNew =
      input.hasNewEvidence &&
      (input.newEvidenceIds !== undefined ? hasNovelEvidence(c, input.newEvidenceIds) : true)
    if (!genuinelyNew) {
      c.status = 'waiting-condition'
      c.updatedAt = ts
      return Object.freeze({ ok: true, concernId, modelWakeups: 0, status: 'waiting-condition' })
    }
    c.status = 'active'
    c.updatedAt = ts
    if (input.newEvidenceIds) recordEvidenceIds(c, input.newEvidenceIds)
    return Object.freeze({ ok: true, concernId, modelWakeups: 1, status: 'active' })
  }

  const humanTakeover = (concernId: Id, reason: string): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    if (containsSecretMaterial(reason)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
    const c = concerns.get(concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    if (c.status === 'cancelled' || cancelledConcernIds.has(c.concernId)) {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (c.status === 'wrapped-up') {
      return Object.freeze({ ok: false, code: 'concern-already-completed', concern: freezeConcern(c) })
    }
    c.status = 'human-takeover'
    c.updatedAt = now()
    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const humanHandback = (
    concernId: Id,
    input: { readonly summary: string; readonly evidenceIds: readonly Id[] },
  ): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
    const c = concerns.get(concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    if (c.status === 'cancelled' || cancelledConcernIds.has(c.concernId)) {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (c.status === 'wrapped-up') {
      return Object.freeze({ ok: false, code: 'concern-already-completed', concern: freezeConcern(c) })
    }
    if (c.status !== 'human-takeover') {
      return Object.freeze({ ok: false, code: 'invalid-input', concern: freezeConcern(c) })
    }
    const ts = now()
    const normEv = normalizeEvidenceIds(input.evidenceIds)
    recordEvidenceIds(c, normEv)
    c.status = 'waiting-condition'
    c.updatedAt = ts
    const snap = workspace.snapshot()
    pushDecision(c, {
      decisionId: `chandback-${c.concernId}-${++seq}`,
      decision: 'wait-condition',
      reason: `human-handback: ${String(input.summary || '').trim().slice(0, 200)}`,
      evidenceIds: normEv,
      requestedScope: c.allowedScopes[0] || 'handback',
      frameRevision: snap.frameRevision,
      generation: snap.generation,
      decidedAt: ts,
    })
    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const releaseBoundWorker = (concernId: Id, workerSessionId?: Id): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    const c = concerns.get(concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    const matchesBound = !workerSessionId || c.boundWorkerSessionId === workerSessionId
    if (matchesBound) {
      c.boundWorkerSessionId = null
      if (c.status === 'active') {
        c.status = 'waiting-condition'
      }
      c.updatedAt = now()
    }
    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const resumeOnNewEvidence = (input: ResumeOnNewEvidenceInput): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
    const c = concerns.get(input.concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    if (c.status === 'cancelled' || cancelledConcernIds.has(c.concernId)) {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (c.status === 'wrapped-up') {
      return Object.freeze({ ok: false, code: 'concern-already-completed', concern: freezeConcern(c) })
    }
    if (c.status === 'human-takeover') {
      return Object.freeze({ ok: false, code: 'human-takeover-active', concern: freezeConcern(c) })
    }
    const ts = now()
    const gwCheck = reconcileConcernAgainstGw(c, ts)
    if (gwCheck === 'stopped') {
      return Object.freeze({ ok: false, code: 'concern-cancelled-non-resurrectable', concern: freezeConcern(c) })
    }
    if (gwCheck === 'grant-revoked') {
      return Object.freeze({ ok: false, code: 'grant-revoked', needsGwReevaluation: true, concern: freezeConcern(c) })
    }
    if (typeof c.grantRef.expiresAt === 'number' && Number.isFinite(c.grantRef.expiresAt) && ts >= c.grantRef.expiresAt) {
      return Object.freeze({ ok: false, code: 'grant-expired', needsGwReevaluation: true, concern: freezeConcern(c) })
    }
    if (c.stepsExecuted >= c.maxSteps || c.failureCount >= c.maxFailures) {
      return Object.freeze({ ok: false, code: 'budget-exhausted', needsGwReevaluation: true, concern: freezeConcern(c) })
    }
    if (!isGwReachable()) {
      return Object.freeze({ ok: false, code: 'gw-unavailable', concern: freezeConcern(c) })
    }
    const normEv = normalizeEvidenceIds(input.evidenceIds)
    if (!normEv.some((id) => !c.seenEvidenceIds.has(id))) {
      return Object.freeze({ ok: false, code: 'invalid-input', concern: freezeConcern(c) })
    }

    /* Submit to GW FIRST and verify admission BEFORE mutating local concern state (zero fake success / torn state) */
    const snap = workspace.snapshot()
    const packet = createTemporalFoldedPacket({
      messageId: `concern-resume-${c.concernId}-${++seq}`,
      correlationId: `corr-concern-${c.concernId}`,
      causationId: null,
      lineageId: c.rootLineageId,
      tier: 'component-gw',
      nodeId: `continuous:${principalId}`,
      instanceId: `concern:${c.concernId}`,
      generation: snap.generation,
      observedAt: ts,
      ttlMs: 300_000,
      stage: 'concern-resumed',
      summary: String(input.summary || '').trim().slice(0, 220),
      provenance: 'fact',
      dataPurpose: 'internal-record',
      evidenceIds: normEv,
    })
    const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
    if (!admitted.ok) {
      return Object.freeze({
        ok: false,
        code: 'gw-unavailable',
        error: admitted.message,
        concern: freezeConcern(c),
      })
    }

    recordEvidenceIds(c, normEv)
    if (input.newWorkerSessionId !== undefined) {
      c.boundWorkerSessionId = input.newWorkerSessionId
    }
    c.status = 'active'
    c.updatedAt = ts
    const postSnap = workspace.snapshot()
    pushDecision(c, {
      decisionId: `cresume-${c.concernId}-${++seq}`,
      decision: 'continue',
      reason: `resumed-on-evidence: ${String(input.summary || '').trim().slice(0, 200)}`,
      evidenceIds: normEv,
      requestedScope: c.allowedScopes[0] || 'resume',
      frameRevision: postSnap.frameRevision,
      generation: postSnap.generation,
      decidedAt: ts,
    })
    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const checkExtensionAfterCompletion = (
    concernId: Id,
    input: ExtensionCheckInput,
  ): ExtensionCheckResult => {
    if (disposed) {
      return Object.freeze({
        ok: false,
        code: 'disposed',
        extensionRecommended: false,
        requiresSeparateGwAdoption: true,
        rootConcernRemainsWrappedUp: false,
      })
    }
    if (containsSecretMaterial(input)) {
      return Object.freeze({
        ok: false,
        code: 'secret-prohibited',
        extensionRecommended: false,
        requiresSeparateGwAdoption: true,
        rootConcernRemainsWrappedUp: false,
      })
    }
    const c = concerns.get(concernId)
    if (!c) {
      return Object.freeze({
        ok: false,
        code: 'not-found',
        extensionRecommended: false,
        requiresSeparateGwAdoption: true,
        rootConcernRemainsWrappedUp: false,
      })
    }
    if (c.status !== 'wrapped-up') {
      return Object.freeze({
        ok: false,
        code: 'not-completed',
        extensionRecommended: false,
        requiresSeparateGwAdoption: true,
        rootConcernRemainsWrappedUp: false,
      })
    }
    const novel = hasNovelEvidence(c, input.followUpEvidenceIds)
    const objective = String(input.proposedFollowUpObjective || '').trim()
    return Object.freeze({
      ok: true,
      extensionRecommended: Boolean(novel && objective.length > 0),
      requiresSeparateGwAdoption: true,
      rootConcernRemainsWrappedUp: c.status === 'wrapped-up',
      ...(objective ? { proposedFollowUpObjective: objective } : {}),
    })
  }

  const stopConcern = (concernId: Id, reason: string): ConcernActionResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    const c = concerns.get(concernId)
    if (!c) return Object.freeze({ ok: false, code: 'not-found' })
    const ts = now()
    const cleanReason = redactSecretsInText(reason || 'stopped') || 'stopped'
    c.status = 'cancelled'
    c.boundWorkerSessionId = null
    c.stopReason = cleanReason
    c.updatedAt = ts
    cancelledConcernIds.add(c.concernId)
    if (!workspace.isDisposed()) {
      workspace.stopCommitment(c.commitmentId, cleanReason, ts)
    }
    return Object.freeze({ ok: true, concern: freezeConcern(c) })
  }

  const emergencyStopAll = (reason: string) => {
    if (disposed) return Object.freeze({ ok: false, stoppedCount: 0, stoppedConcernIds: Object.freeze([]) })
    const cleanReason = redactSecretsInText(reason || 'emergency-stop') || 'emergency-stop'
    const stoppedIds: Id[] = []
    for (const c of concerns.values()) {
      if (c.status !== 'cancelled' && c.status !== 'wrapped-up') {
        stopConcern(c.concernId, cleanReason)
        stoppedIds.push(c.concernId)
      }
    }
    for (const s of speculatives.values()) {
      if (s.status === 'prepared') {
        s.status = 'discarded'
        s.settledAt = now()
      }
    }
    return Object.freeze({
      ok: true,
      stoppedCount: stoppedIds.length,
      stoppedConcernIds: Object.freeze(stoppedIds),
    })
  }

  const revokeGrant = (grantId: Id): void => {
    if (disposed) return
    const id = String(grantId || '').trim()
    if (!id) return
    revokedGrantIds.add(id)
  }

  const exportState = (): PersistedContinuousState =>
    Object.freeze({
      schemaVersion: 1,
      concerns: Object.freeze([...concerns.values()].map(freezeConcern)),
      cancelledConcernIds: Object.freeze([...cancelledConcernIds]),
      revokedGrantIds: Object.freeze([...revokedGrantIds]),
    })

  const restoreState = (state: PersistedContinuousState): RestoreStateResult => {
    if (disposed) {
      return Object.freeze({
        ok: false,
        code: 'disposed',
        restoredCount: 0,
        cancelledByReconciliationCount: 0,
        readoptedCount: 0,
      })
    }
    if (!state || state.schemaVersion !== 1 || !Array.isArray(state.concerns)) {
      return Object.freeze({
        ok: false,
        code: 'invalid-state',
        restoredCount: 0,
        cancelledByReconciliationCount: 0,
        readoptedCount: 0,
      })
    }
    if (containsSecretMaterial(state)) {
      return Object.freeze({
        ok: false,
        code: 'secret-prohibited',
        restoredCount: 0,
        cancelledByReconciliationCount: 0,
        readoptedCount: 0,
      })
    }

    /* Validate all rows structurally BEFORE touching live state */
    const validatedRows: ContinuousConcernRecord[] = []
    for (const row of state.concerns.slice(0, MAX_CONCERNS)) {
      if (
        !row ||
        typeof row !== 'object' ||
        typeof row.concernId !== 'string' ||
        !row.concernId.trim() ||
        typeof row.commitmentId !== 'string' ||
        !row.commitmentId.trim() ||
        typeof row.rootLineageId !== 'string' ||
        !row.rootLineageId.trim() ||
        typeof row.objective !== 'string' ||
        !row.objective.trim() ||
        !Array.isArray(row.allowedScopes) ||
        !row.grantRef ||
        typeof row.grantRef.grantId !== 'string' ||
        !Array.isArray(row.grantRef.scope)
      ) {
        return Object.freeze({
          ok: false,
          code: 'invalid-state',
          restoredCount: 0,
          cancelledByReconciliationCount: 0,
          readoptedCount: 0,
        })
      }
      validatedRows.push(row)
    }

    /* UNION (never clear!) tombstones & revoked grants with existing in-memory sets and live GW state */
    const gwGuards = readGwCommitmentGuards()
    for (const id of state.cancelledConcernIds ?? []) {
      if (typeof id === 'string' && id.trim()) cancelledConcernIds.add(id.trim())
    }
    for (const gid of state.revokedGrantIds ?? []) {
      if (typeof gid === 'string' && gid.trim()) revokedGrantIds.add(gid.trim())
    }
    for (const gid of gwGuards.revoked) revokedGrantIds.add(gid)

    const ts = now()
    const gwOnline = isGwReachable()
    const existingGwCommitIds = new Set<Id>(
      !workspace.isDisposed() ? workspace.listAdoptedCommitments().map((x) => x.commitmentId) : [],
    )
    let restoredCount = 0
    let cancelledByReconciliationCount = 0
    let readoptedCount = 0

    for (const row of validatedRows) {
      const cid = row.concernId.trim()
      const isStopped =
        row.status === 'cancelled' ||
        cancelledConcernIds.has(cid) ||
        gwGuards.stopped.has(row.commitmentId)
      if (isStopped) {
        cancelledConcernIds.add(cid)
        if (row.status !== 'cancelled') cancelledByReconciliationCount += 1
      }
      const isGrantRevoked = revokedGrantIds.has(row.grantRef.grantId)
      const isGrantExpired =
        typeof row.grantRef.expiresAt === 'number' &&
        Number.isFinite(row.grantRef.expiresAt) &&
        ts >= row.grantRef.expiresAt

      let status: ContinuousConcernStatus = isStopped
        ? 'cancelled'
        : row.status === 'wrapped-up'
          ? 'wrapped-up'
          : isGrantRevoked || isGrantExpired
            ? 'waiting-human'
            : row.status

      const normSeen = normalizeEvidenceIds(row.seenEvidenceIds).slice(-MAX_SEEN_EVIDENCE)
      const boundedHistory = Array.isArray(row.decisionHistory)
        ? row.decisionHistory.slice(-MAX_HISTORY_PER_CONCERN)
        : []

      /* Re-adopt non-terminal, valid-grant concerns into a fresh GW after host restart so GW stays sole truth */
      if (
        gwOnline &&
        status !== 'cancelled' &&
        status !== 'wrapped-up' &&
        !isGrantRevoked &&
        !isGrantExpired &&
        !existingGwCommitIds.has(row.commitmentId)
      ) {
        const adopted = workspace.adoptCommitment({
          commitmentId: row.commitmentId,
          summary: row.objective.slice(0, 220),
          evidenceIds: normSeen.length > 0 ? normSeen : [cid],
          boundSessionId: row.boundWorkerSessionId ?? null,
          grantRef: row.grantRef,
          correlationId: `corr-concern-${cid}`,
          nowMs: ts,
        })
        if (adopted.ok) {
          readoptedCount += 1
          existingGwCommitIds.add(row.commitmentId)
        } else if (adopted.code === 'commitment-stopped') {
          status = 'cancelled'
          cancelledConcernIds.add(cid)
          cancelledByReconciliationCount += 1
        }
      }

      concerns.set(cid, {
        concernId: cid,
        commitmentId: row.commitmentId.trim(),
        rootLineageId: row.rootLineageId.trim(),
        objective: row.objective.trim(),
        status,
        allowedScopes: [...new Set(row.allowedScopes.map((s) => String(s || '').trim()).filter(Boolean))],
        grantRef: { ...row.grantRef, scope: [...row.grantRef.scope] },
        boundWorkerSessionId: status === 'cancelled' ? null : (row.boundWorkerSessionId ?? null),
        stepsExecuted: clampInt(row.stepsExecuted, 0, 0, 10_000),
        maxSteps: clampInt(row.maxSteps, 16, 1, 256),
        failureCount: clampInt(row.failureCount, 0, 0, 10_000),
        maxFailures: clampInt(row.maxFailures, 5, 1, 32),
        lastFailureSignature: row.lastFailureSignature ?? null,
        lastFailureEvidenceKey: row.lastFailureEvidenceKey ?? null,
        seenEvidenceIds: new Set<Id>(normSeen),
        decisionHistory: boundedHistory,
        createdAt: typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : ts,
        updatedAt: typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : ts,
        stopReason: status === 'cancelled' ? (row.stopReason || 'reconciled-cancelled') : (row.stopReason ?? null),
      })
      restoredCount += 1
    }

    return Object.freeze({
      ok: true,
      restoredCount,
      cancelledByReconciliationCount,
      readoptedCount,
    })
  }

  /* ---- V7: Speculative Execution (budgeted, discardable, ZERO external sends/mutations) ---- */
  const startSpeculativeTask = (input: SpeculativeTaskInput): SpeculativeStartResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    const specId = String(input.specId || '').trim()
    const topic = String(input.topic || '').trim()
    const outputSummary = String(input.outputSummary || '').trim()
    const budgetUnits = typeof input.budgetUnits === 'number' && Number.isFinite(input.budgetUnits) ? Math.floor(input.budgetUnits) : 0
    if (!specId || !topic || !outputSummary || budgetUnits < 1) {
      return Object.freeze({ ok: false, code: 'invalid-input' })
    }
    if (input.secret === true || containsSecretMaterial(input)) {
      return Object.freeze({ ok: false, code: 'secret-prohibited' })
    }
    if (speculatives.has(specId) || discardedSpecIds.has(specId)) {
      return Object.freeze({ ok: false, code: 'duplicate-spec-id' })
    }
    const { activeCount, usedUnits } = countActiveSpeculative()
    if (activeCount >= maxActiveSpeculative || usedUnits + budgetUnits > maxSpeculativeBudgetUnits) {
      return Object.freeze({ ok: false, code: 'speculative-budget-exceeded' })
    }
    const s: MutableSpeculative = {
      specId,
      kind: input.kind,
      topic,
      status: 'prepared',
      budgetUnits,
      outputSummary: outputSummary.slice(0, 240),
      evidenceIds: normalizeEvidenceIds(input.evidenceIds),
      adoptedAsFact: false,
      adoptedAsCommitment: false,
      adoptedByGwDecisionId: null,
      createdAt: now(),
      settledAt: null,
    }
    speculatives.set(specId, s)
    pruneSettledSpeculatives()
    return Object.freeze({ ok: true, artifact: freezeSpeculative(s) })
  }

  const attemptSpeculativeAction = (input: SpeculativeActionAttemptInput): SpeculativeActionAttemptResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed', allowed: false })
    if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited', allowed: false })
    const s = speculatives.get(input.specId)
    if (!s) return Object.freeze({ ok: false, code: 'not-found', allowed: false })
    if (s.status !== 'prepared') return Object.freeze({ ok: false, code: 'speculative-not-active', allowed: false })
    /* Fail-closed strict allowlist: ONLY local preparatory actions allowed; ALL external/unknown actions mechanically rejected! */
    if (!ALLOWED_SPECULATIVE_LOCAL_ACTIONS.has(String(input.actionKind || ''))) {
      return Object.freeze({
        ok: false,
        code: 'speculative-external-side-effect-forbidden',
        allowed: false,
      })
    }
    return Object.freeze({ ok: true, allowed: true })
  }

  const discardSpeculative = (specId: Id): SpeculativeDiscardResult => {
    if (disposed) {
      return Object.freeze({ ok: false, code: 'disposed', discarded: false, silent: true, speechEmitted: false, externalSideEffects: 0 })
    }
    const s = speculatives.get(specId)
    if (!s) {
      return Object.freeze({ ok: false, code: 'not-found', discarded: false, silent: true, speechEmitted: false, externalSideEffects: 0 })
    }
    if (s.status === 'adopted') {
      return Object.freeze({ ok: false, code: 'already-adopted', discarded: false, silent: true, speechEmitted: false, externalSideEffects: 0 })
    }
    s.status = 'discarded'
    s.settledAt = now()
    discardedSpecIds.add(specId)
    pruneSettledSpeculatives()
    return Object.freeze({
      ok: true,
      discarded: true,
      silent: true,
      speechEmitted: false,
      externalSideEffects: 0,
    })
  }

  const adoptSpeculativeArtifact = (input: AdoptSpeculativeInput): AdoptSpeculativeResult => {
    if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
    const gwDecisionId = String(input.gwDecisionId || '').trim()
    if (!gwDecisionId || (input.adoptAs !== 'fact' && input.adoptAs !== 'commitment')) {
      return Object.freeze({ ok: false, code: 'invalid-input' })
    }
    if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
    if (discardedSpecIds.has(input.specId)) {
      return Object.freeze({ ok: false, code: 'speculative-already-discarded' })
    }
    const s = speculatives.get(input.specId)
    if (!s) return Object.freeze({ ok: false, code: 'not-found' })
    if (s.status === 'discarded') return Object.freeze({ ok: false, code: 'speculative-already-discarded' })
    if (s.status === 'adopted') return Object.freeze({ ok: false, code: 'speculative-already-adopted' })
    if (!isGwReachable()) return Object.freeze({ ok: false, code: 'gw-unavailable' })

    const ts = now()
    if (input.adoptAs === 'commitment') {
      const explicitCid = typeof input.commitmentId === 'string' ? input.commitmentId.trim() : ''
      const cid = explicitCid || `commit-spec-${s.specId}`
      const gwExisting = workspace.listAdoptedCommitments().some((cm) => cm.commitmentId === cid)
      const localExisting = [...concerns.values()].some((c) => c.commitmentId === cid)
      if (gwExisting || localExisting) {
        return Object.freeze({ ok: false, code: 'commitment-id-collision' })
      }
      const adopted = workspace.adoptCommitment({
        commitmentId: cid,
        summary: s.outputSummary,
        evidenceIds: s.evidenceIds.length > 0 ? [...s.evidenceIds] : [s.specId],
        correlationId: `corr-spec-${s.specId}`,
        causationId: gwDecisionId,
        nowMs: ts,
      })
      if (!adopted.ok) {
        return Object.freeze({ ok: false, code: 'gw-rejected', error: adopted.message })
      }
      s.adoptedAsCommitment = true
    } else {
      const snap = workspace.snapshot()
      const packet = createTemporalFoldedPacket({
        messageId: `spec-adopt-${s.specId}-${++seq}`,
        correlationId: `corr-spec-${s.specId}`,
        causationId: gwDecisionId,
        lineageId: `lin-spec-${s.topic}`,
        tier: 'component-gw',
        nodeId: `speculative:${principalId}`,
        instanceId: `spec:${s.specId}`,
        generation: snap.generation,
        observedAt: ts,
        ttlMs: 300_000,
        stage: 'speculative-adopted-fact',
        summary: s.outputSummary,
        provenance: 'fact',
        dataPurpose: 'internal-record',
        evidenceIds: s.evidenceIds.length > 0 ? [...s.evidenceIds] : [s.specId],
      })
      const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
      if (!admitted.ok) {
        return Object.freeze({ ok: false, code: 'gw-rejected', error: admitted.message })
      }
      s.adoptedAsFact = true
    }

    s.status = 'adopted'
    s.adoptedByGwDecisionId = gwDecisionId
    s.settledAt = ts
    pruneSettledSpeculatives()
    return Object.freeze({ ok: true, artifact: freezeSpeculative(s) })
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    concerns.clear()
    cancelledConcernIds.clear()
    revokedGrantIds.clear()
    speculatives.clear()
    discardedSpecIds.clear()
  }

  return Object.freeze({
    registerConcern,
    advanceConcern,
    recordStageFailure,
    evaluateIdleCycle,
    humanTakeover,
    humanHandback,
    releaseBoundWorker,
    resumeOnNewEvidence,
    checkExtensionAfterCompletion,
    stopConcern,
    emergencyStopAll,
    revokeGrant,
    getConcern: (concernId: Id) => {
      const c = concerns.get(concernId)
      return c ? freezeConcern(c) : null
    },
    listConcerns: () => Object.freeze([...concerns.values()].map(freezeConcern)),
    exportState,
    restoreState,
    startSpeculativeTask,
    attemptSpeculativeAction,
    discardSpeculative,
    adoptSpeculativeArtifact,
    getSpeculativeArtifact: (specId: Id) => {
      const s = speculatives.get(specId)
      return s ? freezeSpeculative(s) : null
    },
    listSpeculativeArtifacts: () => Object.freeze([...speculatives.values()].map(freezeSpeculative)),
    dispose,
  })
}
