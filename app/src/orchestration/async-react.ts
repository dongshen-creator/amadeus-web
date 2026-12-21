/* Phase C2 (Rv-5) Narrowed Strategy Consumer:
 * Independent global task-truth ownership is RETIRED — GlobalWorkspace + DurableExecutionStore own global
 * execution truth. This module is scoped strictly as a bounded topology node-internal ReAct strategy helper. */
import type { Id } from './ir.ts'

export const ASYNC_REACT_AUTHORITY_SCOPE = 'topology-node-strategy-only' as const
export const STORED_WORK_SCHEMA_VERSION = 1
export const DEFAULT_MAX_REACT_STEPS = 6
export const HARD_MAX_REACT_STEPS = 8
export const DEFAULT_MAX_REACT_ITERATIONS = 8
export const HARD_MAX_REACT_ITERATIONS = 16
export const DEFAULT_MAX_TRANSIENT_RETRIES = 3

export type ReactGoalSource = 'user' | 'sensory' | 'explorer' | 'system'

export type ReactGoalStatus =
  | 'queued'
  | 'planning'
  | 'running-step'
  | 'waiting-worker'
  | 're-entering'
  | 'needs-human'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ReactStepKind =
  | 'worker-session'
  | 'read-session'
  | 'query-knowledge'
  | 'explore-workspace'
  | 'deep-explore'
  | 'verify'
  | 'synthesize'

export type ReactReportingPreference = 'default' | 'every-step' | 'final-only' | 'custom'

export interface ReactGoalReceipt {
  readonly ok: boolean
  readonly kind: string
  readonly planId: Id
  readonly stepId?: string | null
  readonly workerSessionId?: string | null
  readonly taskId?: string | null
  readonly detail?: string
  readonly at: number
}

export type ReactStepStatus = 'pending' | 'dispatched' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled'

export type ReactTracePhase =
  | 'created'
  | 'observe'
  | 'think'
  | 'act'
  | 're-enter'
  | 'retry-scheduled'
  | 'watchdog'
  | 'restart-recovery'
  | 'needs-human'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface StoredGoalStep {
  stepId: Id
  index: number
  kind: ReactStepKind
  title: string
  prompt: string
  targetSessionId: string | null
  targetWorkspaceId: string | null
  isolateSession?: boolean
  boundTaskId: string | null
  status: ReactStepStatus
  retryCount: number
  nextRetryAt: number | null
  resultSummary: string | null
  evidence: string[]
  startedAt: number | null
  completedAt: number | null
  error: string | null
}

export interface ReactTraceEntry {
  readonly seq: number
  readonly phase: ReactTracePhase
  readonly stepId: string | null
  readonly summary: string
  readonly at: number
}

export interface StoredGoalRecord {
  goalId: Id
  title: string
  objective: string
  source: ReactGoalSource
  workspaceId: string | null
  status: ReactGoalStatus
  currentStepIndex: number
  maxSteps: number
  reactIteration: number
  maxReactIterations: number
  retryCount: number
  maxTransientRetries: number
  lastHeartbeatAt: number
  stallTimeoutMs: number
  recoveryNote: string | null
  needsRestartVerification: boolean
  reportingPreference: ReactReportingPreference
  reportingNote: string | null
  reusePolicy: 'reuse-first' | 'isolated'
  activeWorkerSessionId: string | null
  linkedSessions: string[]
  lastReceipt: ReactGoalReceipt | null
  createdAt: number
  updatedAt: number
  finalSummary: string | null
  steps: StoredGoalStep[]
  trace: ReactTraceEntry[]
}

export interface StoredWorkSnapshot {
  readonly schemaVersion: number
  readonly updatedAt: number
  readonly goals: readonly StoredGoalRecord[]
}

export interface StoredWorkStore {
  load(): StoredWorkSnapshot | null
  save(snapshot: StoredWorkSnapshot): void
}

export interface ReactStepDispatchOutcome {
  readonly ok: boolean
  readonly async?: boolean
  readonly taskId?: string | null
  readonly sessionId?: string | null
  readonly summary?: string | null
  readonly evidence?: readonly string[]
  readonly error?: string
  readonly transient?: boolean
}

export interface ReactWorkerProbeOutcome {
  readonly status: 'running' | 'completed' | 'failed' | 'unknown'
  readonly summary?: string | null
  readonly error?: string | null
}

export type AsyncReactPlannerDecision =
  | {
      readonly decision: 'continue-next-step'
      readonly nextPromptOverride?: string
      readonly reason: string
    }
  | {
      readonly decision: 'add-step'
      readonly step: {
        readonly title: string
        readonly kind: ReactStepKind
        readonly prompt: string
        readonly targetSessionId?: string | null
        readonly targetWorkspaceId?: string | null
      }
      readonly reason: string
    }
  | {
      readonly decision: 'retry-step'
      readonly promptOverride?: string
      readonly reason: string
    }
  | {
      readonly decision: 'complete'
      readonly finalSummary: string
      readonly reason: string
    }
  | {
      readonly decision: 'ask-human'
      readonly question: string
      readonly reason: string
    }
  | {
      readonly decision: 'fail'
      readonly error: string
      readonly reason: string
    }

export interface CreateReactGoalInput {
  readonly goalId?: Id
  readonly title: string
  readonly objective: string
  readonly source?: ReactGoalSource
  readonly workspaceId?: string | null
  readonly maxSteps?: number
  readonly maxReactIterations?: number
  readonly stallTimeoutMs?: number
  readonly reportingPreference?: ReactReportingPreference
  readonly reportingNote?: string | null
  readonly reusePolicy?: 'reuse-first' | 'isolated'
  readonly steps: readonly {
    readonly title: string
    readonly kind?: ReactStepKind
    readonly prompt: string
    readonly targetSessionId?: string | null
    readonly targetWorkspaceId?: string | null
    readonly isolateSession?: boolean
  }[]
}

export interface AsyncReactGoalUpdateEvent {
  readonly kind:
    | 'created'
    | 'step-started'
    | 'step-dispatched'
    | 'step-completed'
    | 'retry-scheduled'
    | 'restart-recovery'
    | 'policy-updated'
    | 'needs-human'
    | 'completed'
    | 'failed'
    | 'cancelled'
  readonly shouldNotifyUser: boolean
  readonly step?: StoredGoalStep | null
  readonly message?: string
}

export interface AsyncReactEngineOptions {
  readonly store?: StoredWorkStore
  readonly dispatchStep: (goal: StoredGoalRecord, step: StoredGoalStep) => Promise<ReactStepDispatchOutcome>
  readonly probeWorker?: (goal: StoredGoalRecord, step: StoredGoalStep) => Promise<ReactWorkerProbeOutcome>
  readonly planNext?: (ctx: {
    readonly goal: StoredGoalRecord
    readonly completedStep: StoredGoalStep | null
    readonly observation: string
  }) => Promise<AsyncReactPlannerDecision>
  readonly onGoalUpdate?: (goal: StoredGoalRecord, event: AsyncReactGoalUpdateEvent) => void
  readonly maxStepsCap?: number
  readonly maxTransientRetries?: number
  readonly backoffBaseMs?: number
  readonly maxBackoffMs?: number
  readonly stallTimeoutMs?: number
  readonly watchdogIntervalMs?: number
  readonly now?: () => number
}

export interface WorkerTaskNotification {
  readonly taskId?: string | null
  readonly sessionId?: string | null
  readonly status: 'queued' | 'running' | 'completed' | 'cancelled' | 'error'
  readonly summary?: string | null
  readonly error?: string | null
}

export interface AsyncReactEngine {
  createGoal(input: CreateReactGoalInput): StoredGoalRecord
  listGoals(): readonly StoredGoalRecord[]
  getGoal(goalId: Id): StoredGoalRecord | null
  cancelGoal(goalId: Id, reason?: string): StoredGoalRecord | null
  removeGoal(goalId: Id): boolean
  clearFinishedGoals(): { readonly clearedCount: number; readonly clearedGoalIds: readonly Id[] }
  sweepZombieGoals(activeSessionIds?: ReadonlySet<string>): { readonly sweptCount: number; readonly sweptGoalIds: readonly Id[] }
  updateGoalPolicy(
    goalId: Id,
    patch: { readonly reportingPreference?: ReactReportingPreference; readonly reportingNote?: string | null },
  ): StoredGoalRecord | null
  onWorkerTaskUpdate(task: WorkerTaskNotification): Promise<boolean>
  verifyAndResumeGoal(goalId: Id): Promise<StoredGoalRecord | null>
  runWatchdogTick(): Promise<number>
  dispose(): void
}

const TRANSIENT_ERROR_RE =
  /\b(408|429|500|502|503|504)\b|econnreset|etimedout|econnrefused|epipe|network|timeout|overload|rate.?limit|temporar|transient/i

export function isTransientReactError(errorText: string | undefined | null): boolean {
  if (typeof errorText !== 'string' || !errorText) return false
  return TRANSIENT_ERROR_RE.test(errorText)
}

function cloneGoal(goal: StoredGoalRecord): StoredGoalRecord {
  const linked = Array.isArray(goal.linkedSessions) ? [...goal.linkedSessions] : []
  return {
    ...goal,
    reportingPreference: goal.reportingPreference ?? 'default',
    reportingNote: goal.reportingNote ?? null,
    reusePolicy: goal.reusePolicy === 'isolated' ? 'isolated' : 'reuse-first',
    activeWorkerSessionId:
      typeof goal.activeWorkerSessionId === 'string' && goal.activeWorkerSessionId
        ? goal.activeWorkerSessionId
        : linked[0] ?? null,
    linkedSessions: linked,
    lastReceipt: goal.lastReceipt ? { ...goal.lastReceipt } : null,
    steps: goal.steps.map((s) => ({ ...s, evidence: [...s.evidence] })),
    trace: goal.trace.map((t) => ({ ...t })),
  }
}

function isTerminalStatus(status: ReactGoalStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export function isCancelOrStopGoalIntent(title: string, objective = ''): boolean {
  const t = String(title || '').trim()
  const o = String(objective || '').trim()
  const combined = `${t} ${o}`.trim()
  if (!combined) return false
  const zhTitleStop =
    /^(?:终止|停止|取消|中止|打断|关掉|关闭|停掉|别再查|别查了)/.test(t) &&
    /(?:计划|任务|会话|运行|在跑|调研|核验|session|goal|plan)/i.test(combined)
  const zhDirectStop =
    /^(?:终止|停止|取消|中止|打断|停掉)(?:当前|全部|所有|刚才|那个|正在)?(?:在跑|运行中|进行中)?(?:任务|计划|会话)/.test(t) ||
    /(?:终止|停止|取消).{0,24}(?:计划|任务).{0,12}(?:并|且)?(?:停止|关闭|取消).{0,12}会话/.test(combined)
  const enDirectStop = /^(?:cancel|stop|abort|terminate)\s+(?:all\s+|current\s+|running\s+)?(?:plan|goal|task|session)s?\b/i.test(t)
  return zhTitleStop || zhDirectStop || enDirectStop
}

function convergeTerminalSteps(goal: StoredGoalRecord, terminalStatus: ReactGoalStatus, reason: string, ts: number): boolean {
  let changed = false
  for (const s of goal.steps) {
    if (s.status === 'pending' || s.status === 'dispatched' || s.status === 'running') {
      s.status = terminalStatus === 'completed' ? 'skipped' : 'cancelled'
      s.nextRetryAt = null
      s.completedAt = s.completedAt ?? ts
      if (terminalStatus === 'cancelled' && !s.error) {
        s.error = reason
      }
      changed = true
    }
  }
  return changed
}

export function createAsyncReactEngine(options: AsyncReactEngineOptions): AsyncReactEngine {
  const nowFn = options.now ?? (() => Date.now())
  const maxStepsCap = Math.max(1, Math.min(HARD_MAX_REACT_STEPS, options.maxStepsCap ?? HARD_MAX_REACT_STEPS))
  const defaultRetries = Math.max(1, Math.min(5, options.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES))
  const backoffBaseMs = Math.max(10, options.backoffBaseMs ?? 2000)
  const maxBackoffMs = Math.max(backoffBaseMs, options.maxBackoffMs ?? 60_000)
  const defaultStallTimeoutMs = Math.max(500, options.stallTimeoutMs ?? 90_000)

  const goals = new Map<string, StoredGoalRecord>()
  const inFlightGoals = new Set<string>()
  let seq = 0
  let disposed = false

  const appendTrace = (goal: StoredGoalRecord, phase: ReactTracePhase, summary: string, stepId: string | null = null): void => {
    const nextSeq = goal.trace.length + 1
    goal.trace.push({
      seq: nextSeq,
      phase,
      stepId,
      summary: summary.slice(0, 320),
      at: nowFn(),
    })
    if (goal.trace.length > 64) {
      goal.trace.splice(0, goal.trace.length - 64)
    }
  }

  const persist = (): void => {
    if (!options.store) return
    const snap: StoredWorkSnapshot = {
      schemaVersion: STORED_WORK_SCHEMA_VERSION,
      updatedAt: nowFn(),
      goals: [...goals.values()].slice(-80).map(cloneGoal),
    }
    try {
      options.store.save(snap)
    } catch {
      /* non-fatal persistence failure should not crash active loop */
    }
  }

  const emitUpdate = (goal: StoredGoalRecord, event: AsyncReactGoalUpdateEvent): void => {
    if (typeof options.onGoalUpdate === 'function') {
      try {
        options.onGoalUpdate(cloneGoal(goal), event)
      } catch {
        /* isolate observer errors */
      }
    }
  }

  /* Recover persisted Stored Work on boot WITHOUT blindly replaying interrupted side-effect steps (R-4 / SuperAgent 003). */
  const recoverOnBoot = (): void => {
    if (!options.store) return
    let loaded: StoredWorkSnapshot | null = null
    try {
      loaded = options.store.load()
    } catch {
      loaded = null
    }
    if (!loaded || !Array.isArray(loaded.goals)) return
    let mutated = false
    for (const raw of loaded.goals) {
      if (!raw || typeof raw.goalId !== 'string') continue
      const goal = cloneGoal(raw)
      if (isTerminalStatus(goal.status)) {
        if (convergeTerminalSteps(goal, goal.status, goal.finalSummary || 'converged-on-boot', nowFn())) {
          mutated = true
        }
      } else {
        const activeStep = goal.steps[goal.currentStepIndex]
        const wasExecuting =
          goal.status === 'running-step' ||
          goal.status === 'waiting-worker' ||
          activeStep?.status === 'running' ||
          activeStep?.status === 'dispatched'
        if (wasExecuting) {
          goal.needsRestartVerification = true
          goal.recoveryNote =
            'Host restarted while step was active. Inspect actual workspace/session state before repeating any external side effects.'
          if (activeStep && (activeStep.status === 'running' || activeStep.status === 'dispatched')) {
            activeStep.status = 'pending'
            activeStep.nextRetryAt = null
          }
          goal.status = 'planning'
          goal.updatedAt = nowFn()
          appendTrace(
            goal,
            'restart-recovery',
            `Host restarted during active step "${activeStep?.title ?? 'unknown'}"; paused pending state inspection (zero blind replay).`,
            activeStep?.stepId ?? null,
          )
          mutated = true
        }
      }
      goals.set(goal.goalId, goal)
    }
    if (mutated) persist()
  }

  const scheduleStepExecution = async (goalId: Id): Promise<void> => {
    if (disposed || inFlightGoals.has(goalId)) return
    const goal = goals.get(goalId)
    if (!goal || isTerminalStatus(goal.status) || goal.needsRestartVerification || goal.status === 'needs-human') return

    const step = goal.steps[goal.currentStepIndex]
    if (!step) {
      goal.status = 'completed'
      goal.finalSummary =
        goal.finalSummary ||
        goal.steps
          .filter((s) => s.resultSummary)
          .map((s) => `${s.title}: ${s.resultSummary}`)
          .join('；')
          .slice(0, 600) ||
        '全部步骤已完成'
      goal.updatedAt = nowFn()
      appendTrace(goal, 'completed', goal.finalSummary)
      persist()
      emitUpdate(goal, { kind: 'completed', shouldNotifyUser: true, message: goal.finalSummary })
      return
    }

    if (step.status === 'running' || step.status === 'dispatched') return
    if (step.nextRetryAt !== null && step.nextRetryAt > nowFn()) return

    inFlightGoals.add(goalId)
    try {
      const ts = nowFn()
      goal.status = 'running-step'
      goal.lastHeartbeatAt = ts
      goal.updatedAt = ts
      step.status = 'dispatched'
      step.startedAt = step.startedAt ?? ts
      step.nextRetryAt = null
      step.error = null
      appendTrace(goal, 'act', `Dispatching step #${step.index + 1} (${step.kind}): ${step.title}`, step.stepId)
      /* Write-Before-Execute: persist Stored Work BEFORE invoking external side effect! */
      persist()
      emitUpdate(goal, { kind: 'step-started', shouldNotifyUser: false, step: { ...step, evidence: [...step.evidence] } })

      let outcome: ReactStepDispatchOutcome
      try {
        outcome = await options.dispatchStep(cloneGoal(goal), { ...step, evidence: [...step.evidence] })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        outcome = { ok: false, error: msg, transient: isTransientReactError(msg) }
      }

      if (disposed || isTerminalStatus(goal.status)) return

      if (!outcome.ok) {
        goal.lastReceipt = {
          ok: false,
          kind: 'step-dispatch',
          planId: goal.goalId,
          stepId: step.stepId,
          detail: outcome.error || 'step-dispatch-failed',
          at: nowFn(),
        }
        const errMsg = outcome.error || 'step-dispatch-failed'
        const transient = Boolean(outcome.transient) || isTransientReactError(errMsg)
        if (transient && step.retryCount < goal.maxTransientRetries) {
          step.retryCount += 1
          goal.retryCount += 1
          const delayMs = Math.min(maxBackoffMs, backoffBaseMs * Math.pow(2, step.retryCount - 1))
          step.status = 'pending'
          step.error = errMsg
          step.nextRetryAt = nowFn() + delayMs
          goal.status = 'queued'
          goal.updatedAt = nowFn()
          appendTrace(
            goal,
            'retry-scheduled',
            `Transient failure on "${step.title}" (${errMsg}); retry ${step.retryCount}/${goal.maxTransientRetries} in ${delayMs}ms.`,
            step.stepId,
          )
          persist()
          emitUpdate(goal, { kind: 'retry-scheduled', shouldNotifyUser: false })
          return
        }
        step.status = 'failed'
        step.error = errMsg
        step.completedAt = nowFn()
        goal.status = 'failed'
        goal.finalSummary = `步骤「${step.title}」执行失败：${errMsg}`
        goal.updatedAt = nowFn()
        convergeTerminalSteps(goal, 'failed', errMsg, goal.updatedAt)
        appendTrace(goal, 'failed', goal.finalSummary, step.stepId)
        persist()
        emitUpdate(goal, { kind: 'failed', shouldNotifyUser: true, message: goal.finalSummary })
        return
      }

      if (outcome.sessionId) {
        step.targetSessionId = outcome.sessionId
        if (!goal.linkedSessions.includes(outcome.sessionId)) goal.linkedSessions.push(outcome.sessionId)
        if (goal.reusePolicy !== 'isolated' && !step.isolateSession) {
          goal.activeWorkerSessionId = outcome.sessionId
        }
      }
      if (outcome.taskId) step.boundTaskId = outcome.taskId
      goal.lastReceipt = {
        ok: true,
        kind: outcome.async ? 'worker-dispatched' : 'step-executed',
        planId: goal.goalId,
        stepId: step.stepId,
        workerSessionId: outcome.sessionId ?? null,
        taskId: outcome.taskId ?? null,
        detail: outcome.summary ?? undefined,
        at: nowFn(),
      }
      if (Array.isArray(outcome.evidence) && outcome.evidence.length > 0) {
        step.evidence.push(...outcome.evidence.slice(0, 6))
      }

      if (outcome.async) {
        step.status = 'running'
        goal.status = 'waiting-worker'
        goal.lastHeartbeatAt = nowFn()
        goal.updatedAt = nowFn()
        persist()
        emitUpdate(goal, { kind: 'step-dispatched', shouldNotifyUser: false, step: { ...step, evidence: [...step.evidence] } })
        return
      }

      /* Synchronous step finished immediately -> re-enter Async ReAct loop. */
      step.status = 'completed'
      step.resultSummary = outcome.summary || '步骤已完成'
      step.completedAt = nowFn()
      goal.lastHeartbeatAt = nowFn()
      goal.updatedAt = nowFn()
      appendTrace(goal, 're-enter', `Step "${step.title}" completed synchronously: ${step.resultSummary.slice(0, 160)}`, step.stepId)
      persist()
      emitUpdate(goal, {
        kind: 'step-completed',
        shouldNotifyUser: false,
        step: { ...step, evidence: [...step.evidence] },
        message: step.resultSummary,
      })
    } finally {
      inFlightGoals.delete(goalId)
    }

    const updatedGoal = goals.get(goalId)
    if (updatedGoal && !isTerminalStatus(updatedGoal.status) && updatedGoal.steps[updatedGoal.currentStepIndex]?.status === 'completed') {
      await reenterGoal(goalId, updatedGoal.steps[updatedGoal.currentStepIndex] ?? null)
    }
  }

  const reenterGoal = async (goalId: Id, completedStep: StoredGoalStep | null, extraObservation = ''): Promise<void> => {
    if (disposed || inFlightGoals.has(goalId)) return
    const goal = goals.get(goalId)
    if (!goal || isTerminalStatus(goal.status)) return

    inFlightGoals.add(goalId)
    let shouldKickNext = false
    try {
      goal.status = 're-entering'
      goal.reactIteration += 1
      goal.lastHeartbeatAt = nowFn()
      goal.updatedAt = nowFn()

      if (goal.reactIteration > goal.maxReactIterations) {
        goal.status = 'completed'
        goal.finalSummary =
          goal.steps
            .filter((s) => s.resultSummary)
            .map((s) => `${s.title}: ${s.resultSummary}`)
            .join('；')
            .slice(0, 600) || '已达到最大多步迭代上限并汇总现有进展。'
        appendTrace(goal, 'completed', `Reached maxReactIterations (${goal.maxReactIterations}): ${goal.finalSummary}`)
        persist()
        emitUpdate(goal, { kind: 'completed', shouldNotifyUser: true, message: goal.finalSummary })
        return
      }

      const observation =
        extraObservation ||
        (completedStep
          ? `步骤 #${completedStep.index + 1}「${completedStep.title}」状态=${completedStep.status}，产出=${completedStep.resultSummary || completedStep.error || '无'}`
          : '准备评估下一步')
      appendTrace(goal, 'observe', observation, completedStep?.stepId ?? null)
      persist()

      const nextPendingIdx = goal.steps.findIndex((s, idx) => idx > goal.currentStepIndex && s.status === 'pending')
      let decision: AsyncReactPlannerDecision

      if (typeof options.planNext === 'function') {
        try {
          decision = await options.planNext({
            goal: cloneGoal(goal),
            completedStep: completedStep ? { ...completedStep, evidence: [...completedStep.evidence] } : null,
            observation,
          })
        } catch {
          decision =
            nextPendingIdx >= 0
              ? { decision: 'continue-next-step', reason: 'planner-fallback-advance' }
              : {
                  decision: 'complete',
                  finalSummary: goal.steps
                    .filter((s) => s.resultSummary)
                    .map((s) => `${s.title}：${s.resultSummary}`)
                    .join('；')
                    .slice(0, 600),
                  reason: 'all-planned-steps-finished',
                }
        }
      } else {
        decision =
          nextPendingIdx >= 0
            ? { decision: 'continue-next-step', reason: 'advance-next-planned-step' }
            : {
                decision: 'complete',
                finalSummary: goal.steps
                  .filter((s) => s.resultSummary)
                  .map((s) => `${s.title}：${s.resultSummary}`)
                  .join('；')
                  .slice(0, 600),
                reason: 'all-planned-steps-finished',
              }
      }

      appendTrace(goal, 'think', `Decision=${decision.decision} (${decision.reason})`, completedStep?.stepId ?? null)

      if (decision.decision === 'continue-next-step') {
        const nextStep = nextPendingIdx >= 0 ? goal.steps[nextPendingIdx] : undefined
        if (nextStep) {
          goal.currentStepIndex = nextPendingIdx
          if (decision.nextPromptOverride && decision.nextPromptOverride.trim()) {
            nextStep.prompt = decision.nextPromptOverride.trim().slice(0, 2000)
          }
          goal.status = 'queued'
          goal.updatedAt = nowFn()
          persist()
          shouldKickNext = true
        } else {
          goal.status = 'completed'
          goal.finalSummary =
            goal.steps
              .filter((s) => s.resultSummary)
              .map((s) => `${s.title}：${s.resultSummary}`)
              .join('；')
              .slice(0, 600) || '全部计划步骤已完成。'
          goal.updatedAt = nowFn()
          appendTrace(goal, 'completed', goal.finalSummary)
          persist()
          emitUpdate(goal, { kind: 'completed', shouldNotifyUser: true, message: goal.finalSummary })
        }
      } else if (decision.decision === 'add-step') {
        if (goal.steps.length < goal.maxSteps) {
          seq += 1
          const newStep: StoredGoalStep = {
            stepId: `step-${nowFn()}-${seq}`,
            index: goal.steps.length,
            kind: decision.step.kind,
            title: decision.step.title.slice(0, 128),
            prompt: decision.step.prompt.slice(0, 2000),
            targetSessionId: decision.step.targetSessionId ?? null,
            targetWorkspaceId: decision.step.targetWorkspaceId ?? goal.workspaceId,
            boundTaskId: null,
            status: 'pending',
            retryCount: 0,
            nextRetryAt: null,
            resultSummary: null,
            evidence: [],
            startedAt: null,
            completedAt: null,
            error: null,
          }
          goal.steps.push(newStep)
          goal.currentStepIndex = newStep.index
          goal.status = 'queued'
          goal.updatedAt = nowFn()
          persist()
          shouldKickNext = true
        } else {
          goal.status = 'completed'
          goal.finalSummary =
            goal.steps
              .filter((s) => s.resultSummary)
              .map((s) => `${s.title}：${s.resultSummary}`)
              .join('；')
              .slice(0, 600) || '达到最大步骤上限，已总结当前成果。'
          goal.updatedAt = nowFn()
          appendTrace(goal, 'completed', `Max steps (${goal.maxSteps}) reached; summarizing.`)
          persist()
          emitUpdate(goal, { kind: 'completed', shouldNotifyUser: true, message: goal.finalSummary })
        }
      } else if (decision.decision === 'retry-step') {
        const cur = goal.steps[goal.currentStepIndex]
        if (cur && cur.retryCount < goal.maxTransientRetries) {
          cur.retryCount += 1
          cur.status = 'pending'
          cur.nextRetryAt = null
          cur.error = null
          if (decision.promptOverride && decision.promptOverride.trim()) {
            cur.prompt = decision.promptOverride.trim().slice(0, 2000)
          }
          goal.status = 'queued'
          goal.updatedAt = nowFn()
          persist()
          shouldKickNext = true
        } else {
          goal.status = 'failed'
          goal.finalSummary = `步骤「${cur?.title ?? '当前步骤'}」达到重试上限未能恢复。`
          goal.updatedAt = nowFn()
          convergeTerminalSteps(goal, 'failed', goal.finalSummary, goal.updatedAt)
          appendTrace(goal, 'failed', goal.finalSummary)
          persist()
          emitUpdate(goal, { kind: 'failed', shouldNotifyUser: true, message: goal.finalSummary })
        }
      } else if (decision.decision === 'ask-human') {
        goal.status = 'needs-human'
        goal.recoveryNote = decision.question.slice(0, 400)
        goal.updatedAt = nowFn()
        appendTrace(goal, 'needs-human', decision.question)
        persist()
        emitUpdate(goal, { kind: 'needs-human', shouldNotifyUser: true, message: decision.question })
      } else if (decision.decision === 'fail') {
        goal.status = 'failed'
        goal.finalSummary = decision.error.slice(0, 500)
        goal.updatedAt = nowFn()
        convergeTerminalSteps(goal, 'failed', goal.finalSummary, goal.updatedAt)
        appendTrace(goal, 'failed', goal.finalSummary)
        persist()
        emitUpdate(goal, { kind: 'failed', shouldNotifyUser: true, message: goal.finalSummary })
      } else {
        goal.status = 'completed'
        goal.finalSummary = decision.finalSummary.slice(0, 800)
        goal.updatedAt = nowFn()
        convergeTerminalSteps(goal, 'completed', goal.finalSummary, goal.updatedAt)
        appendTrace(goal, 'completed', goal.finalSummary)
        persist()
        emitUpdate(goal, { kind: 'completed', shouldNotifyUser: true, message: goal.finalSummary })
      }
    } finally {
      inFlightGoals.delete(goalId)
    }

    if (shouldKickNext) {
      await scheduleStepExecution(goalId)
    }
  }

  const onWorkerTaskUpdate = async (task: WorkerTaskNotification): Promise<boolean> => {
    if (disposed || !task) return false
    let matchedGoal: StoredGoalRecord | null = null
    let matchedStep: StoredGoalStep | null = null
    for (const goal of goals.values()) {
      if (isTerminalStatus(goal.status)) continue
      const step = goal.steps[goal.currentStepIndex]
      if (!step) continue
      const matchByTask = Boolean(task.taskId && step.boundTaskId && task.taskId === step.boundTaskId)
      const matchBySess = Boolean(
        !matchByTask &&
          goal.status === 'waiting-worker' &&
          task.sessionId &&
          step.targetSessionId &&
          task.sessionId === step.targetSessionId,
      )
      if (matchByTask || matchBySess) {
        matchedGoal = goal
        matchedStep = step
        break
      }
    }
    if (!matchedGoal || !matchedStep) return false

    if (task.status === 'running' || task.status === 'queued') {
      matchedGoal.lastHeartbeatAt = nowFn()
      matchedGoal.updatedAt = nowFn()
      return true
    }

    if (task.status === 'completed') {
      if (matchedStep.status === 'completed') return true
      matchedStep.status = 'completed'
      matchedStep.resultSummary = (task.summary || '后台执行已完成').slice(0, 800)
      matchedStep.completedAt = nowFn()
      matchedGoal.lastHeartbeatAt = nowFn()
      matchedGoal.updatedAt = nowFn()
      appendTrace(
        matchedGoal,
        're-enter',
        `Worker completed "${matchedStep.title}" (task=${matchedStep.boundTaskId ?? 'n/a'}): ${matchedStep.resultSummary.slice(0, 180)}`,
        matchedStep.stepId,
      )
      persist()
      emitUpdate(matchedGoal, {
        kind: 'step-completed',
        shouldNotifyUser: false,
        step: { ...matchedStep, evidence: [...matchedStep.evidence] },
        message: matchedStep.resultSummary,
      })
      await reenterGoal(matchedGoal.goalId, matchedStep)
      return true
    }

    if (task.status === 'error' || task.status === 'cancelled') {
      const errText = task.error || (task.status === 'cancelled' ? 'worker-cancelled' : 'worker-error')
      if (task.status === 'error' && isTransientReactError(errText) && matchedStep.retryCount < matchedGoal.maxTransientRetries) {
        matchedStep.retryCount += 1
        matchedGoal.retryCount += 1
        const delayMs = Math.min(maxBackoffMs, backoffBaseMs * Math.pow(2, matchedStep.retryCount - 1))
        matchedStep.status = 'pending'
        matchedStep.boundTaskId = null
        matchedStep.error = errText
        matchedStep.nextRetryAt = nowFn() + delayMs
        matchedGoal.status = 'queued'
        matchedGoal.updatedAt = nowFn()
        appendTrace(
          matchedGoal,
          'retry-scheduled',
          `Transient worker error on "${matchedStep.title}" (${errText}); retry ${matchedStep.retryCount}/${matchedGoal.maxTransientRetries} in ${delayMs}ms.`,
          matchedStep.stepId,
        )
        persist()
        emitUpdate(matchedGoal, { kind: 'retry-scheduled', shouldNotifyUser: false })
        return true
      }
      matchedStep.status = 'failed'
      matchedStep.error = errText
      matchedStep.completedAt = nowFn()
      matchedGoal.updatedAt = nowFn()
      appendTrace(matchedGoal, 're-enter', `Worker failed "${matchedStep.title}": ${errText}`, matchedStep.stepId)
      persist()
      await reenterGoal(matchedGoal.goalId, matchedStep, `步骤「${matchedStep.title}」执行出错：${errText}`)
      return true
    }

    return true
  }

  const verifyAndResumeGoal = async (goalId: Id): Promise<StoredGoalRecord | null> => {
    const goal = goals.get(goalId)
    if (!goal || isTerminalStatus(goal.status)) return goal ? cloneGoal(goal) : null
    const step = goal.steps[goal.currentStepIndex]
    let probeNote = goal.recoveryNote || 'Verified current state after restart.'
    if (step && typeof options.probeWorker === 'function') {
      try {
        const probe = await options.probeWorker(cloneGoal(goal), { ...step, evidence: [...step.evidence] })
        probeNote = `Restart probe status=${probe.status}${probe.summary ? `, summary=${probe.summary.slice(0, 220)}` : ''}${probe.error ? `, error=${probe.error}` : ''}`
        if (probe.status === 'completed') {
          step.status = 'completed'
          step.resultSummary = probe.summary || '重启前该步骤实际已完成'
          step.completedAt = nowFn()
          goal.needsRestartVerification = false
          appendTrace(goal, 'restart-recovery', `${probeNote}; advancing without replaying side effect.`, step.stepId)
          persist()
          await reenterGoal(goal.goalId, step, probeNote)
          return cloneGoal(goal)
        }
        if (probe.status === 'running') {
          step.status = 'running'
          goal.status = 'waiting-worker'
          goal.needsRestartVerification = false
          goal.lastHeartbeatAt = nowFn()
          appendTrace(goal, 'restart-recovery', `${probeNote}; re-attached to live worker without replay.`, step.stepId)
          persist()
          return cloneGoal(goal)
        }
      } catch {
        /* fall through to guarded re-entry */
      }
    }
    goal.needsRestartVerification = false
    if (step && goal.recoveryNote && !step.prompt.includes(goal.recoveryNote)) {
      step.prompt = `[Recovery Notice: ${goal.recoveryNote}]\n${step.prompt}`
    }
    goal.status = 'queued'
    goal.updatedAt = nowFn()
    appendTrace(goal, 'restart-recovery', `Verification complete (${probeNote}); resuming guarded execution.`, step?.stepId ?? null)
    persist()
    void scheduleStepExecution(goal.goalId)
    return cloneGoal(goal)
  }

  const runWatchdogTick = async (): Promise<number> => {
    if (disposed) return 0
    const ts = nowFn()
    let actionsTaken = 0
    for (const goal of goals.values()) {
      if (isTerminalStatus(goal.status) || goal.needsRestartVerification || goal.status === 'needs-human') continue
      if (inFlightGoals.has(goal.goalId)) continue

      const step = goal.steps[goal.currentStepIndex]
      /* 1. Due exponential backoff retry or queued pending step. */
      if (goal.status === 'queued' && step && step.status === 'pending') {
        if (step.nextRetryAt === null || step.nextRetryAt <= ts) {
          appendTrace(goal, 'watchdog', `Watchdog advancing queued/retry step "${step.title}".`, step.stepId)
          persist()
          actionsTaken += 1
          await scheduleStepExecution(goal.goalId)
          continue
        }
      }

      /* 2. Stalled waiting-worker: probe real session/task status (program-level heartbeat, zero model polling). */
      if (goal.status === 'waiting-worker' && step && ts - goal.lastHeartbeatAt >= goal.stallTimeoutMs) {
        actionsTaken += 1
        goal.lastHeartbeatAt = ts
        if (typeof options.probeWorker === 'function') {
          try {
            const probe = await options.probeWorker(cloneGoal(goal), { ...step, evidence: [...step.evidence] })
            appendTrace(goal, 'watchdog', `Watchdog probed stalled step "${step.title}": status=${probe.status}`, step.stepId)
            if (probe.status === 'completed') {
              await onWorkerTaskUpdate({
                taskId: step.boundTaskId,
                sessionId: step.targetSessionId,
                status: 'completed',
                summary: probe.summary || 'Watchdog 核查发现该步骤已完成',
              })
              continue
            }
            if (probe.status === 'failed') {
              await onWorkerTaskUpdate({
                taskId: step.boundTaskId,
                sessionId: step.targetSessionId,
                status: 'error',
                error: probe.error || 'watchdog-detected-worker-failure',
              })
              continue
            }
            persist()
          } catch {
            /* keep waiting until next tick */
          }
        }
      }
    }
    return actionsTaken
  }

  recoverOnBoot()

  let watchdogTimer: ReturnType<typeof setInterval> | null = null
  const intervalMs = options.watchdogIntervalMs ?? 5000
  if (intervalMs > 0) {
    watchdogTimer = setInterval(() => {
      void runWatchdogTick().catch(() => {})
    }, intervalMs)
    if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref()
  }

  return {
    createGoal(input: CreateReactGoalInput): StoredGoalRecord {
      seq += 1
      const ts = nowFn()
      const goalId = input.goalId || `goal-${ts}-${seq}`
      const maxSteps = Math.max(1, Math.min(maxStepsCap, input.maxSteps ?? DEFAULT_MAX_REACT_STEPS))
      const maxReactIterations = Math.max(
        1,
        Math.min(HARD_MAX_REACT_ITERATIONS, input.maxReactIterations ?? DEFAULT_MAX_REACT_ITERATIONS),
      )
      const normalizedSteps: StoredGoalStep[] = (input.steps || []).slice(0, maxSteps).map((s, idx) => ({
        stepId: `step-${ts}-${seq}-${idx + 1}`,
        index: idx,
        kind: s.kind ?? 'worker-session',
        title: String(s.title || `Step ${idx + 1}`).slice(0, 128),
        prompt: String(s.prompt || input.objective || '').slice(0, 2000),
        targetSessionId: s.targetSessionId ?? null,
        targetWorkspaceId: s.targetWorkspaceId ?? input.workspaceId ?? null,
        ...(s.isolateSession ? { isolateSession: true } : {}),
        boundTaskId: null,
        status: 'pending',
        retryCount: 0,
        nextRetryAt: null,
        resultSummary: null,
        evidence: [],
        startedAt: null,
        completedAt: null,
        error: null,
      }))

      const goal: StoredGoalRecord = {
        goalId,
        title: String(input.title || 'Multi-step Goal').slice(0, 160),
        objective: String(input.objective || input.title || '').slice(0, 1024),
        source: input.source ?? 'user',
        workspaceId: input.workspaceId ?? null,
        status: 'queued',
        currentStepIndex: 0,
        maxSteps,
        reactIteration: 0,
        maxReactIterations,
        retryCount: 0,
        maxTransientRetries: defaultRetries,
        lastHeartbeatAt: ts,
        stallTimeoutMs: Math.max(500, input.stallTimeoutMs ?? defaultStallTimeoutMs),
        recoveryNote: null,
        needsRestartVerification: false,
        reportingPreference: input.reportingPreference ?? 'default',
        reportingNote: typeof input.reportingNote === 'string' && input.reportingNote.trim() ? input.reportingNote.trim().slice(0, 240) : null,
        reusePolicy: input.reusePolicy === 'isolated' ? 'isolated' : 'reuse-first',
        activeWorkerSessionId: normalizedSteps.find((s) => s.targetSessionId)?.targetSessionId ?? null,
        linkedSessions: [],
        lastReceipt: {
          ok: true,
          kind: 'plan-created',
          planId: goalId,
          detail: `Stored Work persisted with ${normalizedSteps.length} step(s)`,
          at: ts,
        },
        createdAt: ts,
        updatedAt: ts,
        finalSummary: null,
        steps: normalizedSteps,
        trace: [
          {
            seq: 1,
            phase: 'created',
            stepId: null,
            summary: `Stored Work created with ${normalizedSteps.length} step(s): ${String(input.title || '').slice(0, 120)}`,
            at: ts,
          },
        ],
      }

      goals.set(goalId, goal)
      /* Write-Before-Execute: persist synchronously BEFORE starting async step execution! */
      persist()
      emitUpdate(goal, { kind: 'created', shouldNotifyUser: false })
      queueMicrotask(() => {
        void scheduleStepExecution(goalId)
      })
      return cloneGoal(goal)
    },
    listGoals(): readonly StoredGoalRecord[] {
      return [...goals.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(cloneGoal)
    },
    getGoal(goalId: Id): StoredGoalRecord | null {
      const g = goals.get(goalId)
      return g ? cloneGoal(g) : null
    },
    cancelGoal(goalId: Id, reason = 'cancelled-by-request'): StoredGoalRecord | null {
      const g = goals.get(goalId)
      if (!g) return null
      const ts = nowFn()
      const wasTerminal = isTerminalStatus(g.status)
      if (!wasTerminal) {
        g.status = 'cancelled'
        g.finalSummary = reason
        g.needsRestartVerification = false
        g.updatedAt = ts
      }
      const stepsConverged = convergeTerminalSteps(g, g.status, reason, ts)
      if (!wasTerminal || stepsConverged) {
        appendTrace(g, 'cancelled', reason)
        persist()
        if (!wasTerminal) {
          emitUpdate(g, { kind: 'cancelled', shouldNotifyUser: false, message: reason })
        }
      }
      return cloneGoal(g)
    },
    removeGoal(goalId: Id): boolean {
      const deleted = goals.delete(goalId)
      if (deleted) persist()
      return deleted
    },
    clearFinishedGoals(): { readonly clearedCount: number; readonly clearedGoalIds: readonly Id[] } {
      const cleared: Id[] = []
      for (const [id, g] of [...goals.entries()]) {
        if (isTerminalStatus(g.status)) {
          goals.delete(id)
          cleared.push(id)
        }
      }
      if (cleared.length > 0) persist()
      return Object.freeze({ clearedCount: cleared.length, clearedGoalIds: Object.freeze(cleared) })
    },
    sweepZombieGoals(activeSessionIds?: ReadonlySet<string>): { readonly sweptCount: number; readonly sweptGoalIds: readonly Id[] } {
      const ts = nowFn()
      const swept: Id[] = []
      let mutated = false
      for (const g of goals.values()) {
        if (isTerminalStatus(g.status)) {
          if (convergeTerminalSteps(g, g.status, g.finalSummary || 'zombie-step-converged', ts)) {
            g.updatedAt = ts
            swept.push(g.goalId)
            mutated = true
          }
          continue
        }
        const linked = [
          ...(g.activeWorkerSessionId ? [g.activeWorkerSessionId] : []),
          ...(Array.isArray(g.linkedSessions) ? g.linkedSessions : []),
        ]
        const anySessionAlive = activeSessionIds
          ? linked.some((sid) => activeSessionIds.has(sid))
          : false
        const ageMs = ts - (g.lastHeartbeatAt || g.updatedAt || g.createdAt)
        const isStale = g.needsRestartVerification || ageMs > Math.max(g.stallTimeoutMs, 60_000)
        if (!anySessionAlive && (isStale || (activeSessionIds !== undefined && linked.length > 0))) {
          const allDone = g.steps.length > 0 && g.steps.every((s) => s.status === 'completed')
          g.status = allDone ? 'completed' : 'cancelled'
          g.needsRestartVerification = false
          g.finalSummary =
            g.finalSummary ||
            (allDone
              ? '历史计划步骤已全部完成（启动期自动收敛）'
              : '底层关联会话已停止或不存在，已由启动期僵尸清扫自动收敛为终态')
          g.updatedAt = ts
          convergeTerminalSteps(g, g.status, g.finalSummary, ts)
          appendTrace(g, g.status === 'completed' ? 'completed' : 'cancelled', g.finalSummary)
          swept.push(g.goalId)
          mutated = true
        }
      }
      if (mutated) persist()
      return Object.freeze({ sweptCount: swept.length, sweptGoalIds: Object.freeze(swept) })
    },
    updateGoalPolicy(
      goalId: Id,
      patch: { readonly reportingPreference?: ReactReportingPreference; readonly reportingNote?: string | null },
    ): StoredGoalRecord | null {
      const g = goals.get(goalId)
      if (!g) return null
      if (patch.reportingPreference) g.reportingPreference = patch.reportingPreference
      if (patch.reportingNote !== undefined) {
        g.reportingNote = typeof patch.reportingNote === 'string' && patch.reportingNote.trim() ? patch.reportingNote.trim().slice(0, 240) : null
      }
      g.updatedAt = nowFn()
      appendTrace(g, 'think', `Updated reportingPreference=${g.reportingPreference}${g.reportingNote ? ` (${g.reportingNote})` : ''}`)
      persist()
      emitUpdate(g, { kind: 'policy-updated', shouldNotifyUser: false })
      return cloneGoal(g)
    },
    onWorkerTaskUpdate,
    verifyAndResumeGoal,
    runWatchdogTick,
    dispose(): void {
      disposed = true
      if (watchdogTimer !== null) {
        clearInterval(watchdogTimer)
        watchdogTimer = null
      }
    },
  }
}
