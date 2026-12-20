/* Orchestration data types without runtime ownership. */
export type Id = string
export type Version = string

export type JsonScalar = string | number | boolean | null
export type JsonValue =
  | JsonScalar
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

export type ScalarChoices<T extends JsonScalar> =
  | { readonly const: T; readonly enum?: never }
  | { readonly const?: never; readonly enum: readonly T[] }
  | { readonly const?: never; readonly enum?: never }

export interface SchemaAnnotations {
  readonly secret?: boolean
}

export type Schema = SchemaAnnotations &
  (
    | ({
        readonly type: 'string'
        readonly minLength?: number
        readonly maxLength: number
      } & ScalarChoices<string>)
    | ({
        readonly type: 'number' | 'integer'
        readonly minimum?: number
        readonly maximum?: number
      } & ScalarChoices<number>)
    | ({
        readonly type: 'boolean'
      } & ScalarChoices<boolean>)
    | ({
        readonly type: 'null'
      } & ScalarChoices<null>)
    | {
        readonly type: 'array'
        readonly items: Schema
        readonly minItems?: number
        readonly maxItems: number
      }
    | {
        readonly type: 'object'
        readonly properties: Readonly<Record<string, Schema>>
        readonly required: readonly string[]
        readonly additionalProperties: false
      }
  )

export type FieldPath = readonly string[]

export type MatchExpr =
  | {
      readonly op: 'eq'
      readonly path: FieldPath
      readonly value: JsonScalar
    }
  | {
      readonly op: 'in'
      readonly path: FieldPath
      readonly values: readonly JsonScalar[]
    }
  | {
      readonly op: 'range'
      readonly path: FieldPath
      readonly minimum: number
      readonly maximum: number
    }
  | {
      readonly op: 'and'
      readonly terms: readonly MatchExpr[]
    }


export type ComponentCategory =
  | 'input-channel'
  | 'processing'
  | 'output-channel'

export type ActivationKind = 'finite' | 'event-driven'
export type PortPurpose = 'observe' | 'dispatch' | 'consume'
export type PortTransport = 'text-stream' | 'structured-envelope' | 'binary-media-stream'

interface PortBase {
  readonly name: Id
  readonly eventType: Id
  readonly transport?: PortTransport
  readonly schema: Schema
  readonly maxPayloadBytes: number
  readonly classification: Id
}

export interface InputPort extends PortBase {
  readonly direction: 'in'
  readonly required: boolean
  readonly purpose: PortPurpose
}

export interface OutputPort extends PortBase {
  readonly direction: 'out'
}

export type PortDecl = InputPort | OutputPort

export interface Budget {
  readonly maxSteps: number
  readonly maxWallMs: number
  readonly maxTokens: number
}

export interface LineageBudget extends Budget {
  readonly maxDepth: number
  readonly maxRuns: number
  readonly maxExternalJobs: number
}

export interface NetworkBudget extends Budget {
  readonly maxActiveRuns: number
  readonly maxActiveLineages: number
  readonly maxExternalJobs: number
}

export interface CapabilityRef {
  readonly id: Id
  readonly version: Version
}

export interface PipelineRef {
  readonly id: Id
  readonly version: Version
}

export interface SourceBinding {
  readonly sourceId: Id
  readonly port: Id
  readonly keyFields: readonly FieldPath[]
  readonly ttlMs: number
  readonly mode: 'resume'
}

export interface RetryPolicy {
  readonly maxAttempts: number
  readonly backoffMs: number
}

interface NodeBase {
  readonly nodeId: Id
  readonly inputs: readonly InputPort[]
  readonly outputs: readonly OutputPort[]
  readonly activation: ActivationKind
  readonly sourceBinding: SourceBinding | null
  readonly budget: Budget
  readonly retry: RetryPolicy | null
  readonly revision: number
}

export interface AtomicNodeIR extends NodeBase {
  readonly kind: 'atomic'
  readonly capabilityId: Id
  readonly capabilityVersion: Version
  readonly pipelineRef?: never
}

export interface PipelineNodeIR extends NodeBase {
  readonly kind: 'pipeline'
  readonly pipelineRef: PipelineRef
  readonly capabilityId?: never
  readonly capabilityVersion?: never
}

export type NodeIR = AtomicNodeIR | PipelineNodeIR

export interface PortRef {
  readonly nodeId: Id
  readonly port: Id
}

export interface Edge {
  readonly relation: 'data'
  readonly from: PortRef
  readonly to: PortRef
  readonly window: number
}

export interface PortExport {
  readonly direction: 'in' | 'out'
  readonly port: Id
  readonly nodeId: Id
  readonly nodePort: Id
}

export interface NodeEndpoint {
  readonly instanceId?: Id
  readonly nodePath: Id
}

export interface WorkspaceRelation {
  readonly relationId: Id
  readonly relation: 'workspace'
  readonly node: NodeEndpoint
  readonly readScope: {
    readonly subjectId: Id
    readonly taskScope: Id
    readonly fields: readonly Id[]
    readonly maxBytes: number
  }
  readonly writeCandidate: {
    readonly kinds: readonly Id[]
    readonly fields: readonly Id[]
    readonly maxBytes: number
  }
  readonly expiresAt: number
}

export interface ExternalSessionTarget {
  readonly sessionId: Id
  readonly generation: number
}

export type SessionDeliveryMode = 'inject' | 'steer' | 'followup'

export interface SessionRelation {
  readonly relationId: Id
  readonly relation: 'session'
  readonly from: NodeEndpoint
  readonly to: NodeEndpoint | ExternalSessionTarget
  readonly messageKinds: readonly Id[]
  readonly fields: readonly Id[]
  readonly maxPayloadBytes: number
  readonly maxMessages: number
  readonly maxHops: number
  readonly ttlMs: number
  readonly delivery: SessionDeliveryMode
}

export interface PipelineIR {
  readonly kind: 'pipeline'
  readonly id: Id
  readonly version: Version
  readonly revision: number
  readonly createdBy: 'model' | 'user' | 'config'
  readonly runMode?: 'run-once' | 'continuous'
  readonly expiresAt: number
  readonly nodes: readonly NodeIR[]
  readonly edges: readonly Edge[]
  readonly portsIn: readonly InputPort[]
  readonly portsOut: readonly OutputPort[]
  readonly exports: readonly PortExport[]
  readonly workspaceRelations: readonly WorkspaceRelation[]
  readonly sessionRelations: readonly SessionRelation[]
  readonly budget: Budget
}

export interface PipelineInstance {
  readonly instanceId: Id
  readonly pipelineRef: PipelineRef
  readonly enabled: boolean
  readonly entryPolicy: {
    readonly maxPendingRuns: number
    readonly maxConcurrentRuns: number
  }
}

export interface InstancePortRef {
  readonly instanceId: Id
  readonly port: Id
}

export interface Binding {
  readonly bindingId: Id
  readonly relation: 'channel'
  readonly purpose: PortPurpose
  readonly from: InstancePortRef
  readonly to: InstancePortRef
  readonly match: MatchExpr | null
  readonly dedupKey: readonly FieldPath[]
  readonly window: number
  readonly dedupWindowMs: number
  readonly expiresAt: number
  readonly lineageBudget: LineageBudget
}

export interface SourceIngress {
  readonly ingressId: Id
  readonly sourceId: Id
  readonly to: InstancePortRef
  readonly match: MatchExpr | null
  readonly dedupKey: readonly FieldPath[]
  readonly window: number
  readonly dedupWindowMs: number
  readonly expiresAt: number
  readonly lineageBudget: LineageBudget
}

export interface NetworkIR {
  readonly kind: 'network'
  readonly id: Id
  readonly version: Version
  readonly revision: number
  readonly createdBy: 'model' | 'user' | 'config'
  readonly expiresAt: number
  readonly instances: readonly PipelineInstance[]
  readonly bindings: readonly Binding[]
  readonly sourceIngresses: readonly SourceIngress[]
  readonly workspaceRelations: readonly WorkspaceRelation[]
  readonly sessionRelations: readonly SessionRelation[]
  readonly budget: NetworkBudget
}

export type OrchestrationIR = PipelineIR | NetworkIR

export type AudienceTrustTier =
  | 'local-foreground'
  | 'local-workspace'
  | 'external-trusted'
  | 'external-public'

export interface PolicyModulationDecl {
  readonly supported: boolean
  readonly schema?: Schema
  readonly maxPayloadBytes?: number
}

export interface SituationSummaryDecl {
  readonly eventType: Id
  readonly schema: Schema
  readonly classification: Id
  readonly maxPayloadBytes: number
}

export interface ComponentControl {
  readonly context: true
  readonly receipt: true
  readonly cancel: boolean
  readonly quiescent: boolean
  readonly policyModulation?: PolicyModulationDecl
}

interface ComponentBase {
  readonly componentId: Id
  readonly version: Version
  readonly capabilityId: Id
  readonly maxInstances?: number
  readonly classifications: readonly Id[]
  readonly inputs: readonly InputPort[]
  readonly outputs: readonly OutputPort[]
  readonly activations: readonly ActivationKind[]
  readonly control: ComponentControl
  readonly situationSummary?: SituationSummaryDecl
  readonly budget: Budget
  readonly expiresAt: number
}

export interface InputComponentDecl extends ComponentBase {
  readonly category: 'input-channel'
  readonly sourceId: Id
}

export interface ProcessingComponentDecl extends ComponentBase {
  readonly category: 'processing'
  readonly execution: 'native' | 'llm'
}

export interface OutputComponentDecl extends ComponentBase {
  readonly category: 'output-channel'
  readonly audienceScope: Id
  readonly trustTier?: AudienceTrustTier
}

export type ComponentDecl =
  | InputComponentDecl
  | ProcessingComponentDecl
  | OutputComponentDecl

export type SourceDelivery =
  | { readonly kind: 'event' }
  | {
      readonly kind: 'polling'
      readonly intervalMs: number
      readonly durationMs: number
    }

export interface SourceDecl {
  readonly sourceId: Id
  readonly version: Version
  readonly eventType: Id
  readonly schema: Schema
  readonly classification: Id
  readonly maxPayloadBytes: number
  readonly expiresAt: number
  readonly delivery: SourceDelivery
}

export interface OrchestrationLimits {
  readonly maxAtomicNodes: number
  readonly maxCompositeDepth: number
  readonly maxFanOut: number
  readonly maxInputQueue: number
  readonly maxForegroundPending: number
  readonly maxConcurrent: number
  readonly maxCandidates: number
  readonly maxFocusItems: number
  readonly maxFocusBytes: number
  readonly maxFrameBytes: number
  readonly maxPeripheralItems: number
  readonly maxEnvelopeBytes: number
  readonly maxControlPending: number
  readonly maxLineageDepth: number
  readonly maxRunsPerLineage: number
  readonly maxActiveRuns: number
  readonly maxActiveLineages: number
  readonly maxNetworkInstances: number
  readonly maxNetworkBindings: number
  readonly maxDedupKeysPerBinding: number
  readonly maxExternalJobs: number
}

export interface CompileCatalog {
  readonly components: readonly ComponentDecl[]
  readonly pipelines: readonly PipelineIR[]
  readonly sources: readonly SourceDecl[]
}

export interface GrantSnapshot {
  readonly principalId: Id
  readonly revision: number
  readonly expiresAt: number
  readonly capabilityRefs: readonly CapabilityRef[]
  readonly sourceIds: readonly Id[]
  readonly pipelineIds: readonly Id[]
  readonly networkIds: readonly Id[]
  readonly outputScopes: readonly Id[]
}

export interface RevisionBaseline {
  readonly kind: 'pipeline' | 'network'
  readonly id: Id
  readonly version: Version | null
  readonly revision: number
}

export interface CompileContext {
  readonly nowMs: number
  readonly expectedGrantRevision: number
  readonly grants: GrantSnapshot
  readonly baseline: RevisionBaseline
  readonly catalog: CompileCatalog
  readonly classificationIds: readonly Id[]
  readonly limits: OrchestrationLimits
  readonly budgetCaps: {
    readonly run: Budget
    readonly lineage: LineageBudget
    readonly network: NetworkBudget
  }
}

export type CheckName =
  | 'existence'
  | 'topology'
  | 'typing'
  | 'bounds'
  | 'budget'
  | 'grant'
  | 'secret'
  | 'freshness'

export type RejectCode =
  | 'invalid-shape'
  | 'invalid-value'
  | 'duplicate-id'
  | 'missing-reference'
  | 'ambiguous-reference'
  | 'unsupported-feature'
  | 'cycle'
  | 'duplicate-edge'
  | 'multiple-producers'
  | 'invalid-schema'
  | 'invalid-match'
  | 'incompatible-schema'
  | 'classification-mismatch'
  | 'invalid-export'
  | 'limit-exceeded'
  | 'budget-exceeded'
  | 'denied'
  | 'grant-expired'
  | 'grant-revision-mismatch'
  | 'secret-crossing'
  | 'expired'
  | 'revision-mismatch'
  | 'version-reused'
  | 'missing-gw-state-ingress'
  | 'missing-gw-control-reachability'
  | 'unauthorized-outbound-audience'

export interface RejectReason {
  readonly check: CheckName
  readonly code: RejectCode
  readonly path: string
  readonly message: string
  readonly retryable: boolean
}

export type CompileResult =
  | {
      readonly ok: true
      readonly input: OrchestrationIR
      readonly grantRevision: number
      readonly checksRun: readonly CheckName[]
    }
  | {
      readonly ok: false
      readonly reasons: readonly RejectReason[]
      readonly checksRun: readonly CheckName[]
    }
