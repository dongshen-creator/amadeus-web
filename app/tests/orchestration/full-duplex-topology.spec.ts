/* End-to-end integration tests mounting all four external DSH bundles onto a real Cordis Context with AmadeusOrchestrationService. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import type { GrantSnapshot, JsonValue } from '../../src/orchestration/ir.ts'

const CORE_HOST_BUNDLE_DIR = '<AMADEUS_REPO>\\bundles\\amadeus-core-host'
const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'
const BUNDLE_NAMES = [
  'amadeus-cognition',
  'amadeus-voice-duplex',
  'amadeus-avatar-vision',
  'amadeus-sample-text',
  'amadeus-live-studio',
  'amadeus-stage-mic-in',
  'amadeus-stage-vad',
  'amadeus-stage-asr',
  'amadeus-stage-tts',
  'amadeus-stage-speaker',
  'amadeus-turn-manager',
  'amadeus-sensory-stream',
] as const

interface VoiceController {
  pushMicFrame(framePayload: Record<string, unknown>): { readonly ok: boolean; readonly code?: string }
  injectRawSpeakerChunk(
    chunkPayload: Record<string, unknown>,
    generation: number,
  ): { readonly ok: boolean; readonly code?: string }
  speakUtterance(
    utterance: Record<string, unknown>,
    opts?: { chunkCount?: number; chunkDelayMs?: number; speechAbortController?: AbortController },
  ): Promise<{ utteranceId: string; generation: number; emitted: number; aborted: boolean }>
  performBargeIn(reason: string, nowMs?: number): { nextGeneration: number; receipts: readonly { state: string }[] }
  metrics(): {
    speakerActive: boolean
    echoRefEnergy: number
    echoSuppressedCount: number
    bargeInCount: number
    ttsAbortedCount: number
    stoppedMidUtteranceCount: number
    droppedLateChunks: number
    playedChunks: readonly { utteranceId: string; chunkIndex: number; generation: number }[]
    transcripts: readonly { text: string; generation: number; bargeInTriggered: boolean }[]
    bargeInReceipts: readonly { state: string; requestMessageId: string; targetId: string }[]
  }
}

interface AvatarVisionController {
  avatarState(): {
    speaking: boolean
    mouthOpenY: number
    expression: string
    lastGeneration: number
    appliedFrames: number
    droppedStaleFrames: number
    bargeInResets: number
  }
  observeRawFrame(rawFrame: Record<string, unknown>): { readonly ok: boolean }
  visionMetrics(): {
    submittedObservations: readonly {
      observationId: string
      summary: string
      confidence: number
      provenanceKind: string
      accepted: boolean
      rawBytesContainedInWorkspace: boolean
    }[]
  }
}

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  const mod = (await import(pathToFileURL(entry).href)) as ExternalPluginModule
  return mod
}

function fullGrants(expiresAt: number): GrantSnapshot {
  return {
    revision: 1,
    principalId: 'local-user',
    expiresAt,
    capabilityRefs: [
      { id: 'cap.cognition.deliberation', version: '1.0.0' },
      { id: 'cap.cognition.speech-composer', version: '1.0.0' },
      { id: 'cap.voice.mic-in', version: '1.0.0' },
      { id: 'cap.voice.vad', version: '1.0.0' },
      { id: 'cap.voice.asr', version: '1.0.0' },
      { id: 'cap.voice.tts', version: '1.0.0' },
      { id: 'cap.voice.speaker', version: '1.0.0' },
      { id: 'cap.avatar.control', version: '1.0.0' },
      { id: 'cap.vision.observe', version: '1.0.0' },
      { id: 'cap.text.in', version: '1.0.0' },
      { id: 'cap.text.count', version: '1.0.0' },
      { id: 'cap.text.dedup', version: '1.0.0' },
      { id: 'cap.text.out', version: '1.0.0' },
    ],
    sourceIds: ['src.voice.mic', 'src.vision.camera', 'src.text.stdin'],
    pipelineIds: ['pipe-text-count', 'pipe-text-dedup', 'pipe-voice-cascade', 'pipe-bg-work', 'pipe-vision-speech'],
    networkIds: [],
    outputScopes: ['local-audio', 'local-avatar', 'local-text-out'],
  }
}

const ALL_CLASSIFICATIONS = [
  'local-text',
  'voice-audio-raw',
  'speech-transcript',
  'speech-intent',
  'speech-utterance',
  'voice-audio-out',
  'avatar-lipsync',
  'vision-summary',
] as const

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('waitFor timed out')
}

it('validates DSH bundle manifests, real entryListSchema patches, meta.detail file paths, icons, and pure ESM entries for core host and all ten external bundles', async () => {
  const cordisReq = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/cordis/package.json'))
  const includePath = cordisReq.resolve('@deepseek-ai/cordis-plugin-include')
  const { entryListSchema, applyEntryPatches } = (await import(pathToFileURL(includePath).href)) as {
    entryListSchema: unknown
    applyEntryPatches(data: unknown[], patches: unknown[], warn: (message: string) => void): { id?: string; name: string }[]
  }
  const yaml = (await import(pathToFileURL(createRequire(includePath).resolve('js-yaml')).href)) as {
    load(text: string, options: { schema: unknown }): unknown
  }

  const allDirs = [CORE_HOST_BUNDLE_DIR, ...BUNDLE_NAMES.map((n) => join(EXTERNAL_BUNDLE_ROOT, n))]
  const seenRowIds = new Set<string>()

  for (const dir of allDirs) {
    const pkgPath = join(dir, 'package.json')
    const patchPath = join(dir, 'cordis.patch.yml')
    const enPath = join(dir, 'locale', 'en.json')
    const zhPath = join(dir, 'locale', 'zh.json')
    const iconPath = join(dir, 'icon.svg')
    const detailPath = join(dir, 'docs', 'DETAIL.md')
    const entryPath = join(dir, 'index.js')

    for (const p of [pkgPath, patchPath, enPath, zhPath, iconPath, detailPath, entryPath]) {
      expect(existsSync(p), `missing ${p}`).toBe(true)
    }

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      name: string
      type: string
      license: string
      dsh?: { bundle?: { patch?: string } }
    }
    expect(pkg.type).toBe('module')
    expect(pkg.license).toBe('MIT')
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml')

    /* Validate cordis.patch.yml using the exact Cordis entryListSchema DSH Loader uses. */
    const patchText = readFileSync(patchPath, 'utf8')
    const parsedPatches = yaml.load(patchText, { schema: entryListSchema }) as unknown[]
    const warnings: string[] = []
    const rows = applyEntryPatches([], parsedPatches, (msg) => warnings.push(msg))
    expect(warnings, `patch warnings in ${patchPath}`).toEqual([])
    expect(rows.length).toBeGreaterThanOrEqual(1)
    for (const row of rows) {
      expect(row.name).toBe(pkg.name)
      expect(typeof row.id).toBe('string')
      expect(seenRowIds.has(row.id!)).toBe(false)
      seenRowIds.add(row.id!)
    }

    /* Validate meta.detail is a valid relative file path pointing to an existing document under 1 MiB. */
    const en = JSON.parse(readFileSync(enPath, 'utf8')) as { meta: { title: string; description: string; detail: string } }
    const zh = JSON.parse(readFileSync(zhPath, 'utf8')) as { meta: { title: string; description: string; detail: string } }
    expect(en.meta.title.length).toBeGreaterThan(0)
    expect(en.meta.description.length).toBeGreaterThan(0)
    expect(en.meta.detail).toBe('docs/DETAIL.md')
    expect(zh.meta.title.length).toBeGreaterThan(0)
    expect(zh.meta.detail).toBe('docs/DETAIL.md')
    expect(existsSync(join(dir, en.meta.detail))).toBe(true)
    expect(statSync(join(dir, en.meta.detail)).size).toBeLessThan(1024 * 1024)
    expect(statSync(iconPath).size).toBeLessThanOrEqual(256 * 1024)

    const mod = (await import(pathToFileURL(entryPath).href)) as Record<string, unknown>
    expect(typeof mod['apply'] === 'function' || typeof mod['default'] === 'function').toBe(true)
  }
})

async function mountModularVoiceStages(
  root: Context,
  opts?: { chunkDelayMs?: number },
): Promise<VoiceController> {
  const [micMod, vadMod, asrMod, ttsMod, speakerMod] = await Promise.all([
    importBundle('amadeus-stage-mic-in'),
    importBundle('amadeus-stage-vad'),
    importBundle('amadeus-stage-asr'),
    importBundle('amadeus-stage-tts'),
    importBundle('amadeus-stage-speaker'),
  ])
  await root.plugin(micMod)
  await root.plugin(vadMod)
  await root.plugin(asrMod)
  await root.plugin(ttsMod, opts?.chunkDelayMs !== undefined ? { chunkDelayMs: opts.chunkDelayMs } : undefined)
  await root.plugin(speakerMod)

  const mic = root.amadeus.getRuntimeHandle<{ pushMicFrame(p: Record<string, unknown>): { ok: boolean; code?: string } }>('voice:stage-mic-in')!
  const vad = root.amadeus.getRuntimeHandle<{
    performBargeIn(reason: string, nowMs?: number): { nextGeneration: number; receipts: readonly { state: string }[] }
    metrics(): { echoSuppressedCount: number; bargeInCount: number; bargeInReceipts: readonly { state: string; requestMessageId: string; targetId: string }[] }
  }>('voice:stage-vad')!
  const asr = root.amadeus.getRuntimeHandle<{
    transcripts(): readonly { text: string; generation: number; bargeInTriggered: boolean }[]
  }>('voice:stage-asr')!
  const tts = root.amadeus.getRuntimeHandle<{
    speakUtterance(
      u: Record<string, unknown>,
      o?: { chunkCount?: number; chunkDelayMs?: number; speechAbortController?: AbortController },
    ): Promise<{ utteranceId: string; generation: number; emitted: number; aborted: boolean }>
    metrics(): { ttsAbortedCount: number }
  }>('voice:stage-tts')!
  const speaker = root.amadeus.getRuntimeHandle<{
    injectRawSpeakerChunk(c: Record<string, unknown>, g: number): { ok: boolean; code?: string }
    metrics(): {
      speakerActive: boolean
      echoRefEnergy: number
      stoppedMidUtteranceCount: number
      droppedLateChunks: number
      playedChunks: readonly { utteranceId: string; chunkIndex: number; generation: number }[]
    }
  }>('voice:stage-speaker')!

  return {
    pushMicFrame: (p) => mic.pushMicFrame(p),
    injectRawSpeakerChunk: (c, g) => speaker.injectRawSpeakerChunk(c, g),
    speakUtterance: (u, o) => tts.speakUtterance(u, o),
    performBargeIn: (r, nowMs) => vad.performBargeIn(r, nowMs),
    metrics: () => {
      const vm = vad.metrics()
      const tm = tts.metrics()
      const sm = speaker.metrics()
      return {
        speakerActive: sm.speakerActive,
        echoRefEnergy: sm.echoRefEnergy,
        echoSuppressedCount: vm.echoSuppressedCount,
        bargeInCount: vm.bargeInCount,
        ttsAbortedCount: tm.ttsAbortedCount,
        stoppedMidUtteranceCount: sm.stoppedMidUtteranceCount,
        droppedLateChunks: sm.droppedLateChunks,
        playedChunks: sm.playedChunks,
        transcripts: asr.transcripts(),
        bargeInReceipts: vm.bargeInReceipts,
      }
    },
  }
}

it('dynamically assembles both local text dual-goals and the 7-node voice-cognition-speaker pipeline on the unmodified core', async () => {
  const [cognitionMod, avatarMod, textMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-sample-text'),
  ])

  const textOutputs: string[] = []
  let avatarCtrl: AvatarVisionController | undefined

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    await mountModularVoiceStages(root)
    await root.plugin(avatarMod, {
      onReady: (c: AvatarVisionController) => {
        avatarCtrl = c
      },
    })
    await root.plugin(textMod, {
      onOutput: (text: string) => {
        textOutputs.push(text)
      },
    })

    const amadeus = root.amadeus
    /* 2 cognition + 5 voice + 2 avatar/vision + 4 sample-text = 13 independent components. */
    expect(amadeus.registeredComponentCount()).toBe(13)

    const nowMs = Date.now()
    const grants = fullGrants(nowMs + 3_600_000)

    /* Domain 1a: text count (red, red, blue -> red: 2, blue: 1). */
    const countRes = await amadeus.assembleAndExecute(
      {
        goalId: 'goal-text-count',
        targetPipelineId: 'pipe-text-count',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.text.tokens',
        requiredOutputEventType: 'evt.text.counted',
        requiredOutputScope: 'local-text-out',
        createdBy: 'model',
      },
      {
        runId: 'run-text-count',
        lineageId: 'lin-text',
        grants,
        classificationIds: ALL_CLASSIFICATIONS,
        nowMs,
        initialInputs: { rawText: { text: 'red, red, blue' } },
      },
    )
    expect(countRes.assembled.ok, JSON.stringify(countRes.assembled)).toBe(true)
    expect(countRes.runState?.status).toBe('succeeded')
    expect(textOutputs[0]).toBe('red: 2, blue: 1')

    /* Domain 1b: text dedup (red, red, blue -> red, blue). */
    const dedupRes = await amadeus.assembleAndExecute(
      {
        goalId: 'goal-text-dedup',
        targetPipelineId: 'pipe-text-dedup',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.text.tokens',
        requiredOutputEventType: 'evt.text.deduped',
        requiredOutputScope: 'local-text-out',
        createdBy: 'model',
      },
      {
        runId: 'run-text-dedup',
        lineageId: 'lin-text',
        grants,
        classificationIds: ALL_CLASSIFICATIONS,
        nowMs,
        initialInputs: { rawText: { text: 'red, red, blue' } },
      },
    )
    expect(dedupRes.assembled.ok).toBe(true)
    expect(dedupRes.runState?.status).toBe('succeeded')
    expect(textOutputs[1]).toBe('red, blue')

    /* Domain 2: full 7-node voice + deliberation + speech-composer + tts + speaker pipeline (NO hand-written graph). */
    const voiceRes = await amadeus.assembleAndExecute(
      {
        goalId: 'goal-voice-cascade',
        targetPipelineId: 'pipe-voice-cascade',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.voice.audio-frame',
        requiredOutputScope: 'local-audio',
        requiredCapabilities: ['cap.cognition.deliberation', 'cap.cognition.speech-composer'],
        createdBy: 'model',
      },
      {
        runId: 'run-voice-cascade',
        lineageId: 'lin-voice',
        grants,
        classificationIds: ALL_CLASSIFICATIONS,
        nowMs,
        initialInputs: {
          rawCapture: {
            frameId: 'mic-frame-1',
            pcmEnergy: 0.72,
            sampleRateHz: 16000,
            durationMs: 250,
            textHint: '你好 Amadeus，汇报一下状态',
            correlationId: 'corr-voice-1',
            generation: amadeus.currentGeneration(),
          },
        },
      },
    )

    expect(voiceRes.assembled.ok).toBe(true)
    if (voiceRes.assembled.ok) {
      expect(voiceRes.assembled.selectedCapabilities).toEqual([
        'cap.voice.mic-in',
        'cap.voice.vad',
        'cap.voice.asr',
        'cap.cognition.deliberation',
        'cap.cognition.speech-composer',
        'cap.voice.tts',
        'cap.voice.speaker',
      ])
    }
    expect(voiceRes.runState?.status).toBe('succeeded')

    /* Verify deliberation emitted speechIntent (never speaker audio) and speech-composer emitted provenance-tagged utterance. */
    const delibOut = voiceRes.outputs?.['n3-amadeus-deliberation'] as
      | Readonly<Record<string, Record<string, JsonValue>>>
      | undefined
    expect(delibOut?.['speechIntent']?.['recommendedAction']).toBe('speak-response')

    const speechOut = voiceRes.outputs?.['n4-amadeus-speech-composer'] as
      | Readonly<Record<string, Record<string, JsonValue>>>
      | undefined
    expect(speechOut?.['utterance']?.['provenanceKind']).toBe('candidate')
    expect(speechOut?.['utterance']?.['originId']).toBe('amadeus-speech-composer')

    /* Avatar control received lip-sync frame from speaker playback. */
    expect(avatarCtrl?.avatarState().appliedFrames).toBeGreaterThanOrEqual(1)
  } finally {
    await root.fiber.dispose()
  }
})

it('proves concurrent full-duplex echo suppression, mid-utterance barge-in with three-state receipts, late-chunk drop, avatar reset, and non-starving background work', async () => {
  const [cognitionMod, avatarMod, textMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-sample-text'),
  ])

  let voiceCtrl: VoiceController | undefined
  let avatarCtrl: AvatarVisionController | undefined
  const textOutputs: string[] = []

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    voiceCtrl = await mountModularVoiceStages(root, { chunkDelayMs: 25 })
    await root.plugin(avatarMod, {
      onReady: (c: AvatarVisionController) => {
        avatarCtrl = c
      },
    })
    await root.plugin(textMod, {
      onOutput: (text: string) => {
        textOutputs.push(text)
      },
    })

    expect(voiceCtrl).toBeDefined()
    expect(avatarCtrl).toBeDefined()

    const amadeus = root.amadeus
    const initialGen = amadeus.currentGeneration()
    const speechAbort = new AbortController()

    /* Start concurrent 6-chunk TTS -> Speaker playback (with avatar lip-sync & echo reference). */
    const playbackPromise = voiceCtrl!.speakUtterance(
      {
        utteranceId: 'utt-long-1',
        text: 'One two three four five six long explanation that should be interrupted cleanly',
        emotion: 'happy',
        correlationId: 'corr-duplex-1',
        generation: initialGen,
      },
      { chunkCount: 6, chunkDelayMs: 25, speechAbortController: speechAbort },
    )

    /* Launch an independent background work pipeline concurrently while voice is active. */
    const nowMs = Date.now()
    const bgWorkPromise = amadeus.assembleAndExecute(
      {
        goalId: 'goal-bg-work',
        targetPipelineId: 'pipe-bg-work',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.text.tokens',
        requiredOutputEventType: 'evt.text.counted',
        requiredOutputScope: 'local-text-out',
        createdBy: 'model',
      },
      {
        runId: 'run-bg-work',
        lineageId: 'lin-bg',
        grants: fullGrants(nowMs + 3_600_000),
        classificationIds: ALL_CLASSIFICATIONS,
        nowMs,
        initialInputs: { rawText: { text: 'alpha, beta, alpha' } },
      },
    )

    /* Wait until speaker is actively playing and avatar mouth is open. */
    await waitFor(() => voiceCtrl!.metrics().speakerActive && avatarCtrl!.avatarState().speaking)
    expect(avatarCtrl!.avatarState().mouthOpenY).toBeGreaterThan(0)

    /* Step 1: Inject self-echo mic frame (energy below echoRefEnergy * 0.85 + 0.05) -> MUST be suppressed, NOT barge in. */
    voiceCtrl!.pushMicFrame({
      pcmEnergy: 0.28,
      textHint: 'self echo from speaker',
      correlationId: 'corr-echo',
    })
    expect(voiceCtrl!.metrics().echoSuppressedCount).toBe(1)
    expect(voiceCtrl!.metrics().bargeInCount).toBe(0)
    expect(voiceCtrl!.metrics().speakerActive).toBe(true)

    /* Step 2: Inject real user barge-in mic frame while speaker is still playing! */
    voiceCtrl!.pushMicFrame({
      pcmEnergy: 0.92,
      textHint: '先别念了，改成简短总结',
      correlationId: 'corr-barge-in',
    })

    const [playbackRes, bgRes] = await Promise.all([playbackPromise, bgWorkPromise])

    /* Verify mid-utterance stop + speech/TTS cancellation. */
    expect(playbackRes.aborted).toBe(true)
    expect(playbackRes.emitted).toBeLessThan(6)
    expect(speechAbort.signal.aborted).toBe(true)

    const newGen = amadeus.currentGeneration()
    expect(newGen).toBeGreaterThan(initialGen)

    const m = voiceCtrl!.metrics()
    expect(m.bargeInCount).toBe(1)
    expect(m.stoppedMidUtteranceCount).toBe(1)
    expect(m.ttsAbortedCount).toBeGreaterThanOrEqual(1)
    expect(m.speakerActive).toBe(false)

    /* Verify distinct three-state control receipts (receive / control-applied / quiescent). */
    const receiptStates = new Set(m.bargeInReceipts.map((r) => r.state))
    expect(receiptStates.has('receive')).toBe(true)
    expect(receiptStates.has('control-applied')).toBe(true)
    expect(receiptStates.has('quiescent')).toBe(true)

    /* Verify avatar mouth immediately reset to 0 and stopped speaking. */
    const av = avatarCtrl!.avatarState()
    expect(av.speaking).toBe(false)
    expect(av.mouthOpenY).toBe(0)
    expect(av.bargeInResets).toBeGreaterThanOrEqual(1)

    /* Verify user's barge-in utterance was transcribed under the NEW generation. */
    expect(m.transcripts.length).toBeGreaterThanOrEqual(1)
    const latestTranscript = m.transcripts[m.transcripts.length - 1]!
    expect(latestTranscript.text).toBe('先别念了，改成简短总结')
    expect(latestTranscript.generation).toBe(newGen)
    expect(latestTranscript.bargeInTriggered).toBe(true)

    /* Step 3: Late old-generation audio chunk arrives AFTER barge-in -> MUST be rejected & NEVER played. */
    const playedBeforeLate = voiceCtrl!.metrics().playedChunks.length
    const lateRes = voiceCtrl!.injectRawSpeakerChunk(
      {
        utteranceId: 'utt-long-1',
        chunkIndex: 5,
        totalChunks: 6,
        rmsEnergy: 0.5,
        emotion: 'happy',
        textSlice: 'stale-late-audio',
        correlationId: 'corr-duplex-1',
        generation: initialGen,
      },
      initialGen,
    )
    expect(lateRes.ok).toBe(false)
    expect(lateRes.code).toBe('stale-generation')
    expect(voiceCtrl!.metrics().droppedLateChunks).toBeGreaterThanOrEqual(1)
    expect(voiceCtrl!.metrics().playedChunks.length).toBe(playedBeforeLate)

    /* Step 4: Background work completed cleanly without starvation or accidental cancellation. */
    expect(bgRes.assembled.ok).toBe(true)
    expect(bgRes.runState?.status).toBe('succeeded')
    expect(textOutputs).toContain('alpha: 2, beta: 1')
  } finally {
    await root.fiber.dispose()
  }
})

it('enforces projection-only speech prompts, non-fact vision inference with confidence, raw-image isolation, and clean Cordis disposal', async () => {
  const [cognitionMod, avatarMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
  ])

  const capturedPrompts: string[] = []
  let avatarCtrl: AvatarVisionController | undefined

  const root = new Context()
  await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
  await root.plugin(cognitionMod, {
    allowedSpeechClassifications: ['local-text', 'speech-transcript', 'speech-intent', 'vision-summary'],
    onSpeechPromptBuilt: (prompt: string) => {
      capturedPrompts.push(prompt)
    },
  })
  await mountModularVoiceStages(root)
  await root.plugin(avatarMod, {
    onReady: (c: AvatarVisionController) => {
      avatarCtrl = c
    },
  })

  const amadeus = root.amadeus
  const nowMs = Date.now()
  const gen = amadeus.currentGeneration()

  /* Register an internal private tool participant and submit a disallowed secret/log item to Workspace. */
  const unregPrivate = amadeus.workspace.registerParticipant({
    participantId: 'private-audit-tool',
    principalId: 'local-user',
    allowedClassifications: ['internal-secret-log'],
    audienceScopes: ['internal-audit'],
    supportedOps: ['context'],
    maxPending: 8,
    maxPayloadBytes: 4096,
  })
  expect(unregPrivate.ok).toBe(true)

  const privSubmit = amadeus.workspace.submitSituationItem(
    {
      protocolVersion: '1.0.0',
      messageId: 'msg-priv-1',
      correlationId: 'corr-priv-1',
      causationId: null,
      participantId: 'private-audit-tool',
      principalId: 'local-user',
      sessionId: null,
      personaId: 'amadeus',
      generation: gen,
      taskId: null,
      taskRevision: null,
      frameRevision: amadeus.workspace.snapshot().frameRevision,
      occurredAt: nowMs,
      recordedAt: nowMs,
      expiresAt: nowMs + 60_000,
      kind: 'context',
      classification: 'internal-secret-log',
      provenance: {
        kind: 'tool',
        originId: 'private-audit-tool',
        evidenceIds: ['ev-priv-1'],
        summary: 'SENSITIVE_INTERNAL_TOOL_LOG_NEVER_SPEAK_XYZ',
      },
      payload: {
        itemId: 'item-priv-1',
        subject: 'internal-log',
        validFrom: nowMs,
        validUntil: nowMs + 60_000,
        status: 'active',
      },
    },
    nowMs,
  )
  expect(privSubmit.ok).toBe(true)

  /* Feed raw camera image bytes into vision-observer -> raw bytes stay on private edge, Workspace gets inference + confidence only. */
  const RAW_SENTINEL = 'RAW_IMAGE_BYTES_DO_NOT_BROADCAST_12345'
  const visPush = avatarCtrl!.observeRawFrame({
    frameId: 'cam-frame-1',
    width: 320,
    height: 240,
    rawImageBase64: `data:image/jpeg;base64,${RAW_SENTINEL}`,
    descriptionHint: 'Person sitting near a bright monitor',
    confidence: 0.81,
    correlationId: 'corr-vis-1',
  })
  expect(visPush.ok).toBe(true)

  const wsSnapshot = amadeus.workspace.snapshot()
  const serializedWorkspace = JSON.stringify(wsSnapshot)
  expect(serializedWorkspace).not.toContain(RAW_SENTINEL)

  const visionSituation = wsSnapshot.situation.find((s) => s.classification === 'vision-summary')
  expect(visionSituation).toBeDefined()
  expect(visionSituation?.provenance.kind).toBe('inference')
  expect(visionSituation?.provenance.confidence).toBe(0.81)

  /* Execute deliberation -> speech-composer asking what Amadeus sees. */
  const res = await amadeus.assembleAndExecute(
    {
      goalId: 'goal-vision-speech',
      targetPipelineId: 'pipe-vision-speech',
      targetVersion: '1.0.0',
      requiredInputEventType: 'evt.voice.audio-frame',
      requiredOutputScope: 'local-audio',
      requiredCapabilities: ['cap.cognition.deliberation', 'cap.cognition.speech-composer'],
      createdBy: 'model',
    },
    {
      runId: 'run-vision-speech',
      lineageId: 'lin-vis-speech',
      grants: fullGrants(nowMs + 3_600_000),
      classificationIds: ALL_CLASSIFICATIONS,
      nowMs,
      initialInputs: {
        rawCapture: {
          frameId: 'mic-vis-1',
          pcmEnergy: 0.75,
          sampleRateHz: 16000,
          durationMs: 200,
          textHint: '你现在看到什么画面了？',
          correlationId: 'corr-vis-speech',
          generation: gen,
        },
      },
    },
  )
  expect(res.assembled.ok, JSON.stringify(res.assembled)).toBe(true)
  expect(res.runState?.status).toBe('succeeded')

  /* Speech prompt MUST include authorized vision inference summary and MUST NOT leak private tool log or raw image bytes. */
  expect(capturedPrompts.length).toBe(1)
  const prompt = capturedPrompts[0]!
  expect(prompt).toContain('Person sitting near a bright monitor')
  expect(prompt).toContain('[inference]')
  expect(prompt).not.toContain('SENSITIVE_INTERNAL_TOOL_LOG_NEVER_SPEAK_XYZ')
  expect(prompt).not.toContain(RAW_SENTINEL)

  /* Clean Cordis fiber disposal: all components unregistered and edges disposed with zero listener leaks. */
  const micEdge = amadeus.getEdge('edge.voice.mic-to-vad')
  const rawVisEdge = amadeus.getEdge('edge.vision.raw-frames')
  expect(micEdge).toBeDefined()
  expect(rawVisEdge).toBeDefined()

  await root.fiber.dispose()

  expect(amadeus.registeredComponentCount()).toBe(0)
  expect(micEdge?.metrics().disposed).toBe(true)
  expect(rawVisEdge?.metrics().disposed).toBe(true)
})

it('serves Amadeus Live Studio HTTP/SSE bridge over real Cordis context with streaming chat, vision isolation, barge-in receipts, and stale-generation TTS 409 rejection', async () => {
  const [cognitionMod, avatarMod, textMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-sample-text'),
    importBundle('amadeus-live-studio'),
  ])

  let voiceCtrl: VoiceController | undefined
  let avatarCtrl: AvatarVisionController | undefined
  let boundPort = 0

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    voiceCtrl = await mountModularVoiceStages(root)
    await root.plugin(avatarMod, {
      onReady: (c: AvatarVisionController) => {
        avatarCtrl = c
      },
    })
    await root.plugin(textMod)

    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        getVoiceController: () => voiceCtrl,
        getAvatarController: () => avatarCtrl,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const base = `http://127.0.0.1:${boundPort}`

    /* 1. Studio HTML page loads cleanly in DeepSeek style with SVG icons (zero emoji buttons) */
    const htmlRes = await fetch(`${base}/`)
    expect(htmlRes.status).toBe(200)
    const htmlText = await htmlRes.text()
    expect(htmlText).toContain('Amadeus · DeepSeek Harness')
    expect(htmlText).toContain('api/avatar-assets')

    /* 2. State endpoint reflects all 18 registered components (including amadeus-ambient-telemetry & amadeus-dsh-session-stream) */
    const stateRes = await fetch(`${base}/api/state`)
    expect(stateRes.status).toBe(200)
    const stateJson = (await stateRes.json()) as {
      generation: number
      registeredComponentCount: number
    }
    expect(stateJson.registeredComponentCount).toBe(18)
    const gen1 = stateJson.generation

    /* 3. Manual single-frame vision submission isolates raw image bytes off Workspace */
    const RAW_MARKER = 'STUDIO_RAW_CAM_SECRET_MARKER_998877'
    const visRes = await fetch(`${base}/api/vision/frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        width: 320,
        height: 240,
        imageDataUrl: `data:image/jpeg;base64,${RAW_MARKER}`,
        descriptionHint: 'Desk with mechanical keyboard and warm lamp',
        confidence: 0.77,
      }),
    })
    expect(visRes.status).toBe(200)
    const visJson = (await visRes.json()) as { ok: boolean; provenanceKind: string; rawImageBroadcastedToWorkspace: boolean }
    expect(visJson.ok).toBe(true)
    expect(visJson.provenanceKind).toBe('inference')
    expect(visJson.rawImageBroadcastedToWorkspace).toBe(false)
    expect(JSON.stringify(root.amadeus.workspace.snapshot())).not.toContain(RAW_MARKER)

    /* 4. Streaming chat endpoint emits meta + sentence + done SSE events referencing vision inference */
    const chatRes = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你刚刚看到什么画面了？', llmConfig: { mode: 'demo' } }),
    })
    expect(chatRes.status).toBe(200)
    const sseBody = await chatRes.text()
    expect(sseBody).toContain('event: meta')
    expect(sseBody).toContain('event: avatar_action')
    expect(sseBody).toContain('event: sentence')
    expect(sseBody).toContain('event: done')
    expect(sseBody).not.toContain('[exp:')
    expect(sseBody).not.toContain('[mot:')
    expect(sseBody).toContain('Desk with mechanical keyboard')

    /* 5. Barge-in advances generation and emits distinct receive / control-applied / quiescent receipts */
    const bargeRes = await fetch(`${base}/api/barge-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'live-user-interrupt' }),
    })
    expect(bargeRes.status).toBe(200)
    const bargeJson = (await bargeRes.json()) as {
      ok: boolean
      nextGeneration: number
      receipts: readonly { state: string }[]
    }
    expect(bargeJson.ok).toBe(true)
    expect(bargeJson.nextGeneration).toBeGreaterThan(gen1)
    const states = new Set(bargeJson.receipts.map((r) => r.state))
    expect(states.has('receive')).toBe(true)
    expect(states.has('control-applied')).toBe(true)
    expect(states.has('quiescent')).toBe(true)

    /* 6. Stale old-generation TTS synthesis request is mechanically rejected with 409 Conflict */
    const staleTtsRes = await fetch(`${base}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'stale utterance',
        generation: gen1,
        ttsConfig: { provider: 'openai-compat', apiKey: 'test-never-sent' },
      }),
    })
    expect(staleTtsRes.status).toBe(409)
    const staleJson = (await staleTtsRes.json()) as { code: string }
    expect(staleJson.code).toBe('stale-generation')
  } finally {
    await root.fiber.dispose()
  }
})

it('proves decoupled stage bundles recombine into voice dictation without TTS/cognition AND auto-discover via ctx.amadeus in full-duplex mode with zero glue callbacks', async () => {
  const coreHostMod = (await import(pathToFileURL(join(CORE_HOST_BUNDLE_DIR, 'index.js')).href)) as ExternalPluginModule
  const [micMod, vadMod, asrMod, ttsMod, speakerMod, cognitionMod, avatarMod, textMod, studioMod] = await Promise.all([
    importBundle('amadeus-stage-mic-in'),
    importBundle('amadeus-stage-vad'),
    importBundle('amadeus-stage-asr'),
    importBundle('amadeus-stage-tts'),
    importBundle('amadeus-stage-speaker'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-sample-text'),
    importBundle('amadeus-live-studio'),
  ])

  /* Recombination A: Voice dictation (mic-in -> vad -> asr -> text-out) with ZERO cognition/tts/speaker mounted! */
  const dictationOutputs: string[] = []
  const dictationRoot = new Context()
  try {
    await dictationRoot.plugin(coreHostMod, { principalId: 'local-user', personaId: 'amadeus' })
    await dictationRoot.plugin(micMod)
    await dictationRoot.plugin(vadMod)
    await dictationRoot.plugin(asrMod)
    await dictationRoot.plugin(textMod, {
      onOutput: (text: string) => dictationOutputs.push(text),
    })

    const nowMs = Date.now()
    const dictRes = await dictationRoot.amadeus.assembleAndExecute(
      {
        goalId: 'goal-voice-dictation',
        targetPipelineId: 'pipe-voice-dictation',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.voice.audio-frame',
        requiredOutputEventType: 'evt.voice.transcript',
        requiredOutputScope: 'local-text-out',
        createdBy: 'model',
      },
      {
        runId: 'run-dictation-1',
        lineageId: 'lin-dictation',
        grants: {
          ...fullGrants(nowMs + 3_600_000),
          pipelineIds: ['pipe-voice-dictation'],
        },
        classificationIds: ALL_CLASSIFICATIONS,
        nowMs,
        initialInputs: {
          rawCapture: {
            frameId: 'dict-mic-1',
            pcmEnergy: 0.78,
            sampleRateHz: 16000,
            durationMs: 220,
            textHint: '今天下午三点召开架构评审会',
            correlationId: 'corr-dict-1',
            generation: dictationRoot.amadeus.currentGeneration(),
          },
        },
      },
    )
    expect(dictRes.assembled.ok).toBe(true)
    if (dictRes.assembled.ok) {
      expect(dictRes.assembled.selectedCapabilities).toEqual([
        'cap.voice.mic-in',
        'cap.voice.vad',
        'cap.voice.asr',
        'cap.text.out',
      ])
    }
    expect(dictRes.runState?.status).toBe('succeeded')
    expect(dictationOutputs).toEqual(['今天下午三点召开架构评审会'])
  } finally {
    await dictationRoot.fiber.dispose()
  }

  /* Recombination B: Full-duplex across 5 separate voice stage bundles + live studio auto-discovery (ZERO glue callbacks). */
  let boundPort = 0
  const fullRoot = new Context()
  try {
    await fullRoot.plugin(coreHostMod, { principalId: 'local-user', personaId: 'amadeus' })
    await fullRoot.plugin(micMod)
    await fullRoot.plugin(vadMod)
    await fullRoot.plugin(asrMod)
    await fullRoot.plugin(cognitionMod)
    await fullRoot.plugin(ttsMod, { chunkDelayMs: 25 })
    await fullRoot.plugin(speakerMod)
    await fullRoot.plugin(avatarMod)
    await fullRoot.plugin(textMod)

    /* Mount amadeus-live-studio WITHOUT passing getVoiceController/getAvatarController! */
    await new Promise<void>((resolve, reject) => {
      void fullRoot.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        onListening: (addr: { port: number }) => {
          boundPort = addr.port
          resolve()
        },
        onError: reject,
      })
    })

    const amadeus = fullRoot.amadeus
    expect(amadeus.registeredComponentCount()).toBe(18)

    const micHandle = amadeus.getRuntimeHandle<{ pushMicFrame(p: Record<string, unknown>): { ok: boolean } }>('voice:stage-mic-in')!
    const ttsHandle = amadeus.getRuntimeHandle<{
      speakUtterance(u: Record<string, unknown>, opts?: { chunkCount?: number; chunkDelayMs?: number }): Promise<{ emitted: number; aborted: boolean }>
    }>('voice:stage-tts')!
    const speakerHandle = amadeus.getRuntimeHandle<{
      echoRef(): { speakerActive: boolean; echoRefEnergy: number }
      injectRawSpeakerChunk(c: Record<string, unknown>, g: number): { ok: boolean; code?: string }
      metrics(): { droppedLateChunks: number; stoppedMidUtteranceCount: number }
    }>('voice:stage-speaker')!
    const vadHandle = amadeus.getRuntimeHandle<{
      metrics(): { echoSuppressedCount: number; bargeInCount: number; bargeInReceipts: readonly { state: string }[] }
    }>('voice:stage-vad')!
    const avatarHandle = amadeus.getRuntimeHandle<AvatarVisionController>('avatar-vision:controller')!

    const gen0 = amadeus.currentGeneration()
    const playPromise = ttsHandle.speakUtterance(
      { utteranceId: 'utt-stage-1', text: 'One two three four five six', emotion: 'happy', correlationId: 'c1', generation: gen0 },
      { chunkCount: 6, chunkDelayMs: 25 },
    )
    await waitFor(() => speakerHandle.echoRef().speakerActive && avatarHandle.avatarState().speaking)

    /* Echo suppressed across separate mic-in -> vad <- speaker bundles */
    micHandle.pushMicFrame({ pcmEnergy: 0.25, textHint: 'echo' })
    expect(vadHandle.metrics().echoSuppressedCount).toBe(1)
    expect(vadHandle.metrics().bargeInCount).toBe(0)

    /* Real barge-in across separate mic-in -> vad -> tts/speaker/avatar bundles */
    micHandle.pushMicFrame({ pcmEnergy: 0.94, textHint: '换个话题聊架构' })
    const playRes = await playPromise
    expect(playRes.aborted).toBe(true)
    expect(playRes.emitted).toBeLessThan(6)
    expect(avatarHandle.avatarState().speaking).toBe(false)
    expect(avatarHandle.avatarState().mouthOpenY).toBe(0)

    const late = speakerHandle.injectRawSpeakerChunk({ utteranceId: 'utt-stage-1', chunkIndex: 5, totalChunks: 6 }, gen0)
    expect(late.ok).toBe(false)
    expect(late.code).toBe('stale-generation')

    /* Studio HTTP /api/state automatically discovered decoupled voice & avatar handles with zero glue! */
    const stateRes = await fetch(`http://127.0.0.1:${boundPort}/api/state`)
    expect(stateRes.status).toBe(200)
    const stateJson = (await stateRes.json()) as {
      registeredComponentCount: number
      voice: { bargeInCount: number; droppedLateChunks: number } | null
      avatar: { bargeInResets: number } | null
    }
    expect(stateJson.registeredComponentCount).toBe(18)
    expect(stateJson.voice?.bargeInCount).toBe(1)
    expect(stateJson.voice?.droppedLateChunks).toBeGreaterThanOrEqual(1)
    expect(stateJson.avatar?.bargeInResets).toBeGreaterThanOrEqual(1)
  } finally {
    await fullRoot.fiber.dispose()
  }
})
