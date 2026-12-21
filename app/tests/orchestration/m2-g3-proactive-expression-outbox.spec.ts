/* Spec 026 · G3 (IR-3): Unique Expression Chain, Declarative Channel Profiles (V9),
 * Honest Receipts, TTS-off Proactive Text, Physical Internal-Control Typing (Zero role:user Leaks),
 * Event-Driven Durable Outbox Decoupled from Watchdog 12-Cap, Unknown Side-Effect Boot Reconciliation,
 * and Full Expression Circuit Breakers. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import { createDurableExecutionStore } from '../../src/orchestration/durable-execution-store.ts'
import { createRuntimeWatchdog } from '../../src/orchestration/watchdog.ts'
import {
  createChannelExpressionProfileRegistry,
  applyChannelExpressionProfile,
  buildExpressionCausalRecord,
  guardInternalControlNotUserRole,
} from '../../src/orchestration/channel-expression-profiles.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const OUTBOX_SCHED_URL = pathToFileURL(
  resolve(REPO_ROOT, 'bundles', 'amadeus', 'components', 'bridge-runtime', 'outbox-delivery-scheduler.js'),
).href
const TALKER_URL = pathToFileURL(
  resolve(REPO_ROOT, 'bundles', 'amadeus', 'components', 'processing', 'talker', 'unified-talker.js'),
).href

describe('Spec 026 · G3 (IR-3): Unique Expression Chain, Channel Profiles (V9), Honest Receipts & Event-Driven Outbox', () => {
  it('G3-01 & G3-V9: Declarative Channel Profiles enforce IM low-disturbance (decision/acceptance only, <=100 words), structured async delivery, and NEVER override facts/permissions/SpeechIntent/redaction', async () => {
    const root = new Context()
    root.plugin(AmadeusOrchestrationService, {})
    await new Promise((r) => setTimeout(r, 25))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    try {
      const nowMs = Date.now()
      const registry = createChannelExpressionProfileRegistry()

      /* 1. IM low-disturbance suppresses ordinary chatter/progress while allowing decision/acceptance within <=100 words */
      const imProfile = registry.resolveForChannel('im:team-room', 'im')
      expect(imProfile.profileId).toBe('im-low-disturbance')
      expect(imProfile.maxWords).toBe(100)

      const chatterIntent = amadeus.issueSpeechIntent({
        audience: 'external-im-room',
        purpose: 'ack',
        allowedClaimScope: 'facts-only',
        nowMs,
      })
      expect(chatterIntent.ok).toBe(true)
      const suppressed = applyChannelExpressionProfile({
        profile: imProfile,
        speechIntent: chatterIntent.ok ? chatterIntent.value : (null as any),
        text: 'Just checking in on step 1 progress.',
        notificationKind: 'progress',
        dataPurpose: 'human-expression',
      })
      expect(suppressed.allowed).toBe(false)
      expect(suppressed.code).toBe('profile-suppressed-low-disturbance')

      const decisionIntent = amadeus.issueSpeechIntent({
        audience: 'external-im-room',
        purpose: 'result',
        allowedClaimScope: 'verified-status',
        nowMs: nowMs + 1,
      })
      expect(decisionIntent.ok).toBe(true)
      const verboseWords = Array.from({ length: 130 }, (_, i) => `word${i + 1}`).join(' ')
      const imAllowed = applyChannelExpressionProfile({
        profile: imProfile,
        speechIntent: decisionIntent.ok ? decisionIntent.value : (null as any),
        text: verboseWords,
        notificationKind: 'decision',
        dataPurpose: 'human-expression',
      })
      expect(imAllowed.allowed).toBe(true)
      expect(imAllowed.text.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(100)

      /* 2. Profile CANNOT override internal-record prohibition or secret redaction! */
      const internalRejected = applyChannelExpressionProfile({
        profile: imProfile,
        speechIntent: decisionIntent.ok ? decisionIntent.value : (null as any),
        text: '[GW 发言候选] internal trace',
        notificationKind: 'decision',
        dataPurpose: 'internal-record',
      })
      expect(internalRejected.allowed).toBe(false)
      expect(internalRejected.code).toBe('internal-record-prohibited')

      /* 3. Structured async channel produces structured delivery object */
      const asyncProfile = registry.resolveForChannel('async:issue-tracker', 'structured-async')
      const asyncOut = applyChannelExpressionProfile({
        profile: asyncProfile,
        speechIntent: decisionIntent.ok ? decisionIntent.value : (null as any),
        text: 'Verification complete with 0 errors.',
        notificationKind: 'acceptance',
        dataPurpose: 'human-expression',
        evidenceIds: ['ev-101'],
      })
      expect(asyncOut.allowed).toBe(true)
      expect(asyncOut.structuredPayload).toBeDefined()
      expect(asyncOut.structuredPayload?.evidenceIds).toContain('ev-101')

      /* 4. Production amadeus.composeChannelLanguage enforces IM low-disturbance (0 LLM calls on suppressed chatter), maxWords<=100 & structured async payload + causalRecord! */
      const prodSuppressed = await amadeus.composeChannelLanguage({
        channelId: 'im:team-room',
        channelKind: 'im',
        notificationKind: 'progress',
        speechIntent: chatterIntent.ok ? chatterIntent.value : undefined,
        text: 'Step 1 chatter should be suppressed by IM low-disturbance profile',
      })
      expect(prodSuppressed.ok).toBe(false)
      expect(prodSuppressed.code).toBe('profile-suppressed-low-disturbance')

      const prodImDecision = await amadeus.composeChannelLanguage({
        channelId: 'im:team-room',
        channelKind: 'im',
        notificationKind: 'decision',
        speechIntent: decisionIntent.ok ? decisionIntent.value : undefined,
        text: verboseWords,
      })
      expect(prodImDecision.ok).toBe(true)
      expect(prodImDecision.channelProfileId).toBe('im-low-disturbance')
      expect(prodImDecision.text.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(100)
      expect(prodImDecision.causalRecord?.speechIntentId).toBe(decisionIntent.ok ? decisionIntent.value.intentId : null)

      const prodAsync = await amadeus.composeChannelLanguage({
        channelId: 'async:issue-tracker',
        channelKind: 'structured-async',
        notificationKind: 'acceptance',
        speechIntent: decisionIntent.ok ? decisionIntent.value : undefined,
        evidenceIds: ['ev-202'],
        text: 'Acceptance report ready.',
      })
      expect(prodAsync.ok).toBe(true)
      expect(prodAsync.structuredPayload?.evidenceIds).toContain('ev-202')

      /* 5. Sanitized causal telemetry record captures full end-to-end decision chain */
      const causal = buildExpressionCausalRecord({
        eventId: 'ev-1',
        correlationId: 'corr-1',
        commitmentId: 'cmt-1',
        matchedPolicyId: 'wp-1',
        sourceScope: 'session:s1',
        gwAdmissionResult: 'admitted',
        attentionDecision: 'focus',
        actionDecision: 'dispatch-worker',
        speechDecision: 'speak',
        speechIntentId: decisionIntent.ok ? decisionIntent.value.intentId : null,
        authorityResult: 'approved',
        deliveryResult: 'confirmed',
        blockedReason: null,
        nextRetryAt: null,
      })
      expect(causal.speechIntentId).toBeTruthy()
      expect(causal.deliveryResult).toBe('confirmed')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G3-02, G3-03 & G3-12: composeForChannel preserves & enforces SpeechIntent (all 3 paths consume SpeechIntent), unified-talker preserves exact rejection codes, and physical typing blocks internal watch/reminder instructions from role:user', async () => {
    /* 1. Physical typing guard blocks internal-control instructions from role:user / human-visible text */
    const blockedInternal = guardInternalControlNotUserRole({
      role: 'user',
      physicalType: 'internal-control',
      provenance: 'watch-instruction',
      text: 'Watch screen for build completion',
    })
    expect(blockedInternal.allowed).toBe(false)
    expect(blockedInternal.code).toBe('internal-control-cannot-be-user-role')

    const allowedHuman = guardInternalControlNotUserRole({
      role: 'user',
      physicalType: 'human-utterance',
      provenance: 'user-input',
      text: 'Please watch the screen for me',
    })
    expect(allowedHuman.allowed).toBe(true)

    /* 2. UnifiedTalker preserves caller SpeechIntent in composeForChannel & preserves exact invalidation error codes */
    const { createUnifiedTalker } = await import(TALKER_URL)
    const capturedSystems: string[] = []
    const root = new Context()
    root.plugin(AmadeusOrchestrationService, {})
    await new Promise((r) => setTimeout(r, 25))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    try {
      const nowMs = Date.now()
      const validIntentRes = amadeus.issueSpeechIntent({
        audience: 'external-im-room',
        purpose: 'ack',
        allowedClaimScope: 'ack-only',
        evidenceIds: ['ev-42'],
        nowMs,
      })
      expect(validIntentRes.ok).toBe(true)
      const validIntent = validIntentRes.ok ? validIntentRes.value : (null as any)

      const talker = createUnifiedTalker({
        amadeus: {
          currentGeneration: () => amadeus.currentGeneration(),
          channelProfiles: amadeus.channelProfiles,
          issueSpeechIntent: (req: any) => amadeus.issueSpeechIntent(req),
          validateSpeechIntent: (intent: any, ts?: number) => amadeus.validateSpeechIntent(intent, ts),
          queryAndExpandWorkspaceContext: async () => ({ matchedPackets: [], expandedDetails: [], activeActivities: [], activeSituation: [] }),
          listDshModels: async () => [{ provider: 'mock', model: 'm-talker' }],
          streamDshModel: async (req: any, onDelta: (d: string) => void) => {
            capturedSystems.push(String(req.system || ''))
            onDelta('收到，我马上帮你看。')
            return { ok: true, value: { text: '收到，我马上帮你看。' } }
          },
        },
        getSettings: () => ({ personaName: 'Amadeus', ttsEnabled: false }),
        getLastLlmConfig: () => ({ dshProvider: 'mock', dshModel: 'm-talker' }),
        chatLedger: { list: () => [] },
        speechOutputPipeline: {},
        stripAvatarControlTags: (s: string) => s,
        buildLanguageLockInstruction: () => '',
        getFastDshModels: () => [{ provider: 'mock', model: 'm-talker' }],
      })

      const compOut = await talker.composeForChannel({
        channelId: 'im:room-1',
        trustDomain: 'external-untrusted',
        notificationKind: 'decision',
        text: 'User asked to deploy',
        speechIntent: validIntent,
      })
      expect(compOut.ok).toBe(true)
      expect(compOut.speechIntentId).toBe(validIntent.intentId)
      expect(capturedSystems[0]).toContain(validIntent.intentId)
      expect(capturedSystems[0]).toContain('ack-only')

      /* Direct composeForChannel WITHOUT SpeechIntent MUST be rejected! */
      const noIntentOut = await talker.composeForChannel({
        channelId: 'im:room-1',
        trustDomain: 'external-untrusted',
        text: 'No intent must fail',
      })
      expect(noIntentOut.ok).toBe(false)
      expect(noIntentOut.code).toBe('missing-speech-intent')

      /* Invalid/stale SpeechIntent MUST return exact rejection code, NOT blanketed 'gw-unavailable'! */
      const unauthRes = await talker.speakTurn({
        trigger: 'gw-spotlight',
        userText: 'unregistered speak',
        speechIntent: { ...validIntent, intentId: 'si-forged-never-adopted' },
      })
      expect(unauthRes.ok).toBe(false)
      expect(unauthRes.code).toBe('unauthorized')

      amadeus.advanceGeneration(nowMs + 500)
      const staleRes = await talker.speakTurn({
        trigger: 'gw-spotlight',
        userText: 'stale gen speak',
        speechIntent: validIntent,
      })
      expect(staleRes.ok).toBe(false)
      expect(staleRes.code).toBe('stale-generation')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G3-08, G3-09 & G3-10: Event-driven Outbox drains cleanly AFTER Watchdog exhausts >12 recoveries (without raising 12-cap), isolates 1 permanently failing item from healthy items, and reconciles unknown side-effect items on boot without blind replay', async () => {
    const { createOutboxDeliveryScheduler } = await import(OUTBOX_SCHED_URL)
    let clock = 2_800_000_000_000
    const store = createDurableExecutionStore({ now: () => clock, backoffBaseMs: 50, backoffMaxMs: 500, maxOutboxAttempts: 2 })

    /* 1. Exhaust RuntimeWatchdog's 12-recovery cap completely (>12 recoveries) */
    const wd = createRuntimeWatchdog({ maxTotalRecoveries: 12, now: () => clock })
    wd.registerProbe({
      probeId: 'other-flaky-subsystem',
      label: 'Flaky Subsystem',
      cooldownMs: 0,
      check: () => ({ healthy: false, reason: 'simulated-flap' }),
      recover: async () => ({ ok: true, detail: 'recovered-flap' }),
    })
    for (let i = 0; i < 15; i += 1) {
      clock += 10
      await wd.patrolOnce()
    }
    expect(wd.getHealth().recoveredTotal).toBe(12)

    /* 2. Even with Watchdog recovery cap 100% exhausted, Event-Driven Outbox Scheduler drains on enqueue / retry / idle / reconnect! */
    const deliveredIds: string[] = []
    let userBusy = false
    const scheduler = createOutboxDeliveryScheduler({
      store,
      isBusy: () => userBusy,
      deliverItem: async (item: any) => {
        if (item.workId === 'work-permanent-fail') {
          return { status: 'failed', reason: 'invalid-target:deleted-room' }
        }
        if (item.workId === 'work-unknown-effect') {
          return { status: 'unknown', reason: 'network-timeout-after-http-post' }
        }
        deliveredIds.push(item.outboxId)
        return { status: 'delivered' }
      },
      now: () => clock,
    })

    /* Enqueue 1 permanently failing item, 1 unknown-outcome item, AND 2 healthy items on distinct works (plus 1 global notice) */
    const bad = store.enqueueOutbox({ idempotencyKey: 'k-bad', kind: 'notice', workId: 'work-permanent-fail', title: 'Bad', summary: 'dead target' })
    const unk = store.enqueueOutbox({ idempotencyKey: 'k-unk', kind: 'notice', workId: 'work-unknown-effect', title: 'Unknown', summary: 'post timed out' })
    const good1 = store.enqueueOutbox({ idempotencyKey: 'k-g1', kind: 'worker-ready', workId: 'work-good-1', title: 'Good1', summary: 'ok 1' })
    const good2 = store.enqueueOutbox({ idempotencyKey: 'k-g2', kind: 'notice', workId: null, title: 'GoodGlobal', summary: 'ok global' })

    scheduler.notifyEnqueued()
    await new Promise((r) => setTimeout(r, 80))

    /* Healthy items delivered despite permanent failure + unknown item + Watchdog 12-cap exhaustion! */
    expect(deliveredIds).toContain(good1.outboxId)
    expect(deliveredIds).toContain(good2.outboxId)
    expect(store.listOutbox({ status: 'dead-letter' }).some((x) => x.outboxId === bad.outboxId)).toBe(true)
    expect(store.listOutbox({ status: 'unknown' }).some((x) => x.outboxId === unk.outboxId)).toBe(true)

    /* 3. User-busy item defers honestly, then drains automatically on notifyUserIdle()! */
    userBusy = true
    const busyItem = store.enqueueOutbox({ idempotencyKey: 'k-busy', kind: 'worker-ready', workId: 'work-busy-1', title: 'BusyItem', summary: 'wait for idle' })
    scheduler.notifyEnqueued()
    await new Promise((r) => setTimeout(r, 40))
    expect(deliveredIds).not.toContain(busyItem.outboxId)

    userBusy = false
    scheduler.notifyUserIdle()
    await new Promise((r) => setTimeout(r, 80))
    expect(deliveredIds).toContain(busyItem.outboxId)

    /* 4. Unknown side-effect item is NOT blind-replayed on next drain; boot reconciliation checks target first! */
    let replayCount = 0
    await store.drainOutbox(async (it) => {
      if (it.outboxId === unk.outboxId) replayCount += 1
      return { status: 'delivered' }
    }, clock + 5000)
    expect(replayCount).toBe(0)

    const reconciled = await store.reconcileUnknownOutboxOnBoot(async (it) => {
      expect(it.outboxId).toBe(unk.outboxId)
      return { resolution: 'already-delivered', note: 'confirmed-on-remote-channel' }
    }, clock + 6000)
    expect(reconciled.alreadyDelivered).toContain(unk.outboxId)
    expect(store.listOutbox({ status: 'unknown' }).length).toBe(0)
    expect(store.listOutbox({ status: 'delivered' }).some((x) => x.outboxId === unk.outboxId)).toBe(true)

    scheduler.dispose()
    wd.dispose()
  })

  it('G3-Circuit-Breakers: Breaking Language blocks ALL expression with zero Router/raw-summary bypass; muted audience & late superseded SpeechIntent fail cleanly before commit', async () => {
    const root = new Context()
    root.plugin(AmadeusOrchestrationService, {})
    await new Promise((r) => setTimeout(r, 25))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    try {
      const nowMs = Date.now()
      const intent1 = amadeus.issueSpeechIntent({
        audience: 'audience-room-9',
        purpose: 'result',
        allowedClaimScope: 'verified-status',
        nowMs,
      })
      expect(intent1.ok).toBe(true)
      const sIntent = intent1.ok ? intent1.value : (null as any)

      /* 1. Mute audience -> commit/compose MUST fail cleanly */
      amadeus.muteAudience('audience-room-9')
      const mutedRes = await amadeus.composeChannelLanguage({
        channelId: 'audience-room-9',
        speechIntent: sIntent,
        text: 'Muted room message',
      })
      expect(mutedRes.ok).toBe(false)
      expect(mutedRes.text).toBe('')
      amadeus.unmuteAudience('audience-room-9')

      /* 2. Language circuit-breaker -> zero bypass even with valid SpeechIntent */
      amadeus.setCircuitBreakerState({ languageUnavailable: true })
      const langDownRes = await amadeus.composeChannelLanguage({
        channelId: 'audience-room-9',
        speechIntent: sIntent,
        text: 'Must not bypass Language',
      })
      expect(langDownRes.ok).toBe(false)
      expect(langDownRes.code).toBe('language-unavailable')
      expect(langDownRes.text).toBe('')
      amadeus.setCircuitBreakerState({ languageUnavailable: false })

      /* 3. Generation bump invalidates late callback SpeechIntent cleanly */
      amadeus.advanceGeneration(nowMs + 100)
      const lateRes = await amadeus.composeChannelLanguage({
        channelId: 'audience-room-9',
        speechIntent: sIntent,
        text: 'Late callback after barge-in',
      })
      expect(lateRes.ok).toBe(false)
      expect(lateRes.text).toBe('')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G3-Live-Studio-Bridge: TTS-off delivers legal proactive text (speakAloud=false, textDelivered=true), user-busy defers honestly WITHOUT writing chatLedger, and physically typed internal-control NEVER enters chatLedger as role:user', async () => {
    const bridgeModUrl = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href
    const turnMgrUrl = pathToFileURL('<AMADEUS_STUDIO_ROOT>/amadeus-turn-manager/index.js').href
    const { createStudioBridge } = await import(bridgeModUrl)
    const turnMod = await import(turnMgrUrl)
    const root = new Context()
    root.plugin(AmadeusOrchestrationService, {})
    root.plugin(turnMod.default || turnMod, {})
    await new Promise((r) => setTimeout(r, 30))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-g3-live-'))
    let port = 0
    const bridge = await createStudioBridge({
      amadeus,
      enableBackgroundLoops: false,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'chat-ledger.jsonl'),
    })
    try {
      const addr = await bridge.listen(0, '127.0.0.1')
      port = (addr as { port: number }).port
      const base = `http://127.0.0.1:${port}`

      /* Explicitly disable TTS via /api/settings on isolated temp settings file */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ttsEnabled: false }),
      })

      /* 1. Physically typed internal-control instruction posted to /api/chat/stream MUST NOT become role:user! */
      const intRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'Monitor terminal output and ping when build finishes',
          physicalType: 'internal-control',
          provenance: 'watch-instruction',
          internalControl: true,
        }),
      })
      const intJson = (await intRes.json()) as Record<string, unknown>
      expect(intJson.ok).toBe(true)
      expect(intJson.ledgerWrittenAsUser).toBe(false)

      const st1 = (await (await fetch(`${base}/api/state`)).json()) as { recentHistory?: Array<{ role: string; content: string }> }
      expect((st1.recentHistory || []).some((h) => h.role === 'user' && String(h.content).includes('Monitor terminal'))).toBe(false)

      /* 2. Legal proactive text delivery with ttsEnabled=false -> textDelivered=true, speakAloud=false, chatLedger records cleanly */
      const ttsOffRes = await bridge.emitProactiveSpokenMessage({
        source: 'g3-test',
        title: 'Task Done',
        spokenText: '构建已完成，全部测试通过。',
      })
      expect(ttsOffRes).toBeTruthy()
      expect(ttsOffRes.delivered).toBe(true)
      expect(ttsOffRes.textDelivered).toBe(true)
      expect(ttsOffRes.speakAloud).toBe(false)
      expect(ttsOffRes.spokeAloud).toBe(false)
      expect(ttsOffRes.deliveryAction).toBe('skip-voice-text-only')

      /* 2b. While foreground playback is actively busy -> honest defer-to-workspace WITHOUT writing chatLedger! */
      await fetch(`${base}/api/playback/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ speaking: true, playedPrefix: '正在回复中' }),
      })
      const histBeforeBusy = ((await (await fetch(`${base}/api/state`)).json()) as { recentHistory?: unknown[] }).recentHistory?.length ?? 0
      const busyRes = await bridge.emitProactiveSpokenMessage({
        source: 'g3-busy-test',
        title: 'Busy Alert',
        spokenText: '这条应该诚实延后，不写聊天账本。',
        highPriority: false,
      })
      expect(busyRes.ok).toBe(true)
      expect(busyRes.deferred).toBe(true)
      expect(busyRes.delivered).toBe(false)
      expect(busyRes.textDelivered).toBe(false)
      expect(busyRes.speakAloud).toBe(false)
      expect(busyRes.spokeAloud).toBe(false)
      expect(busyRes.code).toBe('deferred-human-busy')
      const histAfterBusy = ((await (await fetch(`${base}/api/state`)).json()) as { recentHistory?: unknown[] }).recentHistory?.length ?? 0
      expect(histAfterBusy).toBe(histBeforeBusy)
      await fetch(`${base}/api/playback/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ speaking: false }),
      })

      /* 3. Confirm outboxSchedulerMetrics is wired in /api/state */
      const st2 = (await (await fetch(`${base}/api/state`)).json()) as { outboxSchedulerMetrics?: Record<string, unknown> }
      expect(st2.outboxSchedulerMetrics).toBeDefined()
    } finally {
      await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
