/* Phase C1 (Rv-4 + C->D Anchors): Generic External Observation, 5-Layer Mechanical Authorization,
 * 8-State ExternalDispatch Reconciliation & Grounded Trace Fact Anchors.
 *
 * Strictly reuses MessageEnvelope<ExternalObservation> (NO parallel mega-envelope), enforces:
 *   1. Three-identity separation: sourceEventId != messageId != idempotencyKey
 *   2. Source cursor checkpoint advances strictly AFTER reliable GW admission
 *   3. Out-of-order protection via resource.revision / seq / occurredAt
 *   4. Four separated deadlines: attentionExpiresAt / artifactExpiresAt / grantExpiresAt / retentionExpiresAt
 *   5. 5-layer mechanical authorization (receive / influence-situation / propose-action / execute-resource / disclose-result)
 *      with host-derived principal tier (NEVER trusting inbound payload authLevel) & anti-harassment noise rejection
 *   6. 8-state ExternalDispatch (pending|deferred|in-flight|confirmed|unknown|failed|rejected|cancelled) with
 *      human-expression vs external-action separation and ZERO blind restart replay of 'unknown'
 *   7. Persisted Stage D GroundedTraceAnchor records for future credit assignment (zero vector DB / memory search)
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Id, JsonValue } from './ir.ts'
import type { ArtifactHandleMetadata, MessageEnvelope } from './envelope.ts'
import {
  ENVELOPE_PROTOCOL_VERSION,
  createTemporalFoldedPacket,
  guardDataPurposeBoundary,
  hasSecretMarkerOrCredentialKey,
  utf8ByteLength,
} from './envelope.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { LanguageAuthority } from './language-authority.ts'
import type { ThreadEventIngestResult, ThreadSubscriptionEngine } from './thread-subscriptions.ts'

export type ExternalObservationEventKind = 'message' | 'state-change' | 'callback' | 'signal' | 'media'

const VALID_OBSERVATION_KINDS = new Set<string>(['message', 'state-change', 'callback', 'signal', 'media'])

export interface ExternalResourceRef {
  readonly kind: string
  readonly id: string
  readonly revision?: number | string
}

export interface ExternalReplyTarget {
  readonly channelId: Id
  readonly targetRef: string
  readonly replyToEventId?: Id
}

export interface ExternalObservation {
  readonly sourceId: Id
  readonly sourceEventId: Id
  readonly eventKind: ExternalObservationEventKind
  readonly actorRef?: string
  readonly resource?: ExternalResourceRef
  readonly replyTarget?: ExternalReplyTarget
  readonly summary?: string
  readonly payload?: JsonValue
  readonly artifacts?: readonly ArtifactHandleMetadata[]
  readonly seq?: number
  readonly attentionExpiresAt: number
  readonly artifactExpiresAt: number
  readonly grantExpiresAt: number
  readonly retentionExpiresAt: number
}

export type PrincipalAuthTier =
  | 'confirmed-owner'
  | 'delegated-collaborator'
  | 'public-participant'
  | 'unverified-external'

export interface DelegatedGrant {
  readonly grantId: Id
  readonly allowedCapabilities: readonly string[]
  readonly allowedResourcePrefixes?: readonly string[]
  readonly expiresAt: number
}

/** Host-derived authentication evidence; NEVER populated from untrusted inbound message body fields. */
export interface HostAuthEvidence {
  readonly sourceId: Id
  readonly channelId?: Id
  readonly verifiedByHost: boolean
  readonly ownerConfirmed?: boolean
  readonly verifiedPrincipalId?: Id
  readonly principalTierHint?: Exclude<PrincipalAuthTier, 'confirmed-owner'>
  readonly delegation?: DelegatedGrant
  readonly publicCapabilities?: readonly string[]
  readonly prohibitedCapabilities?: readonly string[]
  readonly trustDomain?: string
}

export interface AuthLayerDecision {
  readonly allowed: boolean
  readonly reason: string
}

export interface FiveLayerAuthEvaluationInput {
  readonly observation: ExternalObservation
  readonly hostAuth?: HostAuthEvidence
  readonly requestedCapability?: string
  readonly riskLevel?: 'low-readonly' | 'standard' | 'sensitive' | 'high-irreversible'
  readonly permissionPreset?: 'default' | 'danger-full-access'
  readonly disclosureClassification?: string
  readonly nowMs?: number
}

export interface FiveLayerAuthEvaluationResult {
  readonly ok: boolean
  readonly principalTier: PrincipalAuthTier
  readonly decision: 'allow' | 'waiting-approval' | 'reject'
  readonly waitingApproval: boolean
  readonly activeExecutionSlots: number
  readonly reason: string
  readonly layers: {
    readonly receive: AuthLayerDecision
    readonly influenceSituation: AuthLayerDecision
    readonly proposeAction: AuthLayerDecision
    readonly executeResource: AuthLayerDecision
    readonly discloseResult: AuthLayerDecision
  }
}

export type ExternalDispatchKind = 'human-expression' | 'external-action'

export type ExternalDispatchStatus =
  | 'pending'
  | 'deferred'
  | 'in-flight'
  | 'confirmed'
  | 'unknown'
  | 'failed'
  | 'rejected'
  | 'cancelled'

export interface ExternalDispatchReceipt {
  readonly externalMessageId?: string
  readonly confirmedAt: number
  readonly rawSummary?: string
}

export interface ExternalDispatchRecord {
  readonly dispatchId: Id
  readonly idempotencyKey: Id
  readonly dispatchKind: ExternalDispatchKind
  readonly channelId: Id
  readonly targetRef: string
  readonly correlationId: Id
  readonly causationId: Id | null
  readonly speechIntentId?: Id
  readonly commitmentId?: Id
  readonly trustDomain: string
  readonly status: ExternalDispatchStatus
  /** True ONLY when status === 'confirmed' with real channel/remote receipt evidence! */
  readonly deliveredToUser: boolean
  readonly attempts: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly externalReceipt?: ExternalDispatchReceipt
  readonly error?: string
}

export interface ExternalDispatchRequest {
  readonly dispatchKind: ExternalDispatchKind
  readonly channelId: Id
  readonly targetRef: string
  readonly idempotencyKey: Id
  readonly correlationId: Id
  readonly causationId?: Id | null
  readonly speechIntentId?: Id
  readonly commitmentId?: Id
  readonly grantExpiresAt?: number
  readonly trustDomain?: string
  readonly text?: string
  readonly actionPayload?: JsonValue
  readonly nowMs?: number
}

export type ExternalDispatchTransportResult = {
  readonly status: 'confirmed' | 'deferred' | 'unknown' | 'failed' | 'rejected' | 'cancelled'
  readonly externalMessageId?: string
  readonly rawSummary?: string
  readonly error?: string
}

export type ExternalDispatchTransport = (
  req: ExternalDispatchRequest,
) => Promise<ExternalDispatchTransportResult> | ExternalDispatchTransportResult

export type UnknownDispatchReconcileProbe = (
  record: ExternalDispatchRecord,
) => Promise<{
  readonly outcome: 'confirmed' | 'failed' | 'still-unknown'
  readonly externalMessageId?: string
  readonly rawSummary?: string
  readonly error?: string
}>

export interface GroundedTraceActualCost {
  readonly tokens?: number
  readonly wallMs?: number
  readonly apiCalls?: number
}

export interface GroundedTraceAnchor {
  readonly anchorId: Id
  readonly correlationId: Id
  readonly causationId: Id | null
  readonly observationId?: Id
  readonly commitmentId?: Id
  readonly dispatchId?: Id
  readonly stageStartedAt: number
  readonly stageCompletedAt: number
  readonly action: string
  readonly observation: string
  readonly localEffect: string
  readonly actualCost: GroundedTraceActualCost
  readonly correctionOfStageId?: Id
  readonly finalOutcome?: 'succeeded' | 'failed' | 'cancelled' | 'unknown' | 'in-progress'
  readonly retracted: boolean
  readonly retractedAt?: number
  readonly retractionReason?: string
}

export interface GroundedTraceAnchorInput {
  readonly anchorId?: Id
  readonly correlationId: Id
  readonly causationId?: Id | null
  readonly observationId?: Id
  readonly commitmentId?: Id
  readonly dispatchId?: Id
  readonly stageStartedAt: number
  readonly stageCompletedAt?: number
  readonly action: string
  readonly observation: string
  readonly localEffect: string
  readonly actualCost?: GroundedTraceActualCost
  readonly correctionOfStageId?: Id
  readonly finalOutcome?: GroundedTraceAnchor['finalOutcome']
}

export interface AdmitExternalObservationOptions {
  readonly sourceCursor?: string
  readonly hostAuth?: HostAuthEvidence
  readonly nowMs?: number
}

export interface AdmitExternalObservationResult {
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly duplicate?: boolean
  readonly staleOrder?: boolean
  readonly principalTier?: PrincipalAuthTier
  readonly observation?: ExternalObservation
  readonly sourceCursor?: string | null
  readonly bucketKey?: string
  readonly threadIngest?: ThreadEventIngestResult | null
}

export interface LegacyChannelInBody {
  readonly channelId?: string
  readonly sourceId?: string
  readonly sourceEventId?: string
  readonly text?: string
  readonly summary?: string
  readonly sender?: string
  readonly actorRef?: string
  readonly targetRef?: string
  readonly threadId?: string
  readonly replyToEventId?: string
  readonly eventKind?: ExternalObservationEventKind
  readonly seq?: number
  readonly resource?: ExternalResourceRef
  readonly payload?: JsonValue
  readonly correlationId?: string
  readonly nowMs?: number
}

/** Thin outermost edge normalizer converting legacy simplified /api/channels/in payloads
 *  into a canonical MessageEnvelope<ExternalObservation>. */
export function normalizeLegacyChannelInToEnvelope(
  body: LegacyChannelInBody,
  opts: { readonly principalId?: Id; readonly personaId?: Id | null; readonly generation?: number } = {},
): MessageEnvelope<ExternalObservation> {
  const now = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? body.nowMs : Date.now()
  const channelId = String(body.channelId || 'external').trim() || 'external'
  const sourceId = String(body.sourceId || `channel:${channelId}`).trim()
  const sourceEventId =
    String(body.sourceEventId || `legacy-${channelId}-${now}-${Math.random().toString(36).slice(2, 7)}`).trim()
  const text = String(body.text || body.summary || '').trim()
  const kindRaw = typeof body.eventKind === 'string' && VALID_OBSERVATION_KINDS.has(body.eventKind)
    ? (body.eventKind as ExternalObservationEventKind)
    : 'message'
  const actorRef =
    typeof body.actorRef === 'string' && body.actorRef.trim()
      ? body.actorRef.trim()
      : typeof body.sender === 'string' && body.sender.trim()
        ? body.sender.trim()
        : undefined
  const targetRef =
    typeof body.targetRef === 'string' && body.targetRef.trim()
      ? body.targetRef.trim()
      : typeof body.threadId === 'string' && body.threadId.trim()
        ? body.threadId.trim()
        : channelId
  const replyTarget: ExternalReplyTarget | undefined =
    kindRaw === 'message' || body.targetRef || body.threadId || body.replyToEventId
      ? Object.freeze({
          channelId,
          targetRef,
          ...(body.replyToEventId ? { replyToEventId: String(body.replyToEventId).trim() } : {}),
        })
      : undefined
  const obs: ExternalObservation = Object.freeze({
    sourceId,
    sourceEventId,
    eventKind: kindRaw,
    ...(actorRef ? { actorRef } : {}),
    ...(body.resource ? { resource: Object.freeze({ ...body.resource }) } : {}),
    ...(replyTarget ? { replyTarget } : {}),
    ...(text ? { summary: text.slice(0, 400) } : {}),
    ...(body.payload !== undefined ? { payload: body.payload } : text ? { payload: { text } } : {}),
    ...(typeof body.seq === 'number' && Number.isFinite(body.seq) ? { seq: body.seq } : {}),
    attentionExpiresAt: now + 300_000,
    artifactExpiresAt: now + 3_600_000,
    grantExpiresAt: now + 600_000,
    retentionExpiresAt: now + 7 * 86_400_000,
  })
  return Object.freeze({
    protocolVersion: ENVELOPE_PROTOCOL_VERSION,
    messageId: `env-${sourceId}-${sourceEventId}`,
    correlationId: String(body.correlationId || `corr-${sourceEventId}`).trim(),
    causationId: null,
    participantId: `source:${sourceId}`,
    principalId: opts.principalId ?? 'local-user',
    sessionId: null,
    personaId: opts.personaId ?? 'amadeus',
    generation: opts.generation ?? 0,
    taskId: null,
    taskRevision: null,
    frameRevision: 0,
    occurredAt: now,
    recordedAt: now,
    expiresAt: obs.attentionExpiresAt,
    kind: 'candidate' as const,
    classification: 'external-observation',
    provenance: Object.freeze({
      kind: 'fact' as const,
      originId: sourceId,
      evidenceIds: Object.freeze([sourceEventId]),
      summary: (text || `${kindRaw}:${sourceEventId}`).slice(0, 220),
    }),
    dataPurpose: 'external-action' as const,
    payload: obs,
  })
}

export function derivePrincipalTierFromHostEvidence(hostAuth?: HostAuthEvidence, nowMs: number = Date.now()): PrincipalAuthTier {
  if (!hostAuth || hostAuth.verifiedByHost !== true) {
    return 'unverified-external'
  }
  if (hostAuth.ownerConfirmed === true && typeof hostAuth.verifiedPrincipalId === 'string' && hostAuth.verifiedPrincipalId.trim().length > 0) {
    return 'confirmed-owner'
  }
  if (
    hostAuth.delegation &&
    hostAuth.delegation.expiresAt > nowMs &&
    Array.isArray(hostAuth.delegation.allowedCapabilities) &&
    hostAuth.delegation.allowedCapabilities.length > 0
  ) {
    return 'delegated-collaborator'
  }
  if (hostAuth.principalTierHint === 'public-participant' || (Array.isArray(hostAuth.publicCapabilities) && hostAuth.publicCapabilities.length > 0)) {
    return 'public-participant'
  }
  return 'unverified-external'
}

export function evaluateFiveLayerAuth(input: FiveLayerAuthEvaluationInput): FiveLayerAuthEvaluationResult {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
  const obs = input.observation
  const hostAuth = input.hostAuth
  const principalTier = derivePrincipalTierFromHostEvidence(hostAuth, nowMs)
  const cap = typeof input.requestedCapability === 'string' ? input.requestedCapability.trim() : ''
  const risk = input.riskLevel ?? 'low-readonly'
  const preset = input.permissionPreset ?? 'default'

  /* Layer 1: receive */
  if (!obs || !VALID_OBSERVATION_KINDS.has(obs.eventKind)) {
    const r = { allowed: false, reason: `invalid-event-kind:${String(obs?.eventKind || 'missing')}` }
    return Object.freeze({
      ok: false,
      principalTier,
      decision: 'reject',
      waitingApproval: false,
      activeExecutionSlots: 0,
      reason: r.reason,
      layers: {
        receive: r,
        influenceSituation: { allowed: false, reason: 'blocked-at-receive' },
        proposeAction: { allowed: false, reason: 'blocked-at-receive' },
        executeResource: { allowed: false, reason: 'blocked-at-receive' },
        discloseResult: { allowed: false, reason: 'blocked-at-receive' },
      },
    })
  }
  const receive: AuthLayerDecision = { allowed: true, reason: 'valid-external-observation' }

  /* Layer 2: influence-situation */
  const influenceSituation: AuthLayerDecision =
    obs.attentionExpiresAt > nowMs
      ? { allowed: true, reason: `admitted-as-${principalTier}` }
      : { allowed: false, reason: 'attention-window-expired' }

  /* Layer 3: propose-action */
  let proposeAction: AuthLayerDecision = { allowed: true, reason: 'observation-only' }
  const explicitlyProhibited =
    cap && Array.isArray(hostAuth?.prohibitedCapabilities) && hostAuth!.prohibitedCapabilities!.includes(cap)

  if (cap) {
    if (explicitlyProhibited) {
      proposeAction = { allowed: false, reason: `capability-prohibited:${cap}` }
    } else if (principalTier === 'confirmed-owner') {
      proposeAction = { allowed: true, reason: 'confirmed-owner-in-scope' }
    } else if (principalTier === 'delegated-collaborator') {
      const del = hostAuth?.delegation
      if (del && del.expiresAt > nowMs && del.allowedCapabilities.includes(cap)) {
        proposeAction = { allowed: true, reason: `delegated-grant:${del.grantId}` }
      } else {
        proposeAction = { allowed: false, reason: `outside-delegated-capabilities:${cap}` }
      }
    } else if (principalTier === 'public-participant') {
      /* Rv-4: Public participants ONLY get explicitly declared publicCapabilities — NEVER default read-only! */
      const allowlist = Array.isArray(hostAuth?.publicCapabilities) ? hostAuth!.publicCapabilities! : []
      if (allowlist.includes(cap)) {
        proposeAction = { allowed: true, reason: `explicit-public-capability:${cap}` }
      } else {
        proposeAction = { allowed: false, reason: `undeclared-public-capability:${cap}` }
      }
    } else {
      proposeAction = { allowed: false, reason: 'unverified-external-no-action-authority' }
    }
  }

  /* Layer 4: execute-resource */
  let executeResource: AuthLayerDecision = { allowed: proposeAction.allowed, reason: proposeAction.reason }
  let needsOwnerApproval = false
  if (cap && proposeAction.allowed) {
    if (obs.grantExpiresAt <= nowMs) {
      executeResource = { allowed: false, reason: 'grant-expired' }
    } else if (risk === 'high-irreversible' && preset !== 'danger-full-access') {
      /* Only confirmed-owner or explicitly delegated in-scope requests may enter waiting-approval! */
      if (principalTier === 'confirmed-owner' || principalTier === 'delegated-collaborator') {
        needsOwnerApproval = true
        executeResource = { allowed: false, reason: 'owner-approval-required' }
      } else {
        executeResource = { allowed: false, reason: 'high-risk-prohibited-for-tier' }
      }
    } else if (risk === 'sensitive' && preset !== 'danger-full-access' && principalTier !== 'confirmed-owner') {
      if (principalTier === 'delegated-collaborator') {
        needsOwnerApproval = true
        executeResource = { allowed: false, reason: 'owner-approval-required-for-sensitive-delegation' }
      } else {
        executeResource = { allowed: false, reason: 'sensitive-prohibited-for-public' }
      }
    } else {
      executeResource = { allowed: true, reason: 'authorized-for-execution' }
    }
  } else if (cap && !proposeAction.allowed) {
    /* Anti-harassment: out-of-scope / prohibited / unverified requests NEVER spam waiting-approval! */
    executeResource = { allowed: false, reason: proposeAction.reason }
  }

  /* Layer 5: disclose-result */
  let discloseResult: AuthLayerDecision = { allowed: true, reason: 'disclosure-within-trust-boundary' }
  const discClass = String(input.disclosureClassification || '').trim().toLowerCase()
  if (
    (discClass === 'local-private' || discClass.includes('private') || discClass.includes('secret')) &&
    principalTier !== 'confirmed-owner'
  ) {
    discloseResult = {
      allowed: false,
      reason: `private-disclosure-denied-for-${principalTier}`,
    }
  }

  const allAllowed =
    receive.allowed &&
    influenceSituation.allowed &&
    proposeAction.allowed &&
    executeResource.allowed &&
    discloseResult.allowed

  const decision: FiveLayerAuthEvaluationResult['decision'] = allAllowed
    ? 'allow'
    : needsOwnerApproval && discloseResult.allowed
      ? 'waiting-approval'
      : 'reject'

  const reason = allAllowed
    ? 'all-5-layers-allowed'
    : decision === 'waiting-approval'
      ? executeResource.reason
      : !discloseResult.allowed
        ? discloseResult.reason
        : !proposeAction.allowed
          ? proposeAction.reason
          : !executeResource.allowed
            ? executeResource.reason
            : influenceSituation.reason

  return Object.freeze({
    ok: decision === 'allow',
    principalTier,
    decision,
    waitingApproval: decision === 'waiting-approval',
    activeExecutionSlots: 0,
    reason,
    layers: Object.freeze({
      receive,
      influenceSituation,
      proposeAction,
      executeResource,
      discloseResult,
    }),
  })
}

export interface ExternalEventRuntimeOptions {
  readonly workspace: GlobalWorkspace
  readonly languageAuthority?: LanguageAuthority
  readonly threadSubscriptions?: ThreadSubscriptionEngine
  readonly dispatchThreadEvent?: (
    input: Parameters<ThreadSubscriptionEngine['ingestEvent']>[0],
  ) => ThreadEventIngestResult
  readonly filePath?: string | null
  readonly now?: () => number
}

export interface ExternalEventRuntime {
  admitExternalObservation(
    envelope: MessageEnvelope<ExternalObservation>,
    opts?: AdmitExternalObservationOptions,
  ): AdmitExternalObservationResult
  getSourceCursor(sourceId: Id): string | null
  getResourceRevision(kind: string, id: string): number | string | null
  evaluateAuthorization(input: FiveLayerAuthEvaluationInput): FiveLayerAuthEvaluationResult
  executeExternalDispatch(
    req: ExternalDispatchRequest,
    transport: ExternalDispatchTransport,
  ): Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord; readonly reason?: string }>
  getDispatch(dispatchId: Id): ExternalDispatchRecord | null
  isConfirmedInformed(dispatchId: Id): boolean
  listDispatches(filter?: { readonly status?: ExternalDispatchStatus; readonly channelId?: Id }): readonly ExternalDispatchRecord[]
  reconcileDispatchesOnBoot(): {
    readonly pendingUnknownIds: readonly Id[]
    readonly blindlyReplayedCount: 0
  }
  reconcileUnknownDispatch(
    dispatchId: Id,
    probe: UnknownDispatchReconcileProbe,
    nowMs?: number,
  ): Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord | null; readonly reason?: string }>
  recordGroundedTraceAnchor(input: GroundedTraceAnchorInput): GroundedTraceAnchor
  retractGroundedTraceAnchor(anchorId: Id, reason: string, nowMs?: number): GroundedTraceAnchor | null
  listGroundedTraceAnchors(filter?: { readonly correlationId?: Id; readonly includeRetracted?: boolean }): readonly GroundedTraceAnchor[]
  dispose(): void
}

function compareRevisions(a: number | string, b: number | string): number {
  const na = typeof a === 'number' ? a : Number(a)
  const nb = typeof b === 'number' ? b : Number(b)
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
  return String(a).localeCompare(String(b))
}

export function createExternalEventRuntime(options: ExternalEventRuntimeOptions): ExternalEventRuntime {
  const workspace = options.workspace
  const languageAuthority = options.languageAuthority ?? null
  const filePath = typeof options.filePath === 'string' && options.filePath.trim() ? options.filePath.trim() : null
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const seenSourceEvents = new Map<string, number>()
  const sourceCursors = new Map<Id, string>()
  const highestSeqBySource = new Map<Id, number>()
  const highestResourceRevision = new Map<string, number | string>()
  const dispatchesById = new Map<Id, ExternalDispatchRecord>()
  const dispatchIdByIdempotencyKey = new Map<Id, Id>()
  const traceAnchors = new Map<Id, GroundedTraceAnchor>()
  let seq = 0
  let writeSeq = 0

  const persist = (): void => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const payload = JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: now(),
          sourceCursors: Object.fromEntries(sourceCursors.entries()),
          dispatches: [...dispatchesById.values()],
          traceAnchors: [...traceAnchors.values()],
        },
        null,
        2,
      )
      writeSeq += 1
      const tmpPath = `${filePath}.tmp-${process.pid}-${writeSeq}`
      const bakPath = `${filePath}.bak`
      writeFileSync(tmpPath, payload, 'utf8')
      if (existsSync(filePath)) {
        try {
          copyFileSync(filePath, bakPath)
        } catch {
          /* best-effort backup */
        }
      }
      try {
        renameSync(tmpPath, filePath)
      } catch {
        if (existsSync(bakPath)) {
          try {
            unlinkSync(bakPath)
          } catch {
            /* ignore */
          }
        }
        if (existsSync(filePath)) renameSync(filePath, bakPath)
        renameSync(tmpPath, filePath)
      }
    } catch {
      /* non-fatal persistence */
    }
  }

  const hydrate = (): void => {
    if (!filePath || !existsSync(filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
        sourceCursors?: Record<string, string>
        dispatches?: ExternalDispatchRecord[]
        traceAnchors?: GroundedTraceAnchor[]
      }
      if (parsed?.sourceCursors && typeof parsed.sourceCursors === 'object') {
        for (const [k, v] of Object.entries(parsed.sourceCursors)) {
          if (k && typeof v === 'string') sourceCursors.set(k, v)
        }
      }
      if (Array.isArray(parsed?.dispatches)) {
        for (const rec of parsed.dispatches) {
          if (!rec || !rec.dispatchId || !rec.idempotencyKey) continue
          const frozen = Object.freeze({ ...rec })
          dispatchesById.set(frozen.dispatchId, frozen)
          dispatchIdByIdempotencyKey.set(frozen.idempotencyKey, frozen.dispatchId)
        }
      }
      if (Array.isArray(parsed?.traceAnchors)) {
        for (const a of parsed.traceAnchors) {
          if (!a || !a.anchorId) continue
          traceAnchors.set(a.anchorId, Object.freeze({ ...a }))
        }
      }
    } catch {
      /* ignore corrupt snapshot; preserve existing file */
    }
  }
  hydrate()

  return {
    admitExternalObservation(envelope, opts = {}): AdmitExternalObservationResult {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      if (workspace.isDisposed() || workspace.isAdmissionBlocked()) {
        return Object.freeze({ ok: false, code: 'gw-unavailable', reason: 'GW unavailable or admission blocked' })
      }
      const obs = envelope?.payload
      if (!obs || typeof obs !== 'object') {
        return Object.freeze({ ok: false, code: 'invalid-envelope', reason: 'ExternalObservation payload is required' })
      }
      if (!VALID_OBSERVATION_KINDS.has(obs.eventKind)) {
        return Object.freeze({
          ok: false,
          code: 'invalid-event-kind',
          reason: `eventKind "${String(obs.eventKind)}" is rejected (privileged command kind is forbidden)`,
        })
      }
      const sourceId = String(obs.sourceId || '').trim()
      const sourceEventId = String(obs.sourceEventId || '').trim()
      if (!sourceId || !sourceEventId) {
        return Object.freeze({ ok: false, code: 'invalid-envelope', reason: 'sourceId and sourceEventId are required' })
      }
      if (hasSecretMarkerOrCredentialKey(obs.payload) || hasSecretMarkerOrCredentialKey(obs.summary)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited', reason: 'inbound observation contains secret/credential markers' })
      }
      const principalTier = derivePrincipalTierFromHostEvidence(opts.hostAuth, ts)
      const dedupKey = `${sourceId}::${sourceEventId}`
      if (seenSourceEvents.has(dedupKey)) {
        return Object.freeze({
          ok: true,
          duplicate: true,
          staleOrder: false,
          principalTier,
          observation: obs,
          sourceCursor: sourceCursors.get(sourceId) ?? null,
        })
      }

      /* Out-of-order check via resource.revision or source seq */
      let staleOrder = false
      if (obs.resource && obs.resource.kind && obs.resource.id && obs.resource.revision !== undefined) {
        const resKey = `${obs.resource.kind}:${obs.resource.id}`
        const prevRev = highestResourceRevision.get(resKey)
        if (prevRev !== undefined && compareRevisions(obs.resource.revision, prevRev) < 0) {
          staleOrder = true
        } else {
          highestResourceRevision.set(resKey, obs.resource.revision)
        }
      }
      if (typeof obs.seq === 'number' && Number.isFinite(obs.seq)) {
        const prevSeq = highestSeqBySource.get(sourceId)
        if (prevSeq !== undefined && obs.seq < prevSeq) {
          staleOrder = true
        } else {
          highestSeqBySource.set(sourceId, obs.seq)
        }
      }

      /* Step 1: Reliably admit into GW BEFORE advancing Source cursor! */
      const bucketKey = obs.replyTarget?.channelId
        ? `channel:${obs.replyTarget.channelId}`
        : `source:${sourceId.replace(/[^a-zA-Z0-9._:-]/g, '-')}`
      const summaryText = String(obs.summary || `${obs.eventKind}:${sourceEventId}`).slice(0, 220)
      const handleId = `art-extobs-${sourceId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${sourceEventId}-${ts}`
      const rawJson = JSON.stringify({
        sourceId,
        sourceEventId,
        eventKind: obs.eventKind,
        ...(obs.actorRef ? { actorRef: obs.actorRef } : {}),
        ...(obs.resource ? { resource: obs.resource } : {}),
        ...(obs.replyTarget ? { replyTarget: obs.replyTarget } : {}),
        summary: summaryText,
        ...(obs.payload !== undefined ? { payload: obs.payload } : {}),
      })
      const trustDomain = opts.hostAuth?.trustDomain || (principalTier === 'confirmed-owner' ? 'owner-external' : 'external-untrusted')

      const currentGen = workspace.snapshot().generation
      if (envelope.generation > 0 && envelope.generation < currentGen) {
        return Object.freeze({
          ok: false,
          code: 'stale-generation',
          reason: `external observation generation=${envelope.generation} is older than GW generation=${currentGen}`,
        })
      }
      const effectiveGen = envelope.generation > 0 ? envelope.generation : currentGen

      const pkt = createTemporalFoldedPacket({
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
        causationId: envelope.causationId,
        tier: 'component-gw',
        nodeId: bucketKey,
        instanceId: `ext:${sourceId}`,
        generation: effectiveGen,
        observedAt: envelope.occurredAt,
        durationMs: 0,
        expiresAt: Math.max(ts + 1000, obs.attentionExpiresAt),
        stage: staleOrder ? 'external-observation-stale-order' : 'external-observation-admitted',
        summary: summaryText,
        provenance: 'fact',
        evidenceIds: [sourceEventId, handleId],
        dataPurpose: 'external-action',
        expandRef: {
          handleId,
          availableRepresentations: ['derived', 'raw'],
          trustDomain,
          byteLength: utf8ByteLength(rawJson),
        },
      })
      const submitted = workspace.submitTemporalPacket(pkt, {
        nowMs: ts,
        bucketKey,
        resolver: async (rep) => ({
          ok: true,
          handleId,
          modality: 'text',
          mimeType: 'application/json',
          representation: rep,
          text: rep === 'raw' ? rawJson : summaryText,
          bytes: utf8ByteLength(rep === 'raw' ? rawJson : summaryText),
          capturedAt: ts,
        }),
      })
      if (!submitted.ok) {
        /* GW refused admission -> DO NOT advance Source cursor! */
        return Object.freeze({ ok: false, code: submitted.code, reason: submitted.message })
      }
      workspace.recordCausalLink({
        messageId: envelope.messageId,
        causationId: envelope.causationId,
        correlationId: envelope.correlationId,
        stage: 'external-observation-admitted',
        dataPurpose: 'external-action',
        timestampMs: ts,
        receipts: [{ state: 'receive', reason: `${obs.eventKind}:${principalTier}${staleOrder ? ':stale-order' : ''}`, timestampMs: ts }],
      })

      /* Step 2: Advance Source cursor strictly AFTER reliable GW admission! */
      seenSourceEvents.set(dedupKey, ts)
      if (typeof opts.sourceCursor === 'string' && opts.sourceCursor.trim()) {
        sourceCursors.set(sourceId, opts.sourceCursor.trim())
        persist()
      }
      /* W-3.1: Route admitted external observation with thread key through ThreadSubscriptionEngine Fast Path & subscriber dispatch! */
      let threadIngest: ThreadEventIngestResult | null = null
      const externalThreadKey = String(obs.replyTarget?.targetRef || obs.resource?.id || '').trim()
      if ((options.dispatchThreadEvent || options.threadSubscriptions) && externalThreadKey) {
        try {
          const evInput = {
            sourceId,
            externalThreadKey,
            cursorId: typeof opts.sourceCursor === 'string' ? opts.sourceCursor : null,
            eventId: sourceEventId,
            eventType: obs.eventKind,
            senderId: String(obs.actorRef || 'external'),
            summary: summaryText,
            observedAt: envelope.occurredAt,
          }
          threadIngest = options.dispatchThreadEvent
            ? options.dispatchThreadEvent(evInput)
            : options.threadSubscriptions!.ingestEvent(evInput)
        } catch {
          threadIngest = null
        }
      }
      return Object.freeze({
        ok: true,
        duplicate: false,
        staleOrder,
        principalTier,
        observation: obs,
        sourceCursor: sourceCursors.get(sourceId) ?? null,
        bucketKey,
        ...(threadIngest ? { threadIngest } : {}),
      })
    },

    getSourceCursor(sourceId: Id): string | null {
      return sourceCursors.get(String(sourceId || '').trim()) ?? null
    },

    getResourceRevision(kind: string, id: string): number | string | null {
      return highestResourceRevision.get(`${kind}:${id}`) ?? null
    },

    evaluateAuthorization(input: FiveLayerAuthEvaluationInput): FiveLayerAuthEvaluationResult {
      return evaluateFiveLayerAuth(input)
    },

    async executeExternalDispatch(req, transport) {
      const ts = typeof req.nowMs === 'number' && Number.isFinite(req.nowMs) ? req.nowMs : now()
      const idemKey = String(req.idempotencyKey || '').trim()
      const channelId = String(req.channelId || '').trim()
      const targetRef = String(req.targetRef || '').trim()
      const trustDomain = String(req.trustDomain || 'external-untrusted').trim()

      const makeRejected = (reason: string): { readonly ok: false; readonly record: ExternalDispatchRecord; readonly reason: string } => {
        seq += 1
        const rec: ExternalDispatchRecord = Object.freeze({
          dispatchId: `disp-${ts}-${seq}`,
          idempotencyKey: idemKey || `missing-idem-${seq}`,
          dispatchKind: req.dispatchKind,
          channelId,
          targetRef,
          correlationId: req.correlationId,
          causationId: req.causationId ?? null,
          ...(req.speechIntentId ? { speechIntentId: req.speechIntentId } : {}),
          ...(req.commitmentId ? { commitmentId: req.commitmentId } : {}),
          trustDomain,
          status: 'rejected',
          deliveredToUser: false,
          attempts: 0,
          createdAt: ts,
          updatedAt: ts,
          error: reason,
        })
        dispatchesById.set(rec.dispatchId, rec)
        persist()
        return Object.freeze({ ok: false, record: rec, reason })
      }

      if (!idemKey || !channelId || !targetRef) {
        return makeRejected('idempotencyKey, channelId, and targetRef are required')
      }
      if (workspace.isDisposed() || workspace.isAdmissionBlocked()) {
        return makeRejected('gw-unavailable: cannot dispatch when GW is unavailable')
      }

      /* Idempotency guard: existing confirmed OR unknown dispatch NEVER blindly re-executes side-effects! */
      const existingId = dispatchIdByIdempotencyKey.get(idemKey)
      if (existingId) {
        const existing = dispatchesById.get(existingId)
        if (existing && (existing.status === 'confirmed' || existing.status === 'unknown' || existing.status === 'in-flight')) {
          return Object.freeze({
            ok: existing.status === 'confirmed',
            record: existing,
            reason:
              existing.status === 'unknown'
                ? 'dispatch-unknown-awaiting-reconciliation'
                : existing.status === 'confirmed'
                  ? 'already-confirmed'
                  : 'in-flight',
          })
        }
      }

      /* Mechanical dispatchKind gate */
      if (req.dispatchKind === 'human-expression') {
        const intent = req.speechIntentId ? workspace.getIssuedSpeechIntent(req.speechIntentId) : null
        const valid = workspace.validateSpeechIntent(intent, ts)
        if (!valid.ok) {
          return makeRejected(`missing-or-invalid-speech-intent:${valid.message}`)
        }
        if (languageAuthority) {
          const authCommit = languageAuthority.validateForCommit(intent, ts)
          if (!authCommit.ok) {
            return makeRejected(`${authCommit.code ?? 'decision-superseded'}:${authCommit.reason ?? 'language-authority-blocked'}`)
          }
        }
        const purposeCheck = guardDataPurposeBoundary({
          dataPurpose: 'human-expression',
          text: req.text,
          targetSurface: 'external-channel',
          requireExplicitPurpose: true,
        })
        if (!purposeCheck.ok) {
          return makeRejected(`data-purpose-blocked:${purposeCheck.reason}`)
        }
      } else if (req.dispatchKind === 'external-action') {
        const cid = String(req.commitmentId || '').trim()
        const adopted = cid ? workspace.listAdoptedCommitments().find((c) => c.commitmentId === cid) : null
        if (!adopted) {
          return makeRejected('external-action-requires-gw-adopted-commitment')
        }
        if (typeof req.grantExpiresAt === 'number' && req.grantExpiresAt <= ts) {
          return makeRejected('external-action-grant-expired')
        }
      } else {
        return makeRejected(`invalid-dispatch-kind:${String(req.dispatchKind)}`)
      }

      if (hasSecretMarkerOrCredentialKey(req.text) || hasSecretMarkerOrCredentialKey(req.actionPayload)) {
        return makeRejected('secret-prohibited-in-external-dispatch')
      }

      seq += 1
      const dispatchId = `disp-${ts}-${seq}`
      const inflightRec: ExternalDispatchRecord = Object.freeze({
        dispatchId,
        idempotencyKey: idemKey,
        dispatchKind: req.dispatchKind,
        channelId,
        targetRef,
        correlationId: req.correlationId,
        causationId: req.causationId ?? null,
        ...(req.speechIntentId ? { speechIntentId: req.speechIntentId } : {}),
        ...(req.commitmentId ? { commitmentId: req.commitmentId } : {}),
        trustDomain,
        status: 'in-flight',
        deliveredToUser: false,
        attempts: 1,
        createdAt: ts,
        updatedAt: ts,
      })
      dispatchesById.set(dispatchId, inflightRec)
      dispatchIdByIdempotencyKey.set(idemKey, dispatchId)
      workspace.recordDispatchLifecycle({
        stage: 'dispatch-accepted',
        messageId: `${dispatchId}:accepted`,
        causationId: req.causationId ?? req.speechIntentId ?? req.commitmentId ?? null,
        correlationId: req.correlationId,
        targetSurface: `external:${channelId}`,
        detail: `${req.dispatchKind}:${targetRef}`,
        timestampMs: ts,
      })

      let outRes: ExternalDispatchTransportResult
      try {
        outRes = await transport(req)
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err || 'transport-error')
        const isAmbiguous = /timeout|timedout|etimedout|econnreset|socket|abort|network|unknown/i.test(errMsg)
        outRes = {
          status: isAmbiguous ? 'unknown' : 'failed',
          error: errMsg,
        }
      }

      const doneTs = now()
      const confirmed = outRes.status === 'confirmed'
      const finalRec: ExternalDispatchRecord = Object.freeze({
        ...inflightRec,
        status: outRes.status,
        deliveredToUser: confirmed,
        updatedAt: doneTs,
        ...(confirmed
          ? {
              externalReceipt: Object.freeze({
                ...(outRes.externalMessageId ? { externalMessageId: outRes.externalMessageId } : {}),
                confirmedAt: doneTs,
                ...(outRes.rawSummary ? { rawSummary: outRes.rawSummary.slice(0, 200) } : {}),
              }),
            }
          : {}),
        ...(outRes.error ? { error: outRes.error.slice(0, 240) } : {}),
      })
      dispatchesById.set(dispatchId, finalRec)
      persist()

      if (confirmed) {
        workspace.recordDispatchLifecycle({
          stage: 'dispatch-confirmed',
          messageId: `${dispatchId}:confirmed`,
          causationId: req.causationId ?? req.speechIntentId ?? req.commitmentId ?? null,
          correlationId: req.correlationId,
          targetSurface: `external:${channelId}`,
          externalMessageId: outRes.externalMessageId,
          timestampMs: doneTs,
        })
      } else if (outRes.status === 'unknown') {
        workspace.recordDispatchLifecycle({
          stage: 'dispatch-unknown',
          messageId: `${dispatchId}:unknown`,
          causationId: req.causationId ?? req.speechIntentId ?? req.commitmentId ?? null,
          correlationId: req.correlationId,
          targetSurface: `external:${channelId}`,
          detail: outRes.error || 'ambiguous-delivery-outcome',
          timestampMs: doneTs,
        })
      }

      return Object.freeze({
        ok: confirmed,
        record: finalRec,
        ...(outRes.error ? { reason: outRes.error } : {}),
      })
    },

    getDispatch(dispatchId: Id): ExternalDispatchRecord | null {
      return dispatchesById.get(String(dispatchId || '').trim()) ?? null
    },

    isConfirmedInformed(dispatchId: Id): boolean {
      const rec = dispatchesById.get(String(dispatchId || '').trim())
      return Boolean(rec && rec.status === 'confirmed' && rec.deliveredToUser === true)
    },

    listDispatches(filter) {
      let arr = [...dispatchesById.values()]
      if (filter?.status) arr = arr.filter((d) => d.status === filter.status)
      if (filter?.channelId) arr = arr.filter((d) => d.channelId === filter.channelId)
      return Object.freeze(arr)
    },

    reconcileDispatchesOnBoot() {
      const pendingUnknownIds: Id[] = []
      for (const [id, rec] of dispatchesById.entries()) {
        if (rec.status === 'unknown' || rec.status === 'in-flight') {
          if (rec.status === 'in-flight') {
            dispatchesById.set(
              id,
              Object.freeze({
                ...rec,
                status: 'unknown',
                deliveredToUser: false,
                updatedAt: now(),
                error: rec.error || 'host-restarted-while-in-flight',
              }),
            )
          }
          pendingUnknownIds.push(id)
        }
      }
      if (pendingUnknownIds.length > 0) persist()
      return Object.freeze({
        pendingUnknownIds: Object.freeze(pendingUnknownIds),
        blindlyReplayedCount: 0 as const,
      })
    },

    async reconcileUnknownDispatch(dispatchId, probe, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const rec = dispatchesById.get(String(dispatchId || '').trim())
      if (!rec) return Object.freeze({ ok: false, record: null, reason: 'dispatch-not-found' })
      if (rec.status !== 'unknown') {
        return Object.freeze({ ok: rec.status === 'confirmed', record: rec, reason: `status-is-${rec.status}` })
      }
      const res = await probe(rec)
      if (res.outcome === 'confirmed') {
        const updated: ExternalDispatchRecord = Object.freeze({
          ...rec,
          status: 'confirmed',
          deliveredToUser: true,
          updatedAt: ts,
          externalReceipt: Object.freeze({
            ...(res.externalMessageId ? { externalMessageId: res.externalMessageId } : {}),
            confirmedAt: ts,
            ...(res.rawSummary ? { rawSummary: res.rawSummary.slice(0, 200) } : {}),
          }),
          error: undefined,
        })
        dispatchesById.set(rec.dispatchId, updated)
        persist()
        workspace.recordDispatchLifecycle({
          stage: 'dispatch-confirmed',
          messageId: `${rec.dispatchId}:reconciled-confirmed`,
          causationId: rec.causationId ?? rec.speechIntentId ?? rec.commitmentId ?? null,
          correlationId: rec.correlationId,
          targetSurface: `external:${rec.channelId}`,
          externalMessageId: res.externalMessageId,
          detail: 'reconciled-from-unknown',
          timestampMs: ts,
        })
        return Object.freeze({ ok: true, record: updated })
      }
      if (res.outcome === 'failed') {
        const updated: ExternalDispatchRecord = Object.freeze({
          ...rec,
          status: 'failed',
          deliveredToUser: false,
          updatedAt: ts,
          error: res.error || 'reconciled-not-delivered',
        })
        dispatchesById.set(rec.dispatchId, updated)
        persist()
        return Object.freeze({ ok: false, record: updated, reason: updated.error })
      }
      return Object.freeze({ ok: false, record: rec, reason: 'still-unknown' })
    },

    recordGroundedTraceAnchor(input: GroundedTraceAnchorInput): GroundedTraceAnchor {
      const ts = now()
      seq += 1
      const anchorId = String(input.anchorId || `gta-${ts}-${seq}`).trim()
      const rec: GroundedTraceAnchor = Object.freeze({
        anchorId,
        correlationId: String(input.correlationId || 'corr-default').trim(),
        causationId: input.causationId ?? null,
        ...(input.observationId ? { observationId: input.observationId } : {}),
        ...(input.commitmentId ? { commitmentId: input.commitmentId } : {}),
        ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}),
        stageStartedAt: input.stageStartedAt,
        stageCompletedAt: typeof input.stageCompletedAt === 'number' ? input.stageCompletedAt : ts,
        action: String(input.action || '').trim().slice(0, 160),
        observation: String(input.observation || '').trim().slice(0, 320),
        localEffect: String(input.localEffect || '').trim().slice(0, 240),
        actualCost: Object.freeze({
          tokens: typeof input.actualCost?.tokens === 'number' ? input.actualCost.tokens : 0,
          wallMs: typeof input.actualCost?.wallMs === 'number' ? input.actualCost.wallMs : Math.max(0, ts - input.stageStartedAt),
          apiCalls: typeof input.actualCost?.apiCalls === 'number' ? input.actualCost.apiCalls : 0,
        }),
        ...(input.correctionOfStageId ? { correctionOfStageId: input.correctionOfStageId } : {}),
        ...(input.finalOutcome ? { finalOutcome: input.finalOutcome } : {}),
        retracted: false,
      })
      traceAnchors.set(anchorId, rec)
      persist()
      return rec
    },

    retractGroundedTraceAnchor(anchorId: Id, reason: string, nowMs?: number): GroundedTraceAnchor | null {
      const cleanId = String(anchorId || '').trim()
      const prev = traceAnchors.get(cleanId)
      if (!prev) return null
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const updated: GroundedTraceAnchor = Object.freeze({
        ...prev,
        retracted: true,
        retractedAt: ts,
        retractionReason: String(reason || 'retracted').trim().slice(0, 160),
      })
      traceAnchors.set(cleanId, updated)
      persist()
      return updated
    },

    listGroundedTraceAnchors(filter) {
      let arr = [...traceAnchors.values()]
      if (filter?.correlationId) arr = arr.filter((a) => a.correlationId === filter.correlationId)
      if (filter?.includeRetracted === false) arr = arr.filter((a) => !a.retracted)
      return Object.freeze(arr)
    },

    dispose(): void {
      seenSourceEvents.clear()
      highestSeqBySource.clear()
      highestResourceRevision.clear()
    },
  }
}
