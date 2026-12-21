import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCliStdioAdapter,
  createMockSessionAdapter,
  createSwappableSessionPool,
  buildHandoffPacket,
  validateHandoffPacket,
} from '../src/index.ts'
import type { HandoffPacket, SideEffectReconciler } from '../src/index.ts'

test('SSP-01: 1..N multi-partition concurrency with strict single-slot stickiness per partitionKey', async () => {
  const adapter = createMockSessionAdapter({ defaultDelayMs: 35 })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp01',
    adapter,
    minSessions: 1,
    maxSessions: 3,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const timeline: Array<{ taskId: string; partition: string; phase: 'start' | 'end'; sessionId: string; ts: number }> = []
    adapter.onSendStart((ev) => {
      timeline.push({ taskId: ev.taskId, partition: ev.partitionKey ?? '', phase: 'start', sessionId: ev.sessionId, ts: Date.now() })
    })
    adapter.onSendEnd((ev) => {
      timeline.push({ taskId: ev.taskId, partition: ev.partitionKey ?? '', phase: 'end', sessionId: ev.sessionId, ts: Date.now() })
    })

    const [a1, a2, b1, c1] = await Promise.all([
      pool.submit({ taskId: 'a1', partitionKey: 'part-A', prompt: 'first A' }),
      pool.submit({ taskId: 'a2', partitionKey: 'part-A', prompt: 'second A' }),
      pool.submit({ taskId: 'b1', partitionKey: 'part-B', prompt: 'first B' }),
      pool.submit({ taskId: 'c1', partitionKey: 'part-C', prompt: 'first C' }),
    ])

    assert.equal(a1.ok, true)
    assert.equal(a2.ok, true)
    assert.equal(b1.ok, true)
    assert.equal(c1.ok, true)

    /* Same partitionKey sticks to same slot & executes strictly serially */
    assert.equal(a1.sessionId, a2.sessionId)
    const a1End = timeline.findIndex((e) => e.taskId === 'a1' && e.phase === 'end')
    const a2Start = timeline.findIndex((e) => e.taskId === 'a2' && e.phase === 'start')
    assert.ok(a1End >= 0 && a2Start > a1End, 'a2 must start strictly after a1 ends on part-A')

    /* Distinct partitions fan out across distinct concurrent slots */
    const distinctSlots = new Set([a1.sessionId, b1.sessionId, c1.sessionId])
    assert.equal(distinctSlots.size, 3)
  } finally {
    await pool.dispose()
  }
})

test('SSP-02: context-bloat seamless hot-swap transfers HandoffPacket and drains old slot', async () => {
  const receivedHandoffs: HandoffPacket[] = []
  const adapter = createMockSessionAdapter({
    tokensPerTurn: 6_000,
    onSpawn: (inp) => {
      if (inp.handoff) receivedHandoffs.push(inp.handoff)
    },
  })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp02',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    maxContextTokens: 10_000,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const r1 = await pool.submit({
      taskId: 'bloat-1',
      partitionKey: 'doc-1',
      prompt: 'Step 1 gather facts',
      goalSummary: 'Compile release summary',
      verifiedFacts: ['unit tests green'],
      artifactRefs: ['art-log-1'],
      cursor: 'cursor-1',
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.generation, 1)

    const r2 = await pool.submit({
      taskId: 'bloat-2',
      partitionKey: 'doc-1',
      prompt: 'Step 2 exceed token threshold',
      verifiedFacts: ['build artifact verified'],
      cursor: 'cursor-2',
    })
    assert.equal(r2.ok, true)

    /* Turn 3 sees contextTokens >= maxContextTokens -> triggers automatic context-bloat hot-swap */
    const r3 = await pool.submit({
      taskId: 'bloat-3',
      partitionKey: 'doc-1',
      prompt: 'Step 3 run on fresh swapped slot',
    })
    assert.equal(r3.ok, true)
    assert.ok(r3.generation > r1.generation, 'generation must advance after context-bloat swap')
    assert.notEqual(r3.sessionId, r1.sessionId)
    assert.equal(receivedHandoffs.length, 1)
    assert.equal(receivedHandoffs[0]!.bindingKey, r1.bindingKey)
    assert.equal(receivedHandoffs[0]!.generation, r3.generation)
    assert.ok(receivedHandoffs[0]!.verifiedFacts.includes('unit tests green'))
    assert.ok(receivedHandoffs[0]!.artifactRefs.includes('art-log-1'))
    assert.equal(receivedHandoffs[0]!.cursor, 'cursor-2')
    assert.ok(adapter.getDrainedSessionIds().includes(r1.sessionId!), 'old slot must undergo cancelAndDrain')

    const metrics = pool.getMetrics()
    assert.ok(metrics.swapCount >= 1)
    assert.equal(metrics.swapReasons['context-bloat'], 1)
  } finally {
    await pool.dispose()
  }
})

test('SSP-03: rate-limit-429 triggers cross-provider hot-swap avoiding throttled provider', async () => {
  const adapter = createMockSessionAdapter({
    failOnceOnProvider: { 'provider-a': 'rate-limit-429' },
  })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp03',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    providers: [
      { provider: 'provider-a', model: 'model-a', tier: 'standard' },
      { provider: 'provider-b', model: 'model-b', tier: 'standard' },
    ],
  })
  try {
    const res = await pool.submit({
      taskId: 'rl-1',
      partitionKey: 'part-rl',
      prompt: 'Handle 429 cleanly',
    })
    assert.equal(res.ok, true)
    assert.equal(res.provider, 'provider-b')
    assert.equal(res.generation, 2)
    assert.equal(pool.getMetrics().swapReasons['rate-limit-429'], 1)
  } finally {
    await pool.dispose()
  }
})

test('SSP-04: stalled silent slot is detected, drained, and hot-swapped to healthy slot', async () => {
  const adapter = createMockSessionAdapter({
    hangFirstSessionMs: 5_000,
    defaultDelayMs: 5,
  })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp04',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    stallTimeoutMs: 60,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const res = await pool.submit({
      taskId: 'stall-1',
      partitionKey: 'part-stall',
      prompt: 'Recover from silent stall',
    })
    assert.equal(res.ok, true)
    assert.equal(res.generation, 2)
    assert.equal(pool.getMetrics().swapReasons.stalled, 1)
    assert.ok(adapter.getDrainedSessionIds().length >= 1)
  } finally {
    await pool.dispose()
  }
})

test('SSP-05: model-tier-switch and manual hot-swap execute cleanly with zero downtime', async () => {
  const adapter = createMockSessionAdapter({ defaultDelayMs: 5 })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp05',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    providers: [
      { provider: 'p-fast', model: 'm-fast', tier: 'fast' },
      { provider: 'p-strong', model: 'm-strong', tier: 'strong' },
    ],
  })
  try {
    const r1 = await pool.submit({
      taskId: 'tier-1',
      partitionKey: 'part-tier',
      prompt: 'Quick pass',
      preferredTier: 'fast',
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.provider, 'p-fast')
    assert.equal(r1.generation, 1)

    /* Upgrade to strong tier triggers model-tier-switch hot-swap */
    const r2 = await pool.submit({
      taskId: 'tier-2',
      partitionKey: 'part-tier',
      prompt: 'Deep analysis pass',
      preferredTier: 'strong',
    })
    assert.equal(r2.ok, true)
    assert.equal(r2.provider, 'p-strong')
    assert.equal(r2.generation, 2)
    assert.equal(pool.getMetrics().swapReasons['model-tier-switch'], 1)

    /* Explicit manual hot-swap via control API */
    const swapCtrl = await pool.control({
      action: 'hot-swap',
      partitionKey: 'part-tier',
      reason: 'manual',
      targetTier: 'fast',
    })
    assert.equal(swapCtrl.ok, true)
    assert.ok(swapCtrl.receipts.some((r) => r.state === 'receive'))
    assert.ok(swapCtrl.receipts.some((r) => r.state === 'control-applied'))

    const r3 = await pool.submit({
      taskId: 'tier-3',
      partitionKey: 'part-tier',
      prompt: 'Post manual swap turn',
    })
    assert.equal(r3.ok, true)
    assert.equal(r3.generation, 3)
    assert.equal(r3.provider, 'p-fast')
    assert.equal(pool.getMetrics().swapReasons.manual, 1)
  } finally {
    await pool.dispose()
  }
})

test('SSP-06: monotonic fencing token rejects zombie callbacks from evicted generation', async () => {
  const adapter = createMockSessionAdapter({ defaultDelayMs: 5 })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp06',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const r1 = await pool.submit({ taskId: 'fence-1', partitionKey: 'part-f', prompt: 'init' })
    assert.equal(r1.ok, true)
    const oldGen = r1.generation
    const oldLease = r1.leaseId!
    const bindingKey = r1.bindingKey

    await pool.control({ action: 'hot-swap', partitionKey: 'part-f', reason: 'manual' })
    const r2 = await pool.submit({ taskId: 'fence-2', partitionKey: 'part-f', prompt: 'fresh' })
    assert.equal(r2.ok, true)
    assert.equal(r2.generation, oldGen + 1)

    /* Evicted old slot tries to submit a zombie callback -> MUST be mechanically rejected! */
    const zombie = pool.commitSlotResult({
      bindingKey,
      generation: oldGen,
      leaseId: oldLease,
      verifiedFacts: ['corrupted zombie fact'],
      output: 'zombie output',
    })
    assert.equal(zombie.ok, false)
    assert.equal(zombie.code, 'stale-generation-rejected')
    assert.equal(pool.getMetrics().staleCallbackRejections, 1)

    /* Current generation still owns state cleanly untouched */
    const snap = pool.getPartitionState('part-f')
    assert.equal(snap?.generation, oldGen + 1)
    assert.ok(!snap?.verifiedFacts.includes('corrupted zombie fact'))
  } finally {
    await pool.dispose()
  }
})

test('SSP-07: unknownSideEffectKeys forces reconciliation before swap resume and never blindly replays', async () => {
  const adapter = createMockSessionAdapter({
    emitUnknownSideEffectOnTask: { 'side-1': ['ext-write-42'] },
  })

  /* Case A: WITHOUT reconciler -> swap suspends honestly with reconciliation-required, zero blind replay! */
  const poolNoRec = createSwappableSessionPool({
    poolId: 'pool-ssp07-a',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const r1 = await poolNoRec.submit({ taskId: 'side-1', partitionKey: 'part-se', prompt: 'write external' })
    assert.equal(r1.ok, true)
    const swapRes = await poolNoRec.control({ action: 'hot-swap', partitionKey: 'part-se', reason: 'manual' })
    assert.equal(swapRes.ok, false)
    assert.equal(swapRes.code, 'reconciliation-required')
    const blocked = await poolNoRec.submit({ taskId: 'side-2', partitionKey: 'part-se', prompt: 'blind retry' })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'reconciliation-required')
  } finally {
    await poolNoRec.dispose()
  }

  /* Case B: WITH reconciler -> resolves ext-write-42 to already-committed BEFORE spawning/resuming new slot! */
  const reconciledKeys: string[] = []
  const reconciler: SideEffectReconciler = async (key) => {
    reconciledKeys.push(key)
    return { status: 'committed', detail: 'verified-at-remote' }
  }
  const adapterB = createMockSessionAdapter({
    emitUnknownSideEffectOnTask: { 'side-1': ['ext-write-42'] },
  })
  const poolWithRec = createSwappableSessionPool({
    poolId: 'pool-ssp07-b',
    adapter: adapterB,
    reconciler,
    minSessions: 1,
    maxSessions: 2,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    await poolWithRec.submit({ taskId: 'side-1', partitionKey: 'part-se', prompt: 'write external' })
    const swapRes = await poolWithRec.control({ action: 'hot-swap', partitionKey: 'part-se', reason: 'manual' })
    assert.equal(swapRes.ok, true)
    assert.deepEqual(reconciledKeys, ['ext-write-42'])
    const state = poolWithRec.getPartitionState('part-se')
    assert.ok(state?.committedSideEffectKeys.includes('ext-write-42'))
    assert.deepEqual(state?.unknownSideEffectKeys, [])
  } finally {
    await poolWithRec.dispose()
  }

  /* Case C (Audit P0): Failed turn (e.g. 429) emitting unknownSideEffectKeys MUST NOT blindly hot-swap & replay! */
  let sendCountC = 0
  const adapterC = createMockSessionAdapter({
    failOnceOnProvider: { 'p-main': 'rate-limit-429' },
    emitUnknownSideEffectOnTask: { 'side-fail-1': ['ext-pay-99'] },
  })
  adapterC.onSendStart(() => {
    sendCountC += 1
  })
  const poolFailNoRec = createSwappableSessionPool({
    poolId: 'pool-ssp07-c',
    adapter: adapterC,
    minSessions: 1,
    maxSessions: 2,
    providers: [
      { provider: 'p-main', model: 'm-1', tier: 'standard' },
      { provider: 'p-backup', model: 'm-2', tier: 'standard' },
    ],
  })
  try {
    const rFail = await poolFailNoRec.submit({ taskId: 'side-fail-1', partitionKey: 'part-se-fail', prompt: 'charge card' })
    assert.equal(rFail.ok, false)
    assert.equal(rFail.code, 'reconciliation-required')
    assert.equal(sendCountC, 1, 'MUST NOT blindly replay a failed turn that produced unknownSideEffectKeys')
    assert.deepEqual(poolFailNoRec.getPartitionState('part-se-fail')?.unknownSideEffectKeys, ['ext-pay-99'])
  } finally {
    await poolFailNoRec.dispose()
  }
})

test('SSP-08: HandoffPacket guard mechanically blocks secret:true, credential fields, and token values', () => {
  const secretFlagged = buildHandoffPacket({
    bindingKey: 'pool:p1:part-1',
    generation: 2,
    goalSummary: 'safe summary',
    verifiedFacts: ['fact-1'],
    metadata: { secret: true, note: 'hidden' },
  })
  assert.equal(secretFlagged.ok, false)
  if (!secretFlagged.ok) assert.equal(secretFlagged.code, 'secret-prohibited')

  const apiKeyLeak = buildHandoffPacket({
    bindingKey: 'pool:p1:part-1',
    generation: 2,
    goalSummary: 'use token sk-1234567890abcdefghij1234',
    verifiedFacts: [],
  })
  assert.equal(apiKeyLeak.ok, false)
  if (!apiKeyLeak.ok) assert.equal(apiKeyLeak.code, 'secret-prohibited')

  const oversized = buildHandoffPacket({
    bindingKey: 'pool:p1:part-1',
    generation: 2,
    goalSummary: 'x'.repeat(40_000),
    verifiedFacts: [],
    maxBytes: 8_192,
  })
  assert.equal(oversized.ok, false)
  if (!oversized.ok) assert.equal(oversized.code, 'handoff-too-large')

  const clean = buildHandoffPacket({
    bindingKey: 'pool:p1:part-1',
    generation: 2,
    goalSummary: 'Proceed with chapter 2 draft',
    verifiedFacts: ['chapter 1 approved'],
    artifactRefs: ['art-ch1'],
  })
  assert.equal(clean.ok, true)
  if (clean.ok) assert.equal(validateHandoffPacket(clean.value).ok, true)
})

test('SSP-09: 4-state control receipts (receive/control-applied/quiescent/unsupported), idle scale-down, and zero-leak dispose', async () => {
  const adapter = createMockSessionAdapter({ supportsSteer: false, defaultDelayMs: 5 })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp09',
    adapter,
    minSessions: 0,
    maxSessions: 2,
    idleScaleDownMs: 40,
    idleSweepIntervalMs: 20,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    const r1 = await pool.submit({ taskId: 'ctrl-1', partitionKey: 'part-c', prompt: 'start' })
    assert.equal(r1.ok, true)

    /* Unsupported steer returns honest 'unsupported' receipt */
    const steerRes = await pool.control({ action: 'steer', partitionKey: 'part-c', guidance: 'change focus' })
    assert.equal(steerRes.ok, false)
    assert.ok(steerRes.receipts.some((r) => r.state === 'unsupported'))

    /* Pause returns receive + control-applied + quiescent */
    const pauseRes = await pool.control({ action: 'pause' })
    assert.equal(pauseRes.ok, true)
    assert.deepEqual(
      pauseRes.receipts.map((r) => r.state),
      ['receive', 'control-applied', 'quiescent'],
    )
    const whilePaused = await pool.submit({ taskId: 'ctrl-paused', partitionKey: 'part-c', prompt: 'blocked' })
    assert.equal(whilePaused.ok, false)
    assert.equal(whilePaused.code, 'pool-paused')

    /* Resume works */
    const resumeRes = await pool.control({ action: 'resume' })
    assert.equal(resumeRes.ok, true)
    assert.ok(resumeRes.receipts.some((r) => r.state === 'control-applied'))

    /* Wait for idle scale-down to reap idle slot cleanly down to minSessions: 0 */
    await new Promise((r) => setTimeout(r, 110))
    assert.equal(pool.getMetrics().activeSlots, 0)

    /* Stop drains to quiescent */
    const stopRes = await pool.control({ action: 'stop' })
    assert.equal(stopRes.ok, true)
    assert.ok(stopRes.receipts.some((r) => r.state === 'quiescent'))
  } finally {
    await pool.dispose()
    assert.equal(pool.getMetrics().activeSlots, 0)
    assert.equal(pool.getMetrics().disposed, true)
  }
})

test('SSP-10: CliStdioAdapter real local subprocess spawn -> send -> hot-swap -> cancelAndDrain end-to-end', async () => {
  /* Inline zero-dependency Node JSON-Lines echo worker script */
    const workerScript = [
    'const readline = require("node:readline");',
    'let tokens = 0;',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.type === "send") {',
    '    tokens += 1200;',
    '    process.stdout.write(JSON.stringify({ type: "result", id: msg.id, ok: true, output: `pid=${process.pid}:${msg.prompt}`, tokenUsage: tokens, verifiedFacts: [`fact:${msg.taskId}`], cursor: `cur:${msg.taskId}` }) + "\\n");',
    '  } else if (msg.type === "inspect") {',
    '    process.stdout.write(JSON.stringify({ type: "inspect", id: msg.id, contextTokens: tokens, alive: true, healthy: true }) + "\\n");',
    '  } else if (msg.type === "cancel") {',
    '    process.stdout.write(JSON.stringify({ type: "cancelled", id: msg.id, ok: true }) + "\\n");',
    '  }',
    '});',
  ].join('\n')

  const adapter = createCliStdioAdapter({
    command: process.execPath,
    args: ['-e', workerScript],
    turnTimeoutMs: 5_000,
  })
  const pool = createSwappableSessionPool({
    poolId: 'pool-ssp10-cli',
    adapter,
    minSessions: 1,
    maxSessions: 2,
    providers: [{ provider: 'local-cli', model: 'stdio-worker', tier: 'standard' }],
  })
  try {
    const r1 = await pool.submit({ taskId: 'cli-1', partitionKey: 'proc-1', prompt: 'hello-cli' })
    assert.equal(r1.ok, true)
    assert.ok(String(r1.output).includes('hello-cli'))
    assert.ok(pool.getPartitionState('proc-1')?.verifiedFacts.includes('fact:cli-1'))
    assert.equal(pool.getPartitionState('proc-1')?.cursor, 'cur:cli-1')
    const pid1 = String(r1.output).match(/pid=(\d+):/)?.[1]
    assert.ok(pid1, 'first CLI worker must report its real OS pid')

    /* Hot-swap spawns a brand new subprocess and drains/closes the previous subprocess */
    const swap = await pool.control({ action: 'hot-swap', partitionKey: 'proc-1', reason: 'manual' })
    assert.equal(swap.ok, true)
    assert.ok(swap.receipts.some((r) => r.state === 'quiescent'))

    const r2 = await pool.submit({ taskId: 'cli-2', partitionKey: 'proc-1', prompt: 'after-swap' })
    assert.equal(r2.ok, true)
    assert.ok(String(r2.output).includes('after-swap'))
    const pid2 = String(r2.output).match(/pid=(\d+):/)?.[1]
    assert.ok(pid2 && pid2 !== pid1, `expected new subprocess PID after hot-swap, got ${pid1} vs ${pid2}`)
  } finally {
    await pool.dispose()
    assert.equal(adapter.getLiveProcessCount(), 0, 'all CLI subprocesses must exit cleanly on dispose')
  }
})

test('SSP-11 (Audit regression): concurrent maxSessions cap, control(stop) waiter unblock, warmStandby adoption, and submit cursor secret guard', async () => {
  /* 1. Concurrent submits > maxSessions MUST NEVER exceed maxSessions live slots simultaneously */
  let spawnCalls = 0
  const adapterCap = createMockSessionAdapter({
    defaultDelayMs: 35,
    onSpawn: () => {
      spawnCalls += 1
    },
  })
  const poolCap = createSwappableSessionPool({
    poolId: 'pool-ssp11-cap',
    adapter: adapterCap,
    minSessions: 0,
    maxSessions: 2,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    /* Secret in cursor/commitmentId MUST be mechanically rejected at submit() */
    const secCur = await poolCap.submit({
      taskId: 'sec-cur',
      partitionKey: 'p-sec',
      prompt: 'hi',
      cursor: 'token=sk-1234567890abcdefghij1234',
    })
    assert.equal(secCur.ok, false)
    assert.equal(secCur.code, 'secret-prohibited')

    const p1 = poolCap.submit({ taskId: 'cap-1', partitionKey: 'pk-1', prompt: 'work 1' })
    const p2 = poolCap.submit({ taskId: 'cap-2', partitionKey: 'pk-2', prompt: 'work 2' })
    const p3 = poolCap.submit({ taskId: 'cap-3', partitionKey: 'pk-3', prompt: 'work 3' })
    /* Immediately stop while pk-3 is queued waiting for slot capacity -> MUST NOT deadlock! */
    await new Promise((r) => setTimeout(r, 8))
    assert.ok(poolCap.getMetrics().activeSlots <= 2, 'activeSlots must never exceed maxSessions=2')
    const stopRes = await poolCap.control({ action: 'stop' })
    assert.equal(stopRes.ok, true)
    assert.ok(stopRes.receipts.some((r) => r.state === 'quiescent'))
    const settled = await Promise.all([p1, p2, p3])
    assert.equal(settled.length, 3)
    assert.equal(poolCap.getMetrics().activeSlots, 0)
  } finally {
    await poolCap.dispose()
  }

  /* 2. warmStandby pre-spawned slot is genuinely adopted on first submit without extra spawn */
  let standbySpawns = 0
  const adapterSb = createMockSessionAdapter({
    defaultDelayMs: 2,
    onSpawn: () => {
      standbySpawns += 1
    },
  })
  const poolSb = createSwappableSessionPool({
    poolId: 'pool-ssp11-standby',
    adapter: adapterSb,
    minSessions: 1,
    maxSessions: 2,
    warmStandby: true,
    providers: [{ provider: 'p-main', model: 'm-1', tier: 'standard' }],
  })
  try {
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(poolSb.getMetrics().standbySlots, 1)
    const r = await poolSb.submit({ taskId: 'sb-1', partitionKey: 'pk-sb', prompt: 'use standby' })
    assert.equal(r.ok, true)
    assert.equal(standbySpawns, 1, 'first submit must adopt the warm standby slot instead of spawning a second session')
    assert.equal(poolSb.getMetrics().standbySlots, 0)
  } finally {
    await poolSb.dispose()
  }
})
