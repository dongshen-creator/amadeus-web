/* Group 2 compile-time probes: G2-T01..T09 and the CT01..CT13 type-level decisions.
   Negative probes use @ts-expect-error so a silently widened type fails typecheck. */
import type {
  Binding,
  Budget,
  CompileContext,
  CompileResult,
  ComponentDecl,
  GrantSnapshot,
  InputComponentDecl,
  InputPort,
  LineageBudget,
  NetworkBudget,
  NetworkIR,
  NodeIR,
  OrchestrationIR,
  OrchestrationLimits,
  OutputComponentDecl,
  OutputPort,
  PipelineIR,
  ProcessingComponentDecl,
  RevisionBaseline,
  Schema,
  SourceBinding,
  SourceDecl,
  SourceIngress,
} from '../../src/orchestration/index.ts'
import {
  CHECK_ORDER,
  ORCHESTRATION_DEFAULT_LIMITS,
  ORCHESTRATION_GUARD_LIMITS,
} from '../../src/orchestration/index.ts'
import {
  baseContext,
  basePipeline,
  bindingA,
  fixtureNetwork,
  inputComponentA,
  nodeA1,
  outputComponentB,
  portContext,
  portPipeline,
  processingComponentA,
  sourceA,
  sourceIngressA,
} from './fixtures.ts'

/* G2-T01: all three component categories, the pipeline IR and the network IR are assignable. */
export const t01Components: readonly ComponentDecl[] = [inputComponentA, processingComponentA, outputComponentB]
export const t01Pipelines: readonly OrchestrationIR[] = [basePipeline, portPipeline, fixtureNetwork]
export const t01Contexts: readonly CompileContext[] = [baseContext, portContext]

/* G2-T02: atomic and pipeline node references are mutually exclusive. */
export const t02Atomic: NodeIR = nodeA1
export const t02PipelineNode: NodeIR = { nodeId: 'n', kind: 'pipeline', pipelineRef: { id: 'p', version: '1.0.0' }, inputs: [], outputs: [], activation: 'finite', sourceBinding: null, budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 }, retry: null, revision: 0 }
// @ts-expect-error atomic nodes may not carry a pipelineRef
export const t02AtomicWithRef: NodeIR = { nodeId: 'n', kind: 'atomic', capabilityId: 'c', capabilityVersion: '1.0.0', pipelineRef: { id: 'p', version: '1.0.0' }, inputs: [], outputs: [], activation: 'finite', sourceBinding: null, budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 }, retry: null, revision: 0 }
// @ts-expect-error pipeline nodes may not carry a capabilityId
export const t02PipelineWithCapability: NodeIR = { nodeId: 'n', kind: 'pipeline', capabilityId: 'c', pipelineRef: { id: 'p', version: '1.0.0' }, inputs: [], outputs: [], activation: 'finite', sourceBinding: null, budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 }, retry: null, revision: 0 }
// @ts-expect-error atomic nodes require a fixed capabilityVersion
export const t02AtomicWithoutVersion: NodeIR = { nodeId: 'n', kind: 'atomic', capabilityId: 'c', inputs: [], outputs: [], activation: 'finite', sourceBinding: null, budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 }, retry: null, revision: 0 }

/* G2-T03: category, input direction/purpose and mandatory budget fields. */
// @ts-expect-error input-channel components require a sourceId
export const t03InputWithoutSource: ComponentDecl = { ...processingComponentA, category: 'input-channel' }
// @ts-expect-error output-channel components require an audienceScope
export const t03OutputWithoutScope: ComponentDecl = { ...processingComponentA, category: 'output-channel' }
// @ts-expect-error input ports are direction 'in'
export const t03WrongDirection: InputPort = { name: 'p', eventType: 'e', schema: { type: 'string', maxLength: 4 }, maxPayloadBytes: 1, classification: 'c', direction: 'out', required: true, purpose: 'consume' }
// @ts-expect-error input ports require an explicit purpose
export const t03InputWithoutPurpose: InputPort = { name: 'p', eventType: 'e', schema: { type: 'string', maxLength: 4 }, maxPayloadBytes: 1, classification: 'c', direction: 'in', required: true }
// @ts-expect-error output ports do not declare a purpose
export const t03OutputWithPurpose: OutputPort = { name: 'p', eventType: 'e', schema: { type: 'string', maxLength: 4 }, maxPayloadBytes: 1, classification: 'c', direction: 'out', purpose: 'consume' }
// @ts-expect-error the run budget requires all three axes
export const t03ShortBudget: Budget = { maxSteps: 1, maxWallMs: 1 }
// @ts-expect-error the lineage budget requires maxExternalJobs
export const t03ShortLineage: LineageBudget = { maxSteps: 1, maxWallMs: 1, maxTokens: 1, maxDepth: 1, maxRuns: 1 }

/* G2-T04/CT08: workspace and session relations only accept the empty array in S1. */
export const t04EmptyRelations: PipelineIR = { ...basePipeline, workspaceRelations: [], sessionRelations: [] }
// @ts-expect-error workspace relations are not part of S1
export const t04WorkspaceRelation: PipelineIR = { ...basePipeline, workspaceRelations: [{}] }
// @ts-expect-error session relations are not part of S1
export const t04SessionRelation: NetworkIR = { ...fixtureNetwork, sessionRelations: [{}] }

/* G2-T05: SourceIngress is structurally distinct from Binding. */
export const t05Ingress: SourceIngress = sourceIngressA
// @ts-expect-error SourceIngress may not substitute for a Binding
export const t05IngressAsBinding: Binding = sourceIngressA
// @ts-expect-error a Binding may not substitute for a SourceIngress
export const t05BindingAsIngress: SourceIngress = bindingA

/* G2-T06/CT11: restricted Schema conflicts and open objects. */
export const t06StringConst: Schema = { type: 'string', maxLength: 8, const: 'a' }
// @ts-expect-error const and enum are mutually exclusive
export const t06ConstAndEnum: Schema = { type: 'string', maxLength: 8, const: 'a', enum: ['a'] }
// @ts-expect-error strings require an explicit maxLength
export const t06StringWithoutMaxLength: Schema = { type: 'string' }
// @ts-expect-error const must match the declared scalar type
export const t06WrongConstType: Schema = { type: 'number', const: 'a' }
// @ts-expect-error objects must be closed
export const t06OpenObject: Schema = { type: 'object', properties: {}, required: [], additionalProperties: true }
// @ts-expect-error arrays require an explicit maxItems
export const t06ArrayWithoutMaxItems: Schema = { type: 'array', items: { type: 'string', maxLength: 4 } }

/* G2-T07/CT01: every port declares its data classification. */
// @ts-expect-error ports require a classification
export const t07PortWithoutClassification: InputPort = { name: 'p', eventType: 'e', schema: { type: 'string', maxLength: 4 }, maxPayloadBytes: 1, direction: 'in', required: true, purpose: 'consume' }

/* G2-T08/CT09/CT13: component, source and context classification declarations are mandatory. */
// @ts-expect-error components require the classifications summary
export const t08ComponentWithoutClassifications: ComponentDecl = {
  componentId: 'fixture-no-classifications',
  version: '1.0.0',
  capabilityId: 'fixture.no.classifications',
  inputs: [],
  outputs: [],
  activations: ['finite'],
  control: { context: true, receipt: true, cancel: true, quiescent: true },
  budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 },
  expiresAt: 1,
  category: 'processing',
  execution: 'native',
}
// @ts-expect-error sources require a classification
export const t08SourceWithoutClassification: SourceDecl = { sourceId: 's', version: '1.0.0', eventType: 'e', schema: { type: 'string', maxLength: 4 }, maxPayloadBytes: 1, expiresAt: 1, delivery: { kind: 'event' } }
// @ts-expect-error the trusted context requires classificationIds
export const t08ContextWithoutClassifications: CompileContext = { nowMs: 1, expectedGrantRevision: 1, grants: baseContext.grants, baseline: baseContext.baseline, catalog: baseContext.catalog, limits: ORCHESTRATION_DEFAULT_LIMITS, budgetCaps: baseContext.budgetCaps }

/* G2-T09/CT12: Binding and SourceIngress both require dedupWindowMs. */
export const t09Binding: Binding = bindingA
export const t09Ingress: SourceIngress = sourceIngressA
// @ts-expect-error Binding requires dedupWindowMs
export const t09BindingWithoutWindow: Binding = { bindingId: 'b', relation: 'channel', purpose: 'dispatch', from: { instanceId: 'a', port: 'p' }, to: { instanceId: 'b', port: 'p' }, match: null, dedupKey: [], window: 1, expiresAt: 1, lineageBudget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1, maxDepth: 1, maxRuns: 1, maxExternalJobs: 1 } }
// @ts-expect-error SourceIngress requires dedupWindowMs
export const t09IngressWithoutWindow: SourceIngress = { ingressId: 'i', sourceId: 's', to: { instanceId: 'a', port: 'p' }, match: null, dedupKey: [], window: 1, expiresAt: 1, lineageBudget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1, maxDepth: 1, maxRuns: 1, maxExternalJobs: 1 } }

/* CT02/CT03: pipeline refs and source bindings are fixed-version and port-addressed. */
export const ct02PipelineRef: NodeIR = { nodeId: 'n', kind: 'pipeline', pipelineRef: { id: 'p', version: '1.0.0' }, inputs: [], outputs: [], activation: 'finite', sourceBinding: null, budget: { maxSteps: 1, maxWallMs: 1, maxTokens: 1 }, retry: null, revision: 0 }
export const ct03SourceBinding: SourceBinding = { sourceId: 's', port: 'p', keyFields: [['id']], ttlMs: 1, mode: 'resume' }
// @ts-expect-error source bindings must name the consumed port
export const ct03BindingWithoutPort: SourceBinding = { sourceId: 's', keyFields: [], ttlMs: 1, mode: 'resume' }

/* CT06: grants are revisioned snapshots and failures must list reasons. */
export const ct06Grants: GrantSnapshot = baseContext.grants
// @ts-expect-error grant snapshots are revisioned
export const ct06UnrevisionedGrants: GrantSnapshot = { principalId: 'p', expiresAt: 1, capabilityRefs: [], sourceIds: [], pipelineIds: [], networkIds: [], outputScopes: [] }
export const ct06Ok: CompileResult = { ok: true, input: basePipeline, grantRevision: 1, checksRun: CHECK_ORDER }
// @ts-expect-error failures must carry reasons
export const ct06FailureWithoutReasons: CompileResult = { ok: false, checksRun: CHECK_ORDER }

/* CT07: the context budget caps expose all three axes explicitly. */
export const ct07Caps: CompileContext['budgetCaps'] = baseContext.budgetCaps
// @ts-expect-error the network budget cap is mandatory
export const ct07MissingNetworkCap: CompileContext['budgetCaps'] = { run: baseContext.budgetCaps.run, lineage: baseContext.budgetCaps.lineage }
export const ct07Network: NetworkBudget = fixtureNetwork.budget

/* CT10: the eleven user-locked defaults keep their exact literals. */
const lockedAtomicNodes: 8 = ORCHESTRATION_DEFAULT_LIMITS.maxAtomicNodes
const lockedCompositeDepth: 2 = ORCHESTRATION_DEFAULT_LIMITS.maxCompositeDepth
const lockedFanOut: 8 = ORCHESTRATION_DEFAULT_LIMITS.maxFanOut
const lockedInputQueue: 32 = ORCHESTRATION_DEFAULT_LIMITS.maxInputQueue
const lockedForegroundPending: 8 = ORCHESTRATION_DEFAULT_LIMITS.maxForegroundPending
const lockedConcurrent: 4 = ORCHESTRATION_DEFAULT_LIMITS.maxConcurrent
const lockedCandidates: 64 = ORCHESTRATION_DEFAULT_LIMITS.maxCandidates
const lockedFocusItems: 4 = ORCHESTRATION_DEFAULT_LIMITS.maxFocusItems
const lockedFocusBytes: 4096 = ORCHESTRATION_DEFAULT_LIMITS.maxFocusBytes
const lockedFrameBytes: 16384 = ORCHESTRATION_DEFAULT_LIMITS.maxFrameBytes
const lockedPeripheralItems: 8 = ORCHESTRATION_DEFAULT_LIMITS.maxPeripheralItems
export const ct10Locked = [lockedAtomicNodes, lockedCompositeDepth, lockedFanOut, lockedInputQueue, lockedForegroundPending, lockedConcurrent, lockedCandidates, lockedFocusItems, lockedFocusBytes, lockedFrameBytes, lockedPeripheralItems]
export const ct10Defaults: OrchestrationLimits = ORCHESTRATION_DEFAULT_LIMITS
export const ct10Guard: { readonly maxDepth: 16; readonly maxNodes: 4096; readonly maxEnumValues: 64; readonly maxMatchTerms: 64; readonly maxPathSegments: 16 } = ORCHESTRATION_GUARD_LIMITS

/* CT04: the network is an independent input whose baseline is revisioned separately. */
export const ct04Network: NetworkIR = fixtureNetwork
export const ct04Baseline: RevisionBaseline = { kind: 'network', id: 'n', version: null, revision: 0 }
// @ts-expect-error baselines are either pipeline or network
export const ct04BadBaseline: RevisionBaseline = { kind: 'run', id: 'n', version: null, revision: 0 }

/* CT05: composite nodes are expressible in S1 even though compile rejects them later. */
export const ct05CompositeExpressible = { ...basePipeline, id: 'fixture-composite-expressible', nodes: [t02PipelineNode] }
