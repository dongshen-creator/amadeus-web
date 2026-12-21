import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createRuntimeWatchdog } from '../../src/orchestration/watchdog.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import {
  createContinuousAndSpeculativeRuntime,
  type ContinuousDecisionKind,
} from '../../src/orchestration/continuous-and-speculative.ts'

function makeMockCordisCtx() {
  return {
    get: () => undefined,
    on: () => () => {},
    effect: () => () => {},
    inject: () => {},
  } as never
}

describe('Spec 026 · G9: Continuous Behavior, Speculative Execution (V7) & Watchdog Progress Semantics (V11)', () => {
  it('G9-01: Continuous behavior supports all 6 decisions, 0-token idle wait, out-of-scope re-auth, anti-repeat failure wall, bounded causal root, worker release + host restart recovery & GW re-adoption, human takeover/handback, extension check, and non-resurrection across GW/restart', () => {
    let clock = 1_766_500_000_000
    const ws1 = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: clock })
    const rt1 = createContinuousAndSpeculativeRuntime({ workspace: ws1, principalId: 'owner', now: () => clock })
    try {
      const c1 = rt1.registerConcern({
        concernId: 'concern-alpha',
        commitmentId: 'commit-alpha',
        rootLineageId: 'lin-root-alpha',
        objective: 'Maintain upstream integration build health',
        allowedScopes: ['read-status', 'rerun-test'],
        grantRef: { grantId: 'grant-alpha-1', scope: ['read-status', 'rerun-test'], revision: 1 },
        boundWorkerSessionId: 'worker-sess-1',
        maxSteps: 10,
      })
      expect(c1.ok).toBe(true)

      const c2 = rt1.registerConcern({
        concernId: 'concern-beta',
        commitmentId: 'commit-beta',
        rootLineageId: 'lin-root-beta',
        objective: 'Track nightly benchmark regressions',
        allowedScopes: ['read-metrics'],
        grantRef: { grantId: 'grant-beta-1', scope: ['read-metrics'], revision: 1 },
        maxSteps: 10,
      })
      expect(c2.ok).toBe(true)

      /* 1. Authorized local continuation ('continue') preserves original rootLineageId */
      const d1 = rt1.advanceConcern({
        concernId: 'concern-alpha',
        decision: 'continue',
        requestedScope: 'rerun-test',
        evidenceIds: ['ev-ci-1'],
        reason: 'Detected flaky test artifact',
      })
      expect(d1.ok).toBe(true)
      expect(d1.concern?.rootLineageId).toBe('lin-root-alpha')
      expect(d1.concern?.stepsExecuted).toBe(1)

      /* 2. Out-of-scope action mechanically requires GW re-evaluation & authorization */
      const outOfScope = rt1.advanceConcern({
        concernId: 'concern-alpha',
        decision: 'continue',
        requestedScope: 'deploy-prod',
        evidenceIds: ['ev-ci-2'],
        reason: 'Attempt unauthorized scope escalation',
      })
      expect(outOfScope.ok).toBe(false)
      expect(outOfScope.code).toBe('out-of-scope-reauth-required')
      expect(outOfScope.needsGwReevaluation).toBe(true)

      /* 3. Anti-repeat failure wall: identical failure signature with zero new evidence (including [] or ['']) NEVER spins model */
      const f1 = rt1.recordStageFailure({
        concernId: 'concern-alpha',
        failureSignature: 'err:timeout:runner-a',
        evidenceIds: ['ev-fail-1'],
      })
      expect(f1.ok).toBe(true)
      expect(f1.spinningBlocked).toBe(false)

      const f2 = rt1.recordStageFailure({
        concernId: 'concern-alpha',
        failureSignature: 'err:timeout:runner-a',
        evidenceIds: ['ev-fail-1'],
      })
      expect(f2.ok).toBe(false)
      expect(f2.spinningBlocked).toBe(true)
      expect(f2.autoTransitionedToWait).toBe(true)

      const f3Empty = rt1.recordStageFailure({
        concernId: 'concern-alpha',
        failureSignature: 'err:timeout:runner-a',
        evidenceIds: ['', '   '],
      })
      expect(f3Empty.ok).toBe(false)
      expect(f3Empty.spinningBlocked).toBe(true)
      expect(rt1.getConcern('concern-alpha')?.status).toBe('waiting-condition')

      /* 4. 0-token idle wait when no new effective evidence arrives */
      const idleTick = rt1.evaluateIdleCycle('concern-alpha', { hasNewEvidence: false })
      expect(idleTick.modelWakeups).toBe(0)
      expect(idleTick.status).toBe('waiting-condition')

      /* 5. Exercise remaining decisions: switch-approach, revise-goal, wait-condition, request-human */
      const decisions: readonly ContinuousDecisionKind[] = [
        'switch-approach',
        'revise-goal',
        'wait-condition',
        'request-human',
      ]
      for (const dec of decisions) {
        clock += 100
        const res = rt1.advanceConcern({
          concernId: 'concern-alpha',
          decision: dec,
          requestedScope: 'read-status',
          evidenceIds: [`ev-${dec}`],
          reason: `Transition for ${dec}`,
          ...(dec === 'revise-goal' ? { revisedObjective: 'Stabilize integration & report root cause' } : {}),
        })
        expect(res.ok).toBe(true)
        expect(res.concern?.rootLineageId).toBe('lin-root-alpha')
      }
      expect(rt1.getConcern('concern-alpha')?.objective).toBe('Stabilize integration & report root cause')

      /* waiting-human concern stays 0-token idle on evaluateIdleCycle */
      expect(rt1.evaluateIdleCycle('concern-alpha', { hasNewEvidence: true, newEvidenceIds: ['ev-ignored-wait-human'] }).modelWakeups).toBe(0)

      /* humanHandback requires active human-takeover (cannot bypass waiting-human!) */
      expect(rt1.humanHandback('concern-alpha', { summary: 'premature', evidenceIds: ['ev-pre'] }).code).toBe('invalid-input')

      /* 6. Human takeover pauses self-driven progression; handback reconciles cleanly */
      const to = rt1.humanTakeover('concern-alpha', 'operator-editing-config')
      expect(to.ok).toBe(true)
      expect(rt1.getConcern('concern-alpha')?.status).toBe('human-takeover')
      expect(
        rt1.advanceConcern({
          concernId: 'concern-alpha',
          decision: 'continue',
          requestedScope: 'read-status',
          evidenceIds: ['ev-during-takeover'],
          reason: 'Should not auto-advance during takeover',
        }).code,
      ).toBe('human-takeover-active')
      /* Late failure during human-takeover must NOT overwrite status */
      expect(
        rt1.recordStageFailure({
          concernId: 'concern-alpha',
          failureSignature: 'err:late-during-takeover',
          evidenceIds: ['ev-late-fail'],
        }).code,
      ).toBe('human-takeover-active')

      const hb = rt1.humanHandback('concern-alpha', {
        summary: 'Operator fixed config file',
        evidenceIds: ['ev-human-fix-1'],
      })
      expect(hb.ok).toBe(true)
      expect(rt1.getConcern('concern-alpha')?.status).toBe('waiting-condition')

      /* Releasing a mismatched stale worker ID does NOT pause/clear the active worker */
      rt1.releaseBoundWorker('concern-alpha', 'wrong-stale-worker')
      expect(rt1.getConcern('concern-alpha')?.boundWorkerSessionId).toBe('worker-sess-1')
      rt1.releaseBoundWorker('concern-alpha', 'worker-sess-1')
      expect(rt1.getConcern('concern-alpha')?.boundWorkerSessionId).toBeNull()

      /* 7. Export durable checkpoint, simulate HOST RESTART on brand-new GW + runtime, verify re-adoption & recovery */
      const persisted = rt1.exportState()
      rt1.dispose()
      ws1.dispose()

      clock += 5_000
      const ws2 = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: clock })
      const rt2 = createContinuousAndSpeculativeRuntime({ workspace: ws2, principalId: 'owner', now: () => clock })
      try {
        const restoreRes = rt2.restoreState(persisted)
        expect(restoreRes.ok).toBe(true)
        expect(restoreRes.readoptedCount).toBe(2)
        /* Fresh GW now has re-adopted commitments (zero split truth after restart!) */
        expect(ws2.listAdoptedCommitments().some((cm) => cm.commitmentId === 'commit-alpha')).toBe(true)

        /* Secret-tainted restore state MUST be rejected without mutating live concerns */
        const badRestore = rt2.restoreState({
          schemaVersion: 1,
          concerns: [],
          cancelledConcernIds: ['sk-1234567890abcdef'],
          revokedGrantIds: [],
        })
        expect(badRestore.ok).toBe(false)
        expect(badRestore.code).toBe('secret-prohibited')

        /* GW unavailable during resumeOnNewEvidence returns failure WITHOUT mutating concern state */
        ws2.setAdmissionBlocked(true)
        const blockedResume = rt2.resumeOnNewEvidence({
          concernId: 'concern-alpha',
          evidenceIds: ['ev-post-restart-1'],
          newWorkerSessionId: 'worker-sess-2',
          summary: 'Blocked while GW unavailable',
        })
        expect(blockedResume.ok).toBe(false)
        expect(blockedResume.code).toBe('gw-unavailable')
        expect(rt2.getConcern('concern-alpha')?.status).toBe('waiting-condition')
        expect(rt2.getConcern('concern-alpha')?.boundWorkerSessionId).toBeNull()

        /* Unblock GW -> resumeOnNewEvidence genuinely recovers */
        ws2.setAdmissionBlocked(false)
        const recovered = rt2.resumeOnNewEvidence({
          concernId: 'concern-alpha',
          evidenceIds: ['ev-post-restart-1'],
          newWorkerSessionId: 'worker-sess-2',
          summary: 'New CI webhook arrived after host restart',
        })
        expect(recovered.ok).toBe(true)
        expect(recovered.concern?.status).toBe('active')
        expect(recovered.concern?.boundWorkerSessionId).toBe('worker-sess-2')

        /* Wrap-up while GW unavailable refuses (zero fake completion!) */
        ws2.setAdmissionBlocked(true)
        const blockedWrap = rt2.advanceConcern({
          concernId: 'concern-alpha',
          decision: 'wrap-up',
          requestedScope: 'read-status',
          evidenceIds: ['ev-done-1'],
          reason: 'Should fail while GW blocked',
        })
        expect(blockedWrap.ok).toBe(false)
        expect(blockedWrap.code).toBe('gw-unavailable')
        expect(rt2.getConcern('concern-alpha')?.status).toBe('active')

        /* Wrap-up succeeds once GW is online and records GW completion receipt */
        ws2.setAdmissionBlocked(false)
        const wrap = rt2.advanceConcern({
          concernId: 'concern-alpha',
          decision: 'wrap-up',
          requestedScope: 'read-status',
          evidenceIds: ['ev-done-1'],
          reason: 'All checks passed',
        })
        expect(wrap.ok).toBe(true)
        expect(wrap.concern?.status).toBe('wrapped-up')

        const ext = rt2.checkExtensionAfterCompletion('concern-alpha', {
          followUpEvidenceIds: ['ev-followup-1'],
          proposedFollowUpObjective: 'Archive build artifacts',
        })
        expect(ext.ok).toBe(true)
        expect(ext.extensionRecommended).toBe(true)
        expect(rt2.getConcern('concern-alpha')?.status).toBe('wrapped-up')

        /* 8. Cancellation + union-only tombstone retention across partial older restore + GW-stopped reconciliation */
        const stopped = rt2.stopConcern('concern-beta', 'user-cancelled with sk-1234567890abcdef')
        expect(stopped.ok).toBe(true)
        expect(stopped.concern?.stopReason).not.toContain('sk-1234567890abcdef')
        expect(rt2.getConcern('concern-beta')?.status).toBe('cancelled')

        /* Restoring an OLDER snapshot (before beta was cancelled) MUST NOT wipe beta's tombstone! */
        const olderRestore = rt2.restoreState(persisted)
        expect(olderRestore.ok).toBe(true)
        expect(rt2.getConcern('concern-beta')?.status).toBe('cancelled')
        expect(
          rt2.resumeOnNewEvidence({
            concernId: 'concern-beta',
            evidenceIds: ['ev-late-after-cancel'],
            summary: 'Must never resurrect',
          }).code,
        ).toBe('concern-cancelled-non-resurrectable')

        /* Grant expiry, grant revocation, maxSteps & maxFailures enforcement */
        const expC = rt2.registerConcern({
          concernId: 'concern-exp',
          commitmentId: 'commit-exp',
          rootLineageId: 'lin-exp',
          objective: 'Bounded budget test',
          allowedScopes: ['read-status'],
          grantRef: { grantId: 'grant-exp', scope: ['read-status'], revision: 1, expiresAt: clock + 100 },
          maxSteps: 1,
          maxFailures: 1,
        })
        expect(expC.ok).toBe(true)
        expect(
          rt2.recordStageFailure({ concernId: 'concern-exp', failureSignature: 'err:once', evidenceIds: ['ev-e1'] }).code,
        ).toBe('failure-budget-exhausted')
        /* Failure budget exhausted blocks advanceConcern & evaluateIdleCycle */
        expect(
          rt2.advanceConcern({
            concernId: 'concern-exp',
            decision: 'continue',
            requestedScope: 'read-status',
            evidenceIds: ['ev-e2'],
            reason: 'Blocked by maxFailures',
          }).code,
        ).toBe('budget-exhausted')
        expect(rt2.evaluateIdleCycle('concern-exp', { hasNewEvidence: true, newEvidenceIds: ['ev-e3'] }).modelWakeups).toBe(0)

        /* Advance past grant expiry */
        clock += 200
        expect(
          rt2.advanceConcern({
            concernId: 'concern-exp',
            decision: 'continue',
            requestedScope: 'read-status',
            evidenceIds: ['ev-e4'],
            reason: 'Grant expired',
          }).code,
        ).toBe('grant-expired')

        /* Instant emergency stop halts all remaining active concerns immediately */
        rt2.registerConcern({
          concernId: 'concern-gamma',
          commitmentId: 'commit-gamma',
          rootLineageId: 'lin-gamma',
          objective: 'Active background sync',
          allowedScopes: ['read-status'],
          grantRef: { grantId: 'grant-gamma', scope: ['read-status'], revision: 1 },
        })
        const estop = rt2.emergencyStopAll('human-emergency-stop')
        expect(estop.stoppedCount).toBeGreaterThanOrEqual(1)
        expect(rt2.getConcern('concern-gamma')?.status).toBe('cancelled')
      } finally {
        rt2.dispose()
        ws2.dispose()
      }
    } finally {
      rt1.dispose()
      ws1.dispose()
    }
  })

  it('G9-02: Speculative Execution (V7) enforces active + unit budgets, fail-closed zero-external-side-effect allowlist, silent discard, collision guard & GW adoption (fact + commitment)', () => {
    const clock = 1_766_600_000_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: clock })
    const rt = createContinuousAndSpeculativeRuntime({
      workspace,
      principalId: 'owner',
      maxActiveSpeculative: 3,
      maxSpeculativeBudgetUnits: 4,
      now: () => clock,
    })
    try {
      const s1 = rt.startSpeculativeTask({
        specId: 'spec-draft-1',
        kind: 'draft',
        topic: 'pre-draft-release-notes',
        budgetUnits: 2,
        outputSummary: 'Draft release checklist prepared speculatively',
        evidenceIds: ['ev-draft-src-1'],
      })
      expect(s1.ok).toBe(true)
      expect(s1.artifact?.speculative).toBe(true)
      expect(s1.artifact?.adoptedAsFact).toBe(false)
      expect(s1.artifact?.adoptedAsCommitment).toBe(false)
      expect(workspace.listAdoptedCommitments().some((c) => c.commitmentId.includes('spec-draft-1'))).toBe(false)

      /* Local preparatory action allowed; external-send, external-mutation, AND any unknown action fail CLOSED! */
      expect(rt.attemptSpeculativeAction({ specId: 'spec-draft-1', actionKind: 'local-draft', detail: 'refine locally' }).allowed).toBe(true)
      expect(rt.attemptSpeculativeAction({ specId: 'spec-draft-1', actionKind: 'external-send', detail: 'send chat' }).code).toBe(
        'speculative-external-side-effect-forbidden',
      )
      expect(rt.attemptSpeculativeAction({ specId: 'spec-draft-1', actionKind: 'external-mutation', detail: 'edit remote' }).code).toBe(
        'speculative-external-side-effect-forbidden',
      )
      expect(
        rt.attemptSpeculativeAction({
          specId: 'spec-draft-1',
          actionKind: 'shell-exec' as unknown as 'external-mutation',
          detail: 'unknown non-local action',
        }).code,
      ).toBe('speculative-external-side-effect-forbidden')

      /* Budget unit cap enforcement (used=2, requesting 3 > maxSpeculativeBudgetUnits=4) */
      expect(
        rt.startSpeculativeTask({
          specId: 'spec-units-overflow',
          kind: 'gather',
          topic: 'heavy-gather',
          budgetUnits: 3,
          outputSummary: 'Too many units',
        }).code,
      ).toBe('speculative-budget-exceeded')

      const s2 = rt.startSpeculativeTask({
        specId: 'spec-verify-2',
        kind: 'verify',
        topic: 'verify-checksum',
        budgetUnits: 2,
        outputSummary: 'Checksum matched locally',
      })
      expect(s2.ok).toBe(true)

      /* Unused speculative work is silently discarded (zero speech, zero external side effects) */
      const discarded = rt.discardSpeculative('spec-verify-2', 'no-longer-relevant')
      expect(discarded.ok).toBe(true)
      expect(discarded.discarded).toBe(true)
      expect(discarded.silent).toBe(true)
      expect(discarded.speechEmitted).toBe(false)
      expect(discarded.externalSideEffects).toBe(0)

      /* Discarded speculative artifact can NEVER be adopted later */
      expect(
        rt.adoptSpeculativeArtifact({ specId: 'spec-verify-2', gwDecisionId: 'gw-dec-late', adoptAs: 'fact' }).code,
      ).toBe('speculative-already-discarded')

      /* Adopt as commitment + verify commitmentId collision guard! */
      workspace.adoptCommitment({ commitmentId: 'commit-existing-1', summary: 'Existing', nowMs: clock })
      expect(
        rt.adoptSpeculativeArtifact({
          specId: 'spec-draft-1',
          gwDecisionId: 'gw-dec-collide',
          adoptAs: 'commitment',
          commitmentId: 'commit-existing-1',
        }).code,
      ).toBe('commitment-id-collision')

      const adopted = rt.adoptSpeculativeArtifact({
        specId: 'spec-draft-1',
        gwDecisionId: 'gw-dec-adopt-1',
        adoptAs: 'commitment',
        commitmentId: 'commit-from-spec-1',
      })
      expect(adopted.ok).toBe(true)
      expect(adopted.artifact?.adoptedAsCommitment).toBe(true)
      expect(workspace.listAdoptedCommitments().some((c) => c.commitmentId === 'commit-from-spec-1')).toBe(true)

      /* Adopt as fact also submits cleanly into GW and honors GW unavailability */
      const sFact = rt.startSpeculativeTask({
        specId: 'spec-fact-3',
        kind: 'gather',
        topic: 'gather-telemetry',
        budgetUnits: 1,
        outputSummary: 'Verified local dependency version',
      })
      expect(sFact.ok).toBe(true)
      workspace.setAdmissionBlocked(true)
      expect(
        rt.adoptSpeculativeArtifact({ specId: 'spec-fact-3', gwDecisionId: 'gw-dec-fact-blocked', adoptAs: 'fact' }).code,
      ).toBe('gw-unavailable')
      workspace.setAdmissionBlocked(false)
      const factAdopt = rt.adoptSpeculativeArtifact({
        specId: 'spec-fact-3',
        gwDecisionId: 'gw-dec-fact-1',
        adoptAs: 'fact',
      })
      expect(factAdopt.ok).toBe(true)
      expect(factAdopt.artifact?.adoptedAsFact).toBe(true)
      expect(
        workspace.listRecentTemporalPackets(10).some((p) => p.folded.summary.includes('Verified local dependency version')),
      ).toBe(true)
    } finally {
      rt.dispose()
      workspace.dispose()
    }
  })

  it('G9-03: RuntimeWatchdog V11 detects spinning/no-progress and goal-drift on live workers, spares waiting phases, isolates per-commitment recovery budgets even under exhausted maxTotalRecoveries, never fakes recovered, and sanitizes/honors disposed diagnostics', async () => {
    let fakeNow = 2_100_000_000_000
    /* maxTotalRecoveries=1 proves commitment-scoped recovery budgets are genuinely independent of unscoped cap! */
    const wd = createRuntimeWatchdog({ now: () => fakeNow, maxTotalRecoveries: 1 })
    try {
      /* 0. Exhaust unscoped global cap first */
      let unscopedFixed = false
      wd.registerProbe({
        probeId: 'unscoped-probe',
        cooldownMs: 0,
        maxRecoveries: 2,
        check: () => (unscopedFixed ? { healthy: true } : { healthy: false, reason: 'unscoped-err' }),
        recover: () => {
          unscopedFixed = true
          return { ok: true, progressEvidence: 'unscoped-fixed' }
        },
      })

      /* 1. Alive worker repeating identical state signature with 0 new evidence (WITHOUT setting requiresProgressVerification!) -> V11 MUST still enforce real progress before recovered! */
      let spinRecoveryCalls = 0
      wd.registerProbe({
        probeId: 'worker-spin',
        label: 'Worker Spin Probe',
        commitmentId: 'commit-A',
        maxUnchangedPatrols: 3,
        maxRecoveriesPerCommitment: 2,
        cooldownMs: 0,
        check: () => ({
          healthy: true,
          activityPhase: 'active',
          stateSignature: 'step:4:hash-aaa',
          newEvidenceCount: 0,
          goalAlignmentOk: true,
          detail: 'looping step 4 with sk-secret1234567890abcdef1234 message="private user text" path C:\\Users\\alice\\.wife\\db',
        }),
        recover: () => {
          spinRecoveryCalls += 1
          return { ok: true, detail: 'nudged-without-progress' }
        },
      })

      /* 2. Legitimate waiting-external worker with unchanged stateSignature -> MUST NEVER be misclassified as spinning! */
      wd.registerProbe({
        probeId: 'worker-wait-legit',
        commitmentId: 'commit-WAIT',
        maxUnchangedPatrols: 2,
        check: () => ({
          healthy: true,
          activityPhase: 'waiting-external',
          stateSignature: 'awaiting-webhook-1',
          newEvidenceCount: 0,
        }),
      })

      /* 3. Alive worker drifted off goal -> detected as goal-drifted immediately */
      wd.registerProbe({
        probeId: 'worker-drift',
        label: 'Worker Drift Probe',
        commitmentId: 'commit-B',
        cooldownMs: 0,
        maxRecoveriesPerCommitment: 2,
        check: () => ({
          healthy: true,
          activityPhase: 'active',
          stateSignature: `step:${fakeNow}`,
          newEvidenceCount: 1,
          goalAlignmentOk: false,
          goalDriftDetail: 'Editing unrelated subsystem outside target goal',
        }),
      })

      /* 4. Two concurrent probes sharing commit-C with maxRecoveriesPerCommitment=1 -> concurrency lock guarantees used <= 1 (NEVER overshoots!), while still succeeding despite unscoped cap=1 already hit! */
      let c1Fixed = false
      let c2Fixed = false
      wd.registerProbe({
        probeId: 'worker-c-1',
        commitmentId: 'commit-C',
        cooldownMs: 0,
        maxRecoveriesPerCommitment: 1,
        requiresProgressVerification: true,
        check: () => (c1Fixed ? { healthy: true } : { healthy: false, activityPhase: 'active', reason: 'transient-c1', staleMs: 5000 }),
        recover: async () => {
          await new Promise((r) => setTimeout(r, 10))
          c1Fixed = true
          return { ok: true, progressEvidence: 'c1-delivered-seq-99' }
        },
      })
      wd.registerProbe({
        probeId: 'worker-c-2',
        commitmentId: 'commit-C',
        cooldownMs: 0,
        maxRecoveriesPerCommitment: 1,
        requiresProgressVerification: true,
        check: () => (c2Fixed ? { healthy: true } : { healthy: false, activityPhase: 'active', reason: 'transient-c2', staleMs: 5000 }),
        recover: async () => {
          await new Promise((r) => setTimeout(r, 10))
          c2Fixed = true
          return { ok: true, progressEvidence: 'c2-delivered-seq-100' }
        },
      })

      /* Patrol 1: unscoped uses its 1 recovery; commit-C STILL recovers (independent budget!), capped strictly at 1 despite 2 concurrent probes */
      const h1 = await wd.patrolOnce()
      expect(h1.probes.find((p) => p.probeId === 'worker-spin')?.status).toBe('healthy')
      expect(h1.probes.find((p) => p.probeId === 'worker-wait-legit')?.status).toBe('healthy')
      expect(h1.probes.find((p) => p.probeId === 'worker-drift')?.status).toBe('goal-drifted')
      expect(h1.probes.find((p) => p.probeId === 'worker-drift')?.stallKind).toBe('goal-drifted')
      const cRecoveredCount = [h1.probes.find((p) => p.probeId === 'worker-c-1'), h1.probes.find((p) => p.probeId === 'worker-c-2')].filter(
        (p) => p?.status === 'recovered',
      ).length
      expect(cRecoveredCount).toBe(1)

      fakeNow += 1000
      await wd.patrolOnce()
      expect(wd.getHealth().probes.find((p) => p.probeId === 'worker-wait-legit')?.status).toBe('healthy')

      /* Patrol 3: 3rd unchanged signature triggers spinning-no-progress; no-progress recover NEVER fakes 'recovered'! */
      fakeNow += 1000
      const h3 = await wd.patrolOnce()
      const spinSnap = h3.probes.find((p) => p.probeId === 'worker-spin')!
      expect(spinSnap.status).toBe('stalled-no-progress')
      expect(spinSnap.stallKind).toBe('spinning-no-progress')
      expect(spinRecoveryCalls).toBe(1)
      expect(spinSnap.recoveryCount).toBe(0)
      expect(h3.probes.find((p) => p.probeId === 'worker-wait-legit')?.status).toBe('healthy')

      /* Natural-language diagnostic query prioritizes asked probe & strips secrets, user paths, and private message bodies */
      const diag = wd.queryDiagnosticSummary('为什么 worker-drift 偏离目标了？')
      expect(diag.ok).toBe(true)
      expect(diag.affectedProbes[0]?.probeId).toBe('worker-drift')
      expect(diag.summary).toContain('worker-spin')
      expect(diag.summary).toContain('stalled-no-progress')
      expect(diag.summary).toContain('worker-drift')
      expect(diag.summary).toContain('goal-drifted')
      expect(diag.summary).not.toContain('sk-secret1234567890abcdef1234')
      expect(diag.summary).not.toContain('private user text')
      expect(diag.summary).not.toContain('Users\\alice')
      expect(diag.commitmentBudgets['commit-C']?.used).toBe(1)
      expect(diag.commitmentBudgets['commit-C']?.limit).toBe(1)
      expect(diag.commitmentBudgets['commit-A']?.used).toBe(0)

      /* After dispose(), queryDiagnosticSummary MUST honestly report ok:false (never fake healthy!) */
      wd.dispose()
      const disposedDiag = wd.queryDiagnosticSummary('still alive?')
      expect(disposedDiag.ok).toBe(false)
      expect(disposedDiag.summary).toContain('watchdog-disposed')
    } finally {
      wd.dispose()
    }
  })

  it('G9-04: Host core-plugin wires continuousSpeculative and watchdog diagnostic summary cleanly with zero-leak disposal', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'amadeus-g9-'))
    const core = createAmadeusCoreInstance(makeMockCordisCtx(), {
      principalId: 'owner',
      personaId: 'amadeus',
      memoryDbPath: join(tmp, 'mem', 'amadeus.sqlite'),
      memoryAssetDir: join(tmp, 'mem', 'assets'),
    })
    try {
      const reg = core.continuousSpeculative.registerConcern({
        concernId: 'host-concern-1',
        commitmentId: 'host-commit-1',
        rootLineageId: 'host-lin-1',
        objective: 'Host continuous check',
        allowedScopes: ['read-status'],
        grantRef: { grantId: 'grant-h1', scope: ['read-status'], revision: 1 },
      })
      expect(reg.ok).toBe(true)
      const diag = core.queryWatchdogDiagnostic('system status')
      expect(diag.ok).toBe(true)
      expect(typeof diag.summary).toBe('string')
    } finally {
      await core.hostMemoryRuntime.dispose()
      core.disposeAll()
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
