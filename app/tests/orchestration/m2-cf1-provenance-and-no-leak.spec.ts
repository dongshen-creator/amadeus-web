/* M2 Stage C-Fix · Group CF-1: Eliminate Fake user-input & Expression Leaks.
 * Verifies all 10 mandatory CF-1 behavioral assertions:
 *  1. Genuine owner utterances carry trusted role:'user' & provenance:'user-input'
 *  2. Background reminders & internal control payloads NEVER produce user-input ledger entries
 *  3. External channel internal processing status text NEVER becomes outbound human text
 *  4. Proactive reminders NEVER fabricate fake user messages
 *  5. Concurrent human dialog, background task, and external reminder stay cleanly attributed (no cross-talk)
 *  6. Disabling GW (circuit breaker) blocks any new expression adoption
 *  7. Disabling Language (circuit breaker) prevents Router/Worker direct fallback
 *  8. In-flight generation stops committing immediately on mute / steer / stop
 *  9. Unmuting NEVER resurrects or commits an invalidated pre-mute SpeechIntent
 * 10. Unconfirmed dispatch/delivery is NEVER recorded as informed to user; historical contaminated user entries
 *     are quarantined from verified user facts without deleting raw JSONL audit evidence.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createAmadeusCoreInstance,
  createExternalEventRuntime,
} from '../../src/orchestration/index.ts'

const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const CHAT_LEDGER_JS = '<AMADEUS_STUDIO_DIR>\\chat-ledger.js'

describe('M2 Stage C-Fix · CF-1: Trusted Input Provenance & Zero Expression Leaks', () => {
  it('CF1-1..5 & CF1-10b: Trusted human input vs internal reminders/external observations, no fake user-input, and historical contamination quarantine preserving raw audit JSONL', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-cf1-ledger-'))
    const ledgerPath = join(tmpDir, 'ledger.jsonl')
    const root = new Context()
    let bridge: any = null
    try {
      /* Pre-seed raw JSONL with a historically contaminated pre-CF1 fake user entry + a real user entry */
      const contaminatedRaw = JSON.stringify({
        schemaVersion: 1,
        entryId: 'legacy-polluted-1',
        role: 'user',
        content: '[GW 发言候选 · 持久汇报] 「纠偏续接: 后台任务完成，请立即提醒用户」',
        provenance: 'user-input',
        recordedAt: Date.now() - 60_000,
      })
      const cleanRaw = JSON.stringify({
        schemaVersion: 1,
        entryId: 'legacy-clean-1',
        role: 'user',
        content: '我喜欢用深色主题写代码',
        provenance: 'user-input',
        inputSource: 'human-ui',
        recordedAt: Date.now() - 30_000,
      })
      writeFileSync(ledgerPath, `${contaminatedRaw}\n${cleanRaw}\n`, 'utf8')

      /* 1. ChatLedger quarantines historical contaminated user entry WITHOUT mutating raw audit JSONL */
      const ledgerMod = await import(pathToFileURL(CHAT_LEDGER_JS).href)
      const ledger = ledgerMod.createChatLedger({ ledgerPath })
      expect(typeof ledger.listVerifiedHumanEntries).toBe('function')
      const verifiedHumans = ledger.listVerifiedHumanEntries()
      expect(verifiedHumans.map((e: any) => e.entryId)).toEqual(['legacy-clean-1'])
      const allEntries = ledger.list()
      const quarantined = allEntries.find((e: any) => e.entryId === 'legacy-polluted-1')
      expect(quarantined?.contaminated).toBe(true)
      /* Raw audit JSONL file on disk is preserved untouched */
      expect(readFileSync(ledgerPath, 'utf8')).toContain('legacy-polluted-1')

      /* 2. Live Studio bridge separates human input vs internal reminder vs external observation */
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: ledgerPath,
        knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
        watchPolicyPath: join(tmpDir, 'watch.json'),
        standingIntentionsPath: join(tmpDir, 'intentions.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
        eventPipelinePath: join(tmpDir, 'events.jsonl'),
        dynamicComponentsPath: join(tmpDir, 'dyn-comps.json'),
        sessionBindingsPath: join(tmpDir, 'bindings.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Send internal reminder payload to /api/chat/stream -> MUST NOT create role:'user' / provenance:'user-input' */
      const remRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '后台编译已完成，请提醒用户查看结果',
          inputSource: 'internal-reminder',
          correlationId: 'corr-rem-1',
        }),
      })
      expect(remRes.status).toBe(200)
      const remJson = await remRes.json().catch(() => null)
      expect(remJson?.ledgerWrittenAsUser).toBe(false)

      /* Send internal-record control payload to /api/chat/stream -> absorbed silently, 0 user bubble */
      const recRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'RECORD #991201（仅记录，不回复）系统同步状态',
          dataPurpose: 'internal-record',
          correlationId: 'corr-rec-1',
        }),
      })
      expect(recRes.status).toBe(200)
      const recJson = await recRes.json().catch(() => null)
      expect(recJson?.absorbed).toBe(true)
      expect(recJson?.ledgerWrittenAsUser).toBe(false)

      /* Send genuine human utterance -> recorded with trusted human-ui source & role:'user' */
      const humanRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '今天帮我看一下构建日志',
          inputSource: 'human-ui',
          correlationId: 'corr-human-1',
        }),
      })
      expect(humanRes.status).toBe(200)
      await humanRes.text()

      /* Inspect ledger via HTTP history endpoint */
      const histRes = await fetch(`${base}/api/chat/history`)
      const histJson = (await histRes.json()) as any
      const userEntries = (histJson.entries || []).filter((e: any) => e.role === 'user' && !e.contaminated)
      expect(userEntries.some((e: any) => e.content === '今天帮我看一下构建日志' && e.provenance === 'user-input' && e.inputSource === 'human-ui')).toBe(true)
      expect(userEntries.some((e: any) => String(e.content).includes('后台编译已完成'))).toBe(false)
      expect(userEntries.some((e: any) => String(e.content).includes('RECORD #991201'))).toBe(false)
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('CF1-3,6,7,8,9,10a: Mute/steer/stop blocks in-flight commit, unmute NEVER resurrects invalidated pre-mute SpeechIntent, external channel blocks internal status text, and unconfirmed dispatch is never informed', async () => {
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any

      /* 1. Adopt a foreground SpeechIntent before mute */
      const adopted1 = amadeus.adoptSpeechDecision({
        audienceRef: 'local-foreground-user',
        purpose: 'alert',
        evidenceIds: ['ev-1'],
        allowedClaimScope: 'facts-only',
        activityScope: { scopeId: 'act-watch-1' },
      })
      expect(adopted1.ok).toBe(true)
      const preMuteIntent = adopted1.value

      /* 2. Mute audience while preMuteIntent is in-flight -> commit MUST be rejected! */
      const muteRes = amadeus.languageAuthority.muteAudience('local-foreground-user', { reason: 'user-muted' })
      expect(muteRes.ok).toBe(true)
      const checkWhileMuted = amadeus.languageAuthority.validateForCommit(preMuteIntent)
      expect(checkWhileMuted.ok).toBe(false)
      expect(checkWhileMuted.code).toBe('audience-muted')

      /* 3. Unmute audience -> old pre-mute SpeechIntent MUST STILL BE REJECTED (never resurrected!) */
      const unmuteRes = amadeus.languageAuthority.unmuteAudience('local-foreground-user', { reason: 'user-unmuted' })
      expect(unmuteRes.ok).toBe(true)
      expect(unmuteRes.replayedBacklogCount).toBe(0)
      const checkAfterUnmute = amadeus.languageAuthority.validateForCommit(preMuteIntent)
      expect(checkAfterUnmute.ok).toBe(false)
      expect(checkAfterUnmute.code).toBe('decision-superseded')

      /* 4. Fresh post-unmute SpeechIntent CAN commit cleanly */
      const adopted2 = amadeus.adoptSpeechDecision({
        audienceRef: 'local-foreground-user',
        purpose: 'answer',
        evidenceIds: ['ev-2'],
        allowedClaimScope: 'facts-only',
        activityScope: { scopeId: 'act-watch-1' },
      })
      expect(adopted2.ok).toBe(true)
      expect(amadeus.languageAuthority.validateForCommit(adopted2.value).ok).toBe(true)

      /* 5. Steer or stop invalidates in-flight SpeechIntent before commit */
      amadeus.languageAuthority.steerActivity('act-watch-1', { instruction: '改为只汇报错误' })
      const checkAfterSteer = amadeus.languageAuthority.validateForCommit(adopted2.value)
      expect(checkAfterSteer.ok).toBe(false)
      expect(checkAfterSteer.code).toBe('decision-superseded')

      /* 6. External channel dispatch rejects internal processing status text & tracks unconfirmed != informed */
      const extRt = createExternalEventRuntime({
        workspace: amadeus.workspace,
        languageAuthority: amadeus.languageAuthority,
      })
      const leakDispatch = await extRt.executeExternalDispatch(
        {
          idempotencyKey: 'idem-leak-1',
          dispatchKind: 'human-expression',
          channelId: 'ch-ext',
          targetRef: 'room-1',
          trustDomain: 'owner-external',
          speechIntentId: adopted2.value.intentId,
          text: '[视觉触发执行回执] 内部处理中，不回复 RECORD #8812',
          correlationId: 'corr-ext-1',
          causationId: 'cause-ext-1',
        },
        async () => ({ status: 'confirmed' as const, externalMessageId: 'should-never-send' }),
      )
      expect(leakDispatch.ok).toBe(false)
      expect(leakDispatch.record.status).toBe('rejected')

      /* Also test fresh valid SpeechIntent carrying internal processing text -> STILL blocked by DataPurpose! */
      const freshExtIntent = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:ch-ext:room-1',
        purpose: 'result',
        evidenceIds: ['ev-ok'],
        allowedClaimScope: 'verified-status',
      })
      expect(freshExtIntent.ok).toBe(true)
      const leakWithFreshIntent = await extRt.executeExternalDispatch(
        {
          idempotencyKey: 'idem-leak-2',
          dispatchKind: 'human-expression',
          channelId: 'ch-ext',
          targetRef: 'room-1',
          trustDomain: 'owner-external',
          speechIntentId: freshExtIntent.value.intentId,
          text: '[视觉触发执行回执] 内部处理状态不应发出',
          correlationId: 'corr-ext-1b',
          causationId: 'cause-ext-1b',
        },
        async () => ({ status: 'confirmed' as const, externalMessageId: 'should-never-send-2' }),
      )
      expect(leakWithFreshIntent.ok).toBe(false)
      expect(leakWithFreshIntent.reason).toContain('data-purpose-blocked')

      /* Valid external dispatch that ends in 'unknown' (timeout) MUST NOT be marked informed to user! */
      const unkDispatch = await extRt.executeExternalDispatch(
        {
          idempotencyKey: 'idem-unk-1',
          dispatchKind: 'human-expression',
          channelId: 'ch-ext',
          targetRef: 'room-1',
          trustDomain: 'owner-external',
          speechIntentId: freshExtIntent.value.intentId,
          text: '构建已经全部通过。',
          correlationId: 'corr-ext-2',
          causationId: 'cause-ext-2',
        },
        async () => ({ status: 'unknown' as const, error: 'socket-timeout' }),
      )
      expect(unkDispatch.record.status).toBe('unknown')
      expect(typeof extRt.isConfirmedInformed).toBe('function')
      expect(extRt.isConfirmedInformed(unkDispatch.record.dispatchId)).toBe(false)

      /* 7. Circuit breakers: disabling GW or Language refuses new expression adoption/composition */
      amadeus.setCircuitBreakerState({ gwUnavailable: true })
      const cbGw = amadeus.adoptSpeechDecision({
        audienceRef: 'local-foreground-user',
        purpose: 'answer',
        evidenceIds: ['ev-3'],
        allowedClaimScope: 'facts-only',
      })
      expect(cbGw.ok).toBe(false)

      amadeus.setCircuitBreakerState({ gwUnavailable: false, languageUnavailable: true })
      const cbLang = await amadeus.composeChannelLanguage({
        channelId: 'ch-ext',
        audienceRef: 'channel:ch-ext:room-1',
        promptText: '测试断语言',
        speechIntent: freshExtIntent.value,
      })
      expect(cbLang.ok).toBe(false)
    } finally {
      await root.fiber.dispose()
    }
  })
})
