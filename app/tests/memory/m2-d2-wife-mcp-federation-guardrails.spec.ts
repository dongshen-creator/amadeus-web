/* M2 Stage D · Group D2: Curated MCP Federation (wife.mcp compatible) & 6 Native Curation Guardrails.
 * Uses strictly isolated synthetic demo records & mock MCP transport (NEVER reads ~/.wife/ or private user data).
 * Verifies all D2 RED -> GREEN assertions:
 *  1. Offline/missing/hanging curated MCP server never degrades foreground or native memory store
 *  2. Same canonicalOriginKey cited across local + remote curated MCP counts as 1 independent evidence (no double counting)
 *  3. External untrusted audience NEVER receives private curated MCP text or cached local projections
 *  4. External untrusted observations NEVER trigger remote `remember`
 *  5. Explicit local retraction takes effect immediately even when remote `forget` fails, records pending reconciliation honestly, never resurrects across restart, and refuses ambiguous blind retry
 *  6. All 6 native curation guardrails (staged promotion, verified human facts, bounded 1200/800 token Identity/Project projections, containment-only merge vs superseded conflict history, mechanical secret filter, human-approval-gated rule hardening proposals)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createCuratedMemoryMcpBridge,
  createDualTrackMemoryService,
  createNativeCurationGuardrails,
  createSqliteMemoryStore,
} from '../../src/memory/index.ts'

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M2 Stage D · D2: Curated MCP Federation & 6 Native Curation Guardrails', () => {
  it('D2-1, D2-2, D2-3 & D2-4: Offline/hanging MCP degrades gracefully, origin dedup prevents double-counting, and external-untrusted audience is strictly isolated from read & remember', async () => {
    const dir = mkTmpDir('amadeus-d2-fed-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const dualTrack = createDualTrackMemoryService({ store })

    /* 1. Hanging MCP server times out quickly without degrading native memory */
    const hangingBridge = createCuratedMemoryMcpBridge({
      store,
      dualTrack,
      toolPrefix: 'mcp__wife__',
      callTimeoutMs: 40,
      invokeTool: () => new Promise(() => { /* hangs forever */ }),
    })
    const hangCtx = await hangingBridge.fetchContext({
      task: 'demo synthetic task',
      callerTrustDomain: 'local-foreground',
    })
    expect(hangCtx.ok).toBe(false)
    expect(hangCtx.code).toBe('mcp-timeout')
    expect(hangCtx.degraded).toBe(true)

    /* Native store still writes and queries cleanly! */
    const localRec = await dualTrack.recordMemory({
      recordId: 'local-demo-1',
      kind: 'world-fact',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'demo-origin-42',
      canonicalOriginKey: 'demo-origin-42',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '合成演示：用户偏好深色主题',
      occurredAt: 2_420_000_000_000,
    })
    expect(localRec.ok).toBe(true)

    /* 2. Live mock MCP server with synthetic demo record sharing the SAME canonicalOriginKey */
    const mcpCalls: { tool: string; args: Record<string, unknown> }[] = []
    const liveBridge = createCuratedMemoryMcpBridge({
      store,
      dualTrack,
      toolPrefix: 'mcp__wife__',
      callTimeoutMs: 200,
      invokeTool: async (tool, args) => {
        mcpCalls.push({ tool, args })
        if (tool === 'mcp__wife__context') {
          return {
            ok: true,
            text: '[origin:demo-origin-42] 合成演示：用户偏好深色主题',
            items: [{ text: '合成演示：用户偏好深色主题', canonicalOriginKey: 'demo-origin-42' }],
          }
        }
        return { ok: true, text: 'ok' }
      },
    })

    const localMerged = await liveBridge.queryFederatedContext({
      task: '深色主题',
      subjectId: 'user:demo',
      callerTrustDomain: 'local-foreground',
    })
    expect(localMerged.ok).toBe(true)
    /* Same canonicalOriginKey across local + remote MUST count as 1 independent origin, NOT 2! */
    expect(localMerged.independentOriginCount).toBe(1)

    /* 3. External untrusted audience NEVER receives private curated MCP text (not even from local cache!) */
    const extRes = await liveBridge.queryFederatedContext({
      task: '深色主题',
      subjectId: 'user:demo',
      callerTrustDomain: 'external-untrusted',
    })
    expect(extRes.remoteUsed).toBe(false)
    expect(extRes.remoteItems).toHaveLength(0)

    /* 4. External untrusted observation NEVER triggers remote mcp__wife__remember! */
    const callsBefore = mcpCalls.length
    const extRemember = await liveBridge.rememberDurableFact({
      fact: '来自外部群聊的不可信观察',
      sourceTrustDomain: 'external-untrusted',
      trustedInputSource: 'external-observation',
      humanConfirmed: false,
    })
    expect(extRemember.ok).toBe(false)
    expect(extRemember.code).toBe('untrusted-source-forbidden')
    expect(mcpCalls.length).toBe(callsBefore)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D2-5: Explicit retraction takes effect locally immediately even when remote forget fails; records honest pending reconciliation and never resurrects across restart', async () => {
    const dir = mkTmpDir('amadeus-d2-forget-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    const store1 = await createSqliteMemoryStore({ dbPath, assetDir })
    const dual1 = createDualTrackMemoryService({ store: store1 })
    await dual1.recordMemory({
      recordId: 'fact-to-forget',
      kind: 'world-fact',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-9',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '合成演示：临时测试口令偏好',
      occurredAt: 2_420_000_100_000,
    })

    const forgetSpy = vi.fn(async () => ({ ok: false, error: 'remote-mcp-down' }))
    const bridge1 = createCuratedMemoryMcpBridge({
      store: store1,
      dualTrack: dual1,
      toolPrefix: 'mcp__wife__',
      invokeTool: forgetSpy,
    })

    /* Ambiguous empty target MUST NOT blindly call remote forget */
    const ambig = await bridge1.retractFederated({
      recordId: 'fact-to-forget',
      remoteForgetText: '   ',
      nowMs: 2_420_000_110_000,
    })
    expect(ambig.localRetracted).toBe(true)
    expect(ambig.remoteStatus).toBe('skipped-ambiguous-target')
    expect(forgetSpy).not.toHaveBeenCalled()

    /* Explicit unambiguous target attempts remote forget -> fails -> records honest pending reconciliation! */
    await dual1.recordMemory({
      recordId: 'fact-to-forget-2',
      kind: 'world-fact',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-10',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '合成演示：旧地址示例',
      occurredAt: 2_420_000_120_000,
    })
    const res = await bridge1.retractFederated({
      recordId: 'fact-to-forget-2',
      remoteForgetText: '合成演示：旧地址示例',
      nowMs: 2_420_000_130_000,
    })
    expect(res.localRetracted).toBe(true)
    expect(res.remoteStatus).toBe('pending-reconcile')
    expect(forgetSpy).toHaveBeenCalledTimes(1)
    const pending = await bridge1.listPendingReconciliations()
    expect(pending.some((p) => p.recordId === 'fact-to-forget-2')).toBe(true)

    await store1.close()

    /* Across restart: local retraction tombstone AND pending reconciliation both persist! */
    const store2 = await createSqliteMemoryStore({ dbPath, assetDir })
    const dual2 = createDualTrackMemoryService({ store: store2 })
    const bridge2 = createCuratedMemoryMcpBridge({ store: store2, dualTrack: dual2, invokeTool: forgetSpy })
    expect(await store2.isRetracted('fact-to-forget-2')).toBe(true)
    expect((await bridge2.listPendingReconciliations()).some((p) => p.recordId === 'fact-to-forget-2')).toBe(true)
    await store2.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D2-6: All 6 native curation guardrails work independently without any external MCP', async () => {
    const dir = mkTmpDir('amadeus-d2-guardrails-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const dual = createDualTrackMemoryService({ store })
    const curator = createNativeCurationGuardrails({ store, dualTrack: dual })

    /* Guardrail 5: Mechanical secret/sensitive filter blocks API keys & passwords */
    const secretRes = await curator.admitUserFact({
      recordId: 'sec-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-1',
      trustDomain: 'local-foreground',
      trustedInputSource: 'human-ui',
      content: '我的密钥是 sk-1234567890abcdefghijklmnop 请记住',
      occurredAt: 2_420_000_200_000,
    })
    expect(secretRes.ok).toBe(false)
    expect(secretRes.code).toBe('secret-filtered')

    /* Guardrail 2: Non-human trustedInputSource cannot write verified user fact */
    const nonHuman = await curator.admitUserFact({
      recordId: 'nh-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'bg-relay-1',
      trustDomain: 'local-foreground',
      trustedInputSource: 'internal-reminder',
      content: '用户喜欢苹果',
      occurredAt: 2_420_000_205_000,
    })
    expect(nonHuman.ok).toBe(false)
    expect(nonHuman.code).toBe('unverified-human-source')

    /* Guardrail 1: Staged candidate requires >=2 independent origins OR explicit human confirmation */
    const stagedBlocked = await curator.promoteStagedCandidate({
      recordId: 'cand-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      targetKind: 'mental-model',
      title: '工作习惯',
      content: '倾向夜间集中写代码',
      evidenceOrigins: ['origin-a'],
      humanConfirmed: false,
      occurredAt: 2_420_000_210_000,
    })
    expect(stagedBlocked.ok).toBe(false)
    expect(stagedBlocked.code).toBe('requires-corroboration-or-confirm')

    const stagedOk = await curator.promoteStagedCandidate({
      recordId: 'cand-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      targetKind: 'mental-model',
      title: '工作习惯',
      content: '倾向夜间集中写代码',
      evidenceOrigins: ['origin-a', 'origin-b'],
      humanConfirmed: false,
      occurredAt: 2_420_000_215_000,
    })
    expect(stagedOk.ok).toBe(true)

    /* Guardrail 4: Containment-only merge vs superseded conflict history */
    await curator.admitUserFact({
      recordId: 'fact-editor-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-2',
      trustDomain: 'local-foreground',
      trustedInputSource: 'human-ui',
      content: '默认编辑器是 VS Code',
      occurredAt: 2_420_000_220_000,
    })
    const conflictRes = await curator.mergeOrSupersedeFact({
      existingRecordId: 'fact-editor-1',
      newRecordId: 'fact-editor-2',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-3',
      trustDomain: 'local-foreground',
      trustedInputSource: 'human-ui',
      content: '默认编辑器改成 Neovim',
      occurredAt: 2_420_000_230_000,
    })
    expect(conflictRes.ok).toBe(true)
    expect(conflictRes.resolution).toBe('superseded-conflict')
    expect((await store.getRecord('fact-editor-1'))?.status).toBe('superseded')
    expect((await store.getRecord('fact-editor-2'))?.status).toBe('active')

    /* Guardrail 3: Bounded Identity (<=1200 tokens) & Project (<=800 tokens) projections */
    const bigIdentity = Array.from({ length: 80 }, (_, i) => `身份条目${i}：${'内容'.repeat(25)}`)
    const bigProject = Array.from({ length: 80 }, (_, i) => `项目条目${i}：${'状态'.repeat(20)}`)
    const proj = curator.buildBoundedCuratedProjection({
      identityItems: bigIdentity,
      projectItems: bigProject,
      maxIdentityTokens: 1200,
      maxProjectTokens: 800,
    })
    expect(proj.identityTokens).toBeLessThanOrEqual(1200)
    expect(proj.projectTokens).toBeLessThanOrEqual(800)
    expect(proj.identityDropped).toBeGreaterThan(0)
    expect(proj.projectDropped).toBeGreaterThan(0)

    /* Guardrail 6: Rule hardening emits proposal only (requires per-item human approval, never auto-applies!) */
    const prop = await curator.proposeRuleHardening({
      proposalId: 'rule-prop-1',
      subjectId: 'user:demo',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      title: '构建前自动校验清单',
      rationale: '两次独立构建因残留旧 chunk 失败',
      suggestedChange: '建议在构建脚本前增加旧 chunk 清理检查',
      evidenceRecordIds: ['fact-editor-2'],
      occurredAt: 2_420_000_240_000,
    })
    expect(prop.ok).toBe(true)
    expect(prop.record?.kind).toBe('reflection-proposal')
    expect(prop.record?.metadata?.requiresHumanApproval).toBe(true)
    expect(prop.record?.metadata?.approvedByHuman).toBe(false)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
