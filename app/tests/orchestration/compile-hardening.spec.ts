/* Step 0 adversarial compile-guard tests covering the 12 S1-08 conformance gaps. */
import { expect, it } from 'vitest'
import type {
  CompileContext,
  CompileResult,
  OutputComponentDecl,
  RejectReason,
  SourceDecl,
} from '../../src/orchestration/index.ts'
import { CHECK_ORDER, compile } from '../../src/orchestration/index.ts'
import {
  g4AtomicNode,
  g4Budget,
  g4Control,
  g4F0,
  g4FL,
  g4FN,
  g4FS,
  g4OutputPort,
  g4SchemaO,
  type DeepMutable,
} from './fixtures.ts'

const reasonsOf = (result: CompileResult): readonly RejectReason[] => (result.ok ? [] : result.reasons)

const expectEightChecks = (result: CompileResult): void => {
  expect([...result.checksRun]).toEqual([...CHECK_ORDER])
}

const expectRejected = (
  input: unknown,
  context: CompileContext,
  check: string,
  code: string,
  path: string,
): CompileResult => {
  const result = compile(input, context)
  expectEightChecks(result)
  expect(result.ok).toBe(false)
  const hit = reasonsOf(result).find((r) => r.check === check && r.code === code && r.path === path)
  expect(hit, `${check}/${code} @ ${path} in ${JSON.stringify(reasonsOf(result))}`).toBeDefined()
  return result
}

/* 1. Unreferenced output-channel must not fail grant; referenced one must. */
it('H01 ignores an unreferenced output-channel whose audienceScope is not granted', () => {
  const fixture = g4FL()
  const unreferencedOutput: DeepMutable<OutputComponentDecl> = {
    componentId: 'unused-output',
    version: 'v1',
    capabilityId: 'output-unused',
    classifications: [],
    inputs: [],
    outputs: [],
    activations: ['finite'],
    control: g4Control(),
    budget: g4Budget(128, 60000, 65536),
    expiresAt: 1000,
    category: 'output-channel',
    audienceScope: 'ungranted-scope',
  }
  fixture.context.catalog.components.push(unreferencedOutput)
  fixture.context.grants.outputScopes = []
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(result.ok).toBe(true)
})

/* 2. Dangling edge references (missing nodeId and missing port). */
it('H02 rejects a pipeline edge referencing missing nodes at existence/missing-reference', () => {
  const fixture = g4FL()
  fixture.input.edges.push({
    relation: 'data',
    from: { nodeId: 'ghost-from', port: 'out' },
    to: { nodeId: 'ghost-to', port: 'in' },
    window: 1,
  })
  const result = expectRejected(fixture.input, fixture.context, 'existence', 'missing-reference', '/input/edges/1/from/nodeId')
  expect(reasonsOf(result).some((r) => r.check === 'existence' && r.code === 'missing-reference' && r.path === '/input/edges/1/to/nodeId')).toBe(true)
})

it('H02 rejects a pipeline edge referencing missing ports on existing nodes', () => {
  const fixture = g4FL()
  fixture.input.edges.push({
    relation: 'data',
    from: { nodeId: 'n1', port: 'no-such-out' },
    to: { nodeId: 'n2', port: 'no-such-in' },
    window: 1,
  })
  const result = expectRejected(fixture.input, fixture.context, 'existence', 'missing-reference', '/input/edges/1/from/port')
  expect(reasonsOf(result).some((r) => r.check === 'existence' && r.code === 'missing-reference' && r.path === '/input/edges/1/to/port')).toBe(true)
})

/* 3. Dangling port references on sourceBinding, network bindings, and sourceIngresses. */
it('H03 rejects a node sourceBinding pointing to a missing input port', () => {
  const fixture = g4FS()
  fixture.input.nodes[0]!.sourceBinding!.port = 'missing-port'
  expectRejected(fixture.input, fixture.context, 'existence', 'missing-reference', '/input/nodes/0/sourceBinding/port')
})

it('H03 rejects a network binding pointing to missing public ports on valid instances', () => {
  const fixture = g4FN()
  fixture.input.bindings[0]!.from.port = 'missing-out'
  fixture.input.bindings[0]!.to.port = 'missing-in'
  const result = expectRejected(fixture.input, fixture.context, 'existence', 'missing-reference', '/input/bindings/0/from/port')
  expect(reasonsOf(result).some((r) => r.check === 'existence' && r.code === 'missing-reference' && r.path === '/input/bindings/0/to/port')).toBe(true)
})

it('H03 rejects a network sourceIngress pointing to a missing public input port', () => {
  const fixture = g4FN()
  fixture.input.sourceIngresses[0]!.to.port = 'missing-in'
  expectRejected(fixture.input, fixture.context, 'existence', 'missing-reference', '/input/sourceIngresses/0/to/port')
})

/* 4. Node-component port mirror completeness (no invented or omitted ports, required/purpose intact). */
it('H04 rejects a node that invents an extra port absent from its component declaration', () => {
  const fixture = g4FL()
  fixture.input.nodes[0]!.outputs.push({
    ...g4OutputPort(),
    name: 'invented-out',
  })
  expectRejected(fixture.input, fixture.context, 'typing', 'incompatible-schema', '/input/nodes/0/outputs/1/name')
})

it('H04 rejects a node that omits a port declared by its component', () => {
  const fixture = g4FL()
  fixture.input.nodes[1]!.outputs = []
  expectRejected(fixture.input, fixture.context, 'typing', 'incompatible-schema', '/input/nodes/1/outputs')
})

it('H04 rejects a node input port whose required or purpose diverges from its component mirror', () => {
  const fixture = g4FL()
  fixture.input.nodes[1]!.inputs[0]!.required = false
  fixture.input.nodes[1]!.inputs[0]!.purpose = 'observe'
  const result = expectRejected(fixture.input, fixture.context, 'typing', 'incompatible-schema', '/input/nodes/1/inputs/0/required')
  expect(reasonsOf(result).some((r) => r.check === 'typing' && r.code === 'incompatible-schema' && r.path === '/input/nodes/1/inputs/0/purpose')).toBe(true)
})

/* 5. limits.maxFanOut enforced on both pipeline nodes and network instances. */
it('H05 rejects a pipeline node whose outgoing edges exceed limits.maxFanOut', () => {
  const fixture = g4FL()
  fixture.context.limits.maxFanOut = 1
  const n3 = g4AtomicNode('n3', 'native-b', fixture.input.nodes[1]!.inputs.map((p) => ({ ...p })), fixture.input.nodes[1]!.outputs.map((p) => ({ ...p })), g4Budget(1, 10, 1))
  fixture.input.nodes.push(n3)
  fixture.input.edges.push({
    relation: 'data',
    from: { nodeId: 'n1', port: 'out' },
    to: { nodeId: 'n3', port: 'in' },
    window: 1,
  })
  fixture.input.budget = g4Budget(3, 30, 3)
  expectRejected(fixture.input, fixture.context, 'bounds', 'limit-exceeded', '/input/nodes/0')
})

it('H05 rejects a network instance whose outgoing bindings exceed limits.maxFanOut', () => {
  const fixture = g4FN()
  fixture.context.limits.maxFanOut = 1
  fixture.input.bindings.push({
    ...fixture.input.bindings[0]!,
    bindingId: 'b1',
    from: { instanceId: 'A', port: 'out' },
    to: { instanceId: 'A', port: 'in' },
    lineageBudget: { ...fixture.input.bindings[0]!.lineageBudget },
  })
  expectRejected(fixture.input, fixture.context, 'bounds', 'limit-exceeded', '/input/instances/0')
})

/* 6. Required node input must have a producer. */
it('H06 rejects a required node input with zero producers at topology/missing-reference', () => {
  const fixture = g4FL()
  fixture.input.edges = []
  expectRejected(fixture.input, fixture.context, 'topology', 'missing-reference', '/input/nodes/1/inputs/0')
})

/* 7. Activation, sourceBinding bounds, retry bounds, and polling source delivery bounds. */
it('H07 rejects a finite node with a sourceBinding, negative ttlMs, and invalid mode', () => {
  const fixture = g4FS()
  fixture.input.nodes[0]!.activation = 'finite'
  fixture.input.nodes[0]!.sourceBinding!.ttlMs = -10
  Reflect.set(fixture.input.nodes[0]!.sourceBinding as object, 'mode', 'bogus')
  const result = expectRejected(fixture.input, fixture.context, 'bounds', 'invalid-value', '/input/nodes/0/sourceBinding')
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/nodes/0/sourceBinding/ttlMs')).toBe(true)
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/nodes/0/sourceBinding/mode')).toBe(true)
})

it('H07 rejects an activation not supported by the component declaration', () => {
  const fixture = g4F0()
  fixture.input.nodes[0]!.activation = 'event-driven'
  expectRejected(fixture.input, fixture.context, 'bounds', 'invalid-value', '/input/nodes/0/activation')
})

it('H07 rejects invalid retry policy fields and polling source missing intervalMs/durationMs', () => {
  const fixture = g4FS()
  fixture.input.nodes[0]!.retry = { maxAttempts: 0, backoffMs: -1 }
  const source = fixture.context.catalog.sources[0] as DeepMutable<SourceDecl>
  Reflect.set(source as object, 'delivery', { kind: 'polling' })
  const result = expectRejected(fixture.input, fixture.context, 'bounds', 'invalid-value', '/input/nodes/0/retry/maxAttempts')
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/nodes/0/retry/backoffMs')).toBe(true)
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-shape' && r.path === '/context/catalog/sources/0/delivery/intervalMs')).toBe(true)
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-shape' && r.path === '/context/catalog/sources/0/delivery/durationMs')).toBe(true)
})

/* 8. Network binding purpose, maxDepth >= 1, and dedupKey structural + schema checks. */
it('H08 rejects a network binding with mismatched purpose, maxDepth=0, and empty dedupKey', () => {
  const fixture = g4FN()
  fixture.input.bindings[0]!.purpose = 'observe'
  fixture.input.bindings[0]!.lineageBudget.maxDepth = 0
  fixture.input.bindings[0]!.dedupKey = []
  const result = expectRejected(fixture.input, fixture.context, 'typing', 'incompatible-schema', '/input/bindings/0/purpose')
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/bindings/0/lineageBudget/maxDepth')).toBe(true)
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/bindings/0/dedupKey')).toBe(true)
})

it('H08 rejects a dedupKey path that traverses a non-required or non-scalar field', () => {
  const fixture = g4FN()
  const schema = g4SchemaO()
  if (schema.type === 'object') {
    schema.required = ['status']
  }
  fixture.context.catalog.pipelines[0]!.portsOut[0]!.schema = schema
  fixture.context.catalog.pipelines[0]!.nodes[0]!.outputs[0]!.schema = structuredClone(schema)
  fixture.context.catalog.components[0]!.outputs[0]!.schema = structuredClone(schema)
  fixture.input.bindings[0]!.dedupKey = [['eventId']]
  expectRejected(fixture.input, fixture.context, 'typing', 'incompatible-schema', '/input/bindings/0/dedupKey')
})

/* 9. baseline kind/id matching and revision=0 <=> version=null. */
it('H09 rejects baseline.kind, baseline.id, and baseline revision=0 with non-null version', () => {
  const fixture = g4F0()
  fixture.context.baseline = { kind: 'network', id: 'other-pipe', version: 'v0', revision: 0 }
  const result = expectRejected(fixture.input, fixture.context, 'freshness', 'revision-mismatch', '/context/baseline/kind')
  expect(reasonsOf(result).some((r) => r.check === 'freshness' && r.code === 'revision-mismatch' && r.path === '/context/baseline/id')).toBe(true)
  expect(reasonsOf(result).some((r) => r.check === 'freshness' && r.code === 'revision-mismatch' && r.path === '/context/baseline/version')).toBe(true)
})

/* 10. Duplicate classificationIds in context. */
it('H10 rejects duplicate entries in context.classificationIds at existence/duplicate-id', () => {
  const fixture = g4FL()
  fixture.context.classificationIds = ['fixture-a', 'fixture-a', 'fixture-b']
  expectRejected(fixture.input, fixture.context, 'existence', 'duplicate-id', '/context/classificationIds/1')
})

/* 11. Root id/version syntax (ban latest & illegal chars) and MatchExpr literal bounds. */
it('H11 rejects root version="latest" and illegal root id characters', () => {
  const fixture = g4F0()
  fixture.input.id = 'bad/id~1'
  fixture.input.version = 'latest'
  fixture.context.grants.pipelineIds.push('bad/id~1')
  fixture.context.baseline.id = 'bad/id~1'
  const result = expectRejected(fixture.input, fixture.context, 'bounds', 'invalid-value', '/input/id')
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-value' && r.path === '/input/version')).toBe(true)
})

it('H11 rejects a MatchExpr string literal exceeding the target field maxLength', () => {
  const fixture = g4FN()
  fixture.input.bindings[0]!.match = { op: 'eq', path: ['eventId'], value: 'x'.repeat(64) }
  expectRejected(fixture.input, fixture.context, 'typing', 'invalid-match', '/input/bindings/0/match')
})

/* 12. Cyclic untrusted input must return ok:false instead of throwing RangeError. */
it('H12 rejects a cyclic input object cleanly without throwing', () => {
  const fixture = g4F0()
  Reflect.set(fixture.input as object, 'selfCycle', fixture.input)
  const result = compile(fixture.input, fixture.context)
  expectEightChecks(result)
  expect(result.ok).toBe(false)
  expect(reasonsOf(result).some((r) => r.check === 'bounds' && r.code === 'invalid-shape')).toBe(true)
})
