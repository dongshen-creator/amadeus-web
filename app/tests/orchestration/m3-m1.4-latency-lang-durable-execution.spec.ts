import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import * as orchestrationExports from '../../src/orchestration/index.ts'
import type {
  NativeAgentsService,
  NativeAgentHandle,
  NativeAgentSetupContext,
  NativeAssistantStreamFrame,
  NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}

function createMockAgentsForM14(options: {
  readonly resumed?: boolean
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[] },
    rt: {
      readonly emitStream: (f: NativeAssistantStreamFrame) => void
      readonly emitText: (attemptId: string, text: string, idx?: number) => void
      readonly emitStatus: (s: 'idle' | 'running') => void
      readonly tools: Map<string, NativeToolDefinition>
      readonly promptSections: Array<{ name: string; text: string | (() => string) }>
      readonly isCancelled: () => boolean
    },
  ) => Promise<void> | void
} = {}) {
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const statusListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly status: 'idle' | 'running' }) => void>()
  const tools = new Map<string, NativeToolDefinition>()
  const promptSections: Array<{ name: string; text: string | (() => string) }> = []
  let status: 'idle' | 'running' = 'idle'
  let driverPromise: Promise<void> = Promise.resolve()
  let cancelledThisTurn = false
  let cancelCount = 0
  const followupCalls: Array<{ text: string; at: number }> = []
  const injectCalls: Array<{ text: string; at: number }> = []

  const emitStream = (frame: NativeAssistantStreamFrame) => {
    for (const fn of streamListeners) fn({ agent, frame })
  }
  const emitText = (attemptId: string, text: string, idx = 0) => {
    emitStream({
      type: 'chunk',
      attemptId,
      revision: 1,
      index: idx,
      time: Date.now(),
      chunk: { type: 'text-delta', text },
    })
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
      const text = (msg.content ?? []).map((p: any) => p.text || '').join('')
      injectCalls.push({ text, at: Date.now() })
    },
    followup(msg) {
      cancelledThisTurn = false
      const text = (msg.content ?? []).map((p: any) => p.text || '').join('')
      followupCalls.push({ text, at: Date.now() })
      emitStatus('running')
      driverPromise = Promise.resolve(
        options.onFollowup?.(msg as never, {
          emitStream,
          emitText,
          emitStatus,
          tools,
          promptSections,
          isCancelled: () => cancelledThisTurn,
        }),
      ).finally(() => {
        emitStatus('idle')
      })
    },
    steer() {},
    cancel() {
      cancelledThisTurn = true
      cancelCount += 1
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
      if (options.resumed === false) throw new Error('not found')
      opts.setup?.(setupCtx, agent)
      return {
        agent: Object.assign(Object.create(agent), {
          session: { id: opts.resumeSessionId, header: { id: opts.resumeSessionId, cwd: 'D:\\ws\\main' } },
        }),
        dispose: async () => {},
      }
    },
    async create(opts) {
      opts.setup?.(setupCtx, agent)
      return {
        agent: Object.assign(Object.create(agent), {
          session: { id: opts.sessionId, header: { id: opts.sessionId, cwd: (opts.meta as any)?.cwd || 'D:\\ws\\main' } },
        }),
        dispose: async () => {},
      }
    },
  }

  return {
    service,
    tools,
    promptSections,
    followupCalls,
    injectCalls,
    getCancelCount: () => cancelCount,
    readPromptSection: (name: string) => {
      const sec = promptSections.find((s) => s.name === name)
      if (!sec) return ''
      return typeof sec.text === 'function' ? sec.text() : sec.text
    },
  }
}

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const frames: Array<{ event: string; data: any }> = []
  for (const chunk of raw.split('\n\n')) {
    const lines = chunk.split('\n').filter(Boolean)
    let ev = 'message'
    let dataStr = ''
    for (const ln of lines) {
      if (ln.startsWith('event:')) ev = ln.slice(6).trim()
      else if (ln.startsWith('data:')) dataStr += ln.slice(5).trim()
    }
    if (dataStr) {
      try {
        frames.push({ event: ev, data: JSON.parse(dataStr) })
      } catch {
        frames.push({ event: ev, data: dataStr })
      }
    }
  }
  return frames
}

describe('Milestone 1.4: Low-Latency Hot Path, Restart Language Lock & dsh-superagent Durable Execution', () => {
  it('M14-T1: Hot path skips blocking awaits on nativeRouter, preempts non-urgent background perception via Extra Human Slot, fast-splits first clause, and logs [Amadeus][latency]', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m14-t1-'))
    const root = new Context()
    let bridge: Record<string, any> | null = null
    const infoLogs: string[] = []
    const origInfo = console.info
    console.info = (...args: unknown[]) => {
      infoLogs.push(args.map((a) => String(a)).join(' '))
    }

    try {
      const amadeus = new AmadeusOrchestrationService(root, {})

      let controlPlaneCalls = 0
      ;(amadeus as any).evaluateControlPlane = async () => {
        controlPlaneCalls += 1
        await new Promise((r) => setTimeout(r, 1200))
        return { ok: true, decision: { action: 'keep-hot-path', reason: 'slow-mock' }, topologyChanged: false }
      }
      ;(amadeus as any).listDshSessions = async () => {
        await new Promise((r) => setTimeout(r, 1200))
        return []
      }
      ;(amadeus as any).listDshModels = async () => {
        await new Promise((r) => setTimeout(r, 1200))
        return [{ provider: 'deepseek', model: 'deepseek-chat' }]
      }
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]

      let releaseBgTurn: (() => void) | null = null
      let bgStarted!: () => void
      const bgStartedPromise = new Promise<void>((r) => {
        bgStarted = r
      })

      const mockAgents = createMockAgentsForM14({
        onFollowup: async (msg, rt) => {
          const text = (msg.content ?? []).map((p: any) => p.text || '').join('')
          if (text.includes('[视觉感知事件]')) {
            bgStarted()
            await new Promise<void>((resolve) => {
              releaseBgTurn = resolve
              const timer = setTimeout(resolve, 2500)
              const check = setInterval(() => {
                if (rt.isCancelled()) {
                  clearTimeout(timer)
                  clearInterval(check)
                  resolve()
                }
              }, 10)
            })
            return
          }
          rt.emitStream({ type: 'start', attemptId: 'att-m14-1', revision: 1, turn: 1, step: 1 })
          /* Send a long clause with a comma FIRST, then pause 120ms before the final period to verify first-clause fast-path! */
          rt.emitText('att-m14-1', '好的没问题我马上处理，', 0)
          await new Promise((r) => setTimeout(r, 120))
          rt.emitText('att-m14-1', '稍后给你完整结论。', 1)
          rt.emitStream({ type: 'end', attemptId: 'att-m14-1', revision: 1, index: 2, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        standingIntentionsPath: join(tmpDir, 'intentions.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Start a non-urgent background perception turn occupying nativeRouter. */
      const bgPromise = bridge.triggerPerceptionForTest
        ? bridge.triggerPerceptionForTest({
            eventId: 'ev-bg-1',
            sourceNodeId: 'node.visual.streams',
            stream: 'screen',
            observedAt: Date.now(),
            observation: '后台画面有非紧急通知',
            salience: 'notable',
            matchedWatchIds: ['w-bg'],
            matchedWatches: [{ watchId: 'w-bg', condition: '后台通知', evidence: '横幅' }],
          })
        : null
      if (bgPromise) {
        await bgStartedPromise
      }

      const t0 = Date.now()
      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '现在几点了，帮我报个时',
          llmConfig: { mode: 'dsh', dshProvider: 'deepseek', dshModel: 'deepseek-chat' },
        }),
      })
      expect(res.status).toBe(200)
      const raw = await res.text()
      const frames = parseSseFrames(raw)

      /* 1. Zero blocking evaluateControlPlane calls when canUseNativeRouter === true. */
      expect(controlPlaneCalls).toBe(0)

      /* 2. Human turn reached nativeRouter.followup() well below 1200ms slow mocks & 2500ms bg turn. */
      const humanFollowup = mockAgents.followupCalls.find((c) => c.text.includes('现在几点了'))
      expect(humanFollowup).toBeTruthy()
      const preRouterDelta = humanFollowup!.at - t0
      expect(preRouterDelta).toBeLessThan(800)
      if (bgPromise) {
        expect(mockAgents.getCancelCount()).toBeGreaterThanOrEqual(1)
        await bgPromise.catch(() => {})
      }

      /* 3. First-clause fast-path splits early at comma (>=8 chars) so >=2 sentence SSE events emit. */
      const sentences = frames.filter((f) => f.event === 'sentence')
      expect(sentences.length).toBeGreaterThanOrEqual(2)
      expect(String(sentences[0]?.data?.text || '')).toContain('好的没问题我马上处理，')

      /* 4. Done payload exposes preRouterMs & structured [Amadeus][latency] telemetry logged. */
      const doneFrame = frames.find((f) => f.event === 'done')
      expect(doneFrame).toBeTruthy()
      expect(doneFrame?.data?.streamingTiming?.preRouterMs).toBeTypeOf('number')
      expect(doneFrame?.data?.streamingTiming?.preRouterMs).toBeLessThan(800)
      expect(infoLogs.some((l) => l.includes('[Amadeus][latency]') && l.includes('preRouterMs='))).toBe(true)

      if (releaseBgTurn) (releaseBgTurn as () => void)()
    } finally {
      console.info = origInfo
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M14-T2: Restarted session in auto+follow-subtitle mode injects anti-historical-Japanese-inertia rule and keeps Chinese reply & TTS strictly zh (while explicit ja still locks ja)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m14-t2-'))
    const settingsPath = join(tmpDir, 'settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({
        subtitleLanguage: 'auto',
        speechLanguage: 'follow-subtitle',
        ttsEnabled: true,
        ttsProvider: 'openai-compat',
        ttsVoiceZh: 'voice-zh-slot',
        ttsVoiceJa: 'voice-ja-slot',
      }),
      'utf8',
    )

    const root = new Context()
    let bridge: Record<string, any> | null = null
    const ttsSynthCalls: Array<{ speechLanguage?: string; voice?: string; text?: string }> = []
    const infoLogs: string[] = []
    const origInfo = console.info
    console.info = (...args: unknown[]) => {
      infoLogs.push(args.map((a) => String(a)).join(' '))
    }

    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      amadeus.registerRuntimeHandle('voice:stage-tts', {
        async synthesizeAudioStream(req: any) {
          ttsSynthCalls.push({ speechLanguage: req.speechLanguage, voice: req.voice, text: req.text })
          req.onChunk?.(Buffer.from([0x52, 0x49, 0x46, 0x46, 0x01, 0x02]))
          return { ok: true, contentType: 'audio/mpeg', bytes: 6 }
        },
        async synthesizeAudio(req: any) {
          ttsSynthCalls.push({ speechLanguage: req.speechLanguage, voice: req.voice, text: req.text })
          return { ok: true, contentType: 'audio/mpeg', audioBuffer: Buffer.from([0x52, 0x49, 0x46, 0x46]) }
        },
      })

      const mockAgents = createMockAgentsForM14({
        resumed: true,
        onFollowup: (_msg, rt) => {
          rt.emitStream({ type: 'start', attemptId: 'att-lang-1', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-lang-1', '你好，重启后一切正常。', 0)
          rt.emitStream({ type: 'end', attemptId: 'att-lang-1', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        settingsPath,
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        standingIntentionsPath: join(tmpDir, 'intentions.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好，刚重启完帮我看下状态' }),
      })
      expect(chatRes.status).toBe(200)
      const frames = parseSseFrames(await chatRes.text())
      const sent = frames.find((f) => f.event === 'sentence')
      expect(sent).toBeTruthy()
      expect(sent?.data?.speechLanguage).toBe('zh')

      /* Milestone 1.5 alignment: auto+follow-subtitle imposes ZERO artificial language locks while placing persona section at high order (>=800)! */
      const rulesText = mockAgents.readPromptSection('amadeus/persona-and-rules')
      expect(rulesText).not.toMatch(/强制语言锁定|本轮语言锁定|语音语言锁定/)
      expect(rulesText).toContain('Amadeus')

      /* /api/tts/stream with Chinese text under auto+follow-subtitle MUST resolve zh + voice-zh-slot (NEVER ja)! */
      const ttsRes = await fetch(`${base}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '你好，重启后一切正常。',
          utteranceId: 'utt-m14-zh',
          index: 0,
          speechItemId: 'utt-m14-zh:0',
        }),
      })
      expect(ttsRes.status).toBe(200)
      expect(ttsSynthCalls.length).toBe(1)
      expect(ttsSynthCalls[0]?.speechLanguage).toBe('zh')
      expect(ttsSynthCalls[0]?.voice).toBe('voice-zh-slot')
      expect(infoLogs.some((l) => l.includes('[Amadeus][lang-check]'))).toBe(true)

      /* Explicit ja setting must still enforce Japanese hard-lock! */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtitleLanguage: 'ja', speechLanguage: 'follow-subtitle' }),
      })
      const jaRules = mockAgents.readPromptSection('amadeus/persona-and-rules')
      expect(jaRules).toContain('日本語')
    } finally {
      console.info = origInfo
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M14-T3: Persists Durable Work, Multi-step Goals, pure visual Watches (without standingIntention) & Stored Outbox across restart, reconciles oldest-first with side-effect-safe recoveryNote, and drains Outbox idempotently with backoff', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m14-t3-'))
    const durablePath = join(tmpDir, 'durable.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')
    const intentionsPath = join(tmpDir, 'intentions.json')
    const settingsPath = join(tmpDir, 'settings.json')
    const ledgerPath = join(tmpDir, 'ledger.jsonl')
    const knowledgeIndexPath = join(tmpDir, 'knowledge.json')

    expect(typeof (orchestrationExports as any).createDurableExecutionStore).toBe('function')

    /* Boot #1: Write durable works, pure visual watch (NO standingIntention), duplexStreamMode, and failing Outbox item. */
    const root1 = new Context()
    let bridge1: Record<string, any> | null = null
    try {
      const amadeus1 = new AmadeusOrchestrationService(root1, {})
      ;(amadeus1 as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      const mockAgents1 = createMockAgentsForM14()

      bridge1 = await createStudioBridge({
        amadeus: amadeus1,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents1.service,
        settingsPath,
        chatLedgerPath: ledgerPath,
        knowledgeIndexPath,
        storedWorkPath,
        standingIntentionsPath: intentionsPath,
        durableExecutionPath: durablePath,
      })
      const addr1 = await bridge1.listen(0, '127.0.0.1')
      const base1 = `http://127.0.0.1:${addr1.port}`

      /* 1. Pure visual watch WITHOUT intentionText / standingIntention! */
      const wRes = await fetch(`${base1}/api/vision/watch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          watchId: 'pure-watch-m14',
          stream: 'screen',
          condition: '出现红色构建失败横幅',
        }),
      })
      expect(wRes.status).toBe(200)

      /* 2. Persist duplexStreamMode and a multi-step Goal (with reportingPreference) across restart. */
      const dRes = await fetch(`${base1}/api/workspace/duplex-mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duplexStreamMode: 'simultaneous-overlap', reason: 'test-persist' }),
      })
      expect(dRes.status).toBe(200)
      const gRes = await fetch(`${base1}/api/react/goals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '跨重启多步目标验证',
          objective: '持久保存多步目标与汇报偏好',
          reportingPreference: 'every-step',
          steps: [{ title: '步骤1查知识', kind: 'query-knowledge', prompt: '查询持久化状态' }],
        }),
      })
      expect(gRes.status).toBe(200)
      const createdGoalId = ((await gRes.json()) as any).goal?.goalId
      expect(typeof createdGoalId).toBe('string')

      /* 3. Write two unfinished working durable tickets (older interrupted, newer already completed offline) + 1 failing outbox item. */
      const store1 = (amadeus1 as any).getDurableExecutionStore()
      expect(store1).toBeTruthy()
      store1.upsertWork({
        workId: 'work-old-running',
        title: '旧的后台修复作业',
        promptPreview: '修复单测并提交检查',
        sessionId: 'sess-old-interrupted',
        workspaceId: 'ws-main',
        cwd: 'D:\\ws\\main',
        stage: 'working',
        assignmentStatus: 'running',
        createdAt: 1000,
      })
      store1.upsertWork({
        workId: 'work-new-finished',
        title: '离线已完成作业',
        promptPreview: '运行构建验证',
        sessionId: 'sess-new-finished',
        workspaceId: 'ws-main',
        cwd: 'D:\\ws\\main',
        stage: 'working',
        assignmentStatus: 'running',
        createdAt: 2000,
      })
      store1.enqueueOutbox({
        idempotencyKey: 'outbox-transient-1',
        workId: 'work-old-running',
        sessionId: 'sess-old-interrupted',
        kind: 'notice',
        title: '重启前待投递通知',
        summary: '第一条待重试通知',
        createdAt: 1500,
      })
      /* Simulate first delivery failure -> must stay pending with exponential backoff >= 2000ms. */
      const firstDrain = await store1.drainOutbox(async () => {
        throw new Error('ECONNRESET transient')
      }, 5000)
      expect(firstDrain.failed).toBe(1)
      const pendingBeforeRestart = store1.listOutbox({ status: 'pending' })
      expect(pendingBeforeRestart.length).toBe(1)
      expect(pendingBeforeRestart[0].attempts).toBe(1)
      expect(pendingBeforeRestart[0].nextRetryAt).toBeGreaterThanOrEqual(7000)
    } finally {
      if (bridge1) await bridge1.close()
      await root1.fiber.dispose()
    }

    /* Boot #2: Brand-new service & studio-bridge from SAME files! */
    const root2 = new Context()
    let bridge2: Record<string, any> | null = null
    try {
      const amadeus2 = new AmadeusOrchestrationService(root2, {})
      ;(amadeus2 as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      const reattachedSessions: string[] = []
      ;(amadeus2 as any).attachSessionRealtimeWatch = (sid: string) => {
        reattachedSessions.push(sid)
        return { ok: true, realtimeAttached: true, source: 'mock-boot' }
      }
      ;(amadeus2 as any).probeSessionLive = async (sid: string) => {
        if (sid === 'sess-new-finished') {
          return {
            ok: true,
            sessionId: sid,
            running: false,
            latestAssistantText: '构建全部通过，产物已生成。',
            recentMessages: [{ role: 'assistant', text: '构建全部通过，产物已生成。' }],
          }
        }
        return {
          ok: true,
          sessionId: sid,
          running: false,
          latestAssistantText: '',
          recentMessages: [],
        }
      }

      const deliveredToRouter: string[] = []
      const mockAgents2 = createMockAgentsForM14({
        onFollowup: (msg, rt) => {
          const txt = (msg.content ?? []).map((p: any) => p.text || '').join('')
          deliveredToRouter.push(txt)
          rt.emitStream({ type: 'start', attemptId: 'att-outbox', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-outbox', '收到汇报，我来转告你。', 0)
          rt.emitStream({ type: 'end', attemptId: 'att-outbox', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge2 = await createStudioBridge({
        amadeus: amadeus2,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents2.service,
        settingsPath,
        chatLedgerPath: ledgerPath,
        knowledgeIndexPath,
        storedWorkPath,
        standingIntentionsPath: intentionsPath,
        durableExecutionPath: durablePath,
      })
      const addr2 = await bridge2.listen(0, '127.0.0.1')
      const base2 = `http://127.0.0.1:${addr2.port}`

      /* 1. Pure visual watch (WITHOUT standingIntention), duplexStreamMode, and multi-step Goal restored on boot! */
      const stateRes = await fetch(`${base2}/api/state`)
      const stateJson = (await stateRes.json()) as any
      expect(stateJson.duplexStreamMode).toBe('simultaneous-overlap')
      const watchIds = (stateJson.vision?.activeVisualWatches || []).map((w: any) => w.watchId)
      expect(watchIds).toContain('pure-watch-m14')
      const goalsAfterRestart = ((await (await fetch(`${base2}/api/react/goals`)).json()) as any).goals || []
      const restoredGoal = goalsAfterRestart.find((g: any) => g.title === '跨重启多步目标验证')
      expect(restoredGoal).toBeTruthy()
      expect(restoredGoal.reportingPreference).toBe('every-step')

      /* 2. Boot reconciliation runs oldest-first, creates side-effect-safe recoveryNote for interrupted work,
       *    and turns already-completed offline session into ready + Outbox item! */
      const rec = await bridge2.reconcileDurableWorkOnBoot({ nowMs: 8000 })
      expect(rec.orderProcessed.indexOf('work-old-running')).toBeLessThan(rec.orderProcessed.indexOf('work-new-finished'))
      expect(rec.recoveredRunning).toContain('work-old-running')
      expect(rec.completedOnBoot).toContain('work-new-finished')
      expect(reattachedSessions).toContain('sess-old-interrupted')

      const worksRes = await fetch(`${base2}/api/durable/works`)
      const worksJson = (await worksRes.json()) as any
      const oldWork = worksJson.works.find((w: any) => w.workId === 'work-old-running')
      const doneWork = worksJson.works.find((w: any) => w.workId === 'work-new-finished')
      expect(oldWork.assignmentStatus).toBe('host-restarted')
      expect(oldWork.recoveryCount).toBeGreaterThanOrEqual(1)
      expect(String(oldWork.recoveryNote || '')).toMatch(/核查|只读|副作用/)
      expect(doneWork.stage).toBe('ready')
      expect(doneWork.assignmentStatus).toBe('ended')

      /* 3. Drain Outbox after backoff -> delivers both items in FIFO order and is idempotent on 2nd pass! */
      const drain1 = await bridge2.drainDurableOutbox(10_000)
      expect(drain1.delivered).toBe(2)
      expect(deliveredToRouter.length).toBeGreaterThanOrEqual(1)
      const drain2 = await bridge2.drainDurableOutbox(12_000)
      expect(drain2.delivered).toBe(0)

      /* 4. Prompt-cache friendly: static workspace-frame declares myDurableWorkSummary contract & incremental inject() delivers live durable works! */
      await fetch(`${base2}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '目前后台有哪些任务？' }),
      }).then((r) => r.text())
      const frameText = mockAgents2.readPromptSection('amadeus/workspace-frame')
      expect(frameText).toContain('myDurableWorkSummary')
      const injectedText = mockAgents2.injectCalls.map((c) => c.text).join('\n')
      expect(injectedText).toContain('work-old-running')
    } finally {
      if (bridge2) await bridge2.close()
      await root2.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M14-T4: Preserves blocked/failed works across restart without wiping, auto-restarting, or locking tools, unlocks on human reply/retry, and enforces quiet intermediate attention budget', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m14-t4-'))
    const durablePath = join(tmpDir, 'durable.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')
    const settingsPath = join(tmpDir, 'settings.json')
    const ledgerPath = join(tmpDir, 'ledger.jsonl')
    const knowledgeIndexPath = join(tmpDir, 'knowledge.json')

    const createDurable = (orchestrationExports as any).createDurableExecutionStore
    expect(typeof createDurable).toBe('function')

    const seedStore = createDurable({ filePath: durablePath })
    seedStore.upsertWork({
      workId: 'work-blocked-1',
      title: '需要人工决定架构',
      sessionId: 'sess-blk-1',
      workspaceId: 'ws-main',
      cwd: 'D:\\ws\\main',
      stage: 'blocked',
      assignmentStatus: 'ended',
      humanHoldReason: '等待确认数据库迁移方案',
      createdAt: 1000,
    })
    seedStore.upsertWork({
      workId: 'work-failed-1',
      title: '远程构建失败作业',
      sessionId: 'sess-fail-1',
      workspaceId: 'ws-main',
      cwd: 'D:\\ws\\main',
      stage: 'failed',
      assignmentStatus: 'ended',
      lastError: 'exit code 1',
      humanHoldReason: '命令执行失败等待人工处理',
      createdAt: 2000,
    })

    const root = new Context()
    let bridge: Record<string, any> | null = null
    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      const mockAgents = createMockAgentsForM14()

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        settingsPath,
        chatLedgerPath: ledgerPath,
        knowledgeIndexPath,
        storedWorkPath,
        durableExecutionPath: durablePath,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. Reconcile preserves blocked & failed untouched (no wipe, no auto-restart, toolsLocked: false). */
      const rec = await bridge.reconcileDurableWorkOnBoot({ nowMs: 5000 })
      expect(rec.preservedOnHold).toContain('work-blocked-1')
      expect(rec.preservedOnHold).toContain('work-failed-1')
      expect(rec.recoveredRunning).not.toContain('work-blocked-1')
      expect(rec.recoveredRunning).not.toContain('work-failed-1')

      const beforeJson = (await (await fetch(`${base}/api/durable/works`)).json()) as any
      const blkBefore = beforeJson.works.find((w: any) => w.workId === 'work-blocked-1')
      const failBefore = beforeJson.works.find((w: any) => w.workId === 'work-failed-1')
      expect(blkBefore.stage).toBe('blocked')
      expect(blkBefore.toolsLocked).toBe(false)
      expect(blkBefore.recoveryCount).toBe(0)
      expect(failBefore.stage).toBe('failed')
      expect(failBefore.toolsLocked).toBe(false)
      expect(failBefore.recoveryCount).toBe(0)

      /* 2. Human message releases blocked hold -> working & records unreadInputs. */
      const hmRes = await fetch(`${base}/api/durable/works/human-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workId: 'work-blocked-1', text: '采用方案 A，继续执行' }),
      })
      expect(hmRes.status).toBe(200)
      const hmJson = (await hmRes.json()) as any
      expect(hmJson.work.stage).toBe('working')
      expect(hmJson.work.humanHoldReason).toBeNull()
      expect(hmJson.work.unreadInputs.some((i: any) => i.fromHuman && i.text.includes('方案 A'))).toBe(true)

      /* 3. Explicit retry releases failed hold -> working & increments recoveryCount. */
      const retryRes = await fetch(`${base}/api/durable/works/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workId: 'work-failed-1' }),
      })
      expect(retryRes.status).toBe(200)
      const retryJson = (await retryRes.json()) as any
      expect(retryJson.work.stage).toBe('working')
      expect(retryJson.work.humanHoldReason).toBeNull()
      expect(retryJson.work.recoveryCount).toBe(1)

      /* 4. Attention budget: default reportingPreference stays quiet on routine step-started / step-completed, speaks only once on terminal completed! */
      const goalRes = await fetch(`${base}/api/react/goals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '默认注意力预算任务',
          objective: '执行两步只读检查并汇总',
          reportingPreference: 'default',
          steps: [
            { title: '步骤1查知识', kind: 'query-knowledge', prompt: '查询状态' },
            { title: '步骤2查知识', kind: 'query-knowledge', prompt: '复核状态' },
          ],
        }),
      })
      expect(goalRes.status).toBe(200)
      const goalJson = (await goalRes.json()) as any
      const goalId = goalJson.goal.goalId
      for (let i = 0; i < 40; i += 1) {
        const listRes = (await (await fetch(`${base}/api/react/goals`)).json()) as any
        const g = (listRes.goals || []).find((x: any) => x.goalId === goalId)
        if (g && (g.status === 'completed' || g.status === 'failed')) break
        await new Promise((r) => setTimeout(r, 40))
      }
      const evJson = (await (await fetch(`${base}/api/react/events`)).json()) as any
      const goalEvents = (evJson.events || []).filter((e: any) => e.goalId === goalId)
      const intermediateSpokes = goalEvents.filter(
        (e: any) => (e.eventKind === 'step-started' || e.eventKind === 'step-completed') && e.spokeAloud === true,
      )
      const finalSpokes = goalEvents.filter((e: any) => e.eventKind === 'completed' && e.spokeAloud === true)
      expect(intermediateSpokes.length).toBe(0)
      expect(finalSpokes.length).toBe(1)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
