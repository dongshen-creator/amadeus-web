/* M2 Stage B (M2-G3 · Resident, Controlled & Self-Organizing Activity Network) Behavioral Suite (先 RED 后 GREEN):
 * SB-1: Stage A 3 live tail closures (Router monologue never hits chat/TTS, no -v2-v2 rotation stack, ledger correlationId/causationId).
 * SB-2: Five independent lifecycles (Network/Run/Session/MediaEdge/Artifact), >2h continuous survival without 1h hard expiry, grantExpiresAt ceiling.
 * SB-3: Compile-time & runtime mandatory GW bidirectional control reachability guard (D2) + R-1 honest unsupported receipt.
 * SB-4: Partial CAS hot-amend (drainedNodeIds vs untouchedNodeIds zero-interruption), atomic rollback on invalid amend, emergency stop real quiescent.
 * SB-5: Three traffic tracks concurrent coexistence (session-less MediaEdge vision + dedicated Session work + foreground dialog).
 * SB-6: Bounded System 2 premise re-validation (unrelated frameRevision+20 admitted; intentRevision/evidence-revoked rejected) + budgeted Active Drill-Down.
 * SB-7: Bounded self-driven discovery anti-perpetual-motion wall (no root lineage budget reset) + host restart Goal & continuous cursor reconciliation.
 * SB-8: Single ProviderTrafficShaper unified anti-429 backoff & authorized-pool failover (zero retry storm, zero unauthorized provider).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  compile,
  createAmadeusCoreInstance,
  createGlobalWorkspace,
  createMediaEdge,
  createTemporalFoldedPacket,
  ENVELOPE_PROTOCOL_VERSION,
  ORCHESTRATION_DEFAULT_LIMITS,
  type ComponentDecl,
  type GrantSnapshot,
  type NativeAgentHandle,
  type NativeAgentsService,
  type PipelineIR,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

function makeTestEnvSchema() {
  return {
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: {
      text: { type: 'string' as const, maxLength: 4096 },
      cursor: { type: 'string' as const, maxLength: 128 },
    },
  }
}

function makeStageBHarness(opts: {
  onLlmStream?: (genOpts: any) => AsyncGenerator<any>
  providers?: Array<{ id: string; name: string; models: Array<{ id: string; name: string; inputModalities?: string[] }> }>
} = {}) {
  const listeners = new Map<string, Set<(p: any) => void>>()
  const llmCalls: Array<{ provider: string; model: string; caller?: string; at: number }> = []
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
    } as unknown as NativeAgentHandle['ctx'],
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

  const liveAgents = new Map<string, NativeAgentHandle>()
  const agentsService: NativeAgentsService = {
    get: (sid) => liveAgents.get(sid),
    create: async (cOpts) => {
      const sid = cOpts?.sessionId || `amadeus-router-sb-${liveAgents.size + 1}`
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

  const providerList = opts.providers ?? [
    {
      id: 'prov-a',
      name: 'Provider A',
      models: [{ id: 'model-a', name: 'Model A', inputModalities: ['text', 'image'] }],
    },
  ]

  const llmService = {
    listProviders: () => providerList.map((p) => ({ id: p.id, name: p.name })),
    listModels: async (provId: string) => providerList.find((p) => p.id === provId)?.models ?? [],
    stream: async function* (genOpts: any) {
      llmCalls.push({ provider: genOpts.provider, model: genOpts.model, at: Date.now() })
      if (opts.onLlmStream) {
        yield* opts.onLlmStream(genOpts)
        return
      }
      yield { type: 'text-delta', text: `收到，我在处理中（第 ${llmCalls.length} 条自然回复），有进展再告诉你。` }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  return { agentsService, llmService, llmCalls, emit }
}

describe('M2 Stage B (M2-G3): Resident, Controlled & Self-Organizing Activity Network', () => {
  it('SB-1 (Stage A 3 Tail Closures): Router internal monologue never leaks to chat/TTS, session rotation never stacks -v2-v2, and chat ledger persists real correlationId/causationId', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sb1-'))
    const root = new Context()
    let bridge: any = null
    try {
      /* 1. Verify computeNextRotatedSessionId never stacks -v2-v2 across 10 consecutive rotations */
      const orchMod = (await import('../../src/orchestration/index.ts')) as any
      expect(typeof orchMod.computeNextRotatedSessionId).toBe('function')
      let sid = 'amadeus-router-main-1797144879161-v2-v2-v2'
      const seen = new Set<string>([sid])
      for (let i = 0; i < 10; i += 1) {
        sid = orchMod.computeNextRotatedSessionId(sid, sid)
        expect(sid).not.toMatch(/-v\d+-v\d+/i)
        expect(sid).toMatch(/^amadeus-router-main-v\d+$/)
        expect(seen.has(sid)).toBe(false)
        seen.add(sid)
      }

      /* 2. Boot bridge with decoupled Talker active + ledger file on disk */
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = makeStageBHarness()
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const ledgerPath = join(tmpDir, 'amadeus-chat-ledger.jsonl')
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: harness.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: ledgerPath,
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Foreground human turn initializes router & writes correlated ledger entries */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好，帮我看下当前状态' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 60))

      const eventsBefore = amadeus.replayEventsSince(0).events.length
      const histBefore = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries.length

      /* Simulate Router internal monologue arriving on agent/assistant-stream while Talker is active (background assessment!) */
      for (const monologue of ['还是那位在吐槽游客期功能，不用管', '只是闲聊，不用理会']) {
        const aid = `att-mono-${Math.random().toString(36).slice(2, 6)}`
        harness.emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 2, step: 1 } })
        harness.emit('agent/assistant-stream', {
          frame: { type: 'chunk', attemptId: aid, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: monologue } },
        })
        harness.emit('agent/assistant-stream', {
          frame: { type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } },
        })
      }
      await new Promise((r) => setTimeout(r, 80))

      /* MUST NOT leak into chat history, chat_sync, or TTS — MUST archive internally in GW! */
      const histAfter = (await fetch(`${base}/api/chat/history?limit=50`).then((r) => r.json())).entries
      expect(histAfter.length).toBe(histBefore)
      expect(JSON.stringify(histAfter)).not.toContain('不用理会')
      expect(JSON.stringify(histAfter)).not.toContain('不用管')
      const newEvents = amadeus.replayEventsSince(0).events.slice(eventsBefore)
      expect(newEvents.filter((e: any) => e.eventName === 'chat_sync' && /不用理会|不用管/.test(JSON.stringify(e)))).toHaveLength(0)

      /* Verify Router internal monologue was archived into GW as internal-record */
      const gwRouterPackets = amadeus
        .listRecentTemporalPackets(40)
        .filter((p: any) => p.dataPurpose === 'internal-record' && /不用理会|不用管/.test(String(p.folded?.summary || '')))
      expect(gwRouterPackets.length).toBeGreaterThanOrEqual(1)

      /* Trigger proactive spoken turn and verify JSONL ledger on disk has non-null correlationId + causationId */
      await bridge.triggerGwSpotlightTalker({
        source: 'worker:sess-sb1',
        title: '后台构建结果',
        summary: '验证完成，所有检查绿灯。',
        salience: { mode: 'prompted-target', score: 0.94 },
        highPriority: true,
      })
      await new Promise((r) => setTimeout(r, 40))

      const rawLines = readFileSync(ledgerPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      expect(rawLines.length).toBeGreaterThanOrEqual(3) // user + assistant + proactive
      for (const rec of rawLines) {
        expect(rec.correlationId).toBeTruthy()
        expect(typeof rec.correlationId).toBe('string')
      }
      const assistantEntries = rawLines.filter((r: any) => r.role === 'assistant')
      expect(assistantEntries.length).toBeGreaterThanOrEqual(2)
      for (const aRec of assistantEntries) {
        expect(aRec.causationId).toBeTruthy()
      }
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SB-2 (Five Independent Lifecycles & >2h Survival Within grantExpiresAt): Session end and single Run timeout/failure never destroy owning continuous Network; >2h auto-renews inside grantExpiresAt and stops cleanly past grantExpiresAt', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root) as any
      const t0 = 1_800_000_000_000
      const grantExpiresAt = t0 + 3 * 3_600_000 // 3h authorization ceiling
      const farCompExp = t0 + 30 * 24 * 3_600_000
      let failNextRun = false
      let execCount = 0

      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'test.sb2.worker',
          version: '1.0.0',
          capabilityId: 'cap.sb2.worker',
          execution: 'native',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
          expiresAt: farCompExp,
        },
        async (inputs: any) => {
          execCount += 1
          if (failNextRun) {
            failNextRun = false
            throw new Error('simulated single-run timeout')
          }
          return { output: { text: `ok-${execCount}-${String(inputs?.input?.text || '')}` } }
        },
      )

      const grants: GrantSnapshot = {
        principalId: 'local-user',
        revision: 1,
        expiresAt: grantExpiresAt,
        capabilityRefs: [{ id: 'cap.sb2.worker', version: '1.0.0' }],
        sourceIds: [],
        pipelineIds: ['topo.sb2.resident'],
        networkIds: [],
        outputScopes: ['local-workspace'],
      }

      const sub = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb2.resident',
        label: 'Resident Continuous Network',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        createdBy: 'model',
        lifetimeMs: 1_800_000, // 30min initial network lease (shorter than 2.5h test advance)
        lifetimes: {
          runTimeoutMs: 5_000,
          callTimeoutMs: 2_000,
          grantExpiresAt,
        },
        nodes: [{ nodeId: 'n1', capabilityId: 'cap.sb2.worker' }],
        workspaceRelations: [
          { nodeId: 'n1', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
        grants,
        nowMs: t0,
      })
      expect(sub.ok, JSON.stringify(sub)).toBe(true)
      expect(sub.topology.lifetimes).toBeTruthy()
      expect(sub.topology.lifetimes.grantExpiresAt).toBe(grantExpiresAt)
      expect(sub.topology.lifetimes.runTimeoutMs).toBe(5_000)
      expect(sub.topology.lifetimes.callTimeoutMs).toBe(2_000)

      /* 1. Bound worker Session ends -> owning Network MUST remain active! */
      amadeus.upsertSessionBinding({
        bindingKey: 'topology:topo.sb2.resident:n1',
        sessionId: 'sess-sb2-ephemeral',
        role: 'worker',
        topologyId: 'topo.sb2.resident',
        nodeId: 'n1',
        state: 'active',
      })
      amadeus.markSessionBindingCompleted('topology:topo.sb2.resident:n1', t0 + 10_000)
      expect(amadeus.getMountedTopology('topo.sb2.resident')?.status).toBe('active')

      /* 2. Single Run fails/times out -> owning Network MUST survive & execute next Run! */
      failNextRun = true
      const failedRun = await amadeus.executeMountedTopology('topo.sb2.resident', { input: { text: 'r1' } }, { nowMs: t0 + 20_000 })
      expect(failedRun.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo.sb2.resident')?.status).toBe('active')

      /* 3. Advance clock +2.5h (> 1h hard expiry AND > 30m initial lease, still inside 3h grantExpiresAt) -> auto-renews & succeeds! */
      const tPlus2_5h = t0 + Math.round(2.5 * 3_600_000)
      const after2_5h = await amadeus.executeMountedTopology(
        'topo.sb2.resident',
        { input: { text: 'after-2.5h' } },
        { nowMs: tPlus2_5h, grants },
      )
      expect(after2_5h.ok, JSON.stringify(after2_5h)).toBe(true)
      expect(amadeus.getMountedTopology('topo.sb2.resident')?.status).toBe('active')
      expect(amadeus.getMountedTopology('topo.sb2.resident')?.pipeline.expiresAt).toBeLessThanOrEqual(grantExpiresAt)

      /* 4. Advance clock past external grantExpiresAt (+4h) -> MUST refuse renewal & honestly report grant-expired! */
      const tPlus4h = t0 + 4 * 3_600_000
      const expiredRes = await amadeus.executeMountedTopology(
        'topo.sb2.resident',
        { input: { text: 'after-grant-exp' } },
        { nowMs: tPlus4h, grants },
      )
      expect(expiredRes.ok).toBe(false)
      expect(String(expiredRes.error || '')).toMatch(/grant-expired/i)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('SB-3 (Compile-Time & Runtime GW Bidirectional Control Reachability Guard): missing GW uplink/downlink/control or unauthorized outbound audience fails compile with structured codes; missing runtime control returns unsupported (never fake control-applied)', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root) as any
      const nowMs = Date.now()
      const farExp = nowMs + 86_400_000

      /* Component WITH full GW control capabilities */
      const goodComp: ComponentDecl = {
        category: 'processing',
        componentId: 'test.sb3.good',
        version: '1.0.0',
        capabilityId: 'cap.sb3.good',
        execution: 'native',
        maxInstances: 4,
        classifications: ['local-text'],
        inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
        outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
        activations: ['finite', 'event-driven'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
        expiresAt: farExp,
      }
      /* Component WITHOUT cancel/quiescent control support */
      const uncontrollableComp: ComponentDecl = {
        ...goodComp,
        componentId: 'test.sb3.uncontrollable',
        capabilityId: 'cap.sb3.uncontrollable',
        control: { context: true, receipt: true, cancel: false, quiescent: false },
      }
      /* External output-channel component with ungranted audience */
      const externalOutComp: ComponentDecl = {
        category: 'output-channel',
        componentId: 'test.sb3.extout',
        version: '1.0.0',
        capabilityId: 'cap.sb3.extout',
        maxInstances: 2,
        audienceScope: 'external-public-forum',
        trustTier: 'external-public',
        classifications: ['local-text'],
        inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
        outputs: [],
        activations: ['finite', 'event-driven'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
        expiresAt: farExp,
      }

      amadeus.registerComponent(goodComp, async () => ({ output: { text: 'ok' } }))
      amadeus.registerComponent(uncontrollableComp, async () => ({ output: { text: 'ok' } }))
      amadeus.registerComponent(externalOutComp, async () => ({}))

      /* 1. Continuous topology with explicit empty workspaceRelations -> MUST fail with missing-gw-state-ingress & missing-gw-control-reachability */
      const noGwRes = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb3.no-gw',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'worker1', capabilityId: 'cap.sb3.good' }],
        workspaceRelations: [],
      })
      expect(noGwRes.ok).toBe(false)
      const codesNoGw = (noGwRes.rejectReasons || []).map((r: any) => r.code)
      expect(codesNoGw).toContain('missing-gw-state-ingress')
      expect(codesNoGw).toContain('missing-gw-control-reachability')

      /* 2. Continuous topology with uncontrollable node (cancel:false, quiescent:false) -> MUST fail with missing-gw-control-reachability naming node */
      const noCtrlRes = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb3.no-ctrl',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'badNode', capabilityId: 'cap.sb3.uncontrollable' }],
        workspaceRelations: [{ nodeId: 'badNode', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] }],
      })
      expect(noCtrlRes.ok).toBe(false)
      const noCtrlReasons = noCtrlRes.rejectReasons || []
      expect(noCtrlReasons.some((r: any) => r.code === 'missing-gw-control-reachability' && /badNode|\/nodes\/0/.test(`${r.path} ${r.message}`))).toBe(true)

      /* 3. Direct compile() with external output-channel whose audienceScope is NOT in grants.outputScopes -> unauthorized-outbound-audience */
      const extPipeline: PipelineIR = {
        kind: 'pipeline',
        id: 'pipe.sb3.unauth-ext',
        version: '1.0.0',
        revision: 1,
        createdBy: 'model',
        runMode: 'continuous',
        expiresAt: farExp,
        nodes: [
          {
            kind: 'atomic',
            nodeId: 'extOut',
            capabilityId: 'cap.sb3.extout',
            capabilityVersion: '1.0.0',
            activation: 'event-driven',
            sourceBinding: null,
            retry: null,
            revision: 1,
            inputs: externalOutComp.inputs,
            outputs: [],
            budget: externalOutComp.budget,
          },
        ],
        edges: [],
        portsIn: [{ ...externalOutComp.inputs[0]!, name: 'in_0' }],
        portsOut: [],
        exports: [{ direction: 'in', port: 'in_0', nodeId: 'extOut', nodePort: 'input' }],
        workspaceRelations: [
          {
            relationId: 'wr-1',
            relation: 'workspace',
            node: { nodePath: 'extOut' },
            readScope: { subjectId: 'local-user', taskScope: 'pipe.sb3.unauth-ext', fields: ['focus'], maxBytes: 1024 },
            writeCandidate: { kinds: ['state'], fields: ['summary'], maxBytes: 1024 },
            expiresAt: farExp,
          },
        ],
        sessionRelations: [],
        budget: { maxSteps: 8, maxWallMs: 10_000, maxTokens: 2048 },
      }
      const compileUnauth = compile(extPipeline, {
        nowMs,
        expectedGrantRevision: 1,
        grants: {
          principalId: 'local-user',
          revision: 1,
          expiresAt: farExp,
          capabilityRefs: [{ id: 'cap.sb3.extout', version: '1.0.0' }],
          sourceIds: [],
          pipelineIds: ['pipe.sb3.unauth-ext'],
          networkIds: [],
          outputScopes: ['local-workspace'], // does NOT authorize 'external-public-forum'!
        },
        baseline: { kind: 'pipeline', id: 'pipe.sb3.unauth-ext', version: null, revision: 0 },
        catalog: { components: [externalOutComp], pipelines: [], sources: [] },
        classificationIds: ['local-text'],
        limits: ORCHESTRATION_DEFAULT_LIMITS,
        budgetCaps: {
          run: { maxSteps: 64, maxWallMs: 60_000, maxTokens: 16_384 },
          lineage: { maxSteps: 64, maxWallMs: 60_000, maxTokens: 16_384, maxDepth: 4, maxRuns: 8, maxExternalJobs: 4 },
          network: { maxSteps: 64, maxWallMs: 60_000, maxTokens: 16_384, maxActiveRuns: 4, maxActiveLineages: 4, maxExternalJobs: 4 },
        },
      })
      expect(compileUnauth.ok).toBe(false)
      if (!compileUnauth.ok) {
        expect(compileUnauth.reasons.some((r) => r.code === 'unauthorized-outbound-audience')).toBe(true)
      }

      /* 4. Runtime control dispatch on node WITHOUT control handler MUST return unsupported (NEVER fake control-applied!) */
      const validSub = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb3.valid',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'worker1', capabilityId: 'cap.sb3.good' }],
        workspaceRelations: [{ nodeId: 'worker1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] }],
      })
      expect(validSub.ok).toBe(true)
      expect(typeof amadeus.dispatchTopologyNodeControl).toBe('function')
      const ctrlRes = await amadeus.dispatchTopologyNodeControl('topo.sb3.valid', 'worker1', {
        op: 'pause',
        requestMessageId: 'ctrl-sb3-pause-1',
      })
      expect(ctrlRes.ok).toBe(false)
      expect(ctrlRes.code).toBe('unsupported')
      expect(ctrlRes.receipts.some((r: any) => r.state === 'unsupported')).toBe(true)
      expect(ctrlRes.receipts.some((r: any) => r.state === 'control-applied')).toBe(false)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('SB-4 (Partial CAS Hot-Amend, Atomic Rollback & Emergency Stop Quiescent): amend drains ONLY modified branch while untouched branch keeps running uninterrupted; bad amend keeps old rev; emergency stop drains real quiescent and cleans listeners', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root) as any
      const farExp = Date.now() + 86_400_000
      let branchAHits = 0
      let releaseSlowNode!: () => void
      const slowGate = new Promise<void>((r) => {
        releaseSlowNode = r
      })
      let slowNodeStarted!: () => void
      const slowStartedPromise = new Promise<void>((r) => {
        slowNodeStarted = r
      })

      for (const cap of ['cap.sb4.branchA', 'cap.sb4.branchB', 'cap.sb4.slow']) {
        amadeus.registerComponent(
          {
            category: 'processing',
            componentId: `test.${cap}`,
            version: '1.0.0',
            capabilityId: cap,
            execution: 'native',
            maxInstances: 4,
            classifications: ['local-text'],
            inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
            outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
            activations: ['finite', 'event-driven'],
            control: { context: true, receipt: true, cancel: true, quiescent: true },
            budget: { maxSteps: 4, maxWallMs: 10_000, maxTokens: 1024 },
            expiresAt: farExp,
          },
          async (inputs: any, exec: any) => {
            if (cap === 'cap.sb4.branchA') {
              branchAHits += 1
              return { output: { text: `A-${branchAHits}` } }
            }
            if (cap === 'cap.sb4.slow') {
              slowNodeStarted()
              await Promise.race([
                slowGate,
                new Promise<void>((resolve) => {
                  exec.signal.addEventListener('abort', () => resolve(), { once: true })
                }),
              ])
              return { output: { text: 'slow-done' } }
            }
            return { output: { text: `B-${String(exec.nodeConfig?.tag || 'v1')}` } }
          },
        )
      }

      const mounted = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb4.dual',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.sb4.branchA', config: { mode: 'steady' } },
          { nodeId: 'branchB', capabilityId: 'cap.sb4.branchB', config: { tag: 'v1' } },
        ],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(mounted.ok).toBe(true)
      const rev1 = mounted.topology.revision

      /* 1. Partial CAS hot-amend modifying ONLY branchB -> branchA MUST be untouched! */
      const amended = await amadeus.amendDynamicTopology({
        topologyId: 'topo.sb4.dual',
        expectedRevision: rev1,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.sb4.branchA', config: { mode: 'steady' } },
          { nodeId: 'branchB', capabilityId: 'cap.sb4.branchB', config: { tag: 'v2' } },
        ],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(amended.ok).toBe(true)
      expect(amended.drainedNodeIds).toEqual(['branchB'])
      expect(amended.untouchedNodeIds).toEqual(['branchA'])

      /* Untouched branchA continues running seamlessly after hot-amend */
      const execAfter = await amadeus.executeMountedTopology('topo.sb4.dual', { input: { text: 'live' } })
      expect(execAfter.ok).toBe(true)
      expect(branchAHits).toBeGreaterThanOrEqual(1)
      expect(execAfter.outputs?.branchB?.output?.text).toBe('B-v2')

      /* 2. Invalid hot-amend (nonexistent capability) MUST fail atomically & preserve rev2! */
      const rev2 = amended.topology.revision
      const badAmend = await amadeus.amendDynamicTopology({
        topologyId: 'topo.sb4.dual',
        expectedRevision: rev2,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.sb4.branchA', config: { mode: 'steady' } },
          { nodeId: 'branchB', capabilityId: 'cap.does.not.exist' },
        ],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(badAmend.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo.sb4.dual')?.revision).toBe(rev2)
      expect(amadeus.getMountedTopology('topo.sb4.dual')?.status).toBe('active')

      /* 3. Emergency stop while a node is truly in-flight -> drains & emits real quiescent once settled, cleans watchers */
      const slowMounted = await amadeus.submitDynamicTopology({
        topologyId: 'topo.sb4.slow',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'slowNode', capabilityId: 'cap.sb4.slow' }],
        workspaceRelations: [
          { nodeId: 'slowNode', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(slowMounted.ok).toBe(true)
      const inFlightExec = amadeus.executeMountedTopology('topo.sb4.slow', { input: { text: 'hold' } })
      await slowStartedPromise

      const stopOut = amadeus.stopDynamicTopology({ topologyId: 'topo.sb4.slow', actor: 'human', reason: 'r5-emergency-stop' })
      expect(stopOut.ok).toBe(true)
      releaseSlowNode()
      const settled = await stopOut.drainPromise
      await inFlightExec.catch(() => {})
      expect(settled.settled).toBe(true)
      expect(settled.remainingInFlight).toBe(0)
      const allStates = [...stopOut.receipts, ...settled.receipts].map((r: any) => r.state)
      expect(allStates).toContain('quiescent')
      expect(amadeus.getMountedTopology('topo.sb4.slow')).toBeUndefined()
      expect(amadeus.getContinuousTopologyStatus('topo.sb4.slow')).toBeNull()
    } finally {
      await root.fiber.dispose()
    }
  })

  it('SB-5 (Three Traffic Tracks Concurrent Coexistence): session-less MediaEdge high-rate vision (with frame drops) + dedicated Session long task + foreground human dialog coexist with zero stall, zero control receipt loss, and isolated GW buckets', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sb5-'))
    const root = new Context()
    let bridge: any = null
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      const harness = makeStageBHarness()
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

      /* Track 1: Session-less real-time vision MediaEdge pushing 60 frames with bounded queue (allows dropping stale frames) */
      const edge = createMediaEdge({
        edgeId: 'edge-vision-rt',
        fromComponentId: 'node.visual.streams',
        toComponentId: 'amadeus.talker.hot-vision',
        classification: 'local-text',
        principalId: 'local-user',
        initialGeneration: 1,
        maxQueue: 8,
        overflowPolicy: 'drop-oldest-realtime',
      })

      /* Track 2: Dedicated Session long task registered in durable work + external channel bucket fact */
      amadeus.getDurableExecutionStore().upsertWork({
        workId: 'w-sb5-long',
        title: 'Long Session Build',
        sessionId: 'sess-sb5-worker',
        stage: 'working',
        assignmentStatus: 'running',
      })
      amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-sb5-ext-1',
          correlationId: 'corr-sb5-ext',
          causationId: null,
          tier: 'pipeline-pipeline',
          nodeId: 'channel:sb5-important',
          generation: amadeus.currentGeneration(),
          observedAt: Date.now(),
          deltaMs: 0,
          durationMs: 0,
          expiresAt: Date.now() + 600_000,
          stage: 'inbound',
          summary: '高价值渠道信号：务必不能被高频视觉帧冲掉',
          provenance: 'fact',
          evidenceIds: ['sb5-ext-1'],
        }),
      )

      /* Push 60 real-time frames on MediaEdge + 45 vision packets into GW concurrently with Track 3 foreground dialog */
      const tStart = Date.now()
      const fgPromise = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '前台实时对话不能被视觉流和后台会话卡住' }),
      }).then((r) => r.text())

      for (let i = 0; i < 60; i += 1) {
        edge.push({
          frameId: `f-${i}`,
          generation: 1,
          timestampMs: tStart + i * 16,
          observedAt: tStart + i * 16,
          byteLength: 128,
          payload: { frame: i },
        })
        if (i < 45) {
          amadeus.submitTemporalPacket(
            createTemporalFoldedPacket({
              messageId: `pkt-sb5-vis-${i}`,
              correlationId: 'corr-sb5-vis',
              causationId: null,
              tier: 'component-gw',
              nodeId: 'node.visual.streams',
              generation: amadeus.currentGeneration(),
              observedAt: tStart + i * 16,
              deltaMs: 16,
              durationMs: 0,
              expiresAt: tStart + 600_000,
              stage: 'frame',
              summary: `实时帧 #${i}`,
              provenance: 'fact',
              evidenceIds: [`v-${i}`],
            }),
          )
        }
      }

      const fgRaw = await fgPromise
      const fgElapsedMs = Date.now() - tStart
      expect(fgRaw).toContain('event: done')
      expect(fgElapsedMs).toBeLessThan(3000)

      /* Control receipt integrity: explicit control cancelAndDrain on MediaEdge returns exact quiescent receipt */
      expect(edge.metrics().pushedCount).toBe(60)
      expect(edge.metrics().droppedOverflowCount).toBeGreaterThan(0)
      expect(edge.metrics().lastDeltaMs).toBeGreaterThan(0)
      const drainRes = edge.cancelAndDrain(2, 'ctrl-sb5-drain', Date.now())
      expect(drainRes.ok).toBe(true)
      if (drainRes.ok) {
        expect(drainRes.value.receipts.some((r) => r.state === 'quiescent')).toBe(true)
      }
      /* Non-vision bucket survives 45 vision frames & WorkspaceFrame strictly <= 16KB */
      const buckets = amadeus.listTemporalBucketSummary()
      expect(buckets['channel:sb5-important']?.count).toBe(1)
      expect(buckets['vision']?.count).toBe(32)
      const frameBytes = Buffer.byteLength(JSON.stringify(amadeus.workspace.snapshot()), 'utf8')
      expect(frameBytes).toBeLessThanOrEqual(16_384)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SB-6 (Bounded System 2 Premise Re-Validation & Active Drill-Down): unrelated frameRevision+20 still admits valid System 2 candidate; intentRevision mutation or revoked evidence mechanically rejects; Active Drill-Down re-folds <=16KB and honestly reports expired handles', async () => {
    const now0 = Date.now()
    const ws = createGlobalWorkspace({ principalId: 'local-user', personaId: 'amadeus', initialGeneration: 1, nowMs: now0 }) as any
    try {
      ws.registerParticipant({
        participantId: 'sys2',
        allowedClassifications: ['local-text'],
        ops: ['context', 'receipt'],
        maxBytes: 4096,
      })

      /* 1. Register active intent + evidence handle */
      const intentRes = ws.submitIntent(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'msg-int-1',
          correlationId: 'corr-sb6',
          causationId: null,
          participantId: 'sys2',
          principalId: 'local-user',
          sessionId: null,
          personaId: 'amadeus',
          generation: 1,
          taskId: null,
          taskRevision: null,
          frameRevision: 0,
          occurredAt: now0,
          recordedAt: now0,
          expiresAt: now0 + 600_000,
          kind: 'context',
          classification: 'local-text',
          provenance: { kind: 'user', originId: 'user', evidenceIds: ['u1'], summary: '分析日志' },
          payload: { intentId: 'int-1', goal: '分析构建日志找根因', constraints: {} },
        },
        now0,
      )
      expect(intentRes.ok).toBe(true)
      const snapRevAtSys2Start = ws.snapshot().frameRevision

      ws.registerArtifactHandle(
        {
          handleId: 'art-sb6-log',
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'worker:build',
          capturedAt: now0,
          expiresAt: now0 + 600_000,
          trustDomain: 'local-foreground',
          summary: '构建日志摘要',
          availableRepresentations: ['derived', 'raw'],
          bytes: 512,
        },
        async () => ({
          ok: true,
          handleId: 'art-sb6-log',
          modality: 'text',
          mimeType: 'text/plain',
          representation: 'raw',
          text: 'ROOT_CAUSE_LINE_42: missing env variable in stage B test fixture',
          bytes: 64,
          capturedAt: now0,
        }),
        now0,
      )

      /* Push 20 unrelated vision frames -> advances frameRevision by +20 while intent & evidence remain unchanged! */
      for (let i = 0; i < 20; i += 1) {
        ws.submitTemporalPacket(
          createTemporalFoldedPacket({
            messageId: `pkt-sb6-vis-${i}`,
            correlationId: 'corr-sb6-vis',
            causationId: null,
            tier: 'component-gw',
            nodeId: 'node.visual.streams',
            generation: 1,
            observedAt: now0 + (i + 1) * 100,
            deltaMs: 100,
            durationMs: 0,
            expiresAt: now0 + 600_000,
            stage: 'heartbeat',
            summary: `无关视觉帧 #${i}`,
            provenance: 'fact',
            evidenceIds: [`v-${i}`],
          }),
          { nowMs: now0 + (i + 1) * 100 },
        )
      }
      expect(ws.snapshot().frameRevision).toBeGreaterThanOrEqual(snapRevAtSys2Start + 20)

      /* System 2 candidate built on snapRevAtSys2Start with intact premises -> MUST be admitted! */
      const admitValidSys2 = ws.submitCandidate(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'msg-sys2-ok',
          correlationId: 'corr-sb6',
          causationId: 'msg-int-1',
          participantId: 'sys2',
          principalId: 'local-user',
          sessionId: null,
          personaId: 'amadeus',
          generation: 1,
          taskId: null,
          taskRevision: null,
          frameRevision: snapRevAtSys2Start,
          occurredAt: now0 + 2500,
          recordedAt: now0 + 2500,
          expiresAt: now0 + 600_000,
          kind: 'candidate',
          classification: 'local-text',
          provenance: { kind: 'inference', originId: 'system2', evidenceIds: ['art-sb6-log'], summary: '根因推断' },
          payload: {
            candidateId: 'cand-sys2-ok',
            priority: 82,
            intentId: 'int-1',
            payloadSummary: 'System 2 核验日志前提未变，建议修复第 42 行环境变量。',
            basedOnFrameRevision: snapRevAtSys2Start,
            basedOnIntentRevision: 1,
            basedOnEvidenceIds: ['art-sb6-log'],
          },
        },
        now0 + 2500,
      )
      expect(admitValidSys2.ok, JSON.stringify(admitValidSys2)).toBe(true)

      /* 2. Revoke evidence handle -> System 2 candidate depending on revoked evidence MUST be mechanically rejected! */
      ws.revokeArtifactHandle('art-sb6-log', now0 + 2600)
      const rejectRevokedEv = ws.submitCandidate(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'msg-sys2-revoked-ev',
          correlationId: 'corr-sb6',
          causationId: 'msg-int-1',
          participantId: 'sys2',
          principalId: 'local-user',
          sessionId: null,
          personaId: 'amadeus',
          generation: 1,
          taskId: null,
          taskRevision: null,
          frameRevision: snapRevAtSys2Start,
          occurredAt: now0 + 2700,
          recordedAt: now0 + 2700,
          expiresAt: now0 + 600_000,
          kind: 'candidate',
          classification: 'local-text',
          provenance: { kind: 'inference', originId: 'system2', evidenceIds: ['art-sb6-log'], summary: '依赖已撤回证据' },
          payload: {
            candidateId: 'cand-sys2-revoked',
            priority: 85,
            intentId: 'int-1',
            payloadSummary: '基于已撤回证据的旧结论',
            basedOnFrameRevision: snapRevAtSys2Start,
            basedOnIntentRevision: 1,
            basedOnEvidenceIds: ['art-sb6-log'],
          },
        },
        now0 + 2700,
      )
      expect(rejectRevokedEv.ok).toBe(false)
      expect(rejectRevokedEv.code).toMatch(/evidence-revoked|stale-frame-revision/)

      /* 3. Mutate intent -> System 2 candidate with old intentRevision MUST be mechanically rejected! */
      ws.submitIntent(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'msg-int-2',
          correlationId: 'corr-sb6',
          causationId: null,
          participantId: 'sys2',
          principalId: 'local-user',
          sessionId: null,
          personaId: 'amadeus',
          generation: 1,
          taskId: null,
          taskRevision: null,
          frameRevision: ws.snapshot().frameRevision,
          occurredAt: now0 + 2800,
          recordedAt: now0 + 2800,
          expiresAt: now0 + 600_000,
          kind: 'context',
          classification: 'local-text',
          provenance: { kind: 'user', originId: 'user', evidenceIds: ['u2'], summary: '改目标' },
          payload: { intentId: 'int-1', goal: '用户改了方向：改为部署文档', constraints: {} },
        },
        now0 + 2800,
      )
      const rejectMutatedIntent = ws.submitCandidate(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: 'msg-sys2-stale-int',
          correlationId: 'corr-sb6',
          causationId: 'msg-int-1',
          participantId: 'sys2',
          principalId: 'local-user',
          sessionId: null,
          personaId: 'amadeus',
          generation: 1,
          taskId: null,
          taskRevision: null,
          frameRevision: snapRevAtSys2Start,
          occurredAt: now0 + 2900,
          recordedAt: now0 + 2900,
          expiresAt: now0 + 600_000,
          kind: 'candidate',
          classification: 'local-text',
          provenance: { kind: 'inference', originId: 'system2', evidenceIds: [], summary: '旧意图推断' },
          payload: {
            candidateId: 'cand-sys2-stale-int',
            priority: 90,
            intentId: 'int-1',
            payloadSummary: '旧意图分析结论',
            basedOnFrameRevision: snapRevAtSys2Start,
            basedOnIntentRevision: 1,
          },
        },
        now0 + 2900,
      )
      expect(rejectMutatedIntent.ok).toBe(false)
      expect(rejectMutatedIntent.code).toBe('stale-frame-revision')

      /* 4. Budgeted Active Drill-Down: expands valid handle, honestly reports revoked/missing handle, and re-folds <= 16KB */
      ws.registerArtifactHandle(
        {
          handleId: 'art-sb6-live',
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'worker:doc',
          capturedAt: now0 + 3000,
          expiresAt: now0 + 600_000,
          trustDomain: 'local-foreground',
          summary: '文档部署细节句柄',
          availableRepresentations: ['derived', 'raw'],
          bytes: 256,
        },
        async () => ({
          ok: true,
          handleId: 'art-sb6-live',
          modality: 'text',
          mimeType: 'text/plain',
          representation: 'raw',
          text: 'DEPLOY_DETAIL_TOKEN_7788: 发布前需校验 SHA256 清单。',
          bytes: 72,
          capturedAt: now0 + 3000,
        }),
        now0 + 3000,
      )
      expect(typeof ws.activeDrillDown).toBe('function')
      const drill = await ws.activeDrillDown({
        handleIds: ['art-sb6-live', 'art-sb6-log'], // art-sb6-log was revoked!
        callerTrustDomain: 'local-foreground',
        maxBytes: 2048,
        nowMs: now0 + 3100,
      })
      expect(drill.ok).toBe(true)
      expect(drill.expanded.some((d: any) => d.handleId === 'art-sb6-live' && d.text.includes('DEPLOY_DETAIL_TOKEN_7788'))).toBe(true)
      expect(drill.missingHandles.some((m: any) => m.handleId === 'art-sb6-log')).toBe(true)
      expect(drill.refolded).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(ws.snapshot()), 'utf8')).toBeLessThanOrEqual(16_384)
      expect(JSON.stringify(ws.snapshot())).not.toContain('DEPLOY_DETAIL_TOKEN_7788')
    } finally {
      ws.dispose()
    }
  })

  it('SB-7 (Anti-Perpetual-Motion Self-Driven Discovery & Host Restart Reconciliation): self-thought cannot mint new root lineageIds to reset budget; host restart honestly reconciles DurableGoal & continuous cursor without replaying committed side-effects', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-sb7-'))
    const durablePath = join(tmpDir, 'durable-sb7.json')
    const root1 = new Context()
    const root2 = new Context()
    try {
      const amadeus1 = createAmadeusCoreInstance(root1, { durableExecutionPath: durablePath }) as any
      const farExp = Date.now() + 86_400_000

      /* 1. Anti-perpetual-motion wall: repeated self-driven thoughts trying to mint fresh root lineageIds MUST clamp & hit lineage-budget-exhausted! */
      const rootDecision = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker:step1',
        summary: '步骤 1 已产出报告 A',
        lineageId: 'lin-root-1',
        maxRunsPerLineage: 2,
        maxLineageDepth: 2,
      })
      expect(rootDecision.ok).toBe(true)

      const selfThought1 = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'self-thought',
        originatedFromSelfDriven: true,
        parentDecisionId: rootDecision.decisionId,
        sourceId: rootDecision.decisionId,
        summary: '内部自我思考衍生动作 1',
        lineageId: 'lin-forged-new-root-A', // Attempting to reset budget with a new root!
        maxRunsPerLineage: 2,
        maxLineageDepth: 2,
      })
      expect(selfThought1.ok).toBe(true)

      const selfThought2 = await amadeus1.evaluateSelfDrivenGoal({
        triggerKind: 'self-thought',
        originatedFromSelfDriven: true,
        parentDecisionId: selfThought1.decisionId,
        sourceId: selfThought1.decisionId,
        summary: '内部自我思考衍生动作 2（应被预算墙拦停！）',
        lineageId: 'lin-forged-new-root-B', // Attempting AGAIN to reset budget!
        maxRunsPerLineage: 2,
        maxLineageDepth: 2,
      })
      expect(selfThought2.ok).toBe(false)
      expect(selfThought2.code).toBe('lineage-budget-exhausted')

      /* 2. Persist a multi-stage DurableGoal (stage 1 committed side-effect, stage 2 running) + continuous topology cursor */
      const store1 = amadeus1.getDurableExecutionStore()
      expect(typeof store1.upsertDurableGoal).toBe('function')
      store1.upsertDurableGoal({
        goalId: 'goal-sb7-release',
        title: '发布校验目标',
        objective: '先执行构建校验（已提交副作用），再做灰度检查',
        status: 'active',
        stages: [
          { stageId: 's1', title: '构建并签名', status: 'pending', idempotencyKey: 'idem-sb7-s1' },
          { stageId: 's2', title: '灰度验证', status: 'running', idempotencyKey: 'idem-sb7-s2', sessionId: 'sess-sb7-s2' },
        ],
      })
      const s1First = store1.recordGoalStageOutcome({
        goalId: 'goal-sb7-release',
        stageId: 's1',
        status: 'completed',
        idempotencyKey: 'idem-sb7-s1',
        sideEffectCommitted: true,
        resultSummary: 'SHA256 签名已完成',
      })
      expect(s1First.ok).toBe(true)
      expect(s1First.alreadyCommitted).toBe(false)

      const registerSrcComp = (inst: any) => {
        inst.registerSource({
          sourceId: 'src.sb7.feed',
          version: '1.0.0',
          eventType: 'amadeus.envelope',
          schema: makeTestEnvSchema(),
          classification: 'local-text',
          maxPayloadBytes: 4096,
          expiresAt: farExp,
          delivery: { kind: 'event' },
        })
        inst.registerComponent(
          {
            category: 'input-channel',
            componentId: 'test.sb7.src',
            version: '1.0.0',
            capabilityId: 'cap.sb7.src',
            maxInstances: 2,
            sourceId: 'src.sb7.feed',
            classifications: ['local-text'],
            inputs: [],
            outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: makeTestEnvSchema(), classification: 'local-text', maxPayloadBytes: 4096 }],
            activations: ['event-driven'],
            control: { context: true, receipt: true, cancel: true, quiescent: true },
            budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
            expiresAt: farExp,
          },
          async (inputs: any) => ({ output: { text: String(inputs?.text || 'tick') } }),
        )
      }
      registerSrcComp(amadeus1)

      const subCont = await amadeus1.submitDynamicTopology({
        topologyId: 'topo.sb7.cursor',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'feedIn', capabilityId: 'cap.sb7.src' }],
        workspaceRelations: [{ nodeId: 'feedIn', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] }],
      })
      expect(subCont.ok).toBe(true)
      await amadeus1.emitContinuousSourceEvent('src.sb7.feed', { text: 'evt-42', cursor: 'cur-42' }, { causationId: 'cur-42', cursor: 'cur-42' })

      /* Simulate Host Restart -> boot fresh core instance #2 from exact same durablePath! */
      amadeus1.disposeAll()
      const amadeus2 = createAmadeusCoreInstance(root2, { durableExecutionPath: durablePath }) as any
      registerSrcComp(amadeus2)
      const replayedCursors: string[] = []
      const bootRes = await amadeus2.reconcileContinuousTopologiesOnBoot({
        fetchSinceCursor: async (_srcId: string, sinceCursor: string | null) => {
          replayedCursors.push(String(sinceCursor))
          return {
            ok: true,
            items: [
              { text: 'dup-42', cursor: 'cur-42' }, // MUST NOT replay!
              { text: 'new-43', cursor: 'cur-43' }, // MUST process!
            ],
          }
        },
      })
      expect(bootRes.reconciledIds).toContain('topo.sb7.cursor')
      expect(replayedCursors).toContain('cur-42')
      expect(amadeus2.getContinuousTopologyStatus('topo.sb7.cursor')?.lastCursor).toBe('cur-43')

      /* Reconcile DurableGoal on boot: stage 2 gets honest recoveryNote; stage 1 idempotencyKey blocks duplicate side-effect replay! */
      const goalBoot = await amadeus2.reconcileDurableGoalsOnBoot({
        probeSession: async () => ({ ok: true, running: false }),
      })
      expect(goalBoot.reconciledGoalIds).toContain('goal-sb7-release')
      const restoredGoal = amadeus2.getDurableExecutionStore().getDurableGoal('goal-sb7-release')
      expect(restoredGoal.recoveryNote).toContain('严禁盲目重放')
      const s1Replay = amadeus2.getDurableExecutionStore().recordGoalStageOutcome({
        goalId: 'goal-sb7-release',
        stageId: 's1',
        status: 'completed',
        idempotencyKey: 'idem-sb7-s1',
        sideEffectCommitted: true,
      })
      expect(s1Replay.alreadyCommitted).toBe(true)
    } finally {
      await root1.fiber.dispose()
      await root2.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('SB-8 (Single ProviderTrafficShaper Unified Anti-429): concurrent 429 on prov-a triggers backoff & smooth failover to authorized prov-b (never unauthorized prov-evil) with zero retry storm', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      let provACalls = 0
      let provBCalls = 0
      let evilCalls = 0
      const harness = makeStageBHarness({
        providers: [
          { id: 'prov-a', name: 'Provider A', models: [{ id: 'm-a', name: 'M-A', inputModalities: ['text'] }] },
          { id: 'prov-b', name: 'Provider B', models: [{ id: 'm-b', name: 'M-B', inputModalities: ['text'] }] },
          { id: 'prov-evil', name: 'Unauthorized', models: [{ id: 'm-evil', name: 'M-Evil', inputModalities: ['text'] }] },
        ],
        onLlmStream: async function* (genOpts) {
          if (genOpts.provider === 'prov-a') {
            provACalls += 1
            yield {
              type: 'finish',
              reason: { kind: 'error', failure: { code: '429', message: 'HTTP 429 rate limit exceeded', retryAfterMs: 3000 } },
            }
            return
          }
          if (genOpts.provider === 'prov-evil') {
            evilCalls += 1
          }
          if (genOpts.provider === 'prov-b') {
            provBCalls += 1
            yield { type: 'text-delta', text: `failover-ok-${provBCalls}` }
            yield { type: 'finish', reason: { kind: 'stop' } }
          }
        },
      })
      untyped.provide('llm')
      untyped.set('llm', harness.llmService)

      const amadeus = createAmadeusCoreInstance(root) as any
      /* Authorize ONLY prov-a and prov-b (R-5: prov-evil is strictly NOT authorized!) */
      amadeus.setAuthorizedModelPool([
        { provider: 'prov-a', model: 'm-a' },
        { provider: 'prov-b', model: 'm-b' },
      ])

      expect(typeof amadeus.streamDshModelWithFailover).toBe('function')
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          amadeus.streamDshModelWithFailover({
            provider: 'prov-a',
            model: 'm-a',
            userText: `并发请求 #${i}`,
            caller: 'sb8-concurrent',
            priority: 'background',
          }),
        ),
      )

      for (const r of results) {
        expect(r.ok, JSON.stringify(r)).toBe(true)
        expect(r.value.text).toMatch(/^failover-ok-/)
      }
      /* prov-a hit 429 backoff (capped concurrency <= 2, ZERO 6x retry storm!), failover shifted cleanly to prov-b, NEVER prov-evil! */
      expect(amadeus.isProviderRateLimited('prov-a')).toBe(true)
      expect(provACalls).toBeLessThanOrEqual(2)
      expect(provBCalls).toBe(6)
      expect(evilCalls).toBe(0)
      const snap = amadeus.getLlmTrafficSnapshot()
      expect(snap.rateLimited429).toBeGreaterThanOrEqual(1)
      expect(snap.ok).toBe(6)
    } finally {
      await root.fiber.dispose()
    }
  })
})
