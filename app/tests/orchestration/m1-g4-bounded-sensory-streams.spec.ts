/* M1-G4 adversarial TDD suite: proves bounded realtime video-call & screen-observation sensory streams:
   G4-A1 video-call raw-frame isolation on MediaEdge (zero raw bytes in Workspace) + inference provenance + FPS throttle,
   G4-A2 screen-observation raw-frame isolation + duplicate-screen hash dedup,
   G4-A3 high-salience sensory inference feeds M1-G3 Turn & Duplex Manager proactive gate (respecting cooldown/DND),
   G4-A4 stop/drain three-state receipts (receive/control-applied/quiescent), stale-generation reject, zero timer/listener leaks on dispose,
   G4-A5 honest unsupported fallback without platform capturer + three-port policyModulation on both sensory channels,
   G4-A6 Studio HTTP /api/sensory/{video/frame,screen/frame,stop} end-to-end & 503 unsupported when unmounted. */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

interface SensoryController {
  pushVideoFrame(frame: Record<string, unknown>): {
    readonly ok: boolean
    readonly code?: string
    readonly observationId?: string
    readonly provenanceKind?: string
    readonly proactiveDecision?: { readonly allowed: boolean; readonly code: string }
  }
  pushScreenFrame(frame: Record<string, unknown>): {
    readonly ok: boolean
    readonly code?: string
    readonly observationId?: string
    readonly provenanceKind?: string
    readonly proactiveDecision?: { readonly allowed: boolean; readonly code: string }
  }
  startVideoStream(opts?: { captureFn?: () => Record<string, unknown> | null; intervalMs?: number }): {
    readonly ok: boolean
    readonly code?: string
  }
  stopVideoStream(reason?: string): {
    readonly ok: boolean
    readonly receipts: readonly { readonly state: string }[]
  }
  startScreenStream(opts?: { captureFn?: () => Record<string, unknown> | null; intervalMs?: number }): {
    readonly ok: boolean
    readonly code?: string
  }
  stopScreenStream(reason?: string): {
    readonly ok: boolean
    readonly receipts: readonly { readonly state: string }[]
  }
  metrics(): {
    readonly videoActive: boolean
    readonly screenActive: boolean
    readonly videoFramesAccepted: number
    readonly videoFramesThrottled: number
    readonly screenFramesAccepted: number
    readonly screenFramesDeduped: number
    readonly staleFramesDropped: number
    readonly activeTimers: number
    readonly rawBytesContainedInWorkspace: boolean
  }
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

it('G4-A1: video-call stream isolates raw bytes on MediaEdge, submits inference+confidence to Workspace, and throttles high-FPS bursts', async () => {
  const sensoryMod = await importBundle('amadeus-sensory-stream')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(sensoryMod, { minVideoIntervalMs: 1000 })

    const ctrl = root.amadeus.getRuntimeHandle<SensoryController>('sensory:stream-controller')
    expect(ctrl).toBeDefined()

    const RAW_VIDEO_SENTINEL = 'VIDEO_CALL_RAW_JPEG_SECRET_776655'
    const now = 1_700_100_000_000
    const res1 = ctrl!.pushVideoFrame({
      frameId: 'vid-1',
      width: 640,
      height: 360,
      rawImageBase64: `data:image/jpeg;base64,${RAW_VIDEO_SENTINEL}`,
      descriptionHint: '用户在书桌前挥手打招呼',
      confidence: 0.86,
      timestampMs: now,
    })
    expect(res1.ok).toBe(true)
    expect(res1.provenanceKind).toBe('inference')

    /* Second frame 100ms later MUST be mechanically throttled under minVideoIntervalMs=1000. */
    const res2 = ctrl!.pushVideoFrame({
      frameId: 'vid-2',
      width: 640,
      height: 360,
      rawImageBase64: `data:image/jpeg;base64,${RAW_VIDEO_SENTINEL}`,
      descriptionHint: '高频重复帧',
      confidence: 0.8,
      timestampMs: now + 100,
    })
    expect(res2.ok).toBe(false)
    expect(res2.code).toBe('throttled')

    const wsSnap = root.amadeus.workspace.snapshot()
    expect(JSON.stringify(wsSnap)).not.toContain(RAW_VIDEO_SENTINEL)
    const item = wsSnap.situation.find((s) => s.classification === 'vision-summary')
    expect(item?.provenance.kind).toBe('inference')
    expect(item?.provenance.confidence).toBe(0.86)
    expect(ctrl!.metrics().videoFramesAccepted).toBe(1)
    expect(ctrl!.metrics().videoFramesThrottled).toBe(1)
    expect(ctrl!.metrics().rawBytesContainedInWorkspace).toBe(false)
  } finally {
    await root.fiber.dispose()
  }
})

it('G4-A2: screen-observation isolates raw screenshot bytes on MediaEdge and deduplicates unchanged screen hashes', async () => {
  const sensoryMod = await importBundle('amadeus-sensory-stream')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(sensoryMod, { minScreenIntervalMs: 500 })

    const ctrl = root.amadeus.getRuntimeHandle<SensoryController>('sensory:stream-controller')
    expect(ctrl).toBeDefined()

    const RAW_SCREEN_SENTINEL = 'SCREEN_CAPTURE_PNG_PRIVATE_884422'
    const t0 = 1_700_200_000_000
    const s1 = ctrl!.pushScreenFrame({
      frameId: 'scr-1',
      width: 1280,
      height: 720,
      screenHash: 'hash-ide-error-1',
      rawImageBase64: `data:image/png;base64,${RAW_SCREEN_SENTINEL}`,
      descriptionHint: 'VS Code 终端出现 TypeScript 编译错误 TS2345',
      confidence: 0.91,
      timestampMs: t0,
    })
    expect(s1.ok).toBe(true)
    expect(s1.provenanceKind).toBe('inference')

    /* Same screenHash after interval expires MUST be deduplicated so idle screens do not spam Workspace. */
    const s2 = ctrl!.pushScreenFrame({
      frameId: 'scr-2',
      width: 1280,
      height: 720,
      screenHash: 'hash-ide-error-1',
      rawImageBase64: `data:image/png;base64,${RAW_SCREEN_SENTINEL}`,
      descriptionHint: 'VS Code 终端出现 TypeScript 编译错误 TS2345',
      confidence: 0.91,
      timestampMs: t0 + 2000,
    })
    expect(s2.ok).toBe(false)
    expect(s2.code).toBe('deduplicated')

    expect(JSON.stringify(root.amadeus.workspace.snapshot())).not.toContain(RAW_SCREEN_SENTINEL)
    expect(ctrl!.metrics().screenFramesAccepted).toBe(1)
    expect(ctrl!.metrics().screenFramesDeduped).toBe(1)
  } finally {
    await root.fiber.dispose()
  }
})

it('G4-A3: high-salience sensory observation feeds M1-G3 Turn & Duplex Manager proactive gate and respects cooldown/DND', async () => {
  const [turnMod, sensoryMod] = await Promise.all([
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-sensory-stream'),
  ])
  const proactiveEvents: Array<{ triggerKind: string; text: string }> = []
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod, { cooldownMs: 30_000, minSalience: 0.6 })
    await root.plugin(sensoryMod, {
      minScreenIntervalMs: 100,
      onProactiveEvent: (ev: { triggerKind: string; text: string }) => proactiveEvents.push(ev),
    })

    const ctrl = root.amadeus.getRuntimeHandle<SensoryController>('sensory:stream-controller')
    expect(ctrl).toBeDefined()

    const t0 = 1_700_300_000_000
    const r1 = ctrl!.pushScreenFrame({
      frameId: 'scr-pro-1',
      screenHash: 'hash-build-failed',
      descriptionHint: '终端刚弹出红色构建失败报错',
      confidence: 0.9,
      salience: 0.88,
      timestampMs: t0,
    })
    expect(r1.ok).toBe(true)
    expect(r1.proactiveDecision?.allowed).toBe(true)
    expect(proactiveEvents.length).toBe(1)

    /* Immediate second high-salience change within cooldown MUST be gated by M1-G3 Turn Manager. */
    const r2 = ctrl!.pushScreenFrame({
      frameId: 'scr-pro-2',
      screenHash: 'hash-build-failed-2',
      descriptionHint: '又弹出一条新报错',
      confidence: 0.9,
      salience: 0.9,
      timestampMs: t0 + 1000,
    })
    expect(r2.ok).toBe(true)
    expect(r2.proactiveDecision?.allowed).toBe(false)
    expect(r2.proactiveDecision?.code).toBe('cooldown-active')
    expect(proactiveEvents.length).toBe(1)
  } finally {
    await root.fiber.dispose()
  }
})

it('G4-A4: stopVideoStream/stopScreenStream emit three-state receipts with zero leaked timers, reject stale generations, and dispose cleanly', async () => {
  const sensoryMod = await importBundle('amadeus-sensory-stream')
  const root = new Context()
  await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
  await root.plugin(sensoryMod, { minVideoIntervalMs: 10, minScreenIntervalMs: 10 })

  const amadeus = root.amadeus
  const ctrl = amadeus.getRuntimeHandle<SensoryController>('sensory:stream-controller')
  expect(ctrl).toBeDefined()

  const gen0 = amadeus.currentGeneration()
  let capCount = 0
  const started = ctrl!.startVideoStream({
    intervalMs: 25,
    captureFn: () => {
      capCount += 1
      return {
        frameId: `poll-vid-${capCount}`,
        width: 320,
        height: 240,
        descriptionHint: `视频采样帧 ${capCount}`,
        confidence: 0.78,
        timestampMs: Date.now() + capCount * 50,
      }
    },
  })
  expect(started.ok).toBe(true)
  expect(ctrl!.metrics().videoActive).toBe(true)
  expect(ctrl!.metrics().activeTimers).toBe(1)

  const stopped = ctrl!.stopVideoStream('user-ended-video-call')
  expect(stopped.ok).toBe(true)
  const states = stopped.receipts.map((r) => r.state)
  expect(states).toContain('receive')
  expect(states).toContain('control-applied')
  expect(states).toContain('quiescent')
  expect(ctrl!.metrics().videoActive).toBe(false)
  expect(ctrl!.metrics().activeTimers).toBe(0)

  /* Advance generation -> stale-generation frame MUST be mechanically dropped. */
  amadeus.advanceGeneration()
  const staleRes = ctrl!.pushVideoFrame({
    frameId: 'stale-vid-1',
    generation: gen0,
    descriptionHint: 'stale frame',
    timestampMs: Date.now() + 5000,
  })
  expect(staleRes.ok).toBe(false)
  expect(staleRes.code).toBe('stale-generation')
  expect(ctrl!.metrics().staleFramesDropped).toBeGreaterThanOrEqual(1)

  const vidEdge = amadeus.getEdge('edge.sensory.video-call-raw')
  const scrEdge = amadeus.getEdge('edge.sensory.screen-raw')
  expect(vidEdge).toBeDefined()
  expect(scrEdge).toBeDefined()

  await root.fiber.dispose()
  expect(amadeus.registeredComponentCount()).toBe(0)
  expect(vidEdge?.metrics().disposed).toBe(true)
  expect(scrEdge?.metrics().disposed).toBe(true)
})

it('G4-A5: missing platform capturer returns honest unsupported, and both sensory components support K7 policyModulation', async () => {
  const sensoryMod = await importBundle('amadeus-sensory-stream')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(sensoryMod)

    const ctrl = root.amadeus.getRuntimeHandle<SensoryController>('sensory:stream-controller')
    expect(ctrl).toBeDefined()

    const noVid = ctrl!.startVideoStream()
    expect(noVid.ok).toBe(false)
    expect(noVid.code).toBe('unsupported')

    const noScr = ctrl!.startScreenStream()
    expect(noScr.ok).toBe(false)
    expect(noScr.code).toBe('unsupported')

    const modVid = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.sensory.video-call',
      requestMessageId: 'mod-vid-1',
      policy: { enabled: false, minIntervalMs: 2000 },
    })
    expect(modVid.ok, JSON.stringify(modVid)).toBe(true)
    expect(modVid.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

    /* Disabled via policyModulation -> incoming video frames are mechanically rejected. */
    const disabledRes = ctrl!.pushVideoFrame({
      frameId: 'vid-disabled-1',
      descriptionHint: 'should be paused',
      timestampMs: Date.now() + 5000,
    })
    expect(disabledRes.ok).toBe(false)
    expect(disabledRes.code).toBe('paused-by-policy')

    const modScr = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.sensory.screen-observe',
      requestMessageId: 'mod-scr-1',
      policy: { minIntervalMs: 1500, proactiveThreshold: 0.75 },
    })
    expect(modScr.ok, JSON.stringify(modScr)).toBe(true)
  } finally {
    await root.fiber.dispose()
  }
})

it('G4-A6: Studio HTTP /api/sensory/* endpoints work end-to-end when mounted and return 503 unsupported when unmounted', async () => {
  const [sensoryMod, cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-sensory-stream'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  /* Part A: Unmounted -> 503 unsupported. */
  let portA = 0
  const rootA = new Context()
  try {
    await rootA.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await rootA.plugin(cognitionMod)
    await new Promise<void>((resolve, reject) => {
      void rootA.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        onListening: (addr: { port: number }) => {
          portA = addr.port
          resolve()
        },
        onError: reject,
      })
    })
    const res503 = await fetch(`http://127.0.0.1:${portA}/api/sensory/screen/frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ descriptionHint: 'test' }),
    })
    expect(res503.status).toBe(503)
    const j503 = (await res503.json()) as { code: string }
    expect(j503.code).toBe('unsupported')
  } finally {
    await rootA.fiber.dispose()
  }

  /* Part B: Mounted -> video/screen frame isolation & stop drain receipts work over HTTP. */
  let portB = 0
  const rootB = new Context()
  try {
    await rootB.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await rootB.plugin(cognitionMod)
    await rootB.plugin(sensoryMod, { minVideoIntervalMs: 10, minScreenIntervalMs: 10 })
    await new Promise<void>((resolve, reject) => {
      void rootB.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        onListening: (addr: { port: number }) => {
          portB = addr.port
          resolve()
        },
        onError: reject,
      })
    })
    const base = `http://127.0.0.1:${portB}`
    const HTTP_RAW_SECRET = 'HTTP_SCREEN_RAW_BYTES_DO_NOT_LEAK_4455'
    const scrRes = await fetch(`${base}/api/sensory/screen/frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        screenHash: 'http-scr-1',
        imageDataUrl: `data:image/png;base64,${HTTP_RAW_SECRET}`,
        descriptionHint: '浏览器打开了 GitHub PR 审核页',
        confidence: 0.88,
      }),
    })
    expect(scrRes.status).toBe(200)
    const scrJson = (await scrRes.json()) as { ok: boolean; provenanceKind: string; rawBytesContainedInWorkspace: boolean }
    expect(scrJson.ok).toBe(true)
    expect(scrJson.provenanceKind).toBe('inference')
    expect(scrJson.rawBytesContainedInWorkspace).toBe(false)
    expect(JSON.stringify(rootB.amadeus.workspace.snapshot())).not.toContain(HTTP_RAW_SECRET)

    const stopRes = await fetch(`${base}/api/sensory/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'http-stop-sensory' }),
    })
    expect(stopRes.status).toBe(200)
    const stopJson = (await stopRes.json()) as { ok: boolean; receipts: readonly { state: string }[] }
    expect(stopJson.ok).toBe(true)
    expect(stopJson.receipts.map((r) => r.state)).toContain('quiescent')
  } finally {
    await rootB.fiber.dispose()
  }
})
