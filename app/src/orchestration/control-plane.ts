/* Model-agnostic side-channel ControlPlanePlanner (K5 / K6):
 * Separates discrete one-shot MCP/Tool calls from continuous multi-component topology evolution,
 * keeps hot-path steady state untouched, and gates every topology patch through the 8-check Compiler + CAS drain.
 */
import type {
  CompileCatalog,
  ComponentCategory,
  GrantSnapshot,
  Id,
  JsonValue,
  Version,
} from './ir.ts'
import type { ControlReceipt } from './envelope.ts'
import type { TaskConstraints } from './assembler.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { MountedTopology, TopologyRuntime } from './topology-runtime.ts'

export type ControlPlaneAction =
  | 'keep-hot-path'
  | 'mcp-tool-direct'
  | 'topology-patch'
  | 'escalate-deep-think'

export type ControlPlaneEventKind =
  | 'user-utterance'
  | 'workspace-change'
  | 'external-event'
  | 'sensory-change'
  | 'task-lifecycle'

export interface ControlPlaneEvent {
  readonly eventId: Id
  readonly kind: ControlPlaneEventKind
  readonly summary: string
  readonly channelScope?: Id
  readonly metadata?: Readonly<Record<string, JsonValue>>
  readonly occurredAt: number
}

export interface ControlPlaneCatalogEntry {
  readonly capabilityId: Id
  readonly version: Version
  readonly category: ComponentCategory
  readonly audienceScope?: Id
  readonly supportsPolicyModulation: boolean
}

export interface ControlPlaneInput {
  readonly event: ControlPlaneEvent
  readonly workspaceProjection: {
    readonly frameRevision: number
    readonly generation: number
    readonly activeIntents: readonly string[]
    readonly focusSummaries: readonly string[]
    readonly peripheralSummaries: readonly string[]
  }
  readonly catalogSummary: readonly ControlPlaneCatalogEntry[]
  readonly mountedTopologies: readonly {
    readonly topologyId: Id
    readonly revision: number
    readonly status: string
    readonly selectedCapabilities: readonly Id[]
  }[]
  readonly mountedMcpTools: readonly string[]
  readonly maxBudgetTokens: number
}

export type ControlPlaneDecision =
  | {
      readonly action: 'keep-hot-path'
      readonly reason: string
      readonly modelUsed: string
    }
  | {
      readonly action: 'mcp-tool-direct'
      readonly toolName: string
      readonly sessionStrategy: 'reuse-existing' | 'create-new'
      readonly targetSessionId?: Id | null
      readonly reason: string
      readonly modelUsed: string
    }
  | {
      readonly action: 'topology-patch'
      readonly operation: 'mount' | 'amend' | 'unmount'
      readonly topologyId: Id
      readonly expectedRevision?: number
      readonly label?: string
      readonly constraints?: TaskConstraints
      readonly reason: string
      readonly modelUsed: string
    }
  | {
      readonly action: 'escalate-deep-think'
      readonly requestedMaxTokens: number
      readonly reason: string
      readonly modelUsed: string
    }

export type ControlPlaneModelAdapter = (
  input: ControlPlaneInput,
  signal?: AbortSignal,
) => Promise<ControlPlaneDecision> | ControlPlaneDecision

export interface ControlPlaneEvaluateOptions {
  readonly adapter: ControlPlaneModelAdapter
  readonly grants?: GrantSnapshot
  readonly nowMs?: number
  readonly signal?: AbortSignal
  readonly maxDecisionTokens?: number
}

export interface ControlPlaneOutcome {
  readonly ok: boolean
  readonly decision: ControlPlaneDecision
  readonly topologyChanged: boolean
  readonly topology?: MountedTopology
  readonly drained?: boolean
  readonly receipts: readonly ControlReceipt[]
  readonly code?: string
  readonly message?: string
}

const DEFAULT_MAX_DECISION_TOKENS = 4096

const isValidDecisionShape = (raw: unknown): raw is ControlPlaneDecision => {
  if (raw === null || typeof raw !== 'object') return false
  const rec = raw as Record<string, unknown>
  if (typeof rec['reason'] !== 'string' || typeof rec['modelUsed'] !== 'string') return false
  const action = rec['action']
  if (action === 'keep-hot-path') return true
  if (action === 'mcp-tool-direct') {
    return (
      typeof rec['toolName'] === 'string' &&
      rec['toolName'].trim().length > 0 &&
      (rec['sessionStrategy'] === 'reuse-existing' || rec['sessionStrategy'] === 'create-new')
    )
  }
  if (action === 'topology-patch') {
    const op = rec['operation']
    return (
      (op === 'mount' || op === 'amend' || op === 'unmount') &&
      typeof rec['topologyId'] === 'string' &&
      rec['topologyId'].trim().length > 0
    )
  }
  if (action === 'escalate-deep-think') {
    return typeof rec['requestedMaxTokens'] === 'number' && Number.isSafeInteger(rec['requestedMaxTokens']) && rec['requestedMaxTokens'] > 0
  }
  return false
}

export function createControlPlaneController(options: {
  readonly getCatalog: () => CompileCatalog
  readonly getWorkspace: () => GlobalWorkspace
  readonly topologyRuntime: TopologyRuntime
  readonly buildGrants: (pipelineId: Id, nowMs: number) => GrantSnapshot
  readonly getGeneration: () => number
  readonly getMountedMcpTools?: () => readonly string[]
  readonly defaultMaxDecisionTokens?: number
}) {
  const maxDefaultTokens = options.defaultMaxDecisionTokens ?? DEFAULT_MAX_DECISION_TOKENS

  const buildInput = (event: ControlPlaneEvent, maxBudgetTokens: number): ControlPlaneInput => {
    const frame = options.getWorkspace().snapshot()
    const catalog = options.getCatalog()
    const mounted = options.topologyRuntime.listTopologies()
    return Object.freeze({
      event: Object.freeze({ ...event }),
      workspaceProjection: Object.freeze({
        frameRevision: frame.frameRevision,
        generation: options.getGeneration(),
        activeIntents: Object.freeze(
          frame.intents
            .filter((i) => i.status === 'active')
            .slice(-4)
            .map((i) => i.goal.slice(0, 160)),
        ),
        focusSummaries: Object.freeze(frame.focus.slice(0, 4).map((f) => `[${f.classification}] ${f.payloadSummary.slice(0, 160)}`)),
        peripheralSummaries: Object.freeze(frame.peripheral.slice(0, 8).map((p) => `[${p.classification}] ${p.summary.slice(0, 120)}`)),
      }),
      catalogSummary: Object.freeze(
        catalog.components.map((c) =>
          Object.freeze({
            capabilityId: c.capabilityId,
            version: c.version,
            category: c.category,
            ...(c.category === 'output-channel' ? { audienceScope: c.audienceScope } : {}),
            supportsPolicyModulation: Boolean(c.control.policyModulation?.supported),
          }),
        ),
      ),
      mountedTopologies: Object.freeze(
        mounted.map((t) =>
          Object.freeze({
            topologyId: t.topologyId,
            revision: t.revision,
            status: t.status,
            selectedCapabilities: t.selectedCapabilities,
          }),
        ),
      ),
      mountedMcpTools: Object.freeze([...(options.getMountedMcpTools?.() ?? [])].slice(0, 64)),
      maxBudgetTokens,
    })
  }

  const evaluateAndApply = async (
    event: ControlPlaneEvent,
    evalOpts: ControlPlaneEvaluateOptions,
  ): Promise<ControlPlaneOutcome> => {
    const nowMs = evalOpts.nowMs ?? Date.now()
    const maxBudgetTokens = evalOpts.maxDecisionTokens ?? maxDefaultTokens
    const input = buildInput(event, maxBudgetTokens)

    let rawDecision: unknown
    try {
      rawDecision = await evalOpts.adapter(input, evalOpts.signal)
    } catch (err) {
      const fallback: ControlPlaneDecision = Object.freeze({
        action: 'keep-hot-path',
        reason: err instanceof Error ? err.message : String(err),
        modelUsed: 'adapter-error',
      })
      return Object.freeze({
        ok: false,
        decision: fallback,
        topologyChanged: false,
        receipts: Object.freeze([]),
        code: 'planner-error',
        message: fallback.reason,
      })
    }

    if (!isValidDecisionShape(rawDecision)) {
      const invalidFallback: ControlPlaneDecision = Object.freeze({
        action: 'keep-hot-path',
        reason: 'control-plane adapter returned invalid decision shape',
        modelUsed: 'unknown',
      })
      return Object.freeze({
        ok: false,
        decision: invalidFallback,
        topologyChanged: false,
        receipts: Object.freeze([]),
        code: 'invalid-decision',
        message: invalidFallback.reason,
      })
    }

    const decision = Object.freeze(rawDecision)

    if (decision.action === 'keep-hot-path') {
      return Object.freeze({
        ok: true,
        decision,
        topologyChanged: false,
        receipts: Object.freeze([]),
      })
    }

    if (decision.action === 'mcp-tool-direct') {
      return Object.freeze({
        ok: true,
        decision,
        topologyChanged: false,
        receipts: Object.freeze([]),
      })
    }

    if (decision.action === 'escalate-deep-think') {
      if (decision.requestedMaxTokens > maxBudgetTokens) {
        return Object.freeze({
          ok: false,
          decision,
          topologyChanged: false,
          receipts: Object.freeze([]),
          code: 'budget-exceeded',
          message: `requestedMaxTokens (${decision.requestedMaxTokens}) exceeds maxBudgetTokens (${maxBudgetTokens})`,
        })
      }
      return Object.freeze({
        ok: true,
        decision,
        topologyChanged: false,
        receipts: Object.freeze([]),
      })
    }

    /* action === 'topology-patch': ALWAYS gated by 8-check Compiler + CAS + real drain inside TopologyRuntime. */
    const grants = evalOpts.grants ?? options.buildGrants(decision.topologyId, nowMs)

    if (decision.operation === 'mount') {
      if (!decision.constraints) {
        return Object.freeze({
          ok: false,
          decision,
          topologyChanged: false,
          receipts: Object.freeze([]),
          code: 'missing-constraints',
          message: 'topology-patch mount requires TaskConstraints',
        })
      }
      const res = options.topologyRuntime.mount({
        topologyId: decision.topologyId,
        ...(decision.label !== undefined ? { label: decision.label } : {}),
        constraints: decision.constraints,
        grants,
        nowMs,
      })
      return Object.freeze({
        ok: res.ok,
        decision,
        topologyChanged: res.ok,
        ...(res.topology ? { topology: res.topology } : {}),
        receipts: res.receipts,
        ...(res.code ? { code: res.code } : {}),
        ...(res.message ? { message: res.message } : {}),
      })
    }

    if (decision.operation === 'amend') {
      if (!decision.constraints || decision.expectedRevision === undefined) {
        return Object.freeze({
          ok: false,
          decision,
          topologyChanged: false,
          receipts: Object.freeze([]),
          code: 'missing-constraints',
          message: 'topology-patch amend requires expectedRevision and TaskConstraints',
        })
      }
      const res = options.topologyRuntime.amend({
        topologyId: decision.topologyId,
        expectedRevision: decision.expectedRevision,
        ...(decision.label !== undefined ? { label: decision.label } : {}),
        nextConstraints: decision.constraints,
        grants,
        nowMs,
      })
      return Object.freeze({
        ok: res.ok,
        decision,
        topologyChanged: res.ok,
        ...(res.topology ? { topology: res.topology } : {}),
        ...(res.drained !== undefined ? { drained: res.drained } : {}),
        receipts: res.receipts,
        ...(res.code ? { code: res.code } : {}),
        ...(res.message ? { message: res.message } : {}),
      })
    }

    const unmountRes = options.topologyRuntime.unmount(decision.topologyId, nowMs)
    return Object.freeze({
      ok: unmountRes.ok,
      decision,
      topologyChanged: unmountRes.ok,
      ...(unmountRes.drained !== undefined ? { drained: unmountRes.drained } : {}),
      receipts: unmountRes.receipts,
      ...(!unmountRes.ok ? { code: 'not-found', message: unmountRes.error } : {}),
    })
  }

  return {
    buildInput,
    evaluateAndApply,
  }
}

export type ControlPlaneController = ReturnType<typeof createControlPlaneController>
