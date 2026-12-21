/* Built-in Multi-Instance Core Components & Language Composition Service extracted from core-plugin.ts
 * to keep core-plugin.ts a slim composition root (Rv-5).
 *
 * Registers:
 *   - cap.dsh.session-node       (amadeus.dsh-session-node)
 *   - cap.cognition.llm-step     (amadeus.cognition-llm-step)
 *   - cap.cognition.language     (amadeus.cognition-language — Rv-2 Decide/Generate/Commit enforced)
 *   - cap.cognition.deep-thinker (amadeus.cognition-deep-thinker)
 *   - amadeus-display            (cap.output.amadeus-display)
 */
import type { ComponentDecl, Id, JsonValue, Schema } from './ir.ts'
import {
  ENVELOPE_PROTOCOL_VERSION,
  createTemporalFoldedPacket,
  guardDataPurposeBoundary,
  utf8ByteLength,
} from './envelope.ts'
import type { GlobalWorkspace, SpeechIntent, WorkspaceContextQueryInput, WorkspaceContextQueryResult } from './workspace.ts'
import type { LanguageAuthority } from './language-authority.ts'
import type { PersonaAuthority } from './persona-authority.ts'
import {
  applyChannelExpressionProfile,
  buildExpressionCausalRecord,
  type ChannelExpressionProfile,
  type ChannelExpressionProfileRegistry,
  type ChannelStructuredPayload,
} from './channel-expression-profiles.ts'
import { DEFAULT_MAX_NETWORK_LIFETIME_MS } from './topology-runtime.ts'
import type { SessionBindingRegistry } from './session-binding-registry.ts'
import type { createDshWorkBridge } from './dsh-work-bridge.ts'
import type { AuthorizedModelRef } from './session-recovery.ts'
import {
  AMADEUS_DISPLAY_CAPABILITY_ID,
  AMADEUS_DISPLAY_COMPONENT_ID,
  createAmadeusDisplayDeclaration,
  type DisplayProjectionKernel,
  type DisplayViewModel,
} from './display-kernel.ts'
import type { ComponentHandler } from './host-service.ts'
import type {
  ChannelLanguageComposeRequest,
  ChannelLanguageComposeResult,
  ChannelLanguageComposerFn,
  CircuitBreakerState,
  ComponentRegistrationHooks,
} from './core-plugin.ts'

export interface BuiltinComponentsDeps {
  readonly principalId: Id
  readonly personaId: Id
  readonly getGeneration: () => number
  readonly workspace: GlobalWorkspace
  readonly languageAuthority: LanguageAuthority
  readonly personaAuthority?: PersonaAuthority
  readonly channelProfiles?: ChannelExpressionProfileRegistry
  readonly workBridge: ReturnType<typeof createDshWorkBridge>
  readonly sessionBindingRegistry: SessionBindingRegistry
  readonly displayKernel: DisplayProjectionKernel
  readonly syncDisplayTopologies: () => DisplayViewModel
  readonly getCircuitBreakerState: () => CircuitBreakerState
  readonly getRegisteredLanguageComposer: () => ChannelLanguageComposerFn | null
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
  readonly queryAndExpandWorkspaceContext: (input?: WorkspaceContextQueryInput) => Promise<WorkspaceContextQueryResult>
  readonly listDshModels: () => Promise<readonly { readonly provider: string; readonly model: string }[]>
  readonly invokeDshModel: (req: {
    readonly provider: string
    readonly model: string
    readonly system?: string
    readonly userText: string
    readonly maxTokens?: number
    readonly signal?: AbortSignal
  }) => Promise<
    | { readonly ok: true; readonly value: { readonly text: string } }
    | { readonly ok: false; readonly code?: string; readonly message?: string }
  >
}

export function registerCoreBuiltinComponents(deps: BuiltinComponentsDeps): {
  readonly composeChannelLanguage: (req: ChannelLanguageComposeRequest) => Promise<ChannelLanguageComposeResult>
} {
  const {
    principalId,
    personaId,
    workspace,
    languageAuthority,
    workBridge,
    sessionBindingRegistry,
    displayKernel,
    syncDisplayTopologies,
    getOrCreateNodeStats,
    registerComponent,
  } = deps

  const extractUpstreamEnvelope = (inputs: Readonly<Record<string, JsonValue>>) => {
    let text = ''
    let handleId = ''
    let upstreamNodeId = ''
    let speechIntentId = ''
    const primary = inputs['input'] ?? Object.values(inputs)[0]
    if (typeof primary === 'string') {
      text = primary
    } else if (primary && typeof primary === 'object' && !Array.isArray(primary)) {
      const rec = primary as Record<string, JsonValue>
      if (typeof rec['text'] === 'string') text = rec['text']
      else if (typeof rec['summary'] === 'string') text = rec['summary']
      if (typeof rec['handleId'] === 'string') handleId = rec['handleId']
      if (typeof rec['upstreamNodeId'] === 'string') upstreamNodeId = rec['upstreamNodeId']
      if (typeof rec['speechIntentId'] === 'string') speechIntentId = rec['speechIntentId']
    }
    return { text, handleId, upstreamNodeId, speechIntentId }
  }

  const farExpiry = Date.now() + 365 * 24 * 3600_000
  const envelopeInputSchema: Schema = Object.freeze({
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: {
      ...(deps.envelopeSchema.type === 'object' ? deps.envelopeSchema.properties : {}),
      speechIntentId: { type: 'string' as const, maxLength: 160 },
    },
  })
  const envelopeInputPort = Object.freeze({
    name: 'input',
    direction: 'in' as const,
    eventType: 'amadeus.envelope',
    schema: envelopeInputSchema,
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

  registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus.dsh-session-node',
      version: '1.0.0',
      capabilityId: 'cap.dsh.session-node',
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
      const cfg = (exec.nodeConfig ?? {}) as Record<string, JsonValue>
      const upstream = extractUpstreamEnvelope(inputs)
      const role = typeof cfg['role'] === 'string' && cfg['role'].trim() ? cfg['role'].trim() : exec.nodeId
      const basePrompt =
        typeof cfg['prompt'] === 'string' && cfg['prompt'].trim()
          ? cfg['prompt'].trim()
          : typeof cfg['instruction'] === 'string' && cfg['instruction'].trim()
            ? cfg['instruction'].trim()
            : `Execute role ${role}`
      const promptParts = [basePrompt]
      if (upstream.text) promptParts.push(`[上游节点 ${upstream.upstreamNodeId || 'upstream'} 传递内容]\n${upstream.text}`)
      if (upstream.handleId) promptParts.push(`[上游产物句柄 handleId=${upstream.handleId}]`)
      const allowedTools = Array.isArray(cfg['allowedTools'])
        ? (cfg['allowedTools'] as JsonValue[]).map((x) => String(x || '').trim()).filter(Boolean)
        : undefined
      const authPool = deps.getAuthorizedModelPool()
      const dispatched = await workBridge.dispatchDshTask({
        title: (typeof cfg['title'] === 'string' && cfg['title'].trim() ? cfg['title'].trim() : `Node:${role}`).slice(0, 96),
        prompt: promptParts.join('\n\n'),
        ...(typeof cfg['workspaceId'] === 'string' && cfg['workspaceId'].trim() ? { workspaceId: cfg['workspaceId'].trim() } : {}),
        ...(typeof cfg['provider'] === 'string' && cfg['provider'].trim() ? { provider: cfg['provider'].trim() } : {}),
        ...(typeof cfg['model'] === 'string' && cfg['model'].trim() ? { model: cfg['model'].trim() } : {}),
        ...(!(typeof cfg['provider'] === 'string' && cfg['provider'].trim() && typeof cfg['model'] === 'string' && cfg['model'].trim()) &&
        authPool.length > 0
          ? { authorizedModels: authPool }
          : {}),
        ...(cfg['explicitStrategy'] === true ? { explicitStrategy: true } : {}),
        ...(typeof cfg['reasoningEffort'] === 'string' && cfg['reasoningEffort'].trim()
          ? { reasoningEffort: cfg['reasoningEffort'].trim() }
          : {}),
        ...(typeof cfg['agentPreset'] === 'string' && cfg['agentPreset'].trim() ? { agentPreset: cfg['agentPreset'].trim() } : {}),
        ...(typeof cfg['systemPrompt'] === 'string' && cfg['systemPrompt'].trim()
          ? { systemPrompt: cfg['systemPrompt'].trim() }
          : {}),
        ...(allowedTools && allowedTools.length > 0 ? { allowedTools } : {}),
        ...(typeof cfg['reuseSessionId'] === 'string' && cfg['reuseSessionId'].trim()
          ? { sessionId: cfg['reuseSessionId'].trim() }
          : {}),
        ...(exec.topologyId ? { topologyId: exec.topologyId } : {}),
      })
      if (!dispatched.ok) {
        throw new Error(dispatched.message || `cap.dsh.session-node (${exec.nodeId}) dispatch failed`)
      }
      const nodeTitle = (typeof cfg['title'] === 'string' && cfg['title'].trim() ? cfg['title'].trim() : `Node:${role}`).slice(0, 96)
      if (exec.topologyId) {
        const ns = getOrCreateNodeStats(exec.topologyId, exec.nodeId)
        ns.boundSessionId = dispatched.value.sessionId
        ns.sessionTitle = nodeTitle
        sessionBindingRegistry.upsert({
          bindingKey: `topology:${exec.topologyId}:${exec.nodeId}`,
          sessionId: dispatched.value.sessionId,
          sessionTitle: nodeTitle,
          role,
          trustDomain: typeof cfg['trustDomain'] === 'string' && cfg['trustDomain'].trim() ? cfg['trustDomain'].trim() : 'local-trusted',
          topologyId: exec.topologyId,
          nodeId: exec.nodeId,
          state: 'active',
        })
      }
      const waited = await workBridge.waitForTaskCompletion(dispatched.value.taskId, exec.signal)
      if (exec.topologyId) {
        sessionBindingRegistry.markCompleted(`topology:${exec.topologyId}:${exec.nodeId}`)
      }
      if (waited && waited.status === 'error' && !exec.signal.aborted) {
        throw new Error(waited.error || `cap.dsh.session-node (${exec.nodeId}) task failed`)
      }
      const finalText = String(waited?.summary || waited?.lastActivity || '').trim() || `[${role}] completed`
      const handleId = `art-topo-${exec.nodeId}-${Date.now()}`
      const nodeNow = Date.now()
      workspace.registerArtifactHandle(
        {
          handleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'amadeus.dsh-session-node',
          capturedAt: nodeNow,
          expiresAt: nodeNow + DEFAULT_MAX_NETWORK_LIFETIME_MS,
          trustDomain: 'local-foreground',
          summary: finalText.slice(0, 240),
          availableRepresentations: ['derived', 'raw'],
          bytes: utf8ByteLength(finalText),
          targetBinding: {
            nodeId: exec.nodeId,
            role,
            sessionId: dispatched.value.sessionId,
            taskId: dispatched.value.taskId,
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
          capturedAt: nodeNow,
        }),
      )
      return {
        output: {
          text: finalText.slice(0, 15_000),
          handleId,
          sessionId: dispatched.value.sessionId,
          taskId: dispatched.value.taskId,
          role,
          upstreamNodeId: exec.nodeId,
          causationId: exec.causationId ?? exec.runId,
          summary: finalText.slice(0, 240),
        },
      }
    },
    { builtin: true },
  )

  registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus.cognition-llm-step',
      version: '1.0.0',
      capabilityId: 'cap.cognition.llm-step',
      execution: 'native',
      maxInstances: 8,
      classifications: Object.freeze(['local-text']),
      inputs: Object.freeze([envelopeInputPort]),
      outputs: Object.freeze([envelopeOutputPort]),
      activations: Object.freeze(['finite', 'event-driven']),
      control: Object.freeze({ context: true, receipt: true, cancel: true, quiescent: true }),
      budget: Object.freeze({ maxSteps: 16, maxWallMs: 60_000, maxTokens: 32_768 }),
      expiresAt: farExpiry,
    },
    async (inputs, exec) => {
      const cfg = (exec.nodeConfig ?? {}) as Record<string, JsonValue>
      const upstream = extractUpstreamEnvelope(inputs)
      const role = typeof cfg['role'] === 'string' && cfg['role'].trim() ? cfg['role'].trim() : exec.nodeId
      const systemPrompt = typeof cfg['systemPrompt'] === 'string' ? cfg['systemPrompt'].trim() : undefined
      const promptLead = typeof cfg['prompt'] === 'string' && cfg['prompt'].trim() ? cfg['prompt'].trim() : ''
      const userText = [promptLead, upstream.text].filter(Boolean).join('\n\n') || `Step ${role}`
      let provider = typeof cfg['provider'] === 'string' ? cfg['provider'].trim() : ''
      let model = typeof cfg['model'] === 'string' ? cfg['model'].trim() : ''
      if (!provider || !model) {
        const discovered = await deps.listDshModels()
        if (discovered[0]) {
          provider = provider || discovered[0].provider
          model = model || discovered[0].model
        }
      }
      let outText = ''
      if (provider && model) {
        const res = await deps.invokeDshModel({
          provider,
          model,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          userText,
          maxTokens: typeof cfg['maxTokens'] === 'number' && cfg['maxTokens'] > 0 ? Math.min(8192, Math.round(cfg['maxTokens'])) : 1024,
          signal: exec.signal,
        })
        if (res.ok) {
          outText = res.value.text
        } else if (res.code !== 'unsupported') {
          throw new Error(res.message || `cap.cognition.llm-step (${exec.nodeId}) llm error`)
        }
      }
      if (!outText) outText = `[llm-step:${role}] ${userText.slice(0, 2000)}`
      const handleId = `art-llm-${exec.nodeId}-${Date.now()}`
      const llmNow = Date.now()
      workspace.registerArtifactHandle(
        {
          handleId,
          modality: 'text',
          mimeType: 'text/plain',
          sourceComponentId: 'amadeus.cognition-llm-step',
          capturedAt: llmNow,
          expiresAt: llmNow + DEFAULT_MAX_NETWORK_LIFETIME_MS,
          trustDomain: 'local-foreground',
          summary: outText.slice(0, 240),
          availableRepresentations: ['derived', 'raw'],
          bytes: utf8ByteLength(outText),
          targetBinding: {
            nodeId: exec.nodeId,
            role,
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(typeof cfg['reasoningEffort'] === 'string' ? { reasoningEffort: cfg['reasoningEffort'] } : {}),
          },
        },
        async (rep) => ({
          ok: true,
          handleId,
          modality: 'text',
          mimeType: 'text/plain',
          representation: rep,
          text: rep === 'raw' ? outText : outText.slice(0, 240),
          bytes: utf8ByteLength(rep === 'raw' ? outText : outText.slice(0, 240)),
          capturedAt: llmNow,
        }),
      )
      return {
        output: {
          text: outText.slice(0, 15_000),
          handleId,
          role,
          upstreamNodeId: exec.nodeId,
          causationId: exec.causationId ?? exec.runId,
          summary: outText.slice(0, 240),
        },
      }
    },
    { builtin: true },
  )

  const sanitizeLanguageOutput = (rawText: string, trustDomain: string): string => {
    let text = String(rawText || '')
      .replace(/\[(?:exp|mot|expr|motion|emotion|gesture|pause|tone)\s*:[^\]]*\]/gi, '')
      .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+/gi, '[已脱敏]')
      .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, '[已脱敏]')
      .replace(/\bPRIVATE_SECRET_[A-Za-z0-9_-]+\b/g, '[已脱敏]')
    if (trustDomain !== 'local-trusted' && trustDomain !== 'local-foreground') {
      text = text.replace(/\[(?:GW\s*发言候选[^\]]*|GW\s*自驱下一步意图[^\]]*|执行连续性事实脉冲[^\]]*|持久汇报[^\]]*)\]\s*/gi, '')
      try {
        const snap = workBridge.readSharedWorkspaceSnapshot()
        for (const fact of snap.sharedFacts ?? []) {
          if (fact.classification === 'local-private' || /private|secret/i.test(String(fact.classification || ''))) {
            const tokens = String(fact.summary || '')
              .split(/\s+/)
              .filter((tok) => tok.length >= 6)
            for (const tok of tokens) {
              if (text.includes(tok)) text = text.split(tok).join('[已按信任域裁剪]')
            }
          }
        }
      } catch {
        /* non-fatal workspace fact check */
      }
    }
    return text.replace(/\s{2,}/g, ' ').trim()
  }

  let langWritebackSeq = 0
  const composeChannelLanguage = async (req: ChannelLanguageComposeRequest): Promise<ChannelLanguageComposeResult> => {
    const channelId = String(req.channelId || 'general').trim() || 'general'
    const bucketKey = channelId.startsWith('channel:') ? channelId : `channel:${channelId}`
    const trustDomain =
      typeof req.trustDomain === 'string' && req.trustDomain.trim() ? req.trustDomain.trim() : 'local-trusted'
    const personaTone =
      typeof req.personaTone === 'string' && req.personaTone.trim() ? req.personaTone.trim() : 'natural'
    const nodeId = String(req.nodeId || `lang-${channelId}`).trim()
    const rawInputText = String(req.text || '').trim()
    const correlationId = String(req.correlationId || req.causationId || `corr-lang-${Date.now()}-${langWritebackSeq + 1}`).trim()
    const cb = deps.getCircuitBreakerState()
    if (cb.gwUnavailable || workspace.isDisposed()) {
      return Object.freeze({
        ok: false,
        code: 'gw-unavailable' as const,
        error: 'gw-unavailable: GW cannot issue SpeechIntent',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: 0,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        correlationId,
      })
    }
    if (cb.languageUnavailable) {
      return Object.freeze({
        ok: false,
        code: 'language-unavailable' as const,
        error: 'language-unavailable: Language component circuit-breaker is tripped',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: workspace.snapshot().frameRevision,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        correlationId,
      })
    }
    const inputPurposeGuard = guardDataPurposeBoundary({
      dataPurpose: req.dataPurpose,
      text: rawInputText,
      targetSurface: 'external-channel',
    })
    if (!inputPurposeGuard.ok) {
      return Object.freeze({
        ok: false,
        code: 'internal-record-prohibited' as const,
        error: inputPurposeGuard.reason,
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: workspace.snapshot().frameRevision,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        correlationId,
      })
    }
    const frameRevBefore = workspace.snapshot().frameRevision
    const candidateIntent: SpeechIntent | null =
      req.speechIntent ??
      (typeof req.speechIntentId === 'string' && req.speechIntentId.trim()
        ? workspace.getIssuedSpeechIntent(req.speechIntentId.trim())
        : null)
    if (!candidateIntent) {
      return Object.freeze({
        ok: false,
        code: 'missing-speech-intent' as const,
        error: 'Rv-2: Language requires a pre-adopted GW SpeechIntent (call adoptSpeechDecision first)',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        correlationId,
      })
    }
    const wsIntentCheck = workspace.validateSpeechIntent(candidateIntent)
    if (!wsIntentCheck.ok) {
      return Object.freeze({
        ok: false,
        code: 'speech-intent-invalid' as const,
        error: wsIntentCheck.message,
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        correlationId,
      })
    }
    const speechIntent = wsIntentCheck.value
    const preGenAuth = languageAuthority.validateForGeneration(speechIntent)
    if (!preGenAuth.ok) {
      return Object.freeze({
        ok: false,
        code: preGenAuth.code ?? ('speech-intent-invalid' as const),
        error: preGenAuth.reason ?? 'SpeechIntent rejected by GW language authority before generation',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker: false,
        gwContextUsed: false,
        speechIntent,
        correlationId,
      })
    }
    /* G3 (V9): Resolve & enforce declarative ChannelExpressionProfile BEFORE invoking LLM (0 LLM calls on suppressed chatter!). */
    const shouldResolveProfile = Boolean(
      req.channelProfile ||
        req.channelProfileId ||
        req.channelKind ||
        req.notificationKind ||
        channelId.toLowerCase().startsWith('im:') ||
        channelId.toLowerCase().startsWith('async:'),
    )
    const activeProfile: ChannelExpressionProfile | null =
      req.channelProfile ??
      (req.channelProfileId && deps.channelProfiles ? deps.channelProfiles.getProfile(req.channelProfileId) : null) ??
      (shouldResolveProfile && deps.channelProfiles ? deps.channelProfiles.resolveForChannel(channelId, req.channelKind) : null)
    if (activeProfile) {
      const preProfileCheck = applyChannelExpressionProfile({
        profile: activeProfile,
        speechIntent,
        text: rawInputText || 'pending',
        notificationKind: req.notificationKind,
        dataPurpose: req.dataPurpose ?? 'human-expression',
        evidenceIds: req.evidenceIds,
      })
      if (!preProfileCheck.allowed) {
        const causalRecord = buildExpressionCausalRecord({
          eventId: null,
          correlationId,
          commitmentId: speechIntent.commitmentIds?.[0] ?? null,
          matchedPolicyId: activeProfile.profileId,
          sourceScope: channelId,
          gwAdmissionResult: 'admitted',
          attentionDecision: 'fold-to-bucket',
          actionDecision: 'none',
          speechDecision: 'silent',
          speechIntentId: speechIntent.intentId,
          authorityResult: 'approved',
          deliveryResult: 'blocked',
          blockedReason: preProfileCheck.code,
          nextRetryAt: null,
        })
        return Object.freeze({
          ok: false,
          code: preProfileCheck.code as ChannelLanguageComposeResult['code'],
          error: preProfileCheck.reason,
          text: '',
          trustDomain,
          channelId,
          bucketKey,
          basedOnFrameRevision: frameRevBefore,
          handleId: '',
          usedUnifiedTalker: false,
          gwContextUsed: false,
          speechIntent,
          channelProfileId: activeProfile.profileId,
          causalRecord,
          correlationId,
        })
      }
    }
    const gwContext = await deps.queryAndExpandWorkspaceContext({
      query: rawInputText || channelId,
      focusChannels: [bucketKey],
      callerTrustDomain: trustDomain,
      maxBytes: 3072,
      allowExpand: true,
    })
    const gwContextUsed =
      gwContext.matchedPackets.length > 0 ||
      gwContext.expandedDetails.length > 0 ||
      gwContext.activeActivities.length > 0 ||
      gwContext.activeSituation.length > 0
    let expressedText = rawInputText
    let usedUnifiedTalker = false
    let modelUsed: { readonly provider: string; readonly model: string } | undefined
    const provider = typeof req.provider === 'string' ? req.provider.trim() : ''
    const model = typeof req.model === 'string' ? req.model.trim() : ''
    const composer = deps.getRegisteredLanguageComposer()
    const HARD_COMPOSER_BLOCKS = new Set([
      'gw-unavailable',
      'language-unavailable',
      'internal-record-prohibited',
      'missing-speech-intent',
      'speech-intent-invalid',
      'unauthorized',
      'stale-generation',
      'expired',
      'audience-muted',
      'decision-superseded',
      'profile-suppressed-low-disturbance',
      'secret-prohibited',
    ])
    if (composer !== null) {
      try {
        const compRes = await composer({
          channelId,
          instanceId: nodeId,
          bucketKey,
          trustDomain,
          personaTone,
          text: rawInputText,
          gwContext,
          speechIntent,
          ...(activeProfile ? { channelProfile: activeProfile } : {}),
          ...(req.notificationKind ? { notificationKind: req.notificationKind } : {}),
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(req.signal ? { signal: req.signal } : {}),
        })
        if (compRes && !compRes.ok && compRes.code && HARD_COMPOSER_BLOCKS.has(compRes.code)) {
          return Object.freeze({
            ok: false,
            code: compRes.code as ChannelLanguageComposeResult['code'],
            error: compRes.error || compRes.code,
            text: '',
            trustDomain,
            channelId,
            bucketKey,
            basedOnFrameRevision: frameRevBefore,
            handleId: '',
            usedUnifiedTalker: Boolean(compRes.usedUnifiedTalker ?? true),
            gwContextUsed,
            speechIntent,
            ...(activeProfile ? { channelProfileId: activeProfile.profileId } : {}),
            correlationId,
          })
        }
        if (compRes && compRes.ok && typeof compRes.text === 'string' && compRes.text.trim().length > 0) {
          expressedText = compRes.text.trim()
          usedUnifiedTalker = Boolean(compRes.usedUnifiedTalker ?? true)
          modelUsed = compRes.modelUsed
        }
      } catch {
        /* fallback to headless model/sanitized expression below */
      }
    }
    if (!usedUnifiedTalker && rawInputText) {
      let effProvider = provider
      let effModel = model
      if (!effProvider || !effModel) {
        try {
          const models = await deps.listDshModels()
          if (models[0]) {
            effProvider = effProvider || models[0].provider
            effModel = effModel || models[0].model
          }
        } catch {
          /* ignore */
        }
      }
      if (effProvider && effModel) {
        const ctxLines = [
          ...gwContext.matchedPackets.slice(0, 4).map((p) => `[${p.bucketKey}|${p.stage}] ${p.summary}`),
          ...gwContext.expandedDetails.slice(0, 2).map((d) => `[detail:${d.handleId}] ${d.text}`),
        ].join('\n')
        const userWithCtx = ctxLines ? `${rawInputText}\n\n[GW Context (${trustDomain})]\n${ctxLines}` : rawInputText
        const profileNote = activeProfile ? ` Channel profile (${activeProfile.profileId}): ${activeProfile.styleHint} (max ${activeProfile.maxWords} words).` : ''
        const headlessPersona = deps.personaAuthority
          ? deps.personaAuthority.composeSystemPrefix({
              channelId,
              instanceId: nodeId,
              trustDomain,
              audience: speechIntent.audience,
              toneHint: personaTone,
              allowAvatarTags: false,
              speechIntentNote: `speechIntent=${speechIntent.purpose}/${speechIntent.allowedClaimScope}${profileNote}`,
            }).fullSystemPrompt
          : `You are ${personaId} expressing a response for channel "${channelId}" (trustDomain=${trustDomain}, tone=${personaTone}, speechIntent=${speechIntent.purpose}/${speechIntent.allowedClaimScope}).${profileNote} Never include private secrets or internal tags.`
        const res = await deps.invokeDshModel({
          provider: effProvider,
          model: effModel,
          system: headlessPersona,
          userText: userWithCtx,
          maxTokens: 512,
          ...(req.signal ? { signal: req.signal } : {}),
        })
        if (res.ok && res.value.text.trim()) {
          expressedText = res.value.text.trim()
          modelUsed = { provider: effProvider, model: effModel }
        }
      }
    }
    const postCb = deps.getCircuitBreakerState()
    if (postCb.gwUnavailable || workspace.isDisposed()) {
      return Object.freeze({
        ok: false,
        code: 'gw-unavailable' as const,
        error: 'gw-unavailable: GW tripped before commit',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker,
        gwContextUsed,
        speechIntent,
        correlationId,
      })
    }
    if (postCb.languageUnavailable) {
      return Object.freeze({
        ok: false,
        code: 'language-unavailable' as const,
        error: 'language-unavailable: Language tripped before commit',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker,
        gwContextUsed,
        speechIntent,
        correlationId,
      })
    }
    const preCommitAuth = languageAuthority.validateForCommit(speechIntent)
    if (!preCommitAuth.ok) {
      return Object.freeze({
        ok: false,
        code: preCommitAuth.code ?? ('decision-superseded' as const),
        error: preCommitAuth.reason ?? 'SpeechIntent superseded before commit',
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker,
        gwContextUsed,
        speechIntent,
        correlationId,
      })
    }
    const wsCommitCheck = workspace.validateSpeechIntent(speechIntent)
    if (!wsCommitCheck.ok) {
      return Object.freeze({
        ok: false,
        code: 'speech-intent-invalid' as const,
        error: wsCommitCheck.message,
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker,
        gwContextUsed,
        speechIntent,
        correlationId,
      })
    }
    let cleanedText = sanitizeLanguageOutput(expressedText, trustDomain)
    let structuredPayload: ChannelStructuredPayload | undefined
    if (activeProfile) {
      const postProfile = applyChannelExpressionProfile({
        profile: activeProfile,
        speechIntent,
        text: cleanedText,
        notificationKind: req.notificationKind,
        dataPurpose: 'human-expression',
        evidenceIds: req.evidenceIds,
      })
      if (!postProfile.allowed) {
        return Object.freeze({
          ok: false,
          code: postProfile.code as ChannelLanguageComposeResult['code'],
          error: postProfile.reason,
          text: '',
          trustDomain,
          channelId,
          bucketKey,
          basedOnFrameRevision: frameRevBefore,
          handleId: '',
          usedUnifiedTalker,
          gwContextUsed,
          speechIntent,
          channelProfileId: activeProfile.profileId,
          correlationId,
        })
      }
      cleanedText = postProfile.text
      structuredPayload = postProfile.structuredPayload
    }
    const outPurposeGuard = guardDataPurposeBoundary({ text: cleanedText, targetSurface: 'external-channel' })
    if (!outPurposeGuard.ok) {
      return Object.freeze({
        ok: false,
        code: 'internal-record-prohibited' as const,
        error: outPurposeGuard.reason,
        text: '',
        trustDomain,
        channelId,
        bucketKey,
        basedOnFrameRevision: frameRevBefore,
        handleId: '',
        usedUnifiedTalker,
        gwContextUsed,
        speechIntent,
        correlationId,
      })
    }
    const nowMs = Date.now()
    const handleId = `art-lang-${nodeId}-${nowMs}`
    const generation = deps.getGeneration()
    workspace.registerArtifactHandle(
      {
        handleId,
        modality: 'text',
        mimeType: 'text/plain',
        sourceComponentId: 'amadeus.cognition-language',
        capturedAt: nowMs,
        expiresAt: nowMs + DEFAULT_MAX_NETWORK_LIFETIME_MS,
        trustDomain,
        summary: cleanedText.slice(0, 240),
        availableRepresentations: ['derived', 'raw'],
        bytes: utf8ByteLength(cleanedText),
        targetBinding: { nodeId, channelId, bucketKey, trustDomain, basedOnFrameRevision: frameRevBefore },
      },
      async (rep) => ({
        ok: true,
        handleId,
        modality: 'text',
        mimeType: 'text/plain',
        representation: rep,
        text: rep === 'raw' ? cleanedText : cleanedText.slice(0, 240),
        bytes: utf8ByteLength(rep === 'raw' ? cleanedText : cleanedText.slice(0, 240)),
        capturedAt: nowMs,
      }),
    )
    langWritebackSeq += 1
    const exprMsgId = `lang-expr-${nodeId}-${langWritebackSeq}-${nowMs}`
    try {
      workspace.submitActivity(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: exprMsgId,
          correlationId,
          causationId: speechIntent.intentId,
          participantId: `amadeus.cognition-language:${nodeId}`,
          principalId,
          sessionId: null,
          personaId,
          generation,
          taskId: null,
          taskRevision: null,
          frameRevision: frameRevBefore,
          occurredAt: nowMs,
          recordedAt: nowMs,
          expiresAt: nowMs + 300_000,
          kind: 'progress',
          classification: 'dsh-activity-progress',
          provenance: {
            kind: 'inference',
            originId: `cap.cognition.language:${nodeId}`,
            evidenceIds: [handleId],
            summary: `[${trustDomain}|rev=${frameRevBefore}] ${cleanedText.slice(0, 180)}`,
          },
          payload: {
            activityId: `language:${channelId}`,
            status: 'completed',
            summary: `[${trustDomain}|rev=${frameRevBefore}|handle=${handleId}] ${cleanedText.slice(0, 180)}`,
          },
        },
        nowMs,
      )
      workspace.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: `tfp-lang-${nodeId}-${langWritebackSeq}-${nowMs}`,
          correlationId,
          causationId: speechIntent.intentId,
          tier: 'component-gw',
          nodeId: bucketKey,
          instanceId: `cap.cognition.language:${nodeId}`,
          generation,
          observedAt: nowMs,
          durationMs: 0,
          expiresAt: nowMs + 600_000,
          stage: 'language-composed',
          summary: `[rev=${frameRevBefore}|${trustDomain}] ${cleanedText.slice(0, 190)}`,
          provenance: 'inference',
          evidenceIds: [handleId],
          dataPurpose: 'human-expression',
          expandRef: {
            handleId,
            availableRepresentations: ['derived', 'raw'],
            trustDomain,
            byteLength: utf8ByteLength(cleanedText),
          },
        }),
        { nowMs, bucketKey },
      )
      workspace.recordDispatchLifecycle({
        stage: 'language-composed',
        messageId: exprMsgId,
        causationId: speechIntent.intentId,
        correlationId,
        targetSurface: trustDomain === 'local-foreground' ? 'local-foreground' : 'external-channel',
        detail: `channel-language-composed:${channelId}`,
        timestampMs: nowMs,
      })
    } catch {
      /* non-fatal workspace write-back */
    }
    const causalRecord = buildExpressionCausalRecord({
      eventId: exprMsgId,
      correlationId,
      commitmentId: speechIntent.commitmentIds?.[0] ?? null,
      matchedPolicyId: activeProfile?.profileId ?? null,
      sourceScope: channelId,
      gwAdmissionResult: 'admitted',
      attentionDecision: 'focus',
      actionDecision: 'none',
      speechDecision: trustDomain === 'local-foreground' ? 'speak' : 'text-only',
      speechIntentId: speechIntent.intentId,
      authorityResult: 'approved',
      deliveryResult: 'composed',
      blockedReason: null,
      nextRetryAt: null,
      recordedAt: nowMs,
    })
    return Object.freeze({
      ok: true,
      text: cleanedText.slice(0, 15_000),
      trustDomain,
      channelId,
      bucketKey,
      basedOnFrameRevision: frameRevBefore,
      handleId,
      usedUnifiedTalker,
      gwContextUsed,
      speechIntent,
      ...(activeProfile ? { channelProfileId: activeProfile.profileId } : {}),
      ...(structuredPayload ? { structuredPayload } : {}),
      causalRecord,
      correlationId,
      ...(modelUsed ? { modelUsed } : {}),
    })
  }

  registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus.cognition-language',
      version: '1.0.0',
      capabilityId: 'cap.cognition.language',
      execution: 'native',
      maxInstances: 8,
      classifications: Object.freeze(['local-text']),
      inputs: Object.freeze([envelopeInputPort]),
      outputs: Object.freeze([envelopeOutputPort]),
      activations: Object.freeze(['finite', 'event-driven']),
      control: Object.freeze({ context: true, receipt: true, cancel: true, quiescent: true }),
      budget: Object.freeze({ maxSteps: 16, maxWallMs: 30_000, maxTokens: 16_384 }),
      expiresAt: farExpiry,
    },
    async (inputs, exec) => {
      const cfg = (exec.nodeConfig ?? {}) as Record<string, JsonValue>
      const upstream = extractUpstreamEnvelope(inputs)
      const trustDomain =
        typeof cfg['trustDomain'] === 'string' && cfg['trustDomain'].trim() ? cfg['trustDomain'].trim() : 'local-trusted'
      const channelId =
        typeof cfg['channelId'] === 'string' && cfg['channelId'].trim() ? cfg['channelId'].trim() : exec.nodeId
      const personaTone =
        typeof cfg['personaTone'] === 'string' && cfg['personaTone'].trim() ? cfg['personaTone'].trim() : 'natural'
      const rawInputText =
        upstream.text ||
        (typeof cfg['prompt'] === 'string' && cfg['prompt'].trim() ? cfg['prompt'].trim() : '') ||
        ''
      const provider = typeof cfg['provider'] === 'string' ? cfg['provider'].trim() : ''
      const model = typeof cfg['model'] === 'string' ? cfg['model'].trim() : ''
      const speechIntentId =
        upstream.speechIntentId ||
        (typeof cfg['speechIntentId'] === 'string' && cfg['speechIntentId'].trim() ? cfg['speechIntentId'].trim() : '')
      const composed = await composeChannelLanguage({
        channelId,
        trustDomain,
        personaTone,
        text: rawInputText,
        ...(speechIntentId ? { speechIntentId } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        nodeId: exec.nodeId,
        causationId: exec.causationId ?? exec.runId,
        signal: exec.signal,
      })
      if (!composed.ok) {
        throw new Error(composed.error || composed.code || 'cap.cognition.language blocked')
      }
      return {
        output: {
          text: composed.text,
          trustDomain: composed.trustDomain,
          channelId: composed.channelId,
          bucketKey: composed.bucketKey,
          basedOnFrameRevision: composed.basedOnFrameRevision,
          handleId: composed.handleId,
          role: composed.channelId,
          usedUnifiedTalker: composed.usedUnifiedTalker,
          gwContextUsed: composed.gwContextUsed,
          upstreamNodeId: exec.nodeId,
          causationId: exec.causationId ?? exec.runId,
          summary: composed.text.slice(0, 240),
        },
      }
    },
    { builtin: true },
  )

  registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus.cognition-deep-thinker',
      version: '1.0.0',
      capabilityId: 'cap.cognition.deep-thinker',
      execution: 'native',
      maxInstances: 4,
      classifications: Object.freeze(['local-text']),
      inputs: Object.freeze([envelopeInputPort]),
      outputs: Object.freeze([envelopeOutputPort]),
      activations: Object.freeze(['finite', 'event-driven']),
      control: Object.freeze({ context: true, receipt: true, cancel: true, quiescent: true }),
      budget: Object.freeze({ maxSteps: 4, maxWallMs: 30_000, maxTokens: 4096 }),
      expiresAt: farExpiry,
    },
    async (inputs, exec) => {
      const inp = (inputs['input'] ?? {}) as Record<string, unknown>
      const summary = String(inp['summary'] ?? inp['text'] ?? '阶段执行完成').slice(0, 260)
      const baseRev =
        typeof inp['basedOnFrameRevision'] === 'number' && Number.isFinite(inp['basedOnFrameRevision'])
          ? inp['basedOnFrameRevision']
          : workspace.snapshot().frameRevision
      const decision = await workspace.evaluateSelfDrivenGoal({
        triggerKind: 'topology-completed',
        sourceId: String(inp['upstreamNodeId'] ?? exec.nodeId),
        sessionId: typeof inp['sessionId'] === 'string' ? inp['sessionId'] : null,
        topologyId: exec.topologyId ?? null,
        summary,
        outcomeStatus: 'completed',
        basedOnFrameRevision: baseRev,
        lineageId: typeof inp['correlationId'] === 'string' ? inp['correlationId'] : `lin-${exec.topologyId ?? exec.runId}`,
      })
      return {
        output: {
          text: decision.routerDirective?.instruction ?? decision.languageCandidate?.summary ?? decision.reason,
          summary: `${decision.action}:${decision.reason}`.slice(0, 220),
          causationId: exec.causationId ?? exec.runId,
          upstreamNodeId: exec.nodeId,
        },
      }
    },
    { builtin: true },
  )

  registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus.memory-reflector',
      version: '1.0.0',
      capabilityId: 'cap.memory.reflector',
      execution: 'native',
      maxInstances: 1,
      classifications: Object.freeze(['local-text']),
      inputs: Object.freeze([envelopeInputPort]),
      outputs: Object.freeze([envelopeOutputPort]),
      activations: Object.freeze(['finite', 'event-driven']),
      control: Object.freeze({ context: true, receipt: true, cancel: true, quiescent: true }),
      budget: Object.freeze({ maxSteps: 4, maxWallMs: 30_000, maxTokens: 8_192 }),
      expiresAt: farExpiry,
    },
    async (inputs, exec) => {
      /* Stage D4: Bounded memory reflector processing component (NEVER Watchdog, NEVER expands permissions or auto-edits skills/rules). */
      const upstream = extractUpstreamEnvelope(inputs)
      const summary = upstream.text.trim()
      return {
        output: {
          text: summary ? `reflection-proposal-queued: ${summary.slice(0, 240)}` : 'reflection-skipped:no-new-evidence',
          summary: summary ? `proposal-only (requiresHumanApproval=true)` : 'no-new-evidence',
          causationId: exec.causationId ?? exec.runId,
          upstreamNodeId: exec.nodeId,
        },
      }
    },
    { builtin: true },
  )

  registerComponent(
    createAmadeusDisplayDeclaration(farExpiry),
    async (inputs) => {
      const payload = (inputs['projection'] ?? {}) as Record<string, unknown>
      if (typeof payload['title'] === 'string' && typeof payload['summary'] === 'string') {
        displayKernel.recordCompletionReport({
          title: payload['title'],
          summary: payload['summary'],
          sourceKind: 'topology',
        })
      }
      if (payload['view'] === 'topology' || payload['view'] === 'cua' || payload['view'] === 'reports') {
        displayKernel.applyControl({ action: 'set-view', view: payload['view'] })
      }
      const vm = syncDisplayTopologies()
      return {
        receipt: {
          ok: true,
          componentId: AMADEUS_DISPLAY_COMPONENT_ID,
          capabilityId: AMADEUS_DISPLAY_CAPABILITY_ID,
          revision: vm.revision,
          activeView: vm.activeView,
        },
      }
    },
    { builtin: true },
  )

  return Object.freeze({ composeChannelLanguage })
}
