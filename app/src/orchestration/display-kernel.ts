/* Surface-agnostic Amadeus Display Projection Kernel (M2-G2, §14.3).
 * Pure TypeScript output-channel kernel (ZERO DOM / ZERO React / ZERO host UI framework imports).
 * Projects GlobalWorkspace, TopologyRuntime, parallel Worker CUA viewports (multi-tab + security-monitor carousel),
 * and structured completion reports into a frozen DisplayViewModel with R-1 three-state receipts.
 */
import { createReceipt, type ControlReceipt } from './envelope.ts'
import type { ComponentDecl, Id } from './ir.ts'

export type DisplayViewKind = 'topology' | 'cua' | 'reports'
export type DisplayDrawerKind = 'none' | 'topology' | 'cua' | 'diagnostics'
export type DisplayCuaTransportMode = 'dsh-frame-forwarding' | 'cua-snapshot-fallback'
export type DisplayCuaAlertReason = 'approval' | 'question' | 'error' | null
export type DisplayCarouselPausedReason = 'none' | 'manual-pin' | 'alert-preempt' | 'disabled' | 'single-tab'
export type DisplayReportStatus = 'completed' | 'partial' | 'failed' | 'cancelled'
export type DisplayProvenanceKind = 'file' | 'session' | 'event'

export interface DisplaySpotlightHint {
  readonly targetKind: 'session' | 'topology' | 'activity' | 'report' | 'stage'
  readonly targetId: string
  readonly label?: string
  readonly priority?: 'normal' | 'urgent'
  readonly reason?: string
}

export interface DisplayWorkbenchState {
  readonly pinnedView: DisplayViewKind | 'workbench' | null
  readonly manualFocusLocked: boolean
  readonly activeDrawer: DisplayDrawerKind
  readonly focusedTargetId: string | null
  readonly focusedTargetKind: string | null
  readonly lastSpotlightHintIgnored: boolean
  readonly lastSpotlightHintReason: string | null
}

export interface PlanBPrimeStageSummary {
  readonly personaTitle: string
  readonly speaking: boolean
  readonly voiceCallActive: boolean
  readonly assistantText: string
  readonly canBargeIn: boolean
}

export interface PlanBPrimeDecisionItem {
  readonly id: string
  readonly kind: 'approval' | 'question' | 'conflict'
  readonly title: string
  readonly detail: string
  readonly sessionId: string | null
  readonly createdAt: number
}

export interface PlanBPrimeActivityItem {
  readonly id: string
  readonly kind: 'topology' | 'activity' | 'channel'
  readonly title: string
  readonly status: string
  readonly healthState?: string
  readonly runMode?: string
  readonly sessionId?: string | null
  readonly topologyId?: string | null
  readonly nodeId?: string | null
  readonly canControl?: boolean
}

export interface PlanBPrimeWorkbenchProjection {
  readonly stage: PlanBPrimeStageSummary
  readonly decisions: readonly PlanBPrimeDecisionItem[]
  readonly inProgress: readonly PlanBPrimeActivityItem[]
  readonly verifiedResults: readonly DisplayCompletionReport[]
  readonly workbench: DisplayWorkbenchState
}

export interface PlanBPrimeWorkbenchProjectionInput {
  readonly viewModel: DisplayViewModel
  readonly stage?: Partial<PlanBPrimeStageSummary>
  readonly pendingApprovals?: readonly { readonly approvalId?: string; readonly id?: string; readonly title?: string; readonly detail?: string; readonly sessionId?: string | null; readonly createdAt?: number }[]
  readonly pendingQuestions?: readonly { readonly questionId?: string; readonly id?: string; readonly prompt?: string; readonly title?: string; readonly sessionId?: string | null; readonly createdAt?: number }[]
  readonly conflicts?: readonly { readonly conflictId?: string; readonly id?: string; readonly summary?: string; readonly detail?: string; readonly sessionId?: string | null; readonly createdAt?: number }[]
  readonly activities?: readonly PlanBPrimeActivityItem[]
}

export interface DisplayProvenanceLink {
  readonly kind: DisplayProvenanceKind
  readonly label: string
  readonly target: string
}

export interface DisplayCompletionReport {
  readonly reportId: string
  readonly title: string
  readonly summary: string
  readonly status: DisplayReportStatus
  readonly sourceKind: 'worker' | 'topology' | 'goal' | 'system'
  readonly sessionId: string | null
  readonly topologyId: string | null
  readonly createdAt: number
  readonly read: boolean
  readonly archived: boolean
  readonly provenanceLinks: readonly DisplayProvenanceLink[]
}

export interface DisplayCompletionReportInput {
  readonly reportId?: string
  readonly title: string
  readonly summary: string
  readonly status?: DisplayReportStatus
  readonly sourceKind?: 'worker' | 'topology' | 'goal' | 'system'
  readonly sessionId?: string | null
  readonly topologyId?: string | null
  readonly createdAt?: number
  readonly provenanceLinks?: readonly DisplayProvenanceLink[]
}

export interface DisplayCuaWorkerInput {
  readonly sessionId: string
  readonly taskId?: string | null
  readonly title?: string
  readonly status?: 'running' | 'waiting-approval' | 'waiting-question' | 'error' | 'completed' | 'idle'
  readonly mode?: DisplayCuaTransportMode
  readonly frameRxId?: string | null
  readonly windowId?: string | null
  readonly appName?: string | null
  readonly snapshotUrl?: string | null
  readonly snapshotUpdatedAt?: number | null
  readonly pendingApprovalCount?: number
  readonly pendingQuestionCount?: number
  readonly errorMessage?: string | null
  readonly updatedAt?: number
}

export interface DisplayCuaTab {
  readonly tabId: string
  readonly sessionId: string
  readonly taskId: string | null
  readonly title: string
  readonly status: 'running' | 'waiting-approval' | 'waiting-question' | 'error' | 'completed' | 'idle'
  readonly mode: DisplayCuaTransportMode
  readonly frameRxId: string | null
  readonly windowId: string | null
  readonly appName: string | null
  readonly snapshotUrl: string | null
  readonly snapshotUpdatedAt: number | null
  readonly pendingApprovalCount: number
  readonly pendingQuestionCount: number
  readonly errorMessage: string | null
  readonly alertReason: DisplayCuaAlertReason
  readonly updatedAt: number
}

export interface DisplayCarouselState {
  readonly enabled: boolean
  readonly intervalMs: number
  readonly manualPinnedTabId: string | null
  readonly alertPinnedTabId: string | null
  readonly alertReason: DisplayCuaAlertReason
  readonly pausedReason: DisplayCarouselPausedReason
  readonly lastRotatedAt: number
  readonly rotationCount: number
}

export type DisplayEdgeKind =
  | 'typed-edge'
  | 'gw-ingress'
  | 'gw-control'
  | 'session-edge'
  | 'media-edge'
  | 'external-channel'
  | 'expression-exit'
  | 'direct'
  | 'workspace'

export type DisplayEdgeTelemetryState = 'active' | 'waiting' | 'failed' | 'stopped' | 'disconnected' | 'unknown'

export interface DisplayMediaAggregate {
  readonly frameCount: number
  readonly droppedCount: number
  readonly fps: number
}

export interface DisplayTopologyNodeProjection {
  readonly nodeId: string
  readonly instanceId: string
  readonly capabilityId: string
  readonly category: 'input-channel' | 'processing' | 'output-channel'
  readonly status: string
  readonly inFlight: number
  readonly boundSessionId: string | null
  readonly sessionTitle: string | null
  readonly targetBinding: string | null
  readonly portsIn: readonly string[]
  readonly portsOut: readonly string[]
  readonly activeRunId?: string | null
  readonly currentRunSucceeded?: boolean
  readonly lastSuccessRunId?: string | null
  readonly healthState?: DisplayEdgeTelemetryState
}

export interface DisplayTopologyEdgeProjection {
  readonly edgeId: string
  readonly fromNodeId: string
  readonly fromPort: string
  readonly toNodeId: string
  readonly toPort: string
  readonly edgeKind: DisplayEdgeKind
  readonly deliveryMode: string | null
  readonly handoffCount: number
  readonly lastHandoffAt: number | null
  readonly lastReceiptState: string | null
  readonly isPulsing?: boolean
  readonly pulseUntil?: number
  readonly inFlight?: boolean
  readonly activeRunId?: string | null
  readonly telemetryState?: DisplayEdgeTelemetryState
  readonly mediaAggregate?: DisplayMediaAggregate
}

export interface DisplayTopologyProjection {
  readonly topologyId: string
  readonly title: string
  readonly revision: number
  readonly status: string
  readonly runMode: string
  readonly runsCount: number
  readonly expiresAt: number
  readonly nodes: readonly DisplayTopologyNodeProjection[]
  readonly edges: readonly DisplayTopologyEdgeProjection[]
  readonly compileRejections: readonly { readonly check: string; readonly path: string; readonly reason: string }[]
}

export interface DisplayReportFilter {
  readonly status: 'all' | 'completed' | 'failed' | 'cancelled'
  readonly includeArchived: boolean
}

export interface DisplayViewModel {
  readonly componentId: string
  readonly capabilityId: string
  readonly revision: number
  readonly generation: number
  readonly activeView: DisplayViewKind
  readonly updatedAt: number
  readonly topology: {
    readonly items: readonly DisplayTopologyProjection[]
    readonly selectedTopologyId: string | null
    readonly selectedNodeId: string | null
    readonly selectedNodeInspect: Readonly<Record<string, unknown>> | null
  }
  readonly cua: {
    readonly tabs: readonly DisplayCuaTab[]
    readonly activeTabId: string | null
    readonly carousel: DisplayCarouselState
  }
  readonly reports: {
    readonly items: readonly DisplayCompletionReport[]
    readonly filteredItems: readonly DisplayCompletionReport[]
    readonly unreadCount: number
    readonly totalCount: number
    readonly filter: DisplayReportFilter
  }
  readonly workbench: DisplayWorkbenchState
  readonly telemetryConnected?: boolean
  readonly lastReceipts: readonly ControlReceipt[]
}

export type DisplayControlAction =
  | { readonly action: 'set-view'; readonly view: DisplayViewKind }
  | { readonly action: 'pin-view'; readonly view: DisplayViewKind | 'workbench' }
  | { readonly action: 'unpin-view' }
  | { readonly action: 'set-drawer'; readonly drawer: DisplayDrawerKind }
  | { readonly action: 'apply-spotlight-hint'; readonly hint: DisplaySpotlightHint }
  | { readonly action: 'select-topology-node'; readonly topologyId?: string | null; readonly nodeId: string | null; readonly inspect?: Readonly<Record<string, unknown>> | null }
  | { readonly action: 'select-cua-tab'; readonly tabId: string; readonly pin?: boolean }
  | { readonly action: 'pin-cua-tab'; readonly tabId: string | null }
  | { readonly action: 'set-carousel'; readonly enabled?: boolean; readonly intervalMs?: number }
  | { readonly action: 'rotate-carousel-next' }
  | { readonly action: 'mark-report-read'; readonly reportId: string; readonly read?: boolean }
  | { readonly action: 'archive-report'; readonly reportId: string; readonly archived?: boolean }
  | { readonly action: 'set-report-filter'; readonly status?: DisplayReportFilter['status']; readonly includeArchived?: boolean }
  | { readonly action: 'cancel-and-drain'; readonly reason?: string }

export interface DisplayControlResult {
  readonly ok: boolean
  readonly code: 'ok' | 'not-found' | 'invalid-command' | 'disposed'
  readonly receipts: readonly ControlReceipt[]
  readonly viewModel: DisplayViewModel
  readonly message?: string
}

export interface DisplayProjectionKernelOptions {
  readonly componentId?: string
  readonly capabilityId?: string
  readonly defaultCarouselIntervalMs?: number
  readonly maxReports?: number
  readonly maxCuaTabs?: number
  readonly now?: () => number
  readonly getGeneration?: () => number
}

export const AMADEUS_DISPLAY_COMPONENT_ID = 'amadeus-display'
export const AMADEUS_DISPLAY_CAPABILITY_ID = 'cap.output.display'
export const DEFAULT_DISPLAY_CAROUSEL_INTERVAL_MS = 8_000
const MIN_CAROUSEL_INTERVAL_MS = 1_000
const MAX_CAROUSEL_INTERVAL_MS = 60_000
const MAX_RECEIPT_HISTORY = 32

export function createAmadeusDisplayDeclaration(expiresAt: number): ComponentDecl {
  return Object.freeze({
    category: 'output-channel',
    componentId: AMADEUS_DISPLAY_COMPONENT_ID,
    version: '1.0.0',
    capabilityId: AMADEUS_DISPLAY_CAPABILITY_ID,
    execution: 'native',
    audienceScope: 'local-display',
    maxInstances: 1,
    classifications: Object.freeze(['local-display']),
    inputs: Object.freeze([
      Object.freeze({
        name: 'projection',
        direction: 'in' as const,
        eventType: 'amadeus.display.projection',
        classification: 'local-display',
        purpose: 'consume' as const,
        required: false,
        maxPayloadBytes: 16_384,
        schema: Object.freeze({
          type: 'object' as const,
          additionalProperties: false as const,
          required: Object.freeze([]),
          properties: Object.freeze({
            view: Object.freeze({ type: 'string' as const, maxLength: 32 }),
            title: Object.freeze({ type: 'string' as const, maxLength: 256 }),
            summary: Object.freeze({ type: 'string' as const, maxLength: 4096 }),
          }),
        }),
      }),
    ]),
    outputs: Object.freeze([
      Object.freeze({
        name: 'receipt',
        direction: 'out' as const,
        eventType: 'amadeus.display.receipt',
        classification: 'local-display',
        maxPayloadBytes: 4096,
        schema: Object.freeze({
          type: 'object' as const,
          additionalProperties: false as const,
          required: Object.freeze([]),
          properties: Object.freeze({
            ok: Object.freeze({ type: 'boolean' as const }),
            revision: Object.freeze({ type: 'number' as const }),
            activeView: Object.freeze({ type: 'string' as const, maxLength: 32 }),
          }),
        }),
      }),
    ]),
    activations: Object.freeze(['finite', 'event-driven'] as const),
    control: Object.freeze({
      context: true,
      receipt: true,
      cancel: true,
      quiescent: true,
    }),
    budget: Object.freeze({
      maxSteps: 16,
      maxWallMs: 30_000,
      maxTokens: 0,
    }),
    expiresAt,
  })
}

function clampIntervalMs(raw: unknown, fallback: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(MIN_CAROUSEL_INTERVAL_MS, Math.min(MAX_CAROUSEL_INTERVAL_MS, Math.floor(n)))
}

function resolveAlertReason(tab: {
  readonly status: DisplayCuaTab['status']
  readonly pendingApprovalCount: number
  readonly pendingQuestionCount: number
  readonly errorMessage: string | null
}): DisplayCuaAlertReason {
  if (tab.pendingApprovalCount > 0 || tab.status === 'waiting-approval') return 'approval'
  if (tab.pendingQuestionCount > 0 || tab.status === 'waiting-question') return 'question'
  if (tab.status === 'error' || (tab.errorMessage && tab.errorMessage.trim().length > 0)) return 'error'
  return null
}

function alertPriority(reason: DisplayCuaAlertReason): number {
  if (reason === 'approval') return 3
  if (reason === 'question') return 2
  if (reason === 'error') return 1
  return 0
}

/**
 * Surface-agnostic Amadeus display projection kernel (`amadeus-display` / `cap.output.display`).
 * Projects dynamic topologies, multi-tab parallel Worker CUA viewports with security-monitor auto-carousel
 * and alert preemption, structured completion reports, and R-1 three-state control receipts without DOM/React.
 */
export class DisplayProjectionKernel {
  readonly componentId: string
  readonly capabilityId: string
  private readonly now: () => number
  private readonly getGeneration: () => number
  private readonly maxReports: number
  private readonly maxCuaTabs: number

  private disposed = false
  private revision = 1
  private updatedAt: number
  private activeView: DisplayViewKind = 'topology'

  private topologies: DisplayTopologyProjection[] = []
  private selectedTopologyId: string | null = null
  private selectedNodeId: string | null = null
  private selectedNodeInspect: Readonly<Record<string, unknown>> | null = null
  /* CF-5: Real event-driven telemetry (never fake-animated from cumulative handoffCount) */
  private readonly topologyRevById = new Map<string, number>()
  private lastKnownGeneration = 1
  private telemetryConnected = true
  private readonly edgeRuntime = new Map<
    string,
    {
      runId: string | null
      inFlight: boolean
      pulseUntil: number
      lastEventAt: number | null
      state: DisplayEdgeTelemetryState
      media: { frameCount: number; droppedCount: number; windowStartAt: number; lastNotifyAt: number; fps: number } | null
    }
  >()
  private readonly nodeRuntime = new Map<
    string,
    {
      activeRunId: string | null
      currentRunSucceeded: boolean
      lastSuccessRunId: string | null
      healthState: DisplayEdgeTelemetryState
    }
  >()

  private readonly cuaTabs = new Map<string, DisplayCuaTab>()
  private activeCuaTabId: string | null = null
  private carouselEnabled = true
  private carouselIntervalMs: number
  private manualPinnedTabId: string | null = null
  private alertPinnedTabId: string | null = null
  private alertReason: DisplayCuaAlertReason = null
  private lastRotatedAt: number
  private rotationCount = 0

  private readonly reports: DisplayCompletionReport[] = []
  private reportFilter: DisplayReportFilter = Object.freeze({ status: 'all', includeArchived: false })

  /* Plan B′ Workbench attention discipline (GW attention != User UI attention) */
  private pinnedView: DisplayViewKind | 'workbench' | null = null
  private manualFocusLocked = false
  private activeDrawer: DisplayDrawerKind = 'none'
  private focusedTargetId: string | null = null
  private focusedTargetKind: string | null = null
  private lastSpotlightHintIgnored = false
  private lastSpotlightHintReason: string | null = null

  private readonly receipts: ControlReceipt[] = []
  private readonly listeners = new Set<(vm: DisplayViewModel) => void>()
  private receiptSeq = 0
  private reportSeq = 0

  constructor(opts: DisplayProjectionKernelOptions = {}) {
    this.componentId = (opts.componentId || AMADEUS_DISPLAY_COMPONENT_ID).trim() || AMADEUS_DISPLAY_COMPONENT_ID
    this.capabilityId = (opts.capabilityId || AMADEUS_DISPLAY_CAPABILITY_ID).trim() || AMADEUS_DISPLAY_CAPABILITY_ID
    this.now = opts.now ?? (() => Date.now())
    this.getGeneration = opts.getGeneration ?? (() => 1)
    this.maxReports = Math.max(8, Math.min(200, Math.floor(opts.maxReports ?? 64)))
    this.maxCuaTabs = Math.max(2, Math.min(32, Math.floor(opts.maxCuaTabs ?? 16)))
    this.carouselIntervalMs = clampIntervalMs(opts.defaultCarouselIntervalMs, DEFAULT_DISPLAY_CAROUSEL_INTERVAL_MS)
    const t = this.now()
    this.updatedAt = t
    this.lastRotatedAt = t
  }

  private pushReceipts(items: readonly ControlReceipt[]): void {
    for (const r of items) {
      this.receipts.push(r)
    }
    while (this.receipts.length > MAX_RECEIPT_HISTORY) {
      this.receipts.shift()
    }
  }

  private emitReceipt(
    state: 'receive' | 'control-applied' | 'quiescent',
    reason: string,
    requestMessageId: Id,
  ): ControlReceipt {
    this.receiptSeq += 1
    const ts = this.now()
    return createReceipt({
      state,
      receiptId: `disp-rcpt-${ts}-${this.receiptSeq}`,
      requestMessageId,
      correlationId: requestMessageId,
      participantId: this.componentId,
      targetId: this.componentId,
      frameRevision: this.revision,
      generation: this.getGeneration(),
      recordedAt: ts,
      ...(state === 'receive' ? { disposition: 'accepted' as const } : {}),
      reason,
    })
  }

  private bumpAndNotify(): DisplayViewModel {
    this.revision += 1
    this.updatedAt = this.now()
    const vm = this.getViewModel()
    for (const fn of [...this.listeners]) {
      try {
        fn(vm)
      } catch {
        /* listener isolation */
      }
    }
    return vm
  }

  private recomputeCuaFocusAndAlerts(): void {
    const list = [...this.cuaTabs.values()]
    if (list.length === 0) {
      this.activeCuaTabId = null
      this.manualPinnedTabId = null
      this.alertPinnedTabId = null
      this.alertReason = null
      return
    }
    if (this.manualPinnedTabId && !this.cuaTabs.has(this.manualPinnedTabId)) {
      this.manualPinnedTabId = null
    }
    /* Security-monitor alert preemption: approval > question > error; breaks ties by latest updatedAt. */
    let topAlert: DisplayCuaTab | null = null
    for (const tab of list) {
      if (!tab.alertReason) continue
      if (!topAlert) {
        topAlert = tab
        continue
      }
      const pNew = alertPriority(tab.alertReason)
      const pCur = alertPriority(topAlert.alertReason)
      if (pNew > pCur || (pNew === pCur && tab.updatedAt >= topAlert.updatedAt)) {
        topAlert = tab
      }
    }
    if (topAlert) {
      this.alertPinnedTabId = topAlert.tabId
      this.alertReason = topAlert.alertReason
      this.activeCuaTabId = topAlert.tabId
      return
    }
    /* Alert cleared -> resume carousel naturally (reset rotation clock so user gets a full interval). */
    const hadAlert = this.alertPinnedTabId !== null
    this.alertPinnedTabId = null
    this.alertReason = null
    if (hadAlert) {
      this.lastRotatedAt = this.now()
    }
    if (this.manualPinnedTabId && this.cuaTabs.has(this.manualPinnedTabId)) {
      this.activeCuaTabId = this.manualPinnedTabId
      return
    }
    if (!this.activeCuaTabId || !this.cuaTabs.has(this.activeCuaTabId)) {
      this.activeCuaTabId = list[0]!.tabId
    }
  }

  private computePausedReason(): DisplayCarouselPausedReason {
    if (this.alertPinnedTabId) return 'alert-preempt'
    if (this.manualPinnedTabId) return 'manual-pin'
    if (!this.carouselEnabled) return 'disabled'
    if (this.cuaTabs.size <= 1) return 'single-tab'
    return 'none'
  }

  private clearTopologyRuntime(topologyId: string): void {
    const prefix = `${topologyId}::`
    for (const key of [...this.edgeRuntime.keys()]) {
      if (key.startsWith(prefix)) this.edgeRuntime.delete(key)
    }
    for (const key of [...this.nodeRuntime.keys()]) {
      if (key.startsWith(prefix)) this.nodeRuntime.delete(key)
    }
  }

  syncTopologies(topologies: readonly DisplayTopologyProjection[]): DisplayViewModel {
    if (this.disposed) return this.getViewModel()
    const currentGen = this.getGeneration()
    if (currentGen !== this.lastKnownGeneration) {
      this.lastKnownGeneration = currentGen
      this.edgeRuntime.clear()
      this.nodeRuntime.clear()
    }
    const seenIds = new Set<string>()
    this.topologies = topologies.map((t) => {
      seenIds.add(t.topologyId)
      const prevRev = this.topologyRevById.get(t.topologyId)
      if (prevRev !== undefined && prevRev !== t.revision) {
        this.clearTopologyRuntime(t.topologyId)
      }
      this.topologyRevById.set(t.topologyId, t.revision)
      return Object.freeze({
        ...t,
        nodes: Object.freeze(t.nodes.map((n) => Object.freeze({ ...n, portsIn: Object.freeze([...n.portsIn]), portsOut: Object.freeze([...n.portsOut]) }))),
        edges: Object.freeze(t.edges.map((e) => Object.freeze({ ...e }))),
        compileRejections: Object.freeze((t.compileRejections ?? []).map((r) => Object.freeze({ ...r }))),
      })
    })
    for (const existingId of [...this.topologyRevById.keys()]) {
      if (!seenIds.has(existingId)) {
        this.topologyRevById.delete(existingId)
        this.clearTopologyRuntime(existingId)
      }
    }
    if (this.selectedTopologyId && !this.topologies.some((t) => t.topologyId === this.selectedTopologyId)) {
      this.selectedTopologyId = this.topologies[0]?.topologyId ?? null
      this.selectedNodeId = null
      this.selectedNodeInspect = null
    } else if (!this.selectedTopologyId && this.topologies.length > 0) {
      this.selectedTopologyId = this.topologies[0]!.topologyId
    }
    return this.bumpAndNotify()
  }

  recordRuntimeEdgeEvent(input: {
    readonly topologyId: string
    readonly edgeId: string
    readonly runId: string | null
    readonly kind: 'start' | 'handoff' | 'waiting' | 'failed' | 'stopped' | 'complete'
    readonly pulseTtlMs?: number
    readonly nowMs?: number
  }): DisplayViewModel {
    if (this.disposed) return this.getViewModel()
    const ts = input.nowMs ?? this.now()
    const key = `${input.topologyId}::${input.edgeId}`
    const prev = this.edgeRuntime.get(key)
    const ttl = Math.max(100, Math.min(10_000, Math.floor(input.pulseTtlMs ?? 900)))
    const next = {
      runId: input.runId,
      inFlight: input.kind === 'start',
      pulseUntil: input.kind === 'start' || input.kind === 'handoff' ? ts + ttl : 0,
      lastEventAt: ts,
      state:
        input.kind === 'waiting'
          ? ('waiting' as const)
          : input.kind === 'failed'
            ? ('failed' as const)
            : input.kind === 'stopped'
              ? ('stopped' as const)
              : ('active' as const),
      media: prev?.media ?? null,
    }
    this.edgeRuntime.set(key, next)
    return this.bumpAndNotify()
  }

  recordNodeRunStatus(input: {
    readonly topologyId: string
    readonly nodeId: string
    readonly runId: string
    readonly status: 'running' | 'waiting' | 'succeeded' | 'failed' | 'stopped'
    readonly nowMs?: number
  }): DisplayViewModel {
    if (this.disposed) return this.getViewModel()
    const key = `${input.topologyId}::${input.nodeId}`
    const prev = this.nodeRuntime.get(key)
    const sameRun = prev?.activeRunId === input.runId
    const next = {
      activeRunId: input.runId,
      currentRunSucceeded: input.status === 'succeeded' ? true : sameRun ? false : false,
      lastSuccessRunId: input.status === 'succeeded' ? input.runId : (prev?.lastSuccessRunId ?? null),
      healthState:
        input.status === 'waiting'
          ? ('waiting' as const)
          : input.status === 'failed'
            ? ('failed' as const)
            : input.status === 'stopped'
              ? ('stopped' as const)
              : ('active' as const),
    }
    this.nodeRuntime.set(key, next)
    return this.bumpAndNotify()
  }

  recordMediaFrameBatch(input: {
    readonly topologyId: string
    readonly edgeId: string
    readonly frames: number
    readonly dropped?: number
    readonly throttleMs?: number
    readonly nowMs?: number
  }): void {
    if (this.disposed) return
    const ts = input.nowMs ?? this.now()
    const throttleMs = Math.max(50, Math.min(5000, Math.floor(input.throttleMs ?? 250)))
    const key = `${input.topologyId}::${input.edgeId}`
    const prev = this.edgeRuntime.get(key)
    const prevMedia = prev?.media ?? { frameCount: 0, droppedCount: 0, windowStartAt: ts, lastNotifyAt: 0, fps: 0 }
    const frameCount = prevMedia.frameCount + Math.max(0, Math.floor(input.frames))
    const droppedCount = prevMedia.droppedCount + Math.max(0, Math.floor(input.dropped ?? 0))
    const elapsedSec = Math.max(0.05, (ts - prevMedia.windowStartAt) / 1000)
    const fps = Math.round((frameCount / elapsedSec) * 10) / 10
    const shouldNotify = prevMedia.lastNotifyAt === 0 || ts - prevMedia.lastNotifyAt >= throttleMs
    this.edgeRuntime.set(key, {
      runId: prev?.runId ?? null,
      inFlight: false,
      pulseUntil: prev?.pulseUntil ?? 0,
      lastEventAt: ts,
      state: prev?.state ?? 'active',
      media: {
        frameCount,
        droppedCount,
        windowStartAt: prevMedia.windowStartAt,
        lastNotifyAt: shouldNotify ? ts : prevMedia.lastNotifyAt,
        fps,
      },
    })
    if (shouldNotify) {
      this.bumpAndNotify()
    }
  }

  setTransportConnected(connected: boolean, nowMs?: number): DisplayViewModel {
    if (this.disposed) return this.getViewModel()
    this.telemetryConnected = Boolean(connected)
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      this.updatedAt = nowMs
    }
    return this.bumpAndNotify()
  }

  upsertCuaWorker(input: DisplayCuaWorkerInput): DisplayViewModel {
    if (this.disposed) return this.getViewModel()
    const sid = String(input.sessionId || '').trim()
    if (!sid) return this.getViewModel()
    const existing = this.cuaTabs.get(sid)
    const ts = input.updatedAt ?? this.now()
    const status = input.status ?? existing?.status ?? 'running'
    const pendingApprovalCount = Math.max(0, Math.floor(input.pendingApprovalCount ?? existing?.pendingApprovalCount ?? 0))
    const pendingQuestionCount = Math.max(0, Math.floor(input.pendingQuestionCount ?? existing?.pendingQuestionCount ?? 0))
    const errorMessage =
      input.errorMessage !== undefined ? (input.errorMessage ? String(input.errorMessage).slice(0, 320) : null) : existing?.errorMessage ?? null
    const alertReason = resolveAlertReason({
      status,
      pendingApprovalCount,
      pendingQuestionCount,
      errorMessage,
    })
    const next: DisplayCuaTab = Object.freeze({
      tabId: sid,
      sessionId: sid,
      taskId: input.taskId !== undefined ? input.taskId : existing?.taskId ?? null,
      title: (input.title || existing?.title || `Worker ${sid.slice(0, 12)}`).trim().slice(0, 80),
      status,
      mode: input.mode ?? existing?.mode ?? (input.frameRxId ? 'dsh-frame-forwarding' : 'cua-snapshot-fallback'),
      frameRxId: input.frameRxId !== undefined ? input.frameRxId : existing?.frameRxId ?? null,
      windowId: input.windowId !== undefined ? input.windowId : existing?.windowId ?? null,
      appName: input.appName !== undefined ? input.appName : existing?.appName ?? null,
      snapshotUrl: input.snapshotUrl !== undefined ? input.snapshotUrl : existing?.snapshotUrl ?? null,
      snapshotUpdatedAt: input.snapshotUpdatedAt !== undefined ? input.snapshotUpdatedAt : existing?.snapshotUpdatedAt ?? null,
      pendingApprovalCount,
      pendingQuestionCount,
      errorMessage,
      alertReason,
      updatedAt: ts,
    })
    this.cuaTabs.set(sid, next)
    while (this.cuaTabs.size > this.maxCuaTabs) {
      const oldestKey = [...this.cuaTabs.values()]
        .filter((t) => t.tabId !== this.manualPinnedTabId && t.tabId !== this.alertPinnedTabId)
        .sort((a, b) => a.updatedAt - b.updatedAt)[0]?.tabId
      if (!oldestKey) break
      this.cuaTabs.delete(oldestKey)
    }
    this.recomputeCuaFocusAndAlerts()
    return this.bumpAndNotify()
  }

  removeCuaWorker(sessionId: string): boolean {
    if (this.disposed) return false
    const sid = String(sessionId || '').trim()
    const removed = this.cuaTabs.delete(sid)
    if (removed) {
      this.recomputeCuaFocusAndAlerts()
      this.bumpAndNotify()
    }
    return removed
  }

  recordCompletionReport(input: DisplayCompletionReportInput): DisplayCompletionReport {
    const ts = input.createdAt ?? this.now()
    this.reportSeq += 1
    const reportId = (input.reportId || `rep-${ts}-${this.reportSeq}`).trim()
    const links: DisplayProvenanceLink[] = Array.isArray(input.provenanceLinks)
      ? input.provenanceLinks
          .filter((l) => l && typeof l.target === 'string' && l.target.trim().length > 0)
          .slice(0, 12)
          .map((l) =>
            Object.freeze({
              kind: l.kind === 'file' || l.kind === 'session' || l.kind === 'event' ? l.kind : 'event',
              label: String(l.label || l.target).trim().slice(0, 80),
              target: String(l.target).trim().slice(0, 260),
            }),
          )
      : []
    const item: DisplayCompletionReport = Object.freeze({
      reportId,
      title: String(input.title || '任务完成报告').trim().slice(0, 120),
      summary: String(input.summary || '').trim().slice(0, 4000),
      status: input.status ?? 'completed',
      sourceKind: input.sourceKind ?? 'worker',
      sessionId: input.sessionId ? String(input.sessionId).trim() : null,
      topologyId: input.topologyId ? String(input.topologyId).trim() : null,
      createdAt: ts,
      read: false,
      archived: false,
      provenanceLinks: Object.freeze(links),
    })
    const existingIdx = this.reports.findIndex((r) => r.reportId === reportId)
    if (existingIdx >= 0) {
      this.reports.splice(existingIdx, 1)
    }
    this.reports.unshift(item)
    while (this.reports.length > this.maxReports) {
      this.reports.pop()
    }
    if (!this.disposed) {
      this.bumpAndNotify()
    }
    return item
  }

  tickCarousel(nowMs?: number): { readonly rotated: boolean; readonly activeTabId: string | null; readonly pausedReason: DisplayCarouselPausedReason } {
    const t = nowMs ?? this.now()
    if (this.disposed) {
      return Object.freeze({ rotated: false, activeTabId: this.activeCuaTabId, pausedReason: 'disabled' })
    }
    this.recomputeCuaFocusAndAlerts()
    const pausedReason = this.computePausedReason()
    if (pausedReason !== 'none') {
      return Object.freeze({ rotated: false, activeTabId: this.activeCuaTabId, pausedReason })
    }
    if (t - this.lastRotatedAt < this.carouselIntervalMs) {
      return Object.freeze({ rotated: false, activeTabId: this.activeCuaTabId, pausedReason: 'none' })
    }
    const keys = [...this.cuaTabs.keys()]
    const curIdx = this.activeCuaTabId ? keys.indexOf(this.activeCuaTabId) : -1
    const nextKey = keys[(curIdx + 1) % keys.length] ?? null
    if (!nextKey || nextKey === this.activeCuaTabId) {
      return Object.freeze({ rotated: false, activeTabId: this.activeCuaTabId, pausedReason: 'single-tab' })
    }
    this.activeCuaTabId = nextKey
    this.lastRotatedAt = t
    this.rotationCount += 1
    this.bumpAndNotify()
    return Object.freeze({ rotated: true, activeTabId: this.activeCuaTabId, pausedReason: 'none' })
  }

  applyControl(cmd: DisplayControlAction, requestMessageId?: Id): DisplayControlResult {
    const reqId = requestMessageId || `disp-ctrl-${this.now()}-${++this.receiptSeq}`
    if (this.disposed) {
      return Object.freeze({
        ok: false,
        code: 'disposed',
        receipts: Object.freeze([]),
        viewModel: this.getViewModel(),
        message: 'DisplayProjectionKernel is disposed',
      })
    }
    const recv = this.emitReceipt('receive', `display:${cmd.action}`, reqId)
    const receipts: ControlReceipt[] = [recv]

    switch (cmd.action) {
      case 'set-view': {
        if (cmd.view !== 'topology' && cmd.view !== 'cua' && cmd.view !== 'reports') {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'invalid-command', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: 'invalid display view' })
        }
        this.activeView = cmd.view
        receipts.push(this.emitReceipt('control-applied', `activeView=${cmd.view}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'pin-view': {
        if (cmd.view !== 'workbench' && cmd.view !== 'topology' && cmd.view !== 'cua' && cmd.view !== 'reports') {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'invalid-command', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: 'invalid pinned view' })
        }
        this.pinnedView = cmd.view
        this.manualFocusLocked = true
        if (cmd.view === 'topology' || cmd.view === 'cua' || cmd.view === 'reports') {
          this.activeView = cmd.view
        }
        receipts.push(this.emitReceipt('control-applied', `pinnedView=${cmd.view}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'unpin-view': {
        this.pinnedView = null
        this.manualFocusLocked = false
        this.lastSpotlightHintIgnored = false
        this.lastSpotlightHintReason = null
        receipts.push(this.emitReceipt('control-applied', 'view-unpinned', reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'set-drawer': {
        if (cmd.drawer !== 'none' && cmd.drawer !== 'topology' && cmd.drawer !== 'cua' && cmd.drawer !== 'diagnostics') {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'invalid-command', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: 'invalid drawer kind' })
        }
        this.activeDrawer = cmd.drawer
        receipts.push(this.emitReceipt('control-applied', `drawer=${cmd.drawer}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'apply-spotlight-hint': {
        const hint = cmd.hint
        if (!hint || typeof hint.targetId !== 'string' || !hint.targetId.trim()) {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'invalid-command', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: 'invalid spotlight hint' })
        }
        /* Attention discipline: GW attention != User UI attention.
         * Pinned / manually locked views MUST NOT be hijacked by ordinary GW spotlight shifts;
         * even unpinned ordinary hints NEVER forcibly open professional drawers. */
        if (this.manualFocusLocked || this.pinnedView !== null) {
          this.lastSpotlightHintIgnored = true
          this.lastSpotlightHintReason = 'pinned-view-protected'
          receipts.push(this.emitReceipt('control-applied', `spotlight-deferred:pinned:${hint.targetId}`, reqId))
          this.pushReceipts(receipts)
          return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
        }
        this.focusedTargetId = hint.targetId.trim()
        this.focusedTargetKind = hint.targetKind
        this.lastSpotlightHintIgnored = false
        this.lastSpotlightHintReason = null
        receipts.push(this.emitReceipt('control-applied', `spotlight-noted:${hint.targetKind}:${this.focusedTargetId}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'select-topology-node': {
        this.selectedTopologyId = cmd.topologyId !== undefined ? cmd.topologyId : this.selectedTopologyId
        this.selectedNodeId = cmd.nodeId
        this.selectedNodeInspect = cmd.inspect ? Object.freeze({ ...cmd.inspect }) : null
        receipts.push(this.emitReceipt('control-applied', `selectedNode=${cmd.nodeId ?? 'none'}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'select-cua-tab': {
        const tid = String(cmd.tabId || '').trim()
        if (!this.cuaTabs.has(tid)) {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'not-found', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: `CUA tab ${tid} not found` })
        }
        this.activeCuaTabId = tid
        this.lastRotatedAt = this.now()
        if (cmd.pin === true) {
          this.manualPinnedTabId = tid
        } else if (cmd.pin === false && this.manualPinnedTabId === tid) {
          this.manualPinnedTabId = null
        }
        receipts.push(this.emitReceipt('control-applied', `activeCuaTab=${tid}${cmd.pin ? ':pinned' : ''}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'pin-cua-tab': {
        if (cmd.tabId === null) {
          this.manualPinnedTabId = null
          this.lastRotatedAt = this.now()
          this.recomputeCuaFocusAndAlerts()
          receipts.push(this.emitReceipt('control-applied', 'unpinned', reqId))
          this.pushReceipts(receipts)
          return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
        }
        const tid = String(cmd.tabId || '').trim()
        if (!this.cuaTabs.has(tid)) {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'not-found', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: `CUA tab ${tid} not found` })
        }
        this.manualPinnedTabId = tid
        this.activeCuaTabId = tid
        receipts.push(this.emitReceipt('control-applied', `pinned=${tid}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'set-carousel': {
        if (typeof cmd.enabled === 'boolean') {
          this.carouselEnabled = cmd.enabled
        }
        if (cmd.intervalMs !== undefined) {
          this.carouselIntervalMs = clampIntervalMs(cmd.intervalMs, this.carouselIntervalMs)
        }
        this.lastRotatedAt = this.now()
        receipts.push(this.emitReceipt('control-applied', `carousel=${this.carouselEnabled}:${this.carouselIntervalMs}ms`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'rotate-carousel-next': {
        const keys = [...this.cuaTabs.keys()]
        if (keys.length > 1) {
          const idx = this.activeCuaTabId ? keys.indexOf(this.activeCuaTabId) : -1
          this.activeCuaTabId = keys[(idx + 1) % keys.length] ?? keys[0] ?? null
          this.lastRotatedAt = this.now()
          this.rotationCount += 1
        }
        receipts.push(this.emitReceipt('control-applied', `rotated=${this.activeCuaTabId ?? 'none'}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'mark-report-read': {
        const idx = this.reports.findIndex((r) => r.reportId === cmd.reportId)
        if (idx < 0) {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'not-found', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: `report ${cmd.reportId} not found` })
        }
        const cur = this.reports[idx]!
        this.reports[idx] = Object.freeze({ ...cur, read: cmd.read ?? true })
        receipts.push(this.emitReceipt('control-applied', `reportRead=${cmd.reportId}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'archive-report': {
        const idx = this.reports.findIndex((r) => r.reportId === cmd.reportId)
        if (idx < 0) {
          this.pushReceipts(receipts)
          return Object.freeze({ ok: false, code: 'not-found', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: `report ${cmd.reportId} not found` })
        }
        const cur = this.reports[idx]!
        this.reports[idx] = Object.freeze({ ...cur, archived: cmd.archived ?? true, read: true })
        receipts.push(this.emitReceipt('control-applied', `reportArchived=${cmd.reportId}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'set-report-filter': {
        this.reportFilter = Object.freeze({
          status: cmd.status ?? this.reportFilter.status,
          includeArchived: cmd.includeArchived ?? this.reportFilter.includeArchived,
        })
        receipts.push(this.emitReceipt('control-applied', `filter=${this.reportFilter.status}:${this.reportFilter.includeArchived}`, reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      case 'cancel-and-drain': {
        this.carouselEnabled = false
        this.manualPinnedTabId = null
        this.selectedNodeId = null
        this.selectedNodeInspect = null
        receipts.push(this.emitReceipt('control-applied', `drained:${cmd.reason ?? 'stop'}`, reqId))
        receipts.push(this.emitReceipt('quiescent', 'display-quiescent', reqId))
        this.pushReceipts(receipts)
        return Object.freeze({ ok: true, code: 'ok', receipts: Object.freeze(receipts), viewModel: this.bumpAndNotify() })
      }
      default: {
        this.pushReceipts(receipts)
        return Object.freeze({ ok: false, code: 'invalid-command', receipts: Object.freeze(receipts), viewModel: this.getViewModel(), message: 'unsupported control action' })
      }
    }
  }

  getViewModel(): DisplayViewModel {
    const tabs = [...this.cuaTabs.values()]
    const filteredReports = this.reports.filter((r) => {
      if (!this.reportFilter.includeArchived && r.archived) return false
      if (this.reportFilter.status !== 'all' && r.status !== this.reportFilter.status) return false
      return true
    })
    const unreadCount = this.reports.filter((r) => !r.read && !r.archived).length
    const nowTs = this.now()
    const projectedTopologies: DisplayTopologyProjection[] = this.topologies.map((t) => {
      const nodes = t.nodes.map((n) => {
        const nrt = this.nodeRuntime.get(`${t.topologyId}::${n.nodeId}`)
        return Object.freeze({
          ...n,
          activeRunId: nrt?.activeRunId ?? null,
          currentRunSucceeded: nrt?.currentRunSucceeded ?? false,
          lastSuccessRunId: nrt?.lastSuccessRunId ?? null,
          healthState: !this.telemetryConnected ? ('disconnected' as const) : (nrt?.healthState ?? (n.status === 'idle' || n.status === 'active' ? 'active' : 'unknown')),
        })
      })
      const edges = t.edges.map((e) => {
        const ert = this.edgeRuntime.get(`${t.topologyId}::${e.edgeId}`)
        const isPulsing = Boolean(this.telemetryConnected && ert && ert.pulseUntil > nowTs)
        const telemetryState: DisplayEdgeTelemetryState = !this.telemetryConnected
          ? 'disconnected'
          : (ert?.state ?? (e.lastReceiptState ? 'active' : 'unknown'))
        return Object.freeze({
          ...e,
          isPulsing,
          pulseUntil: ert?.pulseUntil ?? 0,
          inFlight: Boolean(this.telemetryConnected && ert?.inFlight),
          activeRunId: ert?.runId ?? null,
          telemetryState,
          ...(ert?.media
            ? {
                mediaAggregate: Object.freeze({
                  frameCount: ert.media.frameCount,
                  droppedCount: ert.media.droppedCount,
                  fps: ert.media.fps,
                }),
              }
            : {}),
        })
      })
      return Object.freeze({
        ...t,
        nodes: Object.freeze(nodes),
        edges: Object.freeze(edges),
      })
    })
    return Object.freeze({
      componentId: this.componentId,
      capabilityId: this.capabilityId,
      revision: this.revision,
      generation: this.getGeneration(),
      activeView: this.activeView,
      updatedAt: this.updatedAt,
      telemetryConnected: this.telemetryConnected,
      topology: Object.freeze({
        items: Object.freeze(projectedTopologies),
        selectedTopologyId: this.selectedTopologyId,
        selectedNodeId: this.selectedNodeId,
        selectedNodeInspect: this.selectedNodeInspect,
      }),
      cua: Object.freeze({
        tabs: Object.freeze(tabs),
        activeTabId: this.activeCuaTabId,
        carousel: Object.freeze({
          enabled: this.carouselEnabled,
          intervalMs: this.carouselIntervalMs,
          manualPinnedTabId: this.manualPinnedTabId,
          alertPinnedTabId: this.alertPinnedTabId,
          alertReason: this.alertReason,
          pausedReason: this.computePausedReason(),
          lastRotatedAt: this.lastRotatedAt,
          rotationCount: this.rotationCount,
        }),
      }),
      reports: Object.freeze({
        items: Object.freeze([...this.reports]),
        filteredItems: Object.freeze(filteredReports),
        unreadCount,
        totalCount: this.reports.length,
        filter: this.reportFilter,
      }),
      workbench: Object.freeze({
        pinnedView: this.pinnedView,
        manualFocusLocked: this.manualFocusLocked,
        activeDrawer: this.activeDrawer,
        focusedTargetId: this.focusedTargetId,
        focusedTargetKind: this.focusedTargetKind,
        lastSpotlightHintIgnored: this.lastSpotlightHintIgnored,
        lastSpotlightHintReason: this.lastSpotlightHintReason,
      }),
      lastReceipts: Object.freeze([...this.receipts]),
    })
  }

  onChange(listener: (vm: DisplayViewModel) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): readonly ControlReceipt[] {
    if (this.disposed) return Object.freeze([])
    const reqId = `disp-dispose-${this.now()}`
    const receipts = Object.freeze([
      this.emitReceipt('receive', 'display:dispose', reqId),
      this.emitReceipt('control-applied', 'display:listeners-cleared', reqId),
      this.emitReceipt('quiescent', 'display:disposed', reqId),
    ])
    this.pushReceipts(receipts)
    this.disposed = true
    this.listeners.clear()
    this.edgeRuntime.clear()
    this.nodeRuntime.clear()
    this.topologyRevById.clear()
    return receipts
  }
}

export function buildPlanBPrimeWorkbenchProjection(
  input: PlanBPrimeWorkbenchProjectionInput,
): PlanBPrimeWorkbenchProjection {
  const vm = input.viewModel
  const stage: PlanBPrimeStageSummary = Object.freeze({
    personaTitle: input.stage?.personaTitle ?? 'Amadeus',
    speaking: Boolean(input.stage?.speaking),
    voiceCallActive: Boolean(input.stage?.voiceCallActive),
    assistantText: input.stage?.assistantText ?? '我在。',
    canBargeIn: Boolean(input.stage?.canBargeIn),
  })
  const decisions: PlanBPrimeDecisionItem[] = []
  for (const a of input.pendingApprovals ?? []) {
    decisions.push(
      Object.freeze({
        id: String(a.approvalId ?? a.id ?? `ap-${decisions.length + 1}`),
        kind: 'approval',
        title: String(a.title ?? '待审批操作'),
        detail: String(a.detail ?? ''),
        sessionId: a.sessionId ?? null,
        createdAt: typeof a.createdAt === 'number' ? a.createdAt : vm.updatedAt,
      }),
    )
  }
  for (const q of input.pendingQuestions ?? []) {
    decisions.push(
      Object.freeze({
        id: String(q.questionId ?? q.id ?? `q-${decisions.length + 1}`),
        kind: 'question',
        title: String(q.title ?? q.prompt ?? '待回答问题'),
        detail: String(q.prompt ?? ''),
        sessionId: q.sessionId ?? null,
        createdAt: typeof q.createdAt === 'number' ? q.createdAt : vm.updatedAt,
      }),
    )
  }
  for (const c of input.conflicts ?? []) {
    decisions.push(
      Object.freeze({
        id: String(c.conflictId ?? c.id ?? `cf-${decisions.length + 1}`),
        kind: 'conflict',
        title: String(c.summary ?? '工作空间冲突'),
        detail: String(c.detail ?? ''),
        sessionId: c.sessionId ?? null,
        createdAt: typeof c.createdAt === 'number' ? c.createdAt : vm.updatedAt,
      }),
    )
  }
  const inProgress: PlanBPrimeActivityItem[] =
    input.activities && input.activities.length > 0
      ? input.activities.map((item) => Object.freeze({ ...item }))
      : vm.topology.items.map((t) =>
          Object.freeze({
            id: t.topologyId,
            kind: 'topology' as const,
            title: t.title || t.topologyId,
            status: t.status,
            runMode: t.runMode,
            topologyId: t.topologyId,
            sessionId: t.nodes.find((n) => n.boundSessionId)?.boundSessionId ?? null,
            canControl: true,
          }),
        )
  const verifiedResults = vm.reports.filteredItems.filter((r) => !r.archived).slice(0, 12)
  return Object.freeze({
    stage,
    decisions: Object.freeze(decisions),
    inProgress: Object.freeze(inProgress),
    verifiedResults: Object.freeze(verifiedResults),
    workbench: vm.workbench,
  })
}

export function createDisplayProjectionKernel(opts?: DisplayProjectionKernelOptions): DisplayProjectionKernel {
  return new DisplayProjectionKernel(opts)
}
