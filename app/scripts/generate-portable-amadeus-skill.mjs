#!/usr/bin/env node
/* Spec 026 · Group G11: Single-Source Generator for Amadeus Portable Self-Contained Skill
 * AND Local Progressive Canonical Contract Reference.
 *
 * Generates TWO synchronized distribution artifacts from ONE canonical structured source:
 *   1. Portable self-contained single-file guide (zero external local file references):
 *        - docs/AMADEUS-PORTABLE-SKILL.md
 *        - bundles/amadeus/skills/amadeus-architecture/PORTABLE-SKILL.md
 *   2. Local progressive skill canonical v2 reference:
 *        - bundles/amadeus/skills/amadeus-architecture/references/canonical-contracts-v2.md
 *
 * Guarantees PORTABLE_CONTRACT_PARITY=True and PORTABLE_REQUIRED_REFERENCES=0.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = resolve(__dirname, '..', '..')

export const CANONICAL_SKILL_SPEC = Object.freeze({
  specVersion: '2.0.0',
  title: 'Amadeus v2 Completely Self-Contained Portable Build Guide',
  methodology: Object.freeze({
    summary:
      'Build governed activity networks on DeepSeek Harness (DSH) using 5 primitives: Component, Instance, Edge, Network, and GW (Global Workspace). Partition components by REAL project state and resources (never hardcode one-off user task steps). Keep domain adapters strictly at edges and universal laws in core. Never build a second model loop, session store, or component registry.',
    fiveReusableAuthorities: Object.freeze([
      {
        name: 'Model Selection & Resource Budget',
        authority: 'ProviderTrafficShaper + authorizedModelPool + Elastic Attention Window (EAW-1)',
        rule: 'Reuse host model pool and priority traffic shaping (interactive-human > recovery > background); never spin up an extra autonomous model polling loop.',
      },
      {
        name: 'Realtime Collaboration Protocol',
        authority: 'MessageEnvelope + TemporalFoldedPacket + ThreadSubscriptionEngine (V5) + Cross-Network Broker',
        rule: 'Communicate asynchronously with wall-clock observedAt, monotonic deltaMs, expiresAt, seq, and folded summaries + ArtifactHandle expandRef.',
      },
      {
        name: 'Controlled Async ReAct',
        authority: 'DSH Native Sessions (amadeus-worker / standard preset) + DshWorkBridge + RouterTriggerBatcher (V3)',
        rule: 'Delegate heavy shell/file/CUA/MCP execution to isolated worker sessions; waiting-external/waiting-approval releases slots with zero model polling.',
      },
      {
        name: 'Constrained Local Autonomy',
        authority: 'ReflexAndDegradedRuntime (G8) + DeclarativeAutonomousPolicy',
        rule: 'Keep local-reflex synchronous and never blocked by slow GW deliberation; when GW disconnects, allow only declared safe local capabilities and suspend all new commitments, expressions, and external side effects.',
      },
      {
        name: 'Continuous Responsibility Attachment',
        authority: 'GlobalWorkspace AdoptedCommitment + ContinuousAndSpeculativeRuntime (G9) + RuntimeWatchdog (V11)',
        rule: 'Attach long-horizon work to GW AdoptedCommitments decoupled from individual sessions; enforce 0-token idle wait, anti-repeat failure walls, speculative zero-external-side-effect guards, and substantive progress Watchdog probes.',
      },
    ]),
  }),
  ironLaws: Object.freeze([
    'D1 (Single Subject Truth): GW (GlobalWorkspace) is the sole writer of subject state, AdoptedCommitments, and SpeechIntent decisions. Routers, workers, and planners only submit proposals/receipts or execute adopted decisions.',
    'D2 (Mechanical Data-Purpose Isolation): Strictly separate internal-record, human-expression, and external-action by controlled boundary typing. Internal records, reminders, and router monologues NEVER enter chat bubbles, TTS, or role:user.',
    'D3/D4 (Unique Expression Chain & Physical Control Typing): Every human-facing utterance requires a GW-adopted SpeechIntent validated before commit; distinguish language-composed, dispatch-accepted, dispatch-confirmed, playback-progress, and dispatch-unknown. Never embed in-band text control tags in prose.',
    'D5 (DSH Public Seams Only): Interact with DSH strictly via public Cordis services (ctx.amadeus, ctx.tools, ctx.mcpManager, ctx.agents, ctx.agentPresets, ctx.skills, ctx.sidebarRightTabs). Never mutate or break DSH native session UI.',
    'R-1 (Bidirectional Receipts): Separate receive, control-applied, and quiescent receipts; busy returns deferred/busy; missing capabilities return unsupported; zero fake ok.',
    'R-2 + EAW-1 (Elastic Attention Window): Bounded configurable softTargetBytes / burstMaxBytes / hardCeilingBytes with unified transactional lifecycle reclamation and decoupled per-audience projections (GW/Language/Router/Worker).',
    'R-3 (Envelope Provenance & Freshness): Carry protocolVersion, messageId, correlationId, causationId, principalId, generation, observedAt, monotonic deltaMs, expiresAt; separate fact / user / tool / inference; stale generation/revision cannot overwrite newer state.',
    'R-4 (Bounded Execution): Single-round DAG (nodes <= 8, fan-out <= 8, queue <= 32, concurrency <= 4, inter-round loopBack 1..5); waiting states release execution slots; CAS amendments + real cancelAndDrain to quiescent with zero leaked listeners or child processes.',
    'R-5 (Mechanical Safety First): DSH two-tier native permission gates (models NEVER self-approve), secret:true prohibited across every edge/frame/log, workspace path fencing, untrusted data-not-instruction quarantine, and instant emergency stop.',
    'R-6 (Faithful Core & Verification): Zero domain/task names inside core; mocks or registered ports alone never count as verification; verify positive flow, negative refusal, circuit-breaker, fault recovery, and quiescent drain.',
  ]),
  inlineTypesTs: `/* Canonical TypeScript Contracts — Exported From Amadeus Orchestration Module Barrel */
export type Id = string
export type Version = string
export type JsonScalar = string | number | boolean | null
export type JsonValue = JsonScalar | readonly JsonValue[] | { readonly [k: string]: JsonValue }

export type GuardResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly retryable: boolean }

export interface SchemaAnnotations {
  readonly secret?: boolean
}

export type Schema = SchemaAnnotations &
  (
    | { readonly type: 'string'; readonly minLength?: number; readonly maxLength: number; readonly enum?: readonly string[] }
    | { readonly type: 'number' | 'integer'; readonly minimum?: number; readonly maximum?: number; readonly enum?: readonly number[] }
    | { readonly type: 'boolean'; readonly enum?: readonly boolean[] }
    | { readonly type: 'null' }
    | { readonly type: 'array'; readonly items: Schema; readonly minItems?: number; readonly maxItems: number }
    | {
        readonly type: 'object'
        readonly properties: Readonly<Record<string, Schema>>
        readonly required: readonly string[]
        readonly additionalProperties: false
      }
  )

export type SourceDelivery =
  | { readonly kind: 'event' }
  | { readonly kind: 'polling'; readonly intervalMs: number; readonly durationMs: number }

export interface SourceDecl {
  readonly sourceId: Id
  readonly version: Version
  readonly eventType: Id
  readonly schema: Schema
  readonly classification: Id          // e.g. 'local-text' | 'local-binary' | 'external-text'
  readonly maxPayloadBytes: number
  readonly expiresAt: number
  readonly delivery: SourceDelivery
}

export type ComponentCategory = 'input-channel' | 'processing' | 'output-channel'
export type ActivationKind = 'finite' | 'event-driven'
export type PortPurpose = 'observe' | 'dispatch' | 'consume'

export interface InputPort {
  readonly name: Id
  readonly direction: 'in'
  readonly eventType: Id
  readonly schema: Schema
  readonly classification: Id          // e.g. 'local-text' | 'local-binary' | 'external-text'
  readonly maxPayloadBytes: number
  readonly required: boolean
  readonly purpose: PortPurpose
}

export interface OutputPort {
  readonly name: Id
  readonly direction: 'out'
  readonly eventType: Id
  readonly schema: Schema
  readonly classification: Id
  readonly maxPayloadBytes: number
}

export type PortDecl = InputPort | OutputPort

export interface ComponentControl {
  readonly context: true               // R-1: MUST be literal true
  readonly receipt: true               // R-1: MUST be literal true
  readonly cancel: boolean
  readonly quiescent: boolean
}

export interface ComponentDecl {
  readonly category: ComponentCategory
  readonly componentId: Id
  readonly version: Version
  readonly capabilityId: Id
  readonly sourceId?: Id               // required for input-channel (must match a registered SourceDecl.sourceId)
  readonly execution?: 'native' | 'llm' // required for processing
  readonly audienceScope?: Id          // required for output-channel (e.g. 'local-trusted' | 'local-foreground' | 'external-group' | 'external-public')
  readonly maxInstances?: number       // default multi-instance (1..8); set 1 for exclusive hardware
  readonly classifications: readonly Id[]
  readonly inputs: readonly InputPort[]
  readonly outputs: readonly OutputPort[]
  readonly activations: readonly ActivationKind[] // include 'event-driven' for continuous topologies
  readonly control: ComponentControl
  readonly budget: { readonly maxSteps: number; readonly maxWallMs: number; readonly maxTokens: number }
  readonly expiresAt: number
}

export interface ComponentExecutionContext {
  readonly topologyId?: Id
  readonly nodeId?: Id
  readonly runId?: Id
  readonly attemptId?: Id
  readonly generation?: number
  readonly principalId?: Id
  readonly signal?: AbortSignal
  readonly nodeConfig?: Readonly<Record<string, JsonValue>>
  readonly nodeTargetBinding?: Readonly<Record<string, JsonValue>>
  readonly causationId?: Id | null
  readonly workspace?: unknown
  readonly service?: unknown
  readonly runtimeContext?: unknown
}

export type ComponentHandler = (
  inputs: Readonly<Record<string, JsonValue>>, // keyed by declared inputs[].name (e.g. inputs.input)
  exec?: ComponentExecutionContext,
) => Promise<Readonly<Record<string, JsonValue>>> | Readonly<Record<string, JsonValue>> // keyed by declared outputs[].name

export type TopologyRiskLevel = 'low-readonly' | 'standard' | 'sensitive' | 'high-irreversible'
export type EdgeDeliveryMode = 'data' | 'inject' | 'steer' | 'followup'

export interface PlanIRSessionRelationProposal {
  readonly relationId?: Id
  readonly fromNodeId: Id
  readonly toNodeId?: Id
  readonly toSessionId?: Id
  readonly toGeneration?: number
  readonly delivery?: 'inject' | 'steer' | 'followup'
  readonly messageKinds?: readonly string[]
  readonly maxPayloadBytes?: number
  readonly ttlMs?: number
}

export interface PlanIRProposalInput {
  readonly topologyId: Id
  readonly label?: string
  readonly runMode: 'run-once' | 'continuous'
  readonly nodes: readonly { readonly nodeId: Id; readonly capabilityId: Id; readonly config?: Readonly<Record<string, JsonValue>> }[]
  readonly edges: readonly {
    readonly fromNodeId: Id
    readonly fromPort?: Id             // defaults to 'output'
    readonly toNodeId: Id
    readonly toPort?: Id               // defaults to 'input'
    readonly deliveryMode?: EdgeDeliveryMode // defaults to 'data'
  }[]
  readonly workspaceRelations: readonly { // continuous topologies MUST declare at least one workspaceRelations entry
    readonly nodeId: Id
    readonly readFields: readonly ('focus' | 'intents' | 'control' | 'activities' | 'candidates' | 'conflicts' | 'frameRevision' | string)[]
    readonly writeKinds: readonly ('state' | 'candidate' | 'intent' | 'activity')[]
    readonly writeFields: readonly string[] // e.g. ['summary', 'status']
  }[]
  readonly sessionRelations?: readonly PlanIRSessionRelationProposal[]
  readonly loopBack?: { readonly fromNodeId: Id; readonly toNodeId: Id; readonly maxRounds: 1 | 2 | 3 | 4 | 5 }
}

export type DynamicTopologySubmitInput = PlanIRProposalInput & {
  readonly riskLevel?: TopologyRiskLevel
}

export type DynamicTopologyAmendInput = PlanIRProposalInput & {
  readonly expectedRevision: number    // required CAS revision on amendDynamicTopology
  readonly riskLevel?: TopologyRiskLevel
}

export type ArtifactRepresentation = 'raw' | 'compressed' | 'derived'

export interface ArtifactHandleMetadata {
  readonly handleId: Id
  readonly sourceComponentId: Id
  readonly modality: 'image' | 'audio' | 'video' | 'file' | 'text'
  readonly mimeType: string
  readonly bytes: number
  readonly capturedAt: number
  readonly availableRepresentations: readonly ArtifactRepresentation[]
  readonly summary: string
  readonly trustDomain: string       // local trusted family: 'local-private' | 'local-foreground' | 'local-trusted' (or custom domain)
  readonly expiresAt: number
  readonly secret?: boolean          // secret:true is MECHANICALLY REJECTED ({ ok: false, code: 'secret-prohibited' })
}

export interface ArtifactDereferenceResult {
  readonly ok: boolean
  readonly handleId?: Id
  readonly representation?: ArtifactRepresentation
  readonly modality?: 'image' | 'audio' | 'video' | 'file' | 'text'
  readonly mimeType?: string
  readonly dataBase64?: string
  readonly text?: string
  readonly bytes?: number
  readonly capturedAt?: number
  readonly error?: string            // e.g. 'unauthorized:trust-domain-denied:...' | 'artifact-handle-not-found-or-expired'
}

export type SpeechIntentPurpose = 'answer' | 'ack' | 'result' | 'question' | 'alert'
export type SpeechAllowedClaimScope = 'facts-only' | 'ack-only' | 'verified-status'

export interface IssueSpeechIntentInput {
  readonly audience: string          // e.g. 'local-trusted' | 'local-foreground' | 'external-group' | 'external-public'
  readonly audienceRef?: string
  readonly purpose: SpeechIntentPurpose
  readonly summaryPreview?: string
  readonly allowedClaimScope?: SpeechAllowedClaimScope
  readonly correlationId?: Id
  readonly causationId?: Id | null
  readonly evidenceIds?: readonly Id[]
  readonly commitmentIds?: readonly Id[]
  readonly ttlMs?: number
  readonly nowMs?: number
}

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

export type ReferenceNodeKind = 'trigger' | 'thread' | 'commitment' | 'session' | 'activity' | 'evidence' | 'expression' | 'intent' | 'event'

export interface ReferenceGraphNodeInput {
  readonly refId: Id
  readonly kind: ReferenceNodeKind
  readonly summary: string
  readonly status?: string
  readonly trustDomain?: string      // default 'local-trusted'; untrusted callers CANNOT read local-trusted nodes
  readonly audience?: string | null
  readonly observedAt?: number
  readonly links?: readonly { readonly targetRefId: Id; readonly relation: string }[]
}

export interface ChainedRecallInput {
  readonly startRefId: Id
  readonly maxHops?: number          // 1..6, default 3
  readonly callerTrustDomain?: string
  readonly audience?: string
}

export interface ChainedRecallResult {
  readonly ok: boolean
  readonly code: 'ok' | 'not-found' | 'trust-domain-forbidden'
  readonly startRefId: Id
  readonly visitedNodes: readonly { readonly refId: Id; readonly kind: ReferenceNodeKind; readonly summary: string; readonly trustDomain: string; readonly links: readonly { readonly targetRefId: Id; readonly relation: string }[] }[]
  readonly traversedLinks: readonly { readonly fromRefId: Id; readonly toRefId: Id; readonly relation: string }[]
  readonly unresolvedRefIds: readonly Id[]
}`,
  publicHostApiTs: `/* Bootstrapping, Exported Helpers & Public ctx.amadeus Host Service API */
// 1. In a DSH Plugin: declare \`export const inject = ['amadeus']\` and read \`ctx.amadeus\`.
// 2. In Standalone/Vitest Harness: import \`Context\` from '@deepseek-ai/cordis' and import
//    \`createAmadeusCoreInstance\`, \`quarantineUntrustedObservation\`, plus canonical types
//    from the Amadeus orchestration module barrel:
//      const root = new Context()
//      const core = createAmadeusCoreInstance(root, {
//        principalId: 'owner-id',
//        personaId: 'amadeus',
//        memoryDbPath?: string,
//        memoryAssetDir?: string,
//        durableExecutionPath?: string,
//      })
//    Ordered teardown in \`finally\`:
//      await core.hostMemoryRuntime.dispose()
//      core.disposeAll()
//      await root.fiber.dispose()

declare function quarantineUntrustedObservation(input: {
  readonly sourceId: Id
  readonly trustDomain: string
  readonly rawText: string
}): QuarantinedUntrustedObservation

interface GlobalWorkspacePublicView {
  snapshot(): { readonly frameRevision: number; readonly generation: number; readonly focus: unknown; readonly activities: readonly unknown[]; readonly intents: readonly unknown[]; readonly candidates: readonly unknown[]; readonly conflicts: readonly unknown[] }
  getAttentionWindowMetrics(nowMs?: number): { readonly currentFrameBytes: number; readonly softTargetBytes: number; readonly effectiveTargetBytes: number; readonly burstMaxBytes: number; readonly hardCeilingBytes: number; readonly currentFocusBytes: number; readonly lastResizeReason: string; readonly pendingCriticalDutiesCount: number }
  maintainAttentionWindow(nowMs?: number): unknown
  rejections(): readonly { readonly messageId: Id | null; readonly participantId: Id | null; readonly code: string; readonly reason: string; readonly recordedAt: number }[]
  deliveries(): readonly unknown[]
  isDisposed(): boolean
}

interface BehavioralContextEnginePublicApi {
  indexReferenceNode(node: ReferenceGraphNodeInput): unknown
  expandReferenceHop(refId: Id, opts?: { readonly callerTrustDomain?: string; readonly audience?: string }): { readonly ok: boolean; readonly code: 'ok' | 'not-found' | 'trust-domain-forbidden'; readonly node: unknown | null; readonly nextHops: readonly unknown[] }
  chainedRecall(input: ChainedRecallInput): ChainedRecallResult
  buildBehavioralContext(input: { readonly role: 'gw' | 'router' | 'language' | 'pipeline-llm'; readonly audience?: string; readonly callerTrustDomain?: string; readonly query?: string; readonly maxBytes?: number }): Promise<unknown>
  expandSpilledRef(refId: Id, opts?: { readonly callerTrustDomain?: string; readonly role?: 'gw' | 'router' | 'language' | 'pipeline-llm'; readonly audience?: string }): Promise<{ readonly ok: boolean; readonly code: string; readonly item: unknown | null }>
  answerUnderstandingProbe(input: { readonly question: string; readonly audience?: string; readonly callerTrustDomain?: string }): Promise<{ readonly grounded: boolean; readonly known: boolean; readonly fabricated: false; readonly answerSummary: string }>
}

interface AmadeusPublicHostApi {
  // A. Sources & 3-Category Components (sync registration returning disposer)
  registerSource(decl: SourceDecl): () => void
  registerComponent(decl: ComponentDecl, handler: ComponentHandler): () => void
  listTopologyComponents(): { readonly ok: true; readonly components: readonly { readonly componentId: Id; readonly capabilityId: Id; readonly version: Version; readonly category: ComponentCategory; readonly maxInstances: number; readonly activations: readonly ActivationKind[] }[]; readonly mountedTopologies: readonly unknown[] }

  // B. Dynamic Topology Lifecycle (NOTE: submit & amend are ASYNC; stop returns sync outcome + async drainPromise!)
  //    - compile checks reject secret:true on any edge/schema with { ok: false, rejectReasons: [...], code }
  //    - input-channel handlers calling registerArtifactHandle() with their own componentId have their handle preserved intact;
  //      operator-pinned nodeConfig.trustDomain takes precedence over payload and non-owning channels cannot hijack handles
  //    - emitContinuousSourceEvent() AWAITS full downstream DAG settlement before resolving, isolating handler throws
  //      (downstream sinks receive 0 corrupt output, onTopologyLifecycle fires run-completed with runOutcome.ok=false, topology stays alive)
  //    - stopDynamicTopology() returns sync receipts (already containing 'quiescent' when idle); awaiting drainPromise guarantees full settlement
  submitDynamicTopology(proposal: DynamicTopologySubmitInput): Promise<{ readonly ok: boolean; readonly topology?: { readonly topologyId: Id; readonly revision: number; readonly status: string }; readonly rejectReasons?: readonly { readonly check: string; readonly code: string; readonly path: string; readonly message: string; readonly retryable: boolean }[]; readonly code?: string; readonly message?: string; readonly receipts?: readonly unknown[]; readonly permissionDecision?: unknown }>
  amendDynamicTopology(proposal: DynamicTopologyAmendInput): Promise<{ readonly ok: boolean; readonly topology?: { readonly topologyId: Id; readonly revision: number }; readonly drainedNodeIds?: readonly Id[]; readonly untouchedNodeIds?: readonly Id[]; readonly rejectReasons?: readonly { readonly check: string; readonly code: string; readonly path: string; readonly message: string; readonly retryable: boolean }[]; readonly code?: string; readonly message?: string; readonly receipts?: readonly unknown[] }>
  stopDynamicTopology(input: Id | { readonly topologyId: Id; readonly actor?: 'model' | 'human' | 'user' | 'background-session'; readonly reason?: string }): { readonly ok: boolean; readonly receipts: readonly { readonly state: 'receive' | 'control-applied' | 'quiescent' | 'unsupported'; readonly reason?: string }[]; readonly drainPromise: Promise<{ readonly settled: boolean }> }
  getMountedTopology(topologyId: Id): { readonly topologyId: Id; readonly revision: number; readonly status: string } | undefined
  emitContinuousSourceEvent(sourceId: Id, payload: Readonly<Record<string, JsonValue>>, opts?: { readonly cursor?: string; readonly causationId?: Id; readonly nowMs?: number }): Promise<{ readonly ok: true; readonly triggeredTopologyIds: readonly Id[]; readonly skippedReasonByTopology: Readonly<Record<Id, string>> }>
  onTopologyLifecycle(listener: (ev: { readonly phase: 'mount' | 'amend' | 'stop' | 'run-completed'; readonly topologyId: Id; readonly runOutcome?: { readonly ok: boolean; readonly aborted: boolean; readonly executedNodes: readonly Id[]; readonly summary?: string; readonly handleIds?: readonly Id[]; readonly error?: string } }) => void): () => void

  // C. GlobalWorkspace, Artifacts, Commitments & Unique Expression Chain
  //    - setCircuitBreakerState({ gwUnavailable: true }) causes issueSpeechIntent() to return { ok: false, code: 'disposed', message: 'gw-unavailable: ...' }
  //    - validateSpeechIntent(intentRes.value, nowMs?) validates an issued SpeechIntent directly before dispatch
  //    - output-channels check getCircuitBreakerState().languageUnavailable before Language emission to fail closed without bypassing GW
  readonly workspace: GlobalWorkspacePublicView
  registerArtifactHandle(meta: ArtifactHandleMetadata, resolver?: (rep: ArtifactRepresentation) => Promise<ArtifactDereferenceResult> | ArtifactDereferenceResult, nowMs?: number): GuardResult<ArtifactHandleMetadata>
  readArtifactHandle(handleId: Id, representation?: ArtifactRepresentation, nowMs?: number, callerTrustDomain?: string): Promise<ArtifactDereferenceResult>
  adoptCommitment(input: { readonly commitmentId: Id; readonly summary: string; readonly evidenceIds?: readonly Id[]; readonly grantRef?: { readonly grantId: Id; readonly scope: readonly string[]; readonly revision: number; readonly expiresAt?: number | null } }): GuardResult<unknown>
  issueSpeechIntent(input: IssueSpeechIntentInput): GuardResult<{ readonly intentId: Id; readonly basedOnFrameRevision: number; readonly expiresAt: number }>
  validateSpeechIntent(intent: unknown, nowMs?: number): GuardResult<unknown>
  setCircuitBreakerState(patch: { readonly gwUnavailable?: boolean; readonly languageUnavailable?: boolean }): { readonly gwUnavailable: boolean; readonly languageUnavailable: boolean }
  getCircuitBreakerState(): { readonly gwUnavailable: boolean; readonly languageUnavailable: boolean }

  // D. Subsystem Authorities (reuse existing authorities — never build duplicate loops)
  readonly threadSubscriptions: { ensureThread(i: { readonly sourceId: Id; readonly externalThreadKey: string; readonly title?: string; readonly nowMs?: number }): unknown; subscribe(i: unknown): unknown; unsubscribe(id: Id): boolean; unsubscribeByCommitment(id: Id): number; ingestEvent(i: unknown): unknown; evaluateTwoLevelFilter(i: unknown): unknown; addSemanticWatchPolicy(i: unknown): unknown; handbackToGw(i: unknown): unknown }
  readonly behavioralContext: BehavioralContextEnginePublicApi
  readonly personaAuthority: { getSnapshot(): unknown; composeSystemPrefix(i?: unknown): unknown; setChannelOverride(ch: string, o: unknown): unknown; setInstanceOverride(id: Id, o: unknown): unknown; updateIdentity(i: unknown): unknown; updateBasePersona(i: unknown): unknown; setOverlayCue(i: unknown): unknown }
  readonly liveProjection: { projectLocalChange(i: unknown): unknown; registerTrustedChannel(i: unknown): unknown; disconnectTrustedChannel(id: Id): unknown; revokeTrustedChannel(id: Id): unknown; submitTrustedDirective(i: unknown): unknown; createDuplexTopologyCoordinator(i: unknown): unknown; bindCrossNetwork(i: unknown): unknown; publishCrossNetwork(i: unknown): unknown; syncCrossNetwork(i: unknown): unknown }
  readonly reflexDegraded: { triggerLocalReflex(i: unknown): unknown; syncContext(i: unknown): unknown; startGwDeliberation(i: unknown): unknown; submitSubjectDecisionOrSideEffect(i: unknown): unknown; setGwConnected(connected: boolean): unknown; isGwConnected(): boolean; reconnectAndReconcile(i?: unknown): unknown; getSnapshot(): unknown }
  readonly continuousSpeculative: { registerConcern(i: unknown): unknown; advanceConcern(i: unknown): unknown; recordStageFailure(i: unknown): unknown; evaluateIdleCycle(i: unknown): unknown; stopConcern(i: unknown): unknown; emergencyStopAll(i: unknown): unknown; startSpeculativeTask(i: unknown): unknown; attemptSpeculativeAction(i: unknown): unknown; adoptSpeculativeArtifact(i: unknown): unknown; discardSpeculative(i: unknown): unknown }
  readonly openProblems: { routerShards: unknown; workerChannels: unknown; monthlyArchive: unknown; decisionTraces: unknown; takeover: unknown; a2a: unknown; credentialProxy: unknown; executionTargets: unknown; externalState: unknown }
  readonly hostMemoryRuntime: { dispose(): Promise<void> }
  listSessionPools(): readonly { readonly poolId: string; readonly activeSlots: number; readonly maxSessions: number; readonly partitionCount: number; readonly swapCount: number; readonly staleCallbackRejections: number; readonly partitions: readonly { readonly partitionKey: string; readonly bindingKey: string; readonly generation: number; readonly activeSessionId: string | null; readonly provider: string | null; readonly inFlight: boolean }[] }[]
  controlSessionPool(poolId: string, cmd: { readonly action: 'pause' | 'resume' | 'steer' | 'hot-swap' | 'stop'; readonly partitionKey?: string; readonly guidance?: string; readonly reason?: 'context-bloat' | 'rate-limit-429' | 'stalled' | 'model-tier-switch' | 'manual'; readonly targetTier?: string; readonly targetProvider?: string }): Promise<{ readonly ok: boolean; readonly receipts: readonly { readonly state: 'receive' | 'control-applied' | 'quiescent' | 'unsupported'; readonly action: string; readonly timestampMs: number; readonly reason?: string }[]; readonly generation?: number; readonly sessionId?: string; readonly code?: string; readonly error?: string }>
  unarchiveDshSession(sessionId: string): Promise<{ readonly ok: boolean; readonly archived: boolean; readonly sessionId: string; readonly code?: string; readonly message?: string }>
  queryWatchdogDiagnostic(question?: string): { readonly ok: boolean; readonly summary: string; readonly affectedProbes: readonly unknown[] }
  disposeAll?(): void // Standalone createAmadeusCoreInstance() harness ONLY (NOT present on DSH Cordis ctx.amadeus)
}`,
  pluginSkeletonTs: `/* Minimal DSH Plugin Skeleton — Partition by Real Project State & Resources (Domain Adapters at Edges) */
export const name = 'amadeus-domain-adapter'
export const inject = ['amadeus']

export function apply(ctx: { readonly amadeus: any; effect(fn: () => () => void): void }) {
  const amadeus = ctx.amadeus
  const farExp = Date.now() + 86_400_000
  const envelopeSchema = {
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: {
      handleId: { type: 'string' as const, maxLength: 128 },
      stage: { type: 'string' as const, maxLength: 64 },
      status: { type: 'string' as const, maxLength: 64 },
      summary: { type: 'string' as const, maxLength: 1024 },
      correlationId: { type: 'string' as const, maxLength: 128 },
    },
  }

  const disposers = [
    amadeus.registerSource({
      sourceId: 'src.cap.domain.ingest',
      version: '1.0.0',
      eventType: 'amadeus.envelope',
      schema: envelopeSchema,
      delivery: { kind: 'event' as const },
      classification: 'local-text',
      maxPayloadBytes: 4096,
      expiresAt: farExp,
    }),
    amadeus.registerComponent(
      {
        category: 'input-channel',
        componentId: 'domain.ingest',
        version: '1.0.0',
        capabilityId: 'cap.domain.ingest',
        sourceId: 'src.cap.domain.ingest',
        maxInstances: 4,
        classifications: ['local-text'],
        inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema: envelopeSchema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
        outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema: envelopeSchema, classification: 'local-text', maxPayloadBytes: 4096 }],
        activations: ['finite', 'event-driven'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
        expiresAt: farExp,
      },
      async (inp: Readonly<Record<string, JsonValue>>) => {
        // Keep raw media/files off GW frame via registerArtifactHandle; pass only handleId + short summary!
        const ev = (inp.input && typeof inp.input === 'object' && !Array.isArray(inp.input) ? inp.input : {}) as Record<string, JsonValue>
        return { output: { handleId: String(ev.handleId || 'h-1'), stage: 'ingested', status: 'ok', summary: String(ev.summary || 'ok') } }
      },
    ),
  ]

  ctx.effect(() => () => {
    for (const off of disposers) off()
  })
}`,
  subsystems: Object.freeze([
    {
      id: 'threads-v5-filtering-v4',
      heading: 'Thread & Many-to-Many Subscriptions (V5) + Two-Level Filtering (V4)',
      bullets: [
        'Register threads via threadSubscriptions.ensureThread({ sourceId, externalThreadKey, title?, nowMs? }) and attach multiple subscribers with explicit modes (action vs context-only).',
        'Context-only subscribers NEVER trigger automated actions or mutate commitments; unsubscribing immediately stops routing.',
        'Two-level filtering (V4): deterministic Fast Path filters routine/duplicate/expired noise at 0 tokens; only threshold-crossing or prompted candidates enter Slow Path semantic evaluation.',
        'Keep cursor, sourceEventId, messageId, and idempotencyKey strictly separate; advance source cursor ONLY after GW admission succeeds.',
      ],
    },
    {
      id: 'grants-permissions-secrets',
      heading: 'Grants, Two-Tier DSH Native Permissions & Secret/Path Boundaries (R-5)',
      bullets: [
        'Five authorization layers evaluated independently: receive, influence situation, propose action, execute resource, disclose result.',
        'Two-tier DSH native permission gates: low-readonly / workspace-scoped actions run under preset; high-irreversible or out-of-scope operations enter waiting-approval (models NEVER self-approve).',
        'Untrusted external inputs MUST pass through quarantineUntrustedObservation() (role:data, canExecuteAsDirective:false, canMintPermissions:false).',
        'Raw credentials NEVER cross component edges or enter model context/logs; keep credentials inside local CredentialHandleProxy closures with output/error scrubbing and immediate revocation.',
      ],
    },
    {
      id: 'files-multimodal-handles',
      heading: 'Files & Multimodal Artifact Handles (Zero Raw Bytes in GW Frame)',
      bullets: [
        'Download: verify source permission, resolved real workspace fence, MIME/size/hash, and overwrite policy before registering a versioned ArtifactHandle; clean temporary files on cancel/failure.',
        'Upload: verify target audience disclosure policy and handle validity; read approved representation locally inside adapter and persist remote receipt (upload != message sent; unknown receipt requires reconciliation before retry).',
        'Handoff across components: pass handleId + version/digest + trustDomain + byteLength, NEVER raw binary blobs or absolute host paths. Dereferencing re-validates callerTrustDomain, expiry, and revocation.',
      ],
    },
    {
      id: 'behavioral-context-persona',
      heading: 'Behavioral Context, Inline & Spill, Chained Recall (V6) & Single Persona Authority',
      bullets: [
        'BehavioralContext is a derived view per role (gw / router / language / pipeline-llm) over GW state, ThreadSubscriptions, and Unified Memory — NEVER a second database.',
        'Physical 6-typing separates human-utterance, external-observation, self-action, self-expression, internal-control, and inference-candidate; internal-control is mechanically excluded from Language views.',
        'Inline & Spill (V6): inline high-relevance semantic units within budget, spill overflow behind trustDomain-checked expandSpilledRef handles, and index unique IDs via behavioralContext.indexReferenceNode() for multi-hop chainedRecall() surviving worker exit.',
        'PersonaAuthority provides one uncapped version-cached static prefix synced with PHASE-Tree (0 extra LLM calls); channel/instance style overrides can NEVER alter subjectIdentity, facts, permissions, audience, SpeechIntent, or redaction.',
      ],
    },
    {
      id: 'live-projection-trusted-duplex',
      heading: 'Live Local->GW Projection (P-1), Trusted Principal Channel (P-2) & Topology-Simulated Full-Duplex (P-3)',
      bullets: [
        'P-1 Fast Projection: producers tag structured changeKind (routine-local / state-transition / blocked / completed / anomaly / opportunity); routine stays local, critical enters GW immediately without waiting for GW LLM while measuring real localEventToGwMs (null when unmeasured).',
        'P-2 Trusted Principal Channel: identity comes strictly from mechanism proof (host-local session, timingSafeEqual signed token, verified channel account), NEVER from text claiming "I am the user". Owner directives enter GW with userEquivalent=true while preserving DSH two-tier approval gates (remote approval requires explicit host seam + same-principal 2FA, otherwise honestly returns unsupported).',
        'P-3 Topology-Simulated Full-Duplex: weave foreground conversation + background execution topologies with Thread subscriptions, P-1 projections, and SpeechIntent so speech continues during background work, mid-flight user steering cancels superseded work in one GW decision, critical results surface proactively, and trusted stop halts both sides — even without a native full-duplex model.',
      ],
    },
    {
      id: 'hot-amend-reflex-continuous-watchdog',
      heading: 'Hot-Amend (CAS), Immediate Reflex & Degraded Autonomy (G8), Continuous Behavior + Speculative (V7) + Watchdog (V11)',
      bullets: [
        'Hot-Amend: read live topology revision -> submit complete updated PlanIR with expectedRevision to amendDynamicTopology -> 8-check compile -> drain ONLY affected nodes to quiescent while keeping untouched branches continuous.',
        'G8 Three Timescales & Degraded Mode: local-reflex executes synchronously without ever awaiting slow gw-deliberation (real measured p50/p95, null before sampling); late slow deliberations validate generation, frameRevision, evidence, and grants before applying; on GW disconnect, allow ONLY declared safe local capabilities, suspend ALL new commitments/expressions/side-effects, and on reconnect reconcile local evidence while dropping ALL stale degraded speech/actions (replayedStaleAttempts===0).',
        'G9 Continuous Behavior & V7 Speculative Execution: 6 decisions (continue / switch-approach / revise-goal / wait-condition / wrap-up / request-human), 0-token idle wait, anti-repeat failure wall, restart re-adoption, permanent cancellation tombstones, and budgeted speculative tasks strictly forbidding external sends/mutations until explicit GW adoption.',
        'G9 V11 Watchdog Progress Semantics: detect spinning-no-progress (repeated stateSignature + 0 new evidence on alive workers) and goal-drifted workers independently of process liveness; isolate recovery budgets per commitmentId; never report recovered without verified progress; answer maintainer queries via sanitized queryWatchdogDiagnostic().',
      ],
    },
    {
      id: 'swappable-session-pool-and-lifecycle',
      heading: 'Swappable Multi-Session Pool (cap.dsh.session-pool) & Session Retention Lifecycle',
      bullets: [
        'When to choose cap.dsh.session-node vs cap.dsh.session-pool: use single-slot cap.dsh.session-node for short one-off tasks or an explicit pinned user session; use cap.dsh.session-pool (category: processing, maxInstances: 8) for continuous topologies, long-horizon work prone to context bloat, multi-partition fan-out (1..N bounded slots with per-partitionKey stickiness), HTTP 429 provider failover via ProviderTrafficShaper, silent-stall recovery, or mid-run model-tier hot-swaps.',
        'Separated State & HandoffPacket: treat each backend session as an ephemeral compute slot while keeping authoritative task state outside the session in a bounded, redacted HandoffPacket (bindingKey, generation, partitionKey?, commitmentId?, goalSummary, verifiedFacts[], artifactRefs[], cursor?, committedSideEffectKeys[], unknownSideEffectKeys[], blockers[], createdAt). Secret flags (secret:true), credential keys, and bearer/API tokens are mechanically rejected.',
        'Monotonic Generation Fencing & Zero Blind Replay: every hot-swap atomically increments generation on the stable logical bindingKey in SessionBindingRegistry (never stacked -v2-v2 suffixes) and rotates leaseId; late callbacks from evicted slots fail mechanically with stale-generation-rejected. Any unknownSideEffectKeys require SideEffectReconciler verification before swap resume (or honestly halt with reconciliation-required — zero blind replay).',
        'Pool Governance & Dual Circuit Breakers: pool sessions NEVER speak directly to the user (expression flows strictly GW -> SpeechIntent -> Language; Language outage leaves background pool work running with 0 direct user speech); GW outage fails closed and refuses new commitments/side-effects. Control via controlSessionPool(poolId, { action: pause|resume|steer|hot-swap|stop }) returning strict 4-state receipts (receive/control-applied/quiescent/unsupported).',
        'Session Lifecycle & Retention Rules: completed Amadeus-spawned work sessions remain ACTIVE by default during a configurable idle grace window (ephemeralArchiveIdleGraceMs, default 30 minutes) and are NEVER instantly archived on completion unless explicitly marked archiveAfterIdleMs: 0 for one-off pure read-only probes. Sessions linked to active AdoptedCommitments, ThreadSubscriptions, active cap.dsh.session-pool slots, or pending approvals/questions are mechanically protected from auto-archiving. Reading historically archived sessions uses read-only sessionQuery/inspect without failure, and resuming/dispatching follow-up work to an archived session automatically calls unarchiveDshSession(sessionId) first.',
      ],
    },
  ]),
  selfVerificationChecklist: Object.freeze([
    '1. Type & Static Compile Gate: PlanIR passes all 8 static compile checks (existence, acyclic DAG <= 8 nodes, schema containment, bounds, budget, grant, secret:true prohibition, freshness) and strict TypeScript typecheck.',
    '2. Positive End-to-End Flow: Emit a real event on an input-channel source and verify outputs across processing -> output-channel with intact correlationId/causationId and bounded GW frame.',
    '3. Permission, Secret & Audience Boundaries: Verify cross-trustDomain ArtifactHandle/Memory read denial, secret:true / credential rejection across edges, and untrusted prompt-injection quarantine.',
    '4. Expression Chain & Circuit Breaker: Verify output expressions require a valid GW-adopted SpeechIntent; flip GW/Language circuit breaker and verify zero unauthorized bypass.',
    '5. Fault Injection & Recovery: Inject a component fault or disconnect; verify downstream receives zero corrupt output and normal operation resumes after fault clears or reconnect reconciles.',
    '6. CAS Hot-Amend & Clean Drain: Perform CAS amendDynamicTopology with expectedRevision, then call stopDynamicTopology and verify real quiescent receipt with zero leaked timers/listeners/subprocesses.',
  ]),
})

export function computeCanonicalContractSha256(spec = CANONICAL_SKILL_SPEC) {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex')
}

export function renderPortableSkillMarkdown(spec = CANONICAL_SKILL_SPEC) {
  const sha = computeCanonicalContractSha256(spec)
  const lines = [
    '---',
    'name: amadeus-architecture-portable',
    'description: Completely self-contained single-file portable guide to design, compile, mount, govern, hot-amend, and verify Amadeus v2 components and activity networks on DeepSeek Harness without needing any external repository files.',
    `specVersion: "${spec.specVersion}"`,
    '---',
    '',
    `# ${spec.title}`,
    '',
    `<!-- CANONICAL_CONTRACT_SHA256: ${sha} -->`,
    `<!-- DISTRIBUTION_FORM: portable-single-file | REQUIRED_EXTERNAL_REFERENCES: 0 -->`,
    '',
    '> **Self-Contained Guarantee**: Everything required to build, type-check, assemble, guard, operate, and verify an Amadeus v2 domain plugin or continuous activity network is inline below inside collapsible sections. No external local files are required.',
    '',
    '## 1. Core Methodology & Five Reusable Core Authorities (Zero Extra Main Loops)',
    '',
    spec.methodology.summary,
    '',
    '| Reusable Capability | Existing Core Authority (Reuse — Do NOT Create Another Loop) | Operational Rule |',
    '|---|---|---|',
    ...spec.methodology.fiveReusableAuthorities.map(
      (a) => `| **${a.name}** | \`${a.authority}\` | ${a.rule} |`,
    ),
    '',
    '## 2. Non-Negotiable Architecture Contracts (D1–D5, R-1–R-6, EAW-1)',
    '',
    '<details>',
    '<summary>Expand: Complete Iron Laws (D1–D5, R-1–R-6, EAW-1)</summary>',
    '',
    ...spec.ironLaws.map((law) => `- ${law}`),
    '',
    '</details>',
    '',
    '## 3. Canonical Inline TypeScript Contracts',
    '',
    '<details>',
    '<summary>Expand: ComponentDecl, PlanIRProposalInput, ArtifactHandleMetadata & IssueSpeechIntentInput</summary>',
    '',
    '```ts',
    spec.inlineTypesTs,
    '```',
    '',
    '</details>',
    '',
    '## 4. Public Host Service API (`ctx.amadeus`)',
    '',
    '<details>',
    '<summary>Expand: Verified Public ctx.amadeus Methods (Exact Sync vs Async Signatures)</summary>',
    '',
    '```ts',
    spec.publicHostApiTs,
    '```',
    '',
    '</details>',
    '',
    '## 5. Minimal DSH Plugin & 3-Category Component Skeleton',
    '',
    '<details>',
    '<summary>Expand: Ready-to-Adapt Plugin Skeleton (State/Resource Partitioned)</summary>',
    '',
    '```ts',
    spec.pluginSkeletonTs,
    '```',
    '',
    '</details>',
    '',
    '## 6. Runtime Subsystems Reference (Subscriptions, Permissions, Handles, Context, Duplex, Reflex, Continuous & Watchdog)',
    '',
  ]

  for (const sub of spec.subsystems) {
    lines.push(
      '<details>',
      `<summary>Expand: ${sub.heading}</summary>`,
      '',
      ...sub.bullets.map((b) => `- ${b}`),
      '',
      '</details>',
      '',
    )
  }

  lines.push(
    '## 7. Mandatory Self-Verification Checklist',
    '',
    '<details>',
    '<summary>Expand: 6-Gate Self-Verification Checklist (Positive, Boundary, Circuit-Breaker, Fault, Drain)</summary>',
    '',
    ...spec.selfVerificationChecklist.map((c) => `- ${c}`),
    '',
    '</details>',
    '',
  )

  return lines.join('\n')
}

export function renderLocalCanonicalReferenceMarkdown(spec = CANONICAL_SKILL_SPEC) {
  const sha = computeCanonicalContractSha256(spec)
  const lines = [
    '# Amadeus v2 Canonical Contracts Reference (Generated From Single Source)',
    '',
    `<!-- CANONICAL_CONTRACT_SHA256: ${sha} -->`,
    `<!-- DISTRIBUTION_FORM: local-progressive-reference -->`,
    '',
    '> Auto-generated from the exact same canonical specification as the single-file portable guide. Do not edit manually; regenerate via the canonical skill generator script.',
    '',
    '## Core Methodology & Five Reusable Authorities',
    '',
    spec.methodology.summary,
    '',
    ...spec.methodology.fiveReusableAuthorities.map((a) => `- **${a.name}** (\`${a.authority}\`): ${a.rule}`),
    '',
    '## Iron Laws (D1–D5, R-1–R-6, EAW-1)',
    '',
    ...spec.ironLaws.map((law) => `- ${law}`),
    '',
    '## Subsystems & Runtime Rules',
    '',
  ]
  for (const sub of spec.subsystems) {
    lines.push(`### ${sub.heading}`, '', ...sub.bullets.map((b) => `- ${b}`), '')
  }
  lines.push(
    '## Public Host API Summary',
    '',
    '```ts',
    spec.publicHostApiTs,
    '```',
    '',
    '## Self-Verification Checklist',
    '',
    ...spec.selfVerificationChecklist.map((c) => `- ${c}`),
    '',
  )
  return lines.join('\n')
}

export function generatePortableSkillArtifacts(repoRoot = DEFAULT_REPO_ROOT) {
  const root = resolve(repoRoot)
  const sha = computeCanonicalContractSha256(CANONICAL_SKILL_SPEC)
  const portableMd = renderPortableSkillMarkdown(CANONICAL_SKILL_SPEC)
  const localRefMd = renderLocalCanonicalReferenceMarkdown(CANONICAL_SKILL_SPEC)

  const portableDocPath = join(root, 'docs', 'AMADEUS-PORTABLE-SKILL.md')
  const portableBundlePath = join(root, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'PORTABLE-SKILL.md')
  const localRefPath = join(
    root,
    'bundles',
    'amadeus',
    'skills',
    'amadeus-architecture',
    'references',
    'canonical-contracts-v2.md',
  )

  for (const p of [portableDocPath, portableBundlePath, localRefPath]) {
    mkdirSync(dirname(p), { recursive: true })
  }
  writeFileSync(portableDocPath, portableMd, 'utf8')
  writeFileSync(portableBundlePath, portableMd, 'utf8')
  writeFileSync(localRefPath, localRefMd, 'utf8')

  return {
    canonicalSha256: sha,
    portableDocPath,
    portableBundlePath,
    localRefPath,
    portableBytes: Buffer.byteLength(portableMd, 'utf8'),
    localRefBytes: Buffer.byteLength(localRefMd, 'utf8'),
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isCli) {
  const out = generatePortableSkillArtifacts(DEFAULT_REPO_ROOT)
  console.log(
    `generate-portable-amadeus-skill: sha=${out.canonicalSha256.slice(0, 12)} portable=${out.portableBytes}B localRef=${out.localRefBytes}B`,
  )
}
