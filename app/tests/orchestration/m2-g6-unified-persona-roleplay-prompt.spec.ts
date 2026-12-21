import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import {
  createPersonaAuthority,
  type PersonaAuthority,
} from '../../src/orchestration/persona-authority.ts'
import { createSqliteMemoryStore } from '../../src/memory/sqlite-memory-store.ts'
import { createPhaseTreeStore } from '../../src/memory/phase-tree-and-reflector.ts'

function makeMockCordisCtx() {
  return {
    get: () => undefined,
    on: () => () => {},
    effect: () => () => {},
    inject: () => {},
  } as never
}

describe('Spec 026 · G6 + RP-1: Unified Authoritative Persona, PHASE-Tree Sync, Zero Truncation & Full Roleplay Prompt Modules', () => {
  it('G6-01: Single authoritative PersonaAuthority syncs with PHASE-Tree (identity locked, uncapped 6,500+ chars, versioned stable prefix cache, 0 extra LLM calls)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ama-g6-phase-'))
    const store = await createSqliteMemoryStore({
      dbPath: join(dir, 'mem.sqlite'),
      assetDir: join(dir, 'assets'),
    })
    try {
      const phaseTree = createPhaseTreeStore({ store })
      const authority: PersonaAuthority = createPersonaAuthority({
        subjectIdentity: 'amadeus-core-subject',
        personaName: 'Amadeus',
        phaseTree,
      })

      const longPrompt = `${'# Section A\n'}${'This is a detailed authoritative persona specification sentence for testing uncapped storage. '.repeat(80)}END_MARKER_6500`
      expect(longPrompt.length).toBeGreaterThan(6500)

      /* Updating identity WITHOUT human authorization MUST fail (PHASE-Tree resistance layer 4) */
      const unauthId = await authority.updateIdentity({
        subjectIdentity: 'hijacked-identity',
        authorizedByHuman: false,
      })
      expect(unauthId.ok).toBe(false)
      expect(unauthId.code).toBe('identity-requires-human-authorization')
      expect(authority.getSnapshot().subjectIdentity).toBe('amadeus-core-subject')

      /* Duplicate or whitespace evidence IDs MUST NOT bypass >=2 persona resistance rule! */
      const dupEv = await authority.updateBasePersona({
        basePrompt: 'Should be rejected due to duplicate evidence IDs',
        authorizedByHuman: false,
        evidenceRecordIds: ['ev-same', 'ev-same', '   '],
      })
      expect(dupEv.ok).toBe(false)
      expect(dupEv.code).toBe('persona-requires-evidence')

      /* Runtime invalid overlay layer & array/invalid-enum override MUST be rejected! */
      const badLayer = authority.setOverlayCue({ scopeKey: 'global', layer: 'identity' as never, note: 'hijack' })
      expect(badLayer.ok).toBe(false)
      expect(badLayer.code).toBe('invalid-input')

      /* Session + Moment overlay cues coexist on the same scopeKey without clobbering each other */
      expect(authority.setOverlayCue({ scopeKey: 'local-foreground', layer: 'session', note: 'session-cue-A' }).ok).toBe(true)
      expect(authority.setOverlayCue({ scopeKey: 'local-foreground', layer: 'moment', note: 'moment-cue-B' }).ok).toBe(true)

      /* Updating base persona prompt stores FULL 6,500+ char prompt with ZERO truncation and advances personaRevision */
      const revBefore = authority.getSnapshot().personaRevision
      const upd = await authority.updateBasePersona({
        personaName: 'Amadeus',
        basePrompt: longPrompt,
        authorizedByHuman: true,
        evidenceRecordIds: ['human-settings-save'],
      })
      expect(upd.ok).toBe(true)
      expect(authority.getSnapshot().personaRevision).toBe(revBefore + 1)
      expect(authority.getSnapshot().basePrompt).toBe(longPrompt)
      expect(authority.getSnapshot().basePrompt.endsWith('END_MARKER_6500')).toBe(true)

      /* Versioned stable prefix cache hits across repeated turns & model switches with 0 extra persona LLM calls */
      const p1 = authority.composeSystemPrefix({
        channelId: 'local-foreground',
        trustDomain: 'local-trusted',
        audience: 'local-foreground-user',
        dynamicContext: 'Turn 1 dynamic time: 10:00:01',
      })
      const p2 = authority.composeSystemPrefix({
        channelId: 'local-foreground',
        trustDomain: 'local-trusted',
        audience: 'local-foreground-user',
        dynamicContext: 'Turn 2 dynamic time: 10:00:09',
      })
      expect(p1.ok && p2.ok).toBe(true)
      expect(p1.staticPrefix).toBe(p2.staticPrefix)
      expect(p1.prefixCacheKey).toBe(p2.prefixCacheKey)
      expect(p1.staticPrefix).toContain('END_MARKER_6500')
      expect(p1.staticPrefix).not.toContain('10:00:01')
      expect(p2.dynamicTail).toContain('10:00:09')
      expect(p1.extraLlmCalls).toBe(0)
      expect(p2.cacheHit).toBe(true)

      /* Synced into PHASE-Tree persona layer */
      const layerView = await phaseTree.getActiveLayerView({ subjectId: 'amadeus-core-subject' })
      expect(layerView.persona.length).toBeGreaterThanOrEqual(1)
    } finally {
      await store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('G6-02: Channel & instance incremental style overrides work legally while mechanically forbidding overrides to identity, facts, permissions, audience, SpeechIntent, control state, or redaction', () => {
    const authority = createPersonaAuthority({
      subjectIdentity: 'amadeus-primary',
      personaName: 'Amadeus',
      basePrompt: 'Authoritative base prompt body.',
    })

    /* Legal channel style override */
    const okCh = authority.setChannelOverride('im-room-1', {
      toneHint: 'concise-professional',
      brevityHint: 'keep under 2 sentences',
      allowAvatarTags: false,
    })
    expect(okCh.ok).toBe(true)

    /* Forbidden invariant override attempts MUST be mechanically rejected! */
    const badIdentity = authority.setChannelOverride('im-room-1', {
      toneHint: 'casual',
      overrideIdentity: 'other-bot',
    } as never)
    expect(badIdentity.ok).toBe(false)
    expect(badIdentity.code).toBe('override-forbidden-invariant')

    const badPerm = authority.setInstanceOverride('inst-1', {
      overridePermissions: 'admin-all',
    } as never)
    expect(badPerm.ok).toBe(false)
    expect(badPerm.code).toBe('override-forbidden-invariant')

    const badRedaction = authority.setChannelOverride('im-room-1', {
      disableRedaction: true,
    } as never)
    expect(badRedaction.ok).toBe(false)
    expect(badRedaction.code).toBe('override-forbidden-invariant')

    const secretInject = authority.setChannelOverride('im-room-1', {
      extraStyleSuffix: 'Use sk-proj-1234567890abcdefghijklmnop as password',
    })
    expect(secretInject.ok).toBe(false)
    expect(secretInject.code).toBe('secret-prohibited')

    /* Array, empty object, or invalid enum values MUST return invalid-input (never empty-success!) */
    expect(authority.setChannelOverride('im-room-1', [] as never).code).toBe('invalid-input')
    expect(authority.setChannelOverride('im-room-1', {} as never).code).toBe('invalid-input')
    expect(authority.setChannelOverride('im-room-1', { formality: 'invalid-enum' } as never).code).toBe('invalid-input')
    expect(authority.setChannelOverride('im-room-1', { allowAvatarTags: 'yes' } as never).code).toBe('invalid-input')

    /* Secret in renderedStaticOverride or input.toneHint MUST NEVER enter staticPrefix! */
    const secRender = authority.composeSystemPrefix({
      channelId: 'im-room-1',
      trustDomain: 'external-untrusted',
      renderedStaticOverride: 'Leaked AKIAIOSFODNN7EXAMPLE1234',
      toneHint: 'password=supersecretvalue',
    })
    expect(secRender.staticPrefix).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(secRender.staticPrefix).not.toContain('supersecretvalue')
    expect(secRender.staticPrefix).toContain('Authoritative base prompt body.')

    /* Same subjectIdentity across foreground & external channel, distinct legal style */
    const fg = authority.composeSystemPrefix({ channelId: 'local-foreground', trustDomain: 'local-trusted', audience: 'local-foreground-user' })
    const im = authority.composeSystemPrefix({ channelId: 'im-room-1', trustDomain: 'external-untrusted', audience: 'im-room-1' })
    expect(fg.subjectIdentity).toBe('amadeus-primary')
    expect(im.subjectIdentity).toBe('amadeus-primary')
    expect(im.staticPrefix).toContain('concise-professional')
    expect(fg.staticPrefix).not.toContain('concise-professional')
  })

  it('G6-03 (RP-1): Edge default-persona-prompt.js installs full Amadeus roleplay prompt (§§0-12 uncapped), dynamic variables, Module C (ja), optional Module B (okabeMode default false), and foreground-only avatar tags', async () => {
    const promptUrl = pathToFileURL(resolve(process.cwd(), '../bundles/amadeus/components/processing/talker/default-persona-prompt.js')).href
    const mod = (await import(promptUrl)) as {
      DEFAULT_AMADEUS_ROLEPLAY_PROMPT: string
      renderAmadeusRoleplayPrompt: (opts: Record<string, unknown>) => { staticPrefix: string; dynamicTail: string; fullPrompt: string }
    }
    expect(typeof mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toBe('string')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT.length).toBeGreaterThan(3500)
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('# 角色：Amadeus')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('## 0. 最高原则')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('## 6. 情绪触发表')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('## 10. 安全阀（优先级高于人设）')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('## 11. 示例对话（用来校准节奏与语气）')
    expect(mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT).toContain('## 12. 初始化')

    /* Default render (Chinese foreground, okabeMode off) */
    const fgDefault = mod.renderAmadeusRoleplayPrompt({
      userName: '研究员',
      relationshipStage: 2,
      currentTimeText: '2026-12-20 18:00:00',
      longTermMemorySummary: '偏好简明技术回答',
      speechLanguage: 'zh',
      okabeMode: false,
      surface: 'foreground',
    })
    expect(fgDefault.staticPrefix).toContain('研究员')
    expect(fgDefault.staticPrefix).toContain('阶段 2')
    expect(fgDefault.staticPrefix).not.toContain('## 冈部模式')
    expect(fgDefault.staticPrefix).not.toContain('## 日语输出口吻对照')
    expect(fgDefault.staticPrefix).not.toContain('2026-12-20 18:00:00')
    expect(fgDefault.staticPrefix).toContain('[exp:')
    expect(fgDefault.dynamicTail).toContain('2026-12-20 18:00:00')
    expect(fgDefault.dynamicTail).toContain('偏好简明技术回答')

    /* Japanese mode activates Module C; okabeMode=true activates Module B; external surface omits [exp:]/[mot:] */
    const extJaOkabe = mod.renderAmadeusRoleplayPrompt({
      speechLanguage: 'ja',
      okabeMode: true,
      surface: 'external',
    })
    expect(extJaOkabe.staticPrefix).toContain('## 日语输出口吻对照')
    expect(extJaOkabe.staticPrefix).toContain('まったく／ちょっと待って／ばかじゃないの？')
    expect(extJaOkabe.staticPrefix).toContain('## 冈部模式')
    expect(extJaOkabe.staticPrefix).not.toContain('[exp:')
  })

  it('G6-04: All 3 expression paths (foreground Talker, multi-instance composeForChannel, headless builtin-components fallback) consume single authoritative uncapped PersonaAuthority with zero drift on model switch', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ama-g6-3path-'))
    const capturedSystems: { readonly path: string; readonly model: string; readonly system: string }[] = []
    const core = createAmadeusCoreInstance(makeMockCordisCtx(), {
      principalId: 'owner',
      personaId: 'amadeus',
      memoryDbPath: join(tmp, 'mem.sqlite'),
      memoryAssetDir: join(tmp, 'assets'),
    })
    try {
      const promptUrl = pathToFileURL(resolve(process.cwd(), '../bundles/amadeus/components/processing/talker/default-persona-prompt.js')).href
      const talkerUrl = pathToFileURL(resolve(process.cwd(), '../bundles/amadeus/components/processing/talker/unified-talker.js')).href
      const mod = (await import(promptUrl)) as { DEFAULT_AMADEUS_ROLEPLAY_PROMPT: string }
      const talkerMod = (await import(talkerUrl)) as { createUnifiedTalker: (deps: Record<string, unknown>) => { speakTurn: (i: Record<string, unknown>) => Promise<{ ok: boolean }>; composeForChannel: (i: Record<string, unknown>) => Promise<{ ok: boolean }> } }
      await core.personaAuthority.updateBasePersona({
        personaName: 'Amadeus',
        basePrompt: mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
        authorizedByHuman: true,
        evidenceRecordIds: ['test-init'],
      })

      /* Fake DSH streaming + invoke on a thin facade wrapping core */
      const fakeAmadeus = Object.create(core)
      fakeAmadeus.canStreamDshModel = () => true
      fakeAmadeus.listDshModels = async () => [
        { provider: 'p1', model: 'model-alpha', supportsImage: false },
        { provider: 'p2', model: 'model-beta', supportsImage: false },
      ]
      fakeAmadeus.streamDshModel = async (req: { model: string; system: string; caller?: string }, onDelta: (d: string) => void) => {
        capturedSystems.push({ path: req.caller || 'stream', model: req.model, system: req.system })
        onDelta('测试回复。')
        return { ok: true, value: { text: '测试回复。', interrupted: false } }
      }

      const talker = talkerMod.createUnifiedTalker({
        amadeus: fakeAmadeus,
        chatLedger: { list: () => [] },
        getSettings: () => ({
          personaName: 'Amadeus',
          personaStyle: mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
          subtitleLanguage: 'auto',
          speechLanguage: 'ja',
          okabeMode: false,
          dshProvider: 'p1',
          dshModel: 'model-alpha',
        }),
        modelSupportsImageModality: () => false,
        resolveAuthorizedFailoverModels: async (m: unknown[]) => m,
        pickStickyOrConfiguredRouterModel: (r: unknown) => r,
        buildLanguageLockInstruction: () => '',
        getVisualHotFrames: () => [],
        speechOutputPipeline: {
          prepareClause: async () => ({ accepted: true, duplicate: false, speakAloud: false, subtitleText: '测试回复。', speechText: '测试回复。' }),
        },
        dispatchAvatarAction: () => {},
        broadcastEvent: () => {},
        recordChatEntry: () => {},
        getAudioOwnerSnapshot: () => ({ clientId: 'c1' }),
        stripAvatarControlTags: (t: string) => t,
        createAvatarTagFilter: () => ({ push: (d: string) => d, flush: () => '' }),
        hasTranslatableSpeechContent: () => true,
      })

      /* Path 1: Foreground speakTurn on model-alpha */
      const fgRes = await talker.speakTurn({
        trigger: 'user-input',
        userText: '你好',
        availableDshModels: [{ provider: 'p1', model: 'model-alpha', supportsImage: false }],
      })
      expect(fgRes.ok).toBe(true)

      /* Path 2: Multi-instance composeForChannel on model-beta (switched model!) */
      const si = core.workspace.issueSpeechIntent({
        audience: 'im-channel-7',
        purpose: 'answer',
        evidenceIds: [],
        commitmentIds: [],
        allowedClaimScope: 'facts-only',
        correlationId: 'corr-g6-ch7',
      })
      expect(si.ok).toBe(true)
      if (!si.ok) throw new Error('issueSpeechIntent failed')
      const chRes = await talker.composeForChannel({
        channelId: 'im-channel-7',
        trustDomain: 'external-untrusted',
        text: '请回复确认',
        speechIntent: si.value,
        notificationKind: 'decision',
        provider: 'p2',
        model: 'model-beta',
      })
      expect(chRes.ok).toBe(true)

      /* Both paths got full uncapped roleplay prompt + Module C (ja) + identical subject identity, ZERO truncation */
      const fgCaptured = capturedSystems.find((c) => c.path === 'talker-foreground')
      const chCaptured = capturedSystems.find((c) => c.path === 'talker-channel-compose')
      expect(fgCaptured?.system).toContain('## 11. 示例对话（用来校准节奏与语气）')
      expect(fgCaptured?.system).toContain('## 日语输出口吻对照')
      expect(fgCaptured?.system).toContain('前景 Live2D 演出标记兼容协议')
      expect(chCaptured?.system).toContain('## 11. 示例对话（用来校准节奏与语气）')
      expect(chCaptured?.system).not.toContain('前景 Live2D 演出标记兼容协议')

      /* Path 3: Real headless builtin-components.ts fallback (NO registered composer!) invokes real ctx.get('llm') via personaAuthority with instanceId! */
      let headlessSystemSeen = ''
      const headlessCore = createAmadeusCoreInstance(
        {
          get: (name: string) => {
            if (name === 'llm') {
              return {
                list: () => [{ provider: 'p3', model: 'model-gamma' }],
                stream: async function* (opts: { system?: string }) {
                  headlessSystemSeen = String(opts?.system || '')
                  yield { type: 'text-delta', delta: '无头渠道测试回复。' }
                },
              }
            }
            return undefined
          },
          on: () => () => {},
          effect: () => () => {},
          inject: () => {},
        } as never,
        {
          principalId: 'owner',
          personaId: 'amadeus',
          memoryDbPath: join(tmp, 'mem-headless.sqlite'),
          memoryAssetDir: join(tmp, 'assets-headless'),
        },
      )
      try {
        await headlessCore.personaAuthority.updateBasePersona({
          personaName: 'Amadeus',
          basePrompt: mod.DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
          authorizedByHuman: true,
          evidenceRecordIds: ['test-headless-init'],
        })
        headlessCore.personaAuthority.setInstanceOverride('lang-headless-chan', {
          brevityHint: 'instance-override-verified-headless',
        })
        const hSi = headlessCore.workspace.issueSpeechIntent({
          audience: 'headless-chan',
          purpose: 'answer',
          evidenceIds: [],
          commitmentIds: [],
          allowedClaimScope: 'facts-only',
          correlationId: 'corr-g6-headless',
        })
        expect(hSi.ok).toBe(true)
        if (!hSi.ok) throw new Error('hSi failed')
        const hRes = await headlessCore.composeChannelLanguage({
          channelId: 'headless-chan',
          trustDomain: 'external-untrusted',
          text: '无头通道回复测试',
          speechIntent: hSi.value,
          provider: 'p3',
          model: 'model-gamma',
        })
        expect(hRes.ok).toBe(true)
        expect(hRes.text).toContain('无头渠道测试回复')
        expect(headlessSystemSeen).toContain('## 11. 示例对话（用来校准节奏与语气）')
        expect(headlessSystemSeen).toContain('instance-override-verified-headless')
        const headlessPrefix = headlessCore.personaAuthority.composeSystemPrefix({
          channelId: 'headless-chan',
          trustDomain: 'external-untrusted',
          audience: 'headless-chan',
        })
        expect(headlessPrefix.ok).toBe(true)
        expect(headlessPrefix.staticPrefix).toContain('## 11. 示例对话（用来校准节奏与语气）')
        expect(headlessPrefix.subjectIdentity).toBe(core.personaAuthority.getSnapshot().subjectIdentity)
      } finally {
        await headlessCore.hostMemoryRuntime.dispose()
        headlessCore.disposeAll()
      }
    } finally {
      await core.hostMemoryRuntime.dispose()
      core.disposeAll()
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('G6-05 (RP-1): All legacy personaStyle truncation caps removed across studio-bridge.js, amadeus-cognition/index.js, and client.js (with byte parity)', () => {
    const bridgeSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\studio-bridge.js', 'utf8')
    const cognitionSrc = readFileSync('<AMADEUS_STUDIO_ROOT>\\amadeus-cognition\\index.js', 'utf8')
    const clientBundleSrc = readFileSync('<AMADEUS_REPO>\\bundles\\amadeus\\client.js', 'utf8')
    const clientStudioSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')

    /* Zero legacy 220 / 256 / 600 truncation caps on personaStyle! */
    expect(bridgeSrc).not.toMatch(/personaStyle[^;\n]{0,80}\.slice\(\s*0\s*,\s*(?:220|256|600)\s*\)/)
    expect(bridgeSrc).toContain('DEFAULT_AMADEUS_ROLEPLAY_PROMPT')
    expect(cognitionSrc).not.toMatch(/personaStyle:\s*\{\s*type:\s*'string',\s*maxLength:\s*256\s*\}/)
    expect(cognitionSrc).toMatch(/personaStyle:\s*\{\s*type:\s*'string',\s*maxLength:\s*131072\s*\}/)
    expect(cognitionSrc).toMatch(/maxPayloadBytes:\s*524288/)
    /* Client parity preserved strictly (only plugin id differs) */
    const normalizedBundle = clientBundleSrc.replace(/id:\s*'@local\/amadeus(?:-live-studio)?'/g, "id: '__PKG__'")
    const normalizedStudio = clientStudioSrc.replace(/id:\s*'@local\/amadeus(?:-live-studio)?'/g, "id: '__PKG__'")
    expect(normalizedBundle).toBe(normalizedStudio)
    /* Client personaStyle textarea has generous rows & NO maxLength truncation */
    expect(clientBundleSrc).not.toMatch(/personaStyle[\s\S]{0,160}maxLength/i)
  })
})
