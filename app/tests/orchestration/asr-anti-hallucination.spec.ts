import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const WORKER_PY_PATH = resolve(REPO_ROOT, 'bundles/amadeus/components/input/asr/fun-asr-nano-worker.py')
const ASR_ENGINE_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-stage-asr/asr-engine.js'
const ASR_MOD_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-stage-asr/index.js'
const BRIDGE_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-live-studio/studio-bridge.js'

const REPRO_MONOLOGUE =
  '对吧？然后呢，我们再来看一下，如果大家看到我的视频的话，其实你们可以发现一个非常有趣的现象，就是我们在处理这个问题的时候，往往会忽略掉最核心的一个逻辑。那第二个点是什么呢？就是关于大家平时在评论区问得最多的，怎么去调整这个参数让效果变得更好，其实非常简单，今天我就一步一步带大家从头到尾完整地演示一遍，记得点个赞收藏一下哦。'

function runPythonWorkerHelper(pySnippet: string): Record<string, unknown> {
  const script = `
import importlib.util, json, numpy as np
spec = importlib.util.spec_from_file_location("fun_asr_worker", ${JSON.stringify(WORKER_PY_PATH)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
${pySnippet}
`
  const out = execFileSync('python', ['-c', script], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  }).trim()
  const lines = out.split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines[lines.length - 1] || '{}') as Record<string, unknown>
}

function makeWsClient(port: number, path: string): Promise<{
  sendJson: (obj: Record<string, unknown>) => void
  nextMessage: (predicate?: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>
  close: () => void
}> {
  return new Promise((resolveConn, rejectConn) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const key = Buffer.from('amadeus-asr-guard-test').toString('base64')
    const expectedAccept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    let handshakeDone = false
    let buf = Buffer.alloc(0)
    const queue: Array<Record<string, unknown>> = []
    const waiters: Array<{ predicate?: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = []

    const dispatch = (msg: Record<string, unknown>) => {
      const idx = waiters.findIndex((w) => !w.predicate || w.predicate(msg))
      if (idx >= 0) {
        const w = waiters.splice(idx, 1)[0]
        if (w) w.resolve(msg)
      } else {
        queue.push(msg)
      }
    }

    const sendFrame = (payloadStr: string) => {
      const payload = Buffer.from(payloadStr, 'utf8')
      const mask = Buffer.from([0x12, 0x34, 0x56, 0x78])
      let header: Buffer
      if (payload.length < 126) {
        header = Buffer.alloc(6)
        header[0] = 0x81
        header[1] = 0x80 | payload.length
        mask.copy(header, 2)
      } else {
        header = Buffer.alloc(8)
        header[0] = 0x81
        header[1] = 0x80 | 126
        header.writeUInt16BE(payload.length, 2)
        mask.copy(header, 4)
      }
      const masked = Buffer.alloc(payload.length)
      for (let i = 0; i < payload.length; i += 1) masked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0)
      socket.write(Buffer.concat([header, masked]))
    }

    socket.on('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      )
    })

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (!handshakeDone) {
        const sep = buf.indexOf('\r\n\r\n')
        if (sep < 0) return
        const hdr = buf.subarray(0, sep).toString('utf8')
        buf = buf.subarray(sep + 4)
        if (!hdr.includes('101') || !hdr.includes(expectedAccept)) {
          rejectConn(new Error(`WS handshake failed: ${hdr.slice(0, 120)}`))
          socket.destroy()
          return
        }
        handshakeDone = true
        resolveConn({
          sendJson: (obj) => sendFrame(JSON.stringify(obj)),
          nextMessage: (predicate, timeoutMs = 4000) => {
            const existingIdx = queue.findIndex((m) => !predicate || predicate(m))
            if (existingIdx >= 0) {
              const found = queue.splice(existingIdx, 1)[0]
              if (found) return Promise.resolve(found)
            }
            return new Promise((res, rej) => {
              const tm = setTimeout(() => rej(new Error('WS message timeout')), timeoutMs)
              waiters.push({
                predicate,
                resolve: (m) => {
                  clearTimeout(tm)
                  res(m)
                },
              })
            })
          },
          close: () => {
            try { socket.end(); socket.destroy() } catch {}
          },
        })
      }
      while (buf.length >= 2) {
        let len = (buf[1] ?? 0) & 0x7f
        let offset = 2
        if (len === 126) {
          if (buf.length < 4) break
          len = buf.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buf.length < 10) break
          len = Number(buf.readBigUInt64BE(2))
          offset = 10
        }
        if (buf.length < offset + len) break
        const payload = buf.subarray(offset, offset + len).toString('utf8')
        buf = buf.subarray(offset + len)
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>
          dispatch(parsed)
        } catch {
          /* ignore non-JSON frames */
        }
      }
    })
    socket.on('error', rejectConn)
  })
}

describe('ASR Anti-Hallucination Physical Guards (Fun-ASR-Nano + Streaming Stabilizer + Studio Bridge)', () => {
  it('ASR-G1: fun-asr-nano-worker.py Guard A skips quiet noise and 25ms click spikes, and trims leading/trailing silence', () => {
    const res = runPythonWorkerHelper(`
sr = 16000
rng = np.random.default_rng(42)

# 1) 1.5s quiet floor noise (rms ~ 0.006)
quiet = (rng.standard_normal(int(sr * 1.5)) * 0.006).astype(np.float32)
r_quiet = mod.analyze_and_trim_audio(quiet, sr)

# 2) 1.5s low floor noise + single 25ms keyboard/mouse click spike (0.12)
spike = (rng.standard_normal(int(sr * 1.5)) * 0.003).astype(np.float32)
spike[8000:8400] = 0.12  # 25ms impulse
r_spike = mod.analyze_and_trim_audio(spike, sr)

# 3) 3.0s clip: 0.8s silence + 1.0s voiced tone (0.06) + 1.2s silence
t = np.arange(int(sr * 1.0), dtype=np.float32) / sr
voiced_seg = (0.085 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)
padded = np.concatenate([
    np.zeros(int(sr * 0.8), dtype=np.float32),
    voiced_seg,
    np.zeros(int(sr * 1.2), dtype=np.float32),
])
r_padded = mod.analyze_and_trim_audio(padded, sr)

print(json.dumps({
    "quiet": {k: v for k, v in r_quiet.items() if k != "audio"},
    "spike": {k: v for k, v in r_spike.items() if k != "audio"},
    "padded": {k: v for k, v in r_padded.items() if k != "audio"},
    "padded_trimmed_len": int(len(r_padded["audio"])),
}))
`)
    const quiet = res.quiet as Record<string, unknown>
    const spike = res.spike as Record<string, unknown>
    const padded = res.padded as Record<string, unknown>

    expect(quiet.silenceSkipped).toBe(true)
    expect(spike.silenceSkipped).toBe(true)
    expect(Number(spike.voicedMs)).toBeLessThan(120)
    expect(Number(spike.maxRunMs)).toBeLessThan(80)

    expect(padded.silenceSkipped).toBe(false)
    expect(Number(padded.voicedMs)).toBeGreaterThanOrEqual(900)
    /* 1.0s active + ~0.15s pad on each side => ~1.3s (strictly trimmed below 1.6s vs original 3.0s) */
    expect(Number(padded.activeDurationSec)).toBeGreaterThanOrEqual(1.1)
    expect(Number(padded.activeDurationSec)).toBeLessThanOrEqual(1.55)
  })

  it('ASR-G2: Guard B & C + asr-engine.js stabilizer block 163-char Qwen3 monologue on 1.2s window', async () => {
    const pyRes = runPythonWorkerHelper(`
dyn = mod.compute_dynamic_max_tokens(1.2, 96)
fake_gen_ids = [1000 + i for i in range(dyn)]  # hit max tokens with NO eos
chk = mod.check_hallucination(${JSON.stringify(REPRO_MONOLOGUE)}, fake_gen_ids, dyn, 1.2, 0.22, eos_token_id=151645)
print(json.dumps({"dynamicMaxTokens": dyn, "check": chk}))
`)
    expect(pyRes.dynamicMaxTokens).toBe(19)
    const chk = pyRes.check as Record<string, unknown>
    expect(chk.hallucinationSkipped).toBe(true)
    expect(chk.hitMaxTokens).toBe(true)
    expect(Number(chk.unitsPerSec)).toBeGreaterThan(14)

    /* Verify asr-engine.js stabilizer physical speech-rate backstop too */
    const { createStreamingAsrStabilizer } = await import(ASR_ENGINE_URL)
    const stab = createStreamingAsrStabilizer({
      transcribeWindowFn: async () => ({ ok: true, text: REPRO_MONOLOGUE, provider: 'fun-asr-nano' }),
    })
    /* 1.2s of 16kHz 16-bit PCM = 38400 bytes */
    const pcm = Buffer.alloc(16000 * 2 * 1.2)
    const out = await stab.pushChunk({ sessionId: 'hal-1', pcmBuffer: pcm, sampleRate: 16000 })
    expect(out.ok).toBe(true)
    expect(out.filtered).toBe(true)
    expect(out.overlapType).toBe('hallucination-filtered')
    expect(out.committed).toBe('')
    expect(out.deltaCommitted).toBe('')
    expect(out.partial).toBe('')
  })

  it('ASR-G3: normal speech (3.0s, 18 chars, proper EOS) passes 100% intact through both worker guards and streaming stabilizer', async () => {
    const normalText = '今天下午三点帮我把测试跑完再汇报结果'
    const pyRes = runPythonWorkerHelper(`
dyn = mod.compute_dynamic_max_tokens(3.0, 96)
gen_ids = [2000 + i for i in range(18)] + [151645]  # proper EOS, well under dyn=34
chk = mod.check_hallucination(${JSON.stringify(normalText)}, gen_ids, dyn, 3.0, 0.85, eos_token_id=151645)
print(json.dumps({"dynamicMaxTokens": dyn, "check": chk}))
`)
    expect(pyRes.dynamicMaxTokens).toBe(34)
    const chk = pyRes.check as Record<string, unknown>
    expect(chk.hallucinationSkipped).toBe(false)
    expect(chk.hitMaxTokens).toBe(false)
    expect(Number(chk.unitsPerSec)).toBeCloseTo(6.0, 1)

    const { createStreamingAsrStabilizer } = await import(ASR_ENGINE_URL)
    const stab = createStreamingAsrStabilizer({
      transcribeWindowFn: async () => ({ ok: true, text: normalText, provider: 'fun-asr-nano' }),
    })
    const pcm = Buffer.alloc(16000 * 2 * 3)
    const out = await stab.pushChunk({ sessionId: 'ok-1', pcmBuffer: pcm, sampleRate: 16000 })
    expect(out.ok).toBe(true)
    expect(out.filtered).toBe(false)
    expect(`${out.committed}${out.partial}`).toBe(normalText)
  })

  it('ASR-G4: studio-bridge.js wires anti-noise-pipeline + hallucination/echo guards onto HTTP /api/asr/stream/chunk and WS audio_chunk + flush', async () => {
    const [{ createStudioBridge }, asrMod] = await Promise.all([
      import(BRIDGE_URL),
      import(ASR_MOD_URL),
    ])
    const tmpDir = join(tmpdir(), `amadeus-asr-g4-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    mkdirSync(tmpDir, { recursive: true })
    let nextAsrReply: Record<string, unknown> = { ok: true, text: '', provider: 'fun-asr-nano' }

    const root = new Context()
    root.plugin(AmadeusOrchestrationService, {})
    root.plugin(asrMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {
      streamTranscribeFn: async () => nextAsrReply,
    })
    await new Promise((r) => setTimeout(r, 30))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService

    const bridge = await createStudioBridge({
      amadeus,
      chatLedgerPath: join(tmpDir, 'chat.json'),
      settingsPath: join(tmpDir, 'settings.json'),
      knowledgeIndexPath: join(tmpDir, 'kb.json'),
      storedWorkPath: join(tmpDir, 'work.json'),
      enableBackgroundLoops: false,
    })
    const addr = await bridge.listen(0, '127.0.0.1')
    const base = `http://127.0.0.1:${addr.port}`
    const pcm1sB64 = Buffer.alloc(16000 * 2).toString('base64')

    try {
      /* 1. HTTP /api/asr/stream/chunk: upstream hallucinationSkipped resets stream & returns filtered empty text */
      nextAsrReply = { ok: true, text: '', hallucinationSkipped: true, unitsPerSec: 42.5, voicedMs: 80, rms: 0.011, provider: 'fun-asr-nano' }
      const rHal = (await fetch(`${base}/api/asr/stream/chunk`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'http-hal', pcmBase64: pcm1sB64 }),
      }).then((r) => r.json())) as Record<string, unknown>
      expect(rHal.ok).toBe(true)
      expect(rHal.filtered).toBe(true)
      expect(rHal.hallucinationSkipped).toBe(true)
      expect(rHal.partial).toBe('')
      expect(rHal.committed).toBe('')

      /* 2. HTTP /api/asr/stream/chunk: anti-noise-pipeline rejects low voice confidence */
      nextAsrReply = { ok: true, text: '远场电视杂音', provider: 'fun-asr-nano' }
      const rNoise = (await fetch(`${base}/api/asr/stream/chunk`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'http-noise', pcmBase64: pcm1sB64, speechConfidence: 0.12 }),
      }).then((r) => r.json())) as Record<string, unknown>
      expect(rNoise.ok).toBe(true)
      expect(rNoise.filtered).toBe(true)
      expect(rNoise.partial).toBe('')
      expect(rNoise.committed).toBe('')

      /* 3. WebSocket /amadeus-studio/ws/audio-stream: audio_chunk low-confidence rejected AND flush echo rejected */
      const ws = await makeWsClient(addr.port, '/amadeus-studio/ws/audio-stream')
      try {
        /* 3a: audio_chunk rejected by anti-noise-pipeline (aecSuppressed=true) */
        nextAsrReply = { ok: true, text: '扬声器残余回声内容', provider: 'fun-asr-nano' }
        ws.sendJson({ type: 'audio_chunk', sessionId: 'ws-1', pcmBase64: pcm1sB64, aecSuppressed: true })
        const updAec = await ws.nextMessage((m) => m.type === 'asr_update')
        expect(updAec.filtered).toBe(true)
        expect(updAec.partial).toBe('')
        expect(updAec.committed).toBe('')

        /* 3b: valid interim buffered, then TTS speaks that exact sentence -> WS flush MUST filter self-TTS echo! */
        const echoSentence = '我现在帮你检查一下今天的系统日志'
        nextAsrReply = { ok: true, text: echoSentence, provider: 'fun-asr-nano' }
        ws.sendJson({ type: 'audio_chunk', sessionId: 'ws-flush-echo', pcmBase64: pcm1sB64 })
        const updOk = await ws.nextMessage((m) => m.type === 'asr_update')
        expect(updOk.partial || updOk.committed).toBeTruthy()

        /* Register that exact sentence as active TTS echo ref via /api/audio/echo-ref or playback cursor */
        await fetch(`${base}/api/audio/echo-ref`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: echoSentence }),
        })

        ws.sendJson({ type: 'flush', sessionId: 'ws-flush-echo' })
        const flushed = await ws.nextMessage((m) => m.type === 'asr_flushed')
        expect(flushed.echoFiltered).toBe(true)
        expect(flushed.committed).toBe('')
        expect(flushed.deltaCommitted).toBe('')
      } finally {
        ws.close()
      }
    } finally {
      await bridge.close()
      try {
        await (root as unknown as { dispose?: () => Promise<void> }).dispose?.()
      } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
