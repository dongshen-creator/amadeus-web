/* M1-G3 adversarial TDD suite: proves independent Turn & Duplex Manager behavior:
   G3-A1 exact played-prefix + [被打断] writeback on barge-in (zero unplayed text history pollution),
   G3-A2 listener backchannel Soft-Duck restore without cancelling TTS vs true-interrupt,
   G3-A3 semantic endpointing (wait-more on incomplete clause vs complete on closed clause),
   G3-A4 non-blocking spoken filler transitions for async long tasks with deduplication,
   G3-A5 multi-source proactive chat gated by cooldown, disturbance budget, salience, DND, and channel-busy,
   G3-A6 policyModulation + Studio HTTP (/api/playback/progress, /api/barge-in, /api/turn/proactive) + client.js progress hook. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

interface TurnManagerHandle {
  beginUtterance(input: {
    utteranceId: string
    generation: number
    sentences: readonly string[]
    fullText?: string
    startedAt?: number
  }): void
  recordPlaybackProgress(input: {
    utteranceId: string
    generation: number
    completedSentences?: readonly string[]
    activeSentenceIndex?: number
    activeSentenceRatio?: number
    playedText?: string
  }): { readonly ok: boolean; readonly code?: string; readonly playedPrefix?: string }
  commitInterrupt(input: {
    utteranceId?: string
    generation?: number
    reason: string
    playedText?: string
    activeSentenceIndex?: number
    activeSentenceRatio?: number
    nowMs?: number
  }): {
    readonly ok: boolean
    readonly playedPrefix: string
    readonly historyEntry: string
    readonly unplayedOmitted: boolean
  }
  evaluateDuplexInput(input: {
    text: string
    isSpeaking: boolean
    isThinking?: boolean
    nowMs?: number
  }): {
    readonly action: 'soft-duck-restore' | 'true-interrupt' | 'stop-only' | 'ignore-noise' | 'normal-turn'
    readonly shouldInterrupt: boolean
    readonly shouldSendTurn: boolean
    readonly restoreVolume: boolean
    readonly reason: string
  }
  evaluateEndpoint(input: {
    text: string
    silenceMs: number
    speechDurationMs?: number
    whileSpeaking?: boolean
  }): { readonly state: 'wait-more' | 'complete'; readonly reason: string }
  buildFillerTransition(input: {
    taskId: string
    taskTitle: string
    estimatedMs?: number
    generation?: number
    nowMs?: number
  }): { readonly emitted: boolean; readonly text: string; readonly reason: string }
  evaluateProactiveTrigger(
    event: {
      triggerKind: 'vision-observation' | 'dialogue-lull' | 'background-result' | 'workspace-signal'
      summary: string
      salience: number
      urgentCheckpoint?: boolean
      userSpeaking?: boolean
      aiSpeaking?: boolean
    },
    nowMs?: number,
  ): {
    readonly allowed: boolean
    readonly code: string
    readonly spokenCandidate?: string
    readonly nextCooldownUntil?: number
  }
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

it('G3-A1: true-interrupt writes back ONLY actual played text prefix + [被打断] and rejects stale-generation progress updates', async () => {
  const turnMod = await importBundle('amadeus-turn-manager')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)

    const tm = root.amadeus.getRuntimeHandle<TurnManagerHandle>('duplex:turn-manager')
    expect(tm).toBeDefined()

    const gen = root.amadeus.currentGeneration()
    const s1 = '第一句已经完整播完了。'
    const s2 = '第二句其实很长很长但是只播了一半左右就被打断。'
    const s3 = '第三句绝不应该出现在历史记录里SECRET_UNPLAYED_TAIL。'
    tm!.beginUtterance({
      utteranceId: 'utt-g3-1',
      generation: gen,
      sentences: [s1, s2, s3],
      fullText: `${s1}${s2}${s3}`,
    })

    /* Client reports sentence 0 finished and sentence 1 at ~40% playback ratio. */
    const prog = tm!.recordPlaybackProgress({
      utteranceId: 'utt-g3-1',
      generation: gen,
      completedSentences: [s1],
      activeSentenceIndex: 1,
      activeSentenceRatio: 0.4,
    })
    expect(prog.ok).toBe(true)

    /* Stale generation progress MUST be mechanically rejected. */
    const stale = tm!.recordPlaybackProgress({
      utteranceId: 'utt-g3-1',
      generation: gen - 1,
      playedText: 'stale-garbage',
    })
    expect(stale.ok).toBe(false)
    expect(stale.code).toBe('stale-generation')

    const committed = tm!.commitInterrupt({
      utteranceId: 'utt-g3-1',
      generation: gen,
      reason: 'user-true-interrupt',
    })
    expect(committed.ok).toBe(true)
    expect(committed.unplayedOmitted).toBe(true)
    expect(committed.playedPrefix).toContain(s1)
    expect(committed.playedPrefix).toContain('第二句其实')
    expect(committed.playedPrefix).not.toContain('SECRET_UNPLAYED_TAIL')
    expect(committed.historyEntry.endsWith('[被打断]')).toBe(true)
    expect(committed.historyEntry).not.toContain('SECRET_UNPLAYED_TAIL')
  } finally {
    await root.fiber.dispose()
  }
})

it('G3-A2: listener backchannels trigger Soft-Duck restore without cancelling TTS, while substantive interruption triggers true-interrupt', async () => {
  const turnMod = await importBundle('amadeus-turn-manager')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)

    const tm = root.amadeus.getRuntimeHandle<TurnManagerHandle>('duplex:turn-manager')
    expect(tm).toBeDefined()

    for (const backchannel of ['嗯', '嗯嗯', '好的', '对对', 'uh-huh', 'yeah']) {
      const dec = tm!.evaluateDuplexInput({ text: backchannel, isSpeaking: true })
      expect(dec.action, backchannel).toBe('soft-duck-restore')
      expect(dec.shouldInterrupt, backchannel).toBe(false)
      expect(dec.shouldSendTurn, backchannel).toBe(false)
      expect(dec.restoreVolume, backchannel).toBe(true)
    }

    const stopDec = tm!.evaluateDuplexInput({ text: '停一下', isSpeaking: true })
    expect(stopDec.action).toBe('stop-only')
    expect(stopDec.shouldInterrupt).toBe(true)
    expect(stopDec.shouldSendTurn).toBe(false)

    const realInterrupt = tm!.evaluateDuplexInput({
      text: '等下，先别讲部署了，改查一下报错日志',
      isSpeaking: true,
    })
    expect(realInterrupt.action).toBe('true-interrupt')
    expect(realInterrupt.shouldInterrupt).toBe(true)
    expect(realInterrupt.shouldSendTurn).toBe(true)
  } finally {
    await root.fiber.dispose()
  }
})

it('G3-A3: semantic endpointing waits on trailing conjunctions and completes cleanly on closed utterances', async () => {
  const turnMod = await importBundle('amadeus-turn-manager')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)

    const tm = root.amadeus.getRuntimeHandle<TurnManagerHandle>('duplex:turn-manager')
    expect(tm).toBeDefined()

    const incomplete = tm!.evaluateEndpoint({
      text: '我觉得这个方案不错，但是',
      silenceMs: 420,
      speechDurationMs: 1800,
    })
    expect(incomplete.state).toBe('wait-more')

    const closed = tm!.evaluateEndpoint({
      text: '帮我看一下今天下午的安排吧。',
      silenceMs: 420,
      speechDurationMs: 1500,
    })
    expect(closed.state).toBe('complete')

    const longSilenceFallback = tm!.evaluateEndpoint({
      text: '我觉得这个方案不错，但是',
      silenceMs: 1350,
      speechDurationMs: 2200,
    })
    expect(longSilenceFallback.state).toBe('complete')
  } finally {
    await root.fiber.dispose()
  }
})

it('G3-A4: long async tasks emit concise non-blocking spoken filler transitions with per-task deduplication', async () => {
  const turnMod = await importBundle('amadeus-turn-manager')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod)

    const tm = root.amadeus.getRuntimeHandle<TurnManagerHandle>('duplex:turn-manager')
    expect(tm).toBeDefined()

    /* Fast task below latency threshold -> no filler clutter. */
    const fast = tm!.buildFillerTransition({ taskId: 'task-fast', taskTitle: '快速读取', estimatedMs: 300 })
    expect(fast.emitted).toBe(false)

    /* Long task -> concise spoken filler emitted once. */
    const slow1 = tm!.buildFillerTransition({ taskId: 'task-ssh-1', taskTitle: '远程构建日志排查', estimatedMs: 8000 })
    expect(slow1.emitted).toBe(true)
    expect(slow1.text.length).toBeGreaterThan(4)
    expect(slow1.text).not.toContain('```')
    expect(slow1.text).not.toContain('**')

    /* Same taskId called twice -> deduplicated. */
    const slowDup = tm!.buildFillerTransition({ taskId: 'task-ssh-1', taskTitle: '远程构建日志排查', estimatedMs: 8000 })
    expect(slowDup.emitted).toBe(false)
  } finally {
    await root.fiber.dispose()
  }
})

it('G3-A5: multi-source proactive chat enforces cooldown, disturbance budget, salience floor, busy-channel, and DND gates', async () => {
  const turnMod = await importBundle('amadeus-turn-manager')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod, {
      cooldownMs: 30_000,
      windowMs: 300_000,
      maxProactivePerWindow: 2,
      minSalience: 0.6,
    })

    const tm = root.amadeus.getRuntimeHandle<TurnManagerHandle>('duplex:turn-manager')
    expect(tm).toBeDefined()

    const t0 = 1_700_000_000_000

    /* 1. Low-salience mechanical lull MUST be blocked (no robotic countdown chatter). */
    const lowSalience = tm!.evaluateProactiveTrigger(
      { triggerKind: 'dialogue-lull', summary: 'silence timer tick', salience: 0.2 },
      t0,
    )
    expect(lowSalience.allowed).toBe(false)
    expect(lowSalience.code).toBe('low-salience')

    /* 2. Busy channel (user or AI speaking) MUST be blocked. */
    const busy = tm!.evaluateProactiveTrigger(
      { triggerKind: 'vision-observation', summary: '用户拿起咖啡杯微笑', salience: 0.85, userSpeaking: true },
      t0,
    )
    expect(busy.allowed).toBe(false)
    expect(busy.code).toBe('busy-channel')

    /* 3. High-salience vision observation when quiet -> allowed (#1 of 2). */
    const ok1 = tm!.evaluateProactiveTrigger(
      { triggerKind: 'vision-observation', summary: '屏幕刚弹出编译报错窗口', salience: 0.85 },
      t0,
    )
    expect(ok1.allowed).toBe(true)
    expect(typeof ok1.spokenCandidate).toBe('string')
    expect(ok1.spokenCandidate!.length).toBeGreaterThan(0)

    /* 4. Second event within cooldownMs (t0 + 5s) -> blocked by cooldown. */
    const cooled = tm!.evaluateProactiveTrigger(
      { triggerKind: 'background-result', summary: '后台单测跑完了', salience: 0.9 },
      t0 + 5_000,
    )
    expect(cooled.allowed).toBe(false)
    expect(cooled.code).toBe('cooldown-active')

    /* 5. After cooldown (t0 + 35s) -> allowed (#2 of 2). */
    const ok2 = tm!.evaluateProactiveTrigger(
      { triggerKind: 'background-result', summary: '后台单测跑完了', salience: 0.9 },
      t0 + 35_000,
    )
    expect(ok2.allowed).toBe(true)

    /* 6. Third event after cooldown but within window -> blocked by disturbance budget. */
    const overBudget = tm!.evaluateProactiveTrigger(
      { triggerKind: 'workspace-signal', summary: '新 PR 评论到达', salience: 0.92 },
      t0 + 80_000,
    )
    expect(overBudget.allowed).toBe(false)
    expect(overBudget.code).toBe('disturbance-budget-exhausted')
  } finally {
    await root.fiber.dispose()
  }
})

it('G3-A6: cap.duplex.turn-manager supports policyModulation (DND), wires Studio HTTP playback/barge-in/proactive endpoints, and client.js reports playback progress', async () => {
  const [turnMod, cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  let boundPort = 0
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(turnMod, { cooldownMs: 1000, minSalience: 0.5 })
    await root.plugin(cognitionMod)
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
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

    const base = `http://127.0.0.1:${boundPort}`

    /* Modulate DND on cap.duplex.turn-manager via K7 three-port contract. */
    const modRes = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.duplex.turn-manager',
      requestMessageId: 'mod-turn-dnd',
      policy: { doNotDisturb: true },
    })
    expect(modRes.ok, JSON.stringify(modRes)).toBe(true)
    expect(modRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

    /* Proactive trigger via Studio HTTP MUST be blocked under DND. */
    const proBlocked = await fetch(`${base}/api/turn/proactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        triggerKind: 'vision-observation',
        summary: '桌面换了背景图',
        salience: 0.8,
      }),
    })
    expect(proBlocked.status).toBe(200)
    const proBlockedJson = (await proBlocked.json()) as { allowed: boolean; code: string }
    expect(proBlockedJson.allowed).toBe(false)
    expect(proBlockedJson.code).toBe('do-not-disturb')

    /* Disable DND -> high-salience proactive trigger is allowed. */
    root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.duplex.turn-manager',
      requestMessageId: 'mod-turn-dnd-off',
      policy: { doNotDisturb: false },
    })
    const proAllowed = await fetch(`${base}/api/turn/proactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        triggerKind: 'background-result',
        summary: 'PR 构建刚通过了',
        salience: 0.9,
      }),
    })
    expect(proAllowed.status).toBe(200)
    const proAllowedJson = (await proAllowed.json()) as { allowed: boolean; spokenCandidate?: string }
    expect(proAllowedJson.allowed).toBe(true)
    expect(typeof proAllowedJson.spokenCandidate).toBe('string')

    /* Playback progress + barge-in via Studio HTTP commits exact played prefix + [被打断]. */
    const gen = root.amadeus.currentGeneration()
    const progRes = await fetch(`${base}/api/playback/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utteranceId: 'utt-http-1',
        generation: gen,
        fullText: '前半句已播完。后半句未播出UNPLAYED_HTTP_999。',
        sentences: ['前半句已播完。', '后半句未播出UNPLAYED_HTTP_999。'],
        completedSentences: ['前半句已播完。'],
        activeSentenceIndex: 1,
        activeSentenceRatio: 0,
      }),
    })
    expect(progRes.status).toBe(200)

    const bargeRes = await fetch(`${base}/api/barge-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'user-barge-http', utteranceId: 'utt-http-1' }),
    })
    expect(bargeRes.status).toBe(200)
    const bargeJson = (await bargeRes.json()) as {
      ok: boolean
      playedPrefix?: string
      interruptedHistoryEntry?: string
    }
    expect(bargeJson.playedPrefix).toBe('前半句已播完。')
    expect(bargeJson.interruptedHistoryEntry).toBe('前半句已播完。 [被打断]')
    expect(bargeJson.interruptedHistoryEntry).not.toContain('UNPLAYED_HTTP_999')

    /* Client main-frame playback engine MUST wire /api/playback/progress reporting. */
    const clientSrc = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
    expect(clientSrc).toContain('/amadeus-studio/api/playback/progress')
  } finally {
    await root.fiber.dispose()
  }
})
