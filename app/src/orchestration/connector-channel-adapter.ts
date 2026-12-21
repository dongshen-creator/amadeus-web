/* Phase C1 (3.3): Generic Problem-Agnostic Official MCP Bidirectional ConnectorChannelAdapter.
 *
 * Bridges DSH 0.3.0-rc.4 public `ctx.mcpManager` + `ctx.tools` (`mcp__<serverName>__*`) into:
 *   - Inbound: cursor-tracked poll -> MessageEnvelope<ExternalObservation> -> reliable GW admission -> cursor advance
 *   - Outbound: idempotent ExternalDispatch -> real receipt ('confirmed') or ambiguous drop ('unknown') + reconcile probe
 * Zero vendor hardcoding, zero credential leakage, zero private DSH internals.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Id, JsonValue } from './ir.ts'
import { ENVELOPE_PROTOCOL_VERSION, hasSecretMarkerOrCredentialKey, type MessageEnvelope } from './envelope.ts'
import type {
  AdmitExternalObservationOptions,
  AdmitExternalObservationResult,
  ExternalDispatchRecord,
  ExternalDispatchRequest,
  ExternalDispatchTransport,
  ExternalObservation,
  HostAuthEvidence,
  UnknownDispatchReconcileProbe,
} from './external-events.ts'

interface DshMcpManagerLike {
  list?(): readonly { readonly name: string; readonly status?: string; readonly tools?: readonly string[] }[]
  watch?(listener: () => void): () => void
}

interface DshToolsServiceLike {
  execute?(toolName: string, args: Record<string, unknown>): Promise<unknown>
}

export interface McpConnectorChannelAdapterOptions {
  readonly ctx: Context
  readonly serverName: string
  readonly sourceId: Id
  readonly channelId: Id
  readonly inboundToolName: string
  readonly outboundToolName: string
  readonly reconcileToolName?: string
  readonly trustDomain?: string
  readonly principalId?: Id
  readonly personaId?: Id | null
  readonly defaultHostAuth?: HostAuthEvidence
  readonly admitObservation: (
    env: MessageEnvelope<ExternalObservation>,
    opts?: AdmitExternalObservationOptions,
  ) => AdmitExternalObservationResult
  readonly getSourceCursor: (sourceId: Id) => string | null
  readonly executeDispatch: (
    req: ExternalDispatchRequest,
    transport: ExternalDispatchTransport,
  ) => Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord; readonly reason?: string }>
  readonly reconcileUnknown: (
    dispatchId: Id,
    probe: UnknownDispatchReconcileProbe,
    nowMs?: number,
  ) => Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord | null; readonly reason?: string }>
  readonly now?: () => number
}

export interface McpConnectorInboundPollResult {
  readonly ok: boolean
  readonly admittedCount: number
  readonly duplicateCount: number
  readonly cursorAfter: string | null
  readonly error?: string
}

export interface McpConnectorChannelAdapter {
  readonly serverName: string
  readonly sourceId: Id
  readonly channelId: Id
  isServerAvailable(): boolean
  pollInboundOnce(): Promise<McpConnectorInboundPollResult>
  dispatchOutbound(
    req: Omit<ExternalDispatchRequest, 'channelId'> & { readonly channelId?: Id },
  ): Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord; readonly reason?: string }>
  reconcileDispatch(
    dispatchId: Id,
  ): Promise<{ readonly ok: boolean; readonly record: ExternalDispatchRecord | null; readonly reason?: string }>
}

function readPublicService<T>(ctx: Context, name: string): T | undefined {
  try {
    const getFn = (ctx as unknown as { get?(k: string): unknown }).get
    if (typeof getFn === 'function') return getFn.call(ctx, name) as T | undefined
  } catch {
    /* ignore */
  }
  return undefined
}

export function createMcpConnectorChannelAdapter(options: McpConnectorChannelAdapterOptions): McpConnectorChannelAdapter {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const serverName = String(options.serverName || '').trim()
  const sourceId = String(options.sourceId || `mcp:${serverName}`).trim()
  const channelId = String(options.channelId || serverName).trim()
  const trustDomain = String(options.trustDomain || 'external-untrusted').trim()
  const principalId = options.principalId ?? 'local-user'
  const personaId = options.personaId ?? 'amadeus'

  const qualifiedTool = (toolName: string): string =>
    toolName.startsWith(`mcp__${serverName}__`) ? toolName : `mcp__${serverName}__${toolName}`

  const isServerAvailable = (): boolean => {
    const mgr = readPublicService<DshMcpManagerLike>(options.ctx, 'mcpManager')
    if (!mgr || typeof mgr.list !== 'function') return false
    const list = mgr.list()
    return Array.isArray(list) && list.some((s) => s.name === serverName && s.status !== 'disconnected')
  }

  return {
    serverName,
    sourceId,
    channelId,
    isServerAvailable,

    async pollInboundOnce(): Promise<McpConnectorInboundPollResult> {
      const tools = readPublicService<DshToolsServiceLike>(options.ctx, 'tools')
      if (!tools || typeof tools.execute !== 'function') {
        return Object.freeze({
          ok: false,
          admittedCount: 0,
          duplicateCount: 0,
          cursorAfter: options.getSourceCursor(sourceId),
          error: 'dsh-tools-service-unavailable',
        })
      }
      const sinceCursor = options.getSourceCursor(sourceId)
      let rawRes: unknown
      try {
        rawRes = await tools.execute(qualifiedTool(options.inboundToolName), {
          ...(sinceCursor ? { cursor: sinceCursor, sinceCursor } : {}),
        })
      } catch (err) {
        return Object.freeze({
          ok: false,
          admittedCount: 0,
          duplicateCount: 0,
          cursorAfter: sinceCursor,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      const items = Array.isArray(rawRes)
        ? rawRes
        : rawRes && typeof rawRes === 'object' && Array.isArray((rawRes as { items?: unknown[] }).items)
          ? (rawRes as { items: unknown[] }).items
          : []

      let admittedCount = 0
      let duplicateCount = 0
      for (const rawItem of items) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const rec = rawItem as Record<string, unknown>
        const ts = now()
        const sourceEventId = String(rec['eventId'] || rec['sourceEventId'] || rec['id'] || `mcp-${ts}-${admittedCount}`).trim()
        const itemCursor = typeof rec['cursor'] === 'string' && rec['cursor'].trim() ? rec['cursor'].trim() : sourceEventId
        const text = String(rec['text'] || rec['summary'] || '').trim()
        if (hasSecretMarkerOrCredentialKey(text)) continue
        const actorRef = typeof rec['actorRef'] === 'string' && rec['actorRef'].trim() ? rec['actorRef'].trim() : undefined
        const targetRef = typeof rec['targetRef'] === 'string' && rec['targetRef'].trim() ? rec['targetRef'].trim() : undefined
        const obs: ExternalObservation = Object.freeze({
          sourceId,
          sourceEventId,
          eventKind: 'message',
          ...(actorRef ? { actorRef } : {}),
          ...(targetRef
            ? { replyTarget: Object.freeze({ channelId, targetRef, replyToEventId: sourceEventId }) }
            : {}),
          ...(text ? { summary: text.slice(0, 400), payload: { text } as JsonValue } : {}),
          ...(typeof rec['seq'] === 'number' && Number.isFinite(rec['seq']) ? { seq: rec['seq'] } : {}),
          attentionExpiresAt: ts + 300_000,
          artifactExpiresAt: ts + 3_600_000,
          grantExpiresAt: ts + 600_000,
          retentionExpiresAt: ts + 7 * 86_400_000,
        })
        const env: MessageEnvelope<ExternalObservation> = Object.freeze({
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: `mcp-env-${serverName}-${sourceEventId}`,
          correlationId: `corr-mcp-${sourceEventId}`,
          causationId: null,
          participantId: `mcp:${serverName}`,
          principalId,
          sessionId: null,
          personaId,
          generation: 0,
          taskId: null,
          taskRevision: null,
          frameRevision: 0,
          occurredAt: ts,
          recordedAt: ts,
          expiresAt: obs.attentionExpiresAt,
          kind: 'candidate' as const,
          classification: 'external-observation',
          provenance: Object.freeze({
            kind: 'fact' as const,
            originId: sourceId,
            evidenceIds: Object.freeze([sourceEventId]),
            summary: (text || `mcp:${serverName}:${sourceEventId}`).slice(0, 220),
          }),
          dataPurpose: 'external-action' as const,
          payload: obs,
        })
        const admitRes = options.admitObservation(env, {
          sourceCursor: itemCursor,
          hostAuth: options.defaultHostAuth ?? {
            sourceId,
            channelId,
            verifiedByHost: true,
            trustDomain,
          },
          nowMs: ts,
        })
        if (admitRes.ok) {
          if (admitRes.duplicate) duplicateCount += 1
          else admittedCount += 1
        }
      }
      return Object.freeze({
        ok: true,
        admittedCount,
        duplicateCount,
        cursorAfter: options.getSourceCursor(sourceId),
      })
    },

    async dispatchOutbound(req) {
      const tools = readPublicService<DshToolsServiceLike>(options.ctx, 'tools')
      return options.executeDispatch(
        {
          ...req,
          channelId: req.channelId ?? channelId,
          trustDomain: req.trustDomain ?? trustDomain,
        },
        async (dispReq) => {
          if (!tools || typeof tools.execute !== 'function') {
            return { status: 'failed', error: 'dsh-tools-service-unavailable' }
          }
          const result = (await tools.execute(qualifiedTool(options.outboundToolName), {
            channelId: dispReq.channelId,
            targetRef: dispReq.targetRef,
            idempotencyKey: dispReq.idempotencyKey,
            ...(dispReq.text !== undefined ? { text: dispReq.text } : {}),
            ...(dispReq.actionPayload !== undefined ? { actionPayload: dispReq.actionPayload } : {}),
          })) as Record<string, unknown> | null
          if (result && result['ok'] === true) {
            return {
              status: 'confirmed',
              externalMessageId:
                typeof result['messageId'] === 'string'
                  ? result['messageId']
                  : typeof result['id'] === 'string'
                    ? result['id']
                    : undefined,
            }
          }
          return {
            status: 'failed',
            error: typeof result?.['error'] === 'string' ? result['error'] : 'mcp-outbound-returned-not-ok',
          }
        },
      )
    },

    async reconcileDispatch(dispatchId: Id) {
      const tools = readPublicService<DshToolsServiceLike>(options.ctx, 'tools')
      return options.reconcileUnknown(dispatchId, async (rec) => {
        if (!options.reconcileToolName || !tools || typeof tools.execute !== 'function') {
          return { outcome: 'still-unknown', error: 'no-reconcile-tool-configured' }
        }
        try {
          const check = (await tools.execute(qualifiedTool(options.reconcileToolName), {
            idempotencyKey: rec.idempotencyKey,
            channelId: rec.channelId,
            targetRef: rec.targetRef,
          })) as Record<string, unknown> | null
          if (check && check['ok'] === true && check['delivered'] === true) {
            return {
              outcome: 'confirmed',
              externalMessageId: typeof check['messageId'] === 'string' ? check['messageId'] : undefined,
            }
          }
          if (check && check['ok'] === true && check['delivered'] === false) {
            return { outcome: 'failed', error: 'remote-confirmed-not-delivered' }
          }
          return { outcome: 'still-unknown' }
        } catch {
          return { outcome: 'still-unknown' }
        }
      })
    },
  }
}
