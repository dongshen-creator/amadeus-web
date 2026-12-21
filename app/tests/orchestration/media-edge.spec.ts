/* Explicit bounded media edge tests: generation fence, backpressure, barge-in flush, three-state drain, and disposal. */
import { expect, it } from 'vitest'
import { createMediaEdge } from '../../src/orchestration/index.ts'

it('M01 delivers in-order frames and drops late old-generation frames mechanically', () => {
  const edge = createMediaEdge<string>({
    edgeId: 'edge-tts-speaker',
    fromComponentId: 'tts',
    toComponentId: 'speaker',
    classification: 'audio-pcm',
    principalId: 'user-1',
    initialGeneration: 2,
    maxQueue: 4,
    maxFrameBytes: 4096,
  })
  const delivered: string[] = []
  const sub = edge.subscribe((frame) => {
    delivered.push(`${frame.generation}:${frame.payload}`)
  })
  expect(sub.ok).toBe(true)

  const stale = edge.push({ frameId: 'f-old', generation: 1, timestampMs: 10, byteLength: 32, payload: 'old-chunk' })
  expect(stale.ok).toBe(false)
  if (!stale.ok) expect(stale.code).toBe('stale-generation')

  const cur = edge.push({ frameId: 'f-cur', generation: 2, timestampMs: 20, byteLength: 32, payload: 'cur-chunk' })
  expect(cur.ok).toBe(true)
  expect(delivered).toEqual(['2:cur-chunk'])
  expect(edge.metrics().droppedStaleCount).toBe(1)
})

it('M02 enforces busy backpressure or explicit realtime drop-oldest overflow and rejects oversized frames', () => {
  const busyEdge = createMediaEdge<number>({
    edgeId: 'edge-busy',
    fromComponentId: 'a',
    toComponentId: 'b',
    classification: 'audio-pcm',
    principalId: 'user-1',
    maxQueue: 2,
    maxFrameBytes: 100,
    overflowPolicy: 'busy',
  })
  expect(busyEdge.push({ frameId: 'f1', generation: 0, timestampMs: 1, byteLength: 10, payload: 1 }).ok).toBe(true)
  expect(busyEdge.push({ frameId: 'f2', generation: 0, timestampMs: 2, byteLength: 10, payload: 2 }).ok).toBe(true)
  const over = busyEdge.push({ frameId: 'f3', generation: 0, timestampMs: 3, byteLength: 10, payload: 3 })
  expect(over.ok).toBe(false)
  if (!over.ok) {
    expect(over.code).toBe('busy')
    expect(over.retryable).toBe(true)
  }
  const big = busyEdge.push({ frameId: 'f4', generation: 0, timestampMs: 4, byteLength: 200, payload: 4 })
  expect(big.ok).toBe(false)
  if (!big.ok) expect(big.code).toBe('payload-too-large')

  const rtEdge = createMediaEdge<number>({
    edgeId: 'edge-rt',
    fromComponentId: 'mic',
    toComponentId: 'vad',
    classification: 'audio-pcm',
    principalId: 'user-1',
    maxQueue: 2,
    overflowPolicy: 'drop-oldest-realtime',
  })
  rtEdge.push({ frameId: 'r1', generation: 0, timestampMs: 1, byteLength: 10, payload: 1 })
  rtEdge.push({ frameId: 'r2', generation: 0, timestampMs: 2, byteLength: 10, payload: 2 })
  rtEdge.push({ frameId: 'r3', generation: 0, timestampMs: 3, byteLength: 10, payload: 3 })
  expect(rtEdge.metrics().droppedOverflowCount).toBe(1)
  expect(rtEdge.pull()?.payload).toBe(2)
  expect(rtEdge.pull()?.payload).toBe(3)
})

it('M03 flushes buffered frames on barge-in cancelAndDrain, emits three-state receipts, and leaks zero listeners after dispose', () => {
  const edge = createMediaEdge<string>({
    edgeId: 'edge-barge',
    fromComponentId: 'tts',
    toComponentId: 'speaker',
    classification: 'audio-pcm',
    principalId: 'user-1',
    initialGeneration: 1,
    maxQueue: 8,
  })
  edge.push({ frameId: 'b1', generation: 1, timestampMs: 1, byteLength: 16, payload: 'chunk-1' })
  edge.push({ frameId: 'b2', generation: 1, timestampMs: 2, byteLength: 16, payload: 'chunk-2' })

  const cancelled = edge.cancelAndDrain(2, 'req-barge-1', 50)
  expect(cancelled.ok).toBe(true)
  if (!cancelled.ok) return
  expect(cancelled.value.flushedCount).toBe(2)
  expect(cancelled.value.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
  expect(edge.pull()).toBeUndefined()
  expect(edge.push({ frameId: 'b-late', generation: 1, timestampMs: 60, byteLength: 16, payload: 'late' }).ok).toBe(false)

  let count = 0
  const unsub = edge.subscribe(() => {
    count += 1
  })
  expect(unsub.ok).toBe(true)
  if (unsub.ok) unsub.value()
  expect(edge.metrics().subscriberCount).toBe(0)
  edge.push({ frameId: 'b3', generation: 2, timestampMs: 70, byteLength: 16, payload: 'after-unsub' })
  expect(count).toBe(0)

  edge.dispose()
  expect(edge.metrics().disposed).toBe(true)
  const afterDispose = edge.push({ frameId: 'b4', generation: 2, timestampMs: 80, byteLength: 16, payload: 'x' })
  expect(afterDispose.ok).toBe(false)
  if (!afterDispose.ok) expect(afterDispose.code).toBe('disposed')
})
