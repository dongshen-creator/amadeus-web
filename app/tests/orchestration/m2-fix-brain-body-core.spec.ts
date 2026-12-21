/* M2-Fix Brain-Body Core Hard Red-Line Verification Suite (先 RED 后 GREEN):
 * - BB-T1 (Task 1): Background task completion & 5x consecutive continuation retries produce ZERO `{ kind: 'user' }`
 *          forged user messages, ZERO `[GW 发言候选 · 持久汇报]` internal prefixes in chat/speech, and NEVER nest
 *          `纠偏续接:` beyond 1 layer (tracking retries via structured `attemptCount`).
 * - BB-T2 (Task 2): `worker_observe` anti-polling mechanical guard intercepts unchanged repeated reads with
 *          `{ ok: true, unchanged: true, pollingBlocked: true }`; Worker progress updates push 0-token folded 1-line
 *          digests into GlobalWorkspace peripheral projection without bloating GW; GW spotlight drill-down (`detail: true`
 *          or `detailHandleId`) penetrates on demand to read full detail.
 * - BB-T3 (Task 1 GW Isolation): GW internal spotlight shifts, self-driven goal discoveries, and GW->Router directives
 *          have ZERO leakage to external channels (e.g. TH / Feishu `ChannelOut`); `guardExternalChannelOutbound`
 *          mechanically blocks internal GW payloads/markers while permitting authorized `external-reply` payloads.
 * - BB-T4 (Task 3): Session-less `MediaEdge` & `sensory-vision` carry strictly monotonic `observedAt` + `deltaMs`,
 *          locally digest static unchanged frames without growing GW frame bytes, emit salient transitions + handle into GW,
 *          allow handle-based drill-down of raw frame + temporal slice, and expose full-duplex turn management as a
 *          replaceable protocol sub-pipeline distinct from the thin base physical anti-double-play lock.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createAmadeusCoreInstance,
  createDurableExecutionStore,
  createGlobalWorkspace,
  createMediaEdge,
  ENVELOPE_PROTOCOL_VERSION,
  guardExternalChannelOutbound,
  stripNestedContinuationPrefix,
  type NativeAgentHandle,
  type NativeAgentsService,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const VISUAL_BUFFER_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'input', 'sensory-vision', 'visual-buffer.js')
const VISUAL_WATCH_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'input', 'sensory-vision', 'visual-watch-observer.js')
const BUNDLE_CLIENT_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_JS = '<AMADEUS_STUDIO_DIR>\\client.js'
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')

function createCapturedRouterHarness() {
  const registeredTools = new Map<string, { description?: string; parameters?: any; execute: (args: any) => Promise<any> }>()
  const promptSections: Array<{ name: string; text: string }> = []
  const listeners = new Map<string, Set<(p: any) => void>>()
  const receivedFollowups: Array<{ text: string; source: Record<string, unknown> }> = []
  const receivedInjects: Array<{ text: string; source: Record<string, unknown> }> = []
  let status: 'idle' | 'running' = 'idle'

  const emit = (ev: string, p: any) => {
    for (const fn of listeners.get(ev) ?? []) fn(p)
  }

  const makeAgent = (sid: string, cwd?: string): NativeAgentHandle => ({
    sessionId: sid,
    get status() {
      return status
    },
    ctx: {
      get: (name: string) => {
        if (name === 'tools') {
          return {
            register: (def: any) => {
              registeredTools.set(def.name, def)
              return () => registeredTools.delete(def.name)
            },
          }
        }
        if (name === 'systemPrompt') {
          return {
            section: (sec: any) => {
              const txt = typeof sec.text === 'function' ? sec.text() : String(sec.text || '')
              promptSections.push({ name: sec.name, text: txt })
              return () => {}
            },
          }
        }
        if (name === 'skills') return { list: async () => [{ name: 'amadeus-architecture' }] }
        return undefined
      },
      on: (ev: string, fn: (p: any) => void) => {
        let s = listeners.get(ev)
        if (!s) {
          s = new Set()
          listeners.set(ev, s)
        }
        s.add(fn)
        return () => s!.delete(fn)
      },
    } as unknown as NativeAgentHandle['ctx'],
    session: { id: sid, header: { ...(cwd ? { cwd } : {}), meta: { agentPreset: 'amadeus-router' } } },
    inject: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedInjects.push({ text, source: msg.source })
    },
    followup: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedFollowups.push({ text, source: msg.source })
      status = 'running'
      emit('agent/status', { status: 'running' })
      queueMicrotask(() => {
        const aid = `att-${Date.now()}`
        emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        emit('agent/assistant-stream', {
          frame: { type: 'chunk', attemptId: aid, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '后台任务已经顺利完成了。' } },
        })
        emit('agent/assistant-stream', { frame: { type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } } })
        status = 'idle'
        emit('agent/status', { status: 'idle' })
      })
    },
    steer: () => {},
    cancel: () => {
      status = 'idle'
      emit('agent/status', { status: 'idle' })
    },
    whenIdle: async () => {},
  })

  const liveAgents = new Map<string, NativeAgentHandle>()
  const service: NativeAgentsService = {
    get: (sid) => liveAgents.get(sid),
    create: async (opts) => {
      const sid = opts?.sessionId || `amadeus-router-${liveAgents.size + 1}`
      const agent = makeAgent(sid, typeof opts?.meta?.cwd === 'string' ? opts.meta.cwd : undefined)
      liveAgents.set(sid, agent)
      if (typeof opts?.setup === 'function') await opts.setup(agent.ctx!, agent)
      return { agent }
    },
    resume: async (opts) => {
      const sid = opts.resumeSessionId
      const existing = liveAgents.get(sid) ?? makeAgent(sid)
      liveAgents.set(sid, existing)
      if (typeof opts?.setup === 'function') await opts.setup(existing.ctx!, existing)
      return { agent: existing }
    },
  }

  return { service, registeredTools, promptSections, receivedFollowups, receivedInjects }
}

describe('M2-Fix Brain-Body Core: Zero Fake User Reports, Zero worker_observe Polling, GW External Isolation & MOSS-VL Temporal Local Digestion', () => {
  it('BB-T1: Background completion & 5x consecutive continuations emit ZERO {kind:"user"} messages, ZERO "[GW 发言候选 · 持久汇报]" prefixes, and NEVER nest "纠偏续接:" (tracking retries via structured attemptCount)', async () => {
    /* 1. Pure title de-nesting check */
    expect(stripNestedContinuationPrefix('纠偏续接: 纠偏续接: 纠偏续接: 纠偏续接: 编译检查')).toBe('编译检查')

    /* 2. 5 consecutive steer/continuation retries through DshWorkBridge + DurableExecutionStore */
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-bb-t1-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: 'sess-cont-1' }),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (id: string) => ({
          agent: { id, status: 'idle', whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
        }),
      })
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]

      const initial = await amadeus.dispatchDshTask({ title: '运行项目编译与单测', prompt: '执行编译' })
      expect(initial.ok).toBe(true)

      /* Simulate 5 consecutive steer/continuation cycles when session transitions to idle */
      let lastTask = initial.value
      for (let i = 1; i <= 5; i += 1) {
        const steered = await amadeus.steerDshTask({
          sessionId: lastTask.sessionId,
          text: `第 ${i} 次续接纠偏`,
        })
        expect(steered.ok).toBe(true)
        lastTask = steered.value
        const prefixMatches = String(lastTask.title || '').match(/纠偏续接[:：]/g) || []
        expect(prefixMatches.length).toBeLessThanOrEqual(1)
        expect(lastTask.title).not.toMatch(/纠偏续接[:：]\s*纠偏续接[:：]/)
      }
      expect(lastTask.attemptCount).toBeGreaterThanOrEqual(5)

      /* Durable store retry/upsert also preserves clean title + increments attemptCount */
      const dStore = createDurableExecutionStore({ filePath: join(tmpDir, 'durable-bb1.json') })
      dStore.upsertWork({
        workId: 'w-nested',
        title: '纠偏续接: 纠偏续接: 纠偏续接: 性能分析',
        stage: 'working',
      })
      for (let i = 0; i < 5; i += 1) {
        dStore.retryWork('w-nested')
      }
      const wRec = dStore.getWork('w-nested')!
      expect(wRec.title).toBe('性能分析')
      expect(wRec.attemptCount).toBe(5)

      /* 3. Background durable outbox completion MUST NOT masquerade as { kind: 'user' } or leak '[GW 发言候选 · 持久汇报]' */
      const mock = createCapturedRouterHarness()
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable-live.json'),
      })
      const durableStore = amadeus.getDurableExecutionStore()
      durableStore.enqueueOutbox({
        idempotencyKey: 'bb-t1-done-1',
        workId: lastTask.taskId,
        sessionId: lastTask.sessionId,
        kind: 'worker-ready',
        title: '纠偏续接: 纠偏续接: 运行项目编译与单测',
        summary: '全部单测已通过',
      })
      await amadeus.runWatchdogPatrol()
      await new Promise((r) => setTimeout(r, 80))

      /* ZERO forged { kind: 'user' } messages sent to Router! */
      const forgedUserFollowups = mock.receivedFollowups.filter((m) => m.source?.kind === 'user')
      expect(forgedUserFollowups).toHaveLength(0)

      /* ZERO '[GW 发言候选' shell prefixes in followups, injects, chat history, or SSE events! */
      const allFollowupTexts = mock.receivedFollowups.map((m) => m.text).join('\n')
      expect(allFollowupTexts).not.toContain('[GW 发言候选')
      expect(allFollowupTexts).not.toMatch(/纠偏续接[:：]\s*纠偏续接[:：]/)

      const events = amadeus.replayEventsSince(0).events
      const eventJson = JSON.stringify(events)
      expect(eventJson).not.toContain('[GW 发言候选')
      expect(eventJson).not.toMatch(/纠偏续接[:：]\s*纠偏续接[:：]/)

      const addr = await bridge.listen(0, '127.0.0.1')
      const histRes = (await (await fetch(`http://127.0.0.1:${addr.port}/api/history`)).json()) as any
      const userEntries = (histRes.entries || []).filter((e: any) => e.role === 'user')
      expect(userEntries).toHaveLength(0)
      expect(JSON.stringify(histRes.entries || [])).not.toContain('[GW 发言候选')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('BB-T2: worker_observe mechanically intercepts unchanged polling (unchanged:true, pollingBlocked:true), host pushes 0-token folded Worker digest into GW, and GW spotlight drills down on demand (detail:true / detailHandleId)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-bb-t2-'))
    const root = new Context()
    let bridge: any = null
    try {
      let workerStep = 1
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        list: async () => ({
          items: [{ sessionId: 'sess-worker-poll', title: '日志编译 Worker', cwd: tmpDir, updatedAt: Date.now() }],
        }),
        create: async () => ({ sessionId: 'sess-worker-poll' }),
        prompt: async () => ({ accepted: true }),
        inspect: async (sid: string) => ({ sessionId: sid, seq: workerStep === 1 ? 2 : 3 }),
        page: async () => ({
          hasMore: false,
          records:
            workerStep === 1
              ? [
                  { seq: 1, event: { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '运行构建并汇总错误日志' }] } } },
                  { seq: 2, event: { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: '第 1 步：正在运行 TypeScript 编译检查。' }] } } },
                ]
              : [
                  { seq: 1, event: { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '运行构建并汇总错误日志' }] } } },
                  { seq: 2, event: { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: '第 1 步：正在运行 TypeScript 编译检查。' }] } } },
                  { seq: 3, event: { seq: 3, type: 'assistant/message', data: { content: [{ type: 'text', text: '第 2 步：编译通过，发现 0 错误，附详细输出日志 1200 字。' }] } } },
                ],
        }),
        resolveAgent: async (id: string) => ({
          agent: {
            id,
            status: 'running',
            whenIdle: async () => {},
            session: {
              id,
              deriveMessages: () =>
                workerStep === 1
                  ? [
                      { role: 'user', content: [{ type: 'text', text: '运行构建并汇总错误日志' }] },
                      { role: 'assistant', content: [{ type: 'text', text: '第 1 步：正在运行 TypeScript 编译检查。' }] },
                    ]
                  : [
                      { role: 'user', content: [{ type: 'text', text: '运行构建并汇总错误日志' }] },
                      { role: 'assistant', content: [{ type: 'text', text: '第 1 步：正在运行 TypeScript 编译检查。' }] },
                      { role: 'assistant', content: [{ type: 'text', text: '第 2 步：编译通过，发现 0 错误，附详细输出日志 1200 字。' }] },
                    ],
            },
          },
        }),
      })
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-1', title: 'Main', path: tmpDir, sessions: ['sess-worker-poll'] }],
        get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', title: 'Main', path: tmpDir, sessions: ['sess-worker-poll'] } : undefined),
      })

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]
      const mock = createCapturedRouterHarness()
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable-bb2.json'),
      })
      /* Ensure router tools + system prompt are registered */
      await amadeus.dispatchDshTask({ title: '日志编译 Worker', prompt: '运行构建' })
      const addr = await bridge.listen(0, '127.0.0.1')
      await fetch(`http://127.0.0.1:${addr.port}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '检查一下系统就绪' }),
      }).then((r) => r.text())

      /* 1. Prompt & continuity pulse MUST NOT encourage worker_observe polling */
      const bridgeSrc = readFileSync(STUDIO_BRIDGE_JS, 'utf8')
      expect(bridgeSrc).not.toContain('用 worker_steer/worker_observe 推动卡住的 Worker')
      const obsTool = mock.registeredTools.get('worker_observe')
      expect(obsTool).toBeDefined()
      expect(obsTool!.description || '').toMatch(/严禁.*轮询|不要.*轮询/)

      /* 2. Host 0-token local digestion pushed compact 1-line Worker digest + detailHandleId into GW */
      const digest = amadeus.getWorkerFoldedDigest('sess-worker-poll')
      expect(digest).toBeTruthy()
      expect(digest.sessionId).toBe('sess-worker-poll')
      expect(digest.detailHandleId).toBe('worker-detail:sess-worker-poll')
      const gwSnap = amadeus.workspace.snapshot()
      expect(Buffer.byteLength(JSON.stringify(gwSnap), 'utf8')).toBeLessThanOrEqual(16 * 1024)

      /* 3. First worker_observe returns verified read (unchanged: false) */
      const read1 = await obsTool!.execute({ sessionId: 'sess-worker-poll' })
      expect(read1.ok).toBe(true)
      expect(read1.verifiedRead).toBe(true)
      expect(read1.unchanged).toBe(false)
      expect(read1.detailHandleId).toBe('worker-detail:sess-worker-poll')

      /* 4. Repeated worker_observe while Worker state has NOT changed -> mechanically blocked! */
      const read2 = await obsTool!.execute({ sessionId: 'sess-worker-poll' })
      expect(read2.ok).toBe(true)
      expect(read2.unchanged).toBe(true)
      expect(read2.pollingBlocked).toBe(true)
      expect(String(read2.hint || '')).toMatch(/无新增进展|切勿继续轮询/)

      /* 5. GW Spotlight on-demand drill-down (`detail: true`) penetrates cleanly even when unchanged */
      const drillRes = await obsTool!.execute({ sessionId: 'sess-worker-poll', detail: true })
      expect(drillRes.ok).toBe(true)
      expect(drillRes.drillDown).toBe(true)
      expect(drillRes.unchanged).toBe(false)
      expect(String(drillRes.summary || '')).toContain('第 1 步')

      /* 6. Once Worker genuinely progresses (step 2) -> next worker_observe sees fresh update! */
      workerStep = 2
      const read3 = await obsTool!.execute({ sessionId: 'sess-worker-poll' })
      expect(read3.ok).toBe(true)
      expect(read3.unchanged).toBe(false)
      expect(String(read3.summary || '')).toContain('第 2 步')

      /* 7. Handle dereference through GlobalWorkspace also returns Worker detail on demand */
      const handleRead = await amadeus.readArtifactHandle('worker-detail:sess-worker-poll', 'raw', undefined, 'local-foreground')
      expect(handleRead.ok).toBe(true)
      expect(String(handleRead.text || '')).toContain('第 2 步')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('BB-T3: GW internal spotlight shifts, self-driven goal decisions & Router directives have ZERO leakage to external channels (TH / Feishu ChannelOut)', async () => {
    const t0 = 1_800_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'user-primary', nowMs: t0 })
    const externalDelivered: Array<{ targetChannel: string; text: string }> = []
    const unsubExt = ws.onExternalChannelReply((env) => {
      externalDelivered.push({ targetChannel: env.targetChannel, text: env.text })
    })

    try {
      /* 1. Trigger GW spotlight shifts & self-driven goal discovery -> ZERO external channel emissions! */
      ws.focusSpotlight({
        targetId: 'sess-internal-1',
        targetKind: 'session',
        sessionId: 'sess-internal-1',
        label: '内部调研会话',
        salienceScore: 95,
        reason: 'internal-spotlight-shift',
        nowMs: t0 + 100,
      })
      const dec = await ws.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker-internal',
        sessionId: 'sess-internal-1',
        summary: '内部阶段完成，下一步让 Router 拉起验证会话',
        outcomeStatus: 'completed',
        nowMs: t0 + 200,
        proposeNextStep: () => ({
          action: 'continue-and-speak',
          nextGoal: '继续跑内部校验',
          targetSessionId: 'sess-internal-2',
          routeInstruction: '拉起验证会话并核对日志',
          speechSummary: '第一步完成了，我接着跑校验。',
          reason: 'internal-next-step',
        }),
      })
      expect(dec.ok).toBe(true)
      expect(dec.routerDirective).toBeTruthy()
      /* External channel received ZERO internal GW events! */
      expect(externalDelivered).toHaveLength(0)

      /* 2. Mechanical guard MUST reject internal payload kinds, missing targetChannel, and internal GW shell markers */
      const blockSpotlight = ws.emitExternalChannelReply({
        messageId: 'ext-leak-1',
        targetChannel: 'th-public',
        trustDomain: 'external-untrusted',
        payloadKind: 'gw-spotlight-shift',
        provenanceKind: 'inference',
        text: '聚光灯已切至 sess-internal-1',
      })
      expect(blockSpotlight.ok).toBe(false)
      if (!blockSpotlight.ok) expect(blockSpotlight.code).toBe('gw-internal-isolation')

      const blockSelfDriven = ws.emitExternalChannelReply({
        messageId: 'ext-leak-2',
        targetChannel: 'th-public',
        trustDomain: 'external-untrusted',
        payloadKind: 'gw-self-driven-decision',
        provenanceKind: 'inference',
        text: 'routerDirective: 拉起验证会话',
      })
      expect(blockSelfDriven.ok).toBe(false)

      const blockMarkerLeak = guardExternalChannelOutbound({
        messageId: 'ext-leak-3',
        targetChannel: 'th-public',
        trustDomain: 'external-untrusted',
        payloadKind: 'external-reply',
        provenanceKind: 'inference',
        text: '[GW 发言候选 · 持久汇报] 内部续派决定',
      })
      expect(blockMarkerLeak.ok).toBe(false)
      if (!blockMarkerLeak.ok) expect(blockMarkerLeak.code).toBe('gw-internal-leak-blocked')

      const blockMissingChannel = guardExternalChannelOutbound({
        messageId: 'ext-leak-4',
        targetChannel: '',
        trustDomain: 'external-untrusted',
        payloadKind: 'external-reply',
        provenanceKind: 'inference',
        text: '正常对外回复',
      })
      expect(blockMissingChannel.ok).toBe(false)
      expect(externalDelivered).toHaveLength(0)

      /* 3. Only explicitly authorized clean external-reply with targetChannel + trustDomain succeeds */
      const allowReply = ws.emitExternalChannelReply({
        messageId: 'ext-ok-1',
        targetChannel: 'th-public',
        trustDomain: 'external-untrusted',
        payloadKind: 'external-reply',
        provenanceKind: 'inference',
        text: '你好，今天的实验进展一切顺利。',
        authorizedByLanguageNode: true,
      })
      expect(allowReply.ok).toBe(true)
      expect(externalDelivered).toEqual([{ targetChannel: 'th-public', text: '你好，今天的实验进展一切顺利。' }])
    } finally {
      unsubExt()
      ws.dispose()
    }
  })

  it('BB-T4: Session-less MediaEdge & sensory-vision carry monotonic observedAt + deltaMs, digest static frames locally without growing GW bytes, push salient transitions + handle into GW for drill-down, and expose turn-manager as a replaceable protocol sub-pipeline', async () => {
    /* 1. Session-less MediaEdge strictly stamps monotonic observedAt + deltaMs on every frame */
    const edge = createMediaEdge<{ kind: string; seq: number }>({
      edgeId: 'edge.vision.sessionless',
      fromComponentId: 'sensory-vision',
      toComponentId: 'vision-local-digester',
      classification: 'vision-frame',
      principalId: 'user-primary',
      overflowPolicy: 'drop-oldest-realtime',
    })
    const receivedFrames: Array<{ observedAt?: number; deltaMs?: number }> = []
    edge.subscribe((f) => {
      receivedFrames.push({ observedAt: f.observedAt, deltaMs: f.deltaMs })
    })
    const p1 = edge.push({ frameId: 'f1', generation: 0, timestampMs: 10_000, byteLength: 64, payload: { kind: 'frame', seq: 1 } })
    const p2 = edge.push({ frameId: 'f2', generation: 0, timestampMs: 10_500, byteLength: 64, payload: { kind: 'frame', seq: 2 } })
    /* Out-of-order lower timestamp is clamped monotonically so deltaMs >= 0 */
    const p3 = edge.push({ frameId: 'f3', generation: 0, timestampMs: 10_200, byteLength: 64, payload: { kind: 'frame', seq: 3 } })
    expect(p1.ok && p2.ok && p3.ok).toBe(true)
    expect(receivedFrames).toEqual([
      { observedAt: 10_000, deltaMs: 0 },
      { observedAt: 10_500, deltaMs: 500 },
      { observedAt: 10_500, deltaMs: 0 },
    ])
    expect(edge.metrics().lastObservedAt).toBe(10_500)
    expect(edge.metrics().lastDeltaMs).toBe(0)
    edge.dispose()

    /* 2. Visual stream local digestion: 5 consecutive static frames do NOT grow GW bytes; 1 salient transition enters GW with handle & drill-down! */
    const { createVisualStreamNode } = await import(pathToFileURL(VISUAL_BUFFER_JS).href)
    const { createVisualWatchObserver } = await import(pathToFileURL(VISUAL_WATCH_JS).href)
    const ws = createGlobalWorkspace({ principalId: 'user-primary', nowMs: 20_000 })
    const visualNode = createVisualStreamNode({ changeThreshold: 0.08 })
    const staticGrid = new Array(48).fill(100)
    const changedGrid = new Array(48).fill(100)
    changedGrid[12] = 240
    changedGrid[13] = 235

    let gwSalientWrites = 0
    visualNode.salienceGate.subscribe((sig: any) => {
      gwSalientWrites += 1
      const handleId = `vis-handle-${sig.inspectCursor}`
      ws.registerArtifactHandle(
        {
          handleId,
          modality: 'image',
          mimeType: 'image/jpeg',
          sourceComponentId: 'sensory-vision',
          capturedAt: sig.observedAt,
          expiresAt: sig.observedAt + 60_000,
          trustDomain: 'local-foreground',
          summary: sig.summary,
          availableRepresentations: ['derived', 'raw'],
          bytes: 128,
        },
        async (rep) => {
          const priv = visualNode.getLatestPrivateFrame('camera', { quality: 'high' })
          const slice = visualNode.getTemporalSlice('camera', { count: 4 })
          return {
            ok: true,
            handleId,
            modality: 'image',
            mimeType: 'image/jpeg',
            representation: rep,
            text: JSON.stringify({ hasRawFrame: Boolean(priv?.imageDataUrl), sliceCount: slice.length, slice }),
            bytes: 128,
            capturedAt: sig.observedAt,
          }
        },
        sig.observedAt,
      )
      ws.submitActivity(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: `vis-act-${gwSalientWrites}`,
          correlationId: 'corr-vis',
          causationId: null,
          participantId: 'sensory-vision',
          principalId: 'user-primary',
          sessionId: null,
          personaId: null,
          generation: 0,
          taskId: null,
          taskRevision: null,
          frameRevision: ws.snapshot().frameRevision,
          occurredAt: sig.observedAt,
          recordedAt: sig.observedAt,
          expiresAt: sig.observedAt + 60_000,
          kind: 'progress',
          classification: 'vision-salience',
          provenance: {
            kind: 'fact',
            originId: 'sensory-vision',
            evidenceIds: [handleId],
            summary: sig.summary,
          },
          payload: {
            activityId: 'vision:camera',
            status: 'active',
            summary: `${sig.summary} (observedAt=${sig.observedAt}, deltaMs=${sig.deltaMs})`,
          },
        },
        sig.observedAt,
      )
    })

    /* Initial baseline frame establishes local reference (1 write) */
    const f0 = visualNode.pushFrame({
      stream: 'camera',
      frameId: 'cam-0',
      rawImageBase64: 'data:image/jpeg;base64,BASELINE0',
      blockGrid: staticGrid,
      observedAt: 20_000,
    })
    expect(f0.observedAt).toBe(20_000)
    expect(f0.deltaMs).toBe(0)
    const gwBytesAfterBaseline = Buffer.byteLength(JSON.stringify(ws.snapshot()), 'utf8')
    const writesAfterBaseline = gwSalientWrites

    /* 5 consecutive static frames -> digested 100% locally, ZERO GW growth! */
    for (let i = 1; i <= 5; i += 1) {
      const sf = visualNode.pushFrame({
        stream: 'camera',
        frameId: `cam-static-${i}`,
        rawImageBase64: 'data:image/jpeg;base64,BASELINE0',
        blockGrid: staticGrid,
        observedAt: 20_000 + i * 400,
      })
      expect(sf.observedAt).toBe(20_000 + i * 400)
      expect(sf.deltaMs).toBe(400)
      expect(sf.digestedLocally).toBe(true)
      expect(sf.emittedToGw).toBe(false)
    }
    expect(gwSalientWrites).toBe(writesAfterBaseline)
    expect(Buffer.byteLength(JSON.stringify(ws.snapshot()), 'utf8')).toBe(gwBytesAfterBaseline)

    /* Salient frame -> emits to GW with observedAt + deltaMs + handle drill-down */
    const fSalient = visualNode.pushFrame({
      stream: 'camera',
      frameId: 'cam-salient-6',
      rawImageBase64: 'data:image/jpeg;base64,THUMBSUP_RAW',
      blockGrid: changedGrid,
      summary: '检测到显著手势动作',
      observedAt: 22_500,
    })
    expect(fSalient.observedAt).toBe(22_500)
    expect(fSalient.deltaMs).toBe(500)
    expect(fSalient.digestedLocally).toBe(false)
    expect(fSalient.emittedToGw).toBe(true)
    expect(gwSalientWrites).toBe(writesAfterBaseline + 1)

    /* Drill down through GW handle -> recovers raw frame flag + surrounding temporal slice */
    const drill = await ws.readArtifactHandle(`vis-handle-camera:${fSalient.seq}`, 'raw', 22_600, 'local-foreground')
    expect(drill.ok).toBe(true)
    const parsedDrill = JSON.parse(String(drill.text || '{}'))
    expect(parsedDrill.hasRawFrame).toBe(true)
    expect(parsedDrill.sliceCount).toBeGreaterThanOrEqual(4)
    expect(parsedDrill.slice.every((item: any) => typeof item.observedAt === 'number' && typeof item.deltaMs === 'number')).toBe(true)

    /* Verify visual-watch-observer PerceptionEvent also carries observedAt + deltaMs */
    const percEvents: any[] = []
    await visualNode.control({
      action: 'modulatePolicy',
      policy: { addWatch: { watchId: 'w-thumb', stream: 'camera', condition: '用户竖起大拇指' } },
    })
    const obs = createVisualWatchObserver({
      visualNode,
      invokeVlm: async () =>
        JSON.stringify({
          silence: false,
          needHighRes: false,
          salience: 'notable',
          stateSummary: '用户竖起大拇指',
          matchedWatches: [{ watchId: 'w-thumb', matched: true, evidence: '右手大拇指竖起' }],
        }),
      onPerceptionEvent: (ev: any) => percEvents.push(ev),
    })
    await obs.observeFrame({ stream: 'camera', observedAt: 23_000, forceEvaluate: true, rawImageBase64: 'data:image/jpeg;base64,THUMBSUP_RAW' })
    expect(percEvents).toHaveLength(1)
    expect(percEvents[0].observedAt).toBe(23_000)
    expect(typeof percEvents[0].deltaMs).toBe('number')
    obs.dispose()
    ws.dispose()

    /* 3. Full-duplex turn-manager exposed as replaceable protocol sub-pipeline distinct from base physical lock; client.js untouched & parity intact */
    const root = new Context()
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-bb-t4-'))
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable-bb4.json'),
      })
      const catalog = amadeus.listTopologyComponents()
      const tmComp = catalog.components.find((c: any) => c.capabilityId === 'cap.dialog.turn-manager')
      expect(tmComp).toBeDefined()
      expect(tmComp.architectureLayer).toBe('protocol-subpipeline')
      expect(tmComp.replaceable).toBe(true)
      expect(tmComp.baseLockBoundary).toBe('generation-and-speaker-mutex-only')
      expect(Array.isArray(tmComp.subPipelineStages) && tmComp.subPipelineStages.length >= 2).toBe(true)

      /* Guardrail: client.js parity intact & core/index.js clean */
      const bundleClient = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
      const studioClient = readFileSync(STUDIO_CLIENT_JS, 'utf8')
      expect(bundleClient.replaceAll("'@local/amadeus'", "'@local/amadeus-live-studio'")).toBe(studioClient)
      expect(readFileSync(CORE_INDEX_JS, 'utf8')).not.toContain('registerAmadeusArchitectureSkill')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
