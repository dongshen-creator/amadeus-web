/* Milestone 1.5: Three-Tier Autonomous Session Recovery Controller & RetryHealth projection
 * aligned with dsh-superagent (TRANSIENT_TRIES=3, PASSING transient classifier, RetryHealth).
 *
 * Tiers:
 * - Tier 1: Same-model bounded exponential backoff reconnect & side-effect-safe breakpoint resume.
 * - Tier 2: Hot model failover strictly inside the R-5 authorized model pool (selectModel / configureDshSession).
 * - Tier 3: Final safe fallback — atomic persistence (toolsLocked=false), honest user reply, zero hung locks.
 * - R-5 User Cancel Immunity: Explicit user barge-in / cancel({ kind: 'user' }) NEVER triggers auto-recovery.
 */

export interface AuthorizedModelRef {
  readonly provider: string
  readonly model: string
}

export type SessionFailureKind = 'user-cancelled' | 'transient' | 'model-unavailable' | 'fatal'

export interface ClassifiedSessionFailure {
  readonly kind: SessionFailureKind
  readonly recoverable: boolean
  readonly directFailover: boolean
  readonly rateLimited?: boolean
  readonly status: number | null
  readonly code: string | null
  readonly message: string
}

export interface ModelFailoverEvent {
  readonly failoverId: string
  readonly sessionId: string
  readonly from: string
  readonly to: string
  readonly reason: string
  readonly at: number
}

export interface SessionRecoveryStatus {
  readonly sessionId: string
  readonly state: 'healthy' | 'recovering' | 'failed'
  readonly tier: 0 | 1 | 2 | 3
  readonly attempt: number
  readonly maxAttempts: number
  readonly currentModel: string | null
  readonly attemptedModels: readonly string[]
  readonly lastReason: string | null
  readonly sinceAt: number
  readonly updatedAt: number
}

export interface SessionRecoveryHealthSnapshot {
  readonly ok: boolean
  readonly activeRecoveries: number
  readonly failedCount: number
  readonly sessions: readonly SessionRecoveryStatus[]
  readonly recentFailovers: readonly ModelFailoverEvent[]
  readonly updatedAt: number
}

export interface RecoveryAttemptContext {
  readonly tier: 0 | 1 | 2
  readonly attempt: number
  readonly model: AuthorizedModelRef | null
  readonly isResume: boolean
  readonly resumeHint: string | null
}

export interface RecoveryAttemptRecord {
  readonly tier: 0 | 1 | 2
  readonly attempt: number
  readonly model: string | null
  readonly ok: boolean
  readonly failureKind?: SessionFailureKind
  readonly error?: string
  readonly at: number
}

export interface Tier3ExhaustedReport {
  readonly sessionId: string
  readonly workId: string | null
  readonly title: string
  readonly inputText: string
  readonly tier1Attempts: number
  readonly failovers: readonly ModelFailoverEvent[]
  readonly attemptedModels: readonly string[]
  readonly failureChain: readonly RecoveryAttemptRecord[]
  readonly lastError: string
  readonly fallbackMessage: string
  readonly at: number
}

export interface ExecuteWithRecoveryOptions<T> {
  readonly sessionId: string
  readonly workId?: string | null
  readonly title?: string
  readonly inputText?: string
  readonly initialModel?: AuthorizedModelRef | null
  readonly authorizedModels?: readonly AuthorizedModelRef[]
  readonly maxTier1Retries?: number
  readonly tier1BackoffMs?: readonly number[]
  readonly maxTier2Failovers?: number
  /** When true, caller/model explicitly owns retry/switch strategy -> fallback auto-failover stays out of the way. */
  readonly hasExplicitStrategy?: boolean
  readonly isUserCancelled?: () => boolean
  readonly isProviderRateLimited?: (provider: string) => boolean
  readonly runAttempt: (ctx: RecoveryAttemptContext) => Promise<T>
  readonly reconnectSession?: () => Promise<void> | void
  readonly switchModel?: (
    nextModel: AuthorizedModelRef,
    prevModel: AuthorizedModelRef | null,
    reason: string,
  ) => Promise<boolean> | boolean
  readonly onFailover?: (ev: ModelFailoverEvent) => void
  readonly onTier3Persist?: (report: Tier3ExhaustedReport) => Promise<void> | void
}

export interface ExecuteWithRecoveryResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly recovered: boolean
  readonly userCancelled: boolean
  readonly exhausted: boolean
  readonly tierUsed: 0 | 1 | 2 | 3
  readonly finalModel: AuthorizedModelRef | null
  readonly tier1Attempts: number
  readonly failovers: readonly ModelFailoverEvent[]
  readonly failureChain: readonly RecoveryAttemptRecord[]
  readonly lastError: string | null
  readonly fallbackMessage: string | null
}

export interface SessionRetryEvent {
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly data?: unknown
}

export interface SessionRecoveryControllerOptions {
  readonly maxTier1Retries?: number
  readonly tier1BackoffMs?: readonly number[]
  readonly maxTier2Failovers?: number
  readonly maxFailoverHistory?: number
  readonly isProviderRateLimited?: (provider: string) => boolean
  readonly onHealthChange?: (snapshot: SessionRecoveryHealthSnapshot) => void
  readonly now?: () => number
}

export interface SessionRecoveryController {
  executeWithRecovery<T>(opts: ExecuteWithRecoveryOptions<T>): Promise<ExecuteWithRecoveryResult<T>>
  observeSessionEvent(sessionId: string, event: SessionRetryEvent): void
  recordExternalFailover(input: {
    readonly sessionId: string
    readonly from: string
    readonly to: string
    readonly reason: string
    readonly at?: number
  }): ModelFailoverEvent
  clearSession(sessionId: string): void
  getSessionStatus(sessionId: string): SessionRecoveryStatus | null
  getHealthSnapshot(): SessionRecoveryHealthSnapshot
  onHealthChange(listener: (snapshot: SessionRecoveryHealthSnapshot) => void): () => void
  dispose(): void
}

export const DEFAULT_TRANSIENT_TRIES = 3
export const DEFAULT_TIER1_BACKOFF_MS: readonly number[] = Object.freeze([1500, 4000, 10000])
export const DEFAULT_MAX_TIER2_FAILOVERS = 2

export const SIDE_EFFECT_SAFE_RESUME_HINT =
  '上一次会话回合因瞬态连接或模型服务故障中断；请先核查已有进展后从断点续跑，严禁盲目重放已完成的外发或写入副作用。'

const USER_CANCEL_RE =
  /(?:barge-?in|cancelled by user|user-?cancel|arbitrated-interrupt|client-disconnected|aborted by user)/i

const NON_RECOVERABLE_IDLE_TIMEOUT_RE =
  /(?:ROUTER_WHEN_IDLE_TIMEOUT|whenIdle[\s_-]*timeout|router[\s_-]*idle[\s_-]*timeout)/i

const RATE_LIMIT_RE =
  /(?:\b429\b|rate[\s_-]*limit|too many requests|超出请求限流|请求限流|requests per minute|tokens per minute|quota[\s_-]*limit)/i

const TRANSIENT_FAILURE_RE = new RegExp(
  [
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'ENOTFOUND',
    'EPIPE',
    'UND_ERR',
    'socket hang up',
    'fetch failed',
    'network error',
    'overloaded',
    'rate limit',
    'too many requests',
    'service unavailable',
    'gateway timeout',
    'bad gateway',
    'stream disconnected',
    'stream closed',
    'connection reset',
    'connection closed',
    'other side closed',
    'agent.*disposed',
    'handle.*lost',
    '\\b(?:408|429|50[0-4])\\b',
  ].join('|'),
  'i',
)

const MODEL_UNAVAILABLE_RE = new RegExp(
  [
    'model[_\\s-]*not[_\\s-]*found',
    'model[_\\s-]*unavailable',
    'model[_\\s-]*offline',
    'invalid[_\\s-]*model',
    'unsupported[_\\s-]*model',
    'provider[_\\s-]*unavailable',
    'provider[_\\s-]*down',
    'budget[_\\s-]*exceeded',
    'budget has been exceeded',
    'quota[_\\s-]*exceeded',
    'insufficient[_\\s-]*quota',
    'unauthorized',
    'forbidden',
    'authentication[_\\s-]*failed',
    'invalid[_\\s-]*api[_\\s-]*key',
    '\\b(?:401|403|404|410)\\b',
  ].join('|'),
  'i',
)

export function formatModelKey(ref: AuthorizedModelRef | null | undefined): string | null {
  if (!ref) return null
  const p = typeof ref.provider === 'string' ? ref.provider.trim() : ''
  const m = typeof ref.model === 'string' ? ref.model.trim() : ''
  if (!p || !m) return null
  return `${p}/${m}`
}

export function classifySessionFailure(
  error: unknown,
  opts: { readonly userCancelled?: boolean; readonly cancelCauseKind?: string } = {},
): ClassifiedSessionFailure {
  const errObj = error && typeof error === 'object' ? (error as Record<string, unknown>) : null
  const rawStatus = errObj ? Number(errObj['status'] ?? errObj['statusCode']) : NaN
  const status = Number.isFinite(rawStatus) && rawStatus > 0 ? Math.floor(rawStatus) : null
  const code = typeof errObj?.['code'] === 'string' && errObj['code'].trim() ? errObj['code'].trim() : null
  const baseMsg =
    error instanceof Error
      ? `${error.name}: ${error.message}${code ? ` (${code})` : ''}`
      : typeof error === 'string'
        ? error
        : errObj && typeof errObj['message'] === 'string'
          ? String(errObj['message'])
          : String(error ?? 'unknown error')
  const message = baseMsg.trim().slice(0, 400) || 'unknown error'

  if (opts.userCancelled || opts.cancelCauseKind === 'user' || USER_CANCEL_RE.test(message)) {
    return Object.freeze({
      kind: 'user-cancelled',
      recoverable: false,
      directFailover: false,
      status,
      code,
      message,
    })
  }

  /* Pure whenIdle wait timeout while a turn is still busy is NOT a transient network fault —
   * NEVER auto-inject [断点续跑] or loop recovery on idle wait timeouts! */
  if (NON_RECOVERABLE_IDLE_TIMEOUT_RE.test(`${code ?? ''} ${message}`)) {
    return Object.freeze({
      kind: 'fatal',
      recoverable: false,
      directFailover: false,
      status,
      code,
      message,
    })
  }

  /* HTTP 401/403/404/410 or explicit model/provider/quota unavailability -> immediate Tier 2 failover. */
  if (
    (status !== null && [401, 403, 404, 410].includes(status)) ||
    MODEL_UNAVAILABLE_RE.test(`${code ?? ''} ${message}`)
  ) {
    return Object.freeze({
      kind: 'model-unavailable',
      recoverable: true,
      directFailover: true,
      status,
      code,
      message,
    })
  }

  /* HTTP 429 / rate-limit -> fast Tier-2 cross-provider failover when a healthy authorized alternative exists
   * (zero wasted same-model retries against a throttled endpoint; falls back to Tier-1 only if pool has no alternative). */
  if (status === 429 || RATE_LIMIT_RE.test(`${code ?? ''} ${message}`)) {
    return Object.freeze({
      kind: 'transient',
      recoverable: true,
      directFailover: true,
      rateLimited: true,
      status: status ?? 429,
      code,
      message,
    })
  }

  /* HTTP 408/500-504 or dsh-superagent PASSING network/overloaded/handle errors -> Tier 1 transient retry. */
  if (
    (status !== null && (status === 408 || (status >= 500 && status <= 504))) ||
    TRANSIENT_FAILURE_RE.test(`${code ?? ''} ${message}`)
  ) {
    return Object.freeze({
      kind: 'transient',
      recoverable: true,
      directFailover: false,
      rateLimited: false,
      status,
      code,
      message,
    })
  }

  return Object.freeze({
    kind: 'fatal',
    recoverable: false,
    directFailover: false,
    status,
    code,
    message,
  })
}

/**
 * R-5 Mechanical Authorized Model Pool Selector:
 * Strictly picks ONLY from `authorizedPool` (user-configured or host-ready allowed models)
 * and skips the currently failing model plus any already-tried models.
 */
export function selectNextAuthorizedModel(input: {
  readonly currentModel: AuthorizedModelRef | null
  readonly triedKeys: ReadonlySet<string>
  readonly authorizedPool: readonly AuthorizedModelRef[]
  readonly isProviderRateLimited?: (provider: string) => boolean
}): AuthorizedModelRef | null {
  const curKey = formatModelKey(input.currentModel)?.toLowerCase() ?? ''
  const seen = new Set<string>()
  const eligible: AuthorizedModelRef[] = []
  for (const item of input.authorizedPool) {
    const key = formatModelKey(item)
    if (!key) continue
    const lower = key.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    if (lower === curKey) continue
    if (input.triedKeys.has(lower)) continue
    eligible.push(Object.freeze({ provider: item.provider.trim(), model: item.model.trim() }))
  }
  if (eligible.length === 0) return null
  const curProvider = input.currentModel?.provider ? input.currentModel.provider.trim().toLowerCase() : ''
  const isLimited = (prov: string): boolean =>
    typeof input.isProviderRateLimited === 'function' ? Boolean(input.isProviderRateLimited(prov)) : false

  /* 1. Strongly prefer a DIFFERENT provider that is NOT rate-limited (avoids bouncing inside one throttled provider). */
  if (curProvider) {
    const crossHealthy = eligible.find((c) => c.provider.toLowerCase() !== curProvider && !isLimited(c.provider))
    if (crossHealthy) return crossHealthy
  }
  /* 2. Next prefer any unthrottled provider in the R-5 authorized pool. */
  const unthrottled = eligible.find((c) => !isLimited(c.provider))
  if (unthrottled) return unthrottled
  /* 3. Prefer different provider even if others are cooling, else first eligible. */
  if (curProvider) {
    const crossAny = eligible.find((c) => c.provider.toLowerCase() !== curProvider)
    if (crossAny) return crossAny
  }
  return eligible[0] ?? null
}

export interface ProviderSpreadInput {
  readonly explicitModel?: AuthorizedModelRef | null
  readonly explicitStrategy?: boolean
  readonly preferredModel?: AuthorizedModelRef | null
  readonly authorizedPool: readonly AuthorizedModelRef[]
  readonly activeProviders: readonly string[]
  readonly isProviderRateLimited?: (provider: string) => boolean
}

export interface ProviderSpreadResult {
  readonly model: AuthorizedModelRef | null
  readonly reason: 'explicit-preserved' | 'spread-different-provider' | 'least-loaded-healthy' | 'fallback-preferred' | 'none'
}

/**
 * Policy-free fallback parallel provider spreader (Step 2):
 * NEVER overrides an explicit provider/model or custom strategy.
 * When no explicit model/strategy is specified, prefers an authorized healthy model
 * from a provider NOT currently occupied by active sessions (router + running workers)
 * to avoid piling concurrent sessions onto a single rate-limited provider.
 */
export function selectSpreadAuthorizedModel(input: ProviderSpreadInput): ProviderSpreadResult {
  if (input.explicitModel && formatModelKey(input.explicitModel)) {
    return Object.freeze({
      model: Object.freeze({
        provider: input.explicitModel.provider.trim(),
        model: input.explicitModel.model.trim(),
      }),
      reason: 'explicit-preserved',
    })
  }
  if (input.explicitStrategy === true) {
    const pref = input.preferredModel && formatModelKey(input.preferredModel)
      ? Object.freeze({ provider: input.preferredModel.provider.trim(), model: input.preferredModel.model.trim() })
      : null
    return Object.freeze({ model: pref, reason: 'explicit-preserved' })
  }

  const seen = new Set<string>()
  const pool: AuthorizedModelRef[] = []
  for (const item of input.authorizedPool) {
    const key = formatModelKey(item)
    if (!key) continue
    const lower = key.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    pool.push(Object.freeze({ provider: item.provider.trim(), model: item.model.trim() }))
  }
  if (pool.length === 0) {
    const pref = input.preferredModel && formatModelKey(input.preferredModel)
      ? Object.freeze({ provider: input.preferredModel.provider.trim(), model: input.preferredModel.model.trim() })
      : null
    return Object.freeze({ model: pref, reason: pref ? 'fallback-preferred' : 'none' })
  }

  const loadByProvider = new Map<string, number>()
  for (const rawProv of input.activeProviders) {
    const p = typeof rawProv === 'string' ? rawProv.trim().toLowerCase() : ''
    if (!p) continue
    loadByProvider.set(p, (loadByProvider.get(p) ?? 0) + 1)
  }
  const isLimited = (prov: string): boolean =>
    typeof input.isProviderRateLimited === 'function' ? Boolean(input.isProviderRateLimited(prov)) : false

  const healthy = pool.filter((c) => !isLimited(c.provider))
  const candidates = healthy.length > 0 ? healthy : pool

  /* 1. Strongly prefer a healthy provider with ZERO active occupancy (spread away from active router/workers). */
  const zeroLoad = candidates.find((c) => (loadByProvider.get(c.provider.toLowerCase()) ?? 0) === 0)
  if (zeroLoad && healthy.length > 0) {
    return Object.freeze({ model: zeroLoad, reason: 'spread-different-provider' })
  }

  /* 2. Otherwise choose the candidate on the least-loaded healthy provider. */
  let best = candidates[0]!
  let bestLoad = loadByProvider.get(best.provider.toLowerCase()) ?? 0
  for (let i = 1; i < candidates.length; i += 1) {
    const cand = candidates[i]!
    const load = loadByProvider.get(cand.provider.toLowerCase()) ?? 0
    if (load < bestLoad) {
      best = cand
      bestLoad = load
    }
  }
  if (healthy.length > 0) {
    return Object.freeze({ model: best, reason: 'least-loaded-healthy' })
  }
  const pref = input.preferredModel && formatModelKey(input.preferredModel)
    ? Object.freeze({ provider: input.preferredModel.provider.trim(), model: input.preferredModel.model.trim() })
    : best
  return Object.freeze({ model: pref, reason: 'fallback-preferred' })
}

function abortableDelay(ms: number, isCancelled: () => boolean, timers: Set<ReturnType<typeof setTimeout>>): Promise<void> {
  if (ms <= 0 || isCancelled()) return Promise.resolve()
  return new Promise((resolve) => {
    const stepMs = Math.min(ms, 25)
    const started = Date.now()
    let tm: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (tm) {
        clearTimeout(tm)
        timers.delete(tm)
        tm = null
      }
      resolve()
    }
    const tick = () => {
      if (tm) {
        timers.delete(tm)
        tm = null
      }
      if (isCancelled() || Date.now() - started >= ms) {
        finish()
        return
      }
      const rem = Math.max(1, ms - (Date.now() - started))
      tm = setTimeout(tick, Math.min(stepMs, rem))
      timers.add(tm)
    }
    tm = setTimeout(tick, Math.min(stepMs, ms))
    timers.add(tm)
  })
}

export function createSessionRecoveryController(
  options: SessionRecoveryControllerOptions = {},
): SessionRecoveryController {
  const defaultTier1Retries = Math.max(0, Math.min(5, options.maxTier1Retries ?? DEFAULT_TRANSIENT_TRIES))
  const defaultTier1Backoff =
    Array.isArray(options.tier1BackoffMs) && options.tier1BackoffMs.length > 0
      ? options.tier1BackoffMs.map((n) => Math.max(0, Number(n) || 0))
      : [...DEFAULT_TIER1_BACKOFF_MS]
  const defaultTier2Failovers = Math.max(0, Math.min(5, options.maxTier2Failovers ?? DEFAULT_MAX_TIER2_FAILOVERS))
  const maxFailoverHistory = Math.max(8, Math.min(64, options.maxFailoverHistory ?? 24))
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const sessions = new Map<string, SessionRecoveryStatus>()
  const recentFailovers: ModelFailoverEvent[] = []
  const listeners = new Set<(snapshot: SessionRecoveryHealthSnapshot) => void>()
  const activeTimers = new Set<ReturnType<typeof setTimeout>>()
  if (typeof options.onHealthChange === 'function') listeners.add(options.onHealthChange)
  let failoverSeq = 0
  let disposed = false
  let updatedAt = now()

  const buildSnapshot = (): SessionRecoveryHealthSnapshot => {
    const list = [...sessions.values()].sort((a, b) => a.sinceAt - b.sinceAt)
    const activeRecoveries = list.filter((s) => s.state === 'recovering').length
    const failedCount = list.filter((s) => s.state === 'failed').length
    return Object.freeze({
      ok: activeRecoveries === 0 && failedCount === 0,
      activeRecoveries,
      failedCount,
      sessions: Object.freeze(list),
      recentFailovers: Object.freeze([...recentFailovers]),
      updatedAt,
    })
  }

  const emitHealth = (): void => {
    if (disposed) return
    updatedAt = now()
    const snap = buildSnapshot()
    for (const fn of [...listeners]) {
      try {
        fn(snap)
      } catch {
        /* isolate listener error */
      }
    }
  }

  const updateSessionState = (status: SessionRecoveryStatus): void => {
    sessions.set(status.sessionId, Object.freeze({ ...status, attemptedModels: Object.freeze([...status.attemptedModels]) }))
    emitHealth()
  }

  const clearSession = (sessionId: string): void => {
    const sid = String(sessionId || '').trim()
    if (!sid) return
    if (sessions.delete(sid)) {
      emitHealth()
    }
  }

  return {
    clearSession,

    recordExternalFailover(input) {
      failoverSeq += 1
      const ts = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : now()
      const ev: ModelFailoverEvent = Object.freeze({
        failoverId: `fo-ext-${ts}-${failoverSeq}`,
        sessionId: String(input.sessionId || 'amadeus-router-main').trim(),
        from: String(input.from || 'default').trim(),
        to: String(input.to || 'unknown').trim(),
        reason: String(input.reason || 'rate-limit-failover').slice(0, 180),
        at: ts,
      })
      recentFailovers.push(ev)
      while (recentFailovers.length > maxFailoverHistory) recentFailovers.shift()
      emitHealth()
      return ev
    },

    getSessionStatus(sessionId: string): SessionRecoveryStatus | null {
      return sessions.get(String(sessionId || '').trim()) ?? null
    },

    getHealthSnapshot(): SessionRecoveryHealthSnapshot {
      return buildSnapshot()
    },

    onHealthChange(listener: (snapshot: SessionRecoveryHealthSnapshot) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    observeSessionEvent(sessionId: string, event: SessionRetryEvent): void {
      if (disposed || !event || typeof event.type !== 'string') return
      const sid = String(sessionId || '').trim()
      if (!sid) return
      const ts = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : now()
      if (event.type === 'assistant/message' || event.type === 'turn/end') {
        clearSession(sid)
        return
      }
      if (event.type === 'llm/retry' || event.type === 'llm/retry-started') {
        const data = event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : {}
        const attemptNum = typeof data['retry'] === 'number' && data['retry'] >= 1 ? Math.floor(data['retry']) : 1
        const provider = typeof data['provider'] === 'string' && data['provider'].trim() ? data['provider'].trim() : 'unknown'
        const prev = sessions.get(sid)
        const failureText =
          data['failure'] && typeof data['failure'] === 'object' && typeof (data['failure'] as Record<string, unknown>)['message'] === 'string'
            ? String((data['failure'] as Record<string, unknown>)['message']).slice(0, 180)
            : 'llm/retry'
        updateSessionState({
          sessionId: sid,
          state: 'recovering',
          tier: 1,
          attempt: attemptNum,
          maxAttempts: defaultTier1Retries,
          currentModel: prev?.currentModel ?? provider,
          attemptedModels: prev?.attemptedModels ?? [provider],
          lastReason: failureText,
          sinceAt: prev?.sinceAt ?? ts,
          updatedAt: ts,
        })
      }
    },

    async executeWithRecovery<T>(opts: ExecuteWithRecoveryOptions<T>): Promise<ExecuteWithRecoveryResult<T>> {
      const sid = String(opts.sessionId || '').trim() || 'amadeus-session'
      const maxTier1 = typeof opts.maxTier1Retries === 'number' ? Math.max(0, opts.maxTier1Retries) : defaultTier1Retries
      const backoffList =
        Array.isArray(opts.tier1BackoffMs) && opts.tier1BackoffMs.length > 0
          ? opts.tier1BackoffMs
          : defaultTier1Backoff
      const maxTier2 = typeof opts.maxTier2Failovers === 'number' ? Math.max(0, opts.maxTier2Failovers) : defaultTier2Failovers
      const authorizedPool = Array.isArray(opts.authorizedModels) ? opts.authorizedModels : []
      const isCancelled = () => disposed || Boolean(opts.isUserCancelled?.())

      let activeModel: AuthorizedModelRef | null = opts.initialModel ?? null
      const triedKeys = new Set<string>()
      const attemptedModels: string[] = []
      const initKey = formatModelKey(activeModel)
      if (initKey) {
        triedKeys.add(initKey.toLowerCase())
        attemptedModels.push(initKey)
      }

      const failovers: ModelFailoverEvent[] = []
      const failureChain: RecoveryAttemptRecord[] = []
      let tier1Attempts = 0
      let lastFailure: ClassifiedSessionFailure | null = null
      const startedAt = now()

      /* Attempt 0: Initial normal execution. */
      try {
        const val = await opts.runAttempt({
          tier: 0,
          attempt: 0,
          model: activeModel,
          isResume: false,
          resumeHint: null,
        })
        clearSession(sid)
        return Object.freeze({
          ok: true,
          value: val,
          recovered: false,
          userCancelled: false,
          exhausted: false,
          tierUsed: 0,
          finalModel: activeModel,
          tier1Attempts: 0,
          failovers: Object.freeze([]),
          failureChain: Object.freeze([]),
          lastError: null,
          fallbackMessage: null,
        })
      } catch (err) {
        const cls = classifySessionFailure(err, { userCancelled: isCancelled() })
        lastFailure = cls
        failureChain.push({
          tier: 0,
          attempt: 0,
          model: formatModelKey(activeModel),
          ok: false,
          failureKind: cls.kind,
          error: cls.message,
          at: now(),
        })
        if (cls.kind === 'user-cancelled' || isCancelled()) {
          clearSession(sid)
          return Object.freeze({
            ok: false,
            recovered: false,
            userCancelled: true,
            exhausted: false,
            tierUsed: 0,
            finalModel: activeModel,
            tier1Attempts: 0,
            failovers: Object.freeze([]),
            failureChain: Object.freeze(failureChain),
            lastError: cls.message,
            fallbackMessage: null,
          })
        }
        /* Iron law (Step 2): when caller/model explicitly manages model switching strategy, fallback auto-recovery stays hands-off. */
        if (opts.hasExplicitStrategy === true) {
          clearSession(sid)
          return Object.freeze({
            ok: false,
            recovered: false,
            userCancelled: false,
            exhausted: false,
            tierUsed: 0,
            finalModel: activeModel,
            tier1Attempts: 0,
            failovers: Object.freeze([]),
            failureChain: Object.freeze(failureChain),
            lastError: cls.message,
            fallbackMessage: null,
          })
        }
      }

      /* Tier 1 (Step 2 policy-free fallback):
       * On 429 / transient interruption when another healthy authorized provider is available:
       *   1st retry -> try the SAME current model ONCE (absorbs transient network/rate jitter).
       *   If that retry STILL fails -> immediately exit Tier 1 and switch to a DIFFERENT healthy provider (Tier 2).
       * When no healthy Tier 2 alternative exists (single-model pool), use bounded maxTier1 retries. */
      const hasHealthyTier2Alternative = (): boolean => {
        if (maxTier2 <= 0 || authorizedPool.length === 0) return false
        const alt = selectNextAuthorizedModel({
          currentModel: activeModel,
          triedKeys,
          authorizedPool,
          isProviderRateLimited: opts.isProviderRateLimited ?? options.isProviderRateLimited,
        })
        if (!alt) return false
        const checkLimited = opts.isProviderRateLimited ?? options.isProviderRateLimited
        return typeof checkLimited === 'function' ? !checkLimited(alt.provider) : true
      }
      while (
        lastFailure &&
        lastFailure.kind === 'transient' &&
        !(lastFailure.directFailover && tier1Attempts >= 1 && hasHealthyTier2Alternative()) &&
        tier1Attempts < (hasHealthyTier2Alternative() && lastFailure.directFailover ? Math.min(maxTier1, 1) : maxTier1) &&
        !isCancelled()
      ) {
        tier1Attempts += 1
        const waitMs = backoffList[Math.min(tier1Attempts - 1, backoffList.length - 1)] ?? 1500
        updateSessionState({
          sessionId: sid,
          state: 'recovering',
          tier: 1,
          attempt: tier1Attempts,
          maxAttempts: maxTier1,
          currentModel: formatModelKey(activeModel),
          attemptedModels,
          lastReason: lastFailure.message,
          sinceAt: startedAt,
          updatedAt: now(),
        })
        await abortableDelay(waitMs, isCancelled, activeTimers)
        if (isCancelled()) {
          clearSession(sid)
          return Object.freeze({
            ok: false,
            recovered: false,
            userCancelled: true,
            exhausted: false,
            tierUsed: 1,
            finalModel: activeModel,
            tier1Attempts,
            failovers: Object.freeze(failovers),
            failureChain: Object.freeze(failureChain),
            lastError: 'user-cancelled-during-backoff',
            fallbackMessage: null,
          })
        }
        try {
          if (typeof opts.reconnectSession === 'function') {
            await opts.reconnectSession()
          }
          const val = await opts.runAttempt({
            tier: 1,
            attempt: tier1Attempts,
            model: activeModel,
            isResume: true,
            resumeHint: SIDE_EFFECT_SAFE_RESUME_HINT,
          })
          clearSession(sid)
          return Object.freeze({
            ok: true,
            value: val,
            recovered: true,
            userCancelled: false,
            exhausted: false,
            tierUsed: 1,
            finalModel: activeModel,
            tier1Attempts,
            failovers: Object.freeze(failovers),
            failureChain: Object.freeze(failureChain),
            lastError: null,
            fallbackMessage: null,
          })
        } catch (err) {
          const cls = classifySessionFailure(err, { userCancelled: isCancelled() })
          lastFailure = cls
          failureChain.push({
            tier: 1,
            attempt: tier1Attempts,
            model: formatModelKey(activeModel),
            ok: false,
            failureKind: cls.kind,
            error: cls.message,
            at: now(),
          })
          if (cls.kind === 'user-cancelled' || isCancelled()) {
            clearSession(sid)
            return Object.freeze({
              ok: false,
              recovered: false,
              userCancelled: true,
              exhausted: false,
              tierUsed: 1,
              finalModel: activeModel,
              tier1Attempts,
              failovers: Object.freeze(failovers),
              failureChain: Object.freeze(failureChain),
              lastError: cls.message,
              fallbackMessage: null,
            })
          }
        }
      }

      /* Tier 2: Hot model failover strictly inside the R-5 authorized model pool. */
      if (lastFailure && lastFailure.recoverable && maxTier2 > 0 && authorizedPool.length > 0 && !isCancelled()) {
        for (let failoverIdx = 1; failoverIdx <= maxTier2; failoverIdx += 1) {
          if (isCancelled()) break
          const candidate = selectNextAuthorizedModel({
            currentModel: activeModel,
            triedKeys,
            authorizedPool,
            isProviderRateLimited: opts.isProviderRateLimited ?? options.isProviderRateLimited,
          })
          if (!candidate) break

          const prevModel = activeModel
          const prevKey = formatModelKey(prevModel) ?? 'default'
          const nextKey = formatModelKey(candidate)!
          triedKeys.add(nextKey.toLowerCase())
          attemptedModels.push(nextKey)

          const switched =
            typeof opts.switchModel === 'function'
              ? await opts.switchModel(candidate, prevModel, lastFailure.message)
              : true
          if (!switched) {
            failureChain.push({
              tier: 2,
              attempt: failoverIdx,
              model: nextKey,
              ok: false,
              failureKind: 'model-unavailable',
              error: `switchModel rejected for ${nextKey}`,
              at: now(),
            })
            continue
          }

          activeModel = candidate
          failoverSeq += 1
          const ev: ModelFailoverEvent = Object.freeze({
            failoverId: `fo-${now()}-${failoverSeq}`,
            sessionId: sid,
            from: prevKey,
            to: nextKey,
            reason: lastFailure.message.slice(0, 180),
            at: now(),
          })
          failovers.push(ev)
          recentFailovers.push(ev)
          while (recentFailovers.length > maxFailoverHistory) recentFailovers.shift()
          try {
            opts.onFailover?.(ev)
          } catch {
            /* isolate callback */
          }

          updateSessionState({
            sessionId: sid,
            state: 'recovering',
            tier: 2,
            attempt: failoverIdx,
            maxAttempts: maxTier2,
            currentModel: nextKey,
            attemptedModels,
            lastReason: `failover ${prevKey} -> ${nextKey}: ${lastFailure.message}`,
            sinceAt: startedAt,
            updatedAt: now(),
          })

          try {
            if (typeof opts.reconnectSession === 'function') {
              await opts.reconnectSession()
            }
            const val = await opts.runAttempt({
              tier: 2,
              attempt: failoverIdx,
              model: activeModel,
              isResume: true,
              resumeHint: SIDE_EFFECT_SAFE_RESUME_HINT,
            })
            clearSession(sid)
            return Object.freeze({
              ok: true,
              value: val,
              recovered: true,
              userCancelled: false,
              exhausted: false,
              tierUsed: 2,
              finalModel: activeModel,
              tier1Attempts,
              failovers: Object.freeze(failovers),
              failureChain: Object.freeze(failureChain),
              lastError: null,
              fallbackMessage: null,
            })
          } catch (err) {
            const cls = classifySessionFailure(err, { userCancelled: isCancelled() })
            lastFailure = cls
            failureChain.push({
              tier: 2,
              attempt: failoverIdx,
              model: nextKey,
              ok: false,
              failureKind: cls.kind,
              error: cls.message,
              at: now(),
            })
            if (cls.kind === 'user-cancelled' || isCancelled()) {
              clearSession(sid)
              return Object.freeze({
                ok: false,
                recovered: false,
                userCancelled: true,
                exhausted: false,
                tierUsed: 2,
                finalModel: activeModel,
                tier1Attempts,
                failovers: Object.freeze(failovers),
                failureChain: Object.freeze(failureChain),
                lastError: cls.message,
                fallbackMessage: null,
              })
            }
          }
        }
      }

      /* Tier 3: Final safe fallback — persist state atomically without locking tools and emit honest degradation. */
      const lastErrText = lastFailure?.message ?? 'session-interrupted'
      const fallbackMessage = `会话因连接或模型服务中断暂时停下（已尝试同模型重连 ${tier1Attempts} 次、切换允许池备选模型 ${failovers.length} 次；最后原因：${lastErrText.slice(0, 90)}）。当前进度与未处理输入已安全保存，会话工具未被锁定，网络或模型恢复后可随时重试或直接接管。`
      const report: Tier3ExhaustedReport = Object.freeze({
        sessionId: sid,
        workId: opts.workId ?? null,
        title: opts.title ?? 'Amadeus 会话中断保存',
        inputText: String(opts.inputText ?? '').slice(0, 600),
        tier1Attempts,
        failovers: Object.freeze([...failovers]),
        attemptedModels: Object.freeze([...attemptedModels]),
        failureChain: Object.freeze([...failureChain]),
        lastError: lastErrText,
        fallbackMessage,
        at: now(),
      })

      updateSessionState({
        sessionId: sid,
        state: 'failed',
        tier: 3,
        attempt: tier1Attempts + failovers.length,
        maxAttempts: maxTier1 + maxTier2,
        currentModel: formatModelKey(activeModel),
        attemptedModels,
        lastReason: lastErrText,
        sinceAt: startedAt,
        updatedAt: now(),
      })

      if (typeof opts.onTier3Persist === 'function') {
        try {
          await opts.onTier3Persist(report)
        } catch {
          /* isolate persistence hook */
        }
      }

      return Object.freeze({
        ok: false,
        recovered: false,
        userCancelled: false,
        exhausted: true,
        tierUsed: 3,
        finalModel: activeModel,
        tier1Attempts,
        failovers: Object.freeze(failovers),
        failureChain: Object.freeze(failureChain),
        lastError: lastErrText,
        fallbackMessage,
      })
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      for (const tm of [...activeTimers]) {
        clearTimeout(tm)
      }
      activeTimers.clear()
      sessions.clear()
      listeners.clear()
    },
  }
}
