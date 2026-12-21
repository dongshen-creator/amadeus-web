/* Problem-agnostic DSH 0.2.3 native persistent Router wrapper + disk-persisted StandingIntentionStore.
 * Strictly honors dsh-agent setup() pure-composition rule (never calls followup/steer inside setup). */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { applyRouterForegroundGuard, assertCognitiveChannelHasNoHeavyTools } from './router-guard.ts'
import { createRouterTriggerBatcher } from './router-batcher.ts'

export interface NativeContentBlock {
  readonly type: string
  readonly text?: string
  readonly [key: string]: unknown
}

export type NativeRouterMessageInput =
  | string
  | {
      readonly text: string
      readonly contentParts?: readonly NativeContentBlock[]
    }

export interface NativeToolOutputDef {
  readonly schema: Record<string, unknown>
  readonly render: (args: unknown, value: unknown) => readonly NativeContentBlock[]
}

export interface NativeToolRunContext {
  readonly signal?: AbortSignal
  readonly callId?: string
  readonly [key: string]: unknown
}

export interface NativeToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: NativeToolOutputDef
  readonly timeoutMs?: number
  readonly execute: (args: unknown, exec: NativeToolRunContext) => Promise<unknown>
}

export interface NativePromptSection {
  readonly name: string
  readonly order: number
  readonly text: string | ((ctx?: unknown) => string)
  readonly interpolate?: boolean
}

export interface NativeStreamChunk {
  readonly type: string
  readonly text?: string
  readonly [key: string]: unknown
}

export type NativeAssistantStreamFrame =
  | {
      readonly type: 'start'
      readonly attemptId: string
      readonly revision: number
      readonly turn?: number
      readonly step?: number
    }
  | {
      readonly type: 'chunk'
      readonly attemptId: string
      readonly revision: number
      readonly index: number
      readonly time: number
      readonly chunk: NativeStreamChunk
    }
  | {
      readonly type: 'end'
      readonly attemptId: string
      readonly revision: number
      readonly index: number
      readonly outcome: { readonly kind: 'committed' | 'abandoned'; readonly eventType?: string; readonly seq?: number }
    }

export interface NativeUserMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly NativeContentBlock[]
  readonly source: Record<string, unknown>
}

export type NativeAgentCancelCause =
  | { readonly kind: 'user' | 'parent' | 'disposed' }
  | { readonly kind: 'hook'; readonly reason: string }

export interface NativeAgentModelHandle {
  readonly current?: () => { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } | undefined
  readonly select?: (selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }) => void
}

export interface NativeAgentHandle {
  readonly sessionId?: string
  readonly status?: 'idle' | 'running' | string
  /** DSH 0.3.0-rc.1 live Agent exposes its scoped Cordis context for tool/prompt/stream attachment. */
  readonly ctx?: NativeAgentSetupContext
  readonly session?: {
    readonly id?: string
    readonly header?: {
      readonly id?: string
      readonly cwd?: string
      readonly meta?: Record<string, unknown>
    }
  }
  readonly model?: NativeAgentModelHandle
  inject(message: NativeUserMessage): void
  followup(message: NativeUserMessage): void
  steer(message: NativeUserMessage): void
  cancel(cause: NativeAgentCancelCause, options?: { readonly keepInbox?: boolean }): void
  whenIdle(options?: { readonly timeoutMs?: number; readonly bootGraceMs?: number }): Promise<void>
}

export interface NativeAgentHandleWrapper {
  readonly agent: NativeAgentHandle
  dispose?(): Promise<void> | void
}

export type NativeCreatedAgentResult = NativeAgentHandleWrapper | NativeAgentHandle

export interface NativeAgentSetupContext {
  readonly tools?: {
    register(definition: NativeToolDefinition, options?: Record<string, unknown>): () => void
    getAll?(scope?: unknown): readonly { readonly name?: string }[]
    names?(scope?: unknown): { readonly restrictable?: Iterable<string>; readonly known?: Iterable<string> }
    schemas?(scope?: unknown): readonly { readonly name?: string; readonly function?: { readonly name?: string } }[]
    list?(scope?: unknown): readonly ({ readonly name?: string } | string)[]
    restrict?(rule: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): (() => void) | void
  }
  readonly systemPrompt?: {
    section(section: NativePromptSection): () => void
  }
  readonly on?: (
    eventName: string,
    listener: (payload: {
      readonly agent: NativeAgentHandle
      readonly frame?: NativeAssistantStreamFrame
      readonly status?: 'idle' | 'running' | string
    }) => void,
  ) => () => void
  readonly inject?: (deps: readonly string[], cb: (scopedCtx: NativeAgentSetupContext) => (() => void) | void) => (() => void) | { dispose?(): void } | void
  readonly reflect?: {
    readonly trace?: <T>(value: T) => T
  }
}

export interface NativeAgentsService {
  get?(sessionId: string): NativeAgentHandle | undefined
  create(options: {
    readonly sessionId: string
    readonly meta?: Record<string, unknown>
    readonly agentOptions?: Record<string, unknown>
    readonly signal?: AbortSignal
    readonly setup?: (agentCtx: NativeAgentSetupContext, agent: NativeAgentHandle) => Promise<void> | void
  }): Promise<NativeCreatedAgentResult>
  resume(options: {
    readonly resumeSessionId: string
    readonly agentOptions?: Record<string, unknown>
    readonly signal?: AbortSignal
    readonly setup?: (agentCtx: NativeAgentSetupContext, agent: NativeAgentHandle) => Promise<void> | void
  }): Promise<NativeCreatedAgentResult>
}

export interface NativeRouterToolBinding {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly outputSchema?: Record<string, unknown>
  readonly timeoutMs?: number
  readonly execute: (args: unknown, exec: NativeToolRunContext) => Promise<unknown> | unknown
}

export interface NativeRouterPromptSectionBinding {
  readonly name: string
  readonly order: number
  readonly text: string | ((ctx?: unknown) => string)
}

export interface NativeRouterStreamDelta {
  readonly attemptId: string
  readonly revision: number
  readonly index: number
  readonly text: string
  readonly time: number
}

export interface NativeRouterStreamStart {
  readonly attemptId: string
  readonly revision: number
  readonly turn?: number
  readonly step?: number
}

export interface NativeRouterStreamEnd {
  readonly attemptId: string
  readonly revision: number
  readonly outcomeKind: 'committed' | 'abandoned'
}

export interface NativeRouterWorkspaceBinding {
  readonly workspaceId?: string
  readonly cwd?: string
  readonly attachSession?: (sessionId: string) => Promise<void> | void
}

export interface NativeAgentPresetsServiceLike {
  readonly mount?: (agentCtx: unknown, presetId: string) => Promise<{ readonly id?: string } | void> | { readonly id?: string } | void
  readonly composedPreset?: (agentCtx: unknown) => string | undefined
  readonly inspectCompositions?: (c?: unknown) => Array<{ readonly id?: string }>
}

export interface NativeRouterAgentOptions {
  readonly agentsService?: NativeAgentsService | (() => NativeAgentsService | null) | null
  readonly resolveAgentPresets?: () => NativeAgentPresetsServiceLike | null | undefined
  readonly sessionId?: string
  readonly agentPreset?: string
  readonly cwd?: string
  readonly resolveWorkspaceBinding?: () => NativeRouterWorkspaceBinding | null | undefined
  readonly onSessionRotated?: (nextSessionId: string) => void
  readonly agentOptions?: {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
    readonly maxTokens?: number
  }
  readonly getAgentOptions?: () =>
    | {
        readonly provider?: string
        readonly model?: string
        readonly reasoningEffort?: string
        readonly maxTokens?: number
      }
    | undefined
  readonly tools?: readonly NativeRouterToolBinding[]
  readonly promptSections?: readonly NativeRouterPromptSectionBinding[]
  readonly onStreamStart?: (info: NativeRouterStreamStart) => void
  readonly onTextDelta?: (delta: NativeRouterStreamDelta) => void
  readonly onStreamEnd?: (end: NativeRouterStreamEnd) => void
  readonly onError?: (error: unknown, info: { readonly sessionId: string; readonly eventName: string; readonly at: number }) => void
  readonly onRateLimitOrModelError?: (info: {
    readonly error: unknown
    readonly sessionId: string
    readonly eventName: string
    readonly currentModel: { readonly provider: string; readonly model: string } | null
    readonly isRateLimit: boolean
    readonly at: number
  }) => Promise<void> | void
  readonly requireSkillName?: string
  readonly getCarryoverSummary?: () => string | null | undefined
  readonly detectLegacyPreset?: (
    agent: NativeAgentHandle,
  ) => { readonly isLegacy: boolean; readonly reason: string; readonly carrySummary?: string } | null
  readonly onSessionEvent?: (event: { readonly type: string; readonly seq?: number; readonly time?: number; readonly data?: unknown }) => void
  readonly isSessionArchived?: (sessionId: string) => boolean | Promise<boolean>
  readonly unarchiveSession?: (
    sessionId: string,
  ) => Promise<{ readonly ok?: boolean } | boolean | void> | { readonly ok?: boolean } | boolean | void
  readonly getAssembleDiagnostics?: (
    sessionId: string,
  ) => { readonly strippedCuaPromptCount: number; readonly lastSystemSectionNames: readonly string[] } | null | undefined
  readonly now?: () => number
}

export interface NativeRouterReadyResult {
  readonly ok: boolean
  readonly nativeRouterAvailable: boolean
  readonly resumed?: boolean
  readonly sessionId: string
  readonly registeredTools: readonly string[]
  readonly error?: string
}

export interface NativeRouterDispatchResult {
  readonly ok: boolean
  readonly nativeRouterAvailable: boolean
  readonly messageId?: string
  readonly error?: string
}

export interface NativeRouterBatcherStatus {
  readonly inFlight: boolean
  readonly pendingQueueSize: number
  readonly batchesProcessed: number
  readonly batchesFailed: number
  readonly totalTriggersProcessed: number
  readonly avgBatchSize: number | null
  readonly lastBatchSize: number
  readonly lastBatchDurationMs: number | null
  readonly amortizedMsPerTrigger: number | null
}

export interface NativeRouterStatus {
  readonly nativeRouterAvailable: boolean
  readonly ready: boolean
  readonly status: 'unavailable' | 'uninitialized' | 'idle' | 'running' | 'disposed'
  readonly sessionId: string
  readonly agentPreset: string
  readonly registeredTools: readonly string[]
  readonly injectCount: number
  readonly followupCount: number
  readonly steerCount: number
  readonly cancelCount: number
  readonly lastActivityAt: number | null
  readonly presetMountError: string | null
  readonly composedPresetId: string | null
  readonly lastRotationReason: string | null
  readonly activeToolCount: number
  readonly activeToolNames: readonly string[]
  readonly pollutedToolsDetected: readonly string[]
  readonly toolRestrictApplied: boolean
  readonly toolRestrictError: string | null
  readonly strippedCuaPrompt: boolean
  readonly strippedCuaPromptCount: number
  readonly systemSectionNames: readonly string[]
  readonly batcher: NativeRouterBatcherStatus
}

export interface NativeRouterHandleMetrics {
  readonly activeTimers: number
  readonly activeWaiters: number
  readonly activeSetupDisposers: number
  readonly disposed: boolean
}

export interface NativeRouterAgent {
  readonly sessionId: string
  readonly agentPreset: string
  isAvailable(): boolean
  ensureReady(): Promise<NativeRouterReadyResult>
  healSessionIfUnhealthy(reason?: string): Promise<NativeRouterReadyResult>
  reconnect(): Promise<NativeRouterReadyResult>
  invalidateHandle(): Promise<void>
  consumeLastError(): unknown | null
  getLastError(): unknown | null
  getLastInboundSourceKind(): string | null
  getCurrentModel(): { readonly provider: string; readonly model: string } | null
  selectModel(selection: { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string }): boolean
  inject(input: NativeRouterMessageInput, source?: Record<string, unknown>): Promise<NativeRouterDispatchResult>
  followup(input: NativeRouterMessageInput, source?: Record<string, unknown>): Promise<NativeRouterDispatchResult>
  steer(input: NativeRouterMessageInput, source?: Record<string, unknown>): Promise<NativeRouterDispatchResult>
  enqueueBackgroundTrigger(
    input: NativeRouterMessageInput,
    source?: Record<string, unknown>,
  ): Promise<{ readonly ok: boolean; readonly code?: 'ok' | 'busy' | 'dispatch-error'; readonly batchSize?: number }>
  cancel(
    cause?: NativeAgentCancelCause,
    options?: { readonly keepInbox?: boolean },
  ): { readonly ok: boolean; readonly nativeRouterAvailable: boolean; readonly cancelled: boolean }
  whenIdle(options?: { readonly timeoutMs?: number; readonly bootGraceMs?: number }): Promise<void>
  wasLastWaitTimedOut?(): boolean
  getStatus(): NativeRouterStatus
  getHandleMetrics(): NativeRouterHandleMetrics
  dispose(): void
}

export interface StandingIntentionRecord {
  readonly intentionId: string
  readonly watchId: string
  readonly triggerCondition: string
  readonly intentionText: string
  readonly createdAt: number
}

export interface StandingIntentionStoreOptions {
  readonly filePath?: string
  readonly maxItems?: number
  readonly now?: () => number
}

export interface StandingIntentionStore {
  upsert(input: {
    readonly watchId: string
    readonly triggerCondition?: string
    readonly intentionText: string
  }): StandingIntentionRecord | null
  remove(watchId?: string): void
  list(): readonly StandingIntentionRecord[]
  matchByWatchIds(watchIds: readonly string[]): readonly StandingIntentionRecord[]
  reload(): void
}

const DEFAULT_ROUTER_SESSION_ID = 'amadeus-router-main'
const DEFAULT_ROUTER_PRESET = 'amadeus-router'
const DEFAULT_TOOL_OUTPUT_SCHEMA: Record<string, unknown> = Object.freeze({ type: 'object', additionalProperties: true })
const LEGAL_CONTEXT_FORMS = new Set(['instructions', 'catalog', 'snapshot', 'notice', 'relay', 'recall'])

function normalizeMessageSource(
  source: Record<string, unknown> | undefined,
  defaultKind: string,
  summaryHint: string,
): Record<string, unknown> {
  const kind = typeof source?.kind === 'string' && source.kind.trim() ? source.kind.trim() : defaultKind
  if (kind === 'user') return Object.freeze({ kind: 'user' })
  const out: Record<string, unknown> = { kind }
  const rawProv = typeof source?.provenance === 'string' ? source.provenance.trim() : ''
  if (rawProv === 'fact' || rawProv === 'tool' || rawProv === 'inference') {
    out.provenance = rawProv
  }
  const rawForm = typeof source?.form === 'string' ? source.form.trim() : ''
  if (rawForm && LEGAL_CONTEXT_FORMS.has(rawForm)) {
    out.form = rawForm
    if (rawForm === 'notice') {
      const sum =
        typeof source?.summary === 'string' && source.summary.trim()
          ? source.summary.trim()
          : summaryHint.trim() || 'amadeus-notice'
      out.summary = sum.length <= 120 ? sum : `${sum.slice(0, 119)}…`
    } else if (rawForm === 'snapshot' && Array.isArray(source?.sections)) {
      out.sections = source.sections
    }
  }
  return Object.freeze(out)
}

export function createStandingIntentionStore(options: StandingIntentionStoreOptions = {}): StandingIntentionStore {
  const filePath = typeof options.filePath === 'string' && options.filePath.trim() ? options.filePath.trim() : null
  const maxItems =
    typeof options.maxItems === 'number' && Number.isFinite(options.maxItems) && options.maxItems > 0
      ? Math.min(200, Math.floor(options.maxItems))
      : 24
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const items: StandingIntentionRecord[] = []

  const flush = (): void => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const tmp = `${filePath}.tmp-${process.pid}-${now()}`
      writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: now(), items }, null, 2), 'utf8')
      renameSync(tmp, filePath)
    } catch {
      /* non-fatal disk write error */
    }
  }

  const reload = (): void => {
    items.length = 0
    if (!filePath || !existsSync(filePath)) return
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { readonly items?: unknown }
      if (!Array.isArray(raw?.items)) return
      for (const entry of raw.items) {
        if (!entry || typeof entry !== 'object') continue
        const rec = entry as Partial<StandingIntentionRecord>
        const watchId = String(rec.watchId || '').trim()
        const intentionText = String(rec.intentionText || '').trim()
        if (!watchId || !intentionText) continue
        items.push(
          Object.freeze({
            intentionId: String(rec.intentionId || `int-${now()}-${items.length + 1}`),
            watchId,
            triggerCondition: String(rec.triggerCondition || '').trim(),
            intentionText: intentionText.slice(0, 320),
            createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now(),
          }),
        )
      }
      while (items.length > maxItems) items.shift()
    } catch {
      /* non-fatal startup read error */
    }
  }

  reload()

  return {
    upsert({ watchId, triggerCondition, intentionText }) {
      const wid = String(watchId || '').trim()
      const txt = String(intentionText || '').trim()
      if (!wid || !txt) return null
      const idx = items.findIndex((x) => x.watchId === wid)
      const existing = idx >= 0 ? items[idx] : undefined
      const rec: StandingIntentionRecord = Object.freeze({
        intentionId: existing ? existing.intentionId : `int-${now()}-${items.length + 1}`,
        watchId: wid,
        triggerCondition: String(triggerCondition || '').trim(),
        intentionText: txt.slice(0, 320),
        createdAt: now(),
      })
      if (idx >= 0) items[idx] = rec
      else {
        items.push(rec)
        while (items.length > maxItems) items.shift()
      }
      flush()
      return rec
    },

    remove(watchId = ''): void {
      const wid = String(watchId || '').trim()
      if (!wid) {
        items.length = 0
      } else {
        for (let i = items.length - 1; i >= 0; i -= 1) {
          if (items[i]?.watchId === wid) items.splice(i, 1)
        }
      }
      flush()
    },

    list(): readonly StandingIntentionRecord[] {
      return Object.freeze([...items])
    },

    matchByWatchIds(watchIds: readonly string[]): readonly StandingIntentionRecord[] {
      if (!Array.isArray(watchIds) || watchIds.length === 0) return Object.freeze([])
      const set = new Set(watchIds.map((w) => String(w || '').trim()).filter(Boolean))
      return Object.freeze(items.filter((x) => set.has(x.watchId)))
    },

    reload,
  }
}

/**
 * Safely reads a Cordis service from a Context Proxy without triggering
 * `cannot get property "<name>" without inject`:
 * - ALWAYS calls `ctxObj.get(name)` first when `.get` is a function (real Cordis Context).
 * - Falls back to direct property access ONLY when `.get` is absent (plain unit-test mocks).
 */
function readCtxService<T = unknown>(ctxObj: unknown, name: string): T | undefined {
  if (!ctxObj || typeof ctxObj !== 'object') return undefined
  const getFn = (ctxObj as { readonly get?: (serviceName: string) => unknown }).get
  if (typeof getFn === 'function') {
    try {
      return getFn.call(ctxObj, name) as T | undefined
    } catch {
      return undefined
    }
  }
  try {
    return (ctxObj as Record<string, unknown>)[name] as T | undefined
  } catch {
    return undefined
  }
}

/**
 * Computes the next monotonically versioned rotated session ID without ever stacking
 * `-v2-v2` or timestamp suffixes across restarts (e.g. `amadeus-router-main-1797144879161-v2-v2`
 * -> `amadeus-router-main-v3` -> `amadeus-router-main-v4`).
 */
export function computeNextRotatedSessionId(currentSid: string, canonicalBase?: string): string {
  const cur = String(currentSid || '').trim()
  const baseRaw = String(canonicalBase || cur || DEFAULT_ROUTER_SESSION_ID).trim() || DEFAULT_ROUTER_SESSION_ID
  const strippedRoot = baseRaw.replace(/(?:-\d{10,}|-v\d+|-r\d+)+$/i, '').trim() || DEFAULT_ROUTER_SESSION_ID
  let maxVersion = 1
  for (const s of [cur, baseRaw]) {
    const matches = s.matchAll(/-v(\d+)/gi)
    for (const m of matches) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > maxVersion) maxVersion = n
    }
  }
  let nextVer = maxVersion + 1
  let candidate = `${strippedRoot}-v${nextVer}`
  if (candidate === cur) {
    nextVer += 1
    candidate = `${strippedRoot}-v${nextVer}`
  }
  return candidate
}

export function createNativeRouterAgent(options: NativeRouterAgentOptions = {}): NativeRouterAgent {
  const resolveAgents = (): NativeAgentsService | null => {
    const raw = typeof options.agentsService === 'function' ? options.agentsService() : (options.agentsService ?? null)
    return raw && typeof raw.create === 'function' && typeof raw.resume === 'function' ? raw : null
  }
  const baseSessionId =
    typeof options.sessionId === 'string' && options.sessionId.trim() ? options.sessionId.trim() : DEFAULT_ROUTER_SESSION_ID
  let activeSessionId = baseSessionId
  const agentPreset =
    typeof options.agentPreset === 'string' && options.agentPreset.trim() ? options.agentPreset.trim() : DEFAULT_ROUTER_PRESET
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const toolBindings = Array.isArray(options.tools) ? [...options.tools] : []
  const promptBindings = Array.isArray(options.promptSections) ? [...options.promptSections] : []

  let agentHandle: NativeAgentHandle | null = null
  let setupAttachedAgent: NativeAgentHandle | null = null
  let streamListenerAttached = false
  let handleDispose: (() => Promise<void> | void) | null = null
  let readyPromise: Promise<NativeRouterReadyResult> | null = null
  const registeredTools: string[] = []
  const setupDisposers: Array<() => void> = []
  let msgSeq = 0
  let injectCount = 0
  let followupCount = 0
  let steerCount = 0
  let cancelCount = 0
  let lastActivityAt: number | null = null
  let streamStartCount = 0
  let streamEndCount = 0
  let streamActive = false
  let statusRunningCount = 0
  let observedStatus: 'idle' | 'running' = 'idle'
  let lastTurnError: unknown | null = null
  let lastInboundSourceKind: string | null = null
  let errorCount = 0
  let lastWakeDispatch: {
    readonly streamStartBefore: number
    readonly streamEndBefore: number
    readonly statusRunningBefore: number
    readonly errorCountBefore: number
    readonly dispatchedAt: number
  } | null = null
  const lifecycleWaiters = new Set<() => void>()
  const activeTimers = new Set<ReturnType<typeof setTimeout>>()
  let disposed = false

  const scheduleTrackedTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const tm = setTimeout(() => {
      activeTimers.delete(tm)
      fn()
    }, ms)
    activeTimers.add(tm)
    return tm
  }

  const cancelTrackedTimer = (tm: ReturnType<typeof setTimeout> | null | undefined): void => {
    if (!tm) return
    clearTimeout(tm)
    activeTimers.delete(tm)
  }

  const notifyLifecycleWaiters = (): void => {
    for (const fn of [...lifecycleWaiters]) {
      try {
        fn()
      } catch {
        /* isolate waiter */
      }
    }
  }

  const unwrapCreatedAgent = (raw: NativeCreatedAgentResult): { readonly agent: NativeAgentHandle; readonly dispose: (() => Promise<void> | void) | null } => {
    if (raw && typeof raw === 'object' && 'agent' in raw && raw.agent && typeof raw.agent.followup === 'function') {
      return {
        agent: raw.agent,
        dispose: typeof raw.dispose === 'function' ? () => raw.dispose!() : null,
      }
    }
    if (raw && typeof (raw as NativeAgentHandle).followup === 'function') {
      return { agent: raw as NativeAgentHandle, dispose: null }
    }
    throw new Error('ctx.agents returned an invalid AgentHandle without agent.followup()')
  }

  const resolveAgentOptions = (): Record<string, unknown> | undefined => {
    const dyn = typeof options.getAgentOptions === 'function' ? options.getAgentOptions() : undefined
    const merged = { ...(options.agentOptions ?? {}), ...(dyn ?? {}) }
    const clean: Record<string, unknown> = {}
    if (typeof merged.provider === 'string' && merged.provider.trim()) clean.provider = merged.provider.trim()
    if (typeof merged.model === 'string' && merged.model.trim()) clean.model = merged.model.trim()
    if (typeof merged.reasoningEffort === 'string' && merged.reasoningEffort.trim()) clean.reasoningEffort = merged.reasoningEffort.trim()
    if (typeof merged.maxTokens === 'number' && Number.isFinite(merged.maxTokens) && merged.maxTokens > 0) clean.maxTokens = merged.maxTokens
    return Object.keys(clean).length > 0 ? clean : undefined
  }

  const isAvailable = (): boolean => !disposed && resolveAgents() !== null

  let migratedLegacyPreset = false
  let nativeRateLimitHandling = false
  let presetMountError: string | null = null
  let composedPresetId: string | null = null
  let lastRotationReason: string | null = null
  let activeToolNames: string[] = []
  let pollutedToolsDetected: string[] = []
  let toolRestrictApplied = false
  let toolRestrictError: string | null = null
  let localStrippedCuaPromptCount = 0
  let localSystemSectionNames: string[] = []

  const ALLOWED_INHERITED_ROUTER_TOOLS = new Set(['skill', 'create_goal', 'get_goal'])
  const FORBIDDEN_ROUTER_INHERITED_RE =
    /^(?:cua(?:_run_code)?|mcp__|guizang_|remotion_|amadeus_session_|amadeus_workspace_)/i
  const HEAVY_CODING_POLLUTION_TOOLS = new Set([
    'cua_run_code',
    'cua',
    'pwsh',
    'bash',
    'write',
    'edit',
    'apply_patch',
    'workflow',
    'subagent',
    'subagent_fork',
  ])
  const IMMEDIATE_POLLUTION_TOOLS = new Set([
    'pwsh',
    'bash',
    'write',
    'apply_patch',
    'workflow',
    'subagent_fork',
  ])
  const ownToolBindingNames = new Set(toolBindings.map((b) => b.name))

  const inspectActiveToolNames = (agentCtx: unknown, scope?: unknown): string[] => {
    const toolsSvc = resolveSetupTools(agentCtx as NativeAgentSetupContext)
    if (!toolsSvc || typeof toolsSvc !== 'object') return []
    const found = new Set<string>()
    const addName = (n: unknown): void => {
      if (typeof n === 'string' && n.trim()) found.add(n.trim())
    }
    if (typeof toolsSvc.getAll === 'function') {
      try {
        const all = toolsSvc.getAll(scope ?? agentCtx)
        if (Array.isArray(all)) {
          for (const item of all) addName(item?.name)
        }
      } catch {
        /* isolate */
      }
    }
    if (found.size === 0 && typeof toolsSvc.names === 'function') {
      try {
        const res = toolsSvc.names(scope ?? agentCtx)
        if (res && typeof res === 'object') {
          if (res.known && typeof (res.known as Iterable<string>)[Symbol.iterator] === 'function') {
            for (const n of res.known) addName(n)
          }
          if (res.restrictable && typeof (res.restrictable as Iterable<string>)[Symbol.iterator] === 'function') {
            for (const n of res.restrictable) addName(n)
          }
        }
      } catch {
        /* isolate */
      }
    }
    if (found.size === 0 && typeof toolsSvc.schemas === 'function') {
      try {
        const schemas = toolsSvc.schemas(scope ?? agentCtx)
        if (Array.isArray(schemas)) {
          for (const item of schemas) addName(item?.name ?? item?.function?.name)
        }
      } catch {
        /* isolate */
      }
    }
    if (found.size === 0 && typeof toolsSvc.list === 'function') {
      try {
        const listed = toolsSvc.list(scope ?? agentCtx)
        if (Array.isArray(listed)) {
          for (const item of listed) {
            if (typeof item === 'string') addName(item)
            else addName(item?.name)
          }
        }
      } catch {
        /* isolate */
      }
    }
    return [...found].sort()
  }

  const detectPollutedCodingTools = (names: readonly string[]): string[] =>
    names.filter(
      (n) =>
        !ownToolBindingNames.has(n) &&
        (HEAVY_CODING_POLLUTION_TOOLS.has(n) || FORBIDDEN_ROUTER_INHERITED_RE.test(n)),
    )

  const syncActiveToolDiagnostics = (handle: NativeAgentHandle | null | undefined): void => {
    if (!handle) return
    const names = inspectActiveToolNames(handle.ctx, handle)
    if (names.length > 0) {
      activeToolNames = names
      pollutedToolsDetected = detectPollutedCodingTools(names)
    } else {
      activeToolNames = [...registeredTools]
      pollutedToolsDetected = []
    }
    const presetsSvc = resolveAgentPresetsService(handle.ctx)
    if (presetsSvc && typeof presetsSvc.composedPreset === 'function') {
      try {
        const comp = presetsSvc.composedPreset(handle.ctx)
        if (typeof comp === 'string' && comp.trim()) composedPresetId = comp.trim()
      } catch {
        /* isolate */
      }
    }
  }

  const nextMessage = (
    input: NativeRouterMessageInput,
    source: Record<string, unknown>,
    defaultKind = 'user',
  ): NativeUserMessage => {
    msgSeq += 1
    const isObj = typeof input === 'object' && input !== null
    const normalizedText = isObj ? String(input.text || '') : String(input || '')
    const extraParts: NativeContentBlock[] =
      isObj && Array.isArray(input.contentParts)
        ? input.contentParts.filter(
            (p): p is NativeContentBlock => Boolean(p && typeof p === 'object' && typeof p.type === 'string' && p.type.trim().length > 0),
          )
        : []
    const contentBlocks: NativeContentBlock[] = [
      Object.freeze({ type: 'text', text: normalizedText }),
      ...extraParts.map((p) => Object.freeze({ ...p })),
    ]
    return Object.freeze({
      id: `amadeus-router-msg-${now()}-${msgSeq}`,
      role: 'user' as const,
      content: Object.freeze(contentBlocks),
      source: normalizeMessageSource(source, defaultKind, normalizedText),
    })
  }

  /* Pure composition setup: registers strong-schema tools, prompt sections & stream observer. Never drives turns here! */
  const resolveSetupTools = (agentCtx: NativeAgentSetupContext) =>
    readCtxService<NativeAgentSetupContext['tools']>(agentCtx, 'tools')

  const resolveSetupSystemPrompt = (agentCtx: NativeAgentSetupContext) =>
    readCtxService<NativeAgentSetupContext['systemPrompt']>(agentCtx, 'systemPrompt')

  const applyScopedToolAllowlist = (
    agentCtx: NativeAgentSetupContext,
    agent?: NativeAgentHandle | null,
  ): void => {
    toolRestrictApplied = false
    toolRestrictError = null
    const baseTools = resolveSetupTools(agentCtx)
    if (!baseTools) {
      toolRestrictError = 'tools service unavailable on agentCtx'
      return
    }
    const computeAllowFor = (svc: NonNullable<NativeAgentSetupContext['tools']>): string[] => {
      if (typeof svc.names === 'function') {
        try {
          const info = svc.names(agent ?? agentCtx)
          if (info?.restrictable && typeof (info.restrictable as Iterable<string>)[Symbol.iterator] === 'function') {
            return [...info.restrictable].filter((name) => ALLOWED_INHERITED_ROUTER_TOOLS.has(name))
          }
        } catch {
          /* fall through */
        }
      }
      return [...new Set([...ownToolBindingNames, ...ALLOWED_INHERITED_ROUTER_TOOLS])]
    }

    const tryRestrictWith = (svc: NonNullable<NativeAgentSetupContext['tools']>): { ok: boolean; error: string | null } => {
      if (typeof svc.restrict !== 'function') {
        return { ok: false, error: 'tools.restrict() is not a function on host tools service' }
      }
      const allow = computeAllowFor(svc)
      try {
        const disposeRestrict = svc.restrict({ allow })
        if (typeof disposeRestrict === 'function') setupDisposers.push(disposeRestrict)
        return { ok: true, error: null }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    /* 1. Try traced/scoped tools service via agentCtx.reflect.trace (if present) or agentCtx.get('tools'). */
    let candidateTools = baseTools
    if (agentCtx.reflect && typeof agentCtx.reflect.trace === 'function') {
      try {
        const traced = agentCtx.reflect.trace(baseTools)
        if (traced && typeof traced === 'object') candidateTools = traced
      } catch {
        /* fall back to baseTools */
      }
    }
    const firstAttempt = tryRestrictWith(candidateTools)
    if (firstAttempt.ok) {
      toolRestrictApplied = true
      toolRestrictError = null
      return
    }

    /* 2. If ctx.get('tools') returned an unscoped root service, bind via agentCtx.inject(['tools'], scopedCtx => scopedCtx.tools.restrict(...))!
     * Note: scopedCtx IS injected with ['tools'], so accessing scopedCtx.tools never violates Cordis strict Proxy rules. */
    if (typeof agentCtx.inject === 'function') {
      let injectAttempt: { ok: boolean; error: string | null } | null = null
      try {
        const injectHandle = agentCtx.inject(['tools'], (scopedCtx) => {
          const scopedTools = (scopedCtx as { readonly tools?: NativeAgentSetupContext['tools'] })?.tools
          if (!scopedTools) {
            injectAttempt = { ok: false, error: 'injected scopedCtx.tools missing' }
            return
          }
          injectAttempt = tryRestrictWith(scopedTools)
        })
        if (typeof injectHandle === 'function') {
          setupDisposers.push(injectHandle)
        } else if (injectHandle && typeof injectHandle === 'object' && typeof injectHandle.dispose === 'function') {
          setupDisposers.push(() => {
            try {
              injectHandle.dispose?.()
            } catch {
              /* ignore */
            }
          })
        }
      } catch (injErr) {
        injectAttempt = { ok: false, error: injErr instanceof Error ? injErr.message : String(injErr) }
      }
      if (injectAttempt && (injectAttempt as { ok: boolean; error: string | null }).ok) {
        toolRestrictApplied = true
        toolRestrictError = null
        return
      }
      if (injectAttempt && (injectAttempt as { ok: boolean; error: string | null }).error) {
        toolRestrictApplied = false
        toolRestrictError = (injectAttempt as { ok: boolean; error: string | null }).error
        return
      }
    }

    toolRestrictApplied = false
    toolRestrictError = firstAttempt.error
  }

  const guardedAgentContexts = new WeakSet<object>()
  let lastWaitTimedOut = false

  const runPureSetup = (agentCtx: NativeAgentSetupContext, agent?: NativeAgentHandle | null): void => {
    registeredTools.length = 0
    const toolsSvc = resolveSetupTools(agentCtx)
    if (toolsSvc && typeof toolsSvc.register === 'function') {
      for (const binding of toolBindings) {
        const def: NativeToolDefinition = {
          name: binding.name,
          description: binding.description,
          parameters: binding.parameters,
          output: {
            schema: binding.outputSchema ?? DEFAULT_TOOL_OUTPUT_SCHEMA,
            render: (_args, value) => {
              if (value && typeof value === 'object' && !Array.isArray(value)) {
                const rec = value as Record<string, unknown>
                const blocks: NativeContentBlock[] = []
                const imgAttachments: Array<Record<string, unknown>> = []
                if (rec['attachment'] && typeof rec['attachment'] === 'object') {
                  imgAttachments.push(rec['attachment'] as Record<string, unknown>)
                }
                if (Array.isArray(rec['attachments'])) {
                  for (const att of rec['attachments']) {
                    if (att && typeof att === 'object') imgAttachments.push(att as Record<string, unknown>)
                  }
                }
                if (Array.isArray(rec['contentBlocks'])) {
                  for (const cb of rec['contentBlocks']) {
                    if (cb && typeof cb === 'object' && (cb as Record<string, unknown>)['type'] === 'image') {
                      const att = (cb as Record<string, unknown>)['attachment']
                      if (att && typeof att === 'object') imgAttachments.push(att as Record<string, unknown>)
                    }
                  }
                }
                if (imgAttachments.length > 0) {
                  /* Strip huge raw base64 payloads from JSON text block; emit REAL { type: 'image', attachment } blocks! */
                  const cleanMeta: Record<string, unknown> = {}
                  for (const [k, v] of Object.entries(rec)) {
                    if (k === 'dataBase64' || k === 'imageDataUrl' || k === 'fastImageDataUrl' || k === 'attachment' || k === 'attachments' || k === 'contentBlocks') {
                      continue
                    }
                    cleanMeta[k] = v
                  }
                  cleanMeta['attachedImageCount'] = imgAttachments.length
                  blocks.push({ type: 'text', text: JSON.stringify(cleanMeta) })
                  for (const att of imgAttachments) {
                    blocks.push({ type: 'image', attachment: att })
                  }
                  return blocks
                }
              }
              return [
                {
                  type: 'text',
                  text: typeof value === 'string' ? value : JSON.stringify(value ?? { ok: true }),
                },
              ]
            },
          },
          ...(typeof binding.timeoutMs === 'number' ? { timeoutMs: binding.timeoutMs } : {}),
          execute: async (args, exec) => await binding.execute(args, exec ?? {}),
        }
        const disposeTool = toolsSvc.register(def)
        if (typeof disposeTool === 'function') setupDisposers.push(disposeTool)
        registeredTools.push(binding.name)
      }
      /* Enforce strict inherited-tool allowlist on amadeus-router via scoped agentCtx.tools.restrict({ allow })! */
      applyScopedToolAllowlist(agentCtx, agent)
      if (agentPreset === 'amadeus-router') {
        const check = assertCognitiveChannelHasNoHeavyTools('router', registeredTools)
        if (!check.ok) {
          toolRestrictError = `heavy-tools-detected:${check.offendingTools.join(',')}`
        }
      }
    }
    /* Physical belt-and-suspenders router-guard on amadeus-router ctx: blocks cua_run_code/cua/mcp__/guizang_/remotion_
     * even if dynamically registered after tools.restrict (idempotent per agentCtx, zero impact on worker sessions). */
    if (agentCtx && typeof agentCtx === 'object' && !guardedAgentContexts.has(agentCtx)) {
      guardedAgentContexts.add(agentCtx)
      try {
        const disposeGuard = applyRouterForegroundGuard(agentCtx as unknown as Record<string, unknown>, {
          presetId: agentPreset,
          strictNoShell: agentPreset === 'amadeus-router',
        })
        if (typeof disposeGuard === 'function') setupDisposers.push(disposeGuard)
      } catch {
        /* isolate if minimal mock ctx */
      }
    }

    const promptSvc = resolveSetupSystemPrompt(agentCtx)
    if (promptSvc && typeof promptSvc.section === 'function') {
      for (const sec of promptBindings) {
        const disposeSec = promptSvc.section({
          name: sec.name,
          order: sec.order,
          text: sec.text,
          interpolate: false,
        })
        if (typeof disposeSec === 'function') setupDisposers.push(disposeSec)
      }
    }

    if (typeof agentCtx.on === 'function') {
      const disposeStatus = agentCtx.on('agent/status', ({ status }) => {
        if (disposed) return
        if (status === 'running') {
          observedStatus = 'running'
          statusRunningCount += 1
          lastActivityAt = now()
        } else if (status === 'idle') {
          observedStatus = 'idle'
        }
        notifyLifecycleWaiters()
      })
      if (typeof disposeStatus === 'function') setupDisposers.push(disposeStatus)

      const disposeStream = agentCtx.on('agent/assistant-stream', ({ frame }) => {
        if (disposed || !frame) return
        if (frame.type === 'start') {
          streamStartCount += 1
          streamActive = true
          lastActivityAt = now()
          options.onStreamStart?.({
            attemptId: frame.attemptId,
            revision: frame.revision,
            turn: frame.turn,
            step: frame.step,
          })
          notifyLifecycleWaiters()
          return
        }
        if (frame.type === 'chunk' && frame.chunk && frame.chunk.type === 'text-delta' && typeof frame.chunk.text === 'string') {
          lastActivityAt = now()
          options.onTextDelta?.({
            attemptId: frame.attemptId,
            revision: frame.revision,
            index: frame.index,
            text: frame.chunk.text,
            time: typeof frame.time === 'number' ? frame.time : now(),
          })
          return
        }
        if (frame.type === 'end') {
          streamEndCount += 1
          streamActive = false
          lastActivityAt = now()
          options.onStreamEnd?.({
            attemptId: frame.attemptId,
            revision: frame.revision,
            outcomeKind: frame.outcome?.kind === 'abandoned' ? 'abandoned' : 'committed',
          })
          notifyLifecycleWaiters()
        }
      })
      streamListenerAttached = true
      if (typeof disposeStream === 'function') setupDisposers.push(disposeStream)

      const recordAgentError = (eventName: string, payload: unknown): void => {
        if (disposed) return
        const rec = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
        const err = rec && 'error' in rec ? rec['error'] : payload
        lastTurnError = err ?? new Error(`${eventName}: unknown error`)
        errorCount += 1
        streamActive = false
        observedStatus = 'idle'
        lastActivityAt = now()
        try {
          options.onError?.(lastTurnError, { sessionId: activeSessionId, eventName, at: lastActivityAt })
        } catch {
          /* isolate callback */
        }
        /* Item 4c: Native error listener triggers authorized model failover even when turn started directly in DSH UI. */
        if (typeof options.onRateLimitOrModelError === 'function' && !nativeRateLimitHandling) {
          const errRec = lastTurnError && typeof lastTurnError === 'object' ? (lastTurnError as Record<string, unknown>) : null
          const errStatus = errRec ? Number(errRec['status'] ?? errRec['statusCode']) : NaN
          const errText =
            lastTurnError instanceof Error
              ? lastTurnError.message
              : errRec && typeof errRec['message'] === 'string'
                ? String(errRec['message'])
                : String(lastTurnError ?? '')
          const isRateLimit =
            errStatus === 429 ||
            /\b429\b|rate[\s_-]*limit|too many requests|超出请求限流|请求限流/i.test(errText)
          const isModelUnavailable =
            [401, 403, 404, 410].includes(errStatus) ||
            /model[_\\s-]*(?:not[_\\s-]*found|unavailable|offline)|provider[_\\s-]*(?:unavailable|down)|quota[_\\s-]*exceeded|budget[_\\s-]*exceeded/i.test(
              errText,
            )
          if (isRateLimit || isModelUnavailable) {
            const curM = agentHandle?.model?.current?.()
            const currentModel =
              curM && typeof curM.provider === 'string' && typeof curM.model === 'string' && curM.provider && curM.model
                ? { provider: curM.provider, model: curM.model }
                : null
            nativeRateLimitHandling = true
            void Promise.resolve(
              options.onRateLimitOrModelError({
                error: lastTurnError,
                sessionId: activeSessionId,
                eventName,
                currentModel,
                isRateLimit,
                at: lastActivityAt,
              }),
            )
              .catch(() => {})
              .finally(() => {
                nativeRateLimitHandling = false
              })
          }
        }
        notifyLifecycleWaiters()
      }
      const disposeAgentErr = agentCtx.on('agent/error', (payload) => recordAgentError('agent/error', payload))
      if (typeof disposeAgentErr === 'function') setupDisposers.push(disposeAgentErr)
      const disposeReqErr = agentCtx.on('agent/request-error', (payload) => recordAgentError('agent/request-error', payload))
      if (typeof disposeReqErr === 'function') setupDisposers.push(disposeReqErr)

      const disposeSessionEv = agentCtx.on('session/event', (payload) => {
        if (disposed || !payload) return
        const rec = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
        const ev =
          rec && rec['event'] && typeof rec['event'] === 'object'
            ? (rec['event'] as { readonly type?: string; readonly seq?: number; readonly time?: number; readonly data?: unknown })
            : (rec as { readonly type?: string; readonly seq?: number; readonly time?: number; readonly data?: unknown } | null)
        if (!ev || typeof ev.type !== 'string') return
        try {
          options.onSessionEvent?.({
            type: ev.type,
            ...(typeof ev.seq === 'number' ? { seq: ev.seq } : {}),
            ...(typeof ev.time === 'number' ? { time: ev.time } : {}),
            data: ev.data,
          })
        } catch {
          /* isolate callback */
        }
      })
      if (typeof disposeSessionEv === 'function') setupDisposers.push(disposeSessionEv)

      /* Defense-in-depth CUA prompt stripping on amadeus-router via official DSH system-prompt/assemble waterfall. */
      const rawAgentOn = agentCtx.on as unknown as (ev: string, fn: (...args: any[]) => unknown) => (() => void) | void
      const disposeAssemble = rawAgentOn.call(
        agentCtx,
        'system-prompt/assemble',
        async (
          assembly: { readonly sections?: readonly { readonly name?: string }[] } | undefined,
          _context: unknown,
          next: () => Promise<{ readonly sections?: readonly { readonly name?: string }[] }>,
        ) => {
          const res = typeof next === 'function' ? await next() : assembly
          if (!res || !Array.isArray(res.sections)) return res
          const filtered = res.sections.filter((s) => s?.name !== 'computer-use:dsh-cua')
          const stripped = res.sections.length - filtered.length
          localSystemSectionNames = filtered
            .map((s) => (s && typeof s.name === 'string' ? s.name : ''))
            .filter(Boolean)
          if (stripped > 0) {
            localStrippedCuaPromptCount += stripped
            return { ...res, sections: filtered }
          }
          return res
        },
      )
      if (typeof disposeAssemble === 'function') setupDisposers.push(disposeAssemble)
    }
  }

  /* Mount Way-A agentPreset on agentCtx during async setup(), matching DSH 0.3.0-rc.1 sessionController.composeAgent & dsh-cua-mcp. */
  const resolveAgentPresetsService = (agentCtx?: unknown): NativeAgentPresetsServiceLike | null => {
    try {
      const fromOpt = typeof options.resolveAgentPresets === 'function' ? options.resolveAgentPresets() : null
      if (fromOpt && typeof fromOpt === 'object') return fromOpt
    } catch {
      /* isolate */
    }
    const fromAgentCtx = readCtxService<NativeAgentPresetsServiceLike>(agentCtx, 'agentPresets')
    if (fromAgentCtx && typeof fromAgentCtx === 'object') return fromAgentCtx
    return null
  }

  const mountPresetOnAgentCtx = async (
    agentCtx: NativeAgentSetupContext,
  ): Promise<{ readonly ok: boolean; readonly error: string | null; readonly composedPreset: string | null }> => {
    const presetsSvc = resolveAgentPresetsService(agentCtx)
    if (!presetsSvc || typeof presetsSvc.mount !== 'function') {
      return { ok: true, error: null, composedPreset: composedPresetId }
    }
    try {
      if (typeof presetsSvc.composedPreset === 'function') {
        const existingComp = presetsSvc.composedPreset(agentCtx)
        if (existingComp === agentPreset) {
          composedPresetId = agentPreset
          presetMountError = null
          return { ok: true, error: null, composedPreset: agentPreset }
        }
      }
    } catch {
      /* ignore composedPreset probe error */
    }
    try {
      await presetsSvc.mount(agentCtx, agentPreset)
      let actualComp: string | null = agentPreset
      if (typeof presetsSvc.composedPreset === 'function') {
        try {
          const probed = presetsSvc.composedPreset(agentCtx)
          if (typeof probed === 'string' && probed.trim()) actualComp = probed.trim()
        } catch {
          /* ignore */
        }
      }
      composedPresetId = actualComp
      presetMountError = null
      return { ok: true, error: null, composedPreset: actualComp }
    } catch (err) {
      /* NEVER silently swallow preset mount failure: surface exact error in diagnostics and signal rotation! */
      const errMsg = err instanceof Error ? err.message : String(err)
      presetMountError = errMsg
      let currentComp: string | null = null
      if (typeof presetsSvc.composedPreset === 'function') {
        try {
          const probed = presetsSvc.composedPreset(agentCtx)
          if (typeof probed === 'string' && probed.trim()) currentComp = probed.trim()
        } catch {
          /* ignore */
        }
      }
      composedPresetId = currentComp
      return { ok: false, error: errMsg, composedPreset: currentComp }
    }
  }

  let rotationSeq = 0
  let pendingForceRotateReason: string | null = null

  const isSessionArchivedNow = async (sid: string, handle?: NativeAgentHandle | null): Promise<boolean> => {
    const hRec = handle as unknown as { archived?: boolean; session?: { archived?: boolean } } | null | undefined
    if (hRec?.archived === true || hRec?.session?.archived === true) return true
    if (typeof options.isSessionArchived === 'function') {
      try {
        return Boolean(await options.isSessionArchived(sid))
      } catch {
        /* isolate host check */
      }
    }
    return false
  }

  const tryUnarchiveSession = async (sid: string): Promise<boolean> => {
    if (typeof options.unarchiveSession !== 'function') return false
    try {
      const res = await options.unarchiveSession(sid)
      if (res === false) return false
      if (res && typeof res === 'object' && 'ok' in res && res.ok === false) return false
      const stillArchived = await isSessionArchivedNow(sid, null)
      return !stillArchived
    } catch {
      return false
    }
  }

  const isHandlePaused = (handle: NativeAgentHandle | null | undefined): boolean => {
    if (!handle) return false
    const rec = handle as unknown as { status?: string; paused?: boolean }
    return rec.status === 'paused' || rec.paused === true
  }

  const isHandleDisposed = (handle: NativeAgentHandle | null | undefined): boolean => {
    if (!handle) return false
    const rec = handle as unknown as {
      disposed?: boolean
      ctx?: {
        get?: unknown
        isActive?: boolean
        scope?: { isActive?: boolean }
        fiber?: { disposed?: boolean }
      }
    }
    if (rec.disposed === true) return true
    const agentCtx = rec.ctx
    if (!agentCtx || typeof agentCtx !== 'object') return false
    /* Cordis 4 strict Context Proxy throws on unknown property access like ctx.isActive without inject.
     * Always inspect scope.isActive / fiber.disposed inside try/catch, and only read plain mock ctx.isActive
     * when agentCtx does not expose Cordis Context.get(). */
    try {
      if (agentCtx.scope?.isActive === false) return true
    } catch {
      /* ignore strict proxy trap */
    }
    try {
      if (agentCtx.fiber?.disposed === true) return true
    } catch {
      /* ignore strict proxy trap */
    }
    if (typeof agentCtx.get !== 'function') {
      try {
        if (agentCtx.isActive === false) return true
      } catch {
        /* ignore */
      }
    }
    return false
  }

  const inspectCachedHandleHealth = async (
    agentsService: NativeAgentsService,
  ): Promise<
    | { readonly healthy: true }
    | { readonly healthy: false; readonly reason: 'archived' | 'paused' | 'disposed' | 'missing-from-registry' }
  > => {
    if (!agentHandle) return { healthy: false, reason: 'missing-from-registry' }
    if (await isSessionArchivedNow(activeSessionId, agentHandle)) {
      return { healthy: false, reason: 'archived' }
    }
    if (isHandleDisposed(agentHandle)) {
      return { healthy: false, reason: 'disposed' }
    }
    if (isHandlePaused(agentHandle)) {
      return { healthy: false, reason: 'paused' }
    }
    if (typeof agentsService.get === 'function') {
      const liveInRegistry = agentsService.get(activeSessionId)
      if (!liveInRegistry || isHandleDisposed(liveInRegistry)) {
        return { healthy: false, reason: 'missing-from-registry' }
      }
    }
    return { healthy: true }
  }

  const ensureReady = async (ensureOpts?: { readonly forceRotateReason?: string }): Promise<NativeRouterReadyResult> => {
    if (!isAvailable()) {
      return Object.freeze({
        ok: false,
        nativeRouterAvailable: false,
        sessionId: activeSessionId,
        registeredTools: Object.freeze([]),
        error: 'ctx.agents is unavailable on this host',
      })
    }
    const agentsServiceCheck = resolveAgents()
    if (!agentsServiceCheck) {
      return Object.freeze({
        ok: false,
        nativeRouterAvailable: false,
        sessionId: activeSessionId,
        registeredTools: Object.freeze([]),
        error: 'ctx.agents is unavailable on this host',
      })
    }

    if (ensureOpts?.forceRotateReason) {
      pendingForceRotateReason = ensureOpts.forceRotateReason
      await invalidateHandle()
    } else if (agentHandle) {
      /* Item 2: NEVER blindly trust cached agentHandle — verify live archived/paused/disposed/registry health! */
      const health = await inspectCachedHandleHealth(agentsServiceCheck)
      if (health.healthy) {
        return Object.freeze({
          ok: true,
          nativeRouterAvailable: true,
          resumed: true,
          sessionId: activeSessionId,
          registeredTools: Object.freeze([...registeredTools]),
        })
      }
      if (health.reason === 'archived') {
        const unarchived = await tryUnarchiveSession(activeSessionId)
        if (unarchived) {
          const postHealth = await inspectCachedHandleHealth(agentsServiceCheck)
          if (postHealth.healthy) {
            return Object.freeze({
              ok: true,
              nativeRouterAvailable: true,
              resumed: true,
              sessionId: activeSessionId,
              registeredTools: Object.freeze([...registeredTools]),
            })
          }
        } else {
          pendingForceRotateReason = 'archived-session-unarchive-failed'
        }
        await invalidateHandle()
      } else if (health.reason === 'paused') {
        const pausable = agentHandle as unknown as { resume?: () => unknown }
        let resumedInPlace = false
        if (typeof pausable.resume === 'function') {
          try {
            await pausable.resume()
            resumedInPlace = !isHandlePaused(agentHandle) && !isHandleDisposed(agentHandle)
          } catch {
            resumedInPlace = false
          }
        }
        if (resumedInPlace) {
          return Object.freeze({
            ok: true,
            nativeRouterAvailable: true,
            resumed: true,
            sessionId: activeSessionId,
            registeredTools: Object.freeze([...registeredTools]),
          })
        }
        await invalidateHandle()
      } else {
        /* disposed or missing-from-registry: drop stale cached handle and re-establish cleanly. */
        await invalidateHandle()
      }
    }
    if (readyPromise) return readyPromise

    readyPromise = (async () => {
      const agentsService = resolveAgents()
      if (!agentsService) {
        readyPromise = null
        return Object.freeze({
          ok: false,
          nativeRouterAvailable: false,
          sessionId: activeSessionId,
          registeredTools: Object.freeze([]),
          error: 'ctx.agents is unavailable on this host',
        })
      }
      const resolvedOpts = resolveAgentOptions()
      const wsBinding =
        typeof options.resolveWorkspaceBinding === 'function' ? options.resolveWorkspaceBinding() : null
      const resolvedCwd =
        (typeof wsBinding?.cwd === 'string' && wsBinding.cwd.trim()) ||
        (typeof options.cwd === 'string' && options.cwd.trim()) ||
        ''

      const attachToWorkspace = async (sid: string): Promise<void> => {
        if (typeof wsBinding?.attachSession !== 'function') return
        try {
          await wsBinding.attachSession(sid)
        } catch {
          /* non-fatal workspace attachment failure */
        }
      }

      const hasMissingLegacyCwd = (handle: NativeAgentHandle | null | undefined): boolean => {
        if (!resolvedCwd || !handle?.session?.header) return false
        const headerCwd = handle.session.header.cwd
        return typeof headerCwd !== 'string' || headerCwd.trim().length === 0
      }

      const inspectLegacyPresetReason = async (
        handle: NativeAgentHandle | null | undefined,
      ): Promise<{ readonly isLegacy: boolean; readonly reason: string; readonly carrySummary?: string } | null> => {
        if (!handle || migratedLegacyPreset) return null
        if (typeof options.detectLegacyPreset === 'function') {
          try {
            const custom = options.detectLegacyPreset(handle)
            if (custom?.isLegacy) return custom
          } catch {
            /* isolate */
          }
        }
        const liveTools = inspectActiveToolNames(handle.ctx, handle)
        if (liveTools.length > 0) {
          activeToolNames = liveTools
          const polluted = detectPollutedCodingTools(liveTools)
          pollutedToolsDetected = polluted
          if (polluted.length >= 2 || polluted.some((t) => IMMEDIATE_POLLUTION_TOOLS.has(t))) {
            return {
              isLegacy: true,
              reason: `polluted-coding-tools:${polluted.join(',')}`,
            }
          }
        }
        const presetsSvc = resolveAgentPresetsService(handle.ctx)
        if (presetsSvc && typeof presetsSvc.composedPreset === 'function') {
          try {
            const composed = presetsSvc.composedPreset(handle.ctx)
            if (typeof composed === 'string' && composed.trim() && composed.trim() !== agentPreset) {
              return {
                isLegacy: true,
                reason: `composed-preset-mismatch:${composed.trim()}`,
              }
            }
          } catch {
            /* isolate */
          }
        }
        if (presetsSvc && typeof presetsSvc.inspectCompositions === 'function') {
          try {
            const comps = presetsSvc.inspectCompositions(handle.ctx)
            if (Array.isArray(comps) && comps.length > 0) {
              const matched = comps.some((c) => c && c.id === agentPreset)
              if (!matched) {
                return {
                  isLegacy: true,
                  reason: `preset-locked-to-legacy:${comps.map((c) => c?.id || 'unknown').join(',')}`,
                }
              }
            }
          } catch {
            /* isolate */
          }
        }
        const headerObj = handle.session?.header as (Record<string, unknown> & { meta?: Record<string, unknown> }) | undefined
        const headerPreset = headerObj?.['agentPreset'] ?? headerObj?.meta?.['agentPreset']
        if (typeof headerPreset === 'string' && headerPreset.trim() && headerPreset.trim() !== agentPreset) {
          return {
            isLegacy: true,
            reason: `header-preset-mismatch:${headerPreset.trim()}`,
          }
        }
        if (typeof options.requireSkillName === 'string' && options.requireSkillName.trim()) {
          const reqSkill = options.requireSkillName.trim()
          type SkillSvcLike = {
            readonly list?: (lookup?: { readonly cwd?: string; readonly scope?: unknown }) => Promise<Array<{ readonly name?: string }>> | Array<{ readonly name?: string }>
          }
          /* DSH 0.3.0-rc.1 official Cordis service name is plural 'skills'; fall back to 'skill' for legacy unit-test mocks. */
          const skillSvc =
            readCtxService<SkillSvcLike>(handle.ctx, 'skills') ??
            readCtxService<SkillSvcLike>(handle.ctx, 'skill')
          if (skillSvc && typeof skillSvc.list === 'function') {
            try {
              const listed = await skillSvc.list({ ...(resolvedCwd ? { cwd: resolvedCwd } : {}), scope: handle })
              if (Array.isArray(listed) && !listed.some((s) => s && s.name === reqSkill)) {
                return {
                  isLegacy: true,
                  reason: `missing-required-skill:${reqSkill}`,
                }
              }
            } catch {
              /* isolate */
            }
          }
        }
        return null
      }

      const clearSetupDisposers = (): void => {
        for (const fn of setupDisposers.splice(0)) {
          try {
            fn()
          } catch {
            /* ignore */
          }
        }
        registeredTools.length = 0
        setupAttachedAgent = null
        streamListenerAttached = false
      }

      const isSetupCompleteFor = (handle: NativeAgentHandle | null | undefined): boolean =>
        Boolean(
          handle &&
            setupAttachedAgent === handle &&
            streamListenerAttached &&
            (toolBindings.length === 0 || registeredTools.length > 0),
        )

      const canAttachSetupTo = (ctxObj: NativeAgentSetupContext | undefined): ctxObj is NativeAgentSetupContext => {
        if (!ctxObj || typeof ctxObj !== 'object' || typeof ctxObj.on !== 'function') return false
        if (toolBindings.length === 0) return true
        const toolsSvc = resolveSetupTools(ctxObj)
        return Boolean(toolsSvc && typeof toolsSvc.register === 'function')
      }

      const nextRotatedSessionId = (currentSid: string): string => {
        rotationSeq += 1
        return computeNextRotatedSessionId(currentSid, baseSessionId)
      }

      try {
        let legacyCarrySummary: string | null = null
        let forceRotateFromLegacy = false
        let forceRotateReason = pendingForceRotateReason
        pendingForceRotateReason = null

        /* Pre-boot archived check: if persisted sessionId is archived, try unarchive first; if still archived, rotate cleanly. */
        if (!forceRotateReason && (await isSessionArchivedNow(activeSessionId, null))) {
          const unarchived = await tryUnarchiveSession(activeSessionId)
          if (!unarchived) {
            forceRotateReason = 'archived-session'
          }
        }
        if (forceRotateReason) {
          forceRotateFromLegacy = true
          legacyCarrySummary = options.getCarryoverSummary?.() ?? null
        }

        const existingLive =
          !forceRotateFromLegacy && typeof agentsService.get === 'function'
            ? agentsService.get(activeSessionId)
            : undefined
        const existingUnhealthy =
          Boolean(existingLive) &&
          (isHandleDisposed(existingLive) ||
            isHandlePaused(existingLive) ||
            (await isSessionArchivedNow(activeSessionId, existingLive)))
        const existingLegacy = existingLive && !existingUnhealthy ? await inspectLegacyPresetReason(existingLive) : null
        if (existingLegacy?.isLegacy) {
          forceRotateFromLegacy = true
          forceRotateReason = existingLegacy.reason
          lastRotationReason = existingLegacy.reason
          migratedLegacyPreset = true
          legacyCarrySummary = existingLegacy.carrySummary ?? options.getCarryoverSummary?.() ?? null
        } else if (
          existingLive &&
          !existingUnhealthy &&
          typeof existingLive.followup === 'function' &&
          !hasMissingLegacyCwd(existingLive)
        ) {
          let existingMountFailedReason: string | null = null
          if (!isSetupCompleteFor(existingLive) && canAttachSetupTo(existingLive.ctx)) {
            try {
              clearSetupDisposers()
              const mountRes = await mountPresetOnAgentCtx(existingLive.ctx)
              if (!mountRes.ok) {
                existingMountFailedReason = `preset-mount-failed:${mountRes.error || 'unknown'}`
                clearSetupDisposers()
              } else {
                runPureSetup(existingLive.ctx, existingLive)
                setupAttachedAgent = existingLive
              }
            } catch {
              /* existingLive.ctx may be unloading/disposed and reject registrations; cleanly clear and fall back to resume/create. */
              clearSetupDisposers()
            }
          }
          if (existingMountFailedReason) {
            forceRotateFromLegacy = true
            forceRotateReason = existingMountFailedReason
            lastRotationReason = existingMountFailedReason
            migratedLegacyPreset = true
            legacyCarrySummary = options.getCarryoverSummary?.() ?? null
          } else if (isSetupCompleteFor(existingLive)) {
            agentHandle = existingLive
            syncActiveToolDiagnostics(existingLive)
            lastActivityAt = now()
            await attachToWorkspace(activeSessionId)
            readyPromise = null
            return Object.freeze({
              ok: true,
              nativeRouterAvailable: true,
              resumed: true,
              sessionId: activeSessionId,
              registeredTools: Object.freeze([...registeredTools]),
            })
          }
          /* existingLive lacked an attachable .ctx: NEVER fake ok:true with empty tools/no stream listener; fall through to resume/rotate. */
        }

        try {
          if (forceRotateFromLegacy) {
            throw new Error(
              forceRotateReason
                ? `router session "${activeSessionId}" requires rotation (${forceRotateReason})`
                : `legacy preset session "${activeSessionId}" requires one-time rotation to "${agentPreset}"`,
            )
          }
          let resumeMountError: string | null = null
          const resumedRaw = await agentsService.resume({
            resumeSessionId: activeSessionId,
            ...(resolvedOpts ? { agentOptions: resolvedOpts } : {}),
            setup: async (agentCtx, agent) => {
              const mountRes = await mountPresetOnAgentCtx(agentCtx)
              if (!mountRes.ok) {
                resumeMountError = mountRes.error || 'unknown'
              }
              runPureSetup(agentCtx, agent)
            },
          })
          const unwrapped = unwrapCreatedAgent(resumedRaw)
          const resumedUnhealthy =
            isHandleDisposed(unwrapped.agent) ||
            isHandlePaused(unwrapped.agent) ||
            (await isSessionArchivedNow(activeSessionId, unwrapped.agent))
          const resumedLegacy = !resumedUnhealthy ? await inspectLegacyPresetReason(unwrapped.agent) : null
          if (resumeMountError || resumedUnhealthy || hasMissingLegacyCwd(unwrapped.agent) || resumedLegacy?.isLegacy) {
            /* DSH 0.3.0-rc.1 requires header.cwd, active unarchived/unpaused handle & clean slim preset composition; rotate cleanly. */
            forceRotateFromLegacy = true
            lastRotationReason = resumeMountError
              ? `preset-mount-failed:${resumeMountError}`
              : resumedLegacy?.isLegacy
                ? resumedLegacy.reason
                : resumedUnhealthy
                  ? 'resumed-session-unhealthy'
                  : 'missing-legacy-cwd'
            legacyCarrySummary = resumedLegacy?.carrySummary ?? options.getCarryoverSummary?.() ?? null
            if (resumedLegacy?.isLegacy || resumeMountError) {
              migratedLegacyPreset = true
            }
            try {
              await unwrapped.dispose?.()
            } catch {
              /* ignore */
            }
            clearSetupDisposers()
            throw new Error(
              resumeMountError
                ? `resumed session "${activeSessionId}" preset mount failed (${resumeMountError}); rotating`
                : resumedUnhealthy
                  ? `resumed session "${activeSessionId}" is archived/paused/disposed; rotating`
                  : resumedLegacy?.isLegacy
                    ? `legacy preset session "${activeSessionId}" (${resumedLegacy.reason}); rotating to "${agentPreset}"`
                    : `legacy session "${activeSessionId}" header has no cwd; rotating`,
            )
          }
          if ((!streamListenerAttached || (toolBindings.length > 0 && registeredTools.length === 0)) && canAttachSetupTo(unwrapped.agent.ctx)) {
            runPureSetup(unwrapped.agent.ctx, unwrapped.agent)
          }
          setupAttachedAgent = unwrapped.agent
          agentHandle = unwrapped.agent
          handleDispose = unwrapped.dispose
          syncActiveToolDiagnostics(unwrapped.agent)
          lastActivityAt = now()
          await attachToWorkspace(activeSessionId)
          readyPromise = null
          return Object.freeze({
            ok: true,
            nativeRouterAvailable: true,
            resumed: true,
            sessionId: activeSessionId,
            registeredTools: Object.freeze([...registeredTools]),
          })
        } catch {
          clearSetupDisposers()
          const createForSession = async (targetSid: string) =>
            await agentsService.create({
              sessionId: targetSid,
              meta: {
                agentPreset,
                ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
              },
              ...(resolvedOpts ? { agentOptions: resolvedOpts } : {}),
              setup: async (agentCtx, agent) => {
                await mountPresetOnAgentCtx(agentCtx)
                runPureSetup(agentCtx, agent)
              },
            })

          let targetSid = forceRotateFromLegacy ? nextRotatedSessionId(activeSessionId) : activeSessionId
          let createdRaw: NativeCreatedAgentResult
          try {
            createdRaw = await createForSession(targetSid)
          } catch (createErr) {
            const msg = createErr instanceof Error ? createErr.message : String(createErr)
            if (resolvedCwd && /records no cwd|cwd|conflict|already|archive/i.test(msg)) {
              clearSetupDisposers()
              targetSid = nextRotatedSessionId(targetSid)
              createdRaw = await createForSession(targetSid)
            } else {
              throw createErr
            }
          }
          const rotated = targetSid !== activeSessionId
          activeSessionId = targetSid
          if (rotated && forceRotateReason && !lastRotationReason) {
            lastRotationReason = forceRotateReason
          }
          const unwrapped = unwrapCreatedAgent(createdRaw)
          if ((!streamListenerAttached || (toolBindings.length > 0 && registeredTools.length === 0)) && canAttachSetupTo(unwrapped.agent.ctx)) {
            runPureSetup(unwrapped.agent.ctx, unwrapped.agent)
          }
          setupAttachedAgent = unwrapped.agent
          agentHandle = unwrapped.agent
          handleDispose = unwrapped.dispose
          syncActiveToolDiagnostics(unwrapped.agent)
          lastActivityAt = now()
          await attachToWorkspace(activeSessionId)
          if (rotated && legacyCarrySummary && typeof unwrapped.agent.inject === 'function') {
            try {
              const carryMsg = nextMessage(
                `[会话自愈接续摘要] 已平滑切换至活跃未归档的 ${agentPreset} 会话，保留原有工作区与记忆连续性：${String(legacyCarrySummary).slice(0, 800)}`,
                { kind: 'amadeus-workspace', form: 'recall' },
                'amadeus-workspace',
              )
              unwrapped.agent.inject(carryMsg)
              injectCount += 1
            } catch {
              /* non-fatal carryover inject */
            }
          }
          if (rotated && typeof options.onSessionRotated === 'function') {
            try {
              options.onSessionRotated(activeSessionId)
            } catch {
              /* isolate callback */
            }
          }
          readyPromise = null
          return Object.freeze({
            ok: true,
            nativeRouterAvailable: true,
            resumed: false,
            sessionId: activeSessionId,
            registeredTools: Object.freeze([...registeredTools]),
          })
        }
      } catch (err) {
        readyPromise = null
        return Object.freeze({
          ok: false,
          nativeRouterAvailable: true,
          sessionId: activeSessionId,
          registeredTools: Object.freeze([]),
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()

    return readyPromise
  }

  const invalidateHandle = async (): Promise<void> => {
    const oldDispose = handleDispose
    handleDispose = null
    agentHandle = null
    setupAttachedAgent = null
    streamListenerAttached = false
    readyPromise = null
    streamActive = false
    observedStatus = 'idle'
    for (const fn of setupDisposers.splice(0)) {
      try {
        fn()
      } catch {
        /* ignore */
      }
    }
    registeredTools.length = 0
    if (typeof oldDispose === 'function') {
      try {
        await oldDispose()
      } catch {
        /* ignore */
      }
    }
  }

  const dispatchWithSelfHeal = async (
    mode: 'followup' | 'steer',
    input: NativeRouterMessageInput,
    source: Record<string, unknown>,
  ): Promise<NativeRouterDispatchResult> => {
    const ready = await ensureReady()
    if (!ready.ok || !agentHandle) {
      return Object.freeze({ ok: false, nativeRouterAvailable: ready.nativeRouterAvailable, error: ready.error })
    }
    const sendOnce = (handle: NativeAgentHandle, msg: ReturnType<typeof nextMessage>): void => {
      lastTurnError = null
      const srcKind =
        typeof (msg.source as { readonly kind?: unknown } | undefined)?.kind === 'string'
          ? String((msg.source as { readonly kind?: string }).kind).trim()
          : null
      if (srcKind) lastInboundSourceKind = srcKind
      lastWakeDispatch = {
        streamStartBefore: streamStartCount,
        streamEndBefore: streamEndCount,
        statusRunningBefore: statusRunningCount,
        errorCountBefore: errorCount,
        dispatchedAt: now(),
      }
      if (mode === 'steer') {
        handle.steer(msg)
        steerCount += 1
      } else {
        handle.followup(msg)
        followupCount += 1
      }
      lastActivityAt = now()
    }
    const msg = nextMessage(input, source, 'user')
    try {
      sendOnce(agentHandle, msg)
      return Object.freeze({ ok: true, nativeRouterAvailable: true, messageId: msg.id })
    } catch (dispatchErr) {
      const errMsg = dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr)
      /* Item 2c: On archive-admission / archived / paused / disposed dispatch fault, unarchive or smoothly rotate and replay once! */
      const unarchived = /archive/i.test(errMsg) ? await tryUnarchiveSession(activeSessionId) : false
      const healed = unarchived
        ? await ensureReady()
        : await ensureReady({ forceRotateReason: `dispatch-${mode}-fault:${errMsg.slice(0, 80)}` })
      if (!healed.ok || !agentHandle) {
        return Object.freeze({
          ok: false,
          nativeRouterAvailable: healed.nativeRouterAvailable,
          error: healed.error || errMsg,
        })
      }
      const replayMsg = nextMessage(input, source, 'user')
      try {
        sendOnce(agentHandle, replayMsg)
        return Object.freeze({ ok: true, nativeRouterAvailable: true, messageId: replayMsg.id })
      } catch (replayErr) {
        return Object.freeze({
          ok: false,
          nativeRouterAvailable: true,
          error: replayErr instanceof Error ? replayErr.message : String(replayErr),
        })
      }
    }
  }

  const waitForTurnIdle = async (waitOpts?: { readonly timeoutMs?: number; readonly bootGraceMs?: number }): Promise<void> => {
    lastWaitTimedOut = false
    if (!agentHandle) return
    const timeoutMs =
      typeof waitOpts?.timeoutMs === 'number' && Number.isFinite(waitOpts.timeoutMs) && waitOpts.timeoutMs > 0
        ? waitOpts.timeoutMs
        : 60_000
    const bootGraceMs =
      typeof waitOpts?.bootGraceMs === 'number' && Number.isFinite(waitOpts.bootGraceMs) && waitOpts.bootGraceMs > 0
        ? waitOpts.bootGraceMs
        : 1_500
    const hasNativeWhenIdle = typeof agentHandle.whenIdle === 'function'
    const wake = lastWakeDispatch
    const cancelAtStart = cancelCount
    const errAtStart = wake ? wake.errorCountBefore : errorCount
    const isCancelledSinceStart = () => disposed || cancelCount > cancelAtStart
    const hasErroredSinceStart = () => errorCount > errAtStart
    const hasStartedSinceWake = () =>
      !wake ||
      isCancelledSinceStart() ||
      hasErroredSinceStart() ||
      streamStartCount > wake.streamStartBefore ||
      streamEndCount > wake.streamEndBefore ||
      statusRunningCount > wake.statusRunningBefore ||
      agentHandle?.status === 'running' ||
      observedStatus === 'running'

    if (wake && !hasStartedSinceWake()) {
      await new Promise<void>((resolve) => {
        let done = false
        let tm: ReturnType<typeof setTimeout> | null = null
        const finish = () => {
          if (done) return
          done = true
          cancelTrackedTimer(tm)
          tm = null
          lifecycleWaiters.delete(onEvent)
          resolve()
        }
        const onEvent = () => {
          if (isCancelledSinceStart() || hasErroredSinceStart() || hasStartedSinceWake()) finish()
        }
        tm = scheduleTrackedTimer(finish, bootGraceMs)
        lifecycleWaiters.add(onEvent)
        onEvent()
      })
    }

    if (isCancelledSinceStart() || hasErroredSinceStart()) {
      if (lastWakeDispatch === wake) lastWakeDispatch = null
      return
    }

    const isAlreadySettledIdle = () =>
      isCancelledSinceStart() ||
      hasErroredSinceStart() ||
      (!streamActive &&
        agentHandle?.status !== 'running' &&
        observedStatus !== 'running' &&
        (!wake || !hasNativeWhenIdle || streamEndCount > wake.streamEndBefore))

    const deadline = Date.now() + timeoutMs
    while (!disposed && agentHandle && !isCancelledSinceStart() && !hasErroredSinceStart()) {
      if (isAlreadySettledIdle()) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        lastWaitTimedOut = true
        break
      }
      if (hasNativeWhenIdle && typeof agentHandle.whenIdle === 'function') {
        let raceTimer: ReturnType<typeof setTimeout> | null = null
        let onCancelWake: (() => void) | null = null
        try {
          await Promise.race([
            agentHandle.whenIdle(),
            new Promise<void>((r) => {
              onCancelWake = () => {
                if (isCancelledSinceStart() || hasErroredSinceStart()) r()
              }
              lifecycleWaiters.add(onCancelWake)
              onCancelWake()
            }),
            new Promise<void>((r) => {
              raceTimer = scheduleTrackedTimer(r, remaining)
            }),
          ])
        } finally {
          cancelTrackedTimer(raceTimer)
          raceTimer = null
          if (onCancelWake) {
            lifecycleWaiters.delete(onCancelWake)
            onCancelWake = null
          }
        }
        if (disposed || !agentHandle || isCancelledSinceStart() || hasErroredSinceStart()) break
        if (!streamActive && agentHandle.status !== 'running' && observedStatus !== 'running') break
      }
      await new Promise<void>((resolve) => {
        let done = false
        let tm: ReturnType<typeof setTimeout> | null = null
        const finish = () => {
          if (done) return
          done = true
          cancelTrackedTimer(tm)
          tm = null
          lifecycleWaiters.delete(onEvent)
          resolve()
        }
        const onEvent = () => {
          if (isCancelledSinceStart() || hasErroredSinceStart() || (!streamActive && agentHandle?.status !== 'running' && observedStatus !== 'running')) finish()
        }
        tm = scheduleTrackedTimer(finish, Math.min(250, Math.max(10, deadline - Date.now())))
        lifecycleWaiters.add(onEvent)
        onEvent()
      })
    }
    if (lastWakeDispatch === wake) lastWakeDispatch = null
  }

  /* W-3.2 (G2): Real production RouterTriggerBatcher coalescing concurrent background triggers while in-flight! */
  const triggerBatcher = createRouterTriggerBatcher<{
    readonly input: NativeRouterMessageInput
    readonly source: Record<string, unknown>
  }>({
    maxQueue: 32,
    now,
    onDispatchBatch: async (batch) => {
      if (disposed || batch.length === 0) return { ok: false, decisions: 0 }
      let mergedInput: NativeRouterMessageInput
      if (batch.length === 1) {
        mergedInput = batch[0]!.input
      } else {
        const mergedLines = batch.map((item, idx) => {
          const text = typeof item.input === 'string' ? item.input : item.input.text
          return `${idx + 1}. ${text}`
        })
        const mergedParts: NativeContentBlock[] = []
        for (const item of batch) {
          if (typeof item.input !== 'string' && Array.isArray(item.input.contentParts)) {
            mergedParts.push(...item.input.contentParts)
          }
        }
        const combinedText = `[合并后台触发批次 · count=${batch.length}]\n${mergedLines.join('\n')}`
        mergedInput = mergedParts.length > 0 ? { text: combinedText, contentParts: mergedParts } : combinedText
      }
      const primarySource = {
        ...(batch[batch.length - 1]?.source ?? { kind: 'amadeus-workspace', form: 'notice' }),
        batchedCount: batch.length,
      }
      const dispatched = await dispatchWithSelfHeal('followup', mergedInput, primarySource)
      if (!dispatched.ok) {
        return { ok: false, decisions: 0 }
      }
      await waitForTurnIdle({ timeoutMs: 45_000, bootGraceMs: 200 })
      if (disposed || lastWaitTimedOut) {
        return { ok: false, decisions: 0 }
      }
      return { ok: true, decisions: batch.length }
    },
  })

  const buildBatcherStatus = (): NativeRouterBatcherStatus => {
    const m = triggerBatcher.getMetrics()
    return Object.freeze({
      inFlight: m.inFlight,
      pendingQueueSize: m.pendingQueueSize,
      batchesProcessed: m.batchesCompleted,
      batchesFailed: m.batchesFailed,
      totalTriggersProcessed: m.totalTriggersProcessed,
      avgBatchSize: m.batchesCompleted > 0 ? Number((m.totalTriggersProcessed / m.batchesCompleted).toFixed(2)) : null,
      lastBatchSize: m.lastBatchSize,
      lastBatchDurationMs: m.lastBatchWallMs,
      amortizedMsPerTrigger: m.amortizedDecisionMs,
    })
  }

  return {
    get sessionId() {
      return activeSessionId
    },
    agentPreset,
    isAvailable,
    ensureReady: () => ensureReady(),
    async healSessionIfUnhealthy(reason = 'external-fault-check'): Promise<NativeRouterReadyResult> {
      if (await isSessionArchivedNow(activeSessionId, agentHandle)) {
        const unarchived = await tryUnarchiveSession(activeSessionId)
        if (!unarchived) {
          return await ensureReady({ forceRotateReason: reason })
        }
      }
      const agentsService = resolveAgents()
      if (agentsService && agentHandle) {
        const health = await inspectCachedHandleHealth(agentsService)
        if (!health.healthy) {
          return await ensureReady({ forceRotateReason: `${reason}:${health.reason}` })
        }
      }
      return await ensureReady({ forceRotateReason: reason })
    },
    invalidateHandle,
    async reconnect(): Promise<NativeRouterReadyResult> {
      await invalidateHandle()
      return await ensureReady()
    },
    consumeLastError(): unknown | null {
      const err = lastTurnError
      lastTurnError = null
      return err
    },
    getLastError(): unknown | null {
      return lastTurnError
    },
    getLastInboundSourceKind(): string | null {
      return lastInboundSourceKind
    },

    getCurrentModel(): { readonly provider: string; readonly model: string } | null {
      const cur = agentHandle?.model?.current?.()
      if (cur && typeof cur.provider === 'string' && cur.provider.trim() && typeof cur.model === 'string' && cur.model.trim()) {
        return Object.freeze({ provider: cur.provider.trim(), model: cur.model.trim() })
      }
      return null
    },

    selectModel(selection: { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string }): boolean {
      const provider = typeof selection.provider === 'string' ? selection.provider.trim() : ''
      const model = typeof selection.model === 'string' ? selection.model.trim() : ''
      if (!provider || !model || !agentHandle?.model || typeof agentHandle.model.select !== 'function') return false
      try {
        agentHandle.model.select({
          provider,
          model,
          ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.trim()
            ? { reasoningEffort: selection.reasoningEffort.trim() }
            : {}),
        })
        return true
      } catch {
        return false
      }
    },

    async inject(input: NativeRouterMessageInput, source: Record<string, unknown> = { kind: 'amadeus-workspace', form: 'notice' }) {
      const ready = await ensureReady()
      if (!ready.ok || !agentHandle) {
        return Object.freeze({ ok: false, nativeRouterAvailable: ready.nativeRouterAvailable, error: ready.error })
      }
      const msg = nextMessage(input, source, 'amadeus-workspace')
      const srcKind =
        typeof (msg.source as { readonly kind?: unknown } | undefined)?.kind === 'string'
          ? String((msg.source as { readonly kind?: string }).kind).trim()
          : null
      if (srcKind) lastInboundSourceKind = srcKind
      agentHandle.inject(msg)
      injectCount += 1
      lastActivityAt = now()
      return Object.freeze({ ok: true, nativeRouterAvailable: true, messageId: msg.id })
    },

    async followup(input: NativeRouterMessageInput, source: Record<string, unknown> = { kind: 'user' }) {
      return await dispatchWithSelfHeal('followup', input, source)
    },

    async steer(input: NativeRouterMessageInput, source: Record<string, unknown> = { kind: 'user' }) {
      return await dispatchWithSelfHeal('steer', input, source)
    },

    async enqueueBackgroundTrigger(
      input: NativeRouterMessageInput,
      source: Record<string, unknown> = { kind: 'amadeus-workspace', form: 'notice' },
    ) {
      if (disposed) return Object.freeze({ ok: false, code: 'dispatch-error' as const })
      return await triggerBatcher.enqueue({ input, source })
    },

    cancel(cause: NativeAgentCancelCause = { kind: 'user' }, cancelOpts?: { readonly keepInbox?: boolean }) {
      if (!isAvailable()) {
        return Object.freeze({ ok: false, nativeRouterAvailable: false, cancelled: false })
      }
      if (!agentHandle) {
        return Object.freeze({ ok: true, nativeRouterAvailable: true, cancelled: false })
      }
      lastWakeDispatch = null
      agentHandle.cancel(cause, cancelOpts)
      cancelCount += 1
      lastActivityAt = now()
      notifyLifecycleWaiters()
      return Object.freeze({ ok: true, nativeRouterAvailable: true, cancelled: true })
    },

    whenIdle: waitForTurnIdle,

    wasLastWaitTimedOut(): boolean {
      return lastWaitTimedOut
    },

    getStatus(): NativeRouterStatus {
      const hostDiag =
        typeof options.getAssembleDiagnostics === 'function' ? options.getAssembleDiagnostics(activeSessionId) : null
      const strippedCount = localStrippedCuaPromptCount + (hostDiag?.strippedCuaPromptCount ?? 0)
      const sectionNames =
        hostDiag && Array.isArray(hostDiag.lastSystemSectionNames) && hostDiag.lastSystemSectionNames.length > 0
          ? [...hostDiag.lastSystemSectionNames]
          : [...localSystemSectionNames]
      const liveToolNames = activeToolNames.length > 0 ? [...activeToolNames] : [...registeredTools]
      if (disposed) {
        return Object.freeze({
          nativeRouterAvailable: false,
          ready: false,
          status: 'disposed',
          sessionId: activeSessionId,
          agentPreset,
          registeredTools: Object.freeze([]),
          injectCount,
          followupCount,
          steerCount,
          cancelCount,
          lastActivityAt,
          presetMountError,
          composedPresetId,
          lastRotationReason,
          activeToolCount: 0,
          activeToolNames: Object.freeze([]),
          pollutedToolsDetected: Object.freeze([]),
          toolRestrictApplied: false,
          toolRestrictError,
          strippedCuaPrompt: strippedCount > 0,
          strippedCuaPromptCount: strippedCount,
          systemSectionNames: Object.freeze(sectionNames),
          batcher: buildBatcherStatus(),
        })
      }
      const avail = isAvailable()
      const st = !avail
        ? 'unavailable'
        : !agentHandle
          ? 'uninitialized'
          : agentHandle.status === 'running'
            ? 'running'
            : 'idle'
      return Object.freeze({
        nativeRouterAvailable: avail,
        ready: agentHandle !== null,
        status: st,
        sessionId: activeSessionId,
        agentPreset,
        registeredTools: Object.freeze([...registeredTools]),
        injectCount,
        followupCount,
        steerCount,
        cancelCount,
        lastActivityAt,
        presetMountError,
        composedPresetId,
        lastRotationReason,
        activeToolCount: liveToolNames.length,
        activeToolNames: Object.freeze(liveToolNames),
        pollutedToolsDetected: Object.freeze([...pollutedToolsDetected]),
        toolRestrictApplied,
        toolRestrictError,
        strippedCuaPrompt: strippedCount > 0,
        strippedCuaPromptCount: strippedCount,
        systemSectionNames: Object.freeze(sectionNames),
        batcher: buildBatcherStatus(),
      })
    },

    getHandleMetrics(): NativeRouterHandleMetrics {
      return Object.freeze({
        activeTimers: activeTimers.size,
        activeWaiters: lifecycleWaiters.size,
        activeSetupDisposers: setupDisposers.length,
        disposed,
      })
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      for (const tm of [...activeTimers]) {
        clearTimeout(tm)
      }
      activeTimers.clear()
      notifyLifecycleWaiters()
      lifecycleWaiters.clear()
      const disposer = handleDispose
      handleDispose = null
      if (agentHandle) {
        try {
          agentHandle.cancel({ kind: 'disposed' })
        } catch {
          /* ignore */
        }
        agentHandle = null
      }
      if (disposer) {
        try {
          void Promise.resolve(disposer()).catch(() => {})
        } catch {
          /* ignore */
        }
      }
      for (const fn of setupDisposers.splice(0)) {
        try {
          fn()
        } catch {
          /* ignore */
        }
      }
      registeredTools.length = 0
      readyPromise = null
    },
  }
}
