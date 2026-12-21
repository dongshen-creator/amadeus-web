/* M1.5-R3 Behavioral Test Suite (RED -> GREEN):
 * R3-A: Deterministic cross-session DSH permission preset lattice (reuse=min(Amadeus, oldSession), new=newSession, launch-time snapshot, R-5/R-6 invariants)
 * R3-B: Native DSH 'approval/request' waterfall binding (zero interference on unrelated sessions, non-blocking above-chat resolution, honest unsupported)
 * R3-C: Persistent defaultWorkspaceId / allowedWorkspaceIds / amadeusPermissionPreset via configEditor + /api/dsh/permissions
 * R3-D: Reactive @deepseek-ai/dsh-timeline SnapshotStore bridge (/api/dsh/timeline) + client.js UI contract (no top-bar amber highlight, above-chat approval bar, auto-layout #ribbon, clean conversation drawer)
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

async function importBundle(bundleName: string): Promise<ExternalPluginModule> {
  const fullPath = join('<AMADEUS_STUDIO_ROOT>', bundleName, 'index.js')
  return (await import(pathToFileURL(fullPath).href)) as ExternalPluginModule
}

interface MockPresetSpec {
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
  approval: 'ask' | 'never'
  name: string
  description: string
}

const MOCK_PRESETS: Record<string, MockPresetSpec> = {
  'read-only': {
    sandbox: 'read-only',
    approval: 'ask',
    name: 'read-only',
    description: 'Read-only access; writes require approval.',
  },
  'workspace-write': {
    sandbox: 'workspace-write',
    approval: 'ask',
    name: 'workspace-write',
    description: 'Write inside workspace; wider retries require approval.',
  },
  auto: {
    sandbox: 'workspace-write',
    approval: 'never',
    name: 'auto',
    description: 'Auto review governed execution.',
  },
  'danger-full-access': {
    sandbox: 'danger-full-access',
    approval: 'never',
    name: 'danger-full-access',
    description: 'Full file access without approval prompts.',
  },
}

function createMockPermissionHost(sessionPresets: Map<string, string>, defaultPreset = 'workspace-write') {
  const switchCalls: Array<{ sessionId: string; preset: string }> = []
  return {
    switchCalls,
    permissionPresets: {
      get defaultPreset() {
        return defaultPreset
      },
      catalog() {
        const opts = Object.entries(MOCK_PRESETS).map(([value, spec]) => ({
          value,
          name: spec.name,
          description: spec.description,
        }))
        return { options: opts, defaultOptions: opts.filter((o) => o.value !== 'auto'), defaultPreset }
      },
      resolve(name: string) {
        const spec = MOCK_PRESETS[name]
        if (!spec) throw new Error(`unknown preset ${name}`)
        return spec
      },
      current(session: { id?: string }) {
        return sessionPresets.get(String(session?.id || '')) ?? defaultPreset
      },
      setPreset(req: { sessionId: string; preset: string }) {
        if (!MOCK_PRESETS[req.preset]) throw new Error(`unknown preset ${req.preset}`)
        sessionPresets.set(req.sessionId, req.preset)
        switchCalls.push(req)
        return { currentValue: req.preset }
      },
    },
    approval: {
      config: { policy: 'ask' as const },
      effectivePolicy(session: { id?: string }) {
        const p = sessionPresets.get(String(session?.id || '')) ?? defaultPreset
        return MOCK_PRESETS[p]?.approval ?? 'ask'
      },
    },
  }
}

describe('M1.5-R3: DSH Native Permission Lattice, Approval Bar & Timeline Bridge', () => {
  it('R3-A: cross-session permission guard computes min(Amadeus, oldSession) on reuse, honors newSession on create, snapshots at launch, and keeps R-5/R-6 invariants', async () => {
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      const sessionPresets = new Map<string, string>([
        ['sess-old-ww', 'workspace-write'],
        ['sess-old-full', 'danger-full-access'],
        ['sess-new-full', 'danger-full-access'],
      ])
      const mockPerm = createMockPermissionHost(sessionPresets, 'danger-full-access')
      const gates = new Map<string, () => void>()
      const liveSessions = new Map<string, { id: string }>()
      for (const sid of sessionPresets.keys()) liveSessions.set(sid, { id: sid })

      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', mockPerm.permissionPresets)
      untyped.provide('approval')
      untyped.set('approval', mockPerm.approval)
      untyped.provide('sessions')
      untyped.set('sessions', {
        get: (id: string) => liveSessions.get(id),
        binding: (id: string) => (liveSessions.has(id) ? { session: liveSessions.get(id) } : undefined),
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: 'sess-new-full' }),
        rename: async () => ({}),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            status: 'running',
            session: {
              id: sid,
              deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }],
            },
            whenIdle: () =>
              new Promise<void>((resolve) => {
                gates.set(sid, resolve)
              }),
            cancel: () => {
              gates.get(sid)?.()
            },
          },
        }),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })

      const amadeus = root.amadeus as unknown as {
        getPermissionCatalog: () => { supported: boolean; defaultPreset: string; amadeusPreset: string; options: Array<{ value: string }> }
        setAmadeusPermissionPreset: (preset: string) => { ok: boolean; amadeusPreset?: string }
        resolveEffectiveCrossSessionPermission: (input: {
          isNewSession: boolean
          amadeusPreset?: string
          amadeusKnobs?: { sandbox: string; approval: string }
          sessionId?: string
          sessionPreset?: string
          sessionKnobs?: { sandbox: string; approval: string }
        }) => {
          effectivePreset: string
          effectiveSandbox: string
          effectiveApproval: string
          winningSource: string
          fullyUnrestricted: boolean
        }
        dispatchDshTask: (req: Record<string, unknown>) => Promise<{ ok: boolean; task?: Record<string, unknown> }>
        listDshTasks: () => Array<Record<string, unknown>>
        cancelDshTask: (taskId: string) => { ok: boolean }
      }

      /* 1. Dynamic DSH catalog directly reused */
      const cat = amadeus.getPermissionCatalog()
      expect(cat.supported).toBe(true)
      expect(cat.options.map((o) => o.value)).toContain('workspace-write')
      expect(cat.options.map((o) => o.value)).toContain('danger-full-access')

      /* 2. Reuse old session: Amadeus >= oldSession -> follow oldSession */
      const r1 = amadeus.resolveEffectiveCrossSessionPermission({
        isNewSession: false,
        amadeusPreset: 'danger-full-access',
        sessionId: 'sess-old-ww',
      })
      expect(r1.effectivePreset).toBe('workspace-write')
      expect(r1.effectiveSandbox).toBe('workspace-write')
      expect(r1.effectiveApproval).toBe('ask')
      expect(r1.winningSource).toBe('session')
      expect(r1.fullyUnrestricted).toBe(false)

      /* 3. Reuse old session: Amadeus < oldSession -> follow Amadeus (never escalate) */
      const r2 = amadeus.resolveEffectiveCrossSessionPermission({
        isNewSession: false,
        amadeusPreset: 'read-only',
        sessionId: 'sess-old-full',
      })
      expect(r2.effectivePreset).toBe('read-only')
      expect(r2.effectiveSandbox).toBe('read-only')
      expect(r2.winningSource).toBe('amadeus')
      expect(r2.fullyUnrestricted).toBe(false)

      /* 4. Reuse old session: both danger-full-access -> fullyUnrestricted (no redundant popup) */
      const r3 = amadeus.resolveEffectiveCrossSessionPermission({
        isNewSession: false,
        amadeusPreset: 'danger-full-access',
        sessionId: 'sess-old-full',
      })
      expect(r3.effectivePreset).toBe('danger-full-access')
      expect(r3.effectiveSandbox).toBe('danger-full-access')
      expect(r3.effectiveApproval).toBe('never')
      expect(r3.fullyUnrestricted).toBe(true)

      /* 5. Custom multi-dimensional intersection: stricter side on each axis */
      const r4 = amadeus.resolveEffectiveCrossSessionPermission({
        isNewSession: false,
        amadeusPreset: 'custom',
        amadeusKnobs: { sandbox: 'workspace-write', approval: 'never' },
        sessionPreset: 'custom',
        sessionKnobs: { sandbox: 'danger-full-access', approval: 'ask' },
      })
      expect(r4.effectiveSandbox).toBe('workspace-write')
      expect(r4.effectiveApproval).toBe('ask')
      expect(r4.winningSource).toBe('intersection')
      expect(r4.fullyUnrestricted).toBe(false)

      /* 6. Creating a NEW session: strictly follows new session's own preset */
      const r5 = amadeus.resolveEffectiveCrossSessionPermission({
        isNewSession: true,
        amadeusPreset: 'read-only',
        sessionId: 'sess-new-full',
      })
      expect(r5.effectivePreset).toBe('danger-full-access')
      expect(r5.winningSource).toBe('new-session')
      expect(r5.fullyUnrestricted).toBe(true)

      /* 7. Launch-time snapshot: switching Amadeus preset mid-flight MUST NOT mutate running task's captured tier */
      expect(amadeus.setAmadeusPermissionPreset('workspace-write').ok).toBe(true)
      const disp = await amadeus.dispatchDshTask({
        sessionId: 'sess-old-full',
        title: '老会话降档快照测试',
        prompt: '运行任务',
      }) as { ok: boolean; value?: Record<string, unknown> }
      expect(disp.ok).toBe(true)
      const snapAtLaunch = disp.value?.permissionSnapshot as Record<string, unknown>
      expect(snapAtLaunch?.effectivePreset).toBe('workspace-write')
      expect(snapAtLaunch?.winningSource).toBe('amadeus')

      expect(amadeus.setAmadeusPermissionPreset('danger-full-access').ok).toBe(true)
      const runningTask = amadeus.listDshTasks().find((t) => t.taskId === disp.value?.taskId)
      expect((runningTask?.permissionSnapshot as Record<string, unknown>)?.effectivePreset).toBe('workspace-write')

      /* 8. R-5 invariant: emergency cancel ALWAYS works regardless of preset */
      expect(amadeus.cancelDshTask(String(disp.value?.taskId)).ok).toBe(true)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('R3-B: native DSH approval/request waterfall binds only Amadeus-managed sessions, supports non-blocking approve/deny via API, and returns honest unsupported when host lacks presets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r3-approval-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      const sessionPresets = new Map<string, string>([['sess-managed-1', 'workspace-write']])
      const mockPerm = createMockPermissionHost(sessionPresets, 'workspace-write')
      const gates = new Map<string, () => void>()

      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', mockPerm.permissionPresets)
      untyped.provide('approval')
      untyped.set('approval', mockPerm.approval)
      untyped.provide('sessions')
      untyped.set('sessions', {
        get: (id: string) => ({ id }),
        binding: (id: string) => ({ session: { id } }),
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: 'sess-managed-1' }),
        rename: async () => ({}),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            status: 'running',
            session: { id: sid, deriveMessages: () => [] },
            whenIdle: () =>
              new Promise<void>((resolve) => {
                gates.set(sid, resolve)
              }),
            cancel: () => {
              gates.get(sid)?.()
            },
          },
        }),
      })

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

      /* 1. Unrelated user session approval/request MUST pass through untouched ('unavailable') */
      const unrelatedOutcome = await (root as unknown as { waterfall: (...a: unknown[]) => Promise<string> }).waterfall(
        'approval/request',
        {
          agent: { id: 'sess-unrelated-user', session: { id: 'sess-unrelated-user' } },
          toolName: 'bash',
          callId: 'call-unrelated-1',
          reason: 'Run git status',
        },
        () => Promise.resolve('unavailable'),
      )
      expect(unrelatedOutcome).toBe('unavailable')

      /* 2. Dispatch an Amadeus-managed session and trigger a real DSH approval/request */
      await root.amadeus.dispatchDshTask({
        title: '受管审批测试会话',
        prompt: '写入目标目录',
      })
      const pendingPromise = (root as unknown as { waterfall: (...a: unknown[]) => Promise<string> }).waterfall(
        'approval/request',
        {
          agent: { id: 'sess-managed-1', session: { id: 'sess-managed-1' } },
          toolName: 'bash',
          callId: 'call-managed-1',
          reason: '执行系统外路径写入',
        },
        () => Promise.resolve('unavailable'),
      )

      await new Promise((r) => setTimeout(r, 40))
      const listRes = (await (await fetch(`${base}/api/dsh/approvals`)).json()) as {
        ok: boolean
        approvals: Array<Record<string, unknown>>
      }
      expect(listRes.ok).toBe(true)
      expect(listRes.approvals.length).toBe(1)
      const item = listRes.approvals[0]!
      expect(item.sessionId).toBe('sess-managed-1')
      expect(item.toolName).toBe('bash')
      expect(item.effectivePreset).toBe('workspace-write')

      /* 3. Foreground API stays completely non-blocking while approval waits */
      const stateRes = await fetch(`${base}/api/state`)
      expect(stateRes.ok).toBe(true)

      /* 4. Approve via API -> resolves real DSH approval/request waterfall to 'allowed-once' (DSH ApprovalOutcome contract, Spec 017 D17-1) */
      const resolveRes = (await (
        await fetch(`${base}/api/dsh/approvals/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approvalId: item.approvalId, decision: 'approve' }),
        })
      ).json()) as { ok: boolean; outcome: string }
      expect(resolveRes.ok).toBe(true)
      expect(resolveRes.outcome).toBe('allowed-once')
      expect(await pendingPromise).toBe('allowed-once')

      /* 5. Deny flow -> settles waterfall to 'rejected' */
      const denyPromise = (root as unknown as { waterfall: (...a: unknown[]) => Promise<string> }).waterfall(
        'approval/request',
        {
          agent: { id: 'sess-managed-1', session: { id: 'sess-managed-1' } },
          toolName: 'bash',
          callId: 'call-managed-2',
          reason: '删除生产表',
        },
        () => Promise.resolve('unavailable'),
      )
      await new Promise((r) => setTimeout(r, 40))
      const list2 = (await (await fetch(`${base}/api/dsh/approvals`)).json()) as { approvals: Array<Record<string, unknown>> }
      expect(list2.approvals.length).toBe(1)
      await fetch(`${base}/api/dsh/approvals/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId: list2.approvals[0]!.approvalId, decision: 'deny' }),
      })
      expect(await denyPromise).toBe('rejected')

      gates.get('sess-managed-1')?.()
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R3-C: persists defaultWorkspaceId, allowedWorkspaceIds & amadeusPermissionPreset via configEditor + /api/dsh/permissions and restores across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r3-settings-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const settingsPath = join(dir, 'amadeus-settings.json')
    const [cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])
    const savedConfigDrafts: Array<Record<string, unknown>> = []

    const mountOnce = async (initialCfg?: Record<string, unknown>) => {
      const root = new Context()
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      const sessionPresets = new Map<string, string>([['sess-p1', 'workspace-write']])
      const mockPerm = createMockPermissionHost(sessionPresets, 'workspace-write')
      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', mockPerm.permissionPresets)
      untyped.provide('approval')
      untyped.set('approval', mockPerm.approval)
      untyped.provide('configEditor')
      untyped.set('configEditor', {
        edit: async (_id: string, fn: (draft: Record<string, unknown>) => Record<string, unknown>) => {
          const next = fn({})
          savedConfigDrafts.push(next)
          return next
        },
      })
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      await root.plugin(cognitionMod, {})
      let boundPort = 0
      await new Promise<void>((resolve, reject) => {
        void root.plugin(studioMod, {
          autoListen: true,
          host: '127.0.0.1',
          port: 0,
          chatLedgerPath: ledgerPath,
          settingsPath,
          settings: initialCfg,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      return { root, base: `http://127.0.0.1:${boundPort}`, mockPerm }
    }

    const first = await mountOnce()
    try {
      const postSettings = (await (
        await fetch(`${first.base}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            defaultWorkspaceId: 'ws-mc-server',
            allowedWorkspaceIds: ['ws-mc-server', 'ws-chores'],
            amadeusPermissionPreset: 'danger-full-access',
          }),
        })
      ).json()) as { ok: boolean; settings: Record<string, unknown> }
      expect(postSettings.ok).toBe(true)
      expect(postSettings.settings.defaultWorkspaceId).toBe('ws-mc-server')
      expect(postSettings.settings.allowedWorkspaceIds).toEqual(['ws-mc-server', 'ws-chores'])
      expect(postSettings.settings.amadeusPermissionPreset).toBe('danger-full-access')
      expect(savedConfigDrafts.length).toBeGreaterThanOrEqual(1)

      /* /api/dsh/permissions exposes real DSH catalog and supports switching live session preset */
      const permGet = (await (await fetch(`${first.base}/api/dsh/permissions`)).json()) as {
        ok: boolean
        supported: boolean
        amadeusPreset: string
        options: Array<{ value: string }>
      }
      expect(permGet.ok).toBe(true)
      expect(permGet.supported).toBe(true)
      expect(permGet.amadeusPreset).toBe('danger-full-access')
      expect(permGet.options.some((o) => o.value === 'workspace-write')).toBe(true)

      const permSwitch = (await (
        await fetch(`${first.base}/api/dsh/permissions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'session', sessionId: 'sess-p1', preset: 'danger-full-access' }),
        })
      ).json()) as { ok: boolean; currentValue: string }
      expect(permSwitch.ok).toBe(true)
      expect(permSwitch.currentValue).toBe('danger-full-access')
      expect(first.mockPerm.switchCalls).toEqual([{ sessionId: 'sess-p1', preset: 'danger-full-access' }])
    } finally {
      await first.root.fiber.dispose()
    }

    /* Restart & verify settings restored */
    const second = await mountOnce()
    try {
      const restored = (await (await fetch(`${second.base}/api/settings`)).json()) as { settings: Record<string, unknown> }
      expect(restored.settings.defaultWorkspaceId).toBe('ws-mc-server')
      expect(restored.settings.allowedWorkspaceIds).toEqual(['ws-mc-server', 'ws-chores'])
      expect(restored.settings.amadeusPermissionPreset).toBe('danger-full-access')
    } finally {
      await second.root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R3-D: binds reactive @deepseek-ai/dsh-timeline SnapshotStore (/api/dsh/timeline) and enforces client.js UI contracts (no top-bar amber warning, above-chat approval bar, auto-layout #ribbon, clean conversation drawer)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-r3-timeline-'))
    const ledgerPath = join(dir, 'chat-ledger.jsonl')
    const [cognitionMod, studioMod] = await Promise.all([
      importBundle('amadeus-cognition'),
      importBundle('amadeus-live-studio'),
    ])
    const root = new Context()
    try {
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      const subscribers = new Set<() => void>()
      let timelineView = {
        trees: [
          {
            id: 'tree-mc-1',
            title: 'MC 服务器调优计划',
            status: 'active',
            tasks: [
              { id: 't-1', parent: null, title: '安装 Chunky 插件', status: 'done', done: [1, 1], priority: 'P1', note: '已安装', details: '完整工具调用日志' },
              { id: 't-2', parent: null, title: '调整村民与苦力怕配置', status: 'active', done: [1, 2], priority: 'P0', note: '进行中', details: '修改 bukkit.yml' },
            ],
          },
        ],
        annotations: [],
        activeTreeId: 'tree-mc-1',
        reports: [],
        error: null,
      }
      const timelineStore = {
        getSnapshot: () => timelineView,
        subscribe: (cb: () => void) => {
          subscribers.add(cb)
          return () => subscribers.delete(cb)
        },
      }
      untyped.provide('sessions')
      untyped.set('sessions', {
        get: (id: string) => (id === 'sess-tl-1' ? { id } : undefined),
        binding: (id: string) =>
          id === 'sess-tl-1'
            ? {
                session: {
                  id,
                  projections: {
                    faceOf: (key: string) => (key === 'timeline' ? timelineStore : undefined),
                  },
                },
              }
            : undefined,
      })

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

      const tl1 = (await (await fetch(`${base}/api/dsh/timeline?sessionId=sess-tl-1`)).json()) as {
        ok: boolean
        supported: boolean
        trees: Array<{ id: string; title: string; tasks: Array<{ id: string; status: string }> }>
      }
      expect(tl1.ok).toBe(true)
      expect(tl1.supported).toBe(true)
      expect(tl1.trees.length).toBe(1)
      expect(tl1.trees[0]!.title).toBe('MC 服务器调优计划')
      expect(tl1.trees[0]!.tasks.length).toBe(2)

      /* Push live reactive update to SnapshotStore */
      timelineView = {
        ...timelineView,
        trees: [
          {
            ...timelineView.trees[0]!,
            tasks: [
              timelineView.trees[0]!.tasks[0]!,
              { ...timelineView.trees[0]!.tasks[1]!, status: 'done', done: [2, 2], note: '全部完成' },
            ],
          },
        ],
      }
      for (const cb of subscribers) cb()

      const tl2 = (await (await fetch(`${base}/api/dsh/timeline?sessionId=sess-tl-1`)).json()) as {
        trees: Array<{ tasks: Array<{ status: string }> }>
      }
      expect(tl2.trees[0]!.tasks[1]!.status).toBe('done')

      /* Client UI architectural contract assertions */
      const clientSrc = readFileSync('<AMADEUS_STUDIO_DIR>\\client.js', 'utf8')
      /* 1. No amber warning highlight pill/banner in #amaTop */
      expect(clientSrc).not.toContain('border-color:color-mix(in srgb,var(--ama-warn)')
      expect(clientSrc).toContain('ama-perm-select')
      /* 2. Approval bar sits directly above conversation/input area with 允许 / 修改参数 / 拒绝 & collapsible args */
      expect(clientSrc).toContain('ama-approval-bar')
      expect(clientSrc).toContain('修改参数')
      expect(clientSrc).toContain('/api/dsh/approvals/resolve')
      /* 3. #ribbon auto-layout (no horizontal scrollbar) + overflow popover + timeline inspection drawer */
      expect(clientSrc).not.toMatch(/#ribbon\{[^}]*overflow-x\s*:\s*auto/)
      expect(clientSrc).toContain('/api/dsh/timeline')
      expect(clientSrc).toContain('ama-ribbon-overflow')
      /* 4. Clean persistent conversation drawer replaces crude "最近对话留档" card list */
      expect(clientSrc).not.toContain('最近对话留档')
      expect(clientSrc).toContain('defaultWorkspaceId')
      expect(clientSrc).toContain('allowedWorkspaceIds')
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
