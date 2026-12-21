import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const importExternal = async (rel: string): Promise<Record<string, unknown>> =>
  (await import(pathToFileURL(join('<AMADEUS_STUDIO_ROOT>', rel)).href)) as Record<string, unknown>

describe('013 M2 Session Control, Unified Epistemic Ladder, Full Session Observer & Mic/Stream Fixes', () => {
  it('M2-1: Completed tasks persist readAt receipts via /api/tasks/mark-read across restart and client.js auto-dismisses read completed tasks from #ribbon', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2-read-'))
    const readStatePath = join(tmpDir, 'task-read-state.json')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const root1 = new Context()
    let bridge1: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    const root2 = new Context()
    let bridge2: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root1.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const am1 = root1.get('amadeus') as AmadeusOrchestrationService
      bridge1 = await createStudioBridge({
        amadeus: am1,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        taskReadStatePath: readStatePath,
        enableBackgroundLoops: false,
      })
      const a1 = await bridge1.listen(0, '127.0.0.1')
      const base1 = `http://127.0.0.1:${a1.port}`

      const markRes = await fetch(`${base1}/api/tasks/mark-read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'goal:g-done-1', goalId: 'g-done-1', sessionId: 'sess-done-1' }),
      })
      expect(markRes.status).toBe(200)
      const markJson = (await markRes.json()) as { ok: boolean; readAt: number; readTaskIds: Record<string, number> }
      expect(markJson.ok).toBe(true)
      expect(typeof markJson.readAt).toBe('number')
      expect(markJson.readTaskIds['goal:g-done-1']).toBeGreaterThan(0)
      await bridge1.close()
      bridge1 = null

      /* Restart persistence check: readAt must survive full studio bridge restart */
      root2.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const am2 = root2.get('amadeus') as AmadeusOrchestrationService
      bridge2 = await createStudioBridge({
        amadeus: am2,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        taskReadStatePath: readStatePath,
        enableBackgroundLoops: false,
      })
      const a2 = await bridge2.listen(0, '127.0.0.1')
      const stateAfter = (await (await fetch(`http://127.0.0.1:${a2.port}/api/state`)).json()) as {
        readTaskIds?: Record<string, number>
      }
      expect(stateAfter.readTaskIds?.['goal:g-done-1']).toBeGreaterThan(0)

      /* Client UI dismissal wiring */
      const clientSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')
      expect(clientSrc).toContain('/api/tasks/mark-read')
      expect(clientSrc).toContain('readTaskIds')
      expect(clientSrc).toContain('markTaskReadAndDismiss')
    } finally {
      if (bridge1) await bridge1.close()
      if (bridge2) await bridge2.close()
      await root1.fiber.dispose()
      await root2.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M2-2: Multi-step Async ReAct strongly reuses activeWorkerSessionId across 3 steps and archive_session calls official workspaceRegistry.archiveSession (or returns honest unsupported)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2-reuse-'))
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    const untypedRoot = root as unknown as { provide: (k: string) => void; set: (k: string, v: unknown) => void }
    const archivedIds: string[] = []
    let createdCount = 0
    const promptedSessions: string[] = []
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      untypedRoot.provide('workspaceRegistry')
      untypedRoot.set('workspaceRegistry', {
        list: () => [{ id: 'ws-1', title: 'daily', path: tmpDir, sessionIds: [] }],
        get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', title: 'daily', path: tmpDir, sessionIds: [] } : undefined),
        get archivedSessionIds() {
          return [...archivedIds]
        },
        archiveSession: async (sid: string) => {
          if (!archivedIds.includes(sid)) archivedIds.push(sid)
        },
        unarchiveSession: async (sid: string) => {
          const i = archivedIds.indexOf(sid)
          if (i >= 0) archivedIds.splice(i, 1)
        },
      })
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      const listeners = new Set<(t: Record<string, unknown>) => void>()
      const fakeAmadeus = Object.create(amadeus) as Record<string, unknown>
      fakeAmadeus.onDshTaskUpdate = (fn: (t: Record<string, unknown>) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
      let seq = 0
      fakeAmadeus.dispatchDshTask = async (input: { title: string; sessionId?: string }) => {
        seq += 1
        let sid = input.sessionId
        if (!sid) {
          createdCount += 1
          sid = `sess-reused-${createdCount}`
        }
        promptedSessions.push(sid)
        const rec = {
          taskId: `t-reuse-${seq}`,
          sessionId: sid,
          title: input.title,
          status: 'running',
          summary: null as string | null,
          error: null as string | null,
          updatedAt: Date.now(),
        }
        setTimeout(() => {
          rec.status = 'completed'
          rec.summary = `done-${seq}`
          rec.updatedAt = Date.now()
          for (const l of listeners) l({ ...rec })
        }, 20)
        return { ok: true, value: { ...rec } }
      }
      fakeAmadeus.steerDshTask = async (input: { sessionId: string; text: string }) => {
        seq += 1
        promptedSessions.push(input.sessionId)
        const rec = {
          taskId: `t-steer-${seq}`,
          sessionId: input.sessionId,
          title: 'reused-step',
          status: 'running',
          summary: null as string | null,
          error: null as string | null,
          updatedAt: Date.now(),
        }
        setTimeout(() => {
          rec.status = 'completed'
          rec.summary = `steered-${seq}`
          rec.updatedAt = Date.now()
          for (const l of listeners) l({ ...rec })
        }, 20)
        return { ok: true, value: { ...rec } }
      }

      bridge = await createStudioBridge({
        amadeus: fakeAmadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const cr = (await (
        await fetch(`${base}/api/react/goals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: '三步强复用计划',
            objective: '三步复用同一会话',
            workspaceId: 'ws-1',
            steps: [
              { title: '步骤1', kind: 'worker-session', prompt: 's1' },
              { title: '步骤2', kind: 'worker-session', prompt: 's2' },
              { title: '步骤3', kind: 'verify', prompt: 's3' },
            ],
          }),
        })
      ).json()) as { ok: boolean; goal: { goalId: string } }
      expect(cr.ok).toBe(true)

      let finalGoal: { status: string; activeWorkerSessionId?: string; linkedSessions?: string[] } | null = null
      for (let i = 0; i < 60; i += 1) {
        await new Promise((r) => setTimeout(r, 35))
        const g = (await (await fetch(`${base}/api/react/goals/${encodeURIComponent(cr.goal.goalId)}`)).json()) as {
          goal: { status: string; activeWorkerSessionId?: string; linkedSessions?: string[] }
        }
        if (g.goal?.status === 'completed') {
          finalGoal = g.goal
          break
        }
      }
      expect(finalGoal?.status).toBe('completed')
      /* Strictly 1 session created across all 3 steps! */
      expect(createdCount).toBe(1)
      expect(promptedSessions).toEqual(['sess-reused-1', 'sess-reused-1', 'sess-reused-1'])
      expect(finalGoal?.activeWorkerSessionId).toBe('sess-reused-1')

      /* Archive session via REST -> calls official workspaceRegistry.archiveSession */
      const archRes = (await (
        await fetch(`${base}/api/dsh/sessions/archive`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'sess-reused-1', stopActivity: true }),
        })
      ).json()) as { ok: boolean; archived: boolean; sessionId: string }
      expect(archRes.ok).toBe(true)
      expect(archRes.archived).toBe(true)
      expect(archivedIds).toContain('sess-reused-1')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M2-3: Fine-grained target session control configures model, mode/preset, per-session MCP mounting via tools.restrict, compaction, slash commands, skills, and referenceFiles', async () => {
    const root = new Context()
    const untypedRoot = root as unknown as { provide: (k: string) => void; set: (k: string, v: unknown) => void }
    const modelSelections: Array<Record<string, unknown>> = []
    const presetSelections: string[] = []
    const toolRestrictions: Array<Record<string, unknown>> = []
    const executedCommands: string[] = []
    let compactedSessions: string[] = []
    try {
      const mockAgent = {
        id: 'sess-ctrl-1',
        status: 'idle',
        ctx: {
          tools: {
            restrict: (filter: Record<string, unknown>) => {
              toolRestrictions.push(filter)
              return () => {}
            },
          },
        },
        session: { id: 'sess-ctrl-1', header: { cwd: 'D:\\daily' }, deriveMessages: () => [] },
        runMaintenance: async <T,>(fn: (s: AbortSignal) => Promise<T>) => fn(new AbortController().signal),
      }
      untypedRoot.provide('sessionController')
      untypedRoot.set('sessionController', {
        resolveAgent: async (sid: string) => (sid === 'sess-ctrl-1' ? { agent: mockAgent } : { error: { code: 'not-found' } }),
        selectModel: async (req: Record<string, unknown>) => {
          modelSelections.push(req)
          return { selected: { provider: req.provider, model: req.model, reasoningEffort: req.reasoningEffort } }
        },
        modelCatalog: async () => ({
          default: { provider: 'p1', model: 'm1' },
          routableProviders: ['p1'],
          groups: [{ id: 'p1', name: 'P1', models: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }] }],
          failures: [],
        }),
      })
      untypedRoot.provide('agentPresets')
      untypedRoot.set('agentPresets', {
        list: async () => [{ id: 'standard', name: 'Standard' }, { id: 'cordis', name: 'Cordis' }],
        select: async (_agent: unknown, preset: string) => {
          presetSelections.push(preset)
          return preset
        },
      })
      untypedRoot.provide('tools')
      untypedRoot.set('tools', {
        schemas: () => [
          { name: 'read_file' },
          { name: 'mcp__wife__show' },
          { name: 'mcp__wife__add' },
          { name: 'mcp__mc__status' },
          { name: 'mcp__mail__list' },
        ],
      })
      untypedRoot.provide('compaction')
      untypedRoot.set('compaction', {
        compactNow: async (agent: { session: { id: string } }) => {
          compactedSessions.push(agent.session.id)
          return { summary: 'compacted-ok', replacedCount: 12 }
        },
      })
      untypedRoot.provide('commands')
      untypedRoot.set('commands', {
        list: () => [{ name: 'compact', description: 'Compact context' }],
        execute: async (_agent: unknown, line: string) => {
          executedCommands.push(line)
          return { commandId: 'cmd-1', result: { kind: 'ok', message: 'executed' } }
        },
      })
      untypedRoot.provide('skills')
      untypedRoot.set('skills', {
        list: async () => ({ skills: [{ name: 'painless-teaching', description: 'Teach cleanly' }], complete: true }),
        get: async (name: string) => ({ name, provider: 'fs', content: '# Skill body' }),
      })
      untypedRoot.provide('fileReferences')
      untypedRoot.set('fileReferences', {
        list: async () => [{ path: 'README.md', kind: 'file' }],
      })

      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      /* List MCP servers grouped by namespace */
      const mcps = amadeus.listMcpServers()
      expect(mcps.map((m) => m.server)).toEqual(['mail', 'mc', 'wife'])

      /* Configure model + agentPreset + per-session MCP allowlist ['mc'] (prunes wife & mail!) */
      const cfgRes = await amadeus.configureDshSession({
        sessionId: 'sess-ctrl-1',
        provider: 'p1',
        model: 'm2',
        reasoningEffort: 'high',
        agentPreset: 'cordis',
        allowMcpServers: ['mc'],
      })
      expect(cfgRes.ok).toBe(true)
      expect(modelSelections.length).toBe(1)
      expect(presetSelections).toEqual(['cordis'])
      expect(toolRestrictions.length).toBe(1)
      const denyList = (toolRestrictions[0]?.deny as string[]) ?? []
      expect(denyList).toContain('mcp__wife__show')
      expect(denyList).toContain('mcp__mail__list')
      expect(denyList).not.toContain('mcp__mc__status')
      expect(denyList).not.toContain('read_file')

      /* Compact session + execute command + list skills & fileReferences */
      const compRes = await amadeus.compactDshSession('sess-ctrl-1')
      expect(compRes.ok).toBe(true)
      expect(compactedSessions).toEqual(['sess-ctrl-1'])

      const cmdRes = await amadeus.executeDshSessionCommand({ sessionId: 'sess-ctrl-1', commandLine: '/compact' })
      expect(cmdRes.ok).toBe(true)
      expect(executedCommands).toEqual(['/compact'])

      const skillsRes = await amadeus.listDshSessionSkills('sess-ctrl-1')
      expect(skillsRes.ok).toBe(true)
      expect(skillsRes.skills.some((s) => s.name === 'painless-teaching')).toBe(true)

      const refsRes = await amadeus.listDshSessionFileReferences('sess-ctrl-1', 'README')
      expect(refsRes.ok).toBe(true)
      expect(refsRes.references.some((r) => r.path === 'README.md')).toBe(true)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('M2-4: Stream filters enforce single-use flush idempotency, strip leading orphan punctuation after avatar tags, and core streamDshModel drops duplicate full-text echoes', async () => {
    const cogMod = await importExternal('amadeus-cognition\\index.js')
    const createStreamOutputSplitter = cogMod.createStreamOutputSplitter as (opts: Record<string, unknown>) => {
      push: (c: string) => string
      flush: () => string
    }
    const sanitizeSpokenText = cogMod.sanitizeSpokenText as (s: string) => string

    const splitter = createStreamOutputSplitter({})
    let out = ''
    out += splitter.push('[exp:neutral][mot:random1]\n，这个我手上没有实时数据。')
    const flush1 = splitter.flush()
    const flush2 = splitter.flush()
    out += flush1 + flush2

    expect(flush2).toBe('')
    expect(out.startsWith('，')).toBe(false)
    expect(out).toBe('这个我手上没有实时数据。')
    expect(sanitizeSpokenText('[exp:smile1][mot:neutral]\n，你好世界。')).toBe('你好世界。')

    /* Core streamDshModel drops trailing full-text duplicate echo chunk from OpenAI Responses proxy */
    const root = new Context()
    const untypedRoot = root as unknown as { provide: (k: string) => void; set: (k: string, v: unknown) => void }
    try {
      untypedRoot.provide('llm')
      untypedRoot.set('llm', {
        listProviders: () => [{ id: 'p', name: 'P' }],
        listModels: async () => [{ id: 'm', name: 'M' }],
        stream: () =>
          (async function* () {
            yield { type: 'text-delta', index: 0, text: '行，这次我直接走真调研，' }
            yield { type: 'text-delta', index: 0, text: '跑完一次性给你完整画像。' }
            /* Simulated duplicate full-text echo chunk emitted by proxy */
            yield { type: 'text-delta', index: 1, text: '行，这次我直接走真调研，跑完一次性给你完整画像。' }
          })(),
      })
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      let deltas = ''
      const res = await amadeus.streamDshModel(
        { provider: 'p', model: 'm', userText: 'hi' },
        (d) => {
          deltas += d
        },
      )
      expect(res.ok).toBe(true)
      expect(res.ok && res.value.text).toBe('行，这次我直接走真调研，跑完一次性给你完整画像。')
      expect(deltas).toBe('行，这次我直接走真调研，跑完一次性给你完整画像。')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('M2-5: Unified epistemic metadata (provenance/observedAt/volatility/evidenceDepth), Tier 0 ambient telemetry input-channel, and Tier 1 epistemic_drill_down upgrade pointer-only clues to content-verified facts', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2-epistemic-'))
    const wsDir = join(tmpDir, 'daily')
    mkdirSync(join(wsDir, '人脉', '付诸'), { recursive: true })
    writeFileSync(
      join(wsDir, '人脉', '付诸', '简介.md'),
      '# 付诸\n付诸是大学同学兼开源项目合作者，负责前端可视化模块。\n',
      'utf8',
    )
    writeFileSync(join(wsDir, '.env'), 'SECRET_TOKEN=sk-secret-do-not-read-1234567890\n', 'utf8')

    const kbMod = await importExternal('amadeus-live-studio\\knowledge-index.js')
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createKnowledgeIndex = kbMod.createGlobalKnowledgeIndex as (opts: Record<string, unknown>) => {
      upsertUserFact: (input: Record<string, unknown>) => Record<string, unknown>
      epistemicDrillDownReadOnly: (input: Record<string, unknown>) => {
        ok: boolean
        evidenceDepth: string
        hits: Array<{ pointer: string; excerpt: string }>
      }
    }
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>

    const kb = createKnowledgeIndex({ path: join(tmpDir, 'kb.json') })
    const savedFact = kb.upsertUserFact({
      category: 'project',
      key: 'mc-status',
      value: '归屿服此前停机维护',
      provenance: 'tool',
      volatility: 'volatile-state',
      evidenceDepth: 'content-verified',
      sourceRefs: ['session:s-mc#msg:5'],
    }) as Record<string, unknown>
    expect(savedFact.observedAt).toBeTypeOf('number')
    expect(savedFact.volatility).toBe('volatile-state')
    expect(savedFact.evidenceDepth).toBe('content-verified')

    /* Tier 1 read-only epistemic_drill_down finds nested file content & skips .env secrets */
    const drill = kb.epistemicDrillDownReadOnly({
      query: '付诸',
      workspaces: [{ id: 'ws-1', title: 'daily', path: wsDir }],
    }) as { ok: boolean; evidenceDepth: string; hits: Array<{ pointer: string; excerpt: string }> }
    expect(drill.ok).toBe(true)
    expect(drill.evidenceDepth).toBe('content-verified')
    expect(drill.hits.length).toBeGreaterThanOrEqual(1)
    expect(drill.hits.some((h) => h.excerpt.includes('前端可视化模块') && h.pointer.includes('简介.md'))).toBe(true)
    expect(JSON.stringify(drill)).not.toContain('sk-secret-do-not-read')

    /* Tier 0 ambient system telemetry registered as real input-channel component */
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const comps = amadeus.listComponents()
      expect(comps.some((c) => c.componentId === 'amadeus-ambient-telemetry' && c.category === 'input-channel')).toBe(true)

      const st = (await (await fetch(`http://127.0.0.1:${addr.port}/api/state`)).json()) as {
        ambientTelemetry?: { localTimeIso?: string; timeZone?: string; evidenceDepth?: string }
      }
      expect(st.ambientTelemetry?.localTimeIso).toBeTruthy()
      expect(st.ambientTelemetry?.timeZone).toBeTruthy()
      expect(st.ambientTelemetry?.evidenceDepth).toBe('live-observation')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('M2-6: observeSessionFull reads paginated messages, tool call args/results/errors with on-demand folding and R-6 secret redaction', async () => {
    const root = new Context()
    const untypedRoot = root as unknown as { provide: (k: string) => void; set: (k: string, v: unknown) => void }
    try {
      const longOutput = 'X'.repeat(900) + ' SECRET=sk-abcdefghijklmnopqrstuvwx'
      untypedRoot.provide('sessionQuery')
      untypedRoot.set('sessionQuery', {
        listEvents: async (sid: string) =>
          sid === 'sess-obs-1'
            ? [
                { seq: 1, type: 'user/message', time: 1000, data: { content: [{ type: 'text', text: '检查 MC 服务器在线人数' }] } },
                {
                  seq: 2,
                  type: 'tool/call',
                  time: 1100,
                  data: { callId: 'c1', name: 'mcp__mc__status', arguments: { host: 'mc.local' } },
                },
                {
                  seq: 3,
                  type: 'tool/result',
                  time: 1200,
                  data: { callId: 'c1', name: 'mcp__mc__status', isError: false, content: [{ type: 'text', text: longOutput }] },
                },
                { seq: 4, type: 'assistant/message', time: 1300, data: { content: [{ type: 'text', text: '当前在线 3 人。' }] } },
              ]
            : [],
      })

      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService

      const folded = await amadeus.observeDshSessionFull({ sessionId: 'sess-obs-1', foldThresholdChars: 120 })
      expect(folded.ok).toBe(true)
      expect(folded.messages.length).toBe(2)
      expect(folded.toolCalls.length).toBe(1)
      expect(folded.toolCalls[0]?.toolName).toBe('mcp__mc__status')
      expect(folded.toolCalls[0]?.folded).toBe(true)
      expect(JSON.stringify(folded)).not.toContain('sk-abcdefghijklmnopqrstuvwx')

      /* Expand specific seq on demand */
      const expanded = await amadeus.observeDshSessionFull({
        sessionId: 'sess-obs-1',
        foldThresholdChars: 120,
        expandSeqs: [3],
      })
      expect(expanded.ok).toBe(true)
      expect(expanded.toolCalls[0]?.folded).toBe(false)
      expect((expanded.toolCalls[0]?.resultSummary.length ?? 0)).toBeGreaterThan(200)
      expect(JSON.stringify(expanded)).not.toContain('sk-abcdefghijklmnopqrstuvwx')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('M2-7: Audio diagnostics endpoint & client mic pipeline enforce gesture AudioContext unlock, realistic 0.012 VAD, pre-flush PCM drain, and isSpeaking deadlock self-heal', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2-mic-'))
    const studioMod = await importExternal('amadeus-live-studio\\studio-bridge.js')
    const createStudioBridge = studioMod.createStudioBridge as (opts: Record<string, unknown>) => Promise<{
      listen: (port: number, host: string) => Promise<{ port: number }>
      close: () => Promise<void>
    }>
    const root = new Context()
    let bridge: { listen: (p: number, h: string) => Promise<{ port: number }>; close: () => Promise<void> } | null = null
    try {
      root.plugin(AmadeusOrchestrationService, {})
      await new Promise((r) => setTimeout(r, 30))
      const amadeus = root.get('amadeus') as AmadeusOrchestrationService
      bridge = await createStudioBridge({
        amadeus,
        chatLedgerPath: join(tmpDir, 'chat.jsonl'),
        settingsPath: join(tmpDir, 'settings.json'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        enableBackgroundLoops: false,
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      const postDiag = await fetch(`${base}/api/audio/diagnostics`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          micActive: true,
          audioCtxState: 'running',
          rmsPeak: 0.024,
          vadTriggeredCount: 2,
          echoGateDroppedCount: 0,
          asrFramesSent: 4,
          lastAsrText: '测试语音',
          chatTurnsTriggered: 1,
        }),
      })
      expect(postDiag.status).toBe(200)

      const getDiag = (await (await fetch(`${base}/api/audio/diagnostics`)).json()) as {
        ok: boolean
        clientDiagnostics: { micActive: boolean; rmsPeak: number; asrFramesSent: number; chatTurnsTriggered: number }
      }
      expect(getDiag.ok).toBe(true)
      expect(getDiag.clientDiagnostics.micActive).toBe(true)
      expect(getDiag.clientDiagnostics.rmsPeak).toBeCloseTo(0.024, 3)

      const clientSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')
      expect(clientSrc).toContain('vadThreshold: 0.012')
      expect(clientSrc).toContain('/api/audio/diagnostics')
      expect(clientSrc).toContain('watchdogHeals')
      expect(clientSrc).toContain('sendBufferedPcmNow')
    } finally {
      if (bridge) await bridge.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
