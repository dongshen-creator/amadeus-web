import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import * as orchestrationExports from '../../src/orchestration/index.ts'
import type {
  NativeAgentsService,
  NativeAgentHandle,
  NativeAgentSetupContext,
  NativeAssistantStreamFrame,
  NativeToolDefinition,
} from '../../src/orchestration/index.ts'

const requireFromHere = createRequire(import.meta.url)
const STUDIO_BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
const { createStudioBridge } = (await import(STUDIO_BRIDGE_URL)) as {
  readonly createStudioBridge: (opts: Record<string, unknown>) => Promise<Record<string, any>>
}
const { createSpeechOutputPipeline } = requireFromHere(
  '<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js',
)

interface MockM15Runtime {
  readonly emitStream: (f: NativeAssistantStreamFrame) => void
  readonly emitText: (attemptId: string, text: string, idx?: number) => void
  readonly emitStatus: (s: 'idle' | 'running') => void
  readonly emitError: (err: unknown) => void
  readonly emitSessionEvent: (ev: { readonly type: string; readonly seq: number; readonly time: number; readonly data: unknown }) => void
  readonly currentModel: () => { readonly provider: string; readonly model: string }
  readonly selectedModels: Array<{ readonly provider: string; readonly model: string }>
  readonly promptSections: Array<{ readonly name: string; readonly order: number; readonly text: string | (() => string) }>
  readonly tools: Map<string, NativeToolDefinition>
  readonly isCancelled: () => boolean
}

function createMockAgentsForM15(options: {
  readonly initialModel?: { readonly provider: string; readonly model: string }
  readonly onFollowup?: (
    msg: { readonly id: string; readonly content: readonly { readonly type: string; readonly text?: string }[] },
    rt: MockM15Runtime,
  ) => Promise<void> | void
} = {}) {
  const streamListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly frame: NativeAssistantStreamFrame }) => void>()
  const statusListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly status: 'idle' | 'running' }) => void>()
  const errorListeners = new Set<(ev: { readonly agent: NativeAgentHandle; readonly error: unknown }) => void>()
  const sessionEventListeners = new Set<(ev: unknown) => void>()
  const tools = new Map<string, NativeToolDefinition>()
  const promptSections: Array<{ name: string; order: number; text: string | (() => string) }> = []
  let activeModel = options.initialModel ?? { provider: 'prov-a', model: 'model-primary' }
  const selectedModels: Array<{ readonly provider: string; readonly model: string }> = []
  let status: 'idle' | 'running' = 'idle'
  let driverPromise: Promise<void> = Promise.resolve()
  let cancelledThisTurn = false
  let resumeCount = 0
  let createCount = 0
  const followupCalls: Array<{ text: string; model: { provider: string; model: string }; at: number }> = []
  const injectCalls: Array<{ text: string; at: number }> = []

  const emitStream = (frame: NativeAssistantStreamFrame) => {
    for (const fn of streamListeners) fn({ agent, frame })
  }
  const emitText = (attemptId: string, text: string, idx = 0) => {
    emitStream({
      type: 'chunk',
      attemptId,
      revision: 1,
      index: idx,
      time: Date.now(),
      chunk: { type: 'text-delta', text },
    })
  }
  const emitStatus = (next: 'idle' | 'running') => {
    status = next
    for (const fn of statusListeners) fn({ agent, status: next })
  }
  const emitError = (error: unknown) => {
    for (const fn of errorListeners) fn({ agent, error })
  }
  const emitSessionEvent = (ev: { readonly type: string; readonly seq: number; readonly time: number; readonly data: unknown }) => {
    for (const fn of sessionEventListeners) fn({ agent, event: ev })
  }

  const agent: NativeAgentHandle = {
    sessionId: 'amadeus-router-main',
    get status() {
      return status
    },
    model: {
      select(sel) {
        activeModel = { provider: sel.provider, model: sel.model }
        selectedModels.push({ provider: sel.provider, model: sel.model })
      },
    },
    inject(msg) {
      const text = (msg.content ?? []).map((p: any) => p.text || '').join('')
      injectCalls.push({ text, at: Date.now() })
    },
    followup(msg) {
      cancelledThisTurn = false
      const text = (msg.content ?? []).map((p: any) => p.text || '').join('')
      followupCalls.push({ text, model: { ...activeModel }, at: Date.now() })
      emitStatus('running')
      driverPromise = Promise.resolve(
        options.onFollowup?.(msg as never, {
          emitStream,
          emitText,
          emitStatus,
          emitError,
          emitSessionEvent,
          currentModel: () => ({ ...activeModel }),
          selectedModels,
          promptSections,
          tools,
          isCancelled: () => cancelledThisTurn,
        }),
      ).finally(() => {
        emitStatus('idle')
      })
    },
    steer() {},
    cancel() {
      cancelledThisTurn = true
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
      if (eventName === 'agent/error' || eventName === 'agent/request-error') {
        errorListeners.add(listener as never)
        return () => errorListeners.delete(listener as never)
      }
      if (eventName === 'session/event') {
        sessionEventListeners.add(listener as never)
        return () => sessionEventListeners.delete(listener as never)
      }
      return () => {}
    },
  }

  const service: NativeAgentsService = {
    async resume(opts) {
      resumeCount += 1
      opts.setup?.(setupCtx, agent)
      return {
        agent: Object.assign(Object.create(agent), {
          session: { id: opts.resumeSessionId, header: { id: opts.resumeSessionId, cwd: 'D:\\ws\\main' } },
        }),
        dispose: async () => {},
      }
    },
    async create(opts) {
      createCount += 1
      opts.setup?.(setupCtx, agent)
      return {
        agent: Object.assign(Object.create(agent), {
          session: { id: opts.sessionId, header: { id: opts.sessionId, cwd: (opts.meta as any)?.cwd || 'D:\\ws\\main' } },
        }),
        dispose: async () => {},
      }
    },
  }

  return {
    service,
    tools,
    promptSections,
    followupCalls,
    injectCalls,
    selectedModels,
    getResumeCount: () => resumeCount,
    getCreateCount: () => createCount,
    getPromptSection: (name: string) => promptSections.find((s) => s.name === name),
    readPromptSection: (name: string) => {
      const sec = promptSections.find((s) => s.name === name)
      if (!sec) return ''
      return typeof sec.text === 'function' ? sec.text() : sec.text
    },
  }
}

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const frames: Array<{ event: string; data: any }> = []
  for (const chunk of raw.split('\n\n')) {
    const lines = chunk.split('\n').filter(Boolean)
    let ev = 'message'
    let dataStr = ''
    for (const ln of lines) {
      if (ln.startsWith('event:')) ev = ln.slice(6).trim()
      else if (ln.startsWith('data:')) dataStr += ln.slice(5).trim()
    }
    if (dataStr) {
      try {
        frames.push({ event: ev, data: JSON.parse(dataStr) })
      } catch {
        frames.push({ event: ev, data: dataStr })
      }
    }
  }
  return frames
}

describe('Milestone 1.5: Clean Auto Language (Zero Contamination) & 3-Tier Autonomous Session Recovery', () => {
  it('M15-T1: auto+follow-subtitle imposes ZERO artificial language locks or forced translation, places persona-and-rules after English boilerplate, passes zh/en/ja naturally, and preserves explicit fixed-language lock', async () => {
    /* 1. speechOutputPipeline in auto+follow-subtitle MUST NEVER invoke translateClause for zh, en, ja, or mixed text! */
    let translateCalls = 0
    const autoPipeline = createSpeechOutputPipeline({
      getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'auto', speechLanguage: 'follow-subtitle', ttsSpeed: 1.0 }),
      resolveAudioOwner: () => ({ clientId: 'main-ui', role: 'main' }),
      translateClause: async () => {
        translateCalls += 1
        return 'SHOULD_NOT_TRANSLATE'
      },
    })
    const samples = [
      '你好，我刚刚帮你核对完了状态。',
      'Hello, everything looks clean on the server.',
      'こんにちは、確認できましたよ。',
      'OK，Playwright 页面还活着。',
    ]
    for (let i = 0; i < samples.length; i += 1) {
      const res = await autoPipeline.prepareClause({
        source: 'chat',
        utteranceId: `utt-auto-${i}`,
        clauseIndex: 0,
        subtitleText: samples[i],
        speechText: samples[i],
        generation: 1,
      })
      expect(res.accepted).toBe(true)
      expect(res.speechText).toBe(samples[i])
      expect(res.dualTrack).toBe(false)
    }
    expect(translateCalls).toBe(0)

    /* 2. nativeRouter amadeus/persona-and-rules MUST sit at high order (>= 800, AFTER DSH English sections & shared-workspace order 500)
     *    and MUST NOT inject artificial language restrictions in auto mode (even when speechLanguage='ja' dual-track). */
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m15-t1-'))
    const settingsPath = join(tmpDir, 'settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({ subtitleLanguage: 'auto', speechLanguage: 'follow-subtitle', ttsEnabled: true }),
      'utf8',
    )
    const root = new Context()
    let bridge: Record<string, any> | null = null
    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      const mockAgents = createMockAgentsForM15({
        onFollowup: (_msg, rt) => {
          rt.emitStream({ type: 'start', attemptId: 'att-auto', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-auto', '没问题，我现在直接用中文跟你继续聊。', 0)
          rt.emitStream({ type: 'end', attemptId: 'att-auto', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })
      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        settingsPath,
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '继续去聊天吧' }),
      })
      expect(res.status).toBe(200)
      await res.text()

      const personaSec = mockAgents.getPromptSection('amadeus/persona-and-rules')
      expect(personaSec).toBeDefined()
      expect(personaSec!.order).toBeGreaterThanOrEqual(800)

      const autoRules = mockAgents.readPromptSection('amadeus/persona-and-rules')
      expect(autoRules).not.toMatch(/强制语言锁定|本轮语言锁定|默认使用简体中文|语音语言锁定/)

      /* Dual-track auto subtitle + ja speech MUST NOT lock LLM text prompt to Japanese either! */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtitleLanguage: 'auto', speechLanguage: 'ja' }),
      })
      const dualAutoRules = mockAgents.readPromptSection('amadeus/persona-and-rules')
      expect(dualAutoRules).not.toMatch(/语音语言锁定|强制语言锁定/)

      /* Explicit fixed subtitleLanguage='ja' MUST still enforce Japanese hard-lock! */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtitleLanguage: 'ja', speechLanguage: 'follow-subtitle' }),
      })
      const explicitJaRules = mockAgents.readPromptSection('amadeus/persona-and-rules')
      expect(explicitJaRules).toContain('日本語')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M15-T2: Tier 1 recovers from transient 429/ECONNRESET stream errors with backoff + reconnect + resume, clears RetryHealth on recovery, and NEVER auto-retries user-cancelled turns', async () => {
    expect(typeof (orchestrationExports as any).createSessionRecoveryController).toBe('function')

    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m15-t2-'))
    const root = new Context()
    let bridge: Record<string, any> | null = null
    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      ;(amadeus as any).listDshModels = async () => [{ provider: 'prov-a', model: 'model-primary' }]

      let callNo = 0
      const observedHealthStates: Array<{ state: string; tier: number; attempt: number }> = []
      const unsubHealth =
        typeof (amadeus as any).onRecoveryHealthChange === 'function'
          ? (amadeus as any).onRecoveryHealthChange((snap: any) => {
              for (const s of snap.sessions || []) {
                observedHealthStates.push({ state: s.state, tier: s.tier, attempt: s.attempt })
              }
            })
          : null

      const mockAgents = createMockAgentsForM15({
        onFollowup: (_msg, rt) => {
          callNo += 1
          if (callNo === 1) {
            rt.emitError(Object.assign(new Error('HTTP 429 rate limit exceeded'), { status: 429 }))
            return
          }
          if (callNo === 2) {
            rt.emitError(Object.assign(new Error('read ECONNRESET socket hang up'), { code: 'ECONNRESET' }))
            return
          }
          rt.emitStream({ type: 'start', attemptId: 'att-tier1-ok', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-tier1-ok', '断连后已自动重连并恢复成功。', 0)
          rt.emitStream({ type: 'end', attemptId: 'att-tier1-ok', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        recoveryBackoffMs: [15, 25, 40],
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '帮我查一下当前进度',
          llmConfig: { mode: 'dsh', dshProvider: 'prov-a', dshModel: 'model-primary' },
        }),
      })
      expect(res.status).toBe(200)
      const frames = parseSseFrames(await res.text())
      const doneFrame = frames.find((f) => f.event === 'done')
      expect(doneFrame).toBeTruthy()
      expect(String(doneFrame?.data?.text || '')).toContain('断连后已自动重连并恢复成功')
      expect(callNo).toBe(3)
      /* Reconnect re-acquired the session handle on transient retry & resume prompt carried side-effect guard. */
      expect(mockAgents.getResumeCount()).toBeGreaterThanOrEqual(2)
      expect(mockAgents.followupCalls[1]?.text || '').toMatch(/断点|副作用|中断/)
      /* RetryHealth saw Tier 1 recovering and cleared back to healthy upon completion! */
      expect(observedHealthStates.some((s) => s.state === 'recovering' && s.tier === 1)).toBe(true)
      const healthRes = (await (await fetch(`${base}/api/recovery/health`)).json()) as any
      expect(healthRes.ok).toBe(true)
      expect(healthRes.health.activeRecoveries).toBe(0)

      /* Explicit user cancel (R-5) MUST NEVER trigger auto-recovery! */
      const controller = (orchestrationExports as any).createSessionRecoveryController({
        tier1BackoffMs: [10, 10, 10],
      })
      let userCancelRuns = 0
      const cancelOut = await controller.executeWithRecovery({
        sessionId: 'sess-user-stop',
        authorizedModels: [{ provider: 'prov-a', model: 'model-primary' }],
        isUserCancelled: () => true,
        runAttempt: async () => {
          userCancelRuns += 1
          throw new Error('ECONNRESET after user cancel')
        },
      })
      expect(cancelOut.ok).toBe(false)
      expect(cancelOut.userCancelled).toBe(true)
      expect(userCancelRuns).toBe(1)

      if (typeof unsubHealth === 'function') unsubHealth()
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M15-T3: Tier 2 hot-switches strictly within authorized model pool when Tier 1 exhausts on primary model, invokes selectModel(), records model_failover, and rejects unauthorized models (R-5)', async () => {
    expect(typeof (orchestrationExports as any).createSessionRecoveryController).toBe('function')

    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m15-t3-'))
    const settingsPath = join(tmpDir, 'settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({
        dshProvider: 'prov-a',
        dshModel: 'model-primary',
        subagentAllowedModelsCustom: true,
        subagentAllowedModels: [
          { provider: 'prov-a', model: 'model-primary' },
          { provider: 'prov-b', model: 'model-backup' },
        ],
      }),
      'utf8',
    )

    const root = new Context()
    let bridge: Record<string, any> | null = null
    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      /* DSH advertises an unauthorized rogue model BEFORE the authorized backup — R-5 fence MUST ignore rogue! */
      ;(amadeus as any).listDshModels = async () => [
        { provider: 'prov-rogue', model: 'unapproved-huge' },
        { provider: 'prov-a', model: 'model-primary' },
        { provider: 'prov-b', model: 'model-backup' },
      ]

      const mockAgents = createMockAgentsForM15({
        initialModel: { provider: 'prov-a', model: 'model-primary' },
        onFollowup: (_msg, rt) => {
          const cur = rt.currentModel()
          if (cur.provider === 'prov-a' && cur.model === 'model-primary') {
            rt.emitError(Object.assign(new Error('HTTP 503 service overloaded'), { status: 503 }))
            return
          }
          rt.emitStream({ type: 'start', attemptId: 'att-tier2-ok', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-tier2-ok', `已热切到备选模型 ${cur.provider}/${cur.model} 并续跑完成。`, 0)
          rt.emitStream({ type: 'end', attemptId: 'att-tier2-ok', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        recoveryBackoffMs: [10, 10, 10],
        settingsPath,
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '主模型挂了请切备选模型继续',
          llmConfig: { mode: 'dsh', dshProvider: 'prov-a', dshModel: 'model-primary' },
        }),
      })
      expect(res.status).toBe(200)
      const frames = parseSseFrames(await res.text())
      const doneFrame = frames.find((f) => f.event === 'done')
      expect(doneFrame).toBeTruthy()
      expect(String(doneFrame?.data?.text || '')).toContain('prov-b/model-backup')

      /* R-5 check: selectedModels MUST include prov-b/model-backup and MUST NEVER touch prov-rogue/unapproved-huge! */
      expect(mockAgents.selectedModels.some((m) => m.provider === 'prov-b' && m.model === 'model-backup')).toBe(true)
      expect(mockAgents.selectedModels.some((m) => m.provider === 'prov-rogue')).toBe(false)

      /* Failover telemetry recorded in EventPipeline / recovery health! */
      const healthRes = (await (await fetch(`${base}/api/recovery/health`)).json()) as any
      expect(healthRes.health.recentFailovers.some((f: any) => f.to === 'prov-b/model-backup')).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M15-T4: Tier 3 atomically persists failed work + failure chain to DurableExecutionStore without locking tools, returns honest fallback reply cleanly, and supports subsequent retry', async () => {
    expect(typeof (orchestrationExports as any).createSessionRecoveryController).toBe('function')

    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m15-t4-'))
    const durablePath = join(tmpDir, 'durable.json')
    const settingsPath = join(tmpDir, 'settings.json')
    writeFileSync(
      settingsPath,
      JSON.stringify({
        dshProvider: 'prov-a',
        dshModel: 'model-primary',
        subagentAllowedModelsCustom: true,
        subagentAllowedModels: [
          { provider: 'prov-a', model: 'model-primary' },
          { provider: 'prov-b', model: 'model-backup' },
        ],
      }),
      'utf8',
    )

    const root = new Context()
    let bridge: Record<string, any> | null = null
    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      ;(amadeus as any).listDshModels = async () => [
        { provider: 'prov-a', model: 'model-primary' },
        { provider: 'prov-b', model: 'model-backup' },
      ]

      const mockAgents = createMockAgentsForM15({
        initialModel: { provider: 'prov-a', model: 'model-primary' },
        onFollowup: (_msg, rt) => {
          const cur = rt.currentModel()
          rt.emitError(Object.assign(new Error(`HTTP 503 ${cur.provider}/${cur.model} unavailable`), { status: 503 }))
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        recoveryBackoffMs: [10, 10, 10],
        settingsPath,
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        durableExecutionPath: durablePath,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const res = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '全池断网测试，帮我保存进度',
          llmConfig: { mode: 'dsh', dshProvider: 'prov-a', dshModel: 'model-primary' },
        }),
      })
      expect(res.status).toBe(200)
      const frames = parseSseFrames(await res.text())
      /* Stream MUST conclude cleanly with an honest fallback reply (never hanging frontend isThinking!). */
      const doneFrame = frames.find((f) => f.event === 'done')
      expect(doneFrame).toBeTruthy()
      expect(doneFrame?.data?.recoveryExhausted).toBe(true)
      expect(String(doneFrame?.data?.text || '')).toMatch(/中断|重连|备选模型|保存/)

      /* DurableExecutionStore MUST hold the failed work with toolsLocked=false, unread user message, and failure chain! */
      const worksRes = (await (await fetch(`${base}/api/durable/works`)).json()) as any
      const persistedFailed = (worksRes.works || []).find((w: any) => w.stage === 'failed' || w.stage === 'blocked')
      expect(persistedFailed).toBeTruthy()
      expect(persistedFailed.toolsLocked).toBe(false)
      expect(String(persistedFailed.lastError || '')).toMatch(/prov-a|prov-b|503/)
      expect((persistedFailed.unreadInputs || []).some((u: any) => String(u.text || '').includes('全池断网测试'))).toBe(true)

      /* Subsequent explicit retry MUST unlock the persisted work cleanly! */
      const retryRes = await fetch(`${base}/api/durable/works/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workId: persistedFailed.workId }),
      })
      expect(retryRes.status).toBe(200)
      const retryJson = (await retryRes.json()) as any
      expect(retryJson.work.stage).toBe('working')
      expect(retryJson.work.toolsLocked).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M15-T5: Preserves stable Prompt Cache prefix across steps (incremental inject deltas), coalesces 5 rapid events into 1 wakeup, shapes 429 traffic by priority without crippling vision, and guides Tier 2 failover to unthrottled authorized providers', async () => {
    expect(typeof (orchestrationExports as any).createProviderTrafficShaper).toBe('function')
    expect(typeof (orchestrationExports as any).createEventCoalescingBatcher).toBe('function')
    expect(typeof (orchestrationExports as any).buildAmadeusRouterPresetDefinition).toBe('function')

    /* 0. amadeus-router native preset definition includes native DSH compaction, tool-result pruner & image offload. */
    const routerPreset = (orchestrationExports as any).buildAmadeusRouterPresetDefinition()
    const presetJson = JSON.stringify(routerPreset)
    expect(routerPreset.id).toBe('amadeus-router')
    expect(presetJson).toContain('@deepseek-ai/dsh-compaction-basic')
    expect(presetJson).toContain('@deepseek-ai/dsh-compaction-tool-result-pruner')
    expect(presetJson).toContain('@deepseek-ai/dsh-compaction-image-offload')

    /* 1. Multi-step Prompt Cache stability: System Prompt sections stay byte-identical across generation/watch/work mutations,
     *    while real state deltas arrive via deduped incremental nativeRouter.inject()! */
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m15-t5-'))
    const root = new Context()
    let bridge: Record<string, any> | null = null
    const infoLogs: string[] = []
    const origInfo = console.info
    console.info = (...args: unknown[]) => {
      infoLogs.push(args.map((a) => String(a)).join(' '))
    }

    try {
      const amadeus = new AmadeusOrchestrationService(root, {})
      ;(amadeus as any).listDshWorkspaces = () => [{ id: 'ws-main', title: 'Main', path: 'D:\\ws\\main' }]
      const mockAgents = createMockAgentsForM15({
        onFollowup: (_msg, rt) => {
          rt.emitStream({ type: 'start', attemptId: 'att-cache', revision: 1, turn: 1, step: 1 })
          rt.emitText('att-cache', '收到，已处理。', 0)
          rt.emitStream({ type: 'end', attemptId: 'att-cache', revision: 1, index: 1, outcome: { kind: 'committed' } })
        },
      })

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: mockAgents.service,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        storedWorkPath: join(tmpDir, 'stored-work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第一轮测试' }),
      }).then((r) => r.text())

      const personaBefore = mockAgents.readPromptSection('amadeus/persona-and-rules')
      const frameBefore = mockAgents.readPromptSection('amadeus/workspace-frame')
      const injectCountAfterTurn1 = mockAgents.injectCalls.length

      /* Mutate volatile state: advance generation, add a visual watch, upsert a durable work! */
      amadeus.advanceGeneration()
      await fetch(`${base}/api/vision/watch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watchId: 'w-cache-1', stream: 'camera', condition: '挥手' }),
      })
      ;(amadeus as any).getDurableExecutionStore().upsertWork({
        workId: 'work-cache-delta-1',
        title: '缓存增量测试任务',
        stage: 'working',
      })

      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第二轮测试' }),
      }).then((r) => r.text())

      const personaAfter = mockAgents.readPromptSection('amadeus/persona-and-rules')
      const frameAfter = mockAgents.readPromptSection('amadeus/workspace-frame')

      /* Static System Prompt prefix MUST stay 100% byte-identical (zero cache busting)! */
      expect(personaAfter).toBe(personaBefore)
      expect(frameAfter).toBe(frameBefore)
      /* Real state deltas MUST be delivered via incremental inject() (containing watch & durable work)! */
      expect(mockAgents.injectCalls.length).toBeGreaterThan(injectCountAfterTurn1)
      const latestInjectText = mockAgents.injectCalls[mockAgents.injectCalls.length - 1]?.text || ''
      expect(latestInjectText).toContain('w-cache-1')
      expect(latestInjectText).toContain('work-cache-delta-1')

      /* Third turn with ZERO state changes MUST NOT emit redundant duplicate inject! */
      const injectCountBeforeTurn3 = mockAgents.injectCalls.length
      await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第三轮无状态变化' }),
      }).then((r) => r.text())
      expect(mockAgents.injectCalls.length).toBe(injectCountBeforeTurn3)

      /* Traffic telemetry endpoint & [Amadeus][llm-traffic] log are active! */
      expect(infoLogs.some((l) => l.includes('[Amadeus][llm-traffic]'))).toBe(true)

      /* 2. Coalescing Batcher: 5 rapid background/status events within window coalesce into 1 single ordered wakeup! */
      const flushedBatches: Array<{ key: string; items: Array<{ id: number }> }> = []
      const batcher = (orchestrationExports as any).createEventCoalescingBatcher({
        windowMs: 40,
        maxBatchSize: 16,
        onFlush: (key: string, items: Array<{ id: number }>) => {
          flushedBatches.push({ key, items: [...items] })
        },
      })
      for (let i = 1; i <= 5; i += 1) {
        batcher.enqueue('bg-status', { id: i })
      }
      await new Promise((r) => setTimeout(r, 95))
      batcher.dispose()
      expect(flushedBatches.length).toBe(1)
      expect(flushedBatches[0]?.items.map((x) => x.id)).toEqual([1, 2, 3, 4, 5])

      /* 3. Transport-Layer ProviderTrafficShaper: priority ordering (interactive-human > recovery > background),
       *    shared 429 Retry-After backoff, zero vision param tampering, and Tier 2 unthrottled provider preference! */
      const shaper = (orchestrationExports as any).createProviderTrafficShaper({
        maxConcurrentPerProvider: 1,
        baseBackoffMs: 60,
        maxBackoffMs: 240,
      })
      const executionOrder: string[] = []
      let releaseHolder!: () => void
      const holderReady = new Promise<void>((r) => {
        releaseHolder = r
      })
      let holdStarted!: () => void
      const holdStartedPromise = new Promise<void>((r) => {
        holdStarted = r
      })

      /* Occupy single concurrency slot on prov-q, then queue background, recovery, and interactive-human in reverse order. */
      const pHold = shaper.schedule({
        provider: 'prov-q',
        model: 'm1',
        caller: 'test-hold',
        priority: 'background',
        run: async () => {
          holdStarted()
          await holderReady
          executionOrder.push('holder')
          return 'ok'
        },
      })
      await holdStartedPromise
      const pBg = shaper.schedule({
        provider: 'prov-q',
        model: 'm1',
        caller: 'vision-bg',
        priority: 'background',
        run: async () => {
          executionOrder.push('background')
          return 'bg'
        },
      })
      const pRec = shaper.schedule({
        provider: 'prov-q',
        model: 'm1',
        caller: 'session-recovery',
        priority: 'recovery',
        run: async () => {
          executionOrder.push('recovery')
          return 'rec'
        },
      })
      const pHuman = shaper.schedule({
        provider: 'prov-q',
        model: 'm1',
        caller: 'native-router',
        priority: 'interactive-human',
        run: async () => {
          executionOrder.push('interactive-human')
          return 'human'
        },
      })
      releaseHolder()
      await Promise.all([pHold, pBg, pRec, pHuman])
      expect(executionOrder).toEqual(['holder', 'interactive-human', 'recovery', 'background'])

      /* Record HTTP 429 with Retry-After on prov-hot -> backoff activates & Tier 2 prefers unthrottled prov-cool! */
      shaper.recordRateLimit('prov-hot', { retryAfterMs: 5000, caller: 'native-router', model: 'hot-m' })
      expect(shaper.isProviderRateLimited('prov-hot')).toBe(true)
      expect(shaper.isProviderRateLimited('prov-cool')).toBe(false)

      const nextPick = (orchestrationExports as any).selectNextAuthorizedModel({
        currentModel: { provider: 'prov-a', model: 'm-primary' },
        triedKeys: new Set(['prov-a/m-primary']),
        authorizedPool: [
          { provider: 'prov-a', model: 'm-primary' },
          { provider: 'prov-hot', model: 'hot-m' },
          { provider: 'prov-cool', model: 'cool-m' },
        ],
        isProviderRateLimited: (p: string) => shaper.isProviderRateLimited(p),
      })
      expect(nextPick).toEqual({ provider: 'prov-cool', model: 'cool-m' })

      /* Verify vision quality & motion threshold were NOT mutated/crippled by traffic shaping! */
      const stAfter = (await (await fetch(`${base}/api/state`)).json()) as any
      expect(stAfter.vision?.visionMotionThreshold).toBeGreaterThan(0)
      shaper.dispose()
    } finally {
      console.info = origInfo
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
