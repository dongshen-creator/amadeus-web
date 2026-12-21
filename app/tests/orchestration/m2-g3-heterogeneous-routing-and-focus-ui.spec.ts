import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import * as orchestration from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_ROOT = join(REPO_ROOT, 'bundles', 'amadeus')
const CLIENT_JS_PATH = join(BUNDLE_ROOT, 'client.js')

describe('Spec 020 (M2-G3): 2-Tier Heterogeneous Governance, MCP/Interactive K7 Nodes, Model-Pool Autonomous Routing & DSH Native Right-Sidebar UI', () => {
  it('G3-T1: Non-session 2-tier governance aligns all 6 DSH mechanisms (compaction, prune+spill inspect, image offload, write-before-execute no-replay on restart, retry+repeat-loop) and waiting-external lifecycle', async () => {
    const orch = orchestration as Record<string, unknown>
    expect(typeof orch.createStatelessStreamGovernor).toBe('function')
    expect(typeof orch.createCognitiveNodeGovernor).toBe('function')

    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2g3-gov-'))
    const checkpointFile = join(tmpDir, 'node-checkpoint.json')
    const spillDir = join(tmpDir, 'spills')
    try {
      /* Tier 1: Stateless stream governor — bounded hot window + external cursor checkpoint across restart */
      const createStateless = orch.createStatelessStreamGovernor as (opts: Record<string, unknown>) => Record<string, (...a: unknown[]) => unknown>
      const gov1 = createStateless({ nodeId: 'stream.demo', maxWindowItems: 3, checkpointPath: checkpointFile })
      gov1.pushItem!({ cursor: 'c1', value: 'v1' })
      gov1.pushItem!({ cursor: 'c2', value: 'v2' })
      gov1.pushItem!({ cursor: 'c3', value: 'v3' })
      gov1.pushItem!({ cursor: 'c4', value: 'v4' })
      expect((gov1.getWindow!() as unknown[]).length).toBe(3)
      expect(gov1.getCursor!()).toBe('c4')

      /* Restart restores cursor c4 deterministically */
      const gov1Restarted = createStateless({ nodeId: 'stream.demo', maxWindowItems: 3, checkpointPath: checkpointFile })
      expect(gov1Restarted.getCursor!()).toBe('c4')

      /* Tier 2: Cognitive node governor — all 6 DSH-aligned mechanisms + lifecycle */
      const createCog = orch.createCognitiveNodeGovernor as (opts: Record<string, unknown>) => Record<string, (...a: unknown[]) => unknown>
      const cogCheckpoint = join(tmpDir, 'cog-checkpoint.json')
      const cog = createCog({
        nodeId: 'cog.hetero.1',
        checkpointPath: cogCheckpoint,
        spillDir,
        pruneThresholdChars: 200,
        pruneHeadChars: 60,
        pruneTailChars: 40,
        compactThresholdItems: 6,
        compactRetainItems: 3,
      })

      /* Lifecycle: idle -> starting -> running -> waiting-external (releases active slot, keeps external quota) */
      expect(cog.getLifecycle!()).toBe('idle')
      cog.transition!('starting')
      cog.transition!('running')
      expect((cog.getBudgetSlots!() as { activeSlotsUsed: number; externalQuotasUsed: number })).toEqual({
        activeSlotsUsed: 1,
        externalQuotasUsed: 0,
      })
      cog.transition!('waiting-external')
      expect((cog.getBudgetSlots!() as { activeSlotsUsed: number; externalQuotasUsed: number })).toEqual({
        activeSlotsUsed: 0,
        externalQuotasUsed: 1,
      })

      /* 1+2. Oversized tool/observation pruning + spill-to-disk pointer readable via readSpill(spillId) */
      const bigBody = `HEAD_MARKER_${'X'.repeat(400)}_TAIL_MARKER`
      const ingested = cog.ingestObservation!({ role: 'tool', text: bigBody }) as {
        pruned: boolean
        spillId: string | null
        retainedText: string
      }
      expect(ingested.pruned).toBe(true)
      expect(ingested.spillId).toBeTruthy()
      expect(ingested.retainedText).toContain('HEAD_MARKER')
      expect(ingested.retainedText).toContain('TAIL_MARKER')
      const spilledFull = cog.readSpill!(ingested.spillId!) as { ok: boolean; content: string }
      expect(spilledFull.ok).toBe(true)
      expect(spilledFull.content).toBe(bigBody)

      /* 3. Auto/manual compaction collapses older context items into summary */
      for (let i = 0; i < 6; i += 1) {
        cog.ingestObservation!({ role: 'user', text: `turn-msg-${i}` })
      }
      const compacted = cog.compactNow!() as { compacted: boolean; retainedCount: number; summary: string }
      expect(compacted.compacted).toBe(true)
      expect(compacted.retainedCount).toBeLessThanOrEqual(4)
      expect(compacted.summary.length).toBeGreaterThan(0)

      /* 4. Image offload on IMAGE_OFFLOAD_REQUIRED drops oldest image & retries without spending retry budget */
      cog.ingestObservation!({ role: 'user', text: 'img1', imageId: 'img-old-1' })
      cog.ingestObservation!({ role: 'user', text: 'img2', imageId: 'img-new-2' })
      let imgAttempts = 0
      const imgRes = (await cog.runWithRetry!(async (ctx: { activeImages: readonly string[] }) => {
        imgAttempts += 1
        if (ctx.activeImages.length > 1) {
          const e = new Error('image budget exceeded') as Error & { code?: string; offloadImages?: number }
          e.code = 'IMAGE_OFFLOAD_REQUIRED'
          e.offloadImages = 1
          throw e
        }
        return { ok: true, remainingImages: [...ctx.activeImages] }
      })) as { ok: boolean; value: { remainingImages: string[] }; retryCount: number; offloadedImages: number }
      expect(imgRes.ok).toBe(true)
      expect(imgAttempts).toBe(2)
      expect(imgRes.retryCount).toBe(0)
      expect(imgRes.offloadedImages).toBe(1)
      expect(imgRes.value.remainingImages).toEqual(['img-new-2'])

      /* 5. Write-Before-Execute checkpoint & idempotency key prevents blind replay after restart */
      let sideEffectCount = 0
      const exec1 = (await cog.executeIdempotentSideEffect!('idem-move-42', async () => {
        sideEffectCount += 1
        return { move: 'E4' }
      })) as { ok: boolean; replayed: boolean; result: { move: string } }
      expect(exec1.ok).toBe(true)
      expect(exec1.replayed).toBe(false)
      expect(sideEffectCount).toBe(1)

      /* Simulate crash & restart from same checkpoint file -> same idempotencyKey MUST NOT re-execute side effect */
      const cogRestarted = createCog({ nodeId: 'cog.hetero.1', checkpointPath: cogCheckpoint, spillDir })
      const exec2 = (await cogRestarted.executeIdempotentSideEffect!('idem-move-42', async () => {
        sideEffectCount += 1
        return { move: 'SHOULD_NOT_RUN' }
      })) as { ok: boolean; replayed: boolean; result: { move: string } }
      expect(exec2.ok).toBe(true)
      expect(exec2.replayed).toBe(true)
      expect(exec2.result.move).toBe('E4')
      expect(sideEffectCount).toBe(1)

      /* 6. Repeat-tool-reminder loop detection at threshold [3, 5, 8] */
      expect((cog.recordActionForLoopCheck!('poll_status', '{}') as { reminder: boolean }).reminder).toBe(false)
      expect((cog.recordActionForLoopCheck!('poll_status', '{}') as { reminder: boolean }).reminder).toBe(false)
      const third = cog.recordActionForLoopCheck!('poll_status', '{}') as { reminder: boolean; count: number }
      expect(third.reminder).toBe(true)
      expect(third.count).toBe(3)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('G3-T2: MCP/daily-feed AmadeusNode & persistent K7-tunable interactive strategy AmadeusNode share the same 4-port network with checkpoint recovery and R-6 secret isolation', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'amadeus-m2g3-nodes-'))
    const strategyCkpt = join(tmpDir, 'strategy-ckpt.json')
    const mcpCkpt = join(tmpDir, 'mcp-ckpt.json')
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.registerMcpFeedNode).toBe('function')
      expect(typeof amadeus.registerInteractiveStrategyNode).toBe('function')

      /* 1. MCP / daily external feed node: backfill -> salienceGate, inspect(cursor), idempotent outbound & R-6 secret block */
      let outboundExecutions = 0
      const mcpHandle = amadeus.registerMcpFeedNode!({
        nodeId: 'node.mcp.daily-feed',
        serverName: 'feishu-mail-calendar',
        checkpointPath: mcpCkpt,
        onOutboundAction: async (action: Record<string, unknown>) => {
          outboundExecutions += 1
          return { delivered: true, action }
        },
      }) as {
        nodeId: string
        ingestFeedItems: (items: Array<Record<string, unknown>>) => void
        dispose: () => void
      }

      const ignitions: Array<Record<string, unknown>> = []
      amadeus.subscribeSalienceIgnitions!((sig: Record<string, unknown>) => ignitions.push(sig))
      mcpHandle.ingestFeedItems([
        { itemId: 'msg-1', channel: 'lark', title: '日常同步', body: '下午三点评审 M2-G3 进度', urgent: false },
        { itemId: 'msg-2', channel: 'mail', title: '告警通知', body: 'CI staging error: 证书即将到期', urgent: true },
      ])
      expect(ignitions.some((i) => i.nodeId === 'node.mcp.daily-feed')).toBe(true)

      const page1 = (await amadeus.inspectNode!('node.mcp.daily-feed', { cursor: 0, maxItems: 1 })) as {
        ok: boolean
        cursor: number | null
        hasMore: boolean
        slice: { items: Array<{ itemId: string }> }
      }
      expect(page1.ok).toBe(true)
      expect(page1.slice.items.map((x) => x.itemId)).toEqual(['msg-1'])
      expect(page1.hasMore).toBe(true)

      /* Idempotent outbound action executed once; duplicate idempotencyKey does NOT re-send */
      const send1 = (await amadeus.controlNode!('node.mcp.daily-feed', {
        action: 'modulatePolicy',
        requestMessageId: 'req-mcp-send-1',
        policy: { outboundAction: { idempotencyKey: 'reply-msg-2', tool: 'lark_reply', text: '已收到，正在处理' } },
      })) as { ok: boolean }
      const send2 = (await amadeus.controlNode!('node.mcp.daily-feed', {
        action: 'modulatePolicy',
        requestMessageId: 'req-mcp-send-2',
        policy: { outboundAction: { idempotencyKey: 'reply-msg-2', tool: 'lark_reply', text: '已收到，正在处理' } },
      })) as { ok: boolean }
      expect(send1.ok).toBe(true)
      expect(send2.ok).toBe(true)
      expect(outboundExecutions).toBe(1)

      /* R-6 secret blocked mechanically */
      const secretReject = (await amadeus.controlNode!('node.mcp.daily-feed', {
        action: 'modulatePolicy',
        requestMessageId: 'req-mcp-sec',
        policy: { apiKey: 'sk-live-secret-should-fail-123456' },
      })) as { ok: boolean; error?: string }
      expect(secretReject.ok).toBe(false)

      /* 2. Persistent interactive strategy node: K7 live policy modulation + waiting-external + checkpoint resume zero replay */
      const stratHandle = amadeus.registerInteractiveStrategyNode!({
        nodeId: 'node.hetero.strategy-arena',
        arenaName: 'Go/Chess Continuous Strategy Session',
        checkpointPath: strategyCkpt,
        initialPolicy: { aggression: 0.4, depth: 3, cadenceMs: 500 },
      }) as {
        nodeId: string
        stepTurn: (input: { idempotencyKey: string; opponentMove?: string; critical?: boolean }) => Promise<Record<string, unknown>>
        dispose: () => void
      }

      const t1 = await stratHandle.stepTurn({ idempotencyKey: 'turn-1', opponentMove: 'D4', critical: true })
      expect(t1.ok).toBe(true)
      expect(ignitions.some((i) => i.nodeId === 'node.hetero.strategy-arena')).toBe(true)

      /* Live K7 modulation while running */
      const k7Res = (await amadeus.controlNode!('node.hetero.strategy-arena', {
        action: 'modulatePolicy',
        requestMessageId: 'req-k7-1',
        policy: { aggression: 0.85, depth: 5 },
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(k7Res.ok).toBe(true)
      expect(k7Res.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])

      const stratInsp = (await amadeus.inspectNode!('node.hetero.strategy-arena', {})) as {
        ok: boolean
        slice: { lifecycle: string; policy: { aggression: number; depth: number }; turnCursor: number }
      }
      expect(stratInsp.ok).toBe(true)
      expect(stratInsp.slice.lifecycle).toBe('waiting-external')
      expect(stratInsp.slice.policy.aggression).toBe(0.85)
      expect(stratInsp.slice.turnCursor).toBe(1)

      /* Cancel & drain -> R-1 quiescent */
      const stopRes = (await amadeus.controlNode!('node.hetero.strategy-arena', {
        action: 'cancelAndDrain',
        requestMessageId: 'req-stop-strat',
        reason: 'user-takeover',
      })) as { ok: boolean; receipts: Array<{ state: string }> }
      expect(stopRes.ok).toBe(true)
      expect(stopRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
      stratHandle.dispose()

      /* Restart from same checkpoint -> turnCursor=1 preserved and turn-1 is NOT replayed */
      const stratReloaded = amadeus.registerInteractiveStrategyNode!({
        nodeId: 'node.hetero.strategy-arena',
        arenaName: 'Go/Chess Continuous Strategy Session',
        checkpointPath: strategyCkpt,
      }) as {
        nodeId: string
        stepTurn: (input: { idempotencyKey: string; opponentMove?: string }) => Promise<{ replayed?: boolean; turnCursor: number }>
        dispose: () => void
      }
      const dupTurn = await stratReloaded.stepTurn({ idempotencyKey: 'turn-1', opponentMove: 'D4' })
      expect(dupTurn.replayed).toBe(true)
      expect(dupTurn.turnCursor).toBe(1)

      stratReloaded.dispose()
      mcpHandle.dispose()
    } finally {
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('G3-T3: High-freedom autonomous routing honors user DSH subagent model pool while choosing freely across direct/inspect/dsh-session/heterogeneous-node', async () => {
    const root = new Context()
    try {
      await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
      const amadeus = root.amadeus as unknown as Record<string, (...args: unknown[]) => unknown>
      expect(typeof amadeus.routeAutonomousTurn).toBe('function')

      const pool = [
        { provider: 'shanghaitech', model: 'deepseek-chat' },
        { provider: 'shanghaitech', model: 'kimi' },
      ]

      /* 1. Model chooses finely controlled ephemeral DSH session with allowed model */
      const rDsh = amadeus.routeAutonomousTurn!({
        preferredRoute: 'dsh-session',
        allowedModels: pool,
        requestedModel: { provider: 'shanghaitech', model: 'kimi' },
        sessionOptions: { agentPreset: 'amadeus-worker', ephemeral: true, autoArchiveOnComplete: true, mcpServers: ['github'] },
      }) as {
        ok: boolean
        route: string
        selectedModel: { provider: string; model: string }
        sessionOptions: { ephemeral: boolean; autoArchiveOnComplete: boolean; agentPreset: string }
      }
      expect(rDsh.ok).toBe(true)
      expect(rDsh.route).toBe('dsh-session')
      expect(rDsh.selectedModel).toEqual({ provider: 'shanghaitech', model: 'kimi' })
      expect(rDsh.sessionOptions.ephemeral).toBe(true)
      expect(rDsh.sessionOptions.autoArchiveOnComplete).toBe(true)

      /* 2. Requested model outside user whitelist falls back cleanly to pool (R-5 guard, never violates whitelist) */
      const rFallback = amadeus.routeAutonomousTurn!({
        preferredRoute: 'dsh-session',
        allowedModels: pool,
        requestedModel: { provider: 'unauthorized-vendor', model: 'rogue-99b' },
      }) as {
        ok: boolean
        selectedModel: { provider: string; model: string }
        rejectedRequestedModel: { provider: string; model: string } | null
      }
      expect(rFallback.ok).toBe(true)
      expect(rFallback.selectedModel).toEqual({ provider: 'shanghaitech', model: 'deepseek-chat' })
      expect(rFallback.rejectedRequestedModel?.model).toBe('rogue-99b')

      /* 3. Model freely selects heterogeneous-node or spotlight-inspect or foreground-direct */
      const rHetero = amadeus.routeAutonomousTurn!({
        preferredRoute: 'heterogeneous-node',
        targetNodeId: 'node.hetero.strategy-arena',
        allowedModels: pool,
      }) as { ok: boolean; route: string; targetNodeId: string }
      expect(rHetero.ok).toBe(true)
      expect(rHetero.route).toBe('heterogeneous-node')
      expect(rHetero.targetNodeId).toBe('node.hetero.strategy-arena')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G3-T4: client.js merges Focus Viewport into Topology Network Status and mounts BOTH topology & timeline onto DSH native right sidebar (sidebarRightTabs + sidebar.right.pane.tab)', () => {
    const clientCode = readFileSync(CLIENT_JS_PATH, 'utf8')
    const registeredRightTabs: Array<Record<string, unknown>> = []
    const registeredSlots: Array<{ meta: Record<string, unknown>; component: unknown }> = []
    const loadedRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }

    const mockReact = {
      createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        type,
        props: { ...(props ?? {}), children },
      }),
      Fragment: 'Fragment',
      useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn: unknown) => fn,
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
    }
    const mockDocument = {
      head: { appendChild: () => {} },
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '', style: {}, setAttribute() {}, remove() {} }),
      querySelectorAll: () => [],
    }
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
            loadedRef.current = def.factory((id) => (id === 'react' ? mockReact : {}))
          },
        },
        location: { origin: 'http://127.0.0.1:18420' },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      document: mockDocument,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
      console,
    }
    vm.runInNewContext(clientCode, sandbox)
    expect(loadedRef.current?.apply).toBeTypeOf('function')

    const mockCtx = {
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: Record<string, unknown>, component: unknown) => {
          registeredSlots.push({ meta, component })
          return () => {}
        },
      },
      sidebarRightTabs: {
        register: (def: Record<string, unknown>) => {
          registeredRightTabs.push(def)
          return () => {}
        },
      },
      get: (name: string) => (name === 'sidebarRightTabs' ? mockCtx.sidebarRightTabs : null),
      effect: (fn: () => unknown) => {
        fn()
      },
    }
    loadedRef.current!.apply!(mockCtx)

    /* 1. Both amadeus-topology (with Focus Viewport) and amadeus-timeline are registered in DSH native sidebarRightTabs */
    const tabIds = registeredRightTabs.map((t) => String(t.id || ''))
    expect(tabIds).toContain('amadeus-topology')
    expect(tabIds).toContain('amadeus-timeline')

    /* 2. Stage 2 DSH native sidebar.right.pane.tab slot registrations exist for both */
    const rightPaneKeys = registeredSlots
      .filter((s) => s.meta.name === 'sidebar.right.pane.tab')
      .map((s) => String(s.meta.key || ''))
    expect(rightPaneKeys).toContain('amadeus-topology')
    expect(rightPaneKeys).toContain('amadeus-timeline')

    /* 3. Focus Viewport is integrated inside Topology Network Status (with pause/resume/takeover/drain actions), reusing DSH theme & font tokens */
    expect(clientCode).toContain('Focus Viewport')
    expect(clientCode).toContain('amadeus-topology')
    expect(clientCode).toContain('amadeus-timeline')
    expect(clientCode).toContain('/amadeus-studio/api/nodes/control')
    expect(clientCode).toContain('--dsw-alias-bg-layer-1')
  })
})
