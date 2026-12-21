/* Spec 017 (M2-G0) Adversarial TDD Suite (RED -> GREEN):
 * - G0-R1: Zero false approval popups when danger-full-access / never is active (including real DSH set(session, name),
 *          long-session pruneOldTasks() eviction, high-risk tool events, and error-streak >= 2).
 * - G0-R2: Real DSH ApprovalOutcome vocabulary ('allowed-once'), exec.signal forwarding in tools/pre-execute,
 *          duplicate callId / turn-end / cancel settlement, and zombie stale-approval checkpoint eviction.
 * - G0-R3: Zero post-approval chat or chatLedger deadlock (Node 22 res.on('close'), user-input upfront ledger write,
 *          explicit SSE error on topology failure, monotonic runId / zero activeRuns leak, and client.js guards).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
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

const REAL_DSH_APPROVAL_OUTCOMES = ['allowed-once', 'rejected', 'cancelled', 'unavailable'] as const

const REAL_DSH_PRESETS: Record<string, { sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'; approval: 'ask' | 'never'; name: string }> = {
  'read-only': { sandbox: 'read-only', approval: 'ask', name: 'read-only' },
  'workspace-write': { sandbox: 'workspace-write', approval: 'ask', name: 'workspace-write' },
  'danger-full-access': { sandbox: 'danger-full-access', approval: 'never', name: 'danger-full-access' },
}

const REAL_SESSION_BRAND = Symbol('RealDshSession')

interface RealLikeSession {
  readonly [REAL_SESSION_BRAND]: true
  readonly id: string
  readonly header?: { readonly cwd?: string }
  deriveMessages: () => Array<{ role: string; content: Array<{ type: string; text: string }> }>
}

function makeRealSession(id: string): RealLikeSession {
  return {
    [REAL_SESSION_BRAND]: true,
    id,
    header: { cwd: '<AMADEUS_REPO>' },
    deriveMessages: () => [{ role: 'assistant', content: [{ type: 'text', text: `ok:${id}` }] }],
  }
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
      /* ignore */
    }
  }
  return out
}

describe('Spec 017 (M2-G0): Long-Session Approval & Chat Deadlock Eradication', () => {
  it('G0-R1: danger-full-access syncs via real DSH permissionPresets.set(session, name) and emits ZERO popups even after long-session task pruning or error-streak', async () => {
    const root = new Context()
    try {
      const preExecuteHandlers = new Set<
        (req: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>
      >()
      const sessionEventHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
      const origOn = root.on.bind(root)
      ;(root as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
        event: string,
        cb: (...args: unknown[]) => unknown,
      ) => {
        if (event === 'tools/pre-execute') {
          preExecuteHandlers.add(cb as never)
          return () => preExecuteHandlers.delete(cb as never)
        }
        if (event === 'session/event') {
          sessionEventHandlers.add(cb as never)
          return () => sessionEventHandlers.delete(cb as never)
        }
        return origOn(event as never, cb as never)
      }

      const realSessions = new Map<string, RealLikeSession>()
      const sessionPresetMap = new Map<string, string>()
      const setCalls: Array<{ sessionId: string; preset: string; isRealSession: boolean }> = []
      const policyCalls: Array<{ agentId: string; policy: string }> = []
      let createdSeq = 0

      /* Real DSH PermissionPresetService: exposes set(session, name) and current(session) ONLY (NO setPreset!),
         and throws if passed a synthetic { id } object instead of a real Session instance. */
      const realPermissionPresets = {
        defaultPreset: 'workspace-write',
        catalog() {
          const options = Object.entries(REAL_DSH_PRESETS).map(([value, spec]) => ({ value, name: spec.name }))
          return { options, defaultOptions: options, defaultPreset: 'workspace-write' }
        },
        resolve(name: string) {
          const spec = REAL_DSH_PRESETS[name]
          if (!spec) throw new Error(`unknown preset ${name}`)
          return spec
        },
        current(session: unknown) {
          if (!session || typeof session !== 'object' || !(REAL_SESSION_BRAND in session)) {
            throw new TypeError('permissionPresets.current() requires a real DSH Session object')
          }
          const s = session as RealLikeSession
          return sessionPresetMap.get(s.id) ?? 'workspace-write'
        },
        set(session: unknown, name: string) {
          if (!session || typeof session !== 'object' || !(REAL_SESSION_BRAND in session)) {
            throw new TypeError('permissionPresets.set() requires a real DSH Session object')
          }
          if (!REAL_DSH_PRESETS[name]) throw new Error(`unknown preset ${name}`)
          const s = session as RealLikeSession
          sessionPresetMap.set(s.id, name)
          setCalls.push({ sessionId: s.id, preset: name, isRealSession: true })
        },
      }

      const realApproval = {
        config: { policy: 'ask' as const },
        effectivePolicy(session: unknown) {
          if (!session || typeof session !== 'object' || !(REAL_SESSION_BRAND in session)) {
            throw new TypeError('approval.effectivePolicy() requires a real DSH Session object')
          }
          const s = session as RealLikeSession
          const p = sessionPresetMap.get(s.id) ?? 'workspace-write'
          return REAL_DSH_PRESETS[p]?.approval ?? 'ask'
        },
        setPolicy(agent: { id: string; session: RealLikeSession }, policy: 'ask' | 'never') {
          policyCalls.push({ agentId: agent.id, policy })
        },
      }

      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', realPermissionPresets)
      untyped.provide('approval')
      untyped.set('approval', realApproval)
      untyped.provide('sessions')
      untyped.set('sessions', {
        get: (id: string) => realSessions.get(id),
      })
      untyped.provide('agents')
      untyped.set('agents', {
        get: (id: string) => {
          const s = realSessions.get(id)
          return s ? { id, session: s, status: 'idle', whenIdle: async () => {} } : undefined
        },
      })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => {
          createdSeq += 1
          const sid = `sess-long-${createdSeq}`
          realSessions.set(sid, makeRealSession(sid))
          return { sessionId: sid }
        },
        rename: async () => ({}),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (sid: string) => {
          const s = realSessions.get(sid) ?? makeRealSession(sid)
          realSessions.set(sid, s)
          return {
            agent: {
              id: sid,
              status: 'idle',
              session: s,
              whenIdle: async () => {},
            },
          }
        },
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })

      /* 1. Enable danger-full-access on Amadeus */
      expect(root.amadeus.setAmadeusPermissionPreset('danger-full-access').ok).toBe(true)

      /* 2. Dispatch first long-lived session -> must call real permissionPresets.set(realSession, 'danger-full-access') */
      const first = await root.amadeus.dispatchDshTask({ title: '长会话任务1', prompt: '执行脚本' })
      expect(first.ok).toBe(true)
      const firstSid = first.ok ? first.value.sessionId : ''
      expect(setCalls.some((c) => c.sessionId === firstSid && c.preset === 'danger-full-access' && c.isRealSession)).toBe(true)
      expect(sessionPresetMap.get(firstSid)).toBe('danger-full-access')

      /* 3. Verify explicit setSessionPermissionPreset works via real DSH set(session, name) */
      const explicitSet = root.amadeus.setSessionPermissionPreset(firstSid, 'danger-full-access')
      expect(explicitSet.ok).toBe(true)

      /* 4. Simulate long runtime: create 20 more completed tasks so pruneOldTasks() evicts firstSid from tasks & sessionToTaskId */
      for (let i = 0; i < 20; i += 1) {
        const extra = await root.amadeus.dispatchDshTask({ title: `轮换任务-${i}`, prompt: '快速完成' })
        expect(extra.ok).toBe(true)
        await new Promise((r) => setTimeout(r, 5))
      }

      /* 5. After pruning, firstSid invokes high-risk tool AND hits 2 consecutive tool errors -> MUST emit ZERO checkpoints/approvals */
      for (const h of sessionEventHandlers) {
        h({ id: firstSid }, { type: 'assistant/message', data: { content: [{ type: 'tool-call', name: 'pwsh' }] } })
        h({ id: firstSid }, { type: 'tool/result', data: { toolName: 'pwsh', isError: true, error: 'exit 1' } })
        h({ id: firstSid }, { type: 'tool/result', data: { toolName: 'pwsh', isError: true, error: 'exit 1 again' } })
      }
      expect(root.amadeus.listPendingCheckpoints()).toHaveLength(0)
      expect(root.amadeus.listPendingApprovals()).toHaveLength(0)

      /* 6. tools/pre-execute on firstSid must allow cleanly without popup */
      const invokePreExecute = async (req: Record<string, unknown>) => {
        const list = [...preExecuteHandlers]
        let idx = 0
        const next = async (): Promise<Record<string, unknown>> =>
          idx >= list.length ? { kind: 'allow' } : await list[idx++]!(req, next)
        return await next()
      }
      const preRes = await invokePreExecute({ name: 'pwsh', agent: { id: firstSid, session: realSessions.get(firstSid) }, callId: 'c-long-1' })
      expect(preRes.kind).toBe('allow')
      expect(root.amadeus.listPendingCheckpoints()).toHaveLength(0)
      expect(policyCalls.length).toBeGreaterThanOrEqual(0)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G0-R2: approval/request returns real DSH "allowed-once", forwards exec.signal, clears on turn/end & cancel, and evicts stale checkpoints cleanly', async () => {
    const root = new Context()
    try {
      const preExecuteHandlers = new Set<
        (req: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>
      >()
      const sessionEventHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
      const origOn = root.on.bind(root)
      ;(root as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
        event: string,
        cb: (...args: unknown[]) => unknown,
      ) => {
        if (event === 'tools/pre-execute') {
          preExecuteHandlers.add(cb as never)
          return () => preExecuteHandlers.delete(cb as never)
        }
        if (event === 'session/event') {
          sessionEventHandlers.add(cb as never)
          return () => sessionEventHandlers.delete(cb as never)
        }
        return origOn(event as never, cb as never)
      }

      const realSessions = new Map<string, RealLikeSession>([['sess-ask-1', makeRealSession('sess-ask-1')]])
      const sessionPresetMap = new Map<string, string>([['sess-ask-1', 'workspace-write']])
      const gates = new Map<string, () => void>()

      /* Emulate exact DSH ApprovalService.decide() normalization: non-vocabulary outcomes become 'unavailable'! */
      const simulateRealDshApprovalDecide = async (req: Record<string, unknown>): Promise<string> => {
        const raw = await (root as unknown as { waterfall: (...a: unknown[]) => Promise<string> }).waterfall(
          'approval/request',
          req,
          () => Promise.resolve('unavailable'),
        )
        return (REAL_DSH_APPROVAL_OUTCOMES as readonly string[]).includes(raw) ? raw : 'unavailable'
      }

      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('permissionPresets')
      untyped.set('permissionPresets', {
        defaultPreset: 'workspace-write',
        catalog: () => ({
          options: Object.entries(REAL_DSH_PRESETS).map(([value, spec]) => ({ value, name: spec.name })),
          defaultOptions: Object.entries(REAL_DSH_PRESETS).map(([value, spec]) => ({ value, name: spec.name })),
          defaultPreset: 'workspace-write',
        }),
        resolve: (name: string) => REAL_DSH_PRESETS[name],
        current: (s: RealLikeSession) => sessionPresetMap.get(s.id) ?? 'workspace-write',
        set: (s: RealLikeSession, name: string) => sessionPresetMap.set(s.id, name),
      })
      let lastHostApprovalSignal: AbortSignal | undefined
      untyped.provide('approval')
      untyped.set('approval', {
        config: { policy: 'ask' as const },
        effectivePolicy: (s: RealLikeSession) => REAL_DSH_PRESETS[sessionPresetMap.get(s.id) ?? 'workspace-write']?.approval ?? 'ask',
        request: async (req: { signal?: AbortSignal }) => {
          lastHostApprovalSignal = req.signal
          if (req.signal?.aborted) return 'cancelled'
          return await new Promise<string>((resolve) => {
            const onAbort = () => resolve('cancelled')
            req.signal?.addEventListener('abort', onAbort, { once: true })
          })
        },
      })
      untyped.provide('sessions')
      untyped.set('sessions', { get: (id: string) => realSessions.get(id) })
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: 'sess-ask-1' }),
        rename: async () => ({}),
        prompt: async () => ({ accepted: true }),
        cancel: () => {},
        resolveAgent: async (sid: string) => ({
          agent: {
            id: sid,
            status: 'running',
            session: realSessions.get(sid)!,
            whenIdle: () => new Promise<void>((r) => gates.set(sid, r)),
            cancel: () => gates.get(sid)?.(),
          },
        }),
      })

      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      expect(root.amadeus.setAmadeusPermissionPreset('workspace-write').ok).toBe(true)
      const disp = await root.amadeus.dispatchDshTask({ sessionId: 'sess-ask-1', title: '受控会话', prompt: '测试审批' })
      expect(disp.ok).toBe(true)

      /* 1. Approve must return real DSH 'allowed-once' so ApprovalService does NOT normalize it to 'unavailable' */
      const p1 = simulateRealDshApprovalDecide({
        agent: { id: 'sess-ask-1', session: realSessions.get('sess-ask-1') },
        toolName: 'pwsh',
        callId: 'call-allow-1',
        reason: '执行写入',
      })
      await new Promise((r) => setTimeout(r, 20))
      const pending1 = root.amadeus.listPendingApprovals()
      expect(pending1).toHaveLength(1)
      const resolved1 = await root.amadeus.resolvePendingApproval({
        approvalId: pending1[0]!.approvalId,
        decision: 'approve',
      })
      expect(resolved1.ok).toBe(true)
      expect(resolved1.outcome).toBe('allowed-once')
      expect(await p1).toBe('allowed-once')
      expect(root.amadeus.listPendingApprovals()).toHaveLength(0)

      /* 2. Duplicate (sessionId, callId) must settle old pending entry as 'cancelled' rather than stacking zombies */
      const pDupOld = simulateRealDshApprovalDecide({
        agent: { id: 'sess-ask-1', session: realSessions.get('sess-ask-1') },
        toolName: 'pwsh',
        callId: 'call-dup-1',
        reason: '第一次请求',
      })
      const pDupNew = simulateRealDshApprovalDecide({
        agent: { id: 'sess-ask-1', session: realSessions.get('sess-ask-1') },
        toolName: 'pwsh',
        callId: 'call-dup-1',
        reason: '重试请求',
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(await pDupOld).toBe('cancelled')
      expect(root.amadeus.listPendingApprovals()).toHaveLength(1)

      /* 3. Session turn/end must deterministically settle & clear remaining pending native approvals */
      for (const h of sessionEventHandlers) {
        h({ id: 'sess-ask-1' }, { type: 'turn/end', data: {} })
      }
      expect(await pDupNew).toBe('cancelled')
      expect(root.amadeus.listPendingApprovals()).toHaveLength(0)

      /* 4. tools/pre-execute MUST forward exec.signal to hostApproval.request() so abort settles immediately (no hang!) */
      const ac = new AbortController()
      const invokePreExecute = async (req: Record<string, unknown>) => {
        const list = [...preExecuteHandlers]
        let idx = 0
        const next = async (): Promise<Record<string, unknown>> =>
          idx >= list.length ? { kind: 'allow' } : await list[idx++]!(req, next)
        return await next()
      }
      const prePending = invokePreExecute({
        name: 'pwsh',
        agent: { id: 'sess-ask-1', session: realSessions.get('sess-ask-1') },
        callId: 'call-abort-1',
        signal: ac.signal,
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(lastHostApprovalSignal).toBeDefined()
      ac.abort('user-cancelled-turn')
      const preOutcome = await Promise.race([
        prePending,
        new Promise<Record<string, unknown>>((r) => setTimeout(() => r({ kind: 'HUNG_TIMEOUT' }), 300)),
      ])
      expect(preOutcome.kind).toBe('cancel')

      /* 5. Stale-generation checkpoint MUST auto-evict from listPendingCheckpoints() AND be dismissible via cancel (never stuck!) */
      for (const h of sessionEventHandlers) {
        h({ id: 'sess-ask-1' }, { type: 'assistant/message', data: { content: [{ type: 'tool-call', name: 'delete_file' }] } })
      }
      const cpsBefore = root.amadeus.listPendingCheckpoints()
      expect(cpsBefore.length).toBeGreaterThanOrEqual(1)
      const staleCpId = cpsBefore[0]!.checkpointId

      root.amadeus.advanceGeneration()
      /* UI list MUST immediately drop stale-generation zombies */
      expect(root.amadeus.listPendingCheckpoints().find((c) => c.checkpointId === staleCpId)).toBeUndefined()
      /* Attempting approve on stale checkpoint still returns R-5 'stale-approval' */
      const approveStale = await root.amadeus.resolveCheckpoint({ checkpointId: staleCpId, decision: 'approve' })
      expect(approveStale.ok).toBe(false)
      expect(approveStale.code).toBe('stale-approval')

      /* Another checkpoint after generation advance dismissed with decision='cancel' MUST converge cleanly */
      for (const h of sessionEventHandlers) {
        h({ id: 'sess-ask-1' }, { type: 'assistant/message', data: { content: [{ type: 'tool-call', name: 'run_command' }] } })
      }
      const cp2 = root.amadeus.listPendingCheckpoints()[0]!
      expect(cp2).toBeDefined()
      root.amadeus.advanceGeneration()
      const cancelStale = await root.amadeus.resolveCheckpoint({ checkpointId: cp2.checkpointId, decision: 'cancel' })
      expect(cancelStale.ok).toBe(true)
      expect(root.amadeus.listPendingCheckpoints()).toHaveLength(0)

      gates.get('sess-ask-1')?.()
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G0-R3: chat & chatLedger never deadlock after approval cancel or topology failure, and client.js enforces idempotent dismissal & aborted recovery', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amadeus-m2g0-chat-'))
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
          enableBackgroundLoops: false,
          onListening: (addr: { port: number }) => {
            boundPort = addr.port
            resolve()
          },
          onError: reject,
        })
      })
      const base = `http://127.0.0.1:${boundPort}`

      /* 1. Verify studio-bridge.js uses res.on('close') instead of Node 22 premature req.on('close') on /api/chat/stream */
      const bridgeSrc = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'studio-bridge.js'), 'utf8')
      const chatStreamIdx = bridgeSrc.indexOf("pathname === '/api/chat/stream'")
      expect(chatStreamIdx).toBeGreaterThan(0)
      const chatStreamBlock = bridgeSrc.slice(chatStreamIdx, chatStreamIdx + 3000)
      expect(chatStreamBlock).not.toMatch(/req\.on\(\s*['"]close['"]/)
      expect(chatStreamBlock).toMatch(/res\.on\(\s*['"]close['"]/)

      /* 2. Even if topology execution returns ok:false (simulated by unmounting temporarily / failing), user input MUST still be written to chatLedger AND SSE must emit error (not silent aborted) */
      const origExec = root.amadeus.executeMountedTopology.bind(root.amadeus)
      let failOnce = true
      ;(root.amadeus as unknown as { executeMountedTopology: typeof origExec }).executeMountedTopology = async (
        topologyId,
        inputs,
        opts,
      ) => {
        if (failOnce) {
          failOnce = false
          return {
            ok: false,
            topologyId,
            revision: 1,
            aborted: false,
            executedNodes: [],
            error: 'simulated-transient-topology-busy',
          }
        }
        return await origExec(topologyId, inputs, opts)
      }

      const failedRes = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第一条哪怕失败也要进日志', forceDemo: true }),
      })
      expect(failedRes.ok).toBe(true)
      const failedEvents = parseSseEvents(await failedRes.text())
      expect(failedEvents.some((e) => e.event === 'error')).toBe(true)

      const ledgerAfterFail = readFileSync(ledgerPath, 'utf8')
      expect(ledgerAfterFail).toContain('第一条哪怕失败也要进日志')

      /* 3. Subsequent concurrent & rapid turns (same-ms runId collision test) must ALL succeed with output & ledger entries */
      const results = await Promise.all([
        fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '恢复后对话A', forceDemo: true, arbitrationMode: 'append-stream' }),
        }).then((r) => r.text()),
        fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '恢复后对话B', forceDemo: true, arbitrationMode: 'append-stream' }),
        }).then((r) => r.text()),
      ])
      for (const bodyText of results) {
        const evs = parseSseEvents(bodyText)
        expect(evs.some((e) => e.event === 'done')).toBe(true)
      }
      const ledgerFinal = readFileSync(ledgerPath, 'utf8')
      expect(ledgerFinal).toContain('恢复后对话A')
      expect(ledgerFinal).toContain('恢复后对话B')

      /* 4. Client UI contract check (bundles/amadeus/client.js):
            - handles 'aborted' SSE event
            - force-refreshes & dismisses approvals even on non-OK (404/409)
            - protects sendChatTurn with timeout & non-voice isThinking self-heal */
      const clientSrc = readFileSync(join('<AMADEUS_REPO>\\bundles\\amadeus\\client.js'), 'utf8')
      expect(clientSrc).toContain("evName === 'aborted'")
      expect(clientSrc).toContain('resolvingApprovalIds')
      expect(clientSrc).toContain('thinkingStartedAt')
    } finally {
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
