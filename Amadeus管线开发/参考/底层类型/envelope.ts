/* Bidirectional message envelopes, mechanical guard, and three-state control receipts. */
import type { Id, JsonValue } from './ir.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from './limits.ts'

export const ENVELOPE_PROTOCOL_VERSION = '1.0.0' as const

export type ProvenanceKind = 'fact' | 'user' | 'tool' | 'inference' | 'candidate'

/** D2 Three-Way Mechanical DataPurpose Separation:
 *  - internal-record: internal observations, RECORD #... logs, GW thoughts/heartbeats (mechanically forbidden from human text, TTS, and external channels).
 *  - human-expression: natural-language expression for an authorized human audience via GW SpeechIntent + sole Language exit.
 *  - external-action: structured external tool/device action via authorized executor + permission gate. */
export type DataPurpose = 'internal-record' | 'human-expression' | 'external-action'
export type DataPurposeTargetSurface = 'human-text' | 'tts' | 'external-channel' | 'gw-internal' | 'external-action'
export type DeltaBaseline = 'first' | 'gap' | 'monotonic'
export type TrustedInputSource =
  | 'human-ui'
  | 'human-voice'
  | 'external-observation'
  | 'internal-reminder'
  | 'system-recovery'
  | 'router-internal'
  | 'worker-callback'

export const DATA_PURPOSES: ReadonlySet<string> = new Set([
  'internal-record',
  'human-expression',
  'external-action',
])

export const INTERNAL_RECORD_TEXT_RE =
  /(?:^\s*RECORD\s*#\d+|仅记录\s*[，,、]?\s*不回复|\[GW\s*发言候选|\[GW\s*自驱下一步意图|\[执行连续性事实脉冲|\[持久汇报|\[视觉触发执行回执\]|\[系统内部提醒\]|\[内部思考\]|\bgw-discovered-|\bgw-goal-|\brouterDirective\b|\bbasedOnFrameRevision\b)/i

export function isInternalRecordText(text: unknown): boolean {
  return typeof text === 'string' && text.trim().length > 0 && INTERNAL_RECORD_TEXT_RE.test(text)
}

export type DataPurposeGuardResult =
  | { readonly ok: true; readonly dataPurpose: DataPurpose; readonly legacyTextWarning?: boolean }
  | {
      readonly ok: false
      readonly code: 'internal-record-prohibited' | 'data-purpose-mismatch' | 'missing-data-purpose'
      readonly reason: string
    }

/** Mechanical DataPurpose assignment by controlled source boundary (NEVER inferred from natural-language text). */
export function assignMechanicalDataPurpose(
  boundary:
    | 'gw-internal'
    | 'router-execution'
    | 'sensory-observation'
    | 'external-observation'
    | 'gw-speech-intent'
    | 'external-action-dispatch',
): DataPurpose {
  if (boundary === 'gw-speech-intent') return 'human-expression'
  if (boundary === 'external-action-dispatch') return 'external-action'
  return 'internal-record'
}

/** Mechanical D2/R-5 boundary gate: prevents internal-record payloads (and, in strict mode, unlabeled payloads)
 *  from crossing into human text, TTS, or external channels. Natural-language regex is ONLY a defensive stopgap,
 *  NEVER a mechanism that grants outbound eligibility! */
export function guardDataPurposeBoundary(input: {
  readonly dataPurpose?: DataPurpose | string | null
  readonly text?: string | null
  readonly targetSurface: DataPurposeTargetSurface
  readonly requireExplicitPurpose?: boolean
}): DataPurposeGuardResult {
  const rawPurpose = typeof input.dataPurpose === 'string' ? input.dataPurpose.trim().toLowerCase() : ''
  const inferredInternal = isInternalRecordText(input.text)
  const hasValidExplicitPurpose =
    rawPurpose === 'internal-record' || rawPurpose === 'human-expression' || rawPurpose === 'external-action'

  if (input.requireExplicitPurpose === true && !hasValidExplicitPurpose && input.targetSurface !== 'gw-internal') {
    return Object.freeze({
      ok: false,
      code: 'missing-data-purpose',
      reason: `D2/C0: explicit mechanical DataPurpose is required before crossing into "${input.targetSurface}"`,
    })
  }
  const effectivePurpose: DataPurpose =
    rawPurpose === 'internal-record' || inferredInternal
      ? 'internal-record'
      : rawPurpose === 'external-action'
        ? 'external-action'
        : 'human-expression'

  if (effectivePurpose === 'internal-record' && input.targetSurface !== 'gw-internal') {
    return Object.freeze({
      ok: false,
      code: 'internal-record-prohibited',
      reason: `D2/R-5: internal-record payload is mechanically forbidden from targetSurface "${input.targetSurface}"`,
    })
  }
  if (
    effectivePurpose === 'external-action' &&
    (input.targetSurface === 'human-text' || input.targetSurface === 'tts')
  ) {
    return Object.freeze({
      ok: false,
      code: 'data-purpose-mismatch',
      reason: `D2/R-5: external-action payload cannot be emitted directly to "${input.targetSurface}"`,
    })
  }
  return Object.freeze({ ok: true, dataPurpose: effectivePurpose })
}

export interface Provenance {
  readonly kind: ProvenanceKind
  readonly originId: Id
  readonly evidenceIds: readonly Id[]
  readonly summary: string
  readonly confidence?: number
}

export type EnvelopeKind =
  | 'context'
  | 'candidate'
  | 'progress'
  | 'result'
  | 'failure'
  | 'control'
  | 'receipt'

export interface MessageEnvelope<TPayload = JsonValue> {
  readonly protocolVersion: typeof ENVELOPE_PROTOCOL_VERSION
  readonly messageId: Id
  readonly correlationId: Id
  readonly causationId: Id | null
  readonly participantId: Id
  readonly principalId: Id
  readonly sessionId: Id | null
  readonly personaId: Id | null
  readonly generation: number
  readonly taskId: Id | null
  readonly taskRevision: number | null
  readonly frameRevision: number
  readonly occurredAt: number
  readonly recordedAt: number
  readonly expiresAt: number
  readonly kind: EnvelopeKind
  readonly classification: Id
  readonly provenance: Provenance
  readonly dataPurpose?: DataPurpose
  readonly payload: TPayload
}

export type ReceiptState = 'receive' | 'control-applied' | 'quiescent' | 'unsupported'
export type ReceiveDisposition = 'accepted' | 'deferred' | 'duplicate' | 'busy' | 'rejected'

export interface ControlReceipt {
  readonly state: ReceiptState
  readonly receiptId: Id
  readonly requestMessageId: Id
  readonly correlationId: Id
  readonly participantId: Id
  readonly targetId: Id
  readonly frameRevision: number
  readonly generation: number
  readonly recordedAt: number
  readonly disposition?: ReceiveDisposition
  readonly reason?: string
}

export type CapabilityOp = 'context' | 'pause' | 'stop' | 'revise' | 'subscribe'

export interface ParticipantCapabilities {
  readonly participantId: Id
  readonly principalId: Id
  readonly supportedOps: readonly CapabilityOp[]
  readonly allowedClassifications: readonly Id[]
  readonly audienceScopes: readonly Id[]
  readonly maxPending: number
  readonly maxPayloadBytes: number
}

export type EnvelopeRejectCode =
  | 'invalid-envelope'
  | 'unsupported'
  | 'unauthorized'
  | 'expired'
  | 'stale-generation'
  | 'stale-revision'
  | 'stale-frame-revision'
  | 'evidence-revoked'
  | 'duplicate'
  | 'payload-too-large'
  | 'secret-prohibited'
  | 'busy'
  | 'disposed'

export type GuardResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly code: EnvelopeRejectCode
      readonly message: string
      readonly retryable: boolean
    }

export interface EnvelopeGuardContext {
  readonly nowMs: number
  readonly expectedPrincipalId: Id
  readonly minGeneration: number
  readonly minTaskRevisions?: ReadonlyMap<Id, number>
  readonly seenMessageIds?: ReadonlySet<Id>
  readonly maxEnvelopeBytes?: number
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const PROVENANCE_KINDS: ReadonlySet<string> = new Set(['fact', 'user', 'tool', 'inference', 'candidate'])
const ENVELOPE_KINDS: ReadonlySet<string> = new Set([
  'context',
  'candidate',
  'progress',
  'result',
  'failure',
  'control',
  'receipt',
])

const isId = (value: unknown): value is Id => typeof value === 'string' && ID_PATTERN.test(value)
const isNonNegInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const getOwn = (value: unknown, key: string): unknown => {
  const rec = record(value)
  if (rec === undefined) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(rec, key)
  if (descriptor === undefined || !('value' in descriptor)) return undefined
  return descriptor.value
}

const hasCycleOrAccessor = (value: unknown, ancestors: Set<object> = new Set()): boolean => {
  if (value === null || typeof value !== 'object') return false
  if (ancestors.has(value)) return true
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, String(i))
        if (desc === undefined || !('value' in desc)) return true
        if (hasCycleOrAccessor(desc.value, ancestors)) return true
      }
      return false
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return true
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (desc === undefined || !('value' in desc)) return true
      if (hasCycleOrAccessor(desc.value, ancestors)) return true
    }
    return false
  } catch {
    return true
  } finally {
    ancestors.delete(value)
  }
}

const containsSecretMarker = (value: unknown, seen: Set<object> = new Set()): boolean => {
  if (value === null || typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.some((item) => containsSecretMarker(item, seen))
    const rec = record(value)
    if (rec === undefined) return false
    if (getOwn(rec, 'secret') === true) return true
    return Object.keys(rec).some((key) => containsSecretMarker(getOwn(rec, key), seen))
  } finally {
    seen.delete(value)
  }
}

const cloneAndFreeze = <T>(value: T): T => {
  const clone = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (Array.isArray(node)) {
      const arr = node.map((item) => clone(item))
      return Object.freeze(arr)
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(node as Record<string, unknown>)) {
      out[key] = clone(getOwn(node, key))
    }
    return Object.freeze(out)
  }
  return clone(value) as T
}

const reject = <T>(code: EnvelopeRejectCode, message: string, retryable = false): GuardResult<T> => ({
  ok: false,
  code,
  message,
  retryable,
})

export function utf8ByteLength(value: unknown): number {
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value)
    if (serialized === undefined) return 0
    return new TextEncoder().encode(serialized).byteLength
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export function validateEnvelope(
  input: unknown,
  context: EnvelopeGuardContext,
): GuardResult<MessageEnvelope> {
  if (record(input) === undefined) return reject('invalid-envelope', 'envelope must be an object')
  if (hasCycleOrAccessor(input)) return reject('invalid-envelope', 'envelope contains cycle or accessor')
  if (getOwn(input, 'protocolVersion') !== ENVELOPE_PROTOCOL_VERSION) {
    return reject('invalid-envelope', 'unsupported protocolVersion')
  }

  const messageId = getOwn(input, 'messageId')
  const correlationId = getOwn(input, 'correlationId')
  const causationId = getOwn(input, 'causationId')
  const participantId = getOwn(input, 'participantId')
  const principalId = getOwn(input, 'principalId')
  const sessionId = getOwn(input, 'sessionId')
  const personaId = getOwn(input, 'personaId')
  const generation = getOwn(input, 'generation')
  const taskId = getOwn(input, 'taskId')
  const taskRevision = getOwn(input, 'taskRevision')
  const frameRevision = getOwn(input, 'frameRevision')
  const occurredAt = getOwn(input, 'occurredAt')
  const recordedAt = getOwn(input, 'recordedAt')
  const expiresAt = getOwn(input, 'expiresAt')
  const kind = getOwn(input, 'kind')
  const classification = getOwn(input, 'classification')
  const provenance = getOwn(input, 'provenance')
  const payload = getOwn(input, 'payload')

  if (
    !isId(messageId) ||
    !isId(correlationId) ||
    (causationId !== null && !isId(causationId)) ||
    !isId(participantId) ||
    !isId(principalId) ||
    (sessionId !== null && !isId(sessionId)) ||
    (personaId !== null && !isId(personaId)) ||
    !isNonNegInt(generation) ||
    (taskId !== null && !isId(taskId)) ||
    (taskRevision !== null && !isNonNegInt(taskRevision)) ||
    (taskId !== null && taskRevision === null) ||
    !isNonNegInt(frameRevision) ||
    !isNonNegInt(occurredAt) ||
    !isNonNegInt(recordedAt) ||
    !isNonNegInt(expiresAt) ||
    typeof kind !== 'string' ||
    !ENVELOPE_KINDS.has(kind) ||
    !isId(classification) ||
    payload === undefined
  ) {
    return reject('invalid-envelope', 'envelope metadata failed structural validation')
  }

  const provRec = record(provenance)
  if (provRec === undefined) return reject('invalid-envelope', 'provenance must be an object')
  const provKind = getOwn(provRec, 'kind')
  const originId = getOwn(provRec, 'originId')
  const evidenceIds = getOwn(provRec, 'evidenceIds')
  const summary = getOwn(provRec, 'summary')
  const confidence = getOwn(provRec, 'confidence')
  if (
    typeof provKind !== 'string' ||
    !PROVENANCE_KINDS.has(provKind) ||
    !isId(originId) ||
    !Array.isArray(evidenceIds) ||
    !evidenceIds.every((entry) => isId(entry)) ||
    typeof summary !== 'string' ||
    summary.length === 0 ||
    (confidence !== undefined && (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1))
  ) {
    return reject('invalid-envelope', 'provenance failed structural validation')
  }

  if (containsSecretMarker(payload)) {
    return reject('secret-prohibited', 'secret:true payload is forbidden in envelopes')
  }

  const maxBytes = context.maxEnvelopeBytes ?? ORCHESTRATION_DEFAULT_LIMITS.maxEnvelopeBytes
  if (utf8ByteLength(input) > maxBytes) {
    return reject('payload-too-large', 'envelope exceeds maxEnvelopeBytes')
  }

  if (principalId !== context.expectedPrincipalId) {
    return reject('unauthorized', 'envelope principalId does not match authorized domain')
  }

  if (!isNonNegInt(context.nowMs) || expiresAt <= context.nowMs) {
    return reject('expired', 'envelope has expired')
  }

  if (generation < context.minGeneration) {
    return reject('stale-generation', 'envelope generation is stale')
  }

  if (taskId !== null && taskRevision !== null && context.minTaskRevisions !== undefined) {
    const minRev = context.minTaskRevisions.get(taskId)
    if (minRev !== undefined && taskRevision < minRev) {
      return reject('stale-revision', 'envelope taskRevision is stale')
    }
  }

  if (context.seenMessageIds !== undefined && context.seenMessageIds.has(messageId)) {
    return reject('duplicate', 'envelope messageId already processed')
  }

  return { ok: true, value: cloneAndFreeze(input as MessageEnvelope) }
}

export function assertSupportedOp(
  capabilities: ParticipantCapabilities,
  op: CapabilityOp,
): GuardResult<CapabilityOp> {
  if (!capabilities.supportedOps.includes(op)) {
    return reject('unsupported', `participant ${capabilities.participantId} does not support ${op}`, false)
  }
  return { ok: true, value: op }
}

export function createReceipt(input: ControlReceipt): ControlReceipt {
  return cloneAndFreeze(input)
}

/**
 * Lightweight multimodal Artifact Handle protocol (R-2 / R-5 / R-6):
 * Components register ONLY lightweight metadata handles in GlobalWorkspace (never raw bytes / never forcing file reads).
 * Downstream components or the active router dereference raw/compressed/derived representations strictly on demand.
 */
export type ArtifactModality = 'image' | 'audio' | 'video' | 'file' | 'text'
export type ArtifactRepresentation = 'raw' | 'compressed' | 'derived'

export interface ArtifactHandleMetadata {
  readonly handleId: Id
  readonly sourceComponentId: Id
  readonly modality: ArtifactModality
  readonly mimeType: string
  readonly bytes: number
  readonly capturedAt: number
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly availableRepresentations: readonly ArtifactRepresentation[]
  readonly summary: string
  readonly trustDomain: string
  readonly expiresAt: number
  /** R-5: strictly forbidden in workspace handles; presence triggers mechanical rejection. */
  readonly secret?: boolean
}

export interface ArtifactDereferenceResult {
  readonly ok: boolean
  readonly handleId?: Id
  readonly representation?: ArtifactRepresentation
  readonly modality?: ArtifactModality
  readonly mimeType?: string
  readonly dataBase64?: string
  readonly text?: string
  readonly bytes?: number
  readonly capturedAt?: number
  readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
  readonly error?: string
}

export type ArtifactHandleResolver = (
  representation: ArtifactRepresentation,
) => Promise<ArtifactDereferenceResult> | ArtifactDereferenceResult

export function hasSecretMarkerOrCredentialKey(value: unknown): boolean {
  return containsSecretMarker(value)
}

/* Four-tier unified async temporal folded packet protocol (Playbook §1.2):
 * Shared across intra-component, component<->GW, component<->component, and pipeline<->pipeline boundaries. */
export type TemporalFoldedTier =
  | 'intra-component'
  | 'component-gw'
  | 'component-component'
  | 'pipeline-pipeline'

export interface TemporalMeta {
  readonly observedAt: number
  readonly deltaMs: number
  readonly durationMs: number
  readonly expiresAt: number
  readonly deltaBaseline?: DeltaBaseline
  readonly monotonicMs?: number
}

export interface FoldedWorkPayload {
  readonly stage: string
  readonly summary: string
  readonly provenance: ProvenanceKind
  readonly evidenceIds: readonly Id[]
}

export interface ExpandRef {
  readonly handleId: Id
  readonly inspectCursor?: string | number
  readonly availableRepresentations?: readonly ArtifactRepresentation[]
  readonly trustDomain: string
  readonly byteLength?: number
}

export interface TemporalPacketSalience {
  readonly mode: 'prompted-target' | 'unprompted-anomaly'
  readonly score: number
}

export interface TemporalFoldedPacket {
  readonly protocolVersion: typeof ENVELOPE_PROTOCOL_VERSION
  readonly messageId: Id
  readonly correlationId: Id
  readonly causationId: Id | null
  readonly lineageId?: Id
  readonly tier: TemporalFoldedTier
  readonly nodeId: Id
  readonly instanceId?: Id
  readonly generation: number
  readonly dataPurpose?: DataPurpose
  readonly temporal: TemporalMeta
  readonly folded: FoldedWorkPayload
  readonly expandRef?: ExpandRef
  readonly salience?: TemporalPacketSalience
}

export interface CreateTemporalFoldedPacketInput {
  readonly messageId: Id
  readonly correlationId: Id
  readonly causationId?: Id | null
  readonly lineageId?: Id
  readonly tier: TemporalFoldedTier
  readonly nodeId: Id
  readonly instanceId?: Id
  readonly generation?: number
  readonly dataPurpose?: DataPurpose
  readonly observedAt?: number
  readonly previousObservedAt?: number
  readonly deltaMs?: number
  readonly deltaBaseline?: DeltaBaseline
  readonly monotonicMs?: number
  readonly durationMs?: number
  readonly expiresAt?: number
  readonly ttlMs?: number
  readonly stage: string
  readonly summary: string
  readonly provenance: ProvenanceKind
  readonly evidenceIds?: readonly Id[]
  readonly expandRef?: ExpandRef
  readonly salience?: TemporalPacketSalience
}

const TEMPORAL_TIERS: ReadonlySet<string> = new Set([
  'intra-component',
  'component-gw',
  'component-component',
  'pipeline-pipeline',
])
const PACKET_SECRET_TOKEN_RE =
  /(?:\bsk-[A-Za-z0-9_-]{12,}\b|\bghp_[A-Za-z0-9]{16,}\b|\bBearer\s+[A-Za-z0-9._-]{16,}|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+)/i
const MAX_FOLDED_SUMMARY_CHARS = 220

export function createTemporalFoldedPacket(input: CreateTemporalFoldedPacketInput): TemporalFoldedPacket {
  const rawObserved =
    typeof input.observedAt === 'number' && Number.isFinite(input.observedAt)
      ? Math.max(0, Math.round(input.observedAt))
      : Date.now()
  const prevObs =
    typeof input.previousObservedAt === 'number' && Number.isFinite(input.previousObservedAt) && input.previousObservedAt > 0
      ? Math.round(input.previousObservedAt)
      : 0
  const observedAt = prevObs > 0 ? Math.max(prevObs, rawObserved) : rawObserved
  const deltaMs =
    typeof input.deltaMs === 'number' && Number.isFinite(input.deltaMs) && input.deltaMs >= 0
      ? Math.round(input.deltaMs)
      : prevObs > 0
        ? Math.max(0, observedAt - prevObs)
        : 0
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : 0
  const ttlMs =
    typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? Math.round(input.ttlMs)
      : 1_200_000
  const expiresAt =
    typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt)
      ? Math.round(input.expiresAt)
      : observedAt + ttlMs

  const cleanSummary = String(input.summary || '').trim().slice(0, MAX_FOLDED_SUMMARY_CHARS)
  const cleanStage = String(input.stage || 'active').trim().slice(0, 64) || 'active'
  const cleanEvidence = Array.isArray(input.evidenceIds)
    ? input.evidenceIds.map((e) => String(e || '').trim()).filter(Boolean).slice(0, 12)
    : []

  const packet: TemporalFoldedPacket = {
    protocolVersion: ENVELOPE_PROTOCOL_VERSION,
    messageId: String(input.messageId || `tfp-${observedAt}`).trim(),
    correlationId: String(input.correlationId || `corr-${observedAt}`).trim(),
    causationId: input.causationId ? String(input.causationId).trim() : null,
    ...(input.lineageId ? { lineageId: String(input.lineageId).trim() } : {}),
    tier: TEMPORAL_TIERS.has(input.tier) ? input.tier : 'component-gw',
    nodeId: String(input.nodeId || 'unknown-node').trim(),
    ...(input.instanceId ? { instanceId: String(input.instanceId).trim() } : {}),
    generation:
      typeof input.generation === 'number' && Number.isSafeInteger(input.generation) && input.generation >= 0
        ? input.generation
        : 0,
    ...(input.dataPurpose && DATA_PURPOSES.has(input.dataPurpose)
      ? { dataPurpose: input.dataPurpose }
      : isInternalRecordText(cleanSummary)
        ? { dataPurpose: 'internal-record' as const }
        : {}),
    temporal: {
      observedAt,
      deltaMs,
      durationMs,
      expiresAt,
      ...(input.deltaBaseline ? { deltaBaseline: input.deltaBaseline } : {}),
      ...(typeof input.monotonicMs === 'number' && Number.isFinite(input.monotonicMs) ? { monotonicMs: Math.round(input.monotonicMs) } : {}),
    },
    folded: {
      stage: cleanStage,
      summary: cleanSummary || cleanStage,
      provenance: PROVENANCE_KINDS.has(input.provenance) ? input.provenance : 'fact',
      evidenceIds: cleanEvidence,
    },
    ...(input.expandRef
      ? {
          expandRef: {
            handleId: String(input.expandRef.handleId || '').trim(),
            ...(input.expandRef.inspectCursor !== undefined ? { inspectCursor: input.expandRef.inspectCursor } : {}),
            ...(Array.isArray(input.expandRef.availableRepresentations)
              ? { availableRepresentations: [...input.expandRef.availableRepresentations] }
              : {}),
            trustDomain: String(input.expandRef.trustDomain || 'local-private').trim(),
            ...(typeof input.expandRef.byteLength === 'number' && Number.isFinite(input.expandRef.byteLength)
              ? { byteLength: Math.max(0, Math.floor(input.expandRef.byteLength)) }
              : {}),
          },
        }
      : {}),
    ...(input.salience
      ? {
          salience: {
            mode: input.salience.mode === 'prompted-target' ? 'prompted-target' : 'unprompted-anomaly',
            score: Number.isFinite(input.salience.score) ? Math.max(0, Math.min(1, input.salience.score)) : 0,
          },
        }
      : {}),
  }
  return cloneAndFreeze(packet)
}

export function validateTemporalFoldedPacket(
  input: unknown,
  nowMs: number = Date.now(),
): GuardResult<TemporalFoldedPacket> {
  if (record(input) === undefined) return reject('invalid-envelope', 'temporal packet must be an object')
  if (hasCycleOrAccessor(input)) return reject('invalid-envelope', 'temporal packet contains cycle or accessor')
  if (containsSecretMarker(input)) {
    return reject('secret-prohibited', 'R-5: secret:true payload is forbidden in TemporalFoldedPacket')
  }
  if (getOwn(input, 'protocolVersion') !== ENVELOPE_PROTOCOL_VERSION) {
    return reject('invalid-envelope', 'unsupported protocolVersion in TemporalFoldedPacket')
  }
  const messageId = getOwn(input, 'messageId')
  const correlationId = getOwn(input, 'correlationId')
  const nodeId = getOwn(input, 'nodeId')
  const tier = getOwn(input, 'tier')
  const generation = getOwn(input, 'generation')
  const temporal = record(getOwn(input, 'temporal'))
  const folded = record(getOwn(input, 'folded'))

  if (
    typeof messageId !== 'string' ||
    messageId.trim().length === 0 ||
    typeof correlationId !== 'string' ||
    correlationId.trim().length === 0 ||
    typeof nodeId !== 'string' ||
    nodeId.trim().length === 0 ||
    typeof tier !== 'string' ||
    !TEMPORAL_TIERS.has(tier) ||
    !isNonNegInt(generation) ||
    temporal === undefined ||
    folded === undefined
  ) {
    return reject('invalid-envelope', 'TemporalFoldedPacket failed structural validation')
  }

  const observedAt = getOwn(temporal, 'observedAt')
  const deltaMs = getOwn(temporal, 'deltaMs')
  const durationMs = getOwn(temporal, 'durationMs')
  const expiresAt = getOwn(temporal, 'expiresAt')
  if (!isNonNegInt(observedAt) || !isNonNegInt(deltaMs) || !isNonNegInt(durationMs) || !isNonNegInt(expiresAt)) {
    return reject('invalid-envelope', 'TemporalFoldedPacket temporal fields must be non-negative integers')
  }
  if (expiresAt <= nowMs) {
    return reject('expired', 'TemporalFoldedPacket has expired')
  }

  const stage = getOwn(folded, 'stage')
  const summary = getOwn(folded, 'summary')
  const provenance = getOwn(folded, 'provenance')
  const evidenceIds = getOwn(folded, 'evidenceIds')
  if (
    typeof stage !== 'string' ||
    stage.trim().length === 0 ||
    typeof summary !== 'string' ||
    summary.trim().length === 0 ||
    summary.length > MAX_FOLDED_SUMMARY_CHARS ||
    typeof provenance !== 'string' ||
    !PROVENANCE_KINDS.has(provenance) ||
    !Array.isArray(evidenceIds)
  ) {
    return reject('invalid-envelope', 'TemporalFoldedPacket folded payload failed validation')
  }
  if (PACKET_SECRET_TOKEN_RE.test(summary)) {
    return reject('secret-prohibited', 'R-5: credential token pattern rejected in TemporalFoldedPacket summary')
  }

  const expandRef = getOwn(input, 'expandRef')
  if (expandRef !== undefined) {
    const refRec = record(expandRef)
    if (
      refRec === undefined ||
      typeof getOwn(refRec, 'handleId') !== 'string' ||
      String(getOwn(refRec, 'handleId')).trim().length === 0 ||
      typeof getOwn(refRec, 'trustDomain') !== 'string' ||
      String(getOwn(refRec, 'trustDomain')).trim().length === 0
    ) {
      return reject('invalid-envelope', 'TemporalFoldedPacket expandRef failed validation')
    }
  }

  if (utf8ByteLength(input) > ORCHESTRATION_DEFAULT_LIMITS.maxEnvelopeBytes) {
    return reject('payload-too-large', 'TemporalFoldedPacket exceeds maxEnvelopeBytes')
  }

  return { ok: true, value: cloneAndFreeze(input as TemporalFoldedPacket) }
}

const isLocalTrustedDomainName = (td: string): boolean => {
  const norm = td.trim().toLowerCase()
  return norm === 'local-private' || norm === 'local-foreground' || norm === 'local-trusted'
}

/** Mechanical trust-domain projection for cross-pipeline / external handoffs:
 *  retains lineageId/temporal/folded summary while stripping private expandRef handles when crossing into untrusted/external domains. */
export function projectTemporalPacketForTrustDomain(
  packet: TemporalFoldedPacket,
  targetTrustDomain: string,
): TemporalFoldedPacket {
  const targetTd = String(targetTrustDomain || 'external-untrusted').trim().toLowerCase()
  const ref = packet.expandRef
  const refTd = String(ref?.trustDomain || 'local-private').trim().toLowerCase()
  const allowExpandRef =
    ref !== undefined &&
    (targetTd === refTd || (isLocalTrustedDomainName(targetTd) && isLocalTrustedDomainName(refTd)))
  const cleanSummary = packet.folded.summary.replace(PACKET_SECRET_TOKEN_RE, '[REDACTED]').slice(0, MAX_FOLDED_SUMMARY_CHARS)
  const projected: TemporalFoldedPacket = {
    protocolVersion: packet.protocolVersion,
    messageId: packet.messageId,
    correlationId: packet.correlationId,
    causationId: packet.causationId,
    ...(packet.lineageId !== undefined ? { lineageId: packet.lineageId } : {}),
    tier: packet.tier,
    nodeId: packet.nodeId,
    ...(packet.instanceId !== undefined ? { instanceId: packet.instanceId } : {}),
    generation: packet.generation,
    ...(packet.dataPurpose !== undefined ? { dataPurpose: packet.dataPurpose } : {}),
    temporal: packet.temporal,
    folded: {
      ...packet.folded,
      summary: cleanSummary,
    },
    ...(allowExpandRef && ref ? { expandRef: ref } : {}),
    ...(packet.salience !== undefined ? { salience: packet.salience } : {}),
  }
  return cloneAndFreeze(projected)
}
