/* Spec 026 · G3 (IR-3): Declarative Channel Expression Profiles (V9),
 * Sanitized Causal Expression Telemetry Builder, and Physical Internal-Control Typing Guard.
 *
 * Guarantees (100% problem-agnostic, R-1 ~ R-6):
 *  - Declarative profiles govern ONLY Language surface style/cadence (IM low-disturbance,
 *    structured-async, foreground-voice) and NEVER override facts, permissions, audience,
 *    SpeechIntent, control state, or redaction.
 *  - Physical typing mechanically prevents internal-control / watch / reminder instructions
 *    from ever entering human dialogue as role='user' or provenance='user-input'.
 */
import { guardDataPurposeBoundary, type DataPurpose } from './envelope.ts'
import type { Id } from './ir.ts'
import type { SpeechIntent } from './workspace.ts'

export type ChannelProfileKind = 'im' | 'structured-async' | 'foreground-voice' | 'custom'

export type ChannelNotificationKind =
  | 'answer'
  | 'ack'
  | 'progress'
  | 'result'
  | 'alert'
  | 'decision'
  | 'acceptance'
  | 'escalation'

export interface ChannelExpressionProfile {
  readonly profileId: string
  readonly kind: ChannelProfileKind
  readonly notifyOn: readonly ChannelNotificationKind[]
  readonly maxWords: number
  readonly structuredFormat: boolean
  readonly styleHint: string
}

export interface ChannelProfileApplyInput {
  readonly profile: ChannelExpressionProfile
  readonly speechIntent: SpeechIntent | null | undefined
  readonly text: string
  readonly notificationKind?: ChannelNotificationKind
  readonly dataPurpose?: DataPurpose
  readonly evidenceIds?: readonly Id[]
  readonly secretFlag?: boolean
}

export interface ChannelStructuredPayload {
  readonly kind: ChannelNotificationKind
  readonly summary: string
  readonly speechIntentId: Id
  readonly evidenceIds: readonly Id[]
  readonly claimScope: SpeechIntent['allowedClaimScope']
}

export interface ChannelProfileApplyResult {
  readonly allowed: boolean
  readonly code:
    | 'ok'
    | 'missing-speech-intent'
    | 'internal-record-prohibited'
    | 'secret-prohibited'
    | 'profile-suppressed-low-disturbance'
  readonly reason: string
  readonly profileId: string
  readonly text: string
  readonly truncatedByProfile: boolean
  readonly structuredPayload?: ChannelStructuredPayload
}

export interface ExpressionCausalTelemetryRecord {
  readonly eventId: Id | null
  readonly correlationId: Id
  readonly commitmentId: Id | null
  readonly matchedPolicyId: Id | null
  readonly sourceScope: string | null
  readonly gwAdmissionResult: 'admitted' | 'rejected' | 'not-applicable'
  readonly attentionDecision: 'ignore' | 'fold-to-bucket' | 'focus'
  readonly actionDecision: 'none' | 'dispatch-worker' | 'modulate-attention'
  readonly speechDecision: 'silent' | 'defer' | 'text-only' | 'speak'
  readonly speechIntentId: Id | null
  readonly authorityResult: 'approved' | 'rejected' | 'superseded' | 'not-checked'
  readonly deliveryResult:
    | 'composed'
    | 'accepted'
    | 'confirmed'
    | 'playback-progress'
    | 'deferred'
    | 'blocked'
    | 'failed'
    | 'unknown'
    | 'not-attempted'
  readonly blockedReason: string | null
  readonly nextRetryAt: number | null
  readonly recordedAt: number
}

export type PhysicalMessageType =
  | 'human-utterance'
  | 'external-observation'
  | 'self-action'
  | 'self-expression'
  | 'internal-control'
  | 'inference-candidate'

export interface InternalControlGuardInput {
  readonly role?: string
  readonly physicalType?: PhysicalMessageType | string
  readonly internalControl?: boolean
  readonly provenance?: string
  readonly text?: string
}

export interface InternalControlGuardResult {
  readonly allowed: boolean
  readonly code: 'ok' | 'internal-control-cannot-be-user-role'
  readonly reason: string
}

export const BUILTIN_CHANNEL_PROFILES: Readonly<Record<string, ChannelExpressionProfile>> = Object.freeze({
  'im-low-disturbance': Object.freeze({
    profileId: 'im-low-disturbance',
    kind: 'im' as const,
    notifyOn: Object.freeze(['decision', 'acceptance', 'escalation'] as const),
    maxWords: 100,
    structuredFormat: false,
    styleHint: 'Low-disturbance IM channel: notify only for decision, acceptance, or escalation; keep <= 100 words.',
  }),
  'structured-async': Object.freeze({
    profileId: 'structured-async',
    kind: 'structured-async' as const,
    notifyOn: Object.freeze(['decision', 'acceptance', 'result', 'alert', 'escalation'] as const),
    maxWords: 220,
    structuredFormat: true,
    styleHint: 'Structured async channel: deliver concise summary with status and evidence references.',
  }),
  'foreground-voice': Object.freeze({
    profileId: 'foreground-voice',
    kind: 'foreground-voice' as const,
    notifyOn: Object.freeze(['answer', 'ack', 'progress', 'result', 'alert', 'decision', 'acceptance', 'escalation'] as const),
    maxWords: 80,
    structuredFormat: false,
    styleHint: 'Concise natural spoken foreground expression.',
  }),
})

function trimToMaxWords(raw: string, maxWords: number): { readonly text: string; readonly truncated: boolean } {
  const clean = raw.trim()
  if (!clean) return { text: '', truncated: false }
  const cap = Math.max(8, Math.floor(maxWords))
  const words = clean.split(/\s+/).filter(Boolean)
  if (words.length > cap) {
    return { text: `${words.slice(0, cap).join(' ')}…`, truncated: true }
  }
  /* Also bound CJK-dominant no-space runs proportionally (~2.5 chars per word budget) */
  const cjkCharCap = cap * 3
  if (words.length <= 2 && clean.length > cjkCharCap) {
    return { text: `${clean.slice(0, cjkCharCap)}…`, truncated: true }
  }
  return { text: clean, truncated: false }
}

export function applyChannelExpressionProfile(input: ChannelProfileApplyInput): ChannelProfileApplyResult {
  const profile = input.profile
  /* R-5 Mechanical guard priority: secret / internal-record / missing SpeechIntent CANNOT be overridden by any channel profile! */
  if (input.secretFlag === true) {
    return Object.freeze({
      allowed: false,
      code: 'secret-prohibited',
      reason: 'secret:true payload cannot cross expression channel boundary',
      profileId: profile.profileId,
      text: '',
      truncatedByProfile: false,
    })
  }
  if (!input.speechIntent || !input.speechIntent.intentId || input.speechIntent.adoptedByGw !== true) {
    return Object.freeze({
      allowed: false,
      code: 'missing-speech-intent',
      reason: 'channel profile requires a valid GW-adopted SpeechIntent',
      profileId: profile.profileId,
      text: '',
      truncatedByProfile: false,
    })
  }
  const purposeGuard = guardDataPurposeBoundary({
    dataPurpose: input.dataPurpose,
    text: input.text,
    targetSurface: profile.kind === 'foreground-voice' ? 'human-text' : 'external-channel',
  })
  if (!purposeGuard.ok) {
    return Object.freeze({
      allowed: false,
      code: 'internal-record-prohibited',
      reason: purposeGuard.reason,
      profileId: profile.profileId,
      text: '',
      truncatedByProfile: false,
    })
  }

  const effectiveKind: ChannelNotificationKind =
    input.notificationKind ??
    (input.speechIntent.purpose === 'answer' ||
    input.speechIntent.purpose === 'ack' ||
    input.speechIntent.purpose === 'result' ||
    input.speechIntent.purpose === 'alert'
      ? input.speechIntent.purpose
      : 'decision')

  if (!profile.notifyOn.includes(effectiveKind)) {
    return Object.freeze({
      allowed: false,
      code: 'profile-suppressed-low-disturbance',
      reason: `channel profile "${profile.profileId}" only notifies on [${profile.notifyOn.join(', ')}] (received "${effectiveKind}")`,
      profileId: profile.profileId,
      text: '',
      truncatedByProfile: false,
    })
  }

  const trimmed = trimToMaxWords(String(input.text || ''), profile.maxWords)
  const structuredPayload: ChannelStructuredPayload | undefined = profile.structuredFormat
    ? Object.freeze({
        kind: effectiveKind,
        summary: trimmed.text,
        speechIntentId: input.speechIntent.intentId,
        evidenceIds: Object.freeze([...new Set([...(input.evidenceIds ?? []), ...(input.speechIntent.evidenceIds ?? [])])]),
        claimScope: input.speechIntent.allowedClaimScope,
      })
    : undefined

  return Object.freeze({
    allowed: true,
    code: 'ok',
    reason: 'profile-applied',
    profileId: profile.profileId,
    text: trimmed.text,
    truncatedByProfile: trimmed.truncated,
    ...(structuredPayload ? { structuredPayload } : {}),
  })
}

export interface ChannelExpressionProfileRegistry {
  registerProfile(profile: ChannelExpressionProfile): ChannelExpressionProfile
  bindChannel(channelId: string, profileId: string): boolean
  getProfile(profileId: string): ChannelExpressionProfile | null
  resolveForChannel(channelId: string, kindHint?: ChannelProfileKind): ChannelExpressionProfile
  listProfiles(): readonly ChannelExpressionProfile[]
}

export function createChannelExpressionProfileRegistry(): ChannelExpressionProfileRegistry {
  const profiles = new Map<string, ChannelExpressionProfile>(Object.entries(BUILTIN_CHANNEL_PROFILES))
  const channelBindings = new Map<string, string>()

  return {
    registerProfile(profile) {
      const id = String(profile.profileId || '').trim()
      if (!id) throw new RangeError('profileId is required')
      const frozen: ChannelExpressionProfile = Object.freeze({
        profileId: id,
        kind: profile.kind,
        notifyOn: Object.freeze([...profile.notifyOn]),
        maxWords: Math.max(8, Math.min(2000, Math.floor(profile.maxWords || 100))),
        structuredFormat: Boolean(profile.structuredFormat),
        styleHint: String(profile.styleHint || '').slice(0, 320),
      })
      profiles.set(id, frozen)
      return frozen
    },

    bindChannel(channelId, profileId) {
      const cid = String(channelId || '').trim()
      const pid = String(profileId || '').trim()
      if (!cid || !profiles.has(pid)) return false
      channelBindings.set(cid, pid)
      return true
    },

    getProfile(profileId) {
      return profiles.get(String(profileId || '').trim()) ?? null
    },

    resolveForChannel(channelId, kindHint) {
      const cid = String(channelId || '').trim()
      const boundId = channelBindings.get(cid)
      if (boundId) {
        const found = profiles.get(boundId)
        if (found) return found
      }
      if (kindHint === 'im') return profiles.get('im-low-disturbance')!
      if (kindHint === 'structured-async') return profiles.get('structured-async')!
      if (kindHint === 'foreground-voice') return profiles.get('foreground-voice')!
      const low = cid.toLowerCase()
      if (low.startsWith('im:') || low.includes(':im:') || low.includes('chat-room')) {
        return profiles.get('im-low-disturbance')!
      }
      if (low.startsWith('async:') || low.includes('tracker') || low.includes('issue') || low.includes('webhook')) {
        return profiles.get('structured-async')!
      }
      return profiles.get('foreground-voice')!
    },

    listProfiles() {
      return Object.freeze([...profiles.values()])
    },
  }
}

export function buildExpressionCausalRecord(
  input: Omit<ExpressionCausalTelemetryRecord, 'recordedAt'> & { readonly recordedAt?: number },
): ExpressionCausalTelemetryRecord {
  return Object.freeze({
    eventId: input.eventId ?? null,
    correlationId: String(input.correlationId || 'corr-unknown').slice(0, 120),
    commitmentId: input.commitmentId ?? null,
    matchedPolicyId: input.matchedPolicyId ?? null,
    sourceScope: input.sourceScope ? String(input.sourceScope).slice(0, 120) : null,
    gwAdmissionResult: input.gwAdmissionResult,
    attentionDecision: input.attentionDecision,
    actionDecision: input.actionDecision,
    speechDecision: input.speechDecision,
    speechIntentId: input.speechIntentId ?? null,
    authorityResult: input.authorityResult,
    deliveryResult: input.deliveryResult,
    blockedReason: input.blockedReason ? String(input.blockedReason).slice(0, 160) : null,
    nextRetryAt: typeof input.nextRetryAt === 'number' && Number.isFinite(input.nextRetryAt) ? input.nextRetryAt : null,
    recordedAt: typeof input.recordedAt === 'number' && Number.isFinite(input.recordedAt) ? input.recordedAt : Date.now(),
  })
}

const INTERNAL_CONTROL_PROVENANCES: ReadonlySet<string> = new Set([
  'internal-control',
  'watch-instruction',
  'reminder-instruction',
  'system-control',
  'gw-internal',
  'continuity-pulse',
])

export function guardInternalControlNotUserRole(input: InternalControlGuardInput): InternalControlGuardResult {
  const role = String(input.role || '').trim().toLowerCase()
  const pType = String(input.physicalType || '').trim().toLowerCase()
  const prov = String(input.provenance || '').trim().toLowerCase()
  const isNonHumanPhysicalType = pType.length > 0 && pType !== 'human-utterance'
  const isInternalControl =
    input.internalControl === true || isNonHumanPhysicalType || INTERNAL_CONTROL_PROVENANCES.has(prov)
  if (isInternalControl && (role === 'user' || prov === 'user-input')) {
    return Object.freeze({
      allowed: false,
      code: 'internal-control-cannot-be-user-role',
      reason: 'Internal control or non-human physical message types cannot enter dialogue as role=user or provenance=user-input',
    })
  }
  return Object.freeze({
    allowed: true,
    code: 'ok',
    reason: 'allowed',
  })
}
