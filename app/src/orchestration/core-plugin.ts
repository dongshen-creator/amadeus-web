/* Zero-external-import Cordis 4 Host plugin providing ctx.amadeus for standalone DSH bundles (works inside Electron app.asar). */
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, LlmRuntime, StreamChunk } from '@deepseek-ai/dsh-llm'
import type {
  AudienceTrustTier,
  Budget,
  CompileCatalog,
  CompileContext,
  ComponentDecl,
  GrantSnapshot,
  Id,
  JsonValue,
  OrchestrationLimits,
  Schema,
  SourceDecl,
} from './ir.ts'
import { ELASTIC_ATTENTION_WINDOW_DEFAULTS, ORCHESTRATION_DEFAULT_LIMITS } from './limits.ts'
import type {
  ArtifactDereferenceResult,
  ArtifactHandleMetadata,
  ArtifactHandleResolver,
  ArtifactModality,
  ArtifactRepresentation,
  ControlReceipt,
  DataPurpose,
  GuardResult,
  TemporalFoldedPacket,
} from './envelope.ts'
import {
  ENVELOPE_PROTOCOL_VERSION,
  createReceipt,
  createTemporalFoldedPacket,
  guardDataPurposeBoundary,
  projectTemporalPacketForTrustDomain,
  utf8ByteLength,
} from './envelope.ts'
import { matchesSchema } from './schema.ts'
import type {
  ActiveDrillDownInput,
  ActiveDrillDownResult,
  AdoptedCommitment,
  AdoptedCommitmentStatus,
  CausalChainEntry,
  DispatchLifecycleInput,
  FocusSpotlightInput,
  GlobalWorkspace,
  IssueSpeechIntentInput,
  SelfDrivenGoalDecision,
  SelfDrivenGoalDiscoveryInput,
  SpeechIntent,
  SpeechIntentActivityScope,
  TemporalBucketSummaryEntry,
  WorkspaceContextQueryInput,
  WorkspaceContextQueryResult,
  WorkspaceSpotlight,
} from './workspace.ts'
import { createGlobalWorkspace } from './workspace.ts'
import {
  createLanguageAuthority,
  type ActivityControlState,
  type AudienceMuteState,
  type ControlActionOutcome,
  type LanguageAuthorityRejectCode,
} from './language-authority.ts'
import {
  migrateLegacyContinuousTopologies,
  migrateLegacyRouterSessionBinding,
  type LegacyTopologyMigrationReport,
} from './legacy-migration.ts'
import {
  createThreadSubscriptionEngine,
  migrateLegacyWatchPolicies,
  type ThreadSubscriptionEngine,
} from './thread-subscriptions.ts'
import {
  createContinuationProgressTracker,
  createPerceptionThreeWayArbiter,
  createRouterTriggerBatcher,
  type ContinuationProgressTracker,
} from './router-batcher.ts'
import {
  createChannelExpressionProfileRegistry,
  applyChannelExpressionProfile,
  buildExpressionCausalRecord,
  guardInternalControlNotUserRole,
  type ChannelExpressionProfile,
  type ChannelExpressionProfileRegistry,
  type ChannelNotificationKind,
  type ChannelProfileKind,
  type ChannelStructuredPayload,
  type ExpressionCausalTelemetryRecord,
} from './channel-expression-profiles.ts'
import { createHostMemoryRuntime, type HostMemoryRuntime } from '../memory/host-memory-runtime.ts'
import { createBehavioralContextEngine, type BehavioralContextEngine } from './behavioral-context.ts'
import { createPersonaAuthority, type PersonaAuthority } from './persona-authority.ts'
import {
  createLiveProjectionAndOwnerChannelRuntime,
  type LiveProjectionAndOwnerChannelRuntime,
} from './live-projection-and-owner-channel.ts'
import {
  createReflexAndDegradedRuntime,
  type ReflexAndDegradedRuntime,
} from './reflex-and-degraded-autonomy.ts'
import {
  createContinuousAndSpeculativeRuntime,
  type ContinuousAndSpeculativeRuntime,
} from './continuous-and-speculative.ts'
import {
  createOpenProblemsRuntime,
  type OpenProblemsRuntime,
} from './open-problems-primitives.ts'
import {
  createExternalEventRuntime,
  normalizeLegacyChannelInToEnvelope,
  type AdmitExternalObservationOptions,
  type AdmitExternalObservationResult,
  type ExternalDispatchRecord,
  type ExternalDispatchRequest,
  type ExternalDispatchStatus,
  type ExternalDispatchTransport,
  type ExternalObservation,
  type FiveLayerAuthEvaluationInput,
  type FiveLayerAuthEvaluationResult,
  type GroundedTraceAnchor,
  type GroundedTraceAnchorInput,
  type LegacyChannelInBody,
  type UnknownDispatchReconcileProbe,
} from './external-events.ts'
import { registerCoreBuiltinComponents } from './builtin-components.ts'
import type { MessageEnvelope } from './envelope.ts'
import type {
  MediaEdge,
  MediaEdgeOptions,
  MediaOverflowPolicy,
  NegotiatedChannelSummary,
  NegotiatedPortChannel,
} from './media-edge.ts'
import { createMediaEdge, negotiatePortChannel as negotiatePortChannelCore } from './media-edge.ts'
import type { RunState } from './reducer.ts'
import { admitRun, reduceRun } from './reducer.ts'
import type { AssembleResult, TaskConstraints } from './assembler.ts'
import { assemblePipeline } from './assembler.ts'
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
import {
  evaluateMechanicalSafetyGate,
  evaluateRouteGate,
  evaluateSemanticBargeIn,
  selectSessionStrategy,
} from './route-gate.ts'
import {
  createTopologyRuntime,
  evaluateTopologyPermissionGate,
  synthesizeConstraintsFromCatalog,
  type AmendTopologyOutcome,
  type DynamicGoalSynthesisInput,
  type EdgeDeliveryMode,
  type MountedTopology,
  type MountTopologyOutcome,
  type PlanIREdgeProposal,
  type PlanIRNodeProposal,
  type PlanIRProposalInput,
  type PlanIRSessionRelationProposal,
  type PlanIRWorkspaceRelationProposal,
  type SavedTopologyTemplate,
  type SettleDrainOutcome,
  type TopologyInterruptDomain,
  type TopologyLoopBackSpec,
  type TopologyPermissionGateDecision,
  type TopologyPermissionPreset,
  type TopologyRiskLevel,
  DEFAULT_MAX_NETWORK_LIFETIME_MS,
  DEFAULT_TOPOLOGY_RENEW_MARGIN_MS,
  type TopologyRunMode,
  type UnmountTopologyOutcome,
} from './topology-runtime.ts'
import {
  applyRouterForegroundGuard,
  createRouterForegroundGuard,
  type RouterForegroundGuardConfig,
} from './router-guard.ts'
import {
  createSituationalTopologyController,
  type ControlFrameKind,
  type SelfPipelineSnapshot,
  type SelfSituationInput,
} from './self-pipeline.ts'
import {
  createControlPlaneController,
  type ControlPlaneEvaluateOptions,
  type ControlPlaneEvent,
  type ControlPlaneOutcome,
} from './control-plane.ts'
import {
  createAsyncReactEngine,
  type AsyncReactEngine,
  type AsyncReactEngineOptions,
} from './async-react.ts'
import { createDshWorkBridge, type ListDshSessionsOptions } from './dsh-work-bridge.ts'
import {
  createAmadeusNodeRegistry,
  type AmadeusNode,
  type AmadeusNodeControlCommand,
  type AmadeusNodeControlResult,
  type AmadeusNodeInspectQuery,
  type AmadeusNodeInspectResult,
  type AmadeusNodeSummary,
  type SalienceIgnitionSignal,
  type StandardChannelKind,
} from './amadeus-node.ts'
import {
  AMADEUS_ROUTER_PRESET_ID,
  buildAmadeusRouterPresetDefinition,
  createDshSessionNode,
  registerAmadeusRouterPreset,
  registerAmadeusWorkerPreset,
} from './dsh-native-node.ts'
import {
  createWorkspaceFileViewportNode,
  type WorkspaceFileViewportNodeOptions,
} from './viewport-nodes.ts'
import {
  createVocalProprioception,
  type VocalInterruptionInput,
  type VocalPlaybackCursorInput,
  type VocalProprioceptionResult,
  type VocalProprioceptionSnapshot,
} from './vocal-proprioception.ts'
import {
  createSpatiotemporalSalienceEngine,
  type AddPromptedTargetInput,
  type MainBrainEvaluator,
  type PromptedSalienceTarget,
  type SpatiotemporalEvaluationResult,
  type SpatiotemporalIgnitionEvent,
  type SpatiotemporalObservationInput,
  type SpatiotemporalSalienceMetrics,
} from './spatiotemporal-salience.ts'
import {
  createInteractiveStrategyNode,
  createMcpChannelFeedNode,
  resolveAutonomousRoute,
  type AutonomousRouteDecision,
  type AutonomousRouteInput,
  type CreateInteractiveStrategyNodeOptions,
  type CreateMcpChannelFeedNodeOptions,
  type InteractiveStrategyNodeHandle,
  type McpChannelFeedNodeHandle,
} from './heterogeneous-nodes.ts'
import {
  createWorkSessionRegistry,
  type RegisterWorkSessionInput,
  type WorkSessionRecord,
  type WorkSessionStatus,
} from './work-sessions.ts'
import {
  createEventPipeline,
  type EventPipeline,
  type EventPipelineEntry,
  type EventPipelineOptions,
  type EventPipelineReplayResult,
} from './event-pipeline.ts'
import {
  createRuntimeWatchdog,
  type RuntimeWatchdog,
  type WatchdogHealthSnapshot,
  type WatchdogProbeDefinition,
} from './watchdog.ts'
import {
  createNativeRouterAgent,
  createStandingIntentionStore,
  type NativeAgentPresetsServiceLike,
  type NativeAgentsService,
  type NativeRouterAgent,
  type NativeRouterAgentOptions,
  type StandingIntentionStore,
  type StandingIntentionStoreOptions,
} from './native-router-agent.ts'
import {
  createDurableExecutionStore,
  type DurableBootReconcileOptions,
  type DurableBootReconcileResult,
  type DurableExecutionStore,
  type DurableExecutionStoreOptions,
  type DurableGoalBootReconcileOptions,
  type DurableGoalBootReconcileResult,
  type DurableGoalInput,
  type DurableGoalRecord,
  type DurableGoalStatus,
  type DurableOutboxDeliverOutcome,
  type DurableOutboxDrainResult,
  type DurableWorkRecord,
  type RecordGoalStageOutcomeInput,
  type RecordGoalStageOutcomeResult,
  type StoredOutboxItem,
} from './durable-execution-store.ts'
import {
  createSessionRecoveryController,
  type AuthorizedModelRef,
  type ExecuteWithRecoveryOptions,
  type ExecuteWithRecoveryResult,
  type SessionRecoveryController,
  type SessionRecoveryControllerOptions,
  type SessionRecoveryHealthSnapshot,
  type SessionRetryEvent,
} from './session-recovery.ts'
import {
  createEventCoalescingBatcher,
  createProviderTrafficShaper,
  isRateLimitFailure,
  type EventCoalescingBatcher,
  type EventCoalescingBatcherOptions,
  type LlmTrafficWindowSnapshot,
  type ProviderTrafficShaper,
  type TrafficOutcomeInput,
  type TrafficScheduleOptions,
} from './traffic-shaper.ts'
import {
  registerDshSessionPoolComponent,
  type DshSessionPoolRuntime,
} from './dsh-session-pool-node.ts'
import {
  AMADEUS_DISPLAY_CAPABILITY_ID,
  AMADEUS_DISPLAY_COMPONENT_ID,
  createAmadeusDisplayDeclaration,
  createDisplayProjectionKernel,
  type DisplayCompletionReport,
  type DisplayCompletionReportInput,
  type DisplayControlAction,
  type DisplayControlResult,
  type DisplayCuaWorkerInput,
  type DisplayProjectionKernel,
  type DisplayTopologyEdgeProjection,
  type DisplayTopologyNodeProjection,
  type DisplayTopologyProjection,
  type DisplayViewModel,
} from './display-kernel.ts'
import {
  createSessionBindingRegistry,
  type SessionBindingRecord,
  type SessionBindingRegistry,
  type SessionBindingRegistryOptions,
  type SessionBindingState,
  type UpsertSessionBindingInput,
} from './session-binding-registry.ts'
import {
  buildDynamicComponentArtifacts,
  loadPersistedDynamicSpecs,
  savePersistedDynamicSpecs,
  validateDynamicComponentRegistration,
  type DynamicComponentRunner,
  type DynamicComponentSpec,
} from './dynamic-component-registry.ts'
import type {
  AmadeusHostConfigType,
  BoundedModelRequest,
  BoundedModelResponse,
  ComponentHandler,
  DshDiscoveredModel,
  ExecuteGoalOptions,
  ExecuteGoalOutcome,
} from './host-service.ts'

export interface CapturedUserQuestionOption {
  readonly label: string
  readonly description?: string
}

export interface CapturedUserQuestionItem {
  readonly id: string
  readonly header?: string
  readonly question: string
  readonly detail?: string
  readonly options?: readonly CapturedUserQuestionOption[]
  readonly multiSelect?: boolean
}

export interface PendingSessionUserQuestion {
  readonly questionId: string
  readonly callId: string | null
  readonly sessionId: string
  readonly sessionTitle: string | null
  readonly questions: readonly CapturedUserQuestionItem[]
  readonly state: 'open' | 'continued'
  readonly createdAt: number
}

export interface SessionFaultRecord {
  readonly faultId: string
  readonly sessionId: string
  readonly operation: string
  readonly error: string
  readonly timedOut: boolean
  readonly recordedAt: number
}

export interface PolicyModulationResult {
  readonly applied: boolean
  readonly quiescent?: boolean
  readonly note?: string
}

export interface ComponentRegistrationHooks {
  readonly builtin?: boolean
  /** Host-bound browser connector parameters; never taken from an edge payload. */
  readonly channelRuntimeContext?: Readonly<Record<string, unknown>>
  readonly onPolicyModulation?: (
    policy: Readonly<Record<string, JsonValue>>,
    exec: { readonly requestMessageId: Id; readonly generation: number; readonly principalId: Id; readonly nowMs: number },
  ) => PolicyModulationResult | void
  readonly onControl?: (cmd: {
    readonly op: 'pause' | 'resume' | 'amend' | 'stop' | 'context'
    readonly requestMessageId: Id
    readonly payload?: JsonValue
    readonly nowMs: number
  }) =>
    | Promise<{ readonly ok: boolean; readonly receipts?: readonly ControlReceipt[]; readonly error?: string }>
    | { readonly ok: boolean; readonly receipts?: readonly ControlReceipt[]; readonly error?: string }
}

export interface TopologyNodeControlOutcome {
  readonly ok: boolean
  readonly code?: 'not-found' | 'unsupported' | 'disposed' | 'control-failed'
  readonly message?: string
  readonly receipts: readonly ControlReceipt[]
}

export interface ModulatePolicyInput {
  readonly capabilityId: Id
  readonly version?: string
  readonly policy: Readonly<Record<string, JsonValue>>
  readonly requestMessageId: Id
  readonly nowMs?: number
}

export interface ModulatePolicyOutcome {
  readonly ok: boolean
  readonly code?: 'not-found' | 'unsupported' | 'invalid-policy' | 'payload-too-large' | 'secret-crossing' | 'disposed'
  readonly message?: string
  readonly receipts: readonly ControlReceipt[]
}

export interface AudienceGrantInput {
  readonly pipelineId: Id
  readonly audienceScope: Id
  readonly trustTier: AudienceTrustTier
  readonly allowedCapabilities?: readonly Id[]
  readonly nowMs?: number
}

export interface ExecuteMountedTopologyOptions {
  readonly signal?: AbortSignal
  readonly runtimeContext?: Readonly<Record<string, unknown>>
  readonly causationId?: Id
  readonly nowMs?: number
  readonly grants?: GrantSnapshot
}

export interface CircuitBreakerState {
  readonly gwUnavailable: boolean
  readonly languageUnavailable: boolean
}

export interface PlanForegroundSpeechIntentInput {
  readonly userText: string
  readonly audience?: string
  readonly correlationId: Id
  readonly causationId?: Id | null
  readonly lineageId?: Id
  readonly hasPendingBackgroundDispatch?: boolean
  readonly gwContext?: WorkspaceContextQueryResult | null
  readonly verifiedCommitmentIds?: readonly Id[]
  readonly verifiedEvidenceIds?: readonly Id[]
  readonly nowMs?: number
}

export interface AdoptSpeechDecisionInput {
  readonly audience?: string
  readonly audienceRef?: string
  readonly channelId?: string
  readonly trustDomain?: string
  readonly activityScope?: SpeechIntentActivityScope
  readonly purpose?: SpeechIntent['purpose']
  readonly evidenceIds?: readonly Id[]
  readonly commitmentIds?: readonly Id[]
  readonly allowedClaimScope?: SpeechIntent['allowedClaimScope']
  readonly correlationId?: Id
  readonly causationId?: Id | null
  readonly lineageId?: Id | null
  readonly dataPurpose?: DataPurpose | string
  readonly summaryPreview?: string
  readonly ttlMs?: number
  readonly nowMs?: number
}

export interface ChannelLanguageComposeRequest {
  readonly channelId: string
  readonly trustDomain?: string
  readonly personaTone?: string
  readonly text: string
  readonly speechIntent?: SpeechIntent
  readonly speechIntentId?: Id
  readonly dataPurpose?: DataPurpose
  readonly channelProfile?: ChannelExpressionProfile
  readonly channelProfileId?: string
  readonly channelKind?: ChannelProfileKind
  readonly notificationKind?: ChannelNotificationKind
  readonly evidenceIds?: readonly Id[]
  readonly provider?: string
  readonly model?: string
  readonly nodeId?: string
  readonly correlationId?: Id
  readonly causationId?: Id
  readonly signal?: AbortSignal
}

export interface ChannelLanguageComposerContext {
  readonly channelId: string
  readonly instanceId?: Id
  readonly bucketKey: string
  readonly trustDomain: string
  readonly personaTone: string
  readonly text: string
  readonly gwContext: WorkspaceContextQueryResult
  readonly speechIntent?: SpeechIntent
  readonly channelProfile?: ChannelExpressionProfile
  readonly notificationKind?: ChannelNotificationKind
  readonly provider?: string
  readonly model?: string
  readonly signal?: AbortSignal
}

export type ChannelLanguageComposerFn = (
  input: ChannelLanguageComposerContext,
) => Promise<{
  readonly ok: boolean
  readonly code?: string
  readonly text: string
  readonly usedUnifiedTalker?: boolean
  readonly modelUsed?: { readonly provider: string; readonly model: string }
  readonly error?: string
}>

export interface ChannelLanguageComposeResult {
  readonly ok: boolean
  readonly code?:
    | 'gw-unavailable'
    | 'language-unavailable'
    | 'internal-record-prohibited'
    | 'profile-suppressed-low-disturbance'
    | 'secret-prohibited'
    | LanguageAuthorityRejectCode
  readonly text: string
  readonly trustDomain: string
  readonly channelId: string
  readonly bucketKey: string
  readonly basedOnFrameRevision: number
  readonly handleId: Id
  readonly usedUnifiedTalker: boolean
  readonly gwContextUsed: boolean
  readonly speechIntent?: SpeechIntent
  readonly channelProfileId?: string
  readonly structuredPayload?: ChannelStructuredPayload
  readonly causalRecord?: ExpressionCausalTelemetryRecord
  readonly correlationId?: Id
  readonly modelUsed?: { readonly provider: string; readonly model: string }
  readonly error?: string
}

export const AMADEUS_ENVELOPE_SCHEMA: Schema = Object.freeze({
  type: 'object' as const,
  additionalProperties: false as const,
  required: [] as const,
  properties: {
    text: { type: 'string' as const, maxLength: 16000 },
    handleId: { type: 'string' as const, maxLength: 128 },
    sessionId: { type: 'string' as const, maxLength: 128 },
    taskId: { type: 'string' as const, maxLength: 128 },
    role: { type: 'string' as const, maxLength: 128 },
    upstreamNodeId: { type: 'string' as const, maxLength: 128 },
    causationId: { type: 'string' as const, maxLength: 128 },
    correlationId: { type: 'string' as const, maxLength: 128 },
    summary: { type: 'string' as const, maxLength: 2048 },
    expression: { type: 'string' as const, maxLength: 64 },
    motion: { type: 'string' as const, maxLength: 64 },
    utteranceId: { type: 'string' as const, maxLength: 128 },
    generation: { type: 'integer' as const },
    sourceId: { type: 'string' as const, maxLength: 128 },
    stream: { type: 'string' as const, maxLength: 64 },
    kind: { type: 'string' as const, maxLength: 64 },
  },
})

const PRIVATE_CLASSIFICATIONS = new Set<Id>([
  'dsh-checkpoint',
  'dsh-activity-progress',
  'dsh-task-result',
  'shared-workspace-fact',
  'local-private',
  'vision-raw-private',
])

const SECRET_KEY_PATTERN = /(secret|password|passwd|apikey|api_key|privatekey|private_key|credential|access_token|auth_token)/i

const containsSecretKey = (value: unknown, depth = 0): boolean => {
  if (depth > 12 || value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((v) => containsSecretKey(v, depth + 1))
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(k)) return true
    if (containsSecretKey(v, depth + 1)) return true
  }
  return false
}

export interface RuntimeHandleMetrics {
  readonly activeCount: number
  readonly overwriteCount: number
  readonly staleDisposeIgnoredCount: number
  readonly keys: readonly Id[]
}

interface ActiveRunTracker {
  readonly topologyId: Id | null
  state: RunState
  readonly controllers: Map<Id, AbortController>
  cancelRequestMessageId: Id | null
  readonly inFlightPromises: Set<Promise<void>>
  readonly drainWaiters: Array<(settled: SettleDrainOutcome) => void>
  lastDrainOutcome: SettleDrainOutcome | null
}

export const name = 'amadeus-core-host'

export function createAmadeusCoreInstance(ctx: Context, config?: Partial<AmadeusHostConfigType>) {
  const principalId: Id = config?.principalId ?? 'local-user'
  const personaId: Id = config?.personaId ?? 'amadeus'
  const explicitLegacyLimits = config?.limits
  const hasExplicitLegacyFrameCap =
    !config?.attentionWindow &&
    (explicitLegacyLimits?.maxFrameBytes !== undefined || explicitLegacyLimits?.maxFocusBytes !== undefined)
  const limits: OrchestrationLimits = Object.freeze({
    ...ORCHESTRATION_DEFAULT_LIMITS,
    ...(explicitLegacyLimits ?? {}),
    maxConcurrent: config?.maxConcurrent ?? explicitLegacyLimits?.maxConcurrent ?? ORCHESTRATION_DEFAULT_LIMITS.maxConcurrent,
  })
  const workspaceLimitsInput: Partial<OrchestrationLimits> = {
    ...(explicitLegacyLimits ?? {}),
    maxConcurrent: limits.maxConcurrent,
  }
  let generation = 1
  let disposed = false
  let circuitBreakerState = { gwUnavailable: false, languageUnavailable: false }
  const workspace: GlobalWorkspace = createGlobalWorkspace({
    principalId,
    personaId,
    initialGeneration: generation,
    nowMs: Date.now(),
    limits: workspaceLimitsInput,
    ...(hasExplicitLegacyFrameCap
      ? {}
      : {
          attentionWindow: config?.attentionWindow
            ? { ...ELASTIC_ATTENTION_WINDOW_DEFAULTS, ...config.attentionWindow }
            : ELASTIC_ATTENTION_WINDOW_DEFAULTS,
        }),
  })
  const components = new Map<
    string,
    { readonly decl: ComponentDecl; readonly handler: ComponentHandler; readonly hooks?: ComponentRegistrationHooks }
  >()
  const builtinComponents = new Map<
    string,
    { readonly decl: ComponentDecl; readonly handler: ComponentHandler; readonly hooks?: ComponentRegistrationHooks }
  >()
  const getComponentEntry = (key: string) => components.get(key) ?? builtinComponents.get(key)
  const listAllComponentEntries = () => {
    const merged = new Map<
      string,
      { readonly decl: ComponentDecl; readonly handler: ComponentHandler; readonly hooks?: ComponentRegistrationHooks }
    >()
    for (const [k, v] of builtinComponents) merged.set(k, v)
    for (const [k, v] of components) merged.set(k, v)
    return merged
  }
  const sources = new Map<Id, SourceDecl>()
  const mediaEdges = new Map<Id, MediaEdge<unknown>>()
  const edgeRefCounts = new Map<Id, number>()
  const negotiatedChannels = new Map<Id, NegotiatedPortChannel<unknown>>()
  const runtimeHandles = new Map<Id, { readonly token: number; readonly handle: unknown }>()
  let nextRuntimeHandleToken = 1
  let runtimeHandleOverwriteCount = 0
  let runtimeHandleStaleDisposeIgnoredCount = 0
  /* A public seam for channel adapters: no transport secret crosses a port. */
  const channelTransports = new Map<Id, (args: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<unknown>>()
  const activeRuns = new Map<Id, ActiveRunTracker>()
  let mountedRunSeq = 0
  let modSeq = 0
  const continuousTopologyWatchers = new Map<
    Id,
    {
      readonly topologyId: Id
      readonly sourceIds: ReadonlySet<Id>
      inFlight: boolean
      readonly seenCausationIds: Set<string>
      status: 'waiting-external' | 'running'
      lastCursor: string | null
      lineageId: Id
      runsCount: number
    }
  >()
  let sessionBindingRegistry: SessionBindingRegistry = createSessionBindingRegistry()
  let dynamicComponentsFilePath: string | null = null
  const dynamicComponentEntries = new Map<
    Id,
    {
      readonly spec: DynamicComponentSpec
      readonly disposeComp: () => void
      readonly disposeSource: () => void
      readonly disposeRuntime: () => void
    }
  >()
  const topologyNodeStats = new Map<
    string,
    {
      status: string
      healthState: 'healthy' | 'degraded' | 'error' | 'paused'
      inFlight: number
      boundSessionId: string | null
      sessionTitle: string | null
    }
  >()
  const topologyRunStats = new Map<
    Id,
    {
      lastRunOutcome: 'none' | 'succeeded' | 'failed' | 'cancelled'
      inFlightRunCount: number
      lastSuccessAt: number | null
      lastFailureAt: number | null
    }
  >()
  const topologyEdgeStats = new Map<
    string,
    {
      handoffCount: number
      lastHandoffAt: number | null
      lastReceiptState: string | null
      lastTemporalPacket?: TemporalFoldedPacket | null
    }
  >()
  const getOrCreateNodeStats = (topologyId: Id, nodeId: Id) => {
    const key = `${topologyId}:${nodeId}`
    let st = topologyNodeStats.get(key)
    if (!st) {
      st = { status: 'idle', healthState: 'healthy', inFlight: 0, boundSessionId: null, sessionTitle: null }
      topologyNodeStats.set(key, st)
    }
    return st
  }
  const getOrCreateTopologyRunStats = (topologyId: Id) => {
    let st = topologyRunStats.get(topologyId)
    if (!st) {
      st = { lastRunOutcome: 'none', inFlightRunCount: 0, lastSuccessAt: null, lastFailureAt: null }
      topologyRunStats.set(topologyId, st)
    }
    return st
  }
  const languageAuthority = createLanguageAuthority({
    getGeneration: () => generation,
    getFrameRevision: () => workspace.snapshot().frameRevision,
  })
  const threadSubscriptions: ThreadSubscriptionEngine = createThreadSubscriptionEngine({
    principalId,
  })
  const threadSubscriberDispatchers = new Map<Id, (ev: Readonly<Record<string, unknown>>) => void>()
  let threadFastPathHits = 0
  let threadSlowPathFallbacks = 0
  const dispatchThreadFastPathEventInternal = (
    input: Parameters<ThreadSubscriptionEngine['ingestEvent']>[0] & {
      readonly threadId?: Id
      readonly payload?: Readonly<Record<string, unknown>>
    },
  ) => {
    const existingById =
      typeof input.threadId === 'string' && input.threadId.trim()
        ? threadSubscriptions.getThread(input.threadId.trim())
        : null
    const resolvedInput: Parameters<ThreadSubscriptionEngine['ingestEvent']>[0] = existingById
      ? { ...input, sourceId: existingById.sourceId, externalThreadKey: existingById.externalThreadKey }
      : input
    const ingestResult = threadSubscriptions.ingestEvent(resolvedInput)
    const routedWorkerIds: Id[] = []
    if (ingestResult.ok && !ingestResult.duplicate && !ingestResult.needsGwReevaluation) {
      for (const d of ingestResult.routedToWorkers) {
        const customFn = threadSubscriberDispatchers.get(d.workerId)
        if (customFn) {
          try {
            customFn(Object.freeze({ delivery: d, event: resolvedInput, payload: input.payload ?? null }))
            routedWorkerIds.push(d.workerId)
          } catch {
            /* isolate subscriber callback */
          }
        } else if (d.mode === 'action' && d.actionAuthorized && d.workerId.startsWith('session:')) {
          const sid = d.workerId.slice('session:'.length).trim()
          if (sid) {
            void workBridge.steerDshTask({ sessionId: sid, text: resolvedInput.summary }).catch(() => {})
            routedWorkerIds.push(d.workerId)
          }
        }
      }
    }
    const fastPathMatched = routedWorkerIds.length > 0
    if (fastPathMatched) threadFastPathHits += 1
    else threadSlowPathFallbacks += 1
    return Object.freeze({
      fastPathMatched,
      routedWorkerIds: Object.freeze(routedWorkerIds),
      ingestResult,
    })
  }
  const externalEventsPath =
    typeof config?.durableExecutionPath === 'string' && config.durableExecutionPath.trim()
      ? `${config.durableExecutionPath.trim().replace(/\.json$/i, '')}.external-events.json`
      : null
  const externalEvents = createExternalEventRuntime({
    workspace,
    languageAuthority,
    threadSubscriptions,
    dispatchThreadEvent: (ev) => dispatchThreadFastPathEventInternal(ev).ingestResult,
    filePath: externalEventsPath,
  })
  const continuationTracker: ContinuationProgressTracker = createContinuationProgressTracker()
  const channelProfiles: ChannelExpressionProfileRegistry = createChannelExpressionProfileRegistry()
  const hostMemoryRuntime: HostMemoryRuntime = createHostMemoryRuntime({
    ctx,
    principalId,
    personaId,
    memoryDbPath: config?.memoryDbPath || null,
    memoryAssetDir: config?.memoryAssetDir || null,
    curatedMcpEnabled: config?.curatedMcpEnabled !== false,
    curatedMcpToolPrefix: config?.curatedMcpToolPrefix || 'mcp__wife__',
    autoImportFromWife: config?.autoImportFromWife !== false,
    wifeFallbackDir: config?.wifeFallbackDir || null,
  })
  const behavioralContext: BehavioralContextEngine = createBehavioralContextEngine({
    workspace,
    threadSubscriptions,
    queryDeepMemory: async (query, callerTrustDomain) => {
      const res = await hostMemoryRuntime.queryUnifiedMemory({ query, callerTrustDomain })
      return res.localRecords.map((r) => ({
        recordId: r.recordId,
        summary: r.content,
        trustDomain: r.trustDomain,
        occurredAt: r.occurredAt,
        refId: `evidence:${r.recordId}`,
      }))
    },
  })
  const personaAuthority: PersonaAuthority = createPersonaAuthority({
    subjectIdentity: personaId,
    personaName: personaId,
    getPhaseTree: async () => {
      const h = await hostMemoryRuntime.ensureHarness()
      return h?.phaseTree ?? null
    },
  })
  const liveProjection: LiveProjectionAndOwnerChannelRuntime = createLiveProjectionAndOwnerChannelRuntime({
    workspace,
    threadSubscriptions,
    principalId,
  })
  const reflexDegraded: ReflexAndDegradedRuntime = createReflexAndDegradedRuntime({
    workspace,
    principalId,
    isGwAvailable: () => !circuitBreakerState.gwUnavailable && !workspace.isDisposed() && !workspace.isAdmissionBlocked(),
  })
  const continuousSpeculative: ContinuousAndSpeculativeRuntime = createContinuousAndSpeculativeRuntime({
    workspace,
    principalId,
    isGwAvailable: () => !circuitBreakerState.gwUnavailable && !workspace.isDisposed() && !workspace.isAdmissionBlocked(),
  })
  const openProblemsStatePath =
    typeof config?.durableExecutionPath === 'string' && config.durableExecutionPath.trim()
      ? `${config.durableExecutionPath.trim().replace(/\.json$/i, '')}.open-problems-state.json`
      : null
  const openProblems: OpenProblemsRuntime = createOpenProblemsRuntime({
    workspace,
    principalId,
    subjectId: personaId,
    behavioralContext,
    getMemoryStore: async () => {
      const h = await hostMemoryRuntime.ensureHarness()
      return h?.store ?? null
    },
    externalStateFilePath: openProblemsStatePath,
    isGwAvailable: () => !circuitBreakerState.gwUnavailable && !workspace.isDisposed() && !workspace.isAdmissionBlocked(),
  })
  const getOrCreateEdgeStats = (topologyId: Id, from: string, to: string) => {
    const key = `${topologyId}|${from}->${to}`
    let st = topologyEdgeStats.get(key)
    if (!st) {
      st = { handoffCount: 0, lastHandoffAt: null, lastReceiptState: null }
      topologyEdgeStats.set(key, st)
    }
    return st
  }
  /* Milestone 1.5: Shared transport-layer ProviderTrafficShaper (60s telemetry + priority queue + 429 backoff). */
  const trafficShaper: ProviderTrafficShaper = createProviderTrafficShaper({
    maxConcurrentPerProvider: 2,
    windowMs: 60_000,
    baseBackoffMs: 2_000,
    maxBackoffMs: 30_000,
    logIntervalMs: 15_000,
  })
  let activeRouterProvider: string | null = null
  let authorizedModelPool: readonly AuthorizedModelRef[] = []
  let registeredLanguageComposer: ChannelLanguageComposerFn | null = null
  const workBridge = createDshWorkBridge({
    ctx,
    workspace,
    principalId,
    getGeneration: () => generation,
    onSessionRetryEvent: (sid, ev) => {
      sessionRecovery?.observeSessionEvent(sid, ev)
    },
    getActiveExternalProviders: () => (activeRouterProvider ? [activeRouterProvider] : []),
    isProviderRateLimited: (provider) => trafficShaper.isProviderRateLimited(provider),
  })
  const nodeRegistry = createAmadeusNodeRegistry()
  const workerPresetHandle = registerAmadeusWorkerPreset(ctx)
  const managedRouterPresetByPatch = Boolean(config?.managedRouterPresetByPatch)
  const routerPresetHandle = managedRouterPresetByPatch
    ? {
        ready: Promise.resolve({
          presetId: AMADEUS_ROUTER_PRESET_ID,
          registered: true,
          reason: 'managed-by-cordis-patch',
          dispose: async () => {},
        }),
        getStatus: () => {
          try {
            const reg = (ctx as unknown as { get?(n: string): { list?(): readonly { readonly id: string; readonly broken?: string }[] } | undefined }).get?.('agentPresets')
            const row = reg?.list?.().find((p) => p?.id === AMADEUS_ROUTER_PRESET_ID)
            if (row) {
              return Object.freeze({
                presetId: AMADEUS_ROUTER_PRESET_ID,
                registered: !row.broken,
                reason: row.broken ? `broken:${row.broken}` : 'cordis-patch-registered',
              })
            }
          } catch {
            /* ignore */
          }
          return Object.freeze({
            presetId: AMADEUS_ROUTER_PRESET_ID,
            registered: true,
            reason: 'managed-by-cordis-patch',
          })
        },
        dispose: async () => {},
      }
    : registerAmadeusRouterPreset(ctx)
  const attachedDshSessionNodes = new Map<string, { readonly nodeId: Id; dispose(): void }>()
  const vocalProprioception = createVocalProprioception({
    workspace,
    principalId,
    getGeneration: () => generation,
  })
  const salienceEngine = createSpatiotemporalSalienceEngine()
  const unsubNodeSalienceBridge = nodeRegistry.subscribeSalienceIgnitions((sig) => {
    void salienceEngine.ingestNodeIgnition(sig)
  })
  const heteroDisposers = new Set<() => void>()
  let activeFocusNodeId: Id | null = null
  let activeFocusNote = ''
  /* M2 Closure A4 & A5: Hard session fault boundary, official DSH user-questions/request waterfall takeover, and first-class WorkSessions. */
  const workSessionRegistry = createWorkSessionRegistry()
  /* M2-G2 (§14.3): Surface-agnostic DisplayProjectionKernel (output-channel: amadeus-display). */
  const displayKernel: DisplayProjectionKernel = createDisplayProjectionKernel({
    getGeneration: () => generation,
  })
  const unsubDisplayTaskMirror = workBridge.onDshTaskUpdate((task) => {
    const cuaStatus =
      task.status === 'error'
        ? 'error'
        : task.status === 'completed' || task.status === 'cancelled'
          ? 'completed'
          : task.permissionState && task.permissionState.pendingApprovalCount > 0
            ? 'waiting-approval'
            : 'running'
    displayKernel.upsertCuaWorker({
      sessionId: task.sessionId,
      taskId: task.taskId,
      title: task.title,
      status: cuaStatus,
      pendingApprovalCount: task.permissionState?.pendingApprovalCount ?? 0,
      errorMessage: task.error ?? null,
      updatedAt: task.updatedAt,
    })
    if (task.status === 'completed' || task.status === 'error' || task.status === 'cancelled') {
      displayKernel.recordCompletionReport({
        reportId: `rep-task-${task.taskId}`,
        title: task.title,
        summary: task.summary || task.error || task.lastActivity || '任务已结束',
        status: task.status === 'completed' ? 'completed' : task.status === 'cancelled' ? 'cancelled' : 'failed',
        sourceKind: task.topologyId ? 'topology' : 'worker',
        sessionId: task.sessionId,
        topologyId: task.topologyId ?? null,
        createdAt: task.updatedAt,
        provenanceLinks: [
          { kind: 'session', label: task.title || task.sessionId, target: task.sessionId },
          ...(task.cwd ? [{ kind: 'file' as const, label: task.workspaceTitle || task.cwd, target: task.cwd }] : []),
        ],
      })
      /* GWT Self-Driven Goal Discovery: completed/failed worker sessions report to GW (NEVER speaking directly to the user),
       * letting GW evaluate unclosed intents & decide Router continuation + independent Language summary. */
      void workspace.evaluateSelfDrivenGoal({
        triggerKind: task.status === 'error' ? 'session-blocked' : 'session-completed',
        sourceId: task.title || task.taskId,
        sessionId: task.sessionId,
        topologyId: task.topologyId ?? null,
        summary: task.summary || task.error || task.lastActivity || '后台会话已结束',
        outcomeStatus: task.status === 'completed' ? 'completed' : task.status === 'cancelled' ? 'cancelled' : 'failed',
        nowMs: task.updatedAt,
      })
    }
  })
  const unsubDisplayApprovalMirror = workBridge.onApprovalUpdate((approvals) => {
    const countsBySession = new Map<string, number>()
    for (const a of approvals) {
      if (a.sessionId) countsBySession.set(a.sessionId, (countsBySession.get(a.sessionId) ?? 0) + 1)
    }
    const existingTabs = displayKernel.getViewModel().cua.tabs
    for (const tab of existingTabs) {
      const cnt = countsBySession.get(tab.sessionId) ?? 0
      if (cnt !== tab.pendingApprovalCount) {
        displayKernel.upsertCuaWorker({
          sessionId: tab.sessionId,
          pendingApprovalCount: cnt,
          status: cnt > 0 ? 'waiting-approval' : tab.status === 'waiting-approval' ? 'running' : tab.status,
        })
      }
    }
    for (const [sid, cnt] of countsBySession.entries()) {
      if (!existingTabs.some((t) => t.sessionId === sid)) {
        displayKernel.upsertCuaWorker({
          sessionId: sid,
          title: `Worker ${sid.slice(0, 12)}`,
          status: 'waiting-approval',
          pendingApprovalCount: cnt,
        })
      }
    }
  })
  let offDisplayCuaEvent: (() => void) | null = null
  try {
    const bus = ctx as unknown as { on?(ev: string, fn: (payload: unknown) => void): (() => void) | void }
    if (typeof bus?.on === 'function') {
      const off = bus.on('cua/operation-submit', (payload: unknown) => {
        if (!payload || typeof payload !== 'object') return
        const p = payload as { sessionId?: string; target?: { windowId?: string | number; appName?: string }; finished?: boolean }
        const sid = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
        if (!sid) return
        displayKernel.upsertCuaWorker({
          sessionId: sid,
          windowId: p.target?.windowId !== undefined ? String(p.target.windowId) : null,
          appName: typeof p.target?.appName === 'string' ? p.target.appName : null,
          status: p.finished ? 'idle' : 'running',
        })
      })
      if (typeof off === 'function') offDisplayCuaEvent = off
    }
  } catch {
    /* non-fatal when host does not emit cua/operation-submit */
  }
  const syncDisplayTopologies = (): DisplayViewModel => {
    const mounted = buildMountedTopologyProjections()
    const allEntries = listAllComponentEntries()
    const compByCap = new Map<Id, ComponentDecl>()
    for (const e of allEntries.values()) compByCap.set(e.decl.capabilityId, e.decl)
    const mapped: DisplayTopologyProjection[] = mounted.map((t) => {
      const nodes: DisplayTopologyNodeProjection[] = t.nodes.map((n) => {
        const comp = compByCap.get(n.capabilityId)
        return {
          nodeId: n.nodeId,
          instanceId: n.instanceId,
          capabilityId: n.capabilityId,
          category: n.category,
          status: n.status,
          inFlight: n.inFlight,
          boundSessionId: n.boundSessionId,
          sessionTitle: n.sessionTitle,
          targetBinding: t.targetBinding ? `${t.targetBinding.kind}${t.targetBinding.target ? `:${t.targetBinding.target}` : ''}` : null,
          portsIn: comp ? comp.inputs.map((p) => p.name) : ['input'],
          portsOut: comp ? comp.outputs.map((p) => p.name) : ['output'],
        }
      })
      const edges: DisplayTopologyEdgeProjection[] = t.edges.map((e, idx) => {
        const [fromNodeId = '', fromPort = 'output'] = String(e.from || '').split('.')
        const [toNodeId = '', toPort = 'input'] = String(e.to || '').split('.')
        const edgeKind: 'direct' | 'workspace' = e.relation === 'data' ? 'direct' : 'workspace'
        return {
          edgeId: `${t.topologyId}:edge:${idx}:${e.from}->${e.to}`,
          fromNodeId,
          fromPort,
          toNodeId,
          toPort,
          edgeKind,
          deliveryMode: e.deliveryMode ?? null,
          handoffCount: e.handoffCount ?? 0,
          lastHandoffAt: e.lastHandoffAt ?? null,
          lastReceiptState: e.lastReceiptState ?? null,
        }
      })
      const rawTopo = topologyRuntime.getTopology(t.topologyId)
      return {
        topologyId: t.topologyId,
        title: t.label || t.topologyId,
        revision: t.revision,
        status: t.status,
        runMode: t.runMode,
        runsCount: t.runsCount,
        expiresAt: rawTopo?.pipeline.expiresAt ?? (Date.now() + DEFAULT_MAX_NETWORK_LIFETIME_MS),
        nodes,
        edges,
        compileRejections: [],
      }
    })
    return displayKernel.syncTopologies(mapped)
  }

  /* Milestone 1: Monotonic cursor EventPipeline, single backend RuntimeWatchdog & DSH 0.2.3 NativeRouterAgent seam. */
  let eventPipeline: EventPipeline = createEventPipeline({ maxEvents: 500 })
  /* Milestone 1.4: Write-ahead DurableExecutionStore aligned with dsh-superagent (000/001/003). */
  let durableExecutionStore: DurableExecutionStore = createDurableExecutionStore(
    typeof config?.durableExecutionPath === 'string' && config.durableExecutionPath.trim().length > 0
      ? { filePath: config.durableExecutionPath.trim() }
      : undefined,
  )
  /* Milestone 1.5: Three-tier SessionRecoveryController & RetryHealth projection into GlobalWorkspace. */
  const sessionRecovery: SessionRecoveryController = createSessionRecoveryController({
    isProviderRateLimited: (provider) => trafficShaper.isProviderRateLimited(provider),
    onHealthChange: (health) => {
      try {
        workBridge.publishSharedWorkspaceFact({
          originSessionId: 'amadeus:session-recovery',
          title: 'recoveryHealth',
          summary: `ok=${health.ok} recovering=${health.activeRecoveries} failed=${health.failedCount} failovers=${health.recentFailovers.length}`.slice(0, 300),
          classification: 'shared-workspace-fact',
        })
      } catch {
        /* non-fatal workspace projection */
      }
    },
  })
  const workerFoldedDigests = new Map<
    string,
    {
      readonly sessionId: string
      readonly taskId: string | null
      readonly stage: string
      readonly title: string
      readonly elapsedSec: number
      readonly seq: number
      readonly statusDigest: string
      readonly lastStepSummary: string
      readonly detailHandleId: string
      readonly updatedAt: number
    }
  >()
  let workerDigestSeq = 0
  const updateWorkerFoldedDigest = (opts: {
    readonly sessionId: string
    readonly taskId?: string | null
    readonly stage: string
    readonly title?: string
    readonly createdAt?: number
    readonly lastStepSummary: string
    readonly updatedAt?: number
  }): void => {
    const sid = String(opts.sessionId || '').trim()
    if (!sid) return
    const nowMs = typeof opts.updatedAt === 'number' && Number.isFinite(opts.updatedAt) ? opts.updatedAt : Date.now()
    const prev = workerFoldedDigests.get(sid)
    const startedAt = typeof opts.createdAt === 'number' && Number.isFinite(opts.createdAt) ? opts.createdAt : (prev?.updatedAt ?? nowMs)
    const elapsedSec = Math.max(0, Math.round((nowMs - startedAt) / 1000))
    const stepText = String(opts.lastStepSummary || opts.stage || 'active').replace(/\s+/g, ' ').trim().slice(0, 120)
    const detailHandleId = `worker-detail:${sid}`
    const statusDigest = `${opts.stage}|${stepText.slice(0, 64)}`
    const changed = !prev || prev.statusDigest !== statusDigest
    const nextSeq = changed ? ++workerDigestSeq : prev.seq
    const record = Object.freeze({
      sessionId: sid,
      taskId: opts.taskId ?? prev?.taskId ?? null,
      stage: opts.stage,
      title: String(opts.title || prev?.title || sid.slice(0, 16)).slice(0, 64),
      elapsedSec,
      seq: nextSeq,
      statusDigest,
      lastStepSummary: stepText,
      detailHandleId,
      updatedAt: nowMs,
    })
    workerFoldedDigests.set(sid, record)
    try {
      workspace.registerArtifactHandle(
        {
          handleId: detailHandleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'dsh-work-bridge',
          capturedAt: nowMs,
          expiresAt: nowMs + 1_800_000,
          trustDomain: 'local-foreground',
          summary: `${record.title} | stage=${record.stage} | ${record.elapsedSec}s | ${record.lastStepSummary}`.slice(0, 220),
          availableRepresentations: ['derived', 'raw'],
          bytes: utf8ByteLength(record.lastStepSummary),
          targetBinding: { sessionId: sid, stage: record.stage, seq: nextSeq },
        },
        async (rep) => {
          const obs = await workBridge.observeDshSessionFull({ sessionId: sid, maxMessages: 20 })
          const msgs = Array.isArray(obs?.messages) ? obs.messages : []
          const tools = Array.isArray(obs?.toolCalls) ? obs.toolCalls : []
          const textOut =
            rep === 'raw'
              ? [
                  `session=${sid} stage=${record.stage} elapsed=${record.elapsedSec}s`,
                  ...msgs.slice(-12).map((m) => `${m.role}[#${m.seq}]: ${String(m.text || '').slice(0, 320)}`),
                  ...tools.slice(-8).map((t) => `tool:${t.toolName}(${t.isError ? 'err' : 'ok'}): ${String(t.resultSummary || '').slice(0, 200)}`),
                ].join('\n')
              : `${record.title} | stage=${record.stage} | ${record.elapsedSec}s | ${record.lastStepSummary}`
          return {
            ok: true,
            handleId: detailHandleId,
            modality: 'text',
            mimeType: 'text/plain',
            representation: rep,
            text: textOut,
            bytes: utf8ByteLength(textOut),
            capturedAt: Date.now(),
          }
        },
        nowMs,
      )
    } catch {
      /* non-fatal handle registration */
    }
    if (changed) {
      try {
        workspace.submitActivity(
          {
            protocolVersion: ENVELOPE_PROTOCOL_VERSION,
            messageId: `worker-fold-${sid}-${nextSeq}-${nowMs}`,
            correlationId: `worker-${sid}`,
            causationId: null,
            participantId: 'dsh-work-bridge',
            principalId,
            sessionId: sid,
            personaId,
            generation,
            taskId: record.taskId,
            taskRevision: nextSeq,
            frameRevision: workspace.snapshot().frameRevision,
            occurredAt: nowMs,
            recordedAt: nowMs,
            expiresAt: nowMs + 600_000,
            kind: 'progress',
            classification: 'dsh-activity-progress',
            provenance: {
              kind: 'tool',
              originId: `worker:${sid}`,
              evidenceIds: [detailHandleId],
              summary: `${sid} | ${record.stage} | ${record.elapsedSec}s | ${record.lastStepSummary}`,
            },
            payload: {
              activityId: `worker:${sid}`,
              status: record.stage,
              summary: `${record.title} (${sid.slice(0, 12)}) | ${record.stage} | ${record.elapsedSec}s | ${record.lastStepSummary} | handle=${detailHandleId}`.slice(0, 220),
            },
          },
          nowMs,
        )
        const workerTfp = createTemporalFoldedPacket({
          messageId: `tfp-worker-${sid}-${nextSeq}-${nowMs}`,
          correlationId: `worker-${sid}`,
          causationId: null,
          lineageId: record.taskId ? `lin-work-${record.taskId}` : `lin-worker-${sid}`,
          tier: 'component-gw',
          nodeId: `worker:${sid}`,
          instanceId: `dsh-worker:${sid}`,
          generation,
          observedAt: nowMs,
          previousObservedAt: prev?.updatedAt,
          durationMs: elapsedSec * 1000,
          ttlMs: 600_000,
          stage: record.stage,
          summary: `${record.title} | ${record.stage} | ${record.elapsedSec}s | ${record.lastStepSummary}`.slice(0, 220),
          provenance: 'tool',
          evidenceIds: [detailHandleId],
          expandRef: {
            handleId: detailHandleId,
            inspectCursor: nextSeq,
            availableRepresentations: ['derived', 'raw'],
            trustDomain: 'local-foreground',
            byteLength: utf8ByteLength(record.lastStepSummary),
          },
          ...(record.stage === 'completed' || record.stage === 'error' || record.stage === 'blocked'
            ? { salience: { mode: 'prompted-target' as const, score: 0.88 } }
            : {}),
        })
        workspace.submitTemporalPacket(workerTfp, { nowMs })
      } catch {
        /* isolate workspace activity fold error */
      }
    }
  }

  const unsubDurableTaskMirror = workBridge.onDshTaskUpdate((task) => {
    try {
      const stage =
        task.status === 'queued'
          ? 'queued'
          : task.status === 'running'
            ? 'working'
            : task.status === 'completed'
              ? 'ready'
              : task.status === 'cancelled'
                ? 'cancelled'
                : 'failed'
      const assignmentStatus =
        task.status === 'queued' ? 'pending' : task.status === 'running' ? 'running' : 'ended'
      updateWorkerFoldedDigest({
        sessionId: task.sessionId,
        taskId: task.taskId,
        stage,
        title: task.title,
        createdAt: task.createdAt,
        lastStepSummary: task.error || task.summary || task.lastActivity || stage,
        updatedAt: task.updatedAt,
      })
      durableExecutionStore.upsertWork({
        workId: task.taskId,
        title: task.title,
        attemptCount: task.attemptCount,
        promptPreview: task.promptPreview,
        sessionId: task.sessionId,
        workspaceId: task.workspaceId,
        cwd: task.cwd,
        stage,
        assignmentStatus,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        lastReport: task.summary,
        lastError: task.error,
        humanHoldReason: task.status === 'error' ? (task.error || '任务执行异常等待人工处理') : null,
      })
    } catch {
      /* isolate mirror error */
    }
  })
  const managedNativeRouters = new Set<NativeRouterAgent>()
  const watchdog: RuntimeWatchdog = createRuntimeWatchdog({
    intervalMs: 15_000,
    onHealthChange: (health) => {
      try {
        workBridge.publishSharedWorkspaceFact({
          originSessionId: 'amadeus:watchdog',
          title: 'watchdogHealth',
          summary: `ok=${health.ok} degraded=${health.degradedCount} recovered=${health.recoveredTotal} probes=${health.probes.map((p) => `${p.probeId}:${p.status}`).join(',')}`.slice(0, 320),
          classification: 'shared-workspace-fact',
        })
      } catch {
        /* non-fatal workspace projection */
      }
    },
  })
  /* W-3.5 (G9 / V11): Built-in durable-worker progress probe catches alive spinning workers in production. */
  watchdog.registerProbe({
    probeId: 'durable-workers-progress',
    label: 'Active Durable Workers Progress',
    maxUnchangedPatrols: 4,
    check: () => {
      const working = durableExecutionStore.listWorks().filter((w) => w.stage === 'working')
      if (working.length === 0) return { healthy: true, goalAlignmentOk: true, detail: 'idle' }
      const stalest = working.reduce((a, b) => (a.updatedAt <= b.updatedAt ? a : b))
      const staleAgeMs = Math.max(0, Date.now() - stalest.updatedAt)
      const sig = `${stalest.workId}:${stalest.updatedAt}:${stalest.attemptCount}:${(stalest.lastReport || '').slice(0, 48)}`
      return {
        healthy: true,
        commitmentId: stalest.workId,
        stateSignature: sig,
        newEvidenceCount: staleAgeMs < 15_000 ? 1 : 0,
        goalAlignmentOk: true,
        detail: `working=${working.length} stalest=${stalest.workId}`,
      }
    },
  })
  let injectedAgentsService: NativeAgentsService | null = null
  const isValidNativeAgents = (raw: unknown): raw is NativeAgentsService =>
    Boolean(
      raw &&
        typeof raw === 'object' &&
        typeof (raw as NativeAgentsService).create === 'function' &&
        typeof (raw as NativeAgentsService).resume === 'function',
    )
  if (typeof (ctx as unknown as { inject?: unknown }).inject === 'function') {
    try {
      ;(ctx as unknown as { inject: (deps: string[], cb: (c: Record<string, unknown>) => unknown) => void }).inject(
        ['agents'],
        (sub) => {
          const svc = (sub as { get?: (n: string) => unknown }).get?.('agents') ?? sub.agents
          if (isValidNativeAgents(svc)) injectedAgentsService = svc
          return () => {
            if (injectedAgentsService === svc) injectedAgentsService = null
          }
        },
      )
    } catch {
      /* non-fatal if mock context lacks inject */
    }
  }
  const resolveNativeAgentsService = (): NativeAgentsService | null => {
    if (isValidNativeAgents(injectedAgentsService)) return injectedAgentsService
    try {
      const viaGet =
        (ctx as unknown as { get?: (name: string) => unknown }).get?.('agents') ??
        (ctx as unknown as { root?: { get?: (name: string) => unknown } }).root?.get?.('agents')
      if (isValidNativeAgents(viaGet)) return viaGet
    } catch {
      /* never throw on strict Cordis inject proxy */
    }
    return null
  }
  const managedQuestionSessions = new Map<string, string>()
  const managedRouterSessionIds = new Set<string>()
  const routerAssembleDiagBySession = new Map<
    string,
    { readonly strippedCuaPromptCount: number; readonly lastSystemSectionNames: readonly string[]; readonly lastAssembleAt: number }
  >()
  const registerManagedRouterSessionInternal = (sessionId: string, title?: string): void => {
    const sid = String(sessionId || '').trim()
    if (!sid) return
    const label = String(title || 'Amadeus Router').slice(0, 96)
    managedRouterSessionIds.add(sid)
    managedQuestionSessions.set(sid, label)
    workBridge.registerManagedRouterSession(sid, label)
  }

  /* Root-level DSH 0.3.0-rc.1 system-prompt/assemble waterfall filter:
   * In dsh-scope, listeners registered on root ctx have scopeOf(ctx) === undefined so scopeTarget(this, scope)
   * unconditionally matches them. We filter ONLY managed amadeus-router sessions (preserving 100% of CUA on
   * ordinary worker/cordis sessions) and record live strip diagnostics surfaced in /api/state.nativeRouter. */
  let disposeRouterSystemPromptFilter: (() => void) | null = null
  try {
    const rawRootOn = (ctx as unknown as { on?: (...args: unknown[]) => unknown }).on
    if (typeof rawRootOn === 'function') {
      const unsubAssemble = rawRootOn.call(
        ctx,
        'system-prompt/assemble',
        async (
          assembly: { readonly sections?: readonly { readonly name?: string }[] } | undefined,
          context: unknown,
          next: () => Promise<{ readonly sections?: readonly { readonly name?: string }[] }>,
        ) => {
          const res = typeof next === 'function' ? await next() : assembly
          if (!res || !Array.isArray(res.sections)) return res
          const ctxRec = context && typeof context === 'object' ? (context as Record<string, unknown>) : null
          const agentRec =
            ctxRec?.['agent'] && typeof ctxRec['agent'] === 'object'
              ? (ctxRec['agent'] as Record<string, unknown>)
              : null
          const sessionRec =
            ctxRec?.['session'] && typeof ctxRec['session'] === 'object'
              ? (ctxRec['session'] as Record<string, unknown>)
              : null
          const scopeRec =
            ctxRec?.['scope'] && typeof ctxRec['scope'] === 'object'
              ? (ctxRec['scope'] as Record<string, unknown>)
              : null
          const sid = String(
            agentRec?.['id'] ??
              agentRec?.['sessionId'] ??
              sessionRec?.['id'] ??
              scopeRec?.['id'] ??
              scopeRec?.['sessionId'] ??
              '',
          ).trim()
          if (!sid || !managedRouterSessionIds.has(sid)) {
            return res
          }
          const filtered = res.sections.filter((s) => s?.name !== 'computer-use:dsh-cua')
          const stripped = res.sections.length - filtered.length
          const afterNames = filtered
            .map((s) => (s && typeof s.name === 'string' ? s.name : ''))
            .filter(Boolean)
          const prev = routerAssembleDiagBySession.get(sid)
          routerAssembleDiagBySession.set(sid, {
            strippedCuaPromptCount: (prev?.strippedCuaPromptCount ?? 0) + stripped,
            lastSystemSectionNames: Object.freeze(afterNames),
            lastAssembleAt: Date.now(),
          })
          if (stripped === 0) return res
          return { ...res, sections: filtered }
        },
      )
      if (typeof unsubAssemble === 'function') {
        disposeRouterSystemPromptFilter = unsubAssemble as () => void
      }
    }
  } catch {
    /* non-fatal if host context lacks waterfall support */
  }
  const activeSessionFaultLocks = new Map<string, number>()
  const recentSessionFaults: SessionFaultRecord[] = []
  interface InternalPendingQuestion {
    readonly questionId: string
    readonly callId: string | null
    readonly sessionId: string
    readonly sessionTitle: string | null
    readonly questions: readonly CapturedUserQuestionItem[]
    readonly state: 'open' | 'continued'
    readonly createdAt: number
    readonly agent?: unknown
    readonly resolve?: (answer: {
      answers: Array<{ id: string; selected: string[]; custom?: string }>
      timedOut?: boolean
      userUnreachable?: boolean
      waitedMs?: number
    }) => void
    readonly reject?: (err: unknown) => void
    readonly cleanupAbort?: () => void
  }
  const pendingUserQuestions = new Map<string, InternalPendingQuestion>()
  const userQuestionListeners = new Set<() => void>()
  let userQuestionSeq = 0
  let sessionFaultSeq = 0

  const notifyUserQuestionListeners = () => {
    for (const fn of userQuestionListeners) {
      try {
        fn()
      } catch {
        /* isolate listener */
      }
    }
  }

  const snapshotPendingQuestions = (): readonly PendingSessionUserQuestion[] =>
    [...pendingUserQuestions.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((q) =>
        Object.freeze({
          questionId: q.questionId,
          callId: q.callId,
          sessionId: q.sessionId,
          sessionTitle: q.sessionTitle,
          questions: q.questions,
          state: q.state,
          createdAt: q.createdAt,
        }),
      )

  const isSessionManagedForQuestions = (sid: string): boolean => {
    if (!sid) return false
    if (managedRouterSessionIds.has(sid)) return true
    if (managedQuestionSessions.has(sid)) return true
    if (attachedDshSessionNodes.has(sid)) return true
    if (sessionBindingRegistry.list().some((b) => b.sessionId === sid)) return true
    const tasks = workBridge.listDshTasks()
    return tasks.some((t) => t.sessionId === sid)
  }

  let disposeUserQuestionWaterfall: (() => void) | null = null
  try {
    const rawCtxOn = (ctx as unknown as { on?: (...args: unknown[]) => unknown }).on
    if (typeof rawCtxOn === 'function') {
      const uqListener = async (
        request: {
          questions?: Array<{
            id?: string
            header?: string
            question?: string
            detail?: string
            options?: Array<{ label?: string; description?: string }>
            multiSelect?: boolean
          }>
          agent?: { id?: string; session?: { id?: string } }
          signal?: AbortSignal
          wait?: { callId?: string; timed?: boolean }
        },
        next: () => Promise<unknown>,
      ) => {
        const passThrough = async (): Promise<unknown> =>
          typeof next === 'function' ? await next() : undefined
        const sid = String(request?.agent?.session?.id || request?.agent?.id || '').trim()
        if (!sid || !isSessionManagedForQuestions(sid)) {
          return await passThrough()
        }
        const items: CapturedUserQuestionItem[] = (Array.isArray(request?.questions) ? request.questions : []).map(
          (q, idx) =>
            Object.freeze({
              id: String(q?.id || `q-${idx + 1}`),
              ...(typeof q?.header === 'string' && q.header ? { header: q.header } : {}),
              question: String(q?.question || ''),
              ...(typeof q?.detail === 'string' && q.detail ? { detail: q.detail } : {}),
              ...(Array.isArray(q?.options)
                ? {
                    options: Object.freeze(
                      q.options.map((o) =>
                        Object.freeze({
                          label: String(o?.label || ''),
                          ...(typeof o?.description === 'string' && o.description ? { description: o.description } : {}),
                        }),
                      ),
                    ),
                  }
                : {}),
              ...(typeof q?.multiSelect === 'boolean' ? { multiSelect: q.multiSelect } : {}),
            }),
        )
        if (items.length === 0) return await passThrough()

        userQuestionSeq += 1
        const callId = typeof request?.wait?.callId === 'string' && request.wait.callId ? request.wait.callId : null
        const questionId = callId || `uq-${sid}-${Date.now()}-${userQuestionSeq}`
        const sessionTitle = managedQuestionSessions.get(sid) || null
        /* Release parallel active execution slot while this worker session waits on user input (R-4). */
        workBridge.markDshTaskWaitState(sid, 'waiting', `等待选择题回复 (${items[0]?.question?.slice(0, 60) || questionId})`)

        const createdAt = Date.now()
        return await new Promise<{
          answers: Array<{ id: string; selected: string[]; custom?: string }>
        }>((resolvePromise, rejectPromise) => {
          let settled = false
          const finishResolve = (ans: {
            answers: Array<{ id: string; selected: string[]; custom?: string }>
            timedOut?: boolean
            userUnreachable?: boolean
            waitedMs?: number
          }) => {
            if (settled) return
            settled = true
            cleanupAbort()
            pendingUserQuestions.delete(questionId)
            workBridge.markDshTaskWaitState(sid, 'running', '选择题已回答，恢复执行')
            notifyUserQuestionListeners()
            resolvePromise(ans)
          }
          const finishReject = (err: unknown) => {
            if (settled) return
            settled = true
            cleanupAbort()
            pendingUserQuestions.delete(questionId)
            workBridge.markDshTaskWaitState(sid, 'running', '选择题已结束')
            notifyUserQuestionListeners()
            rejectPromise(err)
          }
          const onAbort = () => {
            finishReject(new Error('ask_user_question aborted'))
          }
          if (request?.signal) {
            if (request.signal.aborted) {
              onAbort()
              return
            }
            request.signal.addEventListener('abort', onAbort, { once: true })
          }
          const cleanupAbort = () => {
            if (request?.signal) {
              try {
                request.signal.removeEventListener('abort', onAbort)
              } catch {
                /* ignore */
              }
            }
          }
          pendingUserQuestions.set(questionId, {
            questionId,
            callId,
            sessionId: sid,
            sessionTitle,
            questions: Object.freeze(items),
            state: 'open',
            createdAt,
            agent: request?.agent,
            resolve: finishResolve,
            reject: finishReject,
            cleanupAbort,
          })
          workBridge.publishSharedWorkspaceFact({
            originSessionId: sid,
            title: `会话选择题:${sessionTitle || sid}`.slice(0, 64),
            summary: `[ask_user_question|${questionId}] ${items.map((x) => x.question).join(' ; ')}`.slice(0, 320),
            classification: 'dsh-checkpoint',
          })
          notifyUserQuestionListeners()

          /* NON-HIJACKING MIRROR: Immediately invoke next() in parallel so DSH Desktop's native UI
           * (dsh-api-remotes / dsh-client-ui-user-questions) receives the exact untouched native question!
           * Whichever side the user answers first (native UI or Amadeus mirror) wins and clears the other. */
          if (typeof next === 'function') {
            Promise.resolve()
              .then(() => next())
              .then((nativeRes) => {
                if (settled) return
                const r = nativeRes as {
                  answers?: unknown
                  fellThrough?: boolean
                  cancelled?: boolean
                  dismissed?: boolean
                } | null | undefined
                const hasRealAnswers = Array.isArray(r?.answers) && r.answers.length > 0
                const isExplicitCancel = r?.cancelled === true || r?.dismissed === true
                /* Ignore empty fallthrough responses (e.g. headless host / mock fallback { answers: [], fellThrough: true }). */
                if (!r || r.fellThrough === true || (!hasRealAnswers && !isExplicitCancel)) return
                finishResolve(r as { answers: Array<{ id: string; selected: string[]; custom?: string }> })
              })
              .catch((err) => {
                if (settled) return
                const msg = err instanceof Error ? err.message : String(err ?? '')
                const code = err && typeof err === 'object' ? String((err as { code?: unknown }).code ?? '') : ''
                /* Ignore NO_PROVIDER when running headless / in unit tests without a native UI downstream. */
                if (code === 'NO_PROVIDER' || /NO_PROVIDER|no user-questions answerer/i.test(msg)) return
                finishReject(err)
              })
          }
        })
      }
      let unsub: unknown
      try {
        unsub = rawCtxOn.call(ctx, 'user-questions/request', uqListener, { prepend: true, global: true })
      } catch {
        unsub = rawCtxOn.call(ctx, 'user-questions/request', uqListener, { global: true })
      }
      if (typeof unsub === 'function') disposeUserQuestionWaterfall = unsub as () => void
    }
  } catch {
    /* minimal mock Context without waterfall */
  }
  /* Canonical 3-category component deduplication: legacy aliases are hidden from the canonical live catalog view
   * whenever their canonical component is present, while modulateComponentPolicy transparently resolves legacy alias IDs. */
  const LEGACY_TO_CANONICAL_CAP: Readonly<Record<string, string>> = Object.freeze({
    'cap.voice.mic-in': 'cap.input.mic-in',
    'cap.voice.speaker': 'cap.output.voice-speaker',
    'cap.avatar.control': 'cap.output.avatar-control',
    'cap.duplex.turn-manager': 'cap.dialog.turn-manager',
  })
  const catalogSnapshot = (): CompileCatalog => {
    const allEntries = [...listAllComponentEntries().values()]
    const presentCaps = new Set(allEntries.map((e) => e.decl.capabilityId))
    /* Deduplicate superseded legacy capability aliases from the canonical live catalog view
     * while keeping underlying external plugin registrations intact for backward compatibility. */
    const deduped = allEntries.filter((e) => {
      const canonical = LEGACY_TO_CANONICAL_CAP[e.decl.capabilityId]
      return !(canonical && presentCaps.has(canonical))
    })
    return Object.freeze({
      components: Object.freeze(deduped.map((e) => e.decl)),
      pipelines: Object.freeze([]),
      sources: Object.freeze([...sources.values()]),
    })
  }
  const getTotalInFlight = (topologyId?: Id): number => {
    let count = 0
    for (const tracker of activeRuns.values()) {
      if (topologyId !== undefined && tracker.topologyId !== topologyId) continue
      count += tracker.state.inFlightCount + (tracker.state.status === 'running' ? 1 : 0)
    }
    if (topologyId === undefined) {
      for (const edge of mediaEdges.values()) {
        count += edge.metrics().inFlightConsumers
      }
    }
    return count
  }
  const topologyRuntime = createTopologyRuntime({
    principalId,
    getGeneration: () => generation,
    getCatalog: catalogSnapshot,
    limits,
    getInFlightCount: (topologyId) => getTotalInFlight(topologyId),
  })
  const buildGrantsForAudience = (input: AudienceGrantInput): GrantSnapshot => {
    const nowMs = input.nowMs ?? Date.now()
    const cat = catalogSnapshot()
    const isExternal = input.trustTier === 'external-public' || input.trustTier === 'external-trusted'
    const allowSet = input.allowedCapabilities ? new Set(input.allowedCapabilities) : null

    const filteredComponents = cat.components.filter((c) => {
      if (allowSet && !allowSet.has(c.capabilityId)) return false
      if (isExternal) {
        if (c.classifications.some((cls) => PRIVATE_CLASSIFICATIONS.has(cls))) return false
        if (c.category === 'output-channel' && c.audienceScope !== input.audienceScope) return false
      }
      return true
    })
    const allowedSourceIds = new Set(
      filteredComponents
        .filter((c): c is Extract<ComponentDecl, { readonly category: 'input-channel' }> => c.category === 'input-channel')
        .map((c) => c.sourceId),
    )
    const outputScopes = isExternal
      ? [input.audienceScope]
      : [
          ...new Set([
            input.audienceScope,
            ...filteredComponents
              .filter((c): c is Extract<ComponentDecl, { readonly category: 'output-channel' }> => c.category === 'output-channel')
              .map((c) => c.audienceScope),
          ]),
        ]
    return Object.freeze({
      principalId,
      revision: 1,
      expiresAt: nowMs + DEFAULT_MAX_NETWORK_LIFETIME_MS,
      capabilityRefs: Object.freeze(filteredComponents.map((c) => ({ id: c.capabilityId, version: c.version }))),
      sourceIds: Object.freeze(cat.sources.filter((s) => allowedSourceIds.has(s.sourceId)).map((s) => s.sourceId)),
      pipelineIds: Object.freeze([input.pipelineId]),
      networkIds: Object.freeze([]),
      outputScopes: Object.freeze(outputScopes),
    })
  }
  const buildDefaultGrantsForCatalog = (pipelineId: Id, nowMs: number): GrantSnapshot =>
    buildGrantsForAudience({
      pipelineId,
      audienceScope: 'foreground',
      trustTier: 'local-foreground',
      nowMs,
    })
  const controlPlane = createControlPlaneController({
    getCatalog: catalogSnapshot,
    getWorkspace: () => workspace,
    topologyRuntime,
    buildGrants: buildDefaultGrantsForCatalog,
    getGeneration: () => generation,
    getMountedMcpTools: () => workBridge.readSharedWorkspaceSnapshot().mountedMcpTools,
  })
  const topologyLifecycleListeners = new Set<
    (ev: {
      readonly phase: 'mount' | 'amend' | 'stop' | 'run-completed'
      readonly topologyId: Id
      readonly topology?: MountedTopology
      readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
      readonly runOutcome?: {
        readonly ok: boolean
        readonly aborted: boolean
        readonly executedNodes: readonly Id[]
        readonly summary?: string
        readonly handleIds?: readonly Id[]
        readonly error?: string
      }
      readonly actor?: 'model' | 'human' | 'user' | 'config'
      readonly reason?: string
      readonly nowMs: number
    }) => void
  >()

  const notifyTopologyLifecycle = (ev: {
    readonly phase: 'mount' | 'amend' | 'stop' | 'run-completed'
    readonly topologyId: Id
    readonly topology?: MountedTopology
    readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
    readonly runOutcome?: {
      readonly ok: boolean
      readonly aborted: boolean
      readonly executedNodes: readonly Id[]
      readonly summary?: string
      readonly handleIds?: readonly Id[]
      readonly error?: string
    }
    readonly actor?: 'model' | 'human' | 'user' | 'config'
    readonly reason?: string
    readonly nowMs: number
  }): void => {
    for (const fn of [...topologyLifecycleListeners]) {
      try {
        fn(ev)
      } catch {
        /* isolate lifecycle listener */
      }
    }
  }

  let topoActivitySeq = 0
  const publishTopologyWorkspaceActivity = (
    topologyId: Id,
    status: string,
    summary: string,
    nowMs: number,
  ): void => {
    topoActivitySeq += 1
    const safeId = String(topologyId).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 96) || 'topo'
    try {
      workspace.submitActivity(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: `topo-act-${safeId}-${topoActivitySeq}`,
          correlationId: `topo-${safeId}`,
          causationId: null,
          participantId: 'amadeus-topology-runtime',
          principalId,
          sessionId: null,
          personaId,
          generation,
          taskId: null,
          taskRevision: null,
          frameRevision: workspace.snapshot().frameRevision,
          occurredAt: nowMs,
          recordedAt: nowMs,
          expiresAt: nowMs + 300_000,
          kind: 'progress',
          classification: 'dsh-activity-progress',
          provenance: {
            kind: 'fact',
            originId: 'amadeus-topology-runtime',
            evidenceIds: [`topo-${safeId}`],
            summary: summary.slice(0, 200),
          },
          payload: {
            activityId: `topology:${safeId}`,
            status,
            summary: summary.slice(0, 240),
          },
        },
        nowMs,
      )
    } catch {
      /* non-fatal workspace projection */
    }
  }

  const selfPipeline = createSituationalTopologyController({
    principalId,
    getGeneration: () => generation,
    getCatalog: catalogSnapshot,
    topologyRuntime,
    buildGrants: buildDefaultGrantsForCatalog,
    getInFlightCount: () => getTotalInFlight(),
  })

  const finalizeTrackerIfDrained = (runId: Id, tracker: ActiveRunTracker, nowMs: number = Date.now()): void => {
    if (tracker.state.inFlightCount > 0 || tracker.inFlightPromises.size > 0) return
    if (tracker.state.status === 'running' || tracker.state.status === 'admitted' || tracker.state.status === 'cancelling') {
      return
    }
    if (activeRuns.get(runId) === tracker) {
      activeRuns.delete(runId)
    }
    const settledOutcome: SettleDrainOutcome = tracker.topologyId
      ? topologyRuntime.settleDrain(tracker.topologyId, nowMs)
      : Object.freeze({
          settled: true,
          topologyId: runId,
          remainingInFlight: 0,
          receipts: tracker.state.receipts.filter((r) => r.state === 'quiescent'),
        })
    tracker.lastDrainOutcome = settledOutcome
    const waiters = tracker.drainWaiters.splice(0)
    for (const resolveWaiter of waiters) {
      try {
        resolveWaiter(settledOutcome)
      } catch {
        /* isolate waiter */
      }
    }
  }

  const cancelRun = (
    runId: Id,
    requestMessageId: Id,
    reason: string,
    nowMs: number = Date.now(),
  ): readonly ControlReceipt[] => {
    const tracker = activeRuns.get(runId)
    if (tracker === undefined) return []
    tracker.cancelRequestMessageId = requestMessageId
    const res = reduceRun(
      tracker.state,
      {
        type: 'cancel',
        requestMessageId,
        expectedRunRevision: tracker.state.runRevision,
        scope: 'run',
        reason,
        nowMs,
      },
      limits,
    )
    tracker.state = res.state
    for (const effect of res.effects) {
      if (effect.kind === 'cancel-node') {
        tracker.controllers.get(effect.nodeId)?.abort(reason)
      }
    }
    if (tracker.state.inFlightCount === 0 && tracker.inFlightPromises.size === 0) {
      finalizeTrackerIfDrained(runId, tracker, nowMs)
    }
    return res.receipts
  }

  const buildMountedTopologyProjections = () => {
    const allEntries = listAllComponentEntries()
    const compByCap = new Map<Id, ComponentDecl>()
    for (const e of allEntries.values()) compByCap.set(e.decl.capabilityId, e.decl)
    const bindings = sessionBindingRegistry.list()
    return Object.freeze(
      topologyRuntime.listTopologies().map((t) => {
        const watcher = continuousTopologyWatchers.get(t.topologyId)
        const rStats = getOrCreateTopologyRunStats(t.topologyId)
        const nodes = Object.freeze(
          t.pipeline.nodes.map((n) => {
            const capId = n.kind === 'atomic' ? n.capabilityId : n.pipelineRef.id
            const comp = compByCap.get(capId)
            const bindingKey = `topology:${t.topologyId}:${n.nodeId}`
            const binding = bindings.find((b) => b.bindingKey === bindingKey)
            const ns = getOrCreateNodeStats(t.topologyId, n.nodeId)
            return Object.freeze({
              nodeId: n.nodeId,
              instanceId: `${t.topologyId}:${n.nodeId}`,
              capabilityId: capId,
              category: comp?.category ?? ('processing' as const),
              bindingKey,
              boundSessionId: binding?.sessionId ?? ns.boundSessionId ?? null,
              sessionTitle: binding?.sessionTitle ?? ns.sessionTitle ?? null,
              status: ns.status,
              healthState: ns.healthState,
              inFlight: ns.inFlight,
            })
          }),
        )
        const dataEdges = t.pipeline.edges.map((e) => {
          const from = `${e.from.nodeId}.${e.from.port}`
          const to = `${e.to.nodeId}.${e.to.port}`
          const deliveryMode: EdgeDeliveryMode = t.edgeDeliveryModes?.[`${from}->${to}`] ?? 'data'
          const es = getOrCreateEdgeStats(t.topologyId, from, to)
          return Object.freeze({
            relation: e.relation,
            from,
            to,
            deliveryMode,
            handoffCount: es.handoffCount,
            lastHandoffAt: es.lastHandoffAt,
            lastReceiptState: es.lastReceiptState,
          })
        })
        const sessEdges = (t.pipeline.sessionRelations ?? []).map((r) => {
          const from = r.from.nodePath
          const to = 'sessionId' in r.to ? `session:${r.to.sessionId}` : r.to.nodePath
          const es = getOrCreateEdgeStats(t.topologyId, from, to)
          return Object.freeze({
            relation: 'session' as const,
            from,
            to,
            deliveryMode: r.delivery,
            handoffCount: es.handoffCount,
            lastHandoffAt: es.lastHandoffAt,
            lastReceiptState: es.lastReceiptState,
          })
        })
        return Object.freeze({
          topologyId: t.topologyId,
          label: t.label,
          revision: t.revision,
          status: t.status,
          runMode: t.runMode,
          interruptDomain: t.interruptDomain,
          compiledDirectPlanIR: t.compiledDirectPlanIR,
          runsCount: t.runsCount,
          lastRunMs: t.lastRunMs,
          lastRunOutcome: rStats.lastRunOutcome,
          inFlightRunCount: rStats.inFlightRunCount,
          lastSuccessAt: rStats.lastSuccessAt,
          lastFailureAt: rStats.lastFailureAt,
          continuousState: watcher ? watcher.status : null,
          selectedCapabilities: t.selectedCapabilities,
          nodeConfigs: t.nodeConfigs,
          targetBinding: t.targetBinding ?? null,
          loopBack: t.loopBack ?? null,
          nodes,
          edges: Object.freeze([...dataEdges, ...sessEdges]),
        })
      }),
    )
  }

  let controlPlaneRcptSeq = 0
  const makeControlPlaneReceipt = (
    state: ControlReceipt['state'],
    requestMessageId: Id,
    targetId: Id,
    reason: string,
    nowMs: number,
    disposition?: ControlReceipt['disposition'],
  ): ControlReceipt => {
    controlPlaneRcptSeq += 1
    return createReceipt({
      state,
      receiptId: `cp-rcpt-${controlPlaneRcptSeq}-${nowMs}`,
      requestMessageId,
      correlationId: requestMessageId,
      participantId: 'amadeus-control-plane',
      targetId,
      frameRevision: workspace.snapshot().frameRevision,
      generation,
      recordedAt: nowMs,
      ...(disposition ? { disposition } : {}),
      reason,
    })
  }

  const instance = {
    ctx,
    principalId,
    personaId,
    workspace,
    currentGeneration: (): number => generation,
    advanceGeneration: (nowMs: number = Date.now()): number => {
      generation += 1
      workspace.advanceGeneration(generation, nowMs)
      return generation
    },
    registerComponent: (
      decl: ComponentDecl,
      handler: ComponentHandler,
      hooks?: ComponentRegistrationHooks,
    ): (() => void) => {
      if (disposed) return () => {}
      const targetMap = hooks?.builtin ? builtinComponents : components
      const key = `${decl.capabilityId}@${decl.version}`
      const entry = { decl: Object.freeze({ ...decl }), handler, ...(hooks ? { hooks } : {}) }
      targetMap.set(key, entry)
      return () => {
        if (targetMap.get(key) === entry) targetMap.delete(key)
      }
    },
    modulateComponentPolicy: (input: ModulatePolicyInput): ModulatePolicyOutcome => {
      const nowMs = input.nowMs ?? Date.now()
      if (disposed) {
        return Object.freeze({ ok: false, code: 'disposed', message: 'service is disposed', receipts: Object.freeze([]) })
      }
      const resolveEntry = (capId: string) =>
        input.version
          ? getComponentEntry(`${capId}@${input.version}`)
          : [...listAllComponentEntries().values()].find((e) => e.decl.capabilityId === capId)
      const aliasedCap = LEGACY_TO_CANONICAL_CAP[input.capabilityId]
      const entry = resolveEntry(input.capabilityId) ?? (aliasedCap ? resolveEntry(aliasedCap) : undefined)
      if (!entry) {
        return Object.freeze({
          ok: false,
          code: 'not-found',
          message: `component not registered: ${input.capabilityId}`,
          receipts: Object.freeze([]),
        })
      }
      const makeModReceipt = (state: ControlReceipt['state'], reason: string, disposition?: ControlReceipt['disposition']) => {
        modSeq += 1
        return createReceipt({
          state,
          receiptId: `mod-rcpt-${modSeq}-${nowMs}`,
          requestMessageId: input.requestMessageId,
          correlationId: input.requestMessageId,
          participantId: entry.decl.componentId,
          targetId: entry.decl.capabilityId,
          frameRevision: workspace.snapshot().frameRevision,
          generation,
          recordedAt: nowMs,
          ...(disposition ? { disposition } : {}),
          reason,
        })
      }
      const modDecl = entry.decl.control.policyModulation
      if (!modDecl?.supported || typeof entry.hooks?.onPolicyModulation !== 'function') {
        return Object.freeze({
          ok: false,
          code: 'unsupported',
          message: `component ${entry.decl.capabilityId} does not support policyModulation`,
          receipts: Object.freeze([makeModReceipt('unsupported', 'policy-modulation-unsupported')]),
        })
      }
      if (containsSecretKey(input.policy)) {
        return Object.freeze({
          ok: false,
          code: 'secret-crossing',
          message: 'secret fields are forbidden in policy modulation payload',
          receipts: Object.freeze([makeModReceipt('receive', 'secret-crossing', 'rejected')]),
        })
      }
      const maxBytes = modDecl.maxPayloadBytes ?? limits.maxEnvelopeBytes
      if (utf8ByteLength(JSON.stringify(input.policy)) > maxBytes) {
        return Object.freeze({
          ok: false,
          code: 'payload-too-large',
          message: `policy payload exceeds maxPayloadBytes (${maxBytes})`,
          receipts: Object.freeze([makeModReceipt('receive', 'payload-too-large', 'rejected')]),
        })
      }
      if (modDecl.schema !== undefined && !matchesSchema(input.policy, modDecl.schema)) {
        return Object.freeze({
          ok: false,
          code: 'invalid-policy',
          message: 'policy payload does not match component policyModulation schema',
          receipts: Object.freeze([makeModReceipt('receive', 'schema-mismatch', 'rejected')]),
        })
      }
      const receipts: ControlReceipt[] = [makeModReceipt('receive', 'policy-modulation-accepted', 'accepted')]
      const hookResult = entry.hooks.onPolicyModulation(Object.freeze({ ...input.policy }), {
        requestMessageId: input.requestMessageId,
        generation,
        principalId,
        nowMs,
      })
      if (hookResult && hookResult.applied) {
        receipts.push(makeModReceipt('control-applied', hookResult.note ?? 'policy-applied'))
        if (hookResult.quiescent) {
          receipts.push(makeModReceipt('quiescent', hookResult.note ?? 'policy-quiescent'))
        }
      }
      return Object.freeze({
        ok: true,
        receipts: Object.freeze(receipts),
      })
    },
    buildGrantsForAudience,
    evaluateMechanicalSafetyGate: (input: MechanicalSafetyInput): MechanicalSafetyDecision =>
      evaluateMechanicalSafetyGate({
        ...input,
        pendingCheckpoints:
          input.pendingCheckpoints ??
          workBridge.listPendingCheckpoints().map((c) => ({
            checkpointId: c.checkpointId,
            sessionId: c.sessionId,
            toolName: c.toolName,
            kind: c.kind,
            summary: c.summary,
          })),
      }),
    evaluateControlPlane: (
      event: ControlPlaneEvent,
      evalOpts: ControlPlaneEvaluateOptions,
    ): Promise<ControlPlaneOutcome> => controlPlane.evaluateAndApply(event, evalOpts),
    createAsyncReactEngine: (reactOpts: AsyncReactEngineOptions): AsyncReactEngine =>
      createAsyncReactEngine(reactOpts),
    settleTopologyDrain: (topologyId: Id, nowMs?: number): SettleDrainOutcome =>
      topologyRuntime.settleDrain(topologyId, nowMs),
    settleControlFrame: (frameId: Id, nowMs?: number) => selfPipeline.settleControlFrame(frameId, nowMs),
    registerSource: (decl: SourceDecl): (() => void) => {
      if (disposed) return () => {}
      const frozen = Object.freeze({ ...decl })
      sources.set(decl.sourceId, frozen)
      return () => {
        if (sources.get(decl.sourceId) === frozen) sources.delete(decl.sourceId)
      }
    },
    createEdge: <TPayload = unknown>(options: Omit<MediaEdgeOptions, 'principalId'>): MediaEdge<TPayload> => {
      const existing = mediaEdges.get(options.edgeId)
      if (existing !== undefined) existing.dispose()
      const edge = createMediaEdge<TPayload>({
        ...options,
        principalId,
        initialGeneration: options.initialGeneration ?? generation,
      })
      mediaEdges.set(options.edgeId, edge as MediaEdge<unknown>)
      edgeRefCounts.set(options.edgeId, 1)
      return edge
    },
    acquireEdge: <TPayload = unknown>(
      options: Omit<MediaEdgeOptions, 'principalId'>,
    ): { readonly edge: MediaEdge<TPayload>; readonly release: () => void } => {
      let edge = mediaEdges.get(options.edgeId) as MediaEdge<TPayload> | undefined
      if (edge === undefined || edge.metrics().disposed) {
        edge = createMediaEdge<TPayload>({
          ...options,
          principalId,
          initialGeneration: options.initialGeneration ?? generation,
        })
        mediaEdges.set(options.edgeId, edge as MediaEdge<unknown>)
        edgeRefCounts.set(options.edgeId, 1)
      } else {
        edgeRefCounts.set(options.edgeId, (edgeRefCounts.get(options.edgeId) ?? 0) + 1)
      }
      let released = false
      const acquiredEdge = edge
      return {
        edge: acquiredEdge,
        release: () => {
          if (released) return
          released = true
          if (mediaEdges.get(options.edgeId) !== (acquiredEdge as MediaEdge<unknown>)) return
          const nextCount = (edgeRefCounts.get(options.edgeId) ?? 1) - 1
          if (nextCount <= 0) {
            edgeRefCounts.delete(options.edgeId)
            acquiredEdge.dispose()
            mediaEdges.delete(options.edgeId)
          } else {
            edgeRefCounts.set(options.edgeId, nextCount)
          }
        },
      }
    },
    getEdge: <TPayload = unknown>(edgeId: Id): MediaEdge<TPayload> | undefined =>
      mediaEdges.get(edgeId) as MediaEdge<TPayload> | undefined,
    negotiatePortChannel: <TPayload = unknown>(options: {
      readonly channelId: Id
      readonly fromComponentId: Id
      readonly fromPortName: Id
      readonly fromInstanceId?: Id
      readonly toComponentId: Id
      readonly toPortName: Id
      readonly toInstanceId?: Id
      readonly maxQueue?: number
      readonly overflowPolicy?: MediaOverflowPolicy
    }): GuardResult<NegotiatedPortChannel<TPayload>> => {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'Amadeus orchestration service is disposed', retryable: false }
      }
      const allEntries = [...listAllComponentEntries().values()]
      const fromEntry = allEntries.find((e) => e.decl.componentId === options.fromComponentId)
      if (!fromEntry) {
        return {
          ok: false,
          code: 'unsupported',
          message: `source component not registered: ${options.fromComponentId}`,
          retryable: false,
        }
      }
      const toEntry = allEntries.find((e) => e.decl.componentId === options.toComponentId)
      if (!toEntry) {
        return {
          ok: false,
          code: 'unsupported',
          message: `target component not registered: ${options.toComponentId}`,
          retryable: false,
        }
      }
      const existing = negotiatedChannels.get(options.channelId) as NegotiatedPortChannel<TPayload> | undefined
      if (existing && !existing.edge.metrics().disposed) {
        return { ok: true, value: existing }
      }
      const maxFromInst = fromEntry.decl.maxInstances ?? ORCHESTRATION_DEFAULT_LIMITS.maxConcurrent
      const fromInstances = new Set(
        [...negotiatedChannels.values()]
          .filter((c) => c.fromComponentId === options.fromComponentId && !c.edge.metrics().disposed)
          .map((c) => c.fromInstanceId),
      )
      const nextFromId = options.fromInstanceId?.trim() || `${options.fromComponentId}#default`
      if (!fromInstances.has(nextFromId) && fromInstances.size >= maxFromInst) {
        return {
          ok: false,
          code: 'busy',
          message: `component '${options.fromComponentId}' reached maxInstances=${maxFromInst}`,
          retryable: true,
        }
      }
      const res = negotiatePortChannelCore<TPayload>({
        channelId: options.channelId,
        fromComponent: fromEntry.decl,
        fromPortName: options.fromPortName,
        ...(options.fromInstanceId ? { fromInstanceId: options.fromInstanceId } : {}),
        toComponent: toEntry.decl,
        toPortName: options.toPortName,
        ...(options.toInstanceId ? { toInstanceId: options.toInstanceId } : {}),
        principalId,
        initialGeneration: generation,
        ...(options.maxQueue !== undefined ? { maxQueue: options.maxQueue } : {}),
        ...(options.overflowPolicy !== undefined ? { overflowPolicy: options.overflowPolicy } : {}),
      })
      if (!res.ok) return res
      const wrapped: NegotiatedPortChannel<TPayload> = Object.freeze({
        ...res.value,
        release: () => {
          res.value.release()
          if (negotiatedChannels.get(options.channelId) === (wrapped as NegotiatedPortChannel<unknown>)) {
            negotiatedChannels.delete(options.channelId)
          }
          if (mediaEdges.get(options.channelId) === (res.value.edge as MediaEdge<unknown>)) {
            mediaEdges.delete(options.channelId)
          }
        },
      })
      negotiatedChannels.set(options.channelId, wrapped as NegotiatedPortChannel<unknown>)
      mediaEdges.set(options.channelId, res.value.edge as MediaEdge<unknown>)
      return { ok: true, value: wrapped }
    },
    listNegotiatedChannels: (): readonly NegotiatedChannelSummary[] =>
      Object.freeze(
        [...negotiatedChannels.values()]
          .filter((c) => !c.edge.metrics().disposed)
          .map((c) =>
            Object.freeze({
              channelId: c.channelId,
              transport: c.transport,
              fromComponentId: c.fromComponentId,
              fromInstanceId: c.fromInstanceId,
              fromPortName: c.fromPortName,
              toComponentId: c.toComponentId,
              toInstanceId: c.toInstanceId,
              toPortName: c.toPortName,
              classification: c.classification,
              maxFrameBytes: c.maxFrameBytes,
            }),
          ),
      ),
    disposeEdge: (edgeId: Id): void => {
      const edge = mediaEdges.get(edgeId)
      if (edge !== undefined) {
        edge.dispose()
        mediaEdges.delete(edgeId)
        edgeRefCounts.delete(edgeId)
      }
    },
    registerRuntimeHandle: <THandle = unknown>(key: Id, handle: THandle): (() => void) => {
      if (disposed) return () => {}
      if (runtimeHandles.has(key)) {
        runtimeHandleOverwriteCount += 1
      }
      const token = nextRuntimeHandleToken++
      runtimeHandles.set(key, { token, handle })
      let released = false
      return () => {
        if (released) return
        released = true
        const current = runtimeHandles.get(key)
        if (current !== undefined && current.token === token) {
          runtimeHandles.delete(key)
        } else {
          runtimeHandleStaleDisposeIgnoredCount += 1
        }
      }
    },
    getRuntimeHandle: <THandle = unknown>(key: Id): THandle | undefined =>
      runtimeHandles.get(key)?.handle as THandle | undefined,
    runtimeHandleKeys: (): readonly Id[] => Object.freeze([...runtimeHandles.keys()]),
    runtimeHandleMetrics: (): RuntimeHandleMetrics =>
      Object.freeze({
        activeCount: runtimeHandles.size,
        overwriteCount: runtimeHandleOverwriteCount,
        staleDisposeIgnoredCount: runtimeHandleStaleDisposeIgnoredCount,
        keys: Object.freeze([...runtimeHandles.keys()]),
      }),
    catalogSnapshot,
    registeredComponentCount: (): number => components.size,
    dshServiceAvailability: () => workBridge.dshServiceAvailability(),
    getConcurrencyStatus: () => workBridge.getConcurrencyStatus(),
    readSessionPermissionState: (sessionId: string) => workBridge.readSessionPermissionState(sessionId),
    getPermissionCatalog: () => workBridge.getPermissionCatalog(),
    getAmadeusPermissionPreset: () => workBridge.getAmadeusPermissionPreset(),
    setAmadeusPermissionPreset: (preset: string) => workBridge.setAmadeusPermissionPreset(preset),
    setSessionPermissionPreset: (sessionId: string, preset: string) =>
      workBridge.setSessionPermissionPreset(sessionId, preset),
    resolveEffectiveCrossSessionPermission: (
      input: Parameters<typeof workBridge.resolveEffectiveCrossSessionPermission>[0],
    ) => workBridge.resolveEffectiveCrossSessionPermission(input),
    listPendingApprovals: () => workBridge.listPendingApprovals(),
    resolvePendingApproval: (input: Parameters<typeof workBridge.resolvePendingApproval>[0]) =>
      workBridge.resolvePendingApproval(input),
    readSessionTimeline: (sessionId?: string | null) => workBridge.readSessionTimeline(sessionId),
    onApprovalUpdate: (listener: Parameters<typeof workBridge.onApprovalUpdate>[0]) =>
      workBridge.onApprovalUpdate(listener),
    onTimelineUpdate: (listener: Parameters<typeof workBridge.onTimelineUpdate>[0]) =>
      workBridge.onTimelineUpdate(listener),
    listDshWorkspaces: () => workBridge.listDshWorkspaces(),
    attachSessionToWorkspace: (workspaceId: string, sessionId: string) =>
      workBridge.attachSessionToWorkspace(workspaceId, sessionId),
    listDshSessions: (opts?: ListDshSessionsOptions) => workBridge.listDshSessions(opts),
    listMountedDshTools: () => workBridge.listMountedDshTools(),
    listMcpServers: () => workBridge.listMcpServers(),
    listArchivedDshSessionIds: () => workBridge.listArchivedDshSessionIds(),
    archiveDshSession: (sessionId: string, opts?: { readonly stopActivity?: boolean; readonly freeze?: boolean }) =>
      workBridge.archiveDshSession(sessionId, opts),
    unarchiveDshSession: (sessionId: string) => workBridge.unarchiveDshSession(sessionId),
    isDshSessionFrozen: (sessionId: string) => workBridge.isDshSessionFrozen(sessionId),
    getSessionControlCapabilities: () => workBridge.getSessionControlCapabilities(),
    configureDshSession: (input: Parameters<typeof workBridge.configureDshSession>[0]) =>
      workBridge.configureDshSession(input),
    compactDshSession: (sessionId: string) => workBridge.compactDshSession(sessionId),
    executeDshSessionCommand: (input: Parameters<typeof workBridge.executeDshSessionCommand>[0]) =>
      workBridge.executeDshSessionCommand(input),
    listDshSessionSkills: (sessionId?: string | null) => workBridge.listDshSessionSkills(sessionId),
    listDshSessionFileReferences: (sessionId: string, query?: string) =>
      workBridge.listDshSessionFileReferences(sessionId, query),
    observeDshSessionFull: (input: Parameters<typeof workBridge.observeDshSessionFull>[0]) =>
      workBridge.observeDshSessionFull(input),
    searchDshSessions: (query: string) => workBridge.searchDshSessions(query),
    readDshSessionTail: (sessionId: string, maxMessages?: number) =>
      workBridge.readDshSessionTail(sessionId, maxMessages),
    probeSessionLive: (sessionId: string, maxMessages?: number) =>
      workBridge.probeSessionLive(sessionId, maxMessages),
    dispatchDshTask: (input: Parameters<typeof workBridge.dispatchDshTask>[0]) =>
      workBridge.dispatchDshTask(input),
    steerDshTask: (input: Parameters<typeof workBridge.steerDshTask>[0]) =>
      workBridge.steerDshTask(input),
    cancelDshTask: (taskId: string) => workBridge.cancelDshTask(taskId),
    markDshTaskWaitState: (taskIdOrSessionId: string, status: 'waiting' | 'blocked' | 'running', reason?: string) =>
      workBridge.markDshTaskWaitState(taskIdOrSessionId, status, reason),
    cancelDshSession: (sessionId: string, reason?: string) => workBridge.cancelDshSession(sessionId, reason),
    listDshTasks: () => workBridge.listDshTasks(),
    listLiveActivities: () => workBridge.listLiveActivities(),
    listPendingCheckpoints: () => workBridge.listPendingCheckpoints(),
    reviseIntentAndSteer: (input: Parameters<typeof workBridge.reviseIntentAndSteer>[0]) =>
      workBridge.reviseIntentAndSteer(input),
    resolveCheckpoint: (input: Parameters<typeof workBridge.resolveCheckpoint>[0]) =>
      workBridge.resolveCheckpoint(input),
    publishSharedWorkspaceFact: (input: Parameters<typeof workBridge.publishSharedWorkspaceFact>[0]) =>
      workBridge.publishSharedWorkspaceFact(input),
    readSharedWorkspaceSnapshot: () => workBridge.readSharedWorkspaceSnapshot(),
    syncRecentDshSessionsToWorkspace: (limit?: number) =>
      workBridge.syncRecentDshSessionsToWorkspace(limit),
    setActiveClientSessionId: (sessionId: string | null) => workBridge.setActiveClientSessionId(sessionId),
    getActiveClientSessionId: () => workBridge.getActiveClientSessionId(),
    onDshTaskUpdate: (listener: Parameters<typeof workBridge.onDshTaskUpdate>[0]) =>
      workBridge.onDshTaskUpdate(listener),
    onSessionContentEvent: (listener: Parameters<typeof workBridge.onSessionContentEvent>[0]) =>
      workBridge.onSessionContentEvent(listener),
    attachSessionRealtimeWatch: (sessionId: string) => workBridge.attachSessionRealtimeWatch(sessionId),
    detachSessionRealtimeWatch: (sessionId: string) => workBridge.detachSessionRealtimeWatch(sessionId),
    listWatchedSessionIds: () => workBridge.listWatchedSessionIds(),
    onWorkspaceUpdate: (listener: Parameters<typeof workBridge.onWorkspaceUpdate>[0]) =>
      workBridge.onWorkspaceUpdate(listener),
    onCheckpoint: (listener: Parameters<typeof workBridge.onCheckpoint>[0]) =>
      workBridge.onCheckpoint(listener),
    evaluateRouteGate: (input: RouteGateInput): RouteDecision => {
      const allTasks = workBridge.listDshTasks()
      return evaluateRouteGate({
        ...input,
        hasActiveTasks:
          input.hasActiveTasks ??
          allTasks.some((t) => t.status === 'running' || t.status === 'queued'),
        hasActiveClientSession:
          input.hasActiveClientSession ?? Boolean(workBridge.getActiveClientSessionId()),
        hasRecentTasks: input.hasRecentTasks ?? allTasks.length > 0,
        pendingCheckpoints:
          input.pendingCheckpoints ??
          workBridge.listPendingCheckpoints().map((c) => ({
            checkpointId: c.checkpointId,
            sessionId: c.sessionId,
            toolName: c.toolName,
            kind: c.kind,
            summary: c.summary,
          })),
      })
    },
    evaluateSemanticBargeIn: (input: SemanticBargeInInput): SemanticBargeInDecision =>
      evaluateSemanticBargeIn({
        ...input,
        hasPendingCheckpoints:
          input.hasPendingCheckpoints ?? workBridge.listPendingCheckpoints().length > 0,
      }),
    selectSessionStrategy: (input: SessionStrategyInput): SessionStrategyDecision =>
      selectSessionStrategy({
        ...input,
        activeClientSessionId:
          input.activeClientSessionId !== undefined
            ? input.activeClientSessionId
            : workBridge.getActiveClientSessionId(),
      }),
    reconfigureSelfTopology: (input: SelfSituationInput) => selfPipeline.reconfigure(input),
    dispatchControlFrame: (input: {
      readonly kind: ControlFrameKind
      readonly reason: string
      readonly correlationId?: Id
      readonly nowMs?: number
    }) => selfPipeline.dispatchControlFrame(input),
    getSelfPipelineSnapshot: (): SelfPipelineSnapshot => selfPipeline.snapshot(),
    assembleTopology: (
      constraints: TaskConstraints,
      options: Omit<ExecuteGoalOptions, 'runId' | 'lineageId' | 'initialInputs'>,
    ): AssembleResult => {
      const mergedLimits: OrchestrationLimits = { ...limits, ...options.limits }
      const compileCtx: CompileContext = {
        nowMs: options.nowMs,
        expectedGrantRevision: options.grants.revision,
        grants: options.grants,
        baseline: { kind: 'pipeline', id: constraints.targetPipelineId, version: null, revision: 0 },
        catalog: catalogSnapshot(),
        classificationIds: options.classificationIds,
        limits: mergedLimits,
        budgetCaps: {
          run: {
            maxSteps: constraints.maxSteps ?? 64,
            maxWallMs: constraints.maxWallMs ?? 30_000,
            maxTokens: constraints.maxTokens ?? 16_384,
          },
          lineage: {
            maxSteps: 512,
            maxWallMs: 300_000,
            maxTokens: 131_072,
            maxDepth: mergedLimits.maxLineageDepth,
            maxRuns: mergedLimits.maxRunsPerLineage,
            maxExternalJobs: mergedLimits.maxExternalJobs,
          },
          network: {
            maxSteps: 1024,
            maxWallMs: 600_000,
            maxTokens: 262_144,
            maxActiveRuns: mergedLimits.maxActiveRuns,
            maxActiveLineages: mergedLimits.maxActiveLineages,
            maxExternalJobs: mergedLimits.maxExternalJobs,
          },
        },
      }
      return assemblePipeline(constraints, compileCtx)
    },
    synthesizeConstraints: (input: DynamicGoalSynthesisInput) =>
      synthesizeConstraintsFromCatalog(input, catalogSnapshot(), {
        generation,
        createdBy: 'user',
      }),
    mountTopology: (input: {
      readonly topologyId?: Id
      readonly label?: string
      readonly constraints: TaskConstraints
      readonly grants?: GrantSnapshot
      readonly nowMs?: number
      readonly savedTemplateId?: Id | null
    }): MountTopologyOutcome => {
      const nowMs = input.nowMs ?? Date.now()
      const targetId = input.topologyId ?? input.constraints.targetPipelineId
      return topologyRuntime.mount({
        ...input,
        grants: input.grants ?? buildDefaultGrantsForCatalog(targetId, nowMs),
        nowMs,
      })
    },
    amendTopology: (input: {
      readonly topologyId: Id
      readonly expectedRevision: number
      readonly label?: string
      readonly nextConstraints: TaskConstraints
      readonly grants?: GrantSnapshot
      readonly nowMs?: number
    }): AmendTopologyOutcome => {
      const nowMs = input.nowMs ?? Date.now()
      return topologyRuntime.amend({
        ...input,
        grants: input.grants ?? buildDefaultGrantsForCatalog(input.topologyId, nowMs),
        nowMs,
      })
    },
    unmountTopology: (topologyId: Id): UnmountTopologyOutcome => topologyRuntime.unmount(topologyId, Date.now()),
    listMountedTopologyProjections: () => buildMountedTopologyProjections(),
    configureSessionBindingRegistry: (opts?: { readonly filePath?: string | null }) => {
      sessionBindingRegistry.dispose()
      sessionBindingRegistry = createSessionBindingRegistry({ filePath: opts?.filePath ?? null })
      return Object.freeze({ ok: true as const, count: sessionBindingRegistry.list().length })
    },
    upsertSessionBinding: (input: Parameters<SessionBindingRegistry['upsert']>[0]): SessionBindingRecord =>
      sessionBindingRegistry.upsert(input),
    getSessionBinding: (bindingKey: string): SessionBindingRecord | undefined =>
      sessionBindingRegistry.get(bindingKey),
    findSessionBindingBySessionId: (sessionId: string): SessionBindingRecord | undefined =>
      sessionBindingRegistry.findBySessionId(sessionId),
    listSessionBindings: (): readonly SessionBindingRecord[] => sessionBindingRegistry.list(),
    hibernateSessionBinding: (bindingKey: string, nowMs?: number): SessionBindingRecord | null =>
      sessionBindingRegistry.hibernate(bindingKey, nowMs),
    wakeSessionBinding: (
      bindingKey: string,
      resumeFn?: (sessionId: string) => Promise<void> | void,
      nowMs?: number,
    ): Promise<SessionBindingRecord | null> => sessionBindingRegistry.wake(bindingKey, resumeFn, nowMs),
    markSessionBindingCompleted: (bindingKey: string, nowMs?: number): SessionBindingRecord | null =>
      sessionBindingRegistry.markCompleted(bindingKey, nowMs),
    removeSessionBinding: (bindingKey: string): boolean => sessionBindingRegistry.remove(bindingKey),
    configureDynamicComponentsStore: (opts?: { readonly filePath?: string | null }) => {
      dynamicComponentsFilePath = opts?.filePath ? String(opts.filePath).trim() : null
      if (!dynamicComponentsFilePath) {
        return Object.freeze({ ok: true as const, restored: 0 })
      }
      const loaded = loadPersistedDynamicSpecs(dynamicComponentsFilePath)
      let restored = 0
      for (const spec of loaded) {
        const res = instance.registerDynamicComponent(spec, {
          createdBy: 'config',
          permissionPreset: 'danger-full-access',
          skipPersist: true,
        })
        if (res.ok) restored += 1
      }
      return Object.freeze({ ok: true as const, restored })
    },
    registerDynamicComponent: (
      spec: DynamicComponentSpec,
      opts?: {
        readonly permissionPreset?: string
        readonly createdBy?: 'model' | 'user' | 'config'
        readonly hostApprovalVerified?: boolean
        readonly allowedWorkspacePaths?: readonly string[]
        readonly skipPersist?: boolean
        readonly nowMs?: number
      },
    ) => {
      const nowMs = opts?.nowMs ?? Date.now()
      const reqId = `comp-reg-${nowMs}`
      if (disposed) {
        return Object.freeze({
          ok: false as const,
          code: 'disposed',
          message: 'service is disposed',
          receipts: Object.freeze([] as readonly ControlReceipt[]),
        })
      }
      const effPreset = opts?.permissionPreset ?? workBridge.getAmadeusPermissionPreset() ?? 'auto'
      const allowedPaths =
        opts?.allowedWorkspacePaths ??
        workBridge
          .listDshWorkspaces()
          .map((w) => String(w.path || '').trim())
          .filter(Boolean)
      const check = validateDynamicComponentRegistration(spec, {
        permissionPreset: effPreset,
        createdBy: opts?.createdBy ?? 'model',
        hostApprovalVerified: Boolean(opts?.hostApprovalVerified),
        allowedWorkspacePaths: allowedPaths,
      })
      if (!check.ok) {
        return Object.freeze({
          ok: false as const,
          code: check.code,
          ...(check.r5Blocked ? { r5Blocked: true } : {}),
          message: check.message,
          receipts: Object.freeze([
            makeControlPlaneReceipt('receive', reqId, String(spec?.capabilityId || 'unknown'), check.code, nowMs, 'rejected'),
          ]),
        })
      }
      const normalizedSpec: DynamicComponentSpec = Object.freeze({
        ...spec,
        version: String(spec.version || '1.0.0').trim(),
        maxInstances:
          typeof spec.maxInstances === 'number' && Number.isFinite(spec.maxInstances) && spec.maxInstances >= 1
            ? Math.min(16, Math.round(spec.maxInstances))
            : 8,
        createdAt: spec.createdAt ?? nowMs,
      })
      /* Dispose any previous dynamic registration for this capabilityId before hot-replacing. */
      const prev = dynamicComponentEntries.get(normalizedSpec.capabilityId)
      if (prev) {
        try {
          prev.disposeRuntime()
          prev.disposeComp()
          prev.disposeSource()
        } catch {
          /* ignore */
        }
        dynamicComponentEntries.delete(normalizedSpec.capabilityId)
      }
      const artifacts = buildDynamicComponentArtifacts(normalizedSpec, {
        permissionPreset: effPreset,
        createdBy: opts?.createdBy ?? 'model',
        hostApprovalVerified: Boolean(opts?.hostApprovalVerified),
        allowedWorkspacePaths: allowedPaths,
        defaultSchema: AMADEUS_ENVELOPE_SCHEMA,
        invokeMcpTool: async (toolName, args, signal) => {
          const send = channelTransports.get(normalizedSpec.capabilityId)
          if (send) return await send(args, signal)
          const toolsSvc = (ctx as unknown as { get?(name: string): unknown }).get?.('tools') as
            | {
                execute?(exec: Readonly<Record<string, unknown>>): Promise<unknown>
                get?(name: string): { execute?(input: unknown, opts?: { signal?: AbortSignal }): Promise<unknown> } | undefined
              }
            | undefined
          // DSH 0.3+ ToolRuntime.execute takes a typed execution object, not name+args.
          // It runs policy/guards; don't fall back to bypassing them with the raw definition.
          if (toolsSvc && typeof toolsSvc.execute === 'function') {
            return await toolsSvc.execute({ name: toolName, arguments: args, signal, callId: `amadeus-${reqId}` })
          }
          const t = toolsSvc?.get?.(toolName)
          if (t && typeof t.execute === 'function') {
            return await t.execute(args, { signal })
          }
          throw new Error(`mcp tool not available: ${toolName}`)
        },
        onInputEvent: (sourceId, payload, causationId) => {
          void instance.pushTopologySourceEvent(sourceId, payload, {
            ...(causationId ? { causationId } : {}),
            nowMs: Date.now(),
          })
        },
      })
      const disposeSource = artifacts.sourceDecl ? instance.registerSource(artifacts.sourceDecl) : () => {}
      const disposeComp = instance.registerComponent(artifacts.decl, artifacts.handler, { builtin: true })
      dynamicComponentEntries.set(normalizedSpec.capabilityId, {
        spec: normalizedSpec,
        disposeComp,
        disposeSource,
        disposeRuntime: artifacts.disposeRuntime,
      })
      let persisted = false
      if (!opts?.skipPersist && dynamicComponentsFilePath) {
        savePersistedDynamicSpecs(
          dynamicComponentsFilePath,
          [...dynamicComponentEntries.values()].map((e) => e.spec),
        )
        persisted = true
      }
      const receipts = Object.freeze([
        makeControlPlaneReceipt('receive', reqId, normalizedSpec.capabilityId, 'component-register-accepted', nowMs, 'accepted'),
        makeControlPlaneReceipt('control-applied', reqId, normalizedSpec.capabilityId, 'component-registered', nowMs),
      ])
      return Object.freeze({
        ok: true as const,
        component: artifacts.decl,
        spec: normalizedSpec,
        persisted,
        receipts,
      })
    },
    unregisterDynamicComponent: async (capabilityId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }) => {
      const nowMs = opts?.nowMs ?? Date.now()
      const capId = String(capabilityId || '').trim()
      const reqId = `comp-unreg-${capId}-${nowMs}`
      const entry = dynamicComponentEntries.get(capId)
      if (!entry) {
        return Object.freeze({
          ok: false as const,
          code: 'not-found',
          capabilityId: capId,
          message: `dynamic component not found: ${capId}`,
          drainedTopologies: Object.freeze([] as readonly Id[]),
          receipts: Object.freeze([
            makeControlPlaneReceipt('receive', reqId, capId, 'not-found', nowMs, 'rejected'),
          ]),
        })
      }
      const receipts: ControlReceipt[] = [
        makeControlPlaneReceipt('receive', reqId, capId, 'component-unregister-accepted', nowMs, 'accepted'),
      ]
      const drainedTopologies: Id[] = []
      for (const topo of topologyRuntime.listTopologies()) {
        const usesCap =
          topo.selectedCapabilities.includes(capId) || topo.pipeline.nodes.some((n) => n.capabilityId === capId)
        if (!usesCap) continue
        const stopped = instance.stopDynamicTopology({
          topologyId: topo.topologyId,
          actor: 'human',
          reason: opts?.reason ?? `component-unregistered:${capId}`,
          nowMs,
        })
        const drained = await stopped.drainPromise
        drainedTopologies.push(topo.topologyId)
        receipts.push(...stopped.receipts, ...drained.receipts)
      }
      try {
        entry.disposeRuntime()
      } catch {
        /* ignore */
      }
      try {
        entry.disposeComp()
      } catch {
        /* ignore */
      }
      try {
        entry.disposeSource()
      } catch {
        /* ignore */
      }
      dynamicComponentEntries.delete(capId)
      if (dynamicComponentsFilePath) {
        savePersistedDynamicSpecs(
          dynamicComponentsFilePath,
          [...dynamicComponentEntries.values()].map((e) => e.spec),
        )
      }
      receipts.push(makeControlPlaneReceipt('control-applied', reqId, capId, 'component-unregistered', Date.now()))
      if (!receipts.some((r) => r.state === 'quiescent')) {
        receipts.push(makeControlPlaneReceipt('quiescent', reqId, capId, 'component-quiescent', Date.now()))
      }
      return Object.freeze({
        ok: true as const,
        capabilityId: capId,
        drainedTopologies: Object.freeze(drainedTopologies),
        receipts: Object.freeze(receipts),
      })
    },
    listDynamicComponents: (): readonly DynamicComponentSpec[] =>
      Object.freeze([...dynamicComponentEntries.values()].map((e) => e.spec)),
    invokeRegisteredComponent: async (
      capabilityId: Id,
      inputs: Readonly<Record<string, JsonValue>>,
      exec: Parameters<ComponentHandler>[1],
    ): Promise<Readonly<Record<string, JsonValue>> | undefined> => {
      const entry = [...listAllComponentEntries().values()].find((e) => e.decl.capabilityId === capabilityId)
      if (!entry) return undefined
      return await entry.handler(inputs, exec)
    },
    // Browser driver is bound to one registered capability. No credentials cross this seam,
    // and registration cannot replace any built-in speech or route owner.
    configureChannelRuntimeContext: (capabilityId: Id, context: Readonly<Record<string, unknown>>) => {
      const entry = components.get(`${String(capabilityId || '').trim()}@1.0.0`)
      if (!entry || entry.decl.capabilityId.startsWith('cap.cognition.language') || entry.decl.capabilityId.startsWith('cap.output.')) {
        throw new Error('channel runtime context is restricted to an explicitly integrated connector')
      }
      const prior = entry.hooks ?? {}
      ;(entry as { hooks: ComponentRegistrationHooks }).hooks = { ...prior, channelRuntimeContext: Object.freeze({ ...context }) }
    },
    registerChannelTransport: (capabilityId: Id, send: (args: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<unknown>) => {
      const key = String(capabilityId || '').trim()
      if (!key || !components.has(`${key}@1.0.0`)) throw new Error(`channel capability not registered: ${key}`)
      if (channelTransports.has(key)) throw new Error(`channel transport already registered: ${key}`)
      channelTransports.set(key, send)
      return () => { if (channelTransports.get(key) === send) channelTransports.delete(key) }
    },
    invokeTopology: async (
      topologyId: Id,
      payload: Readonly<Record<string, JsonValue>> = {},
      opts?: {
        readonly targetNodeId?: Id
        readonly causationId?: Id
        readonly signal?: AbortSignal
        readonly nowMs?: number
        readonly runtimeContext?: Readonly<Record<string, unknown>>
      },
    ) => {
      const nowMs = opts?.nowMs ?? Date.now()
      let topo = topologyRuntime.getTopology(topologyId)
      if (
        topo &&
        topo.status === 'active' &&
        (topo.runMode === 'continuous' || topo.interruptDomain === 'foreground-dialog') &&
        topo.pipeline.expiresAt <= nowMs + DEFAULT_TOPOLOGY_RENEW_MARGIN_MS
      ) {
        const renewed = topologyRuntime.renewTopologyIfExpiring(topologyId, {
          grants: buildDefaultGrantsForCatalog(topologyId, nowMs),
          nowMs,
        })
        if (renewed.topology) topo = renewed.topology
      }
      const reqId = opts?.causationId ?? `topo-inv-${topologyId}-${nowMs}`
      if (!topo || topo.status !== 'active') {
        return Object.freeze({
          ok: false as const,
          topologyId,
          executedNodes: Object.freeze([] as readonly Id[]),
          roundsExecuted: 0,
          outputs: {} as Record<string, Readonly<Record<string, JsonValue>>>,
          receipts: Object.freeze([
            makeControlPlaneReceipt('receive', reqId, topologyId, 'topology-not-active', nowMs, 'rejected'),
          ]),
          error: `topology ${topologyId} not active`,
        })
      }
      const initialInputs: Record<string, JsonValue> = {}
      const targetNode = opts?.targetNodeId ? String(opts.targetNodeId).trim() : ''
      for (const exp of topo.pipeline.exports) {
        if (exp.direction !== 'in') continue
        if (targetNode && exp.nodeId !== targetNode) continue
        initialInputs[exp.port] = payload
      }
      const receipts: ControlReceipt[] = [
        makeControlPlaneReceipt('receive', reqId, topologyId, 'topology-invoke-accepted', nowMs, 'accepted'),
      ]
      const execOut = await instance.executeMountedTopology(topologyId, initialInputs, {
        causationId: reqId,
        ...(opts?.signal ? { signal: opts.signal } : {}),
        ...(opts?.runtimeContext ? { runtimeContext: opts.runtimeContext } : {}),
      })
      receipts.push(
        makeControlPlaneReceipt(
          'control-applied',
          reqId,
          topologyId,
          execOut.ok ? 'topology-invoke-completed' : (execOut.error || 'topology-invoke-failed'),
          Date.now(),
        ),
      )
      return Object.freeze({
        ok: execOut.ok,
        topologyId,
        revision: topo.revision,
        correlationId: reqId,
        aborted: execOut.aborted,
        executedNodes: execOut.executedNodes,
        roundsExecuted: execOut.roundsExecuted ?? (execOut.ok ? 1 : 0),
        outputs: execOut.outputs ?? {},
        receipts: Object.freeze(receipts),
        ...(execOut.error ? { error: execOut.error } : {}),
      })
    },
    listTopologyComponents: () => {
      const cat = catalogSnapshot()
      const mountedList = buildMountedTopologyProjections()
      return Object.freeze({
        ok: true as const,
        components: Object.freeze(
          cat.components.map((c) =>
            Object.freeze({
              componentId: c.componentId,
              capabilityId: c.capabilityId,
              version: c.version,
              category: c.category,
              maxInstances: c.maxInstances ?? 8,
              activations: c.activations,
              ...(c.category === 'input-channel' ? { sourceId: c.sourceId } : {}),
              ...(c.category === 'output-channel' ? { audienceScope: c.audienceScope } : {}),
              ...(c.capabilityId === 'cap.dialog.turn-manager'
                ? {
                    architectureLayer: 'protocol-subpipeline' as const,
                    replaceable: true,
                    baseLockBoundary: 'generation-and-speaker-mutex-only' as const,
                    subPipelineStages: Object.freeze(['speech-arbiter-policy', 'barge-in-gate', 'overlap-router']),
                  }
                : {}),
              inputs: Object.freeze(
                c.inputs.map((p) =>
                  Object.freeze({
                    name: p.name,
                    eventType: p.eventType,
                    required: p.required,
                    purpose: p.purpose,
                    classification: p.classification,
                    maxPayloadBytes: p.maxPayloadBytes,
                  }),
                ),
              ),
              outputs: Object.freeze(
                c.outputs.map((p) =>
                  Object.freeze({
                    name: p.name,
                    eventType: p.eventType,
                    classification: p.classification,
                    maxPayloadBytes: p.maxPayloadBytes,
                  }),
                ),
              ),
              targetBindingSupported: true,
            }),
          ),
        ),
        mountedTopologies: mountedList,
      })
    },
    pushTopologySourceEvent: async (
      sourceId: Id,
      payload: Readonly<Record<string, JsonValue>>,
      opts?: { readonly causationId?: Id; readonly cursor?: string; readonly nowMs?: number },
    ): Promise<{
      readonly ok: true
      readonly triggeredTopologyIds: readonly Id[]
      readonly skippedReasonByTopology: Readonly<Record<Id, string>>
    }> => {
      const triggered: Id[] = []
      const skipped: Record<Id, string> = {}
      const causationId = String(opts?.causationId || '').trim()
      const eventCursor =
        typeof opts?.cursor === 'string' && opts.cursor.trim()
          ? opts.cursor.trim()
          : typeof payload['cursor'] === 'string' && String(payload['cursor']).trim()
            ? String(payload['cursor']).trim()
            : null
      const runsToAwait: Promise<void>[] = []
      for (const watcher of [...continuousTopologyWatchers.values()]) {
        if (watcher.sourceIds.size > 0 && !watcher.sourceIds.has(sourceId)) continue
        const topo = topologyRuntime.getTopology(watcher.topologyId)
        if (!topo || topo.status !== 'active') {
          continuousTopologyWatchers.delete(watcher.topologyId)
          continue
        }
        /* R-3 causationId anti-loop / dedup guard */
        if (causationId && watcher.seenCausationIds.has(causationId)) {
          skipped[watcher.topologyId] = 'duplicate-causation'
          continue
        }
        /* R-4 in-flight <= 1 per continuous topology */
        if (watcher.inFlight) {
          skipped[watcher.topologyId] = 'in-flight-busy'
          continue
        }
        if (causationId) {
          watcher.seenCausationIds.add(causationId)
          if (watcher.seenCausationIds.size > 256) {
            const first = watcher.seenCausationIds.values().next().value
            if (first !== undefined) watcher.seenCausationIds.delete(first)
          }
        }
        watcher.inFlight = true
        watcher.status = 'running'
        triggered.push(watcher.topologyId)
        const initialInputs: Record<string, JsonValue> = {}
        for (const pIn of topo.pipeline.portsIn) {
          initialInputs[pIn.name] = {
            ...payload,
            sourceId,
            ...(causationId ? { causationId } : {}),
            ...(eventCursor ? { cursor: eventCursor } : {}),
          }
        }
        const runProducedAtMs = Date.now()
        const p = instance
          .executeMountedTopology(watcher.topologyId, initialInputs, {
            ...(causationId ? { causationId } : {}),
          })
          .then((execOut) => {
            watcher.runsCount += 1
            if (execOut.ok && eventCursor) {
              watcher.lastCursor = eventCursor
              durableExecutionStore.advanceContinuousTopologyCursor(watcher.topologyId, eventCursor)
            }
            const handleIds: Id[] = []
            const texts: string[] = []
            for (const outMap of Object.values(execOut.outputs ?? {})) {
              for (const val of Object.values(outMap ?? {})) {
                if (val && typeof val === 'object' && !Array.isArray(val)) {
                  const rec = val as Record<string, JsonValue>
                  if (typeof rec['handleId'] === 'string' && rec['handleId']) handleIds.push(rec['handleId'])
                  if (typeof rec['summary'] === 'string' && rec['summary']) texts.push(rec['summary'])
                  else if (typeof rec['text'] === 'string' && rec['text']) texts.push(rec['text'].slice(0, 240))
                }
              }
            }
            const doneNow = Date.now()
            /* W-3.3 (G7 P-1): Fast-path project critical topology completion/anomaly into liveProjection with real localEventToGwMs! */
            try {
              liveProjection.projectLocalChange({
                eventId: `proj-${watcher.topologyId}-${doneNow}-${watcher.runsCount}`,
                producerId: watcher.topologyId,
                topologyId: watcher.topologyId,
                changeKind: execOut.ok ? 'completed' : 'anomaly',
                salience: execOut.ok ? 0.85 : 0.95,
                summary: (texts[texts.length - 1] || `持续管线 ${watcher.topologyId} 完成一轮事件处理`).slice(0, 200),
                producedAtMs: runProducedAtMs,
                nowMs: doneNow,
              })
            } catch {
              /* non-fatal live projection telemetry */
            }
            const topoComponentIds = new Set<string>()
            for (const n of topo.pipeline.nodes) {
              if (n.kind === 'atomic' && n.capabilityId && n.capabilityVersion) {
                const cid = getComponentEntry(`${n.capabilityId}@${n.capabilityVersion}`)?.decl.componentId
                if (cid) topoComponentIds.add(cid)
              }
            }
            const registeredHandles = workspace.listArtifactHandles(undefined, doneNow)
            const ownedHandles = handleIds
              .map((hid) => registeredHandles.find((h) => h.handleId === hid && topoComponentIds.has(h.sourceComponentId)))
              .filter((h): h is ArtifactHandleMetadata => h !== undefined)
            const primaryOwnedHandle = ownedHandles[0]
            workspace.submitTemporalPacket(
              createTemporalFoldedPacket({
                messageId: `tfp-cont-${watcher.topologyId}-${doneNow}-${watcher.runsCount}`,
                correlationId: causationId || `cont-${watcher.topologyId}`,
                causationId: causationId || null,
                lineageId: watcher.lineageId,
                tier: 'pipeline-pipeline',
                nodeId: watcher.topologyId,
                instanceId: `${watcher.topologyId}:continuous`,
                generation,
                observedAt: doneNow,
                ttlMs: 600_000,
                stage: execOut.ok ? 'waiting-external' : 'failed',
                summary: (texts[texts.length - 1] || `持续管线 ${watcher.topologyId} 完成一轮事件处理`).slice(0, 220),
                provenance: 'fact',
                evidenceIds: ownedHandles.length > 0 ? ownedHandles.map((h) => h.handleId) : [eventCursor || watcher.topologyId],
                ...(primaryOwnedHandle
                  ? { expandRef: { handleId: primaryOwnedHandle.handleId, trustDomain: primaryOwnedHandle.trustDomain } }
                  : {}),
              }),
              { nowMs: doneNow },
            )
            notifyTopologyLifecycle({
              phase: 'run-completed',
              topologyId: watcher.topologyId,
              topology: topo,
              runOutcome: Object.freeze({
                ok: execOut.ok,
                aborted: execOut.aborted,
                executedNodes: execOut.executedNodes,
                ...(texts.length > 0 ? { summary: texts[texts.length - 1] } : {}),
                ...(handleIds.length > 0 ? { handleIds: Object.freeze(handleIds) } : {}),
                ...(execOut.error ? { error: execOut.error } : {}),
              }),
              actor: 'config',
              reason: `source-event:${sourceId}`,
              nowMs: doneNow,
            })
          })
          .catch(() => {
            /* isolate continuous run error */
          })
          .finally(() => {
            watcher.inFlight = false
            watcher.status = 'waiting-external'
          })
        runsToAwait.push(p)
      }
      if (runsToAwait.length > 0) {
        await Promise.all(runsToAwait)
      }
      return Object.freeze({
        ok: true as const,
        triggeredTopologyIds: Object.freeze(triggered),
        skippedReasonByTopology: Object.freeze(skipped),
      })
    },
    emitContinuousSourceEvent: async (
      sourceId: Id,
      payload: Readonly<Record<string, JsonValue>>,
      opts?: { readonly causationId?: Id; readonly cursor?: string; readonly nowMs?: number },
    ) => instance.pushTopologySourceEvent(sourceId, payload, opts),
    getContinuousTopologyStatus: (topologyId: Id) => {
      const w = continuousTopologyWatchers.get(topologyId)
      if (!w) return null
      return Object.freeze({
        topologyId: w.topologyId,
        status: w.status,
        activeExecutionSlots: w.inFlight ? 1 : 0,
        lastCursor: w.lastCursor,
        lineageId: w.lineageId,
        runsCount: w.runsCount,
        sourceIds: Object.freeze([...w.sourceIds]),
      })
    },
    listContinuousTopologies: () =>
      Object.freeze(
        [...continuousTopologyWatchers.values()].map((w) =>
          Object.freeze({
            topologyId: w.topologyId,
            status: w.status,
            activeExecutionSlots: w.inFlight ? 1 : 0,
            lastCursor: w.lastCursor,
            lineageId: w.lineageId,
            runsCount: w.runsCount,
            sourceIds: Object.freeze([...w.sourceIds]),
          }),
        ),
      ),
    reconcileContinuousTopologiesOnBoot: async (opts?: {
      readonly fetchSinceCursor?: (
        sourceId: Id,
        sinceCursor: string | null,
      ) => Promise<{
        readonly ok: boolean
        readonly cursorGap?: boolean
        readonly items?: readonly Readonly<Record<string, JsonValue>>[]
      }>
    }) => {
      const persisted = durableExecutionStore.listContinuousTopologies().filter((c) => c.status !== 'stopped')
      const reconciledIds: Id[] = []
      const cursorGapIds: Id[] = []
      for (const rec of persisted) {
        const prop = rec.proposal as Partial<PlanIRProposalInput>
        if (!Array.isArray(prop?.nodes) || prop.nodes.length === 0) continue
        const mounted = await instance.submitDynamicTopology({
          topologyId: rec.topologyId,
          label: rec.label,
          runMode: 'continuous',
          permissionPreset: 'danger-full-access',
          createdBy: 'config',
          nodes: prop.nodes,
          ...(Array.isArray(prop.edges) ? { edges: prop.edges } : {}),
          ...(Array.isArray(prop.workspaceRelations) ? { workspaceRelations: prop.workspaceRelations } : {}),
          ...(Array.isArray(prop.sessionRelations) ? { sessionRelations: prop.sessionRelations } : {}),
          ...(prop.loopBack !== undefined ? { loopBack: prop.loopBack } : {}),
          ...(prop.targetBinding !== undefined ? { targetBinding: prop.targetBinding } : {}),
        })
        if (!mounted.ok) continue
        const watcher = continuousTopologyWatchers.get(rec.topologyId)
        if (watcher) {
          watcher.lastCursor = rec.lastCursor
          watcher.lineageId = rec.lineageId
          watcher.runsCount = rec.runsCount
          if (rec.lastCursor) watcher.seenCausationIds.add(rec.lastCursor)
        }
        reconciledIds.push(rec.topologyId)
        if (typeof opts?.fetchSinceCursor === 'function') {
          const srcs = rec.sourceIds.length > 0 ? rec.sourceIds : watcher ? [...watcher.sourceIds] : []
          for (const srcId of srcs) {
            const fetched = await opts.fetchSinceCursor(srcId, rec.lastCursor).catch(() => ({ ok: false }))
            if (fetched && 'cursorGap' in fetched && fetched.cursorGap) {
              cursorGapIds.push(rec.topologyId)
              continue
            }
            const items = fetched && fetched.ok && 'items' in fetched && Array.isArray(fetched.items) ? fetched.items : []
            for (const item of items) {
              const cur = typeof item['cursor'] === 'string' && String(item['cursor']).trim() ? String(item['cursor']).trim() : undefined
              if (cur && rec.lastCursor && cur === rec.lastCursor) continue
              await instance.emitContinuousSourceEvent(srcId, item, {
                ...(cur ? { causationId: cur, cursor: cur } : {}),
              })
            }
          }
        }
      }
      return Object.freeze({
        ok: true as const,
        reconciledCount: reconciledIds.length,
        reconciledIds: Object.freeze(reconciledIds),
        cursorGapIds: Object.freeze(cursorGapIds),
      })
    },
    submitDynamicTopology: async (input: Partial<DynamicGoalSynthesisInput> & {
      readonly nodes?: readonly PlanIRNodeProposal[]
      readonly edges?: readonly PlanIREdgeProposal[]
      readonly workspaceRelations?: readonly PlanIRWorkspaceRelationProposal[]
      readonly sessionRelations?: readonly PlanIRSessionRelationProposal[]
      readonly loopBack?: TopologyLoopBackSpec | null
      readonly runMode?: TopologyRunMode
      readonly interruptDomain?: TopologyInterruptDomain
      readonly autoExecute?: boolean
      readonly budget?: Partial<Budget>
      readonly lifetimeMs?: number
      readonly lifetimes?: PlanIRProposalInput['lifetimes']
      readonly permissionPreset?: TopologyPermissionPreset
      readonly riskLevel?: TopologyRiskLevel
      readonly isExternalProbe?: boolean
      readonly approved?: boolean
      readonly approvalId?: string | null
      readonly hostApprovalVerified?: boolean
      readonly workspaceId?: string | null
      readonly defaultWorkspaceId?: string | null
      readonly allowedWorkspaceIds?: readonly string[] | null
      readonly autoTrialRun?: boolean
      readonly trialInputs?: Readonly<Record<string, JsonValue>>
      readonly initialInputs?: Readonly<Record<string, JsonValue>>
      readonly drainAfterTrial?: boolean
      readonly createdBy?: 'model' | 'user' | 'config'
      readonly grants?: GrantSnapshot
      readonly nowMs?: number
    }) => {
      const nowMs = input.nowMs ?? Date.now()
      const effPreset = input.permissionPreset ?? workBridge.getAmadeusPermissionPreset() ?? 'auto'
      const createdBy = input.createdBy ?? 'model'
      const catalog = catalogSnapshot()
      const isDirectPlanIR = Array.isArray(input.nodes) && input.nodes.length > 0

      if (isDirectPlanIR) {
        const proposedNodes = input.nodes!
        const selectedComponents: ComponentDecl[] = []
        const nodeConfigsForGate: Record<string, unknown> = {}
        let firstNodeWorkspaceId: string | null = null
        for (const n of proposedNodes) {
          const found = catalog.components.find(
            (c) => c.capabilityId === n.capabilityId && (!n.version || c.version === n.version),
          )
          if (found && !selectedComponents.includes(found)) selectedComponents.push(found)
          if (n.config && typeof n.config === 'object') {
            nodeConfigsForGate[n.nodeId || n.capabilityId] = n.config
            if (!firstNodeWorkspaceId && typeof n.config['workspaceId'] === 'string' && n.config['workspaceId'].trim()) {
              firstNodeWorkspaceId = n.config['workspaceId'].trim()
            }
          }
          if (n.targetBinding && typeof n.targetBinding === 'object') {
            nodeConfigsForGate[`${n.nodeId || n.capabilityId}:targetBinding`] = n.targetBinding
          }
        }
        const permDecision: TopologyPermissionGateDecision = evaluateTopologyPermissionGate({
          permissionPreset: effPreset,
          riskLevel: input.riskLevel,
          isExternalProbe: input.isExternalProbe,
          approved: createdBy === 'model' ? false : input.approved,
          hostApprovalVerified: Boolean(input.hostApprovalVerified),
          createdBy,
          selectedComponents,
          targetBinding: input.targetBinding ?? null,
          nodeConfigs: nodeConfigsForGate,
          initialInputs: input.initialInputs ?? null,
          trialInputs: input.trialInputs ?? null,
          workspaceId: input.workspaceId ?? firstNodeWorkspaceId ?? null,
          defaultWorkspaceId: input.defaultWorkspaceId ?? null,
          allowedWorkspaceIds: input.allowedWorkspaceIds ?? null,
        })
        if (!permDecision.ok) {
          return Object.freeze({
            ok: false as const,
            code: permDecision.code,
            message: permDecision.message,
            permissionDecision: permDecision,
            compiledDirectPlanIR: true as const,
            receipts: Object.freeze([]) as readonly ControlReceipt[],
          })
        }
        const targetId = input.topologyId ?? `topo-plan-${nowMs}`
        const proposal: PlanIRProposalInput = {
          topologyId: targetId,
          ...(input.label ? { label: input.label } : {}),
          ...(input.goal ? { goal: input.goal } : {}),
          ...(input.runMode ? { runMode: input.runMode } : {}),
          ...(input.interruptDomain ? { interruptDomain: input.interruptDomain } : {}),
          nodes: proposedNodes,
          ...(input.edges ? { edges: input.edges } : {}),
          ...(input.workspaceRelations !== undefined ? { workspaceRelations: input.workspaceRelations } : {}),
          ...(input.sessionRelations ? { sessionRelations: input.sessionRelations } : {}),
          ...(input.loopBack !== undefined ? { loopBack: input.loopBack } : {}),
          ...(input.targetBinding !== undefined ? { targetBinding: input.targetBinding } : {}),
          ...(input.budget ? { budget: input.budget } : {}),
          ...(typeof input.lifetimeMs === 'number' ? { lifetimeMs: input.lifetimeMs } : {}),
          ...(input.lifetimes ? { lifetimes: input.lifetimes } : {}),
          createdBy,
        }
        const mountedRes = topologyRuntime.mountPlanIR({
          proposal,
          grants: input.grants ?? buildDefaultGrantsForCatalog(targetId, nowMs),
          nowMs,
        })
        if (!mountedRes.ok || !mountedRes.topology) {
          return Object.freeze({
            ok: false as const,
            code: mountedRes.code ?? 'compile-rejected',
            message: mountedRes.message ?? 'PlanIR compile rejected',
            rejectReasons: mountedRes.rejectReasons,
            compiledDirectPlanIR: true as const,
            permissionDecision: permDecision,
            receipts: mountedRes.receipts,
          })
        }
        const topo = mountedRes.topology
        if (topo.interruptDomain === 'foreground-dialog' || !selfPipeline.snapshot().mountedTopology) {
          selfPipeline.syncMountedTopology(topo, `topology_submit_plan:${(input.goal || topo.label).slice(0, 64)}`, nowMs)
        }
        publishTopologyWorkspaceActivity(
          topo.topologyId,
          topo.runMode === 'continuous' ? 'waiting-external' : 'active',
          `PlanIR 拓扑 ${topo.topologyId} 已编译挂载（rev=${topo.revision}, mode=${topo.runMode}, domain=${topo.interruptDomain}, 节点=${topo.pipeline.nodes.map((n) => `${n.nodeId}:${n.capabilityId}`).join(', ')}）`,
          nowMs,
        )
        notifyTopologyLifecycle({
          phase: 'mount',
          topologyId: topo.topologyId,
          topology: topo,
          targetBinding: topo.targetBinding ?? null,
          actor: createdBy,
          reason: input.goal || topo.label,
          nowMs,
        })

        if (topo.runMode === 'continuous') {
          const sourceIds = new Set<Id>()
          for (const node of topo.pipeline.nodes) {
            const comp = catalog.components.find((c) => c.capabilityId === node.capabilityId && c.version === node.capabilityVersion)
            if (comp?.category === 'input-channel') sourceIds.add(comp.sourceId)
          }
          const existingPersisted = durableExecutionStore.listContinuousTopologies().find((c) => c.topologyId === topo.topologyId)
          const prevWatcher = continuousTopologyWatchers.get(topo.topologyId)
          const lineageId = prevWatcher?.lineageId ?? existingPersisted?.lineageId ?? `lin-${topo.topologyId}`
          const restoredCursor = prevWatcher?.lastCursor ?? existingPersisted?.lastCursor ?? null
          const restoredRuns = prevWatcher?.runsCount ?? existingPersisted?.runsCount ?? 0
          continuousTopologyWatchers.set(topo.topologyId, {
            topologyId: topo.topologyId,
            sourceIds,
            inFlight: false,
            seenCausationIds: prevWatcher?.seenCausationIds ?? new Set<string>(restoredCursor ? [restoredCursor] : []),
            status: 'waiting-external',
            lastCursor: restoredCursor,
            lineageId,
            runsCount: restoredRuns,
          })
          durableExecutionStore.upsertContinuousTopology({
            topologyId: topo.topologyId,
            label: topo.label,
            proposal: proposal as unknown as Record<string, unknown>,
            sourceIds: [...sourceIds],
            lastCursor: restoredCursor,
            status: 'waiting-external',
            lineageId,
            runsCount: restoredRuns,
            updatedAt: nowMs,
          })
          return Object.freeze({
            ok: true as const,
            compiledDirectPlanIR: true as const,
            runMode: topo.runMode,
            interruptDomain: topo.interruptDomain,
            topology: topo,
            receipts: mountedRes.receipts,
            permissionDecision: permDecision,
          })
        }

        const shouldAutoExecute = input.autoExecute !== false && !input.autoTrialRun
        if (shouldAutoExecute) {
          const runPromise = instance
            .executeMountedTopology(topo.topologyId, input.initialInputs ?? {})
            .then((execOut) => {
              const handleIds: Id[] = []
              const summaries: string[] = []
              for (const [nodeId, outMap] of Object.entries(execOut.outputs ?? {})) {
                for (const val of Object.values(outMap ?? {})) {
                  if (val && typeof val === 'object' && !Array.isArray(val)) {
                    const rec = val as Record<string, JsonValue>
                    if (typeof rec['handleId'] === 'string' && rec['handleId']) handleIds.push(rec['handleId'])
                    const textVal = typeof rec['summary'] === 'string' ? rec['summary'] : typeof rec['text'] === 'string' ? rec['text'] : ''
                    if (textVal) summaries.push(`${nodeId}: ${textVal.slice(0, 180)}`)
                  }
                }
              }
              const summaryText = summaries.length > 0 ? summaries.join(' | ').slice(0, 320) : `执行节点=${execOut.executedNodes.join(',') || 'none'}`
              const doneHandleId = `art-topo-run-${topo.topologyId}-${Date.now()}`
              const doneNow = Date.now()
              const fullSummaryText = summaries.join('\n\n') || summaryText
              workspace.registerArtifactHandle(
                {
                  handleId: doneHandleId,
                  modality: 'text',
                  mimeType: 'text/plain',
                  sourceComponentId: 'amadeus-topology-runtime',
                  capturedAt: doneNow,
                  expiresAt: doneNow + DEFAULT_MAX_NETWORK_LIFETIME_MS,
                  trustDomain: 'local-foreground',
                  summary: summaryText.slice(0, 240),
                  availableRepresentations: ['derived', 'raw'],
                  bytes: utf8ByteLength(fullSummaryText),
                  targetBinding: {
                    topologyId: topo.topologyId,
                    revision: topo.revision,
                    ok: execOut.ok,
                  },
                },
                async (rep) => ({
                  ok: true,
                  handleId: doneHandleId,
                  modality: 'text',
                  mimeType: 'text/plain',
                  representation: rep,
                  text: rep === 'raw' ? fullSummaryText : summaryText,
                  bytes: utf8ByteLength(rep === 'raw' ? fullSummaryText : summaryText),
                  capturedAt: doneNow,
                }),
              )
              if (!handleIds.includes(doneHandleId)) handleIds.push(doneHandleId)
              publishTopologyWorkspaceActivity(
                topo.topologyId,
                execOut.ok ? 'completed' : execOut.aborted ? 'cancelled' : 'error',
                `拓扑 ${topo.topologyId} 运行${execOut.ok ? '完成' : execOut.aborted ? '已取消' : '失败'} [handle=${doneHandleId}] ${summaryText}`,
                Date.now(),
              )
              notifyTopologyLifecycle({
                phase: 'run-completed',
                topologyId: topo.topologyId,
                topology: topo,
                runOutcome: Object.freeze({
                  ok: execOut.ok,
                  aborted: execOut.aborted,
                  executedNodes: execOut.executedNodes,
                  summary: summaryText,
                  handleIds: Object.freeze(handleIds),
                  ...(execOut.error ? { error: execOut.error } : {}),
                }),
                actor: createdBy,
                reason: input.goal || topo.label,
                nowMs: Date.now(),
              })
              return execOut
            })
          return Object.freeze({
            ok: true as const,
            compiledDirectPlanIR: true as const,
            runMode: topo.runMode,
            interruptDomain: topo.interruptDomain,
            topology: topo,
            receipts: mountedRes.receipts,
            permissionDecision: permDecision,
            runPromise,
          })
        }

        let trialOutcome: { readonly ok: boolean; readonly executedNodes?: readonly Id[]; readonly error?: string } | undefined
        let drained = false
        const shouldTrial = Boolean(input.autoTrialRun && permDecision.autoTrialRun)
        if (shouldTrial) {
          const execOut = await instance.executeMountedTopology(
            topo.topologyId,
            input.trialInputs ?? input.initialInputs ?? {},
          )
          trialOutcome = Object.freeze({
            ok: execOut.ok,
            executedNodes: execOut.executedNodes,
            ...(execOut.error ? { error: execOut.error } : {}),
          })
          if (!execOut.ok || input.drainAfterTrial) {
            const stopped = topologyRuntime.unmount(topo.topologyId, Date.now())
            drained = Boolean(stopped.drained)
          }
        }
        return Object.freeze({
          ok: true as const,
          compiledDirectPlanIR: true as const,
          runMode: topo.runMode,
          interruptDomain: topo.interruptDomain,
          topology: topo,
          receipts: mountedRes.receipts,
          permissionDecision: permDecision,
          ...(trialOutcome ? { trialOutcome } : {}),
          ...(shouldTrial ? { drained } : {}),
        })
      }

      /* Thin legacy backward-compatibility fallback when nodes[] is omitted. */
      const legacyGoal = String(input.goal ?? '').trim()
      const synth = synthesizeConstraintsFromCatalog(
        { ...input, goal: legacyGoal } as DynamicGoalSynthesisInput,
        catalog,
        {
          generation,
          createdBy,
        },
      )
      const selectedComponents: ComponentDecl[] = []
      if (synth.ok) {
        selectedComponents.push(synth.matchedInput, synth.matchedOutput)
        for (const capId of synth.constraints.requiredCapabilities ?? []) {
          const found = catalog.components.find((c) => c.capabilityId === capId)
          if (found && !selectedComponents.includes(found)) selectedComponents.push(found)
        }
      }
      const permDecision: TopologyPermissionGateDecision = evaluateTopologyPermissionGate({
        permissionPreset: effPreset,
        riskLevel: input.riskLevel,
        isExternalProbe: input.isExternalProbe,
        approved: createdBy === 'model' ? false : input.approved,
        hostApprovalVerified: Boolean(input.hostApprovalVerified),
        createdBy,
        selectedComponents,
        targetBinding: input.targetBinding ?? null,
        initialInputs: input.initialInputs ?? null,
        trialInputs: input.trialInputs ?? null,
        workspaceId: input.workspaceId ?? null,
        defaultWorkspaceId: input.defaultWorkspaceId ?? null,
        allowedWorkspaceIds: input.allowedWorkspaceIds ?? null,
      })
      if (!permDecision.ok) {
        return Object.freeze({
          ok: false as const,
          code: permDecision.code,
          message: permDecision.message,
          permissionDecision: permDecision,
          receipts: Object.freeze([]) as readonly ControlReceipt[],
        })
      }
      if (!synth.ok) {
        return Object.freeze({
          ok: false as const,
          code: 'synthesize-failed' as const,
          message: synth.message,
          permissionDecision: permDecision,
          receipts: Object.freeze([]) as readonly ControlReceipt[],
        })
      }
      const targetId = input.topologyId ?? synth.constraints.targetPipelineId
      const mountedRes = topologyRuntime.mount({
        topologyId: targetId,
        label: input.label ?? legacyGoal.slice(0, 64),
        constraints: synth.constraints,
        grants: input.grants ?? buildDefaultGrantsForCatalog(targetId, nowMs),
        targetBinding: input.targetBinding ?? null,
        nowMs,
      })
      if (!mountedRes.ok || !mountedRes.topology) {
        return Object.freeze({
          ok: false as const,
          code: mountedRes.code ?? 'compile-rejected',
          message: mountedRes.message ?? 'topology mount rejected',
          reasoning: synth.reasoning,
          permissionDecision: permDecision,
          assembled: mountedRes.assembled,
          receipts: mountedRes.receipts,
        })
      }
      /* Item 5b: Synchronize live mounted topology immediately into selfPipeline.mountedTopology, WorkspaceFrame & live adapters. */
      selfPipeline.syncMountedTopology(mountedRes.topology, `topology_submit:${legacyGoal.slice(0, 64)}`, nowMs)
      publishTopologyWorkspaceActivity(
        mountedRes.topology.topologyId,
        'active',
        `动态拓扑 ${mountedRes.topology.topologyId} 已挂载（rev=${mountedRes.topology.revision}，节点=${mountedRes.topology.pipeline.nodes.map((n) => n.capabilityId).join(', ')}）`,
        nowMs,
      )
      notifyTopologyLifecycle({
        phase: 'mount',
        topologyId: mountedRes.topology.topologyId,
        topology: mountedRes.topology,
        targetBinding: mountedRes.topology.targetBinding ?? null,
        actor: createdBy,
        reason: legacyGoal,
        nowMs,
      })
      let trialOutcome: { readonly ok: boolean; readonly executedNodes?: readonly Id[]; readonly error?: string } | undefined
      let drained = false
      const shouldTrial = Boolean(input.autoTrialRun && permDecision.autoTrialRun)
      if (shouldTrial) {
        const execOut = await instance.executeMountedTopology(
          mountedRes.topology.topologyId,
          input.trialInputs ?? input.initialInputs ?? {},
        )
        trialOutcome = Object.freeze({
          ok: execOut.ok,
          executedNodes: execOut.executedNodes,
          ...(execOut.error ? { error: execOut.error } : {}),
        })
        publishTopologyWorkspaceActivity(
          mountedRes.topology.topologyId,
          execOut.ok ? 'active' : 'error',
          `动态拓扑 ${mountedRes.topology.topologyId} 试跑${execOut.ok ? '成功' : '失败'}（执行节点=${execOut.executedNodes.join(',') || 'none'}）`,
          Date.now(),
        )
        if (!execOut.ok || input.drainAfterTrial) {
          const stopped = topologyRuntime.unmount(mountedRes.topology.topologyId, Date.now())
          drained = Boolean(stopped.drained)
          selfPipeline.syncMountedTopology(null, `topology_trial_drained:${mountedRes.topology.topologyId}`, Date.now())
          notifyTopologyLifecycle({
            phase: 'stop',
            topologyId: mountedRes.topology.topologyId,
            actor: createdBy,
            reason: !execOut.ok ? 'trial-failed-auto-drain' : 'drain-after-trial',
            nowMs: Date.now(),
          })
        }
      }
      return Object.freeze({
        ok: true as const,
        reasoning: synth.reasoning,
        topology: mountedRes.topology,
        receipts: mountedRes.receipts,
        permissionDecision: permDecision,
        ...(trialOutcome ? { trialOutcome } : {}),
        ...(shouldTrial ? { drained } : {}),
      })
    },
    amendDynamicTopology: async (input: Partial<DynamicGoalSynthesisInput> & {
      readonly topologyId: Id
      readonly expectedRevision: number
      readonly nodes?: readonly PlanIRNodeProposal[]
      readonly edges?: readonly PlanIREdgeProposal[]
      readonly workspaceRelations?: readonly PlanIRWorkspaceRelationProposal[]
      readonly sessionRelations?: readonly PlanIRSessionRelationProposal[]
      readonly loopBack?: TopologyLoopBackSpec | null
      readonly runMode?: TopologyRunMode
      readonly interruptDomain?: TopologyInterruptDomain
      readonly budget?: Partial<Budget>
      readonly lifetimeMs?: number
      readonly lifetimes?: PlanIRProposalInput['lifetimes']
      readonly permissionPreset?: TopologyPermissionPreset
      readonly riskLevel?: TopologyRiskLevel
      readonly isExternalProbe?: boolean
      readonly approved?: boolean
      readonly approvalId?: string | null
      readonly hostApprovalVerified?: boolean
      readonly initialInputs?: Readonly<Record<string, JsonValue>>
      readonly trialInputs?: Readonly<Record<string, JsonValue>>
      readonly workspaceId?: string | null
      readonly defaultWorkspaceId?: string | null
      readonly allowedWorkspaceIds?: readonly string[] | null
      readonly createdBy?: 'model' | 'user' | 'config'
      readonly grants?: GrantSnapshot
      readonly nowMs?: number
    }) => {
      const nowMs = input.nowMs ?? Date.now()
      const effPreset = input.permissionPreset ?? workBridge.getAmadeusPermissionPreset() ?? 'auto'
      const createdBy = input.createdBy ?? 'model'
      const existing = topologyRuntime.getTopology(input.topologyId)
      const catalog = catalogSnapshot()
      const isDirectPlanIR = Array.isArray(input.nodes) && input.nodes.length > 0

      if (isDirectPlanIR) {
        const proposedNodes = input.nodes!
        const selectedComponents: ComponentDecl[] = []
        const nodeConfigsForGate: Record<string, unknown> = {}
        let firstNodeWorkspaceId: string | null = null
        for (const n of proposedNodes) {
          const found = catalog.components.find(
            (c) => c.capabilityId === n.capabilityId && (!n.version || c.version === n.version),
          )
          if (found && !selectedComponents.includes(found)) selectedComponents.push(found)
          if (n.config && typeof n.config === 'object') {
            nodeConfigsForGate[n.nodeId || n.capabilityId] = n.config
            if (!firstNodeWorkspaceId && typeof n.config['workspaceId'] === 'string' && n.config['workspaceId'].trim()) {
              firstNodeWorkspaceId = n.config['workspaceId'].trim()
            }
          }
          if (n.targetBinding && typeof n.targetBinding === 'object') {
            nodeConfigsForGate[`${n.nodeId || n.capabilityId}:targetBinding`] = n.targetBinding
          }
        }
        const permDecision: TopologyPermissionGateDecision = evaluateTopologyPermissionGate({
          permissionPreset: effPreset,
          riskLevel: input.riskLevel,
          isExternalProbe: input.isExternalProbe,
          approved: createdBy === 'model' ? false : input.approved,
          hostApprovalVerified: Boolean(input.hostApprovalVerified),
          createdBy,
          selectedComponents,
          targetBinding: input.targetBinding ?? existing?.targetBinding ?? null,
          nodeConfigs: nodeConfigsForGate,
          initialInputs: input.initialInputs ?? null,
          trialInputs: input.trialInputs ?? null,
          workspaceId: input.workspaceId ?? firstNodeWorkspaceId ?? null,
          defaultWorkspaceId: input.defaultWorkspaceId ?? null,
          allowedWorkspaceIds: input.allowedWorkspaceIds ?? null,
        })
        if (!permDecision.ok) {
          return Object.freeze({
            ok: false as const,
            code: permDecision.code,
            message: permDecision.message,
            compiledDirectPlanIR: true as const,
            permissionDecision: permDecision,
            receipts: Object.freeze([]) as readonly ControlReceipt[],
          })
        }
        if (!existing) {
          return Object.freeze({
            ok: false as const,
            code: 'not-found' as const,
            message: `topology not found: ${input.topologyId}`,
            compiledDirectPlanIR: true as const,
            permissionDecision: permDecision,
            receipts: Object.freeze([]) as readonly ControlReceipt[],
          })
        }
        const proposal: PlanIRProposalInput = {
          topologyId: input.topologyId,
          label: input.label ?? existing.label,
          ...(input.goal ? { goal: input.goal } : {}),
          runMode: input.runMode ?? existing.runMode,
          interruptDomain: input.interruptDomain ?? existing.interruptDomain,
          nodes: proposedNodes,
          ...(input.edges ? { edges: input.edges } : {}),
          ...(input.workspaceRelations !== undefined ? { workspaceRelations: input.workspaceRelations } : {}),
          ...(input.sessionRelations ? { sessionRelations: input.sessionRelations } : {}),
          ...(input.loopBack !== undefined ? { loopBack: input.loopBack } : {}),
          ...(input.targetBinding !== undefined ? { targetBinding: input.targetBinding } : {}),
          ...(input.budget ? { budget: input.budget } : {}),
          ...(typeof input.lifetimeMs === 'number' ? { lifetimeMs: input.lifetimeMs } : {}),
          ...(input.lifetimes ? { lifetimes: input.lifetimes } : { lifetimes: existing.lifetimes }),
          createdBy,
        }
        const amended = topologyRuntime.amendPlanIR({
          topologyId: input.topologyId,
          expectedRevision: input.expectedRevision,
          proposal,
          grants: input.grants ?? buildDefaultGrantsForCatalog(input.topologyId, nowMs),
          nowMs,
        })
        if (amended.ok && amended.topology) {
          const topo = amended.topology
          /* Partial drain: abort ONLY in-flight controllers of drainedNodeIds; untouchedNodeIds keep running uninterrupted! */
          const drainedSet = new Set(amended.drainedNodeIds ?? [])
          if (drainedSet.size > 0) {
            for (const tracker of activeRuns.values()) {
              if (tracker.topologyId !== topo.topologyId) continue
              for (const [nid, ctrl] of tracker.controllers.entries()) {
                if (drainedSet.has(nid) && !ctrl.signal.aborted) {
                  ctrl.abort(`partial-hot-amend-r${topo.revision}`)
                }
              }
            }
            void sessionPoolRuntime.disposeTopologyPools(topo.topologyId, [...drainedSet]).catch(() => {})
          }
          if (topo.runMode === 'continuous') {
            const sourceIds = new Set<Id>()
            for (const node of topo.pipeline.nodes) {
              const comp = catalog.components.find((c) => c.capabilityId === node.capabilityId && c.version === node.capabilityVersion)
              if (comp?.category === 'input-channel') sourceIds.add(comp.sourceId)
            }
            const prevWatcher = continuousTopologyWatchers.get(topo.topologyId)
            continuousTopologyWatchers.set(topo.topologyId, {
              topologyId: topo.topologyId,
              sourceIds,
              inFlight: prevWatcher?.inFlight ?? false,
              seenCausationIds: prevWatcher?.seenCausationIds ?? new Set<string>(),
              status: prevWatcher?.inFlight ? 'running' : 'waiting-external',
              lastCursor: prevWatcher?.lastCursor ?? null,
              lineageId: prevWatcher?.lineageId ?? `lin-${topo.topologyId}`,
              runsCount: prevWatcher?.runsCount ?? 0,
            })
            durableExecutionStore.upsertContinuousTopology({
              topologyId: topo.topologyId,
              label: topo.label,
              proposal: proposal as unknown as Record<string, unknown>,
              sourceIds: [...sourceIds],
              lastCursor: prevWatcher?.lastCursor ?? null,
              status: 'waiting-external',
              lineageId: prevWatcher?.lineageId ?? `lin-${topo.topologyId}`,
              runsCount: prevWatcher?.runsCount ?? 0,
              updatedAt: nowMs,
            })
          } else {
            continuousTopologyWatchers.delete(topo.topologyId)
          }
          if (topo.interruptDomain === 'foreground-dialog' || selfPipeline.snapshot().mountedTopology?.topologyId === topo.topologyId) {
            selfPipeline.syncMountedTopology(topo, `topology_amend_plan:${topo.topologyId}`, nowMs)
          }
          publishTopologyWorkspaceActivity(
            topo.topologyId,
            topo.runMode === 'continuous' ? 'waiting-external' : 'active',
            `PlanIR 拓扑 ${topo.topologyId} 已热切换至 rev=${topo.revision}`,
            nowMs,
          )
          notifyTopologyLifecycle({
            phase: 'amend',
            topologyId: topo.topologyId,
            topology: topo,
            targetBinding: topo.targetBinding ?? null,
            actor: createdBy,
            reason: input.goal || existing.label,
            nowMs,
          })
        }
        return Object.freeze({
          ...amended,
          compiledDirectPlanIR: true as const,
          permissionDecision: permDecision,
        })
      }

      const synth = existing
        ? synthesizeConstraintsFromCatalog(
            {
              ...input,
              goal: input.goal || existing.label,
              topologyId: input.topologyId,
            } as DynamicGoalSynthesisInput,
            catalog,
            {
              generation,
              createdBy,
            },
          )
        : null
      const selectedComponents: ComponentDecl[] = []
      if (synth && synth.ok) {
        selectedComponents.push(synth.matchedInput, synth.matchedOutput)
        for (const capId of synth.constraints.requiredCapabilities ?? []) {
          const found = catalog.components.find((c) => c.capabilityId === capId)
          if (found && !selectedComponents.includes(found)) selectedComponents.push(found)
        }
      }
      const permDecision: TopologyPermissionGateDecision = evaluateTopologyPermissionGate({
        permissionPreset: effPreset,
        riskLevel: input.riskLevel,
        isExternalProbe: input.isExternalProbe,
        approved: createdBy === 'model' ? false : input.approved,
        hostApprovalVerified: Boolean(input.hostApprovalVerified),
        createdBy,
        selectedComponents,
        targetBinding: input.targetBinding ?? existing?.targetBinding ?? null,
        initialInputs: input.initialInputs ?? null,
        trialInputs: input.trialInputs ?? null,
        workspaceId: input.workspaceId ?? null,
        defaultWorkspaceId: input.defaultWorkspaceId ?? null,
        allowedWorkspaceIds: input.allowedWorkspaceIds ?? null,
      })
      if (!permDecision.ok) {
        return Object.freeze({
          ok: false as const,
          code: permDecision.code,
          message: permDecision.message,
          permissionDecision: permDecision,
          receipts: Object.freeze([]) as readonly ControlReceipt[],
        })
      }
      if (!existing) {
        return Object.freeze({
          ok: false as const,
          code: 'not-found' as const,
          message: `topology not found: ${input.topologyId}`,
          permissionDecision: permDecision,
          receipts: Object.freeze([]) as readonly ControlReceipt[],
        })
      }
      if (!synth || !synth.ok) {
        return Object.freeze({
          ok: false as const,
          code: 'synthesize-failed' as const,
          message: synth && !synth.ok ? synth.message : 'topology synthesis failed',
          permissionDecision: permDecision,
          receipts: Object.freeze([]) as readonly ControlReceipt[],
        })
      }
      const amended = topologyRuntime.amend({
        topologyId: input.topologyId,
        expectedRevision: input.expectedRevision,
        label: input.label ?? existing.label,
        nextConstraints: synth.constraints,
        grants: input.grants ?? buildDefaultGrantsForCatalog(input.topologyId, nowMs),
        targetBinding: input.targetBinding,
        nowMs,
      })
      if (amended.ok && amended.topology) {
        selfPipeline.syncMountedTopology(amended.topology, `topology_amend:${input.topologyId}`, nowMs)
        publishTopologyWorkspaceActivity(
          amended.topology.topologyId,
          'active',
          `动态拓扑 ${amended.topology.topologyId} 已热切换至 rev=${amended.topology.revision}`,
          nowMs,
        )
        notifyTopologyLifecycle({
          phase: 'amend',
          topologyId: amended.topology.topologyId,
          topology: amended.topology,
          targetBinding: amended.topology.targetBinding ?? null,
          actor: createdBy,
          reason: input.goal || existing.label,
          nowMs,
        })
      }
      return Object.freeze({
        ...amended,
        reasoning: synth.reasoning,
        permissionDecision: permDecision,
      })
    },
    stopDynamicTopology: (
      input:
        | Id
        | {
            readonly topologyId: Id
            readonly actor?: 'model' | 'human' | 'user' | 'background-session'
            readonly reason?: string
            readonly nowMs?: number
          },
      opts?: {
        readonly actor?: 'model' | 'human' | 'user' | 'background-session'
        readonly reason?: string
        readonly nowMs?: number
      },
    ): UnmountTopologyOutcome & {
      readonly actor: 'model' | 'human' | 'background-session'
      readonly reason: string
      readonly drainPromise: Promise<SettleDrainOutcome>
    } => {
      const topologyId = typeof input === 'string' ? input : input.topologyId
      const rawActor = typeof input === 'string' ? (opts?.actor ?? 'human') : (input.actor ?? 'model')
      const actor: 'model' | 'human' | 'background-session' = rawActor === 'user' ? 'human' : rawActor
      const reason = typeof input === 'string' ? (opts?.reason ?? `${actor}-stop-topology`) : (input.reason ?? `${actor}-stop-topology`)
      const nowMs = typeof input === 'string' ? (opts?.nowMs ?? Date.now()) : (input.nowMs ?? Date.now())
      /* R-5 Mechanical Guard: background sessions cannot tear down primary foreground-dialog topology. */
      const existingTopo = topologyRuntime.getTopology(topologyId)
      if (actor === 'background-session' && existingTopo?.interruptDomain === 'foreground-dialog') {
        const reqId = `stop-deny-${topologyId}-${nowMs}`
        return Object.freeze({
          ok: false as const,
          topologyId,
          code: 'permission-denied',
          message: `R-5: background session cannot tear down primary foreground topology (${topologyId})`,
          drained: false,
          receipts: Object.freeze([
            makeControlPlaneReceipt('receive', reqId, topologyId, 'r5-foreground-protected', nowMs, 'rejected'),
          ]),
          actor,
          reason,
          drainPromise: Promise.resolve(
            Object.freeze({
              settled: false,
              topologyId,
              remainingInFlight: 0,
              receipts: Object.freeze([]),
            }),
          ),
        })
      }
      const notifyActor: 'model' | 'human' = actor === 'human' ? 'human' : 'model'
      continuousTopologyWatchers.delete(topologyId)
      durableExecutionStore.markContinuousTopologyStopped(topologyId, nowMs)
      const drainingTrackers: ActiveRunTracker[] = []
      for (const [runId, tracker] of [...activeRuns.entries()]) {
        if (tracker.topologyId !== topologyId) continue
        const reqId = `stop-${topologyId}-${nowMs}`
        cancelRun(runId, reqId, reason, nowMs)
        for (const ctrl of tracker.controllers.values()) {
          if (!ctrl.signal.aborted) ctrl.abort(reason)
        }
        /* R-1 / R-4: Keep tracker alive in activeRuns while nodes are still in-flight so executeMountedTopology
         * dispatches callback-settled to reducer.ts and settles real quiescent only once inFlightCount reaches 0! */
        if (tracker.state.inFlightCount > 0 || tracker.inFlightPromises.size > 0) {
          drainingTrackers.push(tracker)
        } else {
          tracker.controllers.clear()
          activeRuns.delete(runId)
        }
      }
      const outcome = topologyRuntime.unmount(topologyId, nowMs)
      const drainPromise: Promise<SettleDrainOutcome> =
        outcome.drained || drainingTrackers.length === 0
          ? sessionPoolRuntime.disposeTopologyPools(topologyId).then(() =>
              Object.freeze({
                settled: true,
                topologyId,
                remainingInFlight: 0,
                receipts: outcome.receipts,
              }),
            )
          : Promise.all(
              drainingTrackers.map(
                (tr) =>
                  new Promise<SettleDrainOutcome>((resolve) => {
                    if (tr.lastDrainOutcome && tr.state.inFlightCount === 0 && tr.inFlightPromises.size === 0) {
                      resolve(tr.lastDrainOutcome)
                      return
                    }
                    tr.drainWaiters.push(resolve)
                  }),
              ),
            ).then(async (results) => {
              await sessionPoolRuntime.disposeTopologyPools(topologyId)
              const settledNow = topologyRuntime.settleDrain(topologyId, Date.now())
              const mergedReceipts = [
                ...results.flatMap((r) => r.receipts),
                ...settledNow.receipts,
              ]
              const finalSettle = Object.freeze({
                settled: settledNow.remainingInFlight === 0,
                topologyId,
                remainingInFlight: settledNow.remainingInFlight,
                receipts: Object.freeze(mergedReceipts),
              })
              if (finalSettle.settled) {
                const nextActive = topologyRuntime.listTopologies().find((t) => t.status === 'active') ?? null
                selfPipeline.syncMountedTopology(nextActive, `topology_stop:${topologyId}:${reason}:settled`, Date.now())
                publishTopologyWorkspaceActivity(topologyId, 'stopped', `动态拓扑 ${topologyId} 已排干并静止（${reason}）`, Date.now())
                notifyTopologyLifecycle({
                  phase: 'stop',
                  topologyId,
                  actor: notifyActor,
                  reason: `${reason}:settled`,
                  nowMs: Date.now(),
                })
              }
              return finalSettle
            })
      if (outcome.ok && outcome.drained) {
        const nextActive = topologyRuntime.listTopologies().find((t) => t.status === 'active') ?? null
        selfPipeline.syncMountedTopology(nextActive, `topology_stop:${topologyId}:${reason}`, nowMs)
        publishTopologyWorkspaceActivity(topologyId, 'stopped', `动态拓扑 ${topologyId} 已停止并排干（${reason}）`, nowMs)
        notifyTopologyLifecycle({
          phase: 'stop',
          topologyId,
          actor: notifyActor,
          reason,
          nowMs,
        })
      }
      return Object.freeze({
        ...outcome,
        actor,
        reason,
        drainPromise,
      })
    },
    onTopologyLifecycle: (
      listener: (ev: {
        readonly phase: 'mount' | 'amend' | 'stop' | 'run-completed'
        readonly topologyId: Id
        readonly topology?: MountedTopology
        readonly targetBinding?: Readonly<Record<string, JsonValue>> | null
        readonly runOutcome?: {
          readonly ok: boolean
          readonly aborted: boolean
          readonly executedNodes: readonly Id[]
          readonly summary?: string
          readonly handleIds?: readonly Id[]
          readonly error?: string
        }
        readonly actor?: 'model' | 'human' | 'user' | 'config'
        readonly reason?: string
        readonly nowMs: number
      }) => void,
    ): (() => void) => {
      topologyLifecycleListeners.add(listener)
      return () => {
        topologyLifecycleListeners.delete(listener)
      }
    },
    applyRouterForegroundGuard: (targetCtx: Context | Record<string, unknown>, guardConfig?: RouterForegroundGuardConfig) =>
      applyRouterForegroundGuard(targetCtx, guardConfig),
    createRouterForegroundGuard: (guardConfig?: RouterForegroundGuardConfig) => createRouterForegroundGuard(guardConfig),
    listMountedTopologies: (): readonly MountedTopology[] => topologyRuntime.listTopologies(),
    getMountedTopology: (topologyId: Id): MountedTopology | undefined => topologyRuntime.getTopology(topologyId),
    dispatchTopologyNodeControl: async (
      topologyId: Id,
      nodeId: Id,
      cmd: {
        readonly op: 'pause' | 'resume' | 'amend' | 'stop' | 'context'
        readonly requestMessageId?: Id
        readonly payload?: JsonValue
        readonly nowMs?: number
      },
    ): Promise<TopologyNodeControlOutcome> => {
      const nowMs = typeof cmd?.nowMs === 'number' && Number.isFinite(cmd.nowMs) ? cmd.nowMs : Date.now()
      const reqId = cmd?.requestMessageId || `topo-ctrl-${topologyId}-${nodeId}-${nowMs}`
      if (disposed) {
        return Object.freeze({ ok: false, code: 'disposed', message: 'service is disposed', receipts: Object.freeze([]) })
      }
      const topo = topologyRuntime.getTopology(topologyId)
      const node = topo?.pipeline.nodes.find((n) => n.nodeId === nodeId)
      if (!topo || !node || node.kind !== 'atomic') {
        return Object.freeze({
          ok: false,
          code: 'not-found',
          message: `topology node not found: ${topologyId}/${nodeId}`,
          receipts: Object.freeze([makeControlPlaneReceipt('receive', reqId, nodeId, 'topology-node-not-found', nowMs, 'rejected')]),
        })
      }
      const entry = getComponentEntry(`${node.capabilityId}@${node.capabilityVersion}`)
      if (!entry || typeof entry.hooks?.onControl !== 'function') {
        /* R-1: Never fabricate control-applied when runtime node lacks a real control handler; return exact unsupported receipt! */
        return Object.freeze({
          ok: false,
          code: 'unsupported',
          message: `node "${nodeId}" (${node.capabilityId}) does not implement runtime control handler`,
          receipts: Object.freeze([
            makeControlPlaneReceipt('unsupported', reqId, nodeId, 'control-handler-not-implemented', nowMs, 'rejected'),
          ]),
        })
      }
      try {
        const res = await entry.hooks.onControl({
          op: cmd.op,
          requestMessageId: reqId,
          ...(cmd.payload !== undefined ? { payload: cmd.payload } : {}),
          nowMs,
        })
        const receipts =
          Array.isArray(res?.receipts) && res.receipts.length > 0
            ? Object.freeze([...res.receipts])
            : Object.freeze([
                makeControlPlaneReceipt('receive', reqId, nodeId, `node-control:${cmd.op}`, nowMs, res?.ok ? 'accepted' : 'rejected'),
                ...(res?.ok ? [makeControlPlaneReceipt('control-applied', reqId, nodeId, `node-control:${cmd.op}`, nowMs)] : []),
              ])
        return Object.freeze({
          ok: Boolean(res?.ok),
          ...(!res?.ok ? { code: 'control-failed' as const, message: res?.error || 'node control failed' } : {}),
          receipts,
        })
      } catch (err) {
        return Object.freeze({
          ok: false,
          code: 'control-failed',
          message: err instanceof Error ? err.message : String(err),
          receipts: Object.freeze([makeControlPlaneReceipt('receive', reqId, nodeId, 'node-control-exception', nowMs, 'rejected')]),
        })
      }
    },
    saveTopologyTemplate: (input: {
      readonly templateId?: Id
      readonly label: string
      readonly description?: string
      readonly constraints: TaskConstraints
      readonly sourceTopologyId?: Id
    }): SavedTopologyTemplate => topologyRuntime.saveTemplate(input),
    deleteTopologyTemplate: (templateId: Id): boolean => topologyRuntime.deleteTemplate(templateId),
    listTopologyTemplates: (): readonly SavedTopologyTemplate[] => topologyRuntime.listTemplates(),
    executeMountedTopology: async (
      topologyId: Id,
      initialInputs: Readonly<Record<string, JsonValue>> = {},
      options?: ExecuteMountedTopologyOptions,
    ): Promise<{
      readonly ok: boolean
      readonly topologyId: Id
      readonly revision?: number
      readonly elapsedMs?: number
      readonly aborted: boolean
      readonly executedNodes: readonly Id[]
      readonly roundsExecuted?: number
      readonly runState?: RunState
      readonly outputs?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
      readonly error?: string
    }> => {
      const realStartMs = Date.now()
      const clockNow = (): number =>
        typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
          ? options.nowMs + Math.max(0, Date.now() - realStartMs)
          : Date.now()
      const overallStarted = clockNow()
      let topo = topologyRuntime.getTopology(topologyId)
      if (
        topo &&
        topo.status === 'active' &&
        (topo.runMode === 'continuous' || topo.interruptDomain === 'foreground-dialog')
      ) {
        const effGrants = options?.grants ?? buildDefaultGrantsForCatalog(topologyId, overallStarted)
        const grantCap = Math.min(
          topo.lifetimes.grantExpiresAt,
          typeof effGrants.expiresAt === 'number' && Number.isFinite(effGrants.expiresAt)
            ? effGrants.expiresAt
            : topo.lifetimes.grantExpiresAt,
        )
        if (overallStarted >= grantCap) {
          return {
            ok: false,
            topologyId,
            revision: topo.revision,
            aborted: false,
            executedNodes: [] as readonly Id[],
            roundsExecuted: 0,
            error: `grant-expired: external authorization window expired at ${grantCap}`,
          }
        }
        if (topo.pipeline.expiresAt <= overallStarted + DEFAULT_TOPOLOGY_RENEW_MARGIN_MS) {
          const renewed = topologyRuntime.renewTopologyIfExpiring(topologyId, {
            grants: effGrants,
            nowMs: overallStarted,
          })
          if (renewed.grantExpired) {
            return {
              ok: false,
              topologyId,
              revision: topo.revision,
              aborted: false,
              executedNodes: [] as readonly Id[],
              roundsExecuted: 0,
              error: renewed.error || 'grant-expired',
            }
          }
          if (renewed.topology) topo = renewed.topology
        }
      }
      if (!topo || topo.status !== 'active') {
        return {
          ok: false,
          topologyId,
          aborted: false,
          executedNodes: [] as readonly Id[],
          roundsExecuted: 0,
          error: `拓扑 ${topologyId} 未挂载或未激活`,
        }
      }
      if (options?.signal?.aborted) {
        return {
          ok: false,
          topologyId,
          revision: topo.revision,
          aborted: true,
          executedNodes: [] as readonly Id[],
          roundsExecuted: 0,
          error: 'aborted-before-start',
        }
      }
      const maxRounds = topo.loopBack ? Math.max(1, Math.min(5, topo.loopBack.maxRounds)) : 1
      let roundInputs: Record<string, JsonValue> = { ...initialInputs }
      let roundsExecuted = 0
      let lastOutputs: Record<string, Readonly<Record<string, JsonValue>>> = {}
      let lastRunState: RunState | undefined
      let lastAborted = false
      let lastOk = false
      let lastError: string | undefined
      const allExecutedNodes: Id[] = []

      for (let round = 1; round <= maxRounds; round += 1) {
        if (options?.signal?.aborted) {
          lastAborted = true
          lastOk = false
          break
        }
        roundsExecuted = round
        const started = clockNow()
        mountedRunSeq += 1
        const runId = `run-${topologyId}-${started}-${mountedRunSeq}`
        const admitted = admitRun(
          { ok: true, input: topo.pipeline, grantRevision: 1, checksRun: topo.checksRun },
          {
            runId,
            lineageId: `lin-${topologyId}`,
            principalId,
            generation,
            nowMs: started,
            initialInputs: roundInputs,
            activeRunCount: activeRuns.size,
            limits,
          },
        )
        if (!admitted.ok) {
          return {
            ok: false,
            topologyId,
            revision: topo.revision,
            aborted: false,
            executedNodes: Object.freeze([...allExecutedNodes]),
            roundsExecuted,
            error: admitted.message,
          }
        }
        const tracker: ActiveRunTracker = {
          topologyId,
          state: admitted.value,
          controllers: new Map(),
          cancelRequestMessageId: null,
          inFlightPromises: new Set(),
          drainWaiters: [],
          lastDrainOutcome: null,
        }
        activeRuns.set(runId, tracker)
        const collectedOutputs: Record<string, Readonly<Record<string, JsonValue>>> = {}
        const roundExecutedNodes: Id[] = []
        const onExternalAbort = () => {
          for (const ctrl of tracker.controllers.values()) {
            if (!ctrl.signal.aborted) ctrl.abort('external-signal-abort')
          }
          if (tracker.state.status === 'admitted' || tracker.state.status === 'running') {
            tracker.cancelRequestMessageId = `cancel-${runId}`
            tracker.state = reduceRun(
              tracker.state,
              {
                type: 'cancel',
                requestMessageId: tracker.cancelRequestMessageId,
                expectedRunRevision: tracker.state.runRevision,
                scope: 'run',
                reason: 'external-signal-abort',
                nowMs: Date.now(),
              },
              limits,
            ).state
          }
        }
        /* M2-G0: Bounded wall-clock guard prevents hung node handlers from permanently exhausting maxActiveRuns. */
        const maxRunWallMs = Math.max(30_000, Math.min(180_000, (topo.pipeline.budget?.maxWallMs ?? 30_000) * 3))
        const runWallTimer = setTimeout(() => {
          for (const ctrl of tracker.controllers.values()) {
            if (!ctrl.signal.aborted) ctrl.abort('topology-run-wall-timeout')
          }
          if (tracker.state.status === 'admitted' || tracker.state.status === 'running') {
            tracker.cancelRequestMessageId = `timeout-${runId}`
            tracker.state = reduceRun(
              tracker.state,
              {
                type: 'cancel',
                requestMessageId: tracker.cancelRequestMessageId,
                expectedRunRevision: tracker.state.runRevision,
                scope: 'run',
                reason: 'topology-run-wall-timeout',
                nowMs: Date.now(),
              },
              limits,
            ).state
          }
        }, maxRunWallMs)
        if (typeof (runWallTimer as { unref?: () => void }).unref === 'function') {
          ;(runWallTimer as { unref: () => void }).unref()
        }
        options?.signal?.addEventListener('abort', onExternalAbort, { once: true })
        const topoStats = getOrCreateTopologyRunStats(topologyId)
        topoStats.inFlightRunCount += 1
        try {
          while (tracker.state.status === 'admitted' || tracker.state.status === 'running') {
            if (options?.signal?.aborted) {
              onExternalAbort()
              break
            }
            const step = reduceRun(tracker.state, { type: 'dispatch', nowMs: clockNow() }, limits)
            tracker.state = step.state
            if (step.effects.length === 0) break
            await Promise.all(
              step.effects.map((effect) => {
                const p = (async () => {
                  if (effect.kind !== 'invoke-node') return
                  const ns = getOrCreateNodeStats(topologyId, effect.nodeId)
                  const handlerEntry = getComponentEntry(`${effect.capabilityId}@${effect.capabilityVersion}`)
                  if (!handlerEntry) {
                    ns.status = 'error'
                    ns.healthState = 'error'
                    tracker.state = reduceRun(
                      tracker.state,
                      tracker.state.status === 'cancelling'
                        ? {
                            type: 'callback-settled',
                            nodeId: effect.nodeId,
                            attemptId: effect.attemptId,
                            requestMessageId: tracker.cancelRequestMessageId ?? `cancel-${runId}`,
                            nowMs: Date.now(),
                          }
                        : {
                            type: 'node-failed',
                            nodeId: effect.nodeId,
                            attemptId: effect.attemptId,
                            generation: effect.generation,
                            error: `handler unregistered for ${effect.capabilityId}@${effect.capabilityVersion}`,
                            nowMs: Date.now(),
                          },
                      limits,
                    ).state
                    return
                  }
                  const controller = new AbortController()
                  if (options?.signal?.aborted || tracker.state.status === 'cancelling') {
                    controller.abort('external-signal-abort')
                  }
                  tracker.controllers.set(effect.nodeId, controller)
                  ns.inFlight += 1
                  ns.status = 'running'
                  try {
                    const nodeConfig = topo.nodeConfigs?.[effect.nodeId]
                    const nodeTargetBinding = topo.nodeTargetBindings?.[effect.nodeId] ?? topo.targetBinding ?? undefined
                    const outputs = await handlerEntry.handler(effect.inputs, {
                      runId: effect.runId,
                      nodeId: effect.nodeId,
                      attemptId: effect.attemptId,
                      generation: effect.generation,
                      principalId,
                      signal: controller.signal,
                      workspace,
                      service: instance as never,
                      ...(options?.runtimeContext ? { runtimeContext: options.runtimeContext } : {}),
                      ...(handlerEntry.hooks?.channelRuntimeContext ? { runtimeContext: { channel: handlerEntry.hooks.channelRuntimeContext } } : {}),
                      ...(nodeConfig ? { nodeConfig } : {}),
                      ...(nodeTargetBinding ? { nodeTargetBinding } : {}),
                      topologyId,
                      causationId: options?.causationId ?? runId,
                    })
                    if (tracker.state.status === 'cancelling') {
                      ns.status = 'cancelled'
                      tracker.state = reduceRun(
                        tracker.state,
                        {
                          type: 'callback-settled',
                          nodeId: effect.nodeId,
                          attemptId: effect.attemptId,
                          requestMessageId: tracker.cancelRequestMessageId ?? `cancel-${runId}`,
                          nowMs: Date.now(),
                        },
                        limits,
                      ).state
                    } else {
                      ns.status = 'succeeded'
                      ns.healthState = 'healthy'
                      collectedOutputs[effect.nodeId] = outputs
                      roundExecutedNodes.push(effect.nodeId)
                      allExecutedNodes.push(effect.nodeId)
                      const handoffNow = clockNow()
                      /* Automatically mirror external/custom input-channel topology outputs into GW channel bucket + expandRef handle!
                       * Skip internal foreground-dialog studio-turn-in so private user turns NEVER leak into shared activities. */
                      if (
                        handlerEntry.decl.category === 'input-channel' &&
                        topo.interruptDomain !== 'foreground-dialog' &&
                        handlerEntry.decl.capabilityId !== 'cap.studio.turn-in'
                      ) {
                        try {
                          const primaryOut = outputs?.['output'] ?? Object.values(outputs ?? {})[0]
                          const outRec =
                            primaryOut && typeof primaryOut === 'object' && !Array.isArray(primaryOut)
                              ? (primaryOut as Record<string, JsonValue>)
                              : null
                          const rawInText =
                            (typeof outRec?.['text'] === 'string' && outRec['text'].trim()) ||
                            (typeof outRec?.['summary'] === 'string' && outRec['summary'].trim()) ||
                            ''
                          const rawChanId =
                            (typeof nodeConfig?.['channelId'] === 'string' && nodeConfig['channelId'].trim()) ||
                            (typeof outRec?.['channelId'] === 'string' && outRec['channelId'].trim()) ||
                            effect.nodeId
                          const configTd =
                            (typeof nodeConfig?.['trustDomain'] === 'string' && nodeConfig['trustDomain'].trim()) || ''
                          const outTd =
                            (typeof outRec?.['trustDomain'] === 'string' && outRec['trustDomain'].trim()) || ''
                          const rawTd = configTd || outTd || 'external-untrusted'
                          if (rawInText) {
                            const chanBucket = rawChanId.startsWith('channel:') ? rawChanId : `channel:${rawChanId}`
                            const requestedHandleId =
                              (typeof outRec?.['handleId'] === 'string' && outRec['handleId'].trim()) || ''
                            const existingHandle = requestedHandleId
                              ? workspace.listArtifactHandles(undefined, handoffNow).find((h) => h.handleId === requestedHandleId)
                              : undefined
                            const preserveExisting =
                              existingHandle !== undefined &&
                              existingHandle.sourceComponentId === handlerEntry.decl.componentId &&
                              (!configTd || configTd === existingHandle.trustDomain) &&
                              (!outTd || outTd === existingHandle.trustDomain)
                            const isolatedFallbackId = `art-chin-${effect.nodeId}-${runId}-${handoffNow}`
                            const inHandleId = preserveExisting
                              ? existingHandle.handleId
                              : existingHandle
                                ? isolatedFallbackId
                                : requestedHandleId || isolatedFallbackId
                            const effectiveTd = preserveExisting ? existingHandle.trustDomain : rawTd
                            const inPkt = createTemporalFoldedPacket({
                              messageId: `tfp-chin-${topologyId}-${effect.nodeId}-${handoffNow}`,
                              correlationId: options?.causationId ?? runId,
                              causationId: runId,
                              lineageId: `lin-${topologyId}`,
                              tier: 'pipeline-pipeline',
                              nodeId: chanBucket,
                              instanceId: `${topologyId}:${effect.nodeId}`,
                              generation: effect.generation,
                              observedAt: handoffNow,
                              durationMs: Math.max(0, handoffNow - started),
                              ttlMs: 600_000,
                              stage: 'channel-inbound',
                              summary: rawInText.slice(0, 220),
                              provenance: 'fact',
                              evidenceIds: [inHandleId],
                              expandRef: {
                                handleId: inHandleId,
                                availableRepresentations: preserveExisting
                                  ? [...existingHandle.availableRepresentations]
                                  : ['derived', 'raw'],
                                trustDomain: effectiveTd,
                                byteLength: preserveExisting ? existingHandle.bytes : utf8ByteLength(rawInText),
                              },
                            })
                            workspace.submitTemporalPacket(inPkt, {
                              nowMs: handoffNow,
                              bucketKey: chanBucket,
                              ...(preserveExisting
                                ? {}
                                : {
                                    resolver: async (rep) => ({
                                      ok: true,
                                      handleId: inHandleId,
                                      modality: 'text',
                                      mimeType: 'text/plain',
                                      representation: rep,
                                      text: rep === 'raw' ? rawInText : rawInText.slice(0, 220),
                                      bytes: utf8ByteLength(rep === 'raw' ? rawInText : rawInText.slice(0, 220)),
                                      capturedAt: handoffNow,
                                    }),
                                  }),
                            })
                          }
                        } catch {
                          /* non-fatal input-channel GW mirror */
                        }
                      }
                      for (const edge of topo.pipeline.edges) {
                        if (edge.from.nodeId === effect.nodeId) {
                          const from = `${edge.from.nodeId}.${edge.from.port}`
                          const to = `${edge.to.nodeId}.${edge.to.port}`
                          const es = getOrCreateEdgeStats(topologyId, from, to)
                          const prevEdgeTs = es.lastHandoffAt ?? undefined
                          const portOutVal = outputs?.[edge.from.port]
                          const outRec =
                            portOutVal && typeof portOutVal === 'object' && !Array.isArray(portOutVal)
                              ? (portOutVal as Record<string, JsonValue>)
                              : null
                          const edgeHandleId = typeof outRec?.['handleId'] === 'string' ? outRec['handleId'] : undefined
                          const edgeSummary =
                            (typeof outRec?.['summary'] === 'string' && outRec['summary']) ||
                            (typeof outRec?.['text'] === 'string' && outRec['text'].slice(0, 180)) ||
                            `${from} -> ${to}`
                          es.handoffCount += 1
                          es.lastHandoffAt = handoffNow
                          es.lastReceiptState = 'control-applied'
                          es.lastTemporalPacket = createTemporalFoldedPacket({
                            messageId: `tfp-edge-${topologyId}-${effect.nodeId}-${es.handoffCount}-${handoffNow}`,
                            correlationId: options?.causationId ?? runId,
                            causationId: runId,
                            lineageId: `lin-${topologyId}`,
                            tier: 'component-component',
                            nodeId: effect.nodeId,
                            instanceId: `${topologyId}:${effect.nodeId}`,
                            generation: effect.generation,
                            observedAt: handoffNow,
                            previousObservedAt: prevEdgeTs,
                            durationMs: Math.max(0, handoffNow - started),
                            ttlMs: 600_000,
                            stage: 'edge-handoff',
                            summary: edgeSummary.slice(0, 220),
                            provenance: 'fact',
                            evidenceIds: edgeHandleId ? [edgeHandleId] : [runId],
                            ...(edgeHandleId ? { expandRef: { handleId: edgeHandleId, trustDomain: 'local-trusted' } } : {}),
                          })
                        }
                      }
                      tracker.state = reduceRun(
                        tracker.state,
                        {
                          type: 'node-completed',
                          nodeId: effect.nodeId,
                          attemptId: effect.attemptId,
                          generation: effect.generation,
                          outputs,
                          stepsUsed: 1,
                          tokensUsed: 0,
                          nowMs: handoffNow,
                        },
                        limits,
                      ).state
                    }
                  } catch (err) {
                    if (tracker.state.status === 'cancelling') {
                      ns.status = 'cancelled'
                      tracker.state = reduceRun(
                        tracker.state,
                        {
                          type: 'callback-settled',
                          nodeId: effect.nodeId,
                          attemptId: effect.attemptId,
                          requestMessageId: tracker.cancelRequestMessageId ?? `cancel-${runId}`,
                          nowMs: Date.now(),
                        },
                        limits,
                      ).state
                    } else {
                      ns.status = 'error'
                      ns.healthState = 'error'
                      tracker.state = reduceRun(
                        tracker.state,
                        {
                          type: 'node-failed',
                          nodeId: effect.nodeId,
                          attemptId: effect.attemptId,
                          generation: effect.generation,
                          error: err instanceof Error ? err.message : String(err),
                          nowMs: Date.now(),
                        },
                        limits,
                      ).state
                    }
                  } finally {
                    ns.inFlight = Math.max(0, ns.inFlight - 1)
                    tracker.controllers.delete(effect.nodeId)
                  }
                })()
                tracker.inFlightPromises.add(p)
                return p.finally(() => {
                  tracker.inFlightPromises.delete(p)
                  if (tracker.state.status === 'cancelled' && tracker.state.inFlightCount === 0) {
                    finalizeTrackerIfDrained(runId, tracker, Date.now())
                  }
                })
              }),
            )
          }
          const roundElapsedMs = Date.now() - started
          topologyRuntime.recordRun(topologyId, roundElapsedMs)
          lastAborted = Boolean(options?.signal?.aborted || tracker.state.status === 'cancelled')
          lastOk = !lastAborted && tracker.state.status === 'succeeded'
          const outcomeTs = clockNow()
          topoStats.lastRunOutcome = lastAborted ? 'cancelled' : lastOk ? 'succeeded' : 'failed'
          if (lastOk) {
            topoStats.lastSuccessAt = outcomeTs
          } else if (!lastAborted) {
            topoStats.lastFailureAt = outcomeTs
          }
          lastOutputs = collectedOutputs
          lastRunState = tracker.state
          if (!lastOk) {
            const failedNode = Object.values(tracker.state.nodes).find((n) => n.state === 'failed')
            if (failedNode?.error) lastError = failedNode.error
          }
          /* Deliver explicit sessionRelations targeting external sessions once producing nodes finish. */
          if (lastOk && Array.isArray(topo.pipeline.sessionRelations)) {
            const agentsSvc = (
              ctx as unknown as {
                get?(name: string): {
                  get?(sid: string): { inject?(msg: unknown): void } | undefined
                } | undefined
              }
            ).get?.('agents')
            for (const rel of topo.pipeline.sessionRelations) {
              if (!('sessionId' in rel.to)) continue
              const fromOut = collectedOutputs[rel.from.nodePath]
              if (!fromOut) continue
              const parts: string[] = []
              for (const val of Object.values(fromOut)) {
                if (val && typeof val === 'object' && !Array.isArray(val)) {
                  const rec = val as Record<string, JsonValue>
                  if (typeof rec['text'] === 'string' && rec['text']) parts.push(rec['text'].slice(0, rel.maxPayloadBytes))
                  if (typeof rec['handleId'] === 'string' && rec['handleId']) parts.push(`[handle=${rec['handleId']}]`)
                } else if (typeof val === 'string' && val) {
                  parts.push(val.slice(0, rel.maxPayloadBytes))
                }
              }
              const msg = parts.join('\n').trim()
              if (!msg) continue
              const es = getOrCreateEdgeStats(topologyId, rel.from.nodePath, `session:${rel.to.sessionId}`)
              es.lastReceiptState = 'receive'
              try {
                if (rel.delivery === 'inject') {
                  const liveAgent = agentsSvc?.get?.(rel.to.sessionId)
                  if (liveAgent && typeof liveAgent.inject === 'function') {
                    liveAgent.inject({
                      id: `topo-inject-${topologyId}-${round}-${Date.now()}`,
                      content: [{ type: 'text', text: msg }],
                    })
                  } else {
                    await workBridge.steerDshTask({ sessionId: rel.to.sessionId, text: msg })
                  }
                } else if (rel.delivery === 'followup') {
                  await workBridge.dispatchDshTask({
                    sessionId: rel.to.sessionId,
                    title: `Handoff:${topologyId}`,
                    prompt: msg,
                    topologyId,
                  })
                } else {
                  await workBridge.steerDshTask({
                    sessionId: rel.to.sessionId,
                    text: msg,
                  })
                }
                es.handoffCount += 1
                const relNow = Date.now()
                const prevRelTs = es.lastHandoffAt ?? undefined
                es.lastHandoffAt = relNow
                es.lastReceiptState = 'control-applied'
                const relPacket = projectTemporalPacketForTrustDomain(
                  createTemporalFoldedPacket({
                    messageId: `tfp-srel-${topologyId}-${rel.from.nodePath}-${es.handoffCount}-${relNow}`,
                    correlationId: options?.causationId ?? runId,
                    causationId: runId,
                    lineageId: `lin-${topologyId}`,
                    tier: 'pipeline-pipeline',
                    nodeId: rel.from.nodePath,
                    instanceId: `${topologyId}:${rel.from.nodePath}`,
                    generation,
                    observedAt: relNow,
                    previousObservedAt: prevRelTs,
                    durationMs: Math.max(0, relNow - started),
                    ttlMs: 600_000,
                    stage: `session-${rel.delivery}`,
                    summary: `[${rel.delivery}] ${rel.from.nodePath} -> session:${rel.to.sessionId}: ${msg.slice(0, 140)}`,
                    provenance: 'fact',
                    evidenceIds: [runId],
                  }),
                  'local-foreground',
                )
                es.lastTemporalPacket = relPacket
                workspace.submitTemporalPacket(relPacket, { nowMs: relNow })
                try {
                  workBridge.publishSharedWorkspaceFact({
                    originSessionId: rel.to.sessionId,
                    title: `跨会话投递:${topologyId}`.slice(0, 64),
                    summary: `[${rel.delivery}] ${rel.from.nodePath} -> session:${rel.to.sessionId}: ${msg.slice(0, 180)}`,
                    classification: 'dsh-activity-progress',
                  })
                } catch {
                  /* non-fatal workspace projection */
                }
              } catch {
                es.lastReceiptState = 'rejected'
                /* isolate external session delivery failure */
              }
            }
          }
        } finally {
          topoStats.inFlightRunCount = Math.max(0, topoStats.inFlightRunCount - 1)
          clearTimeout(runWallTimer)
          options?.signal?.removeEventListener('abort', onExternalAbort)
          if (tracker.state.inFlightCount === 0 && tracker.inFlightPromises.size === 0) {
            finalizeTrackerIfDrained(runId, tracker, Date.now())
            activeRuns.delete(runId)
          }
        }

        if (!lastOk || !topo.loopBack || round >= maxRounds) {
          break
        }
        /* Check loopBack convergence exit predicate before scheduling next bounded round. */
        const lb = topo.loopBack
        const fromOutMap = collectedOutputs[lb.fromNodeId]
        const fromPrimary = fromOutMap ? (fromOutMap['output'] ?? Object.values(fromOutMap)[0]) : undefined
        if (lb.exitField && fromPrimary && typeof fromPrimary === 'object' && !Array.isArray(fromPrimary)) {
          const val = (fromPrimary as Record<string, JsonValue>)[lb.exitField]
          const matchedExit = lb.exitValue !== undefined ? val === lb.exitValue : Boolean(val)
          if (matchedExit) break
        }
        const nextInputs: Record<string, JsonValue> = { ...initialInputs }
        if (fromPrimary !== undefined) {
          for (const exp of topo.pipeline.exports) {
            if (exp.direction === 'in' && exp.nodeId === lb.toNodeId) {
              nextInputs[exp.port] = fromPrimary
            }
          }
        }
        roundInputs = nextInputs
      }

      return {
        ok: lastOk,
        topologyId,
        revision: topo.revision,
        elapsedMs: Date.now() - overallStarted,
        aborted: lastAborted,
        executedNodes: Object.freeze(allExecutedNodes.slice(0, maxRounds === 1 ? allExecutedNodes.length : allExecutedNodes.length)),
        roundsExecuted,
        ...(lastRunState ? { runState: lastRunState } : {}),
        outputs: lastOutputs,
        ...(lastError ? { error: lastError } : {}),
      }
    },
    listDshModels: async (): Promise<readonly DshDiscoveredModel[]> => {
      const llm = (ctx as unknown as { get(name: 'llm'): LlmRuntime | undefined }).get('llm')
      if (llm === undefined || typeof llm.listProviders !== 'function') return []
      const out: DshDiscoveredModel[] = []
      const providers = llm.listProviders()
      for (const p of providers) {
        let models: readonly {
          id: string
          name?: string
          inputModalities?: readonly string[]
          contextWindow?: number
          maxContextTokens?: number
          contextLength?: number
          reasoningEfforts?: readonly string[]
          supportedReasoningEfforts?: readonly string[]
        }[] = []
        try {
          if (typeof llm.listModels === 'function') {
            models = (await llm.listModels(p.id)) as unknown as typeof models
          }
        } catch {
          models = []
        }
        for (const m of models) {
          /* Respect DSH 0.3.0-rc.1 LlmModelInfo contract: explicit inputModalities omission is negative capability! */
          const hasDeclaredModalities = Array.isArray(m.inputModalities) && m.inputModalities.length > 0
          const inputModalities = hasDeclaredModalities
            ? Object.freeze(m.inputModalities!.map((x) => String(x)))
            : undefined
          const supportsImage = hasDeclaredModalities
            ? m.inputModalities!.includes('image')
            : /flash|vision|vl|4o|gemini|claude/i.test(m.id)
          const rawCtxWin = m.contextWindow ?? m.maxContextTokens ?? m.contextLength
          const contextWindow =
            typeof rawCtxWin === 'number' && Number.isFinite(rawCtxWin) && rawCtxWin > 0 ? Math.round(rawCtxWin) : undefined
          const rawEfforts = Array.isArray(m.reasoningEfforts)
            ? m.reasoningEfforts
            : Array.isArray(m.supportedReasoningEfforts)
              ? m.supportedReasoningEfforts
              : undefined
          const reasoningEfforts =
            rawEfforts && rawEfforts.length > 0 ? Object.freeze(rawEfforts.map((x) => String(x))) : undefined
          out.push({
            provider: p.id,
            providerName: p.name ?? p.id,
            model: m.id,
            modelName: m.name ?? m.id,
            supportsImage,
            ...(inputModalities ? { inputModalities } : {}),
            ...(contextWindow !== undefined ? { contextWindow } : {}),
            ...(reasoningEfforts ? { reasoningEfforts } : {}),
          })
        }
      }
      return out
    },
    admitImageAttachment: async (input: {
      readonly dataBase64: string
      readonly mediaType?: string
      readonly name?: string
    }): Promise<{ readonly ok: boolean; readonly attachment?: Record<string, unknown>; readonly error?: string }> => {
      const attachmentsSvc = (ctx as unknown as {
        get(name: 'attachments'):
          | {
              saveImage?(req: { data: Uint8Array; mediaType: string; name?: string }): Promise<Record<string, unknown>>
              admitPromptContent?(parts: readonly Record<string, unknown>[]): Promise<readonly Record<string, unknown>[]>
            }
          | undefined
      }).get('attachments')
      const cleanB64 = String(input?.dataBase64 || '').replace(/^data:[^,]+,/, '').trim()
      if (!cleanB64) return { ok: false, error: 'empty-image-base64' }
      const mediaType = String(input?.mediaType || 'image/jpeg').trim()
      if (!attachmentsSvc) {
        return { ok: false, error: 'dsh-attachments-service-unavailable' }
      }
      try {
        if (typeof attachmentsSvc.saveImage === 'function') {
          const buf = Buffer.from(cleanB64, 'base64')
          const ref = await attachmentsSvc.saveImage({
            data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            mediaType,
            ...(input.name ? { name: input.name } : {}),
          })
          return { ok: true, attachment: ref }
        }
        if (typeof attachmentsSvc.admitPromptContent === 'function') {
          const admitted = await attachmentsSvc.admitPromptContent([
            { type: 'image', data: cleanB64, mediaType, ...(input.name ? { name: input.name } : {}) },
          ])
          const first = admitted[0] as { readonly attachment?: Record<string, unknown> } | undefined
          if (first?.attachment) return { ok: true, attachment: first.attachment }
        }
        return { ok: false, error: 'dsh-attachments-no-admit-method' }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    registerArtifactHandle: (
      meta: ArtifactHandleMetadata,
      resolver?: ArtifactHandleResolver,
      nowMs?: number,
    ): GuardResult<ArtifactHandleMetadata> => workspace.registerArtifactHandle(meta, resolver, nowMs),
    readArtifactHandle: (
      handleId: Id,
      representation?: ArtifactRepresentation,
      nowMs?: number,
      callerTrustDomain?: string,
    ): Promise<ArtifactDereferenceResult> => workspace.readArtifactHandle(handleId, representation, nowMs, callerTrustDomain),
    getWorkspaceSpotlight: (): WorkspaceSpotlight => workspace.getSpotlight(),
    submitTemporalPacket: (
      packet: TemporalFoldedPacket,
      opts?: Parameters<GlobalWorkspace['submitTemporalPacket']>[1],
    ) => workspace.submitTemporalPacket(packet, opts),
    listRecentTemporalPackets: (limit?: number) => workspace.listRecentTemporalPackets(limit),
    listTemporalBucketSummary: (): Readonly<Record<string, TemporalBucketSummaryEntry>> =>
      workspace.listTemporalBucketSummary(),
    listTemporalBucketPackets: (bucketKey: string, limit?: number): readonly TemporalFoldedPacket[] =>
      workspace.listTemporalBucketPackets(bucketKey, limit),
    queryAndExpandWorkspaceContext: (input?: WorkspaceContextQueryInput): Promise<WorkspaceContextQueryResult> =>
      workspace.queryAndExpandWorkspaceContext({
        ...input,
        inspectNode:
          input?.inspectNode ??
          (async (nodeId, q) => {
            if (!nodeRegistry.getNode(nodeId)) return null
            const res = await nodeRegistry.inspectNode(nodeId, {
              ...(q?.cursor !== undefined ? { cursor: String(q.cursor) } : {}),
              maxItems: q?.maxItems ?? 6,
            })
            if (!res) return null
            const sliceObj = res.slice && typeof res.slice === 'object' ? (res.slice as Record<string, unknown>) : null
            const summaryText =
              typeof res.slice === 'string'
                ? res.slice
                : typeof sliceObj?.['summary'] === 'string'
                  ? sliceObj['summary']
                  : res.slice !== undefined
                    ? JSON.stringify(res.slice).slice(0, 800)
                    : undefined
            const itemsList = Array.isArray(res.slice)
              ? res.slice
              : Array.isArray(sliceObj?.['items'])
                ? (sliceObj['items'] as readonly unknown[])
                : undefined
            return {
              ok: Boolean(res.ok),
              ...(summaryText ? { summary: summaryText } : {}),
              ...(itemsList ? { items: itemsList } : {}),
            }
          }),
      }),
    setLanguageComposer: (composer: ChannelLanguageComposerFn | null): void => {
      registeredLanguageComposer = typeof composer === 'function' ? composer : null
    },
    activeDrillDown: (input?: ActiveDrillDownInput): Promise<ActiveDrillDownResult> =>
      workspace.activeDrillDown(input),
    revokeEvidence: (evidenceId: Id, nowMs?: number): void => {
      workspace.revokeEvidence(evidenceId, nowMs)
      reflexDegraded.invalidateEvidence(evidenceId, 'workspace-revoked')
    },
    composeChannelLanguage: async (req: ChannelLanguageComposeRequest): Promise<ChannelLanguageComposeResult> =>
      builtinComponentsRuntime.composeChannelLanguage(req),
    setCircuitBreakerState: (patch: Partial<CircuitBreakerState>): CircuitBreakerState => {
      if (typeof patch?.gwUnavailable === 'boolean') {
        circuitBreakerState.gwUnavailable = patch.gwUnavailable
        workspace.setAdmissionBlocked(patch.gwUnavailable)
        if (patch.gwUnavailable) {
          reflexDegraded.setGwConnected(false, 'gw-circuit-breaker')
        }
      }
      if (typeof patch?.languageUnavailable === 'boolean') {
        circuitBreakerState.languageUnavailable = patch.languageUnavailable
      }
      return Object.freeze({
        gwUnavailable: circuitBreakerState.gwUnavailable || workspace.isDisposed(),
        languageUnavailable: circuitBreakerState.languageUnavailable,
      })
    },
    getCircuitBreakerState: (): CircuitBreakerState =>
      Object.freeze({
        gwUnavailable: circuitBreakerState.gwUnavailable || workspace.isDisposed(),
        languageUnavailable: circuitBreakerState.languageUnavailable,
      }),
    adoptCommitment: (input: Parameters<GlobalWorkspace['adoptCommitment']>[0]): ReturnType<GlobalWorkspace['adoptCommitment']> =>
      workspace.adoptCommitment(input),
    bindCommitmentSession: (
      commitmentId: Id,
      sessionId: Id,
      grantRef: Parameters<GlobalWorkspace['bindCommitmentSession']>[2],
      nowMs?: number,
    ): ReturnType<GlobalWorkspace['bindCommitmentSession']> =>
      workspace.bindCommitmentSession(commitmentId, sessionId, grantRef, nowMs),
    revokeCommitmentSession: (
      commitmentId: Id,
      sessionId: Id,
      reason?: string,
      nowMs?: number,
    ): ReturnType<GlobalWorkspace['revokeCommitmentSession']> =>
      workspace.revokeCommitmentSession(commitmentId, sessionId, reason, nowMs),
    stopCommitment: (
      commitmentId: Id,
      reason?: string,
      nowMs?: number,
    ): ReturnType<GlobalWorkspace['stopCommitment']> => {
      const res = workspace.stopCommitment(commitmentId, reason, nowMs)
      if (res.ok) threadSubscriptions.unsubscribeByCommitment(commitmentId, nowMs)
      return res
    },
    exportCommitmentState: () => workspace.exportCommitmentState(),
    restoreCommitmentState: (snap: Parameters<GlobalWorkspace['restoreCommitmentState']>[0]): void =>
      workspace.restoreCommitmentState(snap),
    recordCommitmentReceipt: (
      input: Parameters<GlobalWorkspace['recordCommitmentReceipt']>[0],
    ): ReturnType<GlobalWorkspace['recordCommitmentReceipt']> => workspace.recordCommitmentReceipt(input),
    listAdoptedCommitments: (filter?: { readonly status?: AdoptedCommitmentStatus }): readonly AdoptedCommitment[] => {
      const all = workspace.listAdoptedCommitments()
      return filter?.status ? Object.freeze(all.filter((c) => c.status === filter.status)) : all
    },
    adoptSpeechDecision: (
      input: AdoptSpeechDecisionInput,
    ):
      | { readonly ok: true; readonly value: SpeechIntent }
      | { readonly ok: false; readonly code: string; readonly message: string; readonly retryable: boolean } => {
      if (circuitBreakerState.gwUnavailable || workspace.isDisposed()) {
        return {
          ok: false,
          code: 'gw-unavailable',
          message: 'gw-unavailable: cannot adopt SpeechIntent when GW is unavailable',
          retryable: true,
        }
      }
      const channelId = typeof input.channelId === 'string' && input.channelId.trim() ? input.channelId.trim() : ''
      const trustDomain =
        typeof input.trustDomain === 'string' && input.trustDomain.trim() ? input.trustDomain.trim() : 'local-trusted'
      const audienceRef =
        typeof input.audienceRef === 'string' && input.audienceRef.trim()
          ? input.audienceRef.trim()
          : channelId
            ? `channel:${channelId}`
            : typeof input.audience === 'string' && input.audience.trim()
              ? input.audience.trim()
              : 'local-foreground-user'
      const audience =
        typeof input.audience === 'string' && input.audience.trim()
          ? input.audience.trim()
          : channelId
            ? `channel:${channelId}:${trustDomain}`
            : audienceRef
      const scopeId =
        input.activityScope?.scopeId ||
        input.activityScope?.activityId ||
        input.activityScope?.topologyId ||
        null
      const preCheck = languageAuthority.validateBeforeDecision({
        audienceRef,
        activityScopeId: scopeId,
      })
      if (!preCheck.ok) {
        return {
          ok: false,
          code: preCheck.code ?? 'unauthorized',
          message: preCheck.reason ?? 'speech decision blocked by GW language authority',
          retryable: false,
        }
      }
      return workspace.issueSpeechIntent({
        audience,
        audienceRef,
        ...(input.activityScope ? { activityScope: input.activityScope } : {}),
        purpose: input.purpose ?? 'answer',
        evidenceIds: input.evidenceIds ?? [],
        commitmentIds: input.commitmentIds ?? [],
        allowedClaimScope: input.allowedClaimScope,
        basedOnDecisionRevision: languageAuthority.currentDecisionRevision(),
        correlationId: input.correlationId,
        causationId: input.causationId ?? null,
        lineageId: input.lineageId ?? null,
        dataPurpose: input.dataPurpose ?? 'human-expression',
        summaryPreview: input.summaryPreview,
        ttlMs: input.ttlMs,
        nowMs: input.nowMs,
      })
    },
    languageAuthority,
    muteAudience: (audienceRef: string, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome =>
      languageAuthority.muteAudience(audienceRef, opts),
    unmuteAudience: (audienceRef: string, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome =>
      languageAuthority.unmuteAudience(audienceRef, opts),
    isAudienceMuted: (audienceRef: string): boolean => languageAuthority.isAudienceMuted(audienceRef),
    listMutedAudiences: (): readonly AudienceMuteState[] => languageAuthority.listMutedAudiences(),
    pauseActivity: (scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome =>
      languageAuthority.pauseActivity(scopeId, opts),
    steerActivity: (
      scopeId: Id,
      opts: { readonly instruction: string; readonly reason?: string; readonly nowMs?: number },
    ): ControlActionOutcome => languageAuthority.steerActivity(scopeId, opts),
    stopActivity: (
      scopeId: Id,
      opts?: { readonly reason?: string; readonly inFlightCount?: number; readonly nowMs?: number },
    ): ControlActionOutcome => languageAuthority.stopActivity(scopeId, opts),
    settleActivityQuiescent: (scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome =>
      languageAuthority.settleActivityQuiescent(scopeId, opts),
    resumeActivity: (scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome =>
      languageAuthority.resumeActivity(scopeId, opts),
    getActivityControlState: (scopeId: Id): ActivityControlState | null => languageAuthority.getActivityControlState(scopeId),
    listActivityControls: (): readonly ActivityControlState[] => languageAuthority.listActivityControls(),
    getIssuedSpeechIntent: (intentId: Id): SpeechIntent | null => workspace.getIssuedSpeechIntent(intentId),
    revokeSpeechIntent: (intentId: Id, reason?: string): boolean => workspace.revokeSpeechIntent(intentId, reason),
    recordDispatchLifecycle: (input: DispatchLifecycleInput): CausalChainEntry => workspace.recordDispatchLifecycle(input),
    migrateLegacyContinuousTopologies: (nowMs?: number): LegacyTopologyMigrationReport =>
      migrateLegacyContinuousTopologies({
        store: durableExecutionStore,
        catalog: catalogSnapshot(),
        nowMs,
      }),
    migrateLegacyRouterSessionBinding: (input: {
      readonly registry?: SessionBindingRegistry
      readonly legacySessionId: string
      readonly bindingKey?: string
      readonly generation?: number
      readonly nowMs?: number
    }): SessionBindingRecord =>
      migrateLegacyRouterSessionBinding({
        registry: input.registry ?? sessionBindingRegistry,
        legacySessionId: input.legacySessionId,
        bindingKey: input.bindingKey,
        generation: input.generation,
        nowMs: input.nowMs,
      }),
    normalizeLegacyChannelInToEnvelope: (body: LegacyChannelInBody): MessageEnvelope<ExternalObservation> =>
      normalizeLegacyChannelInToEnvelope(body, { principalId, personaId, generation }),
    admitExternalObservation: (
      envelope: MessageEnvelope<ExternalObservation>,
      opts?: AdmitExternalObservationOptions,
    ): AdmitExternalObservationResult => externalEvents.admitExternalObservation(envelope, opts),
    getExternalSourceCursor: (sourceId: Id): string | null => externalEvents.getSourceCursor(sourceId),
    getExternalResourceRevision: (kind: string, id: string): number | string | null =>
      externalEvents.getResourceRevision(kind, id),
    evaluateExternalAuthorization: (input: FiveLayerAuthEvaluationInput): FiveLayerAuthEvaluationResult =>
      externalEvents.evaluateAuthorization(input),
    executeExternalDispatch: (req: ExternalDispatchRequest, transport: ExternalDispatchTransport) =>
      externalEvents.executeExternalDispatch(req, transport),
    getExternalDispatch: (dispatchId: Id): ExternalDispatchRecord | null => externalEvents.getDispatch(dispatchId),
    listExternalDispatches: (filter?: {
      readonly status?: ExternalDispatchStatus
      readonly channelId?: Id
    }): readonly ExternalDispatchRecord[] => externalEvents.listDispatches(filter),
    reconcileExternalDispatchesOnBoot: () => externalEvents.reconcileDispatchesOnBoot(),
    reconcileUnknownDispatch: (dispatchId: Id, probe: UnknownDispatchReconcileProbe, nowMs?: number) =>
      externalEvents.reconcileUnknownDispatch(dispatchId, probe, nowMs),
    recordGroundedTraceAnchor: (input: GroundedTraceAnchorInput): GroundedTraceAnchor =>
      externalEvents.recordGroundedTraceAnchor(input),
    retractGroundedTraceAnchor: (anchorId: Id, reason: string, nowMs?: number): GroundedTraceAnchor | null =>
      externalEvents.retractGroundedTraceAnchor(anchorId, reason, nowMs),
    listGroundedTraceAnchors: (filter?: {
      readonly correlationId?: Id
      readonly includeRetracted?: boolean
    }): readonly GroundedTraceAnchor[] => externalEvents.listGroundedTraceAnchors(filter),
    issueSpeechIntent: (input: IssueSpeechIntentInput): GuardResult<SpeechIntent> => {
      if (circuitBreakerState.gwUnavailable || workspace.isDisposed()) {
        return {
          ok: false,
          code: 'disposed',
          message: 'gw-unavailable: cannot issue SpeechIntent when GW is unavailable',
          retryable: true,
        }
      }
      return workspace.issueSpeechIntent({
        ...input,
        basedOnDecisionRevision: input.basedOnDecisionRevision ?? languageAuthority.currentDecisionRevision(),
      })
    },
    validateSpeechIntent: (intent: SpeechIntent | null | undefined, nowMs?: number): GuardResult<SpeechIntent> =>
      workspace.validateSpeechIntent(intent, nowMs),
    planForegroundSpeechIntent: (input: PlanForegroundSpeechIntentInput): GuardResult<SpeechIntent> => {
      if (circuitBreakerState.gwUnavailable || workspace.isDisposed()) {
        return {
          ok: false,
          code: 'disposed',
          message: 'gw-unavailable: cannot plan SpeechIntent when GW is unavailable',
          retryable: true,
        }
      }
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      const adoptedList = workspace.listAdoptedCommitments()
      const verifiedCommitments = (input.verifiedCommitmentIds ?? []).filter((cid) =>
        adoptedList.some((c) => c.commitmentId === cid),
      )
      const evidenceSet = new Set<Id>()
      for (const eid of input.verifiedEvidenceIds ?? []) {
        const clean = String(eid || '').trim()
        if (clean) evidenceSet.add(clean)
      }
      if (input.gwContext) {
        for (const d of input.gwContext.expandedDetails ?? []) {
          if (d.handleId) evidenceSet.add(d.handleId)
        }
        for (const p of input.gwContext.matchedPackets ?? []) {
          if (p.handleId) evidenceSet.add(p.handleId)
          else if (p.messageId) evidenceSet.add(p.messageId)
        }
        for (const s of input.gwContext.activeSituation ?? []) {
          if (s.itemId) evidenceSet.add(s.itemId)
        }
      }
      let purpose: SpeechIntent['purpose'] = 'answer'
      let allowedClaimScope: SpeechIntent['allowedClaimScope'] = 'facts-only'
      let commitmentIds: Id[] = []
      if (verifiedCommitments.length > 0) {
        purpose = 'result'
        allowedClaimScope = 'verified-status'
        commitmentIds = [...verifiedCommitments]
      } else if (input.hasPendingBackgroundDispatch === true) {
        /* D3: Unconfirmed new background dispatches strictly receive ack-only with ZERO fabricated commitments. */
        purpose = 'ack'
        allowedClaimScope = 'ack-only'
        commitmentIds = []
      } else {
        purpose = 'answer'
        allowedClaimScope = 'facts-only'
        commitmentIds = []
      }
      const fgAudience = input.audience || 'local-foreground-user'
      const fgPre = languageAuthority.validateBeforeDecision({ audienceRef: fgAudience })
      if (!fgPre.ok) {
        return {
          ok: false,
          code: 'unauthorized',
          message: fgPre.reason ?? 'foreground speech blocked by GW language authority',
          retryable: false,
        }
      }
      return workspace.issueSpeechIntent({
        audience: fgAudience,
        audienceRef: fgAudience,
        purpose,
        evidenceIds: [...evidenceSet].slice(0, 16),
        commitmentIds,
        allowedClaimScope,
        basedOnDecisionRevision: languageAuthority.currentDecisionRevision(),
        correlationId: input.correlationId,
        causationId: input.causationId ?? null,
        ...(input.lineageId ? { lineageId: input.lineageId } : {}),
        nowMs: ts,
      })
    },
    recordCausalLink: (entry: Parameters<GlobalWorkspace['recordCausalLink']>[0]): CausalChainEntry =>
      workspace.recordCausalLink(entry),
    getCausalChain: (correlationId: Id): readonly CausalChainEntry[] => workspace.getCausalChain(correlationId),
    onTemporalPacket: (listener: (packet: TemporalFoldedPacket) => void) => workspace.onTemporalPacket(listener),
    buildSpotlightProjection: (maxBytes?: number) => workspace.buildSpotlightProjection(maxBytes),
    evaluateProactiveSpeechGate: (input: Parameters<GlobalWorkspace['evaluateProactiveSpeechGate']>[0]) =>
      workspace.evaluateProactiveSpeechGate(input),
    canStreamDshModel: (): boolean => {
      const llm = (ctx as unknown as { get(name: 'llm'): LlmRuntime | undefined }).get('llm')
      return Boolean(llm && typeof llm.stream === 'function')
    },
    focusWorkspaceSpotlight: (input: FocusSpotlightInput): GuardResult<WorkspaceSpotlight> =>
      workspace.focusSpotlight(input),
    evaluateSelfDrivenGoal: (input: SelfDrivenGoalDiscoveryInput): Promise<SelfDrivenGoalDecision> =>
      workspace.evaluateSelfDrivenGoal(input),
    onSelfDrivenDecision: (listener: (decision: SelfDrivenGoalDecision) => void): (() => void) =>
      workspace.onSelfDrivenDecision(listener),
    emitExternalChannelReply: (outboundEnv: Parameters<GlobalWorkspace['emitExternalChannelReply']>[0]) =>
      workspace.emitExternalChannelReply(outboundEnv),
    onExternalChannelReply: (listener: Parameters<GlobalWorkspace['onExternalChannelReply']>[0]) =>
      workspace.onExternalChannelReply(listener),
    getWorkerFoldedDigest: (sessionId: string) => workerFoldedDigests.get(String(sessionId || '').trim()) ?? null,
    listWorkerFoldedDigests: () => Object.freeze([...workerFoldedDigests.values()]),
    listArtifactHandles: (
      filter?: { readonly modality?: ArtifactModality; readonly sourceComponentId?: Id; readonly trustDomain?: string },
      nowMs?: number,
    ): readonly ArtifactHandleMetadata[] => workspace.listArtifactHandles(filter, nowMs),
    revokeArtifactHandle: (handleId: Id, nowMs?: number): boolean => workspace.revokeArtifactHandle(handleId, nowMs),
    streamDshModel: async (
      request: BoundedModelRequest & {
        readonly caller?: string
        readonly priority?: 'interactive-human' | 'recovery' | 'background'
        readonly failFastOnRateLimit?: boolean
      },
      onDelta?: (delta: string) => void,
    ): Promise<GuardResult<BoundedModelResponse>> => {
      const llm = (ctx as unknown as { get(name: 'llm'): LlmRuntime | undefined }).get('llm')
      if (llm === undefined || typeof llm.stream !== 'function') {
        return {
          ok: false,
          code: 'unsupported',
          message: 'dsh llm service is not available in this profile',
          retryable: false,
        }
      }
      return await trafficShaper.schedule({
        provider: request.provider,
        model: request.model,
        caller: request.caller || 'streamDshModel',
        priority: request.priority || 'background',
        signal: request.signal,
        failFastOnRateLimit: request.failFastOnRateLimit,
        run: async (): Promise<GuardResult<BoundedModelResponse>> => {
          const nowStamp = Date.now()
      const historyMsgs = (request.messages ?? []).map((m, idx) =>
        m.role === 'assistant'
          ? {
              id: `amadeus-hist-${nowStamp}-${idx}`,
              role: 'assistant' as const,
              content: [{ type: 'text' as const, text: m.text }],
              source: {
                kind: 'model' as const,
                provider: request.provider,
                model: request.model,
              },
            }
          : {
              id: `amadeus-hist-${nowStamp}-${idx}`,
              role: 'user' as const,
              content: [{ type: 'text' as const, text: m.text }],
              source: { kind: 'user' as const },
            },
      )
      const currentUserContent: Array<Record<string, unknown>> = [{ type: 'text', text: request.userText }]
      if (Array.isArray(request.images) && request.images.length > 0) {
        const attachmentsSvc = (ctx as unknown as {
          get(name: 'attachments'):
            | {
                saveImage?(req: { data: Uint8Array; mediaType: string; name?: string }): Promise<Record<string, unknown>>
                admitPromptContent?(parts: readonly Record<string, unknown>[]): Promise<readonly Record<string, unknown>[]>
              }
            | undefined
        }).get('attachments')
        for (const img of request.images) {
          if (!img) continue
          if (img.attachment && typeof img.attachment === 'object') {
            currentUserContent.push({ type: 'image', attachment: img.attachment })
            continue
          }
          if (!attachmentsSvc) continue
          let rawBuf: Uint8Array | null = null
          if (img.imageBuffer && img.imageBuffer.byteLength > 0) {
            rawBuf = img.imageBuffer
          } else if (typeof img.dataBase64 === 'string' && img.dataBase64.trim().length > 0) {
            const cleanB64 = img.dataBase64.replace(/^data:[^,]+,/, '').trim()
            if (cleanB64) {
              const b = Buffer.from(cleanB64, 'base64')
              rawBuf = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
            }
          }
          if (!rawBuf || rawBuf.byteLength === 0) continue
          const mediaType = img.mimeType || 'image/jpeg'
          try {
            if (typeof attachmentsSvc.saveImage === 'function') {
              const ref = await attachmentsSvc.saveImage({
                data: rawBuf,
                mediaType,
                ...(img.name ? { name: img.name } : {}),
              })
              currentUserContent.push({ type: 'image', attachment: ref })
            } else if (typeof attachmentsSvc.admitPromptContent === 'function') {
              const b64 = Buffer.from(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength).toString('base64')
              const admitted = await attachmentsSvc.admitPromptContent([
                { type: 'image', data: b64, mediaType, ...(img.name ? { name: img.name } : {}) },
              ])
              const first = admitted[0] as { readonly attachment?: Record<string, unknown> } | undefined
              if (first?.attachment) currentUserContent.push({ type: 'image', attachment: first.attachment })
            }
          } catch {
            /* isolate image admit error without blocking text reply */
          }
        }
      }
      const genOpts: GenerateOptions = {
        provider: request.provider,
        model: request.model,
        messages: [
          ...historyMsgs,
          {
            role: 'user',
            content: currentUserContent,
          },
        ] as unknown as GenerateOptions['messages'],
        ...(request.system !== undefined ? { system: request.system } : {}),
        ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      }
      let text = ''
      let sawDelta = false
      let interrupted = false
      try {
        for await (const chunk of llm.stream(genOpts) as AsyncIterable<StreamChunk>) {
          if (request.signal?.aborted) {
            interrupted = true
            break
          }
          const rec = chunk as unknown as Record<string, unknown>
          if (rec['type'] === 'text-delta') {
            const piece =
              typeof rec['text'] === 'string'
                ? rec['text']
                : typeof rec['delta'] === 'string'
                  ? rec['delta']
                  : ''
            if (piece.length > 0) {
              /* Guard against proxy/Responses-API trailing full-text duplicate echo chunks */
              if (sawDelta && text.trim().length >= 12 && piece.trim() === text.trim()) {
                continue
              }
              sawDelta = true
              text += piece
              if (onDelta !== undefined) onDelta(piece)
            }
          } else if (!sawDelta && rec['type'] === 'text' && typeof rec['text'] === 'string') {
            text += rec['text']
            if (onDelta !== undefined) onDelta(rec['text'])
          } else if (rec['type'] === 'finish') {
            const reason = rec['reason'] as Record<string, unknown> | undefined
            if (reason?.['kind'] === 'error') {
              const failure = reason['failure'] as Record<string, unknown> | undefined
              const retryAfterMs =
                typeof failure?.['retryAfterMs'] === 'number' && Number.isFinite(failure['retryAfterMs'])
                  ? failure['retryAfterMs']
                  : undefined
              return {
                ok: false,
                code: 'invalid-envelope',
                message: String(failure?.['message'] ?? failure?.['code'] ?? 'dsh llm stream error'),
                retryable: true,
                ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
              } as GuardResult<BoundedModelResponse>
            }
            if (reason?.['kind'] === 'aborted') {
              interrupted = true
            }
          }
        }
        return { ok: true, value: { text, interrupted } }
      } catch (error) {
        if (request.signal?.aborted) return { ok: true, value: { text, interrupted: true } }
        return {
          ok: false,
          code: 'invalid-envelope',
          message: error instanceof Error ? error.message : String(error),
          retryable: true,
        }
      }
        },
      })
    },
    invokeDshModel: async (
      request: BoundedModelRequest & { readonly caller?: string; readonly priority?: 'interactive-human' | 'recovery' | 'background' },
    ): Promise<GuardResult<BoundedModelResponse>> =>
      instance.streamDshModel({ ...request, caller: request.caller || 'invokeDshModel' }),
    /** Unified single ProviderTrafficShaper anti-429 call with bounded smooth failover strictly inside authorizedModelPool (R-5). */
    streamDshModelWithFailover: async (
      request: BoundedModelRequest & {
        readonly caller?: string
        readonly priority?: 'interactive-human' | 'recovery' | 'background'
      },
      onDelta?: (delta: string) => void,
    ): Promise<GuardResult<BoundedModelResponse & { readonly providerUsed?: string; readonly modelUsed?: string }>> => {
      const pool = authorizedModelPool
      const isAuthorized = (provider: string, model: string): boolean => {
        if (pool.length === 0) return true
        return pool.some((m) => m.provider === provider && m.model === model)
      }
      const triedProviders = new Set<string>()
      const pickNextCandidate = (preferred?: { readonly provider: string; readonly model: string }): { readonly provider: string; readonly model: string } | null => {
        if (
          preferred &&
          !triedProviders.has(preferred.provider) &&
          !trafficShaper.isProviderRateLimited(preferred.provider) &&
          isAuthorized(preferred.provider, preferred.model)
        ) {
          return preferred
        }
        for (const m of pool) {
          if (triedProviders.has(m.provider)) continue
          if (trafficShaper.isProviderRateLimited(m.provider)) continue
          return { provider: m.provider, model: m.model }
        }
        return null
      }

      let lastErr: GuardResult<BoundedModelResponse> | null = null
      let preferred: { readonly provider: string; readonly model: string } | undefined = {
        provider: request.provider,
        model: request.model,
      }
      const maxAttempts = Math.max(1, pool.length > 0 ? pool.length : 1)
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const cand = pickNextCandidate(preferred)
        preferred = undefined
        if (!cand) break
        triedProviders.add(cand.provider)
        const hasFallbackAvailable = pool.some(
          (m) => !triedProviders.has(m.provider) && !trafficShaper.isProviderRateLimited(m.provider),
        )
        try {
          const res = await instance.streamDshModel(
            {
              ...request,
              provider: cand.provider,
              model: cand.model,
              caller: request.caller || 'streamDshModelWithFailover',
              failFastOnRateLimit: hasFallbackAvailable,
            },
            onDelta,
          )
          if (res.ok) {
            return {
              ok: true,
              value: {
                ...res.value,
                providerUsed: cand.provider,
                modelUsed: cand.model,
              },
            }
          }
          lastErr = res
          if (!isRateLimitFailure(res)) return res
        } catch (err) {
          if (isRateLimitFailure(err) || (err && typeof err === 'object' && (err as Record<string, unknown>)['failFastRateLimit'] === true)) {
            lastErr = {
              ok: false,
              code: 'busy',
              message: err instanceof Error ? err.message : String(err),
              retryable: true,
            }
            continue
          }
          return {
            ok: false,
            code: 'invalid-envelope',
            message: err instanceof Error ? err.message : String(err),
            retryable: true,
          }
        }
      }
      return (
        lastErr ?? {
          ok: false,
          code: 'busy',
          message: 'all authorized providers are currently rate-limited',
          retryable: true,
        }
      )
    },
    describeDshImage: async (
      request: {
        readonly provider: string
        readonly model: string
        readonly imageBuffer: Uint8Array
        readonly mimeType: string
        readonly promptText: string
        readonly caller?: string
        readonly priority?: 'interactive-human' | 'recovery' | 'background'
        readonly signal?: AbortSignal
      },
    ): Promise<GuardResult<BoundedModelResponse>> => {
      const llm = (ctx as unknown as { get(name: 'llm'): LlmRuntime | undefined }).get('llm')
      const attachments = (
        ctx as unknown as {
          get(name: 'attachments'): {
            saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown>
            storeImage?(input: { bytes: Uint8Array; mimeType: string; name?: string }): Promise<unknown>
          } | undefined
        }
      ).get('attachments')
      if (llm === undefined || typeof llm.stream !== 'function' || attachments === undefined) {
        return {
          ok: false,
          code: 'unsupported',
          message: 'dsh llm or attachments service unavailable for native image block',
          retryable: false,
        }
      }
      return await trafficShaper.schedule({
        provider: request.provider,
        model: request.model,
        caller: request.caller || 'describeDshImage',
        priority: request.priority || 'background',
        signal: request.signal,
        run: async (): Promise<GuardResult<BoundedModelResponse>> => {
      try {
        let ref: unknown
        if (typeof attachments.saveImage === 'function') {
          ref = await attachments.saveImage({
            data: request.imageBuffer,
            mediaType: request.mimeType,
            name: 'amadeus-vision-frame.jpg',
          })
        } else if (typeof attachments.storeImage === 'function') {
          ref = await attachments.storeImage({
            bytes: request.imageBuffer,
            mimeType: request.mimeType,
            name: 'amadeus-vision-frame.jpg',
          })
        } else {
          return { ok: false, code: 'unsupported', message: 'attachments image store method unsupported', retryable: false }
        }
        const genOpts: GenerateOptions = {
          provider: request.provider,
          model: request.model,
          system: '用一句简洁中文客观描述画面主体和环境光线，不要编造看不清的细节。',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: request.promptText },
                { type: 'image', attachment: ref },
              ],
            },
          ] as unknown as GenerateOptions['messages'],
          maxTokens: 1536,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        }
        let text = ''
        let sawDelta = false
        for await (const chunk of llm.stream(genOpts) as AsyncIterable<StreamChunk>) {
          if (request.signal?.aborted) break
          const rec = chunk as unknown as Record<string, unknown>
          if (rec['type'] === 'text-delta') {
            const piece =
              typeof rec['text'] === 'string'
                ? rec['text']
                : typeof rec['delta'] === 'string'
                  ? rec['delta']
                  : ''
            if (piece.length > 0) {
              sawDelta = true
              text += piece
            }
          } else if (!sawDelta && rec['type'] === 'text' && typeof rec['text'] === 'string') {
            text += rec['text']
          }
        }
        return { ok: true, value: { text, interrupted: Boolean(request.signal?.aborted) } }
      } catch (error) {
        return {
          ok: false,
          code: 'invalid-envelope',
          message: error instanceof Error ? error.message : String(error),
          retryable: true,
        }
      }
        },
      })
    },
    streamDshMultimodalModel: async (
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
    ): Promise<GuardResult<BoundedModelResponse & { readonly attachedImageCount: number; readonly maxAllowed: number | null; readonly unlimitedImages: boolean }>> => {
      const llm = (ctx as unknown as { get(name: 'llm'): LlmRuntime | undefined }).get('llm')
      const attachments = (
        ctx as unknown as {
          get(name: 'attachments'): {
            saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown>
            storeImage?(input: { bytes: Uint8Array; mimeType: string; name?: string }): Promise<unknown>
          } | undefined
        }
      ).get('attachments')
      const unlimitedImages = Boolean(request.unlimitedImages)
      const allImages = Array.isArray(request.images) ? request.images : []
      const maxAllowed = unlimitedImages ? null : Math.max(0, Math.floor(request.maxImages ?? 10))
      const boundedImages =
        maxAllowed === null ? allImages : maxAllowed === 0 ? [] : allImages.slice(-maxAllowed)
      if (llm === undefined || typeof llm.stream !== 'function') {
        return { ok: false, code: 'unsupported', message: 'dsh llm unavailable', retryable: false }
      }
      const attachedBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: request.userText }]
      let attachedImageCount = 0
      if (attachments !== undefined && boundedImages.length > 0) {
        for (let idx = 0; idx < boundedImages.length; idx += 1) {
          const img = boundedImages[idx]!
          try {
            let ref: unknown
            if (typeof attachments.saveImage === 'function') {
              ref = await attachments.saveImage({
                data: img.imageBuffer,
                mediaType: img.mimeType,
                name: `amadeus-live-frame-${idx + 1}.jpg`,
              })
            } else if (typeof attachments.storeImage === 'function') {
              ref = await attachments.storeImage({
                bytes: img.imageBuffer,
                mimeType: img.mimeType,
                name: `amadeus-live-frame-${idx + 1}.jpg`,
              })
            }
            if (ref !== undefined) {
              if (typeof img.label === 'string' && img.label.trim().length > 0) {
                attachedBlocks.push({ type: 'text', text: img.label.trim() })
              }
              attachedBlocks.push({ type: 'image', attachment: ref })
              attachedImageCount += 1
            }
          } catch {
            /* skip failed attachment cleanly */
          }
        }
      }
      const nowStamp = Date.now()
      const historyMsgs = (request.messages ?? []).map((m, idx) =>
        m.role === 'assistant'
          ? {
              id: `amadeus-mm-hist-${nowStamp}-${idx}`,
              role: 'assistant' as const,
              content: [{ type: 'text' as const, text: m.text }],
              source: { kind: 'model' as const, provider: request.provider, model: request.model },
            }
          : {
              id: `amadeus-mm-hist-${nowStamp}-${idx}`,
              role: 'user' as const,
              content: [{ type: 'text' as const, text: m.text }],
              source: { kind: 'user' as const },
            },
      )
      const genOpts: GenerateOptions = {
        provider: request.provider,
        model: request.model,
        system: request.system,
        messages: [
          ...historyMsgs,
          {
            role: 'user',
            content: attachedImageCount > 0 ? attachedBlocks : [{ type: 'text', text: request.userText }],
          },
        ] as unknown as GenerateOptions['messages'],
        maxTokens: request.maxTokens ?? 1024,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      }
      let text = ''
      let sawDelta = false
      let interrupted = false
      return await trafficShaper.schedule({
        provider: request.provider,
        model: request.model,
        caller: 'streamDshMultimodalModel',
        priority: 'background',
        signal: request.signal,
        run: async (): Promise<
          GuardResult<BoundedModelResponse & { readonly attachedImageCount: number; readonly maxAllowed: number | null; readonly unlimitedImages: boolean }>
        > => {
          try {
            for await (const chunk of llm.stream(genOpts) as AsyncIterable<StreamChunk>) {
              if (request.signal?.aborted) {
                interrupted = true
                break
              }
              const rec = chunk as unknown as Record<string, unknown>
              if (rec['type'] === 'text-delta') {
                const piece =
                  typeof rec['text'] === 'string'
                    ? rec['text']
                    : typeof rec['delta'] === 'string'
                      ? rec['delta']
                      : ''
                if (piece.length > 0) {
                  /* Guard against proxy/Responses-API trailing full-text duplicate echo chunks */
                  if (sawDelta && text.trim().length >= 12 && piece.trim() === text.trim()) {
                    continue
                  }
                  sawDelta = true
                  text += piece
                  if (onDelta !== undefined) onDelta(piece)
                }
              } else if (!sawDelta && rec['type'] === 'text' && typeof rec['text'] === 'string') {
                text += rec['text']
                if (onDelta !== undefined) onDelta(rec['text'])
              } else if (rec['type'] === 'finish') {
                const reason = rec['reason'] as Record<string, unknown> | undefined
                if (reason?.['kind'] === 'error') {
                  const failure = reason['failure'] as Record<string, unknown> | undefined
                  const retryAfterMs =
                    typeof failure?.['retryAfterMs'] === 'number' && Number.isFinite(failure['retryAfterMs'])
                      ? failure['retryAfterMs']
                      : undefined
                  return {
                    ok: false,
                    code: 'invalid-envelope',
                    message: String(failure?.['message'] ?? failure?.['code'] ?? 'dsh multimodal llm error'),
                    retryable: true,
                    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
                  } as GuardResult<BoundedModelResponse & { readonly attachedImageCount: number; readonly maxAllowed: number | null; readonly unlimitedImages: boolean }>
                }
                if (reason?.['kind'] === 'aborted') {
                  interrupted = true
                }
              }
            }
            return { ok: true, value: { text, interrupted, attachedImageCount, maxAllowed, unlimitedImages } }
          } catch (error) {
            if (request.signal?.aborted) {
              return { ok: true, value: { text, interrupted: true, attachedImageCount, maxAllowed, unlimitedImages } }
            }
            return {
              ok: false,
              code: 'invalid-envelope',
              message: error instanceof Error ? error.message : String(error),
              retryable: true,
            }
          }
        },
      })
    },
    getDshSpeechToTextStatus: (): {
      readonly available: boolean
      readonly ready: boolean
      readonly phase: string
      readonly providerId: string | null
      readonly providerName: string | null
      readonly languages: readonly string[]
      readonly streamingNative: false
    } => {
      const stt = (
        ctx as unknown as {
          get(name: 'speechToText'): {
            snapshot?(): {
              readonly providers?: readonly {
                readonly id: string
                readonly name: string
                readonly languages?: readonly string[]
                readonly preparation?: { readonly phase?: string }
              }[]
              readonly selection?: { readonly providerId?: string; readonly language?: string }
            }
          } | undefined
        }
      ).get('speechToText')
      if (!stt || typeof stt.snapshot !== 'function') {
        return Object.freeze({
          available: false,
          ready: false,
          phase: 'unsupported',
          providerId: null,
          providerName: null,
          languages: Object.freeze([]),
          streamingNative: false,
        })
      }
      try {
        const snap = stt.snapshot()
        const providers = Array.isArray(snap?.providers) ? snap.providers : []
        const selId = snap?.selection?.providerId || providers[0]?.id || null
        const active = providers.find((p) => p.id === selId) ?? providers[0] ?? null
        const phase = active?.preparation?.phase ?? (active ? 'ready' : 'unavailable')
        return Object.freeze({
          available: Boolean(active),
          ready: phase === 'ready' || phase === 'standby',
          phase,
          providerId: active?.id ?? null,
          providerName: active?.name ?? null,
          languages: Object.freeze(Array.isArray(active?.languages) ? [...active.languages] : ['auto']),
          streamingNative: false,
        })
      } catch {
        return Object.freeze({
          available: false,
          ready: false,
          phase: 'error',
          providerId: null,
          providerName: null,
          languages: Object.freeze([]),
          streamingNative: false,
        })
      }
    },
    transcribeWithDshSpeechToText: async (request: {
      readonly wavBuffer: Uint8Array
      readonly language?: string
      readonly providerId?: string
      readonly autoPrepare?: boolean
      readonly signal?: AbortSignal
    }): Promise<{
      readonly ok: boolean
      readonly text?: string
      readonly code?: string
      readonly message?: string
      readonly phase?: string
      readonly providerId?: string
      readonly providerName?: string
      readonly audioSeconds?: number
      readonly inferenceSeconds?: number
      readonly latencyMs?: number
    }> => {
      const stt = (
        ctx as unknown as {
          get(name: 'speechToText'): {
            snapshot?(): {
              readonly providers?: readonly {
                readonly id: string
                readonly name: string
                readonly languages?: readonly string[]
                readonly preparation?: { readonly phase?: string }
              }[]
              readonly selection?: { readonly providerId?: string; readonly language?: string }
            }
            prepare?(id: string): void
            resolve?(req: { audio: Uint8Array; providerId?: string; language?: string }): unknown
            transcribe?(
              spec: unknown,
              signal: AbortSignal,
            ): Promise<{ readonly text: string; readonly audioSeconds: number; readonly inferenceSeconds: number }>
          } | undefined
        }
      ).get('speechToText')
      if (!stt || typeof stt.resolve !== 'function' || typeof stt.transcribe !== 'function') {
        return { ok: false, code: 'unsupported', message: 'DSH built-in ctx.speechToText service is not mounted in this profile.' }
      }
      const startedAt = Date.now()
      try {
        const snap = typeof stt.snapshot === 'function' ? stt.snapshot() : undefined
        const providers = Array.isArray(snap?.providers) ? snap.providers : []
        const targetId = request.providerId || snap?.selection?.providerId || providers[0]?.id
        const active = providers.find((p) => p.id === targetId) ?? providers[0]
        if (!active) {
          return { ok: false, code: 'unavailable', message: 'No provider is registered on DSH ctx.speechToText.' }
        }
        const phase = active.preparation?.phase ?? 'ready'
        if (phase === 'unprepared' && request.autoPrepare !== false && typeof stt.prepare === 'function') {
          try {
            stt.prepare(active.id)
          } catch {
            /* ignore duplicate prepare */
          }
          return {
            ok: false,
            code: 'preparing',
            phase,
            providerId: active.id,
            providerName: active.name,
            message: `DSH 内置语音引擎 ${active.name} 尚未准备就绪（当前阶段：${phase}），已触发准备。`,
          }
        }
        if (phase === 'downloading' || phase === 'checking' || phase === 'loading' || phase === 'failed') {
          return {
            ok: false,
            code: phase === 'failed' ? 'provider-failed' : 'preparing',
            phase,
            providerId: active.id,
            providerName: active.name,
            message: `DSH 内置语音引擎 ${active.name} 当前不可用（phase=${phase}）。`,
          }
        }
        const supportedLangs = Array.isArray(active.languages) ? active.languages : ['auto']
        const rawLang = typeof request.language === 'string' && request.language.trim() ? request.language.trim() : 'auto'
        const safeLang = supportedLangs.includes(rawLang)
          ? rawLang
          : supportedLangs.includes('auto')
            ? 'auto'
            : supportedLangs[0] ?? 'auto'
        const audioBytes =
          request.wavBuffer instanceof Uint8Array
            ? new Uint8Array(request.wavBuffer.buffer, request.wavBuffer.byteOffset, request.wavBuffer.byteLength)
            : new Uint8Array(request.wavBuffer)
        const spec = stt.resolve({
          audio: audioBytes,
          providerId: active.id,
          language: safeLang,
        })
        const ctrl = new AbortController()
        const onOuter = (): void => ctrl.abort('caller-aborted')
        if (request.signal?.aborted) ctrl.abort('caller-aborted')
        else request.signal?.addEventListener('abort', onOuter, { once: true })
        try {
          const transcript = await stt.transcribe(spec, ctrl.signal)
          return {
            ok: true,
            text: typeof transcript?.text === 'string' ? transcript.text.trim() : '',
            providerId: active.id,
            providerName: active.name,
            audioSeconds: transcript?.audioSeconds ?? 0,
            inferenceSeconds: transcript?.inferenceSeconds ?? 0,
            latencyMs: Date.now() - startedAt,
          }
        } finally {
          request.signal?.removeEventListener('abort', onOuter)
        }
      } catch (err) {
        if (request.signal?.aborted) {
          return { ok: false, code: 'aborted', message: 'DSH built-in STT request aborted.' }
        }
        return {
          ok: false,
          code: 'transcribe-error',
          message: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - startedAt,
        }
      }
    },
    cancelRun,
    assembleAndExecute: async (
      constraints: TaskConstraints,
      options: ExecuteGoalOptions,
    ): Promise<ExecuteGoalOutcome> => {
      if (disposed) {
        return {
          assembled: {
            ok: false,
            stage: 'assemble',
            code: 'no-valid-topology',
            message: 'service is disposed',
            compileReasons: [],
          },
          error: 'service is disposed',
        }
      }
      const mergedLimits: OrchestrationLimits = { ...limits, ...options.limits }
      const compileCtx: CompileContext = {
        nowMs: options.nowMs,
        expectedGrantRevision: options.grants.revision,
        grants: options.grants as GrantSnapshot,
        baseline: { kind: 'pipeline', id: constraints.targetPipelineId, version: null, revision: 0 },
        catalog: catalogSnapshot(),
        classificationIds: options.classificationIds,
        limits: mergedLimits,
        budgetCaps: {
          run: {
            maxSteps: constraints.maxSteps ?? 64,
            maxWallMs: constraints.maxWallMs ?? 30_000,
            maxTokens: constraints.maxTokens ?? 16_384,
          },
          lineage: {
            maxSteps: 512,
            maxWallMs: 300_000,
            maxTokens: 131_072,
            maxDepth: mergedLimits.maxLineageDepth,
            maxRuns: mergedLimits.maxRunsPerLineage,
            maxExternalJobs: mergedLimits.maxExternalJobs,
          },
          network: {
            maxSteps: 1024,
            maxWallMs: 600_000,
            maxTokens: 262_144,
            maxActiveRuns: mergedLimits.maxActiveRuns,
            maxActiveLineages: mergedLimits.maxActiveLineages,
            maxExternalJobs: mergedLimits.maxExternalJobs,
          },
        },
      }
      const assembled: AssembleResult = assemblePipeline(constraints, compileCtx)
      if (!assembled.ok) return { assembled, error: assembled.message }
      const admitted = admitRun(assembled.compiled, {
        runId: options.runId,
        lineageId: options.lineageId,
        principalId: options.grants.principalId,
        generation,
        nowMs: options.nowMs,
        ...(options.initialInputs !== undefined ? { initialInputs: options.initialInputs } : {}),
        activeRunCount: activeRuns.size,
        limits: mergedLimits,
      })
      if (!admitted.ok) return { assembled, error: admitted.message }

      const tracker: ActiveRunTracker = {
        topologyId: constraints.targetPipelineId,
        state: admitted.value,
        controllers: new Map(),
        cancelRequestMessageId: null,
        inFlightPromises: new Set(),
        drainWaiters: [],
        lastDrainOutcome: null,
      }
      activeRuns.set(options.runId, tracker)
      const collectedOutputs: Record<string, Readonly<Record<string, JsonValue>>> = {}
      try {
        while (tracker.state.status === 'admitted' || tracker.state.status === 'running') {
          const step = reduceRun(tracker.state, { type: 'dispatch', nowMs: Date.now() }, mergedLimits)
          tracker.state = step.state
          if (step.effects.length === 0) break
          await Promise.all(
            step.effects.map(async (effect) => {
              if (effect.kind !== 'invoke-node') return
              const handlerEntry = getComponentEntry(`${effect.capabilityId}@${effect.capabilityVersion}`)
              if (handlerEntry === undefined) {
                tracker.state = reduceRun(
                  tracker.state,
                  {
                    type: 'node-failed',
                    nodeId: effect.nodeId,
                    attemptId: effect.attemptId,
                    generation: effect.generation,
                    error: `handler unregistered for ${effect.capabilityId}@${effect.capabilityVersion}`,
                    nowMs: Date.now(),
                  },
                  mergedLimits,
                ).state
                return
              }
              const controller = new AbortController()
              tracker.controllers.set(effect.nodeId, controller)
              try {
                const outputs = await handlerEntry.handler(effect.inputs, {
                  runId: effect.runId,
                  nodeId: effect.nodeId,
                  attemptId: effect.attemptId,
                  generation: effect.generation,
                  principalId: options.grants.principalId,
                  signal: controller.signal,
                  workspace,
                  service: instance as unknown as import('./host-service.ts').default,
                })
                if (controller.signal.aborted || tracker.state.stopGate !== null) {
                  tracker.state = reduceRun(
                    tracker.state,
                    {
                      type: 'callback-settled',
                      nodeId: effect.nodeId,
                      attemptId: effect.attemptId,
                      requestMessageId: tracker.state.stopGate?.requestMessageId ?? 'cancel',
                      nowMs: Date.now(),
                    },
                    mergedLimits,
                  ).state
                  return
                }
                collectedOutputs[effect.nodeId] = outputs
                tracker.state = reduceRun(
                  tracker.state,
                  {
                    type: 'node-completed',
                    nodeId: effect.nodeId,
                    attemptId: effect.attemptId,
                    generation: effect.generation,
                    outputs,
                    stepsUsed: 1,
                    tokensUsed: 0,
                    nowMs: Date.now(),
                  },
                  mergedLimits,
                ).state
              } catch (err) {
                if (controller.signal.aborted || tracker.state.stopGate !== null) {
                  tracker.state = reduceRun(
                    tracker.state,
                    {
                      type: 'callback-settled',
                      nodeId: effect.nodeId,
                      attemptId: effect.attemptId,
                      requestMessageId: tracker.state.stopGate?.requestMessageId ?? 'cancel',
                      nowMs: Date.now(),
                    },
                    mergedLimits,
                  ).state
                } else {
                  tracker.state = reduceRun(
                    tracker.state,
                    {
                      type: 'node-failed',
                      nodeId: effect.nodeId,
                      attemptId: effect.attemptId,
                      generation: effect.generation,
                      error: err instanceof Error ? err.message : String(err),
                      nowMs: Date.now(),
                    },
                    mergedLimits,
                  ).state
                }
              } finally {
                tracker.controllers.delete(effect.nodeId)
              }
            }),
          )
        }
        return { assembled, runState: tracker.state, outputs: collectedOutputs }
      } finally {
        activeRuns.delete(options.runId)
      }
    },
    registerNode: (node: AmadeusNode): (() => void) => nodeRegistry.registerNode(node),
    unregisterNode: (nodeId: Id): boolean => nodeRegistry.unregisterNode(nodeId),
    getNode: (nodeId: Id): AmadeusNode | undefined => nodeRegistry.getNode(nodeId),
    listNodes: (filter?: { readonly category?: ComponentDecl['category']; readonly channel?: StandardChannelKind }): readonly AmadeusNodeSummary[] =>
      nodeRegistry.listNodes(filter),
    inspectNode: (nodeId: Id, query?: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult> =>
      nodeRegistry.inspectNode(nodeId, query),
    controlNode: (nodeId: Id, cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> =>
      nodeRegistry.controlNode(nodeId, cmd),
    subscribeSalienceIgnitions: (listener: (signal: SalienceIgnitionSignal) => void): (() => void) =>
      nodeRegistry.subscribeSalienceIgnitions(listener),
    listRecentIgnitions: (limit?: number): readonly SalienceIgnitionSignal[] =>
      nodeRegistry.listRecentIgnitions(limit),
    getWorkerPresetStatus: () => workerPresetHandle.getStatus(),
    attachDshSessionNode: (
      sessionId: string,
      opts?: { readonly title?: string; readonly nodeId?: string; readonly targetKeywords?: readonly string[] },
    ): { readonly nodeId: Id; dispose(): void } => {
      const sid = sessionId.trim()
      const existing = attachedDshSessionNodes.get(sid)
      if (existing) return existing
      const created = createDshSessionNode({
        ctx,
        sessionId: sid,
        ...(opts?.title ? { title: opts.title } : {}),
        ...(opts?.nodeId ? { nodeId: opts.nodeId } : {}),
        ...(opts?.targetKeywords ? { targetKeywords: opts.targetKeywords } : {}),
        cancelSession: (targetSid, reason) => {
          workBridge.cancelDshSession(targetSid, reason)
        },
      })
      const unreg = nodeRegistry.registerNode(created.node)
      let tornDown = false
      const handle = {
        nodeId: created.node.nodeId,
        dispose: () => {
          if (tornDown) return
          tornDown = true
          if (attachedDshSessionNodes.get(sid) === handle) {
            attachedDshSessionNodes.delete(sid)
          }
          unreg()
          created.dispose()
        },
      }
      attachedDshSessionNodes.set(sid, handle)
      return handle
    },
    registerWorkspaceViewportNode: (
      opts: WorkspaceFileViewportNodeOptions,
    ): { readonly nodeId: Id; dispose(): void } => {
      const node = createWorkspaceFileViewportNode(opts)
      const unreg = nodeRegistry.registerNode(node)
      return { nodeId: node.nodeId, dispose: unreg }
    },
    reportVocalPlaybackCursor: (input: VocalPlaybackCursorInput): VocalProprioceptionResult =>
      vocalProprioception.reportPlaybackCursor(input),
    commitVocalInterruption: (input?: VocalInterruptionInput): VocalProprioceptionResult =>
      vocalProprioception.commitInterruption(input),
    getVocalProprioception: (): VocalProprioceptionSnapshot => vocalProprioception.getSnapshot(),
    addPromptedTarget: (input: AddPromptedTargetInput): PromptedSalienceTarget =>
      salienceEngine.addPromptedTarget(input),
    removePromptedTarget: (targetId: Id): boolean => salienceEngine.removePromptedTarget(targetId),
    listPromptedTargets: (nowMs?: number): readonly PromptedSalienceTarget[] =>
      salienceEngine.listPromptedTargets(nowMs),
    setSpatiotemporalMainBrainEvaluator: (evaluator: MainBrainEvaluator | null): void =>
      salienceEngine.setMainBrainEvaluator(evaluator),
    setSalienceDefaultDnd: (dnd: boolean): void => salienceEngine.setDefaultDnd(dnd),
    evaluateSpatiotemporalObservation: (
      input: SpatiotemporalObservationInput,
    ): Promise<SpatiotemporalEvaluationResult> => salienceEngine.evaluateObservation(input),
    subscribeSpatiotemporalIgnitions: (listener: (event: SpatiotemporalIgnitionEvent) => void): (() => void) =>
      salienceEngine.subscribeIgnitions(listener),
    getSalienceMetrics: (): SpatiotemporalSalienceMetrics => salienceEngine.getMetrics(),
    registerMcpFeedNode: (opts: CreateMcpChannelFeedNodeOptions): McpChannelFeedNodeHandle & { readonly nodeId: Id } => {
      const created = createMcpChannelFeedNode(opts)
      const unreg = nodeRegistry.registerNode(created.node)
      let torn = false
      const teardown = () => {
        if (torn) return
        torn = true
        heteroDisposers.delete(teardown)
        unreg()
        created.dispose()
      }
      heteroDisposers.add(teardown)
      return {
        nodeId: created.node.nodeId,
        node: created.node,
        ingestFeedItems: created.ingestFeedItems,
        dispose: teardown,
      }
    },
    registerInteractiveStrategyNode: (
      opts: CreateInteractiveStrategyNodeOptions,
    ): InteractiveStrategyNodeHandle & { readonly nodeId: Id } => {
      const created = createInteractiveStrategyNode(opts)
      const unreg = nodeRegistry.registerNode(created.node)
      let torn = false
      const teardown = () => {
        if (torn) return
        torn = true
        heteroDisposers.delete(teardown)
        unreg()
        created.dispose()
      }
      heteroDisposers.add(teardown)
      return {
        nodeId: created.node.nodeId,
        node: created.node,
        stepTurn: created.stepTurn,
        dispose: teardown,
      }
    },
    routeAutonomousTurn: (input: AutonomousRouteInput): AutonomousRouteDecision => resolveAutonomousRoute(input),
    runWithSessionFaultBoundary: async <T>(
      sessionId: string,
      operation: string,
      fn: () => Promise<T> | T,
      opts?: { readonly timeoutMs?: number },
    ): Promise<
      | { readonly ok: true; readonly isolated: false; readonly timedOut: false; readonly value: T }
      | {
          readonly ok: false
          readonly isolated: true
          readonly timedOut: boolean
          readonly error: string
          readonly sessionId: string
          readonly operation: string
        }
    > => {
      const sid = String(sessionId || 'unknown-session').trim()
      const op = String(operation || 'session-op').trim()
      const timeoutMs = Math.max(20, Math.min(180_000, Number(opts?.timeoutMs) || 25_000))
      activeSessionFaultLocks.set(sid, (activeSessionFaultLocks.get(sid) ?? 0) + 1)
      let timer: ReturnType<typeof setTimeout> | null = null
      let timedOut = false
      try {
        const result = await Promise.race<T>([
          Promise.resolve().then(() => fn()),
          new Promise<T>((_, rejectPromise) => {
            timer = setTimeout(() => {
              timedOut = true
              rejectPromise(new Error(`session operation timed out after ${timeoutMs}ms (${op})`))
            }, timeoutMs)
          }),
        ])
        return { ok: true, isolated: false, timedOut: false, value: result }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err || 'unknown session error')
        sessionFaultSeq += 1
        const fault: SessionFaultRecord = Object.freeze({
          faultId: `sf-${sessionFaultSeq}-${Date.now()}`,
          sessionId: sid,
          operation: op,
          error: errMsg.slice(0, 400),
          timedOut,
          recordedAt: Date.now(),
        })
        recentSessionFaults.push(fault)
        while (recentSessionFaults.length > 32) recentSessionFaults.shift()
        try {
          workBridge.publishSharedWorkspaceFact({
            originSessionId: sid,
            title: `子会话异常隔离:${op}`.slice(0, 64),
            summary: `[isolated|timeout=${timedOut}] ${errMsg}`.slice(0, 320),
            classification: 'dsh-activity-progress',
          })
        } catch {
          /* isolate workspace publish */
        }
        return {
          ok: false,
          isolated: true,
          timedOut,
          error: errMsg,
          sessionId: sid,
          operation: op,
        }
      } finally {
        if (timer !== null) clearTimeout(timer)
        const nextCount = Math.max(0, (activeSessionFaultLocks.get(sid) ?? 1) - 1)
        if (nextCount === 0) activeSessionFaultLocks.delete(sid)
        else activeSessionFaultLocks.set(sid, nextCount)
      }
    },
    listRecentSessionFaults: (): readonly SessionFaultRecord[] => [...recentSessionFaults],
    registerManagedRouterSession: (sessionId: string, title?: string): void => {
      registerManagedRouterSessionInternal(sessionId, title)
    },
    isProtectedRouterSession: (sessionId: string): boolean => workBridge.isSessionProtectedFromArchive(sessionId),
    listManagedRouterSessionIds: (): readonly string[] => Object.freeze([...managedRouterSessionIds]),
    pollWatchedSessionsDeltaOnce: (): Promise<void> => workBridge.pollWatchedSessionsDeltaOnce(),
    listSessionCursorGaps: () => workBridge.listSessionCursorGaps(),
    trackManagedSessionForQuestions: (sessionId: string, title?: string): void => {
      const sid = String(sessionId || '').trim()
      if (!sid) return
      managedQuestionSessions.set(sid, String(title || sid).slice(0, 96))
    },
    listPendingUserQuestions: (): readonly PendingSessionUserQuestion[] => snapshotPendingQuestions(),
    onUserQuestionChange: (listener: () => void): (() => void) => {
      userQuestionListeners.add(listener)
      return () => {
        userQuestionListeners.delete(listener)
      }
    },
    answerUserQuestion: async (input: {
      readonly questionId: string
      readonly answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[]
      readonly answeredBy?: 'user-ui' | 'user-voice' | 'amadeus-delegated'
    }): Promise<{ readonly ok: boolean; readonly questionId: string; readonly sessionId?: string; readonly error?: string }> => {
      const qid = String(input.questionId || '').trim()
      const pending = pendingUserQuestions.get(qid)
      if (!pending) {
        return { ok: false, questionId: qid, error: `pending question not found: ${qid}` }
      }
      const normalized = {
        answers: (Array.isArray(input.answers) ? input.answers : []).map((a) => ({
          id: String(a.id),
          selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
          ...(typeof a.custom === 'string' && a.custom.trim() ? { custom: a.custom.trim() } : {}),
        })),
      }
      if (pending.resolve) {
        pending.resolve(normalized)
        workBridge.publishSharedWorkspaceFact({
          originSessionId: pending.sessionId,
          title: `选择题已回填:${pending.sessionTitle || pending.sessionId}`.slice(0, 64),
          summary: `[answeredBy=${input.answeredBy || 'user-ui'}] ${normalized.answers.map((a) => `${a.id}=${a.selected.join(',') || a.custom || ''}`).join(' ; ')}`.slice(0, 300),
          classification: 'dsh-task-result',
        })
        return { ok: true, questionId: qid, sessionId: pending.sessionId }
      }
      /* Continued/timed question fallback via official ctx.userQuestions.answer(agent, callId, answer) */
      const uqSvc = (ctx as unknown as { get?: (n: string) => unknown }).get?.('userQuestions') as
        | { answer?: (agent: unknown, callId: string, answer: unknown) => boolean }
        | undefined
      if (uqSvc && typeof uqSvc.answer === 'function' && pending.agent && pending.callId) {
        const accepted = uqSvc.answer(pending.agent, pending.callId, normalized)
        pendingUserQuestions.delete(qid)
        notifyUserQuestionListeners()
        return {
          ok: Boolean(accepted),
          questionId: qid,
          sessionId: pending.sessionId,
          ...(accepted ? {} : { error: 'userQuestions.answer returned false' }),
        }
      }
      return { ok: false, questionId: qid, sessionId: pending.sessionId, error: 'no live resolver for question' }
    },
    registerWorkSession: (input: RegisterWorkSessionInput) => workSessionRegistry.registerWorkSession(input),
    updateWorkSessionStatus: (workSessionId: string, status: WorkSessionStatus, detail?: string) =>
      workSessionRegistry.updateStatus(workSessionId, status, detail),
    appendWorkSessionEntry: (
      workSessionId: string,
      entry: { readonly role: 'system' | 'assistant' | 'user' | 'event'; readonly text: string; readonly recordedAt?: number },
    ) => workSessionRegistry.appendEntry(workSessionId, entry),
    inspectWorkSession: (workSessionId: string) => workSessionRegistry.inspectWorkSession(workSessionId),
    listWorkSessions: (opts?: { readonly includeArchived?: boolean }): readonly WorkSessionRecord[] =>
      workSessionRegistry.listWorkSessions(opts),
    archiveWorkSession: (workSessionId: string, reason?: string) =>
      workSessionRegistry.archiveWorkSession(workSessionId, reason),
    removeWorkSession: (workSessionId: string) => workSessionRegistry.removeWorkSession(workSessionId),
    configureEventPipeline: (opts: EventPipelineOptions): void => {
      if (disposed) return
      eventPipeline.dispose()
      eventPipeline = createEventPipeline(opts)
    },
    publishEvent: <TPayload = unknown>(eventName: string, payload: TPayload): EventPipelineEntry<TPayload> =>
      eventPipeline.publish(eventName, payload),
    replayEventsSince: <TPayload = unknown>(sinceSeq: number): EventPipelineReplayResult<TPayload> =>
      eventPipeline.replaySince<TPayload>(sinceSeq),
    getEventPipelineCursor: (): { readonly earliestSeq: number; readonly latestSeq: number; readonly size: number } =>
      Object.freeze({
        earliestSeq: eventPipeline.earliestSeq(),
        latestSeq: eventPipeline.latestSeq(),
        size: eventPipeline.size(),
      }),
    subscribeEvents: (listener: (entry: EventPipelineEntry) => void): (() => void) => eventPipeline.subscribe(listener),
    registerWatchdogProbe: (def: WatchdogProbeDefinition): (() => void) => watchdog.registerProbe(def),
    runWatchdogPatrol: (): Promise<WatchdogHealthSnapshot> => watchdog.patrolOnce(),
    runWatchdogPatrolOnce: (): Promise<WatchdogHealthSnapshot> => watchdog.patrolOnce(),
    startWatchdog: (intervalMs?: number): void => watchdog.start(intervalMs),
    stopWatchdog: (): void => watchdog.stop(),
    getWatchdogHealth: (): WatchdogHealthSnapshot => watchdog.getHealth(),
    isNativeRouterHostAvailable: (): boolean => resolveNativeAgentsService() !== null,
    getNativeAgentsService: (): NativeAgentsService | null => resolveNativeAgentsService(),
    createNativeRouter: (opts?: Omit<NativeRouterAgentOptions, 'agentsService'> & { readonly agentsService?: NativeAgentsService | (() => NativeAgentsService | null) | null }): NativeRouterAgent => {
      const agentsService = opts && 'agentsService' in opts ? opts.agentsService : resolveNativeAgentsService
      const userOnRotated = opts?.onSessionRotated
      const router = createNativeRouterAgent({
        ...(opts ?? {}),
        agentsService,
        resolveAgentPresets: () => {
          try {
            const untyped = ctx as unknown as {
              get?: (n: string) => unknown
              root?: { get?: (n: string) => unknown }
            }
            const svc = untyped.get?.('agentPresets') ?? untyped.root?.get?.('agentPresets')
            return svc && typeof svc === 'object' ? (svc as NativeAgentPresetsServiceLike) : null
          } catch {
            return null
          }
        },
        onSessionRotated: (newSid) => {
          registerManagedRouterSessionInternal(newSid, 'Amadeus Router')
          userOnRotated?.(newSid)
        },
        getAssembleDiagnostics: (sid) => routerAssembleDiagBySession.get(sid) ?? null,
      })
      registerManagedRouterSessionInternal(router.sessionId, 'Amadeus Router')
      managedNativeRouters.add(router)
      return router
    },
    createStandingIntentionStore: (opts?: StandingIntentionStoreOptions): StandingIntentionStore =>
      createStandingIntentionStore(opts),
    configureDurableExecutionStore: (opts?: DurableExecutionStoreOptions): DurableExecutionStore => {
      if (!disposed) {
        durableExecutionStore = createDurableExecutionStore(opts)
      }
      return durableExecutionStore
    },
    getDurableExecutionStore: (): DurableExecutionStore => durableExecutionStore,
    getPersistenceHealth: () => {
      const durableExecution = durableExecutionStore.getPersistenceHealth()
      const sessionBindings = sessionBindingRegistry.getPersistenceHealth()
      const anyCorruptLocked = Boolean(durableExecution.corruptLocked || sessionBindings.corruptLocked)
      const anyRecoveredFromBak = Boolean(durableExecution.recoveredFromBak || sessionBindings.recoveredFromBak)
      return Object.freeze({
        ok: Boolean(durableExecution.ok && sessionBindings.ok),
        anyCorruptLocked,
        anyRecoveredFromBak,
        durableExecution,
        sessionBindings,
      })
    },
    recoverCorruptPersistence: (target: 'durable' | 'bindings' | 'all' = 'all') => {
      const unlockedStores: string[] = []
      if ((target === 'durable' || target === 'all') && durableExecutionStore.acknowledgeCorruptBackupAndUnlock()) {
        unlockedStores.push('durableExecution')
      }
      if ((target === 'bindings' || target === 'all') && sessionBindingRegistry.acknowledgeCorruptBackupAndUnlock()) {
        unlockedStores.push('sessionBindings')
      }
      const durableExecution = durableExecutionStore.getPersistenceHealth()
      const sessionBindings = sessionBindingRegistry.getPersistenceHealth()
      return Object.freeze({
        ok: !durableExecution.corruptLocked && !sessionBindings.corruptLocked,
        unlockedStores: Object.freeze(unlockedStores),
        health: Object.freeze({
          ok: Boolean(durableExecution.ok && sessionBindings.ok),
          anyCorruptLocked: Boolean(durableExecution.corruptLocked || sessionBindings.corruptLocked),
          anyRecoveredFromBak: Boolean(durableExecution.recoveredFromBak || sessionBindings.recoveredFromBak),
          durableExecution,
          sessionBindings,
        }),
      })
    },
    listDurableWorks: (opts?: { readonly includeEnded?: boolean }): readonly DurableWorkRecord[] =>
      durableExecutionStore.listWorks(opts),
    reconcileDurableWorkOnBoot: (opts?: DurableBootReconcileOptions): Promise<DurableBootReconcileResult> =>
      durableExecutionStore.reconcileOnBoot({
        probeSession: opts?.probeSession ?? ((sid) => workBridge.probeSessionLive(sid)),
        attachRealtimeWatch: opts?.attachRealtimeWatch ?? ((sid) => workBridge.attachSessionRealtimeWatch(sid)),
        archivedSessionIds: opts?.archivedSessionIds ?? workBridge.listArchivedDshSessionIds(),
        ...(opts?.activeSessionIds ? { activeSessionIds: opts.activeSessionIds } : {}),
        ...(opts?.activeCommitmentIds ? { activeCommitmentIds: opts.activeCommitmentIds } : {}),
        ...(typeof opts?.staleOpenWorkMs === 'number' ? { staleOpenWorkMs: opts.staleOpenWorkMs } : {}),
        ...(opts?.isSessionArchived ? { isSessionArchived: opts.isSessionArchived } : {}),
        ...(typeof opts?.staleHostRestartedMs === 'number' ? { staleHostRestartedMs: opts.staleHostRestartedMs } : {}),
        ...(opts?.onRecoveredWork ? { onRecoveredWork: opts.onRecoveredWork } : {}),
        ...(typeof opts?.nowMs === 'number' ? { nowMs: opts.nowMs } : {}),
      }),
    drainDurableOutbox: (
      deliverFn: (item: StoredOutboxItem) => Promise<DurableOutboxDeliverOutcome> | DurableOutboxDeliverOutcome,
      nowMs?: number,
    ): Promise<DurableOutboxDrainResult> => durableExecutionStore.drainOutbox(deliverFn, nowMs),
    reconcileUnknownOutboxOnBoot: (
      reconcileFn: Parameters<DurableExecutionStore['reconcileUnknownOutboxOnBoot']>[0],
      nowMs?: number,
    ) => durableExecutionStore.reconcileUnknownOutboxOnBoot(reconcileFn, nowMs),
    getNextOutboxDueAt: (): number | null => durableExecutionStore.getNextOutboxDueAt(),
    onOutboxEnqueued: (listener: (item: StoredOutboxItem) => void): (() => void) =>
      durableExecutionStore.onOutboxEnqueued(listener),
    retryDurableWork: (workId: string, nowMs?: number): DurableWorkRecord | null =>
      durableExecutionStore.retryWork(workId, nowMs),
    deliverHumanMessageToWork: (workId: string, text: string, nowMs?: number): DurableWorkRecord | null =>
      durableExecutionStore.deliverHumanMessage(workId, text, nowMs),
    upsertDurableGoal: (input: DurableGoalInput): DurableGoalRecord => durableExecutionStore.upsertDurableGoal(input),
    getDurableGoal: (goalId: string): DurableGoalRecord | null => durableExecutionStore.getDurableGoal(goalId),
    listDurableGoals: (opts?: { readonly includeEnded?: boolean }): readonly DurableGoalRecord[] =>
      durableExecutionStore.listDurableGoals(opts),
    recordGoalStageOutcome: (input: RecordGoalStageOutcomeInput): RecordGoalStageOutcomeResult =>
      durableExecutionStore.recordGoalStageOutcome(input),
    transitionGoalStatus: (
      goalId: string,
      status: DurableGoalStatus,
      patch?: { readonly recoveryNote?: string | null; readonly nowMs?: number },
    ): DurableGoalRecord | null => durableExecutionStore.transitionGoalStatus(goalId, status, patch),
    reconcileDurableGoalsOnBoot: async (
      opts: DurableGoalBootReconcileOptions = {},
    ): Promise<DurableGoalBootReconcileResult> => {
      const goalsSvc = (ctx as unknown as { get?(name: string): { syncGoal?(goal: DurableGoalRecord): Promise<void> | void } | undefined }).get?.('goals')
      return await durableExecutionStore.reconcileGoalsOnBoot({
        ...opts,
        syncDshGoal: async (goal) => {
          if (typeof opts.syncDshGoal === 'function') await opts.syncDshGoal(goal)
          if (goalsSvc && typeof goalsSvc.syncGoal === 'function') {
            try {
              await goalsSvc.syncGoal(goal)
            } catch {
              /* isolate optional ctx.goals sync */
            }
          }
        },
      })
    },
    getSessionRecoveryController: (): SessionRecoveryController => sessionRecovery,
    createSessionRecoveryController: (opts?: SessionRecoveryControllerOptions): SessionRecoveryController =>
      createSessionRecoveryController(opts),
    executeWithSessionRecovery: <T>(opts: ExecuteWithRecoveryOptions<T>): Promise<ExecuteWithRecoveryResult<T>> =>
      sessionRecovery.executeWithRecovery(opts),
    observeSessionRetryEvent: (sessionId: string, event: SessionRetryEvent): void =>
      sessionRecovery.observeSessionEvent(sessionId, event),
    recordExternalModelFailover: (input: {
      readonly sessionId: string
      readonly from: string
      readonly to: string
      readonly reason: string
      readonly at?: number
    }) => sessionRecovery.recordExternalFailover(input),
    clearSessionRecoveryState: (sessionId: string): void => sessionRecovery.clearSession(sessionId),
    getRecoveryHealthSnapshot: (): SessionRecoveryHealthSnapshot => sessionRecovery.getHealthSnapshot(),
    onRecoveryHealthChange: (listener: (snapshot: SessionRecoveryHealthSnapshot) => void): (() => void) =>
      sessionRecovery.onHealthChange(listener),
    getTrafficShaper: (): ProviderTrafficShaper => trafficShaper,
    getLlmTrafficSnapshot: (nowMs?: number): LlmTrafficWindowSnapshot => trafficShaper.getTrafficWindowSnapshot(nowMs),
    formatLlmTrafficLog: (nowMs?: number): string => trafficShaper.formatTrafficLogLine(nowMs),
    scheduleProviderTraffic: <T>(opts: TrafficScheduleOptions<T>): Promise<T> => trafficShaper.schedule(opts),
    recordLlmTrafficOutcome: (input: TrafficOutcomeInput): void => trafficShaper.recordOutcome(input),
    recordProviderRateLimit: (
      provider: string,
      opts?: { readonly retryAfterMs?: number; readonly caller?: string; readonly model?: string; readonly nowMs?: number },
    ): void => trafficShaper.recordRateLimit(provider, opts),
    isProviderRateLimited: (provider: string, nowMs?: number): boolean => trafficShaper.isProviderRateLimited(provider, nowMs),
    setActiveRouterProvider: (provider: string | null): void => {
      activeRouterProvider = typeof provider === 'string' && provider.trim() ? provider.trim() : null
    },
    setAuthorizedModelPool: (models: readonly AuthorizedModelRef[]): void => {
      authorizedModelPool = Array.isArray(models)
        ? Object.freeze(
            models
              .filter((m) => m && typeof m.provider === 'string' && m.provider.trim() && typeof m.model === 'string' && m.model.trim())
              .map((m) => Object.freeze({ provider: m.provider.trim(), model: m.model.trim(), ...(m.name ? { name: m.name } : {}) })),
          )
        : []
    },
    getActiveSessionProviders: (): readonly string[] => workBridge.getActiveWorkerProviders(),
    createEventCoalescingBatcher: <T>(opts: EventCoalescingBatcherOptions<T>): EventCoalescingBatcher<T> =>
      createEventCoalescingBatcher(opts),
    getRouterPresetStatus: () => routerPresetHandle.getStatus(),
    getRouterPresetDefinition: () => buildAmadeusRouterPresetDefinition(),
    routerPresetId: AMADEUS_ROUTER_PRESET_ID,
    setFocusViewportTarget: (nodeId: Id | null, note = ''): { readonly focusNodeId: Id | null; readonly note: string } => {
      activeFocusNodeId = nodeId ? nodeId.trim() : null
      activeFocusNote = String(note || '').slice(0, 160)
      return Object.freeze({ focusNodeId: activeFocusNodeId, note: activeFocusNote })
    },
    getFocusViewportSnapshot: async (): Promise<{
      readonly ok: boolean
      readonly focusNodeId: Id | null
      readonly focusNote: string
      readonly inspection: AmadeusNodeInspectResult | null
      readonly nodes: readonly AmadeusNodeSummary[]
    }> => {
      const nodes = nodeRegistry.listNodes()
      const resolvedId = activeFocusNodeId && nodeRegistry.getNode(activeFocusNodeId)
        ? activeFocusNodeId
        : (nodes[0]?.nodeId ?? null)
      const inspection = resolvedId ? await nodeRegistry.inspectNode(resolvedId, { maxItems: 6 }) : null
      return Object.freeze({
        ok: true,
        focusNodeId: resolvedId,
        focusNote: activeFocusNote,
        inspection,
        nodes,
      })
    },
    getDisplayViewModel: (syncTopo = true): DisplayViewModel =>
      syncTopo ? syncDisplayTopologies() : displayKernel.getViewModel(),
    controlDisplay: (cmd: DisplayControlAction, requestMessageId?: Id): DisplayControlResult => {
      syncDisplayTopologies()
      return displayKernel.applyControl(cmd, requestMessageId)
    },
    upsertDisplayCuaWorker: (input: DisplayCuaWorkerInput): DisplayViewModel => displayKernel.upsertCuaWorker(input),
    removeDisplayCuaWorker: (sessionId: string): boolean => displayKernel.removeCuaWorker(sessionId),
    recordDisplayCompletionReport: (input: DisplayCompletionReportInput): DisplayCompletionReport =>
      displayKernel.recordCompletionReport(input),
    tickDisplayCarousel: (nowMs?: number) => displayKernel.tickCarousel(nowMs),
    onDisplayChange: (listener: (vm: DisplayViewModel) => void): (() => void) => displayKernel.onChange(listener),
    threadSubscriptions,
    migrateLegacyWatchPolicies,
    continuationTracker,
    createRouterTriggerBatcher,
    createPerceptionThreeWayArbiter,
    channelProfiles,
    applyChannelExpressionProfile,
    buildExpressionCausalRecord,
    guardInternalControlNotUserRole,
    hostMemoryRuntime,
    behavioralContext,
    personaAuthority,
    liveProjection,
    reflexDegraded,
    continuousSpeculative,
    openProblems,
    queryWatchdogDiagnostic: (question?: string) => watchdog.queryDiagnosticSummary(question),
    registerThreadSubscriberDispatch: (
      workerId: Id,
      listener: (ev: Readonly<Record<string, unknown>>) => void,
    ): (() => void) => {
      const wid = String(workerId || '').trim()
      if (!wid) return () => {}
      threadSubscriberDispatchers.set(wid, listener)
      return () => {
        if (threadSubscriberDispatchers.get(wid) === listener) {
          threadSubscriberDispatchers.delete(wid)
        }
      }
    },
    dispatchThreadFastPathEvent: (
      input: Parameters<ThreadSubscriptionEngine['ingestEvent']>[0] & {
        readonly threadId?: Id
        readonly payload?: Readonly<Record<string, unknown>>
      },
    ) => dispatchThreadFastPathEventInternal(input),
    getThreadSubscriptionMetrics: () =>
      Object.freeze({
        threadCount: threadSubscriptions.listThreads().length,
        activeSubscriptionCount: threadSubscriptions.listAllSubscriptions().filter((s) => s.active).length,
        fastPathHits: threadFastPathHits,
        slowPathFallbacks: threadSlowPathFallbacks,
      }),
    buildBehavioralContext: (input: Parameters<BehavioralContextEngine['buildBehavioralContext']>[0]) =>
      behavioralContext.buildBehavioralContext(input),
    getCuratedMcpStatus: (runProbe?: boolean) => hostMemoryRuntime.getCuratedMcpStatus(runProbe),
    getCuratedMcpStatusSync: () => hostMemoryRuntime.getCuratedMcpStatusSync(),
    queryUnifiedMemory: (input: Parameters<HostMemoryRuntime['queryUnifiedMemory']>[0]) =>
      hostMemoryRuntime.queryUnifiedMemory(input),
    rememberUnifiedMemory: (input: Parameters<HostMemoryRuntime['rememberUnifiedMemory']>[0]) =>
      hostMemoryRuntime.rememberUnifiedMemory(input),
    retractUnifiedMemory: (input: Parameters<HostMemoryRuntime['retractUnifiedMemory']>[0]) =>
      hostMemoryRuntime.retractUnifiedMemory(input),
    importCuratedMemoryFromWife: (opts?: Parameters<HostMemoryRuntime['importCuratedMemoryFromWife']>[0]) =>
      hostMemoryRuntime.importCuratedMemoryFromWife(opts),
    disposeAll: (): void => {
      if (disposed) return
      disposed = true
      try {
        unsubDisplayTaskMirror()
      } catch {
        /* ignore */
      }
      try {
        unsubDisplayApprovalMirror()
      } catch {
        /* ignore */
      }
      if (offDisplayCuaEvent) {
        try {
          offDisplayCuaEvent()
        } catch {
          /* ignore */
        }
        offDisplayCuaEvent = null
      }
      displayKernel.dispose()
      try {
        unsubDurableTaskMirror()
      } catch {
        /* ignore */
      }
      sessionRecovery.dispose()
      trafficShaper.dispose()
      watchdog.dispose()
      eventPipeline.dispose()
      for (const r of [...managedNativeRouters]) {
        try {
          r.dispose()
        } catch {
          /* ignore */
        }
      }
      managedNativeRouters.clear()
      if (disposeRouterSystemPromptFilter) {
        try {
          disposeRouterSystemPromptFilter()
        } catch {
          /* ignore */
        }
        disposeRouterSystemPromptFilter = null
      }
      routerAssembleDiagBySession.clear()
      if (disposeUserQuestionWaterfall) {
        try {
          disposeUserQuestionWaterfall()
        } catch {
          /* ignore */
        }
        disposeUserQuestionWaterfall = null
      }
      for (const pending of [...pendingUserQuestions.values()]) {
        try {
          pending.cleanupAbort?.()
          pending.reject?.(new Error('amadeus-service-disposed'))
        } catch {
          /* ignore */
        }
      }
      pendingUserQuestions.clear()
      userQuestionListeners.clear()
      unsubNodeSalienceBridge()
      for (const fn of [...heteroDisposers]) fn()
      heteroDisposers.clear()
      salienceEngine.dispose()
      vocalProprioception.dispose()
      for (const h of [...attachedDshSessionNodes.values()]) {
        h.dispose()
      }
      attachedDshSessionNodes.clear()
      nodeRegistry.dispose()
      void workerPresetHandle.dispose()
      void routerPresetHandle.dispose()
      for (const [runId, tracker] of activeRuns) {
        cancelRun(runId, `dispose-${runId}`, 'service-disposed')
        for (const ctrl of tracker.controllers.values()) ctrl.abort('service-disposed')
        tracker.controllers.clear()
      }
      activeRuns.clear()
      for (const edge of mediaEdges.values()) edge.dispose()
      mediaEdges.clear()
      edgeRefCounts.clear()
      runtimeHandles.clear()
      channelTransports.clear()
      for (const entry of [...dynamicComponentEntries.values()]) {
        try {
          entry.disposeRuntime()
        } catch {
          /* ignore */
        }
        try {
          entry.disposeComp()
        } catch {
          /* ignore */
        }
        try {
          entry.disposeSource()
        } catch {
          /* ignore */
        }
      }
      dynamicComponentEntries.clear()
      void sessionPoolRuntime.disposeAll().catch(() => {})
      sessionBindingRegistry.dispose()
      topologyNodeStats.clear()
      topologyRunStats.clear()
      threadSubscriberDispatchers.clear()
      languageAuthority.dispose()
      externalEvents.dispose()
      liveProjection.dispose()
      reflexDegraded.dispose()
      continuousSpeculative.dispose()
      openProblems.dispose()
      topologyEdgeStats.clear()
      components.clear()
      builtinComponents.clear()
      continuousTopologyWatchers.clear()
      sources.clear()
      topologyRuntime.dispose()
      workBridge.dispose()
      workspace.dispose()
      void hostMemoryRuntime.dispose().catch(() => {})
    },
    listSessionPools: () => sessionPoolRuntime.listSessionPools(),
    controlSessionPool: (poolId: string, cmd: Parameters<DshSessionPoolRuntime['controlSessionPool']>[1]) =>
      sessionPoolRuntime.controlSessionPool(poolId, cmd),
    hasActivePoolSessionId: (sessionId: string) => sessionPoolRuntime.hasActivePoolSessionId(sessionId),
  }

  /* Built-in multi-instance components & language composition live in ./builtin-components.ts (Rv-5 thin composition root). */
  const builtinComponentsRuntime = registerCoreBuiltinComponents({
    principalId,
    personaId,
    getGeneration: () => generation,
    workspace,
    languageAuthority,
    personaAuthority,
    channelProfiles,
    workBridge,
    sessionBindingRegistry,
    displayKernel,
    syncDisplayTopologies,
    getCircuitBreakerState: () => instance.getCircuitBreakerState(),
    getRegisteredLanguageComposer: () => registeredLanguageComposer,
    getAuthorizedModelPool: () => authorizedModelPool,
    getOrCreateNodeStats,
    envelopeSchema: AMADEUS_ENVELOPE_SCHEMA,
    registerComponent: instance.registerComponent,
    queryAndExpandWorkspaceContext: instance.queryAndExpandWorkspaceContext,
    listDshModels: instance.listDshModels,
    invokeDshModel: instance.invokeDshModel,
  })
  const sessionPoolRuntime: DshSessionPoolRuntime = registerDshSessionPoolComponent({
    ctx,
    principalId,
    getGeneration: () => generation,
    workspace,
    workBridge,
    sessionBindingRegistry,
    trafficShaper,
    getCircuitBreakerState: () => instance.getCircuitBreakerState(),
    getAuthorizedModelPool: () => authorizedModelPool,
    getOrCreateNodeStats,
    envelopeSchema: AMADEUS_ENVELOPE_SCHEMA,
    registerComponent: instance.registerComponent,
  })

  return instance
}

export { applyRouterForegroundGuard, createRouterForegroundGuard }

export function apply(ctx: Context, config?: Partial<AmadeusHostConfigType>): void {
  const service = createAmadeusCoreInstance(ctx, config)
  const reflect = (ctx as unknown as { reflect?: { provide?(n: string, v: unknown): void } }).reflect
  if (typeof reflect?.provide === 'function') {
    reflect.provide('amadeus', service)
  } else {
    ;(ctx as unknown as { provide(n: string): void; set(n: string, v: unknown): void }).provide('amadeus')
    ;(ctx as unknown as { set(n: string, v: unknown): void }).set('amadeus', service)
  }
  ctx.effect(() => () => {
    service.disposeAll()
  })
}
