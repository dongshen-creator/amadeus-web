/* M2 Stage C-Fix · Group CF-2: Silent Stall Detection & Honest Self-Recovery on sole RuntimeWatchdog.
 * Verifies:
 *  1. Detects silent-stream stall, receipt-timeout, and unexpected worker termination
 *  2. Normal waiting-external / waiting-approval / paused activities NEVER false-alarm or get killed
 *  3. Hanging/slow probe timeout isolation: sibling probes still complete & heal without blocking
 *  4. Recovery without real new health/progress evidence NEVER reports 'recovered' or increments recoveredTotal
 *  5. deferred / noProgress NEVER burns success recovery quota; accurate attempt/deferred/success/failure counters
 *  6. Unconfirmed (unknown) external side effects NEVER blindly replay during recovery
 *  7. stop()/dispose() cancels in-flight probes and leaves ZERO leaked timers, listeners, or late recovery actions.
 */
import { describe, expect, it } from 'vitest'
import { createRuntimeWatchdog } from '../../src/orchestration/index.ts'

describe('M2 Stage C-Fix · CF-2: RuntimeWatchdog Silent Stall Detection & Honest Self-Recovery', () => {
  it('CF2-1: Detects silent stall / receipt timeout / abnormal termination while sparing normal waiting-external, waiting-approval, and paused activities', async () => {
    let fakeNow = 2_000_000_000_000
    const wd = createRuntimeWatchdog({ now: () => fakeNow })
    let waitExternalRecovers = 0
    let waitApprovalRecovers = 0
    let pausedRecovers = 0

    wd.registerProbe({
      probeId: 'p-wait-ext',
      check: () => ({ healthy: false, activityPhase: 'waiting-external', reason: 'awaiting-webhook', staleMs: 120_000 }),
      recover: () => {
        waitExternalRecovers += 1
        return { ok: true, progressEvidence: 'should-not-run' }
      },
    })
    wd.registerProbe({
      probeId: 'p-wait-app',
      check: () => ({ healthy: false, activityPhase: 'waiting-approval', reason: 'awaiting-user-approval', staleMs: 90_000 }),
      recover: () => {
        waitApprovalRecovers += 1
        return { ok: true, progressEvidence: 'should-not-run' }
      },
    })
    wd.registerProbe({
      probeId: 'p-paused',
      check: () => ({ healthy: false, activityPhase: 'paused', reason: 'user-paused', staleMs: 300_000 }),
      recover: () => {
        pausedRecovers += 1
        return { ok: true, progressEvidence: 'should-not-run' }
      },
    })
    wd.registerProbe({
      probeId: 'p-silent-stall',
      check: () => ({ healthy: false, activityPhase: 'active', stallKind: 'silent-stream', reason: 'stream-silent-45s', staleMs: 45_000 }),
    })
    wd.registerProbe({
      probeId: 'p-receipt-timeout',
      check: () => ({ healthy: false, activityPhase: 'active', stallKind: 'receipt-timeout', reason: 'control-receipt-timeout', staleMs: 15_000 }),
    })
    wd.registerProbe({
      probeId: 'p-worker-crash',
      check: () => ({ healthy: false, activityPhase: 'terminated', stallKind: 'worker-terminated', reason: 'exit-code-137' }),
    })

    const health = await wd.patrolOnce()
    expect(waitExternalRecovers).toBe(0)
    expect(waitApprovalRecovers).toBe(0)
    expect(pausedRecovers).toBe(0)

    const byId = new Map(health.probes.map((p) => [p.probeId, p]))
    expect(byId.get('p-wait-ext')?.status).toBe('healthy')
    expect(byId.get('p-wait-app')?.status).toBe('healthy')
    expect(byId.get('p-paused')?.status).toBe('healthy')
    expect(byId.get('p-silent-stall')?.status).toBe('stalled')
    expect(byId.get('p-receipt-timeout')?.status).toBe('stalled')
    expect(byId.get('p-worker-crash')?.status).toBe('degraded')
    expect(health.degradedCount).toBe(3)
    wd.dispose()
  })

  it('CF2-2: Hanging probe times out in isolation without blocking healthy sibling probes', async () => {
    const wd = createRuntimeWatchdog({ checkTimeoutMs: 60 })
    let siblingRan = false

    wd.registerProbe({
      probeId: 'p-hung',
      checkTimeoutMs: 50,
      check: (_signal?: AbortSignal) => new Promise(() => { /* intentionally never resolves */ }),
    })
    wd.registerProbe({
      probeId: 'p-fast-healthy',
      check: () => {
        siblingRan = true
        return { healthy: true, detail: 'alive' }
      },
    })

    const start = Date.now()
    const health = await wd.patrolOnce()
    const elapsed = Date.now() - start

    expect(siblingRan).toBe(true)
    expect(elapsed).toBeLessThan(1500)
    const hung = health.probes.find((p) => p.probeId === 'p-hung')
    const fast = health.probes.find((p) => p.probeId === 'p-fast-healthy')
    expect(hung?.status).toBe('stalled')
    expect(hung?.detail).toContain('timeout')
    expect(fast?.status).toBe('healthy')
    wd.dispose()
  })

  it('CF2-3: Recovery requires real new progress/health evidence (no fake recovered), preserves accurate attempt/deferred/success/failure counters, and NEVER blindly replays unknown external side effects', async () => {
    let fakeNow = 2_000_000_000_000
    const wd = createRuntimeWatchdog({ now: () => fakeNow })

    /* 1. Probe whose recover() returns ok:true WITHOUT progressEvidence while check() remains unhealthy -> NOT recovered! */
    let probeHealthy = false
    wd.registerProbe({
      probeId: 'p-no-evidence',
      requiresProgressVerification: true,
      cooldownMs: 0,
      maxRecoveries: 2,
      check: () => (probeHealthy ? { healthy: true, detail: 'new-seq-10' } : { healthy: false, reason: 'still-stuck', staleMs: 10_000 }),
      recover: () => ({ ok: true, detail: 'sent-restart-request' }),
    })

    /* 2. Probe with unconfirmed (unknown) external side effect -> MUST defer instead of blind replay! */
    let sideEffectReplays = 0
    wd.registerProbe({
      probeId: 'p-unknown-side-effect',
      cooldownMs: 0,
      check: () => ({
        healthy: false,
        reason: 'dispatch-unknown',
        hasUnconfirmedExternalSideEffect: true,
      }),
      recover: () => {
        sideEffectReplays += 1
        return { ok: true, progressEvidence: 'replayed' }
      },
    })

    /* 3. Probe with deferred recovery -> does NOT consume recoveryCount quota */
    wd.registerProbe({
      probeId: 'p-deferred',
      cooldownMs: 0,
      maxRecoveries: 1,
      check: () => ({ healthy: false, reason: 'busy-human' }),
      recover: () => ({ ok: false, deferred: true, detail: 'human-speaking' }),
    })

    const h1 = await wd.patrolOnce()
    const pNoEv = h1.probes.find((p) => p.probeId === 'p-no-evidence')!
    expect(pNoEv.status).not.toBe('recovered')
    expect(h1.recoveredTotal).toBe(0)
    expect(pNoEv.attemptCount).toBe(1)
    expect(pNoEv.successCount).toBe(0)
    expect(pNoEv.deferredCount).toBeGreaterThanOrEqual(1)
    expect(pNoEv.recoveryCount).toBe(0)

    const pUnk = h1.probes.find((p) => p.probeId === 'p-unknown-side-effect')!
    expect(sideEffectReplays).toBe(0)
    expect(pUnk.status).toBe('degraded')
    expect(pUnk.detail).toContain('unknown-side-effect')
    expect(pUnk.deferredCount).toBe(1)

    const pDef = h1.probes.find((p) => p.probeId === 'p-deferred')!
    expect(pDef.recoveryCount).toBe(0)
    expect(pDef.deferredCount).toBe(1)

    /* Now real progress actually happens -> recovery succeeds & counts honestly! */
    probeHealthy = true
    fakeNow += 1000
    wd.registerProbe({
      probeId: 'p-real-heal',
      requiresProgressVerification: true,
      cooldownMs: 0,
      check: () => ({ healthy: false, reason: 'transient-drop', staleMs: 5_000 }),
      recover: () => ({ ok: true, progressEvidence: 'resumed-at-seq-42', detail: 'stream-resumed' }),
    })
    const h2 = await wd.patrolOnce()
    const pHeal = h2.probes.find((p) => p.probeId === 'p-real-heal')!
    expect(pHeal.status).toBe('recovered')
    expect(pHeal.successCount).toBe(1)
    expect(h2.recoveredTotal).toBe(1)
    wd.dispose()
  })

  it('CF2-4: stop()/dispose() cancels in-flight patrol and prevents any late recovery action or leaked timers', async () => {
    const wd = createRuntimeWatchdog({ intervalMs: 30 })
    let lateRecoverRan = false
    let releaseCheck!: () => void

    wd.registerProbe({
      probeId: 'p-slow-before-stop',
      check: () =>
        new Promise((resolve) => {
          releaseCheck = () => resolve({ healthy: false, reason: 'late-failure' })
        }),
      recover: () => {
        lateRecoverRan = true
        return { ok: true, progressEvidence: 'late' }
      },
    })

    wd.start(30)
    expect(wd.isTimerActive()).toBe(true)
    const patrolPromise = wd.patrolOnce()
    await new Promise((r) => setTimeout(r, 10))
    wd.dispose()
    expect(wd.isTimerActive()).toBe(false)
    releaseCheck()
    await patrolPromise
    expect(lateRecoverRan).toBe(false)
  })
})
