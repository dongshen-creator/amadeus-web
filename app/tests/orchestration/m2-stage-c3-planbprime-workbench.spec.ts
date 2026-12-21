/* M2 Stage C · Phase C3 Verification Suite:
 * Plan B′ 4-Zone Minimal Subject Workbench + Attention Discipline + Honest One-Click Native Session Handoff
 * + Real R-1 Receipt Controls + Single-Zone ErrorBoundary Isolation + Host-Resident Unmount Safety
 * + Retirement of Cross-Panel `rightbar.session` Mirroring.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  buildPlanBPrimeWorkbenchProjection,
  createAmadeusCoreInstance,
  createDisplayProjectionKernel,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_CLIENT_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_JS = '<AMADEUS_STUDIO_DIR>\\client.js'
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')

function loadClientModule(code: string) {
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
    console: { ...console, info: () => {}, warn: () => {}, error: () => {} },
  }
  vm.runInNewContext(code, sandbox)
  return loadedMod
}

describe('M2 Stage C3: Plan B′ 4-Zone Subject Workbench & Cross-Panel Rightbar Retirement', () => {
  it('C3-T1: DisplayProjectionKernel enforces attention discipline (GW attention != User UI attention) and projects 4 Plan B′ zones', () => {
    let fakeNow = 1_900_000_000_000
    const kernel = createDisplayProjectionKernel({
      now: () => fakeNow,
      getGeneration: () => 7,
    })

    kernel.recordCompletionReport({
      reportId: 'rep-c3-1',
      title: '代码核验完成',
      summary: '全部 138 套件绿灯',
      status: 'completed',
      sourceKind: 'topology',
      sessionId: 'sess-worker-1',
      provenanceLinks: [{ kind: 'session', label: 'Worker-1', target: 'sess-worker-1' }],
    })

    /* Default state: professional drawers collapsed ('none'), not pinned */
    const initVm = kernel.getViewModel()
    expect(initVm.workbench.activeDrawer).toBe('none')
    expect(initVm.workbench.pinnedView).toBeNull()
    expect(initVm.workbench.manualFocusLocked).toBe(false)

    /* Pin user view to reports and open CUA drawer manually */
    const pinRes = kernel.applyControl({ action: 'pin-view', view: 'reports' }, 'msg-pin-view')
    expect(pinRes.ok).toBe(true)
    expect(pinRes.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied'])
    expect(pinRes.viewModel.workbench.pinnedView).toBe('reports')
    expect(pinRes.viewModel.workbench.manualFocusLocked).toBe(true)

    const drawerRes = kernel.applyControl({ action: 'set-drawer', drawer: 'cua' }, 'msg-drawer-cua')
    expect(drawerRes.ok).toBe(true)
    expect(drawerRes.viewModel.workbench.activeDrawer).toBe('cua')

    /* Ordinary GW spotlight shift MUST NOT hijack pinned user view or drawer! */
    const hintRes = kernel.applyControl(
      {
        action: 'apply-spotlight-hint',
        hint: {
          targetKind: 'topology',
          targetId: 'topo-bg-watch',
          label: '后台视觉盯梢',
          priority: 'normal',
          reason: 'routine-salience-shift',
        },
      },
      'msg-spot-1',
    )
    expect(hintRes.ok).toBe(true)
    expect(hintRes.viewModel.activeView).toBe('reports')
    expect(hintRes.viewModel.workbench.activeDrawer).toBe('cua')
    expect(hintRes.viewModel.workbench.lastSpotlightHintIgnored).toBe(true)
    expect(hintRes.viewModel.workbench.focusedTargetId).toBeNull()

    /* Even after unpinning, ordinary spotlight shift records focus passively WITHOUT opening professional drawers */
    kernel.applyControl({ action: 'unpin-view' }, 'msg-unpin')
    kernel.applyControl({ action: 'set-drawer', drawer: 'none' }, 'msg-close-drawer')
    const hintUnpinned = kernel.applyControl(
      {
        action: 'apply-spotlight-hint',
        hint: { targetKind: 'session', targetId: 'sess-bg-2', priority: 'normal', reason: 'bg-progress' },
      },
      'msg-spot-2',
    )
    expect(hintUnpinned.viewModel.workbench.lastSpotlightHintIgnored).toBe(false)
    expect(hintUnpinned.viewModel.workbench.focusedTargetId).toBe('sess-bg-2')
    expect(hintUnpinned.viewModel.workbench.activeDrawer).toBe('none')

    /* 4-zone Plan B′ workbench projection helper */
    const proj = buildPlanBPrimeWorkbenchProjection({
      viewModel: kernel.getViewModel(),
      stage: { personaTitle: 'Amadeus', speaking: false, voiceCallActive: true, assistantText: '我在。', canBargeIn: false },
      pendingApprovals: [
        { approvalId: 'ap-1', title: '允许运行构建命令', detail: 'npm run build', sessionId: 'sess-worker-1', createdAt: fakeNow },
      ],
      pendingQuestions: [
        { questionId: 'q-1', prompt: '选择部署目标环境', sessionId: 'sess-worker-2', createdAt: fakeNow },
      ],
      conflicts: [{ conflictId: 'cf-1', summary: '工作空间意图冲突', sessionId: 'sess-router' }],
      activities: [
        {
          id: 'topo-live-1',
          kind: 'topology',
          title: '跨渠道监控拓扑',
          status: 'active',
          healthState: 'healthy',
          runMode: 'continuous',
          sessionId: 'sess-worker-1',
          topologyId: 'topo-live-1',
          canControl: true,
        },
      ],
    })
    expect(proj.stage.assistantText).toBe('我在。')
    expect(proj.decisions).toHaveLength(3)
    expect(proj.inProgress).toHaveLength(1)
    expect(proj.verifiedResults).toHaveLength(1)
    expect(proj.verifiedResults[0]!.reportId).toBe('rep-c3-1')
  })

  it('C3-T2: AmadeusPlanBPrimeWorkbench renders 4 zones with collapsed expert drawers and isolates single-zone render crash via AmadeusErrorBoundary', async () => {
    const code = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const mod = loadClientModule(code)
    const { AmadeusPlanBPrimeWorkbench } = mod.__amadeusM2G2Helpers
    expect(typeof AmadeusPlanBPrimeWorkbench).toBe('function')

    const baseProps = {
      stage: { personaTitle: 'Amadeus', speaking: true, voiceCallActive: true, assistantText: '正在同步检查结果。', canBargeIn: true },
      decisions: [
        { id: 'ap-1', kind: 'approval', title: '确认写入文件', detail: '允许修改配置', sessionId: 'sess-d1' },
      ],
      inProgress: [
        { id: 'topo-1', kind: 'topology', title: '常驻事件管线', status: 'active', healthState: 'healthy', topologyId: 'topo-1', sessionId: 'sess-w1', canControl: true },
      ],
      verifiedResults: [
        { reportId: 'rep-1', title: '核验报告', summary: '测试 100% 通过', status: 'completed', sessionId: 'sess-w1', provenanceLinks: [{ kind: 'session', label: 'Worker', target: 'sess-w1' }] },
      ],
    }

    /* 1. Default render: 4 high-value zones present, expert drawers collapsed ('none') */
    const html = renderToStaticMarkup(React.createElement(AmadeusPlanBPrimeWorkbench, baseProps))
    expect(html).toContain('data-planb-workbench="true"')
    expect(html).toContain('data-planb-drawer="none"')
    expect(html).toContain('data-planb-zone="stage"')
    expect(html).toContain('data-planb-zone="decisions"')
    expect(html).toContain('data-planb-zone="in-progress"')
    expect(html).toContain('data-planb-zone="verified-results"')
    expect(html).toContain('日常交互与人格舞台')
    expect(html).toContain('需要你决定')
    expect(html).toContain('正在进行')
    expect(html).toContain('最近已核验结果与证据')
    expect(html).not.toContain('data-planb-drawer-open="topology"')
    expect(html).not.toContain('data-planb-drawer-open="cua"')

    /* 2. Real JSDOM mount: single-zone crash isolated while all 3 sibling zones stay alive + drawer toggle works */
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:18420/' })
    const prevWin = (globalThis as any).window
    const prevDoc = (globalThis as any).document
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as any).window = dom.window
    ;(globalThis as any).document = dom.window.document
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const origErr = console.error
    console.error = () => {}
    const rootUi = createRoot(dom.window.document.getElementById('root')!)
    try {
      const CrashingZone = () => {
        throw new Error('Simulated Zone 2 Render Crash')
      }
      await act(async () => {
        rootUi.render(
          React.createElement(AmadeusPlanBPrimeWorkbench, {
            ...baseProps,
            renderDecisionsOverride: CrashingZone,
          }),
        )
      })
      const container = dom.window.document.getElementById('root')!
      /* Zone 2 isolated into ErrorBoundary */
      expect(container.innerHTML).toContain('data-amadeus-error-boundary="planb-decisions"')
      expect(container.innerHTML).toContain('Simulated Zone 2 Render Crash')
      /* Sibling zones 1, 3, 4 survived intact! */
      expect(container.innerHTML).toContain('正在同步检查结果。')
      expect(container.innerHTML).toContain('常驻事件管线')
      expect(container.innerHTML).toContain('测试 100% 通过')

      /* Open expert topology drawer on demand */
      const topoBtn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').includes('拓扑画布')) as HTMLButtonElement | undefined
      expect(topoBtn).toBeDefined()
      await act(async () => {
        topoBtn!.click()
      })
      expect(container.innerHTML).toContain('data-planb-drawer="topology"')
    } finally {
      await act(async () => {
        rootUi.unmount()
      })
      console.error = origErr
      ;(globalThis as any).window = prevWin
      ;(globalThis as any).document = prevDoc
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })

  it('C3-T3: Control actions (pause/mute/resume/stop) render real R-1 receipts and NEVER fake optimistic success on backend failure', async () => {
    const code = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const mod = loadClientModule(code)
    const { AmadeusPlanBPrimeWorkbench } = mod.__amadeusM2G2Helpers

    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:18420/' })
    const prevWin = (globalThis as any).window
    const prevDoc = (globalThis as any).document
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as any).window = dom.window
    ;(globalThis as any).document = dom.window.document
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const rootUi = createRoot(dom.window.document.getElementById('root')!)

    const calls: Array<{ id: string; action: string }> = []
    let nextResponse: any = { ok: false, error: 'backend-refused-pause', receipts: [{ state: 'receive' }] }

    try {
      await act(async () => {
        rootUi.render(
          React.createElement(AmadeusPlanBPrimeWorkbench, {
            inProgress: [
              { id: 'topo-ctrl-1', kind: 'topology', title: '受控活动', status: 'active', topologyId: 'topo-ctrl-1', sessionId: 'sess-c1', canControl: true },
            ],
            onControlAction: async (item: any, action: string) => {
              calls.push({ id: item.id, action })
              return nextResponse
            },
          }),
        )
      })
      const container = dom.window.document.getElementById('root')!
      const pauseBtn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '暂停') as HTMLButtonElement
      expect(pauseBtn).toBeDefined()

      /* 1. Backend returns failure -> MUST display honest failed receipt, NEVER fake success */
      await act(async () => {
        pauseBtn.click()
      })
      expect(calls).toEqual([{ id: 'topo-ctrl-1', action: 'pause' }])
      expect(container.innerHTML).toContain('data-control-receipt-state="failed"')
      expect(container.innerHTML).toContain('backend-refused-pause')
      expect(container.innerHTML).not.toContain('data-control-receipt-state="applied"')

      /* 2. Backend returns real R-1 receipts -> displays actual receipt chain */
      nextResponse = {
        ok: true,
        receipts: [{ state: 'receive' }, { state: 'control-applied' }, { state: 'quiescent' }],
      }
      const stopBtn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '急停') as HTMLButtonElement
      expect(stopBtn).toBeDefined()
      await act(async () => {
        stopBtn.click()
      })
      expect(container.innerHTML).toContain('data-control-receipt-state="applied"')
      expect(container.innerHTML).toContain('receive -&gt; control-applied -&gt; quiescent')
    } finally {
      await act(async () => {
        rootUi.unmount()
      })
      ;(globalThis as any).window = prevWin
      ;(globalThis as any).document = prevDoc
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })

  it('C3-T4: Pinned view resists GW spotlight hijack, and one-click openSession uses public seam or shows honest native session locator', async () => {
    const code = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const mod = loadClientModule(code)
    const {
      AmadeusPlanBPrimeWorkbench,
      resolvePlanBPrimeAttentionState,
      resolvePlanBPrimeOpenSession,
    } = mod.__amadeusM2G2Helpers

    /* 1. Attention discipline helper */
    const pinnedResult = resolvePlanBPrimeAttentionState({
      currentView: 'workbench',
      activeDrawer: 'cua',
      pinnedView: 'workbench',
      manualFocusLocked: true,
      spotlightHint: { targetKind: 'topology', targetId: 'topo-99', priority: 'normal' },
    })
    expect(pinnedResult.hijacked).toBe(false)
    expect(pinnedResult.nextView).toBe('workbench')
    expect(pinnedResult.nextDrawer).toBe('cua')
    expect(pinnedResult.ignoredReason).toBe('manual-pin-active')

    /* 2. Public uiWorkspace.openSession seam works when available */
    const opened: string[] = []
    const okOpen = resolvePlanBPrimeOpenSession(
      'sess-native-1',
      { openSession: (sid: string) => opened.push(sid) },
      null,
      null,
    )
    expect(okOpen.ok).toBe(true)
    expect(okOpen.mode).toBe('uiWorkspace.openSession')
    expect(opened).toEqual(['sess-native-1'])

    /* 3. Unavailable public seam -> honest native entry locator (zero fake success) */
    const fallbackOpen = resolvePlanBPrimeOpenSession('sess-native-2', null, null, null)
    expect(fallbackOpen.ok).toBe(false)
    expect(fallbackOpen.mode).toBe('locator-only')
    expect(fallbackOpen.locatorText).toContain('sess-native-2')

    /* 4. Live UI click displays honest locator when openSession returns locator-only */
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:18420/' })
    const prevWin = (globalThis as any).window
    const prevDoc = (globalThis as any).document
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as any).window = dom.window
    ;(globalThis as any).document = dom.window.document
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const rootUi = createRoot(dom.window.document.getElementById('root')!)
    try {
      await act(async () => {
        rootUi.render(
          React.createElement(AmadeusPlanBPrimeWorkbench, {
            decisions: [{ id: 'd-1', kind: 'approval', title: '确认权限', sessionId: 'sess-native-2' }],
            onOpenSession: (sid: string) => resolvePlanBPrimeOpenSession(sid, null, null, null),
          }),
        )
      })
      const container = dom.window.document.getElementById('root')!
      const openBtn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').includes('进入原生会话')) as HTMLButtonElement
      expect(openBtn).toBeDefined()
      await act(async () => {
        openBtn.click()
      })
      expect(container.innerHTML).toContain('data-planb-session-locator="sess-native-2"')
      expect(container.innerHTML).toContain('sess-native-2')
    } finally {
      await act(async () => {
        rootUi.unmount()
      })
      ;(globalThis as any).window = prevWin
      ;(globalThis as any).document = prevDoc
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })

  it('C3-T5: Unmounting the workbench panel NEVER stops or disposes host-resident topologies, commitments, or activities', async () => {
    const root = new Context()
    const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
    const code = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const mod = loadClientModule(code)
    const { AmadeusPlanBPrimeWorkbench } = mod.__amadeusM2G2Helpers

    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:18420/' })
    const prevWin = (globalThis as any).window
    const prevDoc = (globalThis as any).document
    const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as any).window = dom.window
    ;(globalThis as any).document = dom.window.document
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const rootUi = createRoot(dom.window.document.getElementById('root')!)

    let stopInvocations = 0
    try {
      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: { text: { type: 'string' as const, maxLength: 1024 } },
      }
      amadeus.registerSource({
        sourceId: 'src.cap.c3.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      amadeus.registerComponent(
        {
          category: 'input-channel',
          componentId: 'c3.obs',
          version: '1.0.0',
          capabilityId: 'cap.c3.in',
          sourceId: 'src.cap.c3.in',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (i: any) => ({ output: { text: String(i?.input?.text || 'alive') } }),
      )
      amadeus.registerComponent(
        {
          category: 'processing',
          componentId: 'c3.proc',
          version: '1.0.0',
          capabilityId: 'cap.c3.proc',
          execution: 'native',
          maxInstances: 4,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: true, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (i: any) => ({ output: { text: String(i?.input?.text || 'ok') } }),
      )

      const sub = await amadeus.submitDynamicTopology({
        topologyId: 'topo.host.survivor',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'obs', capabilityId: 'cap.c3.in' },
          { nodeId: 'proc', capabilityId: 'cap.c3.proc' },
        ],
        edges: [{ fromNodeId: 'obs', toNodeId: 'proc' }],
        workspaceRelations: [
          { nodeId: 'proc', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(sub.ok).toBe(true)

      const cmtRes = amadeus.workspace.adoptCommitment({
        commitmentId: 'cmt-host-1',
        summary: '宿主常驻监控承诺',
      })
      expect(cmtRes.ok).toBe(true)

      await act(async () => {
        rootUi.render(
          React.createElement(AmadeusPlanBPrimeWorkbench, {
            inProgress: [
              { id: 'topo.host.survivor', kind: 'topology', title: '宿主常驻监控', status: 'active', topologyId: 'topo.host.survivor', canControl: true },
            ],
            onControlAction: async (_item: any, action: string) => {
              if (action === 'stop') stopInvocations += 1
              return { ok: true, receipts: [{ state: 'receive' }, { state: 'control-applied' }] }
            },
          }),
        )
      })

      /* Unmount the UI panel completely */
      await act(async () => {
        rootUi.unmount()
      })

      /* Host-resident topology & workspace commitment MUST remain 100% alive! */
      expect(stopInvocations).toBe(0)
      const listed = amadeus.listMountedTopologies()
      const arr = Array.isArray(listed) ? listed : Array.isArray(listed?.topologies) ? listed.topologies : []
      const mounted = arr.find((t: any) => t.topologyId === 'topo.host.survivor')
      expect(mounted).toBeDefined()
      expect(mounted.status).toBe('active')
      expect(amadeus.workspace.listAdoptedCommitments().some((c: any) => c.commitmentId === 'cmt-host-1' && c.status === 'adopted')).toBe(true)
    } finally {
      await root.fiber.dispose()
      ;(globalThis as any).window = prevWin
      ;(globalThis as any).document = prevDoc
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })

  it('C3-T6: Plan B′ genuinely retires cross-panel rightbar.session takeover with zero SlotOwnershipError risk and strict CLIENT_PARITY=True', () => {
    const bundleCode = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const studioCode = readFileSync(STUDIO_CLIENT_JS, 'utf8')
    const coreIndexCode = readFileSync(CORE_INDEX_JS, 'utf8')

    /* 1. Cross-panel rightbar.session takeover genuinely retired from client.js */
    expect(bundleCode).not.toContain("slotName: 'rightbar.session'")
    expect(bundleCode).not.toContain('amadeus.mirror.rightbar')
    expect(bundleCode).not.toContain('AmadeusNativeSlotMirror')
    expect(bundleCode).not.toContain('AmadeusComfyCanvas')

    /* 2. Registering main slot declares ZERO cross-panel mirror children & NEVER touches DSH native slots */
    const mod = loadClientModule(bundleCode)
    const registeredSlots: Array<{ meta: Record<string, unknown>; component: React.ComponentType<any> }> = []
    mod.apply({
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: Record<string, unknown>, component: React.ComponentType<any>) => {
          registeredSlots.push({ meta, component })
          return () => {}
        },
      },
      get: () => null,
      inject: () => {},
      effect: () => {},
    })
    const mainReg = registeredSlots.find((s) => s.meta.name === 'main' && s.meta.key === 'amadeus-live-studio')
    expect(mainReg).toBeDefined()
    expect(mainReg!.meta.children).toBeUndefined()

    /* 3. Strict CLIENT_PARITY=True + hygiene guardrails */
    const normA = bundleCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus')
    const normB = studioCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus')
    expect(normA).toBe(normB)
    expect(bundleCode).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    expect(bundleCode).not.toContain('dangerouslySetInnerHTML')
    expect(bundleCode).not.toMatch(/createElement\s*\(\s*['"]iframe['"]|h\s*\(\s*['"]iframe['"]|<iframe/i)
    expect(coreIndexCode).not.toContain('registerAmadeusArchitectureSkill')
  })
})
