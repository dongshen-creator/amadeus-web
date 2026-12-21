/* Unified single SpeechOutputPipeline (@local/amadeus/components/output/speaker).
 * Physical convergence point for ALL spoken output (passive chat + background proactive speech):
 *   utterance-source -> settings-gate -> dual-track-splitter -> idempotent-dedup-lock -> single-speaker-owner
 * Guarantees:
 *   1. Proactive speech & passive replies 100% obey the same ttsEnabled / subtitleLanguage / speechLanguage / voice / speed settings.
 *   2. Strict idempotent dedup lock on (utteranceId, clauseIndex) + 12s normalized text hash eliminates double playback.
 *   3. Global single-speaker ownership arbitration via AudioArbitrator prevents main UI + Desk-Pet simultaneous playback.
 */

export function normalizeSpeechDedupText(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s，,。！？!?；;、:："“”'‘’()（）\[\]【】~…—\-]+/g, '')
    .trim()
}

const TRANSLATION_META_REPLY_RE =
  /(?:没有可翻译|无可翻译|没有需要翻译|请说[个一]?话|说个话|我帮你翻译|帮你翻译成|无法翻译|请提供.*翻译|请输入.*文本|请发.*文本|没有找到.*翻译|nothing to translate|no translatable|no text to translate|please provide.*text|say something.*translate|i can help.*translate)/i

export function hasTranslatableSpeechContent(text) {
  const raw = String(text || '')
    .replace(/<\|[^|>]*\|>/g, ' ')
    .replace(/[\[\【][^\]\】]{1,48}[\]\】]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_~#>|]/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .trim()
  if (!raw) return false
  /* Strip all punctuation, symbols, whitespace, and standalone digits -> require at least 1 real natural-language char. */
  const lexical = raw.replace(/[\s\p{P}\p{S}\d]+/gu, '')
  return lexical.length > 0
}

export function isTranslationMetaReply(text, targetLang = '') {
  const s = String(text || '').trim()
  if (!s) return true
  if (TRANSLATION_META_REPLY_RE.test(s)) return true
  if (targetLang && ['zh', 'ja', 'en'].includes(targetLang) && !looksLikeTargetLanguage(s, targetLang)) {
    return true
  }
  return false
}

export function inferAutoSpeechLanguageFromText(text) {
  const s = String(text || '').trim()
  if (!s) return 'zh'
  const kana = (s.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || []).length
  if (kana > 0 && looksLikeTargetLanguage(s, 'ja')) return 'ja'
  const hanzi = (s.match(/[\u4e00-\u9fff]/g) || []).length
  if (hanzi > 0) return 'zh'
  const latin = (s.match(/[A-Za-z]/g) || []).length
  if (latin > 0) return 'en'
  return 'zh'
}

export function looksLikeTargetLanguage(text, targetLang) {
  const s = String(text || '').trim()
  if (!s) return true
  if (targetLang === 'ja') {
    /* Japanese requires kana AND sufficient kana ratio so a Chinese sentence with 1 stray 'の' is properly flagged as drifted. */
    const kana = (s.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || []).length
    if (kana === 0) return false
    const hanzi = (s.match(/[\u4e00-\u9fff]/g) || []).length
    const total = kana + hanzi
    if (total >= 6) {
      const ratio = kana / total
      if (ratio < 0.16) return false
      const zhHints = (s.match(/[这那们为么吗吧呢请帮查给把被让没还从跟很都就只才说看听做来去到过着了]/g) || []).length
      if (zhHints >= 3 && ratio < 0.35) return false
    }
    return true
  }
  if (targetLang === 'en') {
    const latin = (s.match(/[A-Za-z]/g) || []).length
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
    return latin >= cjk
  }
  if (targetLang === 'zh') {
    return /[\u4e00-\u9fff]/.test(s)
  }
  return true
}

export function createSpeechOutputPipeline(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const clauseKeyTtlMs = typeof options.clauseKeyTtlMs === 'number' ? Math.max(2000, options.clauseKeyTtlMs) : 30_000
  const textHashTtlMs = typeof options.textHashTtlMs === 'number' ? Math.max(1500, options.textHashTtlMs) : 12_000
  const maxLog = typeof options.maxLog === 'number' ? Math.max(20, options.maxLog) : 80
  const getSettings = typeof options.getSettings === 'function' ? options.getSettings : () => ({})
  const resolveAudioOwner =
    typeof options.resolveAudioOwner === 'function'
      ? options.resolveAudioOwner
      : () => ({ clientId: null, role: 'main' })
  const translateClause = typeof options.translateClause === 'function' ? options.translateClause : null

  const seenClauseKeys = new Map()
  const seenTextHashes = new Map()
  const seenSynthKeys = new Map()
  const deferredSpeechItems = []
  const maxDeferredItems = typeof options.maxDeferredItems === 'number' ? Math.max(1, Math.min(32, options.maxDeferredItems)) : 8
  const defaultDeferredTtlMs = typeof options.defaultDeferredTtlMs === 'number' ? Math.max(5_000, options.defaultDeferredTtlMs) : 60_000
  const recentLog = []
  const stats = {
    totalSubmitted: 0,
    accepted: 0,
    dedupBlocked: 0,
    synthDedupBlocked: 0,
    mutedSuppressed: 0,
    dualTrackTranslated: 0,
    translationRejected: 0,
    skippedVoiceTextOnly: 0,
    deferredToWorkspace: 0,
    adaptedDeferredSpoken: 0,
    bySource: {
      chat: 0,
      proactive: 0,
    },
  }

  const pruneMaps = (ts) => {
    for (const [k, entry] of seenClauseKeys.entries()) {
      const entryTs = typeof entry === 'number' ? entry : entry.ts
      if (ts - entryTs > clauseKeyTtlMs) seenClauseKeys.delete(k)
    }
    for (const [k, t] of seenTextHashes.entries()) {
      if (ts - t > textHashTtlMs) seenTextHashes.delete(k)
    }
    for (const [k, entry] of seenSynthKeys.entries()) {
      const entryTs = typeof entry === 'number' ? entry : entry.ts
      if (ts - entryTs > clauseKeyTtlMs) seenSynthKeys.delete(k)
    }
  }

  const pushLog = (entry) => {
    recentLog.push({ ts: now(), ...entry })
    while (recentLog.length > maxLog) recentLog.shift()
  }

  const resolveEffectiveLanguages = (settings, sampleText = '') => {
    const subRaw = typeof settings?.subtitleLanguage === 'string' ? settings.subtitleLanguage.trim().toLowerCase() : 'zh'
    const spRaw = typeof settings?.speechLanguage === 'string' ? settings.speechLanguage.trim().toLowerCase() : 'follow-subtitle'
    if (subRaw === 'auto' && (!spRaw || spRaw === 'follow-subtitle')) {
      const inferred = inferAutoSpeechLanguageFromText(sampleText)
      return { subtitleLanguage: inferred, speechLanguage: inferred, dualTrack: false, autoPassThrough: true }
    }
    const subtitleLanguage = ['zh', 'ja', 'en'].includes(subRaw) ? subRaw : 'zh'
    const speechLanguage =
      spRaw && spRaw !== 'follow-subtitle' && ['zh', 'ja', 'en'].includes(spRaw)
        ? spRaw
        : subtitleLanguage
    return {
      subtitleLanguage,
      speechLanguage,
      dualTrack: speechLanguage !== subtitleLanguage,
      autoPassThrough: false,
    }
  }

  const checkClauseIdempotency = ({
    utteranceId,
    clauseIndex = 0,
    speechText = '',
    subtitleText = '',
    triggerSource = 'clause',
    allowReplay = false,
  }) => {
    const ts = now()
    pruneMaps(ts)
    const uId = typeof utteranceId === 'string' ? utteranceId.trim() : ''
    const idxNum = Number.isFinite(clauseIndex) ? Math.floor(clauseIndex) : 0
    const speechItemId = uId ? `${uId}:${idxNum}` : ''
    if (allowReplay) return { duplicate: false, reason: null, speechItemId }
    if (speechItemId) {
      const prev = seenClauseKeys.get(speechItemId)
      if (prev) {
        const firstSource = typeof prev === 'object' ? prev.firstSource : 'unknown'
        console.info(
          `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${speechItemId} source=${triggerSource} firstSource=${firstSource} reason=utterance-clause-key`,
        )
        return { duplicate: true, reason: 'utterance-clause-key', key: speechItemId, speechItemId, firstSource }
      }
      seenClauseKeys.set(speechItemId, { ts, firstSource: triggerSource })
    }
    const norm = normalizeSpeechDedupText(speechText || subtitleText)
    if (norm.length >= 2) {
      const prev = seenTextHashes.get(norm)
      if (typeof prev === 'number' && ts - prev <= textHashTtlMs) {
        console.info(
          `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${speechItemId || norm.slice(0, 24)} source=${triggerSource} reason=short-window-text-hash`,
        )
        return { duplicate: true, reason: 'short-window-text-hash', key: norm.slice(0, 48), speechItemId }
      }
      seenTextHashes.set(norm, ts)
    }
    return { duplicate: false, reason: null, speechItemId }
  }

  return {
    resolveEffectiveLanguages() {
      return resolveEffectiveLanguages(getSettings())
    },

    /**
     * Prepare and gate a single spoken clause (used by passive chat streaming AND proactive speech).
     */
    async prepareClause({
      source = 'chat',
      utteranceId = '',
      clauseIndex = 0,
      subtitleText = '',
      speechText = '',
      generation = 1,
      preferredClientId = null,
      preferredRole = 'main',
      allowReplay = false,
      signal,
    } = {}) {
      const triggerSource = String(source || 'clause')
      const srcNorm = triggerSource === 'proactive' ? 'proactive' : 'chat'
      const speechItemId =
        typeof utteranceId === 'string' && utteranceId.trim()
          ? `${utteranceId.trim()}:${Number.isFinite(clauseIndex) ? Math.floor(clauseIndex) : 0}`
          : ''
      stats.totalSubmitted += 1
      const settings = getSettings() || {}
      const speakAloud = settings.ttsEnabled !== false
      const cleanSub = String(subtitleText || speechText || '').trim()
      let cleanSpeech = String(speechText || subtitleText || '').trim()
      const { subtitleLanguage, speechLanguage, dualTrack, autoPassThrough } = resolveEffectiveLanguages(
        settings,
        cleanSpeech || cleanSub,
      )
      const owner = resolveAudioOwner(preferredClientId, preferredRole) || { clientId: null, role: 'main' }
      let translated = false

      if (!cleanSub && !cleanSpeech) {
        return {
          accepted: false,
          duplicate: false,
          speakAloud: false,
          reason: 'empty-clause',
          source: srcNorm,
          utteranceId,
          index: clauseIndex,
          subtitleText: '',
          speechText: '',
          subtitleLanguage,
          speechLanguage,
          dualTrack,
          audioOwnerClientId: owner.clientId,
          generation,
        }
      }

      /* Layer 1 Pre-Translation Guard (Milestone 1.3):
       * Pure punctuation / symbols / digits / whitespace contain NO translatable natural language -> NEVER call translateClause and NEVER send to TTS! */
      if (!hasTranslatableSpeechContent(cleanSpeech)) {
        stats.skippedVoiceTextOnly += 1
        return {
          accepted: false,
          duplicate: false,
          speakAloud: false,
          reason: 'non-translatable-punctuation-only',
          source: srcNorm,
          triggerSource,
          speechItemId,
          utteranceId,
          index: clauseIndex,
          text: cleanSub,
          subtitleText: cleanSub,
          speechText: '',
          subtitleLanguage,
          speechLanguage,
          dualTrack,
          translated: false,
          audioOwnerClientId: owner.clientId,
          generation,
        }
      }

      /* Layer 2 Translation + Target-Language & Anti-Meta-Reply Verification (Milestone 1.3 & 1.5):
       * In auto + follow-subtitle mode (autoPassThrough=true), NEVER force translation or alter the model's natural language!
       * Only translate when the user explicitly locked a fixed language and cleanSpeech drifted out of it. */
      if (
        !autoPassThrough &&
        speakAloud &&
        translateClause &&
        ['zh', 'ja', 'en'].includes(speechLanguage) &&
        !looksLikeTargetLanguage(cleanSpeech, speechLanguage)
      ) {
        let translationValid = false
        try {
          const tr = await translateClause({
            text: cleanSub,
            sourceLanguage: dualTrack ? subtitleLanguage : 'auto',
            targetLanguage: speechLanguage,
            signal,
          })
          const candidate = typeof tr === 'string' ? tr.trim() : ''
          if (candidate && hasTranslatableSpeechContent(candidate) && !isTranslationMetaReply(candidate, speechLanguage)) {
            cleanSpeech = candidate
            translated = true
            translationValid = true
            stats.dualTrackTranslated += 1
          } else {
            stats.translationRejected += 1
            console.warn(
              `[Amadeus][speaker] rejected invalid/meta translation target=${speechLanguage} raw="${candidate.slice(0, 60)}"`,
            )
          }
        } catch {
          stats.translationRejected += 1
        }
        if (!translationValid) {
          pushLog({
            stage: 'translation-rejected',
            source: srcNorm,
            utteranceId,
            index: clauseIndex,
            speechLanguage,
            subtitleLanguage,
            text: cleanSub.slice(0, 48),
          })
          return {
            accepted: false,
            duplicate: false,
            speakAloud: false,
            reason: 'translation-meta-or-drift-rejected',
            source: srcNorm,
            triggerSource,
            speechItemId,
            utteranceId,
            index: clauseIndex,
            text: cleanSub,
            subtitleText: cleanSub,
            speechText: '',
            subtitleLanguage,
            speechLanguage,
            dualTrack,
            translated: false,
            audioOwnerClientId: owner.clientId,
            generation,
          }
        }
      }

      if (!speakAloud) {
        stats.mutedSuppressed += 1
        pushLog({
          stage: 'muted-suppressed',
          source: srcNorm,
          utteranceId,
          index: clauseIndex,
          speechLanguage,
          subtitleLanguage,
          text: cleanSub.slice(0, 48),
        })
        return {
          accepted: true,
          duplicate: false,
          speakAloud: false,
          reason: 'tts-disabled-by-setting',
          source: srcNorm,
          triggerSource,
          speechItemId,
          utteranceId,
          index: clauseIndex,
          text: cleanSub,
          subtitleText: cleanSub,
          speechText: cleanSpeech,
          subtitleLanguage,
          speechLanguage,
          dualTrack,
          translated,
          ttsVoice: settings.ttsVoice || '',
          ttsSpeed: typeof settings.ttsSpeed === 'number' ? settings.ttsSpeed : 1,
          audioOwnerClientId: owner.clientId,
          audioOwnerRole: owner.role,
          generation,
        }
      }

      const dedup = checkClauseIdempotency({
        utteranceId,
        clauseIndex,
        speechText: cleanSpeech,
        subtitleText: cleanSub,
        triggerSource,
        allowReplay,
      })
      if (dedup.duplicate) {
        stats.dedupBlocked += 1
        pushLog({
          stage: 'DUPLICATE_SUPPRESSED',
          source: srcNorm,
          triggerSource,
          firstSource: dedup.firstSource || null,
          speechItemId: dedup.speechItemId || speechItemId,
          utteranceId,
          index: clauseIndex,
          dedupReason: dedup.reason,
          text: cleanSpeech.slice(0, 48),
        })
        return {
          accepted: false,
          duplicate: true,
          speakAloud: false,
          dedupReason: dedup.reason,
          source: srcNorm,
          triggerSource,
          speechItemId: dedup.speechItemId || speechItemId,
          utteranceId,
          index: clauseIndex,
          text: cleanSub,
          subtitleText: cleanSub,
          speechText: cleanSpeech,
          subtitleLanguage,
          speechLanguage,
          dualTrack,
          translated,
          audioOwnerClientId: owner.clientId,
          audioOwnerRole: owner.role,
          generation,
        }
      }

      stats.accepted += 1
      stats.bySource[srcNorm] = (stats.bySource[srcNorm] || 0) + 1
      pushLog({
        stage: 'accepted',
        source: srcNorm,
        utteranceId,
        index: clauseIndex,
        speechLanguage,
        subtitleLanguage,
        dualTrack,
        translated,
        audioOwnerClientId: owner.clientId,
        text: cleanSpeech.slice(0, 48),
      })

      return {
        accepted: true,
        duplicate: false,
        speakAloud: true,
        source: srcNorm,
        triggerSource,
        speechItemId,
        utteranceId,
        index: clauseIndex,
        text: cleanSub,
        subtitleText: cleanSub,
        speechText: cleanSpeech,
        subtitleLanguage,
        speechLanguage,
        dualTrack,
        translated,
        ttsVoice: settings.ttsVoice || '',
        ttsSpeed: typeof settings.ttsSpeed === 'number' ? settings.ttsSpeed : 1,
        audioOwnerClientId: owner.clientId,
        audioOwnerRole: owner.role,
        generation,
      }
    },

    /**
     * Prepare a multi-sentence utterance (used by proactive speech emitters so they traverse the exact same pipeline).
     */
    async prepareUtterance({
      source = 'proactive',
      utteranceId = '',
      sentences = [],
      generation = 1,
      preferredClientId = null,
      preferredRole = 'main',
      allowReplay = false,
      signal,
    } = {}) {
      const cleanList = Array.isArray(sentences)
        ? sentences.map((s) => String(s || '').trim()).filter(Boolean)
        : []
      const clauses = []
      let anySpeakAloud = false
      let anyDuplicate = false
      for (let i = 0; i < cleanList.length; i += 1) {
        const c = await this.prepareClause({
          source,
          utteranceId,
          clauseIndex: i,
          subtitleText: cleanList[i],
          speechText: '',
          generation,
          preferredClientId,
          preferredRole,
          allowReplay,
          signal,
        })
        if (c.duplicate) anyDuplicate = true
        if (c.accepted) {
          clauses.push(c)
          if (c.speakAloud) anySpeakAloud = true
        }
      }
      const settings = getSettings() || {}
      const { subtitleLanguage, speechLanguage, dualTrack } = resolveEffectiveLanguages(settings)
      const owner = resolveAudioOwner(preferredClientId, preferredRole) || { clientId: null, role: 'main' }
      return {
        utteranceId,
        source,
        speakAloud: anySpeakAloud && settings.ttsEnabled !== false,
        ttsEnabled: settings.ttsEnabled !== false,
        duplicateBlocked: anyDuplicate && clauses.length === 0,
        subtitleLanguage,
        speechLanguage,
        dualTrack,
        ttsVoice: settings.ttsVoice || '',
        ttsSpeed: typeof settings.ttsSpeed === 'number' ? settings.ttsSpeed : 1,
        audioOwnerClientId: owner.clientId,
        audioOwnerRole: owner.role,
        sentences: clauses.map((c) => c.subtitleText),
        speechSentences: clauses.map((c) => c.speechText),
        speechText: clauses.map((c) => c.speechText).join(' '),
        clauses,
      }
    },

    /**
     * Server-side TTS synthesis idempotency guard for BOTH /api/tts/stream and /api/tts.
     * Always enforces canonical speechItemId = (utteranceId:index) uniqueness when utteranceId is present.
     */
    checkSynthIdempotency({ utteranceId, index = 0, speechItemId: explicitId = '', triggerSource = 'clause', allowReplay = false } = {}) {
      const ts = now()
      pruneMaps(ts)
      const uId = typeof utteranceId === 'string' ? utteranceId.trim() : ''
      const idxNum = Number.isFinite(index) ? Math.floor(index) : 0
      const speechItemId =
        typeof explicitId === 'string' && explicitId.trim()
          ? explicitId.trim()
          : uId
            ? `${uId}:${idxNum}`
            : ''
      if (allowReplay || !speechItemId) return { duplicate: false, speechItemId }
      const prev = seenSynthKeys.get(speechItemId)
      if (prev) {
        const firstSource = typeof prev === 'object' ? prev.firstSource : 'unknown'
        stats.synthDedupBlocked += 1
        console.info(
          `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${speechItemId} source=${triggerSource} firstSource=${firstSource} reason=tts-synth-idempotent-lock`,
        )
        pushLog({
          stage: 'DUPLICATE_SUPPRESSED',
          triggerSource,
          firstSource,
          speechItemId,
          utteranceId: uId,
          index: idxNum,
          key: speechItemId,
        })
        return { duplicate: true, reason: 'tts-synth-idempotent-lock', key: speechItemId, speechItemId, firstSource }
      }
      seenSynthKeys.set(speechItemId, { ts, firstSource: triggerSource })
      return { duplicate: false, key: speechItemId, speechItemId }
    },

    /**
     * Release a pre-reserved synthesis idempotency lock when upstream TTS fails, aborts, or yields 0 audio bytes,
     * so legitimate fallback (/api/tts) or retry for the same speechItemId is NOT falsely suppressed as HTTP 204.
     */
    releaseSynthIdempotency({ utteranceId = '', index = 0, speechItemId: explicitId = '' } = {}) {
      const uId = typeof utteranceId === 'string' ? utteranceId.trim() : ''
      const idxNum = Number.isFinite(index) ? Math.floor(index) : 0
      const speechItemId =
        typeof explicitId === 'string' && explicitId.trim()
          ? explicitId.trim()
          : uId
            ? `${uId}:${idxNum}`
            : ''
      if (!speechItemId) return false
      return seenSynthKeys.delete(speechItemId)
    },

    /**
     * Milestone 1.1: 3-state GlobalWorkspace speech delivery arbiter.
     * Decouples text rendering from vocal playback:
     *   - 'speak-now': concise natural speech -> TTS immediately
     *   - 'skip-voice-text-only': text displays cleanly on screen; voice skipped (muted/superseded/code/table/verbose dump)
     *   - 'defer-to-workspace': defer to bounded deferredSpeechItems for Adapt-Before-Deferred-Speak at next idle boundary
     */
    decideSpeechDelivery({
      text = '',
      source = 'chat',
      isIntermediateStep = false,
      hasNewerStep = false,
      isForegroundBusy = false,
      ttsEnabled,
      dnd = false,
      highPriority = false,
    } = {}) {
      const settings = getSettings() || {}
      const effectiveTts = typeof ttsEnabled === 'boolean' ? ttsEnabled : settings.ttsEnabled !== false
      const clean = String(text || '').trim()
      if (!clean) return { action: 'skip-voice-text-only', reason: 'empty-text' }
      /* G3 (IR-3): User foreground busy defers honestly BEFORE ttsEnabled check so TTS-off still defers when user is actively mid-turn! */
      if (source === 'proactive' && isForegroundBusy && !highPriority) {
        stats.deferredToWorkspace += 1
        return { action: 'defer-to-workspace', reason: 'foreground-busy-defer' }
      }
      if (!effectiveTts || (dnd && !highPriority)) {
        stats.skippedVoiceTextOnly += 1
        return { action: 'skip-voice-text-only', reason: !effectiveTts ? 'tts-disabled' : 'dnd-enabled' }
      }
      const hasCodeFence = /```[\s\S]*?```/.test(clean)
      const hasMarkdownTable = /\|[^\n]+\|\s*\n\s*\|[\s:-]+\|/.test(clean)
      const isRawJsonOrStack =
        (/^\s*[\[{][\s\S]*[\]}]\s*$/.test(clean) && clean.length >= 40) ||
        /\bat\s+\S+:\d+:\d+/.test(clean)
      const bulletOrKvLines = clean
        .split(/\r?\n/)
        .filter((l) => /^\s*(?:[-*+]|\d+[.)]|[A-Za-z0-9_.-]+:\s)/.test(l)).length
      const isVerboseStructured = hasCodeFence || hasMarkdownTable || isRawJsonOrStack || bulletOrKvLines >= 4 || clean.length > 260
      if (isVerboseStructured) {
        if (source === 'proactive') {
          stats.deferredToWorkspace += 1
          return { action: 'defer-to-workspace', reason: 'verbose-structured-proactive-adapt' }
        }
        stats.skippedVoiceTextOnly += 1
        return { action: 'skip-voice-text-only', reason: 'verbose-structured-text-only' }
      }
      return { action: 'speak-now', reason: 'concise-natural-speech' }
    },

    enqueueDeferredSpeech({
      itemId = '',
      source = 'proactive',
      title = '',
      rawText = '',
      factsSummary = '',
      workspaceRevision = 0,
      generation = 1,
      ttlMs = defaultDeferredTtlMs,
    } = {}) {
      const ts = now()
      const id = String(itemId || `def-${ts}-${deferredSpeechItems.length + 1}`).trim()
      const cleanRaw = String(rawText || '').trim()
      const cleanFacts = String(factsSummary || cleanRaw.replace(/```[\s\S]*?```/g, '').slice(0, 180)).trim()
      if (!cleanRaw && !cleanFacts) return null
      const entry = {
        itemId: id,
        source: String(source || 'proactive'),
        title: String(title || '').slice(0, 80),
        rawText: cleanRaw.slice(0, 2000),
        factsSummary: cleanFacts.slice(0, 240),
        workspaceRevision: Number(workspaceRevision) || 0,
        generation: Number(generation) || 1,
        createdAt: ts,
        expiresAt: ts + Math.max(500, Number(ttlMs) || defaultDeferredTtlMs),
      }
      const existingIdx = deferredSpeechItems.findIndex((x) => x.itemId === id)
      if (existingIdx >= 0) deferredSpeechItems[existingIdx] = entry
      else {
        deferredSpeechItems.push(entry)
        while (deferredSpeechItems.length > maxDeferredItems) deferredSpeechItems.shift()
      }
      return entry
    },

    listDeferredSpeech() {
      const ts = now()
      for (let i = deferredSpeechItems.length - 1; i >= 0; i -= 1) {
        if (ts > deferredSpeechItems[i].expiresAt) deferredSpeechItems.splice(i, 1)
      }
      return deferredSpeechItems.map((x) => ({ ...x }))
    },

    invalidateDeferredSpeech({ reason = 'invalidated', minGeneration = 0 } = {}) {
      let removed = 0
      for (let i = deferredSpeechItems.length - 1; i >= 0; i -= 1) {
        if (minGeneration <= 0 || deferredSpeechItems[i].generation < minGeneration) {
          deferredSpeechItems.splice(i, 1)
          removed += 1
        }
      }
      if (removed > 0) pushLog({ stage: 'deferred-invalidated', reason, removed })
      return removed
    },

    async drainDeferredSpeech({
      currentGeneration = 1,
      lastUserInputAt = 0,
      workspaceSummary = '',
      adaptSpeechFn = null,
    } = {}) {
      const ts = now()
      const candidates = deferredSpeechItems.splice(0, deferredSpeechItems.length)
      const valid = candidates.filter((item) => {
        if (ts > item.expiresAt) return false
        if (lastUserInputAt > 0 && lastUserInputAt > item.createdAt) return false
        if (currentGeneration > 0 && item.generation > 0 && item.generation < currentGeneration) return false
        return true
      })
      if (valid.length === 0) {
        return { spoken: false, reason: 'none-valid-or-superseded', adaptedText: '', count: 0 }
      }
      let adapted = ''
      if (typeof adaptSpeechFn === 'function') {
        try {
          const out = await adaptSpeechFn({ items: valid, workspaceSummary })
          if (typeof out === 'string') adapted = out.trim()
        } catch {
          adapted = ''
        }
      }
      if (!adapted) {
        const compact = valid
          .slice(-2)
          .map((it) => `${it.title ? `「${it.title}」` : ''}${it.factsSummary}`.replace(/```[\s\S]*?```/g, '').trim())
          .filter(Boolean)
          .join('；')
        adapted = compact.length <= 115 ? `${compact}，详细内容已发在屏幕上。` : `${compact.slice(0, 100)}…详细内容已发在屏幕上。`
      }
      stats.adaptedDeferredSpoken += 1
      pushLog({ stage: 'deferred-adapted-spoken', count: valid.length, text: adapted.slice(0, 64) })
      return { spoken: true, reason: 'adapted-and-ready', adaptedText: adapted, count: valid.length, items: valid }
    },

    getDiagnostics() {
      return {
        stats: { ...stats, bySource: { ...stats.bySource } },
        activeClauseKeys: seenClauseKeys.size,
        activeTextHashes: seenTextHashes.size,
        deferredCount: deferredSpeechItems.length,
        recentLog: recentLog.slice(-40),
      }
    },

    reset() {
      seenClauseKeys.clear()
      seenTextHashes.clear()
      seenSynthKeys.clear()
      deferredSpeechItems.length = 0
      recentLog.length = 0
    },
  }
}
