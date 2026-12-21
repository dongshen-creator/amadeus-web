/* Bounded Vision FPS Policy Calculator (Spec 016).
 * Converts user-configured cameraFps / screenFps into clamped capture intervals (ms)
 * so K7 modulateComponentPolicy updates active timers without restart.
 */

export const MIN_VISION_FPS = 0.1
export const MAX_VISION_FPS = 5.0
export const DEFAULT_CAMERA_FPS = 0.5
export const DEFAULT_SCREEN_FPS = 0.25

export function clampVisionFps(raw, fallback = DEFAULT_CAMERA_FPS) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  const clamped = Math.max(MIN_VISION_FPS, Math.min(MAX_VISION_FPS, n))
  return Math.round(clamped * 100) / 100
}

export function fpsToIntervalMs(fps, fallbackFps = DEFAULT_CAMERA_FPS) {
  const validFps = clampVisionFps(fps, fallbackFps)
  return Math.max(200, Math.min(30_000, Math.round(1000 / validFps)))
}

export function intervalMsToFps(intervalMs, fallbackFps = DEFAULT_CAMERA_FPS) {
  const ms = Number(intervalMs)
  if (!Number.isFinite(ms) || ms <= 0) return fallbackFps
  return clampVisionFps(1000 / ms, fallbackFps)
}
