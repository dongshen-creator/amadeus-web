import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const BUNDLE_ROOT = '<AMADEUS_REPO>\\bundles\\amadeus'
const EXTERNAL_ROOT = '<AMADEUS_STUDIO_ROOT>'

async function importFile(absPath: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(absPath).href)) as Record<string, unknown>
}

describe('016 Architecture Purification, Audio Arbitrator, Fun-ASR-Nano, Vision FPS, Pure-ZH Permissions & Transparent Desk-Pet', () => {
  it('C16-1: Unified @local/amadeus single plugin exports DSH subpath component modules via cordis:group, embeds compiled @amadeus/core, and keeps app/src/orchestration problem-agnostic', () => {
    const pkgPath = join(BUNDLE_ROOT, 'package.json')
    const patchPath = join(BUNDLE_ROOT, 'cordis.patch.yml')
    expect(existsSync(pkgPath)).toBe(true)
    expect(existsSync(patchPath)).toBe(true)

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      name: string
      exports: Record<string, string>
    }
    expect(pkg.name).toBe('@local/amadeus')

    const requiredSubpaths = [
      './core',
      './components/input/mic-in',
      './components/input/vad',
      './components/input/asr',
      './components/input/sensory-vision',
      './components/input/telemetry',
      './components/processing/cognition',
      './components/processing/turn-manager',
      './components/processing/session-orchestrator',
      './components/output/tts',
      './components/output/speaker',
      './components/output/avatar-live2d',
      './surfaces/gateway',
      './client',
    ]
    for (const sp of requiredSubpaths) {
      expect(pkg.exports[sp], `missing subpath export ${sp}`).toBeDefined()
      const resolved = join(BUNDLE_ROOT, pkg.exports[sp]!)
      expect(existsSync(resolved), `missing target file ${resolved}`).toBe(true)
    }

    const patchYml = readFileSync(patchPath, 'utf8')
    expect(patchYml).toContain('cordis:group')
    expect(patchYml).toContain('@local/amadeus/core')
    expect(patchYml).toContain('@local/amadeus/components/input/asr')
    expect(patchYml).toContain('@local/amadeus/components/output/speaker')
    expect(patchYml).toContain('@local/amadeus/surfaces/gateway')
    /* CRITICAL: DSH Web client loader requires a plugin row named after the package (@local/amadeus)
       to activate package.json dsh.client (sidebar.panellist + main + shell.overlay + settings). */
    expect(patchYml).toMatch(/name:\s*['"]@local\/amadeus['"]/)

    /* Execute bundles/amadeus/client.js directly in a simulated window.__ModuleLoader__ to prove
       id === '@local/amadeus' and sidebar.panellist + main slots register cleanly without throwing. */
    const bundleClientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
    let loadedMod: { id: string; factory: (req: (n: string) => unknown) => { apply: (ctx: unknown) => void } } | null = null
    const registeredSlots: Array<{ name: string; id?: string; key?: string; label?: () => string }> = []
    const fakeWindow = {
      __ModuleLoader__: {
        load(mod: typeof loadedMod) {
          loadedMod = mod
        },
      },
      addEventListener() {},
      removeEventListener() {},
      location: { protocol: 'http:', host: '127.0.0.1:18420', origin: 'http://127.0.0.1:18420' },
    }
    const runner = new Function('window', 'document', 'fetch', bundleClientSrc)
    runner(fakeWindow, { head: null, getElementById: () => null }, () => Promise.resolve({ ok: false, json: async () => ({}) }))
    expect(loadedMod).not.toBeNull()
    expect(loadedMod!.id).toBe('@local/amadeus')
    const pluginDef = loadedMod!.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (...args: unknown[]) => ({ args }),
          Fragment: 'Fragment',
          useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
          useEffect: () => {},
          useRef: (v: unknown) => ({ current: v }),
        }
      }
      return {}
    })
    const disposers: Array<() => void> = []
    pluginDef.apply({
      effect(fn: () => (() => void) | void) {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      },
      get: () => null,
      slots: {
        inject(_slot: string, fn: () => void) {
          fn()
        },
        register(opts: { name: string; id?: string; key?: string; label?: () => string }) {
          registeredSlots.push(opts)
          return () => {}
        },
      },
    })
    for (const d of disposers) d()
    const sidebarEntry = registeredSlots.find((s) => s.name === 'sidebar.panellist')
    expect(sidebarEntry).toBeDefined()
    expect(sidebarEntry!.id).toBe('amadeus-live-studio')
    expect(sidebarEntry!.label?.()).toBe('Amadeus')
    expect(registeredSlots.some((s) => s.name === 'main' && s.key === 'amadeus-live-studio')).toBe(true)
    expect(registeredSlots.some((s) => s.name === 'plugins.bundle.config' && s.id === '@local/amadeus')).toBe(true)

    /* Embedded @amadeus/core lib matches app/lib output */
    const appCore = readFileSync('<AMADEUS_REPO>\\app\\lib\\orchestration\\core-plugin.js', 'utf8')
    const embeddedCorePath = join(BUNDLE_ROOT, 'core', 'lib', 'orchestration', 'core-plugin.js')
    expect(existsSync(embeddedCorePath)).toBe(true)
    expect(readFileSync(embeddedCorePath, 'utf8')).toBe(appCore)

    /* Core orchestration source MUST stay 100% problem-agnostic */
    const coreDir = '<AMADEUS_REPO>\\app\\src\\orchestration'
    const coreFiles = readdirSync(coreDir).filter((f) => f.endsWith('.ts'))
    const forbiddenTokens = ['fun-asr-nano', 'pywebview', 'amadeus-desk-pet', 'cameraFps', 'screenFps']
    for (const f of coreFiles) {
      const content = readFileSync(join(coreDir, f), 'utf8')
      for (const tok of forbiddenTokens) {
        expect(content.includes(tok), `problem-specific token "${tok}" leaked into core ${f}`).toBe(false)
      }
    }
  })

  it('C16-2: Leased AudioArbitrator prevents dead-pet silence starvation, records full tts-pipeline telemetry, and client avoids generation drift & silent catches', async () => {
    const arbPath = join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'audio-arbitrator.js')
    expect(existsSync(arbPath)).toBe(true)
    const arbMod = await importFile(arbPath)
    const createAudioArbitrator = arbMod.createAudioArbitrator as (opts?: Record<string, unknown>) => {
      claim: (req: { clientId: string; role: string; force?: boolean; nowMs?: number }) => {
        ok: boolean
        audioOwnerClientId: string
        role: string
        reclaimedExpired: boolean
      }
      release: (clientId: string) => { ok: boolean; audioOwnerClientId: string | null }
      resolveOwner: (req?: { preferredClientId?: string; nowMs?: number }) => {
        audioOwnerClientId: string | null
        expiredCleared: boolean
      }
      recordStage: (entry: Record<string, unknown>) => void
      getDiagnostics: () => {
        audioOwnerClientId: string | null
        pipelineLog: Array<{ stage: string; utteranceId?: string; dropReason?: string }>
        stats: { enqueued: number; played: number; dropped: number }
      }
    }

    let fakeNow = 1_000_000
    const arb = createAudioArbitrator({ leaseTtlMs: 5000, now: () => fakeNow })

    /* 1. Pet claims audio ownership */
    const petClaim = arb.claim({ clientId: 'pet-1', role: 'pet', force: true })
    expect(petClaim.audioOwnerClientId).toBe('pet-1')

    /* 2. Pet dies without calling release -> after TTL expires, main UI MUST automatically reclaim instead of starving silently! */
    fakeNow += 6000
    const resolved = arb.resolveOwner({ preferredClientId: 'main-1' })
    expect(resolved.expiredCleared).toBe(true)
    expect(resolved.audioOwnerClientId).toBe('main-1')

    /* 3. Pipeline diagnostics capture full enqueue -> synthStart -> firstChunkMs -> playStart -> playEnd lifecycle */
    arb.recordStage({ stage: 'enqueue', utteranceId: 'u-1', index: 0, generation: 1 })
    arb.recordStage({ stage: 'synthStart', utteranceId: 'u-1', index: 0, generation: 1 })
    arb.recordStage({ stage: 'firstChunkMs', utteranceId: 'u-1', index: 0, ms: 145 })
    arb.recordStage({ stage: 'playStart', utteranceId: 'u-1', index: 0, clientId: 'main-1' })
    arb.recordStage({ stage: 'playEnd', utteranceId: 'u-1', index: 0, clientId: 'main-1' })

    const diag = arb.getDiagnostics()
    expect(diag.stats.enqueued).toBe(1)
    expect(diag.stats.played).toBe(1)
    expect(diag.stats.dropped).toBe(0)
    expect(diag.pipelineLog.map((e) => e.stage)).toEqual([
      'ownerExpired',
      'enqueue',
      'synthStart',
      'firstChunkMs',
      'playStart',
      'playEnd',
    ])

    /* 4. Client & Desk-Pet use monotonic workerRunId & stopEpoch + report tts-pipeline diagnostics */
    const clientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
    const petSrc = readFileSync(join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'pet.html'), 'utf8')
    expect(clientSrc).toContain('workerRunId')
    expect(clientSrc).toContain('/amadeus-studio/api/tts/diagnostics')
    expect(petSrc).toContain('workerRunId')
    expect(petSrc).toContain('/api/tts/diagnostics')
  })

  it('C16-3: Fun-ASR-Nano component exists in components/input/asr, targets ~/.dsh\\models\\fun-asr-nano (never in repo), and exposes /api/asr/status', async () => {
    const workerPyPath = join(BUNDLE_ROOT, 'components', 'input', 'asr', 'fun-asr-nano-worker.py')
    const runnerJsPath = join(BUNDLE_ROOT, 'components', 'input', 'asr', 'fun-asr-runner.js')
    expect(existsSync(workerPyPath)).toBe(true)
    expect(existsSync(runnerJsPath)).toBe(true)

    const workerSrc = readFileSync(workerPyPath, 'utf8')
    expect(workerSrc).toContain('Fun-ASR-Nano')
    expect(workerSrc).toContain('cuda')

    const runnerMod = await importFile(runnerJsPath)
    const resolveFunAsrModelDir = runnerMod.resolveFunAsrModelDir as () => string
    const modelDir = resolveFunAsrModelDir()
    expect(modelDir.toLowerCase()).toContain('fun-asr-nano')
    expect(modelDir.toLowerCase()).not.toContain('<AMADEUS_REPO>')

    /* Verify /api/asr/status route works on studio-bridge */
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c16-3-'))
    const studioMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'studio-bridge.js'))
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 25))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/asr/status`)
      expect(res.status).toBe(200)
      const json = (await res.json()) as {
        ok: boolean
        funAsrNano: { modelDir: string; available: boolean }
        activeProvider: string
      }
      expect(json.ok).toBe(true)
      expect(json.funAsrNano.modelDir.toLowerCase()).toContain('fun-asr-nano')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C16-4: Adjustable cameraFps & screenFps persist in settings, hot-modulate active capture interval via K7 without restart, and appear in Settings UI', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c16-4-'))
    const sensoryMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-sensory-stream', 'index.js'))
    const studioMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'studio-bridge.js'))
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(sensoryMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      await new Promise((r) => setTimeout(r, 25))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        videoCaptureFn: async () => ({
          ok: true,
          imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          width: 320,
          height: 240,
        }),
        screenCaptureFn: async () => ({
          ok: true,
          imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          width: 640,
          height: 360,
          screenHash: 'h-static',
        }),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Update cameraFps=2 (500ms) and screenFps=0.5 (2000ms) */
      const saveRes = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cameraFps: 2, screenFps: 0.5 }),
      })
      expect(saveRes.status).toBe(200)
      const saveJson = (await saveRes.json()) as {
        ok: boolean
        settings: { cameraFps: number; screenFps: number }
      }
      expect(saveJson.ok).toBe(true)
      expect(saveJson.settings.cameraFps).toBe(2)
      expect(saveJson.settings.screenFps).toBe(0.5)

      /* Start video using settings cameraFps (should compute 500ms), then hot-update cameraFps=1 -> 1000ms! */
      const startRes = await fetch(`${base}/api/sensory/video/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      const startJson = (await startRes.json()) as { ok: boolean; intervalMs: number }
      expect(startJson.ok).toBe(true)
      expect(startJson.intervalMs).toBe(500)

      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cameraFps: 1 }),
      })
      const diag = (await (await fetch(`${base}/api/sensory/diagnostics`)).json()) as {
        video: { intervalMs: number; fps: number }
        screen: { intervalMs: number; fps: number }
      }
      expect(diag.video.fps).toBe(1)
      expect(diag.video.intervalMs).toBe(1000)
      expect(diag.screen.fps).toBe(0.5)
      expect(diag.screen.intervalMs).toBe(2000)

      await fetch(`${base}/api/sensory/video/stop`, { method: 'POST', body: '{}' })

      const clientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
      expect(clientSrc).toContain('cameraFps')
      expect(clientSrc).toContain('screenFps')
      expect(clientSrc).toContain('摄像头识别帧率')
      expect(clientSrc).toContain('屏幕观察帧率')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C16-5: Permission control bar renders pure Chinese labels without English preset suffixes while keeping native preset IDs on wire', () => {
    const clientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
    expect(clientSrc).not.toContain('只读 (read-only)')
    expect(clientSrc).not.toContain('工作区可写 (workspace-write)')
    expect(clientSrc).not.toContain('完全访问 (danger-full-access)')
    expect(clientSrc).not.toContain('`${permLabelMap[opt.value]} (${opt.value})`')
    expect(clientSrc).toContain("'workspace-write': '工作区写入'")
    expect(clientSrc).toContain("'danger-full-access': '完全访问'")
    expect(clientSrc).toContain("'read-only': '只读'")
  })

  it('C16-6: Independent Desk-Pet host clears Windows 11 Mica backdrop (DWMWA_SYSTEMBACKDROP_TYPE=1), enables host-level layered transparency + transparent WebView2, and keeps transparent WebGL', () => {
    const petPyPath = join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'amadeus-desk-pet.py')
    const petHtmlPath = join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'pet.html')
    expect(existsSync(petPyPath)).toBe(true)
    expect(existsSync(petHtmlPath)).toBe(true)

    const pySrc = readFileSync(petPyPath, 'utf8')
    expect(pySrc).toContain('DWMWA_SYSTEMBACKDROP_TYPE')
    expect(pySrc).toContain('DWMSBT_NONE')
    expect(pySrc).toContain('SetLayeredWindowAttributes')
    expect(pySrc).toContain('WS_EX_LAYERED')
    expect(pySrc).toContain('DefaultBackgroundColor')
    expect(pySrc).toContain('get_transparency_diagnostics')

    const htmlSrc = readFileSync(petHtmlPath, 'utf8')
    expect(htmlSrc).toContain('backgroundAlpha: 0')
    expect(htmlSrc).toContain('premultipliedAlpha: true')
  })

  it('C16-7: Hotfix regression guard — session-orchestrator compiles cleanly in mountTopology, Fun-ASR enforces UTF-8/ensure_ascii, Desk-Pet never recreates WinForms handle, and client surfaces SSE errors', async () => {
    /* 1. Verify ALL unified @local/amadeus components (including session-orchestrator) compile cleanly inside K4 foreground topology */
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c16-7-'))
    const studioMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'studio-bridge.js'))
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      const modPaths = [
        join(BUNDLE_ROOT, 'components', 'input', 'mic-in', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'input', 'vad', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'input', 'asr', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'input', 'telemetry', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'processing', 'cognition', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'processing', 'turn-manager', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'processing', 'session-orchestrator', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'output', 'tts', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'index.js'),
        join(BUNDLE_ROOT, 'components', 'output', 'avatar-live2d', 'index.js'),
      ]
      for (const mp of modPaths) {
        const mod = await importFile(mp)
        root.plugin(mod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      }
      await new Promise((r) => setTimeout(r, 40))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const mountRes = amadeus.mountTopology({
        topologyId: 'k4.foreground.duplex',
        label: 'C16-7 Foreground Duplex Check',
        constraints: {
          goalId: 'goal-c16-7-fg',
          targetPipelineId: 'k4.foreground.duplex',
          targetVersion: '1.0.0',
          requiredInputEventType: 'evt.voice.transcript',
          requiredOutputScope: 'local-audio',
          preferredInputCapabilityId: 'cap.studio.turn-in',
          preferredOutputCapabilityId: 'cap.studio.sse-out',
          requiredCapabilities: ['cap.cognition.speech-composer'],
          createdBy: 'config',
        },
      })
      expect(
        mountRes.ok,
        `mountTopology failed: ${JSON.stringify(mountRes.assembled && !mountRes.assembled.ok ? mountRes.assembled.compileReasons : mountRes)}`
      ).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }

    /* 2. Fun-ASR Windows UTF-8 / ASCII-safe JSON / GPU warmup guards */
    const runnerSrc = readFileSync(join(BUNDLE_ROOT, 'components', 'input', 'asr', 'fun-asr-runner.js'), 'utf8')
    expect(runnerSrc).toContain("PYTHONUTF8: '1'")
    expect(runnerSrc).toContain("PYTHONIOENCODING: 'utf-8'")
    const workerSrc = readFileSync(join(BUNDLE_ROOT, 'components', 'input', 'asr', 'fun-asr-nano-worker.py'), 'utf8')
    expect(workerSrc).toContain('ensure_ascii=True')
    expect(workerSrc).toContain('warmupMs')

    /* 3. Desk-Pet never mutates ShowInTaskbar (avoids WinForms RecreateHandle -> WebView2 E_ABORT) */
    const petPySrc = readFileSync(join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'amadeus-desk-pet.py'), 'utf8')
    expect(petPySrc).not.toContain('ShowInTaskbar = False')
    expect(petPySrc).toContain('apply_layered=True')

    /* 4. Main UI client surfaces SSE error events instead of silently dropping them */
    const clientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
    expect(clientSrc).toContain("evName === 'error'")
  })
})
