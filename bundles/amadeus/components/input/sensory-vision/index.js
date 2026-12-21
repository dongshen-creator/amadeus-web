/* @local/amadeus/components/input/sensory-vision — Bounded camera & screen observe component with adjustable FPS. */
export * from 'file:///D:/plugin%20in%20amadeus/amadeus-sensory-stream/index.js'
export {
  clampVisionFps,
  fpsToIntervalMs,
  intervalMsToFps,
  DEFAULT_CAMERA_FPS,
  DEFAULT_SCREEN_FPS,
} from './vision-scheduler.js'
export {
  sampleBytesSignature,
  computeVisualChangeScore,
  computeBlockMotionDiff,
  createVisualStreamNode,
} from './visual-buffer.js'
export {
  buildVisualWatchPrompt,
  parseVisualWatchVlmOutput,
  createVisualWatchObserver,
} from './visual-watch-observer.js'
export {
  listLocalWindows,
  captureLocalWindow,
  createWindowCaptureNode,
} from './window-capture-node.js'
export const name = 'amadeus-input-sensory-vision'
