/* Functional Global Workspace tests: competition, authorized projection, three-state receipts, conflicts, generation, and disposal. */
import { expect, it } from 'vitest'
import type {
  CandidatePayload,
  ControlReceipt,
  IntentPayload,
  MessageEnvelope,
  ParticipantCapabilities,
  ReintegrationPayload,
  SituationItemPayload,
  WorkspaceProjection,
} from '../../src/orchestration/index.ts'
import { ENVELOPE_PROTOCOL_VERSION, createGlobalWorkspace } from '../../src/orchestration/index.ts'

const env = <T>(
  overrides: Partial<MessageEnvelope<T>> & {
    readonly messageId: string
    readonly kind: MessageEnvelope['kind']
    readonly payload: T
  },
): MessageEnvelope<T> => ({
  protocolVersion: ENVELOPE_PROTOCOL_VERSION,
  correlationId: 'corr-1',
  causationId: null,
  participantId: 'part-input',
  principalId: 'user-1',
  sessionId: 'sess-1',
  personaId: 'amadeus',
  generation: 1,
  taskId: 'task-1',
  taskRevision: 1,
  frameRevision: 0,
  occurredAt: 100,
  recordedAt: 100,
  expiresAt: 5000,
  classification: 'public-text',
  provenance: {
    kind: 'user',
    originId: 'origin-1',
    evidenceIds: ['ev-1'],
    summary: 'summary',
  },
  ...overrides,
})

const caps = (
  participantId: string,
  allowedClassifications: readonly string[],
  supportedOps: ParticipantCapabilities['supportedOps'] = ['context', 'stop'],
  principalId = 'user-1',
): ParticipantCapabilities => ({
  participantId,
  principalId,
  supportedOps,
  allowedClassifications,
  audienceScopes: ['local'],
  maxPending: 8,
  maxPayloadBytes: 4096,
})

it('W01 advances frameRevision through intent, candidate competition, authorized minimal projection, three-state receipts, and re-integration', () => {
  const ws = createGlobalWorkspace({ principalId: 'user-1', personaId: 'amadeus', initialGeneration: 1, nowMs: 100 })
  const seenPublic: WorkspaceProjection[] = []
  const seenPrivate: WorkspaceProjection[] = []

  const disposePub = ws.registerParticipant(caps('worker-public', ['public-text']), (p) => {
    seenPublic.push(p)
    return {
      state: 'receive',
      receiptId: 'rcpt-pub-recv',
      requestMessageId: p.deliveryId,
      correlationId: p.projectionId,
      participantId: 'worker-public',
      targetId: p.projectionId,
      frameRevision: p.frameRevision,
      generation: p.generation,
      recordedAt: 205,
      disposition: 'accepted',
    }
  })
  const disposePriv = ws.registerParticipant(caps('worker-private', ['public-text', 'private-note']), (p) => {
    seenPrivate.push(p)
  })
  expect(disposePub.ok && disposePriv.ok).toBe(true)

  const intentRes = ws.submitIntent(
    env<IntentPayload>({
      messageId: 'm-intent',
      kind: 'context',
      payload: { intentId: 'intent-count', goal: 'count colors', constraints: { format: 'kv' } },
    }),
    110,
  )
  expect(intentRes.ok).toBe(true)
  expect(ws.snapshot().frameRevision).toBe(1)

  const c1 = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-c1',
      kind: 'candidate',
      classification: 'public-text',
      occurredAt: 120,
      payload: { candidateId: 'cand-low', priority: 20, intentId: null, payloadSummary: 'low priority item' },
    }),
    120,
  )
  const c2 = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-c2',
      kind: 'candidate',
      classification: 'public-text',
      occurredAt: 130,
      payload: { candidateId: 'cand-high', priority: 80, intentId: 'intent-count', payloadSummary: 'high priority public item' },
    }),
    130,
  )
  const c3 = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-c3',
      kind: 'candidate',
      classification: 'private-note',
      occurredAt: 140,
      payload: { candidateId: 'cand-secret-cls', priority: 90, intentId: 'intent-count', payloadSummary: 'private classification item' },
    }),
    140,
  )
  expect(c1.ok && c2.ok && c3.ok).toBe(true)

  const sel = ws.selectFocus(200)
  expect(sel.ok).toBe(true)
  if (!sel.ok) return
  expect(sel.value.frame.focus.map((f) => f.candidateId)).toEqual(['cand-secret-cls', 'cand-high', 'cand-low'])

  /* Minimal authorized projection: worker-public must NEVER see private-note. */
  expect(seenPublic).toHaveLength(1)
  expect(seenPublic[0]!.focus.map((f) => f.candidateId)).toEqual(['cand-high', 'cand-low'])
  expect(seenPrivate).toHaveLength(1)
  expect(seenPrivate[0]!.focus.map((f) => f.candidateId)).toEqual(['cand-secret-cls', 'cand-high', 'cand-low'])

  /* Three-state receipt separation: receive !== control-applied !== quiescent. */
  const pubDelivery = ws.deliveries().find((d) => d.recipientId === 'worker-public')!
  expect(pubDelivery.received).toBe(true)
  expect(pubDelivery.applied).toBe(false)
  expect(pubDelivery.quiescent).toBe(false)

  const appliedReceipt: ControlReceipt = {
    state: 'control-applied',
    receiptId: 'rcpt-pub-applied',
    requestMessageId: pubDelivery.deliveryId,
    correlationId: pubDelivery.projectionId,
    participantId: 'worker-public',
    targetId: pubDelivery.projectionId,
    frameRevision: pubDelivery.frameRevision,
    generation: 1,
    recordedAt: 210,
  }
  const applied = ws.recordReceipt(appliedReceipt, 210)
  expect(applied.ok).toBe(true)
  if (applied.ok) {
    expect(applied.value.applied).toBe(true)
    expect(applied.value.quiescent).toBe(false)
  }

  /* Re-integration advances frameRevision and updates activity summary. */
  const revBefore = ws.snapshot().frameRevision
  const reint = ws.reintegrateResult(
    env<ReintegrationPayload>({
      messageId: 'm-result-1',
      kind: 'result',
      participantId: 'worker-public',
      causationId: pubDelivery.deliveryId,
      classification: 'public-text',
      provenance: { kind: 'tool', originId: 'worker-public', evidenceIds: ['ev-count'], summary: 'red: 2, blue: 1' },
      payload: { activityId: 'act-count', status: 'succeeded', summary: 'red: 2, blue: 1' },
    }),
    pubDelivery.projectionId,
    220,
  )
  expect(reint.ok).toBe(true)
  expect(ws.snapshot().frameRevision).toBe(revBefore + 1)
  expect(ws.snapshot().activities.some((a) => a.activityId === 'act-count' && a.summary === 'red: 2, blue: 1')).toBe(true)
})

it('W02 rejects unauthorized, expired, and stale-generation submissions without advancing frameRevision', () => {
  const ws = createGlobalWorkspace({ principalId: 'user-1', initialGeneration: 2, nowMs: 100 })
  const initialRev = ws.snapshot().frameRevision

  const unauth = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-unauth',
      kind: 'candidate',
      principalId: 'intruder',
      generation: 2,
      payload: { candidateId: 'c-1', priority: 50, payloadSummary: 'bad' },
    }),
    200,
  )
  const expired = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-exp',
      kind: 'candidate',
      generation: 2,
      expiresAt: 150,
      payload: { candidateId: 'c-2', priority: 50, payloadSummary: 'old' },
    }),
    200,
  )
  const stale = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-stale',
      kind: 'candidate',
      generation: 1,
      payload: { candidateId: 'c-3', priority: 50, payloadSummary: 'stale' },
    }),
    200,
  )
  expect(unauth.ok).toBe(false)
  expect(expired.ok).toBe(false)
  expect(stale.ok).toBe(false)
  expect(ws.snapshot().frameRevision).toBe(initialRev)
  expect(ws.rejections()).toHaveLength(3)
})

it('W03 enforces maxFocusItems, maxFocusBytes, maxCandidates busy backpressure, and bounded peripheral overflow', () => {
  const ws = createGlobalWorkspace({
    principalId: 'user-1',
    initialGeneration: 1,
    nowMs: 100,
    limits: { maxCandidates: 3, maxFocusItems: 2, maxFocusBytes: 4096, maxPeripheralItems: 1 },
  })
  for (let i = 1; i <= 3; i += 1) {
    const r = ws.submitCandidate(
      env<CandidatePayload>({
        messageId: 'm-' + i,
        kind: 'candidate',
        payload: { candidateId: 'cand-' + i, priority: i * 10, payloadSummary: 'item ' + i },
      }),
      100 + i,
    )
    expect(r.ok).toBe(true)
  }
  const busy = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-4',
      kind: 'candidate',
      payload: { candidateId: 'cand-4', priority: 99, payloadSummary: 'overflow' },
    }),
    105,
  )
  expect(busy.ok).toBe(false)
  if (!busy.ok) {
    expect(busy.code).toBe('busy')
    expect(busy.retryable).toBe(true)
  }

  const sel = ws.selectFocus(110)
  expect(sel.ok).toBe(true)
  if (!sel.ok) return
  expect(sel.value.frame.focus.map((c) => c.candidateId)).toEqual(['cand-3', 'cand-2'])
  expect(sel.value.frame.peripheral).toHaveLength(1)
  expect(sel.value.frame.peripheral[0]!.candidateId).toBe('cand-1')
})

it('W04 preserves both sides of a structured conflict and never upgrades provenance truth via attentionCount', () => {
  const ws = createGlobalWorkspace({ principalId: 'user-1', initialGeneration: 1, nowMs: 100 })
  const r1 = ws.submitSituationItem(
    env<SituationItemPayload>({
      messageId: 'm-s1',
      kind: 'context',
      provenance: { kind: 'inference', originId: 'model-1', evidenceIds: ['ev-a'], summary: 'hypothesis A', confidence: 0.4 },
      payload: { itemId: 'item-1', subject: 'topic-x', validFrom: 100, validUntil: 5000, conflictKey: 'key-x', status: 'active' },
    }),
    110,
  )
  const r2 = ws.submitSituationItem(
    env<SituationItemPayload>({
      messageId: 'm-s2',
      kind: 'context',
      provenance: { kind: 'tool', originId: 'tool-1', evidenceIds: ['ev-b'], summary: 'observed B' },
      payload: { itemId: 'item-2', subject: 'topic-x', validFrom: 120, validUntil: 5000, conflictKey: 'key-x', status: 'active' },
    }),
    120,
  )
  expect(r1.ok && r2.ok).toBe(true)
  const frame = ws.snapshot()
  expect(frame.situation).toHaveLength(2)
  expect(frame.conflicts).toHaveLength(1)
  expect(frame.conflicts[0]!.itemIds).toEqual(['item-1', 'item-2'])

  /* Repeated candidate attention on item-1 must NOT change provenance kind or confidence. */
  ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-att-1',
      kind: 'candidate',
      provenance: { kind: 'inference', originId: 'model-1', evidenceIds: ['ev-a'], summary: 'hypothesis A', confidence: 0.4 },
      payload: { candidateId: 'cand-att', priority: 90, payloadSummary: 'attending item-1', detailRef: 'item-1' },
    }),
    130,
  )
  ws.selectFocus(140)
  ws.selectFocus(150)
  const item1 = ws.snapshot().situation.find((s) => s.itemId === 'item-1')!
  expect(item1.attentionCount).toBe(2)
  expect(item1.provenance.kind).toBe('inference')
  expect(item1.provenance.confidence).toBe(0.4)
})

it('W05 returns unsupported for undeclared control ops, blocks old generation after advance, and stops deliveries on dispose', () => {
  const ws = createGlobalWorkspace({ principalId: 'user-1', initialGeneration: 1, nowMs: 100 })
  let deliveredCount = 0
  const reg = ws.registerParticipant(caps('readonly-mod', ['public-text'], ['context']), () => {
    deliveredCount += 1
  })
  expect(reg.ok).toBe(true)
  if (!reg.ok) return

  const pauseRes = ws.requestControl('readonly-mod', 'pause', 'ctrl-1', 110)
  expect(pauseRes.ok).toBe(false)
  if (!pauseRes.ok) expect(pauseRes.code).toBe('unsupported')

  /* Unsubscribe stops all future deliveries cleanly with zero listener leaks. */
  reg.value()
  expect(ws.participantCount()).toBe(0)
  ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-after-unsub',
      kind: 'candidate',
      payload: { candidateId: 'c-after', priority: 50, payloadSummary: 'after unsub' },
    }),
    120,
  )
  ws.selectFocus(130)
  expect(deliveredCount).toBe(0)

  /* Generation advance invalidates older-generation envelopes. */
  const adv = ws.advanceGeneration(2, 140)
  expect(adv.ok).toBe(true)
  const oldGen = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-old-gen',
      kind: 'candidate',
      generation: 1,
      payload: { candidateId: 'c-old-gen', priority: 99, payloadSummary: 'late gen 1' },
    }),
    150,
  )
  expect(oldGen.ok).toBe(false)
  if (!oldGen.ok) expect(oldGen.code).toBe('stale-generation')

  /* Workspace dispose rejects further mutations cleanly. */
  ws.dispose()
  const afterDispose = ws.submitCandidate(
    env<CandidatePayload>({
      messageId: 'm-after-dispose',
      kind: 'candidate',
      generation: 2,
      payload: { candidateId: 'c-disp', priority: 10, payloadSummary: 'after dispose' },
    }),
    160,
  )
  expect(afterDispose.ok).toBe(false)
  if (!afterDispose.ok) expect(afterDispose.code).toBe('disposed')
})
