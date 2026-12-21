/* Phase C0 (Rv-3): Independent One-Shot Historical Migration & Reconciliation.
 *
 * Replaces silent default-relation injection on new continuous topologies and stacked `-v2-v2` Router
 * session ID concatenation with explicit, auditable one-shot migration routines:
 *   1. migrateLegacyContinuousTopologies: upgrades provably safe legacy topologies with explicit
 *      GW bidirectional relations, and safely pauses unsafe/uncontrollable ones with honest reasons.
 *   2. migrateLegacyRouterSessionBinding: maps legacy stacked `-v2-v2` Router session IDs into the
 *      canonical logical binding key (`subject:router-primary`) with explicit generation & recoveryRevision
 *      without deleting or corrupting historical DSH sessions.
 */
import type { CompileCatalog, Id } from './ir.ts'
import type { DurableExecutionStore } from './durable-execution-store.ts'
import type { SessionBindingRecord, SessionBindingRegistry } from './session-binding-registry.ts'

export const PRIMARY_ROUTER_BINDING_KEY = 'subject:router-primary' as const

export interface LegacyTopologyMigrationReport {
  readonly scannedCount: number
  readonly alreadyCompliantIds: readonly Id[]
  readonly migratedIds: readonly Id[]
  readonly pausedIds: readonly Id[]
  readonly reasonsByTopology: Readonly<Record<Id, string>>
  readonly migratedAt: number
}

export function migrateLegacyContinuousTopologies(input: {
  readonly store: DurableExecutionStore
  readonly catalog: CompileCatalog
  readonly nowMs?: number
}): LegacyTopologyMigrationReport {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
  const records = input.store.listContinuousTopologies().filter((t) => t.status !== 'stopped')
  const alreadyCompliantIds: Id[] = []
  const migratedIds: Id[] = []
  const pausedIds: Id[] = []
  const reasonsByTopology: Record<Id, string> = {}

  for (const rec of records) {
    const prop = (rec.proposal && typeof rec.proposal === 'object' ? rec.proposal : {}) as Record<string, unknown>
    const nodes = Array.isArray(prop['nodes']) ? (prop['nodes'] as readonly Record<string, unknown>[]) : []
    const existingWs = Array.isArray(prop['workspaceRelations'])
      ? (prop['workspaceRelations'] as readonly Record<string, unknown>[])
      : []

    /* Check whether every declared node exists in live catalog AND supports full GW bidirectional control. */
    let allNodesControllable = nodes.length > 0
    const missingReasons: string[] = []
    if (nodes.length === 0) missingReasons.push('empty-nodes')
    for (const rawNode of nodes) {
      const capId = typeof rawNode?.['capabilityId'] === 'string' ? rawNode['capabilityId'].trim() : ''
      const nid = typeof rawNode?.['nodeId'] === 'string' ? rawNode['nodeId'].trim() : capId || 'unknown'
      const comp = input.catalog.components.find((c) => c.capabilityId === capId)
      if (!comp) {
        allNodesControllable = false
        missingReasons.push(`unknown-capability:${nid}:${capId}`)
        continue
      }
      if (!(comp.control.context && comp.control.receipt && comp.control.cancel && comp.control.quiescent)) {
        allNodesControllable = false
        missingReasons.push(`missing-gw-control:${nid}:${capId}`)
      }
    }

    const hasValidUplink = existingWs.some(
      (r) =>
        Array.isArray(r?.['writeKinds']) &&
        (r['writeKinds'] as unknown[]).length > 0 &&
        Array.isArray(r?.['writeFields']) &&
        (r['writeFields'] as unknown[]).length > 0,
    )
    const hasValidDownlink = existingWs.some(
      (r) => Array.isArray(r?.['readFields']) && (r['readFields'] as unknown[]).length > 0,
    )

    if (allNodesControllable && hasValidUplink && hasValidDownlink) {
      alreadyCompliantIds.push(rec.topologyId)
      continue
    }

    if (!allNodesControllable) {
      const pauseReason = `legacy-missing-gw-control-contract:${missingReasons.join(',')}`
      input.store.upsertContinuousTopology({
        topologyId: rec.topologyId,
        label: rec.label,
        proposal: { ...prop },
        sourceIds: [...rec.sourceIds],
        lastCursor: rec.lastCursor,
        status: 'paused',
        lineageId: rec.lineageId,
        runsCount: rec.runsCount,
        migrationStatus: 'paused-legacy',
        pauseReason,
        updatedAt: nowMs,
      })
      pausedIds.push(rec.topologyId)
      reasonsByTopology[rec.topologyId] = pauseReason
      continue
    }

    /* Provably safe & controllable legacy topology: explicitly attach documented migrated GW bidirectional relation. */
    const firstNodeId = String(nodes[0]?.['nodeId'] || 'node_1').trim() || 'node_1'
    const migratedWs = [
      {
        relationId: `ws-rel-migrated-${rec.topologyId}`,
        nodeId: firstNodeId,
        readFields: ['focus', 'intents', 'control'],
        writeKinds: ['state'],
        writeFields: ['summary', 'status'],
      },
    ]
    input.store.upsertContinuousTopology({
      topologyId: rec.topologyId,
      label: rec.label,
      proposal: {
        ...prop,
        workspaceRelations: migratedWs,
      },
      sourceIds: [...rec.sourceIds],
      lastCursor: rec.lastCursor,
      status: rec.status,
      lineageId: rec.lineageId,
      runsCount: rec.runsCount,
      migrationStatus: 'migrated',
      pauseReason: null,
      updatedAt: nowMs,
    })
    migratedIds.push(rec.topologyId)
    reasonsByTopology[rec.topologyId] = `explicitly-migrated-gw-relation:${firstNodeId}`
  }

  return Object.freeze({
    scannedCount: records.length,
    alreadyCompliantIds: Object.freeze(alreadyCompliantIds),
    migratedIds: Object.freeze(migratedIds),
    pausedIds: Object.freeze(pausedIds),
    reasonsByTopology: Object.freeze(reasonsByTopology),
    migratedAt: nowMs,
  })
}

export function migrateLegacyRouterSessionBinding(input: {
  readonly registry: SessionBindingRegistry
  readonly legacySessionId: string
  readonly bindingKey?: string
  readonly generation?: number
  readonly nowMs?: number
}): SessionBindingRecord {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
  const key = (typeof input.bindingKey === 'string' && input.bindingKey.trim()) || PRIMARY_ROUTER_BINDING_KEY
  const sid = String(input.legacySessionId || '').trim()
  if (!sid) {
    throw new Error('migrateLegacyRouterSessionBinding requires a non-empty legacySessionId')
  }
  const existing = input.registry.get(key)
  const aliases = new Set<string>(existing?.legacyAliases ?? [])
  aliases.add(sid)
  if (existing?.sessionId && existing.sessionId !== sid) aliases.add(existing.sessionId)
  const nextRecoveryRevision = (existing?.recoveryRevision ?? 0) + 1
  const generation =
    typeof input.generation === 'number' && Number.isFinite(input.generation) && input.generation >= 0
      ? Math.floor(input.generation)
      : existing?.generation ?? 1

  return input.registry.upsert({
    bindingKey: key,
    sessionId: sid,
    role: 'router-primary',
    trustDomain: 'local-foreground',
    state: 'active',
    generation,
    recoveryRevision: nextRecoveryRevision,
    legacyAliases: [...aliases],
    nowMs,
  })
}
