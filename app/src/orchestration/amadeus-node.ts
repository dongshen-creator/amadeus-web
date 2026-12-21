/* M2-G1 Minimal Unified AmadeusNode 4-Port Contract, 6 Preset Standard Channels, and Bounded Spotlight Registry.
 * Thin contract, zero heavy framework, never restricts free topology composition while mechanically enforcing R-1/R-5/R-6. */
import type { ComponentCategory, Id, InputPort, OutputPort, PortDecl, PortPurpose, Schema } from './ir.ts'
import type {
  ArtifactRepresentation,
  ControlReceipt,
  ExpandRef,
  ProvenanceKind,
  ReceiveDisposition,
  ReceiptState,
  TemporalFoldedPacket,
  TemporalFoldedTier,
} from './envelope.ts'
import { createReceipt, createTemporalFoldedPacket, utf8ByteLength } from './envelope.ts'

let nodeReceiptSeq = 0

export function makeNodeReceipt(
  state: ReceiptState,
  requestMessageId: Id,
  nodeId: Id,
  recordedAt = Date.now(),
  disposition?: ReceiveDisposition,
  reason?: string,
): ControlReceipt {
  nodeReceiptSeq += 1
  return createReceipt({
    state,
    receiptId: `nr-${nodeId}-${nodeReceiptSeq}`,
    requestMessageId,
    correlationId: requestMessageId,
    participantId: nodeId,
    targetId: nodeId,
    frameRevision: 0,
    generation: 0,
    recordedAt,
    ...(disposition !== undefined ? { disposition } : {}),
    ...(reason !== undefined ? { reason } : {}),
  })
}

export const STANDARD_CHANNEL_KINDS = Object.freeze([
  'audio-stream',
  'visual-frame',
  'viewport-window',
  'event-salience',
  'session-control',
  'speech-output',
] as const)

export type StandardChannelKind = (typeof STANDARD_CHANNEL_KINDS)[number]

export type EvidenceDepth = 'live-observation' | 'content-verified' | 'pointer-only' | 'inference'

export type SalienceIgnitionMode = 'prompted-target' | 'unprompted-anomaly'

export interface SalienceIgnitionSignal {
  readonly nodeId: Id
  readonly absTime: number
  readonly deltaT: number
  readonly duration: number
  readonly mode: SalienceIgnitionMode
  readonly score: number
  readonly summary: string
  readonly inspectCursor?: string | number
  readonly expandRef?: ExpandRef
  readonly temporalPacket?: TemporalFoldedPacket
}

export function salienceSignalToTemporalPacket(
  signal: SalienceIgnitionSignal,
  opts: {
    readonly correlationId?: Id
    readonly causationId?: Id | null
    readonly lineageId?: Id
    readonly tier?: TemporalFoldedTier
    readonly instanceId?: Id
    readonly generation?: number
    readonly stage?: string
    readonly provenance?: ProvenanceKind
    readonly handleId?: Id
    readonly trustDomain?: string
    readonly availableRepresentations?: readonly ArtifactRepresentation[]
    readonly ttlMs?: number
  } = {},
): TemporalFoldedPacket {
  if (signal.temporalPacket && !opts.tier && !opts.handleId && !opts.lineageId) {
    return signal.temporalPacket
  }
  const observedAt = Number.isFinite(signal.absTime) && signal.absTime > 0 ? Math.round(signal.absTime) : Date.now()
  const handleId = opts.handleId ?? signal.expandRef?.handleId
  return createTemporalFoldedPacket({
    messageId: `sig-${signal.nodeId}-${observedAt}`,
    correlationId: opts.correlationId ?? `corr-${signal.nodeId}-${observedAt}`,
    causationId: opts.causationId ?? null,
    ...(opts.lineageId ? { lineageId: opts.lineageId } : {}),
    tier: opts.tier ?? 'component-gw',
    nodeId: signal.nodeId,
    ...(opts.instanceId ? { instanceId: opts.instanceId } : {}),
    generation: opts.generation ?? 0,
    observedAt,
    deltaMs: Number.isFinite(signal.deltaT) ? Math.max(0, Math.round(signal.deltaT)) : 0,
    durationMs: Number.isFinite(signal.duration) ? Math.max(0, Math.round(signal.duration)) : 0,
    ttlMs: opts.ttlMs ?? 1_200_000,
    stage: opts.stage ?? 'salience',
    summary: String(signal.summary || 'salience-ignition').slice(0, 220),
    provenance: opts.provenance ?? 'fact',
    evidenceIds: signal.inspectCursor !== undefined ? [String(signal.inspectCursor)] : [],
    salience: {
      mode: signal.mode === 'prompted-target' ? 'prompted-target' : 'unprompted-anomaly',
      score: Number.isFinite(signal.score) ? Math.max(0, Math.min(1, signal.score)) : 0,
    },
    ...(handleId
      ? {
          expandRef: {
            handleId,
            ...(signal.inspectCursor !== undefined ? { inspectCursor: signal.inspectCursor } : {}),
            ...(opts.availableRepresentations ?? signal.expandRef?.availableRepresentations
              ? { availableRepresentations: opts.availableRepresentations ?? signal.expandRef?.availableRepresentations }
              : {}),
            trustDomain: opts.trustDomain ?? signal.expandRef?.trustDomain ?? 'local-trusted',
          },
        }
      : {}),
  })
}

export interface AmadeusNodePorts {
  readonly inputs: readonly InputPort[]
  readonly outputs: readonly OutputPort[]
  readonly channels?: readonly StandardChannelKind[]
}

export interface AmadeusNodeInspectQuery {
  readonly cursor?: string | number
  readonly windowMs?: number
  readonly maxBytes?: number
  readonly maxItems?: number
  readonly filter?: Readonly<Record<string, unknown>>
}

export interface AmadeusNodeInspectResult {
  readonly ok: boolean
  readonly nodeId: Id
  readonly observedAt: number
  readonly evidenceDepth: EvidenceDepth
  readonly cursor: string | number | null
  readonly hasMore: boolean
  readonly slice: unknown
  readonly redacted?: boolean
  readonly truncated?: boolean
  readonly error?: string
}

export type AmadeusNodeControlAction =
  | 'start'
  | 'pause'
  | 'resume'
  | 'seek'
  | 'cancelAndDrain'
  | 'modulatePolicy'

export interface AmadeusNodeControlCommand {
  readonly action: AmadeusNodeControlAction
  readonly requestMessageId: Id
  readonly cursor?: string | number
  readonly policy?: Readonly<Record<string, unknown>>
  readonly reason?: string
}

export interface AmadeusNodeControlResult {
  readonly ok: boolean
  readonly receipts: readonly ControlReceipt[]
  readonly error?: string
}

export interface AmadeusNodeSalienceGate {
  subscribe(onIgnition: (signal: SalienceIgnitionSignal) => void): () => void
}

export interface AmadeusNode {
  readonly nodeId: Id
  readonly category: ComponentCategory
  readonly label?: string
  readonly ports: AmadeusNodePorts
  inspect(query: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult> | AmadeusNodeInspectResult
  readonly salienceGate?: AmadeusNodeSalienceGate
  control(cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult> | AmadeusNodeControlResult
}

export interface AmadeusNodeSummary {
  readonly nodeId: Id
  readonly category: ComponentCategory
  readonly label: string
  readonly channels: readonly StandardChannelKind[]
  readonly inputPortNames: readonly string[]
  readonly outputPortNames: readonly string[]
  readonly hasSalienceGate: boolean
  readonly registeredAt: number
}

interface StandardChannelPreset {
  readonly defaultName: string
  readonly eventType: Id
  readonly classification: Id
  readonly maxPayloadBytes: number
  readonly schema: Schema
}

const STANDARD_CHANNEL_PRESETS: Readonly<Record<StandardChannelKind, StandardChannelPreset>> = Object.freeze({
  'audio-stream': {
    defaultName: 'audioStream',
    eventType: 'evt.channel.audio-stream',
    classification: 'audio-stream',
    maxPayloadBytes: 32768,
    schema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', maxLength: 128 },
        sampleRate: { type: 'number' },
        rms: { type: 'number' },
        observedAt: { type: 'number' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  'visual-frame': {
    defaultName: 'visualFrame',
    eventType: 'evt.channel.visual-frame',
    classification: 'visual-frame',
    maxPayloadBytes: 16384,
    schema: {
      type: 'object',
      properties: {
        stream: { type: 'string', maxLength: 32 },
        frameId: { type: 'string', maxLength: 128 },
        summary: { type: 'string', maxLength: 1024 },
        changeScore: { type: 'number' },
        observedAt: { type: 'number' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  'viewport-window': {
    defaultName: 'viewportWindow',
    eventType: 'evt.channel.viewport-window',
    classification: 'viewport-window',
    maxPayloadBytes: 16384,
    schema: {
      type: 'object',
      properties: {
        cursor: { type: 'string', maxLength: 128 },
        hasMore: { type: 'boolean' },
        observedAt: { type: 'number' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  'event-salience': {
    defaultName: 'eventSalience',
    eventType: 'evt.channel.event-salience',
    classification: 'event-salience',
    maxPayloadBytes: 4096,
    schema: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', maxLength: 128 },
        absTime: { type: 'number' },
        deltaT: { type: 'number' },
        duration: { type: 'number' },
        mode: { type: 'string', maxLength: 32 },
        score: { type: 'number' },
        summary: { type: 'string', maxLength: 512 },
      },
      required: ['nodeId', 'absTime', 'mode', 'score', 'summary'],
      additionalProperties: false,
    },
  },
  'session-control': {
    defaultName: 'sessionControl',
    eventType: 'evt.channel.session-control',
    classification: 'session-control',
    maxPayloadBytes: 8192,
    schema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', maxLength: 128 },
        action: { type: 'string', maxLength: 64 },
      },
      required: [],
      additionalProperties: false,
    },
  },
  'speech-output': {
    defaultName: 'speechOutput',
    eventType: 'evt.channel.speech-output',
    classification: 'speech-output',
    maxPayloadBytes: 8192,
    schema: {
      type: 'object',
      properties: {
        utteranceId: { type: 'string', maxLength: 128 },
        subtitleText: { type: 'string', maxLength: 2048 },
        speechText: { type: 'string', maxLength: 2048 },
        playedChars: { type: 'number' },
      },
      required: [],
      additionalProperties: false,
    },
  },
})

export function createStandardPortDecl(
  kind: StandardChannelKind,
  direction: 'in' | 'out',
  overrides?: Partial<{
    readonly name: string
    readonly eventType: Id
    readonly classification: Id
    readonly maxPayloadBytes: number
    readonly required: boolean
    readonly purpose: PortPurpose
  }>,
): PortDecl {
  const preset = STANDARD_CHANNEL_PRESETS[kind]
  if (direction === 'in') {
    const port: InputPort = {
      direction: 'in',
      name: overrides?.name ?? preset.defaultName,
      eventType: overrides?.eventType ?? preset.eventType,
      schema: preset.schema,
      maxPayloadBytes: overrides?.maxPayloadBytes ?? preset.maxPayloadBytes,
      classification: overrides?.classification ?? preset.classification,
      required: overrides?.required ?? false,
      purpose: overrides?.purpose ?? 'consume',
    }
    return Object.freeze(port)
  }
  const port: OutputPort = {
    direction: 'out',
    name: overrides?.name ?? preset.defaultName,
    eventType: overrides?.eventType ?? preset.eventType,
    schema: preset.schema,
    maxPayloadBytes: overrides?.maxPayloadBytes ?? preset.maxPayloadBytes,
    classification: overrides?.classification ?? preset.classification,
  }
  return Object.freeze(port)
}

const SECRET_KEY_RE = /(secret|password|passwd|apikey|api_key|privatekey|private_key|credential|access_token|auth_token|bearer)/i
const SECRET_VALUE_RE =
  /(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z ]*PRIVATE KEY-----)/g

export function redactInspectPayload(
  value: unknown,
  depth = 0,
): { readonly value: unknown; readonly redacted: boolean } {
  if (depth > 10 || value === null || value === undefined) {
    return { value, redacted: false }
  }
  if (typeof value === 'string') {
    SECRET_VALUE_RE.lastIndex = 0
    if (!SECRET_VALUE_RE.test(value)) return { value, redacted: false }
    SECRET_VALUE_RE.lastIndex = 0
    return { value: value.replace(SECRET_VALUE_RE, '[REDACTED]'), redacted: true }
  }
  if (typeof value !== 'object') {
    return { value, redacted: false }
  }
  if (Array.isArray(value)) {
    let anyRedacted = false
    const out = value.map((item) => {
      const r = redactInspectPayload(item, depth + 1)
      if (r.redacted) anyRedacted = true
      return r.value
    })
    return { value: out, redacted: anyRedacted }
  }
  let anyRedacted = false
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]'
      anyRedacted = true
      continue
    }
    const r = redactInspectPayload(v, depth + 1)
    if (r.redacted) anyRedacted = true
    out[k] = r.value
  }
  return { value: out, redacted: anyRedacted }
}

const DEFAULT_INSPECT_MAX_BYTES = 16_384
const HARD_INSPECT_MAX_BYTES = 32_768
const MAX_RETAINED_IGNITIONS = 64

export interface AmadeusNodeRegistry {
  registerNode(node: AmadeusNode): () => void
  unregisterNode(nodeId: Id): boolean
  getNode(nodeId: Id): AmadeusNode | undefined
  listNodes(filter?: { readonly category?: ComponentCategory; readonly channel?: StandardChannelKind }): readonly AmadeusNodeSummary[]
  inspectNode(nodeId: Id, query?: AmadeusNodeInspectQuery): Promise<AmadeusNodeInspectResult>
  controlNode(nodeId: Id, cmd: AmadeusNodeControlCommand): Promise<AmadeusNodeControlResult>
  subscribeSalienceIgnitions(listener: (signal: SalienceIgnitionSignal) => void): () => void
  listRecentIgnitions(limit?: number): readonly SalienceIgnitionSignal[]
  dispose(): void
}

interface RegisteredNodeEntry {
  readonly node: AmadeusNode
  readonly registeredAt: number
  readonly unsubSalience: (() => void) | null
}

export function createAmadeusNodeRegistry(): AmadeusNodeRegistry {
  let disposed = false
  const entries = new Map<Id, RegisteredNodeEntry>()
  const salienceListeners = new Set<(signal: SalienceIgnitionSignal) => void>()
  const recentIgnitions: SalienceIgnitionSignal[] = []

  const emitIgnition = (raw: SalienceIgnitionSignal): void => {
    if (disposed) return
    const cleanSummary = redactInspectPayload(String(raw.summary ?? '')).value
    const absTime = Number.isFinite(raw.absTime) ? raw.absTime : Date.now()
    const deltaT = Number.isFinite(raw.deltaT) ? Math.max(0, raw.deltaT) : 0
    const duration = Number.isFinite(raw.duration) ? Math.max(0, raw.duration) : 0
    const mode: SalienceIgnitionMode = raw.mode === 'prompted-target' ? 'prompted-target' : 'unprompted-anomaly'
    const score = Number.isFinite(raw.score) ? Math.max(0, Math.min(1, raw.score)) : 0
    const summaryText = String(cleanSummary).slice(0, 400)
    const baseSig: SalienceIgnitionSignal = {
      nodeId: raw.nodeId,
      absTime,
      deltaT,
      duration,
      mode,
      score,
      summary: summaryText,
      ...(raw.inspectCursor !== undefined ? { inspectCursor: raw.inspectCursor } : {}),
      ...(raw.expandRef !== undefined ? { expandRef: raw.expandRef } : {}),
    }
    const temporalPacket = raw.temporalPacket ?? salienceSignalToTemporalPacket(baseSig)
    const normalized: SalienceIgnitionSignal = Object.freeze({
      ...baseSig,
      temporalPacket,
    })
    recentIgnitions.push(normalized)
    while (recentIgnitions.length > MAX_RETAINED_IGNITIONS) recentIgnitions.shift()
    for (const fn of salienceListeners) {
      try {
        fn(normalized)
      } catch {
        /* isolate faulty subscriber */
      }
    }
  }

  const unregisterNode = (nodeId: Id): boolean => {
    const existing = entries.get(nodeId)
    if (!existing) return false
    entries.delete(nodeId)
    if (existing.unsubSalience) {
      try {
        existing.unsubSalience()
      } catch {
        /* ignore disposer error */
      }
    }
    return true
  }

  const registerNode = (node: AmadeusNode): (() => void) => {
    if (disposed) {
      return () => {}
    }
    const id = String(node.nodeId || '').trim()
    if (!id) {
      throw new Error('AmadeusNode.nodeId must be a non-empty string')
    }
    if (entries.has(id)) {
      unregisterNode(id)
    }
    let unsubSalience: (() => void) | null = null
    if (node.salienceGate && typeof node.salienceGate.subscribe === 'function') {
      try {
        const unsub = node.salienceGate.subscribe((sig) => {
          emitIgnition({ ...sig, nodeId: sig.nodeId || id })
        })
        if (typeof unsub === 'function') unsubSalience = unsub
      } catch {
        unsubSalience = null
      }
    }
    const entry: RegisteredNodeEntry = {
      node,
      registeredAt: Date.now(),
      unsubSalience,
    }
    entries.set(id, entry)
    return () => {
      if (entries.get(id) === entry) {
        unregisterNode(id)
      }
    }
  }

  const listNodes = (filter?: {
    readonly category?: ComponentCategory
    readonly channel?: StandardChannelKind
  }): readonly AmadeusNodeSummary[] => {
    const out: AmadeusNodeSummary[] = []
    for (const entry of entries.values()) {
      const n = entry.node
      if (filter?.category && n.category !== filter.category) continue
      const channels = Array.isArray(n.ports.channels) ? [...n.ports.channels] : []
      if (filter?.channel && !channels.includes(filter.channel)) continue
      out.push(
        Object.freeze({
          nodeId: n.nodeId,
          category: n.category,
          label: n.label ?? n.nodeId,
          channels: Object.freeze(channels),
          inputPortNames: Object.freeze((n.ports.inputs ?? []).map((p) => p.name)),
          outputPortNames: Object.freeze((n.ports.outputs ?? []).map((p) => p.name)),
          hasSalienceGate: Boolean(n.salienceGate && typeof n.salienceGate.subscribe === 'function'),
          registeredAt: entry.registeredAt,
        }),
      )
    }
    return Object.freeze(out)
  }

  const inspectNode = async (
    nodeId: Id,
    query: AmadeusNodeInspectQuery = {},
  ): Promise<AmadeusNodeInspectResult> => {
    const now = Date.now()
    if (disposed) {
      return Object.freeze({
        ok: false,
        nodeId,
        observedAt: now,
        evidenceDepth: 'pointer-only',
        cursor: null,
        hasMore: false,
        slice: null,
        error: 'node-registry-disposed',
      })
    }
    const entry = entries.get(nodeId)
    if (!entry) {
      return Object.freeze({
        ok: false,
        nodeId,
        observedAt: now,
        evidenceDepth: 'pointer-only',
        cursor: null,
        hasMore: false,
        slice: null,
        error: `node-not-found:${nodeId}`,
      })
    }
    const boundedMaxBytes = Math.max(
      256,
      Math.min(HARD_INSPECT_MAX_BYTES, Number(query.maxBytes) || DEFAULT_INSPECT_MAX_BYTES),
    )
    try {
      const raw = await entry.node.inspect({
        ...query,
        maxBytes: boundedMaxBytes,
      })
      const sanitized = redactInspectPayload(raw.slice)
      let finalSlice = sanitized.value
      let truncated = false
      const serialized = JSON.stringify(finalSlice ?? null)
      if (utf8ByteLength(serialized) > boundedMaxBytes) {
        truncated = true
        finalSlice = {
          truncated: true,
          preview: serialized.slice(0, Math.max(128, boundedMaxBytes - 96)),
          originalBytes: utf8ByteLength(serialized),
        }
      }
      return Object.freeze({
        ok: Boolean(raw.ok),
        nodeId: raw.nodeId || nodeId,
        observedAt: Number.isFinite(raw.observedAt) && raw.observedAt > 0 ? raw.observedAt : Date.now(),
        evidenceDepth: raw.evidenceDepth ?? 'live-observation',
        cursor: raw.cursor ?? null,
        hasMore: Boolean(raw.hasMore),
        slice: finalSlice,
        ...(sanitized.redacted ? { redacted: true } : {}),
        ...(truncated ? { truncated: true } : {}),
        ...(raw.error ? { error: raw.error } : {}),
      })
    } catch (err) {
      return Object.freeze({
        ok: false,
        nodeId,
        observedAt: Date.now(),
        evidenceDepth: 'pointer-only',
        cursor: null,
        hasMore: false,
        slice: null,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const controlNode = async (
    nodeId: Id,
    cmd: AmadeusNodeControlCommand,
  ): Promise<AmadeusNodeControlResult> => {
    const now = Date.now()
    const reqId = String(cmd.requestMessageId || '').trim() || `node-ctrl-${now}`
    if (disposed) {
      return Object.freeze({
        ok: false,
        receipts: Object.freeze([makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', 'registry disposed')]),
        error: 'node-registry-disposed',
      })
    }
    const entry = entries.get(nodeId)
    if (!entry) {
      return Object.freeze({
        ok: false,
        receipts: Object.freeze([makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', `node not found: ${nodeId}`)]),
        error: `node-not-found:${nodeId}`,
      })
    }
    if (cmd.policy !== undefined && redactInspectPayload(cmd.policy).redacted) {
      return Object.freeze({
        ok: false,
        receipts: Object.freeze([makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', 'secret-like value prohibited in policy')]),
        error: 'secret-prohibited',
      })
    }
    try {
      const res = await entry.node.control({ ...cmd, requestMessageId: reqId })
      const receipts = Array.isArray(res.receipts) && res.receipts.length > 0
        ? res.receipts
        : [
            res.ok
              ? makeNodeReceipt('receive', reqId, nodeId, Date.now(), 'accepted', res.error)
              : makeNodeReceipt('unsupported', reqId, nodeId, Date.now(), undefined, res.error),
          ]
      return Object.freeze({
        ok: Boolean(res.ok),
        receipts: Object.freeze([...receipts]),
        ...(res.error ? { error: res.error } : {}),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return Object.freeze({
        ok: false,
        receipts: Object.freeze([makeNodeReceipt('receive', reqId, nodeId, Date.now(), 'rejected', msg)]),
        error: msg,
      })
    }
  }

  return {
    registerNode,
    unregisterNode,
    getNode: (nodeId) => entries.get(nodeId)?.node,
    listNodes,
    inspectNode,
    controlNode,
    subscribeSalienceIgnitions: (listener) => {
      if (disposed) return () => {}
      salienceListeners.add(listener)
      return () => {
        salienceListeners.delete(listener)
      }
    },
    listRecentIgnitions: (limit = 20) =>
      Object.freeze(recentIgnitions.slice(-Math.max(1, Math.min(MAX_RETAINED_IGNITIONS, limit)))),
    dispose: () => {
      if (disposed) return
      disposed = true
      for (const id of [...entries.keys()]) {
        unregisterNode(id)
      }
      salienceListeners.clear()
      recentIgnitions.length = 0
    },
  }
}
