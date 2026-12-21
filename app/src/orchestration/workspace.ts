/* Functional Global Workspace: versioned frame, deterministic competition, authorized projection, receipts, and re-integration. */
import type { Id, JsonValue, OrchestrationLimits } from './ir.ts'
import {
  ELASTIC_ATTENTION_WINDOW_DEFAULTS,
  ORCHESTRATION_DEFAULT_LIMITS,
  resolveElasticAttentionWindowConfig,
  type ElasticAttentionWindowConfig,
} from './limits.ts'
import type {
  ArtifactDereferenceResult,
  ArtifactHandleMetadata,
  ArtifactHandleResolver,
  ArtifactModality,
  ArtifactRepresentation,
  CapabilityOp,
  ControlReceipt,
  DataPurpose,
  DeltaBaseline,
  EnvelopeGuardContext,
  GuardResult,
  MessageEnvelope,
  ParticipantCapabilities,
  Provenance,
  TemporalFoldedPacket,
} from './envelope.ts'
import {
  assertSupportedOp,
  createReceipt,
  createTemporalFoldedPacket,
  guardDataPurposeBoundary,
  hasSecretMarkerOrCredentialKey,
  isInternalRecordText,
  projectTemporalPacketForTrustDomain,
  utf8ByteLength,
  validateEnvelope,
  validateTemporalFoldedPacket,
} from './envelope.ts'

export type SituationStatus = 'candidate' | 'active' | 'revised' | 'removed'

export interface SituationItem {
  readonly itemId: Id
  readonly subject: Id
  readonly provenance: Provenance
  readonly classification: Id
  readonly occurredAt: number
  readonly recordedAt: number
  readonly validFrom: number
  readonly validUntil: number
  readonly taskId: Id | null
  readonly taskRevision: number | null
  readonly conflictKey: Id | null
  readonly status: SituationStatus
  readonly attentionCount: number
}

export interface WorkspaceIntent {
  readonly intentId: Id
  readonly goal: string
  readonly constraints: JsonValue
  readonly revision: number
  readonly sourceMessageId: Id
  readonly status: 'active' | 'superseded' | 'cancelled'
  readonly updatedAt: number
}

export interface WorkspaceActivitySummary {
  readonly activityId: Id
  readonly status: string
  readonly summary: string
  readonly updatedAt: number
  readonly taskRevision: number
}

export interface WorkspaceConflict {
  readonly conflictId: Id
  readonly conflictKey: Id
  readonly itemIds: readonly Id[]
  readonly recordedAt: number
  readonly resolved: boolean
}

export interface WorkspaceCandidate {
  readonly candidateId: Id
  readonly envelopeId: Id
  readonly participantId: Id
  readonly classification: Id
  readonly provenance: Provenance
  readonly priority: number
  readonly taskId: Id | null
  readonly intentId: Id | null
  readonly occurredAt: number
  readonly expiresAt: number
  readonly payloadSummary: string
  readonly detailRef: Id | null
  readonly basedOnFrameRevision?: number | null
}

export interface PeripheralSummary {
  readonly candidateId: Id
  readonly participantId: Id
  readonly classification: Id
  readonly summary: string
  readonly occurredAt: number
}

export type SpotlightTargetKind = 'session' | 'topology' | 'candidate' | 'intent' | 'none'

export interface SpotlightShiftRecord {
  readonly shiftId: Id
  readonly fromTargetId: Id | null
  readonly toTargetId: Id
  readonly toSessionId: Id | null
  readonly reason: string
  readonly salienceScore: number
  readonly frameRevision: number
  readonly shiftedAt: number
}

export interface WorkspaceSpotlight {
  readonly targetId: Id | null
  readonly targetKind: SpotlightTargetKind
  readonly sessionId: Id | null
  readonly candidateId: Id | null
  readonly label: string
  readonly salienceScore: number
  readonly acquiredAt: number
  readonly holdUntil: number
  readonly shiftCount: number
  readonly recentShifts: readonly SpotlightShiftRecord[]
}

export interface FocusSpotlightInput {
  readonly targetId: Id
  readonly targetKind?: SpotlightTargetKind
  readonly sessionId?: Id | null
  readonly candidateId?: Id | null
  readonly label?: string
  readonly salienceScore?: number
  readonly reason?: string
  readonly holdMs?: number
  readonly force?: boolean
  readonly nowMs?: number
}

export type SelfDrivenGoalAction = 'continue-goal' | 'speak-to-user' | 'continue-and-speak' | 'absorb-silently'

export interface SelfDrivenGoalProposal {
  readonly action: SelfDrivenGoalAction
  readonly nextGoal?: string
  readonly nextIntentId?: Id
  readonly targetSessionId?: Id | null
  readonly routeInstruction?: string
  readonly speechSummary?: string
  readonly displayArtifactRef?: Id | null
  readonly reason: string
}

export interface SelfDrivenGoalDiscoveryInput {
  readonly triggerKind:
    | 'session-completed'
    | 'session-blocked'
    | 'topology-completed'
    | 'spotlight-shift'
    | 'external-signal'
    | 'self-thought'
  readonly sourceId: Id
  readonly sessionId?: Id | null
  readonly topologyId?: Id | null
  readonly summary: string
  readonly outcomeStatus?: 'completed' | 'failed' | 'blocked' | 'cancelled' | 'signal'
  readonly evidenceHandleIds?: readonly Id[]
  readonly basedOnFrameRevision?: number
  readonly originatedFromSelfDriven?: boolean
  readonly parentDecisionId?: Id
  readonly lineageId?: Id
  readonly lineageDepth?: number
  readonly maxLineageDepth?: number
  readonly maxRunsPerLineage?: number
  readonly nowMs?: number
  readonly proposeNextStep?: (ctx: {
    readonly frame: WorkspaceFrame
    readonly activeIntents: readonly WorkspaceIntent[]
    readonly openActivities: readonly WorkspaceActivitySummary[]
    readonly trigger: SelfDrivenGoalDiscoveryInput
  }) => Promise<SelfDrivenGoalProposal | null> | SelfDrivenGoalProposal | null
}

export interface SelfDrivenGoalDecision {
  readonly ok: boolean
  readonly code: 'ok' | 'stale-frame-revision' | 'lineage-budget-exhausted' | 'disposed' | 'payload-too-large' | 'busy'
  readonly decisionId: Id
  readonly frameRevision: number
  readonly action: SelfDrivenGoalAction
  readonly discoveredIntent: WorkspaceIntent | null
  readonly routerDirective: {
    readonly intentId: Id | null
    readonly goal: string
    readonly targetSessionId: Id | null
    readonly instruction: string
    readonly evidenceHandleIds: readonly Id[]
  } | null
  readonly languageCandidate: {
    readonly summary: string
    readonly displayArtifactRef: Id | null
    readonly basedOnFrameRevision: number
  } | null
  readonly reason: string
  readonly evaluatedAt: number
}

export interface WorkspaceFrame {
  readonly frameRevision: number
  readonly principalId: Id
  readonly personaId: Id | null
  readonly generation: number
  readonly capturedAt: number
  readonly intents: readonly WorkspaceIntent[]
  readonly activities: readonly WorkspaceActivitySummary[]
  readonly situation: readonly SituationItem[]
  readonly candidates: readonly WorkspaceCandidate[]
  readonly conflicts: readonly WorkspaceConflict[]
  readonly focus: readonly WorkspaceCandidate[]
  readonly peripheral: readonly PeripheralSummary[]
  /** GWT Spotlight state: current focal target, hold hysteresis window, and bounded legal shift history. */
  readonly spotlight?: WorkspaceSpotlight
  /** Lightweight multimodal artifact handles (strictly zero raw binary/base64 payloads). */
  readonly artifactHandles?: readonly ArtifactHandleMetadata[]
}

export interface WorkspaceProjection {
  readonly projectionId: Id
  readonly deliveryId: Id
  readonly recipientId: Id
  readonly principalId: Id
  readonly generation: number
  readonly frameRevision: number
  readonly capturedAt: number
  readonly intents: readonly WorkspaceIntent[]
  readonly focus: readonly WorkspaceCandidate[]
  readonly peripheral: readonly PeripheralSummary[]
}

export interface DeliveryRecord {
  readonly deliveryId: Id
  readonly projectionId: Id
  readonly recipientId: Id
  readonly frameRevision: number
  readonly generation: number
  readonly itemCount: number
  readonly received: boolean
  readonly applied: boolean
  readonly quiescent: boolean
  readonly reintegrated: boolean
  readonly receipts: readonly ControlReceipt[]
}

export interface RejectedRecord {
  readonly messageId: Id | null
  readonly participantId: Id | null
  readonly code: string
  readonly reason: string
  readonly recordedAt: number
}

export type ProjectionListener = (projection: WorkspaceProjection) => ControlReceipt | void

export interface WorkspaceOptions {
  readonly principalId: Id
  readonly personaId?: Id | null
  readonly initialGeneration?: number
  readonly nowMs: number
  readonly limits?: Partial<OrchestrationLimits>
  readonly attentionWindow?: Partial<ElasticAttentionWindowConfig>
  readonly spotlightHoldMs?: number
  readonly spotlightShiftMargin?: number
}

export interface AttentionEvictionCounts {
  readonly expiredRemoved: number
  readonly completedActivitiesDemoted: number
  readonly supersededIntentsDemoted: number
  readonly situationsDemoted: number
  readonly candidatesEvicted: number
  readonly summariesCompacted: number
  readonly focusRefolded: number
}

export interface AttentionWindowMetrics {
  readonly currentFrameBytes: number
  readonly softTargetBytes: number
  readonly effectiveTargetBytes: number
  readonly burstMaxBytes: number
  readonly hardCeilingBytes: number
  readonly currentFocusBytes: number
  readonly softFocusBytes: number
  readonly burstFocusBytes: number
  readonly fieldBreakdown: Readonly<Record<string, { readonly count: number; readonly bytes: number }>>
  readonly lastResizeReason: string
  readonly lastEvictionCounts: AttentionEvictionCounts
  readonly pendingCriticalDutiesCount: number
  readonly coldArchiveCounts: { readonly activities: number; readonly situations: number }
  readonly lastCapacityRejection: { readonly code: string; readonly frameRevision: number; readonly recordedAt: number } | null
}

export interface OversizedRecoveryInput {
  readonly activities?: readonly WorkspaceActivitySummary[]
  readonly situation?: readonly SituationItem[]
  readonly candidates?: readonly WorkspaceCandidate[]
  readonly intents?: readonly WorkspaceIntent[]
  readonly nowMs?: number
}

export interface OversizedRecoveryResult {
  readonly ok: boolean
  readonly code?: 'disposed' | 'hard-ceiling-exceeded'
  readonly recoveredFrameBytes: number
  readonly effectiveTargetBytes: number
  readonly hardCeilingBytes: number
  readonly evictionCounts: AttentionEvictionCounts
}

export type ProjectionAudienceRole = 'language' | 'router' | 'worker'

export interface AudienceProjectionInput {
  readonly audience: ProjectionAudienceRole
  readonly callerTrustDomain?: string
  readonly targetActivityId?: Id | null
  readonly maxBytes?: number
  readonly contextWindowTokens?: number
  readonly currentSessionTokens?: number
  readonly outputReserveTokens?: number
  readonly nowMs?: number
}

export interface AudienceProjectionResult {
  readonly audience: ProjectionAudienceRole
  readonly callerTrustDomain: string
  readonly frameRevision: number
  readonly generation: number
  readonly intents: readonly WorkspaceIntent[]
  readonly activities: readonly WorkspaceActivitySummary[]
  readonly conflicts: readonly WorkspaceConflict[]
  readonly focus: readonly WorkspaceCandidate[]
  readonly focusedWorking: FocusedWorkingContext
  readonly bytes: number
  readonly maxBytes: number
  readonly estimatedTokens: number
  readonly availableModelTokens: number | null
}

export interface IntentPayload {
  readonly intentId: Id
  readonly goal: string
  readonly constraints: JsonValue
  readonly status?: 'active' | 'superseded' | 'cancelled'
}

export interface ActivityPayload {
  readonly activityId: Id
  readonly status: string
  readonly summary: string
}

export interface CandidatePayload {
  readonly candidateId: Id
  readonly priority: number
  readonly intentId?: Id | null
  readonly payloadSummary: string
  readonly detailRef?: Id | null
  /** Optional System-2 / async inference snapshot frame revision; mechanically checked against newer foreground decisions. */
  readonly basedOnFrameRevision?: number
  /** Optional intent revision snapshot when targeting a specific intentId. */
  readonly basedOnIntentRevision?: number
  /** Optional evidence/artifact IDs whose integrity must still hold when the async System-2 candidate lands. */
  readonly basedOnEvidenceIds?: readonly Id[]
  /** Optional expected revisions per evidence ID for fine-grained premise re-validation. */
  readonly basedOnEvidenceRevisions?: Readonly<Record<Id, number>>
  /** Optional generation premise; rejects stale-generation if workspace generation advanced. */
  readonly basedOnGeneration?: number
}

export interface FocusedL0FactProjection {
  readonly goalSummary: string
  readonly currentStatus: string
  readonly recentVerifiedResults: readonly string[]
  readonly blockers: readonly string[]
  readonly nextStepHint: string
}

export interface FocusedL1ExpandedItem {
  readonly handleId: Id
  readonly evidenceIds: readonly Id[]
  readonly trustDomain: string
  readonly text: string
  readonly bytes: number
  readonly expiresAt: number
}

export interface FocusedWorkingContext {
  readonly focusEpoch: number
  readonly targetId: Id | null
  readonly targetKind: SpotlightTargetKind
  readonly targetLabel: string | null
  readonly callerTrustDomain: string
  readonly l0: FocusedL0FactProjection
  readonly l1Expanded: readonly FocusedL1ExpandedItem[]
  readonly bytes: number
}

export interface FocusPrefetchInput {
  readonly callerTrustDomain?: string
  readonly maxHandles?: number
  readonly timeoutMs?: number
  readonly maxBytes?: number
  readonly nowMs?: number
}

export interface FocusPrefetchResult {
  readonly ok: boolean
  readonly focusEpoch: number
  readonly targetId: Id | null
  readonly expandedCount: number
  readonly timedOutHandles: readonly Id[]
  readonly missingHandles: readonly Id[]
  readonly discardedStale: boolean
}

export interface ActiveDrillDownInput {
  readonly handleIds?: readonly Id[]
  readonly query?: string
  readonly focusChannels?: readonly string[]
  readonly callerTrustDomain?: string
  readonly maxBytes?: number
  readonly maxItems?: number
  readonly nowMs?: number
}

export interface ActiveDrillDownExpandedItem {
  readonly handleId: Id
  readonly modality: ArtifactModality
  readonly representation: ArtifactRepresentation
  readonly text: string
  readonly bytes: number
}

export interface ActiveDrillDownMissingHandle {
  readonly handleId: Id
  readonly error: string
}

export interface ActiveDrillDownResult {
  readonly ok: boolean
  readonly expanded: readonly ActiveDrillDownExpandedItem[]
  readonly missingHandles: readonly ActiveDrillDownMissingHandle[]
  readonly usedBytes: number
  readonly maxBytes: number
  readonly refolded: true
  readonly frameBytes: number
}

export interface SituationItemPayload {
  readonly itemId: Id
  readonly subject: Id
  readonly validFrom: number
  readonly validUntil: number
  readonly conflictKey?: Id | null
  readonly status?: SituationStatus
}

export interface ReintegrationPayload {
  readonly activityId: Id
  readonly status: string
  readonly summary: string
  readonly item?: SituationItemPayload
}

export type ExternalChannelPayloadKind =
  | 'external-reply'
  | 'gw-spotlight-shift'
  | 'gw-self-driven-decision'
  | 'gw-router-directive'
  | 'gw-internal-thought'

export interface ExternalChannelOutboundEnvelope {
  readonly messageId: Id
  readonly targetChannel: Id
  readonly trustDomain: string
  readonly payloadKind: ExternalChannelPayloadKind
  readonly provenanceKind: Provenance['kind']
  readonly text: string
  readonly dataPurpose?: DataPurpose
  readonly speechIntentId?: Id
  readonly correlationId?: Id
  readonly causationId?: Id
  readonly authorizedByLanguageNode?: boolean
  readonly basedOnFrameRevision?: number
}

export type ExternalChannelOutboundGuardResult =
  | { readonly ok: true; readonly envelope: ExternalChannelOutboundEnvelope }
  | {
      readonly ok: false
      readonly code:
        | 'gw-internal-isolation'
        | 'gw-internal-leak-blocked'
        | 'internal-record-prohibited'
        | 'gw-unavailable'
        | 'unauthorized-channel-target'
        | 'secret-prohibited'
      readonly reason: string
    }

const GW_INTERNAL_LEAK_RE =
  /\[GW\s*发言候选|\[GW\s*自驱下一步意图|\[执行连续性事实脉冲|\[持久汇报|\bgw-discovered-|\bgw-goal-|\brouterDirective\b|\bbasedOnFrameRevision\b/i
const EXTERNAL_SECRET_RE =
  /\bsk-[A-Za-z0-9_-]{8,}\b|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+|\bPRIVATE_SECRET_[A-Za-z0-9_-]+/i

/** Mechanical R-5 / D2 isolation gate: strictly prevents internal-record payloads, GW internal spotlight/self-driven/router decisions, or secrets from leaking to external channels. */
export function guardExternalChannelOutbound(
  env: ExternalChannelOutboundEnvelope,
): ExternalChannelOutboundGuardResult {
  if (!env || typeof env !== 'object') {
    return { ok: false, code: 'unauthorized-channel-target', reason: 'outbound envelope must be an object' }
  }
  if (env.payloadKind !== 'external-reply') {
    return {
      ok: false,
      code: 'gw-internal-isolation',
      reason: `GW internal payload (${String(env.payloadKind)}) is mechanically forbidden from external channels`,
    }
  }
  const text = typeof env.text === 'string' ? env.text.trim() : ''
  if (text && GW_INTERNAL_LEAK_RE.test(text)) {
    return {
      ok: false,
      code: 'gw-internal-leak-blocked',
      reason: 'outbound text contains internal GW/Router markers and was mechanically blocked',
    }
  }
  const purposeCheck = guardDataPurposeBoundary({
    dataPurpose: env.dataPurpose,
    text: env.text,
    targetSurface: 'external-channel',
  })
  if (!purposeCheck.ok) {
    return {
      ok: false,
      code: 'internal-record-prohibited',
      reason: purposeCheck.reason,
    }
  }
  const targetChannel = typeof env.targetChannel === 'string' ? env.targetChannel.trim() : ''
  const trustDomain = typeof env.trustDomain === 'string' ? env.trustDomain.trim() : ''
  if (!targetChannel || !trustDomain) {
    return {
      ok: false,
      code: 'unauthorized-channel-target',
      reason: 'external channel outbound requires explicit non-empty targetChannel and trustDomain',
    }
  }
  if (!text) {
    return {
      ok: false,
      code: 'unauthorized-channel-target',
      reason: 'external channel outbound text must be non-empty',
    }
  }
  if (EXTERNAL_SECRET_RE.test(text)) {
    return {
      ok: false,
      code: 'secret-prohibited',
      reason: 'outbound text contains secret/credential material',
    }
  }
  return {
    ok: true,
    envelope: Object.freeze({
      ...env,
      targetChannel,
      trustDomain,
      text,
    }),
  }
}

export interface ProactiveSpeechGateInput {
  readonly salienceScore: number
  readonly mode?: 'prompted-target' | 'unprompted-anomaly'
  readonly highPriority?: boolean
  readonly humanBusy?: boolean
  readonly doNotDisturb?: boolean
  readonly proactiveRestraint?: 'active' | 'balanced' | 'quiet' | string
  readonly lastProactiveSpokenAt?: number
  readonly cooldownMs?: number
  readonly expectedGeneration?: number
  readonly nowMs?: number
}

export interface ProactiveSpeechGateDecision {
  readonly action: 'speak-now' | 'defer' | 'absorb-silently'
  readonly reason: string
  readonly frameRevision: number
  readonly generation: number
}

export interface TemporalBucketSummaryEntry {
  readonly count: number
  readonly latestObservedAt: number
  readonly latestDeltaMs: number
  readonly latestSummary: string
  readonly latestHandleId?: Id
}

export interface WorkspaceContextQueryInput {
  readonly query?: string
  readonly focusChannels?: readonly string[]
  readonly callerTrustDomain?: string
  readonly maxBytes?: number
  readonly allowExpand?: boolean
  readonly maxPackets?: number
  readonly maxExpansions?: number
  readonly nowMs?: number
  readonly inspectNode?: (
    nodeId: Id,
    query?: { readonly cursor?: string | number; readonly maxItems?: number },
  ) => Promise<{
    readonly ok: boolean
    readonly summary?: string
    readonly items?: readonly unknown[]
  } | null>
}

export interface WorkspaceContextMatchedPacket {
  readonly messageId: Id
  readonly bucketKey: string
  readonly tier: TemporalFoldedPacket['tier']
  readonly nodeId: Id
  readonly stage: string
  readonly summary: string
  readonly observedAt: number
  readonly deltaMs: number
  readonly ageMs: number
  readonly provenance: TemporalFoldedPacket['folded']['provenance']
  readonly handleId?: Id
  readonly score: number
}

export interface WorkspaceExpandedDetail {
  readonly handleId: Id
  readonly bucketKey: string
  readonly nodeId: Id
  readonly source: 'artifact-handle' | 'node-inspect'
  readonly text: string
  readonly bytes: number
  readonly trustDomain: string
}

export interface WorkspaceContextQueryResult {
  readonly ok: true
  readonly frameRevision: number
  readonly generation: number
  readonly nowMs: number
  readonly spotlight: WorkspaceSpotlight
  readonly bucketSummary: Readonly<Record<string, TemporalBucketSummaryEntry>>
  readonly matchedPackets: readonly WorkspaceContextMatchedPacket[]
  readonly expandedDetails: readonly WorkspaceExpandedDetail[]
  readonly activeIntents: readonly { readonly intentId: Id; readonly goal: string; readonly revision: number }[]
  readonly activeActivities: readonly { readonly activityId: Id; readonly status: string; readonly summary: string; readonly updatedAt: number }[]
  readonly activeSituation: readonly { readonly itemId: Id; readonly subject: Id; readonly summary: string; readonly occurredAt: number }[]
  readonly byteLength: number
}

export interface SpotlightProjection {
  readonly frameRevision: number
  readonly generation: number
  readonly capturedAt: number
  readonly spotlight: WorkspaceSpotlight
  readonly bucketSummary: Readonly<Record<string, TemporalBucketSummaryEntry>>
  readonly activeIntents: readonly { readonly intentId: Id; readonly goal: string; readonly revision: number }[]
  readonly activeActivities: readonly { readonly activityId: Id; readonly status: string; readonly summary: string }[]
  readonly recentFoldedPackets: readonly {
    readonly messageId: Id
    readonly bucketKey: string
    readonly tier: TemporalFoldedPacket['tier']
    readonly nodeId: Id
    readonly stage: string
    readonly summary: string
    readonly observedAt: number
    readonly deltaMs: number
    readonly handleId?: Id
  }[]
  readonly byteLength: number
}

export type SpeechIntentPurpose = 'answer' | 'ack' | 'result' | 'question' | 'alert'
export type SpeechAllowedClaimScope = 'facts-only' | 'ack-only' | 'verified-status'

export interface SpeechIntentActivityScope {
  readonly scopeId?: Id
  readonly topologyId?: Id
  readonly nodeId?: Id
  readonly activityId?: Id
}

/** D3 / Rv-2 Structured SpeechIntent: sole authorization token adopted by GW and consumed by Language.
 *  Language may ONLY speak within the issued purpose, audienceRef, activityScope & allowedClaimScope,
 *  and may NEVER self-issue intents or invent unconfirmed commitments. */
export interface SpeechIntent {
  readonly intentId: Id
  readonly audience: string
  readonly audienceRef: string
  readonly activityScope?: SpeechIntentActivityScope
  readonly purpose: SpeechIntentPurpose
  readonly evidenceIds: readonly Id[]
  readonly commitmentIds: readonly Id[]
  readonly allowedClaimScope: SpeechAllowedClaimScope
  readonly basedOnFrameRevision: number
  readonly basedOnDecisionRevision: number
  readonly adoptedByGw: true
  readonly generation: number
  readonly expiresAt: number
  readonly issuedAt: number
  readonly correlationId: Id
  readonly causationId: Id | null
  readonly dataPurpose: 'human-expression'
}

export interface IssueSpeechIntentInput {
  readonly audience: string
  readonly audienceRef?: string
  readonly activityScope?: SpeechIntentActivityScope
  readonly purpose: SpeechIntentPurpose
  readonly evidenceIds?: readonly Id[]
  readonly commitmentIds?: readonly Id[]
  readonly allowedClaimScope?: SpeechAllowedClaimScope
  readonly basedOnDecisionRevision?: number
  readonly correlationId?: Id
  readonly causationId?: Id | null
  readonly lineageId?: Id | null
  readonly dataPurpose?: DataPurpose | string
  readonly summaryPreview?: string
  readonly ttlMs?: number
  readonly nowMs?: number
}

export type DispatchLifecycleStage =
  | 'language-composed'
  | 'dispatch-accepted'
  | 'dispatch-confirmed'
  | 'playback-progress'
  | 'dispatch-unknown'

export interface DispatchLifecycleInput {
  readonly stage: DispatchLifecycleStage
  readonly correlationId: Id
  readonly causationId?: Id | null
  readonly messageId?: Id
  readonly lineageId?: Id
  readonly targetSurface?: string
  readonly externalMessageId?: string
  readonly playedChars?: number
  readonly totalChars?: number
  readonly detail?: string
  readonly timestampMs?: number
}

export type AdoptedCommitmentStatus =
  | 'adopted'
  | 'assignment-started'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface CommitmentGrantRef {
  readonly grantId: Id
  readonly scope: readonly string[]
  readonly grantedSessionId?: Id | null
  readonly revision: number
  readonly expiresAt?: number | null
}

export interface AdoptedCommitment {
  readonly commitmentId: Id
  readonly summary: string
  readonly status: AdoptedCommitmentStatus
  readonly adoptedAt: number
  readonly updatedAt: number
  readonly basedOnFrameRevision: number
  readonly generation: number
  readonly evidenceIds: readonly Id[]
  readonly receiptIds: readonly Id[]
  readonly commitmentRevision?: number
  readonly boundSessionId?: Id | null
  readonly grantRef?: CommitmentGrantRef | null
  readonly revokedGrantIds?: readonly Id[]
  readonly stoppedByHuman?: boolean
  readonly stoppedAt?: number | null
  readonly stopReason?: string | null
}

export interface CommitmentStateSnapshot {
  readonly commitments: readonly AdoptedCommitment[]
  readonly stoppedCommitmentIds: readonly Id[]
  readonly revokedGrantIds: readonly Id[]
}

export interface CausalChainEntry {
  readonly messageId: Id
  readonly causationId: Id | null
  readonly correlationId: Id
  readonly lineageId?: Id
  readonly stage: string
  readonly frameRevision: number
  readonly generation: number
  readonly timestampMs: number
  readonly dataPurpose?: DataPurpose
  readonly receipts?: readonly { readonly state: string; readonly reason?: string; readonly timestampMs: number }[]
}

export interface WorkModeModulationScope {
  readonly targetId: Id
  readonly kind: 'node' | 'channel' | 'pipeline' | 'session'
  readonly resourceKey: string
}

export interface WorkModeModulationProposal {
  readonly proposalId: Id
  readonly scope: WorkModeModulationScope
  readonly mode: string
  readonly basis: readonly Id[]
  readonly budget: { readonly maxDurationMs: number; readonly maxCostUnits?: number }
  readonly exitConditions: readonly string[]
  readonly restoreState: Readonly<Record<string, JsonValue>>
  readonly basedOnFrameRevision: number
  readonly generation: number
}

export interface ActiveWorkModeModulation extends WorkModeModulationProposal {
  readonly status: 'proposed' | 'active' | 'restored' | 'exited-preserved-override' | 'rejected'
  readonly appliedAt: number | null
  readonly expiresAt: number | null
  readonly appliedAtUserOverrideEpoch: number
}

export type StageBlockerCategory =
  | 'none'
  | 'env'
  | 'permission'
  | 'dependency'
  | 'logic'
  | 'timeout'
  | 'external'
  | 'other'

export interface StageFeedbackInput {
  readonly feedbackId: Id
  readonly taskId: Id
  readonly activityId: Id
  readonly stageId: Id
  readonly stageGoal: string
  readonly acceptanceCriteria: readonly string[]
  readonly completedActions: readonly string[]
  readonly localResults: readonly string[]
  readonly evidenceHandleIds: readonly Id[]
  readonly excludedMethods: readonly string[]
  readonly blockerCategory: StageBlockerCategory
  readonly actualCost: { readonly steps: number; readonly wallMs: number; readonly tokens?: number }
  readonly remainingBudget: { readonly steps: number; readonly wallMs: number; readonly tokens?: number }
  readonly nextStepCandidates: readonly string[]
  readonly failureSignature?: string
  readonly generation: number
  readonly basedOnFrameRevision?: number
}

export interface StageFeedbackSubmitResult {
  readonly ok: boolean
  readonly accepted: boolean
  readonly code: 'accepted' | 'duplicate-failure-no-new-evidence' | 'stale-generation' | 'disposed'
  readonly suppressModelTrigger: boolean
  readonly feedbackId: Id
}

export type UserInterventionKind = 'steer' | 'pause' | 'takeover' | 'handback'

export interface UserInterventionInput {
  readonly activityId: Id
  readonly kind: UserInterventionKind
  readonly instruction?: string
  readonly snapshot?: Readonly<Record<string, JsonValue>>
  readonly nowMs?: number
}

export interface ActivityInterventionState {
  readonly activityId: Id
  readonly controlState: 'running' | 'paused' | 'user-takeover'
  readonly latestInstruction: string | null
  readonly latestSnapshot: Readonly<Record<string, JsonValue>> | null
  readonly overrideEpoch: number
  readonly updatedAt: number
}

export interface PipelineHandoffInput {
  readonly fromPipelineId: Id
  readonly toPipelineId: Id
  readonly handleId: Id
  readonly version: number
  readonly summary?: string
  readonly nowMs?: number
}

export interface BehavioralContextReservedFields {
  readonly subject?: Id
  readonly source?: Id
  readonly commitmentId?: Id | null
  readonly activityId?: Id | null
  readonly action?: string
  readonly target?: Id | null
  readonly evidenceIds?: readonly Id[]
  readonly outcome?: string
  readonly negation?: string | null
  readonly revision?: number
}

export type PipelineHandoffDeliveryStage = 'published-rejected' | 'admitted' | 'applied' | 'completed'

export interface PipelineHandoffResult {
  readonly ok: boolean
  readonly code?: 'pipeline-terminated' | 'handle-not-found' | 'secret-prohibited' | 'disposed' | 'handoff-submit-rejected'
  readonly submitRejectCode?: string
  readonly deliveryStage: PipelineHandoffDeliveryStage
  readonly fromPipelineId: Id
  readonly toPipelineId: Id
  readonly handleId: Id
  readonly version: number
  readonly packetId?: Id
}

export interface GlobalWorkspace {
  snapshot(): WorkspaceFrame
  isDisposed(): boolean
  setAdmissionBlocked(blocked: boolean): void
  isAdmissionBlocked(): boolean
  adoptCommitment(input: {
    readonly commitmentId: Id
    readonly summary: string
    readonly evidenceIds?: readonly Id[]
    readonly boundSessionId?: Id | null
    readonly grantRef?: CommitmentGrantRef | null
    readonly correlationId?: Id
    readonly causationId?: Id | null
    readonly nowMs?: number
  }):
    | { readonly ok: true; readonly value: AdoptedCommitment }
    | { readonly ok: false; readonly code: 'disposed' | 'invalid-envelope' | 'unauthorized' | 'expired' | 'commitment-stopped'; readonly message: string; readonly retryable: false }
  bindCommitmentSession(
    commitmentId: Id,
    sessionId: Id,
    grantRef: CommitmentGrantRef,
    nowMs?: number,
  ):
    | { readonly ok: true; readonly value: AdoptedCommitment }
    | { readonly ok: false; readonly code: 'disposed' | 'not-found' | 'unauthorized' | 'expired' | 'commitment-stopped'; readonly message: string; readonly retryable: false }
  revokeCommitmentSession(
    commitmentId: Id,
    sessionId: Id,
    reason?: string,
    nowMs?: number,
  ):
    | { readonly ok: true; readonly value: AdoptedCommitment }
    | { readonly ok: false; readonly code: 'disposed' | 'not-found'; readonly message: string; readonly retryable: false }
  stopCommitment(
    commitmentId: Id,
    reason?: string,
    nowMs?: number,
  ):
    | { readonly ok: true; readonly value: AdoptedCommitment }
    | { readonly ok: false; readonly code: 'disposed' | 'not-found'; readonly message: string; readonly retryable: false }
  exportCommitmentState(): CommitmentStateSnapshot
  restoreCommitmentState(snapshot: CommitmentStateSnapshot): void
  recordCommitmentReceipt(input: {
    readonly commitmentId: Id
    readonly status: Exclude<AdoptedCommitmentStatus, 'adopted'>
    readonly receiptId: Id
    readonly evidenceIds?: readonly Id[]
    readonly correlationId?: Id
    readonly nowMs?: number
  }):
    | { readonly ok: true; readonly value: AdoptedCommitment }
    | { readonly ok: false; readonly code: 'disposed' | 'invalid-envelope' | 'commitment-stopped'; readonly message: string; readonly retryable: false }
  listAdoptedCommitments(): readonly AdoptedCommitment[]
  issueSpeechIntent(input: IssueSpeechIntentInput): GuardResult<SpeechIntent>
  getIssuedSpeechIntent(intentId: Id): SpeechIntent | null
  listIssuedSpeechIntents(limit?: number): readonly SpeechIntent[]
  revokeSpeechIntent(intentId: Id, reason?: string): boolean
  validateSpeechIntent(intent: SpeechIntent | null | undefined, nowMs?: number): GuardResult<SpeechIntent>
  recordDispatchLifecycle(input: DispatchLifecycleInput): CausalChainEntry
  recordCausalLink(entry: Omit<CausalChainEntry, 'frameRevision' | 'generation' | 'timestampMs'> & {
    readonly frameRevision?: number
    readonly generation?: number
    readonly timestampMs?: number
  }): CausalChainEntry
  getCausalChain(correlationId: Id): readonly CausalChainEntry[]
  listRecentCausalEntries(limit?: number): readonly CausalChainEntry[]
  submitTemporalPacket(
    packet: TemporalFoldedPacket,
    opts?: {
      readonly resolver?: ArtifactHandleResolver
      readonly modality?: ArtifactModality
      readonly mimeType?: string
      readonly bucketKey?: string
      readonly nowMs?: number
    },
  ): GuardResult<TemporalFoldedPacket>
  listRecentTemporalPackets(limit?: number): readonly TemporalFoldedPacket[]
  listTemporalBucketSummary(): Readonly<Record<string, TemporalBucketSummaryEntry>>
  listTemporalBucketPackets(bucketKey: string, limit?: number): readonly TemporalFoldedPacket[]
  queryAndExpandWorkspaceContext(input?: WorkspaceContextQueryInput): Promise<WorkspaceContextQueryResult>
  activeDrillDown(input?: ActiveDrillDownInput): Promise<ActiveDrillDownResult>
  prefetchForFocus(input?: FocusPrefetchInput): Promise<FocusPrefetchResult>
  getFocusedWorkingContext(input?: { readonly callerTrustDomain?: string; readonly nowMs?: number }): FocusedWorkingContext
  refoldFocusContext(): void
  revokeEvidence(evidenceId: Id, nowMs?: number): void
  /* CF-4: Active attention work-mode modulation, structured stage feedback, user mid-flight intervention & cross-pipeline handoff */
  proposeWorkModeModulation(proposal: WorkModeModulationProposal, nowMs?: number): GuardResult<ActiveWorkModeModulation>
  applyWorkModeModulation(
    proposalId: Id,
    executor?: (mode: string, scope: WorkModeModulationScope) => Promise<{ readonly applied: boolean; readonly detail?: string }> | { readonly applied: boolean; readonly detail?: string },
    nowMs?: number,
  ): Promise<{ readonly ok: boolean; readonly code?: string; readonly modulation?: ActiveWorkModeModulation; readonly receipt: ControlReceipt }>
  expireOrExitWorkModeModulation(
    proposalId: Id,
    reason: string,
    restorer?: (restoreState: Readonly<Record<string, JsonValue>>, scope: WorkModeModulationScope) => Promise<{ readonly applied: boolean; readonly detail?: string }> | { readonly applied: boolean; readonly detail?: string },
    nowMs?: number,
  ): Promise<{ readonly ok: boolean; readonly restored: boolean; readonly reason: string; readonly receipt: ControlReceipt }>
  recordUserOverride(targetId: Id, overrideState: Readonly<Record<string, JsonValue>>, nowMs?: number): number
  submitStageFeedback(feedback: StageFeedbackInput, nowMs?: number): StageFeedbackSubmitResult
  getStageFeedbackHistory(taskId: Id): readonly StageFeedbackInput[]
  applyUserIntervention(input: UserInterventionInput): GuardResult<ActivityInterventionState>
  getActivityInterventionState(activityId: Id): ActivityInterventionState | null
  handoffArtifactBetweenPipelines(input: PipelineHandoffInput): PipelineHandoffResult
  acknowledgePipelineHandoff(
    packetId: Id,
    stage: 'applied' | 'completed',
    nowMs?: number,
  ):
    | { readonly ok: true; readonly value: { readonly packetId: Id; readonly deliveryStage: PipelineHandoffDeliveryStage } }
    | { readonly ok: false; readonly code: 'disposed' | 'not-found'; readonly message: string; readonly retryable: false }
  getPipelineHandoffStage(packetId: Id): PipelineHandoffDeliveryStage | null
  terminatePipelineActivity(pipelineId: Id, status: 'failed' | 'cancelled' | 'expired', nowMs?: number): GuardResult<{ readonly pipelineId: Id; readonly status: string }>
  onTemporalPacket(listener: (packet: TemporalFoldedPacket) => void): () => void
  buildSpotlightProjection(maxBytes?: number): SpotlightProjection
  evaluateProactiveSpeechGate(input: ProactiveSpeechGateInput): ProactiveSpeechGateDecision
  registerParticipant(capabilities: ParticipantCapabilities, listener?: ProjectionListener): GuardResult<() => void>
  submitIntent(envelope: MessageEnvelope<IntentPayload>, nowMs: number): GuardResult<WorkspaceFrame>
  submitActivity(envelope: MessageEnvelope<ActivityPayload>, nowMs: number): GuardResult<WorkspaceFrame>
  submitSituationItem(envelope: MessageEnvelope<SituationItemPayload>, nowMs: number): GuardResult<WorkspaceFrame>
  submitCandidate(envelope: MessageEnvelope<CandidatePayload>, nowMs: number): GuardResult<WorkspaceFrame>
  selectFocus(nowMs: number): GuardResult<{
    readonly frame: WorkspaceFrame
    readonly deliveries: readonly DeliveryRecord[]
  }>
  recordReceipt(receipt: ControlReceipt, nowMs: number): GuardResult<DeliveryRecord>
  requestControl(
    participantId: Id,
    op: CapabilityOp,
    requestMessageId: Id,
    nowMs: number,
  ): GuardResult<ControlReceipt>
  reintegrateResult(
    envelope: MessageEnvelope<ReintegrationPayload>,
    projectionId: Id,
    nowMs: number,
  ): GuardResult<WorkspaceFrame>
  advanceGeneration(nextGeneration: number, nowMs: number): GuardResult<WorkspaceFrame>
  getSpotlight(): WorkspaceSpotlight
  focusSpotlight(input: FocusSpotlightInput): GuardResult<WorkspaceSpotlight>
  evaluateSelfDrivenGoal(input: SelfDrivenGoalDiscoveryInput): Promise<SelfDrivenGoalDecision>
  onSelfDrivenDecision(listener: (decision: SelfDrivenGoalDecision) => void): () => void
  emitExternalChannelReply(envelope: ExternalChannelOutboundEnvelope): ExternalChannelOutboundGuardResult
  onExternalChannelReply(listener: (envelope: ExternalChannelOutboundEnvelope) => void): () => void
  registerArtifactHandle(
    meta: ArtifactHandleMetadata,
    resolver?: ArtifactHandleResolver,
    nowMs?: number,
  ): GuardResult<ArtifactHandleMetadata>
  readArtifactHandle(
    handleId: Id,
    representation?: ArtifactRepresentation,
    nowMs?: number,
    callerTrustDomain?: string,
  ): Promise<ArtifactDereferenceResult>
  listArtifactHandles(
    filter?: { readonly modality?: ArtifactModality; readonly sourceComponentId?: Id; readonly trustDomain?: string },
    nowMs?: number,
  ): readonly ArtifactHandleMetadata[]
  revokeArtifactHandle(handleId: Id, nowMs?: number): boolean
  /* IR-1 (EAW-1): Elastic Attention Window observability, maintenance, recovery & decoupled per-audience projection */
  getAttentionWindowMetrics(nowMs?: number): AttentionWindowMetrics
  maintainAttentionWindow(nowMs?: number): AttentionWindowMetrics
  recoverOversizedState(input: OversizedRecoveryInput, nowMs?: number): OversizedRecoveryResult
  buildAudienceProjection(input: AudienceProjectionInput): AudienceProjectionResult
  deliveries(): readonly DeliveryRecord[]
  rejections(): readonly RejectedRecord[]
  participantCount(): number
  dispose(): void
}

interface RegisteredParticipant {
  readonly capabilities: ParticipantCapabilities
  readonly allowedSet: ReadonlySet<Id>
  readonly listener: ProjectionListener | undefined
  active: boolean
}

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const freezeCopy = <T>(value: T): T => {
  const clone = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (Array.isArray(node)) return Object.freeze(node.map((entry) => clone(entry)))
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(node as Record<string, unknown>)) {
      out[key] = clone((node as Record<string, unknown>)[key])
    }
    return Object.freeze(out)
  }
  return clone(value) as T
}

export function createGlobalWorkspace(options: WorkspaceOptions): GlobalWorkspace {
  const eaw = resolveElasticAttentionWindowConfig({
    attentionWindow: options.attentionWindow,
    explicitLegacyMaxFrameBytes: options.limits?.maxFrameBytes,
    explicitLegacyMaxFocusBytes: options.limits?.maxFocusBytes,
  })
  const limits: OrchestrationLimits = Object.freeze({
    ...ORCHESTRATION_DEFAULT_LIMITS,
    ...options.limits,
    maxFrameBytes: eaw.hardCeilingBytes,
    maxFocusBytes: eaw.burstFocusBytes,
  })
  const principalId = options.principalId
  const personaId = options.personaId ?? null
  let generation = options.initialGeneration ?? 0
  let frameRevision = 0
  let capturedAt = options.nowMs
  let disposed = false
  let broadcasting = false
  let seq = 0

  const MAX_SEEN_MESSAGE_IDS = 4096
  const MAX_REJECTION_LOG = 256
  const MAX_DELIVERY_LOG = 256
  const MAX_COLD_ACTIVITIES = 128
  const MAX_COLD_SITUATIONS = 128
  const MAX_ACTIVITY_EXPIRES = 512
  const MAX_MIN_TASK_REVISIONS = 1024
  const MAX_CONFLICTS = 128
  const MAX_NODE_CLOCKS = 256
  const MAX_ADOPTED_COMMITMENTS = 256
  const MAX_REVOKED_SPEECH_INTENTS = 1024
  const MAX_LINEAGE_TRACKERS = 512
  const MAX_EVIDENCE_TRACKERS = 1024
  const MAX_AUX_TRACKERS = 256
  const TERMINAL_ACTIVITY_STATUSES = new Set(['completed', 'cancelled', 'failed', 'stopped', 'done', 'closed'])

  const pruneMapToMax = <K, V>(map: Map<K, V>, max: number): void => {
    while (map.size > max) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  const pruneSetToMax = <T>(set: Set<T>, max: number): void => {
    while (set.size > max) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      set.delete(oldest)
    }
  }
  const setPipelineHandoffStage = (packetId: Id, stage: PipelineHandoffDeliveryStage): void => {
    pipelineHandoffStages.delete(packetId)
    pipelineHandoffStages.set(packetId, stage)
    pruneMapToMax(pipelineHandoffStages, MAX_AUX_TRACKERS)
  }

  let effectiveTargetBytes = eaw.softTargetBytes
  let lastHighDemandAt = options.nowMs
  let lastResizeReason = 'initial-soft-target'
  let lastCapacityRejection: { readonly code: string; readonly frameRevision: number; readonly recordedAt: number } | null = null
  let lastEvictionCounts: AttentionEvictionCounts = Object.freeze({
    expiredRemoved: 0,
    completedActivitiesDemoted: 0,
    supersededIntentsDemoted: 0,
    situationsDemoted: 0,
    candidatesEvicted: 0,
    summariesCompacted: 0,
    focusRefolded: 0,
  })
  const coldActivities = new Map<Id, WorkspaceActivitySummary>()
  const coldSituations = new Map<Id, SituationItem>()
  const activityExpiresAt = new Map<Id, number>()

  const seenMessageIds = new Set<Id>()
  const minTaskRevisions = new Map<Id, number>()
  const participants = new Map<Id, RegisteredParticipant>()
  const intents = new Map<Id, WorkspaceIntent>()
  let lastIntentMutationFrameRevision = 0
  const activities = new Map<Id, WorkspaceActivitySummary>()
  const situation = new Map<Id, SituationItem>()
  const candidates = new Map<Id, WorkspaceCandidate>()
  const conflicts = new Map<Id, WorkspaceConflict>()
  let focus: readonly WorkspaceCandidate[] = []
  let peripheral: readonly PeripheralSummary[] = []
  const spotlightHoldMs =
    typeof options.spotlightHoldMs === 'number' && Number.isFinite(options.spotlightHoldMs) && options.spotlightHoldMs >= 0
      ? Math.floor(options.spotlightHoldMs)
      : 4_000
  const spotlightShiftMargin =
    typeof options.spotlightShiftMargin === 'number' && Number.isFinite(options.spotlightShiftMargin) && options.spotlightShiftMargin >= 0
      ? options.spotlightShiftMargin
      : 15
  const MAX_SPOTLIGHT_SHIFTS = 6
  const spotlightHistory: SpotlightShiftRecord[] = []
  let spotlight: WorkspaceSpotlight = freezeCopy({
    targetId: null,
    targetKind: 'none',
    sessionId: null,
    candidateId: null,
    label: '',
    salienceScore: 0,
    acquiredAt: options.nowMs,
    holdUntil: options.nowMs,
    shiftCount: 0,
    recentShifts: [],
  })
  const selfDrivenListeners = new Set<(decision: SelfDrivenGoalDecision) => void>()
  const externalChannelListeners = new Set<(env: ExternalChannelOutboundEnvelope) => void>()
  const temporalPacketListeners = new Set<(packet: TemporalFoldedPacket) => void>()
  const recentTemporalPackets: TemporalFoldedPacket[] = []
  const temporalBuckets = new Map<string, TemporalFoldedPacket[]>()
  const lastObservedAtByNode = new Map<string, number>()
  const lastMonoClockByNode = new Map<string, number>()
  const adoptedCommitments = new Map<Id, AdoptedCommitment>()
  const stoppedCommitmentIds = new Set<Id>()
  const revokedGrantIdsGlobal = new Set<Id>()
  const issuedSpeechIntents = new Map<Id, SpeechIntent>()
  const revokedSpeechIntentIds = new Set<Id>()
  const causalChainLog: CausalChainEntry[] = []
  const MAX_CAUSAL_CHAIN_ENTRIES = 500
  let speechIntentSeq = 0
  let admissionBlocked = false
  const MAX_TEMPORAL_PACKETS = 64
  const MAX_TEMPORAL_PACKETS_PER_BUCKET = 32
  const MAX_TEMPORAL_BUCKETS = 64
  const lineageRunCounts = new Map<Id, number>()
  const decisionLineageMap = new Map<Id, { readonly rootLineageId: Id; readonly depth: number }>()
  const lastEvidenceDigestByLineage = new Map<Id, string>()
  const evidenceVersions = new Map<Id, number>()
  const revokedEvidenceIds = new Set<Id>()
  /* CF-3: Focus-linked L1 auto-expand temporary cache & in-flight deduplication (auto-refolded on focusEpoch change/revocation) */
  let focusEpoch = 1
  const focusedL1ByDomain = new Map<string, FocusedL1ExpandedItem[]>()
  const inFlightFocusReads = new Map<string, Promise<ArtifactDereferenceResult>>()
  const refoldTempFocusCache = (): void => {
    focusedL1ByDomain.clear()
  }
  /* CF-4: Work-mode modulations, user override epochs, structured stage feedback, intervention states & terminated pipelines */
  const workModeModulations = new Map<Id, ActiveWorkModeModulation>()
  const userOverrideEpochByTarget = new Map<Id, number>()
  const stageFeedbackByTask = new Map<Id, StageFeedbackInput[]>()
  const seenFailureEvidenceByKey = new Map<string, Set<Id>>()
  const interventionByActivity = new Map<Id, ActivityInterventionState>()
  const terminatedPipelines = new Map<Id, { readonly status: 'failed' | 'cancelled' | 'expired'; readonly terminatedAt: number }>()
  const pipelineHandoffStages = new Map<Id, PipelineHandoffDeliveryStage>()

  const readMonotonicMs = (): number => {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
    if (typeof process !== 'undefined' && typeof process.hrtime?.bigint === 'function') {
      return Number(process.hrtime.bigint() / 1_000_000n)
    }
    return Date.now()
  }

  const pushCausalEntry = (
    entry: Omit<CausalChainEntry, 'frameRevision' | 'generation' | 'timestampMs'> & {
      readonly frameRevision?: number
      readonly generation?: number
      readonly timestampMs?: number
    },
  ): CausalChainEntry => {
    const rec: CausalChainEntry = freezeCopy({
      messageId: String(entry.messageId || `msg-${Date.now()}`).trim(),
      causationId: entry.causationId ?? null,
      correlationId: String(entry.correlationId || 'corr-default').trim(),
      ...(entry.lineageId ? { lineageId: entry.lineageId } : {}),
      stage: String(entry.stage || 'event').trim(),
      frameRevision: typeof entry.frameRevision === 'number' ? entry.frameRevision : frameRevision,
      generation: typeof entry.generation === 'number' ? entry.generation : generation,
      timestampMs: typeof entry.timestampMs === 'number' ? entry.timestampMs : Date.now(),
      ...(entry.dataPurpose ? { dataPurpose: entry.dataPurpose } : {}),
      ...(Array.isArray(entry.receipts) ? { receipts: entry.receipts } : {}),
    })
    causalChainLog.push(rec)
    while (causalChainLog.length > MAX_CAUSAL_CHAIN_ENTRIES) causalChainLog.shift()
    return rec
  }

  const isLocalTrustedDomain = (td: string): boolean => {
    const norm = td.trim().toLowerCase()
    return norm === 'local-private' || norm === 'local-foreground' || norm === 'local-trusted'
  }

  const resolveTemporalBucketKey = (rawNodeId: string, explicitBucketKey?: string): string => {
    if (typeof explicitBucketKey === 'string' && explicitBucketKey.trim().length > 0) {
      return explicitBucketKey.trim().slice(0, 64)
    }
    const raw = String(rawNodeId || '').trim()
    if (!raw) return 'general'
    const lower = raw.toLowerCase()
    const chColon = /^channel:([a-z0-9._-]+)$/i.exec(raw)
    if (chColon) return `channel:${chColon[1]!.toLowerCase().slice(0, 48)}`
    const chDash = /^(?:shared-)?channel-([a-z0-9._-]+)$/i.exec(raw)
    if (chDash) return `channel:${chDash[1]!.toLowerCase().slice(0, 48)}`
    const relayMatch = /^(?:dsh-agent-)?(?:relay|inbound|ext)[-:_.]([a-z0-9._-]+)$/i.exec(raw)
    if (relayMatch) return `channel:${relayMatch[1]!.toLowerCase().slice(0, 48)}`
    const suffixRelay = /^(?:shared-|dsh-agent-)?([a-z0-9._-]+)-(?:inbound-)?relay$/i.exec(raw)
    if (suffixRelay) return `channel:${suffixRelay[1]!.toLowerCase().slice(0, 48)}`
    if (/^(?:vision|camera|screen|sensory|node\.visual|media)/i.test(lower)) return 'vision'
    if (/^(?:worker:|dsh-worker|dsh-work-bridge|session:|subagent)/i.test(lower)) return 'worker'
    if (/^(?:user-input|human|studio-turn)/i.test(lower)) return 'user'
    if (/^(?:topo|topology:|cap\.|amadeus\.cognition)/i.test(lower)) return 'topology'
    return lower.replace(/[^a-z0-9:._-]/g, '-').slice(0, 64) || 'general'
  }

  const pushIntoTemporalBucket = (bucketKey: string, pkt: TemporalFoldedPacket): void => {
    let arr = temporalBuckets.get(bucketKey)
    if (!arr) {
      if (temporalBuckets.size >= MAX_TEMPORAL_BUCKETS) {
        let oldestKey: string | null = null
        let oldestTs = Infinity
        for (const [k, list] of temporalBuckets.entries()) {
          const lastTs = list[list.length - 1]?.temporal.observedAt ?? 0
          if (lastTs < oldestTs) {
            oldestTs = lastTs
            oldestKey = k
          }
        }
        if (oldestKey) temporalBuckets.delete(oldestKey)
      }
      arr = []
      temporalBuckets.set(bucketKey, arr)
    }
    arr.push(pkt)
    while (arr.length > MAX_TEMPORAL_PACKETS_PER_BUCKET) arr.shift()
  }

  const buildTemporalBucketSummary = (): Readonly<Record<string, TemporalBucketSummaryEntry>> => {
    const out: Record<string, TemporalBucketSummaryEntry> = {}
    for (const [key, list] of temporalBuckets.entries()) {
      if (list.length === 0) continue
      const latest = list[list.length - 1]!
      out[key] = Object.freeze({
        count: list.length,
        latestObservedAt: latest.temporal.observedAt,
        latestDeltaMs: latest.temporal.deltaMs,
        latestSummary: latest.folded.summary.slice(0, 140),
        ...(latest.expandRef?.handleId ? { latestHandleId: latest.expandRef.handleId } : {}),
      })
    }
    return Object.freeze(out)
  }

  const extractQueryTokens = (raw: string): readonly string[] => {
    const clean = String(raw || '').trim().toLowerCase()
    if (!clean) return []
    const tokens = new Set<string>()
    for (const m of clean.matchAll(/[a-z0-9]+(?:[-_.:][a-z0-9]+)*/g)) {
      const tok = m[0]
      if (tok.length >= 2) {
        tokens.add(tok)
        for (const part of tok.split(/[-_.:]+/)) {
          if (part.length >= 2) tokens.add(part)
        }
      }
    }
    for (const m of clean.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
      const seg = m[0]
      if (seg.length <= 6) tokens.add(seg)
      for (let i = 0; i < seg.length - 1; i += 1) {
        tokens.add(seg.slice(i, i + 2))
      }
    }
    return [...tokens]
  }
  let spotlightShiftSeq = 0
  let selfDrivenSeq = 0
  const deliveryByProjection = new Map<Id, DeliveryRecord>()
  const rejectionLog: RejectedRecord[] = []
  const MAX_HANDLES_PER_BUCKET = 64
  const MAX_ARTIFACT_BUCKETS = 32
  const MAX_PROJECTED_PER_BUCKET = 2
  const MAX_PROJECTED_HANDLES_TOTAL = 8
  const ARTIFACT_MODALITIES: ReadonlySet<string> = new Set(['image', 'audio', 'video', 'file', 'text'])
  const ARTIFACT_REPS: ReadonlySet<string> = new Set(['raw', 'compressed', 'derived'])
  const SECRET_KEY_RE = /(?:api[_-]?key|secret|password|passwd|private[_-]?key|bearer|authorization|access[_-]?token|refresh[_-]?token|cookie)/i
  const INLINE_RAW_BINARY_RE = /^data:(?:image|audio|video|application)\/[^;]+;base64,/i
  const artifactHandles = new Map<
    Id,
    { readonly bucketKey: string; readonly channel: string; readonly meta: ArtifactHandleMetadata; readonly resolver?: ArtifactHandleResolver }
  >()
  const artifactBuckets = new Map<string, Id[]>()

  const normalizeArtifactChannel = (meta: Pick<ArtifactHandleMetadata, 'sourceComponentId' | 'modality' | 'targetBinding'>): string => {
    const tb =
      meta.targetBinding && typeof meta.targetBinding === 'object' && !Array.isArray(meta.targetBinding)
        ? (meta.targetBinding as Record<string, unknown>)
        : null
    const raw =
      (typeof tb?.['channel'] === 'string' && tb['channel'].trim()) ||
      (typeof tb?.['source'] === 'string' && tb['source'].trim()) ||
      (typeof tb?.['stream'] === 'string' && tb['stream'].trim()) ||
      meta.modality
    const norm = String(raw).trim().toLowerCase()
    if (norm === 'video' || norm === 'cam' || norm === 'webcam') return 'camera'
    if (norm === 'file' && meta.sourceComponentId === 'node.visual.streams') return 'upload'
    if (norm === 'window' || norm === 'region' || norm === 'desktop') return 'screen'
    return norm || meta.modality
  }

  const resolveArtifactBucketKey = (meta: Pick<ArtifactHandleMetadata, 'sourceComponentId' | 'modality' | 'targetBinding'>): {
    readonly bucketKey: string
    readonly channel: string
  } => {
    const channel = normalizeArtifactChannel(meta)
    return { bucketKey: `${meta.sourceComponentId}::${channel}`, channel }
  }

  const removeHandleInternal = (handleId: Id): boolean => {
    const existing = artifactHandles.get(handleId)
    if (!existing) return false
    artifactHandles.delete(handleId)
    const bucket = artifactBuckets.get(existing.bucketKey)
    if (bucket) {
      const idx = bucket.indexOf(handleId)
      if (idx >= 0) bucket.splice(idx, 1)
      if (bucket.length === 0) artifactBuckets.delete(existing.bucketKey)
    }
    return true
  }

  const pruneExpiredHandles = (nowMs: number): void => {
    for (const [id, entry] of [...artifactHandles.entries()]) {
      if (entry.meta.expiresAt <= nowMs) removeHandleInternal(id)
    }
  }

  const buildProjectedArtifactHandles = (): readonly ArtifactHandleMetadata[] => {
    const picked: ArtifactHandleMetadata[] = []
    for (const ids of artifactBuckets.values()) {
      const slice = ids.slice(-MAX_PROJECTED_PER_BUCKET)
      for (let i = slice.length - 1; i >= 0; i -= 1) {
        const entry = artifactHandles.get(slice[i]!)
        if (!entry) continue
        const m = entry.meta
        picked.push(
          m.summary.length > 140
            ? { ...m, summary: m.summary.slice(0, 140) }
            : m,
        )
      }
    }
    picked.sort((a, b) => b.capturedAt - a.capturedAt || (a.handleId < b.handleId ? -1 : a.handleId > b.handleId ? 1 : 0))
    return picked.slice(0, MAX_PROJECTED_HANDLES_TOTAL)
  }

  const containsCredentialOrBinaryInHandle = (value: unknown, depth = 0): boolean => {
    if (depth > 6 || value === null || value === undefined) return false
    if (typeof value === 'string') {
      return INLINE_RAW_BINARY_RE.test(value) || value.length > 2048
    }
    if (typeof value !== 'object') return false
    if (Array.isArray(value)) return value.some((v) => containsCredentialOrBinaryInHandle(v, depth + 1))
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'secret' && v === true) return true
      if (SECRET_KEY_RE.test(k)) return true
      if (k === 'dataBase64' || k === 'rawBytes' || k === 'imageDataUrl' || k === 'imageBase64') return true
      if (containsCredentialOrBinaryInHandle(v, depth + 1)) return true
    }
    return false
  }

  const extractSessionIdFromCandidate = (cand: WorkspaceCandidate): Id | null => {
    if (cand.participantId.startsWith('session:')) return cand.participantId.slice('session:'.length).trim() || null
    if (cand.participantId.startsWith('dsh-session:')) return cand.participantId.slice('dsh-session:'.length).trim() || null
    if (cand.detailRef && cand.detailRef.startsWith('session:')) return cand.detailRef.slice('session:'.length).trim() || null
    if (cand.taskId && cand.taskId.startsWith('sess')) return cand.taskId
    return null
  }

  const commitSpotlightTransition = (params: {
    readonly targetId: Id
    readonly targetKind: SpotlightTargetKind
    readonly sessionId: Id | null
    readonly candidateId: Id | null
    readonly label: string
    readonly salienceScore: number
    readonly reason: string
    readonly holdMs: number
    readonly nowMs: number
  }): WorkspaceSpotlight => {
    const prevTargetId = spotlight.targetId
    const changed = prevTargetId !== params.targetId || spotlight.sessionId !== params.sessionId
    if (changed) {
      focusEpoch += 1
      refoldTempFocusCache()
      spotlightShiftSeq += 1
      spotlightHistory.push(
        freezeCopy({
          shiftId: `spot-${params.nowMs}-${spotlightShiftSeq}`,
          fromTargetId: prevTargetId,
          toTargetId: params.targetId,
          toSessionId: params.sessionId,
          reason: params.reason.slice(0, 120),
          salienceScore: params.salienceScore,
          frameRevision,
          shiftedAt: params.nowMs,
        }),
      )
      while (spotlightHistory.length > MAX_SPOTLIGHT_SHIFTS) spotlightHistory.shift()
    }
    spotlight = freezeCopy({
      targetId: params.targetId,
      targetKind: params.targetKind,
      sessionId: params.sessionId,
      candidateId: params.candidateId,
      label: params.label.slice(0, 120),
      salienceScore: params.salienceScore,
      acquiredAt: changed ? params.nowMs : spotlight.acquiredAt,
      holdUntil: params.nowMs + Math.max(0, params.holdMs),
      shiftCount: changed ? spotlight.shiftCount + 1 : spotlight.shiftCount,
      recentShifts: [...spotlightHistory],
    })
    if (changed && params.targetId && !disposed) {
      const targetAtShift = params.targetId
      const epochAtShift = focusEpoch
      queueMicrotask(() => {
        if (!disposed && focusEpoch === epochAtShift && spotlight.targetId === targetAtShift) {
          void workspace.prefetchForFocus({ callerTrustDomain: 'local-foreground', nowMs: params.nowMs }).catch(() => {})
        }
      })
    }
    return spotlight
  }

  const buildRawFrame = (revOverride?: number, capturedAtOverride?: number): WorkspaceFrame => {
    const baseFrame = {
      frameRevision: revOverride ?? frameRevision,
      principalId,
      personaId,
      generation,
      capturedAt: capturedAtOverride ?? capturedAt,
      intents: [...intents.values()],
      activities: [...activities.values()],
      situation: [...situation.values()],
      candidates: [...candidates.values()],
      conflicts: [...conflicts.values()],
      focus: [...focus],
      peripheral: [...peripheral],
    }
    const withSpotlight = spotlight.targetId !== null ? { ...baseFrame, spotlight } : baseFrame
    let projectedHandles = buildProjectedArtifactHandles()
    while (projectedHandles.length > 0) {
      const candidate = { ...withSpotlight, artifactHandles: projectedHandles }
      if (utf8ByteLength(candidate) <= limits.maxFrameBytes) {
        return candidate as WorkspaceFrame
      }
      projectedHandles = projectedHandles.slice(0, Math.max(0, projectedHandles.length - 1))
    }
    if (utf8ByteLength(withSpotlight) <= limits.maxFrameBytes) {
      return withSpotlight as WorkspaceFrame
    }
    return baseFrame as WorkspaceFrame
  }

  const buildFrame = (): WorkspaceFrame => freezeCopy(buildRawFrame())

  const recordRejection = (
    messageId: Id | null,
    participantId: Id | null,
    code: string,
    reason: string,
    nowMs: number,
  ): void => {
    rejectionLog.push(Object.freeze({ messageId, participantId, code, reason, recordedAt: nowMs }))
    while (rejectionLog.length > MAX_REJECTION_LOG) rejectionLog.shift()
    if (code === 'payload-too-large' || code === 'busy') {
      lastCapacityRejection = Object.freeze({ code, frameRevision, recordedAt: nowMs })
    }
  }

  const pushColdActivity = (act: WorkspaceActivitySummary): void => {
    coldActivities.delete(act.activityId)
    coldActivities.set(act.activityId, act)
    while (coldActivities.size > MAX_COLD_ACTIVITIES) {
      const oldest = coldActivities.keys().next().value
      if (oldest === undefined) break
      coldActivities.delete(oldest)
    }
  }

  const pushColdSituation = (item: SituationItem): void => {
    coldSituations.delete(item.itemId)
    coldSituations.set(item.itemId, item)
    while (coldSituations.size > MAX_COLD_SITUATIONS) {
      const oldest = coldSituations.keys().next().value
      if (oldest === undefined) break
      coldSituations.delete(oldest)
    }
  }

  const computeEffectiveTargetBytes = (nowMs: number): number => {
    let liveActiveActivities = 0
    for (const a of activities.values()) {
      const exp = activityExpiresAt.get(a.activityId)
      if (exp !== undefined && exp <= nowMs) continue
      if (!TERMINAL_ACTIVITY_STATUSES.has(String(a.status || '').toLowerCase())) liveActiveActivities += 1
    }
    let openCommitments = 0
    for (const c of adoptedCommitments.values()) {
      if (c.status === 'adopted' || c.status === 'assignment-started') openCommitments += 1
    }
    let activeIntentsCount = 0
    for (const it of intents.values()) {
      if (it.status === 'active') activeIntentsCount += 1
    }
    let openConflicts = 0
    for (const cf of conflicts.values()) {
      if (!cf.resolved) openConflicts += 1
    }
    const spotlightNeed = spotlight.targetId !== null ? 2048 : 0
    const focusedL1Count = [...focusedL1ByDomain.values()].reduce((acc, arr) => acc + arr.length, 0)
    /* Dynamic growth strictly from live active work, commitments, conflicts, and focus (NEVER completed history or runtime!) */
    const liveDemandBonus =
      Math.max(0, liveActiveActivities - 2) * 1800 +
      openCommitments * 1024 +
      activeIntentsCount * 768 +
      openConflicts * 1024 +
      spotlightNeed +
      focusedL1Count * 1024
    const desired = Math.min(eaw.burstMaxBytes, Math.max(eaw.softTargetBytes, eaw.softTargetBytes + liveDemandBonus))
    if (desired > effectiveTargetBytes) {
      effectiveTargetBytes = desired
      lastHighDemandAt = nowMs
      lastResizeReason = `expand-live-demand(act=${liveActiveActivities},cmt=${openCommitments})`
    } else if (desired < effectiveTargetBytes) {
      if (nowMs - lastHighDemandAt >= eaw.shrinkGraceMs) {
        effectiveTargetBytes = desired
        lastResizeReason = 'shrink-after-grace'
      }
    } else if (desired === eaw.softTargetBytes && effectiveTargetBytes === eaw.softTargetBytes && lastResizeReason !== 'shrink-after-grace') {
      lastResizeReason = 'steady-soft-target'
    }
    return effectiveTargetBytes
  }

  const computeEffectiveFocusBytes = (nowMs: number): number => {
    const target = computeEffectiveTargetBytes(nowMs)
    return target > eaw.softTargetBytes ? eaw.burstFocusBytes : eaw.softFocusBytes
  }

  const sumEvictionCounts = (a: AttentionEvictionCounts, b: AttentionEvictionCounts): AttentionEvictionCounts =>
    Object.freeze({
      expiredRemoved: a.expiredRemoved + b.expiredRemoved,
      completedActivitiesDemoted: a.completedActivitiesDemoted + b.completedActivitiesDemoted,
      supersededIntentsDemoted: a.supersededIntentsDemoted + b.supersededIntentsDemoted,
      situationsDemoted: a.situationsDemoted + b.situationsDemoted,
      candidatesEvicted: a.candidatesEvicted + b.candidatesEvicted,
      summariesCompacted: a.summariesCompacted + b.summariesCompacted,
      focusRefolded: a.focusRefolded + b.focusRefolded,
    })

  const rebuildConflictsFromSituation = (nowMs: number): void => {
    const byKey = new Map<string, Id[]>()
    for (const item of situation.values()) {
      if (item.conflictKey !== null && item.status === 'active') {
        const arr = byKey.get(item.conflictKey) ?? []
        arr.push(item.itemId)
        byKey.set(item.conflictKey, arr)
      }
    }
    for (const [conflictKey, matchingIds] of byKey.entries()) {
      if (matchingIds.length >= 2) {
        matchingIds.sort(compareStr)
        const conflictId = 'conflict-' + conflictKey
        const existing = conflicts.get(conflictId)
        conflicts.set(conflictId, {
          conflictId,
          conflictKey,
          itemIds: matchingIds,
          recordedAt: existing?.recordedAt ?? nowMs,
          resolved: false,
        })
      }
    }
    if (conflicts.size > MAX_CONFLICTS) {
      for (const [cid, cf] of [...conflicts.entries()]) {
        if (conflicts.size <= MAX_CONFLICTS) break
        if (cf.resolved) conflicts.delete(cid)
      }
      pruneMapToMax(conflicts, MAX_CONFLICTS)
    }
  }

  const reclaimLifecycleForBudget = (
    targetBytes: number,
    nowMs: number,
    protectedKeys: {
      readonly activityId?: Id | null
      readonly intentId?: Id | null
      readonly situationId?: Id | null
      readonly candidateId?: Id | null
    } = {},
  ): AttentionEvictionCounts => {
    let expiredRemoved = 0
    let completedActivitiesDemoted = 0
    let supersededIntentsDemoted = 0
    let situationsDemoted = 0
    let candidatesEvicted = 0
    let summariesCompacted = 0
    let focusRefolded = 0

    const conflictItemIds = new Set<Id>()
    for (const cf of conflicts.values()) {
      if (!cf.resolved) {
        for (const id of cf.itemIds) conflictItemIds.add(id)
      }
    }

    const frameFits = (): boolean => utf8ByteLength(buildRawFrame()) <= targetBytes

    /* Tier 1: Expired, revoked, or removed items (including expired TemporalPacket activities!) */
    for (const [aid, act] of [...activities.entries()]) {
      if (aid === protectedKeys.activityId) continue
      const exp = activityExpiresAt.get(aid)
      if (exp !== undefined && exp <= nowMs) {
        activities.delete(aid)
        activityExpiresAt.delete(aid)
        pushColdActivity(act)
        expiredRemoved += 1
      }
    }
    for (const [id, item] of [...situation.entries()]) {
      if (id === protectedKeys.situationId || conflictItemIds.has(id)) continue
      if (item.status === 'removed' || item.validUntil <= nowMs || revokedEvidenceIds.has(id)) {
        situation.delete(id)
        expiredRemoved += 1
      }
    }
    for (const [id, cand] of [...candidates.entries()]) {
      if (id === protectedKeys.candidateId) continue
      if (cand.expiresAt <= nowMs) {
        candidates.delete(id)
        expiredRemoved += 1
      }
    }
    if (focus.length > 0) {
      const keptFocus = focus.filter((c) => c.expiresAt > nowMs)
      if (keptFocus.length < focus.length) {
        expiredRemoved += focus.length - keptFocus.length
        focus = keptFocus
      }
    }

    /* Tier 2: Demote terminal activities & non-active intents out of hot frame into bounded cold index */
    const terminalActs = [...activities.values()]
      .filter((a) => TERMINAL_ACTIVITY_STATUSES.has(String(a.status || '').toLowerCase()) && a.activityId !== protectedKeys.activityId)
      .sort((a, b) => a.updatedAt - b.updatedAt)
    for (const a of terminalActs) {
      if (frameFits() && activities.size <= 16) break
      activities.delete(a.activityId)
      activityExpiresAt.delete(a.activityId)
      pushColdActivity(a)
      completedActivitiesDemoted += 1
    }
    const staleIntents = [...intents.values()]
      .filter((it) => it.status !== 'active' && it.intentId !== protectedKeys.intentId)
      .sort((a, b) => a.updatedAt - b.updatedAt)
    for (const it of staleIntents) {
      if (frameFits() && intents.size <= 8) break
      intents.delete(it.intentId)
      supersededIntentsDemoted += 1
    }

    /* Tier 3 & 4: Refold out-of-focus details & trim spotlight shift history if still over target */
    if (!frameFits()) {
      if (focusedL1ByDomain.size > 0) {
        refoldTempFocusCache()
        focusRefolded += 1
      }
      if (spotlightHistory.length > 3) {
        spotlightHistory.splice(0, spotlightHistory.length - 3)
        spotlight = freezeCopy({ ...spotlight, recentShifts: [...spotlightHistory] })
      }
    }

    /* Tier 5: Evict lowest-priority / oldest non-focused candidates, peripheral, and non-conflict situations */
    if (!frameFits() && peripheral.length > 0) {
      candidatesEvicted += peripheral.length
      peripheral = []
    }
    if (!frameFits() && candidates.size > 0) {
      const focusIds = new Set(focus.map((f) => f.candidateId))
      const evictableCands = [...candidates.values()]
        .filter((c) => c.candidateId !== protectedKeys.candidateId && !focusIds.has(c.candidateId))
        .sort((a, b) => a.priority - b.priority || a.occurredAt - b.occurredAt)
      for (const c of evictableCands) {
        if (frameFits()) break
        candidates.delete(c.candidateId)
        candidatesEvicted += 1
      }
    }
    if (!frameFits() || situation.size > 48) {
      const evictableSits = [...situation.values()]
        .filter((s) => s.itemId !== protectedKeys.situationId && !conflictItemIds.has(s.itemId))
        .sort((a, b) => a.attentionCount - b.attentionCount || a.recordedAt - b.recordedAt)
      for (const s of evictableSits) {
        if (frameFits() && situation.size <= 48) break
        situation.delete(s.itemId)
        pushColdSituation(s)
        situationsDemoted += 1
      }
    }

    /* Tier 6: Compact overly long summaries on non-protected hot records to concise status + pointer */
    if (!frameFits()) {
      for (const [aid, a] of activities.entries()) {
        if (aid === protectedKeys.activityId) continue
        if (a.summary.length > 96) {
          activities.set(aid, { ...a, summary: `${a.summary.slice(0, 88)}…` })
          summariesCompacted += 1
          if (frameFits()) break
        }
      }
    }
    if (!frameFits()) {
      for (const [sid, s] of situation.entries()) {
        if (sid === protectedKeys.situationId || conflictItemIds.has(sid)) continue
        if (s.subject.length > 72) {
          situation.set(sid, { ...s, subject: `${s.subject.slice(0, 64)}…` })
          summariesCompacted += 1
          if (frameFits()) break
        }
      }
    }

    /* Tier 7: Extreme pressure — demote oldest non-spotlight, non-protected activities (incl. just-completed terminal if still tight) */
    if (!frameFits() || activities.size > 40) {
      const evictableActs = [...activities.values()]
        .filter((a) => a.activityId !== protectedKeys.activityId && a.activityId !== spotlight.targetId)
        .sort((a, b) => {
          const aTerm = TERMINAL_ACTIVITY_STATUSES.has(String(a.status || '').toLowerCase()) ? 0 : 1
          const bTerm = TERMINAL_ACTIVITY_STATUSES.has(String(b.status || '').toLowerCase()) ? 0 : 1
          if (aTerm !== bTerm) return aTerm - bTerm
          return a.updatedAt - b.updatedAt
        })
      for (const a of evictableActs) {
        if (frameFits() && activities.size <= 40) break
        activities.delete(a.activityId)
        activityExpiresAt.delete(a.activityId)
        pushColdActivity(a)
        completedActivitiesDemoted += 1
      }
    }
    /* Terminal/removal progress guarantees at ceiling: demote newly completed terminal activity, non-active intent, or removed situation */
    if (!frameFits() && protectedKeys.activityId) {
      const pAct = activities.get(protectedKeys.activityId)
      if (pAct && TERMINAL_ACTIVITY_STATUSES.has(String(pAct.status || '').toLowerCase())) {
        activities.delete(pAct.activityId)
        activityExpiresAt.delete(pAct.activityId)
        pushColdActivity(pAct)
        completedActivitiesDemoted += 1
      }
    }
    if (!frameFits() && protectedKeys.intentId) {
      const pIntent = intents.get(protectedKeys.intentId)
      if (pIntent && pIntent.status !== 'active') {
        intents.delete(pIntent.intentId)
        supersededIntentsDemoted += 1
      }
    }
    if (!frameFits() && protectedKeys.situationId) {
      const pSit = situation.get(protectedKeys.situationId)
      if (pSit && pSit.status === 'removed') {
        situation.delete(pSit.itemId)
        expiredRemoved += 1
      }
    }

    const counts: AttentionEvictionCounts = Object.freeze({
      expiredRemoved,
      completedActivitiesDemoted,
      supersededIntentsDemoted,
      situationsDemoted,
      candidatesEvicted,
      summariesCompacted,
      focusRefolded,
    })
    lastEvictionCounts = counts
    return counts
  }

  const commitWithElasticBudget = (params: {
    readonly nowMs: number
    readonly messageId: Id
    readonly participantId: Id
    readonly isCritical: boolean
    readonly protectedKeys?: {
      readonly activityId?: Id | null
      readonly intentId?: Id | null
      readonly situationId?: Id | null
      readonly candidateId?: Id | null
    }
    readonly mutate: () => void
  }): GuardResult<WorkspaceFrame> => {
    /* Snapshot hot collections touched by mutate(); lazily snapshot cold/focus/telemetry ONLY if reclamation runs! */
    const snapIntents = new Map(intents)
    const snapActivities = new Map(activities)
    const snapSituation = new Map(situation)
    const snapCandidates = new Map(candidates)
    const snapConflicts = new Map(conflicts)
    const snapActivityExpiresAt = new Map(activityExpiresAt)
    const snapFocus = focus
    const snapPeripheral = peripheral
    const snapSpotlight = spotlight
    const snapEffectiveTargetBytes = effectiveTargetBytes
    const snapLastHighDemandAt = lastHighDemandAt
    const snapLastResizeReason = lastResizeReason

    let snapColdActivities: Map<Id, WorkspaceActivitySummary> | null = null
    let snapColdSituations: Map<Id, SituationItem> | null = null
    let snapFocusedL1: Map<string, FocusedL1ExpandedItem[]> | null = null
    let snapSpotlightHistory: SpotlightShiftRecord[] | null = null
    let snapLastEvictionCounts: AttentionEvictionCounts | null = null

    const captureReclaimSnapshotOnce = (): void => {
      if (snapColdActivities !== null) return
      snapColdActivities = new Map(coldActivities)
      snapColdSituations = new Map(coldSituations)
      snapFocusedL1 = new Map<string, FocusedL1ExpandedItem[]>()
      for (const [k, v] of focusedL1ByDomain.entries()) snapFocusedL1.set(k, [...v])
      snapSpotlightHistory = [...spotlightHistory]
      snapLastEvictionCounts = lastEvictionCounts
    }

    const restoreSnapshot = (): void => {
      intents.clear()
      for (const [k, v] of snapIntents) intents.set(k, v)
      activities.clear()
      for (const [k, v] of snapActivities) activities.set(k, v)
      situation.clear()
      for (const [k, v] of snapSituation) situation.set(k, v)
      candidates.clear()
      for (const [k, v] of snapCandidates) candidates.set(k, v)
      conflicts.clear()
      for (const [k, v] of snapConflicts) conflicts.set(k, v)
      activityExpiresAt.clear()
      for (const [k, v] of snapActivityExpiresAt) activityExpiresAt.set(k, v)
      if (snapColdActivities !== null) {
        coldActivities.clear()
        for (const [k, v] of snapColdActivities) coldActivities.set(k, v)
      }
      if (snapColdSituations !== null) {
        coldSituations.clear()
        for (const [k, v] of snapColdSituations) coldSituations.set(k, v)
      }
      if (snapFocusedL1 !== null) {
        focusedL1ByDomain.clear()
        for (const [k, v] of snapFocusedL1) focusedL1ByDomain.set(k, v)
      }
      if (snapSpotlightHistory !== null) {
        spotlightHistory.length = 0
        for (const s of snapSpotlightHistory) spotlightHistory.push(s)
      }
      if (snapLastEvictionCounts !== null) {
        lastEvictionCounts = snapLastEvictionCounts
      }
      focus = snapFocus
      peripheral = snapPeripheral
      spotlight = snapSpotlight
      effectiveTargetBytes = snapEffectiveTargetBytes
      lastHighDemandAt = snapLastHighDemandAt
      lastResizeReason = snapLastResizeReason
    }

    params.mutate()
    const targetBytes = computeEffectiveTargetBytes(params.nowMs)
    const criticalReserve = Math.floor(eaw.hardCeilingBytes * eaw.criticalReserveRatio)
    const ordinaryCeiling =
      eaw.hardCeilingBytes > eaw.burstMaxBytes
        ? Math.min(eaw.burstMaxBytes, Math.max(eaw.softTargetBytes, eaw.hardCeilingBytes - criticalReserve))
        : eaw.hardCeilingBytes
    const allowedCeiling = params.isCritical ? eaw.hardCeilingBytes : ordinaryCeiling

    let tentativeBytes = utf8ByteLength(buildRawFrame(frameRevision + 1, params.nowMs))
    if (tentativeBytes > targetBytes || activities.size > 40 || situation.size > 48) {
      captureReclaimSnapshotOnce()
      reclaimLifecycleForBudget(targetBytes, params.nowMs, params.protectedKeys)
      tentativeBytes = utf8ByteLength(buildRawFrame(frameRevision + 1, params.nowMs))
    }
    if (tentativeBytes > allowedCeiling) {
      captureReclaimSnapshotOnce()
      reclaimLifecycleForBudget(allowedCeiling, params.nowMs, params.protectedKeys)
      tentativeBytes = utf8ByteLength(buildRawFrame(frameRevision + 1, params.nowMs))
    }
    if (tentativeBytes > allowedCeiling) {
      restoreSnapshot()
      const code = params.isCritical ? 'payload-too-large' : 'busy'
      recordRejection(
        params.messageId,
        params.participantId,
        code,
        `workspace frame (${tentativeBytes}B) exceeds elastic ceiling (${allowedCeiling}B)`,
        params.nowMs,
      )
      return {
        ok: false,
        code,
        message: `workspace frame (${tentativeBytes}B) exceeds elastic ceiling (${allowedCeiling}B)`,
        retryable: code === 'busy',
      }
    }
    return { ok: true, value: buildRawFrame(frameRevision + 1, params.nowMs) }
  }

  const guardContext = (nowMs: number): EnvelopeGuardContext => ({
    nowMs,
    expectedPrincipalId: principalId,
    minGeneration: generation,
    minTaskRevisions,
    seenMessageIds,
    maxEnvelopeBytes: limits.maxEnvelopeBytes,
  })

  const admitEnvelope = <T>(
    envelope: MessageEnvelope<T>,
    nowMs: number,
  ): GuardResult<MessageEnvelope<T>> => {
    if (disposed) {
      recordRejection(null, null, 'disposed', 'workspace is disposed', nowMs)
      return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
    }
    const checked = validateEnvelope(envelope, guardContext(nowMs))
    if (!checked.ok) {
      const msgId = typeof envelope?.messageId === 'string' ? envelope.messageId : null
      const partId = typeof envelope?.participantId === 'string' ? envelope.participantId : null
      recordRejection(msgId, partId, checked.code, checked.message, nowMs)
      return checked
    }
    return { ok: true, value: checked.value as MessageEnvelope<T> }
  }

  const commitEnvelope = (env: MessageEnvelope<unknown>, nowMs: number): void => {
    seenMessageIds.add(env.messageId)
    while (seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
      const oldest = seenMessageIds.values().next().value
      if (oldest === undefined) break
      seenMessageIds.delete(oldest)
    }
    if (env.taskId !== null && env.taskRevision !== null) {
      const prev = minTaskRevisions.get(env.taskId)
      if (prev === undefined || env.taskRevision > prev) {
        minTaskRevisions.set(env.taskId, env.taskRevision)
        pruneMapToMax(minTaskRevisions, MAX_MIN_TASK_REVISIONS)
      }
    }
    frameRevision += 1
    capturedAt = nowMs
  }


  const applySituationItem = (
    env: MessageEnvelope<unknown>,
    itemPayload: SituationItemPayload,
    nowMs: number,
  ): void => {
    const existing = situation.get(itemPayload.itemId)
    const conflictKey = itemPayload.conflictKey ?? null
    const nextItem: SituationItem = {
      itemId: itemPayload.itemId,
      subject: itemPayload.subject,
      provenance: env.provenance,
      classification: env.classification,
      occurredAt: env.occurredAt,
      recordedAt: nowMs,
      validFrom: itemPayload.validFrom,
      validUntil: itemPayload.validUntil,
      taskId: env.taskId,
      taskRevision: env.taskRevision,
      conflictKey,
      status: itemPayload.status ?? 'active',
      attentionCount: existing?.attentionCount ?? 0,
    }
    situation.set(itemPayload.itemId, nextItem)

    if (conflictKey !== null && nextItem.status === 'active') {
      const matchingIds: Id[] = []
      for (const item of situation.values()) {
        if (item.conflictKey === conflictKey && item.status === 'active') {
          matchingIds.push(item.itemId)
        }
      }
      if (matchingIds.length >= 2) {
        matchingIds.sort(compareStr)
        const conflictId = 'conflict-' + conflictKey
        conflicts.set(conflictId, {
          conflictId,
          conflictKey,
          itemIds: matchingIds,
          recordedAt: nowMs,
          resolved: false,
        })
        if (conflicts.size > MAX_CONFLICTS) {
          for (const [cid, cf] of [...conflicts.entries()]) {
            if (conflicts.size <= MAX_CONFLICTS) break
            if (cf.resolved) conflicts.delete(cid)
          }
          pruneMapToMax(conflicts, MAX_CONFLICTS)
        }
      }
    }
  }

  const applyReceipt = (receipt: ControlReceipt, nowMs: number): GuardResult<DeliveryRecord> => {
    if (disposed) {
      return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
    }
    if (receipt.generation < generation) {
      recordRejection(receipt.receiptId, receipt.participantId, 'stale-generation', 'receipt generation is stale', nowMs)
      return { ok: false, code: 'stale-generation', message: 'receipt generation is stale', retryable: false }
    }
    const existing = deliveryByProjection.get(receipt.targetId)
    if (existing === undefined) {
      recordRejection(receipt.receiptId, receipt.participantId, 'invalid-envelope', 'unknown projection targetId', nowMs)
      return { ok: false, code: 'invalid-envelope', message: 'unknown projection targetId', retryable: false }
    }
    if (existing.recipientId !== receipt.participantId) {
      recordRejection(receipt.receiptId, receipt.participantId, 'unauthorized', 'receipt participant mismatch', nowMs)
      return { ok: false, code: 'unauthorized', message: 'receipt participant mismatch', retryable: false }
    }
    const frozenReceipt = createReceipt(receipt)
    const updated: DeliveryRecord = freezeCopy({
      ...existing,
      received: existing.received || frozenReceipt.state === 'receive',
      applied: existing.applied || frozenReceipt.state === 'control-applied',
      quiescent: existing.quiescent || frozenReceipt.state === 'quiescent',
      receipts: [...existing.receipts, frozenReceipt],
    })
    deliveryByProjection.set(receipt.targetId, updated)
    return { ok: true, value: updated }
  }

  const workspace: GlobalWorkspace = {
    snapshot: () => buildFrame(),
    isDisposed: () => disposed,
    setAdmissionBlocked(blocked: boolean) {
      admissionBlocked = Boolean(blocked)
    },
    isAdmissionBlocked: () => admissionBlocked,

    adoptCommitment(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'disposed', message: 'GW unavailable or admission blocked', retryable: false }
      }
      const cid = String(input.commitmentId || '').trim()
      const summary = String(input.summary || '').trim().slice(0, 240)
      if (!cid || !summary) {
        return { ok: false, code: 'invalid-envelope', message: 'commitmentId and summary are required', retryable: false }
      }
      const existing = adoptedCommitments.get(cid)
      if (stoppedCommitmentIds.has(cid) || existing?.stoppedByHuman === true) {
        return { ok: false, code: 'commitment-stopped', message: `commitment "${cid}" was stopped by human and cannot resurrect from replay`, retryable: false }
      }
      if (input.grantRef && (revokedGrantIdsGlobal.has(input.grantRef.grantId) || existing?.revokedGrantIds?.includes(input.grantRef.grantId))) {
        return { ok: false, code: 'unauthorized', message: `grant "${input.grantRef.grantId}" was revoked and cannot be reused`, retryable: false }
      }
      if (input.grantRef && typeof input.grantRef.expiresAt === 'number' && Number.isFinite(input.grantRef.expiresAt) && input.grantRef.expiresAt <= ts) {
        return { ok: false, code: 'expired', message: `grant "${input.grantRef.grantId}" has expired`, retryable: false }
      }
      const rec: AdoptedCommitment = freezeCopy({
        commitmentId: cid,
        summary,
        status: 'adopted',
        adoptedAt: existing?.adoptedAt ?? ts,
        updatedAt: ts,
        basedOnFrameRevision: frameRevision,
        generation,
        evidenceIds: Array.isArray(input.evidenceIds) ? input.evidenceIds.map(String).filter(Boolean).slice(0, 12) : (existing?.evidenceIds ?? []),
        receiptIds: existing?.receiptIds ?? [],
        commitmentRevision: (existing?.commitmentRevision ?? 0) + 1,
        boundSessionId: input.boundSessionId !== undefined ? input.boundSessionId : (existing?.boundSessionId ?? null),
        grantRef: input.grantRef !== undefined ? input.grantRef : (existing?.grantRef ?? null),
        revokedGrantIds: existing?.revokedGrantIds ?? [],
        stoppedByHuman: false,
        stoppedAt: null,
        stopReason: null,
      })
      adoptedCommitments.set(cid, rec)
      if (adoptedCommitments.size > MAX_ADOPTED_COMMITMENTS) {
        for (const [k, v] of [...adoptedCommitments.entries()]) {
          if (adoptedCommitments.size <= MAX_ADOPTED_COMMITMENTS) break
          if (v.status === 'completed' || v.status === 'cancelled' || v.status === 'failed') {
            adoptedCommitments.delete(k)
          }
        }
        pruneMapToMax(adoptedCommitments, MAX_ADOPTED_COMMITMENTS)
      }
      frameRevision += 1
      capturedAt = ts
      pushCausalEntry({
        messageId: `commit-adopt-${cid}-${ts}`,
        causationId: input.causationId ?? null,
        correlationId: input.correlationId ?? `corr-commit-${cid}`,
        stage: 'commitment-adopted',
        timestampMs: ts,
        dataPurpose: 'external-action',
      })
      return { ok: true, value: rec }
    },

    bindCommitmentSession(commitmentId, sessionId, grantRef, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'disposed', message: 'GW unavailable or admission blocked', retryable: false }
      }
      const cid = String(commitmentId || '').trim()
      const existing = adoptedCommitments.get(cid)
      if (!existing) {
        return { ok: false, code: 'not-found', message: `unknown commitment "${cid}"`, retryable: false }
      }
      if (stoppedCommitmentIds.has(cid) || existing.stoppedByHuman === true || existing.status === 'cancelled') {
        return { ok: false, code: 'commitment-stopped', message: `commitment "${cid}" is stopped`, retryable: false }
      }
      if (revokedGrantIdsGlobal.has(grantRef.grantId) || existing.revokedGrantIds?.includes(grantRef.grantId)) {
        return { ok: false, code: 'unauthorized', message: `revoked grant "${grantRef.grantId}" cannot be resurrected on session "${sessionId}"`, retryable: false }
      }
      if (typeof grantRef.expiresAt === 'number' && Number.isFinite(grantRef.expiresAt) && grantRef.expiresAt <= ts) {
        return { ok: false, code: 'expired', message: `grant "${grantRef.grantId}" has expired`, retryable: false }
      }
      const updated: AdoptedCommitment = freezeCopy({
        ...existing,
        boundSessionId: sessionId,
        grantRef,
        commitmentRevision: (existing.commitmentRevision ?? 1) + 1,
        updatedAt: ts,
        basedOnFrameRevision: frameRevision,
      })
      adoptedCommitments.set(cid, updated)
      frameRevision += 1
      capturedAt = ts
      return { ok: true, value: updated }
    },

    revokeCommitmentSession(commitmentId, sessionId, reason = 'session-ended', nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'GW disposed', retryable: false }
      }
      const cid = String(commitmentId || '').trim()
      const existing = adoptedCommitments.get(cid)
      if (!existing) {
        return { ok: false, code: 'not-found', message: `unknown commitment "${cid}"`, retryable: false }
      }
      const nextRevoked = new Set<Id>(existing.revokedGrantIds ?? [])
      const matchesGrantSession = Boolean(
        existing.grantRef && (!existing.grantRef.grantedSessionId || existing.grantRef.grantedSessionId === sessionId || existing.boundSessionId === sessionId),
      )
      if (matchesGrantSession && existing.grantRef) {
        nextRevoked.add(existing.grantRef.grantId)
        revokedGrantIdsGlobal.add(existing.grantRef.grantId)
        pruneSetToMax(revokedGrantIdsGlobal, MAX_EVIDENCE_TRACKERS)
      }
      /* Decouple commitment lifetime from Session binding: Session death keeps commitment alive while permanently revoking the old Session's grant! */
      const updated: AdoptedCommitment = freezeCopy({
        ...existing,
        boundSessionId: existing.boundSessionId === sessionId ? null : (existing.boundSessionId ?? null),
        grantRef: matchesGrantSession ? null : (existing.grantRef ?? null),
        revokedGrantIds: [...nextRevoked].slice(-64),
        commitmentRevision: (existing.commitmentRevision ?? 1) + 1,
        updatedAt: ts,
        basedOnFrameRevision: frameRevision,
      })
      adoptedCommitments.set(cid, updated)
      frameRevision += 1
      capturedAt = ts
      pushCausalEntry({
        messageId: `commit-detach-${cid}-${ts}`,
        causationId: cid,
        correlationId: `corr-commit-${cid}`,
        stage: `commitment-session-revoked:${reason}`,
        timestampMs: ts,
        dataPurpose: 'internal-record',
      })
      return { ok: true, value: updated }
    },

    stopCommitment(commitmentId, reason = 'user-stopped', nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'GW disposed', retryable: false }
      }
      const cid = String(commitmentId || '').trim()
      const existing = adoptedCommitments.get(cid)
      if (!existing) {
        return { ok: false, code: 'not-found', message: `unknown commitment "${cid}"`, retryable: false }
      }
      stoppedCommitmentIds.add(cid)
      pruneSetToMax(stoppedCommitmentIds, MAX_EVIDENCE_TRACKERS)
      const nextRevoked = new Set<Id>(existing.revokedGrantIds ?? [])
      if (existing.grantRef) {
        nextRevoked.add(existing.grantRef.grantId)
        revokedGrantIdsGlobal.add(existing.grantRef.grantId)
        pruneSetToMax(revokedGrantIdsGlobal, MAX_EVIDENCE_TRACKERS)
      }
      const updated: AdoptedCommitment = freezeCopy({
        ...existing,
        status: 'cancelled',
        boundSessionId: null,
        grantRef: null,
        revokedGrantIds: [...nextRevoked].slice(-64),
        stoppedByHuman: true,
        stoppedAt: ts,
        stopReason: String(reason || 'user-stopped').slice(0, 120),
        commitmentRevision: (existing.commitmentRevision ?? 1) + 1,
        updatedAt: ts,
        basedOnFrameRevision: frameRevision,
      })
      adoptedCommitments.set(cid, updated)
      frameRevision += 1
      capturedAt = ts
      pushCausalEntry({
        messageId: `commit-stop-${cid}-${ts}`,
        causationId: cid,
        correlationId: `corr-commit-${cid}`,
        stage: 'commitment-stopped-by-human',
        timestampMs: ts,
        dataPurpose: 'internal-record',
      })
      return { ok: true, value: updated }
    },

    exportCommitmentState() {
      return freezeCopy({
        commitments: [...adoptedCommitments.values()],
        stoppedCommitmentIds: [...stoppedCommitmentIds],
        revokedGrantIds: [...revokedGrantIdsGlobal],
      })
    },

    restoreCommitmentState(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return
      if (Array.isArray(snapshot.stoppedCommitmentIds)) {
        for (const id of snapshot.stoppedCommitmentIds) {
          if (typeof id === 'string' && id.trim()) stoppedCommitmentIds.add(id.trim())
        }
        pruneSetToMax(stoppedCommitmentIds, MAX_EVIDENCE_TRACKERS)
      }
      if (Array.isArray(snapshot.revokedGrantIds)) {
        for (const gid of snapshot.revokedGrantIds) {
          if (typeof gid === 'string' && gid.trim()) revokedGrantIdsGlobal.add(gid.trim())
        }
        pruneSetToMax(revokedGrantIdsGlobal, MAX_EVIDENCE_TRACKERS)
      }
      if (Array.isArray(snapshot.commitments)) {
        for (const rec of snapshot.commitments) {
          if (rec && typeof rec.commitmentId === 'string' && rec.commitmentId.trim()) {
            adoptedCommitments.set(rec.commitmentId.trim(), freezeCopy(rec))
            if (rec.stoppedByHuman) stoppedCommitmentIds.add(rec.commitmentId.trim())
          }
        }
        pruneMapToMax(adoptedCommitments, MAX_ADOPTED_COMMITMENTS)
      }
    },

    recordCommitmentReceipt(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'disposed', message: 'GW unavailable or admission blocked', retryable: false }
      }
      const cid = String(input.commitmentId || '').trim()
      const rid = String(input.receiptId || '').trim()
      if (!cid || !rid) {
        return { ok: false, code: 'invalid-envelope', message: 'commitmentId and receiptId are required', retryable: false }
      }
      const prev = adoptedCommitments.get(cid)
      if (stoppedCommitmentIds.has(cid) || prev?.stoppedByHuman === true) {
        return {
          ok: false,
          code: 'commitment-stopped',
          message: `commitment "${cid}" was stopped by human; late receipt cannot resurrect it`,
          retryable: false,
        }
      }
      const nextEv = new Set<string>([
        ...(prev?.evidenceIds ?? []),
        ...(Array.isArray(input.evidenceIds) ? input.evidenceIds.map(String).filter(Boolean) : []),
      ])
      const nextReceipts = new Set<string>([...(prev?.receiptIds ?? []), rid])
      const updated: AdoptedCommitment = freezeCopy({
        ...(prev ?? {}),
        commitmentId: cid,
        summary: prev?.summary ?? cid,
        status: input.status,
        adoptedAt: prev?.adoptedAt ?? ts,
        updatedAt: ts,
        basedOnFrameRevision: frameRevision,
        generation,
        evidenceIds: [...nextEv].slice(0, 16),
        receiptIds: [...nextReceipts].slice(0, 16),
        commitmentRevision: (prev?.commitmentRevision ?? 0) + 1,
        boundSessionId: prev?.boundSessionId ?? null,
        grantRef: prev?.grantRef ?? null,
        revokedGrantIds: prev?.revokedGrantIds ?? [],
        stoppedByHuman: false,
        stoppedAt: null,
        stopReason: null,
      })
      adoptedCommitments.set(cid, updated)
      if (adoptedCommitments.size > MAX_ADOPTED_COMMITMENTS) {
        for (const [k, v] of [...adoptedCommitments.entries()]) {
          if (adoptedCommitments.size <= MAX_ADOPTED_COMMITMENTS) break
          if (v.status === 'completed' || v.status === 'cancelled' || v.status === 'failed') {
            adoptedCommitments.delete(k)
          }
        }
        pruneMapToMax(adoptedCommitments, MAX_ADOPTED_COMMITMENTS)
      }
      frameRevision += 1
      capturedAt = ts
      pushCausalEntry({
        messageId: `commit-rcpt-${rid}`,
        causationId: cid,
        correlationId: input.correlationId ?? `corr-commit-${cid}`,
        stage: `commitment-${input.status}`,
        timestampMs: ts,
        receipts: [{ state: 'control-applied', reason: input.status, timestampMs: ts }],
      })
      return { ok: true, value: updated }
    },

    listAdoptedCommitments() {
      return Object.freeze([...adoptedCommitments.values()])
    },

    issueSpeechIntent(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      if (disposed || admissionBlocked) {
        recordRejection(null, input?.audience ?? null, 'disposed', 'GW unavailable; cannot issue SpeechIntent', ts)
        return { ok: false, code: 'disposed', message: 'GW unavailable; cannot issue SpeechIntent', retryable: false }
      }
      const purposeGate = guardDataPurposeBoundary({
        dataPurpose: input.dataPurpose ?? 'human-expression',
        text: input.summaryPreview,
        targetSurface: 'human-text',
      })
      if (!purposeGate.ok) {
        recordRejection(null, input.audience ?? null, 'unauthorized', purposeGate.reason, ts)
        return { ok: false, code: 'unauthorized', message: purposeGate.reason, retryable: false }
      }
      const audience = String(input.audience || '').trim()
      if (!audience) {
        return { ok: false, code: 'invalid-envelope', message: 'SpeechIntent audience must be non-empty', retryable: false }
      }
      const rawCommitmentIds = Array.isArray(input.commitmentIds)
        ? input.commitmentIds.map((c) => String(c || '').trim()).filter(Boolean)
        : []
      /* D3 Mechanical Anti-Fabrication: if claiming verified result commitments, verify each commitment has a real GW receipt! */
      const verifiedCommitments: Id[] = []
      if (input.purpose === 'result' && rawCommitmentIds.length > 0) {
        for (const cid of rawCommitmentIds) {
          const rec = adoptedCommitments.get(cid)
          if (rec && rec.receiptIds.length > 0) verifiedCommitments.push(cid)
        }
      } else if (input.purpose === 'ack') {
        /* ack-only NEVER carries unconfirmed commitmentIds */
      } else {
        for (const cid of rawCommitmentIds) {
          const rec = adoptedCommitments.get(cid)
          if (rec && rec.receiptIds.length > 0) verifiedCommitments.push(cid)
        }
      }
      const allowedClaimScope: SpeechAllowedClaimScope =
        input.allowedClaimScope ??
        (input.purpose === 'ack'
          ? 'ack-only'
          : input.purpose === 'result'
            ? 'verified-status'
            : 'facts-only')
      const ttl = typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0 ? Math.round(input.ttlMs) : 120_000
      speechIntentSeq += 1
      const intentId = `si-${generation}-${frameRevision}-${speechIntentSeq}-${ts}`
      const correlationId = String(input.correlationId || `corr-si-${ts}-${speechIntentSeq}`).trim()
      const audienceRef = String(input.audienceRef || audience).trim() || audience
      const basedOnDecisionRevision =
        typeof input.basedOnDecisionRevision === 'number' && Number.isFinite(input.basedOnDecisionRevision)
          ? Math.max(0, Math.floor(input.basedOnDecisionRevision))
          : 0
      const intent: SpeechIntent = freezeCopy({
        intentId,
        audience,
        audienceRef,
        ...(input.activityScope ? { activityScope: { ...input.activityScope } } : {}),
        purpose: input.purpose,
        evidenceIds: Array.isArray(input.evidenceIds) ? input.evidenceIds.map(String).filter(Boolean).slice(0, 16) : [],
        commitmentIds: allowedClaimScope === 'ack-only' ? [] : verifiedCommitments,
        allowedClaimScope,
        basedOnFrameRevision: frameRevision,
        basedOnDecisionRevision,
        adoptedByGw: true as const,
        generation,
        expiresAt: ts + ttl,
        issuedAt: ts,
        correlationId,
        causationId: input.causationId ?? null,
        dataPurpose: 'human-expression',
      })
      issuedSpeechIntents.set(intentId, intent)
      if (issuedSpeechIntents.size > 128) {
        const oldest = issuedSpeechIntents.keys().next().value
        if (oldest) issuedSpeechIntents.delete(oldest)
      }
      pushCausalEntry({
        messageId: intentId,
        causationId: input.causationId ?? null,
        correlationId,
        ...(input.lineageId ? { lineageId: input.lineageId } : {}),
        stage: 'speech-intent-issued',
        timestampMs: ts,
        dataPurpose: 'human-expression',
        receipts: [{ state: 'receive', reason: `${intent.purpose}:${intent.allowedClaimScope}`, timestampMs: ts }],
      })
      return { ok: true, value: intent }
    },

    getIssuedSpeechIntent(intentId) {
      const clean = String(intentId || '').trim()
      if (!clean || revokedSpeechIntentIds.has(clean)) return null
      return issuedSpeechIntents.get(clean) ?? null
    },

    listIssuedSpeechIntents(limit = 32) {
      const cap = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(128, Math.floor(limit))) : 32
      const all = [...issuedSpeechIntents.values()].filter((si) => !revokedSpeechIntentIds.has(si.intentId))
      return Object.freeze(all.slice(-cap))
    },

    revokeSpeechIntent(intentId, _reason) {
      const clean = String(intentId || '').trim()
      if (!clean) return false
      revokedSpeechIntentIds.add(clean)
      pruneSetToMax(revokedSpeechIntentIds, MAX_REVOKED_SPEECH_INTENTS)
      return issuedSpeechIntents.delete(clean)
    },

    validateSpeechIntent(intent, nowMs = Date.now()) {
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'disposed', message: 'GW unavailable; SpeechIntent cannot be honored', retryable: false }
      }
      if (!intent || typeof intent !== 'object' || !intent.intentId) {
        return { ok: false, code: 'unauthorized', message: 'missing GW-issued SpeechIntent', retryable: false }
      }
      if (revokedSpeechIntentIds.has(intent.intentId)) {
        return { ok: false, code: 'unauthorized', message: 'SpeechIntent has been revoked', retryable: false }
      }
      const recorded = issuedSpeechIntents.get(intent.intentId)
      if (!recorded || recorded.adoptedByGw !== true) {
        return { ok: false, code: 'unauthorized', message: 'SpeechIntent was not adopted by GW', retryable: false }
      }
      if (recorded.generation < generation) {
        return { ok: false, code: 'stale-generation', message: 'SpeechIntent generation is stale', retryable: false }
      }
      if (recorded.expiresAt <= nowMs) {
        return { ok: false, code: 'expired', message: 'SpeechIntent has expired', retryable: false }
      }
      return { ok: true, value: recorded }
    },

    recordDispatchLifecycle(input) {
      const ts = typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs) ? input.timestampMs : Date.now()
      const msgId = String(input.messageId || `dl-${input.stage}-${++seq}-${ts}`).trim()
      const detailParts: string[] = []
      if (input.targetSurface) detailParts.push(`surface=${input.targetSurface}`)
      if (input.externalMessageId) detailParts.push(`extId=${input.externalMessageId}`)
      if (typeof input.playedChars === 'number') {
        detailParts.push(`played=${input.playedChars}${typeof input.totalChars === 'number' ? `/${input.totalChars}` : ''}`)
      }
      if (input.detail) detailParts.push(String(input.detail).slice(0, 120))
      const receiptState =
        input.stage === 'dispatch-confirmed'
          ? 'control-applied'
          : input.stage === 'dispatch-unknown'
            ? 'unknown'
            : 'receive'
      return pushCausalEntry({
        messageId: msgId,
        causationId: input.causationId ?? null,
        correlationId: String(input.correlationId || 'corr-default').trim(),
        ...(input.lineageId ? { lineageId: input.lineageId } : {}),
        stage: input.stage,
        dataPurpose: 'human-expression',
        timestampMs: ts,
        receipts: [
          {
            state: receiptState,
            reason: detailParts.join('|') || input.stage,
            timestampMs: ts,
          },
        ],
      })
    },

    recordCausalLink(entry) {
      return pushCausalEntry(entry)
    },

    getCausalChain(correlationId) {
      const target = String(correlationId || '').trim()
      if (!target) return Object.freeze([])
      return Object.freeze(causalChainLog.filter((e) => e.correlationId === target))
    },

    listRecentCausalEntries(limit = 64) {
      const cap = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(512, Math.floor(limit))) : 64
      return Object.freeze(causalChainLog.slice(-cap))
    },

    submitTemporalPacket(rawPacket, opts) {
      const ts = typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed or admission blocked', retryable: false }
      }
      const checked = validateTemporalFoldedPacket(rawPacket, ts)
      if (!checked.ok) {
        recordRejection(
          (rawPacket as Partial<TemporalFoldedPacket>)?.messageId ?? null,
          (rawPacket as Partial<TemporalFoldedPacket>)?.nodeId ?? null,
          checked.code,
          checked.message,
          ts,
        )
        return checked
      }
      const rawChecked = checked.value
      if (rawChecked.generation < generation) {
        recordRejection(rawChecked.messageId, rawChecked.nodeId, 'stale-generation', 'temporal packet generation is stale', ts)
        return { ok: false, code: 'stale-generation', message: 'temporal packet generation is stale', retryable: false }
      }
      /* D5 True Monotonic Clock deltaMs + deltaBaseline ('first' | 'gap' | 'monotonic') per node/instance! */
      const clockKey = rawChecked.instanceId ?? rawChecked.nodeId
      const prevObs = lastObservedAtByNode.get(clockKey)
      const prevMono = lastMonoClockByNode.get(clockKey)
      const nowMono = readMonotonicMs()
      const effectiveObservedAt = rawChecked.temporal.observedAt
      let computedDeltaMs = rawChecked.temporal.deltaMs
      let deltaBaseline: DeltaBaseline = rawChecked.temporal.deltaBaseline ?? 'monotonic'
      if (prevObs === undefined) {
        deltaBaseline = rawChecked.temporal.deltaBaseline ?? 'first'
      } else if (rawChecked.temporal.deltaMs > 0) {
        computedDeltaMs = rawChecked.temporal.deltaMs
        deltaBaseline = rawChecked.temporal.deltaBaseline ?? 'monotonic'
      } else {
        const wallDiff = effectiveObservedAt - prevObs
        const monoDiff = prevMono !== undefined ? Math.max(0, Math.round(nowMono - prevMono)) : 0
        if (wallDiff > 0) {
          computedDeltaMs = wallDiff
          deltaBaseline = 'monotonic'
        } else if (monoDiff > 0) {
          computedDeltaMs = monoDiff
          deltaBaseline = 'monotonic'
        } else if (wallDiff < 0) {
          computedDeltaMs = 0
          deltaBaseline = 'gap'
        } else {
          computedDeltaMs = 1
          deltaBaseline = 'monotonic'
        }
      }
      const inferredInternal = rawChecked.dataPurpose === 'internal-record' || isInternalRecordText(rawChecked.folded.summary)
      const pkt: TemporalFoldedPacket = freezeCopy({
        ...rawChecked,
        ...(inferredInternal ? { dataPurpose: 'internal-record' as const } : {}),
        temporal: {
          ...rawChecked.temporal,
          deltaMs: computedDeltaMs,
          deltaBaseline,
          monotonicMs: Math.round(nowMono),
        },
      })
      /* IR-1: Run unified elastic lifecycle commit BEFORE mutating clocks/buckets so rejected packets leave ZERO partial state! */
      const bucketKey = resolveTemporalBucketKey(pkt.nodeId, opts?.bucketKey)
      const actKey = `tfp:${pkt.instanceId ?? pkt.nodeId}`.slice(0, 96)
      const prevAct = activities.get(actKey)
      const actStage = String(pkt.folded.stage || 'active')
      const commitRes = commitWithElasticBudget({
        nowMs: ts,
        messageId: pkt.messageId,
        participantId: pkt.nodeId,
        isCritical: TERMINAL_ACTIVITY_STATUSES.has(actStage.toLowerCase()),
        protectedKeys: { activityId: actKey },
        mutate: () => {
          activities.set(actKey, {
            activityId: actKey,
            status: actStage,
            summary: `${pkt.folded.summary} (t=${pkt.temporal.observedAt}, dt=${pkt.temporal.deltaMs}ms)`.slice(0, 220),
            updatedAt: pkt.temporal.observedAt,
            taskRevision: (prevAct?.taskRevision ?? 0) + 1,
          })
          activityExpiresAt.set(actKey, pkt.temporal.expiresAt)
          pruneMapToMax(activityExpiresAt, MAX_ACTIVITY_EXPIRES)
        },
      })
      if (!commitRes.ok) {
        return commitRes
      }
      lastObservedAtByNode.set(clockKey, prevObs !== undefined ? Math.max(prevObs, effectiveObservedAt) : effectiveObservedAt)
      pruneMapToMax(lastObservedAtByNode, MAX_NODE_CLOCKS)
      lastMonoClockByNode.set(clockKey, nowMono)
      pruneMapToMax(lastMonoClockByNode, MAX_NODE_CLOCKS)
      /* Lazily register expandRef handle inside bucketed ArtifactHandleStore — NEVER bloat WorkspaceFrame!
       * Preserve any already-registered live resolver (e.g. worker-detail:* / vision-frame:*) when packet omits resolver. */
      if (pkt.expandRef && pkt.expandRef.handleId) {
        const ref = pkt.expandRef
        const existingHandle = artifactHandles.get(ref.handleId)
        if (!existingHandle || opts?.resolver !== undefined) {
          const modality: ArtifactModality =
            opts?.modality ??
            (pkt.nodeId.includes('vision') || pkt.nodeId.includes('camera') || pkt.nodeId.includes('screen') ? 'image' : 'text')
          const mimeType = opts?.mimeType ?? (modality === 'image' ? 'image/jpeg' : 'text/plain')
          workspace.registerArtifactHandle(
            {
              handleId: ref.handleId,
              sourceComponentId: pkt.nodeId,
              modality,
              mimeType,
              bytes: ref.byteLength ?? utf8ByteLength(pkt.folded.summary),
              capturedAt: pkt.temporal.observedAt,
              expiresAt: pkt.temporal.expiresAt,
              trustDomain: ref.trustDomain,
              summary: pkt.folded.summary,
              availableRepresentations:
                ref.availableRepresentations && ref.availableRepresentations.length > 0
                  ? ref.availableRepresentations
                  : ['derived'],
              targetBinding: {
                tier: pkt.tier,
                bucketKey,
                stage: pkt.folded.stage,
                ...(pkt.lineageId ? { lineageId: pkt.lineageId } : {}),
                ...(ref.inspectCursor !== undefined ? { inspectCursor: ref.inspectCursor } : {}),
              },
            },
            opts?.resolver ?? existingHandle?.resolver,
            ts,
          )
        }
      }
      pushIntoTemporalBucket(bucketKey, pkt)
      recentTemporalPackets.push(pkt)
      while (recentTemporalPackets.length > MAX_TEMPORAL_PACKETS) recentTemporalPackets.shift()
      /* Run GWT spotlight competition for salient non-internal-record packets */
      if (pkt.dataPurpose !== 'internal-record' && pkt.salience && pkt.salience.score >= 0.7) {
        const score100 = Math.round(pkt.salience.score * 100)
        const forceShift = pkt.salience.mode === 'prompted-target' && pkt.salience.score >= 0.9
        if (forceShift || ts >= spotlight.holdUntil || score100 >= spotlight.salienceScore + spotlightShiftMargin) {
          commitSpotlightTransition({
            targetId: pkt.instanceId ?? pkt.nodeId,
            targetKind: pkt.tier === 'pipeline-pipeline' ? 'topology' : 'candidate',
            sessionId: null,
            candidateId: pkt.messageId,
            label: pkt.folded.summary.slice(0, 80),
            salienceScore: score100,
            reason: `temporal-packet:${pkt.salience.mode}`,
            holdMs: spotlightHoldMs,
            nowMs: ts,
          })
        }
      }
      frameRevision += 1
      capturedAt = ts
      pushCausalEntry({
        messageId: pkt.messageId,
        causationId: pkt.causationId,
        correlationId: pkt.correlationId,
        ...(pkt.lineageId ? { lineageId: pkt.lineageId } : {}),
        stage: `gw-admitted:${pkt.folded.stage}`,
        timestampMs: ts,
        ...(pkt.dataPurpose ? { dataPurpose: pkt.dataPurpose } : {}),
      })
      for (const listener of [...temporalPacketListeners]) {
        try {
          listener(pkt)
        } catch {
          /* isolate packet listener error */
        }
      }
      return { ok: true, value: pkt }
    },

    listRecentTemporalPackets(limit = 20) {
      const cap = Math.max(1, Math.min(MAX_TEMPORAL_PACKETS, Math.floor(limit) || 20))
      return Object.freeze(recentTemporalPackets.slice(-cap))
    },

    listTemporalBucketSummary() {
      return buildTemporalBucketSummary()
    },

    listTemporalBucketPackets(bucketKey, limit = MAX_TEMPORAL_PACKETS_PER_BUCKET) {
      const key = resolveTemporalBucketKey(bucketKey, bucketKey)
      const list = temporalBuckets.get(key) ?? temporalBuckets.get(bucketKey) ?? []
      const cap = Math.max(1, Math.min(MAX_TEMPORAL_PACKETS_PER_BUCKET, Math.floor(limit) || MAX_TEMPORAL_PACKETS_PER_BUCKET))
      return Object.freeze(list.slice(-cap))
    },

    async queryAndExpandWorkspaceContext(input = {}) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const maxBytes = Math.max(512, Math.min(16_384, Math.floor(input.maxBytes ?? 4096) || 4096))
      const maxPackets = Math.max(1, Math.min(20, Math.floor(input.maxPackets ?? 10) || 10))
      const maxExpansions = Math.max(0, Math.min(6, Math.floor(input.maxExpansions ?? 3) || 3))
      const allowExpand = input.allowExpand !== false
      const callerTd = String(input.callerTrustDomain || 'local-foreground').trim().toLowerCase()
      const callerIsLocal = isLocalTrustedDomain(callerTd)
      const focusSet = new Set(
        (input.focusChannels ?? [])
          .filter((x) => typeof x === 'string' && x.trim().length > 0)
          .map((x) => resolveTemporalBucketKey(x, x.trim())),
      )
      const tokens = extractQueryTokens(input.query ?? '')

      const scored: Array<{
        readonly bucketKey: string
        readonly pkt: TemporalFoldedPacket
        readonly score: number
      }> = []

      for (const [bucketKey, list] of temporalBuckets.entries()) {
        if (list.length === 0) continue
        const isFocusBucket = focusSet.has(bucketKey)
        const bucketLower = bucketKey.toLowerCase()
        let bucketTokenHits = 0
        for (const tok of tokens) {
          if (bucketLower.includes(tok)) bucketTokenHits += 1
        }
        /* Inspect newest items per bucket so no single noisy bucket (e.g. 30 vision frames) crowds out others */
        const windowSize = isFocusBucket || bucketTokenHits > 0 ? 8 : bucketKey === 'vision' ? 2 : 5
        const slice = list.slice(-windowSize)
        for (const rawPkt of slice) {
          const pkt = callerIsLocal ? rawPkt : projectTemporalPacketForTrustDomain(rawPkt, callerTd)
          /* Skip internal-record & local-private handles/facts when queried from an external untrusted domain */
          if (
            !callerIsLocal &&
            (rawPkt.dataPurpose === 'internal-record' ||
              isInternalRecordText(rawPkt.folded.summary) ||
              (rawPkt.expandRef &&
                isLocalTrustedDomain(rawPkt.expandRef.trustDomain) &&
                rawPkt.expandRef.trustDomain.toLowerCase() === 'local-private'))
          ) {
            continue
          }
          const haystack = `${bucketLower} ${pkt.nodeId.toLowerCase()} ${pkt.folded.stage.toLowerCase()} ${pkt.folded.summary.toLowerCase()} ${pkt.folded.evidenceIds.join(' ').toLowerCase()}`
          let score = 0
          if (isFocusBucket) score += 60
          score += bucketTokenHits * 35
          for (const tok of tokens) {
            if (haystack.includes(tok)) score += tok.length >= 4 ? 18 : 10
          }
          if (spotlight.targetId && (pkt.nodeId === spotlight.targetId || pkt.instanceId === spotlight.targetId)) {
            score += 12
          }
          if (pkt.salience && pkt.salience.score >= 0.7) score += Math.round(pkt.salience.score * 12)
          if (pkt.expandRef?.handleId) score += 6
          if (bucketKey.startsWith('channel:') || bucketKey === 'worker' || bucketKey === 'topology') score += 8
          if (bucketKey === 'vision' && bucketTokenHits === 0 && !isFocusBucket) score -= 4
          const ageSec = Math.max(0, (ts - pkt.temporal.observedAt) / 1000)
          score += Math.max(0, 10 - Math.min(10, Math.floor(ageSec / 60)))
          scored.push({ bucketKey, pkt, score })
        }
      }

      scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.pkt.temporal.observedAt - a.pkt.temporal.observedAt))

      /* Ensure cross-bucket representation + top relevance matches */
      const picked: Array<{ readonly bucketKey: string; readonly pkt: TemporalFoldedPacket; readonly score: number }> = []
      const seenMsgIds = new Set<string>()
      const seenBuckets = new Set<string>()
      for (const item of scored) {
        if (picked.length >= maxPackets) break
        if (seenMsgIds.has(item.pkt.messageId)) continue
        picked.push(item)
        seenMsgIds.add(item.pkt.messageId)
        seenBuckets.add(item.bucketKey)
      }
      /* Always pull latest entry from any remaining substantive non-vision bucket if room remains */
      for (const [bucketKey, list] of temporalBuckets.entries()) {
        if (picked.length >= maxPackets) break
        if (seenBuckets.has(bucketKey) || bucketKey === 'vision' || list.length === 0) continue
        const latestRaw = list[list.length - 1]!
        if (seenMsgIds.has(latestRaw.messageId)) continue
        if (!callerIsLocal && (latestRaw.dataPurpose === 'internal-record' || isInternalRecordText(latestRaw.folded.summary))) {
          continue
        }
        const latest = callerIsLocal ? latestRaw : projectTemporalPacketForTrustDomain(latestRaw, callerTd)
        picked.push({ bucketKey, pkt: latest, score: 5 })
        seenMsgIds.add(latest.messageId)
        seenBuckets.add(bucketKey)
      }

      /* Active Drill-Down: expand top relevant expandRef handles (via ArtifactHandleStore or node.inspect()) within maxBytes */
      const expandedDetails: WorkspaceExpandedDetail[] = []
      const expandedHandleIds = new Set<string>()
      let expandBudgetLeft = Math.max(256, Math.floor(maxBytes * 0.55))
      if (allowExpand && maxExpansions > 0) {
        for (const item of picked) {
          if (expandedDetails.length >= maxExpansions || expandBudgetLeft <= 96) break
          const ref = item.pkt.expandRef
          if (!ref || !ref.handleId || expandedHandleIds.has(ref.handleId)) continue
          expandedHandleIds.add(ref.handleId)
          let expandedText = ''
          let source: 'artifact-handle' | 'node-inspect' = 'artifact-handle'
          let effectiveTd = ref.trustDomain
          try {
            const hRes = await workspace.readArtifactHandle(ref.handleId, 'raw', ts, callerTd)
            if (hRes.ok && typeof hRes.text === 'string' && hRes.text.trim().length > 0) {
              expandedText = hRes.text.trim()
            } else if (!hRes.ok && hRes.error && hRes.error.includes('trustDomain')) {
              continue
            }
          } catch {
            /* fallback to node inspect below */
          }
          if (!expandedText && typeof input.inspectNode === 'function') {
            try {
              const insp = await input.inspectNode(item.pkt.nodeId, {
                ...(ref.inspectCursor !== undefined ? { cursor: ref.inspectCursor } : {}),
                maxItems: 6,
              })
              if (insp && insp.ok) {
                source = 'node-inspect'
                const parts: string[] = []
                if (typeof insp.summary === 'string' && insp.summary.trim()) parts.push(insp.summary.trim())
                if (Array.isArray(insp.items) && insp.items.length > 0) {
                  parts.push(JSON.stringify(insp.items.slice(0, 6)).slice(0, 600))
                }
                expandedText = parts.join('\n').trim()
              }
            } catch {
              /* non-fatal node inspect error */
            }
          }
          if (!expandedText) continue
          if (!callerIsLocal) {
            if (hasSecretMarkerOrCredentialKey(expandedText)) continue
            expandedText = expandedText
              .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+/gi, '[redacted]')
              .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, '[redacted]')
              .replace(/\bPRIVATE_SECRET_[A-Za-z0-9_-]+\b/g, '[redacted]')
            effectiveTd = callerTd
          }
          const clipped = expandedText.slice(0, Math.min(900, Math.max(120, Math.floor(expandBudgetLeft / 2))))
          const bytes = utf8ByteLength(clipped)
          if (bytes > expandBudgetLeft) continue
          expandBudgetLeft -= bytes
          expandedDetails.push({
            handleId: ref.handleId,
            bucketKey: item.bucketKey,
            nodeId: item.pkt.nodeId,
            source,
            text: clipped,
            bytes,
            trustDomain: effectiveTd,
          })
        }
      }

      const activeIntents = [...intents.values()]
        .filter((i) => i.status === 'active')
        .slice(-4)
        .map((i) => ({ intentId: i.intentId, goal: i.goal.slice(0, 140), revision: i.revision }))
      const activeActivities = [...activities.values()]
        .slice(-6)
        .map((a) => ({ activityId: a.activityId, status: a.status, summary: a.summary.slice(0, 160), updatedAt: a.updatedAt }))
      const activeSituation = [...situation.values()]
        .filter((s) => s.status === 'active' && (callerIsLocal || !hasSecretMarkerOrCredentialKey(s.provenance.summary)))
        .slice(-6)
        .map((s) => ({
          itemId: s.itemId,
          subject: s.subject,
          summary: s.provenance.summary.slice(0, 220),
          occurredAt: s.occurredAt,
        }))

      const matchedPackets: WorkspaceContextMatchedPacket[] = picked.map(({ bucketKey, pkt, score }) => ({
        messageId: pkt.messageId,
        bucketKey,
        tier: pkt.tier,
        nodeId: pkt.nodeId,
        stage: pkt.folded.stage,
        summary: pkt.folded.summary.slice(0, 200),
        observedAt: pkt.temporal.observedAt,
        deltaMs: pkt.temporal.deltaMs,
        ageMs: Math.max(0, ts - pkt.temporal.observedAt),
        provenance: pkt.folded.provenance,
        ...(pkt.expandRef?.handleId ? { handleId: pkt.expandRef.handleId } : {}),
        score,
      }))

      const bucketSummary = buildTemporalBucketSummary()
      let trimmedPackets = matchedPackets
      let trimmedExpanded = expandedDetails
      let baseObj = {
        ok: true as const,
        frameRevision,
        generation,
        nowMs: ts,
        spotlight: {
          ...spotlight,
          recentShifts: spotlight.recentShifts.slice(-3),
        },
        bucketSummary,
        matchedPackets: trimmedPackets,
        expandedDetails: trimmedExpanded,
        activeIntents,
        activeActivities,
        activeSituation,
      }
      let bytes = utf8ByteLength(baseObj)
      while (bytes > maxBytes && trimmedPackets.length > 2) {
        trimmedPackets = trimmedPackets.slice(0, -1)
        baseObj = { ...baseObj, matchedPackets: trimmedPackets }
        bytes = utf8ByteLength(baseObj)
      }
      while (bytes > maxBytes && trimmedExpanded.length > 1) {
        trimmedExpanded = trimmedExpanded.slice(0, -1)
        baseObj = { ...baseObj, expandedDetails: trimmedExpanded }
        bytes = utf8ByteLength(baseObj)
      }
      return freezeCopy({ ...baseObj, byteLength: bytes })
    },

    onTemporalPacket(listener) {
      if (disposed) return () => {}
      temporalPacketListeners.add(listener)
      return () => {
        temporalPacketListeners.delete(listener)
      }
    },

    buildSpotlightProjection(maxBytes = 4096) {
      const capBytes = Math.max(512, Math.min(4096, Math.floor(maxBytes) || 4096))
      const activeIntents = [...intents.values()]
        .filter((i) => i.status === 'active')
        .slice(-4)
        .map((i) => ({ intentId: i.intentId, goal: i.goal.slice(0, 140), revision: i.revision }))
      const activeActivities = [...activities.values()]
        .slice(-5)
        .map((a) => ({ activityId: a.activityId, status: a.status, summary: a.summary.slice(0, 140) }))
      const bucketSummary = buildTemporalBucketSummary()
      /* Balanced cross-bucket selection: take newest packet per bucket first so high-FPS vision never hides channels/workers! */
      const crossBucketCandidates: Array<{ readonly bucketKey: string; readonly pkt: TemporalFoldedPacket }> = []
      const seenIds = new Set<string>()
      for (const [bKey, list] of temporalBuckets.entries()) {
        if (list.length === 0) continue
        const latest = list[list.length - 1]!
        if (!seenIds.has(latest.messageId)) {
          crossBucketCandidates.push({ bucketKey: bKey, pkt: latest })
          seenIds.add(latest.messageId)
        }
      }
      for (let i = recentTemporalPackets.length - 1; i >= 0 && crossBucketCandidates.length < 10; i -= 1) {
        const p = recentTemporalPackets[i]!
        if (seenIds.has(p.messageId)) continue
        crossBucketCandidates.push({ bucketKey: resolveTemporalBucketKey(p.nodeId), pkt: p })
        seenIds.add(p.messageId)
      }
      crossBucketCandidates.sort((a, b) => b.pkt.temporal.observedAt - a.pkt.temporal.observedAt)
      let pktCount = 8
      let recentFoldedPackets = crossBucketCandidates.slice(0, pktCount).map(({ bucketKey, pkt: p }) => ({
        messageId: p.messageId,
        bucketKey,
        tier: p.tier,
        nodeId: p.nodeId,
        stage: p.folded.stage,
        summary: p.folded.summary.slice(0, 160),
        observedAt: p.temporal.observedAt,
        deltaMs: p.temporal.deltaMs,
        ...(p.expandRef?.handleId ? { handleId: p.expandRef.handleId } : {}),
      }))
      const makeProj = () => ({
        frameRevision,
        generation,
        capturedAt,
        spotlight: {
          ...spotlight,
          recentShifts: spotlight.recentShifts.slice(-3),
        },
        bucketSummary,
        activeIntents,
        activeActivities,
        recentFoldedPackets,
      })
      let base = makeProj()
      let bytes = utf8ByteLength(base)
      while (bytes > capBytes && pktCount > 1) {
        pktCount -= 1
        recentFoldedPackets = recentFoldedPackets.slice(0, pktCount)
        base = makeProj()
        bytes = utf8ByteLength(base)
      }
      return freezeCopy({ ...base, byteLength: bytes })
    },

    evaluateProactiveSpeechGate(gateIn) {
      const ts = typeof gateIn.nowMs === 'number' && Number.isFinite(gateIn.nowMs) ? gateIn.nowMs : Date.now()
      if (typeof gateIn.expectedGeneration === 'number' && gateIn.expectedGeneration < generation) {
        return freezeCopy({ action: 'absorb-silently', reason: 'stale-generation', frameRevision, generation })
      }
      const isPromptedHigh = gateIn.mode === 'prompted-target' || Boolean(gateIn.highPriority)
      if (gateIn.humanBusy && !gateIn.highPriority) {
        return freezeCopy({ action: 'defer', reason: 'human-busy', frameRevision, generation })
      }
      if (gateIn.doNotDisturb && !gateIn.highPriority && gateIn.salienceScore < 0.95) {
        return freezeCopy({ action: 'absorb-silently', reason: 'dnd-active', frameRevision, generation })
      }
      const restraint = String(gateIn.proactiveRestraint || 'balanced').trim().toLowerCase()
      if (restraint === 'quiet' && !isPromptedHigh && gateIn.salienceScore < 0.9) {
        return freezeCopy({ action: 'absorb-silently', reason: 'restraint-quiet', frameRevision, generation })
      }
      const minScore = restraint === 'active' ? 0.5 : 0.7
      if (!isPromptedHigh && gateIn.salienceScore < minScore) {
        return freezeCopy({ action: 'absorb-silently', reason: 'below-salience-threshold', frameRevision, generation })
      }
      const cooldown = Math.max(0, Number(gateIn.cooldownMs) || 0)
      if (
        !isPromptedHigh &&
        cooldown > 0 &&
        typeof gateIn.lastProactiveSpokenAt === 'number' &&
        gateIn.lastProactiveSpokenAt > 0 &&
        ts - gateIn.lastProactiveSpokenAt < cooldown
      ) {
        return freezeCopy({ action: 'absorb-silently', reason: 'proactive-cooldown', frameRevision, generation })
      }
      return freezeCopy({
        action: 'speak-now',
        reason: isPromptedHigh ? 'high-priority-or-prompted-target' : 'salience-passed-gate',
        frameRevision,
        generation,
      })
    },

    registerParticipant(capabilities, listener) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      if (capabilities.principalId !== principalId) {
        return { ok: false, code: 'unauthorized', message: 'participant principalId mismatch', retryable: false }
      }
      const contextCheck = assertSupportedOp(capabilities, 'context')
      if (!contextCheck.ok) {
        return { ok: false, code: 'unsupported', message: 'participant must support context input', retryable: false }
      }
      const entry: RegisteredParticipant = {
        capabilities: freezeCopy(capabilities),
        allowedSet: new Set(capabilities.allowedClassifications),
        listener,
        active: true,
      }
      participants.set(capabilities.participantId, entry)
      const disposeParticipant = (): void => {
        if (!entry.active) return
        entry.active = false
        if (participants.get(capabilities.participantId) === entry) {
          participants.delete(capabilities.participantId)
        }
      }
      return { ok: true, value: disposeParticipant }
    },

    submitIntent(envelope, nowMs) {
      const admitted = admitEnvelope(envelope, nowMs)
      if (!admitted.ok) return admitted
      const env = admitted.value
      const payload = env.payload
      if (typeof payload.intentId !== 'string' || typeof payload.goal !== 'string') {
        recordRejection(env.messageId, env.participantId, 'invalid-envelope', 'invalid intent payload', nowMs)
        return { ok: false, code: 'invalid-envelope', message: 'invalid intent payload', retryable: false }
      }
      const prev = intents.get(payload.intentId)
      const nextIntent: WorkspaceIntent = {
        intentId: payload.intentId,
        goal: payload.goal,
        constraints: payload.constraints,
        revision: (prev?.revision ?? 0) + 1,
        sourceMessageId: env.messageId,
        status: payload.status ?? 'active',
        updatedAt: nowMs,
      }
      const budget = commitWithElasticBudget({
        nowMs,
        messageId: env.messageId,
        participantId: env.participantId,
        isCritical: true,
        protectedKeys: { intentId: payload.intentId },
        mutate: () => {
          intents.set(payload.intentId, nextIntent)
        },
      })
      if (!budget.ok) return budget
      commitEnvelope(env, nowMs)
      lastIntentMutationFrameRevision = frameRevision
      return { ok: true, value: buildFrame() }
    },

    submitActivity(envelope, nowMs) {
      const admitted = admitEnvelope(envelope, nowMs)
      if (!admitted.ok) return admitted
      const env = admitted.value
      const payload = env.payload
      const isTerminalOrControl = TERMINAL_ACTIVITY_STATUSES.has(String(payload.status || '').toLowerCase()) || activities.has(payload.activityId)
      const budget = commitWithElasticBudget({
        nowMs,
        messageId: env.messageId,
        participantId: env.participantId,
        isCritical: isTerminalOrControl,
        protectedKeys: { activityId: payload.activityId },
        mutate: () => {
          activities.set(payload.activityId, {
            activityId: payload.activityId,
            status: payload.status,
            summary: payload.summary,
            updatedAt: nowMs,
            taskRevision: env.taskRevision ?? 0,
          })
        },
      })
      if (!budget.ok) return budget
      commitEnvelope(env, nowMs)
      return { ok: true, value: buildFrame() }
    },

    submitSituationItem(envelope, nowMs) {
      const admitted = admitEnvelope(envelope, nowMs)
      if (!admitted.ok) return admitted
      const env = admitted.value
      const isCriticalSit = env.payload.status === 'removed' || env.payload.conflictKey !== null
      const budget = commitWithElasticBudget({
        nowMs,
        messageId: env.messageId,
        participantId: env.participantId,
        isCritical: isCriticalSit,
        protectedKeys: { situationId: env.payload.itemId },
        mutate: () => {
          applySituationItem(env, env.payload, nowMs)
        },
      })
      if (!budget.ok) return budget
      commitEnvelope(env, nowMs)
      if (env.payload.status === 'removed') {
        revokedEvidenceIds.add(env.payload.itemId)
        pruneSetToMax(revokedEvidenceIds, MAX_EVIDENCE_TRACKERS)
      } else {
        revokedEvidenceIds.delete(env.payload.itemId)
        evidenceVersions.set(env.payload.itemId, (evidenceVersions.get(env.payload.itemId) ?? 0) + 1)
        pruneMapToMax(evidenceVersions, MAX_EVIDENCE_TRACKERS)
      }
      /* Backward-compatible auto-bridge: mirror admitted SituationItem into bucketed TemporalFoldedPacket + expandRef
       * WITHOUT bumping frameRevision a second time or bloating the 16KB WorkspaceFrame! */
      try {
        const rawSourceHint = String(env.sessionId || env.payload.subject || env.provenance.originId || env.participantId || 'situation').trim()
        const bridgedBucket = resolveTemporalBucketKey(rawSourceHint)
        const fullSitText = String(env.provenance.summary || '').trim()
        const bridgeHandleId = `sit-handle:${env.payload.itemId}`
        if (fullSitText.length > 0 && !artifactHandles.has(bridgeHandleId)) {
          const savedRev = frameRevision
          workspace.registerArtifactHandle(
            {
              handleId: bridgeHandleId,
              sourceComponentId: bridgedBucket,
              modality: 'text',
              mimeType: 'text/plain',
              bytes: utf8ByteLength(fullSitText),
              capturedAt: env.occurredAt,
              expiresAt: Math.max(nowMs + 60_000, env.payload.validUntil || nowMs + 1_800_000),
              trustDomain: 'local-foreground',
              summary: fullSitText.slice(0, 220),
              availableRepresentations: ['derived', 'raw'],
              targetBinding: { itemId: env.payload.itemId, bucketKey: bridgedBucket, subject: env.payload.subject },
            },
            async (rep) => ({
              ok: true,
              handleId: bridgeHandleId,
              modality: 'text',
              mimeType: 'text/plain',
              representation: rep,
              text: rep === 'raw' ? fullSitText : fullSitText.slice(0, 220),
              bytes: utf8ByteLength(rep === 'raw' ? fullSitText : fullSitText.slice(0, 220)),
              capturedAt: env.occurredAt,
            }),
            nowMs,
          )
          frameRevision = savedRev
        }
        const prevObs = lastObservedAtByNode.get(bridgedBucket)
        const bridgedPkt = createTemporalFoldedPacket({
          messageId: `tfp-sit-${env.messageId}`,
          correlationId: env.correlationId,
          causationId: env.causationId,
          tier: bridgedBucket.startsWith('channel:') ? 'pipeline-pipeline' : 'component-gw',
          nodeId: bridgedBucket,
          generation: env.generation,
          observedAt: env.occurredAt,
          previousObservedAt: prevObs,
          durationMs: 0,
          expiresAt: Math.max(nowMs + 60_000, env.payload.validUntil || env.expiresAt),
          stage: env.payload.status ?? 'active',
          summary: fullSitText.slice(0, 220) || env.payload.subject,
          provenance: env.provenance.kind,
          evidenceIds: env.provenance.evidenceIds.length > 0 ? env.provenance.evidenceIds : [env.payload.itemId],
          ...(fullSitText.length > 0
            ? {
                expandRef: {
                  handleId: bridgeHandleId,
                  availableRepresentations: ['derived', 'raw'],
                  trustDomain: 'local-foreground',
                  byteLength: utf8ByteLength(fullSitText),
                },
              }
            : {}),
        })
        lastObservedAtByNode.set(bridgedBucket, prevObs !== undefined ? Math.max(prevObs, env.occurredAt) : env.occurredAt)
        pruneMapToMax(lastObservedAtByNode, MAX_NODE_CLOCKS)
        pushIntoTemporalBucket(bridgedBucket, bridgedPkt)
        recentTemporalPackets.push(bridgedPkt)
        while (recentTemporalPackets.length > MAX_TEMPORAL_PACKETS) recentTemporalPackets.shift()
      } catch {
        /* non-fatal auto-bridge */
      }
      return { ok: true, value: buildFrame() }
    },

    submitCandidate(envelope, nowMs) {
      const admitted = admitEnvelope(envelope, nowMs)
      if (!admitted.ok) return admitted
      const env = admitted.value
      const payload = env.payload
      /* Single self-identity zero-contradiction guard (System 2 dependency-premise re-validation):
       * Unrelated frameRevision bumps (vision frames/heartbeats) do NOT invalidate a valid System-2 candidate;
       * ONLY generation change, revoked/mutated evidence premises, or foreground intent mutation reject it! */
      if (
        typeof payload.basedOnGeneration === 'number' &&
        Number.isFinite(payload.basedOnGeneration) &&
        payload.basedOnGeneration < generation
      ) {
        const reason = `stale candidate based on generation=${payload.basedOnGeneration} < current=${generation}`
        recordRejection(env.messageId, env.participantId, 'stale-generation', reason, nowMs)
        return { ok: false, code: 'stale-generation', message: reason, retryable: false }
      }
      if (Array.isArray(payload.basedOnEvidenceIds) && payload.basedOnEvidenceIds.length > 0) {
        for (const rawEid of payload.basedOnEvidenceIds) {
          const eid = String(rawEid || '').trim()
          if (!eid) continue
          if (revokedEvidenceIds.has(eid)) {
            const reason = `candidate premise invalidated: evidence "${eid}" was revoked`
            recordRejection(env.messageId, env.participantId, 'evidence-revoked', reason, nowMs)
            return { ok: false, code: 'evidence-revoked', message: reason, retryable: false }
          }
          const expectedVer = payload.basedOnEvidenceRevisions?.[eid]
          const actualVer = evidenceVersions.get(eid)
          if (typeof expectedVer === 'number' && Number.isFinite(expectedVer) && actualVer !== undefined && actualVer > expectedVer) {
            const reason = `candidate premise invalidated: evidence "${eid}" revised (expected v${expectedVer}, current v${actualVer})`
            recordRejection(env.messageId, env.participantId, 'evidence-revoked', reason, nowMs)
            return { ok: false, code: 'evidence-revoked', message: reason, retryable: false }
          }
        }
      }
      if (typeof payload.basedOnFrameRevision === 'number' && Number.isFinite(payload.basedOnFrameRevision)) {
        const baseRev = payload.basedOnFrameRevision
        const targetIntent = payload.intentId ? intents.get(payload.intentId) : undefined
        const intentSuperseded =
          targetIntent !== undefined &&
          (targetIntent.status !== 'active' ||
            (typeof payload.basedOnIntentRevision === 'number' &&
              Number.isFinite(payload.basedOnIntentRevision) &&
              targetIntent.revision > payload.basedOnIntentRevision))
        const foregroundMutatedSinceSnapshot =
          baseRev < frameRevision && lastIntentMutationFrameRevision > baseRev
        if (intentSuperseded || foregroundMutatedSinceSnapshot) {
          const reason = `stale inference candidate based on frameRevision=${baseRev} (current=${frameRevision}, lastIntentMutation=${lastIntentMutationFrameRevision})`
          recordRejection(env.messageId, env.participantId, 'stale-frame-revision', reason, nowMs)
          return { ok: false, code: 'stale-frame-revision', message: reason, retryable: false }
        }
      }
      if (!candidates.has(payload.candidateId) && candidates.size >= limits.maxCandidates) {
        recordRejection(env.messageId, env.participantId, 'busy', 'candidate queue full', nowMs)
        return { ok: false, code: 'busy', message: 'candidate queue full', retryable: true }
      }
      const budget = commitWithElasticBudget({
        nowMs,
        messageId: env.messageId,
        participantId: env.participantId,
        isCritical: false,
        protectedKeys: { candidateId: payload.candidateId },
        mutate: () => {
          candidates.set(payload.candidateId, {
            candidateId: payload.candidateId,
            envelopeId: env.messageId,
            participantId: env.participantId,
            classification: env.classification,
            provenance: env.provenance,
            priority: payload.priority,
            taskId: env.taskId,
            intentId: payload.intentId ?? null,
            occurredAt: env.occurredAt,
            expiresAt: env.expiresAt,
            payloadSummary: payload.payloadSummary,
            detailRef: payload.detailRef ?? null,
            ...(typeof payload.basedOnFrameRevision === 'number' ? { basedOnFrameRevision: payload.basedOnFrameRevision } : {}),
          })
        },
      })
      if (!budget.ok) return budget
      commitEnvelope(env, nowMs)
      return { ok: true, value: buildFrame() }
    },

    selectFocus(nowMs) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      if (broadcasting) {
        return { ok: false, code: 'busy', message: 're-entrant broadcast rejected', retryable: true }
      }
      for (const [id, cand] of candidates) {
        if (cand.expiresAt <= nowMs) candidates.delete(id)
      }
      const activeIntentIds = new Set<Id>()
      for (const intent of intents.values()) {
        if (intent.status === 'active') activeIntentIds.add(intent.intentId)
      }
      const ranked = [...candidates.values()].sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority
        const aRel = a.intentId !== null && activeIntentIds.has(a.intentId) ? 1 : 0
        const bRel = b.intentId !== null && activeIntentIds.has(b.intentId) ? 1 : 0
        if (bRel !== aRel) return bRel - aRel
        if (b.occurredAt !== a.occurredAt) return b.occurredAt - a.occurredAt
        return compareStr(a.candidateId, b.candidateId)
      })

      const effectiveFocusCapBytes = computeEffectiveFocusBytes(nowMs)
      const nextFocus: WorkspaceCandidate[] = []
      const nextPeripheral: PeripheralSummary[] = []
      let focusBytes = 2
      for (const cand of ranked) {
        const entryBytes = utf8ByteLength(cand) + 1
        if (nextFocus.length < limits.maxFocusItems && focusBytes + entryBytes <= effectiveFocusCapBytes) {
          nextFocus.push(cand)
          focusBytes += entryBytes
        } else if (nextPeripheral.length < limits.maxPeripheralItems) {
          nextPeripheral.push({
            candidateId: cand.candidateId,
            participantId: cand.participantId,
            classification: cand.classification,
            summary: cand.payloadSummary,
            occurredAt: cand.occurredAt,
          })
        }
      }

      /* Enforce EAW frame ceiling on selectFocus too: trim peripheral then focus tail if frame would exceed hardCeilingBytes */
      const commitFocus = (candFocus: WorkspaceCandidate[], candPeripheral: PeripheralSummary[]): GuardResult<WorkspaceFrame> =>
        commitWithElasticBudget({
          nowMs,
          messageId: `select-focus-${frameRevision + 1}-${nowMs}`,
          participantId: principalId,
          isCritical: true,
          mutate: () => {
            focus = candFocus
            peripheral = candPeripheral
            /* Track attention count strictly for observability; NEVER alter provenance kind or confidence. */
            for (const selected of candFocus) {
              if (selected.detailRef !== null) {
                const item = situation.get(selected.detailRef)
                if (item !== undefined) {
                  situation.set(selected.detailRef, {
                    ...item,
                    attentionCount: item.attentionCount + 1,
                  })
                }
              }
            }
          },
        })

      let focusRes = commitFocus(nextFocus, nextPeripheral)
      while (!focusRes.ok && nextPeripheral.length > 0) {
        nextPeripheral.pop()
        focusRes = commitFocus(nextFocus, nextPeripheral)
      }
      while (!focusRes.ok && nextFocus.length > 0) {
        nextFocus.pop()
        focusRes = commitFocus(nextFocus, nextPeripheral)
      }
      if (!focusRes.ok) {
        return focusRes
      }
      frameRevision += 1
      capturedAt = nowMs

      /* GWT Spotlight Competition & Hysteresis Shift:
       * Stay locked onto current focal target during hold window unless a competing signal exceeds
       * salienceScore + spotlightShiftMargin (or high-salience >= 90), avoiding jitter on background noise. */
      const topFocus = nextFocus[0]
      if (topFocus) {
        const curStillPresent =
          spotlight.candidateId !== null && nextFocus.some((c) => c.candidateId === spotlight.candidateId)
        const isSameTarget = spotlight.candidateId === topFocus.candidateId || spotlight.targetId === topFocus.candidateId
        const withinHold = nowMs < spotlight.holdUntil
        const strongPreempt =
          topFocus.priority >= 90 || topFocus.priority >= spotlight.salienceScore + spotlightShiftMargin
        const shouldShift =
          spotlight.targetId === null ||
          !curStillPresent ||
          (!isSameTarget && (strongPreempt || (!withinHold && topFocus.priority > spotlight.salienceScore)))
        if (shouldShift) {
          const sid = extractSessionIdFromCandidate(topFocus)
          commitSpotlightTransition({
            targetId: sid ?? topFocus.candidateId,
            targetKind: sid ? 'session' : 'candidate',
            sessionId: sid,
            candidateId: topFocus.candidateId,
            label: topFocus.payloadSummary.slice(0, 80) || topFocus.candidateId,
            salienceScore: topFocus.priority,
            reason:
              spotlight.targetId === null
                ? 'initial-focus'
                : strongPreempt
                  ? 'salience-preempt'
                  : !curStillPresent
                    ? 'previous-cleared'
                    : 'post-hold-competition',
            holdMs: spotlightHoldMs,
            nowMs,
          })
        }
      }
      const frame = buildFrame()

      const roundDeliveries: DeliveryRecord[] = []
      const snapshotParticipants = [...participants.values()]
      broadcasting = true
      try {
        for (const participant of snapshotParticipants) {
          if (!participant.active || disposed) continue
          const allowedFocus = frame.focus.filter((item) => participant.allowedSet.has(item.classification))
          const allowedPeripheral = frame.peripheral.filter((item) => participant.allowedSet.has(item.classification))
          if (allowedFocus.length === 0 && allowedPeripheral.length === 0) continue

          seq += 1
          const deliveryId = `dlv-${frameRevision}-${seq}`
          const projectionId = `proj-${frameRevision}-${seq}`
          const projection: WorkspaceProjection = freezeCopy({
            projectionId,
            deliveryId,
            recipientId: participant.capabilities.participantId,
            principalId,
            generation,
            frameRevision,
            capturedAt: nowMs,
            intents: frame.intents,
            focus: allowedFocus,
            peripheral: allowedPeripheral,
          })

          const record: DeliveryRecord = freezeCopy({
            deliveryId,
            projectionId,
            recipientId: participant.capabilities.participantId,
            frameRevision,
            generation,
            itemCount: allowedFocus.length,
            received: false,
            applied: false,
            quiescent: false,
            reintegrated: false,
            receipts: [],
          })
          deliveryByProjection.set(projectionId, record)
          while (deliveryByProjection.size > MAX_DELIVERY_LOG) {
            const oldestProj = deliveryByProjection.keys().next().value
            if (oldestProj === undefined) break
            deliveryByProjection.delete(oldestProj)
          }

          if (participant.listener !== undefined && participant.active && !disposed) {
            const inlineReceipt = participant.listener(projection)
            if (inlineReceipt !== undefined) {
              applyReceipt(inlineReceipt, nowMs)
            }
          }
          roundDeliveries.push(deliveryByProjection.get(projectionId)!)
        }
      } finally {
        broadcasting = false
      }

      return { ok: true, value: { frame, deliveries: roundDeliveries } }
    },

    recordReceipt(receipt, nowMs) {
      return applyReceipt(receipt, nowMs)
    },

    requestControl(participantId, op, requestMessageId, nowMs) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      const participant = participants.get(participantId)
      if (participant === undefined || !participant.active) {
        return { ok: false, code: 'unauthorized', message: 'unknown or inactive participant', retryable: false }
      }
      const supported = assertSupportedOp(participant.capabilities, op)
      if (!supported.ok) return supported
      seq += 1
      const receipt = createReceipt({
        state: 'receive',
        receiptId: `ctrl-rcpt-${seq}`,
        requestMessageId,
        correlationId: requestMessageId,
        participantId,
        targetId: participantId,
        frameRevision,
        generation,
        recordedAt: nowMs,
        disposition: 'accepted',
      })
      return { ok: true, value: receipt }
    },

    reintegrateResult(envelope, projectionId, nowMs) {
      const delivery = deliveryByProjection.get(projectionId)
      if (delivery === undefined) {
        recordRejection(envelope.messageId, envelope.participantId, 'invalid-envelope', 'unknown projectionId', nowMs)
        return { ok: false, code: 'invalid-envelope', message: 'unknown projectionId', retryable: false }
      }
      if (delivery.recipientId !== envelope.participantId) {
        recordRejection(envelope.messageId, envelope.participantId, 'unauthorized', 'reintegration participant mismatch', nowMs)
        return { ok: false, code: 'unauthorized', message: 'reintegration participant mismatch', retryable: false }
      }
      const admitted = admitEnvelope(envelope, nowMs)
      if (!admitted.ok) return admitted
      const env = admitted.value
      const payload = env.payload
      const isTerminalOrKnown =
        TERMINAL_ACTIVITY_STATUSES.has(String(payload.status || '').toLowerCase()) || activities.has(payload.activityId)
      const budget = commitWithElasticBudget({
        nowMs,
        messageId: env.messageId,
        participantId: env.participantId,
        isCritical: isTerminalOrKnown,
        protectedKeys: {
          activityId: payload.activityId,
          ...(payload.item ? { situationId: payload.item.itemId } : {}),
        },
        mutate: () => {
          activities.set(payload.activityId, {
            activityId: payload.activityId,
            status: payload.status,
            summary: payload.summary,
            updatedAt: nowMs,
            taskRevision: env.taskRevision ?? 0,
          })
          if (payload.item !== undefined) {
            applySituationItem(env, payload.item, nowMs)
          }
        },
      })
      if (!budget.ok) return budget
      commitEnvelope(env, nowMs)
      deliveryByProjection.set(
        projectionId,
        freezeCopy({ ...delivery, reintegrated: true }),
      )
      return { ok: true, value: buildFrame() }
    },

    advanceGeneration(nextGeneration, nowMs) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      if (!Number.isSafeInteger(nextGeneration) || nextGeneration <= generation) {
        return { ok: false, code: 'stale-generation', message: 'generation must strictly increase', retryable: false }
      }
      generation = nextGeneration
      frameRevision += 1
      capturedAt = nowMs
      return { ok: true, value: buildFrame() }
    },

    getSpotlight: () => spotlight,

    focusSpotlight(input) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      const targetId = String(input.targetId || '').trim()
      if (!targetId) {
        return { ok: false, code: 'invalid-envelope', message: 'spotlight targetId is required', retryable: false }
      }
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const nextSalience =
        typeof input.salienceScore === 'number' && Number.isFinite(input.salienceScore) ? input.salienceScore : 85
      const holdingCurrent =
        input.force !== true &&
        spotlight.targetId !== null &&
        spotlight.targetId !== targetId &&
        ts < spotlight.holdUntil
      if (holdingCurrent && nextSalience < spotlight.salienceScore + spotlightShiftMargin) {
        return { ok: true, value: spotlight }
      }
      frameRevision += 1
      capturedAt = ts
      const next = commitSpotlightTransition({
        targetId,
        targetKind: input.targetKind ?? (input.sessionId ? 'session' : 'candidate'),
        sessionId: input.sessionId ? String(input.sessionId).trim() : null,
        candidateId: input.candidateId ? String(input.candidateId).trim() : null,
        label: String(input.label || targetId).trim(),
        salienceScore: nextSalience,
        reason: String(input.reason || 'explicit-focus').trim(),
        holdMs: typeof input.holdMs === 'number' && Number.isFinite(input.holdMs) ? input.holdMs : spotlightHoldMs,
        nowMs: ts,
      })
      return { ok: true, value: next }
    },

    async evaluateSelfDrivenGoal(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      selfDrivenSeq += 1
      const decisionId = `gw-goal-${ts}-${selfDrivenSeq}`
      if (disposed) {
        return freezeCopy({
          ok: false,
          code: 'disposed',
          decisionId,
          frameRevision,
          action: 'absorb-silently',
          discoveredIntent: null,
          routerDirective: null,
          languageCandidate: null,
          reason: 'workspace-disposed',
          evaluatedAt: ts,
        })
      }
      /* R-3 / §14.7 Mechanical basedOnFrameRevision Guard: stale background inference NEVER overrides newer foreground intent. */
      if (
        typeof input.basedOnFrameRevision === 'number' &&
        Number.isFinite(input.basedOnFrameRevision) &&
        input.basedOnFrameRevision < lastIntentMutationFrameRevision
      ) {
        recordRejection(
          decisionId,
          input.sourceId,
          'stale-frame-revision',
          `self-driven goal evaluation basedOnFrameRevision=${input.basedOnFrameRevision} < lastIntentMutationFrameRevision=${lastIntentMutationFrameRevision}`,
          ts,
        )
        return freezeCopy({
          ok: false,
          code: 'stale-frame-revision',
          decisionId,
          frameRevision,
          action: 'absorb-silently',
          discoveredIntent: null,
          routerDirective: null,
          languageCandidate: null,
          reason: 'stale-frame-revision',
          evaluatedAt: ts,
        })
      }

      const maxDepth =
        typeof input.maxLineageDepth === 'number' && Number.isFinite(input.maxLineageDepth) && input.maxLineageDepth >= 1
          ? Math.floor(input.maxLineageDepth)
          : limits.maxLineageDepth
      const maxRuns =
        typeof input.maxRunsPerLineage === 'number' && Number.isFinite(input.maxRunsPerLineage) && input.maxRunsPerLineage >= 1
          ? Math.floor(input.maxRunsPerLineage)
          : limits.maxRunsPerLineage
      const rawLineageKey = typeof input.lineageId === 'string' && input.lineageId.trim() ? input.lineageId.trim() : null
      const rawDepth = typeof input.lineageDepth === 'number' && Number.isFinite(input.lineageDepth) ? Math.floor(input.lineageDepth) : 0
      /* Anti-perpetual-motion mechanical wall: self-driven thoughts MUST inherit ancestor root lineageId
       * & increment lineageDepth; forging a fresh root lineageId CANNOT reset budget! */
      const parentEntry =
        (typeof input.parentDecisionId === 'string' && input.parentDecisionId.trim()
          ? decisionLineageMap.get(input.parentDecisionId.trim())
          : undefined) ??
        decisionLineageMap.get(String(input.sourceId || '').trim())
      const isSelfOriginated =
        input.triggerKind === 'self-thought' ||
        input.originatedFromSelfDriven === true ||
        parentEntry !== undefined ||
        /^(?:gw-goal-|gw-discovered-)/.test(String(input.sourceId || ''))
      /* G1 (IR-2A): Per-activity/root lineage budget isolation — retired global lastSelfDrivenRootLineageId fallback so unrelated activities NEVER cross-contaminate! */
      const effectiveLineageKey: Id | null = isSelfOriginated
        ? (parentEntry?.rootLineageId ?? rawLineageKey ?? (input.sourceId ? `self-root:${String(input.sourceId).trim()}` : 'gw-self-root-lineage'))
        : rawLineageKey
      const effectiveDepth = isSelfOriginated
        ? Math.max(rawDepth, (parentEntry?.depth ?? 0) + 1)
        : rawDepth
      const currLineageRuns = effectiveLineageKey ? (lineageRunCounts.get(effectiveLineageKey) ?? 0) : 0
      if (effectiveDepth > maxDepth || currLineageRuns >= maxRuns) {
        recordRejection(
          decisionId,
          input.sourceId,
          'lineage-budget-exhausted',
          `self-driven lineage budget exhausted (lineage=${effectiveLineageKey ?? 'none'}, depth=${effectiveDepth}/${maxDepth}, runs=${currLineageRuns}/${maxRuns})`,
          ts,
        )
        pushCausalEntry({
          messageId: decisionId,
          causationId: input.parentDecisionId ?? null,
          correlationId: effectiveLineageKey ?? decisionId,
          ...(effectiveLineageKey ? { lineageId: effectiveLineageKey } : {}),
          stage: 'gw-self-driven-rejected',
          dataPurpose: 'internal-record',
          timestampMs: ts,
        })
        return freezeCopy({
          ok: false,
          code: 'lineage-budget-exhausted',
          decisionId,
          frameRevision,
          action: 'absorb-silently',
          discoveredIntent: null,
          routerDirective: null,
          languageCandidate: null,
          reason: 'lineage-budget-exhausted',
          evaluatedAt: ts,
        })
      }
      if (effectiveLineageKey) {
        lineageRunCounts.set(effectiveLineageKey, currLineageRuns + 1)
        pruneMapToMax(lineageRunCounts, MAX_LINEAGE_TRACKERS)
      }
      decisionLineageMap.set(decisionId, {
        rootLineageId: effectiveLineageKey ?? decisionId,
        depth: effectiveDepth,
      })
      if (decisionLineageMap.size > 256) {
        const oldestKey = decisionLineageMap.keys().next().value
        if (oldestKey) decisionLineageMap.delete(oldestKey)
      }
      const evidenceDigest = `${String(input.summary || '').trim().slice(0, 180)}|${(input.evidenceHandleIds ?? []).join(',')}`
      if (
        isSelfOriginated &&
        effectiveLineageKey &&
        lastEvidenceDigestByLineage.get(effectiveLineageKey) === evidenceDigest
      ) {
        pushCausalEntry({
          messageId: decisionId,
          causationId: input.parentDecisionId ?? null,
          correlationId: effectiveLineageKey,
          lineageId: effectiveLineageKey,
          stage: 'gw-self-driven-absorbed',
          dataPurpose: 'internal-record',
          timestampMs: ts,
        })
        return freezeCopy({
          ok: true,
          code: 'ok',
          decisionId,
          frameRevision,
          action: 'absorb-silently',
          discoveredIntent: null,
          routerDirective: null,
          languageCandidate: null,
          reason: 'no-substantive-new-evidence',
          evaluatedAt: ts,
        })
      }
      if (effectiveLineageKey) {
        lastEvidenceDigestByLineage.set(effectiveLineageKey, evidenceDigest)
        pruneMapToMax(lastEvidenceDigestByLineage, MAX_LINEAGE_TRACKERS)
      }
      pushCausalEntry({
        messageId: decisionId,
        causationId: input.parentDecisionId ?? null,
        correlationId: effectiveLineageKey ?? decisionId,
        ...(effectiveLineageKey ? { lineageId: effectiveLineageKey } : {}),
        stage: 'gw-self-driven-evaluated',
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })

      const activeIntents = [...intents.values()].filter((i) => i.status === 'active')
      const openActivities = [...activities.values()].filter(
        (a) => a.status !== 'completed' && a.status !== 'cancelled' && a.status !== 'failed',
      )
      const frameBefore = buildFrame()

      let proposal: SelfDrivenGoalProposal | null = null
      if (typeof input.proposeNextStep === 'function') {
        try {
          proposal = await input.proposeNextStep({
            frame: frameBefore,
            activeIntents,
            openActivities,
            trigger: input,
          })
        } catch {
          proposal = null
        }
        /* Re-verify basedOnFrameRevision AFTER async cognitive step to prevent stale-state overwrite! */
        if (
          disposed ||
          (typeof input.basedOnFrameRevision === 'number' &&
            Number.isFinite(input.basedOnFrameRevision) &&
            input.basedOnFrameRevision < lastIntentMutationFrameRevision)
        ) {
          recordRejection(decisionId, input.sourceId, 'stale-frame-revision', 'foreground intent mutated during async goal discovery', ts)
          return freezeCopy({
            ok: false,
            code: disposed ? 'disposed' : 'stale-frame-revision',
            decisionId,
            frameRevision,
            action: 'absorb-silently',
            discoveredIntent: null,
            routerDirective: null,
            languageCandidate: null,
            reason: disposed ? 'workspace-disposed' : 'stale-frame-revision-post-await',
            evaluatedAt: ts,
          })
        }
      }

      const cleanSummary = String(input.summary || '').trim().slice(0, 260)
      const evidenceHandleIds = Array.isArray(input.evidenceHandleIds)
        ? input.evidenceHandleIds.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 8)
        : []
      const primaryIntent = activeIntents[activeIntents.length - 1] ?? null

      if (!proposal) {
        if (primaryIntent && (input.triggerKind === 'session-completed' || input.triggerKind === 'topology-completed' || input.triggerKind === 'session-blocked')) {
          const isBlocked = input.triggerKind === 'session-blocked' || input.outcomeStatus === 'blocked' || input.outcomeStatus === 'failed'
          proposal = {
            action: 'continue-and-speak',
            nextIntentId: primaryIntent.intentId,
            nextGoal: primaryIntent.goal,
            targetSessionId: input.sessionId ?? null,
            routeInstruction: isBlocked
              ? `阶段遇到阻塞或异常（${cleanSummary}），请对照活跃目标「${primaryIntent.goal}」评估替代方案或补齐条件后继续推进。`
              : `子阶段已完成（${cleanSummary}），请对照未闭环目标「${primaryIntent.goal}」规划并派发下一步动作直至彻底闭环。`,
            speechSummary: isBlocked
              ? `「${input.sourceId}」这边遇到一点卡点：${cleanSummary.slice(0, 90)}，我正在评估下一步处理。`
              : `「${input.sourceId}」这一步已经完成，我正接着推进「${primaryIntent.goal.slice(0, 48)}」的下一步。`,
            displayArtifactRef: evidenceHandleIds[0] ?? null,
            reason: isBlocked ? 'active-intent-unclosed-on-block' : 'active-intent-unclosed-on-completion',
          }
        } else if (input.triggerKind === 'spotlight-shift' && primaryIntent) {
          proposal = {
            action: 'continue-goal',
            nextIntentId: primaryIntent.intentId,
            nextGoal: primaryIntent.goal,
            targetSessionId: input.sessionId ?? null,
            routeInstruction: `聚光灯已切至新显著信号（${cleanSummary}），请结合活跃目标「${primaryIntent.goal}」协调执行。`,
            reason: 'spotlight-shift-with-active-intent',
          }
        } else if (input.triggerKind === 'session-completed' || input.triggerKind === 'topology-completed' || input.triggerKind === 'session-blocked') {
          proposal = {
            action: 'speak-to-user',
            speechSummary: cleanSummary || `任务 ${input.sourceId} 已更新状态。`,
            displayArtifactRef: evidenceHandleIds[0] ?? null,
            reason: 'standalone-completion-report',
          }
        } else {
          proposal = {
            action: 'absorb-silently',
            reason: 'no-active-intent-follow-up-needed',
          }
        }
      }

      let discoveredIntent: WorkspaceIntent | null = null
      if (
        (proposal.action === 'continue-goal' || proposal.action === 'continue-and-speak') &&
        typeof proposal.nextGoal === 'string' &&
        proposal.nextGoal.trim().length > 0
      ) {
        const nextIntentId = (proposal.nextIntentId || `gw-discovered-${ts}-${selfDrivenSeq}`).trim()
        const existingIntent = intents.get(nextIntentId)
        const nextIntent: WorkspaceIntent = freezeCopy({
          intentId: nextIntentId,
          goal: proposal.nextGoal.trim().slice(0, 240),
          constraints: existingIntent ? existingIntent.constraints : { origin: 'gw-self-driven', sourceId: input.sourceId },
          revision: existingIntent ? existingIntent.revision + 1 : 1,
          sourceMessageId: decisionId,
          status: 'active',
          updatedAt: ts,
        })
        const intentBudget = commitWithElasticBudget({
          nowMs: ts,
          messageId: decisionId,
          participantId: input.sourceId,
          isCritical: true,
          protectedKeys: { intentId: nextIntentId },
          mutate: () => {
            intents.set(nextIntentId, nextIntent)
          },
        })
        if (!intentBudget.ok) {
          return freezeCopy({
            ok: false,
            code: intentBudget.code === 'busy' ? 'busy' : 'payload-too-large',
            decisionId,
            frameRevision,
            action: 'absorb-silently',
            discoveredIntent: null,
            routerDirective: null,
            languageCandidate: null,
            reason: intentBudget.message,
            evaluatedAt: ts,
          })
        }
        discoveredIntent = nextIntent
        frameRevision += 1
        capturedAt = ts
        lastIntentMutationFrameRevision = frameRevision
      }

      /* Shift spotlight toward the discovered goal/source when advancing work or surfacing high-salience completion. */
      if (proposal.action !== 'absorb-silently') {
        commitSpotlightTransition({
          targetId: input.sessionId ?? input.topologyId ?? input.sourceId,
          targetKind: input.sessionId ? 'session' : input.topologyId ? 'topology' : 'intent',
          sessionId: input.sessionId ?? null,
          candidateId: null,
          label: (discoveredIntent?.goal || cleanSummary || input.sourceId).slice(0, 80),
          salienceScore: proposal.action === 'continue-and-speak' ? 88 : 82,
          reason: `self-driven:${proposal.reason}`,
          holdMs: spotlightHoldMs,
          nowMs: ts,
        })
      }

      const routerDirective =
        proposal.action === 'continue-goal' || proposal.action === 'continue-and-speak'
          ? freezeCopy({
              intentId: discoveredIntent?.intentId ?? primaryIntent?.intentId ?? null,
              goal: (discoveredIntent?.goal || proposal.nextGoal || primaryIntent?.goal || cleanSummary).slice(0, 240),
              targetSessionId: proposal.targetSessionId !== undefined ? proposal.targetSessionId : (input.sessionId ?? null),
              instruction: String(proposal.routeInstruction || `围绕目标继续推进：${cleanSummary}`).slice(0, 600),
              evidenceHandleIds,
            })
          : null

      const languageCandidate =
        proposal.action === 'speak-to-user' || proposal.action === 'continue-and-speak'
          ? freezeCopy({
              summary: String(proposal.speechSummary || cleanSummary).slice(0, 240),
              displayArtifactRef: proposal.displayArtifactRef ?? evidenceHandleIds[0] ?? null,
              basedOnFrameRevision: frameRevision,
            })
          : null

      const decision: SelfDrivenGoalDecision = freezeCopy({
        ok: true,
        code: 'ok',
        decisionId,
        frameRevision,
        action: proposal.action,
        discoveredIntent,
        routerDirective,
        languageCandidate,
        reason: proposal.reason,
        evaluatedAt: ts,
      })
      for (const listener of [...selfDrivenListeners]) {
        try {
          listener(decision)
        } catch {
          /* isolate listener error */
        }
      }
      return decision
    },

    onSelfDrivenDecision(listener) {
      selfDrivenListeners.add(listener)
      return () => {
        selfDrivenListeners.delete(listener)
      }
    },

    emitExternalChannelReply(outboundEnv) {
      if (disposed || admissionBlocked) {
        return { ok: false, code: 'gw-unavailable', reason: disposed ? 'workspace-disposed' : 'gw-admission-blocked' }
      }
      const checked = guardExternalChannelOutbound(outboundEnv)
      if (!checked.ok) {
        recordRejection(
          outboundEnv?.messageId ?? null,
          outboundEnv?.targetChannel ?? null,
          checked.code,
          checked.reason,
          Date.now(),
        )
        return checked
      }
      for (const listener of [...externalChannelListeners]) {
        try {
          listener(checked.envelope)
        } catch {
          /* isolate external channel listener error */
        }
      }
      return checked
    },

    onExternalChannelReply(listener) {
      if (disposed) return () => {}
      externalChannelListeners.add(listener)
      return () => {
        externalChannelListeners.delete(listener)
      }
    },

    registerArtifactHandle(meta, resolver, nowMs = Date.now()) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      pruneExpiredHandles(nowMs)
      if (!meta || typeof meta !== 'object') {
        return { ok: false, code: 'invalid-envelope', message: 'artifact handle metadata must be an object', retryable: false }
      }
      if (meta.secret === true || hasSecretMarkerOrCredentialKey(meta) || containsCredentialOrBinaryInHandle(meta)) {
        recordRejection(meta.handleId ?? null, meta.sourceComponentId ?? null, 'secret-prohibited', 'R-5: secret or inline binary payload forbidden in workspace artifact handle', nowMs)
        return { ok: false, code: 'secret-prohibited', message: 'R-5: secret or inline binary payload forbidden in workspace artifact handle', retryable: false }
      }
      const handleId = typeof meta.handleId === 'string' ? meta.handleId.trim() : ''
      const sourceComponentId = typeof meta.sourceComponentId === 'string' ? meta.sourceComponentId.trim() : ''
      if (!handleId || !sourceComponentId || !ARTIFACT_MODALITIES.has(meta.modality)) {
        return { ok: false, code: 'invalid-envelope', message: 'invalid handleId, sourceComponentId, or modality', retryable: false }
      }
      if (!Number.isFinite(meta.expiresAt) || meta.expiresAt <= nowMs) {
        return { ok: false, code: 'expired', message: 'artifact handle already expired', retryable: false }
      }
      const reps = Array.isArray(meta.availableRepresentations)
        ? meta.availableRepresentations.filter((r): r is ArtifactRepresentation => ARTIFACT_REPS.has(r))
        : []
      const cleanSummary = String(meta.summary || '').trim().slice(0, 200)
      if (SECRET_KEY_RE.test(cleanSummary) && /(?:sk-|ghp_|Bearer\s+[A-Za-z0-9])/i.test(cleanSummary)) {
        return { ok: false, code: 'secret-prohibited', message: 'R-5: secret token pattern rejected in handle summary', retryable: false }
      }
      const normalized: ArtifactHandleMetadata = freezeCopy({
        handleId,
        sourceComponentId,
        modality: meta.modality,
        mimeType: String(meta.mimeType || 'application/octet-stream').trim().slice(0, 96),
        bytes: Math.max(0, Number.isFinite(meta.bytes) ? Math.floor(meta.bytes) : 0),
        capturedAt: Number.isFinite(meta.capturedAt) ? meta.capturedAt : nowMs,
        ...(meta.targetBinding !== undefined ? { targetBinding: meta.targetBinding } : {}),
        availableRepresentations: reps.length > 0 ? reps : ['derived'],
        summary: cleanSummary,
        trustDomain: String(meta.trustDomain || 'local-private').trim().slice(0, 64),
        expiresAt: meta.expiresAt,
      })
      const { bucketKey, channel } = resolveArtifactBucketKey(normalized)
      removeHandleInternal(handleId)
      if (!artifactBuckets.has(bucketKey) && artifactBuckets.size >= MAX_ARTIFACT_BUCKETS) {
        /* Evict only the stalest idle bucket if bucket ceiling is exceeded. */
        let stalestKey: string | null = null
        let stalestTs = Number.POSITIVE_INFINITY
        for (const [bKey, bIds] of artifactBuckets.entries()) {
          const newestId = bIds[bIds.length - 1]
          const ts = newestId ? (artifactHandles.get(newestId)?.meta.capturedAt ?? 0) : 0
          if (ts < stalestTs) {
            stalestTs = ts
            stalestKey = bKey
          }
        }
        if (stalestKey) {
          for (const id of [...(artifactBuckets.get(stalestKey) ?? [])]) {
            removeHandleInternal(id)
          }
        }
      }
      let bucket = artifactBuckets.get(bucketKey)
      if (!bucket) {
        bucket = []
        artifactBuckets.set(bucketKey, bucket)
      }
      artifactHandles.set(handleId, { bucketKey, channel, meta: normalized, ...(resolver ? { resolver } : {}) })
      revokedEvidenceIds.delete(handleId)
      evidenceVersions.set(handleId, (evidenceVersions.get(handleId) ?? 0) + 1)
      pruneMapToMax(evidenceVersions, MAX_EVIDENCE_TRACKERS)
      bucket.push(handleId)
      /* Per-bucket FIFO eviction: high-frequency camera frames NEVER evict screen or upload handles! */
      while (bucket.length > MAX_HANDLES_PER_BUCKET) {
        const oldestKey = bucket.shift()
        if (!oldestKey || oldestKey === handleId) break
        artifactHandles.delete(oldestKey)
      }
      frameRevision += 1
      capturedAt = nowMs
      return { ok: true, value: normalized }
    },

    async readArtifactHandle(handleId, representation, nowMs = Date.now(), callerTrustDomain) {
      if (disposed) {
        return Object.freeze({ ok: false, handleId, error: 'workspace-disposed' })
      }
      pruneExpiredHandles(nowMs)
      const cleanId = String(handleId || '').trim()
      let entry = artifactHandles.get(cleanId)
      /* Support stable channel aliases (latest:screen, latest:camera, latest:video, latest:upload, etc.). */
      if (!entry && cleanId.toLowerCase().startsWith('latest:')) {
        const rawChan = cleanId.slice('latest:'.length).trim().toLowerCase()
        const targetChan = rawChan === 'video' || rawChan === 'cam' ? 'camera' : rawChan === 'file' ? 'upload' : rawChan
        let bestEntry:
          | { readonly bucketKey: string; readonly channel: string; readonly meta: ArtifactHandleMetadata; readonly resolver?: ArtifactHandleResolver }
          | undefined
        for (const candidate of artifactHandles.values()) {
          if (candidate.channel !== targetChan) continue
          if (!bestEntry || candidate.meta.capturedAt >= bestEntry.meta.capturedAt) {
            bestEntry = candidate
          }
        }
        entry = bestEntry
      }
      if (!entry) {
        return Object.freeze({ ok: false, handleId, error: 'artifact-handle-not-found-or-expired' })
      }
      /* DS P2 #5: Balance local on-demand vision reads vs R-5 cross-trustDomain protection.
       * Local trusted domains (local-private / local-foreground / local-trusted) may read local handles on demand;
       * external or mismatched lower-trust domains are mechanically denied with explicit permission error! */
      if (typeof callerTrustDomain === 'string' && callerTrustDomain.trim().length > 0) {
        const callerTd = callerTrustDomain.trim().toLowerCase()
        const handleTd = String(entry.meta.trustDomain || 'local-private').trim().toLowerCase()
        const isLocalTrusted = (td: string): boolean =>
          td === 'local-private' || td === 'local-foreground' || td === 'local-trusted'
        const allowed = callerTd === handleTd || (isLocalTrusted(callerTd) && isLocalTrusted(handleTd))
        if (!allowed) {
          recordRejection(
            entry.meta.handleId,
            callerTrustDomain,
            'unauthorized',
            `trust-domain-denied: caller=${callerTd} cannot read handle trustDomain=${handleTd}`,
            nowMs,
          )
          return Object.freeze({
            ok: false,
            handleId: entry.meta.handleId,
            modality: entry.meta.modality,
            error: `unauthorized:trust-domain-denied:${callerTd}->${handleTd}`,
          })
        }
      }
      const requestedRep: ArtifactRepresentation =
        representation && ARTIFACT_REPS.has(representation)
          ? representation
          : entry.meta.availableRepresentations.includes('derived')
            ? 'derived'
            : entry.meta.availableRepresentations[0] ?? 'derived'
      if (!entry.meta.availableRepresentations.includes(requestedRep)) {
        return Object.freeze({
          ok: false,
          handleId: entry.meta.handleId,
          representation: requestedRep,
          modality: entry.meta.modality,
          error: `representation-unavailable:${requestedRep}`,
        })
      }
      if (typeof entry.resolver === 'function') {
        try {
          const resolved = await entry.resolver(requestedRep)
          return Object.freeze({
            ...resolved,
            ok: Boolean(resolved?.ok),
            handleId: entry.meta.handleId,
            representation: requestedRep,
            modality: resolved?.modality ?? entry.meta.modality,
            mimeType: resolved?.mimeType ?? entry.meta.mimeType,
            bytes: resolved?.bytes ?? entry.meta.bytes,
            capturedAt: resolved?.capturedAt ?? entry.meta.capturedAt,
            ...(entry.meta.targetBinding !== undefined ? { targetBinding: entry.meta.targetBinding } : {}),
          })
        } catch (err) {
          return Object.freeze({
            ok: false,
            handleId: entry.meta.handleId,
            representation: requestedRep,
            modality: entry.meta.modality,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (requestedRep === 'derived') {
        return Object.freeze({
          ok: true,
          handleId: entry.meta.handleId,
          representation: 'derived',
          modality: entry.meta.modality,
          mimeType: 'text/plain',
          text: entry.meta.summary,
          bytes: utf8ByteLength(entry.meta.summary),
          capturedAt: entry.meta.capturedAt,
          ...(entry.meta.targetBinding !== undefined ? { targetBinding: entry.meta.targetBinding } : {}),
        })
      }
      return Object.freeze({
        ok: false,
        handleId: entry.meta.handleId,
        representation: requestedRep,
        modality: entry.meta.modality,
        error: 'no-resolver-registered',
      })
    },

    listArtifactHandles(filter, nowMs = Date.now()) {
      pruneExpiredHandles(nowMs)
      const out: ArtifactHandleMetadata[] = []
      for (const { meta } of artifactHandles.values()) {
        if (filter?.modality && meta.modality !== filter.modality) continue
        if (filter?.sourceComponentId && meta.sourceComponentId !== filter.sourceComponentId) continue
        if (filter?.trustDomain && meta.trustDomain !== filter.trustDomain) continue
        out.push(meta)
      }
      return Object.freeze(out)
    },

    revokeArtifactHandle(handleId, nowMs = Date.now()) {
      const cleanId = String(handleId || '').trim()
      if (cleanId) {
        revokedEvidenceIds.add(cleanId)
        pruneSetToMax(revokedEvidenceIds, MAX_EVIDENCE_TRACKERS)
      }
      const removed = removeHandleInternal(cleanId)
      if (removed) {
        frameRevision += 1
        capturedAt = nowMs
      }
      return removed
    },

    revokeEvidence(evidenceId, nowMs = Date.now()) {
      const cleanId = String(evidenceId || '').trim()
      if (!cleanId) return
      revokedEvidenceIds.add(cleanId)
      pruneSetToMax(revokedEvidenceIds, MAX_EVIDENCE_TRACKERS)
      evidenceVersions.set(cleanId, (evidenceVersions.get(cleanId) ?? 0) + 1)
      pruneMapToMax(evidenceVersions, MAX_EVIDENCE_TRACKERS)
      /* CF-3: Immediately purge derived L1 focus expansions citing the revoked evidenceId! */
      for (const [dom, list] of focusedL1ByDomain.entries()) {
        const kept = list.filter((item) => !item.evidenceIds.includes(cleanId))
        if (kept.length === 0) focusedL1ByDomain.delete(dom)
        else focusedL1ByDomain.set(dom, kept)
      }
      frameRevision += 1
      capturedAt = nowMs
    },

    refoldFocusContext() {
      focusEpoch += 1
      refoldTempFocusCache()
    },

    async prefetchForFocus(input = {}): Promise<FocusPrefetchResult> {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const expectedEpoch = focusEpoch
      const expectedGen = generation
      const expectedTargetId = spotlight.targetId
      const callerTd = String(input.callerTrustDomain || 'local-foreground').trim().toLowerCase()
      const callerIsLocal = isLocalTrustedDomain(callerTd)
      const maxHandles = Math.max(1, Math.min(3, Math.floor(input.maxHandles ?? 3) || 3))
      const timeoutMs = Math.max(15, Math.min(2000, Math.floor(input.timeoutMs ?? 150) || 150))
      const maxBytes = Math.max(256, Math.min(3072, Math.floor(input.maxBytes ?? 2400) || 2400))

      if (disposed || !expectedTargetId) {
        return Object.freeze({
          ok: true,
          focusEpoch: expectedEpoch,
          targetId: expectedTargetId,
          expandedCount: 0,
          timedOutHandles: Object.freeze([]),
          missingHandles: Object.freeze([]),
          discardedStale: false,
        })
      }

      /* Collect up to 1-3 relevant handles for the focused target strictly within authorized trustDomain (never widen scope on denial!) */
      const candidates: Array<{ readonly handleId: Id; readonly evidenceIds: readonly Id[]; readonly trustDomain: string; readonly expiresAt: number }> = []
      const seenHids = new Set<Id>()
      const targetLower = expectedTargetId.toLowerCase()
      for (const [bKey, list] of temporalBuckets.entries()) {
        if (bKey === 'vision' && !targetLower.includes('vision')) continue
        for (let i = list.length - 1; i >= 0 && candidates.length < maxHandles; i -= 1) {
          const pkt = list[i]!
          const hid = pkt.expandRef?.handleId
          if (!hid || seenHids.has(hid)) continue
          const matchesTarget =
            pkt.nodeId === expectedTargetId ||
            pkt.instanceId === expectedTargetId ||
            pkt.folded.summary.toLowerCase().includes(targetLower)
          if (!matchesTarget) continue
          const refTd = String(pkt.expandRef?.trustDomain || 'local-foreground').toLowerCase()
          if (!callerIsLocal && (isLocalTrustedDomain(refTd) || pkt.dataPurpose === 'internal-record')) {
            continue
          }
          if (pkt.folded.evidenceIds.some((eid) => revokedEvidenceIds.has(eid))) continue
          seenHids.add(hid)
          candidates.push({
            handleId: hid,
            evidenceIds: pkt.folded.evidenceIds,
            trustDomain: refTd,
            expiresAt: pkt.temporal.expiresAt,
          })
        }
      }

      const timedOutHandles: Id[] = []
      const missingHandles: Id[] = []
      const expanded: FocusedL1ExpandedItem[] = []
      let usedBytes = 0

      await Promise.all(
        candidates.map(async (cand) => {
          const inflightKey = `${cand.handleId}::${callerTd}`
          let readPromise = inFlightFocusReads.get(inflightKey)
          if (!readPromise) {
            readPromise = workspace.readArtifactHandle(cand.handleId, 'raw', ts, callerTd).finally(() => {
              if (inFlightFocusReads.get(inflightKey) === readPromise) {
                inFlightFocusReads.delete(inflightKey)
              }
            })
            inFlightFocusReads.set(inflightKey, readPromise)
          }

          let timerHandle: ReturnType<typeof setTimeout> | null = null
          const raced = await Promise.race([
            readPromise.then((res) => ({ kind: 'done' as const, res })),
            new Promise<{ kind: 'timeout' }>((resolve) => {
              timerHandle = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
              if (typeof (timerHandle as unknown as { unref?: () => void }).unref === 'function') {
                ;(timerHandle as unknown as { unref: () => void }).unref()
              }
            }),
          ])
          if (timerHandle !== null) clearTimeout(timerHandle)

          if (raced.kind === 'timeout') {
            timedOutHandles.push(cand.handleId)
            return
          }
          if (!raced.res.ok || typeof raced.res.text !== 'string' || !raced.res.text.trim()) {
            missingHandles.push(cand.handleId)
            return
          }
          /* Re-verify focusEpoch, generation, disposal, and evidence revocation BEFORE committing! */
          if (
            disposed ||
            focusEpoch !== expectedEpoch ||
            generation !== expectedGen ||
            cand.evidenceIds.some((eid) => revokedEvidenceIds.has(eid))
          ) {
            return
          }
          const rawText = raced.res.text.trim()
          const remaining = maxBytes - usedBytes
          if (remaining <= 32) return
          let fitted = rawText
          while (fitted.length > 0 && utf8ByteLength(fitted) > remaining) {
            fitted = fitted.slice(0, Math.max(0, Math.floor(fitted.length * 0.75)))
          }
          const bLen = utf8ByteLength(fitted)
          if (bLen === 0) return
          usedBytes += bLen
          expanded.push(
            Object.freeze({
              handleId: cand.handleId,
              evidenceIds: Object.freeze([...cand.evidenceIds]),
              trustDomain: cand.trustDomain,
              text: fitted,
              bytes: bLen,
              expiresAt: cand.expiresAt,
            }),
          )
        }),
      )

      const discardedStale = disposed || focusEpoch !== expectedEpoch || generation !== expectedGen
      if (!discardedStale) {
        focusedL1ByDomain.set(callerTd, expanded)
      }
      return Object.freeze({
        ok: true,
        focusEpoch: expectedEpoch,
        targetId: expectedTargetId,
        expandedCount: discardedStale ? 0 : expanded.length,
        timedOutHandles: Object.freeze(timedOutHandles),
        missingHandles: Object.freeze(missingHandles),
        discardedStale,
      })
    },

    getFocusedWorkingContext(input = {}): FocusedWorkingContext {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const callerTd = String(input.callerTrustDomain || 'local-foreground').trim().toLowerCase()
      const callerIsLocal = isLocalTrustedDomain(callerTd)
      const targetId = spotlight.targetId
      const targetLower = targetId ? targetId.toLowerCase() : ''

      const recentVerifiedResults: string[] = []
      const blockers: string[] = []
      let currentStatus = targetId ? 'active' : 'idle'

      if (targetId) {
        for (const [bKey, list] of temporalBuckets.entries()) {
          if (bKey === 'vision' && !targetLower.includes('vision')) continue
          for (let i = list.length - 1; i >= 0 && recentVerifiedResults.length < 4; i -= 1) {
            const pkt = list[i]!
            if (pkt.temporal.expiresAt <= ts) continue
            if (pkt.folded.evidenceIds.some((eid) => revokedEvidenceIds.has(eid))) continue
            if (!callerIsLocal && (pkt.dataPurpose === 'internal-record' || isInternalRecordText(pkt.folded.summary))) continue
            const match =
              pkt.nodeId === targetId ||
              pkt.instanceId === targetId ||
              pkt.folded.summary.toLowerCase().includes(targetLower)
            if (!match) continue
            if (recentVerifiedResults.length === 0 && pkt.folded.stage) {
              currentStatus = pkt.folded.stage
            }
            const cleanSum = pkt.folded.summary.slice(0, 180)
            recentVerifiedResults.push(cleanSum)
            if (/block|阻塞|wait|等待|fail|失败|error|错误/i.test(`${pkt.folded.stage} ${cleanSum}`) && blockers.length < 3) {
              blockers.push(cleanSum)
            }
          }
        }
      }

      const intentValues = [...intents.values()]
      const activeIntent = intentValues.find((it) => it.status === 'active') ?? intentValues[0] ?? null
      const goalSummary = (activeIntent?.goal || spotlight.label || targetId || '空闲').slice(0, 180)
      const nextStepHint =
        blockers.length > 0
          ? `待处理阻塞：${blockers[0]!.slice(0, 120)}`
          : recentVerifiedResults.length > 0
            ? '基于当前已知事实推进或响应用户询问'
            : '等待新进展或用户指令'

      /* Strict trustDomain, revocation, and expiry filtering on cached L1 expansions (never cross-audience leak!) */
      const rawL1 = focusedL1ByDomain.get(callerTd) ?? []
      const validL1 = rawL1.filter(
        (item) =>
          item.expiresAt > ts &&
          !item.evidenceIds.some((eid) => revokedEvidenceIds.has(eid)) &&
          (callerIsLocal || !isLocalTrustedDomain(item.trustDomain)),
      )

      const l0: FocusedL0FactProjection = Object.freeze({
        goalSummary,
        currentStatus,
        recentVerifiedResults: Object.freeze(recentVerifiedResults),
        blockers: Object.freeze(blockers),
        nextStepHint,
      })

      /* Enforce elastic focus ceiling (EAW-1: honors softFocusBytes normally, expands to burstFocusBytes only during live demand burst) */
      const focusCapBytes = computeEffectiveFocusBytes(ts)
      const boundedL1: FocusedL1ExpandedItem[] = []
      const baseBytes = utf8ByteLength(JSON.stringify({ targetId, targetLabel: spotlight.label, l0 }))
      let totalBytes = baseBytes
      for (const item of validL1) {
        if (totalBytes + item.bytes + 64 > focusCapBytes) break
        boundedL1.push(item)
        totalBytes += item.bytes + 64
      }

      return Object.freeze({
        focusEpoch,
        targetId,
        targetKind: spotlight.targetKind,
        targetLabel: spotlight.label,
        callerTrustDomain: callerTd,
        l0,
        l1Expanded: Object.freeze(boundedL1),
        bytes: Math.min(focusCapBytes, totalBytes),
      })
    },

    async activeDrillDown(input = {}) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const maxBytes = Math.max(256, Math.min(16_384, Number(input.maxBytes) || 4096))
      const maxItems = Math.max(1, Math.min(16, Number(input.maxItems) || 8))
      const callerTd = typeof input.callerTrustDomain === 'string' && input.callerTrustDomain.trim()
        ? input.callerTrustDomain.trim()
        : 'local-foreground'
      const candidateIds: Id[] = []
      const seen = new Set<Id>()
      const addCandidate = (id: string) => {
        const clean = String(id || '').trim()
        if (!clean || seen.has(clean)) return
        seen.add(clean)
        candidateIds.push(clean)
      }
      if (Array.isArray(input.handleIds)) {
        for (const h of input.handleIds) addCandidate(h)
      }
      if ((typeof input.query === 'string' && input.query.trim()) || (Array.isArray(input.focusChannels) && input.focusChannels.length > 0)) {
        const tokens = extractQueryTokens(input.query ?? '')
        const focusSet = new Set((input.focusChannels ?? []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))
        for (const [bKey, list] of temporalBuckets.entries()) {
          const bLower = bKey.toLowerCase()
          const focusMatch = focusSet.size === 0 || focusSet.has(bLower) || [...focusSet].some((f) => bLower.includes(f))
          if (!focusMatch) continue
          for (let i = list.length - 1; i >= 0; i -= 1) {
            const pkt = list[i]!
            const hid = pkt.expandRef?.handleId
            if (!hid) continue
            if (tokens.length === 0 || tokens.some((t) => pkt.folded.summary.toLowerCase().includes(t))) {
              addCandidate(hid)
            }
          }
        }
      }
      const expanded: ActiveDrillDownExpandedItem[] = []
      const missingHandles: ActiveDrillDownMissingHandle[] = []
      let usedBytes = 0
      for (const hid of candidateIds.slice(0, maxItems)) {
        let res = await workspace.readArtifactHandle(hid, 'raw', ts, callerTd)
        if (!res.ok && res.error === 'representation-unavailable:raw') {
          res = await workspace.readArtifactHandle(hid, 'derived', ts, callerTd)
        }
        if (!res.ok) {
          missingHandles.push(
            Object.freeze({
              handleId: hid,
              error: res.error || 'artifact-handle-not-found-or-expired',
            }),
          )
          continue
        }
        const rawText = String(res.text ?? '').trim()
        const remaining = maxBytes - usedBytes
        if (remaining <= 0) break
        let fitted = rawText
        while (fitted.length > 0 && utf8ByteLength(fitted) > remaining) {
          fitted = fitted.slice(0, Math.max(0, Math.floor(fitted.length * 0.75)))
        }
        const bLen = utf8ByteLength(fitted)
        usedBytes += bLen
        expanded.push(
          Object.freeze({
            handleId: res.handleId ?? hid,
            modality: res.modality ?? 'text',
            representation: res.representation ?? 'raw',
            text: fitted,
            bytes: bLen,
          }),
        )
      }
      /* Immediately re-fold: record ONLY lightweight internal-record causal audit; NEVER embed raw bytes in WorkspaceFrame. */
      pushCausalEntry({
        messageId: `drill-${ts}-${++seq}`,
        causationId: null,
        correlationId: `drill-${ts}`,
        stage: 'gw-active-drill-down',
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      const frameBytes = utf8ByteLength(JSON.stringify(buildFrame()))
      return Object.freeze({
        ok: true,
        expanded: Object.freeze(expanded),
        missingHandles: Object.freeze(missingHandles),
        usedBytes,
        maxBytes,
        refolded: true as const,
        frameBytes,
      })
    },

    /* CF-4: Active attention work-mode modulation (GW-adopted, receipt-tracked, override-preserving) */
    proposeWorkModeModulation(proposal, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      if (proposal.generation < generation) {
        return { ok: false, code: 'stale-generation', message: 'modulation proposal generation is stale', retryable: false }
      }
      if (proposal.basedOnFrameRevision < lastIntentMutationFrameRevision) {
        return { ok: false, code: 'stale-revision', message: 'modulation basedOnFrameRevision is older than active intent', retryable: false }
      }
      if (hasSecretMarkerOrCredentialKey(proposal.restoreState)) {
        return { ok: false, code: 'secret-prohibited', message: 'R-5: restoreState must not contain secrets', retryable: false }
      }
      const record: ActiveWorkModeModulation = freezeCopy({
        ...proposal,
        status: 'proposed',
        appliedAt: null,
        expiresAt: null,
        appliedAtUserOverrideEpoch: userOverrideEpochByTarget.get(proposal.scope.targetId) ?? 0,
      })
      workModeModulations.set(proposal.proposalId, record)
      pruneMapToMax(workModeModulations, 128)
      return { ok: true, value: record }
    },

    async applyWorkModeModulation(proposalId, executor, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      const existing = workModeModulations.get(proposalId)
      if (disposed || !existing) {
        const receipt = createReceipt({
          state: 'receive',
          disposition: 'rejected',
          receiptId: `rcpt-mod-${++seq}`,
          requestMessageId: proposalId,
          correlationId: proposalId,
          participantId: existing?.scope.targetId ?? 'unknown',
          targetId: existing?.scope.targetId ?? 'unknown',
          frameRevision,
          generation,
          recordedAt: ts,
          reason: disposed ? 'workspace-disposed' : 'proposal-not-found',
        })
        return { ok: false, code: disposed ? 'disposed' : 'not-found', receipt }
      }
      let appliedOk = true
      let detail = `applied:${existing.mode}`
      if (typeof executor === 'function') {
        try {
          const out = await executor(existing.mode, existing.scope)
          appliedOk = Boolean(out?.applied)
          if (out?.detail) detail = out.detail
        } catch (err) {
          appliedOk = false
          detail = err instanceof Error ? err.message : String(err)
        }
      }
      const receipt = createReceipt({
        state: appliedOk ? 'control-applied' : 'receive',
        ...(appliedOk ? {} : { disposition: 'rejected' as const }),
        receiptId: `rcpt-mod-${++seq}`,
        requestMessageId: proposalId,
        correlationId: existing.scope.targetId,
        participantId: existing.scope.targetId,
        targetId: existing.scope.targetId,
        frameRevision,
        generation,
        recordedAt: ts,
        reason: detail,
      })
      if (!appliedOk) {
        workModeModulations.set(proposalId, freezeCopy({ ...existing, status: 'rejected' }))
        return { ok: false, code: 'apply-failed', receipt }
      }
      const activeMod: ActiveWorkModeModulation = freezeCopy({
        ...existing,
        status: 'active',
        appliedAt: ts,
        expiresAt: ts + Math.max(100, existing.budget.maxDurationMs),
        appliedAtUserOverrideEpoch: userOverrideEpochByTarget.get(existing.scope.targetId) ?? 0,
      })
      workModeModulations.set(proposalId, activeMod)
      pushCausalEntry({
        messageId: `mod-apply-${proposalId}-${ts}`,
        causationId: proposalId,
        correlationId: existing.scope.targetId,
        stage: 'gw-work-mode-applied',
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return { ok: true, modulation: activeMod, receipt }
    },

    async expireOrExitWorkModeModulation(proposalId, reason, restorer, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      const existing = workModeModulations.get(proposalId)
      if (disposed || !existing) {
        const receipt = createReceipt({
          state: 'receive',
          disposition: 'rejected',
          receiptId: `rcpt-mod-${++seq}`,
          requestMessageId: proposalId,
          correlationId: proposalId,
          participantId: existing?.scope.targetId ?? 'unknown',
          targetId: existing?.scope.targetId ?? 'unknown',
          frameRevision,
          generation,
          recordedAt: ts,
          reason: disposed ? 'workspace-disposed' : 'modulation-not-found',
        })
        return { ok: false, restored: false, reason: 'not-found', receipt }
      }
      const currentOverrideEpoch = userOverrideEpochByTarget.get(existing.scope.targetId) ?? 0
      if (currentOverrideEpoch > existing.appliedAtUserOverrideEpoch) {
        workModeModulations.set(proposalId, freezeCopy({ ...existing, status: 'exited-preserved-override' }))
        const receipt = createReceipt({
          state: 'quiescent',
          receiptId: `rcpt-mod-${++seq}`,
          requestMessageId: proposalId,
          correlationId: existing.scope.targetId,
          participantId: existing.scope.targetId,
          targetId: existing.scope.targetId,
          frameRevision,
          generation,
          recordedAt: ts,
          reason: 'preserved-newer-user-override',
        })
        return { ok: true, restored: false, reason: 'preserved-newer-user-override', receipt }
      }
      let restoredOk = true
      let detail = `restored:${reason}`
      if (typeof restorer === 'function') {
        try {
          const out = await restorer(existing.restoreState, existing.scope)
          restoredOk = Boolean(out?.applied)
          if (out?.detail) detail = out.detail
        } catch (err) {
          restoredOk = false
          detail = err instanceof Error ? err.message : String(err)
        }
      }
      workModeModulations.set(proposalId, freezeCopy({ ...existing, status: restoredOk ? 'restored' : 'rejected' }))
      const receipt = createReceipt({
        state: restoredOk ? 'control-applied' : 'receive',
        ...(restoredOk ? {} : { disposition: 'rejected' as const }),
        receiptId: `rcpt-mod-${++seq}`,
        requestMessageId: proposalId,
        correlationId: existing.scope.targetId,
        participantId: existing.scope.targetId,
        targetId: existing.scope.targetId,
        frameRevision,
        generation,
        recordedAt: ts,
        reason: detail,
      })
      return { ok: restoredOk, restored: restoredOk, reason: restoredOk ? reason : detail, receipt }
    },

    recordUserOverride(targetId, _overrideState, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      const next = (userOverrideEpochByTarget.get(targetId) ?? 0) + 1
      userOverrideEpochByTarget.set(targetId, next)
      pruneMapToMax(userOverrideEpochByTarget, MAX_AUX_TRACKERS)
      pushCausalEntry({
        messageId: `user-override-${targetId}-${next}`,
        causationId: null,
        correlationId: targetId,
        stage: 'user-override-recorded',
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return next
    },

    submitStageFeedback(feedback, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return Object.freeze({ ok: false, accepted: false, code: 'disposed', suppressModelTrigger: true, feedbackId: feedback.feedbackId })
      }
      if (feedback.generation < generation) {
        return Object.freeze({ ok: false, accepted: false, code: 'stale-generation', suppressModelTrigger: true, feedbackId: feedback.feedbackId })
      }
      const failKey = `${feedback.taskId}::${feedback.stageId}::${feedback.blockerCategory}::${String(feedback.failureSignature || '').trim()}`
      const seenEv = seenFailureEvidenceByKey.get(failKey)
      const incomingEv = [...new Set(feedback.evidenceHandleIds.map((x) => String(x).trim()).filter(Boolean))]
      if (feedback.blockerCategory !== 'none' && seenEv) {
        const hasNewEvidence = incomingEv.some((ev) => !seenEv.has(ev))
        if (!hasNewEvidence) {
          return Object.freeze({
            ok: true,
            accepted: false,
            code: 'duplicate-failure-no-new-evidence',
            suppressModelTrigger: true,
            feedbackId: feedback.feedbackId,
          })
        }
      }
      if (feedback.blockerCategory !== 'none') {
        const nextSet = seenEv ?? new Set<Id>()
        for (const ev of incomingEv) nextSet.add(ev)
        seenFailureEvidenceByKey.set(failKey, nextSet)
        pruneMapToMax(seenFailureEvidenceByKey, MAX_AUX_TRACKERS)
      }
      const list = stageFeedbackByTask.get(feedback.taskId) ?? []
      list.push(freezeCopy(feedback))
      while (list.length > 16) list.shift()
      stageFeedbackByTask.set(feedback.taskId, list)
      pruneMapToMax(stageFeedbackByTask, 128)
      pushCausalEntry({
        messageId: feedback.feedbackId,
        causationId: feedback.activityId,
        correlationId: feedback.taskId,
        stage: `stage-feedback:${feedback.blockerCategory}`,
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return Object.freeze({
        ok: true,
        accepted: true,
        code: 'accepted',
        suppressModelTrigger: false,
        feedbackId: feedback.feedbackId,
      })
    },

    getStageFeedbackHistory(taskId) {
      return Object.freeze([...(stageFeedbackByTask.get(taskId) ?? [])])
    },

    applyUserIntervention(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      const prev = interventionByActivity.get(input.activityId)
      const nextEpoch = (userOverrideEpochByTarget.get(input.activityId) ?? 0) + 1
      userOverrideEpochByTarget.set(input.activityId, nextEpoch)
      pruneMapToMax(userOverrideEpochByTarget, MAX_AUX_TRACKERS)
      const controlState: ActivityInterventionState['controlState'] =
        input.kind === 'pause'
          ? 'paused'
          : input.kind === 'takeover'
            ? 'user-takeover'
            : 'running'
      const state: ActivityInterventionState = freezeCopy({
        activityId: input.activityId,
        controlState,
        latestInstruction: input.instruction !== undefined ? input.instruction : (prev?.latestInstruction ?? null),
        latestSnapshot: input.snapshot !== undefined ? input.snapshot : (prev?.latestSnapshot ?? null),
        overrideEpoch: nextEpoch,
        updatedAt: ts,
      })
      interventionByActivity.set(input.activityId, state)
      pruneMapToMax(interventionByActivity, MAX_AUX_TRACKERS)
      pushCausalEntry({
        messageId: `intervention-${input.activityId}-${nextEpoch}`,
        causationId: null,
        correlationId: input.activityId,
        stage: `user-intervention:${input.kind}`,
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return { ok: true, value: state }
    },

    getActivityInterventionState(activityId) {
      return interventionByActivity.get(activityId) ?? null
    },

    handoffArtifactBetweenPipelines(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      if (disposed) {
        return Object.freeze({
          ok: false,
          code: 'disposed',
          deliveryStage: 'published-rejected',
          fromPipelineId: input.fromPipelineId,
          toPipelineId: input.toPipelineId,
          handleId: input.handleId,
          version: input.version,
        })
      }
      if (terminatedPipelines.has(input.fromPipelineId) || terminatedPipelines.has(input.toPipelineId)) {
        return Object.freeze({
          ok: false,
          code: 'pipeline-terminated',
          deliveryStage: 'published-rejected',
          fromPipelineId: input.fromPipelineId,
          toPipelineId: input.toPipelineId,
          handleId: input.handleId,
          version: input.version,
        })
      }
      const entry = artifactHandles.get(input.handleId)
      if (!entry || entry.meta.expiresAt <= ts) {
        return Object.freeze({
          ok: false,
          code: 'handle-not-found',
          deliveryStage: 'published-rejected',
          fromPipelineId: input.fromPipelineId,
          toPipelineId: input.toPipelineId,
          handleId: input.handleId,
          version: input.version,
        })
      }
      if (entry.meta.secret === true || hasSecretMarkerOrCredentialKey(entry.meta)) {
        return Object.freeze({
          ok: false,
          code: 'secret-prohibited',
          deliveryStage: 'published-rejected',
          fromPipelineId: input.fromPipelineId,
          toPipelineId: input.toPipelineId,
          handleId: input.handleId,
          version: input.version,
        })
      }
      const packetId = `handoff-${input.fromPipelineId}-${input.toPipelineId}-v${input.version}-${++seq}`
      const pkt = createTemporalFoldedPacket({
        tier: 'pipeline-pipeline',
        nodeId: input.fromPipelineId,
        instanceId: input.toPipelineId,
        messageId: packetId,
        correlationId: `${input.fromPipelineId}->${input.toPipelineId}`,
        generation,
        observedAt: ts,
        expiresAt: entry.meta.expiresAt,
        stage: `handoff-v${input.version}`,
        summary: input.summary || `${input.fromPipelineId} -> ${input.toPipelineId} 交付制品 ${input.handleId} (v${input.version})`,
        provenance: 'tool',
        evidenceIds: [input.handleId],
        expandRef: { handleId: input.handleId, trustDomain: entry.meta.trustDomain },
      })
      /* G0 / IR-1: MUST check real submitTemporalPacket admission result; constructing a packet alone NEVER means success! */
      const subRes = workspace.submitTemporalPacket(pkt, { bucketKey: `pipeline:${input.toPipelineId}`, nowMs: ts })
      if (!subRes.ok) {
        setPipelineHandoffStage(packetId, 'published-rejected')
        return Object.freeze({
          ok: false,
          code: 'handoff-submit-rejected',
          submitRejectCode: subRes.code,
          deliveryStage: 'published-rejected',
          fromPipelineId: input.fromPipelineId,
          toPipelineId: input.toPipelineId,
          handleId: input.handleId,
          version: input.version,
          packetId,
        })
      }
      setPipelineHandoffStage(packetId, 'admitted')
      return Object.freeze({
        ok: true,
        deliveryStage: 'admitted',
        fromPipelineId: input.fromPipelineId,
        toPipelineId: input.toPipelineId,
        handleId: input.handleId,
        version: input.version,
        packetId,
      })
    },

    acknowledgePipelineHandoff(packetId, stage, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      const cur = pipelineHandoffStages.get(packetId)
      if (!cur || cur === 'published-rejected') {
        return { ok: false, code: 'not-found', message: `handoff ${packetId} was not admitted`, retryable: false }
      }
      pipelineHandoffStages.set(packetId, stage)
      pushCausalEntry({
        messageId: `${packetId}:${stage}`,
        causationId: packetId,
        correlationId: packetId,
        stage: `handoff-${stage}`,
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return { ok: true, value: Object.freeze({ packetId, deliveryStage: stage }) }
    },

    getPipelineHandoffStage(packetId) {
      return pipelineHandoffStages.get(packetId) ?? null
    },

    terminatePipelineActivity(pipelineId, status, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'workspace is disposed', retryable: false }
      }
      terminatedPipelines.set(pipelineId, Object.freeze({ status, terminatedAt: ts }))
      pruneMapToMax(terminatedPipelines, MAX_AUX_TRACKERS)
      pushCausalEntry({
        messageId: `pipe-term-${pipelineId}-${ts}`,
        causationId: null,
        correlationId: pipelineId,
        stage: `pipeline-terminated:${status}`,
        dataPurpose: 'internal-record',
        timestampMs: ts,
      })
      return { ok: true, value: Object.freeze({ pipelineId, status }) }
    },

    /* IR-1 (EAW-1): Elastic Attention Window metrics, maintenance, oversized recovery & decoupled audience projection */
    getAttentionWindowMetrics(nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      const frame = buildFrame()
      const currentFrameBytes = utf8ByteLength(frame)
      const currentFocusBytes = utf8ByteLength(frame.focus)
      const fieldBreakdown: Record<string, { readonly count: number; readonly bytes: number }> = {
        intents: Object.freeze({ count: frame.intents.length, bytes: utf8ByteLength(frame.intents) }),
        activities: Object.freeze({ count: frame.activities.length, bytes: utf8ByteLength(frame.activities) }),
        situation: Object.freeze({ count: frame.situation.length, bytes: utf8ByteLength(frame.situation) }),
        candidates: Object.freeze({ count: frame.candidates.length, bytes: utf8ByteLength(frame.candidates) }),
        conflicts: Object.freeze({ count: frame.conflicts.length, bytes: utf8ByteLength(frame.conflicts) }),
        focus: Object.freeze({ count: frame.focus.length, bytes: currentFocusBytes }),
        peripheral: Object.freeze({ count: frame.peripheral.length, bytes: utf8ByteLength(frame.peripheral) }),
      }
      const openCommitments = [...adoptedCommitments.values()].filter((c) => c.status === 'adopted' || c.status === 'assignment-started').length
      const openConflicts = [...conflicts.values()].filter((c) => !c.resolved).length
      return Object.freeze({
        currentFrameBytes,
        softTargetBytes: eaw.softTargetBytes,
        effectiveTargetBytes: computeEffectiveTargetBytes(ts),
        burstMaxBytes: eaw.burstMaxBytes,
        hardCeilingBytes: eaw.hardCeilingBytes,
        currentFocusBytes,
        softFocusBytes: eaw.softFocusBytes,
        burstFocusBytes: eaw.burstFocusBytes,
        fieldBreakdown: Object.freeze(fieldBreakdown),
        lastResizeReason,
        lastEvictionCounts,
        pendingCriticalDutiesCount: openCommitments + openConflicts,
        coldArchiveCounts: Object.freeze({ activities: coldActivities.size, situations: coldSituations.size }),
        lastCapacityRejection,
      })
    },

    maintainAttentionWindow(nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
      const target = computeEffectiveTargetBytes(ts)
      reclaimLifecycleForBudget(target, ts)
      return workspace.getAttentionWindowMetrics(ts)
    },

    recoverOversizedState(input, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : (input.nowMs ?? Date.now())
      if (disposed) {
        return Object.freeze({
          ok: false,
          code: 'disposed',
          recoveredFrameBytes: utf8ByteLength(buildRawFrame()),
          effectiveTargetBytes,
          hardCeilingBytes: eaw.hardCeilingBytes,
          evictionCounts: lastEvictionCounts,
        })
      }
      if (Array.isArray(input.intents)) {
        for (const it of input.intents) intents.set(it.intentId, freezeCopy(it))
      }
      if (Array.isArray(input.activities)) {
        for (const a of input.activities) activities.set(a.activityId, freezeCopy(a))
      }
      if (Array.isArray(input.situation)) {
        for (const s of input.situation) situation.set(s.itemId, freezeCopy(s))
        rebuildConflictsFromSituation(ts)
      }
      if (Array.isArray(input.candidates)) {
        for (const c of input.candidates) candidates.set(c.candidateId, freezeCopy(c))
      }
      const target = computeEffectiveTargetBytes(ts)
      const ev1 = reclaimLifecycleForBudget(target, ts)
      let finalBytes = utf8ByteLength(buildRawFrame())
      let evictionCounts = ev1
      if (finalBytes > eaw.hardCeilingBytes) {
        const ev2 = reclaimLifecycleForBudget(eaw.hardCeilingBytes, ts)
        evictionCounts = sumEvictionCounts(ev1, ev2)
        lastEvictionCounts = evictionCounts
        finalBytes = utf8ByteLength(buildRawFrame())
      }
      frameRevision += 1
      capturedAt = ts
      const withinCeiling = finalBytes <= eaw.hardCeilingBytes
      lastResizeReason = withinCeiling ? 'recovered-oversized-state' : 'recovery-hard-ceiling-exceeded'
      return Object.freeze({
        ok: withinCeiling,
        ...(withinCeiling ? {} : { code: 'hard-ceiling-exceeded' as const }),
        recoveredFrameBytes: utf8ByteLength(buildRawFrame()),
        effectiveTargetBytes: target,
        hardCeilingBytes: eaw.hardCeilingBytes,
        evictionCounts,
      })
    },

    buildAudienceProjection(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const callerTd = String(input.callerTrustDomain || 'local-foreground').trim().toLowerCase()
      const defaultMax =
        input.audience === 'language' ? 8_192 : input.audience === 'router' ? 16_384 : 8_192
      const hardRoleCap =
        input.audience === 'language' ? 12_288 : input.audience === 'router' ? 24_576 : 16_384
      const maxBytes = Math.max(512, Math.min(hardRoleCap, Math.floor(input.maxBytes ?? defaultMax) || defaultMax))

      let focusedWorking = workspace.getFocusedWorkingContext({ callerTrustDomain: callerTd, nowMs: ts })
      let activeIntents = [...intents.values()].filter((it) => it.status === 'active').slice(0, 6)
      let openConflicts = [...conflicts.values()].filter((cf) => !cf.resolved).slice(0, 6)
      const rawActivities =
        input.audience === 'worker' && input.targetActivityId
          ? [...activities.values()].filter((a) => a.activityId === input.targetActivityId)
          : [...activities.values()]
              .filter((a) => !TERMINAL_ACTIVITY_STATUSES.has(String(a.status || '').toLowerCase()))
              .sort((a, b) => b.updatedAt - a.updatedAt)

      const projectedActivities: WorkspaceActivitySummary[] = []
      let projectedFocus = [...focus].slice(0, input.audience === 'language' ? 2 : 4)

      const measureProjection = (): number =>
        utf8ByteLength({
          audience: input.audience,
          callerTrustDomain: callerTd,
          frameRevision,
          generation,
          intents: activeIntents,
          activities: projectedActivities,
          conflicts: openConflicts,
          focus: projectedFocus,
          focusedWorking,
        })

      /* Strictly enforce maxBytes even when base focusedWorking/focus/intents/conflicts exceed maxBytes */
      let curBytes = measureProjection()
      if (curBytes > maxBytes && focusedWorking.l1Expanded.length > 0) {
        let trimmedL1 = [...focusedWorking.l1Expanded]
        while (trimmedL1.length > 0 && curBytes > maxBytes) {
          trimmedL1.pop()
          focusedWorking = Object.freeze({ ...focusedWorking, l1Expanded: Object.freeze(trimmedL1) })
          curBytes = measureProjection()
        }
      }
      while (curBytes > maxBytes && projectedFocus.length > 0) {
        projectedFocus.pop()
        curBytes = measureProjection()
      }
      while (curBytes > maxBytes && activeIntents.length > 1) {
        activeIntents.pop()
        curBytes = measureProjection()
      }
      while (curBytes > maxBytes && openConflicts.length > 1) {
        openConflicts.pop()
        curBytes = measureProjection()
      }
      if (curBytes > maxBytes) {
        focusedWorking = Object.freeze({
          ...focusedWorking,
          l0: Object.freeze({
            goalSummary: focusedWorking.l0.goalSummary.slice(0, 48),
            currentStatus: focusedWorking.l0.currentStatus,
            recentVerifiedResults: Object.freeze([]),
            blockers: Object.freeze([]),
            nextStepHint: focusedWorking.l0.nextStepHint.slice(0, 32),
          }),
          l1Expanded: Object.freeze([]),
        })
        activeIntents = activeIntents.map((it) => ({ ...it, goal: it.goal.slice(0, 48), constraints: null }))
        curBytes = measureProjection()
      }
      while (curBytes > maxBytes && activeIntents.length > 0) {
        activeIntents.pop()
        curBytes = measureProjection()
      }
      while (curBytes > maxBytes && openConflicts.length > 0) {
        openConflicts.pop()
        curBytes = measureProjection()
      }

      for (const act of rawActivities) {
        const compactAct: WorkspaceActivitySummary =
          input.audience === 'language' && act.summary.length > 100
            ? { ...act, summary: `${act.summary.slice(0, 92)}…` }
            : act
        projectedActivities.push(compactAct)
        const nextTotal = measureProjection()
        if (nextTotal > maxBytes) {
          projectedActivities.pop()
          break
        }
        curBytes = nextTotal
      }

      const estimatedTokens = Math.max(1, Math.ceil(curBytes / 3))
      const availableModelTokens =
        typeof input.contextWindowTokens === 'number' && Number.isFinite(input.contextWindowTokens)
          ? Math.max(
              0,
              Math.floor(
                input.contextWindowTokens -
                  (input.currentSessionTokens ?? 0) -
                  (input.outputReserveTokens ?? 1024),
              ),
            )
          : null

      return Object.freeze({
        audience: input.audience,
        callerTrustDomain: callerTd,
        frameRevision,
        generation,
        intents: Object.freeze(activeIntents),
        activities: Object.freeze(projectedActivities),
        conflicts: Object.freeze(openConflicts),
        focus: Object.freeze(projectedFocus),
        focusedWorking,
        bytes: curBytes,
        maxBytes,
        estimatedTokens,
        availableModelTokens,
      })
    },

    deliveries: () => [...deliveryByProjection.values()],
    rejections: () => [...rejectionLog],
    participantCount: () => participants.size,

    dispose() {
      if (disposed) return
      disposed = true
      for (const participant of participants.values()) {
        participant.active = false
      }
      participants.clear()
      selfDrivenListeners.clear()
      externalChannelListeners.clear()
      temporalPacketListeners.clear()
      recentTemporalPackets.length = 0
      temporalBuckets.clear()
      lastObservedAtByNode.clear()
      lastMonoClockByNode.clear()
      adoptedCommitments.clear()
      stoppedCommitmentIds.clear()
      revokedGrantIdsGlobal.clear()
      issuedSpeechIntents.clear()
      revokedSpeechIntentIds.clear()
      causalChainLog.length = 0
      lineageRunCounts.clear()
      decisionLineageMap.clear()
      lastEvidenceDigestByLineage.clear()
      evidenceVersions.clear()
      revokedEvidenceIds.clear()
      refoldTempFocusCache()
      inFlightFocusReads.clear()
      workModeModulations.clear()
      userOverrideEpochByTarget.clear()
      stageFeedbackByTask.clear()
      seenFailureEvidenceByKey.clear()
      interventionByActivity.clear()
      terminatedPipelines.clear()
      pipelineHandoffStages.clear()
      coldActivities.clear()
      coldSituations.clear()
      activityExpiresAt.clear()
      artifactHandles.clear()
      artifactBuckets.clear()
    },
  }

  return workspace
}
