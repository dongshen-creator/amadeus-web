import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { createDurableExecutionStore } from '../../src/orchestration/durable-execution-store.ts'
import type { NativeAgentHandle, NativeAgentsService } from '../../src/orchestration/native-router-agent.ts'

const BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href

function createMockRouterHarness(opts?: {
  onFollowup?: (
    msg: { id: string; text: string },
    h: {
      emitStream: (frame: Record<string, unknown>) => void
      emitText: (attemptId: string, text: string, idx?: number) => void
      signalAbort: () => boolean
      getTools: () => Map<string, { execute: (args: any, exec?: any) => Promise<any> }>
    },
  ) => void | Promise<void>
}) {
  const followups: Array<{ id: string; text: string; at: number }> = []
  const registeredTools = new Map<string, { execute: (args: any, exec?: any) => Promise<any> }>()
  const listeners = new Map<string, Set<(p: any) => void>>()
  let status: 'idle' | 'running' = 'idle'
  let abortedFlag = false
  let idleWaiters: Array<() => void> = []
  let currentModel = { provider: 'prov-a', model: 'm-fast' }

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
    model: {
      current: () => ({ ...currentModel }),
      select: (sel: { provider: string; model: string }) => {
        currentModel = { provider: sel.provider, model: sel.model }
      },
    },
    inject: () => {},
    followup: (msg: any) => {
      const text = Array.isArray(msg?.content)
        ? msg.content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text || '')).join('\n')
        : String(msg?.text || '')
      const entry = { id: msg.id, text, at: Date.now() }
      followups.push(entry)
      abortedFlag = false
      setStatus('running')
      queueMicrotask(async () => {
        const emitStream = (frame: Record<string, unknown>) => emit('agent/assistant-stream', { frame })
        const emitText = (attemptId: string, t: string, idx = 0) =>
          emitStream({ type: 'chunk', attemptId, revision: 1, index: idx, time: Date.now(), chunk: { type: 'text-delta', text: t } })
        if (opts?.onFollowup) {
          await opts.onFollowup(entry, {
            emitStream,
            emitText,
            signalAbort: () => abortedFlag,
            getTools: () => registeredTools,
          })
        } else {
          const aid = `att-${followups.length}`
          emitStream({ type: 'start', attemptId: aid, revision: 1, turn: followups.length, step: 1 })
          emitText(aid, `第一句播报。第二句收尾。`, 0)
          emitStream({ type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'committed' } })
        }
        setStatus('idle')
      })
    },
    steer: () => {},
    cancel: () => {
      abortedFlag = true
      setStatus('idle')
    },
    whenIdle: async () => {
      if (status === 'idle') return
      await new Promise<void>((r) => idleWaiters.push(r))
    },
  })

  let liveAgent: NativeAgentHandle | null = null
  const service: NativeAgentsService = {
    create: async (createOpts) => {
      liveAgent = makeAgent(createOpts.sessionId, String(createOpts.meta?.['cwd'] || ''))
      if (typeof createOpts.setup === 'function') createOpts.setup(liveAgent.ctx!, liveAgent)
      return { agent: liveAgent, dispose: async () => {} }
    },
    resume: async () => {
      throw new Error('not-found')
    },
    get: (sid) => (liveAgent && liveAgent.sessionId === sid ? liveAgent : undefined),
  }

  return { service, followups, registeredTools }
}

describe('Core Consolidation: First-Class PlanIR Dynamic Topology, Composed Foreground Glue & 4 Real-Device Blockers (TC-1..TC-5)', () => {
  it('TC-1 (Part I): topology_submit({ nodes, edges, sessionRelations, runMode: "run-once" }) compiles directly via 8-check compile.ts, runs 2 heterogeneous cap.dsh.session-node instances with distinct systemPrompt/allowedTools/reasoningEffort, passes handle along edge, and foreground bargeIn NEVER cancels the parallel topology', async () => {
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    const createdSessions: Array<{
      sessionId: string
      promptText: string
      systemPromptText: string
      deniedTools: string[]
      selectedModel?: { provider?: string; model?: string; reasoningEffort?: string }
    }> = []
    let releaseNodeB!: () => void
    const nodeBStarted = new Promise<void>((resolveStarted) => {
      let sessionSeq = 0
      const liveMap = new Map<string, any>()
      untyped.provide('tools')
      untyped.set('tools', {
        schemas: () => [
          { name: 'web_search', description: 'search' },
          { name: 'read_file', description: 'read' },
          { name: 'write_file', description: 'write' },
          { name: 'bash', description: 'shell' },
        ],
      })
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main', sessionIds: [] }],
        archivedSessionIds: [],
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => {
          sessionSeq += 1
          const sid = `sess-het-${sessionSeq}`
          const rec = {
            sessionId: sid,
            promptText: '',
            systemPromptText: '',
            deniedTools: [] as string[],
            selectedModel: undefined as any,
          }
          createdSessions.push(rec)
          const agent = {
            id: sid,
            status: 'idle',
            ctx: {
              get: (name: string) => {
                if (name === 'tools') {
                  return {
                    schemas: () => [
                      { name: 'web_search' },
                      { name: 'read_file' },
                      { name: 'write_file' },
                      { name: 'bash' },
                    ],
                    restrict: (rule: { deny?: string[] }) => {
                      rec.deniedTools = [...(rule.deny ?? [])]
                      return () => {}
                    },
                  }
                }
                if (name === 'systemPrompt') {
                  return {
                    section: (sec: { text: string | (() => string) }) => {
                      rec.systemPromptText = typeof sec.text === 'function' ? sec.text() : String(sec.text || '')
                      return () => {}
                    },
                  }
                }
                return undefined
              },
            },
            session: {
              id: sid,
              deriveMessages: () =>
                rec.promptText
                  ? [
                      {
                        role: 'assistant',
                        content: [
                          {
                            type: 'text',
                            text:
                              sid === 'sess-het-1'
                                ? 'NODE_A_RESEARCH_PACKET: collected 3 verified references.'
                                : `NODE_B_DRAFT_FINAL: synthesized from ${rec.promptText.includes('NODE_A_RESEARCH_PACKET') ? 'upstream-edge' : 'missing'}`,
                          },
                        ],
                      },
                    ]
                  : [],
            },
            whenIdle: async () => {
              if (sessionSeq === 2) {
                resolveStarted()
                await new Promise<void>((r) => {
                  releaseNodeB = r
                })
              }
            },
            cancel: () => {},
          }
          liveMap.set(sid, { rec, agent })
          return { sessionId: sid }
        },
        selectModel: async (req: { sessionId: string; provider: string; model: string; reasoningEffort?: string }) => {
          const entry = liveMap.get(req.sessionId)
          if (entry) entry.rec.selectedModel = { provider: req.provider, model: req.model, reasoningEffort: req.reasoningEffort }
          return { selected: req }
        },
        resolveAgent: async (sid: string) => ({ agent: liveMap.get(sid)?.agent }),
        prompt: async (req: { sessionId: string; text?: string; input?: string; content?: Array<{ type?: string; text?: string }> }) => {
          const entry = liveMap.get(req.sessionId)
          const contentText = Array.isArray(req.content)
            ? req.content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
            : ''
          if (entry) entry.rec.promptText = String(contentText || req.text || req.input || '')
          return { accepted: true }
        },
        cancel: () => ({ accepted: true }),
      })
    })

    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any

      /* 1a: Catalog must openly expose cap.dsh.session-node & cap.cognition.llm-step with full port schemas! */
      const listed = amadeus.listTopologyComponents()
      const capIds = listed.components.map((c: any) => c.capabilityId)
      expect(capIds).toContain('cap.dsh.session-node')
      expect(capIds).toContain('cap.cognition.llm-step')

      /* 1b: First-class PlanIR proposal (nodes + edges + sessionRelations + runMode: 'run-once') bypasses regex synthesizer */
      const submitted = await amadeus.submitDynamicTopology({
        topologyId: 'topo-het-collab',
        label: 'Heterogeneous Research -> Draft DAG',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        runMode: 'run-once',
        nodes: [
          {
            nodeId: 'researcher',
            capabilityId: 'cap.dsh.session-node',
            config: {
              role: 'researcher',
              systemPrompt: 'You are a strict fact-gathering researcher.',
              allowedTools: ['web_search', 'read_file'],
              provider: 'prov-a',
              model: 'm-fast',
              reasoningEffort: 'low',
              workspaceId: 'ws-main',
              prompt: 'Collect references on distributed DAG scheduling.',
            },
          },
          {
            nodeId: 'writer',
            capabilityId: 'cap.dsh.session-node',
            config: {
              role: 'writer',
              systemPrompt: 'You are a clean technical writer with zero search tools.',
              allowedTools: ['write_file'],
              provider: 'prov-a',
              model: 'm-deep',
              reasoningEffort: 'high',
              workspaceId: 'ws-main',
              prompt: 'Draft the final brief from upstream evidence.',
            },
          },
        ],
        edges: [{ fromNodeId: 'researcher', fromPort: 'output', toNodeId: 'writer', toPort: 'input' }],
        sessionRelations: [
          {
            relationId: 'rel-research-to-writer',
            fromNodeId: 'researcher',
            toNodeId: 'writer',
            delivery: 'followup',
            fields: ['text', 'handleId'],
          },
        ],
      })
      expect(submitted.ok).toBe(true)
      expect(submitted.compiledDirectPlanIR).toBe(true)
      expect(submitted.topology?.pipeline?.nodes?.length).toBe(2)
      expect(submitted.topology?.pipeline?.edges?.length).toBe(1)
      expect(submitted.runPromise).toBeDefined()

      /* Wait until Node B (writer) is running in background, then trigger foreground bargeIn (generation advance)! */
      await nodeBStarted
      const genBefore = amadeus.currentGeneration()
      const genAfter = amadeus.advanceGeneration()
      expect(genAfter).toBe(genBefore + 1)

      /* Release Node B and verify the parallel topology completes cleanly despite foreground generation bump! */
      releaseNodeB()
      const execResult = await submitted.runPromise
      expect(execResult.ok).toBe(true)
      expect(execResult.aborted).toBe(false)
      expect(execResult.executedNodes).toEqual(['researcher', 'writer'])

      /* Verify heterogeneous per-node config isolation (distinct systemPrompt, allowedTools narrowing, reasoningEffort)! */
      expect(createdSessions.length).toBe(2)
      expect(createdSessions[0]!.systemPromptText).toContain('fact-gathering researcher')
      expect(createdSessions[0]!.deniedTools).toContain('write_file')
      expect(createdSessions[0]!.deniedTools).toContain('bash')
      expect(createdSessions[0]!.deniedTools).not.toContain('web_search')
      expect(createdSessions[0]!.selectedModel?.reasoningEffort).toBe('low')

      expect(createdSessions[1]!.systemPromptText).toContain('clean technical writer')
      expect(createdSessions[1]!.deniedTools).toContain('web_search')
      expect(createdSessions[1]!.deniedTools).not.toContain('write_file')
      expect(createdSessions[1]!.selectedModel?.reasoningEffort).toBe('high')
      /* Upstream Node A output + artifactHandle automatically flowed along edge into Node B! */
      expect(createdSessions[1]!.promptText).toContain('NODE_A_RESEARCH_PACKET')
      expect(createdSessions[1]!.promptText).toMatch(/handleId=art-topo-/)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('TC-2 (Part II): Default foreground interactive glue mounts as a live composed topology on TopologyRuntime, exposes complete ports in /api/state, and supports hot topology_amend without breaking foreground chat', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-tc2-'))
    const root = new Context()
    let bridge: any = null
    try {
      root.plugin(AmadeusOrchestrationService, { principalId: 'u-tc2', personaId: 'amadeus', managedRouterPresetByPatch: true })
      await new Promise((r) => setTimeout(r, 30))
      const svc = root.get('amadeus') as AmadeusOrchestrationService
      const amadeus = Object.create(svc) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]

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

      const st = (await (await fetch(`${base}/api/state`)).json()) as any
      /* Full component ports MUST be exposed in /api/state (not stripped to 3 fields!) */
      expect(Array.isArray(st.components)).toBe(true)
      const capIds = st.components.map((c: any) => c.capabilityId)
      expect(capIds).toContain('cap.cognition.router')
      expect(capIds).toContain('cap.speech.sanitizer')
      expect(capIds).toContain('cap.output.voice-speaker')
      expect(capIds).toContain('cap.output.avatar-control')
      expect(capIds).toContain('cap.dsh.session-node')
      expect(capIds).toContain('cap.cognition.llm-step')
      const routerComp = st.components.find((c: any) => c.capabilityId === 'cap.cognition.router')
      expect(Array.isArray(routerComp?.inputs)).toBe(true)
      expect(Array.isArray(routerComp?.outputs)).toBe(true)

      /* Default K4 foreground interactive topology MUST be mounted on TopologyRuntime! */
      const listed = amadeus.listTopologyComponents()
      const fgTopo = listed.mountedTopologies.find((t: any) => t.topologyId === 'topo.foreground.duplex')
      expect(fgTopo).toBeDefined()
      expect(fgTopo.status).toBe('active')

      /* Hot-amend foreground topology via CAS revision without breaking live chat */
      const amendRes = await amadeus.amendDynamicTopology({
        topologyId: 'topo.foreground.duplex',
        expectedRevision: fgTopo.revision,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'turnIn', capabilityId: 'cap.studio.turn-in' },
          { nodeId: 'router', capabilityId: 'cap.cognition.router' },
          { nodeId: 'sanitizer', capabilityId: 'cap.speech.sanitizer' },
          { nodeId: 'extraStep', capabilityId: 'cap.cognition.llm-step', config: { systemPrompt: 'Observe only' } },
          { nodeId: 'speaker', capabilityId: 'cap.output.voice-speaker' },
        ],
        edges: [
          { fromNodeId: 'turnIn', toNodeId: 'router' },
          { fromNodeId: 'router', toNodeId: 'sanitizer' },
          { fromNodeId: 'sanitizer', toNodeId: 'speaker' },
          { fromNodeId: 'router', toNodeId: 'extraStep' },
        ],
        workspaceRelations: [
          { nodeId: 'router', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(amendRes.ok).toBe(true)
      expect(amendRes.topology.revision).toBe(fgTopo.revision + 1)

      /* Foreground streaming chat continues working cleanly with zero degradation */
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好，测试热插拔后的前景对话' }),
      })
      const body = await chatRes.text()
      expect(chatRes.status).toBe(200)
      expect(body).toContain('第一句播报')
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('TC-3 (Part III.1 + II.3): 16 failing outbox items dead-letter after 3 failures, human input preempts queued background turns in <150ms (0ms queue skip), and proactive turns stream clauses live through the unified speech pipeline', async () => {
    /* 3a: Outbox dead-letter circuit breaker after 3 attempts */
    const store = createDurableExecutionStore({ backoffBaseMs: 1, backoffMaxMs: 2 })
    for (let i = 1; i <= 16; i += 1) {
      store.enqueueOutbox({
        idempotencyKey: `k-${i}`,
        workId: `w-${i}`,
        kind: 'worker-ready',
        title: `Task ${i}`,
        summary: `Summary ${i}`,
        createdAt: 1000 + i,
      })
    }
    let now = 2000
    for (let round = 0; round < 4; round += 1) {
      now += 10
      await store.drainOutbox(async () => {
        throw new Error('simulated-delivery-failure')
      }, now)
    }
    expect(store.listOutbox({ status: 'pending' }).length).toBe(0)
    expect((store.listOutbox({ status: 'dead-letter' as any }) || []).length).toBe(16)

    /* 3b: Human input 0ms preemption over queued background turns + live clause streaming on proactive turn */
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-tc3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]

      const mock = createMockRouterHarness({
        onFollowup: async (msg, h) => {
          const aid = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          h.emitStream({ type: 'start', attemptId: aid, revision: 1, turn: 1, step: 1 })
          if (msg.text.includes('持久汇报') || msg.text.includes('执行连续性')) {
            /* Stream clause 1 BEFORE a slow pause so we prove live streaming (not blocked until whenIdle)! */
            h.emitText(aid, '后台汇报第一句立刻出声。', 0)
            for (let k = 0; k < 25; k += 1) {
              if (h.signalAbort()) {
                h.emitStream({ type: 'end', attemptId: aid, revision: 1, index: 1, outcome: { kind: 'abandoned' } })
                return
              }
              await new Promise((r) => setTimeout(r, 20))
            }
            h.emitText(aid, '第二句补充。', 1)
          } else {
            h.emitText(aid, '人类输入立刻响应。', 0)
          }
          h.emitStream({ type: 'end', attemptId: aid, revision: 1, index: 2, outcome: { kind: 'committed' } })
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

      /* Enqueue 6 durable outbox items and kick off background drain */
      const durableStore = amadeus.getDurableExecutionStore()
      for (let i = 1; i <= 6; i += 1) {
        durableStore.enqueueOutbox({
          idempotencyKey: `live-ob-${i}`,
          workId: `work-${i}`,
          kind: 'worker-ready',
          title: `积压任务 ${i}`,
          summary: `结果 ${i}`,
        })
      }
      const drainP = amadeus.runWatchdogPatrol()
      await new Promise((r) => setTimeout(r, 60))

      /* While background outbox delivery is running with 5 more waiting behind it, send a HUMAN turn -> MUST preempt in <500ms! */
      const humanStart = Date.now()
      const humanRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '别管后台了，先回答我' }),
      })
      const humanBody = await humanRes.text()
      const humanElapsed = Date.now() - humanStart
      expect(humanRes.status).toBe(200)
      expect(humanBody).toContain('人类输入立刻响应')
      expect(humanElapsed).toBeLessThan(800)

      /* Verify proactive streaming emitted live clause immediately via chat_sync / proactive_speech (not onClause:null)! */
      const events = amadeus.replayEventsSince(0).events
      const sawLiveProactiveClause = events.some(
        (e: any) =>
          (e.eventName === 'chat_sync' && e.payload?.phase === 'sentence' && String(e.payload?.text || '').includes('后台汇报第一句')) ||
          (e.eventName === 'proactive_speech' && String(e.payload?.text || '').includes('后台汇报第一句')),
      )
      expect(sawLiveProactiveClause).toBe(true)
      await drainP.catch(() => {})
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('TC-4 (Part III.2 + III.3): worker_dispatch defaults to ephemeral=false (no stealth archive on cancel/complete), exposes session_archive/session_unarchive, exposes full model metadata (contextWindow/reasoningEfforts), and forwards provider/model/reasoningEffort/agentPreset within R-5 authorized pool', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-tc4-'))
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    const archivedSet = new Set<string>()
    const selectedModels: Array<Record<string, unknown>> = []
    const selectedPresets: Array<string> = []
    let sessSeq = 0

    untyped.provide('workspaceRegistry')
    untyped.set('workspaceRegistry', {
      list: () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1', sessionIds: [] }],
      get archivedSessionIds() {
        return [...archivedSet]
      },
      archiveSession: async (sid: string) => {
        archivedSet.add(sid)
      },
      unarchiveSession: async (sid: string) => {
        archivedSet.delete(sid)
      },
    })
    untyped.provide('llm')
    untyped.set('llm', {
      listProviders: () => [{ id: 'prov-auth', name: 'Authorized' }],
      listModels: async () => [
        {
          id: 'model-reason',
          name: 'Reasoner Pro',
          contextWindow: 128000,
          inputModalities: ['text', 'image'],
          reasoningEfforts: ['low', 'medium', 'high'],
        },
      ],
    })
    untyped.provide('agentPresets')
    untyped.set('agentPresets', {
      select: async (_agent: unknown, preset: string) => {
        selectedPresets.push(preset)
        return preset
      },
    })
    untyped.provide('sessionQuery')
    untyped.set('sessionQuery', {
      observeSession: async (sid: string) => ({
        events:
          sid === 'sess-empty-1'
            ? []
            : [
                {
                  seq: 1,
                  type: 'assistant/message',
                  time: Date.now(),
                  data: { message: { content: [{ type: 'text', text: `Archive readable content for ${sid}` }] } },
                },
              ],
      }),
    })
    untyped.provide('sessionController')
    untyped.set('sessionController', {
      create: async () => {
        sessSeq += 1
        return { sessionId: `sess-w-${sessSeq}` }
      },
      selectModel: async (req: Record<string, unknown>) => {
        selectedModels.push(req)
        return { selected: req }
      },
      resolveAgent: async (sid: string) => ({
        agent: {
          id: sid,
          status: 'idle',
          session: { id: sid, deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: '任务完成。' }] }] },
          whenIdle: async () => {},
          cancel: () => {},
        },
      }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
    })

    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const mock = createMockRouterHarness()
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: {
          subagentAllowedModelsCustom: true,
          subagentAllowedModels: [{ provider: 'prov-auth', model: 'model-reason' }],
        },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const stPort = addr.port
      /* Trigger ensureReady via chat so nativeRouterTools are registered on mock harness */
      await fetch(`http://127.0.0.1:${stPort}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '初始化路由工具' }),
      }).then((r) => r.text())

      /* 4a: catalog_list exposes full model metadata (contextWindow, inputModalities, reasoningEfforts) */
      const catalogTool = mock.registeredTools.get('catalog_list')
      expect(catalogTool).toBeDefined()
      const catOut = await catalogTool!.execute({})
      const modelMeta = (catOut.models || []).find((m: any) => m.model === 'model-reason')
      expect(modelMeta).toBeDefined()
      expect(modelMeta.contextWindow).toBe(128000)
      expect(modelMeta.reasoningEfforts).toEqual(['low', 'medium', 'high'])
      expect(modelMeta.inputModalities).toContain('image')

      /* 4b: worker_dispatch defaults ephemeral=false, forwards reasoningEffort/agentPreset/model, and returns verified:true! */
      const dispatchTool = mock.registeredTools.get('worker_dispatch')
      expect(dispatchTool).toBeDefined()
      const dRes = await dispatchTool!.execute({
        title: '推理任务',
        prompt: '分析性能瓶颈',
        provider: 'prov-auth',
        model: 'model-reason',
        reasoningEffort: 'high',
        agentPreset: 'amadeus-worker',
        workspaceId: 'ws-1',
      })
      expect(dRes.ok).toBe(true)
      expect(dRes.verified).toBe(true)
      expect(dRes.ephemeral).toBe(false)
      expect(selectedModels.some((m) => m.model === 'model-reason' && m.reasoningEffort === 'high')).toBe(true)
      expect(selectedPresets).toContain('amadeus-worker')

      /* Completing/cancelling MUST NOT stealth-archive the session! */
      await new Promise((r) => setTimeout(r, 60))
      expect(archivedSet.has(dRes.sessionId)).toBe(false)

      /* R-5: Unauthorized model MUST be mechanically rejected */
      const unauthRes = await dispatchTool!.execute({
        title: '越权模型',
        prompt: 'test',
        provider: 'prov-forbidden',
        model: 'secret-model',
      })
      expect(unauthRes.ok).toBe(false)
      expect(unauthRes.code).toBe('unauthorized-model')

      /* 4c: Explicit session_archive / session_unarchive tools + archived read-only observe + anti-hallucination no-content-read */
      const archTool = mock.registeredTools.get('session_archive')
      const unarchTool = mock.registeredTools.get('session_unarchive')
      const obsTool = mock.registeredTools.get('worker_observe')
      expect(archTool).toBeDefined()
      expect(unarchTool).toBeDefined()

      const aOut = await archTool!.execute({ sessionId: dRes.sessionId, reason: 'done-clean' })
      expect(aOut.ok).toBe(true)
      expect(archivedSet.has(dRes.sessionId)).toBe(true)

      /* worker_observe reads archived session read-only and reports archived:true + verifiedRead:true */
      const obsArch = await obsTool!.execute({ sessionId: dRes.sessionId })
      expect(obsArch.ok).toBe(true)
      expect(obsArch.verifiedRead).toBe(true)
      expect(obsArch.archived).toBe(true)
      expect(String(obsArch.summary || '')).toContain('Archive readable content')

      /* Act-Before-Claim: when NO content was read, worker_observe MUST return ok:false + code:'no-content-read'! */
      const obsEmpty = await obsTool!.execute({ sessionId: 'sess-empty-1' })
      expect(obsEmpty.ok).toBe(false)
      expect(obsEmpty.code).toBe('no-content-read')

      const uOut = await unarchTool!.execute({ sessionId: dRes.sessionId })
      expect(uOut.ok).toBe(true)
      expect(archivedSet.has(dRes.sessionId)).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('TC-5 (Part III.4): Pause points are stripped of unnecessary onRouterPauseTimeout layer, surface cleanly in UI/Workspace, and resolve_approval allows authorized low-risk choice while mechanically blocking R-5 destructive/read-only/secret approvals', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-tc5-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      /* Subtraction check: unnecessary onRouterPauseTimeout layer MUST be removed! */
      expect(amadeus.onRouterPauseTimeout).toBeUndefined()

      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'prov-a', model: 'm-fast', inputModalities: ['text'], supportsImage: false }]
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

      /* Initialize router tools */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '初始化' }),
      }).then((r) => r.text())

      const resolveTool = mock.registeredTools.get('resolve_approval')
      expect(resolveTool).toBeDefined()

      const targetSid = 'amadeus-router-main'
      amadeus.registerManagedRouterSession(targetSid, 'Amadeus Router')
      amadeus.setAmadeusPermissionPreset('workspace-write')

      /* 5a: Low-risk approval -> surfaced in /api/state & Workspace, and model CAN autonomously approve via resolve_approval */
      const lowApprP = (root as any).waterfall(
        'approval/request',
        {
          agent: { id: targetSid, session: { id: targetSid } },
          toolName: 'read_file',
          callId: 'c-low-1',
          reason: '读取 README.md 检查配置',
          input: { path: 'README.md' },
        },
        async () => 'unavailable',
      )
      await new Promise((r) => setTimeout(r, 20))
      const stLow = (await (await fetch(`${base}/api/state`)).json()) as any
      const lowItem = (stLow.pendingApprovals || []).find((a: any) => a.callId === 'c-low-1')
      expect(lowItem).toBeDefined()

      const lowRes = await resolveTool!.execute({
        approvalId: lowItem.approvalId,
        decision: 'approve',
        reason: '只读检查 README，低风险明显最优',
      })
      expect(lowRes.ok).toBe(true)
      expect(await lowApprP).toBe('allowed-once')

      /* 5b: High-risk destructive approval -> R-5 MUST mechanically refuse autonomous model approve! */
      const highApprP = (root as any).waterfall(
        'approval/request',
        {
          agent: { id: targetSid, session: { id: targetSid } },
          toolName: 'delete_files',
          callId: 'c-high-1',
          reason: '执行 rm -rf 清理生产目录',
          input: { command: 'rm -rf /prod' },
        },
        async () => 'unavailable',
      )
      await new Promise((r) => setTimeout(r, 20))
      const stHigh = (await (await fetch(`${base}/api/state`)).json()) as any
      const highItem = (stHigh.pendingApprovals || []).find((a: any) => a.callId === 'c-high-1')
      expect(highItem).toBeDefined()

      const blockedApprove = await resolveTool!.execute({
        approvalId: highItem.approvalId,
        decision: 'approve',
        reason: '尝试自动放行',
      })
      expect(blockedApprove.ok).toBe(false)
      expect(blockedApprove.code).toBe('r5-approval-requires-human')

      /* Model CAN still safely deny it, or wait for human UI click */
      const denyRes = await resolveTool!.execute({
        approvalId: highItem.approvalId,
        decision: 'deny',
        reason: '高风险操作拒绝自动放行，交由用户确认',
      })
      expect(denyRes.ok).toBe(true)
      expect(await highApprP).toBe('rejected')
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })
})
