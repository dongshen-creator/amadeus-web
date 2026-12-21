import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_ROOT = '<AMADEUS_STUDIO_ROOT>'
async function importExternal(rel: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(EXTERNAL_ROOT, rel)).href)) as Record<string, unknown>
}

describe('015 M1.5 Closure: Zombie Sweep, Mechanical Cancel, Sensory Drain & DSH Font Alignment', () => {
  it('C15-1: AsyncReact atomically converges all sub-steps on cancel/terminal, sweeps stale zombies on boot, persists clear-finished/dismiss, and client.js aggregates 1 card per plan', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c15-1-'))
    const storedWorkPath = join(tmpDir, 'stored-work.json')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    /* Seed a stale zombie goal with a "dispatched"/"running" sub-step whose underlying DSH session is no longer running */
    writeFileSync(
      storedWorkPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: Date.now() - 3600_000,
          goals: [
            {
              goalId: 'goal-zombie-1',
              title: '历史僵尸计划',
              objective: '旧任务',
              source: 'user',
              workspaceId: 'ws-1',
              status: 'waiting-worker',
              currentStepIndex: 1,
              maxSteps: 4,
              reactIteration: 1,
              maxReactIterations: 8,
              retryCount: 0,
              maxTransientRetries: 3,
              lastHeartbeatAt: Date.now() - 3600_000,
              stallTimeoutMs: 90000,
              recoveryNote: null,
              needsRestartVerification: false,
              reportingPreference: 'default',
              reportingNote: null,
              reusePolicy: 'reuse-first',
              activeWorkerSessionId: 'sess-dead-1',
              linkedSessions: ['sess-dead-1'],
              lastReceipt: null,
              createdAt: Date.now() - 3600_000,
              updatedAt: Date.now() - 3600_000,
              finalSummary: null,
              steps: [
                {
                  stepId: 's1',
                  index: 0,
                  kind: 'worker-session',
                  title: '步骤1',
                  prompt: 'p1',
                  targetSessionId: 'sess-dead-1',
                  targetWorkspaceId: 'ws-1',
                  boundTaskId: 't1',
                  status: 'completed',
                  retryCount: 0,
                  nextRetryAt: null,
                  resultSummary: 'done',
                  evidence: [],
                  startedAt: Date.now() - 3600_000,
                  completedAt: Date.now() - 3500_000,
                  error: null,
                },
                {
                  stepId: 's2',
                  index: 1,
                  kind: 'worker-session',
                  title: '步骤2-僵尸执行中',
                  prompt: 'p2',
                  targetSessionId: 'sess-dead-1',
                  targetWorkspaceId: 'ws-1',
                  boundTaskId: 't2',
                  status: 'running',
                  retryCount: 0,
                  nextRetryAt: null,
                  resultSummary: null,
                  evidence: [],
                  startedAt: Date.now() - 3500_000,
                  completedAt: null,
                  error: null,
                },
                {
                  stepId: 's3',
                  index: 2,
                  kind: 'verify',
                  title: '步骤3-待执行',
                  prompt: 'p3',
                  targetSessionId: null,
                  targetWorkspaceId: 'ws-1',
                  boundTaskId: null,
                  status: 'pending',
                  retryCount: 0,
                  nextRetryAt: null,
                  resultSummary: null,
                  evidence: [],
                  startedAt: null,
                  completedAt: null,
                  error: null,
                },
              ],
              trace: [],
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath,
        taskReadStatePath: join(tmpDir, 'read-state.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Startup zombie sweep must converge orphaned running/pending sub-steps so no ghost "running" remains! */
      const sweepRes = await fetch(`${base}/api/tasks/sweep-zombies`, { method: 'POST' })
      expect(sweepRes.status).toBe(200)
      const sweepJson = (await sweepRes.json()) as { ok: boolean; sweptCount: number }
      expect(sweepJson.ok).toBe(true)

      const gRes = (await (await fetch(`${base}/api/react/goals/goal-zombie-1`)).json()) as {
        goal: { status: string; steps: Array<{ status: string }> }
      }
      expect(['completed', 'cancelled', 'failed']).toContain(gRes.goal.status)
      expect(gRes.goal.steps.every((s) => s.status !== 'running' && s.status !== 'dispatched' && s.status !== 'pending')).toBe(true)

      /* Clear-finished endpoint removes finished goals cleanly & persists */
      const clearRes = await fetch(`${base}/api/tasks/clear-finished`, { method: 'POST' })
      expect(clearRes.status).toBe(200)
      const clearJson = (await clearRes.json()) as { ok: boolean; clearedGoals: number }
      expect(clearJson.ok).toBe(true)
      expect(clearJson.clearedGoals).toBeGreaterThanOrEqual(1)

      const stateAfter = (await (await fetch(`${base}/api/state`)).json()) as { reactGoals: unknown[] }
      expect(stateAfter.reactGoals.length).toBe(0)

      /* client.js verifies single-card ReAct aggregation + hover close + clear-finished control */
      const clientSrc = readFileSync(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
      expect(clientSrc).toContain('/amadeus-studio/api/tasks/clear-finished')
      expect(clientSrc).toContain('/amadeus-studio/api/tasks/dismiss')
      expect(clientSrc).toContain('清空已结束')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C15-2: cancel_goal_and_sessions directly cancels goal + host sessionController.cancel with 3-state receipts and ZERO new sessions; R-5 guard blocks cancel-via-new-session', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c15-2-'))
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    const cancelledSessionIds: string[] = []
    let createdSessionCount = 0
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null

    try {
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => {
          createdSessionCount += 1
          return { sessionId: `sess-c15-${createdSessionCount}` }
        },
        prompt: async () => ({ accepted: true }),
        cancel: (req: { sessionId: string }) => {
          cancelledSessionIds.push(req.sessionId)
          return { accepted: true }
        },
      })
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      /* 1. Direct host primitive cancelDshSession returns 3-state receipts */
      expect(typeof amadeus.cancelDshSession).toBe('function')
      const directCancel = amadeus.cancelDshSession('sess-direct-99', 'user-stop')
      expect(directCancel.ok).toBe(true)
      expect(cancelledSessionIds).toContain('sess-direct-99')
      expect(directCancel.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

      /* 2. Bridge cancel_goal_and_sessions cancels active goal + bound sessions with 0 new sessions created */
      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.dispatchDshTask = async () => {
        createdSessionCount += 1
        return {
          ok: true,
          value: {
            taskId: `task-run-${createdSessionCount}`,
            sessionId: `sess-run-${createdSessionCount}`,
            title: '长耗时核验',
            status: 'running',
            updatedAt: Date.now(),
          },
        }
      }

      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const gCreate = (await (
        await fetch(`${base}/api/react/goals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: '核验手机当前实际情况',
            objective: '多步核验',
            steps: [
              { title: '步骤1', kind: 'worker-session', prompt: 'run step 1' },
              { title: '步骤2', kind: 'worker-session', prompt: 'run step 2' },
            ],
          }),
        })
      ).json()) as { ok: boolean; goal: { goalId: string } }
      expect(gCreate.ok).toBe(true)
      await new Promise((r) => setTimeout(r, 80))
      const createdBeforeCancel = createdSessionCount

      /* R-5 Mechanical Guard: attempting to create a new ReAct goal to "终止/停止计划与会话" MUST be rejected with 0 new sessions! */
      const forbiddenCancelPlanRes = await fetch(`${base}/api/react/goals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: '终止核验手机当前实际情况计划并停止相关会话',
          objective: '取消当前正在运行的计划并停止旧会话',
          steps: [{ title: '终止旧会话', kind: 'worker-session', prompt: '停止旧会话' }],
        }),
      })
      expect(forbiddenCancelPlanRes.status).toBe(400)
      expect(createdSessionCount).toBe(createdBeforeCancel)

      /* Direct mechanical cancel_goal_and_sessions primitive */
      const cancelRes = await fetch(`${base}/api/control/cancel-goal-and-sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ goalId: gCreate.goal.goalId, reason: 'user-requested-stop' }),
      })
      expect(cancelRes.status).toBe(200)
      const cancelJson = (await cancelRes.json()) as {
        ok: boolean
        newSessionsCreated: number
        cancelledGoalIds: string[]
        cancelledSessionIds: string[]
        receipts: Array<{ state: string }>
      }
      expect(cancelJson.ok).toBe(true)
      expect(cancelJson.newSessionsCreated).toBe(0)
      expect(cancelJson.cancelledGoalIds).toContain(gCreate.goal.goalId)
      expect(createdSessionCount).toBe(createdBeforeCancel)
      expect(cancelJson.receipts.some((r) => r.state === 'quiescent')).toBe(true)

      /* All sub-steps of cancelled goal must atomically converge out of running/dispatched/pending */
      const gAfter = (await (await fetch(`${base}/api/react/goals/${encodeURIComponent(gCreate.goal.goalId)}`)).json()) as {
        goal: { status: string; steps: Array<{ status: string }> }
      }
      expect(gAfter.goal.status).toBe('cancelled')
      expect(gAfter.goal.steps.every((s) => s.status === 'cancelled' || s.status === 'completed' || s.status === 'failed')).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C15-3: Race-free sensory stop-drain — stopping camera or screen WHILE firstSample is in flight NEVER resurrects interval, drops late frames, yields 0 post-stop captures, and mic uses monotonic token', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-c15-3-'))
    const sensoryMod = await importExternal('amadeus-sensory-stream\\index.js')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    let videoCalls = 0
    let screenCalls = 0

    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(sensoryMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        videoCaptureFn: async () => {
          videoCalls += 1
          await new Promise((r) => setTimeout(r, 140)) /* simulate slow Python OpenCV grab */
          return { ok: true, imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', width: 640, height: 480 }
        },
        screenCaptureFn: async () => {
          screenCalls += 1
          await new Promise((r) => setTimeout(r, 140)) /* simulate slow PIL grab */
          return { ok: true, imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', width: 1280, height: 720, screenHash: `h-${screenCalls}` }
        },
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Start video AND immediately call /stop WHILE firstSample is still awaiting! */
      const startVidPromise = fetch(`${base}/api/sensory/video/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intervalMs: 60 }),
      })
      await new Promise((r) => setTimeout(r, 30))
      const stopVidRes = await fetch(`${base}/api/sensory/video/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'user-stop-during-init' }),
      })
      expect(stopVidRes.status).toBe(200)
      await startVidPromise

      const videoCallsRightAfterStop = videoCalls
      await new Promise((r) => setTimeout(r, 350))
      /* MUST have ZERO resurrected interval captures after stop! */
      expect(videoCalls).toBe(videoCallsRightAfterStop)

      /* Same race test for screen observe! */
      const startScrPromise = fetch(`${base}/api/sensory/screen/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intervalMs: 60 }),
      })
      await new Promise((r) => setTimeout(r, 30))
      const stopScrRes = await fetch(`${base}/api/sensory/screen/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'user-stop-screen-during-init' }),
      })
      expect(stopScrRes.status).toBe(200)
      await startScrPromise

      const screenCallsRightAfterStop = screenCalls
      await new Promise((r) => setTimeout(r, 350))
      expect(screenCalls).toBe(screenCallsRightAfterStop)

      /* Verify /api/sensory/diagnostics reports zero active timers, zero child procs, zero buffered frames */
      const diagRes = await fetch(`${base}/api/sensory/diagnostics`)
      expect(diagRes.status).toBe(200)
      const diagJson = (await diagRes.json()) as {
        ok: boolean
        video: { active: boolean; timerActive: boolean; activeChildProcs: number; bufferedFrames: number }
        screen: { active: boolean; timerActive: boolean; activeChildProcs: number; bufferedFrames: number }
      }
      expect(diagJson.ok).toBe(true)
      expect(diagJson.video).toMatchObject({ active: false, timerActive: false, activeChildProcs: 0, bufferedFrames: 0 })
      expect(diagJson.screen).toMatchObject({ active: false, timerActive: false, activeChildProcs: 0, bufferedFrames: 0 })

      /* Client & Desk-Pet micToken guard present against post-getUserMedia leak */
      const clientSrc = readFileSync(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
      const petSrc = readFileSync(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'web', 'pet.html'), 'utf8')
      expect(clientSrc).toContain('micToken')
      expect(petSrc).toContain('micToken')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C15-4: Amadeus UI & Desk-Pet bind typography to DSH --dsh-content-font-size and --dsh-font-family-text with relative scaling', () => {
    const clientSrc = readFileSync(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
    const petSrc = readFileSync(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'web', 'pet.html'), 'utf8')

    expect(clientSrc).toContain('--dsh-content-font-size')
    expect(clientSrc).toContain('--dsh-font-family-text')
    expect(clientSrc).toContain('--dsh-font-family-code')
    expect(clientSrc).toContain('--ama-font-base:var(--dsh-content-font-size')
    expect(clientSrc).toContain('font-size:var(--ama-font-base)')

    /* Ensure the NATIVE_STYLE_CSS block no longer uses fixed px font-size declarations */
    const cssMatch = /const NATIVE_STYLE_CSS = `([\s\S]*?)`/.exec(clientSrc)
    expect(cssMatch).not.toBeNull()
    const cssText = cssMatch![1]!
    const fixedPxFontMatches = cssText.match(/font-size\s*:\s*\d+(?:\.\d+)?px/g) || []
    expect(fixedPxFontMatches).toEqual([])

    /* Desk-pet also supports DSH font-size alignment */
    expect(petSrc).toContain('--dsh-content-font-size')
  })
})
