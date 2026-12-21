import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const CORE_INDEX_PATH = resolve(REPO_ROOT, 'bundles/amadeus/core/index.js')
const BUNDLE_CLIENT_PATH = resolve(REPO_ROOT, 'bundles/amadeus/client.js')
const SKILL_MD_PATH = resolve(REPO_ROOT, 'bundles/amadeus/skills/amadeus-architecture/SKILL.md')
const EXTERNAL_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const BRIDGE_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-live-studio/studio-bridge.js'
const TURN_MOD_URL = 'file:///<AMADEUS_REPO>/bundles/amadeus/components/processing/turn-manager/index.js'
const SENSORY_MOD_URL = 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/index.js'
const COGNITION_MOD_URL = 'file:///<AMADEUS_REPO>/bundles/amadeus/components/processing/cognition/index.js'

const TINY_JPEG_1 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='
const TINY_JPEG_2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function createTestBridge({
  describeImpl,
  invokeModelImpl,
  streamModelImpl,
  dispatchDshTaskImpl,
  listDshModelsImpl,
  bridgeOpts = {},
  initialSettings = {},
}: {
  describeImpl: (req: { provider?: string; model?: string; promptText?: string; prompt?: string; imageBuffer?: Buffer }) => Promise<{ ok: boolean; value?: { text: string; interrupted?: boolean } }>
  invokeModelImpl?: (req: { system?: string; userText?: string }) => Promise<{ ok: boolean; value?: { text: string; interrupted?: boolean } }>
  streamModelImpl?: (req: { system?: string; userText?: string; messages?: Array<{ content?: string }> }, onDelta?: (d: string) => void) => Promise<{ ok: boolean; value?: { text: string; interrupted?: boolean } }>
  dispatchDshTaskImpl?: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
  listDshModelsImpl?: () => Promise<Array<{ provider: string; providerName?: string; model: string; modelName?: string; supportsImage?: boolean }>>
  bridgeOpts?: Record<string, unknown>
  initialSettings?: Record<string, unknown>
}) {
  const [{ createStudioBridge }, turnMod, sensoryMod, cogMod] = await Promise.all([
    import(BRIDGE_URL),
    import(TURN_MOD_URL),
    import(SENSORY_MOD_URL),
    import(COGNITION_MOD_URL),
  ])
  const tmpDir = join(tmpdir(), `amadeus-a12afix-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
  mkdirSync(tmpDir, { recursive: true })
  const root = new Context()
  root.plugin(AmadeusOrchestrationService, {})
  root.plugin(turnMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, { cooldownMs: 0, minSalience: 0.5 })
  root.plugin(sensoryMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
  root.plugin(cogMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
  await delay(30)
  const amadeus = root.get('amadeus') as AmadeusOrchestrationService
  const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
  fakeAmadeus.describeDshImage = describeImpl
  fakeAmadeus.listDshModels =
    listDshModelsImpl ||
    (async () => [
      { provider: 'mock-prov', providerName: 'Mock', model: 'mock-flash', modelName: 'Mock Flash', supportsImage: true },
    ])
  fakeAmadeus.listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main Workspace', path: process.cwd() }]
  fakeAmadeus.listDshSessions = () => []
  fakeAmadeus.invokeDshModel =
    invokeModelImpl ||
    (async () => ({
      ok: true,
      value: { text: JSON.stringify({ needsAction: false, actions: [], spokenText: '' }), interrupted: false },
    }))
  const streamFn =
    streamModelImpl ||
    (async (_req: unknown, onDelta?: (d: string) => void) => {
      const txt = '好的，我已经收到了。'
      if (typeof onDelta === 'function') onDelta(txt)
      return { ok: true, value: { text: txt, interrupted: false } }
    })
  const rawSvc = amadeus as unknown as {
    core?: Record<string, unknown>
    streamDshModel?: unknown
    streamDshMultimodalModel?: unknown
  }
  rawSvc.streamDshModel = streamFn
  rawSvc.streamDshMultimodalModel = streamFn
  if (rawSvc.core) {
    rawSvc.core.streamDshModel = streamFn
    rawSvc.core.streamDshMultimodalModel = streamFn
  }
  fakeAmadeus.streamDshModel = streamFn
  fakeAmadeus.streamDshMultimodalModel = streamFn
  if (dispatchDshTaskImpl) {
    fakeAmadeus.dispatchDshTask = dispatchDshTaskImpl
  }

  const bridge = await createStudioBridge({
    amadeus: fakeAmadeus,
    chatLedgerPath: join(tmpDir, 'chat-ledger.json'),
    settingsPath: join(tmpDir, 'settings.json'),
    knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
    storedWorkPath: join(tmpDir, 'work.json'),
    proactiveVisionCooldownMs: 10,
    enableBackgroundLoops: false,
    retryBackoffMs: [20, 40],
    ...bridgeOpts,
    initialSettings: {
      voiceOutputMode: 'text',
      muteSpeech: false,
      bilingualSubtitle: false,
      proactiveEnabled: true,
      dshProvider: 'mock-prov',
      dshModel: 'mock-flash',
      ...initialSettings,
    },
  })
  const addr = await bridge.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${addr.port}`

  const proactiveEvents: Array<Record<string, unknown>> = []
  const sseAc = new AbortController()
  await new Promise<void>((resolveReady) => {
    fetch(`${base}/api/events`, { signal: sseAc.signal })
      .then(async (res) => {
        resolveReady()
        const reader = res.body?.getReader()
        if (!reader) return
        const dec = new TextDecoder()
        let buf = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const parts = buf.split('\n\n')
          buf = parts.pop() || ''
          for (const part of parts) {
            if (part.includes('event: proactive_speech')) {
              const line = part.split('\n').find((l) => l.startsWith('data:'))
              if (line) {
                try {
                  proactiveEvents.push(JSON.parse(line.slice(5).trim()))
                } catch {}
              }
            }
          }
        }
      })
      .catch(() => resolveReady())
  })
  await delay(60)

  return {
    base,
    amadeus,
    proactiveEvents,
    async close() {
      sseAc.abort()
      await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

describe('Route A · Phase A-1.2a Fix & Hardening: Pure Vision + Standing Intentions + Unified Main Brain + Resilient Dispatch + Anti-Truncation Memory', () => {
  it('A12afix-T1 (Pure Sensory + standingIntentions + Unified Main Brain without 480-token fake brain): visual node & VLM prompt NEVER contain business tasks ("上TH发"), standingIntentions lives in GlobalWorkspace side, and rising edge triggers immediate feedback + real DSH session dispatch through unified main pipeline', async () => {
    const bridgeSrc = readFileSync(EXTERNAL_BRIDGE_PATH, 'utf8')
    expect(bridgeSrc).not.toContain('const runPerceptionCognitiveTurn =')
    expect(readFileSync(CORE_INDEX_PATH, 'utf8')).not.toContain('registerAmadeusArchitectureSkill')
    expect(readFileSync(BUNDLE_CLIENT_PATH, 'utf8')).not.toContain('AmadeusComfyCanvas')
    expect(existsSync(SKILL_MD_PATH)).toBe(true)

    const vlmPrompts: string[] = []
    const dispatchedTasks: Array<Record<string, unknown>> = []
    const ctx = await createTestBridge({
      describeImpl: async (req) => {
        vlmPrompts.push(String(req?.prompt || ''))
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              silence: false,
              salience: 'notable',
              stateSummary: '用户对摄像头竖起了大拇指',
              matchedWatches: [{ watchId: 'w-th', matched: true, evidence: '右手竖起大拇指' }],
            }),
            interrupted: false,
          },
        }
      },
      invokeModelImpl: async (req) => {
        const userStr = String(req?.userText || '')
        if (userStr.includes('上TH发')) {
          return {
            ok: true,
            value: {
              text: JSON.stringify({
                needsAction: true,
                reason: '视觉命中前瞻承诺：立刻派发 DSH 会话上 TH 发帖并口头反馈',
                spokenReply: '看到你竖大拇指了，我这就去上 TH 发“天啊”！',
                actions: [
                  {
                    action: 'create-session',
                    title: '上TH发帖：天啊',
                    prompt: '请使用浏览器/工具前往 TH 发送一条“天啊”，完成后汇报。',
                  },
                ],
              }),
              interrupted: false,
            },
          }
        }
        return { ok: true, value: { text: JSON.stringify({ needsAction: false, actions: [] }), interrupted: false } }
      },
      dispatchDshTaskImpl: async (req) => {
        dispatchedTasks.push(req)
        return {
          ok: true,
          value: { sessionId: 'sess-th-1', taskId: 'task-th-1', workspaceId: 'ws-main', workspaceTitle: 'Main', status: 'running' },
        }
      },
    })
    try {
      const addRes = await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          watchId: 'w-th',
          stream: 'camera',
          condition: '用户竖起大拇指',
          intentionText: '上TH发“天啊”并告诉我',
        }),
      })
      expect(addRes.status).toBe(200)

      /* 1. Visual node inspect() MUST be pure vision — ZERO business task text! */
      const inspRes = (await fetch(`${ctx.base}/api/nodes/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeId: 'node.visual.streams' }),
      }).then((r) => r.json())) as Record<string, unknown>
      const inspStr = JSON.stringify(inspRes)
      expect(inspStr).toContain('用户竖起大拇指')
      expect(inspStr).not.toContain('上TH发')
      expect(inspStr).not.toContain('天啊')

      /* 2. standingIntentions MUST live on GlobalWorkspace / state side */
      const stBefore = (await fetch(`${ctx.base}/api/state`).then((r) => r.json())) as {
        standingIntentions?: Array<{ watchId: string; intentionText: string }>
      }
      expect((stBefore.standingIntentions || []).some((x) => x.watchId === 'w-th' && x.intentionText.includes('上TH发'))).toBe(true)

      /* 3. Push rising-edge camera frame -> VLM prompt has ZERO business task, yet unified main brain speaks AND dispatches real DSH session! */
      await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_1, width: 640, height: 480, screenHash: 'th-thumb-1', forceAnalyze: true }),
      })
      await delay(250)

      expect(vlmPrompts.length).toBeGreaterThanOrEqual(1)
      expect(vlmPrompts.join('\n')).not.toContain('上TH发')
      expect(vlmPrompts.join('\n')).not.toContain('天啊')
      expect(ctx.proactiveEvents.length).toBeGreaterThanOrEqual(1)
      expect(dispatchedTasks.length).toBe(1)
      expect(String(dispatchedTasks[0]?.prompt || '')).toContain('TH')
    } finally {
      await ctx.close()
    }
  })

  it('A12afix-T2 (Gate Anti-Stuck Self-Heal): stale foregroundPlaybackActive=true automatically self-heals after timeout and releases deferred perception instead of silently evaporating', async () => {
    const ctx = await createTestBridge({
      bridgeOpts: { stalePlaybackTimeoutMs: 120 },
      describeImpl: async () => ({
        ok: true,
        value: {
          text: JSON.stringify({
            silence: false,
            salience: 'notable',
            stateSummary: '用户举手示意',
            matchedWatches: [{ watchId: 'w-heal', matched: true, evidence: '手部举起' }],
          }),
          interrupted: false,
        },
      }),
      invokeModelImpl: async () => ({
        ok: true,
        value: {
          text: JSON.stringify({
            needsAction: false,
            spokenReply: '看到你举手啦，已经自愈放行！',
            actions: [],
          }),
          interrupted: false,
        },
      }),
    })
    try {
      await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchId: 'w-heal', stream: 'camera', condition: '用户举手', intentionText: '看到后回应我' }),
      })
      /* Simulate stuck foregroundPlaybackActive=true with NO subsequent speaking:false ever sent */
      await fetch(`${ctx.base}/api/playback/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ utteranceId: 'stuck-utt', speaking: true, playedText: '卡住', fullText: '卡住未复位' }),
      })
      await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_1, width: 640, height: 480, screenHash: 'heal-1', forceAnalyze: true }),
      })
      /* Wait past stalePlaybackTimeoutMs (120ms) + drain poll -> MUST auto-heal and speak! */
      await delay(480)
      expect(ctx.proactiveEvents.length).toBeGreaterThanOrEqual(1)
    } finally {
      await ctx.close()
    }
  })

  it('A12afix-T3 (Resilient Task Dispatch: Bounded 2-Retry Auto-Heal + Always-Visible Failure): transient dispatch failure auto-retries and succeeds without user nagging; 3 consecutive failures stay visibly projected as failed with explicit error reason', async () => {
    let attempts = 0
    let failAll = false
    const ctx = await createTestBridge({
      describeImpl: async () => ({ ok: true, value: { text: '<|silence|>', interrupted: false } }),
      invokeModelImpl: async () => ({
        ok: true,
        value: {
          text: JSON.stringify({
            needsAction: true,
            reason: '派发后台任务',
            actions: [{ action: 'create-session', title: '测试自愈派发', prompt: '执行后台检查' }],
          }),
          interrupted: false,
        },
      }),
      dispatchDshTaskImpl: async () => {
        attempts += 1
        if (failAll) {
          return { ok: false, code: 'upstream-503', message: '503 Service Temporarily Unavailable' }
        }
        if (attempts === 1) {
          throw new Error('ECONNRESET transient socket drop')
        }
        return {
          ok: true,
          value: { sessionId: 'sess-retry-ok', taskId: 'task-retry-ok', workspaceId: 'ws-main', workspaceTitle: 'Main', status: 'running' },
        }
      },
    })
    try {
      /* Part 1: Attempt 1 throws transient error -> automatic retry succeeds on Attempt 2! */
      const res1 = await fetch(`${ctx.base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '帮我新建一个后台任务检查仓库' }),
      })
      expect(res1.status).toBe(200)
      const sse1 = await res1.text()
      expect(attempts).toBe(2)
      expect(sse1).toContain('sess-retry-ok')

      /* Part 2: 3 consecutive failures -> visibly projected in state as failed (NEVER vanishes!) */
      failAll = true
      attempts = 0
      const res2 = await fetch(`${ctx.base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '再帮我派发一次后台检查' }),
      })
      expect(res2.status).toBe(200)
      await res2.text()
      expect(attempts).toBe(3)

      const stAfter = (await fetch(`${ctx.base}/api/state`).then((r) => r.json())) as {
        recentDispatchAttempts?: Array<{ status: string; error?: string; title?: string }>
      }
      const failedEntry = (stAfter.recentDispatchAttempts || []).find((x) => x.status === 'failed')
      expect(failedEntry).toBeDefined()
      expect(String(failedEntry?.error || '')).toContain('503')
    } finally {
      await ctx.close()
    }
  })

  it('A12afix-T4 (Anti-Truncation Visual Episodic Memory & Dual Time Boundaries): with contextMaxImages=2 and 6 pushed frames, text memory retains Frame 1 fact after raw image eviction and explicitly injects both attached-image window and full text-memory coverage boundaries into main brain prompt', async () => {
    let frameIdx = 0
    const capturedStreamPrompts: string[] = []
    const ctx = await createTestBridge({
      initialSettings: { contextMaxImages: 2, contextImagesUnlimited: false },
      describeImpl: async () => {
        frameIdx += 1
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              silence: true,
              salience: 'none',
              stateSummary: frameIdx === 1 ? '桌上展示了红色实验手册-FRAME1' : `第${frameIdx}帧普通桌面画面`,
              matchedWatches: [],
            }),
            interrupted: false,
          },
        }
      },
      streamModelImpl: async (req, onDelta) => {
        capturedStreamPrompts.push(`${String(req?.system || '')}\n${String(req?.userText || '')}`)
        const txt = '根据时间戳记录，第一帧你展示了红色实验手册。'
        if (typeof onDelta === 'function') onDelta(txt)
        return { ok: true, value: { text: txt, interrupted: false } }
      },
    })
    try {
      for (let i = 1; i <= 6; i++) {
        await delay(15)
        const r = await fetch(`${ctx.base}/api/sensory/video/frame`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            imageDataUrl: i % 2 === 0 ? TINY_JPEG_1 : TINY_JPEG_2,
            width: 640,
            height: 480,
            screenHash: `mem-frame-${i}`,
            forceAnalyze: true,
          }),
        })
        expect(r.status).toBe(200)
      }

      /* Verify node.visual.streams text episodic timeline retains Frame 1 even with contextMaxImages=2 */
      const insp = (await fetch(`${ctx.base}/api/nodes/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeId: 'node.visual.streams' }),
      }).then((r) => r.json())) as { slice?: { earliestObservedAt?: number; timeline?: Array<{ summary: string }> } }
      expect(typeof insp.slice?.earliestObservedAt).toBe('number')
      expect((insp.slice?.timeline || []).some((e) => e.summary.includes('红色实验手册-FRAME1'))).toBe(true)

      /* Verify chat prompt explicitly includes BOTH attached-image window AND full text-memory coverage + Frame 1 fact */
      const chatRes = await fetch(`${ctx.base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '我最早给你看了什么？' }),
      })
      expect(chatRes.status).toBe(200)
      await chatRes.text()

      const joinedPrompt = capturedStreamPrompts.join('\n')
      expect(joinedPrompt).toContain('红色实验手册-FRAME1')
      expect(joinedPrompt).toContain('当前附带原图窗口')
      expect(joinedPrompt).toContain('完整文字视觉记忆覆盖范围')
    } finally {
      await ctx.close()
    }
  })

  it('R1-T1 (Silent != Blind — Continuous Live Observation): silent frames with stateSummary produce 0 proactive speech while continuously updating visualStreamNode timeline and GlobalWorkspace projection', async () => {
    let callIdx = 0
    const seenPrompts: string[] = []
    const ctx = await createTestBridge({
      describeImpl: async (req) => {
        callIdx += 1
        seenPrompts.push(String(req.promptText || req.prompt || ''))
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              silence: true,
              salience: 'none',
              stateSummary: callIdx === 1 ? '用户在终端运行编译测试' : '用户切换到了浏览文档页面',
              matchedWatches: [],
            }),
            interrupted: false,
          },
        }
      },
    })
    try {
      for (let i = 1; i <= 2; i += 1) {
        const r = await fetch(`${ctx.base}/api/sensory/video/frame`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            imageDataUrl: i === 1 ? TINY_JPEG_1 : TINY_JPEG_2,
            width: 640,
            height: 480,
            screenHash: `r1-silent-${i}`,
            forceAnalyze: true,
          }),
        })
        expect(r.status).toBe(200)
        await delay(20)
      }

      /* 0 proactive speech interruptions */
      expect(ctx.proactiveEvents.length).toBe(0)

      /* Both silent stateSummaries are recorded in visualStreamNode timeline AND GlobalWorkspace projection */
      const insp = (await fetch(`${ctx.base}/api/nodes/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeId: 'node.visual.streams' }),
      }).then((r) => r.json())) as { slice?: { timeline?: Array<{ summary: string }> } }
      const joinedTimeline = (insp.slice?.timeline || []).map((t) => t.summary).join(' | ')
      expect(joinedTimeline).toContain('终端运行编译测试')
      expect(joinedTimeline).toContain('浏览文档页面')

      const wsJson = JSON.stringify(ctx.amadeus.workspace.snapshot())
      expect(wsJson).toContain('浏览文档页面')
      /* Prompt MUST explicitly forbid bare <|silence|> dropping stateSummary */
      expect(seenPrompts.join('\n')).not.toContain('或直接输出 <|silence|>')
      expect(seenPrompts.join('\n')).toContain('绝不代表跳过观察')
    } finally {
      await ctx.close()
    }
  })

  it('R1-T2 (Async Non-Blocking Capture & VLM Decoupling): slow main brain (600ms) never blocks periodic capture or VLM st.inFlight pendingLatest consumption', async () => {
    let captureCount = 0
    let vlmCalls = 0
    const ctx = await createTestBridge({
      bridgeOpts: {
        videoCaptureFn: async () => {
          captureCount += 1
          return {
            ok: true,
            imageDataUrl: captureCount % 2 === 0 ? TINY_JPEG_1 : TINY_JPEG_2,
            width: 640,
            height: 480,
          }
        },
      },
      describeImpl: async () => {
        vlmCalls += 1
        await delay(80)
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              silence: false,
              salience: 'notable',
              stateSummary: `第${vlmCalls}帧竖起大拇指`,
              matchedWatches: [{ watchId: 'w-async', matched: vlmCalls === 1, evidence: '大拇指' }],
            }),
            interrupted: false,
          },
        }
      },
      invokeModelImpl: async () => {
        /* Slow 600ms main brain */
        await delay(600)
        return {
          ok: true,
          value: { text: JSON.stringify({ needsAction: false, actions: [], spokenReply: '看到了' }), interrupted: false },
        }
      },
    })
    try {
      await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-async', stream: 'camera', condition: '竖起大拇指', intentionText: '说看到了' }),
      })

      const t0 = Date.now()
      const startRes = await fetch(`${ctx.base}/api/sensory/video/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intervalMs: 60 }),
      })
      const startLatency = Date.now() - t0
      expect(startRes.status).toBe(200)
      /* /api/sensory/video/start MUST return immediately after first frame capture, NOT wait for 80ms VLM + 600ms main brain! */
      expect(startLatency).toBeLessThan(260)

      /* While main brain is still running (600ms), periodic capture & VLM MUST continue smoothly */
      await delay(320)
      expect(captureCount).toBeGreaterThanOrEqual(3)
      expect(vlmCalls).toBeGreaterThanOrEqual(2)

      await fetch(`${ctx.base}/api/sensory/video/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    } finally {
      await ctx.close()
    }
  })

  it('R1-T3 (Zero Watch Swallow + Full Planner Action Schema & chatLedger Continuity): watch-only rising edge still wakes main brain; full schema enables create-session dispatch & records to chatLedger', async () => {
    const plannerSystemPrompts: string[] = []
    const dispatched: Array<Record<string, unknown>> = []
    let watchStep = 0
    const ctx = await createTestBridge({
      describeImpl: async () => {
        watchStep += 1
        if (watchStep === 1) {
          return {
            ok: true,
            value: {
              text: JSON.stringify({
                silence: false,
                salience: 'notable',
                stateSummary: '用户举起了左手',
                matchedWatches: [{ watchId: 'w-no-intent', matched: true, evidence: '举起左手' }],
              }),
              interrupted: false,
            },
          }
        }
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              silence: false,
              salience: 'notable',
              stateSummary: '用户竖起大拇指',
              matchedWatches: [{ watchId: 'w-with-intent', matched: true, evidence: '右手大拇指' }],
            }),
            interrupted: false,
          },
        }
      },
      invokeModelImpl: async (req) => {
        plannerSystemPrompts.push(String(req.system || ''))
        if (String(req.userText || '').includes('w-with-intent')) {
          return {
            ok: true,
            value: {
              text: JSON.stringify({
                needsAction: true,
                spokenReply: '看到你竖大拇指了，马上派后台任务！',
                actions: [{ action: 'create_session', title: '视觉触发发帖', prompt: '执行约定任务' }],
              }),
              interrupted: false,
            },
          }
        }
        return {
          ok: true,
          value: {
            text: JSON.stringify({ needsAction: false, actions: [], spokenReply: '看到你举起左手啦！' }),
            interrupted: false,
          },
        }
      },
      dispatchDshTaskImpl: async (req) => {
        dispatched.push(req)
        return { ok: true, value: { sessionId: 'sess-r1-watch', taskId: 'task-r1-watch', status: 'running' } }
      },
    })
    try {
      /* Part 1: Watch added WITHOUT intentionText (standingIntentions empty) -> rising edge MUST STILL wake main brain! */
      await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-no-intent', stream: 'camera', condition: '举起左手' }),
      })
      await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_1, width: 640, height: 480, screenHash: 'r1-t3-1', forceAnalyze: true }),
      })
      await delay(150)
      expect(ctx.proactiveEvents.some((e) => String(e.text || '').includes('举起左手'))).toBe(true)

      /* Part 2: Watch WITH intentionText -> planner receives exact JSON field schemas, normalizes create_session -> create-session, dispatches & writes to chatLedger */
      await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-with-intent', stream: 'camera', condition: '竖起大拇指', intentionText: '执行约定任务' }),
      })
      await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_2, width: 640, height: 480, screenHash: 'r1-t3-2', forceAnalyze: true }),
      })
      await delay(200)
      expect(dispatched.length).toBe(1)
      const sysJoined = plannerSystemPrompts.join('\n')
      expect(sysJoined).toContain('"action":"add_visual_watch"')
      expect(sysJoined).toContain('"action":"create-session"')
      expect(sysJoined).toContain('"intentionText"')

      /* Verify chatLedger recorded visual-triggered reply for multi-turn continuity */
      const st = (await fetch(`${ctx.base}/api/state`).then((r) => r.json())) as { recentHistory?: Array<{ content?: string; text?: string }> }
      const chatText = JSON.stringify(st.recentHistory || [])
      expect(chatText).toContain('看到你竖大拇指了')
    } finally {
      await ctx.close()
    }
  })

  it('R1-T4 (Zero Permanent False-Busy in isBusy): vocalProprioception.speaking=true with foregroundPlaybackUpdatedAt=0 auto-heals and wakes main brain', async () => {
    let mainBrainWoke = 0
    const ctx = await createTestBridge({
      bridgeOpts: { stalePlaybackTimeoutMs: 180 },
      describeImpl: async () => ({
        ok: true,
        value: {
          text: JSON.stringify({
            silence: false,
            salience: 'notable',
            stateSummary: '用户挥手致意',
            matchedWatches: [{ watchId: 'w-prop-heal', matched: true, evidence: '挥手' }],
          }),
          interrupted: false,
        },
      }),
      invokeModelImpl: async () => {
        mainBrainWoke += 1
        return {
          ok: true,
          value: { text: JSON.stringify({ needsAction: false, actions: [], spokenReply: '看到你挥手了！' }), interrupted: false },
        }
      },
    })
    try {
      /* Simulate stuck vocalProprioception.speaking=true while foregroundPlaybackUpdatedAt === 0! */
      ctx.amadeus.reportVocalPlaybackCursor({ speaking: true, utteranceId: 'stale-utt', playedText: '残留播报' })

      await fetch(`${ctx.base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-prop-heal', stream: 'camera', condition: '挥手', intentionText: '回招呼' }),
      })
      await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_1, width: 640, height: 480, screenHash: 'r1-t4-1', forceAnalyze: true }),
      })

      /* Wait past grace/stale window -> MUST self-heal and wake main brain instead of being stuck forever! */
      await delay(600)
      expect(mainBrainWoke).toBeGreaterThanOrEqual(1)
      expect(ctx.proactiveEvents.some((e) => String(e.text || '').includes('挥手'))).toBe(true)
    } finally {
      await ctx.close()
    }
  })

  it('R1-T5 (Vision VLM Routing Immune to Text-Only Chat Model Hijack): when lastLlmConfig selects a text-only chat model, visual observer routes to multimodal vision model instead', async () => {
    const usedVisionModels: Array<{ provider?: string; model?: string; promptText?: string }> = []
    const ctx = await createTestBridge({
      initialSettings: {
        dshProvider: 'mock-prov',
        dshModel: 'deepseek-text-only',
        visionModel: 'mock-vl-flash',
      },
      listDshModelsImpl: async () => [
        { provider: 'mock-prov', providerName: 'Mock', model: 'deepseek-text-only', modelName: 'Text Only', supportsImage: false },
        { provider: 'mock-prov', providerName: 'Mock', model: 'mock-vl-flash', modelName: 'Vision Flash', supportsImage: true },
      ],
      describeImpl: async (req) => {
        usedVisionModels.push({ provider: req.provider, model: req.model, promptText: req.promptText })
        return {
          ok: true,
          value: {
            text: JSON.stringify({ silence: true, salience: 'none', stateSummary: '多模态视觉模型观测正常', matchedWatches: [] }),
            interrupted: false,
          },
        }
      },
    })
    try {
      const r = await fetch(`${ctx.base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_JPEG_1, width: 640, height: 480, screenHash: 'r1-t5-1', forceAnalyze: true }),
      })
      expect(r.status).toBe(200)
      expect(usedVisionModels.length).toBe(1)
      expect(usedVisionModels[0]?.model).toBe('mock-vl-flash')
      expect(usedVisionModels[0]?.model).not.toBe('deepseek-text-only')
    } finally {
      await ctx.close()
    }
  })
})
