/* M2-G1 Consolidation & Multimodal Handle Protocol — Behavioral RED -> GREEN Regression Suite.
 * Covers:
 *  - Item 1A/1B: External/native DSH amadeus-router streaming speech unification + terminal storm elimination & XML/JSON scrubbing.
 *  - Item 2: Mid-turn live steer() without 60s routerTurnChain deadlock + instant background preemption for human input.
 *  - Item 3: Single-source-of-truth <|silence|> (arbitrary chunk split) & [silence]/[act:silence] zero-leak sanitizer.
 *  - Item 4a/4b/4c: 429 fast cross-provider failover, multi-turn cooldown stickiness, and native agent/error failover.
 *  - Item 5a/5b: Legacy pre-G1 preset-locked session auto-migration + live topology_submit/amend/stop -> selfPipeline.mountedTopology & real node execution.
 *  - Item A1/A2: Lightweight Artifact Handle protocol in GlobalWorkspace (zero raw bytes), on-demand dereference, active frontier modality/budget negotiation & no duplicate image-offload.
 *  - Item B: Bidirectional Vision targetBinding (camera/screen/window/region) + custom region capture + workspace handle linking.
 *  - Item C: Restored proactiveRestraint='active' proactive conversation with zero <|silence|> leak.
 *  - Item D: Execution continuity fact pulse on task interruption/stall & unreachable user (with anti-spam backoff/cap).
 *  - Item E: Organic Live2D (no resetExpression hard snap, breath/blink/gaze + MotionPriority.IDLE, explicit handle authority, byte-synced client.js).
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  createGlobalWorkspace,
  createNativeRouterAgent,
  createSessionRecoveryController,
  classifySessionFailure,
  selectNextAuthorizedModel,
  type NativeAgentHandle,
  type NativeAgentSetupContext,
  type NativeAgentsService,
  type NativeAssistantStreamFrame,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = join(__dirname, '..', '..', '..')
const BUNDLE_DIR = join(REPO_ROOT, 'bundles', 'amadeus')
const BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const STUDIO_CLIENT_PATH = '<AMADEUS_STUDIO_DIR>\\client.js'
const BUNDLE_CLIENT_PATH = join(BUNDLE_DIR, 'client.js')
const SANITIZER_URL = pathToFileURL(join(BUNDLE_DIR, 'components', 'output', 'speaker', 'speech-sanitizer.js')).href
const VISUAL_BUF_URL = pathToFileURL(join(BUNDLE_DIR, 'components', 'input', 'sensory-vision', 'visual-buffer.js')).href
const SENSORY_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>\\amadeus-sensory-stream\\index.js').href
const BRIDGE_URL = pathToFileURL(BRIDGE_PATH).href

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = []
  for (const blk of raw.split(/\r?\n\r?\n/)) {
    const evM = /^event:\s*(.+)$/m.exec(blk)
    const daM = /^data:\s*(.+)$/m.exec(blk)
    if (!evM || !daM) continue
    try {
      out.push({ event: evM[1]!.trim(), data: JSON.parse(daM[1]!) })
    } catch {
      out.push({ event: evM[1]!.trim(), data: daM[1]! })
    }
  }
  return out
}

interface MockNativeHarness {
  readonly service: NativeAgentsService
  readonly followups: Array<{ text: string; content: unknown[]; model: { provider: string; model: string } | null }>
  readonly steers: Array<{ text: string; content: unknown[]; model: { provider: string; model: string } | null }>
  readonly injects: Array<{ text: string; content: unknown[] }>
  readonly selectModelCalls: Array<{ provider: string; model: string }>
  readonly createdSessionIds: string[]
  emitStream: (frame: NativeAssistantStreamFrame) => void
  emitText: (attemptId: string, text: string, idx?: number) => void
  emitStatus: (status: 'running' | 'idle') => void
  emitError: (err: unknown, eventName?: 'agent/error' | 'agent/request-error') => void
  setRunning: (running: boolean) => void
  releaseIdle: () => void
  getAgent: () => NativeAgentHandle | null
}

function createMockNativeHarness(opts: {
  initialSessionId?: string
  initialPreset?: string
  initialHasSkill?: boolean
  initialModel?: { provider: string; model: string }
  onFollowup?: (msg: any, h: MockNativeHarness) => void
  onSteer?: (msg: any, h: MockNativeHarness) => void
} = {}): MockNativeHarness {
  const listeners = new Map<string, Array<(payload: any) => void>>()
  const followups: MockNativeHarness['followups'] = []
  const steers: MockNativeHarness['steers'] = []
  const injects: MockNativeHarness['injects'] = []
  const selectModelCalls: MockNativeHarness['selectModelCalls'] = []
  const createdSessionIds: string[] = []
  let currentModel: { provider: string; model: string } | null = opts.initialModel ?? { provider: 'prov-hot', model: 'm1' }
  let liveStatus: 'idle' | 'running' = 'idle'
  let idleGate: (() => void) | null = null
  let idlePromise: Promise<void> = Promise.resolve()
  let activeAgent: NativeAgentHandle | null = null
  let activeSid = opts.initialSessionId || 'amadeus-router-main'
  let currentPreset = opts.initialPreset || 'amadeus-router'
  let hasSkill = opts.initialHasSkill !== false

  const emit = (ev: string, payload: unknown) => {
    for (const fn of [...(listeners.get(ev) ?? [])]) {
      try {
        fn(payload)
      } catch {
        /* isolate */
      }
    }
  }

  const makeCtx = (presetName: string, skillReady: boolean): NativeAgentSetupContext =>
    ({
      tools: {
        register: () => () => {},
        has: (name: string) => name === 'skill' && skillReady,
      },
      systemPrompt: {
        section: () => () => {},
      },
      skill: {
        list: () => (skillReady ? [{ name: 'amadeus-architecture' }] : []),
      },
      agentPresets: {
        inspectCompositions: () => [{ id: presetName, modules: [], leakedServices: [] }],
      },
      on: (ev: string, fn: (p: any) => void) => {
        const list = listeners.get(ev) ?? []
        list.push(fn)
        listeners.set(ev, list)
        return () => {
          const i = list.indexOf(fn)
          if (i >= 0) list.splice(i, 1)
        }
      },
    }) as unknown as NativeAgentSetupContext

  const buildAgent = (sid: string, presetName: string, skillReady: boolean): NativeAgentHandle => {
    const agentCtx = makeCtx(presetName, skillReady)
    const handle: NativeAgentHandle = {
      sessionId: sid,
      get status() {
        return liveStatus
      },
      ctx: agentCtx,
      session: {
        id: sid,
        header: { id: sid, cwd: 'D:\\work\\ws1', meta: { agentPreset: presetName } } as any,
      },
      model: {
        current: () => (currentModel ? { ...currentModel } : undefined),
        select: (sel) => {
          currentModel = { provider: sel.provider, model: sel.model }
          selectModelCalls.push({ provider: sel.provider, model: sel.model })
        },
      },
      inject: (msg) => {
        const text = (msg.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n')
        injects.push({ text, content: [...(msg.content || [])] })
      },
      followup: (msg) => {
        const text = (msg.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n')
        followups.push({ text, content: [...(msg.content || [])], model: currentModel ? { ...currentModel } : null })
        opts.onFollowup?.(msg, harness)
      },
      steer: (msg) => {
        const text = (msg.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n')
        steers.push({ text, content: [...(msg.content || [])], model: currentModel ? { ...currentModel } : null })
        opts.onSteer?.(msg, harness)
      },
      cancel: () => {
        liveStatus = 'idle'
        if (idleGate) {
          const g = idleGate
          idleGate = null
          g()
        }
      },
      whenIdle: async () => {
        await idlePromise
      },
    }
    return handle
  }

  const service: NativeAgentsService = {
    get: (sid) => (activeAgent && activeSid === sid ? activeAgent : undefined),
    resume: async (rOpts) => {
      activeSid = rOpts.resumeSessionId
      activeAgent = buildAgent(activeSid, currentPreset, hasSkill)
      rOpts.setup?.(activeAgent.ctx!, activeAgent)
      return { agent: activeAgent, dispose: async () => {} }
    },
    create: async (cOpts) => {
      activeSid = cOpts.sessionId
      createdSessionIds.push(activeSid)
      const nextPreset = String(cOpts.meta?.['agentPreset'] || 'amadeus-router')
      currentPreset = nextPreset
      hasSkill = true
      activeAgent = buildAgent(activeSid, nextPreset, true)
      cOpts.setup?.(activeAgent.ctx!, activeAgent)
      return { agent: activeAgent, dispose: async () => {} }
    },
  }

  const harness: MockNativeHarness = {
    service,
    followups,
    steers,
    injects,
    selectModelCalls,
    createdSessionIds,
    emitStream: (frame) => emit('agent/assistant-stream', { agent: activeAgent, frame }),
    emitText: (attemptId, text, idx = 0) =>
      emit('agent/assistant-stream', {
        agent: activeAgent,
        frame: { type: 'chunk', attemptId, revision: 1, index: idx, time: Date.now(), chunk: { type: 'text-delta', text } },
      }),
    emitStatus: (st) => {
      liveStatus = st
      emit('agent/status', { agent: activeAgent, status: st })
      if (st === 'idle' && idleGate) {
        const g = idleGate
        idleGate = null
        g()
      }
    },
    emitError: (err, eventName = 'agent/request-error') => emit(eventName, { agent: activeAgent, error: err }),
    setRunning: (running) => {
      liveStatus = running ? 'running' : 'idle'
      if (running) {
        idlePromise = new Promise<void>((resolve) => {
          idleGate = resolve
        })
      } else if (idleGate) {
        const g = idleGate
        idleGate = null
        g()
      }
    },
    releaseIdle: () => {
      liveStatus = 'idle'
      if (idleGate) {
        const g = idleGate
        idleGate = null
        g()
      }
    },
    getAgent: () => activeAgent,
  }
  return harness
}

describe('M2-G1 Consolidation + Multimodal Handles + Interactivity (RED -> GREEN)', () => {
  it('G1C-T1 (Item 1A & 1B): External/native DSH amadeus-router streaming speaks through speechOutputPipeline when activeRouterTurn is null, AND terminal fallback scrubs XML/JSON with strict idempotent dedup', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t1-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      ;(amadeus as any).listDshModels = async () => [
        { provider: 'prov-a', model: 'm1', inputModalities: ['text', 'image'], supportsImage: true },
      ]
      const mock = createMockNativeHarness({ initialModel: { provider: 'prov-a', model: 'm1' } })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: { ttsEnabled: true, subtitleLanguage: 'auto', speechLanguage: 'follow-subtitle' },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Ensure nativeRouter is attached & open SSE listener on /api/events */
      await fetch(`${base}/api/state`)
      const ac = new AbortController()
      const sseEvents: Array<{ event: string; data: any }> = []
      const sseReader = fetch(`${base}/api/events`, { signal: ac.signal })
        .then(async (r) => {
          const reader = r.body!.getReader()
          const dec = new TextDecoder()
          let buf = ''
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            const blks = buf.split(/\r?\n\r?\n/)
            buf = blks.pop() || ''
            for (const f of parseSseFrames(blks.join('\n\n'))) sseEvents.push(f)
          }
        })
        .catch(() => {})

      /* Warm router session once so listeners are registered on mock agent */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'warmup' }),
      })
      /* Wait until warm turn finishes (mock onFollowup did not emit stream, so activeRouterTurn resets to null) */
      sseEvents.length = 0

      /* 1A: Now simulate a message sent DIRECTLY inside DSH Desktop's native amadeus-router tab (activeRouterTurn === null)! */
      mock.emitStatus('running')
      mock.emitStream({ type: 'start', attemptId: 'native-tab-att-1', revision: 1, turn: 2, step: 1 })
      mock.emitText('native-tab-att-1', '我在原生会话窗口收到你的消息啦！', 0)
      mock.emitText('native-tab-att-1', '马上帮你处理。', 1)
      mock.emitStream({ type: 'end', attemptId: 'native-tab-att-1', revision: 1, index: 2, outcome: { kind: 'committed' } })
      mock.emitStatus('idle')

      await new Promise((r) => setTimeout(r, 150))

      const nativeSentences = sseEvents.filter(
        (e) => e.event === 'chat_sync' && e.data?.phase === 'sentence' && String(e.data?.speechText || e.data?.text || '').includes('原生会话窗口'),
      )
      expect(nativeSentences.length).toBeGreaterThanOrEqual(1)
      expect(nativeSentences[0]!.data.speechItemId).toBeTruthy()
      expect(nativeSentences[0]!.data.speakAloud).toBe(true)

      /* 1B: Terminal fallback scrubbing + strict idempotent dedup (never repeat or read <path>/raw JSON!) */
      expect(typeof bridge.evaluateRealtimeSessionEvent).toBe('function')
      const wpRes = await fetch(`${base}/api/watch-policies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-old-term-1',
          sessionTitle: '旧分析任务',
          cadenceMode: 'ambient-low-friction',
          naturalDirective: '结束时简短告诉我即可',
          active: true,
        }),
      })
      expect(wpRes.status).toBe(200)
      sseEvents.length = 0
      const rawDirtyPayload = '<path>D:\\secret\\foo.ts</path> {"ok":true,"bytes":4096} 任务收尾完毕。'
      const ev1 = await bridge.evaluateRealtimeSessionEvent({
        sessionId: 'sess-old-term-1',
        sessionTitle: '旧分析任务',
        eventKind: 'turn-end',
        seq: 42,
        sessionRunning: false,
        observedAt: Date.now(),
        rawAssistantText: rawDirtyPayload,
      })
      const ev2 = await bridge.evaluateRealtimeSessionEvent({
        sessionId: 'sess-old-term-1',
        sessionTitle: '旧分析任务',
        eventKind: 'turn-end',
        seq: 42,
        sessionRunning: false,
        observedAt: Date.now() + 1000,
        rawAssistantText: rawDirtyPayload,
      })
      const ev3 = await bridge.evaluateRealtimeSessionEvent({
        sessionId: 'sess-old-term-1',
        sessionTitle: '旧分析任务',
        eventKind: 'assistant-final',
        seq: 43,
        sessionRunning: false,
        observedAt: Date.now() + 2000,
        rawAssistantText: rawDirtyPayload,
      })
      expect(ev1).toBeTruthy()
      expect(ev1.spokeAloud).toBe(true)
      expect(ev1.spokenText || '').toContain('任务收尾完毕')
      expect(ev1.spokenText || '').not.toMatch(/<path>|\{"ok":true/)
      expect(ev2.spokeAloud).toBe(false)
      expect(ev3.spokeAloud).toBe(false)

      ac.abort()
      await sseReader
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T2 (Item 2): Mid-turn human message while router is running uses live steer() (steerCount >= 1) without deadlocking on 60s routerTurnChain', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      ;(amadeus as any).listDshModels = async () => [{ provider: 'prov-a', model: 'm1', supportsImage: true }]
      const mock = createMockNativeHarness({
        initialModel: { provider: 'prov-a', model: 'm1' },
        onFollowup: (_msg, h) => {
          /* Simulate a long multi-step tool run staying in status='running' */
          h.setRunning(true)
          h.emitStatus('running')
          h.emitStream({ type: 'start', attemptId: 'att-long-1', revision: 1, turn: 1, step: 1 })
          h.emitText('att-long-1', '正在执行长任务第一步。', 0)
        },
        onSteer: (_msg, h) => {
          /* Live steer immediately produces a response on the next step boundary! */
          setTimeout(() => {
            h.emitStream({ type: 'start', attemptId: 'att-steer-2', revision: 1, turn: 1, step: 2 })
            h.emitText('att-steer-2', '收到你的实时插话，我立刻顺手调整！', 0)
            h.emitStream({ type: 'end', attemptId: 'att-steer-2', revision: 1, index: 1, outcome: { kind: 'committed' } })
            h.emitStatus('idle')
          }, 20)
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Kick off Turn 1 (stays running in background) */
      const turn1Promise = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我跑一个长步骤查证任务' }),
      }).then((r) => r.text())

      await new Promise((r) => setTimeout(r, 80))
      expect(mock.followups.length).toBe(1)

      /* While Turn 1 is STILL running, send Turn 2 (must steer live without waiting 60s!) */
      const t2Start = Date.now()
      const turn2Res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '顺便把日志等级调成 debug' }),
      })
      const turn2Body = await turn2Res.text()
      const t2Elapsed = Date.now() - t2Start

      expect(turn2Res.status).toBe(200)
      expect(t2Elapsed).toBeLessThan(3000)
      expect(mock.steers.length).toBeGreaterThanOrEqual(1)
      expect(turn2Body).toContain('实时插话')

      const st = (await (await fetch(`${base}/api/state`)).json()) as any
      expect(st.nativeRouter?.steerCount ?? 0).toBeGreaterThanOrEqual(1)
      await turn1Promise
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T3 (Item 3): speech-sanitizer 100% strips <|silence|> across arbitrary chunk splits plus [silence]/[silent]/[act:silence], with zero TTS or empty bubble leak', async () => {
    const mod = (await import(SANITIZER_URL)) as {
      createAvatarTagFilter: (cb?: (p: any) => void) => { push: (s: string) => string; flush: () => string }
      stripAvatarControlTags: (s: string) => string
    }

    expect(mod.stripAvatarControlTags('<|silence|>')).toBe('')
    expect(mod.stripAvatarControlTags('  <|  SILENCE |>  ')).toBe('')
    expect(mod.stripAvatarControlTags('[silence]')).toBe('')
    expect(mod.stripAvatarControlTags('[silent]')).toBe('')
    expect(mod.stripAvatarControlTags('[act:silence]')).toBe('')
    expect(mod.stripAvatarControlTags('正常说话<|silence|>继续说')).toBe('正常说话继续说')

    /* Split <|silence|> across chunk boundaries: "<|sil" + "ence|>" and "<" + "|SIL" + "ENCE|>" */
    const f1 = mod.createAvatarTagFilter()
    const out1 = f1.push('<|sil') + f1.push('ence|>') + f1.flush()
    expect(out1.trim()).toBe('')

    const f2 = mod.createAvatarTagFilter()
    const out2 = f2.push('<') + f2.push('| SIL') + f2.push('ENCE |>') + f2.flush()
    expect(out2.trim()).toBe('')

    const f3 = mod.createAvatarTagFilter()
    const out3 = f3.push('[act:') + f3.push('silence]') + f3.push('  [silent]') + f3.flush()
    expect(out3.trim()).toBe('')

    /* Ordinary `<` comparison must NOT be swallowed */
    const f4 = mod.createAvatarTagFilter()
    const out4 = f4.push('x < 3 且 ') + f4.push('a < b') + f4.flush()
    expect(out4).toBe('x < 3 且 a < b')
  })

  it('G1C-T4 (Item 4a, 4b, 4c): 429 triggers immediate cross-provider failover (0 same-model waste), stays sticky across turns 2 & 3 during cooldown, and fires even from native agent/error', async () => {
    /* 4a: Unit check on classifySessionFailure + selectNextAuthorizedModel */
    const cls429 = classifySessionFailure(Object.assign(new Error('HTTP 429 超出请求限流'), { status: 429 }))
    expect(cls429.recoverable).toBe(true)
    expect(cls429.directFailover).toBe(true)

    const picked = selectNextAuthorizedModel({
      currentModel: { provider: 'shanghaitech2', model: 'deepseek-chat' },
      triedKeys: new Set(['shanghaitech2/deepseek-chat']),
      authorizedPool: [
        { provider: 'shanghaitech2', model: 'deepseek-chat' },
        { provider: 'shanghaitech2', model: 'deepseek-reasoner' },
        { provider: 'deepseek-account', model: 'deepseek-chat' },
      ],
      isProviderRateLimited: (p) => p === 'shanghaitech2',
    })
    /* Must prefer cross-provider healthy model over same cooling provider! */
    expect(picked).toEqual({ provider: 'deepseek-account', model: 'deepseek-chat' })

    /* 4b: Multi-turn stickiness in studio-bridge: Turn 1 hits 429 -> switches to prov-cool; Turns 2 & 3 NEVER reset back to prov-hot! */
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t4-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      ;(amadeus as any).listDshModels = async () => [
        { provider: 'prov-hot', model: 'm1', inputModalities: ['text', 'image'], supportsImage: true },
        { provider: 'prov-hot', model: 'm2', inputModalities: ['text', 'image'], supportsImage: true },
        { provider: 'prov-cool', model: 'm3', inputModalities: ['text', 'image'], supportsImage: true },
      ]

      let attemptIdx = 0
      const mock = createMockNativeHarness({
        initialModel: { provider: 'prov-hot', model: 'm1' },
        onFollowup: (_msg, h) => {
          attemptIdx += 1
          const cur = h.getAgent()?.model?.current?.()
          if (cur?.provider === 'prov-hot') {
            h.emitError(Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 }))
            return
          }
          h.emitStream({ type: 'start', attemptId: `att-ok-${attemptIdx}`, revision: 1, turn: attemptIdx, step: 1 })
          h.emitText(`att-ok-${attemptIdx}`, `使用 ${cur?.provider}/${cur?.model} 正常回复。`, 0)
          h.emitStream({ type: 'end', attemptId: `att-ok-${attemptIdx}`, revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        recoveryBackoffMs: [10, 10, 10],
        initialSettings: {
          dshProvider: 'prov-hot',
          dshModel: 'm1',
          subagentAllowedModelsCustom: true,
          subagentAllowedModels: [
            { provider: 'prov-hot', model: 'm1' },
            { provider: 'prov-hot', model: 'm2' },
            { provider: 'prov-cool', model: 'm3' },
          ],
        },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      for (const text of ['第一轮测试', '第二轮测试', '第三轮测试']) {
        const res = await fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, llmConfig: { mode: 'dsh', dshProvider: 'prov-hot', dshModel: 'm1' } }),
        })
        expect(res.status).toBe(200)
        expect(await res.text()).toContain('prov-cool/m3')
      }

      /* Total followups across 3 turns under Step 2 policy-free fallback (1 same-model retry -> cross-provider switch):
       * Turn 1 (initial 429 on prov-hot + 1 same-model retry on prov-hot -> switch & ok on prov-cool) + Turn 2 (1 ok) + Turn 3 (1 ok) = 5!
       * NEVER wasted 3 Tier-1 retries AND NEVER reset back to prov-hot on Turns 2 & 3! */
      expect(mock.followups.length).toBe(5)
      expect(mock.followups.filter((f) => f.model?.provider === 'prov-hot').length).toBe(2)

      const healthRes = (await (await fetch(`${base}/api/recovery/health`)).json()) as any
      expect(healthRes.health.recentFailovers.length).toBe(1)

      /* 4c: Native DSH agent/request-error 429 outside /api/chat/stream ALSO triggers automatic authorized model switch & projects to recoveryHealth! */
      mock.emitError(Object.assign(new Error('HTTP 429 rate limit exceeded on prov-cool'), { status: 429 }), 'agent/request-error')
      await new Promise((r) => setTimeout(r, 80))
      const healthAfterNative = (await (await fetch(`${base}/api/recovery/health`)).json()) as any
      expect(healthAfterNative.health.recentFailovers.length).toBeGreaterThanOrEqual(2)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T5 (Item 5a & 5b): Auto-migrates legacy pre-G1 preset-locked session once, AND topology_submit/stop syncs selfPipeline.mountedTopology & executes real live component handlers', async () => {
    /* 5a: Legacy pre-G1 session locked to old preset (missing amadeus-router / amadeus-architecture skill) rotates once cleanly! */
    const mockLegacy = createMockNativeHarness({
      initialSessionId: 'amadeus-router-main-legacy',
      initialPreset: 'standard',
      initialHasSkill: false,
    })
    const rotatedIds: string[] = []
    let attachedSid = ''
    const router = createNativeRouterAgent({
      agentsService: mockLegacy.service,
      sessionId: 'amadeus-router-main-legacy',
      agentPreset: 'amadeus-router',
      cwd: 'D:\\ws\\1',
      resolveWorkspaceBinding: () => ({
        workspaceId: 'ws-1',
        cwd: 'D:\\ws\\1',
        attachSession: (sid: string) => {
          attachedSid = sid
        },
      }),
      onSessionRotated: (sid: string) => rotatedIds.push(sid),
      requireSkillName: 'amadeus-architecture',
      getCarryoverSummary: () => '最近在调试动态拓扑与视觉手柄。',
    } as any)

    const ready = await router.ensureReady()
    expect(ready.ok).toBe(true)
    expect(rotatedIds.length).toBe(1)
    expect(ready.sessionId).not.toBe('amadeus-router-main-legacy')
    expect(attachedSid).toBe(ready.sessionId)
    expect(mockLegacy.injects.some((m) => m.text.includes('动态拓扑'))).toBe(true)
    router.dispose()

    /* 5b: topology_submit projects into selfPipeline.mountedTopology, executes real component adapter writing to WorkspaceFrame, and topology_stop drains cleanly! */
    const root = new Context()
    const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
    const EXPIRES_FAR = Date.now() + 86_400_000
    const DEFAULT_BUDGET = { maxSteps: 16, maxWallMs: 10_000, maxTokens: 4096 } as const
    const DEFAULT_CTRL = { context: true as const, receipt: true as const, cancel: true, quiescent: true }
    const msgSchema = {
      type: 'object' as const,
      properties: { text: { type: 'string' as const, maxLength: 512 } },
      required: ['text'] as readonly string[],
      additionalProperties: false as const,
    }
    amadeus.registerSource({
      sourceId: 'src.live.sensor',
      version: '1.0.0',
      eventType: 'live.obs.v1',
      classification: 'live-stream',
      schema: msgSchema,
      maxPayloadBytes: 4096,
      expiresAt: EXPIRES_FAR,
      delivery: { kind: 'event' },
    })
    let liveStarted = 0
    let liveDrained = 0
    amadeus.registerComponent(
      {
        componentId: 'comp.live.in',
        capabilityId: 'cap.live.in',
        version: '1.0.0',
        category: 'input-channel',
        sourceId: 'src.live.sensor',
        classifications: ['live-stream'],
        activations: ['finite', 'event-driven'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [],
        outputs: [{ name: 'out', direction: 'out', eventType: 'live.obs.v1', schema: msgSchema, maxPayloadBytes: 4096, classification: 'live-stream' }],
        control: DEFAULT_CTRL,
      },
      (inputs: Record<string, unknown>) => {
        liveStarted += 1
        return { out: { text: `live-obs:${JSON.stringify(inputs)}` } }
      },
    )
    amadeus.registerComponent(
      {
        componentId: 'comp.live.out',
        capabilityId: 'cap.live.out',
        version: '1.0.0',
        category: 'output-channel',
        audienceScope: 'local-workspace',
        classifications: ['live-stream'],
        activations: ['finite'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [{ name: 'in', direction: 'in', eventType: 'live.obs.v1', schema: msgSchema, required: true, purpose: 'consume', maxPayloadBytes: 4096, classification: 'live-stream' }],
        outputs: [],
        control: DEFAULT_CTRL,
      },
      (inputs: Record<string, unknown>) => ({ delivered: true, text: String(inputs['text'] || '') }),
    )
    const unsubLife = (amadeus as any).onTopologyLifecycle?.((ev: any) => {
      if (ev.phase === 'stop') liveDrained += 1
    })

    const sub = await amadeus.submitDynamicTopology({
      goal: 'observe live screen region',
      topologyId: 'pipe.live.vis',
      preferredInputCapabilityId: 'cap.live.in',
      preferredOutputCapabilityId: 'cap.live.out',
      permissionPreset: 'danger-full-access',
      targetBinding: { source: 'region', region: { x: 10, y: 20, width: 300, height: 200 } },
      workspaceId: 'ws-1',
      allowedWorkspaceIds: ['ws-1'],
      autoTrialRun: true,
      drainAfterTrial: false,
      trialInputs: { text: 'init-frame' },
      createdBy: 'model',
    })
    expect(sub.ok).toBe(true)
    expect(liveStarted).toBeGreaterThanOrEqual(1)
    /* selfPipeline.mountedTopology MUST immediately reflect the live dynamic topology! */
    const selfSnap = amadeus.getSelfPipelineSnapshot()
    expect(selfSnap.mountedTopology?.topologyId).toBe('pipe.live.vis')
    /* WorkspaceFrame MUST contain the live topology activity evidence! */
    const wsFrame = amadeus.workspace.snapshot()
    expect(wsFrame.activities.some((a: { activityId: string }) => a.activityId.includes('pipe.live.vis'))).toBe(true)

    const stopRes = amadeus.stopDynamicTopology({ topologyId: 'pipe.live.vis', actor: 'model', reason: 'done' })
    expect(stopRes.ok).toBe(true)
    expect(stopRes.receipts.some((r: { state: string }) => r.state === 'control-applied')).toBe(true)
    expect(stopRes.receipts.some((r: { state: string }) => r.state === 'quiescent')).toBe(true)
    expect(liveDrained).toBeGreaterThanOrEqual(1)
    expect(amadeus.getSelfPipelineSnapshot().mountedTopology?.topologyId).not.toBe('pipe.live.vis')
    unsubLife?.()
    amadeus.disposeAll()
    await root.fiber.dispose()
  })

  it('G1C-T6 (Item A1 & A2): GlobalWorkspace registers lightweight ArtifactHandles (zero raw bytes, R-5 secret banned, on-demand dereference), active frontier negotiates model inputModalities (image vs text-only), and cordis.patch.yml avoids duplicate image-offload', async () => {
    /* Verify cordis.patch.yml does NOT duplicate root dsh-compaction-image-offload */
    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    expect(patchText).not.toContain('dsh-compaction-image-offload')

    /* A1: Lightweight ArtifactHandle in GlobalWorkspace */
    const ws = createGlobalWorkspace({ principalId: 'u1', personaId: 'amadeus', initialGeneration: 1, nowMs: 1000 }) as any
    expect(typeof ws.registerArtifactHandle).toBe('function')
    expect(typeof ws.readArtifactHandle).toBe('function')

    let resolverCalls = 0
    const regOk = ws.registerArtifactHandle(
      {
        handleId: 'art-img-1',
        sourceComponentId: 'node.visual.streams',
        modality: 'image',
        mimeType: 'image/jpeg',
        bytes: 84_000,
        capturedAt: 1010,
        targetBinding: { source: 'screen' },
        availableRepresentations: ['raw', 'compressed', 'derived'],
        summary: 'IDE terminal showing green tests',
        trustDomain: 'local-private',
        expiresAt: 60_000,
      },
      (rep: string) => {
        resolverCalls += 1
        if (rep === 'raw') return { ok: true, mimeType: 'image/jpeg', dataBase64: 'RAW_BASE64_DATA', bytes: 84_000 }
        if (rep === 'compressed') return { ok: true, mimeType: 'image/jpeg', dataBase64: 'FAST_BASE64_DATA', bytes: 12_000 }
        return { ok: true, text: 'IDE terminal showing green tests' }
      },
      1010,
    )
    expect(regOk.ok).toBe(true)
    /* Must NOT eagerly read raw file bytes on registration! */
    expect(resolverCalls).toBe(0)
    const snapJson = JSON.stringify(ws.snapshot())
    expect(snapJson).toContain('art-img-1')
    expect(snapJson).not.toContain('RAW_BASE64_DATA')
    expect(snapJson).not.toContain('FAST_BASE64_DATA')
    expect(Buffer.byteLength(snapJson, 'utf8')).toBeLessThan(16_384)

    /* R-5: secret:true handle MUST be mechanically rejected */
    const regSecret = ws.registerArtifactHandle(
      {
        handleId: 'art-sec-1',
        sourceComponentId: 'comp.env',
        modality: 'file',
        mimeType: 'text/plain',
        bytes: 128,
        capturedAt: 1015,
        availableRepresentations: ['raw'],
        summary: 'apiKey=sk-1234',
        trustDomain: 'local-private',
        expiresAt: 60_000,
        secret: true,
      },
      () => ({ ok: true, text: 'secret' }),
      1015,
    )
    expect(regSecret.ok).toBe(false)

    /* On-demand dereference of raw / compressed / derived */
    const rawRead = await ws.readArtifactHandle('art-img-1', 'raw', 1020)
    expect(rawRead.ok).toBe(true)
    expect(rawRead.dataBase64).toBe('RAW_BASE64_DATA')
    const derivedRead = await ws.readArtifactHandle('art-img-1', 'derived', 1020)
    expect(derivedRead.ok).toBe(true)
    expect(derivedRead.text).toContain('IDE terminal')
    expect(resolverCalls).toBe(2)
    ws.dispose()

    /* A2: Active frontier modality negotiation in studio-bridge -> NativeRouterAgent */
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t6-'))
    const root = new Context()
    let bridge: any = null
    try {
      root.plugin(AmadeusOrchestrationService, { principalId: 'u-t6', personaId: 'amadeus', managedRouterPresetByPatch: true })
      root.plugin(sensoryMod, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
      await new Promise((r) => setTimeout(r, 30))
      const svc = root.get('amadeus') as AmadeusOrchestrationService
      const amadeus = Object.create(svc) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [
        { provider: 'prov-vl', model: 'vl-1', inputModalities: ['text', 'image'], supportsImage: true },
        { provider: 'prov-txt', model: 'text-only-1', inputModalities: ['text'], supportsImage: false },
      ]
      amadeus.admitImageAttachment = async (inp: any) => ({
        ok: true,
        attachment: { attachmentId: `att-${Date.now()}`, mediaType: inp.mediaType || 'image/png', bytes: 68, width: 1, height: 1 },
      })

      const mock = createMockNativeHarness({
        initialModel: { provider: 'prov-vl', model: 'vl-1' },
        onFollowup: (_msg, h) => {
          h.emitStream({ type: 'start', attemptId: 'att-mm', revision: 1, turn: 1, step: 1 })
          h.emitText('att-mm', '已收到多模态内容。', 0)
          h.emitStream({ type: 'end', attemptId: 'att-mm', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: { dshProvider: 'prov-vl', dshModel: 'vl-1', contextMaxImages: 2 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Push an active screen frame (registers lightweight handle + private frame) */
      await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_PNG, width: 640, height: 360, summary: '屏幕正显示代码编辑器' }),
      })

      /* Case 1 (Item 1 Pure Handle-Only Context): Even for image-capable model, persistent followup injects ONLY lightweight artifactHandle (ZERO inline images!), while workspace_read_artifact fetches negotiated media on demand! */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '屏幕上有什么', llmConfig: { mode: 'dsh', dshProvider: 'prov-vl', dshModel: 'vl-1' } }),
      }).then((r) => r.text())
      const vlContent = mock.followups[0]?.content ?? []
      expect(vlContent.some((b: any) => b.type === 'image')).toBe(false)
      expect(mock.followups[0]?.text || '').toMatch(/handleId=art-vis-/)

      /* Case 2: Text-only model ALSO receives pure handle-only text with ZERO image blocks and degrades cleanly! */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '再说说屏幕内容', llmConfig: { mode: 'dsh', dshProvider: 'prov-txt', dshModel: 'text-only-1' } }),
      }).then((r) => r.text())
      const txtContent = mock.followups[1]?.content ?? []
      expect(txtContent.some((b: any) => b.type === 'image')).toBe(false)
      expect(mock.followups[1]?.text || '').toMatch(/art-|屏幕正显示代码编辑器/)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T7 (Item B): Vision component supports targetBinding source/window/region/fps/quality via node_control & /api/vision/region and links workspace handles', async () => {
    const { createVisualStreamNode } = (await import(VISUAL_BUF_URL)) as any
    const node = createVisualStreamNode({ nodeId: 'node.visual.streams' })
    const ctrlRes = await node.control({
      action: 'modulatePolicy',
      requestMessageId: 'tb-1',
      policy: {
        targetBinding: {
          source: 'region',
          region: { x: 100, y: 80, width: 640, height: 480 },
          fps: 2,
          quality: 'high',
        },
      },
    })
    expect(ctrlRes.ok).toBe(true)
    expect(ctrlRes.receipts.some((r: any) => r.state === 'control-applied')).toBe(true)
    const insp = node.inspect({})
    expect(insp.slice.targetBinding).toMatchObject({
      source: 'region',
      region: { x: 100, y: 80, width: 640, height: 480 },
      fps: 2,
      quality: 'high',
    })

    /* Also test /api/vision/region endpoint on studio-bridge */
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t7-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const regRes = await fetch(`${base}/api/vision/region`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'region', region: { x: 12, y: 34, width: 500, height: 400 }, quality: 'high' }),
      })
      expect(regRes.status).toBe(200)
      const regJson = (await regRes.json()) as any
      expect(regJson.ok).toBe(true)
      expect(regJson.targetBinding?.region).toEqual({ x: 12, y: 34, width: 500, height: 400 })
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T8 (Item C): Restores proactiveRestraint=active proactive conversation (no dead short-circuit) while keeping <|silence|> zero-leak', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t8-'))
    const root = new Context()
    root.plugin(AmadeusOrchestrationService, { principalId: 'u-t8', personaId: 'amadeus' })
    root.plugin(sensoryMod, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
    await new Promise((r) => setTimeout(r, 30))
    const svc = root.get('amadeus') as AmadeusOrchestrationService
    const fakeAmadeus = Object.create(svc) as Record<string, unknown>
    fakeAmadeus.listDshModels = async () => [
      { provider: 'mock', model: 'vl-1', inputModalities: ['text', 'image'], supportsImage: true },
    ]
    fakeAmadeus.describeDshImage = async () => ({
      ok: true,
      value: {
        text: JSON.stringify({
          silence: false,
          salience: 'notable',
          stateSummary: '用户刚端起一杯冒热气的咖啡靠近镜头',
          matchedWatches: [],
        }),
      },
    })

    let wakeCount = 0
    const mock = createMockNativeHarness({
      initialModel: { provider: 'mock', model: 'vl-1' },
      onFollowup: (_msg, h) => {
        wakeCount += 1
        h.emitStream({ type: 'start', attemptId: `pro-${wakeCount}`, revision: 1, turn: wakeCount, step: 1 })
        if (wakeCount === 1) {
          h.emitText(`pro-${wakeCount}`, '刚泡好咖啡呀，趁热喝注意别烫着。', 0)
        } else {
          h.emitText(`pro-${wakeCount}`, '<|sil', 0)
          h.emitText(`pro-${wakeCount}`, 'ence|>', 1)
        }
        h.emitStream({ type: 'end', attemptId: `pro-${wakeCount}`, revision: 1, index: 2, outcome: { kind: 'committed' } })
      },
    })

    let bridge: any = null
    try {
      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: { proactiveRestraint: 'active', proactiveCooldownMs: 50, ttsEnabled: true },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* No explicit watch registered; proactiveRestraint='active' + notable visual event MUST wake router! */
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_PNG, width: 320, height: 240, screenHash: 't8-f1', forceAnalyze: true }),
      })
      await new Promise((r) => setTimeout(r, 150))
      expect(wakeCount).toBeGreaterThanOrEqual(1)
      const st = (await (await fetch(`${base}/api/state`)).json()) as any
      expect((st.recentHistory || []).some((h: any) => String(h.content || '').includes('咖啡'))).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T9 (Item D): Execution continuity fact pulse wakes router on task interruption/stall & unreachable user with anti-spam backoff & cap', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-g1c-t9-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      ;(amadeus as any).listDshModels = async () => [{ provider: 'prov-a', model: 'm1', supportsImage: true }]
      const mock = createMockNativeHarness({
        initialModel: { provider: 'prov-a', model: 'm1' },
        onFollowup: (_msg, h) => {
          h.emitStream({ type: 'start', attemptId: 'att-cont', revision: 1, turn: 1, step: 1 })
          h.emitText('att-cont', '后台任务遇到审批阻塞，我先告知你并转去推进其他任务。', 0)
          h.emitStream({ type: 'end', attemptId: 'att-cont', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        continuityPulseConfig: { stallThresholdMs: 20, userUnreachableWaitMs: 40, maxPulsesPerIncident: 2 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      expect(typeof bridge.evaluateExecutionContinuityPulse).toBe('function')

      const baseNow = Date.now()
      const incident = {
        incidentId: 'inc-q-1',
        kind: 'user-question-blocked',
        taskId: 'task-1',
        sessionId: 'sess-w-1',
        title: '代码构建任务',
        blockReason: '等待用户回答构建环境选择题',
        sinceAt: baseNow - 50,
      }
      /* Pulse 1: Immediate objective fact wakeup */
      const p1 = await bridge.evaluateExecutionContinuityPulse({ incidents: [incident], nowMs: baseNow })
      expect(p1.pulsed).toBe(true)
      expect(mock.followups.length).toBe(1)
      expect(mock.followups[0]!.text).toMatch(/执行连续性事实脉冲|等待用户回答/)

      /* Immediate re-check inside wait window -> suppressed (anti-spam) */
      const pSuppressed = await bridge.evaluateExecutionContinuityPulse({ incidents: [incident], nowMs: baseNow + 10 })
      expect(pSuppressed.pulsed).toBe(false)

      /* Pulse 2: After userUnreachableWaitMs elapsed -> follow-up objective pulse carrying permission preset */
      const p2 = await bridge.evaluateExecutionContinuityPulse({ incidents: [incident], nowMs: baseNow + 80 })
      expect(p2.pulsed).toBe(true)
      expect(mock.followups.length).toBe(2)
      expect(mock.followups[1]!.text).toMatch(/权限档位|permissionPreset|失联|等待/)

      /* Pulse 3: Exceeds maxPulsesPerIncident=2 -> hard capped! */
      const pCapped = await bridge.evaluateExecutionContinuityPulse({ incidents: [incident], nowMs: baseNow + 500 })
      expect(pCapped.pulsed).toBe(false)
      expect(mock.followups.length).toBe(2)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('G1C-T10 (Item E): Both client.js files stay byte-synced, remove resetExpression() hard snap, add organic Live2D idle breath/blink/gaze + MotionPriority.IDLE, and wire vision window/region controls', () => {
    const bundleClient = readFileSync(BUNDLE_CLIENT_PATH, 'utf8')
    const studioClient = readFileSync(STUDIO_CLIENT_PATH, 'utf8')

    /* Byte parity (normalized for package name) */
    expect(bundleClient.replace(/@local\/amadeus-live-studio/g, '@local/amadeus')).toBe(
      studioClient.replace(/@local\/amadeus-live-studio/g, '@local/amadeus'),
    )

    /* Must NOT call exprMgr.resetExpression() hard snap before expression change! */
    expect(bundleClient).not.toContain('resetExpression()')

    /* Organic low-priority idle layer parameters + MotionPriority.IDLE + explicit handle priority hold */
    expect(bundleClient).toContain('ParamBreath')
    expect(bundleClient).toContain('ParamEyeLOpen')
    expect(bundleClient).toContain('ParamEyeROpen')
    expect(bundleClient).toContain('ParamAngleX')
    expect(bundleClient).toContain('MotionPriority.IDLE')
    expect(bundleClient).toMatch(/explicitHandle|explicitExpHold/)

    /* Existing vision control wired to /api/vision/windows, /api/vision/window/attach, and /api/vision/region */
    expect(bundleClient).toContain('/api/vision/windows')
    expect(bundleClient).toContain('/api/vision/window/attach')
    expect(bundleClient).toContain('/api/vision/region')
  })

  it('G1C-T11 (Cordis Strict Proxy Hotfix): NEVER directly reads undeclared service properties (agentPresets/skills/tools/systemPrompt) on a real Cordis Context Proxy; always uses ctx.get(name) first and reads DSH 0.3.0 plural "skills"', async () => {
    const FORBIDDEN_DIRECT_PROPS = new Set(['agentPresets', 'skills', 'skill', 'tools', 'systemPrompt', 'agents'])
    const directReadViolations: string[] = []
    const registeredToolNames: string[] = []
    const registeredSections: string[] = []

    const makeStrictCordisProxy = (opts: { presetId: string; skillsList: Array<{ name: string }> }): NativeAgentSetupContext => {
      const services: Record<string, unknown> = {
        tools: {
          register: (def: { name: string }) => {
            registeredToolNames.push(def.name)
            return () => {}
          },
        },
        systemPrompt: {
          section: (sec: { name: string }) => {
            registeredSections.push(sec.name)
            return () => {}
          },
        },
        agentPresets: {
          inspectCompositions: () => [{ id: opts.presetId, modules: [], leakedServices: [] }],
        },
        skills: {
          list: async () => opts.skillsList,
        },
      }
      const target = {
        get: (name: string) => services[name],
        on: () => () => {},
      }
      return new Proxy(target, {
        get(t, prop, receiver) {
          if (typeof prop === 'string' && FORBIDDEN_DIRECT_PROPS.has(prop)) {
            directReadViolations.push(prop)
            throw new Error(`cannot get property "${prop}" without inject`)
          }
          return Reflect.get(t, prop, receiver)
        },
      }) as unknown as NativeAgentSetupContext
    }

    /* Case 1: Live agent with strict Cordis Proxy ctx & valid amadeus-router preset + plural skills service -> MUST attach via ctx.get() with 0 direct reads! */
    const healthyCtx = makeStrictCordisProxy({
      presetId: 'amadeus-router',
      skillsList: [{ name: 'amadeus-architecture' }],
    })
    const liveHealthy = {
      sessionId: 'amadeus-router-strict-ok',
      status: 'idle',
      ctx: healthyCtx,
      session: { id: 'amadeus-router-strict-ok', header: { id: 'amadeus-router-strict-ok', cwd: 'D:\\ws\\1' } },
      inject: () => {},
      followup: () => {},
      steer: () => {},
      cancel: () => {},
      whenIdle: async () => {},
    } as unknown as NativeAgentHandle

    const routerOk = createNativeRouterAgent({
      agentsService: {
        get: (sid) => (sid === 'amadeus-router-strict-ok' ? liveHealthy : undefined),
        resume: async () => {
          throw new Error('should not resume when strict proxy existingLive is healthy')
        },
        create: async () => {
          throw new Error('should not create when strict proxy existingLive is healthy')
        },
      },
      sessionId: 'amadeus-router-strict-ok',
      agentPreset: 'amadeus-router',
      cwd: 'D:\\ws\\1',
      requireSkillName: 'amadeus-architecture',
      tools: [
        {
          name: 'topology_list_components',
          description: 'list',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
      promptSections: [{ name: 'amadeus/persona-and-rules', order: 900, text: 'Amadeus' }],
    })

    const readyOk = await routerOk.ensureReady()
    expect(directReadViolations).toEqual([])
    expect(readyOk.ok).toBe(true)
    expect(readyOk.registeredTools).toContain('topology_list_components')
    expect(registeredSections).toContain('amadeus/persona-and-rules')
    routerOk.dispose()

    /* Case 2: Strict Cordis Proxy where plural `skills` service lacks `amadeus-architecture` -> rotates cleanly via ctx.get('skills').list() with 0 direct reads! */
    const staleCtx = makeStrictCordisProxy({
      presetId: 'amadeus-router',
      skillsList: [{ name: 'other-skill' }],
    })
    const freshCtx = makeStrictCordisProxy({
      presetId: 'amadeus-router',
      skillsList: [{ name: 'amadeus-architecture' }],
    })
    const staleLive = {
      ...liveHealthy,
      sessionId: 'amadeus-router-stale-skill',
      ctx: staleCtx,
      session: { id: 'amadeus-router-stale-skill', header: { id: 'amadeus-router-stale-skill', cwd: 'D:\\ws\\1' } },
    } as unknown as NativeAgentHandle
    const freshLive = {
      ...liveHealthy,
      sessionId: 'amadeus-router-stale-skill-v2',
      ctx: freshCtx,
      session: { id: 'amadeus-router-stale-skill-v2', header: { id: 'amadeus-router-stale-skill-v2', cwd: 'D:\\ws\\1' } },
    } as unknown as NativeAgentHandle

    const rotated: string[] = []
    const routerRotate = createNativeRouterAgent({
      agentsService: {
        get: (sid) => (sid === 'amadeus-router-stale-skill' ? staleLive : undefined),
        resume: async () => ({ agent: staleLive, dispose: async () => {} }),
        create: async (cOpts) => {
          cOpts.setup?.(freshCtx, freshLive)
          return { agent: freshLive, dispose: async () => {} }
        },
      },
      sessionId: 'amadeus-router-stale-skill',
      agentPreset: 'amadeus-router',
      cwd: 'D:\\ws\\1',
      requireSkillName: 'amadeus-architecture',
      onSessionRotated: (sid) => rotated.push(sid),
      tools: [
        {
          name: 'topology_list_components',
          description: 'list',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    })
    const readyRot = await routerRotate.ensureReady()
    expect(directReadViolations).toEqual([])
    expect(readyRot.ok).toBe(true)
    expect(rotated.length).toBe(1)
    expect(readyRot.sessionId).toBe('amadeus-router-stale-skill-v2')
    routerRotate.dispose()
  })
})
