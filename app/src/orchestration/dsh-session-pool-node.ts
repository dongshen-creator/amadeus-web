/* Spec 027 · Layer 2: Thin Amadeus / DSH Adapter & Built-in `cap.dsh.session-pool` Component.
 *
 * Architectural guarantees (D1–D5, R-1–R-6, Rv-5):
 *  - Wraps the standalone zero-dependency `packages/swappable-session-pool` deterministic state machine.
 *  - Reuses ONLY public DSH seams (`ctx.sessionController`, `dsh-work-bridge`, `session-binding-registry`,
 *    `ProviderTrafficShaper`, and `GlobalWorkspace`).
 *  - Uses stable logical `bindingKey` + independent monotonic `generation` (NEVER stacked `-v2-v2` suffixes).
 *  - Pool sessions NEVER emit user-facing speech directly (all expression flows GW -> SpeechIntent -> Language).
 *  - Fail-closed when GW is unavailable (refuses new commitments/side-effects).
 *  - Exposes sanitized `listSessionPools()` metrics & `controlSessionPool()` 4-state receipts (`receive` /
 *    `control-applied` / `quiescent` / `unsupported`) with zero leaked timers/sessions on dispose.
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  createSwappableSessionPool,
  type AdapterInspectResult,
  type AdapterSendInput,
  type AdapterSendResult,
  type AdapterSpawnInput,
  type AdapterSteerInput,
  type AdapterSteerResult,
  type PoolControlCommand,
  type PoolControlResult,
  type PoolMetricsSnapshot,
  type ProviderProfile,
  type SessionBackendAdapter,
  type SessionSlotHandle,
  type SwappableSessionPool,
} from '../../../packages/swappable-session-pool/src/index.ts'
import type { ComponentDecl, Id, JsonValue, Schema } from './ir.ts'
import { ENVELOPE_PROTOCOL_VERSION, createTemporalFoldedPacket, utf8ByteLength } from './envelope.ts'
import type { GlobalWorkspace } from './workspace.ts'
import type { SessionBindingRegistry } from './session-binding-registry.ts'
import type { createDshWorkBridge } from './dsh-work-bridge.ts'
import type { ProviderTrafficShaper } from './traffic-shaper.ts'
import type { AuthorizedModelRef } from './session-recovery.ts'
import { DEFAULT_MAX_NETWORK_LIFETIME_MS } from './topology-runtime.ts'
import type { ComponentHandler } from './host-service.ts'
import type { CircuitBreakerState, ComponentRegistrationHooks } from './core-plugin.ts'

export const DSH_SESSION_POOL_CAPABILITY_ID: Id = 'cap.dsh.session-pool'
export const DSH_SESSION_POOL_COMPONENT_ID: Id = 'amadeus.dsh-session-pool'

interface DshSessionControllerLike {
  create?(req?: { readonly workspaceId?: string; readonly cwd?: string }): Promise<{ readonly sessionId: string }>
  selectModel?(req: { readonly sessionId: string; readonly provider: string; readonly model: string }): Promise<unknown>
  rename?(req: { readonly sessionId: string; readonly title: string }): Promise<unknown>
}

export interface DshSessionPoolAdapterDeps {
  readonly ctx: Context
  readonly workBridge: ReturnType<typeof createDshWorkBridge>
  readonly sessionBindingRegistry: SessionBindingRegistry
  readonly trafficShaper: ProviderTrafficShaper
  readonly workspaceId?: string
  readonly trustDomain?: string
  readonly topologyId?: Id | null
  readonly nodeId?: Id | null
  readonly agentPreset?: string
  readonly systemPrompt?: string
  readonly allowedTools?: readonly string[]
}

function readSessionController(ctx: Context): DshSessionControllerLike | null {
  try {
    const get = (ctx as unknown as { get?(name: string): unknown }).get
    const sc = typeof get === 'function' ? get.call(ctx, 'sessionController') : undefined
    return sc && typeof sc === 'object' ? (sc as DshSessionControllerLike) : null
  } catch {
    return null
  }
}

function formatHandoffSeedText(input: AdapterSpawnInput): string {
  const h = input.handoff
  if (!h) return ''
  const parts = [
    `[HandoffPacket | bindingKey=${h.bindingKey} | generation=${h.generation}]`,
    `目标=${h.goalSummary}`,
  ]
  if (h.verifiedFacts.length > 0) parts.push(`已验证事实=${h.verifiedFacts.join('；')}`)
  if (h.artifactRefs.length > 0) parts.push(`产物句柄=${h.artifactRefs.join(', ')}`)
  if (h.cursor) parts.push(`游标=${h.cursor}`)
  if (h.committedSideEffectKeys.length > 0) parts.push(`已提交外部副作用（禁重放）=${h.committedSideEffectKeys.join(', ')}`)
  if (h.blockers.length > 0) parts.push(`已知阻塞=${h.blockers.join('；')}`)
  return parts.join('\n')
}

export function createDshSessionBackendAdapter(deps: DshSessionPoolAdapterDeps): SessionBackendAdapter {
  const { ctx, workBridge, sessionBindingRegistry, trafficShaper } = deps
  const pendingHandoffBySession = new Map<string, string>()
  const tokenEstimateBySession = new Map<string, number>()
  const lastActivityBySession = new Map<string, number>()
  const activeTaskBySession = new Map<string, string>()
  let fallbackSeq = 0

  return {
    async spawn(input: AdapterSpawnInput): Promise<SessionSlotHandle> {
      const sc = readSessionController(ctx)
      let sessionId = ''
      if (sc && typeof sc.create === 'function') {
        const created = await sc.create(deps.workspaceId ? { workspaceId: deps.workspaceId } : {})
        sessionId = String(created?.sessionId || '').trim()
        if (sessionId && input.provider && input.model && typeof sc.selectModel === 'function') {
          try {
            await sc.selectModel({ sessionId, provider: input.provider, model: input.model })
          } catch {
            /* fall back to host default model if selectModel unsupported */
          }
        }
        if (sessionId && typeof sc.rename === 'function') {
          try {
            await sc.rename({
              sessionId,
              title: `[Pool:${input.poolId}] ${input.partitionKey} (g${input.generation})`.slice(0, 60),
            })
          } catch {
            /* non-fatal */
          }
        }
      }
      if (!sessionId) {
        fallbackSeq += 1
        sessionId = `pool-slot-${input.poolId}-${input.partitionKey}-g${input.generation}-${fallbackSeq}`
      }
      const handoffText = formatHandoffSeedText(input)
      if (handoffText) pendingHandoffBySession.set(sessionId, handoffText)
      tokenEstimateBySession.set(sessionId, 0)
      lastActivityBySession.set(sessionId, Date.now())

      /* Record stable logical bindingKey + independent monotonic generation (ZERO -v2-v2 suffixes!) */
      sessionBindingRegistry.upsert({
        bindingKey: input.bindingKey,
        sessionId,
        role: 'session-pool-slot',
        trustDomain: deps.trustDomain || 'local-trusted',
        topologyId: deps.topologyId ?? null,
        nodeId: deps.nodeId ?? null,
        sessionTitle: `Pool:${input.poolId}:${input.partitionKey}`,
        state: 'active',
        generation: input.generation,
      })

      return Object.freeze({
        sessionId,
        bindingKey: input.bindingKey,
        generation: input.generation,
        leaseId: input.leaseId,
        provider: input.provider,
        model: input.model,
        tier: input.tier,
        spawnedAt: Date.now(),
      })
    },

    async send(handle: SessionSlotHandle, input: AdapterSendInput): Promise<AdapterSendResult> {
      const seed = pendingHandoffBySession.get(handle.sessionId)
      const fullPrompt = seed ? `${seed}\n\n${input.prompt}` : input.prompt

      const dispatched = await workBridge.dispatchDshTask({
        sessionId: handle.sessionId,
        mode: 'queue',
        title: `Pool:${input.partitionKey}`.slice(0, 60),
        prompt: fullPrompt,
        provider: handle.provider,
        model: handle.model,
        ...(deps.workspaceId ? { workspaceId: deps.workspaceId } : {}),
        ...(deps.agentPreset ? { agentPreset: deps.agentPreset } : {}),
        ...(deps.systemPrompt ? { systemPrompt: deps.systemPrompt } : {}),
        ...(deps.allowedTools && deps.allowedTools.length > 0 ? { allowedTools: deps.allowedTools } : {}),
        ...(deps.topologyId ? { topologyId: deps.topologyId } : {}),
      })
      if (!dispatched.ok) {
        const msg = dispatched.message || dispatched.code || 'dispatch-failed'
        if (/429|rate[\s_-]?limit/i.test(msg)) {
          trafficShaper.recordRateLimit(handle.provider)
          return { ok: false, errorCode: 'rate-limit-429', error: msg }
        }
        return { ok: false, errorCode: 'session-error', error: msg }
      }
      /* Only clear pending handoff seed AFTER dispatchDshTask succeeds so transient failure preserves handoff. */
      if (seed) pendingHandoffBySession.delete(handle.sessionId)
      activeTaskBySession.set(handle.sessionId, dispatched.value.taskId)
      try {
        const waited = await workBridge.waitForTaskCompletion(dispatched.value.taskId, input.signal)
        lastActivityBySession.set(handle.sessionId, Date.now())
        if (input.signal?.aborted) {
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' }
        }
        if (waited && waited.status === 'error') {
          const errMsg = waited.error || 'session-task-error'
          if (/429|rate[\s_-]?limit/i.test(errMsg)) {
            trafficShaper.recordRateLimit(handle.provider)
            return { ok: false, errorCode: 'rate-limit-429', error: errMsg }
          }
          return { ok: false, errorCode: 'session-error', error: errMsg }
        }
        const outText = String(waited?.summary || waited?.lastActivity || '').trim()
        const deltaTokens = Math.max(64, Math.ceil((fullPrompt.length + outText.length) / 3))
        const totalTokens = (tokenEstimateBySession.get(handle.sessionId) ?? 0) + deltaTokens
        tokenEstimateBySession.set(handle.sessionId, totalTokens)
        return {
          ok: true,
          output: outText,
          tokenUsage: totalTokens,
        }
      } finally {
        activeTaskBySession.delete(handle.sessionId)
      }
    },

    async steer(handle: SessionSlotHandle, input: AdapterSteerInput): Promise<AdapterSteerResult> {
      const res = await workBridge.steerDshTask({
        sessionId: handle.sessionId,
        text: input.guidance,
      })
      return {
        ok: res.ok,
        supported: true,
        detail: res.ok ? 'steered' : res.message || res.code,
      }
    },

    async inspect(handle: SessionSlotHandle): Promise<AdapterInspectResult> {
      const probe = await workBridge.probeSessionLive(handle.sessionId).catch(() => null)
      return {
        alive: Boolean(probe?.tail?.live || probe?.ok) || tokenEstimateBySession.has(handle.sessionId),
        healthy: true,
        contextTokens: tokenEstimateBySession.get(handle.sessionId) ?? 0,
        lastActivityAt: lastActivityBySession.get(handle.sessionId) ?? handle.spawnedAt,
      }
    },

    async cancelAndDrain(handle: SessionSlotHandle, reason: string): Promise<{ readonly quiescent: boolean; readonly detail?: string }> {
      const taskId = activeTaskBySession.get(handle.sessionId)
      let quiescent = true
      let detail = `drained:${reason}`
      try {
        if (taskId) {
          const cancelRes = workBridge.cancelDshTask(taskId)
          const hasQuiescent = cancelRes.receipts.some((r) => r.state === 'quiescent')
          const hasUnsupportedOrRejected = cancelRes.receipts.some(
            (r) => r.state === 'unsupported' || r.disposition === 'rejected',
          )
          quiescent = Boolean(cancelRes.ok && (hasQuiescent || !hasUnsupportedOrRejected))
          detail = cancelRes.ok ? `drained:${reason}` : cancelRes.error || 'cancel-failed'
        } else {
          const get = (ctx as unknown as { get?(name: string): unknown }).get
          const agents = typeof get === 'function' ? (get.call(ctx, 'agents') as { get?(id: string): { cancel?(): void } | undefined } | undefined) : undefined
          const live = agents?.get?.(handle.sessionId)
          if (live && typeof live.cancel === 'function') live.cancel()
        }
      } catch (err) {
        quiescent = false
        detail = err instanceof Error ? err.message : String(err)
      }
      activeTaskBySession.delete(handle.sessionId)
      return { quiescent, detail }
    },

    async close(handle: SessionSlotHandle): Promise<void> {
      pendingHandoffBySession.delete(handle.sessionId)
      tokenEstimateBySession.delete(handle.sessionId)
      lastActivityBySession.delete(handle.sessionId)
      activeTaskBySession.delete(handle.sessionId)
    },
  }
}

export interface RegisterDshSessionPoolDeps {
  readonly ctx: Context
  readonly principalId: Id
  readonly getGeneration: () => number
  readonly workspace: GlobalWorkspace
  readonly workBridge: ReturnType<typeof createDshWorkBridge>
  readonly sessionBindingRegistry: SessionBindingRegistry
  readonly trafficShaper: ProviderTrafficShaper
  readonly getCircuitBreakerState: () => CircuitBreakerState
  readonly getAuthorizedModelPool: () => readonly AuthorizedModelRef[]
  readonly getOrCreateNodeStats: (
    topologyId: Id,
    nodeId: Id,
  ) => {
    status: string
    healthState: 'healthy' | 'degraded' | 'error' | 'paused'
    inFlight: number
    boundSessionId: string | null
    sessionTitle: string | null
  }
  readonly envelopeSchema: Schema
  readonly registerComponent: (
    decl: ComponentDecl,
    handler: ComponentHandler,
    hooks?: ComponentRegistrationHooks,
  ) => () => void
}

export interface DshSessionPoolRuntime {
  listSessionPools(): readonly PoolMetricsSnapshot[]
  controlSessionPool(poolId: string, cmd: PoolControlCommand): Promise<PoolControlResult>
  hasActivePoolSessionId(sessionId: string): boolean
  disposeTopologyPools(topologyId: Id, nodeIds?: readonly Id[]): Promise<void>
  disposeAll(): Promise<void>
}

export function registerDshSessionPoolComponent(deps: RegisterDshSessionPoolDeps): DshSessionPoolRuntime {
  const {
    ctx,
    workspace,
    workBridge,
    sessionBindingRegistry,
    trafficShaper,
    getCircuitBreakerState,
    getAuthorizedModelPool,
    getOrCreateNodeStats,
    registerComponent,
  } = deps

  const pools = new Map<string, SwappableSessionPool>()
  const poolMeta = new Map<string, { readonly topologyId: Id | null; readonly nodeId: Id | null; readonly configFingerprint: string }>()
  const farExpiry = Date.now() + DEFAULT_MAX_NETWORK_LIFETIME_MS

  const resolveProviders = (cfg: Record<string, JsonValue>): readonly ProviderProfile[] => {
    const raw = cfg['providers']
    if (Array.isArray(raw) && raw.length > 0) {
      const parsed: ProviderProfile[] = []
      for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const rec = item as Record<string, JsonValue>
        const provider = typeof rec['provider'] === 'string' ? rec['provider'].trim() : ''
        const model = typeof rec['model'] === 'string' ? rec['model'].trim() : ''
        const tier = typeof rec['tier'] === 'string' && rec['tier'].trim() ? rec['tier'].trim() : 'standard'
        if (provider && model) parsed.push({ provider, model, tier })
      }
      if (parsed.length > 0) return parsed
    }
    const authPool = getAuthorizedModelPool()
    if (authPool.length > 0) {
      return authPool.map((m) => ({ provider: m.provider, model: m.model, tier: 'standard' }))
    }
    return [{ provider: 'dsh-default', model: 'default', tier: 'standard' }]
  }

  const baseProps = deps.envelopeSchema.type === 'object' ? deps.envelopeSchema.properties : {}
  const sessionPoolInputSchema: Schema = Object.freeze({
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: Object.freeze({
      ...baseProps,
      partitionKey: { type: 'string' as const, maxLength: 128 },
      threadId: { type: 'string' as const, maxLength: 128 },
    }),
  })
  const envelopeInputPort = Object.freeze({
    name: 'input',
    direction: 'in' as const,
    eventType: 'amadeus.envelope',
    schema: sessionPoolInputSchema,
    classification: 'local-text',
    maxPayloadBytes: 16_384,
    required: false,
    purpose: 'consume' as const,
  })
  const envelopeOutputPort = Object.freeze({
    name: 'output',
    direction: 'out' as const,
    eventType: 'amadeus.envelope',
    schema: deps.envelopeSchema,
    classification: 'local-text',
    maxPayloadBytes: 16_384,
  })

  const getOrCreatePool = async (poolId: string, cfg: Record<string, JsonValue>, topologyId?: Id, nodeId?: Id): Promise<SwappableSessionPool> => {
    const resolvedProviders = resolveProviders(cfg)
    const minSessions = typeof cfg['minSessions'] === 'number' ? cfg['minSessions'] : 1
    const maxSessions = typeof cfg['maxSessions'] === 'number' ? cfg['maxSessions'] : 4
    const warmStandby = cfg['warmStandby'] === true
    const maxContextTokens = typeof cfg['maxContextTokens'] === 'number' ? cfg['maxContextTokens'] : 100_000
    const stallTimeoutMs = typeof cfg['stallTimeoutMs'] === 'number' ? cfg['stallTimeoutMs'] : 60_000
    const idleScaleDownMs = typeof cfg['idleScaleDownMs'] === 'number' ? cfg['idleScaleDownMs'] : 0
    const workspaceId = typeof cfg['workspaceId'] === 'string' && cfg['workspaceId'].trim() ? cfg['workspaceId'].trim() : undefined
    const trustDomain = typeof cfg['trustDomain'] === 'string' && cfg['trustDomain'].trim() ? cfg['trustDomain'].trim() : 'local-trusted'
    const agentPreset = typeof cfg['agentPreset'] === 'string' && cfg['agentPreset'].trim() ? cfg['agentPreset'].trim() : undefined
    const systemPrompt = typeof cfg['systemPrompt'] === 'string' && cfg['systemPrompt'].trim() ? cfg['systemPrompt'].trim() : undefined
    const allowedTools = Array.isArray(cfg['allowedTools'])
      ? (cfg['allowedTools'] as JsonValue[]).map((x) => String(x || '').trim()).filter(Boolean)
      : undefined
    const configFingerprint = JSON.stringify({
      providers: resolvedProviders,
      minSessions,
      maxSessions,
      warmStandby,
      maxContextTokens,
      stallTimeoutMs,
      idleScaleDownMs,
      workspaceId,
      trustDomain,
      agentPreset,
      systemPrompt,
      allowedTools,
    })
    const existing = pools.get(poolId)
    const existingMeta = poolMeta.get(poolId)
    if (existing && !existing.getMetrics().disposed && existingMeta?.configFingerprint === configFingerprint) {
      return existing
    }
    if (existing) {
      pools.delete(poolId)
      poolMeta.delete(poolId)
      await existing.dispose().catch(() => {})
    }
    const adapter = createDshSessionBackendAdapter({
      ctx,
      workBridge,
      sessionBindingRegistry,
      trafficShaper,
      workspaceId,
      trustDomain,
      topologyId: topologyId ?? null,
      nodeId: nodeId ?? null,
      agentPreset,
      systemPrompt,
      allowedTools,
    })
    const pool = createSwappableSessionPool({
      poolId,
      adapter,
      providers: resolvedProviders,
      minSessions,
      maxSessions,
      warmStandby,
      maxContextTokens,
      stallTimeoutMs,
      idleScaleDownMs,
      isProviderRateLimited: (provider) => trafficShaper.isProviderRateLimited(provider),
      onSwap: (ev) => {
        try {
          const pkt = createTemporalFoldedPacket({
            messageId: `tfp-pool-swap-${ev.poolId}-${ev.toGeneration}-${ev.timestampMs}`,
            correlationId: `corr-pool-${ev.poolId}`,
            tier: 'component-gw',
            nodeId: DSH_SESSION_POOL_COMPONENT_ID,
            generation: deps.getGeneration(),
            observedAt: ev.timestampMs,
            deltaMs: 0,
            durationMs: 0,
            ttlMs: 300_000,
            stage: 'pool-hot-swap',
            summary: `SessionPool ${ev.poolId}/${ev.partitionKey} hot-swapped g${ev.fromGeneration}->g${ev.toGeneration} (${ev.reason}, provider=${ev.toProvider})`.slice(0, 220),
            provenance: 'tool',
            evidenceIds: [ev.bindingKey],
            dataPurpose: 'internal-record',
          })
          workspace.submitTemporalPacket(pkt, { nowMs: ev.timestampMs, bucketKey: `pool:${ev.poolId}` })
        } catch {
          /* isolate workspace projection */
        }
      },
    })
    pools.set(poolId, pool)
    poolMeta.set(poolId, { topologyId: topologyId ?? null, nodeId: nodeId ?? null, configFingerprint })
    return pool
  }

  registerComponent(
    {
      category: 'processing',
      componentId: DSH_SESSION_POOL_COMPONENT_ID,
      version: '1.0.0',
      capabilityId: DSH_SESSION_POOL_CAPABILITY_ID,
      execution: 'native',
      maxInstances: 8,
      classifications: Object.freeze(['local-text']),
      inputs: Object.freeze([envelopeInputPort]),
      outputs: Object.freeze([envelopeOutputPort]),
      activations: Object.freeze(['finite', 'event-driven']),
      control: Object.freeze({ context: true, receipt: true, cancel: true, quiescent: true }),
      budget: Object.freeze({ maxSteps: 32, maxWallMs: 120_000, maxTokens: 65_536 }),
      expiresAt: farExpiry,
    },
    async (inputs, exec) => {
      /* Dual Circuit-Breaker (D1/R-5): Fail-closed when GW is unavailable — refuse new commitments/side-effects! */
      const cb = getCircuitBreakerState()
      if (cb.gwUnavailable || workspace.isDisposed() || workspace.isAdmissionBlocked()) {
        throw new Error('gw-unavailable: cap.dsh.session-pool refuses new work while GW is unavailable')
      }
      const cfg = (exec.nodeConfig ?? {}) as Record<string, JsonValue>
      const primary = inputs['input'] ?? Object.values(inputs)[0]
      const rec = primary && typeof primary === 'object' && !Array.isArray(primary) ? (primary as Record<string, JsonValue>) : {}
      const upstreamText = typeof primary === 'string' ? primary : typeof rec['text'] === 'string' ? rec['text'] : typeof rec['summary'] === 'string' ? rec['summary'] : ''
      const partitionKey =
        (typeof rec['partitionKey'] === 'string' && rec['partitionKey'].trim()) ||
        (typeof rec['threadId'] === 'string' && rec['threadId'].trim()) ||
        (typeof cfg['partitionKey'] === 'string' && cfg['partitionKey'].trim()) ||
        'default'
      const poolId =
        (typeof cfg['poolId'] === 'string' && cfg['poolId'].trim()) ||
        `${exec.topologyId || 'topo'}:${exec.nodeId}`
      const basePrompt =
        typeof cfg['prompt'] === 'string' && cfg['prompt'].trim()
          ? cfg['prompt'].trim()
          : typeof cfg['instruction'] === 'string' && cfg['instruction'].trim()
            ? cfg['instruction'].trim()
            : `Execute pool role ${exec.nodeId}`
      const prompt = upstreamText ? `${basePrompt}\n\n${upstreamText}` : basePrompt
      const pool = await getOrCreatePool(poolId, cfg, exec.topologyId, exec.nodeId)
      const res = await pool.submit({
        taskId: `pool-task-${exec.runId}-${exec.nodeId}`,
        partitionKey,
        prompt,
        goalSummary: basePrompt.slice(0, 180),
        ...(typeof cfg['preferredTier'] === 'string' && cfg['preferredTier'].trim() ? { preferredTier: cfg['preferredTier'].trim() } : {}),
        ...(typeof cfg['preferredProvider'] === 'string' && cfg['preferredProvider'].trim() ? { preferredProvider: cfg['preferredProvider'].trim() } : {}),
        signal: exec.signal,
      })
      if (!res.ok) {
        throw new Error(res.error || res.code || `cap.dsh.session-pool (${poolId}) failed`)
      }
      const finalText = String(res.output || '').trim() || `[${poolId}:${partitionKey}] completed`
      const nowMs = Date.now()
      const handleId = `art-pool-${exec.nodeId}-g${res.generation}-${nowMs}`
      if (exec.topologyId && res.sessionId) {
        const ns = getOrCreateNodeStats(exec.topologyId, exec.nodeId)
        ns.boundSessionId = res.sessionId
        ns.sessionTitle = `Pool:${poolId}:${partitionKey}`
      }
      workspace.registerArtifactHandle(
        {
          handleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: DSH_SESSION_POOL_COMPONENT_ID,
          capturedAt: nowMs,
          expiresAt: nowMs + DEFAULT_MAX_NETWORK_LIFETIME_MS,
          trustDomain: 'local-foreground',
          summary: finalText.slice(0, 240),
          availableRepresentations: ['derived', 'raw'],
          bytes: utf8ByteLength(finalText),
          targetBinding: {
            nodeId: exec.nodeId,
            poolId,
            partitionKey,
            generation: res.generation,
            ...(res.sessionId ? { sessionId: res.sessionId } : {}),
            ...(exec.topologyId ? { topologyId: exec.topologyId } : {}),
          },
        },
        async (rep) => ({
          ok: true,
          handleId,
          modality: 'text',
          mimeType: 'text/plain',
          representation: rep,
          text: rep === 'raw' ? finalText : finalText.slice(0, 240),
          bytes: utf8ByteLength(rep === 'raw' ? finalText : finalText.slice(0, 240)),
          capturedAt: nowMs,
        }),
      )
      /* Fold compact state update into GW with expandRef — NEVER speak directly to user! */
      try {
        const pkt = createTemporalFoldedPacket({
          messageId: `tfp-pool-res-${poolId}-${exec.runId}-${res.generation}`,
          correlationId: `corr-${exec.runId}`,
          causationId: exec.causationId ?? null,
          tier: 'component-gw',
          nodeId: DSH_SESSION_POOL_COMPONENT_ID,
          generation: deps.getGeneration(),
          observedAt: nowMs,
          deltaMs: 0,
          durationMs: 0,
          ttlMs: 300_000,
          stage: 'pool-turn-completed',
          summary: `Pool ${poolId}/${partitionKey} (g${res.generation}): ${finalText.slice(0, 160)}`,
          provenance: 'tool',
          evidenceIds: [handleId],
          expandRef: {
            handleId,
            availableRepresentations: ['derived', 'raw'],
            trustDomain: 'local-foreground',
            byteLength: utf8ByteLength(finalText),
          },
          dataPurpose: 'internal-record',
        })
        workspace.submitTemporalPacket(pkt, { nowMs, bucketKey: `pool:${poolId}` })
      } catch {
        /* isolate projection error */
      }

      return {
        output: {
          text: finalText.slice(0, 15_000),
          handleId,
          ...(res.sessionId ? { sessionId: res.sessionId } : {}),
          role: poolId,
          upstreamNodeId: exec.nodeId,
          causationId: exec.causationId ?? exec.runId,
          generation: res.generation,
          summary: finalText.slice(0, 240),
        },
      }
    },
    { builtin: true },
  )

  return {
    listSessionPools(): readonly PoolMetricsSnapshot[] {
      return Object.freeze([...pools.values()].map((p) => p.getMetrics()))
    },

    async controlSessionPool(poolId: string, cmd: PoolControlCommand): Promise<PoolControlResult> {
      const pool = pools.get(String(poolId || '').trim())
      if (!pool) {
        return {
          ok: false,
          code: 'partition-not-found',
          receipts: [
            Object.freeze({
              state: 'unsupported' as const,
              action: cmd.action,
              timestampMs: Date.now(),
              reason: `pool-not-found:${poolId}`,
            }),
          ],
          error: `pool not found: ${poolId}`,
        }
      }
      return pool.control(cmd)
    },

    hasActivePoolSessionId(sessionId: string): boolean {
      const sid = String(sessionId || '').trim()
      if (!sid) return false
      for (const pool of pools.values()) {
        const m = pool.getMetrics()
        if (m.disposed || m.stopped) continue
        if (m.partitions.some((p) => p.activeSessionId === sid)) return true
      }
      return false
    },

    async disposeTopologyPools(topologyId: Id, nodeIds?: readonly Id[]): Promise<void> {
      const targetTid = String(topologyId || '').trim()
      if (!targetTid) return
      const nodeSet = Array.isArray(nodeIds) && nodeIds.length > 0 ? new Set(nodeIds.map((x) => String(x))) : null
      const toDispose: SwappableSessionPool[] = []
      for (const [pid, meta] of [...poolMeta.entries()]) {
        if (meta.topologyId !== targetTid) continue
        if (nodeSet && (!meta.nodeId || !nodeSet.has(meta.nodeId))) continue
        const p = pools.get(pid)
        pools.delete(pid)
        poolMeta.delete(pid)
        if (p) toDispose.push(p)
      }
      await Promise.all(toDispose.map((p) => p.dispose().catch(() => {})))
    },

    async disposeAll(): Promise<void> {
      const all = [...pools.values()]
      pools.clear()
      poolMeta.clear()
      await Promise.all(all.map((p) => p.dispose().catch(() => {})))
    },
  }
}

export { ENVELOPE_PROTOCOL_VERSION }
