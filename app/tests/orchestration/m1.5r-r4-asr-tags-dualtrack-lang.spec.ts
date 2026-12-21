/* M1.5-R4 Polish Addendum RED -> GREEN Behavioral Test Suite:
 * R4P-A: Streaming ASR audio cursor advance (~220ms overlap) + suffix-prefix/fuzzy deduplication (eliminating whole-sentence repeats on tail revision) + overwrite-only interimText + latency/dedup telemetry
 * R4P-B: Bare expression/motion bracket tag interception ([smile1][smile1], 【think1】, [angry1], [sad1], [shy1]) across arbitrary chunk splits with per-utterance deduplication and zero leakage in chat/ledger/TTS
 * R4P-C: TTS speechLanguage propagation + per-language voice ID slot routing (ttsVoiceZh / ttsVoiceJa / ttsVoiceEn / default) via /api/settings and /api/tts/stream
 * R4P-D: Independent subtitleLanguage & speechLanguage settings persistence + K7 policyModulation + single-pass dual-track streaming (zh subtitle + ja speech in ONE LLM call, zero delimiter leakage) vs single-track zero-overhead
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
  readonly [key: string]: unknown
}

async function importExternal(relPath: string): Promise<ExternalPluginModule> {
  const fullPath = join('<AMADEUS_STUDIO_ROOT>', relPath)
  return (await import(pathToFileURL(fullPath).href)) as ExternalPluginModule
}

describe('M1.5-R4 Polish: ASR Dedup & Cursor Advance, Bare Live2D Tag Interception, TTS Language Voices & Dual-Track Cross-Lingual Streaming', () => {
  it('R4P-A: createStreamingAsrStabilizer trims committed PCM cursor (~220ms overlap), overwrites interimText without += accumulation, and eliminates whole-sentence repetition on tail revision', async () => {
    const asrEngine = (await importExternal('amadeus-stage-asr/asr-engine.js')) as unknown as {
      createStreamingAsrStabilizer: (opts: {
        maxQueue?: number
        getCurrentGeneration?: () => number
        transcribeWindowFn: (arg: { pcmBuffer: Buffer; chunkCount: number }) => Promise<{ ok: boolean; text: string; latencyMs?: number }>
      }) => {
        pushChunk: (arg: { sessionId: string; pcmBuffer: Buffer; sampleRate?: number; generation?: number }) => Promise<{
          ok: boolean
          committed: string
          partial: string
          interimText?: string
          deltaCommitted: string
          windowMs: number
          audioDurationMs?: number
          trimmedPcmBytes?: number
          latencyMs?: number
          rawText?: string
          dedupedText?: string
        }>
        flush: (sessionId: string) => {
          ok: boolean
          committed: string
          deltaCommitted: string
          partial: string
          interimText?: string
        }
      }
    }

    const windowByteHistory: number[] = []
    /* Simulate real-machine sliding window sequence including tail revision ("方法。" -> "方式。") and dropped opening prefix ("行吗？") */
    const scriptedOutputs = [
      '行吗？可以试着跟我这个',
      '行吗？可以试着跟我这个，你可以试着翻译一下这段话吗？用同声传译的方法。',
      '可以试着跟我这个，你可以试着翻译一下这段话吗？用同声传译的方式。',
      '用同声传译的方式。接下来我们继续测试。',
    ]
    let callIdx = 0

    const stabilizer = asrEngine.createStreamingAsrStabilizer({
      getCurrentGeneration: () => 1,
      transcribeWindowFn: async ({ pcmBuffer }) => {
        windowByteHistory.push(pcmBuffer.length)
        const text = scriptedOutputs[Math.min(callIdx, scriptedOutputs.length - 1)]!
        callIdx += 1
        return { ok: true, text, latencyMs: 145 }
      },
    })

    /* Each chunk = 1 second of 16kHz PCM16LE = 32000 bytes */
    const oneSecPcm = Buffer.alloc(32000, 1)
    const r1 = await stabilizer.pushChunk({ sessionId: 's-dedup', pcmBuffer: oneSecPcm, sampleRate: 16000, generation: 1 })
    expect(r1.ok).toBe(true)
    expect(r1.committed).toBe('行吗？')
    expect(r1.interimText).toBe('可以试着跟我这个')
    expect(r1.latencyMs).toBe(145)
    expect(typeof r1.audioDurationMs).toBe('number')

    const r2 = await stabilizer.pushChunk({ sessionId: 's-dedup', pcmBuffer: oneSecPcm, sampleRate: 16000, generation: 1 })
    expect(r2.ok).toBe(true)
    expect(r2.committed).toContain('用同声传译的方法。')
    /* Audio cursor must have trimmed committed PCM after chunk 1/2 instead of growing unboundedly to 64KB+96KB+128KB */
    expect(r2.trimmedPcmBytes).toBeGreaterThan(0)

    const r3 = await stabilizer.pushChunk({ sessionId: 's-dedup', pcmBuffer: oneSecPcm, sampleRate: 16000, generation: 1 })
    expect(r3.ok).toBe(true)
    /* After r2 committed up to "用同声传译的方法。", PCM buffer before r3 should have been trimmed to ~220ms overlap + 1s new chunk (< 44KB, NOT 96KB!) */
    expect(windowByteHistory[2]!).toBeLessThan(46000)

    const r4 = await stabilizer.pushChunk({ sessionId: 's-dedup', pcmBuffer: oneSecPcm, sampleRate: 16000, generation: 1 })
    expect(r4.ok).toBe(true)

    const flushed = stabilizer.flush('s-dedup')
    expect(flushed.ok).toBe(true)
    /* Core real-machine bug assertion: "可以试着跟我这个" & "你可以试着翻译一下这段话吗" must appear ONLY ONCE, never duplicated! */
    const repeatMatches = flushed.committed.match(/你可以试着翻译一下这段话吗/g) ?? []
    expect(repeatMatches.length).toBe(1)
    expect(flushed.committed).toContain('接下来我们继续测试。')
    expect(flushed.partial).toBe('')
    expect(flushed.interimText).toBe('')

    /* Also verify 1-char CJK acoustic boundary overlap observed in real MossLand audio ("请帮我检查。" + "查今天的日程安排。") */
    const boundaryDedup = (asrEngine as unknown as {
      deduplicateTranscriptOverlap: (a: string, b: string) => { deduped: string; overlapType: string }
    }).deduplicateTranscriptOverlap('你好，红利期。请帮我检查。', '查今天的日程安排。')
    expect(boundaryDedup.deduped).toBe('今天的日程安排。')
    expect(boundaryDedup.overlapType).toBe('cjk-boundary-char')
  })

  it('R4P-B: bare expression/motion brackets ([smile1][smile1], 【think1】, [angry1], [sad1], [shy1]) across arbitrary chunk splits trigger deduped Live2D actions with zero leakage', async () => {
    const cogMod = (await importExternal('amadeus-cognition/index.js')) as unknown as {
      createAvatarTagFilter: (onAction: (p: { expression?: string; motion?: string }) => void) => {
        push: (chunk: string) => string
        flush: () => string
      }
      createStreamOutputSplitter: (opts: {
        onAvatarAction: (p: { expression?: string; motion?: string }) => void
        onStructuredSignal?: (sig: unknown) => void
      }) => { push: (chunk: string) => string; flush: () => string }
      sanitizeSpokenText: (raw: string) => string
    }

    const actions: Array<{ expression?: string; motion?: string }> = []
    const splitter = cogMod.createStreamOutputSplitter({
      onAvatarAction: (patch) => actions.push(patch),
    })

    const rawStream =
      '[smile1][smile1]你好，【think1】我想想看，[angry1]才不是呢，[sad1][exp:shy][主动汇报:后台任务]世界[1]完成！'
    /* Split into adversarial 2-char chunks so every bracket boundary is sliced mid-token */
    let visible = ''
    for (let i = 0; i < rawStream.length; i += 2) {
      visible += splitter.push(rawStream.slice(i, i + 2))
    }
    visible += splitter.flush()
    const sanitized = cogMod.sanitizeSpokenText(visible)

    /* Zero expression/motion/internal bracket leakage, while preserving ordinary numeric index [1] */
    expect(visible).not.toMatch(/smile1|think1|angry1|sad1|exp:|主动汇报|【think1】/)
    expect(sanitized).not.toMatch(/smile1|think1|angry1|sad1|exp:|主动汇报|【/)
    expect(sanitized).toContain('你好')
    expect(sanitized).toContain('我想想看')
    expect(sanitized).toContain('世界[1]完成')

    /* [smile1][smile1] must deduplicate and trigger smile1 expression only once */
    const smileCount = actions.filter((a) => a.expression === 'smile1').length
    expect(smileCount).toBe(1)
    /* 【think1】 -> random1 motion, [angry1] -> anger, [sad1] -> sadness, [exp:shy] -> shy */
    expect(actions.some((a) => a.motion === 'random1')).toBe(true)
    expect(actions.some((a) => a.expression === 'anger')).toBe(true)
    expect(actions.some((a) => a.expression === 'sadness')).toBe(true)
    expect(actions.some((a) => a.expression === 'shy')).toBe(true)

    /* Belt-and-suspenders sanitizeSpokenText also strips bare tags directly */
    expect(cogMod.sanitizeSpokenText('[smile1][smile1]测试【think1】[shy1]正文')).toBe('测试正文')
  })

  it('R4P-C: /api/settings persists per-language TTS voice slots and /api/tts/stream routes voiceId & speechLanguage cleanly to amadeus-stage-tts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4p-tts-'))
    const settingsPath = join(dir, 'amadeus-settings.json')
    const studioMod = await importExternal('amadeus-live-studio/index.js')

    const ttsCalls: Array<{ text: string; voice?: string; speechLanguage?: string }> = []
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeusSvc = (root as unknown as { amadeus: { registerRuntimeHandle: (k: string, v: unknown) => () => void } }).amadeus
      const disposeFakeTts = amadeusSvc.registerRuntimeHandle('voice:stage-tts', {
        async synthesizeAudioStream(req: {
          text: string
          voice?: string
          speechLanguage?: string
          onStart?: (m: { deliveryMode: string; mimeType: string }) => void
          onChunk?: (b: Buffer) => void
        }) {
          ttsCalls.push({ text: req.text, voice: req.voice, speechLanguage: req.speechLanguage })
          req.onStart?.({ deliveryMode: 'streaming', mimeType: 'audio/mpeg' })
          req.onChunk?.(Buffer.from('FAKE_MP3_BYTES'))
          return { ok: true, deliveryMode: 'streaming', mimeType: 'audio/mpeg', bytesSent: 14, chunkCount: 1 }
        },
        async synthesizeAudio(req: { text: string; voice?: string; speechLanguage?: string }) {
          ttsCalls.push({ text: req.text, voice: req.voice, speechLanguage: req.speechLanguage })
          return { ok: true, audioBuffer: Buffer.from('FAKE_MP3_BYTES'), mimeType: 'audio/mpeg' }
        },
      })

      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          settingsPath,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })

      const saveRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ttsVoice: 'voice-default-000',
          ttsVoiceZh: 'voice-zh-cn-111',
          ttsVoiceJa: 'voice-ja-jp-222',
          ttsVoiceEn: 'voice-en-us-333',
          subtitleLanguage: 'zh',
          speechLanguage: 'ja',
        }),
      })
      const saveJson = (await saveRes.json()) as { ok: boolean; settings: Record<string, unknown> }
      expect(saveJson.ok).toBe(true)
      expect(saveJson.settings.ttsVoiceZh).toBe('voice-zh-cn-111')
      expect(saveJson.settings.ttsVoiceJa).toBe('voice-ja-jp-222')
      expect(saveJson.settings.ttsVoiceEn).toBe('voice-en-us-333')
      expect(saveJson.settings.subtitleLanguage).toBe('zh')
      expect(saveJson.settings.speechLanguage).toBe('ja')

      const zhRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '中文测试语音', speechLanguage: 'zh', ttsConfig: { apiKey: 'test-only-dummy' } }),
      })
      expect(zhRes.status).toBe(200)
      expect(zhRes.headers.get('x-amadeus-speech-language')).toBe('zh')

      const jaRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '日本語のテスト音声', speechLanguage: 'ja', ttsConfig: { apiKey: 'test-only-dummy' } }),
      })
      expect(jaRes.status).toBe(200)
      expect(jaRes.headers.get('x-amadeus-speech-language')).toBe('ja')

      expect(ttsCalls).toEqual([
        { text: '中文测试语音', voice: 'voice-zh-cn-111', speechLanguage: 'zh' },
        { text: '日本語のテスト音声', voice: 'voice-ja-jp-222', speechLanguage: 'ja' },
      ])
      disposeFakeTts()
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4P-D: independent subtitleLanguage=zh + speechLanguage=ja streams Chinese subtitles & synchronized Japanese TTS clauses in ONE LLM call with zero delimiter leakage, while same-language stays single-track', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4p-dual-'))
    const settingsPath = join(dir, 'amadeus-settings.json')
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, studioMod] = await Promise.all([
      importExternal('amadeus-cognition/index.js'),
      importExternal('amadeus-live-studio/index.js'),
    ])

    let llmCallCount = 0
    const capturedSystems: string[] = []
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('llm')
      untyped.set('llm', {
        listProviders: () => ['mock-dual'],
        listModels: async () => [{ id: 'mock-dual-fast', name: 'Mock Dual Fast' }],
        stream: (opts: { system?: string }) =>
          (async function* () {
            llmCallCount += 1
            const sys = String(opts?.system || '')
            capturedSystems.push(sys)
            if (sys.includes('<sub_track>') && sys.includes('<tts_track>')) {
              /* Cross-lingual single-pass dual-track chunks sliced across tag boundaries */
              const pieces = [
                '[smile1][smile1]<sub_tr',
                'ack>你好呀，我已经准备好帮你处理任务了。</sub_tr',
                'ack><tts_track>こんにちは、タスクを手伝う準備はできているよ。</tts_',
                'track><sub_track>有什么想先做的可以直接告诉我。</sub_track>',
                '<tts_track>まず何から始めたいか教えてくれる？</tts_track>',
              ]
              for (const p of pieces) {
                await new Promise((r) => setTimeout(r, 15))
                yield { type: 'text-delta', delta: p }
              }
              return
            }
            /* Single-track mode (zero dual-track overhead) */
            yield { type: 'text-delta', delta: '[exp:smile1][mot:smile1]单轨同语种模式响应正常。' }
          })(),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})

      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          settingsPath,
          chatLedgerPath: ledgerPath,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })

      /* Step 1: Set cross-lingual mode: subtitleLanguage='zh', speechLanguage='ja' */
      const setRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtitleLanguage: 'zh', speechLanguage: 'ja' }),
      })
      const setJson = (await setRes.json()) as {
        ok: boolean
        propagatedPolicies: Record<string, { ok: boolean }>
      }
      expect(setJson.ok).toBe(true)
      expect(setJson.propagatedPolicies['amadeus-speech-composer']?.ok).toBe(true)

      /* Step 2: Send Chinese turn and verify single-pass streaming dual-track SSE events */
      const chatRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好，准备好了吗？' }),
      })
      const sseRaw = await chatRes.text()
      const events: Array<{ event: string; data: Record<string, unknown> }> = []
      for (const blk of sseRaw.split(/\r?\n\r?\n/)) {
        let ev = ''
        let dt = ''
        for (const ln of blk.split(/\r?\n/)) {
          if (ln.startsWith('event:')) ev = ln.slice(6).trim()
          else if (ln.startsWith('data:')) dt += ln.slice(5).trim()
        }
        if (ev && dt) events.push({ event: ev, data: JSON.parse(dt) as Record<string, unknown> })
      }

      /* Strictly ONE LLM call (no second translation pass!) */
      expect(llmCallCount).toBe(1)

      const deltas = events.filter((e) => e.event === 'delta').map((e) => String(e.data.delta || '')).join('')
      const sentences = events.filter((e) => e.event === 'sentence').map((e) => e.data)
      const doneEv = events.find((e) => e.event === 'done')?.data

      /* Subtitle track is pure Chinese with ZERO <sub_track>/<tts_track>/[smile1] leakage */
      expect(deltas).toContain('你好呀，我已经准备好帮你处理任务了。')
      expect(deltas).toContain('有什么想先做的可以直接告诉我。')
      expect(deltas).not.toMatch(/<sub_track>|<\/sub_track>|<tts_track>|<\/tts_track>|smile1|こんにちは/)

      /* Sentence events carry synchronized Chinese subtitle (.text) + Japanese TTS (.speechText) + speechLanguage='ja' */
      expect(sentences.length).toBe(2)
      expect(sentences[0]!.text).toBe('你好呀，我已经准备好帮你处理任务了。')
      expect(sentences[0]!.speechText).toBe('こんにちは、タスクを手伝う準備はできているよ。')
      expect(sentences[0]!.speechLanguage).toBe('ja')
      expect(sentences[1]!.text).toBe('有什么想先做的可以直接告诉我。')
      expect(sentences[1]!.speechText).toBe('まず何から始めたいか教えてくれる？')
      expect(sentences[1]!.speechLanguage).toBe('ja')
      expect(doneEv?.dualTrackMode).toBe(true)

      /* Persisted chat ledger contains ONLY clean Chinese subtitles, zero dual-track tags or bare brackets */
      const ledgerText = readFileSync(ledgerPath, 'utf8')
      expect(ledgerText).not.toMatch(/<sub_track>|<tts_track>|smile1/)
      expect(ledgerText).toContain('你好呀，我已经准备好帮你处理任务了。')

      /* Step 3: Switch back to same-language mode (subtitleLanguage='zh', speechLanguage='follow-subtitle') -> zero dual-track overhead */
      await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtitleLanguage: 'zh', speechLanguage: 'follow-subtitle' }),
      })
      const singleRes = await fetch(`http://127.0.0.1:${boundPort}/amadeus-studio/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '切回中文单轨' }),
      })
      const singleSse = await singleRes.text()
      expect(singleSse).toContain('单轨同语种模式响应正常。')
      expect(capturedSystems[1]!).not.toContain('<sub_track>')
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
