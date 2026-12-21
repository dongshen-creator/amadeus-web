/* Milestone 1.4: Write-ahead Durable Execution Store aligned with dsh-superagent philosophy
 * (000-philosophy.md, 001-domain.md, 003-execution.md).
 *
 * Guarantees:
 * - Zero new external npm dependencies: atomic tmp+rename JSON persistence using Node fs.
 * - Write-ahead durable work tickets independent of volatile in-memory maps or DSH session lifecycles.
 * - Structured stage transitions (never guessed from free-text regex); blocked/failed holds NEVER lock tools.
 * - Oldest-first boot reconciliation: completed offline sessions -> ready + Outbox; interrupted working ->
 *   host-restarted + explicit side-effect-safe recoveryNote; blocked/failed/waiting/ready preserved untouched.
 * - Persists ALL active watches (including pure watches without standing intentions) and duplex stream policy.
 * - FIFO Stored Outbox with exponential backoff (2s -> 60s capped) and idempotent delivered mark.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type DurableWorkStage =
  | 'queued'
  | 'working'
  | 'waiting'
  | 'ready'
  | 'blocked'
  | 'failed'
  | 'completed'
  | 'cancelled'
  | 'reconciled-stale'

export type DurableAssignmentStatus = 'pending' | 'running' | 'ended' | 'host-restarted'

export type DurableReportingPreference = 'default' | 'every-step' | 'final-only'

export interface DurableUnreadInput {
  readonly id: string
  readonly text: string
  readonly fromHuman: boolean
  readonly at: number
}

export interface DurableWorkRecord {
  readonly workId: string
  readonly title: string
  readonly attemptCount: number
  readonly promptPreview: string
  readonly sessionId: string | null
  readonly workspaceId: string | null
  readonly cwd: string | null
  readonly stage: DurableWorkStage
  readonly assignmentStatus: DurableAssignmentStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastReport: string | null
  readonly lastError: string | null
  readonly recoveryCount: number
  readonly recoveryNote: string | null
  readonly humanHoldReason: string | null
  readonly toolsLocked: false
  readonly reportingPreference: DurableReportingPreference
  readonly unreadInputs: readonly DurableUnreadInput[]
}

export interface DurableWorkInput {
  readonly workId: string
  readonly title?: string
  readonly attemptCount?: number
  readonly promptPreview?: string
  readonly sessionId?: string | null
  readonly workspaceId?: string | null
  readonly cwd?: string | null
  readonly stage?: DurableWorkStage
  readonly assignmentStatus?: DurableAssignmentStatus
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly lastReport?: string | null
  readonly lastError?: string | null
  readonly recoveryCount?: number
  readonly recoveryNote?: string | null
  readonly humanHoldReason?: string | null
  readonly reportingPreference?: DurableReportingPreference
  readonly unreadInputs?: readonly DurableUnreadInput[]
}

export type StoredOutboxKind = 'worker-ready' | 'worker-blocked' | 'worker-failed' | 'human-decision' | 'notice'

export type StoredOutboxStatus = 'pending' | 'delivered' | 'dropped' | 'dead-letter' | 'unknown'

export interface StoredOutboxItem {
  readonly outboxId: string
  readonly idempotencyKey: string
  readonly workId: string | null
  readonly sessionId: string | null
  readonly kind: StoredOutboxKind
  readonly title: string
  readonly summary: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly status: StoredOutboxStatus
  readonly attempts: number
  readonly nextRetryAt: number
  readonly lastError: string | null
  readonly createdAt: number
  readonly deliveredAt: number | null
}

export interface StoredOutboxInput {
  readonly idempotencyKey: string
  readonly workId?: string | null
  readonly sessionId?: string | null
  readonly kind: StoredOutboxKind
  readonly title: string
  readonly summary: string
  readonly payload?: Record<string, unknown>
  readonly createdAt?: number
}

export interface DurableWatchRecord {
  readonly watchId: string
  readonly stream: string
  readonly condition: string
  readonly qualityHint?: string
  readonly createdAt: number
}

export type DurableContinuousTopologyStatus = 'waiting-external' | 'paused' | 'stopped'

export interface DurableContinuousTopologyRecord {
  readonly topologyId: string
  readonly label: string
  readonly proposal: Readonly<Record<string, unknown>>
  readonly sourceIds: readonly string[]
  readonly lastCursor: string | null
  readonly status: DurableContinuousTopologyStatus
  readonly lineageId: string
  readonly runsCount: number
  readonly migrationStatus?: 'native' | 'migrated' | 'paused-legacy'
  readonly pauseReason?: string | null
  readonly updatedAt: number
}

export interface DurableContinuousTopologyInput {
  readonly topologyId: string
  readonly label?: string
  readonly proposal?: Record<string, unknown>
  readonly sourceIds?: readonly string[]
  readonly lastCursor?: string | null
  readonly status?: DurableContinuousTopologyStatus
  readonly lineageId?: string
  readonly runsCount?: number
  readonly migrationStatus?: 'native' | 'migrated' | 'paused-legacy'
  readonly pauseReason?: string | null
  readonly updatedAt?: number
}

export type DurableGoalStatus =
  | 'active'
  | 'waiting-external'
  | 'waiting-approval'
  | 'paused'
  | 'blocked'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type DurableGoalStageStatus =
  | 'pending'
  | 'running'
  | 'waiting-external'
  | 'waiting-approval'
  | 'completed'
  | 'failed'
  | 'host-restarted'

export interface DurableGoalStageRecord {
  readonly stageId: string
  readonly title: string
  readonly status: DurableGoalStageStatus
  readonly idempotencyKey: string
  readonly sessionId: string | null
  readonly sideEffectCommitted: boolean
  readonly resultSummary: string | null
  readonly updatedAt: number
}

export interface DurableGoalStageInput {
  readonly stageId: string
  readonly title?: string
  readonly status?: DurableGoalStageStatus
  readonly idempotencyKey?: string
  readonly sessionId?: string | null
  readonly sideEffectCommitted?: boolean
  readonly resultSummary?: string | null
  readonly updatedAt?: number
}

export interface DurableGoalRecord {
  readonly goalId: string
  readonly title: string
  readonly objective: string
  readonly status: DurableGoalStatus
  readonly dshGoalId: string | null
  readonly stages: readonly DurableGoalStageRecord[]
  readonly committedIdempotencyKeys: readonly string[]
  readonly recoveryNote: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface DurableGoalInput {
  readonly goalId: string
  readonly title?: string
  readonly objective?: string
  readonly status?: DurableGoalStatus
  readonly dshGoalId?: string | null
  readonly stages?: readonly DurableGoalStageInput[]
  readonly committedIdempotencyKeys?: readonly string[]
  readonly recoveryNote?: string | null
  readonly createdAt?: number
  readonly updatedAt?: number
}

export interface RecordGoalStageOutcomeInput {
  readonly goalId: string
  readonly stageId: string
  readonly status: DurableGoalStageStatus
  readonly idempotencyKey?: string
  readonly sideEffectCommitted?: boolean
  readonly resultSummary?: string | null
  readonly nowMs?: number
}

export interface RecordGoalStageOutcomeResult {
  readonly ok: boolean
  readonly alreadyCommitted: boolean
  readonly goal: DurableGoalRecord | null
  readonly error?: string
}

export interface DurableGoalBootReconcileOptions {
  readonly probeSession?: (sessionId: string) => Promise<DurableBootProbeResult | null | undefined>
  readonly syncDshGoal?: (goal: DurableGoalRecord) => Promise<void> | void
  readonly nowMs?: number
}

export interface DurableGoalBootReconcileResult {
  readonly reconciledGoalIds: readonly string[]
  readonly preservedWaitingGoalIds: readonly string[]
  readonly interruptedStageIds: readonly string[]
}

export interface DurableBootProbeResult {
  readonly ok: boolean
  readonly sessionId?: string
  readonly running?: boolean
  readonly latestAssistantText?: string
  readonly recentMessages?: readonly { readonly role?: string; readonly text?: string }[]
}

export interface DurableBootReconcileOptions {
  readonly probeSession?: (sessionId: string) => Promise<DurableBootProbeResult | null | undefined>
  readonly attachRealtimeWatch?: (sessionId: string) => unknown
  readonly onRecoveredWork?: (work: DurableWorkRecord) => Promise<void> | void
  readonly archivedSessionIds?: readonly string[]
  readonly activeSessionIds?: readonly string[]
  readonly activeCommitmentIds?: readonly string[]
  readonly isSessionArchived?: (sessionId: string) => boolean
  readonly staleHostRestartedMs?: number
  readonly staleOpenWorkMs?: number
  readonly nowMs?: number
}

export interface DurableBootReconcileResult {
  readonly reconciledCount: number
  readonly orderProcessed: readonly string[]
  readonly completedOnBoot: readonly string[]
  readonly recoveredRunning: readonly string[]
  readonly preservedOnHold: readonly string[]
  readonly reattachedWatchIds: readonly string[]
  readonly archivedCleaned: readonly string[]
  readonly staleCleaned: readonly string[]
}

export interface DurableOutboxDrainResult {
  readonly attempted: number
  readonly delivered: number
  readonly failed: number
  readonly deferred: number
  readonly deadLettered?: number
  readonly unknown?: number
}

export interface UnknownOutboxReconcileResolution {
  readonly resolution: 'already-delivered' | 'not-delivered' | 'still-unknown' | 'cancelled'
  readonly note?: string
}

export interface UnknownOutboxBootReconcileResult {
  readonly checked: number
  readonly alreadyDelivered: readonly string[]
  readonly requeuedPending: readonly string[]
  readonly keptUnknown: readonly string[]
  readonly droppedCancelled: readonly string[]
}

export interface DurableWorkspaceSummary {
  readonly totalWorks: number
  readonly openCount: number
  readonly workingCount: number
  readonly waitingCount: number
  readonly readyCount: number
  readonly blockedCount: number
  readonly failedCount: number
  readonly reconciledStaleCount?: number
  readonly pendingOutboxCount: number
  readonly persistedWatchCount: number
  readonly duplexStreamMode: 'normal' | 'simultaneous-overlap'
  readonly openWorks: readonly {
    readonly workId: string
    readonly title: string
    readonly sessionId: string | null
    readonly stage: DurableWorkStage
    readonly assignmentStatus: DurableAssignmentStatus
    readonly humanHoldReason: string | null
    readonly recoveryCount: number
    readonly toolsLocked: false
  }[]
}

export interface DurableExecutionSnapshot {
  readonly schemaVersion: 1
  readonly works: readonly DurableWorkRecord[]
  readonly outbox: readonly StoredOutboxItem[]
  readonly activeWatches: readonly DurableWatchRecord[]
  readonly continuousTopologies?: readonly DurableContinuousTopologyRecord[]
  readonly goals?: readonly DurableGoalRecord[]
  readonly duplexStreamMode: 'normal' | 'simultaneous-overlap'
  readonly routerSessionId?: string | null
  readonly updatedAt: number
}

export interface DurableExecutionStoreOptions {
  readonly filePath?: string
  readonly maxWorks?: number
  readonly maxOutbox?: number
  readonly maxWatches?: number
  readonly backoffBaseMs?: number
  readonly backoffMaxMs?: number
  readonly maxOutboxAttempts?: number
  readonly now?: () => number
}

export type DurableOutboxDeliverOutcome =
  | void
  | {
      readonly status: 'delivered' | 'deferred' | 'failed' | 'unknown'
      readonly reason?: string
      readonly retryAfterMs?: number
    }

export interface DurablePersistenceHealth {
  readonly ok: boolean
  readonly corruptLocked: boolean
  readonly corruptBackupPath: string | null
  readonly recoveredFromBak: boolean
  readonly recoveredFromBakAt: number | null
  readonly lastPersistError: string | null
}

export interface DurableExecutionStore {
  readonly filePath: string | null
  getPersistenceHealth(): DurablePersistenceHealth
  acknowledgeCorruptBackupAndUnlock(): boolean
  upsertWork(input: DurableWorkInput): DurableWorkRecord
  getWork(workId: string): DurableWorkRecord | null
  findWorkBySessionId(sessionId: string): DurableWorkRecord | null
  listWorks(opts?: { readonly includeEnded?: boolean }): readonly DurableWorkRecord[]
  transitionWorkStage(
    workId: string,
    stage: DurableWorkStage,
    patch?: {
      readonly assignmentStatus?: DurableAssignmentStatus
      readonly lastReport?: string | null
      readonly lastError?: string | null
      readonly humanHoldReason?: string | null
      readonly recoveryNote?: string | null
      readonly nowMs?: number
    },
  ): DurableWorkRecord | null
  deliverHumanMessage(workId: string, text: string, nowMs?: number): DurableWorkRecord | null
  retryWork(workId: string, nowMs?: number): DurableWorkRecord | null
  enqueueOutbox(input: StoredOutboxInput): StoredOutboxItem
  listOutbox(opts?: { readonly status?: StoredOutboxStatus | 'all' }): readonly StoredOutboxItem[]
  drainOutbox(
    deliverFn: (item: StoredOutboxItem) => Promise<DurableOutboxDeliverOutcome> | DurableOutboxDeliverOutcome,
    nowMs?: number,
  ): Promise<DurableOutboxDrainResult>
  reconcileUnknownOutboxOnBoot(
    reconcileFn: (item: StoredOutboxItem) => Promise<UnknownOutboxReconcileResolution> | UnknownOutboxReconcileResolution,
    nowMs?: number,
  ): Promise<UnknownOutboxBootReconcileResult>
  getNextOutboxDueAt(): number | null
  onOutboxEnqueued(listener: (item: StoredOutboxItem) => void): () => void
  pruneStaleOutboxOnBoot(opts?: { readonly maxAgeMs?: number; readonly maxAttempts?: number; readonly nowMs?: number }): number
  upsertWatch(input: {
    readonly watchId: string
    readonly stream?: string
    readonly condition: string
    readonly qualityHint?: string
    readonly createdAt?: number
  }): DurableWatchRecord | null
  removeWatch(watchId: string): boolean
  clearWatches(): number
  listWatches(): readonly DurableWatchRecord[]
  upsertContinuousTopology(input: DurableContinuousTopologyInput): DurableContinuousTopologyRecord | null
  advanceContinuousTopologyCursor(topologyId: string, cursor: string, nowMs?: number): DurableContinuousTopologyRecord | null
  markContinuousTopologyStopped(topologyId: string, nowMs?: number): boolean
  listContinuousTopologies(): readonly DurableContinuousTopologyRecord[]
  upsertDurableGoal(input: DurableGoalInput): DurableGoalRecord
  getDurableGoal(goalId: string): DurableGoalRecord | null
  listDurableGoals(opts?: { readonly includeEnded?: boolean }): readonly DurableGoalRecord[]
  recordGoalStageOutcome(input: RecordGoalStageOutcomeInput): RecordGoalStageOutcomeResult
  transitionGoalStatus(
    goalId: string,
    status: DurableGoalStatus,
    patch?: { readonly recoveryNote?: string | null; readonly nowMs?: number },
  ): DurableGoalRecord | null
  reconcileGoalsOnBoot(opts?: DurableGoalBootReconcileOptions): Promise<DurableGoalBootReconcileResult>
  setDuplexStreamMode(mode: 'normal' | 'simultaneous-overlap'): 'normal' | 'simultaneous-overlap'
  getDuplexStreamMode(): 'normal' | 'simultaneous-overlap'
  setRouterSessionId(sessionId: string | null): string | null
  getRouterSessionId(): string | null
  reconcileOnBoot(opts?: DurableBootReconcileOptions): Promise<DurableBootReconcileResult>
  formatWorkspaceSummary(): DurableWorkspaceSummary
  snapshot(): DurableExecutionSnapshot
}

export const SIDE_EFFECT_SAFE_RECOVERY_NOTE =
  '宿主重启中断了上一次执行；继续前请先只读核查工作区文件、git 状态与外部系统现场，严禁盲目重放已执行过的外部副作用。'

const VALID_STAGES = new Set<DurableWorkStage>([
  'queued',
  'working',
  'waiting',
  'ready',
  'blocked',
  'failed',
  'completed',
  'cancelled',
  'reconciled-stale',
])

const isTerminalOrArchivedStage = (stage: DurableWorkStage): boolean =>
  stage === 'completed' || stage === 'cancelled' || stage === 'reconciled-stale'

const VALID_ASSIGNMENTS = new Set<DurableAssignmentStatus>(['pending', 'running', 'ended', 'host-restarted'])

const VALID_REPORTING = new Set<DurableReportingPreference>(['default', 'every-step', 'final-only'])

const VALID_OUTBOX_KINDS = new Set<StoredOutboxKind>([
  'worker-ready',
  'worker-blocked',
  'worker-failed',
  'human-decision',
  'notice',
])

const NESTED_CONTINUATION_RE = /^(?:纠偏续接[:：]\s*)+/u

function sanitizeDurableWorkTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const stripped = raw.trim().replace(NESTED_CONTINUATION_RE, '').trim()
  return (stripped || raw.trim() || fallback).slice(0, 120)
}

function normalizeStage(raw: unknown, fallback: DurableWorkStage = 'queued'): DurableWorkStage {
  return typeof raw === 'string' && VALID_STAGES.has(raw as DurableWorkStage)
    ? (raw as DurableWorkStage)
    : fallback
}

function normalizeAssignment(raw: unknown, fallback: DurableAssignmentStatus = 'pending'): DurableAssignmentStatus {
  return typeof raw === 'string' && VALID_ASSIGNMENTS.has(raw as DurableAssignmentStatus)
    ? (raw as DurableAssignmentStatus)
    : fallback
}

function normalizeReporting(raw: unknown, fallback: DurableReportingPreference = 'default'): DurableReportingPreference {
  return typeof raw === 'string' && VALID_REPORTING.has(raw as DurableReportingPreference)
    ? (raw as DurableReportingPreference)
    : fallback
}

function freezeWork(rec: DurableWorkRecord): DurableWorkRecord {
  return Object.freeze({
    ...rec,
    toolsLocked: false as const,
    unreadInputs: Object.freeze(rec.unreadInputs.map((i) => Object.freeze({ ...i }))),
  })
}

function freezeOutbox(rec: StoredOutboxItem): StoredOutboxItem {
  return Object.freeze({
    ...rec,
    payload: Object.freeze({ ...rec.payload }),
  })
}

function freezeWatch(rec: DurableWatchRecord): DurableWatchRecord {
  return Object.freeze({ ...rec })
}

export function createDurableExecutionStore(options: DurableExecutionStoreOptions = {}): DurableExecutionStore {
  const filePath = typeof options.filePath === 'string' && options.filePath.trim().length > 0 ? options.filePath.trim() : null
  const maxWorks = Math.max(8, Math.min(256, options.maxWorks ?? 96))
  const maxOutbox = Math.max(16, Math.min(512, options.maxOutbox ?? 160))
  const maxWatches = Math.max(4, Math.min(64, options.maxWatches ?? 32))
  const backoffBaseMs = Math.max(1, options.backoffBaseMs ?? 2_000)
  const backoffMaxMs = Math.max(backoffBaseMs, options.backoffMaxMs ?? 60_000)
  const maxOutboxAttempts = Math.max(1, Math.min(20, options.maxOutboxAttempts ?? 3))
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const works = new Map<string, DurableWorkRecord>()
  const outbox: StoredOutboxItem[] = []
  const watches = new Map<string, DurableWatchRecord>()
  const continuousTopologies = new Map<string, DurableContinuousTopologyRecord>()
  const goals = new Map<string, DurableGoalRecord>()
  let duplexStreamMode: 'normal' | 'simultaneous-overlap' = 'normal'
  let routerSessionId: string | null = null
  let updatedAt = now()
  let writeSeq = 0
  let outboxSeq = 0
  let corruptWriteLocked = false
  let corruptBackupPath: string | null = null
  let recoveredFromBak = false
  let recoveredFromBakAt: number | null = null
  let lastPersistError: string | null = null
  let corruptWarnedWrite = false

  const persist = (): void => {
    updatedAt = now()
    if (!filePath) return
    if (corruptWriteLocked) {
      if (!corruptWarnedWrite) {
        corruptWarnedWrite = true
        console.error(
          `[Amadeus][durable-store] Refusing to overwrite corrupt snapshot "${filePath}" (backup preserved at "${corruptBackupPath}")`,
        )
      }
      return
    }
    try {
      const dir = dirname(filePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const payload: DurableExecutionSnapshot = {
        schemaVersion: 1,
        works: [...works.values()],
        outbox: [...outbox],
        activeWatches: [...watches.values()],
        continuousTopologies: [...continuousTopologies.values()],
        goals: [...goals.values()],
        duplexStreamMode,
        routerSessionId,
        updatedAt,
      }
      const serialized = JSON.stringify(payload, null, 2)
      writeSeq += 1
      const tmpPath = `${filePath}.tmp-${process.pid}-${writeSeq}`
      const bakPath = `${filePath}.bak`
      writeFileSync(tmpPath, serialized, 'utf8')
      /* DS P2 #7: Keep a .bak copy of the previous known-good snapshot before replacing on Windows! */
      if (existsSync(filePath)) {
        try {
          copyFileSync(filePath, bakPath)
        } catch {
          /* best-effort backup before atomic replace */
        }
      }
      let replaced = false
      let lastRenameErr: unknown = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          renameSync(tmpPath, filePath)
          replaced = true
          break
        } catch (err) {
          lastRenameErr = err
          /* On Windows EPERM/EEXIST when target exists, safely move existing target to .bak first then rename tmp -> target. */
          if (attempt === 1 && existsSync(filePath)) {
            try {
              if (existsSync(bakPath)) unlinkSync(bakPath)
              renameSync(filePath, bakPath)
              renameSync(tmpPath, filePath)
              replaced = true
              break
            } catch (swapErr) {
              lastRenameErr = swapErr
            }
          }
        }
      }
      if (!replaced) {
        /* NEVER blindly overwrite the sole file without a preserved .bak; record explicit persistence error. */
        lastPersistError = lastRenameErr instanceof Error ? lastRenameErr.message : String(lastRenameErr || 'atomic-rename-failed')
        console.error(`[Amadeus][durable-store] Atomic persist failed for "${filePath}": ${lastPersistError}`)
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath)
        } catch {
          /* ignore */
        }
        return
      }
      lastPersistError = null
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : String(err)
      console.error(`[Amadeus][durable-store] Persist error for "${filePath}": ${lastPersistError}`)
    }
  }

  const pruneWorks = (): void => {
    if (works.size <= maxWorks) return
    const ordered = [...works.values()].sort((a, b) => a.updatedAt - b.updatedAt)
    for (const rec of ordered) {
      if (works.size <= maxWorks) break
      if (isTerminalOrArchivedStage(rec.stage)) {
        works.delete(rec.workId)
      }
    }
    while (works.size > maxWorks) {
      const oldest = [...works.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0]
      if (!oldest) break
      works.delete(oldest.workId)
    }
  }

  const pruneOutbox = (): void => {
    if (outbox.length <= maxOutbox) return
    let idx = outbox.findIndex((x) => x.status === 'delivered' || x.status === 'dropped')
    while (outbox.length > maxOutbox && idx >= 0) {
      outbox.splice(idx, 1)
      idx = outbox.findIndex((x) => x.status === 'delivered' || x.status === 'dropped')
    }
    while (outbox.length > maxOutbox) outbox.shift()
  }

  const hydrateFromParsedSnapshot = (parsed: Partial<DurableExecutionSnapshot>): void => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('corrupt-durable-snapshot: top-level value is not an object')
    }
    if (Array.isArray(parsed.works)) {
      for (const raw of parsed.works) {
        if (!raw || typeof raw.workId !== 'string' || !raw.workId.trim()) continue
        const created = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now()
        const updated = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : created
        const unread = Array.isArray(raw.unreadInputs)
          ? (raw.unreadInputs as readonly Partial<DurableUnreadInput>[])
              .filter((u: Partial<DurableUnreadInput>) => Boolean(u && typeof u.text === 'string' && u.text.trim().length > 0))
              .slice(-24)
              .map((u: Partial<DurableUnreadInput>, idx: number) => ({
                id: typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `in-${created}-${idx}`,
                text: String(u.text).slice(0, 600),
                fromHuman: Boolean(u.fromHuman),
                at: typeof u.at === 'number' && Number.isFinite(u.at) ? u.at : updated,
              }))
          : []
        works.set(
          raw.workId.trim(),
          freezeWork({
            workId: raw.workId.trim(),
            title: sanitizeDurableWorkTitle(raw.title, raw.workId.trim()),
            attemptCount:
              typeof raw.attemptCount === 'number' && Number.isFinite(raw.attemptCount) && raw.attemptCount >= 0
                ? Math.floor(raw.attemptCount)
                : 0,
            promptPreview: typeof raw.promptPreview === 'string' ? raw.promptPreview.slice(0, 240) : '',
            sessionId: typeof raw.sessionId === 'string' && raw.sessionId.trim() ? raw.sessionId.trim() : null,
            workspaceId: typeof raw.workspaceId === 'string' && raw.workspaceId.trim() ? raw.workspaceId.trim() : null,
            cwd: typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd.trim() : null,
            stage: normalizeStage(raw.stage, 'queued'),
            assignmentStatus: normalizeAssignment(raw.assignmentStatus, 'pending'),
            createdAt: created,
            updatedAt: updated,
            lastReport: typeof raw.lastReport === 'string' && raw.lastReport.trim() ? raw.lastReport.slice(0, 600) : null,
            lastError: typeof raw.lastError === 'string' && raw.lastError.trim() ? raw.lastError.slice(0, 400) : null,
            recoveryCount:
              typeof raw.recoveryCount === 'number' && Number.isFinite(raw.recoveryCount) && raw.recoveryCount >= 0
                ? Math.floor(raw.recoveryCount)
                : 0,
            recoveryNote: typeof raw.recoveryNote === 'string' && raw.recoveryNote.trim() ? raw.recoveryNote.slice(0, 400) : null,
            humanHoldReason:
              typeof raw.humanHoldReason === 'string' && raw.humanHoldReason.trim() ? raw.humanHoldReason.slice(0, 320) : null,
            toolsLocked: false,
            reportingPreference: normalizeReporting(raw.reportingPreference, 'default'),
            unreadInputs: unread,
          }),
        )
      }
    }
    if (Array.isArray(parsed.outbox)) {
      for (const raw of parsed.outbox) {
        if (!raw || typeof raw.idempotencyKey !== 'string' || !raw.idempotencyKey.trim()) continue
        const created = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now()
        const kind = VALID_OUTBOX_KINDS.has(raw.kind as StoredOutboxKind) ? (raw.kind as StoredOutboxKind) : 'notice'
        const status =
          raw.status === 'delivered' ||
          raw.status === 'dropped' ||
          raw.status === 'dead-letter' ||
          raw.status === 'unknown' ||
          raw.status === 'pending'
            ? raw.status
            : 'pending'
        outbox.push(
          freezeOutbox({
            outboxId: typeof raw.outboxId === 'string' && raw.outboxId.trim() ? raw.outboxId.trim() : `ob-${created}-${++outboxSeq}`,
            idempotencyKey: raw.idempotencyKey.trim(),
            workId: typeof raw.workId === 'string' && raw.workId.trim() ? raw.workId.trim() : null,
            sessionId: typeof raw.sessionId === 'string' && raw.sessionId.trim() ? raw.sessionId.trim() : null,
            kind,
            title: typeof raw.title === 'string' ? raw.title.slice(0, 120) : '',
            summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 600) : '',
            payload: raw.payload && typeof raw.payload === 'object' ? { ...raw.payload } : {},
            status,
            attempts: typeof raw.attempts === 'number' && Number.isFinite(raw.attempts) ? Math.max(0, Math.floor(raw.attempts)) : 0,
            nextRetryAt:
              typeof raw.nextRetryAt === 'number' && Number.isFinite(raw.nextRetryAt) ? raw.nextRetryAt : created,
            lastError: typeof raw.lastError === 'string' && raw.lastError.trim() ? raw.lastError.slice(0, 320) : null,
            createdAt: created,
            deliveredAt: typeof raw.deliveredAt === 'number' && Number.isFinite(raw.deliveredAt) ? raw.deliveredAt : null,
          }),
        )
      }
    }
    if (Array.isArray(parsed.activeWatches)) {
      for (const raw of parsed.activeWatches) {
        if (!raw || typeof raw.watchId !== 'string' || !raw.watchId.trim() || typeof raw.condition !== 'string' || !raw.condition.trim()) {
          continue
        }
        watches.set(
          raw.watchId.trim(),
          freezeWatch({
            watchId: raw.watchId.trim(),
            stream: typeof raw.stream === 'string' && raw.stream.trim() ? raw.stream.trim() : 'all',
            condition: raw.condition.trim().slice(0, 320),
            ...(typeof raw.qualityHint === 'string' && raw.qualityHint.trim() ? { qualityHint: raw.qualityHint.trim() } : {}),
            createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now(),
          }),
        )
      }
    }
    if (Array.isArray(parsed.continuousTopologies)) {
      for (const raw of parsed.continuousTopologies) {
        if (!raw || typeof raw.topologyId !== 'string' || !raw.topologyId.trim()) continue
        const tid = raw.topologyId.trim()
        const status: DurableContinuousTopologyStatus =
          raw.status === 'paused' || raw.status === 'stopped' ? raw.status : 'waiting-external'
        continuousTopologies.set(
          tid,
          Object.freeze({
            topologyId: tid,
            label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : tid,
            proposal: raw.proposal && typeof raw.proposal === 'object' ? Object.freeze({ ...raw.proposal }) : Object.freeze({}),
            sourceIds: Object.freeze(
              Array.isArray(raw.sourceIds) ? raw.sourceIds.map((s: unknown) => String(s || '').trim()).filter(Boolean) : [],
            ),
            lastCursor: typeof raw.lastCursor === 'string' && raw.lastCursor.trim() ? raw.lastCursor.trim() : null,
            status,
            lineageId: typeof raw.lineageId === 'string' && raw.lineageId.trim() ? raw.lineageId.trim() : `lin-${tid}`,
            runsCount: typeof raw.runsCount === 'number' && Number.isFinite(raw.runsCount) ? Math.max(0, Math.floor(raw.runsCount)) : 0,
            ...(raw.migrationStatus === 'native' || raw.migrationStatus === 'migrated' || raw.migrationStatus === 'paused-legacy'
              ? { migrationStatus: raw.migrationStatus }
              : {}),
            ...(typeof raw.pauseReason === 'string' && raw.pauseReason.trim() ? { pauseReason: raw.pauseReason.slice(0, 320) } : {}),
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now(),
          }),
        )
      }
    }
    if (Array.isArray(parsed.goals)) {
      for (const raw of parsed.goals) {
        if (!raw || typeof raw.goalId !== 'string' || !raw.goalId.trim()) continue
        const gid = raw.goalId.trim()
        const created = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now()
        const updated = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : created
        const rawStages = Array.isArray(raw.stages) ? raw.stages : []
        const normalizedStages: DurableGoalStageRecord[] = rawStages
          .filter((s: Partial<DurableGoalStageRecord>) => Boolean(s && typeof s.stageId === 'string' && s.stageId.trim()))
          .map((s: Partial<DurableGoalStageRecord>) =>
            Object.freeze({
              stageId: String(s.stageId).trim(),
              title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 120) : String(s.stageId).trim(),
              status:
                s.status === 'pending' ||
                s.status === 'running' ||
                s.status === 'waiting-external' ||
                s.status === 'waiting-approval' ||
                s.status === 'completed' ||
                s.status === 'failed' ||
                s.status === 'host-restarted'
                  ? s.status
                  : 'pending',
              idempotencyKey:
                typeof s.idempotencyKey === 'string' && s.idempotencyKey.trim()
                  ? s.idempotencyKey.trim()
                  : `${gid}:${String(s.stageId).trim()}`,
              sessionId: typeof s.sessionId === 'string' && s.sessionId.trim() ? s.sessionId.trim() : null,
              sideEffectCommitted: Boolean(s.sideEffectCommitted),
              resultSummary: typeof s.resultSummary === 'string' && s.resultSummary.trim() ? s.resultSummary.slice(0, 600) : null,
              updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : updated,
            }),
          )
        const committed: string[] = Array.isArray(raw.committedIdempotencyKeys)
          ? [...new Set((raw.committedIdempotencyKeys as readonly unknown[]).map((k: unknown) => String(k || '').trim()).filter(Boolean))]
          : []
        for (const st of normalizedStages) {
          if (st.sideEffectCommitted && !committed.includes(st.idempotencyKey)) committed.push(st.idempotencyKey)
        }
        const status: DurableGoalStatus =
          raw.status === 'active' ||
          raw.status === 'waiting-external' ||
          raw.status === 'waiting-approval' ||
          raw.status === 'paused' ||
          raw.status === 'blocked' ||
          raw.status === 'completed' ||
          raw.status === 'cancelled' ||
          raw.status === 'failed'
            ? raw.status
            : 'active'
        goals.set(
          gid,
          Object.freeze({
            goalId: gid,
            title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : gid,
            objective: typeof raw.objective === 'string' ? raw.objective.slice(0, 600) : '',
            status,
            dshGoalId: typeof raw.dshGoalId === 'string' && raw.dshGoalId.trim() ? raw.dshGoalId.trim() : null,
            stages: Object.freeze(normalizedStages),
            committedIdempotencyKeys: Object.freeze(committed),
            recoveryNote: typeof raw.recoveryNote === 'string' && raw.recoveryNote.trim() ? raw.recoveryNote.slice(0, 400) : null,
            createdAt: created,
            updatedAt: updated,
          }),
        )
      }
    }
    if (parsed.duplexStreamMode === 'simultaneous-overlap' || parsed.duplexStreamMode === 'normal') {
      duplexStreamMode = parsed.duplexStreamMode
    }
    if (typeof parsed.routerSessionId === 'string' && parsed.routerSessionId.trim()) {
      routerSessionId = parsed.routerSessionId.trim()
    }
    if (typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)) {
      updatedAt = parsed.updatedAt
    }
  }

  const tryHydrateFromBak = (): boolean => {
    if (!filePath) return false
    const bakPath = `${filePath}.bak`
    if (!existsSync(bakPath)) return false
    try {
      const bakParsed = JSON.parse(readFileSync(bakPath, 'utf8')) as Partial<DurableExecutionSnapshot>
      works.clear()
      outbox.length = 0
      watches.clear()
      continuousTopologies.clear()
      goals.clear()
      hydrateFromParsedSnapshot(bakParsed)
      return true
    } catch {
      return false
    }
  }

  /* Synchronous cold-start load with power-outage self-healing:
   * - Missing primary + valid .bak -> auto-recovers from .bak and re-persists primary.
   * - Corrupt primary -> ALWAYS preserves original bytes to <file>.corrupt.<ts>; if a healthy .bak exists,
   *   automatically recovers from .bak and resumes persistence; only locks overwrite when NO healthy .bak exists. */
  if (filePath && existsSync(filePath)) {
    try {
      const rawContent = readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(rawContent) as Partial<DurableExecutionSnapshot>
      hydrateFromParsedSnapshot(parsed)
    } catch (loadErr) {
      const errMsg = loadErr instanceof Error ? loadErr.message : String(loadErr)
      const backup = `${filePath}.corrupt.${now()}`
      try {
        copyFileSync(filePath, backup)
        corruptBackupPath = backup
      } catch {
        corruptBackupPath = filePath
      }
      if (tryHydrateFromBak()) {
        recoveredFromBak = true
        recoveredFromBakAt = now()
        corruptWriteLocked = false
        lastPersistError = null
        console.error(
          `[Amadeus][durable-store] CORRUPT JSON DETECTED in "${filePath}" (${errMsg}). Corrupt copy preserved at "${corruptBackupPath}"; auto-recovered ${works.size} work(s) & ${outbox.length} outbox item(s) from healthy ".bak" and restored primary snapshot.`,
        )
        persist()
      } else {
        corruptWriteLocked = true
        lastPersistError = `corrupt-json-load:${errMsg}`
        console.error(
          `[Amadeus][durable-store] CORRUPT JSON DETECTED in "${filePath}" (${errMsg}) with no healthy ".bak". Backup saved to "${corruptBackupPath}"; overwrite locked until explicit recovery.`,
        )
      }
    }
  } else if (filePath && !existsSync(filePath) && tryHydrateFromBak()) {
    recoveredFromBak = true
    recoveredFromBakAt = now()
    corruptWriteLocked = false
    lastPersistError = null
    console.warn(
      `[Amadeus][durable-store] Primary snapshot "${filePath}" missing on boot; auto-recovered ${works.size} work(s) from healthy ".bak".`,
    )
    persist()
  }

  const upsertWork = (input: DurableWorkInput): DurableWorkRecord => {
    const id = String(input.workId || '').trim()
    if (!id) throw new Error('DurableWorkRecord requires non-empty workId')
    const prev = works.get(id)
    const ts = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : now()
    const createdAt =
      typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
        ? input.createdAt
        : (prev?.createdAt ?? ts)
    const stage = normalizeStage(input.stage, prev?.stage ?? 'queued')
    const assignmentStatus = normalizeAssignment(
      input.assignmentStatus,
      prev?.assignmentStatus ?? (stage === 'working' ? 'running' : isTerminalOrArchivedStage(stage) ? 'ended' : 'pending'),
    )
    const rec = freezeWork({
      workId: id,
      title:
        typeof input.title === 'string' && input.title.trim()
          ? sanitizeDurableWorkTitle(input.title, prev?.title ?? id)
          : (prev?.title ?? id),
      attemptCount:
        typeof input.attemptCount === 'number' && Number.isFinite(input.attemptCount) && input.attemptCount >= 0
          ? Math.floor(input.attemptCount)
          : (prev?.attemptCount ?? 0),
      promptPreview:
        typeof input.promptPreview === 'string'
          ? input.promptPreview.slice(0, 240)
          : (prev?.promptPreview ?? ''),
      sessionId: input.sessionId !== undefined ? (input.sessionId ? String(input.sessionId).trim() : null) : (prev?.sessionId ?? null),
      workspaceId:
        input.workspaceId !== undefined ? (input.workspaceId ? String(input.workspaceId).trim() : null) : (prev?.workspaceId ?? null),
      cwd: input.cwd !== undefined ? (input.cwd ? String(input.cwd).trim() : null) : (prev?.cwd ?? null),
      stage,
      assignmentStatus,
      createdAt,
      updatedAt: ts,
      lastReport: input.lastReport !== undefined ? (input.lastReport ? String(input.lastReport).slice(0, 600) : null) : (prev?.lastReport ?? null),
      lastError: input.lastError !== undefined ? (input.lastError ? String(input.lastError).slice(0, 400) : null) : (prev?.lastError ?? null),
      recoveryCount:
        typeof input.recoveryCount === 'number' && Number.isFinite(input.recoveryCount)
          ? Math.max(0, Math.floor(input.recoveryCount))
          : (prev?.recoveryCount ?? 0),
      recoveryNote:
        input.recoveryNote !== undefined
          ? (input.recoveryNote ? String(input.recoveryNote).slice(0, 400) : null)
          : (prev?.recoveryNote ?? null),
      humanHoldReason:
        input.humanHoldReason !== undefined
          ? (input.humanHoldReason ? String(input.humanHoldReason).slice(0, 320) : null)
          : (prev?.humanHoldReason ?? null),
      toolsLocked: false,
      reportingPreference: normalizeReporting(input.reportingPreference, prev?.reportingPreference ?? 'default'),
      unreadInputs: input.unreadInputs ? [...input.unreadInputs].slice(-24) : (prev?.unreadInputs ?? []),
    })
    works.set(id, rec)
    pruneWorks()
    persist()
    return rec
  }

  const outboxEnqueueListeners = new Set<(item: StoredOutboxItem) => void>()

  const enqueueOutbox = (input: StoredOutboxInput): StoredOutboxItem => {
    const key = String(input.idempotencyKey || '').trim()
    if (!key) throw new Error('StoredOutboxItem requires non-empty idempotencyKey')
    const existing = outbox.find((x) => x.idempotencyKey === key)
    if (existing) return existing
    const ts = typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now()
    const rec = freezeOutbox({
      outboxId: `ob-${ts}-${++outboxSeq}`,
      idempotencyKey: key,
      workId: input.workId ? String(input.workId).trim() : null,
      sessionId: input.sessionId ? String(input.sessionId).trim() : null,
      kind: VALID_OUTBOX_KINDS.has(input.kind) ? input.kind : 'notice',
      title: String(input.title || '').slice(0, 120),
      summary: String(input.summary || '').slice(0, 600),
      payload: input.payload && typeof input.payload === 'object' ? { ...input.payload } : {},
      status: 'pending',
      attempts: 0,
      nextRetryAt: ts,
      lastError: null,
      createdAt: ts,
      deliveredAt: null,
    })
    outbox.push(rec)
    pruneOutbox()
    persist()
    for (const fn of outboxEnqueueListeners) {
      try {
        fn(rec)
      } catch {
        /* isolate listener error */
      }
    }
    return rec
  }

  return {
    filePath,
    getPersistenceHealth(): DurablePersistenceHealth {
      return Object.freeze({
        ok: !corruptWriteLocked && lastPersistError === null,
        corruptLocked: corruptWriteLocked,
        corruptBackupPath,
        recoveredFromBak,
        recoveredFromBakAt,
        lastPersistError,
      })
    },
    acknowledgeCorruptBackupAndUnlock(): boolean {
      if (!corruptWriteLocked) return false
      corruptWriteLocked = false
      corruptWarnedWrite = false
      lastPersistError = null
      persist()
      return true
    },
    upsertWork,

    getWork(workId: string): DurableWorkRecord | null {
      return works.get(String(workId || '').trim()) ?? null
    },

    findWorkBySessionId(sessionId: string): DurableWorkRecord | null {
      const sid = String(sessionId || '').trim()
      if (!sid) return null
      for (const rec of works.values()) {
        if (rec.sessionId === sid) return rec
      }
      return null
    },

    listWorks(opts?: { readonly includeEnded?: boolean }): readonly DurableWorkRecord[] {
      const includeEnded = opts?.includeEnded !== false
      return Object.freeze(
        [...works.values()]
          .filter((w) => includeEnded || !isTerminalOrArchivedStage(w.stage))
          .sort((a, b) => a.createdAt - b.createdAt),
      )
    },

    transitionWorkStage(workId, stage, patch = {}): DurableWorkRecord | null {
      const prev = works.get(String(workId || '').trim())
      if (!prev) return null
      const ts = typeof patch.nowMs === 'number' && Number.isFinite(patch.nowMs) ? patch.nowMs : now()
      const nextStage = normalizeStage(stage, prev.stage)
      const nextAssignment =
        patch.assignmentStatus ??
        (nextStage === 'working'
          ? 'running'
          : isTerminalOrArchivedStage(nextStage) || nextStage === 'ready' || nextStage === 'blocked' || nextStage === 'failed'
            ? 'ended'
            : prev.assignmentStatus)
      const nextHold =
        patch.humanHoldReason !== undefined
          ? patch.humanHoldReason
          : nextStage === 'blocked' || nextStage === 'failed'
            ? (prev.humanHoldReason ?? patch.lastError ?? (nextStage === 'blocked' ? '等待人工决策' : '执行失败等待人工处理'))
            : nextStage === 'working' || nextStage === 'completed' || nextStage === 'cancelled'
              ? null
              : prev.humanHoldReason
      return upsertWork({
        ...prev,
        stage: nextStage,
        assignmentStatus: nextAssignment,
        lastReport: patch.lastReport !== undefined ? patch.lastReport : prev.lastReport,
        lastError: patch.lastError !== undefined ? patch.lastError : prev.lastError,
        humanHoldReason: nextHold,
        recoveryNote: patch.recoveryNote !== undefined ? patch.recoveryNote : prev.recoveryNote,
        updatedAt: ts,
      })
    },

    deliverHumanMessage(workId: string, text: string, nowMs?: number): DurableWorkRecord | null {
      const prev = works.get(String(workId || '').trim())
      const clean = String(text || '').trim()
      if (!prev || !clean) return null
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const nextInputs: DurableUnreadInput[] = [
        ...prev.unreadInputs,
        {
          id: `hm-${ts}-${prev.unreadInputs.length + 1}`,
          text: clean.slice(0, 600),
          fromHuman: true,
          at: ts,
        },
      ].slice(-24)
      const shouldResume =
        prev.stage === 'blocked' || prev.stage === 'failed' || prev.stage === 'waiting' || prev.stage === 'ready'
      return upsertWork({
        ...prev,
        stage: shouldResume ? (prev.sessionId ? 'working' : 'queued') : prev.stage,
        assignmentStatus: shouldResume ? 'running' : prev.assignmentStatus,
        humanHoldReason: null,
        unreadInputs: nextInputs,
        updatedAt: ts,
      })
    },

    retryWork(workId: string, nowMs?: number): DurableWorkRecord | null {
      const prev = works.get(String(workId || '').trim())
      if (!prev) return null
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      return upsertWork({
        ...prev,
        stage: prev.sessionId ? 'working' : 'queued',
        assignmentStatus: 'running',
        humanHoldReason: null,
        lastError: null,
        attemptCount: prev.attemptCount + 1,
        recoveryCount: prev.recoveryCount + 1,
        recoveryNote: SIDE_EFFECT_SAFE_RECOVERY_NOTE,
        updatedAt: ts,
      })
    },

    enqueueOutbox,

    listOutbox(opts?: { readonly status?: StoredOutboxStatus | 'all' }): readonly StoredOutboxItem[] {
      const filter = opts?.status ?? 'all'
      return Object.freeze(
        outbox
          .filter((x) => filter === 'all' || x.status === filter)
          .sort((a, b) => a.createdAt - b.createdAt),
      )
    },

    getNextOutboxDueAt(): number | null {
      let minDue: number | null = null
      for (const item of outbox) {
        if (item.status !== 'pending') continue
        if (minDue === null || item.nextRetryAt < minDue) minDue = item.nextRetryAt
      }
      return minDue
    },

    onOutboxEnqueued(listener: (item: StoredOutboxItem) => void): () => void {
      outboxEnqueueListeners.add(listener)
      return () => {
        outboxEnqueueListeners.delete(listener)
      }
    },

    async reconcileUnknownOutboxOnBoot(reconcileFn, nowMs?: number): Promise<UnknownOutboxBootReconcileResult> {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const alreadyDelivered: string[] = []
      const requeuedPending: string[] = []
      const keptUnknown: string[] = []
      const droppedCancelled: string[] = []
      let checked = 0
      /* Capture immutable outboxIds up front and re-resolve live index by outboxId after each await (prevents async index-shift corruption!). */
      const unknownIds = outbox.filter((x) => x.status === 'unknown').map((x) => x.outboxId)
      for (const id of unknownIds) {
        const curIdx = outbox.findIndex((x) => x.outboxId === id)
        if (curIdx < 0) continue
        const cur = outbox[curIdx]
        if (!cur || cur.status !== 'unknown') continue
        checked += 1
        try {
          const res = await reconcileFn(cur)
          const liveIdx = outbox.findIndex((x) => x.outboxId === id)
          if (liveIdx < 0) continue
          const live = outbox[liveIdx]
          if (!live || live.status !== 'unknown') continue
          if (res?.resolution === 'already-delivered') {
            outbox[liveIdx] = freezeOutbox({ ...live, status: 'delivered', deliveredAt: ts, lastError: null })
            alreadyDelivered.push(live.outboxId)
          } else if (res?.resolution === 'not-delivered') {
            outbox[liveIdx] = freezeOutbox({
              ...live,
              status: 'pending',
              nextRetryAt: ts,
              lastError: res.note ? `reconciled-not-delivered:${res.note.slice(0, 140)}` : 'reconciled-not-delivered',
            })
            requeuedPending.push(live.outboxId)
          } else if (res?.resolution === 'cancelled') {
            outbox[liveIdx] = freezeOutbox({
              ...live,
              status: 'dropped',
              lastError: res.note ? `reconciled-cancelled:${res.note.slice(0, 140)}` : 'reconciled-cancelled',
            })
            droppedCancelled.push(live.outboxId)
          } else {
            outbox[liveIdx] = freezeOutbox({
              ...live,
              status: 'unknown',
              lastError: res?.note ? `reconciled-still-unknown:${res.note.slice(0, 140)}` : live.lastError,
            })
            keptUnknown.push(live.outboxId)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180)
          const liveIdx = outbox.findIndex((x) => x.outboxId === id)
          if (liveIdx >= 0 && outbox[liveIdx]?.status === 'unknown') {
            outbox[liveIdx] = freezeOutbox({ ...outbox[liveIdx]!, status: 'unknown', lastError: `reconcile-error:${msg}` })
          }
          keptUnknown.push(id)
        }
      }
      if (checked > 0) persist()
      return Object.freeze({
        checked,
        alreadyDelivered: Object.freeze(alreadyDelivered),
        requeuedPending: Object.freeze(requeuedPending),
        keptUnknown: Object.freeze(keptUnknown),
        droppedCancelled: Object.freeze(droppedCancelled),
      })
    },

    pruneStaleOutboxOnBoot(opts?: { readonly maxAgeMs?: number; readonly maxAttempts?: number; readonly nowMs?: number }): number {
      const ts = typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const maxAgeMs = Math.max(60_000, Number(opts?.maxAgeMs) || 6 * 3_600_000)
      const capAttempts = Math.max(1, Number(opts?.maxAttempts) || maxOutboxAttempts)
      let pruned = 0
      const tsIsRealEpoch = ts >= 1_000_000_000_000
      for (let i = 0; i < outbox.length; i += 1) {
        const cur = outbox[i]
        if (!cur || cur.status !== 'pending') continue
        const itemIsRealEpoch = cur.createdAt >= 1_000_000_000_000
        const sameClockDomain = tsIsRealEpoch === itemIsRealEpoch
        const expired = sameClockDomain && ts - cur.createdAt > maxAgeMs
        const exceeded = cur.attempts >= capAttempts
        if (expired || exceeded) {
          outbox[i] = freezeOutbox({
            ...cur,
            status: 'dead-letter',
            lastError: cur.lastError || (expired ? 'boot-pruned:expired-backlog' : `boot-pruned:attempts>=${capAttempts}`),
          })
          pruned += 1
        }
      }
      if (pruned > 0) persist()
      return pruned
    },

    async drainOutbox(deliverFn, nowMs?: number): Promise<DurableOutboxDrainResult> {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      let attempted = 0
      let delivered = 0
      let failed = 0
      let deferred = 0
      let deadLettered = 0
      let unknown = 0
      const blockedWorkKeys = new Set<string>()
      const PERMANENT_OUTBOX_ERR_RE = /invalid[-_\s]?target|session[-_\s]?not[-_\s]?found|permanently[-_\s]?failed|disposed|unsupported/i

      /* Strict FIFO order by createdAt ascending; per-work ordering preserved on backoff/failure.
       * Global notices (workId=null) use their own outboxId as orderKey so 1 failing notice NEVER stalls unrelated notices!
       * Circuit-breaker: items failing >= maxOutboxAttempts (default 3) or hitting permanent invalid-target move to dead-letter;
       * committed-but-unconfirmed side effects move to 'unknown' (requiring boot reconciliation before any retry). */
      const pendingIds = outbox
        .filter((item) => item.status === 'pending')
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((item) => item.outboxId)

      for (const outboxId of pendingIds) {
        const curIdx = outbox.findIndex((x) => x.outboxId === outboxId)
        if (curIdx < 0) continue
        const current = outbox[curIdx]
        if (!current || current.status !== 'pending') continue
        const orderKey = current.workId || current.outboxId
        if (blockedWorkKeys.has(orderKey)) {
          deferred += 1
          continue
        }
        if (current.nextRetryAt > ts) {
          blockedWorkKeys.add(orderKey)
          deferred += 1
          continue
        }
        attempted += 1
        try {
          const outcome = await deliverFn(current)
          /* Re-resolve live index by outboxId after await in case concurrent enqueueOutbox pruned array! */
          const liveIdx = outbox.findIndex((x) => x.outboxId === outboxId)
          if (liveIdx < 0) continue
          const liveItem = outbox[liveIdx]
          if (!liveItem || liveItem.status !== 'pending') continue
          if (outcome && typeof outcome === 'object' && outcome.status === 'deferred') {
            /* DS P1 #1: User-busy or non-visible defer MUST NEVER be marked delivered and MUST NOT burn attempts! */
            const retryDelay =
              typeof outcome.retryAfterMs === 'number' && Number.isFinite(outcome.retryAfterMs) && outcome.retryAfterMs > 0
                ? Math.min(backoffMaxMs, Math.floor(outcome.retryAfterMs))
                : backoffBaseMs
            outbox[liveIdx] = freezeOutbox({
              ...liveItem,
              status: 'pending',
              nextRetryAt: ts + retryDelay,
              lastError: outcome.reason ? `deferred:${String(outcome.reason).slice(0, 180)}` : 'deferred',
            })
            blockedWorkKeys.add(orderKey)
            deferred += 1
            persist()
            continue
          }
          if (outcome && typeof outcome === 'object' && outcome.status === 'unknown') {
            /* G3 (IR-3): Side-effect outcome unknown -> quarantine as 'unknown', NEVER blind-replay until reconciled! */
            outbox[liveIdx] = freezeOutbox({
              ...liveItem,
              status: 'unknown',
              attempts: liveItem.attempts + 1,
              lastError: outcome.reason ? `unknown:${String(outcome.reason).slice(0, 180)}` : 'unknown-side-effect-outcome',
            })
            unknown += 1
            persist()
            continue
          }
          if (outcome && typeof outcome === 'object' && outcome.status === 'failed') {
            throw new Error(outcome.reason || 'outbox-delivery-failed')
          }
          outbox[liveIdx] = freezeOutbox({
            ...liveItem,
            status: 'delivered',
            lastError: null,
            deliveredAt: ts,
          })
          delivered += 1
          persist()
        } catch (err) {
          const errMsg = err instanceof Error ? err.message.slice(0, 320) : String(err).slice(0, 320)
          const liveIdx = outbox.findIndex((x) => x.outboxId === outboxId)
          if (liveIdx >= 0 && outbox[liveIdx]?.status === 'pending') {
            const liveItem = outbox[liveIdx]!
            const nextAttempts = liveItem.attempts + 1
            const shouldDeadLetter = nextAttempts >= maxOutboxAttempts || PERMANENT_OUTBOX_ERR_RE.test(errMsg)
            if (shouldDeadLetter) {
              outbox[liveIdx] = freezeOutbox({
                ...liveItem,
                status: 'dead-letter',
                attempts: nextAttempts,
                lastError: errMsg,
              })
              deadLettered += 1
            } else {
              const delayMs = Math.min(backoffMaxMs, backoffBaseMs * 2 ** Math.max(0, nextAttempts - 1))
              outbox[liveIdx] = freezeOutbox({
                ...liveItem,
                attempts: nextAttempts,
                nextRetryAt: ts + delayMs,
                lastError: errMsg,
              })
              blockedWorkKeys.add(orderKey)
            }
          }
          failed += 1
          persist()
        }
      }

      return Object.freeze({ attempted, delivered, failed, deferred, deadLettered, unknown })
    },

    upsertWatch(input): DurableWatchRecord | null {
      const wid = String(input.watchId || '').trim()
      const cond = String(input.condition || '').trim()
      if (!wid || !cond) return null
      const prev = watches.get(wid)
      const rec = freezeWatch({
        watchId: wid,
        stream: typeof input.stream === 'string' && input.stream.trim() ? input.stream.trim() : (prev?.stream ?? 'all'),
        condition: cond.slice(0, 320),
        ...(typeof input.qualityHint === 'string' && input.qualityHint.trim()
          ? { qualityHint: input.qualityHint.trim() }
          : prev?.qualityHint
            ? { qualityHint: prev.qualityHint }
            : {}),
        createdAt:
          typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
            ? input.createdAt
            : (prev?.createdAt ?? now()),
      })
      watches.set(wid, rec)
      while (watches.size > maxWatches) {
        const firstKey = watches.keys().next().value
        if (!firstKey) break
        watches.delete(firstKey)
      }
      persist()
      return rec
    },

    removeWatch(watchId: string): boolean {
      const wid = String(watchId || '').trim()
      if (!wid) return false
      const deleted = watches.delete(wid)
      if (deleted) persist()
      return deleted
    },

    clearWatches(): number {
      const count = watches.size
      if (count > 0) {
        watches.clear()
        persist()
      }
      return count
    },

    listWatches(): readonly DurableWatchRecord[] {
      return Object.freeze([...watches.values()].sort((a, b) => a.createdAt - b.createdAt))
    },

    setDuplexStreamMode(mode: 'normal' | 'simultaneous-overlap'): 'normal' | 'simultaneous-overlap' {
      const next = mode === 'simultaneous-overlap' ? 'simultaneous-overlap' : 'normal'
      if (duplexStreamMode !== next) {
        duplexStreamMode = next
        persist()
      }
      return duplexStreamMode
    },

    getDuplexStreamMode(): 'normal' | 'simultaneous-overlap' {
      return duplexStreamMode
    },

    setRouterSessionId(sessionId: string | null): string | null {
      const next = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null
      if (routerSessionId !== next) {
        routerSessionId = next
        persist()
      }
      return routerSessionId
    },

    getRouterSessionId(): string | null {
      return routerSessionId
    },

    async reconcileOnBoot(opts: DurableBootReconcileOptions = {}): Promise<DurableBootReconcileResult> {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      /* Oldest first per dsh-superagent 003-execution.md restart discipline. */
      const openOrdered = [...works.values()]
        .filter((w) => !isTerminalOrArchivedStage(w.stage))
        .sort((a, b) => a.createdAt - b.createdAt)

      const orderProcessed: string[] = []
      const completedOnBoot: string[] = []
      const recoveredRunning: string[] = []
      const preservedOnHold: string[] = []
      const reattachedWatchIds: string[] = []
      const archivedCleaned: string[] = []
      const staleCleaned: string[] = []

      const archivedSet = new Set(
        (opts.archivedSessionIds ?? []).map((x) => String(x || '').trim()).filter(Boolean),
      )
      const hasKnownActiveSessions = Array.isArray(opts.activeSessionIds)
      const activeSessionSet = new Set(
        (opts.activeSessionIds ?? []).map((x) => String(x || '').trim()).filter(Boolean),
      )
      const activeCommitmentSet = new Set(
        (opts.activeCommitmentIds ?? []).map((x) => String(x || '').trim()).filter(Boolean),
      )
      const staleOpenWorkMs =
        typeof opts.staleOpenWorkMs === 'number' && Number.isFinite(opts.staleOpenWorkMs) && opts.staleOpenWorkMs > 0
          ? opts.staleOpenWorkMs
          : 24 * 3_600_000
      const isArchivedSid = (sid: string | null): boolean => {
        if (!sid) return false
        if (archivedSet.has(sid)) return true
        if (typeof opts.isSessionArchived === 'function') {
          try {
            return Boolean(opts.isSessionArchived(sid))
          } catch {
            return false
          }
        }
        return false
      }
      const isForegroundRouterTurn = (workId: string): boolean =>
        workId.startsWith('router-turn-') || workId.startsWith('router-fail-')
      const staleHostRestartedMs =
        typeof opts.staleHostRestartedMs === 'number' && Number.isFinite(opts.staleHostRestartedMs) && opts.staleHostRestartedMs > 0
          ? opts.staleHostRestartedMs
          : 2 * 3_600_000

      const dropPendingOutboxForWork = (workId: string): void => {
        let changed = false
        for (let i = 0; i < outbox.length; i += 1) {
          const item = outbox[i]!
          if (item.workId === workId && item.status === 'pending') {
            outbox[i] = Object.freeze({ ...item, status: 'dropped', lastError: 'work-auto-cleaned-on-boot' })
            changed = true
          }
        }
        if (changed) persist()
      }

      for (const work of openOrdered) {
        orderProcessed.push(work.workId)

        /* Auto-clean zombie openWorks whose underlying DSH session is already archived. */
        if (work.sessionId && isArchivedSid(work.sessionId)) {
          upsertWork({
            ...work,
            stage: 'cancelled',
            assignmentStatus: 'ended',
            humanHoldReason: null,
            lastReport: work.lastReport || '关联会话已归档，启动对账自动结案清理',
            updatedAt: ts,
          })
          dropPendingOutboxForWork(work.workId)
          archivedCleaned.push(work.workId)
          continue
        }

        /* Auto-clean one-shot foreground chat turn failures (router-turn-* / router-fail-*): never pulse as background work. */
        if (isForegroundRouterTurn(work.workId)) {
          upsertWork({
            ...work,
            stage: 'cancelled',
            assignmentStatus: 'ended',
            humanHoldReason: null,
            lastReport: work.lastReport || '前台单轮对话失败记录启动自动清理',
            updatedAt: ts,
          })
          dropPendingOutboxForWork(work.workId)
          staleCleaned.push(work.workId)
          continue
        }

        /* Move already-stale (> staleHostRestartedMs) host-restarted items into quiet paused hold on boot. */
        if (work.assignmentStatus === 'host-restarted' && ts - work.updatedAt > staleHostRestartedMs) {
          upsertWork({
            ...work,
            stage: 'waiting',
            assignmentStatus: 'ended',
            humanHoldReason: 'paused:host-restarted-stale',
            updatedAt: ts,
          })
          staleCleaned.push(work.workId)
          continue
        }

        if (work.stage === 'blocked' || work.stage === 'failed' || work.stage === 'waiting' || work.stage === 'ready') {
          /* W-4.2: Honestly reconcile historical stale / vanished-session openWorks that hold NO active GW commitment
           * out of hot openWorks into audit-preserved stage 'reconciled-stale' (NEVER silently delete records!). */
          const hasActiveCommitment =
            activeCommitmentSet.has(work.workId) ||
            activeCommitmentSet.has(`cmt:${work.workId}`) ||
            (work.sessionId !== null && activeCommitmentSet.has(work.sessionId))
          const sessionMissing = Boolean(hasKnownActiveSessions && work.sessionId && !activeSessionSet.has(work.sessionId))
          const ageMs = Math.max(0, ts - (work.updatedAt || work.createdAt || ts))
          const expiredWithoutCommitment = !hasActiveCommitment && (sessionMissing || ageMs > staleOpenWorkMs)
          if (expiredWithoutCommitment) {
            upsertWork({
              ...work,
              stage: 'reconciled-stale',
              assignmentStatus: 'ended',
              humanHoldReason: sessionMissing ? 'reconciled-stale:session-missing' : 'reconciled-stale:age-expired',
              lastReport:
                work.lastReport ||
                (sessionMissing
                  ? '启动对账：关联会话已不存在且无活跃承诺，归档移出活跃队列（保留审计记录）'
                  : '启动对账：历史陈旧记录超期且无活跃承诺，归档移出活跃队列（保留审计记录）'),
              updatedAt: ts,
            })
            dropPendingOutboxForWork(work.workId)
            staleCleaned.push(work.workId)
            continue
          }
          /* NEVER wipe and NEVER blindly auto-restart live blocked/failed/waiting/ready holds; tools remain unlocked. */
          preservedOnHold.push(work.workId)
          if ((work.stage === 'waiting' || work.stage === 'ready') && work.sessionId && typeof opts.attachRealtimeWatch === 'function') {
            try {
              opts.attachRealtimeWatch(work.sessionId)
              reattachedWatchIds.push(work.sessionId)
            } catch {
              /* isolate attach error */
            }
          }
          continue
        }

        /* Active pre-restart work (working / queued): probe underlying DSH session first. */
        let probe: DurableBootProbeResult | null | undefined = null
        if (work.sessionId && typeof opts.probeSession === 'function') {
          try {
            probe = await opts.probeSession(work.sessionId)
          } catch {
            probe = null
          }
        }

        const completedOutput =
          probe && probe.ok && probe.running === false && typeof probe.latestAssistantText === 'string'
            ? probe.latestAssistantText.trim()
            : ''

        if (completedOutput.length > 0) {
          const updated = upsertWork({
            ...work,
            stage: 'ready',
            assignmentStatus: 'ended',
            lastReport: completedOutput.slice(0, 600),
            updatedAt: ts,
          })
          enqueueOutbox({
            idempotencyKey: `reconcile-ready:${updated.workId}:${updated.sessionId || 'none'}`,
            workId: updated.workId,
            sessionId: updated.sessionId,
            kind: 'worker-ready',
            title: updated.title,
            summary: completedOutput.slice(0, 400),
            payload: { reconciledOnBoot: true, stage: 'ready' },
            createdAt: ts,
          })
          completedOnBoot.push(updated.workId)
          continue
        }

        /* Interrupted mid-run by host restart: mark host-restarted with side-effect-safe recoveryNote and re-attach watch. */
        const recovered = upsertWork({
          ...work,
          stage: 'working',
          assignmentStatus: 'host-restarted',
          recoveryCount: work.recoveryCount + 1,
          recoveryNote: SIDE_EFFECT_SAFE_RECOVERY_NOTE,
          updatedAt: ts,
        })
        if (recovered.sessionId && typeof opts.attachRealtimeWatch === 'function') {
          try {
            opts.attachRealtimeWatch(recovered.sessionId)
            reattachedWatchIds.push(recovered.sessionId)
          } catch {
            /* isolate attach error */
          }
        }
        if (typeof opts.onRecoveredWork === 'function') {
          try {
            await opts.onRecoveredWork(recovered)
          } catch {
            /* isolate callback */
          }
        }
        recoveredRunning.push(recovered.workId)
      }

      return Object.freeze({
        reconciledCount: orderProcessed.length,
        orderProcessed: Object.freeze(orderProcessed),
        completedOnBoot: Object.freeze(completedOnBoot),
        recoveredRunning: Object.freeze(recoveredRunning),
        preservedOnHold: Object.freeze(preservedOnHold),
        reattachedWatchIds: Object.freeze(reattachedWatchIds),
        archivedCleaned: Object.freeze(archivedCleaned),
        staleCleaned: Object.freeze(staleCleaned),
      })
    },

    formatWorkspaceSummary(): DurableWorkspaceSummary {
      const all = [...works.values()]
      const open = all.filter((w) => !isTerminalOrArchivedStage(w.stage)).sort((a, b) => a.createdAt - b.createdAt)
      return Object.freeze({
        totalWorks: all.length,
        openCount: open.length,
        workingCount: open.filter((w) => w.stage === 'working' || w.stage === 'queued').length,
        waitingCount: open.filter((w) => w.stage === 'waiting').length,
        readyCount: open.filter((w) => w.stage === 'ready').length,
        blockedCount: open.filter((w) => w.stage === 'blocked').length,
        failedCount: open.filter((w) => w.stage === 'failed').length,
        reconciledStaleCount: all.filter((w) => w.stage === 'reconciled-stale').length,
        pendingOutboxCount: outbox.filter((x) => x.status === 'pending').length,
        persistedWatchCount: watches.size,
        duplexStreamMode,
        openWorks: Object.freeze(
          open.slice(0, 12).map((w) =>
            Object.freeze({
              workId: w.workId,
              title: w.title,
              sessionId: w.sessionId,
              stage: w.stage,
              assignmentStatus: w.assignmentStatus,
              humanHoldReason: w.humanHoldReason,
              recoveryCount: w.recoveryCount,
              toolsLocked: false as const,
            }),
          ),
        ),
      })
    },

    snapshot(): DurableExecutionSnapshot {
      return Object.freeze({
        schemaVersion: 1,
        works: Object.freeze([...works.values()].sort((a, b) => a.createdAt - b.createdAt)),
        outbox: Object.freeze([...outbox].sort((a, b) => a.createdAt - b.createdAt)),
        activeWatches: Object.freeze([...watches.values()].sort((a, b) => a.createdAt - b.createdAt)),
        continuousTopologies: Object.freeze([...continuousTopologies.values()].sort((a, b) => a.updatedAt - b.updatedAt)),
        goals: Object.freeze([...goals.values()].sort((a, b) => a.createdAt - b.createdAt)),
        duplexStreamMode,
        routerSessionId,
        updatedAt,
      })
    },

    upsertContinuousTopology(input: DurableContinuousTopologyInput): DurableContinuousTopologyRecord | null {
      const tid = String(input?.topologyId || '').trim()
      if (!tid) return null
      const prev = continuousTopologies.get(tid)
      const ts = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : now()
      const rec: DurableContinuousTopologyRecord = Object.freeze({
        topologyId: tid,
        label: (typeof input.label === 'string' && input.label.trim() ? input.label.trim() : prev?.label || tid).slice(0, 80),
        proposal:
          input.proposal && typeof input.proposal === 'object'
            ? Object.freeze({ ...input.proposal })
            : prev?.proposal ?? Object.freeze({}),
        sourceIds: Object.freeze(
          Array.isArray(input.sourceIds)
            ? input.sourceIds.map((s) => String(s || '').trim()).filter(Boolean)
            : [...(prev?.sourceIds ?? [])],
        ),
        lastCursor: input.lastCursor !== undefined ? input.lastCursor : (prev?.lastCursor ?? null),
        status: input.status ?? prev?.status ?? 'waiting-external',
        lineageId: (typeof input.lineageId === 'string' && input.lineageId.trim() ? input.lineageId.trim() : prev?.lineageId || `lin-${tid}`),
        runsCount: typeof input.runsCount === 'number' && Number.isFinite(input.runsCount) ? Math.max(0, Math.floor(input.runsCount)) : (prev?.runsCount ?? 0),
        ...(input.migrationStatus !== undefined
          ? { migrationStatus: input.migrationStatus }
          : prev?.migrationStatus !== undefined
            ? { migrationStatus: prev.migrationStatus }
            : {}),
        ...(input.pauseReason !== undefined
          ? { pauseReason: input.pauseReason ? String(input.pauseReason).slice(0, 320) : null }
          : prev?.pauseReason !== undefined
            ? { pauseReason: prev.pauseReason }
            : {}),
        updatedAt: ts,
      })
      continuousTopologies.set(tid, rec)
      persist()
      return rec
    },

    advanceContinuousTopologyCursor(topologyId: string, cursor: string, nowMs?: number): DurableContinuousTopologyRecord | null {
      const tid = String(topologyId || '').trim()
      const cleanCursor = String(cursor || '').trim()
      if (!tid || !cleanCursor) return null
      const prev = continuousTopologies.get(tid)
      if (!prev) return null
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const rec: DurableContinuousTopologyRecord = Object.freeze({
        ...prev,
        lastCursor: cleanCursor,
        runsCount: prev.runsCount + 1,
        updatedAt: ts,
      })
      continuousTopologies.set(tid, rec)
      persist()
      return rec
    },

    markContinuousTopologyStopped(topologyId: string, nowMs?: number): boolean {
      const tid = String(topologyId || '').trim()
      const prev = continuousTopologies.get(tid)
      if (!prev) return false
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      continuousTopologies.set(
        tid,
        Object.freeze({
          ...prev,
          status: 'stopped',
          updatedAt: ts,
        }),
      )
      persist()
      return true
    },

    listContinuousTopologies(): readonly DurableContinuousTopologyRecord[] {
      return Object.freeze([...continuousTopologies.values()].sort((a, b) => a.updatedAt - b.updatedAt))
    },

    upsertDurableGoal(input: DurableGoalInput): DurableGoalRecord {
      const gid = String(input.goalId || '').trim()
      if (!gid) throw new Error('DurableGoal requires a non-empty goalId')
      const prev = goals.get(gid)
      const ts = typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : now()
      const created = prev?.createdAt ?? (typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : ts)
      const committedSet = new Set<string>(prev?.committedIdempotencyKeys ?? [])
      if (Array.isArray(input.committedIdempotencyKeys)) {
        for (const k of input.committedIdempotencyKeys) {
          const clean = String(k || '').trim()
          if (clean) committedSet.add(clean)
        }
      }
      const nextStages: readonly DurableGoalStageRecord[] = Array.isArray(input.stages)
        ? Object.freeze(
            input.stages
              .filter((s) => Boolean(s && typeof s.stageId === 'string' && s.stageId.trim()))
              .map((s) => {
                const sid = s.stageId.trim()
                const prevStage = prev?.stages.find((ps) => ps.stageId === sid)
                const idemKey =
                  typeof s.idempotencyKey === 'string' && s.idempotencyKey.trim()
                    ? s.idempotencyKey.trim()
                    : prevStage?.idempotencyKey ?? `${gid}:${sid}`
                const committed = Boolean(s.sideEffectCommitted || prevStage?.sideEffectCommitted || committedSet.has(idemKey))
                if (committed) committedSet.add(idemKey)
                return Object.freeze({
                  stageId: sid,
                  title: (typeof s.title === 'string' && s.title.trim() ? s.title.trim() : prevStage?.title ?? sid).slice(0, 120),
                  status: s.status ?? prevStage?.status ?? 'pending',
                  idempotencyKey: idemKey,
                  sessionId: s.sessionId !== undefined ? (s.sessionId ? String(s.sessionId).trim() : null) : (prevStage?.sessionId ?? null),
                  sideEffectCommitted: committed,
                  resultSummary:
                    s.resultSummary !== undefined
                      ? s.resultSummary
                        ? String(s.resultSummary).slice(0, 600)
                        : null
                      : (prevStage?.resultSummary ?? null),
                  updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : ts,
                })
              }),
          )
        : (prev?.stages ?? Object.freeze([]))
      const rec: DurableGoalRecord = Object.freeze({
        goalId: gid,
        title: (typeof input.title === 'string' && input.title.trim() ? input.title.trim() : prev?.title ?? gid).slice(0, 120),
        objective: (typeof input.objective === 'string' ? input.objective : prev?.objective ?? '').slice(0, 600),
        status: input.status ?? prev?.status ?? 'active',
        dshGoalId: input.dshGoalId !== undefined ? (input.dshGoalId ? String(input.dshGoalId).trim() : null) : (prev?.dshGoalId ?? null),
        stages: nextStages,
        committedIdempotencyKeys: Object.freeze([...committedSet]),
        recoveryNote:
          input.recoveryNote !== undefined
            ? input.recoveryNote
              ? String(input.recoveryNote).slice(0, 400)
              : null
            : (prev?.recoveryNote ?? null),
        createdAt: created,
        updatedAt: ts,
      })
      goals.set(gid, rec)
      persist()
      return rec
    },

    getDurableGoal(goalId: string): DurableGoalRecord | null {
      return goals.get(String(goalId || '').trim()) ?? null
    },

    listDurableGoals(opts: { readonly includeEnded?: boolean } = {}): readonly DurableGoalRecord[] {
      const all = [...goals.values()].sort((a, b) => a.createdAt - b.createdAt)
      if (opts.includeEnded) return Object.freeze(all)
      return Object.freeze(all.filter((g) => g.status !== 'completed' && g.status !== 'cancelled'))
    },

    recordGoalStageOutcome(input: RecordGoalStageOutcomeInput): RecordGoalStageOutcomeResult {
      const gid = String(input.goalId || '').trim()
      const sid = String(input.stageId || '').trim()
      const existing = goals.get(gid)
      if (!existing) {
        return Object.freeze({ ok: false, alreadyCommitted: false, goal: null, error: `goal not found: ${gid}` })
      }
      const stageIdx = existing.stages.findIndex((s) => s.stageId === sid)
      const stage = stageIdx >= 0 ? existing.stages[stageIdx]! : null
      const idemKey =
        typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
          ? input.idempotencyKey.trim()
          : stage?.idempotencyKey ?? `${gid}:${sid}`
      if (existing.committedIdempotencyKeys.includes(idemKey)) {
        return Object.freeze({ ok: true, alreadyCommitted: true, goal: existing })
      }
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const sideEffectCommitted = Boolean(input.sideEffectCommitted || stage?.sideEffectCommitted)
      const nextCommitted = sideEffectCommitted
        ? Object.freeze([...existing.committedIdempotencyKeys, idemKey])
        : existing.committedIdempotencyKeys
      const updatedStage: DurableGoalStageRecord = Object.freeze({
        stageId: sid,
        title: stage?.title ?? sid,
        status: input.status,
        idempotencyKey: idemKey,
        sessionId: stage?.sessionId ?? null,
        sideEffectCommitted,
        resultSummary:
          input.resultSummary !== undefined
            ? input.resultSummary
              ? String(input.resultSummary).slice(0, 600)
              : null
            : (stage?.resultSummary ?? null),
        updatedAt: ts,
      })
      const nextStages =
        stageIdx >= 0
          ? Object.freeze(existing.stages.map((s, idx) => (idx === stageIdx ? updatedStage : s)))
          : Object.freeze([...existing.stages, updatedStage])
      const allCompleted = nextStages.length > 0 && nextStages.every((s) => s.status === 'completed')
      const nextGoal: DurableGoalRecord = Object.freeze({
        ...existing,
        status: allCompleted ? 'completed' : existing.status,
        stages: nextStages,
        committedIdempotencyKeys: nextCommitted,
        updatedAt: ts,
      })
      goals.set(gid, nextGoal)
      persist()
      return Object.freeze({ ok: true, alreadyCommitted: false, goal: nextGoal })
    },

    transitionGoalStatus(
      goalId: string,
      status: DurableGoalStatus,
      patch: { readonly recoveryNote?: string | null; readonly nowMs?: number } = {},
    ): DurableGoalRecord | null {
      const gid = String(goalId || '').trim()
      const existing = goals.get(gid)
      if (!existing) return null
      const ts = typeof patch.nowMs === 'number' && Number.isFinite(patch.nowMs) ? patch.nowMs : now()
      const next: DurableGoalRecord = Object.freeze({
        ...existing,
        status,
        recoveryNote:
          patch.recoveryNote !== undefined
            ? patch.recoveryNote
              ? String(patch.recoveryNote).slice(0, 400)
              : null
            : existing.recoveryNote,
        updatedAt: ts,
      })
      goals.set(gid, next)
      persist()
      return next
    },

    async reconcileGoalsOnBoot(opts: DurableGoalBootReconcileOptions = {}): Promise<DurableGoalBootReconcileResult> {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const reconciledGoalIds: string[] = []
      const preservedWaitingGoalIds: string[] = []
      const interruptedStageIds: string[] = []
      const openGoals = [...goals.values()]
        .filter((g) => g.status !== 'completed' && g.status !== 'cancelled')
        .sort((a, b) => a.createdAt - b.createdAt)

      for (const goal of openGoals) {
        if (
          goal.status === 'waiting-external' ||
          goal.status === 'waiting-approval' ||
          goal.status === 'paused' ||
          goal.status === 'blocked'
        ) {
          preservedWaitingGoalIds.push(goal.goalId)
          if (typeof opts.syncDshGoal === 'function') {
            try {
              await opts.syncDshGoal(goal)
            } catch {
              /* isolate sync error */
            }
          }
          continue
        }

        let interruptedAny = false
        let changed = false
        const nextStages: DurableGoalStageRecord[] = []
        for (const st of goal.stages) {
          if (st.status !== 'running') {
            nextStages.push(st)
            continue
          }
          let probe: DurableBootProbeResult | null | undefined = null
          if (st.sessionId && typeof opts.probeSession === 'function') {
            try {
              probe = await opts.probeSession(st.sessionId)
            } catch {
              probe = null
            }
          }
          if (probe && probe.ok && probe.running === true) {
            nextStages.push(st)
            continue
          }
          interruptedAny = true
          changed = true
          interruptedStageIds.push(`${goal.goalId}:${st.stageId}`)
          nextStages.push(
            Object.freeze({
              ...st,
              status: 'host-restarted' as const,
              updatedAt: ts,
            }),
          )
        }

        const updatedGoal: DurableGoalRecord = changed
          ? Object.freeze({
              ...goal,
              stages: Object.freeze(nextStages),
              recoveryNote: interruptedAny ? SIDE_EFFECT_SAFE_RECOVERY_NOTE : goal.recoveryNote,
              updatedAt: ts,
            })
          : goal
        if (changed) {
          goals.set(goal.goalId, updatedGoal)
          persist()
        }
        reconciledGoalIds.push(goal.goalId)
        if (typeof opts.syncDshGoal === 'function') {
          try {
            await opts.syncDshGoal(updatedGoal)
          } catch {
            /* isolate sync error */
          }
        }
      }

      return Object.freeze({
        reconciledGoalIds: Object.freeze(reconciledGoalIds),
        preservedWaitingGoalIds: Object.freeze(preservedWaitingGoalIds),
        interruptedStageIds: Object.freeze(interruptedStageIds),
      })
    },
  }
}
