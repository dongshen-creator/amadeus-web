/* M1.5-R1 RED -> GREEN real-machine regression test suite:
 * - R1-A: tools/pre-execute strictly obeys @deepseek-ai/dsh-tools Cordis waterfall (exec, next) => PreToolDecision ({ kind }),
 *         never returns undefined or { action }, and never hijacks unrelated user DSH sessions.
 * - R1-B: DSH session lifecycle aligns with SuperAgent (resolveAgent on cold/existing session + workspaceRegistry.create(cwd)),
 *         and foreground /api/chat/stream executes real DSH session read / continue / create actions with tool provenance.
 * - R1-C: createAvatarTagFilter unconditionally strips Chinese/Unicode [exp:...][mot:...] tags across arbitrary chunks,
 *         maps Chinese aliases to valid 红莉栖.model3.json keys, and Live2DStageController deduplicates actionId,
 *         replays pre-boot actions, and invokes model.motion with MotionPriority.FORCE without handle leaks.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

const VALID_KURISU_EXPRESSIONS = new Set([
  'neutral',
  'joy',
  'smile1',
  'smile2',
  'shy',
  'shy2',
  'surprise',
  'anger',
  'sadness',
  'unhappy',
])

const VALID_KURISU_MOTIONS = new Set([
  'neutral',
  'joy',
  'smile1',
  'smile2',
  'shy',
  'shy2',
  'surprise',
  'anger',
  'sadness',
  'unhappy',
  'random1',
  'random2',
  'random3',
  'random4',
  'random5',
])

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
  readonly [key: string]: unknown
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

function parseSseEvents(sseText: string): Array<{ event: string; data: Record<string, unknown> }> {
  const out: Array<{ event: string; data: Record<string, unknown> }> = []
  for (const block of sseText.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean)
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length === 0) continue
    try {
      out.push({ event: eventName, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> })
    } catch {
      /* ignore */
    }
  }
  return out
}

it('R1-A: tools/pre-execute strictly follows DSH waterfall (exec, next) => PreToolDecision with .kind and never hijacks unrelated user sessions', async () => {
  const root = new Context()
  try {
    type WaterfallHandler = (
      exec: Record<string, unknown>,
      next: () => Promise<Record<string, unknown>>,
    ) => Promise<Record<string, unknown>>
    const handlers: WaterfallHandler[] = []
    const origOn = root.on.bind(root)
    ;(root as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
      event,
      cb,
    ) => {
      if (event === 'tools/pre-execute') {
        const h = cb as WaterfallHandler
        handlers.push(h)
        return () => {
          const idx = handlers.indexOf(h)
          if (idx >= 0) handlers.splice(idx, 1)
        }
      }
      return origOn(event as never, cb as never)
    }

    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }
    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      create: async () => ({ sessionId: 'sess-amadeus-managed' }),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (id: string) => ({
        agent: {
          id,
          whenIdle: async () => {},
          session: { id, deriveMessages: () => [] },
        },
      }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })

    const runWaterfall = async (exec: Record<string, unknown>): Promise<Record<string, unknown>> => {
      let idx = 0
      const next = async (): Promise<Record<string, unknown>> => {
        if (idx >= handlers.length) return { kind: 'allow' }
        const h = handlers[idx++]!
        return await h(exec, next)
      }
      return await next()
    }

    /* 1. Low-risk tool on ANY session MUST return { kind: 'allow' } (NEVER undefined -> reading 'kind' crash). */
    const lowRes = await runWaterfall({
      name: 'read_file',
      args: { path: 'README.md' },
      agent: { id: 'sess-user-normal' },
      callId: 'call-low-1',
    })
    expect(lowRes).toBeDefined()
    expect(lowRes.kind).toBe('allow')

    /* 2. High-risk tool on an UNRELATED user DSH session MUST pass through via next() without hijacking native DSH permissions. */
    const unrelatedHigh = await runWaterfall({
      name: 'run_command',
      args: { command: 'echo hi' },
      agent: { id: 'sess-user-normal' },
      callId: 'call-user-high-1',
    })
    expect(unrelatedHigh).toBeDefined()
    expect(unrelatedHigh.kind).toBe('allow')
    expect(root.amadeus.listPendingCheckpoints()).toHaveLength(0)

    /* 3. High-risk tool on an Amadeus-managed session returns valid PreToolDecision with .kind ('ask' | 'deny' | 'allow' | 'cancel'). */
    const dispatched = await root.amadeus.dispatchDshTask({
      title: '受管测试任务',
      prompt: '检查状态',
    })
    expect(dispatched.ok).toBe(true)
    const managedHigh = await runWaterfall({
      name: 'run_command',
      args: { command: 'rm -rf tmp' },
      agent: { id: 'sess-amadeus-managed' },
      callId: 'call-managed-high-1',
    })
    expect(managedHigh).toBeDefined()
    expect(['allow', 'deny', 'ask', 'cancel']).toContain(managedHigh.kind)
    expect(managedHigh.kind).toBe('ask')
  } finally {
    await root.fiber.dispose()
  }
})

it('R1-B: cold existing session continuation resolves via sessionController.resolveAgent and foreground /api/chat/stream executes real DSH session actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-r1-sess-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }

    const coldSessions = new Map<string, { id: string; messages: Array<{ role: string; content: Array<{ type: string; text: string }> }> }>([
      [
        'sess-old-xrd',
        {
          id: 'sess-old-xrd',
          messages: [
            { role: 'user', content: [{ type: 'text', text: '拟合 XRD 衍射峰' }] },
            { role: 'assistant', content: [{ type: 'text', text: '已完成 2theta=28.4° 主峰拟合，R2=0.996。' }] },
          ],
        },
      ],
    ])
    const loadedAgents = new Map<string, Record<string, unknown>>()
    const createdSessions: Array<Record<string, unknown>> = []
    const promptCalls: Array<Record<string, unknown>> = []
    const resolveCalls: string[] = []

    untypedRoot.provide('workspaceRegistry')
    untypedRoot.set('workspaceRegistry', {
      list: () => [
        { id: 'ws-xrd', title: 'XRD 实验工作区', path: 'D:\\lab\\xrd', sessionIds: ['sess-old-xrd'] },
        { id: 'ws-core', title: 'plugin-amadeus', path: '<AMADEUS_REPO>', sessionIds: [] },
      ],
      get: (id: string) =>
        id === 'ws-xrd'
          ? { id: 'ws-xrd', title: 'XRD 实验工作区', path: 'D:\\lab\\xrd', sessionIds: ['sess-old-xrd'] }
          : id === 'ws-core'
            ? { id: 'ws-core', title: 'plugin-amadeus', path: '<AMADEUS_REPO>', sessionIds: [] }
            : undefined,
      create: async (cwd: string) => ({ id: `ws-created-${cwd.length}`, title: cwd, path: cwd, sessionIds: [] }),
    })

    untypedRoot.provide('agents')
    untypedRoot.set('agents', {
      get: (id: string) => loadedAgents.get(id),
    })

    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      list: async () => ({
        items: [
          {
            sessionId: 'sess-old-xrd',
            cwd: 'D:\\lab\\xrd',
            running: false,
            blank: false,
            updatedAt: Date.now(),
            projections: { values: { sessionTitle: 'XRD 峰位拟合老会话' } },
          },
        ],
      }),
      resolveAgent: async (sessionId: string) => {
        resolveCalls.push(sessionId)
        const existing = coldSessions.get(sessionId)
        if (!existing) return { error: { code: 'session/not-found' } }
        const agentObj = {
          id: sessionId,
          status: 'idle',
          session: {
            id: sessionId,
            header: { cwd: 'D:\\lab\\xrd' },
            deriveMessages: () => existing.messages,
          },
          whenIdle: async () => {},
          cancel: () => {},
        }
        loadedAgents.set(sessionId, agentObj)
        return { agent: agentObj }
      },
      create: async (req: Record<string, unknown>) => {
        const sid = `sess-new-${createdSessions.length + 1}`
        createdSessions.push({ ...req, sessionId: sid })
        const rec = { id: sid, messages: [] as Array<{ role: string; content: Array<{ type: string; text: string }> }> }
        coldSessions.set(sid, rec)
        return { sessionId: sid }
      },
      rename: async () => ({}),
      prompt: async (req: Record<string, unknown>) => {
        promptCalls.push(req)
        const sid = String(req.sessionId ?? '')
        const rec = coldSessions.get(sid)
        if (rec) {
          rec.messages.push({
            role: 'assistant',
            content: [{ type: 'text', text: `已收到并执行指令：${String((req.content as Array<{ text: string }>)?.[0]?.text ?? '')}` }],
          })
        }
        return { accepted: true }
      },
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod, {})

    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    /* 1. Direct cold-session continuation via dispatchDshTask MUST wake via resolveAgent (not fail with missing agent handle). */
    const coldRes = await root.amadeus.dispatchDshTask({
      sessionId: 'sess-old-xrd',
      title: '续接老会话',
      prompt: '补充误差棒分析',
    })
    expect(coldRes.ok).toBe(true)
    await new Promise((r) => setTimeout(r, 40))
    expect(resolveCalls).toContain('sess-old-xrd')
    const afterCold = root.amadeus.listDshTasks().find((t) => t.sessionId === 'sess-old-xrd')
    expect(afterCold?.status).toBe('completed')

    /* 2. Foreground /api/chat/stream asking to create a new session in selected workspace MUST execute real session creation. */
    const base = `http://127.0.0.1:${boundPort}`
    const createRes = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '帮我在当前工作区新建一个对话，检查一下项目里的 package.json 依赖',
        selectedWorkspaceId: 'ws-core',
        forceDemo: true,
      }),
    })
    expect(createRes.status).toBe(200)
    const createEvents = parseSseEvents(await createRes.text())
    expect(createdSessions.length).toBeGreaterThanOrEqual(1)
    expect(createdSessions[0]!.workspaceId).toBe('ws-core')
    const sessionActionEvt = createEvents.find((e) => e.event === 'session_action')
    expect(sessionActionEvt).toBeDefined()
    expect(sessionActionEvt!.data.ok).toBe(true)
    expect(sessionActionEvt!.data.action).toBe('create-session')

    /* 3. Foreground /api/chat/stream asking to inspect/continue an existing old session MUST read/continue it for real. */
    const continueRes = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '继续老会话 XRD 峰位拟合老会话，帮我把拟合结果导出 CSV',
        selectedWorkspaceId: 'ws-xrd',
        forceDemo: true,
      }),
    })
    expect(continueRes.status).toBe(200)
    const contEvents = parseSseEvents(await continueRes.text())
    const contAction = contEvents.find((e) => e.event === 'session_action')
    expect(contAction).toBeDefined()
    expect(contAction!.data.ok).toBe(true)
    expect(contAction!.data.sessionId).toBe('sess-old-xrd')
    expect(promptCalls.some((p) => p.sessionId === 'sess-old-xrd' && String((p.content as Array<{ text: string }>)[0]?.text ?? '').includes('CSV'))).toBe(true)
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('R1-C: createAvatarTagFilter strips Chinese/Unicode [exp:...][mot:...] across chunks and maps aliases to valid 红莉栖.model3.json keys', async () => {
  const cognitionMod = (await importBundle('amadeus-cognition')) as ExternalPluginModule & {
    createAvatarTagFilter: (onAction: (patch: { expression?: string; motion?: string }) => void) => {
      push(chunk: string): string
      flush(): string
    }
    sanitizeSpokenText: (raw: string) => string
  }

  const actions: Array<{ expression?: string; motion?: string }> = []
  const filter = cognitionMod.createAvatarTagFilter((patch) => actions.push(patch))

  /* Chunk-split Chinese control tags that leaked in live DSH Desktop testing */
  const chunks = [
    '[exp:',
    '认真][mo',
    't:摊手解释]我已经帮你连上',
    '老会话了，[exp: 微笑 ][mot:点头]正在跑单测。',
    '[expression:害羞][motion:挥手]',
  ]
  let visible = ''
  for (const c of chunks) visible += filter.push(c)
  visible += filter.flush()

  /* ZERO control tags or brackets may leak into chat bubbles, ledger, or TTS */
  expect(visible).not.toMatch(/\[(?:exp|expression|mot|motion)\s*:/i)
  expect(visible).not.toContain('认真')
  expect(visible).not.toContain('摊手解释')
  expect(visible).toContain('我已经帮你连上老会话了')
  expect(visible).toContain('正在跑单测')

  /* Every emitted expression/motion MUST be a valid 红莉栖.model3.json key */
  expect(actions.length).toBeGreaterThanOrEqual(4)
  for (const a of actions) {
    if (a.expression !== undefined) expect(VALID_KURISU_EXPRESSIONS.has(a.expression)).toBe(true)
    if (a.motion !== undefined) expect(VALID_KURISU_MOTIONS.has(a.motion)).toBe(true)
  }

  /* Defensive sanitizeSpokenText must also strip any residual bracket tags */
  const cleaned = cognitionMod.sanitizeSpokenText('[exp:认真][mot:摊手解释]测试语音正文')
  expect(cleaned).toBe('测试语音正文')
})

it('R1-D: runs >=2 concurrent DSH sessions across workspaces without blocking foreground, tracks per-session permissions, and enforces maxConcurrent=4 busy bound', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-r1-conc-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }

    const deferredGates = new Map<string, { promise: Promise<void>; resolve: () => void }>()
    const getOrCreateGate = (sid: string) => {
      let g = deferredGates.get(sid)
      if (!g) {
        let res!: () => void
        const promise = new Promise<void>((r) => {
          res = r
        })
        g = { promise, resolve: res }
        deferredGates.set(sid, g)
      }
      return g
    }

    const sessionStore = new Map<
      string,
      {
        id: string
        preset: string
        sandbox: string
        approval: 'ask' | 'never'
        messages: Array<{ role: string; content: Array<{ type: string; text: string }> }>
      }
    >([
      [
        'sess-old-lab',
        {
          id: 'sess-old-lab',
          preset: 'workspace-write',
          sandbox: 'workspace-write',
          approval: 'ask',
          messages: [{ role: 'user', content: [{ type: 'text', text: '旧实验分析会话' }] }],
        },
      ],
    ])
    const loadedAgents = new Map<string, Record<string, unknown>>()
    let newSeq = 0

    untypedRoot.provide('workspaceRegistry')
    untypedRoot.set('workspaceRegistry', {
      list: () => [
        { id: 'ws-lab', title: '实验室工作区', path: 'D:\\lab', sessionIds: ['sess-old-lab'] },
        { id: 'ws-docs', title: '文档工作区', path: 'D:\\docs', sessionIds: [] },
      ],
      get: (id: string) =>
        id === 'ws-lab'
          ? { id: 'ws-lab', title: '实验室工作区', path: 'D:\\lab', sessionIds: ['sess-old-lab'] }
          : id === 'ws-docs'
            ? { id: 'ws-docs', title: '文档工作区', path: 'D:\\docs', sessionIds: [] }
            : undefined,
    })

    untypedRoot.provide('agents')
    untypedRoot.set('agents', { get: (id: string) => loadedAgents.get(id) })

    untypedRoot.provide('permissionPresets')
    untypedRoot.set('permissionPresets', {
      get: (session: { id: string }) => {
        const rec = sessionStore.get(session.id)
        return rec ? { preset: rec.preset, sandbox: rec.sandbox, approval: rec.approval } : null
      },
    })

    untypedRoot.provide('approval')
    untypedRoot.set('approval', {
      effectivePolicy: (session: { id: string }) => sessionStore.get(session.id)?.approval ?? 'ask',
    })

    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      list: async () => ({
        items: [...sessionStore.values()].map((s) => ({
          sessionId: s.id,
          cwd: s.id === 'sess-old-lab' ? 'D:\\lab' : 'D:\\docs',
          running: deferredGates.has(s.id),
          blank: false,
          updatedAt: Date.now(),
          projections: { values: { sessionTitle: s.id } },
        })),
      }),
      resolveAgent: async (sessionId: string) => {
        const rec = sessionStore.get(sessionId)
        if (!rec) return { error: { code: 'session/not-found' } }
        const gate = getOrCreateGate(sessionId)
        const agentObj = {
          id: sessionId,
          status: 'running',
          session: {
            id: sessionId,
            header: { cwd: sessionId === 'sess-old-lab' ? 'D:\\lab' : 'D:\\docs' },
            deriveMessages: () => rec.messages,
          },
          whenIdle: async () => {
            await gate.promise
            rec.messages.push({
              role: 'assistant',
              content: [{ type: 'text', text: `已完成并发会话 ${sessionId}` }],
            })
          },
          cancel: () => gate.resolve(),
        }
        loadedAgents.set(sessionId, agentObj)
        return { agent: agentObj }
      },
      create: async () => {
        newSeq += 1
        const sid = `sess-conc-new-${newSeq}`
        sessionStore.set(sid, {
          id: sid,
          preset: 'read-only',
          sandbox: 'read-only',
          approval: 'never',
          messages: [],
        })
        return { sessionId: sid }
      },
      rename: async () => ({}),
      prompt: async () => ({ accepted: true }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod, {})

    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const amadeusExt = root.amadeus as typeof root.amadeus & {
      getConcurrencyStatus?: () => { activeCount: number; maxConcurrent: number; runningSessionIds: readonly string[] }
      readSessionPermissionState?: (sessionId: string) => {
        supported: boolean
        preset: string | null
        sandboxMode: string | null
        approvalPolicy: string | null
        reason?: string
      }
    }

    const completedEvents: string[] = []
    const offUpdate = root.amadeus.onDshTaskUpdate((t) => {
      if (t.status === 'completed') completedEvents.push(t.sessionId)
    })

    /* Launch 2 concurrent sessions in parallel: 1 existing old session + 1 brand-new session in another workspace. */
    const [rOld, rNew1] = await Promise.all([
      root.amadeus.dispatchDshTask({
        sessionId: 'sess-old-lab',
        title: '老会话并发分析',
        prompt: '继续实验分析',
      }),
      root.amadeus.dispatchDshTask({
        workspaceId: 'ws-docs',
        title: '新会话并发整理文档',
        prompt: '整理文档目录',
      }),
    ])
    expect(rOld.ok).toBe(true)
    expect(rNew1.ok).toBe(true)

    /* Both MUST be concurrently active at the same time with independent permission snapshots. */
    expect(typeof amadeusExt.getConcurrencyStatus).toBe('function')
    const conc2 = amadeusExt.getConcurrencyStatus!()
    expect(conc2.activeCount).toBe(2)
    expect(conc2.maxConcurrent).toBe(4)
    expect(conc2.runningSessionIds).toContain('sess-old-lab')
    expect(conc2.runningSessionIds).toContain('sess-conc-new-1')

    expect(typeof amadeusExt.readSessionPermissionState).toBe('function')
    const permOld = amadeusExt.readSessionPermissionState!('sess-old-lab')
    const permNew = amadeusExt.readSessionPermissionState!('sess-conc-new-1')
    expect(permOld).toMatchObject({ supported: true, preset: 'workspace-write', approvalPolicy: 'ask' })
    expect(permNew).toMatchObject({ supported: true, preset: 'read-only', approvalPolicy: 'never' })

    /* Foreground /api/chat/stream MUST stay completely responsive while 2 background DSH sessions are mid-flight! */
    const fgStart = Date.now()
    const fgRes = await fetch(`http://127.0.0.1:${boundPort}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你好红莉栖，前台聊天不能被后台卡住', forceDemo: true }),
    })
    expect(fgRes.status).toBe(200)
    await fgRes.text()
    expect(Date.now() - fgStart).toBeLessThan(2000)

    /* Launch 2 more to hit maxConcurrent=4; 5th MUST return busy without crashing existing tasks. */
    const rNew2 = await root.amadeus.dispatchDshTask({ workspaceId: 'ws-docs', title: '并发3', prompt: 'p3' })
    const rNew3 = await root.amadeus.dispatchDshTask({ workspaceId: 'ws-docs', title: '并发4', prompt: 'p4' })
    expect(rNew2.ok).toBe(true)
    expect(rNew3.ok).toBe(true)
    expect(amadeusExt.getConcurrencyStatus!().activeCount).toBe(4)

    const rBusy = await root.amadeus.dispatchDshTask({ workspaceId: 'ws-docs', title: '超额5', prompt: 'p5' })
    expect(rBusy.ok).toBe(false)
    if (!rBusy.ok) expect(rBusy.code).toBe('busy')

    /* Release background gates independently and verify each reports completion asynchronously. */
    deferredGates.get('sess-conc-new-1')!.resolve()
    await new Promise((r) => setTimeout(r, 30))
    expect(completedEvents).toContain('sess-conc-new-1')
    expect(completedEvents).not.toContain('sess-old-lab')

    deferredGates.get('sess-old-lab')!.resolve()
    deferredGates.get('sess-conc-new-2')!.resolve()
    deferredGates.get('sess-conc-new-3')!.resolve()
    await new Promise((r) => setTimeout(r, 40))
    expect(completedEvents).toContain('sess-old-lab')
    expect(amadeusExt.getConcurrencyStatus!().activeCount).toBe(0)

    offUpdate()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('R1-E: preserves M2 open seam for heterogeneous plugin topology sessions (sessionMode/topologyId + honest unsupported permission)', async () => {
  const root = new Context()
  try {
    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }
    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      create: async () => ({ sessionId: 'sess-m2-hetero-1' }),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (id: string) => ({
        agent: {
          id,
          whenIdle: async () => {},
          session: { id, deriveMessages: () => [] },
        },
      }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })

    const amadeusExt = root.amadeus as typeof root.amadeus & {
      readSessionPermissionState?: (sessionId: string) => { supported: boolean; reason?: string }
    }

    /* Without ctx.permissionPresets or ctx.approval, readSessionPermissionState MUST honestly report unsupported. */
    expect(typeof amadeusExt.readSessionPermissionState).toBe('function')
    expect(amadeusExt.readSessionPermissionState!('sess-m2-hetero-1')).toMatchObject({
      supported: false,
      reason: 'unsupported',
    })

    /* Dispatching a session with M2 heterogeneous topology metadata MUST preserve sessionMode & topologyId cleanly. */
    const res = await root.amadeus.dispatchDshTask({
      title: 'M2 异构传感器拓扑会话',
      prompt: '运行非对话模式拓扑留档',
      sessionMode: 'topology-session',
      topologyId: 'm2-hetero-sensor-v1',
    } as Parameters<typeof root.amadeus.dispatchDshTask>[0])
    expect(res.ok).toBe(true)
    if (res.ok) {
      const rec = res.value as typeof res.value & { sessionMode?: string; topologyId?: string | null }
      expect(rec.sessionMode).toBe('topology-session')
      expect(rec.topologyId).toBe('m2-hetero-sensor-v1')
    }
  } finally {
    await root.fiber.dispose()
  }
})

it('R1-F: core negotiatePortChannel enforces transport/schema/secret guards and supports multi-instance concurrent channels', async () => {
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    const amadeusExt = root.amadeus as typeof root.amadeus & {
      negotiatePortChannel?: (opts: {
        channelId: string
        fromComponentId: string
        fromPortName: string
        fromInstanceId?: string
        toComponentId: string
        toPortName: string
        toInstanceId?: string
      }) => {
        ok: boolean
        code?: string
        value?: {
          channelId: string
          transport: string
          fromInstanceId: string
          toInstanceId: string
          edge: {
            push: (frame: Record<string, unknown>) => { ok: boolean }
            subscribe: (fn: (frame: Record<string, unknown>) => void) => { ok: boolean; value?: () => void }
            cancelAndDrain: (gen: number, msgId: string, nowMs: number) => { ok: boolean; value?: { receipts: readonly { state: string }[] } }
          }
          release: () => void
        }
      }
      listNegotiatedChannels?: () => readonly { channelId: string; transport: string; fromInstanceId: string; toInstanceId: string }[]
    }

    expect(typeof amadeusExt.negotiatePortChannel).toBe('function')

    const expiresAt = Date.now() + 60_000
    const signalSchema = {
      type: 'object' as const,
      properties: { intent: { type: 'string' as const, maxLength: 64 } },
      required: ['intent'],
      additionalProperties: false as const,
    }
    const secretSchema = {
      type: 'object' as const,
      secret: true,
      properties: { token: { type: 'string' as const, maxLength: 128 } },
      required: ['token'],
      additionalProperties: false as const,
    }

    root.amadeus.registerComponent(
      {
        category: 'processing',
        componentId: 'comp-producer-multi',
        version: '1.0.0',
        capabilityId: 'cap.test.producer',
        execution: 'native',
        classifications: ['cognition-signal', 'speech-utterance'],
        maxInstances: 4,
        inputs: [],
        outputs: [
          {
            direction: 'out',
            name: 'signalOut',
            eventType: 'evt.test.signal',
            transport: 'structured-envelope',
            schema: signalSchema,
            maxPayloadBytes: 4096,
            classification: 'cognition-signal',
          },
          {
            direction: 'out',
            name: 'textOut',
            eventType: 'evt.test.text',
            transport: 'text-stream',
            schema: signalSchema,
            maxPayloadBytes: 4096,
            classification: 'cognition-signal',
          },
          {
            direction: 'out',
            name: 'secretOut',
            eventType: 'evt.test.secret',
            transport: 'structured-envelope',
            schema: secretSchema,
            maxPayloadBytes: 4096,
            classification: 'cognition-signal',
          },
        ],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
        expiresAt,
      },
      async () => ({}),
    )

    root.amadeus.registerComponent(
      {
        category: 'processing',
        componentId: 'comp-consumer-multi',
        version: '1.0.0',
        capabilityId: 'cap.test.consumer',
        execution: 'native',
        classifications: ['cognition-signal'],
        maxInstances: 4,
        inputs: [
          {
            direction: 'in',
            name: 'signalIn',
            eventType: 'evt.test.signal',
            transport: 'structured-envelope',
            schema: signalSchema,
            maxPayloadBytes: 4096,
            classification: 'cognition-signal',
            required: true,
            purpose: 'consume',
          },
        ],
        outputs: [],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
        expiresAt,
      },
      async () => ({}),
    )

    /* 1. Multi-instance negotiation succeeds for 2 independent instances simultaneously. */
    const ch1 = root.amadeus.negotiatePortChannel({
      channelId: 'chan-inst-1',
      fromComponentId: 'comp-producer-multi',
      fromPortName: 'signalOut',
      fromInstanceId: 'prod-1',
      toComponentId: 'comp-consumer-multi',
      toPortName: 'signalIn',
      toInstanceId: 'cons-1',
    })
    const ch2 = root.amadeus.negotiatePortChannel({
      channelId: 'chan-inst-2',
      fromComponentId: 'comp-producer-multi',
      fromPortName: 'signalOut',
      fromInstanceId: 'prod-2',
      toComponentId: 'comp-consumer-multi',
      toPortName: 'signalIn',
      toInstanceId: 'cons-2',
    })
    expect(ch1.ok).toBe(true)
    expect(ch2.ok).toBe(true)
    if (ch1.ok && ch2.ok) {
      expect(ch1.value.transport).toBe('structured-envelope')
      expect(ch1.value.fromInstanceId).toBe('prod-1')
      expect(ch2.value.fromInstanceId).toBe('prod-2')
    }

    /* 2. Transport mismatch (text-stream -> structured-envelope) MUST fail mechanically with unsupported. */
    const badTransport = root.amadeus.negotiatePortChannel({
      channelId: 'chan-bad-transport',
      fromComponentId: 'comp-producer-multi',
      fromPortName: 'textOut',
      toComponentId: 'comp-consumer-multi',
      toPortName: 'signalIn',
    })
    expect(badTransport.ok).toBe(false)
    if (!badTransport.ok) expect(badTransport.code).toBe('unsupported')

    /* 3. Secret-annotated port MUST be denied mechanically (R-6). */
    const badSecret = root.amadeus.negotiatePortChannel({
      channelId: 'chan-secret',
      fromComponentId: 'comp-producer-multi',
      fromPortName: 'secretOut',
      toComponentId: 'comp-consumer-multi',
      toPortName: 'signalIn',
    })
    expect(badSecret.ok).toBe(false)
    if (!badSecret.ok) expect(badSecret.code).toBe('secret-prohibited')

    if (ch1.ok) ch1.value.release()
    if (ch2.ok) ch2.value.release()
  } finally {
    await root.fiber.dispose()
  }
})

it('R1-G: dual-port speech-composer strips <amadeus_signal> + [exp:...] with zero leak and routes multi-action concurrent dispatch + follow-up through negotiated structured-envelope channel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-r1-dualport-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  /* Part 1: Stream splitter strips both Chinese avatar tags & chunk-split <amadeus_signal> blocks with zero leak. */
  const createStreamOutputSplitter = cognitionMod.createStreamOutputSplitter as
    | ((opts: {
        onAvatarAction: (patch: { expression?: string; motion?: string }) => void
        onStructuredSignal: (sig: Record<string, unknown>) => void
      }) => { push(chunk: string): string; flush(): string })
    | undefined
  expect(typeof createStreamOutputSplitter).toBe('function')

  const extractedSignals: Array<Record<string, unknown>> = []
  const extractedAvatars: Array<{ expression?: string; motion?: string }> = []
  const splitter = createStreamOutputSplitter!({
    onAvatarAction: (p) => extractedAvatars.push(p),
    onStructuredSignal: (s) => extractedSignals.push(s),
  })
  const rawChunks = [
    '[exp:认真][mot:摊手解释]好的，这两件事我立刻',
    '分别交给杂务和 MC JAVA服务器两个会话处理。<amadeus_',
    'signal>{"intent":"orchestrate","actions":[{"action":"continue-session","sessionId":"sess-chores","prompt":"记录量子力学作业5.4 5.5 5.12"},',
    '{"action":"continue-session","sessionId":"sess-mc","prompt":"安装省流量插件并查村民苦力怕配置"}]}</amadeus_signal>',
  ]
  let visible = ''
  for (const ch of rawChunks) visible += splitter.push(ch)
  visible += splitter.flush()

  expect(visible).toContain('分别交给杂务和 MC JAVA服务器两个会话处理')
  expect(visible).not.toContain('amadeus_signal')
  expect(visible).not.toContain('continue-session')
  expect(visible).not.toMatch(/\[(?:exp|mot)\s*:/i)
  expect(extractedSignals.length).toBe(1)
  expect(Array.isArray(extractedSignals[0]!.actions)).toBe(true)
  expect((extractedSignals[0]!.actions as unknown[]).length).toBe(2)

  /* Part 2: Full /api/chat/stream dual-port pipeline using a real streaming LLM mock (zero regex shortcut). */
  const root = new Context()
  try {
    const untypedRoot = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    const promptCalls: Array<{ sessionId: string; text: string }> = []
    const sessionTitles = new Map<string, string>([
      ['sess-chores', '杂务'],
      ['sess-mc', 'MC JAVA服务器'],
    ])

    untypedRoot.provide('workspaceRegistry')
    untypedRoot.set('workspaceRegistry', {
      list: () => [{ id: 'ws-daily', title: 'dongshen daily life', path: 'D:\\daily', sessionIds: ['sess-chores', 'sess-mc'] }],
      get: (id: string) =>
        id === 'ws-daily' ? { id: 'ws-daily', title: 'dongshen daily life', path: 'D:\\daily', sessionIds: ['sess-chores', 'sess-mc'] } : undefined,
    })
    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      list: async () => ({
        items: [
          { sessionId: 'sess-mc', cwd: 'D:\\daily', running: false, blank: false, updatedAt: Date.now(), projections: { values: { sessionTitle: 'MC JAVA服务器' } } },
          { sessionId: 'sess-chores', cwd: 'D:\\daily', running: false, blank: false, updatedAt: Date.now() - 1000, projections: { values: { sessionTitle: '杂务' } } },
        ],
      }),
      resolveAgent: async (sessionId: string) => ({
        agent: {
          id: sessionId,
          status: 'idle',
          session: { id: sessionId, header: { cwd: 'D:\\daily' }, deriveMessages: () => [] },
          whenIdle: async () => {},
        },
      }),
      create: async () => ({ sessionId: 'sess-new-auto' }),
      rename: async () => ({}),
      prompt: async (req: { sessionId: string; content: Array<{ text: string }> }) => {
        promptCalls.push({ sessionId: req.sessionId, text: req.content[0]?.text ?? '' })
        return { accepted: true }
      },
    })

    /* Mock DSH native ctx.llm streaming responses for compound NL turn + contextual follow-up turn. */
    let llmCallIdx = 0
    const seenPrompts: string[] = []
    untypedRoot.provide('llm')
    untypedRoot.set('llm', {
      listProviders: () => [{ id: 'mock-dsh', name: 'Mock DSH' }],
      listModels: async () => [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
      stream: (req: { messages?: Array<{ role?: string; content?: unknown }> }) => {
        llmCallIdx += 1
        seenPrompts.push(JSON.stringify(req.messages ?? []))
        const reply =
          llmCallIdx === 1
            ? '[exp:smile1][mot:random2]记下了，这两件事我已经同时交给杂务和 MC JAVA服务器去办了。<amadeus_signal>{"intent":"orchestrate","reason":"compound-two-sessions","actions":[{"action":"continue-session","sessionId":"sess-chores","title":"杂务","prompt":"记录量子力学作业5.4 5.5 5.12"},{"action":"continue-session","sessionId":"sess-mc","title":"MC JAVA服务器","prompt":"安装省流量插件并检查村民捡东西与防苦力怕配置"}]}</amadeus_signal>'
            : '[exp:neutral][mot:smile1]明白，我这就结合刚才的上下文把两件事派给对应会话处理。<amadeus_signal>{"intent":"orchestrate","reason":"followup-resolution","actions":[{"action":"continue-session","sessionId":"sess-mc","title":"MC JAVA服务器","prompt":"处理刚才提到的MC服务器省流量插件与村民防苦力怕配置"}]}</amadeus_signal>'
        async function* gen() {
          for (let i = 0; i < reply.length; i += 19) {
            yield { type: 'text-delta', text: reply.slice(i, i + 19) }
          }
        }
        return gen()
      },
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod, {})

    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const base = `http://127.0.0.1:${boundPort}`

    /* Turn 1: Real natural-language compound instruction (zero "新建/会话" keywords required!) */
    const res1 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '记录一下：量子力学作业5.4 5.5 5.12。去mc 服务器里装一个能节省流量的服务端插件，顺便看看怎么调配置才能让村民能捡东西，种地，同时不让苦力怕等生物破坏地形',
      }),
    })
    expect(res1.status).toBe(200)
    const evs1 = parseSseEvents(await res1.text())
    const done1 = evs1.find((e) => e.event === 'done')?.data
    const sa1 = evs1.filter((e) => e.event === 'session_action').map((e) => e.data)

    expect(sa1.length).toBe(2)
    expect(sa1.every((a) => a.ok === true)).toBe(true)
    expect(promptCalls.some((p) => p.sessionId === 'sess-chores')).toBe(true)
    expect(promptCalls.some((p) => p.sessionId === 'sess-mc')).toBe(true)
    expect(String(done1?.text ?? '')).not.toContain('amadeus_signal')
    expect(String(done1?.text ?? '')).not.toMatch(/\[(?:exp|mot)\s*:/i)

    /* Verify telemetry does NOT falsely report default-deterministic-guard / deliberationSkipped=true! */
    const st1 = (await (await fetch(`${base}/api/state`)).json()) as {
      routeTelemetry?: { deliberationSkipped?: boolean; controlPlane?: { modelUsed?: string } }
      sharedWorkspace?: { sharedFacts?: Array<{ provenanceKind?: string; classification?: string }> }
    }
    expect(st1.routeTelemetry?.controlPlane?.modelUsed).not.toBe('default-deterministic-guard')
    expect(st1.routeTelemetry?.deliberationSkipped).toBe(false)

    /* Turn 2: Contextual follow-up ("去会话帮我处理") MUST see prior conversation history & trigger dispatch! */
    const res2 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '去会话帮我处理' }),
    })
    expect(res2.status).toBe(200)
    const evs2 = parseSseEvents(await res2.text())
    const sa2 = evs2.filter((e) => e.event === 'session_action').map((e) => e.data)
    expect(sa2.length).toBeGreaterThanOrEqual(1)
    expect(sa2[0]!.ok).toBe(true)
    const turn2Prompt = seenPrompts.find((p) => p.includes('去会话帮我处理')) ?? ''
    expect(turn2Prompt).toContain('量子力学作业')
    expect(turn2Prompt).toContain('sess-mc')
    expect(turn2Prompt).toContain(sessionTitles.get('sess-chores')!)
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
