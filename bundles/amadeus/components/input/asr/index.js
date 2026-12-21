/* @local/amadeus/components/input/asr — Modular ASR component (Fun-ASR-Nano CUDA FP16 + DSH STT + Whisper/Cloud fallback). */
export * from 'file:///D:/plugin%20in%20amadeus/amadeus-stage-asr/index.js'
export {
  createFunAsrNanoRunner,
  detectFunAsrNanoAvailability,
  resolveFunAsrModelDir,
} from './fun-asr-runner.js'
export { createTtsEchoGuard, normalizeEchoText } from './echo-guard.js'
export { createAntiNoisePipeline } from './anti-noise-pipeline.js'
export const name = 'amadeus-input-asr'
