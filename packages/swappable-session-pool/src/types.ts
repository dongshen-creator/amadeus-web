/* Zero-dependency public contracts for swappable-session-pool. */

export type PoolId = string
export type SessionId = string
export type PartitionKey = string
export type BindingKey = string

export type HotSwapReason =
  | 'context-bloat'
  | 'rate-limit-429'
  | 'stalled'
  | 'model-tier-switch'
  | 'manual'

export type ControlReceiptState = 'receive' | 'control-applied' | 'quiescent' | 'unsupported'

export interface PoolControlReceipt {
  readonly state: ControlReceiptState
  readonly action: PoolControlAction
  readonly timestampMs: number
  readonly reason?: string
}

export type PoolControlAction = 'pause' | 'resume' | 'steer' | 'hot-swap' | 'stop'

export interface ProviderProfile {
  readonly provider: string
  readonly model: string
  readonly tier?: string
}

export interface HandoffPacket {
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly partitionKey?: PartitionKey
  readonly commitmentId?: string
  readonly goalSummary: string
  readonly verifiedFacts: readonly string[]
  readonly artifactRefs: readonly string[]
  readonly cursor?: string
  readonly committedSideEffectKeys: readonly string[]
  readonly unknownSideEffectKeys: readonly string[]
  readonly blockers: readonly string[]
  readonly createdAt: number
}

export interface BuildHandoffPacketInput {
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly partitionKey?: PartitionKey
  readonly commitmentId?: string
  readonly goalSummary: string
  readonly verifiedFacts?: readonly string[]
  readonly artifactRefs?: readonly string[]
  readonly cursor?: string
  readonly committedSideEffectKeys?: readonly string[]
  readonly unknownSideEffectKeys?: readonly string[]
  readonly blockers?: readonly string[]
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly createdAt?: number
  readonly maxBytes?: number
}

export type HandoffGuardResult =
  | { readonly ok: true; readonly value: HandoffPacket; readonly bytes: number }
  | {
      readonly ok: false
      readonly code: 'invalid-input' | 'secret-prohibited' | 'handoff-too-large'
      readonly message: string
    }

export interface SessionSlotHandle {
  readonly sessionId: SessionId
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly leaseId: string
  readonly provider: string
  readonly model: string
  readonly tier: string
  readonly spawnedAt: number
}

export interface AdapterSpawnInput {
  readonly poolId: PoolId
  readonly bindingKey: BindingKey
  readonly partitionKey: PartitionKey
  readonly generation: number
  readonly leaseId: string
  readonly provider: string
  readonly model: string
  readonly tier: string
  readonly handoff?: HandoffPacket
  readonly signal?: AbortSignal
}

export interface AdapterSendInput {
  readonly taskId: string
  readonly partitionKey: PartitionKey
  readonly prompt: string
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly leaseId: string
  readonly signal?: AbortSignal
}

export type AdapterErrorCode =
  | 'rate-limit-429'
  | 'stalled'
  | 'context-bloat'
  | 'session-error'
  | 'cancelled'

export interface AdapterSendResult {
  readonly ok: boolean
  readonly output?: string
  readonly tokenUsage?: number
  readonly verifiedFacts?: readonly string[]
  readonly artifactRefs?: readonly string[]
  readonly cursor?: string
  readonly committedSideEffectKeys?: readonly string[]
  readonly unknownSideEffectKeys?: readonly string[]
  readonly blockers?: readonly string[]
  readonly errorCode?: AdapterErrorCode
  readonly error?: string
}

export interface AdapterSteerInput {
  readonly guidance: string
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly leaseId: string
}

export interface AdapterSteerResult {
  readonly ok: boolean
  readonly supported: boolean
  readonly detail?: string
}

export interface AdapterInspectResult {
  readonly alive: boolean
  readonly healthy: boolean
  readonly contextTokens: number
  readonly lastActivityAt: number
}

/** Minimal 6-method backend contract allowing any host (DSH, LLM SDK, CLI subprocess) to plug into the pool. */
export interface SessionBackendAdapter {
  spawn(input: AdapterSpawnInput): Promise<SessionSlotHandle>
  send(handle: SessionSlotHandle, input: AdapterSendInput): Promise<AdapterSendResult>
  steer?(handle: SessionSlotHandle, input: AdapterSteerInput): Promise<AdapterSteerResult>
  inspect(handle: SessionSlotHandle): Promise<AdapterInspectResult>
  cancelAndDrain(handle: SessionSlotHandle, reason: string): Promise<{ readonly quiescent: boolean; readonly detail?: string }>
  close(handle: SessionSlotHandle, reason: string): Promise<void>
}

export interface SideEffectReconciliationOutcome {
  readonly status: 'committed' | 'not-executed' | 'still-unknown'
  readonly detail?: string
}

export type SideEffectReconciler = (
  sideEffectKey: string,
  context: {
    readonly poolId: PoolId
    readonly bindingKey: BindingKey
    readonly partitionKey: PartitionKey
    readonly generation: number
  },
) => Promise<SideEffectReconciliationOutcome> | SideEffectReconciliationOutcome

export interface PoolTaskInput {
  readonly taskId: string
  readonly partitionKey?: PartitionKey
  readonly threadId?: string
  readonly commitmentId?: string
  readonly prompt: string
  readonly goalSummary?: string
  readonly verifiedFacts?: readonly string[]
  readonly artifactRefs?: readonly string[]
  readonly cursor?: string
  readonly preferredTier?: string
  readonly preferredProvider?: string
  readonly signal?: AbortSignal
}

export interface PoolTaskResult {
  readonly ok: boolean
  readonly taskId: string
  readonly bindingKey: BindingKey
  readonly partitionKey: PartitionKey
  readonly generation: number
  readonly leaseId?: string
  readonly sessionId?: SessionId
  readonly provider?: string
  readonly model?: string
  readonly output?: string
  readonly swapped?: boolean
  readonly swapReason?: HotSwapReason
  readonly code?:
    | 'pool-paused'
    | 'pool-stopped'
    | 'pool-disposed'
    | 'reconciliation-required'
    | 'secret-prohibited'
    | 'handoff-too-large'
    | 'stale-generation-rejected'
    | 'slot-error'
    | 'cancelled'
  readonly error?: string
}

export interface SlotCommitInput {
  readonly bindingKey: BindingKey
  readonly generation: number
  readonly leaseId: string
  readonly output?: string
  readonly verifiedFacts?: readonly string[]
  readonly artifactRefs?: readonly string[]
  readonly cursor?: string
  readonly committedSideEffectKeys?: readonly string[]
  readonly unknownSideEffectKeys?: readonly string[]
  readonly blockers?: readonly string[]
}

export interface SlotCommitResult {
  readonly ok: boolean
  readonly code?: 'ok' | 'partition-not-found' | 'stale-generation-rejected' | 'secret-prohibited'
  readonly currentGeneration?: number
  readonly message?: string
}

export interface PoolControlCommand {
  readonly action: PoolControlAction
  readonly partitionKey?: PartitionKey
  readonly guidance?: string
  readonly reason?: HotSwapReason
  readonly targetTier?: string
  readonly targetProvider?: string
}

export interface PoolControlResult {
  readonly ok: boolean
  readonly receipts: readonly PoolControlReceipt[]
  readonly code?:
    | 'ok'
    | 'disposed'
    | 'unsupported'
    | 'partition-not-found'
    | 'reconciliation-required'
    | 'secret-prohibited'
    | 'handoff-too-large'
    | 'swap-failed'
  readonly generation?: number
  readonly sessionId?: SessionId
  readonly error?: string
}

export interface PartitionStateSnapshot {
  readonly bindingKey: BindingKey
  readonly partitionKey: PartitionKey
  readonly generation: number
  readonly activeLeaseId: string | null
  readonly activeSessionId: SessionId | null
  readonly provider: string | null
  readonly model: string | null
  readonly tier: string | null
  readonly goalSummary: string
  readonly verifiedFacts: readonly string[]
  readonly artifactRefs: readonly string[]
  readonly cursor: string | null
  readonly committedSideEffectKeys: readonly string[]
  readonly unknownSideEffectKeys: readonly string[]
  readonly blockers: readonly string[]
  readonly contextTokens: number
  readonly inFlight: boolean
  readonly lastActiveAt: number
}

export interface PoolSwapEvent {
  readonly poolId: PoolId
  readonly bindingKey: BindingKey
  readonly partitionKey: PartitionKey
  readonly reason: HotSwapReason
  readonly fromGeneration: number
  readonly toGeneration: number
  readonly fromSessionId: SessionId | null
  readonly toSessionId: SessionId
  readonly fromProvider: string | null
  readonly toProvider: string
  readonly timestampMs: number
}

export interface PoolMetricsSnapshot {
  readonly poolId: PoolId
  readonly paused: boolean
  readonly stopped: boolean
  readonly disposed: boolean
  readonly minSessions: number
  readonly maxSessions: number
  readonly activeSlots: number
  readonly busySlots: number
  readonly standbySlots: number
  readonly partitionCount: number
  readonly swapCount: number
  readonly swapReasons: Readonly<Record<HotSwapReason, number>>
  readonly staleCallbackRejections: number
  readonly reconciliationsRun: number
  readonly pendingUnknownSideEffects: number
  readonly partitions: readonly {
    readonly partitionKey: PartitionKey
    readonly bindingKey: BindingKey
    readonly generation: number
    readonly activeSessionId: SessionId | null
    readonly provider: string | null
    readonly inFlight: boolean
  }[]
}

export interface SwappableSessionPoolOptions {
  readonly poolId: PoolId
  readonly adapter: SessionBackendAdapter
  readonly providers: readonly ProviderProfile[]
  readonly minSessions?: number
  readonly maxSessions?: number
  readonly warmStandby?: boolean
  readonly maxContextTokens?: number
  readonly stallTimeoutMs?: number
  readonly idleScaleDownMs?: number
  readonly idleSweepIntervalMs?: number
  readonly rateLimitCooldownMs?: number
  readonly maxHandoffBytes?: number
  readonly reconciler?: SideEffectReconciler
  readonly isProviderRateLimited?: (provider: string) => boolean
  readonly onSwap?: (event: PoolSwapEvent) => void
  readonly now?: () => number
}

export interface SwappableSessionPool {
  readonly poolId: PoolId
  submit(task: PoolTaskInput): Promise<PoolTaskResult>
  commitSlotResult(input: SlotCommitInput): SlotCommitResult
  control(cmd: PoolControlCommand): Promise<PoolControlResult>
  getPartitionState(partitionKey: PartitionKey): PartitionStateSnapshot | null
  getMetrics(): PoolMetricsSnapshot
  dispose(): Promise<void>
}
