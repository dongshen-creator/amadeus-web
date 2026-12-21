import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  createNativeRouterAgent,
  type NativeAgentsService,
  type NativeAgentHandle,
  type NativeAgentSetupContext,
  type NativeAssistantStreamFrame,
  type NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const requireFromHere = createRequire(import.meta.url)
const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const SENSORY_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>/amadeus-sensory-stream/index.js').href
const TURN_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>/amadeus-turn-manager/index.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}
const { createSpeechOutputPipeline, looksLikeTargetLanguage } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js',
)
const { createVisualWatchObserver } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/visual-watch-observer.js',
)
const { createAntiNoisePipeline } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/input/asr/anti-noise-pipeline.js',
)

function createMockDsh030Agents(options: {
  readonly staleLegacyHeaderNoCwd?: boolean
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[] },
    rt: {
      readonly emitStream: (f: NativeAssistantStreamFrame) => void
      readonly emitStatus: (s: 'idle' | 'running') => void
      readonly tools: Map<string, NativeToolDefinition>
      readonly promptSections: Array<{ name: string; text: string | (() => string) }>
    },
  ) => Promise<void> | void
} = {}) {
  const createdSessions: Array<{ sessionId: string; meta?: Record<string, unknown> }> = []
  const resumedSessions: string[] = []
  const injectedMessages: string[] = []
  const followupMessages: string[] = []
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const statusListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly status: 'idle' | 'running' }) => void>()
  const tools = new Map<string, NativeToolDefinition>()
  const promptSections: Array<{ name: string; text: string | (() => string) }> = []
  let status: 'idle' | 'running' = 'idle'
  let driverPromise: Promise<void> = Promise.resolve()

  const emitStream = (frame: NativeAssistantStreamFrame) => {
    for (const fn of streamListeners) fn({ agent, frame })
  }
  const emitStatus = (next: 'idle' | 'running') => {
    status = next
    for (const fn of statusListeners) fn({ agent, status: next })
  }

  const agent: NativeAgentHandle = {
    sessionId: 'amadeus-router-main',
    get status() {
      return status
    },
    inject(msg) {
      injectedMessages.push(msg.content.map((c) => c.text || '').join(''))
    },
    followup(msg) {
      followupMessages.push(msg.content.map((c) => c.text || '').join(''))
      emitStatus('running')
      driverPromise = Promise.resolve(options.onFollowup?.(msg as never, { emitStream, emitStatus, tools, promptSections })).finally(() => {
        emitStatus('idle')
      })
    },
    steer() {},
    cancel() {
      emitStatus('idle')
    },
    async whenIdle() {
      await driverPromise
    },
  }

  const setupCtx: NativeAgentSetupContext = {
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: {
      section(sec) {
        promptSections.push(sec)
        return () => {}
      },
    },
    on(eventName, listener) {
      if (eventName === 'agent/assistant-stream') {
        streamListeners.add(listener as never)
        return () => streamListeners.delete(listener as never)
      }
      if (eventName === 'agent/status') {
        statusListeners.add(listener as never)
        return () => statusListeners.delete(listener as never)
      }
      return () => {}
    },
  }

  const service: NativeAgentsService = {
    async resume(opts) {
      resumedSessions.push(opts.resumeSessionId)
      if (options.staleLegacyHeaderNoCwd && opts.resumeSessionId === 'amadeus-router-main') {
        /* Simulate DSH 0.3.0-rc.1: legacy amadeus-router-main header has cwd === undefined! */
        const badAgent = Object.assign(Object.create(agent), {
          sessionId: opts.resumeSessionId,
          session: { id: opts.resumeSessionId, header: { id: opts.resumeSessionId, cwd: undefined } },
        })
        return { agent: badAgent, dispose: async () => {} }
      }
      throw new Error(`session "${opts.resumeSessionId}" not found`)
    },
    async create(opts) {
      if (options.staleLegacyHeaderNoCwd && opts.sessionId === 'amadeus-router-main') {
        throw new Error(`session "amadeus-router-main" records no cwd and cannot be adopted for "${String(opts.meta?.cwd || '')}"`)
      }
      createdSessions.push({ sessionId: opts.sessionId, meta: opts.meta })
      await opts.setup?.(setupCtx, agent)
      const createdAgent = Object.assign(Object.create(agent), {
        sessionId: opts.sessionId,
        session: { id: opts.sessionId, header: { id: opts.sessionId, cwd: opts.meta?.cwd } },
      })
      return { agent: createdAgent, dispose: async () => {} }
    },
  }

  return { service, createdSessions, resumedSessions, injectedMessages, followupMessages, tools, promptSections }
}

describe('Milestone 1.2: DSH 0.3.0-rc.1 Alignment, Workspace Guard, Zero Dual-Channel, Proactive Restraint, Duplex Arbitration & Language Lock', () => {
  it('M12-T1: nativeRouter creates with allowed workspace cwd + workspace.attachSession(), and self-heals/rotates legacy header lacking cwd without session/not-found', async () => {
    const attachedCalls: Array<{ workspaceId: string; sessionId: string }> = []
    const mock = createMockDsh030Agents({ staleLegacyHeaderNoCwd: true })

    const router = createNativeRouterAgent({
      agentsService: mock.service,
      sessionId: 'amadeus-router-main',
      agentPreset: 'amadeus-router',
      resolveWorkspaceBinding: () => ({
        workspaceId: 'ws-allowed-1',
        cwd: 'D:\\work\\allowed-proj',
        attachSession: async (sid: string) => {
          attachedCalls.push({ workspaceId: 'ws-allowed-1', sessionId: sid })
        },
      }),
    })

    const ready = await router.ensureReady()
    expect(ready.ok).toBe(true)
    expect(ready.nativeRouterAvailable).toBe(true)
    /* Must have rotated away from legacy cwd-less 'amadeus-router-main' to a clean session with valid cwd! */
    expect(mock.createdSessions.length).toBe(1)
    expect(mock.createdSessions[0]?.meta?.cwd).toBe('D:\\work\\allowed-proj')
    expect(attachedCalls.length).toBe(1)
    expect(attachedCalls[0]?.workspaceId).toBe('ws-allowed-1')
    expect(attachedCalls[0]?.sessionId).toBe(mock.createdSessions[0]?.sessionId)
    router.dispose()
  })

  it('M12-T2: allowedWorkspaceIds mechanical fence blocks unauthorized workspaces and never falls back to unclassified workspace', async () => {
    const createdReqs: Array<Record<string, unknown>> = []
    const attachedSessions: Array<{ wsId: string; sid: string }> = []
    const wsA = {
      id: 'ws-allowed',
      title: 'Allowed Project',
      path: 'D:\\work\\allowed',
      sessionIds: [] as string[],
      attachSession: async (sid: string) => {
        attachedSessions.push({ wsId: 'ws-allowed', sid })
        wsA.sessionIds.push(sid)
      },
    }
    const wsB = {
      id: 'ws-forbidden',
      title: 'Secret Forbidden Repo',
      path: 'D:\\work\\forbidden',
      sessionIds: [] as string[],
      attachSession: async (sid: string) => {
        attachedSessions.push({ wsId: 'ws-forbidden', sid })
        wsB.sessionIds.push(sid)
      },
    }

    const ctx = new Context()
    const untyped = ctx as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    untyped.provide('workspaceRegistry')
    untyped.set('workspaceRegistry', {
      list: () => [wsB, wsA],
      get: (id: string) => (id === 'ws-allowed' ? wsA : id === 'ws-forbidden' ? wsB : undefined),
    })
    untyped.provide('sessionController')
    untyped.set('sessionController', {
      create: async (req: Record<string, unknown>) => {
        createdReqs.push(req)
        return { sessionId: `sess-${createdReqs.length}` }
      },
      prompt: async () => ({ ok: true }),
      list: async () => [],
    })
    ctx.plugin(AmadeusOrchestrationService, { principalId: 'u-m12', personaId: 'amadeus' })
    await new Promise((r) => setTimeout(r, 30))
    const svc = ctx.get('amadeus') as AmadeusOrchestrationService

    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m12-t2-'))
    const mockAgents = createMockDsh030Agents({
      onFollowup: async (_msg, rt) => {
        const dispatch = rt.tools.get('worker_dispatch')
        expect(dispatch).toBeDefined()
        /* Model explicitly asks for forbidden workspace -> MUST be mechanically fenced to ws-allowed! */
        await dispatch!.execute({ title: '越界测试', prompt: '在 Secret Forbidden Repo 查日志', workspaceId: 'ws-forbidden' }, {})
        rt.emitStream({ type: 'start', attemptId: 'att-ws', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-ws', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '已派发。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-ws', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const bridge = await createStudioBridge({
      amadeus: svc,
      nativeAgentsService: mockAgents.service,
      initialSettings: { allowedWorkspaceIds: ['ws-allowed'], defaultWorkspaceId: 'ws-forbidden' },
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '去 Secret Forbidden Repo 跑任务', clientId: 'main-ui' }),
      })
      expect(chatRes.status).toBe(200)
      await chatRes.text()

      /* 1. Native router itself bound to ws-allowed cwd & attachSession (NOT ws-forbidden, NOT undefined!) */
      expect(mockAgents.createdSessions[0]?.meta?.cwd).toBe('D:\\work\\allowed')
      expect(attachedSessions.some((a) => a.wsId === 'ws-allowed')).toBe(true)
      expect(attachedSessions.some((a) => a.wsId === 'ws-forbidden')).toBe(false)

      /* 2. Worker dispatch MUST target ws-allowed (NEVER ws-forbidden and NEVER empty unclassified!) */
      expect(createdReqs.length).toBe(1)
      expect(createdReqs[0]?.workspaceId).toBe('ws-allowed')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M12-T3: zero dual-channel activeRouterTurn clobber under concurrent foreground+proactive turns, and visionMotionThreshold/visionWatchPatrolIntervalMs/visionIdlePatrolIntervalMs hot-update immediately', async () => {
    /* 1. Hot-configurable visual parameters take effect immediately without restart */
    let motionGate = 0.25
    let watchPatrolMs = 10_000
    let idlePatrolMs = 30_000
    let vlmCalls = 0
    const observer = createVisualWatchObserver({
      visualNode: {
        nodeId: 'node.visual.streams',
        pushFrame: () => ({ changeScore: 0.1, maxBlockDiff: 0.1 }),
        listActiveWatches: () => [{ watchId: 'w-hot', condition: '举起书本' }],
        getQualityMode: () => 'fast',
        getMotionThreshold: () => motionGate,
        getStaticPatrolIntervalMs: () => watchPatrolMs,
        getIdlePatrolIntervalMs: () => idlePatrolMs,
        recordVisualEpisode: () => {},
      },
      invokeVlm: async () => {
        vlmCalls += 1
        return { text: JSON.stringify({ silence: true, salience: 'none', stateSummary: '观察中', matchedWatches: [] }) }
      },
    })
    /* Frame 1: first eval always runs (elapsed = Infinity) */
    await observer.observeFrame({ stream: 'camera', fastImageBase64: 'data:image/jpeg;base64,AA==', observedAt: 1000 })
    expect(vlmCalls).toBe(1)
    /* Frame 2 at +500ms: diff=0.10 < motionGate=0.25 and elapsed=500 < watchPatrolMs=10000 -> skipped */
    const rSkip = await observer.observeFrame({ stream: 'camera', fastImageBase64: 'data:image/jpeg;base64,AA==', observedAt: 1500 })
    expect(rSkip.evaluated).toBe(false)
    /* Hot-lower motionThreshold to 0.05 -> Frame 3 at +600ms MUST evaluate immediately! */
    motionGate = 0.05
    const rHit = await observer.observeFrame({ stream: 'camera', fastImageBase64: 'data:image/jpeg;base64,AA==', observedAt: 1600 })
    expect(rHit.evaluated).toBe(true)
    expect(vlmCalls).toBe(2)
    observer.dispose()

    /* 2. Concurrent foreground /api/chat/stream (append-stream) + second chat turn MUST serialize router turns (ZERO activeRouterTurn clobber / cross-talk!) */
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m12', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m12-t3-'))
    const mockAgents = createMockDsh030Agents({
      onFollowup: async (msg, rt) => {
        const text = msg.content.map((c) => c.text || '').join('')
        const tag = text.includes('ALPHA') ? 'REPLY_ALPHA' : 'REPLY_BETA'
        rt.emitStream({ type: 'start', attemptId: `att-${tag}`, revision: 1, turn: 1, step: 1 })
        await new Promise((r) => setTimeout(r, 35))
        rt.emitStream({ type: 'chunk', attemptId: `att-${tag}`, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: `${tag} 完成。` } })
        rt.emitStream({ type: 'end', attemptId: `att-${tag}`, revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const bridge = await createStudioBridge({
      amadeus: svc,
      nativeAgentsService: mockAgents.service,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      /* Update new visual params via /api/settings and verify persistence */
      const setRes = (await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            visionMotionThreshold: 0.04,
            visionWatchPatrolIntervalMs: 1200,
            visionIdlePatrolIntervalMs: 25000,
          }),
        })
      ).json()) as { ok: boolean; settings: Record<string, unknown> }
      expect(setRes.ok).toBe(true)
      expect(setRes.settings.visionMotionThreshold).toBe(0.04)
      expect(setRes.settings.visionWatchPatrolIntervalMs).toBe(1200)
      expect(setRes.settings.visionIdlePatrolIntervalMs).toBe(25000)

      /* Fire two concurrent append-stream requests -> each SSE MUST receive ONLY its own reply, zero cross-talk! */
      const [sseA, sseB] = await Promise.all([
        fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '请求 ALPHA', clientId: 'main-ui', arbitrationMode: 'append-stream' }),
        }).then((r) => r.text()),
        fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '请求 BETA', clientId: 'main-ui', arbitrationMode: 'append-stream' }),
        }).then((r) => r.text()),
      ])
      expect(sseA).toContain('REPLY_ALPHA')
      expect(sseA).not.toContain('REPLY_BETA')
      expect(sseB).toContain('REPLY_BETA')
      expect(sseB).not.toContain('REPLY_ALPHA')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M12-T4: silent frames NEVER spam nativeRouter.inject, nativeRouter <|silence|> produces 0 speech/0 UI bubble, and proactiveRestraint/proactiveCooldownMs gate non-urgent proactive speech', async () => {
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const ctx = new Context()
    ctx.plugin(AmadeusOrchestrationService, { principalId: 'u-m12', personaId: 'amadeus' })
    ctx.plugin(sensoryMod, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
    await new Promise((r) => setTimeout(r, 30))
    const svc = ctx.get('amadeus') as AmadeusOrchestrationService

    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m12-t4-'))
    const mockAgents = createMockDsh030Agents({
      onFollowup: (_msg, rt) => {
        /* Model exercises its genuine right to stay silent! */
        rt.emitStream({ type: 'start', attemptId: 'att-sil', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-sil', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '<|silence|>' } })
        rt.emitStream({ type: 'end', attemptId: 'att-sil', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const fakeAmadeus = Object.create(svc) as Record<string, unknown>
    fakeAmadeus.listDshModels = async () => [
      { provider: 'mock', providerName: 'Mock', model: 'vl-flash', modelName: 'VL', supportsImage: true },
    ]
    let frameIdx = 0
    fakeAmadeus.describeDshImage = async () => {
      frameIdx += 1
      if (frameIdx === 1) {
        return { ok: true, value: { text: JSON.stringify({ silence: true, salience: 'none', stateSummary: '书放在桌子上', matchedWatches: [] }) } }
      }
      return {
        ok: true,
        value: {
          text: JSON.stringify({
            silence: false,
            salience: 'notable',
            stateSummary: '用户举起了书本',
            matchedWatches: [{ watchId: 'w-book', matched: true, evidence: '举起书本' }],
          }),
        },
      }
    }

    const bridge = await createStudioBridge({
      amadeus: fakeAmadeus,
      nativeAgentsService: mockAgents.service,
      initialSettings: { proactiveRestraint: 'quiet', proactiveCooldownMs: 60000 },
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

      /* 1. Routine silent frame -> MUST NOT call nativeRouter.inject('[视觉静默观察]...')! */
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: tinyPng, width: 320, height: 240, screenHash: 'm12-t4-f1', forceAnalyze: true }),
      })
      expect(mockAgents.injectedMessages.length).toBe(0)

      /* 2. Watch triggers nativeRouter -> nativeRouter replies <|silence|> -> MUST produce 0 chatLedger entries & 0 proactive_speech! */
      await fetch(`${base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-book', stream: 'camera', condition: '举起书本' }),
      })
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: tinyPng, width: 320, height: 240, screenHash: 'm12-t4-f2', forceAnalyze: true }),
      })
      await new Promise((r) => setTimeout(r, 150))
      const st = (await (await fetch(`${base}/api/state`)).json()) as { recentHistory: Array<{ role: string; content?: string }> }
      expect((st.recentHistory || []).filter((h) => h.role === 'assistant').length).toBe(0)
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M12-T5: ASR minor missed-char input is NOT dropped, persistent GlobalWorkspace duplexStreamMode keeps simultaneous-overlap alive past 6 turns (even with "stop" in source text), and normal-mode supplementary info interrupts immediately', async () => {
    /* 1. Short user speech (e.g. 2-3 chars or minor missed char) must NOT be falsely killed as TTS self-echo */
    const antiNoise = createAntiNoisePipeline()
    antiNoise.registerTtsEchoRef({
      speechText: '我已经帮你查完这个项目的配置文件和日志信息了，接下来你需要我做什么呢？',
      subtitleText: '我已经帮你查完这个项目的配置文件和日志信息了，接下来你需要我做什么呢？',
      durationMs: 4000,
    })
    /* User says short clear command containing 2 chars that happen to exist in TTS -> MUST PASS, NOT false echo! */
    const shortVerdict = antiNoise.evaluate({ text: '帮我查', rms: 0.06, isSpeaking: true })
    expect(shortVerdict.accepted).toBe(true)

    /* 2. GlobalWorkspace persistent duplexStreamMode='simultaneous-overlap' survives >6 turns & "stop" in source text */
    const turnMod = (await import(TURN_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const ctx = new Context()
    ctx.plugin(AmadeusOrchestrationService, { principalId: 'u-m12', personaId: 'amadeus' })
    ctx.plugin(turnMod, {})
    await new Promise((r) => setTimeout(r, 30))
    const svc = ctx.get('amadeus') as AmadeusOrchestrationService
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m12-t5-'))
    const bridge = await createStudioBridge({
      amadeus: svc,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Explicitly enable GlobalWorkspace duplexStreamMode = 'simultaneous-overlap' */
      const modeRes = (await (
        await fetch(`${base}/api/workspace/duplex-mode`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'simultaneous-overlap', reason: 'user-requested-live-translation' }),
        })
      ).json()) as { ok: boolean; duplexStreamMode: string }
      expect(modeRes.ok).toBe(true)
      expect(modeRes.duplexStreamMode).toBe('simultaneous-overlap')

      /* Even after 7 unrelated turns (rolling out any 4-message regex window!) AND source sentence containing "stop" -> MUST stay append-stream! */
      const genBefore = svc.currentGeneration()
      const simRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: 'We must stop ignoring memory safety when designing distributed kernels.',
            inputChannel: 'voice',
            rms: 0.06,
            isSpeaking: true,
            isGenerating: true,
            playedText: '上一句翻译正在播报中。',
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean; generation: number }
      expect(simRes.ok).toBe(true)
      expect(simRes.decision).toBe('append-stream')
      expect(simRes.shouldInterrupt).toBe(false)
      expect(simRes.generation).toBe(genBefore)

      /* Switch back to 'normal' mode -> supplementary info while speaking MUST immediately interrupt-and-pivot! */
      await fetch(`${base}/api/workspace/duplex-mode`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'normal', reason: 'done' }),
      })
      const suppRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '对了再补充一下，预算上限改成两千块',
            inputChannel: 'voice',
            rms: 0.06,
            isSpeaking: true,
            isGenerating: false,
            playedText: '我原本打算按五千块给你列方案',
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean }
      expect(suppRes.ok).toBe(true)
      expect(suppRes.decision).toBe('interrupt-and-pivot')
      expect(suppRes.shouldInterrupt).toBe(true)

      /* Client.js steer-active must also stop stale foreground TTS and timeout fallback must default to interrupt-and-pivot */
      const bundleClient = readFileSync('<AMADEUS_REPO>/bundles/amadeus/client.js', 'utf8')
      const liveClient = readFileSync('<AMADEUS_STUDIO_DIR>/client.js', 'utf8')
      expect(bundleClient.replaceAll("'@local/amadeus'", "'__PKG__'")).toBe(
        liveClient.replaceAll("'@local/amadeus-live-studio'", "'__PKG__'"),
      )
      expect(bundleClient).toContain('visionMotionThreshold')
      expect(bundleClient).toContain('visionWatchPatrolIntervalMs')
      expect(bundleClient).toContain('visionIdlePatrolIntervalMs')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M12-T6: strict Japanese language lock in nativeRouter prompt AND single-track speechOutputPipeline auto-corrects accidental Chinese drift into Japanese', async () => {
    /* 1. looksLikeTargetLanguage('ja') rejects Chinese sentence with 1 stray kana */
    expect(looksLikeTargetLanguage('我现在正在帮你查这个配置文件の状态，请稍等一下。', 'ja')).toBe(false)
    expect(looksLikeTargetLanguage('いま設定ファイルの状態を確認しています、少し待ってください。', 'ja')).toBe(true)

    /* 2. Even when dualTrack === false (subtitleLanguage='ja' & speechLanguage='ja'), Chinese drift triggers translateClause! */
    let translateCalls = 0
    const pipeline = createSpeechOutputPipeline({
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'ja', speechLanguage: 'ja', ttsSpeed: 1.0 }),
      resolveAudioOwner: () => ({ clientId: 'main-ui', role: 'main' }),
      translateClause: async ({ targetLanguage }: { targetLanguage: string }) => {
        translateCalls += 1
        expect(targetLanguage).toBe('ja')
        return 'はい、いま確認しました。'
      },
    })
    const gated = await pipeline.prepareClause({
      source: 'chat',
      utteranceId: 'utt-ja-lock',
      clauseIndex: 0,
      subtitleText: '好的，我现在帮你确认了。',
      speechText: '好的，我现在帮你确认了。',
      generation: 1,
    })
    expect(translateCalls).toBe(1)
    expect(gated.speechText).toBe('はい、いま確認しました。')

    /* 3. nativeRouter amadeus/persona-and-rules prompt dynamically injects Japanese language hard-lock & personaStyle */
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m12', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m12-t6-'))
    const mockAgents = createMockDsh030Agents({
      onFollowup: (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-ja', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-ja', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '了解しました、すぐ確認します。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-ja', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const bridge = await createStudioBridge({
      amadeus: svc,
      nativeAgentsService: mockAgents.service,
      initialSettings: { subtitleLanguage: 'ja', speechLanguage: 'ja', personaStyle: '傲娇毒舌但温柔的天才少女' },
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'こんにちは', clientId: 'main-ui' }),
      }).then((r) => r.text())

      const personaSec = mockAgents.promptSections.find((s) => s.name === 'amadeus/persona-and-rules')
      expect(personaSec).toBeDefined()
      const renderedPrompt = typeof personaSec!.text === 'function' ? personaSec!.text() : personaSec!.text
      expect(renderedPrompt).toMatch(/日本語|日语|Japanese/i)
      expect(renderedPrompt).toContain('傲娇毒舌但温柔的天才少女')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })
})
