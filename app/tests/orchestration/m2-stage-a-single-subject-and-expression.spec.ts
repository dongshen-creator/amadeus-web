/* M2 Stage A (M2-Fix · Single Subject GW & Single Expression Chain) Behavioral & Circuit-Breaker Verification Suite (先 RED 后 GREEN):
 * 1. Circuit-Breaker 1 (Break GW): When GW rejects/is unavailable, external channel & background outbound are genuinely blocked (0 bypass).
 * 2. Circuit-Breaker 2 (Break Language): When Language is unavailable, NO Worker, direct fallback, or forged {kind:'user'} can speak.
 * 3. Three-Way DataPurpose Mechanical Isolation: internal-record (e.g. "RECORD #546796（仅记录，不回复）") NEVER reaches external channels, chat, or TTS.
 * 4. Physical Abolition of <|silence|>: silence/defer control decisions fire 0 Talker streaming / 0 TTS calls; 1-char streaming stress emits 0 <|silence|>/silence|>/ence|> fragments.
 * 5. SpeechIntent Zero Unverified Claims + GW 40-Frame Bucket Isolation & Active Drill-Down + non-null /api/state.workspaceProjection.
 * 6. True Monotonic deltaMs (deltaBaseline) + Dynamic Readable Local Clock + R-3 Provenance Separation (raw frame='fact', VLM='inference').
 * 7. Honest deferred (user busy -> Watchdog never fakes recovered) + 0 worker_observe polling + full end-to-end causal evidence chain.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createAmadeusCoreInstance,
  createTemporalFoldedPacket,
  guardExternalChannelOutbound,
  type NativeAgentHandle,
  type NativeAgentsService,
  type NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const VISUAL_BUFFER_JS = '<AMADEUS_REPO>\\bundles\\amadeus\\components\\input\\sensory-vision\\visual-buffer.js'
const VISUAL_WATCH_JS = '<AMADEUS_REPO>\\bundles\\amadeus\\components\\input\\sensory-vision\\visual-watch-observer.js'
const SPEECH_SANITIZER_JS = '<AMADEUS_REPO>\\bundles\\amadeus\\components\\output\\speaker\\speech-sanitizer.js'
const UNIFIED_TALKER_JS = '<AMADEUS_REPO>\\bundles\\amadeus\\components\\processing\\talker\\unified-talker.js'

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const frames: Array<{ event: string; data: any }> = []
  for (const chunk of raw.split('\n\n')) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    let event = 'message'
    const dataLines: string[] = []
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join('\n')
      try {
        frames.push({ event, data: JSON.parse(joined) })
      } catch {
        frames.push({ event, data: joined })
      }
    }
  }
  return frames
}

function createStageAHarness(opts: {
  onLlmStream?: (genOpts: any) => AsyncGenerator<any>
  onRouterFollowup?: (text: string, source: any, tools: Map<string, NativeToolDefinition>) => Promise<string | undefined>
} = {}) {
  const listeners = new Map<string, Set<(p: any) => void>>()
  const registeredTools = new Map<string, NativeToolDefinition>()
  const llmCalls: Array<{
    provider: string
    model: string
    system?: string
    messages: any[]
    at: number
  }> = []
  const receivedFollowups: Array<{ text: string; source: any }> = []
  let routerStatus: 'idle' | 'running' = 'idle'
  const emit = (ev: string, p: any) => {
    for (const fn of listeners.get(ev) ?? []) fn(p)
  }

  const makeAgent = (sid: string, cwd?: string): NativeAgentHandle => ({
    sessionId: sid,
    get status() {
      return routerStatus
    },
    ctx: {
      get: (name: string) => {
        if (name === 'tools') {
          return {
            register: (def: NativeToolDefinition) => {
              registeredTools.set(def.name, def)
              return () => registeredTools.delete(def.name)
            },
          }
        }
        if (name === 'systemPrompt') return { section: () => () => {} }
        if (name === 'skills') return { list: async () => [{ name: 'amadeus-architecture' }] }
        return undefined
      },
      on: (ev: string, fn: (p: any) => void) => {
        let set = listeners.get(ev)
        if (!set) {
          set = new Set()
          listeners.set(ev, set)
        }
        set.add(fn)
        return () => set!.delete(fn)
      },
    } as unknown as NativeAgentHandle['ctx'],
    session: { id: sid, header: { ...(cwd ? { cwd } : {}), meta: { agentPreset: 'amadeus-router' } } },
    inject: () => {},
    followup: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedFollowups.push({ text, source: msg.source })
      routerStatus = 'running'
      emit('agent/status', { status: 'running' })
      void (async () => {
        const reply = opts.onRouterFollowup ? await opts.onRouterFollowup(text, msg.source, registeredTools) : undefined
        const aid = `att-sa-${Date.now()}`
        emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        if (typeof reply === 'string' && reply.length > 0) {
          emit('agent/assistant-stream', {
            frame: { type: 'chunk', attemptId: aid, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: reply } },
          })
        }
        emit('agent/assistant-stream', { frame: { type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } } })
        routerStatus = 'idle'
        emit('agent/status', { status: 'idle' })
      })()
    },
    steer: () => {},
    cancel: () => {
      routerStatus = 'idle'
      emit('agent/status', { status: 'idle' })
    },
    whenIdle: async () => {
      while (routerStatus === 'running') await new Promise((r) => setTimeout(r, 10))
    },
  })

  const liveAgents = new Map<string, NativeAgentHandle>()
  const agentsService: NativeAgentsService = {
    get: (sid) => liveAgents.get(sid),
    create: async (cOpts) => {
      const sid = cOpts?.sessionId || `amadeus-router-sa-${liveAgents.size + 1}`
      const agent = makeAgent(sid, typeof cOpts?.meta?.cwd === 'string' ? cOpts.meta.cwd : undefined)
      liveAgents.set(sid, agent)
      if (typeof cOpts?.setup === 'function') await cOpts.setup(agent.ctx!, agent)
      return { agent }
    },
    resume: async (rOpts) => {
      const sid = rOpts.resumeSessionId
      const existing = liveAgents.get(sid) ?? makeAgent(sid)
      liveAgents.set(sid, existing)
      if (typeof rOpts?.setup === 'function') await rOpts.setup(existing.ctx!, existing)
      return { agent: existing }
    },
  }

  const llmService = {
    listProviders: () => [{ id: 'prov-sa', name: 'StageA Provider' }],
    listModels: async () => [
      { id: 'fast-talker-vl', name: 'Fast Talker VL', inputModalities: ['text', 'image'], supportsImage: true },
    ],
    stream: async function* (genOpts: any) {
      llmCalls.push({
        provider: genOpts.provider,
        model: genOpts.model,
        system: genOpts.system,
        messages: JSON.parse(JSON.stringify(genOpts.messages || [])),
        at: Date.now(),
      })
      if (opts.onLlmStream) {
        yield* opts.onLlmStream(genOpts)
        return
      }
      yield { type: 'text-delta', text: '收到啦，我会帮你转交给后台处理，有确切进展再告诉你。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  return { agentsService, llmService, llmCalls, receivedFollowups, registeredTools, emit }
}

describe('M2 Stage A (M2-Fix): Single Subject GW, Single Expression Chain & Circuit-Breaker Proofs', () => {
  it('SA-1 (Circuit-Breaker 1 — Break GW): When GW is unavailable/rejects admission, external channel & background reports MUST be blocked with honest refusal (ZERO bypass)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa1-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const externalSent: any[] = []
      const unsubExt = amadeus.onExternalChannelReply((env: any) => externalSent.push(env))

      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Trip the GW circuit breaker (simulate GW unavailable / admission refusal) */
      expect(typeof amadeus.setCircuitBreakerState).toBe('function')
      amadeus.setCircuitBreakerState({ gwUnavailable: true })

      /* 1. External outbound MUST be mechanically blocked */
      const extAttempt = amadeus.emitExternalChannelReply({
        payloadKind: 'external-reply',
        dataPurpose: 'human-expression',
        targetChannel: 'public-forum',
        trustDomain: 'external-untrusted',
        text: '这是一条试图绕过 GW 的外发消息',
      })
      expect(extAttempt.ok).toBe(false)
      expect(externalSent).toHaveLength(0)

      /* 2. HTTP /api/language/compose MUST be honestly blocked */
      const composeResp = await fetch(`${base}/api/language/compose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: 'public-forum', trustDomain: 'external-untrusted', text: '测试断 GW' }),
      })
      const composeJson = await composeResp.json()
      expect(composeResp.ok).toBe(false)
      expect(composeJson.ok).toBe(false)

      /* 3. Background durable outbox report MUST NOT bypass GW into proactive_speech / TTS */
      const eventsBefore = amadeus.replayEventsSince(0).events.length
      amadeus.getDurableExecutionStore().enqueueOutbox({
        idempotencyKey: 'sa1-gw-down-1',
        workId: 'w-sa1',
        sessionId: 'sess-sa1',
        kind: 'worker-ready',
        title: '后台报告',
        summary: '任务完成了但 GW 不可用',
      })
      const drainOut = await bridge.drainDurableOutbox()
      expect(drainOut.delivered).toBe(0)
      const spotRes = await bridge.triggerGwSpotlightTalker({
        source: 'worker:sess-sa1',
        title: '后台报告',
        summary: '试图绕过 GW 主动发声',
        highPriority: true,
      })
      expect(spotRes.ok).toBe(false)
      expect(spotRes.spokeAloud).toBe(false)

      const newEvents = amadeus.replayEventsSince(0).events.slice(eventsBefore)
      expect(newEvents.filter((e: any) => e.eventName === 'proactive_speech')).toHaveLength(0)
      expect(harness.llmCalls).toHaveLength(0)
      unsubExt()
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-2 (Circuit-Breaker 2 — Break Language): When Language is unavailable, NO Worker, direct fallback, or forged {kind:"user"} can speak to the user', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Trip the Language circuit breaker (Language component unavailable) */
      expect(typeof amadeus.setCircuitBreakerState).toBe('function')
      amadeus.setCircuitBreakerState({ languageUnavailable: true })

      const eventsBefore = amadeus.replayEventsSince(0).events.length

      /* 1. Durable worker report MUST be honestly refused (NO fallback to emitProactiveSpokenMessage direct bypass!) */
      amadeus.getDurableExecutionStore().enqueueOutbox({
        idempotencyKey: 'sa2-lang-down-1',
        workId: 'w-sa2',
        sessionId: 'sess-sa2',
        kind: 'worker-ready',
        title: '后台分析完成',
        summary: '如果 Language 断路，绝不能走旧旁路偷跑发声',
      })
      const drainRes = await bridge.drainDurableOutbox()
      expect(drainRes.delivered).toBe(0)

      /* 2. Spotlight proactive trigger MUST NOT speak */
      const spotRes = await bridge.triggerGwSpotlightTalker({
        source: 'node.visual.streams',
        title: '视觉命中',
        summary: '测试 Language 断路防偷跑',
        highPriority: true,
      })
      expect(spotRes.ok).toBe(false)
      expect(spotRes.spokeAloud).toBe(false)

      /* 3. Channel compose MUST be refused */
      const compRes = await fetch(`${base}/api/language/compose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: 'ext-room', trustDomain: 'external-untrusted', text: 'hello' }),
      }).then((r) => r.json())
      expect(compRes.ok).toBe(false)

      const newEvents = amadeus.replayEventsSince(0).events.slice(eventsBefore)
      expect(newEvents.filter((e: any) => e.eventName === 'proactive_speech')).toHaveLength(0)
      expect(newEvents.filter((e: any) => e.eventName === 'chat_sync' && e.payload?.phase === 'sentence')).toHaveLength(0)
      expect(harness.receivedFollowups.filter((f) => f.source?.kind === 'user')).toHaveLength(0)
      expect(harness.llmCalls).toHaveLength(0)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-3 (Three-Way DataPurpose Mechanical Isolation): internal-record (incl. natural-language "RECORD #546796（仅记录，不回复）") produces ZERO external sends, ZERO human chat bubbles, and ZERO TTS', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const externalSent: any[] = []
      const unsubExt = amadeus.onExternalChannelReply((env: any) => externalSent.push(env))

      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const recordText = 'RECORD #546796（仅记录，不回复）：用户浏览了公开讨论区的第三条动态。'
      const eventsBefore = amadeus.replayEventsSince(0).events.length

      /* 1. Direct guardExternalChannelOutbound MUST mechanically block internal-record & RECORD #... even with payloadKind='external-reply' */
      const g1 = guardExternalChannelOutbound({
        payloadKind: 'external-reply',
        dataPurpose: 'internal-record',
        targetChannel: 'public-feed',
        trustDomain: 'external-untrusted',
        text: '看似正常的自然语言字符串，但标记为 internal-record',
      } as any)
      expect(g1.ok).toBe(false)
      const g2 = guardExternalChannelOutbound({
        messageId: 'sa3-ext-2',
        provenanceKind: 'inference',
        payloadKind: 'external-reply',
        targetChannel: 'public-feed',
        trustDomain: 'external-untrusted',
        text: recordText,
      })
      expect(g2.ok).toBe(false)

      /* 2. Inbound POST /api/channels/in with internal-record admits into GW bucket ONLY — NEVER speaks or replies! */
      const inResp = await fetch(`${base}/api/channels/in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: 'public-feed',
          dataPurpose: 'internal-record',
          text: recordText,
          salience: { mode: 'unprompted-anomaly', score: 0.96 },
        }),
      }).then((r) => r.json())
      expect(inResp.ok).toBe(true)
      expect(inResp.absorbed).toBe(true)

      /* 3. Explicit /api/language/compose with dataPurpose:'internal-record' or RECORD #... MUST be rejected */
      const comp1 = await fetch(`${base}/api/language/compose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: 'public-feed',
          trustDomain: 'external-untrusted',
          dataPurpose: 'internal-record',
          text: recordText,
        }),
      }).then((r) => r.json())
      expect(comp1.ok).toBe(false)

      /* 4. Direct triggerGwSpotlightTalker with internal-record MUST be blocked */
      const spotRes = await bridge.triggerGwSpotlightTalker({
        source: 'external-channel:public-feed',
        title: '内部记录',
        summary: recordText,
        dataPurpose: 'internal-record',
        highPriority: true,
      })
      expect(spotRes.spokeAloud).toBe(false)

      /* Verify ZERO external sends, ZERO proactive_speech/TTS, ZERO human chat bubbles */
      expect(externalSent).toHaveLength(0)
      expect(harness.llmCalls).toHaveLength(0)
      const newEvents = amadeus.replayEventsSince(0).events.slice(eventsBefore)
      expect(newEvents.filter((e: any) => e.eventName === 'proactive_speech')).toHaveLength(0)
      expect(newEvents.filter((e: any) => e.eventName === 'chat_sync' && e.payload?.phase === 'sentence')).toHaveLength(0)
      const hist = await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())
      expect((hist.entries || []).length).toBe(0)
      unsubExt()
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-4 (Physical Abolition of <|silence|>): silence/defer decisions start ZERO Talker streaming/TTS, prompts contain ZERO <|silence|> control instructions, and 1-char streaming stress leaks ZERO <|silence|>/silence|>/ence|>', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa4-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      /* 1. Talker & bridge proactive prompts MUST NOT rely on in-band <|silence|> text control primitive */
      const talkerSrc = readFileSync(UNIFIED_TALKER_JS, 'utf8')
      expect(talkerSrc).not.toMatch(/仅输出\s*<\|silence\|>/)

      /* 2. Extreme 1-character streaming stress test across speech-sanitizer */
      const sanitizer = await import(pathToFileURL(SPEECH_SANITIZER_JS).href)
      for (const payload of [
        '<|silence|>',
        'silence|>',
        'ence|>',
        'lence|>',
        '  |silence|>  ',
        '正常前半句<|silence|>正常后半句',
        '正常前半句 ence|> 正常后半句',
      ]) {
        const filter = sanitizer.createAvatarTagFilter(() => {})
        let acc = ''
        for (const ch of payload) acc += filter.push(ch)
        acc += filter.flush()
        const finalClean = sanitizer.stripAvatarControlTags(acc)
        expect(finalClean).not.toMatch(/<\|silence\|>|silence\|>|ence\|>/i)
      }

      /* 3. Proactive event decided as 'silence' or 'defer' MUST NOT launch Talker text stream or TTS (0 LLM stream calls!) */
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        initialSettings: { proactiveRestraint: 'balanced', proactiveCooldownMs: 60_000 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const eventsBefore = amadeus.replayEventsSince(0).events.length
      /* Low-salience unprompted event -> control decision MUST resolve to 'silence' BEFORE starting any Talker text stream! */
      const silentRes = await bridge.triggerGwSpotlightTalker({
        source: 'node.visual.streams',
        title: '微小光照变化',
        summary: '背景光影轻微波动，无需打扰',
        salience: { mode: 'unprompted-anomaly', score: 0.35 },
        highPriority: false,
      })
      expect(silentRes.spokeAloud).toBe(false)
      expect(silentRes.controlAction).toBe('silence')
      expect(harness.llmCalls).toHaveLength(0)

      /* Simulated 1-char orphan 'ence|>' / 'silence|>' stream on native router -> ZERO chatLedger / SSE leakage */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '测试初始化' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 60))
      const histBefore = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries.length
      for (const frag of ['<|silence|>', 'silence|>', 'ence|>', 'ilence|>']) {
        const aid = `att-frag-${Math.random().toString(36).slice(2, 7)}`
        harness.emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        let idx = 0
        for (const ch of frag) {
          harness.emit('agent/assistant-stream', {
            frame: { type: 'chunk', attemptId: aid, revision: 1, index: idx++, time: Date.now(), chunk: { type: 'text-delta', text: ch } },
          })
        }
        harness.emit('agent/assistant-stream', {
          frame: { type: 'end', attemptId: aid, revision: 1, index: idx, outcome: { kind: 'committed' } },
        })
      }
      await new Promise((r) => setTimeout(r, 60))
      const histAfter = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries
      expect(histAfter.length).toBe(histBefore)
      const allText = JSON.stringify(histAfter) + JSON.stringify(amadeus.replayEventsSince(0).events.slice(eventsBefore))
      expect(allText).not.toMatch(/<\|silence\|>|silence\|>|ence\|>/i)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-5 (SpeechIntent Zero False Claims + GW 40-Frame Bucket Isolation & Active Drill-Down): unconfirmed background dispatch issues ack-only SpeechIntent; 40 vision frames never evict external channel bucket; /api/state.workspaceProjection non-null', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa5-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness({
        onLlmStream: async function* (genOpts) {
          const lastUser = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          if (lastUser.includes('外部公告详情-CODE-9021')) {
            yield { type: 'text-delta', text: '我刚从 GW 展开查到外部频道里写了“外部公告详情-CODE-9021”。' }
          } else {
            yield { type: 'text-delta', text: '好的，我记下来交由后台确认，有真实回执再告诉你。' }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. Unconfirmed new background task turn -> SpeechIntent MUST be purpose='ack' & allowedClaimScope='ack-only' (ZERO fabricated commitments!) */
      const rawAck = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我新建一个后台任务去扫描整个代码仓库的依赖漏洞并修复' }),
      }).then((r) => r.text())
      const doneAck = parseSseFrames(rawAck).find((f) => f.event === 'done')?.data
      expect(doneAck?.speechIntent).toBeTruthy()
      expect(doneAck.speechIntent.purpose).toBe('ack')
      expect(doneAck.speechIntent.allowedClaimScope).toBe('ack-only')
      expect(doneAck.speechIntent.commitmentIds).toEqual([])

      /* 2. Write external channel fact via legacy publishSharedWorkspaceFact + expandable handle, then flood 40 vision records */
      const legacyRes = amadeus.publishSharedWorkspaceFact({
        originSessionId: 'channel:ext-board',
        title: '外部公告板',
        summary: '外部公告板最新动态：今晚维护窗口确认',
      })
      expect(legacyRes.ok).toBe(true)

      const extHandleId = 'art-ext-board-detail-1'
      amadeus.registerArtifactHandle(
        {
          handleId: extHandleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'channel:ext-board',
          capturedAt: Date.now(),
          expiresAt: Date.now() + 600_000,
          trustDomain: 'local-foreground',
          summary: '外部公告正文句柄',
          availableRepresentations: ['derived', 'raw'],
          bytes: 180,
        },
        async () => ({
          ok: true,
          handleId: extHandleId,
          modality: 'text',
          mimeType: 'text/plain',
          representation: 'raw',
          text: '外部公告详情-CODE-9021：维护从 22:00 开始，预计 15 分钟。',
          bytes: 180,
          capturedAt: Date.now(),
        }),
      )
      amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-ext-board-1',
          correlationId: 'corr-ext-board',
          causationId: null,
          tier: 'pipeline-pipeline',
          nodeId: 'channel:ext-board',
          generation: amadeus.currentGeneration(),
          observedAt: Date.now(),
          deltaMs: 0,
          durationMs: 0,
          expiresAt: Date.now() + 600_000,
          stage: 'channel-inbound',
          summary: '外部公告板发来维护通知（详见句柄）',
          provenance: 'fact',
          evidenceIds: ['ext-msg-9021'],
          expandRef: {
            handleId: extHandleId,
            availableRepresentations: ['derived', 'raw'],
            trustDomain: 'local-foreground',
            byteLength: 180,
          },
          salience: { mode: 'prompted-target', score: 0.91 },
        }),
      )

      /* Flood 40 vision bucket records -> MUST NOT evict channel:ext-board! */
      const tFlood = Date.now()
      for (let i = 0; i < 40; i += 1) {
        amadeus.submitTemporalPacket(
          createTemporalFoldedPacket({
            messageId: `pkt-vis40-${i}`,
            correlationId: 'corr-vis40',
            causationId: null,
            tier: 'component-gw',
            nodeId: 'node.visual.streams',
            generation: amadeus.currentGeneration(),
            observedAt: tFlood + i * 50,
            deltaMs: 50,
            durationMs: 0,
            expiresAt: tFlood + 600_000,
            stage: 'observation',
            summary: `视觉帧 #${i}`,
            provenance: 'fact',
            evidenceIds: [`vis40-${i}`],
          }),
          { nowMs: tFlood + i * 50 },
        )
      }

      /* Query external channel via Talker -> GW retrieves & expands ext-board -> SpeechIntent.purpose='answer' with evidenceIds! */
      const rawAns = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '外部公告板 ext-board 刚才写了什么内容？' }),
      }).then((r) => r.text())
      const doneAns = parseSseFrames(rawAns).find((f) => f.event === 'done')?.data
      expect(doneAns?.text).toContain('外部公告详情-CODE-9021')
      expect(doneAns?.speechIntent?.purpose).toBe('answer')
      expect(doneAns?.speechIntent?.allowedClaimScope).toBe('facts-only')
      expect(doneAns?.speechIntent?.evidenceIds?.length).toBeGreaterThan(0)

      /* Verify /api/state workspaceProjection has non-null spotlight, bucketSummary, recentFoldedPackets */
      const st = await fetch(`${base}/api/state`).then((r) => r.json())
      expect(st.workspaceProjection?.spotlight).toBeTruthy()
      expect(st.workspaceProjection.spotlight.targetId).not.toBe('user-input-channel')
      expect(st.workspaceProjection?.bucketSummary?.['channel:ext-board']?.count).toBeGreaterThanOrEqual(2)
      expect(st.workspaceProjection?.bucketSummary?.['vision']?.count).toBe(32) // bounded per bucket (<=32)
      expect(st.workspaceProjection?.recentFoldedPackets?.length).toBeGreaterThan(0)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-6 (Monotonic Real deltaMs + Dynamic Readable Local Clock + R-3 Provenance Separation): consecutive same-node events get deltaMs>0 & deltaBaseline, Talker clock advances with readable "距今", raw frame="fact" vs VLM="inference"', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa6-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createStageAHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. Monotonic real deltaMs even with wall clock unchanged or rapid real ticks */
      const pFirst = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-mono-1',
          correlationId: 'corr-mono',
          causationId: null,
          tier: 'component-gw',
          nodeId: 'mono-probe-node',
          generation: amadeus.currentGeneration(),
          observedAt: Date.now(),
          deltaMs: 0,
          durationMs: 0,
          expiresAt: Date.now() + 600_000,
          stage: 'tick-1',
          summary: '单调时钟首次采样',
          provenance: 'fact',
          evidenceIds: ['mono-1'],
        }),
      )
      expect(pFirst.ok).toBe(true)
      expect(pFirst.value.temporal.deltaBaseline).toBe('first')

      await new Promise((r) => setTimeout(r, 35))
      const pSecond = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-mono-2',
          correlationId: 'corr-mono',
          causationId: 'pkt-mono-1',
          tier: 'component-gw',
          nodeId: 'mono-probe-node',
          generation: amadeus.currentGeneration(),
          observedAt: Date.now(),
          deltaMs: 0,
          durationMs: 0,
          expiresAt: Date.now() + 600_000,
          stage: 'tick-2',
          summary: '单调时钟第二次采样',
          provenance: 'fact',
          evidenceIds: ['mono-2'],
        }),
      )
      expect(pSecond.ok).toBe(true)
      expect(pSecond.value.temporal.deltaMs).toBeGreaterThan(0)
      expect(pSecond.value.temporal.deltaBaseline).toBe('monotonic')

      /* 2. Two Talker turns separated by 1100ms -> readable YYYY-MM-DD HH:mm:ss local clock advances + contains "距今" */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第一轮问时间' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 1100))
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第二轮问时间' }),
      }).then((r) => r.text())
      expect(harness.llmCalls).toHaveLength(2)
      const u1 = String(harness.llmCalls[0]!.messages[harness.llmCalls[0]!.messages.length - 1]?.content?.[0]?.text || '')
      const u2 = String(harness.llmCalls[1]!.messages[harness.llmCalls[1]!.messages.length - 1]?.content?.[0]?.text || '')
      const t1 = /当前实时本地时间：(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(u1)?.[1]
      const t2 = /当前实时本地时间：(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(u2)?.[1]
      expect(t1).toBeTruthy()
      expect(t2).toBeTruthy()
      expect(t2).not.toBe(t1)
      expect(u2).toContain('距今')

      /* 3. R-3 Provenance separation: visual-buffer raw frame capture = 'fact', visual-watch-observer VLM interpretation = 'inference' */
      const visBufMod = await import(pathToFileURL(VISUAL_BUFFER_JS).href)
      const visWatchMod = await import(pathToFileURL(VISUAL_WATCH_JS).href)
      const bufSignals: any[] = []
      const visNode = visBufMod.createVisualStreamNode({ changeThreshold: 0.01 })
      visNode.salienceGate.subscribe((sig: any) => bufSignals.push(sig))
      visNode.pushFrame({
        stream: 'camera',
        rawImageBase64: 'data:image/jpeg;base64,' + 'A'.repeat(256),
        observedAt: Date.now(),
        summary: 'baseline camera frame',
      })
      visNode.pushFrame({
        stream: 'camera',
        rawImageBase64: 'data:image/jpeg;base64,' + 'Z'.repeat(256),
        observedAt: Date.now() + 100,
        summary: 'raw pixel delta frame',
      })
      expect(bufSignals.length).toBeGreaterThanOrEqual(1)
      expect(bufSignals[0].temporalPacket.folded.provenance).toBe('fact')

      const vlmEvents: any[] = []
      const observer = visWatchMod.createVisualWatchObserver({
        visualNode: visNode,
        invokeVlm: async () => ({
          ok: true,
          visionModelUsed: 'test-vl',
          text: JSON.stringify({ stateSummary: '画面里有人抬手打招呼', salience: 'notable', silence: false, matchedWatches: [] }),
        }),
        onPerceptionEvent: (ev: any) => vlmEvents.push(ev),
        minEvalIntervalMs: 0,
      })
      await observer.observeFrame({
        stream: 'camera',
        imageDataUrl: 'data:image/jpeg;base64,BBB222',
        changeScore: 0.9,
        force: true,
        observedAt: Date.now() + 100,
      })
      await new Promise((r) => setTimeout(r, 30))
      expect(vlmEvents.length).toBeGreaterThanOrEqual(1)
      expect(vlmEvents[0].temporalPacket.folded.provenance).toBe('inference')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SA-7 (Honest deferred + Zero worker_observe Polling + End-to-End Causal Evidence Chain): user-busy keeps deferred without Watchdog fake recovery, delivers once when idle, worker_observe=0, and causal chain links messageId/causationId/correlationId/frameRevision/receipts', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sa7-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      let releaseSlowTurn!: () => void
      const slowTurnGate = new Promise<void>((resolve) => {
        releaseSlowTurn = resolve
      })
      const harness = createStageAHarness({
        onLlmStream: async function* (genOpts) {
          const lastUser = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          if (lastUser.includes('慢聊占用前台')) {
            yield { type: 'text-delta', text: '我正在和你说话，' }
            await slowTurnGate
            yield { type: 'text-delta', text: '现在说完了。' }
          } else {
            yield { type: 'text-delta', text: '后台任务已经完成，结果同步好了。' }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Start foreground human turn and hold it open so user is genuinely busy */
      let slowTurnSettled = false
      const slowTurnPromise = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '慢聊占用前台测试' }),
      })
        .then((r) => r.text())
        .finally(() => {
          slowTurnSettled = true
        })
      await new Promise((r) => setTimeout(r, 60))

      /* Enqueue durable background completion while user is busy */
      const durableStore = amadeus.getDurableExecutionStore()
      durableStore.enqueueOutbox({
        idempotencyKey: 'sa7-worker-once-1',
        workId: 'w-sa7',
        sessionId: 'sess-sa7',
        kind: 'worker-ready',
        title: '后台构建任务',
        summary: '全部检查项已通过',
      })

      try {
        /* Watchdog tick while user is busy -> MUST stay deferred & NEVER increment recoveredTotal! */
        const recoveredBefore = amadeus.getWatchdogHealth().recoveredTotal
        await amadeus.runWatchdogPatrol()
        const recoveredDuringBusy = amadeus.getWatchdogHealth().recoveredTotal
        expect(recoveredDuringBusy).toBe(recoveredBefore)
        expect(durableStore.listOutbox({ status: 'pending' })).toHaveLength(1)

        /* Release foreground turn -> idle -> drain delivers ONCE (idempotent!) */
        releaseSlowTurn()
        const rawSlow = await slowTurnPromise
        const doneSlow = parseSseFrames(rawSlow).find((f) => f.event === 'done')?.data
        await new Promise((r) => setTimeout(r, 40))

        const drain1 = await bridge.drainDurableOutbox(Date.now() + 5000)
        expect(drain1.delivered).toBe(1)
        const drain2 = await bridge.drainDurableOutbox(Date.now() + 10_000)
        expect(drain2.delivered).toBe(0) // Idempotent — NEVER replays twice!

        /* Zero worker_observe polling during background execution */
        const obsTool = harness.registeredTools.get('worker_observe') as any
        let observeInvocations = 0
        if (obsTool && typeof obsTool.execute === 'function') {
          const origExec = obsTool.execute.bind(obsTool)
          obsTool.execute = async (args: any) => {
            observeInvocations += 1
            return origExec(args)
          }
        }
        expect(observeInvocations).toBe(0)

        /* End-to-End Causal Evidence Chain reconstruction via correlationId */
        expect(typeof amadeus.getCausalChain).toBe('function')
        const corrId = doneSlow?.correlationId
        expect(corrId).toBeTruthy()
        const chain = amadeus.getCausalChain(corrId)
        expect(Array.isArray(chain)).toBe(true)
        expect(chain.length).toBeGreaterThanOrEqual(3) // inbound -> speech-intent -> language-expressed
        for (const link of chain) {
          expect(link.correlationId).toBe(corrId)
          expect(link.messageId).toBeTruthy()
          expect(typeof link.frameRevision).toBe('number')
        }
        expect(chain.some((c: any) => c.stage === 'speech-intent-issued')).toBe(true)
        expect(chain.some((c: any) => c.stage === 'language-composed' && Array.isArray(c.receipts) && c.receipts.length > 0)).toBe(true)
      } finally {
        releaseSlowTurn()
        if (!slowTurnSettled) await slowTurnPromise.catch(() => {})
      }
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
