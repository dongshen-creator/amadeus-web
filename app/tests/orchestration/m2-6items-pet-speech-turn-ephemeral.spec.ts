import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const BUNDLE_ROOT = '<AMADEUS_REPO>\\bundles\\amadeus'
const EXTERNAL_ROOT = '<AMADEUS_STUDIO_ROOT>'

async function importFile(absPath: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(absPath).href)) as Record<string, unknown>
}

describe('M2 6-Item Upgrade: Desk-Pet Drag/Live2D, Unified SpeechOutputPipeline, Parallel ASR/TTS TurnArbitrator, Ephemeral Auto-Archive & Subagent Model Pool', () => {
  it('T1: Desk-Pet host exposes Win32 UI-thread native drag/resize (WebMessageReceived + 120Hz cursor tracker, LWA_ALPHA no colorkey click-through) and pet.html runs Cubism4 internal.update lip-sync, gaze, and idempotent dedup', () => {
    const pySrc = readFileSync(join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'amadeus-desk-pet.py'), 'utf8')
    expect(pySrc).toContain('WM_NCLBUTTONDOWN')
    expect(pySrc).toContain('HTCAPTION')
    expect(pySrc).toContain('WebMessageReceived')
    expect(pySrc).toContain('LWA_ALPHA')
    expect(pySrc).not.toContain('LWA_COLORKEY =')
    expect(pySrc).not.toMatch(/SetLayeredWindowAttributes\([^)]*COLORKEY/)
    expect(pySrc).toContain('def start_drag')
    expect(pySrc).toContain('def start_resize')
    expect(pySrc).toContain('GetCursorPos')
    expect(pySrc).toContain('GetAsyncKeyState')
    expect(pySrc).not.toContain('ShowInTaskbar = False')

    const petHtml = readFileSync(join(BUNDLE_ROOT, 'surfaces', 'desk-pet', 'pet.html'), 'utf8')
    expect(petHtml).toContain('start_drag')
    expect(petHtml).toContain('start_resize')
    expect(petHtml).toContain('postNativeHostMessage')
    expect(petHtml).toContain('petDragPill')
    expect(petHtml).toContain('ParamMouthOpenY')
    expect(petHtml).toContain('internal.update')
    expect(petHtml).toContain('appliedActionCount')
    expect(petHtml).toContain('model.focus')
    expect(petHtml).toContain("es.addEventListener('voice_state'")
    expect(petHtml).toContain('checkPetIdempotentDedup')
    expect(petHtml).toContain('d.sourceClientId === CLIENT_ID')
  })

  it('T2: Unified SpeechOutputPipeline converges chat + proactive speech under identical settings (mute + zh-sub/ja-speech dual-track) and blocks double playback idempotently', async () => {
    const mod = await importFile(join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'speech-output-pipeline.js'))
    const createSpeechOutputPipeline = mod.createSpeechOutputPipeline as (opts: Record<string, unknown>) => {
      prepareClause: (inp: Record<string, unknown>) => Promise<Record<string, unknown>>
      prepareUtterance: (inp: Record<string, unknown>) => Promise<Record<string, unknown>>
      checkSynthIdempotency: (inp: Record<string, unknown>) => { duplicate: boolean; reason?: string }
      getDiagnostics: () => { stats: Record<string, unknown> }
    }

    let settings: Record<string, unknown> = {
      ttsEnabled: true,
      subtitleLanguage: 'zh',
      speechLanguage: 'ja',
      ttsVoice: 'voice-ja-1',
      ttsSpeed: 1.05,
    }
    let fakeNow = 100_000
    const translatedCalls: string[] = []
    const pipeline = createSpeechOutputPipeline({
      now: () => fakeNow,
      getSettings: () => settings,
      resolveAudioOwner: () => ({ clientId: 'main-owner-1', role: 'main' }),
      translateClause: async ({ text, targetLanguage }: { text: string; targetLanguage: string }) => {
        translatedCalls.push(`${targetLanguage}:${text}`)
        return targetLanguage === 'ja' ? `テスト発話：${text}` : text
      },
    })

    /* 1. Proactive speech obeys dual-track (zh subtitle -> ja speech) & single audioOwnerClientId */
    const pro = await pipeline.prepareUtterance({
      source: 'proactive',
      utteranceId: 'pro-1',
      sentences: ['后台任务已经完成了。'],
      generation: 1,
    })
    expect(pro.speakAloud).toBe(true)
    expect(pro.dualTrack).toBe(true)
    expect(pro.speechLanguage).toBe('ja')
    expect(pro.audioOwnerClientId).toBe('main-owner-1')
    expect(String(pro.speechText)).toContain('テスト発話')
    expect(translatedCalls.length).toBe(1)

    /* 2. Exact same (utteranceId, clauseIndex) is idempotently blocked */
    const dupKey = await pipeline.prepareClause({
      source: 'proactive',
      utteranceId: 'pro-1',
      clauseIndex: 0,
      subtitleText: '后台任务已经完成了。',
      speechText: String(pro.speechText),
      generation: 1,
    })
    expect(dupKey.accepted).toBe(false)
    expect(dupKey.duplicate).toBe(true)
    expect(dupKey.dedupReason).toBe('utterance-clause-key')

    /* 3. Identical text under a NEW utteranceId within 12s window is also blocked */
    fakeNow += 2000
    const dupHash = await pipeline.prepareClause({
      source: 'chat',
      utteranceId: 'chat-2',
      clauseIndex: 0,
      subtitleText: '后台任务已经完成了。',
      speechText: String(pro.speechText),
      generation: 1,
    })
    expect(dupHash.accepted).toBe(false)
    expect(dupHash.duplicate).toBe(true)
    expect(dupHash.dedupReason).toBe('short-window-text-hash')

    /* 4. Synth-level idempotency lock blocks duplicate /api/tts/stream request for same (utteranceId, index) */
    expect(pipeline.checkSynthIdempotency({ utteranceId: 'u-99', index: 0 }).duplicate).toBe(false)
    expect(pipeline.checkSynthIdempotency({ utteranceId: 'u-99', index: 0 }).duplicate).toBe(true)

    /* 5. Top-bar mute switch (ttsEnabled=false) suppresses BOTH chat and proactive equally */
    settings = { ...settings, ttsEnabled: false }
    fakeNow += 20_000
    const mutedPro = await pipeline.prepareUtterance({
      source: 'proactive',
      utteranceId: 'pro-muted',
      sentences: ['静音期间不应出声。'],
      generation: 2,
    })
    expect(mutedPro.speakAloud).toBe(false)
    expect(mutedPro.ttsEnabled).toBe(false)
  })

  it('T3: Physical parallel ASR/TTS never cuts speech on partial fragments (only R-5 emergency stop) and unified TurnArbitrator produces all 4 general decisions', async () => {
    const mod = await importFile(join(EXTERNAL_ROOT, 'amadeus-turn-manager', 'turn-engine.js'))
    const createTurnDuplexEngine = mod.createTurnDuplexEngine as (opts?: Record<string, unknown>) => {
      evaluateStreamingInput: (inp: Record<string, unknown>) => Record<string, unknown>
      arbitrateTurn: (inp: Record<string, unknown>) => Record<string, unknown>
    }
    const engine = createTurnDuplexEngine({ getCurrentGeneration: () => 3 })

    /* 1. Unformed partial speech while speaking MUST NOT cut TTS when deferUnformedPartial=true */
    const partialRes = engine.evaluateStreamingInput({
      partialText: '其实我觉得刚才那个地方',
      isSpeaking: true,
      deferUnformedPartial: true,
      generation: 3,
    })
    expect(partialRes.shouldInterrupt).toBe(false)
    expect(partialRes.reason).toBe('awaiting-semantic-arbitration')

    /* 2. R-5 explicit short stop word STILL cuts immediately even during partial stream */
    const r5Stop = engine.evaluateStreamingInput({
      partialText: '停下',
      isSpeaking: true,
      deferUnformedPartial: true,
      generation: 3,
    })
    expect(r5Stop.shouldInterrupt).toBe(true)
    expect(r5Stop.reason).toBe('explicit-stop-yield')

    /* 3. Unified TurnArbitrator 4 general decisions (zero task-specific mode switch): */
    /* (a) append-stream: continuous voice / next source segment during active speech */
    const dAppend = engine.arbitrateTurn({
      text: 'The second sentence continues our discussion about distributed consensus.',
      inputChannel: 'voice',
      isSpeaking: true,
      playedText: '第一句刚刚说到……',
      pendingQueueCount: 1,
    })
    expect(dAppend.decision).toBe('append-stream')
    expect(dAppend.shouldInterrupt).toBe(false)

    /* (b) queue-after-current: independent new text while current utterance is playing */
    const dQueue = engine.arbitrateTurn({
      text: '顺便问一下明天上海天气怎么样？',
      inputChannel: 'text',
      isSpeaking: true,
      isGenerating: false,
      playedText: '关于刚才的问题，核心结论是这样的。',
      pendingQueueCount: 0,
      hasActiveStreamContext: false,
    })
    expect(dQueue.decision).toBe('queue-after-current')
    expect(dQueue.shouldInterrupt).toBe(false)

    /* (c) merge-pending: rapid short text burst before current generation unfolds */
    const dMerge = engine.arbitrateTurn({
      text: '还有记得顺便看下日志',
      inputChannel: 'text',
      isSpeaking: false,
      isGenerating: true,
      playedText: '',
      msSinceLastInput: 900,
    })
    expect(dMerge.decision).toBe('merge-pending')
    expect(dMerge.shouldInterrupt).toBe(false)
    expect(dMerge.mergeWithPending).toBe(true)

    /* (d) interrupt-and-pivot: clear semantic correction/pivot */
    const dPivot = engine.arbitrateTurn({
      text: '不对，换个方向，别按刚才那个方案做了',
      inputChannel: 'voice',
      isSpeaking: true,
      playedText: '我们现在准备按旧方案执行',
    })
    expect(dPivot.decision).toBe('interrupt-and-pivot')
    expect(dPivot.shouldInterrupt).toBe(true)
  })

  it('T4: SubagentModelPoolRouter aligns with DSH native subagent-model-selection-settings, enforces pool boundaries, and EphemeralSessionRegistry auto-archives ONLY amadeus-temp sessions', async () => {
    const mod = await importFile(
      join(BUNDLE_ROOT, 'components', 'processing', 'session-orchestrator', 'subagent-pool-and-archive.js'),
    )
    const parseSubagentAllowedModelsFromYaml = mod.parseSubagentAllowedModelsFromYaml as (y: string) => {
      found: boolean
      enabled: boolean
      allowedModels: Array<{ provider: string; model: string }>
    }
    const createSubagentModelPoolRouter = mod.createSubagentModelPoolRouter as (opts: Record<string, unknown>) => {
      getEffectivePool: () => { source: string; models: Array<{ provider: string; model: string }> }
      routeModel: (inp: Record<string, unknown>) => Record<string, unknown>
    }
    const createEphemeralSessionRegistry = mod.createEphemeralSessionRegistry as (opts: Record<string, unknown>) => {
      registerEphemeral: (inp: Record<string, unknown>) => Record<string, unknown>
      isEphemeral: (sid: string) => boolean
      autoArchiveIfEligible: (inp: Record<string, unknown>) => Promise<Record<string, unknown>>
    }

    /* 1. Parses DSH native cordis.patch.yml subagent-model-selection-settings */
    const sampleYaml = `
- id: subagent-model-selection-settings
  name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"
  config:
    enabled: true
    allowedModels:
      - provider: shanghaitech
        model: deepseek-chat
      - provider: deepseek-account
        model: deepseek-flash
      - provider: shanghaitech2
        model: kimi
- id: subagent
  name: "@deepseek-ai/dsh-subagent"
`
    const parsed = parseSubagentAllowedModelsFromYaml(sampleYaml)
    expect(parsed.found).toBe(true)
    expect(parsed.allowedModels).toEqual([
      { provider: 'shanghaitech', model: 'deepseek-chat' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
      { provider: 'shanghaitech2', model: 'kimi' },
    ])

    /* 2. Routes strictly within pool & blocks out-of-pool model */
    const router = createSubagentModelPoolRouter({
      getSettings: () => ({ subagentAllowedModels: [], subagentAllowedModelsCustom: false }),
      getNativePool: () => ({ ok: true, sourcePath: 'cordis.patch.yml', enabled: true, allowedModels: parsed.allowedModels }),
    })
    const lightRoute = router.routeModel({ title: '检查状态', prompt: '简单查询状态' })
    expect(lightRoute.ok).toBe(true)
    expect(lightRoute.complexity).toBe('light')
    expect((lightRoute.routedModel as { model: string }).model).toBe('deepseek-flash')

    const outOfPool = router.routeModel({
      title: '深度架构调研',
      prompt: '深度调研并对比分析整个系统架构',
      requestedProvider: 'unauthorized-cloud',
      requestedModel: 'gpt-99-forbidden',
    })
    expect(outOfPool.ok).toBe(true)
    expect(outOfPool.rejectedRequestedModel).toBe('unauthorized-cloud/gpt-99-forbidden')
    expect(parsed.allowedModels.some((m) => m.provider === (outOfPool.routedModel as { provider: string }).provider && m.model === (outOfPool.routedModel as { model: string }).model)).toBe(true)

    /* 3. EphemeralSessionRegistry auto-archives ONLY amadeus-temp sessions and hard-blocks user-owned sessions */
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-ephemeral-'))
    try {
      const reg = createEphemeralSessionRegistry({ filePath: join(dir, 'ephemeral.json') })
      reg.registerEphemeral({
        sessionId: 'sess-temp-1',
        taskId: 'task-temp-1',
        title: '临时调研',
        routedModel: { provider: 'deepseek-account', model: 'deepseek-flash' },
      })
      const archivedCalls: string[] = []
      const archiveFn = async (sid: string) => {
        archivedCalls.push(sid)
        return { ok: true, archived: true }
      }

      /* User-owned legacy session MUST be protected */
      const userProtect = await reg.autoArchiveIfEligible({
        sessionId: 'sess-user-legacy-mc-java',
        conclusionWritten: true,
        needsHumanApproval: false,
        archiveFn,
      })
      expect(userProtect.archived).toBe(false)
      expect(userProtect.reason).toBe('user-owned-session-protected')
      expect(archivedCalls).toEqual([])

      /* HF-1: Default completion retains Amadeus session active during idle grace (NOT instantly archived) */
      const retainedDefault = await reg.autoArchiveIfEligible({
        sessionId: 'sess-temp-1',
        conclusionWritten: true,
        needsHumanApproval: false,
        archiveFn,
      })
      expect(retainedDefault.archived).toBe(false)
      expect(retainedDefault.reason).toBe('idle-grace-retained')
      expect(archivedCalls).toEqual([])

      /* Explicit archiveAfterIdleMs: 0 (one-off readonly probe) auto-archives ONLY amadeus-temp sessions */
      const tempArch = await reg.autoArchiveIfEligible({
        sessionId: 'sess-temp-1',
        conclusionWritten: true,
        needsHumanApproval: false,
        archiveAfterIdleMs: 0,
        archiveFn,
      })
      expect(tempArch.archived).toBe(true)
      expect(archivedCalls).toEqual(['sess-temp-1'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('T5: Live studio-bridge HTTP routes expose unified speech diagnostics, subagent model pool persistence, ephemeral auto-archive, and 4-decision TurnArbitrator', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-6items-bridge-'))
    const studioMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-live-studio', 'studio-bridge.js'))
    const turnMod = await importFile(join(EXTERNAL_ROOT, 'amadeus-turn-manager', 'index.js'))
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      root.plugin(turnMod as { apply: (ctx: Context, cfg?: Record<string, unknown>) => void }, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        ephemeralSessionsPath: join(tmpDir, 'ephemeral.json'),
        readNativeSubagentPool: () => ({
          ok: true,
          sourcePath: 'mock-cordis.patch.yml',
          enabled: true,
          allowedModels: [
            { provider: 'shanghaitech', model: 'deepseek-chat' },
            { provider: 'deepseek-account', model: 'deepseek-flash' },
          ],
        }),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Subagent model pool read + custom persistence */
      const poolRes = (await (await fetch(`${base}/api/dsh/subagent-models`)).json()) as {
        ok: boolean
        source: string
        effectiveAllowedModels: Array<{ provider: string; model: string }>
      }
      expect(poolRes.ok).toBe(true)
      expect(poolRes.source).toBe('dsh-native')
      expect(poolRes.effectiveAllowedModels.length).toBe(2)

      const savePool = (await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            subagentAllowedModels: [{ provider: 'deepseek-account', model: 'deepseek-flash' }],
            subagentAllowedModelsCustom: true,
          }),
        })
      ).json()) as { ok: boolean; settings: { subagentAllowedModels: Array<{ model: string }> } }
      expect(savePool.ok).toBe(true)
      expect(savePool.settings.subagentAllowedModels[0]!.model).toBe('deepseek-flash')

      /* Route preview enforces custom pool and blocks out-of-pool model */
      const preview = (await (
        await fetch(`${base}/api/sessions/ephemeral/route-preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: '临时检查',
            prompt: '检查一下配置',
            provider: 'forbidden',
            model: 'evil-model',
          }),
        })
      ).json()) as { ok: boolean; routedModel: { model: string }; rejectedRequestedModel: string }
      expect(preview.ok).toBe(true)
      expect(preview.routedModel.model).toBe('deepseek-flash')
      expect(preview.rejectedRequestedModel).toBe('forbidden/evil-model')

      /* Speech pipeline diagnostics + voice_state endpoint */
      const spDiag = (await (await fetch(`${base}/api/speech/pipeline/diagnostics`)).json()) as { ok: boolean; speechPipeline: unknown }
      expect(spDiag.ok).toBe(true)
      expect(spDiag.speechPipeline).toBeDefined()

      const vsRes = (await (
        await fetch(`${base}/api/voice/state`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ clientId: 'main-1', speaking: true, mouthLevel: 0.72 }),
        })
      ).json()) as { ok: boolean; speaking: boolean; mouthLevel: number }
      expect(vsRes.ok).toBe(true)
      expect(vsRes.speaking).toBe(true)
      expect(vsRes.mouthLevel).toBe(0.72)

      /* TurnArbitrator HTTP endpoint returns valid 4-decision vocabulary */
      const arbMerge = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: '顺便看下日志',
            inputChannel: 'text',
            isSpeaking: false,
            isGenerating: true,
            msSinceLastInput: 800,
          }),
        })
      ).json()) as { ok: boolean; decision: string; mergeWithPending: boolean }
      expect(arbMerge.ok).toBe(true)
      expect(arbMerge.decision).toBe('merge-pending')
      expect(arbMerge.mergeWithPending).toBe(true)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
