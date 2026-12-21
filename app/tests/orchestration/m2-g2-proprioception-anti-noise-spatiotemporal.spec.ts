import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_ROOT = join(REPO_ROOT, 'bundles', 'amadeus')
const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

const importBundle = (name: string) =>
  import(pathToFileURL(join(EXTERNAL_BUNDLE_ROOT, name, 'index.js')).href)

describe('Spec 019 (M2-G2): Vocal Proprioception Played-Cursor, 3-Layer Anti-Noise & MOSS-VL Spatiotemporal Salience Engine', () => {
  it('G2-T1: Vocal proprioception writes played sentence/char cursor & unplayedTail into Global Workspace, rejects stale generation, and freezes exact cursor on interrupt', async () => {
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.reportVocalPlaybackCursor).toBe('function')
      expect(typeof amadeus.getVocalProprioception).toBe('function')
      expect(typeof amadeus.commitVocalInterruption).toBe('function')

      const sentences = ['第一句先检查日志。', '第二句再核对端口状态。', '第三句最后总结修复方案。']
      const fullText = sentences.join('')
      const gen = root.amadeus.currentGeneration()

      /* 1. Progress update writes played cursor into Global Workspace */
      const p1 = amadeus.reportVocalPlaybackCursor!({
        utteranceId: 'utt-prop-1',
        generation: gen,
        speaking: true,
        sentences,
        fullText,
        completedSentences: [sentences[0]],
        activeSentenceIndex: 1,
        activeSentenceRatio: 0.5,
      }) as { ok: boolean; snapshot: { playedChars: number; playedText: string; unplayedTail: string; playedSentenceIndex: number; workspaceFrameRevision: number } }
      expect(p1.ok).toBe(true)
      expect(p1.snapshot.playedText).toContain('第一句先检查日志。')
      expect(p1.snapshot.playedChars).toBeGreaterThan(sentences[0]!.length)
      expect(p1.snapshot.unplayedTail).toContain('第三句最后总结修复方案。')
      expect(p1.snapshot.playedSentenceIndex).toBe(1)

      /* Verify Global Workspace contains live vocal proprioception situation item */
      const ws = root.amadeus.workspace.snapshot()
      expect(ws.situation.some((item) => item.itemId === 'vocal-played-cursor')).toBe(true)

      /* 2. Stale generation is strictly rejected (R-3/R-5) */
      root.amadeus.advanceGeneration()
      const stale = amadeus.reportVocalPlaybackCursor!({
        utteranceId: 'utt-prop-1',
        generation: gen,
        speaking: true,
        playedText: 'stale overwrite attempt',
      }) as { ok: boolean; code?: string }
      expect(stale.ok).toBe(false)
      expect(stale.code).toBe('stale-generation')

      /* 3. Interrupt freezes exact played cursor & unplayedTail for lossless resume */
      const newGen = root.amadeus.currentGeneration()
      amadeus.reportVocalPlaybackCursor!({
        utteranceId: 'utt-prop-2',
        generation: newGen,
        speaking: true,
        sentences,
        fullText,
        completedSentences: [sentences[0]],
        activeSentenceIndex: 1,
        activeSentenceRatio: 0,
      })
      const inter = amadeus.commitVocalInterruption!({
        utteranceId: 'utt-prop-2',
        generation: newGen,
        reason: 'user-barge-in',
      }) as { ok: boolean; snapshot: { interrupted: boolean; speaking: boolean; playedText: string; unplayedTail: string } }
      expect(inter.ok).toBe(true)
      expect(inter.snapshot.interrupted).toBe(true)
      expect(inter.snapshot.speaking).toBe(false)
      expect(inter.snapshot.playedText).toBe(sentences[0])
      expect(inter.snapshot.unplayedTail).toBe(sentences[1]! + sentences[2]!)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G2-T2: 3-Layer anti-noise pipeline filters L1 AEC/echo, L2 near-field SNR/confidence/hallucination, and passes clear near-field human speech', async () => {
    const antiNoisePath = join(BUNDLE_ROOT, 'components', 'input', 'asr', 'anti-noise-pipeline.js')
    expect(existsSync(antiNoisePath), `missing ${antiNoisePath}`).toBe(true)
    const mod = await import(pathToFileURL(antiNoisePath).href)
    expect(typeof mod.createAntiNoisePipeline).toBe('function')

    const pipe = mod.createAntiNoisePipeline({
      minVoiceConfidence: 0.42,
      doubleTalkMinConfidence: 0.58,
      minSnrDb: 4,
    })

    /* Register active TTS reference for Layer 1 echo guard */
    pipe.registerTtsEchoRef({
      speechText: '我刚刚帮你把构建脚本跑通了，没有报错。',
      durationMs: 3500,
    })

    /* Layer 1A: Self-TTS echo rejected */
    const l1Echo = pipe.evaluate({
      text: '帮你把构建脚本跑通了',
      rms: 0.04,
      snrDb: 12,
      speechConfidence: 0.9,
      isSpeaking: true,
    })
    expect(l1Echo.accepted).toBe(false)
    expect(l1Echo.layer).toBe('l1-aec-echo')
    expect(l1Echo.decision).toBe('ignore-noise')

    /* Layer 1B: Hardware/Client AEC suppressed residual rejected */
    const l1Aec = pipe.evaluate({
      text: '杂音回声',
      rms: 0.02,
      snrDb: 8,
      speechConfidence: 0.7,
      aecSuppressed: true,
      isSpeaking: true,
    })
    expect(l1Aec.accepted).toBe(false)
    expect(l1Aec.layer).toBe('l1-aec-echo')

    /* Layer 2A: Far-field low-SNR / low-confidence voice rejected */
    const l2LowConf = pipe.evaluate({
      text: '远处电视在说话',
      rms: 0.008,
      snrDb: 1.5,
      speechConfidence: 0.28,
      isSpeaking: false,
    })
    expect(l2LowConf.accepted).toBe(false)
    expect(l2LowConf.layer).toBe('l2-near-field-confidence')
    expect(l2LowConf.decision).toBe('ignore-noise')

    /* Layer 2B: Double-talk stricter confidence gate rejects ambiguous bleed while speaking */
    const l2DoubleTalk = pipe.evaluate({
      text: '好像有什么声音',
      rms: 0.015,
      snrDb: 5,
      speechConfidence: 0.5,
      isSpeaking: true,
    })
    expect(l2DoubleTalk.accepted).toBe(false)
    expect(l2DoubleTalk.layer).toBe('l2-near-field-confidence')

    /* Layer 2C: ASR silence hallucination rejected */
    const l2Halluc = pipe.evaluate({
      text: '谢谢观看',
      rms: 0.03,
      snrDb: 10,
      speechConfidence: 0.88,
      isSpeaking: false,
    })
    expect(l2Halluc.accepted).toBe(false)
    expect(l2Halluc.layer).toBe('l2-near-field-confidence')

    /* Clear near-field human speech passes cleanly */
    const clearHuman = pipe.evaluate({
      text: '停一下，先帮我看看第三行的报错',
      rms: 0.085,
      snrDb: 18,
      speechConfidence: 0.94,
      isSpeaking: true,
    })
    expect(clearHuman.accepted).toBe(true)
    expect(clearHuman.layer).toBe('pass')
  })

  it('G2-T3: MOSS-VL spatiotemporal salience engine adapts to variable FPS via (absTime, deltaT, duration), ignites top-down prompted-target & bottom-up anomalies, wakes async main brain with 3 free actions, and enforces DND', async () => {
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.addPromptedTarget).toBe('function')
      expect(typeof amadeus.evaluateSpatiotemporalObservation).toBe('function')
      expect(typeof amadeus.setSpatiotemporalMainBrainEvaluator).toBe('function')
      expect(typeof amadeus.getSalienceMetrics).toBe('function')

      const awakenedEvents: Array<Record<string, unknown>> = []
      let plannedAction: 'speak-now' | 'absorb-silently' | 'act-proactively' = 'speak-now'
      amadeus.setSpatiotemporalMainBrainEvaluator!(async (ignition: Record<string, unknown>) => {
        awakenedEvents.push(ignition)
        return {
          action: plannedAction,
          reason: `autonomous:${plannedAction}`,
          ...(plannedAction === 'speak-now' ? { utterance: `注意到 ${String(ignition.summary)}` } : {}),
        }
      })

      /* 1. Top-down prompted-target matching under variable FPS (irregular absTime gaps) */
      amadeus.addPromptedTarget!({
        targetId: 'tgt-build-finish',
        description: '盯住部署流水线完成',
        keywords: ['deploy succeeded', '部署完成'],
      })
      const rRoutine = (await amadeus.evaluateSpatiotemporalObservation!({
        nodeId: 'node.visual.streams',
        absTime: 100_000,
        summary: '终端仍在安装依赖 npm ci',
        activityState: 'running',
        changeScore: 0.05,
        stateHash: 'hash-a',
      })) as { ignited: boolean; deltaT: number; duration: number }
      expect(rRoutine.ignited).toBe(false)
      expect(rRoutine.deltaT).toBe(0)

      /* Variable FPS jump (+3500ms) hits prompted target -> immediate ignition */
      const rTarget = (await amadeus.evaluateSpatiotemporalObservation!({
        nodeId: 'node.visual.streams',
        absTime: 103_500,
        summary: 'CI 输出: Deploy Succeeded on production!',
        activityState: 'completed',
        changeScore: 0.1,
        stateHash: 'hash-b',
      })) as {
        ignited: boolean
        deltaT: number
        mode: string
        matchedTargetId?: string
        brainDecision?: { action: string; effectiveAction: string }
      }
      expect(rTarget.ignited).toBe(true)
      expect(rTarget.deltaT).toBe(3500)
      expect(rTarget.mode).toBe('prompted-target')
      expect(rTarget.matchedTargetId).toBe('tgt-build-finish')
      expect(rTarget.brainDecision?.effectiveAction).toBe('speak-now')

      /* 2. Bottom-up abnormal stall detected by wall duration (variable FPS: only 2 frames 25s apart!) */
      plannedAction = 'act-proactively'
      await amadeus.evaluateSpatiotemporalObservation!({
        nodeId: 'dsh-session:sess-stall',
        absTime: 200_000,
        summary: '等待远程编译锁',
        activityState: 'running',
        stateHash: 'stall-hash-1',
        stallThresholdMs: 20_000,
      })
      const rStall = (await amadeus.evaluateSpatiotemporalObservation!({
        nodeId: 'dsh-session:sess-stall',
        absTime: 225_000,
        summary: '等待远程编译锁',
        activityState: 'running',
        stateHash: 'stall-hash-1',
        stallThresholdMs: 20_000,
      })) as {
        ignited: boolean
        deltaT: number
        duration: number
        mode: string
        anomalyKind?: string
        brainDecision?: { action: string; effectiveAction: string }
      }
      expect(rStall.ignited).toBe(true)
      expect(rStall.deltaT).toBe(25_000)
      expect(rStall.duration).toBe(25_000)
      expect(rStall.mode).toBe('unprompted-anomaly')
      expect(rStall.anomalyKind).toBe('abnormal-stall')
      expect(rStall.brainDecision?.effectiveAction).toBe('act-proactively')

      /* 3. Bottom-up sudden error spike under DND degrades speak-now -> absorb-silently cleanly */
      plannedAction = 'speak-now'
      const rErrDnd = (await amadeus.evaluateSpatiotemporalObservation!({
        nodeId: 'dsh-session:sess-err',
        absTime: 300_000,
        summary: 'Fatal error TS2339 compilation failed',
        isError: true,
        doNotDisturb: true,
      })) as {
        ignited: boolean
        mode: string
        anomalyKind?: string
        brainDecision?: { action: string; effectiveAction: string; dndDeferred?: boolean }
      }
      expect(rErrDnd.ignited).toBe(true)
      expect(rErrDnd.mode).toBe('unprompted-anomaly')
      expect(rErrDnd.anomalyKind).toBe('error-spike')
      expect(rErrDnd.brainDecision?.action).toBe('speak-now')
      expect(rErrDnd.brainDecision?.effectiveAction).toBe('absorb-silently')
      expect(rErrDnd.brainDecision?.dndDeferred).toBe(true)
      expect(awakenedEvents.length).toBeGreaterThanOrEqual(3)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G2-T4: Live gateway wires /api/playback/progress -> proprioception, /api/turn/arbitrate ignore-noise (zero interrupt & zero ledger write), /api/audio/diagnostics (fixed echo guard), /api/salience/*, and client.js ignore-noise guard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-m2g2-gw-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [turnMod, cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-turn-manager'),
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(turnMod, {})
      await root.plugin(cognitionMod, {})

      let port = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          enableBackgroundLoops: false,
          onListening: (addr: { port: number }) => {
            port = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${port}`

      /* 1. /api/audio/diagnostics no longer throws on ttsEchoRefs */
      const diagRes = (await (await fetch(`${base}/api/audio/diagnostics`)).json()) as { ok: boolean; activeEchoRefs: number }
      expect(diagRes.ok).toBe(true)
      expect(typeof diagRes.activeEchoRefs).toBe('number')

      /* 2. /api/playback/progress updates vocal proprioception & speaker node inspect() */
      const progRes = (await (
        await fetch(`${base}/api/playback/progress`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            utteranceId: 'utt-gw-1',
            generation: root.amadeus.currentGeneration(),
            speaking: true,
            sentences: ['第一句已经说完。', '第二句正在播报中。'],
            completedSentences: ['第一句已经说完。'],
            activeSentenceIndex: 1,
            activeSentenceRatio: 0.4,
          }),
        })
      ).json()) as { ok: boolean; playedPrefix: string }
      expect(progRes.ok).toBe(true)

      const spInspect = (await (
        await fetch(`${base}/api/nodes/inspect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nodeId: 'node.output.speaker' }),
        })
      ).json()) as { ok: boolean; slice: { playedChars: number; unplayedTail: string } }
      expect(spInspect.ok).toBe(true)
      expect(spInspect.slice.playedChars).toBeGreaterThan(0)
      expect(spInspect.slice.unplayedTail).toContain('播报')

      /* 3. /api/turn/arbitrate returns ignore-noise for far-field low-confidence voice -> ZERO generation bump & ZERO ledger entry */
      const genBefore = root.amadeus.currentGeneration()
      const arbNoise = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: '背景电视广告声音',
            inputChannel: 'voice',
            isSpeaking: true,
            rms: 0.005,
            snrDb: 1.0,
            speechConfidence: 0.22,
          }),
        })
      ).json()) as { ok: boolean; decision: string; shouldInterrupt: boolean; feedToPipeline: boolean; recordToHistory: boolean }
      expect(arbNoise.ok).toBe(true)
      expect(arbNoise.decision).toBe('ignore-noise')
      expect(arbNoise.shouldInterrupt).toBe(false)
      expect(arbNoise.feedToPipeline).toBe(false)
      expect(arbNoise.recordToHistory).toBe(false)
      expect(root.amadeus.currentGeneration()).toBe(genBefore)
      expect(existsSync(ledgerPath)).toBe(false)

      /* 4. /api/salience/targets & /api/salience/observe work over HTTP */
      const addTgt = (await (
        await fetch(`${base}/api/salience/targets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetId: 'http-tgt-1', description: '监控测试通过', keywords: ['ALL PASSED'] }),
        })
      ).json()) as { ok: boolean }
      expect(addTgt.ok).toBe(true)

      const obsRes = (await (
        await fetch(`${base}/api/salience/observe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nodeId: 'node.visual.streams',
            absTime: Date.now(),
            summary: 'Terminal says ALL PASSED 37/37',
          }),
        })
      ).json()) as { ok: boolean; ignited: boolean; mode: string }
      expect(obsRes.ok).toBe(true)
      expect(obsRes.ignited).toBe(true)
      expect(obsRes.mode).toBe('prompted-target')

      /* 5. client.js explicitly handles 'ignore-noise' without interrupting TTS or sending chat turn */
      const clientSrc = readFileSync(join(BUNDLE_ROOT, 'client.js'), 'utf8')
      expect(clientSrc).toContain("decision === 'ignore-noise'")
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
