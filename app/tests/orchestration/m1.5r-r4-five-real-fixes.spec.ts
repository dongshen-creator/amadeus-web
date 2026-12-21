/* M1.5-R4 Live-Desktop 5-Fix Addendum RED -> GREEN Behavioral Test Suite:
 * R4F-1: danger-full-access writes preset to newly created automated DSH sessions and allows tools/pre-execute + approval/request with zero checkpoints/popups (while keeping min(Amadeus, oldSession) on reuse)
 * R4F-2: Independent Desk-Pet true WinForms TransparencyKey + native drag/8-edge resize + 100% linear SVG controls + bidirectional chat_sync SSE + single-path audio arbitration (/api/audio/claim)
 * R4F-3: Persistent camera & screen vision lifecycle decoupled from typing/chat/barge-in/settings updates, with isolated child process & independent stop
 * R4F-4: Separate screen vs camera buffers (screen never evicted by camera) + labeled [屏幕画面] multimodal attachment without brittle keyword gate + configurable contextMaxImages (custom integer & unlimited)
 * R4F-5: Official DSH ctx.speechToText (dsh-experimental-voice-input-bundle / sensevoice-local) adapted as default ASR provider in amadeus-stage-asr with streaming cursor dedup & honest readiness reporting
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

const TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

describe('M1.5-R4 Live-Desktop 5-Fix Addendum', () => {
  it('R4F-1: danger-full-access writes preset onto new automated DSH sessions and executes high-risk tools with zero approval/checkpoint interruption, while reusing stricter old sessions still enforces min()', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as {
        provide(n: string): void
        set(n: string, v: unknown): void
        waterfall?(ev: string, req: unknown): Promise<unknown>
      }
      const sessionPresets = new Map<string, string>([['sess-old-strict', 'workspace-write']])
      const setPresetCalls: Array<{ sessionId: string; preset: string }> = []
      const specs: Record<string, { sandbox: string; approval: string; name: string }> = {
        'read-only': { sandbox: 'read-only', approval: 'ask', name: 'read-only' },
        'workspace-write': { sandbox: 'workspace-write', approval: 'ask', name: 'workspace-write' },
        auto: { sandbox: 'workspace-write', approval: 'never', name: 'auto' },
        'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'danger-full-access' },
      }

      let seq = 0
      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', {
        defaultPreset: 'workspace-write',
        catalog: () => ({
          defaultPreset: 'workspace-write',
          options: Object.entries(specs).map(([value, s]) => ({ value, name: s.name })),
        }),
        resolve: (name: string) => specs[name],
        current: (s: { id?: string }) => sessionPresets.get(String(s?.id || '')) ?? 'workspace-write',
        setPreset: (req: { sessionId: string; preset: string }) => {
          sessionPresets.set(req.sessionId, req.preset)
          setPresetCalls.push(req)
          return { currentValue: req.preset }
        },
      })
      untyped.provide('approval')
      untyped.set('approval', {
        config: { policy: 'ask' },
        effectivePolicy: (s: { id?: string }) => specs[sessionPresets.get(String(s?.id || '')) ?? 'workspace-write']?.approval ?? 'ask',
        request: async () => 'rejected',
      })
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-auto', title: 'AutoWS', path: 'D:\\auto-ws', sessionIds: ['sess-old-strict'] }],
        get: (id: string) => (id === 'ws-auto' ? { id: 'ws-auto', title: 'AutoWS', path: 'D:\\auto-ws' } : undefined),
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => {
          seq += 1
          return { sessionId: `sess-new-auto-${seq}` }
        },
        resolveAgent: async (sessionId: string) => ({
          agent: {
            id: sessionId,
            session: { id: sessionId, header: { cwd: 'D:\\auto-ws' }, deriveMessages: () => [] },
            whenIdle: async () => {},
          },
        }),
        prompt: async () => ({ accepted: true }),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = (root as unknown as { amadeus: AmadeusOrchestrationService }).amadeus

      /* Set Amadeus to danger-full-access */
      const setRes = amadeus.setAmadeusPermissionPreset('danger-full-access')
      expect(setRes.ok).toBe(true)

      /* 1. Dispatch a NEW automated task session -> must write danger-full-access onto new session! */
      const newTaskRes = await amadeus.dispatchDshTask({
        workspaceId: 'ws-auto',
        title: '全量放行自动化任务',
        prompt: '运行 bash 检查项目状态',
      })
      expect(newTaskRes.ok).toBe(true)
      const newSid = newTaskRes.ok ? newTaskRes.value.sessionId : ''
      expect(setPresetCalls).toContainEqual({ sessionId: newSid, preset: 'danger-full-access' })
      expect(newTaskRes.ok && newTaskRes.value.permissionSnapshot?.effectivePreset).toBe('danger-full-access')
      expect(newTaskRes.ok && newTaskRes.value.permissionSnapshot?.effectiveApproval).toBe('never')
      expect(newTaskRes.ok && newTaskRes.value.permissionSnapshot?.fullyUnrestricted).toBe(true)

      /* High-risk tools/pre-execute & approval/request on this new session must pass with ZERO checkpoints & ZERO popups */
      const preExecDecision = await (root as unknown as {
        waterfall: (ev: string, req: Record<string, unknown>, fallback: () => Promise<{ kind: string }>) => Promise<{ kind: string }>
      }).waterfall('tools/pre-execute', { name: 'bash', sessionId: newSid }, async () => ({ kind: 'allow' }))
      expect(preExecDecision).toEqual({ kind: 'allow' })
      expect(amadeus.readSharedWorkspaceSnapshot().pendingCheckpoints.length).toBe(0)

      const apprOutcome = await (root as unknown as {
        waterfall: (ev: string, req: Record<string, unknown>, fallback: () => Promise<string>) => Promise<string>
      }).waterfall('approval/request', { toolName: 'bash', sessionId: newSid }, async () => 'unavailable')
      expect(apprOutcome).toBe('allowed-once')
      expect(amadeus.listPendingApprovals().length).toBe(0)

      /* 2. Reusing an existing stricter session ('workspace-write') must STILL honor min(Amadeus, oldSession) = ask! */
      const reuseRes = await amadeus.dispatchDshTask({
        sessionId: 'sess-old-strict',
        title: '复用严格老会话',
        prompt: '检查旧会话',
      })
      expect(reuseRes.ok).toBe(true)
      expect(reuseRes.ok && reuseRes.value.permissionSnapshot?.effectiveApproval).toBe('ask')
      expect(reuseRes.ok && reuseRes.value.permissionSnapshot?.fullyUnrestricted).toBe(false)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('R4F-2: Desk-Pet host enforces true WinForms TransparencyKey + Win32 drag/resize (easy_drag=False), pet.html uses 100% linear SVG controls, and studio-bridge provides bidirectional chat_sync + single-audio arbitration', async () => {
    const petPy = readFileSync('<AMADEUS_STUDIO_DIR>\\amadeus-desk-pet.py', 'utf8')
    const petHtml = readFileSync('<AMADEUS_STUDIO_DIR>\\web\\pet.html', 'utf8')

    /* Native DWM true transparent alpha (superseded broken WinForms TransparencyKey in M1.5-R5) + smooth set_bounds drag/resize without swallowing clicks */
    expect(petPy).toContain('DwmExtendFrameIntoClientArea')
    expect(petPy).toContain('easy_drag=False')
    expect(petPy).toContain('def get_bounds')
    expect(petPy).toContain('def set_bounds')

    /* 100% linear SVG icons for mic, camera, screen, tts, dnd, main-panel, close (zero text-only hover buttons / Emoji) */
    expect(petHtml).toContain('id="petMicBtn"')
    expect(petHtml).toContain('id="petCamBtn"')
    expect(petHtml).toContain('id="petScreenBtn"')
    expect(petHtml).toContain('id="petTtsBtn"')
    expect(petHtml).toContain('id="petDndBtn"')
    expect(petHtml).toContain('id="petMainBtn"')
    expect(petHtml).toContain('set_bounds')
    expect(petHtml).toContain('chat_sync')
    expect(petHtml).toContain('/api/audio/claim')
    expect(petHtml).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u)

    /* Runtime bidirectional chat_sync broadcast + single-path audio claim arbitration */
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4f2-'))
    const [cognitionMod, studioMod] = await Promise.all([
      importExternal('amadeus-cognition/index.js'),
      importExternal('amadeus-live-studio/index.js'),
    ])
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      let port = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: join(dir, 'ledger.jsonl'),
          onListening: (a: { port: number }) => {
            port = a.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${port}/amadeus-studio`

      /* Audio claim arbitration: main claims first, pet registers second -> main stays sole audio owner unless pet forces claim */
      const c1 = (await (
        await fetch(`${base}/api/audio/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: 'main-ui-1', role: 'main' }),
        })
      ).json()) as { ok: boolean; audioOwnerClientId: string }
      expect(c1.ok).toBe(true)
      expect(c1.audioOwnerClientId).toBe('main-ui-1')

      const c2 = (await (
        await fetch(`${base}/api/audio/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: 'pet-win-1', role: 'pet', force: false }),
        })
      ).json()) as { ok: boolean; audioOwnerClientId: string; isOwner: boolean }
      expect(c2.ok).toBe(true)
      expect(c2.audioOwnerClientId).toBe('main-ui-1')
      expect(c2.isOwner).toBe(false)

      /* Connect global SSE observer (simulating Desk-Pet listening while Main UI sends a chat turn) */
      const syncEvents: Array<Record<string, unknown>> = []
      const sseCtrl = new AbortController()
      const ssePromise = (async () => {
        const res = await fetch(`${base}/api/events`, { signal: sseCtrl.signal })
        const reader = res.body!.getReader()
        const dec = new TextDecoder()
        let buf = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const blocks = buf.split(/\r?\n\r?\n/)
          buf = blocks.pop() || ''
          for (const blk of blocks) {
            let ev = ''
            let dt = ''
            for (const ln of blk.split(/\r?\n/)) {
              if (ln.startsWith('event:')) ev = ln.slice(6).trim()
              else if (ln.startsWith('data:')) dt += ln.slice(5).trim()
            }
            if (ev === 'chat_sync' && dt) syncEvents.push(JSON.parse(dt) as Record<string, unknown>)
          }
        }
      })().catch(() => {})

      await new Promise((r) => setTimeout(r, 80))
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '主界面发一句同步消息', clientId: 'main-ui-1', forceDemo: true }),
      })
      await chatRes.text()
      await new Promise((r) => setTimeout(r, 80))
      sseCtrl.abort()
      await ssePromise

      expect(syncEvents.some((e) => e.phase === 'user' && e.text === '主界面发一句同步消息')).toBe(true)
      expect(syncEvents.some((e) => e.phase === 'done' && e.audioOwnerClientId === 'main-ui-1')).toBe(true)
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4F-3 & R4F-4: camera & screen stay persistently active across chat/barge-in/settings, screen frames are isolated from camera frames, and contextMaxImages (20 / unlimited) persists and governs multimodal LLM attachment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4f34-'))
    const settingsPath = join(dir, 'amadeus-settings.json')
    const [cognitionMod, sensoryMod, studioMod] = await Promise.all([
      importExternal('amadeus-cognition/index.js'),
      importExternal('amadeus-sensory-stream/index.js'),
      importExternal('amadeus-live-studio/index.js'),
    ])

    const capturedTurnBlocks: Array<Array<{ type: string; text?: string; attachment?: unknown }>> = []
    let camSeq = 0
    let scrSeq = 0

    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('attachments')
      untyped.set('attachments', {
        saveImage: async (input: { name?: string }) => ({ refId: `img-${Date.now()}-${Math.random()}`, name: input.name }),
      })
      untyped.provide('llm')
      untyped.set('llm', {
        listProviders: () => [{ id: 'mock-vis', name: 'MockVis' }],
        listModels: async () => [{ id: 'mock-vl-flash', name: 'Mock VL', inputModalities: ['text', 'image'] }],
        stream: (opts: { messages?: Array<{ role: string; content: Array<{ type: string; text?: string; attachment?: unknown }> }> }) =>
          (async function* () {
            const last = opts.messages?.[opts.messages.length - 1]
            if (last && Array.isArray(last.content)) capturedTurnBlocks.push(last.content)
            yield { type: 'text-delta', delta: '[exp:smile1][mot:smile1]我清楚看到了你的屏幕内容。' }
          })(),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      await root.plugin(sensoryMod, { minVideoIntervalMs: 20, minScreenIntervalMs: 20 })

      let port = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          settingsPath,
          chatLedgerPath: join(dir, 'ledger.jsonl'),
          videoCaptureFn: async () => {
            camSeq += 1
            return { ok: true, width: 640, height: 480, imageDataUrl: TINY_JPEG_DATA_URL }
          },
          screenCaptureFn: async () => {
            scrSeq += 1
            return { ok: true, width: 1280, height: 720, screenHash: `scr-hash-${scrSeq}`, imageDataUrl: TINY_JPEG_DATA_URL }
          },
          onListening: (a: { port: number }) => {
            port = a.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${port}/amadeus-studio`

      /* 1. Start BOTH camera and screen observation */
      const vStart = (await (await fetch(`${base}/api/sensory/video/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intervalMs: 50 }) })).json()) as { ok: boolean; videoActive: boolean }
      const sStart = (await (await fetch(`${base}/api/sensory/screen/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intervalMs: 80 }) })).json()) as { ok: boolean; screenActive: boolean }
      expect(vStart.ok && vStart.videoActive).toBe(true)
      expect(sStart.ok && sStart.screenActive).toBe(true)

      /* Let camera push >= 6 frames to prove it NEVER evicts screen frames! */
      await new Promise((r) => setTimeout(r, 320))

      /* 2. Save unrelated setting (doNotDisturb) & trigger barge-in & send general chat without "屏幕" keyword -> neither camera nor screen turns off! */
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contextMaxImages: 20, contextImagesUnlimited: false }),
      })
      await fetch(`${base}/api/barge-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'test-typing' }) })

      const stateMid = (await (await fetch(`${base}/api/state`)).json()) as {
        localCapabilities: { videoActive: boolean; screenActive: boolean }
        settings: { contextMaxImages: number; contextImagesUnlimited: boolean }
      }
      expect(stateMid.localCapabilities.videoActive).toBe(true)
      expect(stateMid.localCapabilities.screenActive).toBe(true)
      expect(stateMid.settings.contextMaxImages).toBe(20)
      expect(stateMid.settings.contextImagesUnlimited).toBe(false)

      /* 3. Ask a general question without magic regex keywords -> must STILL receive BOTH labeled [屏幕画面] and [摄像头画面] images! */
      capturedTurnBlocks.length = 0
      const chatRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '我现在打开着什么？' }),
      })
      const sseTxt = await chatRes.text()
      expect(sseTxt).toContain('我清楚看到了你的屏幕内容')

      const multimodalTurn = capturedTurnBlocks.find((blocks) => blocks.some((b) => b.type === 'image'))
      expect(multimodalTurn).toBeDefined()
      const allText = (multimodalTurn ?? []).filter((b) => b.type === 'text').map((b) => b.text || '').join('\n')
      const imageBlocks = (multimodalTurn ?? []).filter((b) => b.type === 'image')
      expect(allText).toContain('屏幕画面')
      expect(allText).toContain('摄像头画面')
      expect(imageBlocks.length).toBeGreaterThanOrEqual(2)

      /* 4. Configure unlimited images -> core streamDshMultimodalModel must NOT hard-cap to 3! */
      const unlimRes = (await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contextImagesUnlimited: true }),
        })
      ).json()) as { ok: boolean; settings: { contextImagesUnlimited: boolean } }
      expect(unlimRes.ok && unlimRes.settings.contextImagesUnlimited).toBe(true)

      const amadeus = (root as unknown as { amadeus: AmadeusOrchestrationService }).amadeus
      const fiveImgs = Array.from({ length: 5 }, (_, i) => ({
        imageBuffer: Buffer.from(`img-${i}`),
        mimeType: 'image/jpeg',
        label: `[屏幕画面 #${i + 1}]`,
      }))
      const mmRes = await amadeus.streamDshMultimodalModel({
        provider: 'mock-vis',
        model: 'mock-vl-flash',
        system: 'test',
        userText: '检查5张图',
        images: fiveImgs,
        maxImages: 5,
        unlimitedImages: true,
      })
      expect(mmRes.ok).toBe(true)
      expect(mmRes.ok && mmRes.value.attachedImageCount).toBe(5)

      /* 5. Explicitly stopping ONLY camera leaves screen active; stopping screen cleans up completely */
      await fetch(`${base}/api/sensory/video/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
      const afterCamStop = (await (await fetch(`${base}/api/state`)).json()) as {
        localCapabilities: { videoActive: boolean; screenActive: boolean }
      }
      expect(afterCamStop.localCapabilities.videoActive).toBe(false)
      expect(afterCamStop.localCapabilities.screenActive).toBe(true)

      await fetch(`${base}/api/sensory/screen/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
      const afterScrStop = (await (await fetch(`${base}/api/state`)).json()) as {
        localCapabilities: { videoActive: boolean; screenActive: boolean }
      }
      expect(afterScrStop.localCapabilities.screenActive).toBe(false)
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R4F-5: amadeus-stage-asr adapts official DSH ctx.speechToText (dsh-experimental-voice-input-bundle / sensevoice-local) as default ASR provider with streaming cursor dedup', async () => {
    const asrMod = await importExternal('amadeus-stage-asr/index.js')
    const studioMod = await importExternal('amadeus-live-studio/index.js')
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r4f5-'))

    const sttCalls: Array<{ bytes: number; language: string }> = []
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('speechToText')
      untyped.set('speechToText', {
        snapshot: () => ({
          providers: [
            {
              id: 'sensevoice-local',
              name: 'SenseVoiceSmall (INT8)',
              location: 'host-local',
              languages: ['auto', 'zh', 'en', 'ja'],
              preparation: { phase: 'ready' },
            },
          ],
          selection: { providerId: 'sensevoice-local', language: 'auto' },
        }),
        resolve: (req: { audio: Uint8Array; language?: string; providerId?: string }) => ({
          provider: { info: { id: req.providerId || 'sensevoice-local' } },
          audio: req.audio,
          language: req.language || 'auto',
        }),
        transcribe: async (spec: { audio: Uint8Array; language: string }) => {
          sttCalls.push({ bytes: spec.audio.byteLength, language: spec.language })
          return {
            text: sttCalls.length === 1 ? '你好，帮我看看屏幕。' : '屏幕上的代码有什么问题？',
            audioSeconds: 1.0,
            inferenceSeconds: 0.14,
          }
        },
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(asrMod, {})

      let port = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          settingsPath: join(dir, 'settings.json'),
          onListening: (a: { port: number }) => {
            port = a.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${port}/amadeus-studio`

      /* Default settings must now prefer dsh-builtin-stt and /api/state reports real readiness from ctx.speechToText */
      const st = (await (await fetch(`${base}/api/state`)).json()) as {
        settings: { asrProvider: string }
        localCapabilities: { dshBuiltinStt?: { available: boolean; ready: boolean; providerId: string } }
      }
      expect(st.settings.asrProvider).toBe('dsh-builtin-stt')
      expect(st.localCapabilities.dshBuiltinStt?.available).toBe(true)
      expect(st.localCapabilities.dshBuiltinStt?.ready).toBe(true)
      expect(st.localCapabilities.dshBuiltinStt?.providerId).toBe('sensevoice-local')

      /* Push 2 streaming PCM chunks through /api/asr/stream/chunk -> routed to official ctx.speechToText with cursor advance & dedup */
      const oneSecPcm = Buffer.alloc(32000, 1).toString('base64')
      const r1 = (await (
        await fetch(`${base}/api/asr/stream/chunk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'builtin-s1', pcmBase64: oneSecPcm, sampleRate: 16000 }),
        })
      ).json()) as { ok: boolean; committed: string; trimmedPcmBytes: number }
      expect(r1.ok).toBe(true)
      expect(r1.committed).toBe('你好，帮我看看屏幕。')
      expect(r1.trimmedPcmBytes).toBeGreaterThan(0)

      const r2 = (await (
        await fetch(`${base}/api/asr/stream/chunk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'builtin-s1', pcmBase64: oneSecPcm, sampleRate: 16000 }),
        })
      ).json()) as { ok: boolean; committed: string }
      expect(r2.ok).toBe(true)
      expect(r2.committed).toBe('你好，帮我看看屏幕。上的代码有什么问题？')
      expect(sttCalls.length).toBe(2)
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
