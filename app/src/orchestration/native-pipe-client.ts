/* Problem-agnostic resilient native stdio pipe client (Milestone 1.3):
 * - Serializes stdin writes strictly in FIFO order (zero concurrent frame interleaving).
 * - Checks process + pipe liveness before every write (prevents uncaught EPIPE / ERR_STREAM_DESTROYED).
 * - Tears down broken stdin/stdout/stderr streams, removes all listeners, clears all timers, and kills zombie processes.
 * - Rebuilds cleanly with bounded retries and exposes deterministic handle metrics for leak auditing. */
import type { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'

export interface NativePipeProcessLike extends EventEmitter {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly killed?: boolean
  kill(signal?: NodeJS.Signals | number): boolean
}

export interface NativePipeClientOptions {
  readonly spawnProcess: () => NativePipeProcessLike
  readonly requestTimeoutMs?: number
  readonly maxRebuildRetries?: number
  readonly now?: () => number
}

export interface NativePipeRequestResult {
  readonly ok: boolean
  readonly code?: 'NATIVE_IO' | 'timeout' | 'aborted' | 'disposed' | 'protocol-error' | 'worker-error'
  readonly result?: unknown
  readonly error?: string
  readonly rebuilt: boolean
}

export interface NativePipeMetrics {
  readonly activeTimers: number
  readonly activeListeners: number
  readonly spawnedCount: number
  readonly disposedCount: number
  readonly rebuildCount: number
  readonly liveProcess: boolean
}

export interface ResilientNativePipeClient {
  request(
    method: string,
    params?: Record<string, unknown>,
    opts?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<NativePipeRequestResult>
  getMetrics(): NativePipeMetrics
  dispose(): void
}

function isBrokenPipeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
  return /epipe|err_stream_destroyed|err_stream_write_after_end|native_io|broken pipe|closed|ended|exited/i.test(`${code} ${msg}`)
}

export function createResilientNativePipeClient(options: NativePipeClientOptions): ResilientNativePipeClient {
  const defaultTimeoutMs = Math.max(100, Math.min(120_000, Number(options.requestTimeoutMs) || 10_000))
  const maxRebuildRetries = Math.max(0, Math.min(3, Number(options.maxRebuildRetries ?? 1)))
  const now = options.now ?? (() => Date.now())

  let proc: NativePipeProcessLike | null = null
  let procDisposers: Array<() => void> = []
  let lineBuf = ''
  let reqSeq = 0
  let spawnedCount = 0
  let disposedCount = 0
  let rebuildCount = 0
  let disposed = false
  let writeChain: Promise<unknown> = Promise.resolve()
  const activeTimers = new Set<ReturnType<typeof setTimeout>>()

  interface InFlightRequest {
    readonly id: string
    readonly resolve: (res: NativePipeRequestResult) => void
    readonly cleanup: () => void
  }
  let inFlight: InFlightRequest | null = null

  const scheduleTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const tm = setTimeout(() => {
      activeTimers.delete(tm)
      fn()
    }, ms)
    activeTimers.add(tm)
    return tm
  }

  const cancelTimer = (tm: ReturnType<typeof setTimeout> | null | undefined): void => {
    if (!tm) return
    clearTimeout(tm)
    activeTimers.delete(tm)
  }

  const isProcessWritable = (p: NativePipeProcessLike | null): boolean =>
    Boolean(
      p &&
        !p.killed &&
        p.stdin &&
        !p.stdin.destroyed &&
        !p.stdin.writableEnded &&
        p.stdin.writable &&
        p.stdout &&
        !p.stdout.destroyed,
    )

  const settleInFlight = (res: NativePipeRequestResult): void => {
    const cur = inFlight
    if (!cur) return
    inFlight = null
    cur.cleanup()
    cur.resolve(res)
  }

  const teardownProcess = (reason: string): void => {
    const oldProc = proc
    proc = null
    lineBuf = ''
    for (const off of procDisposers.splice(0)) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    if (oldProc) {
      try {
        oldProc.stdin?.removeAllListeners()
        oldProc.stdin?.destroy()
      } catch {
        /* ignore */
      }
      try {
        oldProc.stdout?.removeAllListeners()
        oldProc.stdout?.destroy()
      } catch {
        /* ignore */
      }
      try {
        oldProc.stderr?.removeAllListeners()
        oldProc.stderr?.destroy()
      } catch {
        /* ignore */
      }
      try {
        oldProc.removeAllListeners()
      } catch {
        /* ignore */
      }
      if (!oldProc.killed) {
        try {
          oldProc.kill()
        } catch {
          /* ignore */
        }
      }
      disposedCount += 1
    }
    settleInFlight({ ok: false, code: 'NATIVE_IO', error: reason, rebuilt: false })
  }

  const ensureProcess = (): { readonly ok: boolean; readonly error?: string } => {
    if (disposed) return { ok: false, error: 'native pipe client is disposed' }
    if (isProcessWritable(proc)) return { ok: true }
    if (proc) teardownProcess('stale-pipe-before-write')

    let next: NativePipeProcessLike
    try {
      next = options.spawnProcess()
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (!isProcessWritable(next)) {
      try {
        next.kill()
      } catch {
        /* ignore */
      }
      return { ok: false, error: 'spawned native process has non-writable stdio pipes' }
    }

    proc = next
    spawnedCount += 1
    lineBuf = ''

    const onStdoutData = (chunk: Buffer | string) => {
      lineBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      let nl = lineBuf.indexOf('\n')
      while (nl >= 0) {
        const line = lineBuf.slice(0, nl).trim()
        lineBuf = lineBuf.slice(nl + 1)
        nl = lineBuf.indexOf('\n')
        if (!line) continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        const replyId = typeof parsed['id'] === 'string' ? parsed['id'] : ''
        if (inFlight && replyId === inFlight.id) {
          if (parsed['ok'] === false || parsed['error']) {
            const errObj = parsed['error']
            const msg =
              typeof errObj === 'string'
                ? errObj
                : typeof errObj === 'object' && errObj !== null && 'message' in errObj
                  ? String((errObj as { message?: unknown }).message ?? 'worker-error')
                  : 'worker-error'
            settleInFlight({ ok: false, code: 'worker-error', error: msg, rebuilt: false })
          } else {
            settleInFlight({ ok: true, result: 'result' in parsed ? parsed['result'] : parsed, rebuilt: false })
          }
        }
      }
    }

    const onPipeBreak = (label: string) => (err?: unknown) => {
      if (proc !== next) return
      const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : label
      teardownProcess(`NATIVE_IO: ${label} (${msg})`)
    }

    const onStdinErr = onPipeBreak('stdin-error')
    const onStdoutErr = onPipeBreak('stdout-error')
    const onStdoutEnd = onPipeBreak('stdout-eof')
    const onStdoutClose = onPipeBreak('stdout-closed')
    const onStderrErr = () => {}
    const onProcErr = onPipeBreak('process-error')
    const onProcClose = onPipeBreak('process-closed')

    next.stdin!.on('error', onStdinErr)
    next.stdout!.on('data', onStdoutData)
    next.stdout!.on('error', onStdoutErr)
    next.stdout!.on('end', onStdoutEnd)
    next.stdout!.on('close', onStdoutClose)
    next.stderr?.on('error', onStderrErr)
    next.on('error', onProcErr)
    next.on('close', onProcClose)

    procDisposers = [
      () => next.stdin?.off('error', onStdinErr),
      () => next.stdout?.off('data', onStdoutData),
      () => next.stdout?.off('error', onStdoutErr),
      () => next.stdout?.off('end', onStdoutEnd),
      () => next.stdout?.off('close', onStdoutClose),
      () => next.stderr?.off('error', onStderrErr),
      () => next.off('error', onProcErr),
      () => next.off('close', onProcClose),
    ]
    return { ok: true }
  }

  const executeSingleAttempt = (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<NativePipeRequestResult> => {
    if (disposed) return Promise.resolve({ ok: false, code: 'disposed', error: 'client disposed', rebuilt: false })
    if (signal?.aborted) return Promise.resolve({ ok: false, code: 'aborted', error: 'request aborted', rebuilt: false })

    const ready = ensureProcess()
    if (!ready.ok || !isProcessWritable(proc)) {
      return Promise.resolve({ ok: false, code: 'NATIVE_IO', error: ready.error || 'pipe unavailable', rebuilt: false })
    }

    reqSeq += 1
    const id = `nio-${now()}-${reqSeq}`
    const payload = `${JSON.stringify({ id, method, params })}\n`

    return new Promise<NativePipeRequestResult>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const onAbort = () => {
        if (inFlight?.id === id) {
          settleInFlight({ ok: false, code: 'aborted', error: 'request aborted', rebuilt: false })
        }
      }
      const cleanup = () => {
        cancelTimer(timer)
        timer = null
        signal?.removeEventListener('abort', onAbort)
      }
      inFlight = { id, resolve, cleanup }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      timer = scheduleTimer(() => {
        if (inFlight?.id === id) {
          teardownProcess(`NATIVE_IO: request "${method}" timed out after ${timeoutMs}ms`)
        }
      }, timeoutMs)

      try {
        proc!.stdin!.write(payload, (writeErr) => {
          if (writeErr && inFlight?.id === id) {
            teardownProcess(`NATIVE_IO: stdin write failed (${writeErr.message})`)
          }
        })
      } catch (syncErr) {
        teardownProcess(`NATIVE_IO: stdin write threw (${syncErr instanceof Error ? syncErr.message : String(syncErr)})`)
      }
    })
  }

  const request = (
    method: string,
    params: Record<string, unknown> = {},
    opts?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<NativePipeRequestResult> => {
    const timeoutMs =
      typeof opts?.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? opts.timeoutMs
        : defaultTimeoutMs

    const runSerialized = async (): Promise<NativePipeRequestResult> => {
      let rebuilt = false
      for (let attempt = 0; attempt <= maxRebuildRetries; attempt += 1) {
        const res = await executeSingleAttempt(method, params, timeoutMs, opts?.signal)
        if (res.ok) return Object.freeze({ ...res, rebuilt })
        if (res.code === 'aborted' || res.code === 'disposed' || res.code === 'worker-error') {
          return Object.freeze({ ...res, rebuilt })
        }
        if (attempt < maxRebuildRetries && (res.code === 'NATIVE_IO' || isBrokenPipeError(res.error))) {
          teardownProcess('rebuilding-after-native-io-error')
          rebuildCount += 1
          rebuilt = true
          continue
        }
        return Object.freeze({ ...res, rebuilt })
      }
      return Object.freeze({ ok: false, code: 'NATIVE_IO', error: 'native pipe retries exhausted', rebuilt })
    }

    const chained = writeChain.then(runSerialized, runSerialized)
    writeChain = chained.then(
      () => undefined,
      () => undefined,
    )
    return chained
  }

  return {
    request,
    getMetrics(): NativePipeMetrics {
      return Object.freeze({
        activeTimers: activeTimers.size,
        activeListeners: procDisposers.length,
        spawnedCount,
        disposedCount,
        rebuildCount,
        liveProcess: proc !== null && !proc.killed,
      })
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      teardownProcess('client-disposed')
      for (const tm of [...activeTimers]) {
        clearTimeout(tm)
      }
      activeTimers.clear()
    },
  }
}
