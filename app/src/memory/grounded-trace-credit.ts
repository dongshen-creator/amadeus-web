/* Stage D · Group D1 (Track 2): Grounded Trace Credit & Evidence-Gated Procedural Memory.
 * Guarantees:
 *  - Stage-level credit is recomputable & distinguishes positive-step, error-step, wasted-retry, exploratory-failure, final-fix
 *  - Wrong/wasted steps inside an eventually-succeeding trace NEVER get unconditional positive credit
 *  - Independent evidence counts distinct `canonicalOriginKey` values (same origin cited N times = 1!)
 *  - Crystallizing `skill-note` / `anti-pattern-note` requires >= minIndependentOrigins (default 2) and binds evidence_links
 */
import type { SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryRecord, StageCreditOutcome, StageCreditRecord } from './types.ts'

export interface GroundedStageInput {
  readonly stageId: string
  readonly activityId: string
  readonly outcome: StageCreditOutcome
  readonly localEffect: string
  readonly actualCostSteps: number
  readonly actualCostMs: number
  readonly correctionOfStageId?: string | null
  readonly evidenceRecordIds: readonly string[]
  readonly canonicalOriginKey: string
}

export interface EvidenceRefItem {
  readonly recordId: string
  readonly canonicalOriginKey: string
}

export interface CrystallizeNoteInput {
  readonly noteId: string
  readonly noteKind: 'skill-note' | 'anti-pattern-note'
  readonly subjectId: string
  readonly principalId: string
  readonly trustDomain: string
  readonly title: string
  readonly content: string
  readonly evidence: readonly EvidenceRefItem[]
  readonly minIndependentOrigins?: number
  readonly nowMs?: number
}

export interface GroundedTraceCreditEngineOptions {
  readonly store: SqliteMemoryStore
  readonly now?: () => number
}

export interface GroundedTraceCreditEngine {
  recomputeCreditScore(stage: Pick<StageCreditRecord, 'outcome' | 'actualCostSteps' | 'actualCostMs' | 'correctionOfStageId'>): number
  scoreTraceStages(input: {
    readonly traceId: string
    readonly taskId: string
    readonly finalSucceeded: boolean
    readonly stages: readonly GroundedStageInput[]
    readonly nowMs?: number
  }): Promise<readonly StageCreditRecord[]>
  countIndependentEvidence(items: readonly EvidenceRefItem[]): number
  tryCrystallizeNote(input: CrystallizeNoteInput): Promise<{
    readonly ok: boolean
    readonly code?: 'insufficient-independent-evidence' | 'retracted-tombstone' | 'backend-unavailable' | 'missing-identity'
    readonly independentOriginCount: number
    readonly record?: CanonicalMemoryRecord
  }>
}

export function createGroundedTraceCreditEngine(options: GroundedTraceCreditEngineOptions): GroundedTraceCreditEngine {
  const { store } = options
  const now = options.now ?? (() => Date.now())

  const recomputeCreditScore: GroundedTraceCreditEngine['recomputeCreditScore'] = (stage) => {
    const costPenalty = Math.min(0.35, Math.max(0, stage.actualCostSteps - 1) * 0.04 + Math.max(0, stage.actualCostMs) / 120_000)
    switch (stage.outcome) {
      case 'final-fix': {
        const bonus = stage.correctionOfStageId ? 0.15 : 0
        return Math.round((0.85 + bonus - costPenalty) * 10_000) / 10_000
      }
      case 'positive-step':
        return Math.round((0.6 - costPenalty) * 10_000) / 10_000
      case 'exploratory-failure':
        /* Bounded informative diagnostic failure: tiny negative cost, NOT large error penalty */
        return Math.round((-0.1 - costPenalty * 0.5) * 10_000) / 10_000
      case 'error-step':
        return Math.round((-0.6 - costPenalty) * 10_000) / 10_000
      case 'wasted-retry':
        return Math.round((-0.8 - costPenalty) * 10_000) / 10_000
      default:
        return 0
    }
  }

  const countIndependentEvidence = (items: readonly EvidenceRefItem[]): number => {
    const origins = new Set<string>()
    for (const item of items) {
      const k = String(item.canonicalOriginKey || '').trim()
      if (k) origins.add(k)
    }
    return origins.size
  }

  return {
    recomputeCreditScore,

    async scoreTraceStages(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const results: StageCreditRecord[] = []
      for (const s of input.stages) {
        /* Note: finalSucceeded NEVER turns error-step or wasted-retry into a positive credit score! */
        const score = recomputeCreditScore({
          outcome: s.outcome,
          actualCostSteps: s.actualCostSteps,
          actualCostMs: s.actualCostMs,
          correctionOfStageId: s.correctionOfStageId ?? null,
        })
        const rec: StageCreditRecord = Object.freeze({
          creditId: `credit:${input.traceId}:${s.stageId}`,
          traceId: input.traceId,
          taskId: input.taskId,
          stageId: s.stageId,
          activityId: s.activityId,
          outcome: s.outcome,
          localEffect: s.localEffect,
          actualCostSteps: s.actualCostSteps,
          actualCostMs: s.actualCostMs,
          correctionOfStageId: s.correctionOfStageId ?? null,
          creditScore: score,
          evidenceRecordIds: Object.freeze([...s.evidenceRecordIds]),
          canonicalOriginKey: s.canonicalOriginKey,
          recordedAt: ts,
        })
        results.push(rec)
      }
      await store.kvSet(`trace-credits:${input.traceId}`, results)
      return Object.freeze(results)
    },

    countIndependentEvidence,

    async tryCrystallizeNote(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const minOrigins = Math.max(1, Math.floor(input.minIndependentOrigins ?? 2))

      /* Filter out any retracted source evidence BEFORE counting independent origins */
      const activeEvidence: EvidenceRefItem[] = []
      for (const ev of input.evidence) {
        if (await store.isRetracted(ev.recordId)) continue
        activeEvidence.push(ev)
      }
      const independentOriginCount = countIndependentEvidence(activeEvidence)
      if (independentOriginCount < minOrigins) {
        return {
          ok: false,
          code: 'insufficient-independent-evidence',
          independentOriginCount,
        }
      }

      const saved = await store.putRecord({
        recordId: input.noteId,
        kind: input.noteKind,
        subjectId: input.subjectId,
        principalId: input.principalId,
        sourceOriginId: `crystallized:${input.noteId}`,
        canonicalOriginKey: `crystallized:${input.noteId}`,
        provenance: 'inference',
        trustDomain: input.trustDomain,
        title: input.title,
        content: input.content,
        occurredAt: ts,
        metadata: {
          independentOriginCount,
          sourceOrigins: [...new Set(activeEvidence.map((e) => e.canonicalOriginKey))],
        },
      })
      if (!saved.ok || !saved.record) {
        return {
          ok: false,
          code: (saved.code as 'retracted-tombstone' | 'backend-unavailable' | 'missing-identity') ?? 'backend-unavailable',
          independentOriginCount,
        }
      }
      for (const ev of activeEvidence) {
        await store.addEvidenceLink({
          linkId: `supports:${ev.recordId}->${saved.record.recordId}`,
          sourceRecordId: ev.recordId,
          derivedRecordId: saved.record.recordId,
          relation: 'supports',
          createdAt: ts,
        })
      }
      return {
        ok: true,
        independentOriginCount,
        record: saved.record,
      }
    },
  }
}
