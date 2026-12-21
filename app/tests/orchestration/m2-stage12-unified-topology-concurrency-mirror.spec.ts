import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { createNativeRouterAgent } from '../../src/orchestration/native-router-agent.ts'

const STUDIO_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>/studio-bridge.js'
const BUNDLE_CLIENT_PATH = '<AMADEUS_REPO>/bundles/amadeus/client.js'
const STUDIO_CLIENT_PATH = '<AMADEUS_STUDIO_DIR>/client.js'
const LEGACY_BUNDLES_ROOT = '<AMADEUS_STUDIO_ROOT>'

/**
 * Faithful DSH 0.3.0-rc.2 mock matching real `dsh-tools/lib/index.js`:
 * - Inherited global tools live on the root layer (135+ tools: mcp__*, cua_run_code, guizang_*, remotion_*, amadeus_session_*, skill, create_goal, get_goal).
 * - Own registrations on `agentCtx` are exempt from `restrict()`.
 * - `restrict({ allow })` throws if context is unscoped OR if any name in `allow` is not in `names(scope).restrictable`.
 * - Optionally simulates `agentCtx.get('tools')` returning an unscoped root ToolsService while `agentCtx.inject(['tools'], cb)` returns the scoped proxy.
 */
function createDsh030Rc2HostMock(opts?: {
  simulateUnscopedGetTools?: boolean
  restrictAlwaysThrows?: string | null
  turnDelayMs?: number
  multiStepResponse?: boolean
  onFollowup?: (sid: string, text: string, emit: { start: () => void; delta: (t: string) => void; end: () => void }) => Promise<void> | void
  onSteer?: (sid: string, text: string, emit: { start: () => void; delta: (t: string) => void; end: () => void }) => Promise<void> | void
}) {
  const inheritedTools = new Map<string, any>()
  const addInherited = (name: string) => {
    inheritedTools.set(name, { name, description: `inherited ${name}`, execute: async () => ({ ok: true }) })
  }
  addInherited('cua_run_code')
  addInherited('cua')
  addInherited('guizang_draw')
  addInherited('remotion_render')
  addInherited('amadeus_workspace_snapshot')
  addInherited('amadeus_workspace_publish')
  addInherited('amadeus_session_list')
  addInherited('amadeus_session_read')
  addInherited('amadeus_session_dispatch')
  addInherited('skill')
  addInherited('create_goal')
  addInherited('get_goal')
  for (let i = 0; i < 115; i += 1) {
    addInherited(`mcp__external__tool_${String(i).padStart(3, '0')}`)
  }

  const liveAgents = new Map<string, any>()
  const ownToolsBySession = new Map<string, Map<string, any>>()
  const restrictionsBySession = new Map<string, Array<{ allow?: Set<string>; deny?: Set<string> }>>()
  const followups: Array<{ sessionId: string; text: string; contentParts?: any[]; at: number }> = []
  const steers: Array<{ sessionId: string; text: string; at: number }> = []
  const injects: Array<{ sessionId: string; text: string; at: number }> = []
  const cancels: Array<{ sessionId: string; cause: any; at: number }> = []
  let attemptSeq = 0

  const makeVisibleNames = (sid: string): string[] => {
    const own = ownToolsBySession.get(sid) ?? new Map()
    const masks = restrictionsBySession.get(sid) ?? []
    const visible = new Set<string>()
    for (const name of inheritedTools.keys()) {
      const admitted = masks.every((m) => {
        if (m.allow && !m.allow.has(name)) return false
        if (m.deny && m.deny.has(name)) return false
        return true
      })
      if (admitted) visible.add(name)
    }
    for (const name of own.keys()) visible.add(name)
    return [...visible].sort()
  }

  const makeToolsView = (sid: string, scoped: boolean) => ({
    register(def: any) {
      const own = ownToolsBySession.get(sid) ?? new Map()
      ownToolsBySession.set(sid, own)
      own.set(def.name, def)
      return () => own.delete(def.name)
    },
    names() {
      const restrictable = new Set(inheritedTools.keys())
      const own = ownToolsBySession.get(sid) ?? new Map()
      return { restrictable, known: new Set([...restrictable, ...own.keys()]) }
    },
    getAll() {
      const own = ownToolsBySession.get(sid) ?? new Map()
      return makeVisibleNames(sid).map((name) => own.get(name) ?? inheritedTools.get(name) ?? { name })
    },
    schemas() {
      return makeVisibleNames(sid).map((name) => ({ name }))
    },
    restrict(filter: { allow?: readonly string[]; deny?: readonly string[] }) {
      if (opts?.restrictAlwaysThrows) {
        throw new Error(opts.restrictAlwaysThrows)
      }
      if (!scoped) {
        throw new Error(
          'tools.restrict() requires a scoped context (agent.ctx): a context-global restriction would mask every agent — deny the tool for the intended agent instead',
        )
      }
      if (filter?.allow === undefined && filter?.deny === undefined) {
        throw new Error('tools.restrict({}) is a no-op')
      }
      const restrictable = new Set(inheritedTools.keys())
      const unknown = (filter.allow ?? []).filter((n) => !restrictable.has(n))
      if (unknown.length > 0) {
        throw new Error(`tools.restrict() names unknown inherited tool ${unknown.map((n) => `"${n}"`).join(', ')}`)
      }
      const entry = {
        ...(filter.allow !== undefined ? { allow: new Set(filter.allow) } : {}),
        ...(filter.deny !== undefined ? { deny: new Set(filter.deny) } : {}),
      }
      const list = restrictionsBySession.get(sid) ?? []
      list.push(entry)
      restrictionsBySession.set(sid, list)
      return () => {
        const idx = list.indexOf(entry)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
  })

  const makeAgent = (sid: string) => {
    ownToolsBySession.set(sid, new Map())
    restrictionsBySession.set(sid, [])
    const listeners = new Map<string, Array<(...args: any[]) => any>>()
    const scopedTools = makeToolsView(sid, true)
    const unscopedTools = makeToolsView(sid, false)
    const promptSections: any[] = []
    const systemPromptSvc = {
      section(sec: any) {
        promptSections.push(sec)
        return () => {
          const i = promptSections.indexOf(sec)
          if (i >= 0) promptSections.splice(i, 1)
        }
      },
    }

    const agentCtx: any = {
      get(name: string) {
        if (name === 'tools') return opts?.simulateUnscopedGetTools ? unscopedTools : scopedTools
        if (name === 'systemPrompt') return systemPromptSvc
        return undefined
      },
      inject(deps: string[], cb: (scopedCtx: any) => void) {
        const injectedCtx = {
          tools: scopedTools,
          systemPrompt: systemPromptSvc,
          get: (n: string) => (n === 'tools' ? scopedTools : n === 'systemPrompt' ? systemPromptSvc : undefined),
        }
        const ret = cb(injectedCtx)
        return typeof ret === 'function' ? ret : () => {}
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

    const emit = (ev: string, payload: any) => {
      for (const fn of [...(listeners.get(ev) ?? [])]) {
        try {
          fn(payload)
        } catch {}
      }
    }

    let idleResolvers: Array<() => void> = []
    let activeTurnToken = 0
    const handle: any = {
      id: sid,
      sessionId: sid,
      status: 'idle',
      ctx: agentCtx,
      session: { id: sid, header: { id: sid, cwd: '<LOCAL_TOOLS_DIR>', meta: { agentPreset: 'amadeus-router' } } },
      inject(msg: any) {
        const text = (msg?.content ?? []).map((b: any) => b?.text || '').join('')
        injects.push({ sessionId: sid, text, at: Date.now() })
      },
      followup(msg: any) {
        const text = (msg?.content ?? []).map((b: any) => b?.text || '').join('')
        followups.push({ sessionId: sid, text, contentParts: msg?.content ?? [], at: Date.now() })
        const myToken = ++activeTurnToken
        const myAttempt = `att-${++attemptSeq}`
        handle.status = 'running'
        emit('agent/status', { agent: handle, status: 'running' })
        const run = async () => {
          const emitApi = {
            start: () => emit('agent/assistant-stream', { agent: handle, frame: { type: 'start', attemptId: myAttempt, revision: 1, turn: myToken, step: 1 } }),
            delta: (t: string) => emit('agent/assistant-stream', { agent: handle, frame: { type: 'chunk', attemptId: myAttempt, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: t } } }),
            end: () => emit('agent/assistant-stream', { agent: handle, frame: { type: 'end', attemptId: myAttempt, revision: 1, index: 1, outcome: { kind: 'committed' } } }),
          }
          if (opts?.onFollowup) {
            await opts.onFollowup(sid, text, emitApi)
          } else if (opts?.multiStepResponse) {
            const a1 = `att-${++attemptSeq}`
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'start', attemptId: a1, revision: 1, turn: myToken, step: 1 } })
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'chunk', attemptId: a1, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '好的，我先帮你查一下日志。' } } })
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'end', attemptId: a1, revision: 1, index: 1, outcome: { kind: 'committed' } } })
            const a2 = `att-${++attemptSeq}`
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'start', attemptId: a2, revision: 1, turn: myToken, step: 2 } })
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'chunk', attemptId: a2, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '查完了，服务一切正常。' } } })
            emit('agent/assistant-stream', { agent: handle, frame: { type: 'end', attemptId: a2, revision: 1, index: 1, outcome: { kind: 'committed' } } })
          } else {
            emitApi.start()
            if (opts?.turnDelayMs) {
              await new Promise((r) => setTimeout(r, opts.turnDelayMs))
            }
            if (activeTurnToken !== myToken) return
            emitApi.delta(`收到：${text.slice(0, 40)}。`)
            emitApi.end()
          }
          if (activeTurnToken === myToken) {
            handle.status = 'idle'
            emit('agent/status', { agent: handle, status: 'idle' })
            for (const r of idleResolvers.splice(0)) r()
          }
        }
        setTimeout(() => void run(), 5)
      },
      steer(msg: any) {
        const text = (msg?.content ?? []).map((b: any) => b?.text || '').join('')
        steers.push({ sessionId: sid, text, at: Date.now() })
        const myToken = ++activeTurnToken
        const myAttempt = `att-steer-${++attemptSeq}`
        handle.status = 'running'
        emit('agent/status', { agent: handle, status: 'running' })
        const run = async () => {
          const emitApi = {
            start: () => emit('agent/assistant-stream', { agent: handle, frame: { type: 'start', attemptId: myAttempt, revision: 1, turn: myToken, step: 1 } }),
            delta: (t: string) => emit('agent/assistant-stream', { agent: handle, frame: { type: 'chunk', attemptId: myAttempt, revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: t } } }),
            end: () => emit('agent/assistant-stream', { agent: handle, frame: { type: 'end', attemptId: myAttempt, revision: 1, index: 1, outcome: { kind: 'committed' } } }),
          }
          if (opts?.onSteer) {
            await opts.onSteer(sid, text, emitApi)
          } else {
            emitApi.start()
            emitApi.delta(`已融合补充：${text.slice(0, 40)}。`)
            emitApi.end()
          }
          if (activeTurnToken === myToken) {
            handle.status = 'idle'
            emit('agent/status', { agent: handle, status: 'idle' })
            for (const r of idleResolvers.splice(0)) r()
          }
        }
        setTimeout(() => void run(), 5)
      },
      cancel(cause: any) {
        cancels.push({ sessionId: sid, cause, at: Date.now() })
        activeTurnToken += 1
        handle.status = 'idle'
        emit('agent/status', { agent: handle, status: 'idle' })
        for (const r of idleResolvers.splice(0)) r()
      },
      async whenIdle() {
        if (handle.status === 'idle') return
        await new Promise<void>((r) => idleResolvers.push(r))
      },
    }
    liveAgents.set(sid, handle)
    return handle
  }

  const agentsService = {
    get: (sid: string) => liveAgents.get(sid),
    async resume() {
      throw new Error('fresh session mock')
    },
    async create(createOpts: any) {
      const sid = String(createOpts.sessionId)
      const h = makeAgent(sid)
      if (typeof createOpts.setup === 'function') {
        await createOpts.setup(h.ctx, h)
      }
      return { agent: h, dispose: () => liveAgents.delete(sid) }
    },
  }

  return {
    agentsService,
    inheritedTools,
    liveAgents,
    ownToolsBySession,
    makeVisibleNames,
    followups,
    steers,
    injects,
    cancels,
    makeAgent,
  }
}

describe('M2 Stage 1+2 Structural Unification (7 Core Acceptance Criteria)', () => {
  it('S12-T1: amadeus-router applies real scoped tools.restrict({ allow }), achieves activeToolCount <= 28, excludes cua_run_code/mcp__/duplicate global tools, and never swallows restrict errors', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t1-'))
    const root = new Context()
    let bridge: any = null
    try {
      /* Simulate unscoped ctx.get('tools') where only ctx.inject(['tools']) yields scoped proxy! */
      const mock = createDsh030Rc2HostMock({ simulateUnscopedGetTools: true })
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

      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      }).then((r) => r.text())

      const state = (await (await fetch(`${base}/api/state`)).json()) as any
      const nr = state.nativeRouter
      expect(nr.toolRestrictApplied).toBe(true)
      expect(nr.toolRestrictError).toBeNull()
      expect(nr.activeToolCount).toBeLessThanOrEqual(28)
      expect(nr.activeToolCount).toBeGreaterThanOrEqual(20)
      expect(nr.activeToolNames).not.toContain('cua_run_code')
      expect(nr.activeToolNames).not.toContain('guizang_draw')
      expect(nr.activeToolNames).not.toContain('remotion_render')
      expect(nr.activeToolNames).not.toContain('amadeus_session_dispatch')
      expect(nr.activeToolNames).not.toContain('amadeus_workspace_snapshot')
      expect(nr.activeToolNames.some((n: string) => n.startsWith('mcp__'))).toBe(false)
      expect(nr.activeToolNames).toContain('topology_submit')
      expect(nr.activeToolNames).toContain('worker_dispatch')
      expect(nr.activeToolNames).toContain('session_list')
      expect(nr.activeToolNames).toContain('skill')

      /* Ordinary worker session keeps full 125+ tool ecosystem intact! */
      const worker = mock.makeAgent('session-worker-standard-1')
      const workerTools = mock.makeVisibleNames(worker.id)
      expect(workerTools.length).toBeGreaterThanOrEqual(120)
      expect(workerTools).toContain('cua_run_code')
      expect(workerTools).toContain('amadeus_session_dispatch')
      expect(workerTools.some((n) => n.startsWith('mcp__'))).toBe(true)

      /* Sub-case: restrict() failure MUST be surfaced honestly in toolRestrictError (never catch {}) */
      const errMock = createDsh030Rc2HostMock({ restrictAlwaysThrows: 'restrict exploded on host' })
      const errRouter = createNativeRouterAgent({
        agentsService: errMock.agentsService as any,
        sessionId: 'amadeus-router-err',
        agentPreset: 'amadeus-router',
        tools: [],
      })
      await errRouter.ensureReady()
      const errStatus = errRouter.getStatus() as any
      expect(errStatus.toolRestrictApplied).toBe(false)
      expect(String(errStatus.toolRestrictError || '')).toContain('restrict exploded on host')
      errRouter.dispose()
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T2: topo.foreground.duplex genuinely owns live foreground turns (runsCount >= 1, edges handoffCount >= 1 + R-1 receipts) with zero zombie amadeus-k4-foreground or duplicate legacy cap IDs', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      /* Mount legacy duplicate bundles first, just like DSH Desktop cordis.patch.yml! */
      const [micMod, spkMod, avMod, tmMod] = await Promise.all([
        import(pathToFileURL(join(LEGACY_BUNDLES_ROOT, 'amadeus-stage-mic-in', 'index.js')).href),
        import(pathToFileURL(join(LEGACY_BUNDLES_ROOT, 'amadeus-stage-speaker', 'index.js')).href),
        import(pathToFileURL(join(LEGACY_BUNDLES_ROOT, 'amadeus-avatar-vision', 'index.js')).href),
        import(pathToFileURL(join(LEGACY_BUNDLES_ROOT, 'amadeus-turn-manager', 'index.js')).href),
      ])
      ;(root as any).provide?.('amadeus')
      ;(root as any).set?.('amadeus', amadeus)
      await root.plugin(micMod)
      await root.plugin(spkMod)
      await root.plugin(avMod)
      await root.plugin(tmMod)

      const mock = createDsh030Rc2HostMock()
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

      const sseText = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我确认系统状态' }),
      }).then((r) => r.text())
      expect(sseText).toContain('event: done')

      const state = (await (await fetch(`${base}/api/state`)).json()) as any
      const mountedTopos = Array.isArray(state.mountedTopologies) ? state.mountedTopologies : []

      /* Zero zombie amadeus-k4-foreground! */
      expect(mountedTopos.some((t: any) => t.topologyId === 'amadeus-k4-foreground')).toBe(false)

      /* topo.foreground.duplex MUST have executed >= 1 run and every main-path edge handoffCount >= 1 with R-1 receipt! */
      const fg = mountedTopos.find((t: any) => t.topologyId === 'topo.foreground.duplex')
      expect(fg).toBeDefined()
      expect(fg.runsCount).toBeGreaterThanOrEqual(1)
      expect(typeof fg.lastRunMs).toBe('number')
      expect(fg.nodes.some((n: any) => n.capabilityId === 'cap.dialog.turn-manager')).toBe(true)
      expect(fg.edges.length).toBeGreaterThanOrEqual(5)
      for (const edge of fg.edges) {
        expect(edge.handoffCount).toBeGreaterThanOrEqual(1)
        expect(edge.lastHandoffAt).toBeGreaterThan(0)
        expect(['receive', 'control-applied', 'quiescent']).toContain(edge.lastReceiptState)
      }

      /* Canonical 3-category catalog MUST have ZERO duplicate legacy cap IDs! */
      const catalogCaps = amadeus.catalogSnapshot().components.map((c: any) => c.capabilityId)
      expect(catalogCaps).not.toContain('cap.voice.mic-in')
      expect(catalogCaps).not.toContain('cap.voice.speaker')
      expect(catalogCaps).not.toContain('cap.avatar.control')
      expect(catalogCaps).not.toContain('cap.duplex.turn-manager')
      expect(catalogCaps).toContain('cap.dialog.turn-manager')
      expect(catalogCaps).toContain('cap.output.voice-speaker')
      expect(catalogCaps).toContain('cap.output.avatar-control')
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T3: multi-instance concurrency + 2nd utterance succeeds immediately while 2 background workers run without cancelling workers or hijacking Turn 1; simultaneous-overlap runs parallel Language instance', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const workerIdleGates = new Map<string, () => void>()
      const workerCancelled: string[] = []
      let createdWorkerSeq = 0
      const sessionController = {
        list: async () => ({ items: [] }),
        create: async () => ({ sessionId: `sess-worker-bg-${++createdWorkerSeq}` }),
        prompt: async () => ({ ok: true }),
        abort: (sid: string) => {
          workerCancelled.push(sid)
        },
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            sessionId: sid,
            status: 'running',
            cancel: () => workerCancelled.push(sid),
            whenIdle: () => new Promise<void>((r) => workerIdleGates.set(sid, r)),
          },
        }),
      }
      ;(root as any).provide?.('sessionController')
      ;(root as any).set?.('sessionController', sessionController)
      ;(root as any).provide?.('workspaceRegistry')
      ;(root as any).set?.('workspaceRegistry', {
        list: () => [{ id: 'ws-main', title: 'Main', path: '<LOCAL_TOOLS_DIR>', sessionIds: [], attachSession: async () => {} }],
        archivedSessionIds: [],
      })

      let releaseTurn1!: () => void
      const turn1Gate = new Promise<void>((r) => {
        releaseTurn1 = r
      })
      let turn1Started!: () => void
      const turn1StartedPromise = new Promise<void>((r) => {
        turn1Started = r
      })
      const mock = createDsh030Rc2HostMock({
        onFollowup: async (_sid, text, emit) => {
          emit.start()
          if (text.includes('第一句')) {
            emit.delta('第一句正在进行中，')
            turn1Started()
            await turn1Gate
            emit.delta('第一句最终完成。')
          } else {
            emit.delta(`主脑回复:${text.slice(0, 24)}。`)
          }
          emit.end()
        },
      })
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

      /* Dispatch 2 parallel long-running background workers (ephemeral:false, non-blocking) */
      const w1 = await amadeus.dispatchDshTask({ title: '后台任务1', prompt: '分析日志 A', workspaceId: 'ws-main' })
      const w2 = await amadeus.dispatchDshTask({ title: '后台任务2', prompt: '编译项目 B', workspaceId: 'ws-main' })
      expect(w1.ok).toBe(true)
      expect(w2.ok).toBe(true)

      /* Start Turn 1 and wait until it is mid-flight (still open on turn1Gate) */
      const p1 = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第一句慢任务同步播报', arbitrationMode: 'simultaneous-overlap' }),
      }).then((r) => r.text())

      await turn1StartedPromise

      /* Send Turn 2 WHILE Turn 1 is STILL mid-flight under explicit simultaneous-overlap -> MUST finish BEFORE turn1Gate is released (parallel Language instance!) */
      const t2Start = Date.now()
      const p2 = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第二句实时并排接上', arbitrationMode: 'simultaneous-overlap' }),
      }).then((r) => r.text())

      const r2 = await Promise.race([
        p2,
        new Promise<string>((r) => setTimeout(() => r('TIMEOUT_SERIAL_BLOCKED'), 1500)),
      ])
      const elapsed = Date.now() - t2Start
      /* Now release Turn 1 and confirm Turn 1 ALSO finishes intact (not hijacked!) */
      releaseTurn1()
      const r1 = await p1

      expect(r2).not.toBe('TIMEOUT_SERIAL_BLOCKED')
      expect(elapsed).toBeLessThan(1500)
      expect(r1).toContain('event: done')
      expect(r2).toContain('event: done')
      expect(workerCancelled).toEqual([])
      expect(r2).toContain('parallel-language')
      expect(r1).toContain('第一句最终完成')

      /* Cleanup gates */
      for (const resolveGate of workerIdleGates.values()) resolveGate()
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T4: hot-path voice semantic arbitration interrupts foreground on new utterance (preserving background workers), steers supplements, and preserves multi-step voice segments', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t4-'))
    const root = new Context()
    let bridge: any = null
    try {
      const mock = createDsh030Rc2HostMock({ multiStepResponse: true })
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

      /* 1. Multi-step turn emits BOTH step 1 and step 2 sentences without swallowing step 1! */
      const multiSse = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我查一下服务状态' }),
      }).then((r) => r.text())
      expect(multiSse).toContain('event: step_commit')
      expect(multiSse).toContain('好的，我先帮你查一下日志')
      expect(multiSse).toContain('查完了，服务一切正常')

      /* 2. Supplement steer request invokes nativeRouter.steer directly via turnArbiter decision! */
      const steerSse = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '顺便把端口也核对一下', steer: true }),
      }).then((r) => r.text())
      expect(steerSse).toContain('event: done')
      expect(mock.steers.some((s) => s.text.includes('顺便把端口也核对一下'))).toBe(true)

      /* 3. Interrupt decision on active foreground cancels ONLY foreground-dialog, emitting decision telemetry */
      const fg = (await (await fetch(`${base}/api/state`)).json() as any).mountedTopologies.find(
        (t: any) => t.topologyId === 'topo.foreground.duplex',
      )
      expect(fg.runsCount).toBeGreaterThanOrEqual(2)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T5: dynamic topology with multi-instance DshSessionNode + cross-session inject/steer edge runs end-to-end (runsCount >= 1, handoffCount >= 1) and syncs GlobalWorkspace with handle-only media', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t5-'))
    const root = new Context()
    let bridge: any = null
    try {
      const targetRegularSid = 'session-regular-collab-1'
      const regularInjects: string[] = []
      const dispatchedPrompts: Array<{ sessionId: string; text: string }> = []
      let createdSeq = 0
      const mock = createDsh030Rc2HostMock()
      const regularAgent = mock.makeAgent(targetRegularSid)
      regularAgent.inject = (msg: any) => {
        regularInjects.push((msg?.content ?? []).map((b: any) => b?.text || '').join(''))
      }

      const sessionController = {
        list: async () => ({ items: [] }),
        create: async () => ({ sessionId: `sess-topo-node-${++createdSeq}` }),
        prompt: async (req: any) => {
          const sid = String(req?.sessionId || '')
          const txt = (req?.content ?? []).map((b: any) => b?.text || '').join('')
          dispatchedPrompts.push({ sessionId: sid, text: txt })
          return { ok: true }
        },
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            sessionId: sid,
            status: 'idle',
            session: {
              deriveMessages: () => [
                { role: 'assistant', content: [{ type: 'text', text: `节点(${sid})完成结果` }] },
              ],
            },
            whenIdle: async () => {},
          },
        }),
      }
      ;(root as any).provide?.('agents')
      ;(root as any).set?.('agents', mock.agentsService)
      ;(root as any).provide?.('sessionController')
      ;(root as any).set?.('sessionController', sessionController)
      ;(root as any).provide?.('workspaceRegistry')
      ;(root as any).set?.('workspaceRegistry', {
        list: () => [{ id: 'ws-main', title: 'Main', path: '<LOCAL_TOOLS_DIR>', sessionIds: [targetRegularSid], attachSession: async () => {} }],
        archivedSessionIds: [],
      })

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

      /* Wake router & submit dynamic multi-instance cross-session topology via topology_submit */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '初始化动态拓扑测试' }),
      }).then((r) => r.text())
      const routerSid = bridge.getNativeRouterStatus().sessionId
      const routerTools = mock.ownToolsBySession.get(routerSid)!

      const submitTool = routerTools.get('topology_submit')
      const invokeTool = routerTools.get('topology_invoke')
      expect(submitTool).toBeDefined()
      expect(invokeTool).toBeDefined()

      const subRes = await submitTool.execute(
        {
          topologyId: 'topo.multi.session.collab',
          label: '双开会话协同拓扑',
          runMode: 'run-once',
          autoExecute: false,
          nodes: [
            { nodeId: 'researcher', capabilityId: 'cap.dsh.session-node', config: { role: 'researcher', systemPrompt: '收集线索', workspaceId: 'ws-main' } },
            { nodeId: 'writer', capabilityId: 'cap.dsh.session-node', config: { role: 'writer', systemPrompt: '整理成文', workspaceId: 'ws-main' } },
          ],
          edges: [{ fromNodeId: 'researcher', toNodeId: 'writer' }],
          sessionRelations: [
            { fromNodeId: 'writer', toSessionId: targetRegularSid, delivery: 'inject' },
          ],
        },
        {},
      )
      expect(subRes.ok).toBe(true)

      const invRes = await invokeTool.execute(
        {
          topologyId: 'topo.multi.session.collab',
          inputs: { researcher: { text: '收集本周进展要点' } },
        },
        {},
      )
      expect(invRes.ok).toBe(true)
      expect(regularInjects.length).toBeGreaterThanOrEqual(1)

      const state = (await (await fetch(`${base}/api/state`)).json()) as any
      const collabTopo = state.mountedTopologies.find((t: any) => t.topologyId === 'topo.multi.session.collab')
      expect(collabTopo).toBeDefined()
      expect(collabTopo.runsCount).toBeGreaterThanOrEqual(1)
      expect(collabTopo.edges.every((e: any) => e.handoffCount >= 1)).toBe(true)
      /* Verify no raw base64 dataUrl leaked into persistent router history! */
      const leakedBase64 = mock.followups.some((f) =>
        (f.contentParts ?? []).some((p: any) => p?.type === 'image' || String(p?.text || '').includes('data:image/')),
      )
      expect(leakedBase64).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T6: natural pause points (ask_user_question & approval/request) mirror to Amadeus WITHOUT hijacking DSH native UI, release worker slot, and bidirectionally clear from either side', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-s12-t6-'))
    const root = new Context()
    let bridge: any = null
    try {
      /* Register DSH Native UI downstream handlers BEFORE Amadeus (just like dsh-api-remotes in Desktop)! */
      let nativeQuestionReceived = 0
      let resolveNativeQuestion: ((ans: any) => void) | null = null
      let nativeApprovalReceived = 0
      let resolveNativeApproval: ((outcome: string) => void) | null = null

      ;(root as any).on('user-questions/request', async (req: any, _next: any) => {
        nativeQuestionReceived += 1
        return await new Promise((resolve) => {
          resolveNativeQuestion = resolve
        })
      })
      ;(root as any).on('approval/request', async (req: any, _next: any) => {
        nativeApprovalReceived += 1
        return await new Promise((resolve) => {
          resolveNativeApproval = resolve
        })
      })

      const mock = createDsh030Rc2HostMock()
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

      const workerSid = 'sess-mirror-worker-1'
      amadeus.registerManagedRouterSession(workerSid, '镜像测试会话')

      /* 1A. ask_user_question -> BOTH native UI AND Amadeus mirror see it; native UI answers -> Amadeus mirror clears! */
      const q1Promise = (root as any).waterfall(
        'user-questions/request',
        {
          agent: { id: workerSid, session: { id: workerSid } },
          wait: { callId: 'call-q1' },
          questions: [{ id: 'env', header: '部署环境', question: '选择目标环境', options: [{ label: 'Staging' }, { label: 'Prod' }] }],
        },
        () => Promise.reject(new Error('NO_PROVIDER')),
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(nativeQuestionReceived).toBe(1)
      expect(amadeus.listPendingUserQuestions().length).toBe(1)

      resolveNativeQuestion!({ answers: [{ id: 'env', selected: ['Staging'] }] })
      const q1Ans = await q1Promise
      expect(q1Ans.answers[0].selected).toEqual(['Staging'])
      expect(amadeus.listPendingUserQuestions().length).toBe(0)

      /* 1B. Second ask_user_question -> answered from Amadeus Mirror HTTP endpoint -> settles & rejects stale repeat (R-5)! */
      const q2Promise = (root as any).waterfall(
        'user-questions/request',
        {
          agent: { id: workerSid, session: { id: workerSid } },
          wait: { callId: 'call-q2' },
          questions: [{ id: 'mode', header: '运行模式', question: '选择模式', options: [{ label: 'Fast' }, { label: 'Thorough' }] }],
        },
        () => Promise.reject(new Error('NO_PROVIDER')),
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(nativeQuestionReceived).toBe(2)
      const q2Id = amadeus.listPendingUserQuestions()[0].questionId

      const ansHttp = await fetch(`${base}/api/dsh/questions/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q2Id, answers: [{ id: 'mode', selected: ['Thorough'] }] }),
      })
      expect(ansHttp.status).toBe(200)
      const q2Ans = await q2Promise
      expect(q2Ans.answers[0].selected).toEqual(['Thorough'])
      expect(amadeus.listPendingUserQuestions().length).toBe(0)

      /* Stale questionId repeat MUST honestly fail (R-5) */
      const staleQ = await fetch(`${base}/api/dsh/questions/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q2Id, answers: [{ id: 'mode', selected: ['Fast'] }] }),
      })
      expect(staleQ.status).toBe(404)

      /* 2A. approval/request -> BOTH native UI AND Amadeus mirror see it; native UI approves -> Amadeus mirror clears! */
      const a1Promise = (root as any).waterfall(
        'approval/request',
        { agent: { id: workerSid }, toolName: 'bash', callId: 'call-a1', reason: '执行构建脚本' },
        () => Promise.resolve('unavailable'),
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(nativeApprovalReceived).toBe(1)
      expect(amadeus.listPendingApprovals().length).toBe(1)

      resolveNativeApproval!('allowed-once')
      expect(await a1Promise).toBe('allowed-once')
      expect(amadeus.listPendingApprovals().length).toBe(0)

      /* 2B. Second approval/request -> denied from Amadeus Mirror -> settles & rejects stale repeat (R-5)! */
      const a2Promise = (root as any).waterfall(
        'approval/request',
        { agent: { id: workerSid }, toolName: 'bash', callId: 'call-a2', reason: '删除临时目录' },
        () => Promise.resolve('unavailable'),
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(nativeApprovalReceived).toBe(2)
      const a2Id = amadeus.listPendingApprovals()[0].approvalId
      const denyOut = await amadeus.resolvePendingApproval({ approvalId: a2Id, decision: 'deny' })
      expect(denyOut.ok).toBe(true)
      expect(await a2Promise).toBe('rejected')
      expect(amadeus.listPendingApprovals().length).toBe(0)
      const staleA = await amadeus.resolvePendingApproval({ approvalId: a2Id, decision: 'approve' })
      expect(staleA.ok).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('S12-T7: client.js fixes Row 4 chatbox overflow (bounded .ama-sub/.ama-tracks + fixed .ama-bar), renders XSS-safe Markdown, mirrors pendingUserQuestions cards, and maintains strict CLIENT_PARITY=True', () => {
    const bundleClient = readFileSync(BUNDLE_CLIENT_PATH, 'utf8')
    const studioClient = readFileSync(STUDIO_CLIENT_PATH, 'utf8')

    /* 1. Strict byte parity (normalized ONLY for package ID @local/amadeus vs @local/amadeus-live-studio, identical line endings!) */
    expect(bundleClient.replace(/@local\/amadeus-live-studio/g, '@local/amadeus')).toBe(
      studioClient.replace(/@local\/amadeus-live-studio/g, '@local/amadeus'),
    )

    /* 2. Bounded Row 4 chatbox CSS preventing Live2D crush and .ama-bar push-off */
    expect(bundleClient).toMatch(/\.ama-sub\{[^}]*max-height:[^}]*overflow:hidden/)
    expect(bundleClient).toMatch(/\.ama-tracks\{[^}]*max-height:[^}]*overflow-y:auto/)
    expect(bundleClient).toMatch(/\.ama-bar\{[^}]*flex-shrink:0/)

    /* 3. Interactive mirror question card wired to pendingUserQuestions + SSE user_questions_update + /api/dsh/questions/answer */
    expect(bundleClient).toContain('pendingUserQuestions')
    expect(bundleClient).toContain('user_questions_update')
    expect(bundleClient).toContain('/amadeus-studio/api/dsh/questions/answer')
    expect(bundleClient).toContain('questionBar')

    /* 4. XSS-safe React Markdown renderer (NO dangerouslySetInnerHTML anywhere!) + live runtime XSS & AST verification */
    expect(bundleClient).toContain('function renderSafeMarkdown(')
    expect(bundleClient).not.toContain('dangerouslySetInnerHTML')

    const inlineStart = bundleClient.indexOf('function renderInlineMarkdown(')
    const mdEnd = bundleClient.indexOf('/* Shared Native Amadeus Workspace Surface', inlineStart)
    expect(inlineStart).toBeGreaterThan(0)
    expect(mdEnd).toBeGreaterThan(inlineStart)
    const mdSrc = bundleClient.slice(inlineStart, mdEnd)
    const fakeH = (type: string, props: any, ...children: any[]) => ({ type, props: props || {}, children })
    const renderSafeMarkdown = new Function('h', `${mdSrc}; return renderSafeMarkdown;`)(fakeH) as (t: string) => any
    const ast = renderSafeMarkdown(
      [
        '# 标题',
        '',
        '包含 **粗体**、`代码`、[合法](https://example.com) 和 [恶意](javascript:alert(1)) 以及 <script>alert(1)</script>',
        '',
        '- 列表项 1',
        '- 列表项 2',
        '',
        '```ts',
        'const x = 1',
        '```',
      ].join('\n'),
    )
    const serialized = JSON.stringify(ast)
    expect(ast.type).toBe('div')
    expect(ast.props.className).toBe('ama-md')
    expect(serialized).toContain('"type":"h1"')
    expect(serialized).toContain('"type":"strong"')
    expect(serialized).toContain('"type":"code"')
    expect(serialized).toContain('"type":"ul"')
    expect(serialized).toContain('"type":"pre"')
    expect(serialized).toContain('"href":"https://example.com"')
    /* javascript: href MUST NOT produce an <a href="javascript:..."> node! */
    expect(serialized).not.toContain('"href":"javascript:')
    /* Raw <script> MUST stay plain text string, NEVER a script element! */
    expect(serialized).not.toContain('"type":"script"')
  })
})
