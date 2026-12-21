/* Spec 026 · G4 (IR-4 + CM-2): Host-Resident Unified Memory & Wife MCP Runtime Controller.
 * Extracted from core-plugin.ts to preserve slim composition-root discipline (Rv-5).
 *
 * Guarantees:
 *  - Default SQLite store lives strictly inside host user data dir (DSH_HOME / ~/.dsh/amadeus-memory),
 *    NEVER inside bundles/, app/, or reference/.
 *  - Connects to @local/wife-dsh EXCLUSIVELY via real DSH 0.3.0-rc.4 public ctx.tools
 *    (1-arg ToolExecutionInput { callId, name, arguments, signal }) and ctx.mcpManager seams.
 *  - Exposes sanitized curatedMcpStatus with ZERO memory content and ZERO file paths.
 */
import { homedir } from 'node:os'
import { dirname, join, normalize, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  createStageDMemoryHarness,
  importCuratedMemoriesReadOnly,
  type CuratedMcpImportSummary,
  type CuratedMcpSanitizedStatus,
  type CuratedMcpToolResult,
  type CuratedReadOnlyImportResult,
  type FederatedContextResult,
} from './index.ts'

export interface HostMemoryRuntimeOptions {
  readonly ctx: Context
  readonly principalId: string
  readonly personaId: string
  readonly memoryDbPath?: string | null
  readonly memoryAssetDir?: string | null
  readonly curatedMcpEnabled?: boolean
  readonly curatedMcpToolPrefix?: string
  readonly callTimeoutMs?: number
  readonly autoImportFromWife?: boolean
  readonly wifeFallbackDir?: string | null
}

interface DshToolExecutionInputLike {
  readonly callId: string
  readonly name: string
  readonly arguments: Record<string, unknown>
  readonly signal: AbortSignal
}

interface DshToolDefinitionLike {
  readonly name?: string
  execute?(args: Record<string, unknown>, exec?: { readonly callId?: string; readonly signal?: AbortSignal }): Promise<unknown>
}

interface DshToolsServiceLike {
  get?(name: string): DshToolDefinitionLike | undefined
  getAll?(scope?: unknown): readonly DshToolDefinitionLike[]
  names?(scope?: unknown): { readonly restrictable?: Iterable<string>; readonly known?: Iterable<string> }
  schemas?(): readonly { readonly name?: string }[]
  list?(): readonly { readonly name?: string }[]
  execute?(...args: unknown[]): Promise<{
    readonly ok?: boolean
    readonly isError?: boolean
    readonly results?: readonly { readonly callId?: string; readonly result?: unknown }[]
    readonly content?: readonly { readonly type?: string; readonly text?: string }[]
    readonly error?: { readonly message?: string; readonly code?: string; readonly info?: { readonly code?: string } } | string
    readonly value?: unknown
  }>
}

interface DshMcpManagerLike {
  list?(): readonly { readonly name?: string; readonly status?: string }[]
  callTool?(serverName: string, toolName: string, args: Record<string, unknown>): Promise<unknown>
  listTools?(): readonly { readonly name?: string; readonly server?: string }[]
}

function readCtxServiceSafe<T>(ctx: Context, name: string): T | null {
  try {
    const fn = (ctx as unknown as { get?: (k: string) => unknown }).get
    if (typeof fn === 'function') {
      const val = fn.call(ctx, name)
      return (val as T) ?? null
    }
  } catch {
    /* ignore */
  }
  return null
}

function extractTextFromMcpOutput(raw: unknown): { readonly ok: boolean; readonly text: string; readonly error?: string } {
  if (raw === null || raw === undefined) {
    return { ok: false, text: '', error: 'mcp-empty-response' }
  }
  if (typeof raw !== 'object') {
    return { ok: true, text: typeof raw === 'string' ? raw : String(raw) }
  }
  const rec = raw as {
    readonly ok?: boolean
    readonly isError?: boolean
    readonly content?: readonly { readonly type?: string; readonly text?: string }[]
    readonly items?: readonly (string | { readonly text?: string; readonly content?: string })[]
    readonly text?: string
    readonly error?: { readonly message?: string; readonly code?: string; readonly info?: { readonly code?: string } } | string
    readonly value?: unknown
  }
  const valueRec = rec.value && typeof rec.value === 'object' ? (rec.value as { readonly content?: readonly { readonly text?: string }[]; readonly text?: unknown; readonly items?: readonly (string | { readonly text?: string })[] }) : null
  const textParts = Array.isArray(rec.content)
    ? rec.content
        .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0)
        .map((c) => c.text!.trim())
    : Array.isArray(rec.items)
      ? rec.items
          .map((it) => (typeof it === 'string' ? it.trim() : typeof it?.text === 'string' ? it.text.trim() : typeof it?.content === 'string' ? it.content.trim() : ''))
          .filter(Boolean)
      : typeof rec.text === 'string' && rec.text.trim()
        ? [rec.text.trim()]
        : typeof rec.value === 'string' && rec.value.trim()
          ? [rec.value.trim()]
          : valueRec && Array.isArray(valueRec.content)
            ? valueRec.content
                .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0)
                .map((c) => c.text!.trim())
            : valueRec && typeof valueRec.text === 'string' && valueRec.text.trim()
              ? [valueRec.text.trim()]
              : valueRec && Array.isArray(valueRec.items)
                ? valueRec.items
                    .map((it) => (typeof it === 'string' ? it.trim() : typeof it?.text === 'string' ? it.text.trim() : ''))
                    .filter(Boolean)
                : []
  if (rec.isError === true || rec.ok === false) {
    const errMsg =
      typeof rec.error === 'string'
        ? rec.error
        : typeof rec.error?.code === 'string'
          ? rec.error.code
          : typeof rec.error?.info?.code === 'string'
            ? rec.error.info.code
            : typeof rec.error?.message === 'string'
              ? rec.error.message
              : textParts[0] || 'mcp-tool-error'
    return { ok: false, text: '', error: errMsg }
  }
  return { ok: true, text: textParts.join('\n') }
}

const FORBIDDEN_PACKAGE_SEGMENT_RE = /(?:^|[\\/])(?:bundles[\\/]amadeus|bundles[\\/]amadeus-core-host|reference[\\/]upstream)(?:[\\/]|$)/i

function assertSafeHostMemoryPath(p: string): string {
  const resolved = normalize(resolve(p))
  if (FORBIDDEN_PACKAGE_SEGMENT_RE.test(resolved)) {
    throw new RangeError('Memory DB/asset path cannot reside inside release bundle or reference directories')
  }
  return resolved
}

export function resolveDefaultHostMemoryPaths(
  dbOverride?: string | null,
  assetOverride?: string | null,
): { readonly dbPath: string; readonly assetDir: string } {
  if (typeof dbOverride === 'string' && dbOverride.trim()) {
    const resolvedDb = assertSafeHostMemoryPath(dbOverride.trim())
    const resolvedAsset =
      typeof assetOverride === 'string' && assetOverride.trim()
        ? assertSafeHostMemoryPath(assetOverride.trim())
        : join(dirname(resolvedDb), 'assets')
    return { dbPath: resolvedDb, assetDir: resolvedAsset }
  }
  const baseHostDir =
    typeof process.env['DSH_HOME'] === 'string' && process.env['DSH_HOME'].trim()
      ? resolve(process.env['DSH_HOME'].trim())
      : join(homedir(), '.dsh')
  const memRoot = join(baseHostDir, 'amadeus-memory')
  return {
    dbPath: assertSafeHostMemoryPath(join(memRoot, 'memory.sqlite')),
    assetDir:
      typeof assetOverride === 'string' && assetOverride.trim()
        ? assertSafeHostMemoryPath(assetOverride.trim())
        : assertSafeHostMemoryPath(join(memRoot, 'assets')),
  }
}

export type StageDMemoryHarnessInstance = Awaited<ReturnType<typeof createStageDMemoryHarness>>

export interface HostMemoryRuntime {
  readonly dbPath: string
  readonly assetDir: string
  ensureHarness(): Promise<StageDMemoryHarnessInstance>
  getCuratedMcpStatus(runProbe?: boolean): Promise<CuratedMcpSanitizedStatus>
  getCuratedMcpStatusSync(): CuratedMcpSanitizedStatus
  queryUnifiedMemory(input: {
    readonly query: string
    readonly callerTrustDomain: string
    readonly subjectId?: string
    readonly projectId?: string
    readonly authRevision?: number
    readonly scope?: string
    readonly budget?: number
    readonly nowMs?: number
  }): Promise<FederatedContextResult>
  rememberUnifiedMemory(input: {
    readonly fact: string
    readonly project?: boolean
    readonly sourceTrustDomain: string
    readonly trustedInputSource: string
    readonly humanConfirmed: boolean
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly error?: string }>
  retractUnifiedMemory(input: {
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
  importCuratedMemoryFromWife(opts?: {
    readonly dryRun?: boolean
    readonly fallbackWifeDir?: string | null
    readonly allowDefaultDirFallback?: boolean
  }): Promise<CuratedReadOnlyImportResult>
  dispose(): Promise<void>
}

export function createHostMemoryRuntime(options: HostMemoryRuntimeOptions): HostMemoryRuntime {
  const { ctx, principalId, personaId } = options
  const curatedMcpEnabled = options.curatedMcpEnabled !== false
  const curatedMcpToolPrefix = String(options.curatedMcpToolPrefix || 'mcp__wife__')
  const serverName = curatedMcpToolPrefix.replace(/^mcp__/, '').replace(/__$/, '') || 'wife'
  const callTimeoutMs = Math.max(50, Math.min(20_000, Math.floor(options.callTimeoutMs ?? 3000)))
  const autoImportFromWife = options.autoImportFromWife !== false
  const wifeFallbackDir = typeof options.wifeFallbackDir === 'string' && options.wifeFallbackDir.trim() ? options.wifeFallbackDir.trim() : null
  const { dbPath, assetDir } = resolveDefaultHostMemoryPaths(options.memoryDbPath, options.memoryAssetDir)

  let harness: StageDMemoryHarnessInstance | null = null
  let initPromise: Promise<StageDMemoryHarnessInstance> | null = null
  let disposed = false
  let callSeq = 0
  let lastImportSummary: CuratedMcpImportSummary | null = null
  let importInFlight: Promise<CuratedReadOnlyImportResult | null> | null = null
  let probeInFlight: Promise<void> | null = null
  let backoffTimer: ReturnType<typeof setTimeout> | null = null
  let toolsChangeDisposer: (() => void) | null = null
  let backoffAttempt = 0
  const BACKOFF_DELAYS_MS = [120, 400, 1200, 3500, 8000] as const

  const isServerOnline = (): boolean => {
    const mcpMgr = readCtxServiceSafe<DshMcpManagerLike>(ctx, 'mcpManager')
    if (mcpMgr && typeof mcpMgr.list === 'function') {
      try {
        const servers = mcpMgr.list()
        const hit = servers.find((s) => s && String(s.name || '').trim() === serverName)
        if (hit) {
          return String(hit.status || '').toLowerCase() !== 'disconnected'
        }
      } catch {
        /* fall through */
      }
    }
    const names = discoverAvailableToolNames()
    return names.some((n) => n.startsWith(curatedMcpToolPrefix))
  }

  const discoverAvailableToolNames = (): readonly string[] => {
    const names = new Set<string>()
    const toolsSvc = readCtxServiceSafe<DshToolsServiceLike>(ctx, 'tools')
    if (toolsSvc) {
      if (typeof toolsSvc.getAll === 'function') {
        try {
          for (const item of toolsSvc.getAll() ?? []) {
            if (item && typeof item.name === 'string' && item.name.trim()) names.add(item.name.trim())
          }
        } catch {
          /* unscoped root may not be ready yet; fall through to names() */
        }
      }
      if (typeof toolsSvc.names === 'function') {
        try {
          const nRes = toolsSvc.names()
          for (const n of nRes?.known ?? []) if (typeof n === 'string' && n.trim()) names.add(n.trim())
          for (const n of nRes?.restrictable ?? []) if (typeof n === 'string' && n.trim()) names.add(n.trim())
        } catch {
          /* ignore */
        }
      }
      if (names.size === 0) {
        try {
          const list = toolsSvc.schemas?.() ?? toolsSvc.list?.() ?? []
          for (const item of list) {
            if (item && typeof item.name === 'string' && item.name.trim()) names.add(item.name.trim())
          }
        } catch {
          /* ignore */
        }
      }
    }
    const mcpMgr = readCtxServiceSafe<DshMcpManagerLike>(ctx, 'mcpManager')
    try {
      const mList = mcpMgr?.listTools?.() ?? []
      for (const item of mList) {
        if (item && typeof item.name === 'string' && item.name.trim()) {
          const n = item.name.trim()
          names.add(n)
          if (item.server && !n.startsWith('mcp__')) {
            names.add(`mcp__${item.server}__${n}`)
          }
        }
      }
    } catch {
      /* ignore */
    }
    return [...names]
  }

  const invokeDshCuratedMcpTool = async (
    toolName: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<CuratedMcpToolResult> => {
    if (!curatedMcpEnabled) {
      return { ok: false, error: 'disabled' }
    }
    const toolsSvc = readCtxServiceSafe<DshToolsServiceLike>(ctx, 'tools')
    if (toolsSvc && typeof toolsSvc.execute === 'function') {
      const registered = discoverAvailableToolNames()
      const knownInTools = registered.length === 0 || registered.includes(toolName)
      if (knownInTools) {
        const ac = new AbortController()
        let abortTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
          try {
            ac.abort('mcp-timeout')
          } catch {
            /* ignore */
          }
        }, callTimeoutMs)
        if (typeof (abortTimer as unknown as { unref?: () => void }).unref === 'function') {
          ;(abortTimer as unknown as { unref: () => void }).unref()
        }
        const cid = `amadeus-mem-${++callSeq}-${Date.now()}`
        const isDshBatchToolsService =
          typeof toolsSvc.getAll === 'function' || typeof toolsSvc.names === 'function'
        try {
          /* Real DSH 0.3.0-rc.4 ToolsService.execute takes batch input:
           * { calls: [{ id, name, arguments: JSON.stringify(args) }], signal } and returns { results: [{ callId, result }] }.
           * Legacy test mocks use 1-arg { callId, name, arguments, signal } or 2-arg (toolName, args). */
          let rawOut: unknown
          if (isDshBatchToolsService) {
            try {
              const batchOut = await toolsSvc.execute({
                calls: [{ id: cid, name: toolName, arguments: JSON.stringify({ ...args }) }],
                signal: ac.signal,
              })
              if (batchOut && Array.isArray(batchOut.results) && batchOut.results.length > 0) {
                const entry = batchOut.results[0] as Record<string, unknown> | undefined
                if (entry && (entry.isError === true || entry.error !== undefined)) {
                  rawOut = {
                    isError: true,
                    error: entry.error ?? (typeof entry.result === 'string' ? entry.result : 'mcp-tool-error'),
                    content: Array.isArray(entry.content) ? entry.content : undefined,
                  }
                } else if (entry && 'result' in entry) {
                  rawOut = entry.result
                } else {
                  rawOut = entry
                }
              } else {
                rawOut = batchOut
              }
            } catch (batchErr) {
              /* Fallback if unscoped selectRoot throws ToolRegistryUnavailableError: invoke tool definition directly! */
              const def = typeof toolsSvc.get === 'function' ? toolsSvc.get(toolName) : undefined
              if (def && typeof def.execute === 'function') {
                rawOut = await def.execute({ ...args }, { callId: cid, signal: ac.signal })
              } else {
                throw batchErr
              }
            }
          } else {
            const useLegacyTwoArg = typeof toolsSvc.get !== 'function' && toolsSvc.execute.length >= 2
            rawOut = useLegacyTwoArg
              ? await toolsSvc.execute(toolName, { ...args })
              : await toolsSvc.execute({
                  callId: cid,
                  name: toolName,
                  arguments: { ...args },
                  signal: ac.signal,
                } satisfies DshToolExecutionInputLike)
          }
          const extracted = extractTextFromMcpOutput(rawOut)
          if (extracted.ok) return extracted
          /* If ToolRuntime reported UNKNOWN_TOOL, fall through to mcpManager.callTool below! */
          if (!/unknown[\s_-]?tool|not[\s_-]?found/i.test(String(extracted.error || ''))) {
            return extracted
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (!/unknown[\s_-]?tool|not[\s_-]?found/i.test(msg)) {
            return { ok: false, error: msg }
          }
        } finally {
          if (abortTimer !== null) {
            clearTimeout(abortTimer)
            abortTimer = null
          }
        }
      }
    }
    const mcpMgr = readCtxServiceSafe<DshMcpManagerLike>(ctx, 'mcpManager')
    if (mcpMgr && typeof mcpMgr.callTool === 'function' && toolName.startsWith(curatedMcpToolPrefix)) {
      const suffix = toolName.slice(curatedMcpToolPrefix.length)
      try {
        const out = await mcpMgr.callTool(serverName, suffix, { ...args })
        return extractTextFromMcpOutput(out)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return { ok: false, error: 'mcp-tool-unavailable' }
  }

  const invokeShowWithTimeout = async (): Promise<CuratedMcpToolResult> => {
    if (!curatedMcpEnabled) return { ok: false, error: 'disabled' }
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const raced = await Promise.race([
        invokeDshCuratedMcpTool(`${curatedMcpToolPrefix}show`, {}).then((res) => ({ kind: 'done' as const, res })),
        new Promise<{ kind: 'timeout' }>((resolveTimeout) => {
          timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), callTimeoutMs)
          if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
            ;(timer as unknown as { unref: () => void }).unref()
          }
        }),
      ])
      if (timer !== null) clearTimeout(timer)
      if (raced.kind === 'timeout') return { ok: false, error: 'mcp-timeout' }
      return raced.res
    } catch (err) {
      if (timer !== null) clearTimeout(timer)
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const ensureHarness = async (): Promise<StageDMemoryHarnessInstance> => {
    if (disposed) {
      throw new Error('host-memory-runtime-disposed')
    }
    if (harness) return harness
    if (initPromise) return await initPromise
    initPromise = createStageDMemoryHarness({
      dbPath,
      assetDir,
      curatedMcpEnabled,
      curatedMcpToolPrefix,
      curatedMcpAvailableToolNames: discoverAvailableToolNames,
      curatedMcpIsServerOnline: isServerOnline,
      curatedMcpInvoker: curatedMcpEnabled ? invokeDshCuratedMcpTool : null,
    })
      .then((h) => {
        harness = h
        if (disposed) {
          harness = null
          void h.dispose().catch(() => {})
          throw new Error('host-memory-runtime-disposed')
        }
        return h
      })
      .catch((err) => {
        initPromise = null
        throw err
      })
    return await initPromise
  }

  const defaultOfflineStatus = (): CuratedMcpSanitizedStatus =>
    Object.freeze({
      enabled: curatedMcpEnabled,
      connected: false,
      providerAvailability: curatedMcpEnabled ? 'degraded' : 'disabled',
      probeStage: curatedMcpEnabled ? 'configured' : 'unconfigured',
      availableCapabilities: Object.freeze([]),
      lastSuccessfulCheckAt: null,
      cacheState: Object.freeze({ entries: 0, ttlMs: 90_000, inFlight: 0 }),
      pendingRetractions: 0,
      lastErrorCode: null,
    })

  const attachImportSummary = (st: CuratedMcpSanitizedStatus): CuratedMcpSanitizedStatus =>
    Object.freeze({
      ...st,
      ...(lastImportSummary ? { lastImportSummary } : {}),
    })

  const runReadOnlyImportInternal = async (opts: {
    readonly dryRun?: boolean
    readonly fallbackWifeDir?: string | null
    readonly allowDefaultDirFallback?: boolean
  } = {}): Promise<CuratedReadOnlyImportResult> => {
    const h = await ensureHarness()
    const fallbackDir =
      typeof opts.fallbackWifeDir === 'string' && opts.fallbackWifeDir.trim()
        ? opts.fallbackWifeDir.trim()
        : opts.allowDefaultDirFallback
          ? wifeFallbackDir || join(homedir(), '.wife')
          : null
    const res = await importCuratedMemoriesReadOnly({
      store: h.store,
      subjectId: personaId,
      principalId,
      dryRun: opts.dryRun,
      invokeMcpShow: curatedMcpEnabled ? invokeShowWithTimeout : null,
      fallbackWifeDir: fallbackDir,
    })
    if (!opts.dryRun && res.ok) {
      /* Store ONLY sanitized numeric counts & mode — ZERO memory text, ZERO host paths! */
      lastImportSummary = Object.freeze({
        importedCount: res.importedCount,
        skippedCount: res.skippedDuplicates,
        tombstoneCount: res.skippedRetracted,
        lastImportAt: Date.now(),
        mode: res.sourceMode,
      })
    }
    return res
  }

  const triggerNonBlockingImportOnce = (): void => {
    if (disposed || !autoImportFromWife || importInFlight) return
    importInFlight = runReadOnlyImportInternal({ allowDefaultDirFallback: Boolean(wifeFallbackDir || curatedMcpEnabled) })
      .catch(() => null)
      .finally(() => {
        importInFlight = null
      })
  }

  const clearBackoffTimer = (): void => {
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer)
      backoffTimer = null
    }
  }

  let pendingReprobeReason: string | null = null
  const runAutoReprobe = (reason: string): void => {
    if (disposed || !curatedMcpEnabled) return
    if (probeInFlight) {
      pendingReprobeReason = reason
      return
    }
    probeInFlight = (async () => {
      try {
        const h = await ensureHarness()
        const probe = await h.curatedBridge.probeCapabilities()
        if (disposed) return
        if (probe.connected && probe.stage === 'confirmed') {
          clearBackoffTimer()
          if (autoImportFromWife && (!lastImportSummary || lastImportSummary.mode !== 'mcp-show')) {
            triggerNonBlockingImportOnce()
          }
          return
        }
        if (reason === 'boot-fallback' && autoImportFromWife && !lastImportSummary && wifeFallbackDir) {
          triggerNonBlockingImportOnce()
        }
      } catch {
        /* isolate background probe failure */
      } finally {
        probeInFlight = null
        if (!disposed && pendingReprobeReason) {
          const nextReason = pendingReprobeReason
          pendingReprobeReason = null
          const cur = harness?.curatedBridge.getStatusSync()
          if (!cur || !cur.connected || cur.probeStage !== 'confirmed') {
            runAutoReprobe(nextReason)
          }
        }
      }
    })()
  }

  const scheduleNextBackoffProbe = (): void => {
    if (disposed || !curatedMcpEnabled || backoffAttempt >= BACKOFF_DELAYS_MS.length) return
    const cur = harness?.curatedBridge.getStatusSync()
    if (cur && cur.connected && cur.probeStage === 'confirmed') return
    const delayMs = BACKOFF_DELAYS_MS[backoffAttempt]!
    backoffAttempt += 1
    clearBackoffTimer()
    backoffTimer = setTimeout(() => {
      backoffTimer = null
      if (disposed) return
      const st = harness?.curatedBridge.getStatusSync()
      if (st && st.connected && st.probeStage === 'confirmed') return
      if (isServerOnline() || backoffAttempt === BACKOFF_DELAYS_MS.length) {
        runAutoReprobe(backoffAttempt === BACKOFF_DELAYS_MS.length ? 'boot-fallback' : 'backoff')
      }
      scheduleNextBackoffProbe()
    }, delayMs)
    if (typeof (backoffTimer as unknown as { unref?: () => void }).unref === 'function') {
      ;(backoffTimer as unknown as { unref: () => void }).unref()
    }
  }

  /* W-2: Subscribe to DSH 0.3.0-rc.4 `tools/change` event so late-mounted @local/wife-dsh immediately self-heals! */
  if (curatedMcpEnabled) {
    try {
      const onFn = (ctx as unknown as { on?: (event: string, listener: () => void) => (() => void) | void }).on
      if (typeof onFn === 'function') {
        const off = onFn.call(ctx, 'tools/change', () => {
          if (disposed) return
          const st = harness?.curatedBridge.getStatusSync()
          if ((!st || !st.connected || st.probeStage !== 'confirmed') && isServerOnline()) {
            runAutoReprobe('tools-change')
          }
        })
        if (typeof off === 'function') toolsChangeDisposer = off
      }
    } catch {
      /* ignore if mock ctx lacks event emitter */
    }
    if (isServerOnline()) {
      queueMicrotask(() => runAutoReprobe('boot-online'))
    } else {
      scheduleNextBackoffProbe()
    }
  }

  return {
    dbPath,
    assetDir,
    ensureHarness,

    async getCuratedMcpStatus(runProbe = false) {
      const h = await ensureHarness()
      const cur = h.curatedBridge.getStatusSync()
      if (runProbe || (!cur.connected && isServerOnline())) {
        await h.curatedBridge.probeCapabilities()
      }
      return attachImportSummary(await h.curatedBridge.getStatus())
    },

    getCuratedMcpStatusSync() {
      if (!harness) return attachImportSummary(defaultOfflineStatus())
      const st = harness.curatedBridge.getStatusSync()
      if (!st.connected && isServerOnline()) {
        runAutoReprobe('lazy-sync-check')
      }
      return attachImportSummary(st)
    },

    async queryUnifiedMemory(input) {
      const h = await ensureHarness()
      const st = h.curatedBridge.getStatusSync()
      if (!st.connected && isServerOnline()) {
        runAutoReprobe('lazy-query-reprobe')
      }
      return await h.curatedBridge.queryFederatedContext({
        task: input.query,
        callerTrustDomain: input.callerTrustDomain,
        subjectId: input.subjectId ?? personaId,
        projectId: input.projectId,
        authRevision: input.authRevision,
        scope: input.scope,
        budget: input.budget,
        nowMs: input.nowMs,
      })
    },

    async rememberUnifiedMemory(input) {
      const h = await ensureHarness()
      return await h.curatedBridge.rememberDurableFact(input)
    },

    async retractUnifiedMemory(input) {
      const h = await ensureHarness()
      return await h.curatedBridge.retractFederated(input)
    },

    async importCuratedMemoryFromWife(opts = {}) {
      return await runReadOnlyImportInternal(opts)
    },

    async dispose() {
      disposed = true
      clearBackoffTimer()
      if (toolsChangeDisposer) {
        try {
          toolsChangeDisposer()
        } catch {
          /* ignore */
        }
        toolsChangeDisposer = null
      }
      if (harness) {
        const h = harness
        harness = null
        initPromise = null
        await h.dispose().catch(() => {})
      } else if (initPromise) {
        const p = initPromise
        initPromise = null
        await p
          .then((h) => h.dispose())
          .catch(() => {})
      }
    },
  }
}
