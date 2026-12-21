/* Stage D · Group D3: Multimodal Hybrid Retriever with Pre-Fusion Filtering, Slot Isolation & RRF.
 * Guarantees:
 *  - Pre-fusion filtering by subjectId, trustDomain, validUntil, and active non-retracted status BEFORE RRF
 *  - Model-absent / cold-start graceful fallback to FTS5 + CJK bigram + entity + temporal search
 *  - Multi-slot isolation: each embedding slot produces its own ranked list fused via Reciprocal Rank Fusion (k=60);
 *    NEVER mixes raw cosine scores across different model/dimension vector spaces
 *  - Pausable/resumable background slot recomputation preserving canonical records & honoring retraction tombstones
 */
import type { MultimodalEmbeddingAdapter } from './multimodal-embedding-adapter.ts'
import type { SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryRecord, MemoryRecordKind } from './types.ts'

export interface HybridRetrieveInput {
  readonly query: string
  readonly subjectId?: string
  readonly callerTrustDomain: string
  readonly kinds?: readonly MemoryRecordKind[]
  readonly entities?: readonly string[]
  readonly timeRange?: { readonly fromMs?: number; readonly toMs?: number }
  /** Optional explicit per-slot query vectors (e.g. during multi-slot migration or precomputed multimodal queries). */
  readonly slotQueryVectors?: Readonly<Record<string, readonly number[]>>
  readonly foregroundTimeoutMs?: number
  readonly nowMs?: number
  readonly limit?: number
}

export interface HybridRetrieveHit {
  readonly recordId: string
  readonly rrfScore: number
  readonly sources: readonly string[]
  readonly record: CanonicalMemoryRecord
}

export interface HybridRetrieveResult {
  readonly ok: boolean
  readonly degradedToLexicalOnly: boolean
  readonly usedSlots: readonly string[]
  readonly hits: readonly HybridRetrieveHit[]
  readonly telemetry: {
    readonly latencyMs: number
    readonly ftsHitCount: number
    readonly vectorSlotHitCount: number
  }
}

export interface BackgroundReindexJob {
  pause(): void
  resume(): void
  isPaused(): boolean
  runNextBatch(): Promise<{ readonly processed: number; readonly skippedRetracted: number; readonly paused: boolean; readonly done: boolean }>
}

export interface HybridMemoryRetrieverOptions {
  readonly store: SqliteMemoryStore
  readonly embeddingAdapter?: MultimodalEmbeddingAdapter | null
  readonly rrfK?: number
  readonly now?: () => number
}

export interface HybridMemoryRetriever {
  retrieve(input: HybridRetrieveInput): Promise<HybridRetrieveResult>
  startBackgroundReindex(input: {
    readonly slotId: string
    readonly subjectId?: string
    readonly batchSize?: number
  }): BackgroundReindexJob
  getLatencySummary(): { readonly count: number; readonly p50Ms: number; readonly p95Ms: number }
}

export function createHybridMemoryRetriever(options: HybridMemoryRetrieverOptions): HybridMemoryRetriever {
  const { store, embeddingAdapter = null } = options
  const rrfK = Math.max(1, Math.floor(options.rrfK ?? 60))
  const now = options.now ?? (() => Date.now())
  const latencySamples: number[] = []

  const recordLatency = (ms: number): void => {
    latencySamples.push(ms)
    if (latencySamples.length > 256) latencySamples.shift()
  }

  return {
    async retrieve(input) {
      const t0 = performance.now()
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 10)))

      /* 1. Lexical FTS5 + CJK bigram + entity + temporal pre-filtered list */
      const ftsHits = await store.searchFts({
        query: input.query,
        subjectId: input.subjectId,
        callerTrustDomain: input.callerTrustDomain,
        kinds: input.kinds,
        entities: input.entities,
        timeRange: input.timeRange,
        nowMs: ts,
        limit: limit * 2,
      })

      /* 2. Build per-slot query vectors (either caller-supplied or encoded via adapter with non-blocking timeout) */
      const slotVectors = new Map<string, readonly number[]>()
      if (input.slotQueryVectors) {
        for (const [sid, vec] of Object.entries(input.slotQueryVectors)) {
          if (Array.isArray(vec) && vec.length > 0) slotVectors.set(sid, vec)
        }
      }
      if (embeddingAdapter && !slotVectors.has(embeddingAdapter.slotId)) {
        const enc = await embeddingAdapter.encode(
          { modality: 'text', taskType: 'query', text: input.query },
          { foreground: true, timeoutMs: input.foregroundTimeoutMs ?? 250 },
        )
        if (enc.ok && enc.vector.length > 0) {
          slotVectors.set(embeddingAdapter.slotId, enc.vector)
        }
      }

      /* 3. Query each slot independently (NEVER mixing raw cosines across slots!) */
      const rrfByRecord = new Map<string, { score: number; sources: string[] }>()
      const recordCache = new Map<string, CanonicalMemoryRecord>()

      const addRankedList = (sourceLabel: string, ids: readonly string[]): void => {
        for (let rank = 0; rank < ids.length; rank += 1) {
          const rid = ids[rank]!
          const entry = rrfByRecord.get(rid) ?? { score: 0, sources: [] }
          entry.score += 1 / (rrfK + rank + 1)
          if (!entry.sources.includes(sourceLabel)) entry.sources.push(sourceLabel)
          rrfByRecord.set(rid, entry)
        }
      }

      for (const h of ftsHits) recordCache.set(h.recordId, h.record)
      addRankedList('fts5', ftsHits.map((h) => h.recordId))

      const usedSlots: string[] = []
      let vectorSlotHitCount = 0
      for (const [slotId, qVec] of slotVectors.entries()) {
        const slotHits = await store.searchEmbeddingSlot({
          slotId,
          queryVector: qVec,
          subjectId: input.subjectId,
          callerTrustDomain: input.callerTrustDomain,
          nowMs: ts,
          limit: limit * 2,
        })
        if (slotHits.length > 0) {
          usedSlots.push(slotId)
          vectorSlotHitCount += slotHits.length
          addRankedList(`slot:${slotId}`, slotHits.map((s) => s.recordId))
        }
      }

      /* 4. Resolve canonical records & re-verify pre-fusion invariants (kinds/timeRange/entities/active) */
      const rankedEntries = [...rrfByRecord.entries()].sort((a, b) => b[1].score - a[1].score)
      const finalHits: HybridRetrieveHit[] = []
      for (const [rid, meta] of rankedEntries) {
        let rec = recordCache.get(rid) ?? null
        if (!rec) rec = await store.getRecord(rid)
        if (!rec || rec.status !== 'active') continue
        if (rec.validUntil !== null && rec.validUntil <= ts) continue
        if (input.kinds && input.kinds.length > 0 && !input.kinds.includes(rec.kind)) continue
        if (input.timeRange?.fromMs !== undefined && rec.occurredAt < input.timeRange.fromMs) continue
        if (input.timeRange?.toMs !== undefined && rec.occurredAt > input.timeRange.toMs) continue
        if (input.entities && input.entities.length > 0) {
          const lowSet = new Set(rec.entities.map((e) => e.toLowerCase()))
          if (!input.entities.some((want) => lowSet.has(want.toLowerCase()))) continue
        }
        finalHits.push(
          Object.freeze({
            recordId: rid,
            rrfScore: Math.round(meta.score * 100_000) / 100_000,
            sources: Object.freeze(meta.sources),
            record: rec,
          }),
        )
        if (finalHits.length >= limit) break
      }

      const latencyMs = Math.round((performance.now() - t0) * 100) / 100
      recordLatency(latencyMs)

      return Object.freeze({
        ok: true,
        degradedToLexicalOnly: usedSlots.length === 0,
        usedSlots: Object.freeze(usedSlots),
        hits: Object.freeze(finalHits),
        telemetry: Object.freeze({
          latencyMs,
          ftsHitCount: ftsHits.length,
          vectorSlotHitCount,
        }),
      })
    },

    startBackgroundReindex({ slotId, subjectId, batchSize = 8 }) {
      let paused = false
      let cursor = 0
      let snapshotRecords: readonly CanonicalMemoryRecord[] | null = null
      const size = Math.max(1, Math.min(64, Math.floor(batchSize)))

      return {
        pause() {
          paused = true
        },
        resume() {
          paused = false
        },
        isPaused: () => paused,
        async runNextBatch() {
          if (paused) {
            return { processed: 0, skippedRetracted: 0, paused: true, done: false }
          }
          if (!snapshotRecords) {
            snapshotRecords = await store.listRecords({ subjectId, status: 'active', limit: 500 })
          }
          if (!embeddingAdapter || cursor >= snapshotRecords.length) {
            return { processed: 0, skippedRetracted: 0, paused: false, done: true }
          }
          const slice = snapshotRecords.slice(cursor, cursor + size)
          let processed = 0
          let skippedRetracted = 0
          for (const rec of slice) {
            if (paused) break
            cursor += 1
            if (await store.isRetracted(rec.recordId)) {
              skippedRetracted += 1
              continue
            }
            const enc = await embeddingAdapter.encode(
              { modality: 'text', taskType: 'document', title: rec.title, text: rec.content },
              { foreground: false },
            )
            if (enc.ok && enc.vector.length > 0) {
              const wr = await store.putEmbeddingVector({
                slotId,
                recordId: rec.recordId,
                vector: enc.vector,
                updatedAt: now(),
              })
              if (wr.ok) processed += 1
              else if (wr.code === 'retracted-tombstone') skippedRetracted += 1
            }
          }
          return {
            processed,
            skippedRetracted,
            paused,
            done: cursor >= snapshotRecords.length,
          }
        },
      }
    },

    getLatencySummary() {
      if (latencySamples.length === 0) return { count: 0, p50Ms: 0, p95Ms: 0 }
      const sorted = [...latencySamples].sort((a, b) => a - b)
      const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
      return { count: sorted.length, p50Ms: p50, p95Ms: p95 }
    },
  }
}
