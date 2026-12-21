/* Spec 026 · G1 (IR-2A): Thread Registry, Many-to-Many Subscriptions (V5),
 * Two-Level Deterministic/Semantic Event Filtering (V4), Stable Event Identity,
 * and Scoped Watch Policy Governance + Legacy Quarantine Migration.
 *
 * Guarantees (100% problem-agnostic, R-1 ~ R-6):
 *  - Cross-source identities NEVER merge solely by display name or externalThreadKey (`threadId` keys on `sourceId + externalThreadKey`).
 *  - Cursor identity (`cursorId`), event identity (`eventId`), and side-effect identity (`sideEffectId`) are strictly separated.
 *  - Many-to-many subscriptions (`1 Worker <-> N Threads`, `1 Thread <-> N Workers`) route authorized follow-ups directly without creating duplicate tasks.
 *  - `context-only` subscriptions NEVER mint or expand action authority (`actionAuthorized: false`, `grantsNewAction: false`).
 *  - Out-of-scope requests on a subscribed Thread are NOT swallowed by an old commitment (`needsGwReevaluation: true`).
 *  - Semantic Watch policies MUST declare an explicit scope and expiry; omitting scope NEVER silently upgrades to `global`.
 *  - Legacy unscoped or timeless watch policies are quarantined (`status: 'quarantined-legacy'`) with audit evidence preserved.
 */
import { createHash } from 'node:crypto'
import type { Id } from './ir.ts'

export type SubscriptionMode = 'action' | 'context-only'

export interface SubscriptionAllowedScope {
  readonly actions: readonly string[]
  readonly sourceIds: readonly string[]
  readonly eventTypes?: readonly string[]
}

export interface ThreadRecord {
  readonly threadId: Id
  readonly sourceId: Id
  readonly externalThreadKey: string
  readonly principalId: Id
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly closedAt: number | null
}

export interface ThreadSubscription {
  readonly subscriptionId: Id
  readonly threadId: Id
  readonly workerId: Id
  readonly commitmentId: Id
  readonly mode: SubscriptionMode
  readonly allowedScope: SubscriptionAllowedScope
  readonly grantRevision: number
  readonly active: boolean
  readonly createdAt: number
  readonly revokedAt: number | null
}

export interface SubscribeThreadInput {
  readonly subscriptionId?: Id
  readonly threadId: Id
  readonly workerId: Id
  readonly commitmentId: Id
  readonly mode: SubscriptionMode
  readonly allowedScope: SubscriptionAllowedScope
  readonly grantRevision: number
  readonly nowMs?: number
}

export interface ThreadEventInput {
  readonly sourceId: Id
  readonly externalThreadKey: string
  readonly cursorId?: string | null
  readonly eventId: Id
  readonly sideEffectId?: Id | null
  readonly eventType: string
  readonly senderId: string
  readonly senderDisplayName?: string
  readonly summary: string
  readonly requestedAction?: string | null
  readonly observedAt?: number
}

export interface RoutedWorkerDelivery {
  readonly subscriptionId: Id
  readonly workerId: Id
  readonly commitmentId: Id
  readonly mode: SubscriptionMode
  readonly actionAuthorized: boolean
  readonly grantsNewAction: false
  readonly grantRevision: number
  readonly reason: string
}

export interface ThreadEventIngestResult {
  readonly ok: boolean
  readonly threadId: Id
  readonly stableDedupKey: string
  readonly eventId: Id
  readonly cursorId: string | null
  readonly sideEffectId: Id | null
  readonly duplicate: boolean
  readonly shouldCreateNewTask: boolean
  readonly needsGwReevaluation: boolean
  readonly routedToWorkers: readonly RoutedWorkerDelivery[]
  readonly reason: string
}

export interface WatchPolicyScope {
  readonly kind: 'session' | 'thread' | 'activity' | 'source' | 'global'
  readonly principalId: Id
  readonly targetSessionId?: Id | null
  readonly threadId?: Id | null
  readonly commitmentId?: Id | null
  readonly activityId?: Id | null
  readonly sourceInstanceId?: Id | null
  readonly eventTypes?: readonly string[]
  readonly audience?: string
  readonly expiresAt: number
  readonly explicitGlobal?: boolean
}

export interface SemanticWatchPolicy {
  readonly policyId: Id
  readonly naturalDirective: string
  readonly scope: WatchPolicyScope
  readonly revision: number
  readonly status: 'active' | 'expired' | 'revoked' | 'quarantined-legacy'
  readonly createdAt: number
  readonly updatedAt: number
}

export interface AddSemanticWatchPolicyInput {
  readonly policyId: Id
  readonly naturalDirective: string
  readonly scope: Partial<WatchPolicyScope>
  readonly nowMs?: number
}

export interface TwoLevelFilterEventInput {
  readonly sourceId: Id
  readonly targetSessionId?: Id | null
  readonly threadId?: Id | null
  readonly activityId?: Id | null
  readonly eventType: string
  readonly summary: string
  readonly observedAt?: number
}

export interface SlowPathEvaluatorResult {
  readonly matched: boolean
  readonly reason?: string
}

export interface TwoLevelFilterResult {
  readonly fastPathPassed: boolean
  readonly candidatePolicyIds: readonly Id[]
  readonly matchedPolicyIds: readonly Id[]
  readonly slowPathInvocations: number
  readonly reasons: readonly string[]
}

export interface LegacyWatchPolicyRaw {
  readonly targetSessionId?: unknown
  readonly sessionTitle?: unknown
  readonly naturalDirective?: unknown
  readonly cadenceMode?: unknown
  readonly active?: unknown
  readonly updatedAt?: unknown
  readonly scope?: unknown
  readonly expiresAt?: unknown
  readonly revision?: unknown
  readonly commitmentId?: unknown
  readonly recentReports?: unknown
}

export interface QuarantinedLegacyWatchPolicy {
  readonly targetSessionId: string
  readonly sessionTitle: string | null
  readonly naturalDirective: string
  readonly status: 'quarantined-legacy'
  readonly quarantineReason: string
  readonly originalUpdatedAt: number | null
  readonly quarantinedAt: number
}

export interface MigratedActiveWatchPolicy {
  readonly targetSessionId: string
  readonly sessionTitle: string | null
  readonly naturalDirective: string
  readonly cadenceMode: 'realtime-watch' | 'ambient-low-friction'
  readonly scope: Record<string, unknown>
  readonly expiresAt: number
  readonly revision: number
  readonly commitmentId: string | null
  readonly active: boolean
  readonly updatedAt: number
  readonly recentReports: readonly unknown[]
}

export interface LegacyWatchMigrationReport {
  readonly active: readonly MigratedActiveWatchPolicy[]
  readonly quarantined: readonly QuarantinedLegacyWatchPolicy[]
}

export interface HandbackRecord {
  readonly subscriptionId: Id
  readonly eventId: Id
  readonly reason: string
  readonly at: number
}

export interface ThreadSubscriptionEngineOptions {
  readonly principalId: Id
  readonly now?: () => number
  readonly maxThreads?: number
  readonly maxSubscriptions?: number
  readonly maxDedupKeys?: number
  readonly maxPolicies?: number
  readonly onHandback?: (record: HandbackRecord) => void
}

export interface ThreadSubscriptionEngine {
  ensureThread(input: {
    readonly sourceId: Id
    readonly externalThreadKey: string
    readonly title?: string
    readonly nowMs?: number
  }): ThreadRecord
  getThread(threadId: Id): ThreadRecord | null
  listThreads(): readonly ThreadRecord[]
  listAllSubscriptions(): readonly ThreadSubscription[]
  subscribe(
    input: SubscribeThreadInput,
  ):
    | { readonly ok: true; readonly value: ThreadSubscription }
    | { readonly ok: false; readonly code: 'thread-not-found' | 'invalid-input'; readonly message: string }
  unsubscribe(subscriptionId: Id, nowMs?: number): boolean
  unsubscribeByCommitment(commitmentId: Id, nowMs?: number): number
  handbackToGw(input: {
    readonly subscriptionId: Id
    readonly eventId: Id
    readonly reason: string
    readonly nowMs?: number
  }): { readonly ok: boolean; readonly queuedForGw: boolean; readonly reason: string }
  listHandbacks(): readonly HandbackRecord[]
  listWorkerSubscriptions(workerId: Id): readonly ThreadSubscription[]
  listThreadSubscriptions(threadId: Id): readonly ThreadSubscription[]
  ingestEvent(input: ThreadEventInput): ThreadEventIngestResult
  reconcileProcessedIdentity(input: {
    readonly sourceId: Id
    readonly externalThreadKey?: string | null
    readonly cursorId?: string | null
    readonly sideEffectId?: Id | null
  }): void
  addSemanticWatchPolicy(
    input: AddSemanticWatchPolicyInput,
  ):
    | { readonly ok: true; readonly value: SemanticWatchPolicy }
    | { readonly ok: false; readonly code: 'scope-required' | 'invalid-input' | 'expired'; readonly message: string }
  removeSemanticWatchPolicy(policyId: Id, nowMs?: number): boolean
  listSemanticWatchPolicies(nowMs?: number): readonly SemanticWatchPolicy[]
  evaluateTwoLevelFilter(
    event: TwoLevelFilterEventInput,
    slowPathEvaluator: (policy: SemanticWatchPolicy, event: TwoLevelFilterEventInput) => Promise<SlowPathEvaluatorResult> | SlowPathEvaluatorResult,
  ): Promise<TwoLevelFilterResult>
}

function buildCompositeThreadId(sourceId: string, externalThreadKey: string): string {
  const hash = createHash('sha256')
    .update(`${sourceId}\u0000${externalThreadKey}`)
    .digest('hex')
    .slice(0, 16)
  const cleanSrc = sourceId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'src'
  return `thr-${cleanSrc}-${hash}`
}

function buildContentDigestKey(input: ThreadEventInput): string {
  const digest = createHash('sha256')
    .update(`${input.sourceId}\u0000${input.externalThreadKey}\u0000${input.senderId}\u0000${input.eventType}\u0000${input.summary}`)
    .digest('hex')
    .slice(0, 20)
  return `dig:${input.sourceId}:${digest}`
}

function buildCursorKey(sourceId: string, externalThreadKey: string | null | undefined, cursorId: string): string {
  const cleanSrc = String(sourceId || '').trim()
  const cleanCur = String(cursorId || '').trim()
  const cleanExt = typeof externalThreadKey === 'string' && externalThreadKey.trim() ? externalThreadKey.trim() : '*'
  return `cur:${cleanSrc}\u0000${cleanExt}\u0000${cleanCur}`
}

function buildSideEffectKey(sourceId: string, sideEffectId: string): string {
  return `fx:${String(sourceId || '').trim()}\u0000${String(sideEffectId || '').trim()}`
}

export function migrateLegacyWatchPolicies(
  rawList: readonly LegacyWatchPolicyRaw[],
  nowMs = Date.now(),
): LegacyWatchMigrationReport {
  const active: MigratedActiveWatchPolicy[] = []
  const quarantined: QuarantinedLegacyWatchPolicy[] = []
  if (!Array.isArray(rawList)) {
    return Object.freeze({ active: Object.freeze([]), quarantined: Object.freeze([]) })
  }
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const sid = typeof item.targetSessionId === 'string' ? item.targetSessionId.trim() : ''
    const dir = typeof item.naturalDirective === 'string' ? item.naturalDirective.trim().slice(0, 1000) : ''
    const title = typeof item.sessionTitle === 'string' && item.sessionTitle.trim() ? item.sessionTitle.trim() : null
    const origUpdated = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : null
    if (!sid) {
      quarantined.push(
        Object.freeze({
          targetSessionId: '(missing)',
          sessionTitle: title,
          naturalDirective: dir,
          status: 'quarantined-legacy',
          quarantineReason: 'missing-target-session-id',
          originalUpdatedAt: origUpdated,
          quarantinedAt: nowMs,
        }),
      )
      continue
    }
    const rawScope =
      item.scope && typeof item.scope === 'object' && !Array.isArray(item.scope)
        ? (item.scope as Record<string, unknown>)
        : null
    const exp = typeof item.expiresAt === 'number' && Number.isFinite(item.expiresAt) ? item.expiresAt : null
    const isLegacyGlobal = sid === 'global' && rawScope?.explicitGlobal !== true
    if (!rawScope || exp === null || isLegacyGlobal) {
      const reason = isLegacyGlobal
        ? 'legacy-unscoped-global'
        : !rawScope
          ? 'missing-explicit-scope'
          : 'missing-expires-at'
      quarantined.push(
        Object.freeze({
          targetSessionId: sid,
          sessionTitle: title,
          naturalDirective: dir,
          status: 'quarantined-legacy',
          quarantineReason: reason,
          originalUpdatedAt: origUpdated,
          quarantinedAt: nowMs,
        }),
      )
      continue
    }
    if (exp <= nowMs) {
      quarantined.push(
        Object.freeze({
          targetSessionId: sid,
          sessionTitle: title,
          naturalDirective: dir,
          status: 'quarantined-legacy',
          quarantineReason: 'expired-on-load',
          originalUpdatedAt: origUpdated,
          quarantinedAt: nowMs,
        }),
      )
      continue
    }
    active.push(
      Object.freeze({
        targetSessionId: sid,
        sessionTitle: title,
        naturalDirective: dir,
        cadenceMode: item.cadenceMode === 'realtime-watch' ? 'realtime-watch' : 'ambient-low-friction',
        scope: Object.freeze({ ...rawScope }),
        expiresAt: exp,
        revision: typeof item.revision === 'number' && Number.isSafeInteger(item.revision) && item.revision > 0 ? item.revision : 1,
        commitmentId: typeof item.commitmentId === 'string' && item.commitmentId.trim() ? item.commitmentId.trim() : null,
        active: item.active !== false,
        updatedAt: origUpdated ?? nowMs,
        recentReports: Object.freeze(Array.isArray(item.recentReports) ? item.recentReports.slice(-12) : []),
      }),
    )
  }
  return Object.freeze({
    active: Object.freeze(active),
    quarantined: Object.freeze(quarantined),
  })
}

export function createThreadSubscriptionEngine(options: ThreadSubscriptionEngineOptions): ThreadSubscriptionEngine {
  const principalId = String(options.principalId || '').trim() || 'amadeus-primary'
  const now = options.now ?? (() => Date.now())
  const maxThreads = Math.max(16, Math.min(2048, Math.floor(options.maxThreads ?? 512)))
  const maxSubscriptions = Math.max(16, Math.min(4096, Math.floor(options.maxSubscriptions ?? 1024)))
  const maxDedupKeys = Math.max(64, Math.min(16_384, Math.floor(options.maxDedupKeys ?? 4096)))
  const maxPolicies = Math.max(16, Math.min(512, Math.floor(options.maxPolicies ?? 128)))
  const onHandback = typeof options.onHandback === 'function' ? options.onHandback : null

  const threads = new Map<Id, ThreadRecord>()
  const subscriptions = new Map<Id, ThreadSubscription>()
  const seenCursors = new Set<string>()
  const seenSideEffects = new Set<string>()
  const seenContentDigests = new Set<string>()
  const policies = new Map<Id, SemanticWatchPolicy>()
  const handbacks: HandbackRecord[] = []
  let subSeq = 0

  const pruneSubscriptions = (): void => {
    if (subscriptions.size <= maxSubscriptions) return
    for (const [k, v] of [...subscriptions.entries()]) {
      if (subscriptions.size <= maxSubscriptions) break
      if (!v.active) subscriptions.delete(k)
    }
    while (subscriptions.size > maxSubscriptions) {
      const oldest = subscriptions.keys().next().value
      if (oldest === undefined) break
      subscriptions.delete(oldest)
    }
  }

  const pruneSet = (s: Set<string>, limit: number): void => {
    while (s.size > limit) {
      const oldest = s.values().next().value
      if (oldest === undefined) break
      s.delete(oldest)
    }
  }

  return {
    ensureThread(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const src = String(input.sourceId || '').trim()
      const extKey = String(input.externalThreadKey || '').trim()
      const threadId = buildCompositeThreadId(src, extKey)
      const existing = threads.get(threadId)
      if (existing) {
        const updated: ThreadRecord = Object.freeze({
          ...existing,
          title: input.title ? String(input.title).trim().slice(0, 120) : existing.title,
          updatedAt: ts,
        })
        threads.set(threadId, updated)
        return updated
      }
      const rec: ThreadRecord = Object.freeze({
        threadId,
        sourceId: src,
        externalThreadKey: extKey,
        principalId,
        title: String(input.title || extKey || src).trim().slice(0, 120),
        createdAt: ts,
        updatedAt: ts,
        closedAt: null,
      })
      threads.set(threadId, rec)
      while (threads.size > maxThreads) {
        const oldest = threads.keys().next().value
        if (oldest === undefined) break
        threads.delete(oldest)
      }
      return rec
    },

    getThread(threadId) {
      return threads.get(threadId) ?? null
    },

    listThreads() {
      return Object.freeze([...threads.values()])
    },

    listAllSubscriptions() {
      return Object.freeze([...subscriptions.values()])
    },

    subscribe(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const thread = threads.get(input.threadId)
      if (!thread) {
        return { ok: false, code: 'thread-not-found', message: `unknown threadId "${input.threadId}"` }
      }
      const workerId = String(input.workerId || '').trim()
      const commitmentId = String(input.commitmentId || '').trim()
      if (!workerId || !commitmentId) {
        return { ok: false, code: 'invalid-input', message: 'workerId and commitmentId are required' }
      }
      const subId = (input.subscriptionId && String(input.subscriptionId).trim()) || `sub-${++subSeq}-${ts}`
      const rec: ThreadSubscription = Object.freeze({
        subscriptionId: subId,
        threadId: thread.threadId,
        workerId,
        commitmentId,
        mode: input.mode === 'action' ? 'action' : 'context-only',
        allowedScope: Object.freeze({
          actions: Object.freeze([...(input.allowedScope?.actions ?? [])].map((a) => String(a).trim()).filter(Boolean)),
          sourceIds: Object.freeze(
            [...(input.allowedScope?.sourceIds ?? [thread.sourceId])].map((s) => String(s).trim()).filter(Boolean),
          ),
          ...(Array.isArray(input.allowedScope?.eventTypes)
            ? { eventTypes: Object.freeze(input.allowedScope.eventTypes.map((e) => String(e).trim()).filter(Boolean)) }
            : {}),
        }),
        grantRevision: Math.max(1, Math.floor(input.grantRevision || 1)),
        active: true,
        createdAt: ts,
        revokedAt: null,
      })
      subscriptions.set(subId, rec)
      pruneSubscriptions()
      return { ok: true, value: rec }
    },

    unsubscribe(subscriptionId, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const existing = subscriptions.get(subscriptionId)
      if (!existing || !existing.active) return false
      subscriptions.set(
        subscriptionId,
        Object.freeze({
          ...existing,
          active: false,
          revokedAt: ts,
        }),
      )
      return true
    },

    unsubscribeByCommitment(commitmentId, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      let count = 0
      for (const [subId, sub] of subscriptions.entries()) {
        if (sub.commitmentId === commitmentId && sub.active) {
          subscriptions.set(subId, Object.freeze({ ...sub, active: false, revokedAt: ts }))
          count += 1
        }
      }
      return count
    },

    handbackToGw(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const sub = subscriptions.get(input.subscriptionId)
      if (!sub) {
        return Object.freeze({ ok: false, queuedForGw: false, reason: 'subscription-not-found' })
      }
      const rec: HandbackRecord = Object.freeze({
        subscriptionId: input.subscriptionId,
        eventId: input.eventId,
        reason: String(input.reason || 'out-of-scope').slice(0, 160),
        at: ts,
      })
      handbacks.push(rec)
      while (handbacks.length > 256) handbacks.shift()
      if (onHandback) {
        try {
          onHandback(rec)
        } catch {
          /* isolate callback */
        }
      }
      return Object.freeze({ ok: true, queuedForGw: true, reason: rec.reason })
    },

    listHandbacks() {
      return Object.freeze([...handbacks])
    },

    listWorkerSubscriptions(workerId) {
      return Object.freeze([...subscriptions.values()].filter((s) => s.workerId === workerId && s.active))
    },

    listThreadSubscriptions(threadId) {
      return Object.freeze([...subscriptions.values()].filter((s) => s.threadId === threadId && s.active))
    },

    ingestEvent(input) {
      const ts = typeof input.observedAt === 'number' && Number.isFinite(input.observedAt) ? input.observedAt : now()
      const thread = this.ensureThread({
        sourceId: input.sourceId,
        externalThreadKey: input.externalThreadKey,
        nowMs: ts,
      })
      const cleanCur = typeof input.cursorId === 'string' && input.cursorId.trim() ? input.cursorId.trim() : null
      const cleanFx = typeof input.sideEffectId === 'string' && input.sideEffectId.trim() ? input.sideEffectId.trim() : null
      const exactCurKey = cleanCur ? buildCursorKey(input.sourceId, input.externalThreadKey, cleanCur) : null
      const wildCurKey = cleanCur ? buildCursorKey(input.sourceId, '*', cleanCur) : null
      const fxKey = cleanFx ? buildSideEffectKey(input.sourceId, cleanFx) : null
      const digKey = buildContentDigestKey(input)
      const stableDedupKey = fxKey ?? exactCurKey ?? digKey

      const isDupCursor = Boolean(exactCurKey && (seenCursors.has(exactCurKey) || (wildCurKey && seenCursors.has(wildCurKey))))
      const isDupSideEffect = Boolean(fxKey && seenSideEffects.has(fxKey))
      const isDupDigest = !cleanCur && !cleanFx && seenContentDigests.has(digKey)
      if (isDupCursor || isDupSideEffect || isDupDigest) {
        return Object.freeze({
          ok: true,
          threadId: thread.threadId,
          stableDedupKey,
          eventId: input.eventId,
          cursorId: cleanCur,
          sideEffectId: cleanFx,
          duplicate: true,
          shouldCreateNewTask: false,
          needsGwReevaluation: false,
          routedToWorkers: Object.freeze([]),
          reason: isDupSideEffect
            ? 'duplicate-side-effect-identity'
            : isDupCursor
              ? 'duplicate-cursor-identity'
              : 'duplicate-content-digest',
        })
      }
      /* Record ALL present orthogonal identities (cursor, sideEffect, digest) independently! */
      if (exactCurKey) {
        seenCursors.add(exactCurKey)
        pruneSet(seenCursors, maxDedupKeys)
      }
      if (fxKey) {
        seenSideEffects.add(fxKey)
        pruneSet(seenSideEffects, maxDedupKeys)
      }
      seenContentDigests.add(digKey)
      pruneSet(seenContentDigests, maxDedupKeys)

      const activeSubs = [...subscriptions.values()].filter((s) => s.threadId === thread.threadId && s.active)
      if (activeSubs.length === 0) {
        return Object.freeze({
          ok: true,
          threadId: thread.threadId,
          stableDedupKey,
          eventId: input.eventId,
          cursorId: cleanCur,
          sideEffectId: cleanFx,
          duplicate: false,
          shouldCreateNewTask: true,
          needsGwReevaluation: true,
          routedToWorkers: Object.freeze([]),
          reason: 'no-active-thread-subscriptions',
        })
      }

      const reqAction = typeof input.requestedAction === 'string' && input.requestedAction.trim() ? input.requestedAction.trim() : null
      const routed: RoutedWorkerDelivery[] = []
      let anyAuthorizedForRequestedAction = reqAction === null

      for (const sub of activeSubs) {
        const sourceAllowed = sub.allowedScope.sourceIds.length === 0 || sub.allowedScope.sourceIds.includes(input.sourceId)
        const eventTypeAllowed =
          !sub.allowedScope.eventTypes || sub.allowedScope.eventTypes.length === 0 || sub.allowedScope.eventTypes.includes(input.eventType)
        if (!sourceAllowed || !eventTypeAllowed) continue

        if (sub.mode === 'context-only') {
          routed.push(
            Object.freeze({
              subscriptionId: sub.subscriptionId,
              workerId: sub.workerId,
              commitmentId: sub.commitmentId,
              mode: 'context-only',
              actionAuthorized: false,
              grantsNewAction: false as const,
              grantRevision: sub.grantRevision,
              reason: 'context-only-subscription-never-grants-action',
            }),
          )
          continue
        }

        const actionAuthorized = reqAction === null || sub.allowedScope.actions.includes(reqAction)
        if (actionAuthorized) anyAuthorizedForRequestedAction = true
        routed.push(
          Object.freeze({
            subscriptionId: sub.subscriptionId,
            workerId: sub.workerId,
            commitmentId: sub.commitmentId,
            mode: 'action',
            actionAuthorized,
            grantsNewAction: false as const,
            grantRevision: sub.grantRevision,
            reason: actionAuthorized ? 'authorized-within-existing-grant' : `requested-action-out-of-scope:${reqAction}`,
          }),
        )
      }

      const noScopeMatch = routed.length === 0
      const needsGwReevaluation = noScopeMatch || (reqAction !== null && !anyAuthorizedForRequestedAction)
      return Object.freeze({
        ok: true,
        threadId: thread.threadId,
        stableDedupKey,
        eventId: input.eventId,
        cursorId: cleanCur,
        sideEffectId: cleanFx,
        duplicate: false,
        shouldCreateNewTask: noScopeMatch,
        needsGwReevaluation,
        routedToWorkers: Object.freeze(routed),
        reason: noScopeMatch
          ? 'no-matching-subscription-scope'
          : needsGwReevaluation
            ? 'action-exceeds-existing-subscription-scope'
            : 'direct-routed-to-subscribed-workers',
      })
    },

    reconcileProcessedIdentity(input) {
      const cleanFx = typeof input.sideEffectId === 'string' && input.sideEffectId.trim() ? input.sideEffectId.trim() : null
      if (cleanFx) {
        seenSideEffects.add(buildSideEffectKey(input.sourceId, cleanFx))
        pruneSet(seenSideEffects, maxDedupKeys)
      }
      const cleanCur = typeof input.cursorId === 'string' && input.cursorId.trim() ? input.cursorId.trim() : null
      if (cleanCur) {
        seenCursors.add(buildCursorKey(input.sourceId, input.externalThreadKey, cleanCur))
        pruneSet(seenCursors, maxDedupKeys)
      }
    },

    addSemanticWatchPolicy(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const policyId = String(input.policyId || '').trim()
      const naturalDirective = String(input.naturalDirective || '').trim().slice(0, 1000)
      if (!policyId || !naturalDirective) {
        return { ok: false, code: 'invalid-input', message: 'policyId and naturalDirective are required' }
      }
      const sc = input.scope
      if (!sc || typeof sc !== 'object' || !sc.kind) {
        return { ok: false, code: 'scope-required', message: 'Watch policy MUST declare an explicit scope (never silent global)' }
      }
      if (sc.kind === 'global' && sc.explicitGlobal !== true) {
        return { ok: false, code: 'scope-required', message: 'Global watch policy requires explicitGlobal: true' }
      }
      if (sc.kind === 'session' && !(typeof sc.targetSessionId === 'string' && sc.targetSessionId.trim())) {
        return { ok: false, code: 'scope-required', message: 'Session-scoped watch policy requires targetSessionId' }
      }
      if (sc.kind === 'thread' && !(typeof sc.threadId === 'string' && sc.threadId.trim())) {
        return { ok: false, code: 'scope-required', message: 'Thread-scoped watch policy requires threadId' }
      }
      if (sc.kind === 'activity' && !(typeof sc.activityId === 'string' && sc.activityId.trim())) {
        return { ok: false, code: 'scope-required', message: 'Activity-scoped watch policy requires activityId' }
      }
      if (sc.kind === 'source' && !(typeof sc.sourceInstanceId === 'string' && sc.sourceInstanceId.trim())) {
        return { ok: false, code: 'scope-required', message: 'Source-scoped watch policy requires sourceInstanceId' }
      }
      if (typeof sc.expiresAt !== 'number' || !Number.isFinite(sc.expiresAt)) {
        return { ok: false, code: 'scope-required', message: 'Watch policy requires finite expiresAt timestamp' }
      }
      if (sc.expiresAt <= ts) {
        return { ok: false, code: 'expired', message: 'Watch policy expiresAt is already in the past' }
      }

      const prev = policies.get(policyId)
      const normalized: SemanticWatchPolicy = Object.freeze({
        policyId,
        naturalDirective,
        scope: Object.freeze({
          kind: sc.kind,
          principalId: String(sc.principalId || principalId).trim() || principalId,
          targetSessionId: sc.targetSessionId ?? null,
          threadId: sc.threadId ?? null,
          commitmentId: sc.commitmentId ?? null,
          activityId: sc.activityId ?? null,
          sourceInstanceId: sc.sourceInstanceId ?? null,
          eventTypes: Array.isArray(sc.eventTypes) ? Object.freeze(sc.eventTypes.map((e) => String(e).trim()).filter(Boolean)) : Object.freeze([]),
          audience: sc.audience ? String(sc.audience).trim() : 'local-foreground',
          expiresAt: sc.expiresAt,
          ...(sc.explicitGlobal === true ? { explicitGlobal: true } : {}),
        }),
        revision: (prev?.revision ?? 0) + 1,
        status: 'active',
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      })
      policies.set(policyId, normalized)
      while (policies.size > maxPolicies) {
        const oldest = policies.keys().next().value
        if (oldest === undefined) break
        policies.delete(oldest)
      }
      return { ok: true, value: normalized }
    },

    removeSemanticWatchPolicy(policyId, nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const prev = policies.get(policyId)
      if (!prev || prev.status !== 'active') return false
      policies.set(policyId, Object.freeze({ ...prev, status: 'revoked', updatedAt: ts }))
      return true
    },

    listSemanticWatchPolicies(nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const out: SemanticWatchPolicy[] = []
      for (const [id, p] of policies.entries()) {
        if (p.status === 'active' && p.scope.expiresAt <= ts) {
          const expired = Object.freeze({ ...p, status: 'expired' as const, updatedAt: ts })
          policies.set(id, expired)
          out.push(expired)
        } else {
          out.push(p)
        }
      }
      return Object.freeze(out)
    },

    async evaluateTwoLevelFilter(event, slowPathEvaluator) {
      const ts = typeof event.observedAt === 'number' && Number.isFinite(event.observedAt) ? event.observedAt : now()
      const candidates: SemanticWatchPolicy[] = []
      /* Level 1: Deterministic Fast Path — strict scope, expiry, and eventType filtering BEFORE any model call! */
      for (const p of this.listSemanticWatchPolicies(ts)) {
        if (p.status !== 'active' || p.scope.expiresAt <= ts) continue
        if (p.scope.eventTypes && p.scope.eventTypes.length > 0 && !p.scope.eventTypes.includes(event.eventType)) {
          continue
        }
        let scopeMatched = false
        switch (p.scope.kind) {
          case 'session':
            scopeMatched = Boolean(event.targetSessionId && p.scope.targetSessionId === event.targetSessionId)
            break
          case 'thread':
            scopeMatched = Boolean(event.threadId && p.scope.threadId === event.threadId)
            break
          case 'activity':
            scopeMatched = Boolean(event.activityId && p.scope.activityId === event.activityId)
            break
          case 'source':
            scopeMatched = Boolean(event.sourceId && p.scope.sourceInstanceId === event.sourceId)
            break
          case 'global':
            scopeMatched = p.scope.explicitGlobal === true
            break
        }
        if (scopeMatched) candidates.push(p)
      }

      if (candidates.length === 0) {
        return Object.freeze({
          fastPathPassed: false,
          candidatePolicyIds: Object.freeze([]),
          matchedPolicyIds: Object.freeze([]),
          slowPathInvocations: 0,
          reasons: Object.freeze(['fast-path-no-scoped-policy-match']),
        })
      }

      /* Level 2: Semantic Slow Path — invoked ONLY for Fast Path survivors */
      const matchedIds: Id[] = []
      const reasons: string[] = []
      let slowInvocations = 0
      for (const policy of candidates) {
        slowInvocations += 1
        const res = await slowPathEvaluator(policy, event)
        if (res && res.matched) {
          matchedIds.push(policy.policyId)
          if (res.reason) reasons.push(res.reason)
        }
      }
      return Object.freeze({
        fastPathPassed: true,
        candidatePolicyIds: Object.freeze(candidates.map((c) => c.policyId)),
        matchedPolicyIds: Object.freeze(matchedIds),
        slowPathInvocations: slowInvocations,
        reasons: Object.freeze(reasons),
      })
    },
  }
}
