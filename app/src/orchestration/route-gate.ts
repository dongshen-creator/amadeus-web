/* Pure R-5 mechanical safety guard & structural session strategy selector (zero business/persona/domain keyword regexes).
 * Semantic routing & topology decisions belong strictly to ControlPlanePlanner (K6).
 */
import type { Id } from './ir.ts'

export type RouteMode = 'fast-direct' | 'checkpoint-negotiate' | 'hybrid-orchestrated'
export type CheckpointSuggestion = 'approve' | 'steer' | 'cancel' | 'clarify'

export interface PendingCheckpointHint {
  readonly checkpointId: Id
  readonly sessionId: Id
  readonly toolName: string | null
  readonly kind: 'high-risk-tool' | 'error-streak' | 'intent-drift'
  readonly summary: string
}

export interface RouteGateInput {
  readonly text: string
  readonly selectedWorkspaceId?: string | null
  readonly hasActiveTasks?: boolean
  readonly hasActiveClientSession?: boolean
  readonly hasRecentTasks?: boolean
  readonly preferFastDirect?: boolean
  readonly pendingCheckpoints?: readonly PendingCheckpointHint[]
}

export interface RouteDecision {
  readonly mode: RouteMode
  readonly reason: string
  readonly directBypass: boolean
  readonly needsDeliberation: boolean
  readonly steeringHint: boolean
  readonly excludeCapabilities: readonly Id[]
  readonly targetCheckpointId: Id | null
  readonly suggestedDecision: CheckpointSuggestion | null
}

/* ============================================================================
 * Pure Mechanical Safety Gate (R-5)
 * Intercepts ONLY explicit stop controls, pending 1B checkpoint mechanical cancel/approve/steer,
 * and known ASR prompt-echo hallucination noise. Never swallows ordinary utterances via domain regex.
 * ============================================================================ */

export type MechanicalSafetyAction =
  | 'ignore-noise'
  | 'mechanical-stop'
  | 'checkpoint-negotiate'
  | 'pass-to-control-plane'

export interface MechanicalSafetyInput {
  readonly text: string
  readonly explicitStop?: boolean
  readonly pendingCheckpoints?: readonly PendingCheckpointHint[]
}

export interface MechanicalSafetyDecision {
  readonly action: MechanicalSafetyAction
  readonly intercepted: boolean
  readonly shouldInterrupt: boolean
  readonly targetCheckpointId: Id | null
  readonly suggestedDecision: CheckpointSuggestion | null
  readonly reason: string
}

const CHECKPOINT_APPROVE_PATTERN =
  /^(好|好的|行|可以|同意|放行|继续|执行吧|继续吧|确认|批准|没问题|ok\b|okay\b|yes\b|approve\b|proceed\b|go ahead\b)/i
const CHECKPOINT_CANCEL_PATTERN =
  /(停掉|停止|算了|取消|别做|别动|终止|撤回|放弃|中止|\bcancel\b|\bstop\b|\babort\b|\breject\b)|^(停|不要|拒绝|\bno\b|\bdon't\b)/i
const CHECKPOINT_STEER_PATTERN =
  /(改一下|改成|只读|只查|只列|只要|改参|换个|调整|改为|instead|only read)/i

const ASR_HALLUCINATION_PATTERN =
  /(以下是普通话|简体中文日常对话|^词[0-9０-９\s]*以下|^(谢谢观看|感谢观看|感谢收看|请不吝点赞|订阅|字幕由|优优独播剧场|Amara\.org|Subtitles by|Thank you for watching)[。！!.,\s]*$)/i

const EXPLICIT_STOP_ONLY_PATTERN =
  /^[\s，。！？!?,~～…·]*(停|停下|停一下|暂停|别说了|不要说了|先别说|先停|先停一下|打住|等一下|等等|等会|安静|闭嘴|住口|算了|取消|停掉|stop|wait|hold on|pause|quiet|shut up|cancel)[\s，。！？!?,~～…·]*$/i

export function evaluateMechanicalSafetyGate(input: MechanicalSafetyInput): MechanicalSafetyDecision {
  const raw = String(input.text ?? '').trim()
  const cleaned = raw.replace(/[\s，。！？!?,、~～…·\-_—]+/g, '')

  /* R-5: Explicit UI/hardware stop control always wins unconditionally. */
  if (input.explicitStop) {
    return Object.freeze({
      action: 'mechanical-stop',
      intercepted: true,
      shouldInterrupt: true,
      targetCheckpointId: input.pendingCheckpoints?.[0]?.checkpointId ?? null,
      suggestedDecision: input.pendingCheckpoints?.length ? 'cancel' : null,
      reason: 'explicit-mechanical-stop-signal',
    })
  }

  if (!cleaned || ASR_HALLUCINATION_PATTERN.test(raw)) {
    return Object.freeze({
      action: 'ignore-noise',
      intercepted: true,
      shouldInterrupt: false,
      targetCheckpointId: null,
      suggestedDecision: null,
      reason: 'empty-or-asr-hallucination',
    })
  }

  const checkpoints = input.pendingCheckpoints ?? []
  if (checkpoints.length > 0) {
    const latest = checkpoints[0]!
    const hasCancelCue = CHECKPOINT_CANCEL_PATTERN.test(raw)
    const hasSteerCue = CHECKPOINT_STEER_PATTERN.test(raw)
    if (hasCancelCue && !hasSteerCue) {
      return Object.freeze({
        action: 'checkpoint-negotiate',
        intercepted: true,
        shouldInterrupt: true,
        targetCheckpointId: latest.checkpointId,
        suggestedDecision: 'cancel',
        reason: 'pending-checkpoint-cancel',
      })
    }
    if (hasSteerCue) {
      return Object.freeze({
        action: 'checkpoint-negotiate',
        intercepted: true,
        shouldInterrupt: false,
        targetCheckpointId: latest.checkpointId,
        suggestedDecision: 'steer',
        reason: 'pending-checkpoint-steer',
      })
    }
    if (CHECKPOINT_APPROVE_PATTERN.test(raw)) {
      return Object.freeze({
        action: 'checkpoint-negotiate',
        intercepted: true,
        shouldInterrupt: false,
        targetCheckpointId: latest.checkpointId,
        suggestedDecision: 'approve',
        reason: 'pending-checkpoint-approve',
      })
    }
    if (latest.toolName && raw.toLowerCase().includes(latest.toolName.toLowerCase())) {
      return Object.freeze({
        action: 'checkpoint-negotiate',
        intercepted: true,
        shouldInterrupt: false,
        targetCheckpointId: latest.checkpointId,
        suggestedDecision: 'clarify',
        reason: 'pending-checkpoint-reference',
      })
    }
  }

  if (EXPLICIT_STOP_ONLY_PATTERN.test(raw)) {
    return Object.freeze({
      action: 'mechanical-stop',
      intercepted: true,
      shouldInterrupt: true,
      targetCheckpointId: null,
      suggestedDecision: null,
      reason: 'explicit-stop-command',
    })
  }

  return Object.freeze({
    action: 'pass-to-control-plane',
    intercepted: false,
    shouldInterrupt: false,
    targetCheckpointId: null,
    suggestedDecision: null,
    reason: 'no-mechanical-safety-trigger',
  })
}

/**
 * @deprecated Legacy compatibility adapter (K6): stripped of all business/persona keyword regexes.
 * Handles mechanical 1B checkpoint negotiation and explicit preferFastDirect flag; all semantic routing
 * delegates to ControlPlanePlanner so tool calls and operations are never swallowed by regex.
 */
export function evaluateRouteGate(input: RouteGateInput): RouteDecision {
  const safety = evaluateMechanicalSafetyGate({
    text: input.text,
    ...(input.pendingCheckpoints ? { pendingCheckpoints: input.pendingCheckpoints } : {}),
  })

  if (safety.action === 'checkpoint-negotiate') {
    return Object.freeze({
      mode: 'checkpoint-negotiate',
      reason: safety.reason,
      directBypass: false,
      needsDeliberation: false,
      steeringHint: safety.suggestedDecision === 'steer' || safety.suggestedDecision === 'clarify',
      excludeCapabilities: Object.freeze([]),
      targetCheckpointId: safety.targetCheckpointId,
      suggestedDecision: safety.suggestedDecision,
    })
  }

  if (input.preferFastDirect) {
    return Object.freeze({
      mode: 'fast-direct',
      reason: 'explicit-prefer-fast-direct-flag',
      directBypass: true,
      needsDeliberation: false,
      steeringHint: false,
      excludeCapabilities: Object.freeze(['cap.cognition.deliberation']),
      targetCheckpointId: null,
      suggestedDecision: null,
    })
  }

  return Object.freeze({
    mode: 'hybrid-orchestrated',
    reason: 'delegated-to-control-plane',
    directBypass: false,
    needsDeliberation: true,
    steeringHint: false,
    excludeCapabilities: Object.freeze([]),
    targetCheckpointId: null,
    suggestedDecision: null,
  })
}

/* ============================================================================
 * Fast Mechanical Barge-In Gate (Backchannel / ASR Hallucination / Explicit Stop)
 * ============================================================================ */

export type SemanticBargeInAction = 'ignore-backchannel' | 'stop-only' | 'interrupt-and-respond'

export interface SemanticBargeInInput {
  readonly text: string
  readonly isSpeaking: boolean
  readonly isThinking?: boolean
  readonly hasPendingCheckpoints?: boolean
}

export interface SemanticBargeInDecision {
  readonly decision: SemanticBargeInAction
  readonly shouldInterrupt: boolean
  readonly shouldSendTurn: boolean
  readonly reason: string
}

const SINGLE_BACKCHANNEL_CLAUSE =
  /^(嗯+|哦+|噢+|啊+|呃+|额+|对+|对对+|是+|是的|好+|好的|行+|可以|哈哈+|嘿嘿+|嘻嘻+|继续|接着说|你说|请继续|我在听|听着呢|明白|了解|知道了|收到|原来如此|这样啊|ok+|okay|yeah|yep|yes|uh[- ]?huh|mm+|mhm|right|sure|go on|continue)$/i

const isPureBackchannel = (raw: string): boolean => {
  const clauses = raw
    .split(/[\s，。！？!?,、~～…·\-_—]+/)
    .map((c) => c.trim())
    .filter(Boolean)
  return clauses.length > 0 && clauses.length <= 3 && clauses.every((c) => SINGLE_BACKCHANNEL_CLAUSE.test(c))
}

export function evaluateSemanticBargeIn(input: SemanticBargeInInput): SemanticBargeInDecision {
  const raw = String(input.text ?? '').trim()
  const cleaned = raw.replace(/[\s，。！？!?,、~～…·\-_—]+/g, '')

  if (!cleaned || ASR_HALLUCINATION_PATTERN.test(raw)) {
    return Object.freeze({
      decision: 'ignore-backchannel',
      shouldInterrupt: false,
      shouldSendTurn: false,
      reason: 'empty-or-asr-hallucination',
    })
  }

  if (EXPLICIT_STOP_ONLY_PATTERN.test(raw)) {
    return Object.freeze({
      decision: 'stop-only',
      shouldInterrupt: true,
      shouldSendTurn: false,
      reason: 'explicit-stop-command',
    })
  }

  if (input.isSpeaking && !input.hasPendingCheckpoints && isPureBackchannel(raw)) {
    return Object.freeze({
      decision: 'ignore-backchannel',
      shouldInterrupt: false,
      shouldSendTurn: false,
      reason: 'listener-backchannel-preserved',
    })
  }

  if (input.isSpeaking && !input.hasPendingCheckpoints && cleaned.length <= 1 && !/^(停|错|不)$/.test(cleaned)) {
    return Object.freeze({
      decision: 'ignore-backchannel',
      shouldInterrupt: false,
      shouldSendTurn: false,
      reason: 'single-char-ambient-noise',
    })
  }

  return Object.freeze({
    decision: 'interrupt-and-respond',
    shouldInterrupt: Boolean(input.isSpeaking || input.isThinking),
    shouldSendTurn: true,
    reason: 'substantive-user-turn',
  })
}

/* ============================================================================
 * Structural Dialectical Session Reuse vs New Session Selector
 * ============================================================================ */

export type SessionStrategyPolicy = 'dialectical' | 'prefer-reuse' | 'prefer-new'

export interface SessionCandidateInfo {
  readonly sessionId: string
  readonly title: string
  readonly cwd: string | null
  readonly running: boolean
  readonly updatedAt: number
}

export interface SessionStrategyInput {
  readonly userText: string
  readonly selectedWorkspacePath?: string | null
  readonly activeClientSessionId?: string | null
  readonly sessions: readonly SessionCandidateInfo[]
  readonly policy?: SessionStrategyPolicy
  readonly nowMs?: number
}

export interface SessionStrategyDecision {
  readonly strategy: 'reuse-existing' | 'create-new'
  readonly targetSessionId: string | null
  readonly candidateScore: number
  readonly reason: string
}

const FORCE_NEW_SESSION_PATTERN =
  /(新开一个|新建一个|新建会话|开个新会话|单独开一个|另起一个|重新开一个|不要用旧的|独立会话|隔离一下|new session|fresh session)/i

const FORCE_REUSE_SESSION_PATTERN =
  /(刚才那个|当前这个|这个会话|那个会话|接着刚才|继续刚才|在原会话|在刚才的|顺便|补充一下|追问|改一下走向|改方向|纠偏|continue|same session)/i

const extractTopicTokens = (text: string): Set<string> => {
  const stop = new Set([
    '帮我', '一下', '看看', '查一下', '请问', '这个', '那个', '我们', '可以', '什么', '怎么', '现在', '任务', '会话', '工作区',
    'the', 'and', 'for', 'with', 'that', 'this',
  ])
  const tokens = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9_-]{3,}|[\u4e00-\u9fa5]{2,4}/g)) {
    const tok = m[0]!
    if (!stop.has(tok)) tokens.add(tok)
  }
  return tokens
}

export function selectSessionStrategy(input: SessionStrategyInput): SessionStrategyDecision {
  const text = String(input.userText ?? '').trim()
  const policy: SessionStrategyPolicy = input.policy ?? 'dialectical'
  const nowMs = input.nowMs ?? Date.now()
  const sessions = input.sessions ?? []

  if (FORCE_NEW_SESSION_PATTERN.test(text)) {
    return Object.freeze({
      strategy: 'create-new',
      targetSessionId: null,
      candidateScore: 0,
      reason: 'explicit-new-session-request',
    })
  }

  if (policy === 'prefer-new' && !FORCE_REUSE_SESSION_PATTERN.test(text)) {
    return Object.freeze({
      strategy: 'create-new',
      targetSessionId: null,
      candidateScore: 0,
      reason: 'policy-prefer-new',
    })
  }

  if (sessions.length === 0) {
    return Object.freeze({
      strategy: 'create-new',
      targetSessionId: null,
      candidateScore: 0,
      reason: 'no-existing-session-candidates',
    })
  }

  const userTokens = extractTopicTokens(text)
  const hasContinuityCue = FORCE_REUSE_SESSION_PATTERN.test(text)
  const targetCwdNorm = (input.selectedWorkspacePath ?? '').trim().toLowerCase()

  let best: { readonly s: SessionCandidateInfo; readonly score: number; readonly reasons: string[] } | null = null

  for (const s of sessions) {
    let score = 0
    const reasons: string[] = []
    const isActiveClient = Boolean(input.activeClientSessionId && s.sessionId === input.activeClientSessionId)
    if (isActiveClient) {
      score += hasContinuityCue ? 50 : 28
      reasons.push('active-client-session')
    }
    const sCwdNorm = (s.cwd ?? '').trim().toLowerCase()
    const sameWorkspace = Boolean(targetCwdNorm && sCwdNorm && sCwdNorm === targetCwdNorm)
    if (sameWorkspace) {
      score += 22
      reasons.push('same-workspace')
    } else if (targetCwdNorm && sCwdNorm && sCwdNorm !== targetCwdNorm) {
      score -= 25
    }

    const titleLower = (s.title || '').toLowerCase()
    let overlap = 0
    for (const tok of userTokens) {
      if (tok.length >= 2 && titleLower.includes(tok)) overlap += 1
    }
    if (overlap > 0) {
      score += Math.min(45, overlap * 20)
      reasons.push(`topic-overlap(${overlap})`)
    }

    const ageMs = s.updatedAt > 0 ? Math.max(0, nowMs - s.updatedAt) : Number.POSITIVE_INFINITY
    if (ageMs < 2 * 60 * 60 * 1000) {
      score += 12
      reasons.push('recently-active')
    } else if (ageMs > 72 * 60 * 60 * 1000) {
      score -= 10
    }

    if (s.running && !hasContinuityCue && overlap === 0) {
      score -= 55
      reasons.push('busy-unrelated-task')
    }

    if (policy === 'prefer-reuse') score += 15

    if (!best || score > best.score) {
      best = { s, score, reasons }
    }
  }

  const reuseThreshold = hasContinuityCue ? 25 : 42
  if (best && best.score >= reuseThreshold) {
    return Object.freeze({
      strategy: 'reuse-existing',
      targetSessionId: best.s.sessionId,
      candidateScore: best.score,
      reason: `reuse-existing(${best.reasons.join('+')},score=${best.score})`,
    })
  }

  return Object.freeze({
    strategy: 'create-new',
    targetSessionId: null,
    candidateScore: best?.score ?? 0,
    reason: best ? `create-new(bestScore=${best.score}<${reuseThreshold})` : 'create-new(default)',
  })
}
