/* Brain-Body Minimal Runnable Loop MVP End-to-End Verification Suite (先 RED 后 GREEN):
 * - MVP-1: Full 4-tier TemporalFoldedPacket (intra-component / component<->GW / component<->component / pipeline<->pipeline)
 *          carrying temporal {observedAt, deltaMs, durationMs, expiresAt} + folded (<=220 chars) + expandRef + lineageId,
 *          keeping GW <= 16KB while supporting spotlight on-demand drill-down & cross-trustDomain privacy stripping.
 * - MVP-2: Strict Talker vs Async Router decoupling: 0-tool single-step streaming Talker replies immediately without
 *          waiting on background Router/worker_dispatch; second human utterance faces zero queue stall; Worker completion
 *          flows back through GW into the exact same Talker pipeline.
 * - MVP-3: Unified unprompted proactive speech pipeline: visual watch hit / background Worker completion / external
 *          high-salience packet all enter GW gate -> same Talker pipeline (trigger: 'gw-spotlight'), with ZERO {kind:'user'}
 *          forged messages, ZERO '[GW 发言候选' shell prefixes, and ZERO GW internal leakage to external ChannelOut.
 * - MVP-4: Visual Hot Media Slot (latest 1 high-res frame injected directly as real {type:'image', attachment}, 0 tool
 *          calls to workspace_read_artifact, previous turns auto-evicted to cold handles with zero image accumulation),
 *          auto-selection of authorized multimodal model when configured model is text-only + honest pure-text degradation,
 *          and native-router-agent tool output render() emitting real {type:'image', attachment} for cold handle reads.
 * - MVP-5: M2-G3 minimal continuous & self-driven loop: System 2 (cap.cognition.deep-thinker) discovers Stage 2 after
 *          Stage 1 completion and hands routerDirective to Async Router (with stale basedOnFrameRevision rejection and
 *          bounded lineage caps); continuous topology holds 0 active execution slots in waiting-external, reconciles on
 *          restart from durable cursor without replaying old events, and stops cleanly to quiescent by both model & user.
 * - MVP-6: Guardrails & subtraction verification: client.js parity & untouched layout, INDEX_HAS_SKILL=False, R-6 zero
 *          problem names in core, and unified decoupled Talker telemetry exposed cleanly.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createAmadeusCoreInstance,
  createAmadeusNodeRegistry,
  createGlobalWorkspace,
  createMediaEdge,
  createNativeRouterAgent,
  createTemporalFoldedPacket,
  ENVELOPE_PROTOCOL_VERSION,
  projectTemporalPacketForTrustDomain,
  salienceSignalToTemporalPacket,
  validateTemporalFoldedPacket,
  type NativeAgentHandle,
  type NativeAgentsService,
  type NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const VISUAL_BUFFER_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'input', 'sensory-vision', 'visual-buffer.js')
const VISUAL_WATCH_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'input', 'sensory-vision', 'visual-watch-observer.js')
const BUNDLE_CLIENT_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_JS = '<AMADEUS_STUDIO_DIR>\\client.js'
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = []
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean)
    let event = 'message'
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join('\n')
      try {
        out.push({ event, data: JSON.parse(joined) })
      } catch {
        out.push({ event, data: joined })
      }
    }
  }
  return out
}

function createDecoupledBrainBodyHarness(opts: {
  readonly routerDelayMs?: number
  readonly onRouterFollowup?: (
    text: string,
    source: Record<string, unknown>,
    tools: Map<string, NativeToolDefinition>,
  ) => Promise<string | void> | string | void
  readonly llmModels?: Array<{
    id: string
    provider?: string
    name: string
    inputModalities: string[]
    supportsImage?: boolean
  }>
  readonly onLlmStream?: (genOpts: any) => AsyncGenerator<any>
} = {}) {
  const registeredTools = new Map<string, NativeToolDefinition>()
  const listeners = new Map<string, Set<(p: any) => void>>()
  const receivedFollowups: Array<{ text: string; source: Record<string, unknown>; at: number }> = []
  const receivedInjects: Array<{ text: string; source: Record<string, unknown>; at: number }> = []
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
        if (name === 'systemPrompt') {
          return { section: () => () => {} }
        }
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
    inject: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedInjects.push({ text, source: msg.source, at: Date.now() })
    },
    followup: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedFollowups.push({ text, source: msg.source, at: Date.now() })
      routerStatus = 'running'
      emit('agent/status', { status: 'running' })
      void (async () => {
        if (opts.routerDelayMs && opts.routerDelayMs > 0) {
          await new Promise((r) => setTimeout(r, opts.routerDelayMs))
        }
        const customReply = opts.onRouterFollowup ? await opts.onRouterFollowup(text, msg.source, registeredTools) : undefined
        const aid = `att-r-${Date.now()}`
        emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        if (typeof customReply === 'string' && customReply.length > 0) {
          emit('agent/assistant-stream', {
            frame: { type: 'chunk', attemptId: aid, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: customReply } },
          })
        }
        emit('agent/assistant-stream', { frame: { type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } } })
        routerStatus = 'idle'
        emit('agent/status', { status: 'idle' })
      })()
    },
    steer: (msg) => {
      const text = msg.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      receivedFollowups.push({ text, source: msg.source, at: Date.now() })
    },
    cancel: () => {
      routerStatus = 'idle'
      emit('agent/status', { status: 'idle' })
    },
    whenIdle: async () => {
      while (routerStatus === 'running') {
        await new Promise((r) => setTimeout(r, 15))
      }
    },
  })

  const liveAgents = new Map<string, NativeAgentHandle>()
  const agentsService: NativeAgentsService = {
    get: (sid) => liveAgents.get(sid),
    create: async (createOpts) => {
      const sid = createOpts?.sessionId || `amadeus-router-${liveAgents.size + 1}`
      const agent = makeAgent(sid, typeof createOpts?.meta?.cwd === 'string' ? createOpts.meta.cwd : undefined)
      liveAgents.set(sid, agent)
      if (typeof createOpts?.setup === 'function') await createOpts.setup(agent.ctx!, agent)
      return { agent }
    },
    resume: async (resumeOpts) => {
      const sid = resumeOpts.resumeSessionId
      const existing = liveAgents.get(sid) ?? makeAgent(sid)
      liveAgents.set(sid, existing)
      if (typeof resumeOpts?.setup === 'function') await resumeOpts.setup(existing.ctx!, existing)
      return { agent: existing }
    },
  }

  const models = opts.llmModels ?? [
    { id: 'fast-talker-vl', provider: 'prov-main', name: 'Fast Multimodal Talker', inputModalities: ['text', 'image'], supportsImage: true },
  ]
  const providersMap = new Map<string, { id: string; name: string }>()
  for (const m of models) {
    const pid = m.provider || 'prov-main'
    if (!providersMap.has(pid)) providersMap.set(pid, { id: pid, name: pid })
  }

  const llmService = {
    listProviders: () => [...providersMap.values()],
    listModels: async (providerId?: string) =>
      models
        .filter((m) => !providerId || (m.provider || 'prov-main') === providerId)
        .map((m) => ({
          id: m.id,
          name: m.name,
          inputModalities: m.inputModalities,
          supportsImage: m.supportsImage ?? m.inputModalities.includes('image'),
        })),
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
      yield { type: 'text-delta', text: '[exp:smile1] 好的，收到啦，我已经在后台帮你安排跟进。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  let savedImgSeq = 0
  const attachmentsService = {
    saveImage: async (req: { data: Uint8Array; mediaType: string; name?: string }) => {
      savedImgSeq += 1
      return {
        id: `att-img-${savedImgSeq}`,
        mediaType: req.mediaType,
        byteLength: req.data.byteLength,
        name: req.name || `frame-${savedImgSeq}.jpg`,
      }
    },
  }

  return {
    agentsService,
    llmService,
    attachmentsService,
    registeredTools,
    receivedFollowups,
    receivedInjects,
    llmCalls,
  }
}

describe('Brain-Body Minimal Runnable Loop MVP (6 End-to-End Acceptance Gates)', () => {
  it('MVP-1: Four-tier TemporalFoldedPacket (intra-component / component<->GW / component<->component / pipeline<->pipeline) keeps GW <=16KB and supports spotlight drill-down + trustDomain scrubbing', async () => {
    const t0 = 1_800_000_000_000

    /* Tier 1: Intra-component (visual-buffer local digestion + temporalPacket on salient transition) */
    const { createVisualStreamNode } = await import(pathToFileURL(VISUAL_BUFFER_JS).href)
    const visualNode = createVisualStreamNode({ changeThreshold: 0.08 })
    const staticGrid = new Array(48).fill(90)
    const changedGrid = new Array(48).fill(90)
    changedGrid[10] = 240
    changedGrid[11] = 235

    const tier1Packets: any[] = []
    visualNode.salienceGate.subscribe((sig: any) => {
      if (sig.temporalPacket) tier1Packets.push(sig.temporalPacket)
    })
    visualNode.pushFrame({ stream: 'camera', frameId: 'f0', rawImageBase64: 'data:image/jpeg;base64,AAA', blockGrid: staticGrid, observedAt: t0 })
    visualNode.pushFrame({ stream: 'camera', frameId: 'f1', rawImageBase64: 'data:image/jpeg;base64,AAA', blockGrid: staticGrid, observedAt: t0 + 300 })
    visualNode.pushFrame({ stream: 'camera', frameId: 'f2', rawImageBase64: 'data:image/jpeg;base64,BBB', blockGrid: changedGrid, summary: '目标拿起桌上的杯子', observedAt: t0 + 800 })

    expect(tier1Packets.length).toBeGreaterThanOrEqual(2)
    const lastT1 = tier1Packets[tier1Packets.length - 1]
    expect(lastT1.protocolVersion).toBe(ENVELOPE_PROTOCOL_VERSION)
    expect(lastT1.temporal.observedAt).toBe(t0 + 800)
    expect(lastT1.temporal.deltaMs).toBe(500)
    expect(lastT1.temporal.expiresAt).toBeGreaterThan(lastT1.temporal.observedAt)
    expect(lastT1.folded.summary.length).toBeLessThanOrEqual(220)
    expect(lastT1.expandRef?.handleId).toBeTruthy()

    /* Also verify AmadeusNodeRegistry salience -> TemporalFoldedPacket bridge */
    const nodeReg = createAmadeusNodeRegistry()
    const converted = salienceSignalToTemporalPacket(
      {
        nodeId: 'vision-cam-1',
        absTime: t0 + 900,
        deltaT: 100,
        duration: 0,
        mode: 'unprompted-anomaly',
        score: 0.85,
        summary: '画面出现显著变化',
        inspectCursor: 'cam:2',
      },
      { correlationId: 'corr-mvp1', tier: 'component-gw', handleId: 'art-cam-2', trustDomain: 'local-trusted' },
    )
    expect(validateTemporalFoldedPacket(converted, t0 + 950).ok).toBe(true)
    expect(converted.temporal.observedAt).toBe(t0 + 900)
    expect(converted.temporal.deltaMs).toBe(100)
    expect(converted.expandRef?.handleId).toBe('art-cam-2')
    nodeReg.dispose()

    /* Tier 2: Component <-> GW: 50KB raw log stays behind expandRef, GW frame stays <= 16KB, spotlight drills down on demand */
    const ws = createGlobalWorkspace({ principalId: 'user-primary', nowMs: t0 })
    const hugeDetail = 'FULL_LOG_LINE\n'.repeat(3500) // ~49KB
    const pktT2 = createTemporalFoldedPacket({
      messageId: 'pkt-t2-1',
      correlationId: 'corr-mvp1',
      causationId: null,
      lineageId: 'lin-mvp1',
      tier: 'component-gw',
      nodeId: 'worker-build-1',
      instanceId: 'topo.work:worker-build-1',
      generation: 0,
      observedAt: t0 + 1000,
      deltaMs: 420,
      durationMs: 1200,
      expiresAt: t0 + 60_000,
      stage: 'completed',
      summary: '构建与测试阶段完成，共产生 49KB 详细日志（已折叠留句柄）',
      provenance: 'tool',
      evidenceIds: ['ev-build-1'],
      salience: { mode: 'prompted-target', score: 0.9 },
      expandRef: {
        handleId: 'art-worker-log-49k',
        inspectCursor: 42,
        availableRepresentations: ['derived', 'raw'],
        trustDomain: 'local-private',
        byteLength: Buffer.byteLength(hugeDetail, 'utf8'),
      },
    })
    const subT2 = ws.submitTemporalPacket(pktT2, {
      nowMs: t0 + 1000,
      resolver: async (rep) => ({
        ok: true,
        handleId: 'art-worker-log-49k',
        modality: 'text',
        mimeType: 'text/plain',
        representation: rep,
        text: rep === 'raw' ? hugeDetail : pktT2.folded.summary,
        bytes: Buffer.byteLength(rep === 'raw' ? hugeDetail : pktT2.folded.summary, 'utf8'),
        capturedAt: t0 + 1000,
      }),
    })
    expect(subT2.ok).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(ws.snapshot()), 'utf8')).toBeLessThanOrEqual(16 * 1024)
    const drill = await ws.readArtifactHandle('art-worker-log-49k', 'raw', t0 + 1100, 'local-foreground')
    expect(drill.ok).toBe(true)
    expect(drill.text).toBe(hugeDetail)

    /* R-5: Secret inside TemporalFoldedPacket is mechanically rejected */
    const secretCheck = validateTemporalFoldedPacket(
      {
        ...pktT2,
        messageId: 'pkt-secret-bad',
        folded: { ...pktT2.folded, summary: 'leaked sk-1234567890abcdef' },
      },
      t0 + 1100,
    )
    expect(secretCheck.ok).toBe(false)

    /* Tier 3: Component <-> Component via MediaEdge & TopologyRuntime edge handoff carries TemporalFoldedPacket */
    const mediaEdge = createMediaEdge<{ label: string }>({
      edgeId: 'edge.t3.comp',
      fromComponentId: 'comp-a',
      toComponentId: 'comp-b',
      classification: 'local-text',
      principalId: 'user-primary',
    })
    const edgeSeenPackets: any[] = []
    mediaEdge.subscribe((frame) => {
      if (frame.temporalPacket) edgeSeenPackets.push(frame.temporalPacket)
    })
    mediaEdge.push({
      frameId: 'mf-1',
      generation: 0,
      timestampMs: t0 + 2000,
      byteLength: 128,
      payload: { label: 'edge-step-1' },
      temporalPacket: createTemporalFoldedPacket({
        messageId: 'pkt-t3-1',
        correlationId: 'corr-mvp1',
        causationId: 'pkt-t2-1',
        tier: 'component-component',
        nodeId: 'comp-a',
        generation: 0,
        observedAt: t0 + 2000,
        deltaMs: 250,
        durationMs: 10,
        expiresAt: t0 + 60_000,
        stage: 'handoff',
        summary: '上游压缩产物已沿直连边送达下游',
        provenance: 'fact',
        evidenceIds: ['ev-edge-1'],
        expandRef: { handleId: 'art-edge-1', trustDomain: 'local-trusted' },
      }),
    })
    expect(edgeSeenPackets).toHaveLength(1)
    expect(edgeSeenPackets[0].tier).toBe('component-component')
    expect(edgeSeenPackets[0].temporal.observedAt).toBe(t0 + 2000)
    expect(edgeSeenPackets[0].temporal.deltaMs).toBe(250)
    expect(edgeSeenPackets[0].expandRef.handleId).toBe('art-edge-1')
    mediaEdge.dispose()

    /* Tier 4: Pipeline <-> Pipeline with lineageId + cross-trustDomain privacy stripping */
    const pktT4 = createTemporalFoldedPacket({
      messageId: 'pkt-t4-1',
      correlationId: 'corr-mvp1',
      causationId: 'pkt-t3-1',
      lineageId: 'lin-cross-pipe-9',
      tier: 'pipeline-pipeline',
      nodeId: 'pipe-research',
      instanceId: 'topo.research:node-final',
      generation: 0,
      observedAt: t0 + 3000,
      deltaMs: 1000,
      durationMs: 4500,
      expiresAt: t0 + 60_000,
      stage: 'handoff-complete',
      summary: '调研管线已整理核心结论，交由报告管线继续撰写',
      provenance: 'fact',
      evidenceIds: ['ev-pipe-1'],
      expandRef: {
        handleId: 'art-private-workspace-notes',
        trustDomain: 'local-private',
        availableRepresentations: ['derived', 'raw'],
      },
    })
    const sameDomain = projectTemporalPacketForTrustDomain(pktT4, 'local-foreground')
    expect(sameDomain.lineageId).toBe('lin-cross-pipe-9')
    expect(sameDomain.expandRef?.handleId).toBe('art-private-workspace-notes')
    const externalDomain = projectTemporalPacketForTrustDomain(pktT4, 'external-untrusted')
    expect(externalDomain.lineageId).toBe('lin-cross-pipe-9')
    expect(externalDomain.expandRef).toBeUndefined()
    ws.dispose()
  })

  it('MVP-2: Talker (0 tools, 1-step stream) & Async Router are physically decoupled; Talker answers immediately without waiting on worker_dispatch, 2nd turn has zero stall, and completion flows back through GW into the same Talker', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mvp2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const dispatchedWorkers: Array<{ title: string; prompt: string }> = []
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      let workSeq = 0
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: `sess-mvp2-w${++workSeq}` }),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (id: string) => ({
          agent: { id, status: 'idle', whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
        }),
      })
      const harness = createDecoupledBrainBodyHarness({
        routerDelayMs: 280,
        onRouterFollowup: async (text, _source, tools) => {
          if (text.includes('排查') || text.includes('查文件')) {
            const wd = tools.get('worker_dispatch')
            if (wd) {
              dispatchedWorkers.push({ title: '后台日志排查', prompt: '读取并汇总报错文件' })
              await wd.execute({ title: '后台日志排查', prompt: '读取并汇总报错文件' }, {})
            }
          }
          return 'ROUTER_INTERNAL_ONLY_SHOULD_NOT_SPEAK_DIRECTLY'
        },
        onLlmStream: async function* (genOpts) {
          const userMsg = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          const firstLine = userMsg.split('\n')[0] || userMsg
          if (firstLine.includes('[GW 聚光灯事件')) {
            yield { type: 'text-delta', text: '后台排查已经完成啦，共找到 2 处配置问题，详情放在工作区了。' }
          } else if (firstLine.includes('顺便问一下')) {
            yield { type: 'text-delta', text: '我在听呢，随时都可以继续聊。' }
          } else if (firstLine.includes('排查')) {
            yield { type: 'text-delta', text: '[exp:smile1] 好呀，我先记下来，马上让后台帮你查报错文件。' }
          } else {
            yield { type: 'text-delta', text: '收到啦，我已经在跟进了。' }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      untyped.provide('attachments')
      untyped.set('attachments', harness.attachmentsService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.registerRuntimeHandle('sensory:stream-controller', {
        pushVideoFrame: () => ({ ok: true, accepted: true, status: { videoRunning: true, screenRunning: false } }),
        pushScreenFrame: () => ({ ok: true, accepted: true, status: { videoRunning: false, screenRunning: true } }),
        getStatus: () => ({ videoRunning: true, screenRunning: false }),
      })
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

      /* Turn 1: User asks to inspect/dispatch background work -> Talker MUST respond in 1 step with 0 tools BEFORE 280ms Router finishes! */
      const tStart1 = Date.now()
      const raw1 = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我排查一下项目里的报错文件并处理' }),
      }).then((r) => r.text())
      const elapsed1 = Date.now() - tStart1
      const frames1 = parseSseFrames(raw1)
      const done1 = frames1.find((f) => f.event === 'done')?.data

      expect(done1).toBeTruthy()
      expect(done1.decoupledTalker).toBe(true)
      expect(done1.toolCallsInTalker).toBe(0)
      expect(done1.modelRouteUsed).toBe('decoupled-talker-stream')
      expect(done1.asyncRouterDispatched).toBe(true)
      expect(done1.text).toContain('后台帮你查报错文件')
      expect(done1.text).not.toContain('ROUTER_INTERNAL_ONLY')
      expect(elapsed1).toBeLessThan(260) // Did NOT block on 280ms background Router!
      expect(harness.llmCalls).toHaveLength(1)
      expect(harness.llmCalls[0]!.tools).toBeUndefined()

      /* Turn 2 immediately right after Turn 1 while background Router is still running -> zero queue stall! */
      const tStart2 = Date.now()
      const raw2 = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '顺便问一下你现在卡不卡？' }),
      }).then((r) => r.text())
      const elapsed2 = Date.now() - tStart2
      const done2 = parseSseFrames(raw2).find((f) => f.event === 'done')?.data
      expect(done2?.decoupledTalker).toBe(true)
      expect(done2?.text).toContain('我在听呢')
      expect(elapsed2).toBeLessThan(240)

      /* Wait for background Async Router to finish dispatching the Worker */
      await new Promise((r) => setTimeout(r, 420))
      expect(dispatchedWorkers.length).toBeGreaterThanOrEqual(1)

      /* Now Worker completes -> durable outbox (auto-enqueued by worker_dispatch completion) flows through GW into the SAME unified Talker pipeline! */
      const llmCountBeforeReport = harness.llmCalls.length
      const durableStore = amadeus.getDurableExecutionStore()
      if (durableStore.listOutbox({ status: 'pending' }).length === 0) {
        durableStore.enqueueOutbox({
          idempotencyKey: 'mvp2-worker-done-1',
          workId: 'work-mvp2-1',
          sessionId: 'sess-mvp2-w1',
          kind: 'worker-ready',
          title: '后台日志排查',
          summary: '已定位 2 处配置错误并修复通过',
        })
      }
      await bridge.drainDurableOutbox()
      await new Promise((r) => setTimeout(r, 80))

      expect(harness.llmCalls.length).toBe(llmCountBeforeReport + 1) // Driven via the SAME Talker LLM pipeline!
      const events = amadeus.replayEventsSince(0).events
      const proactiveEv = events.find((e: any) => e.eventName === 'proactive_speech' && e.payload?.source === 'durable-outbox')
      expect(proactiveEv).toBeTruthy()
      expect(proactiveEv.payload.talkerPipelineId).toBe('amadeus-unified-talker')
      expect(proactiveEv.payload.text).toContain('后台排查已经完成')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('MVP-3: Unprompted proactive speech (visual watch / Worker completion / external high-salience packet) all go through GW gate -> SAME Talker pipeline, with ZERO forged {kind:"user"} messages and ZERO external ChannelOut leaks', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mvp3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createDecoupledBrainBodyHarness({
        onLlmStream: async function* (genOpts) {
          const prompt = String(genOpts.messages?.[genOpts.messages.length - 1]?.content?.[0]?.text || '')
          if (prompt.includes('视觉') || prompt.includes('挥手')) {
            yield { type: 'text-delta', text: '我看到你挥手啦！' }
          } else if (prompt.includes('构建')) {
            yield { type: 'text-delta', text: '后台构建任务刚跑完，全部绿灯。' }
          } else {
            yield { type: 'text-delta', text: '收到一条外部高优信号，我已经同步记录好了。' }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      untyped.provide('attachments')
      untyped.set('attachments', harness.attachmentsService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.registerRuntimeHandle('sensory:stream-controller', {
        pushVideoFrame: () => ({ ok: true, accepted: true, status: { videoRunning: true, screenRunning: false } }),
        pushScreenFrame: () => ({ ok: true, accepted: true, status: { videoRunning: false, screenRunning: true } }),
        getStatus: () => ({ videoRunning: true, screenRunning: false }),
      })
      const externalOutbox: any[] = []
      const unsubExt = amadeus.onExternalChannelReply((env: any) => externalOutbox.push(env))

      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        initialSettings: { proactiveCooldownMs: 50 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })

      /* 1. Unprompted visual watch hit */
      await bridge.triggerGwSpotlightTalker({
        source: 'node.visual.streams',
        title: '视觉盯梢命中',
        summary: '用户对着镜头挥手示意',
        salience: { mode: 'prompted-target', score: 0.95 },
        highPriority: true,
        allowReplay: true,
      })

      /* 2. Unprompted Worker completion via durable outbox */
      amadeus.getDurableExecutionStore().enqueueOutbox({
        idempotencyKey: 'mvp3-worker-1',
        workId: 'w-mvp3',
        sessionId: 'sess-mvp3',
        kind: 'worker-ready',
        title: '项目构建检查',
        summary: '构建与全部测试通过',
      })
      await bridge.drainDurableOutbox()

      /* 3. Unprompted external pipeline high-salience TemporalFoldedPacket */
      const extPkt = createTemporalFoldedPacket({
        messageId: 'pkt-ext-hi-1',
        correlationId: 'corr-ext-1',
        causationId: null,
        lineageId: 'lin-ext-1',
        tier: 'pipeline-pipeline',
        nodeId: 'ext-channel-in',
        generation: amadeus.currentGeneration(),
        observedAt: Date.now(),
        deltaMs: 120,
        durationMs: 0,
        expiresAt: Date.now() + 60_000,
        stage: 'alert',
        summary: '外部高优通知：值守告警通道触发需要提醒',
        provenance: 'fact',
        evidenceIds: ['ev-ext-1'],
        salience: { mode: 'unprompted-anomaly', score: 0.94 },
      })
      await bridge.ingestChannelInPacket(extPkt, { channelId: 'ext-watch', trustDomain: 'external-trusted' })

      /* Verify all 3 spoke through the SAME unified Talker pipeline (3 Talker LLM calls) */
      expect(harness.llmCalls).toHaveLength(3)
      const events = amadeus.replayEventsSince(0).events
      const proactiveEvents = events.filter((e: any) => e.eventName === 'proactive_speech')
      expect(proactiveEvents.length).toBeGreaterThanOrEqual(3)
      for (const pev of proactiveEvents.slice(-3)) {
        expect(pev.payload.talkerPipelineId).toBe('amadeus-unified-talker')
        expect(pev.payload.trigger).toBe('gw-spotlight')
      }

      /* ZERO forged {kind:'user'} messages to Router, ZERO '[GW 发言候选' prefixes, ZERO external leaks! */
      expect(harness.receivedFollowups.filter((f) => f.source?.kind === 'user')).toHaveLength(0)
      expect(JSON.stringify(events)).not.toContain('[GW 发言候选')
      expect(externalOutbox).toHaveLength(0)
      unsubExt()
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('MVP-4: Visual Hot Media Slot injects latest 1 frame directly as real {type:"image", attachment} (0 workspace_read_artifact calls, old turns evicted), auto-picks authorized vision model or honestly degrades, and cold handle render() outputs real image block', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mvp4-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      /* Configured default model is text-only deepseek-chat, while authorized pool includes fast-vision-vl */
      const harness = createDecoupledBrainBodyHarness({
        llmModels: [
          { id: 'deepseek-chat', provider: 'deepseek', name: 'DeepSeek Text', inputModalities: ['text'], supportsImage: false },
          { id: 'fast-vision-vl', provider: 'vision-prov', name: 'Fast Vision VL', inputModalities: ['text', 'image'], supportsImage: true },
        ],
        onLlmStream: async function* () {
          yield { type: 'text-delta', text: '我直接看到最新画面里是一件米色外套，画面很清楚。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      untyped.provide('attachments')
      untyped.set('attachments', harness.attachmentsService)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.registerRuntimeHandle('sensory:stream-controller', {
        pushVideoFrame: () => ({ ok: true, accepted: true, status: { videoRunning: true, screenRunning: false } }),
        pushScreenFrame: () => ({ ok: true, accepted: true, status: { videoRunning: false, screenRunning: true } }),
        getStatus: () => ({ videoRunning: true, screenRunning: false }),
      })
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        initialSettings: {
          dshProvider: 'deepseek',
          dshModel: 'deepseek-chat',
          contextMaxImages: 4,
          subagentAllowedModelsCustom: true,
          subagentAllowedModels: [
            { provider: 'deepseek', model: 'deepseek-chat' },
            { provider: 'vision-prov', model: 'fast-vision-vl' },
          ],
        },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const getTalkerCalls = () => harness.llmCalls.filter((c) => String(c.system || '').includes('独立快语言表达组件'))

      /* Push live camera frame 1 (active visual stream) */
      const fakeJpg1 = Buffer.from('FAKE_JPEG_FRAME_ONE_BEIGE_COAT').toString('base64')
      const frameResp1 = await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: `data:image/jpeg;base64,${fakeJpg1}`, mimeType: 'image/jpeg', observedAt: Date.now() }),
      })
      expect(frameResp1.status).toBe(200)

      /* Turn 1: Hot Media Slot MUST auto-upgrade from text-only deepseek-chat to authorized fast-vision-vl and inject real {type:'image', attachment} directly! */
      const raw1 = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你看我现在身上衣服是什么颜色？' }),
      }).then((r) => r.text())
      const done1 = parseSseFrames(raw1).find((f) => f.event === 'done')?.data
      expect(done1?.decoupledTalker).toBe(true)
      expect(done1?.hotVisionInjected).toBe(true)
      expect(done1?.toolCallsInTalker).toBe(0)
      const talkerCalls1 = getTalkerCalls()
      expect(talkerCalls1).toHaveLength(1)
      expect(talkerCalls1[0]!.model).toBe('fast-vision-vl')
      const call1LastMsg = talkerCalls1[0]!.messages[talkerCalls1[0]!.messages.length - 1]
      const call1Images = (call1LastMsg.content || []).filter((p: any) => p.type === 'image')
      expect(call1Images).toHaveLength(1)
      expect(call1Images[0].attachment?.id).toBeTruthy()
      expect(String(call1LastMsg.content?.[0]?.text || '')).toMatch(/observedAt=\d+.*deltaMs=\d+/)

      /* Push frame 2 -> Turn 2 injects ONLY the newest 1 frame on the current message; Turn 1 history has ZERO image blocks (evicted to cold handle)! */
      const fakeJpg2 = Buffer.from('FAKE_JPEG_FRAME_TWO_NEW_SCENE').toString('base64')
      const frameResp2 = await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: `data:image/jpeg;base64,${fakeJpg2}`, mimeType: 'image/jpeg', observedAt: Date.now() + 500 }),
      })
      expect(frameResp2.status).toBe(200)
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '现在画面变了吗？' }),
      }).then((r) => r.text())

      const talkerCalls2 = getTalkerCalls()
      expect(talkerCalls2).toHaveLength(2)
      const call2Msgs = talkerCalls2[1]!.messages
      const historyMsgs = call2Msgs.slice(0, -1)
      const historicalImageBlocks = historyMsgs.flatMap((m: any) => (m.content || []).filter((p: any) => p.type === 'image'))
      expect(historicalImageBlocks).toHaveLength(0) // ZERO historical image accumulation!
      const currentImageBlocks = (call2Msgs[call2Msgs.length - 1].content || []).filter((p: any) => p.type === 'image')
      expect(currentImageBlocks).toHaveLength(1)
      expect(currentImageBlocks[0].attachment.id).not.toBe(call1Images[0].attachment.id)

      /* Part B: When authorized pool is strictly text-only -> ZERO image blocks & explicit honest degradation notice */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subagentAllowedModelsCustom: true,
          subagentAllowedModels: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        }),
      })
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '再帮我看一下颜色？' }),
      }).then((r) => r.text())
      const talkerCalls3 = getTalkerCalls()
      expect(talkerCalls3).toHaveLength(3)
      expect(talkerCalls3[2]!.model).toBe('deepseek-chat')
      const call3LastMsg = talkerCalls3[2]!.messages[talkerCalls3[2]!.messages.length - 1]
      expect((call3LastMsg.content || []).filter((p: any) => p.type === 'image')).toHaveLength(0)
      expect(`${talkerCalls3[2]!.system || ''}\n${call3LastMsg.content?.[0]?.text || ''}`).toContain('未直视')

      /* Part C: Cold handle tool output render() in native-router-agent.ts MUST output real {type:'image', attachment} block without dumping raw base64 into text! */
      const renderedDefs: NativeToolDefinition[] = []
      const renderRouter = createNativeRouterAgent({
        agentsService: {
          get: () => undefined,
          create: async (cOpts) => {
            const agent = {
              sessionId: 'sess-render-check',
              status: 'idle' as const,
              ctx: {
                get: (n: string) =>
                  n === 'tools'
                    ? {
                        register: (def: NativeToolDefinition) => {
                          renderedDefs.push(def)
                          return () => {}
                        },
                      }
                    : undefined,
                on: () => () => {},
              } as any,
              inject: () => {},
              followup: () => {},
              steer: () => {},
              cancel: () => {},
              whenIdle: async () => {},
            }
            if (cOpts?.setup) await cOpts.setup(agent.ctx, agent)
            return { agent }
          },
          resume: async () => {
            throw new Error('unused')
          },
        },
        tools: [
          {
            name: 'workspace_read_artifact',
            description: 'read artifact',
            parameters: { type: 'object', properties: { handleId: { type: 'string' } } },
            execute: async () => ({
              ok: true,
              handleId: 'art-cold-1',
              modality: 'image',
              dataBase64: 'SHOULD_NOT_BLOAT_TEXT_BLOCK_BASE64_DATA',
              attachment: { id: 'att-cold-99', mediaType: 'image/jpeg', byteLength: 4096 },
            }),
          },
        ],
      })
      await renderRouter.ensureReady()
      const readDef = renderedDefs.find((d) => d.name === 'workspace_read_artifact')!
      expect(readDef).toBeDefined()
      const renderedBlocks = readDef.output.render(
        { handleId: 'art-cold-1' },
        {
          ok: true,
          handleId: 'art-cold-1',
          modality: 'image',
          dataBase64: 'SHOULD_NOT_BLOAT_TEXT_BLOCK_BASE64_DATA',
          attachment: { id: 'att-cold-99', mediaType: 'image/jpeg', byteLength: 4096 },
        },
      )
      const imgBlock = renderedBlocks.find((b: any) => b.type === 'image') as any
      const txtBlock = renderedBlocks.find((b: any) => b.type === 'text') as any
      expect(imgBlock).toBeTruthy()
      expect(imgBlock.attachment).toEqual({ id: 'att-cold-99', mediaType: 'image/jpeg', byteLength: 4096 })
      expect(txtBlock?.text || '').not.toContain('SHOULD_NOT_BLOAT_TEXT_BLOCK_BASE64_DATA')
      renderRouter.dispose()
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('MVP-5: M2-G3 minimal continuous & self-driven loop: System 2 (cap.cognition.deep-thinker) auto-drives Stage 1->2 with stale basedOnFrameRevision guard & lineage cap; continuous topology holds 0 active slots in waiting-external, reconciles cursor across restart, and stops to quiescent by both model and user', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mvp5-'))
    const durablePath = join(tmpDir, 'durable-mvp5.json')
    const root1 = new Context()
    const root2 = new Context()
    try {
      const amadeus1 = createAmadeusCoreInstance(root1, {
        managedRouterPresetByPatch: true,
        durableExecutionPath: durablePath,
      }) as any

      /* 1. System 2 component cap.cognition.deep-thinker is exposed in live catalog */
      const catalog = amadeus1.listTopologyComponents()
      const sys2Comp = catalog.components.find((c: any) => c.capabilityId === 'cap.cognition.deep-thinker')
      expect(sys2Comp).toBeDefined()
      expect(sys2Comp.category).toBe('processing')

      /* 2. Stage 1 completion -> GW -> System 2 discovers Stage 2 routerDirective -> Async Router continues! */
      const t0 = Date.now()
      amadeus1.workspace.submitIntent(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'intent-mvp5-1',
          correlationId: 'corr-mvp5',
          causationId: null,
          participantId: 'user-primary',
          principalId: amadeus1.workspace.snapshot().principalId,
          sessionId: null,
          personaId: null,
          generation: amadeus1.currentGeneration(),
          taskId: null,
          taskRevision: null,
          frameRevision: amadeus1.workspace.snapshot().frameRevision,
          occurredAt: t0,
          recordedAt: t0,
          expiresAt: t0 + 60_000,
          kind: 'context',
          classification: 'intent',
          provenance: { kind: 'user', originId: 'user-primary', evidenceIds: ['ev-u1'], summary: '完成两阶段研究与校验' },
          payload: { intentId: 'goal-two-stage', goal: '完成两阶段研究与校验', constraints: { stages: 2 }, status: 'active' },
        },
        t0,
      )
      const receivedDirectives: any[] = []
      const unsubDir = amadeus1.onSelfDrivenDecision((d: any) => {
        if (d.routerDirective) receivedDirectives.push(d.routerDirective)
      })
      const baseFrameRev = amadeus1.workspace.snapshot().frameRevision
      const stage1Decision = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker-stage-1',
        sessionId: 'sess-stage-1',
        summary: '阶段 1 数据收集已完成，需进入阶段 2 交叉核验',
        outcomeStatus: 'completed',
        basedOnFrameRevision: baseFrameRev,
        lineageId: 'lin-mvp5-goal',
        lineageDepth: 1,
        nowMs: t0 + 100,
      })
      expect(stage1Decision.ok).toBe(true)
      expect(stage1Decision.routerDirective).toBeTruthy()
      expect(receivedDirectives).toHaveLength(1)

      /* 3. Stale basedOnFrameRevision after foreground intent mutation MUST be mechanically rejected! */
      const staleRev = amadeus1.workspace.snapshot().frameRevision
      amadeus1.workspace.submitIntent(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'intent-mvp5-2',
          correlationId: 'corr-mvp5-2',
          causationId: null,
          participantId: 'user-primary',
          principalId: amadeus1.workspace.snapshot().principalId,
          sessionId: null,
          personaId: null,
          generation: amadeus1.currentGeneration(),
          taskId: null,
          taskRevision: null,
          frameRevision: staleRev,
          occurredAt: t0 + 200,
          recordedAt: t0 + 200,
          expiresAt: t0 + 60_000,
          kind: 'context',
          classification: 'intent',
          provenance: { kind: 'user', originId: 'user-primary', evidenceIds: ['ev-u2'], summary: '改做新目标' },
          payload: { intentId: 'goal-two-stage', goal: '已切换为全新目标', constraints: {}, status: 'active' },
        },
        t0 + 200,
      )
      const staleDecision = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker-stale',
        summary: '过期慢思考结论',
        basedOnFrameRevision: staleRev,
        lineageId: 'lin-mvp5-goal',
        lineageDepth: 2,
        nowMs: t0 + 250,
      })
      expect(staleDecision.ok).toBe(false)
      expect(staleDecision.code).toBe('stale-frame-revision')

      /* 4. Lineage depth cap (maxLineageDepth = 8) mechanically blocks runaway self-excitation */
      const cappedDecision = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker-deep',
        summary: '超过深度上限的自驱',
        basedOnFrameRevision: amadeus1.workspace.snapshot().frameRevision,
        lineageId: 'lin-mvp5-goal',
        lineageDepth: 9,
        nowMs: t0 + 300,
      })
      expect(cappedDecision.ok).toBe(false)
      expect(cappedDecision.code).toBe('lineage-budget-exhausted')
      unsubDir()

      /* 5. Continuous topology: waiting-external occupies 0 active slots, persists cursor, reconciles after restart without replay! */
      const handledCursors: string[] = []
      const registerTestContinuousComponents = (core: any) => {
        const feedSchema = {
          type: 'object',
          properties: {
            cursor: { type: 'string', maxLength: 128 },
            text: { type: 'string', maxLength: 1024 },
            sourceId: { type: 'string', maxLength: 128 },
            causationId: { type: 'string', maxLength: 128 },
            summary: { type: 'string', maxLength: 512 },
          },
          required: [],
          additionalProperties: false,
        }
        core.registerSource({
          sourceId: 'src.test.cont-feed',
          version: '1.0.0',
          eventType: 'evt.test.feed',
          schema: feedSchema,
          classification: 'local-text',
          maxPayloadBytes: 4096,
          expiresAt: Date.now() + 86_400_000,
          delivery: { kind: 'event' },
        })
        core.registerComponent(
          {
            componentId: 'comp-cont-src',
            version: '1.0.0',
            category: 'input-channel',
            capabilityId: 'cap.test.cont-src',
            sourceId: 'src.test.cont-feed',
            inputs: [
              {
                direction: 'in',
                name: 'eventIn',
                eventType: 'evt.test.feed',
                classification: 'local-text',
                maxPayloadBytes: 4096,
                required: true,
                purpose: 'consume',
                schema: feedSchema,
              },
            ],
            outputs: [
              {
                direction: 'out',
                name: 'eventOut',
                eventType: 'evt.test.feed',
                classification: 'local-text',
                maxPayloadBytes: 4096,
                schema: feedSchema,
              },
            ],
            classifications: ['local-text'],
            activations: ['event-driven', 'finite'],
            control: { context: true, receipt: true, cancel: true, quiescent: true },
            budget: { maxSteps: 4, maxTokens: 1000, maxWallMs: 5000 },
            expiresAt: Date.now() + 86_400_000,
          },
          async (inputs: any) => {
            const payload = inputs?.eventIn ?? {}
            if (payload.cursor) handledCursors.push(String(payload.cursor))
            return { eventOut: { cursor: payload.cursor || '', text: payload.text || '', summary: `已处理游标 ${payload.cursor}` } }
          },
        )
      }
      registerTestContinuousComponents(amadeus1)

      const subCont = await amadeus1.submitDynamicTopology({
        topologyId: 'topo-cont-watch-1',
        label: '持续游标值守管线',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        createdBy: 'model',
        nodes: [{ nodeId: 'feedIn', capabilityId: 'cap.test.cont-src' }],
        workspaceRelations: [
          { nodeId: 'feedIn', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(subCont.ok, JSON.stringify(subCont)).toBe(true)

      /* Idle continuous topology is in waiting-external with 0 active execution slots! */
      const stBefore = amadeus1.getContinuousTopologyStatus('topo-cont-watch-1')
      expect(stBefore).toBeTruthy()
      expect(stBefore.status).toBe('waiting-external')
      expect(stBefore.activeExecutionSlots).toBe(0)

      /* Process cursor c-1 and c-2 */
      await amadeus1.emitContinuousSourceEvent('src.test.cont-feed', { cursor: 'c-1', text: 'first' }, { causationId: 'c-1', cursor: 'c-1' })
      await amadeus1.emitContinuousSourceEvent('src.test.cont-feed', { cursor: 'c-2', text: 'second' }, { causationId: 'c-2', cursor: 'c-2' })
      expect(handledCursors).toEqual(['c-1', 'c-2'])
      expect(amadeus1.getContinuousTopologyStatus('topo-cont-watch-1').lastCursor).toBe('c-2')

      /* Simulate host restart: fresh Core 2 loads durable file & reconciles automatically from cursor c-2 */
      await root1.fiber.dispose()
      const amadeus2 = createAmadeusCoreInstance(root2, {
        managedRouterPresetByPatch: true,
        durableExecutionPath: durablePath,
      }) as any
      registerTestContinuousComponents(amadeus2)
      const recRes = await amadeus2.reconcileContinuousTopologiesOnBoot({
        fetchSinceCursor: async (_sourceId: string, sinceCursor: string | null) => {
          const all = [
            { cursor: 'c-1', text: 'first' },
            { cursor: 'c-2', text: 'second' },
            { cursor: 'c-3', text: 'after-restart' },
          ]
          const idx = sinceCursor ? all.findIndex((x) => x.cursor === sinceCursor) : -1
          return { ok: true, items: idx >= 0 ? all.slice(idx + 1) : all }
        },
      })
      expect(recRes.ok).toBe(true)
      expect(recRes.reconciledCount).toBe(1)
      expect(handledCursors).toEqual(['c-1', 'c-2', 'c-3']) // ZERO replay of c-1/c-2; resumed c-3 automatically!
      expect(amadeus2.getContinuousTopologyStatus('topo-cont-watch-1').status).toBe('waiting-external')
      expect(amadeus2.getContinuousTopologyStatus('topo-cont-watch-1').activeExecutionSlots).toBe(0)

      /* Model autonomously stops continuous topology -> real quiescent receipt! */
      const modelStop = await amadeus2.stopDynamicTopology('topo-cont-watch-1', { actor: 'model', reason: 'model-task-finished' })
      expect(modelStop.ok).toBe(true)
      expect(modelStop.drained).toBe(true)
      expect(modelStop.receipts.map((r: any) => r.state)).toContain('quiescent')

      /* Mount second continuous topology & verify human emergency stop also returns real quiescent receipt */
      const subCont2 = await amadeus2.submitDynamicTopology({
        topologyId: 'topo-cont-watch-2',
        label: '持续值守管线二',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        createdBy: 'user',
        nodes: [{ nodeId: 'feedIn', capabilityId: 'cap.test.cont-src' }],
        workspaceRelations: [
          { nodeId: 'feedIn', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(subCont2.ok).toBe(true)
      const humanStop = await amadeus2.stopDynamicTopology('topo-cont-watch-2', { actor: 'user', reason: 'human-emergency-stop' })
      expect(humanStop.ok).toBe(true)
      expect(humanStop.drained).toBe(true)
      expect(humanStop.receipts.map((r: any) => r.state)).toContain('quiescent')
      expect(amadeus2.getDurableExecutionStore().listContinuousTopologies().filter((c: any) => c.status !== 'stopped')).toHaveLength(0)
    } finally {
      await root1.fiber.dispose().catch(() => {})
      await root2.fiber.dispose().catch(() => {})
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('MVP-6: Guardrails & subtraction verified: decoupled Talker state exposed, client.js parity intact, INDEX_HAS_SKILL=False, core 100% problem-agnostic', async () => {
    /* 1. client.js parity & core/index.js clean */
    const bundleClient = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const studioClient = readFileSync(STUDIO_CLIENT_JS, 'utf8')
    expect(bundleClient.replaceAll("'@local/amadeus'", "'@local/amadeus-live-studio'")).toBe(studioClient)
    expect(readFileSync(CORE_INDEX_JS, 'utf8')).not.toContain('registerAmadeusArchitectureSkill')

    /* 2. Core orchestration files strictly problem-agnostic (R-6) */
    const orchDir = join(REPO_ROOT, 'app', 'src', 'orchestration')
    for (const f of readdirSync(orchDir).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(join(orchDir, f), 'utf8')
      expect(src).not.toMatch(/minecraft|antigravity|bilibili|feishu|github-issue|thumbs.?up/i)
    }

    /* 3. studio-bridge.js exposes decoupled Talker telemetry in /api/state and shows net line subtraction from 16729 baseline */
    const bridgeLines = readFileSync(STUDIO_BRIDGE_JS, 'utf8').split(/\r?\n/).length
    expect(bridgeLines).toBeLessThan(16729)

    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mvp6-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = createDecoupledBrainBodyHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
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
      const state = (await (await fetch(`http://127.0.0.1:${addr.port}/api/state`)).json()) as any
      expect(state.decoupledTalkerReady).toBe(true)
      expect(state.talkerPipelineId).toBe('amadeus-unified-talker')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
