/* Thin DeepSeek Harness Cordis Host Service delegating 100% of orchestration state to the unified core factory in core-plugin.ts. */
import { Service, type Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {
  CompileCatalog,
  ComponentDecl,
  GrantSnapshot,
  Id,
  JsonValue,
  OrchestrationLimits,
  SourceDecl,
} from './ir.ts'
import { ORCHESTRATION_DEFAULT_LIMITS, type ElasticAttentionWindowConfig } from './limits.ts'
import type { ControlReceipt, GuardResult } from './envelope.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { MediaEdge, MediaEdgeOptions, MediaOverflowPolicy, NegotiatedChannelSummary, NegotiatedPortChannel } from './media-edge.ts'
import type { RunState } from './reducer.ts'
import type { AssembleResult, TaskConstraints } from './assembler.ts'
import type {
  MechanicalSafetyDecision,
  MechanicalSafetyInput,
  RouteDecision,
  RouteGateInput,
  SemanticBargeInDecision,
  SemanticBargeInInput,
  SessionStrategyDecision,
  SessionStrategyInput,
} from './route-gate.ts'
import type {
  AmendTopologyOutcome,
  DynamicGoalSynthesisInput,
  MountedTopology,
  MountTopologyOutcome,
  SavedTopologyTemplate,
  SettleDrainOutcome,
  UnmountTopologyOutcome,
} from './topology-runtime.ts'
import type {
  ControlFrameKind,
  SelfPipelineSnapshot,
  SelfSituationInput,
} from './self-pipeline.ts'
import type {
  ControlPlaneEvaluateOptions,
  ControlPlaneEvent,
  ControlPlaneOutcome,
} from './control-plane.ts'
import type {
  AsyncReactEngine,
  AsyncReactEngineOptions,
} from './async-react.ts'
import type {
  ActivityCheckpoint,
  CancelDshTaskResult,
  DispatchDshTaskInput,
  DshConcurrencyStatus,
  DshPermissionCatalogView,
  DshSearchHit,
  DshServiceAvailability,
  DshSessionPermissionState,
  DshSessionSummary,
  DshSessionTailResult,
  DshTaskRecord,
  DshWorkspaceSummary,
  EffectiveCrossSessionPermission,
  ListDshSessionsOptions,
  LiveActivityRecord,
  LiveSessionProbeResult,
  PendingNativeApproval,
  ResolveCheckpointInput,
  ResolveCheckpointResult,
  ResolveCrossSessionPermissionInput,
  ResolveNativeApprovalInput,
  ResolveNativeApprovalResult,
  ReviseIntentInput,
  SessionTimelineView,
  SharedWorkspaceFactInput,
  SharedWorkspaceSnapshot,
  SteerDshTaskInput,
} from './dsh-work-bridge.ts'
import {
  createAmadeusCoreInstance,
  type AudienceGrantInput,
  type ComponentRegistrationHooks,
  type ExecuteMountedTopologyOptions,
  type RuntimeHandleMetrics,
  type ModulatePolicyInput,
  type ModulatePolicyOutcome,
} from './core-plugin.ts'
import type {
  AmadeusNode,
  AmadeusNodeControlCommand,
  AmadeusNodeControlResult,
  AmadeusNodeInspectQuery,
  AmadeusNodeInspectResult,
  AmadeusNodeSummary,
  SalienceIgnitionSignal,
  StandardChannelKind,
} from './amadeus-node.ts'
import type { WorkspaceFileViewportNodeOptions } from './viewport-nodes.ts'
import type {
  VocalInterruptionInput,
  VocalPlaybackCursorInput,
  VocalProprioceptionResult,
  VocalProprioceptionSnapshot,
} from './vocal-proprioception.ts'
import type {
  AddPromptedTargetInput,
  MainBrainEvaluator,
  PromptedSalienceTarget,
  SpatiotemporalEvaluationResult,
  SpatiotemporalIgnitionEvent,
  SpatiotemporalObservationInput,
  SpatiotemporalSalienceMetrics,
} from './spatiotemporal-salience.ts'
import type {
  AutonomousRouteDecision,
  AutonomousRouteInput,
  CreateInteractiveStrategyNodeOptions,
  CreateMcpChannelFeedNodeOptions,
} from './heterogeneous-nodes.ts'
import type { EventPipelineEntry, EventPipelineOptions, EventPipelineReplayResult } from './event-pipeline.ts'
import type { WatchdogHealthSnapshot, WatchdogProbeDefinition } from './watchdog.ts'
import type {
  NativeAgentsService,
  NativeRouterAgent,
  NativeRouterAgentOptions,
  StandingIntentionStore,
  StandingIntentionStoreOptions,
} from './native-router-agent.ts'
import type {
  DurableBootReconcileOptions,
  DurableBootReconcileResult,
  DurableExecutionStore,
  DurableExecutionStoreOptions,
  DurableOutboxDeliverOutcome,
  DurableOutboxDrainResult,
  DurableWorkRecord,
  StoredOutboxItem,
} from './durable-execution-store.ts'
import type {
  AuthorizedModelRef,
  ExecuteWithRecoveryOptions,
  ExecuteWithRecoveryResult,
  SessionRecoveryController,
  SessionRecoveryControllerOptions,
  SessionRecoveryHealthSnapshot,
  SessionRetryEvent,
} from './session-recovery.ts'
import type {
  EventCoalescingBatcher,
  EventCoalescingBatcherOptions,
  LlmTrafficWindowSnapshot,
  ProviderTrafficShaper,
  TrafficOutcomeInput,
  TrafficScheduleOptions,
} from './traffic-shaper.ts'
import type {
  DisplayCompletionReport,
  DisplayCompletionReportInput,
  DisplayControlAction,
  DisplayControlResult,
  DisplayCuaWorkerInput,
  DisplayViewModel,
} from './display-kernel.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    amadeus: AmadeusOrchestrationService
  }
}

export const AmadeusHostConfig = Schema.object({
  principalId: Schema.string().default('local-user'),
  personaId: Schema.string().default('amadeus'),
  maxConcurrent: Schema.natural().default(ORCHESTRATION_DEFAULT_LIMITS.maxConcurrent),
  managedRouterPresetByPatch: Schema.boolean().default(false),
  durableExecutionPath: Schema.string().default(''),
  memoryDbPath: Schema.string().default(''),
  memoryAssetDir: Schema.string().default(''),
  curatedMcpEnabled: Schema.boolean().default(true),
  curatedMcpToolPrefix: Schema.string().default('mcp__wife__'),
  autoImportFromWife: Schema.boolean().default(true),
  wifeFallbackDir: Schema.string().default(''),
})

export type AmadeusHostConfigType = ReturnType<typeof AmadeusHostConfig> & {
  readonly attentionWindow?: Partial<ElasticAttentionWindowConfig>
  readonly limits?: Partial<OrchestrationLimits>
}

export interface ComponentExecutionContext {
  readonly runId: Id
  readonly nodeId: Id
  readonly attemptId: Id
  readonly generation: number
  readonly principalId: Id
  readonly signal: AbortSignal
  readonly workspace: GlobalWorkspace
  readonly service: AmadeusOrchestrationService
  readonly runtimeContext?: Readonly<Record<string, unknown>>
  readonly nodeConfig?: Readonly<Record<string, JsonValue>>
  readonly nodeTargetBinding?: Readonly<Record<string, JsonValue>>
  readonly topologyId?: Id
  readonly causationId?: Id
}

export type ComponentHandler = (
  inputs: Readonly<Record<string, JsonValue>>,
  exec: ComponentExecutionContext,
) => Promise<Readonly<Record<string, JsonValue>>> | Readonly<Record<string, JsonValue>>

export interface ExecuteGoalOptions {
  readonly runId: Id
  readonly lineageId: Id
  readonly grants: GrantSnapshot
  readonly classificationIds: readonly Id[]
  readonly nowMs: number
  readonly initialInputs?: Readonly<Record<string, JsonValue>>
  readonly limits?: Partial<OrchestrationLimits>
}

export interface ExecuteGoalOutcome {
  readonly assembled: AssembleResult
  readonly runState?: RunState
  readonly outputs?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
  readonly error?: string
}

export interface BoundedModelImageInput {
  readonly attachment?: Record<string, unknown>
  readonly dataBase64?: string
  readonly imageBuffer?: Uint8Array
  readonly mimeType?: string
  readonly name?: string
  readonly label?: string
  readonly observedAt?: number
  readonly deltaMs?: number
}

export interface BoundedModelRequest {
  readonly provider: string
  readonly model: string
  readonly system?: string
  readonly userText: string
  readonly messages?: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
  readonly images?: readonly BoundedModelImageInput[]
  readonly maxTokens?: number
  readonly signal?: AbortSignal
}

export interface DshDiscoveredModel {
  readonly provider: string
  readonly providerName: string
  readonly model: string
  readonly modelName: string
  readonly supportsImage: boolean
  readonly inputModalities?: readonly string[]
  readonly contextWindow?: number
  readonly reasoningEfforts?: readonly string[]
}

export interface BoundedModelResponse {
  readonly text: string
  readonly interrupted: boolean
}

/** DeepSeek Harness Cordis Host Service backed by the single core factory (core-plugin.ts). */
export default class AmadeusOrchestrationService extends Service {
  static readonly Config = AmadeusHostConfig

  readonly principalId: Id
  readonly personaId: Id
  readonly workspace: GlobalWorkspace

  private readonly core: ReturnType<typeof createAmadeusCoreInstance>

  constructor(ctx: Context, config?: Partial<AmadeusHostConfigType>) {
    super(ctx, 'amadeus')
    this.core = createAmadeusCoreInstance(ctx, config)
    this.principalId = this.core.principalId
    this.personaId = this.core.personaId
    this.workspace = this.core.workspace
    ctx.effect(() => () => {
      this.core.disposeAll()
    })
  }

  currentGeneration(): number {
    return this.core.currentGeneration()
  }

  advanceGeneration(nowMs?: number): number {
    return this.core.advanceGeneration(nowMs)
  }

  registerComponent(decl: ComponentDecl, handler: ComponentHandler, hooks?: ComponentRegistrationHooks): () => void {
    return this.core.registerComponent(decl, handler, hooks)
  }

  modulateComponentPolicy(input: ModulatePolicyInput): ModulatePolicyOutcome {
    return this.core.modulateComponentPolicy(input)
  }

  buildGrantsForAudience(input: AudienceGrantInput): GrantSnapshot {
    return this.core.buildGrantsForAudience(input)
  }

  registerSource(decl: SourceDecl): () => void {
    return this.core.registerSource(decl)
  }

  createEdge<TPayload = unknown>(options: Omit<MediaEdgeOptions, 'principalId'>): MediaEdge<TPayload> {
    return this.core.createEdge(options)
  }

  acquireEdge<TPayload = unknown>(
    options: Omit<MediaEdgeOptions, 'principalId'>,
  ): { readonly edge: MediaEdge<TPayload>; readonly release: () => void } {
    return this.core.acquireEdge(options)
  }

  getEdge<TPayload = unknown>(edgeId: Id): MediaEdge<TPayload> | undefined {
    return this.core.getEdge(edgeId)
  }

  negotiatePortChannel<TPayload = unknown>(options: {
    readonly channelId: Id
    readonly fromComponentId: Id
    readonly fromPortName: Id
    readonly fromInstanceId?: Id
    readonly toComponentId: Id
    readonly toPortName: Id
    readonly toInstanceId?: Id
    readonly maxQueue?: number
    readonly overflowPolicy?: MediaOverflowPolicy
  }): GuardResult<NegotiatedPortChannel<TPayload>> {
    return this.core.negotiatePortChannel<TPayload>(options)
  }

  listNegotiatedChannels(): readonly NegotiatedChannelSummary[] {
    return this.core.listNegotiatedChannels()
  }

  disposeEdge(edgeId: Id): void {
    this.core.disposeEdge(edgeId)
  }

  registerRuntimeHandle<THandle = unknown>(key: Id, handle: THandle): () => void {
    return this.core.registerRuntimeHandle(key, handle)
  }

  getRuntimeHandle<THandle = unknown>(key: Id): THandle | undefined {
    return this.core.getRuntimeHandle(key)
  }

  runtimeHandleKeys(): readonly Id[] {
    return this.core.runtimeHandleKeys()
  }

  runtimeHandleMetrics(): RuntimeHandleMetrics {
    return this.core.runtimeHandleMetrics()
  }

  catalogSnapshot(): CompileCatalog {
    return this.core.catalogSnapshot()
  }

  listComponents(): readonly ComponentDecl[] {
    return this.core.catalogSnapshot().components
  }

  registeredComponentCount(): number {
    return this.core.registeredComponentCount()
  }

  dshServiceAvailability(): DshServiceAvailability {
    return this.core.dshServiceAvailability()
  }

  getConcurrencyStatus(): DshConcurrencyStatus {
    return this.core.getConcurrencyStatus()
  }

  readSessionPermissionState(sessionId: string): DshSessionPermissionState {
    return this.core.readSessionPermissionState(sessionId)
  }

  getPermissionCatalog(): DshPermissionCatalogView {
    return this.core.getPermissionCatalog()
  }

  getAmadeusPermissionPreset(): string {
    return this.core.getAmadeusPermissionPreset()
  }

  setAmadeusPermissionPreset(preset: string) {
    return this.core.setAmadeusPermissionPreset(preset)
  }

  setSessionPermissionPreset(sessionId: string, preset: string) {
    return this.core.setSessionPermissionPreset(sessionId, preset)
  }

  resolveEffectiveCrossSessionPermission(input: ResolveCrossSessionPermissionInput): EffectiveCrossSessionPermission {
    return this.core.resolveEffectiveCrossSessionPermission(input)
  }

  listPendingApprovals(): readonly PendingNativeApproval[] {
    return this.core.listPendingApprovals()
  }

  resolvePendingApproval(input: ResolveNativeApprovalInput): Promise<ResolveNativeApprovalResult> {
    return this.core.resolvePendingApproval(input)
  }

  readSessionTimeline(sessionId?: string | null): SessionTimelineView {
    return this.core.readSessionTimeline(sessionId)
  }

  onApprovalUpdate(listener: (approvals: readonly PendingNativeApproval[]) => void): () => void {
    return this.core.onApprovalUpdate(listener)
  }

  onTimelineUpdate(listener: (view: SessionTimelineView) => void): () => void {
    return this.core.onTimelineUpdate(listener)
  }

  listDshWorkspaces(): readonly DshWorkspaceSummary[] {
    return this.core.listDshWorkspaces()
  }

  attachSessionToWorkspace(workspaceId: string, sessionId: string): Promise<boolean> {
    return this.core.attachSessionToWorkspace(workspaceId, sessionId)
  }

  listDshSessions(opts?: ListDshSessionsOptions): Promise<readonly DshSessionSummary[]> {
    return this.core.listDshSessions(opts)
  }

  listMountedDshTools(): readonly string[] {
    return this.core.listMountedDshTools()
  }

  searchDshSessions(query: string): Promise<readonly DshSearchHit[]> {
    return this.core.searchDshSessions(query)
  }

  readDshSessionTail(sessionId: string, maxMessages?: number): Promise<DshSessionTailResult> {
    return this.core.readDshSessionTail(sessionId, maxMessages)
  }

  probeSessionLive(sessionId: string, maxMessages?: number): Promise<LiveSessionProbeResult> {
    return this.core.probeSessionLive(sessionId, maxMessages)
  }

  archiveDshSession(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['archiveDshSession']>) {
    return this.core.archiveDshSession(...args)
  }

  unarchiveDshSession(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['unarchiveDshSession']>) {
    return this.core.unarchiveDshSession(...args)
  }

  listArchivedDshSessionIds() {
    return this.core.listArchivedDshSessionIds()
  }

  listMcpServers() {
    return this.core.listMcpServers()
  }

  getSessionControlCapabilities() {
    return this.core.getSessionControlCapabilities()
  }

  configureDshSession(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['configureDshSession']>) {
    return this.core.configureDshSession(...args)
  }

  compactDshSession(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['compactDshSession']>) {
    return this.core.compactDshSession(...args)
  }

  executeDshSessionCommand(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['executeDshSessionCommand']>) {
    return this.core.executeDshSessionCommand(...args)
  }

  listDshSessionSkills(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['listDshSessionSkills']>) {
    return this.core.listDshSessionSkills(...args)
  }

  listDshSessionFileReferences(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['listDshSessionFileReferences']>) {
    return this.core.listDshSessionFileReferences(...args)
  }

  observeDshSessionFull(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['observeDshSessionFull']>) {
    return this.core.observeDshSessionFull(...args)
  }

  dispatchDshTask(input: DispatchDshTaskInput): Promise<GuardResult<DshTaskRecord>> {
    return this.core.dispatchDshTask(input)
  }

  steerDshTask(input: SteerDshTaskInput): Promise<GuardResult<DshTaskRecord>> {
    return this.core.steerDshTask(input)
  }

  cancelDshTask(taskId: string): CancelDshTaskResult {
    return this.core.cancelDshTask(taskId)
  }

  cancelDshSession(sessionId: string, reason?: string) {
    return this.core.cancelDshSession(sessionId, reason)
  }

  listDshTasks(): readonly DshTaskRecord[] {
    return this.core.listDshTasks()
  }

  listLiveActivities(): readonly LiveActivityRecord[] {
    return this.core.listLiveActivities()
  }

  listPendingCheckpoints(): readonly ActivityCheckpoint[] {
    return this.core.listPendingCheckpoints()
  }

  reviseIntentAndSteer(input: ReviseIntentInput) {
    return this.core.reviseIntentAndSteer(input)
  }

  resolveCheckpoint(input: ResolveCheckpointInput): Promise<ResolveCheckpointResult> {
    return this.core.resolveCheckpoint(input)
  }

  publishSharedWorkspaceFact(input: SharedWorkspaceFactInput) {
    return this.core.publishSharedWorkspaceFact(input)
  }

  readSharedWorkspaceSnapshot(): SharedWorkspaceSnapshot {
    return this.core.readSharedWorkspaceSnapshot()
  }

  syncRecentDshSessionsToWorkspace(limit?: number): Promise<number> {
    return this.core.syncRecentDshSessionsToWorkspace(limit)
  }

  setActiveClientSessionId(sessionId: string | null): void {
    this.core.setActiveClientSessionId(sessionId)
  }

  getActiveClientSessionId(): string | null {
    return this.core.getActiveClientSessionId()
  }

  onDshTaskUpdate(listener: (task: DshTaskRecord) => void): () => void {
    return this.core.onDshTaskUpdate(listener)
  }

  onSessionContentEvent(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['onSessionContentEvent']>) {
    return this.core.onSessionContentEvent(...args)
  }

  attachSessionRealtimeWatch(sessionId: string) {
    return this.core.attachSessionRealtimeWatch(sessionId)
  }

  detachSessionRealtimeWatch(sessionId: string) {
    return this.core.detachSessionRealtimeWatch(sessionId)
  }

  listWatchedSessionIds() {
    return this.core.listWatchedSessionIds()
  }

  onWorkspaceUpdate(listener: () => void): () => void {
    return this.core.onWorkspaceUpdate(listener)
  }

  onCheckpoint(listener: (cp: ActivityCheckpoint) => void): () => void {
    return this.core.onCheckpoint(listener)
  }

  evaluateMechanicalSafetyGate(input: MechanicalSafetyInput): MechanicalSafetyDecision {
    return this.core.evaluateMechanicalSafetyGate(input)
  }

  evaluateRouteGate(input: RouteGateInput): RouteDecision {
    return this.core.evaluateRouteGate(input)
  }

  evaluateSemanticBargeIn(input: SemanticBargeInInput): SemanticBargeInDecision {
    return this.core.evaluateSemanticBargeIn(input)
  }

  selectSessionStrategy(input: SessionStrategyInput): SessionStrategyDecision {
    return this.core.selectSessionStrategy(input)
  }

  evaluateControlPlane(event: ControlPlaneEvent, options: ControlPlaneEvaluateOptions): Promise<ControlPlaneOutcome> {
    return this.core.evaluateControlPlane(event, options)
  }

  createAsyncReactEngine(options: AsyncReactEngineOptions): AsyncReactEngine {
    return this.core.createAsyncReactEngine(options)
  }

  reconfigureSelfTopology(input: SelfSituationInput) {
    return this.core.reconfigureSelfTopology(input)
  }

  dispatchControlFrame(input: {
    readonly kind: ControlFrameKind
    readonly reason: string
    readonly correlationId?: Id
    readonly nowMs?: number
  }) {
    return this.core.dispatchControlFrame(input)
  }

  settleControlFrame(frameId: Id, nowMs?: number) {
    return this.core.settleControlFrame(frameId, nowMs)
  }

  getSelfPipelineSnapshot(): SelfPipelineSnapshot {
    return this.core.getSelfPipelineSnapshot()
  }

  assembleTopology(
    constraints: TaskConstraints,
    options: Omit<ExecuteGoalOptions, 'runId' | 'lineageId' | 'initialInputs'>,
  ): AssembleResult {
    return this.core.assembleTopology(constraints, options)
  }

  synthesizeConstraints(input: DynamicGoalSynthesisInput) {
    return this.core.synthesizeConstraints(input)
  }

  mountTopology(input: {
    readonly topologyId?: Id
    readonly label?: string
    readonly constraints: TaskConstraints
    readonly grants?: GrantSnapshot
    readonly nowMs?: number
    readonly savedTemplateId?: Id | null
  }): MountTopologyOutcome {
    return this.core.mountTopology(input)
  }

  amendTopology(input: {
    readonly topologyId: Id
    readonly expectedRevision: number
    readonly label?: string
    readonly nextConstraints: TaskConstraints
    readonly grants?: GrantSnapshot
    readonly nowMs?: number
  }): AmendTopologyOutcome {
    return this.core.amendTopology(input)
  }

  unmountTopology(topologyId: Id): UnmountTopologyOutcome {
    return this.core.unmountTopology(topologyId)
  }

  settleTopologyDrain(topologyId: Id, nowMs?: number): SettleDrainOutcome {
    return this.core.settleTopologyDrain(topologyId, nowMs)
  }

  listMountedTopologies(): readonly MountedTopology[] {
    return this.core.listMountedTopologies()
  }

  getMountedTopology(topologyId: Id): MountedTopology | undefined {
    return this.core.getMountedTopology(topologyId)
  }

  saveTopologyTemplate(input: {
    readonly templateId?: Id
    readonly label: string
    readonly description?: string
    readonly constraints: TaskConstraints
    readonly sourceTopologyId?: Id
  }): SavedTopologyTemplate {
    return this.core.saveTopologyTemplate(input)
  }

  deleteTopologyTemplate(templateId: Id): boolean {
    return this.core.deleteTopologyTemplate(templateId)
  }

  listTopologyTemplates(): readonly SavedTopologyTemplate[] {
    return this.core.listTopologyTemplates()
  }

  executeMountedTopology(
    topologyId: Id,
    initialInputs: Readonly<Record<string, JsonValue>> = {},
    options?: ExecuteMountedTopologyOptions,
  ) {
    return this.core.executeMountedTopology(topologyId, initialInputs, options)
  }

  listDshModels(): Promise<readonly DshDiscoveredModel[]> {
    return this.core.listDshModels()
  }

  canStreamDshModel(): boolean {
    return this.core.canStreamDshModel()
  }

  streamDshModel(
    request: BoundedModelRequest,
    onDelta?: (delta: string) => void,
  ): Promise<GuardResult<BoundedModelResponse>> {
    return this.core.streamDshModel(request, onDelta)
  }

  invokeDshModel(request: BoundedModelRequest): Promise<GuardResult<BoundedModelResponse>> {
    return this.core.invokeDshModel(request)
  }

  describeDshImage(request: {
    readonly provider: string
    readonly model: string
    readonly imageBuffer: Uint8Array
    readonly mimeType: string
    readonly promptText: string
    readonly signal?: AbortSignal
  }): Promise<GuardResult<BoundedModelResponse>> {
    return this.core.describeDshImage(request)
  }

  streamDshMultimodalModel(
    request: {
      readonly provider: string
      readonly model: string
      readonly system: string
      readonly messages?: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
      readonly userText: string
      readonly images: readonly { readonly imageBuffer: Uint8Array; readonly mimeType: string; readonly label?: string }[]
      readonly maxImages?: number
      readonly unlimitedImages?: boolean
      readonly maxTokens?: number
      readonly signal?: AbortSignal
    },
    onDelta?: (delta: string) => void,
  ) {
    return this.core.streamDshMultimodalModel(request, onDelta)
  }

  getDshSpeechToTextStatus() {
    return this.core.getDshSpeechToTextStatus()
  }

  transcribeWithDshSpeechToText(request: {
    readonly wavBuffer: Uint8Array
    readonly language?: string
    readonly providerId?: string
    readonly autoPrepare?: boolean
    readonly signal?: AbortSignal
  }) {
    return this.core.transcribeWithDshSpeechToText(request)
  }

  cancelRun(runId: Id, requestMessageId: Id, reason: string, nowMs?: number): readonly ControlReceipt[] {
    return this.core.cancelRun(runId, requestMessageId, reason, nowMs)
  }

  assembleAndExecute(constraints: TaskConstraints, options: ExecuteGoalOptions): Promise<ExecuteGoalOutcome> {
    return this.core.assembleAndExecute(constraints, options)
  }

  registerNode(node: AmadeusNode): () => void {
    return this.core.registerNode(node)
  }

  unregisterNode(nodeId: Id): boolean {
    return this.core.unregisterNode(nodeId)
  }

  getNode(nodeId: Id): AmadeusNode | undefined {
    return this.core.getNode(nodeId)
  }

  listNodes(filter?: { readonly category?: ComponentDecl['category']; readonly channel?: StandardChannelKind }): readonly AmadeusNodeSummary[] {
    return this.core.listNodes(filter)
  }

  inspectNode(nodeId: Id, query?: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult> {
    return this.core.inspectNode(nodeId, query)
  }

  controlNode(nodeId: Id, cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> {
    return this.core.controlNode(nodeId, cmd)
  }

  subscribeSalienceIgnitions(listener: (signal: SalienceIgnitionSignal) => void): () => void {
    return this.core.subscribeSalienceIgnitions(listener)
  }

  listRecentIgnitions(limit?: number): readonly SalienceIgnitionSignal[] {
    return this.core.listRecentIgnitions(limit)
  }

  getWorkerPresetStatus() {
    return this.core.getWorkerPresetStatus()
  }

  attachDshSessionNode(
    sessionId: string,
    opts?: { readonly title?: string; readonly nodeId?: string; readonly targetKeywords?: readonly string[] },
  ) {
    return this.core.attachDshSessionNode(sessionId, opts)
  }

  registerWorkspaceViewportNode(opts: WorkspaceFileViewportNodeOptions) {
    return this.core.registerWorkspaceViewportNode(opts)
  }

  reportVocalPlaybackCursor(input: VocalPlaybackCursorInput): VocalProprioceptionResult {
    return this.core.reportVocalPlaybackCursor(input)
  }

  commitVocalInterruption(input?: VocalInterruptionInput): VocalProprioceptionResult {
    return this.core.commitVocalInterruption(input)
  }

  getVocalProprioception(): VocalProprioceptionSnapshot {
    return this.core.getVocalProprioception()
  }

  addPromptedTarget(input: AddPromptedTargetInput): PromptedSalienceTarget {
    return this.core.addPromptedTarget(input)
  }

  removePromptedTarget(targetId: Id): boolean {
    return this.core.removePromptedTarget(targetId)
  }

  listPromptedTargets(nowMs?: number): readonly PromptedSalienceTarget[] {
    return this.core.listPromptedTargets(nowMs)
  }

  setSpatiotemporalMainBrainEvaluator(evaluator: MainBrainEvaluator | null): void {
    this.core.setSpatiotemporalMainBrainEvaluator(evaluator)
  }

  setSalienceDefaultDnd(dnd: boolean): void {
    this.core.setSalienceDefaultDnd(dnd)
  }

  evaluateSpatiotemporalObservation(input: SpatiotemporalObservationInput): Promise<SpatiotemporalEvaluationResult> {
    return this.core.evaluateSpatiotemporalObservation(input)
  }

  subscribeSpatiotemporalIgnitions(listener: (event: SpatiotemporalIgnitionEvent) => void): () => void {
    return this.core.subscribeSpatiotemporalIgnitions(listener)
  }

  getSalienceMetrics(): SpatiotemporalSalienceMetrics {
    return this.core.getSalienceMetrics()
  }

  registerMcpFeedNode(opts: CreateMcpChannelFeedNodeOptions) {
    return this.core.registerMcpFeedNode(opts)
  }

  registerInteractiveStrategyNode(opts: CreateInteractiveStrategyNodeOptions) {
    return this.core.registerInteractiveStrategyNode(opts)
  }

  routeAutonomousTurn(input: AutonomousRouteInput): AutonomousRouteDecision {
    return this.core.routeAutonomousTurn(input)
  }

  setFocusViewportTarget(nodeId: Id | null, note?: string) {
    return this.core.setFocusViewportTarget(nodeId, note)
  }

  getFocusViewportSnapshot() {
    return this.core.getFocusViewportSnapshot()
  }

  runWithSessionFaultBoundary<T>(
    sessionId: string,
    operation: string,
    fn: () => Promise<T> | T,
    opts?: { readonly timeoutMs?: number },
  ) {
    return this.core.runWithSessionFaultBoundary(sessionId, operation, fn, opts)
  }

  listRecentSessionFaults() {
    return this.core.listRecentSessionFaults()
  }

  trackManagedSessionForQuestions(sessionId: string, title?: string): void {
    this.core.trackManagedSessionForQuestions(sessionId, title)
  }

  listPendingUserQuestions() {
    return this.core.listPendingUserQuestions()
  }

  onUserQuestionChange(listener: () => void): () => void {
    return this.core.onUserQuestionChange(listener)
  }

  answerUserQuestion(input: {
    readonly questionId: string
    readonly answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[]
    readonly answeredBy?: 'user-ui' | 'user-voice' | 'amadeus-delegated'
  }) {
    return this.core.answerUserQuestion(input)
  }

  registerWorkSession(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['registerWorkSession']>) {
    return this.core.registerWorkSession(...args)
  }

  updateWorkSessionStatus(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['updateWorkSessionStatus']>) {
    return this.core.updateWorkSessionStatus(...args)
  }

  appendWorkSessionEntry(...args: Parameters<ReturnType<typeof createAmadeusCoreInstance>['appendWorkSessionEntry']>) {
    return this.core.appendWorkSessionEntry(...args)
  }

  inspectWorkSession(workSessionId: string) {
    return this.core.inspectWorkSession(workSessionId)
  }

  listWorkSessions(opts?: { readonly includeArchived?: boolean }) {
    return this.core.listWorkSessions(opts)
  }

  archiveWorkSession(workSessionId: string, reason?: string) {
    return this.core.archiveWorkSession(workSessionId, reason)
  }

  removeWorkSession(workSessionId: string) {
    return this.core.removeWorkSession(workSessionId)
  }

  configureEventPipeline(opts: EventPipelineOptions): void {
    this.core.configureEventPipeline(opts)
  }

  publishEvent<TPayload = unknown>(eventName: string, payload: TPayload): EventPipelineEntry<TPayload> {
    return this.core.publishEvent(eventName, payload)
  }

  replayEventsSince<TPayload = unknown>(sinceSeq: number): EventPipelineReplayResult<TPayload> {
    return this.core.replayEventsSince<TPayload>(sinceSeq)
  }

  getEventPipelineCursor() {
    return this.core.getEventPipelineCursor()
  }

  subscribeEvents(listener: (entry: EventPipelineEntry) => void): () => void {
    return this.core.subscribeEvents(listener)
  }

  registerWatchdogProbe(def: WatchdogProbeDefinition): () => void {
    return this.core.registerWatchdogProbe(def)
  }

  runWatchdogPatrol(): Promise<WatchdogHealthSnapshot> {
    return this.core.runWatchdogPatrol()
  }

  startWatchdog(intervalMs?: number): void {
    this.core.startWatchdog(intervalMs)
  }

  stopWatchdog(): void {
    this.core.stopWatchdog()
  }

  getWatchdogHealth(): WatchdogHealthSnapshot {
    return this.core.getWatchdogHealth()
  }

  isNativeRouterHostAvailable(): boolean {
    return this.core.isNativeRouterHostAvailable()
  }

  getNativeAgentsService(): NativeAgentsService | null {
    return this.core.getNativeAgentsService()
  }

  createNativeRouter(
    opts?: Omit<NativeRouterAgentOptions, 'agentsService'> & {
      readonly agentsService?: NativeAgentsService | (() => NativeAgentsService | null) | null
    },
  ): NativeRouterAgent {
    return this.core.createNativeRouter(opts)
  }

  createStandingIntentionStore(opts?: StandingIntentionStoreOptions): StandingIntentionStore {
    return this.core.createStandingIntentionStore(opts)
  }

  configureDurableExecutionStore(opts?: DurableExecutionStoreOptions): DurableExecutionStore {
    return this.core.configureDurableExecutionStore(opts)
  }

  getDurableExecutionStore(): DurableExecutionStore {
    return this.core.getDurableExecutionStore()
  }

  getPersistenceHealth() {
    return this.core.getPersistenceHealth()
  }

  recoverCorruptPersistence(target: 'durable' | 'bindings' | 'all' = 'all') {
    return this.core.recoverCorruptPersistence(target)
  }

  listDurableWorks(opts?: { readonly includeEnded?: boolean }): readonly DurableWorkRecord[] {
    return this.core.listDurableWorks(opts)
  }

  reconcileDurableWorkOnBoot(opts?: DurableBootReconcileOptions): Promise<DurableBootReconcileResult> {
    return this.core.reconcileDurableWorkOnBoot(opts)
  }

  drainDurableOutbox(
    deliverFn: (item: StoredOutboxItem) => Promise<DurableOutboxDeliverOutcome> | DurableOutboxDeliverOutcome,
    nowMs?: number,
  ): Promise<DurableOutboxDrainResult> {
    return this.core.drainDurableOutbox(deliverFn, nowMs)
  }

  retryDurableWork(workId: string, nowMs?: number): DurableWorkRecord | null {
    return this.core.retryDurableWork(workId, nowMs)
  }

  deliverHumanMessageToWork(workId: string, text: string, nowMs?: number): DurableWorkRecord | null {
    return this.core.deliverHumanMessageToWork(workId, text, nowMs)
  }

  getSessionRecoveryController(): SessionRecoveryController {
    return this.core.getSessionRecoveryController()
  }

  createSessionRecoveryController(opts?: SessionRecoveryControllerOptions): SessionRecoveryController {
    return this.core.createSessionRecoveryController(opts)
  }

  executeWithSessionRecovery<T>(opts: ExecuteWithRecoveryOptions<T>): Promise<ExecuteWithRecoveryResult<T>> {
    return this.core.executeWithSessionRecovery(opts)
  }

  observeSessionRetryEvent(sessionId: string, event: SessionRetryEvent): void {
    this.core.observeSessionRetryEvent(sessionId, event)
  }

  clearSessionRecoveryState(sessionId: string): void {
    this.core.clearSessionRecoveryState(sessionId)
  }

  getRecoveryHealthSnapshot(): SessionRecoveryHealthSnapshot {
    return this.core.getRecoveryHealthSnapshot()
  }

  onRecoveryHealthChange(listener: (snapshot: SessionRecoveryHealthSnapshot) => void): () => void {
    return this.core.onRecoveryHealthChange(listener)
  }

  getTrafficShaper(): ProviderTrafficShaper {
    return this.core.getTrafficShaper()
  }

  getLlmTrafficSnapshot(nowMs?: number): LlmTrafficWindowSnapshot {
    return this.core.getLlmTrafficSnapshot(nowMs)
  }

  formatLlmTrafficLog(nowMs?: number): string {
    return this.core.formatLlmTrafficLog(nowMs)
  }

  scheduleProviderTraffic<T>(opts: TrafficScheduleOptions<T>): Promise<T> {
    return this.core.scheduleProviderTraffic(opts)
  }

  recordLlmTrafficOutcome(input: TrafficOutcomeInput): void {
    this.core.recordLlmTrafficOutcome(input)
  }

  recordProviderRateLimit(
    provider: string,
    opts?: { readonly retryAfterMs?: number; readonly caller?: string; readonly model?: string; readonly nowMs?: number },
  ): void {
    this.core.recordProviderRateLimit(provider, opts)
  }

  isProviderRateLimited(provider: string, nowMs?: number): boolean {
    return this.core.isProviderRateLimited(provider, nowMs)
  }

  setActiveRouterProvider(provider: string | null): void {
    this.core.setActiveRouterProvider(provider)
  }

  setAuthorizedModelPool(models: readonly AuthorizedModelRef[]): void {
    this.core.setAuthorizedModelPool(models)
  }

  getActiveSessionProviders(): readonly string[] {
    return this.core.getActiveSessionProviders()
  }

  createEventCoalescingBatcher<T>(opts: EventCoalescingBatcherOptions<T>): EventCoalescingBatcher<T> {
    return this.core.createEventCoalescingBatcher(opts)
  }

  markDshTaskWaitState(taskIdOrSessionId: string, status: 'waiting' | 'blocked' | 'running', reason?: string) {
    return this.core.markDshTaskWaitState(taskIdOrSessionId, status, reason)
  }

  listTopologyComponents() {
    return this.core.listTopologyComponents()
  }

  submitDynamicTopology(input: Parameters<typeof this.core.submitDynamicTopology>[0]) {
    return this.core.submitDynamicTopology(input)
  }

  amendDynamicTopology(input: Parameters<typeof this.core.amendDynamicTopology>[0]) {
    return this.core.amendDynamicTopology(input)
  }

  stopDynamicTopology(
    input: Parameters<typeof this.core.stopDynamicTopology>[0],
    opts?: Parameters<typeof this.core.stopDynamicTopology>[1],
  ) {
    return this.core.stopDynamicTopology(input, opts)
  }

  pushTopologySourceEvent(
    sourceId: Id,
    payload: Readonly<Record<string, JsonValue>>,
    opts?: { readonly causationId?: Id; readonly cursor?: string; readonly nowMs?: number },
  ) {
    return this.core.pushTopologySourceEvent(sourceId, payload, opts)
  }

  emitContinuousSourceEvent(
    sourceId: Id,
    payload: Readonly<Record<string, JsonValue>>,
    opts?: { readonly causationId?: Id; readonly cursor?: string; readonly nowMs?: number },
  ) {
    return this.core.emitContinuousSourceEvent(sourceId, payload, opts)
  }

  getContinuousTopologyStatus(topologyId: Id) {
    return this.core.getContinuousTopologyStatus(topologyId)
  }

  listContinuousTopologies() {
    return this.core.listContinuousTopologies()
  }

  reconcileContinuousTopologiesOnBoot(
    opts?: Parameters<typeof this.core.reconcileContinuousTopologiesOnBoot>[0],
  ) {
    return this.core.reconcileContinuousTopologiesOnBoot(opts)
  }

  applyRouterForegroundGuard(
    targetCtx: Context | Record<string, unknown>,
    guardConfig?: Parameters<typeof this.core.applyRouterForegroundGuard>[1],
  ) {
    return this.core.applyRouterForegroundGuard(targetCtx, guardConfig)
  }

  createRouterForegroundGuard(guardConfig?: Parameters<typeof this.core.createRouterForegroundGuard>[0]) {
    return this.core.createRouterForegroundGuard(guardConfig)
  }

  onTopologyLifecycle(listener: Parameters<typeof this.core.onTopologyLifecycle>[0]) {
    return this.core.onTopologyLifecycle(listener)
  }

  admitImageAttachment(input: Parameters<typeof this.core.admitImageAttachment>[0]) {
    return this.core.admitImageAttachment(input)
  }

  registerArtifactHandle(
    meta: Parameters<typeof this.core.registerArtifactHandle>[0],
    resolver?: Parameters<typeof this.core.registerArtifactHandle>[1],
    nowMs?: number,
  ) {
    return this.core.registerArtifactHandle(meta, resolver, nowMs)
  }

  readArtifactHandle(
    handleId: Parameters<typeof this.core.readArtifactHandle>[0],
    representation?: Parameters<typeof this.core.readArtifactHandle>[1],
    nowMs?: number,
    callerTrustDomain?: string,
  ) {
    return this.core.readArtifactHandle(handleId, representation, nowMs, callerTrustDomain)
  }

  getWorkspaceSpotlight() {
    return this.core.getWorkspaceSpotlight()
  }

  submitTemporalPacket(
    packet: Parameters<typeof this.core.submitTemporalPacket>[0],
    opts?: Parameters<typeof this.core.submitTemporalPacket>[1],
  ) {
    return this.core.submitTemporalPacket(packet, opts)
  }

  listRecentTemporalPackets(limit?: number) {
    return this.core.listRecentTemporalPackets(limit)
  }

  listTemporalBucketSummary() {
    return this.core.listTemporalBucketSummary()
  }

  listTemporalBucketPackets(bucketKey: string, limit?: number) {
    return this.core.listTemporalBucketPackets(bucketKey, limit)
  }

  queryAndExpandWorkspaceContext(input?: Parameters<typeof this.core.queryAndExpandWorkspaceContext>[0]) {
    return this.core.queryAndExpandWorkspaceContext(input)
  }

  setLanguageComposer(composer: Parameters<typeof this.core.setLanguageComposer>[0]) {
    return this.core.setLanguageComposer(composer)
  }

  composeChannelLanguage(req: Parameters<typeof this.core.composeChannelLanguage>[0]) {
    return this.core.composeChannelLanguage(req)
  }

  setCircuitBreakerState(patch: Parameters<typeof this.core.setCircuitBreakerState>[0]) {
    return this.core.setCircuitBreakerState(patch)
  }

  getCircuitBreakerState() {
    return this.core.getCircuitBreakerState()
  }

  adoptCommitment(input: Parameters<typeof this.core.adoptCommitment>[0]) {
    return this.core.adoptCommitment(input)
  }

  bindCommitmentSession(
    commitmentId: Parameters<typeof this.core.bindCommitmentSession>[0],
    sessionId: Parameters<typeof this.core.bindCommitmentSession>[1],
    grantRef: Parameters<typeof this.core.bindCommitmentSession>[2],
    nowMs?: number,
  ) {
    return this.core.bindCommitmentSession(commitmentId, sessionId, grantRef, nowMs)
  }

  revokeCommitmentSession(
    commitmentId: Parameters<typeof this.core.revokeCommitmentSession>[0],
    sessionId: Parameters<typeof this.core.revokeCommitmentSession>[1],
    reason?: string,
    nowMs?: number,
  ) {
    return this.core.revokeCommitmentSession(commitmentId, sessionId, reason, nowMs)
  }

  stopCommitment(
    commitmentId: Parameters<typeof this.core.stopCommitment>[0],
    reason?: string,
    nowMs?: number,
  ) {
    return this.core.stopCommitment(commitmentId, reason, nowMs)
  }

  exportCommitmentState() {
    return this.core.exportCommitmentState()
  }

  restoreCommitmentState(snapshot: Parameters<typeof this.core.restoreCommitmentState>[0]) {
    return this.core.restoreCommitmentState(snapshot)
  }

  get threadSubscriptions() {
    return this.core.threadSubscriptions
  }

  get continuationTracker() {
    return this.core.continuationTracker
  }

  createRouterTriggerBatcher<T>(options: Parameters<typeof this.core.createRouterTriggerBatcher<T>>[0]) {
    return this.core.createRouterTriggerBatcher<T>(options)
  }

  createPerceptionThreeWayArbiter(options: Parameters<typeof this.core.createPerceptionThreeWayArbiter>[0]) {
    return this.core.createPerceptionThreeWayArbiter(options)
  }

  get channelProfiles() {
    return this.core.channelProfiles
  }

  applyChannelExpressionProfile(input: Parameters<typeof this.core.applyChannelExpressionProfile>[0]) {
    return this.core.applyChannelExpressionProfile(input)
  }

  buildExpressionCausalRecord(input: Parameters<typeof this.core.buildExpressionCausalRecord>[0]) {
    return this.core.buildExpressionCausalRecord(input)
  }

  guardInternalControlNotUserRole(input: Parameters<typeof this.core.guardInternalControlNotUserRole>[0]) {
    return this.core.guardInternalControlNotUserRole(input)
  }

  reconcileUnknownOutboxOnBoot(
    reconcileFn: Parameters<typeof this.core.reconcileUnknownOutboxOnBoot>[0],
    nowMs?: number,
  ) {
    return this.core.reconcileUnknownOutboxOnBoot(reconcileFn, nowMs)
  }

  getNextOutboxDueAt() {
    return this.core.getNextOutboxDueAt()
  }

  onOutboxEnqueued(listener: Parameters<typeof this.core.onOutboxEnqueued>[0]) {
    return this.core.onOutboxEnqueued(listener)
  }

  get hostMemoryRuntime() {
    return this.core.hostMemoryRuntime
  }

  getCuratedMcpStatus(runProbe?: boolean) {
    return this.core.getCuratedMcpStatus(runProbe)
  }

  getCuratedMcpStatusSync() {
    return this.core.getCuratedMcpStatusSync()
  }

  queryUnifiedMemory(input: Parameters<typeof this.core.queryUnifiedMemory>[0]) {
    return this.core.queryUnifiedMemory(input)
  }

  rememberUnifiedMemory(input: Parameters<typeof this.core.rememberUnifiedMemory>[0]) {
    return this.core.rememberUnifiedMemory(input)
  }

  retractUnifiedMemory(input: Parameters<typeof this.core.retractUnifiedMemory>[0]) {
    return this.core.retractUnifiedMemory(input)
  }

  importCuratedMemoryFromWife(opts?: Parameters<typeof this.core.importCuratedMemoryFromWife>[0]) {
    return this.core.importCuratedMemoryFromWife(opts)
  }

  migrateLegacyWatchPolicies(
    rawList: Parameters<typeof this.core.migrateLegacyWatchPolicies>[0],
    nowMs?: number,
  ) {
    return this.core.migrateLegacyWatchPolicies(rawList, nowMs)
  }

  recordCommitmentReceipt(input: Parameters<typeof this.core.recordCommitmentReceipt>[0]) {
    return this.core.recordCommitmentReceipt(input)
  }

  listAdoptedCommitments(filter?: Parameters<typeof this.core.listAdoptedCommitments>[0]) {
    return this.core.listAdoptedCommitments(filter)
  }

  issueSpeechIntent(input: Parameters<typeof this.core.issueSpeechIntent>[0]) {
    return this.core.issueSpeechIntent(input)
  }

  validateSpeechIntent(intent: Parameters<typeof this.core.validateSpeechIntent>[0], nowMs?: number) {
    return this.core.validateSpeechIntent(intent, nowMs)
  }

  planForegroundSpeechIntent(input: Parameters<typeof this.core.planForegroundSpeechIntent>[0]) {
    return this.core.planForegroundSpeechIntent(input)
  }

  recordCausalLink(entry: Parameters<typeof this.core.recordCausalLink>[0]) {
    return this.core.recordCausalLink(entry)
  }

  getCausalChain(correlationId: Parameters<typeof this.core.getCausalChain>[0]) {
    return this.core.getCausalChain(correlationId)
  }

  onTemporalPacket(listener: Parameters<typeof this.core.onTemporalPacket>[0]) {
    return this.core.onTemporalPacket(listener)
  }

  buildSpotlightProjection(maxBytes?: number) {
    return this.core.buildSpotlightProjection(maxBytes)
  }

  evaluateProactiveSpeechGate(input: Parameters<typeof this.core.evaluateProactiveSpeechGate>[0]) {
    return this.core.evaluateProactiveSpeechGate(input)
  }

  focusWorkspaceSpotlight(input: Parameters<typeof this.core.focusWorkspaceSpotlight>[0]) {
    return this.core.focusWorkspaceSpotlight(input)
  }

  evaluateSelfDrivenGoal(input: Parameters<typeof this.core.evaluateSelfDrivenGoal>[0]) {
    return this.core.evaluateSelfDrivenGoal(input)
  }

  onSelfDrivenDecision(listener: Parameters<typeof this.core.onSelfDrivenDecision>[0]) {
    return this.core.onSelfDrivenDecision(listener)
  }

  emitExternalChannelReply(outboundEnv: Parameters<typeof this.core.emitExternalChannelReply>[0]) {
    return this.core.emitExternalChannelReply(outboundEnv)
  }

  onExternalChannelReply(listener: Parameters<typeof this.core.onExternalChannelReply>[0]) {
    return this.core.onExternalChannelReply(listener)
  }

  getWorkerFoldedDigest(sessionId: string) {
    return this.core.getWorkerFoldedDigest(sessionId)
  }

  listWorkerFoldedDigests() {
    return this.core.listWorkerFoldedDigests()
  }

  listArtifactHandles(
    filter?: Parameters<typeof this.core.listArtifactHandles>[0],
    nowMs?: number,
  ) {
    return this.core.listArtifactHandles(filter, nowMs)
  }

  revokeArtifactHandle(handleId: Parameters<typeof this.core.revokeArtifactHandle>[0], nowMs?: number) {
    return this.core.revokeArtifactHandle(handleId, nowMs)
  }

  recordExternalModelFailover(input: Parameters<typeof this.core.recordExternalModelFailover>[0]) {
    return this.core.recordExternalModelFailover(input)
  }

  registerManagedRouterSession(sessionId: string, title?: string): void {
    this.core.registerManagedRouterSession(sessionId, title)
  }

  isProtectedRouterSession(sessionId: string): boolean {
    return this.core.isProtectedRouterSession(sessionId)
  }

  listManagedRouterSessionIds(): readonly string[] {
    return this.core.listManagedRouterSessionIds()
  }

  pollWatchedSessionsDeltaOnce(): Promise<void> {
    return this.core.pollWatchedSessionsDeltaOnce()
  }

  listSessionCursorGaps() {
    return this.core.listSessionCursorGaps()
  }

  listMountedTopologyProjections() {
    return this.core.listMountedTopologyProjections()
  }

  configureDynamicComponentsStore(opts?: Parameters<typeof this.core.configureDynamicComponentsStore>[0]) {
    return this.core.configureDynamicComponentsStore(opts)
  }

  registerDynamicComponent(
    spec: Parameters<typeof this.core.registerDynamicComponent>[0],
    opts?: Parameters<typeof this.core.registerDynamicComponent>[1],
  ) {
    return this.core.registerDynamicComponent(spec, opts)
  }

  unregisterDynamicComponent(
    capabilityId: Parameters<typeof this.core.unregisterDynamicComponent>[0],
    opts?: Parameters<typeof this.core.unregisterDynamicComponent>[1],
  ) {
    return this.core.unregisterDynamicComponent(capabilityId, opts)
  }

  listDynamicComponents() {
    return this.core.listDynamicComponents()
  }

  invokeRegisteredComponent(
    capabilityId: Parameters<typeof this.core.invokeRegisteredComponent>[0],
    inputs: Parameters<typeof this.core.invokeRegisteredComponent>[1],
    exec: Parameters<typeof this.core.invokeRegisteredComponent>[2],
  ) {
    return this.core.invokeRegisteredComponent(capabilityId, inputs, exec)
  }

  invokeTopology(
    topologyId: Parameters<typeof this.core.invokeTopology>[0],
    payload?: Parameters<typeof this.core.invokeTopology>[1],
    opts?: Parameters<typeof this.core.invokeTopology>[2],
  ) {
    return this.core.invokeTopology(topologyId, payload, opts)
  }

  configureSessionBindingRegistry(opts?: Parameters<typeof this.core.configureSessionBindingRegistry>[0]) {
    return this.core.configureSessionBindingRegistry(opts)
  }

  upsertSessionBinding(input: Parameters<typeof this.core.upsertSessionBinding>[0]) {
    return this.core.upsertSessionBinding(input)
  }

  getSessionBinding(bindingKey: string) {
    return this.core.getSessionBinding(bindingKey)
  }

  findSessionBindingBySessionId(sessionId: string) {
    return this.core.findSessionBindingBySessionId(sessionId)
  }

  listSessionBindings() {
    return this.core.listSessionBindings()
  }

  hibernateSessionBinding(bindingKey: string, nowMs?: number) {
    return this.core.hibernateSessionBinding(bindingKey, nowMs)
  }

  wakeSessionBinding(bindingKey: string, resumeFn?: (sessionId: string) => Promise<void> | void, nowMs?: number) {
    return this.core.wakeSessionBinding(bindingKey, resumeFn, nowMs)
  }

  markSessionBindingCompleted(bindingKey: string, nowMs?: number) {
    return this.core.markSessionBindingCompleted(bindingKey, nowMs)
  }

  removeSessionBinding(bindingKey: string) {
    return this.core.removeSessionBinding(bindingKey)
  }

  getDisplayViewModel(syncTopo = true): DisplayViewModel {
    return this.core.getDisplayViewModel(syncTopo)
  }

  controlDisplay(cmd: DisplayControlAction, requestMessageId?: Id): DisplayControlResult {
    return this.core.controlDisplay(cmd, requestMessageId)
  }

  upsertDisplayCuaWorker(input: DisplayCuaWorkerInput): DisplayViewModel {
    return this.core.upsertDisplayCuaWorker(input)
  }

  removeDisplayCuaWorker(sessionId: string): boolean {
    return this.core.removeDisplayCuaWorker(sessionId)
  }

  recordDisplayCompletionReport(input: DisplayCompletionReportInput): DisplayCompletionReport {
    return this.core.recordDisplayCompletionReport(input)
  }

  tickDisplayCarousel(nowMs?: number) {
    return this.core.tickDisplayCarousel(nowMs)
  }

  onDisplayChange(listener: (vm: DisplayViewModel) => void): () => void {
    return this.core.onDisplayChange(listener)
  }

  dispatchTopologyNodeControl(
    topologyId: Parameters<typeof this.core.dispatchTopologyNodeControl>[0],
    nodeId: Parameters<typeof this.core.dispatchTopologyNodeControl>[1],
    cmd: Parameters<typeof this.core.dispatchTopologyNodeControl>[2],
  ) {
    return this.core.dispatchTopologyNodeControl(topologyId, nodeId, cmd)
  }

  activeDrillDown(input?: Parameters<typeof this.core.activeDrillDown>[0]) {
    return this.core.activeDrillDown(input)
  }

  revokeEvidence(evidenceId: Parameters<typeof this.core.revokeEvidence>[0], nowMs?: number): void {
    this.core.revokeEvidence(evidenceId, nowMs)
  }

  streamDshModelWithFailover(
    request: Parameters<typeof this.core.streamDshModelWithFailover>[0],
    onDelta?: Parameters<typeof this.core.streamDshModelWithFailover>[1],
  ) {
    return this.core.streamDshModelWithFailover(request, onDelta)
  }

  upsertDurableGoal(input: Parameters<typeof this.core.upsertDurableGoal>[0]) {
    return this.core.upsertDurableGoal(input)
  }

  getDurableGoal(goalId: string) {
    return this.core.getDurableGoal(goalId)
  }

  listDurableGoals(opts?: Parameters<typeof this.core.listDurableGoals>[0]) {
    return this.core.listDurableGoals(opts)
  }

  recordGoalStageOutcome(input: Parameters<typeof this.core.recordGoalStageOutcome>[0]) {
    return this.core.recordGoalStageOutcome(input)
  }

  transitionGoalStatus(
    goalId: string,
    status: Parameters<typeof this.core.transitionGoalStatus>[1],
    patch?: Parameters<typeof this.core.transitionGoalStatus>[2],
  ) {
    return this.core.transitionGoalStatus(goalId, status, patch)
  }

  reconcileDurableGoalsOnBoot(opts?: Parameters<typeof this.core.reconcileDurableGoalsOnBoot>[0]) {
    return this.core.reconcileDurableGoalsOnBoot(opts)
  }

  adoptSpeechDecision(input: Parameters<typeof this.core.adoptSpeechDecision>[0]) {
    return this.core.adoptSpeechDecision(input)
  }

  get languageAuthority() {
    return this.core.languageAuthority
  }

  muteAudience(audienceRef: string, opts?: Parameters<typeof this.core.muteAudience>[1]) {
    return this.core.muteAudience(audienceRef, opts)
  }

  unmuteAudience(audienceRef: string, opts?: Parameters<typeof this.core.unmuteAudience>[1]) {
    return this.core.unmuteAudience(audienceRef, opts)
  }

  isAudienceMuted(audienceRef: string) {
    return this.core.isAudienceMuted(audienceRef)
  }

  listMutedAudiences() {
    return this.core.listMutedAudiences()
  }

  pauseActivity(scopeId: Id, opts?: Parameters<typeof this.core.pauseActivity>[1]) {
    return this.core.pauseActivity(scopeId, opts)
  }

  steerActivity(scopeId: Id, opts: Parameters<typeof this.core.steerActivity>[1]) {
    return this.core.steerActivity(scopeId, opts)
  }

  stopActivity(scopeId: Id, opts?: Parameters<typeof this.core.stopActivity>[1]) {
    return this.core.stopActivity(scopeId, opts)
  }

  settleActivityQuiescent(scopeId: Id, opts?: Parameters<typeof this.core.settleActivityQuiescent>[1]) {
    return this.core.settleActivityQuiescent(scopeId, opts)
  }

  resumeActivity(scopeId: Id, opts?: Parameters<typeof this.core.resumeActivity>[1]) {
    return this.core.resumeActivity(scopeId, opts)
  }

  getActivityControlState(scopeId: Id) {
    return this.core.getActivityControlState(scopeId)
  }

  listActivityControls() {
    return this.core.listActivityControls()
  }

  getIssuedSpeechIntent(intentId: Id) {
    return this.core.getIssuedSpeechIntent(intentId)
  }

  revokeSpeechIntent(intentId: Id, reason?: string) {
    return this.core.revokeSpeechIntent(intentId, reason)
  }

  recordDispatchLifecycle(input: Parameters<typeof this.core.recordDispatchLifecycle>[0]) {
    return this.core.recordDispatchLifecycle(input)
  }

  migrateLegacyContinuousTopologies(nowMs?: number) {
    return this.core.migrateLegacyContinuousTopologies(nowMs)
  }

  migrateLegacyRouterSessionBinding(input: Parameters<typeof this.core.migrateLegacyRouterSessionBinding>[0]) {
    return this.core.migrateLegacyRouterSessionBinding(input)
  }

  normalizeLegacyChannelInToEnvelope(body: Parameters<typeof this.core.normalizeLegacyChannelInToEnvelope>[0]) {
    return this.core.normalizeLegacyChannelInToEnvelope(body)
  }

  admitExternalObservation(
    envelope: Parameters<typeof this.core.admitExternalObservation>[0],
    opts?: Parameters<typeof this.core.admitExternalObservation>[1],
  ) {
    return this.core.admitExternalObservation(envelope, opts)
  }

  getExternalSourceCursor(sourceId: Id) {
    return this.core.getExternalSourceCursor(sourceId)
  }

  getExternalResourceRevision(kind: string, id: string) {
    return this.core.getExternalResourceRevision(kind, id)
  }

  evaluateExternalAuthorization(input: Parameters<typeof this.core.evaluateExternalAuthorization>[0]) {
    return this.core.evaluateExternalAuthorization(input)
  }

  executeExternalDispatch(
    req: Parameters<typeof this.core.executeExternalDispatch>[0],
    transport: Parameters<typeof this.core.executeExternalDispatch>[1],
  ) {
    return this.core.executeExternalDispatch(req, transport)
  }

  getExternalDispatch(dispatchId: Id) {
    return this.core.getExternalDispatch(dispatchId)
  }

  listExternalDispatches(filter?: Parameters<typeof this.core.listExternalDispatches>[0]) {
    return this.core.listExternalDispatches(filter)
  }

  reconcileExternalDispatchesOnBoot() {
    return this.core.reconcileExternalDispatchesOnBoot()
  }

  reconcileUnknownDispatch(
    dispatchId: Id,
    probe: Parameters<typeof this.core.reconcileUnknownDispatch>[1],
    nowMs?: number,
  ) {
    return this.core.reconcileUnknownDispatch(dispatchId, probe, nowMs)
  }

  recordGroundedTraceAnchor(input: Parameters<typeof this.core.recordGroundedTraceAnchor>[0]) {
    return this.core.recordGroundedTraceAnchor(input)
  }

  retractGroundedTraceAnchor(anchorId: Id, reason: string, nowMs?: number) {
    return this.core.retractGroundedTraceAnchor(anchorId, reason, nowMs)
  }

  listGroundedTraceAnchors(filter?: Parameters<typeof this.core.listGroundedTraceAnchors>[0]) {
    return this.core.listGroundedTraceAnchors(filter)
  }

  get behavioralContext() {
    return this.core.behavioralContext
  }

  get personaAuthority() {
    return this.core.personaAuthority
  }

  get liveProjection() {
    return this.core.liveProjection
  }

  get reflexDegraded() {
    return this.core.reflexDegraded
  }

  get continuousSpeculative() {
    return this.core.continuousSpeculative
  }

  get openProblems() {
    return this.core.openProblems
  }

  queryWatchdogDiagnostic(question?: string) {
    return this.core.queryWatchdogDiagnostic(question)
  }

  runWatchdogPatrolOnce() {
    return this.core.runWatchdogPatrolOnce()
  }

  registerThreadSubscriberDispatch(
    workerId: Id,
    listener: (ev: Readonly<Record<string, unknown>>) => void,
  ) {
    return this.core.registerThreadSubscriberDispatch(workerId, listener)
  }

  dispatchThreadFastPathEvent(input: Parameters<typeof this.core.dispatchThreadFastPathEvent>[0]) {
    return this.core.dispatchThreadFastPathEvent(input)
  }

  getThreadSubscriptionMetrics() {
    return this.core.getThreadSubscriptionMetrics()
  }

  buildBehavioralContext(input: Parameters<typeof this.core.buildBehavioralContext>[0]) {
    return this.core.buildBehavioralContext(input)
  }

  listSessionPools() {
    return this.core.listSessionPools()
  }

  controlSessionPool(
    poolId: string,
    cmd: Parameters<typeof this.core.controlSessionPool>[1],
  ) {
    return this.core.controlSessionPool(poolId, cmd)
  }

  hasActivePoolSessionId(sessionId: string): boolean {
    return this.core.hasActivePoolSessionId(sessionId)
  }
}
