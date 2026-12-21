/* Phase C0 (Rv-2): Single-Responsibility GW Expression Authority & 5-Semantics Control Controller.
 *
 * Separates Decide / Generate / Commit and enforces 5 exact control semantics without collapsing
 * into a global isBusy/isMuted boolean:
 *   - mute   : stops expression to a specific audienceRef without stopping GW thinking; unmute never replays stale backlog
 *   - pause  : halts activity progression cleanly without falsely claiming completion
 *   - steer  : updates requirement & increments decisionRevision, invalidating any in-flight stale SpeechIntent before commit
 *   - stop   : terminates activity and drains to real quiescent; late callbacks cannot resurrect
 *   - resume : transitions back to active & requires re-evaluating current valid intent (never replays old backlog)
 */
import type { Id } from './ir.ts'
import type { ControlReceipt } from './envelope.ts'
import { createReceipt } from './envelope.ts'
import type { SpeechIntent } from './workspace.ts'

export type ActivityControlStatus = 'active' | 'paused' | 'draining' | 'stopped'

export interface AudienceMuteState {
  readonly audienceRef: string
  readonly muted: boolean
  readonly reason: string
  readonly mutedAt: number
  readonly decisionRevision: number
}

export interface ActivityControlState {
  readonly scopeId: Id
  readonly status: ActivityControlStatus
  readonly decisionRevision: number
  readonly steerCount: number
  readonly lastInstruction: string | null
  readonly reason: string
  readonly updatedAt: number
}

export type LanguageAuthorityRejectCode =
  | 'missing-speech-intent'
  | 'speech-intent-invalid'
  | 'audience-muted'
  | 'activity-paused'
  | 'activity-stopped'
  | 'decision-superseded'

export interface ControlActionOutcome {
  readonly ok: boolean
  readonly scopeId: string
  readonly status: string
  readonly decisionRevision: number
  readonly receipts: readonly ControlReceipt[]
  readonly replayedBacklogCount?: number
  readonly reevaluateIntentRequired?: boolean
  readonly replayBacklog?: boolean
  readonly reason: string
}

export interface LanguageAuthorityValidation {
  readonly ok: boolean
  readonly code?: LanguageAuthorityRejectCode
  readonly reason?: string
}

export interface LanguageAuthority {
  currentDecisionRevision(): number
  isAudienceMuted(audienceRef: string): boolean
  getAudienceMuteState(audienceRef: string): AudienceMuteState | null
  listMutedAudiences(): readonly AudienceMuteState[]
  getActivityControlState(scopeId: Id): ActivityControlState | null
  listActivityControls(): readonly ActivityControlState[]
  muteAudience(audienceRef: string, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome
  unmuteAudience(audienceRef: string, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome
  pauseActivity(scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome
  steerActivity(
    scopeId: Id,
    opts: { readonly instruction: string; readonly reason?: string; readonly nowMs?: number },
  ): ControlActionOutcome
  stopActivity(
    scopeId: Id,
    opts?: { readonly reason?: string; readonly inFlightCount?: number; readonly nowMs?: number },
  ): ControlActionOutcome
  settleActivityQuiescent(scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome
  resumeActivity(scopeId: Id, opts?: { readonly reason?: string; readonly nowMs?: number }): ControlActionOutcome
  validateBeforeDecision(input: {
    readonly audienceRef: string
    readonly activityScopeId?: Id | null
  }): LanguageAuthorityValidation
  validateForGeneration(intent: SpeechIntent | null | undefined, nowMs?: number): LanguageAuthorityValidation
  validateForCommit(intent: SpeechIntent | null | undefined, nowMs?: number): LanguageAuthorityValidation
  dispose(): void
}

export function createLanguageAuthority(options: {
  readonly getGeneration: () => number
  readonly getFrameRevision: () => number
  readonly now?: () => number
}): LanguageAuthority {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  let decisionRevision = 1
  let rcptSeq = 0
  const mutedAudiences = new Map<string, AudienceMuteState>()
  const audienceRevisionFloor = new Map<string, number>()
  const activityControls = new Map<Id, ActivityControlState>()

  const normAudience = (raw: string): string => String(raw || '').trim().toLowerCase()

  const makeReceipts = (
    targetId: string,
    states: readonly ControlReceipt['state'][],
    reason: string,
    ts: number,
  ): readonly ControlReceipt[] => {
    const reqId = `lang-ctrl-${targetId}-r${decisionRevision}-${ts}`
    return Object.freeze(
      states.map((state) => {
        rcptSeq += 1
        return createReceipt({
          state,
          receiptId: `la-rcpt-${rcptSeq}-${ts}`,
          requestMessageId: reqId,
          correlationId: reqId,
          participantId: 'gw-language-authority',
          targetId,
          frameRevision: options.getFrameRevision(),
          generation: options.getGeneration(),
          recordedAt: ts,
          ...(state === 'receive' ? { disposition: 'accepted' as const } : {}),
          reason,
        })
      }),
    )
  }

  const validateAgainstState = (intent: SpeechIntent | null | undefined, nowMs?: number): LanguageAuthorityValidation => {
    const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now()
    if (!intent || typeof intent !== 'object' || intent.adoptedByGw !== true || !intent.intentId) {
      return Object.freeze({
        ok: false,
        code: 'missing-speech-intent',
        reason: 'Rv-2: Language requires a valid GW-adopted SpeechIntent before generating or committing',
      })
    }
    if (intent.expiresAt <= ts) {
      return Object.freeze({
        ok: false,
        code: 'speech-intent-invalid',
        reason: `SpeechIntent ${intent.intentId} expired`,
      })
    }
    if (typeof intent.generation === 'number' && intent.generation !== options.getGeneration()) {
      return Object.freeze({
        ok: false,
        code: 'speech-intent-invalid',
        reason: `SpeechIntent generation=${intent.generation} does not match current generation=${options.getGeneration()}`,
      })
    }
    const audKey = normAudience(intent.audienceRef || intent.audience)
    const muteRec = mutedAudiences.get(audKey)
    if (muteRec?.muted) {
      return Object.freeze({
        ok: false,
        code: 'audience-muted',
        reason: `audience "${audKey}" is muted (${muteRec.reason})`,
      })
    }
    /* Also check channel prefix mute (e.g. audienceRef="channel:room-1" matches audience="channel:room-1:external-untrusted") */
    for (const [mKey, mState] of mutedAudiences.entries()) {
      if (mState.muted && (audKey === mKey || audKey.startsWith(`${mKey}:`))) {
        return Object.freeze({
          ok: false,
          code: 'audience-muted',
          reason: `audience "${audKey}" matches muted scope "${mKey}" (${mState.reason})`,
        })
      }
    }
    /* CF-1: Unmuting NEVER resurrects invalidated pre-mute SpeechIntents! Check audience revision floor. */
    const intentDecRevForAud = typeof intent.basedOnDecisionRevision === 'number' ? intent.basedOnDecisionRevision : 0
    for (const [fKey, floorRev] of audienceRevisionFloor.entries()) {
      if ((audKey === fKey || audKey.startsWith(`${fKey}:`)) && intentDecRevForAud < floorRev) {
        return Object.freeze({
          ok: false,
          code: 'decision-superseded',
          reason: `SpeechIntent basedOnDecisionRevision=${intentDecRevForAud} invalidated by mute/unmute revision=${floorRev} on "${fKey}"`,
        })
      }
    }
    const scopeId = intent.activityScope?.scopeId || intent.activityScope?.activityId || intent.activityScope?.topologyId || null
    if (scopeId) {
      const ctrl = activityControls.get(scopeId)
      if (ctrl) {
        if (ctrl.status === 'stopped' || ctrl.status === 'draining') {
          return Object.freeze({
            ok: false,
            code: 'activity-stopped',
            reason: `activity "${scopeId}" is ${ctrl.status}; stale output cannot commit`,
          })
        }
        if (ctrl.status === 'paused') {
          return Object.freeze({
            ok: false,
            code: 'activity-paused',
            reason: `activity "${scopeId}" is paused`,
          })
        }
        const intentDecRev = typeof intent.basedOnDecisionRevision === 'number' ? intent.basedOnDecisionRevision : 0
        if (intentDecRev < ctrl.decisionRevision) {
          return Object.freeze({
            ok: false,
            code: 'decision-superseded',
            reason: `SpeechIntent basedOnDecisionRevision=${intentDecRev} superseded by activity decisionRevision=${ctrl.decisionRevision}`,
          })
        }
      }
    }
    return Object.freeze({ ok: true })
  }

  return {
    currentDecisionRevision: () => decisionRevision,

    isAudienceMuted(audienceRef: string): boolean {
      const key = normAudience(audienceRef)
      if (mutedAudiences.get(key)?.muted) return true
      for (const [mKey, mState] of mutedAudiences.entries()) {
        if (mState.muted && (key === mKey || key.startsWith(`${mKey}:`))) return true
      }
      return false
    },

    getAudienceMuteState(audienceRef: string): AudienceMuteState | null {
      return mutedAudiences.get(normAudience(audienceRef)) ?? null
    },

    listMutedAudiences(): readonly AudienceMuteState[] {
      return Object.freeze([...mutedAudiences.values()].filter((m) => m.muted))
    },

    getActivityControlState(scopeId: Id): ActivityControlState | null {
      return activityControls.get(String(scopeId || '').trim()) ?? null
    },

    listActivityControls(): readonly ActivityControlState[] {
      return Object.freeze([...activityControls.values()])
    },

    muteAudience(audienceRef: string, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const key = normAudience(audienceRef)
      const reason = String(opts.reason || 'audience-muted').trim()
      decisionRevision += 1
      audienceRevisionFloor.set(key, decisionRevision)
      mutedAudiences.set(
        key,
        Object.freeze({
          audienceRef: key,
          muted: true,
          reason,
          mutedAt: ts,
          decisionRevision,
        }),
      )
      return Object.freeze({
        ok: true,
        scopeId: key,
        status: 'muted',
        decisionRevision,
        receipts: makeReceipts(key, ['receive', 'control-applied'], reason, ts),
        reason,
      })
    },

    unmuteAudience(audienceRef: string, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const key = normAudience(audienceRef)
      const reason = String(opts.reason || 'audience-unmuted').trim()
      decisionRevision += 1
      audienceRevisionFloor.set(key, decisionRevision)
      mutedAudiences.delete(key)
      return Object.freeze({
        ok: true,
        scopeId: key,
        status: 'unmuted',
        decisionRevision,
        replayedBacklogCount: 0,
        replayBacklog: false,
        receipts: makeReceipts(key, ['receive', 'control-applied'], reason, ts),
        reason,
      })
    },

    pauseActivity(scopeId: Id, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const cleanId = String(scopeId || '').trim()
      const reason = String(opts.reason || 'activity-paused').trim()
      const prev = activityControls.get(cleanId)
      decisionRevision += 1
      activityControls.set(
        cleanId,
        Object.freeze({
          scopeId: cleanId,
          status: 'paused',
          decisionRevision,
          steerCount: prev?.steerCount ?? 0,
          lastInstruction: prev?.lastInstruction ?? null,
          reason,
          updatedAt: ts,
        }),
      )
      return Object.freeze({
        ok: true,
        scopeId: cleanId,
        status: 'paused',
        decisionRevision,
        receipts: makeReceipts(cleanId, ['receive', 'control-applied'], reason, ts),
        reason,
      })
    },

    steerActivity(scopeId: Id, opts): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const cleanId = String(scopeId || '').trim()
      const reason = String(opts.reason || 'activity-steered').trim()
      const instruction = String(opts.instruction || '').trim().slice(0, 400)
      const prev = activityControls.get(cleanId)
      if (prev?.status === 'stopped') {
        return Object.freeze({
          ok: false,
          scopeId: cleanId,
          status: 'stopped',
          decisionRevision,
          receipts: makeReceipts(cleanId, ['receive'], 'cannot-steer-stopped-activity', ts),
          reason: 'cannot-steer-stopped-activity',
        })
      }
      decisionRevision += 1
      activityControls.set(
        cleanId,
        Object.freeze({
          scopeId: cleanId,
          status: 'active',
          decisionRevision,
          steerCount: (prev?.steerCount ?? 0) + 1,
          lastInstruction: instruction,
          reason,
          updatedAt: ts,
        }),
      )
      return Object.freeze({
        ok: true,
        scopeId: cleanId,
        status: 'steered',
        decisionRevision,
        receipts: makeReceipts(cleanId, ['receive', 'control-applied'], reason, ts),
        reason,
      })
    },

    stopActivity(scopeId: Id, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const cleanId = String(scopeId || '').trim()
      const reason = String(opts.reason || 'activity-stopped').trim()
      const inFlight = Math.max(0, Number(opts.inFlightCount) || 0)
      const prev = activityControls.get(cleanId)
      decisionRevision += 1
      const nextStatus: ActivityControlStatus = inFlight === 0 ? 'stopped' : 'draining'
      activityControls.set(
        cleanId,
        Object.freeze({
          scopeId: cleanId,
          status: nextStatus,
          decisionRevision,
          steerCount: prev?.steerCount ?? 0,
          lastInstruction: prev?.lastInstruction ?? null,
          reason,
          updatedAt: ts,
        }),
      )
      const states: ControlReceipt['state'][] =
        inFlight === 0 ? ['receive', 'control-applied', 'quiescent'] : ['receive', 'control-applied']
      return Object.freeze({
        ok: true,
        scopeId: cleanId,
        status: nextStatus,
        decisionRevision,
        receipts: makeReceipts(cleanId, states, reason, ts),
        reason,
      })
    },

    settleActivityQuiescent(scopeId: Id, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const cleanId = String(scopeId || '').trim()
      const reason = String(opts.reason || 'activity-drained-quiescent').trim()
      const prev = activityControls.get(cleanId)
      activityControls.set(
        cleanId,
        Object.freeze({
          scopeId: cleanId,
          status: 'stopped',
          decisionRevision: prev?.decisionRevision ?? decisionRevision,
          steerCount: prev?.steerCount ?? 0,
          lastInstruction: prev?.lastInstruction ?? null,
          reason,
          updatedAt: ts,
        }),
      )
      return Object.freeze({
        ok: true,
        scopeId: cleanId,
        status: 'stopped',
        decisionRevision,
        receipts: makeReceipts(cleanId, ['quiescent'], reason, ts),
        reason,
      })
    },

    resumeActivity(scopeId: Id, opts = {}): ControlActionOutcome {
      const ts = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : now()
      const cleanId = String(scopeId || '').trim()
      const reason = String(opts.reason || 'activity-resumed').trim()
      const prev = activityControls.get(cleanId)
      if (prev?.status === 'stopped') {
        return Object.freeze({
          ok: false,
          scopeId: cleanId,
          status: 'stopped',
          decisionRevision,
          reevaluateIntentRequired: false,
          replayBacklog: false,
          receipts: makeReceipts(cleanId, ['receive'], 'cannot-resume-stopped-activity', ts),
          reason: 'cannot-resume-stopped-activity',
        })
      }
      decisionRevision += 1
      activityControls.set(
        cleanId,
        Object.freeze({
          scopeId: cleanId,
          status: 'active',
          decisionRevision,
          steerCount: prev?.steerCount ?? 0,
          lastInstruction: prev?.lastInstruction ?? null,
          reason,
          updatedAt: ts,
        }),
      )
      return Object.freeze({
        ok: true,
        scopeId: cleanId,
        status: 'active',
        decisionRevision,
        reevaluateIntentRequired: true,
        replayBacklog: false,
        receipts: makeReceipts(cleanId, ['receive', 'control-applied'], reason, ts),
        reason,
      })
    },

    validateBeforeDecision(input): LanguageAuthorityValidation {
      const audKey = normAudience(input.audienceRef)
      for (const [mKey, mState] of mutedAudiences.entries()) {
        if (mState.muted && (audKey === mKey || audKey.startsWith(`${mKey}:`))) {
          return Object.freeze({
            ok: false,
            code: 'audience-muted',
            reason: `audience "${audKey}" is muted (${mState.reason})`,
          })
        }
      }
      if (input.activityScopeId) {
        const ctrl = activityControls.get(String(input.activityScopeId).trim())
        if (ctrl?.status === 'paused') {
          return Object.freeze({
            ok: false,
            code: 'activity-paused',
            reason: `activity "${input.activityScopeId}" is paused`,
          })
        }
        if (ctrl?.status === 'stopped' || ctrl?.status === 'draining') {
          return Object.freeze({
            ok: false,
            code: 'activity-stopped',
            reason: `activity "${input.activityScopeId}" is ${ctrl.status}`,
          })
        }
      }
      return Object.freeze({ ok: true })
    },

    validateForGeneration: validateAgainstState,
    validateForCommit: validateAgainstState,

    dispose(): void {
      mutedAudiences.clear()
      activityControls.clear()
    },
  }
}
