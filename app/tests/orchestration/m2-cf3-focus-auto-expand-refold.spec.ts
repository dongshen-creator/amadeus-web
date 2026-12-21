/* M2 Stage C-Fix · Group CF-3: Focus-Linked Auto-Expand & Auto-Refold on GlobalWorkspace.
 * Verifies:
 *  1. Focus transition automatically yields L0 basic facts + async L1 prefetch (1-3 relevant handles) without worker_observe
 *  2. 40 unrelated vision frames never crowd out focused task evidence or invalidate L1 cache via frameRevision churn
 *  3. Slow/broken handle times out without blocking foreground; known L0 facts remain immediately readable
 *  4. Rapid focus switch A -> B discards late async L1 results from A & auto-refolds A while keeping canonical artifacts
 *  5. Evidence revocation / permission change immediately invalidates derived L1 expanded view
 *  6. Audience trustDomain isolation: external-untrusted never receives local-private L1 expansion or widens read scope
 *  7. WorkspaceFrame <= 16KB, focus <= 4KB, and synchronous L0+warm-L1 read latency stays fast (p95 <= 25ms).
 */
import { describe, expect, it } from 'vitest'
import { createGlobalWorkspace, createTemporalFoldedPacket } from '../../src/orchestration/index.ts'

describe('M2 Stage C-Fix · CF-3: Focus-Linked Auto-Expand & Auto-Refold', () => {
  it('CF3-1: Focus transition auto-projects L0 facts and prefetches L1 handles (1-3), immune to 40 unrelated vision frames', async () => {
    let nowMs = 2_100_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs })

    /* Register canonical artifact handle for focused task */
    const reg = ws.registerArtifactHandle(
      {
        handleId: 'art-task-alpha-log',
        modality: 'text',
        sourceComponentId: 'worker-alpha',
        mimeType: 'text/plain',
        bytes: 128,
        availableRepresentations: ['raw'],
        trustDomain: 'local-foreground',
        summary: '编译阶段 2/3 完成，正在跑集成测试',
        capturedAt: nowMs,
        expiresAt: nowMs + 600_000,
      },
      async () => ({
        ok: true,
        handleId: 'art-task-alpha-log',
        modality: 'text',
        representation: 'raw',
        text: '详细阶段报告：后端编译通过，发现 1 个待确认端口占用阻塞。',
      }),
    )
    expect(reg.ok).toBe(true)

    const subAlpha = ws.submitTemporalPacket(
      createTemporalFoldedPacket({
        tier: 'component-gw',
        nodeId: 'task-alpha',
        messageId: 'msg-alpha-1',
        correlationId: 'corr-alpha',
        causationId: null,
        generation: 1,
        observedAt: nowMs,
        expiresAt: nowMs + 600_000,
        stage: 'waiting-port-check',
        summary: '任务 Alpha 正在集成测试，阻塞于端口 8080 占用',
        provenance: 'tool',
        evidenceIds: ['ev-alpha-1'],
        salience: { mode: 'prompted-target', score: 0.85 },
        expandRef: { handleId: 'art-task-alpha-log', trustDomain: 'local-foreground' },
      }),
      { bucketKey: 'worker', nowMs },
    )
    expect(subAlpha.ok).toBe(true)

    /* Focus spotlight on task-alpha -> triggers auto L1 prefetch */
    const focusRes = ws.focusSpotlight({
      targetId: 'task-alpha',
      targetKind: 'session',
      label: '任务 Alpha',
      force: true,
      nowMs,
    })
    expect(focusRes.ok).toBe(true)

    const pf = await ws.prefetchForFocus({ callerTrustDomain: 'local-foreground', maxHandles: 3, timeoutMs: 200, nowMs })
    expect(pf.expandedCount).toBe(1)

    /* Flood 40 unrelated vision frames -> MUST NOT evict task-alpha evidence or invalidate L1 cache! */
    const frameRevBefore = ws.snapshot().frameRevision
    for (let i = 0; i < 40; i += 1) {
      nowMs += 500
      const sv = ws.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'sensory-vision',
          messageId: `msg-vis-${i}`,
          correlationId: `corr-vis-${i}`,
          causationId: null,
          generation: 1,
          observedAt: nowMs,
          expiresAt: nowMs + 60_000,
          stage: 'vision-tick',
          summary: `桌面画面帧 #${i}`,
          provenance: 'fact',
          evidenceIds: [`vis-${i}`],
        }),
        { bucketKey: 'vision', nowMs },
      )
      expect(sv.ok).toBe(true)
    }
    expect(ws.snapshot().frameRevision).toBeGreaterThanOrEqual(frameRevBefore)

    /* Foreground query reads warm L0 + L1 directly without calling worker_observe, within <=25ms and size bounds */
    const t0 = performance.now()
    const ctx = ws.getFocusedWorkingContext({ callerTrustDomain: 'local-foreground', nowMs })
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(25)
    expect(ctx.targetId).toBe('task-alpha')
    expect(ctx.l0.currentStatus).toContain('waiting-port-check')
    expect(ctx.l0.recentVerifiedResults.join(' ')).toContain('端口 8080')
    expect(ctx.l1Expanded.length).toBeGreaterThanOrEqual(1)
    expect(ctx.l1Expanded[0]!.text).toContain('端口占用阻塞')
    expect(ctx.bytes).toBeLessThanOrEqual(4096)
    expect(Buffer.byteLength(JSON.stringify(ws.snapshot()), 'utf8')).toBeLessThanOrEqual(16_384)
    ws.dispose()
  })

  it('CF3-2: Rapid focus switch A -> B discards late async A results and auto-refolds A without deleting canonical artifacts; slow handle times out safely', async () => {
    let nowMs = 2_100_000_100_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs })

    let resolveSlowA!: (v: any) => void
    ws.registerArtifactHandle(
      {
        handleId: 'art-slow-a',
        modality: 'text',
        sourceComponentId: 'task-a',
        mimeType: 'text/plain',
        bytes: 128,
        availableRepresentations: ['raw'],
        trustDomain: 'local-foreground',
        summary: '任务 A 慢日志',
        capturedAt: nowMs,
        expiresAt: nowMs + 600_000,
      },
      () =>
        new Promise((resolve) => {
          resolveSlowA = resolve
        }),
    )
    ws.registerArtifactHandle(
      {
        handleId: 'art-fast-b',
        modality: 'text',
        sourceComponentId: 'task-b',
        mimeType: 'text/plain',
        bytes: 128,
        availableRepresentations: ['raw'],
        trustDomain: 'local-foreground',
        summary: '任务 B 摘要',
        capturedAt: nowMs,
        expiresAt: nowMs + 600_000,
      },
      async () => ({
        ok: true,
        handleId: 'art-fast-b',
        modality: 'text',
        representation: 'raw',
        text: '任务 B 的真实最新进展。',
      }),
    )

    expect(
      ws.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'task-a',
          messageId: 'msg-a',
          correlationId: 'corr-a',
          causationId: null,
          generation: 1,
          observedAt: nowMs,
          expiresAt: nowMs + 600_000,
          stage: 'running',
          summary: '任务 A 进展',
          provenance: 'tool',
          evidenceIds: ['ev-a'],
          expandRef: { handleId: 'art-slow-a', trustDomain: 'local-foreground' },
        }),
        { bucketKey: 'worker', nowMs },
      ).ok,
    ).toBe(true)
    expect(
      ws.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'task-b',
          messageId: 'msg-b',
          correlationId: 'corr-b',
          causationId: null,
          generation: 1,
          observedAt: nowMs,
          expiresAt: nowMs + 600_000,
          stage: 'running',
          summary: '任务 B 进展',
          provenance: 'tool',
          evidenceIds: ['ev-b'],
          expandRef: { handleId: 'art-fast-b', trustDomain: 'local-foreground' },
        }),
        { bucketKey: 'worker', nowMs },
      ).ok,
    ).toBe(true)

    /* Focus A and kick off slow prefetch */
    ws.focusSpotlight({ targetId: 'task-a', targetKind: 'session', force: true, nowMs })
    const prefetchA = ws.prefetchForFocus({ callerTrustDomain: 'local-foreground', timeoutMs: 200, nowMs })
    await Promise.resolve()

    /* Switch focus to B BEFORE slow A finishes! */
    nowMs += 20
    ws.focusSpotlight({ targetId: 'task-b', targetKind: 'session', force: true, nowMs })
    await ws.prefetchForFocus({ callerTrustDomain: 'local-foreground', timeoutMs: 200, nowMs })

    /* Now slow A resolves late -> MUST NOT pollute B's focused working context! */
    resolveSlowA({
      ok: true,
      handleId: 'art-slow-a',
      modality: 'text',
      representation: 'raw',
      text: '迟到的 A 内容绝不能污染 B',
    })
    const resA = await prefetchA
    expect(resA.discardedStale).toBe(true)

    const ctxB = ws.getFocusedWorkingContext({ callerTrustDomain: 'local-foreground', nowMs })
    expect(ctxB.targetId).toBe('task-b')
    expect(ctxB.l1Expanded.some((x) => x.text.includes('任务 B'))).toBe(true)
    expect(ctxB.l1Expanded.some((x) => x.text.includes('迟到的 A'))).toBe(false)

    /* Canonical artifact for A is still preserved (auto-refold clears temp projection, not canonical handle) */
    expect(ws.listArtifactHandles().some((h) => h.handleId === 'art-slow-a')).toBe(true)

    /* Hanging handle times out cleanly within timeoutMs without blocking foreground */
    ws.registerArtifactHandle(
      {
        handleId: 'art-hang-c',
        modality: 'text',
        sourceComponentId: 'task-c',
        mimeType: 'text/plain',
        bytes: 128,
        availableRepresentations: ['raw'],
        trustDomain: 'local-foreground',
        summary: '任务 C 挂死句柄',
        capturedAt: nowMs,
        expiresAt: nowMs + 600_000,
      },
      () => new Promise(() => { /* never resolves */ }),
    )
    expect(
      ws.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'task-c',
          messageId: 'msg-c',
          correlationId: 'corr-c',
          causationId: null,
          generation: 1,
          observedAt: nowMs,
          expiresAt: nowMs + 600_000,
          stage: 'blocked',
          summary: '任务 C 卡住',
          provenance: 'tool',
          evidenceIds: ['ev-c'],
          expandRef: { handleId: 'art-hang-c', trustDomain: 'local-foreground' },
        }),
        { bucketKey: 'worker', nowMs },
      ).ok,
    ).toBe(true)
    ws.focusSpotlight({ targetId: 'task-c', targetKind: 'session', force: true, nowMs })
    const resC = await ws.prefetchForFocus({ callerTrustDomain: 'local-foreground', timeoutMs: 40, nowMs })
    expect(resC.timedOutHandles).toContain('art-hang-c')
    expect(ws.getFocusedWorkingContext({ callerTrustDomain: 'local-foreground', nowMs }).l0.currentStatus).toBe('blocked')
    ws.dispose()
  })

  it('CF3-3: Evidence revocation invalidates L1 expansion immediately, and external-untrusted audience never receives local-private L1 details', async () => {
    let nowMs = 2_100_000_200_000
    const ws = createGlobalWorkspace({ principalId: 'amadeus:primary', nowMs })

    ws.registerArtifactHandle(
      {
        handleId: 'art-priv-1',
        modality: 'text',
        sourceComponentId: 'task-priv',
        mimeType: 'text/plain',
        bytes: 128,
        availableRepresentations: ['raw'],
        trustDomain: 'local-private',
        summary: '私有内部诊断',
        capturedAt: nowMs,
        expiresAt: nowMs + 600_000,
      },
      async () => ({
        ok: true,
        handleId: 'art-priv-1',
        modality: 'text',
        representation: 'raw',
        text: '绝密本地私有调试详情',
      }),
    )
    expect(
      ws.submitTemporalPacket(
        createTemporalFoldedPacket({
          tier: 'component-gw',
          nodeId: 'task-priv',
          messageId: 'msg-priv',
          correlationId: 'corr-priv',
          causationId: null,
          generation: 1,
          observedAt: nowMs,
          expiresAt: nowMs + 600_000,
          stage: 'running',
          summary: '私有任务状态',
          provenance: 'tool',
          evidenceIds: ['ev-priv-1'],
          expandRef: { handleId: 'art-priv-1', trustDomain: 'local-private' },
        }),
        { bucketKey: 'worker', nowMs },
      ).ok,
    ).toBe(true)
    ws.focusSpotlight({ targetId: 'task-priv', targetKind: 'session', force: true, nowMs })
    await ws.prefetchForFocus({ callerTrustDomain: 'local-foreground', nowMs })
    await ws.prefetchForFocus({ callerTrustDomain: 'external-untrusted', nowMs })

    /* Local foreground sees it before revocation */
    expect(ws.getFocusedWorkingContext({ callerTrustDomain: 'local-foreground', nowMs }).l1Expanded).toHaveLength(1)

    /* External untrusted audience NEVER sees local-private L1 expansion! */
    const extCtx = ws.getFocusedWorkingContext({ callerTrustDomain: 'external-untrusted', nowMs })
    expect(extCtx.l1Expanded).toHaveLength(0)

    /* Revoking evidence ev-priv-1 IMMEDIATELY invalidates local-foreground L1 derived view! */
    ws.revokeEvidence('ev-priv-1', nowMs + 10)
    const afterRevoke = ws.getFocusedWorkingContext({ callerTrustDomain: 'local-foreground', nowMs: nowMs + 10 })
    expect(afterRevoke.l1Expanded).toHaveLength(0)
    ws.dispose()
  })
})
