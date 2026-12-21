/* Spec 026 · G1 (IR-2A): Commitments, Grants, Thread & Many-to-Many Subscriptions,
 * Two-Level Event Filtering (V4 Fast/Slow Path), Watch Scope Governance & Circuit Breakers. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import {
  createThreadSubscriptionEngine,
  migrateLegacyWatchPolicies,
} from '../../src/orchestration/thread-subscriptions.ts'

const EXTERNAL_ROOT = '<AMADEUS_STUDIO_ROOT>'
async function importExternal(rel: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(EXTERNAL_ROOT, rel)).href)) as Record<string, unknown>
}

describe('Spec 026 · G1 (IR-2A): Commitments, Threads, Many-to-Many Subscriptions & Two-Level Filtering', () => {
  it('G1-01 & G1-02: Authorized Thread follow-ups route directly to subscribed Workers without duplicate tasks; context-only NEVER mints action grants', () => {
    const nowMs = 2_600_000_000_000
    const engine = createThreadSubscriptionEngine({ principalId: 'amadeus-primary', now: () => nowMs })

    const t1 = engine.ensureThread({
      sourceId: 'source-repo-a',
      externalThreadKey: 'pr-42',
      title: 'PR #42 Build',
      nowMs,
    })
    const t2 = engine.ensureThread({
      sourceId: 'source-repo-a',
      externalThreadKey: 'pr-99',
      title: 'PR #99 Docs',
      nowMs,
    })
    /* Many-to-many: worker-1 subscribes to 2 Threads (action on t1, context-only on t2); worker-2 also subscribes to t1 */
    const subW1T1 = engine.subscribe({
      threadId: t1.threadId,
      workerId: 'worker-1',
      commitmentId: 'cmt-pr42',
      mode: 'action',
      allowedScope: { actions: ['run-tests', 'report-status'], sourceIds: ['source-repo-a'] },
      grantRevision: 1,
      nowMs,
    })
    const subW1T2 = engine.subscribe({
      threadId: t2.threadId,
      workerId: 'worker-1',
      commitmentId: 'cmt-pr42',
      mode: 'context-only',
      allowedScope: { actions: [], sourceIds: ['source-repo-a'] },
      grantRevision: 1,
      nowMs,
    })
    const subW2T1 = engine.subscribe({
      threadId: t1.threadId,
      workerId: 'worker-2',
      commitmentId: 'cmt-pr42-audit',
      mode: 'action',
      allowedScope: { actions: ['audit-diff'], sourceIds: ['source-repo-a'] },
      grantRevision: 1,
      nowMs,
    })
    expect(subW1T1.ok && subW1T2.ok && subW2T1.ok).toBe(true)
    expect(engine.listWorkerSubscriptions('worker-1').length).toBe(2)
    expect(engine.listThreadSubscriptions(t1.threadId).length).toBe(2)

    /* Follow-up event on t1 routes directly to both subscribed workers WITHOUT requesting new task creation */
    const d1 = engine.ingestEvent({
      sourceId: 'source-repo-a',
      externalThreadKey: 'pr-42',
      cursorId: 'cur-101',
      eventId: 'ev-101',
      sideEffectId: 'se-101',
      eventType: 'comment',
      senderId: 'alice-gh-1',
      senderDisplayName: 'Alice',
      summary: 'Please re-run unit tests on commit abc',
      requestedAction: 'run-tests',
      observedAt: nowMs + 10,
    })
    expect(d1.ok).toBe(true)
    expect(d1.duplicate).toBe(false)
    expect(d1.shouldCreateNewTask).toBe(false)
    expect(d1.routedToWorkers.map((r) => r.workerId).sort()).toEqual(['worker-1', 'worker-2'])
    const w1Route = d1.routedToWorkers.find((r) => r.workerId === 'worker-1')!
    expect(w1Route.actionAuthorized).toBe(true)
    expect(w1Route.grantsNewAction).toBe(false)

    /* Event on context-only thread t2 delivers context ONLY and NEVER grants action authorization */
    const d2 = engine.ingestEvent({
      sourceId: 'source-repo-a',
      externalThreadKey: 'pr-99',
      cursorId: 'cur-201',
      eventId: 'ev-201',
      sideEffectId: 'se-201',
      eventType: 'comment',
      senderId: 'bob-gh-2',
      senderDisplayName: 'Bob',
      summary: 'Background doc note mentioning run-tests',
      requestedAction: 'run-tests',
      observedAt: nowMs + 20,
    })
    expect(d2.ok).toBe(true)
    const w1CtxRoute = d2.routedToWorkers.find((r) => r.workerId === 'worker-1')!
    expect(w1CtxRoute.mode).toBe('context-only')
    expect(w1CtxRoute.actionAuthorized).toBe(false)
    expect(w1CtxRoute.grantsNewAction).toBe(false)
  })

  it('G1-03 & G1-08: Stable event identity separates cursor/event/sideEffect across random replay IDs; cross-source identities with same display name NEVER merge', () => {
    const nowMs = 2_600_001_000_000
    const engine = createThreadSubscriptionEngine({ principalId: 'amadeus-primary', now: () => nowMs })
    const tA = engine.ensureThread({ sourceId: 'source-chat-alpha', externalThreadKey: 'room-1', title: 'Alice', nowMs })
    const tB = engine.ensureThread({ sourceId: 'source-chat-beta', externalThreadKey: 'room-1', title: 'Alice', nowMs })
    expect(tA.threadId).not.toBe(tB.threadId)

    engine.subscribe({
      threadId: tA.threadId,
      workerId: 'worker-alpha',
      commitmentId: 'cmt-alpha',
      mode: 'action',
      allowedScope: { actions: ['reply'], sourceIds: ['source-chat-alpha'] },
      grantRevision: 1,
      nowMs,
    })

    /* Same cursorId + sourceId replayed with DIFFERENT random eventId AND different/missing sideEffectId MUST still be caught as duplicate! */
    const first = engine.ingestEvent({
      sourceId: 'source-chat-alpha',
      externalThreadKey: 'room-1',
      cursorId: 'seq-555',
      eventId: 'rand-id-aaa',
      sideEffectId: 'fx-reply-555',
      eventType: 'message',
      senderId: 'uid-1',
      senderDisplayName: 'Alice',
      summary: 'Deploy status?',
      requestedAction: 'reply',
      observedAt: nowMs + 10,
    })
    expect(first.duplicate).toBe(false)
    expect(first.routedToWorkers.length).toBe(1)

    const replayCursorOnly = engine.ingestEvent({
      sourceId: 'source-chat-alpha',
      externalThreadKey: 'room-1',
      cursorId: 'seq-555',
      eventId: 'rand-id-bbb',
      sideEffectId: 'fx-different-999',
      eventType: 'message',
      senderId: 'uid-1',
      senderDisplayName: 'Alice',
      summary: 'Deploy status?',
      requestedAction: 'reply',
      observedAt: nowMs + 12,
    })
    expect(replayCursorOnly.duplicate).toBe(true)
    expect(replayCursorOnly.routedToWorkers.length).toBe(0)

    /* Restart reconciliation via reconcileProcessedIdentity (source-level wildcard cursor) MUST block subsequent replay! */
    const restarted = createThreadSubscriptionEngine({ principalId: 'amadeus-primary', now: () => nowMs + 50 })
    const tARestart = restarted.ensureThread({ sourceId: 'source-chat-alpha', externalThreadKey: 'room-1', title: 'Alice', nowMs: nowMs + 50 })
    restarted.subscribe({
      threadId: tARestart.threadId,
      workerId: 'worker-alpha',
      commitmentId: 'cmt-alpha',
      mode: 'action',
      allowedScope: { actions: ['reply'], sourceIds: ['source-chat-alpha'] },
      grantRevision: 1,
      nowMs: nowMs + 50,
    })
    restarted.reconcileProcessedIdentity({ sourceId: 'source-chat-alpha', cursorId: 'seq-777' })
    const postReconcileReplay = restarted.ingestEvent({
      sourceId: 'source-chat-alpha',
      externalThreadKey: 'room-1',
      cursorId: 'seq-777',
      eventId: 'rand-after-restart',
      eventType: 'message',
      senderId: 'uid-1',
      senderDisplayName: 'Alice',
      summary: 'Old event replayed after restart',
      requestedAction: 'reply',
      observedAt: nowMs + 55,
    })
    expect(postReconcileReplay.duplicate).toBe(true)
    expect(postReconcileReplay.routedToWorkers.length).toBe(0)

    /* Distinct source with identical senderDisplayName 'Alice' and externalThreadKey 'room-1' MUST NOT route into worker-alpha! */
    const otherSourceEv = engine.ingestEvent({
      sourceId: 'source-chat-beta',
      externalThreadKey: 'room-1',
      cursorId: 'seq-1',
      eventId: 'ev-beta-1',
      sideEffectId: 'fx-beta-1',
      eventType: 'message',
      senderId: 'uid-999',
      senderDisplayName: 'Alice',
      summary: 'Deploy status?',
      requestedAction: 'reply',
      observedAt: nowMs + 15,
    })
    expect(otherSourceEv.routedToWorkers.some((r) => r.workerId === 'worker-alpha')).toBe(false)
    expect(otherSourceEv.threadId).toBe(tB.threadId)
  })

  it('G1-04 & G1-05: Two-level Fast/Slow filtering enforces explicit Watch scope (no silent global upgrade), quarantines legacy unscoped policies, and isolates per-activity lineage budgets', async () => {
    const nowMs = 2_600_002_000_000
    const engine = createThreadSubscriptionEngine({ principalId: 'amadeus-primary', now: () => nowMs })

    /* Unscoped / global-by-omission watch MUST be rejected rather than silently upgraded to global! */
    const badWatch = engine.addSemanticWatchPolicy({
      policyId: 'w-unscoped',
      naturalDirective: '盯着构建进度',
      scope: {} as any,
      nowMs,
    })
    expect(badWatch.ok).toBe(false)
    if (!badWatch.ok) expect(badWatch.code).toBe('scope-required')

    /* Scoped watch strictly matches ONLY its bound target & expires cleanly */
    const goodWatch = engine.addSemanticWatchPolicy({
      policyId: 'w-scoped-1',
      naturalDirective: '只关注 sess-alpha 的构建失败信号',
      scope: {
        kind: 'session',
        principalId: 'amadeus-primary',
        targetSessionId: 'sess-alpha',
        commitmentId: 'cmt-build-alpha',
        eventTypes: ['build-log'],
        audience: 'local-foreground',
        expiresAt: nowMs + 60_000,
      },
      nowMs,
    })
    expect(goodWatch.ok).toBe(true)

    /* Unrelated session with similar topic text MUST fail Fast Path without invoking Slow Path model */
    let slowPathCalls = 0
    const unrelatedEval = await engine.evaluateTwoLevelFilter(
      {
        sourceId: 'sess-beta',
        targetSessionId: 'sess-beta',
        eventType: 'build-log',
        summary: '构建失败：unrelated session beta',
        observedAt: nowMs + 100,
      },
      async () => {
        slowPathCalls += 1
        return { matched: true, reason: 'should-not-run' }
      },
    )
    expect(unrelatedEval.fastPathPassed).toBe(false)
    expect(slowPathCalls).toBe(0)

    /* Matching target passes Fast Path and runs Slow Path semantic evaluator */
    const matchedEval = await engine.evaluateTwoLevelFilter(
      {
        sourceId: 'sess-alpha',
        targetSessionId: 'sess-alpha',
        eventType: 'build-log',
        summary: '构建失败：compile error',
        observedAt: nowMs + 120,
      },
      async () => {
        slowPathCalls += 1
        return { matched: true, reason: 'matched-build-failure' }
      },
    )
    expect(matchedEval.fastPathPassed).toBe(true)
    expect(matchedEval.matchedPolicyIds).toContain('w-scoped-1')
    expect(slowPathCalls).toBe(1)

    /* Expired watch policy MUST NOT pass Fast Path or invoke Slow Path */
    const expiredEval = await engine.evaluateTwoLevelFilter(
      {
        sourceId: 'sess-alpha',
        targetSessionId: 'sess-alpha',
        eventType: 'build-log',
        summary: '构建失败：after expiry',
        observedAt: nowMs + 120_000,
      },
      async () => {
        slowPathCalls += 1
        return { matched: true, reason: 'should-not-run-after-expiry' }
      },
    )
    expect(expiredEval.fastPathPassed).toBe(false)
    expect(slowPathCalls).toBe(1)

    /* Explicit removal revokes active watch policy immediately */
    expect(
      engine.addSemanticWatchPolicy({
        policyId: 'w-removable',
        naturalDirective: '临时可撤销观测',
        scope: { kind: 'session', principalId: 'amadeus-primary', targetSessionId: 'sess-alpha', expiresAt: nowMs + 300_000 },
        nowMs,
      }).ok,
    ).toBe(true)
    expect(engine.removeSemanticWatchPolicy('w-removable', nowMs + 10)).toBe(true)
    const afterRemoveEval = await engine.evaluateTwoLevelFilter(
      { sourceId: 'sess-alpha', targetSessionId: 'sess-alpha', eventType: 'build-log', summary: 'test', observedAt: nowMs + 20 },
      async () => ({ matched: true }),
    )
    expect(afterRemoveEval.matchedPolicyIds).not.toContain('w-removable')

    /* Legacy watchPolicies migration quarantines unscoped & timeless entries instead of letting them run */
    const mig = migrateLegacyWatchPolicies(
      [
        { targetSessionId: 'global', naturalDirective: '旧全局盯梢', active: true, updatedAt: nowMs - 10_000 },
        { targetSessionId: 'sess-legacy', naturalDirective: '无期限旧盯梢', active: true, updatedAt: nowMs - 10_000 },
        {
          targetSessionId: 'sess-modern',
          naturalDirective: '有期限有作用域的新盯梢',
          active: true,
          scope: { kind: 'session', principalId: 'amadeus-primary', targetSessionId: 'sess-modern' },
          expiresAt: nowMs + 120_000,
          revision: 1,
        },
      ],
      nowMs,
    )
    expect(mig.quarantined.length).toBe(2)
    expect(mig.quarantined.every((q) => q.status === 'quarantined-legacy')).toBe(true)
    expect(mig.active.length).toBe(1)
    expect(mig.active[0]!.targetSessionId).toBe('sess-modern')

    /* GlobalWorkspace self-driven lineage budgets MUST stay strictly isolated across distinct activities (no global lastSelfDrivenRootLineageId contamination!) */
    const ws = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxRunsPerLineage: 2, maxLineageDepth: 4 },
    })
    const a1 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'session-completed',
      sourceId: 'act-A',
      lineageId: 'lin-A',
      summary: 'A step 1',
      nowMs: nowMs + 10,
    })
    const a2 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'session-completed',
      sourceId: 'act-A',
      lineageId: 'lin-A',
      summary: 'A step 2',
      nowMs: nowMs + 20,
    })
    const a3 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'session-completed',
      sourceId: 'act-A',
      lineageId: 'lin-A',
      summary: 'A step 3',
      nowMs: nowMs + 30,
    })
    expect(a1.ok).toBe(true)
    expect(a2.ok).toBe(true)
    expect(a3.ok).toBe(false)
    expect(a3.code).toBe('lineage-budget-exhausted')

    /* Unrelated self-thought/activity B MUST NOT inherit lin-A's exhausted budget! */
    const b1 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'self-thought',
      sourceId: 'act-B',
      lineageId: 'lin-B',
      summary: 'B independent step 1',
      nowMs: nowMs + 40,
    })
    expect(b1.ok).toBe(true)
    ws.dispose()
  })

  it('G1-06, G1-07 & Circuit Breakers: Session death keeps commitment alive WITHOUT resurrecting old grants; human stop survives restart replay; unsubscribe & out-of-scope escalation circuit-break cleanly', () => {
    const nowMs = 2_600_003_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })

    /* Adopt commitment + bind Session-1 with grant-old */
    const adopted = ws.adoptCommitment({
      commitmentId: 'cmt-durable-1',
      summary: '持续跟进仓库构建并在失败时核查',
      grantRef: { grantId: 'grant-old-s1', scope: ['read-log'], grantedSessionId: 'sess-1', revision: 1 },
      boundSessionId: 'sess-1',
      nowMs,
    })
    expect(adopted.ok).toBe(true)

    /* Receipt preserves boundSessionId & grantRef metadata while alive; expired grant is rejected */
    const rcptAlive = ws.recordCommitmentReceipt({
      commitmentId: 'cmt-durable-1',
      status: 'assignment-started',
      receiptId: 'rcpt-alive-1',
      nowMs: nowMs + 50,
    })
    expect(rcptAlive.ok).toBe(true)
    if (rcptAlive.ok) {
      expect(rcptAlive.value.boundSessionId).toBe('sess-1')
      expect(rcptAlive.value.grantRef?.grantId).toBe('grant-old-s1')
    }

    const expiredGrantRes = ws.bindCommitmentSession(
      'cmt-durable-1',
      'sess-exp',
      { grantId: 'grant-expired-1', scope: ['read-log'], grantedSessionId: 'sess-exp', revision: 2, expiresAt: nowMs + 10 },
      nowMs + 60,
    )
    expect(expiredGrantRes.ok).toBe(false)
    if (!expiredGrantRes.ok) expect(expiredGrantRes.code).toBe('expired')

    /* Session-1 dies & its grants are revoked: commitment stays alive, old grant stays revoked even after binding Session-2! */
    const detached = ws.revokeCommitmentSession('cmt-durable-1', 'sess-1', 'session-ended', nowMs + 100)
    expect(detached.ok).toBe(true)
    if (detached.ok) {
      expect(detached.value.status).toBe('assignment-started')
      expect(detached.value.boundSessionId).toBeNull()
      expect(detached.value.revokedGrantIds).toContain('grant-old-s1')
    }
    const rebindWithOldGrant = ws.bindCommitmentSession('cmt-durable-1', 'sess-2', {
      grantId: 'grant-old-s1',
      scope: ['read-log'],
      grantedSessionId: 'sess-2',
      revision: 1,
    }, nowMs + 150)
    expect(rebindWithOldGrant.ok).toBe(false)
    if (!rebindWithOldGrant.ok) expect(rebindWithOldGrant.code).toBe('unauthorized')

    /* User stops commitment -> simulated restart snapshot + historical replay OR late receipt MUST NOT resurrect it! */
    const stopped = ws.stopCommitment('cmt-durable-1', 'user-stopped', nowMs + 200)
    expect(stopped.ok).toBe(true)
    const lateReceipt = ws.recordCommitmentReceipt({
      commitmentId: 'cmt-durable-1',
      status: 'assignment-started',
      receiptId: 'rcpt-late-after-stop',
      nowMs: nowMs + 210,
    })
    expect(lateReceipt.ok).toBe(false)
    if (!lateReceipt.ok) expect(lateReceipt.code).toBe('commitment-stopped')
    const serialized = ws.exportCommitmentState()

    const wsAfterRestart = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs: nowMs + 5_000 })
    wsAfterRestart.restoreCommitmentState(serialized)
    const replayAttempt = wsAfterRestart.adoptCommitment({
      commitmentId: 'cmt-durable-1',
      summary: '历史事件尝试重激活',
      nowMs: nowMs + 5_100,
    })
    expect(replayAttempt.ok).toBe(false)
    if (!replayAttempt.ok) expect(replayAttempt.code).toBe('commitment-stopped')

    /* Circuit Breakers on ThreadSubscriptionEngine:
     * (1) unsubscribe stops auto-delivery;
     * (2) out-of-scope action request is NOT swallowed by old commitment -> escalated to GW! */
    const engine = createThreadSubscriptionEngine({ principalId: 'amadeus-primary', now: () => nowMs })
    const th = engine.ensureThread({ sourceId: 'src-1', externalThreadKey: 'th-cb', title: 'CB Thread', nowMs })
    const sub = engine.subscribe({
      threadId: th.threadId,
      workerId: 'worker-cb',
      commitmentId: 'cmt-cb',
      mode: 'action',
      allowedScope: { actions: ['read-status'], sourceIds: ['src-1'] },
      grantRevision: 1,
      nowMs,
    })
    expect(sub.ok).toBe(true)

    const outOfScope = engine.ingestEvent({
      sourceId: 'src-1',
      externalThreadKey: 'th-cb',
      cursorId: 'cb-1',
      eventId: 'ev-cb-1',
      sideEffectId: 'se-cb-1',
      eventType: 'command',
      senderId: 'owner-1',
      senderDisplayName: 'Owner',
      summary: 'Please delete production table',
      requestedAction: 'delete-database',
      observedAt: nowMs + 10,
    })
    expect(outOfScope.needsGwReevaluation).toBe(true)
    expect(outOfScope.routedToWorkers.every((r) => !r.actionAuthorized)).toBe(true)
    if (sub.ok) {
      const hb = engine.handbackToGw({ subscriptionId: sub.value.subscriptionId, eventId: 'ev-cb-1', reason: 'out-of-scope-delete', nowMs: nowMs + 15 })
      expect(hb.ok && hb.queuedForGw).toBe(true)
      expect(engine.listHandbacks().some((h) => h.eventId === 'ev-cb-1')).toBe(true)
      expect(engine.unsubscribe(sub.value.subscriptionId, nowMs + 20)).toBe(true)
    }
    const afterUnsub = engine.ingestEvent({
      sourceId: 'src-1',
      externalThreadKey: 'th-cb',
      cursorId: 'cb-2',
      eventId: 'ev-cb-2',
      sideEffectId: 'se-cb-2',
      eventType: 'message',
      senderId: 'owner-1',
      senderDisplayName: 'Owner',
      summary: 'Follow-up after unsubscribe',
      requestedAction: 'read-status',
      observedAt: nowMs + 30,
    })
    expect(afterUnsub.routedToWorkers.length).toBe(0)
    expect(afterUnsub.shouldCreateNewTask).toBe(true)
    expect(afterUnsub.needsGwReevaluation).toBe(true)

    ws.dispose()
    wsAfterRestart.dispose()
  })

  it('G1-Production-Wiring: studio-bridge quarantines legacy unscoped watchPolicies, refuses silent global default, and syncs standingIntentions with GW AdoptedCommitment', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-g1-'))
    const watchPolicyPath = join(tmpDir, 'watch-policies.json')
    writeFileSync(
      watchPolicyPath,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: Date.now() - 5000,
        policies: [
          { targetSessionId: 'global', naturalDirective: '老版本无界全局盯梢', cadenceMode: 'realtime-watch', active: true },
          { targetSessionId: 'sess-old-no-ttl', naturalDirective: '老版本无期限盯梢', cadenceMode: 'realtime-watch', active: true },
        ],
      }),
      'utf8',
    )
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    untyped.provide('sessionQuery')
    untyped.set('sessionQuery', { observeSession: async () => ({ events: [] }) })
    root.plugin(AmadeusOrchestrationService, {})
    await new Promise((r) => setTimeout(r, 30))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    const bridge = await createStudioBridge({
      amadeus,
      chatLedgerPath: join(tmpDir, 'chat.jsonl'),
      settingsPath: join(tmpDir, 'settings.json'),
      knowledgeIndexPath: join(tmpDir, 'kb.json'),
      storedWorkPath: join(tmpDir, 'work.json'),
      watchPolicyPath,
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      expect(typeof amadeus.migrateLegacyWatchPolicies).toBe('function')
      expect(typeof amadeus.stopCommitment).toBe('function')
      expect(amadeus.threadSubscriptions).toBeDefined()

      const state = (await (await fetch(`${base}/api/state`)).json()) as {
        watchPolicies?: Array<{ targetSessionId: string; active: boolean }>
        quarantinedWatchPolicies?: Array<{ targetSessionId: string; status: string }>
      }
      expect((state.watchPolicies || []).filter((p) => p.active).length).toBe(0)
      expect((state.quarantinedWatchPolicies || []).length).toBe(2)

      /* Omitting targetSessionId MUST NOT silently default to 'global' */
      const badPost = await fetch(`${base}/api/watch-policies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ naturalDirective: '临时盯梢不带目标' }),
      })
      const badJson = (await badPost.json()) as { ok: boolean; code?: string }
      expect(badJson.ok).toBe(false)
      expect(badJson.code).toBe('scope-required')

      /* Already-expired expiresAt MUST be rejected (not silently overwritten to +24h) */
      const expPost = await fetch(`${base}/api/watch-policies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetSessionId: 'sess-1', naturalDirective: '已过期', expiresAt: Date.now() - 5000 }),
      })
      const expJson = (await expPost.json()) as { ok: boolean; code?: string }
      expect(expJson.ok).toBe(false)
      expect(expJson.code).toBe('expired')

      /* StandingIntention boot/upsert/stop authority sync via GW AdoptedCommitment */
      const adoptRes = amadeus.adoptCommitment({ commitmentId: 'watch-cmt:w-sync-1', summary: 'boot watch commitment', nowMs: Date.now() })
      expect(adoptRes.ok).toBe(true)
      const stopRes = amadeus.stopCommitment('watch-cmt:w-sync-1', 'user-cancelled', Date.now())
      expect(stopRes.ok).toBe(true)
      expect(amadeus.listAdoptedCommitments({ status: 'cancelled' }).some((c) => c.commitmentId === 'watch-cmt:w-sync-1')).toBe(true)
    } finally {
      await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
