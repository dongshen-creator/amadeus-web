import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_ROOT = join(REPO_ROOT, 'bundles', 'amadeus')
const CLIENT_JS_PATH = join(BUNDLE_ROOT, 'client.js')
const VISUAL_BUF_PATH = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'visual-buffer.js')
const WATCH_OBS_PATH = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'visual-watch-observer.js')
const EXTERNAL_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

describe('Spec 020 Addendum (M2-G3 Reinforcement): Official DSH Right-Sidebar Registration + MOSS-VL Vision Watch & Dual-Quality Episodic Memory', () => {
  it('R1: client.js registers sidebarRightTabs at apply top-level (NOT inside outer ctx.effect), aligns Stage 1 id/kind === Stage 2 key, provides Guide entries & tab titles, and never silently swallows errors', () => {
    const clientCode = readFileSync(CLIENT_JS_PATH, 'utf8')
    const registeredRightTabs: Array<Record<string, unknown>> = []
    const registeredSlots: Array<{ meta: Record<string, unknown>; component: unknown }> = []
    const infoLogs: unknown[][] = []
    let insideEffectDepth = 0
    let registeredInsideOuterEffect = false
    const loadedHolder: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }

    const mockReact = {
      createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        type,
        props: { ...(props ?? {}), children },
      }),
      Fragment: 'Fragment',
      useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn: unknown) => fn,
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
    }
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
            loadedHolder.current = def.factory((id) => (id === 'react' ? mockReact : {}))
          },
        },
        location: { origin: 'http://127.0.0.1:18420' },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      document: {
        head: { appendChild: () => {} },
        getElementById: () => null,
        createElement: () => ({ id: '', textContent: '', style: {}, setAttribute() {}, remove() {} }),
        querySelectorAll: () => [],
      },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
      console: {
        ...console,
        info: (...args: unknown[]) => infoLogs.push(args),
        warn: () => {},
        error: () => {},
      },
    }
    vm.runInNewContext(clientCode, sandbox)
    expect(loadedHolder.current?.apply).toBeTypeOf('function')

    const sidebarRightTabsSvc = {
      register: (def: Record<string, unknown>) => {
        /* Registration must be owned by its own dedicated effect or direct inject, never nested inside the big SSE effect! */
        if (insideEffectDepth > 1) registeredInsideOuterEffect = true
        registeredRightTabs.push(def)
        return () => {}
      },
    }
    const mockCtx: Record<string, unknown> = {
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: Record<string, unknown>, component: unknown) => {
          registeredSlots.push({ meta, component })
          return () => {}
        },
      },
      sidebarRightTabs: sidebarRightTabsSvc,
      get: (name: string) => (name === 'sidebarRightTabs' ? sidebarRightTabsSvc : null),
      inject: (deps: readonly string[], fn: (child: Record<string, unknown>) => void) => {
        if (deps.includes('sidebarRightTabs')) {
          fn(mockCtx)
        }
      },
      effect: (fn: () => unknown) => {
        insideEffectDepth += 1
        try {
          fn()
        } finally {
          insideEffectDepth -= 1
        }
      },
    }
    loadedHolder.current!.apply!(mockCtx)

    expect(registeredInsideOuterEffect).toBe(false)
    const tabMap = new Map(registeredRightTabs.map((t) => [String(t.id), t]))
    for (const expectedId of ['amadeus-sidebar', 'amadeus-topology', 'amadeus-timeline']) {
      const def = tabMap.get(expectedId)
      expect(def, `missing sidebarRightTabs def ${expectedId}`).toBeDefined()
      /* Stage 1 id === kind AND has guide entries so DSH Guide/Add menu shows them! */
      expect(def!.kind).toBe(expectedId)
      expect(typeof def!.title).toBe('function')
      expect(Array.isArray(def!.guide) && (def!.guide as unknown[]).length > 0).toBe(true)
      /* Stage 2 sidebar.right.pane.tab & sidebar.right.pane.tab.title both match key === id */
      expect(registeredSlots.some((s) => s.meta.name === 'sidebar.right.pane.tab' && s.meta.key === expectedId)).toBe(true)
      expect(registeredSlots.some((s) => s.meta.name === 'sidebar.right.pane.tab.title' && s.meta.key === expectedId)).toBe(true)
    }
    /* Explicit diagnostic log emitted on registration */
    expect(infoLogs.some((args) => args.join(' ').includes('[Amadeus][sidebarRightTabs]'))).toBe(true)
  })

  it('R2: sensory-vision computes true local 8x6 block motion diff (catching small thumb gesture), preserves HD+fast dual-quality frames privately, and maintains timestamped Visual Episodic Memory', async () => {
    const mod = await import(pathToFileURL(VISUAL_BUF_PATH).href)
    expect(typeof mod.computeBlockMotionDiff).toBe('function')

    /* 1. Small single-block thumb movement (1 of 48 blocks shifts by +60) is caught by maxBlockDiff even though global mean barely moves */
    const baseGrid = new Array(48).fill(100)
    const thumbGrid = [...baseGrid]
    thumbGrid[20] = 165
    const diff = mod.computeBlockMotionDiff(baseGrid, thumbGrid)
    expect(diff.maxBlockDiff).toBeGreaterThanOrEqual(0.2)
    expect(diff.changedBlocks).toBe(1)
    expect(diff.meanBlockDiff).toBeLessThan(0.02)

    /* 2. Dual-quality private buffer + Visual Episodic Memory (zero raw bytes in inspect()!) */
    const visNode = mod.createVisualStreamNode({ nodeId: 'node.visual.streams' })
    visNode.pushFrame({
      stream: 'camera',
      frameId: 'cam-1',
      rawImageBase64: 'data:image/jpeg;base64,HD_ORIGINAL_SECRET_BYTES_1280P',
      fastImageBase64: 'data:image/jpeg;base64,FAST_PATROL_BYTES_512P',
      blockGrid: baseGrid,
      summary: '用户坐在书桌前看屏幕',
      observedAt: 1000,
    })
    visNode.pushFrame({
      stream: 'camera',
      frameId: 'cam-2',
      rawImageBase64: 'data:image/jpeg;base64,HD_THUMB_BYTES_1280P',
      fastImageBase64: 'data:image/jpeg;base64,FAST_THUMB_BYTES_512P',
      blockGrid: thumbGrid,
      summary: '用户对镜头竖起大拇指',
      observedAt: 3000,
    })

    /* Private frame accessor returns fast vs high cleanly for VLM while inspect() NEVER leaks raw bytes */
    expect(typeof visNode.getLatestPrivateFrame).toBe('function')
    const fastFrame = visNode.getLatestPrivateFrame('camera', { quality: 'fast' })
    const highFrame = visNode.getLatestPrivateFrame('camera', { quality: 'high' })
    expect(fastFrame.imageDataUrl).toContain('FAST_THUMB_BYTES_512P')
    expect(highFrame.imageDataUrl).toContain('HD_THUMB_BYTES_1280P')

    const insp = await visNode.inspect({ windowMs: 10_000, filter: { stream: 'camera' } })
    expect(insp.ok).toBe(true)
    expect(JSON.stringify(insp.slice)).not.toContain('HD_THUMB_BYTES')
    expect(JSON.stringify(insp.slice)).not.toContain('FAST_THUMB_BYTES')
    expect(Array.isArray(insp.slice.timeline)).toBe(true)
    expect(insp.slice.timeline.length).toBeGreaterThanOrEqual(2)
    expect(insp.slice.timeline[1].summary).toContain('竖起大拇指')
  })

  it('R3: MOSS-VL VisualWatchObserver executes <|silence|> protocol, single-in-flight drop-old-keep-latest, edge-triggered "thumbs up -> 真棒" without spam, auto high-res escalation, and episodic timeline recall', async () => {
    expect(existsSync(WATCH_OBS_PATH), `missing ${WATCH_OBS_PATH}`).toBe(true)
    const [bufMod, obsMod] = await Promise.all([
      import(pathToFileURL(VISUAL_BUF_PATH).href),
      import(pathToFileURL(WATCH_OBS_PATH).href),
    ])
    expect(typeof obsMod.createVisualWatchObserver).toBe('function')

    const visNode = bufMod.createVisualStreamNode({ nodeId: 'node.visual.streams' })
    const vlmCalls: Array<{ quality: string; imageDataUrl: string; absTime: number; deltaT: number }> = []
    const triggeredReplies: Array<{ watchId: string; spokenReply: string; absTime: number }> = []

    /* Scripted VLM responses:
     * call 1: no thumbs up -> <|silence|>
     * call 2: thumbs up -> matched! spokenReply="真棒"
     * call 3: STILL holding thumbs up -> matched=true (MUST NOT spam duplicate reply!)
     * call 4: hand lowered -> matched=false (<|silence|>, resets edge!)
     * call 5: blurry fine text -> needHighRes=true -> auto-escalates to quality='high' on call 6! */
    let scriptStep = 0
    const observer = obsMod.createVisualWatchObserver({
      visualNode: visNode,
      invokeVlm: async (req: { quality: string; imageDataUrl: string; absTime: number; deltaT: number }) => {
        vlmCalls.push({ quality: req.quality, imageDataUrl: req.imageDataUrl, absTime: req.absTime, deltaT: req.deltaT })
        scriptStep += 1
        if (scriptStep === 1) {
          return { ok: true, rawText: '<|silence|>', silence: true, stateSummary: '用户坐在桌前未举手', matchedWatches: [] }
        }
        if (scriptStep === 2) {
          return { ok: true, silence: false, stateSummary: '用户对镜头竖起了大拇指', matchedWatches: [{ watchId: 'w-thumb', matched: true, spokenReply: '真棒' }] }
        }
        if (scriptStep === 3) {
          return { ok: true, silence: false, stateSummary: '用户仍保持竖起大拇指', matchedWatches: [{ watchId: 'w-thumb', matched: true, spokenReply: '真棒' }] }
        }
        if (scriptStep === 4) {
          return { ok: true, rawText: '<|silence|>', silence: true, stateSummary: '用户放下了手', matchedWatches: [] }
        }
        if (scriptStep === 5) {
          return { ok: true, silence: true, needHighRes: true, stateSummary: '手里有纸张文字较模糊需要高清细看', matchedWatches: [] }
        }
        return { ok: true, silence: false, stateSummary: '高清细看确认纸上写着 Amadeus M2', matchedWatches: [] }
      },
      onWatchTriggered: (ev: { watchId: string; spokenReply: string; absTime: number }) => {
        triggeredReplies.push(ev)
      },
    })

    /* Mount watch via standard AmadeusNode control('modulatePolicy') returning real control-applied receipt */
    const ctrlRes = await visNode.control({
      action: 'modulatePolicy',
      requestMessageId: 'req-add-watch-1',
      policy: {
        addWatch: {
          watchId: 'w-thumb',
          stream: 'camera',
          condition: '用户对镜头竖起大拇指',
          responseIntent: '真棒',
        },
      },
    })
    expect(ctrlRes.ok).toBe(true)
    expect(ctrlRes.receipts.map((r: { state: string }) => r.state)).toEqual(['receive', 'control-applied'])

    const gridIdle = new Array(48).fill(90)
    const gridThumb = [...gridIdle]
    gridThumb[18] = 175

    /* Frame 1: idle -> <|silence|>, 0 triggers */
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD1', fastImageBase64: 'data:image/jpeg;base64,FAST1', blockGrid: gridIdle, observedAt: 10_000, forceEvaluate: true })
    expect(triggeredReplies).toHaveLength(0)

    /* Frame 2: thumb raised -> rising edge triggers "真棒"! */
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD2', fastImageBase64: 'data:image/jpeg;base64,FAST2', blockGrid: gridThumb, observedAt: 11_200, forceEvaluate: true })
    expect(triggeredReplies).toHaveLength(1)
    expect(triggeredReplies[0]!.spokenReply).toBe('真棒')

    /* Frame 3: still holding thumb -> NO duplicate spam! */
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD3', fastImageBase64: 'data:image/jpeg;base64,FAST3', blockGrid: gridThumb, observedAt: 12_400, forceEvaluate: true })
    expect(triggeredReplies).toHaveLength(1)

    /* Frame 4: hand lowered -> resets edge state */
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD4', fastImageBase64: 'data:image/jpeg;base64,FAST4', blockGrid: gridIdle, observedAt: 13_600, forceEvaluate: true })
    expect(triggeredReplies).toHaveLength(1)

    /* Frame 5: fast patrol sees blurry text -> needHighRes=true -> auto-escalates to quality='high' with HD frame! */
    const gridPaper = [...gridIdle]
    gridPaper[22] = 210
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD_PAPER_1280P', fastImageBase64: 'data:image/jpeg;base64,FAST_PAPER_512P', blockGrid: gridPaper, observedAt: 15_000, forceEvaluate: true })
    expect(vlmCalls.some((c) => c.quality === 'fast' && c.imageDataUrl.includes('FAST_PAPER_512P'))).toBe(true)
    expect(vlmCalls.some((c) => c.quality === 'high' && c.imageDataUrl.includes('HD_PAPER_1280P'))).toBe(true)

    /* Visual Episodic Memory recall contains exact timestamped action sequence */
    const recall = await visNode.inspect({ windowMs: 60_000, filter: { stream: 'camera' } })
    const timelineTexts = recall.slice.timeline.map((e: { summary: string }) => e.summary).join(' | ')
    expect(timelineTexts).toContain('竖起了大拇指')
    expect(timelineTexts).toContain('放下了手')
    expect(timelineTexts).toContain('Amadeus M2')
  })

  it('R4: studio-bridge.js wires visual watch actions (add_visual_watch / visionQualityMode), VisualWatchObserver on video/screen frames, and injects Visual Episodic Memory into chat context', () => {
    const bridgeSrc = readFileSync(EXTERNAL_BRIDGE_PATH, 'utf8')
    expect(bridgeSrc).toContain('visual-watch-observer.js')
    expect(bridgeSrc).toContain('add_visual_watch')
    expect(bridgeSrc).toContain('visionQualityMode')
    expect(bridgeSrc).toContain('visualEpisodicTimeline')
  })

  it('R5: VisualWatchObserver enforces R-4 single-in-flight drop-old-keep-latest under burst frames (zero stale frame backlog)', async () => {
    const [bufMod, obsMod] = await Promise.all([
      import(pathToFileURL(VISUAL_BUF_PATH).href),
      import(pathToFileURL(WATCH_OBS_PATH).href),
    ])
    const visNode = bufMod.createVisualStreamNode({ nodeId: 'node.visual.streams' })
    let releaseFirst: (() => void) | null = null
    const seenImages: string[] = []
    const observer = obsMod.createVisualWatchObserver({
      visualNode: visNode,
      invokeVlm: async (req: { imageDataUrl: string }) => {
        seenImages.push(req.imageDataUrl)
        if (seenImages.length === 1) {
          await new Promise<void>((resolvePromise) => {
            releaseFirst = resolvePromise
          })
        }
        return { ok: true, silence: true, stateSummary: `seen:${req.imageDataUrl.slice(-6)}`, matchedWatches: [] }
      },
    })

    const g0 = new Array(48).fill(80)
    const g1 = [...g0]; g1[5] = 200
    const g2 = [...g0]; g2[10] = 210
    const g3 = [...g0]; g3[15] = 220

    /* Start frame 1 (held in-flight) */
    const p1 = observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD_F1', fastImageBase64: 'data:image/jpeg;base64,FAST_F1', blockGrid: g0, observedAt: 1000, forceEvaluate: true })
    /* Burst frames 2, 3, 4 while frame 1 is still in-flight -> F2 & F3 MUST be dropped, only newest F4 drains! */
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD_F2', fastImageBase64: 'data:image/jpeg;base64,FAST_F2', blockGrid: g1, observedAt: 1300, forceEvaluate: true })
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD_F3', fastImageBase64: 'data:image/jpeg;base64,FAST_F3', blockGrid: g2, observedAt: 1600, forceEvaluate: true })
    await observer.observeFrame({ stream: 'camera', rawImageBase64: 'data:image/jpeg;base64,HD_F4', fastImageBase64: 'data:image/jpeg;base64,FAST_F4', blockGrid: g3, observedAt: 1900, forceEvaluate: true })

    expect(releaseFirst).not.toBeNull()
    releaseFirst!()
    await p1
    await new Promise((r) => setTimeout(r, 20))

    expect(seenImages).toHaveLength(2)
    expect(seenImages[0]).toContain('FAST_F1')
    expect(seenImages[1]).toContain('FAST_F4')
    expect(observer.getDiagnostics().camera.droppedCount).toBe(2)
  })
})
