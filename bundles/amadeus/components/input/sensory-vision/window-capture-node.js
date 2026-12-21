/* @local/amadeus/components/input/sensory-vision/window-capture-node.js
 * Multi-instance background Windows window vision AmadeusNode (Spec 021 Group A - A6).
 * - Supports enumerating windows (`listLocalWindows`) and capturing any specific background window
 *   (`window:<hwnd>` or `window:<title>`) WITHOUT stealing foreground focus.
 * - Each attached window runs as an isolated AmadeusNode (`node.visual.window:<hwnd>`) with:
 *   ports / inspect({ refresh }) / salienceGate / control('start'|'pause'|'resume'|'cancelAndDrain').
 * - Strictly enforces R-6: raw HD/fast JPEG bytes remain private inside the node and NEVER enter inspect(). */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeBlockMotionDiff } from './visual-buffer.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WINDOW_CAPTURE_PY = join(__dirname, 'local-window-capture.py')

function resolvePythonBin() {
  const candidates = [process.env.AMADEUS_PYTHON_EXE, 'D:\\Programs\\Python313\\python.exe', 'python'].filter(Boolean)
  for (const c of candidates) {
    if (c === 'python' || existsSync(c)) return c
  }
  return 'python'
}

function runWindowPython(args, timeoutMs = 8000) {
  if (!existsSync(WINDOW_CAPTURE_PY)) {
    return Promise.resolve({ ok: false, error: 'local-window-capture.py not found' })
  }
  return new Promise((resolvePromise) => {
    const child = spawn(resolvePythonBin(), ['-u', WINDOW_CAPTURE_PY, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let out = ''
    let err = ''
    let done = false
    const finish = (val) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolvePromise(val)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish({ ok: false, error: 'window_capture_timeout' })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d) => { err = (err + d).slice(-400) })
    child.on('error', (e) => finish({ ok: false, error: e.message }))
    child.on('close', () => {
      try {
        finish(JSON.parse(out.trim()))
      } catch {
        finish({ ok: false, error: err.trim() || 'window_capture_parse_failed' })
      }
    })
  })
}

export function listLocalWindows() {
  return runWindowPython(['--list'], 6000)
}

export function captureLocalWindow(target) {
  return runWindowPython(['--window', String(target || '')], 8000)
}

export function createWindowCaptureNode({
  hwnd,
  windowTitle = '',
  nodeId = '',
  captureFn = null,
  motionThreshold = 0.06,
} = {}) {
  const cleanHwnd = String(hwnd || windowTitle || 'unknown').trim()
  const resolvedNodeId = nodeId || `node.visual.window:${cleanHwnd}`
  let paused = false
  let lastBlockGrid = null
  let lastObservedAt = 0
  let seq = 0
  let latestMeta = null
  let privateLatest = null
  const listeners = new Set()

  const emitSalience = (sig) => {
    if (paused || listeners.size === 0) return
    for (const cb of listeners) {
      try { cb(sig) } catch {}
    }
  }

  const refreshNow = async () => {
    const cap =
      typeof captureFn === 'function'
        ? await captureFn(cleanHwnd)
        : await captureLocalWindow(cleanHwnd)
    const nowTs = Date.now()
    if (!cap || !cap.ok) {
      return {
        ok: false,
        error: cap?.error || 'window_capture_failed',
        observedAt: nowTs,
      }
    }
    const grid = Array.isArray(cap.blockGrid) && cap.blockGrid.length > 0 ? cap.blockGrid : null
    const blockDiff = grid ? computeBlockMotionDiff(lastBlockGrid, grid, motionThreshold) : null
    if (grid) lastBlockGrid = grid.slice()
    const prevAt = lastObservedAt
    lastObservedAt = nowTs
    seq += 1

    /* R-6: keep raw image bytes strictly inside privateLatest, never exposed via inspect() */
    privateLatest = {
      hdImageDataUrl: typeof cap.imageDataUrl === 'string' ? cap.imageDataUrl : '',
      fastImageDataUrl: typeof cap.fastImageDataUrl === 'string' ? cap.fastImageDataUrl : (cap.imageDataUrl || ''),
      observedAt: nowTs,
    }
    latestMeta = Object.freeze({
      seq,
      hwnd: String(cap.hwnd || cleanHwnd),
      title: String(cap.title || windowTitle || cleanHwnd).slice(0, 160),
      width: Number(cap.width) || 0,
      height: Number(cap.height) || 0,
      allBlack: Boolean(cap.allBlack),
      stoleFocus: Boolean(cap.stoleFocus),
      extractedText: String(cap.extractedText || '').slice(0, 4000),
      maxBlockDiff: blockDiff ? blockDiff.maxBlockDiff : 0,
      changedBlocks: blockDiff ? blockDiff.changedBlocks : 0,
      hasHdFrame: Boolean(privateLatest.hdImageDataUrl),
      observedAt: nowTs,
    })

    if (blockDiff && blockDiff.maxBlockDiff >= motionThreshold) {
      emitSalience({
        nodeId: resolvedNodeId,
        absTime: nowTs,
        deltaT: prevAt > 0 ? Math.max(0, nowTs - prevAt) : 0,
        duration: prevAt > 0 ? Math.max(0, nowTs - prevAt) : 0,
        mode: 'unprompted-anomaly',
        score: blockDiff.maxBlockDiff,
        summary: `窗口「${latestMeta.title}」局部变动 (${blockDiff.maxBlockDiff})`,
        inspectCursor: `${resolvedNodeId}:${seq}`,
      })
    }
    return { ok: true, meta: latestMeta }
  }

  return {
    nodeId: resolvedNodeId,
    category: 'input-channel',
    label: `Window Vision (${windowTitle || cleanHwnd})`,
    ports: Object.freeze({
      channels: Object.freeze(['visual-frame', 'viewport-window', 'event-salience']),
      inputs: Object.freeze([]),
      outputs: Object.freeze([
        Object.freeze({
          direction: 'out',
          name: 'windowFrame',
          eventType: 'evt.channel.visual-frame',
          schema: { type: 'object', additionalProperties: true },
          maxPayloadBytes: 16384,
          classification: 'visual-frame',
        }),
      ]),
    }),
    refreshNow,
    getLatestPrivateFrame({ quality = 'fast' } = {}) {
      if (!privateLatest) return { ok: false, imageDataUrl: '', observedAt: 0 }
      return {
        ok: Boolean(privateLatest.hdImageDataUrl || privateLatest.fastImageDataUrl),
        quality: quality === 'high' ? 'high' : 'fast',
        imageDataUrl:
          quality === 'high'
            ? privateLatest.hdImageDataUrl || privateLatest.fastImageDataUrl
            : privateLatest.fastImageDataUrl || privateLatest.hdImageDataUrl,
        observedAt: privateLatest.observedAt,
      }
    },
    async inspect(query = {}) {
      const shouldRefresh =
        Boolean(query && query.refresh === true) ||
        Boolean(query && query.filter && query.filter.refresh === true) ||
        !latestMeta
      if (shouldRefresh && !paused) {
        const res = await refreshNow()
        if (!res.ok && !latestMeta) {
          return {
            ok: false,
            nodeId: resolvedNodeId,
            observedAt: Date.now(),
            evidenceDepth: 'pointer-only',
            cursor: null,
            hasMore: false,
            error: res.error,
            slice: { hwnd: cleanHwnd, title: windowTitle, paused },
          }
        }
      }
      return {
        ok: true,
        nodeId: resolvedNodeId,
        observedAt: latestMeta ? latestMeta.observedAt : Date.now(),
        evidenceDepth: latestMeta ? 'live-observation' : 'pointer-only',
        cursor: latestMeta ? `${resolvedNodeId}:${latestMeta.seq}` : null,
        hasMore: false,
        slice: {
          paused,
          ...(latestMeta || { hwnd: cleanHwnd, title: windowTitle }),
        },
      }
    },
    salienceGate: {
      subscribe(cb) {
        if (typeof cb !== 'function') return () => {}
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    async control(cmd) {
      const now = Date.now()
      const reqId = String(cmd?.requestMessageId || `win-ctrl-${now}`)
      const action = cmd?.action
      if (action === 'start' || action === 'resume') {
        paused = false
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'pause') {
        paused = true
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: Date.now() },
            { state: 'quiescent', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'cancelAndDrain') {
        paused = true
        privateLatest = null
        lastBlockGrid = null
        listeners.clear()
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: Date.now() },
            { state: 'quiescent', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: Date.now() },
          ],
        }
      }
      return {
        ok: false,
        receipts: [
          { state: 'receive', requestMessageId: reqId, participantId: resolvedNodeId, recordedAt: now, disposition: 'unsupported' },
        ],
        error: `unsupported:${String(action)}`,
      }
    },
  }
}
