/* M1.5-R4 RED -> GREEN Behavioral Test Suite:
 * R4-A: First-clause fast-path LLM->TTS streaming timestamps + semantic 3-way concurrency arbitration (continue-and-feed / yield-after-clause / barge-in-interrupt)
 * R4-B: Continuous Video Call + bounded volatile visual ring buffer + hard mechanical image budget cap (<=1 default, <=3 compare, 0 history accumulation, 0 fake user messages)
 * R4-C: Zero [主动汇报:...]/[系统通知:...] internal tag leakage + model-driven semantic proactive decision (speak-now / absorb-silently / defer-until-done)
 * R4-D: Atmospheric radial depth glow + top-bar pure Desk-Pet toggle + /amadeus-studio/pet token gate + Path B Windows host readiness + parallel TTS prefetch
 * R4-E: Single DSH plugin @local/amadeus consolidation (individual 3-category built-in component registration, ctx.amadeus M2 extensibility, clean Desktop profile)
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

async function importBundle(bundleName: string): Promise<ExternalPluginModule> {
  const fullPath = join('<AMADEUS_STUDIO_ROOT>', bundleName, 'index.js')
  return (await import(pathToFileURL(fullPath).href)) as ExternalPluginModule
}

describe('M1.5-R4: Full-Duplex Concurrent Streaming, Continuous Video Call, Semantic Proactive, Pure Desk-Pet & Single Plugin', () => {
  it('R4-A: first-clause fast-path emits clause 1 before LLM finishes and /api/turn/arbitrate makes semantic 3-way concurrency decisions using workspace context', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4-stream-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, turnMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-turn-manager'),
      importBundle('amadeus-live-studio'),
    ])

    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('llm')
      untyped.set('llm', {
        listProviders: () => ['mock-fast'],
        listModels: async () => [{ id: 'mock-stream-fast', name: 'Mock Stream Fast' }],
        stream: (opts: { messages?: Array<{ role?: string; content?: unknown }>; system?: string }) =>
          (async function* () {
            const sysText = String(opts?.system || '')
            const rawContent = opts?.messages?.[opts.messages.length - 1]?.content
            const userMsg = Array.isArray(rawContent)
              ? rawContent.map((b: { text?: string }) => String(b?.text || '')).join('\n')
              : String(rawContent || '')
            if (sysText.includes('continue-and-feed') || userMsg.includes('arbitration')) {
              if (userMsg.includes('同声传译') || userMsg.includes('second sentence')) {
                yield { type: 'text-delta', delta: '{"decision":"continue-and-feed","reason":"simultaneous-interpretation-stream"}' }
                return
              }
              if (userMsg.includes('顺便问一下')) {
                yield { type: 'text-delta', delta: '{"decision":"yield-after-clause","reason":"gentle-follow-up"}' }
                return
              }
              yield { type: 'text-delta', delta: '{"decision":"barge-in-interrupt","reason":"explicit-correction"}' }
              return
            }
            /* Deliberately staggered token stream: clause 1 arrives at 15ms, full reply finishes at 240ms */
            const chunks = [
              '[exp:smile1][mot:random1]好的我先帮你查一下，',
              '这边后台已经同步在扫描项目依赖和状态，',
              '等几秒钟跑完我立刻把完整结论告诉你。',
            ]
            for (let i = 0; i < chunks.length; i += 1) {
              await new Promise((r) => setTimeout(r, i === 0 ? 15 : 105))
              yield { type: 'text-delta', delta: chunks[i]! }
            }
          })(),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      await root.plugin(turnMod, {})

      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${boundPort}`

      /* 1. Streaming chat: verify first clause emits well before LLM finishes */
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '帮我看看项目状态' }),
      })
      const sseText = await chatRes.text()
      const events: Array<{ ev: string; data: Record<string, unknown> }> = []
      for (const blk of sseText.split(/\r?\n\r?\n/)) {
        let ev = ''
        let data = ''
        for (const ln of blk.split(/\r?\n/)) {
          if (ln.startsWith('event:')) ev = ln.slice(6).trim()
          else if (ln.startsWith('data:')) data += ln.slice(5).trim()
        }
        if (ev && data) {
          events.push({ ev, data: JSON.parse(data) as Record<string, unknown> })
        }
      }
      const sentences = events.filter((e) => e.ev === 'sentence')
      const doneEv = events.find((e) => e.ev === 'done')?.data
      expect(sentences.length).toBeGreaterThanOrEqual(2)
      const timing = doneEv?.streamingTiming as Record<string, number> | undefined
      expect(typeof timing?.llmFirstTokenAt).toBe('number')
      expect(typeof timing?.firstClauseAt).toBe('number')
      expect(typeof timing?.llmDoneAt).toBe('number')
      expect(timing!.firstClauseAt!).toBeLessThan(timing!.llmDoneAt!)

      /* 2. Semantic 3-way concurrency arbitration: simultaneous interpretation -> continue-and-feed (NO interrupt!) */
      const genBefore = root.amadeus.currentGeneration()
      const simRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: 'Here is the second sentence for simultaneous interpretation',
            taskContext: '同声传译模式：持续把英文会议同步译成中文播报',
            isSpeaking: true,
            playedText: '这里是第一句的译文',
            pendingQueueCount: 1,
          }),
        })
      ).json()) as Record<string, unknown>
      expect(simRes.ok).toBe(true)
      expect(simRes.decision).toBe('append-stream')
      expect(simRes.legacyDecision).toBe('continue-and-feed')
      expect(simRes.shouldInterrupt).toBe(false)
      expect(simRes.feedToPipeline).toBe(true)
      expect(root.amadeus.currentGeneration()).toBe(genBefore)

      /* 3. Gentle follow-up -> queue-after-current (legacy: yield-after-clause) */
      const yieldRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: '顺便问一下明天天气',
            isSpeaking: true,
            playedText: '好的已经',
            pendingQueueCount: 0,
          }),
        })
      ).json()) as Record<string, unknown>
      expect(yieldRes.ok).toBe(true)
      expect(yieldRes.decision).toBe('queue-after-current')
      expect(yieldRes.legacyDecision).toBe('yield-after-clause')
      expect(yieldRes.shouldInterrupt).toBe(false)

      /* 4. Semantic correction/stop -> interrupt-and-pivot + advances generation & drains */
      const bargeRes = (await (
        await fetch(`${base}/api/turn/arbitrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: '不对，你搞错服务器了，别改那个配置',
            isSpeaking: true,
            playedText: '我正在改生产服',
            pendingQueueCount: 2,
          }),
        })
      ).json()) as Record<string, unknown>
      expect(bargeRes.ok).toBe(true)
      expect(bargeRes.decision).toBe('interrupt-and-pivot')
      expect(bargeRes.legacyDecision).toBe('barge-in-interrupt')
      expect(bargeRes.shouldInterrupt).toBe(true)
      expect(root.amadeus.currentGeneration()).toBeGreaterThan(genBefore)
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4-B: continuous video call buffers compressed frames without fake user messages and mechanically caps images per LLM request (<=1 default, <=3 compare, 0 history accumulation)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4-video-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [sensoryMod, avatarMod, cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-sensory-stream'),
      importBundle('amadeus-avatar-vision'),
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])

    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      const observedImageCounts: number[] = []
      untyped.provide('llm')
      untyped.set('llm', {
        listProviders: () => ['mock-vis'],
        listModels: async () => [{ id: 'deepseek-vl-flash', name: 'VL Flash', supportsImage: true }],
        stream: (opts: { messages?: Array<{ content?: unknown }> }) =>
          (async function* () {
            let imgCount = 0
            for (const m of opts?.messages ?? []) {
              if (Array.isArray(m.content)) {
                for (const p of m.content as Array<{ type?: string }>) {
                  if (p?.type === 'image' || p?.type === 'image_url') imgCount += 1
                }
              }
            }
            observedImageCounts.push(imgCount)
            yield { type: 'text-delta', delta: '[exp:smile1][mot:random1]我看到你手里拿着一杯咖啡。' }
          })(),
      })
      untyped.provide('attachments')
      untyped.set('attachments', {
        saveImage: async () => ({ id: 'att-mock-1', mediaType: 'image/jpeg' }),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(sensoryMod, { minVideoIntervalMs: 40 })
      await root.plugin(avatarMod, {})
      await root.plugin(cognitionMod, {})

      let frameNo = 0
      const tinyB64 = Buffer.from('MOCK_VIDEO_FRAME_BYTES').toString('base64')
      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          videoCaptureFn: async () => {
            frameNo += 1
            return {
              ok: true,
              width: 640,
              height: 480,
              imageDataUrl: `data:image/jpeg;base64,${tinyB64}`,
              frameTag: `f-${frameNo}`,
            }
          },
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${boundPort}`

      /* 1. Start continuous video call -> captures multiple frames silently */
      const vStart = (await (
        await fetch(`${base}/api/sensory/video/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intervalMs: 60 }),
        })
      ).json()) as Record<string, unknown>
      expect(vStart.ok).toBe(true)
      expect(vStart.videoActive).toBe(true)
      await new Promise((r) => setTimeout(r, 260))

      /* 2. ZERO fabricated user messages in chat history while camera is observing! */
      const histBefore = (await (await fetch(`${base}/api/chat/history`)).json()) as {
        entries: Array<{ role: string; content: string }>
      }
      expect(histBefore.entries.length).toBe(0)
      expect(JSON.stringify(histBefore.entries)).not.toContain('刚才你看到的图片里有什么')

      /* 3. Turn 1: user asks visually -> attaches <= 1 compressed keyframe, never accumulates */
      const turn1Raw = await (
        await fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '你看我手里拿的什么？' }),
        })
      ).text()
      const done1Block = turn1Raw.split(/\r?\n\r?\n/).find((b) => b.includes('event: done')) || ''
      const done1Data = JSON.parse(done1Block.split('\n').find((l) => l.startsWith('data:'))!.slice(5)) as Record<string, unknown>
      const budget1 = done1Data.visionBudgetTelemetry as Record<string, unknown>
      expect(budget1).toBeTruthy()
      expect(Number(budget1.attachedImageCount)).toBeLessThanOrEqual(1)
      expect(Number(budget1.maxAllowed)).toBe(1)
      expect(budget1.historicalImagesStripped).toBe(true)

      /* 4. Turn 2: explicit comparison query -> hard capped <= 3, still ZERO historical images carried over */
      const turn2Raw = await (
        await fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '对比一下刚才这几个动作画面变化' }),
        })
      ).text()
      const done2Block = turn2Raw.split(/\r?\n\r?\n/).find((b) => b.includes('event: done')) || ''
      const done2Data = JSON.parse(done2Block.split('\n').find((l) => l.startsWith('data:'))!.slice(5)) as Record<string, unknown>
      const budget2 = done2Data.visionBudgetTelemetry as Record<string, unknown>
      expect(Number(budget2.attachedImageCount)).toBeLessThanOrEqual(3)
      expect(Number(budget2.maxAllowed)).toBe(3)
      expect(budget2.historicalImagesStripped).toBe(true)

      /* 5. Stop continuous video call -> clean R-1 3-state drain receipts */
      const vStop = (await (
        await fetch(`${base}/api/sensory/video/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'user-end-video-call' }),
        })
      ).json()) as { ok: boolean; videoActive: boolean; receipts: Array<{ state: string }> }
      expect(vStop.ok).toBe(true)
      expect(vStop.videoActive).toBe(false)
      expect(vStop.receipts.map((r) => r.state)).toContain('quiescent')
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4-C: strips [主动汇报:...] internal tags completely from chat & TTS and uses model-driven semantic proactive decisions (speak-now vs absorb-silently)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4-proactive-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, turnMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-turn-manager'),
      importBundle('amadeus-live-studio'),
    ])

    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('llm')
      untyped.set('llm', {
        listProviders: () => ['mock-fast'],
        listModels: async () => [{ id: 'mock-proactive', name: 'Mock Proactive' }],
        stream: (opts: { messages?: Array<{ content?: unknown }>; system?: string }) =>
          (async function* () {
            const rawContent = opts?.messages?.[opts.messages.length - 1]?.content
            const prompt = Array.isArray(rawContent)
              ? rawContent.map((b: { text?: string }) => String(b?.text || '')).join('\n')
              : String(rawContent || '')
            if (prompt.includes('speak-now') || String(opts?.system || '').includes('absorb-silently')) {
              if (prompt.includes('一边做一边告诉我进度')) {
                yield {
                  type: 'text-delta',
                  delta: '{"decision":"speak-now","reason":"user-requested-live-progress","spokenText":"[主动汇报:进度测试] 第一阶段依赖已经拉完，正在编译核心模块。"}',
                }
                return
              }
              yield {
                type: 'text-delta',
                delta: '{"decision":"absorb-silently","reason":"quiet-background-task-wait-for-completion"}',
              }
              return
            }
            yield { type: 'text-delta', delta: '[主动汇报:内部代号123][exp:smile1]后台已经处理好了，状态都正常。' }
          })(),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      await root.plugin(turnMod, { proactiveCooldownMs: 50 })

      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          proactiveAggregateWindowMs: 80,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${boundPort}`

      /* 1. Progress-following user preference -> model chooses speak-now, AND [主动汇报:...] is stripped to pure spoken text */
      const eval1 = (await (
        await fetch(`${base}/api/proactive/evaluate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '编译核心模块',
            eventKind: 'task-progress',
            summary: '已完成依赖检查并开始编译',
            userPreference: '请一边做一边告诉我进度',
          }),
        })
      ).json()) as Record<string, unknown>
      expect(eval1.ok).toBe(true)
      expect(eval1.decision).toBe('speak-now')
      expect(String(eval1.spokenText || '')).not.toMatch(/\[主动汇报|\[系统通知|\[exp:|\[mot:/)
      expect(String(eval1.spokenText || '')).toContain('第一阶段依赖已经拉完')

      /* 2. Quiet background task preference -> model chooses absorb-silently (no vocal interruption!) */
      const eval2 = (await (
        await fetch(`${base}/api/proactive/evaluate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '后台日志归档',
            eventKind: 'task-progress',
            summary: '正在扫描第 2 个目录',
            userPreference: '做完再告诉我，中间别打扰',
          }),
        })
      ).json()) as Record<string, unknown>
      expect(eval2.ok).toBe(true)
      expect(eval2.decision).toBe('absorb-silently')
      expect(eval2.spokeAloud).toBe(false)

      /* 3. Chat ledger MUST NOT contain [主动汇报:...] prefixes */
      const hist = (await (await fetch(`${base}/api/chat/history`)).json()) as {
        entries: Array<{ content: string }>
      }
      for (const e of hist.entries) {
        expect(e.content).not.toMatch(/\[主动汇报:|\[系统通知:|\[免打扰外围留档:/)
      }
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4-D: enforces /amadeus-studio/pet loopback token gate, Path B host status, atmospheric glow, top-bar pure Desk-Pet & parallel TTS prefetch in client.js', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4-pet-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${boundPort}`

      /* 1. /amadeus-studio/pet without valid token MUST return 403 */
      const unauth = await fetch(`${base}/amadeus-studio/pet`)
      expect(unauth.status).toBe(403)

      /* 2. /api/pet/status returns valid loopback token & honest native host readiness */
      const petSt = (await (await fetch(`${base}/api/pet/status`)).json()) as {
        ok: boolean
        nativeHostAvailable: boolean
        petToken: string
      }
      expect(petSt.ok).toBe(true)
      expect(typeof petSt.petToken).toBe('string')
      expect(petSt.petToken.length).toBeGreaterThanOrEqual(16)
      expect(petSt.nativeHostAvailable).toBe(true)

      /* 3. /amadeus-studio/pet?token=... serves pure transparent Desk-Pet HTML */
      const petPage = await fetch(`${base}/amadeus-studio/pet?token=${encodeURIComponent(petSt.petToken)}`)
      expect(petPage.status).toBe(200)
      const petHtml = await petPage.text()
      expect(petHtml).toContain('background:transparent')
      expect(petHtml).toContain('pet-live2d')

      /* 4. client.js UI contracts: atmospheric glow, no concentric #halo circles, top-bar Desk-Pet button, continuous video toggle, parallel TTS prefetch */
      const clientSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')
      expect(clientSrc).toContain('ama-glow-bg')
      expect(clientSrc).not.toContain('className: \'h2\'')
      expect(clientSrc).toContain('bPet')
      expect(clientSrc).toContain('/api/pet/launch')
      expect(clientSrc).toContain('toggleVideoCall')
      expect(clientSrc).toContain('prefetchTtsItem')
      expect(clientSrc).toContain('/api/turn/arbitrate')
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4-E: unified @local/amadeus single plugin registers all built-in 3-category components individually, keeps ctx.amadeus extensible, and cleans Desktop profile to 1 plugin', async () => {
    const pkgPath = '<AMADEUS_REPO>\\bundles\\amadeus\\package.json'
    const entryPath = '<AMADEUS_REPO>\\bundles\\amadeus\\index.js'
    expect(existsSync(pkgPath)).toBe(true)
    expect(existsSync(entryPath)).toBe(true)

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name: string; dsh?: { bundle?: unknown } }
    expect(pkg.name).toBe('@local/amadeus')
    const bundleClientSrc = readFileSync('<AMADEUS_REPO>\\bundles\\amadeus\\client.js', 'utf8')
    expect(bundleClientSrc).toMatch(/window\.__ModuleLoader__\.load\(\{\s*id:\s*'@local\/amadeus'/)
    expect(bundleClientSrc).toMatch(/name:\s*'plugins\.bundle\.config',\s*id:\s*'@local\/amadeus'/)
    expect(pkg.dsh?.bundle).toBeTruthy()

    const unifiedMod = (await import(pathToFileURL(entryPath).href)) as ExternalPluginModule
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4-single-'))
    const root = new Context()
    try {
      await root.plugin(unifiedMod, {
        principalId: 'local-user',
        personaId: 'amadeus',
        studio: { autoListen: false, chatLedgerPath: join(dir, 'ledger.jsonl') },
      })
      await new Promise((r) => setTimeout(r, 120))
      const cat = root.amadeus.catalogSnapshot()
      const categories = new Set(cat.components.map((c) => c.category))
      expect(categories.has('input-channel')).toBe(true)
      expect(categories.has('processing')).toBe(true)
      expect(categories.has('output-channel')).toBe(true)
      expect(cat.components.length).toBeGreaterThanOrEqual(16)

      /* M2 external extensibility check: an external plugin can still mount a brand-new component onto ctx.amadeus */
      const disposeExt = root.amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'ext-m2-probe',
          version: '1.0.0',
          capabilityId: 'cap.ext.m2-probe',
          execution: 'native',
          classifications: ['local-text'],
          inputs: [],
          outputs: [],
          activations: ['finite'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 1, maxWallMs: 1000, maxTokens: 0 },
          expiresAt: Date.now() + 60_000,
        },
        () => ({}),
      )
      expect(root.amadeus.catalogSnapshot().components.some((c) => c.componentId === 'ext-m2-probe')).toBe(true)
      disposeExt()
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }

    /* Desktop profile check: strictly 1 unified @local/amadeus plugin from this repo (zero leftover split @local/amadeus-* entries; ignore unrelated external user plugins) */
    const profilePkg = JSON.parse(readFileSync('~/.dsh\\profiles\\desktop\\package.json', 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { profile?: { bundles?: string[] } }
    }
    const deps = profilePkg.dependencies ?? {}
    const amadeusBundles = (profilePkg.dsh?.profile?.bundles ?? []).filter((b) => {
      if (b === '@local/amadeus') return true
      const target = String(deps[b] ?? '')
      return /plugin-amadeus|plugin in amadeus/i.test(target) || /^@local\/amadeus-(?:core-host|live-studio|voice-duplex|stage-|turn-|sensory-|avatar-|cognition|desktop|social)/i.test(b)
    })
    expect(amadeusBundles).toEqual(['@local/amadeus'])
  })
})
