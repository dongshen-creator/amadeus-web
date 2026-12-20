# Amadeus v2 Canonical Contracts Reference (Generated From Single Source)

> 包内阅读注记：下面对 API 的名称/参数/行为是构筑资产，不是本机安装清单或验收证明。此处保留摘要；独立说明见 [包首页](../../../从这里开始.md) 与 [构建路线](../../../文档/01-构建路线与边界.md)。部分样例字段名或断言已经落后于控制面或纯编译器，不能用本页示例直接运行/提交。

<!-- CANONICAL_CONTRACT_SHA256: dd02ec2e1f99caa7e8349524995a121024452533ea80a132ae22737d2bd17169 -->
<!-- DISTRIBUTION_FORM: local-progressive-reference -->

> Auto-generated from the exact same canonical specification as the single-file portable guide. Do not edit manually; regenerate via the canonical skill generator script.

## Core Methodology & Five Reusable Authorities

Build governed activity networks on DeepSeek Harness (DSH) using 5 primitives: Component, Instance, Edge, Network, and GW (Global Workspace). Partition components by REAL project state and resources (never hardcode one-off user task steps). Keep domain adapters strictly at edges and universal laws in core. Never build a second model loop, session store, or component registry.

- **Model Selection & Resource Budget** (`ProviderTrafficShaper + authorizedModelPool + Elastic Attention Window (EAW-1)`): Reuse host model pool and priority traffic shaping (interactive-human > recovery > background); never spin up an extra autonomous model polling loop.
- **Realtime Collaboration Protocol** (`MessageEnvelope + TemporalFoldedPacket + ThreadSubscriptionEngine (V5) + Cross-Network Broker`): Communicate asynchronously with wall-clock observedAt, monotonic deltaMs, expiresAt, seq, and folded summaries + ArtifactHandle expandRef.
- **Controlled Async ReAct** (`DSH Native Sessions (amadeus-worker / standard preset) + DshWorkBridge + RouterTriggerBatcher (V3)`): Delegate heavy shell/file/CUA/MCP execution to isolated worker sessions; waiting-external/waiting-approval releases slots with zero model polling.
- **Constrained Local Autonomy** (`ReflexAndDegradedRuntime (G8) + DeclarativeAutonomousPolicy`): Keep local-reflex synchronous and never blocked by slow GW deliberation; when GW disconnects, allow only declared safe local capabilities and suspend all new commitments, expressions, and external side effects.
- **Continuous Responsibility Attachment** (`GlobalWorkspace AdoptedCommitment + ContinuousAndSpeculativeRuntime (G9) + RuntimeWatchdog (V11)`): Attach long-horizon work to GW AdoptedCommitments decoupled from individual sessions; enforce 0-token idle wait, anti-repeat failure walls, speculative zero-external-side-effect guards, and substantive progress Watchdog probes.

## Iron Laws (D1–D5, R-1–R-6, EAW-1)

- D1 (Single Subject Truth): GW (GlobalWorkspace) is the sole writer of subject state, AdoptedCommitments, and SpeechIntent decisions. Routers, workers, and planners only submit proposals/receipts or execute adopted decisions.
- D2 (Mechanical Data-Purpose Isolation): Strictly separate internal-record, human-expression, and external-action by controlled boundary typing. Internal records, reminders, and router monologues NEVER enter chat bubbles, TTS, or role:user.
- D3/D4 (Unique Expression Chain & Physical Control Typing): Every human-facing utterance requires a GW-adopted SpeechIntent validated before commit; distinguish language-composed, dispatch-accepted, dispatch-confirmed, playback-progress, and dispatch-unknown. Never embed in-band text control tags in prose.
- D5 (DSH Public Seams Only): Interact with DSH strictly via public Cordis services (ctx.amadeus, ctx.tools, ctx.mcpManager, ctx.agents, ctx.agentPresets, ctx.skills, ctx.sidebarRightTabs). Never mutate or break DSH native session UI.
- R-1 (Bidirectional Receipts): Separate receive, control-applied, and quiescent receipts; busy returns deferred/busy; missing capabilities return unsupported; zero fake ok.
- R-2 + EAW-1 (Elastic Attention Window): Bounded configurable softTargetBytes / burstMaxBytes / hardCeilingBytes with unified transactional lifecycle reclamation and decoupled per-audience projections (GW/Language/Router/Worker).
- R-3 (Envelope Provenance & Freshness): Carry protocolVersion, messageId, correlationId, causationId, principalId, generation, observedAt, monotonic deltaMs, expiresAt; separate fact / user / tool / inference; stale generation/revision cannot overwrite newer state.
- R-4 (Bounded Execution): Single-round DAG (nodes <= 8, fan-out <= 8, queue <= 32, concurrency <= 4, inter-round loopBack 1..5); waiting states release execution slots; CAS amendments + real cancelAndDrain to quiescent with zero leaked listeners or child processes.
- R-5 (Mechanical Safety First): DSH two-tier native permission gates (models NEVER self-approve), secret:true prohibited across every edge/frame/log, workspace path fencing, untrusted data-not-instruction quarantine, and instant emergency stop.
- R-6 (Faithful Core & Verification): Zero domain/task names inside core; mocks or registered ports alone never count as verification; verify positive flow, negative refusal, circuit-breaker, fault recovery, and quiescent drain.

## Subsystems & Runtime Rules

### Thread & Many-to-Many Subscriptions (V5) + Two-Level Filtering (V4)

- Register threads via threadSubscriptions.ensureThread({ sourceId, externalThreadKey, title?, nowMs? }) and attach multiple subscribers with explicit modes (action vs context-only).
- Context-only subscribers NEVER trigger automated actions or mutate commitments; unsubscribing immediately stops routing.
- Two-level filtering (V4): deterministic Fast Path filters routine/duplicate/expired noise at 0 tokens; only threshold-crossing or prompted candidates enter Slow Path semantic evaluation.
- Keep cursor, sourceEventId, messageId, and idempotencyKey strictly separate; advance source cursor ONLY after GW admission succeeds.

### Grants, Two-Tier DSH Native Permissions & Secret/Path Boundaries (R-5)

- Five authorization layers evaluated independently: receive, influence situation, propose action, execute resource, disclose result.
- Two-tier DSH native permission gates: low-readonly / workspace-scoped actions run under preset; high-irreversible or out-of-scope operations enter waiting-approval (models NEVER self-approve).
- Untrusted external inputs MUST pass through quarantineUntrustedObservation() (role:data, canExecuteAsDirective:false, canMintPermissions:false).
- Raw credentials NEVER cross component edges or enter model context/logs; keep credentials inside local CredentialHandleProxy closures with output/error scrubbing and immediate revocation.

### Files & Multimodal Artifact Handles (Zero Raw Bytes in GW Frame)

- Download: verify source permission, resolved real workspace fence, MIME/size/hash, and overwrite policy before registering a versioned ArtifactHandle; clean temporary files on cancel/failure.
- Upload: verify target audience disclosure policy and handle validity; read approved representation locally inside adapter and persist remote receipt (upload != message sent; unknown receipt requires reconciliation before retry).
- Handoff across components: pass handleId + version/digest + trustDomain + byteLength, NEVER raw binary blobs or absolute host paths. Dereferencing re-validates callerTrustDomain, expiry, and revocation.

### Behavioral Context, Inline & Spill, Chained Recall (V6) & Single Persona Authority

- BehavioralContext is a derived view per role (gw / router / language / pipeline-llm) over GW state, ThreadSubscriptions, and Unified Memory — NEVER a second database.
- Physical 6-typing separates human-utterance, external-observation, self-action, self-expression, internal-control, and inference-candidate; internal-control is mechanically excluded from Language views.
- Inline & Spill (V6): inline high-relevance semantic units within budget, spill overflow behind trustDomain-checked expandSpilledRef handles, and index unique IDs via behavioralContext.indexReferenceNode() for multi-hop chainedRecall() surviving worker exit.
- PersonaAuthority provides one uncapped version-cached static prefix synced with PHASE-Tree (0 extra LLM calls); channel/instance style overrides can NEVER alter subjectIdentity, facts, permissions, audience, SpeechIntent, or redaction.

### Live Local->GW Projection (P-1), Trusted Principal Channel (P-2) & Topology-Simulated Full-Duplex (P-3)

- P-1 Fast Projection: producers tag structured changeKind (routine-local / state-transition / blocked / completed / anomaly / opportunity); routine stays local, critical enters GW immediately without waiting for GW LLM while measuring real localEventToGwMs (null when unmeasured).
- P-2 Trusted Principal Channel: identity comes strictly from mechanism proof (host-local session, timingSafeEqual signed token, verified channel account), NEVER from text claiming "I am the user". Owner directives enter GW with userEquivalent=true while preserving DSH two-tier approval gates (remote approval requires explicit host seam + same-principal 2FA, otherwise honestly returns unsupported).
- P-3 Topology-Simulated Full-Duplex: weave foreground conversation + background execution topologies with Thread subscriptions, P-1 projections, and SpeechIntent so speech continues during background work, mid-flight user steering cancels superseded work in one GW decision, critical results surface proactively, and trusted stop halts both sides — even without a native full-duplex model.

### Hot-Amend (CAS), Immediate Reflex & Degraded Autonomy (G8), Continuous Behavior + Speculative (V7) + Watchdog (V11)

- Hot-Amend: read live topology revision -> submit complete updated PlanIR with expectedRevision to amendDynamicTopology -> 8-check compile -> drain ONLY affected nodes to quiescent while keeping untouched branches continuous.
- G8 Three Timescales & Degraded Mode: local-reflex executes synchronously without ever awaiting slow gw-deliberation (real measured p50/p95, null before sampling); late slow deliberations validate generation, frameRevision, evidence, and grants before applying; on GW disconnect, allow ONLY declared safe local capabilities, suspend ALL new commitments/expressions/side-effects, and on reconnect reconcile local evidence while dropping ALL stale degraded speech/actions (replayedStaleAttempts===0).
- G9 Continuous Behavior & V7 Speculative Execution: 6 decisions (continue / switch-approach / revise-goal / wait-condition / wrap-up / request-human), 0-token idle wait, anti-repeat failure wall, restart re-adoption, permanent cancellation tombstones, and budgeted speculative tasks strictly forbidding external sends/mutations until explicit GW adoption.
- G9 V11 Watchdog Progress Semantics: detect spinning-no-progress (repeated stateSignature + 0 new evidence on alive workers) and goal-drifted workers independently of process liveness; isolate recovery budgets per commitmentId; never report recovered without verified progress; answer maintainer queries via sanitized queryWatchdogDiagnostic().

## Public Host API Summary

```ts
/* Bootstrapping, Exported Helpers & Public ctx.amadeus Host Service API */
// 1. In a DSH Plugin: declare `export const inject = ['amadeus']` and read `ctx.amadeus`.
// 2. In Standalone/Vitest Harness: import `Context` from '@deepseek-ai/cordis' and import
//    `createAmadeusCoreInstance`, `quarantineUntrustedObservation`, plus canonical types
//    from the Amadeus orchestration module barrel:
//      const root = new Context()
//      const core = createAmadeusCoreInstance(root, {
//        principalId: 'owner-id',
//        personaId: 'amadeus',
//        memoryDbPath?: string,
//        memoryAssetDir?: string,
//        durableExecutionPath?: string,
//      })
//    Ordered teardown in `finally`:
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
  queryWatchdogDiagnostic(question?: string): { readonly ok: boolean; readonly summary: string; readonly affectedProbes: readonly unknown[] }
  disposeAll?(): void // Standalone createAmadeusCoreInstance() harness ONLY (NOT present on DSH Cordis ctx.amadeus)
}
```

## Self-Verification Checklist

- 1. Type & Static Compile Gate: PlanIR passes all 8 static compile checks (existence, acyclic DAG <= 8 nodes, schema containment, bounds, budget, grant, secret:true prohibition, freshness) and strict TypeScript typecheck.
- 2. Positive End-to-End Flow: Emit a real event on an input-channel source and verify outputs across processing -> output-channel with intact correlationId/causationId and bounded GW frame.
- 3. Permission, Secret & Audience Boundaries: Verify cross-trustDomain ArtifactHandle/Memory read denial, secret:true / credential rejection across edges, and untrusted prompt-injection quarantine.
- 4. Expression Chain & Circuit Breaker: Verify output expressions require a valid GW-adopted SpeechIntent; flip GW/Language circuit breaker and verify zero unauthorized bypass.
- 5. Fault Injection & Recovery: Inject a component fault or disconnect; verify downstream receives zero corrupt output and normal operation resumes after fault clears or reconnect reconciles.
- 6. CAS Hot-Amend & Clean Drain: Perform CAS amendDynamicTopology with expectedRevision, then call stopDynamicTopology and verify real quiescent receipt with zero leaked timers/listeners/subprocesses.
