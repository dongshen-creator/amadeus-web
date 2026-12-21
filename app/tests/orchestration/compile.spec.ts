/* Group 4 RED: the eight pure compile checks, their fixed reject IDs and the
   static success contract. Every rejection asserts the exact check/code/path.
   Positive fixtures stay legal so a rejection cannot hide behind a sibling error.
   Each factory call builds fresh data; no shared fixture is mutated. */
import { expect, it } from 'vitest'
import type {
  AtomicNodeIR,
  Binding,
  CompileContext,
  CompileResult,
  ComponentDecl,
  InputComponentDecl,
  InputPort,
  NetworkIR,
  NodeIR,
  OutputComponentDecl,
  OutputPort,
  PipelineIR,
  ProcessingComponentDecl,
  RejectReason,
  SourceDecl,
  SourceIngress,
} from '../../src/orchestration/index.ts'
import { CHECK_ORDER, compile } from '../../src/orchestration/index.ts'
import {
  g4AtomicNode,
  g4Budget,
  g4Context,
  g4Control,
  g4DefaultLineageCap,
  g4DefaultNetworkCap,
  g4F0,
  g4FE,
  g4FI,
  g4FL,
  g4FN,
  g4FS,
  g4Grant,
  g4InputPort,
  g4LineageBudget,
  g4LineageTargetBudget,
  g4NetworkBudget,
  g4NetworkPipeline,
  g4OutputPort,
  g4Processing,
  g4SchemaO,
  g4SourceA,
  type DeepMutable,
  type G4NetworkFixture,
  type G4PipelineFixture,
} from './fixtures.ts'

interface Fixture {
  readonly input: unknown
  readonly context: CompileContext
}

const setField = (target: unknown, key: string, value: unknown): void => {
  Reflect.set(target as object, key, value)
}

const deleteField = (target: unknown, key: string): void => {
  Reflect.deleteProperty(target as object, key)
}

const fieldOf = (target: unknown, key: string): unknown => Reflect.get(target as object, key)

const reasonsOf = (result: CompileResult): readonly RejectReason[] => (result.ok ? [] : result.reasons)

const expectEightChecks = (result: CompileResult): void => {
  expect([...result.checksRun]).toEqual([...CHECK_ORDER])
}

const findReason = (
  result: CompileResult,
  check: string,
  code: string,
  path: string,
): RejectReason | undefined =>
  reasonsOf(result).find((reason) => reason.check === check && reason.code === code && reason.path === path)

const reasonsAt = (result: CompileResult, check: string, path: string): readonly RejectReason[] =>
  reasonsOf(result).filter((reason) => reason.check === check && reason.path === path)

const expectReason = (fixture: Fixture, check: string, code: string, path: string): CompileResult => {
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(result.ok).toBe(false)
  expect(findReason(result, check, code, path), check + '/' + code + ' @ ' + path + ' in ' + JSON.stringify(reasonsOf(result))).toBeDefined()
  return result
}

const expectOk = (fixture: Fixture): CompileResult => {
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(result.ok).toBe(true)
  return result
}

const nodeAt = (fixture: G4PipelineFixture, index: number): DeepMutable<AtomicNodeIR> =>
  fixture.input.nodes[index] as DeepMutable<AtomicNodeIR>

const componentAt = (fixture: Fixture, index: number): DeepMutable<ComponentDecl> =>
  [...fixture.context.catalog.components][index] as DeepMutable<ComponentDecl>

const bindingAt = (fixture: G4NetworkFixture, index: number): DeepMutable<Binding> =>
  fixture.input.bindings[index] as DeepMutable<Binding>

const ingressAt = (fixture: G4NetworkFixture, index: number): DeepMutable<SourceIngress> =>
  fixture.input.sourceIngresses[index] as DeepMutable<SourceIngress>

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

const allFrozen = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return true
  if (!Object.isFrozen(value)) return false
  return Object.values(value as Record<string, unknown>).every(allFrozen)
}

/* E: existence. */
it('G4-E01 rejects an unresolved node capabilityId at existence/missing-reference', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).capabilityId = 'missing'
  expectReason(fixture, 'existence', 'missing-reference', '/input/nodes/0/capabilityId')
})

it('G4-E02 rejects an unresolved instance pipelineRef version at existence/missing-reference', () => {
  const fixture = g4FN()
  fixture.input.instances[1]!.pipelineRef.version = 'v-missing'
  expectReason(fixture, 'existence', 'missing-reference', '/input/instances/1/pipelineRef')
})

it('G4-E03 flags a duplicated nodeId on the second occurrence', () => {
  const fixture = g4FL()
  const duplicate = g4AtomicNode('n1', 'native-a', [g4InputPort(false)], [g4OutputPort()], g4Budget(1, 10, 1))
  fixture.input.nodes.push(duplicate)
  fixture.input.budget = g4Budget(3, 30, 3)
  expectReason(fixture, 'existence', 'duplicate-id', '/input/nodes/2/nodeId')
})

it('G4-E03 flags a duplicated instanceId on the second occurrence', () => {
  const fixture = g4FN()
  fixture.input.instances.push({
    instanceId: 'B',
    pipelineRef: { id: 'pipe-a', version: 'v1' },
    enabled: true,
    entryPolicy: { maxPendingRuns: 2, maxConcurrentRuns: 1 },
  })
  expectReason(fixture, 'existence', 'duplicate-id', '/input/instances/2/instanceId')
})

it('G4-E03 flags an ambiguous capability reference', () => {
  const fixture = g4F0()
  fixture.context.catalog.components.push(
    g4Processing('component-copy', 'native-a', [], [], g4Budget(128, 60000, 65536), ['finite']),
  )
  expectReason(fixture, 'existence', 'ambiguous-reference', '/input/nodes/0/capabilityId')
})

it('G4-E04 rejects an unresolved sourceBinding sourceId at existence/missing-reference', () => {
  const fixture = g4FS()
  nodeAt(fixture, 0).sourceBinding!.sourceId = 'missing'
  expectReason(fixture, 'existence', 'missing-reference', '/input/nodes/0/sourceBinding/sourceId')
})

/* T: topology. */
it('G4-T01 rejects a data cycle at the closing edge', () => {
  const fixture = g4FL()
  fixture.input.edges.push({
    relation: 'data',
    from: { nodeId: 'n2', port: 'out' },
    to: { nodeId: 'n1', port: 'in' },
    window: 1,
  })
  expectReason(fixture, 'topology', 'cycle', '/input/edges/1')
})

it('G4-T01 rejects a self loop at topology/cycle', () => {
  const fixture = g4FL()
  fixture.input.edges = [
    { relation: 'data', from: { nodeId: 'n2', port: 'out' }, to: { nodeId: 'n2', port: 'in' }, window: 1 },
  ]
  expectReason(fixture, 'topology', 'cycle', '/input/edges/0')
})

it('G4-T02 rejects a duplicated edge at topology/duplicate-edge', () => {
  const fixture = g4FL()
  fixture.input.edges.push({ ...fixture.input.edges[0]!, from: { ...fixture.input.edges[0]!.from }, to: { ...fixture.input.edges[0]!.to } })
  expectReason(fixture, 'topology', 'duplicate-edge', '/input/edges/1')
})

it('G4-T02 rejects a second producer of a node input at topology/multiple-producers', () => {
  const fixture = g4FL()
  fixture.input.edges.push({
    relation: 'data',
    from: { nodeId: 'n2', port: 'out' },
    to: { nodeId: 'n2', port: 'in' },
    window: 1,
  })
  expectReason(fixture, 'topology', 'multiple-producers', '/input/nodes/1/inputs/0')
})

it('G4-T03 keeps a bidirectional network legal without a cycle reason', () => {
  const fixture = g4FN()
  fixture.input.bindings.push({
    bindingId: 'b1',
    relation: 'channel',
    purpose: 'consume',
    from: { instanceId: 'B', port: 'out' },
    to: { instanceId: 'A', port: 'in' },
    match: null,
    dedupKey: [['eventId']],
    window: 1,
    dedupWindowMs: 1,
    expiresAt: 1000,
    lineageBudget: g4LineageTargetBudget(),
  })
  const result = expectOk(fixture)
  expect(reasonsOf(result).some((reason) => reason.code === 'cycle')).toBe(false)
})

/* Y: typing. */
it('G4-Y01 rejects an incompatible edge schema at the resolved target', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.schema = { type: 'number', minimum: 0, maximum: 10 }
  nodeAt(fixture, 1).inputs[0]!.schema = { type: 'string', maxLength: 16 }
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).outputs[0]!.schema = {
    type: 'number',
    minimum: 0,
    maximum: 10,
  }
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.schema = {
    type: 'string',
    maxLength: 16,
  }
  expectReason(fixture, 'typing', 'incompatible-schema', '/input/edges/0/to')
})

it('G4-Y02 rejects an invalid node output schema at typing/invalid-schema', () => {
  const fixture = g4FL()
  setField(nodeAt(fixture, 0).outputs[0]!.schema, 'pattern', '^x$')
  setField((componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).outputs[0]!.schema, 'pattern', '^x$')
  expectReason(fixture, 'typing', 'invalid-schema', '/input/nodes/0/outputs/0/schema')
})

it('G4-Y03 rejects a binding match on a missing path at typing/invalid-match', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).match = { op: 'eq', path: ['missing'], value: 'ready' }
  expectReason(fixture, 'typing', 'invalid-match', '/input/bindings/0/match')
})

it('G4-Y03 rejects an unknown match operator at typing/invalid-match', () => {
  const fixture = g4FN()
  setField(bindingAt(fixture, 0), 'match', { op: 'lt', path: ['eventId'], value: 'ready' })
  expectReason(fixture, 'typing', 'invalid-match', '/input/bindings/0/match')
})

it('G4-Y03 rejects a match literal that violates the field schema at typing/invalid-match', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).match = { op: 'eq', path: ['status'], value: 3 }
  expectReason(fixture, 'typing', 'invalid-match', '/input/bindings/0/match')
})

it('G4-Y04 rejects a public port without an export at typing/invalid-export', () => {
  const fixture = g4FE()
  fixture.input.exports = []
  expectReason(fixture, 'typing', 'invalid-export', '/input/portsOut/0')
})

it('G4-Y04 rejects an export pointing at a missing node port at typing/invalid-export', () => {
  const fixture = g4FE()
  fixture.input.exports[0]!.nodePort = 'missing'
  expectReason(fixture, 'typing', 'invalid-export', '/input/exports/0')
})

it('G4-Y04 rejects an export with the wrong direction at typing/invalid-export', () => {
  const fixture = g4FE()
  fixture.input.exports[0]!.direction = 'in'
  expectReason(fixture, 'typing', 'invalid-export', '/input/exports/0')
})

it('G4-Y05 rejects a node output schema that differs from its component mirror', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.schema = { type: 'string', maxLength: 8 }
  expectReason(fixture, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/schema')
})

/* Helpers for nested schema edits. */
const nestSecret = (schema: unknown): void => {
  setField(fieldOf(fieldOf(schema, 'properties'), 'status'), 'secret', true)
}

/* B: bounds. */
it('G4-B01 rejects nine atomic nodes at bounds/limit-exceeded on the node list', () => {
  const fixture = g4F0()
  const base = g4AtomicNode('n1', 'native-a', [], [], g4Budget(1, 1, 0))
  fixture.input.nodes = Array.from({ length: 9 }, (_, index) => ({
    ...base,
    nodeId: 'n' + (index + 1),
    budget: g4Budget(1, 1, 0),
  }))
  fixture.input.budget = g4Budget(9, 9, 0)
  expectReason(fixture, 'bounds', 'limit-exceeded', '/input/nodes')
})

it('G4-B02 rejects an edge window above maxInputQueue', () => {
  const fixture = g4FL()
  fixture.input.edges[0]!.window = 33
  expectReason(fixture, 'bounds', 'limit-exceeded', '/input/edges/0/window')
})

it('G4-B03 rejects a composite pipeline node as unsupported-feature, never expanding it', () => {
  const fixture = g4F0()
  fixture.context.catalog.pipelines = [g4NetworkPipeline('pipe-x', 'native-a')]
  fixture.input.nodes = [
    {
      nodeId: 'n1',
      kind: 'pipeline',
      pipelineRef: { id: 'pipe-x', version: 'v1' },
      inputs: [],
      outputs: [],
      activation: 'finite',
      sourceBinding: null,
      budget: g4Budget(1, 1, 0),
      retry: null,
      revision: 1,
    },
  ]
  expectReason(fixture, 'bounds', 'unsupported-feature', '/input/nodes/0/kind')
})

it('G4-B04 rejects a non-empty workspace relation as unsupported-feature', () => {
  const fixture = g4F0()
  setField(fixture.input, 'workspaceRelations', [{ relation: 'coordinate' }])
  expectReason(fixture, 'bounds', 'unsupported-feature', '/input/workspaceRelations')
})

it('G4-B04 rejects a non-empty session relation as unsupported-feature', () => {
  const fixture = g4F0()
  setField(fixture.input, 'sessionRelations', [{ relation: 'native-session' }])
  expectReason(fixture, 'bounds', 'unsupported-feature', '/input/sessionRelations')
})

it('G4-B05 rejects a non-array node list at bounds/invalid-shape', () => {
  const fixture = g4F0()
  setField(fixture.input, 'nodes', {})
  expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes')
})

it('G4-B05 rejects an empty nodeId at bounds/invalid-value', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).nodeId = ''
  expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/nodeId')
})

it('G4-B05 rejects an undefined maxSteps at bounds/invalid-shape', () => {
  const fixture = g4F0()
  setField(nodeAt(fixture, 0).budget, 'maxSteps', undefined)
  expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes/0/budget/maxSteps')
})

it('G4-B05 rejects a NaN maxSteps at bounds/invalid-value', () => {
  const fixture = g4F0()
  setField(nodeAt(fixture, 0).budget, 'maxSteps', Number.NaN)
  expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/budget/maxSteps')
})

it('G4-B05 rejects an infinite maxSteps at bounds/invalid-value', () => {
  const fixture = g4F0()
  setField(nodeAt(fixture, 0).budget, 'maxSteps', Number.POSITIVE_INFINITY)
  expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/budget/maxSteps')
})

it('G4-B06 rejects a limits snapshot missing maxInputQueue at bounds/invalid-shape', () => {
  const fixture = g4F0()
  deleteField(fixture.context.limits, 'maxInputQueue')
  expectReason(fixture, 'bounds', 'invalid-shape', '/context/limits/maxInputQueue')
})

it('G4-B06 rejects a zero maxAtomicNodes at bounds/invalid-value', () => {
  const fixture = g4F0()
  fixture.context.limits.maxAtomicNodes = 0
  expectReason(fixture, 'bounds', 'invalid-value', '/context/limits/maxAtomicNodes')
})

/* U: budget formulas and boundaries (three axes tested separately). */
it('G4-U01 rejects a node step sum above the pipeline budget (steps)', () => {
  const fixture = g4FL()
  fixture.input.budget = g4Budget(1, 20, 2)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
})

it('G4-U01 rejects a node wall sum above the pipeline budget (wall)', () => {
  const fixture = g4FL()
  fixture.input.budget = g4Budget(2, 19, 2)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxWallMs')
})

it('G4-U01 rejects a node token sum above the pipeline budget (tokens)', () => {
  const fixture = g4FL()
  fixture.input.budget = g4Budget(2, 20, 1)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxTokens')
})

it('G4-U02 rejects a node above the component capability budget (steps)', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).budget = g4Budget(2, 10, 1)
  fixture.input.budget = g4Budget(2, 20, 2)
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).budget = g4Budget(1, 60000, 65536)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/nodes/0/budget/maxSteps')
})

it('G4-U02 rejects a node above the component capability budget (wall)', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).budget = g4Budget(2, 10, 1)
  fixture.input.budget = g4Budget(2, 20, 2)
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).budget = g4Budget(128, 9, 65536)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/nodes/0/budget/maxWallMs')
})

it('G4-U02 rejects a node above the component capability budget (tokens)', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).budget = g4Budget(2, 10, 1)
  fixture.input.budget = g4Budget(2, 20, 2)
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).budget = g4Budget(128, 60000, 0)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/nodes/0/budget/maxTokens')
})

it('G4-U03 rejects a binding lineage budget above the lineage cap (steps)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxSteps = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxSteps')
})

it('G4-U03 rejects a binding lineage budget above the lineage cap (wall)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxWallMs = 1001
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxWallMs')
})

it('G4-U03 rejects a binding lineage budget above the lineage cap (tokens)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxTokens = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxTokens')
})

it('G4-U03 rejects an ingress lineage budget above the lineage cap (steps)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxSteps = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxSteps')
})

it('G4-U03 rejects an ingress lineage budget above the lineage cap (wall)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxWallMs = 1001
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxWallMs')
})

it('G4-U03 rejects an ingress lineage budget above the lineage cap (tokens)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxTokens = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxTokens')
})

it('G4-U03 rejects a network budget above the network cap (steps)', () => {
  const fixture = g4FN()
  fixture.input.budget.maxSteps = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
})

it('G4-U03 rejects a network budget above the network cap (wall)', () => {
  const fixture = g4FN()
  fixture.input.budget.maxWallMs = 1001
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxWallMs')
})

it('G4-U03 rejects a network budget above the network cap (tokens)', () => {
  const fixture = g4FN()
  fixture.input.budget.maxTokens = 101
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxTokens')
})

it('G4-U03 rejects binding.lineageBudget.maxDepth over its declaration cap only (cap 7, limit 8)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxDepth = 8
  ingressAt(fixture, 0).lineageBudget.maxDepth = 7
  fixture.context.budgetCaps.lineage.maxDepth = 7
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxDepth')
  expect(reasonsAt(result, 'bounds', '/input/bindings/0/lineageBudget/maxDepth')).toHaveLength(0)
})

it('G4-U03 rejects binding.lineageBudget.maxExternalJobs over its declaration cap only (cap 0, limit 4)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxExternalJobs = 1
  fixture.context.budgetCaps.lineage.maxExternalJobs = 0
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxExternalJobs')
  expect(reasonsAt(result, 'bounds', '/input/bindings/0/lineageBudget/maxExternalJobs')).toHaveLength(0)
})

it('G4-U03 rejects ingress.lineageBudget.maxDepth over its declaration cap only (cap 7, limit 8)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxDepth = 7
  ingressAt(fixture, 0).lineageBudget.maxDepth = 8
  fixture.context.budgetCaps.lineage.maxDepth = 7
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxDepth')
  expect(reasonsAt(result, 'bounds', '/input/sourceIngresses/0/lineageBudget/maxDepth')).toHaveLength(0)
})

it('G4-U03 rejects ingress.lineageBudget.maxRuns over its declaration cap only (cap 31, limit 32)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxRuns = 31
  ingressAt(fixture, 0).lineageBudget.maxRuns = 32
  fixture.context.budgetCaps.lineage.maxRuns = 31
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxRuns')
  expect(reasonsAt(result, 'bounds', '/input/sourceIngresses/0/lineageBudget/maxRuns')).toHaveLength(0)
})

it('G4-U03 rejects ingress.lineageBudget.maxExternalJobs over its declaration cap only (cap 0, limit 4)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxExternalJobs = 1
  fixture.context.budgetCaps.lineage.maxExternalJobs = 0
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxExternalJobs')
  expect(reasonsAt(result, 'bounds', '/input/sourceIngresses/0/lineageBudget/maxExternalJobs')).toHaveLength(0)
})

it('G4-U03 keeps budget and bounds for binding.lineageBudget.maxRuns over cap and limit', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxRuns = 33
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxRuns')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/bindings/0/lineageBudget/maxRuns')).toBeDefined()
})

it('G4-U03 keeps budget and bounds for binding.lineageBudget.maxExternalJobs over cap and limit', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxExternalJobs = 5
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxExternalJobs')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/bindings/0/lineageBudget/maxExternalJobs')).toBeDefined()
})

it('G4-U03 keeps budget and bounds for ingress.lineageBudget.maxDepth over cap and limit', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxDepth = 9
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxDepth')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/sourceIngresses/0/lineageBudget/maxDepth')).toBeDefined()
})

it('G4-U03 keeps budget and bounds for ingress.lineageBudget.maxRuns over cap and limit', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxRuns = 33
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxRuns')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/sourceIngresses/0/lineageBudget/maxRuns')).toBeDefined()
})

it('G4-U03 keeps budget and bounds for ingress.lineageBudget.maxExternalJobs over cap and limit', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxExternalJobs = 5
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxExternalJobs')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/sourceIngresses/0/lineageBudget/maxExternalJobs')).toBeDefined()
})

it('G4-U03 rejects network.maxActiveLineages over its declaration cap only (cap 16, limit 32)', () => {
  const fixture = g4FN()
  fixture.input.budget.maxActiveLineages = 17
  fixture.context.budgetCaps.network.maxActiveLineages = 16
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxActiveLineages')
  expect(reasonsAt(result, 'bounds', '/input/budget/maxActiveLineages')).toHaveLength(0)
})

it('G4-U03 keeps budget and bounds for network.maxActiveLineages over cap and limit', () => {
  const fixture = g4FN()
  fixture.input.budget.maxActiveLineages = 33
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxActiveLineages')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/budget/maxActiveLineages')).toBeDefined()
})

it('G4-U03 keeps budget and bounds for network.maxExternalJobs over cap and limit', () => {
  const fixture = g4FN()
  fixture.input.budget.maxExternalJobs = 5
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxExternalJobs')
  expect(findReason(result, 'bounds', 'limit-exceeded', '/input/budget/maxExternalJobs')).toBeDefined()
})

it('G4-U03 fixed case rejects a catalog pipeline budget above the run cap', () => {
  const fixture = g4FN()
  fixture.input.instances // network intact
  ;(fixture.context.catalog.pipelines[0] as DeepMutable<PipelineIR>).budget.maxSteps = 21
  fixture.context.budgetCaps.run.maxSteps = 20
  ingressAt(fixture, 0).lineageBudget.maxSteps = 30
  fixture.input.budget.maxSteps = 30
  fixture.context.budgetCaps.lineage.maxSteps = 100
  fixture.context.budgetCaps.network.maxSteps = 100
  expectReason(fixture, 'budget', 'budget-exceeded', '/context/catalog/pipelines/0/budget/maxSteps')
})

it('G4-U04 rejects a binding whose lineage cannot hold its target pipeline (steps)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxSteps = 1
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxSteps')
})

it('G4-U04 rejects a binding whose lineage cannot hold its target pipeline (wall)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxWallMs = 19
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxWallMs')
})

it('G4-U04 rejects a binding whose lineage cannot hold its target pipeline (tokens)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxTokens = 1
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxTokens')
})

it('G4-U04 resolves b0 to pipe-b, so a lineage sized to pipe-a (2,20,2) still rejects on pipe-b steps', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget = g4LineageBudget(2, 20, 2, 8, 32, 0)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxSteps')
})

it('G4-U04 accepts a b0 lineage exactly equal to its resolved pipe-b (3,24,3)', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget = g4LineageBudget(3, 24, 3, 8, 32, 0)
  expectOk(fixture)
})

it('G4-U05 rejects an ingress whose lineage cannot hold its target pipeline (steps)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxSteps = 1
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxSteps')
})

it('G4-U05 rejects an ingress whose lineage cannot hold its target pipeline (wall)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxWallMs = 19
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxWallMs')
})

it('G4-U05 rejects an ingress whose lineage cannot hold its target pipeline (tokens)', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget.maxTokens = 1
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/sourceIngresses/0/lineageBudget/maxTokens')
})

it('G4-U05 resolves g0 to pipe-a, so a lineage exactly (2,20,2) fits and must stay legal', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).lineageBudget = g4LineageBudget(2, 20, 2, 8, 32, 0)
  expectOk(fixture)
})

it('G4-U06 rejects a network that cannot hold an instance pipeline once per path (steps)', () => {
  const fixture = g4FN()
  fixture.input.budget = g4NetworkBudget(1, 60, 6, 2, 1, 0)
  expect(reasonsAt(expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps'), 'budget', '/input/budget/maxSteps')).toHaveLength(1)
})

it('G4-U06 rejects a network that cannot hold an instance pipeline once per path (wall)', () => {
  const fixture = g4FN()
  fixture.input.budget = g4NetworkBudget(6, 19, 6, 2, 1, 0)
  expect(reasonsAt(expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxWallMs'), 'budget', '/input/budget/maxWallMs')).toHaveLength(1)
})

it('G4-U06 rejects a network that cannot hold an instance pipeline once per path (tokens)', () => {
  const fixture = g4FN()
  fixture.input.budget = g4NetworkBudget(6, 60, 1, 2, 1, 0)
  expect(reasonsAt(expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxTokens'), 'budget', '/input/budget/maxTokens')).toHaveLength(1)
})

it('G4-U06 resolves each instance separately, so a network sized to pipe-a (2,20,2) rejects on pipe-b steps', () => {
  const fixture = g4FN()
  fixture.input.budget = g4NetworkBudget(2, 20, 2, 2, 1, 0)
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
  expect(reasonsAt(result, 'budget', '/input/budget/maxSteps')).toHaveLength(1)
})

it('G4-U06 uses Pipeline.budget not the target node budget, so a (2,20,2) network rejects even though pipe-b n1 is (1,10,1)', () => {
  const fixture = g4FN()
  const pipeBNode = pipelineNodeAtSetup(fixture)
  expect(pipeBNode.budget).toStrictEqual(g4Budget(1, 10, 1))
  fixture.input.budget = g4NetworkBudget(2, 20, 2, 2, 1, 0)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
})

it('G4-U07 accepts node budget equal to pipeline budget on a single node (steps/wall/tokens)', () => {
  expectOk(g4F0())
})

it('G4-U07 accepts node sum, pipeline and run cap all equal to (2,20,2) (steps/wall/tokens)', () => {
  const fixture = g4FL()
  fixture.context.budgetCaps.run = g4Budget(2, 20, 2)
  expectOk(fixture)
})

it('G4-U07 accepts target pipeline, binding/ingress/network and caps all equal to (2,20,2) (steps/wall/tokens)', () => {
  const fixture = g4FN()
  fixture.context.catalog.pipelines.forEach((pipeline) => { pipeline.budget = g4Budget(2, 20, 2) })
  bindingAt(fixture, 0).lineageBudget = g4LineageBudget(2, 20, 2, 8, 32, 0)
  ingressAt(fixture, 0).lineageBudget = g4LineageBudget(2, 20, 2, 8, 32, 0)
  fixture.input.budget = g4NetworkBudget(2, 20, 2, 2, 1, 0)
  fixture.context.budgetCaps.lineage = g4LineageBudget(2, 20, 2, 8, 32, 4)
  fixture.context.budgetCaps.network = g4NetworkBudget(2, 20, 2, 32, 32, 4)
  expectOk(fixture)
})

it('G4-U08 rejects an undefined node maxSteps and skips only dependent sums', () => {
  const fixture = g4FL()
  setField(nodeAt(fixture, 0).budget, 'maxSteps', undefined)
  const result = expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes/0/budget/maxSteps')
  // The illegal operand only skips step-dependent comparisons; it must not be
  // turned into a fabricated node-vs-component or node-sum budget reason.
  expect(reasonsAt(result, 'budget', '/input/nodes/0/budget/maxSteps')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxSteps')).toHaveLength(0)
})

it('G4-U08 rejects a NaN node maxWallMs and skips only dependent sums', () => {
  const fixture = g4FL()
  setField(nodeAt(fixture, 0).budget, 'maxWallMs', Number.NaN)
  const result = expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/budget/maxWallMs')
  expect(reasonsAt(result, 'budget', '/input/nodes/0/budget/maxWallMs')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxWallMs')).toHaveLength(0)
})

it('G4-U08 rejects a negative node maxTokens and skips only dependent sums', () => {
  const fixture = g4FL()
  setField(nodeAt(fixture, 0).budget, 'maxTokens', -1)
  const result = expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/budget/maxTokens')
  expect(reasonsAt(result, 'budget', '/input/nodes/0/budget/maxTokens')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxTokens')).toHaveLength(0)
})

it('G4-U08 keeps collecting the binding budget reason while the target pipeline lacks maxSteps', () => {
  const fixture = g4FN()
  setField((fixture.context.catalog.pipelines[1] as DeepMutable<PipelineIR>).budget, 'maxSteps', undefined)
  bindingAt(fixture, 0).lineageBudget.maxTokens = 101
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxTokens')
  expect(findReason(result, 'bounds', 'invalid-shape', '/context/catalog/pipelines/1/budget/maxSteps')).toBeDefined()
  // A missing target-pipeline maxSteps only skips the step comparisons that depend
  // on it. It must not fabricate a step-sum or target-containment budget rejection,
  // including the Network target-containment path /input/budget/maxSteps.
  expect(reasonsAt(result, 'budget', '/context/catalog/pipelines/1/budget/maxSteps')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/bindings/0/lineageBudget/maxSteps')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxSteps')).toHaveLength(0)
})

it('G4-U09 rejects a safe-integer step sum that overflows instead of rounding', () => {
  const fixture = g4FL()
  const max = Number.MAX_SAFE_INTEGER
  fixture.input.nodes.forEach((node) => { node.budget = g4Budget(max, 10, 1) })
  fixture.context.catalog.components.forEach((component) => { component.budget = g4Budget(max, 60000, 65536) })
  fixture.input.budget = g4Budget(max, 20, 2)
  fixture.context.budgetCaps.run = g4Budget(max, 60000, 65536)
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
})

it('G4-U10 reports both budget and bounds for a binding maxDepth over cap and limit', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxDepth = 9
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  const at = reasonsAt(result, 'budget', '/input/bindings/0/lineageBudget/maxDepth')
  const bounds = reasonsAt(result, 'bounds', '/input/bindings/0/lineageBudget/maxDepth')
  expect(at.map((reason) => reason.code)).toContain('budget-exceeded')
  expect(bounds.map((reason) => reason.code)).toContain('limit-exceeded')
})

it('G4-U10 reports both budget and bounds for a network maxActiveRuns over cap and limit', () => {
  const fixture = g4FN()
  fixture.input.budget.maxActiveRuns = 33
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(reasonsAt(result, 'budget', '/input/budget/maxActiveRuns').map((reason) => reason.code)).toContain('budget-exceeded')
  expect(reasonsAt(result, 'bounds', '/input/budget/maxActiveRuns').map((reason) => reason.code)).toContain('limit-exceeded')
})

it('G4-U11 reports only budget for a binding maxRuns above cap but within limit', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).lineageBudget.maxRuns = 3
  fixture.context.budgetCaps.lineage.maxRuns = 2
  fixture.context.limits.maxRunsPerLineage = 32
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxRuns')
  expect(reasonsAt(result, 'bounds', '/input/bindings/0/lineageBudget/maxRuns')).toHaveLength(0)
})

it('G4-U11 reports only budget for a network maxExternalJobs above cap but within limit', () => {
  const fixture = g4FN()
  fixture.input.budget.maxExternalJobs = 1
  fixture.context.budgetCaps.network.maxExternalJobs = 0
  fixture.context.limits.maxExternalJobs = 4
  const result = expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxExternalJobs')
  expect(reasonsAt(result, 'bounds', '/input/budget/maxExternalJobs')).toHaveLength(0)
})

it('G4-U12 rejects a lineage cap count above the matching limit', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.lineage.maxExternalJobs = 5
  fixture.context.limits.maxExternalJobs = 4
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxExternalJobs')
})

it('G4-U12 rejects an instance maxPendingRuns above maxActiveRuns', () => {
  const fixture = g4FN()
  fixture.input.instances[0]!.entryPolicy.maxPendingRuns = 33
  expectReason(fixture, 'bounds', 'limit-exceeded', '/input/instances/0/entryPolicy/maxPendingRuns')
})

it('G4-U12 rejects an instance maxConcurrentRuns above maxConcurrent', () => {
  const fixture = g4FN()
  fixture.input.instances[0]!.entryPolicy.maxConcurrentRuns = 5
  expectReason(fixture, 'bounds', 'limit-exceeded', '/input/instances/0/entryPolicy/maxConcurrentRuns')
})

it('G4-U12 rejects context.budgetCaps.lineage.maxDepth above maxLineageDepth', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.lineage.maxDepth = 9
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxDepth')
})

it('G4-U12 rejects context.budgetCaps.lineage.maxRuns above maxRunsPerLineage', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.lineage.maxRuns = 33
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxRuns')
})

it('G4-U12 rejects context.budgetCaps.network.maxActiveRuns above maxActiveRuns', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.network.maxActiveRuns = 33
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/network/maxActiveRuns')
})

it('G4-U12 rejects context.budgetCaps.network.maxActiveLineages above maxActiveLineages', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.network.maxActiveLineages = 33
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/network/maxActiveLineages')
})

it('G4-U12 rejects context.budgetCaps.network.maxExternalJobs above maxExternalJobs', () => {
  const fixture = g4FN()
  fixture.context.budgetCaps.network.maxExternalJobs = 5
  expectReason(fixture, 'bounds', 'limit-exceeded', '/context/budgetCaps/network/maxExternalJobs')
})

it('G4-U13 keeps existence, budget, grant and freshness reasons independent', () => {
  const fixture = g4FN()
  fixture.input.instances[1]!.pipelineRef.version = 'v-missing'
  bindingAt(fixture, 0).lineageBudget.maxSteps = 101
  fixture.context.grants.networkIds = []
  fixture.input.expiresAt = 100
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(findReason(result, 'existence', 'missing-reference', '/input/instances/1/pipelineRef')).toBeDefined()
  expect(findReason(result, 'budget', 'budget-exceeded', '/input/bindings/0/lineageBudget/maxSteps')).toBeDefined()
  expect(findReason(result, 'grant', 'denied', '/input/id')).toBeDefined()
  expect(findReason(result, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
  // b0's target pipeline is unresolved, so only the step cap reason (maxSteps=101
  // over the lineage cap) remains; the wall/tokens target-containment axes must
  // not be fabricated, and the network must not invent a target budget for B.
  expect(reasonsAt(result, 'budget', '/input/bindings/0/lineageBudget/maxWallMs')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/bindings/0/lineageBudget/maxTokens')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxSteps')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxWallMs')).toHaveLength(0)
  expect(reasonsAt(result, 'budget', '/input/budget/maxTokens')).toHaveLength(0)
})

it('G4-U14 accepts a network whose declared budget fits each single target run', () => {
  const fixture = g4FN()
  fixture.input.budget = g4NetworkBudget(3, 30, 3, 2, 1, 0)
  expectOk(fixture)
})


const pipelineNodeAtSetup = (fixture: G4NetworkFixture): DeepMutable<AtomicNodeIR> => {
  const pipeB = fixture.context.catalog.pipelines.find((pipeline) => pipeline.id === 'pipe-b')
  if (pipeB === undefined) throw new Error('g4FN is missing pipe-b')
  return pipeB.nodes[0] as DeepMutable<AtomicNodeIR>
}

const catalogPipelineAt = (fixture: G4NetworkFixture, index: number): DeepMutable<PipelineIR> =>
  fixture.context.catalog.pipelines[index] as DeepMutable<PipelineIR>

const pipelineNodeAt = (pipeline: DeepMutable<PipelineIR>, index: number): DeepMutable<AtomicNodeIR> =>
  pipeline.nodes[index] as DeepMutable<AtomicNodeIR>

const catalogSourceAt = (fixture: Fixture, index: number): DeepMutable<SourceDecl> =>
  fixture.context.catalog.sources[index] as DeepMutable<SourceDecl>

const drop = (value: object, key: string): void => {
  delete (value as Partial<Record<string, unknown>>)[key]
}

/* G: grant. */
it('G4-G01 denies an un-granted fixed capability reference', () => {
  const fixture = g4F0()
  fixture.context.grants.capabilityRefs = []
  expectReason(fixture, 'grant', 'denied', '/input/nodes/0/capabilityId')
})

it('G4-G01 denies an un-granted source reference', () => {
  const fixture = g4FS()
  fixture.context.grants.sourceIds = []
  expectReason(fixture, 'grant', 'denied', '/input/nodes/0/sourceBinding/sourceId')
})

it('G4-G01 denies an un-granted pipeline reference on its instance', () => {
  const fixture = g4FN()
  fixture.context.grants.pipelineIds = ['pipe-a']
  expectReason(fixture, 'grant', 'denied', '/input/instances/1/pipelineRef/id')
})

it('G4-G01 denies an un-granted network at the network root', () => {
  const fixture = g4FN()
  fixture.context.grants.networkIds = []
  expectReason(fixture, 'grant', 'denied', '/input/id')
})

it('G4-G01 denies a referenced output-channel audienceScope absent from outputScopes', () => {
  const fixture = g4FL()
  fixture.context.catalog.components.push({
    componentId: 'component-output',
    version: 'v1',
    capabilityId: 'output-a',
    classifications: [],
    inputs: [],
    outputs: [],
    activations: ['finite'],
    control: g4Control(),
    budget: g4Budget(128, 60000, 65536),
    expiresAt: 1000,
    category: 'output-channel',
    audienceScope: 'aud-a',
  } as DeepMutable<OutputComponentDecl>)
  fixture.input.nodes.push(g4AtomicNode('n-out', 'output-a', [], [], g4Budget(1, 10, 0)))
  fixture.input.budget = g4Budget(3, 30, 2)
  fixture.context.grants.capabilityRefs.push({ id: 'output-a', version: 'v1' })
  fixture.context.grants.outputScopes = []
  expectReason(fixture, 'grant', 'denied', '/context/catalog/components/2/audienceScope')
})

it('G4-G02 rejects a grant snapshot at the wrong revision and marks it retryable', () => {
  const fixture = g4F0()
  fixture.context.grants.revision = 2
  fixture.context.expectedGrantRevision = 1
  const result = expectReason(fixture, 'grant', 'grant-revision-mismatch', '/context/grants/revision')
  expect(findReason(result, 'grant', 'grant-revision-mismatch', '/context/grants/revision')!.retryable).toBe(true)
})

it('G4-G03 rejects an expired grant snapshot', () => {
  const fixture = g4F0()
  fixture.context.grants.expiresAt = 100
  expectReason(fixture, 'grant', 'grant-expired', '/context/grants/expiresAt')
})

/* S: secret. */
it('G4-S01 rejects a nested secret crossing a data edge', () => {
  const fixture = g4FL()
  nestSecret(nodeAt(fixture, 0).outputs[0]!.schema)
  nestSecret((componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).outputs[0]!.schema)
  expectReason(fixture, 'secret', 'secret-crossing', '/input/edges/0')
})

it('G4-S02 rejects a nested secret crossing a binding', () => {
  const fixture = g4FN()
  nestSecret(catalogPipelineAt(fixture, 1).portsIn[0]!.schema)
  nestSecret(pipelineNodeAt(catalogPipelineAt(fixture, 1), 0).inputs[0]!.schema)
  nestSecret((componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.schema)
  expectReason(fixture, 'secret', 'secret-crossing', '/input/bindings/0')
})

it('G4-S02 rejects a nested secret crossing a source ingress', () => {
  const fixture = g4FN()
  nestSecret(catalogPipelineAt(fixture, 0).portsIn[0]!.schema)
  nestSecret(pipelineNodeAt(catalogPipelineAt(fixture, 0), 0).inputs[0]!.schema)
  nestSecret((componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.schema)
  nestSecret(catalogSourceAt(fixture, 0).schema)
  expectReason(fixture, 'secret', 'secret-crossing', '/input/sourceIngresses/0')
})

it('G4-S02 rejects a nested secret crossing a source binding', () => {
  const fixture = g4FS()
  nestSecret(nodeAt(fixture, 0).inputs[0]!.schema)
  nestSecret((componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.schema)
  nestSecret(catalogSourceAt(fixture, 0).schema)
  expectReason(fixture, 'secret', 'secret-crossing', '/input/nodes/0/sourceBinding')
})

it('G4-S02 rejects a nested secret crossing a public export', () => {
  const fixture = g4FE()
  nestSecret(nodeAt(fixture, 1).outputs[0]!.schema)
  nestSecret((componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).outputs[0]!.schema)
  nestSecret(fixture.input.portsOut[0]!.schema)
  expectReason(fixture, 'secret', 'secret-crossing', '/input/exports/0')
})

/* F: freshness. */
it('G4-F01 rejects a root input that is already expired', () => {
  const fixture = g4F0()
  fixture.input.expiresAt = 100
  expectReason(fixture, 'freshness', 'expired', '/input/expiresAt')
})

it('G4-F02 rejects a revision that is not baseline plus one', () => {
  const fixture = g4F0()
  fixture.input.revision = 2
  fixture.context.baseline.revision = 0
  expectReason(fixture, 'freshness', 'revision-mismatch', '/input/revision')
})

it('G4-F03 rejects reuse of the baseline version', () => {
  const fixture = g4F0()
  fixture.context.baseline.version = 'v1'
  fixture.context.baseline.revision = 1
  fixture.input.version = 'v1'
  fixture.input.revision = 2
  expectReason(fixture, 'freshness', 'version-reused', '/input/version')
})

/* C: classification. */
it('G4-C01 accepts a pipeline whose ports and catalog all share fixture-a', () => {
  expectOk(g4FL())
})

it('G4-C02 rejects a node output with no classification at bounds/invalid-shape', () => {
  const fixture = g4FL()
  drop(nodeAt(fixture, 0).outputs[0]!, 'classification')
  expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes/0/outputs/0/classification')
})

it('G4-C03 rejects an empty classification string at bounds/invalid-value', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.classification = ''
  expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/outputs/0/classification')
})

it('G4-C03 rejects a malformed classification Id at bounds/invalid-value', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.classification = 'bad id!'
  expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/outputs/0/classification')
})

it('G4-C04 rejects a well-formed classification absent from the trusted catalog', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.classification = 'fixture-unknown'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).outputs[0]!.classification = 'fixture-unknown'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-a', 'fixture-unknown']
  expectReason(fixture, 'existence', 'missing-reference', '/input/nodes/0/outputs/0/classification')
})

it('G4-C05 rejects a component summary that omits a real port classification', () => {
  const fixture = g4FL()
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = []
  expectReason(fixture, 'typing', 'classification-mismatch', '/context/catalog/components/0/classifications')
})

it('G4-C05 rejects a component summary with an extra classification', () => {
  const fixture = g4FL()
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-a', 'fixture-b']
  expectReason(fixture, 'typing', 'classification-mismatch', '/context/catalog/components/0/classifications')
})

it('G4-C05 rejects a duplicated classification in a component summary on the second element', () => {
  const fixture = g4FL()
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-a', 'fixture-a']
  expectReason(fixture, 'existence', 'duplicate-id', '/context/catalog/components/0/classifications/1')
})

it('G4-C06 rejects different classifications across a data edge', () => {
  const fixture = g4FL()
  nodeAt(fixture, 1).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-b', 'fixture-a']
  expectReason(fixture, 'typing', 'classification-mismatch', '/input/nodes/1/inputs/0/classification')
})

it('G4-C07 rejects a mismatched classification at a catalog pipeline public input (pipe-b)', () => {
  const fixture = g4FN()
  catalogPipelineAt(fixture, 1).portsIn[0]!.classification = 'fixture-b'
  pipelineNodeAt(catalogPipelineAt(fixture, 1), 0).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-b', 'fixture-a']
  expectReason(fixture, 'typing', 'classification-mismatch', '/context/catalog/pipelines/1/portsIn/0/classification')
})

it('G4-C08 rejects a mismatched classification at a catalog pipeline public input (pipe-a)', () => {
  const fixture = g4FN()
  catalogPipelineAt(fixture, 0).portsIn[0]!.classification = 'fixture-b'
  pipelineNodeAt(catalogPipelineAt(fixture, 0), 0).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-b', 'fixture-a']
  expectReason(fixture, 'typing', 'classification-mismatch', '/context/catalog/pipelines/0/portsIn/0/classification')
})

it('G4-C09 rejects a mismatched classification on a source-bound node input', () => {
  const fixture = g4FS()
  nodeAt(fixture, 0).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-b', 'fixture-a']
  expectReason(fixture, 'typing', 'classification-mismatch', '/input/nodes/0/inputs/0/classification')
})

it('G4-C10 rejects a public output classification that differs from its export target', () => {
  const fixture = g4FE()
  fixture.input.portsOut[0]!.classification = 'fixture-b'
  expectReason(fixture, 'typing', 'classification-mismatch', '/input/portsOut/0/classification')
})

it('G4-C11 rejects a node output classification that differs from its component mirror', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.classification = 'fixture-b'
  expectReason(fixture, 'typing', 'classification-mismatch', '/input/nodes/0/outputs/0/classification')
})

it('G4-C12 rejects a source output classification differing from its SourceDecl', () => {
  const fixture = g4FI()
  nodeAt(fixture, 0).outputs[0]!.classification = 'fixture-b'
  const component = componentAt(fixture, 0) as DeepMutable<InputComponentDecl>
  component.outputs[0]!.classification = 'fixture-b'
  component.classifications = ['fixture-b']
  expectReason(fixture, 'typing', 'classification-mismatch', '/context/catalog/components/0/outputs/0/classification')
})

it('G4-C12 rejects a source output schema differing from its SourceDecl', () => {
  const fixture = g4FI()
  nodeAt(fixture, 0).outputs[0]!.schema = { type: 'string', maxLength: 8 }
  ;(componentAt(fixture, 0) as DeepMutable<InputComponentDecl>).outputs[0]!.schema = { type: 'string', maxLength: 8 }
  expectReason(fixture, 'typing', 'incompatible-schema', '/context/catalog/components/0/outputs/0/schema')
})

it('G4-C12 rejects a source output payload bound differing from its SourceDecl', () => {
  const fixture = g4FI()
  nodeAt(fixture, 0).outputs[0]!.maxPayloadBytes = 64
  ;(componentAt(fixture, 0) as DeepMutable<InputComponentDecl>).outputs[0]!.maxPayloadBytes = 64
  expectReason(fixture, 'typing', 'incompatible-schema', '/context/catalog/components/0/outputs/0/maxPayloadBytes')
})

it('G4-C13 rejects a legal classification set but a missing native-b grant', () => {
  const fixture = g4FL()
  fixture.context.grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  expectReason(fixture, 'grant', 'denied', '/input/nodes/1/capabilityId')
})

it('G4-C14 collects both a classification mismatch and a missing grant', () => {
  const fixture = g4FL()
  nodeAt(fixture, 1).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.classification = 'fixture-b'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).classifications = ['fixture-b', 'fixture-a']
  fixture.context.grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(findReason(result, 'typing', 'classification-mismatch', '/input/nodes/1/inputs/0/classification')).toBeDefined()
  expect(findReason(result, 'grant', 'denied', '/input/nodes/1/capabilityId')).toBeDefined()
})

it('G4-C15 keeps the verdict unchanged when classification catalog order is swapped', () => {
  const fixture = g4FL()
  fixture.context.classificationIds = ['fixture-b', 'fixture-a']
  expectOk(fixture)
})

it('G4-C15 keeps the verdict unchanged when a legal component union order is swapped', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).outputs[0]!.classification = 'fixture-b'
  nodeAt(fixture, 1).inputs[0]!.classification = 'fixture-b'
  const componentA = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  componentA.outputs[0]!.classification = 'fixture-b'
  componentA.classifications = ['fixture-b', 'fixture-a']
  const componentB = componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>
  componentB.inputs[0]!.classification = 'fixture-b'
  componentB.classifications = ['fixture-a', 'fixture-b']
  expectOk(fixture)
})


/* D: dedup window declarations, each value run against both Binding and SourceIngress. */
interface WindowTarget {
  readonly label: string
  readonly path: string
  readonly withValue: (value: unknown) => G4NetworkFixture
  readonly withoutValue: () => G4NetworkFixture
}

const windowTargets: readonly WindowTarget[] = [
  {
    label: 'binding',
    path: '/input/bindings/0/dedupWindowMs',
    withValue: (value) => {
      const fixture = g4FN()
      ;setField(bindingAt(fixture, 0), 'dedupWindowMs', value)
      return fixture
    },
    withoutValue: () => {
      const fixture = g4FN()
      drop(bindingAt(fixture, 0), 'dedupWindowMs')
      return fixture
    },
  },
  {
    label: 'ingress',
    path: '/input/sourceIngresses/0/dedupWindowMs',
    withValue: (value) => {
      const fixture = g4FN()
      ;setField(ingressAt(fixture, 0), 'dedupWindowMs', value)
      return fixture
    },
    withoutValue: () => {
      const fixture = g4FN()
      drop(ingressAt(fixture, 0), 'dedupWindowMs')
      return fixture
    },
  },
]

it('G4-D01 accepts window 1 on both a binding and an ingress', () => {
  expectOk(g4FN())
})

it('G4-D02 accepts a MAX_SAFE_INTEGER window on both a binding and an ingress', () => {
  for (const target of windowTargets) {
    expectOk(target.withValue(Number.MAX_SAFE_INTEGER))
  }
})

const invalidShapeWindows: readonly { readonly label: string; readonly missing?: boolean; readonly value?: unknown }[] = [
  { label: 'missing', missing: true },
  { label: 'undefined', value: undefined },
  { label: 'null', value: null },
  { label: 'numeric string', value: '1' },
  { label: 'boolean true', value: true },
]

for (const value of invalidShapeWindows) {
  for (const target of windowTargets) {
    it('G4-D03 rejects a ' + value.label + ' ' + target.label + ' window at bounds/invalid-shape', () => {
      const fixture = value.missing ? target.withoutValue() : target.withValue(value.value)
      expectReason(fixture, 'bounds', 'invalid-shape', target.path)
    })
  }
}

const invalidValueWindows: readonly { readonly label: string; readonly value: number }[] = [
  { label: 'zero', value: 0 },
  { label: 'negative zero', value: -0 },
  { label: 'negative one', value: -1 },
  { label: 'fractional', value: 1.5 },
  { label: 'NaN', value: Number.NaN },
  { label: 'positive infinity', value: Number.POSITIVE_INFINITY },
  { label: 'negative infinity', value: Number.NEGATIVE_INFINITY },
  { label: 'MAX_SAFE_INTEGER plus one', value: Number.MAX_SAFE_INTEGER + 1 },
]

for (const value of invalidValueWindows) {
  for (const target of windowTargets) {
    it('G4-D04 rejects a ' + value.label + ' ' + target.label + ' window at bounds/invalid-value', () => {
      expectReason(target.withValue(value.value), 'bounds', 'invalid-value', target.path)
    })
  }
}

for (const target of windowTargets) {
  it('G4-D05 removes the ' + target.label + ' window reason after fixing it to 1 while freshness remains', () => {
    const bad = target.withValue(0)
    bad.input.expiresAt = 100
    const badResult = expectReason(bad, 'bounds', 'invalid-value', target.path)
    expect(findReason(badResult, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()

    const fixed = target.withValue(1)
    fixed.input.expiresAt = 100
    const fixedResult = compile(fixed.input, fixed.context)
    expectEightChecks(fixedResult)
    expect(findReason(fixedResult, 'bounds', 'invalid-value', target.path)).toBeUndefined()
    expect(findReason(fixedResult, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
  })
}

for (const target of windowTargets) {
  it('G4-D06 accepts a 10000 ' + target.label + ' window without comparing it to freshness', () => {
    expectOk(target.withValue(10000))
  })
}

/* A: collection, ordering, purity and the successful copy. */
type SortedReason = readonly (readonly [string, string, string, string])[]

const signature = (reasons: readonly RejectReason[]): SortedReason =>
  reasons.map((reason) => [reason.check, reason.path, reason.code, reason.message] as const)

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const checkRank = (check: string): number => CHECK_ORDER.indexOf(check as (typeof CHECK_ORDER)[number])

/* FL with nine unique nodes, all eight independent fault classes at once. */
const g4AllFaults = (): G4PipelineFixture => {
  const fixture = g4FL()
  const nodes: DeepMutable<AtomicNodeIR>[] = []
  for (let index = 0; index < 9; index += 1) {
    const capabilityId = index === 1 ? 'native-b' : index === 2 ? 'missing' : 'native-a'
    const inputs = index === 1 ? [g4InputPort(true)] : []
    nodes.push(g4AtomicNode('n' + (index + 1), capabilityId, inputs, [g4OutputPort()], g4Budget(1, 10, 1)))
  }
  // typing: resolved edge n1.out -> n2.in is incompatible (object vs string).
  nodes[1]!.inputs[0]!.schema = { type: 'string', maxLength: 16 }
  // secret: a nested secret on the same resolved edge.
  for (const index of [0, 3, 4, 5, 6, 7, 8]) nestSecret(nodes[index]!.outputs[0]!.schema)
  fixture.input.nodes = nodes
  fixture.input.edges = [
    { relation: 'data', from: { nodeId: 'n1', port: 'out' }, to: { nodeId: 'n2', port: 'in' }, window: 1 },
    { relation: 'data', from: { nodeId: 'n2', port: 'out' }, to: { nodeId: 'n2', port: 'in' }, window: 1 },
  ]
  // budget: pipeline steps below the nine-node sum.
  fixture.input.budget = g4Budget(1, 1000, 100)
  // grant: drop native-b so node n2 (native-b) is denied.
  fixture.context.grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  // freshness
  fixture.input.expiresAt = 100
  const nativeA = g4Processing('component-a', 'native-a', [], [g4OutputPort()], g4Budget(128, 60000, 65536), ['finite'])
  nestSecret(nativeA.outputs[0]!.schema)
  const nativeB = g4Processing('component-b', 'native-b', [g4InputPort(true)], [g4OutputPort()], g4Budget(128, 60000, 65536), ['finite'])
  nativeB.inputs[0]!.schema = { type: 'string', maxLength: 16 }
  fixture.context.catalog.components = [nativeA, nativeB]
  return fixture
}

it('G4-A01 collects eight independent reason classes with checksRun exactly eight', () => {
  const fixture = g4AllFaults()
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(result.ok).toBe(false)
  const reasons = reasonsOf(result)
  const has = (check: string, code: string, path: string): boolean =>
    reasons.some((reason) => reason.check === check && reason.code === code && reason.path === path)
  expect(has('existence', 'missing-reference', '/input/nodes/2/capabilityId')).toBe(true)
  expect(has('topology', 'cycle', '/input/edges/1')).toBe(true)
  expect(has('typing', 'incompatible-schema', '/input/edges/0/to')).toBe(true)
  expect(has('bounds', 'limit-exceeded', '/input/nodes')).toBe(true)
  expect(has('budget', 'budget-exceeded', '/input/budget/maxSteps')).toBe(true)
  expect(has('grant', 'denied', '/input/nodes/1/capabilityId')).toBe(true)
  expect(has('secret', 'secret-crossing', '/input/edges/0')).toBe(true)
  expect(has('freshness', 'expired', '/input/expiresAt')).toBe(true)
  expect(new Set(reasons.map((reason) => reason.check)).size).toBe(8)
})

it('G4-A02 keeps independent existence, budget, grant and freshness reasons without short-circuit', () => {
  const fixture = g4F0()
  nodeAt(fixture, 0).capabilityId = 'missing'
  nodeAt(fixture, 0).budget = g4Budget(2, 1, 0)
  fixture.input.budget = g4Budget(1, 1, 0)
  fixture.context.grants.pipelineIds = []
  fixture.input.expiresAt = 100
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(findReason(result, 'existence', 'missing-reference', '/input/nodes/0/capabilityId')).toBeDefined()
  expect(findReason(result, 'budget', 'budget-exceeded', '/input/budget/maxSteps')).toBeDefined()
  expect(findReason(result, 'grant', 'denied', '/input/id')).toBeDefined()
  expect(findReason(result, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
})

it('G4-A03 merges the same check/code/path into a single reason', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).budget = g4Budget(2, 10, 1)
  nodeAt(fixture, 1).budget = g4Budget(2, 10, 1)
  fixture.input.budget = g4Budget(3, 20, 2)
  fixture.context.budgetCaps.run = g4Budget(1, 60000, 65536)
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(reasonsAt(result, 'budget', '/input/budget/maxSteps')).toHaveLength(1)
})

it('G4-A04 produces a deep-equal successful result for a legal input across two calls', () => {
  const fixture = g4F0()
  const first = compile(fixture.input, fixture.context)
  const second = compile(fixture.input, fixture.context)
  expect(first.ok).toBe(true)
  expect(first).toStrictEqual(second)
})

it('G4-A04 produces a deep-equal rejected result for an illegal input across two calls', () => {
  const fixture = g4FL()
  nodeAt(fixture, 0).capabilityId = 'missing'
  fixture.input.expiresAt = 100
  const first = compile(fixture.input, fixture.context)
  const second = compile(fixture.input, fixture.context)
  expect(first.ok).toBe(false)
  expect(findReason(first, 'existence', 'missing-reference', '/input/nodes/0/capabilityId')).toBeDefined()
  expect(findReason(first, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
  expect(first).toStrictEqual(second)
})

it('G4-A05 keeps a stable reason array order under ECMAScript comparison when unrelated catalog order changes', () => {
  const error = (fixture: G4PipelineFixture): void => {
    fixture.input.budget = g4Budget(1, 20, 2)
    fixture.input.edges[0]!.window = 33
    fixture.input.expiresAt = 100
  }
  const base = g4FL()
  error(base)
  base.context.catalog.components.push(
    g4Processing('component-x', 'native-x', [], [], g4Budget(128, 60000, 65536), ['finite']),
    g4Processing('component-y', 'native-y', [], [], g4Budget(128, 60000, 65536), ['finite']),
  )
  const first = reasonsOf(compile(base.input, base.context))

  const swapped = g4FL()
  error(swapped)
  swapped.context.catalog.components.push(
    g4Processing('component-x', 'native-x', [], [], g4Budget(128, 60000, 65536), ['finite']),
    g4Processing('component-y', 'native-y', [], [], g4Budget(128, 60000, 65536), ['finite']),
  )
  // Swap only the two unrelated trailing catalog components; referenced indices 0/1 stay put.
  const tail = swapped.context.catalog.components.splice(2, 2).reverse()
  swapped.context.catalog.components.push(...tail)
  const second = reasonsOf(compile(swapped.input, swapped.context))

  expect(first.length).toBeGreaterThan(0)
  expect(findReason(compile(base.input, base.context), 'budget', 'budget-exceeded', '/input/budget/maxSteps')).toBeDefined()
  expect(findReason(compile(base.input, base.context), 'bounds', 'limit-exceeded', '/input/edges/0/window')).toBeDefined()
  expect(findReason(compile(base.input, base.context), 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
  expect(signature(first)).toStrictEqual(signature(second))
  const ordered = [...second].sort((a, b) => {
    return (
      checkRank(a.check) - checkRank(b.check) ||
      compareStrings(a.path, b.path) ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.message, b.message)
    )
  })
  expect(signature(second)).toStrictEqual(signature(ordered))
})

it('G4-A06 returns a result without writing into a deep-frozen legal input/context', () => {
  const fixture = g4F0()
  const inputSnapshot = structuredClone(fixture.input)
  deepFreeze(fixture.input)
  deepFreeze(fixture.context)
  expect(() => compile(fixture.input, fixture.context)).not.toThrow()
  expect(expectOk(fixture).ok).toBe(true)
  expect(fixture.input).toStrictEqual(inputSnapshot)
})

it('G4-A06 returns expected reasons without writing into a deep-frozen illegal-budget FL input/context', () => {
  const fixture = g4FL()
  fixture.input.budget = g4Budget(1, 20, 2)
  const inputSnapshot = structuredClone(fixture.input)
  deepFreeze(fixture.input)
  deepFreeze(fixture.context)
  expect(() => compile(fixture.input, fixture.context)).not.toThrow()
  expectReason(fixture, 'budget', 'budget-exceeded', '/input/budget/maxSteps')
  expect(fixture.input).toStrictEqual(inputSnapshot)
})

it('G4-A07 accepts a correct public export and rejects a deleted one at typing/invalid-export', () => {
  expectOk(g4FE())
  const fixture = g4FE()
  fixture.input.exports = []
  expectReason(fixture, 'typing', 'invalid-export', '/input/portsOut/0')
})

it('G4-A07 rejects a duplicated public export at typing/invalid-export', () => {
  const fixture = g4FE()
  fixture.input.exports.push({ ...fixture.input.exports[0]! })
  expectReason(fixture, 'typing', 'invalid-export', '/input/exports/1')
})

it('G4-A07 rejects an export pointing at the wrong internal endpoint', () => {
  const fixture = g4FE()
  fixture.input.exports[0]!.nodePort = 'missing'
  expectReason(fixture, 'typing', 'invalid-export', '/input/exports/0')
})

it('G4-A08 uses the caller-supplied smaller maxAtomicNodes instead of the default', () => {
  const fixture = g4FL()
  fixture.context.limits.maxAtomicNodes = 1
  expectReason(fixture, 'bounds', 'limit-exceeded', '/input/nodes')
})

it('G4-A09 keeps all eight checks running after a structural node error with independent reasons', () => {
  const fixture = g4F0()
  setField(fixture.input, 'nodes', {})
  fixture.input.budget = g4Budget(129, 1, 0)
  fixture.context.budgetCaps.run = g4Budget(128, 60000, 65536)
  fixture.context.grants.pipelineIds = []
  fixture.input.expiresAt = 100
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(findReason(result, 'bounds', 'invalid-shape', '/input/nodes')).toBeDefined()
  expect(findReason(result, 'budget', 'budget-exceeded', '/input/budget/maxSteps')).toBeDefined()
  expect(findReason(result, 'grant', 'denied', '/input/id')).toBeDefined()
  expect(findReason(result, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
})

const sharesAnyReference = (a: unknown, b: unknown): boolean => {
  // A shared reference means the same object/array identity. Primitive equality is value
  // equality, not sharing: two deep-equal copies always hold === primitives at some leaf,
  // so testing identity first would make 'deep equal' and 'no shared reference' exclusive.
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (a === b) return true
  const recordA = a as Record<string, unknown>
  const recordB = b as Record<string, unknown>
  return Object.keys(recordA).some((key) => sharesAnyReference(recordA[key], recordB[key]))
}

const FORBIDDEN_SUCCESS_KEYS = ['runId', 'sessionId', 'flatNodes', 'executionOrder', 'activities', 'receipt', 'cas', 'revision']

it('G4-A10 returns a deep, independent, frozen copy without runtime-state fields', () => {
  for (const fixture of [g4F0(), g4FE()]) {
    const result = compile(fixture.input, fixture.context)
    expectEightChecks(result)
    if (!result.ok) throw new Error('expected ok result')
    expect(result.input).toStrictEqual(fixture.input)
    expect(result.input).not.toBe(fixture.input)
    expect(sharesAnyReference(result.input, fixture.input)).toBe(false)
    expect(allFrozen(result.input)).toBe(true)
    expect(Object.isFrozen(fixture.input)).toBe(false)
    // A mutation of the returned copy never reaches the caller's input.
    const copyNodes = (result.input as { nodes: readonly unknown[] }).nodes
    expect(Object.isFrozen(copyNodes)).toBe(true)
    expect(result.grantRevision).toBe(1)
    for (const key of FORBIDDEN_SUCCESS_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(result, key)).toBe(false)
    }
  }
})

/* =============================================================================
 * R2 additions (requirements SHA 2658875b / plan 263b9f43 / validation f709237e):
 * source existence/ambiguity/grant for ingress + input-channel component, declared
 * freshness for Binding/Ingress/Component/Source, the no-fake-derivation combined
 * case, and eventType (source/edge/binding, input-channel source output, own event
 * type, shape/Id bounds, node<->component mirror). Every rejection asserts the exact
 * check/code/path; each factory call builds fresh data so no fixture is shared.
 * ============================================================================= */

/* E05/E06/E07/E08: source existence and ambiguity for ingress and input-channel component. */
it('G4-E05 rejects an unresolved SourceIngress sourceId at existence/missing-reference', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).sourceId = 'missing-source'
  const path = '/input/sourceIngresses/0/sourceId'
  const result = expectReason(fixture, 'existence', 'missing-reference', path)
  // A missing source is reported by existence only; no derived grant/typing/secret/freshness reason.
  expect(reasonsAt(result, 'grant', path)).toHaveLength(0)
  expect(reasonsAt(result, 'typing', path)).toHaveLength(0)
  expect(reasonsAt(result, 'secret', path)).toHaveLength(0)
  expect(reasonsAt(result, 'freshness', path)).toHaveLength(0)
})

it('G4-E06 rejects an unresolved input-channel component sourceId at existence/missing-reference', () => {
  const fixture = g4FI()
  ;(componentAt(fixture, 0) as DeepMutable<InputComponentDecl>).sourceId = 'missing-source'
  const path = '/context/catalog/components/0/sourceId'
  const result = expectReason(fixture, 'existence', 'missing-reference', path)
  // A missing source is reported by existence only; no derived grant/typing/secret/freshness reason.
  expect(reasonsAt(result, 'grant', path)).toHaveLength(0)
  expect(reasonsAt(result, 'typing', path)).toHaveLength(0)
  expect(reasonsAt(result, 'secret', path)).toHaveLength(0)
  expect(reasonsAt(result, 'freshness', path)).toHaveLength(0)
})

it('G4-E07 rejects a SourceIngress sourceId that matches more than one SourceDecl at existence/ambiguous-reference', () => {
  const fixture = g4FN()
  fixture.context.catalog.sources.push(g4SourceA())
  expectReason(fixture, 'existence', 'ambiguous-reference', '/input/sourceIngresses/0/sourceId')
})

it('G4-E08 rejects an input-channel component sourceId that matches more than one SourceDecl at existence/ambiguous-reference', () => {
  const fixture = g4FI()
  fixture.context.catalog.sources.push(g4SourceA())
  expectReason(fixture, 'existence', 'ambiguous-reference', '/context/catalog/components/0/sourceId')
})

it('G4-E08 does not take the first SourceDecl when an input-channel component sourceId is ambiguous', () => {
  const fixture = g4FI()
  fixture.context.catalog.sources.push(g4SourceA())
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  const path = '/context/catalog/components/0/sourceId'
  expect(findReason(result, 'existence', 'ambiguous-reference', path)).toBeDefined()
  expect(findReason(result, 'existence', 'missing-reference', path)).toBeUndefined()
  // A non-unique source must not drive grant/typing/secret/freshness derivation at the reference path.
  expect(reasonsAt(result, 'grant', path)).toHaveLength(0)
  expect(reasonsAt(result, 'typing', path)).toHaveLength(0)
  expect(reasonsAt(result, 'secret', path)).toHaveLength(0)
  expect(reasonsAt(result, 'freshness', path)).toHaveLength(0)
})
it('G4-E07 does not take the first SourceDecl when an ingress sourceId is ambiguous', () => {
  const fixture = g4FN()
  fixture.context.catalog.sources.push(g4SourceA())
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  const path = '/input/sourceIngresses/0/sourceId'
  expect(findReason(result, 'existence', 'ambiguous-reference', path)).toBeDefined()
  // Not fabricated as an absent-source reference.
  expect(findReason(result, 'existence', 'missing-reference', path)).toBeUndefined()
  // A non-unique source must not drive grant/typing/secret/freshness derivation at the reference path.
  expect(reasonsAt(result, 'grant', path)).toHaveLength(0)
  expect(reasonsAt(result, 'typing', path)).toHaveLength(0)
  expect(reasonsAt(result, 'secret', path)).toHaveLength(0)
  expect(reasonsAt(result, 'freshness', path)).toHaveLength(0)
})

/* G04/G05: source grant for ingress and input-channel component. */
it('G4-G04 rejects an ungranted SourceIngress source at grant/denied', () => {
  const fixture = g4FN()
  fixture.context.grants.sourceIds = []
  expectReason(fixture, 'grant', 'denied', '/input/sourceIngresses/0/sourceId')
})

it('G4-G05 rejects an ungranted input-channel component source at grant/denied', () => {
  const fixture = g4FI()
  fixture.context.grants.sourceIds = []
  expectReason(fixture, 'grant', 'denied', '/context/catalog/components/0/sourceId')
})

/* F04-F07: declared freshness for Binding, SourceIngress, referenced Component, referenced Source. */
it('G4-F04 rejects an expired Binding expiresAt at freshness/expired', () => {
  const fixture = g4FN()
  bindingAt(fixture, 0).expiresAt = 50
  expectReason(fixture, 'freshness', 'expired', '/input/bindings/0/expiresAt')
})

it('G4-F05 rejects an expired SourceIngress expiresAt at freshness/expired', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).expiresAt = 50
  expectReason(fixture, 'freshness', 'expired', '/input/sourceIngresses/0/expiresAt')
})

it('G4-F06 rejects an expired referenced component expiresAt at freshness/expired', () => {
  const fixture = g4FI()
  ;(componentAt(fixture, 0) as DeepMutable<InputComponentDecl>).expiresAt = 50
  expectReason(fixture, 'freshness', 'expired', '/context/catalog/components/0/expiresAt')
})

it('G4-F07 rejects an expired source referenced through an ingress at freshness/expired', () => {
  const fixture = g4FN()
  fixture.context.catalog.sources[0]!.expiresAt = 50
  expectReason(fixture, 'freshness', 'expired', '/context/catalog/sources/0/expiresAt')
})

it('G4-F07 rejects an expired source referenced through a source binding at freshness/expired', () => {
  const fixture = g4FS()
  fixture.context.catalog.sources[0]!.expiresAt = 50
  expectReason(fixture, 'freshness', 'expired', '/context/catalog/sources/0/expiresAt')
})

/* X01: a missing source reference yields only existence, while independent grant/freshness still collect. */
it('G4-X01 reports the missing ingress source, an independent capability grant and root expiry together without fabricated derivation', () => {
  const fixture = g4FN()
  ingressAt(fixture, 0).sourceId = 'missing-source'
  fixture.context.grants.capabilityRefs = [{ id: 'native-a', version: 'v1' }]
  fixture.input.expiresAt = 100
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(findReason(result, 'existence', 'missing-reference', '/input/sourceIngresses/0/sourceId')).toBeDefined()
  expect(findReason(result, 'grant', 'denied', '/context/catalog/pipelines/1/nodes/0/capabilityId')).toBeDefined()
  expect(findReason(result, 'freshness', 'expired', '/input/expiresAt')).toBeDefined()
  // The absent source must not manufacture a grant reason at the source reference path.
  expect(reasonsAt(result, 'grant', '/input/sourceIngresses/0/sourceId')).toHaveLength(0)
  // No fabricated typing/secret reason is keyed to the source reference path.
  expect(reasonsAt(result, 'typing', '/input/sourceIngresses/0/sourceId')).toHaveLength(0)
  expect(reasonsAt(result, 'secret', '/input/sourceIngresses/0/sourceId')).toHaveLength(0)
})

/* Y06/Y07: SourceDecl.eventType vs the connected input port (SourceBinding and SourceIngress). */
it('G4-Y06 rejects a SourceBinding source eventType that differs from its input port at typing/incompatible-schema', () => {
  const fixture = g4FS()
  fixture.context.catalog.sources[0]!.eventType = 'evt-other'
  expectReason(fixture, 'typing', 'incompatible-schema', '/input/nodes/0/inputs/0/eventType')
})

it('G4-Y07 rejects a SourceIngress source eventType that differs from the target pipeline portsIn at typing/incompatible-schema', () => {
  const fixture = g4FN()
  fixture.context.catalog.sources[0]!.eventType = 'evt-other'
  expectReason(fixture, 'typing', 'incompatible-schema', '/context/catalog/pipelines/0/portsIn/0/eventType')
})

/* Y08: data Edge two-end eventType and Network Binding two-end eventType. */
it('G4-Y08 rejects a data Edge whose two port eventTypes differ at typing/incompatible-schema', () => {
  const fixture = g4FL()
  const consumer = nodeAt(fixture, 1)
  consumer.inputs[0]!.eventType = 'evt-other'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.eventType = 'evt-other'
  expectReason(fixture, 'typing', 'incompatible-schema', '/input/nodes/1/inputs/0/eventType')
})

it('G4-Y08 rejects a Network Binding whose to-instance portsIn eventType differs from the from side at typing/incompatible-schema', () => {
  const fixture = g4FN()
  // pipe-b's public input carries the changed event type; pipe-a's output stays 'evt'.
  ;(fixture.context.catalog.pipelines[1]!.portsIn[0] as DeepMutable<InputPort>).eventType = 'evt-other'
  ;(fixture.context.catalog.pipelines[1]!.nodes[0]!.inputs[0] as DeepMutable<InputPort>).eventType = 'evt-other'
  ;(componentAt(fixture, 1) as DeepMutable<ProcessingComponentDecl>).inputs[0]!.eventType = 'evt-other'
  expectReason(fixture, 'typing', 'incompatible-schema', '/context/catalog/pipelines/1/portsIn/0/eventType')
})

/* Y09: an input-channel component must declare the source eventType on at least one output. */
it('G4-Y09 rejects an input-channel component with no output declaring the source eventType at typing/incompatible-schema', () => {
  const fixture = g4FI()
  const component = componentAt(fixture, 0) as DeepMutable<InputComponentDecl>
  component.outputs[0]!.eventType = 'evt-progress'
  nodeAt(fixture, 0).outputs[0]!.eventType = 'evt-progress'
  expectReason(fixture, 'typing', 'incompatible-schema', '/context/catalog/components/0/outputs')
})

/* Y10: an own output with a different eventType is legal and does not inherit the source contract. */
it('G4-Y10 accepts an input-channel component with an own non-source eventType output that does not inherit the source schema/classification', () => {
  const fixture = g4FI()
  const component = componentAt(fixture, 0) as DeepMutable<InputComponentDecl>
  const node = nodeAt(fixture, 0)
  const ownOutput: DeepMutable<OutputPort> = {
    name: 'out-progress',
    direction: 'out',
    eventType: 'evt-progress',
    // Deliberately different schema/classification/payload than the source: an own eventType output must not be forced to match the source.
    schema: { type: 'string', maxLength: 8 },
    classification: 'fixture-b',
    maxPayloadBytes: 64,
  }
  component.outputs.push({ ...ownOutput })
  const nodeOwn = { ...ownOutput } as DeepMutable<OutputPort>
  node.outputs.push(nodeOwn)
  component.classifications = ['fixture-a', 'fixture-b']
  expectOk(fixture)
})

/** F0 plus one legal mirrored `out` on node and component (classificationId synced) for the eventType mirror/bounds probes. */
const g4F0WithMirroredOut = (): G4PipelineFixture => {
  const fixture = g4F0()
  const component = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  const port: DeepMutable<OutputPort> = { name: 'out', direction: 'out', eventType: 'evt', schema: g4SchemaO(), classification: 'fixture-a', maxPayloadBytes: 128 }
  nodeAt(fixture, 0).outputs.push({ ...port })
  component.outputs.push({ ...port })
  component.classifications = ['fixture-a']
  fixture.context.classificationIds = ['fixture-a']
  return fixture
}
/* Y11: eventType shape/Id bounds for SourceDecl and for a port (both sides set invalid so the mirror never fires). */
it('G4-Y11 rejects a missing SourceDecl eventType at bounds/invalid-shape on the source path', () => {
  const fixture = g4FS()
  deleteField(fixture.context.catalog.sources[0], 'eventType')
  expectReason(fixture, 'bounds', 'invalid-shape', '/context/catalog/sources/0/eventType')
})

it('G4-Y11 rejects a non-string SourceDecl eventType at bounds/invalid-shape on the source path', () => {
  const fixture = g4FS()
  setField(fixture.context.catalog.sources[0], 'eventType', 42)
  expectReason(fixture, 'bounds', 'invalid-shape', '/context/catalog/sources/0/eventType')
})

it('G4-Y11 rejects an empty SourceDecl eventType at bounds/invalid-value on the source path', () => {
  const fixture = g4FS()
  fixture.context.catalog.sources[0]!.eventType = ''
  expectReason(fixture, 'bounds', 'invalid-value', '/context/catalog/sources/0/eventType')
})

it('G4-Y11 rejects an illegal-Id SourceDecl eventType at bounds/invalid-value on the source path', () => {
  const fixture = g4FS()
  fixture.context.catalog.sources[0]!.eventType = 'bad eventType!'
  expectReason(fixture, 'bounds', 'invalid-value', '/context/catalog/sources/0/eventType')
})

it('G4-Y11 rejects a missing node-port eventType at bounds/invalid-shape while the mirror stays identical', () => {
  const fixture = g4F0WithMirroredOut()
  const component = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  deleteField(nodeAt(fixture, 0).outputs[0], 'eventType')
  deleteField(component.outputs[0], 'eventType')
  const result = expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes/0/outputs/0/eventType')
  expect(findReason(result, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/eventType')).toBeUndefined()
})

it('G4-Y11 rejects an illegal-Id node-port eventType at bounds/invalid-value while the mirror stays identical', () => {
  const fixture = g4F0WithMirroredOut()
  const component = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  nodeAt(fixture, 0).outputs[0]!.eventType = 'bad!'
  component.outputs[0]!.eventType = 'bad!'
  const result = expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/outputs/0/eventType')
  expect(findReason(result, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/eventType')).toBeUndefined()
})

it('G4-Y11 rejects a non-string node-port eventType at bounds/invalid-shape while the mirror stays identical', () => {
  const fixture = g4F0WithMirroredOut()
  const component = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  setField(nodeAt(fixture, 0).outputs[0], 'eventType', 42)
  setField(component.outputs[0], 'eventType', 42)
  const result = expectReason(fixture, 'bounds', 'invalid-shape', '/input/nodes/0/outputs/0/eventType')
  expect(findReason(result, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/eventType')).toBeUndefined()
})

it('G4-Y11 rejects an empty node-port eventType at bounds/invalid-value while the mirror stays identical', () => {
  const fixture = g4F0WithMirroredOut()
  const component = componentAt(fixture, 0) as DeepMutable<ProcessingComponentDecl>
  nodeAt(fixture, 0).outputs[0]!.eventType = ''
  component.outputs[0]!.eventType = ''
  const result = expectReason(fixture, 'bounds', 'invalid-value', '/input/nodes/0/outputs/0/eventType')
  expect(findReason(result, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/eventType')).toBeUndefined()
})

/* Y12: node<->component mirror eventType mismatch (both legal) is a typing reason at the node port. */
it('G4-Y12 rejects a node-port eventType that differs from the component mirror at typing/incompatible-schema', () => {
  const fixture = g4F0WithMirroredOut()
  // Only the node side changes to another legal Id; the component stays 'evt'.
  nodeAt(fixture, 0).outputs[0]!.eventType = 'evt-mirror'
  expectReason(fixture, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/0/eventType')
})