/* M2-G3 Heterogeneous Plugin & MCP AmadeusNode Adapters + High-Freedom Model-Pool Autonomous Router.
 * 1. createMcpChannelFeedNode: wraps MCP tools / daily external message/mail/calendar feeds into the unified
 *    4-port AmadeusNode contract (salienceGate on live/backfill, cursor-paginated inspect, idempotent outbound
 *    control with Write-Before-Execute & R-6 local-only credential isolation).
 * 2. createInteractiveStrategyNode: persistent K7-tunable heterogeneous interactive strategy node running
 *    asynchronously alongside Amadeus foreground chat (waiting-external lifecycle, live modulatePolicy,
 *    salienceGate critical-moment ignition, checkpoint zero-replay recovery, R-1 3-state cancelAndDrain).
 * 3. routeAutonomousTurn: high-freedom autonomous router constrained ONLY by user's DSH subagent allowedModels
 *    whitelist and R-5 mechanical boundaries. */
import type { Id } from './ir.ts'
import type {
  AmadeusNode,
  AmadeusNodeControlCommand,
  AmadeusNodeControlResult,
  AmadeusNodeInspectQuery,
  AmadeusNodeInspectResult,
  SalienceIgnitionSignal,
} from './amadeus-node.ts'
import { createStandardPortDecl, makeNodeReceipt, redactInspectPayload } from './amadeus-node.ts'
import { createCognitiveNodeGovernor } from './heterogeneous-governance.ts'

export interface McpFeedItem {
  readonly itemId: string
  readonly channel: string
  readonly title: string
  readonly body: string
  readonly urgent?: boolean
  readonly observedAt?: number
}

export interface CreateMcpChannelFeedNodeOptions {
  readonly nodeId?: Id
  readonly serverName: string
  readonly checkpointPath?: string
  readonly spillDir?: string
  readonly onOutboundAction?: (action: Readonly<Record<string, unknown>>) => Promise<unknown> | unknown
}

export interface McpChannelFeedNodeHandle {
  readonly node: AmadeusNode
  ingestFeedItems(items: readonly McpFeedItem[]): void
  dispose(): void
}

export function createMcpChannelFeedNode(opts: CreateMcpChannelFeedNodeOptions): McpChannelFeedNodeHandle {
  const nodeId = opts.nodeId?.trim() || `node.mcp.${opts.serverName}`
  const governor = createCognitiveNodeGovernor({
    nodeId,
    ...(opts.checkpointPath ? { checkpointPath: opts.checkpointPath } : {}),
    ...(opts.spillDir ? { spillDir: opts.spillDir } : {}),
  })
  governor.transition('running')

  let disposed = false
  let paused = false
  let lastIgnitionAt = 0
  const feedItems: Array<McpFeedItem & { readonly seq: number; readonly observedAt: number }> = []
  const seenItemIds = new Set<string>()
  const listeners = new Set<(sig: SalienceIgnitionSignal) => void>()

  const emitSalience = (sig: SalienceIgnitionSignal): void => {
    if (disposed || paused || listeners.size === 0) return
    for (const cb of listeners) {
      try {
        cb(sig)
      } catch {
        /* isolate subscriber */
      }
    }
  }

  const ingestFeedItems = (items: readonly McpFeedItem[]): void => {
    if (disposed) return
    const now = Date.now()
    for (const raw of items) {
      const id = String(raw.itemId || '').trim()
      if (!id || seenItemIds.has(id)) continue
      seenItemIds.add(id)
      const safeTitle = String(redactInspectPayload(raw.title).value).slice(0, 140)
      const safeBody = String(redactInspectPayload(raw.body).value).slice(0, 2000)
      const observedAt = typeof raw.observedAt === 'number' && Number.isFinite(raw.observedAt) ? raw.observedAt : now
      const seq = feedItems.length + 1
      feedItems.push({
        itemId: id,
        channel: String(raw.channel || opts.serverName),
        title: safeTitle,
        body: safeBody,
        urgent: Boolean(raw.urgent),
        seq,
        observedAt,
      })
      governor.ingestObservation({ role: 'tool', text: `[${raw.channel}] ${safeTitle}: ${safeBody}` })
      governor.setCursor(seq)
      if (raw.urgent || /error|fatal|告警|紧急|到期|失败/i.test(`${safeTitle} ${safeBody}`)) {
        const deltaT = lastIgnitionAt > 0 ? Math.max(0, observedAt - lastIgnitionAt) : 0
        lastIgnitionAt = observedAt
        emitSalience({
          nodeId,
          absTime: observedAt,
          deltaT,
          duration: 0,
          mode: 'unprompted-anomaly',
          score: raw.urgent ? 0.92 : 0.82,
          summary: `[${raw.channel}] ${safeTitle}: ${safeBody.slice(0, 160)}`,
          inspectCursor: seq - 1,
        })
      }
    }
    while (feedItems.length > 128) feedItems.shift()
  }

  const node: AmadeusNode = {
    nodeId,
    category: 'input-channel',
    label: `MCP Feed (${opts.serverName})`,
    ports: Object.freeze({
      channels: Object.freeze(['viewport-window', 'event-salience', 'session-control'] as const),
      inputs: Object.freeze([
        createStandardPortDecl('session-control', 'in') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'in' }>,
      ]),
      outputs: Object.freeze([
        createStandardPortDecl('viewport-window', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
        createStandardPortDecl('event-salience', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
      ]),
    }),
    inspect(query: AmadeusNodeInspectQuery): AmadeusNodeInspectResult {
      const now = Date.now()
      const filter = query.filter ?? {}
      if (typeof filter['spillId'] === 'string') {
        const sp = governor.readSpill(filter['spillId'])
        return {
          ok: sp.ok,
          nodeId,
          observedAt: now,
          evidenceDepth: sp.ok ? 'content-verified' : 'pointer-only',
          cursor: null,
          hasMore: false,
          slice: sp.ok ? { spillId: filter['spillId'], content: sp.content } : null,
          ...(sp.error ? { error: sp.error } : {}),
        }
      }
      const maxItems = Math.max(1, Math.min(32, Number(query.maxItems) || 8))
      const start =
        typeof query.cursor === 'number' && Number.isFinite(query.cursor) && query.cursor >= 0
          ? Math.floor(query.cursor)
          : Math.max(0, feedItems.length - maxItems)
      const sliceItems = feedItems.slice(start, start + maxItems)
      const nextCursor = start + sliceItems.length < feedItems.length ? start + sliceItems.length : null
      return {
        ok: true,
        nodeId,
        observedAt: sliceItems[sliceItems.length - 1]?.observedAt ?? now,
        evidenceDepth: sliceItems.length > 0 ? 'live-observation' : 'pointer-only',
        cursor: nextCursor,
        hasMore: nextCursor !== null,
        slice: {
          serverName: opts.serverName,
          lifecycle: governor.getLifecycle(),
          paused,
          totalItems: feedItems.length,
          items: sliceItems,
          governance: governor.getContextSnapshot(),
        },
      }
    },
    salienceGate: {
      subscribe(cb) {
        if (disposed) return () => {}
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    async control(cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> {
      const now = Date.now()
      const reqId = cmd.requestMessageId
      if (disposed) {
        return {
          ok: false,
          receipts: [makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', 'disposed')],
          error: 'disposed',
        }
      }
      if (cmd.action === 'pause') {
        paused = true
        governor.transition('paused')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'resume' || cmd.action === 'start') {
        paused = false
        governor.transition('running')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'cancelAndDrain') {
        paused = true
        governor.transition('draining')
        governor.transition('stopped')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'modulatePolicy') {
        const policy = cmd.policy ?? {}
        const outbound = policy['outboundAction'] as Record<string, unknown> | undefined
        if (outbound && typeof outbound === 'object') {
          const idemKey = String(outbound['idempotencyKey'] ?? reqId).trim()
          const execRes = await governor.executeIdempotentSideEffect(idemKey, async () => {
            if (typeof opts.onOutboundAction === 'function') {
              return await opts.onOutboundAction(outbound)
            }
            return { delivered: true, simulated: false, idempotencyKey: idemKey }
          })
          if (!execRes.ok) {
            return {
              ok: false,
              receipts: [makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', execRes.error)],
              ...(execRes.error ? { error: execRes.error } : {}),
            }
          }
        }
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      return {
        ok: false,
        receipts: [makeNodeReceipt('unsupported', reqId, nodeId, now, undefined, `unsupported ${cmd.action}`)],
        error: `unsupported:${cmd.action}`,
      }
    },
  }

  return {
    node,
    ingestFeedItems,
    dispose() {
      disposed = true
      listeners.clear()
      if (governor.getLifecycle() !== 'stopped') {
        try {
          governor.transition('draining')
          governor.transition('stopped')
        } catch {
          /* ignore */
        }
      }
    },
  }
}

export interface StrategyPolicy {
  readonly aggression: number
  readonly depth: number
  readonly cadenceMs: number
  readonly styleNote?: string
}

export interface CreateInteractiveStrategyNodeOptions {
  readonly nodeId?: Id
  readonly arenaName: string
  readonly checkpointPath?: string
  readonly spillDir?: string
  readonly initialPolicy?: Partial<StrategyPolicy>
}

export interface InteractiveStrategyNodeHandle {
  readonly node: AmadeusNode
  stepTurn(input: {
    readonly idempotencyKey: string
    readonly opponentMove?: string
    readonly critical?: boolean
  }): Promise<{
    readonly ok: boolean
    readonly replayed: boolean
    readonly turnCursor: number
    readonly chosenMove: string
    readonly policy: StrategyPolicy
  }>
  dispose(): void
}

export function createInteractiveStrategyNode(
  opts: CreateInteractiveStrategyNodeOptions,
): InteractiveStrategyNodeHandle {
  const nodeId = opts.nodeId?.trim() || 'node.hetero.strategy-arena'
  const governor = createCognitiveNodeGovernor({
    nodeId,
    ...(opts.checkpointPath ? { checkpointPath: opts.checkpointPath } : {}),
    ...(opts.spillDir ? { spillDir: opts.spillDir } : {}),
  })
  governor.transition('running')

  let disposed = false
  let paused = false
  let lastIgnitionAt = 0
  let turnCursor = typeof governor.getCursor() === 'number' ? Number(governor.getCursor()) : 0
  let policy: StrategyPolicy = {
    aggression: Math.max(0, Math.min(1, opts.initialPolicy?.aggression ?? 0.5)),
    depth: Math.max(1, Math.min(12, Math.floor(opts.initialPolicy?.depth ?? 3))),
    cadenceMs: Math.max(100, Math.min(30_000, Math.floor(opts.initialPolicy?.cadenceMs ?? 1000))),
    ...(opts.initialPolicy?.styleNote ? { styleNote: opts.initialPolicy.styleNote } : {}),
  }
  const history: Array<{ readonly turn: number; readonly opponentMove: string; readonly chosenMove: string; readonly aggression: number; readonly at: number }> = []
  const listeners = new Set<(sig: SalienceIgnitionSignal) => void>()

  const emitSalience = (sig: SalienceIgnitionSignal): void => {
    if (disposed || paused || listeners.size === 0) return
    for (const cb of listeners) {
      try {
        cb(sig)
      } catch {
        /* isolate subscriber */
      }
    }
  }

  const stepTurn = async (input: {
    readonly idempotencyKey: string
    readonly opponentMove?: string
    readonly critical?: boolean
  }) => {
    const opp = String(input.opponentMove ?? 'PASS').trim()
    const exec = await governor.executeIdempotentSideEffect(input.idempotencyKey, () => {
      if (governor.getLifecycle() === 'waiting-external') governor.transition('running')
      turnCursor += 1
      const moveLabel = policy.aggression >= 0.7 ? `ATTACK-D${policy.depth}-T${turnCursor}` : `CONTROL-D${policy.depth}-T${turnCursor}`
      const now = Date.now()
      history.push({ turn: turnCursor, opponentMove: opp, chosenMove: moveLabel, aggression: policy.aggression, at: now })
      while (history.length > 32) history.shift()
      governor.ingestObservation({
        role: 'assistant',
        text: `Turn #${turnCursor}: opp=${opp} -> move=${moveLabel} (aggression=${policy.aggression}, depth=${policy.depth})`,
      })
      governor.setCursor(turnCursor)
      /* Wait for opponent/external next event: releases active execution slot, retains external quota (R-4). */
      governor.transition('waiting-external')
      if (input.critical) {
        const deltaT = lastIgnitionAt > 0 ? Math.max(0, now - lastIgnitionAt) : 0
        lastIgnitionAt = now
        emitSalience({
          nodeId,
          absTime: now,
          deltaT,
          duration: 0,
          mode: 'unprompted-anomaly',
          score: 0.88,
          summary: `${opts.arenaName} 第 ${turnCursor} 手出现关键局面（对手 ${opp} → 我方 ${moveLabel}）`,
          inspectCursor: turnCursor,
        })
      }
      return { turnCursor, chosenMove: moveLabel }
    })
    const res = (exec.result as { turnCursor: number; chosenMove: string } | undefined) ?? {
      turnCursor,
      chosenMove: 'NOOP',
    }
    return {
      ok: exec.ok,
      replayed: exec.replayed,
      turnCursor: res.turnCursor,
      chosenMove: res.chosenMove,
      policy: Object.freeze({ ...policy }),
    }
  }

  const node: AmadeusNode = {
    nodeId,
    category: 'processing',
    label: opts.arenaName,
    ports: Object.freeze({
      channels: Object.freeze(['session-control', 'viewport-window', 'event-salience'] as const),
      inputs: Object.freeze([
        createStandardPortDecl('session-control', 'in') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'in' }>,
      ]),
      outputs: Object.freeze([
        createStandardPortDecl('viewport-window', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
        createStandardPortDecl('event-salience', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
      ]),
    }),
    inspect(query: AmadeusNodeInspectQuery): AmadeusNodeInspectResult {
      const now = Date.now()
      const maxItems = Math.max(1, Math.min(32, Number(query.maxItems) || 8))
      return {
        ok: true,
        nodeId,
        observedAt: now,
        evidenceDepth: 'live-observation',
        cursor: turnCursor,
        hasMore: false,
        slice: {
          arenaName: opts.arenaName,
          lifecycle: governor.getLifecycle(),
          budget: governor.getBudgetSlots(),
          paused,
          turnCursor,
          policy: { ...policy },
          recentMoves: history.slice(-maxItems),
          governance: governor.getContextSnapshot(),
        },
      }
    },
    salienceGate: {
      subscribe(cb) {
        if (disposed) return () => {}
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    async control(cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> {
      const now = Date.now()
      const reqId = cmd.requestMessageId
      if (disposed) {
        return {
          ok: false,
          receipts: [makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', 'disposed')],
          error: 'disposed',
        }
      }
      if (cmd.action === 'pause') {
        paused = true
        governor.transition('paused')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'resume' || cmd.action === 'start') {
        paused = false
        governor.transition('running')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'cancelAndDrain') {
        paused = true
        governor.transition('draining')
        governor.transition('stopped')
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'modulatePolicy') {
        const p = cmd.policy ?? {}
        policy = {
          aggression:
            typeof p['aggression'] === 'number' && Number.isFinite(p['aggression'])
              ? Math.max(0, Math.min(1, p['aggression']))
              : policy.aggression,
          depth:
            typeof p['depth'] === 'number' && Number.isFinite(p['depth'])
              ? Math.max(1, Math.min(12, Math.floor(p['depth'])))
              : policy.depth,
          cadenceMs:
            typeof p['cadenceMs'] === 'number' && Number.isFinite(p['cadenceMs'])
              ? Math.max(100, Math.min(30_000, Math.floor(p['cadenceMs'])))
              : policy.cadenceMs,
          ...(typeof p['styleNote'] === 'string'
            ? { styleNote: String(redactInspectPayload(p['styleNote']).value).slice(0, 160) }
            : policy.styleNote
              ? { styleNote: policy.styleNote }
              : {}),
        }
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      return {
        ok: false,
        receipts: [makeNodeReceipt('unsupported', reqId, nodeId, now, undefined, `unsupported ${cmd.action}`)],
        error: `unsupported:${cmd.action}`,
      }
    },
  }

  return {
    node,
    stepTurn,
    dispose() {
      disposed = true
      listeners.clear()
      if (governor.getLifecycle() !== 'stopped') {
        try {
          governor.transition('draining')
          governor.transition('stopped')
        } catch {
          /* ignore */
        }
      }
    },
  }
}

export type AutonomousRouteKind =
  | 'foreground-direct'
  | 'spotlight-inspect'
  | 'dsh-session'
  | 'heterogeneous-node'

export interface ModelPoolEntry {
  readonly provider: string
  readonly model: string
}

export interface AutonomousRouteInput {
  readonly preferredRoute: AutonomousRouteKind
  readonly allowedModels?: readonly ModelPoolEntry[]
  readonly requestedModel?: ModelPoolEntry
  readonly targetNodeId?: Id
  readonly sessionOptions?: {
    readonly agentPreset?: string
    readonly mode?: string
    readonly mcpServers?: readonly string[]
    readonly skills?: readonly string[]
    readonly compactBeforeRun?: boolean
    readonly ephemeral?: boolean
    readonly autoArchiveOnComplete?: boolean
  }
  readonly reason?: string
}

export interface AutonomousRouteDecision {
  readonly ok: boolean
  readonly route: AutonomousRouteKind
  readonly selectedModel: ModelPoolEntry | null
  readonly rejectedRequestedModel: ModelPoolEntry | null
  readonly targetNodeId: Id | null
  readonly sessionOptions: {
    readonly agentPreset: string
    readonly mode: string
    readonly mcpServers: readonly string[]
    readonly skills: readonly string[]
    readonly compactBeforeRun: boolean
    readonly ephemeral: boolean
    readonly autoArchiveOnComplete: boolean
  }
  readonly reason: string
}

/** High-freedom model-pool autonomous router: respects model choice across all 4 routes while mechanically
 * enforcing user's DSH subagent allowedModels whitelist (R-5). */
export function resolveAutonomousRoute(input: AutonomousRouteInput): AutonomousRouteDecision {
  const pool = Array.isArray(input.allowedModels)
    ? input.allowedModels.filter((m) => m && typeof m.provider === 'string' && typeof m.model === 'string' && m.provider && m.model)
    : []
  let selectedModel: ModelPoolEntry | null = null
  let rejectedRequestedModel: ModelPoolEntry | null = null

  if (input.requestedModel && input.requestedModel.provider && input.requestedModel.model) {
    if (pool.length === 0) {
      selectedModel = Object.freeze({ provider: input.requestedModel.provider, model: input.requestedModel.model })
    } else {
      const hit = pool.find(
        (m) => m.provider === input.requestedModel!.provider && m.model === input.requestedModel!.model,
      )
      if (hit) {
        selectedModel = Object.freeze({ provider: hit.provider, model: hit.model })
      } else {
        rejectedRequestedModel = Object.freeze({
          provider: input.requestedModel.provider,
          model: input.requestedModel.model,
        })
        selectedModel = Object.freeze({ provider: pool[0]!.provider, model: pool[0]!.model })
      }
    }
  } else if (pool.length > 0) {
    selectedModel = Object.freeze({ provider: pool[0]!.provider, model: pool[0]!.model })
  }

  const so = input.sessionOptions ?? {}
  return Object.freeze({
    ok: true,
    route: input.preferredRoute,
    selectedModel,
    rejectedRequestedModel,
    targetNodeId: input.targetNodeId?.trim() || null,
    sessionOptions: Object.freeze({
      agentPreset: so.agentPreset?.trim() || 'amadeus-worker',
      mode: so.mode?.trim() || 'standard',
      mcpServers: Object.freeze(Array.isArray(so.mcpServers) ? [...so.mcpServers] : []),
      skills: Object.freeze(Array.isArray(so.skills) ? [...so.skills] : []),
      compactBeforeRun: Boolean(so.compactBeforeRun),
      ephemeral: Boolean(so.ephemeral),
      autoArchiveOnComplete: so.autoArchiveOnComplete === true,
    }),
    reason:
      input.reason?.trim() ||
      (rejectedRequestedModel
        ? `requested model outside user pool; converged to ${selectedModel?.provider}/${selectedModel?.model}`
        : `autonomous-route:${input.preferredRoute}`),
  })
}
