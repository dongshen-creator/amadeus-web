/* Problem-agnostic dynamic assembler tests: dual-goal selection, compile gate, determinism, and grant rejection. */
import { expect, it } from 'vitest'
import type {
  CompileContext,
  ComponentDecl,
  InputPort,
  OutputPort,
  Schema,
  SourceDecl,
} from '../../src/orchestration/index.ts'
import { ORCHESTRATION_DEFAULT_LIMITS, assemblePipeline } from '../../src/orchestration/index.ts'

const textSchema: Schema = { type: 'string', maxLength: 256 }

const inPort = (name: string, eventType: string): InputPort => ({
  direction: 'in',
  name,
  eventType,
  schema: textSchema,
  maxPayloadBytes: 512,
  classification: 'local-text',
  required: true,
  purpose: 'consume',
})

const outPort = (name: string, eventType: string): OutputPort => ({
  direction: 'out',
  name,
  eventType,
  schema: textSchema,
  maxPayloadBytes: 512,
  classification: 'local-text',
})

const makeCatalogContext = (grantAll = true): CompileContext => {
  const source: SourceDecl = {
    sourceId: 'src.local-text',
    version: '1.0.0',
    eventType: 'evt.text.raw',
    schema: textSchema,
    classification: 'local-text',
    maxPayloadBytes: 512,
    expiresAt: 10_000,
    delivery: { kind: 'event' },
  }
  const components: ComponentDecl[] = [
    {
      category: 'input-channel',
      componentId: 'comp.text-in',
      version: '1.0.0',
      capabilityId: 'cap.text.in',
      sourceId: 'src.local-text',
      classifications: ['local-text'],
      inputs: [],
      outputs: [outPort('raw', 'evt.text.raw')],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: 10_000,
    },
    {
      category: 'processing',
      componentId: 'comp.counter',
      version: '1.0.0',
      capabilityId: 'cap.text.count',
      execution: 'native',
      classifications: ['local-text'],
      inputs: [inPort('in', 'evt.text.raw')],
      outputs: [outPort('out', 'evt.text.counted')],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: 10_000,
    },
    {
      category: 'processing',
      componentId: 'comp.dedup',
      version: '1.0.0',
      capabilityId: 'cap.text.dedup',
      execution: 'native',
      classifications: ['local-text'],
      inputs: [inPort('in', 'evt.text.raw')],
      outputs: [outPort('out', 'evt.text.deduped')],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: 10_000,
    },
    {
      category: 'output-channel',
      componentId: 'comp.reply-counted',
      version: '1.0.0',
      capabilityId: 'cap.reply.counted',
      audienceScope: 'local-session',
      classifications: ['local-text'],
      inputs: [inPort('in', 'evt.text.counted')],
      outputs: [],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: 10_000,
    },
    {
      category: 'output-channel',
      componentId: 'comp.reply-deduped',
      version: '1.0.0',
      capabilityId: 'cap.reply.deduped',
      audienceScope: 'local-session',
      classifications: ['local-text'],
      inputs: [inPort('in', 'evt.text.deduped')],
      outputs: [],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: 10_000,
    },
  ]

  return {
    nowMs: 100,
    expectedGrantRevision: 1,
    grants: {
      principalId: 'user-1',
      revision: 1,
      expiresAt: 10_000,
      capabilityRefs: grantAll
        ? components.map((c) => ({ id: c.capabilityId, version: c.version }))
        : [{ id: 'cap.text.in', version: '1.0.0' }],
      sourceIds: ['src.local-text'],
      pipelineIds: ['pipe.goal-count', 'pipe.goal-dedup'],
      networkIds: [],
      outputScopes: ['local-session'],
    },
    baseline: { kind: 'pipeline', id: 'pipe.goal-count', version: null, revision: 0 },
    catalog: { components, pipelines: [], sources: [source] },
    classificationIds: ['local-text'],
    limits: ORCHESTRATION_DEFAULT_LIMITS,
    budgetCaps: {
      run: { maxSteps: 32, maxWallMs: 30_000, maxTokens: 4096 },
      lineage: { maxSteps: 128, maxWallMs: 60_000, maxTokens: 16384, maxDepth: 8, maxRuns: 32, maxExternalJobs: 4 },
      network: { maxSteps: 256, maxWallMs: 120_000, maxTokens: 32768, maxActiveRuns: 32, maxActiveLineages: 32, maxExternalJobs: 4 },
    },
  }
}

it('A01 dynamically selects different processing graphs for two goals over the same catalog and passes eight-check compile', () => {
  const ctxCount = makeCatalogContext(true)
  const r1 = assemblePipeline(
    {
      goalId: 'g-count',
      targetPipelineId: 'pipe.goal-count',
      targetVersion: '1.0.0',
      requiredInputEventType: 'evt.text.raw',
      requiredOutputEventType: 'evt.text.counted',
      requiredOutputScope: 'local-session',
      createdBy: 'model',
    },
    ctxCount,
  )
  expect(r1.ok).toBe(true)
  if (!r1.ok) return
  expect(r1.selectedCapabilities).toEqual(['cap.text.in', 'cap.text.count', 'cap.reply.counted'])
  expect(r1.compiled.ok).toBe(true)

  /* Replaying identical frozen snapshot yields identical topology. */
  const r1Replay = assemblePipeline(
    {
      goalId: 'g-count',
      targetPipelineId: 'pipe.goal-count',
      targetVersion: '1.0.0',
      requiredInputEventType: 'evt.text.raw',
      requiredOutputEventType: 'evt.text.counted',
      requiredOutputScope: 'local-session',
      createdBy: 'model',
    },
    ctxCount,
  )
  expect(r1Replay.ok).toBe(true)
  if (r1Replay.ok) expect(r1Replay.pipeline).toEqual(r1.pipeline)

  const ctxDedup = { ...makeCatalogContext(true), baseline: { kind: 'pipeline' as const, id: 'pipe.goal-dedup', version: null, revision: 0 } }
  const r2 = assemblePipeline(
    {
      goalId: 'g-dedup',
      targetPipelineId: 'pipe.goal-dedup',
      targetVersion: '1.0.0',
      requiredInputEventType: 'evt.text.raw',
      requiredOutputEventType: 'evt.text.deduped',
      requiredOutputScope: 'local-session',
      createdBy: 'model',
    },
    ctxDedup,
  )
  expect(r2.ok).toBe(true)
  if (!r2.ok) return
  expect(r2.selectedCapabilities).toEqual(['cap.text.in', 'cap.text.dedup', 'cap.reply.deduped'])
})

it('A02 refuses unknown or ungranted capabilities cleanly without side effects', () => {
  const ctxNoGrant = makeCatalogContext(false)
  const denied = assemblePipeline(
    {
      goalId: 'g-denied',
      targetPipelineId: 'pipe.goal-count',
      targetVersion: '1.0.0',
      requiredInputEventType: 'evt.text.raw',
      requiredOutputEventType: 'evt.text.counted',
      requiredOutputScope: 'local-session',
      createdBy: 'model',
    },
    ctxNoGrant,
  )
  expect(denied.ok).toBe(false)

  const missing = assemblePipeline(
    {
      goalId: 'g-missing',
      targetPipelineId: 'pipe.goal-count',
      targetVersion: '1.0.0',
      requiredCapabilities: ['cap.nonexistent'],
      createdBy: 'model',
    },
    makeCatalogContext(true),
  )
  expect(missing.ok).toBe(false)
})
