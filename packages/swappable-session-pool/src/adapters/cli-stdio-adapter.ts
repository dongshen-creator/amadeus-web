/* Zero-dependency generic JSON-Lines CLI SessionBackendAdapter (usable standalone without any host framework).
 * Protocol over stdin/stdout (one JSON object per line):
 *   -> { "type": "send", "id": "...", "prompt": "...", "handoff"?: ... }
 *   <- { "type": "result", "id": "...", "ok": true, "output": "...", "tokenUsage"?: 1200 }
 *   -> { "type": "inspect", "id": "..." }
 *   <- { "type": "inspect", "id": "...", "contextTokens": 1200, "alive": true, "healthy": true }
 *   -> { "type": "cancel", "id": "..." }
 *   <- { "type": "cancelled", "id": "...", "ok": true }
 */
import { spawn as spawnChild, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface as ReadlineInterface } from 'node:readline'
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

const VALID_ERROR_CODES = new Set<AdapterErrorCode>(['rate-limit-429', 'stalled', 'context-bloat', 'cancelled', 'session-error'])

function toStringArray(v: unknown): readonly string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
  return out.length > 0 ? out : undefined
}

export interface CliStdioAdapterOptions {
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly turnTimeoutMs?: number
}

export interface CliStdioAdapter extends SessionBackendAdapter {
  getLiveProcessCount(): number
}

interface PendingRpc {
  readonly resolve: (msg: Record<string, unknown>) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface LiveProcessSlot {
  readonly child: ChildProcessWithoutNullStreams
  readonly rl: ReadlineInterface
  readonly pending: Map<string, PendingRpc>
  contextTokens: number
  lastActivityAt: number
  exited: boolean
  readonly exitPromise: Promise<void>
}

export function createCliStdioAdapter(options: CliStdioAdapterOptions): CliStdioAdapter {
  const command = String(options.command ?? '').trim()
  if (!command) throw new RangeError('CliStdioAdapter requires non-empty command')
  const baseArgs = Array.isArray(options.args) ? [...options.args] : []
  const turnTimeoutMs = Math.max(50, Math.floor(options.turnTimeoutMs ?? 30_000))

  let seq = 0
  let rpcSeq = 0
  const processes = new Map<SessionId, LiveProcessSlot>()

  const sendRpc = (
    slot: LiveProcessSlot,
    payload: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    if (slot.exited) return Promise.reject(new Error('cli-process-exited'))
    const id = `rpc-${++rpcSeq}`
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        slot.pending.delete(id)
        if (onAbort && signal) signal.removeEventListener('abort', onAbort)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('cli-rpc-timeout'))
      }, timeoutMs)
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        ;(timer as unknown as { unref: () => void }).unref()
      }
      let onAbort: (() => void) | null = null
      if (signal) {
        onAbort = () => {
          clearTimeout(timer)
          cleanup()
          reject(new Error('cancelled'))
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      slot.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer)
          cleanup()
          resolve(msg)
        },
        reject: (err) => {
          clearTimeout(timer)
          cleanup()
          reject(err)
        },
        timer,
      })
      try {
        slot.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, 'utf8')
      } catch (err) {
        clearTimeout(timer)
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  return {
    async spawn(input: AdapterSpawnInput): Promise<SessionSlotHandle> {
      seq += 1
      const sessionId = `cli-sess-${seq}`
      const child = spawnChild(command, baseArgs, {
        cwd: options.cwd,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      child.stderr.resume()
      child.stdin.on('error', () => {
        /* swallow EPIPE when worker exits mid-write */
      })
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      const pending = new Map<string, PendingRpc>()
      let resolveExit!: () => void
      const exitPromise = new Promise<void>((r) => {
        resolveExit = r
      })
      const slot: LiveProcessSlot = {
        child,
        rl,
        pending,
        contextTokens: 0,
        lastActivityAt: Date.now(),
        exited: false,
        exitPromise,
      }
      processes.set(sessionId, slot)

      rl.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed) return
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>
          const id = typeof parsed['id'] === 'string' ? parsed['id'] : ''
          const waiter = id ? slot.pending.get(id) : undefined
          if (waiter) waiter.resolve(parsed)
        } catch {
          /* ignore non-JSON diagnostic lines */
        }
      })

      const handleExit = () => {
        if (slot.exited) return
        slot.exited = true
        processes.delete(sessionId)
        rl.close()
        for (const p of [...slot.pending.values()]) {
          clearTimeout(p.timer)
          p.reject(new Error('cli-process-exited'))
        }
        slot.pending.clear()
        resolveExit()
      }
      child.once('exit', handleExit)
      child.once('error', handleExit)

      if (input.handoff) {
        try {
          child.stdin.write(`${JSON.stringify({ type: 'handoff', handoff: input.handoff })}\n`, 'utf8')
        } catch {
          /* non-fatal if worker ignores handoff line */
        }
      }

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
      const slot = processes.get(handle.sessionId)
      if (!slot || slot.exited) {
        return { ok: false, errorCode: 'session-error', error: 'cli-process-not-running' }
      }
      try {
        const resp = await sendRpc(
          slot,
          { type: 'send', taskId: input.taskId, partitionKey: input.partitionKey, prompt: input.prompt },
          turnTimeoutMs,
          input.signal,
        )
        slot.lastActivityAt = Date.now()
        if (typeof resp['tokenUsage'] === 'number' && Number.isFinite(resp['tokenUsage'])) {
          slot.contextTokens = resp['tokenUsage']
        }
        const rawErrCode = typeof resp['errorCode'] === 'string' ? (resp['errorCode'] as AdapterErrorCode) : undefined
        const errorCode = rawErrCode && VALID_ERROR_CODES.has(rawErrCode) ? rawErrCode : undefined
        const verifiedFacts = toStringArray(resp['verifiedFacts'])
        const artifactRefs = toStringArray(resp['artifactRefs'])
        const committedSideEffectKeys = toStringArray(resp['committedSideEffectKeys'])
        const unknownSideEffectKeys = toStringArray(resp['unknownSideEffectKeys'])
        const blockers = toStringArray(resp['blockers'])
        const cursor = typeof resp['cursor'] === 'string' && resp['cursor'].trim() ? resp['cursor'].trim() : undefined
        return {
          ok: resp['ok'] !== false,
          output: typeof resp['output'] === 'string' ? resp['output'] : '',
          tokenUsage: slot.contextTokens,
          ...(errorCode ? { errorCode } : {}),
          ...(typeof resp['error'] === 'string' ? { error: resp['error'] } : {}),
          ...(verifiedFacts ? { verifiedFacts } : {}),
          ...(artifactRefs ? { artifactRefs } : {}),
          ...(cursor ? { cursor } : {}),
          ...(committedSideEffectKeys ? { committedSideEffectKeys } : {}),
          ...(unknownSideEffectKeys ? { unknownSideEffectKeys } : {}),
          ...(blockers ? { blockers } : {}),
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          errorCode: msg === 'cli-rpc-timeout' ? 'stalled' : msg === 'cancelled' ? 'cancelled' : 'session-error',
          error: msg,
        }
      }
    },

    async steer(handle: SessionSlotHandle, input: AdapterSteerInput): Promise<AdapterSteerResult> {
      const slot = processes.get(handle.sessionId)
      if (!slot || slot.exited) return { ok: false, supported: false, detail: 'process-not-running' }
      try {
        slot.child.stdin.write(`${JSON.stringify({ type: 'steer', guidance: input.guidance })}\n`, 'utf8')
        return { ok: true, supported: true, detail: 'steered' }
      } catch (err) {
        return { ok: false, supported: true, detail: err instanceof Error ? err.message : String(err) }
      }
    },

    async inspect(handle: SessionSlotHandle): Promise<AdapterInspectResult> {
      const slot = processes.get(handle.sessionId)
      if (!slot || slot.exited) {
        return { alive: false, healthy: false, contextTokens: 0, lastActivityAt: handle.spawnedAt }
      }
      try {
        const resp = await sendRpc(slot, { type: 'inspect' }, 1_000)
        if (typeof resp['contextTokens'] === 'number') slot.contextTokens = resp['contextTokens']
        return {
          alive: resp['alive'] !== false,
          healthy: resp['healthy'] !== false,
          contextTokens: slot.contextTokens,
          lastActivityAt: slot.lastActivityAt,
        }
      } catch {
        return { alive: !slot.exited, healthy: !slot.exited, contextTokens: slot.contextTokens, lastActivityAt: slot.lastActivityAt }
      }
    },

    async cancelAndDrain(handle: SessionSlotHandle): Promise<{ readonly quiescent: boolean; readonly detail?: string }> {
      const slot = processes.get(handle.sessionId)
      if (!slot || slot.exited) return { quiescent: true, detail: 'already-exited' }
      try {
        const resp = await sendRpc(slot, { type: 'cancel' }, 800)
        if (resp['ok'] !== false) {
          return { quiescent: true, detail: 'cli-cancel-drained' }
        }
        return { quiescent: slot.exited, detail: slot.exited ? 'exited-during-cancel' : 'cancel-rpc-rejected' }
      } catch {
        return { quiescent: slot.exited, detail: slot.exited ? 'exited-during-cancel' : 'cancel-rpc-failed' }
      }
    },

    async close(handle: SessionSlotHandle): Promise<void> {
      const slot = processes.get(handle.sessionId)
      if (!slot) return
      try {
        slot.child.stdin.end()
      } catch {
        /* ignore */
      }
      if (!slot.exited) {
        try {
          slot.child.kill()
        } catch {
          /* ignore */
        }
      }
      await Promise.race([
        slot.exitPromise,
        new Promise<void>((resolve) => {
          const tm = setTimeout(resolve, 1_500)
          if (typeof (tm as unknown as { unref?: () => void }).unref === 'function') {
            ;(tm as unknown as { unref: () => void }).unref()
          }
        }),
      ])
    },

    getLiveProcessCount(): number {
      return processes.size
    },
  }
}
