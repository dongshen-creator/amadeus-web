/* M1.5-G2 adversarial TDD suite:
 * - G2-A1: dsh-work-bridge reacts via Cordis ctx.inject to late-mounted workspaceRegistry / sessionController / tools / approval without blind setTimeout polling.
 * - G2-A2: POST /api/chat/stream consumes selectedWorkspaceId, genuinely invokes amadeus.evaluateControlPlane(), and injects secret-redacted DSH workspace/session projection into amadeus-cognition.
 * - G2-A3: tools/pre-execute intercepts high-risk tools into real waiting-approval, bridges host ctx.approval when present, and enforces single-use CAS Grant Ledger on approve (plus steer/cancel).
 * - G2-A4: Stale-approval rejection (expired / generation / frameRevision), CAS already-resolved rejection, and honest unsupported fallback when no host execution/approval seam exists.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import type { ControlPlaneInput } from '../../src/orchestration/control-plane.ts'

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

it('G2-A1: dsh-work-bridge reacts immediately via Cordis ctx.inject when workspaceRegistry, sessionController, tools, and approval mount late', async () => {
  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    const amadeus = root.amadeus as typeof root.amadeus & {
      dshServiceAvailability?: () => {
        workspaceRegistry: boolean
        sessionController: boolean
        sessionQuery: boolean
        agents: boolean
        tools: boolean
        approval: boolean
      }
    }

    /* Before DSH services mount, workspaces/tools are empty and availability flags are false. */
    expect(amadeus.listDshWorkspaces()).toEqual([])
    expect(typeof amadeus.dshServiceAvailability).toBe('function')
    expect(amadeus.dshServiceAvailability!().workspaceRegistry).toBe(false)
    expect(amadeus.dshServiceAvailability!().approval).toBe(false)

    let workspaceUpdateEvents = 0
    const offUpdate = amadeus.onWorkspaceUpdate(() => {
      workspaceUpdateEvents += 1
    })

    /* Mount DSH services 40ms AFTER amadeus-core-host (much earlier than legacy 1500ms blind timer). */
    await new Promise((r) => setTimeout(r, 40))

    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }
    untypedRoot.provide('workspaceRegistry')
    untypedRoot.set('workspaceRegistry', {
      list: () => [
        { id: 'ws-research', title: 'XRD 实验分析', path: 'D:\\lab\\xrd', sessionIds: ['sess-1'] },
        { id: 'ws-amadeus', title: 'Amadeus Core', path: '<AMADEUS_REPO>', sessionIds: [] },
      ],
      get: (id: string) =>
        id === 'ws-research'
          ? { id: 'ws-research', title: 'XRD 实验分析', path: 'D:\\lab\\xrd', sessionIds: ['sess-1'] }
          : undefined,
    })

    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      list: async () => ({
        items: [
          {
            sessionId: 'sess-1',
            cwd: 'D:\\lab\\xrd',
            running: true,
            blank: false,
            updatedAt: Date.now(),
            projections: { values: { sessionTitle: '峰位拟合分析' } },
          },
        ],
      }),
    })

    untypedRoot.provide('tools')
    untypedRoot.set('tools', {
      register: () => () => {},
      schemas: () => [{ name: 'read_file' }, { name: 'run_command' }],
    })

    untypedRoot.provide('approval')
    untypedRoot.set('approval', {
      request: async () => 'allowed-once',
    })

    /* Reactive ctx.inject must pick up all four services immediately (<80ms), NOT wait for 1500ms timer. */
    await new Promise((r) => setTimeout(r, 60))

    expect(amadeus.listDshWorkspaces().map((w) => w.id)).toEqual(['ws-research', 'ws-amadeus'])
    expect(amadeus.listMountedDshTools()).toContain('read_file')
    expect(workspaceUpdateEvents).toBeGreaterThanOrEqual(1)
    expect(amadeus.dshServiceAvailability!()).toMatchObject({
      workspaceRegistry: true,
      sessionController: true,
      tools: true,
      approval: true,
    })

    offUpdate()
  } finally {
    await root.fiber.dispose()
  }
})

it('G2-A2: /api/chat/stream consumes selectedWorkspaceId, calls evaluateControlPlane(), and injects redacted DSH workspace projection into amadeus-cognition', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g2-ws-'))
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const [cognitionMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-live-studio'),
  ])

  const root = new Context()
  try {
    const untypedRoot = root as unknown as {
      provide(name: string): void
      set(name: string, val: unknown): void
    }
    const leakedKey = 'sk-live-secret9876543210abcdef'
    untypedRoot.provide('workspaceRegistry')
    untypedRoot.set('workspaceRegistry', {
      list: () => [
        { id: 'ws-alpha', title: '材料实验主项目', path: 'D:\\projects\\materials', sessionIds: ['sess-m1'] },
        { id: 'ws-beta', title: `含密钥工作区 ${leakedKey}`, path: 'D:\\projects\\beta', sessionIds: [] },
      ],
      get: (id: string) =>
        id === 'ws-alpha'
          ? { id: 'ws-alpha', title: '材料实验主项目', path: 'D:\\projects\\materials', sessionIds: ['sess-m1'] }
          : undefined,
    })
    untypedRoot.provide('sessionController')
    untypedRoot.set('sessionController', {
      list: async () => ({
        items: [
          {
            sessionId: 'sess-m1',
            cwd: 'D:\\projects\\materials',
            running: true,
            blank: false,
            updatedAt: Date.now(),
            projections: { values: { sessionTitle: '光谱基线校准会话' } },
          },
        ],
      }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })

    const builtPrompts: string[] = []
    await root.plugin(cognitionMod, {
      onSpeechPromptBuilt: (prompt: string) => {
        builtPrompts.push(prompt)
      },
    })

    const controlPlaneCalls: ControlPlaneInput[] = []
    let boundPort = 0
    await new Promise<void>((resolve, reject) => {
      void root.plugin(studioMod, {
        autoListen: true,
        host: '127.0.0.1',
        port: 0,
        chatLedgerPath: ledgerPath,
        controlPlaneAdapter: (input: ControlPlaneInput) => {
          controlPlaneCalls.push(input)
          return {
            action: 'keep-hot-path',
            reason: 'g2-test-control-plane-observed',
            modelUsed: 'g2-test-adapter',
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
    const res = await fetch(`${base}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '帮我确认一下当前选中的工作区和活跃会话',
        selectedWorkspaceId: 'ws-alpha',
        forceDemo: true,
      }),
    })
    expect(res.status).toBe(200)
    const events = parseSseEvents(await res.text())

    /* 1. evaluateControlPlane() MUST have been invoked with real event metadata including selectedWorkspaceId. */
    expect(controlPlaneCalls.length).toBe(1)
    expect(controlPlaneCalls[0]!.event.metadata?.selectedWorkspaceId).toBe('ws-alpha')

    /* 2. SSE meta event MUST expose selectedWorkspaceId and controlPlane decision. */
    const metaEvt = events.find((e) => e.event === 'meta')
    expect(metaEvt).toBeDefined()
    expect(metaEvt!.data.selectedWorkspaceId).toBe('ws-alpha')
    expect((metaEvt!.data.controlPlane as Record<string, unknown> | undefined)?.action).toBe('keep-hot-path')

    /* 3. speech-composer prompt MUST receive the selected workspace & active session summary with ZERO secret leakage. */
    expect(builtPrompts.length).toBeGreaterThanOrEqual(1)
    const prompt = builtPrompts[builtPrompts.length - 1]!
    expect(prompt).toContain('材料实验主项目')
    expect(prompt).toContain('光谱基线校准会话')
    expect(prompt).not.toContain(leakedKey)
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G2-A3: tools/pre-execute intercepts managed high-risk tools into waiting-approval via real DSH waterfall PreToolDecision, enforces single-use CAS Grant Ledger, and bridges host ctx.approval', async () => {
  type WaterfallHandler = (
    req: Record<string, unknown>,
    next: () => Promise<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>
  const makeWaterfallRunner = (handlers: Set<WaterfallHandler>) => async (req: Record<string, unknown>) => {
    const list = [...handlers]
    let idx = 0
    const next = async (): Promise<Record<string, unknown>> => {
      if (idx >= list.length) return { kind: 'allow' }
      return await list[idx++]!(req, next)
    }
    return await next()
  }

  /* Part A: Without ctx.approval -> fail-closed waiting-approval + single-use Grant Ledger via resolveCheckpoint. */
  const rootA = new Context()
  try {
    const preExecuteHandlers = new Set<WaterfallHandler>()
    const origOn = rootA.on.bind(rootA)
    ;(rootA as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
      event: string,
      cb: (...args: unknown[]) => unknown,
    ) => {
      if (event === 'tools/pre-execute') {
        const handler = cb as WaterfallHandler
        preExecuteHandlers.add(handler)
        return () => preExecuteHandlers.delete(handler)
      }
      return origOn(event as never, cb as never)
    }

    const untypedA = rootA as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    untypedA.provide('sessionController')
    untypedA.set('sessionController', {
      create: async () => ({ sessionId: 'sess-exec-1' }),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (id: string) => ({
        agent: { id, whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
      }),
    })

    await rootA.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    expect(preExecuteHandlers.size).toBeGreaterThanOrEqual(1)
    const dispatchedA = await rootA.amadeus.dispatchDshTask({ title: '受管测试', prompt: '执行' })
    expect(dispatchedA.ok).toBe(true)

    const invokePreExecute = makeWaterfallRunner(preExecuteHandlers)

    /* Low-risk read tool passes straight through via next() returning { kind: 'allow' }. */
    const lowRisk = await invokePreExecute({ name: 'read_file', agent: { id: 'sess-exec-1' }, callId: 'c-low' })
    expect(lowRisk.kind).toBe('allow')

    /* High-risk tool on managed session MUST be intercepted fail-closed into waiting-approval with valid PreToolDecision.kind. */
    const firstHigh = await invokePreExecute({ name: 'run_command', agent: { id: 'sess-exec-1' }, callId: 'c-1' })
    expect(firstHigh.kind).toBe('ask')

    const pending = rootA.amadeus.listPendingCheckpoints()
    expect(pending.length).toBe(1)
    const cp = pending[0]! as typeof pending[0] & {
      generation?: number
      expiresAt?: number
      approvalSource?: string
    }
    expect(cp.status).toBe('waiting-approval')
    expect(cp.toolName).toBe('run_command')
    expect(cp.approvalSource).toBe('pre-execute')
    expect(typeof cp.generation).toBe('number')
    expect(typeof cp.expiresAt).toBe('number')

    /* Approve via resolveCheckpoint -> issues single-use grantId. */
    const approved = (await rootA.amadeus.resolveCheckpoint({
      checkpointId: cp.checkpointId,
      decision: 'approve',
      expectedGeneration: cp.generation,
      expectedFrameRevision: cp.frameRevision,
    } as Parameters<typeof rootA.amadeus.resolveCheckpoint>[0])) as Awaited<
      ReturnType<typeof rootA.amadeus.resolveCheckpoint>
    > & { code?: string; grantId?: string | null }
    expect(approved.ok).toBe(true)
    expect(approved.code).toBe('ok')
    expect(typeof approved.grantId).toBe('string')
    expect(approved.receipts.some((r) => r.state === 'control-applied')).toBe(true)

    /* Next call for same session + tool consumes the single-use grant and passes via next() -> { kind: 'allow' }! */
    const secondHigh = await invokePreExecute({ name: 'run_command', agent: { id: 'sess-exec-1' }, callId: 'c-2' })
    expect(secondHigh.kind).toBe('allow')

    /* Third call MUST NOT reuse consumed grant -> intercepted again! */
    const thirdHigh = await invokePreExecute({ name: 'run_command', agent: { id: 'sess-exec-1' }, callId: 'c-3' })
    expect(thirdHigh.kind).toBe('ask')
  } finally {
    await rootA.fiber.dispose()
  }

  /* Part B: When host ctx.approval is present -> bridges host approval directly (allow on allowed-once, deny on rejected). */
  const rootB = new Context()
  try {
    const preExecuteHandlers = new Set<WaterfallHandler>()
    const origOn = rootB.on.bind(rootB)
    ;(rootB as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
      event: string,
      cb: (...args: unknown[]) => unknown,
    ) => {
      if (event === 'tools/pre-execute') {
        const handler = cb as WaterfallHandler
        preExecuteHandlers.add(handler)
        return () => preExecuteHandlers.delete(handler)
      }
      return origOn(event as never, cb as never)
    }

    const approvalCalls: Array<Record<string, unknown>> = []
    let nextDecision: 'allowed-once' | 'rejected' = 'allowed-once'
    const untypedB = rootB as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    untypedB.provide('approval')
    untypedB.set('approval', {
      request: async (req: Record<string, unknown>) => {
        approvalCalls.push(req)
        return nextDecision
      },
    })
    untypedB.provide('sessionController')
    untypedB.set('sessionController', {
      create: async () => ({ sessionId: 'sess-b' }),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (id: string) => ({
        agent: { id, whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
      }),
    })

    await rootB.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await rootB.amadeus.dispatchDshTask({ title: '审批桥接测试', prompt: '执行' })

    const invokePreExecute = makeWaterfallRunner(preExecuteHandlers)

    const allowedRes = await invokePreExecute({ name: 'delete_file', agent: { id: 'sess-b' }, callId: 'cb-1' })
    expect(approvalCalls.length).toBe(1)
    expect(allowedRes.kind).toBe('allow')

    nextDecision = 'rejected'
    const deniedRes = await invokePreExecute({ name: 'delete_file', agent: { id: 'sess-b' }, callId: 'cb-2' })
    expect(approvalCalls.length).toBe(2)
    expect(deniedRes.kind).toBe('deny')
  } finally {
    await rootB.fiber.dispose()
  }
})

it('G2-A4: stale-approval (expired/generation/frameRevision), CAS already-resolved, and honest unsupported fallback', async () => {
  type WaterfallHandler = (
    req: Record<string, unknown>,
    next: () => Promise<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>
  const root = new Context()
  try {
    const preExecuteHandlers = new Set<WaterfallHandler>()
    const sessionEventHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
    const origOn = root.on.bind(root)
    ;(root as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
      event: string,
      cb: (...args: unknown[]) => unknown,
    ) => {
      if (event === 'tools/pre-execute') {
        const handler = cb as WaterfallHandler
        preExecuteHandlers.add(handler)
        return () => preExecuteHandlers.delete(handler)
      }
      if (event === 'session/event') {
        const handler = cb as (session: { id: string }, ev: Record<string, unknown>) => void
        sessionEventHandlers.add(handler)
        return () => sessionEventHandlers.delete(handler)
      }
      return origOn(event as never, cb as never)
    }

    let createdIdx = 0
    const createdIds = ['sess-exp', 'sess-frev', 'sess-gen']
    const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
    untyped.provide('sessionController')
    untyped.set('sessionController', {
      create: async () => ({ sessionId: createdIds[createdIdx++] ?? `sess-extra-${createdIdx}` }),
      prompt: async () => ({ accepted: true }),
      resolveAgent: async (id: string) => ({
        agent: { id, whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
      }),
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    for (const id of createdIds) {
      await root.amadeus.dispatchDshTask({ title: `managed-${id}`, prompt: 'run' })
    }

    const invokePreExecute = async (req: Record<string, unknown>) => {
      const list = [...preExecuteHandlers]
      let idx = 0
      const next = async (): Promise<Record<string, unknown>> => {
        if (idx >= list.length) return { kind: 'allow' }
        return await list[idx++]!(req, next)
      }
      return await next()
    }

    /* 1. Expired approval -> stale-approval */
    await invokePreExecute({ name: 'run_command', agent: { id: 'sess-exp' }, callId: 'ce-1' })
    const cpExp = root.amadeus.listPendingCheckpoints().find((c) => c.sessionId === 'sess-exp') as
      | (ReturnType<typeof root.amadeus.listPendingCheckpoints>[number] & { expiresAt?: number; generation?: number })
      | undefined
    expect(cpExp).toBeDefined()
    const expRes = (await root.amadeus.resolveCheckpoint({
      checkpointId: cpExp!.checkpointId,
      decision: 'approve',
      nowMs: (cpExp!.expiresAt ?? Date.now()) + 10_000,
    } as Parameters<typeof root.amadeus.resolveCheckpoint>[0])) as { ok: boolean; code?: string }
    expect(expRes.ok).toBe(false)
    expect(expRes.code).toBe('stale-approval')

    /* 2. FrameRevision mismatch -> stale-approval */
    await invokePreExecute({ name: 'write_file', agent: { id: 'sess-frev' }, callId: 'cf-1' })
    const cpFrev = root.amadeus.listPendingCheckpoints().find((c) => c.sessionId === 'sess-frev')!
    const frevRes = (await root.amadeus.resolveCheckpoint({
      checkpointId: cpFrev.checkpointId,
      decision: 'approve',
      expectedFrameRevision: cpFrev.frameRevision + 999,
    } as Parameters<typeof root.amadeus.resolveCheckpoint>[0])) as { ok: boolean; code?: string }
    expect(frevRes.ok).toBe(false)
    expect(frevRes.code).toBe('stale-approval')

    /* 3. Single-use CAS: second resolve after approve -> already-resolved */
    const firstOk = (await root.amadeus.resolveCheckpoint({
      checkpointId: cpFrev.checkpointId,
      decision: 'approve',
    })) as { ok: boolean; code?: string }
    expect(firstOk.ok).toBe(true)
    const secondDup = (await root.amadeus.resolveCheckpoint({
      checkpointId: cpFrev.checkpointId,
      decision: 'approve',
    })) as { ok: boolean; code?: string }
    expect(secondDup.ok).toBe(false)
    expect(secondDup.code).toBe('already-resolved')

    /* 4. Generation advance invalidates older pending checkpoint -> stale-approval */
    await invokePreExecute({ name: 'delete_file', agent: { id: 'sess-gen' }, callId: 'cg-1' })
    const cpGen = root.amadeus.listPendingCheckpoints().find((c) => c.sessionId === 'sess-gen')!
    root.amadeus.advanceGeneration()
    const genRes = (await root.amadeus.resolveCheckpoint({
      checkpointId: cpGen.checkpointId,
      decision: 'approve',
    })) as { ok: boolean; code?: string }
    expect(genRes.ok).toBe(false)
    expect(genRes.code).toBe('stale-approval')
  } finally {
    await root.fiber.dispose()
  }

  /* 5. Honest unsupported fallback: non-pre-execute error-streak checkpoint on a host with NO approval/sessionController/agents. */
  const rootNoHost = new Context()
  try {
    const sessionEventHandlers = new Set<(session: { id: string }, ev: Record<string, unknown>) => void>()
    const origOn = rootNoHost.on.bind(rootNoHost)
    ;(rootNoHost as unknown as { on: (event: string, cb: (...args: unknown[]) => unknown) => () => void }).on = (
      event: string,
      cb: (...args: unknown[]) => unknown,
    ) => {
      if (event === 'session/event') {
        const handler = cb as (session: { id: string }, ev: Record<string, unknown>) => void
        sessionEventHandlers.add(handler)
        return () => sessionEventHandlers.delete(handler)
      }
      return origOn(event as never, cb as never)
    }
    await rootNoHost.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    for (const h of sessionEventHandlers) {
      h({ id: 'sess-nohost' }, { type: 'tool/result', data: { isError: true, error: 'boom 1' } })
      h({ id: 'sess-nohost' }, { type: 'tool/result', data: { isError: true, error: 'boom 2' } })
    }
    const cpNoHost = rootNoHost.amadeus.listPendingCheckpoints().find((c) => c.sessionId === 'sess-nohost')
    expect(cpNoHost).toBeDefined()
    const unsupRes = (await rootNoHost.amadeus.resolveCheckpoint({
      checkpointId: cpNoHost!.checkpointId,
      decision: 'approve',
    })) as { ok: boolean; code?: string }
    expect(unsupRes.ok).toBe(false)
    expect(unsupRes.code).toBe('unsupported')
  } finally {
    await rootNoHost.fiber.dispose()
  }
})
