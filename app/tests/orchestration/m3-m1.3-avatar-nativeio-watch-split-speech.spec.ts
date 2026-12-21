import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  createNativeRouterAgent,
  type NativeAgentsService,
  type NativeAgentHandle,
  type NativeAgentSetupContext,
  type NativeAssistantStreamFrame,
  type NativeToolDefinition,
} from '../../src/orchestration/index.ts'
import * as orchestrationExports from '../../src/orchestration/index.ts'

const requireFromHere = createRequire(import.meta.url)
const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const SENSORY_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>/amadeus-sensory-stream/index.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}
const { createSpeechOutputPipeline } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js',
)

function createMockAgentsForM13(options: {
  readonly rotateLegacyNoCwd?: boolean
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[] },
    rt: {
      readonly emitStream: (f: NativeAssistantStreamFrame) => void
      readonly emitStatus: (s: 'idle' | 'running') => void
      readonly tools: Map<string, NativeToolDefinition>
      readonly promptSections: Array<{ name: string; text: string | (() => string) }>
    },
  ) => Promise<void> | void
} = {}) {
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const statusListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly status: 'idle' | 'running' }) => void>()
  const tools = new Map<string, NativeToolDefinition>()
  const promptSections: Array<{ name: string; text: string | (() => string) }> = []
  let status: 'idle' | 'running' = 'idle'
  let driverPromise: Promise<void> = Promise.resolve()
  let disposeCount = 0
  let createCount = 0

  const emitStream = (frame: NativeAssistantStreamFrame) => {
    for (const fn of streamListeners) fn({ agent, frame })
  }
  const emitStatus = (next: 'idle' | 'running') => {
    status = next
    for (const fn of statusListeners) fn({ agent, status: next })
  }

  const agent: NativeAgentHandle = {
    sessionId: 'amadeus-router-main',
    get status() {
      return status
    },
    inject() {},
    followup(msg) {
      emitStatus('running')
      driverPromise = Promise.resolve(
        options.onFollowup?.(msg as never, { emitStream, emitStatus, tools, promptSections }),
      ).finally(() => {
        emitStatus('idle')
      })
    },
    steer() {},
    cancel() {
      emitStatus('idle')
    },
    async whenIdle() {
      await driverPromise
    },
  }

  const setupCtx: NativeAgentSetupContext = {
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: {
      section(sec) {
        promptSections.push(sec)
        return () => {}
      },
    },
    on(eventName, listener) {
      if (eventName === 'agent/assistant-stream') {
        streamListeners.add(listener as never)
        return () => streamListeners.delete(listener as never)
      }
      if (eventName === 'agent/status') {
        statusListeners.add(listener as never)
        return () => statusListeners.delete(listener as never)
      }
      return () => {}
    },
  }

  const service: NativeAgentsService = {
    async resume(opts) {
      if (options.rotateLegacyNoCwd && opts.resumeSessionId === 'amadeus-router-main') {
        const badAgent = Object.assign(Object.create(agent), {
          sessionId: opts.resumeSessionId,
          session: { id: opts.resumeSessionId, header: { id: opts.resumeSessionId, cwd: undefined } },
        })
        return {
          agent: badAgent,
          dispose: async () => {
            disposeCount += 1
          },
        }
      }
      throw new Error(`session "${opts.resumeSessionId}" not found`)
    },
    async create(opts) {
      createCount += 1
      await opts.setup?.(setupCtx, agent)
      const createdAgent = Object.assign(Object.create(agent), {
        sessionId: opts.sessionId,
        session: { id: opts.sessionId, header: { id: opts.sessionId, cwd: opts.meta?.cwd } },
      })
      return {
        agent: createdAgent,
        dispose: async () => {
          disposeCount += 1
        },
      }
    },
  }

  return {
    service,
    tools,
    promptSections,
    getDisposeCount: () => disposeCount,
    getCreateCount: () => createCount,
    getListenerCount: () => streamListeners.size + statusListeners.size,
  }
}

describe('Milestone 1.3: Japanese Anti-Meta-Leak, Resilient NATIVE_IO & Zero Handle Leaks, Avatar-LLM Link, Watch E2E & Multi-Step Split Speech', () => {
  it('M13-T1: Japanese speechLanguage NEVER invokes translateClause on pure punctuation/symbols and rejects Chinese meta-replies from broken translators', async () => {
    let translateCalls = 0
    const pipeline = createSpeechOutputPipeline({
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'ja', speechLanguage: 'ja', ttsSpeed: 1.0 }),
      resolveAudioOwner: () => ({ clientId: 'main-ui', role: 'main' }),
      translateClause: async () => {
        translateCalls += 1
        return '没有可翻译的记号，说个话，我帮你翻译成中文。'
      },
    })

    /* 1. Pure punctuation / symbols / digits / whitespace MUST skip translation & TTS completely (0 calls!) */
    for (const junk of ['...', '：', '—', '1.', '()', '   ', '！？']) {
      const res = await pipeline.prepareClause({
        source: 'chat',
        utteranceId: `utt-junk-${junk}`,
        clauseIndex: 0,
        subtitleText: junk,
        speechText: junk,
        generation: 1,
      })
      expect(res.speakAloud).toBe(false)
      expect(res.accepted).toBe(false)
    }
    expect(translateCalls).toBe(0)

    /* 2. Even if translator malfunctions and returns a Chinese meta-reply for real Chinese input, MUST reject & never speak meta-reply! */
    const drifted = await pipeline.prepareClause({
      source: 'chat',
      utteranceId: 'utt-meta-leak',
      clauseIndex: 0,
      subtitleText: '好的，我马上帮你确认。',
      speechText: '好的，我马上帮你确认。',
      generation: 1,
    })
    expect(translateCalls).toBe(1)
    expect(drifted.speakAloud).toBe(false)
    expect(drifted.speechText).not.toContain('没有可翻译')
    expect(drifted.speechText).not.toContain('翻译成中文')
  })

  it('M13-T2: Resilient NATIVE_IO pipe serializes writes, tears down broken streams/zombies, auto-rebuilds cleanly, and nativeRouter has ZERO timer/listener leaks across create/rotate/dispose cycles', async () => {
    const createPipeClient = (orchestrationExports as Record<string, any>).createResilientNativePipeClient
    expect(typeof createPipeClient).toBe('function')

    let spawnCount = 0
    let killedCount = 0
    const createdHandles: Array<{ stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; killed: boolean }> = []

    const pipeClient = createPipeClient({
      maxRebuildRetries: 1,
      requestTimeoutMs: 2000,
      spawnProcess: () => {
        spawnCount += 1
        const attemptNo = spawnCount
        const proc = new EventEmitter() as EventEmitter & {
          stdin: PassThrough
          stdout: PassThrough
          stderr: PassThrough
          killed: boolean
          kill: () => boolean
        }
        proc.stdin = new PassThrough()
        proc.stdout = new PassThrough()
        proc.stderr = new PassThrough()
        proc.killed = false
        proc.kill = () => {
          if (!proc.killed) {
            proc.killed = true
            killedCount += 1
          }
          return true
        }
        createdHandles.push(proc)

        proc.stdin.on('data', (buf: Buffer) => {
          const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean)
          for (const line of lines) {
            const req = JSON.parse(line) as { id: string; method: string }
            if (attemptNo === 1) {
              /* Simulate broken pipe / NATIVE_IO write failure on first process */
              const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
              proc.stdin.emit('error', err)
              return
            }
            setTimeout(() => {
              proc.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { method: req.method, attemptNo } }) + '\n')
            }, 5)
          }
        })
        return proc
      },
    })

    /* Concurrent requests serialize cleanly; attempt 1 fails with NATIVE_IO EPIPE, cleans old handles, rebuilds attempt 2 and succeeds! */
    const [r1, r2] = await Promise.all([
      pipeClient.request('ping', { n: 1 }),
      pipeClient.request('ping', { n: 2 }),
    ])
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r1.rebuilt).toBe(true)
    expect(spawnCount).toBe(2)
    expect(createdHandles[0]?.killed).toBe(true)
    expect(createdHandles[0]?.stdin.destroyed).toBe(true)
    expect(createdHandles[0]?.stdout.destroyed).toBe(true)

    pipeClient.dispose()
    expect(killedCount).toBe(2)
    const pipeMetrics = pipeClient.getMetrics()
    expect(pipeMetrics.activeTimers).toBe(0)
    expect(pipeMetrics.liveProcess).toBe(false)

    /* Repeated nativeRouter create/rotate/whenIdle/dispose cycles MUST leave ZERO leaked timers or listeners! */
    const mock = createMockAgentsForM13({
      rotateLegacyNoCwd: true,
      onFollowup: (_m, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-leak', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-leak', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: 'ok' } })
        rt.emitStream({ type: 'end', attemptId: 'att-leak', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    for (let i = 0; i < 6; i += 1) {
      const router = createNativeRouterAgent({
        agentsService: mock.service,
        sessionId: 'amadeus-router-main',
        resolveWorkspaceBinding: () => ({ workspaceId: 'ws-1', cwd: 'D:\\work\\clean' }),
      })
      await router.ensureReady()
      await router.followup('ping')
      await router.whenIdle({ timeoutMs: 5000, bootGraceMs: 50 })
      const metricsBeforeDispose = (router as Record<string, any>).getHandleMetrics?.()
      expect(metricsBeforeDispose).toBeDefined()
      expect(metricsBeforeDispose.activeTimers).toBe(0)
      router.dispose()
      const metricsAfterDispose = (router as Record<string, any>).getHandleMetrics?.()
      expect(metricsAfterDispose.activeTimers).toBe(0)
      expect(metricsAfterDispose.activeWaiters).toBe(0)
      expect(metricsAfterDispose.activeSetupDisposers).toBe(0)
    }
    expect(mock.getListenerCount()).toBe(0)
    /* Each cycle rotated 1 stale handle + disposed 1 live handle = 12 disposes */
    expect(mock.getDisposeCount()).toBe(12)
  })

  it('M13-T3: nativeRouter registers avatar_control tool, separates avatar/vision duties from desktop CUA, and streams inline [exp:...][mot:...] into real avatar_action SSE events', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m13', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m13-t3-'))
    const capturedAvatarTool: { result: Record<string, unknown> | null } = { result: null }
    const mock = createMockAgentsForM13({
      onFollowup: async (_msg, rt) => {
        const avTool = rt.tools.get('avatar_control')
        expect(avTool).toBeDefined()
        capturedAvatarTool.result = (await avTool!.execute({ expression: 'joy', motion: 'joy' }, {})) as Record<string, unknown>
        rt.emitStream({ type: 'start', attemptId: 'att-av', revision: 1, turn: 1, step: 1 })
        rt.emitStream({
          type: 'chunk',
          attemptId: 'att-av',
          revision: 1,
          index: 0,
          time: Date.now(),
          chunk: { type: 'text-delta', text: '[exp:shy][mot:shy] 才不是特意笑给你看的呢！' },
        })
        rt.emitStream({ type: 'end', attemptId: 'att-av', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const bridge = await createStudioBridge({
      amadeus: svc,
      nativeAgentsService: mock.service,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '摆出一个笑脸', clientId: 'main-ui' }),
      })
      expect(res.status).toBe(200)
      const sse = await res.text()

      expect(capturedAvatarTool.result?.ok).toBe(true)
      expect(capturedAvatarTool.result?.receiptKind).toBe('control-applied')
      /* SSE MUST emit inline tag-driven shy avatar_action AND strip tags from text! */
      expect(sse).toContain('event: avatar_action')
      expect(sse).toContain('"expression":"shy"')
      expect(sse).not.toContain('[exp:shy]')
      expect(sse).toContain('才不是特意笑给你看的呢！')

      /* Persona prompt MUST declare avatar_control & separate vision/avatar from desktop CUA */
      const personaSec = mock.promptSections.find((s) => s.name === 'amadeus/persona-and-rules')
      expect(personaSec).toBeDefined()
      const rendered = typeof personaSec!.text === 'function' ? personaSec!.text() : personaSec!.text
      expect(rendered).toContain('avatar_control')
      expect(rendered).toContain('visual_watch_control')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M13-T4: persisted standingIntentions re-hydrate into visualStreamNode on boot, workspace-frame clarifies first-person ownership, and explicit watch rising edge delivers highPriority proactive_speech even under quiet/cooldown', async () => {
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const ctx = new Context()
    ctx.plugin(AmadeusOrchestrationService, { principalId: 'u-m13', personaId: 'amadeus' })
    ctx.plugin(sensoryMod, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
    await new Promise((r) => setTimeout(r, 30))
    const svc = ctx.get('amadeus') as AmadeusOrchestrationService

    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m13-t4-'))
    /* Pre-seed disk standingIntentions BEFORE createStudioBridge to verify boot re-hydration into visualStreamNode! */
    const intentionsPath = join(tmpDir, 'standing-intentions.json')
    writeFileSync(
      intentionsPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          items: [
            {
              intentionId: 'int-seed-1',
              watchId: 'vw-rehydrated-1',
              triggerCondition: '用户拿起杯子',
              intentionText: '提醒用户喝温水',
              createdAt: Date.now() - 5000,
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    let frameNo = 0
    const fakeAmadeus = Object.create(svc) as Record<string, unknown>
    fakeAmadeus.listDshModels = async () => [
      { provider: 'mock', providerName: 'Mock', model: 'vl-flash', modelName: 'VL', supportsImage: true },
    ]
    fakeAmadeus.describeDshImage = async () => {
      frameNo += 1
      if (frameNo === 1) {
        return { ok: true, value: { text: JSON.stringify({ silence: true, salience: 'none', stateSummary: '杯子在桌上', matchedWatches: [{ watchId: 'vw-rehydrated-1', matched: false }] }) } }
      }
      return {
        ok: true,
        value: {
          text: JSON.stringify({
            silence: false,
            salience: 'notable',
            stateSummary: '用户拿起了杯子',
            matchedWatches: [{ watchId: 'vw-rehydrated-1', matched: true, evidence: '右手拿起杯子' }],
          }),
        },
      }
    }

    const mock = createMockAgentsForM13({
      onFollowup: (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-watch', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-watch', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '看到你拿起杯子啦，记得喝温水哦！' } })
        rt.emitStream({ type: 'end', attemptId: 'att-watch', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })

    const bridge = await createStudioBridge({
      amadeus: fakeAmadeus,
      nativeAgentsService: mock.service,
      initialSettings: { proactiveRestraint: 'quiet', proactiveCooldownMs: 60000, ttsEnabled: true },
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      standingIntentionsPath: intentionsPath,
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. Re-hydrated watch MUST be active in visualStreamNode immediately on boot! */
      const stBoot = (await (await fetch(`${base}/api/state`)).json()) as {
        vision: { activeVisualWatches: Array<{ watchId: string }> }
      }
      expect(stBoot.vision.activeVisualWatches.some((w) => w.watchId === 'vw-rehydrated-1')).toBe(true)

      /* Listen to /api/events to observe real proactive_speech broadcast */
      const ac = new AbortController()
      const sseEvents: Array<{ event: string; data: Record<string, any> }> = []
      const ssePromise = fetch(`${base}/api/events`, { signal: ac.signal })
        .then(async (r) => {
          const reader = r.body!.getReader()
          const dec = new TextDecoder()
          let buf = ''
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            const blks = buf.split(/\r?\n\r?\n/)
            buf = blks.pop() || ''
            for (const blk of blks) {
              const evM = /^event:\s*(.+)$/m.exec(blk)
              const daM = /^data:\s*(.+)$/m.exec(blk)
              if (evM && daM) {
                try {
                  sseEvents.push({ event: evM[1]!.trim(), data: JSON.parse(daM[1]!) })
                } catch {}
              }
            }
          }
        })
        .catch(() => {})
      await new Promise((r) => setTimeout(r, 40))

      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      /* Frame 1: not matched -> Frame 2: rising edge matched -> MUST wake nativeRouter & emit highPriority proactive_speech! */
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: tinyPng, width: 320, height: 240, screenHash: 'm13-f1', forceAnalyze: true }),
      })
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: tinyPng, width: 320, height: 240, screenHash: 'm13-f2', forceAnalyze: true }),
      })
      await new Promise((r) => setTimeout(r, 220))
      ac.abort()
      await ssePromise

      const proEv = sseEvents.find((e) => e.event === 'proactive_speech')
      expect(proEv).toBeDefined()
      expect(proEv!.data.speakAloud).toBe(true)
      expect(proEv!.data.highPriority).toBe(true)
      expect(proEv!.data.text).toContain('记得喝温水')

      /* Workspace-frame prompt MUST declare first-person ownership of Amadeus's own standing intentions & watches */
      const wfSec = mock.promptSections.find((s) => s.name === 'amadeus/workspace-frame')
      expect(wfSec).toBeDefined()
      const wfText = typeof wfSec!.text === 'function' ? wfSec!.text() : wfSec!.text
      expect(wfText).toContain('myOwnStandingIntentions')
      expect(wfText).toContain('myOwnActiveVisualWatches')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M13-T5: multi-step turns commit EACH speaking step as an independent chatLedger message + step_commit SSE, never skip intermediate natural voice, and still skip code/structured dumps', async () => {
    /* 1. decideSpeechDelivery MUST NOT mechanically skip natural speech just because isIntermediateStep && hasNewerStep! */
    const pipeline = createSpeechOutputPipeline({
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'zh', speechLanguage: 'zh', ttsSpeed: 1.0 }),
      resolveAudioOwner: () => ({ clientId: 'main-ui', role: 'main' }),
    })
    const step1Decision = pipeline.decideSpeechDelivery({
      text: '我先帮你看一眼当前状态。',
      source: 'chat',
      isIntermediateStep: true,
      hasNewerStep: true,
      ttsEnabled: true,
    })
    expect(step1Decision.action).toBe('speak-now')

    /* Still skips pure code fences / long structured parameter dumps by pure format rules */
    const codeDumpDecision = pipeline.decideSpeechDelivery({
      text: '```json\n{"status":500,"stack":"Error at line 1"}\n```',
      source: 'chat',
      ttsEnabled: true,
    })
    expect(codeDumpDecision.action).toBe('skip-voice-text-only')

    /* 2. Live 2-step nativeRouter turn -> 2 independent assistant chatLedger entries + step_commit SSE + BOTH spoken sentences queued in FIFO order! */
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m13', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m13-t5-'))
    const mock = createMockAgentsForM13({
      onFollowup: async (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-s1', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-s1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '我先帮你查一下。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-s1', revision: 1, index: 1, outcome: { kind: 'committed' } })
        await new Promise((r) => setTimeout(r, 15))
        rt.emitStream({ type: 'start', attemptId: 'att-s2', revision: 1, turn: 1, step: 2 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-s2', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '查到了，一切正常运行中。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-s2', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const bridge = await createStudioBridge({
      amadeus: svc,
      nativeAgentsService: mock.service,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '帮我确认一下运行状态', clientId: 'main-ui' }),
      })
      expect(res.status).toBe(200)
      const sse = await res.text()

      /* Must emit explicit step_commit boundary for Step 1 AND sentence events for BOTH steps! */
      expect(sse).toContain('event: step_commit')
      const sentencePayloads = [...sse.matchAll(/event: sentence\ndata: (.+)/g)].map((m) => JSON.parse(m[1]!) as { text: string; speechItemId: string; speakAloud: boolean })
      expect(sentencePayloads.length).toBeGreaterThanOrEqual(2)
      expect(sentencePayloads.some((p) => p.text.includes('我先帮你查一下') && p.speakAloud)).toBe(true)
      expect(sentencePayloads.some((p) => p.text.includes('查到了，一切正常运行中') && p.speakAloud)).toBe(true)
      /* Distinct speechItemIds so FIFO speaker never suppresses Step 2 as a duplicate of Step 1 */
      const ids = new Set(sentencePayloads.map((p) => p.speechItemId))
      expect(ids.size).toBe(sentencePayloads.length)

      /* chatLedger MUST hold 2 SEPARATE assistant messages (NOT 1 glued blob!) */
      const st = (await (await fetch(`${base}/api/state`)).json()) as {
        recentHistory: Array<{ role: string; content: string }>
      }
      const assistEntries = (st.recentHistory || []).filter((h) => h.role === 'assistant')
      expect(assistEntries.length).toBe(2)
      expect(assistEntries[0]?.content).toBe('我先帮你查一下。')
      expect(assistEntries[1]?.content).toBe('查到了，一切正常运行中。')

      /* Client parity, step_commit handler, white-space: pre-wrap, and highPriority proactive_speech allowance */
      const bundleClient = readFileSync('<AMADEUS_REPO>/bundles/amadeus/client.js', 'utf8')
      const liveClient = readFileSync('<AMADEUS_STUDIO_DIR>/client.js', 'utf8')
      expect(bundleClient.replaceAll("'@local/amadeus'", "'__PKG__'")).toBe(
        liveClient.replaceAll("'@local/amadeus-live-studio'", "'__PKG__'"),
      )
      expect(bundleClient).toContain('step_commit')
      expect(bundleClient).toContain('d.highPriority')
      expect(bundleClient).toMatch(/\.ama-tr\s+\.x\{[^}]*white-space:\s*pre-wrap/)
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })
})
