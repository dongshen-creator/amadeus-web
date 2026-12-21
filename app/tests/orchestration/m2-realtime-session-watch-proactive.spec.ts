import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_ROOT = '<AMADEUS_STUDIO_ROOT>'
async function importExternal(rel: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(EXTERNAL_ROOT, rel)).href)) as Record<string, unknown>
}

describe('014 Realtime Session Content Watch & Open-Context Proactive Speech', () => {
  it('RW-1: dsh-work-bridge emits real-time intermediate assistant messages alongside tool calls with R-6 redaction, honest attachSessionRealtimeWatch, and zero leak on dispose', async () => {
    const root = new Context()
    const untyped = root as unknown as {
      provide(k: string): void
      set(k: string, v: unknown): void
      emit(event: string, ...args: unknown[]): void
    }
    try {
      untyped.provide('sessionQuery')
      untyped.set('sessionQuery', {
        observeSession: async () => ({ events: [] }),
      })
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      expect(typeof amadeus.onSessionContentEvent).toBe('function')
      expect(typeof amadeus.attachSessionRealtimeWatch).toBe('function')

      const attachReceipt = amadeus.attachSessionRealtimeWatch('sess-live-1')
      expect(attachReceipt.ok).toBe(true)
      expect(attachReceipt.realtimeAttached).toBe(true)
      expect(amadeus.listWatchedSessionIds()).toContain('sess-live-1')

      const captured: Array<{ eventKind: string; sessionId: string; provenance: string; sessionRunning: boolean; rawAssistantText: string }> = []
      const unsub = amadeus.onSessionContentEvent((ev) => captured.push(ev))

      /* Emit an intermediate assistant message WITH a concurrent tool-call block (previously suppressed from live steps!) */
      untyped.emit(
        'session/event',
        { id: 'sess-live-1', header: { cwd: 'D:\\demo' } },
        {
          seq: 11,
          type: 'assistant/message',
          time: Date.now(),
          data: {
            message: {
              content: [
                {
                  type: 'text',
                  text: 'libp2p 方向的仓库数为 0，这是一个决定性的负面证据。再验证一个更宽松的组合检索。token=sk-1234567890abcdefghijklmnop',
                },
                {
                  type: 'tool-call',
                  id: 'call-1',
                  name: 'mcp__playwright__browser_navigate',
                  arguments: '{"url":"https://github.com"}',
                },
              ],
            },
          },
        },
      )

      untyped.emit(
        'session/event',
        { id: 'sess-live-1', header: { cwd: 'D:\\demo' } },
        { seq: 12, type: 'turn/end', time: Date.now(), data: { turn: 1, reason: 'completed' } },
      )

      const inter = captured.find((e) => e.eventKind === 'assistant-intermediate')
      expect(inter).toBeDefined()
      expect(inter?.sessionId).toBe('sess-live-1')
      expect(inter?.provenance).toBe('fact')
      expect(inter?.sessionRunning).toBe(true)
      expect(String(inter?.rawAssistantText || '')).toContain('决定性的负面证据')
      expect(String(inter?.rawAssistantText || '')).not.toContain('sk-1234567890abcdefghijklmnop')
      expect(captured.some((e) => e.eventKind === 'turn-end')).toBe(true)

      unsub()
      expect(amadeus.detachSessionRealtimeWatch!('sess-live-1')).toBe(true)
      expect(amadeus.listWatchedSessionIds!()).not.toContain('sess-live-1')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('RW-2: studio-bridge registers amadeus-dsh-session-stream input-channel, persists open SessionWatchPolicy across restart, and executes update_watch_policy with real realtimeAttached receipt before speech', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-rw2-'))
    const watchPolicyPath = join(tmpDir, 'watch-policies.json')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const boot = async () => {
      const root = new Context()
      const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
      untyped.provide('sessionQuery')
      untyped.set('sessionQuery', { observeSession: async () => ({ events: [] }) })
      untyped.provide('workspaceRegistry')
      untyped.set('workspaceRegistry', {
        list: () => [{ id: 'ws-1', title: '杂务工作区', path: tmpDir, sessionIds: ['sess-chores'] }],
      })
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      const bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        watchPolicyPath,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      return { root, amadeus, bridge, base: `http://127.0.0.1:${addr.port}` }
    }

    try {
      const s1 = await boot()
      try {
        const comps = s1.amadeus.listComponents()
        expect(comps.some((c) => c.componentId === 'amadeus-dsh-session-stream' && c.category === 'input-channel')).toBe(true)

        const setRes = await fetch(`${s1.base}/api/watch-policies`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetSessionId: 'sess-chores',
            sessionTitle: '杂务',
            cadenceMode: 'realtime-watch',
            naturalDirective: '像决定性负面证据、搜索结论、下一步打算这类中间句子都要原样实时告诉我',
          }),
        })
        expect(setRes.status).toBe(200)
        const setJson = (await setRes.json()) as Record<string, unknown>
        expect(setJson.ok).toBe(true)
        expect(setJson.realtimeAttached).toBe(true)
        expect(setJson.cadenceMode).toBe('realtime-watch')
        expect(String(setJson.naturalDirective)).toContain('原样实时告诉我')
      } finally {
        await s1.bridge.close()
        await s1.root.fiber.dispose()
      }

      /* Restart & verify open SessionWatchPolicy persisted cleanly */
      const s2 = await boot()
      try {
        const listJson = (await (await fetch(`${s2.base}/api/watch-policies`)).json()) as {
          ok: boolean
          policies: Array<{ targetSessionId: string; cadenceMode: string; naturalDirective: string }>
        }
        expect(listJson.ok).toBe(true)
        const found = listJson.policies.find((p) => p.targetSessionId === 'sess-chores')
        expect(found).toBeDefined()
        expect(found?.cadenceMode).toBe('realtime-watch')
        expect(found?.naturalDirective).toContain('原样实时告诉我')
      } finally {
        await s2.bridge.close()
        await s2.root.fiber.dispose()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('RW-3 & RW-4: A/B Contrast — realtime-watch bypasses 45s cooldown and speaks multiple intermediate judgments BEFORE turn-end, then dynamic switch to ambient-low-friction absorbs intermediate events silently and speaks once on turn-end', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-rw34-'))
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (p: number, h: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root = new Context()
    const untyped = root as unknown as {
      provide(k: string): void
      set(k: string, v: unknown): void
      emit(event: string, ...args: unknown[]): void
    }
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null

    try {
      untyped.provide('sessionQuery')
      untyped.set('sessionQuery', { observeSession: async () => ({ events: [] }) })
      untyped.provide('llm')
      /* Mock DSH LLM that honestly reads naturalDirective & eventKind from evaluator prompt */
      untyped.set('llm', {
        listProviders: () => [{ id: 'mock', name: 'Mock' }],
        listModels: async () => [{ id: 'mock-eval', name: 'MockEval' }],
        stream: (req: { messages?: Array<{ role: string; content: unknown }> }) => {
          const userMsg = (req.messages || []).find((m) => m.role === 'user')
          const rawStr =
            typeof userMsg?.content === 'string'
              ? userMsg.content
              : Array.isArray(userMsg?.content)
                ? userMsg.content.map((b: { text?: string }) => b?.text || '').join('\n')
                : JSON.stringify(userMsg?.content || '')
          let reply = '{"decision":"silent-absorb","reason":"default","utterance":""}'
          try {
            const payload = JSON.parse(rawStr) as {
              cadenceMode?: string
              naturalDirective?: string
              event?: { eventKind?: string; rawAssistantText?: string }
            }
            const evKind = payload.event?.eventKind || ''
            const rawText = payload.event?.rawAssistantText || ''
            const dir = payload.naturalDirective || ''
            if (payload.cadenceMode === 'realtime-watch' && dir.includes('实时')) {
              if (evKind === 'assistant-intermediate' && rawText) {
                reply = JSON.stringify({
                  decision: 'speak-now',
                  reason: 'realtime-directive-intermediate-judgment',
                  utterance: `会话刚给出关键判断：${rawText.slice(0, 90)}`,
                })
              }
            } else if (dir.includes('不用再报') || payload.cadenceMode === 'ambient-low-friction') {
              if (evKind === 'turn-end') {
                reply = JSON.stringify({
                  decision: 'speak-now',
                  reason: 'final-summary-on-turn-end',
                  utterance: '后台检索全部做完了，简短总结：相关方案与权限边界已核查清楚。',
                })
              } else {
                reply = JSON.stringify({
                  decision: 'silent-absorb',
                  reason: 'user-requested-silent-until-done',
                  utterance: '',
                })
              }
            }
          } catch {}
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'text-delta', text: reply }
            },
          }
        },
      })

      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        watchPolicyPath: join(tmpDir, 'watch-policies.json'),
        initialSettings: { proactiveCooldownMs: 45000, ttsEnabled: true },
        realtimeSpacingMs: 50,
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Subscribe to SSE proactive_speech stream */
      const spokenEvents: Array<Record<string, unknown>> = []
      const sseAc = new AbortController()
      const ssePromise = fetch(`${base}/api/events`, { signal: sseAc.signal })
        .then(async (res) => {
          const reader = res.body!.getReader()
          const dec = new TextDecoder()
          let buf = ''
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            const blks = buf.split(/\r?\n\r?\n/)
            buf = blks.pop() || ''
            for (const blk of blks) {
              if (blk.includes('event: proactive_speech')) {
                const line = blk.split(/\r?\n/).find((l) => l.startsWith('data:'))
                if (line) spokenEvents.push(JSON.parse(line.slice(5).trim()) as Record<string, unknown>)
              }
            }
          }
        })
        .catch(() => {})
      await new Promise((r) => setTimeout(r, 80))

      /* === CONTRAST A: Enable realtime-watch with open naturalDirective === */
      await fetch(`${base}/api/watch-policies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetSessionId: 'sess-ab-1',
          sessionTitle: '杂务',
          cadenceMode: 'realtime-watch',
          naturalDirective: '关键判断、搜索结论、下一步打算这类中间句子都要实时告诉我，不要等最后总结',
        }),
      })

      const tBeforeTurnEnd = Date.now()
      /* Emit 2 consecutive intermediate judgments within 150ms (MUST NOT be swallowed by 45s proactiveCooldownMs!) */
      untyped.emit(
        'session/event',
        { id: 'sess-ab-1', header: { cwd: tmpDir } },
        {
          seq: 1,
          type: 'assistant/message',
          time: tBeforeTurnEnd,
          data: {
            message: {
              content: [
                { type: 'text', text: 'libp2p 方向的仓库数为 0，这是一个决定性的负面证据。再验证一个更宽松的组合检索。' },
                { type: 'tool-call', id: 'c1', name: 'mcp__playwright__browser_navigate', arguments: '{}' },
              ],
            },
          },
        },
      )
      await new Promise((r) => setTimeout(r, 220))
      untyped.emit(
        'session/event',
        { id: 'sess-ab-1', header: { cwd: tmpDir } },
        {
          seq: 2,
          type: 'assistant/message',
          time: Date.now(),
          data: {
            message: {
              content: [
                { type: 'text', text: '宽松检索命中 2 个候选项目，但均无持续维护，准备继续核查官方 API 文档。' },
                { type: 'tool-call', id: 'c2', name: 'mcp__playwright__browser_click', arguments: '{}' },
              ],
            },
          },
        },
      )
      await new Promise((r) => setTimeout(r, 350))

      /* Verify BOTH intermediate judgments were proactively spoken BEFORE turn/end! */
      expect(spokenEvents.length).toBeGreaterThanOrEqual(2)
      expect(String(spokenEvents[0]?.text || '')).toContain('决定性的负面证据')
      expect(String(spokenEvents[1]?.text || '')).toContain('宽松检索命中 2 个候选项目')

      /* === CONTRAST B: Dynamically switch policy to silent-until-done === */
      const countBeforeB = spokenEvents.length
      await fetch(`${base}/api/watch-policies`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetSessionId: 'sess-ab-1',
          sessionTitle: '杂务',
          cadenceMode: 'ambient-low-friction',
          naturalDirective: '好了，后面中间过程不用再报了，等全部做完再给我一个简短总结就行',
        }),
      })

      /* Emit another intermediate judgment — must reach evaluator and decide silent-absorb (0 new speech!) */
      untyped.emit(
        'session/event',
        { id: 'sess-ab-1', header: { cwd: tmpDir } },
        {
          seq: 3,
          type: 'assistant/message',
          time: Date.now(),
          data: {
            message: {
              content: [
                { type: 'text', text: '第三步中间验证显示 Android MediaProjection 仍需用户显式授权。' },
                { type: 'tool-call', id: 'c3', name: 'mcp__playwright__browser_snapshot', arguments: '{}' },
              ],
            },
          },
        },
      )
      await new Promise((r) => setTimeout(r, 260))
      expect(spokenEvents.length).toBe(countBeforeB)

      /* Now emit turn/end — MUST trigger ONE final summary proactive_speech! */
      untyped.emit(
        'session/event',
        { id: 'sess-ab-1', header: { cwd: tmpDir } },
        { seq: 4, type: 'turn/end', time: Date.now(), data: { turn: 1, reason: 'completed' } },
      )
      await new Promise((r) => setTimeout(r, 320))
      expect(spokenEvents.length).toBe(countBeforeB + 1)
      expect(String(spokenEvents[spokenEvents.length - 1]?.text || '')).toContain('总结')

      /* Inspect /api/proactive/events to confirm silent-absorb decision was recorded for seq=3 */
      const logRes = (await (await fetch(`${base}/api/proactive/events`)).json()) as {
        ok: boolean
        cognitiveEvents: Array<{ sessionId?: string; eventKind?: string; action?: string; seq?: number }>
      }
      expect(logRes.ok).toBe(true)
      expect(
        logRes.cognitiveEvents.some(
          (e) => e.sessionId === 'sess-ab-1' && e.eventKind === 'assistant-intermediate' && e.action === 'silent-absorb',
        ),
      ).toBe(true)

      sseAc.abort()
      await ssePromise
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
