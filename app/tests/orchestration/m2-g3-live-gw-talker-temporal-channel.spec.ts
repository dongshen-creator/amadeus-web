import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import {
  createAmadeusCoreInstance,
  createTemporalFoldedPacket,
  type NativeAgentHandle,
  type NativeAgentsService,
  type NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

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

function createLiveHarness(opts: {
  onLlmStream?: (genOpts: any) => AsyncGenerator<any>
  onRouterFollowup?: (text: string) => Promise<string | undefined>
} = {}) {
  const listeners = new Map<string, Set<(p: any) => void>>()
  const registeredTools = new Map<string, NativeToolDefinition>()
  const llmCalls: Array<{
    provider: string
    model: string
    system?: string
    messages: any[]
    tools?: unknown
    at: number
  }> = []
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
      routerStatus = 'running'
      emit('agent/status', { status: 'running' })
      void (async () => {
        const reply = opts.onRouterFollowup ? await opts.onRouterFollowup(text) : undefined
        const aid = `att-live-${Date.now()}`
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
      while (routerStatus === 'running') {
        await new Promise((r) => setTimeout(r, 10))
      }
    },
  })

  const liveAgents = new Map<string, NativeAgentHandle>()
  const agentsService: NativeAgentsService = {
    get: (sid) => liveAgents.get(sid),
    create: async (cOpts) => {
      const sid = cOpts?.sessionId || `amadeus-router-live-${liveAgents.size + 1}`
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
    listProviders: () => [{ id: 'prov-live', name: 'Live Provider' }],
    listModels: async () => [
      { id: 'fast-talker-vl', name: 'Fast Talker VL', inputModalities: ['text', 'image'], supportsImage: true },
    ],
    stream: async function* (genOpts: any) {
      llmCalls.push({
        provider: genOpts.provider,
        model: genOpts.model,
        system: genOpts.system,
        messages: JSON.parse(JSON.stringify(genOpts.messages || [])),
        tools: genOpts.tools,
        at: Date.now(),
      })
      if (opts.onLlmStream) {
        yield* opts.onLlmStream(genOpts)
        return
      }
      yield { type: 'text-delta', text: '我查到 GW 分桶明细啦，你在外部频道刚刚发了“今晚八点集合看测试结果”。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  return { agentsService, llmService, llmCalls, emit, liveAgents }
}

describe('Brain-Body Live Hardening: Bucketed GW Drill-Down, Talker Pipeline Retrieval, Real-Time Clock & Channel Closed Loop', () => {
  it('FIX-1 & FIX-2: Talker retrieves bucketed GW context + actively expands folded handles across legacy/new bridges despite 30 vision frames, never overwrites spotlight with empty question, and /api/state exposes real workspaceProjection', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fix12-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createLiveHarness({
        onLlmStream: async function* (genOpts) {
          const lastUser = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          if (lastUser.includes('部署脚本已通过校验-TOKEN-7741') && lastUser.includes('今晚八点开会')) {
            yield { type: 'text-delta', text: '我刚从工作空间展开看到你在 th-public 频道发了“今晚八点开会”，并且附带了“部署脚本已通过校验-TOKEN-7741”。' }
          } else {
            yield { type: 'text-delta', text: '我没看到具体频道内容。' }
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

      const baseTime = Date.now() - 5000
      /* 1. Legacy external relay bridge: publishSharedWorkspaceFact -> MUST auto-bridge into channel:th-public bucket! */
      const legacyPub = amadeus.publishSharedWorkspaceFact({
        originSessionId: 'channel:th-public',
        title: 'th-public 入站消息',
        summary: '用户在 th-public 频道发消息：今晚八点开会复盘',
      })
      expect(legacyPub.ok).toBe(true)

      /* 2. Modern TemporalFoldedPacket with folded summary + large expandable ArtifactHandle in channel:th-public */
      const detailHandleId = 'art-th-public-full-1'
      amadeus.registerArtifactHandle(
        {
          handleId: detailHandleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'channel:th-public',
          capturedAt: baseTime + 200,
          expiresAt: baseTime + 600_000,
          trustDomain: 'local-foreground',
          summary: 'th-public 附件正文句柄',
          availableRepresentations: ['derived', 'raw'],
          bytes: 420,
        },
        async () => ({
          ok: true,
          handleId: detailHandleId,
          modality: 'text',
          mimeType: 'text/plain',
          representation: 'raw',
          text: '完整帖子正文：今晚八点开会，备注：部署脚本已通过校验-TOKEN-7741，请所有人提前同步。',
          bytes: 420,
          capturedAt: baseTime + 200,
        }),
        baseTime + 200,
      )
      const pktRes = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-th-public-1',
          correlationId: 'corr-th-1',
          causationId: null,
          tier: 'pipeline-pipeline',
          nodeId: 'channel:th-public',
          generation: amadeus.currentGeneration(),
          observedAt: baseTime + 200,
          deltaMs: 0,
          durationMs: 0,
          expiresAt: Date.now() + 600_000,
          stage: 'inbound-message',
          summary: 'th-public 新帖摘要：用户发布会议通知（完整细节见句柄）',
          provenance: 'fact',
          evidenceIds: ['th-post-101'],
          expandRef: {
            handleId: detailHandleId,
            availableRepresentations: ['derived', 'raw'],
            trustDomain: 'local-foreground',
            byteLength: 420,
          },
          salience: { mode: 'prompted-target', score: 0.91 },
        }),
        { nowMs: baseTime + 200 },
      )
      expect(pktRes.ok).toBe(true)

      /* 3. Flood 30 vision frames into the vision bucket -> MUST NOT evict channel:th-public! */
      for (let i = 0; i < 30; i += 1) {
        const obs = baseTime + 300 + i * 100
        amadeus.submitTemporalPacket(
          createTemporalFoldedPacket({
            messageId: `pkt-vis-flood-${i}`,
            correlationId: 'corr-vis-flood',
            causationId: null,
            tier: 'component-gw',
            nodeId: 'node.visual.streams',
            generation: amadeus.currentGeneration(),
            observedAt: obs,
            deltaMs: 100,
            durationMs: 0,
            expiresAt: Date.now() + 600_000,
            stage: 'observation',
            summary: `摄像头第 ${i} 帧：桌面平静无显著变化`,
            provenance: 'fact',
            evidenceIds: [`vis-${i}`],
          }),
          { nowMs: obs },
        )
      }

      /* 4. Direct GW queryAndExpandWorkspaceContext must retrieve channel:th-public AND actively expand its handle! */
      expect(typeof amadeus.queryAndExpandWorkspaceContext).toBe('function')
      const queried = await amadeus.queryAndExpandWorkspaceContext({
        query: '我在 th-public 说了什么？',
        callerTrustDomain: 'local-foreground',
        maxBytes: 4096,
        allowExpand: true,
      })
      expect(queried.ok).toBe(true)
      expect(queried.bucketSummary['channel:th-public']?.count).toBeGreaterThanOrEqual(2)
      expect(queried.bucketSummary['vision']?.count).toBe(30)
      expect(queried.expandedDetails.some((d: any) => d.handleId === detailHandleId && String(d.text).includes('部署脚本已通过校验-TOKEN-7741'))).toBe(true)

      /* 5. Ask Talker (with empty chatLedger!) -> Talker MUST query & expand GW via pipeline in 1 step and answer accurately! */
      const raw = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '我在 th-public 说了什么？' }),
      }).then((r) => r.text())
      const done = parseSseFrames(raw).find((f) => f.event === 'done')?.data
      expect(done?.decoupledTalker).toBe(true)
      expect(done?.toolCallsInTalker).toBe(0)
      expect(done?.text).toContain('部署脚本已通过校验-TOKEN-7741')
      expect(harness.llmCalls).toHaveLength(1)
      const promptPassedToTalker = String(harness.llmCalls[0]!.messages[harness.llmCalls[0]!.messages.length - 1]?.content?.[0]?.text || '')
      expect(promptPassedToTalker).toContain('部署脚本已通过校验-TOKEN-7741')
      expect(promptPassedToTalker).toContain('今晚八点开会')

      /* 6. User question MUST NOT clobber GW spotlight into just the user's question, and /api/state.workspaceProjection MUST be non-null! */
      const state = await fetch(`${base}/api/state`).then((r) => r.json())
      expect(state.workspaceProjection).toBeTruthy()
      expect(state.workspaceProjection.spotlight).toBeTruthy()
      expect(state.workspaceProjection.spotlight.targetId).not.toBe('user-input-channel')
      expect(state.workspaceProjection.bucketSummary).toBeTruthy()
      expect(state.workspaceProjection.bucketSummary['channel:th-public']?.count).toBeGreaterThanOrEqual(2)
      expect(Array.isArray(state.workspaceProjection.recentFoldedPackets)).toBe(true)
      expect(state.workspaceProjection.recentFoldedPackets.length).toBeGreaterThan(0)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('FIX-3: Dynamic real-time clock advances across turns (never frozen), same-node TemporalFoldedPackets auto-compute exact non-zero deltaMs (+3500ms, +12000ms), and Talker prompt includes human-readable relative age ("距今")', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fix3-'))
    const root = new Context()
    let bridge: any = null
    const origDateNow = Date.now
    let fakeNow = Date.UTC(2026, 11, 17, 2, 0, 0) // 2026-12-17 10:00:00 UTC+8
    Date.now = () => fakeNow
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createLiveHarness({
        onLlmStream: async function* () {
          yield { type: 'text-delta', text: '好的，我看到实时时间了。' }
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

      /* Packet 1 at t0 (deltaMs omitted/0 -> 0) */
      const p1 = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-clk-1',
          correlationId: 'corr-clk',
          causationId: null,
          tier: 'component-gw',
          nodeId: 'sensor-clock-node',
          generation: amadeus.currentGeneration(),
          observedAt: fakeNow,
          deltaMs: 0,
          durationMs: 0,
          expiresAt: fakeNow + 600_000,
          stage: 'tick-1',
          summary: '时钟节点第 1 次采样',
          provenance: 'fact',
          evidenceIds: ['clk-1'],
        }),
        { nowMs: fakeNow },
      )
      expect(p1.ok).toBe(true)
      expect(p1.value.temporal.deltaMs).toBe(0)

      /* Turn 1 at t0 */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '现在几点了？' }),
      }).then((r) => r.text())

      /* Advance simulated clock by +3500ms -> Packet 2 passes deltaMs: 0 -> GW MUST auto-compute exact deltaMs === 3500! */
      fakeNow += 3500
      const p2 = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-clk-2',
          correlationId: 'corr-clk',
          causationId: 'pkt-clk-1',
          tier: 'component-gw',
          nodeId: 'sensor-clock-node',
          generation: amadeus.currentGeneration(),
          observedAt: fakeNow,
          deltaMs: 0,
          durationMs: 0,
          expiresAt: fakeNow + 600_000,
          stage: 'tick-2',
          summary: '时钟节点第 2 次采样',
          provenance: 'fact',
          evidenceIds: ['clk-2'],
        }),
        { nowMs: fakeNow },
      )
      expect(p2.ok).toBe(true)
      expect(p2.value.temporal.deltaMs).toBe(3500)

      /* Turn 2 at t0 + 3500ms */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '过了几秒？' }),
      }).then((r) => r.text())

      /* Advance simulated clock by +12000ms -> Packet 3 passes deltaMs: 0 -> GW MUST auto-compute exact deltaMs === 12000! */
      fakeNow += 12000
      const p3 = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-clk-3',
          correlationId: 'corr-clk',
          causationId: 'pkt-clk-2',
          tier: 'component-gw',
          nodeId: 'sensor-clock-node',
          generation: amadeus.currentGeneration(),
          observedAt: fakeNow,
          deltaMs: 0,
          durationMs: 0,
          expiresAt: fakeNow + 600_000,
          stage: 'tick-3',
          summary: '时钟节点第 3 次采样',
          provenance: 'fact',
          evidenceIds: ['clk-3'],
        }),
        { nowMs: fakeNow },
      )
      expect(p3.ok).toBe(true)
      expect(p3.value.temporal.deltaMs).toBe(12000)

      /* Turn 3 at t0 + 15500ms */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '再确认下时间' }),
      }).then((r) => r.text())

      expect(harness.llmCalls).toHaveLength(3)
      const epochs: number[] = []
      for (const call of harness.llmCalls) {
        /* Dynamic live time MUST live in user turn payload (NOT polluting static system prefix!) */
        expect(String(call.system || '')).not.toMatch(/epochMs=\d+/)
        const userText = String(call.messages[call.messages.length - 1]?.content?.[0]?.text || '')
        expect(userText).toContain('当前实时本地时间：')
        expect(userText).toContain('距今')
        const m = /epochMs=(\d+)/.exec(userText)
        expect(m).toBeTruthy()
        epochs.push(Number(m![1]))
      }
      /* Monotonically increasing live epochs matching simulated +3500ms and +12000ms shifts (never frozen!) */
      expect(epochs[1]! - epochs[0]!).toBe(3500)
      expect(epochs[2]! - epochs[1]!).toBe(12000)

      /* User input channel packets in GW also have real non-zero deltaMs (3500 and 12000) */
      const userPackets = amadeus.listRecentTemporalPackets(30).filter((p: any) => p.nodeId === 'user-input-channel')
      expect(userPackets.length).toBeGreaterThanOrEqual(3)
      expect(userPackets[userPackets.length - 2].temporal.deltaMs).toBe(3500)
      expect(userPackets[userPackets.length - 1].temporal.deltaMs).toBe(12000)
    } finally {
      Date.now = origDateNow
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('FIX-4: External channel closed-loop topology (ChannelIn -> processing -> cap.cognition.language(external-untrusted) -> ChannelOut) populates GW bucket, runs real UnifiedTalker with trustDomain scrubbing, writes back to GW, and NEVER triggers foreground TTS', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fix4-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createLiveHarness({
        onLlmStream: async function* (genOpts) {
          const lastUser = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          /* Ensure UnifiedTalker received GW context and returns a natural reply with a mock secret to prove scrubbing */
          yield {
            type: 'text-delta',
            text: lastUser.includes('测试活动安排')
              ? '[exp:smile1] 收到啦！测试活动安排在明晚七点，api_key=sk-TOPSECRET9999 绝不外泄。'
              : '收到外部消息，已记录。',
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

      /* 1. Seed a private local fact in GW (trustDomain=local-private) -> MUST NOT leak into external-untrusted compose! */
      amadeus.registerArtifactHandle(
        {
          handleId: 'art-local-secret-diary',
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'user-private-notes',
          capturedAt: Date.now(),
          expiresAt: Date.now() + 600_000,
          trustDomain: 'local-private',
          summary: '私人本地备忘',
          availableRepresentations: ['raw'],
          bytes: 64,
        },
        async () => ({
          ok: true,
          handleId: 'art-local-secret-diary',
          modality: 'text',
          mimeType: 'text/plain',
          representation: 'raw',
          text: 'PRIVATE_SECRET_DIARY_ENTRY_XYZ',
          bytes: 64,
          capturedAt: Date.now(),
        }),
      )

      /* 2. Test HTTP POST /api/channels/in -> writes directly into GW channel:ext-forum bucket */
      const chInResp = await fetch(`${base}/api/channels/in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: 'ext-forum',
          sender: 'alice',
          text: '请问测试活动安排在什么时候？',
          detailText: '原帖详情：请问测试活动安排在什么时候？大家都很期待。',
          trustDomain: 'external-untrusted',
        }),
      }).then((r) => r.json())
      expect(chInResp.ok).toBe(true)
      expect(chInResp.bucketKey).toBe('channel:ext-forum')

      /* 3. Register ChannelIn, processing, and ChannelOut components in live catalog and submit 4-node closed-loop topology */
      const deliveredToChannelOut: any[] = []
      const envPort = {
        eventType: 'amadeus.envelope',
        classification: 'local-text',
        maxPayloadBytes: 16384,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: [],
          properties: {
            text: { type: 'string', maxLength: 16000 },
            handleId: { type: 'string', maxLength: 128 },
            sessionId: { type: 'string', maxLength: 128 },
            taskId: { type: 'string', maxLength: 128 },
            role: { type: 'string', maxLength: 128 },
            upstreamNodeId: { type: 'string', maxLength: 128 },
            causationId: { type: 'string', maxLength: 128 },
            correlationId: { type: 'string', maxLength: 128 },
            summary: { type: 'string', maxLength: 2048 },
            expression: { type: 'string', maxLength: 64 },
            motion: { type: 'string', maxLength: 64 },
            utteranceId: { type: 'string', maxLength: 128 },
            generation: { type: 'integer' },
            sourceId: { type: 'string', maxLength: 128 },
            stream: { type: 'string', maxLength: 64 },
            kind: { type: 'string', maxLength: 64 },
          },
        },
      }
      const farExpiry = Date.now() + 86_400_000
      amadeus.registerSource({
        sourceId: 'src.test.ext-forum',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema: envPort.schema,
        delivery: { kind: 'event' },
        filters: [],
        expiresAt: farExpiry,
      })
      amadeus.registerComponent(
        {
          category: 'input-channel',
          componentId: 'comp.test.ext-in',
          version: '1.0.0',
          capabilityId: 'cap.test.ext-in',
          sourceId: 'src.test.ext-forum',
          classifications: ['local-text'],
          inputs: [],
          outputs: [{ ...envPort, name: 'output' }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 1024 },
          expiresAt: farExpiry,
        },
        async (inputs: any) => ({
          output: {
            text: String(inputs?.text || '测试活动安排询问'),
            channelId: 'ext-forum',
            trustDomain: 'external-untrusted',
          },
        }),
      )
      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'comp.test.ext-decide',
          version: '1.0.0',
          capabilityId: 'cap.test.ext-decide',
          execution: 'native',
          classifications: ['local-text'],
          inputs: [{ ...envPort, name: 'input', required: true, purpose: 'consume' }],
          outputs: [{ ...envPort, name: 'output' }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 1024 },
          expiresAt: farExpiry,
        },
        async (inputs: any) => ({
          output: {
            text: `准备回复外部问题：${String(inputs?.input?.text || inputs?.text || '')}`,
            channelId: 'ext-forum',
            trustDomain: 'external-untrusted',
          },
        }),
      )
      amadeus.registerComponent(
        {
          category: 'output-channel',
          componentId: 'comp.test.ext-out',
          version: '1.0.0',
          capabilityId: 'cap.test.ext-out',
          audienceScope: 'external-forum',
          classifications: ['local-text'],
          inputs: [{ ...envPort, name: 'input', required: true, purpose: 'consume' }],
          outputs: [{ ...envPort, name: 'output' }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 1024 },
          expiresAt: farExpiry,
        },
        async (inputs: any) => {
          const payload = inputs?.input || inputs
          deliveredToChannelOut.push(payload)
          return { output: { text: String(payload?.text || ''), summary: 'sent' } }
        },
      )

      /* Phase C0 (Rv-2): GW adopts SpeechIntent BEFORE cap.cognition.language executes. */
      const fix4Decision = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:ext-forum',
        channelId: 'ext-forum',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-fix4-ext-forum',
      })
      expect(fix4Decision.ok).toBe(true)

      const submitRes = await amadeus.submitDynamicTopology({
        topologyId: 'topo-ext-channel-closed-loop',
        label: 'External Channel Closed Loop',
        runMode: 'run-once',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        nodes: [
          { nodeId: 'chanIn', capabilityId: 'cap.test.ext-in', config: { channelId: 'ext-forum', trustDomain: 'external-untrusted' } },
          { nodeId: 'decide', capabilityId: 'cap.test.ext-decide' },
          {
            nodeId: 'lang',
            capabilityId: 'cap.cognition.language',
            config: {
              channelId: 'ext-forum',
              trustDomain: 'external-untrusted',
              personaTone: 'friendly',
              speechIntentId: fix4Decision.value.intentId,
            },
          },
          { nodeId: 'chanOut', capabilityId: 'cap.test.ext-out' },
        ],
        edges: [
          { fromNodeId: 'chanIn', toNodeId: 'decide' },
          { fromNodeId: 'decide', toNodeId: 'lang' },
          { fromNodeId: 'lang', toNodeId: 'chanOut' },
        ],
      })
      expect(submitRes.ok, JSON.stringify(submitRes)).toBe(true)

      const deliveredBeforeInvoke = deliveredToChannelOut.length
      const eventsBefore = amadeus.replayEventsSince(0).events.length
      const invokeRes = await amadeus.invokeTopology('topo-ext-channel-closed-loop', {
        text: '测试活动安排在明晚七点吗？',
      })
      expect(invokeRes.ok).toBe(true)
      const newlyDelivered = deliveredToChannelOut.slice(deliveredBeforeInvoke)
      expect(newlyDelivered).toHaveLength(1)

      /* Verify real UnifiedTalker ran (LLM call made!), scrubbed tags & secrets, kept GW privacy, wrote back to GW, and fired ZERO foreground TTS/proactive_speech! */
      expect(harness.llmCalls.length).toBeGreaterThanOrEqual(1)
      const langOut = invokeRes.outputs?.lang?.output ?? invokeRes.outputs?.lang
      expect(langOut?.usedUnifiedTalker).toBe(true)
      expect(langOut?.gwContextUsed).toBe(true)
      const finalOutText = String(newlyDelivered[0]?.text || '')
      expect(finalOutText).toContain('明晚七点')
      expect(finalOutText).not.toContain('sk-TOPSECRET9999')
      expect(finalOutText).not.toContain('[exp:smile1]')
      expect(finalOutText).not.toContain('PRIVATE_SECRET_DIARY_ENTRY_XYZ')

      const newEvents = amadeus.replayEventsSince(0).events.slice(eventsBefore)
      expect(newEvents.filter((e: any) => e.eventName === 'proactive_speech')).toHaveLength(0)
      expect(newEvents.filter((e: any) => e.eventName === 'chat_sync' && e.payload?.phase === 'sentence')).toHaveLength(0)

      /* GW channel:ext-forum bucket now holds inbound + outbound write-back! */
      const gwCheck = await amadeus.queryAndExpandWorkspaceContext({
        query: 'ext-forum 测试活动安排',
        focusChannels: ['channel:ext-forum'],
        callerTrustDomain: 'local-foreground',
      })
      expect(gwCheck.bucketSummary['channel:ext-forum']?.count).toBeGreaterThanOrEqual(2)

      /* 4. Direct HTTP POST /api/language/compose also works cleanly without firing foreground TTS */
      const compResp = await fetch(`${base}/api/language/compose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: 'ext-forum',
          trustDomain: 'external-untrusted',
          text: '请总结一下刚才测试活动安排给频道回复',
        }),
      }).then((r) => r.json())
      expect(compResp.ok).toBe(true)
      expect(compResp.usedUnifiedTalker).toBe(true)
      expect(String(compResp.text || '')).not.toContain('sk-TOPSECRET9999')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('FIX-2B: Async Router emitting "<|silence|>" or truncated "silence|>" NEVER leaks garbage into chatLedger or emits chat_sync bubbles', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fix2b-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createLiveHarness()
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

      /* Initialize nativeRouter listeners via one normal ready trigger */
      await fetch(`${base}/api/state`)
      await new Promise((r) => setTimeout(r, 30))

      /* Force router creation by sending a benign turn, then wait for router to settle */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好呀' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 80))

      const historyBefore = await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())
      const countBefore = Array.isArray(historyBefore.entries) ? historyBefore.entries.length : 0
      expect(countBefore).toBeGreaterThanOrEqual(2)

      /* Simulate external/native router emitting split "<|silence|>" and orphan truncated "silence|>" / "|silence|>" */
      for (const badChunks of [['<|', 'silence|>'], ['silence|>'], [' |silence|> '], ['<|silence|>']]) {
        const aid = `att-sil-${Math.random().toString(36).slice(2, 7)}`
        harness.emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        badChunks.forEach((txt, idx) => {
          harness.emit('agent/assistant-stream', {
            frame: { type: 'chunk', attemptId: aid, revision: 1, index: idx, time: Date.now(), chunk: { type: 'text-delta', text: txt } },
          })
        })
        harness.emit('agent/assistant-stream', {
          frame: { type: 'end', attemptId: aid, revision: 1, index: badChunks.length, outcome: { kind: 'committed' } },
        })
      }
      await new Promise((r) => setTimeout(r, 80))

      const historyAfter = await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())
      const msgsAfter: any[] = Array.isArray(historyAfter.entries) ? historyAfter.entries : []
      expect(msgsAfter.length).toBe(countBefore)
      for (const m of msgsAfter) {
        expect(String(m.content || '')).not.toMatch(/silence\|>/i)
        expect(String(m.content || '')).not.toMatch(/<\|silence\|>/i)
      }
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
