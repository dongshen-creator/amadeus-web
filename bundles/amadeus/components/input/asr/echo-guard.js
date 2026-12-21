/* @local/amadeus/components/input/asr/echo-guard.js
 * Single-source-of-truth TTS->ASR self-echo reference alignment guard (M2-G1 Glue Decomposition Item #3).
 * Uses NFKC normalization + JP/ZH/EN character bigram overlap over a bounded playback tail window. */

export function normalizeEchoText(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

export function createTtsEchoGuard({
  maxRefs = 24,
  tailWindowMs = 3800,
  bigramThreshold = 0.42,
} = {}) {
  const refs = []

  const prune = (now) => {
    for (let i = refs.length - 1; i >= 0; i -= 1) {
      if (refs[i].expiresAt < now) refs.splice(i, 1)
    }
  }

  return {
    registerRef({ speechText = '', subtitleText = '', durationMs = 3000, nowMs = Date.now() } = {}) {
      const cleanSpeech = normalizeEchoText(speechText)
      const cleanSub = normalizeEchoText(subtitleText)
      if (!cleanSpeech && !cleanSub) return
      const safeDur = Math.max(800, Math.min(30000, Number(durationMs) || 3000))
      refs.push({
        speech: cleanSpeech,
        subtitle: cleanSub,
        startedAt: nowMs,
        expiresAt: nowMs + safeDur + tailWindowMs,
      })
      while (refs.length > maxRefs) refs.shift()
    },
    isSelfEcho(candidateText, nowMs = Date.now()) {
      const cand = normalizeEchoText(candidateText)
      if (cand.length < 2) return false
      prune(nowMs)
      for (let i = refs.length - 1; i >= 0; i -= 1) {
        const ref = refs[i]
        for (const hay of [ref.speech, ref.subtitle]) {
          if (!hay || hay.length < 2) continue
          /* Exact short match is echo; substring inclusion requires >=4 chars so 2-3 char user commands
           * (e.g. "帮我查") are never falsely swallowed by a long 40-char TTS prompt. */
          if (cand === hay) return true
          if ((cand.length >= 4 && hay.includes(cand)) || (cand.length >= 4 && hay.length >= 4 && cand.includes(hay))) {
            return true
          }
          if (cand.length >= 4 && hay.length >= 4) {
            const candBigrams = new Set()
            for (let j = 0; j < cand.length - 1; j += 1) candBigrams.add(cand.slice(j, j + 2))
            let hits = 0
            for (const bg of candBigrams) {
              if (hay.includes(bg)) hits += 1
            }
            const reqRatio = cand.length <= 5 ? Math.max(bigramThreshold, 0.75) : bigramThreshold
            if (candBigrams.size > 0 && hits / candBigrams.size >= reqRatio) return true
          }
        }
      }
      return false
    },
    clear() {
      refs.length = 0
    },
    snapshot() {
      prune(Date.now())
      return { activeRefs: refs.length, tailWindowMs, bigramThreshold }
    },
  }
}
