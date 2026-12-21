/* Spec 026 · G5: Behavioral Context Derived View, Physical 6-Typing,
 * Semantic-Unit Inline & Spill (V6), Unique-ID Reference Graph Chained Recall (V6),
 * and Zero-Polling Live Understanding Probes.
 *
 * Guarantees (100% problem-agnostic, R-1 ~ R-6):
 *  - Pure derived view over GlobalWorkspace + ThreadSubscriptionEngine + optional Memory/Dialogue
 *    providers; NEVER a second fact database.
 *  - Fail-closed trust-domain defaults (`external-untrusted` when omitted/empty) and full local
 *    domain recognition (`local-foreground`, `local-trusted`, `local-private`, `local`, `local-owner`,
 *    `local-host`, `owner-local`, `owner`).
 *  - Physical 6-typing strictly classifies `internal-record` packets & internal directives as
 *    `internal-control`, physically excluding them from `language` role and human dialogue surfaces.
 *  - Inline & Spill operates strictly at whole semantic-unit boundaries with trust-domain, role, and
 *    audience guarded on-demand expansion (`expandSpilledRef`).
 *  - Chained Recall (`expandReferenceHop`, `chainedRecall`) traverses unique-ID references across
 *    trigger/thread/commitment/session/activity/evidence/expression/event even after a Worker exits,
 *    never leaking forbidden target refIds or relations across trust domains.
 *  - Graceful degradation when deep retrieval fails: core workspace facts remain 100% available.
 */
import { createHash } from 'node:crypto'
import type { Id } from './ir.ts'
import { isInternalRecordText, utf8ByteLength } from './envelope.ts'
import type { PhysicalMessageType } from './channel-expression-profiles.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { ThreadSubscriptionEngine } from './thread-subscriptions.ts'

export type BehavioralContextRole = 'gw' | 'router' | 'language' | 'pipeline-llm'

export type BehavioralOutcomeState =
  | 'confirmed'
  | 'pending'
  | 'unknown'
  | 'failed'
  | 'cancelled'
  | 'superseded'
  | 'negated'

export interface BehavioralDialogueSourceEntry {
  readonly entryId: Id
  readonly physicalType: PhysicalMessageType
  readonly actor: string
  readonly audience?: string | null
  readonly text: string
  readonly observedAt: number
  readonly messageId?: Id | null
  readonly causationId?: Id | null
  readonly correlationId?: Id | null
  readonly trustDomain?: string
}

export interface DeepMemoryRecallItem {
  readonly recordId: Id
  readonly summary: string
  readonly trustDomain: string
  readonly occurredAt: number
  readonly refId?: Id
}

export interface BehavioralTimelineEntry {
  readonly entryId: Id
  readonly physicalType: PhysicalMessageType
  readonly actor: string
  readonly audience: string | null
  readonly sourceId: Id
  readonly summary: string
  readonly observedAt: number
  readonly messageId: Id | null
  readonly causationId: Id | null
  readonly correlationId: Id | null
  readonly frameRevision: number
  readonly commitmentId: Id | null
  readonly activityId: Id | null
  readonly threadId: Id | null
  readonly sessionId: Id | null
  readonly evidenceIds: readonly Id[]
  readonly outcome: BehavioralOutcomeState
  readonly negation: string | null
  readonly intentRevision: number | null
  readonly trustDomain: string
  readonly refId: Id
}

export interface BehavioralActiveWorkEntry {
  readonly activityId: Id | null
  readonly commitmentId: Id | null
  readonly actor: string
  readonly boundSessionId: Id | null
  readonly status: string
  readonly goal: string
  readonly grantScope: readonly string[]
  readonly progress: string
  readonly target: Id | null
  readonly evidenceIds: readonly Id[]
  readonly updatedAt: number
  readonly frameRevision: number
  readonly trustDomain: string
}

export interface BehavioralIntentRevisionEntry {
  readonly intentId: Id
  readonly goal: string
  readonly revision: number
  readonly status: 'active' | 'superseded' | 'cancelled'
  readonly updatedAt: number
}

export interface SpilledContextRef {
  readonly refId: Id
  readonly entryId: Id
  readonly physicalType: PhysicalMessageType
  readonly summary: string
  readonly bytes: number
  readonly observedAt: number
  readonly trustDomain: string
}

export interface ReferenceGraphLink {
  readonly targetRefId: Id
  readonly relation: string
}

export type ReferenceNodeKind =
  | 'trigger'
  | 'thread'
  | 'commitment'
  | 'session'
  | 'activity'
  | 'evidence'
  | 'expression'
  | 'intent'
  | 'event'

export interface ReferenceGraphNodeInput {
  readonly refId: Id
  readonly kind: ReferenceNodeKind
  readonly summary: string
  readonly status?: string
  readonly trustDomain?: string
  readonly audience?: string | null
  readonly observedAt?: number
  readonly links?: readonly ReferenceGraphLink[]
}

export interface ReferenceGraphNode {
  readonly refId: Id
  readonly kind: ReferenceNodeKind
  readonly summary: string
  readonly status: string
  readonly trustDomain: string
  readonly audience: string | null
  readonly observedAt: number
  readonly links: readonly ReferenceGraphLink[]
}

export interface NextHopSummary {
  readonly refId: Id
  readonly kind: ReferenceNodeKind | 'unknown'
  readonly relation: string
  readonly summary: string
  readonly status: string
}

export interface ExpandReferenceHopResult {
  readonly ok: boolean
  readonly code: 'ok' | 'not-found' | 'trust-domain-forbidden'
  readonly node: ReferenceGraphNode | null
  readonly nextHops: readonly NextHopSummary[]
}

export interface ChainedRecallInput {
  readonly startRefId: Id
  readonly maxHops?: number
  readonly callerTrustDomain?: string
  readonly audience?: string
}

export interface ChainedRecallResult {
  readonly ok: boolean
  readonly code: 'ok' | 'not-found' | 'trust-domain-forbidden'
  readonly startRefId: Id
  readonly visitedNodes: readonly ReferenceGraphNode[]
  readonly traversedLinks: readonly { readonly fromRefId: Id; readonly toRefId: Id; readonly relation: string }[]
  readonly unresolvedRefIds: readonly Id[]
}

export interface BuildBehavioralContextInput {
  readonly role: BehavioralContextRole
  readonly audience?: string
  readonly callerTrustDomain?: string
  readonly query?: string
  readonly focusActivityId?: Id | null
  readonly focusCommitmentId?: Id | null
  readonly maxBytes?: number
  readonly includeDeepMemory?: boolean
  readonly nowMs?: number
}

export interface RoleSpecificProjection {
  readonly gw?: {
    readonly commitmentsCount: number
    readonly openConflictsCount: number
    readonly spotlightTargetId: Id | null
    readonly spotlightLabel: string
  }
  readonly router?: {
    readonly activeSubscriptionsCount: number
    readonly openCommitmentsCount: number
    readonly grantScopes: readonly string[]
  }
  readonly language?: {
    readonly audience: string
    readonly internalControlExcludedCount: number
    readonly verifiedActionCount: number
  }
  readonly pipelineLlm?: {
    readonly focusActivityId: Id | null
    readonly localPurpose: string
    readonly inputRelations: readonly string[]
    readonly constraints: readonly string[]
  }
}

export interface BehavioralContextView {
  readonly role: BehavioralContextRole
  readonly audience: string
  readonly callerTrustDomain: string
  readonly derivedFromFrameRevision: number
  readonly generation: number
  readonly capturedAt: number
  readonly activeWork: readonly BehavioralActiveWorkEntry[]
  readonly intentRevisions: readonly BehavioralIntentRevisionEntry[]
  readonly inlinedItems: readonly BehavioralTimelineEntry[]
  readonly spilledRefs: readonly SpilledContextRef[]
  readonly recentExpressionsToAudience: readonly BehavioralTimelineEntry[]
  readonly confirmedFacts: readonly string[]
  readonly unknownOrPending: readonly string[]
  readonly negativeOutcomes: readonly BehavioralTimelineEntry[]
  readonly nextExpected: readonly string[]
  readonly roleSpecific: RoleSpecificProjection
  readonly deepRetrievalDegraded: boolean
  readonly inlinedBytes: number
  readonly maxBytes: number
  readonly renderedSummary: string
}

export interface UnderstandingProbeInput {
  readonly question: string
  readonly targetSnippet?: string
  readonly audience?: string
  readonly callerTrustDomain?: string
  readonly nowMs?: number
}

export interface UnderstandingProbeResult {
  readonly grounded: boolean
  readonly known: boolean
  readonly fabricated: false
  readonly modelPollsPerformed: 0
  readonly deepRetrievalDegraded: boolean
  readonly frameRevision: number
  readonly answerSummary: string
  readonly confirmedFacts: readonly string[]
  readonly unknownOrPending: readonly string[]
  readonly causalAnchors: readonly {
    readonly messageId: Id | null
    readonly causationId: Id | null
    readonly correlationId: Id | null
    readonly speechIntentId: Id | null
    readonly frameRevision: number
  }[]
  readonly evidenceIds: readonly Id[]
  readonly speakerAttribution: {
    readonly actor: string
    readonly physicalType: PhysicalMessageType
    readonly messageId: Id | null
    readonly audience: string | null
    readonly observedAt: number
  } | null
}

export interface BehavioralContextEngineOptions {
  readonly workspace: GlobalWorkspace
  readonly threadSubscriptions?: ThreadSubscriptionEngine | null
  readonly readDialogueEntries?: (audience?: string) => readonly BehavioralDialogueSourceEntry[]
  readonly queryDeepMemory?: (query: string, callerTrustDomain: string) => Promise<readonly DeepMemoryRecallItem[]>
  readonly now?: () => number
}

export interface BehavioralContextEngine {
  buildBehavioralContext(input: BuildBehavioralContextInput): Promise<BehavioralContextView>
  expandSpilledRef(
    refId: Id,
    opts?: { readonly callerTrustDomain?: string; readonly role?: BehavioralContextRole; readonly audience?: string },
  ): Promise<{
    readonly ok: boolean
    readonly code: 'ok' | 'not-found' | 'trust-domain-forbidden' | 'internal-control-forbidden' | 'audience-mismatch'
    readonly item: BehavioralTimelineEntry | null
  }>
  indexReferenceNode(node: ReferenceGraphNodeInput): ReferenceGraphNode
  expandReferenceHop(refId: Id, opts?: { readonly callerTrustDomain?: string; readonly audience?: string }): ExpandReferenceHopResult
  chainedRecall(input: ChainedRecallInput): ChainedRecallResult
  answerUnderstandingProbe(input: UnderstandingProbeInput): Promise<UnderstandingProbeResult>
}

const LOCAL_TRUST_DOMAINS: ReadonlySet<string> = new Set([
  'local',
  'local-private',
  'local-foreground',
  'local-trusted',
  'local-owner',
  'local-host',
  'owner-local',
  'owner',
])

const VALID_PHYSICAL_TYPES: ReadonlySet<string> = new Set([
  'human-utterance',
  'external-observation',
  'self-action',
  'self-expression',
  'internal-control',
  'inference-candidate',
])

const isLocalTrustDomain = (td: string | undefined | null): boolean =>
  LOCAL_TRUST_DOMAINS.has(String(td || '').trim().toLowerCase())

/** Fail-closed trust domain resolution: omitted/empty callerTrustDomain ALWAYS defaults to 'external-untrusted'. */
const resolveCallerTrustDomain = (td: string | undefined | null): string => {
  const clean = String(td || '').trim()
  return clean.length > 0 ? clean : 'external-untrusted'
}

const canCallerReadTrustDomain = (callerTrustDomain: string, recordTrustDomain: string): boolean => {
  if (isLocalTrustDomain(callerTrustDomain)) return true
  const rec = String(recordTrustDomain || 'local-trusted').trim().toLowerCase()
  if (isLocalTrustDomain(rec)) return false
  return rec === String(callerTrustDomain || '').trim().toLowerCase() || rec === 'public' || rec === 'external-public'
}

const MAX_SPILLED_REFS = 256
const MAX_REF_NODES = 512
const MAX_LINKS_PER_NODE = 64

const makeSpillRefId = (entryId: string, frameRev: number): string => {
  const h = createHash('sha256').update(`${entryId}:${frameRev}`).digest('hex').slice(0, 10)
  return `spill:${entryId}:${h}`
}

const tokenizeQuery = (q: string): readonly string[] =>
  String(q || '')
    .toLowerCase()
    .split(/[\s,.;:!?，。；：！？/\\()[\]{}"'“”‘’]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)

const deriveChannelAudienceFromNodeId = (nodeId: string): string | null => {
  const raw = String(nodeId || '').trim()
  if (raw.startsWith('channel:')) {
    const sub = raw.slice('channel:'.length).trim()
    return sub || null
  }
  return null
}

const parseSurfaceFromReceiptReason = (reason: string): string | null => {
  const m = String(reason || '').match(/^surface=([^|\s]+)/i)
  return m?.[1]?.trim() || null
}

export function createBehavioralContextEngine(options: BehavioralContextEngineOptions): BehavioralContextEngine {
  const { workspace, threadSubscriptions, readDialogueEntries, queryDeepMemory } = options
  const now = options.now ?? (() => Date.now())

  const spilledStore = new Map<Id, BehavioralTimelineEntry>()
  const refNodes = new Map<Id, ReferenceGraphNode>()

  const upsertRefNode = (
    input: ReferenceGraphNodeInput,
    opts?: { readonly preserveExistingSummary?: boolean },
  ): ReferenceGraphNode => {
    const id = String(input.refId || '').trim()
    if (!id) {
      throw new RangeError('refId must be a non-empty string')
    }
    const existing = refNodes.get(id)
    const linkMap = new Map<string, ReferenceGraphLink>()
    for (const l of existing?.links ?? []) {
      linkMap.set(`${l.targetRefId}::${l.relation}`, l)
    }
    for (const l of input.links ?? []) {
      if (linkMap.size >= MAX_LINKS_PER_NODE) break
      const target = String(l.targetRefId || '').trim()
      const rel = String(l.relation || 'related').trim()
      if (target) linkMap.set(`${target}::${rel}`, Object.freeze({ targetRefId: target, relation: rel }))
    }
    const preserve = Boolean(opts?.preserveExistingSummary && existing)
    const incomingSummary = String(input.summary || '').trim()
    const incomingStatus = String(input.status || '').trim()
    const merged: ReferenceGraphNode = Object.freeze({
      refId: id,
      kind: existing && preserve ? existing.kind : input.kind,
      summary: preserve && existing!.summary ? existing!.summary : (incomingSummary || existing?.summary || ''),
      status: preserve && existing!.status ? existing!.status : (incomingStatus || existing?.status || 'active'),
      trustDomain: String(input.trustDomain || existing?.trustDomain || 'local-trusted').trim(),
      audience: input.audience !== undefined ? (input.audience ? String(input.audience).trim() : null) : (existing?.audience ?? null),
      observedAt:
        typeof input.observedAt === 'number' && Number.isFinite(input.observedAt)
          ? Math.max(input.observedAt, existing?.observedAt ?? 0)
          : (existing?.observedAt ?? now()),
      links: Object.freeze([...linkMap.values()].slice(0, MAX_LINKS_PER_NODE)),
    })
    if (refNodes.has(id)) refNodes.delete(id)
    refNodes.set(id, merged)
    while (refNodes.size > MAX_REF_NODES) {
      const oldest = refNodes.keys().next().value
      if (oldest !== undefined) refNodes.delete(oldest)
    }
    return merged
  }

  const canCallerReadRefNode = (callerTd: string, callerAudience: string | null, node: ReferenceGraphNode): boolean => {
    if (!canCallerReadTrustDomain(callerTd, node.trustDomain)) return false
    if (!isLocalTrustDomain(callerTd) && node.audience !== null) {
      return Boolean(callerAudience && callerAudience === node.audience)
    }
    return true
  }

  /** Filter a ReferenceGraphNode so non-local callers NEVER see forbidden targetRefIds, relations, or cross-audience nodes. */
  const sanitizeRefNodeForCaller = (node: ReferenceGraphNode, callerTd: string, callerAudience: string | null): ReferenceGraphNode => {
    if (isLocalTrustDomain(callerTd)) return node
    const allowedLinks = node.links.filter((l) => {
      const target = refNodes.get(l.targetRefId)
      if (!target) return false
      return canCallerReadRefNode(callerTd, callerAudience, target)
    })
    return Object.freeze({
      ...node,
      links: Object.freeze(allowedLinks),
    })
  }

  /** Collect every activityId mirrored by workspace.submitTemporalPacket (workspace.ts:2706 `tfp:${instanceId ?? nodeId}`) for internal-record packets. */
  const collectInternalRecordActivityIds = (packets: ReturnType<GlobalWorkspace['listRecentTemporalPackets']>): ReadonlySet<string> => {
    const out = new Set<string>()
    for (const pkt of packets) {
      if (pkt.dataPurpose === 'internal-record' || isInternalRecordText(pkt.folded.summary)) {
        out.add(pkt.nodeId)
        if (pkt.instanceId) out.add(pkt.instanceId)
        out.add(`tfp:${pkt.instanceId ?? pkt.nodeId}`.slice(0, 96))
        out.add(`tfp:${pkt.nodeId}`.slice(0, 96))
      }
    }
    return out
  }

  /** Synchronize live GW & Thread state into the bounded Reference Graph without overwriting richer indexed worker summaries. */
  const syncDerivedReferences = (ts: number): void => {
    const frame = workspace.snapshot()
    for (const c of workspace.listAdoptedCommitments()) {
      const links: ReferenceGraphLink[] = []
      if (c.boundSessionId) {
        links.push({ targetRefId: `session:${c.boundSessionId}`, relation: 'bound-session' })
        upsertRefNode(
          {
            refId: `session:${c.boundSessionId}`,
            kind: 'session',
            summary: `Session ${c.boundSessionId} bound to commitment ${c.commitmentId}`,
            status: c.status,
            trustDomain: 'local-trusted',
            observedAt: c.updatedAt,
            links: [{ targetRefId: `commitment:${c.commitmentId}`, relation: 'serves-commitment' }],
          },
          { preserveExistingSummary: true },
        )
      }
      for (const evId of c.evidenceIds) {
        links.push({ targetRefId: `evidence:${evId}`, relation: 'grounded-by-evidence' })
        upsertRefNode(
          {
            refId: `evidence:${evId}`,
            kind: 'evidence',
            summary: `Evidence ${evId} for commitment ${c.commitmentId}`,
            status: 'recorded',
            trustDomain: 'local-trusted',
            observedAt: c.updatedAt,
          },
          { preserveExistingSummary: true },
        )
      }
      upsertRefNode(
        {
          refId: `commitment:${c.commitmentId}`,
          kind: 'commitment',
          summary: c.summary,
          status: c.stoppedByHuman ? 'stopped-by-human' : c.status,
          trustDomain: 'local-trusted',
          observedAt: c.updatedAt,
          links,
        },
        { preserveExistingSummary: true },
      )
    }

    const recentPackets = workspace.listRecentTemporalPackets(48)
    const internalRecordActivityIds = collectInternalRecordActivityIds(recentPackets)

    for (const a of frame.activities) {
      if (
        internalRecordActivityIds.has(a.activityId) ||
        isInternalRecordText(a.summary) ||
        /^\[[^\]]+\]\s*(?:RECORD\s*#\d+|\[internal[-_\s]?record\]|【仅记录)/i.test(a.summary)
      ) {
        continue
      }
      upsertRefNode(
        {
          refId: `activity:${a.activityId}`,
          kind: 'activity',
          summary: a.summary,
          status: a.status,
          trustDomain: 'local-trusted',
          observedAt: a.updatedAt,
        },
        { preserveExistingSummary: true },
      )
    }

    /* Index live temporal packets (excluding internal-record) & expression causal entries with explicit audience scoping */
    for (const pkt of recentPackets) {
      if (pkt.temporal.expiresAt <= ts) continue
      if (pkt.dataPurpose === 'internal-record' || isInternalRecordText(pkt.folded.summary)) continue
      const td = pkt.expandRef?.trustDomain || 'local-trusted'
      const pktAudience = deriveChannelAudienceFromNodeId(pkt.nodeId)
      const links: ReferenceGraphLink[] = pkt.expandRef?.handleId
        ? [{ targetRefId: `evidence:${pkt.expandRef.handleId}`, relation: 'has-artifact' }]
        : []
      upsertRefNode(
        {
          refId: `event:${pkt.messageId}`,
          kind: 'event',
          summary: pkt.folded.summary,
          status: pkt.folded.stage,
          trustDomain: td,
          audience: pktAudience,
          observedAt: pkt.temporal.observedAt,
          links,
        },
        { preserveExistingSummary: true },
      )
    }

    const speechByIdRef = new Map(workspace.listIssuedSpeechIntents(128).map((s) => [s.intentId, s]))
    for (const ce of workspace.listRecentCausalEntries(64)) {
      if (ce.dataPurpose !== 'human-expression' || ce.stage === 'speech-intent-issued') continue
      const reason = ce.receipts?.[ce.receipts.length - 1]?.reason || ce.stage
      if (isInternalRecordText(reason)) continue
      const linkedIntent = ce.causationId ? (speechByIdRef.get(ce.causationId) ?? null) : null
      const surface = linkedIntent?.audience ?? parseSurfaceFromReceiptReason(reason)
      const td = surface && surface !== 'local-foreground' && surface !== 'local-foreground-user' ? 'external-untrusted' : 'local-trusted'
      const links: ReferenceGraphLink[] = ce.causationId
        ? [{ targetRefId: `event:${ce.causationId}`, relation: 'caused-by' }]
        : []
      upsertRefNode(
        {
          refId: `expression:${ce.messageId}`,
          kind: 'expression',
          summary: reason,
          status: ce.stage,
          trustDomain: td,
          audience: surface,
          observedAt: ce.timestampMs,
          links,
        },
        { preserveExistingSummary: true },
      )
    }

    if (threadSubscriptions) {
      const allSubs = threadSubscriptions.listAllSubscriptions()
      for (const th of threadSubscriptions.listThreads()) {
        /* Include BOTH active and revoked subscriptions so historical/exited commitment links stay traversable! */
        const subs = allSubs.filter((s) => s.threadId === th.threadId)
        const links: ReferenceGraphLink[] = subs.map((s) => ({
          targetRefId: `commitment:${s.commitmentId}`,
          relation: s.active ? 'subscribed-commitment' : 'revoked-commitment',
        }))
        upsertRefNode(
          {
            refId: `thread:${th.threadId}`,
            kind: 'thread',
            summary: th.title || `${th.sourceId}:${th.externalThreadKey}`,
            status: th.closedAt ? 'closed' : 'open',
            trustDomain: 'local-trusted',
            observedAt: th.updatedAt || ts,
            links,
          },
          { preserveExistingSummary: true },
        )
      }
    }
  }

  const collectDerivedEntries = (
    ts: number,
    audience: string,
    callerTrustDomain: string,
  ): {
    readonly allEntries: readonly BehavioralTimelineEntry[]
    readonly activeWork: readonly BehavioralActiveWorkEntry[]
    readonly intentRevisions: readonly BehavioralIntentRevisionEntry[]
  } => {
    const frame = workspace.snapshot()
    const commitments = workspace.listAdoptedCommitments()
    const causalEntries = workspace.listRecentCausalEntries(64)
    const speechIntents = workspace.listIssuedSpeechIntents(128)
    const packets = workspace.listRecentTemporalPackets(48)

    const speechById = new Map(speechIntents.map((s) => [s.intentId, s]))
    const causalByMsgId = new Map(causalEntries.map((c) => [c.messageId, c]))

    const entries: BehavioralTimelineEntry[] = []
    const activeWork: BehavioralActiveWorkEntry[] = []

    /* Identify exact mirrored activityIds (workspace.ts:2706 `tfp:${instanceId ?? nodeId}`) for internal-record packets! */
    const internalRecordActivityIds = collectInternalRecordActivityIds(packets)

    /* 1. Active work derived from GW commitments + activities (strictly trust-domain filtered) */
    for (const act of frame.activities) {
      const actIsInternal =
        internalRecordActivityIds.has(act.activityId) ||
        isInternalRecordText(act.summary) ||
        /^\[[^\]]+\]\s*(?:RECORD\s*#\d+|\[internal[-_\s]?record\]|【仅记录)/i.test(act.summary)
      const linkedCommitment =
        commitments.find((c) => c.summary && act.summary && c.boundSessionId && act.summary.includes(c.boundSessionId)) ?? null
      const workTrustDomain = 'local-trusted'
      if (canCallerReadTrustDomain(callerTrustDomain, workTrustDomain)) {
        if (!actIsInternal) {
          activeWork.push(
            Object.freeze({
              activityId: act.activityId,
              commitmentId: linkedCommitment?.commitmentId ?? null,
              actor: linkedCommitment?.boundSessionId ?? 'amadeus:worker',
              boundSessionId: linkedCommitment?.boundSessionId ?? null,
              status: act.status,
              goal: linkedCommitment?.summary ?? act.summary,
              grantScope: Object.freeze([...(linkedCommitment?.grantRef?.scope ?? [])]),
              progress: act.summary,
              target: act.activityId,
              evidenceIds: Object.freeze([...(linkedCommitment?.evidenceIds ?? [])]),
              updatedAt: act.updatedAt,
              frameRevision: frame.frameRevision,
              trustDomain: workTrustDomain,
            }),
          )
        }
        const outcome: BehavioralOutcomeState =
          act.status === 'failed'
            ? 'failed'
            : act.status === 'cancelled'
              ? 'cancelled'
              : act.status === 'completed' || act.status === 'done'
                ? 'confirmed'
                : 'pending'
        entries.push(
          Object.freeze({
            entryId: `act:${act.activityId}:${act.taskRevision}`,
            physicalType: actIsInternal ? 'internal-control' : 'self-action',
            actor: linkedCommitment?.boundSessionId ?? 'amadeus:worker',
            audience: null,
            sourceId: linkedCommitment?.boundSessionId ?? 'workspace',
            summary: `[${act.status}] ${act.summary}`,
            observedAt: act.updatedAt,
            messageId: null,
            causationId: null,
            correlationId: null,
            frameRevision: frame.frameRevision,
            commitmentId: linkedCommitment?.commitmentId ?? null,
            activityId: act.activityId,
            threadId: null,
            sessionId: linkedCommitment?.boundSessionId ?? null,
            evidenceIds: Object.freeze([...(linkedCommitment?.evidenceIds ?? [])]),
            outcome,
            negation: act.status === 'failed' || act.status === 'cancelled' ? act.summary : null,
            intentRevision: act.taskRevision,
            trustDomain: workTrustDomain,
            refId: `activity:${act.activityId}`,
          }),
        )
      }
    }

    for (const c of commitments) {
      if (!canCallerReadTrustDomain(callerTrustDomain, 'local-trusted')) continue
      if (!activeWork.some((w) => w.commitmentId === c.commitmentId)) {
        activeWork.push(
          Object.freeze({
            activityId: null,
            commitmentId: c.commitmentId,
            actor: c.boundSessionId ?? 'amadeus:gw',
            boundSessionId: c.boundSessionId ?? null,
            status: c.stoppedByHuman ? 'cancelled' : c.status,
            goal: c.summary,
            grantScope: Object.freeze([...(c.grantRef?.scope ?? [])]),
            progress: c.stoppedByHuman ? `Stopped by human: ${c.stopReason || 'stopped'}` : `${c.status}: ${c.summary}`,
            target: c.commitmentId,
            evidenceIds: Object.freeze([...c.evidenceIds]),
            updatedAt: c.updatedAt,
            frameRevision: c.basedOnFrameRevision,
            trustDomain: 'local-trusted',
          }),
        )
      }
      if (c.stoppedByHuman || c.status === 'failed' || c.status === 'cancelled') {
        entries.push(
          Object.freeze({
            entryId: `commit-neg:${c.commitmentId}:${c.updatedAt}`,
            physicalType: 'self-action',
            actor: c.boundSessionId ?? 'amadeus:gw',
            audience: null,
            sourceId: 'global-workspace',
            summary: `Commitment ${c.commitmentId} ${c.stoppedByHuman ? 'stopped by human' : c.status}: ${c.stopReason || c.summary}`,
            observedAt: c.updatedAt,
            messageId: null,
            causationId: null,
            correlationId: null,
            frameRevision: c.basedOnFrameRevision,
            commitmentId: c.commitmentId,
            activityId: null,
            threadId: null,
            sessionId: c.boundSessionId ?? null,
            evidenceIds: Object.freeze([...c.evidenceIds]),
            outcome: c.status === 'failed' ? 'failed' : 'cancelled',
            negation: c.stopReason || c.summary,
            intentRevision: c.commitmentRevision ?? 1,
            trustDomain: 'local-trusted',
            refId: `commitment:${c.commitmentId}`,
          }),
        )
      }
    }

    /* 2. External observations & folded temporal packets (respect expiry, internal-record typing, and channel audience!) */
    for (const pkt of packets) {
      if (pkt.temporal.expiresAt <= ts) continue
      const td = pkt.expandRef?.trustDomain || 'local-trusted'
      if (!canCallerReadTrustDomain(callerTrustDomain, td)) continue
      const isInternal = pkt.dataPurpose === 'internal-record' || isInternalRecordText(pkt.folded.summary)
      const pType: PhysicalMessageType = isInternal
        ? 'internal-control'
        : pkt.folded.provenance === 'inference'
          ? 'inference-candidate'
          : pkt.folded.provenance === 'tool'
            ? 'self-action'
            : pkt.folded.provenance === 'user'
              ? 'human-utterance'
              : 'external-observation'
      const pktAudience = deriveChannelAudienceFromNodeId(pkt.nodeId)
      entries.push(
        Object.freeze({
          entryId: `pkt:${pkt.messageId}`,
          physicalType: pType,
          actor: pkt.nodeId,
          audience: pktAudience,
          sourceId: pkt.nodeId,
          summary: pkt.folded.summary,
          observedAt: pkt.temporal.observedAt,
          messageId: pkt.messageId,
          causationId: pkt.causationId,
          correlationId: pkt.correlationId,
          frameRevision: frame.frameRevision,
          commitmentId: null,
          activityId: null,
          threadId: null,
          sessionId: null,
          evidenceIds: pkt.expandRef?.handleId ? Object.freeze([pkt.expandRef.handleId]) : Object.freeze([]),
          outcome: 'confirmed',
          negation: null,
          intentRevision: null,
          trustDomain: td,
          refId: `event:${pkt.messageId}`,
        }),
      )
    }

    /* 3. Dialogue entries (with mechanical reclassification of internal-record text / unknown types -> 'internal-control') */
    const seenDialogueMsgIds = new Set<string>()
    const dialogueItems = typeof readDialogueEntries === 'function' ? readDialogueEntries(audience) : []
    for (const d of dialogueItems) {
      const td = d.trustDomain || 'local-trusted'
      if (!canCallerReadTrustDomain(callerTrustDomain, td)) continue
      const validType = VALID_PHYSICAL_TYPES.has(d.physicalType) ? d.physicalType : 'internal-control'
      const effectiveType: PhysicalMessageType = isInternalRecordText(d.text) ? 'internal-control' : validType
      if (d.messageId) seenDialogueMsgIds.add(d.messageId)
      const linkedIntent = d.causationId ? speechById.get(d.causationId) ?? null : null
      entries.push(
        Object.freeze({
          entryId: d.entryId,
          physicalType: effectiveType,
          actor: d.actor,
          audience: d.audience ?? null,
          sourceId: d.actor,
          summary: d.text,
          observedAt: d.observedAt,
          messageId: d.messageId ?? null,
          causationId: d.causationId ?? null,
          correlationId: d.correlationId ?? null,
          frameRevision: linkedIntent?.basedOnFrameRevision ?? frame.frameRevision,
          commitmentId: linkedIntent?.commitmentIds?.[0] ?? null,
          activityId: linkedIntent?.activityScope?.activityId ?? null,
          threadId: null,
          sessionId: null,
          evidenceIds: Object.freeze([...(linkedIntent?.evidenceIds ?? [])]),
          outcome: 'confirmed',
          negation: null,
          intentRevision: null,
          trustDomain: td,
          refId: `expression:${d.messageId || d.entryId}`,
        }),
      )
    }

    /* 4. Production GW causal expression records (exclude speech-intent-issued, resolve true audience without misattributing unknown surfaces!) */
    for (const ce of causalEntries) {
      if (ce.dataPurpose !== 'human-expression') continue
      if (ce.stage === 'speech-intent-issued') continue
      if (seenDialogueMsgIds.has(ce.messageId)) continue
      /* Dedupe ':accepted' child receipts when parent utterance already exists in dialogue */
      if (ce.causationId && seenDialogueMsgIds.has(ce.causationId)) continue

      const parentCausal = ce.causationId ? (causalByMsgId.get(ce.causationId) ?? null) : null
      const directIntent = ce.causationId ? (speechById.get(ce.causationId) ?? null) : null
      const parentIntent = parentCausal?.causationId ? (speechById.get(parentCausal.causationId) ?? null) : null
      const linkedIntent = directIntent ?? parentIntent

      const receiptReason = ce.receipts?.[ce.receipts.length - 1]?.reason || ce.stage
      const parsedSurface = parseSurfaceFromReceiptReason(receiptReason)
      const resolvedAudience = linkedIntent?.audience ?? parsedSurface ?? null
      const isLocalSurface =
        resolvedAudience === 'local-foreground-user' || resolvedAudience === 'local-foreground'
      const td = resolvedAudience === null ? 'local-trusted' : isLocalSurface ? 'local-trusted' : 'external-untrusted'
      if (!canCallerReadTrustDomain(callerTrustDomain, td)) continue

      const isInternal = isInternalRecordText(receiptReason)
      const outcome: BehavioralOutcomeState =
        ce.stage === 'dispatch-confirmed'
          ? 'confirmed'
          : ce.stage === 'dispatch-unknown'
            ? 'unknown'
            : /fail|block|reject|error/i.test(ce.stage)
              ? 'failed'
              : 'pending'
      entries.push(
        Object.freeze({
          entryId: `causal:${ce.messageId}:${ce.stage}`,
          physicalType: isInternal ? 'internal-control' : 'self-expression',
          actor: 'amadeus:language',
          audience: resolvedAudience,
          sourceId: 'global-workspace',
          summary: receiptReason,
          observedAt: ce.timestampMs,
          messageId: ce.messageId,
          causationId: linkedIntent?.intentId ?? ce.causationId,
          correlationId: ce.correlationId,
          frameRevision: ce.frameRevision,
          commitmentId: linkedIntent?.commitmentIds?.[0] ?? null,
          activityId: linkedIntent?.activityScope?.activityId ?? null,
          threadId: null,
          sessionId: null,
          evidenceIds: Object.freeze([...(linkedIntent?.evidenceIds ?? [])]),
          outcome,
          negation: outcome === 'failed' ? receiptReason : null,
          intentRevision: null,
          trustDomain: td,
          refId: `expression:${ce.messageId}`,
        }),
      )
    }

    /* 5. Intent revisions derived directly from GW frame (local trust domains only) */
    const intentRevisions: BehavioralIntentRevisionEntry[] = isLocalTrustDomain(callerTrustDomain)
      ? frame.intents.map((it) =>
          Object.freeze({
            intentId: it.intentId,
            goal: it.goal,
            revision: it.revision,
            status: it.status,
            updatedAt: it.updatedAt,
          }),
        )
      : []

    entries.sort((a, b) => b.observedAt - a.observedAt)
    return {
      allEntries: Object.freeze(entries),
      activeWork: Object.freeze(activeWork),
      intentRevisions: Object.freeze(intentRevisions),
    }
  }

  return {
    indexReferenceNode(node) {
      return upsertRefNode(node)
    },

    expandReferenceHop(refId, opts) {
      const ts = now()
      syncDerivedReferences(ts)
      const callerTd = resolveCallerTrustDomain(opts?.callerTrustDomain)
      const callerAud = typeof opts?.audience === 'string' && opts.audience.trim() ? opts.audience.trim() : null
      const cleanId = String(refId || '').trim()
      const rawNode = refNodes.get(cleanId)
      if (!rawNode) {
        return Object.freeze({ ok: false, code: 'not-found', node: null, nextHops: Object.freeze([]) })
      }
      if (!canCallerReadRefNode(callerTd, callerAud, rawNode)) {
        return Object.freeze({ ok: false, code: 'trust-domain-forbidden', node: null, nextHops: Object.freeze([]) })
      }
      const safeNode = sanitizeRefNodeForCaller(rawNode, callerTd, callerAud)
      const nextHops: NextHopSummary[] = []
      for (const link of safeNode.links) {
        const target = refNodes.get(link.targetRefId)
        if (target && !canCallerReadRefNode(callerTd, callerAud, target)) continue
        if (!target && !isLocalTrustDomain(callerTd)) continue
        nextHops.push(
          Object.freeze({
            refId: link.targetRefId,
            kind: target?.kind ?? 'unknown',
            relation: link.relation,
            summary: target?.summary ?? '(unresolved reference)',
            status: target?.status ?? 'unresolved',
          }),
        )
      }
      return Object.freeze({ ok: true, code: 'ok', node: safeNode, nextHops: Object.freeze(nextHops) })
    },

    chainedRecall(input) {
      const ts = now()
      syncDerivedReferences(ts)
      const callerTd = resolveCallerTrustDomain(input.callerTrustDomain)
      const callerAud = typeof input.audience === 'string' && input.audience.trim() ? input.audience.trim() : null
      const maxHops =
        typeof input.maxHops === 'number' && Number.isFinite(input.maxHops)
          ? Math.max(1, Math.min(6, Math.floor(input.maxHops)))
          : 3
      const startId = String(input.startRefId || '').trim()
      const root = refNodes.get(startId)
      if (!root) {
        return Object.freeze({
          ok: false,
          code: 'not-found',
          startRefId: startId,
          visitedNodes: Object.freeze([]),
          traversedLinks: Object.freeze([]),
          unresolvedRefIds: Object.freeze(isLocalTrustDomain(callerTd) ? [startId] : []),
        })
      }
      if (!canCallerReadRefNode(callerTd, callerAud, root)) {
        return Object.freeze({
          ok: false,
          code: 'trust-domain-forbidden',
          startRefId: startId,
          visitedNodes: Object.freeze([]),
          traversedLinks: Object.freeze([]),
          unresolvedRefIds: Object.freeze([]),
        })
      }

      const visited = new Map<Id, ReferenceGraphNode>()
      const enqueued = new Set<Id>([startId])
      const traversedLinks: { readonly fromRefId: Id; readonly toRefId: Id; readonly relation: string }[] = []
      const unresolved = new Set<Id>()
      const queue: { readonly id: Id; readonly depth: number }[] = [{ id: startId, depth: 0 }]

      while (queue.length > 0) {
        const cur = queue.shift()!
        if (visited.has(cur.id)) continue
        const rawNode = refNodes.get(cur.id)
        if (!rawNode) {
          if (isLocalTrustDomain(callerTd)) unresolved.add(cur.id)
          continue
        }
        if (!canCallerReadRefNode(callerTd, callerAud, rawNode)) continue
        const safeNode = sanitizeRefNodeForCaller(rawNode, callerTd, callerAud)
        visited.set(cur.id, safeNode)
        if (cur.depth >= maxHops) continue
        for (const link of safeNode.links) {
          const target = refNodes.get(link.targetRefId)
          if (target && !canCallerReadRefNode(callerTd, callerAud, target)) continue
          if (!target && !isLocalTrustDomain(callerTd)) continue
          traversedLinks.push(Object.freeze({ fromRefId: cur.id, toRefId: link.targetRefId, relation: link.relation }))
          if (!enqueued.has(link.targetRefId)) {
            enqueued.add(link.targetRefId)
            queue.push({ id: link.targetRefId, depth: cur.depth + 1 })
          }
        }
      }

      return Object.freeze({
        ok: true,
        code: 'ok',
        startRefId: startId,
        visitedNodes: Object.freeze([...visited.values()]),
        traversedLinks: Object.freeze(traversedLinks),
        unresolvedRefIds: Object.freeze([...unresolved]),
      })
    },

    async expandSpilledRef(refId, opts) {
      const callerTd = resolveCallerTrustDomain(opts?.callerTrustDomain)
      const item = spilledStore.get(String(refId || '').trim())
      if (!item) {
        return Object.freeze({ ok: false, code: 'not-found', item: null })
      }
      if (!canCallerReadTrustDomain(callerTd, item.trustDomain)) {
        return Object.freeze({ ok: false, code: 'trust-domain-forbidden', item: null })
      }
      if (opts?.role === 'language' && (item.physicalType === 'internal-control' || isInternalRecordText(item.summary))) {
        return Object.freeze({ ok: false, code: 'internal-control-forbidden', item: null })
      }
      if (!isLocalTrustDomain(callerTd)) {
        const reqAud = String(opts?.audience || '').trim()
        if (!reqAud || !item.audience || item.audience !== reqAud) {
          return Object.freeze({ ok: false, code: 'audience-mismatch', item: null })
        }
      }
      return Object.freeze({ ok: true, code: 'ok', item })
    },

    async buildBehavioralContext(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const role = input.role
      const audience = String(input.audience || 'local-foreground-user').trim()
      const callerTd = resolveCallerTrustDomain(input.callerTrustDomain)
      const callerIsLocal = isLocalTrustDomain(callerTd)
      const maxBytes =
        typeof input.maxBytes === 'number' && Number.isFinite(input.maxBytes)
          ? Math.max(512, Math.min(65_536, Math.floor(input.maxBytes)))
          : 8192
      const frame = workspace.snapshot()

      syncDerivedReferences(ts)
      const { allEntries, activeWork, intentRevisions } = collectDerivedEntries(ts, audience, callerTd)

      let deepRetrievalDegraded = false
      const extraDeepEntries: BehavioralTimelineEntry[] = []
      if (input.includeDeepMemory !== false && queryDeepMemory && input.query && input.query.trim()) {
        try {
          const hits = await queryDeepMemory(input.query.trim(), callerTd)
          for (const h of hits.slice(0, 6)) {
            if (!canCallerReadTrustDomain(callerTd, h.trustDomain)) continue
            if (role === 'language' && isInternalRecordText(h.summary)) continue
            if (!callerIsLocal) continue
            extraDeepEntries.push(
              Object.freeze({
                entryId: `mem:${h.recordId}`,
                physicalType: 'external-observation',
                actor: 'memory:unified',
                audience: null,
                sourceId: 'memory',
                summary: h.summary,
                observedAt: h.occurredAt,
                messageId: null,
                causationId: null,
                correlationId: null,
                frameRevision: frame.frameRevision,
                commitmentId: null,
                activityId: null,
                threadId: null,
                sessionId: null,
                evidenceIds: Object.freeze([h.recordId]),
                outcome: 'confirmed',
                negation: null,
                intentRevision: null,
                trustDomain: h.trustDomain,
                refId: h.refId || `evidence:${h.recordId}`,
              }),
            )
          }
        } catch {
          deepRetrievalDegraded = true
        }
      }

      /* Role-specific filtering + STRICT physical exclusion of internal-control & cross-audience items! */
      let internalControlExcludedCount = 0
      const roleFiltered: BehavioralTimelineEntry[] = []
      for (const item of [...allEntries, ...extraDeepEntries]) {
        if (role === 'language') {
          if (item.physicalType === 'internal-control' || isInternalRecordText(item.summary)) {
            internalControlExcludedCount += 1
            continue
          }
          if (!callerIsLocal) {
            /* Strict cross-audience isolation for non-local callers: ONLY items explicitly scoped to this audience! */
            if (!item.audience || item.audience !== audience) continue
          } else if (
            (item.physicalType === 'self-expression' || item.physicalType === 'human-utterance') &&
            item.audience !== audience
          ) {
            continue
          }
        } else if (!callerIsLocal) {
          /* Non-local caller on any role only sees entries explicitly scoped to its audience */
          if (!item.audience || item.audience !== audience) continue
        }
        roleFiltered.push(item)
      }

      /* Semantic-unit Inline & Spill: fit WHOLE entries within maxBytes; spill overflow intact with expandRef! */
      const inlinedItems: BehavioralTimelineEntry[] = []
      const spilledRefs: SpilledContextRef[] = []
      let usedBytes = 0
      const itemBudget = Math.max(256, Math.floor(maxBytes * 0.7))

      for (const item of roleFiltered) {
        const entryBytes = utf8ByteLength(JSON.stringify(item))
        if (inlinedItems.length === 0 || usedBytes + entryBytes <= itemBudget) {
          inlinedItems.push(item)
          usedBytes += entryBytes
        } else {
          const spillId = makeSpillRefId(item.entryId, frame.frameRevision)
          if (spilledStore.has(spillId)) spilledStore.delete(spillId)
          spilledStore.set(spillId, item)
          while (spilledStore.size > MAX_SPILLED_REFS) {
            const oldest = spilledStore.keys().next().value
            if (oldest !== undefined) spilledStore.delete(oldest)
          }
          spilledRefs.push(
            Object.freeze({
              refId: spillId,
              entryId: item.entryId,
              physicalType: item.physicalType,
              summary: `[spilled ${item.physicalType}] ${item.actor} @ ${item.observedAt} (ref=${spillId})`,
              bytes: entryBytes,
              observedAt: item.observedAt,
              trustDomain: item.trustDomain,
            }),
          )
        }
      }

      const recentExpressionsToAudience = Object.freeze(
        roleFiltered
          .filter((it) => it.physicalType === 'self-expression' && it.audience === audience)
          .slice(0, 8),
      )
      const negativeOutcomes = Object.freeze(
        roleFiltered.filter(
          (it) => it.outcome === 'failed' || it.outcome === 'cancelled' || it.outcome === 'negated' || Boolean(it.negation),
        ),
      )
      const confirmedFacts = Object.freeze(
        inlinedItems.filter((it) => it.outcome === 'confirmed' && it.physicalType !== 'internal-control').map((it) => it.summary),
      )
      const unknownOrPending = Object.freeze([
        ...activeWork
          .filter((w) => w.status === 'running' || w.status === 'pending' || w.status === 'adopted' || w.status === 'assignment-started')
          .map((w) => `${w.actor}: ${w.progress}`),
        ...inlinedItems.filter((it) => it.outcome === 'unknown' || it.outcome === 'pending').map((it) => it.summary),
      ])
      const nextExpected = Object.freeze(
        activeWork
          .filter((w) => w.status === 'running' || w.status === 'adopted' || w.status === 'assignment-started')
          .map((w) => `Await verified update from ${w.actor} on "${w.goal}"`),
      )

      /* Gate ALL local GW/Thread/Spotlight metadata behind callerIsLocal! */
      const spotlight = callerIsLocal ? workspace.getSpotlight() : null
      const subs = callerIsLocal && threadSubscriptions ? threadSubscriptions.listAllSubscriptions().filter((s) => s.active) : []
      const focusActId = callerIsLocal
        ? (input.focusActivityId ??
          (spotlight && (spotlight.targetKind === 'session' || spotlight.targetKind === 'topology') ? spotlight.targetId : null))
        : null
      const focusedWork =
        callerIsLocal && focusActId
          ? activeWork.find((w) => w.activityId === focusActId || w.commitmentId === focusActId) ?? null
          : null

      const roleSpecific: RoleSpecificProjection = Object.freeze({
        ...(role === 'gw'
          ? {
              gw: Object.freeze({
                commitmentsCount: callerIsLocal ? workspace.listAdoptedCommitments().length : 0,
                openConflictsCount: callerIsLocal ? frame.conflicts.filter((c) => !c.resolved).length : 0,
                spotlightTargetId: spotlight?.targetId ?? null,
                spotlightLabel: spotlight?.label ?? '',
              }),
            }
          : {}),
        ...(role === 'router'
          ? {
              router: Object.freeze({
                activeSubscriptionsCount: subs.length,
                openCommitmentsCount: callerIsLocal
                  ? workspace
                      .listAdoptedCommitments()
                      .filter((c) => !c.stoppedByHuman && c.status !== 'completed' && c.status !== 'cancelled').length
                  : 0,
                grantScopes: Object.freeze(callerIsLocal ? [...new Set(activeWork.flatMap((w) => w.grantScope))] : []),
              }),
            }
          : {}),
        ...(role === 'language'
          ? {
              language: Object.freeze({
                audience,
                internalControlExcludedCount,
                verifiedActionCount: activeWork.length,
              }),
            }
          : {}),
        ...(role === 'pipeline-llm'
          ? {
              pipelineLlm: Object.freeze({
                focusActivityId: focusActId,
                localPurpose: callerIsLocal
                  ? (focusedWork?.progress || focusedWork?.goal || spotlight?.label || 'local-pipeline-step')
                  : 'scoped-external-step',
                inputRelations: Object.freeze(callerIsLocal ? (focusedWork?.evidenceIds ?? []) : []),
                constraints: Object.freeze(callerIsLocal ? (focusedWork?.grantScope ?? []) : []),
              }),
            }
          : {}),
      })

      /* Compose budget-bounded whole-line rendered summary (strictly ZERO internal-control text for Language!) */
      const candidateLines: string[] = []
      if (activeWork.length > 0) {
        candidateLines.push(
          `[当前活动/责任 frameRev=${frame.frameRevision}] ` +
            activeWork.map((w) => `${w.actor}(${w.status}): ${w.progress}`).join('；'),
        )
      }
      const inlinedNegatives = inlinedItems.filter(
        (it) => it.outcome === 'failed' || it.outcome === 'cancelled' || it.outcome === 'negated' || Boolean(it.negation),
      )
      if (inlinedNegatives.length > 0) {
        candidateLines.push(`[失败/取消/否定事实] ${inlinedNegatives.map((n) => n.summary).join('；')}`)
      }
      if (recentExpressionsToAudience.length > 0) {
        candidateLines.push(`[对当前受众近期表达] ${recentExpressionsToAudience.slice(0, 3).map((e) => e.summary).join('；')}`)
      }
      if (spilledRefs.length > 0) {
        candidateLines.push(`[可按需展开溢出句柄] ${spilledRefs.slice(0, 8).map((s) => s.refId).join(', ')}`)
      }
      const summaryLines: string[] = []
      let summaryBytes = 0
      for (const line of candidateLines) {
        const lineBytes = utf8ByteLength(line) + 1
        if (summaryLines.length === 0 || summaryBytes + lineBytes <= maxBytes) {
          summaryLines.push(line)
          summaryBytes += lineBytes
        }
      }

      return Object.freeze({
        role,
        audience,
        callerTrustDomain: callerTd,
        derivedFromFrameRevision: frame.frameRevision,
        generation: frame.generation,
        capturedAt: ts,
        activeWork,
        intentRevisions: Object.freeze(intentRevisions),
        inlinedItems: Object.freeze(inlinedItems),
        spilledRefs: Object.freeze(spilledRefs),
        recentExpressionsToAudience,
        confirmedFacts,
        unknownOrPending,
        negativeOutcomes,
        nextExpected,
        roleSpecific,
        deepRetrievalDegraded,
        inlinedBytes: usedBytes,
        maxBytes,
        renderedSummary: summaryLines.join('\n'),
      })
    },

    async answerUnderstandingProbe(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const audience = String(input.audience || 'local-foreground-user').trim()
      const callerTd = resolveCallerTrustDomain(input.callerTrustDomain)
      const q = String(input.question || '').trim()
      const snippet = String(input.targetSnippet || '').trim()

      const view = await this.buildBehavioralContext({
        role: 'language',
        audience,
        callerTrustDomain: callerTd,
        query: snippet || q,
        includeDeepMemory: true,
        nowMs: ts,
      })

      const isWhySpeech = /为什么这么说|为何这么说|why did you say|reason for saying/i.test(q)
      const isWhoSaid = /谁说的|是谁说|who said|which speaker/i.test(q)

      /* 1. Speaker attribution probe ("那句话是谁说的") */
      if (isWhoSaid) {
        const candidates = view.inlinedItems.filter(
          (it) => it.physicalType === 'human-utterance' || it.physicalType === 'self-expression' || it.physicalType === 'external-observation',
        )
        const matched = snippet
          ? candidates.find((it) => it.summary.toLowerCase().includes(snippet.toLowerCase())) ?? null
          : candidates[0] ?? null
        if (!matched) {
          return Object.freeze({
            grounded: true,
            known: false,
            fabricated: false,
            modelPollsPerformed: 0,
            deepRetrievalDegraded: view.deepRetrievalDegraded,
            frameRevision: view.derivedFromFrameRevision,
            answerSummary: '未在当前受众可核实记录中找到匹配的发言来源。',
            confirmedFacts: Object.freeze([]),
            unknownOrPending: Object.freeze([snippet || q]),
            causalAnchors: Object.freeze([]),
            evidenceIds: Object.freeze([]),
            speakerAttribution: null,
          })
        }
        return Object.freeze({
          grounded: true,
          known: true,
          fabricated: false,
          modelPollsPerformed: 0,
          deepRetrievalDegraded: view.deepRetrievalDegraded,
          frameRevision: matched.frameRevision,
          answerSummary: `该句由 ${matched.actor}（${matched.physicalType}）发出：${matched.summary}`,
          confirmedFacts: Object.freeze([matched.summary]),
          unknownOrPending: Object.freeze([]),
          causalAnchors: Object.freeze([
            Object.freeze({
              messageId: matched.messageId,
              causationId: matched.causationId,
              correlationId: matched.correlationId,
              speechIntentId: matched.physicalType === 'self-expression' ? matched.causationId : null,
              frameRevision: matched.frameRevision,
            }),
          ]),
          evidenceIds: matched.evidenceIds,
          speakerAttribution: Object.freeze({
            actor: matched.actor,
            physicalType: matched.physicalType,
            messageId: matched.messageId,
            audience: matched.audience,
            observedAt: matched.observedAt,
          }),
        })
      }

      /* 2. Speech causation probe ("刚才为什么这么说") */
      if (isWhySpeech) {
        const expr = view.recentExpressionsToAudience[0] ?? null
        if (!expr) {
          return Object.freeze({
            grounded: true,
            known: false,
            fabricated: false,
            modelPollsPerformed: 0,
            deepRetrievalDegraded: view.deepRetrievalDegraded,
            frameRevision: view.derivedFromFrameRevision,
            answerSummary: '近期对当前受众尚无已确认的发言记录。',
            confirmedFacts: Object.freeze([]),
            unknownOrPending: Object.freeze(['no-recent-expression']),
            causalAnchors: Object.freeze([]),
            evidenceIds: Object.freeze([]),
            speakerAttribution: null,
          })
        }
        return Object.freeze({
          grounded: true,
          known: true,
          fabricated: false,
          modelPollsPerformed: 0,
          deepRetrievalDegraded: view.deepRetrievalDegraded,
          frameRevision: expr.frameRevision,
          answerSummary: `依据因果链（messageId=${expr.messageId ?? 'none'}, causationId=${expr.causationId ?? 'none'}, frameRev=${expr.frameRevision}）表达：${expr.summary}`,
          confirmedFacts: Object.freeze([expr.summary]),
          unknownOrPending: Object.freeze([]),
          causalAnchors: Object.freeze([
            Object.freeze({
              messageId: expr.messageId,
              causationId: expr.causationId,
              correlationId: expr.correlationId,
              speechIntentId: expr.causationId,
              frameRevision: expr.frameRevision,
            }),
          ]),
          evidenceIds: expr.evidenceIds,
          speakerAttribution: Object.freeze({
            actor: expr.actor,
            physicalType: expr.physicalType,
            messageId: expr.messageId,
            audience: expr.audience,
            observedAt: expr.observedAt,
          }),
        })
      }

      /* 3. Explicit target topic check (prevent hallucination / fabrication for unhappened events!) */
      if (snippet) {
        const tokens = tokenizeQuery(snippet)
        const lowSnippet = snippet.toLowerCase()
        const matchingWork = view.activeWork.filter(
          (w) =>
            w.goal.toLowerCase().includes(lowSnippet) ||
            w.progress.toLowerCase().includes(lowSnippet) ||
            tokens.some((t) => w.goal.toLowerCase().includes(t) || w.progress.toLowerCase().includes(t)),
        )
        const matchingItems = view.inlinedItems.filter(
          (it) => it.summary.toLowerCase().includes(lowSnippet) || tokens.some((t) => it.summary.toLowerCase().includes(t)),
        )
        if (matchingWork.length === 0 && matchingItems.length === 0) {
          return Object.freeze({
            grounded: true,
            known: false,
            fabricated: false,
            modelPollsPerformed: 0,
            deepRetrievalDegraded: view.deepRetrievalDegraded,
            frameRevision: view.derivedFromFrameRevision,
            answerSummary: `当前工作空间与记忆中未查到与“${snippet}”相关的已发生记录。`,
            confirmedFacts: Object.freeze([]),
            unknownOrPending: Object.freeze([snippet]),
            causalAnchors: Object.freeze([]),
            evidenceIds: Object.freeze([]),
            speakerAttribution: null,
          })
        }
      }

      /* 4. Live work / progress probe ("现在在做什么 / 进度如何"): distinguish running vs completed/failed honestly! */
      const inProgress = view.activeWork.filter(
        (w) => w.status === 'running' || w.status === 'pending' || w.status === 'adopted' || w.status === 'assignment-started',
      )
      const finishedOrStopped = view.activeWork.filter(
        (w) => w.status === 'completed' || w.status === 'done' || w.status === 'failed' || w.status === 'cancelled',
      )
      const inProgressLines = inProgress.map((w) => `${w.actor} (${w.status}): ${w.progress}`)
      const finishedLines = finishedOrStopped.map((w) => `${w.actor} (${w.status}): ${w.progress}`)
      const evidenceIds = [...new Set(view.activeWork.flatMap((w) => w.evidenceIds))]
      const anchors = view.recentExpressionsToAudience.slice(0, 3).map((e) =>
        Object.freeze({
          messageId: e.messageId,
          causationId: e.causationId,
          correlationId: e.correlationId,
          speechIntentId: e.causationId,
          frameRevision: e.frameRevision,
        }),
      )
      const answerParts: string[] = []
      if (inProgressLines.length > 0) {
        answerParts.push(`当前正在推进（frameRev=${view.derivedFromFrameRevision}）：${inProgressLines.join('；')}`)
      }
      if (finishedLines.length > 0) {
        answerParts.push(`已结束/异常记录：${finishedLines.join('；')}`)
      }
      return Object.freeze({
        grounded: true,
        known: inProgressLines.length > 0 || finishedLines.length > 0 || view.confirmedFacts.length > 0,
        fabricated: false,
        modelPollsPerformed: 0,
        deepRetrievalDegraded: view.deepRetrievalDegraded,
        frameRevision: view.derivedFromFrameRevision,
        answerSummary: answerParts.length > 0 ? answerParts.join(' | ') : '当前没有活跃进行中的后台活动。',
        confirmedFacts: Object.freeze([...finishedLines, ...view.confirmedFacts]),
        unknownOrPending: Object.freeze([...inProgressLines, ...view.unknownOrPending]),
        causalAnchors: Object.freeze(anchors),
        evidenceIds: Object.freeze(evidenceIds),
        speakerAttribution: null,
      })
    },
  }
}
