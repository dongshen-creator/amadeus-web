/* Problem-agnostic 5s foreground blocking guardrail for the amadeus-router preset.
 * Pure Cordis functional plugin (NOT a Service -> zero leakedServices inside AgentPreset).
 * Strictly scopes to synchronous blocking Shell tools (pwsh / bash / shell) so non-shell tools
 * (web_search, web_fetch, vision_look, document, mcp__*, session tools) are NEVER falsely killed,
 * while preserving dsh-tool-pwsh's native promoteOnTimeout smooth background promotion. */
import type { Context } from '@deepseek-ai/cordis'

export const ROUTER_FOREGROUND_BUDGET_CODE = 'ROUTER_FOREGROUND_BUDGET' as const
export const ROUTER_HEAVY_TOOL_BLOCKED_CODE = 'ROUTER_HEAVY_TOOL_BLOCKED' as const
export const DEFAULT_ROUTER_FOREGROUND_BUDGET_MS = 5_000
export const CUA_PROMPT_SECTION_NAME = 'computer-use:dsh-cua' as const
export const AMADEUS_ROUTER_PRESET_ID = 'amadeus-router' as const

const DEFAULT_BLOCKING_SHELL_TOOLS: ReadonlySet<string> = new Set(['pwsh', 'bash', 'shell'])
export const ROUTER_HEAVY_TOOL_RE =
  /^(?:cua(?:_run_code)?|mcp__|guizang_|remotion_|write(?:_file)?|edit(?:_file)?|multi_edit|apply_patch|str_replace_editor|create_file|delete_file|workflow(?:_[a-z0-9_-]+)?|subagent(?:_[a-z0-9_-]+)?)$/i
const ROUTER_HEAVY_PREFIX_RE = /^(?:cua(?:_run_code)?|mcp__|guizang_|remotion_|subagent_|workflow_)/i

export function isBlockedHeavyRouterTool(
  toolName: string,
  opts?: { readonly strictNoShell?: boolean; readonly blockingShellTools?: ReadonlySet<string> | readonly string[] },
): boolean {
  const clean = typeof toolName === 'string' ? toolName.trim() : ''
  if (!clean) return false
  if (ROUTER_HEAVY_TOOL_RE.test(clean) || ROUTER_HEAVY_PREFIX_RE.test(clean)) return true
  if (opts?.strictNoShell) {
    const shellSet =
      opts.blockingShellTools instanceof Set
        ? opts.blockingShellTools
        : Array.isArray(opts.blockingShellTools) && opts.blockingShellTools.length > 0
          ? new Set(opts.blockingShellTools.map((s) => String(s).trim().toLowerCase()))
          : DEFAULT_BLOCKING_SHELL_TOOLS
    if (shellSet.has(clean.toLowerCase())) return true
  }
  return false
}

export function assertCognitiveChannelHasNoHeavyTools(
  role: 'gw' | 'language' | 'router',
  toolNames: readonly string[],
): { readonly ok: boolean; readonly role: 'gw' | 'language' | 'router'; readonly offendingTools: readonly string[] } {
  const cleanList = (toolNames || []).map((t) => String(t || '').trim()).filter(Boolean)
  /* Language is strictly a 0-tool expression channel; GW & Router forbid heavy/shell execution tools. */
  const offending =
    role === 'language'
      ? cleanList
      : cleanList.filter((t) => isBlockedHeavyRouterTool(t, { strictNoShell: true }))
  return Object.freeze({
    ok: offending.length === 0,
    role,
    offendingTools: Object.freeze(offending),
  })
}

function buildHeavyToolBlockedMessage(toolName: string): string {
  return `该重型执行工具 (${toolName}) 禁止在 amadeus-router 前台主脑直接执行，请立刻通过 worker_dispatch 或 topology_submit 派给并行 DshSessionNode / 独立闭环执行。`
}

export interface RouterForegroundGuardConfig {
  readonly presetId?: string
  readonly foregroundBudgetMs?: number
  /** Extra grace window after foregroundBudgetMs so tool-pwsh promoteOnTimeout can hand off cleanly before fallback abort. */
  readonly promoteGraceMs?: number
  readonly blockingShellTools?: readonly string[]
  /** G2 (IR-2B): Production brain/hand separation — reject ALL shell calls (including run_in_background:true) on amadeus-router. */
  readonly strictNoShell?: boolean
}

export interface RouterGuardExecutionLike {
  readonly name?: string
  readonly arguments?: unknown
  signal?: AbortSignal
}

export interface RouterGuardToolResultLike {
  readonly isError: boolean
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly error?: {
    readonly message: string
    readonly info?: { readonly name: string; readonly code: string }
  }
  readonly value?: unknown
}

export interface RouterGuardDenial {
  readonly reason: string
  readonly info: {
    readonly name: string
    readonly code: typeof ROUTER_FOREGROUND_BUDGET_CODE | typeof ROUTER_HEAVY_TOOL_BLOCKED_CODE
  }
}

export interface RouterForegroundGuardHandlers {
  readonly foregroundBudgetMs: number
  readonly promoteGraceMs: number
  readonly toolGuard: (exec: Readonly<RouterGuardExecutionLike>) => RouterGuardDenial | undefined
  readonly onExecute: (
    exec: RouterGuardExecutionLike,
    next: () => Promise<RouterGuardToolResultLike>,
  ) => Promise<RouterGuardToolResultLike>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function isRunInBackground(args: unknown): boolean {
  const rec = asRecord(args)
  return Boolean(rec && (rec['run_in_background'] === true || rec['background'] === true))
}

function requestedTimeoutMs(args: unknown): number | null {
  const rec = asRecord(args)
  if (!rec) return null
  const raw = rec['timeoutMs'] ?? rec['timeout_ms']
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null
}

export function createRouterForegroundGuard(config: RouterForegroundGuardConfig = {}): RouterForegroundGuardHandlers {
  const presetId =
    typeof config.presetId === 'string' && config.presetId.trim()
      ? config.presetId.trim()
      : AMADEUS_ROUTER_PRESET_ID
  const isRouterPreset = presetId === AMADEUS_ROUTER_PRESET_ID
  const foregroundBudgetMs =
    typeof config.foregroundBudgetMs === 'number' && Number.isFinite(config.foregroundBudgetMs) && config.foregroundBudgetMs >= 20
      ? Math.floor(config.foregroundBudgetMs)
      : DEFAULT_ROUTER_FOREGROUND_BUDGET_MS
  const promoteGraceMs =
    typeof config.promoteGraceMs === 'number' && Number.isFinite(config.promoteGraceMs) && config.promoteGraceMs >= 0
      ? Math.floor(config.promoteGraceMs)
      : Math.min(1500, Math.max(40, Math.floor(foregroundBudgetMs * 0.6)))
  const blockingShells =
    Array.isArray(config.blockingShellTools) && config.blockingShellTools.length > 0
      ? new Set(config.blockingShellTools.map((s) => String(s).trim().toLowerCase()))
      : DEFAULT_BLOCKING_SHELL_TOOLS

  const strictNoShell = Boolean(config.strictNoShell)

  const toolGuard = (exec: Readonly<RouterGuardExecutionLike>): RouterGuardDenial | undefined => {
    if (!isRouterPreset) return undefined
    const toolName = typeof exec?.name === 'string' ? exec.name.trim() : ''
    if (!toolName) return undefined
    /* Hard mechanical block on amadeus-router for CUA / MCP / file-write / heavy coding (and shells in strictNoShell mode). */
    if (isBlockedHeavyRouterTool(toolName, { strictNoShell, blockingShellTools: blockingShells })) {
      return {
        reason: buildHeavyToolBlockedMessage(toolName),
        info: {
          name: 'RouterHeavyToolBlockedError',
          code: ROUTER_HEAVY_TOOL_BLOCKED_CODE,
        },
      }
    }
    if (!blockingShells.has(toolName.toLowerCase())) return undefined
    if (isRunInBackground(exec.arguments)) return undefined
    const reqMs = requestedTimeoutMs(exec.arguments)
    if (reqMs !== null && reqMs > foregroundBudgetMs) {
      return {
        reason: `Foreground router shell budget is ${foregroundBudgetMs}ms; pass run_in_background: true or delegate via subagent/worker_dispatch so real-time interaction stays responsive.`,
        info: {
          name: 'RouterForegroundBudgetError',
          code: ROUTER_FOREGROUND_BUDGET_CODE,
        },
      }
    }
    return undefined
  }

  const onExecute = async (
    exec: RouterGuardExecutionLike,
    next: () => Promise<RouterGuardToolResultLike>,
  ): Promise<RouterGuardToolResultLike> => {
    if (!isRouterPreset) {
      return await next()
    }
    const toolName = typeof exec?.name === 'string' ? exec.name.trim() : ''
    /* Belt-and-suspenders mechanical block in tools/execute waterfall on amadeus-router: NEVER invoke next() for heavy execution tools. */
    if (toolName && isBlockedHeavyRouterTool(toolName, { strictNoShell, blockingShellTools: blockingShells })) {
      const message = buildHeavyToolBlockedMessage(toolName)
      return {
        isError: true,
        content: [{ type: 'text', text: `Error: ${message}` }],
        error: {
          message,
          info: { name: 'RouterHeavyToolBlockedError', code: ROUTER_HEAVY_TOOL_BLOCKED_CODE },
        },
      }
    }
    /* Strictly scope shell timeout clamping to synchronous blocking Shell tools; NEVER kill allowed light non-shell tools. */
    if (!toolName || !blockingShells.has(toolName.toLowerCase()) || isRunInBackground(exec.arguments)) {
      return await next()
    }

    /* Prefer cooperative budget clamping so dsh-tool-pwsh's promoteOnTimeout:true cleanly promotes to a background job
     * instead of killing the subprocess prematurely. */
    const argsRec = asRecord(exec.arguments)
    if (argsRec) {
      const curMs = requestedTimeoutMs(argsRec)
      if (curMs === null || curMs > foregroundBudgetMs) {
        try {
          argsRec['timeoutMs'] = foregroundBudgetMs
        } catch {
          /* ignore if host froze arguments */
        }
      }
    }

    /* Fallback safety deadline fires ONLY after foregroundBudgetMs + promoteGraceMs if the shell ignores timeoutMs. */
    const hardDeadlineMs = foregroundBudgetMs + promoteGraceMs
    const upstream = exec.signal
    const derived = new AbortController()
    let budgetExceeded = false
    const onUpstreamAbort = (): void => {
      if (!derived.signal.aborted) derived.abort(upstream?.reason ?? 'upstream-aborted')
    }
    if (upstream) {
      if (upstream.aborted) onUpstreamAbort()
      else upstream.addEventListener('abort', onUpstreamAbort, { once: true })
    }
    let resolveTimeout: ((res: RouterGuardToolResultLike) => void) | null = null
    const timeoutPromise = new Promise<RouterGuardToolResultLike>((resolve) => {
      resolveTimeout = resolve
    })
    const timer = setTimeout(() => {
      budgetExceeded = true
      if (!derived.signal.aborted) derived.abort(ROUTER_FOREGROUND_BUDGET_CODE)
      const message = `Foreground router shell "${toolName}" exceeded ${foregroundBudgetMs}ms budget without background promotion; rerun with run_in_background: true or delegate to subagent/worker_dispatch.`
      resolveTimeout?.({
        isError: true,
        content: [{ type: 'text', text: `Error: ${message}` }],
        error: {
          message,
          info: { name: 'RouterForegroundBudgetError', code: ROUTER_FOREGROUND_BUDGET_CODE },
        },
      })
    }, hardDeadlineMs)

    exec.signal = derived.signal
    try {
      const nextPromise = Promise.resolve().then(() => next())
      nextPromise.catch(() => {})
      const result = await Promise.race([nextPromise, timeoutPromise])
      if (budgetExceeded) {
        const message = `Foreground router shell "${toolName}" exceeded ${foregroundBudgetMs}ms budget without background promotion; rerun with run_in_background: true or delegate to subagent/worker_dispatch.`
        return {
          isError: true,
          content: [{ type: 'text', text: `Error: ${message}` }],
          error: {
            message,
            info: { name: 'RouterForegroundBudgetError', code: ROUTER_FOREGROUND_BUDGET_CODE },
          },
        }
      }
      return result
    } finally {
      clearTimeout(timer)
      if (upstream) upstream.removeEventListener('abort', onUpstreamAbort)
      exec.signal = upstream
    }
  }

  return Object.freeze({ foregroundBudgetMs, promoteGraceMs, toolGuard, onExecute })
}

/** Plain Cordis functional plugin installer (zero Service registration -> zero leakedServices). */
export function applyRouterForegroundGuard(
  ctx: Context | Record<string, unknown>,
  config: RouterForegroundGuardConfig = {},
): () => void {
  const untyped = ctx as {
    readonly tools?: { readonly guard?: (fn: RouterForegroundGuardHandlers['toolGuard']) => (() => void) | void }
    readonly get?: (name: string) => unknown
    readonly on?: (ev: string, fn: (...args: any[]) => unknown) => (() => void) | void
  }
  let detectedPresetId =
    typeof config.presetId === 'string' && config.presetId.trim() ? config.presetId.trim() : ''
  if (!detectedPresetId && typeof untyped?.get === 'function') {
    try {
      const presetsSvc = untyped.get('agentPresets') as { readonly composedPreset?: (c: unknown) => unknown } | undefined
      const comp = typeof presetsSvc?.composedPreset === 'function' ? presetsSvc.composedPreset(ctx) : undefined
      if (typeof comp === 'string' && comp.trim()) detectedPresetId = comp.trim()
    } catch {
      /* ignore */
    }
  }
  const effectivePresetId = detectedPresetId || AMADEUS_ROUTER_PRESET_ID
  /* NEVER interfere with standard, amadeus-worker, or any non-router DSH session! */
  if (effectivePresetId !== AMADEUS_ROUTER_PRESET_ID) {
    return () => {}
  }
  const handlers = createRouterForegroundGuard({ ...config, presetId: effectivePresetId })
  const disposers: Array<() => void> = []
  const toolsSvc =
    typeof untyped?.get === 'function'
      ? (untyped.get('tools') as typeof untyped.tools)
      : untyped?.tools
  if (toolsSvc && typeof toolsSvc.guard === 'function') {
    const offGuard = toolsSvc.guard(handlers.toolGuard)
    if (typeof offGuard === 'function') disposers.push(offGuard)
  }
  if (typeof untyped?.on === 'function') {
    const offExec = untyped.on('tools/execute', handlers.onExecute)
    if (typeof offExec === 'function') disposers.push(offExec)

    /* Strip root-injected 17.7KB computer-use:dsh-cua prompt section ONLY for amadeus-router via official
     * DSH system-prompt/assemble waterfall (zero host app.asar edits; workers keep full CUA intact). */
    const offAssemble = untyped.on(
      'system-prompt/assemble',
      async (
        assembly: { readonly sections?: readonly { readonly name?: string }[] } | undefined,
        _context: unknown,
        next: () => Promise<{ readonly sections?: readonly { readonly name?: string }[] }>,
      ) => {
        const res = typeof next === 'function' ? await next() : assembly
        if (!res || !Array.isArray(res.sections)) return res
        const filtered = res.sections.filter((s) => s?.name !== CUA_PROMPT_SECTION_NAME)
        if (filtered.length === res.sections.length) return res
        return { ...res, sections: filtered }
      },
    )
    if (typeof offAssemble === 'function') disposers.push(offAssemble)
  }
  return () => {
    for (const off of disposers.splice(0)) {
      try {
        off()
      } catch {
        /* isolate cleanup */
      }
    }
  }
}
