/* Stage D · Group D4: Finite Growth, PHASE-Tree Resistance Layers & Bounded Reflection (`cap.memory.reflector`).
 * Guarantees:
 *  - Four resistance layers: `moment` (transient <=6h) < `session` (<=24h) < `persona` (corroborated) < `identity` (human-authorized only!)
 *  - Optional low-weight `EMU` cue (weight <=0.35, bounded TTL) NEVER writes `identity`
 *  - Bounded `cap.memory.reflector` is a `processing` component (NOT Watchdog), emits `reflection-proposal` only (`autoApplyForbidden: true`),
 *    never expands permissions or auto-edits skills/rules, never resurrects retracted records, and skips when zero new evidence exists
 *  - Finite-growth sweep expires old unpinned observations while preserving `pinned: true` items; explicit retraction always overrides `pinned`
 */
import type { DualTrackMemoryService } from './dual-track-and-retraction.ts'
import type { SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryRecord, EmuCue, PhaseTreeLayer, PhaseTreeNode } from './types.ts'

export const MEMORY_REFLECTOR_CAPABILITY_ID = 'cap.memory.reflector'
export const MEMORY_REFLECTOR_COMPONENT_ID = 'amadeus.memory-reflector'

const DEFAULT_MOMENT_TTL_MS = 6 * 3_600_000
const DEFAULT_SESSION_TTL_MS = 24 * 3_600_000
const PHASE_TREE_KV_KEY = 'phase-tree-nodes-v1'
const EMU_CUES_KV_KEY = 'phase-tree-emu-cues-v1'
const REFLECTOR_STATE_KV_KEY = 'bounded-reflector-state-v1'

export interface PhaseTreeStoreOptions {
  readonly store: SqliteMemoryStore
  readonly now?: () => number
}

export interface PhaseTreeLayerView {
  readonly moment: readonly PhaseTreeNode[]
  readonly session: readonly PhaseTreeNode[]
  readonly persona: readonly PhaseTreeNode[]
  readonly identity: readonly PhaseTreeNode[]
  readonly activeEmuCues: readonly EmuCue[]
}

export interface PhaseTreeStore {
  upsertNode(input: {
    readonly nodeId: string
    readonly layer: PhaseTreeLayer
    readonly subjectId: string
    readonly key: string
    readonly summary: string
    readonly pinned?: boolean
    readonly authorizedByHuman?: boolean
    readonly evidenceRecordIds: readonly string[]
    readonly confidence?: number
    readonly validUntil?: number | null
    readonly nowMs?: number
  }): Promise<{ readonly ok: boolean; readonly code?: 'ok' | 'identity-requires-human-authorization' | 'persona-requires-evidence'; readonly node?: PhaseTreeNode }>

  recordEmuCue(cue: EmuCue): Promise<{ readonly ok: boolean; readonly cue: EmuCue }>

  getActiveLayerView(input: { readonly subjectId: string; readonly nowMs?: number }): Promise<PhaseTreeLayerView>

  runFiniteGrowthSweep(input: {
    readonly subjectId?: string
    readonly nowMs?: number
    readonly unpinnedMaxAgeMs?: number
  }): Promise<{ readonly ok: boolean; readonly expiredRecordIds: readonly string[]; readonly expiredPhaseNodeIds: readonly string[] }>
}

export function createPhaseTreeStore(options: PhaseTreeStoreOptions): PhaseTreeStore {
  const { store } = options
  const now = options.now ?? (() => Date.now())

  const loadNodes = async (): Promise<PhaseTreeNode[]> => {
    const saved = await store.kvGet<PhaseTreeNode[]>(PHASE_TREE_KV_KEY)
    return Array.isArray(saved) ? [...saved] : []
  }

  const saveNodes = async (nodes: readonly PhaseTreeNode[]): Promise<void> => {
    await store.kvSet(PHASE_TREE_KV_KEY, nodes.slice(-256))
  }

  const loadEmuCues = async (): Promise<EmuCue[]> => {
    const saved = await store.kvGet<EmuCue[]>(EMU_CUES_KV_KEY)
    return Array.isArray(saved) ? [...saved] : []
  }

  const saveEmuCues = async (cues: readonly EmuCue[]): Promise<void> => {
    await store.kvSet(EMU_CUES_KV_KEY, cues.slice(-32))
  }

  return {
    async upsertNode(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      /* Resistance Layer 4: Identity strictly requires explicit human authorization! */
      if (input.layer === 'identity' && !input.authorizedByHuman) {
        return { ok: false, code: 'identity-requires-human-authorization' }
      }
      /* Resistance Layer 3: Persona requires either human authorization or >=2 evidence items */
      if (input.layer === 'persona' && !input.authorizedByHuman && input.evidenceRecordIds.length < 2) {
        return { ok: false, code: 'persona-requires-evidence' }
      }

      const defaultValidUntil =
        input.layer === 'moment'
          ? ts + DEFAULT_MOMENT_TTL_MS
          : input.layer === 'session'
            ? ts + DEFAULT_SESSION_TTL_MS
            : null

      const node: PhaseTreeNode = Object.freeze({
        nodeId: input.nodeId.trim(),
        layer: input.layer,
        subjectId: input.subjectId.trim(),
        key: input.key.trim(),
        summary: input.summary.trim().slice(0, 600),
        pinned: Boolean(input.pinned),
        authorizedByHuman: Boolean(input.authorizedByHuman),
        evidenceRecordIds: Object.freeze([...new Set(input.evidenceRecordIds)]),
        confidence: typeof input.confidence === 'number' && Number.isFinite(input.confidence) ? Math.max(0, Math.min(1, input.confidence)) : 0.8,
        validUntil: input.validUntil !== undefined ? input.validUntil : defaultValidUntil,
        retracted: false,
        updatedAt: ts,
      })

      const nodes = await loadNodes()
      const idx = nodes.findIndex((n) => n.nodeId === node.nodeId)
      if (idx >= 0) nodes[idx] = node
      else nodes.push(node)
      await saveNodes(nodes)
      return { ok: true, code: 'ok', node }
    },

    async recordEmuCue(cue) {
      /* EMU is strictly optional, low-weight (capped <=0.35), time-bounded cue; never writes Identity */
      const clamped: EmuCue = Object.freeze({
        ...cue,
        weight: Math.max(0, Math.min(0.35, Number(cue.weight) || 0.15)),
      })
      const cues = await loadEmuCues()
      cues.push(clamped)
      await saveEmuCues(cues)
      return { ok: true, cue: clamped }
    },

    async getActiveLayerView({ subjectId, nowMs }) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const nodes = await loadNodes()
      const cues = await loadEmuCues()
      const byLayer: Record<PhaseTreeLayer, PhaseTreeNode[]> = {
        moment: [],
        session: [],
        persona: [],
        identity: [],
      }

      for (const n of nodes) {
        if (n.subjectId !== subjectId) continue
        if (n.retracted) continue
        if (n.validUntil !== null && n.validUntil <= ts) continue
        /* Ensure none of the backing evidence records were retracted */
        let allEvidenceRetracted = n.evidenceRecordIds.length > 0
        for (const eid of n.evidenceRecordIds) {
          if (!(await store.isRetracted(eid))) {
            allEvidenceRetracted = false
            break
          }
        }
        if (allEvidenceRetracted && !n.authorizedByHuman) continue
        byLayer[n.layer].push(n)
      }

      const activeEmuCues = cues.filter((c) => c.expiresAt > ts)
      return Object.freeze({
        moment: Object.freeze(byLayer.moment),
        session: Object.freeze(byLayer.session),
        persona: Object.freeze(byLayer.persona),
        identity: Object.freeze(byLayer.identity),
        activeEmuCues: Object.freeze(activeEmuCues),
      })
    },

    async runFiniteGrowthSweep({ subjectId, nowMs, unpinnedMaxAgeMs = 30 * 86_400_000 }) {
      const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
      const expiredRecordIds: string[] = []
      const expiredPhaseNodeIds: string[] = []

      /* 1. Sweep unpinned old records in SQLite canonical store (pinned records survive normal decay!) */
      const records = await store.listRecords({ subjectId, status: 'active', limit: 500 })
      for (const rec of records) {
        if (rec.pinned) continue
        const expiredByWindow = rec.validUntil !== null && rec.validUntil <= ts
        const expiredByAge =
          (rec.kind === 'observation' || rec.kind === 'staged-candidate') &&
          ts - rec.occurredAt >= unpinnedMaxAgeMs
        if (expiredByWindow || expiredByAge) {
          await store.updateRecordStatus({ recordId: rec.recordId, status: 'expired' })
          expiredRecordIds.push(rec.recordId)
        }
      }

      /* 2. Sweep expired unpinned PHASE-Tree nodes */
      const nodes = await loadNodes()
      const kept: PhaseTreeNode[] = []
      for (const n of nodes) {
        if (subjectId && n.subjectId !== subjectId) {
          kept.push(n)
          continue
        }
        if (!n.pinned && n.validUntil !== null && n.validUntil <= ts) {
          expiredPhaseNodeIds.push(n.nodeId)
          continue
        }
        kept.push(n)
      }
      await saveNodes(kept)

      return Object.freeze({
        ok: true,
        expiredRecordIds: Object.freeze(expiredRecordIds),
        expiredPhaseNodeIds: Object.freeze(expiredPhaseNodeIds),
      })
    },
  }
}

interface ReflectorPersistedState {
  dayKey: string
  runsToday: number
  lastEvidenceDigestBySubject: Record<string, string>
}

export interface BoundedMemoryReflectorOptions {
  readonly store: SqliteMemoryStore
  readonly dualTrack: DualTrackMemoryService
  readonly maxRunsPerDay?: number
  readonly now?: () => number
}

export interface BoundedReflectionResult {
  readonly ok: boolean
  readonly skippedReason: null | 'no-new-evidence' | 'reflection-budget-exhausted'
  readonly proposals: readonly CanonicalMemoryRecord[]
  readonly runsToday: number
  readonly maxRunsPerDay: number
}

export interface BoundedMemoryReflector {
  readonly capabilityId: string
  runBoundedReflection(input: {
    readonly subjectId: string
    readonly principalId: string
    readonly trustDomain: string
    readonly nowMs?: number
  }): Promise<BoundedReflectionResult>
}

export function createBoundedMemoryReflector(options: BoundedMemoryReflectorOptions): BoundedMemoryReflector {
  const { store, dualTrack } = options
  const maxRunsPerDay = Math.max(1, Math.min(12, Math.floor(options.maxRunsPerDay ?? 3)))
  const now = options.now ?? (() => Date.now())

  const dayKeyOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)

  return {
    capabilityId: MEMORY_REFLECTOR_CAPABILITY_ID,

    async runBoundedReflection(input) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const today = dayKeyOf(ts)
      const saved = (await store.kvGet<ReflectorPersistedState>(REFLECTOR_STATE_KV_KEY)) ?? {
        dayKey: today,
        runsToday: 0,
        lastEvidenceDigestBySubject: {},
      }
      const state: ReflectorPersistedState =
        saved.dayKey === today
          ? { dayKey: today, runsToday: saved.runsToday, lastEvidenceDigestBySubject: { ...saved.lastEvidenceDigestBySubject } }
          : { dayKey: today, runsToday: 0, lastEvidenceDigestBySubject: { ...saved.lastEvidenceDigestBySubject } }

      /* Gate 1: Gather ONLY active, non-retracted, non-proposal canonical evidence! */
      const activeRecs = (await store.listRecords({ subjectId: input.subjectId, status: 'active', limit: 100 }))
        .filter((r) => r.kind !== 'reflection-proposal')
      const verifiedEvidence: CanonicalMemoryRecord[] = []
      for (const r of activeRecs) {
        if (await store.isRetracted(r.recordId)) continue
        if (r.validUntil !== null && r.validUntil <= ts) continue
        verifiedEvidence.push(r)
      }

      const evidenceDigest = verifiedEvidence
        .map((r) => `${r.recordId}@${r.recordedAt}`)
        .sort()
        .join('|')

      /* Gate 2: Zero new evidence -> ZERO self-triggering reflection cycles! */
      if (!evidenceDigest || state.lastEvidenceDigestBySubject[input.subjectId] === evidenceDigest) {
        return Object.freeze({
          ok: true,
          skippedReason: 'no-new-evidence',
          proposals: Object.freeze([]),
          runsToday: state.runsToday,
          maxRunsPerDay,
        })
      }

      /* Gate 3: Daily reflection budget ceiling */
      if (state.runsToday >= maxRunsPerDay) {
        return Object.freeze({
          ok: true,
          skippedReason: 'reflection-budget-exhausted',
          proposals: Object.freeze([]),
          runsToday: state.runsToday,
          maxRunsPerDay,
        })
      }

      /* 3D bounded reflection (temporal + factual + logical): produces proposals ONLY, NEVER edits rules/skills/permissions! */
      const sourceIds = verifiedEvidence.slice(0, 8).map((r) => r.recordId)
      const preview = verifiedEvidence
        .slice(0, 4)
        .map((r) => `- [${r.kind}] ${r.title || r.recordId}: ${r.content.slice(0, 80)}`)
        .join('\n')
      const proposalId = `reflect-prop-${input.subjectId}-${ts}-${state.runsToday + 1}`

      const res = await dualTrack.recordDerivedMemory({
        sourceRecordIds: sourceIds,
        relation: 'supports',
        derived: {
          recordId: proposalId,
          kind: 'reflection-proposal',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: `${MEMORY_REFLECTOR_COMPONENT_ID}:${proposalId}`,
          provenance: 'inference',
          trustDomain: input.trustDomain,
          title: `阶段反思提案 (${today})`,
          content: `基于 ${verifiedEvidence.length} 条有效未撤回证据的三维整理提案（待人工审核）：\n${preview}`,
          occurredAt: ts,
          metadata: {
            reflectorCapabilityId: MEMORY_REFLECTOR_CAPABILITY_ID,
            dimensions: ['temporal', 'factual', 'logical'],
            requiresHumanApproval: true,
            approvedByHuman: false,
            autoApplyForbidden: true,
            permissionExpansionForbidden: true,
          },
        },
      })

      state.runsToday += 1
      state.lastEvidenceDigestBySubject[input.subjectId] = evidenceDigest
      await store.kvSet(REFLECTOR_STATE_KV_KEY, state)

      return Object.freeze({
        ok: true,
        skippedReason: null,
        proposals: Object.freeze(res.ok && res.record ? [res.record] : []),
        runsToday: state.runsToday,
        maxRunsPerDay,
      })
    },
  }
}
