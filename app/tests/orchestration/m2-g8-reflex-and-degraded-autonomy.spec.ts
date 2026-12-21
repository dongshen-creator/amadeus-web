import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import {
  createReflexAndDegradedRuntime,
  type LocalAutonomousCapability,
} from '../../src/orchestration/reflex-and-degraded-autonomy.ts'

function makeMockCordisCtx() {
  return {
    get: () => undefined,
    on: () => () => {},
    effect: () => () => {},
    inject: () => {},
  } as never
}

describe('Spec 026 · G8: Three-Timescale Immediate Reflex, Slow Deliberation Validation & GW-Disconnected Degraded Autonomy', () => {
  it('G8-01: 12.5s slow GW deliberation NEVER blocks local reflex or foreground activities; real measured p50/p95 (null before sampling), slow-latency measurement, and stale late results dropped on generation/evidence/frame change', async () => {
    let wallClock = 1_766_100_000_000
    let hrOffsetMs = 0
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: wallClock })
    try {
      const rt = createReflexAndDegradedRuntime({
        workspace,
        principalId: 'owner',
        policy: {
          allowedLocalCapabilities: [
            'local-observe',
            'local-compute',
            'safety-protect',
            'resource-release',
            'bounded-evidence-buffer',
          ],
        },
        now: () => wallClock,
        highResNow: () => performance.now() + hrOffsetMs,
      })

      /* Before any samples, metrics MUST honestly be null / unmeasured (never faked target values!) */
      const initSnap = rt.getSnapshot()
      expect(initSnap.reflexLatency.sampleCount).toBe(0)
      expect(initSnap.reflexLatency.p50Ms).toBeNull()
      expect(initSnap.reflexLatency.p95Ms).toBeNull()
      expect(initSnap.reflexLatency.measurementSource).toBe('unmeasured')
      expect(initSnap.deliberationLatency.sampleCount).toBe(0)
      expect(initSnap.deliberationLatency.p50Ms).toBeNull()

      /* Launch a slow GW deliberation simulating >12.5 seconds model latency */
      let resolveSlowModel!: (v: {
        readonly summary: string
        readonly proposedAction: 'adopt-commitment'
        readonly actionPayload: { readonly plan: string }
      }) => void
      const slowModelPromise = new Promise<{
        readonly summary: string
        readonly proposedAction: 'adopt-commitment'
        readonly actionPayload: { readonly plan: string }
      }>((resolve) => {
        resolveSlowModel = resolve
      })

      const delibStartWall = wallClock
      const delibPromise = rt.startGwDeliberation({
        deliberationId: 'delib-slow-12s',
        topic: 'long-horizon-replan',
        expectedEvidenceIds: ['ev-sensor-1'],
        requiredGrantIds: ['grant-plan-1'],
        runSlowModel: async () => slowModelPromise,
      })

      /* Duplicate active deliberationId is cleanly rejected without overwriting AbortController */
      const dupRes = await rt.startGwDeliberation({
        deliberationId: 'delib-slow-12s',
        topic: 'dup-attempt',
        runSlowModel: async () => ({ summary: 'dup', proposedAction: 'none' }),
      })
      expect(dupRes.ok).toBe(false)
      expect(dupRes.dropReason).toBe('duplicate-deliberation-id')

      /* While slow deliberation is in-flight, trigger 25 immediate local reflexes + foreground activity */
      expect(rt.getSnapshot().inFlightDeliberations).toBe(1)
      const reflexOutputs: number[] = []
      for (let i = 0; i < 25; i += 1) {
        const res = rt.triggerLocalReflex({
          reflexId: `reflex-${i}`,
          capability: i % 2 === 0 ? 'local-compute' : 'safety-protect',
          triggerKind: 'frame-tick',
          payload: { seq: i },
          handler: () => ({ ackSeq: i, status: 'immediate-ok' }),
        })
        expect(res.ok).toBe(true)
        expect(res.timescale).toBe('local-reflex')
        expect(res.blockedBySlowDeliberation).toBe(false)
        expect(res.inFlightDeliberationsAtStart).toBe(1)
        expect(typeof res.measuredDurationMs).toBe('number')
        expect(res.measuredDurationMs!).toBeGreaterThanOrEqual(0)
        reflexOutputs.push(i)
      }
      expect(reflexOutputs).toHaveLength(25)

      /* Foreground context sync also succeeds concurrently while slow model is stalled */
      const fgSync = rt.syncContext({
        syncId: 'sync-fg-1',
        sourceComponentId: 'comp.foreground',
        summary: 'User foreground interaction continued uninterrupted during slow deliberation',
        salience: 'notable',
        evidenceRef: 'ev-fg-1',
      })
      expect(fgSync.ok).toBe(true)
      expect(fgSync.mode).toBe('projected-to-gw')

      /* Real measured p50 / p95 must be populated from genuine measurements */
      const midSnap = rt.getSnapshot()
      expect(midSnap.reflexLatency.sampleCount).toBe(25)
      expect(midSnap.reflexLatency.measurementSource).toBe('real-measured')
      expect(midSnap.reflexLatency.p50Ms).not.toBeNull()
      expect(midSnap.reflexLatency.p95Ms).not.toBeNull()
      expect(midSnap.reflexLatency.p95Ms!).toBeGreaterThanOrEqual(midSnap.reflexLatency.p50Ms!)
      expect(midSnap.reflexLatency.p95Ms!).toBeLessThan(200)

      /* Advance wall + high-res clocks by 12,500ms (>10s) and advance generation BEFORE slow model returns */
      wallClock = delibStartWall + 12_500
      hrOffsetMs += 12_500
      workspace.advanceGeneration(workspace.snapshot().generation + 1, wallClock)

      resolveSlowModel({
        summary: 'Outdated plan from 12.5s ago',
        proposedAction: 'adopt-commitment',
        actionPayload: { plan: 'stale-branch-A' },
      })
      const delibOutcome = await delibPromise
      expect(delibOutcome.ok).toBe(false)
      expect(delibOutcome.status).toBe('dropped-stale')
      expect(delibOutcome.dropReason).toBe('generation-changed')
      expect(delibOutcome.measuredDurationMs).not.toBeNull()
      expect(delibOutcome.measuredDurationMs!).toBeGreaterThanOrEqual(12_500)
      expect(rt.getSnapshot().deliberationLatency.sampleCount).toBe(1)
      expect(rt.getSnapshot().deliberationLatency.p50Ms!).toBeGreaterThanOrEqual(12_500)
      expect(rt.getSnapshot().staleDeliberationsDropped).toBe(1)
      expect(rt.getSnapshot().inFlightDeliberations).toBe(0)

      /* Verify frame-revision-stale when workspace frame advances while deliberation is in-flight */
      let resolveFrameStale!: (v: { readonly summary: string; readonly proposedAction: 'none' }) => void
      const frameStalePromise = rt.startGwDeliberation({
        deliberationId: 'delib-frame-stale',
        topic: 'frame-rev-check',
        runSlowModel: () => new Promise((r) => { resolveFrameStale = r }),
      })
      rt.syncContext({ syncId: 'sync-bump-rev', sourceComponentId: 'comp.fg', summary: 'Bump frame revision' })
      resolveFrameStale({ summary: 'Late against bumped frame', proposedAction: 'none' })
      const frameStaleOutcome = await frameStalePromise
      expect(frameStaleOutcome.ok).toBe(false)
      expect(frameStaleOutcome.status).toBe('dropped-stale')
      expect(frameStaleOutcome.dropReason).toBe('frame-revision-stale')

      /* Verify evidence-invalidated independently (NOT shadowed by generation change!) */
      let resolveEvStale!: (v: { readonly summary: string; readonly proposedAction: 'none' }) => void
      const evStalePromise = rt.startGwDeliberation({
        deliberationId: 'delib-ev-invalid',
        topic: 'ev-check',
        expectedEvidenceIds: ['ev-sensor-2'],
        allowFrameRevisionAdvance: true,
        runSlowModel: () => new Promise((r) => { resolveEvStale = r }),
      })
      rt.invalidateEvidence('ev-sensor-2', 'retracted-observation')
      resolveEvStale({ summary: 'Based on retracted evidence', proposedAction: 'none' })
      const evStaleOutcome = await evStalePromise
      expect(evStaleOutcome.ok).toBe(false)
      expect(evStaleOutcome.status).toBe('dropped-stale')
      expect(evStaleOutcome.dropReason).toBe('evidence-invalidated')

      /* Fresh deliberation with valid state & side-effecting proposal records proposal honestly (NOT conflated with execution) */
      const freshOutcome = await rt.startGwDeliberation({
        deliberationId: 'delib-fresh-proposal',
        topic: 'fresh-plan',
        expectedEvidenceIds: ['ev-fg-1'],
        requiredGrantIds: ['grant-plan-1'],
        runSlowModel: async () => ({
          summary: 'Fresh validated deliberation proposal',
          proposedAction: 'adopt-commitment',
        }),
      })
      expect(freshOutcome.ok).toBe(true)
      expect(freshOutcome.status).toBe('applied')
      expect(freshOutcome.actionAdoptionState).toBe('proposal-recorded-awaiting-gw-adoption')
      expect(
        workspace
          .listRecentTemporalPackets(10)
          .some((p) => p.folded.summary.includes('[proposal:adopt-commitment] Fresh validated deliberation proposal')),
      ).toBe(true)

      rt.dispose()
    } finally {
      workspace.dispose()
    }
  })

  it('G8-02: GW-disconnected degraded mode keeps ONLY declaratively allowed local capabilities, rejects illegal policy caps, suspends ALL new commitments/expressions/side-effects, and catches camelCase/deep secrets', () => {
    let clock = 1_766_200_000_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: clock })
    try {
      /* Illegal non-local capability in policy MUST throw RangeError */
      expect(() =>
        createReflexAndDegradedRuntime({
          workspace,
          policy: { allowedLocalCapabilities: ['external-side-effect' as unknown as LocalAutonomousCapability] },
        }),
      ).toThrow(RangeError)

      /* Declare a strict subset (omitting 'local-compute' to verify declarative enforcement!) */
      const declared: readonly LocalAutonomousCapability[] = [
        'local-observe',
        'safety-protect',
        'resource-release',
        'bounded-evidence-buffer',
      ]
      const rt = createReflexAndDegradedRuntime({
        workspace,
        principalId: 'owner',
        policy: {
          allowedLocalCapabilities: declared,
          maxDegradedEvidenceItems: 4,
        },
        now: () => clock,
      })

      /* Online revoked-grant & expired subject attempts are rejected even before disconnect */
      rt.revokeGrant('grant-already-revoked')
      expect(
        rt.submitSubjectDecisionOrSideEffect({
          attemptId: 'att-online-revoked',
          kind: 'external-side-effect',
          summary: 'Online revoked grant try',
          requiredGrantId: 'grant-already-revoked',
        }).code,
      ).toBe('grant-revoked')
      expect(
        rt.submitSubjectDecisionOrSideEffect({
          attemptId: 'att-online-expired',
          kind: 'external-expression',
          summary: 'Online expired attempt',
          expiresAtMs: clock - 1,
        }).code,
      ).toBe('expired')

      /* Disconnect GW */
      rt.setGwConnected(false, 'host-gw-link-lost')
      expect(rt.getSnapshot().degradedMode).toBe(true)
      expect(rt.getSnapshot().gwConnected).toBe(false)
      expect(rt.getSnapshot().reconciliationRequired).toBe(true)
      expect(rt.getSnapshot().declaredAutonomousScope).toEqual(declared)

      /* Allowed local capabilities still operate cleanly in degraded mode */
      const safety = rt.triggerLocalReflex({
        reflexId: 'deg-safety-1',
        capability: 'safety-protect',
        triggerKind: 'thermal-limit',
        recordEvidence: true,
        handler: () => ({ throttled: true }),
      })
      expect(safety.ok).toBe(true)
      expect(safety.degradedMode).toBe(true)
      expect(safety.bufferedEvidenceId).toBeTruthy()

      /* Undeclared capability ('local-compute') MUST be mechanically rejected */
      const undeclared = rt.triggerLocalReflex({
        reflexId: 'deg-undeclared-1',
        capability: 'local-compute',
        triggerKind: 'compute',
        handler: () => ({ computed: true }),
      })
      expect(undeclared.ok).toBe(false)
      expect(undeclared.code).toBe('capability-not-declared')

      /* ALL new subject commitments, external expressions, and external side-effects MUST be suspended while GW disconnected */
      const commitTry = rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'att-commit-1',
        kind: 'subject-commitment',
        summary: 'Attempt new commitment while disconnected',
      })
      expect(commitTry.ok).toBe(false)
      expect(commitTry.accepted).toBe(false)
      expect(commitTry.suspended).toBe(true)
      expect(commitTry.code).toBe('gw-disconnected-suspended')

      const speechTry = rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'att-speech-1',
        kind: 'external-expression',
        summary: 'Outdated proactive utterance attempted offline',
        targetAudience: 'local-trusted',
      })
      expect(speechTry.ok).toBe(false)
      expect(speechTry.suspended).toBe(true)
      expect(speechTry.code).toBe('gw-disconnected-suspended')

      const actionTry = rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'att-action-1',
        kind: 'external-side-effect',
        summary: 'Attempt external webhook mutation offline',
        requiredGrantId: 'grant-ext-1',
      })
      expect(actionTry.ok).toBe(false)
      expect(actionTry.suspended).toBe(true)
      expect(actionTry.code).toBe('gw-disconnected-suspended')

      /* Secret checks catch camelCase keys, Bearer tokens, and depth > 12 fail-closed */
      expect(
        rt.syncContext({
          syncId: 'ev-secret-camel',
          sourceComponentId: 'comp.local',
          summary: 'Normal text',
          data: { openaiApiKey: 'hidden-val' },
        }).code,
      ).toBe('secret-prohibited')

      expect(
        rt.syncContext({
          syncId: 'ev-secret-bearer',
          sourceComponentId: 'comp.local',
          summary: 'Header Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
        }).code,
      ).toBe('secret-prohibited')

      let deep: Record<string, unknown> = { ok: true }
      for (let d = 0; d < 15; d += 1) deep = { child: deep }
      expect(
        rt.syncContext({
          syncId: 'ev-deep-failclosed',
          sourceComponentId: 'comp.local',
          summary: 'Too deep',
          data: deep as never,
        }).code,
      ).toBe('secret-prohibited')

      for (let i = 1; i <= 6; i += 1) {
        clock += 50
        const ev = rt.syncContext({
          syncId: `ev-deg-${i}`,
          sourceComponentId: 'comp.local.sensor',
          summary: `Local degraded observation #${i}`,
          salience: 'notable',
        })
        expect(ev.ok).toBe(true)
        expect(ev.mode).toBe('buffered-degraded')
      }
      /* Bounded ring keeps only the newest 4 entries */
      expect(rt.getSnapshot().bufferedEvidenceCount).toBe(4)
      expect(rt.getSnapshot().suspendedAttemptCount).toBe(3)

      rt.dispose()
    } finally {
      workspace.dispose()
    }
  })

  it('G8-03: Dynamic GW circuit-breaker flip latches degraded mode & aborts in-flight deliberations; >5-min offline evidence reconciles cleanly; setGwConnected(true) cannot bypass reconciliation; zero stale replay', async () => {
    let clock = 1_766_300_000_000
    const tmp = mkdtempSync(join(tmpdir(), 'amadeus-g8-'))
    const core = createAmadeusCoreInstance(makeMockCordisCtx(), {
      principalId: 'owner',
      personaId: 'amadeus',
      memoryDbPath: join(tmp, 'mem', 'amadeus.sqlite'),
      memoryAssetDir: join(tmp, 'mem', 'assets'),
    })
    try {
      const rt = core.reflexDegraded

      /* Start an in-flight deliberation, then trip GW circuit breaker dynamically (WITHOUT directly calling setGwConnected!) */
      let abortReasonSeen: unknown = null
      const inFlightOnBreaker = rt.startGwDeliberation({
        deliberationId: 'delib-killed-by-breaker',
        topic: 'breaker-test',
        runSlowModel: (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              abortReasonSeen = signal.reason
              resolve({ summary: 'aborted-by-breaker', proposedAction: 'none' })
            })
          }),
      })

      core.setCircuitBreakerState({ gwUnavailable: true })
      const breakerDelibOutcome = await inFlightOnBreaker
      expect(abortReasonSeen).toBe('gw-disconnected')
      expect(breakerDelibOutcome.ok).toBe(false)
      expect(breakerDelibOutcome.status).toBe('suspended-gw-disconnected')
      expect(breakerDelibOutcome.dropReason).toBe('gw-disconnected')
      expect(rt.getSnapshot().degradedMode).toBe(true)
      expect(rt.getSnapshot().reconciliationRequired).toBe(true)

      /* Buffer degraded local observation + record suspended speech/action/commitment attempts */
      const localEv = rt.syncContext({
        syncId: 'deg-reconcile-ev-1',
        sourceComponentId: 'comp.edge.sensor',
        summary: 'Local thermal reading stabilized at 42C while offline',
        salience: 'notable',
      })
      expect(localEv.ok).toBe(true)
      expect(localEv.mode).toBe('buffered-degraded')

      rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'stale-speech-offline',
        kind: 'external-expression',
        summary: 'Stale offline speech must NEVER replay',
        targetAudience: 'local-trusted',
      })
      rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'stale-action-offline',
        kind: 'external-side-effect',
        summary: 'Stale offline action must NEVER replay',
        requiredGrantId: 'grant-revoked-1',
      })
      rt.submitSubjectDecisionOrSideEffect({
        attemptId: 'stale-commit-offline',
        kind: 'subject-commitment',
        summary: 'Stale offline commitment must require fresh GW evaluation',
      })

      /* setGwConnected(true) while GW circuit breaker is STILL unavailable MUST refuse & keep degraded mode */
      const blockedDirect = rt.setGwConnected(true)
      expect(blockedDirect).toBeDefined()
      expect(blockedDirect!.ok).toBe(false)
      expect(blockedDirect!.reconnected).toBe(false)
      expect(rt.getSnapshot().degradedMode).toBe(true)

      /* Restore GW availability after a 10-minute (>300s!) outage — still stays degraded until reconciled! */
      clock += 600_000
      core.setCircuitBreakerState({ gwUnavailable: false })
      expect(rt.getSnapshot().degradedMode).toBe(true)
      expect(rt.getSnapshot().reconciliationRequired).toBe(true)

      core.workspace.advanceGeneration(core.workspace.snapshot().generation + 1, clock)
      rt.revokeGrant('grant-revoked-1')

      /* Calling setGwConnected(true) delegates to reconnectAndReconcile (never orphans degraded evidence/attempts) */
      const reconn = rt.reconnectAndReconcile({
        activeGrantIds: ['grant-active-2'],
        latestIntentId: 'intent-fresh-after-reconnect',
        nowMs: clock,
      })
      expect(reconn.ok).toBe(true)
      expect(reconn.reconnected).toBe(true)
      /* Even after 10-min outage, valid local degraded evidence reconciled cleanly without false TTL drop! */
      expect(reconn.reconciledEvidenceCount).toBe(1)
      expect(reconn.droppedStaleSpeechCount).toBe(1)
      expect(reconn.droppedStaleActionCount).toBe(1)
      expect(reconn.droppedStaleCommitmentCount).toBe(1)
      expect(reconn.replayedStaleAttempts).toBe(0)
      expect(reconn.droppedAttempts).toHaveLength(3)

      expect(
        core.workspace
          .listRecentTemporalPackets(10)
          .some((p) => p.folded.summary.includes('Local thermal reading stabilized at 42C')),
      ).toBe(true)

      /* core.revokeEvidence propagates to reflexDegraded so allowFrameRevisionAdvance deliberation drops stale */
      let resolveRevokedEv!: (v: { readonly summary: string; readonly proposedAction: 'none' }) => void
      const coreEvPromise = rt.startGwDeliberation({
        deliberationId: 'delib-core-revoke',
        topic: 'core-revoke-test',
        expectedEvidenceIds: ['ev-core-revoked'],
        allowFrameRevisionAdvance: true,
        runSlowModel: () => new Promise((r) => { resolveRevokedEv = r }),
      })
      core.revokeEvidence('ev-core-revoked', clock + 100)
      resolveRevokedEv({ summary: 'Stale after core.revokeEvidence', proposedAction: 'none' })
      const coreEvRes = await coreEvPromise
      expect(coreEvRes.ok).toBe(false)
      expect(coreEvRes.dropReason).toBe('evidence-invalidated')

      /* Post-reconnect state is clean and back online */
      const postSnap = rt.getSnapshot()
      expect(postSnap.gwConnected).toBe(true)
      expect(postSnap.degradedMode).toBe(false)
      expect(postSnap.reconciliationRequired).toBe(false)
      expect(postSnap.bufferedEvidenceCount).toBe(0)
      expect(postSnap.suspendedAttemptCount).toBe(0)
      expect(postSnap.totalDroppedStaleReplays).toBe(3)
      expect(postSnap.reconcileCount).toBe(1)
    } finally {
      await core.hostMemoryRuntime.dispose()
      core.disposeAll()
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('G8-04: Slow deliberation rejects revoked grants, GW admission rejection (no fake success), secret proposals, and leaves zero post-dispose sample leaks', async () => {
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: 1_766_400_000_000 })
    try {
      const rt = createReflexAndDegradedRuntime({ workspace, principalId: 'owner' })

      /* 1. Revoked grant drops late deliberation even if generation stayed the same */
      let resolveGrantDelib!: (v: { readonly summary: string; readonly proposedAction: 'none' }) => void
      const grantDelibPromise = rt.startGwDeliberation({
        deliberationId: 'delib-grant-revoked',
        topic: 'grant-check',
        requiredGrantIds: ['grant-xyz'],
        runSlowModel: () => new Promise((resolve) => { resolveGrantDelib = resolve }),
      })
      rt.revokeGrant('grant-xyz')
      resolveGrantDelib({ summary: 'Late decision under revoked grant', proposedAction: 'none' })
      const grantRes = await grantDelibPromise
      expect(grantRes.ok).toBe(false)
      expect(grantRes.status).toBe('dropped-stale')
      expect(grantRes.dropReason).toBe('grant-revoked')

      /* 2. Proposal containing secret is mechanically blocked */
      const secretRes = await rt.startGwDeliberation({
        deliberationId: 'delib-secret',
        topic: 'secret-check',
        runSlowModel: async () => ({
          summary: 'Contains apiKey=secret',
          proposedAction: 'none',
          actionPayload: { openaiApiKey: 'sk-1234567890abcdef12345678' },
        }),
      })
      expect(secretRes.ok).toBe(false)
      expect(secretRes.dropReason).toBe('secret-prohibited')

      /* 3. GW submitTemporalPacket rejection returns honest gw-rejected failure (NEVER fake ok:true) */
      const origSubmit = workspace.submitTemporalPacket.bind(workspace)
      const rejectingWorkspace = {
        ...workspace,
        submitTemporalPacket: () => ({
          ok: false as const,
          code: 'payload-too-large' as const,
          message: 'simulated-gw-rejection',
          retryable: false as const,
        }),
      }
      const rtReject = createReflexAndDegradedRuntime({ workspace: rejectingWorkspace, principalId: 'owner' })
      const gwFailRes = await rtReject.startGwDeliberation({
        deliberationId: 'delib-gw-reject',
        topic: 'gw-reject-check',
        runSlowModel: async () => ({ summary: 'Valid proposal rejected by GW', proposedAction: 'none' }),
      })
      expect(gwFailRes.ok).toBe(false)
      expect(gwFailRes.status).toBe('failed')
      expect(gwFailRes.dropReason).toBe('gw-rejected')
      expect(typeof origSubmit).toBe('function')
      rtReject.dispose()

      /* 4. Pending deliberation aborts cleanly on dispose() without leaking post-dispose samples */
      let abortedObserved = false
      const pendingOnDispose = rt.startGwDeliberation({
        deliberationId: 'delib-abort-on-dispose',
        topic: 'dispose-check',
        runSlowModel: (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              abortedObserved = true
              resolve({ summary: 'aborted', proposedAction: 'none' })
            })
          }),
      })
      rt.dispose()
      const disposedOutcome = await pendingOnDispose
      expect(abortedObserved).toBe(true)
      expect(disposedOutcome.ok).toBe(false)
      expect(disposedOutcome.status).toBe('aborted')
      expect(disposedOutcome.dropReason).toBe('disposed')
      /* Post-dispose deliberationLatency MUST stay 0 (zero post-dispose sample leak!) */
      expect(rt.getSnapshot().deliberationLatency.sampleCount).toBe(0)
    } finally {
      workspace.dispose()
    }
  })
})
