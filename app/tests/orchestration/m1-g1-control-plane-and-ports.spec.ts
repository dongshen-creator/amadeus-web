/* M1-G1 Adversarial TDD Suite: Component 3-port policy modulation, ControlPlanePlanner (MCP vs Topology), real drain (no fake quiescent), zero business-keyword regex, single core factory, and audience trust-tier isolation. */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import { compile } from '../../src/orchestration/compile.ts'
import { createTopologyRuntime } from '../../src/orchestration/topology-runtime.ts'
import { createSituationalTopologyController } from '../../src/orchestration/self-pipeline.ts'
import * as routeGate from '../../src/orchestration/route-gate.ts'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createDshWorkBridge } from '../../src/orchestration/dsh-work-bridge.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from '../../src/orchestration/limits.ts'
import type {
  CompileContext,
  ComponentDecl,
  GrantSnapshot,
  JsonValue,
  PipelineIR,
  Schema,
  SourceDecl,
} from '../../src/orchestration/ir.ts'

const NOW = 1_800_000_000_000
const FUTURE = NOW + 3_600_000

const BOARD_STATE_SCHEMA: Schema = {
  type: 'object',
  properties: {
    board: { type: 'string', maxLength: 256 },
    moveNumber: { type: 'integer', minimum: 1 },
  },
  required: ['board', 'moveNumber'],
  additionalProperties: false,
}

const MOVE_SCHEMA: Schema = {
  type: 'object',
  properties: {
    move: { type: 'string', maxLength: 32 },
    policyApplied: { type: 'string', maxLength: 64 },
  },
  required: ['move', 'policyApplied'],
  additionalProperties: false,
}

const POLICY_MODULATION_SCHEMA: Schema = {
  type: 'object',
  properties: {
    difficultyBias: { type: 'string', enum: ['optimal', 'gentle-handicap'], maxLength: 32 },
    allowBlunderRecovery: { type: 'boolean' },
  },
  required: ['difficultyBias'],
  additionalProperties: false,
}

const SECRET_POLICY_SCHEMA: Schema = {
  type: 'object',
  properties: {
    apiSecret: { type: 'string', maxLength: 64, secret: true },
  },
  required: ['apiSecret'],
  additionalProperties: false,
}

const SUMMARY_SCHEMA: Schema = {
  type: 'object',
  properties: {
    advantageScore: { type: 'number', minimum: -10, maximum: 10 },
    note: { type: 'string', maxLength: 256 },
  },
  required: ['advantageScore', 'note'],
  additionalProperties: false,
}

function makeChessScenarioCatalog(withSecretPolicy = false): {
  readonly sources: readonly SourceDecl[]
  readonly components: readonly ComponentDecl[]
  readonly grants: GrantSnapshot
} {
  const boardSrc: SourceDecl = {
    sourceId: 'src.board.events',
    version: '1.0.0',
    eventType: 'evt.board.state',
    schema: BOARD_STATE_SCHEMA,
    classification: 'board-state',
    maxPayloadBytes: 2048,
    expiresAt: FUTURE,
    delivery: { kind: 'event' },
  }
  const boardIn: ComponentDecl = {
    category: 'input-channel',
    componentId: 'board-in',
    version: '1.0.0',
    capabilityId: 'cap.board.in',
    sourceId: 'src.board.events',
    classifications: ['board-state'],
    inputs: [],
    outputs: [
      {
        direction: 'out',
        name: 'state',
        eventType: 'evt.board.state',
        schema: BOARD_STATE_SCHEMA,
        maxPayloadBytes: 2048,
        classification: 'board-state',
      },
    ],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
    expiresAt: FUTURE,
  }
  const chessEngine = {
    category: 'processing' as const,
    componentId: 'fast-chess-engine',
    version: '1.0.0',
    capabilityId: 'cap.specialist.chess-engine',
    execution: 'native' as const,
    classifications: ['board-state', 'board-move'],
    inputs: [
      {
        direction: 'in' as const,
        name: 'state',
        eventType: 'evt.board.state',
        schema: BOARD_STATE_SCHEMA,
        maxPayloadBytes: 2048,
        classification: 'board-state',
        required: true,
        purpose: 'consume' as const,
      },
    ],
    outputs: [
      {
        direction: 'out' as const,
        name: 'move',
        eventType: 'evt.board.move',
        schema: MOVE_SCHEMA,
        maxPayloadBytes: 2048,
        classification: 'board-move',
      },
    ],
    activations: ['finite' as const],
    control: {
      context: true as const,
      receipt: true as const,
      cancel: true,
      quiescent: true,
      policyModulation: {
        supported: true,
        schema: withSecretPolicy ? SECRET_POLICY_SCHEMA : POLICY_MODULATION_SCHEMA,
        maxPayloadBytes: 1024,
      },
    },
    situationSummary: {
      eventType: 'evt.board.summary',
      schema: SUMMARY_SCHEMA,
      classification: 'board-state',
      maxPayloadBytes: 1024,
    },
    budget: { maxSteps: 2, maxWallMs: 1000, maxTokens: 0 },
    expiresAt: FUTURE,
  } as ComponentDecl

  const boardOut = {
    category: 'output-channel' as const,
    componentId: 'board-out',
    version: '1.0.0',
    capabilityId: 'cap.board.out',
    audienceScope: 'game-room-public',
    trustTier: 'external-public',
    classifications: ['board-move'],
    inputs: [
      {
        direction: 'in' as const,
        name: 'move',
        eventType: 'evt.board.move',
        schema: MOVE_SCHEMA,
        maxPayloadBytes: 2048,
        classification: 'board-move',
        required: true,
        purpose: 'consume' as const,
      },
    ],
    outputs: [],
    activations: ['finite' as const],
    control: { context: true as const, receipt: true as const, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 1000, maxTokens: 0 },
    expiresAt: FUTURE,
  } as ComponentDecl

  const components: ComponentDecl[] = [boardIn, chessEngine, boardOut]
  const grants: GrantSnapshot = {
    principalId: 'local-user',
    revision: 1,
    expiresAt: FUTURE,
    capabilityRefs: components.map((c) => ({ id: c.capabilityId, version: c.version })),
    sourceIds: ['src.board.events'],
    pipelineIds: ['pipe.chess.live'],
    networkIds: [],
    outputScopes: ['game-room-public'],
  }
  return { sources: [boardSrc], components, grants }
}

describe('M1-G1 — Component Three-Port Contract & Policy Modulation (K7)', () => {
  it('G1-A1: cognitive presence modulates a specialized fast-path component policy with real R-1 receipts and returns honest unsupported for non-supporting components', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'local-user', personaId: 'amadeus' })
    const cat = makeChessScenarioCatalog(false)
    svc.registerSource(cat.sources[0]!)

    let activePolicy = 'optimal'
    const modApi = svc as unknown as {
      registerComponent: (
        decl: ComponentDecl,
        handler: (inputs: Readonly<Record<string, JsonValue>>) => Readonly<Record<string, JsonValue>>,
        hooks?: {
          onPolicyModulation?: (policy: Readonly<Record<string, JsonValue>>) => { applied: boolean; quiescent?: boolean; note?: string }
        },
      ) => () => void
      modulateComponentPolicy?: (input: {
        capabilityId: string
        version?: string
        policy: Readonly<Record<string, JsonValue>>
        requestMessageId: string
        nowMs?: number
      }) => {
        ok: boolean
        code?: string
        receipts: readonly { state: string; requestMessageId: string }[]
      }
    }

    modApi.registerComponent(cat.components[0]!, () => ({ state: { board: 'e2e4', moveNumber: 1 } }))
    modApi.registerComponent(
      cat.components[1]!,
      () => ({ move: { move: activePolicy === 'gentle-handicap' ? 'a7a6' : 'c7c5', policyApplied: activePolicy } }),
      {
        onPolicyModulation: (policy) => {
          activePolicy = String(policy['difficultyBias'] ?? 'optimal')
          return { applied: true, quiescent: true, note: `bias=${activePolicy}` }
        },
      },
    )
    modApi.registerComponent(cat.components[2]!, () => ({}))

    expect(typeof modApi.modulateComponentPolicy).toBe('function')

    /* Modulate chess engine to gentle-handicap when user makes a slip. */
    const modRes = modApi.modulateComponentPolicy!({
      capabilityId: 'cap.specialist.chess-engine',
      policy: { difficultyBias: 'gentle-handicap', allowBlunderRecovery: true },
      requestMessageId: 'req-mod-1',
      nowMs: NOW,
    })
    expect(modRes.ok).toBe(true)
    expect(modRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(modRes.receipts.every((r) => r.requestMessageId === 'req-mod-1')).toBe(true)

    /* Verify runtime execution actually reflects the modulated policy! */
    const runRes = await svc.assembleAndExecute(
      {
        goalId: 'goal-chess-live',
        targetPipelineId: 'pipe.chess.live',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.board.state',
        requiredOutputScope: 'game-room-public',
        createdBy: 'config',
      },
      {
        runId: 'run-chess-1',
        lineageId: 'lin-chess-1',
        grants: cat.grants,
        classificationIds: ['board-state', 'board-move'],
        nowMs: NOW,
      },
    )
    expect(runRes.assembled.ok).toBe(true)
    expect(JSON.stringify(runRes.outputs ?? {})).toContain('gentle-handicap')
    expect(JSON.stringify(runRes.outputs ?? {})).toContain('a7a6')

    /* Component without policyModulation support MUST return honest unsupported (no empty success!). */
    const unsupRes = modApi.modulateComponentPolicy!({
      capabilityId: 'cap.board.out',
      policy: { difficultyBias: 'gentle-handicap' },
      requestMessageId: 'req-mod-unsup',
      nowMs: NOW + 10,
    })
    expect(unsupRes.ok).toBe(false)
    expect(unsupRes.code).toBe('unsupported')
    expect(unsupRes.receipts.some((r) => r.state === 'unsupported')).toBe(true)

    svc.workspace.dispose()
  })

  it('G1-A2: compile() mechanically rejects secret:true inside component policyModulation schema', () => {
    const cat = makeChessScenarioCatalog(true)
    const pipe: PipelineIR = {
      kind: 'pipeline',
      id: 'pipe.chess.live',
      version: '1.0.0',
      revision: 1,
      createdBy: 'config',
      expiresAt: FUTURE,
      nodes: [
        {
          nodeId: 'n1',
          kind: 'atomic',
          capabilityId: 'cap.board.in',
          capabilityVersion: '1.0.0',
          inputs: [],
          outputs: cat.components[0]!.outputs,
          activation: 'finite',
          sourceBinding: null,
          budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
          retry: null,
          revision: 1,
        },
        {
          nodeId: 'n2',
          kind: 'atomic',
          capabilityId: 'cap.specialist.chess-engine',
          capabilityVersion: '1.0.0',
          inputs: cat.components[1]!.inputs,
          outputs: cat.components[1]!.outputs,
          activation: 'finite',
          sourceBinding: null,
          budget: { maxSteps: 2, maxWallMs: 1000, maxTokens: 0 },
          retry: null,
          revision: 1,
        },
      ],
      edges: [
        { relation: 'data', from: { nodeId: 'n1', port: 'state' }, to: { nodeId: 'n2', port: 'state' }, window: 4 },
      ],
      portsIn: [],
      portsOut: [],
      exports: [],
      workspaceRelations: [],
      sessionRelations: [],
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
    }
    const compileCtx: CompileContext = {
      nowMs: NOW,
      expectedGrantRevision: 1,
      grants: cat.grants,
      baseline: { kind: 'pipeline', id: 'pipe.chess.live', version: null, revision: 0 },
      catalog: { components: cat.components, pipelines: [], sources: cat.sources },
      classificationIds: ['board-state', 'board-move'],
      limits: ORCHESTRATION_DEFAULT_LIMITS,
      budgetCaps: {
        run: { maxSteps: 16, maxWallMs: 10_000, maxTokens: 0 },
        lineage: { maxSteps: 64, maxWallMs: 30_000, maxTokens: 0, maxDepth: 4, maxRuns: 8, maxExternalJobs: 2 },
        network: { maxSteps: 128, maxWallMs: 60_000, maxTokens: 0, maxActiveRuns: 8, maxActiveLineages: 8, maxExternalJobs: 2 },
      },
    }
    const res = compile(pipe, compileCtx)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reasons.some((r) => r.check === 'secret' && r.code === 'secret-crossing')).toBe(true)
    }
  })
})

describe('M1-G1 — Model-Agnostic Side-Channel ControlPlanePlanner (K5/K6)', () => {
  it('G1-A3: separates discrete MCP tool calls from continuous topology patches, preserves hot-path, and guards unauthorized patches via Compiler', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'local-user', personaId: 'amadeus' })
    const cat = makeChessScenarioCatalog(false)
    svc.registerSource(cat.sources[0]!)
    for (const c of cat.components) {
      svc.registerComponent(c, () => ({}))
    }

    const cpApi = svc as unknown as {
      evaluateControlPlane?: (
        event: {
          eventId: string
          kind: 'user-utterance' | 'workspace-change' | 'external-event' | 'sensory-change' | 'task-lifecycle'
          summary: string
          occurredAt: number
        },
        options: {
          adapter: (input: unknown) => unknown
          grants?: GrantSnapshot
          nowMs?: number
        },
      ) => Promise<{
        ok: boolean
        decision: { action: string }
        topologyChanged: boolean
        code?: string
      }>
    }

    expect(typeof cpApi.evaluateControlPlane).toBe('function')

    /* 1. Discrete one-shot tool request -> mcp-tool-direct, ZERO topology mount/rebuild. */
    const rMcp = await cpApi.evaluateControlPlane!(
      { eventId: 'ev-1', kind: 'user-utterance', summary: 'Fetch one webpage summary', occurredAt: NOW },
      {
        nowMs: NOW,
        adapter: () => ({
          action: 'mcp-tool-direct',
          toolName: 'mcp__fetch__get',
          sessionStrategy: 'reuse-existing',
          reason: 'discrete one-shot lookup',
          modelUsed: 'stub-flash-small',
        }),
      },
    )
    expect(rMcp.ok).toBe(true)
    expect(rMcp.decision.action).toBe('mcp-tool-direct')
    expect(rMcp.topologyChanged).toBe(false)
    expect(svc.listMountedTopologies()).toHaveLength(0)

    /* 2. Continuous realtime scenario -> topology-patch compiled via 8-check Compiler and mounted. */
    const rPatch = await cpApi.evaluateControlPlane!(
      { eventId: 'ev-2', kind: 'user-utterance', summary: 'Start continuous chess match', occurredAt: NOW + 10 },
      {
        nowMs: NOW + 10,
        grants: cat.grants,
        adapter: () => ({
          action: 'topology-patch',
          operation: 'mount',
          topologyId: 'pipe.chess.live',
          label: 'Realtime Chess Topology',
          constraints: {
            goalId: 'goal-chess-live',
            targetPipelineId: 'pipe.chess.live',
            targetVersion: '1.0.0',
            requiredInputEventType: 'evt.board.state',
            requiredOutputScope: 'game-room-public',
            createdBy: 'model',
          },
          reason: 'continuous multi-turn board interaction',
          modelUsed: 'stub-flash-small',
        }),
      },
    )
    expect(rPatch.ok).toBe(true)
    expect(rPatch.decision.action).toBe('topology-patch')
    expect(rPatch.topologyChanged).toBe(true)
    expect(svc.getMountedTopology('pipe.chess.live')?.revision).toBe(1)

    /* 3. Steady-state hot path -> keep-hot-path, revision unchanged. */
    const rHot = await cpApi.evaluateControlPlane!(
      { eventId: 'ev-3', kind: 'sensory-change', summary: 'Next regular move on active board', occurredAt: NOW + 20 },
      {
        nowMs: NOW + 20,
        adapter: () => ({
          action: 'keep-hot-path',
          reason: 'active hot path handles frame directly',
          modelUsed: 'stub-flash-small',
        }),
      },
    )
    expect(rHot.ok).toBe(true)
    expect(rHot.topologyChanged).toBe(false)
    expect(svc.getMountedTopology('pipe.chess.live')?.revision).toBe(1)

    /* 4. Unauthorized patch from planner -> mechanically rejected by Compiler, active topology untouched! */
    const emptyGrants: GrantSnapshot = {
      principalId: 'local-user',
      revision: 2,
      expiresAt: FUTURE,
      capabilityRefs: [],
      sourceIds: [],
      pipelineIds: [],
      networkIds: [],
      outputScopes: [],
    }
    const rDenied = await cpApi.evaluateControlPlane!(
      { eventId: 'ev-4', kind: 'user-utterance', summary: 'Unauthorized amend', occurredAt: NOW + 30 },
      {
        nowMs: NOW + 30,
        grants: emptyGrants,
        adapter: () => ({
          action: 'topology-patch',
          operation: 'amend',
          topologyId: 'pipe.chess.live',
          expectedRevision: 1,
          constraints: {
            goalId: 'goal-chess-unauthorized',
            targetPipelineId: 'pipe.chess.live',
            targetVersion: '2.0.0',
            requiredInputEventType: 'evt.board.state',
            requiredOutputScope: 'game-room-public',
            createdBy: 'model',
          },
          reason: 'attempt unauthorized amend',
          modelUsed: 'stub-flash-small',
        }),
      },
    )
    expect(rDenied.ok).toBe(false)
    expect(rDenied.topologyChanged).toBe(false)
    expect(svc.getMountedTopology('pipe.chess.live')?.revision).toBe(1)

    svc.workspace.dispose()
  })
})

describe('M1-G1 — Real Drain Guard (R-1 / R-6: Never Fabricate Quiescent)', () => {
  it('G1-A4: TopologyRuntime and SituationalTopologyController withhold quiescent while executions are in-flight and emit quiescent only after real drain reaches zero', () => {
    const cat = makeChessScenarioCatalog(false)
    let inFlight = 2

    const runtime = createTopologyRuntime({
      principalId: 'local-user',
      getGeneration: () => 1,
      getCatalog: () => ({ components: cat.components, pipelines: [], sources: cat.sources }),
      limits: ORCHESTRATION_DEFAULT_LIMITS,
      ...( { getInFlightCount: () => inFlight } as Record<string, unknown> ),
    })

    const m = runtime.mount({
      topologyId: 'pipe.chess.live',
      constraints: {
        goalId: 'goal-chess-live',
        targetPipelineId: 'pipe.chess.live',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.board.state',
        requiredOutputScope: 'game-room-public',
        createdBy: 'config',
      },
      grants: cat.grants,
      nowMs: NOW,
    })
    expect(m.ok).toBe(true)

    /* Unmount while 2 executions are still in-flight: MUST NOT emit quiescent synchronously! */
    const um = runtime.unmount('pipe.chess.live', NOW + 100)
    expect(um.ok).toBe(true)
    expect(um.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])
    expect(um.receipts.some((r) => r.state === 'quiescent')).toBe(false)

    /* Settling while still in-flight must NOT emit quiescent. */
    const settleApi = runtime as unknown as {
      settleDrain?: (topologyId: string, nowMs?: number) => { settled: boolean; receipts: readonly { state: string }[] }
    }
    expect(typeof settleApi.settleDrain).toBe('function')
    inFlight = 1
    const stillBusy = settleApi.settleDrain!('pipe.chess.live', NOW + 150)
    expect(stillBusy.settled).toBe(false)
    expect(stillBusy.receipts).toHaveLength(0)

    /* Once inFlight drops to 0, real quiescent is emitted! */
    inFlight = 0
    const drained = settleApi.settleDrain!('pipe.chess.live', NOW + 200)
    expect(drained.settled).toBe(true)
    expect(drained.receipts.map((r) => r.state)).toEqual(['quiescent'])

    /* SituationalTopologyController must ALSO refuse to fake quiescent while inFlight > 0! */
    inFlight = 1
    const ctrl = createSituationalTopologyController({
      principalId: 'local-user',
      getGeneration: () => 1,
      getCatalog: () => ({ components: cat.components, pipelines: [], sources: cat.sources }),
      topologyRuntime: runtime,
      buildGrants: () => cat.grants,
      ...( { getInFlightCount: () => inFlight } as Record<string, unknown> ),
    })
    const cf = ctrl.dispatchControlFrame({ kind: 'InterruptionFrame', reason: 'barge-in', nowMs: NOW + 300 })
    expect(cf.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])
    expect(cf.receipts.some((r) => r.state === 'quiescent')).toBe(false)
  })
})

describe('M1-G1 — Zero Hardcoded Business Keywords & Single Core Factory & Audience Minimum Projection', () => {
  it('G1-A5: route-gate.ts contains zero business/persona/domain keyword regexes and exposes pure mechanical safety gate', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, '..', '..', 'src', 'orchestration', 'route-gate.ts'), 'utf8')
    /* Forbidden domain/persona/tool words must not exist in problem-agnostic core route-gate. */
    for (const forbidden of ['红莉栖', '克里斯蒂娜', 'dr\\s*pepper', '课表', '收件箱', 'github', 'shanghaitech']) {
      expect(src.toLowerCase()).not.toContain(forbidden.toLowerCase())
    }

    const mechFn = (routeGate as unknown as {
      evaluateMechanicalSafetyGate?: (input: {
        text: string
        explicitStop?: boolean
        pendingCheckpoints?: readonly { checkpointId: string; sessionId: string; toolName: string | null; kind: 'high-risk-tool' | 'error-streak' | 'intent-drift'; summary: string }[]
      }) => { action: string; intercepted: boolean }
    }).evaluateMechanicalSafetyGate
    expect(typeof mechFn).toBe('function')

    /* Normal utterances pass straight to control-plane without regex swallowing. */
    expect(mechFn!({ text: '帮我查一下今天的天气和新闻' }).action).toBe('pass-to-control-plane')
    expect(mechFn!({ text: 'hello friend, nice weather today' }).action).toBe('pass-to-control-plane')
    /* Explicit mechanical stop is intercepted immediately (R-5). */
    expect(mechFn!({ text: '停一下' }).action).toBe('mechanical-stop')
    expect(mechFn!({ text: 'anything', explicitStop: true }).action).toBe('mechanical-stop')
  })

  it('G1-A6: host-service and core-plugin share unified behavior and isolate private workspace classifications from external-public audiences', () => {
    const ctx1 = new Context()
    const svc = new AmadeusOrchestrationService(ctx1, { principalId: 'local-user', personaId: 'amadeus' })
    const ctx2 = new Context()
    const core = createAmadeusCoreInstance(ctx2, { principalId: 'local-user', personaId: 'amadeus' })

    const grantsApi = svc as unknown as {
      buildGrantsForAudience?: (input: {
        pipelineId: string
        audienceScope: string
        trustTier: 'local-foreground' | 'local-workspace' | 'external-trusted' | 'external-public'
        nowMs?: number
      }) => GrantSnapshot
    }
    expect(typeof grantsApi.buildGrantsForAudience).toBe('function')
    expect(typeof (core as unknown as { buildGrantsForAudience?: unknown }).buildGrantsForAudience).toBe('function')

    /* Register a private workspace component and an external-public component. */
    const privateComp: ComponentDecl = {
      category: 'processing',
      componentId: 'private-mail-reader',
      version: '1.0.0',
      capabilityId: 'cap.private.mail',
      execution: 'native',
      classifications: ['dsh-checkpoint', 'local-private'],
      inputs: [],
      outputs: [],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 1, maxWallMs: 1000, maxTokens: 0 },
      expiresAt: FUTURE,
    }
    const publicOut = makeChessScenarioCatalog(false).components[2]!
    svc.registerComponent(privateComp, () => ({}))
    svc.registerComponent(publicOut, () => ({}))

    const extGrants = grantsApi.buildGrantsForAudience!({
      pipelineId: 'pipe.public.room',
      audienceScope: 'game-room-public',
      trustTier: 'external-public',
      nowMs: NOW,
    })
    expect(extGrants.capabilityRefs.some((r) => r.id === 'cap.private.mail')).toBe(false)
    expect(extGrants.outputScopes).toEqual(['game-room-public'])

    /* dsh-work-bridge systemPrompt context must withhold private workspace items from external-public audience. */
    const ws = createGlobalWorkspace({ principalId: 'local-user', personaId: 'amadeus', initialGeneration: 1, nowMs: NOW })
    let capturedRenderer: ((assembleCtx: Record<string, unknown>) => string) | null = null
    const mockCtx = {
      on: () => () => {},
      get: (name: string) =>
        name === 'systemPrompt'
          ? {
              context: (cfg: { text: (ctx: Record<string, unknown>) => string }) => {
                capturedRenderer = cfg.text
                return () => {}
              },
            }
          : undefined,
    }
    const bridge = createDshWorkBridge({
      ctx: mockCtx as unknown as Context,
      workspace: ws,
      principalId: 'local-user',
      getGeneration: () => 1,
    })
    bridge.publishSharedWorkspaceFact({
      originSessionId: 'private-sess',
      title: 'Private Code Secret Path',
      summary: 'Local repo secret refactor notes for internal audit',
      classification: 'shared-workspace-fact',
    })
    expect(capturedRenderer).not.toBeNull()
    const localRendered = capturedRenderer!({ trustTier: 'local-workspace' })
    const externalRendered = capturedRenderer!({ trustTier: 'external-public', audienceScope: 'game-room-public' })
    expect(localRendered).toContain('Local repo secret refactor notes')
    expect(externalRendered).not.toContain('Local repo secret refactor notes')

    bridge.dispose()
    ws.dispose()
    core.disposeAll()
    svc.workspace.dispose()
  })
})
