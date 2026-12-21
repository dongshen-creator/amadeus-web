/* Group 2 pure-data fixtures. No host, model, external effect or default-value claim. */
import type {
  Binding,
  Budget,
  CompileCatalog,
  CompileContext,
  ComponentControl,
  ComponentDecl,
  GrantSnapshot,
  InputComponentDecl,
  InputPort,
  LineageBudget,
  NetworkBudget,
  NetworkIR,
  NodeIR,
  OrchestrationIR,
  OutputComponentDecl,
  OutputPort,
  PipelineIR,
  ProcessingComponentDecl,
  Schema,
  SourceDecl,
  SourceIngress,
} from '../../src/orchestration/index.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from '../../src/orchestration/index.ts'

export const fixtureTextSchema: Schema = { type: 'string', maxLength: 64 }
export const fixtureBooleanSchema: Schema = { type: 'boolean' }

export const fixtureBudget: Budget = { maxSteps: 8, maxWallMs: 1000, maxTokens: 1024 }
export const fixtureLineageBudget: LineageBudget = {
  ...fixtureBudget,
  maxDepth: 8,
  maxRuns: 32,
  maxExternalJobs: 4,
}
export const fixtureNetworkBudget: NetworkBudget = {
  ...fixtureBudget,
  maxActiveRuns: 32,
  maxActiveLineages: 32,
  maxExternalJobs: 4,
}

export const fixtureControl: ComponentControl = {
  context: true,
  receipt: true,
  cancel: true,
  quiescent: true,
}

const inputPort = (
  name: string,
  classification: string,
  eventType: string,
  purpose: InputPort['purpose'],
  required: boolean,
): InputPort => ({
  name,
  eventType,
  schema: fixtureTextSchema,
  maxPayloadBytes: 1024,
  classification,
  direction: 'in',
  required,
  purpose,
})

const outputPort = (name: string, classification: string, eventType: string): OutputPort => ({
  name,
  eventType,
  schema: fixtureTextSchema,
  maxPayloadBytes: 1024,
  classification,
  direction: 'out',
})

/* Base no-port native processing component and its single-atomic pipeline. */
export const baseProcessingComponent: ProcessingComponentDecl = {
  componentId: 'fixture-base-processing',
  version: '1.0.0',
  capabilityId: 'fixture.base.native',
  classifications: [],
  inputs: [],
  outputs: [],
  activations: ['finite'],
  control: fixtureControl,
  budget: fixtureBudget,
  expiresAt: 1000,
  category: 'processing',
  execution: 'native',
}

export const baseAtomicNode: NodeIR = {
  nodeId: 'fixture-node',
  kind: 'atomic',
  capabilityId: 'fixture.base.native',
  capabilityVersion: '1.0.0',
  inputs: [],
  outputs: [],
  activation: 'finite',
  sourceBinding: null,
  budget: fixtureBudget,
  retry: null,
  revision: 0,
}

export const basePipeline: PipelineIR = {
  kind: 'pipeline',
  id: 'fixture-pipeline',
  version: '1.0.0',
  revision: 1,
  createdBy: 'config',
  expiresAt: 1000,
  nodes: [baseAtomicNode],
  edges: [],
  portsIn: [],
  portsOut: [],
  exports: [],
  workspaceRelations: [],
  sessionRelations: [],
  budget: fixtureBudget,
}

export const baseCatalog: CompileCatalog = {
  components: [baseProcessingComponent],
  pipelines: [basePipeline],
  sources: [],
}

export const baseGrants: GrantSnapshot = {
  principalId: 'fixture-principal',
  revision: 1,
  expiresAt: 1000,
  capabilityRefs: [{ id: 'fixture.base.native', version: '1.0.0' }],
  sourceIds: [],
  pipelineIds: ['fixture-pipeline'],
  networkIds: [],
  outputScopes: [],
}

export const baseContext: CompileContext = {
  nowMs: 100,
  expectedGrantRevision: 1,
  grants: baseGrants,
  baseline: { kind: 'pipeline', id: 'fixture-pipeline', version: null, revision: 0 },
  catalog: baseCatalog,
  classificationIds: [],
  limits: ORCHESTRATION_DEFAULT_LIMITS,
  budgetCaps: {
    run: fixtureBudget,
    lineage: fixtureLineageBudget,
    network: fixtureNetworkBudget,
  },
}

/* Ported fixture-a / fixture-b data used by the three legal component categories. */
export const sourceEventA = outputPort('source-event-a', 'fixture-a', 'fixture.event.a')
export const inA1 = inputPort('in-a1', 'fixture-a', 'fixture.event.a', 'consume', true)
export const outA1 = outputPort('out-a1', 'fixture-a', 'fixture.event.a')
export const inB1 = inputPort('in-b1', 'fixture-b', 'fixture.event.b', 'consume', true)
export const outB1 = outputPort('out-b1', 'fixture-b', 'fixture.event.b')
export const publicInA = inputPort('public-in-a', 'fixture-a', 'fixture.event.a', 'consume', true)
export const publicOutA = outputPort('public-out-a', 'fixture-a', 'fixture.event.a')
export const publicInB = inputPort('public-in-b', 'fixture-b', 'fixture.event.b', 'consume', true)
export const publicOutB = outputPort('public-out-b', 'fixture-b', 'fixture.event.b')

export const inputComponentA: InputComponentDecl = {
  componentId: 'fixture-input-a',
  version: '1.0.0',
  capabilityId: 'fixture.input.a',
  classifications: ['fixture-a'],
  inputs: [],
  outputs: [sourceEventA],
  activations: ['event-driven'],
  control: fixtureControl,
  budget: fixtureBudget,
  expiresAt: 1000,
  category: 'input-channel',
  sourceId: 'fixture-source-a',
}

export const processingComponentA: ProcessingComponentDecl = {
  componentId: 'fixture-processing-a',
  version: '1.0.0',
  capabilityId: 'fixture.processing.a',
  classifications: ['fixture-a'],
  inputs: [inA1],
  outputs: [outA1],
  activations: ['finite', 'event-driven'],
  control: fixtureControl,
  budget: fixtureBudget,
  expiresAt: 1000,
  category: 'processing',
  execution: 'native',
}

export const processingComponentB: ProcessingComponentDecl = {
  componentId: 'fixture-processing-b',
  version: '1.0.0',
  capabilityId: 'fixture.processing.b',
  classifications: ['fixture-b'],
  inputs: [inB1],
  outputs: [outB1],
  activations: ['finite'],
  control: fixtureControl,
  budget: fixtureBudget,
  expiresAt: 1000,
  category: 'processing',
  execution: 'llm',
}

export const outputComponentB: OutputComponentDecl = {
  componentId: 'fixture-output-b',
  version: '1.0.0',
  capabilityId: 'fixture.output.b',
  classifications: ['fixture-b'],
  inputs: [inB1],
  outputs: [],
  activations: ['event-driven'],
  control: fixtureControl,
  budget: fixtureBudget,
  expiresAt: 1000,
  category: 'output-channel',
  audienceScope: 'fixture-audience',
}

export const fixtureComponents: readonly ComponentDecl[] = [
  inputComponentA,
  processingComponentA,
  processingComponentB,
  outputComponentB,
]

export const sourceA: SourceDecl = {
  sourceId: 'fixture-source-a',
  version: '1.0.0',
  eventType: 'fixture.event.a',
  schema: fixtureTextSchema,
  classification: 'fixture-a',
  maxPayloadBytes: 1024,
  expiresAt: 1000,
  delivery: { kind: 'event' },
}

export const sourceB: SourceDecl = {
  sourceId: 'fixture-source-b',
  version: '1.0.0',
  eventType: 'fixture.event.b',
  schema: fixtureTextSchema,
  classification: 'fixture-b',
  maxPayloadBytes: 1024,
  expiresAt: 1000,
  delivery: { kind: 'polling', intervalMs: 25, durationMs: 1000 },
}

export const nodeA1: NodeIR = {
  nodeId: 'node-a1',
  kind: 'atomic',
  capabilityId: 'fixture.processing.a',
  capabilityVersion: '1.0.0',
  inputs: [inA1],
  outputs: [outA1],
  activation: 'event-driven',
  sourceBinding: {
    sourceId: 'fixture-source-a',
    port: 'source-event-a',
    keyFields: [['id']],
    ttlMs: 1000,
    mode: 'resume',
  },
  budget: fixtureBudget,
  retry: null,
  revision: 0,
}

export const nodeA2: NodeIR = {
  nodeId: 'node-a2',
  kind: 'atomic',
  capabilityId: 'fixture.processing.a',
  capabilityVersion: '1.0.0',
  inputs: [{ ...inA1 }],
  outputs: [{ ...outA1 }],
  activation: 'finite',
  sourceBinding: null,
  budget: fixtureBudget,
  retry: { maxAttempts: 2, backoffMs: 25 },
  revision: 0,
}

export const nodeB1: NodeIR = {
  nodeId: 'node-b1',
  kind: 'atomic',
  capabilityId: 'fixture.processing.b',
  capabilityVersion: '1.0.0',
  inputs: [{ ...inB1 }],
  outputs: [{ ...outB1 }],
  activation: 'finite',
  sourceBinding: null,
  budget: fixtureBudget,
  retry: null,
  revision: 0,
}

export const portPipeline: PipelineIR = {
  kind: 'pipeline',
  id: 'fixture-pipeline-ports',
  version: '1.0.0',
  revision: 1,
  createdBy: 'config',
  expiresAt: 1000,
  nodes: [nodeA1, nodeA2, nodeB1],
  edges: [
    {
      relation: 'data',
      from: { nodeId: 'node-a1', port: 'out-a1' },
      to: { nodeId: 'node-a2', port: 'in-a1' },
      window: 1,
    },
  ],
  portsIn: [publicInA, publicInB],
  portsOut: [publicOutA, publicOutB],
  exports: [
    { direction: 'in', port: 'public-in-a', nodeId: 'node-a1', nodePort: 'in-a1' },
    { direction: 'in', port: 'public-in-b', nodeId: 'node-b1', nodePort: 'in-b1' },
    { direction: 'out', port: 'public-out-a', nodeId: 'node-a2', nodePort: 'out-a1' },
    { direction: 'out', port: 'public-out-b', nodeId: 'node-b1', nodePort: 'out-b1' },
  ],
  workspaceRelations: [],
  sessionRelations: [],
  budget: fixtureBudget,
}

export const bindingA: Binding = {
  bindingId: 'binding-a',
  relation: 'channel',
  purpose: 'dispatch',
  from: { instanceId: 'instance-a', port: 'public-out-a' },
  to: { instanceId: 'instance-b', port: 'public-in-a' },
  match: null,
  dedupKey: [['id']],
  window: 1,
  dedupWindowMs: 1,
  expiresAt: 1000,
  lineageBudget: fixtureLineageBudget,
}

export const bindingB: Binding = {
  bindingId: 'binding-b',
  relation: 'channel',
  purpose: 'observe',
  from: { instanceId: 'instance-a', port: 'public-out-b' },
  to: { instanceId: 'instance-b', port: 'public-in-b' },
  match: { op: 'eq', path: ['kind'], value: 'b' },
  dedupKey: [['id']],
  window: 1,
  dedupWindowMs: 1,
  expiresAt: 1000,
  lineageBudget: fixtureLineageBudget,
}

export const sourceIngressA: SourceIngress = {
  ingressId: 'ingress-a',
  sourceId: 'fixture-source-a',
  to: { instanceId: 'instance-a', port: 'public-in-a' },
  match: { op: 'in', path: ['kind'], values: ['a', 'b'] },
  dedupKey: [['id']],
  window: 1,
  dedupWindowMs: 1,
  expiresAt: 1000,
  lineageBudget: fixtureLineageBudget,
}

export const sourceIngressB: SourceIngress = {
  ingressId: 'ingress-b',
  sourceId: 'fixture-source-b',
  to: { instanceId: 'instance-a', port: 'public-in-b' },
  match: { op: 'range', path: ['n'], minimum: 0, maximum: 10 },
  dedupKey: [['id']],
  window: 1,
  dedupWindowMs: 1,
  expiresAt: 1000,
  lineageBudget: fixtureLineageBudget,
}

export const fixtureNetwork: NetworkIR = {
  kind: 'network',
  id: 'fixture-network',
  version: '1.0.0',
  revision: 1,
  createdBy: 'config',
  expiresAt: 1000,
  instances: [
    {
      instanceId: 'instance-a',
      pipelineRef: { id: 'fixture-pipeline-ports', version: '1.0.0' },
      enabled: true,
      entryPolicy: { maxPendingRuns: 8, maxConcurrentRuns: 4 },
    },
    {
      instanceId: 'instance-b',
      pipelineRef: { id: 'fixture-pipeline-ports', version: '1.0.0' },
      enabled: true,
      entryPolicy: { maxPendingRuns: 8, maxConcurrentRuns: 4 },
    },
  ],
  bindings: [bindingA, bindingB],
  sourceIngresses: [sourceIngressA, sourceIngressB],
  workspaceRelations: [],
  sessionRelations: [],
  budget: fixtureNetworkBudget,
}

export const portCatalog: CompileCatalog = {
  components: fixtureComponents,
  pipelines: [portPipeline],
  sources: [sourceA, sourceB],
}

export const portGrants: GrantSnapshot = {
  principalId: 'fixture-principal',
  revision: 1,
  expiresAt: 1000,
  capabilityRefs: [
    { id: 'fixture.input.a', version: '1.0.0' },
    { id: 'fixture.processing.a', version: '1.0.0' },
    { id: 'fixture.processing.b', version: '1.0.0' },
    { id: 'fixture.output.b', version: '1.0.0' },
  ],
  sourceIds: ['fixture-source-a', 'fixture-source-b'],
  pipelineIds: ['fixture-pipeline-ports'],
  networkIds: ['fixture-network'],
  outputScopes: ['fixture-audience'],
}

export const portContext: CompileContext = {
  nowMs: 100,
  expectedGrantRevision: 1,
  grants: portGrants,
  baseline: { kind: 'network', id: 'fixture-network', version: null, revision: 0 },
  catalog: portCatalog,
  classificationIds: ['fixture-a', 'fixture-b'],
  limits: ORCHESTRATION_DEFAULT_LIMITS,
  budgetCaps: {
    run: fixtureBudget,
    lineage: fixtureLineageBudget,
    network: fixtureNetworkBudget,
  },
}

export const baseOrchestrationIR: OrchestrationIR = basePipeline
export const portOrchestrationIR: OrchestrationIR = fixtureNetwork

/* ---------------------------------------------------------------------------
   Group 4 compile fixtures. Each factory returns a fresh, independently owned
   input/context pair; a caller may mutate its own copy and never a shared one.
   These fixtures only describe static data; no host, runtime ownership or
   default-value claim is expressed here.
   --------------------------------------------------------------------------- */
import type {
  ActivationKind,
  AtomicNodeIR,
  SourceBinding,
} from '../../src/orchestration/index.ts'

export type DeepMutable<T> = T extends readonly (infer U)[]
  ? DeepMutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
    : T

export interface G4PipelineFixture {
  readonly input: DeepMutable<PipelineIR>
  readonly context: DeepMutable<CompileContext>
}

export interface G4NetworkFixture {
  readonly input: DeepMutable<NetworkIR>
  readonly context: DeepMutable<CompileContext>
}

export const G4_NOW_MS = 100

export const g4Budget = (maxSteps: number, maxWallMs: number, maxTokens: number): DeepMutable<Budget> => ({
  maxSteps,
  maxWallMs,
  maxTokens,
})

export const g4LineageBudget = (
  maxSteps: number,
  maxWallMs: number,
  maxTokens: number,
  maxDepth: number,
  maxRuns: number,
  maxExternalJobs: number,
): DeepMutable<LineageBudget> => ({
  ...g4Budget(maxSteps, maxWallMs, maxTokens),
  maxDepth,
  maxRuns,
  maxExternalJobs,
})

export const g4NetworkBudget = (
  maxSteps: number,
  maxWallMs: number,
  maxTokens: number,
  maxActiveRuns: number,
  maxActiveLineages: number,
  maxExternalJobs: number,
): DeepMutable<NetworkBudget> => ({
  ...g4Budget(maxSteps, maxWallMs, maxTokens),
  maxActiveRuns,
  maxActiveLineages,
  maxExternalJobs,
})

export const g4Control = (): DeepMutable<ComponentControl> => ({
  context: true,
  receipt: true,
  cancel: false,
  quiescent: false,
})

export const g4SchemaO = (): DeepMutable<Schema> => ({
  type: 'object',
  properties: {
    eventId: { type: 'string', maxLength: 16 },
    status: { type: 'string', maxLength: 16, enum: ['ready', 'done'] },
  },
  required: ['eventId', 'status'],
  additionalProperties: false,
})

export const g4InputPort = (required = true): DeepMutable<InputPort> => ({
  name: 'in',
  eventType: 'evt',
  schema: g4SchemaO(),
  maxPayloadBytes: 128,
  classification: 'fixture-a',
  direction: 'in',
  required,
  purpose: 'consume',
})

export const g4OutputPort = (): DeepMutable<OutputPort> => ({
  name: 'out',
  eventType: 'evt',
  schema: g4SchemaO(),
  maxPayloadBytes: 128,
  classification: 'fixture-a',
  direction: 'out',
})

const g4ClassificationSet = (ports: readonly (InputPort | OutputPort)[]): string[] => [
  ...new Set(ports.map((port) => port.classification)),
]

export const g4Processing = (
  componentId: string,
  capabilityId: string,
  inputs: DeepMutable<InputPort>[],
  outputs: DeepMutable<OutputPort>[],
  budget: DeepMutable<Budget>,
  activations: ActivationKind[],
  execution: 'native' | 'llm' = 'native',
): DeepMutable<ProcessingComponentDecl> => ({
  componentId,
  version: 'v1',
  capabilityId,
  classifications: g4ClassificationSet([...inputs, ...outputs]),
  inputs,
  outputs,
  activations,
  control: g4Control(),
  budget,
  expiresAt: 1000,
  category: 'processing',
  execution,
})

export const g4SourceA = (): DeepMutable<SourceDecl> => ({
  sourceId: 'source-a',
  version: 'v1',
  eventType: 'evt',
  schema: g4SchemaO(),
  classification: 'fixture-a',
  maxPayloadBytes: 128,
  expiresAt: 1000,
  delivery: { kind: 'event' },
})

export const g4AtomicNode = (
  nodeId: string,
  capabilityId: string,
  inputs: DeepMutable<InputPort>[],
  outputs: DeepMutable<OutputPort>[],
  budget: DeepMutable<Budget>,
  activation: ActivationKind = 'finite',
  sourceBinding: DeepMutable<SourceBinding> | null = null,
): DeepMutable<AtomicNodeIR> => ({
  nodeId,
  kind: 'atomic',
  capabilityId,
  capabilityVersion: 'v1',
  inputs,
  outputs,
  activation,
  sourceBinding,
  budget,
  retry: null,
  revision: 1,
})

export const g4Grant = (): DeepMutable<GrantSnapshot> => ({
  principalId: 'user-a',
  revision: 1,
  expiresAt: 1000,
  capabilityRefs: [],
  sourceIds: [],
  pipelineIds: [],
  networkIds: [],
  outputScopes: [],
})

interface G4ContextSpec {
  readonly kind: 'pipeline' | 'network'
  readonly id: string
  readonly catalog: DeepMutable<CompileCatalog>
  readonly classificationIds: string[]
  readonly grants: DeepMutable<GrantSnapshot>
  readonly run: DeepMutable<Budget>
  readonly lineage: DeepMutable<LineageBudget>
  readonly network: DeepMutable<NetworkBudget>
}

export const g4Context = (spec: G4ContextSpec): DeepMutable<CompileContext> => ({
  nowMs: G4_NOW_MS,
  expectedGrantRevision: 1,
  grants: spec.grants,
  baseline: { kind: spec.kind, id: spec.id, version: null, revision: 0 },
  catalog: spec.catalog,
  classificationIds: spec.classificationIds,
  limits: { ...ORCHESTRATION_DEFAULT_LIMITS },
  budgetCaps: {
    run: spec.run,
    lineage: spec.lineage,
    network: spec.network,
  },
})

export const g4DefaultLineageCap = (): DeepMutable<LineageBudget> =>
  g4LineageBudget(4096, 604800000, 1048576, 8, 32, 4)

export const g4DefaultNetworkCap = (): DeepMutable<NetworkBudget> =>
  g4NetworkBudget(4096, 604800000, 1048576, 32, 32, 4)

/* F0: no-port legal pipeline with one finite atomic node. */
export const g4F0 = (): G4PipelineFixture => {
  const input: DeepMutable<PipelineIR> = {
    kind: 'pipeline',
    id: 'pipe-a',
    version: 'v1',
    revision: 1,
    createdBy: 'user',
    expiresAt: 1000,
    nodes: [g4AtomicNode('n1', 'native-a', [], [], g4Budget(1, 1, 0))],
    edges: [],
    portsIn: [],
    portsOut: [],
    exports: [],
    workspaceRelations: [],
    sessionRelations: [],
    budget: g4Budget(1, 1, 0),
  }
  const component = g4Processing('component-a', 'native-a', [], [], g4Budget(128, 60000, 65536), ['finite'])
  const grants = g4Grant()
  grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  grants.pipelineIds = ['pipe-a']
  grants.networkIds = ['net-a']
  const context = g4Context({
    kind: 'pipeline',
    id: 'pipe-a',
    catalog: { components: [component], pipelines: [], sources: [] },
    classificationIds: [],
    grants,
    run: g4Budget(128, 60000, 65536),
    lineage: g4DefaultLineageCap(),
    network: g4DefaultNetworkCap(),
  })
  return { input, context }
}

/* FL: legal two-node data connection. */
export const g4FL = (): G4PipelineFixture => {
  const n1 = g4AtomicNode('n1', 'native-a', [g4InputPort(false)], [g4OutputPort()], g4Budget(1, 10, 1))
  const n2 = g4AtomicNode('n2', 'native-b', [g4InputPort(true)], [g4OutputPort()], g4Budget(1, 10, 1))
  const input: DeepMutable<PipelineIR> = {
    kind: 'pipeline',
    id: 'pipe-a',
    version: 'v1',
    revision: 1,
    createdBy: 'user',
    expiresAt: 1000,
    nodes: [n1, n2],
    edges: [
      {
        relation: 'data',
        from: { nodeId: 'n1', port: 'out' },
        to: { nodeId: 'n2', port: 'in' },
        window: 1,
      },
    ],
    portsIn: [],
    portsOut: [],
    exports: [],
    workspaceRelations: [],
    sessionRelations: [],
    budget: g4Budget(2, 20, 2),
  }
  const componentA = g4Processing(
    'component-a',
    'native-a',
    [g4InputPort(false)],
    [g4OutputPort()],
    g4Budget(128, 60000, 65536),
    ['finite'],
  )
  const componentB = g4Processing(
    'component-b',
    'native-b',
    [g4InputPort(true)],
    [g4OutputPort()],
    g4Budget(128, 60000, 65536),
    ['finite'],
  )
  const grants = g4Grant()
  grants.capabilityRefs = [
    { id: 'native-a', version: 'v1' },
    { id: 'native-b', version: 'v1' },
  ]
  grants.pipelineIds = ['pipe-a']
  const context = g4Context({
    kind: 'pipeline',
    id: 'pipe-a',
    catalog: { components: [componentA, componentB], pipelines: [], sources: [] },
    classificationIds: ['fixture-a', 'fixture-b'],
    grants,
    run: g4Budget(128, 60000, 65536),
    lineage: g4DefaultLineageCap(),
    network: g4DefaultNetworkCap(),
  })
  return { input, context }
}

/* FE: FL plus one public output export. */
export const g4FE = (): G4PipelineFixture => {
  const fixture = g4FL()
  fixture.input.portsOut = [g4OutputPort()]
  fixture.input.exports = [{ direction: 'out', port: 'out', nodeId: 'n2', nodePort: 'out' }]
  return fixture
}

/* FS: event-driven node whose input is fed by one source binding. */
export const g4FS = (): G4PipelineFixture => {
  const node = g4AtomicNode(
    'n1',
    'native-a',
    [g4InputPort(true)],
    [],
    g4Budget(1, 10, 1),
    'event-driven',
    { sourceId: 'source-a', port: 'in', keyFields: [['eventId']], ttlMs: 100, mode: 'resume' },
  )
  const input: DeepMutable<PipelineIR> = {
    kind: 'pipeline',
    id: 'pipe-a',
    version: 'v1',
    revision: 1,
    createdBy: 'user',
    expiresAt: 1000,
    nodes: [node],
    edges: [],
    portsIn: [],
    portsOut: [],
    exports: [],
    workspaceRelations: [],
    sessionRelations: [],
    budget: g4Budget(2, 20, 2),
  }
  const component = g4Processing(
    'component-a',
    'native-a',
    [g4InputPort(true)],
    [],
    g4Budget(128, 60000, 65536),
    ['event-driven', 'finite'],
  )
  const grants = g4Grant()
  grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  grants.sourceIds = ['source-a']
  grants.pipelineIds = ['pipe-a']
  const context = g4Context({
    kind: 'pipeline',
    id: 'pipe-a',
    catalog: { components: [component], pipelines: [], sources: [g4SourceA()] },
    classificationIds: ['fixture-a', 'fixture-b'],
    grants,
    run: g4Budget(128, 60000, 65536),
    lineage: g4DefaultLineageCap(),
    network: g4DefaultNetworkCap(),
  })
  return { input, context }
}

export const g4NetworkPipeline = (id: string, capabilityId: string): DeepMutable<PipelineIR> => ({
  kind: 'pipeline',
  id,
  version: 'v1',
  revision: 1,
  createdBy: 'user',
  expiresAt: 1000,
  nodes: [g4AtomicNode('n1', capabilityId, [g4InputPort(true)], [g4OutputPort()], g4Budget(1, 10, 1))],
  edges: [],
  portsIn: [g4InputPort(true)],
  portsOut: [g4OutputPort()],
  exports: [
    { direction: 'in', port: 'in', nodeId: 'n1', nodePort: 'in' },
    { direction: 'out', port: 'out', nodeId: 'n1', nodePort: 'out' },
  ],
  workspaceRelations: [],
  sessionRelations: [],
  budget: g4Budget(2, 20, 2),
})

export const g4LineageTargetBudget = (): DeepMutable<LineageBudget> =>
  g4LineageBudget(4, 40, 4, 8, 32, 0)

/* FN: legal network with two instances, one binding and one source ingress. */
export const g4FN = (): G4NetworkFixture => {
  const pipeA = g4NetworkPipeline('pipe-a', 'native-a')
  const pipeB = g4NetworkPipeline('pipe-b', 'native-b')
  /* pipe-b is deliberately distinguishable from pipe-a on all three axes so that
     target resolution (to.instanceId -> fixed pipelineRef -> unique catalog
     Pipeline) can be told apart from "use catalog.pipelines[0]" or from using a
     node budget. Both stay inside every declared cap/limit of this fixture. */
  pipeB.budget = g4Budget(3, 24, 3)
  const componentA = g4Processing(
    'component-a',
    'native-a',
    [g4InputPort(true)],
    [g4OutputPort()],
    g4Budget(20, 200, 20),
    ['finite'],
  )
  const componentB = g4Processing(
    'component-b',
    'native-b',
    [g4InputPort(true)],
    [g4OutputPort()],
    g4Budget(20, 200, 20),
    ['finite'],
  )
  const input: DeepMutable<NetworkIR> = {
    kind: 'network',
    id: 'net-a',
    version: 'v1',
    revision: 1,
    createdBy: 'user',
    expiresAt: 1000,
    instances: [
      {
        instanceId: 'A',
        pipelineRef: { id: 'pipe-a', version: 'v1' },
        enabled: true,
        entryPolicy: { maxPendingRuns: 2, maxConcurrentRuns: 1 },
      },
      {
        instanceId: 'B',
        pipelineRef: { id: 'pipe-b', version: 'v1' },
        enabled: true,
        entryPolicy: { maxPendingRuns: 2, maxConcurrentRuns: 1 },
      },
    ],
    bindings: [
      {
        bindingId: 'b0',
        relation: 'channel',
        purpose: 'consume',
        from: { instanceId: 'A', port: 'out' },
        to: { instanceId: 'B', port: 'in' },
        match: null,
        dedupKey: [['eventId']],
        window: 1,
        dedupWindowMs: 1,
        expiresAt: 1000,
        lineageBudget: g4LineageTargetBudget(),
      },
    ],
    sourceIngresses: [
      {
        ingressId: 'g0',
        sourceId: 'source-a',
        to: { instanceId: 'A', port: 'in' },
        match: null,
        dedupKey: [['eventId']],
        window: 1,
        dedupWindowMs: 1,
        expiresAt: 1000,
        lineageBudget: g4LineageTargetBudget(),
      },
    ],
    workspaceRelations: [],
    sessionRelations: [],
    budget: g4NetworkBudget(6, 60, 6, 2, 1, 0),
  }
  const grants = g4Grant()
  grants.capabilityRefs = [
    { id: 'native-a', version: 'v1' },
    { id: 'native-b', version: 'v1' },
  ]
  grants.sourceIds = ['source-a']
  grants.pipelineIds = ['pipe-a', 'pipe-b']
  grants.networkIds = ['net-a']
  const context = g4Context({
    kind: 'network',
    id: 'net-a',
    catalog: { components: [componentA, componentB], pipelines: [pipeA, pipeB], sources: [g4SourceA()] },
    classificationIds: ['fixture-a', 'fixture-b'],
    grants,
    run: g4Budget(20, 200, 20),
    lineage: g4LineageBudget(100, 1000, 100, 8, 32, 4),
    network: g4NetworkBudget(100, 1000, 100, 32, 32, 4),
  })
  return { input, context }
}

/* FI: input-channel component whose output mirrors the only pipeline node port. */
export const g4FI = (): G4PipelineFixture => {
  const input: DeepMutable<PipelineIR> = {
    kind: 'pipeline',
    id: 'pipe-a',
    version: 'v1',
    revision: 1,
    createdBy: 'user',
    expiresAt: 1000,
    nodes: [g4AtomicNode('n1', 'input-a', [], [g4OutputPort()], g4Budget(1, 10, 1))],
    edges: [],
    portsIn: [],
    portsOut: [],
    exports: [],
    workspaceRelations: [],
    sessionRelations: [],
    budget: g4Budget(2, 20, 2),
  }
  const component: DeepMutable<InputComponentDecl> = {
    componentId: 'component-input',
    version: 'v1',
    capabilityId: 'input-a',
    classifications: ['fixture-a'],
    inputs: [],
    outputs: [g4OutputPort()],
    activations: ['finite'],
    control: g4Control(),
    budget: g4Budget(20, 200, 20),
    expiresAt: 1000,
    category: 'input-channel',
    sourceId: 'source-a',
  }
  const grants = g4Grant()
  grants.capabilityRefs = [{ id: 'input-a', version: 'v1' }]
  grants.sourceIds = ['source-a']
  grants.pipelineIds = ['pipe-a']
  const context = g4Context({
    kind: 'pipeline',
    id: 'pipe-a',
    catalog: { components: [component], pipelines: [], sources: [g4SourceA()] },
    classificationIds: ['fixture-a', 'fixture-b'],
    grants,
    run: g4Budget(128, 60000, 65536),
    lineage: g4DefaultLineageCap(),
    network: g4DefaultNetworkCap(),
  })
  return { input, context }
}
