/* M1.5-G4 adversarial TDD suite (True Continuous Streaming Full-Duplex Upgrade — zero separate simultaneous-interpretation component):
 * - G4-A1: /amadeus-studio/ws/audio-stream (WebSocket via webServer.registerUpgrade + standalone server) & chunked HTTP fallback
 *          stream 200-500ms 16kHz PCM with generation fence, maxQueue=32 backpressure, and sliding-window partial/committed stabilizer (zero initial_prompt).
 * - G4-A2: amadeus-turn-manager continuous streaming tracker + K7 policyModulation outputs 3-state arbitration:
 *          continue-overlap (backchannel & simultaneous-overlap mode), stop-yield (stop + played-prefix commit), interrupt-steer (advance generation + steer directive).
 * - G4-A3: amadeus-stage-tts POST /api/tts/stream delivers real chunked audio with honest X-Amadeus-TTS-Delivery (streaming vs buffered-prefetch)
 *          and generation fence; client.js playback queue supports dual modes (preemptive vs fifo-overlap) and drops stale generations.
 */
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

async function mountStudio(
  root: Context,
  studioMod: ExternalPluginModule,
  extraConfig: Record<string, unknown> = {},
): Promise<{ readonly port: number; readonly dispose: () => Promise<void> }> {
  let boundPort = 0
  let fork: { dispose(): Promise<void> } | null = null
  await new Promise<void>((resolve, reject) => {
    fork = root.plugin(studioMod, {
      autoListen: true,
      host: '127.0.0.1',
      port: 0,
      ...extraConfig,
      onListening: (addr: { port: number }) => {
        boundPort = addr.port
        resolve()
      },
      onError: reject,
    }) as unknown as { dispose(): Promise<void> }
  })
  return {
    port: boundPort,
    dispose: async () => {
      if (fork) await fork.dispose()
    },
  }
}

function makePcm16ChunkBase64(durationMs = 250, sampleRate = 16000, amp = 8000): string {
  const samples = Math.round((sampleRate * durationMs) / 1000)
  const buf = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amp)
    buf.writeInt16LE(v, i * 2)
  }
  return buf.toString('base64')
}

it('G4-A1: WebSocket /amadeus-studio/ws/audio-stream + HTTP fallback stream 16kHz PCM with sliding-window partial/committed, generation fence, and maxQueue=32 backpressure', { timeout: 15_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g4-asr-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [asrMod, turnMod, studioMod] = await Promise.all([
    importBundle('amadeus-stage-asr'),
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-live-studio'),
  ])

  const registeredUpgrades: string[] = []
  const mockWebServer = {
    register: () => () => {},
    registerUpgrade: (opts: { path: string }) => {
      registeredUpgrades.push(opts.path)
      return () => {}
    },
  }

  /* Deterministic sliding-window transcriber simulating continuous speech without pausing for silence. */
  const progressiveOutputs = [
    '今天我们',
    '今天我们先把实验',
    '今天我们先把实验数据整理一下，然后',
    '今天我们先把实验数据整理一下，然后准备明天的汇报',
  ]
  let transcribeIdx = 0
  let slowMode = false

  const root = new Context()
  try {
    const untypedRoot = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    untypedRoot.provide('webServer')
    untypedRoot.set('webServer', mockWebServer)

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)
    await root.plugin(asrMod, {
      streamTranscribeFn: async () => {
        if (slowMode) {
          await new Promise((r) => setTimeout(r, 120))
        }
        const text = progressiveOutputs[Math.min(transcribeIdx, progressiveOutputs.length - 1)]!
        transcribeIdx += 1
        return { ok: true, text }
      },
    })

    const studio = await mountStudio(root, studioMod, { chatLedgerPath: ledgerPath })
    const base = `http://127.0.0.1:${studio.port}`

    /* 1. DSH webServer.registerUpgrade MUST mount /amadeus-studio/ws/audio-stream. */
    expect(registeredUpgrades).toContain('/amadeus-studio/ws/audio-stream')

    /* 2. Real WebSocket connection streams continuous 250ms 16kHz PCM chunks and yields partial + committed clauses. */
    const wsUrl = `ws://127.0.0.1:${studio.port}/amadeus-studio/ws/audio-stream`
    const wsMessages: Array<Record<string, unknown>> = []
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        try { ws.close() } catch {}
        reject(new Error('WebSocket audio stream test timed out'))
      }, 4000)

      ws.addEventListener('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      ws.addEventListener('open', () => {
        const gen = root.amadeus.currentGeneration()
        const chunkB64 = makePcm16ChunkBase64(250)
        for (let i = 0; i < 4; i += 1) {
          ws.send(
            JSON.stringify({
              type: 'audio_chunk',
              sessionId: 'ws-stream-1',
              seq: i + 1,
              generation: gen,
              sampleRate: 16000,
              durationMs: 250,
              pcmBase64: chunkB64,
            }),
          )
        }
      })
      ws.addEventListener('message', (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>
          wsMessages.push(parsed)
          const hasCommitted = wsMessages.some(
            (m) => typeof m.committed === 'string' && m.committed.length > 0,
          )
          if (hasCommitted && wsMessages.filter((m) => m.type === 'asr_update').length >= 3) {
            clearTimeout(timer)
            ws.close()
            resolve()
          }
        } catch {
          /* ignore */
        }
      })
    })

    const asrUpdates = wsMessages.filter((m) => m.type === 'asr_update')
    expect(asrUpdates.length).toBeGreaterThanOrEqual(3)
    expect(asrUpdates.some((m) => typeof m.partial === 'string' && m.partial.length > 0)).toBe(true)
    const lastCommitted = String(asrUpdates[asrUpdates.length - 1]!.committed ?? '')
    expect(lastCommitted).toContain('今天我们先把实验数据整理一下')

    /* 3. Chunked HTTP fallback respects generation fence (409 stale-generation). */
    const oldGen = root.amadeus.currentGeneration()
    root.amadeus.advanceGeneration()
    const staleRes = await fetch(`${base}/api/asr/stream/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'http-stream-1',
        generation: oldGen,
        pcmBase64: makePcm16ChunkBase64(250),
      }),
    })
    expect(staleRes.status).toBe(409)
    const staleJson = (await staleRes.json()) as { ok: boolean; code: string }
    expect(staleJson.ok).toBe(false)
    expect(staleJson.code).toBe('stale-generation')

    /* 4. Backpressure guard: maxQueue = 32 returns 429 busy when flooded while transcription is busy. */
    slowMode = true
    const curGen = root.amadeus.currentGeneration()
    const chunkB64 = makePcm16ChunkBase64(200)
    const floodReqs = Array.from({ length: 36 }, (_, idx) =>
      fetch(`${base}/api/asr/stream/chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'http-backpressure',
          seq: idx + 1,
          generation: curGen,
          pcmBase64: chunkB64,
        }),
      }),
    )
    const floodResults = await Promise.all(floodReqs)
    expect(floodResults.some((r) => r.status === 429)).toBe(true)

    /* 5. Verify local-asr-worker.py keeps zero initial_prompt hallucination protection. */
    const workerPy = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-stage-asr', 'local-asr-worker.py'), 'utf8')
    expect(workerPy).toContain('initial_prompt=None')
    expect(workerPy).toContain('transcribe_pcm_window')

    await studio.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G4-A2: amadeus-turn-manager streaming tracker + K7 policyModulation outputs continue-overlap, stop-yield, and interrupt-steer accurately', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g4-turn-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [turnMod, studioMod] = await Promise.all([
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)
    const studio = await mountStudio(root, studioMod, { chatLedgerPath: ledgerPath })
    const base = `http://127.0.0.1:${studio.port}`

    const turnManager = root.amadeus.getRuntimeHandle<{
      beginUtterance: (u: Record<string, unknown>) => void
      recordPlaybackProgress: (p: Record<string, unknown>) => { ok: boolean }
      evaluateStreamingInput?: (inp: Record<string, unknown>) => Record<string, unknown>
    }>('duplex:turn-manager')!
    expect(typeof turnManager.evaluateStreamingInput).toBe('function')

    const gen1 = root.amadeus.currentGeneration()
    turnManager.beginUtterance({
      utteranceId: 'utt-track-1',
      generation: gen1,
      sentences: ['我先总结一下上午的实验结果。', '后面还有三组详细参数。'],
    })
    turnManager.recordPlaybackProgress({
      utteranceId: 'utt-track-1',
      generation: gen1,
      completedSentences: ['我先总结一下上午的实验结果。'],
      activeSentenceIndex: 1,
      activeSentenceRatio: 0,
    })

    /* 1. Backchannel during speech -> continue-overlap (NEVER interrupt!). */
    const backchannelRes = await fetch(`${base}/api/turn/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utteranceId: 'utt-track-1',
        generation: gen1,
        partialText: '嗯嗯，继续',
        committedText: '嗯嗯，继续',
        isSpeaking: true,
      }),
    })
    expect(backchannelRes.status).toBe(200)
    const backchannel = (await backchannelRes.json()) as Record<string, unknown>
    expect(backchannel.action).toBe('continue-overlap')
    expect(backchannel.shouldInterrupt).toBe(false)
    expect(backchannel.playbackMode).toBe('fifo-overlap')

    /* 2. K7 policyModulation switches to simultaneous-overlap -> substantive continuous input stays continue-overlap + FIFO enqueue! */
    const modSimul = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.duplex.turn-manager',
      requestMessageId: 'mod-simul-1',
      policy: { duplexMode: 'simultaneous-overlap' },
    })
    expect(modSimul.ok).toBe(true)

    const simulRes = await fetch(`${base}/api/turn/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utteranceId: 'utt-track-1',
        generation: gen1,
        partialText: '请同步翻译第二段关于晶格常数的分析',
        committedText: '请同步翻译第二段关于晶格常数的分析',
        isSpeaking: true,
      }),
    })
    expect(simulRes.status).toBe(200)
    const simul = (await simulRes.json()) as Record<string, unknown>
    expect(simul.action).toBe('continue-overlap')
    expect(simul.shouldInterrupt).toBe(false)
    expect(simul.playbackMode).toBe('fifo-overlap')
    expect(simul.shouldEnqueueResponse).toBe(true)

    /* 3. K7 switch back to dialog mode -> explicit stop triggers stop-yield and commits exact playedPrefix. */
    const modDialog = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.duplex.turn-manager',
      requestMessageId: 'mod-dialog-1',
      policy: { duplexMode: 'dialog' },
    })
    expect(modDialog.ok).toBe(true)

    const stopRes = await fetch(`${base}/api/turn/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utteranceId: 'utt-track-1',
        generation: gen1,
        partialText: '停一下，先别说了',
        committedText: '停一下，先别说了',
        isSpeaking: true,
      }),
    })
    expect(stopRes.status).toBe(200)
    const stopped = (await stopRes.json()) as Record<string, unknown>
    expect(stopped.action).toBe('stop-yield')
    expect(stopped.shouldInterrupt).toBe(true)
    expect(stopped.playbackMode).toBe('preemptive')
    expect(stopped.playedPrefix).toBe('我先总结一下上午的实验结果。')
    expect(root.amadeus.currentGeneration()).toBeGreaterThan(gen1)

    /* 4. Mid-utterance steering -> interrupt-steer advances generation, commits playedPrefix, and emits steerDirective + cutMark. */
    const gen2 = root.amadeus.currentGeneration()
    turnManager.beginUtterance({
      utteranceId: 'utt-track-2',
      generation: gen2,
      sentences: ['我正准备按时间顺序排列。', '接下来导出表格。'],
    })
    turnManager.recordPlaybackProgress({
      utteranceId: 'utt-track-2',
      generation: gen2,
      completedSentences: ['我正准备按时间顺序排列。'],
      activeSentenceIndex: 1,
      activeSentenceRatio: 0,
    })

    const steerRes = await fetch(`${base}/api/turn/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utteranceId: 'utt-track-2',
        generation: gen2,
        partialText: '不对，搞错了，改成按波长从大到小排序',
        committedText: '不对，搞错了，改成按波长从大到小排序',
        isSpeaking: true,
      }),
    })
    expect(steerRes.status).toBe(200)
    const steered = (await steerRes.json()) as Record<string, unknown>
    expect(steered.action).toBe('interrupt-steer')
    expect(steered.shouldInterrupt).toBe(true)
    expect(steered.playbackMode).toBe('preemptive')
    expect(String(steered.steerDirective ?? '')).toContain('波长')
    expect(steered.playedPrefix).toBe('我正准备按时间顺序排列。')
    expect(root.amadeus.currentGeneration()).toBeGreaterThan(gen2)

    await studio.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G4-A3: POST /api/tts/stream streams chunked audio with honest delivery header + generation fence, and client.js supports preemptive vs fifo-overlap playback queue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g4-tts-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [ttsMod, studioMod] = await Promise.all([
    importBundle('amadeus-stage-tts'),
    importBundle('amadeus-live-studio'),
  ])

  /* Local mock TTS backend serving both true chunked streaming and JSON-buffered responses. */
  const mockTtsServer = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      if (req.url?.includes('/audio/speech')) {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Transfer-Encoding': 'chunked' })
        res.write(Buffer.from('CHUNK_ONE_AUDIO_'))
        setTimeout(() => {
          res.write(Buffer.from('CHUNK_TWO_AUDIO_'))
          setTimeout(() => {
            res.end(Buffer.from('CHUNK_THREE_END'))
          }, 15)
        }, 15)
        return
      }
      if (req.url?.includes('/api/v1/tts')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            code: 3000,
            data: Buffer.from('BUFFERED_VOLC_AUDIO').toString('base64'),
          }),
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise<void>((resolve) => mockTtsServer.listen(0, '127.0.0.1', resolve))
  const mockTtsPort = (mockTtsServer.address() as { port: number }).port

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(ttsMod)
    const studio = await mountStudio(root, studioMod, { chatLedgerPath: ledgerPath })
    const base = `http://127.0.0.1:${studio.port}`
    const gen = root.amadeus.currentGeneration()

    /* 1. True chunked streaming TTS -> X-Amadeus-TTS-Delivery === 'streaming' */
    const streamRes = await fetch(`${base}/api/tts/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '测试真实分块流式语音合成',
        generation: gen,
        ttsConfig: {
          provider: 'openai-compat',
          baseUrl: `http://127.0.0.1:${mockTtsPort}`,
          apiKey: 'test-local-mock-key',
        },
      }),
    })
    expect(streamRes.status).toBe(200)
    expect(streamRes.headers.get('x-amadeus-tts-delivery')).toBe('streaming')
    const streamedPayload = Buffer.from(await streamRes.arrayBuffer()).toString('utf8')
    expect(streamedPayload).toBe('CHUNK_ONE_AUDIO_CHUNK_TWO_AUDIO_CHUNK_THREE_END')

    /* 2. Provider requiring full JSON buffering -> honestly declares X-Amadeus-TTS-Delivery === 'buffered-prefetch' */
    const bufRes = await fetch(`${base}/api/tts/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '测试整段缓冲诚实降级声明',
        generation: gen,
        ttsConfig: {
          provider: 'volcengine',
          baseUrl: `http://127.0.0.1:${mockTtsPort}/api/v1/tts`,
          apiKey: 'test-local-mock-key',
          appId: 'app-test',
        },
      }),
    })
    expect(bufRes.status).toBe(200)
    expect(bufRes.headers.get('x-amadeus-tts-delivery')).toBe('buffered-prefetch')
    const bufPayload = Buffer.from(await bufRes.arrayBuffer()).toString('utf8')
    expect(bufPayload).toBe('BUFFERED_VOLC_AUDIO')

    /* 3. Stale generation rejected with 409 */
    root.amadeus.advanceGeneration()
    const staleTts = await fetch(`${base}/api/tts/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '旧代次语音应被拒收',
        generation: gen,
        ttsConfig: {
          provider: 'openai-compat',
          baseUrl: `http://127.0.0.1:${mockTtsPort}`,
          apiKey: 'test-local-mock-key',
        },
      }),
    })
    expect(staleTts.status).toBe(409)

    await studio.dispose()
  } finally {
    await root.fiber.dispose()
    await new Promise<void>((resolve) => mockTtsServer.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }

  /* 4. Real client.js dual-mode playback queue: fifo-overlap preserves active playback; preemptive stops and replaces. */
  const clientCode = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
  const listeners = new Map<string, Set<(ev: unknown) => void>>()
  const playedLog: Array<{ text: string; stopped: boolean }> = []
  const activeFinishers: Array<() => void> = []
  const loadedRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }

  const mockWindow = {
    __ModuleLoader__: {
      load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
        loadedRef.current = def.factory((id: string) => {
          if (id === 'react') {
            return {
              createElement: () => null,
              useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
              useEffect: () => {},
              useCallback: (fn: unknown) => fn,
              useRef: (v: unknown) => ({ current: v }),
            }
          }
          return {}
        })
      },
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn)
    },
    AudioContext: class {
      state = 'running'
      destination = {}
      createGain() {
        return { gain: { value: 1, setTargetAtTime() {} }, connect() {} }
      }
      createAnalyser() {
        return { fftSize: 256, connect() {}, getByteTimeDomainData() {} }
      }
      async decodeAudioData(buf: ArrayBuffer) {
        return { duration: 0.5, label: Buffer.from(buf).toString('utf8') }
      }
      createBufferSource() {
        const entry = { text: '', stopped: false }
        const src: {
          buffer: { label?: string } | null
          onended: (() => void) | null
          connect: () => void
          start: () => void
          stop: () => void
        } = {
          buffer: null,
          onended: null,
          connect() {},
          start() {
            entry.text = src.buffer?.label ?? ''
            playedLog.push(entry)
            activeFinishers.push(() => {
              src.onended?.()
            })
          },
          stop() {
            entry.stopped = true
            src.onended?.()
          },
        }
        return src
      }
    },
    speechSynthesis: { cancel() {} },
    location: { origin: 'http://127.0.0.1:18420' },
  }

  const sandbox = {
    window: mockWindow,
    document: { querySelectorAll: () => [] },
    navigator: {},
    URL,
    Blob,
    Uint8Array,
    Float32Array,
    DataView,
    ArrayBuffer,
    TextDecoder,
    console,
    Date,
    Math,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    fetch: async (_url: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as { text?: string }) : {}
      const bytes = Buffer.from(body.text || '')
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-amadeus-tts-delivery': 'streaming' }),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }
    },
  }

  vm.runInNewContext(clientCode, sandbox)
  const cleanupRef: { current: (() => void) | null } = { current: null }
  loadedRef.current!.apply!({
    slots: { inject() {}, register() {} },
    effect(fn: () => () => void) {
      cleanupRef.current = fn()
    },
    get: () => null,
    inject(_d: string[], cb: (c: unknown) => void) {
      cb({
        layout: { registerMainPanel() {}, selectPanel() {} },
        sidebar: { registerPanelListItem() {} },
        slots: { inject() {}, register() {} },
        effect(fn: () => () => void) {
          cleanupRef.current = fn()
        },
        get: () => null,
      })
    },
  })

  const emitMsg = (data: Record<string, unknown>) => {
    for (const fn of listeners.get('message') ?? []) {
      fn({ origin: 'http://127.0.0.1:18420', data })
    }
  }

  /* Enqueue sentence 1, then sentence 2 in fifo-overlap mode -> sentence 1 MUST NOT be stopped! */
  emitMsg({ type: 'amadeus:host-tts-enqueue', utteranceId: 'u1', index: 0, text: '第一段', generation: 2, playbackMode: 'fifo-overlap' })
  await new Promise((r) => setTimeout(r, 20))
  emitMsg({ type: 'amadeus:host-tts-enqueue', utteranceId: 'u1', index: 1, text: '第二段', generation: 2, playbackMode: 'fifo-overlap' })
  await new Promise((r) => setTimeout(r, 20))

  expect(playedLog.length).toBe(1)
  expect(playedLog[0]!.text).toBe('第一段')
  expect(playedLog[0]!.stopped).toBe(false)

  /* Finish sentence 1 -> FIFO queue automatically plays sentence 2. */
  activeFinishers.shift()?.()
  await new Promise((r) => setTimeout(r, 25))
  expect(playedLog.length).toBe(2)
  expect(playedLog[1]!.text).toBe('第二段')
  expect(playedLog[1]!.stopped).toBe(false)

  /* Preemptive enqueue with higher generation MUST immediately stop sentence 2 and play sentence 3! */
  emitMsg({ type: 'amadeus:host-tts-enqueue', utteranceId: 'u2', index: 0, text: '纠偏抢占段', generation: 3, playbackMode: 'preemptive' })
  await new Promise((r) => setTimeout(r, 25))
  expect(playedLog[1]!.stopped).toBe(true)
  expect(playedLog[playedLog.length - 1]!.text).toBe('纠偏抢占段')

  /* Stale generation chunk (gen 2 < 3) MUST be mechanically dropped! */
  const countBeforeStale = playedLog.length
  emitMsg({ type: 'amadeus:host-tts-enqueue', utteranceId: 'u1', index: 9, text: '旧代次杂音', generation: 2, playbackMode: 'fifo-overlap' })
  activeFinishers.shift()?.()
  await new Promise((r) => setTimeout(r, 25))
  expect(playedLog.length).toBe(countBeforeStale)

  cleanupRef.current?.()
})
