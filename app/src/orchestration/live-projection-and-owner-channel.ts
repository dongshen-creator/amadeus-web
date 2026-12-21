/* Spec 026 · G7:
 *  - P-1 Live Local->GW Fast Projection (structured changeKind/salience, brain-body local digestion,
 *    zero GW LLM wait, real measured localEventToGwMs strictly null when unmeasured, unauthenticated
 *    trusted-directive spoofing mechanically rejected).
 *  - P-2 Mechanism-Verified Trusted Principal Channel (cryptographic SHA-256 + timingSafeEqual proof,
 *    body text "I am user" has zero force; userEquivalent=true owner directives via GW; DSH two-tier
 *    permission gate returning honest `unsupported` without remoteApprovalSeam; revocation, expiry,
 *    disconnect & post-admission replay protection).
 *  - P-3 Topology-Simulated Full-Duplex (cascade dialog + work pipeline without a native full-duplex model,
 *    owner-authenticated halt/pivot, verified commitment receipts, bounded activeSpeechIntents).
 *  - Cross-Network Collaboration (valid single-node edges=0 classification, mandatory minimal scope,
 *    deep secret inspection & deep-frozen snapshots, private state isolation, snapshot+delta cursor-gap
 *    resync including restart seq reset, per-producer sideEffectId dedup, real event pulses, dispose()).
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Id, JsonValue } from './ir.ts'
import { createTemporalFoldedPacket } from './envelope.ts'
import type { GlobalWorkspace, SpeechIntent } from './workspace.ts'
import type { ThreadSubscriptionEngine } from './thread-subscriptions.ts'

const G7_SECRET_RE =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{16,}\b|\bsk-[A-Za-z0-9_-]{12,}\b|\bBearer\s+[A-Za-z0-9._-]{16,}|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+)/i

const G7_SECRET_KEY_RE =
  /^(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret|private[_-]?key|credential|credentials|token)$/i

const hashProofSecret = (raw: string): Buffer => createHash('sha256').update(String(raw)).digest()

const verifyProofDigest = (candidate: string, expectedDigest: Buffer): boolean => {
  if (!candidate || typeof candidate !== 'string') return false
  const got = hashProofSecret(candidate)
  return got.length === expectedDigest.length && timingSafeEqual(got, expectedDigest)
}

/** Recursively validate & deep-freeze JSON snapshot state: rejects cycles, `secret: true`, secret keys, and secret string tokens! */
function inspectAndFreezeJsonRecord(
  raw: unknown,
):
  | { readonly ok: true; readonly value: Readonly<Record<string, JsonValue>> }
  | { readonly ok: false; readonly code: 'secret-prohibited' | 'invalid-input' } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalid-input' }
  }
  const seen = new WeakSet<object>()
  const walk = (node: unknown, depth: number): { readonly ok: true; readonly val: JsonValue } | { readonly ok: false; readonly code: 'secret-prohibited' | 'invalid-input' } => {
    if (depth > 16) return { ok: false, code: 'invalid-input' }
    if (node === null || typeof node === 'boolean') return { ok: true, val: node }
    if (typeof node === 'number') {
      return Number.isFinite(node) ? { ok: true, val: node } : { ok: false, code: 'invalid-input' }
    }
    if (typeof node === 'string') {
      if (G7_SECRET_RE.test(node)) return { ok: false, code: 'secret-prohibited' }
      return { ok: true, val: node }
    }
    if (typeof node !== 'object') return { ok: false, code: 'invalid-input' }
    if (seen.has(node)) return { ok: false, code: 'invalid-input' }
    seen.add(node)
    if (Array.isArray(node)) {
      const arr: JsonValue[] = []
      for (const el of node) {
        const res = walk(el, depth + 1)
        if (!res.ok) return res
        arr.push(res.val)
      }
      return { ok: true, val: Object.freeze(arr) }
    }
    const obj = node as Record<string, unknown>
    if (obj['secret'] === true) return { ok: false, code: 'secret-prohibited' }
    const out: Record<string, JsonValue> = {}
    for (const k of Object.keys(obj)) {
      if (G7_SECRET_KEY_RE.test(k)) return { ok: false, code: 'secret-prohibited' }
      const res = walk(obj[k], depth + 1)
      if (!res.ok) return res
      out[k] = res.val
    }
    return { ok: true, val: Object.freeze(out) }
  }
  const top = walk(raw, 0)
  if (!top.ok) return top
  return { ok: true, value: top.val as Readonly<Record<string, JsonValue>> }
}

/* ==================== P-1: Live Local->GW Fast Projection ==================== */

export type LocalChangeKind =
  | 'state-transition'
  | 'blocked'
  | 'completed'
  | 'anomaly'
  | 'opportunity'
  | 'trusted-directive'
  | 'routine-local'

const VALID_LOCAL_CHANGE_KINDS: ReadonlySet<string> = new Set([
  'state-transition',
  'blocked',
  'completed',
  'anomaly',
  'opportunity',
  'trusted-directive',
  'routine-local',
])

export interface LocalChangeInput {
  readonly eventId: Id
  readonly producerId: Id
  readonly topologyId?: Id
  readonly activityId?: Id
  readonly changeKind: LocalChangeKind
  readonly salience: number
  readonly summary: string
  readonly producedAtMs?: number | null
  readonly detailHandleId?: Id
  readonly correlationId?: Id
  readonly secret?: boolean
  readonly nowMs?: number
}

export interface LocalProjectionResult {
  readonly ok: boolean
  readonly code:
    | 'ok'
    | 'local-digested'
    | 'secret-prohibited'
    | 'trusted-directive-requires-p2-channel'
    | 'gw-rejected'
    | 'invalid-input'
  readonly projectedToGw: boolean
  readonly localDigested: boolean
  readonly waitedForGwLlm: false
  readonly localEventToGwMs: number | null
  readonly packetId?: Id
  readonly gwAttentionDecision?: 'ignore' | 'fold-to-bucket' | 'focus'
  readonly gwActionDecision?: 'none' | 'reevaluate-or-dispatch'
  readonly gwExpressionDecision?: 'silent' | 'propose-speech'
}

export interface ProjectionLatencyMetrics {
  readonly lastLocalEventToGwMs: number | null
  readonly sampleCount: number
  readonly localDigestedCount: number
  readonly projectedToGwCount: number
}

/* ==================== P-2: Trusted Principal Channel ==================== */

export type PrincipalProofKind = 'host-local-session' | 'paired-device' | 'signed-token' | 'verified-account'
export type PrincipalRole = 'owner' | 'collaborator' | 'guest'

const VALID_PROOF_KINDS: ReadonlySet<string> = new Set([
  'host-local-session',
  'paired-device',
  'signed-token',
  'verified-account',
])
const VALID_ROLES: ReadonlySet<string> = new Set(['owner', 'collaborator', 'guest'])

export interface RegisterTrustedChannelInput {
  readonly channelId: Id
  readonly principalId: Id
  readonly role: PrincipalRole
  readonly proofKind: PrincipalProofKind
  readonly proofSecret: string
  readonly expiresAt: number
}

export interface SanitizedChannelProof {
  readonly channelId: Id
  readonly principalId: Id
  readonly proofKind: PrincipalProofKind
  readonly verifiedAt: number
}

export type TrustedDirectiveKind = 'start-work' | 'revise-goal' | 'stop-all' | 'reprioritize' | 'redirect-plan'

export interface TrustedDirectiveInput {
  readonly directiveId: Id
  readonly channelId: Id
  readonly proofToken: string
  readonly kind: TrustedDirectiveKind
  readonly summary: string
  readonly commitmentId?: Id
  readonly correlationId?: Id
  readonly requiresNativeApproval?: boolean
  readonly secondFactorConfirmed?: boolean
  readonly secret?: boolean
  readonly nowMs?: number
}

export interface TrustedDirectiveResult {
  readonly ok: boolean
  readonly code:
    | 'ok'
    | 'unverified-principal'
    | 'non-owner-cannot-escalate'
    | 'channel-expired'
    | 'channel-revoked'
    | 'channel-disconnected'
    | 'replay-rejected'
    | 'secret-prohibited'
    | 'unsupported'
    | 'approval-second-factor-required'
    | 'gw-rejected'
  readonly userEquivalent: boolean
  readonly requiresNativeUiApproval?: boolean
  readonly channelProof?: SanitizedChannelProof
  readonly commitmentId?: Id
  readonly frameRevision?: number
}

export interface RemoteApprovalSeam {
  verifyRemoteApproval(input: {
    readonly principalId: Id
    readonly channelId: Id
    readonly directiveId: Id
    readonly summary: string
  }): boolean
}

/* ==================== P-3: Topology-Simulated Full-Duplex ==================== */

export interface DuplexCoordinatorOptions {
  readonly dialogPipelineId: Id
  readonly workPipelineId: Id
  readonly onCancelWork?: (commitmentId: Id, reason: string) => void
  readonly onSpeechIntentIssued?: (intent: SpeechIntent) => void
}

export interface DuplexCoordinator {
  readonly nativeFullDuplexModelRequired: false
  startWorkPlan(input: { readonly commitmentId: Id; readonly summary: string; readonly nowMs?: number }): {
    readonly ok: boolean
    readonly code?: 'ok' | 'halted' | 'gw-rejected'
    readonly commitmentId: Id
  }
  emitDialogTurn(input: { readonly audience: string; readonly summary: string; readonly nowMs?: number }): {
    readonly ok: boolean
    readonly speechIntent?: SpeechIntent
  }
  pivotWorkPlan(input: {
    readonly channelId: Id
    readonly proofToken: string
    readonly directiveId: Id
    readonly nextCommitmentId: Id
    readonly nextSummary: string
    readonly nowMs?: number
  }): {
    readonly ok: boolean
    readonly code: string
    readonly gwDecisionCount: number
    readonly revokedCommitmentId: Id | null
    readonly activeCommitmentId: Id | null
  }
  reportCriticalWorkResult(input: {
    readonly eventId: Id
    readonly summary: string
    readonly producedAtMs: number
    readonly nowMs?: number
  }): {
    readonly ok: boolean
    readonly speechIntentIssued: boolean
    readonly speechIntent?: SpeechIntent
    readonly localEventToGwMs: number | null
  }
  trustedEmergencyStop(input: {
    readonly channelId: Id
    readonly proofToken: string
    readonly directiveId: Id
    readonly reason?: string
    readonly nowMs?: number
  }): {
    readonly ok: boolean
    readonly code: string
    readonly dialogHalted: boolean
    readonly workHalted: boolean
  }
  getState(): {
    readonly activeWorkCommitmentId: Id | null
    readonly activeDialogSpeechIntentIds: readonly Id[]
    readonly halted: boolean
  }
}

/* ==================== Cross-Network Collaboration ==================== */

export type CrossNetworkPayloadKind = 'state' | 'event' | 'artifact' | 'work-input' | 'control'

const VALID_CROSS_KINDS: ReadonlySet<string> = new Set(['state', 'event', 'artifact', 'work-input', 'control'])

export type TopologyBindingHealth =
  | 'valid-single-node'
  | 'valid-connected'
  | 'missing-internal-edges'
  | 'missing-cross-network-binding'

export function classifyTopologyBindingHealth(input: {
  readonly nodeCount: number
  readonly edgeCount: number
  readonly declaredCrossBindings: number
  readonly activeCrossBindings?: number
}): TopologyBindingHealth {
  const activeCross = input.activeCrossBindings ?? input.declaredCrossBindings
  if (input.declaredCrossBindings > 0 && activeCross < input.declaredCrossBindings) {
    return 'missing-cross-network-binding'
  }
  if (input.nodeCount <= 1 && input.edgeCount === 0) {
    return 'valid-single-node'
  }
  if (input.nodeCount > 1 && input.edgeCount === 0) {
    return 'missing-internal-edges'
  }
  return 'valid-connected'
}

export interface CrossNetworkBindingGrant {
  readonly grantId: Id
  readonly allowedScopes: readonly string[]
  readonly expiresAt: number
}

export interface BindCrossNetworkInput {
  readonly bindingId: Id
  readonly fromTopologyId: Id
  readonly toTopologyId: Id
  readonly allowedKinds: readonly CrossNetworkPayloadKind[]
  readonly scope: readonly string[]
  readonly grantRef?: CrossNetworkBindingGrant | null
}

export interface CrossNetworkDeliveredMessage {
  readonly bindingId: Id
  readonly fromTopologyId: Id
  readonly toTopologyId: Id
  readonly seq: number
  readonly kind: CrossNetworkPayloadKind
  readonly scopeTag: string
  readonly sideEffectId: Id
  readonly summary: string
  readonly artifactHandleId: Id | null
  readonly grantsNewAction: boolean
  readonly deliveredAt: number
}

export interface CrossNetworkPulse {
  readonly bindingId: Id
  readonly fromTopologyId: Id
  readonly toTopologyId: Id
  readonly seq: number
  readonly kind: CrossNetworkPayloadKind
  readonly deliveredAt: number
}

export interface PublishCrossNetworkInput {
  readonly fromTopologyId: Id
  readonly kind: CrossNetworkPayloadKind
  readonly scopeTag: string
  readonly sideEffectId: Id
  readonly summary: string
  readonly artifactHandleId?: Id | null
  readonly snapshotState?: Readonly<Record<string, JsonValue>>
  /** Producer-owned private state; mechanically stripped and NEVER exposed to subscribers or pulses! */
  readonly privateState?: Readonly<Record<string, JsonValue>>
  readonly secret?: boolean
  readonly nowMs?: number
}

export interface CrossNetworkSyncResult {
  readonly ok: boolean
  readonly code: 'ok' | 'binding-not-found' | 'binding-inactive'
  readonly cursorGap: boolean
  readonly latestSeq: number
  readonly deltas: readonly CrossNetworkDeliveredMessage[]
  readonly snapshot: Readonly<Record<string, JsonValue>> | null
}

/* ==================== Runtime Factory ==================== */

export interface LiveProjectionRuntimeOptions {
  readonly workspace: GlobalWorkspace
  readonly threadSubscriptions?: ThreadSubscriptionEngine | null
  readonly principalId: Id
  readonly remoteApprovalSeam?: RemoteApprovalSeam | null
  readonly now?: () => number
}

export interface LiveProjectionAndOwnerChannelRuntime {
  projectLocalChange(input: LocalChangeInput): LocalProjectionResult
  getProjectionMetrics(): ProjectionLatencyMetrics
  registerTrustedChannel(input: RegisterTrustedChannelInput): {
    readonly ok: boolean
    readonly code: 'ok' | 'invalid-input' | 'channel-revoked' | 'capacity-exceeded'
  }
  disconnectTrustedChannel(channelId: Id): boolean
  revokeTrustedChannel(channelId: Id, reason?: string): boolean
  submitTrustedDirective(input: TrustedDirectiveInput): TrustedDirectiveResult
  createDuplexTopologyCoordinator(opts: DuplexCoordinatorOptions): DuplexCoordinator
  bindCrossNetwork(input: BindCrossNetworkInput): {
    readonly ok: boolean
    readonly code: 'ok' | 'invalid-input' | 'binding-already-exists' | 'capacity-exceeded'
  }
  unbindCrossNetwork(bindingId: Id): boolean
  subscribeCrossNetwork(bindingId: Id, listener: (msg: CrossNetworkDeliveredMessage) => void): () => void
  publishCrossNetwork(input: PublishCrossNetworkInput): {
    readonly ok: boolean
    readonly code: 'ok' | 'duplicate' | 'secret-prohibited' | 'invalid-input'
    readonly duplicate: boolean
    readonly deliveredCount: number
  }
  syncCrossNetwork(bindingId: Id, lastSeq: number): CrossNetworkSyncResult
  onCrossNetworkPulse(listener: (pulse: CrossNetworkPulse) => void): () => void
  dispose(): void
}

const CRITICAL_LOCAL_CHANGE_KINDS: ReadonlySet<LocalChangeKind> = new Set([
  'blocked',
  'completed',
  'anomaly',
])

const MAX_TRUSTED_CHANNELS = 128
const MAX_CROSS_BINDINGS = 256
const MAX_SEEN_DIRECTIVES = 2048
const MAX_SEEN_SIDE_EFFECTS = 2048
const MAX_DELTA_BUFFER_PER_BINDING = 32
const MAX_ACTIVE_SPEECH_INTENTS = 128

interface RegisteredTrustedChannel {
  readonly channelId: Id
  readonly principalId: Id
  readonly role: PrincipalRole
  readonly proofKind: PrincipalProofKind
  readonly proofDigest: Buffer
  readonly expiresAt: number
  connected: boolean
  revoked: boolean
  revokeReason: string | null
}

interface InternalCrossBinding {
  readonly bindingId: Id
  readonly fromTopologyId: Id
  readonly toTopologyId: Id
  readonly allowedKinds: ReadonlySet<CrossNetworkPayloadKind>
  readonly scopes: ReadonlySet<string>
  readonly grantRef: CrossNetworkBindingGrant | null
  active: boolean
  seq: number
  readonly deltas: CrossNetworkDeliveredMessage[]
  latestSnapshot: Readonly<Record<string, JsonValue>> | null
  readonly listeners: Set<(msg: CrossNetworkDeliveredMessage) => void>
}

export function createLiveProjectionAndOwnerChannelRuntime(
  options: LiveProjectionRuntimeOptions,
): LiveProjectionAndOwnerChannelRuntime {
  const { workspace, threadSubscriptions, principalId: ownerPrincipalId, remoteApprovalSeam } = options
  const now = options.now ?? (() => Date.now())

  let lastLocalEventToGwMs: number | null = null
  let sampleCount = 0
  let localDigestedCount = 0
  let projectedToGwCount = 0

  const trustedChannels = new Map<Id, RegisteredTrustedChannel>()
  const permanentlyRevokedChannels = new Set<Id>()
  const seenDirectiveIds = new Set<Id>()

  const crossBindings = new Map<Id, InternalCrossBinding>()
  const seenSideEffectIds = new Set<Id>()
  const pulseListeners = new Set<(pulse: CrossNetworkPulse) => void>()

  const rememberBounded = (set: Set<Id>, val: Id, maxSize: number): void => {
    set.add(val)
    if (set.size > maxSize) {
      const oldest = set.values().next().value
      if (oldest !== undefined) set.delete(oldest)
    }
  }

  const verifyChannelForDirective = (
    input: TrustedDirectiveInput,
    ts: number,
  ):
    | { readonly ok: true; readonly channel: RegisteredTrustedChannel; readonly proof: SanitizedChannelProof }
    | { readonly ok: false; readonly code: TrustedDirectiveResult['code'] } => {
    const cid = String(input.channelId || '').trim()
    if (permanentlyRevokedChannels.has(cid)) {
      return { ok: false, code: 'channel-revoked' }
    }
    const ch = trustedChannels.get(cid)
    if (!ch) {
      return { ok: false, code: 'unverified-principal' }
    }
    if (ch.revoked) {
      return { ok: false, code: 'channel-revoked' }
    }
    if (!ch.connected) {
      return { ok: false, code: 'channel-disconnected' }
    }
    if (ch.expiresAt <= ts) {
      return { ok: false, code: 'channel-expired' }
    }
    if (!verifyProofDigest(input.proofToken, ch.proofDigest)) {
      return { ok: false, code: 'unverified-principal' }
    }
    if (ch.role !== 'owner' || ch.principalId !== ownerPrincipalId) {
      return { ok: false, code: 'non-owner-cannot-escalate' }
    }
    return {
      ok: true,
      channel: ch,
      proof: Object.freeze({
        channelId: ch.channelId,
        principalId: ch.principalId,
        proofKind: ch.proofKind,
        verifiedAt: ts,
      }),
    }
  }

  const api: LiveProjectionAndOwnerChannelRuntime = {
    projectLocalChange(input) {
      const ts = typeof input?.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      if (
        !input ||
        !input.eventId ||
        !input.producerId ||
        !input.summary?.trim() ||
        !VALID_LOCAL_CHANGE_KINDS.has(String(input.changeKind || ''))
      ) {
        return Object.freeze({
          ok: false,
          code: 'invalid-input',
          projectedToGw: false,
          localDigested: false,
          waitedForGwLlm: false,
          localEventToGwMs: null,
        })
      }
      /* Trust boundary: unauthenticated local projection CANNOT spoof trusted-directive / provenance:'user'! */
      if (input.changeKind === 'trusted-directive') {
        return Object.freeze({
          ok: false,
          code: 'trusted-directive-requires-p2-channel',
          projectedToGw: false,
          localDigested: false,
          waitedForGwLlm: false,
          localEventToGwMs: null,
        })
      }
      if (input.secret === true || G7_SECRET_RE.test(input.summary)) {
        return Object.freeze({
          ok: false,
          code: 'secret-prohibited',
          projectedToGw: false,
          localDigested: false,
          waitedForGwLlm: false,
          localEventToGwMs: null,
        })
      }
      const salience = Number.isFinite(input.salience) ? Math.max(0, Math.min(1, input.salience)) : 0
      const shouldProject =
        CRITICAL_LOCAL_CHANGE_KINDS.has(input.changeKind) ||
        (input.changeKind !== 'routine-local' && salience >= 0.55)

      if (!shouldProject) {
        localDigestedCount += 1
        return Object.freeze({
          ok: true,
          code: 'local-digested',
          projectedToGw: false,
          localDigested: true,
          waitedForGwLlm: false,
          localEventToGwMs: null,
          gwAttentionDecision: 'ignore',
          gwActionDecision: 'none',
          gwExpressionDecision: 'silent',
        })
      }

      const rawProduced = input.producedAtMs
      const hasValidProducedAt = typeof rawProduced === 'number' && Number.isFinite(rawProduced) && rawProduced > 0
      const pkt = createTemporalFoldedPacket({
        messageId: `g7-proj-${input.eventId}`,
        correlationId: input.correlationId || `corr-${input.eventId}`,
        tier: 'component-gw',
        nodeId: input.producerId,
        ...(input.activityId ? { instanceId: input.activityId } : {}),
        stage: input.changeKind,
        summary: input.summary.trim(),
        observedAt: hasValidProducedAt ? rawProduced : ts,
        deltaMs: 0,
        expiresAt: ts + 300_000,
        provenance: 'fact',
        generation: workspace.snapshot().generation,
        ...(input.detailHandleId
          ? { expandRef: { handleId: input.detailHandleId, trustDomain: 'local-trusted' } }
          : {}),
        salience: {
          mode: input.changeKind === 'anomaly' || input.changeKind === 'blocked' ? 'unprompted-anomaly' : 'prompted-target',
          score: salience,
        },
      })

      const submitRes = workspace.submitTemporalPacket(pkt, {
        bucketKey: input.topologyId ? `topology:${input.topologyId}` : `producer:${input.producerId}`,
        nowMs: ts,
      })
      if (!submitRes.ok) {
        return Object.freeze({
          ok: false,
          code: 'gw-rejected',
          projectedToGw: false,
          localDigested: false,
          waitedForGwLlm: false,
          localEventToGwMs: null,
        })
      }

      const admittedAt = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? ts : now()
      /* Honest latency measurement: strictly null if producedAtMs is absent/invalid/future-skewed! */
      const latencyMs: number | null =
        hasValidProducedAt && admittedAt >= rawProduced ? admittedAt - rawProduced : null
      if (latencyMs !== null) {
        lastLocalEventToGwMs = latencyMs
        sampleCount += 1
      }
      projectedToGwCount += 1

      const isHighSalience = salience >= 0.75 || input.changeKind === 'blocked' || input.changeKind === 'anomaly'
      return Object.freeze({
        ok: true,
        code: 'ok',
        projectedToGw: true,
        localDigested: false,
        waitedForGwLlm: false,
        localEventToGwMs: latencyMs,
        packetId: pkt.messageId,
        gwAttentionDecision: isHighSalience ? 'focus' : 'fold-to-bucket',
        gwActionDecision:
          input.changeKind === 'blocked' || input.changeKind === 'opportunity'
            ? 'reevaluate-or-dispatch'
            : 'none',
        gwExpressionDecision:
          input.changeKind === 'completed' || input.changeKind === 'blocked' || input.changeKind === 'anomaly'
            ? 'propose-speech'
            : 'silent',
      })
    },

    getProjectionMetrics() {
      return Object.freeze({
        lastLocalEventToGwMs,
        sampleCount,
        localDigestedCount,
        projectedToGwCount,
      })
    },

    registerTrustedChannel(input) {
      const cid = String(input?.channelId || '').trim()
      const pid = String(input?.principalId || '').trim()
      const secret = typeof input?.proofSecret === 'string' ? input.proofSecret.trim() : ''
      if (
        !cid ||
        !pid ||
        !secret ||
        !VALID_ROLES.has(String(input?.role || '')) ||
        !VALID_PROOF_KINDS.has(String(input?.proofKind || '')) ||
        !Number.isFinite(input?.expiresAt)
      ) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (permanentlyRevokedChannels.has(cid)) {
        return Object.freeze({ ok: false, code: 'channel-revoked' })
      }
      if (!trustedChannels.has(cid) && trustedChannels.size >= MAX_TRUSTED_CHANNELS) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      trustedChannels.set(cid, {
        channelId: cid,
        principalId: pid,
        role: input.role,
        proofKind: input.proofKind,
        proofDigest: hashProofSecret(secret),
        expiresAt: input.expiresAt,
        connected: true,
        revoked: false,
        revokeReason: null,
      })
      return Object.freeze({ ok: true, code: 'ok' })
    },

    disconnectTrustedChannel(channelId) {
      const ch = trustedChannels.get(String(channelId || '').trim())
      if (!ch) return false
      ch.connected = false
      return true
    },

    revokeTrustedChannel(channelId, reason) {
      const cid = String(channelId || '').trim()
      if (!cid) return false
      permanentlyRevokedChannels.add(cid)
      const ch = trustedChannels.get(cid)
      if (!ch) return false
      ch.connected = false
      ch.revoked = true
      ch.revokeReason = reason || 'revoked'
      return true
    },

    submitTrustedDirective(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      if (input.secret === true || G7_SECRET_RE.test(String(input.summary || ''))) {
        return Object.freeze({ ok: false, code: 'secret-prohibited', userEquivalent: false })
      }
      const dirId = String(input.directiveId || '').trim()
      if (!dirId || seenDirectiveIds.has(dirId)) {
        return Object.freeze({ ok: false, code: 'replay-rejected', userEquivalent: false })
      }
      const verified = verifyChannelForDirective(input, ts)
      if (!verified.ok) {
        return Object.freeze({ ok: false, code: verified.code, userEquivalent: false })
      }

      /* DSH two-tier native permission gate (never bypass; fail-closed on seam exception; NEVER burn directiveId before approval!) */
      if (input.requiresNativeApproval === true && input.kind !== 'stop-all') {
        if (!remoteApprovalSeam) {
          return Object.freeze({
            ok: false,
            code: 'unsupported',
            userEquivalent: true,
            requiresNativeUiApproval: true,
            channelProof: verified.proof,
          })
        }
        if (!input.secondFactorConfirmed) {
          return Object.freeze({
            ok: false,
            code: 'approval-second-factor-required',
            userEquivalent: true,
            requiresNativeUiApproval: true,
            channelProof: verified.proof,
          })
        }
        let approved = false
        try {
          approved = Boolean(
            remoteApprovalSeam.verifyRemoteApproval({
              principalId: verified.proof.principalId,
              channelId: verified.proof.channelId,
              directiveId: dirId,
              summary: input.summary,
            }),
          )
        } catch {
          approved = false
        }
        if (!approved) {
          return Object.freeze({
            ok: false,
            code: 'approval-second-factor-required',
            userEquivalent: true,
            requiresNativeUiApproval: true,
            channelProof: verified.proof,
          })
        }
      }

      if (workspace.isDisposed() || workspace.isAdmissionBlocked()) {
        return Object.freeze({
          ok: false,
          code: 'gw-rejected',
          userEquivalent: true,
          channelProof: verified.proof,
        })
      }

      const corrId = input.correlationId || `corr-dir-${dirId}`
      const commitId = String(input.commitmentId || '').trim() || `commit-dir-${dirId}`

      if (input.kind === 'stop-all') {
        for (const c of workspace.listAdoptedCommitments()) {
          if (!c.stoppedByHuman && c.status !== 'completed' && c.status !== 'cancelled') {
            workspace.stopCommitment(c.commitmentId, `trusted-stop:${verified.proof.channelId}`, ts)
          }
        }
        rememberBounded(seenDirectiveIds, dirId, MAX_SEEN_DIRECTIVES)
        workspace.recordCausalLink({
          messageId: `dir-${dirId}`,
          causationId: null,
          correlationId: corrId,
          stage: 'trusted-owner-stop-all',
          dataPurpose: 'internal-record',
          timestampMs: ts,
          receipts: [
            {
              state: 'control-applied',
              reason: `userEquivalent=true|proof=${verified.proof.proofKind}|channel=${verified.proof.channelId}`,
              timestampMs: ts,
            },
          ],
        })
        return Object.freeze({
          ok: true,
          code: 'ok',
          userEquivalent: true,
          channelProof: verified.proof,
          frameRevision: workspace.snapshot().frameRevision,
        })
      }

      const adopted = workspace.adoptCommitment({
        commitmentId: commitId,
        summary: input.summary.trim(),
        correlationId: corrId,
        nowMs: ts,
      })
      if (!adopted.ok) {
        return Object.freeze({
          ok: false,
          code: 'gw-rejected',
          userEquivalent: true,
          channelProof: verified.proof,
        })
      }
      rememberBounded(seenDirectiveIds, dirId, MAX_SEEN_DIRECTIVES)
      workspace.recordCausalLink({
        messageId: `dir-${dirId}`,
        causationId: null,
        correlationId: corrId,
        stage: `trusted-owner-${input.kind}`,
        dataPurpose: 'internal-record',
        timestampMs: ts,
        receipts: [
          {
            state: 'control-applied',
            reason: `userEquivalent=true|proof=${verified.proof.proofKind}|channel=${verified.proof.channelId}`,
            timestampMs: ts,
          },
        ],
      })
      return Object.freeze({
        ok: true,
        code: 'ok',
        userEquivalent: true,
        channelProof: verified.proof,
        commitmentId: adopted.value.commitmentId,
        frameRevision: workspace.snapshot().frameRevision,
      })
    },

    createDuplexTopologyCoordinator(opts) {
      let activeWorkCommitmentId: Id | null = null
      let halted = false
      const activeSpeechIntents: Id[] = []

      const trackSpeechIntent = (id: Id): void => {
        activeSpeechIntents.push(id)
        while (activeSpeechIntents.length > MAX_ACTIVE_SPEECH_INTENTS) activeSpeechIntents.shift()
      }

      const safeCancelWork = (cid: Id, reason: string): void => {
        try {
          opts.onCancelWork?.(cid, reason)
        } catch {
          /* isolate callback error */
        }
      }

      const safeSpeechCallback = (intent: SpeechIntent): void => {
        try {
          opts.onSpeechIntentIssued?.(intent)
        } catch {
          /* isolate callback error */
        }
      }

      const bindWorkThread = (commitmentId: Id, summary: string, ts: number): void => {
        if (!threadSubscriptions) return
        const th = threadSubscriptions.ensureThread({
          sourceId: opts.workPipelineId,
          externalThreadKey: commitmentId,
          title: summary,
          nowMs: ts,
        })
        threadSubscriptions.subscribe({
          threadId: th.threadId,
          workerId: opts.workPipelineId,
          commitmentId,
          mode: 'action',
          allowedScope: { actions: ['work-update'], sourceIds: [opts.workPipelineId] },
          grantRevision: 1,
          nowMs: ts,
        })
      }

      return {
        nativeFullDuplexModelRequired: false,

        startWorkPlan({ commitmentId, summary, nowMs }) {
          const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
          /* Never allow unauthenticated startWorkPlan to silently override an owner-authenticated emergency stop! */
          if (halted) return Object.freeze({ ok: false, code: 'halted', commitmentId })
          const res = workspace.adoptCommitment({
            commitmentId,
            summary,
            correlationId: `corr-work-${commitmentId}`,
            nowMs: ts,
          })
          if (!res.ok) return Object.freeze({ ok: false, code: 'gw-rejected', commitmentId })
          const prevId = activeWorkCommitmentId
          const canonicalId = res.value.commitmentId
          activeWorkCommitmentId = canonicalId
          if (prevId && prevId !== canonicalId) {
            workspace.stopCommitment(prevId, `superseded-by:${canonicalId}`, ts)
            if (threadSubscriptions) threadSubscriptions.unsubscribeByCommitment(prevId, ts)
            safeCancelWork(prevId, `superseded-by:${canonicalId}`)
          }
          bindWorkThread(canonicalId, summary, ts)
          return Object.freeze({ ok: true, code: 'ok', commitmentId: canonicalId })
        },

        emitDialogTurn({ audience, summary, nowMs }) {
          const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
          if (halted) return Object.freeze({ ok: false })
          const si = workspace.issueSpeechIntent({
            audience,
            purpose: 'answer',
            commitmentIds: activeWorkCommitmentId ? [activeWorkCommitmentId] : [],
            allowedClaimScope: 'facts-only',
            summaryPreview: summary,
            correlationId: `corr-dlg-${ts}`,
            nowMs: ts,
          })
          if (!si.ok) return Object.freeze({ ok: false })
          trackSpeechIntent(si.value.intentId)
          safeSpeechCallback(si.value)
          return Object.freeze({ ok: true, speechIntent: si.value })
        },

        pivotWorkPlan({ channelId, proofToken, directiveId, nextCommitmentId, nextSummary, nowMs }) {
          const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
          const prevId = activeWorkCommitmentId
          const dirRes = api.submitTrustedDirective({
            directiveId,
            channelId,
            proofToken,
            kind: 'redirect-plan',
            commitmentId: nextCommitmentId,
            summary: nextSummary,
            nowMs: ts,
          })
          if (!dirRes.ok) {
            return Object.freeze({
              ok: false,
              code: dirRes.code,
              gwDecisionCount: 0,
              revokedCommitmentId: null,
              activeCommitmentId: activeWorkCommitmentId,
            })
          }
          const canonicalNext = dirRes.commitmentId ?? nextCommitmentId
          const didRevoke = Boolean(prevId && prevId !== canonicalNext)
          activeWorkCommitmentId = canonicalNext
          halted = false
          if (didRevoke && prevId) {
            workspace.stopCommitment(prevId, `pivoted-to:${canonicalNext}`, ts)
            if (threadSubscriptions) threadSubscriptions.unsubscribeByCommitment(prevId, ts)
            safeCancelWork(prevId, `pivoted-to:${canonicalNext}`)
          }
          bindWorkThread(canonicalNext, nextSummary, ts)
          return Object.freeze({
            ok: true,
            code: 'ok',
            gwDecisionCount: 1,
            revokedCommitmentId: didRevoke ? prevId : null,
            activeCommitmentId: activeWorkCommitmentId,
          })
        },

        reportCriticalWorkResult({ eventId, summary, producedAtMs, nowMs }) {
          const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
          if (halted) {
            return Object.freeze({ ok: false, speechIntentIssued: false, localEventToGwMs: null })
          }
          const proj = api.projectLocalChange({
            eventId,
            producerId: opts.workPipelineId,
            topologyId: opts.workPipelineId,
            changeKind: 'completed',
            salience: 0.95,
            summary,
            producedAtMs,
            nowMs: ts,
          })
          if (!proj.ok || !proj.projectedToGw) {
            return Object.freeze({ ok: false, speechIntentIssued: false, localEventToGwMs: proj.localEventToGwMs })
          }
          /* Record verified commitment receipt backed by proj.packetId BEFORE issuing verified-status SpeechIntent! */
          if (activeWorkCommitmentId && proj.packetId) {
            workspace.recordCommitmentReceipt({
              commitmentId: activeWorkCommitmentId,
              status: 'completed',
              receiptId: `rcpt-${eventId}`,
              evidenceIds: [proj.packetId],
              correlationId: `corr-crit-${eventId}`,
              nowMs: ts,
            })
          }
          const si = workspace.issueSpeechIntent({
            audience: 'local-foreground-user',
            purpose: 'result',
            evidenceIds: proj.packetId ? [proj.packetId] : [],
            commitmentIds: activeWorkCommitmentId ? [activeWorkCommitmentId] : [],
            allowedClaimScope: 'verified-status',
            summaryPreview: summary,
            correlationId: `corr-crit-${eventId}`,
            nowMs: ts,
          })
          if (!si.ok) {
            return Object.freeze({ ok: false, speechIntentIssued: false, localEventToGwMs: proj.localEventToGwMs })
          }
          trackSpeechIntent(si.value.intentId)
          safeSpeechCallback(si.value)
          return Object.freeze({
            ok: true,
            speechIntentIssued: true,
            speechIntent: si.value,
            localEventToGwMs: proj.localEventToGwMs,
          })
        },

        trustedEmergencyStop({ channelId, proofToken, directiveId, reason, nowMs }) {
          const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
          const stopRes = api.submitTrustedDirective({
            directiveId,
            channelId,
            proofToken,
            kind: 'stop-all',
            summary: reason || 'emergency-stop',
            nowMs: ts,
          })
          if (!stopRes.ok) {
            return Object.freeze({ ok: false, code: stopRes.code, dialogHalted: false, workHalted: false })
          }
          halted = true
          while (activeSpeechIntents.length > 0) {
            const id = activeSpeechIntents.pop()!
            workspace.revokeSpeechIntent(id, reason || 'trusted-emergency-stop')
          }
          if (activeWorkCommitmentId) {
            const prev = activeWorkCommitmentId
            activeWorkCommitmentId = null
            if (threadSubscriptions) threadSubscriptions.unsubscribeByCommitment(prev, ts)
            safeCancelWork(prev, reason || 'trusted-emergency-stop')
          }
          return Object.freeze({
            ok: true,
            code: 'ok',
            dialogHalted: true,
            workHalted: true,
          })
        },

        getState() {
          return Object.freeze({
            activeWorkCommitmentId,
            activeDialogSpeechIntentIds: Object.freeze([...activeSpeechIntents]),
            halted,
          })
        },
      }
    },

    bindCrossNetwork(input) {
      const bid = String(input?.bindingId || '').trim()
      const from = String(input?.fromTopologyId || '').trim()
      const to = String(input?.toTopologyId || '').trim()
      const cleanKinds = Array.isArray(input?.allowedKinds)
        ? input.allowedKinds.filter((k): k is CrossNetworkPayloadKind => VALID_CROSS_KINDS.has(String(k)))
        : []
      const cleanScopes = Array.isArray(input?.scope)
        ? input.scope.map((s) => String(s || '').trim()).filter(Boolean)
        : []
      /* Enforce explicit minimal scope (NEVER allow empty scope=[] as fail-open wildcard!) */
      if (!bid || !from || !to || from === to || cleanKinds.length === 0 || cleanScopes.length === 0) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (crossBindings.has(bid)) {
        return Object.freeze({ ok: false, code: 'binding-already-exists' })
      }
      if (crossBindings.size >= MAX_CROSS_BINDINGS) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      let safeGrant: CrossNetworkBindingGrant | null = null
      if (input.grantRef) {
        const gid = String(input.grantRef.grantId || '').trim()
        const gScopes = Array.isArray(input.grantRef.allowedScopes)
          ? [...new Set(input.grantRef.allowedScopes.map((s) => String(s || '').trim()).filter(Boolean))]
          : []
        if (!gid || gScopes.length === 0 || !Number.isFinite(input.grantRef.expiresAt)) {
          return Object.freeze({ ok: false, code: 'invalid-input' })
        }
        safeGrant = Object.freeze({
          grantId: gid,
          allowedScopes: Object.freeze(gScopes),
          expiresAt: input.grantRef.expiresAt,
        })
      }
      crossBindings.set(bid, {
        bindingId: bid,
        fromTopologyId: from,
        toTopologyId: to,
        allowedKinds: new Set(cleanKinds),
        scopes: new Set(cleanScopes),
        grantRef: safeGrant,
        active: true,
        seq: 0,
        deltas: [],
        latestSnapshot: null,
        listeners: new Set(),
      })
      return Object.freeze({ ok: true, code: 'ok' })
    },

    unbindCrossNetwork(bindingId) {
      const b = crossBindings.get(String(bindingId || '').trim())
      if (!b || !b.active) return false
      b.active = false
      b.listeners.clear()
      return true
    },

    subscribeCrossNetwork(bindingId, listener) {
      const b = crossBindings.get(String(bindingId || '').trim())
      if (!b || !b.active) return () => {}
      b.listeners.add(listener)
      return () => {
        b.listeners.delete(listener)
      }
    },

    publishCrossNetwork(input) {
      const ts = typeof input?.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const from = String(input?.fromTopologyId || '').trim()
      const seId = String(input?.sideEffectId || '').trim()
      const scopeTag = String(input?.scopeTag || '').trim()
      const summary = String(input?.summary || '').trim()
      if (!from || !seId || !scopeTag || !summary || !VALID_CROSS_KINDS.has(String(input?.kind || ''))) {
        return Object.freeze({ ok: false, code: 'invalid-input', duplicate: false, deliveredCount: 0 })
      }
      if (input.secret === true || G7_SECRET_RE.test(summary)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited', duplicate: false, deliveredCount: 0 })
      }
      let frozenSnapshot: Readonly<Record<string, JsonValue>> | null = null
      if (input.snapshotState !== undefined) {
        const snapCheck = inspectAndFreezeJsonRecord(input.snapshotState)
        if (!snapCheck.ok) {
          return Object.freeze({ ok: false, code: snapCheck.code, duplicate: false, deliveredCount: 0 })
        }
        frozenSnapshot = snapCheck.value
      }

      /* Scope sideEffectId dedup per producer topology so independent topologies never collide! */
      const scopedSeKey = `${from}\u0000${seId}`
      if (seenSideEffectIds.has(scopedSeKey)) {
        return Object.freeze({ ok: true, code: 'duplicate', duplicate: true, deliveredCount: 0 })
      }
      rememberBounded(seenSideEffectIds, scopedSeKey, MAX_SEEN_SIDE_EFFECTS)

      /* Producer privateState is intentionally NEVER read, copied, or exposed to subscribers or pulses! */
      void input.privateState

      let deliveredCount = 0
      for (const b of crossBindings.values()) {
        if (!b.active || b.fromTopologyId !== from) continue
        if (!b.allowedKinds.has(input.kind)) continue
        if (!b.scopes.has(scopeTag)) continue

        b.seq += 1
        /* Correlation NEVER mints execution authority: grantsNewAction is true ONLY for explicit non-expired grantRef on authorized control scope! */
        const grantsNewAction = Boolean(
          input.kind === 'control' &&
            b.grantRef &&
            b.grantRef.expiresAt > ts &&
            b.grantRef.allowedScopes.includes(scopeTag),
        )
        const msg: CrossNetworkDeliveredMessage = Object.freeze({
          bindingId: b.bindingId,
          fromTopologyId: b.fromTopologyId,
          toTopologyId: b.toTopologyId,
          seq: b.seq,
          kind: input.kind,
          scopeTag,
          sideEffectId: seId,
          summary,
          artifactHandleId: input.artifactHandleId ?? null,
          grantsNewAction,
          deliveredAt: ts,
        })
        b.deltas.push(msg)
        while (b.deltas.length > MAX_DELTA_BUFFER_PER_BINDING) b.deltas.shift()
        if (frozenSnapshot) {
          b.latestSnapshot = frozenSnapshot
        }
        for (const fn of [...b.listeners]) {
          try {
            fn(msg)
          } catch {
            /* isolate subscriber errors */
          }
        }
        const pulse: CrossNetworkPulse = Object.freeze({
          bindingId: b.bindingId,
          fromTopologyId: b.fromTopologyId,
          toTopologyId: b.toTopologyId,
          seq: b.seq,
          kind: input.kind,
          deliveredAt: ts,
        })
        for (const pfn of [...pulseListeners]) {
          try {
            pfn(pulse)
          } catch {
            /* isolate pulse listeners */
          }
        }
        deliveredCount += 1
      }

      return Object.freeze({ ok: true, code: 'ok', duplicate: false, deliveredCount })
    },

    syncCrossNetwork(bindingId, lastSeq) {
      const b = crossBindings.get(String(bindingId || '').trim())
      if (!b) {
        return Object.freeze({
          ok: false,
          code: 'binding-not-found',
          cursorGap: false,
          latestSeq: 0,
          deltas: Object.freeze([]),
          snapshot: null,
        })
      }
      if (!b.active) {
        return Object.freeze({
          ok: false,
          code: 'binding-inactive',
          cursorGap: false,
          latestSeq: b.seq,
          deltas: Object.freeze([]),
          snapshot: null,
        })
      }
      const cleanLast = typeof lastSeq === 'number' && Number.isFinite(lastSeq) ? Math.max(0, Math.floor(lastSeq)) : 0
      const oldestSeq = b.deltas[0]?.seq ?? b.seq + 1
      /* Both stale cursor behind ring buffer AND cursor ahead of restarted producer (`cleanLast > b.seq`) trigger honest cursor-gap + snapshot resync! */
      if (cleanLast > b.seq || cleanLast < oldestSeq - 1) {
        return Object.freeze({
          ok: true,
          code: 'ok',
          cursorGap: true,
          latestSeq: b.seq,
          deltas: Object.freeze([]),
          snapshot: b.latestSnapshot,
        })
      }
      const pending = b.deltas.filter((d) => d.seq > cleanLast)
      return Object.freeze({
        ok: true,
        code: 'ok',
        cursorGap: false,
        latestSeq: b.seq,
        deltas: Object.freeze(pending),
        snapshot: null,
      })
    },

    onCrossNetworkPulse(listener) {
      pulseListeners.add(listener)
      return () => {
        pulseListeners.delete(listener)
      }
    },

    dispose() {
      pulseListeners.clear()
      for (const b of crossBindings.values()) {
        b.active = false
        b.listeners.clear()
        b.deltas.length = 0
      }
      crossBindings.clear()
      trustedChannels.clear()
      seenDirectiveIds.clear()
      seenSideEffectIds.clear()
    },
  }

  return api
}
