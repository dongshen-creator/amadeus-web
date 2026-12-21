import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { createNativeRouterAgent } from '../../src/orchestration/native-router-agent.ts'
import {
  applyRouterForegroundGuard,
  createRouterForegroundGuard,
  ROUTER_HEAVY_TOOL_BLOCKED_CODE,
} from '../../src/orchestration/router-guard.ts'
import { classifySessionFailure } from '../../src/orchestration/session-recovery.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const STUDIO_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const BUNDLE_CLIENT_PATH = resolve(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_PATH = '<AMADEUS_STUDIO_DIR>\\client.js'
const SKILL_MD_PATH = resolve(REPO_ROOT, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'SKILL.md')
const PLAYBOOK_MD_PATH = resolve(
  REPO_ROOT,
  'bundles',
  'amadeus',
  'skills',
  'amadeus-architecture',
  'references',
  'pipeline-playbook.md',
)

describe('M2-G1 Final Micro-Closure (3 Surgical Fixes + 3-Layer Skill)', () => {
  it('MC-T1: router-guard mechanically blocks cua_run_code/cua/mcp__/guizang_/remotion_ on amadeus-router with delegation guidance while allowing standard & amadeus-worker untouched', async () => {
    /* 1. amadeus-router preset MUST hard-block all heavy execution tools in BOTH toolGuard and onExecute without calling next() */
    const routerGuard = createRouterForegroundGuard({ presetId: 'amadeus-router', foregroundBudgetMs: 5000 })
    const blockedTools = [
      'cua_run_code',
      'cua',
      'mcp__feishu__list_messages',
      'mcp__github__create_issue',
      'guizang_image_gen',
      'remotion_render_video',
    ]
    for (const toolName of blockedTools) {
      const denial = routerGuard.toolGuard({ name: toolName, arguments: { code: 'click(1,1)' } })
      expect(denial, `toolGuard must block ${toolName} on amadeus-router`).toBeDefined()
      expect(denial?.info.code).toBe(ROUTER_HEAVY_TOOL_BLOCKED_CODE)
      expect(denial?.reason).toContain('amadeus-router')
      expect(denial?.reason).toContain('worker_dispatch')
      expect(denial?.reason).toContain('topology_submit')

      let nextCalled = false
      const execRes = await routerGuard.onExecute({ name: toolName, arguments: {} }, async () => {
        nextCalled = true
        return { isError: false, content: [{ type: 'text', text: 'should-not-run' }] }
      })
      expect(nextCalled, `onExecute must NOT invoke next() for blocked ${toolName}`).toBe(false)
      expect(execRes.isError).toBe(true)
      expect(execRes.error?.info?.code).toBe(ROUTER_HEAVY_TOOL_BLOCKED_CODE)
      expect(execRes.error?.message).toContain('worker_dispatch')
    }

    /* 2. standard and amadeus-worker presets MUST pass cua_run_code, cua, and mcp__* completely untouched! */
    for (const workerPreset of ['standard', 'amadeus-worker']) {
      const workerGuard = createRouterForegroundGuard({ presetId: workerPreset, foregroundBudgetMs: 50 })
      for (const toolName of ['cua_run_code', 'cua', 'mcp__feishu__list_messages']) {
        expect(workerGuard.toolGuard({ name: toolName, arguments: {} })).toBeUndefined()
        let ran = false
        const res = await workerGuard.onExecute({ name: toolName, arguments: {} }, async () => {
          ran = true
          return { isError: false, content: [{ type: 'text', text: `ok:${workerPreset}:${toolName}` }] }
        })
        expect(ran).toBe(true)
        expect(res.isError).toBe(false)
      }
    }

    /* 3. applyRouterForegroundGuard auto-detects preset from agentPresets.composedPreset(ctx) */
    const registeredGuards: Array<(exec: any) => any> = []
    const workerExecHandlers: Array<(exec: any, next: () => Promise<any>) => Promise<any>> = []
    const workerCtxMock = {
      get: (name: string) => {
        if (name === 'tools') {
          return {
            guard: (fn: (exec: any) => any) => {
              registeredGuards.push(fn)
              return () => {}
            },
          }
        }
        if (name === 'agentPresets') {
          return { composedPreset: () => 'standard' }
        }
        return undefined
      },
      on: (ev: string, fn: any) => {
        if (ev === 'tools/execute') workerExecHandlers.push(fn)
        return () => {}
      },
    }
    const disposeWorker = applyRouterForegroundGuard(workerCtxMock)
    expect(registeredGuards.every((g) => g({ name: 'cua_run_code', arguments: {} }) === undefined)).toBe(true)
    for (const h of workerExecHandlers) {
      const out = await h({ name: 'cua_run_code', arguments: {} }, async () => ({
        isError: false,
        content: [{ type: 'text', text: 'standard-ok' }],
      }))
      expect(out.isError).toBe(false)
    }
    disposeWorker()

    /* 4. createNativeRouterAgent installs router-guard inside setup() and detects dynamic cua_run_code in pollutedToolsDetected */
    const guardFns: Array<(exec: any) => any> = []
    const execFns: Array<(exec: any, next: () => Promise<any>) => Promise<any>> = []
    const fakeAgentCtx: any = {
      get: (name: string) => {
        if (name === 'tools') {
          return {
            getAll: () => [{ name: 'worker_dispatch' }, { name: 'cua_run_code' }],
            names: () => ({ known: ['worker_dispatch', 'cua_run_code'], restrictable: ['cua_run_code'] }),
            restrict: () => () => {},
            register: () => () => {},
            guard: (fn: any) => {
              guardFns.push(fn)
              return () => {}
            },
          }
        }
        if (name === 'systemPrompt') return { section: () => () => {} }
        if (name === 'skills') return { list: async () => [{ name: 'amadeus-architecture' }] }
        if (name === 'agentPresets') return { composedPreset: () => 'amadeus-router', mount: async () => {} }
        return undefined
      },
      on: (ev: string, fn: any) => {
        if (ev === 'tools/execute') execFns.push(fn)
        return () => {}
      },
    }
    const fakeAgent: any = {
      id: 'amadeus-router-mc-t1',
      status: 'idle',
      ctx: fakeAgentCtx,
      session: { id: 'amadeus-router-mc-t1', header: { cwd: 'D:\\ws\\1', meta: { cwd: 'D:\\ws\\1', agentPreset: 'amadeus-router' } } },
      inject: () => {},
      followup: () => {},
      steer: () => {},
      cancel: () => {},
      whenIdle: async () => {},
    }
    let createdT1 = false
    const router = createNativeRouterAgent({
      agentsService: {
        get: (id: string) => (createdT1 && id === fakeAgent.id ? fakeAgent : undefined),
        create: async ({ setup }: any) => {
          createdT1 = true
          if (typeof setup === 'function') await setup(fakeAgentCtx, fakeAgent)
          return { agent: fakeAgent, dispose: async () => {} }
        },
        resume: async () => ({ agent: fakeAgent, dispose: async () => {} }),
      },
      sessionId: 'amadeus-router-mc-t1',
      agentPreset: 'amadeus-router',
      cwd: 'D:\\ws\\1',
      tools: [
        {
          name: 'worker_dispatch',
          description: 'dispatch',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    })
    await router.ensureReady()
    expect(router.getStatus().pollutedToolsDetected).toContain('cua_run_code')
    expect(guardFns.some((g) => g({ name: 'cua_run_code', arguments: {} })?.info?.code === ROUTER_HEAVY_TOOL_BLOCKED_CODE)).toBe(true)
    expect(execFns.length).toBeGreaterThanOrEqual(1)
    let cuaRan = false
    const blockedRes = await execFns[0]!({ name: 'cua_run_code', arguments: {} }, async () => {
      cuaRan = true
      return { isError: false, content: [{ type: 'text', text: 'bad' }] }
    })
    expect(cuaRan).toBe(false)
    expect(blockedRes.isError).toBe(true)
    router.dispose()
  })

  it('MC-T2: whenIdle timeout is classified non-recoverable and NEVER blind-loops [断点续跑], while genuine transient errors remain bounded', async () => {
    /* 1. Pure classifier rejects whenIdle timeout as non-recoverable fatal (never transient) */
    const cls = classifySessionFailure(new Error('nativeRouter whenIdle timeout after 60000ms (ROUTER_WHEN_IDLE_TIMEOUT)'))
    expect(cls.recoverable).toBe(false)
    expect(cls.kind).toBe('fatal')

    /* 2. Live bridge turn where nativeRouter.whenIdle times out while running -> followup called ONCE, ZERO [断点续跑] injection! */
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mc-t2-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'p1', model: 'm1', inputModalities: ['text'], supportsImage: false }]

      const followupTexts: string[] = []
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
      const agent: any = {
        id: 'amadeus-router-main',
        status: 'idle',
        ctx: fakeCtx,
        session: { id: 'amadeus-router-main', header: { cwd: 'D:\\ws\\1', meta: { cwd: 'D:\\ws\\1', agentPreset: 'amadeus-router' } } },
        inject: () => {},
        followup: (msg: any) => {
          const txt = (msg?.content || []).map((c: any) => c.text || '').join('')
          followupTexts.push(txt)
          agent.status = 'running'
          emit('agent/status', { agent, status: 'running' })
          emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'att-slow', revision: 1, turn: 1, step: 1 } })
          emit('agent/assistant-stream', {
            agent,
            frame: {
              type: 'chunk',
              attemptId: 'att-slow',
              revision: 1,
              index: 0,
              time: Date.now(),
              chunk: { type: 'text-delta', text: '正在处理中，请稍候。' },
            },
          })
        },
        steer: () => {},
        cancel: () => {
          agent.status = 'idle'
        },
        /* Never resolves on its own -> triggers whenIdle timeout! */
        whenIdle: () => new Promise<void>(() => {}),
      }
      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      let createdT2 = false
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: {
          get: (id: string) => (createdT2 && id === agent.id ? agent : undefined),
          create: async ({ setup }: any) => {
            createdT2 = true
            if (typeof setup === 'function') await setup(fakeCtx, agent)
            return { agent, dispose: async () => {} }
          },
          resume: async ({ setup }: any = {}) => {
            createdT2 = true
            if (typeof setup === 'function') await setup(fakeCtx, agent)
            return { agent, dispose: async () => {} }
          },
        },
        routerWhenIdleTimeoutMs: 120,
        recoveryBackoffMs: [10, 10],
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我查个长任务' }),
      })
      await res.text()

      expect(followupTexts.length).toBe(1)
      expect(followupTexts.some((t) => t.includes('[断点续跑]'))).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('MC-T3: dsh-native-router-tab onStepCommit + onEnd writes & broadcasts identical text EXACTLY ONCE, and ordinary chat never spawns parallel-language double-reply', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-mc-t3-'))
    const root = new Context()
    let bridge: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: 'D:\\ws\\1' }]
      amadeus.listDshModels = async () => [{ provider: 'p1', model: 'm1', inputModalities: ['text'], supportsImage: false }]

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
      const steeredTexts: string[] = []
      let releaseTurn1: () => void = () => {}
      const turn1Gate = new Promise<void>((r) => {
        releaseTurn1 = r
      })
      let markTurn1Started: () => void = () => {}
      const turn1Started = new Promise<void>((r) => {
        markTurn1Started = r
      })
      const agent: any = {
        id: 'amadeus-router-main',
        status: 'idle',
        ctx: fakeCtx,
        session: { id: 'amadeus-router-main', header: { cwd: 'D:\\ws\\1', meta: { cwd: 'D:\\ws\\1', agentPreset: 'amadeus-router' } } },
        inject: () => {},
        followup: (msg: any) => {
          const txt = (msg?.content || []).map((c: any) => c.text || '').join('')
          if (txt.includes('warmup')) {
            emit('agent/status', { agent, status: 'idle' })
            return
          }
          agent.status = 'running'
          emit('agent/status', { agent, status: 'running' })
          emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'att-chat-1', revision: 1, turn: 1, step: 1 } })
          emit('agent/assistant-stream', {
            agent,
            frame: {
              type: 'chunk',
              attemptId: 'att-chat-1',
              revision: 1,
              index: 0,
              time: Date.now(),
              chunk: { type: 'text-delta', text: '正在处理第一句。' },
            },
          })
          markTurn1Started()
          void turn1Gate.then(() => {
            emit('agent/assistant-stream', {
              agent,
              frame: {
                type: 'end',
                attemptId: 'att-chat-1',
                revision: 1,
                index: 1,
                outcome: { kind: 'committed' },
              },
            })
            agent.status = 'idle'
            emit('agent/status', { agent, status: 'idle' })
          })
        },
        steer: (msg: any) => {
          const txt = (msg?.content || []).map((c: any) => c.text || '').join('')
          steeredTexts.push(txt)
          setTimeout(() => {
            emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'att-steer-2', revision: 1, turn: 1, step: 2 } })
            emit('agent/assistant-stream', {
              agent,
              frame: {
                type: 'chunk',
                attemptId: 'att-steer-2',
                revision: 1,
                index: 0,
                time: Date.now(),
                chunk: { type: 'text-delta', text: '单出口收到了你的第二句普通消息。' },
              },
            })
            emit('agent/assistant-stream', {
              agent,
              frame: {
                type: 'end',
                attemptId: 'att-steer-2',
                revision: 1,
                index: 1,
                outcome: { kind: 'committed' },
              },
            })
            agent.status = 'idle'
            emit('agent/status', { agent, status: 'idle' })
            releaseTurn1()
          }, 20)
        },
        cancel: () => {
          agent.status = 'idle'
          releaseTurn1()
        },
        whenIdle: async () => {
          if (agent.status === 'running') await turn1Gate
        },
      }
      const { createStudioBridge } = await import(pathToFileURL(STUDIO_BRIDGE_PATH).href)
      let createdT3 = false
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: {
          get: (id: string) => (createdT3 && id === agent.id ? agent : undefined),
          create: async ({ setup }: any) => {
            createdT3 = true
            if (typeof setup === 'function') await setup(fakeCtx, agent)
            return { agent, dispose: async () => {} }
          },
          resume: async ({ setup }: any = {}) => {
            createdT3 = true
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

      /* Warm router session once so listeners are registered on mock agent */
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'warmup' }),
      }).then((r) => r.text())
      await new Promise((r) => setTimeout(r, 30))

      /* Connect SSE to observe chat_sync broadcasts */
      const sseCtrl = new AbortController()
      const sseEvents: Array<{ event: string; data: any }> = []
      const sseReady = new Promise<void>((resolveReady) => {
        void fetch(`${base}/api/events`, { signal: sseCtrl.signal })
          .then(async (res) => {
            resolveReady()
            const reader = res.body?.getReader()
            if (!reader) return
            const dec = new TextDecoder()
            let buf = ''
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buf += dec.decode(value, { stream: true })
              const chunks = buf.split('\n\n')
              buf = chunks.pop() || ''
              for (const c of chunks) {
                const evMatch = /^event:\s*(.+)$/m.exec(c)
                const dataMatch = /^data:\s*(.+)$/m.exec(c)
                if (evMatch && dataMatch) {
                  try {
                    sseEvents.push({ event: evMatch[1]!.trim(), data: JSON.parse(dataMatch[1]!) })
                  } catch {}
                }
              }
            }
          })
          .catch(() => {})
      })
      await sseReady
      await new Promise((r) => setTimeout(r, 25))

      /* 1. Reproduce exact 02:11:18 / 02:11:19 bug: native tab emits step 1 text, then step 2 boundary commits step 1, then step 2 ends with empty tail! */
      const unique270Text = '这是来自原生会话标签页的完整两百字测试回复，用来精确复现 step_commit 后 onEnd 再次回退 fullClean 导致重复写入两次历史记录并双播的实机缺陷。'.repeat(2)
      emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'ext-step-1', revision: 1, turn: 1, step: 1 } })
      emit('agent/assistant-stream', {
        agent,
        frame: {
          type: 'chunk',
          attemptId: 'ext-step-1',
          revision: 1,
          index: 0,
          time: Date.now(),
          chunk: { type: 'text-delta', text: unique270Text },
        },
      })
      /* Step 2 starts (triggers onStepCommit for step 1 and clears segmentText) */
      emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'ext-step-2', revision: 1, turn: 1, step: 2 } })
      /* Step 2 finishes with NO new text (tool-only tail) */
      emit('agent/assistant-stream', {
        agent,
        frame: {
          type: 'end',
          attemptId: 'ext-step-2',
          revision: 1,
          index: 0,
          outcome: { kind: 'committed' },
        },
      })
      await new Promise((r) => setTimeout(r, 80))

      /* Phase C0 (2.2): Router permanently exited direct user-text/TTS path.
       * External Router stream writes 0 entries to user chat ledger & 0 chat_sync broadcasts,
       * while archiving deduplicated internal record EXACTLY ONCE into GW router-internal bucket. */
      const histJson = (await (await fetch(`${base}/api/chat/history`)).json()) as {
        entries: Array<{ role: string; content: string; provenance?: string }>
      }
      const matchingEntries = histJson.entries.filter((m) => m.role === 'assistant' && m.content.includes('精确复现 step_commit'))
      expect(matchingEntries.length).toBe(0)

      const chatSyncWithDupText = sseEvents.filter(
        (e) =>
          e.event === 'chat_sync' &&
          (e.data?.phase === 'step_commit' || e.data?.phase === 'done') &&
          typeof e.data?.text === 'string' &&
          e.data.text.includes('精确复现 step_commit'),
      )
      expect(chatSyncWithDupText.length).toBe(0)

      const routerInternalPkts = amadeus.listTemporalBucketPackets('router-internal', 20)
      const matchingInternal = routerInternalPkts.filter((p: any) => String(p.folded?.summary || '').includes('精确复现 step_commit'))
      expect(matchingInternal.length).toBe(1)
      expect(matchingInternal[0]?.dataPurpose).toBe('internal-record')

      /* 2. Ordinary chat (client default append-stream) while foreground is busy MUST stay single-mouth (NO parallel-language-instance!) */
      const p1 = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '普通聊天第一句', arbitrationMode: 'append-stream' }),
      }).then((r) => r.text())
      await turn1Started
      const p2 = fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '普通聊天第二句', arbitrationMode: 'append-stream' }),
      }).then((r) => r.text())
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1).toContain('event: done')
      expect(r2).toContain('event: done')
      expect(r2).not.toContain('parallel-language-instance')
      expect(steeredTexts.some((t) => t.includes('普通聊天第二句'))).toBe(true)

      sseCtrl.abort()
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('MC-T4: amadeus-architecture Skill documents authoritative five-concept topology governance, heavy-tool isolation, and maintains strict CLIENT_PARITY=True', () => {
    const skillMd = readFileSync(SKILL_MD_PATH, 'utf8')
    const playbookMd = readFileSync(PLAYBOOK_MD_PATH, 'utf8')
    const combined = `${skillMd}\n${playbookMd}`

    /* Five concepts & problem-agnostic rule */
    expect(skillMd).toContain('Component')
    expect(skillMd).toContain('Instance')
    expect(skillMd).toContain('Edge')
    expect(skillMd).toContain('Network')
    expect(skillMd).toContain('GW')
    expect(skillMd).toContain('不把某个平台或任务写成内核分支')

    /* Heavy-tool isolation & sole expression authority */
    expect(skillMd).toContain('CUA')
    expect(skillMd).toContain('SpeechIntent')
    expect(skillMd).toContain('cap.cognition.language')
    expect(combined).toContain('topo.foreground.duplex')
    expect(combined).toContain('workspaceRelations')
    expect(playbookMd).toContain('七个问题')

    /* Strict CLIENT_PARITY=True */
    const bundleClient = readFileSync(BUNDLE_CLIENT_PATH, 'utf8')
    const studioClient = readFileSync(STUDIO_CLIENT_PATH, 'utf8')
    expect(bundleClient.replaceAll('@local/amadeus-live-studio', '@local/amadeus')).toBe(
      studioClient.replaceAll('@local/amadeus-live-studio', '@local/amadeus'),
    )
  })
})
