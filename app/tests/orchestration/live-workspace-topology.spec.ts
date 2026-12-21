/* Feature 007 verification: 4-relation 8-check compilation, multi-branch direct/fan-out assembly, deterministic route gate, live step folding, and 1B checkpoint closed loop. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {
  CompileContext,
  ComponentDecl,
  GrantSnapshot,
  JsonValue,
  PipelineIR,
  Schema,
  SourceDecl,
} from '../../src/orchestration/ir.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from '../../src/orchestration/limits.ts'
import { compile } from '../../src/orchestration/compile.ts'
import { assemblePipeline } from '../../src/orchestration/assembler.ts'
import { evaluateRouteGate } from '../../src/orchestration/route-gate.ts'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createDshWorkBridge } from '../../src/orchestration/dsh-work-bridge.ts'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const NOW = 1_800_000_000_000
const FUTURE = NOW + 3_600_000

const CHAT_MSG_SCHEMA: Schema = {
  type: 'object',
  properties: {
    text: { type: 'string', maxLength: 1024 },
    correlationId: { type: 'string', maxLength: 128 },
    generation: { type: 'integer', minimum: 0 },
  },
  required: ['text', 'correlationId', 'generation'],
  additionalProperties: false,
}

const UTTERANCE_SCHEMA: Schema = {
  type: 'object',
  properties: {
    text: { type: 'string', maxLength: 1024 },
    emotion: { type: 'string', maxLength: 32 },
    correlationId: { type: 'string', maxLength: 128 },
    generation: { type: 'integer', minimum: 0 },
  },
  required: ['text', 'emotion', 'correlationId', 'generation'],
  additionalProperties: false,
}

const INTENT_SCHEMA: Schema = {
  type: 'object',
  properties: {
    goalSummary: { type: 'string', maxLength: 512 },
    speechDirective: { type: 'string', maxLength: 512 },
    correlationId: { type: 'string', maxLength: 128 },
    generation: { type: 'integer', minimum: 0 },
  },
  required: ['goalSummary', 'speechDirective', 'correlationId', 'generation'],
  additionalProperties: false,
}

function makeChatCatalog(): {
  readonly sources: readonly SourceDecl[]
  readonly components: readonly ComponentDecl[]
  readonly grants: GrantSnapshot
} {
  const chatSource: SourceDecl = {
    sourceId: 'src.chat-site.room',
    version: '1.0.0',
    eventType: 'evt.chat.message',
    schema: CHAT_MSG_SCHEMA,
    classification: 'chat-message',
    maxPayloadBytes: 4096,
    expiresAt: FUTURE,
    delivery: { kind: 'event' },
  }

  const chatIn: ComponentDecl = {
    category: 'input-channel',
    componentId: 'chat-site-in',
    version: '1.0.0',
    capabilityId: 'cap.chat-site.in',
    sourceId: 'src.chat-site.room',
    classifications: ['chat-message'],
    inputs: [],
    outputs: [
      {
        direction: 'out',
        name: 'message',
        eventType: 'evt.chat.message',
        schema: CHAT_MSG_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'chat-message',
      },
    ],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
    expiresAt: FUTURE,
  }

  const deliberation: ComponentDecl = {
    category: 'processing',
    componentId: 'amadeus-deliberation',
    version: '1.0.0',
    capabilityId: 'cap.cognition.deliberation',
    execution: 'llm',
    classifications: ['chat-message', 'speech-intent'],
    inputs: [
      {
        direction: 'in',
        name: 'message',
        eventType: 'evt.chat.message',
        schema: CHAT_MSG_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'chat-message',
        required: true,
        purpose: 'observe',
      },
    ],
    outputs: [
      {
        direction: 'out',
        name: 'speechIntent',
        eventType: 'evt.cognition.speech-intent',
        schema: INTENT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-intent',
      },
    ],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 2048 },
    expiresAt: FUTURE,
  }

  const speechDirect: ComponentDecl = {
    category: 'processing',
    componentId: 'amadeus-speech-direct',
    version: '1.0.0',
    capabilityId: 'cap.cognition.speech-direct',
    execution: 'llm',
    classifications: ['chat-message', 'speech-utterance'],
    inputs: [
      {
        direction: 'in',
        name: 'message',
        eventType: 'evt.chat.message',
        schema: CHAT_MSG_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'chat-message',
        required: true,
        purpose: 'consume',
      },
    ],
    outputs: [
      {
        direction: 'out',
        name: 'utterance',
        eventType: 'evt.speech.utterance',
        schema: UTTERANCE_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-utterance',
      },
    ],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 4000, maxTokens: 1024 },
    expiresAt: FUTURE,
  }

  const speechComposer: ComponentDecl = {
    category: 'processing',
    componentId: 'amadeus-speech-composer',
    version: '1.0.0',
    capabilityId: 'cap.cognition.speech-composer',
    execution: 'llm',
    classifications: ['speech-intent', 'speech-utterance'],
    inputs: [
      {
        direction: 'in',
        name: 'speechIntent',
        eventType: 'evt.cognition.speech-intent',
        schema: INTENT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-intent',
        required: true,
        purpose: 'consume',
      },
    ],
    outputs: [
      {
        direction: 'out',
        name: 'utterance',
        eventType: 'evt.speech.utterance',
        schema: UTTERANCE_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-utterance',
      },
    ],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 4000, maxTokens: 1024 },
    expiresAt: FUTURE,
  }

  const chatOut: ComponentDecl = {
    category: 'output-channel',
    componentId: 'chat-site-out',
    version: '1.0.0',
    capabilityId: 'cap.chat-site.out',
    audienceScope: 'chat-site-public',
    classifications: ['speech-utterance'],
    inputs: [
      {
        direction: 'in',
        name: 'utterance',
        eventType: 'evt.speech.utterance',
        schema: UTTERANCE_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-utterance',
        required: true,
        purpose: 'consume',
      },
    ],
    outputs: [],
    activations: ['finite'],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
    expiresAt: FUTURE,
  }

  const components = [chatIn, deliberation, speechDirect, speechComposer, chatOut]
  const grants: GrantSnapshot = {
    principalId: 'local-user',
    revision: 1,
    expiresAt: FUTURE,
    capabilityRefs: components.map((c) => ({ id: c.capabilityId, version: c.version })),
    sourceIds: ['src.chat-site.room'],
    pipelineIds: ['pipe.chat.fast', 'pipe.chat.hybrid'],
    networkIds: [],
    outputScopes: ['chat-site-public'],
  }
  return { sources: [chatSource], components, grants }
}

function makeCompileCtx(pipelineId: string, cat: ReturnType<typeof makeChatCatalog>): CompileContext {
  return {
    nowMs: NOW,
    expectedGrantRevision: cat.grants.revision,
    grants: cat.grants,
    baseline: { kind: 'pipeline', id: pipelineId, version: null, revision: 0 },
    catalog: { components: cat.components, pipelines: [], sources: cat.sources },
    classificationIds: ['chat-message', 'speech-intent', 'speech-utterance'],
    limits: ORCHESTRATION_DEFAULT_LIMITS,
    budgetCaps: {
      run: { maxSteps: 64, maxWallMs: 30_000, maxTokens: 16_384 },
      lineage: { maxSteps: 256, maxWallMs: 120_000, maxTokens: 65_536, maxDepth: 4, maxRuns: 16, maxExternalJobs: 4 },
      network: {
        maxSteps: 512,
        maxWallMs: 300_000,
        maxTokens: 131_072,
        maxActiveRuns: 8,
        maxActiveLineages: 8,
        maxExternalJobs: 4,
      },
    },
  }
}

describe('007 — 4-Relation Compilation & Multi-Branch Direct/Hybrid Topology Assembly', () => {
  it('assembles a 3-node direct bypass chat-website pipeline (chat-site-in -> speech-direct -> chat-site-out) without deliberation or workspace overhead', () => {
    const cat = makeChatCatalog()
    const ctx = makeCompileCtx('pipe.chat.fast', cat)
    const res = assemblePipeline(
      {
        goalId: 'goal-fast-chat',
        targetPipelineId: 'pipe.chat.fast',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.chat.message',
        requiredOutputScope: 'chat-site-public',
        excludeCapabilities: ['cap.cognition.deliberation'],
        directBypass: true,
        createdBy: 'config',
      },
      ctx,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.selectedCapabilities).toEqual([
      'cap.chat-site.in',
      'cap.cognition.speech-direct',
      'cap.chat-site.out',
    ])
    expect(res.pipeline.nodes).toHaveLength(3)
    expect(res.pipeline.edges).toHaveLength(2)
    expect(res.pipeline.workspaceRelations).toHaveLength(0)
    expect(res.compiled.checksRun).toHaveLength(8)
  })

  it('assembles a fan-out multi-branch DAG with direct fast reply + parallel deliberation observe branch + compiled WorkspaceRelation and SessionRelation', async () => {
    const cat = makeChatCatalog()
    const ctx = makeCompileCtx('pipe.chat.hybrid', cat)
    const res = assemblePipeline(
      {
        goalId: 'goal-hybrid-chat',
        targetPipelineId: 'pipe.chat.hybrid',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.chat.message',
        requiredOutputScope: 'chat-site-public',
        excludeCapabilities: ['cap.cognition.deliberation'],
        observeBranches: [{ capabilityId: 'cap.cognition.deliberation', fromEventType: 'evt.chat.message' }],
        workspaceRelations: [
          {
            relationId: 'ws-rel-speech-read',
            capabilityId: 'cap.cognition.speech-direct',
            taskScope: 'chat-site-public',
            readFields: ['focus', 'peripheral', 'intents'],
            writeKinds: ['observation'],
            writeFields: ['utteranceSummary'],
            maxReadBytes: 4096,
            maxWriteBytes: 2048,
          },
          {
            relationId: 'ws-rel-delib-write',
            capabilityId: 'cap.cognition.deliberation',
            taskScope: 'workspace-all',
            readFields: ['focus', 'activities', 'situation'],
            writeKinds: ['candidate', 'intent'],
            writeFields: ['goalSummary', 'speechDirective'],
          },
        ],
        sessionRelations: [
          {
            relationId: 'sess-rel-delib-steer',
            fromCapabilityId: 'cap.cognition.deliberation',
            toSessionId: 'session-live-mail-01',
            toGeneration: 1,
            delivery: 'steer',
            messageKinds: ['intent-patch'],
            fields: ['goalSummary', 'constraints'],
          },
        ],
        createdBy: 'config',
      },
      ctx,
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.pipeline.nodes).toHaveLength(4)
    /* Fan-out from chat-site-in to BOTH speech-direct AND deliberation. */
    expect(res.pipeline.edges).toHaveLength(3)
    const fanOutFromIn = res.pipeline.edges.filter((e) => e.from.nodeId === res.pipeline.nodes[0]!.nodeId)
    expect(fanOutFromIn).toHaveLength(2)
    expect(res.pipeline.workspaceRelations).toHaveLength(2)
    expect(res.pipeline.sessionRelations).toHaveLength(1)
    expect(res.pipeline.sessionRelations[0]!.delivery).toBe('steer')

    /* Execute the fan-out DAG through real Cordis host-service and verify BOTH branches run! */
    const cordisCtx = new Context()
    const service = new AmadeusOrchestrationService(cordisCtx, { principalId: 'local-user' })
    const executed: string[] = []
    for (const decl of cat.components) {
      service.registerComponent(decl, (inputs): Readonly<Record<string, JsonValue>> => {
        executed.push(decl.capabilityId)
        if (decl.capabilityId === 'cap.chat-site.in') {
          return { message: { text: 'hello room', correlationId: 'c1', generation: 1 } }
        }
        if (decl.capabilityId === 'cap.cognition.speech-direct') {
          const msg = inputs['message'] as { text: string }
          return {
            utterance: {
              text: `Kurisu fast reply: ${msg.text}`,
              emotion: 'smile',
              correlationId: 'c1',
              generation: 1,
            },
          }
        }
        if (decl.capabilityId === 'cap.cognition.deliberation') {
          return {
            speechIntent: {
              goalSummary: 'observed room message',
              speechDirective: 'no tool needed',
              correlationId: 'c1',
              generation: 1,
            },
          }
        }
        return {}
      })
    }
    service.registerSource(cat.sources[0]!)
    const outcome = await service.assembleAndExecute(
      {
        goalId: 'goal-hybrid-exec',
        targetPipelineId: 'pipe.chat.hybrid',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.chat.message',
        requiredOutputScope: 'chat-site-public',
        excludeCapabilities: ['cap.cognition.deliberation'],
        observeBranches: [{ capabilityId: 'cap.cognition.deliberation', fromEventType: 'evt.chat.message' }],
        createdBy: 'config',
      },
      {
        runId: 'run-hybrid-01',
        lineageId: 'lin-hybrid-01',
        grants: cat.grants,
        classificationIds: ['chat-message', 'speech-intent', 'speech-utterance'],
        nowMs: NOW,
      },
    )
    expect(outcome.assembled.ok).toBe(true)
    expect(outcome.runState?.status).toBe('succeeded')
    expect(executed).toContain('cap.cognition.speech-direct')
    expect(executed).toContain('cap.cognition.deliberation')
    expect(executed).toContain('cap.chat-site.out')
    service.workspace.dispose()
  })

  it('rejects secret crossing, principal mismatch, expired WorkspaceRelation, unknown nodePath, and SessionRelation self-loop in compile()', () => {
    const cat = makeChatCatalog()
    const ctx = makeCompileCtx('pipe.chat.fast', cat)
    const base = assemblePipeline(
      {
        goalId: 'goal-base',
        targetPipelineId: 'pipe.chat.fast',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.chat.message',
        requiredOutputScope: 'chat-site-public',
        excludeCapabilities: ['cap.cognition.deliberation'],
        createdBy: 'config',
      },
      ctx,
    )
    expect(base.ok).toBe(true)
    if (!base.ok) return
    const speechNodeId = base.pipeline.nodes[1]!.nodeId

    const badPipeline: PipelineIR = {
      ...base.pipeline,
      workspaceRelations: [
        {
          relationId: 'ws-bad-secret',
          relation: 'workspace',
          node: { nodePath: 'ghost-node' },
          readScope: {
            subjectId: 'other-user',
            taskScope: 'chat-site-public',
            fields: ['apiKey'],
            maxBytes: 2048,
          },
          writeCandidate: {
            kinds: ['observation'],
            fields: ['summary'],
            maxBytes: 1024,
          },
          expiresAt: NOW - 10,
        },
      ],
      sessionRelations: [
        {
          relationId: 'sess-self-loop',
          relation: 'session',
          from: { nodePath: speechNodeId },
          to: { nodePath: speechNodeId },
          messageKinds: ['steer'],
          fields: ['auth_token'],
          maxPayloadBytes: 1024,
          maxMessages: 4,
          maxHops: 1,
          ttlMs: 5000,
          delivery: 'steer',
        },
      ],
    }

    const compiled = compile(badPipeline, ctx)
    expect(compiled.ok).toBe(false)
    if (compiled.ok) return
    expect(compiled.reasons.some((r) => r.check === 'existence' && r.code === 'missing-reference')).toBe(true)
    expect(compiled.reasons.some((r) => r.check === 'grant' && r.code === 'denied')).toBe(true)
    expect(compiled.reasons.some((r) => r.check === 'secret' && r.code === 'secret-crossing')).toBe(true)
    expect(compiled.reasons.some((r) => r.check === 'freshness' && r.code === 'expired')).toBe(true)
    expect(compiled.reasons.some((r) => r.check === 'topology' && r.code === 'cycle')).toBe(true)
  })
})

describe('007/008 — Mechanical Route Gate (K6: Zero Business Regex, Explicit Flag & Mechanical 1B Checkpoints)', () => {
  it('routes explicit preferFastDirect to fast-direct, delegates ordinary/tool utterances safely without business-keyword regex, and negotiates pending 1B checkpoints mechanically', () => {
    const fast = evaluateRouteGate({ text: '普通闲聊', preferFastDirect: true })
    expect(fast.mode).toBe('fast-direct')
    expect(fast.directBypass).toBe(true)
    expect(fast.needsDeliberation).toBe(false)
    expect(fast.excludeCapabilities).toContain('cap.cognition.deliberation')

    const hybrid = evaluateRouteGate({ text: '帮我查一下上科大邮箱里有没有新通知' })
    expect(hybrid.mode).toBe('hybrid-orchestrated')
    expect(hybrid.needsDeliberation).toBe(true)

    const cpCancel = evaluateRouteGate({
      text: '别删，停掉吧',
      pendingCheckpoints: [
        {
          checkpointId: 'chk-1',
          sessionId: 'sess-mail',
          toolName: 'mcp__shanghaitech-mail__mail_delete',
          kind: 'high-risk-tool',
          summary: '准备删除邮件',
        },
      ],
    })
    expect(cpCancel.mode).toBe('checkpoint-negotiate')
    expect(cpCancel.targetCheckpointId).toBe('chk-1')
    expect(cpCancel.suggestedDecision).toBe('cancel')

    const cpSteer = evaluateRouteGate({
      text: '只读查一下主题就行，不要删',
      pendingCheckpoints: [
        {
          checkpointId: 'chk-1',
          sessionId: 'sess-mail',
          toolName: 'mcp__shanghaitech-mail__mail_delete',
          kind: 'high-risk-tool',
          summary: '准备删除邮件',
        },
      ],
    })
    expect(cpSteer.mode).toBe('checkpoint-negotiate')
    expect(cpSteer.suggestedDecision).toBe('steer')
  })
})

describe('007 — Live Global Workspace Step Folding & 1B Checkpoint Closed Loop', () => {
  it('folds DSH session/event steps at zero LLM cost into LiveActivityRecord + peripheral, escalates high-risk tool & error streak & intent drift into focus with real participant receipts, and reintegrates resolution', async () => {
    const eventHandlers = new Map<string, Set<(...args: unknown[]) => void>>()
    const promptCalls: Record<string, unknown>[] = []
    const cancelCalls: Record<string, unknown>[] = []

    const mockCtx = {
      on(ev: string, cb: (...args: unknown[]) => void) {
        const set = eventHandlers.get(ev) ?? new Set()
        set.add(cb)
        eventHandlers.set(ev, set)
        return () => set.delete(cb)
      },
      get(service: string) {
        if (service === 'sessionController') {
          return {
            prompt: vi.fn(async (req: Record<string, unknown>) => {
              promptCalls.push(req)
              return { accepted: true }
            }),
            cancel: vi.fn((req: Record<string, unknown>) => {
              cancelCalls.push(req)
              return { accepted: true }
            }),
          }
        }
        return undefined
      },
    }

    const emitSessionEvent = (sessionId: string, ev: Record<string, unknown>) => {
      for (const cb of eventHandlers.get('session/event') ?? []) {
        cb({ id: sessionId, header: { cwd: '<LOCAL_TOOLS_DIR>' } }, ev)
      }
    }

    const workspace = createGlobalWorkspace({
      principalId: 'local-user',
      personaId: 'amadeus',
      initialGeneration: 1,
      nowMs: Date.now(),
    })

    const bridge = createDshWorkBridge({
      ctx: mockCtx as unknown as Context,
      workspace,
      principalId: 'local-user',
      getGeneration: () => 1,
    })

    const receivedCheckpoints: string[] = []
    bridge.onCheckpoint((cp) => receivedCheckpoints.push(`${cp.kind}:${cp.status}`))

    /* 1. Routine read-only tool call -> live activity folded + candidate broadcast + receipts recorded, NO checkpoint! */
    emitSessionEvent('sess-mail-live', { type: 'turn/start' })
    emitSessionEvent('sess-mail-live', {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'tool-call', name: 'mcp__shanghaitech-mail__mail_search' }],
        },
      },
    })
    emitSessionEvent('sess-mail-live', {
      type: 'tool/result',
      data: { toolName: 'mcp__shanghaitech-mail__mail_search', isError: false },
    })

    let snap = bridge.readSharedWorkspaceSnapshot()
    expect(snap.liveActivities).toHaveLength(1)
    expect(snap.liveActivities[0]!.currentTool).toBe('mcp__shanghaitech-mail__mail_search')
    expect(snap.liveActivities[0]!.recentSteps.length).toBeGreaterThanOrEqual(3)
    expect(snap.pendingCheckpoints).toHaveLength(0)
    expect(snap.deliveryStats.participantCount).toBe(3)
    expect(snap.deliveryStats.receivedCount).toBeGreaterThan(0)
    expect(snap.deliveryStats.appliedCount).toBeGreaterThan(0)

    /* 2. High-risk tool call (mail_delete) -> 1B checkpoint raised & promoted to focus! */
    emitSessionEvent('sess-mail-live', {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'tool-call', name: 'mcp__shanghaitech-mail__mail_delete' }],
        },
      },
    })
    snap = bridge.readSharedWorkspaceSnapshot()
    expect(snap.pendingCheckpoints).toHaveLength(1)
    const highRiskCp = snap.pendingCheckpoints[0]!
    expect(highRiskCp.kind).toBe('high-risk-tool')
    expect(highRiskCp.toolName).toBe('mcp__shanghaitech-mail__mail_delete')
    expect(snap.focus[0]!.classification).toBe('dsh-checkpoint')
    expect(snap.focus[0]!.priority).toBe(95)

    /* 3. Resolve checkpoint with 'steer' -> steers running session + closes loop via reintegrateResult! */
    const steeredRes = await bridge.resolveCheckpoint({
      checkpointId: highRiskCp.checkpointId,
      decision: 'steer',
      steerText: '禁止删除邮件，只列出主题即可',
    })
    expect(steeredRes.ok).toBe(true)
    expect(steeredRes.checkpoint?.status).toBe('steered')
    expect(steeredRes.reintegrated).toBe(true)
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]!['mode']).toBe('steer')

    /* 4. Consecutive error streak >= 2 on another session -> 1B error-streak checkpoint! */
    emitSessionEvent('sess-ssh-job', { type: 'turn/start' })
    emitSessionEvent('sess-ssh-job', { type: 'tool/result', data: { toolName: 'ssh_probe', isError: true, error: 'timeout 1' } })
    emitSessionEvent('sess-ssh-job', { type: 'tool/result', data: { toolName: 'ssh_probe', isError: true, error: 'timeout 2' } })
    snap = bridge.readSharedWorkspaceSnapshot()
    const errCp = snap.pendingCheckpoints.find((c) => c.kind === 'error-streak')
    expect(errCp).toBeDefined()

    /* 5. Resolve error-streak checkpoint with mechanical 'cancel' -> 3-state receipts! */
    const cancelRes = await bridge.resolveCheckpoint({
      checkpointId: errCp!.checkpointId,
      decision: 'cancel',
    })
    expect(cancelRes.ok).toBe(true)
    expect(cancelRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(cancelCalls.length).toBeGreaterThanOrEqual(1)

    /* 6. Intent revision while sess-mail-live is running -> raises 1B intent-drift checkpoint + workspace conflict! */
    const revRes = await bridge.reviseIntentAndSteer({
      goal: '改成只统计今天下午的学术讲座邮件',
    })
    expect(revRes.ok).toBe(true)
    if (revRes.ok) {
      expect(revRes.value.driftCheckpoints.length).toBeGreaterThanOrEqual(1)
      expect(revRes.value.driftCheckpoints[0]!.kind).toBe('intent-drift')
    }
    snap = bridge.readSharedWorkspaceSnapshot()
    expect(snap.conflicts.length).toBeGreaterThanOrEqual(1)
    expect(snap.deliveryStats.reintegratedCount).toBeGreaterThanOrEqual(2)
    expect(receivedCheckpoints.some((s) => s.startsWith('high-risk-tool:pending'))).toBe(true)

    /* 7. Live probe returns both live activity steps and checkpoint history. */
    const probe = await bridge.probeSessionLive('sess-mail-live')
    expect(probe.ok).toBe(true)
    expect(probe.liveActivity?.recentSteps.length).toBeGreaterThanOrEqual(4)
    expect(probe.checkpoints.length).toBeGreaterThanOrEqual(1)

    bridge.dispose()
    workspace.dispose()
  })
})

describe('007 — Dynamic Multi-Site TopologyRuntime (Zero Hardcoded Presets, CAS Hot-Amend, Reusable Templates)', () => {
  it('dynamically synthesizes, compiles, mounts, executes, CAS-amends, saves, unmounts, and re-instantiates topologies across two independently connected websites', async () => {
    const cordisCtx = new Context()
    const service = new AmadeusOrchestrationService(cordisCtx, { principalId: 'local-user' })
    const expiresAt = Date.now() + 3_600_000
    const deliveredBySite: Record<string, string[]> = { 'bilibili-room': [], 'discord-lab': [] }

    /* Register core cognition nodes (speech + deliberation). */
    const speechDecl: ComponentDecl = {
      category: 'processing',
      componentId: 'amadeus-speech-composer',
      version: '1.0.0',
      capabilityId: 'cap.cognition.speech-composer',
      execution: 'llm',
      classifications: ['chat-message', 'speech-utterance'],
      inputs: [
        {
          direction: 'in',
          name: 'directTranscript',
          eventType: 'evt.chat.message',
          schema: CHAT_MSG_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'chat-message',
          required: false,
          purpose: 'consume',
        },
      ],
      outputs: [
        {
          direction: 'out',
          name: 'utterance',
          eventType: 'evt.speech.utterance',
          schema: UTTERANCE_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-utterance',
        },
      ],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 2, maxWallMs: 3000, maxTokens: 1024 },
      expiresAt,
    }
    const delibDecl: ComponentDecl = {
      category: 'processing',
      componentId: 'amadeus-deliberation',
      version: '1.0.0',
      capabilityId: 'cap.cognition.deliberation',
      execution: 'llm',
      classifications: ['chat-message', 'speech-intent'],
      inputs: [
        {
          direction: 'in',
          name: 'transcript',
          eventType: 'evt.chat.message',
          schema: CHAT_MSG_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'chat-message',
          required: true,
          purpose: 'observe',
        },
      ],
      outputs: [
        {
          direction: 'out',
          name: 'speechIntent',
          eventType: 'evt.cognition.speech-intent',
          schema: INTENT_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-intent',
        },
      ],
      activations: ['finite'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 2, maxWallMs: 3000, maxTokens: 1024 },
      expiresAt,
    }

    let delibObservedCount = 0
    service.registerComponent(speechDecl, (inputs): Readonly<Record<string, JsonValue>> => {
      const msg = inputs['directTranscript'] as { text: string; correlationId: string; generation: number }
      return {
        utterance: {
          text: `Kurisu[${msg.correlationId}]: ${msg.text}`,
          emotion: 'smile',
          correlationId: msg.correlationId,
          generation: msg.generation,
        },
      }
    })
    service.registerComponent(delibDecl, (inputs): Readonly<Record<string, JsonValue>> => {
      delibObservedCount += 1
      const msg = inputs['transcript'] as { text: string; correlationId: string; generation: number }
      return {
        speechIntent: {
          goalSummary: `obs:${msg.text}`,
          speechDirective: 'keep-fast',
          correlationId: msg.correlationId,
          generation: msg.generation,
        },
      }
    })

    /* Dynamically register TWO brand-new website channel pairs at runtime (zero core presets!). */
    const registerSite = (site: string) => {
      service.registerSource({
        sourceId: `src.site.${site}`,
        version: '1.0.0',
        eventType: 'evt.chat.message',
        schema: CHAT_MSG_SCHEMA,
        classification: 'chat-message',
        maxPayloadBytes: 4096,
        expiresAt,
        delivery: { kind: 'event' },
      })
      service.registerComponent(
        {
          category: 'input-channel',
          componentId: `site-${site}-in`,
          version: '1.0.0',
          capabilityId: `cap.site.${site}.in`,
          sourceId: `src.site.${site}`,
          classifications: ['chat-message'],
          inputs: [],
          outputs: [
            {
              direction: 'out',
              name: 'msg',
              eventType: 'evt.chat.message',
              schema: CHAT_MSG_SCHEMA,
              maxPayloadBytes: 4096,
              classification: 'chat-message',
            },
          ],
          activations: ['finite'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
          expiresAt,
        },
        (): Readonly<Record<string, JsonValue>> => ({
          msg: { text: `ping from ${site}`, correlationId: site, generation: 1 },
        }),
      )
      service.registerComponent(
        {
          category: 'output-channel',
          componentId: `site-${site}-out`,
          version: '1.0.0',
          capabilityId: `cap.site.${site}.out`,
          audienceScope: `site.${site}`,
          classifications: ['speech-utterance'],
          inputs: [
            {
              direction: 'in',
              name: 'utterance',
              eventType: 'evt.speech.utterance',
              schema: UTTERANCE_SCHEMA,
              maxPayloadBytes: 4096,
              classification: 'speech-utterance',
              required: true,
              purpose: 'consume',
            },
          ],
          outputs: [],
          activations: ['finite'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
          expiresAt,
        },
        (inputs): Readonly<Record<string, JsonValue>> => {
          const utt = inputs['utterance'] as { text: string }
          deliveredBySite[site]!.push(utt.text)
          return { delivered: true }
        },
      )
    }

    registerSite('bilibili-room')
    registerSite('discord-lab')

    /* 1. Synthesize & mount fast direct topology for bilibili-room (NO deliberation, NO workspace relations). */
    const synthA = service.synthesizeConstraints({
      goal: '把 bilibili-room 直连语言组件快速回复，不走智能体',
    })
    expect(synthA.ok).toBe(true)
    if (!synthA.ok) return
    const mountA = service.mountTopology({ label: 'B站直连快回', constraints: synthA.constraints })
    expect(mountA.ok).toBe(true)
    expect(mountA.topology?.revision).toBe(1)
    expect(mountA.topology?.selectedCapabilities).toEqual([
      'cap.site.bilibili-room.in',
      'cap.cognition.speech-composer',
      'cap.site.bilibili-room.out',
    ])
    expect(mountA.topology?.pipeline.workspaceRelations).toHaveLength(0)

    const execA1 = await service.executeMountedTopology(mountA.topology!.topologyId)
    expect(execA1.ok).toBe(true)
    expect(deliveredBySite['bilibili-room']).toHaveLength(1)
    expect(delibObservedCount).toBe(0)

    /* 2. CAS hot-amend bilibili-room: stale revision rejected, exact rev#1 upgraded to rev#2 with fan-out observe branch + Workspace & Session relations! */
    const synthA2 = service.synthesizeConstraints({
      goal: '把 bilibili-room 直连语言组件快速回复，同时旁路观察工作空间并支持会话纠偏',
      topologyId: mountA.topology!.topologyId,
      targetSessionId: 'session-live-01',
    })
    expect(synthA2.ok).toBe(true)
    if (!synthA2.ok) return
    const staleAmend = service.amendTopology({
      topologyId: mountA.topology!.topologyId,
      expectedRevision: 99,
      nextConstraints: synthA2.constraints,
    })
    expect(staleAmend.ok).toBe(false)
    expect(staleAmend.code).toBe('revision-mismatch')

    const liveAmend = service.amendTopology({
      topologyId: mountA.topology!.topologyId,
      expectedRevision: 1,
      nextConstraints: synthA2.constraints,
    })
    expect(liveAmend.ok).toBe(true)
    expect(liveAmend.topology?.revision).toBe(2)
    expect(liveAmend.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(liveAmend.topology?.pipeline.edges).toHaveLength(3)
    expect(liveAmend.topology?.pipeline.workspaceRelations).toHaveLength(2)
    expect(liveAmend.topology?.pipeline.sessionRelations).toHaveLength(1)

    const execA2 = await service.executeMountedTopology(mountA.topology!.topologyId)
    expect(execA2.ok).toBe(true)
    expect(deliveredBySite['bilibili-room']).toHaveLength(2)
    expect(delibObservedCount).toBe(1)

    /* 3. Independently synthesize & mount discord-lab, save as reusable template, unmount with 3-state receipts, then re-instantiate! */
    const synthB = service.synthesizeConstraints({ goal: '把 discord-lab 快速直连回复' })
    expect(synthB.ok).toBe(true)
    if (!synthB.ok) return
    const mountB = service.mountTopology({ label: 'Discord直连', constraints: synthB.constraints })
    expect(mountB.ok).toBe(true)
    expect(mountB.topology?.selectedCapabilities).toEqual([
      'cap.site.discord-lab.in',
      'cap.cognition.speech-composer',
      'cap.site.discord-lab.out',
    ])
    const tpl = service.saveTopologyTemplate({
      label: 'Discord快回常用模板',
      constraints: mountB.topology!.constraints,
      sourceTopologyId: mountB.topology!.topologyId,
    })
    expect(service.listTopologyTemplates()).toHaveLength(1)

    const unmounted = service.unmountTopology(mountB.topology!.topologyId)
    expect(unmounted.ok).toBe(true)
    expect(unmounted.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(service.getMountedTopology(mountB.topology!.topologyId)).toBeUndefined()

    const remountB = service.mountTopology({
      topologyId: tpl.constraints.targetPipelineId,
      label: tpl.label,
      constraints: tpl.constraints,
      savedTemplateId: tpl.templateId,
    })
    expect(remountB.ok).toBe(true)
    const execB = await service.executeMountedTopology(remountB.topology!.topologyId)
    expect(execB.ok).toBe(true)
    expect(deliveredBySite['discord-lab']).toHaveLength(1)

    service.workspace.dispose()
  })
})
