import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import {
  createSessionRecoveryController,
  selectSpreadAuthorizedModel,
} from '../../src/orchestration/session-recovery.ts'
import { DEFAULT_MAX_NETWORK_LIFETIME_MS } from '../../src/orchestration/topology-runtime.ts'

const STUDIO_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('M2-G2 Pre-Hotfixes: 1-Hour Expiry Eradication & Policy-Free Fallback 429 Defense', () => {
  it('EXP-T1 (Step 1): topologies default to 7-day maxNetworkMs, auto-renew when expiring, and survive +2 hours (+7_200_000ms) fake clock with growing runsCount, handoffCount, and intact replies', async () => {
    const baseNow = Date.now()
    vi.useFakeTimers({ shouldAdvanceTime: true, now: baseNow })

    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-exp-t1-'))
    const root = new Context()
    let bridge: any = null
    try {
      expect(DEFAULT_MAX_NETWORK_LIFETIME_MS).toBe(604_800_000)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm1', inputModalities: ['text'], supportsImage: false }]

      /* Register a minimal processing component for a custom continuous dynamic topology */
      const longExpires = baseNow + 365 * 24 * 3_600_000
      const envSchema = { type: 'object', properties: { text: { type: 'string', maxLength: 1024 } }, required: [], additionalProperties: false }
      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'exp-test-echo-a',
          version: '1.0.0',
          capabilityId: 'cap.test.exp-a',
          execution: 'native',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [{ direction: 'in', name: 'input', eventType: 'amadeus.envelope', schema: envSchema, maxPayloadBytes: 4096, classification: 'local-text', required: false, purpose: 'consume' }],
          outputs: [{ direction: 'out', name: 'output', eventType: 'amadeus.envelope', schema: envSchema, maxPayloadBytes: 4096, classification: 'local-text' }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
          expiresAt: longExpires,
        },
        (inputs: any) => ({ output: { text: `A:${String(inputs?.input?.text || 'ok')}` } }),
      )
      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'exp-test-echo-b',
          version: '1.0.0',
          capabilityId: 'cap.test.exp-b',
          execution: 'native',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [{ direction: 'in', name: 'input', eventType: 'amadeus.envelope', schema: envSchema, maxPayloadBytes: 4096, classification: 'local-text', required: false, purpose: 'consume' }],
          outputs: [{ direction: 'out', name: 'output', eventType: 'amadeus.envelope', schema: envSchema, maxPayloadBytes: 4096, classification: 'local-text' }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
          expiresAt: longExpires,
        },
        (inputs: any) => ({ output: { text: `B:${String(inputs?.input?.text || 'ok')}` } }),
      )

      const listeners = new Map<string, Set<(...a: any[]) => void>>()
      const emit = (ev: string, ...args: any[]) => {
        for (const fn of listeners.get(ev) ?? []) fn(...args)
      }
      const fakeCtx: any = {
        get: (n: string) => {
          if (n === 'tools') {
            return {
              register: () => () => {},
              guard: () => () => {},
              names: () => ({ known: [], restrictable: [] }),
              restrict: () => () => {},
            }
          }
          if (n === 'systemPrompt') return { section: () => () => {} }
          if (n === 'skills') return { list: async () => [{ name: 'amadeus-architecture' }] }
          if (n === 'agentPresets') return { composedPreset: () => 'amadeus-router', mount: async () => {} }
          return undefined
        },
        on: (ev: string, fn: any) => {
          if (!listeners.has(ev)) listeners.set(ev, new Set())
          listeners.get(ev)!.add(fn)
          return () => listeners.get(ev)?.delete(fn)
        },
      }
      let turnSeq = 0
      const agent: any = {
        id: 'amadeus-router-main',
        status: 'idle',
        ctx: fakeCtx,
        session: { id: 'amadeus-router-main', header: { cwd: 'D:\\ws\\1', meta: { cwd: 'D:\\ws\\1', agentPreset: 'amadeus-router' } } },
        inject: () => {},
        followup: () => {
          const n = ++turnSeq
          agent.status = 'running'
          emit('agent/status', { agent, status: 'running' })
          emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: `att-${n}`, revision: 1, turn: n, step: 1 } })
          emit('agent/assistant-stream', {
            agent,
            frame: { type: 'chunk', attemptId: `att-${n}`, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: `第${n}轮秒回正常。` } },
          })
          emit('agent/assistant-stream', {
            agent,
            frame: { type: 'end', attemptId: `att-${n}`, revision: 1, index: 1, outcome: { kind: 'committed' } },
          })
          agent.status = 'idle'
          emit('agent/status', { agent, status: 'idle' })
        },
        steer: () => {},
        cancel: () => {
          agent.status = 'idle'
        },
        whenIdle: async () => {},
      }

      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      let created = false
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: {
          get: (id: string) => (created && id === agent.id ? agent : undefined),
          create: async ({ setup }: any) => {
            created = true
            if (typeof setup === 'function') await setup(fakeCtx, agent)
            return { agent, dispose: async () => {} }
          },
          resume: async ({ setup }: any = {}) => {
            created = true
            if (typeof setup === 'function') await setup(fakeCtx, agent)
            return { agent, dispose: async () => {} }
          },
        },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Mount a continuous dynamic topology with explicit short lifetime (30 min) to prove automatic renewal too! */
      const dynShort = await amadeus.submitDynamicTopology({
        topologyId: 'topo.continuous.exp.test',
        label: 'Continuous Expiry Test',
        runMode: 'continuous',
        autoExecute: false,
        createdBy: 'config',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        lifetimeMs: 1_800_000,
        nodes: [
          { nodeId: 'a', capabilityId: 'cap.test.exp-a' },
          { nodeId: 'b', capabilityId: 'cap.test.exp-b' },
        ],
        edges: [{ fromNodeId: 'a', toNodeId: 'b' }],
        workspaceRelations: [
          { nodeId: 'a', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(dynShort.ok, JSON.stringify(dynShort)).toBe(true)

      /* Default foreground topology MUST have 7-day expiresAt (> 6 days from now, NOT 1 hour!) */
      const fgBefore = amadeus.getMountedTopology('topo.foreground.duplex')
      expect(fgBefore).toBeDefined()
      expect(fgBefore.pipeline.expiresAt - baseNow).toBeGreaterThan(6 * 24 * 3_600_000)

      /* Turn 1 at t0 */
      const r1 = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '开机第一句' }),
      }).then((r) => r.text())
      expect(r1).toContain('第1轮秒回正常')

      const dynRun1 = await amadeus.invokeTopology('topo.continuous.exp.test', { text: 'ping1' })
      expect(dynRun1.ok).toBe(true)

      /* Fast-forward wall clock by +2 HOURS (+7_200_000ms) — strictly past the old 1-hour bomb AND past dynShort's 30m lifetime! */
      vi.setSystemTime(baseNow + 7_200_000)

      /* Turn 2 at t0 + 2h MUST succeed cleanly on topo.foreground.duplex with runsCount >= 2 and every edge handoffCount >= 2! */
      const r2 = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '待机两小时后的第二句' }),
      }).then((r) => r.text())
      expect(r2).toContain('第2轮秒回正常')

      const stateAfter = (await (await fetch(`${base}/api/state`)).json()) as any
      const fgProj = stateAfter.mountedTopologies.find((t: any) => t.topologyId === 'topo.foreground.duplex')
      expect(fgProj.runsCount).toBeGreaterThanOrEqual(2)
      for (const edge of fgProj.edges) {
        expect(edge.handoffCount).toBeGreaterThanOrEqual(2)
      }

      /* Dynamic continuous topology whose initial 30m lifetime elapsed MUST auto-renew and execute cleanly at t0 + 2h! */
      const dynRun2 = await amadeus.invokeTopology('topo.continuous.exp.test', { text: 'ping2' })
      expect(dynRun2.ok).toBe(true)
      expect(dynRun2.outputs?.b?.output?.text).toBe('B:A:ping2')
      const dynProj = amadeus.listMountedTopologyProjections().find((t: any) => t.topologyId === 'topo.continuous.exp.test')
      expect(dynProj.runsCount).toBeGreaterThanOrEqual(2)
      expect(dynProj.edges[0].handoffCount).toBeGreaterThanOrEqual(2)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('F429-T1 & F429-T2 (Step 2): explicit model/strategy is NEVER overwritten, while unspecified parallel workers spread across distinct healthy providers', async () => {
    const pool = [
      { provider: 'prov-alpha', model: 'm-a1' },
      { provider: 'prov-beta', model: 'm-b1' },
      { provider: 'prov-gamma', model: 'm-g1' },
    ]

    /* 1. Explicit model MUST be preserved verbatim even when prov-alpha is already heavily occupied! */
    const explicitRes = selectSpreadAuthorizedModel({
      explicitModel: { provider: 'prov-alpha', model: 'm-a1' },
      authorizedPool: pool,
      activeProviders: ['prov-alpha', 'prov-alpha'],
    })
    expect(explicitRes.reason).toBe('explicit-preserved')
    expect(explicitRes.model).toEqual({ provider: 'prov-alpha', model: 'm-a1' })

    /* 2. Explicit custom strategy flag MUST NOT be overridden by default spread! */
    const strategyRes = selectSpreadAuthorizedModel({
      explicitStrategy: true,
      preferredModel: { provider: 'prov-alpha', model: 'm-a1' },
      authorizedPool: pool,
      activeProviders: ['prov-alpha'],
    })
    expect(strategyRes.reason).toBe('explicit-preserved')
    expect(strategyRes.model).toEqual({ provider: 'prov-alpha', model: 'm-a1' })

    /* 3. Parallel unspecified workers spread across distinct healthy providers via real workBridge.dispatchDshTask! */
    const root = new Context()
    const selectedModels: Array<{ sessionId: string; provider: string; model: string }> = []
    let seq = 0
    const idleResolvers: Array<() => void> = []
    root.provide('workspaceRegistry')
    ;(root as any).workspaceRegistry = {
      list: () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1', sessions: [] }],
      get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', title: 'Main', path: 'D:\\ws\\1', sessions: [] } : undefined),
    }
    root.provide('sessionController')
    ;(root as any).sessionController = {
      list: async () => ({ items: [] }),
      create: async () => ({ sessionId: `sess-spread-${++seq}` }),
      selectModel: async (req: { sessionId: string; provider: string; model: string }) => {
        selectedModels.push({ sessionId: req.sessionId, provider: req.provider, model: req.model })
        return { selected: { provider: req.provider, model: req.model } }
      },
      prompt: async () => ({ ok: true }),
      resolveAgent: async (sid: string) => ({
        agent: {
          id: sid,
          status: 'running',
          whenIdle: () => new Promise<void>((r) => idleResolvers.push(r)),
          session: { deriveMessages: () => [{ role: 'assistant', content: 'done' }] },
        },
      }),
    }
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.setActiveRouterProvider?.('prov-alpha')

      /* Dispatch 2 parallel workers WITHOUT specifying provider/model while router occupies prov-alpha! */
      const [w1, w2] = await Promise.all([
        amadeus.dispatchDshTask({
          title: '并行研究 A',
          prompt: '任务 A',
          workspaceId: 'ws-1',
          authorizedModels: pool,
        }),
        amadeus.dispatchDshTask({
          title: '并行研究 B',
          prompt: '任务 B',
          workspaceId: 'ws-1',
          authorizedModels: pool,
        }),
      ])
      expect(w1.ok).toBe(true)
      expect(w2.ok).toBe(true)

      /* Dispatch 3rd worker WITH explicit model -> MUST keep prov-alpha/m-a1 verbatim! */
      const w3 = await amadeus.dispatchDshTask({
        title: '显式指定模型任务 C',
        prompt: '任务 C',
        workspaceId: 'ws-1',
        provider: 'prov-alpha',
        model: 'm-a1',
        authorizedModels: pool,
      })
      expect(w3.ok).toBe(true)

      const w1Model = selectedModels.find((m) => m.sessionId === w1.value.sessionId)
      const w2Model = selectedModels.find((m) => m.sessionId === w2.value.sessionId)
      const w3Model = selectedModels.find((m) => m.sessionId === w3.value.sessionId)
      expect(w1Model?.provider).not.toBe('prov-alpha')
      expect(w2Model?.provider).not.toBe('prov-alpha')
      expect(w1Model?.provider).not.toBe(w2Model?.provider)
      expect(w3Model).toEqual({ sessionId: w3.value.sessionId, provider: 'prov-alpha', model: 'm-a1' })

      for (const r of idleResolvers) r()
    } finally {
      await root.fiber.dispose()
    }
  })

  it('F429-T3 (Step 2): fallback 429 recovery strictly retries SAME model ONCE before switching immediately to a different healthy provider', async () => {
    const controller = createSessionRecoveryController({
      tier1BackoffMs: [5, 5, 5],
    })
    const attemptLog: Array<{ tier: number; attempt: number; provider: string; model: string }> = []
    const switchedTo: Array<{ provider: string; model: string }> = []
    const cooledProviders = new Set<string>()

    const res = await controller.executeWithRecovery({
      sessionId: 'sess-429-fallback',
      initialModel: { provider: 'prov-hot', model: 'm1' },
      authorizedModels: [
        { provider: 'prov-hot', model: 'm1' },
        { provider: 'prov-hot', model: 'm2' },
        { provider: 'prov-other', model: 'm-clean' },
      ],
      isProviderRateLimited: (p) => cooledProviders.has(p),
      switchModel: async (nextModel, prevModel) => {
        if (prevModel?.provider) cooledProviders.add(prevModel.provider)
        switchedTo.push(nextModel)
        return true
      },
      runAttempt: async (ctx) => {
        const prov = ctx.model?.provider ?? 'unknown'
        const mod = ctx.model?.model ?? 'unknown'
        attemptLog.push({ tier: ctx.tier, attempt: ctx.attempt, provider: prov, model: mod })
        if (prov === 'prov-hot') {
          throw Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 })
        }
        return `ok-via-${prov}/${mod}`
      },
    })

    expect(res.ok).toBe(true)
    expect(res.value).toBe('ok-via-prov-other/m-clean')
    /* Exact sequence:
     * 1. tier 0 attempt 0 on prov-hot/m1 (initial 429)
     * 2. tier 1 attempt 1 on prov-hot/m1 (EXACTLY 1 same-model retry!)
     * 3. tier 2 attempt 1 on prov-other/m-clean (immediately switches to DIFFERENT provider, skipping prov-hot/m2!) */
    expect(attemptLog).toEqual([
      { tier: 0, attempt: 0, provider: 'prov-hot', model: 'm1' },
      { tier: 1, attempt: 1, provider: 'prov-hot', model: 'm1' },
      { tier: 2, attempt: 1, provider: 'prov-other', model: 'm-clean' },
    ])
    expect(switchedTo).toEqual([{ provider: 'prov-other', model: 'm-clean' }])

    /* And when transient 429 recovers on that 1st same-model retry, NEVER switches provider unnecessarily! */
    let transientHits = 0
    const jitterRes = await controller.executeWithRecovery({
      sessionId: 'sess-429-jitter',
      initialModel: { provider: 'prov-hot', model: 'm1' },
      authorizedModels: [
        { provider: 'prov-hot', model: 'm1' },
        { provider: 'prov-other', model: 'm-clean' },
      ],
      runAttempt: async () => {
        transientHits += 1
        if (transientHits === 1) throw Object.assign(new Error('HTTP 429 jitter'), { status: 429 })
        return 'recovered-on-retry-1'
      },
    })
    expect(jitterRes.ok).toBe(true)
    expect(jitterRes.tierUsed).toBe(1)
    expect(jitterRes.tier1Attempts).toBe(1)
    expect(jitterRes.failovers.length).toBe(0)
    expect(jitterRes.finalModel).toEqual({ provider: 'prov-hot', model: 'm1' })

    /* When caller specifies hasExplicitStrategy: true, fallback auto-failover MUST NOT override model selection! */
    let explicitHits = 0
    const explicitStratRes = await controller.executeWithRecovery({
      sessionId: 'sess-explicit-strat',
      hasExplicitStrategy: true,
      initialModel: { provider: 'prov-hot', model: 'm1' },
      authorizedModels: [
        { provider: 'prov-hot', model: 'm1' },
        { provider: 'prov-other', model: 'm-clean' },
      ],
      runAttempt: async () => {
        explicitHits += 1
        throw Object.assign(new Error('HTTP 429'), { status: 429 })
      },
    })
    expect(explicitStratRes.ok).toBe(false)
    expect(explicitHits).toBe(1)
    expect(explicitStratRes.failovers.length).toBe(0)
    controller.dispose()
  })
})
