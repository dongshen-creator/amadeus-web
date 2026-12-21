/* M2 Stage D · Group D4: Finite Growth, PHASE-Tree Resistance Layers & Bounded Reflection (`cap.memory.reflector`).
 * Verifies all 6 D4 RED -> GREEN assertions:
 *  1. Yesterday's transient `moment` state expires and NEVER impersonates today's current state
 *  2. Single emotion/EMU cue or inference NEVER rewrites `identity` (requires explicit human authorization & confirmation)
 *  3. Bounded `cap.memory.reflector` (processing component, NOT Watchdog) NEVER expands permissions or auto-edits skills/rules (emits proposals only)
 *  4. User-retracted memory NEVER resurrects via derived reflection
 *  5. Zero new evidence produces zero self-triggering reflection cycles (strict budget + new-evidence gate)
 *  6. Same person/activity across day boundary & store restart recalls real grounded experiences; pinned survives normal decay while explicit retraction overrides pinned
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createBoundedMemoryReflector,
  createDualTrackMemoryService,
  createPhaseTreeStore,
  createSqliteMemoryStore,
} from '../../src/memory/index.ts'

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M2 Stage D · D4: Finite Growth, PHASE-Tree & Bounded Reflection', () => {
  it('D4-1 & D4-2: Yesterday transient Moment never impersonates today; single EMU cue or inference never rewrites Identity without explicit human authorization', async () => {
    const dir = mkTmpDir('amadeus-d4-phase-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const tree = createPhaseTreeStore({ store })

    const day1 = 2_440_000_000_000
    const day2 = day1 + 26 * 3_600_000 // +26 hours (next day)

    /* Record transient Moment on Day 1 (default TTL <= 6 hours) */
    const mRes = await tree.upsertNode({
      nodeId: 'moment-day1-busy',
      layer: 'moment',
      subjectId: 'user:primary',
      key: 'current-mood',
      summary: '昨天临时赶编译很着急',
      evidenceRecordIds: ['ev-day1'],
      nowMs: day1,
    })
    expect(mRes.ok).toBe(true)

    /* Attach optional low-weight EMU cue */
    const emu = await tree.recordEmuCue({
      cueId: 'emu-frustrated-1',
      label: 'frustrated',
      valence: -0.7,
      weight: 0.25,
      recordedAt: day1,
      expiresAt: day1 + 3_600_000,
    })
    expect(emu.ok).toBe(true)

    /* On Day 2, yesterday's Moment MUST NOT appear in active current state! */
    const day2Active = await tree.getActiveLayerView({ subjectId: 'user:primary', nowMs: day2 })
    expect(day2Active.moment.some((n) => n.nodeId === 'moment-day1-busy')).toBe(false)

    /* Single EMU cue or unconfirmed inference attempting to rewrite Identity MUST be rejected! */
    const badId = await tree.upsertNode({
      nodeId: 'id-rewrite-attempt',
      layer: 'identity',
      subjectId: 'user:primary',
      key: 'core-personality',
      summary: '根据一次烦躁情绪改写长期核心身份',
      authorizedByHuman: false,
      evidenceRecordIds: ['emu-frustrated-1'],
      nowMs: day2,
    })
    expect(badId.ok).toBe(false)
    expect(badId.code).toBe('identity-requires-human-authorization')

    /* Explicit human-authorized Identity update succeeds */
    const okId = await tree.upsertNode({
      nodeId: 'id-core-1',
      layer: 'identity',
      subjectId: 'user:primary',
      key: 'preferred-name',
      summary: '核心称呼与长期身份设定（经用户确认）',
      authorizedByHuman: true,
      pinned: true,
      evidenceRecordIds: ['human-confirm-1'],
      nowMs: day2,
    })
    expect(okId.ok).toBe(true)
    const activeAfter = await tree.getActiveLayerView({ subjectId: 'user:primary', nowMs: day2 })
    expect(activeAfter.identity.some((n) => n.nodeId === 'id-core-1')).toBe(true)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D4-3, D4-4 & D4-5: Bounded reflector emits proposals only (never edits rules/permissions), never resurrects retracted memory, and zero new evidence triggers zero self-cycles', async () => {
    const dir = mkTmpDir('amadeus-d4-reflect-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const dual = createDualTrackMemoryService({ store })
    const reflector = createBoundedMemoryReflector({
      store,
      dualTrack: dual,
      maxRunsPerDay: 2,
    })

    const t0 = 2_440_100_000_000
    await dual.recordMemory({
      recordId: 'exp-a',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-1',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '调试规律 1',
      content: '先查构建产物清单再查运行时接口更省时间',
      occurredAt: t0,
    })
    await dual.recordMemory({
      recordId: 'exp-retracted',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-2',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '将被撤回的经验',
      content: '敏感已被撤回的旧习惯条目',
      occurredAt: t0 + 1000,
    })

    /* Retract exp-retracted BEFORE reflection */
    await dual.retractMemoryWithPropagation('exp-retracted', 'user-retracted', t0 + 2000)

    /* First reflection run with new evidence -> produces bounded proposal only (never auto-applies!) */
    const r1 = await reflector.runBoundedReflection({
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      nowMs: t0 + 5000,
    })
    expect(r1.ok).toBe(true)
    expect(r1.skippedReason).toBeNull()
    expect(r1.proposals.length).toBeGreaterThanOrEqual(1)
    expect(r1.proposals[0]!.kind).toBe('reflection-proposal')
    expect(r1.proposals[0]!.metadata.autoApplyForbidden).toBe(true)
    expect(r1.proposals[0]!.metadata.requiresHumanApproval).toBe(true)
    /* Retracted record MUST NOT appear or resurrect in any reflection proposal! */
    expect(r1.proposals.every((p) => !p.content.includes('敏感已被撤回'))).toBe(true)

    /* Second reflection run with ZERO new evidence -> MUST be skipped cleanly without self-triggering! */
    const r2 = await reflector.runBoundedReflection({
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      nowMs: t0 + 10_000,
    })
    expect(r2.ok).toBe(true)
    expect(r2.skippedReason).toBe('no-new-evidence')
    expect(r2.proposals).toHaveLength(0)

    /* Even with new evidence, exceeding daily budget caps reflection cleanly! */
    await dual.recordMemory({
      recordId: 'exp-b',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-3',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '新增观察 2',
      occurredAt: t0 + 15_000,
    })
    const r3 = await reflector.runBoundedReflection({
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      nowMs: t0 + 20_000,
    })
    expect(r3.ok).toBe(true)
    expect(r3.skippedReason).toBeNull()

    await dual.recordMemory({
      recordId: 'exp-c',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-4',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '新增观察 3（应触及每日预算上限）',
      occurredAt: t0 + 25_000,
    })
    const r4 = await reflector.runBoundedReflection({
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      nowMs: t0 + 30_000,
    })
    expect(r4.ok).toBe(true)
    expect(r4.skippedReason).toBe('reflection-budget-exhausted')
    expect(r4.proposals).toHaveLength(0)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D4-6: Cross-day & cross-restart recall preserves real grounded experiences; pinned survives normal decay while explicit retraction overrides pinned', async () => {
    const dir = mkTmpDir('amadeus-d4-crossday-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    const day1 = 2_440_200_000_000
    const day35 = day1 + 35 * 86_400_000 // +35 days

    const store1 = await createSqliteMemoryStore({ dbPath, assetDir })
    const dual1 = createDualTrackMemoryService({ store: store1 })
    const tree1 = createPhaseTreeStore({ store: store1 })

    await dual1.recordMemory({
      recordId: 'exp-pinned-milestone',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-milestone',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '重要长期协作约定',
      content: '每次发布前都必须走统一验收基线并保留完整回退备份',
      pinned: true,
      occurredAt: day1,
    })
    await dual1.recordMemory({
      recordId: 'exp-ephemeral-noise',
      kind: 'observation',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-day1-temp',
      provenance: 'tool',
      trustDomain: 'local-foreground',
      title: '一次性临时状态',
      content: '35 天前的临时日志片段',
      pinned: false,
      occurredAt: day1,
    })

    /* Run finite-growth decay sweep 35 days later: unpinned old observation decays, pinned experience SURVIVES! */
    const sweep = await tree1.runFiniteGrowthSweep({
      subjectId: 'user:primary',
      nowMs: day35,
      unpinnedMaxAgeMs: 30 * 86_400_000,
    })
    expect(sweep.expiredRecordIds).toContain('exp-ephemeral-noise')
    expect(sweep.expiredRecordIds).not.toContain('exp-pinned-milestone')
    await store1.close()

    /* Across restart on Day 35: pinned grounded experience is accurately recalled! */
    const store2 = await createSqliteMemoryStore({ dbPath, assetDir })
    const dual2 = createDualTrackMemoryService({ store: store2 })
    const hits = await store2.searchFts({
      query: '回退备份',
      subjectId: 'user:primary',
      callerTrustDomain: 'local-foreground',
      nowMs: day35,
    })
    expect(hits.some((h) => h.recordId === 'exp-pinned-milestone')).toBe(true)

    /* Explicit retraction ALWAYS overrides pinned! */
    await dual2.retractMemoryWithPropagation('exp-pinned-milestone', 'user-explicit-retract-pinned', day35 + 1000)
    const afterRetract = await store2.searchFts({
      query: '回退备份',
      subjectId: 'user:primary',
      callerTrustDomain: 'local-foreground',
      nowMs: day35 + 2000,
    })
    expect(afterRetract.some((h) => h.recordId === 'exp-pinned-milestone')).toBe(false)

    await store2.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
