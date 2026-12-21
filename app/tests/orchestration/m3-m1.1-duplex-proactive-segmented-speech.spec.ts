import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
} from '../../src/orchestration/index.ts'

const requireFromHere = createRequire(import.meta.url)
const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const SENSORY_MOD_URL = pathToFileURL('<AMADEUS_STUDIO_ROOT>/amadeus-sensory-stream/index.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}
const { createSpeechOutputPipeline } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js',
)

function createAsyncDelayedAgentsMock(options: {
  readonly startupDelayMs?: number
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[]; readonly source?: Record<string, unknown> },
    runtime: {
      readonly emitStream: (frame: NativeAssistantStreamFrame) => void
      readonly emitStatus: (status: 'idle' | 'running') => void
    },
  ) => Promise<void> | void
} = {}) {
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const statusListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly status: 'idle' | 'running' }) => void>()
  const calls = {
    followup: [] as Array<{ readonly id: string; readonly text: string; readonly source: Record<string, unknown> }>,
    steer: [] as Array<{ readonly id: string; readonly text: string; readonly source: Record<string, unknown> }>,
    inject: [] as Array<{ readonly id: string; readonly text: string; readonly source: Record<string, unknown> }>,
    cancel: [] as unknown[],
  }
  let status: 'idle' | 'running' = 'idle'
  let driverPromise: Promise<void> = Promise.resolve()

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
    inject(msg) {
      calls.inject.push({ id: msg.id, text: msg.content.map((c) => c.text || '').join(''), source: msg.source })
    },
    followup(msg) {
      calls.followup.push({ id: msg.id, text: msg.content.map((c) => c.text || '').join(''), source: msg.source })
      /* Simulate real DSH AgentLoop async boot race: driver starts AFTER a microtask/timer delay! */
      const delayMs = options.startupDelayMs ?? 35
      if (delayMs > 0) {
        setTimeout(() => {
          emitStatus('running')
          driverPromise = Promise.resolve(options.onFollowup?.(msg as never, { emitStream, emitStatus })).finally(() => {
            emitStatus('idle')
          })
        }, delayMs)
      } else {
        emitStatus('running')
        driverPromise = Promise.resolve(options.onFollowup?.(msg as never, { emitStream, emitStatus })).finally(() => {
          emitStatus('idle')
        })
      }
    },
    steer(msg) {
      calls.steer.push({ id: msg.id, text: msg.content.map((c) => c.text || '').join(''), source: msg.source })
    },
    cancel(cause, opts) {
      calls.cancel.push({ cause, opts })
      emitStatus('idle')
    },
    async whenIdle() {
      await driverPromise
    },
  }

  const setupCtx: NativeAgentSetupContext = {
    tools: { register: () => () => {} },
    systemPrompt: { section: () => () => {} },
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
    async resume() {
      throw new Error('not found')
    },
    async create(opts) {
      await opts.setup?.(setupCtx, agent)
      return { agent, dispose: async () => {} }
    },
  }

  return { service, agent, calls, emitStream, emitStatus }
}

describe('Milestone 1.1: Duplex Barge-In Recovery, Default-Yield + Simultaneous Overlap, Unified Proactive & Segmented/Adapted Speech', () => {
  it('M11-T1: triggerBargeInNow resets isThinking/queues, syncs nextGeneration, restores voiceState=listen, and next chat/TTS runs with zero 409', async () => {
    const bundleClient = readFileSync('<AMADEUS_REPO>/bundles/amadeus/client.js', 'utf8')
    const liveClient = readFileSync('<AMADEUS_STUDIO_DIR>/client.js', 'utf8')
    expect(bundleClient.replaceAll("'@local/amadeus'", "'__PKG__'")).toBe(
      liveClient.replaceAll("'@local/amadeus-live-studio'", "'__PKG__'"),
    )

    /* Structural verification of triggerBargeInNow & triggerCommittedVoiceTurn fixes in synced client.js */
    const bargeFnStart = bundleClient.indexOf('const triggerBargeInNow = async () =>')
    const bargeFnSlice = bundleClient.slice(bargeFnStart, bargeFnStart + 2500)
    expect(bargeFnSlice).toContain('activeChatAbortControllers')
    expect(bargeFnSlice).toContain('hostAudio.isThinking = false')
    expect(bargeFnSlice).toContain('hostAudio.thinkingStartedAt = 0')
    expect(bargeFnSlice).toContain('pendingQueuedTurns.length = 0')
    expect(bargeFnSlice).toContain('/amadeus-studio/api/playback/progress')
    expect(bargeFnSlice).toContain('nextGeneration')
    expect(bargeFnSlice).toContain("voiceCallActive ? 'listen' : 'idle'")

    /* Live HTTP verification: /api/barge-in returns nextGeneration and next /api/chat/stream succeeds immediately with that generation (zero 409) */
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m11', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m11-t1-'))
    const mock = createAsyncDelayedAgentsMock({
      startupDelayMs: 5,
      onFollowup: (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-m11-1', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-m11-1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '打断后已立刻恢复正常对话。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-m11-1', revision: 1, index: 1, outcome: { kind: 'committed' } })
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
      const bargeRes = (await (
        await fetch(`${base}/api/barge-in`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'user-ui-stop', playedText: '前面说到一半' }),
        })
      ).json()) as { ok: boolean; nextGeneration: number }
      expect(bargeRes.ok).toBe(true)
      expect(bargeRes.nextGeneration).toBeGreaterThanOrEqual(2)

      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '继续聊吧', clientId: 'main-ui', generation: bargeRes.nextGeneration }),
      })
      expect(chatRes.status).toBe(200)
      const sse = await chatRes.text()
      expect(sse).toContain('event: done')
      expect(sse).toContain('打断后已立刻恢复正常对话')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M11-T2: default-yield arbitration interrupts on clear new input, simultaneous-overlap uses append-stream without cancelling in-flight speech, and backchannel/noise do not interrupt', async () => {
    /* Client voice path MUST NOT silently drop voice input when hostAudio.isThinking === true */
    const bundleClient = readFileSync('<AMADEUS_REPO>/bundles/amadeus/client.js', 'utf8')
    const voiceFnStart = bundleClient.indexOf('const triggerCommittedVoiceTurn =')
    const voiceFnSlice = bundleClient.slice(voiceFnStart, voiceFnStart + 1600)
    expect(voiceFnSlice).not.toMatch(/if\s*\(\s*hostAudio\.isThinking\s*\)\s*\{[\s\S]{0,220}return\b/)
    expect(voiceFnSlice).toContain('arbitrateAndDispatchTurn')

    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m11', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m11-t2-'))
    const bridge = await createStudioBridge({
      amadeus: svc,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'history.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      storedWorkPath: join(tmpDir, 'stored-work.json'),
      enableBackgroundLoops: false,
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* 1. Clear new voice input during normal speech/thinking -> DEFAULT interrupt-and-pivot */
      const genBefore = svc.currentGeneration()
      const clearRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '等一下，帮我查查今天北京天气怎么样',
            inputChannel: 'voice',
            rms: 0.06,
            isSpeaking: true,
            isGenerating: true,
            playedText: '我正在给你解释刚才的架构设计',
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean; generation: number }
      expect(clearRes.ok).toBe(true)
      expect(clearRes.decision).toBe('interrupt-and-pivot')
      expect(clearRes.shouldInterrupt).toBe(true)
      expect(clearRes.generation).toBeGreaterThan(genBefore)

      /* 2. Simultaneous overlap stream (e.g., simultaneous interpretation) -> append-stream, ZERO interrupt! */
      const genSimBefore = svc.currentGeneration()
      const simRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: 'The second paragraph explains how the consensus engine handles network partitions.',
            inputChannel: 'voice',
            rms: 0.06,
            isSpeaking: true,
            isGenerating: true,
            simultaneousOverlap: true,
            taskContext: 'simultaneous-overlap real-time stream',
            playedText: '第一段介绍系统背景。',
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean; generation: number }
      expect(simRes.ok).toBe(true)
      expect(simRes.decision).toBe('append-stream')
      expect(simRes.shouldInterrupt).toBe(false)
      expect(simRes.generation).toBe(genSimBefore)

      /* 3. Pure backchannel acknowledgement ("嗯" / "好的") -> backchannel-continue, ZERO interrupt! */
      const backRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '嗯嗯',
            inputChannel: 'voice',
            rms: 0.05,
            isSpeaking: true,
            isGenerating: false,
            playedText: '我继续往下说',
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean; feedToPipeline: boolean }
      expect(backRes.ok).toBe(true)
      expect(backRes.decision).toBe('backchannel-continue')
      expect(backRes.shouldInterrupt).toBe(false)
      expect(backRes.feedToPipeline).toBe(false)
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M11-T3: nativeRouter followup eliminates async whenIdle() race, uses legal DSH MessageSource, delivers proactive speech via GlobalWorkspace with ZERO chatLedger duplicate writes', async () => {
    const sensoryMod = (await import(SENSORY_MOD_URL)) as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }
    const ctx = new Context()
    ctx.plugin(AmadeusOrchestrationService, { principalId: 'u-m11', personaId: 'amadeus' })
    ctx.plugin(sensoryMod, { minScreenIntervalMs: 5, minVideoIntervalMs: 5 })
    await new Promise((r) => setTimeout(r, 30))
    const svc = ctx.get('amadeus') as AmadeusOrchestrationService
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m11-t3-'))
    const mock = createAsyncDelayedAgentsMock({
      /* Crucial: 40ms delay simulates real DSH AgentLoop starting driver asynchronously AFTER followup() returns! */
      startupDelayMs: 40,
      onFollowup: async (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-pro-1', revision: 1, turn: 1, step: 1 })
        await new Promise((r) => setTimeout(r, 15))
        rt.emitStream({
          type: 'chunk',
          attemptId: 'att-pro-1',
          revision: 1,
          index: 0,
          time: Date.now(),
          chunk: { type: 'text-delta', text: '真棒！看到你竖起大拇指啦！' },
        })
        rt.emitStream({ type: 'end', attemptId: 'att-pro-1', revision: 1, index: 1, outcome: { kind: 'committed' } })
      },
    })
    const fakeAmadeus = Object.create(svc) as Record<string, unknown>
    fakeAmadeus.listDshModels = async () => [
      { provider: 'mock', providerName: 'Mock', model: 'vl-flash', modelName: 'VL Flash', supportsImage: true },
    ]
    fakeAmadeus.describeDshImage = async () => ({
      ok: true,
      value: {
        text: JSON.stringify({
          silence: false,
          salience: 'notable',
          stateSummary: '用户对镜头竖起大拇指',
          matchedWatches: [{ watchId: 'w-m11-thumb', matched: true, evidence: '竖起大拇指' }],
        }),
        interrupted: false,
      },
    })

    const bridge = await createStudioBridge({
      amadeus: fakeAmadeus,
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

      const proactiveReceived: Array<Record<string, unknown>> = []
      const sseAbort = new AbortController()
      const ssePromise = fetch(`${base}/api/events`, { signal: sseAbort.signal }).then(async (r) => {
        const reader = r.body!.getReader()
        const dec = new TextDecoder()
        let buf = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          for (const blk of buf.split('\n\n')) {
            if (blk.includes('event: proactive_speech')) {
              const m = /data: (.+)/.exec(blk)
              if (m?.[1]) proactiveReceived.push(JSON.parse(m[1]))
            }
          }
          if (proactiveReceived.length > 0) break
        }
      }).catch(() => {})

      await fetch(`${base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add', watchId: 'w-m11-thumb', stream: 'camera', condition: '竖起大拇指', intentionText: '夸一句真棒' }),
      })
      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      await fetch(`${base}/api/sensory/video/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: tinyPng, width: 320, height: 240, screenHash: 'm11-t3-1', forceAnalyze: true }),
      })

      await Promise.race([ssePromise, new Promise((r) => setTimeout(r, 800))])
      sseAbort.abort()

      /* 1. Legal DSH MessageSource (NEVER invalid form='wakeup') */
      expect(mock.calls.followup.length).toBeGreaterThanOrEqual(1)
      expect(mock.calls.followup[0]?.source?.form).not.toBe('wakeup')

      /* 2. Proactive speech arrived cleanly (zero whenIdle() early-return race!) */
      expect(proactiveReceived.some((e) => String(e.text || '').includes('真棒'))).toBe(true)

      /* 3. Zero duplicate assistant write in chatLedger */
      const st = (await (await fetch(`${base}/api/state`)).json()) as { recentHistory: Array<{ role: string; content?: string }> }
      const matches = (st.recentHistory || []).filter((h) => h.role === 'assistant' && String(h.content || '').includes('真棒'))
      expect(matches.length).toBe(1)
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M11-T4: multi-step native Router stream (3 consecutive start->text-delta->end steps) automatically separates steps with \\n\\n and emits step_boundary without gluing paragraphs', async () => {
    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-m11', personaId: 'amadeus' })
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m11-t4-'))
    const mock = createAsyncDelayedAgentsMock({
      startupDelayMs: 5,
      onFollowup: (_msg, rt) => {
        rt.emitStream({ type: 'start', attemptId: 'att-s1', revision: 1, turn: 1, step: 1 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-s1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '我先帮你查一下当前状态。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-s1', revision: 1, index: 1, outcome: { kind: 'committed' } })

        rt.emitStream({ type: 'start', attemptId: 'att-s2', revision: 1, turn: 1, step: 2 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-s2', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '正在核对后台工具返回结果。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-s2', revision: 1, index: 1, outcome: { kind: 'committed' } })

        rt.emitStream({ type: 'start', attemptId: 'att-s3', revision: 1, turn: 1, step: 3 })
        rt.emitStream({ type: 'chunk', attemptId: 'att-s3', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '结论：已定位到具体校验错误，细节列在下面。' } })
        rt.emitStream({ type: 'end', attemptId: 'att-s3', revision: 1, index: 1, outcome: { kind: 'committed' } })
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
        body: JSON.stringify({ text: '帮我分步查一下审核状态', clientId: 'main-ui' }),
      })
      expect(res.status).toBe(200)
      const sse = await res.text()
      expect(sse).toContain('event: step_boundary')

      const doneMatch = /event: done\ndata: (.+)/.exec(sse)
      expect(doneMatch).not.toBeNull()
      const donePayload = JSON.parse(doneMatch![1]!) as { text: string; fullTurnText?: string }
      expect(sse).toContain('event: step_commit')
      expect(donePayload.fullTurnText || donePayload.text).toContain('我先帮你查一下当前状态。\n\n正在核对后台工具返回结果。\n\n结论：已定位到具体校验错误，细节列在下面。')

      const st = (await (await fetch(`${base}/api/state`)).json()) as { recentHistory: Array<{ role: string; content?: string }> }
      const assistRows = (st.recentHistory || []).filter((h) => h.role === 'assistant')
      /* Milestone 1.3: Each speaking step commits as an independent assistant message in chatLedger! */
      expect(assistRows.length).toBe(3)
      expect(assistRows[0]?.content).toBe('我先帮你查一下当前状态。')
      expect(assistRows[1]?.content).toBe('正在核对后台工具返回结果。')
      expect(assistRows[2]?.content).toBe('结论：已定位到具体校验错误，细节列在下面。')
    } finally {
      await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await ctx.fiber.dispose()
    }
  })

  it('M11-T5: 3-state decideSpeechDelivery skips verbose/structured voice and adapts deferred workspace items cleanly before speaking once (0 catch-up if expired or user already spoke)', async () => {
    let nowMs = 10_000
    const pipeline = createSpeechOutputPipeline({
      now: () => nowMs,
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'zh', speechLanguage: 'zh', ttsSpeed: 1.0 }),
      resolveAudioOwner: () => ({ clientId: 'main-ui', role: 'main' }),
    })

    /* 1. Short natural sentence -> speak-now */
    const d1 = pipeline.decideSpeechDelivery({
      text: '刚查清了，审核还没进队列，细节发屏幕上了。',
      source: 'chat',
      ttsEnabled: true,
    })
    expect(d1.action).toBe('speak-now')

    /* 2. Superseded intermediate step or 400+ char structured parameter dump -> skip-voice-text-only or defer-to-workspace (NEVER verbatim TTS!) */
    const longStructuredDump = [
      '详细排查参数清单：',
      '- endpoint: https://api.example.com/v2/skin/submit',
      '- status: 422 Unprocessable Entity',
      '- field_errors: texture_hash_mismatch, model_variant_invalid, uploader_nonce_expired',
      '- trace_id: 9f8e7d6c5b4a3210fedcba9876543210',
      '- payload_bytes: 184320, retry_after_ms: 0, schema_rev: 2026-12',
      '```json\n{"code":"FIELD_VALIDATION_ERROR","detail":"missing canonical manifest signature and checksum"}\n```',
      '以上为完整字段校验日志，建议检查原始提交会话的请求构造逻辑后再重试。',
    ].join('\n')
    const dLong = pipeline.decideSpeechDelivery({
      text: longStructuredDump,
      source: 'chat',
      ttsEnabled: true,
    })
    expect(['skip-voice-text-only', 'defer-to-workspace']).toContain(dLong.action)

    /* Milestone 1.3: Natural intermediate spoken steps are NOT mechanically skipped; they play sequentially in FIFO order. */
    const dStepNatural = pipeline.decideSpeechDelivery({
      text: '正在打开页面读取参数……',
      source: 'chat',
      isIntermediateStep: true,
      hasNewerStep: true,
      ttsEnabled: true,
    })
    expect(dStepNatural.action).toBe('speak-now')

    /* 3. Foreground busy proactive item -> defer-to-workspace, then Adapt-Before-Deferred-Speak speaks ONCE concisely */
    const dBusy = pipeline.decideSpeechDelivery({
      text: longStructuredDump,
      source: 'proactive',
      isForegroundBusy: true,
      ttsEnabled: true,
    })
    expect(dBusy.action).toBe('defer-to-workspace')

    pipeline.enqueueDeferredSpeech({
      itemId: 'def-1',
      source: 'proactive',
      title: 'MC皮肤审核排查',
      rawText: longStructuredDump,
      factsSummary: '未进审核队列，提交时内部字段校验报错',
      generation: 2,
      ttlMs: 30_000,
    })
    let adaptCalls = 0
    const drained1 = await pipeline.drainDeferredSpeech({
      currentGeneration: 2,
      lastUserInputAt: 5_000,
      workspaceSummary: '用户正在等排查结果',
      adaptSpeechFn: async ({ items }: { items: Array<{ factsSummary?: string }> }) => {
        adaptCalls += 1
        return `刚查清了，${items[0]?.factsSummary}，细节发屏幕上了，要我继续抓包查吗？`
      },
    })
    expect(adaptCalls).toBe(1)
    expect(drained1.spoken).toBe(true)
    expect(drained1.adaptedText.length).toBeLessThan(90)
    expect(drained1.adaptedText).not.toContain('```json')

    /* 4. If user already interacted after enqueue OR TTL expired -> 0 redundant catch-up speech! */
    pipeline.enqueueDeferredSpeech({
      itemId: 'def-user-spoke',
      source: 'proactive',
      title: '旧提醒',
      rawText: '刚才那个旧结果',
      generation: 2,
      ttlMs: 30_000,
    })
    const drainedAfterUser = await pipeline.drainDeferredSpeech({
      currentGeneration: 2,
      lastUserInputAt: nowMs + 500,
      adaptSpeechFn: async () => '不应被播报',
    })
    expect(drainedAfterUser.spoken).toBe(false)

    pipeline.enqueueDeferredSpeech({
      itemId: 'def-expired',
      source: 'proactive',
      title: '过期提醒',
      rawText: '已过期内容',
      generation: 2,
      ttlMs: 1_000,
    })
    nowMs += 5_000
    const drainedExpired = await pipeline.drainDeferredSpeech({
      currentGeneration: 2,
      lastUserInputAt: 0,
      adaptSpeechFn: async () => '不应被播报',
    })
    expect(drainedExpired.spoken).toBe(false)
  })
})
