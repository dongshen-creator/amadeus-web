/* Deterministic SwappableSessionPool state machine:
 * - Separated authoritative state (HandoffPacket) with secret guard
 * - Monotonic fencing tokens (bindingKey + generation + leaseId)
 * - 1..N elastic slots with strict per-partition stickiness & concurrency fan-out
 * - 4 hot-swap triggers: context-bloat, rate-limit-429, stalled, model-tier-switch / manual
 * - Safe-boundary handoff + unknownSideEffectKeys reconciliation (zero blind replay)
 * - 4-state control receipts (receive / control-applied / quiescent / unsupported) & zero-leak dispose
 */
import { randomUUID } from 'node:crypto'
import { buildHandoffPacket, containsSecretMaterial, DEFAULT_MAX_HANDOFF_BYTES } from './handoff.ts'
import type {
  AdapterSendResult,
  BindingKey,
  HandoffPacket,
  HotSwapReason,
  PartitionKey,
  PartitionStateSnapshot,
  PoolControlCommand,
  PoolControlReceipt,
  PoolControlResult,
  PoolMetricsSnapshot,
  PoolTaskInput,
  PoolTaskResult,
  ProviderProfile,
  SessionSlotHandle,
  SlotCommitInput,
  SlotCommitResult,
  SwappableSessionPool,
  SwappableSessionPoolOptions,
} from './types.ts'

interface MutableSlot {
  handle: SessionSlotHandle
  partitionKey: PartitionKey | null
  busy: boolean
  contextTokens: number
  lastActiveAt: number
}

interface MutablePartitionState {
  readonly bindingKey: BindingKey
  readonly partitionKey: PartitionKey
  generation: number
  activeLeaseId: string | null
  activeSlot: MutableSlot | null
  commitmentId: string | undefined
  goalSummary: string
  verifiedFacts: string[]
  artifactRefs: string[]
  cursor: string | null
  committedSideEffectKeys: string[]
  unknownSideEffectKeys: string[]
  blockers: string[]
  inFlight: boolean
  lastActiveAt: number
  tail: Promise<void>
}

function appendUnique(target: string[], additions: readonly string[] | undefined, cap = 128): void {
  if (!Array.isArray(additions) || additions.length === 0) return
  for (const raw of additions) {
    const clean = String(raw ?? '').trim()
    if (!clean || target.includes(clean)) continue
    target.push(clean)
    if (target.length > cap) target.shift()
  }
}

function makeReceipt(
  state: PoolControlReceipt['state'],
  action: PoolControlCommand['action'],
  ts: number,
  reason?: string,
): PoolControlReceipt {
  return Object.freeze({
    state,
    action,
    timestampMs: ts,
    ...(reason ? { reason } : {}),
  })
}

export function createSwappableSessionPool(options: SwappableSessionPoolOptions): SwappableSessionPool {
  const poolId = String(options.poolId ?? '').trim()
  if (!poolId) throw new RangeError('SwappableSessionPool requires non-empty poolId')
  if (!options.adapter) throw new RangeError('SwappableSessionPool requires a SessionBackendAdapter')
  if (!Array.isArray(options.providers) || options.providers.length === 0) {
    throw new RangeError('SwappableSessionPool requires at least one ProviderProfile')
  }

  const adapter = options.adapter
  const providers: readonly ProviderProfile[] = Object.freeze(
    options.providers.map((p) =>
      Object.freeze({
        provider: String(p.provider).trim(),
        model: String(p.model).trim(),
        tier: String(p.tier || 'standard').trim(),
      }),
    ),
  )
  const minSessions = Math.max(0, Math.min(1, Math.floor(options.minSessions ?? 0)))
  const maxSessions = Math.max(Math.max(1, minSessions), Math.min(8, Math.floor(options.maxSessions ?? 4)))
  const warmStandby = Boolean(options.warmStandby)
  const maxContextTokens =
    typeof options.maxContextTokens === 'number' && options.maxContextTokens > 0
      ? Math.floor(options.maxContextTokens)
      : 100_000
  const stallTimeoutMs =
    typeof options.stallTimeoutMs === 'number' && options.stallTimeoutMs > 0
      ? Math.floor(options.stallTimeoutMs)
      : 30_000
  const idleScaleDownMs =
    typeof options.idleScaleDownMs === 'number' && options.idleScaleDownMs > 0
      ? Math.floor(options.idleScaleDownMs)
      : 0
  const idleSweepIntervalMs =
    typeof options.idleSweepIntervalMs === 'number' && options.idleSweepIntervalMs > 0
      ? Math.floor(options.idleSweepIntervalMs)
      : Math.max(50, Math.floor((idleScaleDownMs || 10_000) / 2))
  const rateLimitCooldownMs =
    typeof options.rateLimitCooldownMs === 'number' && options.rateLimitCooldownMs > 0
      ? Math.floor(options.rateLimitCooldownMs)
      : 15_000
  const maxHandoffBytes =
    typeof options.maxHandoffBytes === 'number' && options.maxHandoffBytes >= 512
      ? Math.floor(options.maxHandoffBytes)
      : DEFAULT_MAX_HANDOFF_BYTES
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  let paused = false
  let stopped = false
  let disposed = false
  let leaseSeq = 0
  let swapCount = 0
  let staleCallbackRejections = 0
  let reconciliationsRun = 0
  const swapReasons: Record<HotSwapReason, number> = {
    'context-bloat': 0,
    'rate-limit-429': 0,
    stalled: 0,
    'model-tier-switch': 0,
    manual: 0,
  }

  const partitions = new Map<PartitionKey, MutablePartitionState>()
  const bindingToPartition = new Map<BindingKey, MutablePartitionState>()
  const activeSlots = new Set<MutableSlot>()
  const standbySlots: MutableSlot[] = []
  const providerThrottledUntil = new Map<string, number>()
  const slotWaiters: Array<() => void> = []
  let pendingSpawns = 0
  let standbyInitPromise: Promise<void> | null = null

  const nextLeaseId = (bindingKey: BindingKey, generation: number): string => {
    leaseSeq += 1
    return `lease-${bindingKey}-g${generation}-${leaseSeq}-${randomUUID().slice(0, 8)}`
  }

  const isProviderThrottled = (provider: string): boolean => {
    const until = providerThrottledUntil.get(provider) ?? 0
    if (until > now()) return true
    if (typeof options.isProviderRateLimited === 'function') {
      try {
        return Boolean(options.isProviderRateLimited(provider))
      } catch {
        return false
      }
    }
    return false
  }

  const pickProvider = (opts?: {
    readonly preferredTier?: string
    readonly preferredProvider?: string
    readonly avoidProvider?: string
  }): ProviderProfile => {
    const avoid = opts?.avoidProvider?.trim()
    const prefProv = opts?.preferredProvider?.trim()
    const prefTier = opts?.preferredTier?.trim()

    const healthy = providers.filter((p) => p.provider !== avoid && !isProviderThrottled(p.provider))
    const candidates =
      healthy.length > 0
        ? healthy
        : providers.filter((p) => p.provider !== avoid).length > 0
          ? providers.filter((p) => p.provider !== avoid)
          : [...providers]

    if (prefProv) {
      const exactProv = candidates.find((p) => p.provider === prefProv)
      if (exactProv) return exactProv
    }
    if (prefTier) {
      const exactTier = candidates.find((p) => p.tier === prefTier)
      if (exactTier) return exactTier
    }
    return candidates[0]!
  }

  const getOrCreatePartition = (partitionKey: PartitionKey): MutablePartitionState => {
    let part = partitions.get(partitionKey)
    if (!part) {
      const bindingKey = `pool:${poolId}:${partitionKey}`
      part = {
        bindingKey,
        partitionKey,
        generation: 0,
        activeLeaseId: null,
        activeSlot: null,
        commitmentId: undefined,
        goalSummary: '',
        verifiedFacts: [],
        artifactRefs: [],
        cursor: null,
        committedSideEffectKeys: [],
        unknownSideEffectKeys: [],
        blockers: [],
        inFlight: false,
        lastActiveAt: now(),
        tail: Promise.resolve(),
      }
      partitions.set(partitionKey, part)
      bindingToPartition.set(bindingKey, part)
    }
    return part
  }

  const notifySlotWaiter = (): void => {
    const waiter = slotWaiters.shift()
    if (waiter) waiter()
  }

  const wakeAllSlotWaiters = (): void => {
    while (slotWaiters.length > 0) {
      const waiter = slotWaiters.shift()
      if (waiter) waiter()
    }
  }

  const drainAndCloseSlot = async (slot: MutableSlot, reason: string): Promise<boolean> => {
    activeSlots.delete(slot)
    const idx = standbySlots.indexOf(slot)
    if (idx >= 0) standbySlots.splice(idx, 1)
    let quiescent = true
    try {
      const drained = await adapter.cancelAndDrain(slot.handle, reason)
      quiescent = Boolean(drained?.quiescent ?? true)
    } catch {
      quiescent = false
    }
    try {
      await adapter.close(slot.handle, reason)
    } catch {
      /* isolate close failure */
    }
    notifySlotWaiter()
    return quiescent
  }

  const evictIdleSlotForCapacity = async (): Promise<boolean> => {
    if (standbySlots.length > 0) {
      const sb = standbySlots.shift()!
      await drainAndCloseSlot(sb, 'capacity-reclaim-standby')
      return true
    }
    let victim: MutableSlot | null = null
    for (const slot of activeSlots) {
      if (slot.busy) continue
      if (slot.partitionKey && partitions.get(slot.partitionKey)?.inFlight) continue
      if (!victim || slot.lastActiveAt < victim.lastActiveAt) victim = slot
    }
    if (!victim) return false
    if (victim.partitionKey) {
      const owner = partitions.get(victim.partitionKey)
      if (owner && owner.activeSlot === victim) {
        owner.activeSlot = null
        owner.activeLeaseId = null
      }
    }
    await drainAndCloseSlot(victim, 'capacity-reclaim-lru')
    return true
  }

  const acquireSpawnPermit = async (signal?: AbortSignal): Promise<void> => {
    while (activeSlots.size + pendingSpawns >= maxSessions) {
      if (disposed) throw new Error('pool-disposed')
      if (stopped) throw new Error('pool-stopped')
      if (signal?.aborted) throw new Error('cancelled')
      const freed = await evictIdleSlotForCapacity()
      if (disposed) throw new Error('pool-disposed')
      if (stopped) throw new Error('pool-stopped')
      if (freed && activeSlots.size + pendingSpawns < maxSessions) break
      if (activeSlots.size + pendingSpawns < maxSessions) break
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const i = slotWaiters.indexOf(onWake)
          if (i >= 0) slotWaiters.splice(i, 1)
          reject(new Error('cancelled'))
        }
        const onWake = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        slotWaiters.push(onWake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    if (disposed) throw new Error('pool-disposed')
    if (stopped) throw new Error('pool-stopped')
    if (signal?.aborted) throw new Error('cancelled')
    /* Reserve slot capacity SYNCHRONOUSLY before returning so concurrent microtasks never oversubscribe maxSessions. */
    pendingSpawns += 1
  }

  const reconcilePartitionUnknownSideEffects = async (
    part: MutablePartitionState,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly unresolved: readonly string[] }> => {
    if (part.unknownSideEffectKeys.length === 0) return { ok: true }
    if (typeof options.reconciler !== 'function') {
      return { ok: false, unresolved: Object.freeze([...part.unknownSideEffectKeys]) }
    }
    const stillUnknown: string[] = []
    for (const key of [...part.unknownSideEffectKeys]) {
      reconciliationsRun += 1
      try {
        const res = await options.reconciler(key, {
          poolId,
          bindingKey: part.bindingKey,
          partitionKey: part.partitionKey,
          generation: part.generation,
        })
        if (res.status === 'committed') {
          appendUnique(part.committedSideEffectKeys, [key])
        } else if (res.status === 'not-executed') {
          /* Safe to clear without replay conflict */
        } else {
          stillUnknown.push(key)
        }
      } catch {
        stillUnknown.push(key)
      }
    }
    part.unknownSideEffectKeys = stillUnknown
    if (stillUnknown.length > 0) {
      return { ok: false, unresolved: Object.freeze(stillUnknown) }
    }
    return { ok: true }
  }

  const buildCurrentHandoff = (part: MutablePartitionState, targetGen: number) =>
    buildHandoffPacket({
      bindingKey: part.bindingKey,
      generation: targetGen,
      partitionKey: part.partitionKey,
      ...(part.commitmentId ? { commitmentId: part.commitmentId } : {}),
      goalSummary: part.goalSummary || `Partition ${part.partitionKey}`,
      verifiedFacts: part.verifiedFacts,
      artifactRefs: part.artifactRefs,
      ...(part.cursor ? { cursor: part.cursor } : {}),
      committedSideEffectKeys: part.committedSideEffectKeys,
      unknownSideEffectKeys: part.unknownSideEffectKeys,
      blockers: part.blockers,
      createdAt: now(),
      maxBytes: maxHandoffBytes,
    })

  const spawnSlotForPartition = async (
    part: MutablePartitionState,
    providerProfile: ProviderProfile,
    handoff: HandoffPacket | undefined,
    signal?: AbortSignal,
  ): Promise<MutableSlot> => {
    if (disposed) throw new Error('pool-disposed')
    if (stopped) throw new Error('pool-stopped')
    if (signal?.aborted) throw new Error('cancelled')

    /* Adopt a matching healthy warm standby slot directly on cold start (zero extra spawn cost). */
    if (!handoff && standbySlots.length > 0) {
      const sbIdx = standbySlots.findIndex(
        (s) =>
          !s.busy &&
          s.handle.provider === providerProfile.provider &&
          s.handle.model === providerProfile.model &&
          !isProviderThrottled(s.handle.provider),
      )
      if (sbIdx >= 0) {
        const adopted = standbySlots.splice(sbIdx, 1)[0]!
        const nextGen = part.generation + 1
        const leaseId = nextLeaseId(part.bindingKey, nextGen)
        adopted.handle = Object.freeze({
          ...adopted.handle,
          bindingKey: part.bindingKey,
          generation: nextGen,
          leaseId,
        })
        adopted.partitionKey = part.partitionKey
        adopted.lastActiveAt = now()
        part.generation = nextGen
        part.activeLeaseId = leaseId
        part.activeSlot = adopted
        part.lastActiveAt = now()
        return adopted
      }
    }

    await acquireSpawnPermit(signal)
    const nextGen = part.generation + 1
    const leaseId = nextLeaseId(part.bindingKey, nextGen)
    let handle: SessionSlotHandle
    try {
      if (disposed) throw new Error('pool-disposed')
      if (stopped) throw new Error('pool-stopped')
      if (signal?.aborted) throw new Error('cancelled')
      handle = await adapter.spawn({
        poolId,
        bindingKey: part.bindingKey,
        partitionKey: part.partitionKey,
        generation: nextGen,
        leaseId,
        provider: providerProfile.provider,
        model: providerProfile.model,
        tier: providerProfile.tier || 'standard',
        ...(handoff ? { handoff } : {}),
        ...(signal ? { signal } : {}),
      })
    } catch (err) {
      pendingSpawns = Math.max(0, pendingSpawns - 1)
      notifySlotWaiter()
      throw err
    }
    pendingSpawns = Math.max(0, pendingSpawns - 1)
    if (disposed || stopped || signal?.aborted) {
      try {
        await adapter.close(handle, disposed ? 'pool-disposed' : stopped ? 'pool-stopped' : 'spawn-cancelled')
      } catch {
        /* isolate close failure */
      }
      notifySlotWaiter()
      throw new Error(disposed ? 'pool-disposed' : stopped ? 'pool-stopped' : 'cancelled')
    }
    const slot: MutableSlot = {
      handle,
      partitionKey: part.partitionKey,
      busy: false,
      contextTokens: 0,
      lastActiveAt: now(),
    }
    activeSlots.add(slot)
    part.generation = nextGen
    part.activeLeaseId = leaseId
    part.activeSlot = slot
    part.lastActiveAt = now()
    return slot
  }

  const performHotSwap = async (
    part: MutablePartitionState,
    reason: HotSwapReason,
    opts?: {
      readonly preferredTier?: string
      readonly preferredProvider?: string
      readonly avoidProvider?: string
      readonly signal?: AbortSignal
    },
  ): Promise<
    | { readonly ok: true; readonly slot: MutableSlot; readonly quiescent: boolean }
    | { readonly ok: false; readonly code: 'reconciliation-required' | 'secret-prohibited' | 'handoff-too-large' | 'swap-failed'; readonly error: string }
  > => {
    const rec = await reconcilePartitionUnknownSideEffects(part)
    if (!rec.ok) {
      return {
        ok: false,
        code: 'reconciliation-required',
        error: `Unreconciled external side effects block hot-swap: ${rec.unresolved.join(', ')}`,
      }
    }

    const oldSlot = part.activeSlot
    const fromGen = part.generation
    const fromSessionId = oldSlot?.handle.sessionId ?? null
    const fromProvider = oldSlot?.handle.provider ?? null

    /* Build & mechanically validate HandoffPacket BEFORE touching old slot */
    const nextGen = part.generation + 1
    const handoffRes = buildCurrentHandoff(part, nextGen)
    if (!handoffRes.ok) {
      return {
        ok: false,
        code: handoffRes.code === 'handoff-too-large' ? 'handoff-too-large' : 'secret-prohibited',
        error: handoffRes.message,
      }
    }

    /* Rotate fencing lease BEFORE draining old slot so any late callback is immediately rejected */
    part.activeSlot = null
    part.activeLeaseId = null
    let quiescent = true
    if (oldSlot) {
      quiescent = await drainAndCloseSlot(oldSlot, `hot-swap:${reason}`)
    }

    const nextProvider = pickProvider({
      preferredTier: opts?.preferredTier,
      preferredProvider: opts?.preferredProvider,
      avoidProvider: opts?.avoidProvider,
    })

    try {
      const freshSlot = await spawnSlotForPartition(part, nextProvider, handoffRes.value, opts?.signal)
      swapCount += 1
      swapReasons[reason] += 1
      if (typeof options.onSwap === 'function') {
        try {
          options.onSwap(
            Object.freeze({
              poolId,
              bindingKey: part.bindingKey,
              partitionKey: part.partitionKey,
              reason,
              fromGeneration: fromGen,
              toGeneration: part.generation,
              fromSessionId,
              toSessionId: freshSlot.handle.sessionId,
              fromProvider,
              toProvider: nextProvider.provider,
              timestampMs: now(),
            }),
          )
        } catch {
          /* isolate observer errors */
        }
      }
      return { ok: true, slot: freshSlot, quiescent }
    } catch (err) {
      return {
        ok: false,
        code: 'swap-failed',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const runSendWithStallGuard = async (
    slot: MutableSlot,
    task: PoolTaskInput,
    part: MutablePartitionState,
  ): Promise<AdapterSendResult> => {
    const ac = new AbortController()
    let stalled = false
    let onOuterAbort: (() => void) | null = null
    if (task.signal) {
      if (task.signal.aborted) {
        return { ok: false, errorCode: 'cancelled', error: 'cancelled' }
      }
      onOuterAbort = () => ac.abort('cancelled')
      task.signal.addEventListener('abort', onOuterAbort, { once: true })
    }
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      stalled = true
      try {
        ac.abort('stalled')
      } catch {
        /* ignore */
      }
    }, stallTimeoutMs)
    if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
      ;(timer as unknown as { unref: () => void }).unref()
    }
    try {
      const raced = await Promise.race<AdapterSendResult>([
        adapter.send(slot.handle, {
          taskId: task.taskId,
          partitionKey: part.partitionKey,
          prompt: task.prompt,
          bindingKey: part.bindingKey,
          generation: part.generation,
          leaseId: slot.handle.leaseId,
          signal: ac.signal,
        }),
        new Promise<AdapterSendResult>((resolve) => {
          ac.signal.addEventListener(
            'abort',
            () => {
              resolve({
                ok: false,
                errorCode: stalled ? 'stalled' : 'cancelled',
                error: stalled ? `slot stalled beyond ${stallTimeoutMs}ms` : 'cancelled',
              })
            },
            { once: true },
          )
        }),
      ])
      return raced
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (stalled) return { ok: false, errorCode: 'stalled', error: msg }
      if (/429|rate[\s_-]?limit/i.test(msg)) return { ok: false, errorCode: 'rate-limit-429', error: msg }
      return { ok: false, errorCode: 'session-error', error: msg }
    } finally {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (onOuterAbort && task.signal) {
        task.signal.removeEventListener('abort', onOuterAbort)
      }
    }
  }

  const executePartitionTask = async (part: MutablePartitionState, task: PoolTaskInput): Promise<PoolTaskResult> => {
    if (disposed) {
      return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'pool-disposed', error: 'pool disposed' }
    }
    if (stopped) {
      return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'pool-stopped', error: 'pool stopped' }
    }
    if (paused) {
      return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'pool-paused', error: 'pool paused' }
    }
    if (
      containsSecretMaterial(task.goalSummary) ||
      containsSecretMaterial(task.verifiedFacts) ||
      containsSecretMaterial(task.artifactRefs) ||
      containsSecretMaterial(task.cursor) ||
      containsSecretMaterial(task.commitmentId)
    ) {
      return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'secret-prohibited', error: 'secret material prohibited in separated task state' }
    }

    /* Update separated state BEFORE execution */
    if (task.commitmentId) part.commitmentId = task.commitmentId
    if (task.goalSummary) part.goalSummary = task.goalSummary
    appendUnique(part.verifiedFacts, task.verifiedFacts, 64)
    appendUnique(part.artifactRefs, task.artifactRefs, 64)
    if (task.cursor) part.cursor = task.cursor

    /* Gate: NEVER execute new work over unreconciled unknown external side effects! */
    const preRec = await reconcilePartitionUnknownSideEffects(part)
    if (!preRec.ok) {
      return {
        ok: false,
        taskId: task.taskId,
        bindingKey: part.bindingKey,
        partitionKey: part.partitionKey,
        generation: part.generation,
        code: 'reconciliation-required',
        error: `Unreconciled external side effects: ${preRec.unresolved.join(', ')}`,
      }
    }

    let swapped = false
    let swapReason: HotSwapReason | undefined

    part.inFlight = true
    try {
      /* Ensure slot exists or trigger proactive swap (model-tier-switch / rate-limited provider / context-bloat) */
      if (!part.activeSlot) {
        const initialProvider = pickProvider({
          preferredTier: task.preferredTier,
          preferredProvider: task.preferredProvider,
        })
        const existingHandoff = part.generation > 0 ? buildCurrentHandoff(part, part.generation + 1) : null
        if (existingHandoff && !existingHandoff.ok) {
          return {
            ok: false,
            taskId: task.taskId,
            bindingKey: part.bindingKey,
            partitionKey: part.partitionKey,
            generation: part.generation,
            code: existingHandoff.code === 'handoff-too-large' ? 'handoff-too-large' : 'secret-prohibited',
            error: existingHandoff.message,
          }
        }
        try {
          await spawnSlotForPartition(part, initialProvider, existingHandoff?.value, task.signal)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            taskId: task.taskId,
            bindingKey: part.bindingKey,
            partitionKey: part.partitionKey,
            generation: part.generation,
            code:
              disposed || msg === 'pool-disposed'
                ? 'pool-disposed'
                : stopped || msg === 'pool-stopped'
                  ? 'pool-stopped'
                  : msg === 'cancelled'
                    ? 'cancelled'
                    : 'slot-error',
            error: msg,
          }
        }
      } else {
        const curSlot = part.activeSlot
        const needsTierSwitch =
          Boolean(task.preferredTier && curSlot.handle.tier !== task.preferredTier && providers.some((p) => p.tier === task.preferredTier)) ||
          Boolean(task.preferredProvider && curSlot.handle.provider !== task.preferredProvider && providers.some((p) => p.provider === task.preferredProvider))
        let inspectedTokens = curSlot.contextTokens
        try {
          const insp = await adapter.inspect(curSlot.handle)
          if (typeof insp?.contextTokens === 'number' && Number.isFinite(insp.contextTokens)) {
            inspectedTokens = Math.max(inspectedTokens, insp.contextTokens)
            curSlot.contextTokens = inspectedTokens
          }
        } catch {
          /* ignore inspect error */
        }
        const needsBloatSwap = inspectedTokens >= maxContextTokens
        const needsRateLimitSwap = isProviderThrottled(curSlot.handle.provider)

        if (needsTierSwitch || needsBloatSwap || needsRateLimitSwap) {
          const reason: HotSwapReason = needsRateLimitSwap
            ? 'rate-limit-429'
            : needsTierSwitch
              ? 'model-tier-switch'
              : 'context-bloat'
          const sw = await performHotSwap(part, reason, {
            preferredTier: task.preferredTier,
            preferredProvider: task.preferredProvider,
            avoidProvider: needsRateLimitSwap ? curSlot.handle.provider : undefined,
            signal: task.signal,
          })
          if (!sw.ok) {
            return {
              ok: false,
              taskId: task.taskId,
              bindingKey: part.bindingKey,
              partitionKey: part.partitionKey,
              generation: part.generation,
              code: sw.code === 'swap-failed' ? 'slot-error' : sw.code,
              error: sw.error,
            }
          }
          swapped = true
          swapReason = reason
        }
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const slot = part.activeSlot
        if (!slot) {
          return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'slot-error', error: 'no active slot' }
        }
        const expectedGen = part.generation
        const expectedLease = slot.handle.leaseId
        slot.busy = true
        slot.lastActiveAt = now()
        const sendRes = await runSendWithStallGuard(slot, task, part)
        slot.busy = false
        slot.lastActiveAt = now()
        part.lastActiveAt = now()

        /* Fencing token check: if slot was superseded mid-flight, discard stale output! */
        if (part.generation !== expectedGen || part.activeLeaseId !== expectedLease) {
          staleCallbackRejections += 1
          return {
            ok: false,
            taskId: task.taskId,
            bindingKey: part.bindingKey,
            partitionKey: part.partitionKey,
            generation: part.generation,
            code: 'stale-generation-rejected',
            error: 'slot superseded mid-flight',
          }
        }

        /* Merge side-effect/blocker telemetry BEFORE branching on sendRes.ok so failed turns
         * with unknownSideEffectKeys NEVER trigger blind reactive hot-swap replay! */
        if (!containsSecretMaterial(sendRes.committedSideEffectKeys)) {
          appendUnique(part.committedSideEffectKeys, sendRes.committedSideEffectKeys, 128)
        }
        if (!containsSecretMaterial(sendRes.unknownSideEffectKeys)) {
          appendUnique(part.unknownSideEffectKeys, sendRes.unknownSideEffectKeys, 128)
        }
        if (!containsSecretMaterial(sendRes.blockers)) {
          appendUnique(part.blockers, sendRes.blockers, 32)
        }

        if (sendRes.ok) {
          if (typeof sendRes.tokenUsage === 'number' && Number.isFinite(sendRes.tokenUsage)) {
            slot.contextTokens = Math.max(slot.contextTokens, sendRes.tokenUsage)
          }
          if (!containsSecretMaterial(sendRes.verifiedFacts)) appendUnique(part.verifiedFacts, sendRes.verifiedFacts, 64)
          if (!containsSecretMaterial(sendRes.artifactRefs)) appendUnique(part.artifactRefs, sendRes.artifactRefs, 64)
          if (sendRes.cursor && !containsSecretMaterial(sendRes.cursor)) part.cursor = sendRes.cursor
          return {
            ok: true,
            taskId: task.taskId,
            bindingKey: part.bindingKey,
            partitionKey: part.partitionKey,
            generation: part.generation,
            leaseId: slot.handle.leaseId,
            sessionId: slot.handle.sessionId,
            provider: slot.handle.provider,
            model: slot.handle.model,
            output: sendRes.output ?? '',
            ...(swapped ? { swapped: true, swapReason } : {}),
          }
        }

        /* Reactive automatic hot-swap on rate-limit-429, stalled, or context-bloat (once per submit) */
        if (
          attempt === 0 &&
          (sendRes.errorCode === 'rate-limit-429' || sendRes.errorCode === 'stalled' || sendRes.errorCode === 'context-bloat')
        ) {
          if (sendRes.errorCode === 'rate-limit-429') {
            providerThrottledUntil.set(slot.handle.provider, now() + rateLimitCooldownMs)
          }
          const reactiveReason: HotSwapReason = sendRes.errorCode
          const sw = await performHotSwap(part, reactiveReason, {
            preferredTier: task.preferredTier,
            preferredProvider: task.preferredProvider,
            avoidProvider: reactiveReason === 'rate-limit-429' ? slot.handle.provider : undefined,
            signal: task.signal,
          })
          if (!sw.ok) {
            return {
              ok: false,
              taskId: task.taskId,
              bindingKey: part.bindingKey,
              partitionKey: part.partitionKey,
              generation: part.generation,
              code: sw.code === 'swap-failed' ? 'slot-error' : sw.code,
              error: sw.error,
            }
          }
          swapped = true
          swapReason = reactiveReason
          continue
        }

        return {
          ok: false,
          taskId: task.taskId,
          bindingKey: part.bindingKey,
          partitionKey: part.partitionKey,
          generation: part.generation,
          leaseId: slot.handle.leaseId,
          sessionId: slot.handle.sessionId,
          provider: slot.handle.provider,
          model: slot.handle.model,
          code: sendRes.errorCode === 'cancelled' ? 'cancelled' : 'slot-error',
          error: sendRes.error || sendRes.errorCode || 'slot-error',
        }
      }
      return { ok: false, taskId: task.taskId, bindingKey: part.bindingKey, partitionKey: part.partitionKey, generation: part.generation, code: 'slot-error', error: 'exhausted-attempts' }
    } finally {
      part.inFlight = false
    }
  }

  const enqueuePartitionOp = <T>(part: MutablePartitionState, fn: () => Promise<T>): Promise<T> => {
    const run = part.tail.then(fn, fn)
    part.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /* Optional idle scale-down sweeper (unref'd so it never blocks Node exit, cleared on dispose) */
  let sweepTimer: ReturnType<typeof setInterval> | null = null
  const runIdleSweep = (): void => {
    if (disposed || idleScaleDownMs <= 0) return
    const ts = now()
    for (const slot of [...activeSlots]) {
      if (activeSlots.size <= minSessions) break
      if (slot.busy) continue
      if (slot.partitionKey && partitions.get(slot.partitionKey)?.inFlight) continue
      if (ts - slot.lastActiveAt >= idleScaleDownMs) {
        if (slot.partitionKey) {
          const owner = partitions.get(slot.partitionKey)
          if (owner && owner.activeSlot === slot) {
            owner.activeSlot = null
            owner.activeLeaseId = null
          }
        }
        void drainAndCloseSlot(slot, 'idle-scale-down')
      }
    }
  }
  if (idleScaleDownMs > 0) {
    sweepTimer = setInterval(runIdleSweep, idleSweepIntervalMs)
    if (typeof (sweepTimer as unknown as { unref?: () => void }).unref === 'function') {
      ;(sweepTimer as unknown as { unref: () => void }).unref()
    }
  }

  /* Optional warm standby pre-spawn (tracked by pendingSpawns & standbyInitPromise for zero-leak dispose) */
  if (warmStandby && minSessions >= 1 && maxSessions >= 1) {
    const standbyProvider = pickProvider()
    const standbyLease = nextLeaseId(`pool:${poolId}:__standby__`, 1)
    pendingSpawns += 1
    standbyInitPromise = adapter
      .spawn({
        poolId,
        bindingKey: `pool:${poolId}:__standby__`,
        partitionKey: '__standby__',
        generation: 1,
        leaseId: standbyLease,
        provider: standbyProvider.provider,
        model: standbyProvider.model,
        tier: standbyProvider.tier || 'standard',
      })
      .then(async (handle) => {
        pendingSpawns = Math.max(0, pendingSpawns - 1)
        if (disposed || stopped || activeSlots.size >= maxSessions) {
          await adapter.close(handle, 'standby-discarded').catch(() => {})
          notifySlotWaiter()
          return
        }
        const sb: MutableSlot = { handle, partitionKey: null, busy: false, contextTokens: 0, lastActiveAt: now() }
        activeSlots.add(sb)
        standbySlots.push(sb)
        notifySlotWaiter()
      })
      .catch(() => {
        pendingSpawns = Math.max(0, pendingSpawns - 1)
        notifySlotWaiter()
      })
  }

  const pool: SwappableSessionPool = {
    poolId,

    submit(task: PoolTaskInput): Promise<PoolTaskResult> {
      const partKey = String(task.partitionKey || task.threadId || 'default').trim() || 'default'
      const part = getOrCreatePartition(partKey)
      return enqueuePartitionOp(part, () => executePartitionTask(part, task))
    },

    commitSlotResult(input: SlotCommitInput): SlotCommitResult {
      const part = bindingToPartition.get(input.bindingKey)
      if (!part) {
        return { ok: false, code: 'partition-not-found', message: `unknown bindingKey ${input.bindingKey}` }
      }
      if (input.generation !== part.generation || input.leaseId !== part.activeLeaseId) {
        staleCallbackRejections += 1
        return {
          ok: false,
          code: 'stale-generation-rejected',
          currentGeneration: part.generation,
          message: `stale callback generation=${input.generation} (current=${part.generation})`,
        }
      }
      if (containsSecretMaterial(input)) {
        return { ok: false, code: 'secret-prohibited', message: 'secret material prohibited in slot commit' }
      }
      appendUnique(part.verifiedFacts, input.verifiedFacts, 64)
      appendUnique(part.artifactRefs, input.artifactRefs, 64)
      if (input.cursor) part.cursor = input.cursor
      appendUnique(part.committedSideEffectKeys, input.committedSideEffectKeys, 128)
      appendUnique(part.unknownSideEffectKeys, input.unknownSideEffectKeys, 128)
      appendUnique(part.blockers, input.blockers, 32)
      part.lastActiveAt = now()
      return { ok: true, code: 'ok', currentGeneration: part.generation }
    },

    async control(cmd: PoolControlCommand): Promise<PoolControlResult> {
      const ts = now()
      if (disposed) {
        return { ok: false, code: 'disposed', receipts: [makeReceipt('receive', cmd.action, ts, 'disposed')], error: 'pool disposed' }
      }

      if (cmd.action === 'pause') {
        paused = true
        await Promise.all([...partitions.values()].map((p) => p.tail))
        return {
          ok: true,
          code: 'ok',
          receipts: [
            makeReceipt('receive', 'pause', ts),
            makeReceipt('control-applied', 'pause', now()),
            makeReceipt('quiescent', 'pause', now()),
          ],
        }
      }

      if (cmd.action === 'resume') {
        if (stopped) {
          return {
            ok: false,
            code: 'unsupported',
            receipts: [makeReceipt('receive', 'resume', ts), makeReceipt('unsupported', 'resume', now(), 'pool-already-stopped')],
            error: 'pool-already-stopped',
          }
        }
        paused = false
        return {
          ok: true,
          code: 'ok',
          receipts: [makeReceipt('receive', 'resume', ts), makeReceipt('control-applied', 'resume', now())],
        }
      }

      if (cmd.action === 'steer') {
        const partKey = cmd.partitionKey ? String(cmd.partitionKey).trim() : [...partitions.keys()][0]
        const part = partKey ? partitions.get(partKey) : undefined
        if (!part || !part.activeSlot) {
          return {
            ok: false,
            code: 'partition-not-found',
            receipts: [makeReceipt('receive', 'steer', ts), makeReceipt('unsupported', 'steer', now(), 'no-active-slot')],
            error: 'no active slot to steer',
          }
        }
        if (typeof adapter.steer !== 'function') {
          return {
            ok: false,
            code: 'unsupported',
            receipts: [makeReceipt('receive', 'steer', ts), makeReceipt('unsupported', 'steer', now(), 'adapter-lacks-steer')],
            error: 'adapter does not support steer',
          }
        }
        const steerOut = await adapter.steer(part.activeSlot.handle, {
          guidance: String(cmd.guidance ?? '').trim(),
          bindingKey: part.bindingKey,
          generation: part.generation,
          leaseId: part.activeSlot.handle.leaseId,
        })
        if (!steerOut.supported) {
          return {
            ok: false,
            code: 'unsupported',
            receipts: [makeReceipt('receive', 'steer', ts), makeReceipt('unsupported', 'steer', now(), steerOut.detail || 'unsupported')],
            error: steerOut.detail || 'steer unsupported',
          }
        }
        return {
          ok: steerOut.ok,
          code: steerOut.ok ? 'ok' : 'unsupported',
          receipts: [
            makeReceipt('receive', 'steer', ts),
            makeReceipt(steerOut.ok ? 'control-applied' : 'unsupported', 'steer', now(), steerOut.detail),
          ],
        }
      }

      if (cmd.action === 'hot-swap') {
        const partKey = cmd.partitionKey ? String(cmd.partitionKey).trim() : [...partitions.keys()][0]
        const part = partKey ? partitions.get(partKey) : undefined
        if (!part) {
          return {
            ok: false,
            code: 'partition-not-found',
            receipts: [makeReceipt('receive', 'hot-swap', ts), makeReceipt('unsupported', 'hot-swap', now(), 'partition-not-found')],
            error: 'partition not found',
          }
        }
        return enqueuePartitionOp(part, async () => {
          const sw = await performHotSwap(part, cmd.reason ?? 'manual', {
            preferredTier: cmd.targetTier,
            preferredProvider: cmd.targetProvider,
          })
          if (!sw.ok) {
            return {
              ok: false,
              code: sw.code,
              receipts: [makeReceipt('receive', 'hot-swap', ts, sw.code)],
              error: sw.error,
            }
          }
          return {
            ok: true,
            code: 'ok',
            generation: part.generation,
            sessionId: sw.slot.handle.sessionId,
            receipts: [
              makeReceipt('receive', 'hot-swap', ts),
              makeReceipt('control-applied', 'hot-swap', now(), `generation=${part.generation}`),
              ...(sw.quiescent ? [makeReceipt('quiescent', 'hot-swap', now())] : []),
            ],
          }
        })
      }

      if (cmd.action === 'stop') {
        stopped = true
        paused = true
        wakeAllSlotWaiters()
        for (const p of partitions.values()) {
          p.activeSlot = null
          p.activeLeaseId = null
        }
        if (standbyInitPromise) await standbyInitPromise.catch(() => {})
        const slotsToDrain = [...activeSlots]
        await Promise.all(slotsToDrain.map((s) => drainAndCloseSlot(s, 'pool-stop')))
        await Promise.all([...partitions.values()].map((p) => p.tail))
        if (activeSlots.size > 0) {
          await Promise.all([...activeSlots].map((s) => drainAndCloseSlot(s, 'pool-stop')))
        }
        return {
          ok: true,
          code: 'ok',
          receipts: [
            makeReceipt('receive', 'stop', ts),
            makeReceipt('control-applied', 'stop', now()),
            makeReceipt('quiescent', 'stop', now()),
          ],
        }
      }

      return {
        ok: false,
        code: 'unsupported',
        receipts: [makeReceipt('unsupported', cmd.action, ts, 'unknown-action')],
        error: `unsupported action ${String(cmd.action)}`,
      }
    },

    getPartitionState(partitionKey: PartitionKey): PartitionStateSnapshot | null {
      const part = partitions.get(partitionKey)
      if (!part) return null
      return Object.freeze({
        bindingKey: part.bindingKey,
        partitionKey: part.partitionKey,
        generation: part.generation,
        activeLeaseId: part.activeLeaseId,
        activeSessionId: part.activeSlot?.handle.sessionId ?? null,
        provider: part.activeSlot?.handle.provider ?? null,
        model: part.activeSlot?.handle.model ?? null,
        tier: part.activeSlot?.handle.tier ?? null,
        goalSummary: part.goalSummary,
        verifiedFacts: Object.freeze([...part.verifiedFacts]),
        artifactRefs: Object.freeze([...part.artifactRefs]),
        cursor: part.cursor,
        committedSideEffectKeys: Object.freeze([...part.committedSideEffectKeys]),
        unknownSideEffectKeys: Object.freeze([...part.unknownSideEffectKeys]),
        blockers: Object.freeze([...part.blockers]),
        contextTokens: part.activeSlot?.contextTokens ?? 0,
        inFlight: part.inFlight,
        lastActiveAt: part.lastActiveAt,
      })
    },

    getMetrics(): PoolMetricsSnapshot {
      let busySlots = 0
      for (const s of activeSlots) if (s.busy) busySlots += 1
      let pendingUnknown = 0
      for (const p of partitions.values()) pendingUnknown += p.unknownSideEffectKeys.length
      return Object.freeze({
        poolId,
        paused,
        stopped,
        disposed,
        minSessions,
        maxSessions,
        activeSlots: activeSlots.size,
        busySlots,
        standbySlots: standbySlots.length,
        partitionCount: partitions.size,
        swapCount,
        swapReasons: Object.freeze({ ...swapReasons }),
        staleCallbackRejections,
        reconciliationsRun,
        pendingUnknownSideEffects: pendingUnknown,
        partitions: Object.freeze(
          [...partitions.values()].map((p) =>
            Object.freeze({
              partitionKey: p.partitionKey,
              bindingKey: p.bindingKey,
              generation: p.generation,
              activeSessionId: p.activeSlot?.handle.sessionId ?? null,
              provider: p.activeSlot?.handle.provider ?? null,
              inFlight: p.inFlight,
            }),
          ),
        ),
      })
    },

    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      stopped = true
      paused = true
      if (sweepTimer !== null) {
        clearInterval(sweepTimer)
        sweepTimer = null
      }
      wakeAllSlotWaiters()
      for (const p of partitions.values()) {
        p.activeSlot = null
        p.activeLeaseId = null
      }
      if (standbyInitPromise) await standbyInitPromise.catch(() => {})
      const slotsToDrain = [...activeSlots]
      await Promise.all(slotsToDrain.map((s) => drainAndCloseSlot(s, 'pool-dispose')))
      await Promise.all([...partitions.values()].map((p) => p.tail))
      if (activeSlots.size > 0) {
        await Promise.all([...activeSlots].map((s) => drainAndCloseSlot(s, 'pool-dispose')))
      }
    },
  }

  return pool
}
