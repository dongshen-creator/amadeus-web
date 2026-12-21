/* M2 Closure Group A (A1): Unified High-Freedom Speech Control Primitives.
 * Problem-agnostic, zero-hardcoding mechanical layer exposing ONLY 5 thin control primitives:
 *   - speak_now(interrupt?)
 *   - queue_next()
 *   - omit_and_pivot()
 *   - hold_in_workspace()
 *   - cancel_speech()
 * Plus live played-cursor facts from Global Workspace / Speaker proprioception.
 * Cognitive layer freely decides how to coordinate speech; mechanical layer strictly guards ONLY:
 *   1) R-5 emergency stop (`cancel_speech`),
 *   2) mute switch (`isMuted`),
 *   3) identical `speechItemId = utteranceId:clauseIndex` double-play suppression (`DUPLICATE_SUPPRESSED`),
 *   4) self-trigger loop breaker (max consecutive emissions within burst window). */

export type SpeechControlPrimitive =
  | 'speak_now'
  | 'queue_next'
  | 'omit_and_pivot'
  | 'hold_in_workspace'
  | 'cancel_speech'

export type SpeechTriggerSource =
  | 'chat'
  | 'clause'
  | 'done'
  | 'proactive'
  | 'visual-watch'
  | 'task-update'
  | 'pet'
  | 'fallback'
  | string

export interface LivePlaybackFacts {
  readonly isSpeaking: boolean
  readonly utteranceId: string | null
  readonly playedSentenceIndex: number
  readonly playedChars: number
  readonly playedText: string
  readonly unplayedTail: string
}

export interface SpeechControlCommand {
  readonly primitive: SpeechControlPrimitive
  readonly source?: SpeechTriggerSource
  readonly utteranceId?: string
  readonly clauseIndex?: number
  readonly text?: string
  readonly interrupt?: boolean
  readonly reason?: string
  readonly allowReplay?: boolean
}

export interface EmittedSpeechDirective {
  readonly op: Exclude<SpeechControlPrimitive, 'hold_in_workspace' | 'cancel_speech'>
  readonly speechItemId: string
  readonly utteranceId: string
  readonly clauseIndex: number
  readonly source: SpeechTriggerSource
  readonly text: string
  readonly interrupt: boolean
  readonly recordedAt: number
}

export interface HeldWorkspaceSpeechItem {
  readonly itemId: string
  readonly source: SpeechTriggerSource
  readonly text: string
  readonly recordedAt: number
}

export interface SpeechControlResult {
  readonly ok: boolean
  readonly primitive: SpeechControlPrimitive
  readonly speechItemId?: string
  readonly duplicateSuppressed?: boolean
  readonly mutedSuppressed?: boolean
  readonly loopGuarded?: boolean
  readonly reason?: string
  readonly playbackFacts: LivePlaybackFacts
}

export interface UnifiedSpeechControllerOptions {
  readonly now?: () => number
  readonly isMuted?: () => boolean
  readonly getPlaybackFacts?: () => Partial<LivePlaybackFacts>
  readonly onSpeak?: (directive: EmittedSpeechDirective) => void
  readonly onCancelSpeech?: (reason: string) => void
  readonly onHoldInWorkspace?: (item: HeldWorkspaceSpeechItem) => void
  readonly dedupTtlMs?: number
  readonly maxBurstPerSecond?: number
}

export interface UnifiedSpeechController {
  readPlaybackFacts(): LivePlaybackFacts
  execute(cmd: SpeechControlCommand): SpeechControlResult
  listHeldItems(): readonly HeldWorkspaceSpeechItem[]
  consumeHeldItems(): readonly HeldWorkspaceSpeechItem[]
  getDiagnostics(): {
    readonly totalCommands: number
    readonly emittedCount: number
    readonly duplicateSuppressedCount: number
    readonly mutedSuppressedCount: number
    readonly loopGuardedCount: number
    readonly heldCount: number
    readonly activeSpeechIds: number
  }
  reset(): void
}

const DEFAULT_FACTS: LivePlaybackFacts = Object.freeze({
  isSpeaking: false,
  utteranceId: null,
  playedSentenceIndex: -1,
  playedChars: 0,
  playedText: '',
  unplayedTail: '',
})

export function makeCanonicalSpeechItemId(utteranceId: string, clauseIndex = 0): string {
  const cleanUtt = String(utteranceId || '').trim()
  const idx = Number.isFinite(clauseIndex) && clauseIndex >= 0 ? Math.floor(clauseIndex) : 0
  return `${cleanUtt}:${idx}`
}

export function createUnifiedSpeechController(
  options: UnifiedSpeechControllerOptions = {},
): UnifiedSpeechController {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const isMuted = typeof options.isMuted === 'function' ? options.isMuted : () => false
  const dedupTtlMs = typeof options.dedupTtlMs === 'number' && options.dedupTtlMs > 0 ? options.dedupTtlMs : 60_000
  const maxBurstPerSecond =
    typeof options.maxBurstPerSecond === 'number' && options.maxBurstPerSecond > 0
      ? Math.floor(options.maxBurstPerSecond)
      : 16

  const playedSpeechItemIds = new Map<string, { recordedAt: number; firstSource: string }>()
  const heldItems: HeldWorkspaceSpeechItem[] = []
  const recentEmitTimestamps: number[] = []
  let seq = 0
  let totalCommands = 0
  let emittedCount = 0
  let duplicateSuppressedCount = 0
  let mutedSuppressedCount = 0
  let loopGuardedCount = 0

  const readPlaybackFacts = (): LivePlaybackFacts => {
    const raw = typeof options.getPlaybackFacts === 'function' ? options.getPlaybackFacts() : null
    return {
      isSpeaking: Boolean(raw?.isSpeaking),
      utteranceId: typeof raw?.utteranceId === 'string' && raw.utteranceId ? raw.utteranceId : DEFAULT_FACTS.utteranceId,
      playedSentenceIndex:
        typeof raw?.playedSentenceIndex === 'number' && Number.isFinite(raw.playedSentenceIndex)
          ? raw.playedSentenceIndex
          : DEFAULT_FACTS.playedSentenceIndex,
      playedChars:
        typeof raw?.playedChars === 'number' && Number.isFinite(raw.playedChars) && raw.playedChars >= 0
          ? raw.playedChars
          : DEFAULT_FACTS.playedChars,
      playedText: typeof raw?.playedText === 'string' ? raw.playedText : DEFAULT_FACTS.playedText,
      unplayedTail: typeof raw?.unplayedTail === 'string' ? raw.unplayedTail : DEFAULT_FACTS.unplayedTail,
    }
  }

  const pruneDedup = (ts: number) => {
    for (const [key, entry] of playedSpeechItemIds.entries()) {
      if (ts - entry.recordedAt > dedupTtlMs) playedSpeechItemIds.delete(key)
    }
    while (playedSpeechItemIds.size > 512) {
      const oldest = playedSpeechItemIds.keys().next().value
      if (oldest === undefined) break
      playedSpeechItemIds.delete(oldest)
    }
  }

  return {
    readPlaybackFacts,

    execute(cmd: SpeechControlCommand): SpeechControlResult {
      const ts = now()
      totalCommands += 1
      pruneDedup(ts)
      const facts = readPlaybackFacts()
      const source = String(cmd.source || 'chat')

      /* R-5 mechanical emergency stop always bypasses every other check */
      if (cmd.primitive === 'cancel_speech') {
        const reason = String(cmd.reason || 'cancel-speech')
        if (typeof options.onCancelSpeech === 'function') {
          options.onCancelSpeech(reason)
        }
        return {
          ok: true,
          primitive: 'cancel_speech',
          reason,
          playbackFacts: readPlaybackFacts(),
        }
      }

      const cleanText = String(cmd.text || '').trim()
      if (!cleanText) {
        return {
          ok: false,
          primitive: cmd.primitive,
          reason: 'empty-text',
          playbackFacts: facts,
        }
      }

      /* Defer into Global Workspace without speaking aloud */
      if (cmd.primitive === 'hold_in_workspace') {
        seq += 1
        const item: HeldWorkspaceSpeechItem = {
          itemId: `held-${ts}-${seq}`,
          source,
          text: cleanText.slice(0, 600),
          recordedAt: ts,
        }
        heldItems.push(item)
        while (heldItems.length > 32) heldItems.shift()
        if (typeof options.onHoldInWorkspace === 'function') {
          options.onHoldInWorkspace(item)
        }
        return {
          ok: true,
          primitive: 'hold_in_workspace',
          playbackFacts: facts,
        }
      }

      /* Mechanical mute switch guardrail */
      if (isMuted()) {
        mutedSuppressedCount += 1
        return {
          ok: true,
          primitive: cmd.primitive,
          mutedSuppressed: true,
          reason: 'muted',
          playbackFacts: facts,
        }
      }

      /* Mechanical self-trigger loop breaker (R-4/R-5 bounded burst guard) */
      while (recentEmitTimestamps.length > 0 && ts - recentEmitTimestamps[0]! > 1000) {
        recentEmitTimestamps.shift()
      }
      if (recentEmitTimestamps.length >= maxBurstPerSecond) {
        loopGuardedCount += 1
        return {
          ok: false,
          primitive: cmd.primitive,
          loopGuarded: true,
          reason: 'self-trigger-burst-guard',
          playbackFacts: facts,
        }
      }

      seq += 1
      const utteranceId =
        typeof cmd.utteranceId === 'string' && cmd.utteranceId.trim()
          ? cmd.utteranceId.trim()
          : `utt-${ts}-${seq}`
      const clauseIndex =
        typeof cmd.clauseIndex === 'number' && Number.isFinite(cmd.clauseIndex) && cmd.clauseIndex >= 0
          ? Math.floor(cmd.clauseIndex)
          : 0
      const speechItemId = makeCanonicalSpeechItemId(utteranceId, clauseIndex)

      /* Mechanical idempotent double-play suppression */
      if (!cmd.allowReplay && playedSpeechItemIds.has(speechItemId)) {
        duplicateSuppressedCount += 1
        return {
          ok: false,
          primitive: cmd.primitive,
          speechItemId,
          duplicateSuppressed: true,
          reason: 'DUPLICATE_SUPPRESSED',
          playbackFacts: facts,
        }
      }
      playedSpeechItemIds.set(speechItemId, { recordedAt: ts, firstSource: source })
      recentEmitTimestamps.push(ts)
      emittedCount += 1

      const interrupt =
        cmd.primitive === 'omit_and_pivot'
          ? true
          : cmd.primitive === 'speak_now'
            ? Boolean(cmd.interrupt)
            : false

      const directive: EmittedSpeechDirective = {
        op: cmd.primitive,
        speechItemId,
        utteranceId,
        clauseIndex,
        source,
        text: cleanText,
        interrupt,
        recordedAt: ts,
      }
      if (typeof options.onSpeak === 'function') {
        options.onSpeak(directive)
      }
      return {
        ok: true,
        primitive: cmd.primitive,
        speechItemId,
        playbackFacts: readPlaybackFacts(),
      }
    },

    listHeldItems() {
      return [...heldItems]
    },

    consumeHeldItems() {
      return heldItems.splice(0)
    },

    getDiagnostics() {
      return {
        totalCommands,
        emittedCount,
        duplicateSuppressedCount,
        mutedSuppressedCount,
        loopGuardedCount,
        heldCount: heldItems.length,
        activeSpeechIds: playedSpeechItemIds.size,
      }
    },

    reset() {
      playedSpeechItemIds.clear()
      heldItems.length = 0
      recentEmitTimestamps.length = 0
      totalCommands = 0
      emittedCount = 0
      duplicateSuppressedCount = 0
      mutedSuppressedCount = 0
      loopGuardedCount = 0
    },
  }
}
