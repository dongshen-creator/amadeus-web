/* Stage D · Group D1 (Track 1): Dual-Track Memory, Strict Provenance Isolation & Retraction Propagation.
 * Guarantees:
 *  - Internal-record text NEVER becomes a user fact
 *  - Pure `inference` NEVER auto-promotes directly to `world-fact`
 *  - Failed/unconfirmed external dispatch NEVER records as user-informed (`dispatch-confirmed` or `playback-range` required)
 *  - Retraction propagates via BFS across `evidence_links` to derived mental-models/observations/skill-notes/FTS5/vectors,
 *    and leaves persistent tombstones blocking late async writes & cross-restart resurrection.
 */
import { isInternalRecordText } from '../orchestration/envelope.ts'
import type { PutRecordResult, SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryInput, CanonicalMemoryRecord, MemoryDeliveryLevel } from './types.ts'

export interface DualTrackMemoryServiceOptions {
  readonly store: SqliteMemoryStore
  readonly now?: () => number
  readonly onRetracted?: (retractedIds: readonly string[]) => void
}

export interface DualTrackWriteResult {
  readonly ok: boolean
  readonly code?:
    | 'missing-identity'
    | 'retracted-tombstone'
    | 'backend-unavailable'
    | 'internal-record-cannot-be-user-fact'
    | 'inference-cannot-be-fact'
    | 'unconfirmed-delivery-cannot-be-informed'
    | 'invalid-input'
  readonly deduplicated?: boolean
  readonly record?: CanonicalMemoryRecord
  readonly message?: string
}

export interface DispatchOutcomeInput {
  readonly recordId: string
  readonly subjectId: string
  readonly principalId: string
  readonly sourceOriginId: string
  readonly trustDomain: string
  readonly content: string
  readonly deliveryLevel: MemoryDeliveryLevel
  readonly claimUserInformed: boolean
  readonly occurredAt: number
  readonly eventDedupKey?: string | null
}

export interface RetractionPropagationResult {
  readonly ok: boolean
  readonly rootRecordId: string
  readonly retractedIds: readonly string[]
  readonly invalidatedLinkCount: number
}

export interface DualTrackMemoryService {
  recordMemory(input: CanonicalMemoryInput): Promise<DualTrackWriteResult>
  supersedeMemory(input: {
    readonly oldRecordId: string
    readonly newRecord: CanonicalMemoryInput
  }): Promise<DualTrackWriteResult>
  recordDerivedMemory(input: {
    readonly sourceRecordIds: readonly string[]
    readonly derived: CanonicalMemoryInput
    readonly relation?: 'supports' | 'derives'
  }): Promise<DualTrackWriteResult>
  recordDispatchOutcome(input: DispatchOutcomeInput): Promise<DualTrackWriteResult>
  retractMemoryWithPropagation(recordId: string, reason?: string, nowMs?: number): Promise<RetractionPropagationResult>
}

export function createDualTrackMemoryService(options: DualTrackMemoryServiceOptions): DualTrackMemoryService {
  const { store } = options
  const now = options.now ?? (() => Date.now())

  const validateWriteGuards = (input: CanonicalMemoryInput): DualTrackWriteResult | null => {
    /* Mechanical guard 1: Internal reminder / system-internal payloads NEVER become user facts or world-facts */
    if (
      (input.provenance === 'user' || input.kind === 'world-fact') &&
      (isInternalRecordText(input.content) || isInternalRecordText(input.title || ''))
    ) {
      return {
        ok: false,
        code: 'internal-record-cannot-be-user-fact',
        message: 'D1 provenance guard: internal-record text cannot be recorded as a user fact or world-fact.',
      }
    }
    /* Mechanical guard 2: Pure inference NEVER auto-promotes directly to world-fact */
    if (input.provenance === 'inference' && input.kind === 'world-fact') {
      return {
        ok: false,
        code: 'inference-cannot-be-fact',
        message: 'D1 provenance guard: pure inference cannot be written directly as a world-fact.',
      }
    }
    return null
  }

  const mapPutResult = (res: PutRecordResult): DualTrackWriteResult => ({
    ok: res.ok,
    ...(res.code ? { code: res.code } : {}),
    deduplicated: res.deduplicated,
    ...(res.record ? { record: res.record } : {}),
    ...(res.message ? { message: res.message } : {}),
  })

  return {
    async recordMemory(input) {
      const blocked = validateWriteGuards(input)
      if (blocked) return blocked
      return mapPutResult(await store.putRecord(input))
    },

    async supersedeMemory({ oldRecordId, newRecord }) {
      const blocked = validateWriteGuards(newRecord)
      if (blocked) return blocked
      const res = await store.putRecord(newRecord)
      if (!res.ok || !res.record) return mapPutResult(res)
      await store.updateRecordStatus({
        recordId: oldRecordId,
        status: 'superseded',
        supersededBy: res.record.recordId,
      })
      await store.addEvidenceLink({
        linkId: `sup:${oldRecordId}->${res.record.recordId}`,
        sourceRecordId: oldRecordId,
        derivedRecordId: res.record.recordId,
        relation: 'supersedes',
        createdAt: now(),
      })
      return mapPutResult(res)
    },

    async recordDerivedMemory({ sourceRecordIds, derived, relation = 'derives' }) {
      const blocked = validateWriteGuards(derived)
      if (blocked) return blocked
      /* Refuse deriving from already-retracted sources */
      for (const sid of sourceRecordIds) {
        if (await store.isRetracted(sid)) {
          return {
            ok: false,
            code: 'retracted-tombstone',
            message: `Cannot derive memory from retracted source ${sid}`,
          }
        }
      }
      const res = await store.putRecord(derived)
      if (!res.ok || !res.record) return mapPutResult(res)
      const ts = now()
      for (const sid of sourceRecordIds) {
        await store.addEvidenceLink({
          linkId: `${relation}:${sid}->${res.record.recordId}`,
          sourceRecordId: sid,
          derivedRecordId: res.record.recordId,
          relation,
          createdAt: ts,
        })
      }
      return mapPutResult(res)
    },

    async recordDispatchOutcome(input) {
      const isConfirmed =
        input.deliveryLevel === 'dispatch-confirmed' || input.deliveryLevel === 'playback-range'
      if (input.claimUserInformed && !isConfirmed) {
        return {
          ok: false,
          code: 'unconfirmed-delivery-cannot-be-informed',
          message: `D1 delivery guard: deliveryLevel=${input.deliveryLevel} cannot be recorded as user-informed.`,
        }
      }
      return mapPutResult(
        await store.putRecord({
          recordId: input.recordId,
          eventDedupKey: input.eventDedupKey ?? null,
          kind: 'experience',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: input.sourceOriginId,
          provenance: 'tool',
          trustDomain: input.trustDomain,
          title: input.claimUserInformed ? '已确认用户知悉记录' : '投递过程记录',
          content: input.content,
          deliveryLevel: input.deliveryLevel,
          occurredAt: input.occurredAt,
          metadata: { claimUserInformed: input.claimUserInformed },
        }),
      )
    },

    async retractMemoryWithPropagation(recordId, reason = 'user-retracted', nowMs) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const retractedIds: string[] = []
      const visited = new Set<string>()
      const queue: string[] = [recordId]
      let invalidatedLinkCount = 0

      while (queue.length > 0) {
        const currentId = queue.shift()!
        if (visited.has(currentId)) continue
        visited.add(currentId)

        await store.updateRecordStatus({
          recordId: currentId,
          status: 'retracted',
          retractedAt: ts,
          reason,
        })
        retractedIds.push(currentId)

        const outgoing = await store.getEvidenceLinksFrom(currentId)
        for (const link of outgoing) {
          if (link.relation !== 'derives' && link.relation !== 'supports') continue
          invalidatedLinkCount += 1
          const targetId = link.derivedRecordId
          if (visited.has(targetId)) continue
          /* Check whether target still has ANY non-retracted supporting source; if none remain, propagate retraction! */
          const incoming = await store.getEvidenceLinksTo(targetId)
          const supportLinks = incoming.filter((l) => l.relation === 'derives' || l.relation === 'supports')
          let hasActiveSupport = false
          for (const sl of supportLinks) {
            if (visited.has(sl.sourceRecordId)) continue
            const srcRec = await store.getRecord(sl.sourceRecordId)
            const srcTomb = await store.isRetracted(sl.sourceRecordId)
            if (srcRec && srcRec.status === 'active' && !srcTomb) {
              hasActiveSupport = true
              break
            }
          }
          if (!hasActiveSupport) {
            queue.push(targetId)
          }
        }
      }

      try {
        options.onRetracted?.(retractedIds)
      } catch {
        /* isolate listener */
      }
      return Object.freeze({
        ok: true,
        rootRecordId: recordId,
        retractedIds: Object.freeze(retractedIds),
        invalidatedLinkCount,
      })
    },
  }
}
