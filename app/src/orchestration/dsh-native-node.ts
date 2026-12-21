/* M2-G1 Native DSH Agent Preset Registration ('amadeus-worker') & Native DshSessionNode (AmadeusNode).
 * Uses ONLY verified public Cordis service/event seams on DSH 0.2.2-rc.5:
 *   - ctx.agentPresets.register(PresetDefinition)
 *   - agent/assistant-stream (start/chunk/end frames)
 *   - tools/result & agent/turn-stopping
 *   - agent/pre-step waterfall (always invokes next(), R-5 step-boundary projection injection only)
 *   - ctx.sessionProjections.snapshot / stateOf
 *   - ctx.sessions / ctx.sessionController */
import type { Context } from '@deepseek-ai/cordis'
import type {
  AmadeusNode,
  AmadeusNodeControlCommand,
  AmadeusNodeControlResult,
  AmadeusNodeInspectQuery,
  AmadeusNodeInspectResult,
  SalienceIgnitionSignal,
} from './amadeus-node.ts'
import { createStandardPortDecl, makeNodeReceipt, redactInspectPayload } from './amadeus-node.ts'

export const AMADEUS_WORKER_PRESET_ID = 'amadeus-worker'
export const AMADEUS_ROUTER_PRESET_ID = 'amadeus-router'

export interface AmadeusWorkerPresetDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly order: number
  readonly plugins: readonly Readonly<Record<string, unknown>>[]
}

/** Lean DSH Agent Preset leveraging verified native DSH capabilities (compaction, tool-result pruner, jobs, fs).
 * Host-level dsh-compaction-image-offload & dsh-llm-retry are inherited automatically from dsh-base. */
export function buildAmadeusWorkerPresetDefinition(
  opts: { readonly platform?: NodeJS.Platform } = {},
): AmadeusWorkerPresetDefinition {
  const plat = opts.platform ?? process.platform
  const shellPlugin =
    plat === 'win32'
      ? Object.freeze({
          id: 'tool-pwsh',
          name: '@deepseek-ai/dsh-tool-pwsh',
          config: Object.freeze({
            enableRunInBackground: true,
            promoteOnTimeout: true,
          }),
        })
      : Object.freeze({
          id: 'tool-bash',
          name: '@deepseek-ai/dsh-tool-bash',
          config: Object.freeze({
            enableRunInBackground: true,
            promoteOnTimeout: true,
          }),
        })
  return Object.freeze({
    id: AMADEUS_WORKER_PRESET_ID,
    name: 'Amadeus Worker',
    description:
      'Lightweight Amadeus-managed DSH worker session leveraging native compaction, tool-result pruning, background jobs, image offload & retry.',
    order: 20,
    plugins: Object.freeze([
      Object.freeze({
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: Object.freeze({
          prefix:
            'You are a focused worker session coordinated by Amadeus. Execute tasks accurately, report concrete evidence, and respect workspace boundaries.',
          complete: true,
          includeRuntimeContext: true,
        }),
      }),
      Object.freeze({
        id: 'tool-fs',
        name: '@deepseek-ai/dsh-tool-fs',
        config: Object.freeze({
          read: true,
          readImage: true,
          write: true,
          edit: true,
        }),
      }),
      Object.freeze({
        id: 'tool-fs-search',
        name: '@deepseek-ai/dsh-tool-fs-search',
      }),
      /* G2 (V8): Enable verified DSH 0.3.0-rc.4 public Async ReAct seams on Worker sessions:
       * platform-matched shell (dsh-tool-pwsh on win32, dsh-tool-bash on POSIX, matching dsh-base/cordis.patch.yml)
       * + dsh-tool-jobs completionDelivery='wakeup'. */
      shellPlugin,
      Object.freeze({
        id: 'tool-jobs',
        name: '@deepseek-ai/dsh-tool-jobs',
        config: Object.freeze({
          completionDelivery: 'wakeup',
          inlineOutputBytes: 2048,
        }),
      }),
      Object.freeze({
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: Object.freeze({ compaction: true, toolResultPruner: true }),
        config: Object.freeze([
          Object.freeze({
            id: 'compaction-basic',
            name: '@deepseek-ai/dsh-compaction-basic',
          }),
          Object.freeze({
            id: 'command-compact',
            name: '@deepseek-ai/dsh-command-compact',
          }),
          Object.freeze({
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: Object.freeze({
              thresholdChars: 8192,
              headChars: 4096,
              tailChars: 1024,
            }),
          }),
        ]),
      }),
    ]),
  })
}

/** Way-A DSH Agent Preset fallback definition aligned with DSH 0.3.0-rc.1 standard.patch.yml (zero leakedServices).
 * In Desktop profiles, bundles/amadeus/cordis.patch.yml owns the primary @deepseek-ai/dsh-agent-preset declaration. */
export function buildAmadeusRouterPresetDefinition(): AmadeusWorkerPresetDefinition {
  return Object.freeze({
    id: AMADEUS_ROUTER_PRESET_ID,
    name: 'Amadeus Router',
    description:
      'Slim cache-friendly persistent Amadeus Router session reusing native DSH compaction, tool-result pruning, goal, session-query, skill loader, jobs/schedule, and 5s foreground guardrail.',
    order: 15,
    plugins: Object.freeze([
      Object.freeze({
        id: 'agent-instructions',
        name: '@deepseek-ai/dsh-agent-instructions',
      }),
      Object.freeze({
        id: 'time-context',
        name: '@deepseek-ai/dsh-time-context',
      }),
      Object.freeze({
        id: 'tool-jobs',
        name: '@deepseek-ai/dsh-tool-jobs',
        config: Object.freeze({
          completionDelivery: 'wakeup',
          inlineOutputBytes: 2048,
        }),
      }),
      Object.freeze({
        id: 'tool-schedule',
        name: '@deepseek-ai/dsh-tool-schedule',
      }),
      Object.freeze({
        id: 'tool-skill',
        name: '@deepseek-ai/dsh-tool-skill',
      }),
      Object.freeze({
        id: 'command-goal',
        name: '@deepseek-ai/dsh-command-goal',
      }),
      Object.freeze({
        id: 'tool-goal',
        name: '@deepseek-ai/dsh-tool-goal',
      }),
      Object.freeze({
        id: 'tool-session-query',
        name: '@deepseek-ai/dsh-tool-session-query',
      }),
      Object.freeze({
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: Object.freeze({ compaction: true, toolResultPruner: true }),
        config: Object.freeze([
          Object.freeze({
            id: 'compaction-basic',
            name: '@deepseek-ai/dsh-compaction-basic',
          }),
          Object.freeze({
            id: 'command-compact',
            name: '@deepseek-ai/dsh-command-compact',
          }),
          Object.freeze({
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: Object.freeze({
              thresholdChars: 8192,
              headChars: 4096,
              tailChars: 1024,
            }),
          }),
          Object.freeze({
            id: 'compaction-image-offload',
            name: '@deepseek-ai/dsh-compaction-image-offload',
          }),
        ]),
      }),
      Object.freeze({
        id: 'amadeus-router-guard',
        name: '@local/amadeus/core/router-guard',
        config: Object.freeze({ foregroundBudgetMs: 5000, strictNoShell: true }),
      }),
    ]),
  })
}

export interface AgentPresetRegistrationHandle {
  readonly presetId: string
  readonly registered: boolean
  readonly reason: string
  dispose(): Promise<void>
}

interface AgentPresetsRegistryLike {
  register?(def: AmadeusWorkerPresetDefinition): Promise<() => Promise<void> | void> | (() => Promise<void> | void)
  list?(): readonly { readonly id: string }[]
}

function registerAmadeusPresetByDefinition(
  ctx: Context,
  def: AmadeusWorkerPresetDefinition,
): {
  readonly ready: Promise<AgentPresetRegistrationHandle>
  getStatus(): { readonly presetId: string; readonly registered: boolean; readonly reason: string }
  dispose(): Promise<void>
} {
  let registered = false
  let reason = 'pending'
  let disposed = false
  let unregisterFn: (() => Promise<void> | void) | null = null

  const getRegistry = (): AgentPresetsRegistryLike | null => {
    try {
      const untyped = ctx as unknown as { get?(name: string): unknown; agentPresets?: AgentPresetsRegistryLike }
      const svc = typeof untyped.get === 'function' ? untyped.get('agentPresets') : untyped.agentPresets
      return svc && typeof svc === 'object' ? (svc as AgentPresetsRegistryLike) : null
    } catch {
      return null
    }
  }

  const ready = (async (): Promise<AgentPresetRegistrationHandle> => {
    const reg = getRegistry()
    if (!reg || typeof reg.register !== 'function') {
      registered = false
      reason = 'host-agentPresets-unavailable'
      return {
        presetId: def.id,
        registered,
        reason,
        dispose: async () => {},
      }
    }
    try {
      const existing = typeof reg.list === 'function' ? reg.list() : []
      if (Array.isArray(existing) && existing.some((p) => p?.id === def.id)) {
        registered = true
        reason = 'already-registered'
      } else {
        const disposer = await reg.register(def)
        if (disposed) {
          if (typeof disposer === 'function') await disposer()
        } else {
          unregisterFn = typeof disposer === 'function' ? disposer : null
          registered = true
          reason = 'registered'
        }
      }
    } catch (err) {
      registered = false
      reason = err instanceof Error ? err.message : String(err)
    }
    return {
      presetId: def.id,
      registered,
      reason,
      dispose: async () => {
        if (disposed) return
        disposed = true
        const fn = unregisterFn
        unregisterFn = null
        registered = false
        if (fn) {
          try {
            await fn()
          } catch {
            /* ignore */
          }
        }
      },
    }
  })()

  return {
    ready,
    getStatus: () => Object.freeze({ presetId: def.id, registered, reason }),
    dispose: async () => {
      if (disposed) return
      disposed = true
      await ready.catch(() => {})
      const fn = unregisterFn
      unregisterFn = null
      registered = false
      if (fn) {
        try {
          await fn()
        } catch {
          /* ignore */
        }
      }
    },
  }
}

export function registerAmadeusRouterPreset(ctx: Context): {
  readonly ready: Promise<AgentPresetRegistrationHandle>
  getStatus(): { readonly presetId: string; readonly registered: boolean; readonly reason: string }
  dispose(): Promise<void>
} {
  return registerAmadeusPresetByDefinition(ctx, buildAmadeusRouterPresetDefinition())
}

export function registerAmadeusWorkerPreset(ctx: Context): {
  readonly ready: Promise<AgentPresetRegistrationHandle>
  getStatus(): { readonly presetId: string; readonly registered: boolean; readonly reason: string }
  dispose(): Promise<void>
} {
  return registerAmadeusPresetByDefinition(ctx, buildAmadeusWorkerPresetDefinition())
}

export interface CreateDshSessionNodeOptions {
  readonly ctx: Context
  readonly sessionId: string
  readonly title?: string
  readonly nodeId?: string
  readonly cancelSession?: (sessionId: string, reason: string) => unknown | Promise<unknown>
  readonly waitForDrain?: (sessionId: string) => Promise<void> | void
  readonly targetKeywords?: readonly string[]
}

interface StreamChunkFrameLike {
  readonly type?: string
  readonly attemptId?: string
  readonly revision?: number
  readonly index?: number
  readonly time?: number
  readonly chunk?: { readonly type?: string; readonly text?: string; readonly delta?: string }
  readonly outcome?: { readonly kind?: string; readonly eventType?: string; readonly seq?: number }
}

interface RecentToolRecord {
  readonly toolName: string
  readonly isError: boolean
  readonly summary: string
  readonly observedAt: number
}

const MAX_STREAM_BUFFER_CHARS = 8192
const MAX_RECENT_TOOLS = 16

export function createDshSessionNode(opts: CreateDshSessionNodeOptions): {
  readonly node: AmadeusNode
  dispose(): void
} {
  const sessionId = opts.sessionId.trim()
  const nodeId = opts.nodeId?.trim() || `dsh-session:${sessionId}`
  let disposed = false
  let paused = false
  let liveStreamText = ''
  let lastStreamRevision = 0
  let lastAttemptId: string | null = null
  let lastObservedAt = Date.now()
  let lastIgnitionAt = 0
  let lastTurnStopReason: string | null = null
  let pendingPreStepHint: string | null = null
  let targetKeywords: string[] = Array.isArray(opts.targetKeywords)
    ? opts.targetKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
    : []
  const recentTools: RecentToolRecord[] = []
  const salienceListeners = new Set<(sig: SalienceIgnitionSignal) => void>()
  const cleanups: Array<() => void> = []

  const matchesSession = (payload: Record<string, unknown> | undefined): boolean => {
    if (!payload || typeof payload !== 'object') return false
    const agent = payload['agent'] as { readonly id?: string; readonly session?: { readonly id?: string } } | undefined
    const sid =
      (typeof agent?.session?.id === 'string' && agent.session.id) ||
      (typeof agent?.id === 'string' && agent.id) ||
      (typeof payload['sessionId'] === 'string' && payload['sessionId']) ||
      ''
    return sid === sessionId
  }

  const fireSalience = (
    mode: 'prompted-target' | 'unprompted-anomaly',
    score: number,
    summary: string,
    inspectCursor?: string | number,
  ): void => {
    if (disposed || paused || salienceListeners.size === 0) return
    const now = Date.now()
    const deltaT = lastIgnitionAt > 0 ? Math.max(0, now - lastIgnitionAt) : 0
    lastIgnitionAt = now
    const sig: SalienceIgnitionSignal = Object.freeze({
      nodeId,
      absTime: now,
      deltaT,
      duration: 0,
      mode,
      score,
      summary: summary.slice(0, 320),
      ...(inspectCursor !== undefined ? { inspectCursor } : {}),
    })
    for (const cb of salienceListeners) {
      try {
        cb(sig)
      } catch {
        /* isolate subscriber */
      }
    }
  }

  const getHostService = <T>(name: string): T | null => {
    try {
      const untyped = opts.ctx as unknown as { get?(n: string): unknown; [k: string]: unknown }
      const svc = typeof untyped.get === 'function' ? untyped.get(name) : untyped[name]
      return svc && typeof svc === 'object' ? (svc as T) : null
    } catch {
      return null
    }
  }

  /* Subscribe to native DSH Cordis events (zero polling). */
  const untypedCtx = opts.ctx as unknown as {
    on?(event: string, cb: (...args: unknown[]) => unknown): () => void
  }
  if (typeof untypedCtx.on === 'function') {
    try {
      const offStream = untypedCtx.on('agent/assistant-stream', (rawPayload: unknown) => {
        if (disposed) return
        const payload = rawPayload as Record<string, unknown> | undefined
        if (!matchesSession(payload)) return
        const frame = payload?.['frame'] as StreamChunkFrameLike | undefined
        if (!frame || typeof frame !== 'object') return
        const now = typeof frame.time === 'number' && Number.isFinite(frame.time) ? frame.time : Date.now()
        lastObservedAt = now
        if (typeof frame.revision === 'number') lastStreamRevision = Math.max(lastStreamRevision, frame.revision)
        if (typeof frame.attemptId === 'string') lastAttemptId = frame.attemptId
        if (frame.type === 'start') {
          liveStreamText = ''
        } else if (frame.type === 'chunk') {
          const piece =
            (typeof frame.chunk?.text === 'string' && frame.chunk.text) ||
            (typeof frame.chunk?.delta === 'string' && frame.chunk.delta) ||
            ''
          if (piece) {
            liveStreamText = (liveStreamText + piece).slice(-MAX_STREAM_BUFFER_CHARS)
            if (targetKeywords.length > 0) {
              const lower = piece.toLowerCase()
              const hit = targetKeywords.find((k) => lower.includes(k))
              if (hit) {
                fireSalience('prompted-target', 0.85, `会话 ${sessionId} 流式输出命中目标词「${hit}」`, lastStreamRevision)
              }
            }
          }
        } else if (frame.type === 'end') {
          if (frame.outcome?.kind === 'abandoned') {
            fireSalience('unprompted-anomaly', 0.72, `会话 ${sessionId} 输出尝试中断（abandoned）`, lastStreamRevision)
          }
        }
      })
      if (typeof offStream === 'function') cleanups.push(offStream)
    } catch {
      /* ignore */
    }

    try {
      const offTool = untypedCtx.on('tools/result', (rawPayload: unknown) => {
        if (disposed) return
        const payload = rawPayload as Record<string, unknown> | undefined
        if (!matchesSession(payload)) return
        const now = Date.now()
        lastObservedAt = now
        const toolName = String(payload?.['toolName'] ?? payload?.['name'] ?? 'tool')
        const isError = Boolean(payload?.['isError'] || payload?.['error'])
        const summary = String(payload?.['summary'] ?? payload?.['error'] ?? (isError ? 'tool failed' : 'ok')).slice(0, 240)
        recentTools.push({ toolName, isError, summary, observedAt: now })
        while (recentTools.length > MAX_RECENT_TOOLS) recentTools.shift()
        if (isError) {
          fireSalience('unprompted-anomaly', 0.9, `会话 ${sessionId} 工具 ${toolName} 报错：${summary}`, recentTools.length)
        }
      })
      if (typeof offTool === 'function') cleanups.push(offTool)
    } catch {
      /* ignore */
    }

    try {
      const offStop = untypedCtx.on('agent/turn-stopping', (rawPayload: unknown) => {
        if (disposed) return
        const payload = rawPayload as Record<string, unknown> | undefined
        if (!matchesSession(payload)) return
        lastObservedAt = Date.now()
        lastTurnStopReason = String(payload?.['reason'] ?? 'completed')
      })
      if (typeof offStop === 'function') cleanups.push(offStop)
    } catch {
      /* ignore */
    }

    /* R-5 legal step-boundary hook: ALWAYS calls next(); injects bounded K7 hint strictly before next step starts. */
    try {
      const offPreStep = untypedCtx.on('agent/pre-step', async (rawPayload: unknown, rawNext: unknown) => {
        const next =
          typeof rawNext === 'function'
            ? (rawNext as () => Promise<Record<string, unknown>>)
            : async () => ({ kind: 'enter', messages: (rawPayload as Record<string, unknown> | undefined)?.['messages'] ?? [] })
        const payload = rawPayload as Record<string, unknown> | undefined
        if (disposed || !matchesSession(payload) || !pendingPreStepHint) {
          return await next()
        }
        const hintToInject = pendingPreStepHint
        pendingPreStepHint = null
        const downstream = await next()
        if (!downstream || downstream['kind'] !== 'enter') {
          return downstream
        }
        const prevMessages = Array.isArray(downstream['messages'])
          ? [...(downstream['messages'] as unknown[])]
          : Array.isArray(payload?.['messages'])
            ? [...(payload['messages'] as unknown[])]
            : []
        prevMessages.push({
          role: 'user',
          content: [{ type: 'text', text: `[Amadeus Step Projection] ${hintToInject}` }],
        })
        return {
          ...downstream,
          messages: prevMessages,
        }
      })
      if (typeof offPreStep === 'function') cleanups.push(offPreStep)
    } catch {
      /* ignore */
    }
  }

  const readSessionSnapshot = (query: AmadeusNodeInspectQuery): AmadeusNodeInspectResult => {
    const now = Date.now()
    const sessionsSvc = getHostService<{
      get?(id: string): {
        readonly id: string
        readonly header?: Record<string, unknown>
        deriveMessages?(): readonly {
          readonly role?: string
          readonly content?: readonly { readonly type?: string; readonly text?: string }[]
        }[]
      } | undefined
    }>('sessions')
    const sessionObj = sessionsSvc?.get?.(sessionId)

    const rawMessages = typeof sessionObj?.deriveMessages === 'function' ? sessionObj.deriveMessages() : []
    const flattened = rawMessages.map((m, idx) => {
      const text = Array.isArray(m.content)
        ? m.content
            .filter((b) => typeof b?.text === 'string')
            .map((b) => b.text)
            .join('\n')
        : ''
      return { index: idx, role: String(m.role ?? 'unknown'), text: text.slice(0, 1200) }
    })

    const maxItems = Math.max(1, Math.min(32, Number(query.maxItems) || 8))
    const startIdx =
      typeof query.cursor === 'number' && Number.isFinite(query.cursor) && query.cursor >= 0
        ? Math.floor(query.cursor)
        : Math.max(0, flattened.length - maxItems)
    const pagedMessages = flattened.slice(startIdx, startIdx + maxItems)
    const nextCursor = startIdx + pagedMessages.length < flattened.length ? startIdx + pagedMessages.length : null

    let projections: unknown = null
    const projSvc = getHostService<{
      snapshot?(session: unknown, keys: readonly string[]): unknown
    }>('sessionProjections')
    if (sessionObj && projSvc && typeof projSvc.snapshot === 'function') {
      try {
        projections = projSvc.snapshot(sessionObj, ['permissions', 'timeline', 'inbox', 'modelSelection'])
      } catch {
        projections = null
      }
    }

    const hasLiveEvidence = liveStreamText.length > 0 || recentTools.length > 0 || lastStreamRevision > 0
    return {
      ok: true,
      nodeId,
      observedAt: Math.max(lastObservedAt, now),
      evidenceDepth: hasLiveEvidence ? 'live-observation' : sessionObj ? 'content-verified' : 'pointer-only',
      cursor: nextCursor ?? lastStreamRevision,
      hasMore: nextCursor !== null,
      slice: {
        sessionId,
        title: opts.title ?? sessionId,
        paused,
        preset: typeof sessionObj?.header?.['agentPreset'] === 'string' ? sessionObj.header['agentPreset'] : null,
        liveStreamText,
        lastStreamRevision,
        lastAttemptId,
        lastTurnStopReason,
        totalMessages: flattened.length,
        startCursor: startIdx,
        messages: pagedMessages,
        recentTools: recentTools.slice(-6),
        projections,
      },
    }
  }

  const node: AmadeusNode = {
    nodeId,
    category: 'processing',
    label: opts.title ? `DSH Session (${opts.title})` : `DSH Session (${sessionId})`,
    ports: Object.freeze({
      channels: Object.freeze(['session-control', 'viewport-window', 'event-salience'] as const),
      inputs: Object.freeze([createStandardPortDecl('session-control', 'in') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'in' }>]),
      outputs: Object.freeze([
        createStandardPortDecl('viewport-window', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
        createStandardPortDecl('event-salience', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
      ]),
    }),
    inspect: (query) => readSessionSnapshot(query),
    salienceGate: {
      subscribe(cb) {
        if (disposed) return () => {}
        salienceListeners.add(cb)
        return () => {
          salienceListeners.delete(cb)
        }
      },
    },
    control: async (cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> => {
      const now = Date.now()
      const reqId = cmd.requestMessageId
      if (disposed) {
        return {
          ok: false,
          receipts: [makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', 'session node disposed')],
          error: 'disposed',
        }
      }
      if (cmd.action === 'pause') {
        paused = true
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'resume' || cmd.action === 'start') {
        paused = false
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'modulatePolicy') {
        const policy = cmd.policy ?? {}
        if (typeof policy['preStepHint'] === 'string') {
          const clean = String(redactInspectPayload(policy['preStepHint']).value).trim().slice(0, 2000)
          pendingPreStepHint = clean || null
        }
        if (Array.isArray(policy['targetKeywords'])) {
          targetKeywords = policy['targetKeywords']
            .map((k) => String(k ?? '').trim().toLowerCase())
            .filter(Boolean)
            .slice(0, 16)
        }
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'cancelAndDrain') {
        const cancelReason = cmd.reason ?? 'dsh-session-node-cancel'
        const ctrlSvc = getHostService<{
          cancel?(req: { sessionId: string }): unknown | Promise<unknown>
        }>('sessionController')
        const hasCustomCancel = typeof opts.cancelSession === 'function'
        const hasHostCancel = Boolean(ctrlSvc && typeof ctrlSvc.cancel === 'function')
        if (!hasCustomCancel && !hasHostCancel) {
          return {
            ok: false,
            receipts: [
              makeNodeReceipt('unsupported', reqId, nodeId, now, undefined, 'host-cancel-unsupported'),
            ],
            error: 'unsupported:cancelAndDrain',
          }
        }
        let rawResult: unknown
        try {
          rawResult = hasCustomCancel
            ? await opts.cancelSession!(sessionId, cancelReason)
            : await ctrlSvc!.cancel!({ sessionId })
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            receipts: [
              makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', `cancel-failed:${errMsg.slice(0, 180)}`),
            ],
            error: errMsg,
          }
        }
        const rec = rawResult && typeof rawResult === 'object' ? (rawResult as Record<string, unknown>) : null
        const explicitlyRejected =
          rawResult === false ||
          (rec !== null && (rec['ok'] === false || rec['accepted'] === false))
        if (explicitlyRejected) {
          const rejectReason =
            (rec && typeof rec['error'] === 'string' && rec['error']) ||
            (rec && typeof rec['reason'] === 'string' && rec['reason']) ||
            'cancel-rejected-by-host'
          return {
            ok: false,
            receipts: [
              makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', rejectReason.slice(0, 180)),
            ],
            error: rejectReason,
          }
        }
        /* Wait for any host/node drain promise to genuinely settle before declaring quiescent (R-1). */
        try {
          if (rec && rec['drainPromise'] && typeof (rec['drainPromise'] as Promise<unknown>).then === 'function') {
            await (rec['drainPromise'] as Promise<unknown>)
          }
          if (typeof opts.waitForDrain === 'function') {
            await opts.waitForDrain(sessionId)
          }
        } catch (drainErr) {
          const errMsg = drainErr instanceof Error ? drainErr.message : String(drainErr)
          return {
            ok: false,
            receipts: [
              makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
              makeNodeReceipt('control-applied', reqId, nodeId, Date.now(), undefined, 'cancel-applied-drain-failed'),
            ],
            error: `drain-failed:${errMsg}`,
          }
        }
        paused = true
        pendingPreStepHint = null
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      return {
        ok: false,
        receipts: [makeNodeReceipt('unsupported', reqId, nodeId, now, undefined, `unsupported action ${cmd.action}`)],
        error: `unsupported:${cmd.action}`,
      }
    },
  }

  return {
    node,
    dispose: () => {
      if (disposed) return
      disposed = true
      pendingPreStepHint = null
      salienceListeners.clear()
      for (const fn of cleanups.splice(0)) {
        try {
          fn()
        } catch {
          /* ignore */
        }
      }
    },
  }
}
