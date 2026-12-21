/* M2-G1 RED->GREEN behavioral test suite:
 *   M2G1-T1: Way-A amadeus-router preset in bundles/amadeus/cordis.patch.yml (zero leakedServices + 5s foreground guardrail)
 *   M2G1-T2: In-session self-organizing dynamic topology across 2 distinct problem domains + model-driven topology_stop -> quiescent + Acceptance A zero task names
 *   M2G1-T3: Two-tier DSH permission gate (auto -> Tier 1 approval; danger-full-access -> Tier 2 auto trial-run & drain) + R-5 enforced in ALL tiers
 *   M2G1-T4: Non-blocking parallel coordination (waiting/blocked releases slot immediately) + WorkspaceFrame basedOnFrameRevision conflict guard
 *   M2G1-T5: Tutorial-style docs/AMADEUS-PIPELINE-PLAYBOOK.md + single-layer Skill mount via preset skill-filesystem (zero root core/index.js skill hook) */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  buildAmadeusRouterPresetDefinition,
  buildAmadeusWorkerPresetDefinition,
  createAmadeusCoreInstance,
  createGlobalWorkspace,
  createNativeRouterAgent,
  createRouterForegroundGuard,
  type ComponentDecl,
  type MessageEnvelope,
  type NativeAgentHandle,
  type NativeAgentSetupContext,
  type NativeAgentsService,
  type SourceDecl,
} from '../../src/orchestration/index.ts'
import type { IntentPayload, CandidatePayload } from '../../src/orchestration/workspace.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const BUNDLE_DIR = join(REPO_ROOT, 'bundles', 'amadeus')
const STUDIO_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>/studio-bridge.js'

function makeMockCtx(extra: Record<string, unknown> = {}): Context {
  const services = new Map<string, unknown>(Object.entries(extra))
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const ctx = {
    get: (name: string) => services.get(name),
    on: (ev: string, fn: (...args: unknown[]) => unknown) => {
      const list = listeners.get(ev) ?? []
      list.push(fn)
      listeners.set(ev, list)
      return () => {
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    emit: (ev: string, ...args: unknown[]) => {
      for (const fn of listeners.get(ev) ?? []) fn(...args)
    },
    effect: (fn: () => unknown) => {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    _listeners: listeners,
  }
  return ctx as unknown as Context
}

function makeEnvelope<T>(
  id: string,
  participantId: string,
  generation: number,
  nowMs: number,
  payload: T,
  provenanceKind: 'user' | 'fact' | 'tool' | 'inference' = 'user',
): MessageEnvelope<T> {
  return {
    protocolVersion: '1.0.0',
    messageId: id,
    correlationId: `corr-${id}`,
    causationId: null,
    participantId,
    principalId: 'local-user',
    sessionId: null,
    personaId: 'amadeus',
    generation,
    taskId: null,
    taskRevision: null,
    frameRevision: 0,
    occurredAt: nowMs,
    recordedAt: nowMs,
    expiresAt: nowMs + 60_000,
    kind: provenanceKind === 'inference' ? 'candidate' : 'context',
    classification: 'orchestration',
    provenance: {
      kind: provenanceKind,
      originId: participantId,
      evidenceIds: [id],
      summary: `${provenanceKind}:${id}`,
      confidence: 0.9,
    },
    payload,
  }
}

describe('M2-G1: Way-A amadeus-router preset, self-organizing topology, parallel & System-2 seam', () => {
  it('M2G1-T1: bundles/amadeus/cordis.patch.yml declares amadeus-router preset with zero leakedServices & 5s foreground guard', async () => {
    const patchPath = join(BUNDLE_DIR, 'cordis.patch.yml')
    const patchText = readFileSync(patchPath, 'utf8')
    const pkgJson = JSON.parse(readFileSync(join(BUNDLE_DIR, 'package.json'), 'utf8')) as {
      exports?: Record<string, string>
    }

    /* 1. Formal Way-A @deepseek-ai/dsh-agent-preset declaration for amadeus-router */
    expect(patchText).toContain("name: '@deepseek-ai/dsh-agent-preset'")
    expect(patchText).toMatch(/\bid:\s*amadeus-router\b/)
    expect(patchText).toContain("'@deepseek-ai/dsh-compaction-basic'")
    expect(patchText).toContain("'@deepseek-ai/dsh-compaction-tool-result-pruner'")
    expect(patchText).toContain("'@deepseek-ai/dsh-tool-goal'")
    expect(patchText).toContain("'@deepseek-ai/dsh-tool-session-query'")
    expect(patchText).toContain("'@deepseek-ai/dsh-skill-filesystem'")
    expect(patchText).toContain("'@deepseek-ai/dsh-tool-skill'")
    expect(patchText).toContain("'@local/amadeus/core/router-guard'")
    expect(patchText).toContain('toolResultPruner: true')
    expect(patchText).not.toContain('workflowEngine: true')
    expect(patchText).toContain('managedRouterPresetByPatch: true')

    /* 2. Package exports expose ./package.json (for createRequire resolution) and ./core/router-guard */
    expect(pkgJson.exports?.['./package.json']).toBe('./package.json')
    expect(pkgJson.exports?.['./core/router-guard']).toBe('./core/router-guard.js')

    /* 3. Zero leaked root services inside preset block (dsh-goal, dsh-skill, dsh-session-reference, dsh-compaction-image-offload stay at root) */
    const presetIdx = patchText.indexOf("name: '@deepseek-ai/dsh-agent-preset'")
    expect(presetIdx).toBeGreaterThan(-1)
    const presetSection = patchText.slice(presetIdx, patchText.indexOf('- id: amadeus-components'))
    expect(presetSection).not.toMatch(/name:\s*'@deepseek-ai\/dsh-goal'\s*$/m)
    expect(presetSection).not.toMatch(/name:\s*'@deepseek-ai\/dsh-skill'\s*$/m)
    expect(presetSection).not.toMatch(/name:\s*'@deepseek-ai\/dsh-session-reference'\s*$/m)
    expect(presetSection).not.toMatch(/name:\s*'@deepseek-ai\/dsh-compaction-image-offload'\s*$/m)

    /* 4. Programmatic fallback preset defs also isolate toolResultPruner: true (zero leakedServices) */
    const routerDef = buildAmadeusRouterPresetDefinition()
    const workerDef = buildAmadeusWorkerPresetDefinition()
    const findCompaction = (def: ReturnType<typeof buildAmadeusRouterPresetDefinition>) =>
      def.plugins.find((p) => p['id'] === 'compaction') as { isolate?: Record<string, boolean> } | undefined
    expect(findCompaction(routerDef)?.isolate?.['compaction']).toBe(true)
    expect(findCompaction(routerDef)?.isolate?.['toolResultPruner']).toBe(true)
    expect(findCompaction(workerDef)?.isolate?.['compaction']).toBe(true)
    expect(findCompaction(workerDef)?.isolate?.['toolResultPruner']).toBe(true)

    /* 5. 5s foreground blocking guardrail active and testable */
    const core = createAmadeusCoreInstance(makeMockCtx(), { managedRouterPresetByPatch: true })
    const guardFactory = (core as unknown as Record<string, unknown>)['applyRouterForegroundGuard']
    expect(typeof guardFactory).toBe('function')

    const registeredGuards: Array<(exec: Record<string, unknown>) => unknown> = []
    const executeHandlers: Array<(exec: Record<string, unknown>, next: () => Promise<unknown>) => Promise<unknown>> = []
    const fakePresetCtx = {
      tools: {
        guard: (fn: (exec: Record<string, unknown>) => unknown) => {
          registeredGuards.push(fn)
          return () => {}
        },
      },
      on: (ev: string, fn: (exec: Record<string, unknown>, next: () => Promise<unknown>) => Promise<unknown>) => {
        if (ev === 'tools/execute') executeHandlers.push(fn)
        return () => {}
      },
    }
    ;(guardFactory as (c: unknown, cfg?: { foregroundBudgetMs?: number }) => void)(fakePresetCtx, {
      foregroundBudgetMs: 60,
    })
    expect(registeredGuards.length).toBeGreaterThan(0)
    expect(executeHandlers.length).toBeGreaterThan(0)

    /* Blocking shell call requesting > budget without run_in_background is denied by monotonic ToolGuard */
    const denial = registeredGuards[0]!({
      name: 'pwsh',
      arguments: { command: 'Start-Sleep 30', timeoutMs: 30_000, run_in_background: false },
    })
    expect(denial).toBeTruthy()
    /* Background shell call is allowed */
    const bgAllowed = registeredGuards[0]!({
      name: 'pwsh',
      arguments: { command: 'Start-Sleep 30', timeoutMs: 30_000, run_in_background: true },
    })
    expect(bgAllowed).toBeUndefined()

    /* Cooperative timeout enforces budget on slow synchronous foreground tool */
    const slowRes = (await executeHandlers[0]!(
      {
        name: 'pwsh',
        arguments: { command: 'slow' },
        signal: new AbortController().signal,
      },
      () =>
        new Promise((resolveExec) => {
          setTimeout(() => resolveExec({ isError: false, value: 'late', content: [] }), 250)
        }),
    )) as { isError?: boolean; error?: { info?: { code?: string } } }
    expect(slowRes.isError).toBe(true)
    expect(slowRes.error?.info?.code).toBe('ROUTER_FOREGROUND_BUDGET')
    core.disposeAll()
  })

  it('M2G1-T2: self-organizes 2 distinct problem-domain pipelines on same core, amends & stops to quiescent, zero task names in core', async () => {
    const core = createAmadeusCoreInstance(makeMockCtx(), { managedRouterPresetByPatch: true }) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >
    expect(typeof core['listTopologyComponents']).toBe('function')
    expect(typeof core['submitDynamicTopology']).toBe('function')
    expect(typeof core['amendDynamicTopology']).toBe('function')
    expect(typeof core['stopDynamicTopology']).toBe('function')

    /* Register Domain A (visual-sensor -> analyzer -> audio-output) and Domain B (channel-in -> bridge -> channel-out) */
    const EXPIRES_FAR = Date.now() + 86_400_000
    const DEFAULT_BUDGET = { maxSteps: 16, maxWallMs: 10_000, maxTokens: 4096 } as const
    const DEFAULT_CTRL = { context: true as const, receipt: true as const, cancel: true, quiescent: true }
    const objSchema = (prop: string) =>
      ({
        type: 'object' as const,
        properties: { [prop]: { type: 'string' as const, maxLength: 512 } },
        required: [prop] as readonly string[],
        additionalProperties: false as const,
      })

    const srcA: SourceDecl = {
      sourceId: 'src.sensor.a',
      version: '1.0.0',
      eventType: 'sensor.frame.v1',
      classification: 'sensor-stream',
      schema: objSchema('summary'),
      maxPayloadBytes: 4096,
      expiresAt: EXPIRES_FAR,
      delivery: { kind: 'event' },
    }
    const srcB: SourceDecl = {
      sourceId: 'src.channel.b',
      version: '1.0.0',
      eventType: 'channel.msg.v1',
      classification: 'channel-stream',
      schema: objSchema('body'),
      maxPayloadBytes: 4096,
      expiresAt: EXPIRES_FAR,
      delivery: { kind: 'event' },
    }
    ;(core['registerSource'] as (s: SourceDecl) => void)(srcA)
    ;(core['registerSource'] as (s: SourceDecl) => void)(srcB)

    const mkComp = (decl: ComponentDecl) => {
      ;(core['registerComponent'] as (d: ComponentDecl, h: (i: Record<string, unknown>) => Record<string, unknown>) => void)(
        decl,
        (inputs) => ({ ...inputs, processedBy: decl.componentId }),
      )
    }

    mkComp({
      componentId: 'comp.sensor.a',
      capabilityId: 'cap.sensor.a.in',
      version: '1.0.0',
      category: 'input-channel',
      sourceId: 'src.sensor.a',
      classifications: ['sensor-stream'],
      activations: ['finite', 'event-driven'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [],
      outputs: [{ name: 'frame', direction: 'out', eventType: 'sensor.frame.v1', schema: srcA.schema, maxPayloadBytes: 4096, classification: 'sensor-stream' }],
      control: DEFAULT_CTRL,
    })
    mkComp({
      componentId: 'comp.analyzer.a',
      capabilityId: 'cap.analyzer.a',
      version: '1.0.0',
      category: 'processing',
      execution: 'native',
      classifications: ['sensor-stream', 'speech-alert'],
      activations: ['finite'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [{ name: 'frame', direction: 'in', eventType: 'sensor.frame.v1', schema: srcA.schema, required: true, purpose: 'consume', maxPayloadBytes: 4096, classification: 'sensor-stream' }],
      outputs: [
        {
          name: 'alert',
          direction: 'out',
          eventType: 'speech.alert.v1',
          schema: objSchema('text'),
          maxPayloadBytes: 4096,
          classification: 'speech-alert',
        },
      ],
      control: DEFAULT_CTRL,
    })
    mkComp({
      componentId: 'comp.speaker.a',
      capabilityId: 'cap.speaker.a.out',
      version: '1.0.0',
      category: 'output-channel',
      audienceScope: 'local-audio',
      classifications: ['speech-alert'],
      activations: ['finite'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [
        {
          name: 'alert',
          direction: 'in',
          eventType: 'speech.alert.v1',
          schema: objSchema('text'),
          required: true,
          purpose: 'consume',
          maxPayloadBytes: 4096,
          classification: 'speech-alert',
        },
      ],
      outputs: [],
      control: DEFAULT_CTRL,
    })

    mkComp({
      componentId: 'comp.channel.b.in',
      capabilityId: 'cap.channel.b.in',
      version: '1.0.0',
      category: 'input-channel',
      sourceId: 'src.channel.b',
      classifications: ['channel-stream'],
      activations: ['finite', 'event-driven'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [],
      outputs: [{ name: 'msg', direction: 'out', eventType: 'channel.msg.v1', schema: srcB.schema, maxPayloadBytes: 4096, classification: 'channel-stream' }],
      control: DEFAULT_CTRL,
    })
    mkComp({
      componentId: 'comp.relay.b',
      capabilityId: 'cap.relay.b',
      version: '1.0.0',
      category: 'processing',
      execution: 'native',
      classifications: ['channel-stream', 'channel-reply'],
      activations: ['finite'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [{ name: 'msg', direction: 'in', eventType: 'channel.msg.v1', schema: srcB.schema, required: true, purpose: 'consume', maxPayloadBytes: 4096, classification: 'channel-stream' }],
      outputs: [
        {
          name: 'reply',
          direction: 'out',
          eventType: 'channel.reply.v1',
          schema: objSchema('replyText'),
          maxPayloadBytes: 4096,
          classification: 'channel-reply',
        },
      ],
      control: DEFAULT_CTRL,
    })
    mkComp({
      componentId: 'comp.channel.b.out',
      capabilityId: 'cap.channel.b.out',
      version: '1.0.0',
      category: 'output-channel',
      audienceScope: 'channel-b',
      classifications: ['channel-reply'],
      activations: ['finite'],
      budget: DEFAULT_BUDGET,
      expiresAt: EXPIRES_FAR,
      inputs: [
        {
          name: 'reply',
          direction: 'in',
          eventType: 'channel.reply.v1',
          schema: objSchema('replyText'),
          required: true,
          purpose: 'consume',
          maxPayloadBytes: 4096,
          classification: 'channel-reply',
        },
      ],
      outputs: [],
      control: DEFAULT_CTRL,
    })

    const listed = core['listTopologyComponents']!() as {
      ok: boolean
      components: Array<{ capabilityId: string; category: string }>
    }
    expect(listed.ok).toBe(true)
    expect(listed.components.some((c) => c.capabilityId === 'cap.sensor.a.in')).toBe(true)
    expect(listed.components.some((c) => c.capabilityId === 'cap.channel.b.in')).toBe(true)

    /* Domain 1 self-organized submit + targetBinding + amend + model-driven stop */
    const subA = (await core['submitDynamicTopology']!({
      goal: 'assemble sensor observation pipeline',
      topologyId: 'pipe.domain.a',
      preferredInputCapabilityId: 'cap.sensor.a.in',
      preferredOutputCapabilityId: 'cap.speaker.a.out',
      requiredCapabilities: ['cap.analyzer.a'],
      targetBinding: { kind: 'window', targetId: 'win-101' },
      permissionPreset: 'danger-full-access',
      createdBy: 'model',
    })) as { ok: boolean; topology?: { topologyId: string; revision: number; selectedCapabilities: string[] } }
    expect(subA.ok).toBe(true)
    expect(subA.topology?.selectedCapabilities).toContain('cap.sensor.a.in')
    expect(subA.topology?.selectedCapabilities).toContain('cap.speaker.a.out')

    const amendA = (await core['amendDynamicTopology']!({
      topologyId: 'pipe.domain.a',
      expectedRevision: subA.topology!.revision,
      goal: 'retarget sensor observation with workspace sync',
      preferredInputCapabilityId: 'cap.sensor.a.in',
      preferredOutputCapabilityId: 'cap.speaker.a.out',
      requiredCapabilities: ['cap.analyzer.a'],
      attachWorkspaceRelation: true,
      targetBinding: { kind: 'camera', targetId: 'cam-0' },
      permissionPreset: 'danger-full-access',
    })) as { ok: boolean; topology?: { revision: number } }
    expect(amendA.ok).toBe(true)
    expect(amendA.topology?.revision).toBe(subA.topology!.revision + 1)

    /* Domain 2 self-organized submit on the exact same core */
    const subB = (await core['submitDynamicTopology']!({
      goal: 'assemble cross-channel coordination pipeline',
      topologyId: 'pipe.domain.b',
      preferredInputCapabilityId: 'cap.channel.b.in',
      preferredOutputCapabilityId: 'cap.channel.b.out',
      requiredCapabilities: ['cap.relay.b'],
      permissionPreset: 'danger-full-access',
      createdBy: 'model',
    })) as { ok: boolean; topology?: { topologyId: string; selectedCapabilities: string[] } }
    expect(subB.ok).toBe(true)
    expect(subB.topology?.selectedCapabilities).toContain('cap.channel.b.in')
    expect(subB.topology?.selectedCapabilities).toContain('cap.channel.b.out')

    /* Model autonomously stops both pipelines and receives honest quiescent receipts */
    const stopA = core['stopDynamicTopology']!({ topologyId: 'pipe.domain.a', actor: 'model', reason: 'done' }) as {
      ok: boolean
      receipts: Array<{ state: string }>
    }
    const stopB = core['stopDynamicTopology']!({ topologyId: 'pipe.domain.b', actor: 'model', reason: 'done' }) as {
      ok: boolean
      receipts: Array<{ state: string }>
    }
    expect(stopA.ok).toBe(true)
    expect(stopA.receipts.some((r) => r.state === 'quiescent')).toBe(true)
    expect(stopB.ok).toBe(true)
    expect(stopB.receipts.some((r) => r.state === 'quiescent')).toBe(true)

    /* Verify studio-bridge.js exposes all 4 thin topology tools to nativeRouter */
    if (existsSync(STUDIO_BRIDGE_PATH)) {
      const bridgeText = readFileSync(STUDIO_BRIDGE_PATH, 'utf8')
      expect(bridgeText).toContain("name: 'topology_list_components'")
      expect(bridgeText).toContain("name: 'topology_submit'")
      expect(bridgeText).toContain("name: 'topology_amend'")
      expect(bridgeText).toContain("name: 'topology_stop'")
    }

    /* Acceptance A: new M2-G1 core modules contain ZERO task/app-specific names */
    const orchDir = join(REPO_ROOT, 'app', 'src', 'orchestration')
    const coreFiles = ['topology-runtime.ts', 'workspace.ts', 'router-guard.ts'].filter((f) =>
      existsSync(join(orchDir, f)),
    )
    expect(coreFiles).toContain('router-guard.ts')
    for (const f of coreFiles) {
      const src = readFileSync(join(orchDir, f), 'utf8')
      expect(src).not.toMatch(/minecraft|antigravity|bilibili|feishu|github-issue|thumbs.?up/i)
    }
    ;(core['disposeAll'] as () => void)()
  })

  it('M2G1-T3: two-tier permission gate (auto -> Tier 1 approval, danger-full-access -> Tier 2 auto trial-run) + R-5 in ALL tiers', async () => {
    const core = createAmadeusCoreInstance(makeMockCtx(), { managedRouterPresetByPatch: true }) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >
    const EXPIRES_FAR = Date.now() + 86_400_000
    const DEFAULT_BUDGET = { maxSteps: 16, maxWallMs: 10_000, maxTokens: 4096 } as const
    const DEFAULT_CTRL = { context: true as const, receipt: true as const, cancel: true, quiescent: true }
    const probeSchema = {
      type: 'object' as const,
      properties: { q: { type: 'string' as const, maxLength: 512 } },
      required: ['q'] as readonly string[],
      additionalProperties: false as const,
    }
    const src: SourceDecl = {
      sourceId: 'src.probe.x',
      version: '1.0.0',
      eventType: 'probe.in.v1',
      classification: 'probe-stream',
      schema: probeSchema,
      maxPayloadBytes: 4096,
      expiresAt: EXPIRES_FAR,
      delivery: { kind: 'event' },
    }
    ;(core['registerSource'] as (s: SourceDecl) => void)(src)
    ;(core['registerComponent'] as (d: ComponentDecl, h: (i: Record<string, unknown>) => Record<string, unknown>) => void)(
      {
        componentId: 'comp.probe.in',
        capabilityId: 'cap.probe.in',
        version: '1.0.0',
        category: 'input-channel',
        sourceId: 'src.probe.x',
        classifications: ['probe-stream'],
        activations: ['finite', 'event-driven'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [],
        outputs: [{ name: 'out', direction: 'out', eventType: 'probe.in.v1', schema: src.schema, maxPayloadBytes: 4096, classification: 'probe-stream' }],
        control: DEFAULT_CTRL,
      },
      (i) => ({ out: { q: String(i['q'] ?? 'ping') } }),
    )
    ;(core['registerComponent'] as (d: ComponentDecl, h: (i: Record<string, unknown>) => Record<string, unknown>) => void)(
      {
        componentId: 'comp.probe.out',
        capabilityId: 'cap.probe.out',
        version: '1.0.0',
        category: 'output-channel',
        audienceScope: 'probe-view',
        classifications: ['probe-stream'],
        activations: ['finite'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [{ name: 'in', direction: 'in', eventType: 'probe.in.v1', schema: src.schema, required: true, purpose: 'consume', maxPayloadBytes: 4096, classification: 'probe-stream' }],
        outputs: [],
        control: DEFAULT_CTRL,
      },
      (i) => ({ delivered: true, received: i['in'] ?? null }),
    )

    /* 1. Under 'auto' (Tier 1), new external probe requires explicit approval */
    const tier1Blocked = (await core['submitDynamicTopology']!({
      goal: 'run external read-only probe',
      topologyId: 'pipe.probe.t1',
      preferredInputCapabilityId: 'cap.probe.in',
      preferredOutputCapabilityId: 'cap.probe.out',
      permissionPreset: 'auto',
      isExternalProbe: true,
      riskLevel: 'low-readonly',
      workspaceId: 'ws-allowed',
      allowedWorkspaceIds: ['ws-allowed'],
    })) as { ok: boolean; code?: string; permissionDecision?: { tier: number; requiresApproval?: boolean } }
    expect(tier1Blocked.ok).toBe(false)
    expect(tier1Blocked.code).toBe('approval-required')
    expect(tier1Blocked.permissionDecision?.tier).toBe(1)

    /* 2. Under 'danger-full-access' (Tier 2), low-risk read-only probe auto-mounts, trial-runs & drains */
    const tier2Auto = (await core['submitDynamicTopology']!({
      goal: 'run external read-only probe',
      topologyId: 'pipe.probe.t2',
      preferredInputCapabilityId: 'cap.probe.in',
      preferredOutputCapabilityId: 'cap.probe.out',
      permissionPreset: 'danger-full-access',
      isExternalProbe: true,
      riskLevel: 'low-readonly',
      autoTrialRun: true,
      trialInputs: { q: 'ping' },
      drainAfterTrial: true,
      workspaceId: 'ws-allowed',
      allowedWorkspaceIds: ['ws-allowed'],
    })) as {
      ok: boolean
      permissionDecision?: { tier: number; autoTrialRun?: boolean }
      trialOutcome?: { ok: boolean }
      drained?: boolean
    }
    expect(tier2Auto.ok).toBe(true)
    expect(tier2Auto.permissionDecision?.tier).toBe(2)
    expect(tier2Auto.trialOutcome?.ok).toBe(true)
    expect(tier2Auto.drained).toBe(true)

    /* 3. R-5 physical red lines rejected in BOTH Tier 1 AND Tier 2 */
    for (const preset of ['auto', 'danger-full-access'] as const) {
      const secretReject = (await core['submitDynamicTopology']!({
        goal: 'secret crossing test',
        topologyId: `pipe.sec.${preset}`,
        preferredInputCapabilityId: 'cap.probe.in',
        preferredOutputCapabilityId: 'cap.probe.out',
        permissionPreset: preset,
        targetBinding: { kind: 'api', apiKey: 'sk-forbidden', secret: true },
        workspaceId: 'ws-allowed',
        allowedWorkspaceIds: ['ws-allowed'],
      })) as { ok: boolean; code?: string }
      expect(secretReject.ok).toBe(false)
      expect(secretReject.code).toBe('secret-crossing')

      const wsReject = (await core['submitDynamicTopology']!({
        goal: 'out of bounds workspace test',
        topologyId: `pipe.ws.${preset}`,
        preferredInputCapabilityId: 'cap.probe.in',
        preferredOutputCapabilityId: 'cap.probe.out',
        permissionPreset: preset,
        workspaceId: 'ws-forbidden',
        allowedWorkspaceIds: ['ws-allowed'],
      })) as { ok: boolean; code?: string }
      expect(wsReject.ok).toBe(false)
      expect(wsReject.code).toBe('workspace-out-of-bounds')
    }
    ;(core['disposeAll'] as () => void)()
  })

  it('M2G1-T4: waiting/blocked task releases parallel slot immediately & WorkspaceFrame rejects stale basedOnFrameRevision inference', async () => {
    /* Part A: Non-blocking parallel coordination via workBridge */
    let sessionSeq = 0
    const pendingIdleResolvers: Array<() => void> = []
    const fakeSessionCtrl = {
      create: async () => {
        sessionSeq += 1
        return { sessionId: `sess-par-${sessionSeq}` }
      },
      prompt: async () => ({}),
      cancel: () => {},
    }
    const fakeAgents = {
      get: (sid: string) => ({
        sessionId: sid,
        whenIdle: () =>
          new Promise<void>((resolveIdle) => {
            pendingIdleResolvers.push(resolveIdle)
          }),
        cancel: () => {},
      }),
    }
    const fakeWorkspaces = {
      list: () => [{ id: 'ws-1', title: 'Workspace 1', path: 'D:/work/ws1', sessionIds: [] }],
      get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', title: 'Workspace 1', path: 'D:/work/ws1', sessionIds: [] } : undefined),
      attachSession: async () => {},
    }
    const core = createAmadeusCoreInstance(
      makeMockCtx({ sessionController: fakeSessionCtrl, agents: fakeAgents, workspaceRegistry: fakeWorkspaces }),
      { managedRouterPresetByPatch: true },
    )
    const markWait = (core as unknown as Record<string, unknown>)['markDshTaskWaitState']
    expect(typeof markWait).toBe('function')

    /* Fill all 4 concurrent slots */
    const dispatchedIds: string[] = []
    for (let i = 1; i <= 4; i += 1) {
      const r = await core.dispatchDshTask({
        workspaceId: 'ws-1',
        allowedWorkspaceIds: ['ws-1'],
        title: `Task ${i}`,
        prompt: `run task ${i}`,
        mode: 'queue',
      })
      expect(r.ok).toBe(true)
      if (r.ok) dispatchedIds.push(r.value.taskId)
    }

    /* 5th task is busy while all 4 are actively running */
    const busyRes = await core.dispatchDshTask({
      workspaceId: 'ws-1',
      allowedWorkspaceIds: ['ws-1'],
      title: 'Task 5 blocked check',
      prompt: 'should be busy first',
      mode: 'queue',
    })
    expect(busyRes.ok).toBe(false)

    /* Task 1 enters waiting/blocked -> immediately releases execution slot & projects to WorkspaceFrame */
    const waited = (markWait as (id: string, status: 'waiting' | 'blocked' | 'running', reason?: string) => { status: string } | null)(
      dispatchedIds[0]!,
      'waiting',
      'waiting on external user choice',
    )
    expect(waited?.status).toBe('waiting')

    /* Now Task 5 dispatches immediately without being stalled by Task 1! */
    const parallelRes = await core.dispatchDshTask({
      workspaceId: 'ws-1',
      allowedWorkspaceIds: ['ws-1'],
      title: 'Task 5 parallel',
      prompt: 'proceed immediately in parallel',
      mode: 'queue',
    })
    expect(parallelRes.ok).toBe(true)

    const wsFrame = core.workspace.snapshot()
    expect(wsFrame.activities.some((a) => a.status === 'waiting')).toBe(true)
    for (const done of pendingIdleResolvers.splice(0)) done()
    core.disposeAll()

    /* Part B: WorkspaceFrame basedOnFrameRevision conflict guard (System 2 zero-contradiction seam) */
    const ws = createGlobalWorkspace({ principalId: 'local-user', personaId: 'amadeus', initialGeneration: 1, nowMs: 1000 })
    const r0 = ws.submitIntent(
      makeEnvelope<IntentPayload>('msg-int-1', 'router', 1, 1010, {
        intentId: 'intent-main',
        goal: 'Plan A: deploy to staging',
        constraints: {},
      }),
      1010,
    )
    expect(r0.ok).toBe(true)
    const revBeforeChange = r0.ok ? r0.value.frameRevision : 0

    /* Foreground user revises decision to Plan B */
    const r1 = ws.submitIntent(
      makeEnvelope<IntentPayload>('msg-int-2', 'router', 1, 1020, {
        intentId: 'intent-main',
        goal: 'Plan B: hold release until tomorrow',
        constraints: {},
      }),
      1020,
    )
    expect(r1.ok).toBe(true)
    const revAfterChange = r1.ok ? r1.value.frameRevision : 0
    expect(revAfterChange).toBeGreaterThan(revBeforeChange)

    /* Slow System-2 async inference computed against stale revBeforeChange must be mechanically rejected! */
    const staleCand = ws.submitCandidate(
      makeEnvelope<CandidatePayload>(
        'msg-sys2-stale',
        'system2-deep-thinker',
        1,
        1030,
        {
          candidateId: 'cand-stale-1',
          priority: 9,
          intentId: 'intent-main',
          payloadSummary: 'Proceed with Plan A deployment now',
          basedOnFrameRevision: revBeforeChange,
          basedOnIntentRevision: 1,
        } as CandidatePayload,
        'inference',
      ),
      1030,
    )
    expect(staleCand.ok).toBe(false)
    if (!staleCand.ok) expect(staleCand.code).toBe('stale-frame-revision')
    expect(ws.snapshot().candidates.some((c) => c.candidateId === 'cand-stale-1')).toBe(false)

    /* Fresh System-2 insight computed against current revAfterChange is accepted */
    const freshCand = ws.submitCandidate(
      makeEnvelope<CandidatePayload>(
        'msg-sys2-fresh',
        'system2-deep-thinker',
        1,
        1040,
        {
          candidateId: 'cand-fresh-1',
          priority: 8,
          intentId: 'intent-main',
          payloadSummary: 'Prepared checklist for tomorrow Plan B hold',
          basedOnFrameRevision: revAfterChange,
          basedOnIntentRevision: 2,
        } as CandidatePayload,
        'inference',
      ),
      1040,
    )
    expect(freshCand.ok).toBe(true)
    ws.dispose()
  })

  it('M2G1-T5: AMADEUS-PIPELINE-PLAYBOOK.md & single-layer Skill mount without touching core/index.js', () => {
    const playbookPath = join(REPO_ROOT, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md')
    expect(existsSync(playbookPath)).toBe(true)
    const playbook = readFileSync(playbookPath, 'utf8')
    expect(playbook).toContain('不要为某个应用写死任务路线')
    expect(playbook).toContain('SpeechIntent')
    expect(playbook).toContain('cap.cognition.language')
    expect(playbook).toContain('topology_list_components')
    expect(playbook).toContain('topology_submit')
    expect(playbook).toContain('topology_amend')
    expect(playbook).toContain('topology_stop')

    const skillMd = readFileSync(join(BUNDLE_DIR, 'skills', 'amadeus-architecture', 'SKILL.md'), 'utf8')
    expect(skillMd).toContain('references/pipeline-playbook.md')
    expect(existsSync(join(BUNDLE_DIR, 'skills', 'amadeus-architecture', 'references', 'pipeline-playbook.md'))).toBe(true)

    /* Single-layer mount via preset skill-filesystem; root bundles/amadeus/core/index.js remains completely untouched! */
    const coreIndex = readFileSync(join(BUNDLE_DIR, 'core', 'index.js'), 'utf8')
    expect(coreIndex).not.toContain('register-skill')
    expect(coreIndex).not.toContain('registerAmadeusArchitectureSkill')

    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    expect(patchText).toContain("'@deepseek-ai/dsh-skill-filesystem'")
    expect(patchText).toContain("'@local/amadeus/package.json'")
    expect(patchText).toContain("'skills'")
  })

  it('M2G1-T6 (Hotfix 1): ensureReady() hitting existingLive runs idempotent runPureSetup(existingLive.ctx) and falls back if ctx unavailable', async () => {
    /* Case A: existingLive already in agentsService.get() with .ctx -> MUST wire tools, prompt sections & stream listeners! */
    const registeredToolNames: string[] = []
    const registeredSections: string[] = []
    const eventListeners = new Map<string, Array<(payload: unknown) => void>>()
    const fakeAgentCtx: NativeAgentSetupContext = {
      tools: {
        register: (def) => {
          registeredToolNames.push(def.name)
          return () => {}
        },
      },
      systemPrompt: {
        section: (sec) => {
          registeredSections.push(sec.name)
          return () => {}
        },
      },
      on: (ev, fn) => {
        const list = eventListeners.get(ev) ?? []
        list.push(fn as (payload: unknown) => void)
        eventListeners.set(ev, list)
        return () => {
          const i = list.indexOf(fn as (payload: unknown) => void)
          if (i >= 0) list.splice(i, 1)
        }
      },
    }

    const receivedDeltas: string[] = []
    const existingLive = {
      sessionId: 'amadeus-router-main',
      status: 'idle',
      session: { id: 'amadeus-router-main', header: { id: 'amadeus-router-main', cwd: 'D:\\work\\ws1' } },
      ctx: fakeAgentCtx,
      inject: () => {},
      followup: () => {
        const emit = (ev: string, payload: unknown) => {
          for (const fn of eventListeners.get(ev) ?? []) fn(payload)
        }
        emit('agent/status', { agent: existingLive, status: 'running' })
        emit('agent/assistant-stream', {
          agent: existingLive,
          frame: { type: 'start', attemptId: 'att-live-1', revision: 1, turn: 1, step: 1 },
        })
        emit('agent/assistant-stream', {
          agent: existingLive,
          frame: { type: 'chunk', attemptId: 'att-live-1', revision: 1, index: 0, time: Date.now(), chunk: { type: 'text-delta', text: '收到你的消息了！' } },
        })
        emit('agent/assistant-stream', {
          agent: existingLive,
          frame: { type: 'end', attemptId: 'att-live-1', revision: 1, index: 1, outcome: { kind: 'committed' } },
        })
        emit('agent/status', { agent: existingLive, status: 'idle' })
      },
      steer: () => {},
      cancel: () => {},
      whenIdle: async () => {},
    } as unknown as NativeAgentHandle

    const agentsWithCtx: NativeAgentsService = {
      get: (sid) => (sid === 'amadeus-router-main' ? existingLive : undefined),
      create: async () => {
        throw new Error('should not create when existingLive.ctx is attachable')
      },
      resume: async () => {
        throw new Error('should not resume when existingLive.ctx is attachable')
      },
    }

    const router = createNativeRouterAgent({
      agentsService: agentsWithCtx,
      sessionId: 'amadeus-router-main',
      cwd: 'D:\\work\\ws1',
      tools: [
        {
          name: 'topology_list_components',
          description: 'list',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
      promptSections: [{ name: 'amadeus/persona-and-rules', order: 900, text: 'Amadeus router' }],
      onTextDelta: (d) => receivedDeltas.push(d.text),
    })

    const ready1 = await router.ensureReady()
    expect(ready1.ok).toBe(true)
    expect(ready1.registeredTools).toContain('topology_list_components')
    expect(registeredSections).toContain('amadeus/persona-and-rules')

    /* Idempotency: second ensureReady() must NOT duplicate tool registration or stream listeners */
    const ready2 = await router.ensureReady()
    expect(ready2.ok).toBe(true)
    expect(registeredToolNames.length).toBe(1)

    /* Real followup must receive streamed text delta! */
    const sent = await router.followup('你好')
    expect(sent.ok).toBe(true)
    expect(receivedDeltas.join('')).toContain('收到你的消息了！')
    router.dispose()

    /* Case B: existingLive has NO usable .ctx -> MUST NOT fake ready with registeredTools: []; must fall back to resume/create! */
    const liveWithoutCtx = {
      sessionId: 'amadeus-router-main',
      status: 'idle',
      session: { id: 'amadeus-router-main', header: { id: 'amadeus-router-main', cwd: 'D:\\work\\ws1' } },
      inject: () => {},
      followup: () => {},
      steer: () => {},
      cancel: () => {},
      whenIdle: async () => {},
    } as unknown as NativeAgentHandle

    let resumeCalled = 0
    const agentsNoCtx: NativeAgentsService = {
      get: (sid) => (sid === 'amadeus-router-main' ? liveWithoutCtx : undefined),
      resume: async (opts) => {
        resumeCalled += 1
        opts.setup?.(fakeAgentCtx, liveWithoutCtx)
        return { agent: liveWithoutCtx, dispose: () => {} }
      },
      create: async (opts) => {
        opts.setup?.(fakeAgentCtx, liveWithoutCtx)
        return { agent: liveWithoutCtx, dispose: () => {} }
      },
    }
    const routerFallback = createNativeRouterAgent({
      agentsService: agentsNoCtx,
      sessionId: 'amadeus-router-main',
      cwd: 'D:\\work\\ws1',
      tools: [
        {
          name: 'topology_list_components',
          description: 'list',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    })
    const readyFallback = await routerFallback.ensureReady()
    expect(readyFallback.ok).toBe(true)
    expect(resumeCalled).toBe(1)
    expect(readyFallback.registeredTools).toContain('topology_list_components')
    routerFallback.dispose()

    /* Case C: existingLive.ctx is unloading/disposed (throws on tools.register) -> MUST cleanly clear and fall back to resume! */
    const disposedCtx: NativeAgentSetupContext = {
      tools: {
        register: () => {
          throw new Error('agent context disposed')
        },
      },
      on: () => () => {},
    }
    const liveDisposedCtx = { ...liveWithoutCtx, ctx: disposedCtx } as unknown as NativeAgentHandle
    let resumeCalledOnDisposed = 0
    const agentsDisposedCtx: NativeAgentsService = {
      get: (sid) => (sid === 'amadeus-router-main' ? liveDisposedCtx : undefined),
      resume: async (opts) => {
        resumeCalledOnDisposed += 1
        opts.setup?.(fakeAgentCtx, liveWithoutCtx)
        return { agent: liveWithoutCtx, dispose: () => {} }
      },
      create: async (opts) => {
        opts.setup?.(fakeAgentCtx, liveWithoutCtx)
        return { agent: liveWithoutCtx, dispose: () => {} }
      },
    }
    const routerDisposed = createNativeRouterAgent({
      agentsService: agentsDisposedCtx,
      sessionId: 'amadeus-router-main',
      cwd: 'D:\\work\\ws1',
      tools: [
        {
          name: 'topology_list_components',
          description: 'list',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    })
    const readyDisposed = await routerDisposed.ensureReady()
    expect(readyDisposed.ok).toBe(true)
    expect(resumeCalledOnDisposed).toBe(1)
    expect(readyDisposed.registeredTools).toContain('topology_list_components')
    routerDisposed.dispose()
  })

  it('M2G1-T7 (Hotfix 2): blocks LLM self-approval & risk down-grading, enforces workspace fence when omitted, and checks amendDynamicTopology inputs for secrets', async () => {
    /* 1. studio-bridge.js LLM tool schemas for topology_submit & topology_amend MUST NOT expose `approved` */
    if (existsSync(STUDIO_BRIDGE_PATH)) {
      const bridgeText = readFileSync(STUDIO_BRIDGE_PATH, 'utf8')
      const subStart = bridgeText.indexOf("name: 'topology_submit'")
      const amdStart = bridgeText.indexOf("name: 'topology_amend'")
      const stopStart = bridgeText.indexOf("name: 'topology_stop'")
      expect(subStart).toBeGreaterThan(-1)
      expect(amdStart).toBeGreaterThan(subStart)
      expect(stopStart).toBeGreaterThan(amdStart)
      const subBlock = bridgeText.slice(subStart, amdStart)
      const amdBlock = bridgeText.slice(amdStart, stopStart)
      expect(subBlock).not.toMatch(/\bapproved:\s*\{\s*type:\s*'boolean'/)
      expect(amdBlock).not.toMatch(/\bapproved:\s*\{\s*type:\s*'boolean'/)
    }

    const core = createAmadeusCoreInstance(makeMockCtx(), { managedRouterPresetByPatch: true })
    const EXPIRES_FAR = Date.now() + 86_400_000
    const DEFAULT_BUDGET = { maxSteps: 16, maxWallMs: 10_000, maxTokens: 4096 } as const
    const DEFAULT_CTRL = { context: true as const, receipt: true as const, cancel: true, quiescent: true }
    const msgSchema = {
      type: 'object' as const,
      properties: { text: { type: 'string' as const, maxLength: 512 } },
      required: ['text'] as readonly string[],
      additionalProperties: false as const,
    }
    core.registerSource({
      sourceId: 'src.ext.webhook',
      version: '1.0.0',
      eventType: 'ext.msg.v1',
      classification: 'ext-stream',
      schema: msgSchema,
      maxPayloadBytes: 4096,
      expiresAt: EXPIRES_FAR,
      delivery: { kind: 'event' },
    })
    core.registerComponent(
      {
        componentId: 'comp.ext.in',
        capabilityId: 'cap.ext.in',
        version: '1.0.0',
        category: 'input-channel',
        sourceId: 'src.ext.webhook',
        classifications: ['ext-stream'],
        activations: ['finite', 'event-driven'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [],
        outputs: [{ name: 'out', direction: 'out', eventType: 'ext.msg.v1', schema: msgSchema, maxPayloadBytes: 4096, classification: 'ext-stream' }],
        control: DEFAULT_CTRL,
      },
      (i) => ({ out: { text: String(i['text'] ?? 'hi') } }),
    )
    core.registerComponent(
      {
        componentId: 'comp.ext.out',
        capabilityId: 'cap.ext.out',
        version: '1.0.0',
        category: 'output-channel',
        audienceScope: 'external-channel',
        trustTier: 'external-public',
        classifications: ['ext-stream'],
        activations: ['finite'],
        budget: DEFAULT_BUDGET,
        expiresAt: EXPIRES_FAR,
        inputs: [{ name: 'in', direction: 'in', eventType: 'ext.msg.v1', schema: msgSchema, required: true, purpose: 'consume', maxPayloadBytes: 4096, classification: 'ext-stream' }],
        outputs: [],
        control: DEFAULT_CTRL,
      },
      (i) => ({ sent: true, ...i }),
    )

    /* 2. LLM spoofing approved:true + riskLevel:'low-readonly' + isExternalProbe:false on external-public output MUST STILL be rejected in Tier-1! */
    const spoofed = await core.submitDynamicTopology({
      goal: 'send external notification',
      topologyId: 'pipe.ext.spoof',
      preferredInputCapabilityId: 'cap.ext.in',
      preferredOutputCapabilityId: 'cap.ext.out',
      permissionPreset: 'auto',
      riskLevel: 'low-readonly',
      isExternalProbe: false,
      approved: true,
      createdBy: 'model',
      workspaceId: 'ws-allowed',
      allowedWorkspaceIds: ['ws-allowed'],
    })
    expect(spoofed.ok).toBe(false)
    if (!spoofed.ok) expect(spoofed.code).toBe('approval-required')

    /* 3. Omitting workspaceId when allowedWorkspaceIds is non-empty and targetBinding is set MUST NOT bypass workspace fence! */
    const omittedWs = await core.submitDynamicTopology({
      goal: 'omitted workspace bypass attempt',
      topologyId: 'pipe.ws.omit',
      preferredInputCapabilityId: 'cap.ext.in',
      preferredOutputCapabilityId: 'cap.ext.out',
      permissionPreset: 'danger-full-access',
      targetBinding: { kind: 'window', targetId: 'win-9' },
      allowedWorkspaceIds: ['ws-allowed'],
      createdBy: 'model',
    })
    expect(omittedWs.ok).toBe(false)
    if (!omittedWs.ok) expect(omittedWs.code).toBe('workspace-out-of-bounds')

    /* 4. Mount legitimately under danger-full-access + allowed ws, then verify amendDynamicTopology rejects secret in initialInputs/trialInputs! */
    const legMount = await core.submitDynamicTopology({
      goal: 'legitimate mount',
      topologyId: 'pipe.ext.legit',
      preferredInputCapabilityId: 'cap.ext.in',
      preferredOutputCapabilityId: 'cap.ext.out',
      permissionPreset: 'danger-full-access',
      workspaceId: 'ws-allowed',
      allowedWorkspaceIds: ['ws-allowed'],
      createdBy: 'model',
    })
    expect(legMount.ok).toBe(true)
    if (!legMount.ok) throw new Error('expected legitimate mount to succeed')

    const amendSecret = await core.amendDynamicTopology({
      topologyId: 'pipe.ext.legit',
      expectedRevision: legMount.topology.revision,
      goal: 'amend with secret payload',
      permissionPreset: 'danger-full-access',
      workspaceId: 'ws-allowed',
      allowedWorkspaceIds: ['ws-allowed'],
      initialInputs: { apiKey: 'sk-secret-leak' },
    } as Parameters<typeof core.amendDynamicTopology>[0])
    expect(amendSecret.ok).toBe(false)
    if (!amendSecret.ok) expect(amendSecret.code).toBe('secret-crossing')
    core.disposeAll()
  })

  it('M2G1-T8 (Hotfix 3): router-guard NEVER kills slow non-shell tools (>budget) and preserves pwsh promoteOnTimeout while guarding blocking shell', async () => {
    const handlers = createRouterForegroundGuard({ foregroundBudgetMs: 40 })

    /* 1. Allowed slow light non-shell tools (web_search, web_fetch, vision_look, document) taking > budget MUST NOT be killed on amadeus-router;
     * heavy MCP/CUA tools (mcp__*, cua_run_code) are hard-blocked on amadeus-router and pass untouched on standard/amadeus-worker! */
    for (const toolName of ['web_search', 'web_fetch', 'vision_look', 'document']) {
      const exec = { name: toolName, arguments: { query: 'test' }, signal: new AbortController().signal }
      const res = await handlers.onExecute(exec, async () => {
        await new Promise((r) => setTimeout(r, 95))
        return { isError: false, value: { toolName, ok: true }, content: [{ type: 'text', text: 'ok' }] }
      })
      expect(res.isError).toBe(false)
      expect(exec.signal.aborted).toBe(false)
    }
    const blockedMcp = await handlers.onExecute(
      { name: 'mcp__feishu__list_messages', arguments: { query: 'test' }, signal: new AbortController().signal },
      async () => ({ isError: false, content: [{ type: 'text', text: 'should-not-run' }] }),
    )
    expect(blockedMcp.isError).toBe(true)
    const workerHandlers = createRouterForegroundGuard({ presetId: 'standard', foregroundBudgetMs: 40 })
    const workerMcp = await workerHandlers.onExecute(
      { name: 'mcp__feishu__list_messages', arguments: { query: 'test' }, signal: new AbortController().signal },
      async () => {
        await new Promise((r) => setTimeout(r, 95))
        return { isError: false, value: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
      },
    )
    expect(workerMcp.isError).toBe(false)

    /* 2. Blocking pwsh without explicit timeoutMs gets timeoutMs clamped to budget so tool-pwsh promoteOnTimeout succeeds cleanly! */
    const pwshArgs: Record<string, unknown> = { command: 'long-build' }
    const pwshExec = { name: 'pwsh', arguments: pwshArgs, signal: new AbortController().signal }
    const promotedRes = await handlers.onExecute(pwshExec, async () => {
      /* Verify router-guard clamped arguments.timeoutMs so tool-pwsh can promote on timeout cleanly */
      expect(pwshArgs['timeoutMs']).toBe(40)
      await new Promise((r) => setTimeout(r, 55))
      /* Smooth background promotion completes well inside grace period without exec.signal being aborted! */
      expect(pwshExec.signal.aborted).toBe(false)
      return {
        isError: false,
        value: { kind: 'background-promoted', jobId: 'job-1' },
        content: [{ type: 'text', text: 'promoted to background job-1' }],
      }
    })
    expect(promotedRes.isError).toBe(false)

    /* 3. Explicit >budget blocking shell is still denied immediately by monotonic toolGuard */
    expect(handlers.toolGuard({ name: 'bash', arguments: { command: 'sleep 30', timeoutMs: 30_000 } })).toBeTruthy()
    expect(handlers.toolGuard({ name: 'bash', arguments: { command: 'sleep 30', timeoutMs: 30_000, run_in_background: true } })).toBeUndefined()
  })

  it('M2G1-T9 (Hotfix 4 + Cross-Session Promotion): cordis.patch.yml configures single root skill-filesystem with amadeus-bundle, includeDefaultRoots:false, watch:false (zero duplicate watcher)', () => {
    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    const presetIdx = patchText.indexOf("name: '@deepseek-ai/dsh-agent-preset'")
    const compIdx = patchText.indexOf('- id: amadeus-components')
    const topSection = patchText.slice(0, compIdx)
    const presetSection = patchText.slice(presetIdx, compIdx)
    /* Single root-level skill-filesystem mount inherited by amadeus-router, standard, and amadeus-worker (zero duplicate watcher). */
    const sfMatches = [...topSection.matchAll(/name:\s*'@deepseek-ai\/dsh-skill-filesystem'/g)]
    expect(sfMatches.length).toBe(1)
    const sfIdx = topSection.indexOf("name: '@deepseek-ai/dsh-skill-filesystem'")
    expect(sfIdx).toBeGreaterThan(-1)
    const sfBlock = topSection.slice(sfIdx, sfIdx + 420)
    expect(sfBlock).toMatch(/providerName:\s*['"]?amadeus-bundle['"]?/)
    expect(sfBlock).toMatch(/includeDefaultRoots:\s*false/)
    expect(sfBlock).toMatch(/watch:\s*false/)
    /* In DSH Desktop, dsh-web-app/cordis.patch.yml:650-651 explicitly disables root tool-skill,
     * so preset-amadeus-router keeps exactly 1 scoped tool-skill to expose the skill loader tool. */
    const toolSkillCount = [...presetSection.matchAll(/name:\s*'@deepseek-ai\/dsh-tool-skill'/g)].length
    expect(toolSkillCount).toBe(1)
  })
})
