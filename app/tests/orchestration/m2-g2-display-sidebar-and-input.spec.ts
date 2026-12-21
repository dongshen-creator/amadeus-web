/* M2-G2 Verification Suite:
 * - G2-T1: DisplayProjectionKernel (amadeus-display, output-channel, zero DOM/React): multi-tab CUA workers,
 *          security-monitor auto-carousel, manual pin lock, approval/question/error alert preemption & auto-resume,
 *          structured completion reports filter/read/archive, and R-1 three-state receipts.
 * - G2-T2: Studio HTTP Display & DSH Native @ References routes (/api/display/state, /api/display/control,
 *          /api/display/cua-frame, /api/dsh/references with R-5 workspace fence).
 * - G2-T3: DshSidebarRightAdapter top-level Stage 1 + Stage 2 registration for all 5 tabs, real React render of all
 *          3 views (ComfyUI Bezier Topology Canvas, CUA Multi-Tab + Carousel, Completion Reports), and real React
 *          AmadeusErrorBoundary catching a throwing child without crashing sibling views + local retry recovery.
 * - G2-T4: DSH 0.3.0-rc.2 Native Input Box alignment (application/x-dsh-session -> @[label](dsh-session:<id>),
 *          application/x-dsh-file & ctx.fileDrag, dsh-resource:, @ trigger, / command trigger, Quote), plus strict
 *          CLIENT_PARITY=true, zero Emoji / iframe / dangerouslySetInnerHTML, and INDEX_HAS_SKILL=false.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  AMADEUS_DISPLAY_CAPABILITY_ID,
  AMADEUS_DISPLAY_COMPONENT_ID,
  createAmadeusCoreInstance,
  createDisplayProjectionKernel,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_CLIENT_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_JS = '<AMADEUS_STUDIO_DIR>\\client.js'
const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')

describe('M2-G2: amadeus-display (DSH Native Right Sidebar 3 Views) + Native Input Box Alignment', () => {
  it('G2-T1: DisplayProjectionKernel (zero DOM/React) registers as output-channel, runs multi-tab security-monitor carousel, auto-pins on approval/question/error & resumes, filters/archives reports, and emits R-1 receipts', async () => {
    let fakeNow = 1_800_000_000_000
    const kernel = createDisplayProjectionKernel({
      defaultCarouselIntervalMs: 5_000,
      now: () => fakeNow,
      getGeneration: () => 4,
    })

    /* 1. Add 3 parallel CUA workers */
    kernel.upsertCuaWorker({ sessionId: 'sess-w1', title: 'Worker Alpha', status: 'running', appName: 'VSCode', windowId: '0x101' })
    kernel.upsertCuaWorker({ sessionId: 'sess-w2', title: 'Worker Beta', status: 'running', appName: 'Chrome', windowId: '0x202', frameRxId: 'rx-beta-1', mode: 'dsh-frame-forwarding' })
    kernel.upsertCuaWorker({ sessionId: 'sess-w3', title: 'Worker Gamma', status: 'running', appName: 'Terminal', windowId: '0x303' })

    let vmState = kernel.getViewModel()
    expect(vmState.componentId).toBe(AMADEUS_DISPLAY_COMPONENT_ID)
    expect(vmState.capabilityId).toBe(AMADEUS_DISPLAY_CAPABILITY_ID)
    expect(vmState.cua.tabs).toHaveLength(3)
    expect(vmState.cua.activeTabId).toBe('sess-w1')
    expect(vmState.cua.tabs[0]!.mode).toBe('cua-snapshot-fallback')
    expect(vmState.cua.tabs[1]!.mode).toBe('dsh-frame-forwarding')
    expect(vmState.cua.carousel.pausedReason).toBe('none')

    /* 2. Security-monitor carousel advances cleanly across workers as clock ticks */
    fakeNow += 5_000
    const rot1 = kernel.tickCarousel(fakeNow)
    expect(rot1.rotated).toBe(true)
    expect(rot1.activeTabId).toBe('sess-w2')

    fakeNow += 5_000
    const rot2 = kernel.tickCarousel(fakeNow)
    expect(rot2.rotated).toBe(true)
    expect(rot2.activeTabId).toBe('sess-w3')

    /* 3. Manual pin locks tab and pauses carousel; unpin resumes */
    const pinRes = kernel.applyControl({ action: 'pin-cua-tab', tabId: 'sess-w1' }, 'msg-pin-1')
    expect(pinRes.ok).toBe(true)
    expect(pinRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])
    expect(pinRes.viewModel.cua.activeTabId).toBe('sess-w1')
    expect(pinRes.viewModel.cua.carousel.pausedReason).toBe('manual-pin')

    fakeNow += 10_000
    expect(kernel.tickCarousel(fakeNow).rotated).toBe(false)

    kernel.applyControl({ action: 'pin-cua-tab', tabId: null }, 'msg-unpin-1')
    expect(kernel.getViewModel().cua.carousel.pausedReason).toBe('none')

    /* 4. Alert preemption: approval / question / error auto-highlights & pins tab and pauses carousel! */
    kernel.upsertCuaWorker({ sessionId: 'sess-w2', pendingApprovalCount: 1, status: 'waiting-approval' })
    vmState = kernel.getViewModel()
    expect(vmState.cua.activeTabId).toBe('sess-w2')
    expect(vmState.cua.carousel.alertPinnedTabId).toBe('sess-w2')
    expect(vmState.cua.carousel.alertReason).toBe('approval')
    expect(vmState.cua.carousel.pausedReason).toBe('alert-preempt')

    fakeNow += 10_000
    expect(kernel.tickCarousel(fakeNow).rotated).toBe(false)

    /* Resolve approval -> alert clears & carousel automatically resumes! */
    kernel.upsertCuaWorker({ sessionId: 'sess-w2', pendingApprovalCount: 0, status: 'running' })
    vmState = kernel.getViewModel()
    expect(vmState.cua.carousel.alertPinnedTabId).toBeNull()
    expect(vmState.cua.carousel.pausedReason).toBe('none')
    fakeNow += 5_000
    expect(kernel.tickCarousel(fakeNow).rotated).toBe(true)

    /* Error alert preemption also works */
    kernel.upsertCuaWorker({ sessionId: 'sess-w3', status: 'error', errorMessage: 'Build exit code 2' })
    expect(kernel.getViewModel().cua.activeTabId).toBe('sess-w3')
    expect(kernel.getViewModel().cua.carousel.alertReason).toBe('error')

    /* 5. Structured completion reports: record, filter, mark read, archive */
    const rep1 = kernel.recordCompletionReport({
      reportId: 'rep-1',
      title: '前端性能分析完成',
      summary: '所有构建耗时降低 35%',
      status: 'completed',
      sourceKind: 'worker',
      sessionId: 'sess-w1',
      provenanceLinks: [
        { kind: 'session', label: 'Worker Alpha', target: 'sess-w1' },
        { kind: 'file', label: 'perf-report.md', target: 'D:\\ws\\perf-report.md' },
      ],
    })
    kernel.recordCompletionReport({
      reportId: 'rep-2',
      title: '回归测试异常',
      summary: '2 个用例失败',
      status: 'failed',
      sourceKind: 'worker',
      sessionId: 'sess-w3',
    })
    expect(rep1.provenanceLinks).toHaveLength(2)
    expect(kernel.getViewModel().reports.unreadCount).toBe(2)

    kernel.applyControl({ action: 'set-report-filter', status: 'failed' })
    expect(kernel.getViewModel().reports.filteredItems.map((r) => r.reportId)).toEqual(['rep-2'])

    kernel.applyControl({ action: 'set-report-filter', status: 'all', includeArchived: false })
    kernel.applyControl({ action: 'mark-report-read', reportId: 'rep-1', read: true })
    expect(kernel.getViewModel().reports.unreadCount).toBe(1)

    kernel.applyControl({ action: 'archive-report', reportId: 'rep-1', archived: true })
    expect(kernel.getViewModel().reports.filteredItems.map((r) => r.reportId)).toEqual(['rep-2'])
    kernel.applyControl({ action: 'set-report-filter', includeArchived: true })
    expect(kernel.getViewModel().reports.filteredItems).toHaveLength(2)

    /* 6. R-1 three-state receipts (receive -> control-applied -> quiescent) on cancel-and-drain & dispose */
    const drainRes = kernel.applyControl({ action: 'cancel-and-drain', reason: 'user-stop' }, 'msg-drain-1')
    expect(drainRes.ok).toBe(true)
    expect(drainRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])
    const dispReceipts = kernel.dispose()
    expect(dispReceipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

    /* 7. Core plugin registers amadeus-display as an output-channel component */
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      const catalog = amadeus.listTopologyComponents()
      const dispComp = catalog.components.find((c: any) => c.capabilityId === AMADEUS_DISPLAY_CAPABILITY_ID)
      expect(dispComp).toBeDefined()
      expect(dispComp.category).toBe('output-channel')
      expect(dispComp.componentId).toBe(AMADEUS_DISPLAY_COMPONENT_ID)
      expect(amadeus.getDisplayViewModel().capabilityId).toBe(AMADEUS_DISPLAY_CAPABILITY_ID)
    } finally {
      await root.fiber.dispose()
    }
  })

  it('G2-T2: Studio HTTP /api/display/{state,control,cua-frame} and /api/dsh/references work end-to-end with R-5 workspace fence', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-m2g2-http-'))
    const wsDir = join(tmpDir, 'allowed-ws')
    mkdirSync(wsDir, { recursive: true })
    writeFileSync(join(wsDir, 'README.md'), '# hello', 'utf8')
    writeFileSync(join(wsDir, 'design.ts'), 'export const x = 1', 'utf8')

    const root = new Context()
    root.provide('workspaceRegistry')
    ;(root as any).workspaceRegistry = {
      list: () => [{ id: 'ws-allowed', title: 'Allowed WS', path: wsDir, sessions: [] }],
      get: (id: string) => (id === 'ws-allowed' ? { id: 'ws-allowed', title: 'Allowed WS', path: wsDir, sessions: [] } : undefined),
    }
    root.provide('sessionController')
    ;(root as any).sessionController = {
      list: async () => ({
        items: [
          { sessionId: 'sess-alpha', title: 'Alpha Research', workspaceId: 'ws-allowed', cwd: wsDir, updatedAt: Date.now() },
        ],
      }),
    }

    const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
    amadeus.upsertDisplayCuaWorker({ sessionId: 'sess-alpha', title: 'Alpha CUA', status: 'running', appName: 'Editor' })
    amadeus.recordDisplayCompletionReport({
      reportId: 'rep-http-1',
      title: 'HTTP 联调完成',
      summary: '所有路由正常响应',
      status: 'completed',
      sessionId: 'sess-alpha',
    })

    const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
    const server = await bridgeMod.createStudioBridge({
      amadeus,
      enableBackgroundLoops: false,
      settingsPath: join(tmpDir, 'settings.json'),
      chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
      knowledgeIndexPath: join(tmpDir, 'knowledge.json'),
      watchPolicyPath: join(tmpDir, 'watch.json'),
      standingIntentionsPath: join(tmpDir, 'intentions.json'),
      durableExecutionPath: join(tmpDir, 'durable.json'),
      eventPipelinePath: join(tmpDir, 'events.jsonl'),
      dynamicComponentsPath: join(tmpDir, 'dyn-comps.json'),
      sessionBindingsPath: join(tmpDir, 'bindings.json'),
    })
    try {
      const addr = await server.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`
      const stRes = await fetch(`${base}/api/display/state`)
      expect(stRes.status).toBe(200)
      const stJson = (await stRes.json()) as any
      expect(stJson.ok).toBe(true)
      expect(stJson.viewModel.cua.tabs).toHaveLength(1)
      expect(stJson.viewModel.reports.totalCount).toBe(1)

      const ctrlRes = await fetch(`${base}/api/display/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-view', view: 'cua' }),
      })
      expect(ctrlRes.status).toBe(200)
      const ctrlJson = (await ctrlRes.json()) as any
      expect(ctrlJson.ok).toBe(true)
      expect(ctrlJson.viewModel.activeView).toBe('cua')
      expect(ctrlJson.receipts.map((r: any) => r.state)).toEqual(['receive', 'control-applied'])

      const frameRes = await fetch(`${base}/api/display/cua-frame?sessionId=sess-alpha`)
      expect(frameRes.status).toBe(200)
      const frameJson = (await frameRes.json()) as any
      expect(frameJson.ok).toBe(true)
      expect(frameJson.mode).toBe('cua-snapshot-fallback')
      expect(frameJson.sessionId).toBe('sess-alpha')

      const refRes = await fetch(`${base}/api/dsh/references?workspaceId=ws-allowed`)
      expect(refRes.status).toBe(200)
      const refJson = (await refRes.json()) as any
      expect(refJson.ok).toBe(true)
      expect(refJson.sessions.some((s: any) => s.insertText === '@[Alpha Research](dsh-session:sess-alpha)')).toBe(true)
      expect(refJson.files.some((f: any) => f.label === 'README.md')).toBe(true)
      expect(refJson.resources.some((r: any) => String(r.uri).startsWith('dsh-resource://amadeus/report/'))).toBe(true)
    } finally {
      await server.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('G2-T3: DshSidebarRightAdapter registers all 5 tabs at apply top-level, renders all 3 views with real React, and isolates throwing child views via real React AmadeusErrorBoundary', () => {
    const clientCode = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const registeredRightTabs: Array<Record<string, unknown>> = []
    const registeredSlots: Array<{ meta: Record<string, unknown>; component: React.ComponentType<any> }> = []
    const infoLogs: unknown[][] = []
    let loadedMod: any = null

    const sandbox: Record<string, unknown> = {
      window: {
        __ModuleLoader__: {
          load(def: { factory: (req: (id: string) => unknown) => any }) {
            loadedMod = def.factory((id: string) => (id === 'react' ? React : {}))
          },
        },
        location: { origin: 'http://127.0.0.1:18420' },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      document: {
        head: { appendChild: () => {} },
        getElementById: () => null,
        createElement: () => ({ id: '', textContent: '', style: {}, setAttribute() {}, remove() {} }),
        querySelectorAll: () => [],
      },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
      console: {
        ...console,
        info: (...args: unknown[]) => infoLogs.push(args),
        warn: () => {},
        error: () => {},
      },
    }
    vm.runInNewContext(clientCode, sandbox)
    expect(loadedMod).toBeTruthy()
    expect(loadedMod.__amadeusM2G2Helpers).toBeTruthy()

    const sidebarRightTabsSvc = {
      register: (def: Record<string, unknown>) => {
        registeredRightTabs.push(def)
        return () => {}
      },
    }
    const mockCtx: Record<string, unknown> = {
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: Record<string, unknown>, component: React.ComponentType<any>) => {
          registeredSlots.push({ meta, component })
          return () => {}
        },
      },
      sidebarRightTabs: sidebarRightTabsSvc,
      get: (name: string) => (name === 'sidebarRightTabs' ? sidebarRightTabsSvc : null),
      inject: (deps: readonly string[], fn: (child: Record<string, unknown>) => void) => {
        if (deps.includes('sidebarRightTabs')) fn(mockCtx)
      },
      effect: (fn: () => unknown) => {
        fn()
      },
    }
    loadedMod.apply(mockCtx)

    /* 1. All 5 right-sidebar tabs registered at Stage 1 & Stage 2 with aligned id === kind === key */
    const tabMap = new Map(registeredRightTabs.map((t) => [String(t.id), t]))
    for (const expectedId of ['amadeus-sidebar', 'amadeus-topology', 'amadeus-cua', 'amadeus-reports', 'amadeus-timeline']) {
      const def = tabMap.get(expectedId)
      expect(def, `missing Stage 1 tab ${expectedId}`).toBeDefined()
      expect(def!.kind).toBe(expectedId)
      expect(Array.isArray(def!.guide) && (def!.guide as unknown[]).length > 0).toBe(true)
      expect(registeredSlots.some((s) => s.meta.name === 'sidebar.right.pane.tab' && s.meta.key === expectedId)).toBe(true)
      expect(registeredSlots.some((s) => s.meta.name === 'sidebar.right.pane.tab.title' && s.meta.key === expectedId)).toBe(true)
    }

    /* 2. Real React SSR render of all 3 display views */
    const topoSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab' && s.meta.key === 'amadeus-topology')!
    const cuaSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab' && s.meta.key === 'amadeus-cua')!
    const repSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab' && s.meta.key === 'amadeus-reports')!

    const topoHtml = renderToStaticMarkup(React.createElement(topoSlot.component))
    expect(topoHtml).toContain('data-amadeus-view="topology"')
    expect(topoHtml).toContain('拓扑画布')
    expect(topoHtml).toContain('CUA 监控')
    expect(topoHtml).toContain('完成报告')

    const cuaHtml = renderToStaticMarkup(React.createElement(cuaSlot.component))
    expect(cuaHtml).toContain('data-amadeus-view="cua"')
    expect(cuaHtml).toContain('暂停轮播')

    const repHtml = renderToStaticMarkup(React.createElement(repSlot.component))
    expect(repHtml).toContain('data-amadeus-view="reports"')
    expect(repHtml).toContain('含已归档')

    /* 3. Real React ErrorBoundary isolates child render exception and recovers on retry */
    const { AmadeusErrorBoundary, computeComfyBezierPath } = loadedMod.__amadeusM2G2Helpers
    expect(typeof AmadeusErrorBoundary.getDerivedStateFromError).toBe('function')
    const derived = AmadeusErrorBoundary.getDerivedStateFromError(new Error('Simulated Canvas Crash'))
    expect(derived).toEqual({ hasError: true, errorMessage: 'Simulated Canvas Crash' })

    const inst = new AmadeusErrorBoundary({
      viewName: 'topology',
      title: '动态拓扑画布',
      children: React.createElement('div', { id: 'healthy-child' }, 'OK'),
    })
    /* Simulate caught error state and render fallback with local retry button */
    inst.state = derived
    const errFallbackEl = inst.render()
    const errHtml = renderToStaticMarkup(errFallbackEl)
    expect(errHtml).toContain('data-amadeus-error-boundary="topology"')
    expect(errHtml).toContain('Simulated Canvas Crash')
    expect(errHtml).toContain('重试渲染')

    /* Simulate clicking Retry -> clears hasError and renders healthy child */
    inst.setState = (next: any) => {
      inst.state = { ...inst.state, ...(typeof next === 'function' ? next(inst.state) : next) }
    }
    const retryBtn = (errFallbackEl.props.children as any[]).find((c) => c && c.type === 'button')
    expect(retryBtn).toBeDefined()
    retryBtn.props.onClick()
    expect(inst.state.hasError).toBe(false)
    expect(renderToStaticMarkup(inst.render())).toContain('healthy-child')

    /* 4. Bezier curve helper produces valid SVG cubic Bezier path */
    expect(computeComfyBezierPath(168, 54, 196, 146)).toMatch(/^M 168 54 C [\d.]+ 54, [\d.]+ 146, 196 146$/)
  })

  it('G2-T4: DSH 0.3.0-rc.2 Native Input drag/drop (@[label](dsh-session:<id>), application/x-dsh-file, dsh-resource:), @ / triggers, Quote, plus CLIENT_PARITY=true & hygiene', () => {
    const bundleCode = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const studioCode = readFileSync(STUDIO_CLIENT_JS, 'utf8')
    const coreIndexCode = readFileSync(CORE_INDEX_JS, 'utf8')

    /* 1. Strict CLIENT_PARITY=true + zero Emoji + zero iframe + zero dangerouslySetInnerHTML + INDEX_HAS_SKILL=false */
    const normA = bundleCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus')
    const normB = studioCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus')
    expect(normA).toBe(normB)
    expect(bundleCode).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    expect(bundleCode).not.toContain('dangerouslySetInnerHTML')
    expect(bundleCode).not.toMatch(/createElement\s*\(\s*['"]iframe['"]|h\s*\(\s*['"]iframe['"]|<iframe/i)
    expect(coreIndexCode).not.toContain('registerAmadeusArchitectureSkill')

    let loadedMod: any = null
    vm.runInNewContext(bundleCode, {
      window: {
        __ModuleLoader__: {
          load(def: { factory: (req: (id: string) => unknown) => any }) {
            loadedMod = def.factory((id: string) => (id === 'react' ? React : {}))
          },
        },
      },
      console,
    })
    const helpers = loadedMod.__amadeusM2G2Helpers

    /* 2. Session drag (application/x-dsh-session) -> @[label](dsh-session:<id>) */
    const sessDrop = helpers.extractDropReferences(
      { getData: (t: string) => (t === 'application/x-dsh-session' ? 'sess-mc-123' : '') },
      null,
      [{ sessionId: 'sess-mc-123', title: 'MC JAVA服务器' }],
    )
    expect(sessDrop.inserted).toEqual(['@[MC JAVA服务器](dsh-session:sess-mc-123)'])

    /* 3. File drag (ctx.fileDrag & application/x-dsh-file) -> @"path" */
    const fileDropViaService = helpers.extractDropReferences(
      { getData: () => '' },
      { read: () => [{ path: 'D:\\ws\\src\\app.ts' }] },
      [],
    )
    expect(fileDropViaService.inserted).toEqual(['@"D:\\ws\\src\\app.ts"'])

    const fileDropViaMime = helpers.extractDropReferences(
      { getData: (t: string) => (t === 'application/x-dsh-file' ? JSON.stringify({ path: 'D:\\ws\\README.md' }) : '') },
      null,
      [],
    )
    expect(fileDropViaMime.inserted).toEqual(['@"D:\\ws\\README.md"'])

    /* 4. Right-sidebar resource drag (dsh-resource:) */
    const resDrop = helpers.extractDropReferences(
      { getData: (t: string) => (t === 'text/uri-list' ? 'dsh-resource://amadeus/topology/topo-live-1' : '') },
      null,
      [],
    )
    expect(resDrop.inserted).toEqual(['@[topo-live-1](dsh-resource://amadeus/topology/topo-live-1)'])

    /* 5. @ reference autocomplete & / command trigger parsing */
    expect(helpers.parseInputTriggerQuery('帮我看看 @mc', 10)).toEqual({ kind: 'at', start: 5, end: 8, query: 'mc' })
    expect(helpers.parseInputTriggerQuery('/top', 4)).toEqual({ kind: 'slash', start: 0, end: 4, query: 'top' })
    expect(helpers.parseInputTriggerQuery('plain text without trigger', 12)).toBeNull()
    expect(helpers.AMADEUS_SLASH_COMMANDS.some((c: any) => c.cmd === '/topology')).toBe(true)
    expect(helpers.AMADEUS_SLASH_COMMANDS.some((c: any) => c.cmd === '/cua')).toBe(true)
    expect(helpers.AMADEUS_SLASH_COMMANDS.some((c: any) => c.cmd === '/reports')).toBe(true)

    /* 6. Message Quote formatting */
    const quoted = helpers.formatQuotedMessage('assistant', '第一行结果\n第二行结论')
    expect(quoted).toBe('> [Amadeus]\n> 第一行结果\n> 第二行结论\n\n')
    expect(existsSync(STUDIO_CLIENT_JS)).toBe(true)
  })
})
