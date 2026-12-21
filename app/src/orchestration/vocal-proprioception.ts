/* M2-G2 Vocal Proprioception (Played-Cursor Writeback to Global Workspace).
 * Tracks exact played sentences/characters and unplayed tail in real time, updates Global Workspace
 * in place (bounded stable itemId 'vocal-played-cursor'), enforces R-3/R-5 generation monotonicity,
 * and freezes lossless breakpoints on interruption for seamless resume. */
import type { Id } from './ir.ts'
import { ENVELOPE_PROTOCOL_VERSION, type MessageEnvelope } from './envelope.ts'
import type { GlobalWorkspace, SituationItemPayload } from './workspace.ts'

export interface VocalPlaybackCursorInput {
  readonly utteranceId?: string
  readonly generation?: number
  readonly speaking?: boolean
  readonly sentences?: readonly string[]
  readonly fullText?: string
  readonly completedSentences?: readonly string[]
  readonly activeSentenceIndex?: number
  readonly activeSentenceRatio?: number
  readonly playedText?: string
  readonly nowMs?: number
}

export interface VocalInterruptionInput {
  readonly utteranceId?: string
  readonly generation?: number
  readonly reason?: string
  readonly playedText?: string
  readonly completedSentences?: readonly string[]
  readonly activeSentenceIndex?: number
  readonly activeSentenceRatio?: number
  readonly nowMs?: number
}

export interface VocalProprioceptionSnapshot {
  readonly utteranceId: string | null
  readonly generation: number
  readonly speaking: boolean
  readonly totalSentences: number
  readonly completedSentenceCount: number
  readonly playedSentenceIndex: number
  readonly activeSentenceRatio: number
  readonly playedText: string
  readonly playedChars: number
  readonly totalChars: number
  readonly unplayedTail: string
  readonly interrupted: boolean
  readonly interruptReason: string | null
  readonly interruptedAt: number | null
  readonly updatedAt: number
  readonly workspaceFrameRevision: number
}

export interface VocalProprioceptionResult {
  readonly ok: boolean
  readonly code?: 'stale-generation' | 'disposed'
  readonly snapshot: VocalProprioceptionSnapshot
}

export interface VocalProprioceptionController {
  reportPlaybackCursor(input: VocalPlaybackCursorInput): VocalProprioceptionResult
  commitInterruption(input?: VocalInterruptionInput): VocalProprioceptionResult
  getSnapshot(): VocalProprioceptionSnapshot
  reset(): void
  dispose(): void
}

const PARTICIPANT_ID = 'speaker-proprioception'
const SITUATION_ITEM_ID = 'vocal-played-cursor'

const clamp01 = (n: number): number => {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

export function createVocalProprioception(deps: {
  readonly workspace: GlobalWorkspace
  readonly principalId: Id
  readonly getGeneration: () => number
}): VocalProprioceptionController {
  let disposed = false
  let envSeq = 0
  let unregParticipant: (() => void) | null = null

  let utteranceId: string | null = null
  let generation = deps.getGeneration()
  let speaking = false
  let sentences: string[] = []
  let fullText = ''
  let completedSentences: string[] = []
  let activeSentenceIndex = -1
  let activeSentenceRatio = 0
  let playedText = ''
  let interrupted = false
  let interruptReason: string | null = null
  let interruptedAt: number | null = null
  let updatedAt = Date.now()
  let workspaceFrameRevision = deps.workspace.snapshot().frameRevision

  const ensureParticipant = (): void => {
    if (unregParticipant || disposed) return
    try {
      const unreg = deps.workspace.registerParticipant({
        participantId: PARTICIPANT_ID,
        principalId: deps.principalId,
        supportedOps: ['context', 'stop'],
        allowedClassifications: ['speech-output', 'local-private'],
        audienceScopes: ['local-audio', 'local-private'],
        maxPending: 8,
        maxPayloadBytes: 8192,
      })
      unregParticipant = typeof unreg === 'function' ? unreg : () => {}
    } catch {
      /* ignore duplicate or minimal workspace */
    }
  }

  const computePlayedAndTail = (override?: {
    readonly playedText?: string
    readonly completedSentences?: readonly string[]
    readonly activeSentenceIndex?: number
    readonly activeSentenceRatio?: number
  }): { readonly played: string; readonly tail: string; readonly sentenceIdx: number } => {
    const comp = Array.isArray(override?.completedSentences)
      ? override.completedSentences.map((s) => String(s || '').trim()).filter(Boolean)
      : completedSentences
    const idx =
      typeof override?.activeSentenceIndex === 'number' && Number.isInteger(override.activeSentenceIndex)
        ? override.activeSentenceIndex
        : activeSentenceIndex
    const ratio =
      typeof override?.activeSentenceRatio === 'number'
        ? clamp01(override.activeSentenceRatio)
        : activeSentenceRatio

    let computed = ''
    if (typeof override?.playedText === 'string' && override.playedText.trim().length > 0) {
      computed = override.playedText.trim()
    } else if (playedText.length > 0 && comp.length === 0 && idx < 0) {
      computed = playedText
    } else {
      const parts: string[] = [...comp]
      if (idx >= 0 && idx < sentences.length && ratio > 0) {
        const activeSentence = sentences[idx] ?? ''
        if (activeSentence && !parts.includes(activeSentence)) {
          const sliceLen = Math.max(1, Math.round(activeSentence.length * ratio))
          const partial = activeSentence.slice(0, sliceLen).trim()
          if (partial) parts.push(partial)
        }
      }
      computed = parts.join('').trim()
    }

    const total = fullText || sentences.join('')
    let tail = ''
    if (total.length > 0) {
      if (computed.length === 0) {
        tail = total
      } else if (total.startsWith(computed)) {
        tail = total.slice(computed.length)
      } else {
        const pos = total.indexOf(computed)
        tail = pos >= 0 ? total.slice(pos + computed.length) : total.slice(Math.min(total.length, computed.length))
      }
    }
    const effectiveIdx = idx >= 0 ? idx : Math.max(0, comp.length - 1)
    return { played: computed, tail: tail.trim(), sentenceIdx: effectiveIdx }
  }

  const buildSnapshot = (): VocalProprioceptionSnapshot => {
    const { played, tail, sentenceIdx } = computePlayedAndTail()
    const total = fullText || sentences.join('')
    return Object.freeze({
      utteranceId,
      generation,
      speaking,
      totalSentences: sentences.length,
      completedSentenceCount: completedSentences.length,
      playedSentenceIndex: sentences.length > 0 || completedSentences.length > 0 ? sentenceIdx : -1,
      activeSentenceRatio,
      playedText: played.slice(0, 1200),
      playedChars: played.length,
      totalChars: total.length,
      unplayedTail: tail.slice(0, 1200),
      interrupted,
      interruptReason,
      interruptedAt,
      updatedAt,
      workspaceFrameRevision,
    })
  }

  const syncToWorkspace = (snap: VocalProprioceptionSnapshot, nowMs: number): void => {
    if (disposed) return
    ensureParticipant()
    envSeq += 1
    const ws = deps.workspace.snapshot()
    const summaryText = snap.interrupted
      ? `[已打断] 已播 ${snap.playedChars}/${snap.totalChars} 字（句#${snap.playedSentenceIndex}）：「${snap.playedText.slice(-80)}」；未播：「${snap.unplayedTail.slice(0, 80)}」`
      : snap.speaking
        ? `[播报中] 已播 ${snap.playedChars}/${snap.totalChars} 字（句#${snap.playedSentenceIndex}）：「${snap.playedText.slice(-80)}」`
        : `[已播完] 共 ${snap.playedChars}/${snap.totalChars} 字`

    const env: MessageEnvelope<SituationItemPayload> = {
      protocolVersion: ENVELOPE_PROTOCOL_VERSION,
      messageId: `vocal-cur-${envSeq}-${nowMs}`,
      correlationId: snap.utteranceId ?? `vocal-${snap.generation}`,
      causationId: null,
      participantId: PARTICIPANT_ID,
      principalId: deps.principalId,
      sessionId: null,
      personaId: ws.personaId,
      generation: Math.max(deps.getGeneration(), snap.generation),
      taskId: null,
      taskRevision: null,
      frameRevision: ws.frameRevision,
      occurredAt: nowMs,
      recordedAt: nowMs,
      expiresAt: nowMs + 120_000,
      kind: 'progress',
      classification: 'speech-output',
      provenance: {
        kind: 'fact',
        originId: PARTICIPANT_ID,
        evidenceIds: [],
        summary: summaryText.slice(0, 260),
        confidence: 1,
      },
      payload: {
        itemId: SITUATION_ITEM_ID,
        subject: PARTICIPANT_ID,
        validFrom: nowMs,
        validUntil: nowMs + 120_000,
        status: snap.speaking || snap.interrupted ? 'active' : 'revised',
      },
    }
    const res = deps.workspace.submitSituationItem(env, nowMs)
    if (res.ok) {
      workspaceFrameRevision = deps.workspace.snapshot().frameRevision
    }
  }

  const reportPlaybackCursor = (input: VocalPlaybackCursorInput): VocalProprioceptionResult => {
    const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
    if (disposed) {
      return Object.freeze({ ok: false, code: 'disposed', snapshot: buildSnapshot() })
    }
    const currentGen = deps.getGeneration()
    const targetGen = typeof input.generation === 'number' && Number.isFinite(input.generation) ? input.generation : currentGen
    if (targetGen < currentGen) {
      return Object.freeze({ ok: false, code: 'stale-generation', snapshot: buildSnapshot() })
    }
    const nextUttId = typeof input.utteranceId === 'string' && input.utteranceId.trim() ? input.utteranceId.trim() : utteranceId
    if (nextUttId !== utteranceId || targetGen > generation) {
      /* Reset per-utterance cursor accumulators when switching to a newer utterance. */
      utteranceId = nextUttId
      generation = targetGen
      sentences = []
      fullText = ''
      completedSentences = []
      activeSentenceIndex = -1
      activeSentenceRatio = 0
      playedText = ''
      interrupted = false
      interruptReason = null
      interruptedAt = null
    }
    if (typeof input.speaking === 'boolean') speaking = input.speaking
    if (Array.isArray(input.sentences) && input.sentences.length > 0) {
      sentences = input.sentences.map((s) => String(s || '').trim()).filter(Boolean)
      if (!fullText) fullText = sentences.join('')
    }
    if (typeof input.fullText === 'string' && input.fullText.trim().length > fullText.length) {
      fullText = input.fullText.trim()
    }
    if (Array.isArray(input.completedSentences)) {
      completedSentences = input.completedSentences.map((s) => String(s || '').trim()).filter(Boolean)
    }
    if (typeof input.activeSentenceIndex === 'number' && Number.isInteger(input.activeSentenceIndex)) {
      activeSentenceIndex = input.activeSentenceIndex
    }
    if (typeof input.activeSentenceRatio === 'number') {
      activeSentenceRatio = clamp01(input.activeSentenceRatio)
    }
    if (typeof input.playedText === 'string' && input.playedText.trim().length > 0) {
      playedText = input.playedText.trim()
    } else {
      playedText = computePlayedAndTail().played
    }
    updatedAt = nowMs
    const snap = buildSnapshot()
    syncToWorkspace(snap, nowMs)
    return Object.freeze({ ok: true, snapshot: buildSnapshot() })
  }

  const commitInterruption = (input: VocalInterruptionInput = {}): VocalProprioceptionResult => {
    const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
    if (disposed) {
      return Object.freeze({ ok: false, code: 'disposed', snapshot: buildSnapshot() })
    }
    const currentGen = deps.getGeneration()
    const targetGen = typeof input.generation === 'number' && Number.isFinite(input.generation) ? input.generation : currentGen
    if (targetGen < generation && input.generation !== undefined) {
      return Object.freeze({ ok: false, code: 'stale-generation', snapshot: buildSnapshot() })
    }
    const resolved = computePlayedAndTail(input)
    playedText = resolved.played
    speaking = false
    interrupted = true
    interruptReason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : 'user-barge-in'
    interruptedAt = nowMs
    updatedAt = nowMs
    const snap = buildSnapshot()
    syncToWorkspace(snap, nowMs)
    return Object.freeze({ ok: true, snapshot: buildSnapshot() })
  }

  return {
    reportPlaybackCursor,
    commitInterruption,
    getSnapshot: buildSnapshot,
    reset: () => {
      utteranceId = null
      generation = deps.getGeneration()
      speaking = false
      sentences = []
      fullText = ''
      completedSentences = []
      activeSentenceIndex = -1
      activeSentenceRatio = 0
      playedText = ''
      interrupted = false
      interruptReason = null
      interruptedAt = null
      updatedAt = Date.now()
    },
    dispose: () => {
      disposed = true
      if (unregParticipant) {
        const fn = unregParticipant
        unregParticipant = null
        try {
          fn()
        } catch {
          /* ignore */
        }
      }
    },
  }
}
