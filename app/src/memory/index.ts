/* Stage D Memory Harness · Public Barrel Exports */
export type {
  MemoryRecordKind,
  MemoryProvenance,
  MemoryDeliveryLevel,
  MemoryRecordStatus,
  CanonicalMemoryInput,
  CanonicalMemoryRecord,
  EvidenceLink,
  CanonicalAssetModality,
  CanonicalAssetInput,
  CanonicalAssetRef,
  EmbeddingSlotDescriptor,
  EmbeddingVectorWrite,
  EmbeddingVectorHit,
  MemorySearchQuery,
  MemorySearchHit,
  MemoryStoreStatus,
  DshSessionHistoryRef,
  DshSessionHistoryAdapter,
  StageCreditOutcome,
  StageCreditRecord,
  PhaseTreeLayer,
  EmuCue,
  PhaseTreeNode,
} from './types.ts'

export {
  MEMORY_SCHEMA_VERSION,
  tokenizeForCjkFts,
  isLocalTrustDomain,
  canAudienceReadTrustDomain,
  createSqliteMemoryStore,
  type SqliteMemoryStoreOptions,
  type PutRecordResult,
  type SqliteMemoryStore,
} from './sqlite-memory-store.ts'

export {
  createDualTrackMemoryService,
  type DualTrackMemoryServiceOptions,
  type DualTrackWriteResult,
  type DispatchOutcomeInput,
  type RetractionPropagationResult,
  type DualTrackMemoryService,
} from './dual-track-and-retraction.ts'

export {
  createGroundedTraceCreditEngine,
  type GroundedStageInput,
  type EvidenceRefItem,
  type CrystallizeNoteInput,
  type GroundedTraceCreditEngineOptions,
  type GroundedTraceCreditEngine,
} from './grounded-trace-credit.ts'

export {
  containsSensitiveSecretText,
  estimateMemoryTokens,
  createNativeCurationGuardrails,
  type NativeCurationGuardrailsOptions,
  type BoundedCuratedProjectionResult,
  type NativeCurationGuardrails,
} from './curation-guardrails.ts'

export {
  createCuratedMemoryMcpBridge,
  type CuratedMcpToolResult,
  type CuratedMcpToolInvoker,
  type CuratedMcpProbeStage,
  type CuratedMcpCapabilityProbe,
  type CuratedMcpImportSummary,
  type CuratedMcpSanitizedStatus,
  type PendingRemoteReconciliation,
  type CuratedMemoryMcpBridgeOptions,
  type FederatedContextResult,
  type CuratedMemoryMcpBridge,
} from './curated-mcp-bridge.ts'

export {
  importCuratedMemoriesReadOnly,
  type CuratedReadOnlyImportOptions,
  type CuratedReadOnlyImportResult,
} from './wife-readonly-importer.ts'

export {
  createMultimodalEmbeddingAdapter,
  type EmbeddingEncodeRequest,
  type EmbeddingEncodeResult,
  type MultimodalEmbeddingAdapterOptions,
  type MultimodalEmbeddingAdapter,
} from './multimodal-embedding-adapter.ts'

export {
  createHybridMemoryRetriever,
  type HybridRetrieveInput,
  type HybridRetrieveHit,
  type HybridRetrieveResult,
  type BackgroundReindexJob,
  type HybridMemoryRetrieverOptions,
  type HybridMemoryRetriever,
} from './hybrid-retriever.ts'

export {
  MEMORY_REFLECTOR_CAPABILITY_ID,
  MEMORY_REFLECTOR_COMPONENT_ID,
  createPhaseTreeStore,
  createBoundedMemoryReflector,
  type PhaseTreeStoreOptions,
  type PhaseTreeLayerView,
  type PhaseTreeStore,
  type BoundedMemoryReflectorOptions,
  type BoundedReflectionResult,
  type BoundedMemoryReflector,
} from './phase-tree-and-reflector.ts'

import { createCuratedMemoryMcpBridge, type CuratedMcpToolInvoker } from './curated-mcp-bridge.ts'
import { createNativeCurationGuardrails } from './curation-guardrails.ts'
import { createDualTrackMemoryService } from './dual-track-and-retraction.ts'
import { createGroundedTraceCreditEngine } from './grounded-trace-credit.ts'
import { createHybridMemoryRetriever } from './hybrid-retriever.ts'
import { createMultimodalEmbeddingAdapter, type MultimodalEmbeddingAdapterOptions } from './multimodal-embedding-adapter.ts'
import { createPhaseTreeStore, createBoundedMemoryReflector } from './phase-tree-and-reflector.ts'
import { createSqliteMemoryStore } from './sqlite-memory-store.ts'
import type { DshSessionHistoryAdapter } from './types.ts'

export interface StageDMemoryHarnessOptions {
  readonly dbPath: string
  readonly assetDir: string
  readonly curatedMcpEnabled?: boolean
  readonly curatedMcpToolPrefix?: string
  readonly curatedMcpAvailableToolNames?: (() => readonly string[]) | null
  readonly curatedMcpIsServerOnline?: (() => boolean) | null
  readonly curatedMcpInvoker?: CuratedMcpToolInvoker | null
  readonly embedding?: MultimodalEmbeddingAdapterOptions
  readonly sessionHistoryAdapter?: DshSessionHistoryAdapter
  readonly maxReflectionsPerDay?: number
  readonly onAlert?: (message: string) => void
  readonly now?: () => number
}

export async function createStageDMemoryHarness(options: StageDMemoryHarnessOptions) {
  const store = await createSqliteMemoryStore({
    dbPath: options.dbPath,
    assetDir: options.assetDir,
    onAlert: options.onAlert,
    now: options.now,
  })
  const dualTrack = createDualTrackMemoryService({ store, now: options.now })
  const traceCredit = createGroundedTraceCreditEngine({ store, now: options.now })
  const guardrails = createNativeCurationGuardrails({ store, dualTrack, now: options.now })
  const curatedBridge = createCuratedMemoryMcpBridge({
    store,
    dualTrack,
    enabled: options.curatedMcpEnabled !== false,
    toolPrefix: options.curatedMcpToolPrefix,
    availableToolNames: options.curatedMcpAvailableToolNames ?? null,
    isServerOnline: options.curatedMcpIsServerOnline ?? null,
    invokeTool: options.curatedMcpInvoker ?? null,
    now: options.now,
  })
  const embeddingAdapter = createMultimodalEmbeddingAdapter(options.embedding)
  const retriever = createHybridMemoryRetriever({ store, embeddingAdapter, now: options.now })
  const phaseTree = createPhaseTreeStore({ store, now: options.now })
  const reflector = createBoundedMemoryReflector({
    store,
    dualTrack,
    maxRunsPerDay: options.maxReflectionsPerDay,
    now: options.now,
  })

  return Object.freeze({
    store,
    dualTrack,
    traceCredit,
    guardrails,
    curatedBridge,
    embeddingAdapter,
    retriever,
    phaseTree,
    reflector,
    sessionHistoryAdapter: options.sessionHistoryAdapter ?? null,
    async dispose() {
      await embeddingAdapter.dispose()
      await store.close()
    },
  })
}
