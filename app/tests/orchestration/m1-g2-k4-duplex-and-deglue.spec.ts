/* M1-G2 adversarial TDD suite: proves K4 default full-duplex topology executes on Reducer (no studio-bridge bypass),
   ControlPlanePlanner hot-amend changes live execution path, speech-composer enforces spoken-only (no Markdown) + policyModulation,
   real ASR/TTS engines live in modular amadeus-stage-asr / amadeus-stage-tts bundles, amadeus-voice-duplex is retired,
   and AbortSignal / disposal drains cleanly with zero leaks. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import type { ControlPlaneModelAdapter } from '../../src/orchestration/control-plane.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly deprecated?: boolean
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
  readonly sanitizeSpokenText?: (text: string) => string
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

it('G2-A1: /api/chat/stream executes on compiled K4 topology + Reducer (explicit studio turn-in -> speech-composer -> sse-out, real runsCount)', async () => {
  const [micMod, vadMod, asrMod, ttsMod, speakerMod, cognitionMod, avatarMod, studioMod] = await Promise.all([
    importBundle('amadeus-stage-mic-in'),
    importBundle('amadeus-stage-vad'),
    importBundle('amadeus-stage-asr'),
    importBundle('amadeus-stage-tts'),
    importBundle('amadeus-stage-speaker'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-live-studio'),
  ])

  let boundPort = 0
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(micMod)
    await root.plugin(vadMod)
    await root.plugin(asrMod)
    await root.plugin(ttsMod)
    await root.plugin(speakerMod)
    await root.plugin(cognitionMod)
    await root.plugin(avatarMod)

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

    /* Studio MUST register explicit input-channel and output-channel slots on the orchestration catalog. */
    const caps = root.amadeus.catalogSnapshot().components.map((c) => c.capabilityId)
    expect(caps).toContain('cap.studio.turn-in')
    expect(caps).toContain('cap.studio.sse-out')

    const res1 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '你好 Amadeus，测试 K4 拓扑执行', llmConfig: { mode: 'demo' } }),
    })
    expect(res1.status).toBe(200)
    const events1 = parseSseEvents(await res1.text())
    const meta1 = events1.find((e) => e.event === 'meta')?.data
    const done1 = events1.find((e) => e.event === 'done')?.data

    expect(typeof meta1?.['topologyId']).toBe('string')
    expect(typeof done1?.['topologyId']).toBe('string')
    expect(typeof done1?.['topologyRevision']).toBe('number')
    expect(Number(done1?.['topologyRevision'])).toBeGreaterThanOrEqual(1)
    const executed1 = done1?.['executedNodes'] as string[] | undefined
    expect(Array.isArray(executed1)).toBe(true)
    expect(executed1?.some((n) => n.includes('studio-turn-in'))).toBe(true)
    expect(executed1?.some((n) => n.includes('speech-composer'))).toBe(true)
    expect(executed1?.some((n) => n.includes('studio-sse-out'))).toBe(true)

    const topoId = String(done1?.['topologyId'])
    const mounted1 = root.amadeus.getMountedTopology(topoId)
    expect(mounted1).toBeDefined()
    expect(mounted1?.runsCount).toBe(1)

    const res2 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '第二轮请求验证 runsCount 真实递增', llmConfig: { mode: 'demo' } }),
    })
    expect(res2.status).toBe(200)
    await res2.text()
    expect(root.amadeus.getMountedTopology(topoId)?.runsCount).toBe(2)
  } finally {
    await root.fiber.dispose()
  }
})

it('G2-A2: ControlPlanePlanner hot-amend via CAS adds deliberation node and changes next live /api/chat/stream execution path', async () => {
  const [cognitionMod, avatarMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-avatar-vision'),
    importBundle('amadeus-live-studio'),
  ])

  let boundPort = 0
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    await root.plugin(avatarMod)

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

    /* Turn 1: default hot-path foreground topology (turn-in -> speech-composer -> sse-out, NO deliberation). */
    const r1 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '先走默认直通热路径', llmConfig: { mode: 'demo' } }),
    })
    expect(r1.status).toBe(200)
    const done1 = parseSseEvents(await r1.text()).find((e) => e.event === 'done')?.data
    const topoId = String(done1?.['topologyId'] ?? '')
    const rev1 = Number(done1?.['topologyRevision'] ?? 0)
    expect(topoId.length).toBeGreaterThan(0)
    expect(rev1).toBeGreaterThanOrEqual(1)
    expect((done1?.['executedNodes'] as string[] | undefined)?.some((n) => n.includes('deliberation'))).toBe(false)

    /* Side-channel ControlPlanePlanner proposes hot-amending the active foreground topology to include deliberation. */
    const planner: ControlPlaneModelAdapter = () => ({
      action: 'topology-patch',
      operation: 'amend',
      topologyId: topoId,
      expectedRevision: rev1,
      label: 'Foreground + Deliberation',
      reason: 'attach-deliberation-for-complex-task',
      modelUsed: 'test-flash-planner',
      constraints: {
        goalId: 'goal-fg-with-delib',
        targetPipelineId: topoId,
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.voice.transcript',
        requiredOutputScope: 'local-audio',
        preferredInputCapabilityId: 'cap.studio.turn-in',
        preferredOutputCapabilityId: 'cap.studio.sse-out',
        requiredCapabilities: ['cap.cognition.deliberation', 'cap.cognition.speech-composer'],
        createdBy: 'model',
      },
    })

    const cpRes = await root.amadeus.evaluateControlPlane(
      {
        eventId: 'evt-cp-attach-delib',
        kind: 'user-utterance',
        summary: 'Attach deliberation branch to foreground pipeline',
        occurredAt: Date.now(),
      },
      { adapter: planner },
    )
    expect(cpRes.ok, JSON.stringify(cpRes)).toBe(true)
    expect(cpRes.decision.action).toBe('topology-patch')
    expect(cpRes.topology?.revision).toBe(rev1 + 1)

    /* Turn 2: next /api/chat/stream MUST execute on revision rev1+1 WITH amadeus-deliberation in executedNodes! */
    const r2 = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '验证热修订后经过思考组件', llmConfig: { mode: 'demo' } }),
    })
    expect(r2.status).toBe(200)
    const done2 = parseSseEvents(await r2.text()).find((e) => e.event === 'done')?.data
    expect(done2?.['topologyRevision']).toBe(rev1 + 1)
    const executed2 = done2?.['executedNodes'] as string[] | undefined
    expect(executed2?.some((n) => n.includes('deliberation'))).toBe(true)
    expect(executed2?.some((n) => n.includes('speech-composer'))).toBe(true)
    expect(executed2?.some((n) => n.includes('studio-sse-out'))).toBe(true)
  } finally {
    await root.fiber.dispose()
  }
})

it('G2-A3: amadeus-speech-composer enforces spoken-only output (strips Markdown) and supports runtime policyModulation', async () => {
  const cognitionMod = await importBundle('amadeus-cognition')
  expect(typeof cognitionMod.sanitizeSpokenText).toBe('function')

  const rawMarkdown = [
    '### 状态汇报',
    '- **构建结果**：`pnpm build` 已通过',
    '1. 核心编排正常',
    '```ts',
    'const secret = 123',
    '```',
    '一切顺利，随时可以下一步。',
  ].join('\n')

  const spoken = cognitionMod.sanitizeSpokenText!(rawMarkdown)
  expect(spoken).not.toContain('###')
  expect(spoken).not.toContain('**')
  expect(spoken).not.toContain('```')
  expect(spoken).not.toContain('`')
  expect(spoken).not.toMatch(/^\s*-\s/m)
  expect(spoken).toContain('状态汇报')
  expect(spoken).toContain('一切顺利')

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)

    const speechDecl = root.amadeus
      .catalogSnapshot()
      .components.find((c) => c.capabilityId === 'cap.cognition.speech-composer')
    expect(speechDecl?.control.policyModulation?.supported).toBe(true)

    const modRes = root.amadeus.modulateComponentPolicy({
      capabilityId: 'cap.cognition.speech-composer',
      requestMessageId: 'mod-speech-1',
      policy: {
        personaStyle: 'brief, playful, spoken-only',
        spokenOnly: true,
        maxSentences: 2,
      },
    })
    expect(modRes.ok, JSON.stringify(modRes)).toBe(true)
    const states = modRes.receipts.map((r) => r.state)
    expect(states).toContain('receive')
    expect(states).toContain('control-applied')
    expect(states).toContain('quiescent')
  } finally {
    await root.fiber.dispose()
  }
})

it('G2-A4: real ASR/TTS engines live in amadeus-stage-asr/tts; missing stages return 503 unsupported on studio; studio-bridge.js has no embedded ASR/TTS engines or business regexes', async () => {
  const [asrMod, ttsMod, cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-stage-asr'),
    importBundle('amadeus-stage-tts'),
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  /* Part A: Verify modular ASR/TTS runtime handles expose real engine methods & generation fencing. */
  const stageRoot = new Context()
  try {
    await stageRoot.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await stageRoot.plugin(asrMod)
    await stageRoot.plugin(ttsMod)

    const asrHandle = stageRoot.amadeus.getRuntimeHandle<{
      detectAvailability(): { ready: boolean }
      warmup(): Promise<{ ok: boolean }>
      transcribe(opts: Record<string, unknown>): Promise<{ ok: boolean; code?: string }>
    }>('voice:stage-asr')
    expect(typeof asrHandle?.detectAvailability).toBe('function')
    expect(typeof asrHandle?.warmup).toBe('function')
    expect(typeof asrHandle?.transcribe).toBe('function')

    const ttsHandle = stageRoot.amadeus.getRuntimeHandle<{
      synthesizeAudio(opts: Record<string, unknown>): Promise<{ ok: boolean; code?: string }>
    }>('voice:stage-tts')
    expect(typeof ttsHandle?.synthesizeAudio).toBe('function')

    const gen0 = stageRoot.amadeus.currentGeneration()
    stageRoot.amadeus.advanceGeneration()
    const staleTts = await ttsHandle!.synthesizeAudio({
      text: 'late speech',
      generation: gen0,
      provider: 'openai-compat',
      apiKey: 'never-sent',
    })
    expect(staleTts.ok).toBe(false)
    expect(staleTts.code).toBe('stale-generation')
  } finally {
    await stageRoot.fiber.dispose()
  }

  /* Part B: Without amadeus-stage-asr / amadeus-stage-tts mounted, studio HTTP endpoints MUST honestly return 503 unsupported. */
  let boundPort = 0
  const noVoiceRoot = new Context()
  try {
    await noVoiceRoot.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await noVoiceRoot.plugin(cognitionMod)
    await new Promise<void>((resolve, reject) => {
      void noVoiceRoot.plugin(studioMod, {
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

    const asrRes = await fetch(`${base}/api/asr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: Buffer.from('test').toString('base64') }),
    })
    expect(asrRes.status).toBe(503)
    const asrJson = (await asrRes.json()) as { code: string }
    expect(asrJson.code).toBe('unsupported')

    const ttsRes = await fetch(`${base}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    })
    expect(ttsRes.status).toBe(503)
    const ttsJson = (await ttsRes.json()) as { code: string }
    expect(ttsJson.code).toBe('unsupported')
  } finally {
    await noVoiceRoot.fiber.dispose()
  }

  /* Part C: Static de-glue audit on studio-bridge.js: no embedded ASR/TTS runner or business keyword regexes. */
  const bridgeSrc = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'studio-bridge.js'), 'utf8')
  expect(bridgeSrc).not.toContain('createLocalFasterWhisperRunner')
  expect(bridgeSrc).not.toContain('synthesizeCloudTts')
  expect(bridgeSrc).not.toContain('explicitRedirectCue')
  expect(bridgeSrc).not.toContain('hasVisualMention')
  expect(bridgeSrc).not.toContain('runDeliberationPlan')
})

it('G2-A5: legacy amadeus-voice-duplex monolithic shell is retired and registers zero duplicate cap.voice.* components', async () => {
  const legacyVoice = await importBundle('amadeus-voice-duplex')
  expect(legacyVoice.deprecated).toBe(true)

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(legacyVoice)
    expect(root.amadeus.registeredComponentCount()).toBe(0)
  } finally {
    await root.fiber.dispose()
  }
})

it('G2-A6: executeMountedTopology honors external AbortSignal and Cordis fiber.dispose leaves zero components or active runs', async () => {
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  let boundPort = 0
  const root = new Context()
  await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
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

  /* Trigger a turn first to ensure foreground topology is mounted. */
  const r = await fetch(`http://127.0.0.1:${boundPort}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '预热拓扑', llmConfig: { mode: 'demo' } }),
  })
  const done = parseSseEvents(await r.text()).find((e) => e.event === 'done')?.data
  const topoId = String(done?.['topologyId'] ?? '')
  expect(topoId.length).toBeGreaterThan(0)

  /* Pre-aborted AbortSignal passed to executeMountedTopology must abort cleanly without hanging. */
  const ac = new AbortController()
  ac.abort('test-cancel')
  const abortedExec = await root.amadeus.executeMountedTopology(
    topoId,
    { rawTurn: { text: 'should abort', correlationId: 'c-abort', generation: root.amadeus.currentGeneration() } },
    { signal: ac.signal },
  )
  expect(abortedExec.ok).toBe(false)

  const amadeus = root.amadeus
  await root.fiber.dispose()
  expect(amadeus.registeredComponentCount()).toBe(0)
})
