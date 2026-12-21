/* Native DeepSeek Harness cross-session work bridge & Global Workspace tool registrar.
 * Reuses public ctx.workspaceRegistry, ctx.sessionController, ctx.agents, and ctx.tools — zero external runtime imports, zero second agent loop.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ControlReceipt, GuardResult, MessageEnvelope } from './envelope.ts'
import { ENVELOPE_PROTOCOL_VERSION, createReceipt } from './envelope.ts'
import type { Id } from './ir.ts'
import { selectSpreadAuthorizedModel, type AuthorizedModelRef } from './session-recovery.ts'
import type {
  ActivityPayload,
  CandidatePayload,
  GlobalWorkspace,
  IntentPayload,
  ReintegrationPayload,
  SituationItemPayload,
  WorkspaceProjection,
} from './workspace.ts'

export interface DshWorkspaceSummary {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionCount: number
  readonly sessionIds: readonly string[]
}

export interface DshSessionSummary {
  readonly sessionId: string
  readonly title: string | null
  readonly workspaceId?: string | null
  readonly cwd: string | null
  readonly running: boolean
  readonly blank: boolean
  readonly archived?: boolean
  readonly updatedAt: number
}

export interface ListDshSessionsOptions {
  readonly limit?: number
  readonly includeArchived?: boolean
  readonly workspaceIds?: readonly string[]
  readonly query?: string
}

export interface DshSearchHit {
  readonly sessionId: string
  readonly snippet: string
}

export interface DshSessionMessageExcerpt {
  readonly role: string
  readonly text: string
  readonly toolsCalled: readonly string[]
}

export interface DshSessionTailResult {
  readonly ok: boolean
  readonly sessionId: string
  readonly cwd: string | null
  readonly live: boolean
  readonly messageCount: number
  readonly messages: readonly DshSessionMessageExcerpt[]
  readonly error?: string
}

export type DshTaskStatus = 'queued' | 'running' | 'waiting' | 'blocked' | 'completed' | 'cancelled' | 'error'

export interface DshSessionPermissionState {
  readonly supported: boolean
  readonly preset: string | null
  readonly sandboxMode: string | null
  readonly approvalPolicy: string | null
  readonly pendingApprovalCount: number
  readonly reason?: string
}

export interface DshConcurrencyStatus {
  readonly activeCount: number
  readonly maxConcurrent: number
  readonly runningSessionIds: readonly string[]
  readonly queuedCount: number
  readonly runningCount: number
}

export type DshSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type DshApprovalPolicy = 'ask' | 'never'

export interface DshPermissionKnobs {
  readonly sandbox: DshSandboxMode
  readonly approval: DshApprovalPolicy
}

export interface DshPermissionOption {
  readonly value: string
  readonly name: string
  readonly description?: string
}

export interface DshPermissionCatalogView {
  readonly supported: boolean
  readonly defaultPreset: string | null
  readonly amadeusPreset: string
  readonly options: readonly DshPermissionOption[]
  readonly defaultOptions: readonly DshPermissionOption[]
  readonly reason?: string
}

export interface EffectiveCrossSessionPermission {
  readonly effectivePreset: string
  readonly effectiveSandbox: DshSandboxMode
  readonly effectiveApproval: DshApprovalPolicy
  readonly amadeusPreset: string
  readonly sessionPreset: string
  readonly winningSource: 'session' | 'amadeus' | 'intersection' | 'new-session'
  readonly isNewSession: boolean
  readonly fullyUnrestricted: boolean
  readonly capturedAt: number
}

export interface ResolveCrossSessionPermissionInput {
  readonly isNewSession: boolean
  readonly amadeusPreset?: string
  readonly amadeusKnobs?: Partial<DshPermissionKnobs>
  readonly sessionId?: string
  readonly sessionPreset?: string
  readonly sessionKnobs?: Partial<DshPermissionKnobs>
}

export interface PendingNativeApproval {
  readonly approvalId: string
  readonly sessionId: string
  readonly sessionTitle: string
  readonly workspaceTitle: string | null
  readonly taskId: string | null
  readonly toolName: string
  readonly callId: string | null
  readonly reason: string
  readonly argsPreview: string | null
  readonly effectivePreset: string
  readonly effectiveSandbox: DshSandboxMode
  readonly effectiveApproval: DshApprovalPolicy
  readonly winningSource: EffectiveCrossSessionPermission['winningSource']
  readonly privacyNote: string
  readonly status: 'pending' | 'approved' | 'modified' | 'rejected' | 'cancelled'
  readonly createdAt: number
}

export interface ResolveNativeApprovalInput {
  readonly approvalId: string
  readonly decision: 'approve' | 'modify' | 'deny'
  readonly steerText?: string
}

export interface ResolveNativeApprovalResult {
  readonly ok: boolean
  readonly code: 'ok' | 'not-found' | 'already-resolved' | 'unsupported'
  readonly outcome?: 'allowed-once' | 'rejected' | 'cancelled'
  readonly approval?: PendingNativeApproval
  readonly error?: string
}

export interface SessionTimelineView {
  readonly supported: boolean
  readonly sessionId: string | null
  readonly trees: readonly Record<string, unknown>[]
  readonly annotations: readonly Record<string, unknown>[]
  readonly activeTreeId: string | null
  readonly reports: readonly Record<string, unknown>[]
  readonly error: string | null
  readonly updatedAt: number
}

export interface DshTaskRecord {
  readonly taskId: string
  readonly sessionId: string
  readonly workspaceId: string | null
  readonly workspaceTitle: string | null
  readonly cwd: string | null
  readonly title: string
  readonly attemptCount: number
  readonly promptPreview: string
  readonly status: DshTaskStatus
  readonly toolCalls: readonly string[]
  readonly lastActivity: string
  readonly summary: string | null
  readonly error: string | null
  readonly sessionMode: string
  readonly topologyId: string | null
  readonly permissionState: DshSessionPermissionState | null
  readonly permissionSnapshot: EffectiveCrossSessionPermission | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface DispatchDshTaskInput {
  readonly workspaceId?: string
  readonly allowedWorkspaceIds?: readonly string[]
  readonly cwd?: string
  readonly sessionId?: string
  readonly mode?: 'queue' | 'steer'
  readonly title: string
  readonly attemptCount?: number
  readonly prompt: string
  readonly provider?: string
  readonly model?: string
  readonly authorizedModels?: readonly AuthorizedModelRef[]
  readonly explicitStrategy?: boolean
  readonly preferredModel?: AuthorizedModelRef | null
  readonly reasoningEffort?: string
  readonly agentPreset?: string
  readonly systemPrompt?: string
  readonly allowedTools?: readonly string[]
  readonly generation?: number
  readonly sessionMode?: string
  readonly topologyId?: string | null
  readonly sessionPreset?: string
  readonly forbidAutoUnarchive?: boolean
}

export interface SteerDshTaskInput {
  readonly taskId?: string
  readonly sessionId?: string
  readonly text: string
}

export interface CancelDshTaskResult {
  readonly ok: boolean
  readonly task: DshTaskRecord | null
  readonly receipts: readonly ControlReceipt[]
  readonly error?: string
}

export type LiveStepKind =
  | 'turn-start'
  | 'tool-call'
  | 'tool-result'
  | 'assistant'
  | 'steer'
  | 'checkpoint'
  | 'error'
  | 'completed'

export interface LiveStepEntry {
  readonly seq: number
  readonly kind: LiveStepKind
  readonly label: string
  readonly summary: string
  readonly highRisk: boolean
  readonly at: number
}

export type ActivityCheckpointKind = 'high-risk-tool' | 'error-streak' | 'intent-drift'
export type ActivityCheckpointStatus =
  | 'pending'
  | 'waiting-approval'
  | 'approved'
  | 'steered'
  | 'cancelled'
  | 'expired'
export type ActivityCheckpointApprovalSource = 'pre-execute' | 'session-event' | 'error-streak' | 'intent-drift'

export interface ActivityCheckpoint {
  readonly checkpointId: Id
  readonly sessionId: Id
  readonly taskId: Id | null
  readonly title: string
  readonly kind: ActivityCheckpointKind
  readonly toolName: string | null
  readonly callId?: string | null
  readonly argsDigest?: string | null
  readonly summary: string
  readonly status: ActivityCheckpointStatus
  readonly approvalSource: ActivityCheckpointApprovalSource
  readonly generation: number
  readonly expiresAt: number
  readonly grantId: Id | null
  readonly projectionId: Id | null
  readonly frameRevision: number
  readonly createdAt: number
  readonly resolvedAt: number | null
  readonly resolutionNote: string | null
}

export type LiveActivityPhase =
  | 'idle'
  | 'thinking'
  | 'calling-tool'
  | 'awaiting-checkpoint'
  | 'waiting-approval'
  | 'waiting-external'
  | 'completed'
  | 'error'
  | 'cancelled'

export interface LiveActivityRecord {
  readonly sessionId: Id
  readonly taskId: Id | null
  readonly title: string
  readonly cwd: string | null
  readonly phase: LiveActivityPhase
  readonly currentTool: string | null
  readonly errorStreak: number
  readonly intentRevision: number
  readonly recentSteps: readonly LiveStepEntry[]
  readonly pendingCheckpointId: Id | null
  readonly updatedAt: number
}

export type DshSessionContentEventKind =
  | 'assistant-intermediate'
  | 'assistant-final'
  | 'tool-call'
  | 'tool-result'
  | 'turn-start'
  | 'turn-end'
  | 'error'
  | 'cursor-gap'

export interface SessionCursorGapRecord {
  readonly sessionId: string
  readonly expectedNextSeq: number
  readonly earliestAvailableSeq: number
  readonly missedCount: number
  readonly detectedAt: number
}

export interface DshSessionContentEvent {
  readonly eventId: string
  readonly sessionId: string
  readonly sessionTitle: string
  readonly cwd: string | null
  readonly seq: number | null
  readonly eventKind: DshSessionContentEventKind
  readonly rawAssistantText: string
  readonly toolNames: readonly string[]
  readonly toolResultSummary: string
  readonly isError: boolean
  readonly sessionRunning: boolean
  readonly provenance: 'fact'
  readonly observedAt: number
  readonly cursorGap?: SessionCursorGapRecord
}

export interface AttachSessionRealtimeWatchResult {
  readonly ok: boolean
  readonly sessionId: string
  readonly realtimeAttached: boolean
  readonly source: string
  readonly code?: 'ok' | 'invalid-session' | 'unsupported'
  readonly reason?: string
}

export interface LiveSessionProbeResult {
  readonly ok: boolean
  readonly sessionId: Id
  readonly liveActivity: LiveActivityRecord | null
  readonly tail: DshSessionTailResult
  readonly checkpoints: readonly ActivityCheckpoint[]
}

export interface ReviseIntentInput {
  readonly intentId?: Id
  readonly goal: string
  readonly constraints?: Readonly<Record<string, string | number | boolean | null>>
  readonly sessionId?: Id
  readonly taskId?: Id
  readonly steerText?: string
}

export interface ResolveCheckpointInput {
  readonly checkpointId: Id
  readonly decision: 'approve' | 'steer' | 'cancel'
  readonly steerText?: string
  readonly expectedGeneration?: number
  readonly expectedFrameRevision?: number
  readonly nowMs?: number
}

export type ResolveCheckpointCode =
  | 'ok'
  | 'not-found'
  | 'disposed'
  | 'already-resolved'
  | 'stale-approval'
  | 'unsupported'

export interface ResolveCheckpointResult {
  readonly ok: boolean
  readonly code: ResolveCheckpointCode
  readonly grantId?: Id | null
  readonly checkpoint: ActivityCheckpoint | null
  readonly receipts: readonly ControlReceipt[]
  readonly reintegrated: boolean
  readonly error?: string
}

export interface DshServiceAvailability {
  readonly workspaceRegistry: boolean
  readonly sessionController: boolean
  readonly sessionQuery: boolean
  readonly agents: boolean
  readonly tools: boolean
  readonly approval: boolean
  readonly permissionPresets: boolean
  readonly systemPrompt: boolean
}

export interface SharedWorkspaceFactInput {
  readonly originSessionId?: string
  readonly title: string
  readonly summary: string
  readonly classification?: string
}

export interface SharedWorkspaceSnapshot {
  readonly frameRevision: number
  readonly generation: number
  readonly activeClientSessionId: string | null
  readonly systemPromptInjected: boolean
  readonly mountedDshToolCount: number
  readonly mountedMcpTools: readonly string[]
  readonly intents: readonly { readonly intentId: string; readonly goal: string; readonly revision: number; readonly status: string }[]
  readonly activities: readonly { readonly activityId: string; readonly status: string; readonly summary: string }[]
  readonly focus: readonly {
    readonly candidateId: string
    readonly participantId: string
    readonly classification: string
    readonly priority: number
    readonly summary: string
    readonly occurredAt: number
  }[]
  readonly peripheral: readonly {
    readonly candidateId: string
    readonly participantId: string
    readonly classification: string
    readonly summary: string
    readonly occurredAt: number
  }[]
  readonly conflicts: readonly {
    readonly conflictId: string
    readonly conflictKey: string
    readonly itemIds: readonly string[]
    readonly resolved: boolean
  }[]
  readonly liveActivities: readonly LiveActivityRecord[]
  readonly pendingCheckpoints: readonly ActivityCheckpoint[]
  readonly deliveryStats: {
    readonly totalDeliveries: number
    readonly receivedCount: number
    readonly appliedCount: number
    readonly reintegratedCount: number
    readonly participantCount: number
  }
  readonly sharedFacts: readonly {
    readonly itemId: string
    readonly classification: string
    readonly provenanceKind: string
    readonly originId: string
    readonly summary: string
    readonly recordedAt: number
  }[]
  readonly activeTasks: readonly DshTaskRecord[]
  readonly registeredDshTools: readonly string[]
}

interface MutableLiveActivity {
  readonly sessionId: Id
  taskId: Id | null
  title: string
  cwd: string | null
  phase: LiveActivityPhase
  currentTool: string | null
  errorStreak: number
  intentRevision: number
  recentSteps: LiveStepEntry[]
  pendingCheckpointId: Id | null
  updatedAt: number
}

interface MutableCheckpoint {
  readonly checkpointId: Id
  readonly sessionId: Id
  readonly taskId: Id | null
  readonly title: string
  readonly kind: ActivityCheckpointKind
  readonly toolName: string | null
  readonly callId: string | null
  readonly argsDigest: string | null
  readonly summary: string
  status: ActivityCheckpointStatus
  readonly approvalSource: ActivityCheckpointApprovalSource
  readonly generation: number
  readonly expiresAt: number
  grantId: Id | null
  projectionId: Id | null
  frameRevision: number
  readonly createdAt: number
  resolvedAt: number | null
  resolutionNote: string | null
}

interface MutableApprovalGrant {
  readonly grantId: Id
  readonly checkpointId: Id
  readonly sessionId: Id
  readonly toolName: string
  readonly callId: string | null
  readonly argsDigest: string | null
  readonly generation: number
  readonly expiresAt: number
  consumed: boolean
}

interface MutableDshTask {
  readonly taskId: string
  readonly sessionId: string
  readonly workspaceId: string | null
  readonly workspaceTitle: string | null
  readonly cwd: string | null
  readonly title: string
  attemptCount: number
  readonly promptPreview: string
  status: DshTaskStatus
  toolCalls: string[]
  lastActivity: string
  summary: string | null
  error: string | null
  cancelled: boolean
  readonly sessionMode: string
  readonly topologyId: string | null
  permissionState: DshSessionPermissionState | null
  permissionSnapshot: EffectiveCrossSessionPermission | null
  readonly createdAt: number
  updatedAt: number
}

interface WorkspaceLike {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionIds?: readonly string[]
  attachSession?(sessionId: string): Promise<void> | void
}

interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceLike[]
  get?(id: string): WorkspaceLike | undefined
  create?(cwd: string): Promise<WorkspaceLike> | WorkspaceLike
  readonly archivedSessionIds?: readonly string[]
  archiveSession?(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  unarchiveSession?(sessionId: string): Promise<void>
}

interface SessionQueryLike {
  observeSession?(
    sessionId: string,
    opts?: { signal?: AbortSignal; projectionMode?: string },
  ): Promise<{
    readonly header?: Record<string, unknown>
    readonly events?: readonly Record<string, unknown>[]
    [Symbol.dispose]?(): void
  }>
  listEvents?(sessionId: string): Promise<readonly Record<string, unknown>[]>
}

interface SessionControllerLike {
  list?(req: Record<string, unknown>, signal: AbortSignal): Promise<{ items?: readonly Record<string, unknown>[] }>
  search?(req: { query: string }, signal: AbortSignal): Promise<{ items?: readonly { sessionId: string; snippet: string }[] }>
  inspect?(sessionId: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  resolveAgent?(
    sessionId: string,
  ): Promise<{ readonly agent: AgentLike } | { readonly error: { readonly code?: string; readonly message?: string } }>
  page?(
    req: {
      readonly address: { readonly kind: 'session'; readonly sessionId: string }
      readonly throughSeq: number
      readonly beforeSeq?: number
      readonly maxMessages?: number
    },
    signal?: AbortSignal,
  ): Promise<{ readonly records?: readonly { readonly type?: string; readonly event?: Record<string, unknown> }[]; readonly hasMore?: boolean }>
  follow?(
    req: { address: { kind: 'session'; sessionId: string }; maxMessages?: number },
    signal: AbortSignal,
  ): AsyncIterable<Record<string, unknown>>
  create?(req: { workspaceId?: string; cwd?: string; sessionId?: string; agentPreset?: string }): Promise<{ sessionId: string; agentPreset?: string }>
  rename?(req: { sessionId: string; title: string }): Promise<unknown>
  selectModel?(req: { sessionId: string; provider: string; model: string; reasoningEffort?: string }): Promise<{ selected?: { provider: string; model: string; reasoningEffort?: string } } | unknown>
  modelCatalog?(): Promise<Record<string, unknown>>
  prompt?(
    req: {
      requestId: string
      sessionId: string
      mode: 'queue' | 'steer'
      content: readonly { type: 'text'; text: string }[]
    },
    signal: AbortSignal,
  ): Promise<{ accepted: boolean }>
  cancel?(req: { sessionId: string }): { accepted: boolean }
}

interface AgentLike {
  readonly id: string
  readonly status?: string
  readonly ctx?: {
    readonly tools?: ToolRuntimeLike
    get?(name: string): unknown
  }
  readonly session?: {
    readonly id: string
    readonly header?: { readonly cwd?: string; readonly agentPreset?: string }
    deriveMessages?(): readonly {
      role?: string
      content?: readonly { type?: string; text?: string; name?: string; id?: string; input?: unknown; arguments?: unknown }[]
    }[]
  }
  whenIdle?(): Promise<void>
  runMaintenance?<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>
  cancel?(cause: { kind: 'user' }): void
}

interface AgentRegistryLike {
  get?(id: string): AgentLike | undefined
}

interface ToolRuntimeLike {
  register?(tool: Record<string, unknown>): (() => void) | void
  getAll?(scope?: unknown): readonly { readonly name?: string }[]
  names?(scope?: unknown): { readonly restrictable?: Iterable<string>; readonly known?: Iterable<string> }
  schemas?(scope?: unknown): readonly { readonly name?: string }[]
  list?(scope?: unknown): readonly { readonly name?: string }[]
  restrict?(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void
}

interface AgentPresetsLike {
  list?(): Promise<readonly { readonly id: string; readonly name?: string; readonly description?: string }[]>
  select?(agent: unknown, agentPreset: string): Promise<string>
  recompose?(agentCtx: unknown, agentPreset: string): Promise<{ readonly id?: string }>
  composedPreset?(agentCtx: unknown): string | undefined
}

interface CompactionLike {
  compactNow?(agent: unknown, signal: AbortSignal): Promise<Record<string, unknown> | null>
  compactIfNeeded?(agent: unknown, trigger: 'pressure' | 'context-overflow', signal: AbortSignal): Promise<Record<string, unknown> | null>
}

interface CommandsLike {
  list?(agent: unknown): readonly { readonly name: string; readonly description?: string }[]
  execute?(agent: unknown, line: string, submittedAttachments: readonly unknown[], signal: AbortSignal): Promise<Record<string, unknown> | undefined>
}

interface SkillsLike {
  list?(opts?: { readonly cwd?: string; readonly scope?: unknown; readonly signal?: AbortSignal }): Promise<{ readonly skills?: readonly { readonly name: string; readonly description?: string; readonly whenToUse?: string; readonly path?: string }[]; readonly complete?: boolean }>
  get?(name: string, opts?: { readonly cwd?: string; readonly scope?: unknown; readonly signal?: AbortSignal }): Promise<{ readonly name: string; readonly provider?: string; readonly content?: string; readonly path?: string } | undefined>
}

interface FileReferencesLike {
  list?(agent: unknown, query: string, signal: AbortSignal): Promise<readonly { readonly path: string; readonly kind?: string }[]>
}

interface SystemPromptLike {
  context?(entry: {
    readonly name: string
    readonly order: number
    readonly interpolate?: boolean
    readonly text: string | ((context: Record<string, unknown>) => string)
  }): (() => void) | void
}

interface ApprovalServiceLike {
  readonly config?: { readonly policy?: string }
  request?(
    req: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string | { readonly outcome?: string; readonly decision?: string } | undefined>
  effectivePolicy?(session: unknown): string | undefined
  setPolicy?(agent: unknown, policy: DshApprovalPolicy): void
}

interface PermissionPresetsLike {
  readonly defaultPreset?: string
  catalog?(): {
    readonly options?: readonly DshPermissionOption[]
    readonly defaultOptions?: readonly DshPermissionOption[]
    readonly defaultPreset?: string
  }
  resolve?(name: string): { readonly sandbox?: string; readonly approval?: string; readonly name?: string; readonly description?: string }
  current?(session: unknown): string
  setPreset?(req: { readonly sessionId: string; readonly preset: string }): { readonly currentValue?: string }
  set?(session: unknown, preset: string): void
  get?(session: unknown): { readonly preset?: string | null; readonly sandbox?: string | null; readonly approval?: string | null } | null | undefined
  effective?(session: unknown): { readonly preset?: string | null; readonly sandbox?: string | null; readonly approval?: string | null } | null | undefined
  read?(session: unknown): { readonly preset?: string | null; readonly sandbox?: string | null; readonly approval?: string | null } | null | undefined
}

interface ProjectionFaceLike<T = unknown> {
  getSnapshot?(): T
  subscribe?(cb: () => void): () => void
}

interface SessionBindingLike {
  readonly session?: {
    readonly id?: string
    readonly projections?: {
      faceOf?<T = unknown>(key: string): ProjectionFaceLike<T> | undefined
    }
  }
}

interface SessionsServiceLike {
  get?(id: string): { readonly id?: string } | undefined
  binding?(id: string): SessionBindingLike | undefined
}

interface SessionProjectionsLike {
  snapshot?(session: unknown, keys?: readonly string[]): { readonly values?: Record<string, unknown> } | undefined
  onChanged?(listener: (session: { readonly id?: string }, key: string, value: unknown) => void): () => void
}

const DEFAULT_APPROVAL_TTL_MS = 5 * 60 * 1000

const MAX_RETAINED_TASKS = 16
const MAX_CONCURRENT_TASKS = 4
const MAX_SUMMARY_CHARS = 1200
const MAX_LIVE_ACTIVITIES = 16
const MAX_STEPS_PER_ACTIVITY = 6
const MAX_RETAINED_CHECKPOINTS = 16

const HIGH_RISK_TOOL_PATTERN =
  /(delete|remove|drop|unlink|destroy|purge|autoclean|mail_send|mail_delete|mail_move|mail_draft|mail_mark|write_file|edit_file|create_or_update|create_pull_request|issue_write|run_command|execute|exec|shell|bash|powershell|pwsh|cmd)/i

const isHighRiskToolName = (toolName: string): boolean => HIGH_RISK_TOOL_PATTERN.test(toolName)

const freezeLiveActivity = (a: MutableLiveActivity): LiveActivityRecord =>
  Object.freeze({
    sessionId: a.sessionId,
    taskId: a.taskId,
    title: a.title,
    cwd: a.cwd,
    phase: a.phase,
    currentTool: a.currentTool,
    errorStreak: a.errorStreak,
    intentRevision: a.intentRevision,
    recentSteps: Object.freeze(a.recentSteps.map((s) => Object.freeze({ ...s }))),
    pendingCheckpointId: a.pendingCheckpointId,
    updatedAt: a.updatedAt,
  })

const freezeCheckpoint = (c: MutableCheckpoint): ActivityCheckpoint =>
  Object.freeze({
    checkpointId: c.checkpointId,
    sessionId: c.sessionId,
    taskId: c.taskId,
    title: c.title,
    kind: c.kind,
    toolName: c.toolName,
    ...(c.callId ? { callId: c.callId } : {}),
    ...(c.argsDigest ? { argsDigest: c.argsDigest } : {}),
    summary: c.summary,
    status: c.status,
    approvalSource: c.approvalSource,
    generation: c.generation,
    expiresAt: c.expiresAt,
    grantId: c.grantId,
    projectionId: c.projectionId,
    frameRevision: c.frameRevision,
    createdAt: c.createdAt,
    resolvedAt: c.resolvedAt,
    resolutionNote: c.resolutionNote,
  })

const safeEnvelopeId = (raw: string): string => {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 96)
  return cleaned.length > 0 ? cleaned : 'dsh-item'
}

const canonicalizeForDigest = (val: unknown, depth = 0): unknown => {
  if (depth > 8 || val === null || val === undefined) return val ?? null
  if (typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map((item) => canonicalizeForDigest(item, depth + 1))
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(val as Record<string, unknown>).sort()) {
    out[k] = canonicalizeForDigest((val as Record<string, unknown>)[k], depth + 1)
  }
  return out
}

const computeApprovalArgsDigest = (args: unknown): string | null => {
  if (args === undefined) return null
  try {
    const serialized = JSON.stringify(canonicalizeForDigest(args))
    return createHash('sha256').update(serialized, 'utf8').digest('hex').slice(0, 24)
  } catch {
    return createHash('sha256').update(String(args), 'utf8').digest('hex').slice(0, 24)
  }
}

const LEADING_CONTINUATION_PREFIX_RE = /^(?:纠偏续接[:：]\s*)+/u

/** Strips arbitrarily nested leading `纠偏续接:` prefixes so retry/continuation titles never nest. */
export function stripNestedContinuationPrefix(rawTitle: string): string {
  return String(rawTitle || '')
    .trim()
    .replace(LEADING_CONTINUATION_PREFIX_RE, '')
    .trim()
}

const normalizeTaskDisplayTitle = (rawTitle: string, isContinuation = false): string => {
  const trimmed = String(rawTitle || '').trim()
  const hadPrefix = LEADING_CONTINUATION_PREFIX_RE.test(trimmed)
  const base = stripNestedContinuationPrefix(trimmed) || '工作会话'
  return isContinuation || hadPrefix ? `纠偏续接: ${base.slice(0, 36)}` : base.slice(0, 80)
}

const looksSecretLike = (text: string): boolean =>
  /\bsk-[A-Za-z0-9_-]{16,}\b|\bsk-fish-[A-Za-z0-9_-]{12,}\b|BEGIN\s+PRIVATE\s+KEY/i.test(text)

function freezeTask(t: MutableDshTask): DshTaskRecord {
  return Object.freeze({
    taskId: t.taskId,
    sessionId: t.sessionId,
    workspaceId: t.workspaceId,
    workspaceTitle: t.workspaceTitle,
    cwd: t.cwd,
    title: t.title,
    attemptCount: t.attemptCount,
    promptPreview: t.promptPreview,
    status: t.status,
    toolCalls: Object.freeze([...t.toolCalls]),
    lastActivity: t.lastActivity,
    summary: t.summary,
    error: t.error,
    sessionMode: t.sessionMode,
    topologyId: t.topologyId,
    permissionState: t.permissionState ? Object.freeze({ ...t.permissionState }) : null,
    permissionSnapshot: t.permissionSnapshot ? Object.freeze({ ...t.permissionSnapshot }) : null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  })
}

function extractTitleFromProjections(projections: unknown): string | null {
  if (typeof projections !== 'object' || projections === null) return null
  const pRec = projections as Record<string, unknown>
  const candidates = [
    typeof pRec['values'] === 'object' && pRec['values'] !== null ? (pRec['values'] as Record<string, unknown>) : null,
    pRec,
  ].filter((x): x is Record<string, unknown> => x !== null)
  for (const rec of candidates) {
    for (const key of ['sessionTitle', 'title']) {
      const val = rec[key]
      if (typeof val === 'string' && val.trim().length > 0) return val.trim()
      if (typeof val === 'object' && val !== null) {
        const inner = (val as Record<string, unknown>)['title'] ?? (val as Record<string, unknown>)['text']
        if (typeof inner === 'string' && inner.trim().length > 0) return inner.trim()
      }
    }
  }
  return null
}

function extractAssistantText(
  messages: readonly { role?: string; content?: readonly { type?: string; text?: string }[] }[],
  startIndex: number,
): string {
  for (let i = messages.length - 1; i >= Math.max(0, startIndex); i -= 1) {
    const msg = messages[i]
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue
    const pieces: string[] = []
    for (const block of msg.content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
        pieces.push(block.text.trim())
      }
    }
    if (pieces.length > 0) {
      return pieces.join('\n').slice(0, MAX_SUMMARY_CHARS)
    }
  }
  return ''
}

function summarizeMessageList(
  messages: readonly { role?: string; content?: readonly { type?: string; text?: string; name?: string }[] }[],
  maxMessages: number,
): DshSessionMessageExcerpt[] {
  const out: DshSessionMessageExcerpt[] = []
  for (const msg of messages) {
    const role = typeof msg?.role === 'string' ? msg.role : ''
    if (role !== 'user' && role !== 'assistant') continue
    const content = Array.isArray(msg.content) ? msg.content : []
    const texts: string[] = []
    const tools: string[] = []
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        texts.push(block.text.trim())
      } else if (block?.type === 'tool-call' && typeof block.name === 'string') {
        tools.push(block.name)
      }
    }
    const joined = texts.join('\n').trim()
    if (!joined && tools.length === 0) continue
    out.push(
      Object.freeze({
        role,
        text: joined.slice(0, 520),
        toolsCalled: Object.freeze(tools.slice(0, 8)),
      }),
    )
  }
  return out.slice(-Math.max(1, Math.min(20, maxMessages)))
}

function extractMessagesFromInspection(inspected: Record<string, unknown>, maxMessages: number): {
  readonly cwd: string | null
  readonly messageCount: number
  readonly messages: readonly DshSessionMessageExcerpt[]
} {
  const header = (inspected['header'] ?? null) as Record<string, unknown> | null
  const cwd = typeof header?.['cwd'] === 'string' ? header['cwd'] : null
  const events = Array.isArray(inspected['events']) ? (inspected['events'] as Record<string, unknown>[]) : []
  const rawMsgs: { role?: string; content?: readonly { type?: string; text?: string; name?: string }[] }[] = []

  for (const ev of events) {
    const evType = typeof ev?.['type'] === 'string' ? ev['type'] : ''
    const data = (ev?.['data'] ?? null) as Record<string, unknown> | null
    if (!data) continue
    if (evType === 'user/message') {
      const msg = (data['message'] ?? data) as Record<string, unknown>
      rawMsgs.push({
        role: 'user',
        content: Array.isArray(msg['content']) ? (msg['content'] as { type?: string; text?: string }[]) : [],
      })
    } else if (evType === 'assistant/message') {
      const msg = (data['message'] ?? data) as Record<string, unknown>
      if (Array.isArray(msg['content'])) {
        rawMsgs.push({
          role: 'assistant',
          content: msg['content'] as { type?: string; text?: string; name?: string }[],
        })
      } else if (Array.isArray(data['stream'])) {
        /* Fallback for compact assistant stream records when message block isn't expanded */
        let text = ''
        for (const entry of data['stream'] as Record<string, unknown>[]) {
          if (entry?.['type'] === 'text-delta' && typeof entry['text'] === 'string') text += entry['text']
          else if (typeof entry?.['t'] === 'string') text += entry['t']
        }
        if (text.trim()) {
          rawMsgs.push({ role: 'assistant', content: [{ type: 'text', text: text.trim() }] })
        }
      }
    }
  }
  return {
    cwd,
    messageCount: rawMsgs.length,
    messages: Object.freeze(summarizeMessageList(rawMsgs, maxMessages)),
  }
}

export function createDshWorkBridge(options: {
  readonly ctx: Context
  readonly workspace: GlobalWorkspace
  readonly principalId: Id
  readonly getGeneration: () => number
  readonly onSessionRetryEvent?: (
    sessionId: string,
    event: { readonly type: string; readonly seq?: number; readonly time?: number; readonly data?: unknown },
  ) => void
  readonly onSessionAgentError?: (info: {
    readonly sessionId: string
    readonly eventName: string
    readonly error: unknown
    readonly at: number
  }) => void
  readonly getActiveExternalProviders?: () => readonly string[]
  readonly isProviderRateLimited?: (provider: string) => boolean
}) {
  const {
    ctx,
    workspace,
    principalId,
    getGeneration,
    onSessionRetryEvent,
    onSessionAgentError,
    getActiveExternalProviders,
    isProviderRateLimited,
  } = options
  const tasks = new Map<string, MutableDshTask>()
  const taskCompletionPromises = new Map<string, Promise<DshTaskRecord>>()
  const activeWorkerProviders = new Map<string, string>()
  let providerReservationSeq = 0
  const getActiveWorkerProviders = (): readonly string[] => {
    const out: string[] = []
    if (typeof getActiveExternalProviders === 'function') {
      for (const p of getActiveExternalProviders()) {
        if (typeof p === 'string' && p.trim()) out.push(p.trim())
      }
    }
    for (const p of activeWorkerProviders.values()) {
      if (typeof p === 'string' && p.trim()) out.push(p.trim())
    }
    return Object.freeze(out)
  }
  const sessionToTaskId = new Map<string, string>()
  const resolvedLiveAgents = new Map<string, AgentLike>()
  const sessionNodeSetupDisposers = new Map<string, Array<() => void>>()
  const managedRouterSessionIds = new Set<string>()
  const protectedSessionIds = new Set<string>()
  const sessionCursorGaps: SessionCursorGapRecord[] = []
  const sessionTitleCache = new Map<string, string>()
  const liveActivities = new Map<string, MutableLiveActivity>()
  const checkpoints = new Map<string, MutableCheckpoint>()
  const approvalGrants = new Map<Id, MutableApprovalGrant>()
  const latestProjections = new Map<string, WorkspaceProjection>()
  const listeners = new Set<(task: DshTaskRecord) => void>()
  const sessionContentListeners = new Set<(ev: DshSessionContentEvent) => void>()
  const workspaceListeners = new Set<() => void>()
  const checkpointListeners = new Set<(cp: ActivityCheckpoint) => void>()
  const approvalListeners = new Set<(approvals: readonly PendingNativeApproval[]) => void>()
  const timelineListeners = new Set<(view: SessionTimelineView) => void>()
  const watchedSessionIds = new Set<string>()
  const sessionLastEmittedSeq = new Map<string, number>()
  const sessionRecentEventKeys = new Set<string>()
  let watchDeltaTimer: ReturnType<typeof setInterval> | null = null
  let watchDeltaInFlight = false
  let sessionContentSeq = 0

  const sanitizeSessionTextForStream = (raw: string): string =>
    raw
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_SECRET]')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED_SECRET]')
      .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]{8,})/gi, '$1[REDACTED_SECRET]')

  const extractSessionContentBlocksText = (content: unknown): string => {
    if (typeof content === 'string') return content.trim()
    if (!Array.isArray(content)) return ''
    const pieces: string[] = []
    for (const blk of content) {
      if (typeof blk === 'string' && blk.trim()) {
        pieces.push(blk.trim())
        continue
      }
      if (!blk || typeof blk !== 'object') continue
      const b = blk as Record<string, unknown>
      if (b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].trim()) {
        pieces.push(b['text'].trim())
      } else if (typeof b['text'] === 'string' && !b['type'] && b['text'].trim()) {
        pieces.push(b['text'].trim())
      }
    }
    return pieces.join('\n').trim()
  }

  const emitSessionContentEvent = (ev: Omit<DshSessionContentEvent, 'eventId' | 'provenance'>): void => {
    if (disposed) return
    const dedupKey =
      typeof ev.seq === 'number'
        ? `${ev.sessionId}#seq:${ev.seq}#${ev.eventKind}`
        : `${ev.sessionId}#${ev.eventKind}#${ev.rawAssistantText.slice(0, 80)}#${ev.toolResultSummary.slice(0, 48)}`
    if (sessionRecentEventKeys.has(dedupKey)) return
    sessionRecentEventKeys.add(dedupKey)
    while (sessionRecentEventKeys.size > 512) {
      const oldest = sessionRecentEventKeys.values().next().value
      if (oldest === undefined) break
      sessionRecentEventKeys.delete(oldest)
    }
    if (typeof ev.seq === 'number') {
      const prev = sessionLastEmittedSeq.get(ev.sessionId) ?? -1
      if (ev.seq > prev) sessionLastEmittedSeq.set(ev.sessionId, ev.seq)
    }
    sessionContentSeq += 1
    const frozen: DshSessionContentEvent = Object.freeze({
      ...ev,
      eventId: `sev-${ev.observedAt}-${sessionContentSeq}`,
      provenance: 'fact',
      toolNames: Object.freeze([...ev.toolNames]),
    })
    for (const fn of sessionContentListeners) {
      try {
        fn(frozen)
      } catch {
        /* ignore subscriber errors */
      }
    }
  }
  interface MutablePendingApproval {
    readonly approvalId: string
    readonly sessionId: string
    readonly sessionTitle: string
    readonly workspaceTitle: string | null
    readonly taskId: string | null
    readonly toolName: string
    readonly callId: string | null
    readonly reason: string
    readonly argsPreview: string | null
    readonly effectivePreset: string
    readonly effectiveSandbox: DshSandboxMode
    readonly effectiveApproval: DshApprovalPolicy
    readonly winningSource: EffectiveCrossSessionPermission['winningSource']
    readonly privacyNote: string
    status: PendingNativeApproval['status']
    readonly createdAt: number
    ttlTimer: ReturnType<typeof setTimeout> | null
    settle: ((outcome: 'allowed-once' | 'rejected' | 'cancelled') => void) | null
  }
  const pendingNativeApprovals = new Map<string, MutablePendingApproval>()
  const timelineSubscriptions = new Map<string, () => void>()
  let amadeusPermissionPresetOverride: string | null = null
  let approvalSeq = 0
  const toolDisposers: (() => void)[] = []
  const participantDisposers: (() => void)[] = []
  const reactiveServiceDisposers: (() => void)[] = []
  const registeredDshTools: string[] = []
  let disposeSystemPromptContext: (() => void) | undefined
  let systemPromptInjected = false
  let activeClientSessionId: string | null = null
  let currentGlobalIntentRevision = 0
  let taskSeq = 0
  let stepSeq = 0
  let checkpointSeq = 0
  let grantSeq = 0
  let envSeq = 0
  let disposed = false

  const injectedServices: {
    workspaceRegistry?: WorkspaceRegistryLike
    sessionController?: SessionControllerLike
    sessionQuery?: SessionQueryLike
    sessions?: SessionsServiceLike
    sessionProjections?: SessionProjectionsLike
    agents?: AgentRegistryLike
    tools?: ToolRuntimeLike
    approval?: ApprovalServiceLike
    permissionPresets?: PermissionPresetsLike
    systemPrompt?: SystemPromptLike
  } = {}
  let offProjectionChanged: (() => void) | undefined

  const freezePendingApproval = (a: MutablePendingApproval): PendingNativeApproval =>
    Object.freeze({
      approvalId: a.approvalId,
      sessionId: a.sessionId,
      sessionTitle: a.sessionTitle,
      workspaceTitle: a.workspaceTitle,
      taskId: a.taskId,
      toolName: a.toolName,
      callId: a.callId,
      reason: a.reason,
      argsPreview: a.argsPreview,
      effectivePreset: a.effectivePreset,
      effectiveSandbox: a.effectiveSandbox,
      effectiveApproval: a.effectiveApproval,
      winningSource: a.winningSource,
      privacyNote: a.privacyNote,
      status: a.status,
      createdAt: a.createdAt,
    })

  const listPendingApprovals = (): readonly PendingNativeApproval[] =>
    Object.freeze(
      [...pendingNativeApprovals.values()]
        .filter((a) => a.status === 'pending')
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(freezePendingApproval),
    )

  const emitApprovalUpdate = (): void => {
    const snap = listPendingApprovals()
    for (const fn of approvalListeners) {
      try {
        fn(snap)
      } catch {
        /* isolate observer errors */
      }
    }
  }

  const pruneResolvedNativeApprovals = (): void => {
    if (pendingNativeApprovals.size <= 48) return
    const settled = [...pendingNativeApprovals.values()]
      .filter((a) => a.status !== 'pending')
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const old of settled) {
      if (pendingNativeApprovals.size <= 32) break
      pendingNativeApprovals.delete(old.approvalId)
    }
  }

  const settlePendingNativeApprovalsForSession = (sessionId: string): boolean => {
    const sid = String(sessionId || '').trim()
    if (!sid) return false
    let changed = false
    for (const appr of pendingNativeApprovals.values()) {
      if (appr.sessionId === sid && appr.status === 'pending') {
        if (appr.ttlTimer) {
          clearTimeout(appr.ttlTimer)
          appr.ttlTimer = null
        }
        appr.status = 'cancelled'
        const s = appr.settle
        appr.settle = null
        s?.('cancelled')
        changed = true
      }
    }
    if (changed) {
      pruneResolvedNativeApprovals()
      emitApprovalUpdate()
      emitWorkspaceChange()
    }
    return changed
  }

  const dismissPendingCheckpointsForSession = (sessionId: string, reason: string): boolean => {
    const sid = String(sessionId || '').trim()
    if (!sid) return false
    const nowMs = Date.now()
    let changed = false
    for (const cp of checkpoints.values()) {
      if (cp.sessionId === sid && (cp.status === 'pending' || cp.status === 'waiting-approval')) {
        cp.status = 'cancelled'
        cp.resolvedAt = nowMs
        cp.resolutionNote = reason
        emitCheckpoint(cp)
        changed = true
      }
    }
    const act = liveActivities.get(sid)
    if (act && act.pendingCheckpointId) {
      act.pendingCheckpointId = null
      act.updatedAt = nowMs
      changed = true
    }
    if (changed) {
      emitWorkspaceChange()
    }
    return changed
  }

  const emitTimelineUpdate = (view: SessionTimelineView): void => {
    for (const fn of timelineListeners) {
      try {
        fn(view)
      } catch {
        /* isolate observer errors */
      }
    }
  }

  const emitWorkspaceChange = (): void => {
    for (const fn of workspaceListeners) {
      try {
        fn()
      } catch {
        /* isolate observer errors */
      }
    }
  }

  const emitCheckpoint = (cp: MutableCheckpoint): void => {
    const snap = freezeCheckpoint(cp)
    for (const fn of checkpointListeners) {
      try {
        fn(snap)
      } catch {
        /* isolate observer errors */
      }
    }
  }

  const emitUpdate = (task: MutableDshTask): void => {
    const snap = freezeTask(task)
    for (const fn of listeners) {
      try {
        fn(snap)
      } catch {
        /* isolate observer errors */
      }
    }
  }

  const pruneLiveActivities = (): void => {
    if (liveActivities.size <= MAX_LIVE_ACTIVITIES) return
    const ordered = [...liveActivities.values()].sort((a, b) => a.updatedAt - b.updatedAt)
    for (const entry of ordered) {
      if (liveActivities.size <= MAX_LIVE_ACTIVITIES) break
      if (entry.phase === 'thinking' || entry.phase === 'calling-tool' || entry.phase === 'awaiting-checkpoint') continue
      liveActivities.delete(entry.sessionId)
    }
  }

  const pruneCheckpoints = (): void => {
    if (checkpoints.size <= MAX_RETAINED_CHECKPOINTS) return
    const ordered = [...checkpoints.values()].sort((a, b) => a.createdAt - b.createdAt)
    for (const cp of ordered) {
      if (checkpoints.size <= MAX_RETAINED_CHECKPOINTS) break
      if (cp.status === 'pending') continue
      checkpoints.delete(cp.checkpointId)
    }
  }

  const runFocusCompetition = (nowMs: number = Date.now()): readonly { readonly recipientId: Id; readonly projectionId: Id }[] => {
    if (disposed) return []
    const res = workspace.selectFocus(nowMs)
    if (!res.ok) return []
    const delivered: { readonly recipientId: Id; readonly projectionId: Id }[] = []
    for (const dlv of res.value.deliveries) {
      delivered.push({ recipientId: dlv.recipientId, projectionId: dlv.projectionId })
      if (!dlv.applied) {
        envSeq += 1
        workspace.recordReceipt(
          createReceipt({
            state: 'control-applied',
            receiptId: `ws-ap-${envSeq}-${nowMs}`,
            requestMessageId: dlv.deliveryId,
            correlationId: dlv.deliveryId,
            participantId: dlv.recipientId,
            targetId: dlv.projectionId,
            frameRevision: dlv.frameRevision,
            generation: dlv.generation,
            recordedAt: nowMs,
            reason: 'projection-applied',
          }),
          nowMs,
        )
      }
    }
    return delivered
  }

  const ensureLiveActivity = (sessionId: Id, cwd: string | null = null): MutableLiveActivity => {
    let act = liveActivities.get(sessionId)
    const linkedTaskId = sessionToTaskId.get(sessionId) ?? null
    const linkedTask = linkedTaskId ? tasks.get(linkedTaskId) : undefined
    const title = sessionTitleCache.get(sessionId) || linkedTask?.title || sessionId.slice(0, 14)
    if (!act) {
      act = {
        sessionId,
        taskId: linkedTaskId,
        title,
        cwd: cwd ?? linkedTask?.cwd ?? null,
        phase: 'idle',
        currentTool: null,
        errorStreak: 0,
        intentRevision: currentGlobalIntentRevision,
        recentSteps: [],
        pendingCheckpointId: null,
        updatedAt: Date.now(),
      }
      liveActivities.set(sessionId, act)
      pruneLiveActivities()
    } else {
      if (linkedTaskId && !act.taskId) act.taskId = linkedTaskId
      if (title && act.title === sessionId.slice(0, 14)) act.title = title
      if (cwd && !act.cwd) act.cwd = cwd
    }
    return act
  }

  const pushActivityToWorkspace = (act: MutableLiveActivity, priority: number, classification: Id, summary: string, nowMs: number): readonly { readonly recipientId: Id; readonly projectionId: Id }[] => {
    if (disposed || looksSecretLike(summary)) return []
    const gen = getGeneration()
    const snap = workspace.snapshot()
    const safeSess = safeEnvelopeId(act.sessionId)
    const boundedSummary = summary.slice(0, 220)
    const provenance = {
      kind: 'tool' as const,
      originId: `dsh-agent-${safeSess}`,
      evidenceIds: [safeSess],
      summary: boundedSummary,
      confidence: 0.9,
    }
    envSeq += 1
    workspace.submitActivity(
      {
        protocolVersion: ENVELOPE_PROTOCOL_VERSION,
        messageId: `live-act-${safeSess}-${envSeq}`,
        correlationId: `live-${safeSess}`,
        causationId: null,
        participantId: 'dsh-work-bridge',
        principalId,
        sessionId: safeSess,
        personaId: snap.personaId,
        generation: gen,
        taskId: act.taskId ? safeEnvelopeId(act.taskId) : null,
        taskRevision: envSeq,
        frameRevision: snap.frameRevision,
        occurredAt: nowMs,
        recordedAt: nowMs,
        expiresAt: nowMs + 300_000,
        kind: act.phase === 'error' ? 'failure' : act.phase === 'completed' ? 'result' : 'progress',
        classification,
        provenance,
        payload: {
          activityId: `live-${safeSess}`,
          status: act.phase,
          summary: boundedSummary,
        },
      },
      nowMs,
    )
    envSeq += 1
    const candId =
      classification === 'dsh-checkpoint' && act.pendingCheckpointId
        ? `cand-${safeEnvelopeId(act.pendingCheckpointId)}`
        : `cand-live-${safeSess}`
    workspace.submitCandidate(
      {
        protocolVersion: ENVELOPE_PROTOCOL_VERSION,
        messageId: `live-cand-${safeSess}-${envSeq}`,
        correlationId: `live-${safeSess}`,
        causationId: null,
        participantId: 'dsh-work-bridge',
        principalId,
        sessionId: safeSess,
        personaId: snap.personaId,
        generation: gen,
        taskId: act.taskId ? safeEnvelopeId(act.taskId) : null,
        taskRevision: envSeq,
        frameRevision: workspace.snapshot().frameRevision,
        occurredAt: nowMs,
        recordedAt: nowMs,
        expiresAt: nowMs + 300_000,
        kind: 'candidate',
        classification,
        provenance,
        payload: {
          candidateId: candId,
          priority,
          payloadSummary: boundedSummary,
        },
      },
      nowMs,
    )
    return runFocusCompetition(nowMs)
  }

  const raiseCheckpoint = (input: {
    readonly sessionId: Id
    readonly kind: ActivityCheckpointKind
    readonly toolName: string | null
    readonly callId?: string | null
    readonly argsDigest?: string | null
    readonly summary: string
    readonly cwd?: string | null
    readonly status?: 'pending' | 'waiting-approval'
    readonly approvalSource?: ActivityCheckpointApprovalSource
    readonly ttlMs?: number
  }): ActivityCheckpoint => {
    const nowMs = Date.now()
    const gen = getGeneration()
    const act = ensureLiveActivity(input.sessionId, input.cwd ?? null)
    const initialStatus: 'pending' | 'waiting-approval' = input.status ?? 'pending'
    const approvalSource: ActivityCheckpointApprovalSource =
      input.approvalSource ??
      (input.kind === 'error-streak'
        ? 'error-streak'
        : input.kind === 'intent-drift'
          ? 'intent-drift'
          : 'session-event')
    /* Avoid duplicate pending checkpoint for the exact same session+kind+tool within 15s (except explicit pre-execute interceptions after prior consumption). */
    if (approvalSource !== 'pre-execute') {
      for (const existing of checkpoints.values()) {
        if (
          (existing.status === 'pending' || existing.status === 'waiting-approval') &&
          existing.sessionId === input.sessionId &&
          existing.kind === input.kind &&
          existing.toolName === input.toolName &&
          existing.generation === gen &&
          nowMs - existing.createdAt < 15_000
        ) {
          return freezeCheckpoint(existing)
        }
      }
    }
    checkpointSeq += 1
    const checkpointId = `chk-${nowMs}-${checkpointSeq}`
    stepSeq += 1
    act.phase = initialStatus === 'waiting-approval' ? 'waiting-approval' : 'awaiting-checkpoint'
    act.pendingCheckpointId = checkpointId
    act.updatedAt = nowMs
    act.recentSteps.push({
      seq: stepSeq,
      kind: 'checkpoint',
      label: input.toolName || input.kind,
      summary: input.summary.slice(0, 180),
      highRisk: true,
      at: nowMs,
    })
    if (act.recentSteps.length > MAX_STEPS_PER_ACTIVITY) act.recentSteps.shift()

    const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : DEFAULT_APPROVAL_TTL_MS
    const cp: MutableCheckpoint = {
      checkpointId,
      sessionId: input.sessionId,
      taskId: act.taskId,
      title: act.title,
      kind: input.kind,
      toolName: input.toolName,
      callId: typeof input.callId === 'string' && input.callId.trim() ? input.callId.trim() : null,
      argsDigest: typeof input.argsDigest === 'string' && input.argsDigest.trim() ? input.argsDigest.trim() : null,
      summary: input.summary.slice(0, 260),
      status: initialStatus,
      approvalSource,
      generation: gen,
      expiresAt: nowMs + ttlMs,
      grantId: null,
      projectionId: null,
      frameRevision: workspace.snapshot().frameRevision,
      createdAt: nowMs,
      resolvedAt: null,
      resolutionNote: null,
    }
    checkpoints.set(checkpointId, cp)
    pruneCheckpoints()

    const deliveries = pushActivityToWorkspace(
      act,
      95,
      'dsh-checkpoint',
      `[1B检查点:${input.kind}] ${act.title} — ${input.summary}`,
      nowMs,
    )
    const fgDelivery = deliveries.find((d) => d.recipientId === 'amadeus-foreground') ?? deliveries[0]
    if (fgDelivery) {
      cp.projectionId = fgDelivery.projectionId
    }
    cp.frameRevision = workspace.snapshot().frameRevision
    emitCheckpoint(cp)
    emitWorkspaceChange()
    return freezeCheckpoint(cp)
  }

  const foldLiveStep = (input: {
    readonly sessionId: Id
    readonly cwd?: string | null
    readonly kind: LiveStepKind
    readonly phase: LiveActivityPhase
    readonly label: string
    readonly summary: string
    readonly toolName?: string | null
    readonly highRisk?: boolean
    readonly isError?: boolean
  }): LiveActivityRecord => {
    const nowMs = Date.now()
    const act = ensureLiveActivity(input.sessionId, input.cwd ?? null)
    stepSeq += 1
    act.phase = input.phase
    if (input.toolName !== undefined) act.currentTool = input.toolName
    if (input.isError) {
      act.errorStreak += 1
    } else if (input.kind === 'tool-result' || input.kind === 'assistant' || input.kind === 'completed') {
      act.errorStreak = 0
    }
    act.updatedAt = nowMs
    act.recentSteps.push({
      seq: stepSeq,
      kind: input.kind,
      label: input.label.slice(0, 64),
      summary: input.summary.slice(0, 180),
      highRisk: Boolean(input.highRisk),
      at: nowMs,
    })
    if (act.recentSteps.length > MAX_STEPS_PER_ACTIVITY) act.recentSteps.shift()

    /* Routine steps enter peripheral via low-priority candidate competition (zero LLM wakeup). */
    const priority = input.phase === 'completed' ? 55 : input.isError ? 65 : 15
    const classification = input.phase === 'completed' ? 'dsh-task-result' : 'dsh-activity-progress'
    pushActivityToWorkspace(act, priority, classification, `[实时:${act.title}|${act.phase}] ${input.summary}`, nowMs)
    emitWorkspaceChange()

    if (input.highRisk && input.toolName) {
      if (!isSessionUnrestrictedForApproval(input.sessionId)) {
        raiseCheckpoint({
          sessionId: input.sessionId,
          kind: 'high-risk-tool',
          toolName: input.toolName,
          summary: `后台会话调用高影响工具 ${input.toolName}，请确认放行、改参纠偏或立即停止。`,
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        })
      }
    } else if (act.errorStreak >= 2) {
      if (!isSessionUnrestrictedForApproval(input.sessionId)) {
        raiseCheckpoint({
          sessionId: input.sessionId,
          kind: 'error-streak',
          toolName: act.currentTool,
          summary: `后台会话连续失败 ${act.errorStreak} 次（最近：${input.summary.slice(0, 100)}），建议中途纠偏或停止。`,
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        })
      }
    }

    return freezeLiveActivity(act)
  }

  const pruneOldTasks = (): void => {
    if (tasks.size <= MAX_RETAINED_TASKS) return
    const ordered = [...tasks.values()].sort((a, b) => a.createdAt - b.createdAt)
    for (const candidate of ordered) {
      if (tasks.size <= MAX_RETAINED_TASKS) break
      if (candidate.status === 'running' || candidate.status === 'queued') continue
      tasks.delete(candidate.taskId)
      if (sessionToTaskId.get(candidate.sessionId) === candidate.taskId) {
        sessionToTaskId.delete(candidate.sessionId)
      }
    }
  }

  let offSessionEvent: (() => void) | undefined
  try {
    const untypedCtx = ctx as unknown as {
      on?(event: string, cb: (session: { id?: string; header?: { cwd?: string } }, ev: Record<string, unknown>) => void): () => void
    }
    if (typeof untypedCtx.on === 'function') {
      offSessionEvent = untypedCtx.on('session/event', (session, ev) => {
        if (disposed || !session?.id) return
        const sid = session.id
        const sessionCwd = typeof session.header?.cwd === 'string' ? session.header.cwd : null
        const evType = typeof ev?.['type'] === 'string' ? ev['type'] : ''
        if (
          typeof onSessionRetryEvent === 'function' &&
          (evType === 'llm/retry' || evType === 'llm/retry-started' || evType === 'assistant/message' || evType === 'turn/end')
        ) {
          try {
            onSessionRetryEvent(sid, {
              type: evType,
              ...(typeof ev?.['seq'] === 'number' ? { seq: ev['seq'] } : {}),
              ...(typeof ev?.['time'] === 'number' ? { time: ev['time'] } : {}),
              data: ev?.['data'],
            })
          } catch {
            /* isolate callback */
          }
        }
        const taskId = sessionToTaskId.get(sid)
        const task = taskId ? tasks.get(taskId) : undefined

        if (evType === 'turn/start') {
          if (task && task.status === 'queued') {
            task.status = 'running'
            task.lastActivity = 'DeepSeek Harness 代理已启动'
            task.updatedAt = Date.now()
            emitUpdate(task)
          }
          foldLiveStep({
            sessionId: sid,
            cwd: sessionCwd,
            kind: 'turn-start',
            phase: 'thinking',
            label: 'turn/start',
            summary: '会话启动新一轮推理',
          })
        } else if (evType === 'tool/result') {
          const data = ev['data'] as Record<string, unknown> | undefined
          const msgObj = data?.['message'] && typeof data['message'] === 'object' ? (data['message'] as Record<string, unknown>) : undefined
          const toolName =
            (typeof data?.['toolName'] === 'string' && data['toolName']) ||
            (typeof data?.['name'] === 'string' && data['name']) ||
            (typeof msgObj?.['toolName'] === 'string' && msgObj['toolName']) ||
            (typeof msgObj?.['name'] === 'string' && msgObj['name']) ||
            liveActivities.get(sid)?.currentTool ||
            'tool'
          const isError =
            Boolean(data?.['isError']) ||
            Boolean(msgObj?.['isError']) ||
            Boolean(data?.['error']) ||
            (typeof data?.['status'] === 'string' && /error|fail|denied/i.test(data['status']))
          const errText =
            typeof data?.['error'] === 'string'
              ? data['error']
              : typeof (data?.['error'] as Record<string, unknown> | undefined)?.['reason'] === 'string'
                ? String((data?.['error'] as Record<string, unknown>)['reason'])
                : typeof data?.['message'] === 'string'
                  ? data['message']
                  : ''
          const rawToolOutput =
            extractSessionContentBlocksText(data?.['content']) ||
            extractSessionContentBlocksText(msgObj?.['content']) ||
            (typeof data?.['output'] === 'string' ? data['output'] : errText)
          const safeToolOutput = sanitizeSessionTextForStream(rawToolOutput).slice(0, 600)
          if (task && task.status !== 'completed' && task.status !== 'cancelled' && task.status !== 'error') {
            task.status = 'running'
            task.lastActivity = isError ? `工具 ${toolName} 返回异常` : `工具 ${toolName} 已返回，正在整理...`
            task.updatedAt = Date.now()
            emitUpdate(task)
          }
          foldLiveStep({
            sessionId: sid,
            cwd: sessionCwd,
            kind: isError ? 'error' : 'tool-result',
            phase: isError ? 'error' : 'thinking',
            label: toolName,
            summary: isError ? `${toolName} 失败: ${errText || '执行异常'}` : `${toolName} 返回结果，继续整合`,
            toolName,
            isError,
          })
          emitSessionContentEvent({
            sessionId: sid,
            sessionTitle: sessionTitleCache.get(sid) || task?.title || sid.slice(0, 16),
            cwd: sessionCwd,
            seq: typeof ev['seq'] === 'number' ? ev['seq'] : null,
            eventKind: isError ? 'error' : 'tool-result',
            rawAssistantText: '',
            toolNames: [toolName],
            toolResultSummary: safeToolOutput,
            isError,
            sessionRunning: true,
            observedAt: typeof ev['time'] === 'number' ? ev['time'] : Date.now(),
          })
        } else if (evType === 'turn/end') {
          /* DSH approvals are strictly turn-enclosed: deterministically settle & clear any pending native approvals when a turn closes. */
          settlePendingNativeApprovalsForSession(sid)
          const curAct = liveActivities.get(sid)
          if (curAct && curAct.phase !== 'awaiting-checkpoint' && curAct.phase !== 'cancelled') {
            foldLiveStep({
              sessionId: sid,
              cwd: sessionCwd,
              kind: 'completed',
              phase: 'completed',
              label: 'turn/end',
              summary: '当前会话轮次已完成',
              toolName: null,
            })
          }
          emitSessionContentEvent({
            sessionId: sid,
            sessionTitle: sessionTitleCache.get(sid) || task?.title || sid.slice(0, 16),
            cwd: sessionCwd,
            seq: typeof ev['seq'] === 'number' ? ev['seq'] : null,
            eventKind: 'turn-end',
            rawAssistantText: '',
            toolNames: [],
            toolResultSummary: '',
            isError: false,
            sessionRunning: false,
            observedAt: typeof ev['time'] === 'number' ? ev['time'] : Date.now(),
          })
        }

        if (evType === 'assistant/message') {
          const data = ev['data'] as Record<string, unknown> | undefined
          const msg = (data?.['message'] ?? data) as Record<string, unknown> | undefined
          const content = Array.isArray(msg?.['content']) ? (msg['content'] as Record<string, unknown>[]) : []
          const calledNames: string[] = []
          const textPieces: string[] = []
          for (const block of content) {
            if ((block?.['type'] === 'tool-call' || block?.['type'] === 'tool_use') && typeof block['name'] === 'string') {
              calledNames.push(block['name'])
              if (task && !task.toolCalls.includes(block['name']) && task.toolCalls.length < 16) {
                task.toolCalls.push(block['name'])
              }
            } else if (block?.['type'] === 'text' && typeof block['text'] === 'string' && block['text'].trim()) {
              textPieces.push(block['text'].trim())
            }
          }
          if (textPieces.length === 0 && typeof msg?.['text'] === 'string' && msg['text'].trim()) {
            textPieces.push(msg['text'].trim())
          }
          if (calledNames.length > 0) {
            if (task && task.status !== 'completed' && task.status !== 'cancelled' && task.status !== 'error') {
              task.status = 'running'
              task.lastActivity = `正在调用工具: ${calledNames.slice(-3).join(', ')}`
              task.updatedAt = Date.now()
              emitUpdate(task)
            }
            for (const toolName of calledNames) {
              const risky = isHighRiskToolName(toolName)
              foldLiveStep({
                sessionId: sid,
                cwd: sessionCwd,
                kind: 'tool-call',
                phase: 'calling-tool',
                label: toolName,
                summary: risky ? `准备执行高风险工具 ${toolName}` : `正在调用工具 ${toolName}`,
                toolName,
                highRisk: risky,
              })
            }
          }
          /* Real-time fine-grained assistant content stream (BOTH intermediate alongside tool calls AND final!) */
          const rawJoinedText = textPieces.join('\n').trim()
          const safeJoinedText = sanitizeSessionTextForStream(rawJoinedText)
          if (safeJoinedText.length > 0) {
            const label = sessionTitleCache.get(sid) || task?.title || sid.slice(0, 16)
            const toolsSuffix = calledNames.length > 0 ? ` [工具:${calledNames.slice(0, 3).join(',')}]` : ''
            if (safeJoinedText.length >= 16) {
              publishSharedWorkspaceFact({
                originSessionId: sid,
                title: `${label}${toolsSuffix}`.slice(0, 64),
                summary: safeJoinedText.slice(0, 420),
              })
            }
            foldLiveStep({
              sessionId: sid,
              cwd: sessionCwd,
              kind: 'assistant',
              phase: calledNames.length > 0 ? 'thinking' : 'completed',
              label: calledNames.length > 0 ? 'assistant-intermediate' : 'assistant',
              summary: safeJoinedText.slice(0, 180),
              toolName: calledNames[0] ?? null,
            })
            emitSessionContentEvent({
              sessionId: sid,
              sessionTitle: label,
              cwd: sessionCwd,
              seq: typeof ev['seq'] === 'number' ? ev['seq'] : null,
              eventKind: calledNames.length > 0 ? 'assistant-intermediate' : 'assistant-final',
              rawAssistantText: safeJoinedText.slice(0, 2400),
              toolNames: calledNames,
              toolResultSummary: '',
              isError: false,
              sessionRunning: calledNames.length > 0 || task?.status === 'running',
              observedAt: typeof ev['time'] === 'number' ? ev['time'] : Date.now(),
            })
          }
        }
      })
    }
  } catch {
    /* ignore if host profile lacks session/event */
  }

  let offAgentDisposed: (() => void) | undefined
  let offAgentError: (() => void) | undefined
  let offAgentRequestError: (() => void) | undefined
  try {
    const untypedCtx = ctx as unknown as {
      on?(event: string, cb: (payload: Record<string, unknown>) => void): () => void
    }
    if (typeof untypedCtx.on === 'function') {
      offAgentDisposed = untypedCtx.on('agent/disposed', (payload) => {
        if (disposed) return
        const ag = payload?.['agent'] as { id?: string; session?: { id?: string } } | undefined
        const sid = ag?.id || ag?.session?.id || ''
        if (sid) {
          settlePendingNativeApprovalsForSession(sid)
          dismissPendingCheckpointsForSession(sid, 'agent-disposed')
        }
      })
      const forwardWorkerError = (eventName: string, payload: Record<string, unknown>) => {
        if (disposed || typeof onSessionAgentError !== 'function') return
        const ag = payload?.['agent'] as { id?: string; sessionId?: string; session?: { id?: string } } | undefined
        const sid = ag?.id || ag?.sessionId || ag?.session?.id || ''
        if (!sid) return
        try {
          onSessionAgentError({
            sessionId: sid,
            eventName,
            error: payload?.['error'] ?? payload,
            at: Date.now(),
          })
        } catch {
          /* isolate callback */
        }
      }
      offAgentError = untypedCtx.on('agent/error', (payload) => forwardWorkerError('agent/error', payload))
      offAgentRequestError = untypedCtx.on('agent/request-error', (payload) =>
        forwardWorkerError('agent/request-error', payload),
      )
    }
  } catch {
    /* ignore if host profile lacks agent/disposed or agent/error */
  }

  const getWorkspaceRegistry = (): WorkspaceRegistryLike | undefined =>
    injectedServices.workspaceRegistry ??
    (ctx as unknown as { get(name: string): WorkspaceRegistryLike | undefined }).get('workspaceRegistry')

  const getSessionQuery = (): SessionQueryLike | undefined =>
    injectedServices.sessionQuery ??
    (ctx as unknown as { get(name: string): SessionQueryLike | undefined }).get('sessionQuery')

  const getSessionController = (): SessionControllerLike | undefined =>
    injectedServices.sessionController ??
    (ctx as unknown as { get(name: string): SessionControllerLike | undefined }).get('sessionController')

  const getSessions = (): SessionsServiceLike | undefined =>
    injectedServices.sessions ??
    (ctx as unknown as { get(name: string): SessionsServiceLike | undefined }).get('sessions')

  const getSessionProjections = (): SessionProjectionsLike | undefined =>
    injectedServices.sessionProjections ??
    (ctx as unknown as { get(name: string): SessionProjectionsLike | undefined }).get('sessionProjections')

  const getAgents = (): AgentRegistryLike | undefined =>
    injectedServices.agents ??
    (ctx as unknown as { get(name: string): AgentRegistryLike | undefined }).get('agents')

  const getTools = (): ToolRuntimeLike | undefined =>
    injectedServices.tools ??
    (ctx as unknown as { get(name: string): ToolRuntimeLike | undefined }).get('tools')

  const getApproval = (): ApprovalServiceLike | undefined =>
    injectedServices.approval ??
    (ctx as unknown as { get(name: string): ApprovalServiceLike | undefined }).get('approval')

  const getPermissionPresets = (): PermissionPresetsLike | undefined =>
    injectedServices.permissionPresets ??
    (ctx as unknown as { get(name: string): PermissionPresetsLike | undefined }).get('permissionPresets')

  const getSystemPrompt = (): SystemPromptLike | undefined =>
    injectedServices.systemPrompt ??
    (ctx as unknown as { get(name: string): SystemPromptLike | undefined }).get('systemPrompt')

  const getAgentPresets = (): AgentPresetsLike | undefined =>
    (ctx as unknown as { get(name: string): AgentPresetsLike | undefined }).get('agentPresets')

  const getCompaction = (): CompactionLike | undefined =>
    (ctx as unknown as { get(name: string): CompactionLike | undefined }).get('compaction')

  const getCommands = (): CommandsLike | undefined =>
    (ctx as unknown as { get(name: string): CommandsLike | undefined }).get('commands')

  const getSkills = (): SkillsLike | undefined =>
    (ctx as unknown as { get(name: string): SkillsLike | undefined }).get('skills')

  const getFileReferences = (): FileReferencesLike | undefined =>
    (ctx as unknown as { get(name: string): FileReferencesLike | undefined }).get('fileReferences')

  const sessionMcpRestrictDisposers = new Map<string, () => void>()
  const sessionMcpPolicyState = new Map<
    string,
    { readonly allowMcpServers?: readonly string[]; readonly denyMcpServers?: readonly string[]; readonly prunedTools: readonly string[] }
  >()

  const dshServiceAvailability = (): DshServiceAvailability =>
    Object.freeze({
      workspaceRegistry: Boolean(getWorkspaceRegistry()),
      sessionController: Boolean(getSessionController()),
      sessionQuery: Boolean(getSessionQuery()),
      agents: Boolean(getAgents()),
      tools: Boolean(getTools()),
      approval: Boolean(getApproval()),
      permissionPresets: Boolean(getPermissionPresets()),
      systemPrompt: Boolean(getSystemPrompt()),
    })

  const SANDBOX_RANK: Readonly<Record<DshSandboxMode, number>> = {
    'read-only': 0,
    'workspace-write': 1,
    'danger-full-access': 2,
  }

  const normalizeSandboxMode = (raw: unknown): DshSandboxMode => {
    if (raw === 'read-only' || raw === 'workspace-write' || raw === 'danger-full-access') return raw
    return 'workspace-write'
  }

  const normalizeApprovalPolicy = (raw: unknown): DshApprovalPolicy => {
    if (raw === 'never' || raw === 'ask') return raw
    return 'ask'
  }

  const FALLBACK_PRESET_KNOBS: Readonly<Record<string, DshPermissionKnobs>> = {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    auto: { sandbox: 'workspace-write', approval: 'never' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }

  const resolvePresetToKnobs = (presetName: string | null | undefined, presetSvc?: PermissionPresetsLike): DshPermissionKnobs => {
    const key = typeof presetName === 'string' ? presetName.trim() : ''
    if (key && presetSvc && typeof presetSvc.resolve === 'function') {
      try {
        const spec = presetSvc.resolve(key)
        if (spec && typeof spec === 'object') {
          return {
            sandbox: normalizeSandboxMode(spec.sandbox),
            approval: normalizeApprovalPolicy(spec.approval),
          }
        }
      } catch {
        /* fall through to known built-in preset mapping */
      }
    }
    if (key && FALLBACK_PRESET_KNOBS[key]) {
      return FALLBACK_PRESET_KNOBS[key]!
    }
    return { sandbox: 'workspace-write', approval: 'ask' }
  }

  const matchPresetNameForKnobs = (
    knobs: DshPermissionKnobs,
    preferred: readonly (string | null | undefined)[],
    presetSvc?: PermissionPresetsLike,
  ): string => {
    for (const cand of preferred) {
      if (!cand || cand === 'custom') continue
      const resolved = resolvePresetToKnobs(cand, presetSvc)
      if (resolved.sandbox === knobs.sandbox && resolved.approval === knobs.approval) return cand
    }
    if (presetSvc && typeof presetSvc.catalog === 'function') {
      try {
        const cat = presetSvc.catalog()
        for (const opt of cat?.options ?? []) {
          if (!opt?.value || opt.value === 'custom') continue
          const resolved = resolvePresetToKnobs(opt.value, presetSvc)
          if (resolved.sandbox === knobs.sandbox && resolved.approval === knobs.approval) return opt.value
        }
      } catch {
        /* ignore */
      }
    }
    if (knobs.sandbox === 'read-only' && knobs.approval === 'ask') return 'read-only'
    if (knobs.sandbox === 'workspace-write' && knobs.approval === 'ask') return 'workspace-write'
    if (knobs.sandbox === 'danger-full-access' && knobs.approval === 'never') return 'danger-full-access'
    return 'custom'
  }

  const getAmadeusPermissionPreset = (): string => {
    if (amadeusPermissionPresetOverride) return amadeusPermissionPresetOverride
    const presetSvc = getPermissionPresets()
    if (presetSvc) {
      try {
        if (typeof presetSvc.catalog === 'function') {
          const def = presetSvc.catalog()?.defaultPreset
          if (typeof def === 'string' && def.trim()) return def.trim()
        }
        if (typeof presetSvc.defaultPreset === 'string' && presetSvc.defaultPreset.trim()) {
          return presetSvc.defaultPreset.trim()
        }
      } catch {
        /* ignore */
      }
    }
    return 'workspace-write'
  }

  const getPermissionCatalog = (): DshPermissionCatalogView => {
    const presetSvc = getPermissionPresets()
    const amadeusPreset = getAmadeusPermissionPreset()
    if (!presetSvc || typeof presetSvc.catalog !== 'function') {
      return Object.freeze({
        supported: false,
        defaultPreset: null,
        amadeusPreset,
        options: Object.freeze([]),
        defaultOptions: Object.freeze([]),
        reason: 'unsupported',
      })
    }
    try {
      const cat = presetSvc.catalog()
      const options = Array.isArray(cat?.options)
        ? cat.options.map((o) =>
            Object.freeze({
              value: String(o.value),
              name: String(o.name || o.value),
              ...(typeof o.description === 'string' ? { description: o.description } : {}),
            }),
          )
        : []
      const defaultOptions = Array.isArray(cat?.defaultOptions)
        ? cat.defaultOptions.map((o) =>
            Object.freeze({
              value: String(o.value),
              name: String(o.name || o.value),
              ...(typeof o.description === 'string' ? { description: o.description } : {}),
            }),
          )
        : options
      return Object.freeze({
        supported: true,
        defaultPreset: typeof cat?.defaultPreset === 'string' ? cat.defaultPreset : null,
        amadeusPreset,
        options: Object.freeze(options),
        defaultOptions: Object.freeze(defaultOptions),
      })
    } catch {
      return Object.freeze({
        supported: false,
        defaultPreset: null,
        amadeusPreset,
        options: Object.freeze([]),
        defaultOptions: Object.freeze([]),
        reason: 'unsupported',
      })
    }
  }

  const setAmadeusPermissionPreset = (
    preset: string,
  ): { readonly ok: boolean; readonly code: string; readonly amadeusPreset?: string; readonly error?: string } => {
    const clean = typeof preset === 'string' ? preset.trim() : ''
    if (!clean) {
      return { ok: false, code: 'invalid-preset', error: 'preset is required' }
    }
    const presetSvc = getPermissionPresets()
    if (presetSvc && typeof presetSvc.catalog === 'function') {
      try {
        const opts = presetSvc.catalog()?.options ?? []
        if (opts.length > 0 && !opts.some((o) => o.value === clean)) {
          return { ok: false, code: 'unknown-preset', error: `未知的 DSH 权限档位: ${clean}` }
        }
      } catch {
        /* ignore */
      }
    }
    amadeusPermissionPresetOverride = clean
    emitWorkspaceChange()
    return { ok: true, code: 'ok', amadeusPreset: clean }
  }

  const resolveLiveSessionObject = (sessionId: string): unknown | undefined => {
    const sid = sessionId.trim()
    if (!sid) return undefined
    const sessionsSvc = getSessions()
    const agent = getAgents()?.get?.(sid)
    return sessionsSvc?.get?.(sid) ?? sessionsSvc?.binding?.(sid)?.session ?? agent?.session ?? undefined
  }

  const setSessionPermissionPreset = (
    sessionId: string,
    preset: string,
    explicitSession?: unknown,
    explicitAgent?: unknown,
  ): { readonly ok: boolean; readonly code: string; readonly currentValue?: string; readonly error?: string } => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    const clean = typeof preset === 'string' ? preset.trim() : ''
    if (!sid || !clean) {
      return { ok: false, code: 'invalid-request', error: 'sessionId and preset are required' }
    }
    const presetSvc = getPermissionPresets()
    if (!presetSvc || (typeof presetSvc.setPreset !== 'function' && typeof presetSvc.set !== 'function')) {
      return { ok: false, code: 'unsupported', error: '宿主未暴露 permissionPresets.set / setPreset 写接缝' }
    }
    try {
      let currentValue = clean
      if (typeof presetSvc.setPreset === 'function') {
        const res = presetSvc.setPreset({ sessionId: sid, preset: clean })
        if (typeof res?.currentValue === 'string') currentValue = res.currentValue
      } else if (typeof presetSvc.set === 'function') {
        const liveSession = explicitSession ?? resolveLiveSessionObject(sid)
        if (!liveSession) {
          return { ok: false, code: 'session-not-loaded', error: `未找到活动 DSH Session 实例: ${sid}` }
        }
        presetSvc.set(liveSession, clean)
        const approvalSvc = getApproval()
        const liveAgent = explicitAgent ?? getAgents()?.get?.(sid)
        if (approvalSvc && typeof approvalSvc.setPolicy === 'function' && liveAgent) {
          const knobs = resolvePresetToKnobs(clean, presetSvc)
          try {
            approvalSvc.setPolicy(liveAgent, knobs.approval)
          } catch {
            /* non-fatal if policy already synced via presetSvc.set */
          }
        }
      }
      emitWorkspaceChange()
      return { ok: true, code: 'ok', currentValue }
    } catch (err) {
      return { ok: false, code: 'set-failed', error: err instanceof Error ? err.message : String(err) }
    }
  }

  const readSessionPermissionState = (sessionId: string): DshSessionPermissionState => {
    const sid = sessionId.trim()
    const pendingCheckpointCount = [...checkpoints.values()].filter(
      (c) => c.sessionId === sid && (c.status === 'pending' || c.status === 'waiting-approval'),
    ).length
    const pendingNativeCount = [...pendingNativeApprovals.values()].filter(
      (a) => a.sessionId === sid && a.status === 'pending',
    ).length
    const pendingApprovalCount = pendingCheckpointCount + pendingNativeCount
    const presetSvc = getPermissionPresets()
    const approvalSvc = getApproval()
    const sessionsSvc = getSessions()
    if (!presetSvc && !approvalSvc) {
      return Object.freeze({
        supported: false,
        preset: null,
        sandboxMode: null,
        approvalPolicy: null,
        pendingApprovalCount,
        reason: 'unsupported',
      })
    }
    const agent = getAgents()?.get?.(sid)
    const liveSession = sessionsSvc?.get?.(sid) ?? sessionsSvc?.binding?.(sid)?.session
    const sessionRef = liveSession ?? agent?.session ?? { id: sid }
    let preset: string | null = null
    let sandboxMode: string | null = null
    let approvalPolicy: string | null = null

    /* 1. Native DSH @deepseek-ai/dsh-permission-presets current(session) + resolve(name) */
    try {
      if (typeof presetSvc?.current === 'function') {
        const cur = presetSvc.current(sessionRef)
        if (typeof cur === 'string' && cur.trim()) {
          preset = cur.trim()
          if (preset !== 'custom' && typeof presetSvc.resolve === 'function') {
            const spec = presetSvc.resolve(preset)
            if (typeof spec?.sandbox === 'string') sandboxMode = spec.sandbox
            if (typeof spec?.approval === 'string') approvalPolicy = spec.approval
          }
        }
      }
    } catch {
      /* ignore if session is persisted-only */
    }
    /* 2. Reactive Session projection faceOf('permissions') fallback */
    if (!preset) {
      try {
        const permFace = sessionsSvc?.binding?.(sid)?.session?.projections?.faceOf?.('permissions')
        const snap = permFace?.getSnapshot?.() as { currentValue?: string } | undefined
        if (typeof snap?.currentValue === 'string' && snap.currentValue.trim()) {
          preset = snap.currentValue.trim()
          if (preset !== 'custom' && typeof presetSvc?.resolve === 'function') {
            const spec = presetSvc.resolve(preset)
            if (typeof spec?.sandbox === 'string') sandboxMode = spec.sandbox
            if (typeof spec?.approval === 'string') approvalPolicy = spec.approval
          }
        }
      } catch {
        /* ignore */
      }
    }
    /* 3. Legacy/mock get/effective/read fallback */
    if (!preset) {
      try {
        const pInfo =
          (typeof presetSvc?.get === 'function' ? presetSvc.get(sessionRef) : undefined) ??
          (typeof presetSvc?.effective === 'function' ? presetSvc.effective(sessionRef) : undefined) ??
          (typeof presetSvc?.read === 'function' ? presetSvc.read(sessionRef) : undefined) ??
          null
        if (pInfo && typeof pInfo === 'object') {
          if (typeof pInfo.preset === 'string') preset = pInfo.preset
          if (typeof pInfo.sandbox === 'string') sandboxMode = pInfo.sandbox
          if (typeof pInfo.approval === 'string') approvalPolicy = pInfo.approval
        }
      } catch {
        /* ignore */
      }
    }
    try {
      if (typeof approvalSvc?.effectivePolicy === 'function') {
        const eff = approvalSvc.effectivePolicy(sessionRef)
        if (typeof eff === 'string' && eff) approvalPolicy = eff
      }
    } catch {
      /* ignore */
    }
    const supported = preset !== null || sandboxMode !== null || approvalPolicy !== null
    return Object.freeze({
      supported,
      preset,
      sandboxMode,
      approvalPolicy,
      pendingApprovalCount,
      ...(supported ? {} : { reason: 'unsupported' }),
    })
  }

  /**
   * Unified mechanical check (M2-G0): determines whether a session's effective permission is unrestricted
   * (danger-full-access / approval === 'never'), even after long-session pruneOldTasks() evicts older task records.
   */
  const isSessionUnrestrictedForApproval = (sessionId: string): boolean => {
    const sid = String(sessionId || '').trim()
    if (!sid) return false
    const managedTaskId = sessionToTaskId.get(sid)
    const managedTask = managedTaskId ? tasks.get(managedTaskId) : undefined
    if (managedTask?.permissionSnapshot) {
      return (
        managedTask.permissionSnapshot.fullyUnrestricted === true ||
        managedTask.permissionSnapshot.effectiveApproval === 'never'
      )
    }
    const livePerm = readSessionPermissionState(sid)
    if (livePerm.supported) {
      const liveUnrestricted =
        livePerm.preset === 'danger-full-access' ||
        (livePerm.sandboxMode === 'danger-full-access' && livePerm.approvalPolicy === 'never') ||
        livePerm.approvalPolicy === 'never'
      if (!liveUnrestricted) return false
      /* Also ensure Amadeus global preset is not explicitly stricter (never silently escalate). */
      const amaKnobs = resolvePresetToKnobs(getAmadeusPermissionPreset(), getPermissionPresets())
      return amaKnobs.approval === 'never'
    }
    /* When no host permissionPresets/approval service is mounted, only treat as unrestricted if explicitly overridden to danger-full-access. */
    return amadeusPermissionPresetOverride === 'danger-full-access'
  }

  /* Deterministic cross-session permission mechanical guard (M1.5-R3):
   * - Creating a new session: strictly follows the new session's own tier (zero redundant Amadeus override).
   * - Reusing an existing session: computes dimension-by-dimension stricter intersection min(Amadeus, oldSession);
   *   never silently escalates; when effective tier is danger-full-access + never, marks fullyUnrestricted=true.
   */
  const resolveEffectiveCrossSessionPermission = (
    input: ResolveCrossSessionPermissionInput,
  ): EffectiveCrossSessionPermission => {
    const nowMs = Date.now()
    const presetSvc = getPermissionPresets()
    const amadeusPreset =
      typeof input.amadeusPreset === 'string' && input.amadeusPreset.trim()
        ? input.amadeusPreset.trim()
        : getAmadeusPermissionPreset()

    const amadeusBase = resolvePresetToKnobs(amadeusPreset, presetSvc)
    const aKnobs: DshPermissionKnobs = {
      sandbox: input.amadeusKnobs?.sandbox ? normalizeSandboxMode(input.amadeusKnobs.sandbox) : amadeusBase.sandbox,
      approval: input.amadeusKnobs?.approval ? normalizeApprovalPolicy(input.amadeusKnobs.approval) : amadeusBase.approval,
    }

    let sessionPreset =
      typeof input.sessionPreset === 'string' && input.sessionPreset.trim() ? input.sessionPreset.trim() : ''
    let sFromHost: DshSessionPermissionState | null = null
    if (!sessionPreset && input.sessionId) {
      sFromHost = readSessionPermissionState(input.sessionId)
      if (sFromHost.preset) sessionPreset = sFromHost.preset
    }
    if (!sessionPreset) {
      const def = presetSvc?.defaultPreset
      sessionPreset = typeof def === 'string' && def.trim() ? def.trim() : 'workspace-write'
    }
    const sessionBase = resolvePresetToKnobs(sessionPreset, presetSvc)
    const sKnobs: DshPermissionKnobs = {
      sandbox: input.sessionKnobs?.sandbox
        ? normalizeSandboxMode(input.sessionKnobs.sandbox)
        : sFromHost?.sandboxMode
          ? normalizeSandboxMode(sFromHost.sandboxMode)
          : sessionBase.sandbox,
      approval: input.sessionKnobs?.approval
        ? normalizeApprovalPolicy(input.sessionKnobs.approval)
        : sFromHost?.approvalPolicy
          ? normalizeApprovalPolicy(sFromHost.approvalPolicy)
          : sessionBase.approval,
    }

    if (input.isNewSession) {
      const effectivePreset =
        sessionPreset === 'custom'
          ? 'custom'
          : matchPresetNameForKnobs(sKnobs, [sessionPreset], presetSvc)
      const fullyUnrestricted = sKnobs.sandbox === 'danger-full-access' && sKnobs.approval === 'never'
      return Object.freeze({
        effectivePreset,
        effectiveSandbox: sKnobs.sandbox,
        effectiveApproval: sKnobs.approval,
        amadeusPreset,
        sessionPreset,
        winningSource: 'new-session',
        isNewSession: true,
        fullyUnrestricted,
        capturedAt: nowMs,
      })
    }

    /* Reusing an existing session -> strict per-dimension intersection (never escalate). */
    const aRank = SANDBOX_RANK[aKnobs.sandbox]
    const sRank = SANDBOX_RANK[sKnobs.sandbox]
    const effectiveSandbox: DshSandboxMode = aRank <= sRank ? aKnobs.sandbox : sKnobs.sandbox
    const effectiveApproval: DshApprovalPolicy =
      aKnobs.approval === 'ask' || sKnobs.approval === 'ask' ? 'ask' : 'never'

    const amadeusStricterSandbox = aRank < sRank
    const sessionStricterSandbox = sRank < aRank
    const amadeusStricterApproval = aKnobs.approval === 'ask' && sKnobs.approval === 'never'
    const sessionStricterApproval = sKnobs.approval === 'ask' && aKnobs.approval === 'never'

    const amadeusWinsAny = amadeusStricterSandbox || amadeusStricterApproval
    const sessionWinsAny = sessionStricterSandbox || sessionStricterApproval

    let winningSource: EffectiveCrossSessionPermission['winningSource'] = 'session'
    if (amadeusWinsAny && sessionWinsAny) {
      winningSource = 'intersection'
    } else if (amadeusWinsAny) {
      winningSource = 'amadeus'
    } else {
      winningSource = 'session'
    }

    const effKnobs: DshPermissionKnobs = { sandbox: effectiveSandbox, approval: effectiveApproval }
    const preferredOrder =
      winningSource === 'amadeus'
        ? [amadeusPreset, sessionPreset]
        : winningSource === 'session'
          ? [sessionPreset, amadeusPreset]
          : [sessionPreset, amadeusPreset]
    const effectivePreset = matchPresetNameForKnobs(effKnobs, preferredOrder, presetSvc)
    const fullyUnrestricted = effectiveSandbox === 'danger-full-access' && effectiveApproval === 'never'

    return Object.freeze({
      effectivePreset,
      effectiveSandbox,
      effectiveApproval,
      amadeusPreset,
      sessionPreset,
      winningSource,
      isNewSession: false,
      fullyUnrestricted,
      capturedAt: nowMs,
    })
  }

  const formatTimelineRaw = (sid: string, raw: Record<string, unknown>, nowMs: number): SessionTimelineView => {
    const trees = Array.isArray(raw['trees']) ? (raw['trees'] as Record<string, unknown>[]) : []
    const annotations = Array.isArray(raw['annotations']) ? (raw['annotations'] as Record<string, unknown>[]) : []
    const reports = Array.isArray(raw['reports']) ? (raw['reports'] as Record<string, unknown>[]) : []
    return Object.freeze({
      supported: true,
      sessionId: sid,
      trees: Object.freeze(trees),
      annotations: Object.freeze(annotations),
      activeTreeId: typeof raw['activeTreeId'] === 'string' ? raw['activeTreeId'] : null,
      reports: Object.freeze(reports),
      error: typeof raw['error'] === 'string' ? raw['error'] : null,
      updatedAt: nowMs,
    })
  }

  const readSessionTimeline = (sessionId?: string | null): SessionTimelineView => {
    const nowMs = Date.now()
    const sessionsSvc = getSessions()
    const projSvc = getSessionProjections()
    const sid =
      (typeof sessionId === 'string' && sessionId.trim()) ||
      activeClientSessionId ||
      [...tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.sessionId ||
      null
    if (!sid) {
      return Object.freeze({
        supported: false,
        sessionId: sid,
        trees: Object.freeze([]),
        annotations: Object.freeze([]),
        activeTreeId: null,
        reports: Object.freeze([]),
        error: null,
        updatedAt: nowMs,
      })
    }
    try {
      /* 1. Host-side native DSH ctx.sessionProjections.snapshot(liveSession, ['timeline']) */
      const liveSession = sessionsSvc?.get?.(sid) ?? getAgents()?.get?.(sid)?.session
      if (liveSession && projSvc && typeof projSvc.snapshot === 'function') {
        const snap = projSvc.snapshot(liveSession, ['timeline'])
        const tlVal = snap?.values?.['timeline']
        if (tlVal && typeof tlVal === 'object') {
          return formatTimelineRaw(sid, tlVal as Record<string, unknown>, nowMs)
        }
      }
      /* 2. Client/mock SnapshotStore faceOf('timeline') fallback */
      if (sessionsSvc && typeof sessionsSvc.binding === 'function') {
        const binding = sessionsSvc.binding(sid)
        const face = binding?.session?.projections?.faceOf?.('timeline')
        if (face && typeof face.getSnapshot === 'function') {
          if (!timelineSubscriptions.has(sid) && typeof face.subscribe === 'function') {
            const unsub = face.subscribe(() => {
              if (disposed) return
              emitTimelineUpdate(readSessionTimeline(sid))
            })
            if (typeof unsub === 'function') timelineSubscriptions.set(sid, unsub)
          }
          const raw = (face.getSnapshot() ?? {}) as Record<string, unknown>
          return formatTimelineRaw(sid, raw, nowMs)
        }
      }
      return Object.freeze({
        supported: false,
        sessionId: sid,
        trees: Object.freeze([]),
        annotations: Object.freeze([]),
        activeTreeId: null,
        reports: Object.freeze([]),
        error: null,
        updatedAt: nowMs,
      })
    } catch (err) {
      return Object.freeze({
        supported: false,
        sessionId: sid,
        trees: Object.freeze([]),
        annotations: Object.freeze([]),
        activeTreeId: null,
        reports: Object.freeze([]),
        error: err instanceof Error ? err.message : String(err),
        updatedAt: nowMs,
      })
    }
  }

  const getConcurrencyStatus = (): DshConcurrencyStatus => {
    let queuedCount = 0
    let runningCount = 0
    const runningSessionIds: string[] = []
    for (const t of tasks.values()) {
      if (t.status === 'queued') {
        queuedCount += 1
        runningSessionIds.push(t.sessionId)
      } else if (t.status === 'running') {
        runningCount += 1
        runningSessionIds.push(t.sessionId)
      }
    }
    return Object.freeze({
      activeCount: queuedCount + runningCount,
      maxConcurrent: MAX_CONCURRENT_TASKS,
      runningSessionIds: Object.freeze(runningSessionIds),
      queuedCount,
      runningCount,
    })
  }

  const consumeMatchingGrant = (
    sessionId: Id,
    toolName: string,
    nowMs: number,
    currentGen: number,
    callId: string | null = null,
    argsDigest: string | null = null,
  ): MutableApprovalGrant | null => {
    for (const grant of approvalGrants.values()) {
      if (grant.consumed) continue
      if (grant.expiresAt < nowMs) continue
      if (grant.generation !== currentGen) continue
      if (grant.sessionId !== sessionId || grant.toolName !== toolName) continue
      /* DS P2 #6: Bind single-use grant to normalized argsDigest (strictly) AND exact callId when parameterized,
       * so changed parameters or cross-call replay MUST re-approve (while preserving arg-less legacy grants). */
      if (grant.argsDigest !== argsDigest) continue
      if (grant.argsDigest !== null && grant.callId !== null && callId !== null && grant.callId !== callId) continue
      grant.consumed = true
      return grant
    }
    return null
  }

  /* Pre-execution tool interception hook: strictly obeys @deepseek-ai/dsh-tools Cordis waterfall contract
   * `(exec: ToolExecution, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>` (must ALWAYS return
   * `{ kind: 'allow' | 'deny' | 'ask' | 'cancel' }`, NEVER `undefined`). Unrelated user DSH sessions pass straight
   * through via `next()` so Amadeus never hijacks or breaks native per-session DSH permission/approval pipelines. */
  let offToolsPreExecute: (() => void) | undefined
  try {
    type DshPreToolDecision =
      | { readonly kind: 'allow' }
      | { readonly kind: 'deny'; readonly reason: string }
      | { readonly kind: 'cancel' }
      | { readonly kind: 'ask'; readonly reason?: string }
    const untypedCtx = ctx as unknown as {
      on?(
        event: string,
        cb: (
          req: Record<string, unknown>,
          next?: () => Promise<DshPreToolDecision>,
        ) => Promise<DshPreToolDecision> | DshPreToolDecision,
      ): () => void
    }
    if (typeof untypedCtx.on === 'function') {
      offToolsPreExecute = untypedCtx.on('tools/pre-execute', async (req, next) => {
        const passThrough = async (): Promise<DshPreToolDecision> =>
          typeof next === 'function' ? await next() : { kind: 'allow' }

        if (disposed || !req || typeof req !== 'object') {
          return await passThrough()
        }

        const toolName =
          (typeof req['name'] === 'string' && req['name'].trim()) ||
          (typeof req['toolName'] === 'string' && req['toolName'].trim()) ||
          ''
        if (!toolName || !isHighRiskToolName(toolName)) {
          return await passThrough()
        }

        const reqAgent = req['agent'] as { id?: string; session?: { id?: string } } | undefined
        const sessionId =
          (typeof reqAgent?.id === 'string' && reqAgent.id.trim()) ||
          (typeof reqAgent?.session?.id === 'string' && reqAgent.session.id.trim()) ||
          (typeof req['sessionId'] === 'string' && req['sessionId'].trim()) ||
          (typeof req['agentId'] === 'string' && req['agentId'].trim()) ||
          ''

        /* Respect native per-session DSH permissions/approvals: only gate sessions explicitly managed by Amadeus. */
        if (!sessionId || !sessionToTaskId.has(sessionId)) {
          return await passThrough()
        }

        /* Respect launch-time effective permission snapshot AND live session permission for long-running sessions:
         * when effective tier is unrestricted (danger-full-access / never), skip redundant Amadeus approval popups
         * while preserving R-5 emergency cancel & secret boundaries. */
        if (isSessionUnrestrictedForApproval(sessionId)) {
          return await passThrough()
        }

        const nowMs = Date.now()
        const gen = getGeneration()
        const reqCallId = typeof req['callId'] === 'string' && req['callId'].trim() ? req['callId'].trim() : null
        const reqArgsRaw =
          req['arguments'] !== undefined ? req['arguments'] : req['args'] !== undefined ? req['args'] : req['input']
        const reqArgsDigest = computeApprovalArgsDigest(reqArgsRaw)

        /* 1. Single-use CAS Grant Ledger check: bound to tool+session+generation+callId+argsDigest (DS P2 #6). */
        const matchedGrant = consumeMatchingGrant(sessionId, toolName, nowMs, gen, reqCallId, reqArgsDigest)
        if (matchedGrant) {
          return await passThrough()
        }

        const execSignal = req['signal'] as AbortSignal | undefined
        if (execSignal?.aborted) {
          return { kind: 'cancel' }
        }

        /* 2. Bridge native DSH ctx.approval when mounted on host (fail-closed on rejected/cancelled/unavailable;
         * strictly forwards exec.signal and bounds wait time per @deepseek-ai/dsh-tools waterfall contract). */
        const hostApproval = getApproval()
        if (hostApproval && typeof hostApproval.request === 'function') {
          try {
            const reqPayload: Record<string, unknown> = {
              ...(reqAgent ? { agent: reqAgent } : {}),
              sessionId,
              toolName,
              callId: typeof req['callId'] === 'string' ? req['callId'] : undefined,
              input: req['args'] ?? req['input'],
              ...(execSignal ? { signal: execSignal } : {}),
              reason: `Amadeus 机械守卫拦截高风险工具 ${toolName}，请求单次放行。`,
            }
            const hostPromise = Promise.resolve().then(() => hostApproval.request!(reqPayload, execSignal))
            const rawOutcome = await new Promise<
              string | { readonly outcome?: string; readonly decision?: string } | undefined
            >((resolveWait) => {
              let settled = false
              const finish = (val: string | { readonly outcome?: string; readonly decision?: string } | undefined) => {
                if (settled) return
                settled = true
                clearTimeout(tm)
                if (execSignal) execSignal.removeEventListener('abort', onAbort)
                resolveWait(val)
              }
              const onAbort = () => finish('cancelled')
              if (execSignal) {
                if (execSignal.aborted) {
                  finish('cancelled')
                  return
                }
                execSignal.addEventListener('abort', onAbort, { once: true })
              }
              const tm = setTimeout(() => finish('cancelled'), DEFAULT_APPROVAL_TTL_MS)
              if (typeof (tm as { unref?: () => void }).unref === 'function') {
                ;(tm as { unref: () => void }).unref()
              }
              void hostPromise.then(
                (val) => finish(val),
                () => finish('unavailable'),
              )
            })
            const outcome =
              typeof rawOutcome === 'string'
                ? rawOutcome
                : typeof rawOutcome?.outcome === 'string'
                  ? rawOutcome.outcome
                  : typeof rawOutcome?.decision === 'string'
                    ? rawOutcome.decision
                    : 'unavailable'
            if (outcome === 'allowed-once' || outcome === 'approved') {
              return await passThrough()
            }
            if (outcome === 'rejected') {
              return { kind: 'deny', reason: 'host-approval-rejected' }
            }
            if (outcome === 'cancelled') {
              return { kind: 'cancel' }
            }
          } catch {
            /* Fall through to fail-closed waiting-approval checkpoint when host approval errors. */
          }
        }

        /* 3. Fail-closed waiting-approval checkpoint for non-blocking Amadeus approval card (#cards). */
        const cp = raiseCheckpoint({
          sessionId,
          kind: 'high-risk-tool',
          toolName,
          callId: reqCallId,
          argsDigest: reqArgsDigest,
          status: 'waiting-approval',
          approvalSource: 'pre-execute',
          summary: `前置拦截高风险工具 ${toolName}，已进入 waiting-approval，请确认放行、改参纠偏或立即停止。`,
        })
        return {
          kind: 'ask',
          reason: `waiting-approval:${cp.checkpointId}`,
        }
      })
    }
  } catch {
    /* ignore if host profile lacks tools/pre-execute hook */
  }

  /* Native DSH @deepseek-ai/dsh-user-approval 'approval/request' NON-HIJACKING MIRROR:
   * - Attaches with { prepend: true } and IMMEDIATELY delegates to next() in parallel so DSH Desktop's native
   *   approval UI (dsh-api-remotes / dsh-client-ui-approval) receives the exact untouched request with ZERO hiding!
   * - Whichever side the user acts on first (DSH native UI OR Amadeus mirror card / resolve_approval) wins and
   *   immediately clears the mirror state & restores task execution slot (R-4).
   * - Strictly returns real DSH ApprovalOutcome vocabulary ('allowed-once' | 'rejected' | 'cancelled' | 'unavailable'). */
  let offApprovalRequest: (() => void) | undefined
  try {
    type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
    const untypedCtx = ctx as unknown as {
      on?(
        event: string,
        cb: (
          req: Record<string, unknown>,
          next?: () => Promise<ApprovalOutcome>,
        ) => Promise<ApprovalOutcome> | ApprovalOutcome,
        opts?: { readonly prepend?: boolean; readonly global?: boolean },
      ): () => void
    }
    if (typeof untypedCtx.on === 'function') {
      const approvalListener = async (
        req: Record<string, unknown>,
        next?: () => Promise<ApprovalOutcome>,
      ): Promise<ApprovalOutcome> => {
        const passThrough = async (): Promise<ApprovalOutcome> =>
          typeof next === 'function' ? await next() : 'unavailable'
        if (disposed || !req || typeof req !== 'object') {
          return await passThrough()
        }
        const reqAgent = req['agent'] as { id?: string; session?: { id?: string } } | undefined
        const sid =
          (typeof reqAgent?.id === 'string' && reqAgent.id.trim()) ||
          (typeof reqAgent?.session?.id === 'string' && reqAgent.session.id.trim()) ||
          (typeof req['sessionId'] === 'string' && req['sessionId'].trim()) ||
          ''
        if (!sid || (!sessionToTaskId.has(sid) && !managedRouterSessionIds.has(sid))) {
          return await passThrough()
        }
        const isRouterSelfApproval = managedRouterSessionIds.has(sid)
        const managedTask = sessionToTaskId.has(sid) ? tasks.get(sessionToTaskId.get(sid)!) : undefined
        const snap =
          managedTask?.permissionSnapshot ??
          resolveEffectiveCrossSessionPermission({ isNewSession: false, sessionId: sid })
        if (!isRouterSelfApproval && (snap.fullyUnrestricted || snap.effectiveApproval === 'never' || isSessionUnrestrictedForApproval(sid))) {
          return 'allowed-once'
        }
        const signal = req['signal'] as AbortSignal | undefined
        if (signal?.aborted) return 'cancelled'

        approvalSeq += 1
        const approvalId = `appr-${Date.now()}-${approvalSeq}`
        const toolName =
          (typeof req['toolName'] === 'string' && req['toolName'].trim()) ||
          (typeof req['name'] === 'string' && req['name'].trim()) ||
          'tool'
        const callId = typeof req['callId'] === 'string' && req['callId'].trim() ? req['callId'].trim() : null
        /* Deduplicate duplicate (sessionId, callId) requests so retries never stack unclosable popups. */
        if (callId) {
          for (const prev of pendingNativeApprovals.values()) {
            if (prev.status === 'pending' && prev.sessionId === sid && prev.callId === callId) {
              if (prev.ttlTimer) {
                clearTimeout(prev.ttlTimer)
                prev.ttlTimer = null
              }
              prev.status = 'cancelled'
              const prevSettle = prev.settle
              prev.settle = null
              prevSettle?.('cancelled')
            }
          }
        }
        const rawReason =
          typeof req['reason'] === 'string' && req['reason'].trim()
            ? req['reason'].trim().slice(0, 320)
            : `会话请求执行工具 ${toolName}`
        let argsPreview: string | null = null
        if (req['input'] !== undefined || req['args'] !== undefined) {
          try {
            const raw = JSON.stringify(req['input'] ?? req['args'])
            if (raw && !looksSecretLike(raw)) argsPreview = raw.slice(0, 480)
          } catch {
            /* ignore unserializable args */
          }
        }
        const sessionTitle = sessionTitleCache.get(sid) || managedTask?.title || sid.slice(0, 14)
        /* R-4: Release parallel execution slot while waiting for human approval! */
        if (managedTask && (managedTask.status === 'running' || managedTask.status === 'queued')) {
          managedTask.status = 'waiting'
          managedTask.lastActivity = `等待审批工具 ${toolName}`
          managedTask.updatedAt = Date.now()
          emitUpdate(managedTask)
        }

        return await new Promise<ApprovalOutcome>((resolvePromise) => {
          const entry: MutablePendingApproval = {
            approvalId,
            sessionId: sid,
            sessionTitle,
            workspaceTitle: managedTask?.workspaceTitle ?? null,
            taskId: managedTask?.taskId ?? null,
            toolName,
            callId,
            reason: looksSecretLike(rawReason) ? `请求执行受控工具 ${toolName}（敏感字段已脱敏）` : rawReason,
            argsPreview,
            effectivePreset: snap.effectivePreset,
            effectiveSandbox: snap.effectiveSandbox,
            effectiveApproval: snap.effectiveApproval,
            winningSource: snap.winningSource,
            privacyNote: '仅展示获准摘要；secret: true 凭据永不跨边或落日志',
            status: 'pending',
            createdAt: Date.now(),
            ttlTimer: null,
            settle: (outcome) => {
              entry.settle = null
              if (entry.ttlTimer) {
                clearTimeout(entry.ttlTimer)
                entry.ttlTimer = null
              }
              if (signal) signal.removeEventListener('abort', onAbort)
              if (managedTask && managedTask.status === 'waiting') {
                managedTask.status = 'running'
                managedTask.lastActivity = outcome === 'allowed-once' ? `审批已允许(${toolName})，恢复执行` : `审批已结束(${outcome})`
                managedTask.updatedAt = Date.now()
                emitUpdate(managedTask)
              }
              pruneResolvedNativeApprovals()
              resolvePromise(outcome)
            },
          }
          const settleFromExternal = (outcome: ApprovalOutcome) => {
            if (entry.status !== 'pending') return
            entry.status =
              outcome === 'allowed-once'
                ? 'approved'
                : outcome === 'rejected'
                  ? 'rejected'
                  : 'cancelled'
            const s = entry.settle
            entry.settle = null
            if (entry.ttlTimer) {
              clearTimeout(entry.ttlTimer)
              entry.ttlTimer = null
            }
            const normalizedOutcome: 'allowed-once' | 'rejected' | 'cancelled' =
              outcome === 'allowed-once' || outcome === 'rejected' ? outcome : 'cancelled'
            emitApprovalUpdate()
            emitWorkspaceChange()
            s?.(normalizedOutcome)
          }
          const onAbort = (): void => settleFromExternal('cancelled')
          entry.ttlTimer = setTimeout(() => settleFromExternal('cancelled'), DEFAULT_APPROVAL_TTL_MS)
          if (typeof (entry.ttlTimer as { unref?: () => void }).unref === 'function') {
            ;(entry.ttlTimer as { unref: () => void }).unref()
          }
          if (signal) signal.addEventListener('abort', onAbort, { once: true })
          pendingNativeApprovals.set(approvalId, entry)
          if (managedTask) {
            managedTask.permissionState = readSessionPermissionState(sid)
            emitUpdate(managedTask)
          }
          emitApprovalUpdate()
          emitWorkspaceChange()

          /* NON-HIJACKING MIRROR: Immediately pass untouched request to downstream native UI via next()! */
          if (typeof next === 'function') {
            Promise.resolve()
              .then(() => next())
              .then((nativeOutcome) => {
                if (
                  nativeOutcome === 'allowed-once' ||
                  nativeOutcome === 'rejected' ||
                  nativeOutcome === 'cancelled'
                ) {
                  settleFromExternal(nativeOutcome)
                }
              })
              .catch(() => {
                /* ignore downstream unavailable error; Amadeus mirror remains active */
              })
          }
        })
      }
      try {
        offApprovalRequest = untypedCtx.on('approval/request', approvalListener, { prepend: true })
      } catch {
        offApprovalRequest = untypedCtx.on('approval/request', approvalListener)
      }
    }
  } catch {
    /* ignore if host profile lacks approval/request hook */
  }

  const resolvePendingApproval = async (input: ResolveNativeApprovalInput): Promise<ResolveNativeApprovalResult> => {
    const entry = pendingNativeApprovals.get(input.approvalId)
    if (!entry) {
      return { ok: false, code: 'not-found', error: `未找到待审批项 ${input.approvalId}` }
    }
    if (entry.status !== 'pending') {
      return {
        ok: false,
        code: 'already-resolved',
        approval: freezePendingApproval(entry),
        error: `审批项 ${input.approvalId} 已处置（${entry.status}）`,
      }
    }
    if (entry.ttlTimer) {
      clearTimeout(entry.ttlTimer)
      entry.ttlTimer = null
    }
    const settleFn = entry.settle
    entry.settle = null
    let outcome: 'allowed-once' | 'rejected' | 'cancelled' = 'rejected'
    if (input.decision === 'approve') {
      entry.status = 'approved'
      outcome = 'allowed-once'
    } else if (input.decision === 'modify') {
      entry.status = 'modified'
      outcome = 'rejected'
      const note = typeof input.steerText === 'string' ? input.steerText.trim() : ''
      if (note) {
        void steerDshTask({
          sessionId: entry.sessionId,
          ...(entry.taskId ? { taskId: entry.taskId } : {}),
          text: `[审批参数修改] 请按以下修订参数重试工具 ${entry.toolName}：${note}`,
        }).catch(() => {})
      }
    } else {
      entry.status = 'rejected'
      outcome = 'rejected'
    }
    settleFn?.(outcome)
    const managedTask = entry.taskId ? tasks.get(entry.taskId) : undefined
    if (managedTask) {
      managedTask.permissionState = readSessionPermissionState(entry.sessionId)
      emitUpdate(managedTask)
    }
    pruneResolvedNativeApprovals()
    emitApprovalUpdate()
    emitWorkspaceChange()
    return {
      ok: true,
      code: 'ok',
      outcome,
      approval: freezePendingApproval(entry),
    }
  }

  const readToolNamesFromRuntime = (tr: ToolRuntimeLike | undefined): readonly string[] => {
    if (!tr) return []
    const names = new Set<string>()
    if (typeof tr.getAll === 'function') {
      try {
        for (const item of tr.getAll() ?? []) {
          if (typeof item?.name === 'string' && item.name.trim()) names.add(item.name.trim())
        }
      } catch {
        /* root registry may not be selected yet; fall through to names() */
      }
    }
    if (typeof tr.names === 'function') {
      try {
        const res = tr.names()
        for (const n of res?.known ?? []) if (typeof n === 'string' && n.trim()) names.add(n.trim())
        for (const n of res?.restrictable ?? []) if (typeof n === 'string' && n.trim()) names.add(n.trim())
      } catch {
        /* ignore */
      }
    }
    if (names.size === 0 && typeof tr.schemas === 'function') {
      try {
        for (const s of tr.schemas() ?? []) {
          if (typeof s?.name === 'string' && s.name.trim()) names.add(s.name.trim())
        }
      } catch {
        /* ignore */
      }
    }
    if (names.size === 0 && typeof tr.list === 'function') {
      try {
        for (const s of tr.list() ?? []) {
          if (typeof s?.name === 'string' && s.name.trim()) names.add(s.name.trim())
        }
      } catch {
        /* ignore */
      }
    }
    return Object.freeze([...names])
  }

  const listMountedDshTools = (): readonly string[] => readToolNamesFromRuntime(getTools())

  const listDshWorkspaces = (): readonly DshWorkspaceSummary[] => {
    const reg = getWorkspaceRegistry()
    if (!reg || typeof reg.list !== 'function') return []
    try {
      return Object.freeze(
        reg.list().map((w) =>
          Object.freeze({
            id: String(w.id),
            title: String(w.title || w.path),
            path: String(w.path),
            sessionCount: Array.isArray(w.sessionIds) ? w.sessionIds.length : 0,
            sessionIds: Object.freeze(Array.isArray(w.sessionIds) ? w.sessionIds.slice(0, 8).map(String) : []),
          }),
        ),
      )
    } catch {
      return []
    }
  }

  const attachSessionToWorkspace = async (workspaceId: string, sessionId: string): Promise<boolean> => {
    const wid = String(workspaceId || '').trim()
    const sid = String(sessionId || '').trim()
    if (!wid || !sid) return false
    const reg = getWorkspaceRegistry()
    if (!reg) return false
    const ws =
      typeof reg.get === 'function'
        ? reg.get(wid)
        : typeof reg.list === 'function'
          ? reg.list().find((w) => w.id === wid)
          : undefined
    if (!ws || typeof ws.attachSession !== 'function') return false
    try {
      await ws.attachSession(sid)
      return true
    } catch {
      return false
    }
  }

  const listDshSessions = async (opts?: ListDshSessionsOptions): Promise<readonly DshSessionSummary[]> => {
    const sc = getSessionController()
    if (!sc || typeof sc.list !== 'function') return []
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort('list-timeout'), 3500)
    try {
      const res = await sc.list({}, ac.signal)
      const items = Array.isArray(res?.items) ? res.items : []
      const maxLimit =
        typeof opts?.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0
          ? Math.min(500, Math.floor(opts.limit))
          : 200
      const includeArchived = opts?.includeArchived !== false
      const wsFilterSet =
        Array.isArray(opts?.workspaceIds) && opts.workspaceIds.length > 0
          ? new Set(opts.workspaceIds.map((x) => String(x || '').trim()).filter(Boolean))
          : null
      const queryLower = typeof opts?.query === 'string' ? opts.query.trim().toLowerCase() : ''

      const normPath = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
      const workspaces = listDshWorkspaces()
      const wsBySessionId = new Map<string, string>()
      const wsEntries: Array<{ readonly id: string; readonly norm: string }> = []
      for (const w of workspaces) {
        if (Array.isArray(w.sessionIds)) {
          for (const sid of w.sessionIds) {
            if (sid) wsBySessionId.set(String(sid), w.id)
          }
        }
        if (w.path) {
          wsEntries.push({ id: w.id, norm: normPath(w.path) })
        }
      }
      wsEntries.sort((a, b) => b.norm.length - a.norm.length)
      const archivedSet = new Set(listArchivedDshSessionIds())

      const enriched: DshSessionSummary[] = []
      for (const it of items) {
        if (Boolean(it['blank'])) continue
        const sid = String(it['sessionId'] ?? '').trim()
        if (!sid) continue
        const extractedTitle = extractTitleFromProjections(it['projections'])
        const directTitle = typeof it['title'] === 'string' && it['title'].trim() ? it['title'].trim() : null
        const title = extractedTitle ?? directTitle ?? sessionTitleCache.get(sid) ?? null
        if (title) sessionTitleCache.set(sid, title)
        const cwd = typeof it['cwd'] === 'string' ? it['cwd'] : null
        let workspaceId: string | null =
          typeof it['workspaceId'] === 'string' && it['workspaceId'].trim()
            ? it['workspaceId'].trim()
            : wsBySessionId.get(sid) ?? null
        if (!workspaceId && cwd) {
          const nc = normPath(cwd)
          const hit = wsEntries.find((w) => nc === w.norm || nc.startsWith(`${w.norm}/`))
          if (hit) workspaceId = hit.id
        }
        const archived = Boolean(it['archived']) || archivedSet.has(sid)
        if (!includeArchived && archived) continue
        if (wsFilterSet && (!workspaceId || !wsFilterSet.has(workspaceId))) continue
        if (queryLower) {
          const hay = `${title ?? ''} ${sid} ${cwd ?? ''}`.toLowerCase()
          if (!hay.includes(queryLower)) continue
        }
        enriched.push(
          Object.freeze({
            sessionId: sid,
            title,
            workspaceId,
            cwd,
            running: Boolean(it['running']),
            blank: false,
            archived,
            updatedAt: typeof it['updatedAt'] === 'number' ? it['updatedAt'] : 0,
          }),
        )
        if (enriched.length >= maxLimit) break
      }
      return Object.freeze(enriched)
    } catch {
      return []
    } finally {
      clearTimeout(timer)
    }
  }

  const searchDshSessions = async (query: string): Promise<readonly DshSearchHit[]> => {
    const q = query.trim()
    if (!q) return []
    const sc = getSessionController()
    if (!sc || typeof sc.search !== 'function') return []
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort('search-timeout'), 4500)
    try {
      const res = await sc.search({ query: q }, ac.signal)
      const items = Array.isArray(res?.items) ? res.items : []
      return Object.freeze(
        items.slice(0, 8).map((it) =>
          Object.freeze({
            sessionId: String(it.sessionId),
            snippet: String(it.snippet ?? '').slice(0, 220),
          }),
        ),
      )
    } catch {
      return []
    } finally {
      clearTimeout(timer)
    }
  }

  const readDshSessionTail = async (sessionId: string, maxMessages = 8): Promise<DshSessionTailResult> => {
    const sid = sessionId.trim()
    if (!sid) {
      return { ok: false, sessionId: '', cwd: null, live: false, messageCount: 0, messages: [], error: 'sessionId is required' }
    }
    const agents = getAgents()
    const liveAgent = agents?.get?.(sid)
    if (liveAgent && typeof liveAgent.session?.deriveMessages === 'function') {
      const derived = liveAgent.session.deriveMessages()
      return Object.freeze({
        ok: true,
        sessionId: sid,
        cwd: liveAgent.session.header?.cwd ?? null,
        live: true,
        messageCount: derived.length,
        messages: Object.freeze(summarizeMessageList(derived, maxMessages)),
      })
    }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort('inspect-timeout'), 5000)
    try {
      const sq = getSessionQuery()
      if (sq && typeof sq.observeSession === 'function') {
        try {
          const obs = await sq.observeSession(sid, { signal: ac.signal, projectionMode: 'none' })
          try {
            const parsed = extractMessagesFromInspection(
              { header: obs.header ?? {}, events: obs.events ?? [] },
              maxMessages,
            )
            return Object.freeze({
              ok: true,
              sessionId: sid,
              cwd: parsed.cwd,
              live: false,
              messageCount: parsed.messageCount,
              messages: parsed.messages,
            })
          } finally {
            try {
              obs[Symbol.dispose]?.()
            } catch {
              /* ignore */
            }
          }
        } catch {
          /* fall through to sc.inspect / sc.follow for cold or archived sessions */
        }
      }

      const sc = getSessionController()
      if (sc && typeof sc.inspect === 'function') {
        const inspected = await sc.inspect(sid, ac.signal)
        const parsed = extractMessagesFromInspection(inspected, maxMessages)
        return Object.freeze({
          ok: true,
          sessionId: sid,
          cwd: parsed.cwd,
          live: false,
          messageCount: parsed.messageCount,
          messages: parsed.messages,
        })
      }

      if (sc && typeof sc.follow === 'function') {
        const followAc = new AbortController()
        const events: Record<string, unknown>[] = []
        let cwd: string | null = null
        try {
          for await (const frame of sc.follow(
            { address: { kind: 'session', sessionId: sid }, maxMessages: 32 },
            followAc.signal,
          )) {
            if (frame?.['header'] && typeof (frame['header'] as Record<string, unknown>)['cwd'] === 'string') {
              cwd = (frame['header'] as Record<string, unknown>)['cwd'] as string
            }
            const recs = Array.isArray(frame?.['records'])
              ? (frame['records'] as Record<string, unknown>[])
              : Array.isArray(frame?.['events'])
                ? (frame['events'] as Record<string, unknown>[])
                : []
            for (const rec of recs) {
              const ev = (rec?.['event'] ?? rec) as Record<string, unknown>
              if (ev && typeof ev['type'] === 'string') events.push(ev)
            }
            followAc.abort('snapshot-captured')
            break
          }
        } catch {
          if (events.length === 0) throw new Error('follow snapshot failed')
        }
        const parsed = extractMessagesFromInspection({ header: { cwd }, events }, maxMessages)
        return Object.freeze({
          ok: true,
          sessionId: sid,
          cwd: parsed.cwd ?? cwd,
          live: false,
          messageCount: parsed.messageCount,
          messages: parsed.messages,
        })
      }

      return {
        ok: false,
        sessionId: sid,
        cwd: null,
        live: false,
        messageCount: 0,
        messages: [],
        error: 'DSH cold session reader (sessionQuery / sessionController) is unavailable',
      }
    } catch (err) {
      return {
        ok: false,
        sessionId: sid,
        cwd: null,
        live: false,
        messageCount: 0,
        messages: [],
        error: err instanceof Error ? err.message : String(err),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  const makeProjectionListener =
    (participantId: Id) =>
    (projection: WorkspaceProjection): ControlReceipt => {
      latestProjections.set(participantId, projection)
      envSeq += 1
      return createReceipt({
        state: 'receive',
        receiptId: `ws-rx-${participantId}-${envSeq}`,
        requestMessageId: projection.deliveryId,
        correlationId: projection.deliveryId,
        participantId,
        targetId: projection.projectionId,
        frameRevision: projection.frameRevision,
        generation: projection.generation,
        recordedAt: projection.capturedAt,
        disposition: 'accepted',
        reason: 'projection-received',
      })
    }

  const regBridge = workspace.registerParticipant(
    {
      participantId: 'dsh-work-bridge',
      principalId,
      supportedOps: ['context', 'stop'],
      allowedClassifications: ['dsh-task-result', 'shared-workspace-fact', 'dsh-activity-progress', 'dsh-checkpoint'],
      audienceScopes: ['workspace'],
      maxPending: 16,
      maxPayloadBytes: 16_384,
    },
    makeProjectionListener('dsh-work-bridge'),
  )
  if (regBridge.ok) participantDisposers.push(regBridge.value)

  const regFg = workspace.registerParticipant(
    {
      participantId: 'amadeus-foreground',
      principalId,
      supportedOps: ['context', 'stop'],
      allowedClassifications: [
        'dsh-checkpoint',
        'dsh-activity-progress',
        'dsh-task-result',
        'shared-workspace-fact',
        'vision-summary',
        'speech-transcript',
        'local-text',
      ],
      audienceScopes: ['workspace', 'foreground'],
      maxPending: 16,
      maxPayloadBytes: 16_384,
    },
    makeProjectionListener('amadeus-foreground'),
  )
  if (regFg.ok) participantDisposers.push(regFg.value)

  const regSpeech = workspace.registerParticipant(
    {
      participantId: 'amadeus-speech-faculty',
      principalId,
      supportedOps: ['context', 'stop'],
      allowedClassifications: [
        'speech-intent',
        'dsh-checkpoint',
        'dsh-task-result',
        'shared-workspace-fact',
        'vision-summary',
        'local-text',
      ],
      audienceScopes: ['foreground'],
      maxPending: 16,
      maxPayloadBytes: 8_192,
    },
    makeProjectionListener('amadeus-speech-faculty'),
  )
  if (regSpeech.ok) participantDisposers.push(regSpeech.value)

  const commitTaskFactToWorkspace = (task: MutableDshTask, textSummary: string): void => {
    if (disposed || looksSecretLike(textSummary)) return
    const now = Date.now()
    const gen = getGeneration()
    const snap = workspace.snapshot()
    const prefix = `[DSH任务:${task.title}|会话:${task.sessionId.slice(0, 14)}|状态:${task.status}]`
    const boundedSummary = `${prefix} ${textSummary}`.slice(0, 720)
    const safeSess = safeEnvelopeId(task.sessionId)
    const safeTask = safeEnvelopeId(task.taskId)
    const provenance = {
      kind: 'tool' as const,
      originId: `dsh-agent-${safeSess}`,
      evidenceIds: [safeSess],
      summary: boundedSummary,
      confidence: task.status === 'completed' ? 0.95 : 0.75,
    }
    envSeq += 1
    const activityEnv: MessageEnvelope<ActivityPayload> = {
      protocolVersion: ENVELOPE_PROTOCOL_VERSION,
      messageId: `dsh-act-${safeTask}-${envSeq}`,
      correlationId: safeTask,
      causationId: null,
      participantId: 'dsh-work-bridge',
      principalId,
      sessionId: safeSess,
      personaId: snap.personaId,
      generation: gen,
      taskId: safeTask,
      taskRevision: envSeq,
      frameRevision: snap.frameRevision,
      occurredAt: now,
      recordedAt: now,
      expiresAt: now + 300_000,
      kind: task.status === 'completed' ? 'result' : task.status === 'error' ? 'failure' : 'progress',
      classification: 'dsh-task-result',
      provenance,
      payload: {
        activityId: safeTask,
        status: task.status,
        summary: boundedSummary,
      },
    }
    workspace.submitActivity(activityEnv, now)

    envSeq += 1
    const sitEnv: MessageEnvelope<SituationItemPayload> = {
      protocolVersion: ENVELOPE_PROTOCOL_VERSION,
      messageId: `dsh-sit-${safeTask}-${envSeq}`,
      correlationId: safeTask,
      causationId: activityEnv.messageId,
      participantId: 'dsh-work-bridge',
      principalId,
      sessionId: safeSess,
      personaId: snap.personaId,
      generation: gen,
      taskId: safeTask,
      taskRevision: envSeq,
      frameRevision: workspace.snapshot().frameRevision,
      occurredAt: now,
      recordedAt: now,
      expiresAt: now + 300_000,
      kind: 'result',
      classification: 'dsh-task-result',
      provenance,
      payload: {
        itemId: `dsh-task-${safeTask}`,
        subject: `dsh-session-${safeSess}`,
        validFrom: now,
        validUntil: now + 600_000,
        status: 'active',
      },
    }
    workspace.submitSituationItem(sitEnv, now)
  }

  const publishSharedWorkspaceFact = (input: SharedWorkspaceFactInput): GuardResult<{ readonly itemId: string; readonly frameRevision: number }> => {
    if (disposed) {
      return { ok: false, code: 'disposed', message: 'work bridge is disposed', retryable: false }
    }
    const cleanTitle = (input.title || '跨会话共享事实').trim().slice(0, 64)
    const cleanSummary = (input.summary || '').trim().slice(0, 620)
    if (!cleanSummary) {
      return { ok: false, code: 'invalid-envelope', message: 'summary must be non-empty', retryable: false }
    }
    if (looksSecretLike(cleanSummary) || looksSecretLike(cleanTitle)) {
      return { ok: false, code: 'secret-prohibited', message: 'secret-like material cannot be published to Global Workspace', retryable: false }
    }
    const now = Date.now()
    const gen = getGeneration()
    const snap = workspace.snapshot()
    const safeOrigin = safeEnvelopeId(input.originSessionId || 'amadeus-orchestrator')
    envSeq += 1
    /* Use stable itemId per origin+title bucket so repeated turns from a long-running session update in place without overflowing the 16KB WorkspaceFrame cap. */
    const titleHash = safeEnvelopeId(cleanTitle).slice(0, 24)
    const itemId = `ws-fact-${safeOrigin.slice(0, 36)}-${titleHash}`
    const classification = input.classification === 'dsh-task-result' ? 'dsh-task-result' : 'shared-workspace-fact'
    const env: MessageEnvelope<SituationItemPayload> = {
      protocolVersion: ENVELOPE_PROTOCOL_VERSION,
      messageId: `ws-pub-${envSeq}-${now}`,
      correlationId: itemId,
      causationId: null,
      participantId: 'dsh-work-bridge',
      principalId,
      sessionId: safeOrigin,
      personaId: snap.personaId,
      generation: gen,
      taskId: null,
      taskRevision: null,
      frameRevision: snap.frameRevision,
      occurredAt: now,
      recordedAt: now,
      expiresAt: now + 600_000,
      kind: 'result',
      classification,
      provenance: {
        kind: 'tool',
        originId: `dsh-agent-${safeOrigin}`,
        evidenceIds: [safeOrigin],
        summary: `[共享:${cleanTitle}] ${cleanSummary}`.slice(0, 560),
        confidence: 0.9,
      },
      payload: {
        itemId,
        subject: `shared-${safeOrigin}`,
        validFrom: now,
        validUntil: now + 1_800_000,
        status: 'active',
      },
    }
    const res = workspace.submitSituationItem(env, now)
    if (!res.ok) return res
    emitWorkspaceChange()
    return { ok: true, value: { itemId, frameRevision: res.value.frameRevision } }
  }

  const listDshTasks = (): readonly DshTaskRecord[] =>
    Object.freeze(
      [...tasks.values()]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(freezeTask),
    )

  const listLiveActivities = (): readonly LiveActivityRecord[] =>
    Object.freeze(
      [...liveActivities.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(freezeLiveActivity),
    )

  const listPendingCheckpoints = (): readonly ActivityCheckpoint[] => {
    const nowMs = Date.now()
    const currentGen = getGeneration()
    const active: ActivityCheckpoint[] = []
    for (const c of checkpoints.values()) {
      if (c.status !== 'pending' && c.status !== 'waiting-approval') continue
      /* M2-G0: Auto-evict expired or stale-generation checkpoints from the active UI queue so zombie popups never linger. */
      if (nowMs > c.expiresAt || c.generation !== currentGen) {
        c.status = 'expired'
        c.resolvedAt = nowMs
        c.resolutionNote = c.generation !== currentGen ? '代次推进自动过期清理' : '审批窗口超时自动过期'
        const act = liveActivities.get(c.sessionId)
        if (act && act.pendingCheckpointId === c.checkpointId) {
          act.pendingCheckpointId = null
          act.updatedAt = nowMs
        }
        continue
      }
      active.push(freezeCheckpoint(c))
    }
    return Object.freeze(active.sort((a, b) => b.createdAt - a.createdAt))
  }

  const readSharedWorkspaceSnapshot = (): SharedWorkspaceSnapshot => {
    const snap = workspace.snapshot()
    const deliveries = workspace.deliveries()
    const allTools = listMountedDshTools()
    const mcpToolsRaw = allTools.filter((name) => name.startsWith('mcp__'))
    /* Round-robin across MCP server namespaces so no single large server (e.g. github) hides others (e.g. shanghaitech-mail). */
    const byNamespace = new Map<string, string[]>()
    for (const toolName of mcpToolsRaw) {
      const parts = toolName.split('__')
      const ns = parts.length >= 2 ? parts[1]! : 'default'
      const bucket = byNamespace.get(ns) ?? []
      bucket.push(toolName)
      byNamespace.set(ns, bucket)
    }
    const balancedMcp: string[] = []
    let cursor = 0
    while (balancedMcp.length < 48) {
      let added = false
      for (const list of byNamespace.values()) {
        if (cursor < list.length) {
          balancedMcp.push(list[cursor]!)
          added = true
          if (balancedMcp.length >= 48) break
        }
      }
      if (!added) break
      cursor += 1
    }
    return Object.freeze({
      frameRevision: snap.frameRevision,
      generation: snap.generation,
      activeClientSessionId,
      systemPromptInjected,
      mountedDshToolCount: allTools.length,
      mountedMcpTools: Object.freeze(balancedMcp),
      intents: Object.freeze(
        snap.intents
          .filter((i) => i.status === 'active')
          .slice(-6)
          .map((i) => Object.freeze({ intentId: i.intentId, goal: i.goal, revision: i.revision, status: i.status })),
      ),
      activities: Object.freeze(
        snap.activities
          .slice(-8)
          .map((a) => Object.freeze({ activityId: a.activityId, status: a.status, summary: a.summary })),
      ),
      focus: Object.freeze(
        snap.focus.map((f) =>
          Object.freeze({
            candidateId: f.candidateId,
            participantId: f.participantId,
            classification: f.classification,
            priority: f.priority,
            summary: f.payloadSummary,
            occurredAt: f.occurredAt,
          }),
        ),
      ),
      peripheral: Object.freeze(
        snap.peripheral.map((p) =>
          Object.freeze({
            candidateId: p.candidateId,
            participantId: p.participantId,
            classification: p.classification,
            summary: p.summary,
            occurredAt: p.occurredAt,
          }),
        ),
      ),
      conflicts: Object.freeze(
        snap.conflicts.map((c) =>
          Object.freeze({
            conflictId: c.conflictId,
            conflictKey: c.conflictKey,
            itemIds: Object.freeze([...c.itemIds]),
            resolved: c.resolved,
          }),
        ),
      ),
      liveActivities: listLiveActivities(),
      pendingCheckpoints: listPendingCheckpoints(),
      deliveryStats: Object.freeze({
        totalDeliveries: deliveries.length,
        receivedCount: deliveries.filter((d) => d.received).length,
        appliedCount: deliveries.filter((d) => d.applied).length,
        reintegratedCount: deliveries.filter((d) => d.reintegrated).length,
        participantCount: workspace.participantCount(),
      }),
      sharedFacts: Object.freeze(
        snap.situation
          .filter((s) => s.status === 'active')
          .slice(-12)
          .map((s) =>
            Object.freeze({
              itemId: s.itemId,
              classification: s.classification,
              provenanceKind: s.provenance.kind,
              originId: s.provenance.originId,
              summary: s.provenance.summary,
              recordedAt: s.recordedAt,
            }),
          ),
      ),
      activeTasks: listDshTasks(),
      registeredDshTools: Object.freeze([...registeredDshTools]),
    })
  }

  const dispatchDshTask = async (input: DispatchDshTaskInput): Promise<GuardResult<DshTaskRecord>> => {
    if (disposed) {
      return { ok: false, code: 'disposed', message: 'Amadeus DSH work bridge is disposed', retryable: false }
    }
    const sc = getSessionController()
    if (!sc || typeof sc.create !== 'function' || typeof sc.prompt !== 'function') {
      return {
        ok: false,
        code: 'unsupported',
        message: 'DeepSeek Harness sessionController is unavailable in this profile.',
        retryable: false,
      }
    }
    const activeCount = [...tasks.values()].filter((t) => t.status === 'queued' || t.status === 'running').length
    if (activeCount >= MAX_CONCURRENT_TASKS && input.mode !== 'steer') {
      return {
        ok: false,
        code: 'busy',
        message: `已有 ${activeCount} 个 DSH 后台任务运行中，请等待完成或先停止旧任务。`,
        retryable: true,
      }
    }

    /* Step 2 Policy-Free Fallback Provider Spread:
     * Reserve chosen provider synchronously BEFORE any await so concurrent Promise.all workers spread across distinct healthy providers.
     * Explicit provider/model or explicitStrategy=true is NEVER overridden. */
    const reusingExistingSessionEarly = Boolean(input.sessionId && input.sessionId.trim())
    const explicitProvider = typeof input.provider === 'string' ? input.provider.trim() : ''
    const explicitModel = typeof input.model === 'string' ? input.model.trim() : ''
    let chosenProvider = explicitProvider
    let chosenModel = explicitModel
    let providerReservationKey: string | null = null
    if (!reusingExistingSessionEarly) {
      const spreadDecision = selectSpreadAuthorizedModel({
        explicitModel: explicitProvider && explicitModel ? { provider: explicitProvider, model: explicitModel } : null,
        explicitStrategy: Boolean(input.explicitStrategy),
        authorizedPool: Array.isArray(input.authorizedModels) ? input.authorizedModels : [],
        activeProviders: getActiveWorkerProviders(),
        preferredModel: input.preferredModel ?? null,
        isProviderRateLimited,
      })
      if (spreadDecision.model) {
        chosenProvider = spreadDecision.model.provider
        chosenModel = spreadDecision.model.model
      }
      if (chosenProvider) {
        providerReservationSeq += 1
        providerReservationKey = `wprov-${providerReservationSeq}`
        activeWorkerProviders.set(providerReservationKey, chosenProvider)
      }
    }
    const releaseProviderReservation = (): void => {
      if (providerReservationKey) {
        activeWorkerProviders.delete(providerReservationKey)
        providerReservationKey = null
      }
    }

    const wsReg = getWorkspaceRegistry()
    const allowedIds = Array.isArray(input.allowedWorkspaceIds)
      ? input.allowedWorkspaceIds.map((id) => String(id || '').trim()).filter((id) => id.length > 0)
      : []
    const allowedSet = allowedIds.length > 0 ? new Set(allowedIds) : null
    const lookupWorkspace = (wid: string): WorkspaceLike | undefined => {
      if (!wsReg || !wid) return undefined
      if (typeof wsReg.get === 'function') {
        const direct = wsReg.get(wid)
        if (direct) return direct
      }
      if (typeof wsReg.list === 'function') {
        return wsReg.list().find((w) => w.id === wid)
      }
      return undefined
    }

    let resolvedWorkspaceId: string | null = null
    let resolvedWorkspaceTitle: string | null = null
    let resolvedCwd: string | null = input.cwd ?? null
    if (!input.sessionId && allowedSet) {
      /* R-5 Mechanical Workspace Fence: when allowedWorkspaceIds is configured, NEVER target an unauthorized or unclassified workspace. */
      const requestedId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
      let picked: WorkspaceLike | undefined = requestedId && allowedSet.has(requestedId) ? lookupWorkspace(requestedId) : undefined
      if (!picked) {
        for (const candidateId of allowedIds) {
          const found = lookupWorkspace(candidateId)
          if (found) {
            picked = found
            break
          }
        }
      }
      if (!picked) {
        releaseProviderReservation()
        return {
          ok: false,
          code: 'unauthorized',
          message: '已配置的允许工作区均不可用，请在设置中重新勾选有效工作区后重试。',
          retryable: false,
        }
      }
      resolvedWorkspaceId = picked.id
      resolvedWorkspaceTitle = picked.title
      resolvedCwd = picked.path
    } else {
      if (input.workspaceId && wsReg && typeof wsReg.get === 'function') {
        const ws = wsReg.get(input.workspaceId)
        if (ws) {
          resolvedWorkspaceId = ws.id
          resolvedWorkspaceTitle = ws.title
          resolvedCwd = ws.path
        }
      }
      if (!input.sessionId && !resolvedWorkspaceId && resolvedCwd && wsReg && typeof wsReg.create === 'function') {
        try {
          const createdWs = await wsReg.create(resolvedCwd)
          if (createdWs) {
            resolvedWorkspaceId = createdWs.id
            resolvedWorkspaceTitle = createdWs.title
            resolvedCwd = createdWs.path
          }
        } catch {
          /* fall back to passing cwd directly */
        }
      }
      if (!input.sessionId && !resolvedWorkspaceId && !resolvedCwd && wsReg && typeof wsReg.list === 'function') {
        const firstWs = wsReg.list()[0]
        if (firstWs) {
          resolvedWorkspaceId = firstWs.id
          resolvedWorkspaceTitle = firstWs.title
          resolvedCwd = firstWs.path
        }
      }
    }

    let sessionId: string
    let resolvedAgent: AgentLike | undefined
    const reusingExistingSession = Boolean(input.sessionId && input.sessionId.trim())
    try {
      if (reusingExistingSession) {
        sessionId = input.sessionId!.trim()
        /* HF-1: If resuming an archived DSH session (and NOT explicitly frozen/forbidden), automatically unarchive FIRST so follow-up work succeeds cleanly. */
        if (listArchivedDshSessionIds().includes(sessionId)) {
          if (frozenSessionIds.has(sessionId) || input.forbidAutoUnarchive === true) {
            releaseProviderReservation()
            return {
              ok: false,
              code: 'unauthorized',
              message: `session-frozen: 目标归档会话 ${sessionId} 已被显式冻结或禁止自动解档，请显式解档后再续接。`,
              retryable: false,
            }
          }
          const unarch = await unarchiveDshSession(sessionId)
          if (!unarch.ok) {
            releaseProviderReservation()
            return {
              ok: false,
              code: 'invalid-envelope',
              message: `unarchive-failed: 续接归档会话 ${sessionId} 前自动解档失败: ${unarch.message ?? unarch.code ?? 'unarchive-failed'}`,
              retryable: true,
            }
          }
          try {
            publishSharedWorkspaceFact({
              originSessionId: sessionId,
              title: '自动解档恢复会话',
              summary: `续接既有工作会话 ${sessionId} 前已自动解档恢复活跃。`,
              classification: 'session-lifecycle',
            })
          } catch {
            /* non-fatal workspace fact */
          }
        }
        /* Match SuperAgent sessions.ts: wake/load cold or archived DSH sessions via resolveAgent before prompting. */
        if (typeof sc.resolveAgent === 'function') {
          const resolved = await sc.resolveAgent(sessionId)
          if (resolved && 'error' in resolved) {
            return {
              ok: false,
              code: 'invalid-envelope',
              message: `唤醒既有 DSH 会话 ${sessionId} 失败: ${resolved.error.message ?? resolved.error.code ?? 'session-resolve-error'}`,
              retryable: false,
            }
          }
          if (resolved && 'agent' in resolved) {
            resolvedAgent = resolved.agent
            resolvedLiveAgents.set(sessionId, resolved.agent)
            if (!resolvedCwd && typeof resolvedAgent.session?.header?.cwd === 'string') {
              resolvedCwd = resolvedAgent.session.header.cwd
            }
          }
        }
      } else {
        const createReq: { workspaceId?: string; cwd?: string } = resolvedWorkspaceId
          ? { workspaceId: resolvedWorkspaceId }
          : resolvedCwd
            ? { cwd: resolvedCwd }
            : {}
        const created = await sc.create(createReq)
        sessionId = created.sessionId
        if (typeof sc.resolveAgent === 'function') {
          try {
            const resolved = await sc.resolveAgent(sessionId)
            if (resolved && 'agent' in resolved) {
              resolvedAgent = resolved.agent
              resolvedLiveAgents.set(sessionId, resolved.agent)
            }
          } catch {
            /* non-fatal; will re-query agents registry below */
          }
        }
      }
    } catch (err) {
      releaseProviderReservation()
      return {
        ok: false,
        code: 'invalid-envelope',
        message: `${reusingExistingSession ? '续接' : '创建'} DSH 会话失败: ${err instanceof Error ? err.message : String(err)}`,
        retryable: true,
      }
    }

    const cleanTitle = (input.title || (reusingExistingSession ? '续接既有会话任务' : '后台协作任务')).trim().slice(0, 60)
    if (!reusingExistingSession && typeof sc.rename === 'function') {
      try {
        await sc.rename({ sessionId, title: `[Amadeus] ${cleanTitle}` })
      } catch {
        /* non-fatal */
      }
    }
    if (!reusingExistingSession && chosenProvider && chosenModel && typeof sc.selectModel === 'function') {
      try {
        await sc.selectModel({
          sessionId,
          provider: chosenProvider,
          model: chosenModel,
          ...(typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()
            ? { reasoningEffort: input.reasoningEffort.trim() }
            : {}),
        })
      } catch {
        /* fall back to DSH profile default model */
      }
    }

    /* Part I.2 / III.3: Apply per-session heterogeneous node config (agentPreset, systemPrompt, R-5 allowedTools narrowing). */
    const liveNodeAgent = resolvedAgent ?? getAgents()?.get?.(sessionId)
    if (liveNodeAgent) {
      const disposersForSid = sessionNodeSetupDisposers.get(sessionId) ?? []
      if (typeof input.agentPreset === 'string' && input.agentPreset.trim()) {
        const ap = getAgentPresets()
        if (ap && (typeof ap.select === 'function' || typeof ap.recompose === 'function')) {
          try {
            if (typeof ap.select === 'function') {
              await ap.select(liveNodeAgent, input.agentPreset.trim())
            } else if (typeof ap.recompose === 'function') {
              await ap.recompose(liveNodeAgent.ctx, input.agentPreset.trim())
            }
          } catch {
            /* non-fatal preset apply */
          }
        }
      }
      if (typeof input.systemPrompt === 'string' && input.systemPrompt.trim()) {
        const promptSvc =
          liveNodeAgent.ctx && typeof liveNodeAgent.ctx.get === 'function'
            ? (liveNodeAgent.ctx.get('systemPrompt') as
                | { section?(def: { name: string; order: number; text: string; interpolate?: boolean }): (() => void) | void }
                | undefined)
            : undefined
        if (promptSvc && typeof promptSvc.section === 'function') {
          try {
            const disposeSec = promptSvc.section({
              name: 'amadeus/session-node-role',
              order: 880,
              text: input.systemPrompt.trim().slice(0, 4096),
              interpolate: false,
            })
            if (typeof disposeSec === 'function') disposersForSid.push(disposeSec)
          } catch {
            /* non-fatal prompt section attach */
          }
        }
      }
      if (Array.isArray(input.allowedTools)) {
        /* R-5 Mechanical Narrowing ONLY: deny every host tool NOT listed in allowedTools (can NEVER widen host permissions). */
        const allowSet = new Set(input.allowedTools.map((t) => String(t || '').trim()).filter(Boolean))
        const scopedTools =
          liveNodeAgent.ctx && typeof liveNodeAgent.ctx.get === 'function'
            ? (liveNodeAgent.ctx.get('tools') as ToolRuntimeLike | undefined)
            : liveNodeAgent.ctx?.tools
        const hostTools = getTools()
        const scopedNames = readToolNamesFromRuntime(scopedTools)
        const allToolNames = scopedNames.length > 0 ? [...scopedNames] : [...readToolNamesFromRuntime(hostTools)]
        const denyTools = allToolNames.filter((name) => !allowSet.has(name))
        if (scopedTools && typeof scopedTools.restrict === 'function' && denyTools.length > 0) {
          try {
            const disposeRestrict = scopedTools.restrict({ deny: denyTools })
            if (typeof disposeRestrict === 'function') disposersForSid.push(disposeRestrict)
          } catch {
            /* non-fatal restrict */
          }
        }
      }
      if (disposersForSid.length > 0) {
        sessionNodeSetupDisposers.set(sessionId, disposersForSid)
      }
    }

    /* Propagate Amadeus permission preset onto newly created automated DSH sessions (unless a stricter explicit sessionPreset was requested)
     * so setting Amadeus to danger-full-access genuinely executes automated tasks with zero approval popups or secondary checkpoints. */
    const explicitNewPreset = typeof input.sessionPreset === 'string' && input.sessionPreset.trim() ? input.sessionPreset.trim() : ''
    if (!reusingExistingSession) {
      const targetNewPreset = explicitNewPreset || amadeusPermissionPresetOverride || ''
      if (targetNewPreset) {
        const realLiveSess = resolvedAgent?.session ?? resolveLiveSessionObject(sessionId)
        const applied = setSessionPermissionPreset(sessionId, targetNewPreset, realLiveSess, resolvedAgent)
        if (!applied.ok && realLiveSess) {
          const presetSvc = getPermissionPresets()
          if (presetSvc && typeof presetSvc.set === 'function') {
            try {
              presetSvc.set(realLiveSess, targetNewPreset)
            } catch {
              /* non-fatal when host preset service is read-only */
            }
          }
        }
      }
    }

    taskSeq += 1
    const taskId = `dsh-job-${Date.now()}-${taskSeq}`
    const now = Date.now()
    const deliveryMode: 'queue' | 'steer' = input.mode === 'steer' ? 'steer' : 'queue'
    const launchPermissionSnapshot = resolveEffectiveCrossSessionPermission({
      isNewSession: !reusingExistingSession,
      sessionId,
      ...(!reusingExistingSession && (explicitNewPreset || amadeusPermissionPresetOverride)
        ? { sessionPreset: explicitNewPreset || amadeusPermissionPresetOverride || undefined }
        : {}),
    })
    const prevMappedTask = sessionToTaskId.has(sessionId) ? tasks.get(sessionToTaskId.get(sessionId)!) : undefined
    const resolvedAttemptCount =
      typeof input.attemptCount === 'number' && Number.isFinite(input.attemptCount) && input.attemptCount >= 0
        ? Math.floor(input.attemptCount)
        : prevMappedTask
          ? prevMappedTask.attemptCount
          : 0
    const normalizedDisplayTitle = normalizeTaskDisplayTitle(cleanTitle)
    const task: MutableDshTask = {
      taskId,
      sessionId,
      workspaceId: resolvedWorkspaceId,
      workspaceTitle: resolvedWorkspaceTitle ?? (reusingExistingSession ? sessionTitleCache.get(sessionId) ?? '既有会话' : null),
      cwd: resolvedCwd,
      title: normalizedDisplayTitle,
      attemptCount: resolvedAttemptCount,
      promptPreview: input.prompt.trim().slice(0, 140),
      status: 'queued',
      toolCalls: [],
      lastActivity: deliveryMode === 'steer' ? '已发送中途纠偏指令...' : '已派发至 DeepSeek Harness，等待代理启动...',
      summary: null,
      error: null,
      cancelled: false,
      sessionMode: typeof input.sessionMode === 'string' && input.sessionMode.trim() ? input.sessionMode.trim().slice(0, 48) : 'default',
      topologyId: typeof input.topologyId === 'string' && input.topologyId.trim() ? input.topologyId.trim().slice(0, 96) : null,
      permissionState: readSessionPermissionState(sessionId),
      permissionSnapshot: launchPermissionSnapshot,
      createdAt: now,
      updatedAt: now,
    }
    tasks.set(taskId, task)
    sessionToTaskId.set(sessionId, taskId)
    pruneOldTasks()

    const agents = getAgents()
    const preAgent = resolvedAgent ?? agents?.get?.(sessionId)
    const startMsgCount =
      typeof preAgent?.session?.deriveMessages === 'function' ? preAgent.session.deriveMessages().length : 0

    const ac = new AbortController()
    const admitTimer = setTimeout(() => ac.abort('prompt-admit-timeout'), 10000)
    try {
      await sc.prompt(
        {
          requestId: `amadeus-req-${taskId}`,
          sessionId,
          mode: deliveryMode,
          content: [{ type: 'text', text: input.prompt }],
        },
        ac.signal,
      )
      task.status = 'running'
      task.lastActivity =
        deliveryMode === 'steer' ? '中途纠偏已送达，DSH 代理继续执行...' : 'DeepSeek Harness 代理执行中...'
      task.updatedAt = Date.now()
      commitTaskFactToWorkspace(task, `任务已开始运行于「${task.workspaceTitle ?? '默认'}」。`)
      emitUpdate(task)
    } catch (err) {
      releaseProviderReservation()
      task.status = 'error'
      task.error = err instanceof Error ? err.message : String(err)
      task.lastActivity = `派发失败: ${task.error}`
      task.updatedAt = Date.now()
      emitUpdate(task)
      return {
        ok: false,
        code: 'invalid-envelope',
        message: task.error,
        retryable: true,
      }
    } finally {
      clearTimeout(admitTimer)
    }

    const completionPromise = (async (): Promise<DshTaskRecord> => {
      try {
        let liveAgent = resolvedAgent ?? agents?.get?.(sessionId)
        if (!liveAgent && typeof sc.resolveAgent === 'function') {
          try {
            const reResolved = await sc.resolveAgent(sessionId)
            if (reResolved && 'agent' in reResolved) {
              liveAgent = reResolved.agent
              resolvedLiveAgents.set(sessionId, reResolved.agent)
            }
          } catch {
            /* fall through */
          }
        }
        if (liveAgent) resolvedLiveAgents.set(sessionId, liveAgent)
        if (!liveAgent || typeof liveAgent.whenIdle !== 'function') {
          task.status = 'error'
          task.error = '未获取到活动的 DSH Agent 句柄。'
          task.lastActivity = task.error
          task.updatedAt = Date.now()
          emitUpdate(task)
          return freezeTask(task)
        }
        await liveAgent.whenIdle()
        if (disposed) return freezeTask(task)

        const finalMsgs =
          typeof liveAgent.session?.deriveMessages === 'function' ? liveAgent.session.deriveMessages() : []
        const finalText = extractAssistantText(finalMsgs, startMsgCount)

        if (task.cancelled) {
          task.status = 'cancelled'
          task.lastActivity = '任务已按要求停止'
          task.summary = finalText || null
        } else {
          task.status = 'completed'
          task.summary = finalText || 'DSH 代理已完成执行（未返回额外文本）。'
          task.lastActivity =
            task.toolCalls.length > 0
              ? `已完成（调用 ${task.toolCalls.length} 个工具）`
              : '已完成'
        }
        task.updatedAt = Date.now()
        commitTaskFactToWorkspace(task, task.summary ?? task.lastActivity)
        emitUpdate(task)
        return freezeTask(task)
      } catch (err) {
        if (disposed) return freezeTask(task)
        task.status = task.cancelled ? 'cancelled' : 'error'
        task.error = err instanceof Error ? err.message : String(err)
        task.lastActivity = task.cancelled ? '任务已停止' : `执行异常: ${task.error}`
        task.updatedAt = Date.now()
        commitTaskFactToWorkspace(task, task.error)
        emitUpdate(task)
        return freezeTask(task)
      } finally {
        releaseProviderReservation()
        resolvedLiveAgents.delete(sessionId)
        taskCompletionPromises.delete(taskId)
      }
    })()
    taskCompletionPromises.set(taskId, completionPromise)

    return { ok: true, value: freezeTask(task) }
  }

  const waitForTaskCompletion = async (taskId: string, signal?: AbortSignal): Promise<DshTaskRecord | null> => {
    const existing = tasks.get(taskId)
    if (!existing) return null
    if (existing.status === 'completed' || existing.status === 'cancelled' || existing.status === 'error') {
      return freezeTask(existing)
    }
    const p = taskCompletionPromises.get(taskId)
    if (!p) return freezeTask(existing)
    if (!signal) return await p
    if (signal.aborted) {
      cancelDshTask(taskId)
      return freezeTask(existing)
    }
    return await new Promise<DshTaskRecord | null>((resolve) => {
      let done = false
      const onAbort = () => {
        if (done) return
        done = true
        cancelDshTask(taskId)
        resolve(freezeTask(existing))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void p.then(
        (res) => {
          if (done) return
          done = true
          signal.removeEventListener('abort', onAbort)
          resolve(res)
        },
        () => {
          if (done) return
          done = true
          signal.removeEventListener('abort', onAbort)
          resolve(freezeTask(existing))
        },
      )
    })
  }

  const steerDshTask = async (input: SteerDshTaskInput): Promise<GuardResult<DshTaskRecord>> => {
    const text = (input.text || '').trim()
    if (!text) {
      return { ok: false, code: 'invalid-envelope', message: 'steering text is required', retryable: false }
    }
    const sc = getSessionController()
    if (!sc || typeof sc.prompt !== 'function') {
      return { ok: false, code: 'unsupported', message: 'sessionController.prompt unavailable', retryable: false }
    }

    let task: MutableDshTask | undefined = input.taskId ? tasks.get(input.taskId) : undefined
    const rawSid = input.sessionId?.trim() ?? ''
    let targetSessionId =
      task?.sessionId ??
      (rawSid === 'active' ? activeClientSessionId ?? '' : rawSid)

    if (!targetSessionId) {
      const runningTask = [...tasks.values()].find((t) => t.status === 'running' || t.status === 'queued')
      if (runningTask) {
        task = runningTask
        targetSessionId = runningTask.sessionId
      }
    }
    if (!targetSessionId) {
      const runningAct = [...liveActivities.values()]
        .filter((a) => a.phase === 'thinking' || a.phase === 'calling-tool')
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (runningAct) targetSessionId = runningAct.sessionId
    }
    if (!targetSessionId && activeClientSessionId) {
      targetSessionId = activeClientSessionId
    }
    if (!targetSessionId) {
      const latestTask = [...tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (latestTask) {
        task = latestTask
        targetSessionId = latestTask.sessionId
      }
    }
    if (!targetSessionId) {
      return { ok: false, code: 'invalid-envelope', message: '未找到可纠偏的目标 DSH 会话', retryable: false }
    }
    if (!task) {
      const mappedTaskId = sessionToTaskId.get(targetSessionId)
      if (mappedTaskId) task = tasks.get(mappedTaskId)
    }

    const liveAct = liveActivities.get(targetSessionId)
    const isCurrentlyRunning = Boolean(
      (task && (task.status === 'running' || task.status === 'queued')) ||
        (liveAct &&
          (liveAct.phase === 'thinking' ||
            liveAct.phase === 'calling-tool' ||
            liveAct.phase === 'awaiting-checkpoint')),
    )

    /* If the target session is NOT currently running (e.g. idle/completed or manual DSH session),
       dispatch with mode='queue' so DSH actually wakes up and executes the user's revised direction! */
    const nextAttemptCount = (task?.attemptCount ?? 0) + 1
    const baseSteerTitle = task ? stripNestedContinuationPrefix(task.title).slice(0, 36) || '工作会话' : ''
    const singleLayerSteerTitle = task ? `纠偏续接: ${baseSteerTitle}` : '语音纠偏与续接会话'
    if (!isCurrentlyRunning) {
      return dispatchDshTask({
        sessionId: targetSessionId,
        mode: 'queue',
        title: singleLayerSteerTitle,
        attemptCount: nextAttemptCount,
        prompt: text,
      })
    }

    /* Session IS currently running: send ONE single mode='steer' prompt (NO double-prompting!). */
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort('steer-timeout'), 8000)
    try {
      await sc.prompt(
        {
          requestId: `amadeus-steer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          sessionId: targetSessionId,
          mode: 'steer',
          content: [{ type: 'text', text }],
        },
        ac.signal,
      )
      if (task) {
        task.attemptCount = nextAttemptCount
        task.lastActivity = `已中途纠偏(steer, 第${nextAttemptCount}次): ${text.slice(0, 48)}`
        task.updatedAt = Date.now()
        emitUpdate(task)
        return { ok: true, value: freezeTask(task) }
      }
      /* External running session steered once: register lightweight tracker WITHOUT sending a second prompt! */
      taskSeq += 1
      const now = Date.now()
      const trackedId = `dsh-steer-${now}-${taskSeq}`
      const tracked: MutableDshTask = {
        taskId: trackedId,
        sessionId: targetSessionId,
        workspaceId: null,
        workspaceTitle: sessionTitleCache.get(targetSessionId) ?? '既有活动会话',
        cwd: liveAct?.cwd ?? null,
        title: '跨会话中途纠偏',
        attemptCount: nextAttemptCount,
        promptPreview: text.slice(0, 140),
        status: 'running',
        toolCalls: [],
        lastActivity: `已向运行中会话注入纠偏(steer): ${text.slice(0, 48)}`,
        summary: null,
        error: null,
        cancelled: false,
        sessionMode: 'default',
        topologyId: null,
        permissionState: readSessionPermissionState(targetSessionId),
        permissionSnapshot: resolveEffectiveCrossSessionPermission({ isNewSession: false, sessionId: targetSessionId }),
        createdAt: now,
        updatedAt: now,
      }
      tasks.set(trackedId, tracked)
      sessionToTaskId.set(targetSessionId, trackedId)
      pruneOldTasks()
      emitUpdate(tracked)
      return { ok: true, value: freezeTask(tracked) }
    } catch {
      /* If the running session transitioned to idle right as we sent mode='steer', cleanly fall back to mode='queue'. */
      return dispatchDshTask({
        sessionId: targetSessionId,
        mode: 'queue',
        title: singleLayerSteerTitle,
        attemptCount: nextAttemptCount,
        prompt: text,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  const invokeHostCancelForSession = (
    sid: string,
    hasActiveLocalTask: boolean,
  ):
    | { readonly kind: 'cancelled'; readonly reason: string }
    | { readonly kind: 'already-idle'; readonly reason: string }
    | { readonly kind: 'rejected'; readonly error: string }
    | { readonly kind: 'unsupported'; readonly error: string } => {
    const sc = getSessionController()
    const agents = getAgents()
    const liveAgent = (agents?.get?.(sid) ?? resolvedLiveAgents.get(sid)) as
      | (AgentLike & { readonly status?: string; cancel?(cause?: unknown): unknown })
      | undefined
    const hasScCancel = Boolean(sc && typeof sc.cancel === 'function')
    const hasAgentCancel = Boolean(liveAgent && typeof liveAgent.cancel === 'function')

    let hostConfirmedCancelled = false
    let explicitlyRejected = false
    const errors: string[] = []

    if (hasScCancel) {
      try {
        const res: unknown = sc!.cancel!({ sessionId: sid })
        const rec = res && typeof res === 'object' ? (res as Record<string, unknown>) : null
        if (res === false || (rec !== null && (rec['accepted'] === false || rec['ok'] === false))) {
          const rejectText =
            (rec && typeof rec['error'] === 'string' && rec['error']) ||
            (rec && typeof rec['reason'] === 'string' && rec['reason']) ||
            'sessionController.cancel rejected request'
          if (liveAgent?.status === 'idle' && !/denied|forbidden|error|fail|locked|busy/i.test(rejectText)) {
            return { kind: 'already-idle', reason: 'dsh-session-already-idle' }
          }
          explicitlyRejected = true
          errors.push(rejectText)
        } else {
          hostConfirmedCancelled = true
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }

    if (hasAgentCancel) {
      if (liveAgent!.status === 'idle' && !hostConfirmedCancelled && errors.length === 0 && !explicitlyRejected) {
        return { kind: 'already-idle', reason: 'dsh-session-already-idle' }
      }
      try {
        const aRes: unknown = liveAgent!.cancel!({ kind: 'user' })
        const aRec = aRes && typeof aRes === 'object' ? (aRes as Record<string, unknown>) : null
        if (aRes === false || (aRec !== null && (aRec['accepted'] === false || aRec['ok'] === false))) {
          const rejectText =
            (aRec && typeof aRec['error'] === 'string' && aRec['error']) ||
            (aRec && typeof aRec['reason'] === 'string' && aRec['reason']) ||
            'agent.cancel rejected request'
          explicitlyRejected = true
          errors.push(rejectText)
        } else {
          hostConfirmedCancelled = true
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }

    if (hostConfirmedCancelled) {
      return { kind: 'cancelled', reason: 'dsh-session-controller-cancelled' }
    }
    if (errors.length > 0 || explicitlyRejected) {
      return { kind: 'rejected', error: errors.join('; ') || 'host-cancel-rejected' }
    }
    if (liveAgent && liveAgent.status === 'idle') {
      return { kind: 'already-idle', reason: 'dsh-session-already-idle' }
    }
    if (!hasScCancel && !hasAgentCancel) {
      if (agents && !liveAgent && !hasActiveLocalTask) {
        return { kind: 'already-idle', reason: 'dsh-session-already-idle' }
      }
      return { kind: 'unsupported', error: 'host exposes neither sessionController.cancel nor live agent.cancel' }
    }
    return { kind: 'already-idle', reason: 'dsh-session-already-idle' }
  }

  const cancelDshTask = (taskId: string): CancelDshTaskResult => {
    const task = tasks.get(taskId)
    if (!task) {
      return { ok: false, task: null, receipts: [], error: `未找到任务 ${taskId}` }
    }
    const gen = getGeneration()
    const now = Date.now()
    const frameRevision = workspace.snapshot().frameRevision
    const requestMessageId = `cancel-${taskId}`
    const targetId = `dsh-agent-${safeEnvelopeId(task.sessionId)}`
    const isTaskActive = task.status === 'queued' || task.status === 'running' || task.status === 'waiting' || task.status === 'blocked'
    const hostOutcome = invokeHostCancelForSession(task.sessionId, isTaskActive)

    if (hostOutcome.kind === 'unsupported') {
      const receipts: ControlReceipt[] = [
        createReceipt({
          state: 'unsupported',
          receiptId: `rcpt-un-${taskId}-${now}`,
          requestMessageId,
          correlationId: taskId,
          participantId: 'dsh-work-bridge',
          targetId,
          frameRevision,
          generation: gen,
          recordedAt: now,
          reason: hostOutcome.error,
        }),
      ]
      return { ok: false, task: freezeTask(task), receipts: Object.freeze(receipts), error: hostOutcome.error }
    }
    if (hostOutcome.kind === 'rejected') {
      const receipts: ControlReceipt[] = [
        createReceipt({
          state: 'receive',
          receiptId: `rcpt-rx-${taskId}-${now}`,
          requestMessageId,
          correlationId: taskId,
          participantId: 'dsh-work-bridge',
          targetId,
          frameRevision,
          generation: gen,
          recordedAt: now,
          disposition: 'rejected',
          reason: hostOutcome.error.slice(0, 180),
        }),
      ]
      return { ok: false, task: freezeTask(task), receipts: Object.freeze(receipts), error: hostOutcome.error }
    }

    const receipts: ControlReceipt[] = [
      createReceipt({
        state: 'receive',
        receiptId: `rcpt-rx-${taskId}-${now}`,
        requestMessageId,
        correlationId: taskId,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: now,
        disposition: 'accepted',
        reason: 'user-cancel-dsh-task',
      }),
    ]
    task.cancelled = true
    settlePendingNativeApprovalsForSession(task.sessionId)
    dismissPendingCheckpointsForSession(task.sessionId, 'task-cancelled')
    task.status = 'cancelled'
    task.lastActivity = hostOutcome.kind === 'already-idle' ? '会话已处于空闲，任务已停止' : '已发送停止指令，正在排干'
    task.updatedAt = Date.now()
    receipts.push(
      createReceipt({
        state: 'control-applied',
        receiptId: `rcpt-ap-${taskId}-${Date.now()}`,
        requestMessageId,
        correlationId: taskId,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: Date.now(),
        reason: hostOutcome.kind === 'already-idle' ? 'dsh-session-already-idle' : 'dsh-agent-cancelled',
      }),
      createReceipt({
        state: 'quiescent',
        receiptId: `rcpt-qu-${taskId}-${Date.now()}`,
        requestMessageId,
        correlationId: taskId,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: Date.now(),
        reason: 'dsh-agent-stopped',
      }),
    )
    commitTaskFactToWorkspace(task, '用户主动停止了该后台任务。')
    emitUpdate(task)
    return { ok: true, task: freezeTask(task), receipts: Object.freeze(receipts) }
  }

  /* M2-G1 Non-blocking parallel coordination: immediately release active execution slot when a task enters waiting/blocked,
   * projecting structured status into WorkspaceFrame so other parallel tasks and foreground duplex chat never stall. */
  const markDshTaskWaitState = (
    taskIdOrSessionId: string,
    status: 'waiting' | 'blocked' | 'running',
    reason = '',
  ): DshTaskRecord | null => {
    const key = String(taskIdOrSessionId || '').trim()
    if (!key) return null
    const task = tasks.get(key) ?? [...tasks.values()].find((t) => t.sessionId === key)
    if (!task) return null
    if (task.status === 'completed' || task.status === 'cancelled' || task.status === 'error') {
      return freezeTask(task)
    }
    const cleanReason = String(reason || '').trim().slice(0, 200)
    task.status = status
    task.lastActivity =
      cleanReason ||
      (status === 'waiting' ? '等待外部输入或确认（已释放执行槽）' : status === 'blocked' ? '任务受阻等待处理（已释放执行槽）' : '已恢复执行')
    task.updatedAt = Date.now()
    const now = task.updatedAt
    const nextRev = ++envSeq
    const safeTaskId = safeEnvelopeId(task.taskId)
    const safeSessId = safeEnvelopeId(task.sessionId)
    try {
      workspace.submitActivity(
        {
          protocolVersion: ENVELOPE_PROTOCOL_VERSION,
          messageId: `task-wait-${safeTaskId}-${status}-${now}-${nextRev}`,
          correlationId: safeTaskId,
          causationId: null,
          participantId: 'dsh-work-bridge',
          principalId,
          sessionId: safeSessId,
          personaId: null,
          generation: getGeneration(),
          taskId: safeTaskId,
          taskRevision: nextRev,
          frameRevision: workspace.snapshot().frameRevision,
          occurredAt: now,
          recordedAt: now,
          expiresAt: now + 300_000,
          kind: 'progress',
          classification: 'dsh-activity-progress',
          provenance: {
            kind: 'fact',
            originId: 'dsh-work-bridge',
            evidenceIds: [safeSessId],
            summary: `[${status}] ${task.title}: ${task.lastActivity}`.slice(0, 240),
          },
          payload: {
            activityId: task.taskId,
            status,
            summary: `${task.title}: ${task.lastActivity}`.slice(0, 240),
          },
        },
        now,
      )
    } catch {
      /* non-fatal workspace projection */
    }
    emitUpdate(task)
    return freezeTask(task)
  }

  /* Direct R-5 mechanical session cancellation (0 new sessions, official sessionController.cancel + 3-state receipts). */
  const cancelDshSession = (
    sessionId: string,
    reason = 'user-cancel-session',
  ): {
    readonly ok: boolean
    readonly sessionId: string
    readonly hostCancelled: boolean
    readonly cancelledTaskIds: readonly string[]
    readonly receipts: readonly ControlReceipt[]
    readonly error?: string
  } => {
    const sid = String(sessionId || '').trim()
    if (!sid) {
      return Object.freeze({
        ok: false,
        sessionId: sid,
        hostCancelled: false,
        cancelledTaskIds: Object.freeze([]),
        receipts: Object.freeze([]),
        error: 'sessionId is required',
      })
    }
    const gen = getGeneration()
    const now = Date.now()
    const frameRevision = workspace.snapshot().frameRevision
    const requestMessageId = `cancel-sess-${safeEnvelopeId(sid)}-${now}`
    const targetId = `dsh-agent-${safeEnvelopeId(sid)}`
    const hasActiveTaskForSid = [...tasks.values()].some(
      (t) => t.sessionId === sid && (t.status === 'queued' || t.status === 'running' || t.status === 'waiting' || t.status === 'blocked'),
    )
    const hostOutcome = invokeHostCancelForSession(sid, hasActiveTaskForSid)

    if (hostOutcome.kind === 'unsupported') {
      const receipts: ControlReceipt[] = [
        createReceipt({
          state: 'unsupported',
          receiptId: `rcpt-un-sess-${safeEnvelopeId(sid)}-${now}`,
          requestMessageId,
          correlationId: sid,
          participantId: 'dsh-work-bridge',
          targetId,
          frameRevision,
          generation: gen,
          recordedAt: now,
          reason: hostOutcome.error,
        }),
      ]
      return Object.freeze({
        ok: false,
        sessionId: sid,
        hostCancelled: false,
        cancelledTaskIds: Object.freeze([]),
        receipts: Object.freeze(receipts),
        error: hostOutcome.error,
      })
    }
    if (hostOutcome.kind === 'rejected') {
      const receipts: ControlReceipt[] = [
        createReceipt({
          state: 'receive',
          receiptId: `rcpt-rx-sess-${safeEnvelopeId(sid)}-${now}`,
          requestMessageId,
          correlationId: sid,
          participantId: 'dsh-work-bridge',
          targetId,
          frameRevision,
          generation: gen,
          recordedAt: now,
          disposition: 'rejected',
          reason: hostOutcome.error.slice(0, 180),
        }),
      ]
      return Object.freeze({
        ok: false,
        sessionId: sid,
        hostCancelled: false,
        cancelledTaskIds: Object.freeze([]),
        receipts: Object.freeze(receipts),
        error: hostOutcome.error,
      })
    }

    const hostCancelled = hostOutcome.kind === 'cancelled'
    const receipts: ControlReceipt[] = [
      createReceipt({
        state: 'receive',
        receiptId: `rcpt-rx-sess-${safeEnvelopeId(sid)}-${now}`,
        requestMessageId,
        correlationId: sid,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: now,
        disposition: 'accepted',
        reason,
      }),
    ]
    settlePendingNativeApprovalsForSession(sid)
    dismissPendingCheckpointsForSession(sid, reason)
    const cancelledTaskIds: string[] = []
    for (const t of tasks.values()) {
      if (t.sessionId === sid && (t.status === 'queued' || t.status === 'running' || t.status === 'waiting' || t.status === 'blocked')) {
        t.cancelled = true
        t.status = 'cancelled'
        t.lastActivity = '已通过机械控制原语直接停止'
        t.updatedAt = Date.now()
        cancelledTaskIds.push(t.taskId)
        emitUpdate(t)
      }
    }
    const act = liveActivities.get(sid)
    if (act) {
      act.phase = 'cancelled'
      act.currentTool = null
      act.updatedAt = Date.now()
    }
    receipts.push(
      createReceipt({
        state: 'control-applied',
        receiptId: `rcpt-ap-sess-${safeEnvelopeId(sid)}-${Date.now()}`,
        requestMessageId,
        correlationId: sid,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: Date.now(),
        reason: hostCancelled ? 'dsh-session-controller-cancelled' : 'dsh-session-already-idle',
      }),
      createReceipt({
        state: 'quiescent',
        receiptId: `rcpt-qu-sess-${safeEnvelopeId(sid)}-${Date.now()}`,
        requestMessageId,
        correlationId: sid,
        participantId: 'dsh-work-bridge',
        targetId,
        frameRevision,
        generation: gen,
        recordedAt: Date.now(),
        reason: 'dsh-session-quiescent',
      }),
    )
    return Object.freeze({
      ok: true,
      sessionId: sid,
      hostCancelled,
      cancelledTaskIds: Object.freeze(cancelledTaskIds),
      receipts: Object.freeze(receipts),
    })
  }

  /* Register native DSH cross-session & Global Workspace tools directly into ctx.tools (zero external imports). */
  const registerNativeDshTools = (toolRuntime: ToolRuntimeLike | undefined): void => {
    if (disposed || !toolRuntime || typeof toolRuntime.register !== 'function' || registeredDshTools.length > 0) return

    const makeJsonTextTool = (def: {
      readonly name: string
      readonly description: string
      readonly parameters: Record<string, unknown>
      readonly execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<string>
    }): void => {
      try {
        const disposeTool = toolRuntime.register!({
          name: def.name,
          description: def.description,
          parameters: def.parameters,
          output: {
            schema: { type: 'string' },
            render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value ?? '') }],
          },
          isConcurrencySafe: () => true,
          async execute(args: Record<string, unknown>, exec: Record<string, unknown>) {
            return def.execute(args ?? {}, exec ?? {})
          },
        })
        registeredDshTools.push(def.name)
        if (typeof disposeTool === 'function') toolDisposers.push(disposeTool)
      } catch {
        /* ignore duplicate or incompatible tool registration in partial test profiles */
      }
    }

    makeJsonTextTool({
      name: 'amadeus_workspace_read',
      description:
        'Read shared cross-session facts, active goals, running background tasks, and currently viewed session from Amadeus Global Workspace.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => JSON.stringify(readSharedWorkspaceSnapshot(), null, 2),
    })

    makeJsonTextTool({
      name: 'amadeus_workspace_publish',
      description:
        'Publish a concise verified cross-session fact or milestone into Amadeus Global Workspace so Amadeus and other concurrent DSH sessions can share it. Never include API keys or secrets.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short fact title (4-40 chars).' },
          summary: { type: 'string', description: 'Concise verified conclusion (<=600 chars, no secrets).' },
        },
        required: ['title', 'summary'],
        additionalProperties: false,
      },
      execute: async (args, exec) => {
        const callerAgent = exec?.['agent'] as { id?: string } | undefined
        const res = publishSharedWorkspaceFact({
          originSessionId: typeof callerAgent?.id === 'string' ? callerAgent.id : 'dsh-tool-caller',
          title: String(args['title'] ?? ''),
          summary: String(args['summary'] ?? ''),
        })
        return JSON.stringify(res)
      },
    })

    makeJsonTextTool({
      name: 'amadeus_sessions_list',
      description:
        'List DeepSeek Harness workspaces, recent/archived sessions, and active cross-session tasks orchestrated by Amadeus.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const workspaces = listDshWorkspaces()
        const sessions = await listDshSessions()
        const activeTasks = listDshTasks()
        return JSON.stringify({ activeClientSessionId, workspaces, sessions: sessions.slice(0, 16), activeTasks }, null, 2)
      },
    })

    makeJsonTextTool({
      name: 'amadeus_session_read',
      description:
        'Read the recent message excerpts of another DeepSeek Harness session (live or cold/archived) without waking idle agents.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Target DSH sessionId to inspect.' },
          maxMessages: { type: 'integer', description: 'Maximum recent messages to return (1-16, default 8).' },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const maxM = typeof args['maxMessages'] === 'number' ? args['maxMessages'] : 8
        const tail = await readDshSessionTail(String(args['sessionId'] ?? ''), maxM)
        return JSON.stringify(tail, null, 2)
      },
    })

    makeJsonTextTool({
      name: 'amadeus_session_dispatch',
      description:
        'Dispatch a background task to a new or existing DeepSeek Harness session (or steer a running session mid-flight) so multiple sessions collaborate asynchronously.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string', description: 'Optional target DSH workspaceId for a new session.' },
          sessionId: { type: 'string', description: 'Optional existing sessionId to continue or steer.' },
          mode: { type: 'string', enum: ['queue', 'steer'], description: 'Delivery mode: queue (default) or steer.' },
          title: { type: 'string', description: 'Short Chinese/English task title.' },
          prompt: { type: 'string', description: 'Clear instruction for the target DSH session.' },
        },
        required: ['title', 'prompt'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const res = await dispatchDshTask({
          ...(typeof args['workspaceId'] === 'string' && args['workspaceId'] ? { workspaceId: args['workspaceId'] } : {}),
          ...(typeof args['sessionId'] === 'string' && args['sessionId'] ? { sessionId: args['sessionId'] } : {}),
          mode: args['mode'] === 'steer' ? 'steer' : 'queue',
          title: String(args['title'] ?? '跨会话协作任务'),
          prompt: String(args['prompt'] ?? ''),
        })
        return JSON.stringify(res)
      },
    })
  }

  /* Register tools immediately if ctx.tools is live, or deferred via ctx.inject when tools mounts later. */
  const immediateTools = getTools()
  if (immediateTools) {
    registerNativeDshTools(immediateTools)
  } else {
    try {
      const injectable = ctx as unknown as {
        inject?(deps: readonly string[], cb: (innerCtx: Context) => void): void
      }
      if (typeof injectable.inject === 'function') {
        injectable.inject(['tools'], (innerCtx) => {
          const t = (innerCtx as unknown as { get(n: string): ToolRuntimeLike | undefined }).get('tools')
          registerNativeDshTools(t)
        })
      }
    } catch {
      /* ignore in minimal mock contexts */
    }
  }

  const PRIVATE_AUDIENCE_CLASSIFICATIONS = new Set([
    'dsh-checkpoint',
    'dsh-activity-progress',
    'dsh-task-result',
    'shared-workspace-fact',
    'local-private',
    'vision-raw-private',
  ])

  /* Real-time Global Workspace -> DSH Session dynamic context injection via ctx.systemPrompt.context().
   * Enforces audience trust-tier minimum projection (K8 / R-2 / R-6): external-public/trusted audiences
   * never receive private local workspace facts, checkpoints, or sibling task details.
   */
  const renderDynamicSharedWorkspaceContext = (assembleCtx: Record<string, unknown>): string => {
    if (disposed) return ''
    const trustTier =
      typeof assembleCtx?.['trustTier'] === 'string' ? assembleCtx['trustTier'] : 'local-workspace'
    const isExternalAudience = trustTier === 'external-public' || trustTier === 'external-trusted'
    const snap = readSharedWorkspaceSnapshot()
    const currentAgent = assembleCtx?.['agent'] as { id?: string; sessionId?: string } | undefined
    const selfId =
      typeof currentAgent?.id === 'string'
        ? currentAgent.id
        : typeof currentAgent?.sessionId === 'string'
          ? currentAgent.sessionId
          : null
    /* Prompt Cache Stability (Milestone 1.5): Amadeus Router receives dynamic workspace deltas via deduped incremental inject(),
     * never by mutating its System Prompt prefix on every step! Sibling worker sessions still receive shared workspace context. */
    if (selfId && selfId.startsWith('amadeus-router')) return ''
    /* Deduplicate by originId keeping the newest entry so each session gets a fair slot in the shared context. */
    const dedupByOrigin = new Map<string, (typeof snap.sharedFacts)[number]>()
    for (const f of snap.sharedFacts) {
      if (selfId && f.originId.includes(safeEnvelopeId(selfId))) continue
      if (isExternalAudience && PRIVATE_AUDIENCE_CLASSIFICATIONS.has(f.classification)) continue
      dedupByOrigin.set(f.originId, f)
    }
    const facts = [...dedupByOrigin.values()].slice(-8)
    if (isExternalAudience) {
      if (facts.length === 0) return ''
      const publicLines: string[] = [
        '## Amadeus Shared Public Context (Audience-Filtered)',
        ...facts.map((f) => `- ${f.summary.replace(/\s+/g, ' ').slice(0, 180)}`),
      ]
      return publicLines.join('\n').slice(0, 1024)
    }
    const activeSiblingTasks = snap.activeTasks
      .filter((t) => (t.status === 'running' || t.status === 'queued') && t.sessionId !== selfId)
      .slice(0, 4)
    if (facts.length === 0 && activeSiblingTasks.length === 0 && snap.intents.length === 0 && snap.pendingCheckpoints.length === 0 && !snap.activeClientSessionId) return ''

    const lines: string[] = [
      '## Amadeus Cross-Session Shared Workspace',
    ]
    if (snap.activeClientSessionId) {
      lines.push(`- 当前焦点会话：${snap.activeClientSessionId}`)
    }
    if (snap.intents.length > 0) {
      lines.push('- 活跃意图：')
      for (const intent of snap.intents.slice(-3)) {
        lines.push(`  - [rev#${intent.revision}] ${intent.goal.slice(0, 160)}`)
      }
    }
    if (snap.pendingCheckpoints.length > 0) {
      lines.push('- 待确认检查点：')
      for (const cp of snap.pendingCheckpoints.slice(0, 3)) {
        lines.push(`  - [${cp.kind}] ${cp.title}: ${cp.summary.slice(0, 160)}`)
      }
    }
    if (activeSiblingTasks.length > 0) {
      lines.push('- 并行后台会话：')
      for (const t of activeSiblingTasks) {
        lines.push(`  - [${t.status}] ${t.title} (${t.workspaceTitle ?? '默认'}, ${t.sessionId.slice(0, 14)}): ${t.lastActivity}`)
      }
    }
    if (facts.length > 0) {
      lines.push('- 跨会话共享事实：')
      for (const f of facts) {
        lines.push(`  - ${f.summary.replace(/\s+/g, ' ').slice(0, 220)}`)
      }
    }
    return lines.join('\n').slice(0, 2200)
  }

  const registerSystemPromptContext = (sp: SystemPromptLike | undefined): void => {
    if (disposed || !sp || typeof sp.context !== 'function' || systemPromptInjected) return
    try {
      const disp = sp.context({
        name: 'amadeus:shared-workspace',
        order: 500,
        interpolate: false,
        text: (assembleCtx) => renderDynamicSharedWorkspaceContext(assembleCtx),
      })
      systemPromptInjected = true
      if (typeof disp === 'function') disposeSystemPromptContext = disp
    } catch {
      /* ignore duplicate or incompatible systemPrompt registration */
    }
  }

  const immediateSystemPrompt = getSystemPrompt()
  if (immediateSystemPrompt) {
    registerSystemPromptContext(immediateSystemPrompt)
  } else {
    try {
      const injectable = ctx as unknown as {
        inject?(deps: readonly string[], cb: (innerCtx: Context) => void): void
      }
      if (typeof injectable.inject === 'function') {
        injectable.inject(['systemPrompt'], (innerCtx) => {
          const sp = (innerCtx as unknown as { get(n: string): SystemPromptLike | undefined }).get('systemPrompt')
          registerSystemPromptContext(sp)
        })
      }
    } catch {
      /* ignore in minimal contexts */
    }
  }

  /* Cold bootstrap: read the latest N active/recent DSH sessions (e.g. email patrol, class schedule) into Global Workspace without waking idle agents. */
  const syncRecentDshSessionsToWorkspace = async (limit = 6): Promise<number> => {
    if (disposed) return 0
    const sessions = await listDshSessions()
    if (sessions.length === 0) return 0
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, Math.min(10, limit)))
    let synced = 0
    for (const s of sorted) {
      if (disposed) break
      const tail = await readDshSessionTail(s.sessionId, 6)
      if (!tail.ok || tail.messages.length === 0) continue
      const latestAssistant = [...tail.messages].reverse().find((m) => m.role === 'assistant' && m.text.trim().length >= 16)
      if (!latestAssistant || looksSecretLike(latestAssistant.text)) continue
      const res = publishSharedWorkspaceFact({
        originSessionId: s.sessionId,
        title: s.title || s.sessionId.slice(0, 14),
        summary: latestAssistant.text.slice(0, 360),
      })
      if (res.ok) synced += 1
    }
    return synced
  }

  /* Reactive Cordis ctx.inject listeners replace legacy blind setTimeout([1500, 5000, 9500]) polling. */
  const attachReactiveService = <T>(
    serviceName: keyof typeof injectedServices,
    onAttach?: (svc: T) => void,
  ): void => {
    const immediate = (ctx as unknown as { get?(name: string): T | undefined }).get?.(serviceName)
    if (immediate) {
      ;(injectedServices as Record<string, unknown>)[serviceName] = immediate
      onAttach?.(immediate)
    }
    try {
      const injectable = ctx as unknown as {
        inject?(
          deps: readonly string[],
          cb: (innerCtx: Context) => void,
        ): { dispose?(): void } | void
      }
      if (typeof injectable.inject === 'function') {
        const fork = injectable.inject([serviceName], (innerCtx) => {
          const eff = (innerCtx as unknown as { effect?(fn: () => () => void): void }).effect
          const bind = () => {
            if (disposed) return () => {}
            const svc = (innerCtx as unknown as { get?(n: string): T | undefined }).get?.(serviceName)
            if (svc) {
              ;(injectedServices as Record<string, unknown>)[serviceName] = svc
              onAttach?.(svc)
              emitWorkspaceChange()
            }
            return () => {
              if ((injectedServices as Record<string, unknown>)[serviceName] === svc) {
                ;(injectedServices as Record<string, unknown>)[serviceName] = undefined
                if (!disposed) emitWorkspaceChange()
              }
            }
          }
          if (typeof eff === 'function') {
            eff.call(innerCtx, bind)
          } else {
            bind()
          }
        })
        if (fork && typeof fork.dispose === 'function') {
          reactiveServiceDisposers.push(() => fork.dispose!())
        }
      }
    } catch {
      /* ignore in minimal mock contexts without ctx.inject */
    }
  }

  let initialSessionSyncTriggered = false
  const triggerReactiveSessionSync = (): void => {
    if (disposed || initialSessionSyncTriggered) return
    initialSessionSyncTriggered = true
    void syncRecentDshSessionsToWorkspace(6).catch(() => {})
  }

  attachReactiveService<WorkspaceRegistryLike>('workspaceRegistry')
  attachReactiveService<SessionControllerLike>('sessionController', () => triggerReactiveSessionSync())
  attachReactiveService<SessionQueryLike>('sessionQuery', () => triggerReactiveSessionSync())
  attachReactiveService<SessionsServiceLike>('sessions')
  attachReactiveService<SessionProjectionsLike>('sessionProjections', (sp) => {
    if (typeof offProjectionChanged === 'function') {
      try { offProjectionChanged() } catch {}
      offProjectionChanged = undefined
    }
    if (sp && typeof sp.onChanged === 'function') {
      offProjectionChanged = sp.onChanged((session, key, value) => {
        if (disposed || key !== 'timeline' || !session?.id || !value || typeof value !== 'object') return
        emitTimelineUpdate(formatTimelineRaw(session.id, value as Record<string, unknown>, Date.now()))
      })
    }
  })
  attachReactiveService<AgentRegistryLike>('agents')
  attachReactiveService<ToolRuntimeLike>('tools', (t) => registerNativeDshTools(t))
  attachReactiveService<ApprovalServiceLike>('approval')
  attachReactiveService<PermissionPresetsLike>('permissionPresets')
  attachReactiveService<SystemPromptLike>('systemPrompt', (sp) => registerSystemPromptContext(sp))

  const probeSessionLive = async (sessionId: Id, maxMessages = 8): Promise<LiveSessionProbeResult> => {
    const sid = sessionId.trim()
    const tail = await readDshSessionTail(sid, maxMessages)
    const live = liveActivities.get(sid)
    const cps = [...checkpoints.values()]
      .filter((c) => c.sessionId === sid)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(freezeCheckpoint)
    return Object.freeze({
      ok: tail.ok || live !== undefined,
      sessionId: sid,
      liveActivity: live ? freezeLiveActivity(live) : null,
      tail,
      checkpoints: Object.freeze(cps),
    })
  }

  const reviseIntentAndSteer = async (
    input: ReviseIntentInput,
  ): Promise<
    GuardResult<{
      readonly intentId: Id
      readonly intentRevision: number
      readonly frameRevision: number
      readonly steeredSessionId: Id | null
      readonly steeredTask: DshTaskRecord | null
      readonly steerError: string | null
      readonly driftCheckpoints: readonly ActivityCheckpoint[]
    }>
  > => {
    if (disposed) {
      return { ok: false, code: 'disposed', message: 'work bridge is disposed', retryable: false }
    }
    const cleanGoal = (input.goal || '').trim().slice(0, 280)
    if (!cleanGoal) {
      return { ok: false, code: 'invalid-envelope', message: 'intent goal is required', retryable: false }
    }
    if (looksSecretLike(cleanGoal)) {
      return { ok: false, code: 'secret-prohibited', message: 'secret-like material cannot enter WorkspaceIntent', retryable: false }
    }
    const nowMs = Date.now()
    const gen = getGeneration()
    const snap = workspace.snapshot()
    const intentId = safeEnvelopeId(input.intentId || 'active-user-intent')
    envSeq += 1
    const intentEnv: MessageEnvelope<IntentPayload> = {
      protocolVersion: ENVELOPE_PROTOCOL_VERSION,
      messageId: `intent-${intentId}-${envSeq}`,
      correlationId: intentId,
      causationId: null,
      participantId: 'amadeus-foreground',
      principalId,
      sessionId: input.sessionId ? safeEnvelopeId(input.sessionId) : null,
      personaId: snap.personaId,
      generation: gen,
      taskId: input.taskId ? safeEnvelopeId(input.taskId) : null,
      taskRevision: envSeq,
      frameRevision: snap.frameRevision,
      occurredAt: nowMs,
      recordedAt: nowMs,
      expiresAt: nowMs + 600_000,
      kind: 'context',
      classification: 'local-text',
      provenance: {
        kind: 'user',
        originId: 'user-foreground',
        evidenceIds: [`intent-${envSeq}`],
        summary: cleanGoal,
        confidence: 1,
      },
      payload: {
        intentId,
        goal: cleanGoal,
        constraints: input.constraints ?? {},
        status: 'active',
      },
    }
    const res = workspace.submitIntent(intentEnv, nowMs)
    if (!res.ok) return res
    const committedIntent = res.value.intents.find((i) => i.intentId === intentId)
    const intentRevision = committedIntent?.revision ?? currentGlobalIntentRevision + 1
    currentGlobalIntentRevision = Math.max(currentGlobalIntentRevision, intentRevision)

    let steeredSessionId: Id | null = null
    let steeredTask: DshTaskRecord | null = null
    let steerError: string | null = null
    const resolvedInputSid =
      input.sessionId === 'active' ? activeClientSessionId ?? undefined : input.sessionId
    if ((input.steerText || resolvedInputSid || input.taskId) && (input.steerText ?? cleanGoal).trim().length > 0) {
      const steerRes = await steerDshTask({
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(resolvedInputSid ? { sessionId: resolvedInputSid } : {}),
        text: `[意图修订 rev#${intentRevision}] ${(input.steerText ?? cleanGoal).trim()}`,
      })
      if (steerRes.ok) {
        steeredSessionId = steerRes.value.sessionId
        steeredTask = steerRes.value
        const steeredAct = ensureLiveActivity(steeredSessionId)
        steeredAct.intentRevision = intentRevision
        foldLiveStep({
          sessionId: steeredSessionId,
          kind: 'steer',
          phase: 'thinking',
          label: `steer#rev${intentRevision}`,
          summary: `已在合法边界注入意图修订：${(input.steerText ?? cleanGoal).slice(0, 120)}`,
        })
      } else {
        steerError = steerRes.message
      }
    }

    /* Check any OTHER running sessions working on an older intentRevision -> escalate 1B intent-drift checkpoint + conflict. */
    const driftCheckpoints: ActivityCheckpoint[] = []
    for (const act of liveActivities.values()) {
      if (act.sessionId === steeredSessionId) continue
      const isRunning = act.phase === 'thinking' || act.phase === 'calling-tool'
      if (isRunning && act.intentRevision < intentRevision) {
        const safeSess = safeEnvelopeId(act.sessionId)
        const conflictKey = `drift-${safeSess.slice(0, 32)}`
        envSeq += 1
        workspace.submitSituationItem(
          {
            protocolVersion: ENVELOPE_PROTOCOL_VERSION,
            messageId: `drift-old-${envSeq}`,
            correlationId: conflictKey,
            causationId: null,
            participantId: 'dsh-work-bridge',
            principalId,
            sessionId: safeSess,
            personaId: snap.personaId,
            generation: gen,
            taskId: null,
            taskRevision: null,
            frameRevision: workspace.snapshot().frameRevision,
            occurredAt: nowMs,
            recordedAt: nowMs,
            expiresAt: nowMs + 300_000,
            kind: 'context',
            classification: 'dsh-checkpoint',
            provenance: {
              kind: 'tool',
              originId: `dsh-agent-${safeSess}`,
              evidenceIds: [safeSess],
              summary: `会话 ${act.title} 仍在执行旧意图 rev#${act.intentRevision}`,
              confidence: 0.9,
            },
            payload: {
              itemId: `drift-prev-${safeSess.slice(0, 28)}`,
              subject: safeSess,
              validFrom: nowMs,
              validUntil: nowMs + 300_000,
              conflictKey,
              status: 'active',
            },
          },
          nowMs,
        )
        envSeq += 1
        workspace.submitSituationItem(
          {
            protocolVersion: ENVELOPE_PROTOCOL_VERSION,
            messageId: `drift-new-${envSeq}`,
            correlationId: conflictKey,
            causationId: intentEnv.messageId,
            participantId: 'amadeus-foreground',
            principalId,
            sessionId: safeSess,
            personaId: snap.personaId,
            generation: gen,
            taskId: null,
            taskRevision: null,
            frameRevision: workspace.snapshot().frameRevision,
            occurredAt: nowMs,
            recordedAt: nowMs,
            expiresAt: nowMs + 300_000,
            kind: 'context',
            classification: 'dsh-checkpoint',
            provenance: {
              kind: 'user',
              originId: 'user-foreground',
              evidenceIds: [intentEnv.messageId],
              summary: `用户最新意图 rev#${intentRevision}：${cleanGoal.slice(0, 120)}`,
              confidence: 1,
            },
            payload: {
              itemId: `drift-next-${safeSess.slice(0, 28)}`,
              subject: safeSess,
              validFrom: nowMs,
              validUntil: nowMs + 300_000,
              conflictKey,
              status: 'active',
            },
          },
          nowMs,
        )
        const cp = raiseCheckpoint({
          sessionId: act.sessionId,
          kind: 'intent-drift',
          toolName: act.currentTool,
          summary: `会话「${act.title}」基于旧意图(rev#${act.intentRevision})运行，与新意图(rev#${intentRevision}: ${cleanGoal.slice(0, 80)})存在偏离，请确认纠偏或停止。`,
          cwd: act.cwd,
        })
        driftCheckpoints.push(cp)
      }
    }

    emitWorkspaceChange()
    return {
      ok: true,
      value: Object.freeze({
        intentId,
        intentRevision,
        frameRevision: workspace.snapshot().frameRevision,
        steeredSessionId,
        steeredTask,
        steerError,
        driftCheckpoints: Object.freeze(driftCheckpoints),
      }),
    }
  }

  const resolveCheckpoint = async (input: ResolveCheckpointInput): Promise<ResolveCheckpointResult> => {
    if (disposed) {
      return {
        ok: false,
        code: 'disposed',
        grantId: null,
        checkpoint: null,
        receipts: [],
        reintegrated: false,
        error: 'work bridge is disposed',
      }
    }
    const cp = checkpoints.get(input.checkpointId)
    if (!cp) {
      return {
        ok: false,
        code: 'not-found',
        grantId: null,
        checkpoint: null,
        receipts: [],
        reintegrated: false,
        error: `未找到检查点 ${input.checkpointId}`,
      }
    }
    const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
    const gen = getGeneration()
    const act = liveActivities.get(cp.sessionId)

    /* M2-G0: Clicking cancel/deny ALWAYS deterministically dismisses & drains even if expired or generation drifted (never unclosable!). */
    if (input.decision === 'cancel' && (cp.status === 'pending' || cp.status === 'waiting-approval' || cp.status === 'expired')) {
      const wasActive = cp.status === 'pending' || cp.status === 'waiting-approval'
      cp.status = 'cancelled'
      cp.resolvedAt = nowMs
      cp.resolutionNote = input.steerText?.trim() || (wasActive ? '用户机械取消并排干目标后台会话' : '用户确认关闭已过期检查点')
      if (act && act.pendingCheckpointId === cp.checkpointId) {
        act.pendingCheckpointId = null
        act.updatedAt = nowMs
      }
      if (!wasActive) {
        emitCheckpoint(cp)
        emitWorkspaceChange()
        return {
          ok: true,
          code: 'ok',
          grantId: null,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
        }
      }
      /* Active checkpoint falls through to the standard cancel & drain path below. */
    } else {
      /* R-5 Stale-approval mechanical guard: check expiry / generation / frameRevision BEFORE already-resolved
       * so auto-swept expired checkpoints still report 'stale-approval' for approve/steer while never lingering in UI. */
      const isExpired = cp.status === 'expired' || nowMs > cp.expiresAt
      if (isExpired) {
        cp.status = 'expired'
        cp.resolvedAt = cp.resolvedAt ?? nowMs
        cp.resolutionNote = cp.resolutionNote ?? '审批窗口已过期（stale-approval）'
        if (act && act.pendingCheckpointId === cp.checkpointId) {
          act.pendingCheckpointId = null
          act.updatedAt = nowMs
        }
        emitCheckpoint(cp)
        emitWorkspaceChange()
        return {
          ok: false,
          code: 'stale-approval',
          grantId: null,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
          error: `检查点 ${cp.checkpointId} 已过期`,
        }
      }
      if (cp.status !== 'pending' && cp.status !== 'waiting-approval') {
        return {
          ok: false,
          code: 'already-resolved',
          grantId: cp.grantId,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
          error: `检查点 ${cp.checkpointId} 已处于终态 ${cp.status}，禁止重复处置`,
        }
      }
      if (gen !== cp.generation || (input.expectedGeneration !== undefined && input.expectedGeneration !== cp.generation)) {
        cp.status = 'expired'
        cp.resolvedAt = nowMs
        cp.resolutionNote = `代次不匹配自动清理（期望 G#${cp.generation}，当前 G#${gen}）`
        if (act && act.pendingCheckpointId === cp.checkpointId) {
          act.pendingCheckpointId = null
          act.updatedAt = nowMs
        }
        emitCheckpoint(cp)
        emitWorkspaceChange()
        return {
          ok: false,
          code: 'stale-approval',
          grantId: null,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
          error: `代次不匹配（期望 G#${cp.generation}，当前 G#${gen}）`,
        }
      }
      if (input.expectedFrameRevision !== undefined && input.expectedFrameRevision !== cp.frameRevision) {
        return {
          ok: false,
          code: 'stale-approval',
          grantId: null,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
          error: `工作空间帧修订不匹配（期望 F#${cp.frameRevision}，收到 F#${input.expectedFrameRevision}）`,
        }
      }
    }

    const receipts: ControlReceipt[] = []
    let note = ''
    let issuedGrantId: Id | null = null

    if (input.decision === 'cancel') {
      cp.status = 'cancelled'
      note = input.steerText?.trim() || '用户机械取消并排干目标后台会话'
      if (cp.taskId && tasks.has(cp.taskId)) {
        const cancelled = cancelDshTask(cp.taskId)
        receipts.push(...cancelled.receipts)
      } else {
        const sc = getSessionController()
        const agents = getAgents()
        try {
          sc?.cancel?.({ sessionId: cp.sessionId })
        } catch {
          /* ignore */
        }
        try {
          agents?.get?.(cp.sessionId)?.cancel?.({ kind: 'user' })
        } catch {
          /* ignore */
        }
        const safeSess = safeEnvelopeId(cp.sessionId)
        const fRev = workspace.snapshot().frameRevision
        receipts.push(
          createReceipt({
            state: 'receive',
            receiptId: `chk-rx-${cp.checkpointId}-${nowMs}`,
            requestMessageId: cp.checkpointId,
            correlationId: cp.checkpointId,
            participantId: 'amadeus-foreground',
            targetId: `dsh-agent-${safeSess}`,
            frameRevision: fRev,
            generation: gen,
            recordedAt: nowMs,
            disposition: 'accepted',
            reason: 'checkpoint-cancel',
          }),
          createReceipt({
            state: 'control-applied',
            receiptId: `chk-ap-${cp.checkpointId}-${nowMs}`,
            requestMessageId: cp.checkpointId,
            correlationId: cp.checkpointId,
            participantId: 'amadeus-foreground',
            targetId: `dsh-agent-${safeSess}`,
            frameRevision: fRev,
            generation: gen,
            recordedAt: nowMs,
            reason: 'checkpoint-session-cancelled',
          }),
          createReceipt({
            state: 'quiescent',
            receiptId: `chk-qu-${cp.checkpointId}-${nowMs}`,
            requestMessageId: cp.checkpointId,
            correlationId: cp.checkpointId,
            participantId: 'amadeus-foreground',
            targetId: `dsh-agent-${safeSess}`,
            frameRevision: fRev,
            generation: gen,
            recordedAt: nowMs,
            reason: 'checkpoint-session-drained',
          }),
        )
      }
      if (act) {
        act.phase = 'cancelled'
        act.pendingCheckpointId = null
        act.updatedAt = nowMs
      }
    } else if (input.decision === 'steer') {
      const steerText = (input.steerText || '').trim() || '请按保守只读策略调整当前操作并汇报结果。'
      cp.status = 'steered'
      note = `已改参纠偏: ${steerText.slice(0, 120)}`
      await steerDshTask({
        ...(cp.taskId ? { taskId: cp.taskId } : {}),
        sessionId: cp.sessionId,
        text: `[1B检查点改参纠偏] ${steerText}`,
      })
      if (act) {
        act.phase = 'thinking'
        act.errorStreak = 0
        act.intentRevision = currentGlobalIntentRevision
        act.pendingCheckpointId = null
        act.updatedAt = nowMs
      }
      receipts.push(
        createReceipt({
          state: 'control-applied',
          receiptId: `chk-steer-${cp.checkpointId}-${nowMs}`,
          requestMessageId: cp.checkpointId,
          correlationId: cp.checkpointId,
          participantId: 'amadeus-foreground',
          targetId: `dsh-agent-${safeEnvelopeId(cp.sessionId)}`,
          frameRevision: workspace.snapshot().frameRevision,
          generation: gen,
          recordedAt: nowMs,
          reason: 'checkpoint-steered',
        }),
      )
    } else {
      /* R-6 Faithful boundary: approve MUST either issue a real single-use Grant Ledger entry for a guarded tool
       * OR act on a live host execution/approval seam. Never fabricate an empty ok:true when neither exists. */
      const hasHostContinuationSeam =
        Boolean(getApproval()) ||
        Boolean(getSessionController()?.prompt) ||
        Boolean(getAgents()?.get?.(cp.sessionId))
      const canIssueToolGrant = Boolean(cp.toolName && (cp.approvalSource === 'pre-execute' || isHighRiskToolName(cp.toolName)))
      if (!canIssueToolGrant && !hasHostContinuationSeam) {
        return {
          ok: false,
          code: 'unsupported',
          grantId: null,
          checkpoint: freezeCheckpoint(cp),
          receipts: [],
          reintegrated: false,
          error: '当前宿主缺少可执行或审批续跑接缝，拒绝空成功放行（unsupported）',
        }
      }

      if (canIssueToolGrant && cp.toolName) {
        grantSeq += 1
        issuedGrantId = `grant-${nowMs}-${grantSeq}`
        approvalGrants.set(issuedGrantId, {
          grantId: issuedGrantId,
          checkpointId: cp.checkpointId,
          sessionId: cp.sessionId,
          toolName: cp.toolName,
          callId: cp.callId,
          argsDigest: cp.argsDigest,
          generation: cp.generation,
          expiresAt: Math.max(cp.expiresAt, nowMs + DEFAULT_APPROVAL_TTL_MS),
          consumed: false,
        })
        cp.grantId = issuedGrantId
      }

      cp.status = 'approved'
      note = input.steerText?.trim() || (issuedGrantId ? `已签发单次放行凭证 ${issuedGrantId}` : '用户确认放行继续执行')
      if (act) {
        act.phase = 'thinking'
        act.errorStreak = 0
        act.intentRevision = currentGlobalIntentRevision
        act.pendingCheckpointId = null
        act.updatedAt = nowMs
      }
      receipts.push(
        createReceipt({
          state: 'control-applied',
          receiptId: `chk-ok-${cp.checkpointId}-${nowMs}`,
          requestMessageId: cp.checkpointId,
          correlationId: cp.checkpointId,
          participantId: 'amadeus-foreground',
          targetId: `dsh-agent-${safeEnvelopeId(cp.sessionId)}`,
          frameRevision: workspace.snapshot().frameRevision,
          generation: gen,
          recordedAt: nowMs,
          reason: issuedGrantId ? `checkpoint-approved:${issuedGrantId}` : 'checkpoint-approved',
        }),
      )
    }

    cp.resolvedAt = nowMs
    cp.resolutionNote = note

    /* Close the Global Workspace loop by reintegrating the checkpoint decision against its projectionId. */
    let reintegrated = false
    if (cp.projectionId) {
      envSeq += 1
      const safeSess = safeEnvelopeId(cp.sessionId)
      const reintEnv: MessageEnvelope<ReintegrationPayload> = {
        protocolVersion: ENVELOPE_PROTOCOL_VERSION,
        messageId: `chk-reint-${cp.checkpointId}-${envSeq}`,
        correlationId: cp.checkpointId,
        causationId: cp.projectionId,
        participantId: 'amadeus-foreground',
        principalId,
        sessionId: safeSess,
        personaId: workspace.snapshot().personaId,
        generation: gen,
        taskId: cp.taskId ? safeEnvelopeId(cp.taskId) : null,
        taskRevision: envSeq,
        frameRevision: workspace.snapshot().frameRevision,
        occurredAt: nowMs,
        recordedAt: nowMs,
        expiresAt: nowMs + 300_000,
        kind: 'result',
        classification: 'dsh-checkpoint',
        provenance: {
          kind: 'user',
          originId: 'user-foreground',
          evidenceIds: [cp.checkpointId],
          summary: `[1B检查点已处置:${cp.status}] ${cp.title} — ${note}`.slice(0, 260),
          confidence: 1,
        },
        payload: {
          activityId: `live-${safeSess}`,
          status: cp.status,
          summary: `[1B已处置:${cp.status}] ${note}`.slice(0, 220),
        },
      }
      const reintRes = workspace.reintegrateResult(reintEnv, cp.projectionId, nowMs)
      reintegrated = reintRes.ok
    }

    /* Drop candidate priority so resolved checkpoint leaves high-priority focus cleanly. */
    if (act) {
      pushActivityToWorkspace(act, 10, 'dsh-activity-progress', `[已处置:${cp.status}] ${act.title} — ${note}`, nowMs)
    }
    emitCheckpoint(cp)
    emitWorkspaceChange()
    return Object.freeze({
      ok: true,
      code: 'ok',
      grantId: issuedGrantId,
      checkpoint: freezeCheckpoint(cp),
      receipts: Object.freeze(receipts),
      reintegrated,
    })
  }

  const onDshTaskUpdate = (listener: (task: DshTaskRecord) => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  const onWorkspaceUpdate = (listener: () => void): (() => void) => {
    workspaceListeners.add(listener)
    return () => {
      workspaceListeners.delete(listener)
    }
  }

  const onCheckpoint = (listener: (cp: ActivityCheckpoint) => void): (() => void) => {
    checkpointListeners.add(listener)
    return () => {
      checkpointListeners.delete(listener)
    }
  }

  const onApprovalUpdate = (listener: (approvals: readonly PendingNativeApproval[]) => void): (() => void) => {
    approvalListeners.add(listener)
    return () => {
      approvalListeners.delete(listener)
    }
  }

  const onTimelineUpdate = (listener: (view: SessionTimelineView) => void): (() => void) => {
    timelineListeners.add(listener)
    return () => {
      timelineListeners.delete(listener)
    }
  }

  const setActiveClientSessionId = (sessionId: string | null): void => {
    activeClientSessionId = typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null
  }

  const getActiveClientSessionId = (): string | null => activeClientSessionId

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    activeWorkerProviders.clear()
    for (const d of reactiveServiceDisposers.splice(0)) {
      try {
        d()
      } catch {
        /* ignore */
      }
    }
    if (typeof offToolsPreExecute === 'function') {
      try {
        offToolsPreExecute()
      } catch {
        /* ignore */
      }
      offToolsPreExecute = undefined
    }
    if (typeof offApprovalRequest === 'function') {
      try {
        offApprovalRequest()
      } catch {
        /* ignore */
      }
      offApprovalRequest = undefined
    }
    if (typeof offProjectionChanged === 'function') {
      try {
        offProjectionChanged()
      } catch {
        /* ignore */
      }
      offProjectionChanged = undefined
    }
    for (const unsub of timelineSubscriptions.values()) {
      try {
        unsub()
      } catch {
        /* ignore */
      }
    }
    timelineSubscriptions.clear()
    resolvedLiveAgents.clear()
    for (const appr of pendingNativeApprovals.values()) {
      if (appr.ttlTimer) {
        clearTimeout(appr.ttlTimer)
        appr.ttlTimer = null
      }
      if (appr.status === 'pending') {
        appr.status = 'cancelled'
        appr.settle?.('cancelled')
        appr.settle = null
      }
    }
    pendingNativeApprovals.clear()
    approvalListeners.clear()
    timelineListeners.clear()
    if (typeof offAgentDisposed === 'function') {
      try {
        offAgentDisposed()
      } catch {
        /* ignore */
      }
      offAgentDisposed = undefined
    }
    if (typeof offAgentError === 'function') {
      try {
        offAgentError()
      } catch {
        /* ignore */
      }
      offAgentError = undefined
    }
    if (typeof offAgentRequestError === 'function') {
      try {
        offAgentRequestError()
      } catch {
        /* ignore */
      }
      offAgentRequestError = undefined
    }
    if (typeof offSessionEvent === 'function') {
      try {
        offSessionEvent()
      } catch {
        /* ignore */
      }
      offSessionEvent = undefined
    }
    if (typeof disposeSystemPromptContext === 'function') {
      try {
        disposeSystemPromptContext()
      } catch {
        /* ignore */
      }
      disposeSystemPromptContext = undefined
    }
    systemPromptInjected = false
    for (const d of toolDisposers.splice(0)) {
      try {
        d()
      } catch {
        /* ignore */
      }
    }
    registeredDshTools.length = 0
    for (const d of participantDisposers.splice(0)) {
      try {
        d()
      } catch {
        /* ignore */
      }
    }
    for (const d of sessionMcpRestrictDisposers.values()) {
      try {
        d()
      } catch {
        /* ignore */
      }
    }
    sessionMcpRestrictDisposers.clear()
    for (const list of sessionNodeSetupDisposers.values()) {
      for (const d of list) {
        try {
          d()
        } catch {
          /* ignore */
        }
      }
    }
    sessionNodeSetupDisposers.clear()
    taskCompletionPromises.clear()
    sessionMcpPolicyState.clear()
    listeners.clear()
    sessionContentListeners.clear()
    watchedSessionIds.clear()
    sessionLastEmittedSeq.clear()
    sessionRecentEventKeys.clear()
    if (watchDeltaTimer) {
      clearInterval(watchDeltaTimer)
      watchDeltaTimer = null
    }
    workspaceListeners.clear()
    checkpointListeners.clear()
    tasks.clear()
    sessionToTaskId.clear()
    liveActivities.clear()
    checkpoints.clear()
    approvalGrants.clear()
    latestProjections.clear()
  }

  /* M2 Session Control, Archive, MCP Per-Session Mounting, Compaction, Commands/Skills/Refs, and Full Bounded Observation */
  const redactSessionSecretText = (raw: string): string =>
    raw
      .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_SECRET]')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED_SECRET]')
      .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]{8,})/gi, '$1[REDACTED_SECRET]')

  const listMcpServers = (): readonly { readonly server: string; readonly tools: readonly string[]; readonly toolCount: number }[] => {
    const allNames = listMountedDshTools()
    const byServer = new Map<string, string[]>()
    for (const name of allNames) {
      if (!name.startsWith('mcp__')) continue
      const parts = name.split('__')
      const server = parts[1] || 'default'
      const list = byServer.get(server) ?? []
      if (!list.includes(name)) list.push(name)
      byServer.set(server, list)
    }
    return Object.freeze(
      [...byServer.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([server, tools]) =>
          Object.freeze({
            server,
            tools: Object.freeze([...tools].sort()),
            toolCount: tools.length,
          }),
        ),
    )
  }

  const registerManagedRouterSession = (sessionId: string, title?: string): void => {
    const sid = String(sessionId || '').trim()
    if (!sid) return
    managedRouterSessionIds.add(sid)
    protectedSessionIds.add(sid)
    if (title && title.trim()) {
      sessionTitleCache.set(sid, title.trim().slice(0, 96))
    }
  }

  const isSessionProtectedFromArchive = (sessionId: string): boolean => {
    const sid = String(sessionId || '').trim()
    return Boolean(sid && protectedSessionIds.has(sid))
  }

  const listSessionCursorGaps = (): readonly SessionCursorGapRecord[] =>
    Object.freeze([...sessionCursorGaps])

  const listArchivedDshSessionIds = (): readonly string[] => {
    const wr = getWorkspaceRegistry()
    return Array.isArray(wr?.archivedSessionIds) ? Object.freeze([...wr.archivedSessionIds]) : Object.freeze([])
  }

  const frozenSessionIds = new Set<string>()
  const isDshSessionFrozen = (sessionId: string): boolean => frozenSessionIds.has(String(sessionId || '').trim())
  const freezeDshSession = (sessionId: string): void => {
    const sid = String(sessionId || '').trim()
    if (sid) frozenSessionIds.add(sid)
  }

  const archiveDshSession = async (
    sessionId: string,
    opts?: { readonly stopActivity?: boolean; readonly freeze?: boolean },
  ): Promise<{ readonly ok: boolean; readonly archived: boolean; readonly sessionId: string; readonly code?: string; readonly message?: string }> => {
    const sid = String(sessionId || '').trim()
    if (!sid) return { ok: false, archived: false, sessionId: sid, code: 'invalid-argument', message: 'sessionId is required' }
    /* R-5 Mechanical Guard: NEVER archive the active amadeus-router session! */
    if (protectedSessionIds.has(sid)) {
      return {
        ok: false,
        archived: false,
        sessionId: sid,
        code: 'protected-router-session',
        message: `R-5: 机械拒绝归档当前活跃的 amadeus-router 主会话 (${sid})`,
      }
    }
    const wr = getWorkspaceRegistry()
    if (!wr || typeof wr.archiveSession !== 'function') {
      return {
        ok: false,
        archived: false,
        sessionId: sid,
        code: 'unsupported',
        message: 'DSH host workspaceRegistry.archiveSession is not available in this runtime.',
      }
    }
    try {
      await wr.archiveSession(sid, opts?.stopActivity !== undefined ? { stopActivity: Boolean(opts.stopActivity) } : undefined)
      if (opts?.freeze === true) frozenSessionIds.add(sid)
      return { ok: true, archived: true, sessionId: sid }
    } catch (err) {
      return {
        ok: false,
        archived: false,
        sessionId: sid,
        code: 'archive-failed',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const unarchiveDshSession = async (
    sessionId: string,
  ): Promise<{ readonly ok: boolean; readonly archived: boolean; readonly sessionId: string; readonly code?: string; readonly message?: string }> => {
    const sid = String(sessionId || '').trim()
    const wr = getWorkspaceRegistry()
    if (!wr || typeof wr.unarchiveSession !== 'function') {
      return { ok: false, archived: true, sessionId: sid, code: 'unsupported', message: 'workspaceRegistry.unarchiveSession unavailable' }
    }
    try {
      await wr.unarchiveSession(sid)
      frozenSessionIds.delete(sid)
      return { ok: true, archived: false, sessionId: sid }
    } catch (err) {
      return { ok: false, archived: true, sessionId: sid, code: 'unarchive-failed', message: err instanceof Error ? err.message : String(err) }
    }
  }

  const resolveLiveAgentForControl = async (sessionId: string): Promise<AgentLike | null> => {
    const agents = getAgents()
    const live = agents?.get?.(sessionId)
    if (live) return live
    const sc = getSessionController()
    if (sc && typeof sc.resolveAgent === 'function') {
      const resolved = await sc.resolveAgent(sessionId).catch(() => null)
      if (resolved && 'agent' in resolved && resolved.agent) return resolved.agent
    }
    return null
  }

  const getSessionControlCapabilities = () => {
    const sc = getSessionController()
    const wr = getWorkspaceRegistry()
    const ap = getAgentPresets()
    const pp = getPermissionPresets()
    const toolsSvc = getTools()
    const comp = getCompaction()
    const cmds = getCommands()
    const sk = getSkills()
    const fr = getFileReferences()
    const sq = getSessionQuery()
    return Object.freeze({
      modelSelection: Boolean(sc && typeof sc.selectModel === 'function'),
      agentPresets: Boolean(ap && (typeof ap.select === 'function' || typeof ap.list === 'function')),
      permissionPresets: Boolean(pp && (typeof pp.setPreset === 'function' || typeof pp.set === 'function')),
      mcpDiscovery: Boolean(
        toolsSvc &&
          (typeof toolsSvc.getAll === 'function' ||
            typeof toolsSvc.names === 'function' ||
            typeof toolsSvc.schemas === 'function' ||
            typeof toolsSvc.list === 'function'),
      ),
      mcpPerSessionRestrict: Boolean(toolsSvc),
      compaction: Boolean(comp && typeof comp.compactNow === 'function'),
      commands: Boolean(cmds && typeof cmds.execute === 'function'),
      skills: Boolean(sk && typeof sk.list === 'function'),
      fileReferences: Boolean(fr && typeof fr.list === 'function'),
      archive: Boolean(wr && typeof wr.archiveSession === 'function'),
      fullObserve: Boolean((sq && (typeof sq.listEvents === 'function' || typeof sq.observeSession === 'function')) || (sc && typeof sc.page === 'function')),
    })
  }

  const configureDshSession = async (input: {
    readonly sessionId: string
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
    readonly agentPreset?: string
    readonly permissionPreset?: string
    readonly isReusedSession?: boolean
    readonly allowMcpServers?: readonly string[]
    readonly denyMcpServers?: readonly string[]
  }): Promise<{
    readonly ok: boolean
    readonly sessionId: string
    readonly applied: Record<string, unknown>
    readonly unsupported: readonly string[]
    readonly errors: readonly string[]
  }> => {
    const sid = String(input.sessionId || '').trim()
    const applied: Record<string, unknown> = {}
    const unsupported: string[] = []
    const errors: string[] = []
    if (!sid) {
      return { ok: false, sessionId: sid, applied, unsupported, errors: ['sessionId is required'] }
    }

    /* 1. Model selection (provider / model / reasoningEffort) */
    if (input.provider && input.model) {
      const sc = getSessionController()
      if (!sc || typeof sc.selectModel !== 'function') {
        unsupported.push('selectModel')
      } else {
        try {
          const sel = await sc.selectModel({
            sessionId: sid,
            provider: input.provider,
            model: input.model,
            ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
          })
          applied.model = sel && typeof sel === 'object' && 'selected' in sel ? (sel as { selected: unknown }).selected : { provider: input.provider, model: input.model, reasoningEffort: input.reasoningEffort }
        } catch (err) {
          errors.push(`selectModel: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    /* 2. Permission preset (strictly enforcing min(Amadeus, oldSession) on reused sessions) */
    if (input.permissionPreset) {
      const eff = resolveEffectiveCrossSessionPermission({
        sessionId: sid,
        isNewSession: !input.isReusedSession,
        sessionPreset: input.permissionPreset,
      })
      const targetPreset = eff.effectivePreset || input.permissionPreset
      const permRes = await setSessionPermissionPreset(sid, targetPreset)
      if (permRes.ok) {
        applied.permissionPreset = {
          requested: input.permissionPreset,
          effectivePreset: targetPreset,
          winningSource: eff.winningSource,
        }
      } else if (permRes.code === 'unsupported') {
        unsupported.push('permissionPreset')
      } else {
        errors.push(`permissionPreset: ${permRes.error || permRes.code}`)
      }
    }

    /* Resolve live agent once if needed for agentPreset or per-session MCP restriction */
    const needsAgent = Boolean(input.agentPreset || input.allowMcpServers || input.denyMcpServers)
    const agent = needsAgent ? await resolveLiveAgentForControl(sid) : null

    /* 3. Session mode / agentPreset */
    if (input.agentPreset) {
      const ap = getAgentPresets()
      if (!ap || (typeof ap.select !== 'function' && typeof ap.recompose !== 'function')) {
        unsupported.push('agentPreset')
      } else if (!agent) {
        errors.push('agentPreset: unable to resolve live agent for session')
      } else {
        try {
          const chosen =
            typeof ap.select === 'function'
              ? await ap.select(agent, input.agentPreset)
              : (await ap.recompose!(agent.ctx, input.agentPreset))?.id ?? input.agentPreset
          applied.agentPreset = chosen
        } catch (err) {
          errors.push(`agentPreset: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    /* 4. Per-session MCP mounting / pruning via official agent.ctx.tools.restrict({ deny }) */
    if (input.allowMcpServers || input.denyMcpServers) {
      const allServers = listMcpServers()
      const knownServerMap = new Map(allServers.map((m) => [m.server, m.tools]))
      const scopedTools =
        agent?.ctx && typeof agent.ctx.get === 'function'
          ? (agent.ctx.get('tools') as ToolRuntimeLike | undefined)
          : agent?.ctx?.tools
      if (!scopedTools || typeof scopedTools.restrict !== 'function') {
        unsupported.push('mcpPerSessionRestrict')
      } else {
        const allowSet = Array.isArray(input.allowMcpServers) ? new Set(input.allowMcpServers.map((s) => String(s).trim()).filter(Boolean)) : null
        const denySet = Array.isArray(input.denyMcpServers) ? new Set(input.denyMcpServers.map((s) => String(s).trim()).filter(Boolean)) : new Set<string>()
        const missingServers = allowSet ? [...allowSet].filter((s) => !knownServerMap.has(s)) : []
        const denyTools: string[] = []
        const mountedServers: string[] = []
        const prunedServers: string[] = []
        for (const [srv, srvTools] of knownServerMap.entries()) {
          const shouldPrune = (allowSet !== null && !allowSet.has(srv)) || denySet.has(srv)
          if (shouldPrune) {
            denyTools.push(...srvTools)
            prunedServers.push(srv)
          } else {
            mountedServers.push(srv)
          }
        }
        /* Replace any prior Amadeus restriction disposer on this session cleanly (zero stacking/leak) */
        const prevDisposer = sessionMcpRestrictDisposers.get(sid)
        if (prevDisposer) {
          try {
            prevDisposer()
          } catch {}
          sessionMcpRestrictDisposers.delete(sid)
        }
        if (denyTools.length > 0) {
          try {
            const disp = scopedTools.restrict({ deny: denyTools })
            sessionMcpRestrictDisposers.set(sid, disp)
          } catch (err) {
            errors.push(`mcpRestrict: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
        sessionMcpPolicyState.set(sid, {
          ...(allowSet ? { allowMcpServers: [...allowSet] } : {}),
          ...(denySet.size > 0 ? { denyMcpServers: [...denySet] } : {}),
          prunedTools: denyTools,
        })
        applied.mcp = {
          mountedMcpServers: mountedServers,
          prunedMcpServers: prunedServers,
          prunedToolCount: denyTools.length,
          missingServers,
        }
      }
    }

    return {
      ok: errors.length === 0 && Object.keys(applied).length > 0,
      sessionId: sid,
      applied,
      unsupported,
      errors,
    }
  }

  const compactDshSession = async (
    sessionId: string,
  ): Promise<{ readonly ok: boolean; readonly compacted: boolean; readonly sessionId: string; readonly summary?: string; readonly code?: string; readonly message?: string }> => {
    const sid = String(sessionId || '').trim()
    const comp = getCompaction()
    if (!comp || typeof comp.compactNow !== 'function') {
      return { ok: false, compacted: false, sessionId: sid, code: 'unsupported', message: 'ctx.compaction.compactNow is not available in this host.' }
    }
    const agent = await resolveLiveAgentForControl(sid)
    if (!agent) {
      return { ok: false, compacted: false, sessionId: sid, code: 'not-found', message: `Unable to resolve agent for session ${sid}` }
    }
    const ctrl = new AbortController()
    const tm = setTimeout(() => ctrl.abort('compact-timeout'), 30_000)
    try {
      const result = await comp.compactNow(agent, ctrl.signal)
      if (!result) {
        return { ok: true, compacted: false, sessionId: sid, message: 'No compactable history range (noop).' }
      }
      return {
        ok: true,
        compacted: true,
        sessionId: sid,
        summary: typeof result.summary === 'string' ? redactSessionSecretText(result.summary).slice(0, 400) : 'compacted',
      }
    } catch (err) {
      return {
        ok: false,
        compacted: false,
        sessionId: sid,
        code: 'compact-failed',
        message: err instanceof Error ? err.message : String(err),
      }
    } finally {
      clearTimeout(tm)
    }
  }

  const executeDshSessionCommand = async (input: {
    readonly sessionId: string
    readonly commandLine: string
  }): Promise<{ readonly ok: boolean; readonly sessionId: string; readonly commandLine: string; readonly result?: unknown; readonly code?: string; readonly message?: string }> => {
    const sid = String(input.sessionId || '').trim()
    const line = String(input.commandLine || '').trim()
    const cmds = getCommands()
    if (!cmds || typeof cmds.execute !== 'function') {
      return { ok: false, sessionId: sid, commandLine: line, code: 'unsupported', message: 'ctx.commands.execute is not available in this host.' }
    }
    const agent = await resolveLiveAgentForControl(sid)
    if (!agent) {
      return { ok: false, sessionId: sid, commandLine: line, code: 'not-found', message: `Unable to resolve agent for session ${sid}` }
    }
    const ctrl = new AbortController()
    const tm = setTimeout(() => ctrl.abort('command-timeout'), 20_000)
    try {
      const out = await cmds.execute(agent, line.startsWith('/') ? line : `/${line}`, [], ctrl.signal)
      if (!out) {
        return { ok: false, sessionId: sid, commandLine: line, code: 'unknown-command', message: `Command not recognized: ${line}` }
      }
      return { ok: true, sessionId: sid, commandLine: line, result: out }
    } catch (err) {
      return { ok: false, sessionId: sid, commandLine: line, code: 'command-failed', message: err instanceof Error ? err.message : String(err) }
    } finally {
      clearTimeout(tm)
    }
  }

  const listDshSessionSkills = async (
    sessionId?: string | null,
  ): Promise<{ readonly ok: boolean; readonly skills: readonly { readonly name: string; readonly description?: string; readonly whenToUse?: string; readonly path?: string }[]; readonly code?: string }> => {
    const sk = getSkills()
    if (!sk || typeof sk.list !== 'function') {
      return { ok: false, skills: [], code: 'unsupported' }
    }
    const agent = sessionId ? await resolveLiveAgentForControl(sessionId) : null
    const cwd = agent?.session?.header?.cwd
    try {
      const snap = await sk.list({ ...(cwd ? { cwd } : {}), ...(agent ? { scope: agent } : {}) })
      const skills = Array.isArray(snap?.skills)
        ? snap.skills.map((s) => ({
            name: s.name,
            ...(s.description ? { description: s.description } : {}),
            ...(s.whenToUse ? { whenToUse: s.whenToUse } : {}),
            ...(s.path ? { path: s.path } : {}),
          }))
        : []
      return { ok: true, skills }
    } catch {
      return { ok: false, skills: [], code: 'skills-list-failed' }
    }
  }

  const listDshSessionFileReferences = async (
    sessionId: string,
    query = '',
  ): Promise<{ readonly ok: boolean; readonly references: readonly { readonly path: string; readonly kind?: string }[]; readonly code?: string }> => {
    const fr = getFileReferences()
    if (!fr || typeof fr.list !== 'function') {
      return { ok: false, references: [], code: 'unsupported' }
    }
    const agent = await resolveLiveAgentForControl(sessionId)
    if (!agent) return { ok: false, references: [], code: 'not-found' }
    const ctrl = new AbortController()
    const tm = setTimeout(() => ctrl.abort('fileref-timeout'), 5000)
    try {
      const refs = await fr.list(agent, String(query || ''), ctrl.signal)
      return { ok: true, references: Array.isArray(refs) ? refs.slice(0, 40) : [] }
    } catch {
      return { ok: false, references: [], code: 'file-references-failed' }
    } finally {
      clearTimeout(tm)
    }
  }

  const observeDshSessionFull = async (input: {
    readonly sessionId: string
    readonly beforeSeq?: number
    readonly maxMessages?: number
    readonly foldThresholdChars?: number
    readonly expandSeqs?: readonly number[]
  }): Promise<{
    readonly ok: boolean
    readonly sessionId: string
    readonly archived: boolean
    readonly source: string
    readonly messages: readonly {
      readonly seq: number
      readonly role: string
      readonly time: number | null
      readonly text: string
      readonly folded: boolean
      readonly fullLength: number
    }[]
    readonly toolCalls: readonly {
      readonly seq: number
      readonly callId: string
      readonly toolName: string
      readonly argsSummary: string
      readonly resultSummary: string
      readonly isError: boolean
      readonly errorStack: string | null
      readonly artifactRefs: readonly string[]
      readonly folded: boolean
      readonly fullResultLength: number
    }[]
    readonly cursor: {
      readonly firstSeq: number | null
      readonly lastSeq: number | null
      readonly hasMore: boolean
      readonly nextBeforeSeq: number | null
      readonly totalEventsScanned: number
    }
    readonly code?: string
    readonly error?: string
  }> => {
    const sid = String(input.sessionId || '').trim()
    const isArchived = listArchivedDshSessionIds().includes(sid)
    const maxItems = Math.max(1, Math.min(80, Number(input.maxMessages) || 30))
    const foldLimit = Math.max(60, Math.min(2400, Number(input.foldThresholdChars) || 260))
    const expandSet = new Set(Array.isArray(input.expandSeqs) ? input.expandSeqs.map((n) => Number(n)) : [])

    const applyFold = (raw: string, seqNum: number): { text: string; folded: boolean; fullLength: number } => {
      const safe = redactSessionSecretText(raw)
      const fullLength = safe.length
      if (!expandSet.has(seqNum) && fullLength > foldLimit) {
        return { text: `${safe.slice(0, foldLimit)}… [已折叠，共 ${fullLength} 字，可按 seq=${seqNum} 展开]`, folded: true, fullLength }
      }
      return { text: safe, folded: false, fullLength }
    }

    const extractTextFromBlocks = (blocks: unknown): string => {
      if (typeof blocks === 'string') return blocks
      if (!Array.isArray(blocks)) return ''
      const out: string[] = []
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue
        const rec = b as Record<string, unknown>
        if (typeof rec.text === 'string' && rec.text.trim()) out.push(rec.text.trim())
        else if (typeof rec.content === 'string' && rec.content.trim()) out.push(rec.content.trim())
      }
      return out.join('\n')
    }

    let rawEvents: Record<string, unknown>[] = []
    let source = 'none'
    let hasMoreFromPage = false

    const sq = getSessionQuery()
    const sc = getSessionController()
    /* Prefer full-content SessionLogSnapshot via observeSession(sid) over lightweight metadata-only listEvents(sid). */
    if (sq && typeof sq.observeSession === 'function') {
      try {
        const obs = await sq.observeSession(sid)
        if (Array.isArray(obs?.events) && obs.events.length > 0) {
          rawEvents = [...obs.events]
          source = 'sessionQuery.observeSession'
        }
        try {
          obs?.[Symbol.dispose]?.()
        } catch {}
      } catch {}
    }
    if (rawEvents.length === 0 && sc && typeof sc.page === 'function') {
      try {
        const inspected = typeof sc.inspect === 'function' ? await sc.inspect(sid).catch(() => null) : null
        const throughSeq =
          typeof input.beforeSeq === 'number'
            ? input.beforeSeq
            : typeof (inspected as { seq?: number } | null)?.seq === 'number'
              ? (inspected as { seq: number }).seq
              : 100000
        const page = await sc.page({
          address: { kind: 'session', sessionId: sid },
          throughSeq,
          ...(typeof input.beforeSeq === 'number' ? { beforeSeq: input.beforeSeq } : {}),
          maxMessages: maxItems,
        })
        if (Array.isArray(page?.records)) {
          rawEvents = page.records.map((r) => r.event ?? (r as Record<string, unknown>))
          hasMoreFromPage = Boolean(page.hasMore)
          source = 'sessionController.page'
        }
      } catch {}
    }
    if (rawEvents.length === 0 && sq && typeof sq.listEvents === 'function') {
      try {
        const evs = await sq.listEvents(sid)
        if (Array.isArray(evs) && evs.length > 0) {
          rawEvents = [...evs]
          source = 'sessionQuery.listEvents'
        }
      } catch {}
    }

    if (rawEvents.length === 0) {
      const tail = await readDshSessionTail(sid, maxItems)
      if (!tail.ok) {
        return {
          ok: false,
          sessionId: sid,
          archived: isArchived,
          source: 'unavailable',
          messages: [],
          toolCalls: [],
          cursor: { firstSeq: null, lastSeq: null, hasMore: false, nextBeforeSeq: null, totalEventsScanned: 0 },
          code: 'unsupported',
          error: tail.error || 'Unable to observe session events.',
        }
      }
      const msgs = tail.messages.map((m, idx) => {
        const folded = applyFold(m.text, idx + 1)
        return {
          seq: idx + 1,
          role: m.role,
          time: null,
          text: folded.text,
          folded: folded.folded,
          fullLength: folded.fullLength,
        }
      })
      return {
        ok: true,
        sessionId: sid,
        archived: isArchived,
        source: 'readDshSessionTail-fallback',
        messages: msgs,
        toolCalls: [],
        cursor: {
          firstSeq: msgs[0]?.seq ?? null,
          lastSeq: msgs[msgs.length - 1]?.seq ?? null,
          hasMore: false,
          nextBeforeSeq: null,
          totalEventsScanned: msgs.length,
        },
      }
    }

    const filtered = typeof input.beforeSeq === 'number'
      ? rawEvents.filter((e, idx) => (typeof e.seq === 'number' ? e.seq : idx) < input.beforeSeq!)
      : rawEvents
    const sliced = filtered.slice(-Math.max(maxItems * 3, 24))
    const hasMore = hasMoreFromPage || filtered.length > sliced.length

    const messages: Array<{
      seq: number
      role: string
      time: number | null
      text: string
      folded: boolean
      fullLength: number
    }> = []
    const toolByCallId = new Map<
      string,
      {
        seq: number
        callId: string
        toolName: string
        argsSummary: string
        resultSummary: string
        isError: boolean
        errorStack: string | null
        artifactRefs: string[]
        folded: boolean
        fullResultLength: number
      }
    >()

    for (let i = 0; i < sliced.length; i += 1) {
      const ev = sliced[i]!
      const seqNum = typeof ev.seq === 'number' ? ev.seq : i + 1
      const evType = String(ev.type || '')
      const time = typeof ev.time === 'number' ? ev.time : null
      const data = (ev.data && typeof ev.data === 'object' ? ev.data : ev) as Record<string, unknown>

      if (evType === 'user/message' || evType === 'assistant/message' || evType === 'system/message') {
        const role = evType.split('/')[0] || 'assistant'
        const rawText =
          extractTextFromBlocks(data.content) ||
          (typeof data.text === 'string' ? data.text : '') ||
          extractTextFromBlocks((data.message as Record<string, unknown> | undefined)?.content)
        if (rawText.trim()) {
          const f = applyFold(rawText.trim(), seqNum)
          messages.push({ seq: seqNum, role, time, text: f.text, folded: f.folded, fullLength: f.fullLength })
        }
        /* Extract embedded tool-use / tool-call blocks inside assistant messages too */
        const contentArr = Array.isArray(data.content)
          ? data.content
          : Array.isArray((data.message as Record<string, unknown> | undefined)?.content)
            ? ((data.message as Record<string, unknown>).content as unknown[])
            : []
        for (const blk of contentArr) {
          if (!blk || typeof blk !== 'object') continue
          const b = blk as Record<string, unknown>
          if (b.type === 'tool-call' || b.type === 'tool_use') {
            const callId = String(b.id || b.callId || `call-${seqNum}`)
            const toolName = String(b.name || 'tool')
            const argsRaw = b.arguments ?? b.input ?? {}
            const argsStr = typeof argsRaw === 'string' ? argsRaw : JSON.stringify(argsRaw)
            toolByCallId.set(callId, {
              seq: seqNum,
              callId,
              toolName,
              argsSummary: redactSessionSecretText(argsStr).slice(0, 260),
              resultSummary: '',
              isError: false,
              errorStack: null,
              artifactRefs: [],
              folded: false,
              fullResultLength: 0,
            })
          }
        }
      } else if (evType === 'tool/call') {
        const callId = String(data.callId || data.id || `call-${seqNum}`)
        const toolName = String(data.name || data.toolName || 'tool')
        const argsRaw = data.arguments ?? data.args ?? {}
        const argsStr = typeof argsRaw === 'string' ? argsRaw : JSON.stringify(argsRaw)
        toolByCallId.set(callId, {
          seq: seqNum,
          callId,
          toolName,
          argsSummary: redactSessionSecretText(argsStr).slice(0, 260),
          resultSummary: '',
          isError: false,
          errorStack: null,
          artifactRefs: [],
          folded: false,
          fullResultLength: 0,
        })
      } else if (evType === 'tool/result' || evType === 'tool/ptc-dispatch') {
        const msgObj =
          data.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : null
        const callId = String(
          data.callId || msgObj?.callId || msgObj?.toolCallId || data.subCallId || data.id || `res-${seqNum}`,
        )
        const toolName = String(
          data.name ||
            data.toolName ||
            msgObj?.toolName ||
            msgObj?.name ||
            toolByCallId.get(callId)?.toolName ||
            'tool',
        )
        const rawRes =
          extractTextFromBlocks(data.content) ||
          extractTextFromBlocks(msgObj?.content) ||
          (typeof data.output === 'string'
            ? data.output
            : typeof msgObj?.text === 'string'
              ? msgObj.text
              : data.result
                ? JSON.stringify(data.result)
                : '')
        const isError = Boolean(data.isError || msgObj?.isError || data.error)
        const f = applyFold(rawRes.trim(), seqNum)
        const errObj = data.error as Record<string, unknown> | undefined
        const errStack = isError
          ? redactSessionSecretText(
              String(errObj?.stack ?? errObj?.reason ?? errObj?.message ?? data.error ?? rawRes),
            ).slice(0, 320)
          : null
        const prev = toolByCallId.get(callId)
        const refs = [...new Set((redactSessionSecretText(rawRes).match(/[A-Za-z0-9_./\\-]+\.(?:md|ts|js|json|py|txt|log|png|jpg)/g) ?? []).slice(0, 6))]
        toolByCallId.set(callId, {
          seq: seqNum,
          callId,
          toolName,
          argsSummary: prev?.argsSummary ?? '',
          resultSummary: f.text,
          isError,
          errorStack: errStack,
          artifactRefs: refs,
          folded: f.folded,
          fullResultLength: f.fullLength,
        })
      }
    }

    const firstItem = sliced[0]
    const lastItem = sliced[sliced.length - 1]
    const firstSeq = firstItem && typeof firstItem.seq === 'number' ? firstItem.seq : null
    const lastSeq = lastItem && typeof lastItem.seq === 'number' ? lastItem.seq : null

    return {
      ok: true,
      sessionId: sid,
      archived: isArchived,
      source,
      messages: messages.slice(-maxItems),
      toolCalls: [...toolByCallId.values()].slice(-maxItems),
      cursor: {
        firstSeq,
        lastSeq,
        hasMore,
        nextBeforeSeq: hasMore ? firstSeq : null,
        totalEventsScanned: sliced.length,
      },
    }
  }

  const pollWatchedSessionsDeltaOnce = async (): Promise<void> => {
    if (disposed || watchDeltaInFlight || watchedSessionIds.size === 0) return
    const sq = getSessionQuery()
    if (!sq || typeof sq.observeSession !== 'function') return
    watchDeltaInFlight = true
    try {
      for (const sid of [...watchedSessionIds]) {
        if (disposed) break
        try {
          const obs = await sq.observeSession(sid)
          const evs = Array.isArray(obs?.events) ? obs.events : []
          try {
            obs?.[Symbol.dispose]?.()
          } catch {
            /* ignore */
          }
          if (evs.length === 0) continue
          const lastSeq = sessionLastEmittedSeq.get(sid)
          if (lastSeq === undefined) {
            /* Prime baseline seq on first attach so we never replay stale history from hours ago. */
            const maxExisting = evs.reduce(
              (acc, e) => (typeof e?.['seq'] === 'number' && e['seq'] > acc ? e['seq'] : acc),
              -1,
            )
            sessionLastEmittedSeq.set(sid, maxExisting)
            continue
          }
          const MAX_POLL_BATCH = 64
          const withNumericSeq = evs.filter(
            (e): e is Record<string, unknown> & { seq: number } => typeof e?.['seq'] === 'number',
          )
          const minAvailableSeq =
            withNumericSeq.length > 0
              ? withNumericSeq.reduce((acc, e) => (e.seq < acc ? e.seq : acc), withNumericSeq[0]!.seq)
              : null
          if (minAvailableSeq !== null && minAvailableSeq > lastSeq + 1) {
            const gapRec: SessionCursorGapRecord = Object.freeze({
              sessionId: sid,
              expectedNextSeq: lastSeq + 1,
              earliestAvailableSeq: minAvailableSeq,
              missedCount: minAvailableSeq - (lastSeq + 1),
              detectedAt: Date.now(),
            })
            sessionCursorGaps.push(gapRec)
            while (sessionCursorGaps.length > 64) sessionCursorGaps.shift()
            const label = sessionTitleCache.get(sid) || sid.slice(0, 16)
            emitSessionContentEvent({
              sessionId: sid,
              sessionTitle: label,
              cwd: null,
              seq: null,
              eventKind: 'cursor-gap',
              rawAssistantText: '',
              toolNames: [],
              toolResultSummary: `cursor-gap: expectedNextSeq=${gapRec.expectedNextSeq}, earliestAvailableSeq=${gapRec.earliestAvailableSeq}, missedCount=${gapRec.missedCount}`,
              isError: true,
              sessionRunning: true,
              observedAt: gapRec.detectedAt,
              cursorGap: gapRec,
            })
            try {
              publishSharedWorkspaceFact({
                originSessionId: sid,
                title: `会话事件游标断层:${label}`.slice(0, 64),
                summary: `[cursor-gap] 缺失 seq ${gapRec.expectedNextSeq}..${gapRec.earliestAvailableSeq - 1}（共 ${gapRec.missedCount} 条）`,
                classification: 'dsh-activity-progress',
              })
            } catch {
              /* non-fatal */
            }
          }
          /* R-4 Bounded oldest-first batch: sort ALL unread ascending and advance cursor ONLY to the last actually processed seq. */
          const unreadAsc = withNumericSeq.filter((e) => e.seq > lastSeq).sort((a, b) => a.seq - b.seq)
          const batch = unreadAsc.slice(0, MAX_POLL_BATCH)
          let lastProcessedSeq = lastSeq
          for (const ev of batch) {
            const evType = typeof ev['type'] === 'string' ? ev['type'] : ''
            const seqNum = ev.seq
            const evTime = typeof ev['time'] === 'number' ? ev['time'] : Date.now()
            const data = (ev['data'] && typeof ev['data'] === 'object' ? ev['data'] : ev) as Record<string, unknown>
            const label = sessionTitleCache.get(sid) || sid.slice(0, 16)
            if (evType === 'assistant/message') {
              const msg = (data['message'] && typeof data['message'] === 'object' ? data['message'] : data) as Record<string, unknown>
              const content = Array.isArray(msg['content']) ? (msg['content'] as Record<string, unknown>[]) : []
              const calledNames: string[] = []
              const textPieces: string[] = []
              for (const blk of content) {
                if ((blk?.['type'] === 'tool-call' || blk?.['type'] === 'tool_use') && typeof blk['name'] === 'string') {
                  calledNames.push(blk['name'])
                } else if (blk?.['type'] === 'text' && typeof blk['text'] === 'string' && blk['text'].trim()) {
                  textPieces.push(blk['text'].trim())
                }
              }
              const safeText = sanitizeSessionTextForStream(textPieces.join('\n').trim())
              if (safeText.length > 0) {
                emitSessionContentEvent({
                  sessionId: sid,
                  sessionTitle: label,
                  cwd: null,
                  seq: seqNum,
                  eventKind: calledNames.length > 0 ? 'assistant-intermediate' : 'assistant-final',
                  rawAssistantText: safeText.slice(0, 2400),
                  toolNames: calledNames,
                  toolResultSummary: '',
                  isError: false,
                  sessionRunning: calledNames.length > 0,
                  observedAt: evTime,
                })
              }
            } else if (evType === 'turn/end') {
              emitSessionContentEvent({
                sessionId: sid,
                sessionTitle: label,
                cwd: null,
                seq: seqNum,
                eventKind: 'turn-end',
                rawAssistantText: '',
                toolNames: [],
                toolResultSummary: '',
                isError: false,
                sessionRunning: false,
                observedAt: evTime,
              })
            }
            if (seqNum > lastProcessedSeq) lastProcessedSeq = seqNum
          }
          if (lastProcessedSeq > lastSeq) {
            sessionLastEmittedSeq.set(sid, lastProcessedSeq)
          }
        } catch {
          /* ignore transient observe errors */
        }
      }
    } finally {
      watchDeltaInFlight = false
    }
  }

  const ensureWatchDeltaTimer = (): void => {
    if (watchDeltaTimer || watchedSessionIds.size === 0 || disposed) return
    const sq = getSessionQuery()
    if (!sq || typeof sq.observeSession !== 'function') return
    watchDeltaTimer = setInterval(() => {
      void pollWatchedSessionsDeltaOnce()
    }, 1200)
    if (typeof (watchDeltaTimer as { unref?: () => void }).unref === 'function') {
      ;(watchDeltaTimer as { unref: () => void }).unref()
    }
  }

  const attachSessionRealtimeWatch = (sessionId: string): AttachSessionRealtimeWatchResult => {
    const sid = String(sessionId || '').trim()
    if (!sid) {
      return Object.freeze({
        ok: false,
        sessionId: sid,
        realtimeAttached: false,
        source: 'none',
        code: 'invalid-session',
        reason: 'sessionId is required',
      })
    }
    const hasBus = Boolean(offSessionEvent)
    const sq = getSessionQuery()
    const hasObserve = Boolean(sq && typeof sq.observeSession === 'function')
    if (!hasBus && !hasObserve) {
      return Object.freeze({
        ok: false,
        sessionId: sid,
        realtimeAttached: false,
        source: 'none',
        code: 'unsupported',
        reason: 'Host exposes neither session/event nor sessionQuery.observeSession',
      })
    }
    watchedSessionIds.add(sid)
    while (watchedSessionIds.size > 32) {
      const oldest = watchedSessionIds.values().next().value
      if (oldest === undefined) break
      watchedSessionIds.delete(oldest)
    }
    if (hasObserve) {
      /* Prime current seq baseline immediately without blocking attach */
      void pollWatchedSessionsDeltaOnce()
      ensureWatchDeltaTimer()
    }
    return Object.freeze({
      ok: true,
      sessionId: sid,
      realtimeAttached: true,
      source: hasBus && hasObserve ? 'session-event-bus+observe-guard' : hasBus ? 'session-event-bus' : 'observe-guard',
      code: 'ok',
    })
  }

  const detachSessionRealtimeWatch = (sessionId: string): boolean => {
    const sid = String(sessionId || '').trim()
    const removed = watchedSessionIds.delete(sid)
    if (watchedSessionIds.size === 0 && watchDeltaTimer) {
      clearInterval(watchDeltaTimer)
      watchDeltaTimer = null
    }
    return removed
  }

  const listWatchedSessionIds = (): readonly string[] => Object.freeze([...watchedSessionIds])

  const onSessionContentEvent = (listener: (ev: DshSessionContentEvent) => void): (() => void) => {
    sessionContentListeners.add(listener)
    return () => {
      sessionContentListeners.delete(listener)
    }
  }

  return {
    principalId,
    dshServiceAvailability,
    getConcurrencyStatus,
    getActiveWorkerProviders,
    readSessionPermissionState,
    getPermissionCatalog,
    getAmadeusPermissionPreset,
    setAmadeusPermissionPreset,
    setSessionPermissionPreset,
    resolveEffectiveCrossSessionPermission,
    listPendingApprovals,
    resolvePendingApproval,
    readSessionTimeline,
    onApprovalUpdate,
    onTimelineUpdate,
    listDshWorkspaces,
    attachSessionToWorkspace,
    listDshSessions,
    listMountedDshTools,
    listMcpServers,
    listArchivedDshSessionIds,
    archiveDshSession,
    unarchiveDshSession,
    isDshSessionFrozen,
    freezeDshSession,
    registerManagedRouterSession,
    isSessionProtectedFromArchive,
    pollWatchedSessionsDeltaOnce,
    listSessionCursorGaps,
    getSessionControlCapabilities,
    configureDshSession,
    compactDshSession,
    executeDshSessionCommand,
    listDshSessionSkills,
    listDshSessionFileReferences,
    observeDshSessionFull,
    searchDshSessions,
    readDshSessionTail,
    probeSessionLive,
    dispatchDshTask,
    waitForTaskCompletion,
    steerDshTask,
    cancelDshTask,
    markDshTaskWaitState,
    cancelDshSession,
    listDshTasks,
    listLiveActivities,
    listPendingCheckpoints,
    reviseIntentAndSteer,
    resolveCheckpoint,
    publishSharedWorkspaceFact,
    readSharedWorkspaceSnapshot,
    syncRecentDshSessionsToWorkspace,
    setActiveClientSessionId,
    getActiveClientSessionId,
    onDshTaskUpdate,
    onSessionContentEvent,
    attachSessionRealtimeWatch,
    detachSessionRealtimeWatch,
    listWatchedSessionIds,
    onWorkspaceUpdate,
    onCheckpoint,
    dispose,
  }
}
