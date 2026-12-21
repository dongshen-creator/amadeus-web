/* Persistent warm Fun-ASR-Nano-2512 CUDA FP16 runner for Amadeus ASR component (Spec 016).
 * Keeps weights strictly outside code workspace under ~/.dsh\models\fun-asr-nano.
 */
import { spawn } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKER_SCRIPT = join(__dirname, 'fun-asr-nano-worker.py')

export function resolveFunAsrModelDir(override = '') {
  if (typeof override === 'string' && override.trim()) return override.trim()
  if (typeof process.env.AMADEUS_FUN_ASR_MODEL_DIR === 'string' && process.env.AMADEUS_FUN_ASR_MODEL_DIR.trim()) {
    return process.env.AMADEUS_FUN_ASR_MODEL_DIR.trim()
  }
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'models', 'fun-asr-nano')
}

export function resolvePythonExe() {
  const candidates = [
    process.env.AMADEUS_PYTHON_EXE,
    'D:\\Programs\\Python313\\python.exe',
    'python',
  ].filter(Boolean)
  for (const c of candidates) {
    if (c === 'python' || existsSync(c)) return c
  }
  return 'python'
}

export function detectFunAsrNanoAvailability(overrideDir = '') {
  const modelDir = resolveFunAsrModelDir(overrideDir)
  const hasConfig = existsSync(join(modelDir, 'config.json'))
  const hasWeights =
    existsSync(join(modelDir, 'model.safetensors')) || existsSync(join(modelDir, 'model.pt'))
  const available = existsSync(WORKER_SCRIPT) && hasConfig && hasWeights
  return {
    available,
    model: 'FunAudioLLM/Fun-ASR-Nano-2512-hf',
    modelDir,
    workerScript: WORKER_SCRIPT,
    pythonExe: resolvePythonExe(),
    reason: available ? 'ready' : !hasConfig || !hasWeights ? 'weights-not-downloaded' : 'worker-missing',
  }
}

export function createFunAsrNanoRunner(options = {}) {
  const modelDir = resolveFunAsrModelDir(options.modelDir || '')
  let proc = null
  let readyPromise = null
  let readyMeta = null
  let reqSeq = 0
  let lineBuf = ''
  const pending = new Map()
  let lastMetrics = {
    latencyMs: 0,
    rtf: 0,
    vram: null,
    device: null,
    precision: null,
    totalCalls: 0,
  }

  const cleanupProc = (reason = 'worker-closed') => {
    const old = proc
    proc = null
    readyPromise = null
    if (old) {
      try { old.stdin?.removeAllListeners(); old.stdin?.destroy() } catch {}
      try { old.stdout?.removeAllListeners(); old.stdout?.destroy() } catch {}
      try { old.stderr?.removeAllListeners(); old.stderr?.destroy() } catch {}
      try { old.removeAllListeners() } catch {}
      if (!old.killed) {
        try { old.kill() } catch {}
      }
    }
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: reason })
    }
    pending.clear()
  }

  const ensureStarted = () => {
    const avail = detectFunAsrNanoAvailability(modelDir)
    if (!avail.available) {
      return Promise.resolve({ ok: false, code: 'unsupported', error: `Fun-ASR-Nano unavailable: ${avail.reason}` })
    }
    if (proc && !proc.killed && readyPromise) return readyPromise

    readyPromise = new Promise((resolveReady) => {
      let settled = false
      const done = (v) => {
        if (settled) return
        settled = true
        clearTimeout(bootTimer)
        resolveReady(v)
      }
      const child = spawn(avail.pythonExe, ['-u', WORKER_SCRIPT, modelDir], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      })
      proc = child
      lineBuf = ''
      let stderrTail = ''

      const bootTimer = setTimeout(() => {
        try { child.kill() } catch {}
        cleanupProc('fun-asr-boot-timeout')
        done({ ok: false, error: 'Fun-ASR-Nano worker boot timed out (60s)' })
      }, 60_000)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        lineBuf += chunk
        let nlIdx = lineBuf.indexOf('\n')
        while (nlIdx >= 0) {
          const line = lineBuf.slice(0, nlIdx).trim()
          lineBuf = lineBuf.slice(nlIdx + 1)
          nlIdx = lineBuf.indexOf('\n')
          if (!line) continue
          let msg = null
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (msg.type === 'ready') {
            readyMeta = msg
            if (msg.ok) {
              lastMetrics.device = msg.device || null
              lastMetrics.precision = msg.precision || null
              lastMetrics.vram = msg.vram || null
            }
            done(msg)
            continue
          }
          if (typeof msg.id === 'number' && pending.has(msg.id)) {
            const entry = pending.get(msg.id)
            pending.delete(msg.id)
            clearTimeout(entry.timer)
            if (msg.ok) {
              lastMetrics.totalCalls += 1
              if (typeof msg.latencyMs === 'number') lastMetrics.latencyMs = msg.latencyMs
              if (typeof msg.rtf === 'number') lastMetrics.rtf = msg.rtf
              if (msg.vram) lastMetrics.vram = msg.vram
            }
            entry.resolve(msg)
          }
        }
      })

      child.stdin.on('error', (err) => {
        const msg = err instanceof Error ? err.message : String(err)
        cleanupProc(`fun-asr-stdin-error: ${msg}`)
        done({ ok: false, error: `fun-asr-stdin-error: ${msg}` })
      })

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d) => {
        stderrTail = (stderrTail + d).slice(-600)
      })

      child.on('error', (err) => {
        cleanupProc(err.message)
        done({ ok: false, error: err.message })
      })

      child.on('close', (code) => {
        const reason = `fun-asr-worker-exited(${code}): ${stderrTail.slice(-200)}`
        cleanupProc(reason)
        done({ ok: false, error: reason })
      })
    })

    return readyPromise
  }

  const transcribe = async ({ audioBuffer, language = 'auto', signal } = {}) => {
    if (signal?.aborted) return { ok: false, code: 'aborted', text: '' }
    const boot = await ensureStarted()
    if (!boot || !boot.ok || !proc || proc.killed) {
      return {
        ok: false,
        code: boot?.code || 'worker-unavailable',
        error: boot?.error || 'Fun-ASR-Nano worker failed to start',
        text: '',
      }
    }

    const id = ++reqSeq
    const wavPath = join(tmpdir(), `amadeus-funasr-${process.pid}-${Date.now()}-${id}.wav`)
    try {
      writeFileSync(wavPath, Buffer.isBuffer(audioBuffer) ? audioBuffer : Buffer.from(audioBuffer))
    } catch (err) {
      return { ok: false, error: `wav-write-failed: ${err instanceof Error ? err.message : String(err)}`, text: '' }
    }

    try {
      const res = await new Promise((resolve) => {
        if (signal?.aborted) {
          resolve({ ok: false, code: 'aborted', text: '' })
          return
        }
        const onAbort = () => {
          pending.delete(id)
          clearTimeout(timer)
          resolve({ ok: false, code: 'aborted', text: '' })
        }
        const timer = setTimeout(() => {
          pending.delete(id)
          signal?.removeEventListener('abort', onAbort)
          resolve({ ok: false, error: 'fun-asr-transcribe-timeout', text: '' })
        }, 25_000)
        signal?.addEventListener('abort', onAbort, { once: true })
        pending.set(id, {
          timer,
          resolve: (val) => {
            signal?.removeEventListener('abort', onAbort)
            resolve(val)
          },
        })
        if (!proc || proc.killed || !proc.stdin || proc.stdin.destroyed || proc.stdin.writableEnded) {
          pending.delete(id)
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          cleanupProc('fun-asr-stdin-broken-pipe')
          resolve({ ok: false, error: 'NATIVE_IO: fun-asr-nano stdin pipe unavailable', text: '' })
          return
        }
        try {
          proc.stdin.write(JSON.stringify({ id, cmd: 'transcribe', wavPath, language }) + '\n', (writeErr) => {
            if (writeErr && pending.has(id)) {
              pending.delete(id)
              clearTimeout(timer)
              signal?.removeEventListener('abort', onAbort)
              cleanupProc(`fun-asr-stdin-write-failed: ${writeErr.message}`)
              resolve({ ok: false, error: `NATIVE_IO: ${writeErr.message}`, text: '' })
            }
          })
        } catch (err) {
          pending.delete(id)
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          cleanupProc(`fun-asr-stdin-throw: ${err instanceof Error ? err.message : String(err)}`)
          resolve({ ok: false, error: err instanceof Error ? err.message : String(err), text: '' })
        }
      })
      return {
        ...res,
        provider: 'fun-asr-nano',
        model: 'FunAudioLLM/Fun-ASR-Nano-2512-hf',
      }
    } finally {
      try {
        unlinkSync(wavPath)
      } catch {}
    }
  }

  const getStatus = () => {
    const avail = detectFunAsrNanoAvailability(modelDir)
    return {
      ...avail,
      warmRunning: Boolean(proc && !proc.killed),
      readyMeta,
      metrics: { ...lastMetrics },
    }
  }

  const dispose = () => {
    if (proc && !proc.killed) {
      try {
        proc.stdin.write(JSON.stringify({ id: ++reqSeq, cmd: 'shutdown' }) + '\n')
      } catch {}
      try {
        proc.kill()
      } catch {}
    }
    cleanupProc('disposed')
  }

  return {
    ensureStarted,
    transcribe,
    getStatus,
    dispose,
  }
}
