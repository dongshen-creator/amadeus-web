/* M1.5-R6 AHI Cognitive Symbiont x SuperAgent Async ReAct RED -> GREEN Behavioral Test Suite:
 * R6-1: Cross-restart tiered long-context chat ledger (expanded recent raw window + rolling summary + on-demand recall) & Workspace focus restoration
 * R6-2: Persistent Global Knowledge Index (User Model with fact/user/inference provenance + Workspace/Session Atlas pointers + Proactive Explorer read-only scan + mechanical zero-secret barrier + cognition injection)
 * R6-3: Multi-step Async ReAct engine + Stored Work write-before-execute persistence + auto re-entry across >=3 steps + 3x transient exponential backoff retry + deterministic Watchdog anti-stall + restart recovery verification guardrail
 * R6-4: Continuous proactive vision/screen sensing (zero user prompt; unchanged frame -> 0 LLM calls; significant change -> bounded vision summary in Global Workspace with zero raw bytes + semantic proactive decision + image budget telemetry)
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

interface ExternalPluginModule {
  readonly name?: string
  readonly apply?: (ctx: Context, config?: Record<string, unknown>) => void
  readonly [key: string]: unknown
}

async function importExternal(relPath: string): Promise<ExternalPluginModule> {
  const fullPath = join('<AMADEUS_STUDIO_ROOT>', relPath)
  return (await import(pathToFileURL(fullPath).href)) as ExternalPluginModule
}

const TINY_JPEG_A =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
const TINY_JPEG_B =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

describe('M1.5-R6 AHI Cognitive Symbiont x SuperAgent Async ReAct', () => {
  it('R6-1: cross-restart tiered chat ledger expands raw context, maintains rolling summary + on-demand recall, and restores Global Workspace focus on restart', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6-memory-'))
    const ledgerPath = join(tmpDir, 'chat-ledger.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge-index.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const ledgerMod = await importExternal('amadeus-live-studio\\chat-ledger.js')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createChatLedger = ledgerMod.createChatLedger as (opts: Record<string, unknown>) => Record<string, unknown>
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    try {
      const ledger = createChatLedger({ ledgerPath, maxInMemory: 1000 })
      expect(typeof ledger.buildTieredContext).toBe('function')

      /* Write 22 full turns (44 entries), including an early turn about a unique project codename "SteinsGate-Reactor-9". */
      const append = ledger.append as (rec: Record<string, unknown>) => unknown
      append({
        role: 'user',
        content: '记住我的核心实验代号是 SteinsGate-Reactor-9，部署端口 9443，不要忘了。',
        provenance: 'user-turn',
        correlationId: 'corr-early-1',
        recordedAt: 1_700_000_001_000,
      })
      append({
        role: 'assistant',
        content: '记下了，SteinsGate-Reactor-9 的部署端口是 9443。',
        provenance: 'assistant-turn',
        correlationId: 'corr-early-1',
        recordedAt: 1_700_000_002_000,
      })
      for (let i = 1; i <= 21; i += 1) {
        append({
          role: 'user',
          content: `日常进度同步第 ${i} 轮：正在推进模块 M${i} 的接口联调。`,
          provenance: 'user-turn',
          recordedAt: 1_700_000_010_000 + i * 2000,
        })
        append({
          role: 'assistant',
          content: `收到第 ${i} 轮同步，模块 M${i} 状态已记入。`,
          provenance: 'assistant-turn',
          recordedAt: 1_700_000_011_000 + i * 2000,
        })
      }

      const tiered = (ledger.buildTieredContext as (opts: Record<string, unknown>) => {
        recentMessages: Array<{ role: string; content: string }>
        rollingSummary: string
        recalledEntries: Array<{ content: string; entryId: string }>
        totalPersisted: number
      })({
        query: 'SteinsGate-Reactor-9 端口是多少',
        rawLimit: 24,
        recallLimit: 4,
      })

      expect(tiered.totalPersisted).toBe(44)
      expect(tiered.recentMessages.length).toBeGreaterThanOrEqual(24)
      expect(tiered.rollingSummary.length).toBeGreaterThan(20)
      expect(tiered.recalledEntries.some((e) => e.content.includes('SteinsGate-Reactor-9') && e.content.includes('9443'))).toBe(
        true,
      )

      /* Boot a fresh bridge simulating full DSH Desktop restart and verify Workspace focus + /api/memory/context restore. */
      const root = new Context()
      let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
      try {
        root.plugin(AmadeusOrchestrationService, {})
        root.plugin((cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), {})
        await new Promise((r) => setTimeout(r, 30))
        const amadeus = root.get('amadeus') as AmadeusOrchestrationService
        bridge = await createStudioBridge({
          amadeus,
          chatLedgerPath: ledgerPath,
          settingsPath,
          knowledgeIndexPath: knowledgePath,
          storedWorkPath,
          enableBackgroundLoops: false,
        })
        const addr = await bridge.listen(0, '127.0.0.1')
        const base = `http://127.0.0.1:${addr.port}`

        const memRes = await fetch(`${base}/api/memory/context?q=${encodeURIComponent('SteinsGate-Reactor-9')}`)
        expect(memRes.status).toBe(200)
        const memJson = (await memRes.json()) as {
          ok: boolean
          totalPersisted: number
          recentCount: number
          rollingSummary: string
          recalledEntries: Array<{ content: string }>
          restoredFocusCount: number
        }
        expect(memJson.ok).toBe(true)
        expect(memJson.totalPersisted).toBe(44)
        expect(memJson.recentCount).toBeGreaterThanOrEqual(24)
        expect(memJson.recalledEntries.some((e) => e.content.includes('9443'))).toBe(true)
        expect(memJson.restoredFocusCount).toBeGreaterThan(0)

        /* Workspace itself must hold restored continuity focus right after restart. */
        const snap = amadeus.workspace.snapshot()
        expect(snap.situation.some((s) => s.provenance.originId === 'amadeus-chat-ledger')).toBe(true)
      } finally {
        if (bridge) await bridge.close()
        await root.fiber.dispose()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R6-2: Global Knowledge Index persists User Model (fact/user/inference), Workspace/Session Atlas pointers, Proactive Explorer read-only scan, zero secret leakage, and cognition prompt injection', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6-knowledge-'))
    const wsDir = join(tmpDir, 'alpha-project')
    mkdirSync(join(wsDir, 'docs'), { recursive: true })
    writeFileSync(
      join(wsDir, 'README.md'),
      '# Alpha Quantum Scheduler\nThis project coordinates cryogenic sensor pipelines using QuantumBus v3.\nAuth token leak test: sk-live-secret1234567890abcdef\n',
      'utf8',
    )
    writeFileSync(join(wsDir, '.env'), 'OPENAI_API_KEY=sk-proj-DO_NOT_INDEX_THIS_KEY_999999\nDB_PASSWORD=supersecret\n', 'utf8')
    writeFileSync(join(wsDir, 'docs', 'roadmap.md'), '# Roadmap\nMilestone Q4: Cryo-Link stabilization.\n', 'utf8')

    const ledgerPath = join(tmpDir, 'chat-ledger.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge-index.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const capturedPrompts: string[] = []
    const bootHostAndBridge = async () => {
      const root = new Context()
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-alpha', title: 'AlphaQuantum', path: wsDir, sessionIds: ['sess-alpha-1'] }],
        get: (id: string) => (id === 'ws-alpha' ? { id: 'ws-alpha', title: 'AlphaQuantum', path: wsDir } : undefined),
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        list: async () => ({
          items: [
            {
              sessionId: 'sess-alpha-1',
              projections: { values: { sessionTitle: 'Cryo-Link 调试会话' } },
              cwd: wsDir,
              running: false,
              blank: false,
              updatedAt: Date.now(),
            },
          ],
        }),
        inspect: async () => ({
          header: { cwd: wsDir },
          events: [
            {
              type: 'user/message',
              data: {
                message: {
                  role: 'user',
                  content: [{ type: 'text', text: '检查 QuantumBus v3 延迟抖动原因' }],
                },
              },
            },
            {
              type: 'assistant/message',
              data: {
                message: {
                  role: 'assistant',
                  content: [
                    { type: 'tool-call', name: 'read_file' },
                    { type: 'text', text: '已定位为 cryogenic 采样缓冲区过小，建议扩到 4096。' },
                  ],
                },
              },
            },
          ],
        }),
      })
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin((cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), {
        onSpeechPromptBuilt: (prompt: string) => {
          capturedPrompts.push(prompt)
        },
      })
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      const bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: ledgerPath,
        settingsPath,
        knowledgeIndexPath: knowledgePath,
        storedWorkPath,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      return { root, amadeus, bridge, base: `http://127.0.0.1:${addr.port}` }
    }

    try {
      /* Run #1: Save user model fact + trigger Proactive Explorer read-only scan. */
      const run1 = await bootHostAndBridge()
      try {
        const upRes = await fetch(`${run1.base}/api/knowledge/user-model`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            category: 'preference',
            key: 'reply-style',
            value: '喜欢先给结论再给数据细节，绝不泄露 sk-live-secret1234567890abcdef',
            provenance: 'user',
            evidenceRefs: ['chat:turn-1'],
          }),
        })
        expect(upRes.status).toBe(200)

        const expRes = await fetch(`${run1.base}/api/knowledge/explore`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ force: true }),
        })
        expect(expRes.status).toBe(200)
        const expJson = (await expRes.json()) as {
          ok: boolean
          workspacesExplored: number
          sessionsExplored: number
          workspaceFactsProjected: number
        }
        expect(expJson.ok).toBe(true)
        expect(expJson.workspacesExplored).toBeGreaterThanOrEqual(1)
        expect(expJson.sessionsExplored).toBeGreaterThanOrEqual(1)
        expect(expJson.workspaceFactsProjected).toBeGreaterThanOrEqual(1)
      } finally {
        await run1.bridge.close()
        await run1.root.fiber.dispose()
      }

      /* Inspect persisted JSON on disk: ZERO raw secrets, .env NEVER indexed. */
      const diskRaw = readFileSync(knowledgePath, 'utf8')
      expect(diskRaw).toContain('QuantumBus')
      expect(diskRaw).toContain('Cryo-Link')
      expect(diskRaw).not.toContain('sk-live-secret1234567890abcdef')
      expect(diskRaw).not.toContain('DO_NOT_INDEX_THIS_KEY')
      expect(diskRaw).not.toContain('supersecret')

      /* Run #2 (after restart): Query Knowledge Index & confirm foreground chat prompt injects indexed knowledge! */
      const run2 = await bootHostAndBridge()
      try {
        const qRes = await fetch(`${run2.base}/api/knowledge/query?q=${encodeURIComponent('QuantumBus Cryo-Link 缓冲区')}`)
        expect(qRes.status).toBe(200)
        const qJson = (await qRes.json()) as {
          ok: boolean
          hits: Array<{ kind: string; pointer: string; summary: string; provenance: string }>
        }
        expect(qJson.ok).toBe(true)
        expect(qJson.hits.length).toBeGreaterThanOrEqual(2)
        expect(qJson.hits.some((h) => h.pointer.includes('README.md'))).toBe(true)
        expect(qJson.hits.some((h) => h.pointer.includes('sess-alpha-1'))).toBe(true)

        const chatRes = await fetch(`${run2.base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: 'QuantumBus 那个项目的 Cryo-Link 之前查到什么原因？',
            forceDemo: true,
          }),
        })
        expect(chatRes.status).toBe(200)
        await chatRes.text()
        expect(capturedPrompts.length).toBeGreaterThan(0)
        const lastPrompt = capturedPrompts[capturedPrompts.length - 1]
        expect(lastPrompt).toContain('QuantumBus')
        expect(lastPrompt).toContain('sess-alpha-1')
        expect(lastPrompt).not.toContain('sk-live-secret1234567890abcdef')

        /* Amadeus Global Workspace vs SuperAgent boundary: knowledge hits enter WorkspaceFrame competition with classification='knowledge-hit',
         * and a restricted audience without 'knowledge-hit' / 'memory-recall' MUST NOT see those private slices! */
        const wsFrame2 = run2.amadeus.workspace.snapshot()
        expect(
          wsFrame2.focus.some((f) => f.classification === 'knowledge-hit') ||
            wsFrame2.candidates.some((c) => c.classification === 'knowledge-hit'),
        ).toBe(true)
        const buildSpeechPrompt = cognitionMod.buildSpeechPrompt as (args: Record<string, unknown>) => string
        const restrictedPrompt = buildSpeechPrompt({
          workspaceFrame: wsFrame2,
          allowedClassifications: ['speech-transcript'],
          personaName: 'Amadeus',
          personaStyle: 'concise',
          directive: 'reply',
          transcriptText: 'hello',
          knowledgeContext: 'User Model: private-preference ; QuantumBus secret roadmap',
          memoryContext: 'Older private recall about SteinsGate-Reactor-9',
        })
        expect(restrictedPrompt).not.toContain('QuantumBus')
        expect(restrictedPrompt).not.toContain('SteinsGate-Reactor-9')
      } finally {
        await run2.bridge.close()
        await run2.root.fiber.dispose()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R6-3: Multi-step Async ReAct persists Stored Work before execution, auto re-enters across 3 steps, retries transient errors with backoff, runs deterministic Watchdog, and guards restart recovery', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6-react-'))
    const ledgerPath = join(tmpDir, 'chat-ledger.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge-index.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const dispatchedSteps: Array<{ title: string; prompt: string }> = []
    let failFirstTransient = true

    const bootReactStack = async () => {
      const root = new Context()
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      let sessSeq = 0
      const taskListeners = new Set<(t: Record<string, unknown>) => void>()

      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-lab', title: 'LabWS', path: tmpDir, sessionIds: [] }],
        get: (id: string) => (id === 'ws-lab' ? { id: 'ws-lab', title: 'LabWS', path: tmpDir } : undefined),
      })
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin((cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      /* Instrument dispatchDshTask & onDshTaskUpdate to simulate real async multi-step worker completions + 1 transient failure. */
      const taskRecords: Array<Record<string, unknown>> = []
      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.onDshTaskUpdate = (fn: (t: Record<string, unknown>) => void) => {
        taskListeners.add(fn)
        return () => taskListeners.delete(fn)
      }
      fakeAmadeus.listDshTasks = () => taskRecords
      fakeAmadeus.dispatchDshTask = async (input: { title: string; prompt: string; workspaceId?: string }) => {
        dispatchedSteps.push({ title: input.title, prompt: input.prompt })
        if (failFirstTransient && dispatchedSteps.length === 2) {
          failFirstTransient = false
          return { ok: false, code: 'transient-error', message: 'HTTP 503 temporary provider overload' }
        }
        sessSeq += 1
        const rec = {
          taskId: `task-r6-${sessSeq}`,
          sessionId: `sess-r6-${sessSeq}`,
          workspaceId: input.workspaceId || 'ws-lab',
          workspaceTitle: 'LabWS',
          title: input.title,
          status: 'running',
          summary: null as string | null,
          error: null as string | null,
          updatedAt: Date.now(),
        }
        taskRecords.push(rec)
        setTimeout(() => {
          rec.status = 'completed'
          rec.summary = `步骤「${input.title}」已真实完成并产出证据 #${sessSeq}`
          rec.updatedAt = Date.now()
          for (const listener of taskListeners) listener({ ...rec })
        }, 35)
        return { ok: true, value: { ...rec } }
      }
      fakeAmadeus.probeSessionLive = async (sessionId: string) => ({
        ok: true,
        sessionId,
        running: false,
        messageCount: 2,
        lastAssistantText: '重启前会话已落盘核对完毕',
      })

      const bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: ledgerPath,
        settingsPath,
        knowledgeIndexPath: knowledgePath,
        storedWorkPath,
        reactBackoffBaseMs: 30,
        reactWatchdogIntervalMs: 80,
        enableBackgroundLoops: true,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      return { root, bridge, base: `http://127.0.0.1:${addr.port}` }
    }

    try {
      const stack1 = await bootReactStack()
      let goalId = ''
      try {
        const createRes = await fetch(`${stack1.base}/api/react/goals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: '三步端到端联调目标',
            objective: '先调研现状，再执行修复，再验证结果',
            workspaceId: 'ws-lab',
            steps: [
              { title: '步骤1-调研现状', kind: 'worker-session', prompt: '调研当前工作区状态' },
              { title: '步骤2-执行操作', kind: 'worker-session', prompt: '根据调研结果执行变更' },
              { title: '步骤3-验证结果', kind: 'verify', prompt: '验证变更结果并汇报' },
            ],
          }),
        })
        expect(createRes.status).toBe(200)
        const created = (await createRes.json()) as { ok: boolean; goal: { goalId: string } }
        expect(created.ok).toBe(true)
        goalId = created.goal.goalId

        /* Stored Work must exist on disk immediately before async workers finish. */
        expect(readFileSync(storedWorkPath, 'utf8')).toContain(goalId)

        /* Wait until Async ReAct completes all 3 steps (including 1 transient retry on step 2 via backoff/watchdog). */
        let finalGoal: Record<string, unknown> | null = null
        for (let i = 0; i < 60; i += 1) {
          await new Promise((r) => setTimeout(r, 60))
          const gRes = await fetch(`${stack1.base}/api/react/goals/${encodeURIComponent(goalId)}`)
          const gJson = (await gRes.json()) as { ok: boolean; goal: Record<string, unknown> }
          if (gJson.goal?.status === 'completed' || gJson.goal?.status === 'failed') {
            finalGoal = gJson.goal
            break
          }
        }
        expect(finalGoal).not.toBeNull()
        expect(finalGoal?.status).toBe('completed')
        const steps = finalGoal?.steps as Array<{ status: string; retryCount: number }>
        expect(steps.length).toBeGreaterThanOrEqual(3)
        expect(steps.every((s) => s.status === 'completed')).toBe(true)
        expect(steps[1]?.retryCount).toBeGreaterThanOrEqual(1)
        const trace = finalGoal?.trace as Array<{ phase: string }>
        expect(trace.some((t) => t.phase === 're-enter')).toBe(true)
        expect(trace.some((t) => t.phase === 'retry-scheduled')).toBe(true)
      } finally {
        await stack1.bridge.close()
        await stack1.root.fiber.dispose()
      }

      /* Simulate crash/restart with an active in-flight goal stored on disk: boot MUST attach recoveryNote & NOT blindly replay! */
      const interruptedDisk = JSON.parse(readFileSync(storedWorkPath, 'utf8')) as {
        schemaVersion: number
        goals: Array<Record<string, unknown>>
      }
      interruptedDisk.goals.push({
        goalId: 'goal-interrupted-restart',
        title: '中断前进行中的长程任务',
        objective: '远程部署前检查与变更',
        source: 'user',
        workspaceId: 'ws-lab',
        status: 'waiting-worker',
        currentStepIndex: 0,
        maxSteps: 6,
        reactIteration: 1,
        maxReactIterations: 8,
        retryCount: 0,
        maxTransientRetries: 3,
        lastHeartbeatAt: Date.now() - 5000,
        stallTimeoutMs: 90_000,
        recoveryNote: null,
        needsRestartVerification: false,
        createdAt: Date.now() - 10_000,
        updatedAt: Date.now() - 5000,
        finalSummary: null,
        steps: [
          {
            stepId: 'step-int-1',
            index: 0,
            kind: 'worker-session',
            title: '写入配置变更',
            prompt: '修改配置',
            targetSessionId: 'sess-before-crash',
            targetWorkspaceId: 'ws-lab',
            boundTaskId: 'task-before-crash',
            status: 'running',
            retryCount: 0,
            nextRetryAt: null,
            resultSummary: null,
            evidence: [],
            startedAt: Date.now() - 8000,
            completedAt: null,
            error: null,
          },
        ],
        trace: [],
      })
      writeFileSync(storedWorkPath, JSON.stringify(interruptedDisk, null, 2), 'utf8')

      const dispatchesBeforeRestart = dispatchedSteps.length
      const stack2 = await bootReactStack()
      try {
        const recRes = await fetch(`${stack2.base}/api/react/goals/goal-interrupted-restart`)
        expect(recRes.status).toBe(200)
        const recJson = (await recRes.json()) as {
          ok: boolean
          goal: {
            needsRestartVerification: boolean
            recoveryNote: string | null
            trace: Array<{ phase: string; summary: string }>
          }
        }
        expect(recJson.ok).toBe(true)
        expect(recJson.goal.recoveryNote).toBeTruthy()
        expect(recJson.goal.trace.some((t) => t.phase === 'restart-recovery')).toBe(true)
        /* Must NOT blindly replay the interrupted side-effect step without verification. */
        expect(dispatchedSteps.length).toBe(dispatchesBeforeRestart)
      } finally {
        await stack2.bridge.close()
        await stack2.root.fiber.dispose()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R6-4: Continuous proactive vision/screen sensing runs lightweight change detection (0 LLM calls on unchanged frames), writes structured inference with zero raw bytes to Global Workspace, and makes semantic proactive decisions without user prompt', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6-vision-'))
    const ledgerPath = join(tmpDir, 'chat-ledger.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge-index.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const sensoryMod = await importExternal('amadeus-sensory-stream\\index.js')
    const turnMod = await importExternal('amadeus-turn-manager\\index.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    let visionDescribeCalls = 0

    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin((turnMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), { cooldownMs: 0, minSalience: 0.5 })
      root.plugin((sensoryMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), { minScreenIntervalMs: 10, minVideoIntervalMs: 10, proactiveThreshold: 0.5 })
      root.plugin((cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }), {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.describeDshImage = async () => {
        visionDescribeCalls += 1
        if (visionDescribeCalls === 1) {
          return {
            ok: true,
            value: { text: '屏幕显示正常的代码编辑器，无异常弹窗。', interrupted: false },
          }
        }
        return {
          ok: true,
          value: { text: '屏幕突然弹出红色 TypeScript 编译报错：TS2304 Cannot find name AsyncReactEngine。', interrupted: false },
        }
      }
      fakeAmadeus.listDshModels = async () => [
        { provider: 'mock-prov', providerName: 'Mock', model: 'mock-flash', modelName: 'Mock Flash', supportsImage: true },
      ]
      fakeAmadeus.invokeDshModel = async ({ userText }: { userText: string }) => {
        if (userText.includes('TS2304')) {
          return {
            ok: true,
            value: {
              text: JSON.stringify({
                decision: 'speak-now',
                reason: '检测到明显编译报错需要提醒用户',
                spokenText: '屏幕上刚弹出了一个 TypeScript 编译报错，提示找不到 AsyncReactEngine，要我帮你排查吗？',
              }),
              interrupted: false,
            },
          }
        }
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              decision: 'absorb-silently',
              reason: '常规界面变化，静默记录即可',
              spokenText: '',
            }),
            interrupted: false,
          },
        }
      }

      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: ledgerPath,
        settingsPath,
        knowledgeIndexPath: knowledgePath,
        storedWorkPath,
        proactiveVisionCooldownMs: 20,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. First screen frame (baseline): describes once, absorbs silently. */
      const f1 = await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: TINY_JPEG_A,
          width: 1280,
          height: 720,
          screenHash: 'hash-baseline-1',
          correlationId: 'r6-vis-1',
        }),
      })
      expect(f1.status).toBe(200)
      const j1 = (await f1.json()) as Record<string, unknown>
      expect(j1.ok).toBe(true)
      expect(visionDescribeCalls).toBe(1)

      /* 2. Exact duplicate static frame: lightweight change detector MUST skip vision LLM (0 extra calls). */
      await new Promise((r) => setTimeout(r, 30))
      const f2 = await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: TINY_JPEG_A,
          width: 1280,
          height: 720,
          screenHash: 'hash-baseline-1',
          correlationId: 'r6-vis-2',
        }),
      })
      expect(f2.status).toBe(200)
      expect(visionDescribeCalls).toBe(1)

      /* 3. Significant screen change (error dialog) with ZERO user message/voice input -> vision LLM + Workspace + semantic speak-now! */
      await new Promise((r) => setTimeout(r, 30))
      const f3 = await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: TINY_JPEG_B,
          width: 1280,
          height: 720,
          screenHash: 'hash-error-popup-2',
          correlationId: 'r6-vis-3',
        }),
      })
      expect(f3.status).toBe(200)
      const j3 = (await f3.json()) as {
        ok: boolean
        proactiveSensory?: {
          changeDetected: boolean
          visionCalled: boolean
          decision: string
          spokeAloud: boolean
          visionBudget: { configuredMaxImages: number; bufferedFrames: number }
        }
      }
      expect(j3.ok).toBe(true)
      expect(visionDescribeCalls).toBe(2)
      expect(j3.proactiveSensory?.changeDetected).toBe(true)
      expect(j3.proactiveSensory?.visionCalled).toBe(true)
      expect(j3.proactiveSensory?.decision).toBe('speak-now')
      expect(j3.proactiveSensory?.spokeAloud).toBe(true)
      expect(j3.proactiveSensory?.visionBudget?.configuredMaxImages).toBeGreaterThanOrEqual(1)

      /* Verify Global Workspace holds the structured inference and ZERO raw image bytes. */
      const wsSnap = amadeus.workspace.snapshot()
      const wsJsonStr = JSON.stringify(wsSnap)
      expect(wsJsonStr).toContain('TS2304')
      expect(wsJsonStr).not.toContain('data:image/jpeg')

      /* Verify proactive sensory audit log endpoint exposes decision + budget trace. */
      const logRes = await fetch(`${base}/api/sensory/proactive-log`)
      expect(logRes.status).toBe(200)
      const logJson = (await logRes.json()) as {
        ok: boolean
        entries: Array<{ decision: string; visionCalled: boolean; changeDetected: boolean }>
      }
      expect(logJson.ok).toBe(true)
      expect(logJson.entries.length).toBeGreaterThanOrEqual(2)
      expect(logJson.entries.some((e) => e.decision === 'speak-now' && e.visionCalled)).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
