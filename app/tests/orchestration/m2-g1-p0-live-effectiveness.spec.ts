import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { createNativeRouterAgent } from '../../src/orchestration/native-router-agent.ts'

const STUDIO_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>/studio-bridge.js'

/**
 * Faithful mock of DSH 0.3.0-rc.1 `dsh-agent` + `dsh-tools` + `dsh-system-prompt` scopeTarget waterfall.
 */
function createLiveDshHostMock(opts?: {
  existingLiveSessionId?: string
  existingLiveTools?: string[]
  existingLiveMountError?: string | null
  createMountError?: string | null
  cuaPromptLength?: number
}) {
  const existingSid = opts?.existingLiveSessionId ?? 'amadeus-router-main'
  const existingTools = opts?.existingLiveTools ?? ['pwsh', 'read', 'write', 'apply_patch', 'subagent', 'workflow']
  const cuaText = 'C'.repeat(opts?.cuaPromptLength ?? 17_701)

  const liveAgents = new Map<string, any>()
  const createdSessions: string[] = []
  const followups: Array<{ sessionId: string; text: string }> = []
  const registeredToolsBySession = new Map<string, Map<string, any>>()
  const restrictedDenyBySession = new Map<string, Set<string>>()
  const composedPresetByCtx = new WeakMap<object, string>()
  const agentListeners = new Map<string, Map<string, Array<(...args: any[]) => any>>>()

  const makeAgent = (sid: string, initialTools: string[], presetName?: string) => {
    const toolMap = new Map<string, any>()
    for (const t of initialTools) {
      toolMap.set(t, { name: t, description: `mock ${t}`, execute: async () => ({ ok: true }) })
    }
    registeredToolsBySession.set(sid, toolMap)
    const denySet = new Set<string>()
    restrictedDenyBySession.set(sid, denySet)
    const listeners = new Map<string, Array<(...args: any[]) => any>>()
    agentListeners.set(sid, listeners)

    const toolsSvc = {
      register(def: any) {
        toolMap.set(def.name, def)
        return () => toolMap.delete(def.name)
      },
      getAll() {
        return [...toolMap.values()].filter((t) => !denySet.has(t.name))
      },
      names() {
        const visible = [...toolMap.keys()].filter((n) => !denySet.has(n))
        return { restrictable: new Set(visible), known: new Set(visible) }
      },
      schemas() {
        return [...toolMap.values()].filter((t) => !denySet.has(t.name)).map((t) => ({ name: t.name }))
      },
      restrict(rule: { deny?: string[]; allow?: string[] }) {
        for (const d of rule?.deny ?? []) denySet.add(d)
        return () => {
          for (const d of rule?.deny ?? []) denySet.delete(d)
        }
      },
    }

    const promptSections: any[] = []
    const systemPromptSvc = {
      section(sec: any) {
        promptSections.push(sec)
        return () => {
          const i = promptSections.indexOf(sec)
          if (i >= 0) promptSections.splice(i, 1)
        }
      },
      listSections: () => [...promptSections],
    }

    const agentCtx: any = {
      get(name: string) {
        if (name === 'tools') return toolsSvc
        if (name === 'systemPrompt') return systemPromptSvc
        if (name === 'agentPresets') return agentPresetsSvc
        return undefined
      },
      on(ev: string, fn: (...args: any[]) => any) {
        const arr = listeners.get(ev) ?? []
        arr.push(fn)
        listeners.set(ev, arr)
        return () => {
          const idx = arr.indexOf(fn)
          if (idx >= 0) arr.splice(idx, 1)
        }
      },
    }
    if (presetName) {
      composedPresetByCtx.set(agentCtx, presetName)
    }

    const handle: any = {
      id: sid,
      sessionId: sid,
      status: 'idle',
      ctx: agentCtx,
      session: { id: sid, header: { id: sid, cwd: '<LOCAL_TOOLS_DIR>', meta: { agentPreset: presetName } } },
      inject() {},
      followup(msg: any) {
        const text = (msg?.content ?? []).map((b: any) => b?.text || '').join('')
        followups.push({ sessionId: sid, text })
      },
      steer(msg: any) {
        const text = (msg?.content ?? []).map((b: any) => b?.text || '').join('')
        followups.push({ sessionId: sid, text })
      },
      cancel() {},
      async whenIdle() {},
    }
    liveAgents.set(sid, handle)
    return handle
  }

  let mountAttempts = 0
  const agentPresetsSvc = {
    composedPreset(agentCtx: any) {
      return agentCtx ? composedPresetByCtx.get(agentCtx) : undefined
    },
    async mount(agentCtx: any, presetId: string) {
      mountAttempts += 1
      const existing = liveAgents.get(existingSid)
      if (existing && existing.ctx === agentCtx && opts?.existingLiveMountError) {
        throw new Error(opts.existingLiveMountError)
      }
      if ((!existing || existing.ctx !== agentCtx) && opts?.createMountError) {
        throw new Error(opts.createMountError)
      }
      composedPresetByCtx.set(agentCtx, presetId)
      return { id: presetId }
    },
  }

  if (opts?.existingLiveSessionId !== '') {
    makeAgent(existingSid, existingTools, undefined)
  }

  const agentsService = {
    get(sid: string) {
      return liveAgents.get(sid)
    },
    async resume() {
      throw new Error('resume disabled in mock')
    },
    async create(createOpts: any) {
      const sid = String(createOpts.sessionId)
      createdSessions.push(sid)
      const handle = makeAgent(sid, ['session_query', 'skill', 'goal', 'jobs'], undefined)
      if (typeof createOpts.setup === 'function') {
        await createOpts.setup(handle.ctx, handle)
      }
      return { agent: handle, dispose: () => liveAgents.delete(sid) }
    },
  }

  /**
   * Simulates DSH 0.3.0-rc.1 `dsh-system-prompt/lib/index.js` `assemble()` + `scopeTarget(this, scope)`:
   * Dispatches `system-prompt/assemble` waterfall across root listeners (unscoped) + scoped agentCtx listeners!
   */
  const simulateSystemPromptAssemble = async (
    rootListeners: Array<(...args: any[]) => any>,
    targetAgent: { id: string; sessionId?: string; ctx?: any },
    includeScopedListeners = false,
  ) => {
    const initialAssembly = {
      sections: [
        { name: 'core:identity', order: 10, text: 'DSH core identity' },
        { name: 'computer-use:dsh-cua', order: 500, text: cuaText },
        { name: 'amadeus/persona-and-rules', order: 9995, text: 'Amadeus persona' },
      ],
    }
    const context = {
      agent: targetAgent,
      session: { id: targetAgent.id },
      scope: targetAgent,
    }
    const scopedListeners = includeScopedListeners ? (agentListeners.get(targetAgent.id)?.get('system-prompt/assemble') ?? []) : []
    const chain = [...rootListeners, ...scopedListeners]
    let idx = 0
    const invokeNext = async (acc: any): Promise<any> => {
      if (idx >= chain.length) return acc
      const fn = chain[idx++]!
      return await fn(acc, context, () => invokeNext(acc))
    }
    return await invokeNext(initialAssembly)
  }

  return {
    agentsService,
    agentPresetsSvc,
    liveAgents,
    createdSessions,
    followups,
    registeredToolsBySession,
    restrictedDenyBySession,
    getMountAttempts: () => mountAttempts,
    simulateSystemPromptAssemble,
    makeAgent,
  }
}

describe('M2-G1 P0 Live Effectiveness (Slim Preset Rotation, Scoped CUA Strip, Full Session Discovery & Continuity Cleanup)', () => {
  it('LE-1: polluted existingLive carrying cordis coding tools (pwsh/write/subagent) or mount failure forces clean rotation and exposes live diagnostics', async () => {
    /* Case A: existingLive has polluted coding tools (pwsh/write/apply_patch/subagent/workflow) even without header.agentPreset mismatch */
    const mockA = createLiveDshHostMock({
      existingLiveSessionId: 'amadeus-router-main',
      existingLiveTools: ['pwsh', 'read', 'write', 'apply_patch', 'subagent', 'workflow'],
      existingLiveMountError: 'dsh-scope: scope key is already bound to a parent',
    })
    const routerA = createNativeRouterAgent({
      agentsService: mockA.agentsService as any,
      resolveAgentPresets: () => mockA.agentPresetsSvc as any,
      sessionId: 'amadeus-router-main',
      agentPreset: 'amadeus-router',
      cwd: '<LOCAL_TOOLS_DIR>',
      tools: [
        {
          name: 'session_list',
          description: 'list sessions',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    })
    const readyA = await routerA.ensureReady()
    expect(readyA.ok).toBe(true)
    expect(readyA.resumed).toBe(false)
    expect(readyA.sessionId).not.toBe('amadeus-router-main')
    expect(mockA.createdSessions.length).toBe(1)
    expect(mockA.createdSessions[0]).toBe(readyA.sessionId)

    const statusA = routerA.getStatus() as any
    expect(statusA.sessionId).toBe(readyA.sessionId)
    expect(statusA.presetMountError).toBeNull()
    expect(statusA.composedPresetId).toBe('amadeus-router')
    expect(statusA.activeToolCount).toBeGreaterThanOrEqual(1)
    expect(statusA.pollutedToolsDetected).toEqual([])
    expect(String(statusA.lastRotationReason || '')).toMatch(/polluted-coding-tools|preset-mount-failed/)
    expect(typeof statusA.strippedCuaPrompt).toBe('boolean')
    expect(typeof statusA.strippedCuaPromptCount).toBe('number')
    expect(Array.isArray(statusA.systemSectionNames)).toBe(true)
    routerA.dispose()

    /* Case B: mountPresetOnAgentCtx failure on fresh session is NEVER silently swallowed; surfaced in presetMountError */
    const mockB = createLiveDshHostMock({
      existingLiveSessionId: '',
      createMountError: 'preset "amadeus-router" missing from registry',
    })
    const routerB = createNativeRouterAgent({
      agentsService: mockB.agentsService as any,
      resolveAgentPresets: () => mockB.agentPresetsSvc as any,
      sessionId: 'amadeus-router-fresh',
      agentPreset: 'amadeus-router',
      cwd: '<LOCAL_TOOLS_DIR>',
      tools: [],
    })
    await routerB.ensureReady()
    const statusB = routerB.getStatus() as any
    expect(statusB.presetMountError).toContain('preset "amadeus-router" missing from registry')
    routerB.dispose()
  })

  it('LE-2: real dsh-system-prompt scopeTarget dispatch strips 17.7KB computer-use:dsh-cua ONLY for amadeus-router, preserves worker CUA, and surfaces counts in /api/state.nativeRouter', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-le2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const rootAssembleListeners: Array<(...args: any[]) => any> = []
      const origOn = root.on.bind(root)
      ;(root as any).on = (ev: string, fn: any, ...rest: any[]) => {
        if (ev === 'system-prompt/assemble') {
          rootAssembleListeners.push(fn)
          return () => {
            const i = rootAssembleListeners.indexOf(fn)
            if (i >= 0) rootAssembleListeners.splice(i, 1)
          }
        }
        return (origOn as any)(ev, fn, ...rest)
      }

      const mock = createLiveDshHostMock({ existingLiveSessionId: '' })
      ;(root as any).provide?.('agentPresets')
      ;(root as any).set?.('agentPresets', mock.agentPresetsSvc)

      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Wake nativeRouter via real /api/chat/stream request */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      }).then((r) => r.text())
      const routerSid = bridge.getNativeRouterStatus().sessionId
      expect(routerSid).toBeTruthy()

      /* Dispatch through ONLY root listeners (simulating DSH scopeTarget where agentCtx scope differs from root service scope). */
      const routerAssembled = await mock.simulateSystemPromptAssemble(rootAssembleListeners, {
        id: routerSid,
        sessionId: routerSid,
      })
      const routerSectionNames = routerAssembled.sections.map((s: any) => s.name)
      expect(routerSectionNames).not.toContain('computer-use:dsh-cua')
      expect(routerSectionNames).toContain('amadeus/persona-and-rules')

      /* Ordinary non-router worker session MUST keep computer-use:dsh-cua untouched! */
      const workerAssembled = await mock.simulateSystemPromptAssemble(rootAssembleListeners, {
        id: 'session-worker-cua-1',
        sessionId: 'session-worker-cua-1',
      })
      const workerSectionNames = workerAssembled.sections.map((s: any) => s.name)
      expect(workerSectionNames).toContain('computer-use:dsh-cua')

      /* /api/state.nativeRouter MUST expose live verified strip counts & section names! */
      const stateRes = await fetch(`${base}/api/state`)
      const stateJson = (await stateRes.json()) as any
      expect(stateJson.nativeRouter.strippedCuaPrompt).toBe(true)
      expect(stateJson.nativeRouter.strippedCuaPromptCount).toBeGreaterThanOrEqual(1)
      expect(stateJson.nativeRouter.systemSectionNames).toContain('amadeus/persona-and-rules')
      expect(stateJson.nativeRouter.systemSectionNames).not.toContain('computer-use:dsh-cua')
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('LE-3: with 35+ ordinary workspace sessions, session_list finds MC JAVA服务器 within allowedWorkspaceIds, and worker_steer/worker_observe route by title directly', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-le3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const targetSid = 'session-2b6713cc-d400-4d5b-96cc-d778b1ca2d8a'
      const dailySessions: any[] = []
      const nowBase = Date.now()
      for (let i = 0; i < 34; i += 1) {
        dailySessions.push({
          sessionId: `session-daily-${String(i).padStart(2, '0')}`,
          cwd: '<LOCAL_TOOLS_DIR>',
          running: false,
          blank: false,
          updatedAt: nowBase - i * 1000,
          projections: { values: { sessionTitle: `日常会话 #${i}` } },
        })
      }
      /* Put MC JAVA服务器 at index 34 (beyond old 10 & 30 truncation caps!) */
      dailySessions.push({
        sessionId: targetSid,
        cwd: '<LOCAL_TOOLS_DIR>',
        running: false,
        blank: false,
        updatedAt: nowBase - 50_000,
        projections: { values: { sessionTitle: 'MC JAVA服务器' } },
      })
      /* Unauthorized workspace sessions (must be fenced out by R-5 allowedWorkspaceIds) */
      const secretSessions = [
        {
          sessionId: 'session-secret-01',
          cwd: 'D:\\private-vault',
          running: false,
          blank: false,
          updatedAt: nowBase + 5000,
          projections: { values: { sessionTitle: '私密密钥库' } },
        },
      ]
      const allRawItems = [...secretSessions, ...dailySessions]

      const steeredCalls: Array<{ sessionId: string; text: string }> = []
      const observedSessionIds: string[] = []
      const wsRegistry = {
        list: () => [
          {
            id: 'ws-daily',
            title: 'dongshen daily life',
            path: '<LOCAL_TOOLS_DIR>',
            sessionIds: dailySessions.map((s) => s.sessionId),
            attachSession: async () => {},
          },
          {
            id: 'ws-secret',
            title: 'private-vault',
            path: 'D:\\private-vault',
            sessionIds: secretSessions.map((s) => s.sessionId),
            attachSession: async () => {},
          },
        ],
      }
      const sessionController = {
        list: async () => ({ items: allRawItems }),
        create: async () => ({ sessionId: 'session-created-fallback' }),
        inspect: async (sid: string) => ({ sessionId: sid, seq: 2 }),
        page: async (req: any) => {
          const sid = String(req?.address?.sessionId || '')
          observedSessionIds.push(sid)
          return {
            hasMore: false,
            records: [
              { seq: 1, event: { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '启动 MC 服务器' }] } } },
              { seq: 2, event: { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: 'Paper 1.21.4 服务器监听在 25565 端口' }] } } },
            ],
          }
        },
        prompt: async (req: any) => {
          const sid = String(req?.sessionId || '')
          const txt = (req?.content ?? []).map((b: any) => b?.text || '').join('')
          steeredCalls.push({ sessionId: sid, text: txt })
          return { ok: true, sessionId: sid }
        },
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            sessionId: sid,
            status: 'idle',
            session: {
              deriveMessages: () => [
                { role: 'assistant', content: [{ type: 'text', text: '当前在线 2 人，TPS 20.0' }] },
              ],
            },
            whenIdle: async () => {},
          },
        }),
      }
      ;(root as any).provide?.('workspaceRegistry')
      ;(root as any).set?.('workspaceRegistry', wsRegistry)
      ;(root as any).provide?.('sessionController')
      ;(root as any).set?.('sessionController', sessionController)

      const mock = createLiveDshHostMock({ existingLiveSessionId: '' })
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any

      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.agentsService,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Enforce R-5 allowedWorkspaceIds = ['ws-daily'] */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowedWorkspaceIds: ['ws-daily'], defaultWorkspaceId: 'ws-daily' }),
      })

      /* Wake nativeRouter via real /api/chat/stream so all nativeRouterTools register on live agentCtx */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '查看工作区会话' }),
      }).then((r) => r.text())
      const routerSid = bridge.getNativeRouterStatus().sessionId
      const routerTools = mock.registeredToolsBySession.get(routerSid)!
      expect(routerTools).toBeDefined()

      /* 1. session_list tool MUST exist, find MC JAVA服务器 at index 34, and exclude ws-secret (R-5) */
      const sessionListTool = routerTools.get('session_list')
      expect(sessionListTool).toBeDefined()
      const mcRes = await sessionListTool.execute({ query: 'MC JAVA服务器' }, {})
      expect(mcRes.ok).toBe(true)
      expect(mcRes.sessions.some((s: any) => s.sessionId === targetSid && s.title === 'MC JAVA服务器')).toBe(true)

      const allAllowedRes = await sessionListTool.execute({ limit: 100 }, {})
      expect(allAllowedRes.ok).toBe(true)
      expect(allAllowedRes.sessions.length).toBeGreaterThanOrEqual(35)
      expect(allAllowedRes.sessions.some((s: any) => s.sessionId === 'session-secret-01')).toBe(false)

      /* 2. worker_steer({ title: 'MC JAVA服务器', prompt }) MUST resolve & steer targetSid directly without sessionId */
      const workerSteerTool = routerTools.get('worker_steer')
      expect(workerSteerTool).toBeDefined()
      const steerRes = await workerSteerTool.execute(
        { title: 'MC JAVA服务器', prompt: '查看当前在线玩家和 TPS' },
        {},
      )
      expect(steerRes.ok).toBe(true)
      expect(steerRes.sessionId).toBe(targetSid)
      expect(steeredCalls.some((c) => c.sessionId === targetSid)).toBe(true)

      /* 3. worker_observe({ title: 'MC JAVA服务器' }) MUST resolve & observe targetSid directly without sessionId */
      const workerObserveTool = routerTools.get('worker_observe')
      expect(workerObserveTool).toBeDefined()
      const obsRes = await workerObserveTool.execute({ title: 'MC JAVA服务器' }, {})
      expect(obsRes.ok).toBe(true)
      expect(obsRes.sessionId).toBe(targetSid)
      expect(observedSessionIds).toContain(targetSid)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('LE-4: archived session old host-restarted work, router-turn-* failed records, and stale/exhausted incidents auto-settle and stop continuity pulse spam, restoring healthy watchdogHealth', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-le4-'))
    const durablePath = join(tmpDir, 'durable.json')
    const root = new Context()
    let bridge: any = null
    try {
      const archivedSid = 'session-b8cd8995-archived-cua'
      const archivedStore = new Set<string>([archivedSid])
      const wsRegistry = {
        list: () => [],
        get archivedSessionIds() {
          return [...archivedStore]
        },
        archiveSession: async (sid: string) => {
          archivedStore.add(sid)
        },
        unarchiveSession: async (sid: string) => {
          archivedStore.delete(sid)
        },
      }
      ;(root as any).provide?.('workspaceRegistry')
      ;(root as any).set?.('workspaceRegistry', wsRegistry)

      const mock = createLiveDshHostMock({ existingLiveSessionId: '' })
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mock.agentsService,
        continuityPulseConfig: {
          stallThresholdMs: 20,
          userUnreachableWaitMs: 20,
          maxPulsesPerIncident: 2,
          staleHostRestartedMs: 2 * 3_600_000,
        },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: durablePath,
      })

      const durableStore = amadeus.getDurableExecutionStore()
      const nowMs = Date.now()

      /* Seed 1: Boot reconciliation MUST auto-clean archived-session zombie & router-turn-* foreground failure on disk */
      durableStore.upsertWork({
        workId: 'dw-archived-cua-boot',
        title: '修复 CUA 历史已归档任务',
        stage: 'working',
        assignmentStatus: 'host-restarted',
        sessionId: archivedSid,
        recoveryNote: '旧重启残留',
        createdAt: nowMs - 10_000,
        updatedAt: nowMs - 5_000,
      })
      durableStore.upsertWork({
        workId: 'router-turn-utt-old-boot',
        title: 'Amadeus 会话：你好',
        stage: 'failed',
        assignmentStatus: 'ended',
        sessionId: bridge.getNativeRouterStatus().sessionId,
        lastError: 'transient 429',
        createdAt: nowMs - 8_000,
        updatedAt: nowMs - 4_000,
      })

      const bootRec = await bridge.reconcileDurableWorkOnBoot({ nowMs })
      expect(bootRec.archivedCleaned).toContain('dw-archived-cua-boot')
      expect(bootRec.staleCleaned).toContain('router-turn-utt-old-boot')
      expect(durableStore.getWork('dw-archived-cua-boot')?.stage).toBe('cancelled')
      expect(durableStore.getWork('router-turn-utt-old-boot')?.stage).toBe('cancelled')
      const persistedRaw = JSON.parse(readFileSync(durablePath, 'utf8'))
      const persistedArch = persistedRaw.works.find((w: any) => w.workId === 'dw-archived-cua-boot')
      expect(persistedArch.stage).toBe('cancelled')

      /* Seed 2: Runtime continuity pulse + Watchdog MUST ignore & settle archived/router-turn/stale (>2h) works with ZERO pulses! */
      durableStore.upsertWork({
        workId: 'dw-archived-live',
        title: '归档会话残留任务',
        stage: 'working',
        assignmentStatus: 'host-restarted',
        sessionId: archivedSid,
        createdAt: nowMs - 60_000,
        updatedAt: nowMs - 30_000,
      })
      durableStore.upsertWork({
        workId: 'router-turn-utt-live-fail',
        title: 'Amadeus 会话：单轮失败',
        stage: 'failed',
        assignmentStatus: 'ended',
        sessionId: bridge.getNativeRouterStatus().sessionId,
        lastError: 'timeout',
        createdAt: nowMs - 30_000,
        updatedAt: nowMs - 10_000,
      })
      durableStore.upsertWork({
        workId: 'dw-stale-restarted-3h',
        title: '三小时前的超时重启任务',
        stage: 'working',
        assignmentStatus: 'host-restarted',
        sessionId: 'sess-unarchived-stale-3h',
        createdAt: nowMs - 4 * 3_600_000,
        updatedAt: nowMs - 3 * 3_600_000,
      })

      const patrol1 = await amadeus.runWatchdogPatrol()
      const contProbe1 = patrol1.probes.find((p: any) => p.probeId === 'execution-continuity-pulse')
      expect(contProbe1).toBeDefined()
      expect(contProbe1!.status).toBe('healthy')
      expect(patrol1.ok).toBe(true)
      expect(mock.followups.length).toBe(0)
      expect(durableStore.getWork('dw-archived-live')?.stage).toBe('cancelled')
      expect(durableStore.getWork('dw-stale-restarted-3h')?.stage).toBe('waiting')
      expect(durableStore.getWork('dw-stale-restarted-3h')?.assignmentStatus).toBe('ended')

      /* Seed 3: Active incident reaches maxPulsesPerIncident=2 -> enters quiet paused state & Watchdog recovers to ok:true! */
      durableStore.upsertWork({
        workId: 'dw-active-cap-test',
        title: '可达上限的活跃阻塞任务',
        stage: 'blocked',
        assignmentStatus: 'running',
        sessionId: 'sess-active-cap',
        humanHoldReason: '等待人工确认',
        createdAt: nowMs - 1000,
        updatedAt: nowMs - 500,
      })
      const p1 = await bridge.evaluateExecutionContinuityPulse({ nowMs })
      expect(p1.pulsed).toBe(true)
      const p2 = await bridge.evaluateExecutionContinuityPulse({ nowMs: nowMs + 50 })
      expect(p2.pulsed).toBe(true)
      const p3 = await bridge.evaluateExecutionContinuityPulse({ nowMs: nowMs + 200 })
      expect(p3.pulsed).toBe(false)

      const patrolAfterCap = await amadeus.runWatchdogPatrol()
      const contProbeAfterCap = patrolAfterCap.probes.find((p: any) => p.probeId === 'execution-continuity-pulse')
      expect(contProbeAfterCap!.status).toBe('healthy')
      expect(patrolAfterCap.ok).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })
})
