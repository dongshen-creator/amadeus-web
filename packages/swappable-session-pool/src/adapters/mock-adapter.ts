/* Deterministic fault-injection SessionBackendAdapter for testing and offline simulation. */
import type {
  AdapterErrorCode,
  AdapterInspectResult,
  AdapterSendInput,
  AdapterSendResult,
  AdapterSpawnInput,
  AdapterSteerInput,
  AdapterSteerResult,
  SessionBackendAdapter,
  SessionId,
  SessionSlotHandle,
} from '../types.ts'

export interface MockSessionAdapterOptions {
  readonly defaultDelayMs?: number
  readonly tokensPerTurn?: number
  readonly supportsSteer?: boolean
  readonly failOnceOnProvider?: Readonly<Record<string, AdapterErrorCode>>
  readonly hangFirstSessionMs?: number
  readonly emitUnknownSideEffectOnTask?: Readonly<Record<string, readonly string[]>>
  readonly onSpawn?: (input: AdapterSpawnInput) => void
}

export interface MockSendEvent {
  readonly taskId: string
  readonly partitionKey?: string
  readonly sessionId: SessionId
  readonly provider: string
}

export interface MockSessionAdapter extends SessionBackendAdapter {
  onSendStart(cb: (ev: MockSendEvent) => void): () => void
  onSendEnd(cb: (ev: MockSendEvent) => void): () => void
  getDrainedSessionIds(): readonly SessionId[]
  getClosedSessionIds(): readonly SessionId[]
}

export function createMockSessionAdapter(options: MockSessionAdapterOptions = {}): MockSessionAdapter {
  const defaultDelayMs = Math.max(0, Math.floor(options.defaultDelayMs ?? 1))
  const tokensPerTurn = Math.max(1, Math.floor(options.tokensPerTurn ?? 500))
  const supportsSteer = options.supportsSteer !== false
  const failOnceRemaining = new Map<string, AdapterErrorCode>(
    Object.entries(options.failOnceOnProvider ?? {}),
  )
  const hangFirstMs = Math.max(0, Math.floor(options.hangFirstSessionMs ?? 0))
  const unknownByTask = options.emitUnknownSideEffectOnTask ?? {}

  let seq = 0
  let firstSessionId: SessionId | null = null
  const tokenMap = new Map<SessionId, number>()
  const lastActMap = new Map<SessionId, number>()
  const aliveSet = new Set<SessionId>()
  const drainedIds: SessionId[] = []
  const closedIds: SessionId[] = []
  const startListeners = new Set<(ev: MockSendEvent) => void>()
  const endListeners = new Set<(ev: MockSendEvent) => void>()

  const sleep = (ms: number, signal?: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      if (ms <= 0) {
        resolve(!signal?.aborted)
        return
      }
      if (signal?.aborted) {
        resolve(false)
        return
      }
      let tm: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        tm = null
        signal?.removeEventListener('abort', onAbort)
        resolve(true)
      }, ms)
      if (typeof (tm as unknown as { unref?: () => void }).unref === 'function') {
        ;(tm as unknown as { unref: () => void }).unref()
      }
      const onAbort = () => {
        if (tm !== null) {
          clearTimeout(tm)
          tm = null
        }
        resolve(false)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })

  const adapter: MockSessionAdapter = {
    async spawn(input: AdapterSpawnInput): Promise<SessionSlotHandle> {
      seq += 1
      const sessionId = `mock-sess-${seq}`
      if (firstSessionId === null) firstSessionId = sessionId
      tokenMap.set(sessionId, 0)
      lastActMap.set(sessionId, Date.now())
      aliveSet.add(sessionId)
      if (typeof options.onSpawn === 'function') options.onSpawn(input)
      return Object.freeze({
        sessionId,
        bindingKey: input.bindingKey,
        generation: input.generation,
        leaseId: input.leaseId,
        provider: input.provider,
        model: input.model,
        tier: input.tier,
        spawnedAt: Date.now(),
      })
    },

    async send(handle: SessionSlotHandle, input: AdapterSendInput): Promise<AdapterSendResult> {
      const ev: MockSendEvent = {
        taskId: input.taskId,
        partitionKey: input.partitionKey,
        sessionId: handle.sessionId,
        provider: handle.provider,
      }
      for (const fn of startListeners) fn(ev)
      try {
        const delay = hangFirstMs > 0 && handle.sessionId === firstSessionId ? hangFirstMs : defaultDelayMs
        const completed = await sleep(delay, input.signal)
        if (!completed) {
          return { ok: false, errorCode: 'cancelled', error: 'aborted' }
        }
        const failCode = failOnceRemaining.get(handle.provider)
        if (failCode) {
          failOnceRemaining.delete(handle.provider)
          const failUnknownKeys = unknownByTask[input.taskId]
          return {
            ok: false,
            errorCode: failCode,
            error: `injected ${failCode} on ${handle.provider}`,
            ...(failUnknownKeys && failUnknownKeys.length > 0 ? { unknownSideEffectKeys: [...failUnknownKeys] } : {}),
          }
        }
        const nextTokens = (tokenMap.get(handle.sessionId) ?? 0) + tokensPerTurn
        tokenMap.set(handle.sessionId, nextTokens)
        lastActMap.set(handle.sessionId, Date.now())
        const unknownKeys = unknownByTask[input.taskId]
        return {
          ok: true,
          output: `[${handle.provider}/${handle.model}@g${handle.generation}] ${input.prompt}`,
          tokenUsage: nextTokens,
          ...(unknownKeys && unknownKeys.length > 0 ? { unknownSideEffectKeys: [...unknownKeys] } : {}),
        }
      } finally {
        for (const fn of endListeners) fn(ev)
      }
    },

    async steer(_handle: SessionSlotHandle, _input: AdapterSteerInput): Promise<AdapterSteerResult> {
      if (!supportsSteer) return { ok: false, supported: false, detail: 'steer-disabled' }
      return { ok: true, supported: true, detail: 'steered' }
    },

    async inspect(handle: SessionSlotHandle): Promise<AdapterInspectResult> {
      return {
        alive: aliveSet.has(handle.sessionId),
        healthy: aliveSet.has(handle.sessionId),
        contextTokens: tokenMap.get(handle.sessionId) ?? 0,
        lastActivityAt: lastActMap.get(handle.sessionId) ?? handle.spawnedAt,
      }
    },

    async cancelAndDrain(handle: SessionSlotHandle): Promise<{ readonly quiescent: boolean; readonly detail?: string }> {
      drainedIds.push(handle.sessionId)
      return { quiescent: true, detail: 'mock-drained' }
    },

    async close(handle: SessionSlotHandle): Promise<void> {
      aliveSet.delete(handle.sessionId)
      closedIds.push(handle.sessionId)
    },

    onSendStart(cb) {
      startListeners.add(cb)
      return () => startListeners.delete(cb)
    },

    onSendEnd(cb) {
      endListeners.add(cb)
      return () => endListeners.delete(cb)
    },

    getDrainedSessionIds() {
      return Object.freeze([...drainedIds])
    },

    getClosedSessionIds() {
      return Object.freeze([...closedIds])
    },
  }

  return adapter
}
