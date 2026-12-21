/* M1.5-G1 adversarial TDD suite:
 * - G1-A1: Versioned JSONL chat history ledger persists completed turns, interrupted playedPrefix, and proactive reports across restarts (NO DSH Session.append).
 * - G1-A2: Mechanical secret guard redacts/blocks secret-like tokens before disk write and API exposure.
 * - G1-A3: RuntimeHandle monotonic ownership tokens + runtimeHandleMetrics() + safe acquireEdge overlap + avatar-vision core-reload generation self-healing.
 * - G1-A4: 10x mount/reload/unmount stress test with zero leaked handles/edges/SSE clients and unified avatar_action delivery to SSE + edge.avatar.lipsync.
 * - G1-A5: Serialized amadeus-live-studio lifecycle against strict duplicate-route webServer + real client.js teardown clearing hostAudio.lipTimer.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

function parseSseEvents(sseText: string): Array<{ event: string; data: Record<string, unknown> }> {
  const out: Array<{ event: string; data: Record<string, unknown> }> = []
  for (const block of sseText.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean)
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length === 0) continue
    try {
      out.push({ event: eventName, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> })
    } catch {
      /* ignore non-JSON frames */
    }
  }
  return out
}

async function mountStudioOnEphemeralPort(
  root: Context,
  studioMod: ExternalPluginModule,
  extraConfig: Record<string, unknown> = {},
): Promise<{ readonly port: number; readonly dispose: () => Promise<void> }> {
  let boundPort = 0
  let fork: { dispose(): Promise<void> } | null = null
  await new Promise<void>((resolve, reject) => {
    fork = root.plugin(studioMod, {
      autoListen: true,
      host: '127.0.0.1',
      port: 0,
      ...extraConfig,
      onListening: (addr: { port: number }) => {
        boundPort = addr.port
        resolve()
      },
      onError: reject,
    }) as unknown as { dispose(): Promise<void> }
  })
  return {
    port: boundPort,
    dispose: async () => {
      if (fork) await fork.dispose()
    },
  }
}

it('G1-A1: chat turns & interrupted playedPrefix persist to versioned JSONL ledger and restore cleanly after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g1-ledger-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, turnMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    await root.plugin(turnMod)

    /* Session 1: write a completed chat turn and an interrupted utterance prefix. */
    const first = await mountStudioOnEphemeralPort(root, studioMod, { chatLedgerPath: ledgerPath })
    const base1 = `http://127.0.0.1:${first.port}`

    const chatRes = await fetch(`${base1}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '今天同步一下实验进度和下一步计划',
        forceDemo: true,
      }),
    })
    expect(chatRes.status).toBe(200)
    const chatEvents = parseSseEvents(await chatRes.text())
    const doneEvt = chatEvents.find((e) => e.event === 'done')
    expect(doneEvt).toBeDefined()

    const turnManager = root.amadeus.getRuntimeHandle<{
      beginUtterance: (input: { utteranceId: string; generation: number; sentences?: string[] }) => void
    }>('duplex:turn-manager')
    expect(turnManager).toBeDefined()
    const genBeforeBarge = root.amadeus.currentGeneration()
    turnManager!.beginUtterance({
      utteranceId: 'utt-g1-interrupt',
      generation: genBeforeBarge,
      sentences: ['这是已经播出的第一句。', '这是绝对不能污染历史的未播第二句。'],
    })

    const bargeRes = await fetch(`${base1}/api/barge-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reason: 'user-interrupt-g1',
        utteranceId: 'utt-g1-interrupt',
        generation: genBeforeBarge,
        completedSentences: ['这是已经播出的第一句。'],
        activeSentenceIndex: 1,
        activeSentenceRatio: 0,
      }),
    })
    expect(bargeRes.status).toBe(200)

    const hist1Res = await fetch(`${base1}/api/chat/history`)
    expect(hist1Res.status).toBe(200)
    const hist1 = (await hist1Res.json()) as {
      ok: boolean
      entries: Array<Record<string, unknown>>
    }
    expect(hist1.ok).toBe(true)
    expect(hist1.entries.length).toBeGreaterThanOrEqual(3)

    const state1Res = await fetch(`${base1}/api/state`)
    const state1 = (await state1Res.json()) as { recentHistory?: Array<Record<string, unknown>> }
    expect(Array.isArray(state1.recentHistory)).toBe(true)
    expect(state1.recentHistory!.length).toBe(hist1.entries.length)

    /* Verify JSONL file on disk is versioned and contains playedPrefix without unplayed sentence. */
    expect(existsSync(ledgerPath)).toBe(true)
    const rawLines = readFileSync(ledgerPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
    expect(rawLines.length).toBeGreaterThanOrEqual(3)
    const parsedDisk = rawLines.map((l) => JSON.parse(l) as Record<string, unknown>)
    for (const rec of parsedDisk) {
      expect(rec.schemaVersion).toBe(1)
      expect(typeof rec.generation).toBe('number')
      expect(typeof rec.frameRevision).toBe('number')
      expect(typeof rec.provenance).toBe('string')
    }
    const interruptedRec = parsedDisk.find((r) => r.interrupted === true)
    expect(interruptedRec).toBeDefined()
    expect(interruptedRec!.playedPrefix).toBe('这是已经播出的第一句。')
    expect(String(interruptedRec!.content)).not.toContain('绝对不能污染历史')

    /* Restart studio bridge completely (simulate DSH Desktop restart) and confirm full restoration. */
    await first.dispose()
    const second = await mountStudioOnEphemeralPort(root, studioMod, { chatLedgerPath: ledgerPath })
    const base2 = `http://127.0.0.1:${second.port}`

    const hist2Res = await fetch(`${base2}/api/chat/history`)
    expect(hist2Res.status).toBe(200)
    const hist2 = (await hist2Res.json()) as {
      ok: boolean
      entries: Array<Record<string, unknown>>
    }
    expect(hist2.ok).toBe(true)
    expect(hist2.entries.length).toBe(hist1.entries.length)
    expect(hist2.entries.some((e) => e.role === 'user' && String(e.content).includes('今天同步一下实验进度'))).toBe(
      true,
    )
    expect(
      hist2.entries.some((e) => e.interrupted === true && e.playedPrefix === '这是已经播出的第一句。'),
    ).toBe(true)

    const state2 = (await (await fetch(`${base2}/api/state`)).json()) as {
      recentHistory?: Array<Record<string, unknown>>
    }
    expect(state2.recentHistory?.length).toBe(hist2.entries.length)

    await second.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G1-A2: mechanical secret guard redacts secret-like tokens before writing chat ledger or exposing history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g1-secret-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  const secretOpenAi = 'sk-live-supersecret1234567890abcdef'
  const secretFish = 'sk-fish-abcdef12345678909999'
  const secretPem = '-----BEGIN PRIVATE KEY-----MIIEvQIBADANBgkqhki-----END PRIVATE KEY-----'

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    const studio = await mountStudioOnEphemeralPort(root, studioMod, { chatLedgerPath: ledgerPath })
    const base = `http://127.0.0.1:${studio.port}`

    const res = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `帮我检查配置 key=${secretOpenAi} fish=${secretFish} pem=${secretPem}`,
        forceDemo: true,
      }),
    })
    expect(res.status).toBe(200)
    await res.text()

    expect(existsSync(ledgerPath)).toBe(true)
    const diskText = readFileSync(ledgerPath, 'utf8')
    expect(diskText).not.toContain(secretOpenAi)
    expect(diskText).not.toContain(secretFish)
    expect(diskText).not.toContain('BEGIN PRIVATE KEY')
    expect(diskText).toContain('[REDACTED_SECRET]')

    const hist = (await (await fetch(`${base}/api/chat/history`)).json()) as {
      ok: boolean
      entries: Array<{ content: string }>
    }
    expect(hist.ok).toBe(true)
    const joined = hist.entries.map((e) => e.content).join('\n')
    expect(joined).not.toContain(secretOpenAi)
    expect(joined).not.toContain(secretFish)
    expect(joined).not.toContain('BEGIN PRIVATE KEY')
    expect(joined).toContain('[REDACTED_SECRET]')

    await studio.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G1-A3: runtimeHandle ownership tokens + metrics, safe acquireEdge overlap, and avatar-vision generation reload recovery', async () => {
  const avatarMod = await importBundle('amadeus-avatar-vision')
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    const amadeus = root.amadeus as typeof root.amadeus & {
      runtimeHandleMetrics?: () => {
        activeCount: number
        overwriteCount: number
        staleDisposeIgnoredCount: number
        keys: readonly string[]
      }
    }

    /* 1. Monotonic ownership tokens on registerRuntimeHandle */
    const handleA = { id: 'A' }
    const handleB = { id: 'B' }
    const disposeA = amadeus.registerRuntimeHandle('test:handle', handleA)
    const disposeB = amadeus.registerRuntimeHandle('test:handle', handleB)

    /* Old disposer MUST NOT delete newer handle B. */
    disposeA()
    expect(amadeus.getRuntimeHandle('test:handle')).toBe(handleB)

    expect(typeof amadeus.runtimeHandleMetrics).toBe('function')
    const metricsMid = amadeus.runtimeHandleMetrics!()
    expect(metricsMid.activeCount).toBe(1)
    expect(metricsMid.overwriteCount).toBe(1)
    expect(metricsMid.staleDisposeIgnoredCount).toBe(1)

    disposeB()
    expect(amadeus.getRuntimeHandle('test:handle')).toBeUndefined()
    expect(amadeus.runtimeHandleMetrics!().activeCount).toBe(0)

    /* 2. Safe acquireEdge overlap: releasing first holder does not kill second holder's subscriber. */
    const acq1 = amadeus.acquireEdge<{ seq: number }>({
      edgeId: 'edge.g1.overlap',
      fromComponentId: 'p1',
      toComponentId: 'c1',
      classification: 'local-text',
      maxQueue: 8,
      maxFrameBytes: 1024,
      overflowPolicy: 'drop-oldest-realtime',
    })
    const acq2 = amadeus.acquireEdge<{ seq: number }>({
      edgeId: 'edge.g1.overlap',
      fromComponentId: 'p1',
      toComponentId: 'c1',
      classification: 'local-text',
      maxQueue: 8,
      maxFrameBytes: 1024,
      overflowPolicy: 'drop-oldest-realtime',
    })
    const seenBy2: number[] = []
    const unsub2 = acq2.edge.subscribe((f) => {
      seenBy2.push(f.payload.seq)
    })
    expect(unsub2.ok).toBe(true)

    acq1.release()
    const pushRes = acq2.edge.push({
      frameId: 'f-after-release1',
      generation: amadeus.currentGeneration(),
      timestampMs: Date.now(),
      byteLength: 16,
      payload: { seq: 42 },
    })
    expect(pushRes.ok).toBe(true)
    expect(seenBy2).toEqual([42])

    if (unsub2.ok) unsub2.value()
    acq2.release()
    expect(acq2.edge.metrics().disposed).toBe(true)
    expect(acq2.edge.metrics().subscriberCount).toBe(0)

    /* 3. avatar-vision core-reload generation reset self-healing:
     * Advance generation to 5, apply frame at gen 5, then simulate core generation resetting to 1
     * (e.g. core-host HMR reload) and verify avatar-vision reconciles lastGeneration and applies gen 1 frame. */
    let simulatedGen = 5
    const baseAmadeus = root.amadeus
    const proxyAmadeus = new Proxy(baseAmadeus, {
      get(target, prop, receiver) {
        if (prop === 'currentGeneration') return () => simulatedGen
        return Reflect.get(target, prop, receiver)
      },
    })
    let avatarCtrl: {
      avatarState: () => {
        expression: string
        lastGeneration: number
        appliedFrames: number
        droppedStaleFrames: number
      }
      applyAvatarAction?: (action: { expression?: string; motion?: string; generation?: number }) => boolean
    } | null = null

    const fakeCtx = new Context()
    ;(fakeCtx as unknown as { provide(n: string): void; set(n: string, v: unknown): void }).provide('amadeus')
    ;(fakeCtx as unknown as { set(n: string, v: unknown): void }).set('amadeus', proxyAmadeus)
    const avatarFork = fakeCtx.plugin(avatarMod, {
      onReady: (c: typeof avatarCtrl) => {
        avatarCtrl = c
      },
    })
    await avatarFork
    expect(avatarCtrl).not.toBeNull()

    const lipsyncEdge = baseAmadeus.getEdge<Record<string, unknown>>('edge.avatar.lipsync')
    expect(lipsyncEdge).toBeDefined()

    lipsyncEdge!.push({
      frameId: 'lip-gen5',
      generation: 5,
      timestampMs: Date.now(),
      byteLength: 64,
      payload: { mouthOpenY: 0.7, speaking: true, emotion: 'happy', utteranceId: 'u5', generation: 5 },
    })
    expect(avatarCtrl!.avatarState().lastGeneration).toBe(5)
    expect(avatarCtrl!.avatarState().appliedFrames).toBe(1)

    /* Core reloads: currentGeneration resets back to 1! */
    simulatedGen = 1
    lipsyncEdge!.push({
      frameId: 'lip-gen1-after-reload',
      generation: 1,
      timestampMs: Date.now(),
      byteLength: 64,
      payload: { mouthOpenY: 0.5, speaking: true, emotion: 'shy', utteranceId: 'u1-reloaded', generation: 1 },
    })
    const afterReloadState = avatarCtrl!.avatarState()
    expect(afterReloadState.lastGeneration).toBe(1)
    expect(afterReloadState.appliedFrames).toBe(2)
    expect(afterReloadState.expression).toBe('shy')

    await avatarFork.dispose()
    await fakeCtx.fiber.dispose()
  } finally {
    await root.fiber.dispose()
  }
})

it('G1-A4: 10x reload stress leaves zero leaked handles/edges/SSE clients and delivers avatar_action to both SSE and edge.avatar.lipsync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g1-stress-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, avatarMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    const amadeus = root.amadeus as typeof root.amadeus & {
      runtimeHandleMetrics?: () => { activeCount: number; overwriteCount: number; staleDisposeIgnoredCount: number }
    }

    for (let cycle = 0; cycle < 10; cycle += 1) {
      const cogFork = root.plugin(cognitionMod)
      const avFork = root.plugin(avatarMod)
      const studio = await mountStudioOnEphemeralPort(root, studioMod, { chatLedgerPath: ledgerPath })
      const base = `http://127.0.0.1:${studio.port}`

      /* Open an SSE stream and verify avatar_action arrives via SSE AND updates avatar-vision state via edge.avatar.lipsync. */
      const sseAbort = new AbortController()
      const sseEvents: Array<{ event: string; data: Record<string, unknown> }> = []
      const sseReady = new Promise<void>((resolve) => {
        void (async () => {
          try {
            const res = await fetch(`${base}/api/events`, { signal: sseAbort.signal })
            const reader = res.body!.getReader()
            const decoder = new TextDecoder()
            let buf = ''
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              const parts = buf.split(/\r?\n\r?\n/)
              buf = parts.pop() ?? ''
              for (const p of parts) {
                const parsed = parseSseEvents(p)
                for (const ev of parsed) {
                  sseEvents.push(ev)
                  if (ev.event === 'state') resolve()
                }
              }
            }
          } catch {
            /* expected on abort */
          }
        })()
      })
      await sseReady

      const actionRes = await fetch(`${base}/api/avatar/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expression: 'shy', motion: 'shy' }),
      })
      expect(actionRes.status).toBe(200)

      /* Also trigger /api/chat/stream with demo reply so onAvatarAction path fires. */
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `第 ${cycle + 1} 轮测试表情同步`, forceDemo: true }),
      })
      expect(chatRes.status).toBe(200)
      await chatRes.text()

      /* Give SSE chunk a brief micro-tick to flush. */
      await new Promise((r) => setTimeout(r, 15))
      sseAbort.abort()

      const gotAvatarSse = sseEvents.some((e) => e.event === 'avatar_action' && e.data.expression === 'shy')
      expect(gotAvatarSse).toBe(true)

      const avatarCtrl = amadeus.getRuntimeHandle<{
        avatarState: () => { expression: string; lastMotion?: string | null; appliedFrames: number }
      }>('avatar-vision:controller')
      expect(avatarCtrl).toBeDefined()
      expect(avatarCtrl!.avatarState().appliedFrames).toBeGreaterThanOrEqual(1)

      await studio.dispose()
      await avFork.dispose()
      await cogFork.dispose()
    }

    /* After 10 full mount/reload/unmount cycles, ZERO leaks must remain. */
    expect(typeof amadeus.runtimeHandleMetrics).toBe('function')
    expect(amadeus.runtimeHandleMetrics!().activeCount).toBe(0)
    expect(amadeus.getEdge('edge.avatar.lipsync')).toBeUndefined()
    expect(amadeus.getEdge('edge.vision.raw-frames')).toBeUndefined()
    expect(amadeus.registeredComponentCount()).toBe(0)
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G1-A5: rapid amadeus-live-studio reload never triggers duplicate webServer prefix route and client.js teardown clears lipTimer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g1-hmr-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const studioMod = await importBundle('amadeus-live-studio')

  /* Strict mock webServer mirroring real @deepseek-ai/dsh-host-webserver duplicate-route throw. */
  const activeRoutes = new Set<string>()
  const routeErrors: Error[] = []
  const strictWebServer = {
    register(opts: { kind: string; path: string; handler: unknown }) {
      const key = `${opts.kind}:${opts.path}`
      if (activeRoutes.has(key)) {
        const err = new Error(`duplicate prefix route: ${opts.path}`)
        routeErrors.push(err)
        throw err
      }
      activeRoutes.add(key)
      let removed = false
      return () => {
        if (removed) return
        removed = true
        activeRoutes.delete(key)
      }
    },
  }

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    ;(root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }).provide('webServer')
    ;(root as unknown as { set(n: string, v: unknown): void }).set('webServer', strictWebServer)

    /* 5 rapid overlapping HMR cycles including immediate dispose before async boot resolves. */
    for (let i = 0; i < 5; i += 1) {
      const f = root.plugin(studioMod, {
        autoListen: false,
        chatLedgerPath: ledgerPath,
        onError: (e: Error) => routeErrors.push(e),
      })
      if (i % 2 === 0) {
        /* Dispose immediately while async createStudioBridge is still in flight. */
        await f.dispose()
      } else {
        await new Promise((r) => setTimeout(r, 25))
        await f.dispose()
      }
    }

    /* Final steady mount must succeed cleanly with exactly 1 active route and zero duplicate-route errors. */
    let readyBridge: unknown = null
    const finalFork = root.plugin(studioMod, {
      autoListen: false,
      chatLedgerPath: ledgerPath,
      onReady: (b: unknown) => {
        readyBridge = b
      },
      onError: (e: Error) => routeErrors.push(e),
    })
    await new Promise((r) => setTimeout(r, 40))

    expect(routeErrors).toEqual([])
    expect(readyBridge).not.toBeNull()
    expect(activeRoutes.size).toBe(1)

    await finalFork.dispose()
    await new Promise((r) => setTimeout(r, 25))
    expect(activeRoutes.size).toBe(0)
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }

  /* Verify real client.js teardown clears hostAudio.lipTimer (no interval leak when audio is playing). */
  const clientCode = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
  const activeIntervals = new Set<number>()
  let nextIntervalId = 1
  const listeners = new Map<string, Set<(ev: unknown) => void>>()
  const effectCleanupRef: { current: (() => void) | null } = { current: null }
  const loadedModuleRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }

  const mockWindow = {
    __ModuleLoader__: {
      load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
        loadedModuleRef.current = def.factory((id: string) => {
          if (id === 'react') {
            return {
              createElement: () => null,
              useState: (v: unknown) => [v, () => {}],
              useEffect: () => {},
              useCallback: (fn: unknown) => fn,
              useRef: (v: unknown) => ({ current: v }),
            }
          }
          return {}
        })
      },
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn)
    },
    AudioContext: class {
      state = 'running'
      destination = {}
      createGain() {
        return { gain: { value: 1, setTargetAtTime() {} }, connect() {} }
      }
      createAnalyser() {
        return { fftSize: 256, connect() {}, getByteTimeDomainData() {} }
      }
      decodeAudioData() {
        return new Promise(() => {
          /* intentionally pending so drainMainTtsQueue holds lipTimer open when teardown runs */
        })
      }
    },
    speechSynthesis: { cancel() {} },
    location: { origin: 'http://127.0.0.1:18420' },
  }

  const sandbox = {
    window: mockWindow,
    document: { querySelectorAll: () => [] },
    navigator: {},
    URL,
    Blob,
    Uint8Array,
    Float32Array,
    DataView,
    ArrayBuffer,
    TextDecoder,
    console,
    Date,
    Math,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    setInterval: () => {
      const id = nextIntervalId++
      activeIntervals.add(id)
      return id
    },
    clearInterval: (id: number) => {
      activeIntervals.delete(id)
    },
    setTimeout,
    clearTimeout,
    fetch: () =>
      new Promise(() => {
        /* hold in-flight so lipTimer stays active until dispose/stopMainTts runs */
      }),
  }

  vm.runInNewContext(clientCode, sandbox)
  expect(loadedModuleRef.current && typeof loadedModuleRef.current.apply).toBe('function')

  const mockClientCtx = {
    slots: {
      inject() {},
      register() {},
    },
    effect(fn: () => () => void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effectCleanupRef.current = cleanup
    },
    get() {
      return null
    },
    inject(_deps: string[], cb: (child: unknown) => void) {
      cb({
        layout: {
          registerMainPanel() {},
          selectPanel() {},
        },
        sidebar: { registerPanelListItem() {} },
        slots: { inject() {}, register() {} },
        effect(fn: () => () => void) {
          const cleanup = fn()
          if (typeof cleanup === 'function') effectCleanupRef.current = cleanup
        },
        get() {
          return null
        },
      })
    },
  }

  loadedModuleRef.current!.apply!(mockClientCtx)
  expect(effectCleanupRef.current).not.toBeNull()

  /* Dispatch amadeus:host-tts-enqueue to start drainMainTtsQueue and create hostAudio.lipTimer. */
  const msgListeners = listeners.get('message')
  expect(msgListeners && msgListeners.size).toBeGreaterThan(0)
  for (const fn of msgListeners!) {
    fn({
      origin: 'http://127.0.0.1:18420',
      data: {
        type: 'amadeus:host-tts-enqueue',
        utteranceId: 'utt-lip-leak-test',
        index: 0,
        text: '测试定时清理',
        generation: 1,
      },
    })
  }
  expect(activeIntervals.size).toBe(1)

  /* Dispose ctx.effect while TTS fetch is still in-flight: lipTimer MUST be cleared immediately! */
  effectCleanupRef.current!()
  expect(activeIntervals.size).toBe(0)
})
