/* Problem-agnostic single backend operational Watchdog with bounded self-healing, per-probe timeout isolation,
 * waiting-state protection, real progress-evidence verification, unknown side-effect safety, and zero-leak disposal.
 * Note: An in-process Watchdog observes in-process probes and activities; whole-host freeze/crash is surfaced via
 * disconnect status and handled by boot-time reconciliation rather than claimed as in-process auto-recovery. */

export type WatchdogProbeStatus =
  | 'healthy'
  | 'degraded'
  | 'stalled'
  | 'stalled-no-progress'
  | 'goal-drifted'
  | 'recovered'
  | 'failed'
export type WatchdogActivityPhase = 'active' | 'waiting-external' | 'waiting-approval' | 'paused' | 'idle' | 'terminated'
export type WatchdogStallKind =
  | 'silent-stream'
  | 'receipt-timeout'
  | 'worker-terminated'
  | 'probe-timeout'
  | 'spinning-no-progress'
  | 'goal-drifted'

export interface WatchdogProbeCheckResult {
  readonly healthy: boolean
  readonly detail?: string
  readonly reason?: string
  readonly staleMs?: number
  readonly activityPhase?: WatchdogActivityPhase
  readonly stallKind?: WatchdogStallKind
  readonly hasUnconfirmedExternalSideEffect?: boolean
  readonly progressToken?: string | number | null
  /** V11 Progress Semantics: deterministic signature of substantive task state (distinct from process liveness). */
  readonly stateSignature?: string | null
  /** V11 Progress Semantics: count of new substantive evidence items produced since last patrol. */
  readonly newEvidenceCount?: number
  /** V11 Progress Semantics: whether current worker behavior remains aligned with its declared goal. */
  readonly goalAlignmentOk?: boolean
  readonly goalDriftDetail?: string
  /** V11: Optional commitment/responsibility ID isolating recovery budgets independently. */
  readonly commitmentId?: string | null
}

export interface WatchdogProbeRecoverResult {
  readonly ok: boolean
  readonly detail?: string
  /** DS P1 #4: When true, recovery was deferred (busy/lock/no-op) -> keep 'degraded' and DO NOT burn recoveryCount quota! */
  readonly deferred?: boolean
  readonly noProgress?: boolean
  /** CF-2: Measurable new progress/health evidence (e.g. new seq/cursor/receipt id) proving recovery actually succeeded. */
  readonly progressEvidence?: string | number | null
}

export interface WatchdogProbeDefinition {
  readonly probeId: string
  readonly label?: string
  readonly check: (signal?: AbortSignal) => WatchdogProbeCheckResult | Promise<WatchdogProbeCheckResult>
  readonly recover?: (
    checkResult: WatchdogProbeCheckResult,
    signal?: AbortSignal,
  ) => WatchdogProbeRecoverResult | Promise<WatchdogProbeRecoverResult>
  readonly cooldownMs?: number
  readonly maxRecoveries?: number
  readonly checkTimeoutMs?: number
  readonly recoverTimeoutMs?: number
  readonly requiresProgressVerification?: boolean
  /** V11: Commitment/responsibility identifier for independent per-commitment recovery quotas. */
  readonly commitmentId?: string
  /** V11: Consecutive patrols with identical stateSignature and zero new evidence before flagging spinning-no-progress. */
  readonly maxUnchangedPatrols?: number
  /** V11: Independent recovery cap for this commitment (defaults to maxRecoveries). */
  readonly maxRecoveriesPerCommitment?: number
}

export interface WatchdogProbeSnapshot {
  readonly probeId: string
  readonly label: string
  readonly status: WatchdogProbeStatus
  readonly lastCheckedAt: number
  readonly detail: string
  readonly consecutiveFailures: number
  readonly recoveryCount: number
  readonly attemptCount: number
  readonly deferredCount: number
  readonly successCount: number
  readonly failureCount: number
  readonly lastRecoveryAt: number | null
  readonly stallKind: WatchdogStallKind | null
  readonly activityPhase: WatchdogActivityPhase | null
  readonly commitmentId: string | null
  readonly unchangedPatrols: number
  readonly goalAlignmentOk: boolean | null
}

export interface WatchdogCommitmentBudgetSnapshot {
  readonly used: number
  readonly limit: number
}

export interface WatchdogDiagnosticProbeItem {
  readonly probeId: string
  readonly label: string
  readonly status: WatchdogProbeStatus
  readonly stallKind: WatchdogStallKind | null
  readonly commitmentId: string | null
  readonly unchangedPatrols: number
  readonly sanitizedDetail: string
}

export interface WatchdogDiagnosticReport {
  readonly ok: boolean
  readonly question: string
  readonly summary: string
  readonly affectedProbes: readonly WatchdogDiagnosticProbeItem[]
  readonly commitmentBudgets: Readonly<Record<string, WatchdogCommitmentBudgetSnapshot>>
  readonly inProcessScopeNote: string
}

export interface WatchdogHealthSnapshot {
  readonly ok: boolean
  readonly running: boolean
  readonly patrolCount: number
  readonly lastPatrolAt: number | null
  readonly degradedCount: number
  readonly recoveredTotal: number
  readonly attemptTotal: number
  readonly deferredTotal: number
  readonly failureTotal: number
  readonly inProcessScopeNote: string
  readonly probes: readonly WatchdogProbeSnapshot[]
}

export interface RuntimeWatchdogOptions {
  readonly intervalMs?: number
  readonly checkTimeoutMs?: number
  readonly recoverTimeoutMs?: number
  readonly maxTotalRecoveries?: number
  readonly now?: () => number
  readonly onHealthChange?: (health: WatchdogHealthSnapshot) => void
}

export interface RuntimeWatchdog {
  registerProbe(def: WatchdogProbeDefinition): () => void
  patrolOnce(): Promise<WatchdogHealthSnapshot>
  start(intervalMs?: number): void
  stop(): void
  getHealth(): WatchdogHealthSnapshot
  queryDiagnosticSummary(question?: string): WatchdogDiagnosticReport
  isTimerActive(): boolean
  dispose(): void
}

interface InternalProbeEntry {
  readonly def: WatchdogProbeDefinition
  readonly label: string
  readonly cooldownMs: number
  readonly maxRecoveries: number
  readonly checkTimeoutMs: number
  readonly recoverTimeoutMs: number
  readonly requiresProgressVerification: boolean
  readonly maxUnchangedPatrols: number
  readonly maxRecoveriesPerCommitment: number
  commitmentId: string | null
  status: WatchdogProbeStatus
  lastCheckedAt: number
  detail: string
  consecutiveFailures: number
  recoveryCount: number
  attemptCount: number
  deferredCount: number
  successCount: number
  failureCount: number
  lastRecoveryAt: number | null
  stallKind: WatchdogStallKind | null
  activityPhase: WatchdogActivityPhase | null
  lastStateSignature: string | null
  unchangedPatrols: number
  goalAlignmentOk: boolean | null
}

const WATCHDOG_SECRET_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{12,}\b|\bAKIA[0-9A-Z]{16,}\b|\bgh[pousr]_[a-zA-Z0-9]{16,}\b|\bgithub_pat_[a-zA-Z0-9_]{16,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:password|passwd|api[_-]?key|secret|private[_-]?key|credential|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?\S{4,}))/gi
const WATCHDOG_USER_PATH_RE =
  /(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[^\\/"'\s\r\n]+(?:(?:\\{1,2}|\/)[^\s"'\r\n]*)?|\/(?:Users|home)\/[^/"'\s\r\n]+(?:\/[^\s"'\r\n]*)?)/gi
const WATCHDOG_PRIVATE_BODY_RE =
  /\b(message|content|body|text)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s;,|]{1,160})/gi

function sanitizeDiagnosticText(raw: string): string {
  const cleaned = String(raw || '')
    .replace(WATCHDOG_SECRET_RE, '[REDACTED_SECRET]')
    .replace(WATCHDOG_USER_PATH_RE, '[REDACTED_PATH]')
    .replace(WATCHDOG_PRIVATE_BODY_RE, '$1=[REDACTED_PRIVATE]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  return cleaned.length > 200 ? `${cleaned.slice(0, 197)}...` : cleaned
}

const DEFAULT_INTERVAL_MS = 15_000
const DEFAULT_COOLDOWN_MS = 5_000
const DEFAULT_MAX_RECOVERIES = 12
const DEFAULT_CHECK_TIMEOUT_MS = 5_000
const DEFAULT_RECOVER_TIMEOUT_MS = 10_000
const DEFAULT_MAX_TOTAL_RECOVERIES = 64
const NON_STALLED_WAITING_PHASES: ReadonlySet<WatchdogActivityPhase> = new Set([
  'waiting-external',
  'waiting-approval',
  'paused',
])

const IN_PROCESS_SCOPE_NOTE =
  'in-process-watchdog-only: whole-host freeze or crash relies on disconnect status and boot reconciliation'

async function runWithTimeout<T>(
  fn: (signal: AbortSignal) => T | Promise<T>,
  timeoutMs: number,
  parentControllers: Set<AbortController>,
  isDisposed: () => boolean,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly timedOut: boolean; readonly aborted: boolean; readonly error: string }> {
  if (isDisposed()) {
    return { ok: false, timedOut: false, aborted: true, error: 'watchdog-disposed' }
  }
  const ctrl = new AbortController()
  parentControllers.add(ctrl)
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null
  try {
    const result = await new Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly timedOut: boolean; readonly aborted: boolean; readonly error: string }>((resolve) => {
      let settled = false
      const finish = (v: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly timedOut: boolean; readonly aborted: boolean; readonly error: string }) => {
        if (settled) return
        settled = true
        if (timeoutHandle !== null) {
          clearTimeout(timeoutHandle)
          timeoutHandle = null
        }
        resolve(v)
      }
      ctrl.signal.addEventListener(
        'abort',
        () => {
          finish({ ok: false, timedOut: false, aborted: true, error: 'probe-aborted' })
        },
        { once: true },
      )
      timeoutHandle = setTimeout(() => {
        finish({ ok: false, timedOut: true, aborted: false, error: `probe-timeout(${timeoutMs}ms)` })
        try {
          ctrl.abort('timeout')
        } catch {
          /* ignore */
        }
      }, Math.max(10, timeoutMs))
      if (typeof (timeoutHandle as unknown as { unref?: () => void }).unref === 'function') {
        ;(timeoutHandle as unknown as { unref: () => void }).unref()
      }
      Promise.resolve()
        .then(() => fn(ctrl.signal))
        .then(
          (val) => finish({ ok: true, value: val }),
          (err) => finish({ ok: false, timedOut: false, aborted: false, error: err instanceof Error ? err.message : String(err) }),
        )
    })
    return result
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle)
    parentControllers.delete(ctrl)
  }
}

export function createRuntimeWatchdog(options: RuntimeWatchdogOptions = {}): RuntimeWatchdog {
  const defaultIntervalMs =
    typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs) && options.intervalMs >= 20
      ? Math.floor(options.intervalMs)
      : DEFAULT_INTERVAL_MS
  const defaultCheckTimeoutMs =
    typeof options.checkTimeoutMs === 'number' && Number.isFinite(options.checkTimeoutMs) && options.checkTimeoutMs >= 10
      ? Math.floor(options.checkTimeoutMs)
      : DEFAULT_CHECK_TIMEOUT_MS
  const defaultRecoverTimeoutMs =
    typeof options.recoverTimeoutMs === 'number' && Number.isFinite(options.recoverTimeoutMs) && options.recoverTimeoutMs >= 10
      ? Math.floor(options.recoverTimeoutMs)
      : DEFAULT_RECOVER_TIMEOUT_MS
  const maxTotalRecoveries =
    typeof options.maxTotalRecoveries === 'number' && Number.isFinite(options.maxTotalRecoveries) && options.maxTotalRecoveries >= 0
      ? Math.floor(options.maxTotalRecoveries)
      : DEFAULT_MAX_TOTAL_RECOVERIES
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const onHealthChange = typeof options.onHealthChange === 'function' ? options.onHealthChange : null

  const probes = new Map<string, InternalProbeEntry>()
  const commitmentRecoveryUsed = new Map<string, number>()
  const commitmentRecoveryLimit = new Map<string, number>()
  const commitmentInFlight = new Map<string, number>()
  const inFlightControllers = new Set<AbortController>()
  let timer: ReturnType<typeof setInterval> | null = null
  let patrolInFlight = false
  let patrolCount = 0
  let lastPatrolAt: number | null = null
  let recoveredTotal = 0
  let unscopedRecoveredTotal = 0
  let attemptTotal = 0
  let deferredTotal = 0
  let failureTotal = 0
  let disposed = false

  const buildHealth = (): WatchdogHealthSnapshot => {
    const snapshots: WatchdogProbeSnapshot[] = []
    let degradedCount = 0
    for (const p of probes.values()) {
      if (
        p.status === 'degraded' ||
        p.status === 'stalled' ||
        p.status === 'stalled-no-progress' ||
        p.status === 'goal-drifted' ||
        p.status === 'failed'
      ) {
        degradedCount += 1
      }
      snapshots.push(
        Object.freeze({
          probeId: p.def.probeId,
          label: p.label,
          status: p.status,
          lastCheckedAt: p.lastCheckedAt,
          detail: p.detail,
          consecutiveFailures: p.consecutiveFailures,
          recoveryCount: p.recoveryCount,
          attemptCount: p.attemptCount,
          deferredCount: p.deferredCount,
          successCount: p.successCount,
          failureCount: p.failureCount,
          lastRecoveryAt: p.lastRecoveryAt,
          stallKind: p.stallKind,
          activityPhase: p.activityPhase,
          commitmentId: p.commitmentId,
          unchangedPatrols: p.unchangedPatrols,
          goalAlignmentOk: p.goalAlignmentOk,
        }),
      )
    }
    return Object.freeze({
      ok: degradedCount === 0,
      running: timer !== null,
      patrolCount,
      lastPatrolAt,
      degradedCount,
      recoveredTotal,
      attemptTotal,
      deferredTotal,
      failureTotal,
      inProcessScopeNote: IN_PROCESS_SCOPE_NOTE,
      probes: Object.freeze(snapshots),
    })
  }

  const inspectOneProbe = async (entry: InternalProbeEntry, ts: number): Promise<boolean> => {
    if (disposed) return false
    const prevStatus = entry.status
    entry.lastCheckedAt = ts

    const checkRun = await runWithTimeout(
      (sig) => entry.def.check(sig),
      entry.checkTimeoutMs,
      inFlightControllers,
      () => disposed,
    )
    if (disposed || (!checkRun.ok && checkRun.aborted)) {
      return false
    }

    let checkRes: WatchdogProbeCheckResult
    if (!checkRun.ok) {
      checkRes = {
        healthy: false,
        reason: checkRun.error,
        staleMs: checkRun.timedOut ? entry.checkTimeoutMs : undefined,
        stallKind: checkRun.timedOut ? 'probe-timeout' : undefined,
      }
    } else {
      checkRes = checkRun.value
    }

    entry.activityPhase = checkRes.activityPhase ?? null
    entry.stallKind = checkRes.stallKind ?? null
    if (checkRes.commitmentId !== undefined) {
      entry.commitmentId = checkRes.commitmentId ? String(checkRes.commitmentId).trim() : null
    }
    if (entry.commitmentId && !commitmentRecoveryLimit.has(entry.commitmentId)) {
      commitmentRecoveryLimit.set(entry.commitmentId, entry.maxRecoveriesPerCommitment)
    }
    if (typeof checkRes.goalAlignmentOk === 'boolean') {
      entry.goalAlignmentOk = checkRes.goalAlignmentOk
    }

    /* CF-2: Normal waiting-external / waiting-approval / paused activities MUST NOT be misclassified as stalled! */
    if (checkRes.activityPhase && NON_STALLED_WAITING_PHASES.has(checkRes.activityPhase)) {
      entry.status = 'healthy'
      entry.consecutiveFailures = 0
      entry.unchangedPatrols = 0
      entry.stallKind = null
      entry.detail = `waiting-legitimate(${checkRes.activityPhase}): ${sanitizeDiagnosticText(String(checkRes.detail || checkRes.reason || 'ok'))}`
      return entry.status !== prevStatus
    }

    /* V11 Progress Semantics: evaluate goal drift and substantive-progress spinning independently of process liveness! */
    let progressUnhealthyReason: string | null = null
    let progressStallKind: WatchdogStallKind | null = null
    if (checkRes.goalAlignmentOk === false) {
      progressStallKind = 'goal-drifted'
      progressUnhealthyReason = sanitizeDiagnosticText(
        checkRes.goalDriftDetail || checkRes.reason || checkRes.detail || 'worker-goal-drifted',
      )
    } else if (
      checkRes.healthy &&
      typeof checkRes.stateSignature === 'string' &&
      checkRes.stateSignature.trim().length > 0 &&
      checkRes.activityPhase !== 'idle' &&
      checkRes.activityPhase !== 'terminated'
    ) {
      const sig = checkRes.stateSignature.trim()
      const newEv = typeof checkRes.newEvidenceCount === 'number' && Number.isFinite(checkRes.newEvidenceCount)
        ? checkRes.newEvidenceCount
        : 0
      if (newEv > 0 || entry.lastStateSignature !== sig) {
        entry.lastStateSignature = sig
        entry.unchangedPatrols = newEv > 0 ? 0 : 1
      } else {
        entry.unchangedPatrols += 1
      }
      if (entry.unchangedPatrols >= entry.maxUnchangedPatrols) {
        progressStallKind = 'spinning-no-progress'
        progressUnhealthyReason = `spinning-no-progress(${entry.unchangedPatrols} patrols unchanged): ${sanitizeDiagnosticText(String(checkRes.detail || 'no-new-evidence'))}`
      }
    } else if (checkRes.healthy) {
      entry.unchangedPatrols = 0
      if (typeof checkRes.stateSignature === 'string') entry.lastStateSignature = checkRes.stateSignature.trim()
    }

    if (checkRes.healthy && !progressStallKind) {
      entry.status = 'healthy'
      entry.consecutiveFailures = 0
      entry.stallKind = null
      entry.goalAlignmentOk = typeof checkRes.goalAlignmentOk === 'boolean' ? checkRes.goalAlignmentOk : null
      entry.detail = sanitizeDiagnosticText(String(checkRes.detail || 'ok'))
      return entry.status !== prevStatus
    }

    if (progressStallKind) {
      entry.stallKind = progressStallKind
      checkRes = {
        ...checkRes,
        healthy: false,
        stallKind: progressStallKind,
        reason: progressUnhealthyReason || progressStallKind,
      }
    }

    entry.consecutiveFailures += 1
    const reason = sanitizeDiagnosticText(String(checkRes.reason || checkRes.detail || 'unhealthy'))
    const isGoalDrift = entry.stallKind === 'goal-drifted'
    const isSpinNoProgress = entry.stallKind === 'spinning-no-progress'
    const isStall =
      isSpinNoProgress ||
      checkRes.stallKind === 'silent-stream' ||
      checkRes.stallKind === 'receipt-timeout' ||
      checkRes.stallKind === 'probe-timeout' ||
      Boolean(checkRes.staleMs && checkRes.staleMs > 0)
    const unhealthyStatus: WatchdogProbeStatus = isGoalDrift
      ? 'goal-drifted'
      : isSpinNoProgress
        ? 'stalled-no-progress'
        : isStall
          ? 'stalled'
          : 'degraded'

    /* CF-2: Unconfirmed (unknown) external side effects MUST NOT be blindly replayed by Watchdog recovery! */
    if (checkRes.hasUnconfirmedExternalSideEffect === true) {
      entry.deferredCount += 1
      deferredTotal += 1
      entry.status = 'degraded'
      entry.detail = `unknown-side-effect-reconcile-required(${reason}): blind replay prohibited`
      return entry.status !== prevStatus
    }

    const cid = entry.commitmentId
    const commitmentUsed = cid ? (commitmentRecoveryUsed.get(cid) ?? 0) : 0
    const commitmentReserved = cid ? (commitmentInFlight.get(cid) ?? 0) : 0
    const commitmentCap = cid ? (commitmentRecoveryLimit.get(cid) ?? entry.maxRecoveriesPerCommitment) : entry.maxRecoveries
    const withinBudget = cid
      ? commitmentUsed + commitmentReserved < commitmentCap
      : entry.recoveryCount < entry.maxRecoveries && unscopedRecoveredTotal < maxTotalRecoveries

    const canRecover =
      !disposed &&
      typeof entry.def.recover === 'function' &&
      withinBudget &&
      (entry.lastRecoveryAt === null || ts - entry.lastRecoveryAt >= entry.cooldownMs)

    if (canRecover) {
      entry.lastRecoveryAt = ts
      entry.attemptCount += 1
      attemptTotal += 1
      if (cid) commitmentInFlight.set(cid, (commitmentInFlight.get(cid) ?? 0) + 1)
      let recRun: Awaited<ReturnType<typeof runWithTimeout<WatchdogProbeRecoverResult>>>
      try {
        recRun = await runWithTimeout(
          (sig) => entry.def.recover!(checkRes, sig),
          entry.recoverTimeoutMs,
          inFlightControllers,
          () => disposed,
        )
      } finally {
        if (cid) {
          const next = Math.max(0, (commitmentInFlight.get(cid) ?? 1) - 1)
          if (next === 0) commitmentInFlight.delete(cid)
          else commitmentInFlight.set(cid, next)
        }
      }
      if (disposed || (!recRun.ok && recRun.aborted)) {
        return false
      }
      if (!recRun.ok) {
        entry.recoveryCount += 1
        if (cid) commitmentRecoveryUsed.set(cid, (commitmentRecoveryUsed.get(cid) ?? 0) + 1)
        entry.failureCount += 1
        failureTotal += 1
        entry.status = 'failed'
        entry.detail = `recovery-exception(${reason}): ${sanitizeDiagnosticText(recRun.error)}`
      } else {
        const recRes = recRun.value
        if (recRes && (recRes.deferred === true || recRes.noProgress === true)) {
          /* DS P1 #4 + CF-2: Deferred/no-progress recovery keeps honest status and NEVER burns recoveryCount quota! */
          entry.deferredCount += 1
          deferredTotal += 1
          entry.status = unhealthyStatus
          entry.detail = `deferred(${reason}): ${sanitizeDiagnosticText(String(recRes.detail || 'no-progress'))}`
        } else if (recRes && recRes.ok) {
          /* CF-2 + V11: Spinning/goal-drift ALWAYS require verified progress evidence or genuine substantive progress on re-check! */
          const mustVerifyProgress = entry.requiresProgressVerification || isSpinNoProgress || isGoalDrift
          let progressVerified = !mustVerifyProgress
          if (mustVerifyProgress) {
            const hasExplicitEvidence =
              recRes.progressEvidence !== undefined &&
              recRes.progressEvidence !== null &&
              String(recRes.progressEvidence).trim().length > 0
            if (hasExplicitEvidence) {
              progressVerified = true
            } else if (!disposed) {
              const verifyRun = await runWithTimeout(
                (sig) => entry.def.check(sig),
                entry.checkTimeoutMs,
                inFlightControllers,
                () => disposed,
              )
              if (verifyRun.ok && verifyRun.value.healthy) {
                const v = verifyRun.value
                const stillDrifted = isGoalDrift ? v.goalAlignmentOk !== true : v.goalAlignmentOk === false
                const transitionedToWaitOrIdle =
                  v.activityPhase === 'idle' ||
                  (v.activityPhase !== undefined && NON_STALLED_WAITING_PHASES.has(v.activityPhase))
                const hasSubstantiveNewProgress =
                  (typeof v.newEvidenceCount === 'number' && Number.isFinite(v.newEvidenceCount) && v.newEvidenceCount > 0) ||
                  (typeof v.stateSignature === 'string' &&
                    v.stateSignature.trim().length > 0 &&
                    v.stateSignature.trim() !== entry.lastStateSignature) ||
                  transitionedToWaitOrIdle
                const stillSpinning = isSpinNoProgress && !hasSubstantiveNewProgress
                if (!stillDrifted && !stillSpinning) {
                  progressVerified = true
                }
              }
            }
          }
          if (progressVerified) {
            entry.recoveryCount += 1
            if (cid) commitmentRecoveryUsed.set(cid, (commitmentRecoveryUsed.get(cid) ?? 0) + 1)
            else unscopedRecoveredTotal += 1
            entry.successCount += 1
            entry.unchangedPatrols = 0
            recoveredTotal += 1
            entry.status = 'recovered'
            entry.detail = `recovered(${reason}): ${sanitizeDiagnosticText(String(recRes.detail || 'ok'))}`
          } else {
            entry.deferredCount += 1
            deferredTotal += 1
            entry.status = unhealthyStatus
            entry.detail = `no-progress-evidence(${reason}): ${sanitizeDiagnosticText(String(recRes.detail || 'unverified'))}`
          }
        } else {
          entry.recoveryCount += 1
          if (cid) commitmentRecoveryUsed.set(cid, (commitmentRecoveryUsed.get(cid) ?? 0) + 1)
          entry.failureCount += 1
          failureTotal += 1
          entry.status = 'failed'
          entry.detail = `recovery-failed(${reason}): ${sanitizeDiagnosticText(String(recRes?.detail || 'unrecovered'))}`
        }
      }
    } else {
      entry.status = unhealthyStatus
      entry.detail = reason
    }

    return entry.status !== prevStatus
  }

  const patrolOnce = async (): Promise<WatchdogHealthSnapshot> => {
    if (disposed) return buildHealth()
    if (patrolInFlight) return buildHealth()
    patrolInFlight = true
    try {
      const ts = now()
      patrolCount += 1
      lastPatrolAt = ts

      /* CF-2: Run probes concurrently with isolated timeouts so one hanging probe NEVER stalls others! */
      const results = await Promise.allSettled([...probes.values()].map((entry) => inspectOneProbe(entry, ts)))
      const changed = results.some((r) => r.status === 'fulfilled' && r.value === true)

      const health = buildHealth()
      if ((changed || patrolCount === 1) && onHealthChange && !disposed) {
        try {
          onHealthChange(health)
        } catch {
          /* isolate listener error */
        }
      }
      return health
    } finally {
      patrolInFlight = false
    }
  }

  const cancelInFlight = (): void => {
    for (const ctrl of [...inFlightControllers]) {
      try {
        ctrl.abort('watchdog-stopped')
      } catch {
        /* ignore */
      }
    }
    inFlightControllers.clear()
  }

  const stop = (): void => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    cancelInFlight()
  }

  return {
    registerProbe(def: WatchdogProbeDefinition): () => void {
      if (disposed) return () => {}
      const id = String(def.probeId || '').trim()
      if (!id) throw new Error('Watchdog probeId must be non-empty')
      const maxRec =
        typeof def.maxRecoveries === 'number' && Number.isFinite(def.maxRecoveries) && def.maxRecoveries >= 0
          ? Math.floor(def.maxRecoveries)
          : DEFAULT_MAX_RECOVERIES
      const commitmentId = def.commitmentId ? String(def.commitmentId).trim() : null
      const maxRecPerCommit =
        typeof def.maxRecoveriesPerCommitment === 'number' &&
        Number.isFinite(def.maxRecoveriesPerCommitment) &&
        def.maxRecoveriesPerCommitment >= 0
          ? Math.floor(def.maxRecoveriesPerCommitment)
          : maxRec
      if (commitmentId) {
        const existingCap = commitmentRecoveryLimit.get(commitmentId)
        commitmentRecoveryLimit.set(
          commitmentId,
          existingCap !== undefined ? Math.min(existingCap, maxRecPerCommit) : maxRecPerCommit,
        )
      }
      const entry: InternalProbeEntry = {
        def: { ...def, probeId: id },
        label: String(def.label || id).trim() || id,
        cooldownMs:
          typeof def.cooldownMs === 'number' && Number.isFinite(def.cooldownMs) && def.cooldownMs >= 0
            ? Math.floor(def.cooldownMs)
            : DEFAULT_COOLDOWN_MS,
        maxRecoveries: maxRec,
        checkTimeoutMs:
          typeof def.checkTimeoutMs === 'number' && Number.isFinite(def.checkTimeoutMs) && def.checkTimeoutMs >= 10
            ? Math.floor(def.checkTimeoutMs)
            : defaultCheckTimeoutMs,
        recoverTimeoutMs:
          typeof def.recoverTimeoutMs === 'number' && Number.isFinite(def.recoverTimeoutMs) && def.recoverTimeoutMs >= 10
            ? Math.floor(def.recoverTimeoutMs)
            : defaultRecoverTimeoutMs,
        requiresProgressVerification: Boolean(def.requiresProgressVerification),
        maxUnchangedPatrols:
          typeof def.maxUnchangedPatrols === 'number' && Number.isFinite(def.maxUnchangedPatrols) && def.maxUnchangedPatrols >= 2
            ? Math.floor(def.maxUnchangedPatrols)
            : 3,
        maxRecoveriesPerCommitment: maxRecPerCommit,
        commitmentId,
        status: 'healthy',
        lastCheckedAt: 0,
        detail: 'registered',
        consecutiveFailures: 0,
        recoveryCount: 0,
        attemptCount: 0,
        deferredCount: 0,
        successCount: 0,
        failureCount: 0,
        lastRecoveryAt: null,
        stallKind: null,
        activityPhase: null,
        lastStateSignature: null,
        unchangedPatrols: 0,
        goalAlignmentOk: null,
      }
      probes.set(id, entry)
      return () => {
        if (probes.get(id) === entry) {
          probes.delete(id)
        }
      }
    },

    patrolOnce,

    start(intervalMs?: number): void {
      if (disposed) return
      stop()
      const ms =
        typeof intervalMs === 'number' && Number.isFinite(intervalMs) && intervalMs >= 20
          ? Math.floor(intervalMs)
          : defaultIntervalMs
      timer = setInterval(() => {
        void patrolOnce()
      }, ms)
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        ;(timer as unknown as { unref: () => void }).unref()
      }
    },

    stop,

    getHealth: buildHealth,

    queryDiagnosticSummary(question = 'watchdog health summary'): WatchdogDiagnosticReport {
      const sanitizedQuestion = sanitizeDiagnosticText(question || 'watchdog health summary')
      if (disposed) {
        return Object.freeze({
          ok: false,
          question: sanitizedQuestion,
          summary: 'watchdog-disposed: diagnostic state unavailable',
          affectedProbes: Object.freeze([]),
          commitmentBudgets: Object.freeze({}),
          inProcessScopeNote: IN_PROCESS_SCOPE_NOTE,
        })
      }
      const affectedProbes: WatchdogDiagnosticProbeItem[] = []
      for (const p of probes.values()) {
        if (
          p.status === 'degraded' ||
          p.status === 'stalled' ||
          p.status === 'stalled-no-progress' ||
          p.status === 'goal-drifted' ||
          p.status === 'failed'
        ) {
          affectedProbes.push(
            Object.freeze({
              probeId: sanitizeDiagnosticText(p.def.probeId),
              label: sanitizeDiagnosticText(p.label),
              status: p.status,
              stallKind: p.stallKind,
              commitmentId: p.commitmentId ? sanitizeDiagnosticText(p.commitmentId) : null,
              unchangedPatrols: p.unchangedPatrols,
              sanitizedDetail: sanitizeDiagnosticText(p.detail),
            }),
          )
        }
      }
      const budgets: Record<string, WatchdogCommitmentBudgetSnapshot> = {}
      const allCids = new Set<string>([...commitmentRecoveryLimit.keys(), ...commitmentRecoveryUsed.keys()])
      for (const cid of allCids) {
        budgets[sanitizeDiagnosticText(cid)] = Object.freeze({
          used: commitmentRecoveryUsed.get(cid) ?? 0,
          limit: commitmentRecoveryLimit.get(cid) ?? DEFAULT_MAX_RECOVERIES,
        })
      }
      const qLower = sanitizedQuestion.toLowerCase()
      const ordered = [...affectedProbes].sort((a, b) => {
        const aMatch =
          qLower.includes(a.probeId.toLowerCase()) ||
          (a.commitmentId !== null && qLower.includes(a.commitmentId.toLowerCase()))
        const bMatch =
          qLower.includes(b.probeId.toLowerCase()) ||
          (b.commitmentId !== null && qLower.includes(b.commitmentId.toLowerCase()))
        if (aMatch !== bMatch) return aMatch ? -1 : 1
        return 0
      })
      const summary =
        ordered.length === 0
          ? `All ${probes.size} probe(s) healthy; recoveredTotal=${recoveredTotal}, deferredTotal=${deferredTotal}.`
          : `${ordered.length} abnormal probe(s): ` +
            ordered
              .map(
                (a) =>
                  `${a.probeId} [${a.status}${a.stallKind ? `/${a.stallKind}` : ''}${a.commitmentId ? ` commitment=${a.commitmentId}` : ''}]: ${a.sanitizedDetail}`,
              )
              .join(' | ')
      return Object.freeze({
        ok: true,
        question: sanitizedQuestion,
        summary,
        affectedProbes: Object.freeze(ordered),
        commitmentBudgets: Object.freeze(budgets),
        inProcessScopeNote: IN_PROCESS_SCOPE_NOTE,
      })
    },

    isTimerActive(): boolean {
      return timer !== null
    },

    dispose(): void {
      disposed = true
      stop()
      probes.clear()
      commitmentRecoveryUsed.clear()
      commitmentRecoveryLimit.clear()
      commitmentInFlight.clear()
    },
  }
}
