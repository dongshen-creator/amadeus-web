import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  createEventPipeline,
  createRuntimeWatchdog,
  createNativeRouterAgent,
  createStandingIntentionStore,
  type NativeAgentsService,
  type NativeAgentHandle,
  type NativeAgentSetupContext,
  type NativeToolDefinition,
  type NativePromptSection,
  type NativeAssistantStreamFrame,
} from '../../src/orchestration/index.ts'

const requireFromHere = createRequire(import.meta.url)
const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}
const { createSpeechOutputPipeline } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js',
)

function createMockAgentsService(options: {
  readonly existingSessionIds?: readonly string[]
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[]; readonly source?: Record<string, unknown> },
    ctx: {
      readonly tools: Map<string, NativeToolDefinition>
      readonly emitStream: (frame: NativeAssistantStreamFrame) => void
      readonly setStatus: (s: 'idle' | 'running') => void
    },
  ) => Promise<void> | void
  readonly onSteer?: (msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[] }) => void
} = {}) {
  const existing = new Set(options.existingSessionIds ?? [])
  const tools = new Map<string, NativeToolDefinition>()
  const sections: NativePromptSection[] = []
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const calls = {
    create: 0,
    resume: 0,
    inject: [] as unknown[],
    followup: [] as unknown[],
    steer: [] as unknown[],
    cancel: [] as unknown[],
    setupSawDriverCall: false,
  }
  let status: 'idle' | 'running' = 'idle'
  let activeFollowupPromise: Promise<void> = Promise.resolve()
  let insideSetup = false

  const emitStream = (frame: NativeAssistantStreamFrame) => {
    for (const fn of streamListeners) fn({ agent: handle, frame })
  }

  const handle: NativeAgentHandle = {
    sessionId: 'amadeus-router-main',
    get status() {
      return status
    },
    inject(msg) {
      if (insideSetup) calls.setupSawDriverCall = true
      calls.inject.push(msg)
    },
    followup(msg) {
      if (insideSetup) calls.setupSawDriverCall = true
      calls.followup.push(msg)
      status = 'running'
      activeFollowupPromise = Promise.resolve(
        options.onFollowup?.(msg as never, {
          tools,
          emitStream,
          setStatus: (s) => {
            status = s
          },
        }),
      ).finally(() => {
        status = 'idle'
      })
    },
    steer(msg) {
      if (insideSetup) calls.setupSawDriverCall = true
      calls.steer.push(msg)
      options.onSteer?.(msg as never)
    },
    cancel(cause, opts) {
      calls.cancel.push({ cause, opts })
      status = 'idle'
    },
    async whenIdle() {
      await activeFollowupPromise
    },
  }

  const setupCtx: NativeAgentSetupContext = {
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => {
          tools.delete(def.name)
        }
      },
    },
    systemPrompt: {
      section(sec) {
        sections.push(sec)
        return () => {
          const idx = sections.indexOf(sec)
          if (idx >= 0) sections.splice(idx, 1)
        }
      },
    },
    on(eventName, listener) {
      if (eventName === 'agent/assistant-stream') {
        streamListeners.add(listener as never)
        return () => {
          streamListeners.delete(listener as never)
        }
      }
      return () => {}
    },
  }

  const service: NativeAgentsService = {
    async resume(opts) {
      calls.resume += 1
      if (!existing.has(opts.resumeSessionId)) {
        throw new Error(`session not found: ${opts.resumeSessionId}`)
      }
      insideSetup = true
      try {
        await opts.setup?.(setupCtx, handle)
      } finally {
        insideSetup = false
      }
      return { agent: handle, dispose: async () => {} }
    },
    async create(opts) {
      calls.create += 1
      existing.add(opts.sessionId)
      insideSetup = true
      try {
        await opts.setup?.(setupCtx, handle)
      } finally {
        insideSetup = false
      }
      return { agent: handle, dispose: async () => {} }
    },
  }

  return { service, handle, tools, sections, calls, emitStream }
}

describe('Milestone 1: Native Persistent Router, Cursor EventPipeline & Backend Watchdog', () => {
  it('M1-T1: monotonic seq EventPipeline replay/cursor-gap + studio-bridge requestTimeout=0, SSE id/heartbeat, client resume & zero timer leak', async () => {
    const pipeline = createEventPipeline({ maxEvents: 4 })
    const e1 = pipeline.publish('state', { rev: 1 })
    const e2 = pipeline.publish('chat_sync', { rev: 2 })
    const e3 = pipeline.publish('proactive_speech', { rev: 3 })
    expect([e1.seq, e2.seq, e3.seq]).toEqual([1, 2, 3])

    const replayInWindow = pipeline.replaySince(1)
    expect(replayInWindow.cursorGap).toBe(false)
    expect(replayInWindow.events.map((e) => e.seq)).toEqual([2, 3])

    pipeline.publish('state', { rev: 4 })
    pipeline.publish('state', { rev: 5 })
    pipeline.publish('state', { rev: 6 })
    /* Ring buffer holds 3..6; requesting sinceSeq=1 must report cursorGap=true */
    const gap = pipeline.replaySince(1)
    expect(gap.cursorGap).toBe(true)
    expect(gap.earliestSeq).toBe(3)
    expect(gap.latestSeq).toBe(6)
    expect(gap.events).toEqual([])
    pipeline.dispose()

    /* Verify real studio-bridge HTTP server disables Node 24 5-min requestTimeout, emits id:<seq> + replay/cursor_gap + heartbeat, and cleans up on close */
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m1', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m1-t1-'))
    const bridge = await createStudioBridge({
      amadeus: svc,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      sseHeartbeatMs: 60,
      eventPipelineMaxEvents: 4,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      expect(bridge.getServerTimeouts?.()).toEqual({ requestTimeout: 0, timeout: 0 })

      /* Publish events via core event pipeline / bridge state */
      const abort1 = new AbortController()
      const res1 = await fetch(`${base}/api/events`, { signal: abort1.signal })
      expect(res1.status).toBe(200)
      const reader = res1.body!.getReader()
      const decoder = new TextDecoder()
      let raw1 = ''
      const deadline = Date.now() + 1500
      while (Date.now() < deadline && (!raw1.includes('id:') || !raw1.includes(': heartbeat'))) {
        const chunk = await reader.read()
        if (chunk.done) break
        raw1 += decoder.decode(chunk.value, { stream: true })
      }
      abort1.abort()
      expect(raw1).toContain('id: ')
      expect(raw1).toContain('event: state')
      expect(raw1).toContain(': heartbeat')

      /* Force cursor gap by publishing more than maxEvents=4 events, then reconnect with sinceSeq=1 */
      for (let i = 0; i < 6; i += 1) {
        svc.publishEvent('state', { ping: i })
      }
      const abort2 = new AbortController()
      const res2 = await fetch(`${base}/api/events?sinceSeq=1`, { signal: abort2.signal })
      const reader2 = res2.body!.getReader()
      let raw2 = ''
      const deadline2 = Date.now() + 1500
      while (Date.now() < deadline2 && !raw2.includes('event: cursor_gap')) {
        const chunk = await reader2.read()
        if (chunk.done) break
        raw2 += decoder.decode(chunk.value, { stream: true })
      }
      abort2.abort()
      expect(raw2).toContain('event: cursor_gap')
      expect(raw2).toContain('event: state')

      /* Verify both synced client.js copies carry thin EventSource lastEventSeq resume, cursor_gap & visibilitychange recovery */
      const bundleClient = readFileSync('<AMADEUS_REPO>/bundles/amadeus/client.js', 'utf8')
      const liveClient = readFileSync('<AMADEUS_STUDIO_DIR>/client.js', 'utf8')
      for (const src of [bundleClient, liveClient]) {
        expect(src).toContain('lastEventSeq')
        expect(src).toContain('sinceSeq=')
        expect(src).toContain('cursor_gap')
        expect(src).toContain('visibilitychange')
      }
      expect(bundleClient.replaceAll("'@local/amadeus'", "'__PKG__'")).toBe(
        liveClient.replaceAll("'@local/amadeus-live-studio'", "'__PKG__'"),
      )
    } finally {
      await bridge.close()
      expect(bridge.isHeartbeatActive?.()).toBe(false)
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M1-T2: RuntimeWatchdog detects stalled runtime, executes bounded self-heal, publishes watchdogHealth to GlobalWorkspace & leaks 0 timers on dispose', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m1', personaId: 'amadeus' })
    let stalled = true
    let recoveredCount = 0
    const healthEvents: unknown[] = []
    const wd = createRuntimeWatchdog({
      intervalMs: 40,
      onHealthChange: (h) => healthEvents.push(h),
    })

    wd.registerProbe({
      probeId: 'sensory-vision-capture',
      label: 'Vision Capture Loop',
      cooldownMs: 20,
      check: () => (stalled ? { healthy: false, reason: 'capture-lock-stale', staleMs: 18_500 } : { healthy: true, detail: 'ok' }),
      recover: async () => {
        recoveredCount += 1
        stalled = false
        return { ok: true, detail: 'cancelAndDrain + lock-reset' }
      },
    })

    const h1 = await wd.patrolOnce()
    expect(recoveredCount).toBe(1)
    expect(h1.recoveredTotal).toBe(1)
    expect(h1.probes[0]?.status).toBe('recovered')

    const h2 = await wd.patrolOnce()
    expect(h2.ok).toBe(true)
    expect(h2.probes[0]?.status).toBe('healthy')
    expect(healthEvents.length).toBeGreaterThanOrEqual(1)

    /* Verify core host service exposes watchdog health and projects to GlobalWorkspace */
    let lockStuck = true
    const disposeProbe = svc.registerWatchdogProbe({
      probeId: 'busy-lock-guard',
      label: 'Busy Lock Guard',
      cooldownMs: 10,
      check: () => (lockStuck ? { healthy: false, reason: 'isBusy-stuck' } : { healthy: true }),
      recover: () => {
        lockStuck = false
        return { ok: true, detail: 'reset-busy-flag' }
      },
    })
    const hostHealth = await svc.runWatchdogPatrol()
    expect(hostHealth.recoveredTotal).toBeGreaterThanOrEqual(1)
    expect(svc.getWatchdogHealth().probes.some((p) => p.probeId === 'busy-lock-guard')).toBe(true)
    const wsFrame = svc.workspace.snapshot()
    expect(wsFrame.situation.some((s) => String(s.provenance.summary || '').includes('watchdogHealth'))).toBe(true)

    wd.start(40)
    expect(wd.isTimerActive()).toBe(true)
    wd.dispose()
    expect(wd.isTimerActive()).toBe(false)
    disposeProbe()
    await ctx.fiber.dispose()
  })

  it('M1-T3: NativeRouterAgent setup() pure composition registers strong-schema tools, inject() 0 wakeup for routine vision, followup() wakes & runs tools for rising edges', async () => {
    /* 1. Honest nativeRouterAvailable=false when host lacks ctx.agents */
    const unavailableRouter = createNativeRouterAgent({ agentsService: null })
    expect(unavailableRouter.isAvailable()).toBe(false)
    const unavailRes = await unavailableRouter.ensureReady()
    expect(unavailRes.ok).toBe(false)
    expect(unavailRes.nativeRouterAvailable).toBe(false)

    /* 2. Full DSH 0.2.3 mock ctx.agents verification */
    const executedToolCalls: Array<{ name: string; args: unknown }> = []
    const mock = createMockAgentsService({
      onFollowup: async (msg, runtime) => {
        const text = msg.content.map((b) => b.text || '').join('\n')
        if (text.includes('竖起大拇指')) {
          const dispatchTool = runtime.tools.get('worker_dispatch')
          expect(dispatchTool).toBeDefined()
          expect(typeof dispatchTool!.output.render).toBe('function')
          const out = await dispatchTool!.execute({ title: 'TH发帖', prompt: '在TH发“天啊”' }, { signal: new AbortController().signal })
          const rendered = dispatchTool!.output.render({}, out)
          expect(rendered[0]?.type).toBe('text')
        }
        runtime.emitStream({ type: 'start', attemptId: 'att-1', revision: 1, turn: 1, step: 1 })
        runtime.emitStream({ type: 'chunk', attemptId: 'att-1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '看到你竖大拇指了，我这就去办！' } })
        runtime.emitStream({ type: 'end', attemptId: 'att-1', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })

    const router = createNativeRouterAgent({
      agentsService: mock.service,
      sessionId: 'amadeus-router-main',
      agentPreset: 'amadeus-router',
      tools: [
        {
          name: 'visual_watch_control',
          description: 'Manage pure visual attention watch & standing intentions',
          parameters: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] },
          execute: (args) => {
            executedToolCalls.push({ name: 'visual_watch_control', args })
            return { ok: true }
          },
        },
        {
          name: 'worker_dispatch',
          description: 'Dispatch DSH worker session',
          parameters: { type: 'object', properties: { title: { type: 'string' }, prompt: { type: 'string' } }, required: ['prompt'] },
          execute: (args) => {
            executedToolCalls.push({ name: 'worker_dispatch', args })
            return { ok: true, sessionId: 'worker-sess-1' }
          },
        },
      ],
      promptSections: [
        { name: 'amadeus/persona', order: 10, text: 'You are Amadeus persistent router.' },
        { name: 'amadeus/workspace', order: 20, text: () => 'WorkspaceFrame rev=1' },
      ],
    })

    const ready = await router.ensureReady()
    expect(ready.ok).toBe(true)
    expect(ready.nativeRouterAvailable).toBe(true)
    expect(mock.calls.setupSawDriverCall).toBe(false)
    expect(mock.tools.has('visual_watch_control')).toBe(true)
    expect(mock.tools.has('worker_dispatch')).toBe(true)
    expect(mock.sections.length).toBe(2)

    /* Routine visual summary -> agent.inject() (0 wakeup!) */
    const inj = await router.inject('[视觉静默观察] 用户正坐在书桌前看屏幕', { kind: 'amadeus-perception', form: 'notice' })
    expect(inj.ok).toBe(true)
    expect(mock.calls.inject.length).toBe(1)
    expect(mock.calls.followup.length).toBe(0)

    /* Watch rising edge WITH standing intention -> agent.followup() wakes & runs tool */
    const f1 = await router.followup('[视觉感知事件] 命中视觉关注：用户竖起大拇指；命中前瞻承诺：上TH发“天啊”', { kind: 'amadeus-perception', form: 'wakeup' })
    expect(f1.ok).toBe(true)
    await router.whenIdle()
    expect(mock.calls.followup.length).toBe(1)
    expect(executedToolCalls.some((c) => c.name === 'worker_dispatch')).toBe(true)

    /* Watch rising edge WITHOUT standing intention -> still wakes via followup() */
    const f2 = await router.followup('[视觉感知事件] 命中视觉关注：用户举手示意（无附加前瞻承诺）', { kind: 'amadeus-perception', form: 'wakeup' })
    expect(f2.ok).toBe(true)
    await router.whenIdle()
    expect(mock.calls.followup.length).toBe(2)

    router.dispose()
  })

  it('M1-T4: agent/assistant-stream text-delta feeds unique SpeechOutputPipeline with zero double-play; barge-in calls cancel({kind:"user"}) / steer()', async () => {
    const pipeline = createSpeechOutputPipeline({
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'zh', speechLanguage: 'zh', ttsSpeed: 1.0 }),
      getAudioOwnerClientId: () => 'client-main',
      getGeneration: () => 1,
    })

    const emittedClauses: Array<{ speechItemId: string; text: string }> = []
    let buffer = ''
    let clauseIdx = 0
    const uttId = 'utt-m1-t4'

    const flushReadyClauses = async (force = false) => {
      const parts = buffer.split(/(?<=[。！？!?])/)
      const complete = force ? parts : parts.slice(0, -1)
      buffer = force ? '' : (parts[parts.length - 1] ?? '')
      for (const raw of complete) {
        const text = raw.trim()
        if (!text) continue
        const idx = clauseIdx++
        const prepared = await pipeline.prepareClause({
          source: 'chat',
          utteranceId: uttId,
          clauseIndex: idx,
          subtitleText: text,
          speechText: text,
          generation: 1,
        })
        if (prepared.accepted && !prepared.duplicate && prepared.speechItemId) {
          emittedClauses.push({ speechItemId: prepared.speechItemId, text: prepared.speechText })
        }
      }
    }

    const mock = createMockAgentsService({
      onFollowup: async (_msg, runtime) => {
        runtime.emitStream({ type: 'start', attemptId: 'att-4', revision: 1, turn: 1, step: 1 })
        runtime.emitStream({ type: 'chunk', attemptId: 'att-4', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '第一句已经准备好。' } })
        runtime.emitStream({ type: 'chunk', attemptId: 'att-4', revision: 1, index: 1, time: Date.now(), chunk: { type: 'text-delta', text: '第二句紧随其后！' } })
        runtime.emitStream({ type: 'end', attemptId: 'att-4', revision: 1, index: 2, outcome: { kind: 'committed' } })
      },
    })

    const router = createNativeRouterAgent({
      agentsService: mock.service,
      onTextDelta: (d) => {
        buffer += d.text
        void flushReadyClauses(false)
      },
      onStreamEnd: () => {
        void flushReadyClauses(true)
      },
    })

    await router.ensureReady()
    await router.followup('测试流式切句播报')
    await router.whenIdle()
    await new Promise((r) => setTimeout(r, 20))

    expect(emittedClauses.length).toBe(2)
    expect(emittedClauses[0]?.speechItemId).toBe(`${uttId}:0`)
    expect(emittedClauses[1]?.speechItemId).toBe(`${uttId}:1`)

    /* Zero double-play idempotency check on SpeechOutputPipeline */
    const firstLock = pipeline.checkSynthIdempotency({ speechItemId: `${uttId}:0`, triggerSource: 'clause' })
    expect(firstLock.duplicate).toBe(false)
    const dupLock = pipeline.checkSynthIdempotency({ speechItemId: `${uttId}:0`, triggerSource: 'done' })
    expect(dupLock.duplicate).toBe(true)
    expect(dupLock.reason).toBe('tts-synth-idempotent-lock')

    /* Full-duplex steer & barge-in cancel({ kind: 'user' }) */
    await router.steer('补充一下，用更简洁的说法')
    expect(mock.calls.steer.length).toBe(1)
    const cancelRes = router.cancel({ kind: 'user' })
    expect(cancelRes.ok).toBe(true)
    expect(cancelRes.cancelled).toBe(true)
    expect(mock.calls.cancel[0]).toEqual({ cause: { kind: 'user' }, opts: undefined })

    router.dispose()
  })

  it('M1-T5: EventPipeline JSONL & standingIntentions disk persistence survive restart; half-open socket errors auto-recover', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m1-t5-'))
    try {
      const eventFile = join(tmpDir, 'events.jsonl')
      const intentFile = join(tmpDir, 'standing-intentions.json')

      const p1 = createEventPipeline({ maxEvents: 20, filePath: eventFile })
      p1.publish('state', { step: 1 })
      p1.publish('proactive_speech', { step: 2 })
      p1.dispose()

      /* Re-open after simulated restart -> monotonic seq & replay preserved */
      const p2 = createEventPipeline({ maxEvents: 20, filePath: eventFile })
      expect(p2.latestSeq()).toBe(2)
      const replayed = p2.replaySince(1)
      expect(replayed.cursorGap).toBe(false)
      expect(replayed.events.length).toBe(1)
      expect(replayed.events[0]?.eventName).toBe('proactive_speech')
      const next = p2.publish('state', { step: 3 })
      expect(next.seq).toBe(3)
      p2.dispose()

      /* StandingIntentions disk persistence across restart */
      const s1 = createStandingIntentionStore({ filePath: intentFile })
      s1.upsert({ watchId: 'vw-1', triggerCondition: '用户竖起大拇指', intentionText: '夸一句真棒' })
      const s2 = createStandingIntentionStore({ filePath: intentFile })
      expect(s2.list().length).toBe(1)
      expect(s2.matchByWatchIds(['vw-1'])[0]?.intentionText).toBe('夸一句真棒')

      /* Half-open socket transient errors ('other side closed' / 'UND_ERR_SOCKET') auto-recover in studio-bridge */
      const ctx = new Context()
      const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m1', personaId: 'amadeus' })
      const bridge = await createStudioBridge({
        amadeus: svc,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'history.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        standingIntentionsPath: intentFile,
        retryBackoffMs: [10, 20],
      })
      try {
        expect(bridge.isTransientErrorText?.('fetch failed: other side closed (UND_ERR_SOCKET)')).toBe(true)
        let attempts = 0
        const recovered = await bridge.retryTransientOp?.('half-open-probe', async () => {
          attempts += 1
          if (attempts === 1) throw new Error('TypeError: fetch failed: other side closed')
          if (attempts === 2) throw new Error('UND_ERR_SOCKET')
          return { ok: true, recovered: true }
        })
        expect(attempts).toBe(3)
        expect(recovered).toEqual({ ok: true, recovered: true })
      } finally {
        await bridge.close()
        await ctx.fiber.dispose()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
