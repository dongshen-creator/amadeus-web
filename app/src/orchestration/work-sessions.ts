/* M2 Closure Group A (A5): First-Class Independent Work Sessionization Registry.
 * Projects independent non-chat work streams (heterogeneous watch, document co-reading,
 * external channel stream, ephemeral self-built pipeline work items) into the unified session rail
 * with DSH-aligned governance (bounded ledger, rolling compaction, permission & status, detail inspect,
 * one-click archive/cleanup), while mechanically excluding shared hardware peripherals
 * (mic / camera / speaker) so they NEVER pollute the session list. */

export type WorkSessionKind =
  | 'heterogeneous-watch'
  | 'document-reading'
  | 'external-channel'
  | 'ephemeral-pipeline'
  | 'custom-work'

export type WorkSessionStatus = 'running' | 'waiting-external' | 'paused' | 'completed' | 'archived' | 'error'

const EXCLUDED_PERIPHERAL_KINDS = new Set<string>([
  'peripheral-mic',
  'peripheral-camera',
  'peripheral-speaker',
  'mic',
  'camera',
  'speaker',
  'shared-peripheral',
])

export interface WorkSessionEntry {
  readonly seq: number
  readonly role: 'system' | 'assistant' | 'user' | 'event'
  readonly text: string
  readonly recordedAt: number
}

export interface WorkSessionRecord {
  readonly workSessionId: string
  readonly kind: WorkSessionKind
  readonly title: string
  readonly nodeId: string | null
  readonly status: WorkSessionStatus
  readonly permissionPreset: string
  readonly archived: boolean
  readonly archivedReason: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly foldedSummary: string
  readonly entries: readonly WorkSessionEntry[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface RegisterWorkSessionInput {
  readonly workSessionId: string
  readonly kind: WorkSessionKind | string
  readonly title: string
  readonly nodeId?: string | null
  readonly status?: WorkSessionStatus
  readonly permissionPreset?: string
  readonly metadata?: Record<string, unknown>
}

export interface WorkSessionRegistry {
  registerWorkSession(input: RegisterWorkSessionInput): {
    readonly ok: boolean
    readonly code?: 'peripheral-excluded' | 'invalid-id'
    readonly error?: string
    readonly session?: WorkSessionRecord
  }
  updateStatus(workSessionId: string, status: WorkSessionStatus, detail?: string): boolean
  appendEntry(
    workSessionId: string,
    entry: { readonly role: WorkSessionEntry['role']; readonly text: string; readonly recordedAt?: number },
  ): { readonly ok: boolean; readonly compacted?: boolean }
  inspectWorkSession(workSessionId: string): {
    readonly ok: boolean
    readonly session?: WorkSessionRecord
    readonly error?: string
  }
  listWorkSessions(options?: { readonly includeArchived?: boolean }): readonly WorkSessionRecord[]
  archiveWorkSession(workSessionId: string, reason?: string): { readonly ok: boolean; readonly session?: WorkSessionRecord }
  removeWorkSession(workSessionId: string): boolean
}

interface MutableWorkSession {
  workSessionId: string
  kind: WorkSessionKind
  title: string
  nodeId: string | null
  status: WorkSessionStatus
  permissionPreset: string
  archived: boolean
  archivedReason: string | null
  createdAt: number
  updatedAt: number
  foldedSummary: string
  entries: WorkSessionEntry[]
  seq: number
  metadata: Record<string, unknown>
}

export function createWorkSessionRegistry(options: {
  readonly maxEntriesPerSession?: number
  readonly now?: () => number
} = {}): WorkSessionRegistry {
  const maxEntries = Math.max(8, Math.min(256, Number(options.maxEntriesPerSession) || 48))
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const sessions = new Map<string, MutableWorkSession>()

  const snapshotOf = (s: MutableWorkSession): WorkSessionRecord =>
    Object.freeze({
      workSessionId: s.workSessionId,
      kind: s.kind,
      title: s.title,
      nodeId: s.nodeId,
      status: s.status,
      permissionPreset: s.permissionPreset,
      archived: s.archived,
      archivedReason: s.archivedReason,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      foldedSummary: s.foldedSummary,
      entries: s.entries.map((e) => Object.freeze({ ...e })),
      metadata: Object.freeze({ ...s.metadata }),
    })

  return {
    registerWorkSession(input: RegisterWorkSessionInput) {
      const rawKind = String(input.kind || '').trim().toLowerCase()
      if (EXCLUDED_PERIPHERAL_KINDS.has(rawKind)) {
        return {
          ok: false,
          code: 'peripheral-excluded',
          error: `Shared hardware peripheral "${rawKind}" stays a topology node and cannot pollute the session rail.`,
        }
      }
      const id = String(input.workSessionId || '').trim()
      if (!id) {
        return { ok: false, code: 'invalid-id', error: 'workSessionId is required' }
      }
      const ts = now()
      const existing = sessions.get(id)
      const normalizedKind: WorkSessionKind =
        rawKind === 'heterogeneous-watch' ||
        rawKind === 'document-reading' ||
        rawKind === 'external-channel' ||
        rawKind === 'ephemeral-pipeline'
          ? rawKind
          : 'custom-work'

      if (existing) {
        existing.title = String(input.title || existing.title).slice(0, 120)
        if (input.nodeId !== undefined) existing.nodeId = input.nodeId
        if (input.status) existing.status = input.status
        if (input.permissionPreset) existing.permissionPreset = input.permissionPreset
        if (input.metadata) existing.metadata = { ...existing.metadata, ...input.metadata }
        existing.archived = false
        existing.archivedReason = null
        existing.updatedAt = ts
        return { ok: true, session: snapshotOf(existing) }
      }

      const rec: MutableWorkSession = {
        workSessionId: id,
        kind: normalizedKind,
        title: String(input.title || id).slice(0, 120),
        nodeId: input.nodeId ?? null,
        status: input.status ?? 'running',
        permissionPreset: input.permissionPreset ?? 'workspace-write',
        archived: false,
        archivedReason: null,
        createdAt: ts,
        updatedAt: ts,
        foldedSummary: '',
        entries: [],
        seq: 0,
        metadata: input.metadata ? { ...input.metadata } : {},
      }
      sessions.set(id, rec)
      return { ok: true, session: snapshotOf(rec) }
    },

    updateStatus(workSessionId: string, status: WorkSessionStatus, detail?: string) {
      const rec = sessions.get(workSessionId)
      if (!rec) return false
      rec.status = status
      rec.updatedAt = now()
      if (detail) {
        rec.seq += 1
        rec.entries.push({ seq: rec.seq, role: 'event', text: detail.slice(0, 480), recordedAt: rec.updatedAt })
      }
      return true
    },

    appendEntry(workSessionId: string, entry) {
      const rec = sessions.get(workSessionId)
      if (!rec) return { ok: false }
      const ts = entry.recordedAt ?? now()
      rec.seq += 1
      rec.updatedAt = ts
      rec.entries.push({
        seq: rec.seq,
        role: entry.role,
        text: String(entry.text || '').slice(0, 600),
        recordedAt: ts,
      })
      let compacted = false
      if (rec.entries.length > maxEntries) {
        const dropCount = Math.max(1, Math.min(12, rec.entries.length - maxEntries + 6))
        const dropped = rec.entries.splice(0, dropCount)
        const digest = dropped.map((e) => `[#${e.seq}:${e.role}] ${e.text.slice(0, 80)}`).join(' | ')
        const merged = rec.foldedSummary ? `${rec.foldedSummary} | ${digest}` : digest
        rec.foldedSummary = merged.length > 1000 ? `...${merged.slice(-980)}` : merged
        compacted = true
      }
      return { ok: true, compacted }
    },

    inspectWorkSession(workSessionId: string) {
      const rec = sessions.get(workSessionId)
      if (!rec) return { ok: false, error: `workSession not found: ${workSessionId}` }
      return { ok: true, session: snapshotOf(rec) }
    },

    listWorkSessions(opts = {}) {
      const includeArchived = Boolean(opts.includeArchived)
      return [...sessions.values()]
        .filter((s) => includeArchived || !s.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(snapshotOf)
    },

    archiveWorkSession(workSessionId: string, reason = 'user-archived') {
      const rec = sessions.get(workSessionId)
      if (!rec) return { ok: false }
      rec.archived = true
      rec.status = 'archived'
      rec.archivedReason = String(reason || 'archived')
      rec.updatedAt = now()
      return { ok: true, session: snapshotOf(rec) }
    },

    removeWorkSession(workSessionId: string) {
      return sessions.delete(workSessionId)
    },
  }
}
