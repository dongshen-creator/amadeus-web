/* Milestone 1.5 (Transport Layer): Shared Provider Traffic Shaper, 60s Sliding-Window LLM Telemetry,
 * and Problem-Agnostic Event Coalescing Batcher (aligned with dsh-superagent Thread -> batch discipline).
 *
 * Strictly transport-layer & problem-agnostic:
 * - Never alters component semantics, sensory thresholds, or high-resolution capabilities.
 * - Schedules per-provider concurrency strictly by priority (interactive-human > recovery > background).
 * - Shares HTTP 429 / overloaded / Retry-After backoff windows across all callers on the same provider
 *   and exposes isProviderRateLimited(provider) to Tier 2 authorized-pool failover.
 */

export type TrafficPriority = 'interactive-human' | 'recovery' | 'background'

export interface TrafficOutcomeInput {
  readonly provider: string
  readonly model?: string
  readonly caller: string
  readonly status: 'ok' | 'rate-limited' | 'error'
  readonly retryAfterMs?: number
  readonly nowMs?: number
}

export interface TrafficScheduleOptions<T> {
  readonly provider: string
  readonly model?: string
  readonly caller: string
  readonly priority?: TrafficPriority
  readonly signal?: AbortSignal
  /** When true, immediately fail-fast (instead of sleeping through provider backoff) so failover callers can route to another authorized provider without a retry storm. */
  readonly failFastOnRateLimit?: boolean
  readonly run: () => Promise<T>
}

export interface ProviderBackoffState {
  readonly provider: string
  readonly rateLimited: boolean
  readonly backoffUntil: number
  readonly remainingMs: number
  readonly consecutive429: number
}

export interface LlmTrafficWindowSnapshot {
  readonly windowMs: number
  readonly total: number
  readonly ok: number
  readonly rateLimited429: number
  readonly error: number
  readonly byCaller: Readonly<Record<string, { readonly total: number; readonly ok: number; readonly rateLimited429: number; readonly error: number }>>
  readonly byModel: Readonly<Record<string, { readonly total: number; readonly ok: number; readonly rateLimited429: number; readonly error: number }>>
  readonly throttledProviders: readonly ProviderBackoffState[]
  readonly sampledAt: number
}

export interface ProviderTrafficShaperOptions {
  readonly maxConcurrentPerProvider?: number
  readonly windowMs?: number
  readonly baseBackoffMs?: number
  readonly maxBackoffMs?: number
  readonly logIntervalMs?: number
  readonly now?: () => number
}

export interface ProviderTrafficShaper {
  schedule<T>(opts: TrafficScheduleOptions<T>): Promise<T>
  recordOutcome(input: TrafficOutcomeInput): void
  recordRateLimit(
    provider: string,
    opts?: { readonly retryAfterMs?: number; readonly caller?: string; readonly model?: string; readonly nowMs?: number },
  ): void
  isProviderRateLimited(provider: string, nowMs?: number): boolean
  getProviderBackoffUntil(provider: string): number
  getTrafficWindowSnapshot(nowMs?: number): LlmTrafficWindowSnapshot
  formatTrafficLogLine(nowMs?: number): string
  dispose(): void
}

export interface EventCoalescingBatcherOptions<T> {
  readonly windowMs?: number
  readonly maxBatchSize?: number
  readonly onFlush: (key: string, items: readonly T[]) => Promise<void> | void
}

export interface EventCoalescingBatcher<T> {
  enqueue(key: string, item: T): void
  flush(key?: string): void
  pendingCount(key?: string): number
  dispose(): void
}

const PRIORITY_RANK: Record<TrafficPriority, number> = {
  'interactive-human': 0,
  recovery: 1,
  background: 2,
}

const RATE_LIMIT_RE = /(?:\b429\b|rate[\s_-]*limit|too many requests|overloaded|throttle)/i

export function extractRetryAfterMs(errorOrResult: unknown): number | null {
  if (!errorOrResult || typeof errorOrResult !== 'object') return null
  const obj = errorOrResult as Record<string, unknown>
  const direct = Number(obj['retryAfterMs'])
  if (Number.isFinite(direct) && direct > 0) return Math.min(120_000, Math.floor(direct))
  const headers = obj['headers'] as Record<string, unknown> | undefined
  const rawRetryAfter =
    obj['retryAfter'] ??
    obj['retry-after'] ??
    (headers && typeof headers === 'object' ? headers['retry-after'] ?? headers['Retry-After'] : undefined)
  if (typeof rawRetryAfter === 'number' && Number.isFinite(rawRetryAfter) && rawRetryAfter > 0) {
    return Math.min(120_000, Math.floor(rawRetryAfter > 1000 ? rawRetryAfter : rawRetryAfter * 1000))
  }
  if (typeof rawRetryAfter === 'string' && rawRetryAfter.trim()) {
    const secs = Number(rawRetryAfter.trim())
    if (Number.isFinite(secs) && secs > 0) return Math.min(120_000, Math.floor(secs * 1000))
    const parsedDate = Date.parse(rawRetryAfter.trim())
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - Date.now()
      if (delta > 0) return Math.min(120_000, delta)
    }
  }
  return null
}

export function isRateLimitFailure(errorOrResult: unknown): boolean {
  if (!errorOrResult) return false
  if (typeof errorOrResult === 'object') {
    const obj = errorOrResult as Record<string, unknown>
    const status = Number(obj['status'] ?? obj['statusCode'])
    if (status === 429) return true
    const msg = `${String(obj['code'] ?? '')} ${String(obj['message'] ?? '')} ${String(obj['error'] ?? '')}`
    if (RATE_LIMIT_RE.test(msg)) return true
  }
  return RATE_LIMIT_RE.test(String(errorOrResult))
}

interface TrafficSample {
  readonly at: number
  readonly caller: string
  readonly modelKey: string
  readonly status: 'ok' | 'rate-limited' | 'error'
}

interface QueuedTask {
  readonly seq: number
  readonly priorityRank: number
  readonly signal?: AbortSignal
  readonly failFastOnRateLimit?: boolean
  readonly grant: () => void
  readonly reject: (err: Error) => void
}

interface ProviderSlotState {
  inFlight: number
  backoffUntil: number
  consecutive429: number
  backoffTimer: ReturnType<typeof setTimeout> | null
  queue: QueuedTask[]
}

export function createProviderTrafficShaper(
  options: ProviderTrafficShaperOptions = {},
): ProviderTrafficShaper {
  const maxConcurrent = Math.max(1, Math.min(16, options.maxConcurrentPerProvider ?? 2))
  const windowMs = Math.max(5_000, Math.min(600_000, options.windowMs ?? 60_000))
  const baseBackoffMs = Math.max(20, options.baseBackoffMs ?? 2_000)
  const maxBackoffMs = Math.max(baseBackoffMs, options.maxBackoffMs ?? 30_000)
  const logIntervalMs = Math.max(0, options.logIntervalMs ?? 0)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const providers = new Map<string, ProviderSlotState>()
  const samples: TrafficSample[] = []
  let seq = 0
  let lastLogAt = 0
  let disposed = false

  const normalizeProvider = (raw: string): string => {
    const clean = String(raw || '').trim().toLowerCase()
    return clean || 'default'
  }

  const ensureSlot = (provider: string): ProviderSlotState => {
    const key = normalizeProvider(provider)
    let slot = providers.get(key)
    if (!slot) {
      slot = { inFlight: 0, backoffUntil: 0, consecutive429: 0, backoffTimer: null, queue: [] }
      providers.set(key, slot)
    }
    return slot
  }

  const pruneSamples = (ts: number): void => {
    const cutoff = ts - windowMs
    while (samples.length > 0 && samples[0]!.at < cutoff) {
      samples.shift()
    }
    while (samples.length > 512) {
      samples.shift()
    }
  }

  const getTrafficWindowSnapshot = (nowMs?: number): LlmTrafficWindowSnapshot => {
    const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
    pruneSamples(ts)
    let ok = 0
    let rateLimited429 = 0
    let error = 0
    const byCaller: Record<string, { total: number; ok: number; rateLimited429: number; error: number }> = {}
    const byModel: Record<string, { total: number; ok: number; rateLimited429: number; error: number }> = {}

    for (const s of samples) {
      if (s.status === 'ok') ok += 1
      else if (s.status === 'rate-limited') rateLimited429 += 1
      else error += 1

      const c = (byCaller[s.caller] ??= { total: 0, ok: 0, rateLimited429: 0, error: 0 })
      c.total += 1
      if (s.status === 'ok') c.ok += 1
      else if (s.status === 'rate-limited') c.rateLimited429 += 1
      else c.error += 1

      const m = (byModel[s.modelKey] ??= { total: 0, ok: 0, rateLimited429: 0, error: 0 })
      m.total += 1
      if (s.status === 'ok') m.ok += 1
      else if (s.status === 'rate-limited') m.rateLimited429 += 1
      else m.error += 1
    }

    const throttledProviders: ProviderBackoffState[] = []
    for (const [provider, slot] of providers.entries()) {
      const remainingMs = Math.max(0, slot.backoffUntil - ts)
      if (remainingMs > 0 || slot.consecutive429 > 0) {
        throttledProviders.push(
          Object.freeze({
            provider,
            rateLimited: remainingMs > 0,
            backoffUntil: slot.backoffUntil,
            remainingMs,
            consecutive429: slot.consecutive429,
          }),
        )
      }
    }

    return Object.freeze({
      windowMs,
      total: samples.length,
      ok,
      rateLimited429,
      error,
      byCaller: Object.freeze(byCaller),
      byModel: Object.freeze(byModel),
      throttledProviders: Object.freeze(throttledProviders),
      sampledAt: ts,
    })
  }

  const formatTrafficLogLine = (nowMs?: number): string => {
    const snap = getTrafficWindowSnapshot(nowMs)
    const callers = Object.entries(snap.byCaller)
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 6)
      .map(([k, v]) => `${k}:${v.total}(429:${v.rateLimited429})`)
      .join(',')
    const models = Object.entries(snap.byModel)
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 4)
      .map(([k, v]) => `${k}:${v.total}`)
      .join(',')
    return `[Amadeus][llm-traffic] window=${Math.round(snap.windowMs / 1000)}s total=${snap.total} ok=${snap.ok} rl429=${snap.rateLimited429} err=${snap.error} byCaller=${callers || 'none'} byModel=${models || 'none'}`
  }

  const maybeLogTraffic = (ts: number, force = false): void => {
    if (force || logIntervalMs === 0 || ts - lastLogAt >= logIntervalMs) {
      lastLogAt = ts
      console.info(formatTrafficLogLine(ts))
    }
  }

  const pumpProvider = (providerKey: string): void => {
    if (disposed) return
    const slot = providers.get(providerKey)
    if (!slot || slot.queue.length === 0) return

    const ts = now()
    /* Drop any already-aborted waiters first. */
    for (let i = slot.queue.length - 1; i >= 0; i -= 1) {
      const waiter = slot.queue[i]!
      if (waiter.signal?.aborted) {
        slot.queue.splice(i, 1)
        waiter.reject(new Error('traffic-shaper: aborted'))
      }
    }
    if (slot.queue.length === 0) return

    const waitMs = slot.backoffUntil - ts
    if (waitMs > 0) {
      /* Immediately wake any fail-fast failover callers so they shift to another authorized provider instead of piling up behind backoff. */
      for (let i = slot.queue.length - 1; i >= 0; i -= 1) {
        const waiter = slot.queue[i]!
        if (waiter.failFastOnRateLimit) {
          slot.queue.splice(i, 1)
          const err = new Error(`traffic-shaper: rate-limited-fail-fast (${providerKey})`)
          ;(err as unknown as Record<string, unknown>)['code'] = '429'
          ;(err as unknown as Record<string, unknown>)['failFastRateLimit'] = true
          waiter.reject(err)
        }
      }
      if (slot.queue.length === 0) return
      if (!slot.backoffTimer) {
        slot.backoffTimer = setTimeout(() => {
          slot.backoffTimer = null
          pumpProvider(providerKey)
        }, waitMs)
      }
      return
    }

    /* Strictly respect priority rank (interactive-human=0 < recovery=1 < background=2), FIFO within same rank. */
    slot.queue.sort((a, b) => a.priorityRank - b.priorityRank || a.seq - b.seq)
    while (slot.inFlight < maxConcurrent && slot.queue.length > 0) {
      const next = slot.queue.shift()!
      if (next.signal?.aborted) {
        next.reject(new Error('traffic-shaper: aborted'))
        continue
      }
      slot.inFlight += 1
      next.grant()
    }
  }

  const applyRateLimitBackoff = (provider: string, retryAfterMs?: number, ts = now()): void => {
    const key = normalizeProvider(provider)
    const slot = ensureSlot(key)
    slot.consecutive429 += 1
    const delay =
      typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.min(120_000, Math.floor(retryAfterMs))
        : Math.min(maxBackoffMs, baseBackoffMs * 2 ** Math.max(0, slot.consecutive429 - 1))
    slot.backoffUntil = Math.max(slot.backoffUntil, ts + delay)
    /* Immediately flush any queued fail-fast failover callers waiting on this now-throttled provider. */
    for (let i = slot.queue.length - 1; i >= 0; i -= 1) {
      const waiter = slot.queue[i]!
      if (waiter.failFastOnRateLimit) {
        slot.queue.splice(i, 1)
        const err = new Error(`traffic-shaper: rate-limited-fail-fast (${key})`)
        ;(err as unknown as Record<string, unknown>)['code'] = '429'
        ;(err as unknown as Record<string, unknown>)['failFastRateLimit'] = true
        waiter.reject(err)
      }
    }
  }

  const recordOutcome = (input: TrafficOutcomeInput): void => {
    const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
    const prov = normalizeProvider(input.provider)
    const modelStr = typeof input.model === 'string' && input.model.trim() ? `${prov}/${input.model.trim()}` : prov
    const caller = String(input.caller || 'unknown').trim() || 'unknown'

    pruneSamples(ts)
    samples.push({ at: ts, caller, modelKey: modelStr, status: input.status })

    const slot = ensureSlot(prov)
    if (input.status === 'rate-limited') {
      applyRateLimitBackoff(prov, input.retryAfterMs, ts)
      maybeLogTraffic(ts, true)
    } else if (input.status === 'ok') {
      if (slot.backoffUntil <= ts) {
        slot.consecutive429 = 0
      }
      maybeLogTraffic(ts, false)
    } else {
      maybeLogTraffic(ts, false)
    }
  }

  const acquireSlot = (
    provider: string,
    priority: TrafficPriority,
    signal?: AbortSignal,
    failFastOnRateLimit?: boolean,
  ): Promise<() => void> => {
    if (disposed) return Promise.reject(new Error('traffic-shaper: disposed'))
    if (signal?.aborted) return Promise.reject(new Error('traffic-shaper: aborted'))
    const key = normalizeProvider(provider)
    const slot = ensureSlot(key)
    const ts = now()

    if (failFastOnRateLimit && slot.backoffUntil > ts) {
      const err = new Error(`traffic-shaper: rate-limited-fail-fast (${key})`)
      ;(err as unknown as Record<string, unknown>)['code'] = '429'
      ;(err as unknown as Record<string, unknown>)['failFastRateLimit'] = true
      return Promise.reject(err)
    }

    const makeRelease = () => {
      let released = false
      return () => {
        if (released) return
        released = true
        slot.inFlight = Math.max(0, slot.inFlight - 1)
        pumpProvider(key)
      }
    }

    if (slot.inFlight < maxConcurrent && slot.backoffUntil <= ts && slot.queue.length === 0) {
      slot.inFlight += 1
      return Promise.resolve(makeRelease())
    }

    return new Promise<() => void>((resolve, reject) => {
      const task: QueuedTask = {
        seq: ++seq,
        priorityRank: PRIORITY_RANK[priority] ?? 2,
        signal,
        ...(failFastOnRateLimit ? { failFastOnRateLimit: true } : {}),
        grant: () => {
          if (signal) signal.removeEventListener('abort', onAbort)
          resolve(makeRelease())
        },
        reject: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort)
          reject(err)
        },
      }
      const onAbort = () => {
        const idx = slot.queue.indexOf(task)
        if (idx >= 0) slot.queue.splice(idx, 1)
        reject(new Error('traffic-shaper: aborted'))
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      slot.queue.push(task)
      pumpProvider(key)
    })
  }

  return {
    async schedule<T>(opts: TrafficScheduleOptions<T>): Promise<T> {
      const priority: TrafficPriority = opts.priority ?? 'background'
      const release = await acquireSlot(opts.provider, priority, opts.signal, opts.failFastOnRateLimit)
      try {
        const res = await opts.run()
        /* Inspect GuardResult-style { ok: false, ... } objects for 429 too so non-throwing wrappers still feed telemetry. */
        if (res && typeof res === 'object' && 'ok' in res && (res as { ok?: unknown }).ok === false) {
          if (isRateLimitFailure(res)) {
            recordOutcome({
              provider: opts.provider,
              model: opts.model,
              caller: opts.caller,
              status: 'rate-limited',
              retryAfterMs: extractRetryAfterMs(res) ?? undefined,
            })
          } else {
            recordOutcome({
              provider: opts.provider,
              model: opts.model,
              caller: opts.caller,
              status: 'error',
            })
          }
        } else {
          recordOutcome({
            provider: opts.provider,
            model: opts.model,
            caller: opts.caller,
            status: 'ok',
          })
        }
        return res
      } catch (err) {
        if (isRateLimitFailure(err)) {
          recordOutcome({
            provider: opts.provider,
            model: opts.model,
            caller: opts.caller,
            status: 'rate-limited',
            retryAfterMs: extractRetryAfterMs(err) ?? undefined,
          })
        } else {
          recordOutcome({
            provider: opts.provider,
            model: opts.model,
            caller: opts.caller,
            status: 'error',
          })
        }
        throw err
      } finally {
        release()
      }
    },

    recordOutcome,

    recordRateLimit(provider, opts = {}): void {
      recordOutcome({
        provider,
        model: opts.model,
        caller: opts.caller ?? 'external',
        status: 'rate-limited',
        retryAfterMs: opts.retryAfterMs,
        nowMs: opts.nowMs,
      })
    },

    isProviderRateLimited(provider: string, nowMs?: number): boolean {
      const slot = providers.get(normalizeProvider(provider))
      if (!slot) return false
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      return slot.backoffUntil > ts
    },

    getProviderBackoffUntil(provider: string): number {
      return providers.get(normalizeProvider(provider))?.backoffUntil ?? 0
    },

    getTrafficWindowSnapshot,
    formatTrafficLogLine,

    dispose(): void {
      if (disposed) return
      disposed = true
      for (const slot of providers.values()) {
        if (slot.backoffTimer) {
          clearTimeout(slot.backoffTimer)
          slot.backoffTimer = null
        }
        for (const waiter of slot.queue.splice(0)) {
          waiter.reject(new Error('traffic-shaper: disposed'))
        }
      }
      providers.clear()
      samples.length = 0
    },
  }
}

export function createEventCoalescingBatcher<T>(
  options: EventCoalescingBatcherOptions<T>,
): EventCoalescingBatcher<T> {
  const windowMs = Math.max(10, Math.min(10_000, options.windowMs ?? 400))
  const maxBatchSize = Math.max(1, Math.min(64, options.maxBatchSize ?? 16))
  const buckets = new Map<string, { items: T[]; timer: ReturnType<typeof setTimeout> | null }>()
  let disposed = false

  const flushKey = (key: string): void => {
    const bucket = buckets.get(key)
    if (!bucket) return
    if (bucket.timer) {
      clearTimeout(bucket.timer)
      bucket.timer = null
    }
    const items = bucket.items.splice(0)
    buckets.delete(key)
    if (items.length === 0) return
    try {
      void Promise.resolve(options.onFlush(key, Object.freeze(items))).catch(() => {})
    } catch {
      /* isolate flush error */
    }
  }

  return {
    enqueue(key: string, item: T): void {
      if (disposed) return
      const cleanKey = String(key || 'default').trim() || 'default'
      let bucket = buckets.get(cleanKey)
      if (!bucket) {
        bucket = { items: [], timer: null }
        buckets.set(cleanKey, bucket)
      }
      bucket.items.push(item)
      if (bucket.items.length >= maxBatchSize) {
        flushKey(cleanKey)
        return
      }
      if (!bucket.timer) {
        bucket.timer = setTimeout(() => {
          flushKey(cleanKey)
        }, windowMs)
      }
    },

    flush(key?: string): void {
      if (typeof key === 'string' && key.trim()) {
        flushKey(key.trim())
        return
      }
      for (const k of [...buckets.keys()]) {
        flushKey(k)
      }
    },

    pendingCount(key?: string): number {
      if (typeof key === 'string' && key.trim()) {
        return buckets.get(key.trim())?.items.length ?? 0
      }
      let total = 0
      for (const b of buckets.values()) total += b.items.length
      return total
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      for (const bucket of buckets.values()) {
        if (bucket.timer) {
          clearTimeout(bucket.timer)
          bucket.timer = null
        }
        bucket.items.length = 0
      }
      buckets.clear()
    },
  }
}
