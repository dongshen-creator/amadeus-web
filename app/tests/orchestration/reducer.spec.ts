/* Deterministic bounded DAG Reducer tests: Kahn dispatch, waiting-external slot release, CAS cancel, three-state drain, and stale guard. */
import { expect, it } from 'vitest'
import { admitRun, compile, reduceRun } from '../../src/orchestration/index.ts'
import { g4FL, g4FS } from './fixtures.ts'

it('R01 runs a two-node DAG via Kahn activation and completes with frozen outputs', () => {
  const fixture = g4FL()
  const compiled = compile(fixture.input, fixture.context)
  expect(compiled.ok).toBe(true)
  const admitted = admitRun(compiled, {
    runId: 'run-1',
    lineageId: 'lin-1',
    principalId: 'user-a',
    generation: 1,
    nowMs: 100,
  })
  expect(admitted.ok).toBe(true)
  if (!admitted.ok) return
  expect(admitted.value.nodes['n1']?.state).toBe('ready')
  expect(admitted.value.nodes['n2']?.state).toBe('pending')

  const d1 = reduceRun(admitted.value, { type: 'dispatch', nowMs: 105 })
  expect(d1.effects).toHaveLength(1)
  expect(d1.effects[0]?.kind).toBe('invoke-node')
  expect(d1.state.inFlightCount).toBe(1)
  expect(d1.state.nodes['n1']?.state).toBe('running')

  const attempt1 = d1.state.nodes['n1']!.activeAttemptId!
  const c1 = reduceRun(d1.state, {
    type: 'node-completed',
    nodeId: 'n1',
    attemptId: attempt1,
    generation: 1,
    outputs: { out: { eventId: 'e1', status: 'ready' } },
    stepsUsed: 1,
    tokensUsed: 1,
    nowMs: 110,
  })
  expect(c1.state.nodes['n1']?.state).toBe('succeeded')
  expect(c1.state.nodes['n2']?.state).toBe('ready')
  expect(c1.state.inFlightCount).toBe(0)

  const d2 = reduceRun(c1.state, { type: 'dispatch', nowMs: 112 })
  const attempt2 = d2.state.nodes['n2']!.activeAttemptId!
  const c2 = reduceRun(d2.state, {
    type: 'node-completed',
    nodeId: 'n2',
    attemptId: attempt2,
    generation: 1,
    outputs: { out: { eventId: 'e1', status: 'done' } },
    stepsUsed: 1,
    tokensUsed: 1,
    nowMs: 115,
  })
  expect(c2.state.status).toBe('succeeded')
  expect(c2.state.nodes['n2']?.state).toBe('succeeded')
  expect(c2.state.budgetUsed.steps).toBe(2)
})

it('R02 releases execution slot on waiting-external while holding external job budget and validates waitToken on resume', () => {
  const fixture = g4FS()
  const compiled = compile(fixture.input, fixture.context)
  expect(compiled.ok).toBe(true)
  const admitted = admitRun(compiled, {
    runId: 'run-wait',
    lineageId: 'lin-wait',
    principalId: 'user-a',
    generation: 1,
    nowMs: 100,
  })
  expect(admitted.ok).toBe(true)
  if (!admitted.ok) return

  const d1 = reduceRun(admitted.value, { type: 'dispatch', nowMs: 101 })
  const attempt = d1.state.nodes['n1']!.activeAttemptId!
  const w1 = reduceRun(d1.state, {
    type: 'node-waiting',
    nodeId: 'n1',
    attemptId: attempt,
    generation: 1,
    waitToken: 'tok-1',
    sourceId: 'source-a',
    port: 'in',
    expiresAt: 500,
    externalJobId: 'ssh-job-1',
    nowMs: 102,
  })
  expect(w1.state.nodes['n1']?.state).toBe('waiting-external')
  expect(w1.state.inFlightCount).toBe(0)
  expect(w1.state.activeExternalJobs).toBe(1)

  const wrongTok = reduceRun(w1.state, {
    type: 'external-evidence',
    nodeId: 'n1',
    waitToken: 'wrong-tok',
    sourceId: 'source-a',
    generation: 1,
    payload: { eventId: 'e1', status: 'ready' },
    nowMs: 105,
  })
  expect(wrongTok.rejected?.code).toBe('stale-revision')
  expect(wrongTok.state.nodes['n1']?.state).toBe('waiting-external')

  const resumed = reduceRun(w1.state, {
    type: 'external-evidence',
    nodeId: 'n1',
    waitToken: 'tok-1',
    sourceId: 'source-a',
    generation: 1,
    payload: { eventId: 'e1', status: 'ready' },
    nowMs: 106,
  })
  expect(resumed.rejected).toBeUndefined()
  expect(resumed.state.nodes['n1']?.state).toBe('ready')
  expect(resumed.state.activeExternalJobs).toBe(0)
})

it('R03 enforces CAS cancel, separates receive/control-applied/quiescent until callback-settled, and rejects stale completions', () => {
  const fixture = g4FL()
  const compiled = compile(fixture.input, fixture.context)
  const admitted = admitRun(compiled, {
    runId: 'run-cancel',
    lineageId: 'lin-cancel',
    principalId: 'user-a',
    generation: 2,
    nowMs: 100,
  })
  expect(admitted.ok).toBe(true)
  if (!admitted.ok) return

  const d1 = reduceRun(admitted.value, { type: 'dispatch', nowMs: 105 })
  const attempt = d1.state.nodes['n1']!.activeAttemptId!

  const wrongCas = reduceRun(d1.state, {
    type: 'cancel',
    requestMessageId: 'req-bad',
    expectedRunRevision: 99,
    scope: 'run',
    reason: 'barge-in',
    nowMs: 106,
  })
  expect(wrongCas.rejected?.code).toBe('stale-revision')

  const cancel = reduceRun(d1.state, {
    type: 'cancel',
    requestMessageId: 'req-cancel-1',
    expectedRunRevision: d1.state.runRevision,
    scope: 'run',
    reason: 'barge-in',
    nowMs: 107,
  })
  expect(cancel.state.status).toBe('cancelling')
  expect(cancel.state.nodes['n2']?.state).toBe('cancelled')
  expect(cancel.effects.some((e) => e.kind === 'cancel-node' && e.nodeId === 'n1')).toBe(true)
  expect(cancel.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])

  /* Late completion from old generation or after cancel must not overwrite state to succeeded. */
  const staleDone = reduceRun(cancel.state, {
    type: 'node-completed',
    nodeId: 'n1',
    attemptId: attempt,
    generation: 1,
    outputs: { out: { eventId: 'e1', status: 'done' } },
    nowMs: 108,
  })
  expect(staleDone.rejected).toBeDefined()
  expect(staleDone.state.status).toBe('cancelling')

  const settled = reduceRun(cancel.state, {
    type: 'callback-settled',
    nodeId: 'n1',
    attemptId: attempt,
    requestMessageId: 'req-cancel-1',
    nowMs: 110,
  })
  expect(settled.state.status).toBe('cancelled')
  expect(settled.state.inFlightCount).toBe(0)
  expect(settled.receipts.map((r) => r.state)).toEqual(['quiescent'])
})
