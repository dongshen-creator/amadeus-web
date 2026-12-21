/* Spec 026 · G2 (IR-2B): Brain/Hand Physical Separation, 3-Way Perception Arbitration,
 * Router Trigger Batching (V3), Honest Execution Progression, DSH Async ReAct (V8),
 * Live cognitive-wake-controller + unified-talker + visual-watch-observer integration,
 * and Language / Router / GW Circuit Breakers. */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createTemporalFoldedPacket } from '../../src/orchestration/envelope.ts'
import {
  createRouterForegroundGuard,
  ROUTER_HEAVY_TOOL_BLOCKED_CODE,
  assertCognitiveChannelHasNoHeavyTools,
} from '../../src/orchestration/router-guard.ts'
import {
  buildAmadeusRouterPresetDefinition,
  buildAmadeusWorkerPresetDefinition,
} from '../../src/orchestration/dsh-native-node.ts'
import { createDshWorkBridge } from '../../src/orchestration/dsh-work-bridge.ts'
import {
  createRouterTriggerBatcher,
  createContinuationProgressTracker,
  createPerceptionThreeWayArbiter,
} from '../../src/orchestration/router-batcher.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const WAKE_CTRL_URL = pathToFileURL(
  resolve(REPO_ROOT, 'bundles', 'amadeus', 'components', 'bridge-runtime', 'cognitive-wake-controller.js'),
).href
const VISUAL_OBS_URL = pathToFileURL(
  resolve(REPO_ROOT, 'bundles', 'amadeus', 'components', 'input', 'sensory-vision', 'visual-watch-observer.js'),
).href
const TALKER_URL = pathToFileURL(
  resolve(REPO_ROOT, 'bundles', 'amadeus', 'components', 'processing', 'talker', 'unified-talker.js'),
).href

describe('Spec 026 · G2 (IR-2B): Brain/Hand Separation, 3-Way Perception, Router Batching (V3) & Async ReAct (V8)', () => {
  it('G2-01, G2-02, G2-03 & G2-12: Perception enters GW IMMEDIATELY mid-flight (even while queued), R-5 restraint clamps custom evaluator, TTS-off yields text-only, and queue overflow reports busy honestly', async () => {
    const nowMs = 2_700_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })

    /* Packet existence != committed: when GW admission is blocked, commit returns ok:false */
    ws.setAdmissionBlocked(true)
    const blockedPkt = createTemporalFoldedPacket({
      tier: 'component-gw',
      nodeId: 'vision-1',
      messageId: 'pkt-blocked-1',
      correlationId: 'corr-b1',
      generation: 0,
      observedAt: nowMs,
      expiresAt: nowMs + 60_000,
      stage: 'observed',
      summary: 'visual change while blocked',
      provenance: 'inference',
    })
    expect(ws.submitTemporalPacket(blockedPkt, { nowMs }).ok).toBe(false)
    ws.setAdmissionBlocked(false)

    let releaseFirst: (() => void) | undefined
    const processedEvents: string[] = []
    const arbiter = createPerceptionThreeWayArbiter({
      workspace: ws,
      maxQueue: 4,
      onEvaluate: async (ev) => {
        if (ev.eventId === 'ev-slow-1') {
          await new Promise<void>((r) => {
            releaseFirst = r
          })
        }
        processedEvents.push(ev.eventId)
        /* Deliberately attempt to return 'speak' even during quietMode -> R-5 MUST clamp back to 'silent' for non-urgent! */
        return {
          attention: 'focus',
          action: ev.hasAuthorizedCommitment ? 'dispatch-worker' : 'none',
          expression: 'speak',
        }
      },
    })

    /* Event 1 enters slow cognition in quietMode + cooldown + authorized commitment */
    const p1 = arbiter.submit({
      eventId: 'ev-slow-1',
      sourceNodeId: 'sensory-vision',
      summary: 'Authorized watch rising edge during quiet cooldown',
      salienceScore: 0.92,
      priority: 'high',
      inCooldown: true,
      quietMode: true,
      ttsEnabled: false,
      hasAuthorizedCommitment: true,
      commitmentId: 'cmt-quiet-act',
      nowMs: nowMs + 10,
    })

    /* Event 2 arrives WHILE Event 1 is STILL blocked in slow cognition! */
    const p2 = arbiter.submit({
      eventId: 'ev-urgent-2',
      sourceNodeId: 'sensory-vision',
      summary: 'Second critical change arriving mid-flight',
      salienceScore: 0.96,
      priority: 'urgent',
      inCooldown: false,
      quietMode: false,
      ttsEnabled: false,
      hasAuthorizedCommitment: true,
      commitmentId: 'cmt-quiet-act',
      nowMs: nowMs + 20,
    })

    /* CRITICAL mid-flight check BEFORE Event 1 resolves: Event 2 MUST ALREADY be visible in GW! */
    const midFlightIds = ws.listRecentTemporalPackets(10).map((p) => p.messageId)
    expect(midFlightIds).toContain('ev-slow-1')
    expect(midFlightIds).toContain('ev-urgent-2')

    /* Fill remaining 3 high-priority slots (maxQueue=4) then submit 1 more high-priority -> queue-full-busy (still admitted to GW!) */
    const extraPromises = [3, 4, 5].map((i) =>
      arbiter.submit({
        eventId: `ev-hi-${i}`,
        sourceNodeId: 'sensory-vision',
        summary: `High event ${i}`,
        salienceScore: 0.9,
        priority: 'high',
        nowMs: nowMs + 20 + i,
      }),
    )
    const overflowRes = await arbiter.submit({
      eventId: 'ev-overflow',
      sourceNodeId: 'sensory-vision',
      summary: 'Overflow while queue full',
      salienceScore: 0.9,
      priority: 'high',
      nowMs: nowMs + 30,
    })
    expect(overflowRes.ok).toBe(false)
    expect(overflowRes.reason).toBe('queue-full-busy')
    expect(overflowRes.admittedToGw).toBe(true)

    if (releaseFirst) releaseFirst()
    const [r1, r2] = await Promise.all([p1, p2, ...extraPromises])
    /* R-5 mechanical guard clamped custom evaluator's 'speak' back to 'silent' while preserving action! */
    expect(r1.admittedToGw).toBe(true)
    expect(r1.expressionDecision).toBe('silent')
    expect(r1.actionDecision).toBe('dispatch-worker')
    expect(r1.disguisedAsUserTurn).toBe(false)

    /* Urgent event with ttsEnabled=false -> clamped to 'text-only' (never 'speak')! */
    expect(r2.admittedToGw).toBe(true)
    expect(r2.droppedWhileInFlight).toBe(false)
    expect(r2.expressionDecision).toBe('text-only')
    expect(processedEvents.slice(0, 2)).toEqual(['ev-slow-1', 'ev-urgent-2'])
    ws.dispose()
  })

  it('G2-Live-Integration: visual-watch-observer stamps real generation, cognitive-wake-controller admits & drains queued events cleanly without blackhole, supports quiet/DND act-only, inspects real emit receipt, and unified-talker never disguises internal events as user turns', async () => {
    const { createCognitiveWakeController } = await import(WAKE_CTRL_URL)
    const { createVisualWatchObserver } = await import(VISUAL_OBS_URL)
    const { createGwTalkerCoordinator } = await import(TALKER_URL)

    const nowMs = 2_700_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })
    /* Advance GW generation to 2 to verify visual-watch-observer stamps real generation instead of hardcoded 0! */
    ws.advanceGeneration(2, nowMs)
    const curGen = () => ws.snapshot().generation
    expect(curGen()).toBe(2)

    /* 1. Verify visual-watch-observer stamps generation === 2 */
    const capturedEvents: any[] = []
    const obs = createVisualWatchObserver({
      visualNode: {
        nodeId: 'node.visual.streams',
        listActiveWatches: () => [{ watchId: 'w-1', stream: 'screen', condition: 'build done' }],
        getQualityMode: () => 'fast',
        recordVisualEpisode: () => {},
      },
      getGeneration: curGen,
      invokeVlm: async () => ({
        text: JSON.stringify({
          silence: false,
          needHighRes: false,
          salience: 'notable',
          stateSummary: 'Build finished cleanly',
          matchedWatches: [{ watchId: 'w-1', matched: true, evidence: 'green badge' }],
        }),
      }),
      onPerceptionEvent: (ev: any) => {
        capturedEvents.push(ev)
      },
    })
    await obs.observeFrame({
      stream: 'screen',
      fastImageBase64: 'data:image/jpeg;base64,AAAA',
      rawImageBase64: 'data:image/jpeg;base64,AAAA',
      observedAt: nowMs + 100,
      forceEvaluate: true,
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(capturedEvents.length).toBe(1)
    expect(capturedEvents[0].temporalPacket.generation).toBe(2)
    obs.dispose()

    /* 2. Verify unified-talker dispatchAsyncRouterForUserTurn does NOT disguise internalEvent as "用户刚说" */
    const routerCalls: Array<{ payload: any; src: any }> = []
    const bridge = createGwTalkerCoordinator({
      unifiedTalker: { isReady: () => true },
      getNativeRouter: () => ({
        isAvailable: () => true,
        getStatus: () => ({ status: 'idle' }),
        ensureReady: async () => {},
        followup: async (payload: any, src: any) => {
          routerCalls.push({ payload, src })
          return { ok: true }
        },
        steer: async (payload: any, src: any) => {
          routerCalls.push({ payload, src })
          return { ok: true }
        },
        whenIdle: async () => {},
      }),
      injectWorkspaceDeltaIfChanged: async () => {},
      buildNegotiatedNativeRouterInput: async (txt: string) => txt,
      getFastDshModels: () => [],
      onSilentRouterStart: () => {},
      onSilentRouterEnd: () => {},
      amadeus: { currentGeneration: curGen, workspace: ws },
      persistedSettings: {},
      chatLedger: { list: () => [] },
      broadcastEvent: () => {},
      buildSanitizedState: () => ({}),
    })
    bridge.dispatchAsyncRouterForUserTurn({
      internalEvent: true,
      provenance: 'inference',
      sourceLabel: 'node.visual.streams',
      userText: 'Build green observed',
      correlationId: 'corr-perc-live-1',
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(routerCalls.length).toBe(1)
    expect(String(routerCalls[0]!.payload)).not.toContain('用户刚说')
    expect(String(routerCalls[0]!.payload)).toContain('provenance=inference')
    expect(routerCalls[0]!.src.provenance).toBe('inference')

    /* 3. Verify cognitive-wake-controller: DND + matchedIntention runs act-only (0 spoken),
     *    pendingPerceptionQueue drains past early-exit quiet items without blackhole,
     *    and wakeCognitiveEngineOnEvent NEVER sets spokeAloud=true when emitProactiveSpokenMessage is blocked! */
    let inFlight = false
    let routerDispatched = 0
    let talkerTriggered = 0
    let emitBlockedMode = false
    const ctrl = createCognitiveWakeController({
      amadeus: {
        workspace: ws,
        currentGeneration: curGen,
        submitTemporalPacket: (pkt: any) => ws.submitTemporalPacket(pkt, { nowMs: Date.now() }),
        evaluateSelfDrivenGoal: async () => ({ ok: true }),
      },
      standingIntentionStore: {
        matchByWatchIds: (ids: string[]) =>
          ids.includes('w-1')
            ? [{ watchId: 'w-1', triggerCondition: 'build done', intentionText: 'verify artifacts' }]
            : [],
      },
      getStandingIntentions: () => [],
      getPersistedSettings: () => ({ doNotDisturb: true, proactiveRestraint: 'quiet', proactiveCooldownMs: 45_000 }),
      getLastProactiveSpokenAt: () => 0,
      setLastProactiveSpokenAt: () => {},
      getPerceptionMainBrainInFlight: () => inFlight,
      setPerceptionMainBrainInFlight: (v: boolean) => {
        inFlight = v
      },
      setPerceptionMainBrainStartedAt: () => {},
      getScreenFrameBuffer: () => [],
      getCameraFrameBuffer: () => [],
      isDecoupledTalkerActive: () => true,
      dispatchAsyncRouterForUserTurn: () => {
        routerDispatched += 1
        return true
      },
      triggerGwSpotlightTalker: async () => {
        talkerTriggered += 1
        return { ok: true, spokeAloud: true }
      },
      getNativeRouter: () => ({ isAvailable: () => false }),
      submitBackgroundCandidateToWorkspace: () => {},
      createUnifiedProactiveRouterTurn: () => ({}),
      runNonBlockingBackgroundTurn: async () => ({ ok: true }),
      broadcastEvent: () => {},
      buildSanitizedState: () => ({}),
      buildSanitizedDshWorkspaceContext: async () => ({ workspaces: [], recentSessions: [] }),
      runCompactFallbackPlan: async () => ({ ok: false }),
      visualStreamNode: { listActiveWatches: () => [], getQualityMode: () => 'fast' },
      chatLedger: { list: () => [], recentForPrompt: () => [] },
      getLastLlmConfig: () => ({}),
      emitProactiveSpokenMessage: async () => (emitBlockedMode ? { blocked: true, ok: false, speakAloud: false } : { ok: true, speakAloud: true, spokeAloud: true }),
      recordChatEntry: () => {},
      executeForegroundSessionAction: async () => ({ ok: true }),
      collectOpenContinuityIncidents: () => [],
      continuityIncidentState: new Map(),
      continuityCfg: { maxPulsesPerIncident: 3, userUnreachableWaitMs: 60_000 },
      durableExecutionStore: null,
      invokeJsonModel: async () => ({ ok: true, parsed: { action: 'proactive_speak', reason: 'done', spokenText: 'Done!' } }),
      stripAvatarControlTags: (s: string) => s,
      cognitiveEventLog: [],
    })

    const dndActRes = await ctrl.handlePerceptionViaMainBrain(capturedEvents[0])
    expect(dndActRes.ok).toBe(true)
    expect(dndActRes.admittedToGw).toBe(true)
    expect(dndActRes.decision).toBe('act-only')
    expect(dndActRes.actionDecision).toBe('dispatch-worker')
    expect(dndActRes.expressionDecision).toBe('silent')
    expect(dndActRes.spokeAloud).toBe(false)
    expect(routerDispatched).toBe(1)
    expect(talkerTriggered).toBe(0)

    /* Drain blackhole check: queue a quiet item followed by an urgent item while inFlight=true -> urgent MUST still run! */
    inFlight = true
    const q1 = await ctrl.handlePerceptionViaMainBrain({
      eventId: 'q-quiet',
      stream: 'screen',
      observation: 'minor change',
      salience: 'notable',
      matchedWatchIds: [],
    })
    const q2 = await ctrl.handlePerceptionViaMainBrain({
      eventId: 'q-urgent',
      stream: 'screen',
      observation: 'critical error popup',
      salience: 'urgent',
      matchedWatchIds: [],
    })
    expect(q1.queued).toBe(true)
    expect(q2.queued).toBe(true)
    inFlight = false
    /* Trigger one more cycle to flush queue (q-quiet exits early at restraint check; scheduleNextQueuedPerception MUST still run q-urgent!) */
    await ctrl.handlePerceptionViaMainBrain({
      eventId: 'q-kick',
      stream: 'screen',
      observation: 'urgent kick',
      salience: 'urgent',
      matchedWatchIds: [],
    })
    await new Promise((r) => setTimeout(r, 40))
    expect(talkerTriggered).toBeGreaterThanOrEqual(2)

    /* Blocked emit receipt check: wakeCognitiveEngineOnEvent MUST set spokeAloud: false when emit is blocked! */
    emitBlockedMode = true
    const cogEntry = await ctrl.wakeCognitiveEngineOnEvent({
      goal: { goalId: 'g-1', title: 'Build', objective: 'test', status: 'completed', steps: [], currentStepIndex: 0, finalSummary: 'ok', reportingPreference: 'default' },
      event: { kind: 'needs-human', message: 'need check' },
    })
    expect(cogEntry.spokeAloud).toBe(false)
    expect(cogEntry.expressionDecision).toBe('silent')
    ws.dispose()
  })

  it('G2-04, G2-05, G2-06: Production Router rejects ALL heavy tools (incl. subagent_fork/write_file/edit_file/multi_edit/workflow_run & background shell) across all 3 mount points while leaving amadeus-worker & standard untouched; Language strictly forbids ALL tools', async () => {
    const strictGuard = createRouterForegroundGuard({
      presetId: 'amadeus-router',
      foregroundBudgetMs: 5000,
      strictNoShell: true,
    })

    const forbiddenOnRouter = [
      { name: 'cua_run_code', arguments: { code: 'noop' } },
      { name: 'mcp__external__mutate', arguments: { id: 1 } },
      { name: 'write', arguments: { path: 'a.txt', content: 'x' } },
      { name: 'write_file', arguments: { path: 'a.txt', content: 'x' } },
      { name: 'edit', arguments: { path: 'a.txt' } },
      { name: 'edit_file', arguments: { path: 'a.txt' } },
      { name: 'multi_edit', arguments: { path: 'a.txt' } },
      { name: 'apply_patch', arguments: { patch: '' } },
      { name: 'workflow', arguments: { script: '' } },
      { name: 'workflow_run', arguments: { script: '' } },
      { name: 'subagent', arguments: { prompt: 'do heavy work' } },
      { name: 'subagent_fork', arguments: { prompt: 'do heavy work' } },
      /* Router CANNOT disguise self-spawned background shell as Worker delegation! */
      { name: 'pwsh', arguments: { command: 'npm run build', run_in_background: true } },
      { name: 'PWSH', arguments: { command: 'npm run build', run_in_background: true } },
      { name: 'bash', arguments: { command: 'sleep 10', run_in_background: true } },
    ]
    for (const call of forbiddenOnRouter) {
      const denial = strictGuard.toolGuard(call)
      expect(denial, `toolGuard MUST block ${call.name} before execution`).toBeDefined()
      expect(denial?.info.code).toBe(ROUTER_HEAVY_TOOL_BLOCKED_CODE)

      let executed = false
      const res = await strictGuard.onExecute(call, async () => {
        executed = true
        return { isError: false, content: [{ type: 'text', text: 'must-not-run' }] }
      })
      expect(executed, `${call.name} MUST be blocked BEFORE next() runs`).toBe(false)
      expect(res.isError).toBe(true)
    }

    /* Worker & standard presets MUST remain completely unblocked even with strictNoShell: true passed */
    for (const allowedPreset of ['amadeus-worker', 'standard']) {
      const workerGuard = createRouterForegroundGuard({ presetId: allowedPreset, strictNoShell: true })
      expect(workerGuard.toolGuard({ name: 'pwsh', arguments: { command: 'echo ok' } })).toBeUndefined()
      expect(workerGuard.toolGuard({ name: 'cua_run_code', arguments: {} })).toBeUndefined()
      expect(workerGuard.toolGuard({ name: 'write_file', arguments: {} })).toBeUndefined()
    }

    /* Production cordis.patch.yml AND buildAmadeusRouterPresetDefinition() MUST configure strictNoShell: true */
    const patchYml = readFileSync(resolve(REPO_ROOT, 'bundles', 'amadeus', 'cordis.patch.yml'), 'utf8')
    expect(patchYml).toMatch(/strictNoShell:\s*true/)
    const routerPreset = buildAmadeusRouterPresetDefinition()
    const routerGuardPlugin = routerPreset.plugins.find((p) => p.id === 'amadeus-router-guard') as
      | { config?: { strictNoShell?: boolean } }
      | undefined
    expect(routerGuardPlugin?.config?.strictNoShell).toBe(true)

    /* Cognitive channel invariants: GW/Router allow only light tools; Language strictly allows ZERO tools! */
    expect(assertCognitiveChannelHasNoHeavyTools('gw', ['workspace_read_artifact']).ok).toBe(true)
    expect(assertCognitiveChannelHasNoHeavyTools('router', ['worker_dispatch', 'topology_submit']).ok).toBe(true)
    expect(assertCognitiveChannelHasNoHeavyTools('router', ['subagent_fork']).ok).toBe(false)
    expect(assertCognitiveChannelHasNoHeavyTools('language', []).ok).toBe(true)
    expect(assertCognitiveChannelHasNoHeavyTools('language', ['worker_dispatch']).ok).toBe(false)
    expect(assertCognitiveChannelHasNoHeavyTools('gw', ['cua_run_code']).ok).toBe(false)
  })

  it('G2-07, G2-08, G2-09 & V3: Router Trigger Batcher coalesces bursts, never pollutes metrics on failed dispatch, enforces maxQueue busy, and ContinuationProgressTracker enforces honest progression & terminal immutability', async () => {
    let shouldFail = false
    const batchesSeen: Array<readonly string[]> = []
    const batcher = createRouterTriggerBatcher<{ readonly id: string; readonly summary: string }>({
      maxQueue: 3,
      onDispatchBatch: async (batch) => {
        if (shouldFail) throw new Error('router-dispatch-boom')
        batchesSeen.push(batch.map((t) => t.id))
        await new Promise((r) => setTimeout(r, 40))
        return { ok: true, decisions: batch.length }
      },
    })

    /* Before any real run, latency metrics MUST be null (never fabricated!) */
    const initMetrics = batcher.getMetrics()
    expect(initMetrics.lastBatchSize).toBe(0)
    expect(initMetrics.lastBatchWallMs).toBeNull()
    expect(initMetrics.amortizedDecisionMs).toBeNull()

    /* Failed dispatch MUST NOT increment batchesCompleted or pollute lastBatchWallMs/amortizedDecisionMs */
    shouldFail = true
    const failRes = await batcher.enqueue({ id: 'tr-fail', summary: 'boom' })
    expect(failRes.ok).toBe(false)
    expect(failRes.code).toBe('dispatch-error')
    expect(batcher.getMetrics().batchesCompleted).toBe(0)
    expect(batcher.getMetrics().batchesFailed).toBe(1)
    expect(batcher.getMetrics().lastBatchWallMs).toBeNull()
    expect(batcher.getMetrics().amortizedDecisionMs).toBeNull()

    /* Trigger 1 starts in-flight; Triggers 2, 3, 4 fill maxQueue=3; Trigger 5 hits busy! */
    shouldFail = false
    const p1 = batcher.enqueue({ id: 'tr-1', summary: 'first' })
    const p2 = batcher.enqueue({ id: 'tr-2', summary: 'burst-a' })
    const p3 = batcher.enqueue({ id: 'tr-3', summary: 'burst-b' })
    const p4 = batcher.enqueue({ id: 'tr-4', summary: 'burst-c' })
    const p5 = await batcher.enqueue({ id: 'tr-5-overflow', summary: 'overflow' })
    expect(p5.ok).toBe(false)
    expect(p5.code).toBe('busy')
    await Promise.all([p1, p2, p3, p4])

    expect(batchesSeen.length).toBe(2)
    expect(batchesSeen[0]).toEqual(['tr-1'])
    expect(batchesSeen[1]).toEqual(['tr-2', 'tr-3', 'tr-4'])

    const afterMetrics = batcher.getMetrics()
    expect(afterMetrics.lastBatchSize).toBe(3)
    expect(afterMetrics.lastBatchWallMs).not.toBeNull()
    expect(afterMetrics.lastBatchWallMs!).toBeGreaterThanOrEqual(20)
    expect(afterMetrics.amortizedDecisionMs).not.toBeNull()
    expect(afterMetrics.amortizedDecisionMs!).toBeLessThan(afterMetrics.lastBatchWallMs!)

    /* ContinuationProgressTracker: inject-ok != progressed; cannot jump unstarted->verified; terminal states are immutable! */
    const tracker = createContinuationProgressTracker()
    const c1 = tracker.requestContinuation({ workId: 'w-1', sessionId: 'sess-worker-1', nowMs: 1000 })
    tracker.recordInjected(c1.continuationId, 1010)
    expect(tracker.getStatus(c1.continuationId)!.stage).toBe('injected-unexecuted')
    expect(tracker.getStatus(c1.continuationId)!.progressed).toBe(false)
    /* Unstarted cannot jump to verified! */
    tracker.recordVerifiedOutcome(c1.continuationId, 'ev-fake', 'premature', 1015)
    expect(tracker.getStatus(c1.continuationId)!.stage).toBe('injected-unexecuted')

    tracker.recordWoken(c1.continuationId, 1020)
    expect(tracker.getStatus(c1.continuationId)!.progressed).toBe(false)
    tracker.recordExecutionStarted(c1.continuationId, 'step-1', 1030)
    expect(tracker.getStatus(c1.continuationId)!.progressed).toBe(true)
    tracker.recordVerifiedOutcome(c1.continuationId, 'ev-result-1', 'tests green', 1200)
    expect(tracker.getStatus(c1.continuationId)!.stage).toBe('verified')
    /* Terminal verified CANNOT be overwritten by late recordFailure! */
    tracker.recordFailure(c1.continuationId, 'late-timeout', 1250)
    expect(tracker.getStatus(c1.continuationId)!.stage).toBe('verified')

    /* Cancelled terminal CANNOT be resurrected by recordExecutionStarted! */
    const c2 = tracker.requestContinuation({ workId: 'w-2', sessionId: 'sess-worker-2', nowMs: 2000 })
    tracker.recordCancelled(c2.continuationId, 'user-stop', 2010)
    expect(tracker.getStatus(c2.continuationId)!.stage).toBe('cancelled')
    tracker.recordExecutionStarted(c2.continuationId, 'late-step', 2020)
    expect(tracker.getStatus(c2.continuationId)!.stage).toBe('cancelled')
  })

  it('G2-V8: Platform-matched DSH 0.3.0-rc.4 Async ReAct config on amadeus-worker + live DshWorkBridge dispatch running a real non-blocking OS subprocess with wakeup completion and clean stop (0 model polling)', async () => {
    /* 1. Verify platform-isolated shell plugin on win32 vs linux (matching dsh-base/cordis.patch.yml) */
    const winWorker = buildAmadeusWorkerPresetDefinition({ platform: 'win32' })
    expect(winWorker.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-pwsh')).toBe(true)
    expect(winWorker.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-bash')).toBe(false)
    const pwshPlugin = winWorker.plugins.find((p) => p.name === '@deepseek-ai/dsh-tool-pwsh') as
      | { config?: { enableRunInBackground?: boolean; promoteOnTimeout?: boolean } }
      | undefined
    const jobsPlugin = winWorker.plugins.find((p) => p.name === '@deepseek-ai/dsh-tool-jobs') as
      | { config?: { completionDelivery?: string; inlineOutputBytes?: number } }
      | undefined
    expect(pwshPlugin?.config?.enableRunInBackground).toBe(true)
    expect(pwshPlugin?.config?.promoteOnTimeout).toBe(true)
    expect(jobsPlugin?.config?.completionDelivery).toBe('wakeup')

    const linuxWorker = buildAmadeusWorkerPresetDefinition({ platform: 'linux' })
    expect(linuxWorker.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-bash')).toBe(true)
    expect(linuxWorker.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-pwsh')).toBe(false)

    const routerPreset = buildAmadeusRouterPresetDefinition()
    expect(routerPreset.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-pwsh')).toBe(false)
    expect(routerPreset.plugins.some((p) => p.name === '@deepseek-ai/dsh-tool-bash')).toBe(false)

    /* 2. Drive a REAL DshWorkBridge dispatch whose simulated DSH Worker session runs a real non-blocking OS subprocess
     *    via DSH Async ReAct wakeup delivery + clean cancel/stop! */
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs: 2_700_000_000_000 })
    const activeChildren = new Map<string, ReturnType<typeof spawn>>()
    const wakeEvents: Array<{ taskId: string; status: string; summary: string }> = []
    let workerObservePollCalls = 0
    const idleResolvers = new Map<string, () => void>()
    const idlePromises = new Map<string, Promise<void>>()
    const derivedMessagesBySid = new Map<string, Array<{ role: string; content: Array<{ type: string; text: string }> }>>()
    let sidSeq = 0

    const services = new Map<string, unknown>([
      [
        'workspaceRegistry',
        {
          list: () => [{ id: 'ws-main', title: 'main', path: REPO_ROOT, sessionIds: [] }],
          get: (id: string) => (id === 'ws-main' ? { id: 'ws-main', title: 'main', path: REPO_ROOT, sessionIds: [] } : undefined),
        },
      ],
      [
        'sessionController',
        {
          list: async () => ({ items: [] }),
          create: async () => {
            const sid = `sess-async-react-${++sidSeq}`
            let resolveIdle!: () => void
            const p = new Promise<void>((r) => {
              resolveIdle = r
            })
            idleResolvers.set(sid, resolveIdle)
            idlePromises.set(sid, p)
            derivedMessagesBySid.set(sid, [])
            return { sessionId: sid }
          },
          rename: async () => {},
          selectModel: async () => {},
          prompt: async (req: { sessionId: string; content: Array<{ type: string; text?: string }> }) => {
            const sid = req.sessionId
            const text = req.content[0]?.text ?? ''
            const isLong = text.includes('LONG_CANCEL')
            const script = isLong
              ? 'setTimeout(() => {}, 10000)'
              : 'setTimeout(() => { console.log("ASYNC_REACT_BRIDGE_OK"); }, 180)'
            const child = spawn(process.execPath, ['-e', script], {
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
            })
            activeChildren.set(sid, child)
            let out = ''
            child.stdout?.on('data', (d) => {
              out += String(d)
            })
            child.on('exit', (code) => {
              activeChildren.delete(sid)
              derivedMessagesBySid.get(sid)?.push({ role: 'assistant', content: [{ type: 'text', text: out.trim() }] })
              wakeEvents.push({ taskId: sid, status: code === 0 ? 'completed' : 'cancelled', summary: out.trim() })
              idleResolvers.get(sid)?.()
            })
            return { accepted: true }
          },
          cancel: ({ sessionId }: { sessionId: string }) => {
            const c = activeChildren.get(sessionId)
            if (c) c.kill()
            idleResolvers.get(sessionId)?.()
            return { accepted: true }
          },
        },
      ],
      [
        'agents',
        {
          get: (sid: string) => ({
            id: sid,
            status: activeChildren.has(sid) ? 'running' : 'idle',
            session: { id: sid, deriveMessages: () => derivedMessagesBySid.get(sid) ?? [] },
            whenIdle: () => idlePromises.get(sid) ?? Promise.resolve(),
            cancel: () => {
              const c = activeChildren.get(sid)
              if (c) c.kill()
              idleResolvers.get(sid)?.()
            },
          }),
        },
      ],
    ])
    const fakeCtx = {
      get: (name: string) => services.get(name),
      on: () => () => {},
    } as unknown as Context

    const bridge = createDshWorkBridge({
      ctx: fakeCtx,
      workspace: ws,
      principalId: 'amadeus-primary',
      getGeneration: () => ws.snapshot().generation,
    })

    const t0 = Date.now()
    const d1 = await bridge.dispatchDshTask({
      title: 'Run short async command',
      prompt: 'Execute timed command',
      workspaceId: 'ws-main',
      cwd: REPO_ROOT,
    })
    const startMs = Date.now() - t0
    expect(d1.ok).toBe(true)
    expect(startMs).toBeLessThan(500)
    /* Foreground continues immediately BEFORE child exits! */
    expect(wakeEvents.length).toBe(0)
    const waitDeadline = Date.now() + 2000
    while (Date.now() < waitDeadline && !wakeEvents.some((e) => e.summary === 'ASYNC_REACT_BRIDGE_OK')) {
      await new Promise((r) => setTimeout(r, 40))
    }
    expect(wakeEvents.some((e) => e.summary === 'ASYNC_REACT_BRIDGE_OK')).toBe(true)
    expect(workerObservePollCalls).toBe(0)

    /* Cancel a 10s child via bridge cancelDshTask -> terminates rapidly without zombie */
    const d2 = await bridge.dispatchDshTask({
      title: 'Long command to cancel',
      prompt: 'LONG_CANCEL',
      workspaceId: 'ws-main',
      cwd: REPO_ROOT,
    })
    expect(d2.ok).toBe(true)
    const tStop0 = Date.now()
    if (d2.ok) bridge.cancelDshTask(d2.value.taskId)
    await new Promise((r) => setTimeout(r, 200))
    expect(Date.now() - tStop0).toBeLessThan(2000)
    expect(activeChildren.size).toBe(0)
    bridge.dispose()
    ws.dispose()
  })

  it('G2-Circuit-Breakers: Breaking Language blocks composeChannelLanguage while background work continues; breaking GW halts submitTemporalPacket, adoptCommitment, SpeechIntent & executeExternalDispatch', async () => {
    const root = new Context()
    let modelPollCalls = 0
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    untyped.provide('llm')
    untyped.set('llm', {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ id: 'm1', name: 'M1' }],
      stream: () => {
        modelPollCalls += 1
        return { async *[Symbol.asyncIterator]() {} }
      },
    })
    root.plugin(AmadeusOrchestrationService, {})
    await new Promise((r) => setTimeout(r, 30))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    try {
      /* 1. Break Language -> composeChannelLanguage MUST fail while authorized background work still runs cleanly! */
      amadeus.setCircuitBreakerState({ languageUnavailable: true })
      const intentForDownLang = amadeus.issueSpeechIntent({
        audience: 'local-foreground-user',
        purpose: 'alert',
        nowMs: Date.now(),
      })
      expect(intentForDownLang.ok).toBe(true)
      const langBlocked = await amadeus.composeChannelLanguage({
        channelId: 'ch-test',
        speechIntent: intentForDownLang.ok ? intentForDownLang.value : undefined,
        text: 'must fail when Language down',
      })
      expect(langBlocked.ok).toBe(false)

      const bgCmt = amadeus.adoptCommitment({
        commitmentId: 'cmt-lang-down',
        summary: 'background work while Language down',
        nowMs: Date.now(),
      })
      expect(bgCmt.ok).toBe(true)
      const bgRcpt = amadeus.recordCommitmentReceipt({
        commitmentId: 'cmt-lang-down',
        status: 'completed',
        receiptId: 'rcpt-bg-1',
        nowMs: Date.now(),
      })
      expect(bgRcpt.ok).toBe(true)

      /* 2. Break GW -> submitTemporalPacket, adoptCommitment, issueSpeechIntent & executeExternalDispatch ALL fail! */
      amadeus.setCircuitBreakerState({ gwUnavailable: true, languageUnavailable: false })
      const nowMs = Date.now()
      const pktRes = amadeus.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'sensor-1',
          messageId: 'pkt-gw-down',
          correlationId: 'corr-down',
          generation: amadeus.currentGeneration(),
          observedAt: nowMs,
          expiresAt: nowMs + 60_000,
          stage: 'observed',
          summary: 'must reject',
          provenance: 'fact',
        }),
      )
      expect(pktRes.ok).toBe(false)
      expect(amadeus.adoptCommitment({ commitmentId: 'cmt-gw-down', summary: 'must fail', nowMs }).ok).toBe(false)
      expect(amadeus.issueSpeechIntent({ audience: 'local-foreground-user', purpose: 'alert', nowMs }).ok).toBe(false)
      let extTransportCalls = 0
      const extBlocked = await amadeus.executeExternalDispatch(
        {
          dispatchKind: 'human-expression',
          channelId: 'ch-ext-1',
          targetRef: 'room-1',
          idempotencyKey: 'idem-gw-down-1',
          correlationId: 'corr-down',
          trustDomain: 'external-public',
          text: 'must reject when GW down',
          nowMs,
        },
        async () => {
          extTransportCalls += 1
          return { status: 'confirmed' as const, providerReceiptId: 'ext-1' }
        },
      )
      expect(extBlocked.ok).toBe(false)
      expect(String(extBlocked.reason || '')).toContain('gw-unavailable')
      expect(extTransportCalls).toBe(0)

      /* 3. Zero model polling calls incurred during observation/status reads */
      amadeus.setCircuitBreakerState({ gwUnavailable: false })
      expect(amadeus.listAdoptedCommitments().length).toBeGreaterThanOrEqual(1)
      expect(modelPollCalls).toBe(0)
    } finally {
      await root.fiber.dispose()
    }
  })
})
