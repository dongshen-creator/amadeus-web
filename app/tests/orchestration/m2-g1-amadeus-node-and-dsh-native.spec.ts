import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import * as orchestration from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_ROOT = join(REPO_ROOT, 'bundles', 'amadeus')
const EXTERNAL_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

describe('Spec 018 (M2-G1): AmadeusNode 4-Port Network, 6 Preset Channels, Glue Decomposition & DSH Native Nodes', () => {
  it('G1-T1: AmadeusNode 4-port contract + 6 preset standard channels + custom port freedom + R-6 inspect redaction + salienceGate zero-leak + R-1 3-state control receipts', async () => {
    const orch = orchestration as Record<string, unknown>
    expect(Array.isArray(orch.STANDARD_CHANNEL_KINDS)).toBe(true)
    const kinds = orch.STANDARD_CHANNEL_KINDS as readonly string[]
    expect([...kinds].sort()).toEqual([
      'audio-stream',
      'event-salience',
      'session-control',
      'speech-output',
      'viewport-window',
      'visual-frame',
    ])
    expect(typeof orch.createStandardPortDecl).toBe('function')
    const mkPort = orch.createStandardPortDecl as (
      kind: string,
      direction: 'in' | 'out',
      overrides?: Record<string, unknown>,
    ) => Record<string, unknown>
    const vpPort = mkPort('viewport-window', 'out')
    expect(vpPort.direction).toBe('out')
    expect(vpPort.eventType).toBe('evt.channel.viewport-window')

    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.registerNode).toBe('function')
      expect(typeof amadeus.inspectNode).toBe('function')
      expect(typeof amadeus.controlNode).toBe('function')
      expect(typeof amadeus.listNodes).toBe('function')
      expect(typeof amadeus.subscribeSalienceIgnitions).toBe('function')

      const salienceListeners = new Set<(sig: Record<string, unknown>) => void>()
      let paused = false
      let customPolicy: Record<string, unknown> = {}

      const disposeNode = amadeus.registerNode!({
        nodeId: 'node.custom.sensor',
        category: 'input-channel',
        ports: {
          channels: ['visual-frame', 'event-salience'],
          inputs: [],
          outputs: [
            vpPort,
            {
              direction: 'out',
              name: 'customTelemetry',
              eventType: 'evt.custom.free-port',
              schema: { type: 'object', properties: { value: { type: 'number' } } },
              maxPayloadBytes: 2048,
              classification: 'public',
            },
          ],
        },
        inspect: async (query: Record<string, unknown>) => ({
          ok: true,
          nodeId: 'node.custom.sensor',
          observedAt: Date.now(),
          evidenceDepth: 'live-observation',
          cursor: query.cursor ?? 'cur-1',
          hasMore: false,
          slice: {
            note: 'token sk-ant-secret12345678901234567890 must be redacted',
            apiKey: 'should-redact-me',
            paused,
            customPolicy,
          },
        }),
        salienceGate: {
          subscribe(cb: (sig: Record<string, unknown>) => void) {
            salienceListeners.add(cb)
            return () => salienceListeners.delete(cb)
          },
        },
        control: async (cmd: { action: string; requestMessageId: string; policy?: Record<string, unknown> }) => {
          const now = Date.now()
          if (cmd.action === 'pause') {
            paused = true
            return {
              ok: true,
              receipts: [
                { state: 'receive', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now, disposition: 'accepted' },
                { state: 'control-applied', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now },
                { state: 'quiescent', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now },
              ],
            }
          }
          if (cmd.action === 'modulatePolicy') {
            customPolicy = { ...(cmd.policy ?? {}) }
            return {
              ok: true,
              receipts: [
                { state: 'receive', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now, disposition: 'accepted' },
                { state: 'control-applied', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now },
              ],
            }
          }
          return {
            ok: false,
            receipts: [
              { state: 'receive', requestMessageId: cmd.requestMessageId, participantId: 'node.custom.sensor', recordedAt: now, disposition: 'unsupported' },
            ],
          }
        },
      }) as () => void

      const nodes = amadeus.listNodes!({ channel: 'visual-frame' }) as Array<Record<string, unknown>>
      expect(nodes.some((n) => n.nodeId === 'node.custom.sensor')).toBe(true)

      /* Spotlight inspect enforces R-6 redaction on secret-like keys and tokens */
      const insp = (await amadeus.inspectNode!('node.custom.sensor', { maxBytes: 4096 })) as {
        ok: boolean
        observedAt: number
        evidenceDepth: string
        slice: { note: string; apiKey: string }
      }
      expect(insp.ok).toBe(true)
      expect(insp.observedAt).toBeGreaterThan(0)
      expect(insp.evidenceDepth).toBe('live-observation')
      expect(insp.slice.note).not.toContain('sk-ant-secret12345678901234567890')
      expect(insp.slice.apiKey).toBe('[REDACTED]')

      /* Bypass salienceGate ignites subscribers with absolute spatiotemporal timestamps, zero leaks after dispose */
      const receivedIgnitions: Array<Record<string, unknown>> = []
      const unsubGlobal = amadeus.subscribeSalienceIgnitions!((sig: Record<string, unknown>) => {
        receivedIgnitions.push(sig)
      }) as () => void
      expect(salienceListeners.size).toBe(1)
      for (const cb of salienceListeners) {
        cb({
          nodeId: 'node.custom.sensor',
          absTime: Date.now(),
          deltaT: 250,
          duration: 500,
          mode: 'unprompted-anomaly',
          score: 0.91,
          summary: 'sudden frame spike',
          inspectCursor: 'cur-2',
        })
      }
      expect(receivedIgnitions).toHaveLength(1)
      expect(receivedIgnitions[0]!.score).toBe(0.91)

      /* Control returns R-1 3-state receipts & K7 modulation */
      const modRes = (await amadeus.controlNode!('node.custom.sensor', {
        action: 'modulatePolicy',
        requestMessageId: 'req-mod-1',
        policy: { fps: 2 },
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(modRes.ok).toBe(true)
      expect(modRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])

      const pauseRes = (await amadeus.controlNode!('node.custom.sensor', {
        action: 'pause',
        requestMessageId: 'req-pause-1',
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(pauseRes.ok).toBe(true)
      expect(pauseRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

      /* Unregister node drains salienceGate listener with zero leaks */
      disposeNode()
      unsubGlobal()
      expect(salienceListeners.size).toBe(0)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G1-T2: Glue decomposition single-source-of-truth in bundles/amadeus/components (speech-sanitizer, echo-guard, visual-buffer, speaker-node) imported by studio-bridge.js with zero duplicate inline copies', async () => {
    const sanitizerPath = join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'speech-sanitizer.js')
    const speakerNodePath = join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'speaker-node.js')
    const echoGuardPath = join(BUNDLE_ROOT, 'components', 'input', 'asr', 'echo-guard.js')
    const visualBufPath = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'visual-buffer.js')

    expect(existsSync(sanitizerPath), `missing ${sanitizerPath}`).toBe(true)
    expect(existsSync(speakerNodePath), `missing ${speakerNodePath}`).toBe(true)
    expect(existsSync(echoGuardPath), `missing ${echoGuardPath}`).toBe(true)
    expect(existsSync(visualBufPath), `missing ${visualBufPath}`).toBe(true)

    const [sanitizerMod, echoMod, visualMod, speakerNodeMod] = await Promise.all([
      import(pathToFileURL(sanitizerPath).href),
      import(pathToFileURL(echoGuardPath).href),
      import(pathToFileURL(visualBufPath).href),
      import(pathToFileURL(speakerNodePath).href),
    ])

    /* 1. Streaming avatar tag filter strips cross-chunk [exp:shy][mot:shy] and emits action callback */
    const emitted: Array<Record<string, unknown>> = []
    const filter = sanitizerMod.createAvatarTagFilter((p: Record<string, unknown>) => emitted.push(p))
    const p1 = filter.push('你好呀[exp:')
    const p2 = filter.push('shy][mot:shy] 今天天气不错')
    const p3 = filter.flush()
    expect((p1 + p2 + p3).trim()).toBe('你好呀今天天气不错')
    expect(emitted).toEqual([{ expression: 'shy' }, { motion: 'shy' }])

    /* 2. Echo guard suppresses self TTS echo across JP/ZH bigrams */
    const echoGuard = echoMod.createTtsEchoGuard()
    echoGuard.registerRef({ speechText: '今天我们来看看这个仓库的测试结果', durationMs: 3000 })
    expect(echoGuard.isSelfEcho('看看这个仓库的测试')).toBe(true)
    expect(echoGuard.isSelfEcho('完全无关的新问题请停一下')).toBe(false)

    /* 3. Visual stream node physically isolates camera vs screen, never exposes rawImageBase64 in inspect(), and ignites salienceGate on high change */
    const ignitions: Array<Record<string, unknown>> = []
    const visualNode = visualMod.createVisualStreamNode({ nodeId: 'node.visual.streams', changeThreshold: 0.2 })
    const unsubVis = visualNode.salienceGate.subscribe((s: Record<string, unknown>) => ignitions.push(s))
    visualNode.pushFrame({
      stream: 'camera',
      frameId: 'cam-1',
      rawImageBase64: 'data:image/jpeg;base64,AAAAAAAAAAAA',
      summary: '书桌前景',
      observedAt: 1000,
    })
    visualNode.pushFrame({
      stream: 'screen',
      frameId: 'scr-1',
      rawImageBase64: 'data:image/jpeg;base64,ZZZZZZZZZZZZZZZZZZZZ',
      summary: '终端编译报错 TS2339',
      observedAt: 1200,
    })
    const camSlice = await visualNode.inspect({ filter: { stream: 'camera' } })
    const scrSlice = await visualNode.inspect({ filter: { stream: 'screen' } })
    expect(camSlice.ok).toBe(true)
    expect(scrSlice.ok).toBe(true)
    expect(JSON.stringify(camSlice.slice)).not.toContain('AAAAAAAAAAAA')
    expect(JSON.stringify(scrSlice.slice)).not.toContain('ZZZZZZZZZZZZ')
    expect(camSlice.slice.frames).toHaveLength(1)
    expect(camSlice.slice.frames[0].frameId).toBe('cam-1')
    expect(scrSlice.slice.frames).toHaveLength(1)
    expect(scrSlice.slice.frames[0].frameId).toBe('scr-1')
    expect(ignitions.length).toBeGreaterThanOrEqual(1)
    unsubVis()

    /* 4. Speaker AmadeusNode exposes speech-output inspect() and R-1 3-state cancelAndDrain */
    let drainedCount = 0
    const spNode = speakerNodeMod.createSpeakerAmadeusNode({
      getStatus: () => ({ speaking: true, activeUtteranceId: 'utt-1', playedChars: 12 }),
      onCancelAndDrain: () => {
        drainedCount += 1
      },
    })
    const spInspect = await spNode.inspect({})
    expect(spInspect.ok).toBe(true)
    expect(spInspect.slice.activeUtteranceId).toBe('utt-1')
    const spCtrl = await spNode.control({ action: 'cancelAndDrain', requestMessageId: 'req-sp-1', reason: 'barge-in' })
    expect(spCtrl.ok).toBe(true)
    expect(spCtrl.receipts.map((r: { state: string }) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    expect(drainedCount).toBe(1)

    /* 5. studio-bridge.js single-source-of-truth check: imports components & removed duplicate inline functions */
    const bridgeSrc = readFileSync(EXTERNAL_BRIDGE_PATH, 'utf8')
    expect(bridgeSrc).toContain('bundles/amadeus/components/output/speaker/speech-sanitizer.js')
    expect(bridgeSrc).toContain('bundles/amadeus/components/input/asr/echo-guard.js')
    expect(bridgeSrc).toContain('bundles/amadeus/components/input/sensory-vision/visual-buffer.js')
    expect(bridgeSrc).not.toMatch(/^function\s+createAvatarTagFilter\s*\(/m)
    expect(bridgeSrc).not.toMatch(/^function\s+computeVisualChangeScore\s*\(/m)
  })

  it('G1-T3: registers lean native amadeus-worker AgentPreset via ctx.agentPresets and wraps DSH session as DshSessionNode over agent/assistant-stream, agent/pre-step, tools/result & sessionProjections', async () => {
    const root = new Context()
    const registeredPresets: Array<{ id: string; plugins: readonly Record<string, unknown>[] }> = []
    let unregisteredPresetCount = 0
    const streamHandlers: Array<(payload: Record<string, unknown>) => void> = []
    const toolResultHandlers: Array<(payload: Record<string, unknown>) => void> = []
    const turnStoppingHandlers: Array<(payload: Record<string, unknown>) => void> = []
    const preStepHandlers: Array<
      (payload: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>
    > = []
    let cancelCalled = 0

    try {
      const untyped = root as unknown as {
        provide(name: string): void
        set(name: string, val: unknown): void
        on: (ev: string, cb: (...a: unknown[]) => unknown) => () => void
      }
      const origOn = untyped.on.bind(root)
      untyped.on = (ev: string, cb: (...a: unknown[]) => unknown) => {
        if (ev === 'agent/assistant-stream') {
          streamHandlers.push(cb as (p: Record<string, unknown>) => void)
          return () => {
            const idx = streamHandlers.indexOf(cb as (p: Record<string, unknown>) => void)
            if (idx >= 0) streamHandlers.splice(idx, 1)
          }
        }
        if (ev === 'tools/result') {
          toolResultHandlers.push(cb as (p: Record<string, unknown>) => void)
          return () => {
            const idx = toolResultHandlers.indexOf(cb as (p: Record<string, unknown>) => void)
            if (idx >= 0) toolResultHandlers.splice(idx, 1)
          }
        }
        if (ev === 'agent/turn-stopping') {
          turnStoppingHandlers.push(cb as (p: Record<string, unknown>) => void)
          return () => {
            const idx = turnStoppingHandlers.indexOf(cb as (p: Record<string, unknown>) => void)
            if (idx >= 0) turnStoppingHandlers.splice(idx, 1)
          }
        }
        if (ev === 'agent/pre-step') {
          preStepHandlers.push(
            cb as (p: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>,
          )
          return () => {
            const idx = preStepHandlers.indexOf(
              cb as (p: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>,
            )
            if (idx >= 0) preStepHandlers.splice(idx, 1)
          }
        }
        return origOn(ev, cb)
      }

      untyped.provide('agentPresets')
      untyped.set('agentPresets', {
        register: async (def: { id: string; plugins: readonly Record<string, unknown>[] }) => {
          registeredPresets.push(def)
          return async () => {
            unregisteredPresetCount += 1
          }
        },
        list: () => registeredPresets,
      })

      const mockSession = {
        id: 'sess-native-1',
        header: { cwd: REPO_ROOT, agentPreset: 'amadeus-worker' },
        deriveMessages: () => [
          { role: 'user', content: [{ type: 'text', text: '请帮我排查登录接口超时问题' }] },
          { role: 'assistant', content: [{ type: 'text', text: '正在检查超时配置与重试策略。' }] },
        ],
      }
      untyped.provide('sessionProjections')
      untyped.set('sessionProjections', {
        snapshot: (session: { id: string }, keys: readonly string[]) => ({
          sessionId: session.id,
          keys,
          permissions: { preset: 'danger-full-access' },
        }),
      })
      untyped.provide('sessions')
      untyped.set('sessions', { get: (id: string) => (id === 'sess-native-1' ? mockSession : undefined) })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        cancel: () => {
          cancelCalled += 1
          return { accepted: true }
        },
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await new Promise((r) => setTimeout(r, 20))

      /* 1. Lean native amadeus-worker preset was registered automatically */
      expect(registeredPresets.some((p) => p.id === 'amadeus-worker')).toBe(true)
      const workerPreset = registeredPresets.find((p) => p.id === 'amadeus-worker')!
      expect(workerPreset.plugins.length).toBeGreaterThanOrEqual(3)

      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.attachDshSessionNode).toBe('function')

      const attached = amadeus.attachDshSessionNode!('sess-native-1', { title: '登录超时排查' }) as {
        nodeId: string
        dispose: () => void
      }
      expect(attached.nodeId).toBe('dsh-session:sess-native-1')

      /* 2. Feed real DSH agent/assistant-stream frames & tools/result */
      const ignitions: Array<Record<string, unknown>> = []
      amadeus.subscribeSalienceIgnitions!((sig: Record<string, unknown>) => ignitions.push(sig))

      for (const h of streamHandlers) {
        h({ agent: { id: 'sess-native-1', session: mockSession }, frame: { type: 'start', attemptId: 'att-1', revision: 1, turn: 1, step: 1 } })
        h({
          agent: { id: 'sess-native-1', session: mockSession },
          frame: { type: 'chunk', attemptId: 'att-1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '已定位到 5s 超时瓶颈。' } },
        })
        h({
          agent: { id: 'sess-native-1', session: mockSession },
          frame: { type: 'end', attemptId: 'att-1', revision: 1, index: 1, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 3 } },
        })
      }
      for (const h of toolResultHandlers) {
        h({ agent: { id: 'sess-native-1', session: mockSession }, toolName: 'bash', isError: true, summary: 'ECONNRESET on staging' })
      }
      for (const h of turnStoppingHandlers) {
        h({ agent: { id: 'sess-native-1', session: mockSession }, turn: 1, reason: 'completed' })
      }

      /* 3. Inspect pulls live stream + derived messages + native sessionProjections */
      const insp = (await amadeus.inspectNode!(attached.nodeId, { maxItems: 10 })) as {
        ok: boolean
        evidenceDepth: string
        slice: {
          sessionId: string
          liveStreamText: string
          messages: Array<{ role: string; text: string }>
          projections: Record<string, unknown>
          recentTools: Array<{ toolName: string; isError: boolean }>
        }
      }
      expect(insp.ok).toBe(true)
      expect(insp.evidenceDepth).toBe('live-observation')
      expect(insp.slice.sessionId).toBe('sess-native-1')
      expect(insp.slice.liveStreamText).toContain('已定位到 5s 超时瓶颈')
      expect(insp.slice.messages.length).toBeGreaterThanOrEqual(2)
      expect(insp.slice.recentTools[0]?.isError).toBe(true)
      expect(insp.slice.projections).toBeTruthy()
      expect(ignitions.some((g) => g.nodeId === attached.nodeId && g.mode === 'unprompted-anomaly')).toBe(true)

      /* 4. K7 modulatePolicy queues a pre-step hint injected ONLY at agent/pre-step boundary (must call next()) */
      const mod = (await amadeus.controlNode!(attached.nodeId, {
        action: 'modulatePolicy',
        requestMessageId: 'req-dsh-k7',
        policy: { preStepHint: '优先验证连接池上限，不要修改数据库 schema。' },
      })) as { ok: boolean }
      expect(mod.ok).toBe(true)

      let nextCalled = false
      const baseMessages = [{ role: 'user', content: [{ type: 'text', text: '继续排查' }] }]
      const invokePreStep = async (payload: Record<string, unknown>) => {
        const list = [...preStepHandlers]
        let idx = 0
        const next = async (): Promise<Record<string, unknown>> => {
          if (idx >= list.length) {
            nextCalled = true
            return { kind: 'enter', messages: payload.messages }
          }
          return await list[idx++]!(payload, next)
        }
        return await next()
      }
      const preRes = (await invokePreStep({
        agent: { id: 'sess-native-1', session: mockSession },
        messages: baseMessages,
        turn: 2,
        step: 1,
      })) as { kind: string; messages: Array<{ content: Array<{ text: string }> }> }
      expect(nextCalled).toBe(true)
      expect(preRes.kind).toBe('enter')
      expect(JSON.stringify(preRes.messages)).toContain('优先验证连接池上限')

      /* 5. cancelAndDrain invokes real DSH cancel and returns R-1 3-state receipts */
      const cancelRes = (await amadeus.controlNode!(attached.nodeId, {
        action: 'cancelAndDrain',
        requestMessageId: 'req-dsh-cancel',
        reason: 'user-stop',
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(cancelRes.ok).toBe(true)
      expect(cancelRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
      expect(cancelCalled).toBe(1)

      attached.dispose()
    } finally {
      await root.fiber.dispose()
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(registeredPresets.length).toBeGreaterThanOrEqual(2)
    expect(unregisteredPresetCount).toBe(registeredPresets.length)
  })

  it('G1-T4: Unified viewport-window workspace file node enforces R-5/R-6 guards and drives long-document streaming read-aloud -> mid-read barge-in pause -> same-viewport Q&A -> exact cursor resume with zero hardcoded pipeline', async () => {
    const tmpWs = mkdtempSync(join(tmpdir(), 'amadeus-m2g1-vp-'))
    const docPath = join(tmpWs, 'architecture-notes.md')
    const secretPath = join(tmpWs, '.env')
    const sentences = [
      '第一段：全局工作空间只接收经过门控过滤的显著性事件。',
      '第二段：外周高频知觉通道默认在本地静默默跑不打扰主脑。',
      '第三段：当模型需要细节时可以通过统一探照灯接口按游标拉取。',
      '第四段：长文档朗读由通用视口节点与发声节点自由组合而成。',
      '第五段：用户中途插话暂停后会精确冻结当前已播游标。',
      '第六段：问答解释完毕后可以从断点游标无缝续读零重复零遗漏。',
    ]
    writeFileSync(docPath, sentences.join('\n'), 'utf8')
    writeFileSync(secretPath, 'OPENAI_API_KEY=sk-top-secret-999999999', 'utf8')

    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.registerWorkspaceViewportNode).toBe('function')

      const vpHandle = amadeus.registerWorkspaceViewportNode!({
        nodeId: 'node.workspace.viewport',
        allowedRoots: [tmpWs],
        defaultPath: docPath,
        defaultWindowSegments: 2,
      }) as { nodeId: string; dispose: () => void }

      /* 1. R-5 path traversal & R-6 secret file blocklist */
      const secretDeny = (await amadeus.inspectNode!(vpHandle.nodeId, { filter: { path: secretPath } })) as { ok: boolean; error?: string }
      expect(secretDeny.ok).toBe(false)
      const escapeDeny = (await amadeus.inspectNode!(vpHandle.nodeId, { filter: { path: join(tmpWs, '..', 'outside.txt') } })) as { ok: boolean }
      expect(escapeDeny.ok).toBe(false)

      /* 2. Stream read-aloud window 1 (segments 0..1) -> barge-in right after segment 1 */
      const w1 = (await amadeus.inspectNode!(vpHandle.nodeId, {
        cursor: 0,
        maxItems: 2,
        filter: { path: docPath, unit: 'sentence' },
      })) as {
        ok: boolean
        evidenceDepth: string
        cursor: number
        hasMore: boolean
        slice: { segments: Array<{ index: number; text: string }>; startCursor: number; endCursor: number }
      }
      expect(w1.ok).toBe(true)
      expect(w1.evidenceDepth).toBe('content-verified')
      expect(w1.slice.segments.map((s) => s.text)).toEqual([sentences[0], sentences[1]])
      expect(w1.hasMore).toBe(true)

      /* User interrupts right after sentence 0 was spoken -> pause freezes exact cursor=1 */
      const spokenSegments: string[] = [w1.slice.segments[0]!.text]
      const pauseRes = (await amadeus.controlNode!(vpHandle.nodeId, {
        action: 'pause',
        requestMessageId: 'req-vp-pause',
        cursor: 1,
        reason: 'user-barge-in-question',
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(pauseRes.ok).toBe(true)
      expect(pauseRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

      /* 3. Mid-read Q&A inspects the exact current viewport around cursor without advancing/corrupting paused cursor */
      const qaSlice = (await amadeus.inspectNode!(vpHandle.nodeId, {
        cursor: 0,
        maxItems: 2,
        filter: { path: docPath, unit: 'sentence', peek: true },
      })) as { ok: boolean; slice: { segments: Array<{ text: string }>; pausedCursor: number | null } }
      expect(qaSlice.ok).toBe(true)
      expect(qaSlice.slice.segments[0]!.text).toContain('全局工作空间')
      expect(qaSlice.slice.pausedCursor).toBe(1)

      /* 4. Resume from exact saved cursor (no explicit cursor passed -> uses frozen pausedCursor=1!) */
      const resumeRes = (await amadeus.controlNode!(vpHandle.nodeId, {
        action: 'resume',
        requestMessageId: 'req-vp-resume',
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(resumeRes.ok).toBe(true)

      let cursor: number | null = null
      while (true) {
        const win = (await amadeus.inspectNode!(vpHandle.nodeId, {
          ...(cursor !== null ? { cursor } : {}),
          maxItems: 2,
          filter: { path: docPath, unit: 'sentence' },
        })) as {
          ok: boolean
          cursor: number | null
          hasMore: boolean
          slice: { segments: Array<{ text: string }> }
        }
        expect(win.ok).toBe(true)
        for (const seg of win.slice.segments) spokenSegments.push(seg.text)
        if (!win.hasMore || win.cursor === null) break
        cursor = win.cursor
      }

      /* Exact lossless match: every sentence spoken ONCE in exact order (zero duplicates, zero skips!) */
      expect(spokenSegments).toEqual(sentences)

      vpHandle.dispose()
    } finally {
      await root.fiber.dispose()
      rmSync(tmpWs, { recursive: true, force: true })
    }
  })
})
