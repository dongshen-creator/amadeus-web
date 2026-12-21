/* Mechanical envelope guard, provenance separation, and three-state receipt contract tests. */
import { expect, it } from 'vitest'
import type {
  EnvelopeGuardContext,
  MessageEnvelope,
  ParticipantCapabilities,
} from '../../src/orchestration/index.ts'
import {
  ENVELOPE_PROTOCOL_VERSION,
  assertSupportedOp,
  createReceipt,
  utf8ByteLength,
  validateEnvelope,
} from '../../src/orchestration/index.ts'

const baseEnvelope = (): MessageEnvelope => ({
  protocolVersion: ENVELOPE_PROTOCOL_VERSION,
  messageId: 'msg-1',
  correlationId: 'corr-1',
  causationId: null,
  participantId: 'part-a',
  principalId: 'principal-1',
  sessionId: 'sess-1',
  personaId: 'persona-1',
  generation: 1,
  taskId: 'task-1',
  taskRevision: 2,
  frameRevision: 0,
  occurredAt: 100,
  recordedAt: 100,
  expiresAt: 1000,
  kind: 'candidate',
  classification: 'public-text',
  provenance: {
    kind: 'user',
    originId: 'user-input-1',
    evidenceIds: ['ev-1'],
    summary: 'User requested counting colors',
  },
  payload: { text: 'red, red, blue' },
})

const baseContext = (): EnvelopeGuardContext => ({
  nowMs: 200,
  expectedPrincipalId: 'principal-1',
  minGeneration: 1,
  minTaskRevisions: new Map([['task-1', 2]]),
  seenMessageIds: new Set<string>(),
})

it('E01 accepts a well-formed envelope and returns a frozen deep copy', () => {
  const input = baseEnvelope()
  const result = validateEnvelope(input, baseContext())
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.value).toEqual(input)
  expect(result.value).not.toBe(input)
  expect(Object.isFrozen(result.value)).toBe(true)
})

it('E02 preserves all five provenance kinds distinctly and rejects unknown provenance kind', () => {
  for (const kind of ['fact', 'user', 'tool', 'inference', 'candidate'] as const) {
    const env = { ...baseEnvelope(), messageId: 'msg-' + kind, provenance: { ...baseEnvelope().provenance, kind } }
    const okRes = validateEnvelope(env, baseContext())
    expect(okRes.ok).toBe(true)
    if (okRes.ok) expect(okRes.value.provenance.kind).toBe(kind)
  }
  const bad = { ...baseEnvelope(), provenance: { ...baseEnvelope().provenance, kind: 'rumor' } }
  const res = validateEnvelope(bad, baseContext())
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.code).toBe('invalid-envelope')
})

it('E03 rejects unauthorized principal, expired envelope, stale generation, stale taskRevision, and duplicate messageId', () => {
  const wrongPrincipal = validateEnvelope({ ...baseEnvelope(), principalId: 'principal-other' }, baseContext())
  expect(wrongPrincipal.ok).toBe(false)
  if (!wrongPrincipal.ok) expect(wrongPrincipal.code).toBe('unauthorized')

  const expired = validateEnvelope({ ...baseEnvelope(), expiresAt: 200 }, baseContext())
  expect(expired.ok).toBe(false)
  if (!expired.ok) expect(expired.code).toBe('expired')

  const staleGen = validateEnvelope({ ...baseEnvelope(), generation: 0 }, baseContext())
  expect(staleGen.ok).toBe(false)
  if (!staleGen.ok) expect(staleGen.code).toBe('stale-generation')

  const staleRev = validateEnvelope({ ...baseEnvelope(), taskRevision: 1 }, baseContext())
  expect(staleRev.ok).toBe(false)
  if (!staleRev.ok) expect(staleRev.code).toBe('stale-revision')

  const dup = validateEnvelope(baseEnvelope(), { ...baseContext(), seenMessageIds: new Set(['msg-1']) })
  expect(dup.ok).toBe(false)
  if (!dup.ok) expect(dup.code).toBe('duplicate')
})

it('E04 rejects oversized payload, secret:true payload marker, and cyclic input without throwing', () => {
  const huge = { ...baseEnvelope(), payload: { data: 'a'.repeat(20000) } }
  const hugeRes = validateEnvelope(huge, baseContext())
  expect(hugeRes.ok).toBe(false)
  if (!hugeRes.ok) expect(hugeRes.code).toBe('payload-too-large')

  const secretPayload = { ...baseEnvelope(), payload: { token: { secret: true, value: 'x' } } }
  const secretRes = validateEnvelope(secretPayload, baseContext())
  expect(secretRes.ok).toBe(false)
  if (!secretRes.ok) expect(secretRes.code).toBe('secret-prohibited')

  const cyclic: Record<string, unknown> = { ...baseEnvelope() }
  cyclic['self'] = cyclic
  const cyclicRes = validateEnvelope(cyclic, baseContext())
  expect(cyclicRes.ok).toBe(false)
  if (!cyclicRes.ok) expect(cyclicRes.code).toBe('invalid-envelope')
})

it('E05 enforces honest unsupported errors and separates receive, control-applied, and quiescent receipts', () => {
  const caps: ParticipantCapabilities = {
    participantId: 'sensor-readonly',
    principalId: 'principal-1',
    supportedOps: ['context'],
    allowedClassifications: ['public-text'],
    audienceScopes: ['local'],
    maxPending: 8,
    maxPayloadBytes: 4096,
  }
  expect(assertSupportedOp(caps, 'context').ok).toBe(true)
  const pause = assertSupportedOp(caps, 'pause')
  expect(pause.ok).toBe(false)
  if (!pause.ok) {
    expect(pause.code).toBe('unsupported')
    expect(pause.retryable).toBe(false)
  }

  const r1 = createReceipt({
    state: 'receive',
    receiptId: 'rcpt-1',
    requestMessageId: 'req-1',
    correlationId: 'corr-1',
    participantId: 'sensor-readonly',
    targetId: 'proj-1',
    frameRevision: 1,
    generation: 1,
    recordedAt: 201,
    disposition: 'accepted',
  })
  const r2 = createReceipt({ ...r1, state: 'control-applied', receiptId: 'rcpt-2', recordedAt: 202 })
  const r3 = createReceipt({ ...r1, state: 'quiescent', receiptId: 'rcpt-3', recordedAt: 203 })
  expect(r1.state).toBe('receive')
  expect(r2.state).toBe('control-applied')
  expect(r3.state).toBe('quiescent')
  expect(utf8ByteLength({ text: '你好' })).toBeGreaterThan(10)
})
