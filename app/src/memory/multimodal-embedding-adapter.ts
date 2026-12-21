/* Stage D · Group D3: Multimodal Embedding Adapter (EmbeddingGemma 2 native sidecar + injectable backend).
 * Guarantees:
 *  - Lazy start / cold-start non-blocking foreground timeout
 *  - GPU priority yield to foreground ASR/TTS/vision (`setForegroundMediaBusy`)
 *  - Clean JSONL RPC over Python sidecar `embedding-gemma-worker.py` with `unload()` & `dispose()`
 *  - Never fakes multimodal vector space when backend is unavailable
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import readline from 'node:readline'

export interface EmbeddingEncodeRequest {
  readonly modality?: 'text' | 'image' | 'audio' | 'video' | 'multimodal'
  readonly taskType?: 'query' | 'code-query' | 'document' | 'raw'
  readonly title?: string
  readonly text?: string
  readonly imagePaths?: readonly string[]
  readonly audioPaths?: readonly string[]
  readonly videoPath?: string
  readonly truncateDim?: 128 | 256 | 512 | 768
}

export interface EmbeddingEncodeResult {
  readonly ok: boolean
  readonly code?: 'ok' | 'model-unavailable' | 'cold-start-warming' | 'gpu-yielded' | 'encode-error' | 'timeout'
  readonly vector: readonly number[]
  readonly dimensions?: number
  readonly latencyMs?: number
  readonly device?: string
  readonly error?: string
}

export interface MultimodalEmbeddingAdapterOptions {
  readonly modelId?: string
  readonly slotId?: string
  readonly dimensions?: number
  readonly pythonBin?: string
  readonly workerScriptPath?: string
  readonly callTimeoutMs?: number
  readonly localFilesOnly?: boolean
  readonly embedFn?: (req: EmbeddingEncodeRequest) => Promise<EmbeddingEncodeResult>
}

export interface MultimodalEmbeddingAdapter {
  readonly modelId: string
  readonly slotId: string
  readonly dimensions: number
  isForegroundMediaBusy(): boolean
  setForegroundMediaBusy(busy: boolean): void
  encode(req: EmbeddingEncodeRequest, opts?: { readonly foreground?: boolean; readonly timeoutMs?: number }): Promise<EmbeddingEncodeResult>
  unload(reason?: string): Promise<{ readonly ok: boolean }>
  dispose(): Promise<void>
}

export function createMultimodalEmbeddingAdapter(
  options: MultimodalEmbeddingAdapterOptions = {},
): MultimodalEmbeddingAdapter {
  const modelId = options.modelId ?? 'google/embeddinggemma-2'
  const dimensions = Math.max(1, Math.floor(options.dimensions ?? 768))
  const slotId = options.slotId ?? `${modelId.replace(/[^a-zA-Z0-9._-]+/g, '_')}:d${dimensions}`
  const defaultTimeoutMs = Math.max(50, Math.min(120_000, Math.floor(options.callTimeoutMs ?? 30_000)))

  let foregroundMediaBusy = false
  let child: ChildProcessWithoutNullStreams | null = null
  let reqSeq = 0
  let disposed = false
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>()

  const ensureChild = (): ChildProcessWithoutNullStreams | null => {
    if (disposed || !options.workerScriptPath) return null
    if (child && !child.killed) return child
    const py = options.pythonBin || 'python'
    const env = {
      ...process.env,
      AMADEUS_EMBEDDING_MODEL_ID: modelId,
      ...(options.localFilesOnly ? { AMADEUS_EMBEDDING_LOCAL_ONLY: '1' } : {}),
    }
    const proc = spawn(py, [options.workerScriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    })
    const rl = readline.createInterface({ input: proc.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>
        const id = Number(msg.id)
        const waiter = pending.get(id)
        if (!waiter) return
        pending.delete(id)
        waiter.resolve(msg)
      } catch {
        /* ignore non-JSON stdout lines */
      }
    })
    proc.on('exit', () => {
      child = null
      for (const [, w] of pending) w.reject(new Error('EMBEDDING_WORKER_EXITED'))
      pending.clear()
    })
    proc.on('error', (err) => {
      child = null
      for (const [, w] of pending) w.reject(err)
      pending.clear()
    })
    child = proc
    return proc
  }

  const rpcSidecar = async (payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> => {
    const proc = ensureChild()
    if (!proc) return { ok: false, error: 'sidecar-unavailable' }
    const id = ++reqSeq
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id)
          resolve({ ok: false, timeout: true, error: `embedding sidecar timeout (${timeoutMs}ms)` })
        }
      }, timeoutMs)
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        ;(timer as unknown as { unref: () => void }).unref()
      }
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (err) => {
          clearTimeout(timer)
          resolve({ ok: false, error: err.message })
        },
      })
      try {
        proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`)
      } catch (err) {
        clearTimeout(timer)
        pending.delete(id)
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  }

  return {
    modelId,
    slotId,
    dimensions,

    isForegroundMediaBusy: () => foregroundMediaBusy,

    setForegroundMediaBusy(busy) {
      foregroundMediaBusy = Boolean(busy)
    },

    async encode(req, opts = {}) {
      if (disposed) {
        return { ok: false, code: 'model-unavailable', vector: [] }
      }
      /* Background embedding yields GPU priority when foreground ASR/TTS/vision is active */
      if (!opts.foreground && foregroundMediaBusy) {
        return { ok: false, code: 'gpu-yielded', vector: [] }
      }

      const timeoutMs = Math.max(20, Math.floor(opts.timeoutMs ?? defaultTimeoutMs))
      if (typeof options.embedFn === 'function') {
        let timer: ReturnType<typeof setTimeout> | null = null
        try {
          const raced = await Promise.race([
            options.embedFn(req).then((r) => ({ kind: 'done' as const, r })),
            new Promise<{ kind: 'timeout' }>((resolve) => {
              timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
              if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
                ;(timer as unknown as { unref: () => void }).unref()
              }
            }),
          ])
          if (timer !== null) clearTimeout(timer)
          if (raced.kind === 'timeout') {
            return { ok: false, code: 'cold-start-warming', vector: [] }
          }
          return raced.r
        } catch (err) {
          if (timer !== null) clearTimeout(timer)
          return { ok: false, code: 'encode-error', vector: [], error: err instanceof Error ? err.message : String(err) }
        }
      }

      if (!options.workerScriptPath) {
        return { ok: false, code: 'model-unavailable', vector: [] }
      }
      const res = await rpcSidecar({ op: 'encode', ...req }, timeoutMs)
      if (res.timeout) {
        return { ok: false, code: 'cold-start-warming', vector: [], error: String(res.error || 'timeout') }
      }
      if (!res.ok || !Array.isArray(res.vector)) {
        return { ok: false, code: 'encode-error', vector: [], error: String(res.error || 'encode failed') }
      }
      return {
        ok: true,
        code: 'ok',
        vector: res.vector as number[],
        dimensions: Number(res.dimensions ?? (res.vector as number[]).length),
        latencyMs: typeof res.latencyMs === 'number' ? res.latencyMs : undefined,
        device: typeof res.device === 'string' ? res.device : undefined,
      }
    },

    async unload(reason = 'idle') {
      if (!child) return { ok: true }
      const res = await rpcSidecar({ op: 'unload', reason }, 5000)
      return { ok: Boolean(res.ok) }
    },

    async dispose() {
      disposed = true
      if (child) {
        await rpcSidecar({ op: 'shutdown' }, 2000).catch(() => {})
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        child = null
      }
      pending.clear()
    },
  }
}
