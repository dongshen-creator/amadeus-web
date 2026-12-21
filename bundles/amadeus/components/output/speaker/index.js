/* @local/amadeus/components/output/speaker — Unique speaker output-channel, leased AudioArbitrator & unified SpeechOutputPipeline. */
export * from 'file:///D:/plugin%20in%20amadeus/amadeus-stage-speaker/index.js'
export { createAudioArbitrator, DEFAULT_AUDIO_LEASE_TTL_MS } from './audio-arbitrator.js'
export {
  createSpeechOutputPipeline,
  looksLikeTargetLanguage,
  normalizeSpeechDedupText,
} from './speech-output-pipeline.js'
export {
  VALID_EXPRESSIONS,
  VALID_MOTIONS,
  BARE_AVATAR_TAG_RE,
  EMOTION_TO_LIVE2D,
  stripAvatarControlTags,
  createAvatarTagFilter,
} from './speech-sanitizer.js'
export { createSpeakerAmadeusNode } from './speaker-node.js'
export const name = 'amadeus-output-speaker'
