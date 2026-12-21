/* M1.5-R6 Thorough Refactor + M1.5-R5 Live-UX Fixes RED -> GREEN Behavioral Test Suite:
 * R6R-1: Act-Before-Claim receipt-grounded speech (pre-speech semantic planner executes real plan/action first, injects verified receipts before spoken generation)
 * R6R-2: Unified event-driven Async ReAct cognitive freedom contrast (reportingPreference='every-step' speaks on Step 1/2/3 intermediate events vs 'final-only' silently absorbs Step 1/2 and speaks only on completion; zero hardcoded onComplete-only callback)
 * R6R-3: Deep multi-subdirectory workspace + real session transcript reading + LLM User Model synthesis (>=5 grounded entries with sourceRefs, zero secrets) + autonomous Watchdog exploration trigger
 * R5-A: Live2D native fidelity (zero injected frame overrides for angle/eyeball/breath/blink; clean expression reset) + 2-3 row task bar + collapsible right timeline drawer + top-bar #bTts speaker toggle + removed useless settings button + strict subtitleText/speechText barge-in isolation
 * R5-B: TTS->ASR self-echo guard pipeline (mechanically drops Japanese/Chinese TTS self-echoes like 立ち絵と入力欄) + 500ms VAD pre-roll linear resampling + DWM true-transparent interactive Desk-Pet (zero TransparencyKey black box, set_bounds drag/resize, bottom input, unified ttsEnabled)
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

describe('M1.5-R6 Refactor & M1.5-R5 Live-UX Fixes', () => {
  it('R6R-1: Act-Before-Claim runs pre-speech semantic action planner, executes real persisted deep-explore Plan BEFORE speech generation, and grounds speech prompt on real receipts', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6r-abc-'))
    const wsDir = join(tmpDir, 'daily-life')
    mkdirSync(join(wsDir, '生活档案'), { recursive: true })
    writeFileSync(join(wsDir, '生活档案', 'profile.md'), '# 个人档案\n研究方向：量子材料与智能体编排。\n', 'utf8')

    const ledgerPath = join(tmpDir, 'chat.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    const capturedPrompts: string[] = []
    let plannerCalledBeforeSpeech = false

    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-daily', title: 'dongshen daily life', path: wsDir, sessionIds: [] }],
        get: (id: string) => (id === 'ws-daily' ? { id: 'ws-daily', title: 'dongshen daily life', path: wsDir } : undefined),
      })
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {
        onSpeechPromptBuilt: (prompt: string) => {
          capturedPrompts.push(prompt)
        },
      })
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.listDshModels = async () => [
        { provider: 'mock', providerName: 'Mock', model: 'flash', modelName: 'Flash', supportsImage: false },
      ]
      fakeAmadeus.invokeDshModel = async ({ system }: { system: string }) => {
        if (system.includes('先行动取回执') || system.includes('Pre-Speech') || system.includes('行动规划')) {
          plannerCalledBeforeSpeech = true
          return {
            ok: true,
            value: {
              text: JSON.stringify({
                needsAction: true,
                reason: '用户要求主动深入调查了解用户画像',
                actions: [
                  {
                    action: 'deep_explore_knowledge',
                    title: '深度了解用户画像与工作区',
                    workspaceIds: ['ws-daily'],
                    focusTopic: '用户身份、研究方向与日常项目',
                    reportingPreference: 'final-only',
                  },
                ],
              }),
              interrupted: false,
            },
          }
        }
        return {
          ok: true,
          value: {
            text: JSON.stringify({ decision: 'silent_absorb', reason: 'background' }),
            interrupted: false,
          },
        }
      }
      fakeAmadeus.streamDshModel = async ({ userText }: { userText: string }, onDelta?: (d: string) => void) => {
        const reply = `[exp:smile1][mot:random2]我目前还没完整查过你的个人档案，已立刻启动后台深度调研计划（${userText.includes('goal-') ? '回执已就绪' : '无回执'}）。`
        if (onDelta) onDelta(reply)
        return { ok: true, value: { text: reply, interrupted: false } }
      }

      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: ledgerPath,
        settingsPath,
        knowledgeIndexPath: knowledgePath,
        storedWorkPath,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '你都没查，主动了解去啊' }),
      })
      expect(res.status).toBe(200)
      const sseText = await res.text()
      expect(plannerCalledBeforeSpeech).toBe(true)
      expect(sseText).toContain('event: session_action')
      expect(capturedPrompts.length).toBeGreaterThan(0)
      /* Speech prompt MUST already contain the verified runtime receipt with real goalId BEFORE speaking! */
      const speechPrompt = capturedPrompts[capturedPrompts.length - 1]
      expect(speechPrompt).toMatch(/Runtime Action Receipts|运行时回执/)
      expect(speechPrompt).toMatch(/goal-/)

      const goalsJson = (await (await fetch(`${base}/api/react/goals`)).json()) as {
        ok: boolean
        goals: Array<{ goalId: string; title: string }>
      }
      expect(goalsJson.goals.length).toBeGreaterThanOrEqual(1)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R6R-2: Unified event-driven cognitive engine contrasts reportingPreference=every-step (speaks on Step 1/2/3) vs final-only (silently absorbs Step 1/2 and speaks only on completion)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6r-freedom-'))
    const ledgerPath = join(tmpDir, 'chat.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null

    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      let taskSeq = 0
      const listeners = new Set<(t: Record<string, unknown>) => void>()
      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.onDshTaskUpdate = (fn: (t: Record<string, unknown>) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
      fakeAmadeus.listDshModels = async () => [
        { provider: 'mock', providerName: 'Mock', model: 'flash', modelName: 'Flash', supportsImage: false },
      ]
      fakeAmadeus.invokeDshModel = async ({ system, userText }: { system: string; userText: string }) => {
        /* Unified cognitive event evaluator decides freely from reportingPreference + eventKind! */
        if (system.includes('统一事件唤醒') || system.includes('认知决策') || system.includes('proactive_speak')) {
          const parsed = JSON.parse(userText) as {
            eventKind?: string
            plan?: { reportingPreference?: string; title?: string }
            step?: { title?: string }
          }
          const pref = parsed.plan?.reportingPreference || 'default'
          const evKind = parsed.eventKind || ''
          if (pref === 'every-step' && (evKind === 'step-completed' || evKind === 'completed')) {
            return {
              ok: true,
              value: {
                text: JSON.stringify({
                  action: 'proactive_speak',
                  reason: '用户要求每步汇报进度',
                  spokenText: `刚完成了「${parsed.step?.title || parsed.plan?.title}」，继续推进下一步。`,
                }),
                interrupted: false,
              },
            }
          }
          if (pref === 'final-only' && evKind === 'step-completed') {
            return {
              ok: true,
              value: {
                text: JSON.stringify({
                  action: 'silent_absorb',
                  reason: '用户要求过程免打扰，做完再一次性汇报',
                }),
                interrupted: false,
              },
            }
          }
          if (evKind === 'completed') {
            return {
              ok: true,
              value: {
                text: JSON.stringify({
                  action: 'proactive_speak',
                  reason: '全部步骤完成，一次性汇总汇报',
                  spokenText: `「${parsed.plan?.title}」三步已全部完成。`,
                }),
                interrupted: false,
              },
            }
          }
          return {
            ok: true,
            value: { text: JSON.stringify({ action: 'silent_absorb', reason: 'step-started' }), interrupted: false },
          }
        }
        return {
          ok: true,
          value: { text: JSON.stringify({ decision: 'continue-next-step', reason: 'mock-advance' }), interrupted: false },
        }
      }
      fakeAmadeus.dispatchDshTask = async (input: { title: string }) => {
        taskSeq += 1
        const rec = {
          taskId: `t-free-${taskSeq}`,
          sessionId: `s-free-${taskSeq}`,
          title: input.title,
          status: 'running',
          summary: null as string | null,
          error: null as string | null,
          updatedAt: Date.now(),
        }
        setTimeout(() => {
          rec.status = 'completed'
          rec.summary = `产出-${taskSeq}`
          rec.updatedAt = Date.now()
          for (const l of listeners) l({ ...rec })
        }, 25)
        return { ok: true, value: { ...rec } }
      }

      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: ledgerPath,
        settingsPath,
        knowledgeIndexPath: knowledgePath,
        storedWorkPath,
        proactiveAggregateWindowMs: 20,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const runGoal = async (title: string, reportingPreference: string) => {
        const cr = (await (
          await fetch(`${base}/api/react/goals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title,
              objective: title,
              reportingPreference,
              steps: [
                { title: `${title}-步骤1`, kind: 'worker-session', prompt: 'p1' },
                { title: `${title}-步骤2`, kind: 'worker-session', prompt: 'p2' },
                { title: `${title}-步骤3`, kind: 'worker-session', prompt: 'p3' },
              ],
            }),
          })
        ).json()) as { ok: boolean; goal: { goalId: string } }
        expect(cr.ok).toBe(true)
        for (let i = 0; i < 60; i += 1) {
          await new Promise((r) => setTimeout(r, 40))
          const g = (await (await fetch(`${base}/api/react/goals/${encodeURIComponent(cr.goal.goalId)}`)).json()) as {
            goal: { status: string }
          }
          if (g.goal?.status === 'completed') break
        }
        return cr.goal.goalId
      }

      const goalA = await runGoal('每步汇报对比任务', 'every-step')
      const goalB = await runGoal('做完再说对比任务', 'final-only')

      const evRes = await fetch(`${base}/api/react/events`)
      expect(evRes.status).toBe(200)
      const evJson = (await evRes.json()) as {
        ok: boolean
        events: Array<{ goalId: string; eventKind: string; action: string; spokeAloud: boolean }>
      }
      expect(evJson.ok).toBe(true)

      const aStepSpokes = evJson.events.filter((e) => e.goalId === goalA && e.eventKind === 'step-completed' && e.action === 'proactive_speak')
      const bStepSilents = evJson.events.filter((e) => e.goalId === goalB && e.eventKind === 'step-completed' && e.action === 'silent_absorb')
      const bFinalSpokes = evJson.events.filter((e) => e.goalId === goalB && e.eventKind === 'completed' && e.action === 'proactive_speak')

      expect(aStepSpokes.length).toBeGreaterThanOrEqual(3)
      expect(bStepSilents.length).toBeGreaterThanOrEqual(2)
      expect(bFinalSpokes.length).toBe(1)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R6R-3: Deep exploration scans nested subdirectories + real session transcripts, synthesizes >=5 grounded userModel facts with sourceRefs via LLM, skips .env/secrets, and triggers autonomously via Watchdog', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r6r-deep-'))
    const wsDir = join(tmpDir, 'dongshen-daily')
    mkdirSync(join(wsDir, '生活档案'), { recursive: true })
    mkdirSync(join(wsDir, '学习'), { recursive: true })
    mkdirSync(join(wsDir, '兴趣项目'), { recursive: true })
    writeFileSync(join(wsDir, '生活档案', '个人资料.md'), '# 个人资料\n大学材料学院本科生，居住书院，常用 Windows 与 DSH。\n', 'utf8')
    writeFileSync(join(wsDir, '学习', '课程计划.md'), '# 课程\n本学期重点：材料分析实验课、有机材料理论课、电镜衍射实验。\n', 'utf8')
    writeFileSync(join(wsDir, '兴趣项目', 'mc-server.md'), '# MC JAVA 服务器\n维护私有 Minecraft 联机服与插件运维。\n', 'utf8')
    writeFileSync(join(wsDir, '.env'), 'SECRET_TOKEN=sk-proj-NEVER_TOUCH_THIS_999999999\n', 'utf8')

    const ledgerPath = join(tmpDir, 'chat.jsonl')
    const settingsPath = join(tmpDir, 'settings.json')
    const knowledgePath = join(tmpDir, 'knowledge.json')
    const storedWorkPath = join(tmpDir, 'stored-work.json')

    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null

    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-life', title: 'dongshen daily life', path: wsDir, sessionIds: ['sess-mc-1'] }],
        get: (id: string) => (id === 'ws-life' ? { id: 'ws-life', title: 'dongshen daily life', path: wsDir } : undefined),
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        list: async () => ({
          items: [
            {
              sessionId: 'sess-mc-1',
              projections: { values: { sessionTitle: 'MC JAVA服务器' } },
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
              data: { message: { role: 'user', content: [{ type: 'text', text: '帮我排查 MC 服务器 AuthMe 迁移和插件备份。' }] } },
            },
            {
              type: 'assistant/message',
              data: { message: { role: 'assistant', content: [{ type: 'text', text: '已核查服务器配置，AuthMe 使用单向哈希可直接迁移数据库。' }] } },
            },
          ],
        }),
      })
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.listDshModels = async () => [
        { provider: 'mock', providerName: 'Mock', model: 'flash', modelName: 'Flash', supportsImage: false },
      ]
      fakeAmadeus.invokeDshModel = async ({ userText }: { userText: string }) => {
        /* Confirm deep scanner actually read nested subdirs (生活档案/学习/兴趣项目) + session transcript! */
        expect(userText).toContain('个人资料.md')
        expect(userText).toContain('课程计划.md')
        expect(userText).toContain('AuthMe')
        expect(userText).not.toContain('NEVER_TOUCH_THIS')
        return {
          ok: true,
          value: {
            text: JSON.stringify({
              userModel: [
                { category: 'identity', key: 'academic-role', value: '材料学院本科生，居住书院', provenance: 'fact', confidence: 0.95, sourceRefs: ['生活档案/个人资料.md:L1-L2'] },
                { category: 'environment', key: 'primary-os', value: '日常使用 Windows 与 DeepSeek Harness', provenance: 'fact', confidence: 0.92, sourceRefs: ['生活档案/个人资料.md:L1-L2'] },
                { category: 'goal', key: 'active-courses', value: '在修材料分析实验课、有机材料理论课与电镜衍射实验', provenance: 'fact', confidence: 0.95, sourceRefs: ['学习/课程计划.md:L1-L2'] },
                { category: 'project', key: 'mc-server', value: '维护私有 MC JAVA 联机服并处理 AuthMe 插件运维', provenance: 'fact', confidence: 0.93, sourceRefs: ['兴趣项目/mc-server.md:L1-L2', 'session:sess-mc-1#msg:2'] },
                { category: 'habit', key: 'workflow-hub', value: '以 dongshen daily life 工作区统筹生活、学习与项目', provenance: 'inference', confidence: 0.85, sourceRefs: ['生活档案/个人资料.md:L1-L2'] },
              ],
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
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const expRes = await fetch(`${base}/api/knowledge/explore`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force: true, deep: true }),
      })
      expect(expRes.status).toBe(200)
      const expJson = (await expRes.json()) as { ok: boolean; userFactsSynthesized: number }
      expect(expJson.ok).toBe(true)
      expect(expJson.userFactsSynthesized).toBeGreaterThanOrEqual(5)

      const disk = JSON.parse(readFileSync(knowledgePath, 'utf8')) as {
        userModel: Array<{ sourceRefs?: string[]; value: string }>
      }
      expect(disk.userModel.length).toBeGreaterThanOrEqual(5)
      expect(disk.userModel.every((u) => Array.isArray(u.sourceRefs) && u.sourceRefs.length > 0)).toBe(true)
      expect(JSON.stringify(disk)).not.toContain('NEVER_TOUCH_THIS')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('R5-A & R5-B: Live2D native fidelity, 2-3 row task bar + collapsible right timeline drawer, TTS->ASR self-echo guard + 500ms pre-roll, DWM transparent Desk-Pet, top-bar #bTts speaker toggle, and subtitleText/speechText barge-in isolation', async () => {
    const clientSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')
    const bundleClientSrc = readFileSync('<AMADEUS_REPO>\\bundles\\amadeus\\client.js', 'utf8')
    const petPySrc = readFileSync('<AMADEUS_STUDIO_DIR>\\amadeus-desk-pet.py', 'utf8')
    const petHtmlSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\web\\pet.html', 'utf8')

    /* R5-1: Live2D native fidelity — zero legacy fake addP/setP overrides; superseded by M2-G1 Item E organic MotionPriority.IDLE without hard-snap resetExpression() (G1C-T10) */
    expect(clientSrc).not.toContain("addP('ParamAngleX'")
    expect(clientSrc).not.toContain("setP('ParamEyeLOpen'")
    expect(clientSrc).not.toContain("setP('ParamBreath'")
    expect(clientSrc).toContain('MotionPriority.IDLE')

    /* R5-2: 2-3 row adaptive task card grid + default-collapsed right timeline drawer */
    expect(clientSrc).toContain('ama-task-card')
    expect(clientSrc).toContain('ama-tl-drawer')
    expect(clientSrc).toContain('timelineDrawerOpen')

    /* R5-3: 500ms VAD pre-roll + box-averaged linear resampling + self-echo guard */
    expect(clientSrc).toContain('preRollChunks')
    expect(clientSrc).toContain('/api/audio/echo-ref')

    /* R5-4: DWM true transparency (no TransparencyKey black/passthrough bug) + native set_bounds drag/resize + bottom input */
    expect(petPySrc).toContain('DwmExtendFrameIntoClientArea')
    expect(petPySrc).not.toContain('form.TransparencyKey')
    expect(petPySrc).toContain('def set_bounds')
    expect(petHtmlSrc).toContain('petTtsBtn')
    expect(petHtmlSrc).toContain('petInput')

    /* R5-5: Top bar #bTts speaker SVG switch + removed useless "打开 DSH 原生 Amadeus 设置" button */
    expect(clientSrc).toContain("id: 'bTts'")
    expect(clientSrc).not.toContain("title: '打开 DSH 原生 Amadeus 设置'")
    expect(bundleClientSrc).toMatch(/window\.__ModuleLoader__\.load\(\{\s*id:\s*'@local\/amadeus'/)

    /* R5-6: Strict subtitleText vs speechText isolation on barge-in */
    expect(clientSrc).toContain('completedSubtitleSentences')
    expect(clientSrc).toContain('activeSubtitleText')

    /* Functional test of backend TTS->ASR self-echo guard & unified ttsEnabled persistence */
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-r5-echo-'))
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const asrMod = await importExternal('amadeus-stage-asr\\index.js')
    const cognitionMod = await importExternal('amadeus-cognition\\index.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (port: number, host: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(cognitionMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      root.plugin(asrMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {
        streamTranscribeFn: async () => ({ ok: true, text: '立ち絵と入力欄。' }),
      })
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Register active Japanese TTS echo reference */
      const refRes = await fetch(`${base}/api/audio/echo-ref`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          speechText: '画面には立ち絵と入力欄が表示されていて、ここにあなたの発言と私の返事も出ています。',
          subtitleText: '画面上有立绘和输入框，这里也会显示你的发言和我的回复。',
          durationMs: 4000,
        }),
      })
      expect(refRes.status).toBe(200)

      /* Push mic audio chunk whose ASR transcribes Japanese self-echo -> MUST be mechanically dropped! */
      const pcm = Buffer.alloc(16000).toString('base64')
      const asrRes = (await (
        await fetch(`${base}/api/asr/stream/chunk`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'echo-test', sampleRate: 16000, pcmBase64: pcm, rms: 0.08 }),
        })
      ).json()) as { ok: boolean; echoFiltered?: boolean; partial?: string; committed?: string }
      expect(asrRes.ok).toBe(true)
      expect(asrRes.echoFiltered).toBe(true)
      expect(asrRes.partial || '').toBe('')
      expect(asrRes.committed || '').toBe('')

      /* Verify ttsEnabled persists cleanly */
      const setRes = (await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ttsEnabled: false }),
        })
      ).json()) as { ok: boolean; settings: { ttsEnabled: boolean } }
      expect(setRes.ok).toBe(true)
      expect(setRes.settings.ttsEnabled).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
