/* M1.5-R2 RED -> GREEN behavioral test suite:
 * - R2-A: MossLand ASR provider integrated into amadeus-stage-asr (both single-shot & sliding-window stabilizer) with strict credential isolation.
 * - R2-B: Full-duplex voice HTTP fallback parsing, client loopback WS for dsh-app://, muted mic capture graph, and ASR commit -> sendChatTurn loop.
 * - R2-C (Addition 2): Real proactive vocal speech coordinator aggregates concurrent DSH task completions into one spoken proactive_speech event with Live2D action, and defers under DND / active user speech.
 * - R2-D (Issue 9): Real screen observation lifecycle (/api/sensory/screen/start|stop|capture-once) with hash dedup, zero raw image bytes in WorkspaceFrame, describeDshImage inference provenance, R-1 3-state drain receipts, and client Ctrl+V / camera / screen controls.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
  readonly [key: string]: unknown
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

it('R2-A: amadeus-stage-asr supports MossLand ASR in both transcribe and sliding-window pushStreamChunk without leaking credentials', async () => {
  const asrMod = await importBundle('amadeus-stage-asr')
  const root = new Context()
  const origFetch = globalThis.fetch
  const capturedRequests: Array<{ url: string; auth: string | null; model: string | null; hasFile: boolean }> = []
  const fakeKey = 'sk-test-moss-memory-only-99999999'

  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const body = init?.body as FormData | undefined
      capturedRequests.push({
        url: String(url),
        auth: headers.get('authorization'),
        model: body ? String(body.get('model') ?? '') : null,
        hasFile: Boolean(body && body.get('file')),
      })
      return new Response(
        JSON.stringify({
          text: capturedRequests.length === 1 ? '你好红莉栖，' : '你好红莉栖，帮我看看今天安排。',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(asrMod, {})

    const asrHandle = root.amadeus.getRuntimeHandle<{
      transcribe: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
      pushStreamChunk: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
      flushStream: (sid: string) => Record<string, unknown>
    }>('voice:stage-asr')
    expect(asrHandle).toBeDefined()

    /* 1. Single-shot MossLand transcription */
    const single = await asrHandle!.transcribe({
      audioBuffer: Buffer.alloc(3200),
      mimeType: 'audio/wav',
      language: 'zh',
      asrConfig: {
        provider: 'mossland',
        baseUrl: 'https://api.mosi.cn/v1/audio/transcriptions',
        model: 'moss-transcribe-diarize-flash-2026-09-02',
        apiKey: fakeKey,
      },
    })
    expect(single.ok).toBe(true)
    expect(single.provider).toBe('mossland')
    expect(single.text).toContain('你好红莉栖')
    expect(JSON.stringify(single)).not.toContain(fakeKey)

    /* 2. Sliding-window streaming MossLand transcription */
    const chunkRes = await asrHandle!.pushStreamChunk({
      sessionId: 'moss-stream-1',
      pcmBuffer: Buffer.alloc(6400),
      sampleRate: 16000,
      generation: root.amadeus.currentGeneration(),
      asrConfig: {
        provider: 'mossland',
        baseUrl: 'https://api.mosi.cn/v1/audio/transcriptions',
        model: 'moss-transcribe-diarize-flash-2026-09-02',
        apiKey: fakeKey,
      },
    })
    expect(chunkRes.ok).toBe(true)
    expect(String(chunkRes.committed ?? '')).toContain('帮我看看今天安排')
    expect(JSON.stringify(chunkRes)).not.toContain(fakeKey)

    expect(capturedRequests.length).toBe(2)
    expect(capturedRequests[0]!.url).toBe('https://api.mosi.cn/v1/audio/transcriptions')
    expect(capturedRequests[0]!.auth).toBe(`Bearer ${fakeKey}`)
    expect(capturedRequests[0]!.model).toBe('moss-transcribe-diarize-flash-2026-09-02')
    expect(capturedRequests[0]!.hasFile).toBe(true)
  } finally {
    globalThis.fetch = origFetch
    await root.fiber.dispose()
  }
})

it('R2-B: client.js fixes dsh-app WS loopback, parses HTTP ASR fallback, mutes mic capture gain, and triggers sendChatTurn on commit', () => {
  const clientSrc = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
  /* 1. Direct loopback WS when running under Electron dsh-app:// protocol */
  expect(clientSrc).toContain('127.0.0.1:18420')
  /* 2. Zero-gain mute node prevents mic feedback loop to speakers */
  expect(clientSrc).toContain('createGain')
  /* 3. HTTP fallback parses JSON response instead of discarding it */
  expect(clientSrc).toMatch(/\/amadeus-studio\/api\/asr\/stream\/chunk[\s\S]{0,400}\.json\(\)/)
  /* 4. ASR commit triggers sendChatTurn automatically */
  expect(clientSrc).toMatch(/sendChatTurn\s*\(/)
  /* 5. Proactive vocal speech SSE listener enqueues real TTS playback */
  expect(clientSrc).toContain('proactive_speech')
  /* 6. Screen observe, native camera capture, and Ctrl+V paste / file picker wired */
  expect(clientSrc).toContain('/amadeus-studio/api/sensory/screen/start')
  expect(clientSrc).toContain('/amadeus-studio/api/sensory/screen/stop')
  expect(clientSrc).toContain('/amadeus-studio/api/vision/capture-native')
  expect(clientSrc).toContain("addEventListener('paste'")
})

it('R2-C: proactive speech coordinator aggregates rapid concurrent DSH task completions into ONE vocal proactive_speech SSE and respects DND deferral', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-r2-proactive-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, turnMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    const untypedRoot = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    const gates = new Map<string, () => void>()
    let seq = 0
    untypedRoot.provide('llm')
    untypedRoot.set('llm', {
      listProviders: () => ['mock-fast'],
      listModels: async () => [{ id: 'mock-proactive-fast', name: 'Mock Fast' }],
      stream: () =>
        (async function* () {
          yield { type: 'text-delta', delta: '[exp:smile2][mot:random2]刚才并发A和并发B两项任务都已经核查完毕，一切正常。' }
        })(),
    })
    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      create: async () => ({ sessionId: `sess-pro-${++seq}` }),
      rename: async () => ({}),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (sid: string) => ({
        agent: {
          id: sid,
          status: 'running',
          session: {
            id: sid,
            deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: `任务 ${sid} 核查完毕，一切正常。` }] }],
          },
          whenIdle: () =>
            new Promise<void>((resolve) => {
              gates.set(sid, resolve)
            }),
        },
      }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod, {})
    await root.plugin(turnMod, { proactiveCooldownMs: 500 })

    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        proactiveAggregateWindowMs: 180,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const base = `http://127.0.0.1:${boundPort}`
    /* Connect SSE client to observe real proactive_speech events */
    const sseAbort = new AbortController()
    const sseRes = await fetch(`${base}/api/events`, { signal: sseAbort.signal })
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    const receivedProactive: Array<Record<string, unknown>> = []
    const ssePump = (async () => {
      let buf = ''
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          const blocks = buf.split(/\r?\n\r?\n/)
          buf = blocks.pop() || ''
          for (const blk of blocks) {
            let ev = 'message'
            let data = ''
            for (const line of blk.split(/\r?\n/)) {
              if (line.startsWith('event:')) ev = line.slice(6).trim()
              else if (line.startsWith('data:')) data += line.slice(5).trim()
            }
            if (ev === 'proactive_speech' && data) {
              receivedProactive.push(JSON.parse(data) as Record<string, unknown>)
            }
          }
        }
      } catch {
        /* closed */
      }
    })()

    /* Dispatch 2 concurrent tasks and complete them 40ms apart -> MUST aggregate into ONE vocal proactive_speech! */
    await Promise.all([
      root.amadeus.dispatchDshTask({ title: '并发A', prompt: '查A' }),
      root.amadeus.dispatchDshTask({ title: '并发B', prompt: '查B' }),
    ])
    gates.get('sess-pro-1')!()
    await new Promise((r) => setTimeout(r, 40))
    gates.get('sess-pro-2')!()

    await new Promise((r) => setTimeout(r, 550))
    expect(receivedProactive.length).toBe(1)
    expect(receivedProactive[0]!.speakAloud).toBe(true)
    expect(receivedProactive[0]!.aggregatedCount).toBe(2)
    expect(Array.isArray(receivedProactive[0]!.sentences)).toBe(true)
    expect((receivedProactive[0]!.sentences as unknown[]).length).toBeGreaterThanOrEqual(1)

    /* Enable DND -> another task completion MUST NOT speak aloud (deferred / silent peripheral). */
    await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doNotDisturb: true }),
    })
    await root.amadeus.dispatchDshTask({ title: '免打扰任务C', prompt: '查C' })
    gates.get('sess-pro-3')!()
    await new Promise((r) => setTimeout(r, 350))
    expect(receivedProactive.filter((p) => p.speakAloud === true).length).toBe(1)

    sseAbort.abort()
    await ssePump
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('R2-D: /api/sensory/screen/start|capture-once|stop captures frames, deduplicates hashes, isolates raw bytes from Workspace, calls describeDshImage as inference, and returns 3-state drain receipts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-r2-screen-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [sensoryMod, avatarMod, cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-sensory-stream'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    const rawSecretMarker = 'RAW_DESKTOP_PIXEL_PAYLOAD_DO_NOT_LEAK_TO_WORKSPACE'
    const fakeB64 = Buffer.from(rawSecretMarker).toString('base64')
    let captureIdx = 0
    const hashes = ['hash-frame-1', 'hash-frame-1', 'hash-frame-2']

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(sensoryMod, { minScreenIntervalMs: 50 })
    await root.plugin(avatarMod, {})
    await root.plugin(cognitionMod, {})

    /* Intercept describeDshImage to prove real multimodal description path is called */
    let describeCalls = 0
    ;(root.amadeus as unknown as { describeDshImage: (req: Record<string, unknown>) => Promise<Record<string, unknown>> }).describeDshImage =
      async () => {
        describeCalls += 1
        return { ok: true, value: { text: `桌面正在展示代码编辑器与终端面板（帧 #${describeCalls}）` } }
      }
    ;(root.amadeus as unknown as { listDshModels: () => Promise<Array<Record<string, unknown>>> }).listDshModels =
      async () => [{ provider: 'mock-vis', model: 'deepseek-vl-flash', supportsImage: true }]

    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        screenCaptureFn: async () => {
          const h = hashes[Math.min(captureIdx, hashes.length - 1)]!
          captureIdx += 1
          return {
            ok: true,
            width: 1280,
            height: 720,
            bytes: rawSecretMarker.length,
            screenHash: h,
            imageDataUrl: `data:image/jpeg;base64,${fakeB64}`,
          }
        },
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const base = `http://127.0.0.1:${boundPort}`

    /* 1. Start screen observation -> captures frame 1 and describes via describeDshImage */
    const startRes = (await (
      await fetch(`${base}/api/sensory/screen/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intervalMs: 120 }),
      })
    ).json()) as Record<string, unknown>
    expect(startRes.ok).toBe(true)
    expect(startRes.screenActive).toBe(true)

    await new Promise((r) => setTimeout(r, 380))

    /* 2. Verify WorkspaceFrame has inference summary with ZERO raw image bytes leaked! */
    const wsSnap = root.amadeus.workspace.snapshot()
    const wsJson = JSON.stringify(wsSnap)
    expect(wsJson).not.toContain(fakeB64)
    expect(wsJson).not.toContain(rawSecretMarker)
    const screenItems = wsSnap.situation.filter((s) => s.classification === 'vision-summary')
    expect(screenItems.length).toBeGreaterThanOrEqual(1)
    expect(screenItems[0]!.provenance.kind).toBe('inference')
    expect(screenItems[0]!.provenance.summary).toContain('代码编辑器与终端面板')
    expect(describeCalls).toBeGreaterThanOrEqual(1)

    /* 3. Identical hash must have been deduplicated without redundant vision calls */
    const sensoryHandle = root.amadeus.getRuntimeHandle<{ metrics: () => { screenFramesDeduped: number; screenActive: boolean } }>(
      'sensory:stream-controller',
    )
    expect(sensoryHandle!.metrics().screenFramesDeduped).toBeGreaterThanOrEqual(1)

    /* 4. Stop screen observation -> R-1 3-state drain receipts (receive, control-applied, quiescent) & zero active timers */
    const stopRes = (await (
      await fetch(`${base}/api/sensory/screen/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'user-cutoff' }),
      })
    ).json()) as { ok: boolean; screenActive: boolean; receipts: Array<{ state: string }> }
    expect(stopRes.ok).toBe(true)
    expect(stopRes.screenActive).toBe(false)
    const states = stopRes.receipts.map((r) => r.state)
    expect(states).toContain('receive')
    expect(states).toContain('control-applied')
    expect(states).toContain('quiescent')
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
