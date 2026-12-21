/* M2-G3 Non-Session Heterogeneous Node 2-Tier Lightweight Governance.
 * Aligns cleanly with DSH's 6 verified public governance contracts without copying private source (R-6):
 *   Tier 1 (Stateless/Streaming): bounded sliding hot window + external cursor checkpoint
 *   Tier 2 (Persistent Cognitive Context):
 *     1. Auto/manual context compaction (aligned with dsh-compaction-basic)
 *     2. Oversized observation/tool pruning + spill-to-disk pointer readable via inspect (dsh-compaction-tool-result-pruner + dsh-spill-policy)
 *     3. Multimodal image offload on IMAGE_OFFLOAD_REQUIRED without spending retry budget (dsh-compaction-image-offload)
 *     4. Write-Before-Execute checkpoint + idempotency key preventing blind replay on restart (dsh-session-checkpoint-policy)
 *     5. Transient exponential backoff retry + repeat-tool-reminder [3, 5, 8] loop guard (dsh-llm-retry + dsh-repeat-tool-reminder)
 *   Unified lifecycle: idle -> starting -> running | waiting-external | paused -> draining -> stopped | failed */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Id } from './ir.ts'
import { redactInspectPayload } from './amadeus-node.ts'

export type HeterogeneousNodeLifecycle =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting-external'
  | 'paused'
  | 'draining'
  | 'stopped'
  | 'failed'

export interface NodeBudgetSlotSnapshot {
  readonly activeSlotsUsed: number
  readonly externalQuotasUsed: number
}

const atomicWriteJsonSafe = (filePath: string | undefined, data: unknown): void => {
  if (!filePath) return
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const raw = JSON.stringify(redactInspectPayload(data).value, null, 2)
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, raw, 'utf8')
    try {
      renameSync(tmp, filePath)
    } catch {
      writeFileSync(filePath, raw, 'utf8')
    }
  } catch {
    /* non-fatal */
  }
}

const readJsonSafe = <T>(filePath: string | undefined): T | null => {
  if (!filePath || !existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

export interface StatelessStreamGovernorOptions<T = unknown> {
  readonly nodeId: Id
  readonly maxWindowItems?: number
  readonly checkpointPath?: string
  readonly initialCursor?: string | number | null
  readonly seedItems?: readonly T[]
}

export interface StatelessStreamGovernor<T = unknown> {
  pushItem(entry: { readonly cursor: string | number; readonly value: T }): void
  getWindow(): readonly { readonly cursor: string | number; readonly value: T; readonly observedAt: number }[]
  getCursor(): string | number | null
  setCursor(cursor: string | number | null): void
  clear(): void
}

export function createStatelessStreamGovernor<T = unknown>(
  opts: StatelessStreamGovernorOptions<T>,
): StatelessStreamGovernor<T> {
  const cap = Math.max(1, Math.min(256, opts.maxWindowItems ?? 32))
  const saved = readJsonSafe<{ cursor?: string | number | null }>(opts.checkpointPath)
  let cursor: string | number | null =
    saved && saved.cursor !== undefined ? saved.cursor : (opts.initialCursor ?? null)
  const items: Array<{ readonly cursor: string | number; readonly value: T; readonly observedAt: number }> = []

  const persist = (): void => {
    atomicWriteJsonSafe(opts.checkpointPath, {
      schemaVersion: 1,
      nodeId: opts.nodeId,
      cursor,
      updatedAt: Date.now(),
    })
  }

  return {
    pushItem(entry) {
      items.push(Object.freeze({ cursor: entry.cursor, value: entry.value, observedAt: Date.now() }))
      while (items.length > cap) items.shift()
      cursor = entry.cursor
      persist()
    },
    getWindow: () => Object.freeze([...items]),
    getCursor: () => cursor,
    setCursor(next) {
      cursor = next
      persist()
    },
    clear() {
      items.length = 0
    },
  }
}

export interface CognitiveNodeGovernorOptions {
  readonly nodeId: Id
  readonly checkpointPath?: string
  readonly spillDir?: string
  readonly pruneThresholdChars?: number
  readonly pruneHeadChars?: number
  readonly pruneTailChars?: number
  readonly compactThresholdItems?: number
  readonly compactRetainItems?: number
  readonly maxRetries?: number
  readonly initialBackoffMs?: number
  readonly repeatThresholds?: readonly number[]
}

export interface CognitiveContextItem {
  readonly index: number
  readonly role: string
  readonly text: string
  readonly spillId: string | null
  readonly imageId: string | null
  readonly imageOffloaded: boolean
  readonly observedAt: number
}

interface PersistedSideEffectRecord {
  readonly idempotencyKey: string
  readonly status: 'pending' | 'committed' | 'failed'
  readonly result?: unknown
  readonly error?: string
  readonly updatedAt: number
}

interface PersistedCognitiveCheckpoint {
  readonly schemaVersion: number
  readonly nodeId: Id
  readonly lifecycle: HeterogeneousNodeLifecycle
  readonly cursor: string | number | null
  readonly summary: string
  readonly sideEffects: Record<string, PersistedSideEffectRecord>
  readonly updatedAt: number
}

export interface CognitiveNodeGovernor {
  getLifecycle(): HeterogeneousNodeLifecycle
  transition(next: HeterogeneousNodeLifecycle): HeterogeneousNodeLifecycle
  getBudgetSlots(): NodeBudgetSlotSnapshot
  getCursor(): string | number | null
  setCursor(cursor: string | number | null): void
  ingestObservation(input: {
    readonly role: string
    readonly text: string
    readonly imageId?: string
  }): {
    readonly pruned: boolean
    readonly spillId: string | null
    readonly retainedText: string
    readonly autoCompacted: boolean
  }
  readSpill(spillId: string): { readonly ok: boolean; readonly content?: string; readonly error?: string }
  compactNow(): { readonly compacted: boolean; readonly retainedCount: number; readonly summary: string }
  getContextSnapshot(): {
    readonly lifecycle: HeterogeneousNodeLifecycle
    readonly summary: string
    readonly items: readonly CognitiveContextItem[]
    readonly activeImages: readonly string[]
    readonly budget: NodeBudgetSlotSnapshot
    readonly committedSideEffects: number
  }
  runWithRetry<T>(
    fn: (exec: { readonly activeImages: readonly string[]; readonly attempt: number }) => Promise<T>,
  ): Promise<{
    readonly ok: boolean
    readonly value?: T
    readonly error?: string
    readonly retryCount: number
    readonly offloadedImages: number
  }>
  executeIdempotentSideEffect<T>(
    idempotencyKey: string,
    fn: () => Promise<T> | T,
  ): Promise<{
    readonly ok: boolean
    readonly replayed: boolean
    readonly result?: T
    readonly error?: string
  }>
  getSideEffectRecord(idempotencyKey: string): PersistedSideEffectRecord | undefined
  recordActionForLoopCheck(
    actionName: string,
    argsDigest: string,
  ): { readonly count: number; readonly reminder: boolean; readonly circuitOpen: boolean }
}

const VALID_TRANSITIONS: Readonly<Record<HeterogeneousNodeLifecycle, readonly HeterogeneousNodeLifecycle[]>> = {
  idle: ['starting', 'running', 'paused', 'stopped'],
  starting: ['running', 'waiting-external', 'paused', 'draining', 'failed', 'stopped'],
  running: ['waiting-external', 'paused', 'draining', 'failed', 'stopped'],
  'waiting-external': ['running', 'paused', 'draining', 'failed', 'stopped'],
  paused: ['running', 'waiting-external', 'draining', 'stopped'],
  draining: ['stopped', 'failed'],
  stopped: ['starting', 'running', 'idle'],
  failed: ['starting', 'idle', 'stopped'],
}

export function createCognitiveNodeGovernor(opts: CognitiveNodeGovernorOptions): CognitiveNodeGovernor {
  const pruneThresholdChars = Math.max(80, opts.pruneThresholdChars ?? 8192)
  const pruneHeadChars = Math.max(20, opts.pruneHeadChars ?? 4096)
  const pruneTailChars = Math.max(20, opts.pruneTailChars ?? 1024)
  const compactThresholdItems = Math.max(4, opts.compactThresholdItems ?? 24)
  const compactRetainItems = Math.max(2, Math.min(compactThresholdItems - 1, opts.compactRetainItems ?? 8))
  const maxRetries = Math.max(0, Math.min(6, opts.maxRetries ?? 3))
  const initialBackoffMs = Math.max(5, Math.min(5000, opts.initialBackoffMs ?? 20))
  const repeatThresholds = opts.repeatThresholds ?? [3, 5, 8]

  const saved = readJsonSafe<PersistedCognitiveCheckpoint>(opts.checkpointPath)
  let lifecycle: HeterogeneousNodeLifecycle = 'idle'
  let cursor: string | number | null = saved?.cursor ?? null
  let summary = typeof saved?.summary === 'string' ? saved.summary : ''
  const sideEffects = new Map<string, PersistedSideEffectRecord>(
    saved?.sideEffects ? Object.entries(saved.sideEffects) : [],
  )
  const items: CognitiveContextItem[] = []
  const memorySpills = new Map<string, string>()
  let itemSeq = 0
  let spillSeq = 0
  let lastActionKey = ''
  let consecutiveRepeatCount = 0

  const persistCheckpoint = (): void => {
    const recObj: Record<string, PersistedSideEffectRecord> = {}
    for (const [k, v] of sideEffects) recObj[k] = v
    atomicWriteJsonSafe(opts.checkpointPath, {
      schemaVersion: 1,
      nodeId: opts.nodeId,
      lifecycle,
      cursor,
      summary,
      sideEffects: recObj,
      updatedAt: Date.now(),
    })
  }

  const getBudgetSlots = (): NodeBudgetSlotSnapshot => {
    if (lifecycle === 'running' || lifecycle === 'starting' || lifecycle === 'draining') {
      return Object.freeze({ activeSlotsUsed: 1, externalQuotasUsed: 0 })
    }
    if (lifecycle === 'waiting-external') {
      /* R-4: waiting-external releases active execution slot while keeping external activity quota. */
      return Object.freeze({ activeSlotsUsed: 0, externalQuotasUsed: 1 })
    }
    return Object.freeze({ activeSlotsUsed: 0, externalQuotasUsed: 0 })
  }

  const writeSpill = (fullText: string): string => {
    spillSeq += 1
    const spillId = `spill-${opts.nodeId.replace(/[^A-Za-z0-9._-]/g, '_')}-${spillSeq}`
    const safeFull = String(redactInspectPayload(fullText).value)
    memorySpills.set(spillId, safeFull)
    if (opts.spillDir) {
      try {
        mkdirSync(opts.spillDir, { recursive: true })
        writeFileSync(join(opts.spillDir, `${spillId}.txt`), safeFull, 'utf8')
      } catch {
        /* memorySpills fallback stays available */
      }
    }
    return spillId
  }

  const readSpill = (spillId: string): { readonly ok: boolean; readonly content?: string; readonly error?: string } => {
    const cleanId = String(spillId || '').trim()
    if (!cleanId || cleanId.includes('..') || cleanId.includes('/') || cleanId.includes('\\')) {
      return { ok: false, error: 'invalid-spill-id' }
    }
    const mem = memorySpills.get(cleanId)
    if (mem !== undefined) return { ok: true, content: mem }
    if (opts.spillDir) {
      const p = join(opts.spillDir, `${cleanId}.txt`)
      if (existsSync(p)) {
        try {
          return { ok: true, content: readFileSync(p, 'utf8') }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      }
    }
    return { ok: false, error: `spill-not-found:${cleanId}` }
  }

  const compactNow = (): { readonly compacted: boolean; readonly retainedCount: number; readonly summary: string } => {
    if (items.length <= compactRetainItems) {
      return { compacted: false, retainedCount: items.length, summary }
    }
    const dropCount = items.length - compactRetainItems
    const dropped = items.splice(0, dropCount)
    const digest = dropped
      .map((it) => `[${it.role}] ${it.text.slice(0, 80)}`)
      .join(' | ')
    summary = (summary ? `${summary}\n` : '') + `[compacted ${dropped.length} items]: ${digest}`
    if (summary.length > 2400) summary = summary.slice(-2400)
    persistCheckpoint()
    return { compacted: true, retainedCount: items.length, summary }
  }

  const getActiveImages = (): readonly string[] =>
    items
      .filter((it) => it.imageId !== null && !it.imageOffloaded)
      .map((it) => it.imageId!)

  const offloadOldestImages = (count: number): number => {
    let offloaded = 0
    for (let i = 0; i < items.length && offloaded < count; i += 1) {
      const it = items[i]!
      if (it.imageId !== null && !it.imageOffloaded) {
        items[i] = Object.freeze({
          ...it,
          imageOffloaded: true,
          text: `${it.text} [image offloaded: ${it.imageId}]`.trim(),
        })
        offloaded += 1
      }
    }
    return offloaded
  }

  return {
    getLifecycle: () => lifecycle,
    transition(next) {
      if (next === lifecycle) return lifecycle
      const allowed = VALID_TRANSITIONS[lifecycle]
      if (!allowed.includes(next)) {
        throw new Error(`illegal heterogeneous lifecycle transition: ${lifecycle} -> ${next}`)
      }
      lifecycle = next
      persistCheckpoint()
      return lifecycle
    },
    getBudgetSlots,
    getCursor: () => cursor,
    setCursor(next) {
      cursor = next
      persistCheckpoint()
    },
    ingestObservation(input) {
      const safeText = String(redactInspectPayload(input.text).value)
      const points = Array.from(safeText)
      let pruned = false
      let spillId: string | null = null
      let retainedText = safeText
      if (points.length > pruneThresholdChars) {
        pruned = true
        spillId = writeSpill(safeText)
        const head = points.slice(0, pruneHeadChars).join('')
        const tail = points.slice(Math.max(pruneHeadChars, points.length - pruneTailChars)).join('')
        const omitted = Math.max(0, points.length - pruneHeadChars - pruneTailChars)
        retainedText = `${head}\n[... pruned ${omitted} chars; full output stored at ${spillId} ...]\n${tail}`
      }
      itemSeq += 1
      items.push(
        Object.freeze({
          index: itemSeq,
          role: input.role,
          text: retainedText,
          spillId,
          imageId: input.imageId ?? null,
          imageOffloaded: false,
          observedAt: Date.now(),
        }),
      )
      let autoCompacted = false
      if (items.length >= compactThresholdItems) {
        autoCompacted = compactNow().compacted
      }
      return { pruned, spillId, retainedText, autoCompacted }
    },
    readSpill,
    compactNow,
    getContextSnapshot: () =>
      Object.freeze({
        lifecycle,
        summary,
        items: Object.freeze([...items]),
        activeImages: Object.freeze(getActiveImages()),
        budget: getBudgetSlots(),
        committedSideEffects: [...sideEffects.values()].filter((s) => s.status === 'committed').length,
      }),
    async runWithRetry<T>(
      fn: (exec: { readonly activeImages: readonly string[]; readonly attempt: number }) => Promise<T>,
    ) {
      let retryCount = 0
      let offloadedImages = 0
      let attempt = 0
      while (true) {
        attempt += 1
        try {
          const value = await fn({ activeImages: getActiveImages(), attempt })
          return { ok: true, value, retryCount, offloadedImages }
        } catch (err) {
          const typed = err as { code?: string; offloadImages?: number; retryable?: boolean; message?: string }
          /* Align with dsh-compaction-image-offload: IMAGE_OFFLOAD_REQUIRED spends ZERO retry budget! */
          if (typed?.code === 'IMAGE_OFFLOAD_REQUIRED') {
            const needOffload = Math.max(1, Number(typed.offloadImages) || 1)
            const dropped = offloadOldestImages(needOffload)
            if (dropped > 0) {
              offloadedImages += dropped
              continue
            }
          }
          const transient =
            typed?.retryable === true ||
            /429|502|503|504|timeout|ECONNRESET|ETIMEDOUT|temporarily/i.test(String(typed?.message ?? err))
          if (transient && retryCount < maxRetries) {
            retryCount += 1
            const delayMs = initialBackoffMs * 2 ** (retryCount - 1)
            await new Promise((r) => setTimeout(r, delayMs))
            continue
          }
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            retryCount,
            offloadedImages,
          }
        }
      }
    },
    async executeIdempotentSideEffect<T>(idempotencyKey: string, fn: () => Promise<T> | T) {
      const key = String(idempotencyKey || '').trim()
      if (!key) {
        return { ok: false, replayed: false, error: 'idempotencyKey-required' }
      }
      const existing = sideEffects.get(key)
      if (existing && existing.status === 'committed') {
        /* Already committed before restart/retry -> return cached result WITHOUT re-executing side effect. */
        return { ok: true, replayed: true, result: existing.result as T }
      }
      /* Write-Before-Execute checkpoint */
      sideEffects.set(key, {
        idempotencyKey: key,
        status: 'pending',
        updatedAt: Date.now(),
      })
      persistCheckpoint()
      try {
        const result = await fn()
        sideEffects.set(key, {
          idempotencyKey: key,
          status: 'committed',
          result,
          updatedAt: Date.now(),
        })
        persistCheckpoint()
        return { ok: true, replayed: false, result }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        sideEffects.set(key, {
          idempotencyKey: key,
          status: 'failed',
          error: msg,
          updatedAt: Date.now(),
        })
        persistCheckpoint()
        return { ok: false, replayed: false, error: msg }
      }
    },
    getSideEffectRecord: (key) => sideEffects.get(key),
    recordActionForLoopCheck(actionName, argsDigest) {
      const key = `${actionName}::${argsDigest}`
      if (key === lastActionKey) {
        consecutiveRepeatCount += 1
      } else {
        lastActionKey = key
        consecutiveRepeatCount = 1
      }
      const maxThresh = repeatThresholds[repeatThresholds.length - 1] ?? 8
      return {
        count: consecutiveRepeatCount,
        reminder: repeatThresholds.includes(consecutiveRepeatCount),
        circuitOpen: consecutiveRepeatCount >= maxThresh,
      }
    },
  }
}
