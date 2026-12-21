import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { createDshWorkBridge } from '../../src/orchestration/dsh-work-bridge.ts'
import { createDshSessionNode } from '../../src/orchestration/dsh-native-node.ts'
import { createNativeRouterAgent, type NativeAgentHandle, type NativeAgentsService } from '../../src/orchestration/native-router-agent.ts'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import type { ComponentDecl } from '../../src/orchestration/ir.ts'

const BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const SENSORY_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>\\amadeus-sensory-stream\\index.js').href
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function createMockNativeHarness(opts?: {
  initialModel?: { provider: string; model: string }
  archivedIds?: Set<string>
  failUnarchive?: boolean
  onFollowup?: (
    msg: { id: string; text: string; content?: unknown[] },
    helpers: {
      sessionId: string
      emitStream: (frame: Record<string, unknown>) => void
      emitText: (attemptId: string, text: string, startIdx?: number) => void
      getAgent: () => NativeAgentHandle | null
      getTools: () => Map<string, { execute: (args: any, exec?: any) => Promise<any> }>
    },
  ) => void | Promise<void>
}) {
  const followups: Array<{ sessionId: string; id: string; text: string; content?: unknown[] }> = []
  const steers: Array<{ sessionId: string; id: string; text: string; content?: unknown[] }> = []
  const injects: Array<{ sessionId: string; id: string; text: string }> = []
  const createdSessions: Array<{ sessionId: string; cwd?: string; preset?: string }> = []
  const registeredTools = new Map<string, { execute: (args: any, exec?: any) => Promise<any> }>()
  const liveAgents = new Map<string, {
    agent: NativeAgentHandle & { paused?: boolean; disposed?: boolean; archived?: boolean }
    listeners: Map<string, Set<(p: any) => void>>
    setStatus: (s: 'idle' | 'running' | 'paused') => void
    emit: (ev: string, p: any) => void
  }>()
  let currentModel = opts?.initialModel ?? { provider: 'prov-vl', model: 'vl-1' }
  let activeAgent: NativeAgentHandle | null = null
  const archivedIds = opts?.archivedIds ?? new Set<string>()

  const makeAgent = (sid: string, cwd?: string, preset?: string) => {
    const listeners = new Map<string, Set<(p: any) => void>>()
    let status: 'idle' | 'running' | 'paused' = 'idle'
    let idleResolvers: Array<() => void> = []
    const emit = (ev: string, payload: any) => {
      for (const fn of listeners.get(ev) ?? []) fn(payload)
    }
    const setStatus = (next: 'idle' | 'running' | 'paused') => {
      status = next
      emit('agent/status', { status: next })
      if (next === 'idle') {
        const list = idleResolvers.splice(0)
        for (const r of list) r()
      }
    }
    const agentCtx = {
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
        let set = listeners.get(ev)
        if (!set) {
          set = new Set()
          listeners.set(ev, set)
        }
        set.add(fn)
        return () => set!.delete(fn)
      },
    }

    const extractText = (msg: any): string => {
      if (Array.isArray(msg?.content)) {
        return msg.content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text || '')).join('\n')
      }
      return String(msg?.text || '')
    }

    const agent: NativeAgentHandle & { paused?: boolean; disposed?: boolean; archived?: boolean } = {
      sessionId: sid,
      get status() {
        return status as 'idle' | 'running'
      },
      ctx: agentCtx,
      session: {
        id: sid,
        header: {
          ...(cwd ? { cwd } : {}),
          meta: { ...(preset ? { agentPreset: preset } : {}) },
        },
      },
      model: {
        current: () => ({ ...currentModel }),
        select: (sel: { provider: string; model: string }) => {
          currentModel = { provider: sel.provider, model: sel.model }
        },
      },
      inject: (msg: any) => {
        injects.push({ sessionId: sid, id: msg.id, text: extractText(msg) })
      },
      followup: (msg: any) => {
        if (archivedIds.has(sid)) {
          throw new Error(`archive-admission: session "${sid}" is archived`)
        }
        const entry = { sessionId: sid, id: msg.id, text: extractText(msg), content: Array.isArray(msg?.content) ? msg.content : [] }
        followups.push(entry)
        setStatus('running')
        queueMicrotask(async () => {
          const emitStream = (frame: Record<string, unknown>) => emit('agent/assistant-stream', { frame })
          const emitText = (attemptId: string, text: string, startIdx = 0) =>
            emitStream({ type: 'chunk', attemptId, revision: 1, index: startIdx, time: Date.now(), chunk: { type: 'text-delta', text } })
          if (opts?.onFollowup) {
            await opts.onFollowup(entry, {
              sessionId: sid,
              emitStream,
              emitText,
              getAgent: () => agent,
              getTools: () => registeredTools,
            })
          } else {
            emitStream({ type: 'start', attemptId: `att-${followups.length}`, revision: 1, turn: followups.length, step: 1 })
            emitText(`att-${followups.length}`, `收到：${entry.text.slice(0, 40)}`, 0)
            emitStream({ type: 'end', attemptId: `att-${followups.length}`, revision: 1, index: 1, outcome: { kind: 'committed' } })
          }
          setStatus('idle')
        })
      },
      steer: (msg: any) => {
        if (archivedIds.has(sid)) {
          throw new Error(`archive-admission: session "${sid}" is archived`)
        }
        const entry = { sessionId: sid, id: msg.id, text: extractText(msg), content: Array.isArray(msg?.content) ? msg.content : [] }
        steers.push(entry)
      },
      cancel: () => {
        setStatus('idle')
      },
      whenIdle: async () => {
        if (status === 'idle') return
        await new Promise<void>((r) => idleResolvers.push(r))
      },
    }
    const rec = { agent, listeners, setStatus, emit }
    liveAgents.set(sid, rec)
    activeAgent = agent
    return rec
  }

  const service: NativeAgentsService = {
    create: async (createOpts) => {
      const sid = String(createOpts.sessionId || `sess-${createdSessions.length + 1}`)
      const cwd = typeof createOpts.meta?.['cwd'] === 'string' ? String(createOpts.meta['cwd']) : undefined
      const preset = typeof createOpts.meta?.['agentPreset'] === 'string' ? String(createOpts.meta['agentPreset']) : undefined
      createdSessions.push({ sessionId: sid, cwd, preset })
      const rec = makeAgent(sid, cwd, preset)
      if (typeof createOpts.setup === 'function') createOpts.setup(rec.agent.ctx!, rec.agent)
      return {
        agent: rec.agent,
        dispose: async () => {
          rec.agent.disposed = true
          liveAgents.delete(sid)
        },
      }
    },
    resume: async (resumeOpts) => {
      const sid = resumeOpts.resumeSessionId
      const existing = liveAgents.get(sid)
      if (!existing) throw new Error(`session "${sid}" not found`)
      if (typeof resumeOpts.setup === 'function') resumeOpts.setup(existing.agent.ctx!, existing.agent)
      return {
        agent: existing.agent,
        dispose: async () => {
          existing.agent.disposed = true
          liveAgents.delete(sid)
        },
      }
    },
    get: (sid: string) => liveAgents.get(sid)?.agent,
  }

  return {
    service,
    followups,
    steers,
    injects,
    createdSessions,
    registeredTools,
    liveAgents,
    archivedIds,
    getActiveAgent: () => activeAgent,
  }
}

describe('M2-G1 Real-Device Blockers & R-1/R-4 Deterministic Hardening (Items 1-7)', () => {
  it('B1 (Item 1): amadeus-router persistent user context injects ONLY lightweight artifact handles (0 inline images), while workspace_read_artifact negotiates active model modalities & contextMaxImages budget on demand', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-b1-'))
    const root = new Context()
    let bridge: any = null
    try {
      root.plugin(AmadeusOrchestrationService, { principalId: 'u-b1', personaId: 'amadeus', managedRouterPresetByPatch: true })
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
        attachment: { attachmentId: `att-${Date.now()}`, mediaType: inp.mediaType || 'image/png', bytes: 68 },
      })

      const mock = createMockNativeHarness({
        initialModel: { provider: 'prov-vl', model: 'vl-1' },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        initialSettings: { dshProvider: 'prov-vl', dshModel: 'vl-1', contextMaxImages: 1 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Push an active visual frame */
      await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: TINY_PNG, width: 640, height: 360, summary: '桌面编辑器正在跑测试' }),
      })

      /* 1a: Even with a VL-capable model, persistent followup message MUST contain ZERO inline image blocks — only lightweight artifactHandle! */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你现在看到什么？', llmConfig: { mode: 'dsh', dshProvider: 'prov-vl', dshModel: 'vl-1' } }),
      }).then((r) => r.text())

      expect(mock.followups.length).toBeGreaterThanOrEqual(1)
      const vlContent = mock.followups[0]?.content ?? []
      expect(vlContent.some((b: any) => b?.type === 'image')).toBe(false)
      const handleMatch = /handleId=(art-vis-[A-Za-z0-9_-]+)/.exec(mock.followups[0]?.text || '')
      expect(handleMatch).not.toBeNull()
      expect(mock.followups[0]?.text || '').toContain('modality=image')
      expect(mock.followups[0]?.text || '').toContain('workspace_read_artifact')

      /* 1b: On-demand workspace_read_artifact negotiates active VL model + contextMaxImages=1 budget */
      const readTool = mock.registeredTools.get('workspace_read_artifact')
      expect(readTool).toBeDefined()
      const handleId = handleMatch![1]!

      const read1 = await readTool!.execute({ handleId, representation: 'compressed' })
      expect(read1.ok).toBe(true)
      expect(read1.degraded).not.toBe(true)
      expect(read1.representationUsed).toBe('compressed')
      expect(read1.budgetMax).toBe(1)
      expect(read1.budgetUsed).toBe(1)

      /* Second image read exceeds contextMaxImages=1 -> must gracefully degrade to derived text, ZERO base64! */
      const read2 = await readTool!.execute({ handleId, representation: 'raw' })
      expect(read2.ok).toBe(true)
      expect(read2.degraded).toBe(true)
      expect(read2.downgradeReason).toBe('context-image-budget-exhausted')
      expect(read2.dataBase64).toBeUndefined()
      expect(String(read2.text || '')).toContain('桌面编辑器正在跑测试')

      /* Switch active model to text-only -> must degrade to derived text due to model modality */
      mock.getActiveAgent()!.model!.select!({ provider: 'prov-txt', model: 'text-only-1' })
      const read3 = await readTool!.execute({ handleId, representation: 'compressed' })
      expect(read3.ok).toBe(true)
      expect(read3.degraded).toBe(true)
      expect(read3.downgradeReason).toBe('model-no-image-modality')
      expect(read3.dataBase64).toBeUndefined()
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('B2 (Item 2): R-5 refuses archiving active amadeus-router session; external archive/pause/eviction triggers pre-dispatch unarchive or smooth rotation + automatic message replay', async () => {
    /* 2a: R-5 anti-archive protection in dsh-work-bridge / core-plugin */
    const archivedSet = new Set<string>()
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    untyped.provide('workspaceRegistry')
    untyped.set('workspaceRegistry', {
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
    const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
    expect(typeof amadeus.registerManagedRouterSession).toBe('function')
    amadeus.registerManagedRouterSession('amadeus-router-protected-1', 'Amadeus Router')
    const refused = await amadeus.archiveDshSession('amadeus-router-protected-1')
    expect(refused.ok).toBe(false)
    expect(refused.archived).toBe(false)
    expect(refused.code).toBe('protected-router-session')
    expect(archivedSet.has('amadeus-router-protected-1')).toBe(false)

    /* 2b: External archive where unarchive succeeds -> auto-unarchives before followup without rotating */
    const extArchived = new Set<string>()
    const mock1 = createMockNativeHarness({ archivedIds: extArchived })
    const unarchivedCalls: string[] = []
    const router1 = createNativeRouterAgent({
      agentsService: mock1.service,
      sessionId: 'amadeus-router-heal-1',
      agentPreset: 'amadeus-router',
      cwd: 'D:\\ws\\main',
      isSessionArchived: (sid) => extArchived.has(sid),
      unarchiveSession: async (sid) => {
        unarchivedCalls.push(sid)
        extArchived.delete(sid)
        return { ok: true }
      },
    })
    expect((await router1.ensureReady()).ok).toBe(true)
    /* Simulate external archiving of the live router session */
    extArchived.add(router1.sessionId)
    const f1 = await router1.followup('你好，能听到吗？')
    expect(f1.ok).toBe(true)
    expect(unarchivedCalls).toContain('amadeus-router-heal-1')
    expect(mock1.followups.some((m) => m.text.includes('你好，能听到吗？'))).toBe(true)
    router1.dispose()

    /* 2c: External archive where unarchive FAILS -> smooth rotation to fresh unarchived session with cwd + attachSession + carryover inject + auto-replay of user message! */
    const stuckArchived = new Set<string>()
    const mock2 = createMockNativeHarness({ archivedIds: stuckArchived })
    const attachedSids: string[] = []
    const rotatedSids: string[] = []
    const router2 = createNativeRouterAgent({
      agentsService: mock2.service,
      sessionId: 'amadeus-router-stuck-1',
      agentPreset: 'amadeus-router',
      resolveWorkspaceBinding: () => ({
        workspaceId: 'ws-1',
        cwd: 'D:\\ws\\main',
        attachSession: async (sid) => {
          attachedSids.push(sid)
        },
      }),
      getCarryoverSummary: () => '刚刚讨论了重构计划',
      onSessionRotated: (newSid) => rotatedSids.push(newSid),
      isSessionArchived: (sid) => stuckArchived.has(sid),
      unarchiveSession: async () => ({ ok: false }),
    })
    expect((await router2.ensureReady()).ok).toBe(true)
    stuckArchived.add(router2.sessionId)
    const f2 = await router2.followup('继续刚才的重构')
    expect(f2.ok).toBe(true)
    expect(rotatedSids.length).toBe(1)
    const newSid = rotatedSids[0]!
    expect(router2.sessionId).toBe(newSid)
    expect(newSid).not.toBe('amadeus-router-stuck-1')
    expect(attachedSids).toContain(newSid)
    expect(mock2.createdSessions.some((s) => s.sessionId === newSid && s.cwd === 'D:\\ws\\main')).toBe(true)
    expect(mock2.injects.some((i) => i.sessionId === newSid && i.text.includes('刚刚讨论了重构计划'))).toBe(true)
    expect(mock2.followups.some((m) => m.sessionId === newSid && m.text.includes('继续刚才的重构'))).toBe(true)
    router2.dispose()
    await root.fiber.dispose()
  })

  it('B3 (Item 3): amadeus-router native pause points (ask_user_question & approval/request) surface cleanly in UI/Workspace without redundant timeout layer, resolve cleanly, and continuity pulse monitors all 4 objective sources including durableWorkSummary.openWorks', async () => {
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-b3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, {
        managedRouterPresetByPatch: true,
      } as any) as any
      expect(amadeus.onRouterPauseTimeout).toBeUndefined()
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'p', model: 'm', inputModalities: ['text'], supportsImage: false }]

      const mock = createMockNativeHarness()
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.service,
        continuityPulseConfig: { stallThresholdMs: 20, userUnreachableWaitMs: 30, maxPulsesPerIncident: 3 },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Register active router session (simulating rotated session ID too) */
      const rotatedRouterSid = 'amadeus-router-main-rotated-b3'
      amadeus.registerManagedRouterSession(rotatedRouterSid, 'Amadeus Router')

      /* 3a: Router self ask_user_question is intercepted (appears in pendingUserQuestions) and resolves cleanly via answerUserQuestion */
      let sawQuestionPending = false
      const qPromise = (root as any).waterfall(
        'user-questions/request',
        {
          agent: { id: rotatedRouterSid, session: { id: rotatedRouterSid } },
          questions: [{ id: 'q1', question: '要继续部署吗？', options: [{ label: '继续' }, { label: '取消' }] }],
          wait: { callId: 'call-q-b3' },
        },
        async () => ({ answers: [], fellThrough: true }),
      )
      await new Promise((r) => setTimeout(r, 20))
      const stateMidQ = (await (await fetch(`${base}/api/state`)).json()) as any
      sawQuestionPending = Array.isArray(stateMidQ.pendingUserQuestions) &&
        stateMidQ.pendingUserQuestions.some((q: any) => q.sessionId === rotatedRouterSid && q.questionId === 'call-q-b3')
      expect(sawQuestionPending).toBe(true)

      const ansOut = await amadeus.answerUserQuestion({
        questionId: 'call-q-b3',
        answers: [{ id: 'q1', selected: ['继续'] }],
        answeredBy: 'user-ui',
      })
      expect(ansOut.ok).toBe(true)
      const qRes = await qPromise
      expect(qRes?.answers?.[0]?.selected).toEqual(['继续'])

      /* 3b: Router self approval/request is intercepted (appears in pendingApprovals) and resolves cleanly via resolvePendingApproval */
      const aPromise = (root as any).waterfall(
        'approval/request',
        {
          agent: { id: rotatedRouterSid, session: { id: rotatedRouterSid } },
          toolName: 'bash',
          callId: 'call-appr-b3',
          reason: '执行构建命令',
        },
        async () => 'unavailable',
      )
      await new Promise((r) => setTimeout(r, 20))
      const stateMidA = (await (await fetch(`${base}/api/state`)).json()) as any
      const pendingAppr = (stateMidA.pendingApprovals || []).find(
        (a: any) => a.sessionId === rotatedRouterSid && a.toolName === 'bash',
      )
      expect(pendingAppr).toBeDefined()

      const resolveOut = await amadeus.resolvePendingApproval({
        approvalId: pendingAppr.approvalId,
        decision: 'deny',
      })
      expect(resolveOut.ok).toBe(true)
      const aRes = await aPromise
      expect(aRes).toBe('rejected')

      /* 3c: Continuity pulse monitors durableWorkSummary.openWorks (blocked/host-restarted) even when dshTasks is empty! */
      const durableStore = amadeus.getDurableExecutionStore()
      durableStore.upsertWork({
        workId: 'dw-restarted-b3',
        title: '长程编译任务',
        stage: 'working',
        assignmentStatus: 'host-restarted',
        sessionId: 'sess-dw-1',
        recoveryNote: '宿主重启后等待核对继续',
      })
      const patrol = await amadeus.runWatchdogPatrol()
      const contProbe = patrol.probes.find((p: any) => p.probeId === 'execution-continuity-pulse')
      expect(contProbe).toBeDefined()
      expect(['degraded', 'recovered']).toContain(contProbe!.status)
      expect(contProbe!.recoveryCount).toBeGreaterThanOrEqual(1)
      expect(mock.followups.some((m) => m.text.includes('长程编译任务'))).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('B4 (Item 4): stopDynamicTopology keeps tracker alive until in-flight nodes settle, dispatches callback-settled to reducer.ts, and emits real quiescent ONLY after drain converges', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      let releaseNode!: () => void
      let nodeStarted!: () => void
      const nodeStartedPromise = new Promise<void>((r) => {
        nodeStarted = r
      })
      const nodeGate = new Promise<void>((r) => {
        releaseNode = r
      })
      let sawAbortSignal = false

      const textSchema = {
        type: 'object' as const,
        properties: { text: { type: 'string' as const, maxLength: 512 } },
        required: ['text'],
        additionalProperties: false as const,
      }
      const futureExp = Date.now() + 3_600_000
      const baseControl = { context: true as const, receipt: true as const, cancel: true, quiescent: true }
      const baseBudget = { maxSteps: 8, maxWallMs: 30_000, maxTokens: 4000 }

      const inDecl: ComponentDecl = {
        componentId: 'comp.b4.in',
        category: 'input-channel',
        capabilityId: 'cap.b4.in',
        version: '1.0.0',
        sourceId: 'src.b4.in',
        inputs: [],
        outputs: [
          {
            direction: 'out',
            name: 'out',
            eventType: 'b4.text',
            schema: textSchema,
            maxPayloadBytes: 1024,
            classification: 'public',
          },
        ],
        activations: ['finite'],
        control: baseControl,
        budget: baseBudget,
        expiresAt: futureExp,
        classifications: ['public'],
      }
      const procDecl: ComponentDecl = {
        componentId: 'comp.b4.proc',
        category: 'processing',
        execution: 'native',
        capabilityId: 'cap.b4.proc',
        version: '1.0.0',
        inputs: [
          {
            direction: 'in',
            name: 'in',
            eventType: 'b4.text',
            schema: textSchema,
            maxPayloadBytes: 1024,
            classification: 'public',
            required: true,
            purpose: 'consume',
          },
        ],
        outputs: [
          {
            direction: 'out',
            name: 'out',
            eventType: 'b4.text',
            schema: textSchema,
            maxPayloadBytes: 1024,
            classification: 'public',
          },
        ],
        activations: ['finite'],
        control: baseControl,
        budget: baseBudget,
        expiresAt: futureExp,
        classifications: ['public'],
      }
      const outDecl: ComponentDecl = {
        componentId: 'comp.b4.out',
        category: 'output-channel',
        capabilityId: 'cap.b4.out',
        version: '1.0.0',
        audienceScope: 'b4-out',
        inputs: [
          {
            direction: 'in',
            name: 'in',
            eventType: 'b4.text',
            schema: textSchema,
            maxPayloadBytes: 1024,
            classification: 'public',
            required: true,
            purpose: 'consume',
          },
        ],
        outputs: [],
        activations: ['finite'],
        control: baseControl,
        budget: baseBudget,
        expiresAt: futureExp,
        classifications: ['public'],
      }
      amadeus.registerSource({
        sourceId: 'src.b4.in',
        version: '1.0.0',
        eventType: 'b4.text',
        schema: textSchema,
        classification: 'public',
        maxPayloadBytes: 1024,
        expiresAt: futureExp,
        delivery: { kind: 'event' },
      })
      amadeus.registerComponent(inDecl, () => ({ out: { text: 'go' } }))
      amadeus.registerComponent(procDecl, async (_inputs: any, exec: any) => {
        exec.signal.addEventListener('abort', () => {
          sawAbortSignal = true
        })
        nodeStarted()
        await nodeGate
        return { out: { text: 'late-result' } }
      })
      amadeus.registerComponent(outDecl, () => ({ delivered: true }))

      const sub = await amadeus.submitDynamicTopology({
        goal: 'run b4 slow pipeline',
        topologyId: 'topo-b4-drain',
        preferredInputCapabilityId: 'cap.b4.in',
        requiredCapabilities: ['cap.b4.proc'],
        preferredOutputCapabilityId: 'cap.b4.out',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
      })
      expect(sub.ok).toBe(true)

      const execPromise = amadeus.executeMountedTopology('topo-b4-drain', { text: 'hello' })
      await nodeStartedPromise

      /* Stop while proc node is STILL in-flight! */
      const stopRes = amadeus.stopDynamicTopology({
        topologyId: 'topo-b4-drain',
        actor: 'human',
        reason: 'b4-cancel-inflight',
      })
      expect(stopRes.ok).toBe(true)
      expect(sawAbortSignal).toBe(true)
      /* MUST NOT forge quiescent while node is still in-flight! */
      expect(stopRes.drained).toBe(false)
      expect(stopRes.receipts.map((r: any) => r.state)).toEqual(['receive', 'control-applied'])
      expect(stopRes.drainPromise).toBeDefined()

      /* Now let the in-flight node settle -> callback-settled must drive reducer to cancelled + real quiescent! */
      releaseNode()
      const [drainRes, execRes] = await Promise.all([stopRes.drainPromise, execPromise])
      expect(drainRes.settled).toBe(true)
      expect(drainRes.remainingInFlight).toBe(0)
      expect(drainRes.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)

      expect(execRes.aborted).toBe(true)
      expect(execRes.runState.status).toBe('cancelled')
      expect(execRes.runState.inFlightCount).toBe(0)
      expect(execRes.runState.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('B5 (Item 5): dsh-work-bridge cancelDshSession and cancelDshTask NEVER fabricate control-applied/quiescent when host cancel throws, rejects, or is unsupported', async () => {
    const ws = createGlobalWorkspace({ principalId: 'u-b5', personaId: 'amadeus', initialGeneration: 1, nowMs: 1000 })

    /* Case 1: sessionController.cancel throws -> ok: false, rejected receipt ONLY (zero control-applied/quiescent) */
    const throwingCtx = {
      get: (n: string) => {
        if (n === 'sessionController') {
          return {
            create: async () => ({ sessionId: 'sess-b5-throw' }),
            prompt: async () => ({ accepted: true }),
            cancel: () => {
              throw new Error('IPC socket closed')
            },
          }
        }
        return undefined
      },
    } as unknown as Context
    const brThrow = createDshWorkBridge({ ctx: throwingCtx, workspace: ws, principalId: 'u-b5', getGeneration: () => 1 })
    const dispThrow = await brThrow.dispatchDshTask({ title: 'T1', prompt: 'run' })
    expect(dispThrow.ok).toBe(true)
    const cancelTaskThrow = brThrow.cancelDshTask(dispThrow.ok ? dispThrow.value.taskId : '')
    expect(cancelTaskThrow.ok).toBe(false)
    expect(cancelTaskThrow.receipts.some((r) => r.state === 'control-applied')).toBe(false)
    expect(cancelTaskThrow.receipts.some((r) => r.state === 'quiescent')).toBe(false)
    expect(cancelTaskThrow.receipts.some((r) => r.state === 'receive' && r.disposition === 'rejected')).toBe(true)

    const cancelSessThrow = brThrow.cancelDshSession('sess-b5-throw', 'user-stop')
    expect(cancelSessThrow.ok).toBe(false)
    expect(cancelSessThrow.hostCancelled).toBe(false)
    expect(cancelSessThrow.receipts.some((r) => r.state === 'control-applied')).toBe(false)
    expect(cancelSessThrow.receipts.some((r) => r.state === 'quiescent')).toBe(false)
    expect(cancelSessThrow.receipts.some((r) => r.state === 'receive' && r.disposition === 'rejected')).toBe(true)
    brThrow.dispose()

    /* Case 2: sessionController.cancel returns { accepted: false } while agent is running -> ok: false, rejected ONLY */
    const rejectingCtx = {
      get: (n: string) => {
        if (n === 'sessionController') {
          return {
            cancel: () => ({ accepted: false, error: 'cancel-denied' }),
          }
        }
        if (n === 'agents') {
          return {
            get: () => ({ id: 'sess-b5-rej', status: 'running' }),
          }
        }
        return undefined
      },
    } as unknown as Context
    const brRej = createDshWorkBridge({ ctx: rejectingCtx, workspace: ws, principalId: 'u-b5', getGeneration: () => 1 })
    const cancelSessRej = brRej.cancelDshSession('sess-b5-rej', 'user-stop')
    expect(cancelSessRej.ok).toBe(false)
    expect(cancelSessRej.receipts.some((r) => r.state === 'control-applied')).toBe(false)
    expect(cancelSessRej.receipts.some((r) => r.state === 'quiescent')).toBe(false)
    brRej.dispose()

    /* Case 3: verified genuinely idle agent with no error -> ok: true + dsh-session-already-idle + quiescent */
    const idleCtx = {
      get: (n: string) => {
        if (n === 'agents') {
          return {
            get: () => ({ id: 'sess-b5-idle', status: 'idle' }),
          }
        }
        return undefined
      },
    } as unknown as Context
    const brIdle = createDshWorkBridge({ ctx: idleCtx, workspace: ws, principalId: 'u-b5', getGeneration: () => 1 })
    const cancelSessIdle = brIdle.cancelDshSession('sess-b5-idle', 'user-stop')
    expect(cancelSessIdle.ok).toBe(true)
    expect(cancelSessIdle.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(cancelSessIdle.receipts.find((r) => r.state === 'control-applied')?.reason).toBe('dsh-session-already-idle')
    brIdle.dispose()
    ws.dispose()
  })

  it('B6 (Item 6): dsh-native-node cancelAndDrain awaits async cancel, reports unsupported when missing, rejects honestly on throw/false, and emits quiescent only after drain completes', async () => {
    const emptyCtx = { get: () => undefined } as unknown as Context

    /* 6a: Neither cancelSession nor sessionController.cancel -> unsupported */
    const nUnsupported = createDshSessionNode({ ctx: emptyCtx, sessionId: 'sess-b6-u' })
    const resU = await nUnsupported.node.control({ action: 'cancelAndDrain', requestMessageId: 'req-b6-u' })
    expect(resU.ok).toBe(false)
    expect(resU.receipts.map((r) => r.state)).toEqual(['unsupported'])
    nUnsupported.dispose()

    /* 6b: Async cancelSession rejects -> ok: false, rejected ONLY (no control-applied, no quiescent) */
    const nThrow = createDshSessionNode({
      ctx: emptyCtx,
      sessionId: 'sess-b6-t',
      cancelSession: async () => {
        throw new Error('host-cancel-boom')
      },
    })
    const resT = await nThrow.node.control({ action: 'cancelAndDrain', requestMessageId: 'req-b6-t' })
    expect(resT.ok).toBe(false)
    expect(resT.receipts.some((r) => r.state === 'control-applied')).toBe(false)
    expect(resT.receipts.some((r) => r.state === 'quiescent')).toBe(false)
    expect(resT.receipts.some((r) => r.state === 'receive' && r.disposition === 'rejected')).toBe(true)
    nThrow.dispose()

    /* 6c: Async cancelSession returns { ok: false } -> ok: false, rejected ONLY */
    const nFalse = createDshSessionNode({
      ctx: emptyCtx,
      sessionId: 'sess-b6-f',
      cancelSession: async () => ({ ok: false, error: 'denied' }),
    })
    const resF = await nFalse.node.control({ action: 'cancelAndDrain', requestMessageId: 'req-b6-f' })
    expect(resF.ok).toBe(false)
    expect(resF.receipts.some((r) => r.state === 'control-applied')).toBe(false)
    expect(resF.receipts.some((r) => r.state === 'quiescent')).toBe(false)
    nFalse.dispose()

    /* 6d: Async cancelSession succeeds and waits for drain -> returns true with 3-state receipts only AFTER async drain settles */
    let drainFinished = false
    const nOk = createDshSessionNode({
      ctx: emptyCtx,
      sessionId: 'sess-b6-ok',
      cancelSession: async () => {
        await new Promise((r) => setTimeout(r, 25))
        drainFinished = true
        return { ok: true }
      },
    })
    const resOk = await nOk.node.control({ action: 'cancelAndDrain', requestMessageId: 'req-b6-ok' })
    expect(drainFinished).toBe(true)
    expect(resOk.ok).toBe(true)
    expect(resOk.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    nOk.dispose()
  })

  it('B7 (Item 7): dsh-work-bridge fallback poll processes >12 queued events oldest-first in bounded batches without dropping any seq, and reports cursor-gap on upstream pruning', async () => {
    const ws = createGlobalWorkspace({ principalId: 'u-b7', personaId: 'amadeus', initialGeneration: 1, nowMs: 1000 })
    let upstreamEvents: Array<Record<string, unknown>> = [
      { seq: 10, type: 'assistant/message', time: 1000, data: { message: { content: [{ type: 'text', text: 'baseline-10' }] } } },
    ]
    const pollCtx = {
      get: (n: string) => {
        if (n === 'sessionQuery') {
          return {
            observeSession: async () => ({ events: upstreamEvents }),
          }
        }
        return undefined
      },
    } as unknown as Context

    const bridge = createDshWorkBridge({ ctx: pollCtx, workspace: ws, principalId: 'u-b7', getGeneration: () => 1 }) as any
    const receivedSeqs: number[] = []
    const receivedKinds: string[] = []
    bridge.onSessionContentEvent((ev: any) => {
      receivedKinds.push(ev.eventKind)
      if (typeof ev.seq === 'number' && ev.eventKind !== 'cursor-gap') receivedSeqs.push(ev.seq)
    })

    const attached = bridge.attachSessionRealtimeWatch('sess-b7')
    expect(attached.ok).toBe(true)
    expect(typeof bridge.pollWatchedSessionsDeltaOnce).toBe('function')

    /* Prime baseline at seq 10 */
    await bridge.pollWatchedSessionsDeltaOnce()
    expect(receivedSeqs).toEqual([])

    /* Enqueue 80 new events (seq 11..90) — strictly more than both 12 and 64! */
    upstreamEvents = [
      ...upstreamEvents,
      ...Array.from({ length: 80 }, (_, idx) => {
        const seq = 11 + idx
        return {
          seq,
          type: 'assistant/message',
          time: 1000 + seq,
          data: { message: { content: [{ type: 'text', text: `msg-${seq}` }] } },
        }
      }),
    ]

    /* Poll #1: must process oldest 64 events (11..74), NEVER .slice(-12) = 79..90! */
    await bridge.pollWatchedSessionsDeltaOnce()
    expect(receivedSeqs.length).toBe(64)
    expect(receivedSeqs[0]).toBe(11)
    expect(receivedSeqs[receivedSeqs.length - 1]).toBe(74)

    /* Poll #2: must process remaining 16 events (75..90) with ZERO gaps! */
    await bridge.pollWatchedSessionsDeltaOnce()
    expect(receivedSeqs.length).toBe(80)
    expect(receivedSeqs[64]).toBe(75)
    expect(receivedSeqs[79]).toBe(90)

    /* Poll #3: upstream pruned seq 91..119 and now starts at seq 120 -> MUST record & emit cursor-gap! */
    upstreamEvents = [
      { seq: 120, type: 'assistant/message', time: 2000, data: { message: { content: [{ type: 'text', text: 'msg-120' }] } } },
      { seq: 121, type: 'assistant/message', time: 2001, data: { message: { content: [{ type: 'text', text: 'msg-121' }] } } },
    ]
    await bridge.pollWatchedSessionsDeltaOnce()
    const gaps = typeof bridge.listSessionCursorGaps === 'function' ? bridge.listSessionCursorGaps() : []
    expect(gaps.length).toBeGreaterThanOrEqual(1)
    expect(gaps[0]).toMatchObject({
      sessionId: 'sess-b7',
      expectedNextSeq: 91,
      earliestAvailableSeq: 120,
      missedCount: 29,
    })
    expect(receivedKinds).toContain('cursor-gap')
    expect(receivedSeqs.slice(-2)).toEqual([120, 121])

    bridge.dispose()
    ws.dispose()
  })
})
