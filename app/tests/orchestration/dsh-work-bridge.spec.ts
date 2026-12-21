import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createDshWorkBridge } from '../../src/orchestration/dsh-work-bridge.ts'

describe('dsh-work-bridge (native DSH workspace / sessionController / agent delegation)', () => {
  it('lists workspaces, searches sessions, dispatches background DSH agent without blocking, observes tools, and commits tool provenance to workspace', async () => {
    const workspace = createGlobalWorkspace({
      principalId: 'local-user',
      personaId: 'amadeus',
      initialGeneration: 1,
      nowMs: 1_000,
    })

    const sessionEventHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
    const createdSessions: string[] = []
    const renamedSessions: { sessionId: string; title: string }[] = []
    const promptedRequests: { sessionId: string; text: string }[] = []
    let resolveIdle!: () => void
    const idlePromise = new Promise<void>((r) => {
      resolveIdle = r
    })
    const derivedMessages: { role: string; content: { type: string; text?: string; name?: string }[] }[] = []

    const fakeAgent = {
      id: 'session-live-1',
      status: 'running',
      session: {
        id: 'session-live-1',
        deriveMessages: () => derivedMessages,
      },
      whenIdle: () => idlePromise,
      cancel: () => {
        resolveIdle()
      },
    }

    const services = new Map<string, unknown>([
      [
        'workspaceRegistry',
        {
          list: () => [
            { id: 'ws-daily', title: 'dongsheng daily life', path: 'D:\\daily', sessionIds: ['s-old-1'] },
            { id: 'ws-code', title: 'amadeus', path: '<AMADEUS_REPO>', sessionIds: [] },
          ],
          get: (id: string) =>
            id === 'ws-daily'
              ? { id: 'ws-daily', title: 'dongsheng daily life', path: 'D:\\daily', sessionIds: ['s-old-1'] }
              : undefined,
        },
      ],
      [
        'sessionController',
        {
          list: async () => ({
            items: [
              {
                sessionId: 's-old-1',
                cwd: 'D:\\daily',
                running: false,
                blank: false,
                updatedAt: 900,
                projections: { values: { sessionTitle: '材料分析实验课' } },
              },
            ],
          }),
          search: async ({ query }: { query: string }) => ({
            items: [{ sessionId: 's-old-1', snippet: `命中「${query}」：周三下午两点材料分析实验课` }],
          }),
          create: async () => {
            createdSessions.push('session-live-1')
            return { sessionId: 'session-live-1' }
          },
          rename: async (req: { sessionId: string; title: string }) => {
            renamedSessions.push(req)
          },
          selectModel: async () => {},
          prompt: async (req: { sessionId: string; content: { type: string; text: string }[] }) => {
            promptedRequests.push({ sessionId: req.sessionId, text: req.content[0]?.text ?? '' })
            return { accepted: true }
          },
          cancel: () => ({ accepted: true }),
        },
      ],
      [
        'agents',
        {
          get: (id: string) => (id === 'session-live-1' ? fakeAgent : undefined),
        },
      ],
    ])

    const fakeCtx = {
      get: (name: string) => services.get(name),
      on: (event: string, cb: (session: { id: string }, ev: Record<string, unknown>) => void) => {
        if (event === 'session/event') sessionEventHandlers.add(cb)
        return () => sessionEventHandlers.delete(cb)
      },
    } as unknown as Context

    const bridge = createDshWorkBridge({
      ctx: fakeCtx,
      workspace,
      principalId: 'local-user',
      getGeneration: () => 1,
    })

    const updates: { status: string; toolCalls: readonly string[]; summary: string | null }[] = []
    const off = bridge.onDshTaskUpdate((t) =>
      updates.push({ status: t.status, toolCalls: t.toolCalls, summary: t.summary }),
    )

    expect(bridge.listDshWorkspaces().map((w) => w.title)).toEqual(['dongsheng daily life', 'amadeus'])
    const sessions = await bridge.listDshSessions()
    expect(sessions[0]?.title).toBe('材料分析实验课')
    const hits = await bridge.searchDshSessions('实验课')
    expect(hits[0]?.snippet).toContain('材料分析实验课')

    const dispatched = await bridge.dispatchDshTask({
      workspaceId: 'ws-daily',
      title: '查下午课表',
      prompt: '请检查工作区文件和历史记录，查明今天下午有哪些课。',
      provider: 'deepseek-account',
      model: 'deepseek-flash',
    })
    expect(dispatched.ok).toBe(true)
    if (!dispatched.ok) throw new Error('expected ok')
    expect(dispatched.value.status).toBe('running')
    expect(dispatched.value.workspaceTitle).toBe('dongsheng daily life')
    expect(createdSessions).toEqual(['session-live-1'])
    expect(renamedSessions[0]?.title).toBe('[Amadeus] 查下午课表')
    expect(promptedRequests[0]?.sessionId).toBe('session-live-1')

    /* Simulate live DSH tool call event while agent runs concurrently in background */
    for (const cb of sessionEventHandlers) {
      cb(
        { id: 'session-live-1' },
        {
          type: 'assistant/message',
          data: { message: { content: [{ type: 'tool-call', name: 'read_file' }] } },
        },
      )
    }
    expect(bridge.listDshTasks()[0]?.toolCalls).toEqual(['read_file'])

    /* Finish background DSH Agent */
    derivedMessages.push({
      role: 'assistant',
      content: [{ type: 'text', text: '已核对：今天下午 14:00 有材料分析实验课（实验楼 B302）。' }],
    })
    resolveIdle()
    await new Promise((r) => setTimeout(r, 20))

    const finished = bridge.listDshTasks()[0]
    expect(finished?.status).toBe('completed')
    expect(finished?.summary).toContain('材料分析实验课')
    expect(updates.some((u) => u.status === 'completed')).toBe(true)

    /* Verify verified result entered Global Workspace with provenance.kind='tool' */
    const wsSnap = workspace.snapshot()
    const toolSit = wsSnap.situation.find((s) => s.classification === 'dsh-task-result')
    expect(toolSit?.provenance.kind).toBe('tool')
    expect(toolSit?.provenance.summary).toContain('材料分析实验课')

    off()
    bridge.dispose()
    expect(sessionEventHandlers.size).toBe(0)
  })

  it('cancels a running DSH task and emits three-state control receipts', async () => {
    const workspace = createGlobalWorkspace({
      principalId: 'local-user',
      personaId: 'amadeus',
      initialGeneration: 2,
      nowMs: 1_000,
    })
    let cancelCalled = false
    const services = new Map<string, unknown>([
      [
        'sessionController',
        {
          create: async () => ({ sessionId: 'session-cancel-1' }),
          prompt: async () => ({ accepted: true }),
          cancel: () => {
            cancelCalled = true
            return { accepted: true }
          },
        },
      ],
      [
        'agents',
        {
          get: () => ({
            id: 'session-cancel-1',
            whenIdle: () => new Promise<void>(() => {}),
            cancel: () => {
              cancelCalled = true
            },
          }),
        },
      ],
    ])
    const fakeCtx = { get: (n: string) => services.get(n) } as unknown as Context
    const bridge = createDshWorkBridge({
      ctx: fakeCtx,
      workspace,
      principalId: 'local-user',
      getGeneration: () => 2,
    })
    const dispatched = await bridge.dispatchDshTask({ title: '长任务', prompt: '执行巡检' })
    expect(dispatched.ok).toBe(true)
    if (!dispatched.ok) throw new Error('expected ok')

    const res = bridge.cancelDshTask(dispatched.value.taskId)
    expect(res.ok).toBe(true)
    expect(cancelCalled).toBe(true)
    expect(res.task?.status).toBe('cancelled')
    expect(res.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    bridge.dispose()
  })

  it('registers all 5 native DSH tools, reads cold/archived session tails, steers running sessions, and blocks secrets from Global Workspace', async () => {
    const workspace = createGlobalWorkspace({
      principalId: 'local-user',
      personaId: 'amadeus',
      initialGeneration: 1,
      nowMs: 1_000,
    })

    const registeredTools = new Map<string, { execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string> }>()
    const steeredPrompts: { sessionId: string; mode: string; text: string }[] = []

    const services = new Map<string, unknown>([
      [
        'tools',
        {
          register: (tool: { name: string; execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string> }) => {
            registeredTools.set(tool.name, tool)
            return () => {
              registeredTools.delete(tool.name)
            }
          },
        },
      ],
      [
        'sessionController',
        {
          inspect: async (sid: string) => ({
            header: { cwd: 'D:\\daily' },
            events: [
              { type: 'user/message', data: { message: { content: [{ type: 'text', text: '巡检上科大邮箱' }] } } },
              {
                type: 'assistant/message',
                data: {
                  message: {
                    content: [
                      { type: 'tool-call', name: 'mail_fetch' },
                      { type: 'text', text: '最新邮件：周三下午实验课调至 1-107。' },
                    ],
                  },
                },
              },
            ],
            sessionId: sid,
          }),
          prompt: async (req: { sessionId: string; mode: string; content: { type: string; text: string }[] }) => {
            steeredPrompts.push({ sessionId: req.sessionId, mode: req.mode, text: req.content[0]?.text ?? '' })
            return { accepted: true }
          },
          create: async () => ({ sessionId: 'session-steer-1' }),
        },
      ],
      [
        'agents',
        {
          get: (id: string) =>
            id === 'session-steer-1'
              ? { id: 'session-steer-1', whenIdle: () => new Promise<void>(() => {}) }
              : undefined,
        },
      ],
    ])

    const fakeCtx = { get: (n: string) => services.get(n) } as unknown as Context
    const bridge = createDshWorkBridge({
      ctx: fakeCtx,
      workspace,
      principalId: 'local-user',
      getGeneration: () => 1,
    })

    expect([...registeredTools.keys()].sort()).toEqual([
      'amadeus_session_dispatch',
      'amadeus_session_read',
      'amadeus_sessions_list',
      'amadeus_workspace_publish',
      'amadeus_workspace_read',
    ])

    /* Cold/archived session read via native tool */
    const readJson = JSON.parse(
      await registeredTools.get('amadeus_session_read')!.execute({ sessionId: 'session-mail-archive' }, {}),
    )
    expect(readJson.ok).toBe(true)
    expect(readJson.live).toBe(false)
    expect(readJson.messages[1].text).toContain('1-107')
    expect(readJson.messages[1].toolsCalled).toEqual(['mail_fetch'])

    /* Publish verified cross-session fact & reject secret-like strings */
    const pubOk = JSON.parse(
      await registeredTools.get('amadeus_workspace_publish')!.execute(
        { title: '邮箱巡检结论', summary: '收到新邮件提醒周三 1-107 上课。' },
        { agent: { id: 'session-mail-archive' } },
      ),
    )
    expect(pubOk.ok).toBe(true)

    const pubSecret = bridge.publishSharedWorkspaceFact({
      title: 'leak',
      summary: 'my key is sk-1234567890abcdef1234567890',
    })
    expect(pubSecret.ok).toBe(false)
    if (!pubSecret.ok) expect(pubSecret.code).toBe('secret-prohibited')

    const sharedSnap = JSON.parse(await registeredTools.get('amadeus_workspace_read')!.execute({}, {}))
    expect(sharedSnap.sharedFacts.some((f: { summary: string }) => f.summary.includes('邮箱巡检结论'))).toBe(true)

    /* Mid-flight steer */
    const dispatched = await bridge.dispatchDshTask({ title: '运行中任务', prompt: '开始分析' })
    expect(dispatched.ok).toBe(true)
    if (!dispatched.ok) throw new Error('expected ok')
    const steered = await bridge.steerDshTask({ taskId: dispatched.value.taskId, text: '顺便看附件' })
    expect(steered.ok).toBe(true)
    expect(steeredPrompts.some((p) => p.mode === 'steer' && p.text === '顺便看附件')).toBe(true)

    bridge.dispose()
    expect(registeredTools.size).toBe(0)
  })

  it('passively mirrors external DSH session events into Global Workspace and dynamically injects shared context via ctx.systemPrompt.context', () => {
    const workspace = createGlobalWorkspace({
      principalId: 'local-user',
      personaId: 'amadeus',
      initialGeneration: 1,
      nowMs: 1_000,
    })

    const sessionHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
    let registeredContextProvider: ((ctx: Record<string, unknown>) => string) | null = null
    let contextDisposed = false

    const services = new Map<string, unknown>([
      [
        'systemPrompt',
        {
          context: (entry: { name: string; text: (ctx: Record<string, unknown>) => string }) => {
            if (entry.name === 'amadeus:shared-workspace') registeredContextProvider = entry.text
            return () => {
              contextDisposed = true
              registeredContextProvider = null
            }
          },
        },
      ],
      [
        'tools',
        {
          register: () => () => {},
          schemas: () => [{ name: 'mcp__shanghaitech-mail__mail_search' }, { name: 'pwsh' }],
        },
      ],
    ])

    const fakeCtx = {
      get: (n: string) => services.get(n),
      on: (ev: string, cb: (session: { id: string }, payload: Record<string, unknown>) => void) => {
        if (ev === 'session/event') sessionHandlers.add(cb)
        return () => sessionHandlers.delete(cb)
      },
    } as unknown as Context

    const bridge = createDshWorkBridge({
      ctx: fakeCtx,
      workspace,
      principalId: 'local-user',
      getGeneration: () => 1,
    })

    expect(registeredContextProvider).not.toBeNull()
    expect(bridge.listMountedDshTools()).toContain('mcp__shanghaitech-mail__mail_search')

    /* Simulate an EXTERNAL scheduled DSH session (NOT created by Amadeus) finishing a mail check */
    for (const cb of sessionHandlers) {
      cb(
        { id: 'session-external-mail-1' },
        {
          type: 'assistant/message',
          data: {
            message: {
              content: [
                { type: 'tool-call', name: 'mcp__shanghaitech-mail__mail_search' },
                { type: 'text', text: '新增 1 封邮件：公共服务处通知周六体育馆内场暂停使用。' },
              ],
            },
          },
        },
      )
    }

    const snap = bridge.readSharedWorkspaceSnapshot()
    expect(snap.systemPromptInjected).toBe(true)
    expect(snap.mountedMcpTools).toEqual(['mcp__shanghaitech-mail__mail_search'])
    expect(snap.sharedFacts.some((f) => f.summary.includes('体育馆内场暂停使用'))).toBe(true)

    /* Verify ANOTHER DSH session receives the shared fact automatically via ctx.systemPrompt.context! */
    const injectedForOtherSession = registeredContextProvider!({ agent: { id: 'session-other-workspace' } })
    expect(injectedForOtherSession).toContain('Amadeus Cross-Session Shared Workspace')
    expect(injectedForOtherSession).toContain('体育馆内场暂停使用')

    bridge.dispose()
    expect(contextDisposed).toBe(true)
  })
})
