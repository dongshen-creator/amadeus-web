/* Stage D · Group D2 + Spec 026 · G4 (IR-4): Problem-Agnostic Curated Memory MCP Federation Bridge.
 * Guarantees:
 *  - Interacts EXCLUSIVELY through DSH public MCP tool seam (`invokeTool`), NEVER touches private files!
 *  - Genuine 5-stage capability probe (`unconfigured` -> `configured` -> `online` -> `toolsRegistered` -> `callable` -> `confirmed`)
 *    without fabricating unverified capabilities; reflects subsequent failures in providerAvailability/connected
 *  - Scoped async TTL cache (60-180s) keyed via collision-free JSON tuple + in-flight coalescing (zero raw secret text in cache)
 *  - Offline / missing / hanging MCP server degrades gracefully without breaking foreground or native memory store
 *  - Deduplicates shared `canonicalOriginKey` across local & remote projections (never double-counts corroboration)
 *  - Strict trustDomain gate (`local-trusted` / local only; external-untrusted NEVER receives private text or triggers `remember`)
 *  - Persistent normalized-text & origin tombstone index blocks remote resurrection across restarts regardless of record count
 *  - Sanitized `getStatus()` uses a closed error-code allowlist — ZERO memory bodies, ZERO secrets, ZERO file paths!
 */
import { containsSensitiveSecretText } from './curation-guardrails.ts'
import type { DualTrackMemoryService } from './dual-track-and-retraction.ts'
import { isLocalTrustDomain, type SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryRecord } from './types.ts'

export interface CuratedMcpToolResult {
  readonly ok: boolean
  readonly text?: string
  readonly items?: readonly { readonly text: string; readonly canonicalOriginKey?: string }[]
  readonly error?: string
}

export type CuratedMcpToolInvoker = (
  toolName: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<CuratedMcpToolResult>

export type CuratedMcpProbeStage =
  | 'unconfigured'
  | 'configured'
  | 'online'
  | 'toolsRegistered'
  | 'callable'
  | 'confirmed'

export type CuratedMcpSafeErrorCode =
  | 'disabled'
  | 'mcp-unconfigured'
  | 'mcp-offline'
  | 'mcp-tool-unavailable'
  | 'mcp-timeout'
  | 'mcp-error'
  | 'mcp-exception'

export interface CuratedMcpCapabilityProbe {
  readonly stage: CuratedMcpProbeStage
  readonly connected: boolean
  readonly availableCapabilities: readonly string[]
  readonly checkedAt: number
  readonly errorCode: CuratedMcpSafeErrorCode | null
}

export interface CuratedMcpImportSummary {
  readonly importedCount: number
  readonly skippedCount: number
  readonly tombstoneCount: number
  readonly lastImportAt: number | null
  readonly mode: 'mcp-show' | 'readonly-dir-fallback' | 'none'
}

export interface CuratedMcpSanitizedStatus {
  readonly enabled: boolean
  readonly connected: boolean
  readonly providerAvailability: 'ready' | 'degraded' | 'unavailable' | 'disabled'
  readonly probeStage: CuratedMcpProbeStage
  readonly availableCapabilities: readonly string[]
  readonly lastSuccessfulCheckAt: number | null
  readonly cacheState: {
    readonly entries: number
    readonly ttlMs: number
    readonly inFlight: number
  }
  readonly pendingRetractions: number
  readonly lastErrorCode: CuratedMcpSafeErrorCode | null
  readonly lastImportSummary?: CuratedMcpImportSummary | null
}

export interface PendingRemoteReconciliation {
  readonly reconciliationId: string
  readonly recordId: string
  readonly remoteTool: string
  readonly targetText: string
  readonly canonicalOriginKey?: string | null
  readonly status: 'pending-reconcile' | 'reconciled'
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CuratedMemoryMcpBridgeOptions {
  readonly store: SqliteMemoryStore
  readonly dualTrack: DualTrackMemoryService
  readonly enabled?: boolean
  readonly toolPrefix?: string
  readonly callTimeoutMs?: number
  readonly cacheTtlMs?: number
  readonly availableToolNames?: (() => readonly string[]) | null
  readonly isServerOnline?: (() => boolean) | null
  readonly invokeTool?: CuratedMcpToolInvoker | null
  readonly now?: () => number
}

export interface FederatedContextResult {
  readonly ok: boolean
  readonly localRecords: readonly CanonicalMemoryRecord[]
  readonly remoteItems: readonly { readonly text: string; readonly canonicalOriginKey: string }[]
  readonly remoteUsed: boolean
  readonly remoteDegraded: boolean
  readonly independentOriginCount: number
}

export interface CuratedMemoryMcpBridge {
  probeCapabilities(): Promise<CuratedMcpCapabilityProbe>
  getStatus(): Promise<CuratedMcpSanitizedStatus>
  getStatusSync(): CuratedMcpSanitizedStatus

  fetchContext(input: {
    readonly task: string
    readonly budget?: number
    readonly callerTrustDomain: string
    readonly subjectId?: string
    readonly projectId?: string
    readonly authRevision?: number
    readonly scope?: string
  }): Promise<{
    readonly ok: boolean
    readonly code?: 'ok' | 'mcp-unavailable' | 'mcp-timeout' | 'trust-domain-forbidden' | 'mcp-error'
    readonly degraded: boolean
    readonly text: string
    readonly items: readonly { readonly text: string; readonly canonicalOriginKey: string }[]
  }>

  queryFederatedContext(input: {
    readonly task: string
    readonly subjectId?: string
    readonly projectId?: string
    readonly authRevision?: number
    readonly scope?: string
    readonly budget?: number
    readonly callerTrustDomain: string
    readonly nowMs?: number
  }): Promise<FederatedContextResult>

  rememberDurableFact(input: {
    readonly fact: string
    readonly project?: boolean
    readonly sourceTrustDomain: string
    readonly trustedInputSource: string
    readonly humanConfirmed: boolean
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly error?: string }>

  retractFederated(input: {
    readonly recordId: string
    readonly reason?: string
    readonly remoteForgetText?: string | null
    readonly nowMs?: number
  }): Promise<{
    readonly ok: boolean
    readonly localRetracted: boolean
    readonly remoteStatus: 'reconciled' | 'pending-reconcile' | 'skipped-ambiguous-target' | 'remote-unavailable'
    readonly retractedIds: readonly string[]
  }>

  listPendingReconciliations(): Promise<readonly PendingRemoteReconciliation[]>
}

export const CURATED_RETRACTED_TOMBSTONES_KV_KEY = 'curated-retracted-tombstone-index'

interface RetractedTombstoneIndex {
  readonly origins: string[]
  readonly normalizedTexts: string[]
}

const RECONCILE_KV_KEY = 'federated-reconciliation-queue'
const VERIFIED_HUMAN_INPUTS = new Set(['human-ui', 'human-voice', 'human-explicit-confirm'])
const KNOWN_CAPABILITIES = ['status', 'show', 'context', 'remember', 'forget', 'checkpoint'] as const

export function normalizeCuratedMemoryText(raw: string): string {
  return String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function classifySafeErrorCode(raw: string | undefined | null): CuratedMcpSafeErrorCode {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'disabled') return 'disabled'
  if (s.includes('unconfigured')) return 'mcp-unconfigured'
  if (s.includes('timeout') || s.includes('timed out') || s.includes('abort')) return 'mcp-timeout'
  if (s.includes('offline') || s.includes('disconnect') || s.includes('econnrefused')) return 'mcp-offline'
  if (s.includes('unavailable') || s.includes('unknown_tool') || s.includes('unknown tool') || s.includes('not found')) return 'mcp-tool-unavailable'
  return 'mcp-error'
}

export function createCuratedMemoryMcpBridge(options: CuratedMemoryMcpBridgeOptions): CuratedMemoryMcpBridge {
  const { store, dualTrack } = options
  const enabled = options.enabled !== false
  const toolPrefix = String(options.toolPrefix || 'mcp__wife__')
  const callTimeoutMs = Math.max(20, Math.min(20_000, Math.floor(options.callTimeoutMs ?? 3000)))
  const cacheTtlMs = Math.max(1_000, Math.min(180_000, Math.floor(options.cacheTtlMs ?? 90_000)))
  const now = options.now ?? (() => Date.now())
  const invokeTool = options.invokeTool ?? null
  const availableToolNames = options.availableToolNames ?? null
  const isServerOnline = options.isServerOnline ?? null

  /* Collision-free JSON-keyed TTL cache storing ONLY sanitized items (never raw un-sanitized text!) */
  const cache = new Map<
    string,
    { readonly expiresAt: number; readonly items: readonly { readonly text: string; readonly canonicalOriginKey: string }[] }
  >()
  const inFlightRequests = new Map<
    string,
    Promise<{
      readonly ok: boolean
      readonly code?: 'ok' | 'mcp-unavailable' | 'mcp-timeout' | 'trust-domain-forbidden' | 'mcp-error'
      readonly degraded: boolean
      readonly text: string
      readonly items: readonly { readonly text: string; readonly canonicalOriginKey: string }[]
    }>
  >()

  let lastProbeStage: CuratedMcpProbeStage = enabled && invokeTool ? 'configured' : 'unconfigured'
  let lastConnected = false
  let lastCapabilities: readonly string[] = Object.freeze([])
  let lastSuccessfulCheckAt: number | null = null
  let lastErrorCode: CuratedMcpSafeErrorCode | null = null
  let cachedPendingRetractions = 0

  const callWithTimeout = async (
    toolSuffix: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly code: 'ok' | 'mcp-unavailable' | 'mcp-timeout' | 'mcp-error'; readonly result?: CuratedMcpToolResult; readonly error?: string }> => {
    if (!enabled || !invokeTool) {
      lastConnected = false
      lastErrorCode = enabled ? 'mcp-unconfigured' : 'disabled'
      return { ok: false, code: 'mcp-unavailable', error: 'curated MCP invoker not configured' }
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const raced = await Promise.race([
        invokeTool(`${toolPrefix}${toolSuffix}`, args).then((result) => ({ kind: 'done' as const, result })),
        new Promise<{ kind: 'timeout' }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), callTimeoutMs)
          if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
            ;(timer as unknown as { unref: () => void }).unref()
          }
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (raced.kind === 'timeout') {
        lastConnected = false
        lastErrorCode = 'mcp-timeout'
        return { ok: false, code: 'mcp-timeout', error: `curated MCP ${toolSuffix} timed out after ${callTimeoutMs}ms` }
      }
      if (!raced.result || !raced.result.ok) {
        const classified = classifySafeErrorCode(raced.result?.error)
        if (classified === 'mcp-offline' || classified === 'mcp-tool-unavailable' || classified === 'mcp-timeout') {
          lastConnected = false
        }
        lastErrorCode = classified
        return { ok: false, code: 'mcp-error', result: raced.result, error: classified }
      }
      lastConnected = true
      lastSuccessfulCheckAt = now()
      lastErrorCode = null
      return { ok: true, code: 'ok', result: raced.result }
    } catch {
      if (timer !== null) clearTimeout(timer)
      lastConnected = false
      lastErrorCode = 'mcp-exception'
      return { ok: false, code: 'mcp-error', error: 'mcp-exception' }
    }
  }

  /* Split multi-line remote text into per-item entries so 1 secret or retracted line never drops unrelated context! */
  const normalizeRemoteItems = (res: CuratedMcpToolResult | undefined): readonly { readonly text: string; readonly canonicalOriginKey: string }[] => {
    if (!res) return []
    if (Array.isArray(res.items) && res.items.length > 0) {
      return res.items
        .filter((it) => it && typeof it.text === 'string' && it.text.trim().length > 0 && !containsSensitiveSecretText(it.text))
        .map((it, idx) => ({
          text: it.text.trim(),
          canonicalOriginKey: (it.canonicalOriginKey || `remote-item-${idx}`).trim(),
        }))
    }
    const raw = String(res.text || '').trim()
    if (!raw) return []
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^#{1,6}\s/.test(l))
    if (lines.length <= 1) {
      if (containsSensitiveSecretText(raw)) return []
      const m = raw.match(/\[origin:([^\]]+)\]/)
      return [{ text: raw, canonicalOriginKey: m?.[1]?.trim() || 'remote-context' }]
    }
    const parsed: { readonly text: string; readonly canonicalOriginKey: string }[] = []
    lines.forEach((line, idx) => {
      if (containsSensitiveSecretText(line)) return
      const m = line.match(/\[origin:([^\]]+)\]/)
      parsed.push({
        text: line,
        canonicalOriginKey: m?.[1]?.trim() || `remote-line-${idx}`,
      })
    })
    return parsed
  }

  const loadQueue = async (): Promise<PendingRemoteReconciliation[]> => {
    const saved = await store.kvGet<PendingRemoteReconciliation[]>(RECONCILE_KV_KEY)
    const list = Array.isArray(saved) ? [...saved] : []
    cachedPendingRetractions = list.filter((x) => x.status === 'pending-reconcile').length
    return list
  }

  const saveQueue = async (items: readonly PendingRemoteReconciliation[]): Promise<void> => {
    /* Retain ALL pending reconciliations (never drop pending-reconcile tombstones) while trimming old reconciled entries */
    const pendingOnly = items.filter((x) => x.status === 'pending-reconcile')
    const reconciledOnly = items.filter((x) => x.status !== 'pending-reconcile').slice(-64)
    const next = [...reconciledOnly, ...pendingOnly]
    cachedPendingRetractions = pendingOnly.length
    await store.kvSet(RECONCILE_KV_KEY, next)
  }

  const loadTombstoneIndex = async (): Promise<RetractedTombstoneIndex> => {
    const saved = await store.kvGet<RetractedTombstoneIndex>(CURATED_RETRACTED_TOMBSTONES_KV_KEY)
    return {
      origins: Array.isArray(saved?.origins) ? [...saved.origins] : [],
      normalizedTexts: Array.isArray(saved?.normalizedTexts) ? [...saved.normalizedTexts] : [],
    }
  }

  const addTombstoneEntry = async (originKey: string | null | undefined, text: string | null | undefined): Promise<void> => {
    const idx = await loadTombstoneIndex()
    let changed = false
    if (originKey && originKey.trim() && !idx.origins.includes(originKey.trim())) {
      idx.origins.push(originKey.trim())
      changed = true
    }
    const norm = text ? normalizeCuratedMemoryText(text) : ''
    if (norm.length >= 4 && !idx.normalizedTexts.includes(norm)) {
      idx.normalizedTexts.push(norm)
      changed = true
    }
    if (changed) {
      await store.kvSet(CURATED_RETRACTED_TOMBSTONES_KV_KEY, idx)
    }
  }

  /* Restore dedicated tombstone index + local retracted records + pending forget queue so forgotten items NEVER resurrect! */
  const filterTombstonedRemoteItems = async (
    items: readonly { readonly text: string; readonly canonicalOriginKey: string }[],
  ): Promise<readonly { readonly text: string; readonly canonicalOriginKey: string }[]> => {
    if (items.length === 0) return items
    const [tombIdx, retractedRecs, pendingQueue] = await Promise.all([
      loadTombstoneIndex().catch(() => ({ origins: [] as string[], normalizedTexts: [] as string[] })),
      store.listRecords({ status: 'retracted', limit: 2048 }).catch(() => [] as readonly CanonicalMemoryRecord[]),
      loadQueue().catch(() => [] as PendingRemoteReconciliation[]),
    ])
    const blockedOrigins = new Set<string>(tombIdx.origins)
    const blockedTexts = new Set<string>(tombIdx.normalizedTexts)
    for (const r of retractedRecs) {
      if (r.canonicalOriginKey) blockedOrigins.add(r.canonicalOriginKey.trim())
      if (r.content) {
        const n = normalizeCuratedMemoryText(r.content)
        if (n.length >= 4) blockedTexts.add(n)
      }
    }
    for (const q of pendingQueue) {
      if (q.status !== 'pending-reconcile') continue
      if (q.canonicalOriginKey) blockedOrigins.add(q.canonicalOriginKey.trim())
      if (q.targetText) {
        const n = normalizeCuratedMemoryText(q.targetText)
        if (n.length >= 4) blockedTexts.add(n)
      }
    }
    if (blockedOrigins.size === 0 && blockedTexts.size === 0) return items
    return items.filter((it) => {
      if (it.canonicalOriginKey && blockedOrigins.has(it.canonicalOriginKey.trim())) return false
      const norm = normalizeCuratedMemoryText(it.text)
      if (blockedTexts.has(norm)) return false
      for (const bt of blockedTexts) {
        if (bt.length >= 8 && norm.includes(bt)) return false
      }
      return true
    })
  }

  const buildSanitizedStatus = (): CuratedMcpSanitizedStatus => {
    const providerAvailability: CuratedMcpSanitizedStatus['providerAvailability'] = !enabled
      ? 'disabled'
      : lastConnected && lastErrorCode === null
        ? 'ready'
        : invokeTool
          ? 'degraded'
          : 'unavailable'
    return Object.freeze({
      enabled,
      connected: enabled && lastConnected,
      providerAvailability,
      probeStage: lastProbeStage,
      availableCapabilities: lastCapabilities,
      lastSuccessfulCheckAt,
      cacheState: Object.freeze({
        entries: cache.size,
        ttlMs: cacheTtlMs,
        inFlight: inFlightRequests.size,
      }),
      pendingRetractions: cachedPendingRetractions,
      lastErrorCode,
    })
  }

  return {
    async probeCapabilities() {
      const ts = now()
      if (!enabled || !invokeTool) {
        lastProbeStage = 'unconfigured'
        lastConnected = false
        lastCapabilities = Object.freeze([])
        lastErrorCode = enabled ? 'mcp-unconfigured' : 'disabled'
        return Object.freeze({
          stage: lastProbeStage,
          connected: false,
          availableCapabilities: lastCapabilities,
          checkedAt: ts,
          errorCode: lastErrorCode,
        })
      }
      /* Stage 1: configured */
      lastProbeStage = 'configured'

      /* Stage 2: online (via real ctx.mcpManager.list() status if provided) */
      if (typeof isServerOnline === 'function') {
        let online = false
        try {
          online = Boolean(isServerOnline())
        } catch {
          online = false
        }
        if (!online) {
          lastConnected = false
          lastCapabilities = Object.freeze([])
          lastErrorCode = 'mcp-offline'
          return Object.freeze({
            stage: 'configured',
            connected: false,
            availableCapabilities: lastCapabilities,
            checkedAt: ts,
            errorCode: 'mcp-offline',
          })
        }
        lastProbeStage = 'online'
      }

      /* Stage 3: toolsRegistered (only report genuinely discovered tools — NEVER fabricate unverified tools!) */
      let discoveredCaps: string[] = []
      if (typeof availableToolNames === 'function') {
        try {
          const allNames = availableToolNames()
          discoveredCaps = KNOWN_CAPABILITIES.filter((cap) => allNames.includes(`${toolPrefix}${cap}`))
        } catch {
          discoveredCaps = []
        }
      }
      if (discoveredCaps.length > 0) {
        lastProbeStage = 'toolsRegistered'
      }

      /* Stage 4: callable (verify real status call) */
      const statusRes = await callWithTimeout('status', {})
      if (!statusRes.ok) {
        lastConnected = false
        lastCapabilities = Object.freeze(discoveredCaps)
        return Object.freeze({
          stage: lastProbeStage,
          connected: false,
          availableCapabilities: lastCapabilities,
          checkedAt: ts,
          errorCode: lastErrorCode || 'mcp-error',
        })
      }
      lastProbeStage = 'callable'

      /* Stage 5: confirmed (status verified + at least status/read capability truthfully reported) */
      const verifiedCaps = discoveredCaps.length > 0 ? discoveredCaps : ['status']
      lastConnected = true
      lastProbeStage = 'confirmed'
      lastCapabilities = Object.freeze(verifiedCaps)
      lastSuccessfulCheckAt = ts
      lastErrorCode = null
      return Object.freeze({
        stage: 'confirmed',
        connected: true,
        availableCapabilities: lastCapabilities,
        checkedAt: ts,
        errorCode: null,
      })
    },

    async getStatus() {
      await loadQueue().catch(() => {})
      return buildSanitizedStatus()
    },

    getStatusSync() {
      return buildSanitizedStatus()
    },

    async fetchContext(input) {
      const td = String(input.callerTrustDomain || 'external-untrusted').trim().toLowerCase()
      if (!isLocalTrustDomain(td)) {
        return { ok: false, code: 'trust-domain-forbidden', degraded: false, text: '', items: [] }
      }
      const budget = Math.max(100, Math.min(4000, Math.floor(input.budget ?? 1200)))
      const subj = String(input.subjectId || 'default').trim()
      const proj = String(input.projectId || 'default').trim()
      const authRev = Number.isFinite(input.authRevision) ? Number(input.authRevision) : 0
      const scope = String(input.scope || 'default').trim()
      const cacheKey = JSON.stringify([subj, proj, authRev, td, scope, input.task.trim(), budget])
      const ts = now()
      const hit = cache.get(cacheKey)
      if (hit && hit.expiresAt > ts) {
        const filteredItems = await filterTombstonedRemoteItems(hit.items)
        return { ok: true, code: 'ok', degraded: false, text: filteredItems.map((i) => i.text).join('\n'), items: filteredItems }
      }
      const pendingReq = inFlightRequests.get(cacheKey)
      if (pendingReq) return await pendingReq

      const run = (async () => {
        const res = await callWithTimeout('context', { task: input.task.trim(), budget })
        if (!res.ok) {
          return { ok: false as const, code: res.code, degraded: true, text: '', items: [] as readonly { readonly text: string; readonly canonicalOriginKey: string }[] }
        }
        const sanitizedItems = normalizeRemoteItems(res.result)
        const items = await filterTombstonedRemoteItems(sanitizedItems)
        const text = items.map((i) => i.text).join('\n')
        if (cache.size >= 128) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        /* Store ONLY sanitized items in RAM cache (zero raw secret text retained!). */
        cache.set(cacheKey, { expiresAt: now() + cacheTtlMs, items })
        return { ok: true as const, code: 'ok' as const, degraded: false, text, items }
      })()

      inFlightRequests.set(cacheKey, run)
      try {
        return await run
      } finally {
        inFlightRequests.delete(cacheKey)
      }
    },

    async queryFederatedContext(input) {
      const td = String(input.callerTrustDomain || 'external-untrusted').trim().toLowerCase()
      const localHits = await store.searchFts({
        query: input.task,
        subjectId: input.subjectId,
        callerTrustDomain: td,
        nowMs: input.nowMs ?? now(),
        limit: 12,
      })
      const localRecords = localHits.map((h) => h.record)

      let remoteItems: readonly { readonly text: string; readonly canonicalOriginKey: string }[] = []
      let remoteUsed = false
      let remoteDegraded = false

      if (isLocalTrustDomain(td)) {
        const ctxRes = await this.fetchContext({
          task: input.task,
          budget: input.budget,
          callerTrustDomain: td,
          subjectId: input.subjectId,
          projectId: input.projectId,
          authRevision: input.authRevision,
          scope: input.scope,
        })
        if (ctxRes.ok) {
          remoteItems = ctxRes.items
          remoteUsed = true
        } else {
          remoteDegraded = ctxRes.degraded
        }
      }

      /* Deduplicate canonicalOriginKey across local + remote so the same source NEVER double-counts! */
      const uniqueOrigins = new Set<string>()
      for (const r of localRecords) {
        if (r.canonicalOriginKey) uniqueOrigins.add(r.canonicalOriginKey)
      }
      for (const it of remoteItems) {
        if (it.canonicalOriginKey) uniqueOrigins.add(it.canonicalOriginKey)
      }

      return Object.freeze({
        ok: true,
        localRecords: Object.freeze(localRecords),
        remoteItems: Object.freeze(remoteItems),
        remoteUsed,
        remoteDegraded,
        independentOriginCount: uniqueOrigins.size,
      })
    },

    async rememberDurableFact(input) {
      const td = String(input.sourceTrustDomain || 'external-untrusted').trim().toLowerCase()
      if (!isLocalTrustDomain(td) || !VERIFIED_HUMAN_INPUTS.has(String(input.trustedInputSource || '').trim().toLowerCase())) {
        return { ok: false, code: 'untrusted-source-forbidden' }
      }
      const fact = String(input.fact || '').trim()
      if (!fact || containsSensitiveSecretText(fact)) {
        return { ok: false, code: 'secret-or-empty-filtered' }
      }
      if (!input.humanConfirmed) {
        return { ok: false, code: 'requires-human-confirmation' }
      }
      const res = await callWithTimeout('remember', { fact, ...(input.project ? { project: true } : {}) })
      if (!res.ok) return { ok: false, code: res.code, error: res.error }
      cache.clear()
      return { ok: true, code: 'ok' }
    },

    async retractFederated(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const existingRec = await store.getRecord(input.recordId).catch(() => null)
      /* Step 1: Local retraction & persistent tombstone index take effect IMMEDIATELY regardless of remote status! */
      const localRes = await dualTrack.retractMemoryWithPropagation(input.recordId, input.reason || 'federated-retract', ts)
      const targetText = String(input.remoteForgetText || '').trim()
      await addTombstoneEntry(existingRec?.canonicalOriginKey ?? null, targetText || existingRec?.content || null).catch(() => {})
      cache.clear()

      if (!targetText) {
        return Object.freeze({
          ok: true,
          localRetracted: localRes.ok,
          remoteStatus: 'skipped-ambiguous-target',
          retractedIds: localRes.retractedIds,
        })
      }

      if (!invokeTool || !enabled) {
        const q = await loadQueue()
        q.push({
          reconciliationId: `rec-${input.recordId}-${ts}`,
          recordId: input.recordId,
          remoteTool: `${toolPrefix}forget`,
          targetText,
          canonicalOriginKey: existingRec?.canonicalOriginKey ?? null,
          status: 'pending-reconcile',
          lastError: 'remote-mcp-unavailable',
          createdAt: ts,
          updatedAt: ts,
        })
        await saveQueue(q)
        return Object.freeze({
          ok: true,
          localRetracted: localRes.ok,
          remoteStatus: 'remote-unavailable',
          retractedIds: localRes.retractedIds,
        })
      }

      const remoteRes = await callWithTimeout('forget', { text: targetText })
      if (remoteRes.ok) {
        return Object.freeze({
          ok: true,
          localRetracted: localRes.ok,
          remoteStatus: 'reconciled',
          retractedIds: localRes.retractedIds,
        })
      }

      /* Remote forget failed -> persist honest pending reconciliation entry; NEVER pretend remote succeeded! */
      const q = await loadQueue()
      q.push({
        reconciliationId: `rec-${input.recordId}-${ts}`,
        recordId: input.recordId,
        remoteTool: `${toolPrefix}forget`,
        targetText,
        canonicalOriginKey: existingRec?.canonicalOriginKey ?? null,
        status: 'pending-reconcile',
        lastError: remoteRes.error || remoteRes.code,
        createdAt: ts,
        updatedAt: ts,
      })
      await saveQueue(q)
      return Object.freeze({
        ok: true,
        localRetracted: localRes.ok,
        remoteStatus: 'pending-reconcile',
        retractedIds: localRes.retractedIds,
      })
    },

    async listPendingReconciliations() {
      const q = await loadQueue()
      return Object.freeze(q.filter((item) => item.status === 'pending-reconcile'))
    },
  }
}
