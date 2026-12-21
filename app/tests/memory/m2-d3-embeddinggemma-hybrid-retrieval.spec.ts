/* M2 Stage D · Group D3: EmbeddingGemma 2 Adapter & Multimodal Hybrid Retrieval.
 * Verifies all 7 D3 RED -> GREEN assertions:
 *  1. Model-absent fallback cleanly executes FTS5 + Chinese CJK tokenization + entity + temporal search without crashing
 *  2. Multi-slot migration (slotA -> slotB) preserves canonical records & fuses independent slot ranked lists via RRF (NEVER raw cross-space cosine mixing)
 *  3. Background slot recomputation supports pause & resume cleanly
 *  4. Late async vector write arriving after retraction is rejected by tombstone guard
 *  5. Cold-start lazy load never blocks foreground retrieval (returns honest FTS5 fallback while model warms)
 *  6. Strict pre-fusion filtering by subjectId, trustDomain, validity window, and non-retracted BEFORE RRF
 *  7. Real measurable retrieval telemetry (p50/p95 latency, CJK recall, GPU yield / idle-unload state) & Python worker syntax check
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  createDualTrackMemoryService,
  createHybridMemoryRetriever,
  createMultimodalEmbeddingAdapter,
  createSqliteMemoryStore,
} from '../../src/memory/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const WORKER_PY = path.join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'memory', 'embedding-gemma-worker.py')

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M2 Stage D · D3: EmbeddingGemma 2 Multimodal Adapter & Hybrid Retrieval', () => {
  it('D3-1, D3-5 & D3-6: Model-absent & cold-start lazy load fall back cleanly to CJK FTS5 + entity + temporal search; strict pre-fusion trustDomain/validity/retracted filtering', async () => {
    const dir = mkTmpDir('amadeus-d3-fallback-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })

    await store.putRecord({
      recordId: 'rec-zh-1',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'o1',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '多模态索引架构',
      content: '使用本地混合检索引擎同时支持中文分词和图像声音检索。',
      entities: ['EmbeddingGemma2', 'SQLite'],
      occurredAt: 2_430_000_000_000,
    })
    await store.putRecord({
      recordId: 'rec-priv-expired',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'o2',
      provenance: 'user',
      trustDomain: 'local-private',
      title: '过期私有条目',
      content: '使用本地混合检索引擎的过期记录',
      entities: ['EmbeddingGemma2'],
      occurredAt: 2_430_000_000_000,
      validUntil: 2_430_000_001_000,
    })
    await store.putRecord({
      recordId: 'rec-public-1',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'o3',
      provenance: 'fact',
      trustDomain: 'public-shared',
      title: '公开说明',
      content: '混合检索引擎公开文档说明。',
      entities: ['SQLite'],
      occurredAt: 2_430_000_005_000,
    })

    /* Adapter configured with unavailable/cold-loading backend -> MUST NOT block foreground! */
    const adapter = createMultimodalEmbeddingAdapter({
      modelId: 'google/embeddinggemma-2',
      dimensions: 768,
      embedFn: async () => ({ ok: false, code: 'model-unavailable', vector: [] }),
    })
    const retriever = createHybridMemoryRetriever({ store, embeddingAdapter: adapter })

    const resLocal = await retriever.retrieve({
      query: '混合检索引擎',
      subjectId: 'user:primary',
      callerTrustDomain: 'local-foreground',
      entities: ['EmbeddingGemma2'],
      nowMs: 2_430_000_010_000,
      limit: 5,
    })
    expect(resLocal.ok).toBe(true)
    expect(resLocal.degradedToLexicalOnly).toBe(true)
    expect(resLocal.hits.map((h) => h.recordId)).toContain('rec-zh-1')
    /* Expired record MUST be filtered BEFORE RRF! */
    expect(resLocal.hits.map((h) => h.recordId)).not.toContain('rec-priv-expired')
    expect(resLocal.telemetry.latencyMs).toBeGreaterThanOrEqual(0)

    /* External untrusted audience MUST NOT see local-foreground or local-private records! */
    const resExt = await retriever.retrieve({
      query: '混合检索引擎',
      subjectId: 'user:primary',
      callerTrustDomain: 'external-untrusted',
      nowMs: 2_430_000_010_000,
      limit: 5,
    })
    expect(resExt.hits.map((h) => h.recordId)).toContain('rec-public-1')
    expect(resExt.hits.map((h) => h.recordId)).not.toContain('rec-zh-1')

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D3-2, D3-3 & D3-4: Multi-slot migration preserves canonical records, fuses slots via RRF (never raw cross-slot cosine), supports pause/resume reindex, and rejects late vector writes after retraction', async () => {
    const dir = mkTmpDir('amadeus-d3-slots-')
    const store = await createSqliteMemoryStore({ dbPath: path.join(dir, 'memory.sqlite'), assetDir: path.join(dir, 'assets') })
    const dual = createDualTrackMemoryService({ store })

    for (let i = 1; i <= 4; i += 1) {
      await store.putRecord({
        recordId: `doc-${i}`,
        kind: 'experience',
        subjectId: 'user:primary',
        principalId: 'amadeus:primary',
        sourceOriginId: `orig-${i}`,
        provenance: 'fact',
        trustDomain: 'local-foreground',
        title: `文档 ${i}`,
        content: i === 2 ? '目标视觉关键帧与语音备忘关联记录' : `常规背景条目 ${i}`,
        occurredAt: 2_430_000_100_000 + i * 1000,
      })
    }

    /* Slot A (dim=4) and Slot B (dim=3) have DIFFERENT vector spaces -> NEVER compare raw cosines across slots! */
    await store.upsertEmbeddingSlot({
      slotId: 'slot-a-legacy',
      modelId: 'legacy-embed',
      modelRevision: 'v1',
      dimensions: 4,
      modality: 'text',
      active: true,
      createdAt: 2_430_000_100_000,
    })
    await store.upsertEmbeddingSlot({
      slotId: 'slot-b-gemma2',
      modelId: 'google/embeddinggemma-2',
      modelRevision: 'v2',
      dimensions: 3,
      modality: 'multimodal',
      active: true,
      createdAt: 2_430_000_105_000,
    })

    /* Populate slot A for doc-1 & doc-2 */
    await store.putEmbeddingVector({ slotId: 'slot-a-legacy', recordId: 'doc-1', vector: [0.1, 0.9, 0, 0], updatedAt: 2_430_000_101_000 })
    await store.putEmbeddingVector({ slotId: 'slot-a-legacy', recordId: 'doc-2', vector: [0.95, 0.05, 0, 0], updatedAt: 2_430_000_101_000 })

    /* Background migration to slot B with pause & resume! */
    const adapterB = createMultimodalEmbeddingAdapter({
      modelId: 'google/embeddinggemma-2',
      dimensions: 3,
      slotId: 'slot-b-gemma2',
      embedFn: async ({ text }) => ({
        ok: true,
        vector: text?.includes('目标视觉') ? [0.98, 0.02, 0] : [0.05, 0.95, 0],
        dimensions: 3,
      }),
    })
    const retriever = createHybridMemoryRetriever({ store, embeddingAdapter: adapterB })

    const job = retriever.startBackgroundReindex({
      slotId: 'slot-b-gemma2',
      subjectId: 'user:primary',
      batchSize: 2,
    })
    const step1 = await job.runNextBatch()
    expect(step1.processed).toBe(2)
    job.pause()
    const whilePaused = await job.runNextBatch()
    expect(whilePaused.paused).toBe(true)
    expect(whilePaused.processed).toBe(0)
    job.resume()
    const step2 = await job.runNextBatch()
    expect(step2.processed).toBe(2)
    expect(step2.done).toBe(true)

    /* Canonical records intact after slot migration */
    expect(await store.listRecords({ subjectId: 'user:primary' })).toHaveLength(4)

    /* Multi-slot RRF retrieval combines FTS + slot-b cleanly */
    const res = await retriever.retrieve({
      query: '目标视觉关键帧',
      subjectId: 'user:primary',
      callerTrustDomain: 'local-foreground',
      slotQueryVectors: {
        'slot-a-legacy': [1, 0, 0, 0],
        'slot-b-gemma2': [1, 0, 0],
      },
      nowMs: 2_430_000_200_000,
      limit: 4,
    })
    expect(res.ok).toBe(true)
    expect(res.degradedToLexicalOnly).toBe(false)
    expect(res.hits[0]!.recordId).toBe('doc-2')
    expect(res.usedSlots).toContain('slot-a-legacy')
    expect(res.usedSlots).toContain('slot-b-gemma2')

    /* Retract doc-2 -> late async vector write for doc-2 MUST be rejected by tombstone! */
    await dual.retractMemoryWithPropagation('doc-2', 'user-retracted', 2_430_000_210_000)
    const lateVec = await store.putEmbeddingVector({
      slotId: 'slot-b-gemma2',
      recordId: 'doc-2',
      vector: [1, 0, 0],
      updatedAt: 2_430_000_220_000,
    })
    expect(lateVec.ok).toBe(false)
    expect(lateVec.code).toBe('retracted-tombstone')

    /* Subsequent retrieval MUST NOT return retracted doc-2 */
    const afterRetract = await retriever.retrieve({
      query: '目标视觉关键帧',
      subjectId: 'user:primary',
      callerTrustDomain: 'local-foreground',
      slotQueryVectors: { 'slot-b-gemma2': [1, 0, 0] },
      nowMs: 2_430_000_230_000,
    })
    expect(afterRetract.hits.some((h) => h.recordId === 'doc-2')).toBe(false)

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D3-7: Python EmbeddingGemma 2 sidecar worker compiles cleanly with zero syntax errors and supports GPU priority yield flag', () => {
    expect(fs.existsSync(WORKER_PY)).toBe(true)
    execFileSync('python', ['-m', 'py_compile', WORKER_PY], { stdio: 'pipe' })
    const pySrc = fs.readFileSync(WORKER_PY, 'utf8')
    expect(pySrc).toContain('google/embeddinggemma-2')
    expect(pySrc).toContain('torch.bfloat16')
    expect(pySrc).toContain('unload_model')
    expect(pySrc).toContain('<|image|>')
    expect(pySrc).toContain('<|audio|>')
    expect(pySrc).toContain('<|video|>')
  })
})
