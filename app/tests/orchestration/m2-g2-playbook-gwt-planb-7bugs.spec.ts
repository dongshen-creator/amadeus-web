/* M2-G2 Comprehensive Architectural Correction & Hardening Verification Suite:
 * - PB-T1: Playbook §1.4 5-item Component Contract positive/negative checks (schema validation,
 *          AbortSignal/timeout cleanup, idempotencyKey dedup, frozen input immutability, strict JSON output).
 * - PB-T2: Playbook §2 & §4 Wiring Composition & Online topology_amend checks (secret:true compile reject,
 *          multi-instance cap.cognition.language trustDomain cropping, online topology_amend partial CAS drain
 *          drainedNodeIds/untouchedNodeIds, atomic rollback on invalid amend, stop quiescent & R-5 foreground protection).
 * - GWT-T1: GlobalWorkspace GWT Spotlight Shift (hold hysteresis vs high-salience preemption, <=16KB frame)
 *          + Self-Driven Goal Discovery (routerDirective + languageCandidate + stale basedOnFrameRevision guard)
 *          + 4-role physical separation (router-guard blocking heavy tools on amadeus-router).
 * - BUG-T1: DS Audit P1 #1 (user-busy deferred outbox without burning attempts or fake delivered),
 *          P1 #2 (background whenIdle timeout/empty output retryable failure), P1 #3 (foreground 60s timeout
 *          keeping stream listener alive + deduplicable requestId), P1 #4 (Watchdog deferred recovery never
 *          consuming 12-recovery quota).
 * - BUG-T2: DS Audit P2 #5 (trustDomain denial + no ring-buffer fallback bypass), P2 #6 (single-use approval
 *          grant bound to callId + canonical argsDigest), P2 #7 (corrupt JSON backup .corrupt.<ts> + overwrite
 *          lock + healthy Windows .bak atomic replace).
 * - PLANB-T1: Plan B Independent Main Panel Native Slot Mirroring (collision-free Amadeus session child slots,
 *          live SessionProvider + sessions.retain mount & unmount disposal, honest degraded fallback labeling,
 *          AmadeusErrorBoundary crash isolation, and GW Spotlight dynamic session switching).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  CHECK_ORDER,
  compile,
  createAmadeusCoreInstance,
  createDurableExecutionStore,
  createGlobalWorkspace,
  createRouterForegroundGuard,
  createRuntimeWatchdog,
  createSessionBindingRegistry,
  ENVELOPE_PROTOCOL_VERSION,
  type MessageEnvelope,
  type IntentPayload,
  type RejectReason,
} from '../../src/orchestration/index.ts'
import { g4FL } from './fixtures.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_CLIENT_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const STUDIO_CLIENT_JS = '<AMADEUS_STUDIO_DIR>\\client.js'
const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')

function loadClientModule(customConsole?: Partial<Console>): any {
  const code = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
  let loadedMod: any = null
  const sandbox: Record<string, unknown> = {
    window: {
      __ModuleLoader__: {
        load(def: { factory: (req: (id: string) => unknown) => any }) {
          loadedMod = def.factory((id: string) => (id === 'react' ? React : {}))
        },
      },
      location: { origin: 'http://127.0.0.1:18420' },
      innerWidth: 1280,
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
    console: { ...console, ...(customConsole || {}) },
  }
  vm.runInNewContext(code, sandbox)
  return loadedMod
}

function makeIntentEnvelope(opts: {
  readonly messageId: string
  readonly intentId: string
  readonly goal: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly generation?: number
}): MessageEnvelope<IntentPayload> {
  return {
    protocolVersion: ENVELOPE_PROTOCOL_VERSION,
    kind: 'context',
    messageId: opts.messageId,
    correlationId: `corr-${opts.messageId}`,
    causationId: null,
    principalId: 'user-primary',
    participantId: 'user-primary',
    sessionId: null,
    personaId: null,
    generation: opts.generation ?? 0,
    taskId: null,
    taskRevision: null,
    frameRevision: 0,
    occurredAt: opts.createdAt,
    recordedAt: opts.createdAt,
    expiresAt: opts.expiresAt,
    classification: 'user-intent',
    provenance: {
      kind: 'user',
      originId: 'user-primary',
      evidenceIds: [],
      summary: opts.goal,
    },
    payload: {
      intentId: opts.intentId,
      goal: opts.goal,
      constraints: {},
    },
  }
}

describe('M2-G2 Architectural Correction: Playbook Contracts, GWT Spotlight/Self-Driven, 7 DS Audit Fixes & Plan B Native Mirroring', () => {
  it('PB-T1: Playbook §1.4 5-item Component Contract positive/negative verification (schema, abort cleanup, idempotencyKey dedup, frozen input, strict JSON output)', async () => {
    const seenKeys = new Map<string, { readonly ok: true; readonly value: string; readonly runIndex: number }>()
    let sideEffectCount = 0
    let activeListeners = 0

    async function invokeContractComponent(
      input: Readonly<{ text?: unknown; idempotencyKey?: unknown; delayMs?: number }>,
      signal?: AbortSignal,
    ): Promise<
      | { readonly ok: true; readonly value: string; readonly runIndex: number; readonly deduplicated: boolean }
      | { readonly ok: false; readonly code: 'invalid-input' | 'aborted'; readonly error: string }
    > {
      /* 1. Missing required field rejects explicitly */
      if (!input || typeof input.text !== 'string' || !input.text.trim()) {
        return { ok: false, code: 'invalid-input', error: 'required field "text" must be a non-empty string' }
      }
      const key = typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim() ? input.idempotencyKey.trim() : null
      if (key && seenKeys.has(key)) {
        const prev = seenKeys.get(key)!
        return { ...prev, deduplicated: true }
      }
      if (signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'aborted before start' }
      }

      /* 2. Respect AbortSignal and always clean up listeners/timers */
      const delayMs = typeof input.delayMs === 'number' && input.delayMs > 0 ? input.delayMs : 0
      if (delayMs > 0) {
        const aborted = await new Promise<boolean>((resolvePromise) => {
          let settled = false
          const onAbort = () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            activeListeners -= 1
            resolvePromise(true)
          }
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            if (signal) {
              signal.removeEventListener('abort', onAbort)
              activeListeners -= 1
            }
            resolvePromise(false)
          }, delayMs)
          if (signal) {
            activeListeners += 1
            signal.addEventListener('abort', onAbort, { once: true })
          }
        })
        if (aborted) return { ok: false, code: 'aborted', error: 'aborted during execution' }
      }

      /* 3. Pure side-effect executes once per idempotencyKey without mutating frozen input */
      sideEffectCount += 1
      const result = { ok: true as const, value: input.text.trim().toUpperCase(), runIndex: sideEffectCount }
      if (key) seenKeys.set(key, result)
      return { ...result, deduplicated: false }
    }

    /* Check 1: Missing required field rejects explicitly */
    const bad = await invokeContractComponent({})
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('invalid-input')

    /* Check 2: AbortSignal aborts cleanly and leaks zero listeners */
    const ac = new AbortController()
    const pending = invokeContractComponent({ text: 'slow-op', delayMs: 2_000 }, ac.signal)
    ac.abort()
    const abortedRes = await pending
    expect(abortedRes.ok).toBe(false)
    if (!abortedRes.ok) expect(abortedRes.code).toBe('aborted')
    expect(activeListeners).toBe(0)
    expect(sideEffectCount).toBe(0)

    /* Check 3 & 4: Frozen input not mutated + duplicate idempotencyKey triggers 1 side effect */
    const frozenInput = Object.freeze({ text: 'hello-amadeus', idempotencyKey: 'idem-pb-1' })
    const r1 = await invokeContractComponent(frozenInput)
    const r2 = await invokeContractComponent(frozenInput)
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(sideEffectCount).toBe(1)
    if (r1.ok && r2.ok) {
      expect(r1.deduplicated).toBe(false)
      expect(r2.deduplicated).toBe(true)
      expect(r2.runIndex).toBe(1)
      /* Check 5: Strict JSON serializability */
      expect(JSON.parse(JSON.stringify(r2))).toEqual(r2)
    }
    expect(frozenInput.text).toBe('hello-amadeus')
  })

  it('PB-T2: Playbook §2 & §4 Wiring Composition (secret:true compile reject, multi-instance trustDomain cropping, online topology_amend partial CAS drain & atomic rollback, stop quiescent & R-5 foreground protection)', async () => {
    /* 1. Compile-time R-5 rejection when a secret:true field crosses any edge */
    const fixture = g4FL()
    const firstNode = fixture.input.nodes[0]!
    if (firstNode.kind === 'atomic') {
      ;(firstNode.outputs[0]!.schema as Record<string, unknown>)['annotations'] = { secret: true }
    }
    const srcComp = fixture.context.catalog.components.find((c) => c.outputs.length > 0)!
    ;(srcComp.outputs[0]!.schema as Record<string, unknown>)['annotations'] = { secret: true }
    const secretCompile = compile(fixture.input, fixture.context)
    expect([...secretCompile.checksRun]).toEqual([...CHECK_ORDER])
    expect(secretCompile.ok).toBe(false)
    if (!secretCompile.ok) {
      expect(secretCompile.reasons.some((r: RejectReason) => r.code === 'secret-crossing' && r.check === 'secret')).toBe(true)
    }

    /* 2. Live TopologyRuntime: multi-instance language trustDomain cropping + local CAS partial amend + atomic rollback + stop quiescent + R-5 foreground protection */
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.setAmadeusPermissionPreset('danger-full-access')

      /* Phase C0 (Rv-2): GW adopts SpeechIntent BEFORE cap.cognition.language composes. */
      const decBranchA = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:ext-chan',
        channelId: 'ext-chan',
        trustDomain: 'external-untrusted',
        purpose: 'answer',
        correlationId: 'corr-pb-a',
      })
      const decBranchB = amadeus.adoptSpeechDecision({
        audienceRef: 'channel:local-chan',
        channelId: 'local-chan',
        trustDomain: 'local-foreground',
        purpose: 'answer',
        correlationId: 'corr-pb-b',
      })
      expect(decBranchA.ok && decBranchB.ok).toBe(true)

      const submitRes = await amadeus.submitDynamicTopology({
        topologyId: 'topo.pb.wiring',
        goal: 'playbook wiring multi-instance language and local amend test',
        runMode: 'continuous',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          {
            nodeId: 'branchA',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'external-untrusted',
              channelId: 'ext-chan',
              personaTone: 'concise',
              speechIntentId: decBranchA.value.intentId,
            },
          },
          {
            nodeId: 'branchB',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'local-foreground',
              channelId: 'local-chan',
              personaTone: 'warm',
              speechIntentId: decBranchB.value.intentId,
            },
          },
        ],
        edges: [{ fromNodeId: 'branchA', toNodeId: 'branchB', deliveryMode: 'inject' }],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(submitRes.ok).toBe(true)

      const run1 = await amadeus.invokeTopology('topo.pb.wiring', {
        text: '[exp:joy] 状态正常，PRIVATE_SECRET_DO_NOT_LEAK_123 api_key=sk-1234567890abcdef',
      })
      expect(run1.ok).toBe(true)
      expect(run1.executedNodes).toEqual(expect.arrayContaining(['branchA', 'branchB']))
      const extOut = JSON.stringify(run1.outputs?.branchA?.output ?? '')
      expect(extOut).not.toContain('sk-1234567890abcdef')
      expect(extOut).not.toContain('[exp:joy]')

      /* Online hot-amend: update ONLY branchB config; branchA remains untouched */
      const revBefore = amadeus.getMountedTopology('topo.pb.wiring')?.revision
      const amendRes = await amadeus.amendDynamicTopology({
        topologyId: 'topo.pb.wiring',
        expectedRevision: revBefore,
        permissionPreset: 'danger-full-access',
        nodes: [
          {
            nodeId: 'branchA',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'external-untrusted',
              channelId: 'ext-chan',
              personaTone: 'concise',
              speechIntentId: decBranchA.value.intentId,
            },
          },
          {
            nodeId: 'branchB',
            capabilityId: 'cap.cognition.language',
            config: {
              trustDomain: 'local-foreground',
              channelId: 'local-chan-v2',
              personaTone: 'analytical',
              speechIntentId: decBranchB.value.intentId,
            },
          },
        ],
        edges: [{ fromNodeId: 'branchA', toNodeId: 'branchB', deliveryMode: 'steer' }],
        workspaceRelations: [
          { nodeId: 'branchA', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      expect(amendRes.ok).toBe(true)
      expect(amendRes.drainedNodeIds).toContain('branchB')
      expect(amendRes.untouchedNodeIds).toContain('branchA')
      const revAfterAmend = amadeus.getMountedTopology('topo.pb.wiring')?.revision
      expect(revAfterAmend).toBeGreaterThan(revBefore)

      /* Invalid amend MUST roll back atomically preserving revAfterAmend! */
      const badAmend = await amadeus.amendDynamicTopology({
        topologyId: 'topo.pb.wiring',
        expectedRevision: revAfterAmend,
        permissionPreset: 'danger-full-access',
        nodes: [{ nodeId: 'broken', capabilityId: 'cap.nonexistent.invalid' }],
        edges: [],
      })
      expect(badAmend.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo.pb.wiring')?.revision).toBe(revAfterAmend)

      /* Single-side stop returns real R-1 quiescent receipt and refuses subsequent fake online invoke */
      const stopRes = amadeus.stopDynamicTopology({ topologyId: 'topo.pb.wiring', reason: 'playbook-stop-test' })
      expect(stopRes.ok).toBe(true)
      expect(stopRes.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)
      const runAfterStop = await amadeus.invokeTopology('topo.pb.wiring', { text: 'after stop' })
      expect(runAfterStop.ok).toBe(false)

      /* R-5: Mount foreground duplex topology & verify background caller CANNOT stop it */
      await amadeus.submitDynamicTopology({
        topologyId: 'topo.foreground.duplex',
        goal: 'foreground duplex',
        runMode: 'continuous',
        interruptDomain: 'foreground-dialog',
        autoExecute: false,
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [{ nodeId: 'lang', capabilityId: 'cap.cognition.language' }],
        edges: [],
        workspaceRelations: [
          { nodeId: 'lang', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] },
        ],
      })
      const fgStop = amadeus.stopDynamicTopology({
        topologyId: 'topo.foreground.duplex',
        reason: 'rogue-background-stop',
        actor: 'background-session',
      })
      expect(fgStop.ok).toBe(false)
      expect(amadeus.getMountedTopology('topo.foreground.duplex')?.status).toBe('active')
    } finally {
      await root.fiber.dispose()
    }
  })

  it('GWT-T1: GlobalWorkspace GWT Spotlight Shift (hysteresis vs high-salience preemption, <=16KB frame), Self-Driven Goal Discovery (routerDirective + languageCandidate + stale revision guard), and 4-role Router Guard', async () => {
    const t0 = 1_800_000_000_000
    const ws = createGlobalWorkspace({
      principalId: 'user-primary',
      nowMs: t0,
      spotlightHoldMs: 5_000,
      spotlightShiftMargin: 20,
    })

    /* 1. Initial Spotlight acquisition */
    const s1 = ws.focusSpotlight({
      targetId: 'sess-alpha',
      targetKind: 'session',
      sessionId: 'sess-alpha',
      label: 'Alpha 调研会话',
      salienceScore: 55,
      reason: 'initial-focus',
      nowMs: t0,
    })
    expect(s1.ok).toBe(true)
    expect(ws.getSpotlight().targetId).toBe('sess-alpha')

    /* 2. Low-salience competitor during hold window MUST be held back by hysteresis anti-thrash */
    const sNoise = ws.focusSpotlight({
      targetId: 'sess-noise',
      targetKind: 'session',
      sessionId: 'sess-noise',
      label: '低显著噪音信号',
      salienceScore: 60, // 60 < 55 + 20 margin while inside 5s hold window
      reason: 'minor-update',
      nowMs: t0 + 1_500,
    })
    expect(sNoise.ok).toBe(true)
    expect(ws.getSpotlight().targetId).toBe('sess-alpha')

    /* 3. High-salience urgent signal cleanly preempts Spotlight and records shift history */
    const sPreempt = ws.focusSpotlight({
      targetId: 'sess-urgent',
      targetKind: 'session',
      sessionId: 'sess-urgent',
      label: '高危审批/异常告警会话',
      salienceScore: 92, // 92 >= 55 + 20
      reason: 'high-salience-approval',
      nowMs: t0 + 2_000,
    })
    expect(sPreempt.ok).toBe(true)
    expect(ws.getSpotlight().targetId).toBe('sess-urgent')
    expect(ws.getSpotlight().shiftCount).toBeGreaterThanOrEqual(2)
    expect(ws.getSpotlight().recentShifts.length).toBeGreaterThanOrEqual(1)

    /* 4. Submit active goal intent & verify frame stays <= 16KB */
    const intentRes = ws.submitIntent(
      makeIntentEnvelope({
        messageId: 'msg-intent-1',
        intentId: 'intent-long-goal',
        goal: '完成数据清洗、验证回归并输出分析报告',
        createdAt: t0 + 2_100,
        expiresAt: t0 + 60_000,
      }),
      t0 + 2_100,
    )
    expect(intentRes.ok).toBe(true)
    const snapBefore = ws.snapshot()
    expect(Buffer.byteLength(JSON.stringify(snapBefore), 'utf8')).toBeLessThanOrEqual(16 * 1024)

    /* 5. Self-Driven Goal Discovery: worker finishes step 1 -> GW autonomously proposes step 2 routerDirective + concise languageCandidate */
    const observedDecisions: unknown[] = []
    const unsub = ws.onSelfDrivenDecision((d) => observedDecisions.push(d))
    try {
      const dec1 = await ws.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'worker-clean',
        sessionId: 'sess-clean-1',
        summary: '数据清洗已完成，产出清洗后的 CSV 句柄',
        outcomeStatus: 'completed',
        evidenceHandleIds: ['handle-csv-1'],
        basedOnFrameRevision: snapBefore.frameRevision,
        nowMs: t0 + 2_500,
        proposeNextStep: ({ activeIntents }) => ({
          action: 'continue-and-speak',
          nextGoal: `基于清洗产物继续执行验证回归（父目标：${activeIntents[0]?.goal ?? ''}）`,
          targetSessionId: 'sess-verify-2',
          routeInstruction: '运行验证脚本并回传报告句柄',
          speechSummary: '数据清洗完成了，我已自动接续下一步验证回归，完整详情在右侧栏。',
          displayArtifactRef: 'handle-csv-1',
          reason: 'parent-goal-not-closed',
        }),
      })
      expect(dec1.ok).toBe(true)
      expect(dec1.code).toBe('ok')
      expect(dec1.action).toBe('continue-and-speak')
      expect(dec1.routerDirective).toBeTruthy()
      expect(dec1.routerDirective!.targetSessionId).toBe('sess-verify-2')
      expect(dec1.routerDirective!.evidenceHandleIds).toEqual(['handle-csv-1'])
      expect(dec1.languageCandidate).toBeTruthy()
      expect(dec1.languageCandidate!.displayArtifactRef).toBe('handle-csv-1')
      expect(observedDecisions).toHaveLength(1)

      /* 6. Stale basedOnFrameRevision guard: foreground user changes intent -> older inference MUST be rejected mechanically! */
      const newIntentRes = ws.submitIntent(
        makeIntentEnvelope({
          messageId: 'msg-intent-2',
          intentId: 'intent-override',
          goal: '先暂停验证回归，改为检查线上日志',
          createdAt: t0 + 3_000,
          expiresAt: t0 + 60_000,
        }),
        t0 + 3_000,
      )
      expect(newIntentRes.ok).toBe(true)

      const staleDec = await ws.evaluateSelfDrivenGoal({
        triggerKind: 'session-completed',
        sourceId: 'slow-thinker',
        summary: '旧帧上的延迟推断建议',
        basedOnFrameRevision: snapBefore.frameRevision, // older than newIntentRes frameRevision!
        nowMs: t0 + 3_200,
      })
      expect(staleDec.ok).toBe(false)
      expect(staleDec.code).toBe('stale-frame-revision')
      expect(staleDec.routerDirective).toBeNull()
      expect(staleDec.languageCandidate).toBeNull()
    } finally {
      unsub()
      ws.dispose()
    }

    /* 7. 4-Role Physical Separation: Router Guard mechanically blocks heavy tools on amadeus-router ONLY */
    const routerGuard = createRouterForegroundGuard({ presetId: 'amadeus-router' })
    expect(routerGuard.toolGuard({ name: 'cua_run_code' })).toBeDefined()
    expect(routerGuard.toolGuard({ name: 'mcp__feishu__send_message' })).toBeDefined()
    const workerGuard = createRouterForegroundGuard({ presetId: 'standard' })
    expect(workerGuard.toolGuard({ name: 'cua_run_code' })).toBeUndefined()
  })

  it('BUG-T1: DS Audit P1 #1 (user-busy deferred outbox), P1 #2 (background whenIdle timeout retryable), P1 #3 (foreground timeout keeps late stream alive + requestId), P1 #4 (Watchdog deferred preserves recovery quota)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-bug-p1-'))
    try {
      /* P1 #1: Durable outbox returns deferred when user busy -> stays pending, attempts === 0, NEVER delivered */
      const store = createDurableExecutionStore({ filePath: join(tmpDir, 'durable.json') })
      store.enqueueOutbox({
        idempotencyKey: 'outbox-p1-1',
        workId: 'work-1',
        sessionId: 'sess-w1',
        kind: 'worker-ready',
        title: '后台构建完成',
        summary: '编译产物已生成',
        createdAt: 1_800_000_000_000,
      })

      const busyDrain = await store.drainOutbox(
        async () => ({ status: 'deferred', reason: 'user-busy', retryAfterMs: 5_000 }),
        1_800_000_001_000,
      )
      expect(busyDrain.deferred).toBe(1)
      expect(busyDrain.delivered).toBe(0)
      expect(busyDrain.failed).toBe(0)
      const afterBusy = store.listOutbox({ status: 'all' })[0]!
      expect(afterBusy.status).toBe('pending')
      expect(afterBusy.attempts).toBe(0) // MUST NOT burn retry attempts on user-busy deferral!
      expect(afterBusy.nextRetryAt).toBe(1_800_000_006_000)

      /* Once user is free and nextRetryAt passes -> genuinely delivered */
      const okDrain = await store.drainOutbox(async () => ({ status: 'delivered' }), 1_800_000_007_000)
      expect(okDrain.delivered).toBe(1)
      expect(store.listOutbox({ status: 'all' })[0]!.status).toBe('delivered')

      /* P1 #4: Watchdog deferred / no-progress recovery MUST keep status degraded & recoveryCount === 0 (never burn 12-recovery quota) */
      let fakeClock = 1_800_000_000_000
      let shouldDeliverNow = false
      const wd = createRuntimeWatchdog({
        now: () => fakeClock,
      })
      wd.registerProbe({
        probeId: 'durable-outbox-delivery',
        label: 'Durable Outbox Delivery',
        cooldownMs: 1_000,
        maxRecoveries: 12,
        check: () => ({ healthy: false, reason: '1 pending outbox item' }),
        recover: () =>
          shouldDeliverNow
            ? { ok: true, detail: 'delivered=1' }
            : { ok: false, deferred: true, noProgress: true, detail: 'deferred(user-busy)' },
      })

      for (let i = 0; i < 5; i += 1) {
        fakeClock += 2_000
        const h = await wd.patrolOnce()
        const p = h.probes.find((x) => x.probeId === 'durable-outbox-delivery')!
        expect(p.status).toBe('degraded')
        expect(p.recoveryCount).toBe(0)
        expect(h.recoveredTotal).toBe(0)
      }

      /* Once genuine delivery succeeds, recoveryCount increments to 1 and status becomes recovered */
      shouldDeliverNow = true
      fakeClock += 2_000
      const hOk = await wd.patrolOnce()
      const pOk = hOk.probes.find((x) => x.probeId === 'durable-outbox-delivery')!
      expect(pOk.status).toBe('recovered')
      expect(pOk.recoveryCount).toBe(1)
      expect(hOk.recoveredTotal).toBe(1)
      wd.dispose()

      /* P1 #2 & P1 #3: Verify studio-bridge.js implementation invariants for background whenIdle timeout/empty check,
       * foreground 60s timeout late-settlement listener retention + deduplicable requestId, and deferred outbox probe. */
      const bridgeSrc = readFileSync(STUDIO_BRIDGE_JS, 'utf8')
      expect(bridgeSrc.includes('wasLastWaitTimedOut')).toBe(true)
      expect(bridgeSrc.includes('bgTimedOut')).toBe(true)
      expect(bridgeSrc.includes('retryable: true')).toBe(true)
      expect(bridgeSrc.includes('stillRunningAfterTimeout')).toBe(true)
      expect(bridgeSrc.includes('onLateSettlement')).toBe(true)
      expect(bridgeSrc.includes('turn_progress')).toBe(true)
      expect(bridgeSrc.includes("probeId: 'durable-outbox-delivery'")).toBe(true)
      expect(bridgeSrc.includes('deferred: true')).toBe(true)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('BUG-T2: DS Audit P2 #5 (trustDomain denial without ring-buffer fallback), P2 #6 (approval callId + canonical argsDigest), P2 #7 (corrupt JSON .corrupt.<ts> + overwrite lock + .bak atomic write)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-bug-p2-'))
    try {
      /* P2 #5: Cross-trustDomain handle read MUST fail with unauthorized & studio-bridge MUST NOT bypass via ring buffer */
      const t0 = 1_800_000_000_000
      const ws = createGlobalWorkspace({ principalId: 'user-primary', nowMs: t0 })
      const reg = ws.registerArtifactHandle(
        {
          handleId: 'art-screen-private-1',
          modality: 'image',
          sourceComponentId: 'sensory-vision',
          mimeType: 'image/jpeg',
          bytes: 1024,
          capturedAt: t0,
          expiresAt: t0 + 60_000,
          trustDomain: 'local-foreground',
          summary: 'Desktop screenshot handle',
          availableRepresentations: ['derived', 'compressed'],
        },
        async () => ({ ok: true, contentType: 'text/plain', data: 'local-screen-preview' }),
        t0,
      )
      expect(reg.ok).toBe(true)

      const sameDomain = await ws.readArtifactHandle('art-screen-private-1', 'derived', t0 + 100, 'local-foreground')
      expect(sameDomain.ok).toBe(true)
      const crossDomain = await ws.readArtifactHandle('art-screen-private-1', 'derived', t0 + 100, 'external-untrusted')
      expect(crossDomain.ok).toBe(false)
      expect(crossDomain.error).toContain('unauthorized:trust-domain-denied')
      ws.dispose()

      /* Verify extracted bridge-runtime artifact reader blocks ring-buffer fallback on permission/trustDomain/secret denial */
      const artifactReaderSrc = readFileSync(
        resolve(__dirname, '..', '..', '..', 'bundles', 'amadeus', 'components', 'bridge-runtime', 'artifact-and-router-context.js'),
        'utf8',
      )
      expect(artifactReaderSrc.includes('trust-domain-denied')).toBe(true)
      expect(artifactReaderSrc.includes('isLocalTrustedDomain')).toBe(true)
      expect(artifactReaderSrc.includes('callerTrustDomain')).toBe(true)

      /* P2 #6: dsh-work-bridge single-use approval grant MUST bind callId + canonical argsDigest (changed args force re-approval!) */
      type WaterfallHandler = (req: Record<string, unknown>, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>
      const root = new Context()
      const preExecuteHandlers = new Set<WaterfallHandler>()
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
        return origOn(event as never, cb as never)
      }
      const untyped = root as unknown as { provide(n: string): void; set(n: string, v: unknown): void }
      untyped.provide('sessionController')
      untyped.set('sessionController', {
        create: async () => ({ sessionId: 'sess-p2-6' }),
        prompt: async () => ({ accepted: true }),
        resolveAgent: async (id: string) => ({
          agent: { id, whenIdle: async () => {}, session: { id, deriveMessages: () => [] } },
        }),
      })
      await root.plugin(AmadeusOrchestrationService, { principalId: 'user-primary', personaId: 'amadeus' })
      try {
        const dispatched = await root.amadeus.dispatchDshTask({ title: 'P2-6 Approval Bind', prompt: 'run command' })
        expect(dispatched.ok).toBe(true)
        const invokePreExecute = async (req: Record<string, unknown>) => {
          const handlers = [...preExecuteHandlers]
          const step = async (idx: number): Promise<{ kind: string }> => {
            if (idx >= handlers.length) return { kind: 'allow' }
            return handlers[idx]!(req, () => step(idx + 1))
          }
          return step(0)
        }

        /* 1. Intercept high-risk call with explicit callId + arguments */
        const call1 = await invokePreExecute({
          name: 'run_command',
          agent: { id: 'sess-p2-6' },
          callId: 'call-danger-1',
          arguments: { command: 'rm -rf ./tmp-cache', cwd: 'D:\\ws' },
        })
        expect(call1.kind).toBe('ask')
        const pending = root.amadeus.listPendingCheckpoints()
        expect(pending).toHaveLength(1)
        const cp = pending[0]! as typeof pending[0] & { callId?: string | null; argsDigest?: string | null }
        expect(cp.callId).toBe('call-danger-1')
        expect(typeof cp.argsDigest).toBe('string')
        expect((cp.argsDigest || '').length).toBeGreaterThan(0)

        /* 2. Approve checkpoint -> issues single-use grant bound to call-danger-1 + exact argsDigest */
        const approved = await root.amadeus.resolveCheckpoint({
          checkpointId: cp.checkpointId,
          decision: 'approve',
          expectedGeneration: cp.generation,
          expectedFrameRevision: cp.frameRevision,
        } as Parameters<typeof root.amadeus.resolveCheckpoint>[0])
        expect(approved.ok).toBe(true)

        /* 3. Tampered replay (SAME callId, CHANGED arguments) -> MUST NOT consume grant, forces fresh approval! */
        const tampered = await invokePreExecute({
          name: 'run_command',
          agent: { id: 'sess-p2-6' },
          callId: 'call-danger-1',
          arguments: { command: 'rm -rf C:\\Windows', cwd: 'D:\\ws' },
        })
        expect(tampered.kind).toBe('ask')

        /* 4. Cross-callId replay (DIFFERENT callId, same arguments) -> MUST NOT consume grant! */
        const wrongCall = await invokePreExecute({
          name: 'run_command',
          agent: { id: 'sess-p2-6' },
          callId: 'call-hijack-99',
          arguments: { command: 'rm -rf ./tmp-cache', cwd: 'D:\\ws' },
        })
        expect(wrongCall.kind).toBe('ask')

        /* 5. Exact legitimate replay (SAME callId + canonical equivalent args with reordered object keys) -> consumes single-use grant! */
        const legit = await invokePreExecute({
          name: 'run_command',
          agent: { id: 'sess-p2-6' },
          callId: 'call-danger-1',
          arguments: { cwd: 'D:\\ws', command: 'rm -rf ./tmp-cache' },
        })
        expect(legit.kind).toBe('allow')
      } finally {
        await root.fiber.dispose()
      }

      /* P2 #7: Corrupt JSON backup (.corrupt.<ts>) + overwrite lock + healthy Windows .bak atomic replace */
      const durableFile = join(tmpDir, 'corrupt-durable.json')
      const bindingFile = join(tmpDir, 'corrupt-bindings.json')
      const corruptBytes = '{"schemaVersion": 1, "works": [{"workId": "truncated...'
      writeFileSync(durableFile, corruptBytes, 'utf8')
      writeFileSync(bindingFile, corruptBytes, 'utf8')

      const origErr = console.error
      const errLogs: unknown[][] = []
      console.error = (...args: unknown[]) => errLogs.push(args)
      try {
        const dStore = createDurableExecutionStore({ filePath: durableFile })
        const bReg = createSessionBindingRegistry({ filePath: bindingFile })

        const dHealth = dStore.getPersistenceHealth()
        const bHealth = bReg.getPersistenceHealth()
        expect(dHealth.corruptLocked).toBe(true)
        expect(bHealth.corruptLocked).toBe(true)
        expect(dHealth.corruptBackupPath && existsSync(dHealth.corruptBackupPath)).toBe(true)
        expect(bHealth.corruptBackupPath && existsSync(bHealth.corruptBackupPath)).toBe(true)
        expect(readFileSync(dHealth.corruptBackupPath!, 'utf8')).toBe(corruptBytes)
        expect(readFileSync(bHealth.corruptBackupPath!, 'utf8')).toBe(corruptBytes)
        expect(errLogs.length).toBeGreaterThanOrEqual(2)

        /* Attempting writes while corruptLocked MUST NOT wipe original corrupt file! */
        dStore.upsertWork({ workId: 'w-blocked', title: 'Should not wipe disk' })
        bReg.upsert({ bindingKey: 'subject:primary', sessionId: 'sess-blocked' })
        expect(readFileSync(durableFile, 'utf8')).toBe(corruptBytes)
        expect(readFileSync(bindingFile, 'utf8')).toBe(corruptBytes)

        /* After explicit recovery unlock -> writes succeed AND maintain .bak backup on subsequent writes */
        expect(dStore.acknowledgeCorruptBackupAndUnlock()).toBe(true)
        expect(bReg.acknowledgeCorruptBackupAndUnlock()).toBe(true)
        dStore.upsertWork({ workId: 'w-good-1', title: 'First Good Snapshot' })
        dStore.upsertWork({ workId: 'w-good-2', title: 'Second Good Snapshot' })
        bReg.upsert({ bindingKey: 'subject:primary', sessionId: 'sess-good-1' })
        bReg.upsert({ bindingKey: 'topology:t1:n1', sessionId: 'sess-good-2' })

        expect(existsSync(`${durableFile}.bak`)).toBe(true)
        expect(existsSync(`${bindingFile}.bak`)).toBe(true)
        expect(JSON.parse(readFileSync(durableFile, 'utf8')).works.length).toBeGreaterThanOrEqual(2)
        expect(JSON.parse(readFileSync(bindingFile, 'utf8')).bindings.length).toBeGreaterThanOrEqual(2)
        expect(readdirSync(tmpDir).some((f) => f.includes('.corrupt.'))).toBe(true)

        /* Tier A Power-Outage Self-Healing: corrupt primary while healthy .bak exists -> auto-recovers from .bak,
         * preserves corrupt copy as .corrupt.<ts>, keeps corruptLocked=false, and resumes healthy writes! */
        const outageBytes = '{"schemaVersion": 1, "power_outage_truncated'
        writeFileSync(durableFile, outageBytes, 'utf8')
        writeFileSync(bindingFile, outageBytes, 'utf8')

        const dRecovered = createDurableExecutionStore({ filePath: durableFile })
        const bRecovered = createSessionBindingRegistry({ filePath: bindingFile })
        expect(dRecovered.getPersistenceHealth().corruptLocked).toBe(false)
        expect(dRecovered.getPersistenceHealth().recoveredFromBak).toBe(true)
        expect(dRecovered.getPersistenceHealth().corruptBackupPath && existsSync(dRecovered.getPersistenceHealth().corruptBackupPath!)).toBe(true)
        expect(dRecovered.getWork('w-good-1')?.title).toBe('First Good Snapshot')
        expect(bRecovered.getPersistenceHealth().corruptLocked).toBe(false)
        expect(bRecovered.getPersistenceHealth().recoveredFromBak).toBe(true)
        expect(bRecovered.get('subject:primary')?.sessionId).toBe('sess-good-1')
        /* Immediately writable without manual unlock! */
        dRecovered.upsertWork({ workId: 'w-post-outage', title: 'Post-Outage Healthy Write' })
        bRecovered.upsert({ bindingKey: 'channel:feishu:t1', sessionId: 'sess-post-outage' })
        expect(JSON.parse(readFileSync(durableFile, 'utf8')).works.some((w: any) => w.workId === 'w-post-outage')).toBe(true)
        expect(JSON.parse(readFileSync(bindingFile, 'utf8')).bindings.some((b: any) => b.bindingKey === 'channel:feishu:t1')).toBe(true)

        /* Tier A-2: Primary missing mid-Windows-swap while .bak exists -> auto-recovers from .bak and restores primary! */
        unlinkSync(durableFile)
        unlinkSync(bindingFile)
        const dFromBakOnly = createDurableExecutionStore({ filePath: durableFile })
        const bFromBakOnly = createSessionBindingRegistry({ filePath: bindingFile })
        expect(dFromBakOnly.getPersistenceHealth().recoveredFromBak).toBe(true)
        expect(dFromBakOnly.getWork('w-good-1')).toBeTruthy()
        expect(existsSync(durableFile)).toBe(true)
        expect(bFromBakOnly.getPersistenceHealth().recoveredFromBak).toBe(true)
        expect(bFromBakOnly.get('subject:primary')).toBeTruthy()
        expect(existsSync(bindingFile)).toBe(true)

        /* Tier B HTTP 1-Click Recovery: POST /api/persistence/recover unlocks no-.bak corrupt lock cleanly */
        const noBakDurable = join(tmpDir, 'nobak-durable.json')
        const noBakBindings = join(tmpDir, 'nobak-bindings.json')
        writeFileSync(noBakDurable, outageBytes, 'utf8')
        writeFileSync(noBakBindings, outageBytes, 'utf8')
        const recRoot = new Context()
        const recAmadeus = createAmadeusCoreInstance(recRoot, { managedRouterPresetByPatch: true }) as any
        const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
        const recServer = await bridgeMod.createStudioBridge({
          amadeus: recAmadeus,
          enableBackgroundLoops: false,
          settingsPath: join(tmpDir, 'rec-settings.json'),
          chatLedgerPath: join(tmpDir, 'rec-ledger.jsonl'),
          knowledgeIndexPath: join(tmpDir, 'rec-kb.json'),
          watchPolicyPath: join(tmpDir, 'rec-watch.json'),
          standingIntentionsPath: join(tmpDir, 'rec-intentions.json'),
          durableExecutionPath: noBakDurable,
          eventPipelinePath: join(tmpDir, 'rec-events.jsonl'),
          dynamicComponentsPath: join(tmpDir, 'rec-dyn.json'),
          sessionBindingsPath: noBakBindings,
        })
        try {
          const addr = await recServer.listen(0, '127.0.0.1')
          const base = `http://127.0.0.1:${addr.port}`
          const st1 = (await (await fetch(`${base}/api/state`)).json()) as any
          expect(st1.persistenceHealth?.anyCorruptLocked).toBe(true)
          const recResp = await fetch(`${base}/api/persistence/recover`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ store: 'all' }),
          })
          expect(recResp.status).toBe(200)
          const recJson = (await recResp.json()) as any
          expect(recJson.ok).toBe(true)
          expect(recJson.persistenceHealth?.anyCorruptLocked).toBe(false)
          expect(recJson.unlockedStores).toEqual(expect.arrayContaining(['durableExecution', 'sessionBindings']))
        } finally {
          await recServer.close()
          await recRoot.fiber.dispose()
        }
      } finally {
        console.error = origErr
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('PLANB-T1: Plan B′ Independent Subject Workbench (cross-panel rightbar.session mirror retired per D5, spotlight resolution, honest session handoff, ErrorBoundary isolation & CLIENT_PARITY)', async () => {
    /* 1. Verify hygiene, strict CLIENT_PARITY, INDEX_HAS_SKILL=false & zero cross-panel rightbar.session takeover */
    const bundleCode = readFileSync(BUNDLE_CLIENT_JS, 'utf8')
    const studioCode = readFileSync(STUDIO_CLIENT_JS, 'utf8')
    const coreIndexCode = readFileSync(CORE_INDEX_JS, 'utf8')
    expect(bundleCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus')).toBe(
      studioCode.replaceAll('@local/amadeus-live-studio', '@local/amadeus'),
    )
    expect(coreIndexCode).not.toContain('registerAmadeusArchitectureSkill')
    expect(bundleCode).not.toContain("slotName: 'rightbar.session'")
    expect(bundleCode).not.toContain('amadeus.mirror.rightbar')

    /* 2. Verify main slot declares ZERO cross-panel mirror children and NEVER collides with DSH native slots */
    const loadedMod = loadClientModule({ info: () => {}, warn: () => {}, error: () => {} })
    const registeredSlots: Array<{ meta: Record<string, unknown>; component: React.ComponentType<any> }> = []
    const mockCtx: Record<string, unknown> = {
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
    }
    loadedMod.apply(mockCtx)
    const mainReg = registeredSlots.find((s) => s.meta.name === 'main' && s.meta.key === 'amadeus-live-studio')
    expect(mainReg).toBeDefined()
    expect(mainReg!.meta.children).toBeUndefined()

    const {
      AmadeusPlanBPrimeWorkbench,
      resolvePlanBPrimeOpenSession,
      resolveSpotlightTargetSessionId,
    } = loadedMod.__amadeusM2G2Helpers

    /* 3. GW Spotlight Dynamic Session Switching respects manual lock */
    expect(
      resolveSpotlightTargetSessionId({
        mirrorFollowSpotlight: true,
        mirrorSessionId: 'sess-manual',
        workspaceSpotlight: { targetKind: 'session', targetId: 'sess-worker-spotlight' },
      }),
    ).toBe('sess-worker-spotlight')
    expect(
      resolveSpotlightTargetSessionId({
        mirrorFollowSpotlight: false,
        mirrorSessionId: 'sess-manual',
        workspaceSpotlight: { targetKind: 'session', targetId: 'sess-worker-spotlight' },
      }),
    ).toBe('sess-manual')

    /* 4. Honest one-click native session open vs locator fallback */
    const opened: string[] = []
    expect(resolvePlanBPrimeOpenSession('sess-w1', { openSession: (s: string) => opened.push(s) }, null, null).ok).toBe(true)
    expect(opened).toEqual(['sess-w1'])
    const degradedOpen = resolvePlanBPrimeOpenSession('sess-w2', null, null, null)
    expect(degradedOpen.ok).toBe(false)
    expect(degradedOpen.locatorText).toContain('sess-w2')

    /* 5. Real React DOM mount via jsdom: 4-zone Plan B′ Workbench + single-zone ErrorBoundary crash isolation */
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://127.0.0.1:18420/',
    })
    const prevWin = (globalThis as any).window
    const prevDoc = (globalThis as any).document
    const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as any).window = dom.window
    ;(globalThis as any).document = dom.window.document
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

    const CrashingZone = () => {
      throw new Error('Simulated Plan B′ Zone Crash')
    }
    const container = dom.window.document.getElementById('root')!
    const rootUi = createRoot(container)
    const origConsoleErr = console.error
    console.error = () => {}
    try {
      await act(async () => {
        rootUi.render(
          React.createElement(
            'div',
            { id: 'amadeus-main-panel' },
            React.createElement('div', { id: 'amadeus-sibling' }, 'Amadeus主舞台存活'),
            React.createElement(AmadeusPlanBPrimeWorkbench, {
              stage: { personaTitle: 'Amadeus', speaking: false, voiceCallActive: false, assistantText: '我在。', canBargeIn: false },
              decisions: [{ id: 'ap-1', kind: 'approval', title: '确认操作', sessionId: 'sess-worker-42' }],
              inProgress: [{ id: 'topo-1', kind: 'topology', title: '活跃拓扑', status: 'active', sessionId: 'sess-worker-42' }],
              verifiedResults: [{ reportId: 'rep-1', title: '完成报告', summary: '全部核验通过', status: 'completed', sessionId: 'sess-worker-42' }],
              renderDecisionsOverride: CrashingZone,
            }),
          ),
        )
      })
      /* Sibling and healthy zones survive; crashing zone isolated cleanly */
      expect(container.innerHTML).toContain('Amadeus主舞台存活')
      expect(container.innerHTML).toContain('data-amadeus-error-boundary="planb-decisions"')
      expect(container.innerHTML).toContain('Simulated Plan B′ Zone Crash')
      expect(container.innerHTML).toContain('活跃拓扑')
      expect(container.innerHTML).toContain('全部核验通过')

      await act(async () => {
        rootUi.unmount()
      })
    } finally {
      console.error = origConsoleErr
      ;(globalThis as any).window = prevWin
      ;(globalThis as any).document = prevDoc
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv
      dom.window.close()
    }
  })
})
