/* M2 Stage C-Fix · Group CF-4: Multi-Step Adaptation, Active Attention & Cross-Pipeline Collaboration.
 * Covers all 10 CF-4 RED -> GREEN assertions:
 *  1. High-salience new fact competes and shifts attention
 *  2. Focus shift does NOT automatically send external messages or interrupt user
 *  3. Scoped work-mode modulation adopted by GW -> real control-applied receipt -> exits/restores cleanly without clobbering newer user override
 *  4. Worker failure submits structured StageFeedback so GW proposes a DIFFERENT approach avoiding excludedMethods
 *  5. Same failure with zero new evidence NEVER triggers repeated model calls
 *  6. User mid-flight supplement (steer), pause, takeover, and handback continue from latest state
 *  7. Two pipelines hand off versioned artifact handle cleanly
 *  8. Pipeline A failure/exit leaves independent Pipeline B untouched
 *  9. Cancelled, expired, or stale-generation activities NEVER resurrect
 * 10. Self-driven goal discovery CANNOT reset root lineage budget by forging a fresh lineageId
 */
import { describe, expect, it, vi } from 'vitest'
import { createGlobalWorkspace, createTemporalFoldedPacket } from '../../src/orchestration/index.ts'

describe('M2 Stage C-Fix · CF-4: Multi-Step Adaptation, Active Attention & Cross-Pipeline', () => {
  it('CF4-1 & CF4-2: High-salience fact shifts attention without auto-sending external messages or interrupting user', () => {
    let nowMs = 2_200_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs })
    const externalReplies: unknown[] = []
    ws.onExternalChannelReply((env) => externalReplies.push(env))

    const f1 = ws.focusSpotlight({
      targetId: 'task-bg-1',
      targetKind: 'session',
      label: '常规后台任务',
      salienceScore: 0.4,
      holdMs: 0,
      nowMs,
    })
    expect(f1.ok).toBe(true)

    nowMs += 500
    const f2 = ws.focusSpotlight({
      targetId: 'incident-high-salience',
      targetKind: 'candidate',
      label: '高显著性异常事件',
      salienceScore: 0.95,
      reason: 'high-salience-fact-competed',
      nowMs,
    })
    expect(f2.ok).toBe(true)
    expect(ws.getSpotlight().targetId).toBe('incident-high-salience')
    /* Focus shift alone MUST NOT emit any external outbound message! */
    expect(externalReplies).toHaveLength(0)
    ws.dispose()
  })

  it('CF4-3: Scoped work-mode modulation applies with real control-applied receipt and restores cleanly without clobbering newer user override', async () => {
    let nowMs = 2_200_000_100_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs }) as any
    const appliedModes: string[] = []

    expect(typeof ws.proposeWorkModeModulation).toBe('function')
    expect(typeof ws.applyWorkModeModulation).toBe('function')
    expect(typeof ws.expireOrExitWorkModeModulation).toBe('function')
    expect(typeof ws.recordUserOverride).toBe('function')

    const prop = ws.proposeWorkModeModulation(
      {
        proposalId: 'mod-vision-hi',
        scope: { targetId: 'sensory-vision', kind: 'node', resourceKey: 'sampling-mode' },
        mode: 'high-freq-focus',
        basis: ['ev-user-asked-monitor'],
        budget: { maxDurationMs: 5000 },
        exitConditions: ['ttl-expired', 'target-completed'],
        restoreState: { mode: 'normal-balanced', intervalMs: 4000 },
        basedOnFrameRevision: ws.snapshot().frameRevision,
        generation: 0,
      },
      nowMs,
    )
    expect(prop.ok).toBe(true)

    const applied = await ws.applyWorkModeModulation(
      'mod-vision-hi',
      async (mode: string) => {
        appliedModes.push(mode)
        return { applied: true, detail: `switched-to-${mode}` }
      },
      nowMs + 10,
    )
    expect(applied.ok).toBe(true)
    expect(applied.receipt.state).toBe('control-applied')
    expect(appliedModes).toEqual(['high-freq-focus'])

    /* Case A: Normal exit restores previous state via real control-applied receipt */
    const exited = await ws.expireOrExitWorkModeModulation(
      'mod-vision-hi',
      'target-completed',
      async (restore: Record<string, unknown>) => {
        appliedModes.push(String(restore.mode))
        return { applied: true, detail: 'restored' }
      },
      nowMs + 1000,
    )
    expect(exited.ok).toBe(true)
    expect(exited.restored).toBe(true)
    expect(exited.receipt.state).toBe('control-applied')
    expect(appliedModes).toEqual(['high-freq-focus', 'normal-balanced'])

    /* Case B: Newer user override during active modulation MUST NOT be clobbered on exit! */
    const prop2 = ws.proposeWorkModeModulation(
      {
        proposalId: 'mod-vision-hi-2',
        scope: { targetId: 'sensory-vision', kind: 'node', resourceKey: 'sampling-mode' },
        mode: 'high-freq-focus',
        basis: ['ev-2'],
        budget: { maxDurationMs: 2000 },
        exitConditions: ['ttl-expired'],
        restoreState: { mode: 'normal-balanced' },
        basedOnFrameRevision: ws.snapshot().frameRevision,
        generation: 0,
      },
      nowMs + 2000,
    )
    expect(prop2.ok).toBe(true)
    await ws.applyWorkModeModulation('mod-vision-hi-2', async () => ({ applied: true }), nowMs + 2010)

    /* User explicitly overrides sampling mode to manual-paused while modulation is active */
    ws.recordUserOverride('sensory-vision', { mode: 'manual-paused' }, nowMs + 2500)

    const restoreSpy = vi.fn(async () => ({ applied: true }))
    const exitAfterOverride = await ws.expireOrExitWorkModeModulation(
      'mod-vision-hi-2',
      'ttl-expired',
      restoreSpy,
      nowMs + 4500,
    )
    expect(exitAfterOverride.ok).toBe(true)
    expect(exitAfterOverride.restored).toBe(false)
    expect(exitAfterOverride.reason).toBe('preserved-newer-user-override')
    expect(restoreSpy).not.toHaveBeenCalled()
    ws.dispose()
  })

  it('CF4-4 & CF4-5: Structured StageFeedback steers GW to a different approach; identical failure with zero new evidence never burns model calls', async () => {
    let nowMs = 2_200_000_200_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs }) as any

    expect(typeof ws.submitStageFeedback).toBe('function')
    expect(typeof ws.getStageFeedbackHistory).toBe('function')

    const fb1 = ws.submitStageFeedback(
      {
        feedbackId: 'fb-1',
        taskId: 'task-deploy',
        activityId: 'act-deploy',
        stageId: 'stage-build',
        stageGoal: '构建可执行产物',
        acceptanceCriteria: ['退出码为 0', '产物存在'],
        completedActions: ['运行方案 A 编译脚本'],
        localResults: ['退出码 1：缺少工具链 A'],
        evidenceHandleIds: ['ev-log-a1'],
        excludedMethods: ['method-a-toolchain'],
        blockerCategory: 'env',
        actualCost: { steps: 3, wallMs: 4200 },
        remainingBudget: { steps: 12, wallMs: 55_800 },
        nextStepCandidates: ['method-b-portable-compiler'],
        failureSignature: 'missing-toolchain-a',
        generation: 0,
      },
      nowMs,
    )
    expect(fb1.ok).toBe(true)
    expect(fb1.accepted).toBe(true)
    expect(fb1.suppressModelTrigger).toBe(false)

    /* Duplicate identical failure with ZERO new evidence -> MUST be suppressed! */
    const fbDup = ws.submitStageFeedback(
      {
        feedbackId: 'fb-1-dup',
        taskId: 'task-deploy',
        activityId: 'act-deploy',
        stageId: 'stage-build',
        stageGoal: '构建可执行产物',
        acceptanceCriteria: ['退出码为 0', '产物存在'],
        completedActions: ['再次运行方案 A 编译脚本'],
        localResults: ['退出码 1：缺少工具链 A'],
        evidenceHandleIds: ['ev-log-a1'],
        excludedMethods: ['method-a-toolchain'],
        blockerCategory: 'env',
        actualCost: { steps: 1, wallMs: 1200 },
        remainingBudget: { steps: 11, wallMs: 54_600 },
        nextStepCandidates: ['method-b-portable-compiler'],
        failureSignature: 'missing-toolchain-a',
        generation: 0,
      },
      nowMs + 500,
    )
    expect(fbDup.ok).toBe(true)
    expect(fbDup.accepted).toBe(false)
    expect(fbDup.code).toBe('duplicate-failure-no-new-evidence')
    expect(fbDup.suppressModelTrigger).toBe(true)

    /* GW reads structured stage feedback & chooses a different method excluding method-a-toolchain */
    const history = ws.getStageFeedbackHistory('task-deploy')
    expect(history).toHaveLength(1)
    expect(history[0].excludedMethods).toContain('method-a-toolchain')
    expect(history[0].nextStepCandidates).toContain('method-b-portable-compiler')

    const modelSpy = vi.fn(async () => ({
      action: 'continue-goal' as const,
      nextGoal: '改用方案 B 便携编译器完成构建',
      routeInstruction: `跳过已排除方案(${history[0].excludedMethods.join(',')})，执行 ${history[0].nextStepCandidates[0]}`,
      reason: 'switched-approach-from-stage-feedback',
    }))
    const decision = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'session-blocked',
      sourceId: 'act-deploy',
      summary: '方案 A 因环境缺工具链失败',
      evidenceHandleIds: ['ev-log-a1'],
      lineageId: 'lin-deploy-1',
      nowMs: nowMs + 600,
      proposeNextStep: modelSpy,
    })
    expect(decision.ok).toBe(true)
    expect(decision.action).toBe('continue-goal')
    expect(decision.routerDirective?.instruction).toContain('method-b-portable-compiler')
    expect(modelSpy).toHaveBeenCalledTimes(1)
    ws.dispose()
  })

  it('CF4-6: User mid-flight steer, pause, takeover, and handback continue from latest state', () => {
    let nowMs = 2_200_000_300_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs }) as any

    expect(typeof ws.applyUserIntervention).toBe('function')
    expect(typeof ws.getActivityInterventionState).toBe('function')

    const s1 = ws.applyUserIntervention({
      activityId: 'act-research',
      kind: 'steer',
      instruction: '优先核验 Windows 平台兼容性',
      snapshot: { step: 2, note: '已完成 Linux 检查' },
      nowMs,
    })
    expect(s1.ok).toBe(true)
    expect(ws.getActivityInterventionState('act-research')?.controlState).toBe('running')
    expect(ws.getActivityInterventionState('act-research')?.latestInstruction).toContain('Windows')

    ws.applyUserIntervention({ activityId: 'act-research', kind: 'pause', nowMs: nowMs + 100 })
    expect(ws.getActivityInterventionState('act-research')?.controlState).toBe('paused')

    ws.applyUserIntervention({
      activityId: 'act-research',
      kind: 'takeover',
      snapshot: { step: 3, userDone: '手工确认驱动版本' },
      nowMs: nowMs + 200,
    })
    expect(ws.getActivityInterventionState('act-research')?.controlState).toBe('user-takeover')

    const hb = ws.applyUserIntervention({
      activityId: 'act-research',
      kind: 'handback',
      instruction: '接着从第 3 步继续收尾',
      snapshot: { step: 3, userDone: '手工确认驱动版本' },
      nowMs: nowMs + 300,
    })
    expect(hb.ok).toBe(true)
    const state = ws.getActivityInterventionState('act-research')
    expect(state?.controlState).toBe('running')
    expect(state?.latestSnapshot).toEqual({ step: 3, userDone: '手工确认驱动版本' })
    expect(state?.latestInstruction).toContain('第 3 步')
    ws.dispose()
  })

  it('CF4-7, CF4-8 & CF4-9: Cross-pipeline versioned handoff succeeds; Pipeline A failure isolates Pipeline B; cancelled/stale activity never resurrects', () => {
    let nowMs = 2_200_000_400_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs }) as any

    expect(typeof ws.handoffArtifactBetweenPipelines).toBe('function')
    expect(typeof ws.terminatePipelineActivity).toBe('function')

    ws.registerArtifactHandle({
      handleId: 'art-pipe-a-v2',
      modality: 'text',
      mimeType: 'application/json',
      bytes: 256,
      sourceComponentId: 'pipe-a',
      trustDomain: 'local-foreground',
      availableRepresentations: ['raw'],
      summary: 'Pipeline A 产出结构化摘要 v2',
      capturedAt: nowMs,
      expiresAt: nowMs + 600_000,
    })

    const ho = ws.handoffArtifactBetweenPipelines({
      fromPipelineId: 'pipe-a',
      toPipelineId: 'pipe-b',
      handleId: 'art-pipe-a-v2',
      version: 2,
      summary: '交付清洗结果 v2 给下游管线 B',
      nowMs,
    })
    expect(ho.ok).toBe(true)
    expect(ho.version).toBe(2)

    /* Pipeline B received the versioned handoff in its isolated bucket */
    const bPackets = ws.listTemporalBucketPackets('pipeline:pipe-b')
    expect(bPackets.some((p: any) => p.expandRef?.handleId === 'art-pipe-a-v2' && p.folded.summary.includes('v2'))).toBe(true)

    /* Pipeline A fails/cancels -> Pipeline B stays completely untouched! */
    const termA = ws.terminatePipelineActivity('pipe-a', 'failed', nowMs + 50)
    expect(termA.ok).toBe(true)
    expect(ws.listTemporalBucketPackets('pipeline:pipe-b').length).toBeGreaterThanOrEqual(1)

    /* Terminated Pipeline A MUST NOT resurrect via a stale handoff or stale-generation packet! */
    const resurrectHandoff = ws.handoffArtifactBetweenPipelines({
      fromPipelineId: 'pipe-a',
      toPipelineId: 'pipe-b',
      handleId: 'art-pipe-a-v2',
      version: 3,
      nowMs: nowMs + 100,
    })
    expect(resurrectHandoff.ok).toBe(false)
    expect(resurrectHandoff.code).toBe('pipeline-terminated')

    /* Advance workspace generation -> stale generation temporal packet is strictly rejected */
    ws.advanceGeneration(2, nowMs + 120)
    const stalePkt = ws.submitTemporalPacket(
      createTemporalFoldedPacket({
        tier: 'component-gw',
        nodeId: 'pipe-a',
        messageId: 'msg-stale-gen',
        correlationId: 'corr-stale',
        generation: 1,
        observedAt: nowMs + 130,
        expiresAt: nowMs + 600_000,
        stage: 'zombie',
        summary: '旧代次僵尸消息',
        provenance: 'tool',
      }),
      { bucketKey: 'pipeline:pipe-a', nowMs: nowMs + 130 },
    )
    expect(stalePkt.ok).toBe(false)
    expect(stalePkt.code).toBe('stale-generation')
    ws.dispose()
  })

  it('CF4-10: Self-driven goal discovery CANNOT reset root lineage budget by forging a fresh lineageId', async () => {
    let nowMs = 2_200_000_500_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs })

    const r1 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'session-completed',
      sourceId: 'worker-root',
      summary: '根任务完成阶段 1',
      lineageId: 'lin-root-strict',
      maxLineageDepth: 2,
      maxRunsPerLineage: 2,
      nowMs,
      proposeNextStep: () => ({ action: 'continue-goal', nextGoal: '推进阶段 2', routeInstruction: '继续', reason: 'step-2' }),
    })
    expect(r1.ok).toBe(true)

    /* Self-thought #1 attempts to forge a brand-new lineageId 'lin-forged-fresh-1' -> still billed against root! */
    const r2 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'self-thought',
      originatedFromSelfDriven: true,
      parentDecisionId: r1.decisionId,
      sourceId: r1.decisionId,
      summary: '自驱思考尝试新建 root 1',
      lineageId: 'lin-forged-fresh-1',
      maxLineageDepth: 2,
      maxRunsPerLineage: 2,
      nowMs: nowMs + 100,
      proposeNextStep: () => ({ action: 'continue-goal', nextGoal: '推进阶段 3', routeInstruction: '继续', reason: 'step-3' }),
    })
    expect(r2.ok).toBe(true)

    /* Self-thought #2 tries AGAIN with another forged lineageId -> MUST hit lineage-budget-exhausted! */
    const r3 = await ws.evaluateSelfDrivenGoal({
      triggerKind: 'self-thought',
      originatedFromSelfDriven: true,
      parentDecisionId: r2.decisionId,
      sourceId: r2.decisionId,
      summary: '自驱思考尝试新建 root 2',
      lineageId: 'lin-forged-fresh-2',
      maxLineageDepth: 2,
      maxRunsPerLineage: 2,
      nowMs: nowMs + 200,
      proposeNextStep: () => ({ action: 'continue-goal', nextGoal: '无限续跑', routeInstruction: '永动', reason: 'perpetual' }),
    })
    expect(r3.ok).toBe(false)
    expect(r3.code).toBe('lineage-budget-exhausted')
    ws.dispose()
  })
})
