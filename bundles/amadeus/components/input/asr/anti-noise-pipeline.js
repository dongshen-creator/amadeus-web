/* @local/amadeus/components/input/asr/anti-noise-pipeline.js
 * Single-source 3-Layer Anti-Noise Defense (Layers 1 & 2 mechanical front-end; feeds Layer 3 semantic TurnArbitrator):
 *   Layer 1: AEC suppression flag + TTS->ASR self-echo bigram guard (echo-guard.js)
 *   Layer 2: Near-field human voice confidence / SNR / double-talk gate + ASR hallucination filter
 *   Output on reject: { accepted: false, decision: 'ignore-noise', shouldInterrupt: false, feedToPipeline: false, recordToHistory: false } */
import { createTtsEchoGuard, normalizeEchoText } from './echo-guard.js'

const ASR_HALLUCINATION_NOISE_RE =
  /^(?:谢谢观看|感谢观看|字幕由.*|请不吝点赞|点赞订阅|转发打赏|明镜与点点|thank you for watching|thanks for watching|subtitles by.*|bye\.?|[\s.,!?。，！？…~-]+)$/i

const FILLER_NOISE_ONLY_RE = /^(?:[嗯啊呃哦唉哼咳呵哈]+|hm+|uh+|um+|ah+)[。，！？.,!?~]*$/i

export function createAntiNoisePipeline({
  echoGuard = null,
  minVoiceConfidence = 0.42,
  doubleTalkMinConfidence = 0.58,
  minSnrDb = 4.0,
  minNearFieldRms = 0.008,
  aecSimilarityThreshold = 0.78,
} = {}) {
  const guard = echoGuard || createTtsEchoGuard()

  const stats = {
    totalEvaluated: 0,
    l1EchoDropped: 0,
    l2NearFieldDropped: 0,
    passed: 0,
  }

  const logReject = (layer, reason, text, extra = {}) => {
    try {
      const sample = String(text || '').trim().slice(0, 40)
      if (!sample && reason === 'empty-transcript') return
      console.info(
        `[Amadeus][anti-noise] rejected layer=${layer} reason=${reason} isSpeaking=${Boolean(extra.isSpeaking)} rms=${extra.rms ?? 'n/a'} snr=${extra.snrDb ?? 'n/a'} text="${sample}"`,
      )
    } catch {
      /* ignore */
    }
  }

  return {
    registerTtsEchoRef(opts) {
      guard.registerRef(opts)
    },
    isSelfTtsEcho(text, nowMs) {
      return guard.isSelfEcho(text, nowMs)
    },
    clearEchoRefs() {
      guard.clear()
    },
    echoSnapshot() {
      return guard.snapshot()
    },
    evaluate({
      text = '',
      rms = null,
      snrDb = null,
      speechConfidence = null,
      isSpeaking = false,
      aecSuppressed = false,
      echoSimilarity = null,
      nowMs = Date.now(),
    } = {}) {
      stats.totalEvaluated += 1
      const trimmed = String(text || '').trim()
      if (!trimmed) {
        stats.l2NearFieldDropped += 1
        return Object.freeze({
          accepted: false,
          layer: 'l2-near-field-confidence',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason: 'empty-transcript',
        })
      }

      /* Layer 1: Hardware/Client AEC suppression flag, high echo similarity, or active TTS reference bigram overlap. */
      if (
        aecSuppressed === true ||
        (typeof echoSimilarity === 'number' && Number.isFinite(echoSimilarity) && echoSimilarity >= aecSimilarityThreshold) ||
        guard.isSelfEcho(trimmed, nowMs)
      ) {
        stats.l1EchoDropped += 1
        const reason = aecSuppressed ? 'aec-suppressed-residual' : 'self-tts-echo-matched'
        logReject('l1-aec-echo', reason, trimmed, { isSpeaking, rms, snrDb })
        return Object.freeze({
          accepted: false,
          layer: 'l1-aec-echo',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason,
        })
      }

      /* Layer 2A: Known ASR silence/background hallucinations & single-syllable filler noise during speaking. */
      const normalized = normalizeEchoText(trimmed)
      if (!normalized || ASR_HALLUCINATION_NOISE_RE.test(trimmed)) {
        stats.l2NearFieldDropped += 1
        logReject('l2-near-field-confidence', 'asr-hallucination-phrase', trimmed, { isSpeaking, rms, snrDb })
        return Object.freeze({
          accepted: false,
          layer: 'l2-near-field-confidence',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason: 'asr-hallucination-phrase',
        })
      }
      if (isSpeaking && FILLER_NOISE_ONLY_RE.test(trimmed) && (speechConfidence === null || speechConfidence < 0.8)) {
        stats.l2NearFieldDropped += 1
        logReject('l2-near-field-confidence', 'double-talk-filler-noise', trimmed, { isSpeaking, rms, snrDb })
        return Object.freeze({
          accepted: false,
          layer: 'l2-near-field-confidence',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason: 'double-talk-filler-noise',
        })
      }

      /* Layer 2B: Near-field human voice confidence & SNR gate (stricter during double-talk). */
      const reqConf = isSpeaking ? doubleTalkMinConfidence : minVoiceConfidence
      if (typeof speechConfidence === 'number' && Number.isFinite(speechConfidence) && speechConfidence < reqConf) {
        stats.l2NearFieldDropped += 1
        const reason = `low-voice-confidence:${speechConfidence.toFixed(2)}<${reqConf.toFixed(2)}`
        logReject('l2-near-field-confidence', reason, trimmed, { isSpeaking, rms, snrDb })
        return Object.freeze({
          accepted: false,
          layer: 'l2-near-field-confidence',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason,
        })
      }
      if (
        typeof snrDb === 'number' &&
        Number.isFinite(snrDb) &&
        snrDb < minSnrDb &&
        (rms === null || !Number.isFinite(rms) || rms < minNearFieldRms * 2)
      ) {
        stats.l2NearFieldDropped += 1
        const reason = `low-snr-far-field:${snrDb.toFixed(1)}dB<${minSnrDb}dB`
        logReject('l2-near-field-confidence', reason, trimmed, { isSpeaking, rms, snrDb })
        return Object.freeze({
          accepted: false,
          layer: 'l2-near-field-confidence',
          decision: 'ignore-noise',
          shouldInterrupt: false,
          feedToPipeline: false,
          recordToHistory: false,
          reason,
        })
      }

      stats.passed += 1
      return Object.freeze({
        accepted: true,
        layer: 'pass',
        decision: 'pass',
        reason: 'near-field-human-voice-verified',
      })
    },
    getStats() {
      return Object.freeze({ ...stats, activeEchoRefs: guard.snapshot().activeRefs })
    },
  }
}
