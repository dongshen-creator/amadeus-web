/* Tests for Pipecat/LiveKit-inspired Situational Self-Reconfiguring Pipeline, ParallelFramePipeline, natural spoken steering route gate, and single-prompt/idle-fallback DSH session steering. */
import { describe, expect, it, vi } from 'vitest'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  ParallelFramePipeline,
  SELF_PIPELINE_TOPOLOGY_ID,
} from '../../src/orchestration/self-pipeline.ts'
import {
  evaluateRouteGate,
  evaluateSemanticBargeIn,
  selectSessionStrategy,
} from '../../src/orchestration/route-gate.ts'
import { createReceipt } from '../../src/orchestration/envelope.ts'
import type { ComponentDecl, Schema, SourceDecl } from '../../src/orchestration/ir.ts'

const NOW = 1_800_000_000_000
const FUTURE = NOW + 3_600_000

const TEXT_SCHEMA: Schema = {
  type: 'object',
  properties: {
    text: { type: 'string', maxLength: 1024 },
  },
  required: ['text'],
  additionalProperties: false,
}

function mountMinimalAmadeusCatalog(svc: AmadeusOrchestrationService): void {
  const src: SourceDecl = {
    sourceId: 'src.ui.chat',
    version: '1.0.0',
    eventType: 'text.utterance',
    schema: TEXT_SCHEMA,
    classification: 'local-text',
    maxPayloadBytes: 4096,
    expiresAt: FUTURE,
    delivery: { kind: 'event' },
  }
  svc.registerSource(src)

  const inputComp: ComponentDecl = {
    componentId: 'ui-chat-in',
    capabilityId: 'cap.ui.chat.in',
    version: '1.0.0',
    category: 'input-channel',
    sourceId: 'src.ui.chat',
    classifications: ['local-text'],
    activations: ['finite'],
    inputs: [],
    outputs: [
      {
        direction: 'out',
        name: 'out',
        eventType: 'text.utterance',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'local-text',
      },
    ],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
    expiresAt: FUTURE,
  }
  const delibComp: ComponentDecl = {
    componentId: 'deliberation',
    capabilityId: 'cap.cognition.deliberation',
    version: '1.0.0',
    category: 'processing',
    execution: 'llm',
    classifications: ['local-text', 'speech-intent'],
    activations: ['finite'],
    inputs: [
      {
        direction: 'in',
        name: 'in',
        purpose: 'observe',
        required: true,
        eventType: 'text.utterance',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'local-text',
      },
    ],
    outputs: [
      {
        direction: 'out',
        name: 'intent',
        eventType: 'speech.intent',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-intent',
      },
    ],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 2048 },
    expiresAt: FUTURE,
  }
  const speechComp: ComponentDecl = {
    componentId: 'speech-composer',
    capabilityId: 'cap.cognition.speech-composer',
    version: '1.0.0',
    category: 'processing',
    execution: 'llm',
    classifications: ['local-text', 'speech-utterance'],
    activations: ['finite'],
    inputs: [
      {
        direction: 'in',
        name: 'in',
        purpose: 'consume',
        required: true,
        eventType: 'text.utterance',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'local-text',
      },
    ],
    outputs: [
      {
        direction: 'out',
        name: 'reply',
        eventType: 'speech.text',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-utterance',
      },
    ],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 2048 },
    expiresAt: FUTURE,
  }
  const outComp: ComponentDecl = {
    componentId: 'ui-chat-out',
    capabilityId: 'cap.ui.chat.out',
    version: '1.0.0',
    category: 'output-channel',
    audienceScope: 'foreground',
    classifications: ['speech-utterance'],
    activations: ['finite'],
    inputs: [
      {
        direction: 'in',
        name: 'in',
        purpose: 'consume',
        required: true,
        eventType: 'speech.text',
        schema: TEXT_SCHEMA,
        maxPayloadBytes: 4096,
        classification: 'speech-utterance',
      },
    ],
    outputs: [],
    control: { context: true, receipt: true, cancel: true, quiescent: true },
    budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
    expiresAt: FUTURE,
  }

  svc.registerComponent(inputComp, async (inputs) => ({
    out: { text: String(inputs['text'] ?? '检查收件箱。准备删除旧邮件。') },
  }))
  svc.registerComponent(delibComp, async (inputs) => ({ intent: inputs['in'] ?? { text: '' } }))
  svc.registerComponent(speechComp, async (inputs) => ({ reply: inputs['in'] ?? { text: '' } }))
  svc.registerComponent(outComp, async (inputs) => ({ delivered: inputs['in'] ?? { text: '' } }))
}

describe('Pipecat/LiveKit-inspired Self-Pipeline & Spoken Session Steering', () => {
  it('ParallelFramePipeline runs branches concurrently, propagates priority InterruptionFrame, and drops stale generations', async () => {
    let gen = 1
    const pipe = new ParallelFramePipeline({
      principalId: 'local-user',
      getGeneration: () => gen,
    })

    const controlEvents: string[] = []
    pipe.addBranch({
      stageId: 'branch-speech',
      onData: async (frame) => ({ stageId: 'branch-speech', ok: true, output: `said:${String(frame.payload)}` }),
      onControl: (frame) => {
        controlEvents.push(`speech:${frame.kind}`)
        return createReceipt({
          state: 'quiescent',
          receiptId: `r-speech-${frame.frameId}`,
          requestMessageId: frame.frameId,
          correlationId: frame.correlationId,
          participantId: 'branch-speech',
          targetId: 'branch-speech',
          frameRevision: 0,
          generation: frame.generation,
          recordedAt: frame.recordedAt,
          reason: 'drained',
        })
      },
    })
    pipe.addBranch({
      stageId: 'branch-steer',
      onData: async (frame) => ({ stageId: 'branch-steer', ok: true, output: `steered:${String(frame.payload)}` }),
      onControl: (frame) => {
        controlEvents.push(`steer:${frame.kind}`)
        return createReceipt({
          state: 'control-applied',
          receiptId: `r-steer-${frame.frameId}`,
          requestMessageId: frame.frameId,
          correlationId: frame.correlationId,
          participantId: 'branch-steer',
          targetId: 'branch-steer',
          frameRevision: 0,
          generation: frame.generation,
          recordedAt: frame.recordedAt,
          reason: 'applied',
        })
      },
    })

    const run1 = await pipe.runParallel({
      plane: 'data',
      frameId: 'df-1',
      kind: 'utterance',
      generation: 1,
      correlationId: 'corr-1',
      recordedAt: NOW,
      payload: '改一下方向',
    })
    expect(run1.abortedByGeneration).toBe(false)
    expect(run1.results).toHaveLength(2)
    expect(run1.results.every((r) => r.ok)).toBe(true)

    gen = 2
    const receipts = pipe.broadcastControl({
      plane: 'control',
      frameId: 'cf-int-1',
      kind: 'InterruptionFrame',
      generation: 2,
      correlationId: 'corr-2',
      recordedAt: NOW + 100,
      priority: 'immediate',
      reason: 'user-barge-in',
    })
    expect(controlEvents).toEqual(['speech:InterruptionFrame', 'steer:InterruptionFrame'])
    expect(receipts).toHaveLength(2)

    /* Stale generation=1 data frame must be immediately dropped without executing branches. */
    const staleRun = await pipe.runParallel({
      plane: 'data',
      frameId: 'df-stale',
      kind: 'utterance',
      generation: 1,
      correlationId: 'corr-1',
      recordedAt: NOW + 200,
      payload: 'stale',
    })
    expect(staleRun.abortedByGeneration).toBe(true)
    expect(staleRun.results).toHaveLength(0)
  })

  it('SituationalTopologyController dynamically compiles & CAS-amends Amadeus self-pipeline across chat, steering, vision, and checkpoint situations', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'local-user', personaId: 'amadeus' })
    mountMinimalAmadeusCatalog(svc)

    const r1 = svc.reconfigureSelfTopology({
      routeMode: 'fast-direct',
      interactionMode: 'text',
      nowMs: NOW,
    })
    expect(r1.changed).toBe(true)
    expect(r1.snapshot.profile).toBe('direct-speech')
    expect(r1.snapshot.revision).toBe(1)
    expect(r1.snapshot.mountedTopology?.topologyId).toBe(SELF_PIPELINE_TOPOLOGY_ID)
    expect(r1.snapshot.mountedTopology?.revision).toBe(1)

    const r2 = svc.reconfigureSelfTopology({
      routeMode: 'hybrid-orchestrated',
      steeringHint: true,
      targetSessionId: 'sess-alpha-01',
      nowMs: NOW + 1000,
    })
    expect(r2.changed).toBe(true)
    expect(r2.snapshot.profile).toBe('parallel-session-steer')
    expect(r2.snapshot.revision).toBe(2)
    expect(r2.snapshot.mountedTopology?.revision).toBe(2)
    expect(r2.snapshot.branches.some((b) => b.role === 'deliberation-steer')).toBe(true)
    expect(r2.snapshot.mountedTopology?.pipeline.sessionRelations.length).toBeGreaterThanOrEqual(1)

    const r3 = svc.reconfigureSelfTopology({
      routeMode: 'fast-direct',
      hasVisualObservation: true,
      nowMs: NOW + 2000,
    })
    expect(r3.changed).toBe(true)
    expect(r3.snapshot.profile).toBe('vision-sensory-attached')
    expect(r3.snapshot.branches.some((b) => b.role === 'sensory-vision')).toBe(true)

    const ctrl = svc.dispatchControlFrame({
      kind: 'SteeringFrame',
      reason: 'steered:sess-alpha-01',
      nowMs: NOW + 2500,
    })
    expect(ctrl.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(ctrl.snapshot.lastControlFrame?.kind).toBe('SteeringFrame')
    expect(ctrl.snapshot.history.length).toBe(3)

    svc.workspace.dispose()
  })

  it('evaluateRouteGate avoids hardcoded business/persona regex swallowing (K6) and only uses fast-direct when explicitly requested via preferFastDirect', () => {
    const explicitFast = evaluateRouteGate({ text: '今天天气真好呀', preferFastDirect: true })
    expect(explicitFast.mode).toBe('fast-direct')
    expect(explicitFast.steeringHint).toBe(false)

    /* Without explicit preferFastDirect, utterances delegate safely to ControlPlanePlanner instead of being swallowed by domain regex. */
    for (const utterance of [
      '今天天气真好呀',
      '不对，你理解错了，去看一下刚才那个对话然后改一下走向',
      '先别这么做，换个思路改成只总结重点',
      '用 wife 工具展示一下',
      '去看看桌面上有什么',
      '操作一下浏览器',
      '调用插件干活',
      '帮我把当前工作区目录列出来看看里面有什么东西',
    ]) {
      const dec = evaluateRouteGate({ text: utterance })
      expect(dec.mode).toBe('hybrid-orchestrated')
      expect(dec.needsDeliberation).toBe(true)
    }
  })

  it('steerDshTask sends exactly ONE mode=steer prompt for running external sessions (no double-prompt) and falls back to mode=queue for idle sessions', async () => {
    const promptCalls: Array<{ sessionId: string; mode: string; text: string }> = []
    let idleResolver: (() => void) | undefined
    const mockAgents = new Map<string, { id: string; session: { deriveMessages: () => unknown[] }; whenIdle: () => Promise<void> }>()
    mockAgents.set('sess-idle-1', {
      id: 'sess-idle-1',
      session: { deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: '已按新方向完成总结' }] }] },
      whenIdle: () => new Promise<void>((resolve) => { idleResolver = resolve }),
    })

    const ctx = new Context()
    const fakeSessionController = {
      create: vi.fn(async () => ({ sessionId: 'sess-new' })),
      list: vi.fn(async () => ({ items: [] })),
      prompt: vi.fn(async (req: { sessionId: string; mode?: string; content: Array<{ text?: string }> }) => {
        promptCalls.push({
          sessionId: req.sessionId,
          mode: req.mode ?? 'queue',
          text: req.content?.[0]?.text ?? '',
        })
      }),
    }
    ;(ctx as unknown as { provide: (name: string, val: unknown) => void }).provide('sessionController', fakeSessionController)
    ;(ctx as unknown as { provide: (name: string, val: unknown) => void }).provide('agents', {
      get: (id: string) => mockAgents.get(id),
    })

    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'local-user', personaId: 'amadeus' })
    svc.setActiveClientSessionId('sess-idle-1')

    /* Case 1: Idle/manual DSH session -> must use mode='queue' exactly once to wake & redirect it! */
    const revIdle = await svc.reviseIntentAndSteer({
      goal: '改成只总结重点',
      sessionId: 'active',
      steerText: '请改成只总结重点',
    })
    expect(revIdle.ok).toBe(true)
    if (revIdle.ok) {
      expect(revIdle.value.steeredSessionId).toBe('sess-idle-1')
      expect(revIdle.value.steerError).toBeNull()
    }
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]?.sessionId).toBe('sess-idle-1')
    expect(promptCalls[0]?.mode).toBe('queue')

    /* Case 2: Now sess-idle-1 IS running (task active) -> steering again must send EXACTLY ONE mode='steer' prompt! */
    const steerRunning = await svc.steerDshTask({
      sessionId: 'sess-idle-1',
      text: '顺便把第三条去掉',
    })
    expect(steerRunning.ok).toBe(true)
    expect(promptCalls).toHaveLength(2)
    expect(promptCalls[1]?.mode).toBe('steer')

    if (idleResolver) idleResolver()
    svc.workspace.dispose()
  })

  it('evaluateSemanticBargeIn filters Whisper prompt-echo hallucinations, preserves listener backchannels, stops cleanly on stop-only, and interrupts on substantive turns', () => {
    const hall = evaluateSemanticBargeIn({
      text: '词１ 以下是普通话简体中文日常对话，',
      isSpeaking: true,
    })
    expect(hall.decision).toBe('ignore-backchannel')
    expect(hall.shouldInterrupt).toBe(false)
    expect(hall.shouldSendTurn).toBe(false)

    const backchannel = evaluateSemanticBargeIn({ text: '嗯嗯，继续', isSpeaking: true })
    expect(backchannel.decision).toBe('ignore-backchannel')
    expect(backchannel.shouldInterrupt).toBe(false)
    expect(backchannel.shouldSendTurn).toBe(false)

    const stopOnly = evaluateSemanticBargeIn({ text: '停一下', isSpeaking: true })
    expect(stopOnly.decision).toBe('stop-only')
    expect(stopOnly.shouldInterrupt).toBe(true)
    expect(stopOnly.shouldSendTurn).toBe(false)

    const substantive = evaluateSemanticBargeIn({ text: '不对，改成只看今天的邮件', isSpeaking: true })
    expect(substantive.decision).toBe('interrupt-and-respond')
    expect(substantive.shouldInterrupt).toBe(true)
    expect(substantive.shouldSendTurn).toBe(true)
  })

  it('selectSessionStrategy dialectically chooses between reusing a warm related session and creating an isolated new session', () => {
    const sessions = [
      {
        sessionId: 'sess-mail-patrol',
        title: '上科大邮箱巡检与清理',
        cwd: '<LOCAL_TOOLS_DIR>',
        running: false,
        updatedAt: NOW - 10 * 60_000,
      },
      {
        sessionId: 'sess-busy-build',
        title: '编译测试任务',
        cwd: '<AMADEUS_REPO>',
        running: true,
        updatedAt: NOW - 60_000,
      },
    ]

    /* Same workspace + topic overlap -> reuse existing session! */
    const reuse = selectSessionStrategy({
      userText: '顺便把上科大邮箱里未读的讲座邮件筛选出来',
      selectedWorkspacePath: '<LOCAL_TOOLS_DIR>',
      activeClientSessionId: 'sess-mail-patrol',
      sessions,
      policy: 'dialectical',
      nowMs: NOW,
    })
    expect(reuse.strategy).toBe('reuse-existing')
    expect(reuse.targetSessionId).toBe('sess-mail-patrol')

    /* Unrelated new topic while another session is running -> create new isolated session! */
    const fresh = selectSessionStrategy({
      userText: '帮我研究一下量子纠缠实验论文并整理笔记',
      selectedWorkspacePath: 'D:\\research-notes',
      activeClientSessionId: null,
      sessions,
      policy: 'dialectical',
      nowMs: NOW,
    })
    expect(fresh.strategy).toBe('create-new')
    expect(fresh.targetSessionId).toBeNull()

    /* Explicit fresh-start request always creates new session even with topic overlap. */
    const forcedNew = selectSessionStrategy({
      userText: '新开一个独立会话查上科大邮箱',
      selectedWorkspacePath: '<LOCAL_TOOLS_DIR>',
      activeClientSessionId: 'sess-mail-patrol',
      sessions,
      policy: 'dialectical',
      nowMs: NOW,
    })
    expect(forcedNew.strategy).toBe('create-new')
  })

  it('dynamically composes a 3-specialist multi-component pipeline WITHOUT generic speech-composer or deliberation and executes end-to-end', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'local-user', personaId: 'amadeus' })
    mountMinimalAmadeusCatalog(svc)

    const specUrl = pathToFileURL('<AMADEUS_STUDIO_ROOT>\\amadeus-specialized-workers\\index.js').href
    const specMod = (await import(specUrl)) as { name: string; apply: (c: Context) => void }
    ctx.plugin(specMod)
    await new Promise((r) => setTimeout(r, 10))
    expect(svc.registeredComponentCount()).toBe(7)

    const synth = svc.synthesizeConstraints({
      goal: '不走通用对话，编排 structured-extractor、risk-auditor、briefing-renderer 专职组件完成结构化抽取与风险审计',
      topologyId: 'pipe.specialist.audit',
      excludeGenericDialog: true,
    })
    expect(synth.ok).toBe(true)
    if (!synth.ok) return

    const mounted = svc.mountTopology({
      topologyId: 'pipe.specialist.audit',
      label: '多专职组件协同审计管线',
      constraints: synth.constraints,
      nowMs: NOW,
    })
    if (!mounted.ok) {
      throw new Error(JSON.stringify(mounted.assembled))
    }
    expect(mounted.ok).toBe(true)
    expect(mounted.topology?.selectedCapabilities).toEqual([
      'cap.ui.chat.in',
      'cap.worker.structured-extractor',
      'cap.worker.risk-auditor',
      'cap.worker.briefing-renderer',
      'cap.ui.chat.out',
    ])
    expect(mounted.topology?.selectedCapabilities).not.toContain('cap.cognition.speech-composer')
    expect(mounted.topology?.selectedCapabilities).not.toContain('cap.cognition.deliberation')

    const execRes = await svc.executeMountedTopology('pipe.specialist.audit', {
      text: '检查收件箱。准备删除旧邮件。',
    })
    expect(execRes.ok).toBe(true)
    const outText = JSON.stringify(execRes.outputs ?? {})
    expect(outText).toContain('[高风险待确认]')
    expect(outText).toContain('共抽取 2 条要点')

    svc.workspace.dispose()
  })
})
