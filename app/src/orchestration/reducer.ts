/* Deterministic bounded DAG Reducer: 7-state node FSM, Kahn activation, waiting-external, busy backpressure, and CAS cancel/drain. */
import type {
  AtomicNodeIR,
  Budget,
  CompileResult,
  Edge,
  Id,
  JsonValue,
  OrchestrationLimits,
  PipelineIR,
} from './ir.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from './limits.ts'
import type { ControlReceipt, GuardResult } from './envelope.ts'
import { createReceipt } from './envelope.ts'

export type NodeLifecycleState =
  | 'pending'
  | 'ready'
  | 'running'
  | 'waiting-external'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type RunLifecycleState =
  | 'admitted'
  | 'running'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type CancelScope = 'run' | 'lineage' | 'network'

export interface BudgetUsage {
  readonly steps: number
  readonly wallMs: number
  readonly tokens: number
}

export interface WaitRegistration {
  readonly waitToken: Id
  readonly sourceId: Id
  readonly port: Id
  readonly expiresAt: number
  readonly externalJobId: Id | null
}

export interface NodeRuntimeState {
  readonly nodeId: Id
  readonly capabilityId: Id
  readonly capabilityVersion: string
  readonly state: NodeLifecycleState
  readonly attempt: number
  readonly activeAttemptId: Id | null
  readonly waiting: WaitRegistration | null
  readonly inputs: Readonly<Record<string, JsonValue>>
  readonly outputs: Readonly<Record<string, JsonValue>>
  readonly error: string | null
}

export interface StopGate {
  readonly requestMessageId: Id
  readonly scope: CancelScope
  readonly reason: string
  readonly requestedAt: number
}

export interface RunState {
  readonly runId: Id
  readonly lineageId: Id
  readonly pipeline: PipelineIR
  readonly grantRevision: number
  readonly runRevision: number
  readonly generation: number
  readonly principalId: Id
  readonly admittedAt: number
  readonly deadlineAt: number
  readonly status: RunLifecycleState
  readonly stopGate: StopGate | null
  readonly nodes: Readonly<Record<string, NodeRuntimeState>>
  readonly edgeQueues: Readonly<Record<string, readonly JsonValue[]>>
  readonly inFlightCount: number
  readonly activeExternalJobs: number
  readonly budgetReserved: Budget
  readonly budgetUsed: BudgetUsage
  readonly receipts: readonly ControlReceipt[]
}

export type ReducerEffect =
  | {
      readonly kind: 'invoke-node'
      readonly runId: Id
      readonly nodeId: Id
      readonly capabilityId: Id
      readonly capabilityVersion: string
      readonly attemptId: Id
      readonly generation: number
      readonly inputs: Readonly<Record<string, JsonValue>>
    }
  | {
      readonly kind: 'cancel-node'
      readonly runId: Id
      readonly nodeId: Id
      readonly attemptId: Id | null
      readonly requestMessageId: Id
      readonly reason: string
    }

export type ReducerEvent =
  | { readonly type: 'dispatch'; readonly nowMs: number }
  | {
      readonly type: 'node-waiting'
      readonly nodeId: Id
      readonly attemptId: Id
      readonly generation: number
      readonly waitToken: Id
      readonly sourceId: Id
      readonly port: Id
      readonly expiresAt: number
      readonly externalJobId?: Id | null
      readonly nowMs: number
    }
  | {
      readonly type: 'external-evidence'
      readonly nodeId: Id
      readonly waitToken: Id
      readonly sourceId: Id
      readonly generation: number
      readonly payload: JsonValue
      readonly nowMs: number
    }
  | {
      readonly type: 'node-completed'
      readonly nodeId: Id
      readonly attemptId: Id
      readonly generation: number
      readonly outputs: Readonly<Record<string, JsonValue>>
      readonly stepsUsed?: number
      readonly tokensUsed?: number
      readonly nowMs: number
    }
  | {
      readonly type: 'node-failed'
      readonly nodeId: Id
      readonly attemptId: Id
      readonly generation: number
      readonly error: string
      readonly nowMs: number
    }
  | {
      readonly type: 'cancel'
      readonly requestMessageId: Id
      readonly expectedRunRevision: number
      readonly scope: CancelScope
      readonly reason: string
      readonly force?: boolean
      readonly nowMs: number
    }
  | {
      readonly type: 'callback-settled'
      readonly nodeId: Id
      readonly attemptId: Id
      readonly requestMessageId: Id
      readonly nowMs: number
    }
  | { readonly type: 'deadline'; readonly nowMs: number }

export interface AdmitRunOptions {
  readonly runId: Id
  readonly lineageId: Id
  readonly principalId: Id
  readonly generation: number
  readonly nowMs: number
  readonly initialInputs?: Readonly<Record<string, JsonValue>>
  readonly activeRunCount?: number
  readonly limits?: Partial<OrchestrationLimits>
}

export interface ReduceOutcome {
  readonly state: RunState
  readonly effects: readonly ReducerEffect[]
  readonly receipts: readonly ControlReceipt[]
  readonly rejected?: { readonly code: string; readonly message: string; readonly retryable: boolean }
}

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const edgeKey = (edge: Edge): string => `${edge.from.nodeId}:${edge.from.port}->${edge.to.nodeId}:${edge.to.port}`

const isTerminal = (status: NodeLifecycleState): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'cancelled'

const requiredInputsSatisfied = (
  node: AtomicNodeIR,
  inputs: Readonly<Record<string, JsonValue>>,
  incomingEdges: readonly Edge[],
): boolean => {
  for (const edge of incomingEdges) {
    if (edge.to.nodeId === node.nodeId && !Object.prototype.hasOwnProperty.call(inputs, edge.to.port)) {
      return false
    }
  }
  return true
}

const makeReceipt = (
  runId: Id,
  state: ControlReceipt['state'],
  requestMessageId: Id,
  generation: number,
  runRevision: number,
  nowMs: number,
  disposition?: ControlReceipt['disposition'],
  reason?: string,
): ControlReceipt =>
  createReceipt({
    state,
    receiptId: `run-rcpt-${runId}-${runRevision}-${state}-${nowMs}`,
    requestMessageId,
    correlationId: requestMessageId,
    participantId: 'amadeus-reducer',
    targetId: runId,
    frameRevision: runRevision,
    generation,
    recordedAt: nowMs,
    ...(disposition !== undefined ? { disposition } : {}),
    ...(reason !== undefined ? { reason } : {}),
  })

export function admitRun(compiled: CompileResult, options: AdmitRunOptions): GuardResult<RunState> {
  if (!compiled.ok) {
    return { ok: false, code: 'invalid-envelope', message: 'cannot admit failed compile result', retryable: false }
  }
  if (compiled.input.kind !== 'pipeline') {
    return { ok: false, code: 'unsupported', message: 'admitRun accepts compiled PipelineIR only', retryable: false }
  }
  const limits: OrchestrationLimits = { ...ORCHESTRATION_DEFAULT_LIMITS, ...options.limits }
  if (options.activeRunCount !== undefined && options.activeRunCount >= limits.maxActiveRuns) {
    return { ok: false, code: 'busy', message: 'maxActiveRuns reached', retryable: true }
  }

  const pipeline = compiled.input
  const nodes: Record<string, NodeRuntimeState> = {}
  const initialInputs = options.initialInputs ?? {}

  /* Map public input exports to target node inputs when provided. */
  const exportedInputsByNode = new Map<Id, Record<string, JsonValue>>()
  for (const exp of pipeline.exports) {
    if (exp.direction !== 'in') continue
    if (!Object.prototype.hasOwnProperty.call(initialInputs, exp.port)) continue
    const bag = exportedInputsByNode.get(exp.nodeId) ?? {}
    bag[exp.nodePort] = initialInputs[exp.port]!
    exportedInputsByNode.set(exp.nodeId, bag)
  }

  for (const node of pipeline.nodes) {
    if (node.kind !== 'atomic') {
      return { ok: false, code: 'unsupported', message: 'composite nodes are not supported in admitRun', retryable: false }
    }
    const seedInputs = exportedInputsByNode.get(node.nodeId) ?? {}
    const satisfied = requiredInputsSatisfied(node, seedInputs, pipeline.edges)
    nodes[node.nodeId] = Object.freeze({
      nodeId: node.nodeId,
      capabilityId: node.capabilityId,
      capabilityVersion: node.capabilityVersion,
      state: satisfied ? 'ready' : 'pending',
      attempt: 0,
      activeAttemptId: null,
      waiting: null,
      inputs: Object.freeze({ ...seedInputs }),
      outputs: Object.freeze({}),
      error: null,
    })
  }

  const edgeQueues: Record<string, readonly JsonValue[]> = {}
  for (const edge of pipeline.edges) edgeQueues[edgeKey(edge)] = Object.freeze([])

  const deadlineAt = Math.min(options.nowMs + pipeline.budget.maxWallMs, pipeline.expiresAt)
  const state: RunState = Object.freeze({
    runId: options.runId,
    lineageId: options.lineageId,
    pipeline,
    grantRevision: compiled.grantRevision,
    runRevision: 1,
    generation: options.generation,
    principalId: options.principalId,
    admittedAt: options.nowMs,
    deadlineAt,
    status: 'admitted',
    stopGate: null,
    nodes: Object.freeze(nodes),
    edgeQueues: Object.freeze(edgeQueues),
    inFlightCount: 0,
    activeExternalJobs: 0,
    budgetReserved: pipeline.budget,
    budgetUsed: Object.freeze({ steps: 0, wallMs: 0, tokens: 0 }),
    receipts: Object.freeze([]),
  })
  return { ok: true, value: state }
}

const rejectOutcome = (state: RunState, code: string, message: string, retryable = false): ReduceOutcome => ({
  state,
  effects: [],
  receipts: [],
  rejected: { code, message, retryable },
})

const applyCancel = (
  state: RunState,
  requestMessageId: Id,
  scope: CancelScope,
  reason: string,
  nowMs: number,
): ReduceOutcome => {
  const nextRevision = state.runRevision + 1
  const nextNodes: Record<string, NodeRuntimeState> = { ...state.nodes }
  const effects: ReducerEffect[] = []

  for (const nodeId of Object.keys(nextNodes).sort(compareStr)) {
    const node = nextNodes[nodeId]!
    if (node.state === 'pending' || node.state === 'ready' || node.state === 'waiting-external') {
      nextNodes[nodeId] = Object.freeze({
        ...node,
        state: 'cancelled',
        waiting: null,
        error: reason,
      })
    } else if (node.state === 'running') {
      effects.push({
        kind: 'cancel-node',
        runId: state.runId,
        nodeId,
        attemptId: node.activeAttemptId,
        requestMessageId,
        reason,
      })
    }
  }

  const receipts: ControlReceipt[] = [
    makeReceipt(state.runId, 'receive', requestMessageId, state.generation, nextRevision, nowMs, 'accepted'),
    makeReceipt(state.runId, 'control-applied', requestMessageId, state.generation, nextRevision, nowMs, undefined, reason),
  ]
  const drained = state.inFlightCount === 0
  if (drained) {
    receipts.push(makeReceipt(state.runId, 'quiescent', requestMessageId, state.generation, nextRevision, nowMs))
  }

  const nextState: RunState = Object.freeze({
    ...state,
    runRevision: nextRevision,
    status: drained ? 'cancelled' : 'cancelling',
    stopGate: Object.freeze({ requestMessageId, scope, reason, requestedAt: nowMs }),
    nodes: Object.freeze(nextNodes),
    receipts: Object.freeze([...state.receipts, ...receipts]),
  })
  return { state: nextState, effects, receipts }
}

export function reduceRun(
  state: RunState,
  event: ReducerEvent,
  limitsOverride?: Partial<OrchestrationLimits>,
): ReduceOutcome {
  const limits: OrchestrationLimits = { ...ORCHESTRATION_DEFAULT_LIMITS, ...limitsOverride }

  if (event.type === 'deadline') {
    if (state.status === 'succeeded' || state.status === 'failed' || state.status === 'cancelled') {
      return { state, effects: [], receipts: [] }
    }
    if (event.nowMs < state.deadlineAt) {
      return { state, effects: [], receipts: [] }
    }
    return applyCancel(state, `deadline-${state.runId}-${event.nowMs}`, 'run', 'deadline-exceeded', event.nowMs)
  }

  if (event.type === 'cancel') {
    if (!event.force && event.expectedRunRevision !== state.runRevision) {
      return rejectOutcome(state, 'stale-revision', 'CAS expectedRunRevision mismatch')
    }
    if (state.status === 'succeeded' || state.status === 'failed' || state.status === 'cancelled') {
      const r = makeReceipt(state.runId, 'receive', event.requestMessageId, state.generation, state.runRevision, event.nowMs, 'duplicate')
      return { state, effects: [], receipts: [r] }
    }
    return applyCancel(state, event.requestMessageId, event.scope, event.reason, event.nowMs)
  }

  if (event.type === 'callback-settled') {
    const node = state.nodes[event.nodeId]
    if (node === undefined || node.activeAttemptId !== event.attemptId) {
      return rejectOutcome(state, 'stale-revision', 'unknown or stale callback attemptId')
    }
    const nextInFlight = Math.max(0, state.inFlightCount - 1)
    const nextNodes: Record<string, NodeRuntimeState> = {
      ...state.nodes,
      [event.nodeId]: Object.freeze({
        ...node,
        state: 'cancelled',
        activeAttemptId: null,
        waiting: null,
      }),
    }
    const receipts: ControlReceipt[] = []
    let nextStatus = state.status
    if (state.status === 'cancelling' && nextInFlight === 0) {
      nextStatus = 'cancelled'
      receipts.push(
        makeReceipt(state.runId, 'quiescent', event.requestMessageId, state.generation, state.runRevision, event.nowMs),
      )
    }
    const nextState: RunState = Object.freeze({
      ...state,
      status: nextStatus,
      inFlightCount: nextInFlight,
      nodes: Object.freeze(nextNodes),
      receipts: Object.freeze([...state.receipts, ...receipts]),
    })
    return { state: nextState, effects: [], receipts }
  }

  if (event.type === 'dispatch') {
    if (state.stopGate !== null || state.status === 'cancelling' || state.status === 'cancelled' || state.status === 'succeeded' || state.status === 'failed') {
      return { state, effects: [], receipts: [] }
    }
    if (event.nowMs >= state.deadlineAt) {
      return applyCancel(state, `deadline-${state.runId}-${event.nowMs}`, 'run', 'deadline-exceeded', event.nowMs)
    }
    const availableSlots = Math.max(0, limits.maxConcurrent - state.inFlightCount)
    if (availableSlots === 0) return { state, effects: [], receipts: [] }

    const readyIds = Object.keys(state.nodes)
      .filter((id) => state.nodes[id]!.state === 'ready')
      .sort(compareStr)
      .slice(0, availableSlots)

    if (readyIds.length === 0) return { state, effects: [], receipts: [] }

    const nextNodes: Record<string, NodeRuntimeState> = { ...state.nodes }
    const effects: ReducerEffect[] = []
    for (const nodeId of readyIds) {
      const node = nextNodes[nodeId]!
      const attempt = node.attempt + 1
      const attemptId = `${state.runId}:${nodeId}:a${attempt}`
      nextNodes[nodeId] = Object.freeze({
        ...node,
        state: 'running',
        attempt,
        activeAttemptId: attemptId,
      })
      effects.push({
        kind: 'invoke-node',
        runId: state.runId,
        nodeId,
        capabilityId: node.capabilityId,
        capabilityVersion: node.capabilityVersion,
        attemptId,
        generation: state.generation,
        inputs: node.inputs,
      })
    }

    const nextState: RunState = Object.freeze({
      ...state,
      status: 'running',
      inFlightCount: state.inFlightCount + readyIds.length,
      nodes: Object.freeze(nextNodes),
    })
    return { state: nextState, effects, receipts: [] }
  }

  if (event.type === 'node-waiting') {
    if (state.stopGate !== null) return rejectOutcome(state, 'stale-revision', 'run is cancelling')
    if (event.generation < state.generation) return rejectOutcome(state, 'stale-generation', 'stale generation')
    const node = state.nodes[event.nodeId]
    if (node === undefined || node.state !== 'running' || node.activeAttemptId !== event.attemptId) {
      return rejectOutcome(state, 'stale-revision', 'node is not running matching attempt')
    }
    const addsJob = event.externalJobId !== undefined && event.externalJobId !== null ? 1 : 0
    if (addsJob > 0 && state.activeExternalJobs + addsJob > limits.maxExternalJobs) {
      return rejectOutcome(state, 'busy', 'maxExternalJobs reached', true)
    }
    const nextNodes: Record<string, NodeRuntimeState> = {
      ...state.nodes,
      [event.nodeId]: Object.freeze({
        ...node,
        state: 'waiting-external',
        activeAttemptId: null,
        waiting: Object.freeze({
          waitToken: event.waitToken,
          sourceId: event.sourceId,
          port: event.port,
          expiresAt: event.expiresAt,
          externalJobId: event.externalJobId ?? null,
        }),
      }),
    }
    const nextState: RunState = Object.freeze({
      ...state,
      inFlightCount: Math.max(0, state.inFlightCount - 1),
      activeExternalJobs: state.activeExternalJobs + addsJob,
      nodes: Object.freeze(nextNodes),
    })
    return { state: nextState, effects: [], receipts: [] }
  }

  if (event.type === 'external-evidence') {
    if (state.stopGate !== null) return rejectOutcome(state, 'stale-revision', 'run is cancelling')
    if (event.generation < state.generation) return rejectOutcome(state, 'stale-generation', 'stale generation')
    const node = state.nodes[event.nodeId]
    if (node === undefined || node.state !== 'waiting-external' || node.waiting === null) {
      return rejectOutcome(state, 'stale-revision', 'node is not waiting for external evidence')
    }
    if (node.waiting.waitToken !== event.waitToken || node.waiting.sourceId !== event.sourceId) {
      return rejectOutcome(state, 'stale-revision', 'waitToken or sourceId mismatch')
    }
    if (event.nowMs >= node.waiting.expiresAt) {
      return rejectOutcome(state, 'expired', 'wait token expired')
    }
    const releasedJob = node.waiting.externalJobId !== null ? 1 : 0
    const nextInputs: Record<string, JsonValue> = {
      ...node.inputs,
      [node.waiting.port]: event.payload,
    }
    const nextNodes: Record<string, NodeRuntimeState> = {
      ...state.nodes,
      [event.nodeId]: Object.freeze({
        ...node,
        state: 'ready',
        waiting: null,
        inputs: Object.freeze(nextInputs),
      }),
    }
    const nextState: RunState = Object.freeze({
      ...state,
      activeExternalJobs: Math.max(0, state.activeExternalJobs - releasedJob),
      nodes: Object.freeze(nextNodes),
    })
    return { state: nextState, effects: [], receipts: [] }
  }

  if (event.type === 'node-completed') {
    if (state.stopGate !== null || state.status === 'cancelling' || state.status === 'cancelled') {
      return rejectOutcome(state, 'stale-revision', 'run already cancelling/cancelled')
    }
    if (event.generation < state.generation) {
      return rejectOutcome(state, 'stale-generation', 'stale generation completion ignored')
    }
    const node = state.nodes[event.nodeId]
    if (node === undefined || node.state !== 'running' || node.activeAttemptId !== event.attemptId) {
      return rejectOutcome(state, 'stale-revision', 'attempt mismatch on completion')
    }

    const nextSteps = state.budgetUsed.steps + (event.stepsUsed ?? 1)
    const nextTokens = state.budgetUsed.tokens + (event.tokensUsed ?? 0)
    const nextWall = Math.max(state.budgetUsed.wallMs, event.nowMs - state.admittedAt)
    if (nextSteps > state.budgetReserved.maxSteps || nextTokens > state.budgetReserved.maxTokens) {
      return applyCancel(state, `budget-${state.runId}-${event.nowMs}`, 'run', 'budget-exceeded', event.nowMs)
    }

    const nextEdgeQueues: Record<string, readonly JsonValue[]> = { ...state.edgeQueues }
    const nextNodes: Record<string, NodeRuntimeState> = {
      ...state.nodes,
      [event.nodeId]: Object.freeze({
        ...node,
        state: 'succeeded',
        activeAttemptId: null,
        outputs: Object.freeze({ ...event.outputs }),
      }),
    }

    /* Deliver outputs along outgoing edges with bounded window backpressure. */
    const outgoing = state.pipeline.edges.filter((e) => e.from.nodeId === event.nodeId)
    for (const edge of outgoing) {
      if (!Object.prototype.hasOwnProperty.call(event.outputs, edge.from.port)) continue
      const key = edgeKey(edge)
      const q = nextEdgeQueues[key] ?? []
      if (q.length >= edge.window || q.length >= limits.maxInputQueue) {
        return rejectOutcome(state, 'busy', `edge queue ${key} full`, true)
      }
      const val = event.outputs[edge.from.port]!
      nextEdgeQueues[key] = Object.freeze([...q, val])

      const target = nextNodes[edge.to.nodeId]
      const targetIr = state.pipeline.nodes.find((n) => n.nodeId === edge.to.nodeId)
      if (target !== undefined && targetIr !== undefined && targetIr.kind === 'atomic' && target.state === 'pending') {
        const mergedInputs = Object.freeze({ ...target.inputs, [edge.to.port]: val })
        const ready = requiredInputsSatisfied(targetIr, mergedInputs, state.pipeline.edges)
        nextNodes[edge.to.nodeId] = Object.freeze({
          ...target,
          inputs: mergedInputs,
          state: ready ? 'ready' : 'pending',
        })
      }
    }

    const allDone = Object.values(nextNodes).every((n) => isTerminal(n.state))
    const anyFailed = Object.values(nextNodes).some((n) => n.state === 'failed')
    const nextStatus: RunLifecycleState = allDone ? (anyFailed ? 'failed' : 'succeeded') : 'running'

    const nextState: RunState = Object.freeze({
      ...state,
      status: nextStatus,
      inFlightCount: Math.max(0, state.inFlightCount - 1),
      nodes: Object.freeze(nextNodes),
      edgeQueues: Object.freeze(nextEdgeQueues),
      budgetUsed: Object.freeze({ steps: nextSteps, wallMs: nextWall, tokens: nextTokens }),
    })
    return { state: nextState, effects: [], receipts: [] }
  }

  if (event.type === 'node-failed') {
    if (event.generation < state.generation) return rejectOutcome(state, 'stale-generation', 'stale generation')
    const node = state.nodes[event.nodeId]
    if (node === undefined || node.state !== 'running' || node.activeAttemptId !== event.attemptId) {
      return rejectOutcome(state, 'stale-revision', 'attempt mismatch on failure')
    }
    const nextNodes: Record<string, NodeRuntimeState> = {
      ...state.nodes,
      [event.nodeId]: Object.freeze({
        ...node,
        state: 'failed',
        activeAttemptId: null,
        error: event.error,
      }),
    }
    /* C0 P1 Causal Failure Propagation: transitively block/cancel all downstream nodes dependent on the failed node
     * in the same Run so downstream NEVER executes on missing upstream dependency and Run never falsely succeeds! */
    const blockedQueue: Id[] = [event.nodeId]
    const visitedDownstream = new Set<Id>([event.nodeId])
    while (blockedQueue.length > 0) {
      const srcId = blockedQueue.shift()!
      for (const edge of state.pipeline.edges) {
        if (edge.from.nodeId !== srcId) continue
        const targetId = edge.to.nodeId
        if (visitedDownstream.has(targetId)) continue
        visitedDownstream.add(targetId)
        blockedQueue.push(targetId)
        const targetNode = nextNodes[targetId]
        if (targetNode && (targetNode.state === 'pending' || targetNode.state === 'ready' || targetNode.state === 'waiting-external')) {
          nextNodes[targetId] = Object.freeze({
            ...targetNode,
            state: 'cancelled',
            waiting: null,
            error: `blocked-by-upstream-failure:${event.nodeId}`,
          })
        }
      }
    }
    const nextInFlight = Math.max(0, state.inFlightCount - 1)
    const anyReadyOrRunning = Object.values(nextNodes).some((n) => n.state === 'ready' || n.state === 'running' || n.state === 'waiting-external')
    const nextState: RunState = Object.freeze({
      ...state,
      status: nextInFlight === 0 && !anyReadyOrRunning ? 'failed' : nextInFlight === 0 ? 'failed' : state.status,
      inFlightCount: nextInFlight,
      nodes: Object.freeze(nextNodes),
    })
    return { state: nextState, effects: [], receipts: [] }
  }

  return rejectOutcome(state, 'invalid-envelope', 'unhandled reducer event')
}
