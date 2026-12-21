/* Explicit bounded component media edge & generic negotiated port channel with transport/schema/secret guards,
 * multi-instance identity, generation fencing, backpressure, barge-in flush, and leak-free disposal. */
import type { ComponentDecl, Id, PortTransport, Schema } from './ir.ts'
import { ORCHESTRATION_DEFAULT_LIMITS } from './limits.ts'
import type { ControlReceipt, GuardResult, TemporalFoldedPacket } from './envelope.ts'
import { createReceipt } from './envelope.ts'
import { isSubSchema } from './schema.ts'

export type MediaOverflowPolicy = 'busy' | 'drop-oldest-realtime'

export interface MediaFrame<TPayload = unknown> {
  readonly frameId: Id
  readonly generation: number
  readonly timestampMs: number
  /** MOSS-VL monotonic absolute observation timestamp (ms); stamped automatically if omitted. */
  readonly observedAt?: number
  /** MOSS-VL relative interval (ms) since previous frame on this session-less MediaEdge (0 on first frame). */
  readonly deltaMs?: number
  readonly byteLength: number
  readonly payload: TPayload
  /** Optional Tier-3 component<->component TemporalFoldedPacket propagated alongside this frame. */
  readonly temporalPacket?: TemporalFoldedPacket
}

export interface MediaEdgeOptions {
  readonly edgeId: Id
  readonly fromComponentId: Id
  readonly toComponentId: Id
  readonly classification: Id
  readonly principalId: Id
  readonly initialGeneration?: number
  readonly maxQueue?: number
  readonly maxFrameBytes?: number
  readonly overflowPolicy?: MediaOverflowPolicy
}

export interface MediaEdgeMetrics {
  readonly edgeId: Id
  readonly currentGeneration: number
  readonly queuedCount: number
  readonly inFlightConsumers: number
  readonly pushedCount: number
  readonly deliveredCount: number
  readonly droppedStaleCount: number
  readonly droppedOverflowCount: number
  readonly flushedCount: number
  readonly subscriberCount: number
  readonly lastObservedAt: number
  readonly lastDeltaMs: number
  readonly disposed: boolean
}

export interface CancelDrainResult {
  readonly generation: number
  readonly flushedCount: number
  readonly receipts: readonly ControlReceipt[]
}

export type MediaConsumer<TPayload = unknown> = (frame: MediaFrame<TPayload>) => void | Promise<void>

export interface MediaEdge<TPayload = unknown> {
  push(frame: MediaFrame<TPayload>): GuardResult<MediaFrame<TPayload>>
  pull(): MediaFrame<TPayload> | undefined
  subscribe(consumer: MediaConsumer<TPayload>): GuardResult<() => void>
  cancelAndDrain(
    nextGeneration: number,
    requestMessageId: Id,
    nowMs: number,
  ): GuardResult<CancelDrainResult>
  settleInFlight(requestMessageId: Id, nowMs: number): ControlReceipt | null
  metrics(): MediaEdgeMetrics
  dispose(): void
}

interface SubscriberEntry<TPayload> {
  readonly consumer: MediaConsumer<TPayload>
  active: boolean
}

export function createMediaEdge<TPayload = unknown>(options: MediaEdgeOptions): MediaEdge<TPayload> {
  const maxQueue = options.maxQueue ?? ORCHESTRATION_DEFAULT_LIMITS.maxInputQueue
  const maxFrameBytes = options.maxFrameBytes ?? ORCHESTRATION_DEFAULT_LIMITS.maxEnvelopeBytes
  const overflowPolicy: MediaOverflowPolicy = options.overflowPolicy ?? 'busy'

  let currentGeneration = options.initialGeneration ?? 0
  let disposed = false
  let inFlightConsumers = 0
  let pushedCount = 0
  let deliveredCount = 0
  let droppedStaleCount = 0
  let droppedOverflowCount = 0
  let flushedCount = 0
  let receiptSeq = 0
  let pendingQuiescentRequest: Id | null = null
  let lastObservedAt = 0
  let lastDeltaMs = 0

  const queue: MediaFrame<TPayload>[] = []
  const subscribers = new Set<SubscriberEntry<TPayload>>()

  const makeReceipt = (
    state: ControlReceipt['state'],
    requestMessageId: Id,
    nowMs: number,
    disposition?: ControlReceipt['disposition'],
  ): ControlReceipt => {
    receiptSeq += 1
    return createReceipt({
      state,
      receiptId: `me-rcpt-${options.edgeId}-${receiptSeq}`,
      requestMessageId,
      correlationId: requestMessageId,
      participantId: options.toComponentId,
      targetId: options.edgeId,
      frameRevision: 0,
      generation: currentGeneration,
      recordedAt: nowMs,
      ...(disposition !== undefined ? { disposition } : {}),
    })
  }

  const deliverToSubscribers = (frame: MediaFrame<TPayload>): void => {
    const activeEntries = [...subscribers]
    for (const entry of activeEntries) {
      if (!entry.active || disposed) continue
      if (frame.generation < currentGeneration) {
        droppedStaleCount += 1
        return
      }
      deliveredCount += 1
      inFlightConsumers += 1
      try {
        const res = entry.consumer(frame)
        if (res !== undefined && typeof (res as Promise<void>).then === 'function') {
          void (res as Promise<void>).finally(() => {
            if (inFlightConsumers > 0) inFlightConsumers -= 1
          })
        } else {
          inFlightConsumers -= 1
        }
      } catch {
        inFlightConsumers -= 1
      }
    }
  }

  return {
    push(frame) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'media edge is disposed', retryable: false }
      }
      if (!Number.isSafeInteger(frame.byteLength) || frame.byteLength < 0 || frame.byteLength > maxFrameBytes) {
        return { ok: false, code: 'payload-too-large', message: 'media frame exceeds maxFrameBytes', retryable: false }
      }
      if (!Number.isSafeInteger(frame.generation) || frame.generation < currentGeneration) {
        droppedStaleCount += 1
        return { ok: false, code: 'stale-generation', message: 'media frame generation is stale', retryable: false }
      }
      const rawObserved =
        typeof frame.observedAt === 'number' && Number.isFinite(frame.observedAt)
          ? frame.observedAt
          : frame.timestampMs
      const observedAt = lastObservedAt > 0 ? Math.max(lastObservedAt, rawObserved) : rawObserved
      const deltaMs =
        typeof frame.deltaMs === 'number' && Number.isFinite(frame.deltaMs) && frame.deltaMs >= 0
          ? frame.deltaMs
          : lastObservedAt > 0
            ? Math.max(0, observedAt - lastObservedAt)
            : 0
      lastObservedAt = observedAt
      lastDeltaMs = deltaMs
      const frozenFrame = Object.freeze({ ...frame, observedAt, deltaMs })
      pushedCount += 1

      if (subscribers.size > 0) {
        deliverToSubscribers(frozenFrame)
        return { ok: true, value: frozenFrame }
      }

      if (queue.length >= maxQueue) {
        if (overflowPolicy === 'drop-oldest-realtime') {
          queue.shift()
          droppedOverflowCount += 1
        } else {
          return { ok: false, code: 'busy', message: 'media edge queue is full', retryable: true }
        }
      }
      queue.push(frozenFrame)
      return { ok: true, value: frozenFrame }
    },

    pull() {
      if (disposed) return undefined
      while (queue.length > 0) {
        const next = queue.shift()!
        if (next.generation < currentGeneration) {
          droppedStaleCount += 1
          continue
        }
        deliveredCount += 1
        return next
      }
      return undefined
    },

    subscribe(consumer) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'media edge is disposed', retryable: false }
      }
      const entry: SubscriberEntry<TPayload> = { consumer, active: true }
      subscribers.add(entry)
      /* Drain any queued frames belonging to current or newer generation. */
      while (queue.length > 0 && entry.active && !disposed) {
        const next = queue.shift()!
        if (next.generation < currentGeneration) {
          droppedStaleCount += 1
          continue
        }
        deliverToSubscribers(next)
      }
      const unsubscribe = (): void => {
        if (!entry.active) return
        entry.active = false
        subscribers.delete(entry)
      }
      return { ok: true, value: unsubscribe }
    },

    cancelAndDrain(nextGeneration, requestMessageId, nowMs) {
      if (disposed) {
        return { ok: false, code: 'disposed', message: 'media edge is disposed', retryable: false }
      }
      if (!Number.isSafeInteger(nextGeneration) || nextGeneration <= currentGeneration) {
        return { ok: false, code: 'stale-generation', message: 'nextGeneration must strictly increase', retryable: false }
      }
      currentGeneration = nextGeneration
      const flushed = queue.length
      queue.length = 0
      flushedCount += flushed

      const receipts: ControlReceipt[] = [
        makeReceipt('receive', requestMessageId, nowMs, 'accepted'),
        makeReceipt('control-applied', requestMessageId, nowMs),
      ]
      if (inFlightConsumers === 0) {
        pendingQuiescentRequest = null
        receipts.push(makeReceipt('quiescent', requestMessageId, nowMs))
      } else {
        pendingQuiescentRequest = requestMessageId
      }
      return {
        ok: true,
        value: Object.freeze({
          generation: currentGeneration,
          flushedCount: flushed,
          receipts: Object.freeze(receipts),
        }),
      }
    },

    settleInFlight(requestMessageId, nowMs) {
      if (inFlightConsumers > 0) inFlightConsumers -= 1
      if (inFlightConsumers === 0 && pendingQuiescentRequest === requestMessageId) {
        pendingQuiescentRequest = null
        return makeReceipt('quiescent', requestMessageId, nowMs)
      }
      return null
    },

    metrics() {
      return Object.freeze({
        edgeId: options.edgeId,
        currentGeneration,
        queuedCount: queue.length,
        inFlightConsumers,
        pushedCount,
        deliveredCount,
        droppedStaleCount,
        droppedOverflowCount,
        flushedCount,
        subscriberCount: subscribers.size,
        lastObservedAt,
        lastDeltaMs,
        disposed,
      })
    },

    dispose() {
      if (disposed) return
      disposed = true
      flushedCount += queue.length
      queue.length = 0
      for (const entry of subscribers) entry.active = false
      subscribers.clear()
      pendingQuiescentRequest = null
    },
  }
}

function schemaContainsSecret(schema: Schema | undefined): boolean {
  if (!schema || typeof schema !== 'object') return false
  if (schema.secret === true) return true
  if (schema.type === 'array' && schema.items) return schemaContainsSecret(schema.items)
  if (schema.type === 'object' && schema.properties) {
    for (const prop of Object.values(schema.properties)) {
      if (schemaContainsSecret(prop)) return true
    }
  }
  return false
}

export interface NegotiatePortChannelOptions {
  readonly channelId: Id
  readonly fromComponent: ComponentDecl
  readonly fromPortName: Id
  readonly fromInstanceId?: Id
  readonly toComponent: ComponentDecl
  readonly toPortName: Id
  readonly toInstanceId?: Id
  readonly principalId: Id
  readonly initialGeneration?: number
  readonly maxQueue?: number
  readonly overflowPolicy?: MediaOverflowPolicy
}

export interface NegotiatedChannelSummary {
  readonly channelId: Id
  readonly transport: PortTransport
  readonly fromComponentId: Id
  readonly fromInstanceId: Id
  readonly fromPortName: Id
  readonly toComponentId: Id
  readonly toInstanceId: Id
  readonly toPortName: Id
  readonly classification: Id
  readonly maxFrameBytes: number
}

export interface NegotiatedPortChannel<TPayload = unknown> extends NegotiatedChannelSummary {
  readonly edge: MediaEdge<TPayload>
  readonly release: () => void
}

/**
 * Automatically negotiates a bounded inter-component communication channel from both sides'
 * port declarations: enforces transport compatibility, schema subsumption (output ⊆ input),
 * secret non-propagation (R-6), classification match, bounded payload size, and multi-instance identity.
 */
export function negotiatePortChannel<TPayload = unknown>(
  options: NegotiatePortChannelOptions,
): GuardResult<NegotiatedPortChannel<TPayload>> {
  const fromPort = options.fromComponent.outputs.find((p) => p.name === options.fromPortName)
  if (!fromPort) {
    return {
      ok: false,
      code: 'unsupported',
      message: `output port '${options.fromPortName}' not declared on component '${options.fromComponent.componentId}'`,
      retryable: false,
    }
  }
  const toPort = options.toComponent.inputs.find((p) => p.name === options.toPortName)
  if (!toPort) {
    return {
      ok: false,
      code: 'unsupported',
      message: `input port '${options.toPortName}' not declared on component '${options.toComponent.componentId}'`,
      retryable: false,
    }
  }

  const fromTransport: PortTransport = fromPort.transport ?? 'structured-envelope'
  const toTransport: PortTransport = toPort.transport ?? 'structured-envelope'
  if (fromTransport !== toTransport) {
    return {
      ok: false,
      code: 'unsupported',
      message: `port transport mismatch: '${fromTransport}' -> '${toTransport}'`,
      retryable: false,
    }
  }

  if (schemaContainsSecret(fromPort.schema) || schemaContainsSecret(toPort.schema)) {
    return {
      ok: false,
      code: 'secret-prohibited',
      message: `secret:true ports are mechanically prohibited from crossing inter-component channels (${options.channelId})`,
      retryable: false,
    }
  }

  if (fromPort.classification !== toPort.classification) {
    return {
      ok: false,
      code: 'invalid-envelope',
      message: `port classification mismatch: '${fromPort.classification}' -> '${toPort.classification}'`,
      retryable: false,
    }
  }

  if (!isSubSchema(fromPort.schema, toPort.schema)) {
    return {
      ok: false,
      code: 'invalid-envelope',
      message: `output port schema is not a sub-schema of input port schema (${options.fromComponent.componentId}.${options.fromPortName} -> ${options.toComponent.componentId}.${options.toPortName})`,
      retryable: false,
    }
  }

  const maxFrameBytes = Math.min(
    fromPort.maxPayloadBytes,
    toPort.maxPayloadBytes,
    ORCHESTRATION_DEFAULT_LIMITS.maxEnvelopeBytes * 4,
  )
  const fromInstanceId = options.fromInstanceId?.trim() || `${options.fromComponent.componentId}#default`
  const toInstanceId = options.toInstanceId?.trim() || `${options.toComponent.componentId}#default`
  const edge = createMediaEdge<TPayload>({
    edgeId: options.channelId,
    fromComponentId: fromInstanceId,
    toComponentId: toInstanceId,
    classification: fromPort.classification,
    principalId: options.principalId,
    initialGeneration: options.initialGeneration ?? 0,
    maxQueue: options.maxQueue ?? ORCHESTRATION_DEFAULT_LIMITS.maxInputQueue,
    maxFrameBytes,
    overflowPolicy: options.overflowPolicy ?? (fromTransport === 'binary-media-stream' ? 'drop-oldest-realtime' : 'busy'),
  })

  return {
    ok: true,
    value: Object.freeze({
      channelId: options.channelId,
      transport: fromTransport,
      fromComponentId: options.fromComponent.componentId,
      fromInstanceId,
      fromPortName: options.fromPortName,
      toComponentId: options.toComponent.componentId,
      toInstanceId,
      toPortName: options.toPortName,
      classification: fromPort.classification,
      maxFrameBytes,
      edge,
      release: () => edge.dispose(),
    }),
  }
}
