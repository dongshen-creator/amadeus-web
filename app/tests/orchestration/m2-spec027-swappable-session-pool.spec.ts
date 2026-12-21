/* Spec 027 · Swappable Session Pool (cap.dsh.session-pool), HF-1 (No Instant Auto-Archive + Unarchive/Read),
 * HF-2 (Client Draft Persistence Across Real React Unmount/Remount), OSS Hygiene Gate & Portable Skill Sync.
 *
 * Covers ASP-01 ~ ASP-09 strictly against real production entrypoints.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createAmadeusCoreInstance } from '../../src/orchestration/index.ts'
import { resolveAutonomousRoute } from '../../src/orchestration/heterogeneous-nodes.ts'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const REPO_ROOT = resolve(process.cwd(), '..')
const SSP_PKG_ROOT = join(REPO_ROOT, 'packages', 'swappable-session-pool')
const PORTABLE_DOC_PATH = join(REPO_ROOT, 'docs', 'AMADEUS-PORTABLE-SKILL.md')
const PORTABLE_BUNDLE_PATH = join(REPO_ROOT, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'PORTABLE-SKILL.md')
const CLIENT_JS_PATH = join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const EPHEMERAL_REG_PATH = pathToFileURL(
  join(REPO_ROOT, 'bundles', 'amadeus', 'components', 'processing', 'session-orchestrator', 'subagent-pool-and-archive.js'),
).href

function makeMockDshHost(opts?: {
  readonly failProviderOnce?: string
  readonly archivedInit?: readonly string[]
}) {
  const tmp = mkdtempSync(join(tmpdir(), 'ama-spec027-'))
  const root = new Context()
  let sessSeq = 0
  const archivedIds = new Set<string>(opts?.archivedInit ?? [])
  const unarchiveCalls: string[] = []
  const archiveCalls: string[] = []
  const promptCalls: Array<{ sessionId: string; text: string; mode?: string }> = []
  const selectedModels = new Map<string, { provider: string; model: string }>()
  const sessionEvents = new Map<string, Array<Record<string, unknown>>>()
  let failedOnce = false

  const pushEvent = (sid: string, ev: Record<string, unknown>) => {
    const arr = sessionEvents.get(sid) ?? []
    arr.push(ev)
    sessionEvents.set(sid, arr)
  }

  for (const archSid of archivedIds) {
    pushEvent(archSid, {
      type: 'user/message',
      data: { message: { role: 'user', content: [{ type: 'text', text: 'Archived task prompt' }] } },
    })
    pushEvent(archSid, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: `Archived result for ${archSid}` }] } },
    })
  }

  const agentsMap = new Map<string, Record<string, unknown>>()
  const workspaceRegistry = {
    list: () => [{ id: 'ws-1', title: 'Workspace 1', path: tmp, sessionIds: [...agentsMap.keys()] }],
    get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', title: 'Workspace 1', path: tmp, sessionIds: [...agentsMap.keys()] } : undefined),
    get archivedSessionIds() {
      return [...archivedIds]
    },
    archiveSession: async (sid: string) => {
      archiveCalls.push(sid)
      archivedIds.add(sid)
    },
    unarchiveSession: async (sid: string) => {
      unarchiveCalls.push(sid)
      archivedIds.delete(sid)
    },
  }

  const sessionController = {
    create: async () => {
      sessSeq += 1
      const sessionId = `dsh-sess-${sessSeq}`
      agentsMap.set(sessionId, {
        id: sessionId,
        status: 'idle',
        session: {
          header: { cwd: tmp },
          deriveMessages: () =>
            (sessionEvents.get(sessionId) ?? []).map((e) => e.message).filter(Boolean),
        },
        cancel: () => {},
      })
      return { sessionId }
    },
    resolveAgent: async (sid: string) => {
      if (archivedIds.has(sid)) {
        return { error: { code: 'session-archived', message: `session ${sid} is archived` } }
      }
      if (!agentsMap.has(sid)) {
        agentsMap.set(sid, {
          id: sid,
          status: 'idle',
          session: {
            header: { cwd: tmp },
            deriveMessages: () => (sessionEvents.get(sid) ?? []).map((e) => e.message).filter(Boolean),
          },
          cancel: () => {},
        })
      }
      return { agent: agentsMap.get(sid) }
    },
    selectModel: async (req: { sessionId: string; provider: string; model: string }) => {
      selectedModels.set(req.sessionId, { provider: req.provider, model: req.model })
    },
    prompt: async (req: { sessionId: string; prompt?: string; content?: Array<{ text?: string }>; mode?: string }) => {
      const txt =
        typeof req.prompt === 'string'
          ? req.prompt
          : Array.isArray(req.content)
            ? req.content.map((c) => c.text || '').join('\n')
            : ''
      promptCalls.push({ sessionId: req.sessionId, text: txt, mode: req.mode })
      const sel = selectedModels.get(req.sessionId)
      if (opts?.failProviderOnce && sel?.provider === opts.failProviderOnce && !failedOnce) {
        failedOnce = true
        throw new Error('HTTP 429 rate_limit_exceeded')
      }
      pushEvent(req.sessionId, {
        type: 'user/message',
        data: { message: { role: 'user', content: [{ type: 'text', text: txt }] } },
      })
      pushEvent(req.sessionId, {
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: `Done[${sel?.provider ?? 'default'}/${sel?.model ?? 'default'}]: ${txt.slice(0, 60)}` }],
          },
        },
      })
      return { ok: true, summary: `Done[${sel?.provider ?? 'default'}/${sel?.model ?? 'default'}]: ${txt.slice(0, 60)}` }
    },
    inspect: async (sid: string) => ({
      header: { cwd: tmp },
      events: sessionEvents.get(sid) ?? [],
    }),
  }

  const sessionQuery = {
    observeSession: async (sid: string) => ({
      header: { cwd: tmp },
      events: sessionEvents.get(sid) ?? [],
      [Symbol.dispose]() {},
    }),
  }

  const agents = {
    get: (sid: string) => agentsMap.get(sid),
  }

  const provide = (k: string, v: unknown) => {
    ;(root as unknown as { provide(n: string): void; set(n: string, val: unknown): void }).provide(k)
    ;(root as unknown as { set(n: string, val: unknown): void }).set(k, v)
  }
  provide('workspaceRegistry', workspaceRegistry)
  provide('sessionController', sessionController)
  provide('sessionQuery', sessionQuery)
  provide('agents', agents)

  const core = createAmadeusCoreInstance(root, {
    principalId: 'owner-live',
    personaId: 'amadeus',
    memoryDbPath: join(tmp, 'mem', 'amadeus.sqlite'),
    memoryAssetDir: join(tmp, 'mem', 'assets'),
    durableExecutionPath: join(tmp, 'durable.json'),
    curatedMcpEnabled: false,
    autoImportFromWife: false,
  } as Parameters<typeof createAmadeusCoreInstance>[1])

  const cleanup = async () => {
    await core.hostMemoryRuntime.dispose()
    core.disposeAll()
    await root.fiber.dispose()
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }

  return {
    tmp,
    root,
    core,
    archivedIds,
    unarchiveCalls,
    archiveCalls,
    promptCalls,
    selectedModels,
    cleanup,
  }
}

function collectFilesRecursive(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      collectFilesRecursive(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

describe('Spec 027: Swappable Session Pool (cap.dsh.session-pool), HF-1, HF-2 & Portable Skill (ASP-01 ~ ASP-09)', () => {
  it('ASP-01: cap.dsh.session-pool mounts inside continuous topology passing all 8 compile checks & GW control reachability', async () => {
    const host = makeMockDshHost()
    try {
      const comps = host.core.listTopologyComponents()
      const poolComp = comps.components.find((c) => c.capabilityId === 'cap.dsh.session-pool')
      expect(poolComp).toBeDefined()
      expect(poolComp?.category).toBe('processing')
      expect(poolComp?.maxInstances).toBe(8)

      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: {
          text: { type: 'string' as const, maxLength: 1024 },
          partitionKey: { type: 'string' as const, maxLength: 128 },
          summary: { type: 'string' as const, maxLength: 512 },
        },
      }
      host.core.registerSource({
        sourceId: 'src.asp01.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      host.core.registerComponent(
        {
          category: 'input-channel',
          componentId: 'asp01.in',
          version: '1.0.0',
          capabilityId: 'cap.asp01.in',
          sourceId: 'src.asp01.in',
          maxInstances: 2,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (inp) => ({ output: inp.input ?? { text: 'ping' } }),
      )

      const mounted = await host.core.submitDynamicTopology({
        topologyId: 'topo.asp01.pool-continuous',
        runMode: 'continuous',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in1', capabilityId: 'cap.asp01.in' },
          {
            nodeId: 'pool1',
            capabilityId: 'cap.dsh.session-pool',
            config: {
              poolId: 'asp01-pool',
              minSessions: 1,
              maxSessions: 3,
              prompt: 'Process incoming event',
            },
          },
        ],
        edges: [{ fromNodeId: 'in1', fromPort: 'output', toNodeId: 'pool1', toPort: 'input' }],
        workspaceRelations: [
          { nodeId: 'in1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
          { nodeId: 'pool1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(mounted.ok).toBe(true)
      expect(host.core.getMountedTopology('topo.asp01.pool-continuous')?.status).toBe('active')

      const emitted = await host.core.emitContinuousSourceEvent('src.asp01.in', { text: 'run step 1', partitionKey: 'p-1' })
      expect(emitted.triggeredTopologyIds).toContain('topo.asp01.pool-continuous')
      const pools = host.core.listSessionPools()
      expect(pools.some((p) => p.poolId === 'asp01-pool' && p.partitionCount >= 1)).toBe(true)
      const activePoolSid = pools.find((p) => p.poolId === 'asp01-pool')?.partitions[0]?.activeSessionId
      expect(activePoolSid).toBeTruthy()
      expect(host.core.hasActivePoolSessionId(activePoolSid!)).toBe(true)

      const stop = host.core.stopDynamicTopology({ topologyId: 'topo.asp01.pool-continuous', actor: 'human', reason: 'done' })
      await stop.drainPromise
      expect(stop.ok).toBe(true)
      /* Audit P0 regression: stopDynamicTopology MUST drain/dispose topology pools & clear active pool session locks! */
      expect(host.core.listSessionPools().some((p) => p.poolId === 'asp01-pool')).toBe(false)
      expect(host.core.hasActivePoolSessionId(activePoolSid!)).toBe(false)
    } finally {
      await host.cleanup()
    }
  })

  it('ASP-02: continuous topology hot-swaps DSH Session zero-interruption with monotonic SessionBindingRegistry generation and NO -v2-v2 suffix', async () => {
    const host = makeMockDshHost()
    try {
      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: { text: { type: 'string' as const, maxLength: 1024 }, partitionKey: { type: 'string' as const, maxLength: 128 } },
      }
      host.core.registerSource({
        sourceId: 'src.asp02.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      host.core.registerComponent(
        {
          category: 'input-channel',
          componentId: 'asp02.in',
          version: '1.0.0',
          capabilityId: 'cap.asp02.in',
          sourceId: 'src.asp02.in',
          maxInstances: 2,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (inp) => ({ output: inp.input ?? { text: 'ping' } }),
      )

      const mounted = await host.core.submitDynamicTopology({
        topologyId: 'topo.asp02.swap',
        runMode: 'continuous',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in1', capabilityId: 'cap.asp02.in' },
          {
            nodeId: 'pool1',
            capabilityId: 'cap.dsh.session-pool',
            config: { poolId: 'asp02-pool', minSessions: 1, maxSessions: 2, prompt: 'Handle work' },
          },
        ],
        edges: [{ fromNodeId: 'in1', fromPort: 'output', toNodeId: 'pool1', toPort: 'input' }],
        workspaceRelations: [
          { nodeId: 'in1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
          { nodeId: 'pool1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(mounted.ok).toBe(true)

      await host.core.emitContinuousSourceEvent('src.asp02.in', { text: 'turn 1', partitionKey: 'alpha' })
      const b1 = host.core.listSessionBindings().find((b) => b.bindingKey.includes('asp02-pool') && b.bindingKey.includes('alpha'))
      expect(b1).toBeDefined()
      expect(b1!.generation).toBe(1)

      /* Hot-swap twice -> generation strictly increments 1 -> 2 -> 3, bindingKey NEVER accumulates -v2-v2! */
      const sw1 = await host.core.controlSessionPool('asp02-pool', { action: 'hot-swap', partitionKey: 'alpha', reason: 'manual' })
      expect(sw1.ok).toBe(true)
      const sw2 = await host.core.controlSessionPool('asp02-pool', { action: 'hot-swap', partitionKey: 'alpha', reason: 'manual' })
      expect(sw2.ok).toBe(true)

      await host.core.emitContinuousSourceEvent('src.asp02.in', { text: 'turn 2 post swap', partitionKey: 'alpha' })
      const b2 = host.core.listSessionBindings().find((b) => b.bindingKey === b1!.bindingKey)
      expect(b2).toBeDefined()
      expect(b2!.generation).toBe(3)
      expect(b2!.sessionId).not.toBe(b1!.sessionId)
      expect(b2!.bindingKey).not.toMatch(/-v2/i)
      expect(b2!.sessionId).not.toMatch(/-v2-v2/i)

      const stop = host.core.stopDynamicTopology({ topologyId: 'topo.asp02.swap', actor: 'human', reason: 'done' })
      await stop.drainPromise
    } finally {
      await host.cleanup()
    }
  })

  it('ASP-03: GW control commands pause / resume / steer / hot-swap / stop on cap.dsh.session-pool return honest 4-state receipts', async () => {
    const host = makeMockDshHost()
    try {
      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: { text: { type: 'string' as const, maxLength: 512 }, partitionKey: { type: 'string' as const, maxLength: 64 } },
      }
      host.core.registerSource({
        sourceId: 'src.asp03.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      host.core.registerComponent(
        {
          category: 'input-channel',
          componentId: 'asp03.in',
          version: '1.0.0',
          capabilityId: 'cap.asp03.in',
          sourceId: 'src.asp03.in',
          maxInstances: 2,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (inp) => ({ output: inp.input ?? { text: 'go' } }),
      )

      const mounted = await host.core.submitDynamicTopology({
        topologyId: 'topo.asp03.ctrl',
        runMode: 'continuous',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in1', capabilityId: 'cap.asp03.in' },
          { nodeId: 'pool1', capabilityId: 'cap.dsh.session-pool', config: { poolId: 'asp03-pool', maxSessions: 2 } },
        ],
        edges: [{ fromNodeId: 'in1', fromPort: 'output', toNodeId: 'pool1', toPort: 'input' }],
        workspaceRelations: [
          { nodeId: 'in1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
          { nodeId: 'pool1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })
      expect(mounted.ok).toBe(true)
      await host.core.emitContinuousSourceEvent('src.asp03.in', { text: 'init', partitionKey: 'k1' })

      const pause = await host.core.controlSessionPool('asp03-pool', { action: 'pause' })
      expect(pause.ok).toBe(true)
      expect(pause.receipts.map((r) => r.state)).toEqual(['receive', 'control-applied', 'quiescent'])

      const resume = await host.core.controlSessionPool('asp03-pool', { action: 'resume' })
      expect(resume.ok).toBe(true)
      expect(resume.receipts.some((r) => r.state === 'control-applied')).toBe(true)

      const steer = await host.core.controlSessionPool('asp03-pool', { action: 'steer', partitionKey: 'k1', guidance: 'Focus on summary' })
      expect(steer.ok).toBe(true)
      expect(steer.receipts.some((r) => r.state === 'control-applied')).toBe(true)

      const swap = await host.core.controlSessionPool('asp03-pool', { action: 'hot-swap', partitionKey: 'k1', reason: 'manual' })
      expect(swap.ok).toBe(true)
      expect(swap.receipts.some((r) => r.state === 'quiescent')).toBe(true)

      const stopPool = await host.core.controlSessionPool('asp03-pool', { action: 'stop' })
      expect(stopPool.ok).toBe(true)
      expect(stopPool.receipts.some((r) => r.state === 'quiescent')).toBe(true)

      const stop = host.core.stopDynamicTopology({ topologyId: 'topo.asp03.ctrl', actor: 'human', reason: 'done' })
      await stop.drainPromise
    } finally {
      await host.cleanup()
    }
  })

  it('ASP-04: Dual circuit-breaker proof — Language unavailable => 0 direct user speech; GW unavailable => rejects new pool commitments/side-effects', async () => {
    const host = makeMockDshHost()
    try {
      const directSpeechEmitted: string[] = []
      host.core.setLanguageComposer(async (c) => {
        directSpeechEmitted.push(c.text)
        return { ok: true, text: c.text }
      })

      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: { text: { type: 'string' as const, maxLength: 512 }, partitionKey: { type: 'string' as const, maxLength: 64 } },
      }
      host.core.registerSource({
        sourceId: 'src.asp04.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      host.core.registerComponent(
        {
          category: 'input-channel',
          componentId: 'asp04.in',
          version: '1.0.0',
          capabilityId: 'cap.asp04.in',
          sourceId: 'src.asp04.in',
          maxInstances: 2,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (inp) => ({ output: inp.input ?? { text: 'work' } }),
      )

      await host.core.submitDynamicTopology({
        topologyId: 'topo.asp04.cb',
        runMode: 'continuous',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in1', capabilityId: 'cap.asp04.in' },
          { nodeId: 'pool1', capabilityId: 'cap.dsh.session-pool', config: { poolId: 'asp04-pool', maxSessions: 2 } },
        ],
        edges: [{ fromNodeId: 'in1', fromPort: 'output', toNodeId: 'pool1', toPort: 'input' }],
        workspaceRelations: [
          { nodeId: 'in1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
          { nodeId: 'pool1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })

      /* 1. Language breaker ON -> pool executes background work ONLY, emits ZERO direct speech to user! */
      host.core.setCircuitBreakerState({ languageUnavailable: true })
      await host.core.emitContinuousSourceEvent('src.asp04.in', { text: 'compute under language outage', partitionKey: 'cb1' })
      expect(directSpeechEmitted).toHaveLength(0)

      /* 2. GW breaker ON -> pool refuses new commitments/side-effects (fail-closed!) */
      const promptsBefore = host.promptCalls.length
      host.core.setCircuitBreakerState({ gwUnavailable: true, languageUnavailable: false })
      const lifecycles: Array<{ ok: boolean; error?: string }> = []
      const offLife = host.core.onTopologyLifecycle((ev) => {
        if (ev.phase === 'run-completed' && ev.runOutcome) {
          lifecycles.push({ ok: ev.runOutcome.ok, error: ev.runOutcome.error })
        }
      })
      await host.core.emitContinuousSourceEvent('src.asp04.in', { text: 'blocked under gw outage', partitionKey: 'cb1' })
      offLife()
      expect(host.promptCalls.length).toBe(promptsBefore)
      expect(lifecycles.some((l) => l.ok === false)).toBe(true)

      host.core.setCircuitBreakerState({ gwUnavailable: false })
      const stop = host.core.stopDynamicTopology({ topologyId: 'topo.asp04.cb', actor: 'human', reason: 'done' })
      await stop.drainPromise
    } finally {
      await host.cleanup()
    }
  })

  it('ASP-05: ProviderTrafficShaper 429 integration triggers automatic hot-swap onto healthy alternative provider', async () => {
    const host = makeMockDshHost({ failProviderOnce: 'provider-alpha' })
    try {
      host.core.setAuthorizedModelPool([
        { provider: 'provider-alpha', model: 'model-a' },
        { provider: 'provider-beta', model: 'model-b' },
      ])
      const farExp = Date.now() + 86_400_000
      const schema = {
        type: 'object' as const,
        additionalProperties: false as const,
        required: [] as const,
        properties: { text: { type: 'string' as const, maxLength: 512 }, partitionKey: { type: 'string' as const, maxLength: 64 } },
      }
      host.core.registerSource({
        sourceId: 'src.asp05.in',
        version: '1.0.0',
        eventType: 'amadeus.envelope',
        schema,
        delivery: { kind: 'event' },
        classification: 'local-text',
        maxPayloadBytes: 4096,
        expiresAt: farExp,
      })
      host.core.registerComponent(
        {
          category: 'input-channel',
          componentId: 'asp05.in',
          version: '1.0.0',
          capabilityId: 'cap.asp05.in',
          sourceId: 'src.asp05.in',
          maxInstances: 2,
          classifications: ['local-text'],
          inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
          outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
          activations: ['finite', 'event-driven'],
          control: { context: true, receipt: true, cancel: true, quiescent: true },
          budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 512 },
          expiresAt: farExp,
        },
        async (inp) => ({ output: inp.input ?? { text: 'run' } }),
      )

      await host.core.submitDynamicTopology({
        topologyId: 'topo.asp05.429',
        runMode: 'continuous',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in1', capabilityId: 'cap.asp05.in' },
          {
            nodeId: 'pool1',
            capabilityId: 'cap.dsh.session-pool',
            config: {
              poolId: 'asp05-pool',
              maxSessions: 2,
              providers: [
                { provider: 'provider-alpha', model: 'model-a', tier: 'standard' },
                { provider: 'provider-beta', model: 'model-b', tier: 'standard' },
              ],
            },
          },
        ],
        edges: [{ fromNodeId: 'in1', fromPort: 'output', toNodeId: 'pool1', toPort: 'input' }],
        workspaceRelations: [
          { nodeId: 'in1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
          { nodeId: 'pool1', readFields: ['focus'], writeKinds: ['state'], writeFields: ['summary'] },
        ],
      })

      await host.core.emitContinuousSourceEvent('src.asp05.in', { text: 'trigger 429 failover', partitionKey: 'p429' })
      const poolSnap = host.core.listSessionPools().find((p) => p.poolId === 'asp05-pool')
      expect(poolSnap).toBeDefined()
      expect(poolSnap!.swapReasons['rate-limit-429']).toBeGreaterThanOrEqual(1)
      expect(poolSnap!.partitions[0]?.provider).toBe('provider-beta')

      const stop = host.core.stopDynamicTopology({ topologyId: 'topo.asp05.429', actor: 'human', reason: 'done' })
      await stop.drainPromise
    } finally {
      await host.cleanup()
    }
  })

  it('ASP-06: OSS Hygiene Gate (OSS_HYGIENE_CLEAN=True) — zero deps, zero app/src imports, zero private paths/tokens/persona/domain terms', () => {
    const pkgJson = JSON.parse(readFileSync(join(SSP_PKG_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(Object.keys(pkgJson.dependencies ?? {})).toEqual([])
    expect(existsSync(join(SSP_PKG_ROOT, 'LICENSE'))).toBe(true)
    expect(existsSync(join(SSP_PKG_ROOT, 'README.md'))).toBe(true)

    const COMMON_HYGIENE_RE =
      /(?:<USER>|dongshen|~\/\.wife|\\\.wife\b|[A-Za-z]:\\|牧濑红莉栖|红莉栖|克里斯蒂娜|冈部|touhou|thwiki|minecraft|bilichat)/i
    const PKG_ISOLATION_RE = /(?:@deepseek-ai\/|app\/src\/|studio-bridge)/i
    const SECRET_LITERAL_RE = /(?:\bsk-live-[A-Za-z0-9]{12,}|\bghp_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b)/

    const pkgFiles = collectFilesRecursive(SSP_PKG_ROOT)
    const portableFiles = [PORTABLE_DOC_PATH, PORTABLE_BUNDLE_PATH]
    const hits: string[] = []
    for (const file of [...pkgFiles, ...portableFiles]) {
      if (!existsSync(file) || statSync(file).size > 2 * 1024 * 1024) continue
      const text = readFileSync(file, 'utf8')
      const isPkgFile = file.startsWith(SSP_PKG_ROOT)
      const isPkgTest = file.includes('swappable-session-pool.spec.ts')
      if (COMMON_HYGIENE_RE.test(text)) hits.push(`hygiene:${file}`)
      if (isPkgFile && PKG_ISOLATION_RE.test(text)) hits.push(`pkg-coupling:${file}`)
      if (!isPkgTest && SECRET_LITERAL_RE.test(text)) hits.push(`secret:${file}`)
    }
    expect(hits).toEqual([])
  })

  it('ASP-07 (HF-1): Amadeus-spawned sessions stay active on completion (not instantly archived), protect active references, read archived sessions cleanly, and auto-unarchive on resume', async () => {
    const host = makeMockDshHost({ archivedInit: ['sess-historical-archived-1'] })
    const tmpReg = mkdtempSync(join(tmpdir(), 'ama-hf1-reg-'))
    try {
      /* 1. resolveAutonomousRoute defaults autoArchiveOnComplete to FALSE even when ephemeral: true */
      const routeDef = resolveAutonomousRoute({
        preferredRoute: 'dsh-session',
        allowedModels: [{ provider: 'p1', model: 'm1' }],
        sessionOptions: { ephemeral: true },
      })
      expect(routeDef.ok).toBe(true)
      if (routeDef.ok) {
        expect(routeDef.sessionOptions.autoArchiveOnComplete).toBe(false)
      }

      /* 2. EphemeralSessionRegistry retains completed sessions by default (30m idle grace) & enforces active-reference lock */
      const regMod = (await import(EPHEMERAL_REG_PATH)) as {
        createEphemeralSessionRegistry: (o: Record<string, unknown>) => {
          registerEphemeral: (i: Record<string, unknown>) => Record<string, unknown>
          touchActivity: (sid: string) => Record<string, unknown> | null
          markCompleted: (sid: string, o?: Record<string, unknown>) => Record<string, unknown> | null
          autoArchiveIfEligible: (i: Record<string, unknown>) => Promise<Record<string, unknown>>
          sweepIdleEphemeralSessions: (i: Record<string, unknown>) => Promise<Record<string, unknown>>
        }
      }
      let nowMs = 1_700_000_000_000
      const reg = regMod.createEphemeralSessionRegistry({
        filePath: join(tmpReg, 'ephemeral.json'),
        ephemeralArchiveIdleGraceMs: 30 * 60_000,
        now: () => nowMs,
      })
      reg.registerEphemeral({ sessionId: 'sess-work-retain-1', title: 'Background analysis' })
      reg.markCompleted('sess-work-retain-1', { conclusionWritten: true })

      /* Immediately after completion -> MUST NOT archive! */
      const immRes = await reg.autoArchiveIfEligible({
        sessionId: 'sess-work-retain-1',
        conclusionWritten: true,
        needsHumanApproval: false,
        archiveFn: (sid: string) => host.core.archiveDshSession(sid),
      })
      expect(immRes.archived).toBe(false)
      expect(immRes.reason).toBe('idle-grace-retained')
      expect(host.archiveCalls).toEqual([])

      /* Touching activity on a completed-retained session resets completedAt & keeps it active across sweep! */
      const touched = reg.touchActivity('sess-work-retain-1')
      expect(touched?.status).toBe('active')
      expect(touched?.completedAt).toBeNull()
      nowMs += 31 * 60_000
      const sweptWhileActive = await reg.sweepIdleEphemeralSessions({
        hasActiveReference: () => false,
        archiveFn: (sid: string) => host.core.archiveDshSession(sid),
      })
      expect((sweptWhileActive.archivedSessionIds as string[])).not.toContain('sess-work-retain-1')
      reg.markCompleted('sess-work-retain-1', { conclusionWritten: true })

      /* After 31 minutes, if session still has active commitment/subscription/pool reference -> STILL mechanically blocked! */
      nowMs += 31 * 60_000
      const lockedRes = await reg.autoArchiveIfEligible({
        sessionId: 'sess-work-retain-1',
        conclusionWritten: true,
        needsHumanApproval: false,
        hasActiveReference: () => true,
        archiveFn: (sid: string) => host.core.archiveDshSession(sid),
      })
      expect(lockedRes.archived).toBe(false)
      expect(lockedRes.reason).toBe('active-reference-protected')
      expect(host.archiveCalls).toEqual([])

      /* Once idle past grace AND zero active references -> sweep archives cleanly */
      const swept = await reg.sweepIdleEphemeralSessions({
        hasActiveReference: () => false,
        archiveFn: (sid: string) => host.core.archiveDshSession(sid),
      })
      expect((swept.archivedSessionIds as string[])).toContain('sess-work-retain-1')

      /* 3. Reading a historically archived session succeeds read-only without unarchiving or throwing! */
      const tail = await host.core.readDshSessionTail('sess-historical-archived-1', 8)
      expect(tail.ok).toBe(true)
      expect(tail.messages.some((m) => m.text.includes('Archived result for sess-historical-archived-1'))).toBe(true)
      expect(host.unarchiveCalls).toEqual([])

      /* 4. Dispatching follow-up work to an archived session automatically calls unarchiveDshSession FIRST and resumes cleanly! */
      const resumed = await host.core.dispatchDshTask({
        sessionId: 'sess-historical-archived-1',
        title: 'Continue archived work',
        prompt: 'Pick up step 2',
      })
      expect(resumed.ok).toBe(true)
      expect(host.unarchiveCalls).toContain('sess-historical-archived-1')
      expect(host.archivedIds.has('sess-historical-archived-1')).toBe(false)

      /* 5. Explicitly frozen archived session MUST NOT be auto-unarchived when dispatching! */
      const freezeArch = await host.core.archiveDshSession('sess-historical-archived-1', { freeze: true })
      expect(freezeArch.ok).toBe(true)
      expect(host.core.isDshSessionFrozen('sess-historical-archived-1')).toBe(true)
      const blockedFrozen = await host.core.dispatchDshTask({
        sessionId: 'sess-historical-archived-1',
        title: 'Should refuse frozen',
        prompt: 'Do not auto-unarchive',
      })
      expect(blockedFrozen.ok).toBe(false)
      if (!blockedFrozen.ok) {
        expect(blockedFrozen.code).toBe('unauthorized')
        expect(blockedFrozen.message).toContain('session-frozen')
      }
    } finally {
      rmSync(tmpReg, { recursive: true, force: true })
      await host.cleanup()
    }
  })

  it('ASP-08 (HF-2): Real React unmount -> remount of AmadeusSurface preserves inputText, steerDraft, and questionDrafts; clears ONLY on send success and keeps on failure', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount-root"></div></body></html>', {
      url: 'http://127.0.0.1:18420/',
    })
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      sessionStorage: globalThis.sessionStorage,
      localStorage: globalThis.localStorage,
      fetch: globalThis.fetch,
      EventSource: (globalThis as Record<string, unknown>).EventSource,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }

    let chatShouldFail = true
    let holdStreamOpen = false
    const heldStreamRef: { close: (() => void) | null } = { close: null }
    const seededApprovals = [
      {
        approvalId: 'apr-hf2-1',
        sessionId: 'sess-hf2',
        sessionTitle: 'Worker HF2',
        toolName: 'edit_file',
        reason: 'Review edit',
        privacyNote: 'Safe preview',
        status: 'pending',
      },
    ]
    const seededQuestions = [
      {
        questionId: 'q-hf2-1',
        sessionId: 'sess-hf2',
        sessionTitle: 'Worker HF2',
        state: 'open',
        status: 'pending',
        questions: [
          { id: 'item-1', question: 'Select target', options: [{ label: 'Option A' }, { label: 'Option B' }] },
        ],
      },
    ]
    const mockFetch = vi.fn(async (url: unknown) => {
      const u = String(url)
      if (u.includes('/api/chat/stream')) {
        if (chatShouldFail) {
          return { ok: false, status: 500, body: null, text: async () => 'upstream busy' }
        }
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            if (holdStreamOpen) {
              heldStreamRef.close = () => {
                try {
                  controller.enqueue(encoder.encode('data: {"type":"done","text":"ok"}\n\n'))
                  controller.close()
                } catch {}
              }
              return
            }
            controller.enqueue(encoder.encode('data: {"type":"done","text":"ok"}\n\n'))
            controller.close()
          },
        })
        return { ok: true, status: 200, body: stream, text: async () => '' }
      }
      if (u.includes('/api/dsh/approvals/resolve')) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      if (u.includes('/api/dsh/questions/answer')) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          sessions: [],
          messages: [],
          pendingApprovals: seededApprovals,
          pendingUserQuestions: seededQuestions,
        }),
      }
    })

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      sessionStorage: dom.window.sessionStorage,
      localStorage: dom.window.localStorage,
      fetch: mockFetch,
      IS_REACT_ACT_ENVIRONMENT: true,
    })
    /* Dynamically import react-dom/client AFTER window/document exist so React 18 enables DOM input event listeners! */
    const { createRoot } = await import('react-dom/client')

    const registeredSlots: Array<{ meta: Record<string, unknown>; component: React.ComponentType<Record<string, unknown>> }> = []
    const loadedRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }
    ;(dom.window as unknown as Record<string, unknown>).__AMADEUS_ENABLE_TEST_HOOK__ = true
    ;(dom.window as unknown as Record<string, unknown>).__ModuleLoader__ = {
      load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
        loadedRef.current = def.factory((id: string) => (id === 'react' ? React : {}))
      },
    }
    ;(dom.window as unknown as Record<string, unknown>).fetch = mockFetch
    ;(dom.window as unknown as Record<string, unknown>).EventSource = class {
      addEventListener() {}
      close() {}
    }

    const cleanups: Array<() => void> = []
    let activeRoot: ReturnType<typeof createRoot> | null = null
    const mockCtx = {
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (meta: Record<string, unknown>, component: React.ComponentType<Record<string, unknown>>) => {
          registeredSlots.push({ meta, component })
          return () => {}
        },
      },
      sidebarRightTabs: {
        register: () => () => {},
      },
      effect: (fn: () => (() => void) | void) => {
        const off = fn()
        if (typeof off === 'function') cleanups.push(off)
      },
      inject: (_deps: unknown, cb?: (c: unknown) => unknown) => {
        if (typeof cb === 'function') cb(mockCtx)
      },
      get: () => undefined,
    }

    try {
      const code = readFileSync(CLIENT_JS_PATH, 'utf8')
      const sandbox = vm.createContext({
        window: dom.window,
        document: dom.window.document,
        sessionStorage: dom.window.sessionStorage,
        localStorage: dom.window.localStorage,
        navigator: dom.window.navigator,
        location: dom.window.location,
        fetch: mockFetch,
        EventSource: (dom.window as unknown as Record<string, unknown>).EventSource,
        URL: dom.window.URL,
        Blob: dom.window.Blob,
        TextDecoder,
        TextEncoder,
        ReadableStream,
        AbortController,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        console,
      })
      vm.runInContext(code, sandbox, { filename: 'bundles/amadeus/client.js' })
      expect(loadedRef.current?.apply).toBeTypeOf('function')
      loadedRef.current!.apply!(mockCtx)

      const mainSlot = registeredSlots.find((s) => s.meta.name === 'main' || s.meta.slot === 'main')
      expect(mainSlot).toBeDefined()
      const AmadeusSurface = mainSlot!.component

      /* Seed pending approval & pending user question in client store via window hook or fetch refresh */
      const hostHook = (dom.window as unknown as { __AMADEUS_TEST_STORE__?: { setState: (fn: (s: Record<string, unknown>) => Record<string, unknown>) => void } }).__AMADEUS_TEST_STORE__
      expect(hostHook).toBeDefined()
      hostHook!.setState((s) => ({
        ...s,
        pendingApprovals: seededApprovals,
        pendingUserQuestions: seededQuestions,
      }))

      const container = dom.window.document.getElementById('mount-root')!
      const setNativeInputValue = (el: HTMLInputElement, val: string) => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
        setter?.call(el, val)
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      }

      /* Mount #1: user types inputText, opens modify & types steerDraft, selects option & types questionDraft */
      activeRoot = createRoot(container)
      await act(async () => {
        activeRoot!.render(React.createElement(AmadeusSurface, { form: 'studio' }))
      })

      const mainInput = container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement | null
      expect(mainInput).not.toBeNull()
      await act(async () => {
        setNativeInputValue(mainInput!, 'Draft message across panel switch')
      })
      expect(mainInput!.value).toBe('Draft message across panel switch')

      /* Open modify approval input and type steerDraft */
      const modBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('修改参数'))
      expect(modBtn).toBeDefined()
      await act(async () => {
        modBtn!.click()
      })
      const steerInput = container.querySelector('input[placeholder*="输入修改参数"]') as HTMLInputElement | null
      expect(steerInput).not.toBeNull()
      await act(async () => {
        setNativeInputValue(steerInput!, 'Keep existing config flags')
      })

      /* Select option & type custom answer on question card */
      const optB = [...container.querySelectorAll('button.ama-q-opt')].find((b) => b.textContent?.includes('Option B'))
      expect(optB).toBeDefined()
      await act(async () => {
        ;(optB as HTMLButtonElement).click()
      })
      const qInput = container.querySelector('input[placeholder*="自定义补充答案"]') as HTMLInputElement | null
      expect(qInput).not.toBeNull()
      await act(async () => {
        setNativeInputValue(qInput!, 'Custom rationale text')
      })

      /* Simulate leaving Amadeus panel -> FULL React unmount! */
      await act(async () => {
        activeRoot!.unmount()
        activeRoot = null
      })
      expect(container.innerHTML).toBe('')

      /* Return to Amadeus panel -> fresh React mount! ALL drafts MUST be 100% preserved! */
      activeRoot = createRoot(container)
      await act(async () => {
        activeRoot!.render(React.createElement(AmadeusSurface, { form: 'studio' }))
      })

      const restoredMain = container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement | null
      expect(restoredMain?.value).toBe('Draft message across panel switch')

      const modBtn2 = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('修改参数'))
      if (modBtn2 && !container.querySelector('input[placeholder*="输入修改参数"]')) {
        await act(async () => {
          modBtn2.click()
        })
      }
      const restoredSteer = container.querySelector('input[placeholder*="输入修改参数"]') as HTMLInputElement | null
      expect(restoredSteer?.value).toBe('Keep existing config flags')

      const restoredQInput = container.querySelector('input[placeholder*="自定义补充答案"]') as HTMLInputElement | null
      expect(restoredQInput?.value).toBe('Custom rationale text')
      const restoredOptB = [...container.querySelectorAll('button.ama-q-opt')].find((b) => b.textContent?.includes('Option B'))
      expect(restoredOptB?.className).toContain('sel')

      /* Failed send (HTTP 500) MUST PRESERVE draft so user never loses typed text! */
      const formEl = restoredMain!.closest('form')!
      await act(async () => {
        formEl.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 30))
      })
      expect((container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement).value).toBe(
        'Draft message across panel switch',
      )

      /* Successful send (HTTP 200) clears draft IMMEDIATELY on acceptance (even while stream is still open),
       * preserves newly typed text B across mid-stream unmount/remount, and never resurrects sent text A! */
      chatShouldFail = false
      holdStreamOpen = true
      await act(async () => {
        formEl.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 25))
      })
      expect((container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement).value).toBe('')
      /* Type text B while stream A is still open, unmount, close stream A, remount -> text B survives & text A does not resurrect! */
      await act(async () => {
        setNativeInputValue(container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement, 'Follow-up text B while A streams')
      })
      await act(async () => {
        activeRoot!.unmount()
        activeRoot = null
      })
      if (heldStreamRef.close) {
        heldStreamRef.close()
        heldStreamRef.close = null
      }
      holdStreamOpen = false
      await new Promise((r) => setTimeout(r, 25))
      activeRoot = createRoot(container)
      await act(async () => {
        activeRoot!.render(React.createElement(AmadeusSurface, { form: 'studio' }))
      })
      expect((container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement).value).toBe(
        'Follow-up text B while A streams',
      )

      /* Secret guard regression: typing a secret prefix then full token MUST purge storage & memory completely! */
      const postSendInput = container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement
      await act(async () => {
        setNativeInputValue(postSendInput, 'api_key=')
        setNativeInputValue(postSendInput, 'api_key=sk-1234567890abcdefghij1234')
      })
      expect(dom.window.sessionStorage.getItem('amadeus:draft:studio')).toBeNull()
      expect(dom.window.localStorage.getItem('amadeus:draft:studio')).toBeNull()

      /* Unmount + remount after secret purge MUST NOT restore any leaked secret text! */
      await act(async () => {
        activeRoot!.unmount()
        activeRoot = null
      })
      activeRoot = createRoot(container)
      await act(async () => {
        activeRoot!.render(React.createElement(AmadeusSurface, { form: 'studio' }))
      })
      expect((container.querySelector('input[placeholder*="说点什么"]') as HTMLInputElement).value).toBe('')

      await act(async () => {
        if (activeRoot) {
          activeRoot.unmount()
          activeRoot = null
        }
        for (const off of cleanups.splice(0)) {
          try {
            off()
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 30))
      })
    } finally {
      if (activeRoot) {
        try {
          await act(async () => {
            activeRoot?.unmount()
          })
        } catch {}
        activeRoot = null
      }
      for (const off of cleanups) {
        try {
          off()
        } catch {}
      }
      dom.window.close()
      Object.assign(globalThis, prevGlobals)
    }
  })

  it('ASP-09: Single-source PORTABLE-SKILL.md includes cap.dsh.session-pool contract, HandoffPacket, fencing generation, session retention rules, byte parity & zero local refs', () => {
    const docMd = readFileSync(PORTABLE_DOC_PATH, 'utf8')
    const bundleMd = readFileSync(PORTABLE_BUNDLE_PATH, 'utf8')
    expect(docMd).toBe(bundleMd)
    expect(docMd).toContain('cap.dsh.session-pool')
    expect(docMd).toContain('HandoffPacket')
    expect(docMd).toContain('stale-generation-rejected')
    expect(docMd).toContain('ephemeralArchiveIdleGraceMs')
    expect(docMd).toContain('unarchiveDshSession')
    expect(docMd).not.toMatch(/\[[^\]]+\]\((?!#|https?:\/\/)[^)]+\)/)
    expect(docMd).not.toMatch(/file:\/\/\/|[A-Za-z]:\\/)
  })
})
