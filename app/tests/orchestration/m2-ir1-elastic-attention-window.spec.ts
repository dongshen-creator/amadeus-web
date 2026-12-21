/* Spec 025 / Spec 026 Group G0 (IR-1): Elastic Attention Window (EAW-1), Unified Lifecycle Eviction & Honest Cross-Pipeline Handoff.
 * Verifies all IR-1 & G0 RED -> GREEN requirements:
 *  IR1-01 & IR1-02: Continuous Chinese activities, completed records & timeless situations cross legacy 16949B cleanly without write starvation
 *  IR1-03 & IR1-04: Historical oversized state (16949B & > hardCeilingBytes) recovers preserving critical commitments; cleanup/cancel/stop always make progress
 *  IR1-05, IR1-06 & IR1-07: Interleaved TemporalPacket + standard envelope stays atomic; multi-channel workload bursts >16KB legally & shrinks after shrinkGraceMs
 *  IR1-08 & IR1-09: Extreme pressure preserves L0/L1 commitments & conflicts; single oversized envelope (> maxEnvelopeBytes) & secret:true still rejected
 *  IR1-10: 10,000+ mixed-event repeatable stress regression (past live frameRevision=7556) with strictly bounded Maps (zero leak migration)
 *  IR1-11 & IR1-12: Illegal EAW configs refuse startup; explicit legacy 16KB config honored; decoupled Language/Router/Worker projections in p95 <= 25ms
 *  G0-Handoff: Cross-pipeline artifact handoff checks real submitTemporalPacket result (never false-ok when rejected) and separates published/admitted/applied/completed
 */
import { describe, expect, it } from 'vitest'
import {
  ELASTIC_ATTENTION_WINDOW_DEFAULTS,
  ENVELOPE_PROTOCOL_VERSION,
  createGlobalWorkspace,
  createTemporalFoldedPacket,
  utf8ByteLength,
  type EnvelopeKind,
  type MessageEnvelope,
  type ProvenanceKind,
} from '../../src/orchestration/index.ts'

function mkEnv<T>(
  id: string,
  kind: EnvelopeKind,
  payload: T,
  nowMs: number,
  extra: Partial<Omit<MessageEnvelope<T>, 'provenance'>> & { readonly provenanceKind?: ProvenanceKind } = {},
): MessageEnvelope<T> {
  return {
    protocolVersion: ENVELOPE_PROTOCOL_VERSION,
    messageId: id,
    correlationId: extra.correlationId ?? `corr-${id}`,
    causationId: extra.causationId ?? null,
    principalId: 'amadeus-primary',
    participantId: extra.participantId ?? 'worker-a',
    sessionId: extra.sessionId ?? 'sess-a',
    personaId: extra.personaId ?? 'amadeus',
    generation: extra.generation ?? 0,
    kind,
    provenance: {
      kind: extra.provenanceKind ?? 'tool',
      originId: `orig-${id}`,
      evidenceIds: [`ev-${id}`],
      summary: `summary-${id}`,
    },
    classification: extra.classification ?? 'local-text',
    occurredAt: nowMs,
    recordedAt: nowMs,
    expiresAt: extra.expiresAt ?? nowMs + 600_000,
    taskId: extra.taskId ?? null,
    taskRevision: extra.taskRevision ?? null,
    frameRevision: extra.frameRevision ?? 0,
    payload,
  }
}

describe('Spec 026 · G0 (IR-1): Elastic Attention Window, Unified Eviction & Honest Handoff', () => {
  it('IR1-01 & IR1-02: Continuous Chinese activities, completed items & timeless situations exceed legacy 16949B cleanly without write starvation', () => {
    let nowMs = 2_500_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })

    expect(ELASTIC_ATTENTION_WINDOW_DEFAULTS.softTargetBytes).toBe(32_768)
    expect(ELASTIC_ATTENTION_WINDOW_DEFAULTS.burstMaxBytes).toBe(98_304)
    expect(ELASTIC_ATTENTION_WINDOW_DEFAULTS.hardCeilingBytes).toBe(131_072)

    /* Push 40 Chinese activities (half completed, half active) + 40 timeless situations -> well past 16949B tentative! */
    for (let i = 0; i < 40; i += 1) {
      nowMs += 100
      const res = ws.submitActivity(
        mkEnv(
          `act-msg-${i}`,
          'context',
          {
            activityId: `act-${i}`,
            status: i < 20 ? 'completed' : 'running',
            summary: `中文长程执行阶段 ${i}：正在核验多通道依赖与工作空间回执一致性并记录当前进展细节`,
          },
          nowMs,
          { taskId: `task-${i}`, taskRevision: 1 },
        ),
        nowMs,
      )
      expect(res.ok).toBe(true)
    }

    for (let i = 0; i < 40; i += 1) {
      nowMs += 100
      const res = ws.submitSituationItem(
        mkEnv(
          `sit-msg-${i}`,
          'context',
          {
            itemId: `sit-${i}`,
            subject: `长期观察情境主题_${i}：未显式设置短期过期时间的中文工作环境事实快照说明`,
            validFrom: nowMs,
            validUntil: Number.MAX_SAFE_INTEGER,
            conflictKey: null,
            status: 'active',
          },
          nowMs,
          { provenanceKind: 'fact' },
        ),
        nowMs,
      )
      expect(res.ok).toBe(true)
    }

    const intentRes = ws.submitIntent(
      mkEnv(
        'intent-after-16k',
        'context',
        {
          intentId: 'intent-live-1',
          goal: '继续监控后台构建并按阶段向用户汇报已核实进展',
          constraints: { mode: 'continuous' },
          status: 'active',
        },
        nowMs + 50,
        { provenanceKind: 'user' },
      ),
      nowMs + 50,
    )
    expect(intentRes.ok).toBe(true)

    const metrics = ws.getAttentionWindowMetrics(nowMs + 50)
    expect(metrics.currentFrameBytes).toBeLessThanOrEqual(metrics.hardCeilingBytes)
    expect(metrics.hardCeilingBytes).toBe(131_072)
    expect(ws.snapshot().intents.some((it) => it.intentId === 'intent-live-1')).toBe(true)
    ws.dispose()
  })

  it('IR1-03 & IR1-04: Recovers historical 16949B & >hardCeilingBytes states without wiping commitments; completion/cancel/stop always make progress', () => {
    let nowMs = 2_500_001_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })

    ws.adoptCommitment({
      commitmentId: 'cmt-critical-1',
      summary: '持续核验并在阶段达成时汇报进度',
      nowMs,
    })

    const oversizedActivities = Array.from({ length: 240 }, (_, i) => ({
      activityId: `legacy-act-${i}`,
      status: i < 230 ? 'completed' : 'running',
      summary: `历史滞留任务记录 ${i}：${'旧状态详情内容'.repeat(25)}`,
      updatedAt: nowMs - (240 - i) * 60_000,
      taskRevision: 1,
    }))
    const oversizedSituations = Array.from({ length: 220 }, (_, i) => ({
      itemId: `legacy-sit-${i}`,
      subject: `历史无TTL情境 ${i}：${'旧情境描述文本'.repeat(25)}`,
      provenance: { kind: 'fact' as const, originId: `lo-${i}`, evidenceIds: [`le-${i}`], summary: 'legacy' },
      classification: 'local-text',
      occurredAt: nowMs - (220 - i) * 60_000,
      recordedAt: nowMs - (220 - i) * 60_000,
      validFrom: nowMs - 86_400_000,
      validUntil: Number.MAX_SAFE_INTEGER,
      taskId: null,
      taskRevision: null,
      conflictKey: null,
      status: 'active' as const,
      attentionCount: 0,
    }))
    const rawFixtureBytes = utf8ByteLength({ activities: oversizedActivities, situation: oversizedSituations })
    expect(rawFixtureBytes).toBeGreaterThan(140_000)

    const rec = ws.recoverOversizedState(
      {
        activities: oversizedActivities,
        situation: oversizedSituations,
        nowMs,
      },
      nowMs,
    )
    expect(rec.ok).toBe(true)
    expect(rec.recoveredFrameBytes).toBeLessThanOrEqual(131_072)
    expect(ws.listAdoptedCommitments().some((c) => c.commitmentId === 'cmt-critical-1')).toBe(true)
    const activeStillHot = ws.snapshot().activities.filter((a) => a.status === 'running')
    expect(activeStillHot.length).toBeGreaterThanOrEqual(5)

    /* Under explicit tight legacy 16384B ceiling, completion & cancel transitions MUST still make progress! */
    const tightWs = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxFrameBytes: 16_384, maxFocusBytes: 4096 },
    })
    for (let i = 0; i < 25; i += 1) {
      tightWs.submitActivity(
        mkEnv(`t-act-${i}`, 'context', { activityId: `a-${i}`, status: 'running', summary: `活跃任务 ${i} ${'细节'.repeat(40)}` }, nowMs + i, {
          taskId: `t-${i}`,
          taskRevision: 1,
        }),
        nowMs + i,
      )
    }
    const completeRes = tightWs.submitActivity(
      mkEnv('t-act-complete-0', 'context', { activityId: 'a-0', status: 'completed', summary: '已完成' }, nowMs + 500, {
        taskId: 't-0',
        taskRevision: 2,
      }),
      nowMs + 500,
    )
    expect(completeRes.ok).toBe(true)
    const cancelRes = tightWs.submitActivity(
      mkEnv('t-act-cancel-1', 'context', { activityId: 'a-1', status: 'cancelled', summary: '已急停' }, nowMs + 501, {
        taskId: 't-1',
        taskRevision: 2,
      }),
      nowMs + 501,
    )
    expect(cancelRes.ok).toBe(true)
    expect(utf8ByteLength(tightWs.snapshot())).toBeLessThanOrEqual(16_384)
    ws.dispose()
    tightWs.dispose()
  })

  it('IR1-05, IR1-06 & IR1-07: Interleaved TemporalPacket+Envelope stays atomic; multi-channel workload bursts past 16KB legally and shrinks back after shrinkGraceMs', () => {
    let nowMs = 2_500_002_000_000
    const ws = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      attentionWindow: {
        softTargetBytes: 24_576,
        burstMaxBytes: 65_536,
        hardCeilingBytes: 98_304,
        softFocusBytes: 6_144,
        burstFocusBytes: 16_384,
        shrinkGraceMs: 10_000,
        criticalReserveRatio: 0.1,
      },
    })

    for (let i = 0; i < 22; i += 1) {
      nowMs += 50
      expect(
        ws.submitActivity(
          mkEnv(
            `multi-a-${i}`,
            'context',
            {
              activityId: `worker-${i}`,
              status: 'running',
              summary: `并发多开执行体 ${i}：正在执行跨渠道协作阶段与文件校验结果摘要 ${'详述内容'.repeat(28)}`,
            },
            nowMs,
            { taskId: `w-${i}`, taskRevision: 1 },
          ),
          nowMs,
        ).ok,
      ).toBe(true)
      expect(
        ws.submitTemporalPacket(
          createTemporalFoldedPacket({
            tier: 'component-gw',
            nodeId: `channel-node-${i}`,
            messageId: `tp-${i}`,
            correlationId: `corr-tp-${i}`,
            generation: 0,
            observedAt: nowMs,
            expiresAt: nowMs + 5_000,
            stage: 'active',
            summary: `渠道 ${i} 实时折叠进展与状态更新 ${'过程说明'.repeat(12)}`,
            provenance: 'tool',
          }),
          { bucketKey: `channel:ch-${i % 4}`, nowMs },
        ).ok,
      ).toBe(true)
    }

    const burstMetrics = ws.getAttentionWindowMetrics(nowMs)
    expect(burstMetrics.currentFrameBytes).toBeGreaterThan(16_384)
    expect(burstMetrics.currentFrameBytes).toBeLessThanOrEqual(98_304)
    expect(burstMetrics.effectiveTargetBytes).toBeGreaterThan(24_576)

    for (let i = 0; i < 22; i += 1) {
      nowMs += 20
      expect(
        ws.submitActivity(
          mkEnv(`multi-done-${i}`, 'context', { activityId: `worker-${i}`, status: 'completed', summary: '已完成' }, nowMs, {
            taskId: `w-${i}`,
            taskRevision: 2,
          }),
          nowMs,
        ).ok,
      ).toBe(true)
    }
    nowMs += 15_000
    ws.maintainAttentionWindow(nowMs)

    const shrunkMetrics = ws.getAttentionWindowMetrics(nowMs)
    expect(shrunkMetrics.effectiveTargetBytes).toBe(24_576)
    expect(shrunkMetrics.currentFrameBytes).toBeLessThan(burstMetrics.currentFrameBytes)
    expect(shrunkMetrics.currentFrameBytes).toBeLessThanOrEqual(24_576)
    ws.dispose()
  })

  it('IR1-08 & IR1-09: Extreme pressure preserves L0/L1 commitments & conflicts; oversized envelope & secret:true still mechanically rejected', () => {
    let nowMs = 2_500_003_000_000
    const ws = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      attentionWindow: {
        softTargetBytes: 12_288,
        burstMaxBytes: 16_384,
        hardCeilingBytes: 20_480,
        softFocusBytes: 4_096,
        burstFocusBytes: 6_144,
        shrinkGraceMs: 5_000,
        criticalReserveRatio: 0.15,
      },
    })

    ws.adoptCommitment({ commitmentId: 'cmt-keep-me', summary: '保留关键未闭环交付责任', nowMs })
    ws.submitSituationItem(
      mkEnv(
        'conf-1',
        'context',
        { itemId: 'c-item-1', subject: '配置冲突 A', validFrom: nowMs, validUntil: nowMs + 600_000, conflictKey: 'cfg-port', status: 'active' },
        nowMs,
        { provenanceKind: 'fact' },
      ),
      nowMs,
    )
    ws.submitSituationItem(
      mkEnv(
        'conf-2',
        'context',
        { itemId: 'c-item-2', subject: '配置冲突 B', validFrom: nowMs, validUntil: nowMs + 600_000, conflictKey: 'cfg-port', status: 'active' },
        nowMs + 1,
        { provenanceKind: 'fact' },
      ),
      nowMs + 1,
    )

    for (let i = 0; i < 80; i += 1) {
      nowMs += 10
      ws.submitSituationItem(
        mkEnv(
          `flood-s-${i}`,
          'context',
          { itemId: `fs-${i}`, subject: `普通外围噪声 ${i} ${'填充'.repeat(40)}`, validFrom: nowMs, validUntil: nowMs + 60_000, conflictKey: null, status: 'active' },
          nowMs,
          { provenanceKind: 'inference' },
        ),
        nowMs,
      )
    }

    expect(ws.listAdoptedCommitments().some((c) => c.commitmentId === 'cmt-keep-me')).toBe(true)
    expect(ws.snapshot().conflicts.length).toBeGreaterThanOrEqual(1)
    expect(utf8ByteLength(ws.snapshot())).toBeLessThanOrEqual(20_480)

    const hugeEnv = mkEnv(
      'huge-single-env',
      'context',
      { activityId: 'huge', status: 'running', summary: 'x'.repeat(20_000) },
      nowMs + 10,
    )
    const hugeRes = ws.submitActivity(hugeEnv, nowMs + 10)
    expect(hugeRes.ok).toBe(false)
    if (!hugeRes.ok) expect(hugeRes.code).toBe('payload-too-large')

    const secretRes = ws.submitSituationItem(
      mkEnv(
        'sec-env',
        'context',
        { itemId: 'sec-1', subject: 'secret', validFrom: nowMs, validUntil: nowMs + 60_000, conflictKey: null, status: 'active', secret: true } as any,
        nowMs + 20,
      ),
      nowMs + 20,
    )
    expect(secretRes.ok).toBe(false)
    ws.dispose()
  })

  it(
    'IR1-10: 10,000+ mixed-event repeatable stress regression stays readable, writable, evictable & bounded with zero Map leak',
    () => {
    let nowMs = 2_500_004_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })

    let okCount = 0
    for (let i = 0; i < 10_200; i += 1) {
      nowMs += 15
      const mod = i % 5
      if (mod === 0) {
        const aid = `stress-act-${i % 24}`
        const isDone = i > 40 && i % 10 === 0
        const r = ws.submitActivity(
          mkEnv(`st-a-${i}`, 'context', { activityId: aid, status: isDone ? 'completed' : 'running', summary: `压测活动 ${i} 状态更新` }, nowMs, {
            taskId: aid,
            taskRevision: Math.floor(i / 5) + 1,
          }),
          nowMs,
        )
        if (r.ok) okCount += 1
      } else if (mod === 1) {
        const r = ws.submitSituationItem(
          mkEnv(
            `st-s-${i}`,
            'context',
            { itemId: `sit-${i % 80}`, subject: `压测情境事实 ${i}（含中文字符）`, validFrom: nowMs, validUntil: nowMs + 30_000, conflictKey: null, status: 'active' },
            nowMs,
            { provenanceKind: 'fact' },
          ),
          nowMs,
        )
        if (r.ok) okCount += 1
      } else if (mod === 2) {
        const r = ws.submitCandidate(
          mkEnv(
            `st-c-${i}`,
            'candidate',
            { candidateId: `cand-${i % 32}`, priority: (i % 10) * 10, payloadSummary: `候选观察摘要 ${i}`, detailRef: null, intentId: null },
            nowMs,
            { expiresAt: nowMs + 10_000 },
          ),
          nowMs,
        )
        if (r.ok) okCount += 1
      } else if (mod === 3) {
        const r = ws.submitTemporalPacket(
          createTemporalFoldedPacket({
            tier: 'component-gw',
            nodeId: `node-${i % 10}`,
            messageId: `st-tp-${i}`,
            correlationId: `corr-${i}`,
            generation: 0,
            observedAt: nowMs,
            expiresAt: nowMs + 15_000,
            stage: 'tick',
            summary: `流事件 ${i}`,
            provenance: 'fact',
          }),
          { bucketKey: `bucket-${i % 6}`, nowMs },
        )
        if (r.ok) okCount += 1
      } else {
        ws.focusSpotlight({ targetId: `stress-act-${i % 8}`, targetKind: 'session', label: `焦点 ${i % 8}`, salienceScore: 80, holdMs: 0, nowMs })
        okCount += 1
      }
    }

    expect(okCount).toBeGreaterThan(10_000)
    const snap = ws.snapshot()
    expect(snap.frameRevision).toBeGreaterThan(7_556)
    const metrics = ws.getAttentionWindowMetrics(nowMs)
    expect(metrics.currentFrameBytes).toBeLessThanOrEqual(metrics.hardCeilingBytes)
    expect(ws.rejections().length).toBeLessThanOrEqual(256)
    expect(ws.deliveries().length).toBeLessThanOrEqual(256)
    expect(snap.activities.length).toBeLessThanOrEqual(48)
    expect(snap.situation.length).toBeLessThanOrEqual(64)
    ws.dispose()
    },
    30_000,
  )

  it('IR1-11, IR1-12 & G0-Handoff: Rejects illegal EAW configs, honors legacy 16KB config, projects decoupled audiences (p95<=25ms), and never reports false-ok on failed cross-pipeline handoff', () => {
    const nowMs = 2_500_005_000_000

    expect(() =>
      createGlobalWorkspace({
        principalId: 'amadeus-primary',
        nowMs,
        attentionWindow: { softTargetBytes: 100_000, burstMaxBytes: 50_000, hardCeilingBytes: 60_000 },
      }),
    ).toThrow()
    expect(() =>
      createGlobalWorkspace({
        principalId: 'amadeus-primary',
        nowMs,
        attentionWindow: { hardCeilingBytes: Number.POSITIVE_INFINITY },
      }),
    ).toThrow()
    expect(() =>
      createGlobalWorkspace({
        principalId: 'amadeus-primary',
        nowMs,
        attentionWindow: { softTargetBytes: -1024 },
      }),
    ).toThrow()

    const legacyWs = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxFrameBytes: 16_384, maxFocusBytes: 4096 },
    })
    expect(legacyWs.getAttentionWindowMetrics(nowMs).hardCeilingBytes).toBe(16_384)
    legacyWs.dispose()

    const ws = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })
    for (let i = 0; i < 30; i += 1) {
      ws.submitActivity(
        mkEnv(`aud-a-${i}`, 'context', { activityId: `work-${i}`, status: 'running', summary: `复杂后台任务 ${i}：${'详述进度'.repeat(30)}` }, nowMs + i, {
          taskId: `wt-${i}`,
          taskRevision: 1,
        }),
        nowMs + i,
      )
    }
    expect(utf8ByteLength(ws.snapshot())).toBeGreaterThan(12_288)

    const latencies: number[] = []
    let langProj = ws.buildAudienceProjection({ audience: 'language', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
    let routerProj = ws.buildAudienceProjection({ audience: 'router', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
    let workerProj = ws.buildAudienceProjection({ audience: 'worker', targetActivityId: 'work-3', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
    for (let run = 0; run < 20; run += 1) {
      const t0 = performance.now()
      langProj = ws.buildAudienceProjection({ audience: 'language', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
      routerProj = ws.buildAudienceProjection({ audience: 'router', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
      workerProj = ws.buildAudienceProjection({ audience: 'worker', targetActivityId: 'work-3', callerTrustDomain: 'local-foreground', nowMs: nowMs + 100 })
      latencies.push(performance.now() - t0)
    }
    latencies.sort((a, b) => a - b)
    const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]!
    expect(p95).toBeLessThanOrEqual(25)
    expect(langProj.bytes).toBeLessThanOrEqual(12_288)
    expect(langProj.estimatedTokens).toBeGreaterThan(0)
    expect(routerProj.bytes).toBeLessThanOrEqual(24_576)
    expect(workerProj.activities.every((a) => a.activityId === 'work-3')).toBe(true)

    /* G0 item #6: Cross-pipeline handoff MUST inspect submitTemporalPacket result & separate admitted/applied/completed! */
    ws.registerArtifactHandle({
      handleId: 'art-g0-handoff',
      modality: 'text',
      mimeType: 'text/plain',
      bytes: 64,
      sourceComponentId: 'pipe-1',
      trustDomain: 'local-foreground',
      availableRepresentations: ['raw'],
      summary: 'cross-pipeline payload',
      capturedAt: nowMs,
      expiresAt: nowMs + 600_000,
    })
    /* When GW admission is blocked, handoffArtifactBetweenPipelines MUST return ok: false (NEVER false-ok!) */
    ws.setAdmissionBlocked(true)
    const rejectedHandoff = ws.handoffArtifactBetweenPipelines({
      fromPipelineId: 'pipe-1',
      toPipelineId: 'pipe-2',
      handleId: 'art-g0-handoff',
      version: 1,
      nowMs: nowMs + 150,
    })
    expect(rejectedHandoff.ok).toBe(false)
    expect(rejectedHandoff.code).toBe('handoff-submit-rejected')
    expect(rejectedHandoff.deliveryStage).toBe('published-rejected')

    /* When GW admission is open, handoff transitions cleanly: admitted -> applied -> completed */
    ws.setAdmissionBlocked(false)
    const okHandoff = ws.handoffArtifactBetweenPipelines({
      fromPipelineId: 'pipe-1',
      toPipelineId: 'pipe-2',
      handleId: 'art-g0-handoff',
      version: 2,
      nowMs: nowMs + 160,
    })
    expect(okHandoff.ok).toBe(true)
    expect(okHandoff.deliveryStage).toBe('admitted')
    expect(ws.getPipelineHandoffStage(okHandoff.packetId!)).toBe('admitted')
    expect(ws.acknowledgePipelineHandoff(okHandoff.packetId!, 'applied', nowMs + 170).ok).toBe(true)
    expect(ws.getPipelineHandoffStage(okHandoff.packetId!)).toBe('applied')
    expect(ws.acknowledgePipelineHandoff(okHandoff.packetId!, 'completed', nowMs + 180).ok).toBe(true)
    expect(ws.getPipelineHandoffStage(okHandoff.packetId!)).toBe('completed')

    /* Auditor hardening assertions:
     * 1) Legacy maxFrameBytes + partial non-size attentionWindow key (shrinkGraceMs) MUST NOT silently widen frame or focus caps.
     * 2) reintegrateResult & selectFocus MUST obey hardCeilingBytes (even on tight 16KB legacy frame) and softFocusBytes.
     * 3) recoverOversizedState rebuilds conflicts, checks disposed, and reports ok:false when active intents exceed hardCeilingBytes.
     * 4) buildAudienceProjection strictly honors tight maxBytes (<= 512B).
     * 5) High-cardinality unique keys do not break frame/cold bounds. */
    const legacyPartialWs = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxFrameBytes: 16_384 },
      attentionWindow: { shrinkGraceMs: 5_000 },
    })
    const lpMetrics = legacyPartialWs.getAttentionWindowMetrics(nowMs)
    expect(lpMetrics.hardCeilingBytes).toBe(16_384)
    expect(lpMetrics.burstFocusBytes).toBeLessThanOrEqual(4_096)
    expect(lpMetrics.softFocusBytes).toBeLessThanOrEqual(4_096)
    legacyPartialWs.dispose()

    const tightProj = ws.buildAudienceProjection({
      audience: 'language',
      callerTrustDomain: 'local-foreground',
      maxBytes: 512,
      nowMs: nowMs + 100,
    })
    expect(tightProj.bytes).toBeLessThanOrEqual(512)

    const disposedRec = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })
    disposedRec.dispose()
    const disposedRecRes = disposedRec.recoverOversizedState({ activities: [], nowMs })
    expect(disposedRecRes.ok).toBe(false)
    expect(disposedRecRes.code).toBe('disposed')

    const conflictRecWs = createGlobalWorkspace({ principalId: 'amadeus-primary', nowMs })
    const confRecRes = conflictRecWs.recoverOversizedState({
      situation: [
        {
          itemId: 'rc-1',
          subject: 'A',
          provenance: { kind: 'fact', originId: 'o1', evidenceIds: ['e1'], summary: 's1' },
          classification: 'local-text',
          occurredAt: nowMs,
          recordedAt: nowMs,
          validFrom: nowMs,
          validUntil: nowMs + 60_000,
          taskId: null,
          taskRevision: null,
          conflictKey: 'rec-key',
          status: 'active',
          attentionCount: 0,
        },
        {
          itemId: 'rc-2',
          subject: 'B',
          provenance: { kind: 'fact', originId: 'o2', evidenceIds: ['e2'], summary: 's2' },
          classification: 'local-text',
          occurredAt: nowMs,
          recordedAt: nowMs,
          validFrom: nowMs,
          validUntil: nowMs + 60_000,
          taskId: null,
          taskRevision: null,
          conflictKey: 'rec-key',
          status: 'active',
          attentionCount: 0,
        },
      ],
      nowMs,
    })
    expect(confRecRes.ok).toBe(true)
    expect(conflictRecWs.snapshot().conflicts.some((c) => c.conflictKey === 'rec-key')).toBe(true)
    conflictRecWs.dispose()

    /* Verify recoverOversizedState returns ok:false + code:'hard-ceiling-exceeded' when active intents alone exceed hard ceiling */
    const tinyRecWs = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxFrameBytes: 4_096, maxFocusBytes: 1_024 },
    })
    const overIntents = Array.from({ length: 20 }, (_, i) => ({
      intentId: `over-i-${i}`,
      goal: `活跃不可驱逐意图 ${i} ${'详情'.repeat(120)}`,
      constraints: null,
      revision: 1,
      sourceMessageId: `m-${i}`,
      status: 'active' as const,
      updatedAt: nowMs,
    }))
    const hardExceedRes = tinyRecWs.recoverOversizedState({ intents: overIntents, nowMs })
    expect(hardExceedRes.ok).toBe(false)
    expect(hardExceedRes.code).toBe('hard-ceiling-exceeded')
    tinyRecWs.dispose()

    /* Verify selectFocus honors softFocusBytes & hardCeilingBytes under tight legacy ceiling */
    const focusBoundWs = createGlobalWorkspace({
      principalId: 'amadeus-primary',
      nowMs,
      limits: { maxFrameBytes: 16_384, maxFocusBytes: 4_096 },
    })
    for (let i = 0; i < 6; i += 1) {
      focusBoundWs.submitCandidate(
        mkEnv(
          `fb-c-${i}`,
          'candidate',
          { candidateId: `fbc-${i}`, priority: 90 - i, payloadSummary: `焦点候选 ${i} ${'内容'.repeat(200)}`, detailRef: null, intentId: null },
          nowMs + i,
          { expiresAt: nowMs + 60_000 },
        ),
        nowMs + i,
      )
    }
    const selRes = focusBoundWs.selectFocus(nowMs + 20)
    expect(selRes.ok).toBe(true)
    expect(utf8ByteLength(focusBoundWs.snapshot())).toBeLessThanOrEqual(16_384)
    expect(utf8ByteLength(focusBoundWs.snapshot().focus)).toBeLessThanOrEqual(4_096)
    focusBoundWs.dispose()

    ws.dispose()
  })
})
