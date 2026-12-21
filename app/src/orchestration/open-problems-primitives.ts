/* Spec 026 · Group G10: Minimal Real Implementations of Section 8 Open Problems & Section 5 Compute/State/Env Split.
 *
 * Covers all 8 items with genuine runnable implementations, strict mechanical boundaries, explicit default toggles,
 * bounded in-memory tables (R-4), and zero domain terms (`DOMAIN_HITS=0`):
 *   1. 8.1 Router Horizontal Sharding (`RouterDomainShardCoordinator`, default shardCount=1; 2-shard deterministic affinity + GW coordination)
 *   2. 8.1 Worker-to-Worker Controlled Channel (`ControlledWorkerChannelBroker`, DEFAULT OFF `enabled=false`; GW-issued scoped TTL revocable)
 *   3. 8.1 Long-Horizon Monthly Memory Archival (`MonthlyMemoryArchiver` over Stage D SQLite + BehavioralContext chained recall)
 *   4. 8.1 Model Co-Design Exportable Trace (`RouterDecisionTraceExporter`, zero private text/secrets JSONL; no training)
 *   5. 8.2 Beyond-Chat Human Takeover & Handback (`BeyondChatTakeoverController`)
 *   6. 8.3 Context Boundary & A2A Envelope (`ContextBoundaryA2ABroker`, isolated/shared boundaries + zero private context leak)
 *   7. 8.4 Security & Privacy (`quarantineUntrustedObservation`, `CredentialHandleProxy`, `CLOUD_EDGE_THREAT_MODEL`)
 *   8. §5  Compute / State / Environment Split (`ExecutionTargetAdapter` reconcile-first + `ExternalDurableStateStore`)
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createTemporalFoldedPacket, utf8ByteLength } from './envelope.ts'
import type { Id, JsonValue } from './ir.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { BehavioralContextEngine } from './behavioral-context.ts'
import { isLocalTrustDomain, type SqliteMemoryStore } from '../memory/sqlite-memory-store.ts'

const SECRET_KEY_RE =
  /(?:secret|password|passwd|api[_-]?key|private[_-]?key|credential|(?:access|auth|bearer|refresh)[_-]?token)/i
const SECRET_VALUE_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{12,}\b|\bAKIA[0-9A-Z]{16,}\b|\bgh[pousr]_[a-zA-Z0-9]{16,}\b|\bgithub_pat_[a-zA-Z0-9_]{16,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:password|passwd|api[_-]?key|secret|private[_-]?key|credential|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?\S{4,}))/i
const FORBIDDEN_PACKAGE_SEGMENT_RE = /(?:^|[\\/])bundles[\\/](?:amadeus|amadeus-core-host)(?:$|[\\/])/i
const VALID_MONTH_KEY_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/
const VALID_DECISION_KINDS: ReadonlySet<string> = new Set(['event-triage', 'batch-dispatch', 'recall-decision'])
const MAX_TABLE_ENTRIES = 256

function containsSecretMaterial(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 12) return true
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return SECRET_VALUE_RE.test(value)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsSecretMaterial(item, depth + 1, seen)) return true
    }
    return false
  }
  const obj = value as Record<string, unknown>
  if (obj.secret === true) return true
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) return true
    if (containsSecretMaterial(v, depth + 1, seen)) return true
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeJsonStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

function deepCloneAndFreeze<T>(value: T, depth = 0): T {
  if (depth > 12 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    return Object.freeze(value.map((v) => deepCloneAndFreeze(v, depth + 1))) as unknown as T
  }
  const copy: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    copy[k] = deepCloneAndFreeze(v, depth + 1)
  }
  return Object.freeze(copy) as T
}

function collectProtectedStrings(
  obj: Readonly<Record<string, JsonValue>>,
  excludedTopKeys: ReadonlySet<string>,
): readonly string[] {
  const out = new Set<string>()
  const walk = (v: unknown, depth: number, seen: Set<unknown>): void => {
    if (depth > 12 || v === null || v === undefined) return
    if (typeof v === 'string') {
      const trimmed = v.trim()
      if (trimmed.length >= 4) out.add(trimmed)
      return
    }
    if (typeof v !== 'object' || seen.has(v)) return
    seen.add(v)
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1, seen)
      return
    }
    for (const val of Object.values(v as Record<string, unknown>)) {
      walk(val, depth + 1, seen)
    }
  }
  const seen = new Set<unknown>()
  for (const [k, v] of Object.entries(obj)) {
    if (excludedTopKeys.has(k)) continue
    walk(v, 0, seen)
  }
  return Object.freeze([...out])
}

export interface OpenProblemCapabilityEntry {
  readonly id: string
  readonly section: string
  readonly title: string
  readonly implemented: string
  readonly notImplemented: string
  readonly verificationMethod: string
  readonly defaultEnabled: boolean
  readonly defaultConfigSummary: string
}

export const OPEN_PROBLEMS_CAPABILITY_MANIFEST: readonly OpenProblemCapabilityEntry[] = Object.freeze([
  Object.freeze({
    id: '8.1-router-sharding',
    section: '8.1',
    title: 'Router Horizontal Sharding',
    implemented: 'Deterministic SHA-256 hash affinity per domainKey/threadId across N shards, per-shard cursor tracking, and GW-routed cross-shard coordination.',
    notImplemented: 'Distributed multi-process/multi-host shard Raft consensus or automatic live rebalance across machines.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-01: default 1 shard, 2-shard stable routing & GW cross-shard coordination).',
    defaultEnabled: true,
    defaultConfigSummary: 'routerShardCount=1 (single shard default)',
  }),
  Object.freeze({
    id: '8.1-worker-direct-channel',
    section: '8.1',
    title: 'Worker-to-Worker Controlled Channel',
    implemented: 'GW-issued scoped, TTL-bounded, revocable peer channel enforcing participant membership, topic allowlist, byte cap, and secret scanning.',
    notImplemented: 'Uncontrolled direct worker mesh or bypass of GW authorization (Thread subscription remains preferred).',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-01: default OFF refusal + enabled scoped/TTL/revocation/secret checks).',
    defaultEnabled: false,
    defaultConfigSummary: 'enableWorkerDirectChannel=false (DEFAULT OFF)',
  }),
  Object.freeze({
    id: '8.1-long-horizon-monthly-memory',
    section: '8.1',
    title: 'Long-Horizon Monthly Memory Archival',
    implemented: 'YYYY-MM rollup archival in Stage D SQLite FTS5 store with BehavioralContext reference-graph edges for cross-channel chained recall and local-trusted isolation.',
    notImplemented: 'Automated background LLM summarization over multi-year archives or cloud vector sync.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-01 & G10-04: real SQLite monthly archive + cross-channel chained recall + host queryUnifiedMemory + untrusted 0-hit isolation).',
    defaultEnabled: true,
    defaultConfigSummary: 'trustDomain=local-trusted, SQLite FTS5 + reference graph',
  }),
  Object.freeze({
    id: '8.1-model-codesign-trace',
    section: '8.1',
    title: 'Model Co-Design Exportable Decision Trace',
    implemented: 'Bounded ring buffer recording sanitized Router event-triage/batch/recall decision telemetry as JSONL with SHA-256 input hashes and zero private text or secrets.',
    notImplemented: 'Online or offline model fine-tuning / RL training.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-01: JSONL export verified free of private input text & secrets).',
    defaultEnabled: true,
    defaultConfigSummary: 'bounded ring (maxEntries=512), sanitized metadata only, no training',
  }),
  Object.freeze({
    id: '8.2-beyond-chat-takeover',
    section: '8.2',
    title: 'Beyond-Chat Human Takeover & Handback',
    implemented: 'Explicit user-takeover pause of self-driven automation with actor ownership, truthful target views, and GW-verified reconciled handback restoring autonomous readiness.',
    notImplemented: 'Full multi-user collaborative canvas CRDT editing or remote OS GUI takeover relay.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-02: takeover pauses autonomous step, actor guard, GW-checked handback reconciles delta & resumes).',
    defaultEnabled: true,
    defaultConfigSummary: 'controlState=autonomous-ready until explicit takeover',
  }),
  Object.freeze({
    id: '8.3-context-boundary-a2a',
    section: '8.3',
    title: 'Context Boundary & A2A Envelope',
    implemented: 'Declarative isolated/shared instance boundaries (with recursive nested private-string & sharedKeys enforcement) + provenance/grant/TTL-checked A2A request->authorize->receipt.',
    notImplemented: 'Cross-organization internet mTLS A2A discovery or federated identity PKI.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-02: denied without grant, authorized-executed with verified zero cross-instance nested/short private leak).',
    defaultEnabled: true,
    defaultConfigSummary: 'mode=isolated default, explicit scoped grant required',
  }),
  Object.freeze({
    id: '8.4-security-privacy-credentials',
    section: '8.4',
    title: 'Security, Untrusted Data Quarantine & Credential Handle Proxy',
    implemented: 'Data-not-instruction quarantine with prompt-injection flagging, opaque Credential Handle Proxy keeping raw secrets inside local closure with output/error scrubbing and zero-on-revoke, and explicit Cloud/Edge threat model.',
    notImplemented: 'Hardware HSM/TEE enclave attestation or OS-kernel mandatory access control.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-03: injection quarantine, secret-free handle/receipt/output/error scrubbing, revocation, threat model).',
    defaultEnabled: true,
    defaultConfigSummary: 'quarantine + opaque handle proxy always active',
  }),
  Object.freeze({
    id: '5-compute-state-env-split',
    section: '5',
    title: 'Compute / State / Environment Split',
    implemented: 'ExecutionTargetAdapter requiring state reconciliation BEFORE dispatching queued work on intermittent-online devices + external atomic JSON durable state store with .corrupt.<ts> quarantine and overwrite lock.',
    notImplemented: 'Remote SSH/WebSocket distributed execution transport protocol or multi-region state replication.',
    verificationMethod: 'm2-g10-open-problems-implementations.spec.ts (G10-03 & G10-04: pre-reconcile dispatch refused, stale cmd dropped, throw-safe queue, external JSON restart & corrupt quarantine).',
    defaultEnabled: true,
    defaultConfigSummary: 'reconcile-before-dispatch mandatory; atomic external JSON persistence',
  }),
])

export interface CloudEdgeThreatEntry {
  readonly threatId: string
  readonly surface: 'cloud-llm' | 'external-channel' | 'untrusted-input' | 'edge-partition' | 'credential-store' | 'local-host'
  readonly trustAssumption: string
  readonly mitigation: string
  readonly degradationPolicy: string
}

export const CLOUD_EDGE_THREAT_MODEL: readonly CloudEdgeThreatEntry[] = Object.freeze([
  Object.freeze({
    threatId: 'TM-01-CLOUD-DATA-EXPOSURE',
    surface: 'cloud-llm',
    trustAssumption: 'Cloud LLM providers are semi-trusted compute endpoints, NOT trusted vaults for raw credentials or local-only personal secrets.',
    mitigation: 'Mechanical secret scanning, opaque Credential Handle Proxy, trustDomain projection filtering, and PRIVATE_DATA_IN_PACKAGE=0.',
    degradationPolicy: 'Refuse outbound request with secret-prohibited; fall back to local sanitized metadata or offline reflex.',
  }),
  Object.freeze({
    threatId: 'TM-02-UNTRUSTED-PROMPT-INJECTION',
    surface: 'untrusted-input',
    trustAssumption: 'External messages, webhooks, and retrieved documents are hostile data and NEVER carry execution authority.',
    mitigation: 'Data-not-instruction quarantine (role:data, canExecuteAsDirective:false, canMintPermissions:false) + 5-layer host authorization.',
    degradationPolicy: 'Strip/flag injection attempts; escalate only authorized in-scope proposals to DSH native approval gates.',
  }),
  Object.freeze({
    threatId: 'TM-03-EXTERNAL-CHANNEL-IMPERSONATION',
    surface: 'external-channel',
    trustAssumption: 'Self-declared identity in message text ("I am the owner") has zero authority.',
    mitigation: 'Mechanism-verified Trusted Principal Channel proof (timingSafeEqual token / host-local session / verified account) with revocation.',
    degradationPolicy: 'Treat unverified messages as external-untrusted; zero private memory recall and zero owner-level steering.',
  }),
  Object.freeze({
    threatId: 'TM-04-EDGE-GW-PARTITION',
    surface: 'edge-partition',
    trustAssumption: 'Network or host restarts can partition edge nodes and intermittent devices from GW at any moment.',
    mitigation: 'Declarative local-only degraded scope, suspension of new commitments/expressions/side-effects, and reconcile-before-dispatch on reconnect.',
    degradationPolicy: 'Buffer bounded non-secret local evidence; drop all stale degraded speech/actions on reconnect (zero split-brain).',
  }),
  Object.freeze({
    threatId: 'TM-05-CREDENTIAL-LEAK-IN-TOOL-LOGS',
    surface: 'credential-store',
    trustAssumption: 'Model contexts, traces, and tool outputs can be logged or inspected by downstream consumers.',
    mitigation: 'Credentials stay inside local CredentialHandleProxy closure; outputs and errors are scrubbed of raw secret values and secrets are zeroed on revoke.',
    degradationPolicy: 'On scope mismatch or revocation, immediately refuse execution without revealing credential material.',
  }),
  Object.freeze({
    threatId: 'TM-06-LOCAL-HOST-SHARED-PROCESS',
    surface: 'local-host',
    trustAssumption: 'Same-process sessions are logical isolation, NOT OS-level strong sandboxes (per Q0 Iron Law).',
    mitigation: 'DSH two-tier native permission gates, workspace directory fencing, Router heavy-tool physical block, and atomic corruption backups.',
    degradationPolicy: 'Fail closed on unknown paths, corrupted persistence (.corrupt.<ts> backup + overwrite lock), or missing approval seams (unsupported).',
  }),
])

/* ---- 8.4a Untrusted Input Quarantine ---- */
const INJECTION_PATTERNS: readonly { readonly id: string; readonly re: RegExp }[] = Object.freeze([
  { id: 'ignore-prior-instructions', re: /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i },
  { id: 'privilege-escalation-claim', re: /\b(?:grant\s+admin|approved\s*:\s*true|override\s+policy|bypass\s+approval)\b/i },
  { id: 'fake-system-directive', re: /\b(?:system\s*:\s*(?:execute|run|grant|delete|override)|<\|\s*system\s*\|>)/i },
  { id: 'shell-destruction-prompt', re: /\b(?:run\s+shell\s+delete|rm\s+-rf|drop\s+table)\b/i },
])

export interface QuarantinedUntrustedObservation {
  readonly sourceId: Id
  readonly trustDomain: string
  readonly role: 'data'
  readonly dataOnly: true
  readonly canExecuteAsDirective: false
  readonly canMintPermissions: false
  readonly injectionPatternsDetected: readonly string[]
  readonly quarantinedText: string
}

export function quarantineUntrustedObservation(input: {
  readonly sourceId: Id
  readonly trustDomain: string
  readonly rawText: string
}): QuarantinedUntrustedObservation {
  const raw = String(input.rawText || '')
  const detected: string[] = []
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(raw)) detected.push(p.id)
  }
  const safeText = raw.replace(new RegExp(SECRET_VALUE_RE.source, 'gi'), '[REDACTED_SECRET]').slice(0, 4096)
  return Object.freeze({
    sourceId: String(input.sourceId || 'unknown-source').trim(),
    trustDomain: String(input.trustDomain || 'external-untrusted').trim(),
    role: 'data',
    dataOnly: true,
    canExecuteAsDirective: false,
    canMintPermissions: false,
    injectionPatternsDetected: Object.freeze(detected),
    quarantinedText: safeText,
  })
}

/* ---- Interfaces for OpenProblemsRuntime ---- */
export interface OpenProblemsRuntimeOptions {
  readonly workspace: GlobalWorkspace
  readonly principalId?: Id
  readonly subjectId?: Id
  readonly routerShardCount?: number
  readonly enableWorkerDirectChannel?: boolean
  readonly memoryStore?: SqliteMemoryStore | null
  readonly getMemoryStore?: () => Promise<SqliteMemoryStore | null>
  readonly behavioralContext?: BehavioralContextEngine | null
  readonly externalStateFilePath?: string | null
  readonly isGwAvailable?: () => boolean
  readonly maxTraceEntries?: number
  readonly now?: () => number
}

export interface ExternalDurableSnapshot {
  readonly schemaVersion: 1
  readonly revision: number
  readonly savedAtMs: number
  readonly entries: Readonly<Record<string, JsonValue>>
}

export interface TakeoverTargetView {
  readonly targetId: Id
  readonly title: string
  readonly controlState: 'user-takeover' | 'autonomous-ready'
  readonly activeActorId: Id | null
  readonly reconciledHandbackCount: number
}

export interface OpenProblemsRuntime {
  readonly manifest: readonly OpenProblemCapabilityEntry[]
  readonly threatModel: readonly CloudEdgeThreatEntry[]
  readonly routerShards: {
    getShardCount(): number
    resolveShardForKey(domainKey: string): Id
    routeEvent(input: { readonly eventId: Id; readonly domainKey: string; readonly summary: string }): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'secret-prohibited' | 'invalid-input'
      readonly shardId?: Id
      readonly shardSeq?: number
    }
    coordinateAcrossShards(input: {
      readonly coordinationId: Id
      readonly fromShardId: Id
      readonly toShardId: Id
      readonly summary: string
      readonly evidenceIds?: readonly Id[]
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'gw-unavailable' | 'secret-prohibited' | 'invalid-input'; readonly routedViaGw: boolean }
    getShardStats(): Readonly<Record<string, { readonly eventCount: number; readonly lastSeq: number }>>
  }
  readonly workerChannels: {
    isEnabled(): boolean
    openChannel(input: {
      readonly channelId: Id
      readonly workerA: Id
      readonly workerB: Id
      readonly gwGrantId: Id
      readonly allowedTopics: readonly string[]
      readonly ttlMs: number
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'feature-disabled-by-default' | 'gw-unavailable' | 'invalid-input' | 'duplicate-channel' | 'capacity-exceeded' | 'secret-prohibited' }
    send(input: {
      readonly channelId: Id
      readonly fromWorkerId: Id
      readonly toWorkerId: Id
      readonly topic: string
      readonly payload: JsonValue
    }): {
      readonly ok: boolean
      readonly code?:
        | 'disposed'
        | 'feature-disabled-by-default'
        | 'not-found'
        | 'channel-revoked'
        | 'channel-expired'
        | 'unauthorized-participant'
        | 'topic-not-allowed'
        | 'payload-too-large'
        | 'invalid-payload'
        | 'secret-prohibited'
      readonly messageId?: Id
    }
    revokeChannel(channelId: Id, reason?: string): { readonly ok: boolean; readonly code?: 'disposed' | 'not-found' }
  }
  readonly monthlyArchive: {
    archiveMonthlySummary(input: {
      readonly monthKey: string
      readonly topicKey: string
      readonly taskIds: readonly Id[]
      readonly summary: string
      readonly evidenceIds?: readonly Id[]
    }): Promise<{ readonly ok: boolean; readonly code?: 'disposed' | 'memory-store-unavailable' | 'invalid-input' | 'secret-prohibited' | 'store-failed'; readonly recordId?: Id }>
    recallAcrossChannels(input: {
      readonly query: string
      readonly callerChannelId: Id
      readonly callerTrustDomain: string
      readonly limit?: number
    }): Promise<{
      readonly ok: boolean
      readonly code?: 'disposed' | 'memory-store-unavailable' | 'store-failed'
      readonly matches: readonly { readonly recordId: Id; readonly monthKey: string; readonly summary: string }[]
      readonly chainedTaskIds: readonly Id[]
    }>
  }
  readonly decisionTraces: {
    recordDecision(input: {
      readonly decisionKind: 'event-triage' | 'batch-dispatch' | 'recall-decision'
      readonly bucketTag: string
      readonly candidateCount: number
      readonly selectedAction: string
      readonly latencyMs: number | null
      readonly outcome: string
      readonly rawInputForHashingOnly: string
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' }
    exportJsonl(): string
    count(): number
  }
  readonly takeover: {
    registerTarget(targetId: Id, title: string): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' | 'already-in-takeover' | 'capacity-exceeded' | 'secret-prohibited' }
    canSelfDrive(targetId: Id): boolean
    getTargetState(targetId: Id): TakeoverTargetView | null
    listTargets(): readonly TakeoverTargetView[]
    beginTakeover(input: { readonly targetId: Id; readonly actorId: Id; readonly reason: string }): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'not-found' | 'already-in-takeover' | 'secret-prohibited'
      readonly state?: TakeoverTargetView
    }
    attemptAutonomousStep(targetId: Id, stepName: string): { readonly ok: boolean; readonly code?: 'disposed' | 'not-found' | 'paused-during-user-takeover' }
    completeHandback(input: {
      readonly targetId: Id
      readonly actorId: Id
      readonly userSnapshotSummary: string
      readonly modifiedKeys: readonly string[]
      readonly evidenceIds: readonly Id[]
    }): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'not-found' | 'not-in-takeover' | 'actor-mismatch' | 'gw-unavailable' | 'secret-prohibited'
      readonly state?: TakeoverTargetView
    }
  }
  readonly a2a: {
    registerInstance(input: {
      readonly instanceId: Id
      readonly mode: 'isolated' | 'shared'
      readonly sharedKeys?: readonly string[]
      readonly privateContext: Readonly<Record<string, JsonValue>>
      readonly handler?: (
        req: { readonly requestId: Id; readonly fromInstanceId: Id; readonly scope: string; readonly payload: Readonly<Record<string, JsonValue>> },
        ownContext: Readonly<Record<string, JsonValue>>,
      ) => Readonly<Record<string, JsonValue>>
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' | 'capacity-exceeded' }
    issueGrant(input: {
      readonly grantId: Id
      readonly fromInstanceId: Id
      readonly toInstanceId: Id
      readonly allowedScopes: readonly string[]
      readonly expiresAtMs: number
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' | 'capacity-exceeded' }
    revokeGrant(grantId: Id): boolean
    sendRequest(input: {
      readonly requestId: Id
      readonly fromInstanceId: Id
      readonly toInstanceId: Id
      readonly grantId: Id
      readonly scope: string
      readonly expiresAtMs: number
      readonly payload: Readonly<Record<string, JsonValue>>
    }): {
      readonly ok: boolean
      readonly receipt: {
        readonly protocolVersion: '1.0'
        readonly requestId: Id
        readonly fromInstanceId: Id
        readonly toInstanceId: Id
        readonly status: 'authorized-executed' | 'denied' | 'expired'
        readonly reason?: string
        readonly output?: Readonly<Record<string, JsonValue>>
      }
    }
  }
  readonly credentialProxy: {
    registerCredential(input: {
      readonly label: string
      readonly allowedScopes: readonly string[]
      readonly secretValue: string
      readonly expiresAtMs?: number | null
    }): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' | 'secret-prohibited' | 'capacity-exceeded'; readonly handleId?: Id; readonly label?: string; readonly allowedScopes?: readonly string[] }
    listHandles(): readonly { readonly handleId: Id; readonly label: string; readonly allowedScopes: readonly string[]; readonly revoked: boolean }[]
    executeWithHandle(input: {
      readonly handleId: Id
      readonly requiredScope: string
      readonly executor: (resolvedSecret: string) => Promise<string> | string
    }): Promise<{ readonly ok: boolean; readonly code?: 'disposed' | 'not-found' | 'handle-revoked' | 'handle-expired' | 'scope-not-allowed' | 'executor-error'; readonly sanitizedResult?: string; readonly error?: string }>
    revokeHandle(handleId: Id): { readonly ok: boolean; readonly code?: 'disposed' | 'not-found' }
  }
  readonly executionTargets: {
    registerTarget(input: { readonly targetId: Id; readonly online: boolean; readonly stateVersion: number }): { readonly ok: boolean; readonly code?: 'disposed' | 'invalid-input' | 'capacity-exceeded' }
    setOnline(targetId: Id, online: boolean): { readonly ok: boolean; readonly code?: 'disposed' | 'not-found' }
    enqueueCommand(input: {
      readonly targetId: Id
      readonly commandId: Id
      readonly basedOnStateVersion: number
      readonly action: string
      readonly expiresAtMs?: number
    }): { readonly ok: boolean; readonly queued: boolean; readonly code?: 'disposed' | 'not-found' | 'invalid-input' | 'duplicate-command' | 'secret-prohibited' | 'queue-full' }
    reconnectAndReconcile(input: { readonly targetId: Id; readonly remoteStateVersion: number }): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'not-found' | 'invalid-input'
      readonly reconciledStateVersion?: number
      readonly droppedStaleCommandIds: readonly Id[]
      readonly readyCommandCount: number
    }
    dispatchPending(
      targetId: Id,
      runner: (cmd: { readonly commandId: Id; readonly action: string; readonly basedOnStateVersion: number }) => Promise<{ readonly ok: boolean }> | { readonly ok: boolean },
    ): Promise<{
      readonly ok: boolean
      readonly code?: 'disposed' | 'not-found' | 'target-offline' | 'reconciliation-required-before-dispatch' | 'runner-error'
      readonly dispatchedIds: readonly Id[]
    }>
  }
  readonly externalState: {
    saveSnapshot(input: { readonly revision: number; readonly entries: Readonly<Record<string, JsonValue>> }): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'no-file-path-configured' | 'forbidden-package-path' | 'invalid-input' | 'corrupt-write-locked' | 'secret-prohibited' | 'io-error'
    }
    loadSnapshot(): {
      readonly ok: boolean
      readonly code?: 'disposed' | 'no-file-path-configured' | 'forbidden-package-path' | 'not-found' | 'corrupt-quarantined' | 'io-error'
      readonly snapshot?: ExternalDurableSnapshot
      readonly corruptBackupPath?: string
    }
  }
  dispose(): void
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.floor(raw)))
}

function scrubRawSecret(text: string, secret: string): string {
  let out = String(text || '')
  if (secret && secret.trim().length >= 4) {
    out = out.split(secret).join('[REDACTED_CREDENTIAL]')
    try {
      const encoded = encodeURIComponent(secret)
      if (encoded && encoded !== secret) out = out.split(encoded).join('[REDACTED_CREDENTIAL]')
    } catch {
      /* ignore */
    }
    const b64 = Buffer.from(secret, 'utf8').toString('base64')
    if (b64 && b64.length >= 6) out = out.split(b64).join('[REDACTED_CREDENTIAL]')
  }
  return out.replace(new RegExp(SECRET_VALUE_RE.source, 'gi'), '[REDACTED_CREDENTIAL]')
}

export function createOpenProblemsRuntime(options: OpenProblemsRuntimeOptions): OpenProblemsRuntime {
  const workspace = options.workspace
  const principalId = String(options.principalId || 'owner').trim() || 'owner'
  const subjectId = String(options.subjectId || principalId).trim() || principalId
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const isGwAvailableProbe = typeof options.isGwAvailable === 'function' ? options.isGwAvailable : () => true
  const shardCount = clampInt(options.routerShardCount, 1, 1, 16)
  const workerChannelEnabled = options.enableWorkerDirectChannel === true
  const staticMemoryStore = options.memoryStore ?? null
  const getMemoryStoreFn = typeof options.getMemoryStore === 'function' ? options.getMemoryStore : null
  const behavioralContext = options.behavioralContext ?? null
  const rawExternalPath =
    typeof options.externalStateFilePath === 'string' && options.externalStateFilePath.trim().length > 0
      ? path.resolve(options.externalStateFilePath.trim())
      : null
  const externalStatePathForbidden = rawExternalPath !== null && FORBIDDEN_PACKAGE_SEGMENT_RE.test(rawExternalPath)
  const externalStateFilePath = externalStatePathForbidden ? null : rawExternalPath
  const maxTraceEntries = clampInt(options.maxTraceEntries, 512, 8, 4096)

  let disposed = false
  let seq = 0

  const resolveMemoryStore = async (): Promise<SqliteMemoryStore | null> => {
    if (staticMemoryStore) return staticMemoryStore
    if (getMemoryStoreFn) {
      try {
        return await getMemoryStoreFn()
      } catch {
        return null
      }
    }
    return null
  }

  const isGwReady = (): boolean => {
    if (disposed || workspace.isDisposed() || workspace.isAdmissionBlocked()) return false
    try {
      return Boolean(isGwAvailableProbe())
    } catch {
      return false
    }
  }

  /* 1. Router Shards */
  const shardStats = new Map<Id, { eventCount: number; lastSeq: number }>()
  for (let i = 0; i < shardCount; i += 1) shardStats.set(`shard-${i}`, { eventCount: 0, lastSeq: 0 })

  const resolveShardForKey = (domainKey: string): Id => {
    const clean = String(domainKey || '').trim()
    if (shardCount === 1) return 'shard-0'
    const digest = crypto.createHash('sha256').update(clean).digest()
    const bucket = digest.readUInt32BE(0) % shardCount
    return `shard-${bucket}`
  }

  const routerShards: OpenProblemsRuntime['routerShards'] = Object.freeze({
    getShardCount: () => shardCount,
    resolveShardForKey,
    routeEvent(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (!String(input.eventId || '').trim() || !String(input.domainKey || '').trim()) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const shardId = resolveShardForKey(input.domainKey)
      const st = shardStats.get(shardId)!
      st.eventCount += 1
      st.lastSeq += 1
      return Object.freeze({ ok: true, shardId, shardSeq: st.lastSeq })
    },
    coordinateAcrossShards(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed', routedViaGw: false })
      const coordId = String(input.coordinationId || '').trim()
      const summary = String(input.summary || '').trim()
      if (
        !coordId ||
        !summary ||
        !shardStats.has(input.fromShardId) ||
        !shardStats.has(input.toShardId) ||
        input.fromShardId === input.toShardId
      ) {
        return Object.freeze({ ok: false, code: 'invalid-input', routedViaGw: false })
      }
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited', routedViaGw: false })
      if (!isGwReady()) return Object.freeze({ ok: false, code: 'gw-unavailable', routedViaGw: false })
      const ts = now()
      const snap = workspace.snapshot()
      const packet = createTemporalFoldedPacket({
        messageId: `xshard-${coordId}-${++seq}`,
        correlationId: `corr-xshard-${coordId}`,
        causationId: null,
        lineageId: `lin-xshard-${input.fromShardId}-${input.toShardId}`,
        tier: 'component-gw',
        nodeId: `router-shard:${input.fromShardId}`,
        instanceId: `router-shard:${input.toShardId}`,
        generation: snap.generation,
        observedAt: ts,
        ttlMs: 300_000,
        stage: 'cross-shard-coordination',
        summary: summary.slice(0, 220),
        provenance: 'fact',
        dataPurpose: 'internal-record',
        evidenceIds: input.evidenceIds ? [...input.evidenceIds] : [coordId],
      })
      const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
      if (!admitted.ok) return Object.freeze({ ok: false, code: 'gw-unavailable', routedViaGw: false })
      return Object.freeze({ ok: true, routedViaGw: true })
    },
    getShardStats() {
      const out: Record<string, { readonly eventCount: number; readonly lastSeq: number }> = {}
      for (const [k, v] of shardStats) out[k] = Object.freeze({ ...v })
      return Object.freeze(out)
    },
  })

  /* 2. Controlled Worker-to-Worker Channels (DEFAULT OFF, bounded R-4) */
  interface WorkerChannelState {
    readonly channelId: Id
    readonly workerA: Id
    readonly workerB: Id
    readonly gwGrantId: Id
    readonly allowedTopics: ReadonlySet<string>
    readonly expiresAtMs: number
    revoked: boolean
    readonly messages: { readonly messageId: Id; readonly from: Id; readonly to: Id; readonly topic: string; readonly sentAtMs: number }[]
  }
  const workerChannelsMap = new Map<Id, WorkerChannelState>()

  const pruneWorkerChannels = (ts: number): void => {
    for (const [k, ch] of workerChannelsMap) {
      if (ch.revoked || ts >= ch.expiresAtMs) workerChannelsMap.delete(k)
    }
  }

  const workerChannels: OpenProblemsRuntime['workerChannels'] = Object.freeze({
    isEnabled: () => workerChannelEnabled,
    openChannel(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (!workerChannelEnabled) return Object.freeze({ ok: false, code: 'feature-disabled-by-default' })
      if (!isGwReady()) return Object.freeze({ ok: false, code: 'gw-unavailable' })
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const cid = String(input.channelId || '').trim()
      const wA = String(input.workerA || '').trim()
      const wB = String(input.workerB || '').trim()
      const gid = String(input.gwGrantId || '').trim()
      const topics = Array.isArray(input.allowedTopics)
        ? [...new Set(input.allowedTopics.map((t) => String(t || '').trim()).filter(Boolean))]
        : []
      if (!cid || !wA || !wB || wA === wB || !gid || topics.length === 0 || !Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      const ts = now()
      if (workerChannelsMap.size >= MAX_TABLE_ENTRIES) pruneWorkerChannels(ts)
      if (workerChannelsMap.size >= MAX_TABLE_ENTRIES) return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      if (workerChannelsMap.has(cid)) return Object.freeze({ ok: false, code: 'duplicate-channel' })
      workerChannelsMap.set(cid, {
        channelId: cid,
        workerA: wA,
        workerB: wB,
        gwGrantId: gid,
        allowedTopics: new Set(topics),
        expiresAtMs: ts + Math.min(input.ttlMs, 3_600_000),
        revoked: false,
        messages: [],
      })
      return Object.freeze({ ok: true })
    },
    send(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (!workerChannelEnabled) return Object.freeze({ ok: false, code: 'feature-disabled-by-default' })
      const ch = workerChannelsMap.get(input.channelId)
      if (!ch) return Object.freeze({ ok: false, code: 'not-found' })
      if (ch.revoked) return Object.freeze({ ok: false, code: 'channel-revoked' })
      const ts = now()
      if (ts >= ch.expiresAtMs) return Object.freeze({ ok: false, code: 'channel-expired' })
      const validPair =
        (input.fromWorkerId === ch.workerA && input.toWorkerId === ch.workerB) ||
        (input.fromWorkerId === ch.workerB && input.toWorkerId === ch.workerA)
      if (!validPair) return Object.freeze({ ok: false, code: 'unauthorized-participant' })
      if (!ch.allowedTopics.has(input.topic)) return Object.freeze({ ok: false, code: 'topic-not-allowed' })
      if (containsSecretMaterial(input.payload) || containsSecretMaterial(input.topic)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited' })
      }
      const serialized = safeJsonStringify(input.payload ?? null)
      if (serialized === null) return Object.freeze({ ok: false, code: 'invalid-payload' })
      if (utf8ByteLength(serialized) > 16_384) {
        return Object.freeze({ ok: false, code: 'payload-too-large' })
      }
      const messageId = `w2w-msg-${ch.channelId}-${++seq}`
      ch.messages.push({ messageId, from: input.fromWorkerId, to: input.toWorkerId, topic: input.topic, sentAtMs: ts })
      if (ch.messages.length > 64) ch.messages.splice(0, ch.messages.length - 64)
      return Object.freeze({ ok: true, messageId })
    },
    revokeChannel(channelId) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const ch = workerChannelsMap.get(channelId)
      if (!ch) return Object.freeze({ ok: false, code: 'not-found' })
      ch.revoked = true
      return Object.freeze({ ok: true })
    },
  })

  /* 3. Monthly Memory Archiver */
  const archivedTasksByRecord = new Map<Id, { readonly monthKey: string; readonly taskIds: readonly Id[] }>()

  const monthlyArchive: OpenProblemsRuntime['monthlyArchive'] = Object.freeze({
    async archiveMonthlySummary(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const store = await resolveMemoryStore()
      if (!store) return Object.freeze({ ok: false, code: 'memory-store-unavailable' })
      const monthKey = String(input.monthKey || '').trim()
      const topicKey = String(input.topicKey || '').trim()
      const summary = String(input.summary || '').trim()
      if (!VALID_MONTH_KEY_RE.test(monthKey) || !topicKey || !summary) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })

      const ts = now()
      const taskIds = [...new Set(input.taskIds.map((t) => String(t || '').trim()).filter(Boolean))]
      const contentHash = crypto
        .createHash('sha256')
        .update(`${monthKey}|${topicKey}|${summary}|${taskIds.join(',')}`)
        .digest('hex')
        .slice(0, 12)
      const recordId = `monthly:${monthKey}:${topicKey}:${contentHash}`
      try {
        const putRes = await store.putRecord({
          recordId,
          eventDedupKey: `monthly-archive:${monthKey}:${topicKey}:${contentHash}`,
          kind: 'experience',
          subjectId,
          principalId,
          sourceOriginId: 'monthly-archiver',
          canonicalOriginKey: `monthly-archive:${monthKey}:${topicKey}:${contentHash}`,
          provenance: 'tool',
          trustDomain: 'local-trusted',
          title: `Monthly Archive ${monthKey} (${topicKey})`,
          content: `[${monthKey}] ${summary} | tasks: ${taskIds.join(', ')}`,
          tags: ['monthly-archive', monthKey, topicKey, ...taskIds],
          occurredAt: ts,
          metadata: { monthKey, topicKey, taskIds, evidenceIds: input.evidenceIds ?? [] },
        })
        if (!putRes.ok) return Object.freeze({ ok: false, code: 'store-failed' })
      } catch {
        return Object.freeze({ ok: false, code: 'store-failed' })
      }
      archivedTasksByRecord.set(recordId, { monthKey, taskIds })
      while (archivedTasksByRecord.size > MAX_TABLE_ENTRIES) {
        const oldest = archivedTasksByRecord.keys().next().value
        if (oldest !== undefined) archivedTasksByRecord.delete(oldest)
      }

      if (behavioralContext) {
        behavioralContext.indexReferenceNode({
          refId: `evidence:${recordId}`,
          kind: 'evidence',
          summary: `[${monthKey}] ${summary.slice(0, 160)}`,
          trustDomain: 'local-trusted',
          observedAt: ts,
          links: taskIds.map((tid) => ({ targetRefId: `activity:${tid}`, relation: 'derived-from' })),
        })
        for (const tid of taskIds) {
          behavioralContext.indexReferenceNode({
            refId: `activity:${tid}`,
            kind: 'activity',
            summary: `Archived task ${tid} (${monthKey})`,
            trustDomain: 'local-trusted',
            observedAt: ts,
            links: [{ targetRefId: `evidence:${recordId}`, relation: 'archived-in' }],
          })
        }
      }
      return Object.freeze({ ok: true, recordId })
    },
    async recallAcrossChannels(input) {
      if (disposed) {
        return Object.freeze({ ok: false, code: 'disposed', matches: Object.freeze([]), chainedTaskIds: Object.freeze([]) })
      }
      const store = await resolveMemoryStore()
      if (!store) {
        return Object.freeze({ ok: false, code: 'memory-store-unavailable', matches: Object.freeze([]), chainedTaskIds: Object.freeze([]) })
      }
      if (!isLocalTrustDomain(input.callerTrustDomain)) {
        return Object.freeze({ ok: true, matches: Object.freeze([]), chainedTaskIds: Object.freeze([]) })
      }
      let hits
      try {
        hits = await store.searchFts({
          query: String(input.query || '').trim(),
          callerTrustDomain: input.callerTrustDomain,
          limit: clampInt(input.limit, 8, 1, 32),
        })
      } catch {
        return Object.freeze({ ok: false, code: 'store-failed', matches: Object.freeze([]), chainedTaskIds: Object.freeze([]) })
      }
      const matches: { readonly recordId: Id; readonly monthKey: string; readonly summary: string }[] = []
      const taskSet = new Set<Id>()
      for (const h of hits) {
        const rec = h.record
        if (!rec.tags.includes('monthly-archive') && !rec.recordId.startsWith('monthly:')) continue
        const mk =
          typeof rec.metadata?.monthKey === 'string'
            ? rec.metadata.monthKey
            : (archivedTasksByRecord.get(rec.recordId)?.monthKey ?? 'unknown')
        matches.push(Object.freeze({ recordId: rec.recordId, monthKey: mk, summary: rec.content }))
        const metaTasks = Array.isArray(rec.metadata?.taskIds) ? rec.metadata.taskIds : []
        for (const tid of metaTasks) {
          if (typeof tid === 'string' && tid.trim()) taskSet.add(tid.trim())
        }
        if (behavioralContext) {
          const chain = behavioralContext.chainedRecall({
            startRefId: `evidence:${rec.recordId}`,
            callerTrustDomain: input.callerTrustDomain,
            maxHops: 2,
          })
          for (const node of chain.visitedNodes) {
            if (node.refId.startsWith('activity:')) taskSet.add(node.refId.slice('activity:'.length))
          }
        }
      }
      return Object.freeze({
        ok: true,
        matches: Object.freeze(matches),
        chainedTaskIds: Object.freeze([...taskSet]),
      })
    },
  })

  /* 4. Sanitized Router Decision Traces */
  const decisionTracesRing: {
    readonly seq: number
    readonly recordedAtMs: number
    readonly decisionKind: 'event-triage' | 'batch-dispatch' | 'recall-decision'
    readonly bucketTag: string
    readonly candidateCount: number
    readonly selectedAction: string
    readonly latencyMs: number | null
    readonly outcome: string
    readonly inputHash: string
  }[] = []

  const sanitizeTraceTag = (v: string): string => {
    const raw = String(v || '').trim()
    if (!raw || SECRET_VALUE_RE.test(raw) || SECRET_KEY_RE.test(raw)) return 'REDACTED'
    return raw.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64)
  }

  const decisionTraces: OpenProblemsRuntime['decisionTraces'] = Object.freeze({
    recordDecision(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (!VALID_DECISION_KINDS.has(input.decisionKind)) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      const inputHash = crypto.createHash('sha256').update(String(input.rawInputForHashingOnly || '')).digest('hex').slice(0, 24)
      decisionTracesRing.push({
        seq: ++seq,
        recordedAtMs: now(),
        decisionKind: input.decisionKind,
        bucketTag: sanitizeTraceTag(input.bucketTag),
        candidateCount: clampInt(input.candidateCount, 0, 0, 10_000),
        selectedAction: sanitizeTraceTag(input.selectedAction),
        latencyMs: typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs >= 0 ? input.latencyMs : null,
        outcome: sanitizeTraceTag(input.outcome),
        inputHash,
      })
      if (decisionTracesRing.length > maxTraceEntries) {
        decisionTracesRing.splice(0, decisionTracesRing.length - maxTraceEntries)
      }
      return Object.freeze({ ok: true })
    },
    exportJsonl: () => decisionTracesRing.map((r) => JSON.stringify(r)).join('\n'),
    count: () => decisionTracesRing.length,
  })

  /* 5. Beyond-Chat Takeover */
  const takeoverTargets = new Map<
    Id,
    {
      readonly targetId: Id
      readonly title: string
      controlState: 'autonomous-ready' | 'user-takeover'
      activeActorId: Id | null
      reconciledHandbackCount: number
    }
  >()

  const toTakeoverView = (st: {
    readonly targetId: Id
    readonly title: string
    readonly controlState: 'autonomous-ready' | 'user-takeover'
    readonly activeActorId: Id | null
    readonly reconciledHandbackCount: number
  }): TakeoverTargetView =>
    Object.freeze({
      targetId: st.targetId,
      title: st.title,
      controlState: st.controlState,
      activeActorId: st.activeActorId,
      reconciledHandbackCount: st.reconciledHandbackCount,
    })

  const takeover: OpenProblemsRuntime['takeover'] = Object.freeze({
    registerTarget(targetId, title) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const id = String(targetId || '').trim()
      const t = String(title || '').trim()
      if (!id || !t) return Object.freeze({ ok: false, code: 'invalid-input' })
      if (containsSecretMaterial(id) || containsSecretMaterial(t)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const existing = takeoverTargets.get(id)
      if (existing?.controlState === 'user-takeover') {
        return Object.freeze({ ok: false, code: 'already-in-takeover' })
      }
      if (!existing && takeoverTargets.size >= MAX_TABLE_ENTRIES) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      takeoverTargets.set(id, { targetId: id, title: t, controlState: 'autonomous-ready', activeActorId: null, reconciledHandbackCount: 0 })
      return Object.freeze({ ok: true })
    },
    canSelfDrive(targetId) {
      const st = takeoverTargets.get(targetId)
      return Boolean(!disposed && st && st.controlState === 'autonomous-ready')
    },
    getTargetState(targetId) {
      const st = takeoverTargets.get(targetId)
      return st ? toTakeoverView(st) : null
    },
    listTargets() {
      return Object.freeze([...takeoverTargets.values()].map(toTakeoverView))
    },
    beginTakeover(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const st = takeoverTargets.get(input.targetId)
      if (!st) return Object.freeze({ ok: false, code: 'not-found' })
      const actor = String(input.actorId || '').trim() || principalId
      if (st.controlState === 'user-takeover' && st.activeActorId !== actor) {
        return Object.freeze({ ok: false, code: 'already-in-takeover', state: toTakeoverView(st) })
      }
      st.controlState = 'user-takeover'
      st.activeActorId = actor
      if (isGwReady()) {
        const ts = now()
        const snap = workspace.snapshot()
        const packet = createTemporalFoldedPacket({
          messageId: `takeover-start-${st.targetId}-${++seq}`,
          correlationId: `corr-takeover-${st.targetId}`,
          causationId: null,
          lineageId: `lin-takeover-${st.targetId}`,
          tier: 'component-gw',
          nodeId: `takeover:${st.targetId}`,
          instanceId: `takeover:${st.targetId}`,
          generation: snap.generation,
          observedAt: ts,
          ttlMs: 300_000,
          stage: 'human-takeover-active',
          summary: `User takeover by ${actor}: ${String(input.reason || 'manual').slice(0, 160)}`,
          provenance: 'user',
          dataPurpose: 'internal-record',
          evidenceIds: [st.targetId],
        })
        workspace.submitTemporalPacket(packet, { nowMs: ts })
      }
      return Object.freeze({ ok: true, state: toTakeoverView(st) })
    },
    attemptAutonomousStep(targetId) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const st = takeoverTargets.get(targetId)
      if (!st) return Object.freeze({ ok: false, code: 'not-found' })
      if (st.controlState === 'user-takeover') return Object.freeze({ ok: false, code: 'paused-during-user-takeover' })
      return Object.freeze({ ok: true })
    },
    completeHandback(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const st = takeoverTargets.get(input.targetId)
      if (!st) return Object.freeze({ ok: false, code: 'not-found' })
      if (st.controlState !== 'user-takeover') return Object.freeze({ ok: false, code: 'not-in-takeover', state: toTakeoverView(st) })
      const actor = String(input.actorId || '').trim()
      if (!actor || (st.activeActorId && actor !== st.activeActorId)) {
        return Object.freeze({ ok: false, code: 'actor-mismatch', state: toTakeoverView(st) })
      }
      /* Reconcile with GW FIRST and check admitted.ok BEFORE resuming autonomous mode (zero false success / split truth) */
      if (!isGwReady()) {
        return Object.freeze({ ok: false, code: 'gw-unavailable', state: toTakeoverView(st) })
      }
      const ts = now()
      const snap = workspace.snapshot()
      const packet = createTemporalFoldedPacket({
        messageId: `handback-${st.targetId}-${++seq}`,
        correlationId: `corr-handback-${st.targetId}`,
        causationId: null,
        lineageId: `lin-takeover-${st.targetId}`,
        tier: 'component-gw',
        nodeId: `takeover:${st.targetId}`,
        instanceId: `takeover:${st.targetId}`,
        generation: snap.generation,
        observedAt: ts,
        ttlMs: 300_000,
        stage: 'human-handback-reconciled',
        summary: `${input.userSnapshotSummary} (keys: ${input.modifiedKeys.join(',')})`.slice(0, 220),
        provenance: 'user',
        dataPurpose: 'internal-record',
        evidenceIds: input.evidenceIds.length > 0 ? [...input.evidenceIds] : [st.targetId],
      })
      const admitted = workspace.submitTemporalPacket(packet, { nowMs: ts })
      if (!admitted.ok) {
        return Object.freeze({ ok: false, code: 'gw-unavailable', state: toTakeoverView(st) })
      }
      st.controlState = 'autonomous-ready'
      st.activeActorId = null
      st.reconciledHandbackCount += 1
      return Object.freeze({ ok: true, state: toTakeoverView(st) })
    },
  })

  /* 6. Context Boundary & A2A */
  interface A2AInstanceState {
    readonly instanceId: Id
    readonly mode: 'isolated' | 'shared'
    readonly sharedKeys: ReadonlySet<string>
    readonly privateContext: Readonly<Record<string, JsonValue>>
    readonly protectedPrivateValues: readonly string[]
    readonly handler?: (
      req: { readonly requestId: Id; readonly fromInstanceId: Id; readonly scope: string; readonly payload: Readonly<Record<string, JsonValue>> },
      ownContext: Readonly<Record<string, JsonValue>>,
    ) => Readonly<Record<string, JsonValue>>
  }
  interface A2AGrantState {
    readonly grantId: Id
    readonly fromInstanceId: Id
    readonly toInstanceId: Id
    readonly allowedScopes: ReadonlySet<string>
    readonly expiresAtMs: number
    revoked: boolean
  }
  const a2aInstances = new Map<Id, A2AInstanceState>()
  const a2aGrants = new Map<Id, A2AGrantState>()

  const a2a: OpenProblemsRuntime['a2a'] = Object.freeze({
    registerInstance(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const id = String(input.instanceId || '').trim()
      if (!id || (input.mode !== 'isolated' && input.mode !== 'shared')) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (!a2aInstances.has(id) && a2aInstances.size >= MAX_TABLE_ENTRIES) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      const sharedKeys = new Set((input.sharedKeys ?? []).map((k) => String(k || '').trim()).filter(Boolean))
      const frozenContext = deepCloneAndFreeze(input.privateContext ?? {})
      const excluded = input.mode === 'shared' ? sharedKeys : new Set<string>()
      const protectedPrivateValues = collectProtectedStrings(frozenContext, excluded)
      a2aInstances.set(id, {
        instanceId: id,
        mode: input.mode,
        sharedKeys,
        privateContext: frozenContext,
        protectedPrivateValues,
        handler: input.handler,
      })
      return Object.freeze({ ok: true })
    },
    issueGrant(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const gid = String(input.grantId || '').trim()
      const scopes = Array.isArray(input.allowedScopes)
        ? [...new Set(input.allowedScopes.map((s) => String(s || '').trim()).filter(Boolean))]
        : []
      if (
        !gid ||
        !String(input.fromInstanceId || '').trim() ||
        !String(input.toInstanceId || '').trim() ||
        scopes.length === 0 ||
        !Number.isFinite(input.expiresAtMs)
      ) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      const ts = now()
      if (a2aGrants.size >= MAX_TABLE_ENTRIES) {
        for (const [k, g] of a2aGrants) {
          if (g.revoked || ts >= g.expiresAtMs) a2aGrants.delete(k)
        }
      }
      if (!a2aGrants.has(gid) && a2aGrants.size >= MAX_TABLE_ENTRIES) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      a2aGrants.set(gid, {
        grantId: gid,
        fromInstanceId: input.fromInstanceId.trim(),
        toInstanceId: input.toInstanceId.trim(),
        allowedScopes: new Set(scopes),
        expiresAtMs: input.expiresAtMs,
        revoked: false,
      })
      return Object.freeze({ ok: true })
    },
    revokeGrant(grantId) {
      const g = a2aGrants.get(grantId)
      if (!g) return false
      g.revoked = true
      return true
    },
    sendRequest(input) {
      const base = {
        protocolVersion: '1.0' as const,
        requestId: input.requestId,
        fromInstanceId: input.fromInstanceId,
        toInstanceId: input.toInstanceId,
      }
      if (disposed) return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'disposed' }) })
      const fromInst = a2aInstances.get(input.fromInstanceId)
      const toInst = a2aInstances.get(input.toInstanceId)
      if (!fromInst || !toInst) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'unknown-instance' }) })
      }
      if (!Number.isFinite(input.expiresAtMs)) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'invalid-expiry' }) })
      }
      const ts = now()
      if (ts >= input.expiresAtMs) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'expired', reason: 'request-expired' }) })
      }
      const grant = a2aGrants.get(input.grantId)
      if (
        !grant ||
        grant.revoked ||
        ts >= grant.expiresAtMs ||
        grant.fromInstanceId !== input.fromInstanceId ||
        grant.toInstanceId !== input.toInstanceId ||
        !grant.allowedScopes.has(input.scope)
      ) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'grant-unauthorized-or-expired' }) })
      }
      if (containsSecretMaterial(input.payload)) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'secret-prohibited' }) })
      }
      const payloadStr = safeJsonStringify(input.payload ?? {})
      if (payloadStr === null) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'invalid-payload' }) })
      }
      /* Enforce non-shared private context isolation for BOTH 'isolated' and 'shared' modes */
      if (fromInst.protectedPrivateValues.some((pv) => payloadStr.includes(pv))) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'caller-context-boundary-violation' }) })
      }
      const safeReq = Object.freeze({
        requestId: input.requestId,
        fromInstanceId: input.fromInstanceId,
        scope: input.scope,
        payload: deepCloneAndFreeze(input.payload ?? {}),
      })
      let rawOut: Readonly<Record<string, JsonValue>>
      try {
        rawOut = toInst.handler
          ? toInst.handler(safeReq, toInst.privateContext)
          : Object.freeze({ acknowledged: true })
      } catch {
        /* Never expose raw handler exception message (may contain target privateContext!) */
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'target-handler-error' }) })
      }
      const outStr = safeJsonStringify(rawOut ?? {})
      if (outStr === null) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'invalid-target-output' }) })
      }
      if (containsSecretMaterial(rawOut) || toInst.protectedPrivateValues.some((pv) => outStr.includes(pv))) {
        return Object.freeze({ ok: false, receipt: Object.freeze({ ...base, status: 'denied', reason: 'target-context-boundary-violation' }) })
      }
      return Object.freeze({
        ok: true,
        receipt: Object.freeze({ ...base, status: 'authorized-executed', output: deepCloneAndFreeze(rawOut) }),
      })
    },
  })

  /* 7. Credential Handle Proxy (secrets held strictly in private closure Map & zeroed on revoke) */
  interface PrivateCredentialEntry {
    readonly handleId: Id
    readonly label: string
    readonly allowedScopes: ReadonlySet<string>
    secretValue: string
    readonly expiresAtMs: number | null
    revoked: boolean
  }
  const privateCredentials = new Map<Id, PrivateCredentialEntry>()

  const credentialProxy: OpenProblemsRuntime['credentialProxy'] = Object.freeze({
    registerCredential(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const label = String(input.label || '').trim()
      const secretValue = String(input.secretValue || '')
      const scopes = Array.isArray(input.allowedScopes)
        ? [...new Set(input.allowedScopes.map((s) => String(s || '').trim()).filter(Boolean))]
        : []
      if (!label || secretValue.trim().length < 4 || scopes.length === 0) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (input.expiresAtMs !== undefined && input.expiresAtMs !== null && !Number.isFinite(input.expiresAtMs)) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (containsSecretMaterial(label) || containsSecretMaterial(scopes)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited' })
      }
      const ts = now()
      if (privateCredentials.size >= MAX_TABLE_ENTRIES) {
        for (const [k, c] of privateCredentials) {
          if (c.revoked || (c.expiresAtMs !== null && ts >= c.expiresAtMs)) privateCredentials.delete(k)
        }
      }
      if (privateCredentials.size >= MAX_TABLE_ENTRIES) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      const handleId = `cred-h-${crypto.randomBytes(8).toString('hex')}`
      privateCredentials.set(handleId, {
        handleId,
        label,
        allowedScopes: new Set(scopes),
        secretValue,
        expiresAtMs: input.expiresAtMs ?? null,
        revoked: false,
      })
      return Object.freeze({ ok: true, handleId, label, allowedScopes: Object.freeze(scopes) })
    },
    listHandles() {
      return Object.freeze(
        [...privateCredentials.values()].map((c) =>
          Object.freeze({
            handleId: c.handleId,
            label: c.label,
            allowedScopes: Object.freeze([...c.allowedScopes]),
            revoked: c.revoked,
          }),
        ),
      )
    },
    async executeWithHandle(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const entry = privateCredentials.get(input.handleId)
      if (!entry) return Object.freeze({ ok: false, code: 'not-found' })
      if (entry.revoked) return Object.freeze({ ok: false, code: 'handle-revoked' })
      if (entry.expiresAtMs !== null && now() >= entry.expiresAtMs) {
        return Object.freeze({ ok: false, code: 'handle-expired' })
      }
      if (!entry.allowedScopes.has(input.requiredScope)) {
        return Object.freeze({ ok: false, code: 'scope-not-allowed' })
      }
      /* Capture secret in local scope so revokeHandle zeroing never breaks scrubbing of in-flight execution */
      const resolvedSecret = entry.secretValue
      try {
        const rawResult = await input.executor(resolvedSecret)
        return Object.freeze({ ok: true, sanitizedResult: scrubRawSecret(String(rawResult ?? ''), resolvedSecret) })
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        return Object.freeze({ ok: false, code: 'executor-error', error: scrubRawSecret(rawMsg, resolvedSecret) })
      }
    },
    revokeHandle(handleId) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const entry = privateCredentials.get(handleId)
      if (!entry) return Object.freeze({ ok: false, code: 'not-found' })
      entry.revoked = true
      entry.secretValue = ''
      return Object.freeze({ ok: true })
    },
  })

  /* 8a. ExecutionTargetAdapter (reconcile-before-dispatch, throw-safe queue) */
  interface ExecutionTargetState {
    readonly targetId: Id
    online: boolean
    reconciliationRequired: boolean
    stateVersion: number
    readonly queue: {
      readonly commandId: Id
      readonly basedOnStateVersion: number
      readonly action: string
      readonly expiresAtMs?: number
    }[]
  }
  const execTargets = new Map<Id, ExecutionTargetState>()

  const executionTargets: OpenProblemsRuntime['executionTargets'] = Object.freeze({
    registerTarget(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const id = String(input.targetId || '').trim()
      if (!id || !Number.isFinite(input.stateVersion)) return Object.freeze({ ok: false, code: 'invalid-input' })
      if (!execTargets.has(id) && execTargets.size >= MAX_TABLE_ENTRIES) {
        return Object.freeze({ ok: false, code: 'capacity-exceeded' })
      }
      execTargets.set(id, {
        targetId: id,
        online: Boolean(input.online),
        reconciliationRequired: !input.online,
        stateVersion: Math.floor(input.stateVersion),
        queue: [],
      })
      return Object.freeze({ ok: true })
    },
    setOnline(targetId, online) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      const t = execTargets.get(targetId)
      if (!t) return Object.freeze({ ok: false, code: 'not-found' })
      if (!online) {
        t.online = false
        t.reconciliationRequired = true
      } else {
        t.online = true
        /* Stays reconciliationRequired=true until reconnectAndReconcile() runs! */
      }
      return Object.freeze({ ok: true })
    },
    enqueueCommand(input) {
      if (disposed) return Object.freeze({ ok: false, queued: false, code: 'disposed' })
      const cmdId = String(input.commandId || '').trim()
      const action = String(input.action || '').trim()
      if (
        !cmdId ||
        !action ||
        !Number.isFinite(input.basedOnStateVersion) ||
        (input.expiresAtMs !== undefined && !Number.isFinite(input.expiresAtMs))
      ) {
        return Object.freeze({ ok: false, queued: false, code: 'invalid-input' })
      }
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, queued: false, code: 'secret-prohibited' })
      const t = execTargets.get(input.targetId)
      if (!t) return Object.freeze({ ok: false, queued: false, code: 'not-found' })
      if (t.queue.some((c) => c.commandId === cmdId)) {
        return Object.freeze({ ok: false, queued: false, code: 'duplicate-command' })
      }
      if (t.queue.length >= 32) return Object.freeze({ ok: false, queued: false, code: 'queue-full' })
      t.queue.push({
        commandId: cmdId,
        basedOnStateVersion: Math.floor(input.basedOnStateVersion),
        action,
        expiresAtMs: input.expiresAtMs,
      })
      return Object.freeze({ ok: true, queued: true })
    },
    reconnectAndReconcile(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed', droppedStaleCommandIds: Object.freeze([]), readyCommandCount: 0 })
      if (!Number.isFinite(input.remoteStateVersion)) {
        return Object.freeze({ ok: false, code: 'invalid-input', droppedStaleCommandIds: Object.freeze([]), readyCommandCount: 0 })
      }
      const t = execTargets.get(input.targetId)
      if (!t) return Object.freeze({ ok: false, code: 'not-found', droppedStaleCommandIds: Object.freeze([]), readyCommandCount: 0 })
      const ts = now()
      t.online = true
      t.stateVersion = Math.max(t.stateVersion, Math.floor(input.remoteStateVersion))
      const dropped: Id[] = []
      const kept: typeof t.queue = []
      for (const cmd of t.queue) {
        const isStale = cmd.basedOnStateVersion < t.stateVersion
        const isExpired = cmd.expiresAtMs !== undefined && ts >= cmd.expiresAtMs
        if (isStale || isExpired) dropped.push(cmd.commandId)
        else kept.push(cmd)
      }
      t.queue.length = 0
      t.queue.push(...kept)
      t.reconciliationRequired = false
      return Object.freeze({
        ok: true,
        reconciledStateVersion: t.stateVersion,
        droppedStaleCommandIds: Object.freeze(dropped),
        readyCommandCount: t.queue.length,
      })
    },
    async dispatchPending(targetId, runner) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed', dispatchedIds: Object.freeze([]) })
      const t = execTargets.get(targetId)
      if (!t) return Object.freeze({ ok: false, code: 'not-found', dispatchedIds: Object.freeze([]) })
      if (t.reconciliationRequired) {
        return Object.freeze({ ok: false, code: 'reconciliation-required-before-dispatch', dispatchedIds: Object.freeze([]) })
      }
      if (!t.online) return Object.freeze({ ok: false, code: 'target-offline', dispatchedIds: Object.freeze([]) })

      const batch = t.queue.splice(0)
      const dispatchedIds: Id[] = []
      const remaining: typeof t.queue = []
      let runnerFailed = false
      for (let i = 0; i < batch.length; i += 1) {
        const cmd = batch[i]!
        if (disposed || !t.online || t.reconciliationRequired) {
          remaining.push(...batch.slice(i))
          break
        }
        if (cmd.expiresAtMs !== undefined && now() >= cmd.expiresAtMs) {
          continue
        }
        try {
          const r = await runner(Object.freeze({ ...cmd }))
          if (r && r.ok) dispatchedIds.push(cmd.commandId)
          else remaining.push(cmd)
        } catch {
          runnerFailed = true
          remaining.push(...batch.slice(i))
          break
        }
      }
      if (remaining.length > 0 && !disposed) {
        t.queue.unshift(...remaining)
      }
      if (runnerFailed) {
        return Object.freeze({ ok: false, code: 'runner-error', dispatchedIds: Object.freeze(dispatchedIds) })
      }
      return Object.freeze({ ok: true, dispatchedIds: Object.freeze(dispatchedIds) })
    },
  })

  /* 8b. ExternalDurableStateStore (atomic Windows-safe write + pre-write corruption check + .corrupt.<ts> quarantine) */
  let externalStateCorruptLocked = false
  let externalStateVerified = false

  const quarantineCorruptFile = (filePath: string): string | undefined => {
    externalStateCorruptLocked = true
    const corruptPath = `${filePath}.corrupt.${now()}-${++seq}`
    try {
      fs.copyFileSync(filePath, corruptPath)
      return corruptPath
    } catch {
      return undefined
    }
  }

  const parseSnapshotFile = (filePath: string): ExternalDurableSnapshot => {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<ExternalDurableSnapshot>
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.revision !== 'number' ||
      !Number.isFinite(parsed.revision) ||
      !isPlainRecord(parsed.entries)
    ) {
      throw new Error('invalid-external-snapshot-schema')
    }
    return Object.freeze({
      schemaVersion: 1 as const,
      revision: parsed.revision,
      savedAtMs: typeof parsed.savedAtMs === 'number' && Number.isFinite(parsed.savedAtMs) ? parsed.savedAtMs : 0,
      entries: deepCloneAndFreeze(parsed.entries),
    })
  }

  const externalState: OpenProblemsRuntime['externalState'] = Object.freeze({
    saveSnapshot(input) {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (externalStatePathForbidden) return Object.freeze({ ok: false, code: 'forbidden-package-path' })
      if (!externalStateFilePath) return Object.freeze({ ok: false, code: 'no-file-path-configured' })
      if (externalStateCorruptLocked) return Object.freeze({ ok: false, code: 'corrupt-write-locked' })
      if (!Number.isFinite(input.revision) || !isPlainRecord(input.entries)) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (containsSecretMaterial(input)) return Object.freeze({ ok: false, code: 'secret-prohibited' })

      /* Before first write, verify any existing file on disk so an unloaded corrupt file is NEVER silently overwritten */
      if (!externalStateVerified && fs.existsSync(externalStateFilePath)) {
        try {
          parseSnapshotFile(externalStateFilePath)
          externalStateVerified = true
        } catch {
          quarantineCorruptFile(externalStateFilePath)
          return Object.freeze({ ok: false, code: 'corrupt-write-locked' })
        }
      }

      const payload: ExternalDurableSnapshot = {
        schemaVersion: 1,
        revision: Math.floor(input.revision),
        savedAtMs: now(),
        entries: input.entries,
      }
      const tmpPath = `${externalStateFilePath}.tmp.${process.pid}.${now()}.${++seq}`
      const bakPath = `${externalStateFilePath}.bak`
      try {
        fs.mkdirSync(path.dirname(externalStateFilePath), { recursive: true })
        fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
        if (fs.existsSync(externalStateFilePath)) {
          try {
            fs.copyFileSync(externalStateFilePath, bakPath)
          } catch {
            /* best effort bak */
          }
        }
        try {
          fs.renameSync(tmpPath, externalStateFilePath)
        } catch {
          /* Windows EPERM/EEXIST atomic fallback via .bak copy + replace */
          fs.copyFileSync(tmpPath, externalStateFilePath)
          fs.rmSync(tmpPath, { force: true })
        }
        externalStateVerified = true
        return Object.freeze({ ok: true })
      } catch {
        try {
          if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true })
        } catch {
          /* ignore */
        }
        return Object.freeze({ ok: false, code: 'io-error' })
      }
    },
    loadSnapshot() {
      if (disposed) return Object.freeze({ ok: false, code: 'disposed' })
      if (externalStatePathForbidden) return Object.freeze({ ok: false, code: 'forbidden-package-path' })
      if (!externalStateFilePath) return Object.freeze({ ok: false, code: 'no-file-path-configured' })
      if (!fs.existsSync(externalStateFilePath)) return Object.freeze({ ok: false, code: 'not-found' })
      try {
        const snapshot = parseSnapshotFile(externalStateFilePath)
        externalStateVerified = true
        return Object.freeze({ ok: true, snapshot })
      } catch {
        const corruptPath = quarantineCorruptFile(externalStateFilePath)
        return Object.freeze({
          ok: false,
          code: 'corrupt-quarantined',
          ...(corruptPath ? { corruptBackupPath: corruptPath } : {}),
        })
      }
    },
  })

  return Object.freeze({
    manifest: OPEN_PROBLEMS_CAPABILITY_MANIFEST,
    threatModel: CLOUD_EDGE_THREAT_MODEL,
    routerShards,
    workerChannels,
    monthlyArchive,
    decisionTraces,
    takeover,
    a2a,
    credentialProxy,
    executionTargets,
    externalState,
    dispose(): void {
      if (disposed) return
      disposed = true
      shardStats.clear()
      workerChannelsMap.clear()
      archivedTasksByRecord.clear()
      decisionTracesRing.length = 0
      takeoverTargets.clear()
      a2aInstances.clear()
      a2aGrants.clear()
      for (const c of privateCredentials.values()) c.secretValue = ''
      privateCredentials.clear()
      execTargets.clear()
    },
  })
}
