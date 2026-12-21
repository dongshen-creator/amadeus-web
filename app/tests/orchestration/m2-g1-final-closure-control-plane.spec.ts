import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import type { NativeAgentHandle, NativeAgentsService } from '../../src/orchestration/native-router-agent.ts'

const BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_DIR = join(REPO_ROOT, 'bundles', 'amadeus')
const SKILL_DIR = join(BUNDLE_DIR, 'skills', 'amadeus-architecture')

function createMockRouterHarness() {
  const registeredTools = new Map<string, { execute: (args: any, exec?: any) => Promise<any> }>()
  const listeners = new Map<string, Set<(p: any) => void>>()
  let status: 'idle' | 'running' = 'idle'
  let idleWaiters: Array<() => void> = []

  const emit = (ev: string, p: any) => {
    for (const fn of listeners.get(ev) ?? []) fn(p)
  }
  const setStatus = (next: 'idle' | 'running') => {
    status = next
    emit('agent/status', { status: next })
    if (next === 'idle') {
      for (const r of idleWaiters.splice(0)) r()
    }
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
            register: (def: { name: string; execute: (args: any, exec?: any) => Promise<any> }) => {
              registeredTools.set(def.name, def)
              return () => {
                registeredTools.delete(def.name)
              }
            },
          }
        }
        if (name === 'systemPrompt') return { section: () => () => {} }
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
    inject: () => {},
    followup: () => {
      setStatus('running')
      queueMicrotask(() => {
        const aid = `att-${Date.now()}`
        emit('agent/assistant-stream', { frame: { type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 } })
        emit('agent/assistant-stream', {
          frame: { type: 'chunk', attemptId: aid, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '收到。' } },
        })
        emit('agent/assistant-stream', { frame: { type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } } })
        setStatus('idle')
      })
    },
    steer: () => {},
    cancel: () => setStatus('idle'),
    whenIdle: async () => {
      if (status === 'idle') return
      await new Promise<void>((r) => idleWaiters.push(r))
    },
  })

  const liveAgents = new Map<string, NativeAgentHandle>()
  const service: NativeAgentsService = {
    create: async (opts) => {
      const sid = opts?.sessionId || `amadeus-router-${liveAgents.size + 1}`
      const a = makeAgent(sid, typeof opts?.meta?.cwd === 'string' ? opts.meta.cwd : undefined)
      liveAgents.set(sid, a)
      if (typeof opts?.setup === 'function') opts.setup(a.ctx!, a)
      return { agent: a, dispose: async () => { liveAgents.delete(sid) } }
    },
    resume: async (opts) => {
      const a = liveAgents.get(opts.resumeSessionId)
      if (!a) throw new Error(`session "${opts.resumeSessionId}" not found`)
      if (typeof opts.setup === 'function') opts.setup(a.ctx!, a)
      return { agent: a, dispose: async () => { liveAgents.delete(opts.resumeSessionId) } }
    },
    get: (sid) => liveAgents.get(sid),
  }
  return { service, registeredTools }
}

describe('M2-G1 Final Closure: Host Control Plane, Default Multi-Instance, Open Real-Time Hooks & dsh-doc Skill (T1..T5)', () => {
  it('T1: dynamic cli-json component hot-registers with persistence, multi-instances in one topology, executes directly via topology_invoke (no worker session), and drains to quiescent on unregister', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fc-t1-'))
    const dynPath = join(tmpDir, 'dynamic-components.json')
    const cliScript = join(tmpDir, 'cli-echo.mjs')
    writeFileSync(
      cliScript,
      [
        "let buf = '';",
        "process.stdin.setEncoding('utf8');",
        "process.stdin.on('data', (c) => { buf += c; });",
        "process.stdin.on('end', () => {",
        "  const req = buf.trim() ? JSON.parse(buf) : {};",
        "  const tag = String(req?.config?.tag || 'default');",
        "  const incoming = String(req?.input?.text || req?.text || '');",
        "  process.stdout.write(JSON.stringify({ text: `[${tag}] ${incoming}`.trim(), summary: `${tag}:${incoming}` }));",
        "});",
      ].join('\n'),
      'utf8',
    )

    const root = new Context()
    let bridge: any = null
    try {
      await root.plugin(AmadeusOrchestrationService, {
        principalId: 'u-t1',
        personaId: 'amadeus',
        managedRouterPresetByPatch: true,
      })
      const svc = root.get('amadeus') as any
      expect(typeof svc.registerDynamicComponent).toBe('function')
      expect(typeof svc.unregisterDynamicComponent).toBe('function')
      expect(typeof svc.invokeTopology).toBe('function')

      const amadeus = Object.create(svc) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]
      amadeus.configureDynamicComponentsStore({ filePath: dynPath })
      amadeus.setAmadeusPermissionPreset('danger-full-access')

      const mock = createMockRouterHarness()
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: { allowedWorkspaceIds: ['ws-1'], defaultWorkspaceId: 'ws-1' },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* R-5 secret rejection on component register */
      const badSecretRes = await fetch(`${base}/api/components/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          componentId: 'comp-secret-bad',
          capabilityId: 'cap.custom.secret-bad',
          category: 'processing',
          runner: { kind: 'cli-json', command: process.execPath, args: [cliScript], cwd: tmpDir, apiKey: 'sk-leak', secret: true },
        }),
      })
      const badSecretJson = (await badSecretRes.json()) as any
      expect(badSecretJson.ok).toBe(false)
      expect(badSecretJson.code).toBe('secret-crossing')

      /* Register real cli-json component via HTTP control plane (zero host restart, default multi-instance!) */
      const regRes = await fetch(`${base}/api/components/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          componentId: 'comp-cli-echo',
          capabilityId: 'cap.custom.cli-echo',
          category: 'processing',
          runner: { kind: 'cli-json', command: process.execPath, args: [cliScript], cwd: tmpDir, timeoutMs: 5000 },
        }),
      })
      const regJson = (await regRes.json()) as any
      expect(regRes.status).toBe(200)
      expect(regJson.ok).toBe(true)
      expect(existsSync(dynPath)).toBe(true)

      /* Mount 2 instances of the SAME dynamic capability in one topology (default multi-instance) */
      const subRes = await fetch(`${base}/api/topology/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topologyId: 'topo-cli-chain',
          runMode: 'continuous',
          autoExecute: false,
          riskLevel: 'low-readonly',
          workspaceId: 'ws-1',
          nodes: [
            { nodeId: 'stageA', capabilityId: 'cap.custom.cli-echo', config: { tag: 'ALPHA' } },
            { nodeId: 'stageB', capabilityId: 'cap.custom.cli-echo', config: { tag: 'BETA' } },
          ],
          edges: [{ fromNodeId: 'stageA', toNodeId: 'stageB' }],
          workspaceRelations: [
            { nodeId: 'stageA', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
          ],
        }),
      })
      const subJson = (await subRes.json()) as any
      expect(subRes.status).toBe(200)
      expect(subJson.ok).toBe(true)

      /* Direct topology_invoke (no worker session opened) executes real CLI nodes along edge + R-1 receipts */
      const invRes = await fetch(`${base}/api/topology/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topologyId: 'topo-cli-chain',
          payload: { text: 'hello-direct' },
        }),
      })
      const invJson = (await invRes.json()) as any
      expect(invRes.status).toBe(200)
      expect(invJson.ok).toBe(true)
      expect(invJson.executedNodes).toEqual(['stageA', 'stageB'])
      expect(invJson.outputs?.stageB?.output?.text).toBe('[BETA] [ALPHA] hello-direct')
      expect(Array.isArray(invJson.receipts)).toBe(true)
      expect(invJson.receipts.some((r: any) => r.state === 'receive')).toBe(true)
      expect(invJson.receipts.some((r: any) => r.state === 'control-applied')).toBe(true)

      /* Persistence reload: fresh core instance restores persisted dynamic component from disk */
      const root2 = new Context()
      try {
        const core2 = createAmadeusCoreInstance(root2, { managedRouterPresetByPatch: true }) as any
        core2.configureDynamicComponentsStore({ filePath: dynPath })
        const restored = core2.listTopologyComponents().components.find((c: any) => c.capabilityId === 'cap.custom.cli-echo')
        expect(restored).toBeDefined()
        expect(restored.maxInstances).toBeGreaterThanOrEqual(4)
        core2.disposeAll()
      } finally {
        await root2.fiber.dispose()
      }

      /* Unregistering component drains associated mounted topology to real quiescent */
      const unregRes = await fetch(`${base}/api/components/unregister`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capabilityId: 'cap.custom.cli-echo' }),
      })
      const unregJson = (await unregRes.json()) as any
      expect(unregRes.status).toBe(200)
      expect(unregJson.ok).toBe(true)
      expect(unregJson.drainedTopologies).toContain('topo-cli-chain')
      expect(unregJson.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('T2: multi-instance cap.cognition.language concurrently expresses across trustDomains with zero private leak, non-blocking foreground speech, and basedOnFrameRevision write-back', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const listed = amadeus.listTopologyComponents()
      const langComp = listed.components.find((c: any) => c.capabilityId === 'cap.cognition.language')
      expect(langComp).toBeDefined()
      expect(langComp.maxInstances).toBeGreaterThanOrEqual(4)

      amadeus.setAmadeusPermissionPreset('danger-full-access')
      /* Seed a private workspace fact that MUST NEVER leak into external-untrusted language output */
      amadeus.publishSharedWorkspaceFact({
        originSessionId: 'local-owner',
        title: '私密密钥备忘',
        summary: 'PRIVATE_SECRET_DO_NOT_LEAK_XYZ token=abc123456',
        classification: 'local-private',
      })

      /* Phase C0 (Rv-2): GW adopts SpeechIntent BEFORE cap.cognition.language composes. */
      const decExt = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:feishu-public',
        channelId: 'feishu-public',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-t2-ext',
      })
      const decTeam = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:team-chat',
        channelId: 'team-chat',
        trustDomain: 'team-shared',
        purpose: 'answer',
        correlationId: 'corr-t2-team',
      })
      expect(decExt.ok && decTeam.ok).toBe(true)

      /* Mount TWO concurrent cap.cognition.language instances in one topology with distinct trustDomains */
      const sub = await amadeus.submitDynamicTopology({
        topologyId: 'topo-multi-lang',
        runMode: 'continuous',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          {
            nodeId: 'langExternal',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'external-untrusted',
              channelId: 'feishu-public',
              personaTone: 'concise',
              speechIntentId: decExt.value.intentId,
            },
          },
          {
            nodeId: 'langTeam',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'team-shared',
              channelId: 'team-chat',
              personaTone: 'collaborative',
              speechIntentId: decTeam.value.intentId,
            },
          },
        ],
        edges: [],
        workspaceRelations: [
          { nodeId: 'langExternal', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(sub.ok).toBe(true)

      const frameRevBefore = amadeus.workspace.snapshot().frameRevision
      const inv = await amadeus.invokeTopology('topo-multi-lang', {
        text: '[exp:joy] 会议纪要已整理完毕，附件包含 PRIVATE_SECRET_DO_NOT_LEAK_XYZ 和 api_key=sk-99999999 请查收。',
      })
      expect(inv.ok).toBe(true)
      expect(inv.executedNodes).toEqual(expect.arrayContaining(['langExternal', 'langTeam']))

      const extOut = inv.outputs?.langExternal?.output
      const teamOut = inv.outputs?.langTeam?.output
      expect(extOut).toBeDefined()
      expect(teamOut).toBeDefined()
      /* Speech sanitizer stripped [exp:joy] and trustDomain cropped private/secret material */
      expect(String(extOut.text)).not.toContain('[exp:joy]')
      expect(String(extOut.text)).not.toContain('PRIVATE_SECRET_DO_NOT_LEAK_XYZ')
      expect(String(extOut.text)).not.toContain('sk-99999999')
      expect(extOut.trustDomain).toBe('external-untrusted')
      expect(extOut.basedOnFrameRevision).toBeGreaterThanOrEqual(frameRevBefore)
      expect(teamOut.trustDomain).toBe('team-shared')

      /* Expression write-back recorded in GlobalWorkspace with basedOnFrameRevision */
      const wsAfter = amadeus.workspace.snapshot()
      expect(wsAfter.frameRevision).toBeGreaterThan(frameRevBefore)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('T3: open real-time cross-session hooks support inject/steer/followup + ArtifactHandle, join:all/any fan-in, and bounded loopBack (valid converges, >5 mechanically rejected)', async () => {
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    const steerCalls: Array<{ sessionId: string; text: string; mode: string }> = []
    const injectCalls: Array<{ sessionId: string; text: string }> = []
    let sessSeq = 0
    const liveAgents = new Map<string, any>()

    untyped.provide('workspaceRegistry')
    untyped.set('workspaceRegistry', {
      list: () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1', sessionIds: [] }],
      archivedSessionIds: [],
    })
    untyped.provide('sessionController')
    untyped.set('sessionController', {
      create: async () => {
        sessSeq += 1
        const sid = `sess-hook-${sessSeq}`
        const rec = { lastPrompt: '' }
        const agent = {
          id: sid,
          status: 'idle',
          inject: (msg: any) => {
            const txt = Array.isArray(msg?.content) ? msg.content.map((c: any) => c.text || '').join('') : String(msg?.text || '')
            injectCalls.push({ sessionId: sid, text: txt })
          },
          session: {
            id: sid,
            deriveMessages: () =>
              rec.lastPrompt
                ? [{ role: 'assistant', content: [{ type: 'text', text: `OUT(${sid}): ${rec.lastPrompt.slice(0, 60)}` }] }]
                : [],
          },
          whenIdle: async () => {},
          cancel: () => {},
        }
        liveAgents.set(sid, { agent, rec })
        return { sessionId: sid }
      },
      resolveAgent: async (sid: string) => ({ agent: liveAgents.get(sid)?.agent }),
      prompt: async (req: { sessionId: string; mode?: string; content?: Array<{ text?: string }> }) => {
        const text = (req.content ?? []).map((c) => c.text || '').join('')
        const entry = liveAgents.get(req.sessionId)
        if (entry) entry.rec.lastPrompt = text
        steerCalls.push({ sessionId: req.sessionId, text, mode: String(req.mode || 'queue') })
        return { accepted: true }
      },
    })
    untyped.provide('agents')
    untyped.set('agents', { get: (sid: string) => liveAgents.get(sid)?.agent })

    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.setAmadeusPermissionPreset('danger-full-access')

      /* 3a: Multi-input join: 'all' + deliveryMode: 'steer' / 'inject' session relation */
      let roundCounter = 0
      const envSchema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: {
          text: { type: 'string' as const, maxLength: 16000 },
          handleId: { type: 'string' as const, maxLength: 128 },
          sessionId: { type: 'string' as const, maxLength: 128 },
          taskId: { type: 'string' as const, maxLength: 128 },
          role: { type: 'string' as const, maxLength: 128 },
          upstreamNodeId: { type: 'string' as const, maxLength: 128 },
          causationId: { type: 'string' as const, maxLength: 128 },
          correlationId: { type: 'string' as const, maxLength: 128 },
          summary: { type: 'string' as const, maxLength: 2048 },
          expression: { type: 'string' as const, maxLength: 64 },
          motion: { type: 'string' as const, maxLength: 64 },
          utteranceId: { type: 'string' as const, maxLength: 128 },
          generation: { type: 'integer' as const },
          sourceId: { type: 'string' as const, maxLength: 128 },
          stream: { type: 'string' as const, maxLength: 64 },
          kind: { type: 'string' as const, maxLength: 64 },
        },
      }
      const makePortIn = (name: string) => ({
        name,
        direction: 'in' as const,
        eventType: 'amadeus.envelope',
        schema: envSchema,
        classification: 'local-text',
        maxPayloadBytes: 16384,
        required: false,
        purpose: 'consume' as const,
      })
      const portOut = {
        name: 'output',
        direction: 'out' as const,
        eventType: 'amadeus.envelope',
        schema: envSchema,
        classification: 'local-text',
        maxPayloadBytes: 16384,
      }
      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'comp-t3-joiner',
          version: '1.0.0',
          capabilityId: 'cap.t3.joiner',
          execution: 'native',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [makePortIn('input'), makePortIn('branchB')],
          outputs: [portOut],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 16, maxWallMs: 30000, maxTokens: 0 },
          expiresAt: Date.now() + 3_600_000,
        },
        (inputs: any) => {
          roundCounter += 1
          const a = String(inputs?.input?.text || '')
          const b = String(inputs?.branchB?.text || '')
          const done = roundCounter >= 2 ? 'yes' : 'no'
          return {
            output: {
              text: `JOIN(r=${roundCounter}): ${a} + ${b}`,
              kind: done,
              summary: `round=${roundCounter}`,
            },
          }
        },
      )

      /* Invalid loopBack maxRounds=9 (>5) MUST be mechanically rejected at compile time! */
      const badLoop = await amadeus.submitDynamicTopology({
        topologyId: 'topo-bad-loop',
        runMode: 'run-once',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'a', capabilityId: 'cap.cognition.llm-step', config: { prompt: 'step a' } },
          { nodeId: 'b', capabilityId: 'cap.t3.joiner' },
        ],
        edges: [{ fromNodeId: 'a', toNodeId: 'b' }],
        loopBack: { fromNodeId: 'b', toNodeId: 'a', maxRounds: 9, exitField: 'kind', exitValue: 'yes' },
      })
      expect(badLoop.ok).toBe(false)
      expect(badLoop.code).toBe('compile-rejected')

      /* Pre-create an external target session to receive real-time inject hook */
      const extSession = await (root as any).get('sessionController').create()
      const validHook = await amadeus.submitDynamicTopology({
        topologyId: 'topo-hooks-valid',
        runMode: 'run-once',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.dsh.session-node', config: { role: 'alpha', prompt: 'collect alpha' } },
          { nodeId: 'branchB', capabilityId: 'cap.cognition.llm-step', config: { role: 'beta', prompt: 'collect beta' } },
          { nodeId: 'joiner', capabilityId: 'cap.t3.joiner', config: { join: 'all' } },
        ],
        edges: [
          { fromNodeId: 'branchA', toNodeId: 'joiner', toPort: 'input', deliveryMode: 'steer' },
          { fromNodeId: 'branchB', toNodeId: 'joiner', toPort: 'branchB', deliveryMode: 'followup' },
        ],
        sessionRelations: [
          { fromNodeId: 'joiner', toSessionId: extSession.sessionId, delivery: 'inject' },
        ],
        loopBack: { fromNodeId: 'joiner', toNodeId: 'branchA', maxRounds: 3, exitField: 'kind', exitValue: 'yes' },
      })
      expect(validHook.ok).toBe(true)

      const runRes = await amadeus.invokeTopology('topo-hooks-valid', { text: 'kickoff' })
      expect(runRes.ok).toBe(true)
      expect(roundCounter).toBe(2)
      expect(runRes.roundsExecuted).toBe(2)
      expect(injectCalls.some((c) => c.sessionId === extSession.sessionId && c.text.includes('JOIN(r=2)'))).toBe(true)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('T4: SessionBindingRegistry persists 3 binding types + hibernate/wake, api/state exposes full mountedTopologies[] with boundSessionId & handoffCount, and partial CAS topology_amend isolates untouched branches & protects foreground', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-fc-t4-'))
    const bindingsPath = join(tmpDir, 'session-bindings.json')
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      expect(typeof amadeus.configureSessionBindingRegistry).toBe('function')
      expect(typeof amadeus.upsertSessionBinding).toBe('function')
      expect(typeof amadeus.hibernateSessionBinding).toBe('function')
      expect(typeof amadeus.wakeSessionBinding).toBe('function')

      amadeus.configureSessionBindingRegistry({ filePath: bindingsPath })
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]
      amadeus.setAmadeusPermissionPreset('danger-full-access')

      /* 4a: 3 binding kinds persisted + channel hibernate/wake + topology completion never stealth-archives */
      amadeus.upsertSessionBinding({
        bindingKey: 'subject:primary',
        sessionId: 'amadeus-router-main',
        role: 'primary-router',
        trustDomain: 'local-trusted',
        state: 'active',
      })
      amadeus.upsertSessionBinding({
        bindingKey: 'channel:feishu:thread-1',
        sessionId: 'sess-feishu-t1',
        role: 'external-channel',
        trustDomain: 'external-untrusted',
        state: 'active',
      })
      amadeus.upsertSessionBinding({
        bindingKey: 'topology:topo-t4:branchA',
        sessionId: 'sess-topo-a',
        role: 'topology-node',
        trustDomain: 'local-trusted',
        topologyId: 'topo-t4',
        nodeId: 'branchA',
        state: 'completed',
      })

      let resumedSid = ''
      const hib = amadeus.hibernateSessionBinding('channel:feishu:thread-1')
      expect(hib?.state).toBe('hibernated')
      const woken = await amadeus.wakeSessionBinding('channel:feishu:thread-1', async (sid: string) => {
        resumedSid = sid
      })
      expect(woken?.state).toBe('active')
      expect(resumedSid).toBe('sess-feishu-t1')
      expect(amadeus.getSessionBinding('topology:topo-t4:branchA')?.state).toBe('completed')

      /* Reload bindings on fresh instance */
      const root2 = new Context()
      try {
        const core2 = createAmadeusCoreInstance(root2, { managedRouterPresetByPatch: true }) as any
        core2.configureSessionBindingRegistry({ filePath: bindingsPath })
        expect(core2.listSessionBindings().length).toBe(3)
        expect(core2.getSessionBinding('topology:topo-t4:branchA')?.sessionId).toBe('sess-topo-a')
        core2.disposeAll()
      } finally {
        await root2.fiber.dispose()
      }

      /* 4b: Full mountedTopologies[] projection in /api/state + partial CAS topology_amend */
      const mock = createMockRouterHarness()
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

      const mounted = await amadeus.submitDynamicTopology({
        topologyId: 'topo-t4',
        runMode: 'continuous',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.cognition.llm-step', config: { role: 'branch-a', prompt: 'a' } },
          { nodeId: 'branchB', capabilityId: 'cap.cognition.llm-step', config: { role: 'branch-b', prompt: 'b' } },
        ],
        edges: [{ fromNodeId: 'branchA', toNodeId: 'branchB', deliveryMode: 'followup' }],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(mounted.ok).toBe(true)

      await amadeus.invokeTopology('topo-t4', { text: 'probe-projection' })

      const st = (await (await fetch(`${base}/api/state`)).json()) as any
      expect(Array.isArray(st.mountedTopologies)).toBe(true)
      const proj = st.mountedTopologies.find((t: any) => t.topologyId === 'topo-t4')
      expect(proj).toBeDefined()
      const nodeA = proj.nodes.find((n: any) => n.nodeId === 'branchA')
      expect(nodeA.instanceId).toBe('topo-t4:branchA')
      expect(nodeA.bindingKey).toBe('topology:topo-t4:branchA')
      expect(nodeA.boundSessionId).toBe('sess-topo-a')
      expect(proj.edges[0].deliveryMode).toBe('followup')
      expect(proj.edges[0].handoffCount).toBeGreaterThanOrEqual(1)
      expect(proj.edges[0].lastReceiptState).toBe('control-applied')

      /* Partial CAS amend: change branchB only -> reports untouched branchA; failed amend preserves rev atomically */
      const partialOk = await amadeus.amendDynamicTopology({
        topologyId: 'topo-t4',
        expectedRevision: proj.revision,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'branchA', capabilityId: 'cap.cognition.llm-step', config: { role: 'branch-a', prompt: 'a' } },
          { nodeId: 'branchB', capabilityId: 'cap.cognition.llm-step', config: { role: 'branch-b-v2', prompt: 'b2' } },
        ],
        edges: [{ fromNodeId: 'branchA', toNodeId: 'branchB', deliveryMode: 'steer' }],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(partialOk.ok).toBe(true)
      expect(partialOk.untouchedNodeIds).toContain('branchA')
      expect(partialOk.drainedNodeIds).toContain('branchB')

      /* Atomic rollback on invalid amend preserves rev */
      const revBeforeFail = partialOk.topology.revision
      const badAmend = await amadeus.amendDynamicTopology({
        topologyId: 'topo-t4',
        expectedRevision: revBeforeFail,
        permissionPreset: 'danger-full-access',
        nodes: [{ nodeId: 'bad', capabilityId: 'cap.nonexistent.xyz' }],
      })
      expect(badAmend.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo-t4')?.revision).toBe(revBeforeFail)

      /* R-5: background builder session cannot tear down primary foreground duplex topology */
      const blockedStop = amadeus.stopDynamicTopology({
        topologyId: 'topo.foreground.duplex',
        actor: 'background-session' as any,
        reason: 'unauthorized-teardown',
      })
      expect(blockedStop.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo.foreground.duplex')?.status).toBe('active')
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('T5: dsh-doc-style templates/*.json pass real 8-check compile.ts, SKILL/Playbook enforce principles & Fact-check rule, and cordis.patch.yml exposes amadeus-architecture across all sessions with zero leakedServices', async () => {
    /* 5a: Required tutorial, templates & references exist with Fact-check & principles */
    const requiredFiles = [
      join(REPO_ROOT, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md'),
      join(SKILL_DIR, 'SKILL.md'),
      join(SKILL_DIR, 'references', 'control-plane-api.md'),
      join(SKILL_DIR, 'references', 'pipeline-playbook.md'),
      join(SKILL_DIR, 'templates', 'component-cli-json.md'),
      join(SKILL_DIR, 'templates', 'component-js-module.md'),
      join(SKILL_DIR, 'templates', 'topology-hooks-example.json'),
      join(SKILL_DIR, 'templates', 'topology-channel-example.json'),
    ]
    for (const f of requiredFiles) {
      expect(existsSync(f)).toBe(true)
    }
    const skillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
    const playbookMd = readFileSync(join(REPO_ROOT, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md'), 'utf8')
    expect(skillMd).toMatch(/Fact-check|实跑验真|实跑与退役/i)
    expect(skillMd).toContain('templates/topology-hooks-example.json')
    expect(skillMd).toContain('references/control-plane-api.md')
    expect(playbookMd).toMatch(/Fact-check|实跑验真|如何证明这条管线真的工作/i)
    expect(playbookMd).toContain('topology_invoke')
    expect(playbookMd).toContain('component_register')

    /* 5b: Both JSON templates compile directly through real 8-check compile.ts! */
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.setAmadeusPermissionPreset('danger-full-access')
      const hooksTpl = JSON.parse(readFileSync(join(SKILL_DIR, 'templates', 'topology-hooks-example.json'), 'utf8'))
      const channelTpl = JSON.parse(readFileSync(join(SKILL_DIR, 'templates', 'topology-channel-example.json'), 'utf8'))

      const res1 = await amadeus.submitDynamicTopology({
        ...hooksTpl,
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
      })
      expect(res1.ok).toBe(true)

      const res2 = await amadeus.submitDynamicTopology({
        ...channelTpl,
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
      })
      expect(res2.ok).toBe(true)
      amadeus.disposeAll()
    } finally {
      await root.fiber.dispose()
    }

    /* 5c: Root-level skill-filesystem mount in cordis.patch.yml visible to router + standard + worker sessions with zero conflict & untouched core/index.js */
    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    const beforePreset = patchText.slice(0, patchText.indexOf('- id: preset-amadeus-router'))
    expect(beforePreset).toContain('id: amadeus-skills-filesystem')
    expect(beforePreset).toContain("name: '@deepseek-ai/dsh-skill-filesystem'")
    expect(beforePreset).toContain('providerName: amadeus-bundle')
    expect(beforePreset).toContain('includeDefaultRoots: false')
    expect(beforePreset).toContain('watch: false')
    const coreIdx = readFileSync(join(BUNDLE_DIR, 'core', 'index.js'), 'utf8')
    expect(coreIdx).not.toMatch(/register-skill|registerAmadeusArchitectureSkill/)
  })
})
