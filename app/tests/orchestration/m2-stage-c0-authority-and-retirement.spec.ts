/* M2 Stage C — Phase C0 (Unique Expression Authority, GW Real Control, Old-Path Retirement & Legacy Migration)
 * Strict TDD RED -> GREEN suite covering C0-1 through C0-10:
 * C0-1: Decide / Generate / Commit separation — Language refuses without pre-adopted GW SpeechIntent; GW decides locally (<50ms, 0-token).
 * C0-2: Five separated control semantics (mute / pause / steer / stop / resume) — mute stops expression without stopping thinking; steer invalidates in-flight stale generation; stop drains quiescent; resume re-evaluates without mechanical backlog replay.
 * C0-3: Router permanently exits direct user-text path & archiveOnlyToGw retired — even when Language is unavailable, Router NEVER resurrects as a second mouth; background approved tasks still complete internally.
 * C0-4: Break GW -> ZERO new commitments, ZERO speech intents, ZERO outbound bypass.
 * C0-5: New continuous topology omitting workspaceRelations is mechanically rejected (NO silent default GW relation backdoor).
 * C0-6: Independent one-shot legacy migration — safe legacy topology explicitly migrates; unsafe/uncontrollable legacy topology pauses with honest reason; stacked -v2-v2 Router binding maps to stable logical binding key + generation/recoveryRevision.
 * C0-7: Expression vs Delivery separation — Language records language-composed (NEVER language-expressed / dispatch-confirmed); delivery & playback stages tracked separately (dispatch-accepted / dispatch-confirmed / playback-progress / dispatch-unknown).
 * C0-8: Mechanical DataPurpose assignment — untagged internal records or natural-language text NEVER granted external eligibility by regex alone; monotonic real deltaMs (no hardcoded deltaMs: 0).
 * C0-9: Same-Run upstream failure propagation — upstream failure blocks downstream nodes in same Run and run ends failed (never succeeded); topology projection separates healthState / lastRunOutcome / inFlightRunCount / lastSuccessAt / lastFailureAt.
 * C0-10: Multi-channel concurrent causal attribution (no global lastInboundSourceKind guessing) & honest latency telemetry (missing llmFirstTokenAt/firstClauseAt stay null, NEVER fabricated from llmDoneAt).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  admitRun,
  compile,
  createAmadeusCoreInstance,
  createDurableExecutionStore,
  createSessionBindingRegistry,
  guardDataPurposeBoundary,
  ORCHESTRATION_DEFAULT_LIMITS,
  reduceRun,
  type ComponentDecl,
  type PipelineIR,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const UNIFIED_TALKER_JS = '<AMADEUS_REPO>\\bundles\\amadeus\\components\\processing\\talker\\unified-talker.js'

function makeEnvSchema() {
  return {
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: {
      text: { type: 'string' as const, maxLength: 4096 },
      speechIntentId: { type: 'string' as const, maxLength: 256 },
    },
  }
}

function makeC0Harness(opts: { onLlmStream?: (genOpts: any) => AsyncGenerator<any> } = {}) {
  const listeners = new Map<string, Set<(p: any) => void>>()
  let routerStatus: 'idle' | 'running' = 'idle'
  const emit = (ev: string, p: any) => {
    for (const fn of listeners.get(ev) ?? []) fn(p)
  }
  const makeAgent = (sid: string, cwd?: string): any => ({
    sessionId: sid,
    get status() {
      return routerStatus
    },
    ctx: {
      get: (name: string) => {
        if (name === 'tools') return { register: () => () => {} }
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
    },
    session: { id: sid, header: { ...(cwd ? { cwd } : {}), meta: { agentPreset: 'amadeus-router' } } },
    inject: () => {},
    followup: () => {
      routerStatus = 'idle'
      emit('agent/status', { status: 'idle' })
    },
    steer: () => {},
    cancel: () => {
      routerStatus = 'idle'
      emit('agent/status', { status: 'idle' })
    },
    whenIdle: async () => {},
  })
  const liveAgents = new Map<string, any>()
  const agentsService: any = {
    get: (sid: string) => liveAgents.get(sid),
    create: async (cOpts: any) => {
      const sid = cOpts?.sessionId || `amadeus-router-c0-${liveAgents.size + 1}`
      const a = makeAgent(sid, cOpts?.meta?.cwd)
      liveAgents.set(sid, a)
      if (typeof cOpts?.setup === 'function') await cOpts.setup(a.ctx, a)
      return { agent: a }
    },
    resume: async (rOpts: any) => {
      const sid = rOpts.resumeSessionId
      const a = liveAgents.get(sid) ?? makeAgent(sid)
      liveAgents.set(sid, a)
      if (typeof rOpts?.setup === 'function') await rOpts.setup(a.ctx, a)
      return { agent: a }
    },
  }
  const llmService = {
    listProviders: () => [{ id: 'prov-c0', name: 'C0 Provider' }],
    listModels: async () => [{ id: 'model-c0', name: 'Model C0', inputModalities: ['text'] }],
    stream: async function* (genOpts: any) {
      if (opts.onLlmStream) {
        yield* opts.onLlmStream(genOpts)
        return
      }
      yield { type: 'text-delta', text: '这是经过 GW 采纳后生成的回复。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  return { agentsService, llmService, emit }
}

describe('M2 Stage C — Phase C0: Authority Convergence, GW Real Control & Old-Path Retirement', () => {
  it('C0-1 (Decide/Generate/Commit separation): Language refuses without GW-adopted SpeechIntent; GW decides locally (<50ms, 0-token) and authorizes generation', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = makeC0Harness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root) as any

      /* 1. Calling composeChannelLanguage WITHOUT a GW-adopted SpeechIntent MUST be mechanically refused! */
      const noIntentRes = await amadeus.composeChannelLanguage({
        channelId: 'ext-room-1',
        trustDomain: 'external-untrusted',
        text: '未经 GW 决定的语言生成必须被拒收',
      })
      expect(noIntentRes.ok).toBe(false)
      expect(noIntentRes.code).toBe('missing-speech-intent')

      /* 2. GW adopts SpeechIntent locally in <50ms with 0 LLM tokens, then Language generates cleanly */
      expect(typeof amadeus.adoptSpeechDecision).toBe('function')
      const t0 = performance.now()
      const decision = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:ext-room-1',
        channelId: 'ext-room-1',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-c0-1',
        evidenceIds: ['ev-c0-1'],
      })
      const elapsed = performance.now() - t0
      expect(decision.ok, JSON.stringify(decision)).toBe(true)
      expect(elapsed).toBeLessThan(50)
      expect(decision.value.adoptedByGw).toBe(true)
      expect(decision.value.audienceRef).toBe('channel:ext-room-1')
      expect(typeof decision.value.basedOnDecisionRevision).toBe('number')

      const composed = await amadeus.composeChannelLanguage({
        channelId: 'ext-room-1',
        trustDomain: 'external-untrusted',
        text: '回复测试',
        speechIntent: decision.value,
        correlationId: 'corr-c0-1',
      })
      expect(composed.ok, JSON.stringify(composed)).toBe(true)
      expect(composed.text.length).toBeGreaterThan(0)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('C0-2 (5 separated control semantics): mute / pause / steer / stop / resume have distinct real semantics and steer/mute block stale commits', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      let releaseSlowGen!: () => void
      const slowGenGate = new Promise<void>((r) => {
        releaseSlowGen = r
      })
      const harness = makeC0Harness({
        onLlmStream: async function* () {
          await slowGenGate
          yield { type: 'text-delta', text: '旧意图下迟到的回复' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root) as any

      /* 1. MUTE: stops expression to target audience ONLY, does NOT stop thinking or other audiences; unmute does NOT replay old text */
      expect(typeof amadeus.muteAudience).toBe('function')
      const muteRcpt = amadeus.muteAudience('channel:room-muted', { reason: 'user-muted-channel' })
      expect(muteRcpt.ok).toBe(true)
      expect(muteRcpt.receipts.some((r: any) => r.state === 'control-applied')).toBe(true)

      const mutedDecision = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:room-muted',
        channelId: 'room-muted',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-muted',
      })
      expect(mutedDecision.ok).toBe(false)
      expect(mutedDecision.code).toBe('audience-muted')

      /* Other audience & GW thinking/commitments remain completely unaffected! */
      const otherDecision = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:room-open',
        channelId: 'room-open',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-open',
      })
      expect(otherDecision.ok).toBe(true)
      const unmuteRes = amadeus.unmuteAudience('channel:room-muted', { reason: 'user-unmuted' })
      expect(unmuteRes.ok).toBe(true)
      expect(unmuteRes.replayedBacklogCount).toBe(0)

      /* 2. PAUSE & RESUME: pause stops progression without claiming completion; resume requires re-evaluation, no backlog replay */
      const pauseRes = amadeus.pauseActivity('act-c0-2', { reason: 'user-pause' })
      expect(pauseRes.ok).toBe(true)
      expect(pauseRes.status).toBe('paused')
      expect(amadeus.getActivityControlState('act-c0-2')?.status).toBe('paused')

      const pausedDecision = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:room-open',
        channelId: 'room-open',
        activityScope: { scopeId: 'act-c0-2' },
        purpose: 'answer',
        correlationId: 'corr-paused',
      })
      expect(pausedDecision.ok).toBe(false)
      expect(pausedDecision.code).toBe('activity-paused')

      const resumeRes = amadeus.resumeActivity('act-c0-2', { reason: 'user-resume' })
      expect(resumeRes.ok).toBe(true)
      expect(resumeRes.reevaluateIntentRequired).toBe(true)
      expect(resumeRes.replayBacklog).toBe(false)

      /* 3. STEER mid-generation: invalidates in-flight SpeechIntent so stale generation CANNOT commit! */
      const inflightDec = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:room-open',
        channelId: 'room-open',
        activityScope: { scopeId: 'act-c0-2' },
        purpose: 'answer',
        correlationId: 'corr-steer',
      })
      expect(inflightDec.ok).toBe(true)
      const genPromise = amadeus.composeChannelLanguage({
        channelId: 'room-open',
        trustDomain: 'external-untrusted',
        text: '按旧方向回答',
        speechIntent: inflightDec.value,
        correlationId: 'corr-steer',
      })
      /* Steer arrives BEFORE slow generation finishes */
      const steerRes = amadeus.steerActivity('act-c0-2', { instruction: '改为新方案 B', reason: 'user-steered' })
      expect(steerRes.ok).toBe(true)
      releaseSlowGen()
      const staleResult = await genPromise
      expect(staleResult.ok).toBe(false)
      expect(staleResult.code).toBe('decision-superseded')

      /* 4. STOP: terminates activity and reaches real quiescent; late callbacks cannot resurrect */
      const stopRes = amadeus.stopActivity('act-c0-2', { reason: 'user-stop', inFlightCount: 0 })
      expect(stopRes.ok).toBe(true)
      expect(stopRes.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)
      const postStopDec = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:room-open',
        channelId: 'room-open',
        activityScope: { scopeId: 'act-c0-2' },
        purpose: 'answer',
        correlationId: 'corr-post-stop',
      })
      expect(postStopDec.ok).toBe(false)
      expect(postStopDec.code).toBe('activity-stopped')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('C0-3 & C0-4 (Router permanently exits user text, archiveOnlyToGw retired & Break GW/Language): zero second mouth when Language unavailable, zero bypass when GW unavailable', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-c0-34-'))
    const root = new Context()
    let bridge: any = null
    try {
      /* Static decommission check: archiveOnlyToGw heuristic MUST be retired from studio-bridge.js and unified-talker.js! */
      const bridgeSrc = readFileSync(STUDIO_BRIDGE_JS, 'utf8')
      const talkerSrc = readFileSync(UNIFIED_TALKER_JS, 'utf8')
      expect(bridgeSrc).not.toContain('archiveOnlyToGw')
      expect(talkerSrc).not.toContain('archiveOnlyToGw')

      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = makeC0Harness()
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

      /* Initialize nativeRouter once */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '初始化测试' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 40))

      /* C0-3: Break Language -> Router stream MUST NEVER write user chat or resurrect as a second mouth! */
      amadeus.setCircuitBreakerState({ languageUnavailable: true })
      const histBefore = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries.length
      harness.emit('agent/assistant-stream', { frame: { type: 'start', attemptId: 'att-c0-router', revision: 1, turn: 2, step: 1 } })
      harness.emit('agent/assistant-stream', {
        frame: { type: 'chunk', attemptId: 'att-c0-router', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: 'Router 绝不可在 Language 断路时冒充第二张嘴直接说话。' } },
      })
      harness.emit('agent/assistant-stream', {
        frame: { type: 'end', attemptId: 'att-c0-router', revision: 1, index: 1, outcome: { kind: 'committed' } },
      })
      await new Promise((r) => setTimeout(r, 60))
      const histAfter = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries
      expect(histAfter.length).toBe(histBefore)
      expect(JSON.stringify(histAfter)).not.toContain('冒充第二张嘴')

      /* Approved background work still completes internally in GW while Language is down */
      const gwCommit = amadeus.adoptCommitment({ commitmentId: 'cm-c0-bg', summary: '后台获准任务仍可内部推进' })
      expect(gwCommit.ok).toBe(true)
      const gwDone = amadeus.recordCommitmentReceipt({ commitmentId: 'cm-c0-bg', status: 'completed', receiptId: 'rcpt-c0-bg' })
      expect(gwDone.ok).toBe(true)

      /* C0-4: Break GW -> ZERO new commitments, ZERO speech intents, ZERO outbound bypass */
      amadeus.setCircuitBreakerState({ gwUnavailable: true, languageUnavailable: false })
      expect(amadeus.adoptCommitment({ commitmentId: 'cm-c0-blocked', summary: '断 GW 不可采纳' }).ok).toBe(false)
      expect(
        amadeus.adoptSpeechDecision({ audienceRef: 'channel:any', channelId: 'any', purpose: 'answer', correlationId: 'corr-gw-down' }).ok,
      ).toBe(false)
      const composeDown = await amadeus.composeChannelLanguage({ channelId: 'any', text: '断 GW 不可生成' })
      expect(composeDown.ok).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C0-5 & C0-6 (No silent workspaceRelations backdoor + Independent one-shot legacy migration + Stable logical Router binding)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-c0-56-'))
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { durableExecutionPath: join(tmpDir, 'durable.json') }) as any
      const farExp = Date.now() + 86_400_000
      const goodComp: ComponentDecl = {
        category: 'processing',
        componentId: 'test.c0.good',
        version: '1.0.0',
        capabilityId: 'cap.c0.good',
        execution: 'native',
        maxInstances: 4,
        classifications: ['local-text'],
        inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
        outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
        activations: ['finite', 'event-driven'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
        expiresAt: farExp,
      }
      const unsafeComp: ComponentDecl = {
        ...goodComp,
        componentId: 'test.c0.unsafe',
        capabilityId: 'cap.c0.unsafe',
        control: { context: true, receipt: true, cancel: false, quiescent: false },
      }
      amadeus.registerComponent(goodComp, async () => ({ output: { text: 'ok' } }))
      amadeus.registerComponent(unsafeComp, async () => ({ output: { text: 'ok' } }))

      /* C0-5: New continuous topology OMITTING workspaceRelations (undefined!) MUST be mechanically rejected! */
      const omittedWs = await amadeus.submitDynamicTopology({
        topologyId: 'topo.c0.omit-ws',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'w1', capabilityId: 'cap.c0.good' }],
        /* workspaceRelations intentionally OMITTED! */
      })
      expect(omittedWs.ok).toBe(false)
      const codes = (omittedWs.rejectReasons || []).map((r: any) => r.code)
      expect(codes).toContain('missing-gw-state-ingress')
      expect(codes).toContain('missing-gw-control-reachability')

      /* C0-6a: Independent one-shot historical migration (NOT silent mount fallback!) */
      const store = amadeus.getDurableExecutionStore()
      store.upsertContinuousTopology({
        topologyId: 'topo.legacy.safe',
        label: 'Safe Legacy Topology',
        proposal: { topologyId: 'topo.legacy.safe', runMode: 'continuous', nodes: [{ nodeId: 'n1', capabilityId: 'cap.c0.good' }] },
        status: 'waiting-external',
      })
      store.upsertContinuousTopology({
        topologyId: 'topo.legacy.unsafe',
        label: 'Unsafe Legacy Topology',
        proposal: { topologyId: 'topo.legacy.unsafe', runMode: 'continuous', nodes: [{ nodeId: 'n1', capabilityId: 'cap.c0.unsafe' }] },
        status: 'waiting-external',
      })

      expect(typeof amadeus.migrateLegacyContinuousTopologies).toBe('function')
      const mig = amadeus.migrateLegacyContinuousTopologies()
      expect(mig.migratedIds).toContain('topo.legacy.safe')
      expect(mig.pausedIds).toContain('topo.legacy.unsafe')
      const safeAfter = store.listContinuousTopologies().find((t: any) => t.topologyId === 'topo.legacy.safe')
      const unsafeAfter = store.listContinuousTopologies().find((t: any) => t.topologyId === 'topo.legacy.unsafe')
      expect(Array.isArray((safeAfter?.proposal as any)?.workspaceRelations)).toBe(true)
      expect((safeAfter?.proposal as any)?.workspaceRelations.length).toBeGreaterThanOrEqual(1)
      expect(safeAfter?.migrationStatus).toBe('migrated')
      expect(unsafeAfter?.status).toBe('paused')
      expect(String(unsafeAfter?.pauseReason || '')).toMatch(/gw-control/i)

      /* C0-6b: Legacy stacked -v2-v2 Router session ID mapped to stable logical binding key + generation/recoveryRevision */
      const reg = createSessionBindingRegistry({ filePath: join(tmpDir, 'bindings.json') })
      expect(typeof amadeus.migrateLegacyRouterSessionBinding).toBe('function')
      const b1 = amadeus.migrateLegacyRouterSessionBinding({
        registry: reg,
        legacySessionId: 'amadeus-router-main-1797144879161-v2-v2-v2',
        generation: 3,
      })
      expect(b1.bindingKey).toBe('subject:router-primary')
      expect(b1.sessionId).toBe('amadeus-router-main-1797144879161-v2-v2-v2') // Preserves real DSH session ref without deleting!
      expect(b1.generation).toBe(3)
      expect(b1.recoveryRevision).toBe(1)
      expect(b1.legacyAliases).toContain('amadeus-router-main-1797144879161-v2-v2-v2')
      reg.dispose()
    } finally {
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C0-7 & C0-8 (Expression vs Delivery separation, mechanical DataPurpose, and real monotonic deltaMs)', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = makeC0Harness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root) as any

      const dec1 = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:c0-7',
        channelId: 'c0-7',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-c0-7',
      })
      expect(dec1.ok).toBe(true)
      const c1 = await amadeus.composeChannelLanguage({
        channelId: 'c0-7',
        trustDomain: 'external-untrusted',
        text: '第一句',
        speechIntent: dec1.value,
        correlationId: 'corr-c0-7',
      })
      expect(c1.ok).toBe(true)

      /* C0-7: Generation MUST record language-composed ONLY — NEVER language-expressed or dispatch-confirmed! */
      const chainBeforeDispatch = amadeus.getCausalChain('corr-c0-7')
      expect(chainBeforeDispatch.some((e: any) => e.stage === 'language-composed')).toBe(true)
      expect(chainBeforeDispatch.some((e: any) => e.stage === 'language-expressed')).toBe(false)
      expect(chainBeforeDispatch.some((e: any) => e.stage === 'dispatch-confirmed')).toBe(false)

      /* Explicit separate delivery/playback commit stages */
      expect(typeof amadeus.recordDispatchLifecycle).toBe('function')
      amadeus.recordDispatchLifecycle({
        stage: 'dispatch-accepted',
        correlationId: 'corr-c0-7',
        causationId: dec1.value.intentId,
        targetSurface: 'external-channel',
      })
      amadeus.recordDispatchLifecycle({
        stage: 'dispatch-confirmed',
        correlationId: 'corr-c0-7',
        causationId: dec1.value.intentId,
        targetSurface: 'external-channel',
        externalMessageId: 'ext-msg-77',
      })
      const chainAfter = amadeus.getCausalChain('corr-c0-7')
      expect(chainAfter.map((e: any) => e.stage)).toEqual(
        expect.arrayContaining(['speech-intent-issued', 'language-composed', 'dispatch-accepted', 'dispatch-confirmed']),
      )

      /* C0-8a: Mechanical DataPurpose — missing dataPurpose on strict outbound boundary MUST NOT be promoted by text alone! */
      const strictUnlabeled = guardDataPurposeBoundary({
        dataPurpose: undefined,
        text: '看起来像普通中文的未标注载荷',
        targetSurface: 'external-channel',
        requireExplicitPurpose: true,
      })
      expect(strictUnlabeled.ok).toBe(false)

      /* C0-8b: Second consecutive compose on same bucket gets REAL monotonic deltaMs > 0 (not hardcoded 0!) */
      await new Promise((r) => setTimeout(r, 15))
      const dec2 = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:c0-7',
        channelId: 'c0-7',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-c0-7b',
      })
      const c2 = await amadeus.composeChannelLanguage({
        channelId: 'c0-7',
        trustDomain: 'external-untrusted',
        text: '第二句',
        speechIntent: dec2.value,
        correlationId: 'corr-c0-7b',
      })
      expect(c2.ok).toBe(true)
      const pkts = amadeus.listTemporalBucketPackets('channel:c0-7', 10)
      expect(pkts.length).toBeGreaterThanOrEqual(2)
      expect(pkts[pkts.length - 1]!.temporal.deltaMs).toBeGreaterThan(0)
      expect(pkts[pkts.length - 1]!.temporal.deltaBaseline).toBe('monotonic')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('C0-9 (Same-Run upstream failure propagation & separated topology projection): upstream failure blocks downstream in same Run; projection separates healthState / lastRunOutcome / inFlightRunCount / lastSuccessAt / lastFailureAt', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root) as any
      const farExp = Date.now() + 86_400_000
      let downstreamCalled = false
      let failUpstream = true

      const upComp: ComponentDecl = {
        category: 'processing',
        componentId: 'test.c09.up',
        version: '1.0.0',
        capabilityId: 'cap.c09.up',
        execution: 'native',
        maxInstances: 4,
        classifications: ['local-text'],
        inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
        outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
        activations: ['finite', 'event-driven'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
        expiresAt: farExp,
      }
      const downComp: ComponentDecl = {
        ...upComp,
        componentId: 'test.c09.down',
        capabilityId: 'cap.c09.down',
      }
      amadeus.registerComponent(upComp, async () => {
        if (failUpstream) throw new Error('upstream-db-failure')
        return { output: { text: 'up-ok' } }
      })
      amadeus.registerComponent(downComp, async (inputs: any) => {
        downstreamCalled = true
        return { output: { text: `down:${String(inputs?.input?.text || '')}` } }
      })

      const sub = await amadeus.submitDynamicTopology({
        topologyId: 'topo.c09.chain',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'up', capabilityId: 'cap.c09.up' },
          { nodeId: 'down', capabilityId: 'cap.c09.down' },
        ],
        edges: [{ fromNodeId: 'up', fromPort: 'output', toNodeId: 'down', toPort: 'input' }],
        workspaceRelations: [{ nodeId: 'up', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] }],
      })
      expect(sub.ok, JSON.stringify(sub)).toBe(true)

      /* Run 1: upstream fails -> downstream MUST NOT execute, run status MUST be failed! */
      const r1 = await amadeus.executeMountedTopology('topo.c09.chain', { input: { text: 'x' } })
      expect(r1.ok).toBe(false)
      expect(r1.runState?.status).toBe('failed')
      expect(downstreamCalled).toBe(false)
      expect(r1.runState?.nodes['down']?.state).toBe('cancelled')

      /* Projection separates healthState, lastRunOutcome, inFlightRunCount, lastSuccessAt, lastFailureAt */
      const projAfterFail = amadeus.listMountedTopologyProjections().find((p: any) => p.topologyId === 'topo.c09.chain')
      expect(projAfterFail.lastRunOutcome).toBe('failed')
      expect(projAfterFail.inFlightRunCount).toBe(0)
      expect(projAfterFail.lastFailureAt).toBeTypeOf('number')
      expect(projAfterFail.lastSuccessAt).toBeNull()
      expect(projAfterFail.nodes.find((n: any) => n.nodeId === 'up')?.healthState).toBe('error')

      /* Run 2: upstream succeeds -> downstream executes, lastSuccessAt populated while lastFailureAt preserved! */
      failUpstream = false
      const r2 = await amadeus.executeMountedTopology('topo.c09.chain', { input: { text: 'y' } })
      expect(r2.ok).toBe(true)
      expect(downstreamCalled).toBe(true)
      const projAfterOk = amadeus.listMountedTopologyProjections().find((p: any) => p.topologyId === 'topo.c09.chain')
      expect(projAfterOk.lastRunOutcome).toBe('succeeded')
      expect(projAfterOk.lastSuccessAt).toBeTypeOf('number')
      expect(projAfterOk.lastFailureAt).toBeTypeOf('number')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('C0-10 (Multi-channel concurrent causal attribution & honest latency telemetry): concurrent channels keep distinct causal chains without global state; missing firstTokenAt stays null instead of llmDoneAt', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-c0-10-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      /* Mock LLM that returns a single final 'text' chunk without 'text-delta' to verify no fabricated llmFirstTokenAt = llmDoneAt */
      const harness = makeC0Harness({
        onLlmStream: async function* (genOpts) {
          await new Promise((r) => setTimeout(r, 20))
          const prompt = JSON.stringify(genOpts.messages || '')
          if (prompt.includes('CHANNEL_ALPHA')) {
            yield { type: 'text-delta', text: 'ALPHA_REPLY' }
          } else if (prompt.includes('CHANNEL_BETA')) {
            yield { type: 'text-delta', text: 'BETA_REPLY' }
          } else {
            /* Emit finish immediately with empty text so no first-token delta occurs! */
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]

      /* 1. Multi-channel concurrent causal attribution: Alpha & Beta run simultaneously with isolated correlationIds */
      const dA = amadeus.adoptSpeechDecision({ audienceRef: 'channel:alpha', channelId: 'alpha', trustDomain: 'external-untrusted', purpose: 'answer', correlationId: 'corr-alpha' })
      const dB = amadeus.adoptSpeechDecision({ audienceRef: 'channel:beta', channelId: 'beta', trustDomain: 'external-untrusted', purpose: 'answer', correlationId: 'corr-beta' })
      expect(dA.ok && dB.ok).toBe(true)
      const [rA, rB] = await Promise.all([
        amadeus.composeChannelLanguage({ channelId: 'alpha', trustDomain: 'external-untrusted', text: 'CHANNEL_ALPHA', speechIntent: dA.value, correlationId: 'corr-alpha' }),
        amadeus.composeChannelLanguage({ channelId: 'beta', trustDomain: 'external-untrusted', text: 'CHANNEL_BETA', speechIntent: dB.value, correlationId: 'corr-beta' }),
      ])
      expect(rA.ok && rB.ok).toBe(true)
      expect(rA.text).toContain('ALPHA_REPLY')
      expect(rB.text).toContain('BETA_REPLY')
      expect(amadeus.getCausalChain('corr-alpha').every((c: any) => c.correlationId === 'corr-alpha')).toBe(true)
      expect(amadeus.getCausalChain('corr-beta').every((c: any) => c.correlationId === 'corr-beta')).toBe(true)

      /* 2. Honest latency telemetry in studio-bridge.js: missing llmFirstTokenAt / firstClauseAt stay null (NEVER overwritten with llmDoneAt) */
      const bridgeSrc = readFileSync(STUDIO_BRIDGE_JS, 'utf8')
      expect(bridgeSrc).not.toMatch(/if\s*\(\s*llmFirstTokenAt\s*===\s*null\s*\)\s*llmFirstTokenAt\s*=\s*llmDoneAt/)
      expect(bridgeSrc).not.toMatch(/if\s*\(\s*firstClauseAt\s*===\s*null\s*\)\s*firstClauseAt\s*=\s*llmDoneAt/)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
