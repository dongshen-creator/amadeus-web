/* Stage D Memory Harness · Canonical Contracts (Problem-Agnostic, R-3/R-5/R-6).
 * Defines canonical memory records, off-DB multimodal asset refs, evidence links,
 * embedding slots, grounded trace stage credit, PHASE-Tree layers, and DSH session history adapter seam.
 */

export type MemoryRecordKind =
  | 'world-fact'
  | 'experience'
  | 'observation'
  | 'mental-model'
  | 'skill-note'
  | 'anti-pattern-note'
  | 'staged-candidate'
  | 'reflection-proposal'

export type MemoryProvenance = 'fact' | 'user' | 'tool' | 'inference'

export type MemoryDeliveryLevel =
  | 'none'
  | 'language-composed'
  | 'dispatch-accepted'
  | 'dispatch-confirmed'
  | 'playback-range'
  | 'dispatch-unknown'

export type MemoryRecordStatus = 'active' | 'superseded' | 'retracted' | 'expired'

export interface CanonicalMemoryInput {
  readonly recordId: string
  readonly eventDedupKey?: string | null
  readonly kind: MemoryRecordKind
  readonly subjectId: string
  readonly principalId: string
  readonly sourceOriginId: string
  readonly canonicalOriginKey?: string | null
  readonly provenance: MemoryProvenance
  readonly trustDomain: string
  readonly title?: string
  readonly content: string
  readonly entities?: readonly string[]
  readonly tags?: readonly string[]
  readonly assetIds?: readonly string[]
  readonly dshSessionRef?: string | null
  readonly deliveryLevel?: MemoryDeliveryLevel
  readonly confidence?: number
  readonly pinned?: boolean
  readonly occurredAt: number
  readonly validFrom?: number
  readonly validUntil?: number | null
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface CanonicalMemoryRecord {
  readonly recordId: string
  readonly eventDedupKey: string | null
  readonly kind: MemoryRecordKind
  readonly subjectId: string
  readonly principalId: string
  readonly sourceOriginId: string
  readonly canonicalOriginKey: string
  readonly provenance: MemoryProvenance
  readonly trustDomain: string
  readonly status: MemoryRecordStatus
  readonly supersededBy: string | null
  readonly title: string
  readonly content: string
  readonly entities: readonly string[]
  readonly tags: readonly string[]
  readonly assetIds: readonly string[]
  readonly dshSessionRef: string | null
  readonly deliveryLevel: MemoryDeliveryLevel
  readonly confidence: number
  readonly pinned: boolean
  readonly occurredAt: number
  readonly recordedAt: number
  readonly validFrom: number
  readonly validUntil: number | null
  readonly retractedAt: number | null
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface EvidenceLink {
  readonly linkId: string
  readonly sourceRecordId: string
  readonly derivedRecordId: string
  readonly relation: 'supports' | 'derives' | 'supersedes' | 'contradicts' | 'trace-step'
  readonly createdAt: number
}

export type CanonicalAssetModality = 'image' | 'audio' | 'video' | 'file' | 'text'

export interface CanonicalAssetInput {
  readonly assetId: string
  readonly modality: CanonicalAssetModality
  readonly mimeType: string
  readonly data: Buffer | Uint8Array
  readonly subjectId: string
  readonly trustDomain: string
  readonly summary?: string
  readonly capturedAt: number
}

export interface CanonicalAssetRef {
  readonly assetId: string
  readonly modality: CanonicalAssetModality
  readonly mimeType: string
  readonly sha256: string
  readonly bytes: number
  readonly filePath: string
  readonly subjectId: string
  readonly trustDomain: string
  readonly summary: string
  readonly capturedAt: number
}

export interface EmbeddingSlotDescriptor {
  readonly slotId: string
  readonly modelId: string
  readonly modelRevision: string
  readonly dimensions: number
  readonly modality: 'text' | 'image' | 'audio' | 'video' | 'multimodal'
  readonly active: boolean
  readonly createdAt: number
}

export interface EmbeddingVectorWrite {
  readonly slotId: string
  readonly recordId: string
  readonly assetId?: string | null
  readonly vector: readonly number[]
  readonly updatedAt: number
}

export interface EmbeddingVectorHit {
  readonly slotId: string
  readonly recordId: string
  readonly assetId: string | null
  readonly score: number
}

export interface MemorySearchQuery {
  readonly query: string
  readonly subjectId?: string
  readonly callerTrustDomain: string
  readonly kinds?: readonly MemoryRecordKind[]
  readonly entities?: readonly string[]
  readonly timeRange?: { readonly fromMs?: number; readonly toMs?: number }
  readonly includeAuditRetracted?: boolean
  readonly nowMs?: number
  readonly limit?: number
}

export interface MemorySearchHit {
  readonly recordId: string
  readonly rankScore: number
  readonly record: CanonicalMemoryRecord
}

export interface MemoryStoreStatus {
  readonly ready: boolean
  readonly degraded: boolean
  readonly schemaVersion: number
  readonly dbPath: string
  readonly assetDir: string
  readonly corruptBackupPath: string | null
  readonly alert: string | null
  readonly workerActive: boolean
}

export interface DshSessionHistoryRef {
  readonly sessionId: string
  readonly title: string
  readonly summary: string
  readonly updatedAt: number
}

/**
 * Thin read-only seam over DSH native sessionQuery / sessionReference services so
 * Stage D references DSH session history rather than duplicating raw transcripts.
 */
export interface DshSessionHistoryAdapter {
  querySessions?(input: { readonly query?: string; readonly limit?: number }): Promise<readonly DshSessionHistoryRef[]>
  readSessionExcerpt?(sessionId: string, maxChars?: number): Promise<{ readonly ok: boolean; readonly excerpt?: string }>
}

export type StageCreditOutcome =
  | 'positive-step'
  | 'error-step'
  | 'wasted-retry'
  | 'exploratory-failure'
  | 'final-fix'

export interface StageCreditRecord {
  readonly creditId: string
  readonly traceId: string
  readonly taskId: string
  readonly stageId: string
  readonly activityId: string
  readonly outcome: StageCreditOutcome
  readonly localEffect: string
  readonly actualCostSteps: number
  readonly actualCostMs: number
  readonly correctionOfStageId: string | null
  readonly creditScore: number
  readonly evidenceRecordIds: readonly string[]
  readonly canonicalOriginKey: string
  readonly recordedAt: number
}

export type PhaseTreeLayer = 'moment' | 'session' | 'persona' | 'identity'

export interface EmuCue {
  readonly cueId: string
  readonly label: string
  readonly valence: number
  readonly weight: number
  readonly recordedAt: number
  readonly expiresAt: number
}

export interface PhaseTreeNode {
  readonly nodeId: string
  readonly layer: PhaseTreeLayer
  readonly subjectId: string
  readonly key: string
  readonly summary: string
  readonly pinned: boolean
  readonly authorizedByHuman: boolean
  readonly evidenceRecordIds: readonly string[]
  readonly confidence: number
  readonly validUntil: number | null
  readonly retracted: boolean
  readonly updatedAt: number
}
