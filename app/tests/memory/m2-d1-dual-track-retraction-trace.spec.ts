/* M2 Stage D · Group D1: Dual-Track Memory, Retraction Propagation & Grounded Trace Credit.
 * Verifies all 6 D1 RED -> GREEN assertions:
 *  1. Corrected user preference supersedes old value; normal recall no longer returns old preference
 *  2. Retracted source record propagates along evidence_links to derived summaries/mental-models/skill-notes/FTS/vectors and NEVER resurrects across restart OR late async index callback
 *  3. Failed/unconfirmed external dispatch is NEVER recorded as informed to user (strict deliveryLevel separation)
 *  4. Internal reminders / internal-record payloads NEVER become user facts
 *  5. Useless/wrong step inside an eventually-succeeding trace does NOT receive unconditional positive credit (recomputable stageCredit distinguishes positive-step, error-step, wasted-retry, exploratory-failure, final-fix)
 *  6. Multiple projections derived from the same canonicalOriginKey do NOT count as independent corroborating evidence
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createDualTrackMemoryService,
  createGroundedTraceCreditEngine,
  createSqliteMemoryStore,
} from '../../src/memory/index.ts'

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M2 Stage D · D1: Dual-Track Memory, Retraction Propagation & Grounded Trace Credit', () => {
  it('D1-1 & D1-2: Preference supersession hides old value; retraction propagates to derived views/FTS/vectors and blocks restart & late async resurrection', async () => {
    const dir = mkTmpDir('amadeus-d1-retract-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    const store1 = await createSqliteMemoryStore({ dbPath, assetDir })
    const mem1 = createDualTrackMemoryService({ store: store1 })

    /* Record initial user preference */
    const oldPref = await mem1.recordMemory({
      recordId: 'pref-old',
      kind: 'world-fact',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'human-turn-1',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '回复风格偏好',
      content: '用户喜欢长篇大论逐条展开说明',
      occurredAt: 2_410_000_000_000,
    })
    expect(oldPref.ok).toBe(true)

    /* User corrects preference -> old preference is superseded! */
    const newPref = await mem1.supersedeMemory({
      oldRecordId: 'pref-old',
      newRecord: {
        recordId: 'pref-new',
        kind: 'world-fact',
        subjectId: 'user:primary',
        principalId: 'amadeus:primary',
        sourceOriginId: 'human-turn-2',
        provenance: 'user',
        trustDomain: 'local-foreground',
        title: '回复风格偏好',
        content: '用户更喜欢简洁直接给结论',
        occurredAt: 2_410_000_010_000,
      },
    })
    expect(newPref.ok).toBe(true)

    const hits = await store1.searchFts({ query: '长篇大论', subjectId: 'user:primary', callerTrustDomain: 'local-foreground' })
    expect(hits.some((h) => h.recordId === 'pref-old')).toBe(false)
    const newHits = await store1.searchFts({ query: '简洁直接', subjectId: 'user:primary', callerTrustDomain: 'local-foreground' })
    expect(newHits.some((h) => h.recordId === 'pref-new')).toBe(true)

    /* Derived mental model & skill note backed ONLY by pref-new */
    await mem1.recordDerivedMemory({
      sourceRecordIds: ['pref-new'],
      derived: {
        recordId: 'mm-concise',
        kind: 'mental-model',
        subjectId: 'user:primary',
        principalId: 'amadeus:primary',
        sourceOriginId: 'derived:mm-concise',
        provenance: 'inference',
        trustDomain: 'local-foreground',
        title: '沟通模型',
        content: '向该用户汇报时优先简洁直接给出要点',
        occurredAt: 2_410_000_020_000,
      },
    })

    await store1.upsertEmbeddingSlot({
      slotId: 'slot-v1',
      modelId: 'test-embed',
      modelRevision: '1',
      dimensions: 3,
      modality: 'text',
      active: true,
      createdAt: 2_410_000_000_000,
    })
    await store1.putEmbeddingVector({ slotId: 'slot-v1', recordId: 'pref-new', vector: [1, 0, 0], updatedAt: 2_410_000_021_000 })
    await store1.putEmbeddingVector({ slotId: 'slot-v1', recordId: 'mm-concise', vector: [1, 0, 0], updatedAt: 2_410_000_021_000 })

    /* Retract source pref-new -> MUST propagate to mm-concise, FTS5, and embedding vectors! */
    const ret = await mem1.retractMemoryWithPropagation('pref-new', 'user-requested-forget', 2_410_000_030_000)
    expect(ret.ok).toBe(true)
    expect(ret.retractedIds).toContain('pref-new')
    expect(ret.retractedIds).toContain('mm-concise')

    /* Late async embedding callback trying to write vector for retracted record MUST be rejected! */
    const lateVec = await store1.putEmbeddingVector({ slotId: 'slot-v1', recordId: 'pref-new', vector: [1, 0, 0], updatedAt: 2_410_000_040_000 })
    expect(lateVec.ok).toBe(false)
    expect(lateVec.code).toBe('retracted-tombstone')

    /* Normal recall returns ZERO retracted records; audit inspection can still see retracted history */
    expect(await store1.searchFts({ query: '简洁直接', subjectId: 'user:primary', callerTrustDomain: 'local-foreground' })).toHaveLength(0)
    expect(await store1.searchEmbeddingSlot({ slotId: 'slot-v1', queryVector: [1, 0, 0], subjectId: 'user:primary', callerTrustDomain: 'local-foreground' })).toHaveLength(0)

    await store1.close()

    /* Across restart: tombstone persists, retracted record NEVER resurrects! */
    const store2 = await createSqliteMemoryStore({ dbPath, assetDir })
    const mem2 = createDualTrackMemoryService({ store: store2 })
    expect(await store2.isRetracted('pref-new')).toBe(true)
    expect(await store2.isRetracted('mm-concise')).toBe(true)
    const resurrectAttempt = await mem2.recordMemory({
      recordId: 'pref-new',
      kind: 'world-fact',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'late-callback',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '试图在重启后复活',
      occurredAt: 2_410_000_050_000,
    })
    expect(resurrectAttempt.ok).toBe(false)
    expect(resurrectAttempt.code).toBe('retracted-tombstone')

    await store2.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D1-3 & D1-4: Unconfirmed/failed dispatch is never recorded as informed; internal reminders never become user facts; inference never auto-promotes to fact', async () => {
    const dir = mkTmpDir('amadeus-d1-guards-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const mem = createDualTrackMemoryService({ store })

    /* Failed / unconfirmed dispatch cannot be logged as user-informed fact */
    const unconfirmed = await mem.recordDispatchOutcome({
      recordId: 'disp-1',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'dispatch:ext-1',
      trustDomain: 'local-foreground',
      content: '已告知用户任务完成',
      deliveryLevel: 'dispatch-unknown',
      claimUserInformed: true,
      occurredAt: 2_410_000_100_000,
    })
    expect(unconfirmed.ok).toBe(false)
    expect(unconfirmed.code).toBe('unconfirmed-delivery-cannot-be-informed')

    /* Confirmed delivery IS allowed */
    const confirmed = await mem.recordDispatchOutcome({
      recordId: 'disp-2',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'dispatch:ext-2',
      trustDomain: 'local-foreground',
      content: '已确认送达构建结果摘要',
      deliveryLevel: 'dispatch-confirmed',
      claimUserInformed: true,
      occurredAt: 2_410_000_110_000,
    })
    expect(confirmed.ok).toBe(true)

    /* Internal reminder text MUST NEVER be recorded as a user fact! */
    const internalAsUser = await mem.recordMemory({
      recordId: 'fake-user-1',
      kind: 'world-fact',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'internal:timer',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '[视觉触发执行回执] 后台任务完成，请向用户播报',
      occurredAt: 2_410_000_120_000,
    })
    expect(internalAsUser.ok).toBe(false)
    expect(internalAsUser.code).toBe('internal-record-cannot-be-user-fact')

    /* Pure inference cannot be stored as world-fact directly without corroborated evidence! */
    const inferAsFact = await mem.recordMemory({
      recordId: 'infer-fact-1',
      kind: 'world-fact',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'llm-guess-1',
      provenance: 'inference',
      trustDomain: 'local-foreground',
      content: '推测用户一定使用 macOS',
      occurredAt: 2_410_000_130_000,
    })
    expect(inferAsFact.ok).toBe(false)
    expect(inferAsFact.code).toBe('inference-cannot-be-fact')

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D1-5 & D1-6: Grounded trace credit distinguishes wrong/wasted steps inside succeeding trace, and same canonicalOriginKey never double-counts as independent evidence', async () => {
    const dir = mkTmpDir('amadeus-d1-trace-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const traceEngine = createGroundedTraceCreditEngine({ store })

    /* A trace that eventually succeeds, containing: wrong error step, wasted retry, and final fix */
    const credits = await traceEngine.scoreTraceStages({
      traceId: 'trace-build-99',
      taskId: 'task-build',
      finalSucceeded: true,
      stages: [
        {
          stageId: 's1-wrong',
          activityId: 'act-1',
          outcome: 'error-step',
          localEffect: 'wrote invalid flag causing syntax failure',
          actualCostSteps: 2,
          actualCostMs: 1800,
          evidenceRecordIds: ['ev-1'],
          canonicalOriginKey: 'origin:run-99',
        },
        {
          stageId: 's2-wasted-retry',
          activityId: 'act-1',
          outcome: 'wasted-retry',
          localEffect: 'repeated exact same broken command with zero change',
          actualCostSteps: 2,
          actualCostMs: 1600,
          evidenceRecordIds: ['ev-2'],
          canonicalOriginKey: 'origin:run-99',
        },
        {
          stageId: 's3-final-fix',
          activityId: 'act-1',
          outcome: 'final-fix',
          localEffect: 'corrected build flag and passed all checks',
          actualCostSteps: 1,
          actualCostMs: 900,
          correctionOfStageId: 's1-wrong',
          evidenceRecordIds: ['ev-3'],
          canonicalOriginKey: 'origin:run-99',
        },
      ],
      nowMs: 2_410_000_200_000,
    })

    const byId = new Map(credits.map((c) => [c.stageId, c]))
    /* Wrong step & wasted retry MUST NOT get positive credit just because the trace eventually succeeded! */
    expect(byId.get('s1-wrong')!.creditScore).toBeLessThan(0)
    expect(byId.get('s2-wasted-retry')!.creditScore).toBeLessThan(0)
    expect(byId.get('s3-final-fix')!.creditScore).toBeGreaterThan(0)

    /* Recomputable derived score */
    const recomputed = traceEngine.recomputeCreditScore(byId.get('s3-final-fix')!)
    expect(recomputed).toBeCloseTo(byId.get('s3-final-fix')!.creditScore, 4)

    /* Same canonicalOriginKey cited 3 times across different projections -> ONLY 1 independent evidence! */
    const countSame = traceEngine.countIndependentEvidence([
      { recordId: 'r1', canonicalOriginKey: 'origin:run-99' },
      { recordId: 'r2', canonicalOriginKey: 'origin:run-99' },
      { recordId: 'r3', canonicalOriginKey: 'origin:run-99' },
    ])
    expect(countSame).toBe(1)

    /* Crystallizing a SkillNote requires >= 2 independent canonical origins! */
    const blockedCrystal = await traceEngine.tryCrystallizeNote({
      noteId: 'skill-note-1',
      noteKind: 'skill-note',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      title: '单次偶然经验',
      content: '只出现一次的技巧不应直接固化',
      evidence: [
        { recordId: 'r1', canonicalOriginKey: 'origin:run-99' },
        { recordId: 'r2', canonicalOriginKey: 'origin:run-99' },
      ],
      nowMs: 2_410_000_210_000,
    })
    expect(blockedCrystal.ok).toBe(false)
    expect(blockedCrystal.code).toBe('insufficient-independent-evidence')

    const allowedCrystal = await traceEngine.tryCrystallizeNote({
      noteId: 'skill-note-2',
      noteKind: 'skill-note',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      trustDomain: 'local-foreground',
      title: '多源验证的清理技巧',
      content: '构建前清理旧产物的跨两次独立运行验证经验',
      evidence: [
        { recordId: 'r1', canonicalOriginKey: 'origin:run-99' },
        { recordId: 'r4', canonicalOriginKey: 'origin:run-105' },
      ],
      nowMs: 2_410_000_220_000,
    })
    expect(allowedCrystal.ok).toBe(true)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
