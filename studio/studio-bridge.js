/* HTTP + SSE Host bridge connecting Amadeus Live Studio UI to AmadeusOrchestrationService, DSH ctx.llm, local-only secrets (Fish Audio / DeepSeek), and local Live2D assets. */
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createSentenceChunker,
  streamOpenAiCompatibleChat,
} from './cloud-adapters.js'
import { createChatLedger, redactSecretTokens } from './chat-ledger.js'
import { createGlobalKnowledgeIndex, createProactiveExplorer } from './knowledge-index.js'
import { createAudioArbitrator } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/audio-arbitrator.js'
import {
  createSpeechOutputPipeline,
  hasTranslatableSpeechContent,
  inferAutoSpeechLanguageFromText,
  isTranslationMetaReply,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-output-pipeline.js'
import {
  VALID_EXPRESSIONS,
  VALID_MOTIONS,
  BARE_AVATAR_TAG_RE,
  EMOTION_TO_LIVE2D,
  isSilenceOnlyDirective,
  stripAvatarControlTags,
  createAvatarTagFilter,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speech-sanitizer.js'
import { createSpeakerAmadeusNode } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/output/speaker/speaker-node.js'
import {
  createEphemeralSessionRegistry,
  createSubagentModelPoolRouter,
  dedupeModelPool,
  readDshNativeSubagentAllowedModels,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/processing/session-orchestrator/subagent-pool-and-archive.js'
import {
  clampVisionFps,
  fpsToIntervalMs,
  DEFAULT_CAMERA_FPS,
  DEFAULT_SCREEN_FPS,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/vision-scheduler.js'
import {
  sampleBytesSignature,
  computeVisualChangeScore,
  computeBlockMotionDiff,
  createVisualStreamNode,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/visual-buffer.js'
import { createVisualWatchObserver, createPerceptionWakeupGate } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/visual-watch-observer.js'
import {
  listLocalWindows,
  captureLocalWindow,
  createWindowCaptureNode,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/sensory-vision/window-capture-node.js'
import { detectFunAsrNanoAvailability } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/asr/fun-asr-runner.js'
import { createTtsEchoGuard } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/asr/echo-guard.js'
import { createAntiNoisePipeline } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/input/asr/anti-noise-pipeline.js'
import { createWatchPolicyController } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/watch-policy-controller.js'
import { createOutboxDeliveryScheduler } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/outbox-delivery-scheduler.js'
import {
  createUnifiedTalker,
  createProactiveStreamTurn,
  createExternalNativeSessionTurn,
  createGwTalkerCoordinator,
  formatLiveLocalClock,
  isInternalRecordText,
  UNIFIED_TALKER_PIPELINE_ID,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/processing/talker/unified-talker.js'
import {
  DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
  renderAmadeusRoleplayPrompt,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/processing/talker/default-persona-prompt.js'
import {
  buildDefaultSpeechPrompt,
  createArtifactHandleReader,
  createNegotiatedNativeRouterInputBuilder,
} from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/artifact-and-router-context.js'
import { createCognitiveWakeController } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/cognitive-wake-controller.js'
import { createDynamicSiteChannelConnector } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/site-channel-connector.js'
import { createForegroundSessionActionExecutor } from 'file:///<AMADEUS_REPO>/bundles/amadeus/components/bridge-runtime/foreground-session-executor.js'

function resolveStoredWorkPath(explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath.trim().length > 0) return explicitPath.trim()
  if (process.env.AMADEUS_STORED_WORK_PATH && process.env.AMADEUS_STORED_WORK_PATH.trim().length > 0) {
    return process.env.AMADEUS_STORED_WORK_PATH.trim()
  }
  if (process.env.VITEST) return null
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'amadeus-stored-work.json')
}

function createStoredWorkFileStore(resolvedPath) {
  return {
    load() {
      if (!resolvedPath || !existsSync(resolvedPath)) return null
      try {
        return JSON.parse(readFileSync(resolvedPath, 'utf8'))
      } catch {
        return null
      }
    },
    save(snapshot) {
      if (!resolvedPath) return
      try {
        mkdirSync(dirname(resolvedPath), { recursive: true })
        const raw = redactSecretTokens(JSON.stringify(snapshot, null, 2))
        const tmp = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`
        writeFileSync(tmp, raw, 'utf8')
        try {
          renameSync(tmp, resolvedPath)
        } catch {
          writeFileSync(resolvedPath, raw, 'utf8')
        }
      } catch {
        /* non-fatal */
      }
    },
  }
}

/* M2-G1: sampleBytesSignature & computeVisualChangeScore moved to single-source bundles/amadeus/components/input/sensory-vision/visual-buffer.js */

const __dirname = dirname(fileURLToPath(import.meta.url))
const STUDIO_HTML_PATH = join(__dirname, 'web', 'studio.html')
const PET_HTML_PATH = join(__dirname, 'web', 'pet.html')
const NATIVE_PET_SCRIPT_PATH = join(__dirname, 'amadeus-desk-pet.py')
const LOCAL_CAMERA_SCRIPT_PATH = join(__dirname, 'local-camera-capture.py')
const LOCAL_SCREEN_SCRIPT_PATH = join(__dirname, '..', 'amadeus-sensory-stream', 'local-screen-capture.py')

function resolveLocalPythonExe() {
  const candidates = [
    process.env.AMADEUS_PYTHON_EXE,
    'D:\\Programs\\Python313\\python.exe',
    'python',
  ].filter(Boolean)
  for (const cand of candidates) {
    if (cand === 'python' || existsSync(cand)) return cand
  }
  return 'python'
}

let nativeCameraBusy = false

function captureNativeSingleFrame(cameraIndex = 0, { trackSet = null, signal = null } = {}) {
  if (!existsSync(LOCAL_CAMERA_SCRIPT_PATH)) {
    return Promise.resolve({ ok: false, error: 'local-camera-capture.py not found' })
  }
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, error: 'aborted' })
  }
  if (nativeCameraBusy) {
    return Promise.resolve({ ok: false, error: 'camera_busy' })
  }
  nativeCameraBusy = true
  const pyExe = resolveLocalPythonExe()
  return new Promise((resolvePromise) => {
    const child = spawn(pyExe, ['-u', LOCAL_CAMERA_SCRIPT_PATH, String(cameraIndex)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    if (trackSet && typeof trackSet.add === 'function') trackSet.add(child)
    let out = ''
    let errText = ''
    let done = false
    const finish = (val) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (signal && onAbort) {
        try { signal.removeEventListener('abort', onAbort) } catch {}
      }
      try { child.stdout?.removeAllListeners(); child.stdout?.destroy() } catch {}
      try { child.stderr?.removeAllListeners(); child.stderr?.destroy() } catch {}
      try { child.removeAllListeners() } catch {}
      if (trackSet && typeof trackSet.delete === 'function') trackSet.delete(child)
      nativeCameraBusy = false
      resolvePromise(val)
    }
    const onAbort = () => {
      try { child.kill() } catch {}
      finish({ ok: false, error: 'aborted' })
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish({ ok: false, error: 'native_camera_capture_timeout' })
    }, 10000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-400) })
    child.on('error', (e) => finish({ ok: false, error: e.message || 'native_camera_spawn_failed' }))
    child.on('close', () => {
      const outText = out.trim()
      if (outText.startsWith('{')) {
        try {
          finish(JSON.parse(outText))
          return
        } catch {
          /* fall through */
        }
      }
      finish({
        ok: false,
        error: errText.trim() || 'native_camera_capture_failed',
      })
    })
  })
}

const MIME_BY_EXT = {
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.moc3': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
}

function getLocalSecretsPath() {
  if (process.env.AMADEUS_LOCAL_SECRETS_PATH) return process.env.AMADEUS_LOCAL_SECRETS_PATH
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'amadeus-local-secrets.json')
}

function resolveSettingsPath(explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath.trim().length > 0) return explicitPath.trim()
  if (process.env.AMADEUS_SETTINGS_PATH && process.env.AMADEUS_SETTINGS_PATH.trim().length > 0) {
    return process.env.AMADEUS_SETTINGS_PATH.trim()
  }
  /* Never pollute real ~/.dsh\amadeus-settings.json during vitest runs unless a test supplies settingsPath or AMADEUS_SETTINGS_PATH. */
  if (process.env.VITEST) return null
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'amadeus-settings.json')
}

export const DEFAULT_PERSISTED_SETTINGS = Object.freeze({
  llmMode: 'dsh-auto',
  dshProvider: '',
  dshModel: '',
  directModel: 'deepseek-flash',
  visionModel: 'deepseek-flash',
  ttsEnabled: true,
  ttsProvider: 'fish-audio',
  ttsVoice: '4c0b21b2ddb247d8ba45a1c1e84afe64',
  ttsVoiceZh: '',
  ttsVoiceJa: '',
  ttsVoiceEn: '',
  ttsSpeed: 1.0,
  subtitleLanguage: 'auto',
  speechLanguage: 'follow-subtitle',
  asrProvider: !process.env.VITEST && detectFunAsrNanoAvailability().available ? 'fun-asr-nano' : 'dsh-builtin-stt',
  mosslandModel: 'moss-transcribe-diarize-flash-2026-09-02',
  semanticBargeInEnabled: true,
  vadThreshold: 0.012,
  proactiveRestraint: 'balanced',
  proactiveCooldownMs: 45000,
  doNotDisturb: false,
  dndStartHour: 23,
  dndEndHour: 7,
  screenObserveEnabled: true,
  videoCallEnabled: true,
  cameraFps: DEFAULT_CAMERA_FPS,
  screenFps: DEFAULT_SCREEN_FPS,
  visionQualityMode: 'auto',
  visionMotionThreshold: 0.06,
  visionWatchPatrolIntervalMs: 1500,
  visionIdlePatrolIntervalMs: 12000,
  contextMaxImages: 10,
  contextImagesUnlimited: false,
  privacyProjectionMode: 'strict-projection',
  sessionReusePolicy: 'dialectical',
  defaultWorkspaceId: '',
  allowedWorkspaceIds: [],
  amadeusPermissionPreset: '',
  subagentAllowedModels: [],
  subagentAllowedModelsCustom: false,
  personaName: 'Amadeus（牧濑红莉栖）',
  personaStyle: DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
  okabeMode: false,
  userAddressName: '',
  relationshipStage: 1,
})

const SECRET_SETTING_KEY_PATTERN =
  /(api.?key|secret|token|password|passwd|credential|private.?key|fishAudioKey|deepseekKey|bearer)/i

function inspectAndSanitizeSettingsPatch(raw, currentSettings = DEFAULT_PERSISTED_SETTINGS) {
  const out = {}
  const rejectedSecretFields = []
  if (!raw || typeof raw !== 'object') return { patch: out, rejectedSecretFields }

  /* Physical credential isolation: mechanically reject any secret-like field names before merging or persisting. */
  for (const key of Object.keys(raw)) {
    if (SECRET_SETTING_KEY_PATTERN.test(key)) {
      rejectedSecretFields.push(key)
    }
  }

  if (['dsh-auto', 'direct', 'demo'].includes(raw.llmMode)) out.llmMode = raw.llmMode

  /* Prevent model-dropdown init race from silently wiping saved dshProvider/dshModel unless clearDshModel: true is explicitly requested. */
  const hasSavedDshModel = Boolean(currentSettings?.dshProvider && currentSettings?.dshModel)
  const rawProv = typeof raw.dshProvider === 'string' ? raw.dshProvider.trim().slice(0, 64) : undefined
  const rawMod = typeof raw.dshModel === 'string' ? raw.dshModel.trim().slice(0, 96) : undefined
  if (raw.clearDshModel === true) {
    out.dshProvider = ''
    out.dshModel = ''
  } else if (rawProv && rawMod) {
    out.dshProvider = rawProv
    out.dshModel = rawMod
  } else if (!hasSavedDshModel) {
    if (rawProv !== undefined) out.dshProvider = rawProv
    if (rawMod !== undefined) out.dshModel = rawMod
  }

  if (typeof raw.directModel === 'string' && raw.directModel.trim()) out.directModel = raw.directModel.trim().slice(0, 96)
  if (typeof raw.visionModel === 'string' && raw.visionModel.trim()) out.visionModel = raw.visionModel.trim().slice(0, 96)
  if (typeof raw.ttsEnabled === 'boolean') out.ttsEnabled = raw.ttsEnabled
  if (['fish-audio', 'browser-native', 'openai-compat', 'elevenlabs', 'volcengine'].includes(raw.ttsProvider)) {
    out.ttsProvider = raw.ttsProvider
  }
  if (typeof raw.ttsVoice === 'string') out.ttsVoice = raw.ttsVoice.trim().slice(0, 96)
  if (typeof raw.ttsVoiceZh === 'string') out.ttsVoiceZh = raw.ttsVoiceZh.trim().slice(0, 96)
  if (typeof raw.ttsVoiceJa === 'string') out.ttsVoiceJa = raw.ttsVoiceJa.trim().slice(0, 96)
  if (typeof raw.ttsVoiceEn === 'string') out.ttsVoiceEn = raw.ttsVoiceEn.trim().slice(0, 96)
  if (typeof raw.ttsSpeed === 'number' && Number.isFinite(raw.ttsSpeed)) {
    out.ttsSpeed = Math.max(0.6, Math.min(1.6, Number(raw.ttsSpeed.toFixed(2))))
  }
  if (['auto', 'zh', 'ja', 'en', 'zh-mixed', 'bilingual-zh-ja'].includes(raw.subtitleLanguage)) {
    out.subtitleLanguage = raw.subtitleLanguage
  }
  if (['follow-subtitle', 'zh', 'ja', 'en'].includes(raw.speechLanguage)) {
    out.speechLanguage = raw.speechLanguage
  }
  if (['fun-asr-nano', 'dsh-builtin-stt', 'mossland', 'local-faster-whisper', 'openai-compat', 'browser-native'].includes(raw.asrProvider)) {
    out.asrProvider = raw.asrProvider
  }
  if (typeof raw.mosslandModel === 'string' && raw.mosslandModel.trim()) {
    out.mosslandModel = raw.mosslandModel.trim().slice(0, 96)
  }
  if (typeof raw.semanticBargeInEnabled === 'boolean') out.semanticBargeInEnabled = raw.semanticBargeInEnabled
  if (typeof raw.vadThreshold === 'number' && Number.isFinite(raw.vadThreshold)) {
    out.vadThreshold = Math.max(0.004, Math.min(0.2, Number(raw.vadThreshold.toFixed(3))))
  }
  if (['active', 'balanced', 'quiet'].includes(raw.proactiveRestraint)) {
    out.proactiveRestraint = raw.proactiveRestraint
  }
  if (typeof raw.proactiveCooldownMs === 'number' && Number.isFinite(raw.proactiveCooldownMs)) {
    out.proactiveCooldownMs = Math.max(5000, Math.min(3600000, Math.round(raw.proactiveCooldownMs)))
  }
  if (typeof raw.doNotDisturb === 'boolean') out.doNotDisturb = raw.doNotDisturb
  if (typeof raw.dndStartHour === 'number' && Number.isFinite(raw.dndStartHour)) {
    out.dndStartHour = Math.max(0, Math.min(23, Math.floor(raw.dndStartHour)))
  }
  if (typeof raw.dndEndHour === 'number' && Number.isFinite(raw.dndEndHour)) {
    out.dndEndHour = Math.max(0, Math.min(23, Math.floor(raw.dndEndHour)))
  }
  if (typeof raw.screenObserveEnabled === 'boolean') out.screenObserveEnabled = raw.screenObserveEnabled
  if (typeof raw.videoCallEnabled === 'boolean') out.videoCallEnabled = raw.videoCallEnabled
  if (raw.cameraFps !== undefined && Number.isFinite(Number(raw.cameraFps))) {
    out.cameraFps = clampVisionFps(raw.cameraFps, DEFAULT_CAMERA_FPS)
  }
  if (raw.screenFps !== undefined && Number.isFinite(Number(raw.screenFps))) {
    out.screenFps = clampVisionFps(raw.screenFps, DEFAULT_SCREEN_FPS)
  }
  if (['auto', 'fast', 'high'].includes(raw.visionQualityMode)) {
    out.visionQualityMode = raw.visionQualityMode
  }
  if (typeof raw.visionMotionThreshold === 'number' && Number.isFinite(raw.visionMotionThreshold)) {
    out.visionMotionThreshold = Math.max(0.02, Math.min(0.3, Number(raw.visionMotionThreshold.toFixed(3))))
  }
  if (typeof raw.visionWatchPatrolIntervalMs === 'number' && Number.isFinite(raw.visionWatchPatrolIntervalMs)) {
    out.visionWatchPatrolIntervalMs = Math.max(500, Math.min(10_000, Math.round(raw.visionWatchPatrolIntervalMs)))
  }
  if (typeof raw.visionIdlePatrolIntervalMs === 'number' && Number.isFinite(raw.visionIdlePatrolIntervalMs)) {
    out.visionIdlePatrolIntervalMs = Math.max(3000, Math.min(60_000, Math.round(raw.visionIdlePatrolIntervalMs)))
  }
  if (typeof raw.contextMaxImages === 'number' && Number.isFinite(raw.contextMaxImages)) {
    out.contextMaxImages = Math.max(1, Math.min(200, Math.floor(raw.contextMaxImages)))
  }
  if (typeof raw.contextImagesUnlimited === 'boolean') out.contextImagesUnlimited = raw.contextImagesUnlimited
  if (Array.isArray(raw.subagentAllowedModels)) {
    out.subagentAllowedModels = dedupeModelPool(raw.subagentAllowedModels).slice(0, 32)
  }
  if (typeof raw.subagentAllowedModelsCustom === 'boolean') {
    out.subagentAllowedModelsCustom = raw.subagentAllowedModelsCustom
  }
  if (['strict-projection', 'local-workspace'].includes(raw.privacyProjectionMode)) {
    out.privacyProjectionMode = raw.privacyProjectionMode
  }
  if (['dialectical', 'prefer-reuse', 'prefer-new'].includes(raw.sessionReusePolicy)) {
    out.sessionReusePolicy = raw.sessionReusePolicy
  }
  if (typeof raw.ephemeralArchiveIdleGraceMs === 'number' && Number.isFinite(raw.ephemeralArchiveIdleGraceMs)) {
    out.ephemeralArchiveIdleGraceMs = Math.max(0, Math.min(86_400_000, Math.floor(raw.ephemeralArchiveIdleGraceMs)))
  }
  if (typeof raw.defaultWorkspaceId === 'string') {
    out.defaultWorkspaceId = raw.defaultWorkspaceId.trim().slice(0, 128)
  }
  if (Array.isArray(raw.allowedWorkspaceIds)) {
    out.allowedWorkspaceIds = [
      ...new Set(
        raw.allowedWorkspaceIds
          .filter((x) => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 128)),
      ),
    ].slice(0, 64)
  }
  if (typeof raw.amadeusPermissionPreset === 'string') {
    out.amadeusPermissionPreset = raw.amadeusPermissionPreset.trim().slice(0, 64)
  }
  if (typeof raw.personaName === 'string' && raw.personaName.trim()) {
    out.personaName = redactSecretTokens(raw.personaName.trim()).slice(0, 64)
  }
  if (typeof raw.personaStyle === 'string') {
    const trimmedPersona = raw.personaStyle.trim()
    /* RP-1: Remove legacy 600-char truncation cap; redact ALL secret patterns aligned with PersonaAuthority before saving. */
    const scrubbedPersona = redactSecretTokens(trimmedPersona).replace(
      /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+)/gi,
      '[REDACTED]',
    )
    out.personaStyle = scrubbedPersona
      ? scrubbedPersona.slice(0, 131072)
      : DEFAULT_AMADEUS_ROLEPLAY_PROMPT
  }
  if (typeof raw.okabeMode === 'boolean') out.okabeMode = raw.okabeMode
  if (typeof raw.userAddressName === 'string') out.userAddressName = redactSecretTokens(raw.userAddressName.trim()).slice(0, 64)
  if (typeof raw.relationshipStage === 'number' && Number.isFinite(raw.relationshipStage)) {
    out.relationshipStage = Math.max(1, Math.min(3, Math.floor(raw.relationshipStage)))
  }
  return { patch: out, rejectedSecretFields }
}

function loadPersistedSettingsSafe(resolvedPath, initialSettings = null) {
  let merged = { ...DEFAULT_PERSISTED_SETTINGS }
  if (initialSettings && typeof initialSettings === 'object') {
    const { patch } = inspectAndSanitizeSettingsPatch(initialSettings, merged)
    merged = { ...merged, ...patch }
  }
  if (!resolvedPath) return merged
  try {
    if (!existsSync(resolvedPath)) return merged
    const parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'))
    const { patch } = inspectAndSanitizeSettingsPatch(parsed, merged)
    return { ...merged, ...patch }
  } catch {
    return merged
  }
}

function savePersistedSettingsFileSafe(settings, resolvedPath) {
  const clean = { ...DEFAULT_PERSISTED_SETTINGS, ...inspectAndSanitizeSettingsPatch(settings, DEFAULT_PERSISTED_SETTINGS).patch }
  if (!resolvedPath) {
    return { ok: true, wroteFile: false, settings: clean, path: null }
  }
  try {
    mkdirSync(dirname(resolvedPath), { recursive: true })
    writeFileSync(resolvedPath, JSON.stringify(clean, null, 2), 'utf8')
    return { ok: true, wroteFile: true, settings: clean, path: resolvedPath }
  } catch (err) {
    return { ok: false, wroteFile: false, settings: clean, path: resolvedPath, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Reads local machine-only secrets and asset paths from outside the Git repo & plugin source.
 * Secrets are assembled ONLY inside Host capability calls and NEVER returned to browser, logs, or Workspace.
 */
function loadLocalConfigSafe() {
  try {
    const p = getLocalSecretsPath()
    if (!existsSync(p)) return {}
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return {}
  }
}

let live2dInspectCache = { key: '', at: 0, value: null }

function inspectLocalLive2d(localCfg) {
  const rootDir = localCfg?.live2d?.rootDir
  const modelFile = localCfg?.live2d?.modelFile || '红莉栖.model3.json'
  const cacheKey = `${typeof rootDir === 'string' ? rootDir : ''}|${modelFile}`
  const nowTs = Date.now()
  if (live2dInspectCache.value && live2dInspectCache.key === cacheKey && nowTs - live2dInspectCache.at < 30_000) {
    return live2dInspectCache.value
  }
  const cacheAndReturn = (val) => {
    live2dInspectCache = { key: cacheKey, at: nowTs, value: val }
    return val
  }
  if (typeof rootDir !== 'string' || !existsSync(rootDir)) {
    return cacheAndReturn({ ready: false, rootDir: null, modelFile: null, expressions: [], motions: [] })
  }
  const vendorDir = join(rootDir, 'vendor')
  const modelDir = join(rootDir, 'live2d')
  const modelJsonPath = join(modelDir, modelFile)
  const hasVendor =
    existsSync(join(vendorDir, 'pixi.min.js')) &&
    existsSync(join(vendorDir, 'live2dcubismcore.min.js')) &&
    existsSync(join(vendorDir, 'cubism4.min.js'))
  if (!hasVendor || !existsSync(modelJsonPath)) {
    return cacheAndReturn({ ready: false, rootDir, modelFile, expressions: [], motions: [] })
  }
  let expressions = []
  let motions = []
  try {
    const parsed = JSON.parse(readFileSync(modelJsonPath, 'utf8'))
    expressions = (parsed?.FileReferences?.Expressions ?? []).map((e) => e.Name).filter(Boolean)
    motions = Object.keys(parsed?.FileReferences?.Motions ?? {})
  } catch {
    /* ignore malformed model3.json */
  }
  return cacheAndReturn({ ready: true, rootDir, vendorDir, modelDir, modelFile, expressions, motions })
}

function safeResolveUnder(baseDir, relPath) {
  if (typeof baseDir !== 'string' || !baseDir) return null
  const decoded = decodeURIComponent(relPath).replace(/^\/+/, '')
  const resolvedBase = resolve(baseDir)
  const target = resolve(resolvedBase, decoded)
  if (target !== resolvedBase && !target.startsWith(resolvedBase + sep)) return null
  return target
}

function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Request body exceeds limit'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolvePromise(text.length > 0 ? JSON.parse(text) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })
  res.end(body)
}

function writeSse(res, eventName, data, seq = null) {
  if (res.writableEnded || res.destroyed) return false
  try {
    const idPrefix = typeof seq === 'number' && Number.isInteger(seq) && seq > 0 ? `id: ${seq}\n` : ''
    res.write(`${idPrefix}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
    return true
  } catch {
    return false
  }
}

function detectEmotion(userText, replyText = '') {
  const combined = `${userText} ${replyText}`
  if (/打断|停|先别|等等|不对|stop|什么\?|真的假的/i.test(userText)) return 'surprised'
  if (/害羞|脸红|喜欢你|夸|可爱|傲娇|笨蛋|变态/i.test(combined)) return 'shy'
  if (/生气|讨厌|可恶|气死|笨/i.test(combined)) return 'anger'
  if (/哈哈|太好了|开心|棒|谢谢|nice|great|awesome|笑/i.test(combined)) return 'happy'
  if (/担心|难过|累|压力|抱歉|sorry|sad/i.test(combined)) return 'sadness'
  if (/bug|报错|故障|麻烦/i.test(combined)) return 'concerned'
  if (/分析|原理|架构|代码|计划|排查|设计|看看|画面/i.test(combined)) return 'focused'
  return 'neutral'
}

/* M2-G1: VALID_EXPRESSIONS, VALID_MOTIONS, BARE_AVATAR_TAG_RE, createAvatarTagFilter, EMOTION_TO_LIVE2D moved to single-source bundles/amadeus/components/output/speaker/speech-sanitizer.js */

function rankDshModels(models) {
  if (!Array.isArray(models) || models.length === 0) return []
  const score = (m) => {
    let s = 0
    if (/account/i.test(m.provider)) s += 100
    if (/deepseek-flash/i.test(m.model)) s += 50
    if (/flash/i.test(m.model)) s += 20
    if (m.supportsImage) s += 10
    return s
  }
  return [...models].sort((a, b) => score(b) - score(a))
}

function chooseDefaultDshModel(models) {
  const ranked = rankDshModels(models)
  return ranked[0] ?? null
}

function chooseVisionDshModel(models) {
  const ranked = rankDshModels(models.filter((m) => m.supportsImage || /flash|vision|vl/i.test(m.model)))
  return ranked[0] ?? null
}

export async function createStudioBridge({
  amadeus,
  voiceControllerGetter,
  avatarControllerGetter,
  chatLedgerPath,
  settingsPath,
  knowledgeIndexPath,
  storedWorkPath,
  ephemeralSessionsPath,
  readNativeSubagentPool,
  dshHome,
  taskReadStatePath,
  watchPolicyPath,
  realtimeSpacingMs = 1200,
  initialSettings,
  configEditorGetter,
  configEntryId = 'amadeus-live-studio',
  controlPlaneAdapter,
  proactiveAggregateWindowMs = 900,
  reactBackoffBaseMs = 2000,
  reactWatchdogIntervalMs = 5000,
  proactiveVisionCooldownMs = 8000,
  stalePlaybackTimeoutMs = 12000,
  retryBackoffMs = [800, 2000],
  eventPipelinePath = null,
  eventPipelineMaxEvents = 500,
  sseHeartbeatMs = 20000,
  standingIntentionsPath = null,
  durableExecutionPath = null,
  dynamicComponentsPath = null,
  sessionBindingsPath = null,
  recoveryBackoffMs = null,
  routerWhenIdleTimeoutMs = 60_000,
  nativeAgentsService = null,
  continuityPulseConfig = null,
  watchdogIntervalMs = 15000,
  enableBackgroundLoops = !process.env.VITEST,
  screenCaptureFn = null,
  videoCaptureFn = null,
  allowedSpeechClassifications = [
    'local-text',
    'speech-transcript',
    'speech-intent',
    'vision-summary',
    'dsh-task-result',
    'shared-workspace-fact',
    'memory-recall',
    'knowledge-hit',
    'dsh-checkpoint',
    'dsh-activity-progress',
  ],
}) {
  const getPromptBuilder = () =>
    amadeus.getRuntimeHandle('cognition:prompt-builder') ?? buildDefaultSpeechPrompt

  const sseClients = new Set()
  const activeWsSockets = new Set()
  const activeControllers = new Set()
  const activeScreenChildProcs = new Set()
  const activeVideoChildProcs = new Set()
  const chatLedger = createChatLedger({ ledgerPath: chatLedgerPath, maxInMemory: 1000 })
  const knowledgeIndex = createGlobalKnowledgeIndex({ indexPath: knowledgeIndexPath })
  const resolvedTaskReadStatePath =
    typeof taskReadStatePath === 'string' && taskReadStatePath.trim().length > 0
      ? taskReadStatePath.trim()
      : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-task-read-state.json')
  const loadTaskReadStateSafe = () => {
    try {
      if (existsSync(resolvedTaskReadStatePath)) {
        const parsed = JSON.parse(readFileSync(resolvedTaskReadStatePath, 'utf8'))
        if (parsed && typeof parsed.readIds === 'object' && parsed.readIds) {
          return { schemaVersion: 1, readIds: { ...parsed.readIds } }
        }
      }
    } catch {}
    return { schemaVersion: 1, readIds: {} }
  }
  const taskReadState = loadTaskReadStateSafe()
  const resolvedWatchPolicyPath =
    typeof watchPolicyPath === 'string' && watchPolicyPath.trim().length > 0
      ? watchPolicyPath.trim()
      : process.env.AMADEUS_WATCH_POLICY_PATH && process.env.AMADEUS_WATCH_POLICY_PATH.trim().length > 0
        ? process.env.AMADEUS_WATCH_POLICY_PATH.trim()
        : process.env.VITEST
          ? null
          : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-watch-policies.json')
  const watchPolicyCtrl = createWatchPolicyController({
    amadeus,
    filePath: resolvedWatchPolicyPath,
    redactSecretTokens,
    listDshTasksSafe: () => listDshTasksSafe(),
    broadcastState: () => broadcastEvent('state', buildSanitizedState()),
  })
  const watchPolicies = watchPolicyCtrl.watchPolicies
  const quarantinedWatchPolicies = watchPolicyCtrl.quarantinedWatchPolicies
  const saveWatchPoliciesSafe = watchPolicyCtrl.saveSafe
  const listWatchPoliciesSnapshot = watchPolicyCtrl.listSnapshot
  const upsertWatchPolicy = watchPolicyCtrl.upsert
  const removeWatchPolicy = watchPolicyCtrl.remove
  const saveTaskReadStateSafe = () => {
    try {
      mkdirSync(dirname(resolvedTaskReadStatePath), { recursive: true })
      writeFileSync(resolvedTaskReadStatePath, JSON.stringify(taskReadState, null, 2), 'utf8')
    } catch {}
  }
  const markTaskRead = ({ id, goalId, sessionId } = {}) => {
    const now = Date.now()
    const keys = []
    if (typeof id === 'string' && id.trim()) keys.push(id.trim())
    if (typeof goalId === 'string' && goalId.trim()) keys.push(`goal:${goalId.trim()}`)
    if (typeof sessionId === 'string' && sessionId.trim()) {
      keys.push(`sess:${sessionId.trim()}`)
    }
    for (const k of keys) {
      taskReadState.readIds[k] = now
    }
    const allKeys = Object.keys(taskReadState.readIds)
    if (allKeys.length > 400) {
      allKeys.sort((a, b) => (taskReadState.readIds[a] || 0) - (taskReadState.readIds[b] || 0))
      for (const old of allKeys.slice(0, allKeys.length - 400)) delete taskReadState.readIds[old]
    }
    saveTaskReadStateSafe()
    return { ok: true, readAt: now, readTaskIds: { ...taskReadState.readIds } }
  }
  let clientAudioDiagnostics = {
    micActive: false,
    trackReadyState: 'none',
    audioCtxState: 'unknown',
    sampleRate: 0,
    rmsCurrent: 0,
    rmsPeak: 0,
    vadThreshold: 0.012,
    vadTriggeredCount: 0,
    echoGateDroppedCount: 0,
    asrFramesSent: 0,
    lastAsrText: '',
    chatTurnsTriggered: 0,
    isSpeaking: false,
    isThinking: false,
    watchdogHeals: 0,
    wsState: 'closed',
    lastError: null,
    updatedAt: 0,
  }
  const announcedTaskIds = new Set()
  const sensoryProactiveLog = []
  const cognitiveEventLog = []
  /* M2-G1/G2: Single-source 3-layer front-end anti-noise pipeline (L1 AEC/TTS echo guard + L2 near-field voice filter). */
  const ttsEchoGuard = createTtsEchoGuard()
  const antiNoisePipeline = createAntiNoisePipeline({ echoGuard: ttsEchoGuard })
  const registerTtsEchoRef = (opts) => antiNoisePipeline.registerTtsEchoRef(opts)
  const isSelfTtsEcho = (candidateText) => antiNoisePipeline.isSelfTtsEcho(candidateText)
  const evaluateStreamAsrGuard = ({ channel = 'asr-stream', sessionId = '', asrStage = null, text = '', resObj = null, meta = {} } = {}) => {
    const probe = String(text || '').trim()
    const halSkipped = Boolean(resObj?.hallucinationSkipped)
    if (halSkipped || (Boolean(resObj?.filtered) && !resObj?.silenceSkipped && probe.length === 0 && resObj?.overlapType === 'hallucination-filtered')) {
      if (halSkipped) {
        if (typeof asrStage?.resetStream === 'function' && sessionId) asrStage.resetStream(sessionId)
        console.info(
          `[Amadeus][asr-guard] ${channel} rejected: reason=hallucination-guard unitsPerSec=${resObj?.unitsPerSec ?? 0} voicedMs=${resObj?.voicedMs ?? 'na'} rms=${resObj?.rms ?? meta?.rms ?? 'na'}`,
        )
        return { rejected: true, reason: 'hallucination-guard', hallucinationSkipped: true, echoFiltered: false, filtered: true }
      }
    }
    if (!probe) return { rejected: false }
    const verdict = antiNoisePipeline.evaluate({
      text: probe,
      rms: typeof meta?.rms === 'number' ? meta.rms : typeof resObj?.rms === 'number' ? resObj.rms : null,
      snrDb: typeof meta?.snrDb === 'number' ? meta.snrDb : null,
      speechConfidence: typeof meta?.speechConfidence === 'number' ? meta.speechConfidence : null,
      isSpeaking: Boolean(meta?.isSpeaking || foregroundPlaybackActive),
      aecSuppressed: meta?.aecSuppressed === true,
      echoSimilarity: typeof meta?.echoSimilarity === 'number' ? meta.echoSimilarity : null,
    })
    if (!verdict.accepted) {
      if (typeof asrStage?.resetStream === 'function' && sessionId) asrStage.resetStream(sessionId)
      console.info(
        `[Amadeus][asr-guard] ${channel} rejected: reason=${verdict.reason} unitsPerSec=${resObj?.unitsPerSec ?? 0} voicedMs=${resObj?.voicedMs ?? 'na'} rms=${resObj?.rms ?? meta?.rms ?? 'na'}`,
      )
      return {
        rejected: true,
        reason: verdict.reason,
        hallucinationSkipped: verdict.reason === 'asr-hallucination-phrase',
        echoFiltered: verdict.layer === 'l1-aec-echo',
        filtered: true,
        antiNoiseLayer: verdict.layer,
      }
    }
    return { rejected: false }
  }
  const visualProactiveState = {
    screen: { lastHash: null, lastSample: null, lastVisionAt: 0, lastSummary: null },
    video: { lastHash: null, lastSample: null, lastVisionAt: 0, lastSummary: null },
  }
  let restoredFocusCount = 0
  let unregLedgerParticipant = null
  let unregKnowledgeParticipant = null
  const makeWsEnvelope = ({ messageId, correlationId, participantId, generation, nowMs, ttlMs = 120_000, kind, classification, provenance, payload }) => ({
    protocolVersion: '1.0.0', messageId, correlationId, causationId: null, participantId,
    principalId: amadeus.principalId, sessionId: null, personaId: amadeus.personaId,
    generation: typeof generation === 'number' ? generation : amadeus.currentGeneration(),
    taskId: null, taskRevision: null, frameRevision: amadeus.workspace.snapshot().frameRevision,
    occurredAt: nowMs, recordedAt: nowMs, expiresAt: nowMs + ttlMs, kind, classification, provenance, payload,
  })
  try {
    if (amadeus.workspace && typeof amadeus.workspace.registerParticipant === 'function') {
      const regLedger = amadeus.workspace.registerParticipant({
        participantId: 'amadeus-chat-ledger',
        principalId: amadeus.principalId,
        allowedClassifications: ['shared-workspace-fact', 'memory-recall', 'local-text'],
        audienceScopes: ['local-avatar'],
        supportedOps: ['context'],
        maxPending: 8,
        maxPayloadBytes: 4096,
      })
      unregLedgerParticipant = typeof regLedger === 'function' ? regLedger : regLedger?.value ?? null
      const regKb = amadeus.workspace.registerParticipant({
        participantId: 'amadeus-knowledge-index',
        principalId: amadeus.principalId,
        allowedClassifications: ['knowledge-hit', 'shared-workspace-fact'],
        audienceScopes: ['local-avatar'],
        supportedOps: ['context'],
        maxPending: 8,
        maxPayloadBytes: 4096,
      })
      unregKnowledgeParticipant = typeof regKb === 'function' ? regKb : regKb?.value ?? null
      const bootTiered = chatLedger.buildTieredContext({ rawLimit: 28, recallLimit: 0 })
      if (bootTiered.totalPersisted > 0 && typeof amadeus.workspace.submitSituationItem === 'function') {
        const topicsText =
          bootTiered.latestTopics.length > 0
            ? bootTiered.latestTopics.join(' | ')
            : bootTiered.recentMessages
                .slice(-2)
                .map((m) => m.content.slice(0, 80))
                .join(' | ')
        const nowMs = Date.now()
        const restoreRes = amadeus.workspace.submitSituationItem(
          makeWsEnvelope({
            messageId: `ledger-restore-${nowMs}`, correlationId: `ledger-boot-${nowMs}`, participantId: 'amadeus-chat-ledger',
            nowMs, ttlMs: 6 * 3600_000, kind: 'context', classification: 'shared-workspace-fact',
            provenance: { kind: 'fact', originId: 'amadeus-chat-ledger', evidenceIds: bootTiered.recentMessages.slice(-4).map((m) => m.entryId), summary: `已跨重启恢复 ${bootTiered.totalPersisted} 条历史对话，近期焦点：${redactSecretTokens(topicsText).slice(0, 220)}`, confidence: 1 },
            payload: { itemId: `ledger-focus-${nowMs}`, subject: 'restored-conversation-continuity', validFrom: nowMs, validUntil: nowMs + 6 * 3600_000, status: 'active' },
          }),
          nowMs,
        )
        if (restoreRes?.ok) restoredFocusCount += 1
      }
    }
  } catch {
    /* non-fatal if minimal mock workspace omits participant registration */
  }
  let lastUserVoiceAt = 0
  let screenObserveTimer = null
  let screenObserveActive = false
  let screenSessionToken = 0
  let screenAbortCtrl = null
  let screenCaptureInFlight = false
  let screenTotalCaptured = 0
  let screenLastCapturedAt = 0
  let lastScreenObservedHash = null
  let lastScreenSummary = null
  let videoObserveTimer = null
  let videoObserveActive = false
  let videoSessionToken = 0
  let videoAbortCtrl = null
  let videoCaptureInFlight = false
  let videoTotalCaptured = 0
  let videoLastCapturedAt = 0
  let pendingProactiveBatch = []
  let proactiveFlushTimer = null
  let proactiveSeq = 0
  /* Single-path leased audio playback arbitration between Main UI and Independent Desk-Pet (Spec 016). */
  const audioArbitrator = createAudioArbitrator({
    leaseTtlMs: 15_000,
    onOwnerChange(info) {
      broadcastEvent('audio_owner', {
        ok: true,
        audioOwnerClientId: info.audioOwnerClientId,
        audioOwnerRole: info.role,
      })
    },
  })
  const getAudioOwnerSnapshot = (preferredClientId = null, preferredRole = 'main') => {
    const res = audioArbitrator.resolveOwner({ preferredClientId, preferredRole })
    return { clientId: res.audioOwnerClientId, role: res.role }
  }
  const claimAudioOwner = ({ clientId, role = 'main', force = false } = {}) => {
    const cleanId = typeof clientId === 'string' && clientId.trim() ? clientId.trim().slice(0, 96) : ''
    const cleanRole = role === 'pet' ? 'pet' : 'main'
    const petRunning = Boolean(petChildProc && !petChildProc.killed)
    const effectiveForce = Boolean(force) || (cleanRole === 'main' && !petRunning)
    const out = audioArbitrator.claim({ clientId: cleanId, role: cleanRole, force: effectiveForce })
    return {
      ok: true,
      audioOwnerClientId: out.audioOwnerClientId,
      audioOwnerRole: out.role,
      isOwner: Boolean(cleanId && out.audioOwnerClientId === cleanId),
      reclaimedExpired: Boolean(out.reclaimedExpired),
    }
  }

  /* Unified single SpeechOutputPipeline (passive chat + proactive speech convergence + strict idempotent dedup lock). */
  const translateClauseViaModel = async ({ text, sourceLanguage = 'zh', targetLanguage = 'ja', signal } = {}) => {
    const clean = String(text || '').trim()
    if (!clean || targetLanguage === sourceLanguage) return clean
    /* Milestone 1.3 Layer 1: NEVER send pure punctuation/symbols/digits to translator model! */
    if (!hasTranslatableSpeechContent(clean)) return ''
    const langLabel = targetLanguage === 'ja' ? '自然口语日语（不要罗马音和括号注释）' : targetLanguage === 'en' ? 'natural spoken English' : '自然中文口语'
    const ac = new AbortController()
    const tm = setTimeout(() => ac.abort('dual-track-translate-timeout'), 3500)
    const onParentAbort = () => ac.abort('parent-aborted')
    if (signal) {
      if (signal.aborted) ac.abort('parent-aborted')
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    try {
      const r = await runBoundedModelText({
        system: `你是实时双轨语音翻译器。将输入句子直接翻译为${langLabel}，只输出目标语言译文正文，绝不输出任何中文或英文解释、元提示、引号或追问；若输入不含可翻译的自然语言文本，严格返回空字符串。`,
        userText: clean,
        maxTokens: 160,
        llmCfg: lastLlmConfig,
        signal: ac.signal,
      })
      const candidate = r.ok && r.text ? stripAvatarControlTags(r.text).trim() : ''
      if (!candidate || !hasTranslatableSpeechContent(candidate) || isTranslationMetaReply(candidate, targetLanguage)) {
        return ''
      }
      return candidate
    } catch {
      return ''
    } finally {
      clearTimeout(tm)
      if (signal) {
        try { signal.removeEventListener('abort', onParentAbort) } catch {}
      }
    }
  }

  const speechOutputPipeline = createSpeechOutputPipeline({
    getSettings: () => persistedSettings,
    resolveAudioOwner: (preferredClientId, preferredRole) => getAudioOwnerSnapshot(preferredClientId, preferredRole),
    translateClause: translateClauseViaModel,
  })

  /* Sub-agent Model Pool Router (aligned with DSH native subagent-model-selection-settings) & Ephemeral Auto-Archive Registry. */
  const resolvedWorkPathForEphemeral = resolveStoredWorkPath(storedWorkPath)
  const ephemeralRegistryPath =
    typeof ephemeralSessionsPath === 'string'
      ? ephemeralSessionsPath
      : resolvedWorkPathForEphemeral
        ? join(dirname(resolvedWorkPathForEphemeral), 'amadeus-ephemeral-sessions.json')
        : null
  const ephemeralSessionRegistry = createEphemeralSessionRegistry({ filePath: ephemeralRegistryPath })
  let cachedDshModelsForRouter = []
  const subagentModelRouter = createSubagentModelPoolRouter({
    getSettings: () => persistedSettings,
    getNativePool: () =>
      typeof readNativeSubagentPool === 'function'
        ? readNativeSubagentPool()
        : readDshNativeSubagentAllowedModels({ dshHome }),
    getAllDshModels: () => cachedDshModelsForRouter,
  })

  const isProtectedRouterSid = (sid) => {
    const clean = String(sid || '').trim()
    if (!clean) return false
    if (typeof amadeus.isProtectedRouterSession === 'function' && amadeus.isProtectedRouterSession(clean)) {
      return true
    }
    try {
      if (typeof nativeRouter !== 'undefined' && nativeRouter && nativeRouter.sessionId === clean) return true
    } catch {
      /* nativeRouter not yet initialized */
    }
    return false
  }

  const hasActiveEphemeralRef = (sid) => {
    if (typeof amadeus.hasActivePoolSessionId === 'function' && amadeus.hasActivePoolSessionId(sid)) return true
    if (typeof amadeus.workspace?.listAdoptedCommitments === 'function' && amadeus.workspace.listAdoptedCommitments().some((c) => c && c.status !== 'completed' && c.status !== 'cancelled' && c.boundSessionId === sid)) return true
    if (typeof amadeus.threadSubscriptions?.listAllSubscriptions === 'function' && amadeus.threadSubscriptions.listAllSubscriptions().some((s) => s && s.active && (s.workerId === sid || s.workerId === `session:${sid}`))) return true
    if (typeof amadeus.listPendingApprovals === 'function' && amadeus.listPendingApprovals().some((a) => a && a.sessionId === sid)) return true
    if (typeof amadeus.listPendingUserQuestions === 'function' && amadeus.listPendingUserQuestions().some((q) => q && q.sessionId === sid)) return true
    if (typeof amadeus.listPendingCheckpoints === 'function' && amadeus.listPendingCheckpoints().some((cp) => cp && cp.sessionId === sid)) return true
    if (typeof amadeus.listDshTasks === 'function' && amadeus.listDshTasks().some((t) => t && t.sessionId === sid && t.status === 'completed' && !taskReadState.readIds[t.taskId])) return true
    return false
  }

  const maybeAutoArchiveEphemeralSession = async ({
    sessionId,
    conclusionWritten = false,
    needsHumanApproval = false,
    reason = 'ephemeral-completed-conclusion-persisted',
  } = {}) => {
    if (isProtectedRouterSid(sessionId)) {
      return {
        ok: false,
        archived: false,
        sessionId: String(sessionId || ''),
        code: 'protected-router-session',
        message: 'R-5: 机械拒绝归档当前活跃的 amadeus-router 主会话',
      }
    }
    const resArch = await ephemeralSessionRegistry.autoArchiveIfEligible({
      sessionId,
      conclusionWritten,
      needsHumanApproval,
      hasActiveReference: hasActiveEphemeralRef,
      idleGraceMs: typeof persistedSettings.ephemeralArchiveIdleGraceMs === 'number' ? persistedSettings.ephemeralArchiveIdleGraceMs : 30 * 60_000,
      reason,
      archiveFn:
        typeof amadeus.archiveDshSession === 'function'
          ? (sid, opts) => amadeus.archiveDshSession(sid, opts)
          : null,
    })
    if (resArch.archived && !resArch.alreadyArchived) {
      broadcastEvent('session_auto_archived', {
        sessionId: resArch.sessionId,
        routedModel: resArch.record?.routedModel || null,
        reason,
        archivedAt: resArch.record?.archivedAt || Date.now(),
      })
      if (typeof amadeus.publishSharedWorkspaceFact === 'function') {
        amadeus.publishSharedWorkspaceFact({
          originSessionId: resArch.sessionId,
          title: `临时会话自动归档:${resArch.record?.title || resArch.sessionId}`,
          summary: `Amadeus 临时子会话 ${resArch.sessionId} 已完成并回写结论，按规则自动归档（routedModel=${resArch.record?.routedModel ? `${resArch.record.routedModel.provider}/${resArch.record.routedModel.model}` : 'default'}）。`,
          classification: 'session-lifecycle',
        })
      }
    }
    return resArch
  }
  let videoActiveIntervalMs = fpsToIntervalMs(DEFAULT_CAMERA_FPS, DEFAULT_CAMERA_FPS)
  let screenActiveIntervalMs = fpsToIntervalMs(DEFAULT_SCREEN_FPS, DEFAULT_SCREEN_FPS)
  let lastPropagatedCameraFps = DEFAULT_CAMERA_FPS
  let lastPropagatedScreenFps = DEFAULT_SCREEN_FPS
  let activeVideoRunnerFn = null
  let activeScreenRunnerFn = null
  /* Strictly isolated volatile visual frame buffers per channel: camera frames NEVER evict screen frames. */
  const cameraFrameBuffer = []
  const screenFrameBuffer = []
  const uploadedFrameBuffer = []
  const getVisualBufferCap = () => {
    if (persistedSettings.contextImagesUnlimited) return 64
    const configured = Number(persistedSettings.contextMaxImages)
    return Number.isFinite(configured) && configured >= 1 ? Math.max(3, Math.min(200, Math.floor(configured))) : 10
  }
  const visualStreamNode = createVisualStreamNode({
    nodeId: 'node.visual.streams',
    defaultQuality: 'auto',
    onCancelAndDrain: () => {
      cameraFrameBuffer.length = 0
      screenFrameBuffer.length = 0
    },
  })
  /* Milestone 1: Persisted StandingIntentions, bounded 2-retry + half-open socket recovery, Watchdog & NativeRouterAgent. */
  const resolvedStandingIntentionsPath =
    typeof standingIntentionsPath === 'string' && standingIntentionsPath.trim().length > 0
      ? standingIntentionsPath.trim()
      : process.env.VITEST
        ? null
        : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-standing-intentions.json')
  const standingIntentionStore =
    typeof amadeus.createStandingIntentionStore === 'function'
      ? amadeus.createStandingIntentionStore({ filePath: resolvedStandingIntentionsPath || undefined, maxItems: 24 })
      : (() => {
          const arr = []
          return {
            upsert({ watchId, triggerCondition, intentionText }) {
              const wid = String(watchId || '').trim(), txt = String(intentionText || '').trim()
              if (!wid || !txt) return null
              const idx = arr.findIndex((x) => x.watchId === wid)
              const rec = { intentionId: idx >= 0 ? arr[idx].intentionId : `int-${Date.now()}-${arr.length + 1}`, watchId: wid, triggerCondition: String(triggerCondition || '').trim(), intentionText: txt.slice(0, 320), createdAt: Date.now() }
              if (idx >= 0) arr[idx] = rec; else { arr.push(rec); while (arr.length > 24) arr.shift() }
              return rec
            },
            remove(watchId = '') { const wid = String(watchId || '').trim(); if (!wid) { arr.length = 0; return } for (let i = arr.length - 1; i >= 0; i -= 1) if (arr[i].watchId === wid) arr.splice(i, 1) },
            list: () => [...arr],
            matchByWatchIds: (ids) => arr.filter((x) => ids.includes(x.watchId)),
          }
        })()
  const getStandingIntentions = () => standingIntentionStore.list()
  const upsertStandingIntention = (input) => {
    const wid = String(input?.watchId || '').trim()
    const txt = String(input?.intentionText || '').trim()
    if (!wid || !txt) return null
    /* G1 Single Authority: GW adoptCommitment MUST approve BEFORE writing standingIntentionStore! */
    if (amadeus.workspace && typeof amadeus.workspace.adoptCommitment === 'function') {
      const gwRes = amadeus.workspace.adoptCommitment({
        commitmentId: `watch-cmt:${wid}`,
        summary: `${input?.triggerCondition ? `${input.triggerCondition} -> ` : ''}${txt}`.slice(0, 220),
        nowMs: Date.now(),
      })
      if (!gwRes.ok) return null
    }
    return standingIntentionStore.upsert(input)
  }
  const removeStandingIntention = (watchId = '') => {
    const wid = String(watchId || '').trim()
    const targets = wid ? [wid] : standingIntentionStore.list().map((x) => x.watchId).filter(Boolean)
    standingIntentionStore.remove(wid)
    const stopFn =
      typeof amadeus.stopCommitment === 'function'
        ? (cid, reason, now) => amadeus.stopCommitment(cid, reason, now)
        : amadeus.workspace && typeof amadeus.workspace.stopCommitment === 'function'
          ? (cid, reason, now) => amadeus.workspace.stopCommitment(cid, reason, now)
          : null
    if (stopFn) {
      for (const id of targets) {
        try {
          stopFn(`watch-cmt:${id}`, 'watch-intention-removed', Date.now())
        } catch {}
      }
    }
  }
  /* Milestone 1.4: Write-ahead DurableExecutionStore aligned with dsh-superagent (000/001/003) —
   * persists durable works, Stored Outbox, ALL pure visual watches (even without standingIntention), and duplexStreamMode. */
  const resolvedDurableExecutionPath =
    typeof durableExecutionPath === 'string' && durableExecutionPath.trim().length > 0
      ? durableExecutionPath.trim()
      : process.env.VITEST
        ? null
        : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-durable-execution.json')
  const durableExecutionStore =
    typeof amadeus.configureDurableExecutionStore === 'function'
      ? amadeus.configureDurableExecutionStore({
          ...(resolvedDurableExecutionPath ? { filePath: resolvedDurableExecutionPath } : {}),
        })
      : typeof amadeus.getDurableExecutionStore === 'function'
        ? amadeus.getDurableExecutionStore()
        : null
  if (durableExecutionStore && typeof durableExecutionStore.pruneStaleOutboxOnBoot === 'function') {
    try {
      durableExecutionStore.pruneStaleOutboxOnBoot()
    } catch {}
  }
  /* M2-G1 Final Closure: Host-resident Dynamic Components Store & 3-class SessionBindingRegistry. */
  const resolvedDynamicComponentsPath =
    typeof dynamicComponentsPath === 'string' && dynamicComponentsPath.trim().length > 0
      ? dynamicComponentsPath.trim()
      : process.env.VITEST
        ? null
        : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-dynamic-components.json')
  if (resolvedDynamicComponentsPath && typeof amadeus.configureDynamicComponentsStore === 'function') {
    try {
      amadeus.configureDynamicComponentsStore({ filePath: resolvedDynamicComponentsPath })
    } catch {}
  }
  const resolvedSessionBindingsPath =
    typeof sessionBindingsPath === 'string' && sessionBindingsPath.trim().length > 0
      ? sessionBindingsPath.trim()
      : process.env.VITEST
        ? null
        : join(process.env.DSH_HOME || '~/.dsh', 'amadeus-session-bindings.json')
  if (resolvedSessionBindingsPath && typeof amadeus.configureSessionBindingRegistry === 'function') {
    try {
      amadeus.configureSessionBindingRegistry({ filePath: resolvedSessionBindingsPath })
    } catch {}
  }
  const hydratedWatchIds = new Set()
  if (durableExecutionStore && typeof durableExecutionStore.listWatches === 'function') {
    for (const persistedWatch of durableExecutionStore.listWatches()) {
      if (persistedWatch && persistedWatch.watchId && persistedWatch.condition) {
        hydratedWatchIds.add(persistedWatch.watchId)
        await visualStreamNode
          .control({
            action: 'modulatePolicy',
            requestMessageId: `boot-rehydrate-durable-watch-${persistedWatch.watchId}`,
            policy: {
              addWatch: {
                watchId: persistedWatch.watchId,
                stream: persistedWatch.stream || 'all',
                condition: persistedWatch.condition,
                ...(persistedWatch.qualityHint ? { qualityHint: persistedWatch.qualityHint } : {}),
              },
            },
          })
          .catch(() => {})
      }
    }
  }
  /* Milestone 1.3: Re-hydrate persisted standingIntentions back into visualStreamNode on boot so restart NEVER leaves
   * orphaned standingIntentions with empty activeVisualWatches! */
  for (const seeded of getStandingIntentions()) {
    if (seeded && seeded.watchId && amadeus.workspace && typeof amadeus.workspace.adoptCommitment === 'function') {
      try {
        amadeus.workspace.adoptCommitment({
          commitmentId: `watch-cmt:${seeded.watchId}`,
          summary: `${seeded.triggerCondition ? `${seeded.triggerCondition} -> ` : ''}${seeded.intentionText || ''}`.slice(0, 220),
          nowMs: Date.now(),
        })
      } catch {}
    }
    if (seeded && seeded.watchId && seeded.triggerCondition && !hydratedWatchIds.has(seeded.watchId)) {
      hydratedWatchIds.add(seeded.watchId)
      await visualStreamNode
        .control({
          action: 'modulatePolicy',
          requestMessageId: `boot-rehydrate-watch-${seeded.watchId}`,
          policy: {
            addWatch: {
              watchId: seeded.watchId,
              stream: 'all',
              condition: seeded.triggerCondition,
            },
          },
        })
        .catch(() => {})
    }
  }
  const pendingPerceptionCleanupTimers = new Set()
  const recentDispatchAttempts = []
  const recordDispatchAttempt = (entry) => {
    const id = String(entry.attemptId || `disp-${Date.now()}-${recentDispatchAttempts.length + 1}`)
    const idx = recentDispatchAttempts.findIndex((x) => x.attemptId === id)
    const rec = { ...entry, attemptId: id, updatedAt: Date.now() }
    if (idx >= 0) recentDispatchAttempts[idx] = rec
    else { recentDispatchAttempts.push(rec); while (recentDispatchAttempts.length > 24) recentDispatchAttempts.shift() }
    try { broadcastEvent('state', buildSanitizedState()) } catch {}
    return rec
  }
  const isTransientErrorText = (msg) =>
    /timeout|aborted|econnreset|etimedout|econnrefused|epipe|broken pipe|other side closed|und_err_socket|fetch failed|socket|network|502|503|504|429|busy|empty|temporarily|rate/i.test(String(msg || ''))
  const retryTransientOp = async (opName, fn, { signal = null, onRetry = null } = {}) => {
    const delays = Array.isArray(retryBackoffMs) && retryBackoffMs.length > 0 ? retryBackoffMs.slice(0, 2) : [800, 2000]
    let lastErr = null
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (signal?.aborted) throw new Error(`${opName}: aborted`)
      try {
        const res = await fn(attempt)
        if (!(res && typeof res === 'object' && res.ok === false)) return res
        const errMsg = String(res.message || res.error || res.code || 'transient-failure')
        if (attempt >= delays.length || !isTransientErrorText(errMsg)) return res
        lastErr = errMsg
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        if (attempt >= delays.length || signal?.aborted || !isTransientErrorText(errMsg)) throw err
        lastErr = errMsg
      }
      const waitMs = Math.max(10, Number(delays[attempt]) || 800)
      console.warn(`[Amadeus][retry] ${opName} attempt ${attempt + 1} failed (${lastErr}), retrying in ${waitMs}ms...`)
      if (typeof onRetry === 'function') try { onRetry(attempt + 1, lastErr, waitMs) } catch {}
      await new Promise((r) => setTimeout(r, waitMs))
    }
    throw new Error(`${opName}: ${lastErr || 'retries-exhausted'}`)
  }
  const runTrackedDispatch = async (opName, meta, fn) => {
    const attempt = recordDispatchAttempt({ ...meta, status: 'dispatching', attempts: 1, error: null })
    let res
    try {
      res = await retryTransientOp(opName, fn, {
        onRetry: (retryNum, errMsg) => recordDispatchAttempt({ ...attempt, status: 'retrying', attempts: retryNum + 1, error: errMsg }),
      })
    } catch (err) {
      res = { ok: false, code: 'dispatch-exception', message: err instanceof Error ? err.message : String(err) }
    }
    if (res?.ok && res.value) {
      recordDispatchAttempt({ ...attempt, status: 'running', sessionId: res.value.sessionId ?? meta.sessionId, taskId: res.value.taskId, error: null })
    } else {
      recordDispatchAttempt({ ...attempt, status: 'failed', error: res?.message || res?.code || 'dispatch-failed' })
    }
    return res
  }

  let foregroundPlaybackActive = false
  let foregroundPlaybackUpdatedAt = 0
  let vocalPropSpeakingSince = 0
  let perceptionMainBrainInFlight = false
  const pendingPerceptionPromises = new Map()
  const getPerceptionBusyReasons = () => {
    const nowMs = Date.now()
    const staleLimit = Math.max(100, Number(stalePlaybackTimeoutMs) || 12000)
    const propGraceMs = Math.min(2000, staleLimit)
    if (foregroundPlaybackActive && foregroundPlaybackUpdatedAt > 0 && nowMs - foregroundPlaybackUpdatedAt > staleLimit) {
      console.warn('[Amadeus][perception-gate] auto-reset stale foregroundPlaybackActive after', nowMs - foregroundPlaybackUpdatedAt, 'ms')
      foregroundPlaybackActive = false
      foregroundPlaybackUpdatedAt = 0
      vocalPropSpeakingSince = 0
      if (typeof amadeus.reportVocalPlaybackCursor === 'function') try { amadeus.reportVocalPlaybackCursor({ speaking: false }) } catch {}
    }
    const propSnap = typeof amadeus.getVocalProprioception === 'function' ? amadeus.getVocalProprioception() : null
    let propSpeakingFresh = false
    if (Boolean(propSnap?.speaking)) {
      if (foregroundPlaybackActive) {
        propSpeakingFresh = true
        vocalPropSpeakingSince = foregroundPlaybackUpdatedAt || nowMs
      } else {
        if (vocalPropSpeakingSince === 0) vocalPropSpeakingSince = nowMs
        if (nowMs - vocalPropSpeakingSince > propGraceMs) {
          console.warn('[Amadeus][perception-gate] auto-reset stale vocalProprioception.speaking after', nowMs - vocalPropSpeakingSince, 'ms')
          vocalPropSpeakingSince = 0
          if (typeof amadeus.reportVocalPlaybackCursor === 'function') try { amadeus.reportVocalPlaybackCursor({ speaking: false }) } catch {}
        } else {
          propSpeakingFresh = true
        }
      }
    } else {
      vocalPropSpeakingSince = 0
    }
    const reasons = []
    if (perceptionMainBrainInFlight) reasons.push('perceptionMainBrainInFlight')
    if (activeControllers.size > 0) reasons.push(`activeControllers(${activeControllers.size})`)
    if (activeSignalContexts.size > 0) reasons.push(`activeSignalContexts(${activeSignalContexts.size})`)
    if (foregroundPlaybackActive) reasons.push('foregroundPlaybackActive')
    if (propSpeakingFresh && !foregroundPlaybackActive) reasons.push('vocalProprioception')
    return reasons
  }
  const perceptionWakeupGate = createPerceptionWakeupGate({
    isBusy: () => getPerceptionBusyReasons().length > 0,
    getBusyReasons: getPerceptionBusyReasons,
    isAttentionActive: (wid) => visualStreamNode.listActiveWatches('all').some((w) => w.watchId === wid),
    publishFact: (ev) => {
      if (typeof amadeus.publishSharedWorkspaceFact !== 'function' || !ev) return
      const matchText = Array.isArray(ev.matchedWatches) && ev.matchedWatches.length > 0
        ? ` | 命中视觉条件: ${ev.matchedWatches.map((a) => `${a.watchId}(${a.evidence || a.condition})`).join('；')}`
        : ''
      amadeus.publishSharedWorkspaceFact({
        originSessionId: ev.sourceNodeId || 'node.visual.streams',
        title: `视觉感知:${ev.stream || 'vision'}`,
        summary: `[inference|${ev.stateDigest || ev.eventId}] ${ev.observation || ''}${matchText}`.slice(0, 320),
        classification: 'shared-workspace-fact',
      })
    },
    onWakeCognition: (ev) => handlePerceptionViaMainBrain(ev),
    onClearWatchState: (wid) => visualWatchObserver?.clearWatchState?.(wid),
  })
  const purgePendingVisualProactive = (watchId = '') => {
    const wid = String(watchId || '').trim()
    removeStandingIntention(wid)
    if (durableExecutionStore) {
      if (wid && typeof durableExecutionStore.removeWatch === 'function') durableExecutionStore.removeWatch(wid)
      else if (!wid && typeof durableExecutionStore.clearWatches === 'function') durableExecutionStore.clearWatches()
    }
    perceptionWakeupGate.purge(wid)
  }
  const drainPendingVisualProactive = () => perceptionWakeupGate.drain()

  const visualWatchObserver = createVisualWatchObserver({
    amadeus,
    visualNode: visualStreamNode,
    getGeneration: () => amadeus.currentGeneration(),
    idlePatrolIntervalMs: Math.max(0, Number(proactiveVisionCooldownMs) || 8000),
    invokeVlm: async (req) => {
      const desc = await describeImageSafely(req.imageDataUrl, req.prompt, lastLlmConfig, {
        maxTokens: 320,
        systemPrompt: '你是 Amadeus 的实时视觉皮层感知器，必须输出客观视觉事实 JSON（包含 stateSummary），silence=true 仅表示暂不打断主脑开口，绝不编造台词或未看见的细节。',
      })
      if (!desc.ok) {
        console.warn('[Amadeus][visual-vlm] describe failed:', desc.error || desc.visionModelUsed || 'unknown')
        return { text: '', confidence: 0.55, visionModelUsed: desc.visionModelUsed || 'describe-error' }
      }
      return { text: desc.text, confidence: desc.confidence ?? 0.85, visionModelUsed: desc.visionModelUsed || 'visual-watch-vlm' }
    },
    onPerceptionEvent: (perceptionEvent) => {
      console.info(
        '[Amadeus][perception->workspace] vision event:',
        perceptionEvent.eventId,
        'stream=',
        perceptionEvent.stream,
        'salience=',
        perceptionEvent.salience,
        'matchedWatchIds=',
        (perceptionEvent.matchedWatchIds || []).join(',') || 'none',
      )
      const p = perceptionWakeupGate.enqueue(perceptionEvent)
      pendingPerceptionPromises.set(perceptionEvent.eventId, p)
      while (pendingPerceptionPromises.size > 16) {
        const oldest = pendingPerceptionPromises.keys().next().value
        if (oldest === undefined) break
        pendingPerceptionPromises.delete(oldest)
      }
      void p.finally(() => {
        const delTm = setTimeout(() => {
          pendingPerceptionCleanupTimers.delete(delTm)
          pendingPerceptionPromises.delete(perceptionEvent.eventId)
        }, 2000)
        pendingPerceptionCleanupTimers.add(delTm)
      })
      return p
    },
    onStateUpdated: (res) => {
      if (!res || !res.evaluated) return
      console.info(
        '[Amadeus][visual-vlm] model=',
        res.visionModelUsed || 'unknown',
        'stream=',
        res.stream,
        'quality=',
        res.qualityUsed,
        'parsedJson=',
        Boolean(res.parsedJson),
        'matchedWatchIds=',
        (res.matchedWatchIds || []).join(',') || 'none',
        'summary=',
        res.stateSummary || '(empty)',
      )
      if (res.stateSummary) {
        if (res.stream === 'screen') lastScreenSummary = res.stateSummary
        /* Phase R-1 + M1.2 (Silent != Blind, Zero Inject Spam):
         * Silently update GlobalWorkspace visual state slot & visualStreamNode timeline WITHOUT spamming nativeRouter.inject()! */
        if (typeof amadeus.publishSharedWorkspaceFact === 'function' && !res.perceptionEvent) {
          amadeus.publishSharedWorkspaceFact({
            originSessionId: 'node.visual.streams',
            title: `视觉状态:${res.stream || 'vision'}`,
            summary: `[visual-memory|${res.stream || 'vision'}|${res.qualityUsed || 'fast'}] ${res.stateSummary}`.slice(0, 320),
            classification: 'shared-workspace-fact',
          })
        }
        console.info('[Amadeus][visual-memory] stream=', res.stream, 'silence=', Boolean(res.silence), 'summary=', res.stateSummary)
      }
    },
  })
  let activeVisionTargetBinding = {
    source: 'screen',
    hwnd: null,
    title: null,
    region: null,
    fps: 1,
    quality: 'auto',
  }
  let artifactHandleSeq = 0
  const pushVisualRingFrame = (entry) => {
    if (!entry || typeof entry.imageDataUrl !== 'string' || !entry.imageDataUrl.startsWith('data:image/')) return
    const src = entry.source === 'screen' ? 'screen' : entry.source === 'upload' ? 'upload' : 'video'
    const targetBuf = src === 'screen' ? screenFrameBuffer : src === 'upload' ? uploadedFrameBuffer : cameraFrameBuffer
    const label = src === 'screen' ? '[屏幕画面]' : src === 'upload' ? '[用户贴图]' : '[摄像头画面]'
    const nowTs = Date.now()
    const prevFrame = targetBuf[targetBuf.length - 1] || null
    const rawObservedAt = typeof entry.observedAt === 'number' && Number.isFinite(entry.observedAt) && entry.observedAt > 0 ? Math.round(entry.observedAt) : nowTs
    const observedAt = prevFrame && typeof prevFrame.observedAt === 'number' ? Math.max(prevFrame.observedAt, rawObservedAt) : rawObservedAt
    const deltaMs = prevFrame && typeof prevFrame.observedAt === 'number' ? Math.max(0, observedAt - prevFrame.observedAt) : 0
    const hdDataUrl = entry.imageDataUrl
    const fastDataUrl = typeof entry.fastImageDataUrl === 'string' ? entry.fastImageDataUrl : hdDataUrl
    const mimeType = entry.mimeType || 'image/jpeg'
    const approxBytes = Math.floor((hdDataUrl.length * 3) / 4)
    artifactHandleSeq += 1
    const handleId = `art-vis-${src}-${observedAt}-${artifactHandleSeq}`
    const summaryText =
      typeof entry.summary === 'string' && entry.summary.trim()
        ? entry.summary.trim().slice(0, 180)
        : `${label} ${Number(entry.width) || 1280}x${Number(entry.height) || 720}`
    const frameRecord = {
      handleId,
      imageDataUrl: hdDataUrl,
      fastImageDataUrl: fastDataUrl,
      mimeType,
      width: Number(entry.width) || (src === 'screen' ? 1280 : 1280),
      height: Number(entry.height) || (src === 'screen' ? 720 : 720),
      source: src,
      label,
      summary: summaryText,
      capturedAt: observedAt,
      observedAt,
      deltaMs,
    }
    targetBuf.push(frameRecord)
    const cap = getVisualBufferCap()
    while (targetBuf.length > cap) targetBuf.shift()

    /* Item A1 + P0-1: Register lightweight ArtifactHandle in bucketed GlobalWorkspace (20m TTL, isolated per channel);
     * check return value so failed handleIds are NEVER handed to the model as live handles. */
    frameRecord.workspaceHandleRegistered = false
    if (typeof amadeus.registerArtifactHandle === 'function') {
      try {
        const regRes = amadeus.registerArtifactHandle(
          {
            handleId,
            sourceComponentId: 'node.visual.streams',
            modality: 'image',
            mimeType,
            bytes: approxBytes,
            capturedAt: nowTs,
            targetBinding: {
              channel: src === 'screen' ? 'screen' : src === 'upload' ? 'upload' : 'camera',
              source: src === 'screen' ? activeVisionTargetBinding.source || 'screen' : src === 'upload' ? 'file' : 'camera',
              ...(activeVisionTargetBinding.region ? { region: { ...activeVisionTargetBinding.region } } : {}),
            },
            availableRepresentations: ['raw', 'compressed', 'derived'],
            summary: summaryText,
            trustDomain: 'local-private',
            expiresAt: nowTs + 1_200_000,
          },
          (rep) => {
            if (rep === 'raw') {
              const idx = frameRecord.imageDataUrl.indexOf(',')
              return {
                ok: true,
                mimeType: frameRecord.mimeType,
                dataBase64: idx >= 0 ? frameRecord.imageDataUrl.slice(idx + 1) : frameRecord.imageDataUrl,
                bytes: approxBytes,
              }
            }
            if (rep === 'compressed') {
              const idx = frameRecord.fastImageDataUrl.indexOf(',')
              return {
                ok: true,
                mimeType: frameRecord.mimeType,
                dataBase64: idx >= 0 ? frameRecord.fastImageDataUrl.slice(idx + 1) : frameRecord.fastImageDataUrl,
                bytes: Math.floor((frameRecord.fastImageDataUrl.length * 3) / 4),
              }
            }
            return {
              ok: true,
              mimeType: 'text/plain',
              text: frameRecord.summary || `${frameRecord.label} capturedAt=${frameRecord.capturedAt}`,
            }
          },
          nowTs,
        )
        frameRecord.workspaceHandleRegistered = Boolean(regRes && regRes.ok)
        if (!frameRecord.workspaceHandleRegistered) {
          console.warn('[Amadeus][artifact-handle] register rejected:', handleId, regRes?.code, regRes?.message)
        }
      } catch {
        /* non-fatal handle registration */
      }
    }

    if (!entry.skipNodePush && (src === 'screen' || src === 'video')) {
      visualStreamNode.pushFrame({
        stream: src === 'screen' ? 'screen' : 'camera',
        frameId: handleId,
        rawImageBase64: hdDataUrl,
        fastImageBase64: fastDataUrl,
        blockGrid: Array.isArray(entry.blockGrid) ? entry.blockGrid : null,
        width: Number(entry.width) || 0,
        height: Number(entry.height) || 0,
        summary: typeof entry.summary === 'string' ? entry.summary : '',
        observedAt: nowTs,
      })
    }
    return handleId
  }
  const clearVisualRingBySource = (source) => {
    if (!source || source === 'screen') screenFrameBuffer.length = 0
    if (!source || source === 'video' || source === 'camera') cameraFrameBuffer.length = 0
    if (!source || source === 'upload') uploadedFrameBuffer.length = 0
  }
  const petAccessToken = randomBytes(16).toString('hex')
  let petChildProc = null
  let boundListenPort = 18420
  let boundListenHost = '127.0.0.1'

  /* Assemble ASR provider config (defaults to official DSH built-in ctx.speechToText; credentials remain memory-only per R-6). */
  const resolveEffectiveAsrConfig = (overrideCfg = {}) => {
    const localCfg = loadLocalConfigSafe()
    const dshSttStatus =
      typeof amadeus.getDshSpeechToTextStatus === 'function'
        ? amadeus.getDshSpeechToTextStatus()
        : { available: false, ready: false }
    const configuredProvider =
      (typeof overrideCfg?.provider === 'string' && overrideCfg.provider.trim()) ||
      persistedSettings.asrProvider ||
      (dshSttStatus.available ? 'dsh-builtin-stt' : localCfg?.mossland?.apiKey ? 'mossland' : 'local-faster-whisper')
    if (configuredProvider === 'dsh-builtin-stt') {
      const mossKey = typeof localCfg?.mossland?.apiKey === 'string' ? localCfg.mossland.apiKey.trim() : ''
      return {
        provider: 'dsh-builtin-stt',
        providerId: typeof overrideCfg?.providerId === 'string' ? overrideCfg.providerId : undefined,
        language: typeof overrideCfg?.language === 'string' ? overrideCfg.language : 'auto',
        ...(mossKey
          ? {
              fallbackProvider: 'mossland',
              apiKey: mossKey,
              baseUrl: localCfg?.mossland?.baseUrl || 'https://api.mosi.cn/v1/audio/transcriptions',
              model: persistedSettings.mosslandModel || localCfg?.mossland?.model || 'moss-transcribe-diarize-flash-2026-09-02',
            }
          : {}),
      }
    }
    if (configuredProvider === 'mossland') {
      const apiKey =
        (typeof overrideCfg?.apiKey === 'string' && overrideCfg.apiKey.trim()) ||
        (typeof localCfg?.mossland?.apiKey === 'string' && localCfg.mossland.apiKey.trim()) ||
        ''
      if (apiKey) {
        return {
          provider: 'mossland',
          apiKey,
          baseUrl:
            (typeof overrideCfg?.baseUrl === 'string' && overrideCfg.baseUrl.trim()) ||
            localCfg?.mossland?.baseUrl ||
            'https://api.mosi.cn/v1/audio/transcriptions',
          model:
            (typeof overrideCfg?.model === 'string' && overrideCfg.model.trim()) ||
            persistedSettings.mosslandModel ||
            localCfg?.mossland?.model ||
            'moss-transcribe-diarize-flash-2026-09-02',
          language: typeof overrideCfg?.language === 'string' ? overrideCfg.language : 'zh',
        }
      }
      /* Honest fallback to local faster-whisper when no MossLand key is installed in local secrets. */
      return { provider: 'local-faster-whisper', language: typeof overrideCfg?.language === 'string' ? overrideCfg.language : 'zh' }
    }
    if (configuredProvider === 'openai-compat') {
      return {
        provider: 'openai-compat',
        apiKey: overrideCfg?.apiKey || localCfg?.deepseek?.apiKey || '',
        baseUrl: overrideCfg?.baseUrl || localCfg?.deepseek?.baseUrl || '',
        model: overrideCfg?.model || 'whisper-1',
        language: typeof overrideCfg?.language === 'string' ? overrideCfg.language : 'zh',
      }
    }
    return {
      provider: configuredProvider,
      language: typeof overrideCfg?.language === 'string' ? overrideCfg.language : 'zh',
    }
  }

  /* Run one-shot Windows local PIL.ImageGrab screen capture (zero disk write, optional custom region crop, tracked child). */
  const captureLocalWindowsScreen = async (maxWidth = 1280, { signal = null, region = null } = {}) => {
    if (signal?.aborted) return { ok: false, error: 'aborted' }
    const effRegion =
      region && typeof region === 'object'
        ? region
        : activeVisionTargetBinding.source === 'region' && activeVisionTargetBinding.region
          ? activeVisionTargetBinding.region
          : null
    if (typeof screenCaptureFn === 'function') {
      return await screenCaptureFn(maxWidth, effRegion)
    }
    if (!existsSync(LOCAL_SCREEN_SCRIPT_PATH)) {
      return { ok: false, error: 'local-screen-capture.py not found' }
    }
    return await new Promise((resolveCapture) => {
      const pyBin = resolveLocalPythonExe()
      const pyArgs = ['-u', LOCAL_SCREEN_SCRIPT_PATH, String(maxWidth)]
      if (effRegion && Number(effRegion.width) > 0 && Number(effRegion.height) > 0) {
        pyArgs.push(`${Math.round(Number(effRegion.x) || 0)},${Math.round(Number(effRegion.y) || 0)},${Math.round(Number(effRegion.width))},${Math.round(Number(effRegion.height))}`)
      }
      const child = spawn(pyBin, pyArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      activeScreenChildProcs.add(child)
      let out = ''
      let err = ''
      let done = false
      const finish = (val) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort) } catch {}
        }
        try { child.stdout?.removeAllListeners(); child.stdout?.destroy() } catch {}
        try { child.stderr?.removeAllListeners(); child.stderr?.destroy() } catch {}
        try { child.removeAllListeners() } catch {}
        activeScreenChildProcs.delete(child)
        resolveCapture(val)
      }
      const onAbort = () => {
        try { child.kill() } catch {}
        finish({ ok: false, error: 'aborted' })
      }
      if (signal) {
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish({ ok: false, error: 'screen_capture_timeout' })
      }, 8000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d) => { out += d })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d) => { err = (err + d).slice(-400) })
      child.on('error', (e) => finish({ ok: false, error: e.message }))
      child.on('close', () => {
        try {
          const parsed = JSON.parse(out.trim())
          finish(parsed)
        } catch {
          finish({ ok: false, error: err.trim() || 'screen_capture_parse_failed' })
        }
      })
    })
  }

  /* Describe an image buffer using DSH native multimodal ctx.llm (describeDshImage) or configured direct vision fallback. */
  const describeImageSafely = async (imageDataUrl, promptText, llmCfg = {}, opts = {}) => {
    const localCfg = loadLocalConfigSafe()
    const maxReplyChars = Math.max(280, Math.min(2000, Number(opts?.maxChars) || 720))
    const maxTokensVal = Math.max(140, Math.min(640, Number(opts?.maxTokens) || 260))
    const sysPrompt =
      typeof opts?.systemPrompt === 'string' && opts.systemPrompt.trim()
        ? opts.systemPrompt.trim()
        : '用一两句简洁中文客观描述画面主体、正在运行的界面或内容，不编造看不清的细节。'
    const commaIdx = typeof imageDataUrl === 'string' ? imageDataUrl.indexOf(',') : -1
    const mimeMatch = typeof imageDataUrl === 'string' ? /^data:(image\/[^;]+);base64,/i.exec(imageDataUrl) : null
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg'
    if (commaIdx > 0 && typeof amadeus.describeDshImage === 'function') {
      const dshModels = await listDshModelsSafe()
      const explicitVisionPref = String(llmCfg?.visionModel || persistedSettings.visionModel || '').trim()
      const isVisionCapableEntry = (m) =>
        Boolean(m) && (m.supportsImage === true || (m.supportsImage !== false && /flash|vision|vl|gpt-4o|claude-3|gemini/i.test(String(m.model || ''))))
      let dshVis = null
      /* 1. Prefer explicitly configured visionModel when it matches an image-capable DSH model. */
      if (explicitVisionPref && Array.isArray(dshModels) && dshModels.length > 0) {
        const prefHit = dshModels.find(
          (m) =>
            isVisionCapableEntry(m) &&
            (m.model === explicitVisionPref || `${m.provider}/${m.model}` === explicitVisionPref),
        )
        if (prefHit) dshVis = { provider: prefHit.provider, model: prefHit.model }
      }
      /* 2. Only reuse lastLlmConfig chat model if it is verified multimodal (NEVER let text-only chat model hijack vision!). */
      if (!dshVis && llmCfg?.dshProvider && llmCfg?.dshModel) {
        const chatEntry = Array.isArray(dshModels)
          ? dshModels.find((m) => m.provider === llmCfg.dshProvider && m.model === llmCfg.dshModel)
          : null
        if (chatEntry ? isVisionCapableEntry(chatEntry) : (!dshModels || dshModels.length === 0) && /flash|vision|vl|gpt-4o|claude-3|gemini/i.test(String(llmCfg.dshModel))) {
          dshVis = { provider: llmCfg.dshProvider, model: llmCfg.dshModel }
        }
      }
      /* 3. Fallback to highest-ranked multimodal vision model from DSH catalog. */
      if (!dshVis) dshVis = chooseVisionDshModel(dshModels)
      if (dshVis) {
        const bytes = Buffer.from(imageDataUrl.slice(commaIdx + 1), 'base64')
        const combinedPrompt = sysPrompt ? `${sysPrompt}\n\n${promptText}` : promptText
        const dshRes = await amadeus.describeDshImage({
          provider: dshVis.provider,
          model: dshVis.model,
          imageBuffer: bytes,
          mimeType,
          promptText: combinedPrompt,
          caller: 'describeImageSafely',
          priority: 'background',
        })
        if (dshRes?.ok && dshRes.value?.text?.trim()) {
          return {
            ok: true,
            text: dshRes.value.text.trim().slice(0, maxReplyChars),
            confidence: 0.84,
            visionModelUsed: `dsh:${dshVis.provider}/${dshVis.model}`,
          }
        }
        console.warn(
          '[Amadeus][visual-vlm] describeDshImage failed:',
          `${dshVis.provider}/${dshVis.model}`,
          dshRes?.message || dshRes?.code || 'empty-response',
        )
      }
    }
    const vKey = (typeof llmCfg?.apiKey === 'string' && llmCfg.apiKey.trim()) || localCfg?.deepseek?.apiKey
    const vBase = (typeof llmCfg?.baseUrl === 'string' && llmCfg.baseUrl.trim()) || localCfg?.deepseek?.baseUrl || 'https://api.deepseek.com/v1'
    const vModel = (typeof llmCfg?.visionModel === 'string' && llmCfg.visionModel.trim()) || localCfg?.deepseek?.visionModel || 'deepseek-flash'
    if (vKey && commaIdx > 0) {
      const visionRes = await streamOpenAiCompatibleChat({
        baseUrl: vBase,
        apiKey: vKey,
        model: vModel,
        maxTokens: maxTokensVal,
        messages: [
          { role: 'system', content: sysPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          },
        ],
      })
      if (typeof amadeus.recordLlmTrafficOutcome === 'function') {
        const is429 = /\b429\b|rate[\s_-]*limit|overloaded/i.test(String(visionRes?.error || visionRes?.message || ''))
        amadeus.recordLlmTrafficOutcome({
          provider: 'direct-vision',
          model: vModel,
          caller: 'describeImageSafely',
          status: visionRes?.ok ? 'ok' : is429 ? 'rate-limited' : 'error',
        })
      }
      if (visionRes?.ok && visionRes.text?.trim()) {
        return {
          ok: true,
          text: visionRes.text.trim().slice(0, maxReplyChars),
          confidence: 0.8,
          visionModelUsed: `direct:${vModel}`,
        }
      }
    }
    return { ok: false, text: '', confidence: 0.55, visionModelUsed: 'local-meta' }
  }

  /* Capture one Windows desktop frame, isolate raw bytes onto private edge.sensory.screen-raw & dedicated screenFrameBuffer,
   * and describe via multimodal vision as provenance='inference'. Fast capture never blocks screen-start timer activation. */
  const captureAndProcessScreenOnce = async ({ forceDescribe = false, skipSlowDescribe = false, asyncEval = false, token = null, signal = null } = {}) => {
    const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
    if (!sensory || typeof sensory.pushScreenFrame !== 'function') {
      return { ok: false, code: 'unsupported', error: 'amadeus-sensory-stream bundle is not active' }
    }
    if (token !== null && (!screenObserveActive || token !== screenSessionToken)) {
      return { ok: false, code: 'stopped', error: 'screen_observe_stopped' }
    }
    if (screenCaptureInFlight) {
      return { ok: false, code: 'throttled', error: 'screen_capture_in_flight' }
    }
    screenCaptureInFlight = true
    let cap = null
    try {
      cap = await captureLocalWindowsScreen(1280, { signal })
      if (token !== null && (!screenObserveActive || token !== screenSessionToken)) {
        return { ok: false, code: 'stopped', error: 'screen_observe_stopped' }
      }
      if (!cap || !cap.ok || !cap.imageDataUrl) {
        return { ok: false, code: 'capture-failed', error: cap?.error || 'screen_capture_failed' }
      }
      screenTotalCaptured += 1
      screenLastCapturedAt = Date.now()
      pushVisualRingFrame({
        imageDataUrl: cap.imageDataUrl,
        fastImageDataUrl: cap.fastImageDataUrl || cap.imageDataUrl,
        blockGrid: Array.isArray(cap.blockGrid) ? cap.blockGrid : null,
        mimeType: 'image/jpeg',
        width: cap.width || 1280,
        height: cap.height || 720,
        source: 'screen',
        skipNodePush: !skipSlowDescribe,
      })
    } finally {
      /* Phase R-1: Release capture lock immediately after frame acquisition; NEVER hold capture lock across VLM / main-brain! */
      screenCaptureInFlight = false
    }
    const screenHash = typeof cap.screenHash === 'string' && cap.screenHash ? cap.screenHash : null
    const evalArgs = {
      channel: 'screen',
      imageDataUrl: cap.imageDataUrl,
      fastImageDataUrl: cap.fastImageDataUrl || cap.imageDataUrl,
      blockGrid: Array.isArray(cap.blockGrid) ? cap.blockGrid : null,
      width: cap.width || 1280,
      height: cap.height || 720,
      screenHash: screenHash || undefined,
      forceAnalyze: Boolean(forceDescribe),
      skipSlowDescribe: Boolean(skipSlowDescribe),
      syncAwaitPerception: !asyncEval,
    }
    if (asyncEval) {
      void evaluateVisualFrameProactively(evalArgs)
        .then(() => {
          if (token === null || (screenObserveActive && token === screenSessionToken)) broadcastEvent('state', buildSanitizedState())
        })
        .catch((err) => {
          console.warn('[Amadeus][visual-vlm] async screen eval error:', err instanceof Error ? err.message : String(err))
        })
      return {
        ok: true,
        asyncEval: true,
        deduplicated: false,
        screenHash,
        width: cap.width || 1280,
        height: cap.height || 720,
        bufferedFrames: screenFrameBuffer.length,
        summary: lastScreenSummary || '',
        provenanceKind: 'inference',
        rawBytesContainedInWorkspace: false,
      }
    }
    const visEval = await evaluateVisualFrameProactively(evalArgs)
    if (token !== null && (!screenObserveActive || token !== screenSessionToken)) {
      return { ok: false, code: 'stopped', error: 'screen_observe_stopped' }
    }
    const deduplicated = Boolean(visEval.proactiveSensory && visEval.proactiveSensory.skippedReason === 'duplicate-frame')
    broadcastEvent('state', buildSanitizedState())
    return {
      ok: true,
      deduplicated,
      screenHash,
      width: cap.width || 1280,
      height: cap.height || 720,
      bufferedFrames: screenFrameBuffer.length,
      summary: visEval.summary || lastScreenSummary || '',
      provenanceKind: 'inference',
      confidence: visEval.confidence ?? 0.8,
      visionModelUsed: visEval.visionModelUsed || 'local-meta',
      rawBytesContainedInWorkspace: false,
      proactiveSensory: visEval.proactiveSensory,
      result: visEval.sensoryRes,
    }
  }

  const stopManagedScreenObserve = (reason = 'user-stop-screen') => {
    /* R-4 unique stop-drain path: invalidate token FIRST, abort in-flight capture, clear interval, kill children, drain MediaEdge. */
    screenSessionToken += 1
    screenObserveActive = false
    if (screenAbortCtrl) {
      try { screenAbortCtrl.abort(reason) } catch {}
      screenAbortCtrl = null
    }
    if (screenObserveTimer !== null) {
      clearInterval(screenObserveTimer)
      screenObserveTimer = null
    }
    for (const proc of activeScreenChildProcs) {
      try { proc.kill() } catch {}
    }
    activeScreenChildProcs.clear()
    clearVisualRingBySource('screen')
    persistedSettings = { ...persistedSettings, screenObserveEnabled: false }
    savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
    propagateSettingsToComponents(persistedSettings)
    const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
    const stopRes = sensory && typeof sensory.stopScreenStream === 'function'
      ? sensory.stopScreenStream(reason)
      : { ok: true, receipts: [] }
    broadcastEvent('state', buildSanitizedState())
    return {
      ok: true,
      screenActive: false,
      timerActive: false,
      sessionToken: screenSessionToken,
      activeChildProcs: activeScreenChildProcs.size,
      bufferedFrames: screenFrameBuffer.length,
      receipts: stopRes.receipts || [],
    }
  }

  const stopManagedVideoObserve = (reason = 'user-stop-video') => {
    /* R-4 unique stop-drain path: invalidate token FIRST so no late await/callback can ever resurrect interval or push a frame! */
    videoSessionToken += 1
    videoObserveActive = false
    if (videoAbortCtrl) {
      try { videoAbortCtrl.abort(reason) } catch {}
      videoAbortCtrl = null
    }
    if (videoObserveTimer !== null) {
      clearInterval(videoObserveTimer)
      videoObserveTimer = null
    }
    for (const proc of activeVideoChildProcs) {
      try { proc.kill() } catch {}
    }
    activeVideoChildProcs.clear()
    clearVisualRingBySource('video')
    persistedSettings = { ...persistedSettings, videoCallEnabled: false }
    savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
    propagateSettingsToComponents(persistedSettings)
    const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
    const stopRes = sensory && typeof sensory.stopVideoStream === 'function'
      ? sensory.stopVideoStream(reason)
      : { ok: true, receipts: [] }
    broadcastEvent('state', buildSanitizedState())
    return {
      ok: true,
      videoActive: false,
      timerActive: false,
      sessionToken: videoSessionToken,
      activeChildProcs: activeVideoChildProcs.size,
      bufferedFrames: cameraFrameBuffer.length,
      receipts: stopRes.receipts || [],
    }
  }

  /* M2-G1: stripAvatarControlTags is imported from single-source bundles/amadeus/components/output/speaker/speech-sanitizer.js.
   * Register unified AmadeusNode instances (visual streams, speaker output, workspace viewport) on ctx.amadeus. */
  const bridgeNodeDisposers = []
  const attachedWindowNodes = new Map()
  if (typeof amadeus.registerNode === 'function') {
    bridgeNodeDisposers.push(amadeus.registerNode(visualStreamNode))
    bridgeNodeDisposers.push(
      amadeus.registerNode(
        createSpeakerAmadeusNode({
          nodeId: 'node.output.speaker',
          getStatus: () => {
            const prop = typeof amadeus.getVocalProprioception === 'function' ? amadeus.getVocalProprioception() : null
            const tm = typeof amadeus.getRuntimeHandle === 'function' ? amadeus.getRuntimeHandle('duplex:turn-manager') : null
            const pb = typeof tm?.getActivePlaybackState === 'function' ? tm.getActivePlaybackState() : null
            return {
              speaking: Boolean(prop ? prop.speaking : pb?.speaking),
              activeUtteranceId: prop?.utteranceId || pb?.utteranceId || null,
              playedChars: prop ? prop.playedChars : typeof pb?.playedText === 'string' ? pb.playedText.length : 0,
              playedSentenceIndex: prop ? prop.playedSentenceIndex : -1,
              playedText: prop?.playedText || pb?.playedText || '',
              unplayedTail: prop?.unplayedTail || '',
              interrupted: Boolean(prop?.interrupted),
              ttsEnabled: persistedSettings.ttsEnabled !== false,
              audioOwner: getAudioOwnerSnapshot(),
            }
          },
          onCancelAndDrain: (reason) => {
            if (typeof triggerBargeIn === 'function') triggerBargeIn(reason || 'speaker-node-cancel')
          },
        }),
      ),
    )
  }
  if (typeof amadeus.registerWorkspaceViewportNode === 'function') {
    const wsRoots = (typeof amadeus.listDshWorkspaces === 'function' ? amadeus.listDshWorkspaces() : [])
      .map((w) => (typeof w?.path === 'string' ? w.path : ''))
      .filter(Boolean)
    const fallbackRoots = wsRoots.length > 0 ? wsRoots : [process.cwd()]
    const vpReg = amadeus.registerWorkspaceViewportNode({
      nodeId: 'node.workspace.viewport',
      allowedRoots: fallbackRoots,
    })
    bridgeNodeDisposers.push(() => vpReg.dispose())
  }
  if (typeof amadeus.registerMcpFeedNode === 'function') {
    const mcpReg = amadeus.registerMcpFeedNode({
      nodeId: 'node.mcp.daily-feed',
      serverName: 'daily-mcp-feed',
    })
    bridgeNodeDisposers.push(() => mcpReg.dispose())
  }
  if (typeof amadeus.registerInteractiveStrategyNode === 'function') {
    const stratReg = amadeus.registerInteractiveStrategyNode({
      nodeId: 'node.hetero.strategy-arena',
      arenaName: '持续策略互动节点 (K7)',
    })
    bridgeNodeDisposers.push(() => stratReg.dispose())
  }

  const TRUSTED_HUMAN_SOURCES = new Set(['human-ui', 'human-voice'])
  const recentAssistantLedgerKeys = new Map()
  const recordChatEntry = (entry) => {
    const ws = amadeus.workspace.snapshot()
    if (entry?.role === 'assistant' && typeof entry?.content === 'string' && isSilenceOnlyDirective(entry.content)) {
      return null
    }
    const sanitizedContent =
      typeof entry?.content === 'string' ? stripAvatarControlTags(entry.content) : entry?.content
    /* CF-1 Mechanical Provenance Gate: internal directives or non-human sources NEVER become role:'user' / provenance:'user-input'! */
    if (entry?.role === 'user' || entry?.provenance === 'user-input') {
      const src = typeof entry?.inputSource === 'string' ? entry.inputSource.trim() : ''
      const trusted = entry?.trustedHumanInput === true && TRUSTED_HUMAN_SOURCES.has(src)
      if (!trusted || isInternalRecordText(sanitizedContent)) {
        return null
      }
    }
    if (entry?.role === 'assistant' && !entry?.interrupted && typeof sanitizedContent === 'string' && sanitizedContent.trim().length === 0) {
      return null
    }
    const nowTs = Date.now()
    if (entry?.role === 'assistant' && !entry?.interrupted && typeof sanitizedContent === 'string') {
      const norm = sanitizedContent.trim().replace(/\s+/g, ' ')
      if (norm.length > 0) {
        const prev = recentAssistantLedgerKeys.get(norm)
        if (prev && nowTs - prev.at <= 5000) {
          return prev.record
        }
      }
    }
    const fallbackCorr = entry?.correlationId || (entry?.utteranceId ? `corr-${entry.utteranceId}` : `corr-chat-${nowTs}`)
    const fallbackCause = entry?.causationId ?? (entry?.role === 'assistant' ? (entry?.speechIntentId || entry?.utteranceId || null) : null)
    const appended = chatLedger.append({
      generation: amadeus.currentGeneration(),
      frameRevision: ws.frameRevision,
      recordedAt: nowTs,
      ...entry,
      correlationId: fallbackCorr,
      causationId: fallbackCause,
      content: sanitizedContent,
    })
    if (entry?.role === 'assistant' && !entry?.interrupted && typeof sanitizedContent === 'string') {
      const norm = sanitizedContent.trim().replace(/\s+/g, ' ')
      if (norm.length > 0) {
        recentAssistantLedgerKeys.set(norm, { at: nowTs, record: appended })
        if (recentAssistantLedgerKeys.size > 64) {
          for (const [k, v] of recentAssistantLedgerKeys) {
            if (nowTs - v.at > 5000 || recentAssistantLedgerKeys.size > 64) {
              recentAssistantLedgerKeys.delete(k)
            }
          }
        }
      }
    }
    return appended
  }

  /* Explicit K4 input-channel and output-channel slots for Live Studio (SCHEMA-ORCHESTRATION-DESIGN §8.2 K4). */
  const STUDIO_TURN_SCHEMA = {
    type: 'object',
    properties: {
      text: { type: 'string', maxLength: 1024 },
      correlationId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer', minimum: 0 },
      emotionHint: { type: 'string', maxLength: 32 },
    },
    required: ['text', 'correlationId', 'generation'],
    additionalProperties: false,
  }
  const STUDIO_UTTERANCE_SCHEMA = {
    type: 'object',
    properties: {
      utteranceId: { type: 'string', maxLength: 128 },
      text: { type: 'string', maxLength: 1024 },
      emotion: { type: 'string', maxLength: 32 },
      correlationId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer', minimum: 0 },
      provenanceKind: { type: 'string', maxLength: 32 },
      originId: { type: 'string', maxLength: 128 },
      evidenceCount: { type: 'integer', minimum: 0 },
      modelBacked: { type: 'boolean' },
      interrupted: { type: 'boolean' },
    },
    required: [
      'utteranceId',
      'text',
      'emotion',
      'correlationId',
      'generation',
      'provenanceKind',
      'originId',
      'evidenceCount',
      'modelBacked',
      'interrupted',
    ],
    additionalProperties: false,
  }
  const studioExpiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000
  const disposeStudioTurnSource = amadeus.registerSource({
    sourceId: 'src.studio.turn',
    version: '1.0.0',
    eventType: 'evt.voice.transcript',
    schema: STUDIO_TURN_SCHEMA,
    classification: 'speech-transcript',
    maxPayloadBytes: 4096,
    expiresAt: studioExpiresAt,
    delivery: { kind: 'event' },
  })
  const disposeStudioTurnIn = amadeus.registerComponent(
    {
      category: 'input-channel',
      componentId: 'amadeus-studio-turn-in',
      version: '1.0.0',
      capabilityId: 'cap.studio.turn-in',
      sourceId: 'src.studio.turn',
      classifications: ['speech-transcript'],
      inputs: [
        {
          direction: 'in',
          name: 'rawTurn',
          eventType: 'evt.studio.raw-turn',
          schema: STUDIO_TURN_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-transcript',
          required: true,
          purpose: 'consume',
        },
      ],
      outputs: [
        {
          direction: 'out',
          name: 'transcript',
          eventType: 'evt.voice.transcript',
          schema: STUDIO_TURN_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-transcript',
        },
      ],
      activations: ['finite', 'streaming'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => {
      const raw = inputs?.rawTurn ?? inputs?.input ?? inputs ?? {}
      return {
        transcript: {
          text: typeof raw.text === 'string' ? raw.text : '',
          correlationId: typeof raw.correlationId === 'string' ? raw.correlationId : exec.runId,
          generation: typeof raw.generation === 'number' ? raw.generation : exec.generation,
          ...(typeof raw.emotionHint === 'string' ? { emotionHint: raw.emotionHint } : {}),
        },
      }
    },
  )
  const buildAmbientTelemetrySnapshot = () => {
    const now = new Date()
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
    const pad2 = (n) => String(n).padStart(2, '0')
    const localTimeReadable = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
    const workspaces = listDshWorkspacesSafe()
    const activeWs =
      workspaces.find((w) => w.id === persistedSettings?.defaultWorkspaceId) || workspaces[0] || null
    const tasks = listDshTasksSafe()
    const goals = asyncReactEngine ? asyncReactEngine.listGoals() : []
    return {
      provenance: 'live-sensor',
      volatility: 'volatile-state',
      evidenceDepth: 'live-observation',
      observedAt: now.getTime(),
      localTimeIso: now.toISOString(),
      localTimeReadable,
      weekday: weekdays[now.getDay()] || '',
      timeZone: tz,
      activeWorkspaceId: activeWs?.id || null,
      activeWorkspaceTitle: activeWs?.title || null,
      workspaceCount: workspaces.length,
      micActive: Boolean(clientAudioDiagnostics.micActive),
      videoActive: videoObserveTimer !== null,
      screenActive: screenObserveTimer !== null,
      ttsEnabled: persistedSettings?.ttsEnabled !== false,
      activeTaskCount: tasks.filter((t) => t.status === 'running' || t.status === 'queued').length,
      activeGoalCount: goals.filter((g) => !['completed', 'failed', 'cancelled'].includes(g.status)).length,
    }
  }

  const AMBIENT_TELEMETRY_SCHEMA = {
    type: 'object',
    properties: {
      localTimeIso: { type: 'string', maxLength: 64 },
      localTimeReadable: { type: 'string', maxLength: 64 },
      weekday: { type: 'string', maxLength: 32 },
      timeZone: { type: 'string', maxLength: 64 },
      observedAt: { type: 'integer', minimum: 0 },
      provenance: { type: 'string', maxLength: 32 },
      evidenceDepth: { type: 'string', maxLength: 32 },
    },
    required: ['localTimeIso', 'localTimeReadable', 'timeZone', 'observedAt'],
    additionalProperties: true,
  }
  const disposeAmbientTelemetrySource =
    typeof amadeus.registerSource === 'function'
      ? amadeus.registerSource({
          sourceId: 'src.ambient-telemetry',
          version: '1.0.0',
          eventType: 'evt.ambient.telemetry',
          schema: AMBIENT_TELEMETRY_SCHEMA,
          classification: 'shared-workspace-fact',
          maxPayloadBytes: 2048,
          expiresAt: studioExpiresAt,
          delivery: { kind: 'event' },
        })
      : () => {}
  const disposeAmbientTelemetry = amadeus.registerComponent(
    {
      category: 'input-channel',
      componentId: 'amadeus-ambient-telemetry',
      version: '1.0.0',
      capabilityId: 'cap.telemetry.ambient',
      sourceId: 'src.ambient-telemetry',
      classifications: ['shared-workspace-fact'],
      inputs: [],
      outputs: [
        {
          direction: 'out',
          name: 'telemetry',
          eventType: 'evt.ambient.telemetry',
          schema: AMBIENT_TELEMETRY_SCHEMA,
          maxPayloadBytes: 2048,
          classification: 'shared-workspace-fact',
        },
      ],
      activations: ['finite', 'streaming'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 4, maxWallMs: 1000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    () => ({ telemetry: buildAmbientTelemetrySnapshot() }),
  )

  const DSH_SESSION_STREAM_SCHEMA = {
    type: 'object',
    properties: {
      sessionId: { type: 'string', maxLength: 128 },
      eventKind: { type: 'string', maxLength: 48 },
      rawAssistantText: { type: 'string', maxLength: 2400 },
      observedAt: { type: 'integer', minimum: 0 },
      provenance: { type: 'string', maxLength: 24 },
    },
    required: ['sessionId', 'eventKind', 'observedAt', 'provenance'],
    additionalProperties: true,
  }
  const disposeDshSessionStreamSource =
    typeof amadeus.registerSource === 'function'
      ? amadeus.registerSource({
          sourceId: 'src.dsh.session-stream',
          version: '1.0.0',
          eventType: 'evt.dsh.session-content',
          schema: DSH_SESSION_STREAM_SCHEMA,
          classification: 'shared-workspace-fact',
          maxPayloadBytes: 4096,
          expiresAt: studioExpiresAt,
          delivery: { kind: 'event' },
        })
      : () => {}
  const disposeDshSessionStream = amadeus.registerComponent(
    {
      category: 'input-channel',
      componentId: 'amadeus-dsh-session-stream',
      version: '1.0.0',
      capabilityId: 'cap.dsh.session-stream',
      sourceId: 'src.dsh.session-stream',
      classifications: ['shared-workspace-fact'],
      inputs: [],
      outputs: [
        {
          direction: 'out',
          name: 'sessionEvent',
          eventType: 'evt.dsh.session-content',
          schema: DSH_SESSION_STREAM_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'shared-workspace-fact',
        },
      ],
      activations: ['finite', 'streaming'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 2000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    () => ({
      sessionEvent: {
        sessionId: 'global',
        eventKind: 'status',
        rawAssistantText: '',
        observedAt: Date.now(),
        provenance: 'fact',
        watchedSessionIds: typeof amadeus.listWatchedSessionIds === 'function' ? amadeus.listWatchedSessionIds() : [],
      },
    }),
  )

  const STUDIO_SIGNAL_SCHEMA = {
    type: 'object',
    properties: {
      intent: { type: 'string', maxLength: 64 },
      reason: { type: 'string', maxLength: 256 },
      actions: {
        type: 'array',
        maxItems: 8,
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', maxLength: 32 },
            sessionId: { type: 'string', maxLength: 128 },
            workspaceId: { type: 'string', maxLength: 128 },
            title: { type: 'string', maxLength: 128 },
            prompt: { type: 'string', maxLength: 1024 },
            mode: { type: 'string', maxLength: 32 },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
      correlationId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer', minimum: 0 },
    },
    required: ['intent', 'actions', 'correlationId', 'generation'],
    additionalProperties: false,
  }
  const disposeStudioSseOut = amadeus.registerComponent(
    {
      category: 'output-channel',
      componentId: 'amadeus-studio-sse-out',
      version: '1.0.0',
      capabilityId: 'cap.studio.sse-out',
      maxInstances: 4,
      audienceScope: 'local-audio',
      trustTier: 'local-owner',
      classifications: ['speech-utterance'],
      inputs: [
        {
          direction: 'in',
          name: 'utterance',
          eventType: 'evt.speech.utterance',
          transport: 'text-stream',
          schema: STUDIO_UTTERANCE_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-utterance',
          required: true,
          purpose: 'consume',
        },
      ],
      outputs: [],
      activations: ['finite', 'streaming'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => {
      const utt = inputs.utterance ?? {}
      if (typeof exec.runtimeContext?.onOutputDelivered === 'function') {
        exec.runtimeContext.onOutputDelivered(utt)
      }
      return {}
    },
  )
  const disposeSessionDispatcher = amadeus.registerComponent(
    {
      category: 'processing',
      componentId: 'amadeus-dsh-session-dispatcher',
      version: '1.0.0',
      capabilityId: 'cap.dsh.session-dispatcher',
      maxInstances: 4,
      execution: 'native',
      classifications: ['speech-intent'],
      inputs: [
        {
          direction: 'in',
          name: 'structuredSignal',
          eventType: 'evt.cognition.structured-signal',
          transport: 'structured-envelope',
          schema: STUDIO_SIGNAL_SCHEMA,
          maxPayloadBytes: 8192,
          classification: 'speech-intent',
          required: true,
          purpose: 'consume',
        },
      ],
      outputs: [],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 15000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    async () => ({}),
  )

  /* Part II: Compose battle-tested foreground interactive stages as first-class components & AmadeusNodes on TopologyRuntime. */
  const FG_ENVELOPE_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: [],
    properties: {
      text: { type: 'string', maxLength: 16000 },
      handleId: { type: 'string', maxLength: 128 },
      sessionId: { type: 'string', maxLength: 128 },
      taskId: { type: 'string', maxLength: 128 },
      role: { type: 'string', maxLength: 128 },
      upstreamNodeId: { type: 'string', maxLength: 128 },
      causationId: { type: 'string', maxLength: 128 },
      correlationId: { type: 'string', maxLength: 128 },
      summary: { type: 'string', maxLength: 2048 },
      expression: { type: 'string', maxLength: 64 },
      motion: { type: 'string', maxLength: 64 },
      utteranceId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer' },
      sourceId: { type: 'string', maxLength: 128 },
      stream: { type: 'string', maxLength: 64 },
      kind: { type: 'string', maxLength: 64 },
    },
  }
  const fgEnvIn = {
    direction: 'in',
    name: 'input',
    eventType: 'amadeus.envelope',
    schema: FG_ENVELOPE_SCHEMA,
    classification: 'local-text',
    maxPayloadBytes: 16384,
    required: false,
    purpose: 'consume',
  }
  const fgEnvOut = {
    direction: 'out',
    name: 'output',
    eventType: 'amadeus.envelope',
    schema: FG_ENVELOPE_SCHEMA,
    classification: 'local-text',
    maxPayloadBytes: 16384,
  }
  const fgBuiltinDisposers = []
  const regFgSource = (decl) => {
    if (typeof amadeus.registerSource === 'function') {
      fgBuiltinDisposers.push(amadeus.registerSource(decl))
    }
  }
  const regFgComp = (decl, handler, hooks = {}) => {
    fgBuiltinDisposers.push(amadeus.registerComponent(decl, handler, { builtin: true, ...hooks }))
  }
  const unwrapEnvText = (inputs) => {
    const primary = inputs?.transcript ?? inputs?.input ?? Object.values(inputs || {})[0]
    if (typeof primary === 'string') return primary
    if (primary && typeof primary === 'object') return String(primary.text || primary.summary || '')
    return ''
  }

  regFgSource({
    sourceId: 'src.input.mic-in',
    version: '1.0.0',
    eventType: 'amadeus.envelope',
    schema: FG_ENVELOPE_SCHEMA,
    classification: 'local-text',
    maxPayloadBytes: 16384,
    expiresAt: studioExpiresAt,
    delivery: { kind: 'event' },
  })
  regFgComp(
    {
      category: 'input-channel',
      componentId: 'amadeus-fg-mic-in',
      version: '1.0.0',
      capabilityId: 'cap.input.mic-in',
      sourceId: 'src.input.mic-in',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => ({
      output: {
        text: unwrapEnvText(inputs),
        sourceId: 'src.input.mic-in',
        generation: exec.generation,
        correlationId: exec.runId,
      },
    }),
  )
  regFgSource({
    sourceId: 'src.input.sensory-vision',
    version: '1.0.0',
    eventType: 'amadeus.envelope',
    schema: FG_ENVELOPE_SCHEMA,
    classification: 'local-text',
    maxPayloadBytes: 16384,
    expiresAt: studioExpiresAt,
    delivery: { kind: 'event' },
  })
  regFgComp(
    {
      category: 'input-channel',
      componentId: 'amadeus-fg-sensory-vision',
      version: '1.0.0',
      capabilityId: 'cap.input.sensory-vision',
      sourceId: 'src.input.sensory-vision',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 10000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => {
      const latest = screenFrameBuffer[screenFrameBuffer.length - 1] || cameraFrameBuffer[cameraFrameBuffer.length - 1] || null
      return {
        output: {
          text: unwrapEnvText(inputs) || String(latest?.summary || ''),
          ...(latest?.handleId ? { handleId: latest.handleId } : {}),
          sourceId: 'src.input.sensory-vision',
          generation: exec.generation,
          correlationId: exec.runId,
        },
      }
    },
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-fg-vad',
      version: '1.0.0',
      capabilityId: 'cap.voice.vad',
      execution: 'native',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => ({ output: { text: unwrapEnvText(inputs), generation: exec.generation, correlationId: exec.runId } }),
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-fg-asr',
      version: '1.0.0',
      capabilityId: 'cap.voice.asr',
      execution: 'native',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 10000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => ({ output: { text: unwrapEnvText(inputs), generation: exec.generation, correlationId: exec.runId } }),
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-turn-manager',
      version: '1.0.0',
      capabilityId: 'cap.dialog.turn-manager',
      execution: 'native',
      maxInstances: 4,
      classifications: ['speech-transcript', 'local-text'],
      inputs: [
        {
          direction: 'in',
          name: 'transcript',
          eventType: 'evt.voice.transcript',
          schema: STUDIO_TURN_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-transcript',
          required: false,
          purpose: 'consume',
        },
        fgEnvIn,
      ],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: {
        context: true,
        receipt: true,
        cancel: true,
        quiescent: true,
        policyModulation: { supported: true, maxPayloadBytes: 4096 },
      },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    async (inputs, exec) => {
      const text = unwrapEnvText(inputs)
      const evalFn = exec.runtimeContext?.evaluateTurnArbitration
      const arb =
        typeof evalFn === 'function'
          ? await evalFn({ text, generation: exec.generation, runId: exec.runId })
          : { decision: 'direct', reason: 'default-idle' }
      return {
        output: {
          text,
          kind: String(arb?.decision || 'direct'),
          summary: String(arb?.reason || ''),
          upstreamNodeId: exec.nodeId,
          generation: exec.generation,
          correlationId: exec.runId,
        },
      }
    },
    {
      onPolicyModulation: (policy) => {
        const tm = amadeus.getRuntimeHandle('duplex:turn-manager')
        if (tm && typeof tm.updatePolicy === 'function') {
          tm.updatePolicy(policy)
        }
        return { applied: true, quiescent: true }
      },
    },
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-fg-cognition-router',
      version: '1.0.0',
      capabilityId: 'cap.cognition.router',
      execution: 'native',
      maxInstances: 4,
      classifications: ['speech-transcript', 'local-text'],
      inputs: [
        {
          direction: 'in',
          name: 'transcript',
          eventType: 'evt.voice.transcript',
          schema: STUDIO_TURN_SCHEMA,
          maxPayloadBytes: 4096,
          classification: 'speech-transcript',
          required: false,
          purpose: 'consume',
        },
        fgEnvIn,
      ],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 16, maxWallMs: 65000, maxTokens: 16384 },
      expiresAt: studioExpiresAt,
    },
    async (inputs, exec) => {
      const primary = inputs?.input ?? inputs?.transcript ?? {}
      const text = unwrapEnvText(inputs)
      const driveRouter = exec.runtimeContext?.executeRouterTurn
      if (typeof driveRouter === 'function') {
        const out = await driveRouter({
          text,
          arbitrationDecision: typeof primary?.kind === 'string' ? primary.kind : 'direct',
          arbitrationReason: typeof primary?.summary === 'string' ? primary.summary : '',
          generation: exec.generation,
          runId: exec.runId,
        })
        return {
          output: {
            text: typeof out?.text === 'string' ? out.text : '',
            ...(out?.expression ? { expression: String(out.expression) } : {}),
            ...(out?.motion ? { motion: String(out.motion) } : {}),
            ...(out?.utteranceId ? { utteranceId: String(out.utteranceId) } : {}),
            kind: typeof out?.routeUsed === 'string' ? out.routeUsed : 'dsh-native-router',
            upstreamNodeId: exec.nodeId,
            generation: exec.generation,
            correlationId: exec.runId,
          },
        }
      }
      if (
        typeof exec.runtimeContext?.onSpeechComplete === 'function' &&
        typeof amadeus.invokeRegisteredComponent === 'function'
      ) {
        const composed = await amadeus.invokeRegisteredComponent(
          'cap.cognition.speech-composer',
          {
            directTranscript: {
              text,
              correlationId: String(primary?.correlationId || exec.runId),
              generation: typeof primary?.generation === 'number' ? primary.generation : exec.generation,
              ...(typeof primary?.emotionHint === 'string' ? { emotionHint: primary.emotionHint } : {}),
            },
          },
          exec,
        )
        const utt = composed?.utterance && typeof composed.utterance === 'object' ? composed.utterance : {}
        return {
          output: {
            text: typeof utt.text === 'string' ? utt.text : text,
            ...(utt.live2d?.expression ? { expression: String(utt.live2d.expression) } : {}),
            ...(utt.live2d?.motion ? { motion: String(utt.live2d.motion) } : {}),
            ...(utt.utteranceId ? { utteranceId: String(utt.utteranceId) } : {}),
            kind: 'speech-composer-fallback',
            upstreamNodeId: exec.nodeId,
            generation: exec.generation,
            correlationId: exec.runId,
          },
        }
      }
      return {
        output: {
          text,
          upstreamNodeId: exec.nodeId,
          generation: exec.generation,
          correlationId: exec.runId,
        },
      }
    },
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-fg-speech-sanitizer',
      version: '1.0.0',
      capabilityId: 'cap.speech.sanitizer',
      execution: 'native',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => ({
      output: {
        text: stripAvatarControlTags(unwrapEnvText(inputs)),
        upstreamNodeId: exec.nodeId,
        generation: exec.generation,
        correlationId: exec.runId,
      },
    }),
  )
  regFgComp(
    {
      category: 'processing',
      componentId: 'amadeus-fg-tts',
      version: '1.0.0',
      capabilityId: 'cap.voice.tts',
      execution: 'native',
      maxInstances: 4,
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [fgEnvOut],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 15000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => ({
      output: {
        text: unwrapEnvText(inputs),
        upstreamNodeId: exec.nodeId,
        generation: exec.generation,
        correlationId: exec.runId,
      },
    }),
  )
  regFgComp(
    {
      category: 'output-channel',
      componentId: 'amadeus-fg-voice-speaker',
      version: '1.0.0',
      capabilityId: 'cap.output.voice-speaker',
      maxInstances: 4,
      audienceScope: 'local-audio',
      trustTier: 'local-owner',
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 10000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs, exec) => {
      const txt = stripAvatarControlTags(unwrapEnvText(inputs))
      if (txt && typeof exec.runtimeContext?.onOutputDelivered === 'function') {
        exec.runtimeContext.onOutputDelivered({ text: txt, generation: exec.generation })
      }
      return {}
    },
  )
  regFgComp(
    {
      category: 'output-channel',
      componentId: 'amadeus-fg-avatar-control',
      version: '1.0.0',
      capabilityId: 'cap.output.avatar-control',
      maxInstances: 4,
      audienceScope: 'local-avatar',
      trustTier: 'local-owner',
      classifications: ['local-text'],
      inputs: [fgEnvIn],
      outputs: [],
      activations: ['finite', 'event-driven'],
      control: { context: true, receipt: true, cancel: true, quiescent: true },
      budget: { maxSteps: 8, maxWallMs: 5000, maxTokens: 0 },
      expiresAt: studioExpiresAt,
    },
    (inputs) => {
      const primary = inputs?.input && typeof inputs.input === 'object' ? inputs.input : {}
      if (primary.expression || primary.motion) {
        try {
          dispatchAvatarAction({ expression: primary.expression, motion: primary.motion })
        } catch {}
      }
      return {}
    },
  )

  const FOREGROUND_DUPLEX_TOPOLOGY_ID = 'topo.foreground.duplex'
  const FOREGROUND_DUPLEX_RENEW_MARGIN_MS = 300_000
  let lastTopologyCompileError = null
  const ensureForegroundDuplexTopology = async () => {
    const existing =
      typeof amadeus.getMountedTopology === 'function'
        ? amadeus.getMountedTopology(FOREGROUND_DUPLEX_TOPOLOGY_ID)
        : undefined
    const existingExp = Number(existing?.pipeline?.expiresAt || 0)
    if (existing && existing.status === 'active' && existingExp > Date.now() + FOREGROUND_DUPLEX_RENEW_MARGIN_MS) {
      return existing
    }
    if (typeof amadeus.submitDynamicTopology !== 'function') return null
    try {
      const mounted = await amadeus.submitDynamicTopology({
        topologyId: FOREGROUND_DUPLEX_TOPOLOGY_ID,
        label: 'Amadeus Foreground Interactive Duplex Pipeline',
        runMode: 'continuous',
        interruptDomain: 'foreground-dialog',
        autoExecute: false,
        createdBy: 'config',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'studio-turn-in', capabilityId: 'cap.studio.turn-in' },
          { nodeId: 'turn-arbiter', capabilityId: 'cap.dialog.turn-manager' },
          { nodeId: 'router-speech-composer', capabilityId: 'cap.cognition.router' },
          { nodeId: 'speech-sanitizer', capabilityId: 'cap.speech.sanitizer' },
          { nodeId: 'speaker-studio-sse-out', capabilityId: 'cap.output.voice-speaker' },
          { nodeId: 'avatar-control', capabilityId: 'cap.output.avatar-control' },
        ],
        edges: [
          { fromNodeId: 'studio-turn-in', toNodeId: 'turn-arbiter' },
          { fromNodeId: 'turn-arbiter', toNodeId: 'router-speech-composer' },
          { fromNodeId: 'router-speech-composer', toNodeId: 'speech-sanitizer' },
          { fromNodeId: 'speech-sanitizer', toNodeId: 'speaker-studio-sse-out' },
          { fromNodeId: 'router-speech-composer', toNodeId: 'avatar-control' },
        ],
        workspaceRelations: [
          {
            nodeId: 'router-speech-composer',
            readFields: ['focus', 'intents', 'control'],
            writeKinds: ['state'],
            writeFields: ['summary', 'status'],
          },
        ],
      })
      if (mounted?.ok && mounted.topology) {
        lastTopologyCompileError = null
        return mounted.topology
      }
      lastTopologyCompileError = String(mounted?.message || mounted?.code || 'foreground-duplex-compile-error')
    } catch (err) {
      lastTopologyCompileError = err instanceof Error ? err.message : String(err)
    }
    return null
  }
  await ensureForegroundDuplexTopology()

  let negotiatedSpeechToSse = null
  let negotiatedSpeechToDispatcher = null
  let unsubSignalChannel = null
  const activeSignalContexts = new Map()

  const ensureDefaultPortChannels = () => {
    if (typeof amadeus.negotiatePortChannel !== 'function') return
    if (!negotiatedSpeechToSse || negotiatedSpeechToSse.edge.metrics().disposed) {
      const ch1 = amadeus.negotiatePortChannel({
        channelId: 'chan.default.speech-to-sse',
        fromComponentId: 'amadeus-speech-composer',
        fromPortName: 'utterance',
        fromInstanceId: 'speech-composer#default',
        toComponentId: 'amadeus-studio-sse-out',
        toPortName: 'utterance',
        toInstanceId: 'studio-sse-out#default',
      })
      if (ch1.ok && ch1.value) negotiatedSpeechToSse = ch1.value
    }
    if (!negotiatedSpeechToDispatcher || negotiatedSpeechToDispatcher.edge.metrics().disposed) {
      const ch2 = amadeus.negotiatePortChannel({
        channelId: 'chan.default.speech-to-dispatcher',
        fromComponentId: 'amadeus-speech-composer',
        fromPortName: 'structuredSignal',
        fromInstanceId: 'speech-composer#default',
        toComponentId: 'amadeus-dsh-session-dispatcher',
        toPortName: 'structuredSignal',
        toInstanceId: 'dsh-session-dispatcher#default',
      })
      if (ch2.ok && ch2.value) {
        negotiatedSpeechToDispatcher = ch2.value
        const sub = ch2.value.edge.subscribe((frame) => {
          const payload = frame?.payload
          if (!payload || typeof payload !== 'object') return
          const ctxRec = activeSignalContexts.get(payload.correlationId)
          if (!ctxRec) return
          const runPromise = handleNegotiatedStructuredSignal(payload, ctxRec)
          ctxRec.pendingPromises.push(runPromise)
        })
        if (sub.ok && typeof sub.value === 'function') {
          unsubSignalChannel = sub.value
        }
      }
    }
  }

  let lastRouteTelemetry = {
    mode: 'fast-direct',
    reason: 'idle',
    deliberationSkipped: true,
    topologySummary: 'cap.studio.turn-in -> cap.cognition.speech-composer -> cap.studio.sse-out',
    recordedAt: Date.now(),
  }
  const resolvedSettingsPath = resolveSettingsPath(settingsPath)
  let persistedSettings = loadPersistedSettingsSafe(resolvedSettingsPath, initialSettings)
  if (persistedSettings.amadeusPermissionPreset && typeof amadeus.setAmadeusPermissionPreset === 'function') {
    try {
      amadeus.setAmadeusPermissionPreset(persistedSettings.amadeusPermissionPreset)
    } catch {}
  }
  let lastPersistenceSource = resolvedSettingsPath ? 'file-fallback' : 'memory-only'
  let lastPersonaName = persistedSettings.personaName
  let lastPersonaStyle = persistedSettings.personaStyle
  let lastLlmConfig = {
    mode: persistedSettings.llmMode,
    dshProvider: persistedSettings.dshProvider,
    dshModel: persistedSettings.dshModel,
    model: persistedSettings.directModel,
    visionModel: persistedSettings.visionModel,
  }
  let turnSeq = 0

  const syncPersonaAuthorityFromSettings = async (settings) => {
    if (!amadeus.personaAuthority || typeof amadeus.personaAuthority.updateBasePersona !== 'function') {
      return { ok: true, code: 'unavailable' }
    }
    try {
      return await amadeus.personaAuthority.updateBasePersona({
        personaName: String(settings.personaName || DEFAULT_PERSISTED_SETTINGS.personaName).slice(0, 64),
        basePrompt: String(settings.personaStyle || DEFAULT_PERSISTED_SETTINGS.personaStyle),
        authorizedByHuman: true,
        evidenceRecordIds: ['settings-propagate'],
      })
    } catch (err) {
      return { ok: false, code: 'exception', error: err instanceof Error ? err.message : String(err) }
    }
  }

  const propagateSettingsToComponents = (settings) => {
    void syncPersonaAuthorityFromSettings(settings)
    const propagated = {}
    if (typeof amadeus.modulateComponentPolicy !== 'function') {
      return propagated
    }
    const mountedById = new Map(amadeus.catalogSnapshot().components.map((c) => [c.componentId, c]))
    const salienceByRestraint = { active: 0.45, balanced: 0.65, quiet: 0.85 }
    const targets = [
      {
        componentId: 'amadeus-speech-composer',
        policy: {
          personaName: String(settings.personaName || DEFAULT_PERSISTED_SETTINGS.personaName).slice(0, 64),
          personaStyle: String(settings.personaStyle || DEFAULT_PERSISTED_SETTINGS.personaStyle).slice(0, 131072),
          spokenOnly: true,
          subtitleLanguage: settings.subtitleLanguage || DEFAULT_PERSISTED_SETTINGS.subtitleLanguage,
          speechLanguage: settings.speechLanguage || DEFAULT_PERSISTED_SETTINGS.speechLanguage,
        },
      },
      {
        componentId: 'amadeus-turn-manager',
        policy: {
          doNotDisturb: Boolean(settings.doNotDisturb),
          cooldownMs: Number(settings.proactiveCooldownMs) || 45000,
          minSalience: salienceByRestraint[settings.proactiveRestraint] ?? 0.65,
        },
      },
      {
        componentId: 'amadeus-screen-observer-in',
        policy: {
          enabled: Boolean(settings.screenObserveEnabled || screenObserveTimer !== null),
          fps: clampVisionFps(settings.screenFps, DEFAULT_SCREEN_FPS),
          intervalMs: fpsToIntervalMs(settings.screenFps, DEFAULT_SCREEN_FPS),
        },
      },
      {
        componentId: 'amadeus-video-call-in',
        policy: {
          enabled: Boolean(settings.videoCallEnabled || videoObserveTimer !== null),
          fps: clampVisionFps(settings.cameraFps, DEFAULT_CAMERA_FPS),
          intervalMs: fpsToIntervalMs(settings.cameraFps, DEFAULT_CAMERA_FPS),
        },
      },
      {
        componentId: 'amadeus-voice-vad',
        policy: {
          vadEnergyThreshold: Number(settings.vadThreshold) || 0.045,
        },
      },
    ]

    const nowMs = Date.now()
    for (const target of targets) {
      const decl = mountedById.get(target.componentId)
      if (!decl) continue
      try {
        const res = amadeus.modulateComponentPolicy({
          capabilityId: decl.capabilityId,
          version: decl.version,
          requestMessageId: `settings-mod-${target.componentId}-${nowMs}`,
          policy: target.policy,
          nowMs,
        })
        propagated[target.componentId] = {
          ok: Boolean(res?.ok),
          code: res?.code ?? (res?.ok ? 'ok' : 'error'),
          receiptsCount: Array.isArray(res?.receipts) ? res.receipts.length : 0,
        }
      } catch (err) {
        propagated[target.componentId] = {
          ok: false,
          code: 'error',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    }
    /* Spec 016: Hot-reschedule active camera/screen capture intervals ONLY when FPS setting actually changed. */
    const nextCamFps = clampVisionFps(settings.cameraFps, DEFAULT_CAMERA_FPS)
    const nextScrFps = clampVisionFps(settings.screenFps, DEFAULT_SCREEN_FPS)
    if (nextCamFps !== lastPropagatedCameraFps) {
      lastPropagatedCameraFps = nextCamFps
      videoActiveIntervalMs = fpsToIntervalMs(nextCamFps, DEFAULT_CAMERA_FPS)
      if (videoObserveActive && videoObserveTimer !== null && typeof activeVideoRunnerFn === 'function') {
        clearInterval(videoObserveTimer)
        const fn = activeVideoRunnerFn
        videoObserveTimer = setInterval(fn, videoActiveIntervalMs)
      }
    }
    if (nextScrFps !== lastPropagatedScreenFps) {
      lastPropagatedScreenFps = nextScrFps
      screenActiveIntervalMs = fpsToIntervalMs(nextScrFps, DEFAULT_SCREEN_FPS)
      if (screenObserveActive && screenObserveTimer !== null && typeof activeScreenRunnerFn === 'function') {
        clearInterval(screenObserveTimer)
        const fn = activeScreenRunnerFn
        screenObserveTimer = setInterval(fn, screenActiveIntervalMs)
      }
    }
    visualStreamNode.setVisionTuning?.({
      motionThreshold: settings.visionMotionThreshold,
      watchPatrolIntervalMs: settings.visionWatchPatrolIntervalMs,
      idlePatrolIntervalMs: settings.visionIdlePatrolIntervalMs,
      qualityMode: settings.visionQualityMode || 'auto',
    })
    void visualStreamNode
      .control({
        action: 'modulatePolicy',
        requestMessageId: `settings-vis-quality-${nowMs}`,
        policy: {
          defaultQuality: settings.visionQualityMode || 'auto',
          motionThreshold: settings.visionMotionThreshold,
          watchPatrolIntervalMs: settings.visionWatchPatrolIntervalMs,
          idlePatrolIntervalMs: settings.visionIdlePatrolIntervalMs,
        },
      })
      .catch(() => {})
    return propagated
  }

  const persistSettingsWithHost = async (nextSettings) => {
    const clean = {
      ...DEFAULT_PERSISTED_SETTINGS,
      ...inspectAndSanitizeSettingsPatch(nextSettings, DEFAULT_PERSISTED_SETTINGS).patch,
    }
    let editedViaConfigEditor = false
    let configEditorError = null
    const ce = typeof configEditorGetter === 'function' ? configEditorGetter() : null
    if (ce && typeof ce.edit === 'function') {
      try {
        await ce.edit(configEntryId, (draft) => ({
          ...(draft && typeof draft === 'object' ? draft : {}),
          settings: clean,
        }))
        editedViaConfigEditor = true
      } catch (err) {
        configEditorError = err instanceof Error ? err.message : String(err)
      }
    }
    const fileRes = savePersistedSettingsFileSafe(clean, resolvedSettingsPath)
    const persistenceSource = editedViaConfigEditor
      ? fileRes.wroteFile
        ? 'config-editor+file'
        : 'config-editor'
      : fileRes.wroteFile
        ? 'file-fallback'
        : 'memory-only'
    lastPersistenceSource = persistenceSource
    return {
      ok: editedViaConfigEditor || fileRes.ok,
      persistenceSource,
      settings: clean,
      path: fileRes.path,
      error: !editedViaConfigEditor && !fileRes.ok ? (configEditorError || fileRes.error) : undefined,
    }
  }

  /* Apply persisted settings to already-mounted components on boot. */
  propagateSettingsToComponents(persistedSettings)

  /* Milestone 1: Monotonic EventPipeline + shared SSE heartbeat + dead-socket pruning (zero 5-min idle drops). */
  if (typeof amadeus.configureEventPipeline === 'function' && (eventPipelinePath || eventPipelineMaxEvents !== 500)) {
    amadeus.configureEventPipeline({
      maxEvents: eventPipelineMaxEvents,
      ...(eventPipelinePath ? { filePath: eventPipelinePath } : {}),
    })
  }
  const localFallbackEvents = []
  let localFallbackSeq = 0
  const publishBridgeEvent = (eventName, payload) => {
    if (typeof amadeus.publishEvent === 'function') return amadeus.publishEvent(eventName, payload)
    localFallbackSeq += 1
    const entry = { seq: localFallbackSeq, eventName, payload, timestampMs: Date.now() }
    localFallbackEvents.push(entry)
    while (localFallbackEvents.length > eventPipelineMaxEvents) localFallbackEvents.shift()
    return entry
  }
  const replayBridgeEventsSince = (sinceSeq) => {
    if (typeof amadeus.replayEventsSince === 'function') return amadeus.replayEventsSince(sinceSeq)
    const earliest = localFallbackEvents[0]?.seq ?? localFallbackSeq
    if (sinceSeq >= localFallbackSeq) return { cursorGap: false, earliestSeq: earliest, latestSeq: localFallbackSeq, events: [] }
    if (localFallbackEvents.length === 0 || sinceSeq < earliest - 1) return { cursorGap: true, earliestSeq: earliest, latestSeq: localFallbackSeq, events: [] }
    return { cursorGap: false, earliestSeq: earliest, latestSeq: localFallbackSeq, events: localFallbackEvents.filter((e) => e.seq > sinceSeq) }
  }
  const getLatestEventSeq = () =>
    typeof amadeus.getEventPipelineCursor === 'function' ? amadeus.getEventPipelineCursor().latestSeq : localFallbackSeq

  let sseHeartbeatTimer = null
  const stopSseHeartbeat = () => {
    if (sseHeartbeatTimer !== null) {
      clearInterval(sseHeartbeatTimer)
      sseHeartbeatTimer = null
    }
  }
  const pruneAndHeartbeatSseClients = () => {
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) { sseClients.delete(client); continue }
      try { client.write(': heartbeat\n\n') } catch { sseClients.delete(client) }
    }
    if (sseClients.size === 0) stopSseHeartbeat()
  }
  const ensureSseHeartbeat = () => {
    if (sseHeartbeatTimer !== null || sseClients.size === 0) return
    const ms = Math.max(25, Number(sseHeartbeatMs) || 20000)
    sseHeartbeatTimer = setInterval(pruneAndHeartbeatSseClients, ms)
    sseHeartbeatTimer.unref?.()
  }

  const broadcastEvent = (eventName, payload) => {
    const entry = publishBridgeEvent(eventName, payload)
    for (const client of [...sseClients]) {
      if (!writeSse(client, eventName, payload, entry.seq)) sseClients.delete(client)
    }
    if (sseClients.size === 0) stopSseHeartbeat()
  }

  const getVoiceCtrl = () => {
    if (typeof voiceControllerGetter === 'function') {
      const provided = voiceControllerGetter()
      if (provided) return provided
    }
    const composite = amadeus.getRuntimeHandle('voice:controller')
    if (composite) return composite
    const vadStage = amadeus.getRuntimeHandle('voice:stage-vad')
    const ttsStage = amadeus.getRuntimeHandle('voice:stage-tts')
    const speakerStage = amadeus.getRuntimeHandle('voice:stage-speaker')
    if (!vadStage && !ttsStage && !speakerStage) return undefined
    return {
      performBargeIn(reason, nowMs = Date.now()) {
        if (vadStage && typeof vadStage.performBargeIn === 'function') {
          return vadStage.performBargeIn(reason, nowMs)
        }
        const nextGeneration = amadeus.advanceGeneration(nowMs)
        return { nextGeneration, receipts: [] }
      },
      metrics() {
        const vm = vadStage?.metrics?.() ?? {}
        const tm = ttsStage?.metrics?.() ?? {}
        const sm = speakerStage?.metrics?.() ?? {}
        return {
          speakerActive: Boolean(sm.speakerActive),
          echoSuppressedCount: vm.echoSuppressedCount ?? 0,
          bargeInCount: vm.bargeInCount ?? 0,
          ttsAbortedCount: tm.ttsAbortedCount ?? 0,
          stoppedMidUtteranceCount: sm.stoppedMidUtteranceCount ?? 0,
          droppedLateChunks: sm.droppedLateChunks ?? 0,
          bargeInReceipts: vm.bargeInReceipts ?? [],
        }
      },
    }
  }

  const getAvatarCtrl = () => {
    if (typeof avatarControllerGetter === 'function') {
      const provided = avatarControllerGetter()
      if (provided) return provided
    }
    return amadeus.getRuntimeHandle('avatar-vision:controller')
  }

  const listDshModelsSafe = async () => {
    try {
      if (typeof amadeus.listDshModels === 'function') {
        return [...(await amadeus.listDshModels())]
      }
    } catch {
      /* ignore */
    }
    return []
  }

  const listDshWorkspacesSafe = ({ includeAll = false } = {}) => {
    try {
      if (typeof amadeus.listDshWorkspaces === 'function') {
        const all = [...amadeus.listDshWorkspaces()]
        if (includeAll) return all
        const allowedIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
          ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
          : []
        if (allowedIds.length === 0) return all
        const allowedSet = new Set(allowedIds)
        return all.filter((w) => allowedSet.has(String(w.id || '').trim()))
      }
    } catch {
      /* ignore */
    }
    return []
  }

  /* R-5 Mechanical Allowed-Workspace Resolver: NEVER targets unauthorized or unclassified workspaces when allowedWorkspaceIds is non-empty. */
  const resolveAllowedWorkspace = (requestedWorkspaceId = null, textHint = '', selectedWorkspaceId = null) => {
    const allowedIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
      ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    const allowedWorkspaces = listDshWorkspacesSafe({ includeAll: false })
    if (allowedIds.length > 0) {
      if (allowedWorkspaces.length === 0) {
        return {
          ok: false,
          workspace: null,
          unauthorized: true,
          reason: '已配置的允许工作区均不可用，请在设置中重新勾选有效工作区后重试。',
        }
      }
      const reqId = typeof requestedWorkspaceId === 'string' ? requestedWorkspaceId.trim() : ''
      if (reqId) {
        const exact = allowedWorkspaces.find((w) => w.id === reqId)
        if (exact) return { ok: true, workspace: exact, unauthorized: false }
      }
      if (textHint) {
        const lower = String(textHint).toLowerCase()
        for (const w of allowedWorkspaces) {
          const id = String(w.id || '')
          const title = String(w.title || '')
          if (id && lower.includes(id.toLowerCase())) return { ok: true, workspace: w, unauthorized: false }
          if (title.length >= 2 && lower.includes(title.toLowerCase())) return { ok: true, workspace: w, unauthorized: false }
        }
      }
      const selId = typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId.trim() : ''
      if (selId) {
        const sel = allowedWorkspaces.find((w) => w.id === selId)
        if (sel) return { ok: true, workspace: sel, unauthorized: false }
      }
      const defId = typeof persistedSettings.defaultWorkspaceId === 'string' ? persistedSettings.defaultWorkspaceId.trim() : ''
      if (defId) {
        const defWs = allowedWorkspaces.find((w) => w.id === defId)
        if (defWs) return { ok: true, workspace: defWs, unauthorized: false }
      }
      /* Preserve order of allowedWorkspaceIds when selecting default fallback */
      for (const aid of allowedIds) {
        const hit = allowedWorkspaces.find((w) => w.id === aid)
        if (hit) return { ok: true, workspace: hit, unauthorized: false }
      }
      return { ok: true, workspace: allowedWorkspaces[0] ?? null, unauthorized: false }
    }
    const all = listDshWorkspacesSafe({ includeAll: true })
    const reqId = typeof requestedWorkspaceId === 'string' ? requestedWorkspaceId.trim() : ''
    if (reqId) {
      const exact = all.find((w) => w.id === reqId)
      if (exact) return { ok: true, workspace: exact, unauthorized: false }
    }
    if (textHint) {
      const lower = String(textHint).toLowerCase()
      for (const w of all) {
        const id = String(w.id || '')
        const title = String(w.title || '')
        if (id && lower.includes(id.toLowerCase())) return { ok: true, workspace: w, unauthorized: false }
        if (title.length >= 2 && lower.includes(title.toLowerCase())) return { ok: true, workspace: w, unauthorized: false }
      }
    }
    const selId = typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId.trim() : ''
    if (selId) {
      const sel = all.find((w) => w.id === selId)
      if (sel) return { ok: true, workspace: sel, unauthorized: false }
    }
    const defId = typeof persistedSettings.defaultWorkspaceId === 'string' ? persistedSettings.defaultWorkspaceId.trim() : ''
    if (defId) {
      const defWs = all.find((w) => w.id === defId)
      if (defWs) return { ok: true, workspace: defWs, unauthorized: false }
    }
    return { ok: true, workspace: all[0] ?? null, unauthorized: false }
  }

  const listDshTasksSafe = () => {
    try {
      if (typeof amadeus.listDshTasks === 'function') {
        return [...amadeus.listDshTasks()]
      }
    } catch {
      /* ignore */
    }
    return []
  }

  const normalizeFsPathForMatch = (p) =>
    String(p || '')
      .trim()
      .replace(/[\\/]+$/, '')
      .replace(/\\/g, '/')
      .toLowerCase()

  /* P0-2: Full allowed-workspace DSH session catalog (covers ALL ordinary + Amadeus sessions, R-5 fenced by allowedWorkspaceIds). */
  const listAllowedDshSessionsFull = async ({
    query = '',
    workspaceId = '',
    includeArchived = false,
    limit = 100,
  } = {}) => {
    const allowedIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
      ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    const allowedSet = allowedIds.length > 0 ? new Set(allowedIds) : null
    const requestedWsId = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (requestedWsId && allowedSet && !allowedSet.has(requestedWsId)) {
      return {
        ok: false,
        code: 'r5-unauthorized-workspace',
        error: `R-5 工作区围栏拒绝：工作区 ${requestedWsId} 不在 allowedWorkspaceIds 授权范围内。`,
        totalMatched: 0,
        sessions: [],
      }
    }
    const visibleWorkspaces = listDshWorkspacesSafe({ includeAll: false })
    const allWorkspaces = listDshWorkspacesSafe({ includeAll: true })
    const wsBySessionId = new Map()
    const wsEntries = []
    for (const w of allWorkspaces) {
      if (Array.isArray(w.sessionIds)) {
        for (const sid of w.sessionIds) {
          if (sid) wsBySessionId.set(String(sid), String(w.id))
        }
      }
      if (w.path) {
        wsEntries.push({ id: String(w.id), norm: normalizeFsPathForMatch(w.path) })
      }
    }
    wsEntries.sort((a, b) => b.norm.length - a.norm.length)
    const resolveSessionWsId = (sid, explicitWsId, cwd) => {
      if (explicitWsId && String(explicitWsId).trim()) return String(explicitWsId).trim()
      if (sid && wsBySessionId.has(sid)) return wsBySessionId.get(sid)
      if (cwd) {
        const nc = normalizeFsPathForMatch(cwd)
        const hit = wsEntries.find((w) => nc === w.norm || nc.startsWith(`${w.norm}/`))
        if (hit) return hit.id
      }
      return null
    }
    const archivedSet = new Set(
      typeof amadeus.listArchivedDshSessionIds === 'function' ? amadeus.listArchivedDshSessionIds() : [],
    )
    let rawSessions = []
    if (typeof amadeus.listDshSessions === 'function') {
      try {
        rawSessions = [...(await amadeus.listDshSessions({ limit: 500, includeArchived: true }))]
      } catch {
        rawSessions = []
      }
    }
    const mergedById = new Map()
    for (const s of rawSessions) {
      const sid = String(s?.sessionId || '').trim()
      if (!sid) continue
      const wsId = resolveSessionWsId(sid, s.workspaceId, s.cwd)
      mergedById.set(sid, {
        sessionId: sid,
        title: s.title ? redactSecretTokens(String(s.title)).slice(0, 120) : null,
        workspaceId: wsId,
        cwd: s.cwd ? redactSecretTokens(String(s.cwd)).slice(0, 200) : null,
        running: Boolean(s.running),
        archived: Boolean(s.archived) || archivedSet.has(sid),
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : 0,
      })
    }
    for (const t of listDshTasksSafe()) {
      const sid = String(t?.sessionId || '').trim()
      if (!sid) continue
      const existing = mergedById.get(sid)
      const wsId = resolveSessionWsId(sid, t.workspaceId || existing?.workspaceId, t.cwd || existing?.cwd)
      mergedById.set(sid, {
        sessionId: sid,
        title: existing?.title || (t.title ? redactSecretTokens(String(t.title)).slice(0, 120) : null) || null,
        workspaceId: wsId,
        cwd: existing?.cwd || (t.cwd ? redactSecretTokens(String(t.cwd)).slice(0, 200) : null) || null,
        running: Boolean(existing?.running) || t.status === 'running' || t.status === 'queued',
        archived: Boolean(existing?.archived) || archivedSet.has(sid),
        updatedAt: Math.max(Number(existing?.updatedAt) || 0, Number(t.updatedAt || t.createdAt) || 0),
      })
    }

    const q = String(query || '').trim().toLowerCase()
    const visibleWsIdSet = new Set(visibleWorkspaces.map((w) => String(w.id)))
    const filtered = []
    for (const s of mergedById.values()) {
      if (allowedSet) {
        if (!s.workspaceId || !allowedSet.has(s.workspaceId)) continue
      } else if (visibleWsIdSet.size > 0 && requestedWsId && s.workspaceId !== requestedWsId) {
        continue
      }
      if (requestedWsId && s.workspaceId !== requestedWsId) continue
      if (!includeArchived && s.archived) continue
      if (q) {
        const hay = `${s.title || ''} ${s.sessionId} ${s.cwd || ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      filtered.push(s)
    }

    filtered.sort((a, b) => {
      if (q) {
        const at = String(a.title || '').trim().toLowerCase()
        const bt = String(b.title || '').trim().toLowerCase()
        const aScore = at === q ? 3 : at.startsWith(q) ? 2 : at.includes(q) ? 1 : 0
        const bScore = bt === q ? 3 : bt.startsWith(q) ? 2 : bt.includes(q) ? 1 : 0
        if (bScore !== aScore) return bScore - aScore
      }
      if (a.archived !== b.archived) return a.archived ? 1 : -1
      return (b.updatedAt || 0) - (a.updatedAt || 0)
    })

    const maxItems = Math.max(1, Math.min(200, Number(limit) || 100))
    return {
      ok: true,
      totalMatched: filtered.length,
      allowedWorkspaceIds: allowedIds,
      sessions: filtered.slice(0, maxItems),
    }
  }

  const resolveAllowedSessionTarget = async ({
    sessionId = '',
    title = '',
    workspaceId = '',
    includeArchived = false,
  } = {}) => {
    const rawSid = String(sessionId || '').trim()
    const rawTitle = String(title || '').trim()
    const allowedIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
      ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    const allowedSet = allowedIds.length > 0 ? new Set(allowedIds) : null

    if (rawSid) {
      if (allowedSet) {
        const fullAll = await listAllowedDshSessionsFull({ includeArchived: true, limit: 200 })
        const inAllowed = fullAll.sessions.find((s) => s.sessionId === rawSid)
        if (!inAllowed) {
          /* Verify whether rawSid explicitly belongs to an unauthorized workspace. */
          const allWs = listDshWorkspacesSafe({ includeAll: true })
          const ownerWs = allWs.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(rawSid))
          if (ownerWs && !allowedSet.has(String(ownerWs.id))) {
            return {
              ok: false,
              code: 'r5-unauthorized-workspace',
              error: `R-5 工作区围栏拒绝：会话 ${rawSid} 属于未授权工作区 ${ownerWs.title || ownerWs.id}。`,
            }
          }
        }
      }
      return { ok: true, sessionId: rawSid, title: rawTitle || null }
    }

    if (!rawTitle) {
      return { ok: false, code: 'missing-session-target', error: '缺少 sessionId 或 title。' }
    }

    const listed = await listAllowedDshSessionsFull({
      workspaceId,
      includeArchived,
      limit: 200,
    })
    if (!listed.ok) return listed
    const q = rawTitle.toLowerCase()
    const exact = listed.sessions.find((s) => s.title && s.title.trim().toLowerCase() === q)
    if (exact) {
      return {
        ok: true,
        sessionId: exact.sessionId,
        title: exact.title,
        workspaceId: exact.workspaceId,
        archived: exact.archived,
        matchKind: 'exact-title',
      }
    }
    const partial = listed.sessions.find(
      (s) =>
        (s.title && s.title.toLowerCase().includes(q)) ||
        s.sessionId.toLowerCase() === q ||
        (s.title && q.includes(s.title.trim().toLowerCase()) && s.title.trim().length >= 2),
    )
    if (partial) {
      return {
        ok: true,
        sessionId: partial.sessionId,
        title: partial.title,
        workspaceId: partial.workspaceId,
        archived: partial.archived,
        matchKind: 'substring-title',
      }
    }
    return {
      ok: false,
      code: 'session-not-found',
      error: `在允许工作区中未找到标题匹配「${rawTitle}」的 DSH 会话（可先调用 session_list 确认完整标题）。`,
    }
  }

  const runBoundedModelText = async ({
    system,
    userText,
    maxTokens = 320,
    llmCfg = lastLlmConfig,
    signal,
    caller = 'runBoundedModelText',
    priority = 'background',
  }) => {
    const localCfg = loadLocalConfigSafe()
    const llmMode = llmCfg?.mode || 'dsh-auto'
    if (llmMode !== 'direct' && llmMode !== 'demo' && (typeof amadeus.invokeDshModel === 'function' || typeof amadeus.streamDshModel === 'function')) {
      const dshModels = await listDshModelsSafe()
      const candidates =
        llmCfg?.dshProvider && llmCfg?.dshModel
          ? [{ provider: llmCfg.dshProvider, model: llmCfg.dshModel }]
          : rankDshModels(dshModels)
      const invokeFn = typeof amadeus.invokeDshModel === 'function' ? amadeus.invokeDshModel.bind(amadeus) : amadeus.streamDshModel.bind(amadeus)
      for (const chosen of candidates) {
        if (signal?.aborted) return { ok: false, text: '', route: 'aborted' }
        const res = await invokeFn({
          provider: chosen.provider,
          model: chosen.model,
          system,
          userText,
          maxTokens,
          caller,
          priority,
          signal,
        })
        if (res.ok && res.value.text.trim().length > 0) {
          return { ok: true, text: res.value.text.trim(), route: `dsh:${chosen.provider}/${chosen.model}` }
        }
      }
    }
    if (llmMode !== 'demo') {
      const directKey =
        (typeof llmCfg?.apiKey === 'string' && llmCfg.apiKey.trim()) ||
        (!process.env.VITEST ? localCfg?.deepseek?.apiKey || '' : '')
      const directBase =
        (typeof llmCfg?.baseUrl === 'string' && llmCfg.baseUrl.trim()) ||
        localCfg?.deepseek?.baseUrl ||
        'https://api.deepseek.com/v1'
      const directModel =
        (typeof llmCfg?.model === 'string' && llmCfg.model.trim()) ||
        localCfg?.deepseek?.chatModel ||
        'deepseek-flash'
      if (directKey) {
        const res = await streamOpenAiCompatibleChat({
          baseUrl: directBase,
          apiKey: directKey,
          model: directModel,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userText },
          ],
          maxTokens,
          temperature: 0.2,
          signal,
        })
        if (typeof amadeus.recordLlmTrafficOutcome === 'function') {
          const is429 = /\b429\b|rate[\s_-]*limit|overloaded/i.test(String(res?.error || res?.message || ''))
          amadeus.recordLlmTrafficOutcome({
            provider: 'direct',
            model: directModel,
            caller,
            status: res.ok ? 'ok' : is429 ? 'rate-limited' : 'error',
          })
        }
        if (res.ok && res.text.trim().length > 0) {
          return { ok: true, text: res.text.trim(), route: `direct:${directModel}` }
        }
      }
    }
    return { ok: false, text: '', route: 'none' }
  }

  /* Unified Proactive Vocal Speech Coordinator (Addition 2):
   * Aggregates rapid concurrent background task completions / checkpoints / vision changes within
   * proactiveAggregateWindowMs, gates via amadeus-turn-manager + DND + active user speech check,
   * and broadcasts vocal proactive_speech SSE + avatar_action so client genuinely speaks aloud with Live2D lipsync. */
  const flushProactiveBatch = async (retryCount = 0) => {
    if (pendingProactiveBatch.length === 0) return
    const batch = pendingProactiveBatch.splice(0, 6)
    const hasHighRiskCheckpoint = batch.some((b) => b.highPriority)

    /* Respect DND: suppress vocal speech unless high-risk 1B checkpoint; still archive silently without internal tag prefix. */
    if (persistedSettings.doNotDisturb && !hasHighRiskCheckpoint) {
      for (const item of batch) {
        recordChatEntry({
          role: 'assistant',
          content: stripAvatarControlTags(item.summary.slice(0, 180)),
          provenance: 'proactive-peripheral',
          metaTitle: item.title,
          interrupted: false,
          generation: amadeus.currentGeneration(),
        })
      }
      broadcastEvent('state', buildSanitizedState())
      return
    }

    /* Defer cleanly if user is actively speaking or foreground turn is streaming (zero barge-over). */
    const userActivelySpeaking = activeControllers.size > 0 || Date.now() - lastUserVoiceAt < 2200
    if (userActivelySpeaking && retryCount < 3) {
      pendingProactiveBatch.unshift(...batch)
      if (proactiveFlushTimer) clearTimeout(proactiveFlushTimer)
      proactiveFlushTimer = setTimeout(() => {
        proactiveFlushTimer = null
        void flushProactiveBatch(retryCount + 1).catch(() => {})
      }, 1500)
      return
    }

    const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
    if (turnManager && typeof turnManager.evaluateProactiveTrigger === 'function' && !hasHighRiskCheckpoint) {
      const gate = turnManager.evaluateProactiveTrigger(
        {
          triggerKind: batch[0].triggerKind || 'task-report',
          summary: batch.map((b) => b.summary).join('；').slice(0, 260),
          salience: Math.max(...batch.map((b) => (typeof b.salience === 'number' ? b.salience : 0.85))),
        },
        Date.now(),
      )
      if (gate && gate.allowed === false && gate.reason === 'dnd-enabled') {
        return
      }
    }

    const wsFrame = amadeus.workspace.snapshot()
    const aggregatedCount = batch.length
    const directive =
      aggregatedCount === 1
        ? `事件来源「${batch[0].title}」：${batch[0].summary.slice(0, 600)}。请用 1~2 句自然简短口语主动向用户开口汇报结论，不要编造未查到的内容。`
        : `以下 ${aggregatedCount} 项并发后台事件刚刚完成，请你合并成一段 2~3 句简洁自然的中文口语，一次性向用户主动汇报重点：\n` +
          batch.map((b, i) => `${i + 1}. 【${b.title}】${b.summary.slice(0, 260)}`).join('\n')

    const renderedProactivePersona = renderAmadeusRoleplayPrompt({
      basePrompt: lastPersonaStyle,
      userName: persistedSettings.userAddressName || '',
      relationshipStage: persistedSettings.relationshipStage ?? 1,
      currentTimeText: formatLiveLocalClock(Date.now()),
      speechLanguage: persistedSettings.speechLanguage || 'auto',
      subtitleLanguage: persistedSettings.subtitleLanguage || 'auto',
      okabeMode: Boolean(persistedSettings.okabeMode),
      surface: 'foreground',
    })
    const projectionPrompt = getPromptBuilder()({
      workspaceFrame: wsFrame,
      allowedClassifications: allowedSpeechClassifications,
      personaName: lastPersonaName,
      personaStyle: renderedProactivePersona.staticPrefix,
      directive,
      transcriptText: `[主动播报聚合 x${aggregatedCount}] ${batch.map((b) => b.title).join('、')}`,
    })

    const reportSystem = [
      `你是 ${lastPersonaName}。人格与说话风格：${renderedProactivePersona.staticPrefix}。`,
      '你正在把刚完成的后台会话或观察结果，用简短自然的口语主动开口告诉用户。',
      '强制输出格式：开头必须输出英文标签 [exp:<key>][mot:<key>]，后接适合语音朗读的简短口语，绝不念 Markdown 符号。',
      '有效表情：neutral, joy, smile1, smile2, shy, shy2, surprise, anger, sadness, unhappy。',
      '有效动作：neutral, joy, smile1, smile2, shy, shy2, surprise, anger, sadness, unhappy, random1, random2, random3, random4, random5。',
    ].join('\n')

    const gen = amadeus.currentGeneration()
    const proactiveCtrl = new AbortController()
    const proactiveTimer = setTimeout(() => proactiveCtrl.abort('proactive-llm-timeout'), 4500)
    let res = { ok: false, text: '', route: 'fallback' }
    try {
      res = await runBoundedModelText({
        system: reportSystem,
        userText: projectionPrompt,
        maxTokens: 512,
        llmCfg: lastLlmConfig,
        signal: proactiveCtrl.signal,
      })
    } catch {
      res = { ok: false, text: '', route: 'fallback' }
    } finally {
      clearTimeout(proactiveTimer)
    }

    const anyError = batch.some((b) => b.status === 'error')
    let live2d = anyError ? { expression: 'unhappy', motion: 'unhappy' } : { expression: 'smile2', motion: 'random2' }
    let spokenText = ''
    if (res.ok && res.text) {
      const filter = createAvatarTagFilter((patch) => {
        live2d = {
          expression: patch.expression ?? live2d.expression,
          motion: patch.motion ?? live2d.motion,
        }
      })
      spokenText = stripAvatarControlTags(filter.push(res.text) + filter.flush())
    }
    if (!spokenText) {
      spokenText =
        aggregatedCount === 1
          ? `刚刚「${batch[0].title}」有结果了：${batch[0].summary.slice(0, 140)}`
          : `刚刚有 ${aggregatedCount} 项后台任务跑完了：${batch.map((b) => `「${b.title}」${b.summary.slice(0, 56)}`).join('；')}。`
    }

    await emitProactiveSpokenMessage({
      source: batch[0].source || 'dsh-task',
      title: batch.map((b) => b.title).join('、'),
      spokenText,
      taskId: batch[0].taskId || null,
      sessionId: batch[0].sessionId || null,
      taskIds: batch.map((b) => b.taskId).filter(Boolean),
      sessionIds: batch.map((b) => b.sessionId).filter(Boolean),
      aggregatedCount,
      workspaceTitle: batch[0].workspaceTitle || null,
      status: batch[0].status || 'completed',
      live2d,
      modelRouteUsed: res.route || 'dsh-proactive',
    })
  }

  const invokeJsonModel = async ({ system, userPayload, maxTokens = 320, timeoutMs = 6000, llmCfg = lastLlmConfig, signal = null }) => {
    const ctrl = new AbortController()
    const onParentAbort = () => ctrl.abort('parent-aborted')
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true })
    const tm = setTimeout(() => ctrl.abort('json-model-timeout'), timeoutMs)
    try {
      const out = await runBoundedModelText({ system, userText: typeof userPayload === 'string' ? userPayload : JSON.stringify(userPayload), maxTokens, llmCfg, signal: ctrl.signal })
      if (!out.ok || !out.text) return { ok: false, route: out.route || 'fallback', code: out.code || 'empty-output', error: out.error || 'empty model response', parsed: null }
      const m = /\{[\s\S]*\}/.exec(out.text)
      if (!m) return { ok: false, route: out.route || 'fallback', code: 'invalid-json', error: 'non-JSON output', parsed: null }
      try { return { ok: true, route: out.route || 'fallback', parsed: JSON.parse(m[0]) } } catch (e) { return { ok: false, route: out.route || 'fallback', code: 'json-parse-error', error: e instanceof Error ? e.message : 'JSON parse failed', parsed: null } }
    } catch (err) {
      return { ok: false, route: 'fallback', code: 'exception', error: err instanceof Error ? err.message : String(err), parsed: null }
    } finally {
      clearTimeout(tm)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
  }

  /* Model-driven semantic proactive speech decider (M1.5-R4). */
  const evaluateSemanticProactiveEvent = async ({
    title = '后台进展', eventKind = 'task-progress', summary = '', userPreference = '', highPriority = false,
  } = {}) => {
    const cleanSummary = stripAvatarControlTags(String(summary || '').slice(0, 420))
    if (!cleanSummary) return { ok: true, decision: 'absorb-silently', spokeAloud: false, reason: 'empty-summary', spokenText: '' }
    if (persistedSettings.doNotDisturb && !highPriority) return { ok: true, decision: 'absorb-silently', spokeAloud: false, reason: 'dnd-mechanical-floor', spokenText: '' }
    const activeIntents = (amadeus.workspace.snapshot().intents || []).filter((i) => i.status === 'active').map((i) => i.goal).slice(-3)
    const sys = '你是 Amadeus 主动汇报语义决策器。只输出严格JSON：{"decision":"speak-now"|"absorb-silently"|"defer-until-done","reason":"简短原因","spokenText":"仅speak-now时1~2句自然口语，无技术前缀"}。用户要求跟进或关键阻塞/出错/终态->speak-now，普通中间步骤->absorb-silently/defer-until-done。'
    const res = await invokeJsonModel({
      system: sys, maxTokens: 256, timeoutMs: 4500,
      userPayload: { activeIntents, userPreference: String(userPreference || ''), activeConversationBusy: activeControllers.size > 0 || Date.now() - lastUserVoiceAt < 2000, title: String(title || ''), eventKind: String(eventKind || 'task-progress'), summary: cleanSummary },
    })
    let decision = eventKind === 'task-completed' || highPriority ? 'speak-now' : 'absorb-silently'
    let reason = 'semantic-fallback', spokenText = ''
    if (res.ok && res.parsed) {
      if (['speak-now', 'absorb-silently', 'defer-until-done'].includes(res.parsed.decision)) decision = res.parsed.decision
      if (typeof res.parsed.reason === 'string' && res.parsed.reason.trim()) reason = res.parsed.reason.trim().slice(0, 120)
      if (typeof res.parsed.spokenText === 'string') spokenText = stripAvatarControlTags(res.parsed.spokenText)
    }
    let spokeAloud = false
    if (decision === 'speak-now') {
      spokenText = stripAvatarControlTags(spokenText || cleanSummary)
      const emitted = await emitProactiveSpokenMessage({ source: eventKind, title: String(title || ''), spokenText, semanticDecision: decision, semanticReason: reason, modelRouteUsed: res.route })
      spokeAloud = Boolean(emitted?.speakAloud)
    }
    return { ok: true, decision, reason, spokeAloud, spokenText: stripAvatarControlTags(spokenText), modelRouteUsed: res.route, metadata: { title: String(title || ''), eventKind: String(eventKind || '') } }
  }

  const enqueueProactiveEvent = (item) => {
    if (!item || !item.summary) return
    pendingProactiveBatch.push(item)
    if (proactiveFlushTimer) return
    const waitMs = Math.max(40, Number(proactiveAggregateWindowMs) || 900)
    proactiveFlushTimer = setTimeout(() => {
      proactiveFlushTimer = null
      void flushProactiveBatch(0).catch(() => {})
    }, waitMs)
  }

  const liveDeliveredTaskIds = new Set()

  const announceCompletedDshTask = async (task) => {
    if (!task || (task.status !== 'completed' && task.status !== 'error')) return
    if (announcedTaskIds.has(task.taskId)) return
    announcedTaskIds.add(task.taskId)
    const activeWatch = resolveEffectiveWatchPolicy(task.sessionId)
    if (activeWatch && activeWatch.active) {
      liveDeliveredTaskIds.add(task.taskId)
      const recentTurnEnd = sessionLastTurnEndAt.get(task.sessionId) || 0
      if (Date.now() - recentTurnEnd > 4000) {
        enqueueSessionContentEvaluation({
          eventId: `task-term-${task.taskId}`,
          sessionId: task.sessionId,
          sessionTitle: task.title || activeWatch.sessionTitle || task.sessionId.slice(0, 16),
          cwd: task.cwd || null,
          seq: null,
          eventKind: task.status === 'error' ? 'error' : 'turn-end',
          rawAssistantText:
            task.status === 'completed'
              ? String(task.summary || '').slice(0, 800)
              : `执行出错：${task.error || '未知异常'}`,
          toolNames: Array.isArray(task.toolCalls) ? task.toolCalls : [],
          toolResultSummary: '',
          isError: task.status === 'error',
          sessionRunning: false,
          provenance: 'fact',
          observedAt: Date.now(),
        })
      }
      return
    }
    if (isDecoupledTalkerActive() && durableExecutionStore) {
      /* Already durably enqueued in onDshTaskUpdate for GW -> Talker delivery; avoid duplicate legacy batch announcement. */
      return
    }
    liveDeliveredTaskIds.add(task.taskId)
    enqueueProactiveEvent({
      source: 'dsh-task',
      triggerKind: 'task-report',
      taskId: task.taskId,
      sessionId: task.sessionId,
      title: task.title || '后台任务',
      workspaceTitle: task.workspaceTitle || '默认',
      status: task.status,
      summary:
        task.status === 'completed'
          ? (task.summary || '已完成执行').slice(0, 420)
          : `执行出错：${task.error || '未知异常'}`,
      salience: 0.9,
      highPriority: false,
    })
  }

  /* ============================================================================
   * 014 Open-Context Real-Time Session Content Observation & Proactive Evaluator
   * Pipeline: dsh-session-stream -> global-workspace -> proactive-cognitive-evaluator
   * ============================================================================ */
  const sessionContentEventLog = []
  const sessionRecentExcerpts = new Map()
  const sessionEvalQueues = new Map()
  const sessionEvalRunning = new Set()
  const sessionLastProactiveSpokeAt = new Map()
  const sessionLastTurnEndAt = new Map()
  let realtimeEventEvalSeq = 0

  const resolveEffectiveWatchPolicy = (sessionId) => watchPolicyCtrl.resolveEffective(sessionId)

  const hashNormalizedExcerpt = (text) => {
    const norm = String(text || '')
      .replace(/\s+/g, '')
      .replace(/[，。！？、,.!?；;:："'“”‘’]/g, '')
      .toLowerCase()
      .slice(0, 160)
    return createHash('sha1').update(norm || 'empty').digest('hex').slice(0, 16)
  }

  const recordSessionExcerpt = (ev) => {
    const sid = ev.sessionId
    if (!sid) return
    const text = String(ev.rawAssistantText || ev.toolResultSummary || '').trim()
    if (!text) return
    const arr = sessionRecentExcerpts.get(sid) || []
    arr.push({
      seq: ev.seq,
      eventKind: ev.eventKind,
      text: text.slice(0, 500),
      observedAt: ev.observedAt,
    })
    if (arr.length > 8) arr.splice(0, arr.length - 8)
    sessionRecentExcerpts.set(sid, arr)
  }

  const evaluateRealtimeSessionEvent = async (ev) => {
    if (!ev || !ev.sessionId) return null
    /* Stage A Tail #1 (D1/D3): NEVER report Router's own internal turns as "「Amadeus Router」已完成" to user! */
    const isOwnRouterSession =
      ev.sessionId === nativeRouter?.sessionId ||
      Boolean(amadeus.isProtectedRouterSession?.(ev.sessionId)) ||
      String(ev.sessionTitle || '').trim() === 'Amadeus Router'
    if (isOwnRouterSession) {
      return {
        sessionId: ev.sessionId,
        action: 'silent-absorb',
        reason: 'router-own-session-never-user-report',
        spokeAloud: false,
        spokenText: '',
      }
    }
    const policy = resolveEffectiveWatchPolicy(ev.sessionId)
    if (!policy || !policy.active) return null
    const now = Date.now()
    const isRealtimeWatch = policy.cadenceMode === 'realtime-watch'
    const isTerminal = ev.eventKind === 'turn-end' || ev.eventKind === 'error'
    const rawText = String(ev.rawAssistantText || '').trim()
    const excerpts = sessionRecentExcerpts.get(ev.sessionId) || []

    const dedupBasis =
      ev.eventKind === 'turn-end'
        ? `turn-end:${ev.seq ?? ''}:${excerpts[excerpts.length - 1]?.text?.slice(0, 100) || rawText.slice(0, 100)}`
        : `${ev.eventKind}:${rawText || ev.toolResultSummary}`
    const contentHash = hashNormalizedExcerpt(dedupBasis)
    const alreadyReported = (policy.recentReports || []).some((r) => r && r.hash === contentHash)
    if (alreadyReported && !ev.isError) {
      realtimeEventEvalSeq += 1
      const skipEntry = {
        id: `cog-rt-${now}-${realtimeEventEvalSeq}`,
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle || policy.sessionTitle || ev.sessionId.slice(0, 16),
        seq: ev.seq,
        eventKind: ev.eventKind,
        cadenceMode: policy.cadenceMode,
        naturalDirective: policy.naturalDirective,
        sessionRunning: Boolean(ev.sessionRunning),
        eventObservedAt: ev.observedAt,
        action: 'silent-absorb',
        reason: 'dedup-already-reported',
        spokeAloud: false,
        spokenText: '',
        modelRouteUsed: 'mechanical-dedup',
        recordedAt: now,
      }
      cognitiveEventLog.push(skipEntry)
      if (cognitiveEventLog.length > 120) cognitiveEventLog.splice(0, cognitiveEventLog.length - 120)
      return skipEntry
    }

    if (persistedSettings.doNotDisturb && !ev.isError) {
      realtimeEventEvalSeq += 1
      const dndEntry = {
        id: `cog-rt-${now}-${realtimeEventEvalSeq}`,
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle || policy.sessionTitle || ev.sessionId.slice(0, 16),
        seq: ev.seq,
        eventKind: ev.eventKind,
        cadenceMode: policy.cadenceMode,
        naturalDirective: policy.naturalDirective,
        sessionRunning: Boolean(ev.sessionRunning),
        eventObservedAt: ev.observedAt,
        action: 'silent-absorb',
        reason: 'dnd-mechanical-floor',
        spokeAloud: false,
        spokenText: '',
        modelRouteUsed: 'mechanical-dnd',
        recordedAt: now,
      }
      cognitiveEventLog.push(dndEntry)
      if (cognitiveEventLog.length > 120) cognitiveEventLog.splice(0, cognitiveEventLog.length - 120)
      return dndEntry
    }

    /* Bypass 45s ambient cooldown when cadenceMode==='realtime-watch'; apply only short anti-self-excitation spacing. */
    if (isRealtimeWatch) {
      const lastSpoke = sessionLastProactiveSpokeAt.get(ev.sessionId) || 0
      const minGap = Math.max(20, Number(realtimeSpacingMs) || 1200)
      const waitNeeded = minGap - (Date.now() - lastSpoke)
      if (waitNeeded > 0 && waitNeeded <= 2500) {
        await new Promise((r) => setTimeout(r, waitNeeded))
      }
    }

    const recentSpokenReports = (policy.recentReports || []).slice(-6).map((r) => r.excerpt)
    const evalSystem = [
      '你是 Amadeus 的实时会话主动认知评估器（开放语境驱动，禁止任何固定总结模板或死枚举）。',
      '每次被关注会话产生实时内容事件（中间助手思考/判断句、最终回复、错误、或轮次结束）时，你必须严格依据用户当前生效的开放自然语言要求（naturalDirective）以及事件真实原文（rawAssistantText）自主决定：',
      '1) decision: "speak-now" 或 "silent-absorb"',
      '2) utterance: 仅当 decision="speak-now" 时给出自然口语播报内容（绝不包含 Markdown、绝不包含方括号技术标签）。',
      '只输出严格 JSON（禁止 Markdown 代码块）：{"decision":"speak-now"|"silent-absorb","reason":"简短中文原因","utterance":"..."}',
      '核心原则：',
      '- 严格遵守 naturalDirective 的时机与风格要求，绝不擅自改写成固定套路！',
      '- 当 naturalDirective 要求实时汇报/盯盘/转述中间关键判断、搜索结论、负面证据、下一步计划等，且当前事件（包括 sessionRunning=true 的 assistant-intermediate / assistant-final）包含这类真实判断句时：立即选择 "speak-now"，并在 utterance 中忠实传达或贴近原话转述该中间判断（不要硬写成“任务最终结论总结”）！',
      '- 当 naturalDirective 明确要求中间过程不要打扰/不用再报、等全部做完再总结，或 cadenceMode="ambient-low-friction" 且仅要求终态总结时：对所有中间事件（assistant-intermediate / assistant-final / tool-result）必须选择 "silent-absorb"（utterance 留空），仅在 eventKind="turn-end" 或 "error" 时选择 "speak-now" 基于 recentSessionExcerpts 给出简短总结！',
      '- 若本条内容与 recentSpokenReports 高度重复，或只是无实质内容的过渡寒暄，选择 "silent-absorb"。',
      '- 严禁编造 rawAssistantText 与 recentSessionExcerpts 中不存在的事实或数字。',
    ].join('\n')

    const evalPayload = {
      cadenceMode: policy.cadenceMode,
      naturalDirective: policy.naturalDirective,
      event: {
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle || policy.sessionTitle || ev.sessionId.slice(0, 16),
        eventKind: ev.eventKind,
        seq: ev.seq,
        sessionRunning: Boolean(ev.sessionRunning),
        observedAt: ev.observedAt,
        provenance: 'fact',
        rawAssistantText: rawText.slice(0, 1600),
        toolNames: Array.isArray(ev.toolNames) ? ev.toolNames.slice(0, 6) : [],
        toolResultSummary: String(ev.toolResultSummary || '').slice(0, 400),
        isError: Boolean(ev.isError),
      },
      recentSpokenReports,
      recentSessionExcerpts: excerpts.slice(-5),
    }

    /* Item 1B: Strict idempotent dedup & XML/JSON scrubbing for terminal session fallback announcements. */
    const sanitizeSpokenTerminalExcerpt = (input) => {
      let s = String(input || '')
      s = s
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/<\s*(?:path|tool_call|tool_result|function_calls|invoke|parameter|artifact|file|stdout|stderr)\b[^>]*>[\s\S]*?<\/\s*(?:path|tool_call|tool_result|function_calls|invoke|parameter|artifact|file|stdout|stderr)\s*>/gi, ' ')
        .replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+[^>]*)?>/g, ' ')
        .replace(/\{[^{}]*"(?:ok|status|bytes|code|error|path|result|receipts)"[^{}]*\}/g, ' ')
        .replace(/[A-Za-z]:\\[^\s"'`<>|]{3,}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      return stripAvatarControlTags(s).slice(0, 140)
    }
    if (!evaluateRealtimeSessionEvent._announcedTerminalSessions) {
      evaluateRealtimeSessionEvent._announcedTerminalSessions = new Map()
    }
    const announcedTerminalSessions = evaluateRealtimeSessionEvent._announcedTerminalSessions
    if (ev.sessionRunning) {
      announcedTerminalSessions.delete(ev.sessionId)
    }
    const prevTermAnnounced = isTerminal ? announcedTerminalSessions.get(ev.sessionId) : null
    if (
      isTerminal &&
      prevTermAnnounced &&
      (prevTermAnnounced.seq === ev.seq ||
        prevTermAnnounced.contentHash === contentHash ||
        !ev.sessionRunning)
    ) {
      realtimeEventEvalSeq += 1
      const termSkip = {
        id: `cog-rt-${Date.now()}-${realtimeEventEvalSeq}`,
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle || policy.sessionTitle || ev.sessionId.slice(0, 16),
        seq: ev.seq,
        eventKind: ev.eventKind,
        cadenceMode: policy.cadenceMode,
        naturalDirective: policy.naturalDirective,
        sessionRunning: Boolean(ev.sessionRunning),
        eventObservedAt: ev.observedAt,
        action: 'silent-absorb',
        reason: 'terminal-already-announced',
        spokeAloud: false,
        spokenText: '',
        modelRouteUsed: 'mechanical-terminal-dedup',
        recordedAt: Date.now(),
      }
      cognitiveEventLog.push(termSkip)
      if (cognitiveEventLog.length > 120) cognitiveEventLog.splice(0, cognitiveEventLog.length - 120)
      return termSkip
    }

    let decision = 'silent-absorb', reason = 'default-absorb', utterance = '', modelRouteUsed = 'fallback'
    const res = await invokeJsonModel({ system: evalSystem, userPayload: evalPayload, maxTokens: 320, timeoutMs: 8000 })
    modelRouteUsed = res.route || 'fallback'
    if (res.ok && res.parsed) {
      const parsed = res.parsed
      if (parsed.decision === 'speak-now' || parsed.decision === 'silent-absorb') decision = parsed.decision
      else if (parsed.action === 'proactive_speak') decision = 'speak-now'
      if (typeof parsed.reason === 'string' && parsed.reason.trim()) reason = parsed.reason.trim().slice(0, 160)
      const rawUtt = typeof parsed.utterance === 'string' ? parsed.utterance : typeof parsed.spokenText === 'string' ? parsed.spokenText : ''
      if (rawUtt.trim()) utterance = sanitizeSpokenTerminalExcerpt(rawUtt.trim())
    } else if (isRealtimeWatch && (ev.eventKind === 'assistant-intermediate' || ev.eventKind === 'assistant-final') && rawText.length >= 12) {
      const scrubbed = sanitizeSpokenTerminalExcerpt(rawText)
      if (scrubbed.length >= 6) {
        decision = 'speak-now'; reason = 'offline-fallback-realtime-watch'; utterance = scrubbed
      }
    } else if (isTerminal) {
      const scrubbed = sanitizeSpokenTerminalExcerpt(excerpts[excerpts.length - 1]?.text || rawText || '')
      decision = 'speak-now'; reason = res.code === 'exception' ? 'timeout-fallback-terminal' : 'offline-fallback-terminal'
      utterance = scrubbed
        ? `「${ev.sessionTitle || '后台会话'}」已完成：${scrubbed}`
        : `「${ev.sessionTitle || '后台会话'}」已处理结束。`
    }

    let spokeAloud = false
    let spokeAt = null
    if (decision === 'speak-now') {
      const finalText = sanitizeSpokenTerminalExcerpt(
        utterance ||
          (ev.eventKind === 'turn-end'
            ? `「${ev.sessionTitle || '后台会话'}」已完成。`
            : rawText.slice(0, 160)),
      )
      if (finalText) {
        spokeAt = Date.now()
        if (isTerminal) {
          announcedTerminalSessions.set(ev.sessionId, {
            seq: ev.seq,
            contentHash,
            announcedAt: spokeAt,
          })
          while (announcedTerminalSessions.size > 128) {
            const firstK = announcedTerminalSessions.keys().next().value
            if (!firstK) break
            announcedTerminalSessions.delete(firstK)
          }
        }
        sessionLastProactiveSpokeAt.set(ev.sessionId, spokeAt)
        policy.recentReports = [
          ...(policy.recentReports || []).slice(-11),
          {
            hash: contentHash,
            excerpt: finalText.slice(0, 160),
            eventKind: ev.eventKind,
            reportedAt: spokeAt,
          },
        ]
        saveWatchPoliciesSafe()
        await emitProactiveSpokenMessage({
          source: 'realtime-session-watch',
          title: ev.sessionTitle || policy.sessionTitle || '会话实时观测',
          spokenText: finalText,
          sessionId: ev.sessionId,
          status: ev.isError ? 'error' : ev.sessionRunning ? 'running' : 'completed',
          semanticDecision: decision,
          semanticReason: reason,
          modelRouteUsed,
        })
        utterance = finalText
        spokeAloud = true
      }
    }

    realtimeEventEvalSeq += 1
    const entry = {
      id: `cog-rt-${Date.now()}-${realtimeEventEvalSeq}`,
      sessionId: ev.sessionId,
      sessionTitle: ev.sessionTitle || policy.sessionTitle || ev.sessionId.slice(0, 16),
      seq: ev.seq,
      eventKind: ev.eventKind,
      cadenceMode: policy.cadenceMode,
      naturalDirective: policy.naturalDirective,
      sessionRunning: Boolean(ev.sessionRunning),
      eventObservedAt: ev.observedAt,
      rawAssistantExcerpt: rawText.slice(0, 220),
      action: decision,
      reason,
      spokeAloud,
      spokenText: spokeAloud ? utterance : '',
      spokeAt,
      latencyMs: spokeAt ? Math.max(0, spokeAt - ev.observedAt) : null,
      modelRouteUsed,
      recordedAt: Date.now(),
    }
    cognitiveEventLog.push(entry)
    if (cognitiveEventLog.length > 120) cognitiveEventLog.splice(0, cognitiveEventLog.length - 120)
    broadcastEvent('cognitive_event_decision', entry)
    return entry
  }

  const drainSessionEvalQueue = async (sessionId) => {
    if (sessionEvalRunning.has(sessionId)) return
    sessionEvalRunning.add(sessionId)
    try {
      while (true) {
        const q = sessionEvalQueues.get(sessionId)
        if (!q || q.length === 0) break
        const nextEv = q.shift()
        if (!nextEv) continue
        try {
          await evaluateRealtimeSessionEvent(nextEv)
        } catch {}
      }
    } finally {
      sessionEvalRunning.delete(sessionId)
      const q = sessionEvalQueues.get(sessionId)
      if (!q || q.length === 0) sessionEvalQueues.delete(sessionId)
    }
  }

  const pushSessionEvalItem = (ev) => {
    if (!ev || !ev.sessionId) return
    const q = sessionEvalQueues.get(ev.sessionId) || []
    while (q.length >= 16) {
      const dropIdx = q.findIndex((item) => item.eventKind !== 'turn-end' && item.eventKind !== 'error')
      if (dropIdx >= 0) q.splice(dropIdx, 1)
      else q.shift()
    }
    q.push(ev)
    sessionEvalQueues.set(ev.sessionId, q)
    void drainSessionEvalQueue(ev.sessionId)
  }

  /* Milestone 1.5 Coalescing Batcher (dsh-superagent Thread -> batch): coalesce rapid intermediate bursts per session
   * into 1 single ordered evaluation instead of N separate LLM API calls; flush terminal turn-end/error immediately. */
  const sessionContentBatcher =
    typeof amadeus.createEventCoalescingBatcher === 'function'
      ? amadeus.createEventCoalescingBatcher({
          windowMs: 120,
          maxBatchSize: 12,
          onFlush: (_sid, items) => {
            if (!items || items.length === 0) return
            if (items.length === 1) {
              pushSessionEvalItem(items[0])
              return
            }
            const last = items[items.length - 1]
            const mergedText = items
              .map((it) => String(it.rawAssistantText || '').trim())
              .filter(Boolean)
              .join('\n')
              .slice(-1600)
            const mergedTools = [...new Set(items.flatMap((it) => (Array.isArray(it.toolNames) ? it.toolNames : [])))]
            pushSessionEvalItem({
              ...last,
              rawAssistantText: mergedText || last.rawAssistantText,
              toolNames: mergedTools,
              coalescedCount: items.length,
            })
          },
        })
      : null

  const enqueueSessionContentEvaluation = (ev) => {
    if (!ev || !ev.sessionId) return
    if (!sessionContentBatcher) {
      pushSessionEvalItem(ev)
      return
    }
    sessionContentBatcher.enqueue(ev.sessionId, ev)
    if (ev.eventKind === 'turn-end' || ev.eventKind === 'error') {
      sessionContentBatcher.flush(ev.sessionId)
    }
  }

  for (const p of watchPolicies.values()) {
    if (p.active && p.targetSessionId !== 'global' && typeof amadeus.attachSessionRealtimeWatch === 'function') {
      const r = amadeus.attachSessionRealtimeWatch(p.targetSessionId)
      if (r?.realtimeAttached) {
        p.realtimeAttached = true
        p.attachSource = r.source || 'session-event-bus'
      }
    }
  }

  let unsubscribeSessionContent = null
  if (typeof amadeus.onSessionContentEvent === 'function') {
    unsubscribeSessionContent = amadeus.onSessionContentEvent((ev) => {
      if (!ev || !ev.sessionId) return
      const receivedAt = Date.now()
      sessionContentEventLog.push({
        eventId: ev.eventId,
        sessionId: ev.sessionId,
        sessionTitle: ev.sessionTitle,
        seq: ev.seq,
        eventKind: ev.eventKind,
        rawAssistantText: String(ev.rawAssistantText || '').slice(0, 600),
        toolNames: Array.isArray(ev.toolNames) ? [...ev.toolNames] : [],
        isError: Boolean(ev.isError),
        sessionRunning: Boolean(ev.sessionRunning),
        provenance: ev.provenance || 'fact',
        observedAt: ev.observedAt,
        receivedAt,
      })
      if (sessionContentEventLog.length > 200) {
        sessionContentEventLog.splice(0, sessionContentEventLog.length - 200)
      }
      recordSessionExcerpt(ev)
      if (ev.eventKind === 'turn-end') {
        sessionLastTurnEndAt.set(ev.sessionId, receivedAt)
      }
      const policy = resolveEffectiveWatchPolicy(ev.sessionId)
      if (!policy || !policy.active) return
      if (
        ev.eventKind === 'assistant-intermediate' ||
        ev.eventKind === 'assistant-final' ||
        ev.eventKind === 'turn-end' ||
        ev.eventKind === 'error'
      ) {
        enqueueSessionContentEvaluation(ev)
      }
    })
  }

  /* M1.5-R6 Refactored: Unified Proactive Spoken Output Entry (single SpeechOutputPipeline exit). */
  const emitProactiveSpokenMessage = async ({
    source = 'cognitive-event',
    title = 'Amadeus 主动提示',
    spokenText = '',
    taskId = null,
    sessionId = null,
    taskIds = null,
    sessionIds = null,
    aggregatedCount = 1,
    workspaceTitle = null,
    status = 'completed',
    live2d = { expression: 'smile1', motion: 'random2' },
    semanticDecision = 'proactive_speak',
    semanticReason = '',
    modelRouteUsed = 'dsh-cognitive',
    allowReplay = false,
    highPriority = false,
    skipDeliveryGate = false,
    dataPurpose = 'human-expression',
    speechIntent = null,
    audienceRef = 'local-foreground-user',
  } = {}) => {
    const cleanText = stripAvatarControlTags(String(spokenText || '').trim())
    if (!cleanText) return null
    const cb = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
    if (cb?.gwUnavailable || (typeof amadeus.workspace?.isDisposed === 'function' && amadeus.workspace.isDisposed())) {
      return { ok: false, delivered: false, spokeAloud: false, blocked: true, code: 'gw-unavailable', reason: 'gw-unavailable' }
    }
    if (cb?.languageUnavailable) {
      return { ok: false, delivered: false, spokeAloud: false, blocked: true, code: 'language-unavailable', reason: 'language-unavailable' }
    }
    if (dataPurpose === 'internal-record' || isInternalRecordText(spokenText) || isInternalRecordText(cleanText)) {
      return { ok: false, delivered: false, spokeAloud: false, blocked: true, code: 'internal-record-prohibited', reason: 'internal-record-prohibited' }
    }
    /* CF-1 Commit-Time Authority Check: muted audience or invalidated/superseded SpeechIntent cannot emit or speak! */
    if (speechIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForCommit === 'function') {
      const commitCheck = amadeus.languageAuthority.validateForCommit(speechIntent, Date.now())
      if (!commitCheck.ok) {
        return { ok: false, delivered: false, spokeAloud: false, blocked: true, code: commitCheck.code || 'decision-superseded', reason: commitCheck.reason || 'language-authority-blocked' }
      }
    } else if (typeof amadeus.isAudienceMuted === 'function' && amadeus.isAudienceMuted(audienceRef)) {
      return { ok: false, delivered: false, spokeAloud: false, blocked: true, code: 'audience-muted', reason: 'audience-muted' }
    }
    const gen = amadeus.currentGeneration()
    const deliveryDecision =
      !skipDeliveryGate && typeof speechOutputPipeline.decideSpeechDelivery === 'function'
        ? speechOutputPipeline.decideSpeechDelivery({
            text: cleanText,
            source: 'proactive',
            isForegroundBusy: activeControllers.size > 0 || foregroundPlaybackActive,
            ttsEnabled: persistedSettings.ttsEnabled !== false,
            dnd: Boolean(persistedSettings.doNotDisturb),
            highPriority: Boolean(highPriority),
          })
        : { action: 'speak-now', reason: 'gate-bypassed' }
    if (deliveryDecision.action === 'defer-to-workspace') {
      speechOutputPipeline.enqueueDeferredSpeech?.({
        itemId: `def-pro-${gen}-${Date.now()}`,
        source,
        title: String(title || ''),
        rawText: cleanText,
        factsSummary: cleanText.replace(/```[\s\S]*?```/g, '').slice(0, 200),
        generation: gen,
      })
      /* G3 (IR-3): Honest defer-to-workspace — NEVER fall through to fake chatLedger write or broadcast! */
      return {
        ok: true,
        delivered: false,
        textDelivered: false,
        deferred: true,
        speakAloud: false,
        spokeAloud: false,
        deliveryAction: 'defer-to-workspace',
        deliveryReason: deliveryDecision.reason || 'deferred',
        code: deliveryDecision.reason === 'foreground-busy-defer' ? 'deferred-human-busy' : 'deferred-to-workspace',
        reason: deliveryDecision.reason || 'deferred-to-workspace',
        generation: gen,
        recordedAt: Date.now(),
      }
    }
    const forceSkipVoice = deliveryDecision.action === 'skip-voice-text-only' || deliveryDecision.action === 'defer-to-workspace'
    const sentences = []
    const ch = createSentenceChunker((s) => {
      const cs = stripAvatarControlTags(s)
      if (cs) sentences.push(cs)
    })
    ch.push(cleanText)
    ch.flush()
    if (sentences.length === 0) sentences.push(cleanText)
    proactiveSeq += 1
    const utteranceId = `proactive-cog-${gen}-${proactiveSeq}`
    const actionObj = dispatchAvatarAction(live2d)
    const unified = await speechOutputPipeline.prepareUtterance({
      source: 'proactive',
      utteranceId,
      sentences,
      generation: gen,
      allowReplay,
    })
    if (unified.duplicateBlocked) return null
    const finalTaskIds = Array.isArray(taskIds) ? taskIds : taskId ? [taskId] : []
    const finalSessionIds = Array.isArray(sessionIds) ? sessionIds : sessionId ? [sessionId] : []
    recordChatEntry({
      role: 'assistant',
      content: cleanText,
      provenance: 'proactive-speech',
      metaTitle: String(title || ''),
      ...(finalTaskIds.length > 0 ? { taskIds: finalTaskIds } : {}),
      ...(finalSessionIds.length > 0 ? { sessionIds: finalSessionIds } : {}),
      interrupted: false,
      utteranceId,
      generation: gen,
    })
    const payload = {
      ok: true,
      delivered: deliveryDecision.action !== 'defer-to-workspace',
      textDelivered: deliveryDecision.action !== 'defer-to-workspace',
      deferred: deliveryDecision.action === 'defer-to-workspace',
      utteranceId,
      source,
      aggregatedCount,
      taskIds: finalTaskIds,
      sessionIds: finalSessionIds,
      taskId,
      sessionId,
      ...(workspaceTitle ? { workspaceTitle } : {}),
      title: String(title || ''),
      status,
      text: cleanText,
      sentences: unified.sentences,
      speechSentences: unified.speechSentences,
      speechText: unified.speechText,
      subtitleLanguage: unified.subtitleLanguage,
      speechLanguage: unified.speechLanguage,
      dualTrack: unified.dualTrack,
      ttsVoice: unified.ttsVoice,
      ttsSpeed: unified.ttsSpeed,
      audioOwnerClientId: unified.audioOwnerClientId,
      pipelineSource: 'unified-speech-output-pipeline',
      live2d,
      actionId: actionObj.actionId,
      highPriority: Boolean(highPriority),
      speakAloud: forceSkipVoice ? false : unified.speakAloud,
      spokeAloud: forceSkipVoice ? false : Boolean(unified.speakAloud),
      deliveryAction: deliveryDecision.action,
      deliveryReason: deliveryDecision.reason,
      ttsEnabled: unified.ttsEnabled,
      semanticDecision,
      semanticReason,
      modelRouteUsed,
      generation: gen,
      recordedAt: Date.now(),
    }
    broadcastEvent('proactive_speech', payload)
    broadcastEvent('proactive_report', payload)
    return payload
  }

  /* Stage 1+2 Concurrency Model: ZERO global routerTurnChain serial lock!
   * - activeHumanTurns tracks concurrent human turns by isolated turnId (Turn 2 never hijacks Turn 1's SSE stream).
   * - activeRouterTurn tracks ONLY the turn currently bound to nativeRouter's single assistant-stream channel.
   * - Background perception / Watchdog pulses / Durable Outbox NEVER block human turns; they submit R-2 candidates
   *   to GlobalWorkspace and either run non-blockingly when idle OR run via concurrent independent Language + inject(). */
  let activeRouterTurn = null
  let asyncRouterSilentTurnsInFlight = 0
  const activeHumanTurns = new Map()
  let routerTurnSeq = 0
  let parallelLanguageSeq = 0
  let lastUserTurnAt = 0
  let lastProactiveSpokenAt = 0
  let duplexStreamMode =
    durableExecutionStore && typeof durableExecutionStore.getDuplexStreamMode === 'function'
      ? durableExecutionStore.getDuplexStreamMode()
      : 'normal'
  const setDuplexStreamMode = (nextMode, reason = '') => {
    const normalized = nextMode === 'simultaneous-overlap' ? 'simultaneous-overlap' : 'normal'
    duplexStreamMode = normalized
    if (durableExecutionStore && typeof durableExecutionStore.setDuplexStreamMode === 'function') {
      durableExecutionStore.setDuplexStreamMode(normalized)
    }
    const tm = amadeus.getRuntimeHandle('duplex:turn-manager')
    tm?.updatePolicy?.({ duplexMode: normalized === 'simultaneous-overlap' ? 'simultaneous-overlap' : 'dialog' })
    if (typeof amadeus.publishSharedWorkspaceFact === 'function') {
      try {
        amadeus.publishSharedWorkspaceFact({
          originSessionId: 'amadeus-workspace-policy',
          title: 'DuplexStreamMode',
          summary: `duplexStreamMode=${normalized}${reason ? ` (${String(reason).slice(0, 80)})` : ''}`,
          classification: 'shared-workspace-fact',
        })
      } catch {}
    }
    broadcastEvent('state', buildSanitizedState())
    return { ok: true, duplexStreamMode, reason: String(reason || '').slice(0, 120) }
  }
  const buildLanguageLockInstruction = () => {
    const langNames = { ja: '日本語（日语）', en: 'English（英语）', zh: '简体中文' }
    const sub = String(persistedSettings.subtitleLanguage || 'auto').trim().toLowerCase()
    const spRaw = String(persistedSettings.speechLanguage || 'follow-subtitle').trim().toLowerCase()
    const effSub = ['zh', 'ja', 'en'].includes(sub) ? sub : null
    const effSp = spRaw !== 'follow-subtitle' && ['zh', 'ja', 'en'].includes(spRaw) ? spRaw : effSub
    const parts = []
    /* Milestone 1.5: In subtitleLanguage='auto' mode, impose ZERO artificial language locks on the LLM
     * (let the model follow the user's natural language freely; dual-track TTS translation is handled downstream by SpeechOutputPipeline).
     * Only inject a language lock when the user EXPLICITLY fixed subtitleLanguage to zh/ja/en. */
    if (effSub && (!effSp || effSp === effSub)) {
      const label = langNames[effSub] || effSub
      parts.push(`【强制语言锁定】无论用户使用什么语言或历史记录是什么语言，你必须全程严格使用${label}回复，严禁夹杂或退回其他语言！`)
    } else if (effSub && effSp && effSub !== effSp) {
      parts.push(`【双轨语言锁定】输出文字必须严格使用${langNames[effSub] || effSub}（系统将自动把语音轨翻译为${langNames[effSp] || effSp}朗读）。`)
    }
    return parts.join('\n')
  }
  let humanTurnPendingCount = 0
  const submitBackgroundCandidateToWorkspace = ({
    candidateId,
    originId,
    summary,
    priority = 65,
    classification = 'shared-workspace-fact',
  }) => {
    try {
      if (amadeus.workspace && typeof amadeus.workspace.submitCandidate === 'function') {
        const nowTs = Date.now()
        const safeId = String(candidateId || `bg-${nowTs}`).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 96)
        amadeus.workspace.submitCandidate(
          makeWsEnvelope({
            messageId: `bg-cand-${safeId}-${nowTs}`,
            correlationId: safeId,
            participantId: String(originId || 'amadeus-background'),
            generation: amadeus.currentGeneration(),
            nowMs: nowTs,
            kind: 'candidate',
            classification,
            provenance: {
              kind: 'fact',
              originId: String(originId || 'amadeus-background'),
              evidenceIds: [safeId],
              summary: redactSecretTokens(String(summary || '')).slice(0, 220),
              confidence: 0.9,
            },
            payload: {
              candidateId: `cand-${safeId}`,
              priority,
              payloadSummary: redactSecretTokens(String(summary || '')).slice(0, 220),
              detailRef: safeId,
            },
          }),
          nowTs,
        )
        if (typeof amadeus.workspace.selectFocus === 'function') {
          amadeus.workspace.selectFocus(nowTs)
        }
      }
    } catch {}
  }

  /* Non-blocking background candidate runner (replaces global routerTurnChain):
   * - Never queues behind or blocks human foreground turns.
   * - If foreground human is active or nativeRouter is busy, immediately injects fact into shared GlobalWorkspace
   *   and speaks via independent non-blocking Output Arbiter without waiting on foreground!
   * - If foreground is completely idle, wakes nativeRouter cleanly while still yielding in 0ms if human arrives. */
  const bgRouterTriggerBatcher =
    typeof amadeus.createRouterTriggerBatcher === 'function'
      ? amadeus.createRouterTriggerBatcher({
          maxQueue: 32,
          onDispatchBatch: async (batch) => {
            if (!nativeRouter.isAvailable() || batch.length === 0) return { ok: false }
            const merged = batch.map((b) => String(b.triggerText || '')).filter(Boolean).join('\n---\n')
            if (!merged) return { ok: false }
            const cRec =
              amadeus.continuationTracker && typeof amadeus.continuationTracker.requestContinuation === 'function'
                ? amadeus.continuationTracker.requestContinuation({
                    workId: String(batch[0]?.taskId || `bg-batch-${Date.now()}`),
                    sessionId: nativeRouter.getStatus()?.sessionId || 'amadeus-router-main',
                  })
                : null
            const injRes = await nativeRouter.inject(merged, { kind: 'amadeus-workspace', form: 'notice' })
            if (injRes && injRes.ok === false) {
              if (cRec) amadeus.continuationTracker.recordFailure(cRec.continuationId, injRes.error || 'inject-failed')
              return { ok: false }
            }
            if (cRec) amadeus.continuationTracker.recordInjected(cRec.continuationId)
            return { ok: true, decisions: 1 }
          },
        })
      : null

  const runNonBlockingBackgroundTurn = async (turn, triggerText, fallbackSpoken = '') => {
    const humanBusy =
      humanTurnPendingCount > 0 ||
      activeHumanTurns.size > 0 ||
      Boolean(activeRouterTurn && activeRouterTurn.priority === 'human' && !activeRouterTurn.aborted) ||
      nativeRouter.getStatus().status === 'running'
    if (humanBusy) {
      try {
        if (bgRouterTriggerBatcher) {
          await bgRouterTriggerBatcher.enqueue({ triggerText, taskId: turn.taskId || null })
        } else if (nativeRouter.isAvailable()) {
          await nativeRouter.inject(triggerText, { kind: 'amadeus-workspace', form: 'notice' })
        }
      } catch {}
      if (fallbackSpoken && turn.highPriority) {
        const emitRes = await emitProactiveSpokenMessage({
          source: turn.source || 'background-language-node',
          title: turn.title || '后台进展提醒',
          spokenText: fallbackSpoken,
          taskId: turn.taskId || null,
          sessionId: turn.sessionId || null,
          status: turn.status || 'completed',
          semanticDecision: turn.semanticDecision || 'nonblocking_background_speak',
          semanticReason: turn.semanticReason || 'concurrent-language-output-arbiter',
          modelRouteUsed: 'parallel-language-background',
          allowReplay: Boolean(turn.allowReplay),
          highPriority: Boolean(turn.highPriority),
        })
        const didSpeakAloud = Boolean(emitRes && emitRes.blocked !== true && emitRes.deferred !== true && (emitRes.spokeAloud === true || emitRes.speakAloud === true))
        const didDeliver = Boolean(emitRes && emitRes.blocked !== true && emitRes.deferred !== true && emitRes.ok !== false)
        return {
          ok: didDeliver || Boolean(emitRes?.deferred === true),
          decision: didDeliver ? 'speak-now' : (emitRes?.deferred ? 'deferred-human-busy' : 'injected-to-workspace'),
          spokeAloud: didSpeakAloud,
          delivered: didDeliver,
          deferred: Boolean(emitRes?.deferred === true),
          spokenText: didDeliver ? fallbackSpoken : '',
          concurrent: true,
        }
      }
      return { ok: true, preempted: false, decision: 'injected-to-workspace', spokeAloud: false, spokenText: '', concurrent: true }
    }

    if (activeRouterTurn && activeRouterTurn.priority !== 'human') {
      activeRouterTurn.aborted = true
    }
    activeRouterTurn = turn
    try {
      if (turn.aborted || turn.preemptedByHuman) {
        return { ok: true, preempted: true, decision: 'preempted-by-human', spokeAloud: false, spokenText: '' }
      }
      const bgSource = {
        kind: 'amadeus-workspace',
        form: 'notice',
        provenance: turn.provenance || 'fact',
        summary: String(turn.title || turn.source || 'workspace-event').slice(0, 100),
      }
      const sendRes = await nativeRouter.followup(triggerText, bgSource)
      if (!sendRes.ok) {
        return { ok: false, retryable: true, error: sendRes.error || 'native-router-followup-failed', decision: 'retry-later', spokeAloud: false, spokenText: '' }
      }
      await nativeRouter.whenIdle({ timeoutMs: 25_000, bootGraceMs: 400 })
      if (turn.aborted || turn.preemptedByHuman) {
        return { ok: false, preempted: true, retryable: true, decision: 'preempted-by-human', spokeAloud: false, spokenText: '' }
      }
      /* DS P1 #2: Check real timeout / error / empty output instead of silently returning ok:true spokeAloud:false! */
      const bgTimedOut = typeof nativeRouter.wasLastWaitTimedOut === 'function' && nativeRouter.wasLastWaitTimedOut()
      const bgErr = typeof nativeRouter.consumeLastError === 'function' ? nativeRouter.consumeLastError() : null
      if (bgTimedOut) {
        return {
          ok: false,
          retryable: true,
          timedOut: true,
          error: 'background-whenIdle-timeout',
          decision: 'retry-later',
          spokeAloud: false,
          spokenText: '',
        }
      }
      if (bgErr) {
        return {
          ok: false,
          retryable: true,
          error: bgErr instanceof Error ? bgErr.message : String(bgErr),
          decision: 'retry-later',
          spokeAloud: false,
          spokenText: '',
        }
      }
      const finalized = await turn.finalizeProactiveTurn()
      const spoken = finalized.spoken || ''
      if (!spoken && (finalized.streamedClauses || 0) === 0) {
        return {
          ok: false,
          retryable: true,
          emptyOutput: true,
          error: 'background-empty-output',
          decision: 'retry-later',
          spokeAloud: false,
          spokenText: '',
          streamedClauses: 0,
        }
      }
      const finalEmit = finalized.emitResult || finalized
      const didSpeakFinal =
        finalEmit && typeof finalEmit === 'object' && ('spokeAloud' in finalEmit || 'speakAloud' in finalEmit)
          ? Boolean(finalEmit.spokeAloud === true || finalEmit.speakAloud === true)
          : Boolean(spoken && persistedSettings.ttsEnabled !== false)
      return { ok: true, decision: 'speak-now', spokeAloud: didSpeakFinal, delivered: Boolean(spoken), spokenText: spoken, streamedClauses: finalized.streamedClauses }
    } finally {
      if (activeRouterTurn === turn) activeRouterTurn = null
    }
  }

  /* Concurrent parallel Language node delegates cleanly to unified Talker component (eliminating duplicated prompt/model glue). */
  const runParallelLanguageInstance = async (opts) => {
    let replyText = ''
    if (unifiedTalker && unifiedTalker.isReady()) {
      const out = await unifiedTalker.speakTurn({
        trigger: 'user-input',
        userText: opts.userText,
        utteranceId: opts.utteranceId,
        generation: opts.generation,
        sourceClientId: opts.sourceClientId,
        sourceRole: opts.sourceRole,
        mergedLlmCfg: opts.mergedLlmCfg,
        availableDshModels: opts.availableDshModels,
        preferredModel: opts.preferredModel,
        signal: opts.signal,
        streamRes: opts.res,
        onDelta: opts.onDelta,
        onClause: opts.onClause,
        initialEmotion: opts.initialEmotion,
        initialL2d: opts.initialL2d,
      }).catch(() => ({ ok: false, text: '' }))
      if (out?.ok && out.text) replyText = out.text
    }
    if (!replyText) {
      replyText = `收到你的实时补充：「${String(opts.userText || '').slice(0, 60)}」，我已同步记入工作空间并并行处理中。`
      if (!opts.signal?.aborted) {
        opts.onDelta?.(replyText)
        opts.onClause?.(replyText, 0)
      }
    }
    if (nativeRouter.isAvailable()) {
      await nativeRouter.inject(`[并行语言实例 ${opts.instanceId}] 用户实时说：「${String(opts.userText || '').slice(0, 240)}」；我已并行回应：「${replyText.slice(0, 240)}」。`, { kind: 'amadeus-workspace', form: 'notice' }).catch(() => {})
    }
    amadeus.publishSharedWorkspaceFact?.({ originSessionId: opts.instanceId, title: '并行语言协同回复', summary: `用户:${String(opts.userText || '').slice(0, 100)} -> 回应:${replyText.slice(0, 140)}`, classification: 'shared-workspace-fact' })
    return { text: replyText, instanceId: opts.instanceId, routeUsed: 'parallel-language-instance' }
  }
  const execRouterAction = async (planned) => {
    const wsCtx = getFastWorkspaceContext(persistedSettings.defaultWorkspaceId || null)
    return await executeForegroundSessionAction({ planned, dshWorkspaceContext: wsCtx, selectedWorkspaceId: persistedSettings.defaultWorkspaceId || null })
  }
  const flushNativeRouterClauses = (turn, force = false) => {
    if (!turn || turn.aborted) return
    /* Milestone 1.4 First-Clause Fast-Path: for clause 0, eagerly split on the first natural soft pause
     * once >= 8 chars have accumulated so first-word TTS latency drops sharply without fragmenting later clauses. */
    if (!force && turn.clauseIdx === 0 && !/[。！？!?\n]/.test(turn.clauseBuf) && turn.clauseBuf.length >= 8) {
      const m = turn.clauseBuf.match(/^([\s\S]{8,}?[，,、；;：:])([\s\S]*)$/)
      if (m) {
        const cleanHead = stripAvatarControlTags(m[1])
        if (cleanHead && cleanHead.replace(/\s+/g, '').length >= 6 && hasTranslatableSpeechContent(cleanHead)) {
          turn.clauseBuf = m[2] || ''
          const idx = turn.clauseIdx++
          if (typeof turn.onClause === 'function') turn.onClause(cleanHead, idx)
          return
        }
      }
    }
    const parts = turn.clauseBuf.split(/(?<=[。！？!?\n])/)
    const endsWithTerminal = parts.length > 0 && /[。！？!?\n]$/.test(parts[parts.length - 1] || '')
    const ready = force || endsWithTerminal ? parts : parts.slice(0, -1)
    turn.clauseBuf = force || endsWithTerminal ? '' : (parts[parts.length - 1] ?? '')
    for (const raw of ready) {
      const clean = stripAvatarControlTags(raw)
      if (!clean) continue
      const idx = turn.clauseIdx++
      if (typeof turn.onClause === 'function') turn.onClause(clean, idx)
    }
  }
  const drainDeferredWorkspaceSpeechIfIdle = async () => {
    if (activeControllers.size > 0 || foregroundPlaybackActive || perceptionMainBrainInFlight) return
    if (typeof speechOutputPipeline.drainDeferredSpeech !== 'function') return
    const wsSnap = amadeus.workspace?.snapshot?.()
    const wsSummary = (wsSnap?.intents || []).filter((i) => i.status === 'active').map((i) => i.goal).slice(-2).join('；')
    const res = await speechOutputPipeline.drainDeferredSpeech({
      currentGeneration: amadeus.currentGeneration(),
      lastUserInputAt: lastUserTurnAt,
      workspaceSummary: wsSummary,
      adaptSpeechFn: async ({ items, workspaceSummary }) => {
        const rawJoined = items.map((it) => `${it.title ? `【${it.title}】` : ''}${it.factsSummary || it.rawText.slice(0, 200)}`).join('\n')
        const out = await runBoundedModelText({
          system: `你是 Amadeus 发言组件。请将以下延迟补说的事实摘要结合当前语境，重调压缩为 1~2 句贴合当下语境的自然口语（<=90字，绝不念代码块、参数表或技术前缀，细节提示“发在屏幕上了”即可）。\n${buildLanguageLockInstruction()}`,
          userText: JSON.stringify({ workspaceSummary, items: rawJoined }),
          maxTokens: 120,
          llmCfg: lastLlmConfig,
        }).catch(() => ({ ok: false, text: '' }))
        return out?.ok && out.text ? stripAvatarControlTags(out.text).slice(0, 140) : ''
      },
    })
    if (res?.spoken && res.adaptedText) {
      await emitProactiveSpokenMessage({
        source: 'workspace-deferred-adapted',
        title: '工作空间补说',
        spokenText: res.adaptedText,
        semanticDecision: 'deferred_adapted_speak',
        semanticReason: 'workspace-idle-adapt',
        modelRouteUsed: 'speech-output-pipeline-adapted',
        skipDeliveryGate: true,
      })
    }
  }
  /* Item 1: Session-scoped on-demand artifact image read & inline budget tracker (never pollutes persistent user messages). */
  let artifactBudgetSessionId = ''
  let sessionArtifactImageReadsUsed = 0
  let sessionInlineImageBudgetUsed = 0
  const syncArtifactBudgetSession = () => {
    let curSid = ''
    try {
      curSid = nativeRouter?.sessionId || ''
    } catch {
      curSid = ''
    }
    if (curSid && curSid !== artifactBudgetSessionId) {
      artifactBudgetSessionId = curSid
      sessionArtifactImageReadsUsed = 0
      sessionInlineImageBudgetUsed = 0
    }
  }

  const findVisualBufferFrameForHandleOrAlias = (rawId) => {
    const clean = String(rawId || '').trim()
    if (!clean) return null
    const lower = clean.toLowerCase()
    if (lower === 'latest:screen' || lower === 'latest:window' || lower === 'latest:desktop') {
      return screenFrameBuffer[screenFrameBuffer.length - 1] || null
    }
    if (lower === 'latest:camera' || lower === 'latest:video' || lower === 'latest:cam') {
      return cameraFrameBuffer[cameraFrameBuffer.length - 1] || null
    }
    if (lower === 'latest:upload' || lower === 'latest:file') {
      return uploadedFrameBuffer[uploadedFrameBuffer.length - 1] || null
    }
    for (const buf of [screenFrameBuffer, cameraFrameBuffer, uploadedFrameBuffer]) {
      for (let i = buf.length - 1; i >= 0; i -= 1) {
        if (buf[i] && buf[i].handleId === clean) return buf[i]
      }
    }
    return null
  }

  const readVisualBufferFrame = (frameRecord, rep) => {
    if (!frameRecord) return { ok: false, error: 'artifact-handle-not-found-or-expired' }
    if (rep === 'derived') {
      const txt = frameRecord.summary || `${frameRecord.label || '[画面]'} capturedAt=${frameRecord.capturedAt}`
      return {
        ok: true,
        handleId: frameRecord.handleId,
        representation: 'derived',
        modality: 'image',
        mimeType: 'text/plain',
        text: txt,
        bytes: Buffer.byteLength(txt, 'utf8'),
        capturedAt: frameRecord.capturedAt,
        sourceFallback: 'visual-ring-buffer',
      }
    }
    const url = rep === 'raw' ? frameRecord.imageDataUrl : frameRecord.fastImageDataUrl || frameRecord.imageDataUrl
    const idx = typeof url === 'string' ? url.indexOf(',') : -1
    const dataBase64 = typeof url === 'string' ? (idx >= 0 ? url.slice(idx + 1) : url) : ''
    if (!dataBase64) return { ok: false, error: 'visual-frame-empty' }
    return {
      ok: true,
      handleId: frameRecord.handleId,
      representation: rep,
      modality: 'image',
      mimeType: frameRecord.mimeType || 'image/jpeg',
      dataBase64,
      bytes: Math.floor((dataBase64.length * 3) / 4),
      capturedAt: frameRecord.capturedAt,
      sourceFallback: 'visual-ring-buffer',
    }
  }

  const isLocalTrustedDomain = (td) => {
    const norm = String(td || 'local-foreground').trim().toLowerCase()
    return norm === 'local-foreground' || norm === 'local-private' || norm === 'local-trusted'
  }

  /* Phase C2 (Rv-5): Artifact handle reader extracted to bundles/amadeus/components/bridge-runtime/artifact-and-router-context.js */
  const readNegotiatedArtifactHandle = createArtifactHandleReader({
    amadeus,
    syncArtifactBudgetSession: (...a) => syncArtifactBudgetSession(...a),
    findVisualBufferFrameForHandleOrAlias: (...a) => findVisualBufferFrameForHandleOrAlias(...a),
    readVisualBufferFrame: (...a) => readVisualBufferFrame(...a),
    isLocalTrustedDomain: (...a) => isLocalTrustedDomain(...a),
    getLastLlmConfig: () => lastLlmConfig,
    getPersistedSettings: () => persistedSettings,
    getNativeRouter: () => nativeRouter,
    pickStickyOrConfiguredRouterModel: (...a) => pickStickyOrConfiguredRouterModel(...a),
    getCachedDshModelsForRouter: () => cachedDshModelsForRouter,
    setCachedDshModelsForRouter: (m) => { cachedDshModelsForRouter = m },
    modelSupportsImageModality: (...a) => modelSupportsImageModality(...a),
    getSessionArtifactImageReadsUsed: () => sessionArtifactImageReadsUsed,
    incrementSessionArtifactImageReadsUsed: () => { sessionArtifactImageReadsUsed += 1; return sessionArtifactImageReadsUsed },
  })

  const nativeRouterTools = [
    {
      name: 'visual_watch_control',
      description: '添加/更新/移除/列出纯视觉关注条件（可选在 standingIntentions 记录前瞻承诺）或切换视觉清晰度。',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'update', 'remove', 'list', 'set_quality'] }, watchId: { type: 'string' }, stream: { type: 'string' }, condition: { type: 'string' }, intentionText: { type: 'string' }, quality: { type: 'string' } }, required: ['action'] },
      execute: async (rawArgs) => {
        const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        if (a.action === 'list') return { ok: true, watches: visualStreamNode.listActiveWatches('all'), standingIntentions: getStandingIntentions(), quality: visualStreamNode.getQualityMode() }
        if (a.action === 'set_quality') return await execRouterAction({ action: 'set_vision_quality', quality: a.quality || 'auto' })
        const map = { add: 'add_visual_watch', update: 'update_visual_watch', remove: 'remove_visual_watch' }
        return await execRouterAction({ action: map[a.action] || 'add_visual_watch', watchId: a.watchId, stream: a.stream || 'all', condition: a.condition, intentionText: a.intentionText })
      },
    },
    {
      name: 'worker_dispatch',
      description: '派发 DSH 后台工作会话或多步计划（默认持久留存 ephemeral=false，支持按授权模型池指定 provider/model/reasoningEffort/agentPreset/workspaceId/reuseSessionId）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          prompt: { type: 'string' },
          workspaceId: { type: 'string' },
          provider: { type: 'string' },
          model: { type: 'string' },
          reasoningEffort: { type: 'string' },
          agentPreset: { type: 'string' },
          reuseSessionId: { type: 'string' },
          ephemeral: { type: 'boolean' },
          steps: { type: 'array', items: { type: 'object' } },
        },
        required: ['prompt'],
      },
      execute: async (a) => {
        if (Array.isArray(a?.steps) && a.steps.length > 0) {
          return await execRouterAction({
            action: 'create_or_advance_plan',
            title: a.title,
            objective: a.prompt,
            workspaceId: a.workspaceId,
            steps: a.steps,
          })
        }
        if (a?.reuseSessionId) {
          return await execRouterAction({
            action: 'continue-session',
            sessionId: a.reuseSessionId,
            title: a?.title,
            prompt: a?.prompt,
            provider: a?.provider,
            model: a?.model,
            reasoningEffort: a?.reasoningEffort,
            agentPreset: a?.agentPreset,
            workspaceId: a?.workspaceId,
            strictModelAuth: true,
          })
        }
        return await execRouterAction({
          action: 'create-session',
          title: a?.title || 'Amadeus Worker',
          prompt: a?.prompt,
          workspaceId: a?.workspaceId,
          provider: a?.provider,
          model: a?.model,
          reasoningEffort: a?.reasoningEffort,
          agentPreset: a?.agentPreset,
          ephemeral: a?.ephemeral === true,
          strictModelAuth: true,
        })
      },
    },
    {
      name: 'session_list',
      description: '列出允许工作区内的全部 DSH 会话（涵盖用户手动创建的常规会话与 Amadeus 后台会话，受 R-5 allowedWorkspaceIds 围栏约束），支持按标题/关键词 query、workspaceId 与 includeArchived 筛选。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          workspaceId: { type: 'string' },
          includeArchived: { type: 'boolean' },
          limit: { type: 'number' },
        },
      },
      execute: async (a) =>
        await listAllowedDshSessionsFull({
          query: typeof a?.query === 'string' ? a.query : '',
          workspaceId: typeof a?.workspaceId === 'string' ? a.workspaceId : '',
          includeArchived: Boolean(a?.includeArchived),
          limit: typeof a?.limit === 'number' ? a.limit : 100,
        }),
    },
    {
      name: 'worker_steer',
      description: '续接或中途纠偏任意允许工作区内的既有 DSH 会话（涵盖用户常规会话与 Amadeus 后台会话；可传 sessionId 或直接传会话标题 title，支持在授权池内切换 provider/model/reasoningEffort/agentPreset）。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          title: { type: 'string' },
          prompt: { type: 'string' },
          provider: { type: 'string' },
          model: { type: 'string' },
          reasoningEffort: { type: 'string' },
          agentPreset: { type: 'string' },
          workspaceId: { type: 'string' },
        },
        required: ['prompt'],
      },
      execute: async (a) =>
        await execRouterAction({
          action: 'continue-session',
          sessionId: a?.sessionId,
          title: a?.title,
          prompt: a?.prompt,
          provider: a?.provider,
          model: a?.model,
          reasoningEffort: a?.reasoningEffort,
          agentPreset: a?.agentPreset,
          workspaceId: a?.workspaceId,
          strictModelAuth: true,
        }),
    },
    {
      name: 'worker_cancel',
      description: '立即停止指定或全部活跃的后台计划与 DSH 工作会话（不会暗中归档会话）。',
      parameters: { type: 'object', properties: { goalId: { type: 'string' }, sessionId: { type: 'string' }, cancelAll: { type: 'boolean' }, reason: { type: 'string' } } },
      execute: async (a) => await execRouterAction({ action: 'cancel_goal_and_sessions', goalId: a?.goalId, sessionId: a?.sessionId, cancelAll: Boolean(a?.cancelAll), reason: a?.reason || 'router-cancel' }),
    },
    {
      name: 'worker_observe',
      description: '查看任意允许工作区内 DSH 会话（含常规会话与已归档会话只读查看；支持传 sessionId、title 或 detailHandleId）的近期记录与运行状态。后台 Worker 进展由宿主事件驱动以 0-token 自动折叠推入 GW，派发后请立即结束本轮等待事件推送，严禁循环轮询 worker_observe；状态未变时将机械拦截返回 unchanged:true；仅当 GW 聚光灯需按需深钻细节时显式传 detail:true。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          title: { type: 'string' },
          handleId: { type: 'string', description: '可选：按 GW 折叠摘要中的 detailHandleId（如 worker-detail:<sessionId>）穿透读取细节。' },
          detail: { type: 'boolean', description: '仅当 GW 聚光灯主动需要深钻完整细节时设为 true；常规状态检查保持 false。' },
          workspaceId: { type: 'string' },
          maxMessages: { type: 'number' },
        },
      },
      execute: async (a) =>
        await execRouterAction({
          action: 'observe_session',
          sessionId: a?.sessionId,
          title: a?.title,
          handleId: a?.handleId,
          detail: Boolean(a?.detail),
          workspaceId: a?.workspaceId,
          maxMessages: a?.maxMessages,
        }),
    },
    {
      name: 'session_archive',
      description: '显式归档指定 DSH 工作会话（支持传 sessionId 或 title，受 R-5 活跃 amadeus-router 禁归档与允许工作区机械保护）。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          title: { type: 'string' },
          workspaceId: { type: 'string' },
          reason: { type: 'string' },
          stopActivity: { type: 'boolean' },
        },
      },
      execute: async (a) => {
        const resolved = await resolveAllowedSessionTarget({
          sessionId: a?.sessionId,
          title: a?.title,
          workspaceId: a?.workspaceId,
          includeArchived: false,
        })
        if (!resolved.ok) return resolved
        const sid = resolved.sessionId
        if (typeof amadeus.isProtectedRouterSession === 'function' && amadeus.isProtectedRouterSession(sid)) {
          return { ok: false, code: 'r5-protected-router-session', error: `R-5 机械保护：禁止归档当前活跃的 Router 主会话 ${sid}` }
        }
        if (typeof amadeus.archiveDshSession !== 'function') {
          return { ok: false, code: 'unsupported', error: '当前宿主未开放 archiveDshSession 接口' }
        }
        const out = await amadeus.archiveDshSession(sid, { stopActivity: a?.stopActivity !== false })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return { ...out, sessionId: sid, title: resolved.title || a?.title || null, reason: String(a?.reason || 'explicit-session-archive') }
      },
    },
    {
      name: 'session_unarchive',
      description: '取消归档指定的 DSH 工作会话（支持传 sessionId 或 title），使其恢复至常规活跃会话列表。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          title: { type: 'string' },
          workspaceId: { type: 'string' },
        },
      },
      execute: async (a) => {
        const resolved = await resolveAllowedSessionTarget({
          sessionId: a?.sessionId,
          title: a?.title,
          workspaceId: a?.workspaceId,
          includeArchived: true,
        })
        if (!resolved.ok) return resolved
        const sid = resolved.sessionId
        if (typeof amadeus.unarchiveDshSession !== 'function') {
          return { ok: false, code: 'unsupported', error: '当前宿主未开放 unarchiveDshSession 接口' }
        }
        const out = await amadeus.unarchiveDshSession(sid)
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return { ...out, sessionId: sid, title: resolved.title || a?.title || null }
      },
    },
    {
      name: 'answer_session_question',
      description: '向待回答的 DSH ask_user_question 回填用户或授权代答选项。',
      parameters: { type: 'object', properties: { questionId: { type: 'string' }, answers: { type: 'array', items: { type: 'object' } }, delegated: { type: 'boolean' } }, required: ['questionId', 'answers'] },
      execute: async (a) => await execRouterAction({ action: 'answer_session_question', questionId: a?.questionId, answers: a?.answers, delegated: Boolean(a?.delegated) }),
    },
    {
      name: 'resolve_approval',
      description: '在 DSH 当前权限档位与 R-5 机械边界内自主代审或拒绝待确认审批（read-only/密钥/高风险不可逆操作将机械拒绝自动放行并交由人类 UI 确认）。',
      parameters: {
        type: 'object',
        properties: {
          approvalId: { type: 'string' },
          decision: { type: 'string', enum: ['approve', 'modify', 'deny'] },
          reason: { type: 'string' },
          steerText: { type: 'string' },
        },
        required: ['approvalId', 'decision', 'reason'],
      },
      execute: async (a) => {
        const approvalId = String(a?.approvalId || '').trim()
        const decision = a?.decision === 'approve' || a?.decision === 'modify' || a?.decision === 'deny' ? a.decision : ''
        const reason = String(a?.reason || '').trim()
        if (!approvalId || !decision) {
          return { ok: false, code: 'invalid-args', error: '缺少有效的 approvalId 或 decision' }
        }
        const pendingList = typeof amadeus.listPendingApprovals === 'function' ? amadeus.listPendingApprovals() : []
        const item = pendingList.find((p) => p && p.approvalId === approvalId && p.status === 'pending')
        if (!item) {
          return { ok: false, code: 'not-found', error: `未找到待处理审批 ${approvalId}` }
        }
        const preset = String(
          (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
            persistedSettings.amadeusPermissionPreset ||
            'workspace-write',
        )
          .trim()
          .toLowerCase()
        const sessPerm =
          item.sessionId && typeof amadeus.readSessionPermissionState === 'function'
            ? amadeus.readSessionPermissionState(item.sessionId)
            : null
        const effectiveSandbox = String(sessPerm?.effectiveSandbox || preset).toLowerCase()
        if (decision === 'approve') {
          const inspectText = [
            item.toolName || '',
            item.reason || '',
            item.summary || '',
            (() => {
              try {
                return JSON.stringify(item.args || item.input || {})
              } catch {
                return ''
              }
            })(),
          ].join(' ')
          const isReadOnly = preset === 'read-only' || effectiveSandbox === 'read-only'
          const hasSecretMarker = /(secret|password|passwd|api[_-]?key|private[_-]?key|credential|access[_-]?token|auth[_-]?token)/i.test(inspectText)
          const isDestructiveOrHighRisk =
            item.riskLevel === 'high-irreversible' ||
            /(delete|remove|drop|rm\s+-rf|rmdir|unlink|destroy|purge|format|mkfs|shutdown|reboot|mail[_-]?send|mail[_-]?delete|send[_-]?email|push\s+--force|reset\s+--hard|chmod\s+777|sudo\b)/i.test(
              inspectText,
            )
          if (isReadOnly || hasSecretMarker || isDestructiveOrHighRisk) {
            const blockWhy = isReadOnly
              ? '当前权限档位为 read-only'
              : hasSecretMarker
                ? '命中凭据/密钥字段保护'
                : '命中高风险删除/外发/不可逆操作保护'
            return {
              ok: false,
              code: 'r5-approval-requires-human',
              r5Blocked: true,
              approvalId,
              error: `R-5 机械拒绝自动放行（${blockWhy}），请等待人类通过 UI 确认或调用 decision='deny' 拒绝。`,
            }
          }
        }
        if (typeof amadeus.resolvePendingApproval !== 'function') {
          return { ok: false, code: 'unsupported', error: '当前宿主未开放 resolvePendingApproval 接口' }
        }
        const resolved = await amadeus.resolvePendingApproval({
          approvalId,
          decision,
          ...(typeof a?.steerText === 'string' && a.steerText.trim() ? { steerText: a.steerText.trim() } : {}),
        })
        if (resolved?.ok) {
          try {
            amadeus.publishSharedWorkspaceFact?.({
              originSessionId: item.sessionId || 'amadeus-router',
              title: `模型代审:${item.toolName || approvalId}`.slice(0, 64),
              summary: `[delegatedBy=amadeus-model|decision=${decision}|outcome=${resolved.outcome || ''}] ${reason || item.reason || ''}`.slice(0, 300),
              classification: 'dsh-checkpoint',
            })
          } catch {}
          broadcastEvent('state', buildSanitizedState())
        }
        return {
          ...resolved,
          approvalId,
          decision,
          delegatedBy: 'amadeus-model',
          reason,
        }
      },
    },
    {
      name: 'node_inspect',
      description: '按需穿透查看任意已注册 AmadeusNode 的有界状态切片（或传入 handleId 直接按需解引用工作空间轻量句柄）。',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          handleId: { type: 'string' },
          representation: { type: 'string', enum: ['raw', 'compressed', 'derived'] },
          cursor: { type: 'string' },
          windowMs: { type: 'number' },
        },
      },
      execute: async (a) => {
        if (a?.handleId) {
          return await readNegotiatedArtifactHandle(String(a.handleId).trim(), a.representation)
        }
        return await execRouterAction({ action: 'node_inspect', nodeId: a?.nodeId, cursor: a?.cursor, windowMs: a?.windowMs })
      },
    },
    {
      name: 'workspace_read_artifact',
      description: '按需直查 GlobalWorkspace 中登记的轻量媒体/文件句柄（raw/compressed/derived），支持直接传具体 handleId 或稳定别名 latest:screen / latest:camera / latest:upload；自动按当前模型模态与 contextMaxImages 预算协商返回受控内容或文字降级，不污染持久用户消息链。',
      parameters: {
        type: 'object',
        properties: {
          handleId: { type: 'string' },
          representation: { type: 'string', enum: ['raw', 'compressed', 'derived'] },
        },
        required: ['handleId'],
      },
      execute: async (a) => await readNegotiatedArtifactHandle(String(a?.handleId || '').trim(), a?.representation),
    },
    {
      name: 'node_control',
      description: '向指定 AmadeusNode 发送控制指令（pause/resume/modulatePolicy/cancelAndDrain）。',
      parameters: { type: 'object', properties: { nodeId: { type: 'string' }, controlAction: { type: 'string' }, policy: { type: 'object' } }, required: ['nodeId', 'controlAction'] },
      execute: async (a) => await execRouterAction({ action: 'node_control', nodeId: a?.nodeId, controlAction: a?.controlAction, policy: a?.policy }),
    },
    {
      name: 'workspace_policy_control',
      description: '更新持久化工作空间双工策略（在 normal 与 simultaneous-overlap 边听边说模式间切换）。',
      parameters: {
        type: 'object',
        properties: {
          duplexStreamMode: { type: 'string', enum: ['normal', 'simultaneous-overlap'] },
          reason: { type: 'string' },
        },
        required: ['duplexStreamMode'],
      },
      execute: async (a) => setDuplexStreamMode(a?.duplexStreamMode, a?.reason || 'native-router-tool'),
    },
    {
      name: 'avatar_control',
      description: '直接控制 Amadeus Live2D 皮套的表情与动作（返回 control-applied 回执）；严禁使用桌面控制工具控制皮套。',
      parameters: {
        type: 'object',
        properties: {
          expression: {
            type: 'string',
            enum: ['neutral', 'joy', 'smile1', 'smile2', 'shy', 'shy2', 'surprise', 'anger', 'sadness', 'unhappy'],
          },
          motion: {
            type: 'string',
            enum: ['neutral', 'joy', 'smile1', 'smile2', 'shy', 'shy2', 'surprise', 'anger', 'sadness', 'unhappy', 'random1', 'random2', 'random3', 'random4', 'random5'],
          },
        },
      },
      execute: async (rawArgs) => {
        const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const l2dInfo = inspectLocalLive2d(loadLocalConfigSafe())
        const action = dispatchAvatarAction(
          { expression: a.expression, motion: a.motion },
          { streamRes: activeRouterTurn?.streamRes || null },
        )
        return {
          ok: true,
          receiptKind: 'control-applied',
          action,
          live2dReady: l2dInfo.ready,
          supportedExpressions: l2dInfo.expressions.length > 0 ? l2dInfo.expressions : [...VALID_KURISU_EXPS],
          supportedMotions: l2dInfo.motions.length > 0 ? l2dInfo.motions : [...VALID_KURISU_MOTS],
          summary: `已通过 Live2D 皮套组件下发表情/动作（expression=${action.expression || 'keep'}，motion=${action.motion || 'keep'}，actionId=${action.actionId}）。`,
        }
      },
    },
    {
      name: 'catalog_list',
      description: '列出已注册节点、可用模型完整元数据（含 contextWindow/inputModalities/reasoningEfforts 及授权状态）、活跃视觉关注、前瞻承诺、允许工作区与当前后台任务。',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const allModels = await listDshModelsSafe()
        const customPool = Boolean(persistedSettings.subagentAllowedModelsCustom)
        const allowedList = Array.isArray(persistedSettings.subagentAllowedModels)
          ? persistedSettings.subagentAllowedModels
              .filter((m) => m && m.provider && m.model)
              .map((m) => `${String(m.provider).trim()}::${String(m.model).trim()}`)
          : []
        const allowedSet = new Set(allowedList)
        const modelsView = allModels.map((m) => {
          const key = `${m.provider}::${m.model}`
          const authorized = !customPool || allowedSet.size === 0 ? true : allowedSet.has(key)
          return {
            provider: m.provider,
            providerName: m.providerName || m.provider,
            model: m.model,
            name: m.modelName || m.model,
            supportsImage: Boolean(m.supportsImage),
            inputModalities: Array.isArray(m.inputModalities) ? [...m.inputModalities] : m.supportsImage ? ['text', 'image'] : ['text'],
            ...(typeof m.contextWindow === 'number' ? { contextWindow: m.contextWindow } : {}),
            ...(Array.isArray(m.reasoningEfforts) ? { reasoningEfforts: [...m.reasoningEfforts] } : {}),
            authorized,
          }
        })
        return {
          ok: true,
          nodes: typeof amadeus.listNodes === 'function' ? amadeus.listNodes() : [],
          models: modelsView,
          activeVisualWatches: visualStreamNode.listActiveWatches('all'),
          standingIntentions: getStandingIntentions(),
          workspaces: listDshWorkspacesSafe().slice(0, 10).map((w) => ({ id: w.id, title: w.title })),
          activeTasks: listDshTasksSafe().slice(0, 10),
        }
      },
    },
    {
      name: 'topology_list_components',
      description: '列出当前宿主实时挂载的 input-channel / processing / output-channel 三类组件、公开端口、targetBinding 支持及已挂载动态拓扑。',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        if (typeof amadeus.listTopologyComponents !== 'function') {
          return { ok: false, code: 'unsupported', error: 'topology runtime unavailable' }
        }
        return amadeus.listTopologyComponents()
      },
    },
    {
      name: 'topology_submit',
      description: '一等公民 PlanIR 动态拓扑提案与编译挂载：直接提交 nodes[]（独立 config/targetBinding/budget）、edges[]、workspaceRelations[]、sessionRelations[] 与 runMode（run-once|continuous），直达八项机械编译、两档权限门与 TopologyRuntime 并行执行（与前台对话中断域隔离）。',
      parameters: {
        type: 'object',
        properties: {
          topologyId: { type: 'string' },
          label: { type: 'string' },
          goal: { type: 'string' },
          runMode: { type: 'string', enum: ['run-once', 'continuous'] },
          interruptDomain: { type: 'string', enum: ['foreground-dialog', 'background-topology'] },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                nodeId: { type: 'string' },
                capabilityId: { type: 'string' },
                version: { type: 'string' },
                activation: { type: 'string', enum: ['finite', 'event-driven'] },
                config: { type: 'object' },
                targetBinding: { type: 'object' },
                budget: { type: 'object' },
              },
              required: ['nodeId', 'capabilityId'],
            },
          },
          edges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                fromNodeId: { type: 'string' },
                fromPort: { type: 'string' },
                toNodeId: { type: 'string' },
                toPort: { type: 'string' },
                window: { type: 'number' },
                deliveryMode: { type: 'string', enum: ['data', 'inject', 'steer', 'followup'] },
              },
              required: ['fromNodeId', 'toNodeId'],
            },
          },
          workspaceRelations: { type: 'array', items: { type: 'object' } },
          sessionRelations: { type: 'array', items: { type: 'object' } },
          loopBack: {
            type: 'object',
            properties: {
              fromNodeId: { type: 'string' },
              toNodeId: { type: 'string' },
              maxRounds: { type: 'number' },
              exitField: { type: 'string' },
              exitValue: {},
            },
            required: ['fromNodeId', 'toNodeId', 'maxRounds'],
          },
          initialInputs: { type: 'object' },
          budget: { type: 'object' },
          preferredInputCapabilityId: { type: 'string' },
          preferredOutputCapabilityId: { type: 'string' },
          preferredOutputScope: { type: 'string' },
          requiredCapabilities: { type: 'array', items: { type: 'string' } },
          extraObserveCapabilities: { type: 'array', items: { type: 'string' } },
          attachObserveBranch: { type: 'boolean' },
          attachWorkspaceRelation: { type: 'boolean' },
          targetBinding: { type: 'object' },
          workspaceId: { type: 'string' },
          riskLevel: { type: 'string', enum: ['low-readonly', 'standard', 'sensitive', 'high-irreversible'] },
          isExternalProbe: { type: 'boolean' },
          autoTrialRun: { type: 'boolean' },
          trialInputs: { type: 'object' },
          drainAfterTrial: { type: 'boolean' },
        },
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.submitDynamicTopology !== 'function') {
          return { ok: false, code: 'unsupported', error: 'submitDynamicTopology unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {}
        /* R-5 Anti-Self-Approval: NEVER trust LLM-supplied `approved` or `hostApprovalVerified`. */
        delete a.approved
        delete a.hostApprovalVerified
        const allowedWorkspaceIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
          ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
          : []
        const permissionPreset =
          (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
          persistedSettings.permissionPreset ||
          'auto'
        const defaultWsPick = resolveAllowedWorkspace(persistedSettings.defaultWorkspaceId || null)
        const defaultWorkspaceId = defaultWsPick?.ok && defaultWsPick.workspace?.id ? defaultWsPick.workspace.id : null
        const out = await amadeus.submitDynamicTopology({
          ...a,
          ...(typeof a.goal === 'string' ? { goal: a.goal.trim() } : {}),
          permissionPreset,
          approved: false,
          hostApprovalVerified: false,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
          ...(allowedWorkspaceIds.length > 0 ? { allowedWorkspaceIds } : {}),
          createdBy: 'model',
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
    {
      name: 'topology_amend',
      description: '对已挂载动态拓扑执行 CAS 修订热切换：直接提交修订后的 nodes[]/edges[]/workspaceRelations[]/sessionRelations[]/targetBinding，旧边自动排干。',
      parameters: {
        type: 'object',
        properties: {
          topologyId: { type: 'string' },
          expectedRevision: { type: 'number' },
          goal: { type: 'string' },
          label: { type: 'string' },
          runMode: { type: 'string', enum: ['run-once', 'continuous'] },
          interruptDomain: { type: 'string', enum: ['foreground-dialog', 'background-topology'] },
          nodes: { type: 'array', items: { type: 'object' } },
          edges: { type: 'array', items: { type: 'object' } },
          workspaceRelations: { type: 'array', items: { type: 'object' } },
          sessionRelations: { type: 'array', items: { type: 'object' } },
          loopBack: { type: 'object' },
          initialInputs: { type: 'object' },
          budget: { type: 'object' },
          preferredInputCapabilityId: { type: 'string' },
          preferredOutputCapabilityId: { type: 'string' },
          preferredOutputScope: { type: 'string' },
          requiredCapabilities: { type: 'array', items: { type: 'string' } },
          extraObserveCapabilities: { type: 'array', items: { type: 'string' } },
          attachObserveBranch: { type: 'boolean' },
          attachWorkspaceRelation: { type: 'boolean' },
          targetBinding: { type: 'object' },
          workspaceId: { type: 'string' },
          riskLevel: { type: 'string', enum: ['low-readonly', 'standard', 'sensitive', 'high-irreversible'] },
          isExternalProbe: { type: 'boolean' },
        },
        required: ['topologyId', 'expectedRevision'],
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.amendDynamicTopology !== 'function') {
          return { ok: false, code: 'unsupported', error: 'amendDynamicTopology unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {}
        /* R-5 Anti-Self-Approval: NEVER trust LLM-supplied `approved` or `hostApprovalVerified`. */
        delete a.approved
        delete a.hostApprovalVerified
        const allowedWorkspaceIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
          ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
          : []
        const permissionPreset =
          (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
          persistedSettings.permissionPreset ||
          'auto'
        const defaultWsPick = resolveAllowedWorkspace(persistedSettings.defaultWorkspaceId || null)
        const defaultWorkspaceId = defaultWsPick?.ok && defaultWsPick.workspace?.id ? defaultWsPick.workspace.id : null
        const out = await amadeus.amendDynamicTopology({
          ...a,
          topologyId: String(a.topologyId || '').trim(),
          expectedRevision: Number(a.expectedRevision),
          permissionPreset,
          approved: false,
          hostApprovalVerified: false,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
          ...(allowedWorkspaceIds.length > 0 ? { allowedWorkspaceIds } : {}),
          createdBy: 'model',
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
    {
      name: 'topology_stop',
      description: '模型与人类共享的统一 cancelAndDrain 停止排干原语：停止指定运行中或持续管线并返回真实 control-applied / quiescent 回执。',
      parameters: {
        type: 'object',
        properties: {
          topologyId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['topologyId'],
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.stopDynamicTopology !== 'function') {
          return { ok: false, code: 'unsupported', error: 'stopDynamicTopology unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const out = amadeus.stopDynamicTopology({
          topologyId: String(a.topologyId || '').trim(),
          actor: 'model',
          reason: String(a.reason || 'model-stop-topology'),
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
    {
      name: 'topology_invoke',
      description: '免开 Worker 会话直接沿已挂载拓扑的编译边执行一次载荷并返回各节点输出与 R-1 回执（支持可选 targetNodeId 与受控 loopBack）。',
      parameters: {
        type: 'object',
        properties: {
          topologyId: { type: 'string' },
          payload: { type: 'object' },
          targetNodeId: { type: 'string' },
        },
        required: ['topologyId'],
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.invokeTopology !== 'function') {
          return { ok: false, code: 'unsupported', error: 'invokeTopology unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const out = await amadeus.invokeTopology(
          String(a.topologyId || '').trim(),
          a.payload && typeof a.payload === 'object' ? a.payload : {},
          typeof a.targetNodeId === 'string' && a.targetNodeId.trim() ? { targetNodeId: a.targetNodeId.trim() } : undefined,
        )
        broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
    {
      name: 'component_register',
      description: '零重启热注册动态三类 AmadeusNode 组件（支持 cli-json / js-module / mcp-tool，默认多开 maxInstances=8，受 R-5 密钥与工作区路径守卫及两档权限门约束，自动持久化）。',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string' },
          capabilityId: { type: 'string' },
          version: { type: 'string' },
          category: { type: 'string', enum: ['input-channel', 'processing', 'output-channel'] },
          sourceId: { type: 'string' },
          audienceScope: { type: 'string' },
          maxInstances: { type: 'number' },
          description: { type: 'string' },
          runner: { type: 'object' },
        },
        required: ['componentId', 'capabilityId', 'category', 'runner'],
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.registerDynamicComponent !== 'function') {
          return { ok: false, code: 'unsupported', error: 'registerDynamicComponent unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {}
        delete a.approved
        delete a.hostApprovalVerified
        const permissionPreset =
          (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
          persistedSettings.permissionPreset ||
          'auto'
        const allowedWorkspacePaths = listDshWorkspacesSafe()
          .map((w) => String(w?.path || '').trim())
          .filter(Boolean)
        const out = amadeus.registerDynamicComponent(a, {
          permissionPreset,
          createdBy: 'model',
          hostApprovalVerified: false,
          allowedWorkspacePaths,
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
    {
      name: 'component_unregister',
      description: '热卸载动态组件：先对全部关联运行中拓扑执行真实 cancelAndDrain 排干至 quiescent，终止子进程/定时器并持久化移除。',
      parameters: {
        type: 'object',
        properties: {
          capabilityId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['capabilityId'],
      },
      execute: async (rawArgs) => {
        if (typeof amadeus.unregisterDynamicComponent !== 'function') {
          return { ok: false, code: 'unsupported', error: 'unregisterDynamicComponent unavailable' }
        }
        const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const out = await amadeus.unregisterDynamicComponent(String(a.capabilityId || '').trim(), {
          ...(typeof a.reason === 'string' && a.reason.trim() ? { reason: a.reason.trim() } : {}),
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        return out
      },
    },
  ]
  /* Item 4b & 4c: Sticky healthy router model across 429 cooldown window + unified authorized model pool failover helper. */
  const STICKY_MODEL_COOLDOWN_MS = 90_000
  let stickyHealthyRouterModel = null

  const resolveAuthorizedFailoverModelsGlobal = async (preloadedModels = null) => {
    const configured = Array.isArray(persistedSettings.subagentAllowedModels)
      ? persistedSettings.subagentAllowedModels.filter(
          (m) => m && typeof m.provider === 'string' && m.provider.trim() && typeof m.model === 'string' && m.model.trim(),
        )
      : []
    if (configured.length > 0) {
      const pool = configured.map((m) => ({ provider: m.provider.trim(), model: m.model.trim() }))
      amadeus.setAuthorizedModelPool?.(pool)
      return pool
    }
    const discovered = Array.isArray(preloadedModels)
      ? preloadedModels
      : typeof amadeus.listDshModels === 'function'
        ? await amadeus.listDshModels().catch(() => [])
        : []
    const pool = (discovered || [])
      .filter((m) => m && typeof m.provider === 'string' && m.provider.trim() && typeof m.model === 'string' && m.model.trim())
      .map((m) => ({ provider: m.provider.trim(), model: m.model.trim() }))
    if (pool.length > 0) amadeus.setAuthorizedModelPool?.(pool)
    return pool
  }

  const pinStickyHealthyRouterModel = (nextModel, fromProvider = '', cooldownMs = STICKY_MODEL_COOLDOWN_MS) => {
    if (!nextModel || !nextModel.provider || !nextModel.model) return
    const nowTs = Date.now()
    stickyHealthyRouterModel = {
      provider: String(nextModel.provider).trim(),
      model: String(nextModel.model).trim(),
      fromProvider: String(fromProvider || '').trim(),
      setAt: nowTs,
      expiresAt: nowTs + Math.max(30_000, Math.min(180_000, Number(cooldownMs) || STICKY_MODEL_COOLDOWN_MS)),
    }
    amadeus.setActiveRouterProvider?.(stickyHealthyRouterModel.provider)
  }

  const pickStickyOrConfiguredRouterModel = (initialModelRef, authorizedModels = []) => {
    const nowTs = Date.now()
    if (stickyHealthyRouterModel && nowTs < stickyHealthyRouterModel.expiresAt) {
      const stillAuthorized =
        authorizedModels.length === 0 ||
        authorizedModels.some(
          (m) =>
            m.provider.toLowerCase() === stickyHealthyRouterModel.provider.toLowerCase() &&
            m.model.toLowerCase() === stickyHealthyRouterModel.model.toLowerCase(),
        )
      const stickyLimited =
        typeof amadeus.isProviderRateLimited === 'function' &&
        amadeus.isProviderRateLimited(stickyHealthyRouterModel.provider, nowTs)
      const origCooling =
        !initialModelRef ||
        (stickyHealthyRouterModel.fromProvider &&
          initialModelRef.provider.toLowerCase() === stickyHealthyRouterModel.fromProvider.toLowerCase()) ||
        (typeof amadeus.isProviderRateLimited === 'function' &&
          amadeus.isProviderRateLimited(initialModelRef.provider, nowTs))
      if (stillAuthorized && !stickyLimited && origCooling) {
        return { provider: stickyHealthyRouterModel.provider, model: stickyHealthyRouterModel.model }
      }
    } else if (stickyHealthyRouterModel && nowTs >= stickyHealthyRouterModel.expiresAt) {
      stickyHealthyRouterModel = null
    }
    if (
      initialModelRef &&
      typeof amadeus.isProviderRateLimited === 'function' &&
      amadeus.isProviderRateLimited(initialModelRef.provider, nowTs) &&
      authorizedModels.length > 0
    ) {
      const curProvLower = initialModelRef.provider.toLowerCase()
      const crossHealthy = authorizedModels.find(
        (m) => m.provider.toLowerCase() !== curProvLower && !amadeus.isProviderRateLimited(m.provider, nowTs),
      )
      if (crossHealthy) {
        pinStickyHealthyRouterModel(crossHealthy, initialModelRef.provider)
        return crossHealthy
      }
    }
    return initialModelRef
  }

  /* Item A2: Active frontier modality + budget negotiation for NativeRouterAgent (zero MODEL_DOES_NOT_SUPPORT_IMAGES). */
  const modelSupportsImageModality = (modelRef, availableModels = []) => {
    if (!modelRef || !modelRef.provider || !modelRef.model) return false
    const matched = (availableModels || []).find(
      (m) =>
        m &&
        String(m.provider || '').toLowerCase() === String(modelRef.provider).toLowerCase() &&
        String(m.model || '').toLowerCase() === String(modelRef.model).toLowerCase(),
    )
    if (matched) {
      if (Array.isArray(matched.inputModalities) && matched.inputModalities.length > 0) {
        return matched.inputModalities.includes('image')
      }
      if (typeof matched.supportsImage === 'boolean') return matched.supportsImage
    }
    return /flash|vision|vl|4o|gemini|claude/i.test(String(modelRef.model || ''))
  }

  /* Brain-Body Decoupled Talker & GW Coordinator (extracted into bundles/amadeus/components/processing/talker/unified-talker.js). */
  const getVisualHotFrames = () => [
    ...(cameraFrameBuffer.length > 0 ? [cameraFrameBuffer[cameraFrameBuffer.length - 1]] : []),
    ...(screenFrameBuffer.length > 0 ? [screenFrameBuffer[screenFrameBuffer.length - 1]] : []),
    ...(uploadedFrameBuffer.length > 0 ? [uploadedFrameBuffer[uploadedFrameBuffer.length - 1]] : []),
  ]
  const unifiedTalker = createUnifiedTalker({
    amadeus,
    chatLedger,
    getSettings: () => persistedSettings,
    modelSupportsImageModality,
    resolveAuthorizedFailoverModels: resolveAuthorizedFailoverModelsGlobal,
    pickStickyOrConfiguredRouterModel,
    buildLanguageLockInstruction,
    getVisualHotFrames,
    speechOutputPipeline,
    dispatchAvatarAction: (...a) => dispatchAvatarAction(...a),
    broadcastEvent: (...a) => broadcastEvent(...a),
    recordChatEntry: (...a) => recordChatEntry(...a),
    getAudioOwnerSnapshot: (...a) => getAudioOwnerSnapshot(...a),
    stripAvatarControlTags,
    createAvatarTagFilter,
    hasTranslatableSpeechContent,
  })
  if (typeof amadeus.setLanguageComposer === 'function') {
    amadeus.setLanguageComposer((req) => unifiedTalker.composeForChannel(req))
  }
  const gwTalkerCoord = createGwTalkerCoordinator({
    amadeus,
    unifiedTalker,
    getNativeRouter: () => nativeRouter,
    getSettings: () => persistedSettings,
    getLastLlmConfig: () => lastLlmConfig,
    getFastDshModels: () => getFastDshModels(),
    isHumanBusy: () => humanTurnPendingCount > 0 || activeControllers.size > 0,
    getLastProactiveSpokenAt: () => lastProactiveSpokenAt,
    setLastProactiveSpokenAt: (ts) => { lastProactiveSpokenAt = ts },
    injectWorkspaceDeltaIfChanged: () => injectWorkspaceDeltaIfChanged(),
    buildNegotiatedNativeRouterInput: (...a) => buildNegotiatedNativeRouterInput(...a),
    stripInternalWorkspaceShellPrefix: (t) => stripInternalWorkspaceShellPrefix(t),
    emitProactiveSpokenMessage: (...a) => emitProactiveSpokenMessage(...a),
    broadcastEvent: (...a) => broadcastEvent(...a),
    buildSanitizedState: () => buildSanitizedState(),
    onSilentRouterStart: () => { asyncRouterSilentTurnsInFlight += 1 },
    onSilentRouterEnd: () => { asyncRouterSilentTurnsInFlight = Math.max(0, asyncRouterSilentTurnsInFlight - 1) },
    onOwnerDuplexStopOrRedirect: ({ directiveKind, summary, targetTopologyId }) => { for (const c of activeControllers.values()) { try { c.abort(directiveKind === 'stop' ? 'trusted-owner-stop' : 'trusted-owner-redirect') } catch {} } if (directiveKind === 'redirect') { try { if (nativeRouter?.enqueueBackgroundTrigger) void nativeRouter.enqueueBackgroundTrigger(`[可信主体改道指令${targetTopologyId ? ` · target=${targetTopologyId}` : ''}] ${String(summary || '').slice(0, 220)}`, { kind: 'trusted-owner-channel', form: 'redirect' }) } catch {} broadcastEvent('owner_duplex_directive', { directiveKind, targetTopologyId: targetTopologyId || null, summary: String(summary || '').slice(0, 180) }) } },
  })
  const { isDecoupledTalkerActive, dispatchAsyncRouterForUserTurn, triggerGwSpotlightTalker, ingestChannelInPacket, ingestHttpChannelInBody, runDecoupledForegroundTalkerStep } = gwTalkerCoord

  /* Phase C2 (Rv-5): Negotiated Router input builder extracted to bundles/amadeus/components/bridge-runtime/artifact-and-router-context.js */
  const buildNegotiatedNativeRouterInput = createNegotiatedNativeRouterInputBuilder({
    amadeus,
    syncArtifactBudgetSession: (...a) => syncArtifactBudgetSession(...a),
    getPersistedSettings: () => persistedSettings,
    modelSupportsImageModality: (...a) => modelSupportsImageModality(...a),
    getSessionInlineImageBudgetUsed: () => sessionInlineImageBudgetUsed,
    incrementSessionInlineImageBudgetUsed: () => { sessionInlineImageBudgetUsed += 1; return sessionInlineImageBudgetUsed },
  })

  const persistedRouterSessionId =
    durableExecutionStore && typeof durableExecutionStore.getRouterSessionId === 'function'
      ? durableExecutionStore.getRouterSessionId()
      : null
  const nativeRouter =
    typeof amadeus.createNativeRouter === 'function'
      ? amadeus.createNativeRouter({
          ...(nativeAgentsService !== null ? { agentsService: nativeAgentsService } : {}),
          sessionId: persistedRouterSessionId || 'amadeus-router-main',
          agentPreset: 'amadeus-router',
          requireSkillName: 'amadeus-architecture',
          getCarryoverSummary: () => {
            const recent = chatLedger.list(6).map((m) => `${m.role}: ${String(m.content || '').slice(0, 80)}`)
            return recent.length > 0 ? recent.join(' | ') : '保留既有工作区与活跃关注状态。'
          },
          isSessionArchived: (sid) => {
            if (typeof amadeus.listArchivedDshSessionIds !== 'function') return false
            try {
              return amadeus.listArchivedDshSessionIds().includes(sid)
            } catch {
              return false
            }
          },
          unarchiveSession: async (sid) => {
            if (typeof amadeus.unarchiveDshSession !== 'function') return { ok: false }
            try {
              return await amadeus.unarchiveDshSession(sid)
            } catch {
              return { ok: false }
            }
          },
          onSessionRotated: (newSid) => {
            if (durableExecutionStore && typeof durableExecutionStore.setRouterSessionId === 'function') {
              durableExecutionStore.setRouterSessionId(newSid)
            }
            if (typeof amadeus.registerManagedRouterSession === 'function') {
              amadeus.registerManagedRouterSession(newSid, 'Amadeus Router')
            }
            if (typeof amadeus.upsertSessionBinding === 'function') {
              amadeus.upsertSessionBinding({
                bindingKey: 'subject:primary',
                sessionId: newSid,
                sessionTitle: 'Amadeus Router',
                role: 'primary-router',
                trustDomain: 'local-trusted',
                state: 'active',
              })
            }
            artifactBudgetSessionId = newSid
            sessionArtifactImageReadsUsed = 0
            sessionInlineImageBudgetUsed = 0
            broadcastEvent('state', buildSanitizedState())
          },
          onRateLimitOrModelError: async (faultInfo) => {
            /* Item 4c: Native DSH agent/error or agent/request-error 429/unavailable auto-failover
             * works even for turns started directly inside the DSH Desktop native amadeus-router window! */
            const cur = faultInfo?.currentModel || nativeRouter.getCurrentModel?.() || null
            if (faultInfo?.isRateLimit && cur?.provider && typeof amadeus.recordProviderRateLimit === 'function') {
              amadeus.recordProviderRateLimit(cur.provider, {
                caller: 'nativeRouter-native-error',
                model: cur.model,
                retryAfterMs: STICKY_MODEL_COOLDOWN_MS,
              })
            }
            /* If a Studio /api/chat recovery loop owns this turn, let executeWithSessionRecovery drive failover once. */
            if (activeRouterTurn && activeRouterTurn.ownedByStudioRecovery) return
            const pool = await resolveAuthorizedFailoverModelsGlobal()
            if (pool.length === 0) return
            const curKey = cur ? `${cur.provider}/${cur.model}`.toLowerCase() : ''
            const curProv = cur?.provider ? cur.provider.toLowerCase() : ''
            const isLim = (p) =>
              typeof amadeus.isProviderRateLimited === 'function' ? amadeus.isProviderRateLimited(p) : false
            const eligible = pool.filter((m) => `${m.provider}/${m.model}`.toLowerCase() !== curKey)
            const nextModel =
              eligible.find((m) => curProv && m.provider.toLowerCase() !== curProv && !isLim(m.provider)) ||
              eligible.find((m) => !isLim(m.provider)) ||
              eligible.find((m) => curProv && m.provider.toLowerCase() !== curProv) ||
              eligible[0] ||
              null
            if (!nextModel) return
            const switched = nativeRouter.selectModel(nextModel)
            if (!switched) return
            pinStickyHealthyRouterModel(nextModel, cur?.provider || '')
            const fromStr = cur ? `${cur.provider}/${cur.model}` : 'default'
            const toStr = `${nextModel.provider}/${nextModel.model}`
            const reasonStr =
              faultInfo?.error instanceof Error ? faultInfo.error.message : String(faultInfo?.error || 'native-429-failover')
            const ev =
              typeof amadeus.recordExternalModelFailover === 'function'
                ? amadeus.recordExternalModelFailover({
                    sessionId: faultInfo?.sessionId || nativeRouter.sessionId,
                    from: fromStr,
                    to: toStr,
                    reason: reasonStr,
                    at: faultInfo?.at || Date.now(),
                  })
                : { failoverId: `fo-native-${Date.now()}`, sessionId: nativeRouter.sessionId, from: fromStr, to: toStr, reason: reasonStr, at: Date.now() }
            console.info(`[Amadeus][recovery-native] model_failover ${fromStr} -> ${toStr} reason=${reasonStr.slice(0, 120)}`)
            broadcastEvent('model_failover', ev)
            broadcastEvent('state', buildSanitizedState())
          },
          onSessionEvent: (ev) => {
            if (typeof amadeus.observeSessionRetryEvent === 'function') {
              amadeus.observeSessionRetryEvent(nativeRouter.sessionId, ev)
            }
          },
          resolveWorkspaceBinding: () => {
            const pick = resolveAllowedWorkspace(persistedSettings.defaultWorkspaceId || null)
            const ws = pick?.workspace
            if (!ws) return null
            return {
              workspaceId: ws.id,
              cwd: ws.path,
              attachSession: async (sid) => {
                if (typeof amadeus.attachSessionToWorkspace === 'function') {
                  await amadeus.attachSessionToWorkspace(ws.id, sid)
                }
              },
            }
          },
          getAgentOptions: () => {
            const configuredRef =
              lastLlmConfig?.dshProvider && lastLlmConfig?.dshModel
                ? { provider: lastLlmConfig.dshProvider, model: lastLlmConfig.dshModel }
                : persistedSettings.dshProvider && persistedSettings.dshModel
                  ? { provider: persistedSettings.dshProvider, model: persistedSettings.dshModel }
                  : null
            const effRef = pickStickyOrConfiguredRouterModel(configuredRef, [])
            return {
              ...(effRef?.provider ? { provider: effRef.provider } : {}),
              ...(effRef?.model ? { model: effRef.model } : {}),
            }
          },
          tools: nativeRouterTools,
          promptSections: [
            {
              name: 'amadeus/workspace-frame',
              order: 850,
              text: () =>
                JSON.stringify({
                  contractVersion: 2,
                  cacheFriendly: true,
                  ownershipNote:
                    '增量工作空间更新（[工作空间增量更新]）中的 myOwnStandingIntentions、myOwnActiveVisualWatches 与 myDurableWorkSummary 是你（Amadeus 主脑）本人向用户承诺并登记的活跃状态，属于你的第一人称责任与记忆。',
                  dynamicFieldsViaInject: [
                    'duplexStreamMode',
                    'myOwnStandingIntentions',
                    'myOwnActiveVisualWatches',
                    'pendingUserQuestions',
                    'activeTasks',
                    'myDurableWorkSummary',
                  ],
                }),
            },
            {
              name: 'amadeus/persona-and-rules',
              order: 9995,
              text: () => {
                const langRule = buildLanguageLockInstruction()
                const l2d = inspectLocalLive2d(loadLocalConfigSafe())
                const exps = (l2d.expressions.length > 0 ? l2d.expressions : [...VALID_KURISU_EXPS]).join(', ')
                const mots = (l2d.motions.length > 0 ? l2d.motions : [...VALID_KURISU_MOTS]).join(', ')
                return [
                  `你是 ${persistedSettings.personaName || 'Amadeus'} 的唯一常驻认知路由主脑。说话自然简洁、适合口语播报（不读 Markdown 列表或技术标签）；多步工具查证时，开场与中间步骤保持极简自然，最终结论与结构化细节清晰分段排版。需外部执行/视觉盯梢/会话操作时必须先调用强 Schema 工具并基于真实回执回应；诚实区分原图窗口与文字记忆边界，绝不编造未看见或未核实的事实。`,
                  `【组件联通与工具职责边界】你已真实联通 Live2D 皮套输出组件与实时视觉输入组件：表达神态或回应表情请求时请直接调用 avatar_control 工具或在正文附带内联标签（如 [exp:joy][mot:joy]，支持表情：${exps}；支持动作：${mots}），绝不要输出假图片链接、声称皮套断联，也严禁误用桌面控制工具去控制皮套或读取摄像头！摄像头/屏幕观察与视觉盯梢请始终使用 visual_watch_control、node_inspect(nodeId="node.visual.streams") 或 workspace_read_artifact(handleId)。`,
                  '【动态拓扑与构筑指南】面对需多组件协同/持续观测/自定义脚本或跨会话协作的任务时，可通过 component_register（热注册 cli-json/js-module/mcp-tool）→ topology_list_components → topology_submit / topology_amend / topology_invoke 自主装配并实跑验真，完成后主动调用 topology_stop 排干回收（详查 amadeus-architecture Skill 与 Pipeline Playbook）；查找或接管允许工作区内的任意既有常规 DSH 会话请先调用 session_list(query?) 或直接向 worker_steer / worker_observe 传入 title；长耗时命令与编码任务请委派 worker_dispatch 后立即结束本轮等待宿主 0-token 事件推入 GW，严禁反复调用 worker_observe 轮询状态（仅需深钻细节时凭 detail:true 穿透）。',
                  '【第一人称工作空间主权】amadeus/workspace-frame 中的 myOwnActiveVisualWatches 与 myOwnStandingIntentions 是你本人向用户承诺并登记的活跃视觉关注，请直接作为你自己的约定履行，不要误当成他人留下的外部摘要。',
                  '后台感知是否开口由 GW 结构化控制裁决与 SpeechIntent 决定，严禁在正文中输出文本控制标记；当用户进入或退出边听边说流式协同任务（如同声传译/连续口述）时，可调用 workspace_policy_control 切换 duplexStreamMode。',
                  persistedSettings.personaStyle ? `人设语气风格：${String(persistedSettings.personaStyle)}` : '',
                  langRule,
                ]
                  .filter(Boolean)
                  .join('\n')
              },
            },
          ],
          onStreamStart: (info) => {
            /* Phase C0 (2.2): Router permanently exits direct user-text/TTS path.
             * Any unattached Router stream is strictly bound at birth as an internal-record archival turn
             * (retired heuristic global-state guessing). */
            if (!activeRouterTurn) {
              activeRouterTurn = createExternalNativeSessionTurn({
                amadeus,
                stripAvatarControlTags,
                createAvatarTagFilter,
                clearIfActive: (t) => { if (activeRouterTurn === t) activeRouterTurn = null },
                nextSeq: () => { routerTurnSeq += 1; return routerTurnSeq },
                correlationId: info?.attemptId ? `corr-router-${info.attemptId}` : null,
              })
            }
            if (!activeRouterTurn || activeRouterTurn.aborted) return
            const attemptKey = `${info?.attemptId || ''}:${info?.step ?? ''}`
            if (activeRouterTurn.stepCount > 0 && attemptKey !== activeRouterTurn.lastAttemptKey) {
              if (activeRouterTurn.avatarFilter && typeof activeRouterTurn.avatarFilter.flush === 'function') {
                const tailVis = activeRouterTurn.avatarFilter.flush()
                if (tailVis) {
                  activeRouterTurn.fullText += tailVis
                  activeRouterTurn.segmentText += tailVis
                  activeRouterTurn.clauseBuf += tailVis
                  if (typeof activeRouterTurn.onDelta === 'function') activeRouterTurn.onDelta(tailVis)
                }
              }
              const prevSegClean = stripAvatarControlTags(activeRouterTurn.segmentText || '').trim()
              if (prevSegClean.length > 0) {
                flushNativeRouterClauses(activeRouterTurn, true)
                const completedSegIdx = activeRouterTurn.segmentIndex || 0
                const completedStepIdx = activeRouterTurn.stepCount
                activeRouterTurn.segments = Array.isArray(activeRouterTurn.segments) ? activeRouterTurn.segments : []
                activeRouterTurn.segments.push({ segmentIndex: completedSegIdx, stepIndex: completedStepIdx, text: prevSegClean })
                if (typeof activeRouterTurn.onStepCommit === 'function') {
                  activeRouterTurn.onStepCommit({
                    segmentIndex: completedSegIdx,
                    nextSegmentIndex: completedSegIdx + 1,
                    stepIndex: completedStepIdx,
                    text: prevSegClean,
                    attemptId: info?.attemptId || null,
                    step: info?.step ?? null,
                  })
                }
                activeRouterTurn.segmentIndex = completedSegIdx + 1
                activeRouterTurn.segmentText = ''
                activeRouterTurn.segmentClauseIdx = 0
                activeRouterTurn.clauseBuf = ''
                if (!activeRouterTurn.fullText.endsWith('\n\n')) {
                  const sep = activeRouterTurn.fullText.endsWith('\n') ? '\n' : '\n\n'
                  activeRouterTurn.fullText += sep
                }
                if (typeof activeRouterTurn.onStepBoundary === 'function') {
                  activeRouterTurn.onStepBoundary({
                    segmentIndex: completedSegIdx,
                    nextSegmentIndex: completedSegIdx + 1,
                    stepIndex: completedStepIdx,
                    attemptId: info?.attemptId || null,
                    step: info?.step ?? null,
                  })
                }
              }
            }
            activeRouterTurn.stepCount += 1
            activeRouterTurn.lastAttemptKey = attemptKey
          },
          onTextDelta: (d) => {
            if (!activeRouterTurn || activeRouterTurn.aborted) return
            const visible =
              activeRouterTurn.avatarFilter && typeof activeRouterTurn.avatarFilter.push === 'function'
                ? activeRouterTurn.avatarFilter.push(d.text)
                : d.text
            if (!visible) return
            activeRouterTurn.fullText += visible
            activeRouterTurn.segmentText = (activeRouterTurn.segmentText || '') + visible
            activeRouterTurn.clauseBuf += visible
            if (typeof activeRouterTurn.onDelta === 'function') activeRouterTurn.onDelta(visible)
            flushNativeRouterClauses(activeRouterTurn, false)
          },
          onStreamEnd: (end) => {
            if (!activeRouterTurn) return
            if (activeRouterTurn.avatarFilter && typeof activeRouterTurn.avatarFilter.flush === 'function') {
              const tailVis = activeRouterTurn.avatarFilter.flush()
              if (tailVis && !activeRouterTurn.aborted) {
                activeRouterTurn.fullText += tailVis
                activeRouterTurn.segmentText = (activeRouterTurn.segmentText || '') + tailVis
                activeRouterTurn.clauseBuf += tailVis
                if (typeof activeRouterTurn.onDelta === 'function') activeRouterTurn.onDelta(tailVis)
              }
            }
            if (end.outcomeKind === 'committed') flushNativeRouterClauses(activeRouterTurn, true)
            if (typeof activeRouterTurn.onEnd === 'function') activeRouterTurn.onEnd(end)
            if (activeRouterTurn && activeRouterTurn.stillRunningAfterTimeout) {
              const settledTurn = activeRouterTurn
              activeRouterTurn = null
              if (typeof settledTurn.onLateSettlement === 'function') {
                try {
                  settledTurn.onLateSettlement(end)
                } catch {}
              }
            }
          },
        })
      : { isAvailable: () => false, getStatus: () => ({ nativeRouterAvailable: false, ready: false, status: 'unavailable', sessionId: 'amadeus-router-main', agentPreset: 'amadeus-router', registeredTools: [], injectCount: 0, followupCount: 0, steerCount: 0, cancelCount: 0, lastActivityAt: null }), inject: async () => ({ ok: false, nativeRouterAvailable: false }), followup: async () => ({ ok: false, nativeRouterAvailable: false }), steer: async () => ({ ok: false, nativeRouterAvailable: false }), cancel: () => ({ ok: false, nativeRouterAvailable: false, cancelled: false }), whenIdle: async () => {}, dispose: () => {} }

  if (nativeRouter?.sessionId && typeof amadeus.registerManagedRouterSession === 'function') {
    amadeus.registerManagedRouterSession(nativeRouter.sessionId, 'Amadeus Router')
  }
  if (nativeRouter?.sessionId && typeof amadeus.upsertSessionBinding === 'function') {
    amadeus.upsertSessionBinding({
      bindingKey: 'subject:primary',
      sessionId: nativeRouter.sessionId,
      sessionTitle: 'Amadeus Router',
      role: 'primary-router',
      trustDomain: 'local-trusted',
      state: 'active',
    })
  }

  /* Milestone 1.5 Prompt Cache Stability: deliver dynamic workspace state ONLY as deduped incremental inject() deltas
   * whenever the stable state digest genuinely changes (NEVER mutating the System Prompt prefix across steps!). */
  let lastInjectedWorkspaceDigest = ''
  const buildDynamicWorkspaceDeltaPayload = () => {
    const ownIntentions = getStandingIntentions().map((x) => ({
      watchId: x.watchId,
      triggerCondition: x.triggerCondition,
      intentionText: x.intentionText,
    }))
    const ownWatches = visualStreamNode.listActiveWatches('all').map((w) => ({
      watchId: w.watchId,
      stream: w.stream,
      condition: w.condition,
    }))
    const pendingQuestions = (typeof amadeus.listPendingUserQuestions === 'function' ? amadeus.listPendingUserQuestions() : []).map((q) => ({
      questionId: q.questionId,
      sessionId: q.sessionId,
      state: q.state,
    }))
    const activeTasks = listDshTasksSafe().slice(0, 6).map((t) => ({
      taskId: t.taskId,
      sessionId: t.sessionId,
      title: t.title,
      status: t.status,
    }))
    const durableSummary =
      durableExecutionStore && typeof durableExecutionStore.formatWorkspaceSummary === 'function'
        ? durableExecutionStore.formatWorkspaceSummary()
        : null
    return {
      duplexStreamMode,
      visionQualityMode: visualStreamNode.getQualityMode(),
      myOwnStandingIntentions: ownIntentions,
      myOwnActiveVisualWatches: ownWatches,
      pendingUserQuestions: pendingQuestions,
      activeTasks,
      myDurableWorkSummary: durableSummary,
    }
  }
  const injectWorkspaceDeltaIfChanged = async () => {
    if (!nativeRouter.isAvailable() || typeof nativeRouter.inject !== 'function') return false
    const delta = buildDynamicWorkspaceDeltaPayload()
    const serialized = JSON.stringify(delta)
    if (serialized === lastInjectedWorkspaceDigest) return false
    const hasMeaningfulState =
      delta.duplexStreamMode !== 'normal' ||
      delta.myOwnStandingIntentions.length > 0 ||
      delta.myOwnActiveVisualWatches.length > 0 ||
      delta.pendingUserQuestions.length > 0 ||
      delta.activeTasks.length > 0 ||
      Boolean(delta.myDurableWorkSummary && delta.myDurableWorkSummary.openCount > 0)
    if (!hasMeaningfulState && !lastInjectedWorkspaceDigest) {
      lastInjectedWorkspaceDigest = serialized
      return false
    }
    lastInjectedWorkspaceDigest = serialized
    try {
      await nativeRouter.inject(`[当前实时本地时间：${formatLiveLocalClock(Date.now())}]\n[工作空间增量更新] ${serialized}`, { kind: 'amadeus-workspace', form: 'delta' })
      return true
    } catch {
      return false
    }
  }

  /* Thin headless fallback JSON planner ONLY when host lacks ctx.agents (unit tests / minimal environments). */
  const COMPACT_FALLBACK_SYSTEM =
    '你是 Amadeus 统一行动规划主脑（Act-Before-Claim）。仅输出严格JSON：{"needsAction":bool,"reason":"简短原因","spokenReply":"视觉触发需开口时填","actions":[...]}。支持action：{"action":"add_visual_watch","stream":"camera|screen|all","condition":"纯视觉条件","intentionText":"承诺"} / update_visual_watch / remove_visual_watch / set_vision_quality / {"action":"create-session","title":"名","prompt":"指令","workspaceId":"id"} / continue-session / create_or_advance_plan / cancel_goal_and_sessions / epistemic_drill_down / node_inspect / node_control / answer_session_question / update_watch_policy / observe_session / archive_session / deep_explore_knowledge。'
  const runCompactFallbackPlan = (userPayload, llmCfg, signal, label = 'fallback-planner') =>
    retryTransientOp(label, async () => {
      const res = await runBoundedModelText({ system: COMPACT_FALLBACK_SYSTEM, userText: typeof userPayload === 'string' ? userPayload : JSON.stringify(userPayload), maxTokens: 640, llmCfg, signal })
      if (!res.ok || !res.text) return { ok: false, code: res.code || 'empty-planner-output', message: res.error || 'empty planner response' }
      const m = /\{[\s\S]*\}/.exec(res.text)
      if (!m) return { ok: false, code: 'invalid-json', message: 'planner returned non-JSON output' }
      try { return { ok: true, parsed: JSON.parse(m[0]) } } catch (je) { return { ok: false, code: 'json-parse-error', message: je instanceof Error ? je.message : 'JSON parse failed' } }
    }, { signal })

  /* Item 5b & B: Bind live component execution adapters to topology mount/amend/stop lifecycle events. */
  const unsubTopologyLifecycle =
    typeof amadeus.onTopologyLifecycle === 'function'
      ? amadeus.onTopologyLifecycle((ev) => {
          if (!ev) return
          if ((ev.phase === 'mount' || ev.phase === 'amend') && ev.targetBinding && typeof ev.targetBinding === 'object') {
            const tb = ev.targetBinding
            if (tb.source && ['camera', 'screen', 'window', 'region'].includes(String(tb.source).toLowerCase())) {
              activeVisionTargetBinding = {
                ...activeVisionTargetBinding,
                source: String(tb.source).toLowerCase(),
                ...(tb.hwnd !== undefined ? { hwnd: tb.hwnd ? String(tb.hwnd) : null } : {}),
                ...(tb.title !== undefined ? { title: tb.title ? String(tb.title) : null } : {}),
                ...(tb.region && typeof tb.region === 'object' ? { region: { ...tb.region } } : {}),
                ...(typeof tb.fps === 'number' ? { fps: tb.fps } : {}),
                ...(typeof tb.quality === 'string' ? { quality: tb.quality } : {}),
              }
              void visualStreamNode
                .control({
                  action: 'modulatePolicy',
                  requestMessageId: `topo-tb-${ev.topologyId}-${Date.now()}`,
                  policy: { targetBinding: activeVisionTargetBinding },
                })
                .catch(() => {})
            }
          }
          if (ev.phase === 'run-completed' && ev.runOutcome) {
            const sum = String(ev.runOutcome.summary || '').trim()
            if (sum && !ev.runOutcome.aborted) {
              void emitProactiveSpokenMessage({
                source: `topology:${ev.topologyId}`,
                title: `拓扑运行完成：${ev.topology?.label || ev.topologyId}`,
                spokenText: sum.slice(0, 220),
                semanticDecision: 'topology_run_completed',
                semanticReason: ev.reason || 'run-completed',
                modelRouteUsed: 'topology-runtime',
                allowReplay: false,
              }).catch(() => {})
            }
          }
          broadcastEvent('state', buildSanitizedState())
        })
      : null

  /* Part II.3: Unified streaming proactive router turn builder delegates cleanly to talker/unified-talker.js component. */
  const createUnifiedProactiveRouterTurn = (opts = {}) =>
    createProactiveStreamTurn({
      amadeus,
      speechOutputPipeline,
      getSettings: () => persistedSettings,
      dispatchAvatarAction,
      broadcastEvent,
      recordChatEntry,
      stripAvatarControlTags,
      createAvatarTagFilter,
      flushClauses: flushNativeRouterClauses,
      emitProactiveSpokenMessage,
      nextSeq: () => {
        routerTurnSeq += 1
        return routerTurnSeq
      },
      ...opts,
    })

  /* Phase C2 (Rv-5): Cognitive wake / continuity pulse / perception controller extracted to bundles/amadeus/components/bridge-runtime/cognitive-wake-controller.js */
  let perceptionMainBrainStartedAt = 0
  let cognitiveWakeCtrl = null
  const getCognitiveWakeCtrl = () => {
    if (!cognitiveWakeCtrl) {
      cognitiveWakeCtrl = createCognitiveWakeController({
        amadeus,
        standingIntentionStore,
        getStandingIntentions,
        getPersistedSettings: () => persistedSettings,
        getLastProactiveSpokenAt: () => lastProactiveSpokenAt,
        setLastProactiveSpokenAt: (v) => { lastProactiveSpokenAt = v },
        getPerceptionMainBrainInFlight: () => perceptionMainBrainInFlight,
        setPerceptionMainBrainInFlight: (v) => { perceptionMainBrainInFlight = v },
        setPerceptionMainBrainStartedAt: (v) => { perceptionMainBrainStartedAt = v },
        getScreenFrameBuffer: () => screenFrameBuffer,
        getCameraFrameBuffer: () => cameraFrameBuffer,
        isDecoupledTalkerActive,
        dispatchAsyncRouterForUserTurn,
        triggerGwSpotlightTalker,
        getNativeRouter: () => nativeRouter,
        submitBackgroundCandidateToWorkspace,
        createUnifiedProactiveRouterTurn,
        runNonBlockingBackgroundTurn,
        broadcastEvent,
        buildSanitizedState,
        buildSanitizedDshWorkspaceContext,
        runCompactFallbackPlan,
        visualStreamNode,
        chatLedger,
        getLastLlmConfig: () => lastLlmConfig,
        emitProactiveSpokenMessage,
        recordChatEntry,
        executeForegroundSessionAction: (...args) => executeForegroundSessionAction(...args),
        collectOpenContinuityIncidents,
        continuityIncidentState,
        continuityCfg,
        durableExecutionStore,
        invokeJsonModel,
        stripAvatarControlTags,
        cognitiveEventLog,
      })
    }
    return cognitiveWakeCtrl
  }
  const handlePerceptionViaMainBrain = (ev) => getCognitiveWakeCtrl().handlePerceptionViaMainBrain(ev)

  /* Item D: Execution Continuity Fact Pulse (pure objective fact wakeup, zero task rule trees, strict anti-spam backoff & cap). */
  const continuityCfg = {
    stallThresholdMs: Math.max(10, Number(continuityPulseConfig?.stallThresholdMs) || 60_000),
    userUnreachableWaitMs: Math.max(15, Number(continuityPulseConfig?.userUnreachableWaitMs) || 60_000),
    maxPulsesPerIncident: Math.max(1, Math.min(6, Number(continuityPulseConfig?.maxPulsesPerIncident) || 3)),
    staleHostRestartedMs: Math.max(1000, Number(continuityPulseConfig?.staleHostRestartedMs) || 2 * 3_600_000),
  }
  const continuityIncidentState = new Map()
  const collectOpenContinuityIncidents = (nowMs = Date.now(), { includePaused = false } = {}) => {
    const activeIncidents = []
    const archivedSet = new Set(
      typeof amadeus.listArchivedDshSessionIds === 'function' ? amadeus.listArchivedDshSessionIds() : [],
    )
    const isArchivedSid = (sid) => Boolean(sid && archivedSet.has(String(sid).trim()))
    let routerSid = ''
    try {
      routerSid = nativeRouter?.sessionId || ''
    } catch {
      routerSid = ''
    }
    const isForegroundRouterWork = (w) => {
      const wid = String(w?.workId || '')
      if (wid.startsWith('router-turn-') || wid.startsWith('router-fail-')) return true
      if (routerSid && w?.sessionId === routerSid && String(w?.stage || '') === 'failed') return true
      return false
    }
    const isQuietPausedWork = (w) =>
      String(w?.stage || '') === 'waiting' &&
      String(w?.assignmentStatus || '') === 'ended' &&
      /^paused:/i.test(String(w?.humanHoldReason || ''))

    /* Source 1: Pending user questions (core-plugin sets state='open'; accept both 'open' and 'pending'). */
    const pendingQs =
      typeof amadeus.listPendingUserQuestions === 'function' ? amadeus.listPendingUserQuestions() : []
    for (const q of pendingQs) {
      if (!q || (q.state !== 'open' && q.state !== 'pending')) continue
      if (isArchivedSid(q.sessionId)) continue
      activeIncidents.push({
        incidentId: `q:${q.questionId}`,
        kind: 'user-question-blocked',
        taskId: q.taskId || null,
        sessionId: q.sessionId || null,
        title: q.sessionTitle || q.title || '待回答会话选择题',
        blockReason: `等待用户回答选择题 ${q.questionId}`,
        sinceAt: Number(q.createdAt) || nowMs,
      })
    }
    /* Source 2: Pending native tool approvals. */
    const pendingApprs =
      typeof amadeus.listPendingApprovals === 'function' ? amadeus.listPendingApprovals() : []
    for (const a of pendingApprs) {
      if (!a || a.status !== 'pending') continue
      if (isArchivedSid(a.sessionId)) continue
      activeIncidents.push({
        incidentId: `appr:${a.approvalId}`,
        kind: 'approval-blocked',
        taskId: a.taskId || null,
        sessionId: a.sessionId || null,
        title: a.sessionTitle || a.toolName || '待确认工具审批',
        blockReason: `等待用户审批工具 ${a.toolName || a.approvalId}`,
        sinceAt: Number(a.createdAt) || nowMs,
      })
    }
    /* Source 3: Active/stalled/blocked DSH tasks. */
    const seenDurableTaskIds = new Set()
    const openTasks = listDshTasksSafe()
    for (const t of openTasks) {
      if (!t) continue
      if (t.taskId) seenDurableTaskIds.add(t.taskId)
      if (isArchivedSid(t.sessionId)) continue
      if (t.status === 'blocked' || t.status === 'failed') {
        activeIncidents.push({
          incidentId: `task-blk:${t.taskId || t.sessionId}`,
          kind: 'worker-interrupted',
          taskId: t.taskId || null,
          sessionId: t.sessionId || null,
          title: t.title || '后台工作任务',
          blockReason: t.error || t.reason || `任务处于 ${t.status}`,
          sinceAt: Number(t.updatedAt || t.createdAt) || nowMs,
        })
      } else if (t.status === 'running' && t.updatedAt && nowMs - t.updatedAt >= continuityCfg.stallThresholdMs) {
        activeIncidents.push({
          incidentId: `task-stall:${t.taskId || t.sessionId}`,
          kind: 'worker-stalled',
          taskId: t.taskId || null,
          sessionId: t.sessionId || null,
          title: t.title || '后台工作任务',
          blockReason: `任务已超过 ${Math.round((nowMs - t.updatedAt) / 1000)}s 无新进展`,
          sinceAt: Number(t.updatedAt) || nowMs,
        })
      }
    }
    /* Source 4: DurableExecutionStore openWorks (working / blocked / host-restarted). */
    const openDurableWorks =
      durableExecutionStore && typeof durableExecutionStore.listWorks === 'function'
        ? durableExecutionStore.listWorks({ includeEnded: false })
        : typeof amadeus.listDurableWorks === 'function'
          ? amadeus.listDurableWorks({ includeEnded: false })
          : []
    for (const w of openDurableWorks) {
      if (!w || !w.workId || seenDurableTaskIds.has(w.workId)) continue
      /* Auto-settle durable work belonging to an already-archived DSH session. */
      if (isArchivedSid(w.sessionId)) {
        if (durableExecutionStore && typeof durableExecutionStore.upsertWork === 'function') {
          try {
            durableExecutionStore.upsertWork({
              ...w,
              stage: 'cancelled',
              assignmentStatus: 'ended',
              humanHoldReason: null,
              lastReport: w.lastReport || '关联会话已归档，自动结案清理',
              updatedAt: nowMs,
            })
          } catch {}
        }
        continue
      }
      /* Exclude one-shot foreground chat turn failures (router-turn-* / router-fail-*) from background pulses. */
      if (isForegroundRouterWork(w)) {
        if (durableExecutionStore && typeof durableExecutionStore.upsertWork === 'function') {
          try {
            durableExecutionStore.upsertWork({
              ...w,
              stage: 'cancelled',
              assignmentStatus: 'ended',
              humanHoldReason: null,
              lastReport: w.lastReport || '前台单轮对话记录不参与后台连续性脉冲',
              updatedAt: nowMs,
            })
          } catch {}
        }
        continue
      }
      if (isQuietPausedWork(w)) continue
      const stage = String(w.stage || '')
      const assignSt = String(w.assignmentStatus || '')
      const updatedAt = Number(w.updatedAt || w.createdAt) || nowMs
      /* Auto-pause stale host-restarted durable works (> staleHostRestartedMs, default 2h) so Watchdog recovers cleanly. */
      if (assignSt === 'host-restarted' && nowMs - updatedAt > continuityCfg.staleHostRestartedMs) {
        if (durableExecutionStore && typeof durableExecutionStore.upsertWork === 'function') {
          try {
            durableExecutionStore.upsertWork({
              ...w,
              stage: 'waiting',
              assignmentStatus: 'ended',
              humanHoldReason: 'paused:host-restarted-stale',
              updatedAt: nowMs,
            })
          } catch {}
        }
        continue
      }
      if (stage === 'blocked' || stage === 'failed' || assignSt === 'host-restarted') {
        activeIncidents.push({
          incidentId: `durable:${w.workId}`,
          kind: assignSt === 'host-restarted' ? 'durable-host-restarted' : 'durable-work-blocked',
          taskId: w.workId,
          sessionId: w.sessionId || null,
          title: w.title || '持久化长程任务',
          blockReason: w.humanHoldReason || w.recoveryNote || w.lastError || w.lastReport || `持久化任务处于 ${stage}/${assignSt} 状态，需核对继续`,
          sinceAt: updatedAt,
        })
      } else if ((stage === 'working' || stage === 'queued' || stage === 'waiting') && nowMs - updatedAt >= continuityCfg.stallThresholdMs) {
        activeIncidents.push({
          incidentId: `durable-stall:${w.workId}`,
          kind: 'durable-work-stalled',
          taskId: w.workId,
          sessionId: w.sessionId || null,
          title: w.title || '持久化长程任务',
          blockReason: `持久化任务已超过 ${Math.round((nowMs - updatedAt) / 1000)}s 无新进展（${stage}）`,
          sinceAt: updatedAt,
        })
      }
    }
    if (includePaused) return activeIncidents
    return activeIncidents.filter((inc) => {
      const prev = continuityIncidentState.get(String(inc.incidentId || ''))
      if (!prev || !prev.paused) return true
      /* Re-surface only if the underlying incident has a genuinely newer interruption timestamp. */
      return (Number(inc.sinceAt) || 0) > (prev.lastPulseAt || 0)
    })
  }

  const evaluateExecutionContinuityPulse = (opts) => getCognitiveWakeCtrl().evaluateExecutionContinuityPulse(opts)

  /* Milestone 1: Register single backend operational Watchdog probes (zero frontend keepalive intervals). */
  const watchdogProbeDisposers = []
  if (typeof amadeus.registerWatchdogProbe === 'function') {
    watchdogProbeDisposers.push(
      amadeus.registerWatchdogProbe({
        probeId: 'execution-continuity-pulse',
        label: 'Execution Continuity Fact Pulse',
        cooldownMs: 10_000,
        check: () => {
          const openIncidents = collectOpenContinuityIncidents(Date.now())
          if (openIncidents.length > 0) {
            return {
              healthy: false,
              reason: `open-continuity-incidents:total=${openIncidents.length}|kinds=${[...new Set(openIncidents.map((x) => x.kind))].join(',')}`,
            }
          }
          return { healthy: true, detail: 'no-stalled-or-blocked-tasks' }
        },
        recover: async () => {
          const res = await evaluateExecutionContinuityPulse({ nowMs: Date.now() })
          return { ok: Boolean(res.ok), detail: `pulsed=${Boolean(res.pulsed)}|count=${res.pulseCount || 0}` }
        },
      }),
      amadeus.registerWatchdogProbe({
        probeId: 'native-router-liveness',
        label: 'Native Persistent Router',
        check: () => {
          const st = nativeRouter.getStatus()
          return st.status === 'disposed' ? { healthy: false, reason: 'router-disposed' } : { healthy: true, detail: `${st.status}|avail=${st.nativeRouterAvailable}` }
        },
      }),
      amadeus.registerWatchdogProbe({
        probeId: 'foreground-busy-lock',
        label: 'Foreground Busy & Playback Guard',
        cooldownMs: 3000,
        check: () => {
          const nowTs = Date.now()
          if (foregroundPlaybackActive && foregroundPlaybackUpdatedAt > 0 && nowTs - foregroundPlaybackUpdatedAt > stalePlaybackTimeoutMs) {
            return { healthy: false, reason: 'stale-playback-lock', staleMs: nowTs - foregroundPlaybackUpdatedAt }
          }
          if (perceptionMainBrainInFlight && perceptionMainBrainStartedAt > 0 && nowTs - perceptionMainBrainStartedAt > 45_000) {
            return { healthy: false, reason: 'stale-perception-main-brain', staleMs: nowTs - perceptionMainBrainStartedAt }
          }
          return { healthy: true, detail: 'idle-or-fresh' }
        },
        recover: () => {
          foregroundPlaybackActive = false
          foregroundPlaybackUpdatedAt = 0
          perceptionMainBrainInFlight = false
          perceptionMainBrainStartedAt = 0
          drainPendingVisualProactive()
          return { ok: true, detail: 'reset-stale-busy-locks-and-drained' }
        },
      }),
      amadeus.registerWatchdogProbe({
        probeId: 'sse-clients-health',
        label: 'SSE Event Pipeline Sockets',
        cooldownMs: 5000,
        check: () => {
          let dead = 0
          for (const c of sseClients) if (c.writableEnded || c.destroyed) dead += 1
          return dead > 0 ? { healthy: false, reason: `dead-sse-sockets:${dead}` } : { healthy: true, detail: `clients=${sseClients.size}|seq=${getLatestEventSeq()}` }
        },
        recover: () => {
          for (const c of [...sseClients]) if (c.writableEnded || c.destroyed) sseClients.delete(c)
          if (sseClients.size === 0) stopSseHeartbeat()
          return { ok: true, detail: `pruned-sse-clients:${sseClients.size}` }
        },
      }),
    )
    if (enableBackgroundLoops && typeof amadeus.startWatchdog === 'function') {
      amadeus.startWatchdog(watchdogIntervalMs)
    }
  }

  /* Milestone 1.4 + DS P1 #1/#4 + Task 1 GW Self-Driven Goal Discovery:
   * User busy or non-visible defer MUST return { status: 'deferred' } (NEVER falsely marked delivered!).
   * Completed/blocked work flows through GW.evaluateSelfDrivenGoal -> Router continuation + independent Language output. */
  let outboxDrainInFlight = false
  const stripNestedContinuationTitle = (rawTitle) =>
    String(rawTitle || '')
      .trim()
      .replace(/^(?:纠偏续接[:：]\s*)+/u, '')
      .trim()
  const stripInternalWorkspaceShellPrefix = (rawText) =>
    String(rawText || '')
      .replace(/^\[(?:GW\s*发言候选[^\]]*|GW\s*自驱下一步意图[^\]]*|持久汇报[^\]]*|执行连续性事实脉冲[^\]]*)\]\s*/gi, '')
      .trim()

  const deliverDurableOutboxItem = async (item) => {
    if (!item) return { status: 'deferred', reason: 'empty-item', retryAfterMs: 2500 }
    if (humanTurnPendingCount > 0 || activeControllers.size > 0) {
      return { status: 'deferred', reason: 'user-busy', retryAfterMs: 2500 }
    }
    /* Stage A Circuit-Breaker 1 & 2: Honest refusal when GW or Language is unavailable (ZERO bypass!). */
    const cb = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
    if (cb?.gwUnavailable || (typeof amadeus.workspace?.isDisposed === 'function' && amadeus.workspace.isDisposed())) {
      return { status: 'failed', reason: 'gw-unavailable' }
    }
    if (cb?.languageUnavailable) {
      return { status: 'failed', reason: 'language-unavailable' }
    }
    const cleanItemTitle = stripNestedContinuationTitle(item.title || '')
    const cleanItemSummary = stripInternalWorkspaceShellPrefix(item.summary || '有新的状态更新')
    if (item.dataPurpose === 'internal-record' || isInternalRecordText(item.summary) || isInternalRecordText(cleanItemSummary)) {
      return { status: 'delivered', absorbed: true }
    }
    const conciseSummary = `${cleanItemTitle ? `「${cleanItemTitle}」` : ''}${cleanItemSummary}`
    /* 1. Feed completion/block/signal as structured host event (provenance: tool|fact) into GW FIRST — NEVER forge {kind:'user'}. */
    if (typeof amadeus.publishSharedWorkspaceFact === 'function') {
      try {
        amadeus.publishSharedWorkspaceFact({
          originSessionId: item.sessionId || 'amadeus-durable-outbox',
          title: cleanItemTitle || '后台任务状态更新',
          summary: cleanItemSummary.slice(0, 260),
          classification: 'dsh-task-result',
        })
      } catch {}
    }
    let gwDecision = null
    if (typeof amadeus.evaluateSelfDrivenGoal === 'function') {
      try {
        gwDecision = await amadeus.evaluateSelfDrivenGoal({
          triggerKind: item.kind === 'worker-blocked' || item.kind === 'worker-failed' ? 'session-blocked' : 'session-completed',
          sourceId: cleanItemTitle || item.workId || 'durable-outbox',
          sessionId: item.sessionId || null,
          summary: conciseSummary,
          outcomeStatus: item.kind === 'worker-failed' ? 'failed' : item.kind === 'worker-blocked' ? 'blocked' : 'completed',
        })
      } catch {}
    }

    /* 2. If GW discovered a next-step Router directive, hand directive strictly inside GW <-> Router control domain (NEVER external channels). */
    let routerContinued = false
    if (gwDecision?.ok && gwDecision.routerDirective && nativeRouter.isAvailable()) {
      const directiveText = `内部工作空间自驱指引（intent=${gwDecision.routerDirective.intentId || 'active'}）：目标「${gwDecision.routerDirective.goal}」，请协调执行：${gwDecision.routerDirective.instruction}`
      const injectRes = await nativeRouter.inject(directiveText, { kind: 'amadeus-workspace', form: 'notice', provenance: 'inference' }).catch(() => ({ ok: false }))
      routerContinued = Boolean(injectRes?.ok)
    }

    /* 3. Separate Language speaking from heavy execution: deliver concise spoken update via independent Language/Speaker exit,
     * NEVER masquerading as {kind:'user'} and NEVER emitting '[GW 发言候选 · 持久汇报]' internal shell prefixes! */
    const spokenText = stripInternalWorkspaceShellPrefix(gwDecision?.languageCandidate?.summary || conciseSummary)
    if (gwDecision?.ok && gwDecision.action === 'continue-goal' && routerContinued) {
      return { status: 'delivered' }
    }
    if (item.workId && liveDeliveredTaskIds.has(item.workId)) {
      return { status: 'delivered', reason: 'already-handled-by-live-coordinator' }
    }
    if (humanTurnPendingCount > 0 || activeControllers.size > 0 || foregroundPlaybackActive) {
      return { status: 'deferred', reason: 'user-busy-before-speak', retryAfterMs: 2500 }
    }

    if (isDecoupledTalkerActive() && (!gwDecision || gwDecision.action === 'speak-to-user' || gwDecision.action === 'continue-and-speak')) {
      const talkerOut = await triggerGwSpotlightTalker({
        source: 'durable-outbox',
        title: cleanItemTitle || '后台任务进展',
        summary: spokenText,
        salience: { mode: 'prompted-target', score: 0.92 },
        highPriority: item.kind === 'human-decision' || item.kind === 'worker-failed',
        allowReplay: false,
        taskId: item.workId || null,
        sessionId: item.sessionId || null,
        status: item.kind === 'worker-failed' ? 'error' : 'completed',
      })
      if (talkerOut?.deferred) return { status: 'deferred', reason: talkerOut.reason || 'talker-deferred', retryAfterMs: 2500 }
      if (!talkerOut?.ok) return { status: 'failed', reason: talkerOut?.error || 'talker-outbox-failed' }
      return { status: 'delivered' }
    }
    if (nativeRouter.isAvailable() && (!gwDecision || gwDecision.action === 'speak-to-user' || gwDecision.action === 'continue-and-speak')) {
      submitBackgroundCandidateToWorkspace({
        candidateId: `outbox-${item.outboxId || Date.now()}`,
        originId: 'amadeus-durable-outbox',
        summary: spokenText,
        priority: 78,
        classification: 'shared-workspace-fact',
      })
      const outTurn = createUnifiedProactiveRouterTurn({
        prefix: 'outbox',
        source: 'durable-outbox',
        provenance: item.kind === 'notice' ? 'fact' : 'tool',
        title: cleanItemTitle || '后台任务进展',
        isUrgent: false,
        allowReplay: false,
        highPriority: item.kind === 'human-decision' || item.kind === 'worker-failed',
        taskId: item.workId || null,
        sessionId: item.sessionId || null,
        status: item.kind === 'worker-failed' ? 'error' : 'completed',
        semanticDecision: 'durable_outbox_delivery',
        semanticReason: item.kind,
        modelRouteUsed: 'independent-language-outbox',
      })
      const outRes = await runNonBlockingBackgroundTurn(
        outTurn,
        `后台任务状态更新（执行连续性）：${spokenText}。请用 1~2 句自然口语简洁告知用户，详细结果保留在工作区。`,
        spokenText,
      )
      if (outRes?.preempted || outRes?.deferred) {
        return { status: 'deferred', reason: outRes.preempted ? 'preempted-by-human' : 'deferred-human-busy', retryAfterMs: 2500 }
      }
      if (!outRes?.ok) {
        return { status: 'failed', reason: outRes?.error || 'background-turn-failed' }
      }
      if (!outRes.spokeAloud && outRes.decision === 'injected-to-workspace') {
        return { status: 'deferred', reason: 'inject-not-visible-to-user', retryAfterMs: 3000 }
      }
      return { status: 'delivered' }
    }
    const directRes = await emitProactiveSpokenMessage({
      source: 'durable-outbox',
      title: cleanItemTitle || '后台任务汇报',
      spokenText,
      taskId: item.workId || null,
      sessionId: item.sessionId || null,
      status: item.kind === 'worker-failed' ? 'error' : 'completed',
      semanticDecision: 'durable_outbox_delivery',
      semanticReason: item.kind,
      modelRouteUsed: 'durable-outbox-direct',
      allowReplay: false,
    })
    if (!directRes || directRes.blocked || directRes.ok === false) {
      return { status: 'failed', reason: directRes?.reason || 'proactive-blocked' }
    }
    if (directRes && directRes.delivered === false && directRes.deferred) {
      if (directRes.deliveryReason === 'verbose-structured-proactive-adapt') {
        return { status: 'delivered', reason: 'enqueued-adapted-deferred-speech' }
      }
      return { status: 'deferred', reason: directRes.reason || 'speaker-deferred', retryAfterMs: 2500 }
    }
    return { status: 'delivered' }
  }
  const reconcileDurableWorkOnBoot = async (opts = {}) => {
    if (typeof amadeus.reconcileDurableWorkOnBoot !== 'function') {
      return { reconciledCount: 0, orderProcessed: [], completedOnBoot: [], recoveredRunning: [], preservedOnHold: [], reattachedWatchIds: [], archivedCleaned: [], staleCleaned: [], unknownOutboxReconciled: null }
    }
    const archivedIds = typeof amadeus.listArchivedDshSessionIds === 'function' ? amadeus.listArchivedDshSessionIds() : []
    const liveSids = typeof amadeus.listDshSessions === 'function' ? (await amadeus.listDshSessions({ limit: 400 }).catch(() => [])).map((s) => s?.sessionId).filter(Boolean) : undefined
    const liveCmts = typeof amadeus.workspace?.listAdoptedCommitments === 'function' ? [...new Set(amadeus.workspace.listAdoptedCommitments().filter((c) => c && c.status !== 'completed' && c.status !== 'cancelled').flatMap((c) => [c.commitmentId, c.commitmentId?.startsWith('cmt:') ? c.commitmentId.slice(4) : null, c.boundSessionId].filter(Boolean)))] : []
    const res = await amadeus.reconcileDurableWorkOnBoot({
      ...(typeof amadeus.probeSessionLive === 'function' ? { probeSession: (sid) => amadeus.probeSessionLive(sid) } : {}),
      ...(typeof amadeus.attachSessionRealtimeWatch === 'function' ? { attachRealtimeWatch: (sid) => amadeus.attachSessionRealtimeWatch(sid) } : {}),
      archivedSessionIds: archivedIds,
      ...(Array.isArray(liveSids) && liveSids.length > 0 ? { activeSessionIds: liveSids } : {}),
      activeCommitmentIds: liveCmts,
      staleHostRestartedMs: continuityCfg.staleHostRestartedMs,
      ...opts,
    })
    /* G3 (IR-3): Reconcile persisted 'unknown' side-effect outbox items on boot BEFORE any replay! */
    let unknownOutboxReconciled = null
    if (typeof amadeus.reconcileUnknownOutboxOnBoot === 'function') {
      try {
        const ledgerEntries = typeof chatLedger?.list === 'function' ? chatLedger.list(40) : []
        unknownOutboxReconciled = await amadeus.reconcileUnknownOutboxOnBoot((item) => {
          const alreadyInLive = Boolean(item.workId && liveDeliveredTaskIds.has(item.workId))
          const alreadyInLedger = ledgerEntries.some(
            (m) => m && m.role === 'assistant' && item.workId && Array.isArray(m.taskIds) && m.taskIds.includes(item.workId),
          )
          if (alreadyInLive || alreadyInLedger) {
            return { resolution: 'already-delivered', note: 'confirmed-in-local-ledger' }
          }
          return { resolution: 'still-unknown', note: 'requires-target-confirmation-no-blind-replay' }
        })
      } catch {}
    }
    broadcastEvent('state', buildSanitizedState())
    return { ...res, unknownOutboxReconciled }
  }
  const drainDurableOutbox = async (nowMs) => {
    if (outboxDrainInFlight || humanTurnPendingCount > 0 || activeControllers.size > 0) {
      const pendingCnt = durableExecutionStore ? durableExecutionStore.listOutbox({ status: 'pending' }).length : 0
      return { attempted: 0, delivered: 0, failed: 0, deferred: pendingCnt, deadLettered: 0, busyLocked: true }
    }
    if (typeof amadeus.drainDurableOutbox !== 'function') {
      return { attempted: 0, delivered: 0, failed: 0, deferred: 0, deadLettered: 0 }
    }
    outboxDrainInFlight = true
    try {
      const res = await amadeus.drainDurableOutbox((item) => deliverDurableOutboxItem(item), nowMs)
      if (res.delivered > 0 || (res.deadLettered || 0) > 0) broadcastEvent('state', buildSanitizedState())
      return res
    } finally {
      outboxDrainInFlight = false
    }
  }
  if (typeof amadeus.registerWatchdogProbe === 'function' && durableExecutionStore) {
    if (typeof amadeus.getPersistenceHealth === 'function') {
      watchdogProbeDisposers.push(
        amadeus.registerWatchdogProbe({
          probeId: 'persistence-health',
          label: 'Durable Persistence Snapshot Health',
          cooldownMs: 10000,
          check: () => {
            const h = amadeus.getPersistenceHealth()
            if (!h || !h.anyCorruptLocked) {
              return { healthy: true, detail: h?.anyRecoveredFromBak ? 'auto-recovered-from-bak' : 'ok' }
            }
            const lockedParts = []
            if (h.durableExecution?.corruptLocked) lockedParts.push(`durable=${h.durableExecution.corruptBackupPath || 'corrupt'}`)
            if (h.sessionBindings?.corruptLocked) lockedParts.push(`bindings=${h.sessionBindings.corruptBackupPath || 'corrupt'}`)
            return { healthy: false, reason: `corrupt-write-locked:${lockedParts.join(',')}` }
          },
        }),
      )
    }
    watchdogProbeDisposers.push(
      amadeus.registerWatchdogProbe({
        probeId: 'durable-outbox-delivery',
        label: 'Durable Execution Outbox',
        cooldownMs: 3000,
        check: () => {
          const pending = durableExecutionStore.listOutbox({ status: 'pending' })
          const nowTs = Date.now()
          /* G3: 5000ms stall grace when background outboxScheduler is active so Watchdog NEVER races normal deliveries! */
          const schedInFlight = Boolean(outboxScheduler?.getMetrics?.()?.inFlight)
          const stallGraceMs = enableBackgroundLoops ? 5000 : 0
          const stalledDue = pending.filter((x) => x.nextRetryAt + stallGraceMs <= nowTs)
          return !schedInFlight && stalledDue.length > 0
            ? { healthy: false, reason: `pending-stalled-outbox:${stalledDue.length}` }
            : { healthy: true, detail: `pending=${pending.length}` }
        },
        recover: async () => {
          /* DS P1 #4: NEVER report ok:true/recovered unless real delivery progress occurred (delivered > 0);
           * lock-held or user-busy deferred ticks return deferred:true so Watchdog keeps 'degraded' and NEVER burns recovery quota! */
          if (outboxDrainInFlight || humanTurnPendingCount > 0 || activeControllers.size > 0) {
            return { ok: false, deferred: true, detail: 'deferred:busy-or-human-active' }
          }
          const out = await drainDurableOutbox()
          if (out.delivered > 0) {
            return { ok: true, detail: `delivered=${out.delivered}|failed=${out.failed}|deferred=${out.deferred}` }
          }
          if (out.failed === 0 && (out.deferred > 0 || out.attempted === 0 || out.busyLocked)) {
            return { ok: false, deferred: true, noProgress: true, detail: `deferred:no-delivery-progress|deferred=${out.deferred}|attempted=${out.attempted}` }
          }
          return { ok: false, detail: `failed=${out.failed}|delivered=${out.delivered}|deferred=${out.deferred}` }
        },
      }),
    )
  }
  const outboxScheduler =
    durableExecutionStore
      ? createOutboxDeliveryScheduler({
          store: durableExecutionStore,
          drainFn: (ts) => drainDurableOutbox(ts),
          isBusy: () => outboxDrainInFlight || humanTurnPendingCount > 0 || activeControllers.size > 0 || foregroundPlaybackActive,
          autoSubscribe: Boolean(enableBackgroundLoops),
          enqueueDebounceMs: Math.max(700, (Number(proactiveAggregateWindowMs) || 250) + 500),
        })
      : null
  let bootDurableReconcileTimer = null
  if (enableBackgroundLoops && durableExecutionStore) {
    bootDurableReconcileTimer = setTimeout(() => {
      bootDurableReconcileTimer = null
      void reconcileDurableWorkOnBoot()
        .then(() => (outboxScheduler ? outboxScheduler.notifyBootReconciled() : drainDurableOutbox()))
        .catch(() => {})
      /* G4 (IR-4): Non-blocking initial Wife MCP capability probe so /api/state curatedMcpStatus reflects real connectivity! */
      if (typeof amadeus.getCuratedMcpStatus === 'function') {
        void amadeus.getCuratedMcpStatus(true).catch(() => {})
      }
    }, 1500)
    if (typeof bootDurableReconcileTimer.unref === 'function') bootDurableReconcileTimer.unref()
  }

  const parseSynthesizedUserModelJson = (rawText) => {
    const cleaned = String(rawText || '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```\s*$/i, '')
      .trim()
    if (!cleaned) return { items: [], parseMode: 'empty' }
    /* 1. Direct parse or outermost object/array slice */
    const candidates = [cleaned]
    const objMatch = /\{[\s\S]*\}/.exec(cleaned)
    if (objMatch) candidates.push(objMatch[0])
    const arrMatch = /\[[\s\S]*\]/.exec(cleaned)
    if (arrMatch) candidates.push(arrMatch[0])
    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c)
        if (Array.isArray(parsed)) return { items: parsed, parseMode: 'array' }
        if (parsed && Array.isArray(parsed.userModel)) return { items: parsed.userModel, parseMode: 'object' }
        if (parsed && Array.isArray(parsed.facts)) return { items: parsed.facts, parseMode: 'facts' }
      } catch {
        /* try next candidate */
      }
    }
    /* 2. Partial JSON recovery if output was truncated right near the end */
    const recovered = []
    const itemRe = /\{[^{}]*"key"\s*:\s*"[^"]+"[^{}]*"value"\s*:\s*"[^"]+"[^{}]*\}/g
    let im
    while ((im = itemRe.exec(cleaned)) !== null) {
      try {
        recovered.push(JSON.parse(im[0]))
      } catch {}
    }
    return { items: recovered, parseMode: recovered.length > 0 ? 'recovered-objects' : 'parse-failed' }
  }

  const synthesizeDeepKnowledgeWithLlm = async ({ focusTopic, evidenceCorpus }) => {
    const sys = [
      '你是 Amadeus 的深度认知画像提炼器（R-3/R-6 诚实边界）。',
      '请严格依据下方真实读取到的用户工作区文档与历史会话正文，提炼 6~10 条高价值、互不重复的用户画像与活跃项目事实。',
      '只输出严格单行或紧凑 JSON（禁止 Markdown 代码块、禁止多余解释）：',
      '{"userModel":[{"category":"identity|preference|habit|environment|goal|project","key":"简短英文slug","value":"不超过80字的客观中文事实","provenance":"fact|inference","confidence":0.9,"sourceRefs":["原样引用上方ptr如 README.md:L1-L12 或 session:xxx#msg:n"]}]}',
      '铁律：每条必须至少给出 1 个上方真实存在的 sourceRefs 数组项；绝不编造未出现的信息；绝不输出任何密码、密钥、Token 或个人隐私凭据。',
    ].join('\n')
    const userPrompt = `调研重点：${focusTopic}\n\n真实只读证据材料：\n${String(evidenceCorpus || '').slice(0, 9500)}`
    const ctrl = new AbortController()
    const tm = setTimeout(() => ctrl.abort('deep-synth-timeout'), 35000)
    try {
      const out = await runBoundedModelText({
        system: sys,
        userText: userPrompt,
        maxTokens: 2048,
        llmCfg: lastLlmConfig,
        signal: ctrl.signal,
      })
      if (out.ok && out.text) {
        const parsed = parseSynthesizedUserModelJson(out.text)
        return {
          userModel: parsed.items,
          meta: {
            ok: true,
            route: out.route,
            rawLen: out.text.length,
            parseMode: parsed.parseMode,
            parsedCount: parsed.items.length,
          },
        }
      }
      return {
        userModel: [],
        meta: { ok: false, route: out.route || 'none', rawLen: (out.text || '').length, parseMode: 'no-output' },
      }
    } catch (err) {
      return {
        userModel: [],
        meta: { ok: false, error: err instanceof Error ? err.message : String(err), parseMode: 'exception' },
      }
    } finally {
      clearTimeout(tm)
    }
  }

  const proactiveExplorer = createProactiveExplorer({
    knowledgeIndex,
    amadeus,
    synthesizeWithLlm: synthesizeDeepKnowledgeWithLlm,
    isBusy: () => activeControllers.size > 0,
    getAllowedWorkspaceIds: () => persistedSettings.allowedWorkspaceIds || [],
  })

  const wakeCognitiveEngineOnEvent = (payload) => getCognitiveWakeCtrl().wakeCognitiveEngineOnEvent(payload)

  const storedWorkStore = createStoredWorkFileStore(resolveStoredWorkPath(storedWorkPath))
  const asyncReactEngine =
    typeof amadeus.createAsyncReactEngine === 'function'
      ? amadeus.createAsyncReactEngine({
          store: storedWorkStore,
          backoffBaseMs: reactBackoffBaseMs,
          watchdogIntervalMs: enableBackgroundLoops ? reactWatchdogIntervalMs : 0,
          dispatchStep: async (goal, step) => {
            if (step.kind === 'query-knowledge') {
              const res = knowledgeIndex.queryKnowledge({
                query: step.prompt || goal.objective,
                workspaceId: step.targetWorkspaceId || goal.workspaceId,
                limit: 8,
              })
              const summary =
                res.hits.length > 0
                  ? res.hits.map((h) => `[${h.kind}|${h.pointer}] ${h.title}: ${h.summary.slice(0, 120)}`).join('；')
                  : '知识索引暂未命中相关条目'
              return { ok: true, async: false, summary, evidence: res.hits.map((h) => h.pointer) }
            }
            if (step.kind === 'explore-workspace' || step.kind === 'deep-explore') {
              const exp = await proactiveExplorer.exploreOnce({
                force: true,
                deep: step.kind === 'deep-explore',
                workspaceIds: step.targetWorkspaceId ? [step.targetWorkspaceId] : goal.workspaceId ? [goal.workspaceId] : null,
                focusTopic: step.prompt || goal.objective,
              })
              return {
                ok: true,
                async: false,
                summary: `已完成${step.kind === 'deep-explore' ? '深度' : '只读'}探究：扫描工作区 ${exp.workspacesExplored || 0} 个、历史会话 ${exp.sessionsExplored || 0} 个、提炼用户画像 ${exp.userFactsSynthesized || 0} 条（当前共 ${exp.indexStats?.userModel || 0} 条画像事实）。`,
              }
            }
            if (step.kind === 'read-session' && step.targetSessionId && typeof amadeus.readDshSessionTail === 'function') {
              const tail = await amadeus.readDshSessionTail(step.targetSessionId, 8)
              if (!tail.ok) return { ok: false, error: tail.error || 'read-session-failed', transient: false }
              const last = [...(tail.messages || [])].reverse().find((m) => m.text && m.text.trim())
              return {
                ok: true,
                async: false,
                sessionId: step.targetSessionId,
                summary: last ? `${last.role}: ${redactSecretTokens(last.text).slice(0, 260)}` : '会话暂无输出',
              }
            }
            const completedPrior = goal.steps
              .filter((s) => s.index < step.index && s.status === 'completed' && s.resultSummary)
              .map((s) => `- 步骤#${s.index + 1}「${s.title}」产出：${s.resultSummary}`)
              .join('\n')
            const enrichedPrompt = completedPrior
              ? `总目标：${goal.objective}\n已完成前置步骤证据：\n${completedPrior}\n\n当前步骤（#${step.index + 1} ${step.title}）指令：\n${step.prompt}`
              : step.prompt

            /* #2 Intra-plan strong session reuse: reuse activeWorkerSessionId within same workspace unless explicitly isolated. */
            const targetWsId = step.targetWorkspaceId || goal.workspaceId || null
            const canReusePlanSession =
              goal.reusePolicy !== 'isolated' &&
              !step.isolateSession &&
              Boolean(goal.activeWorkerSessionId) &&
              (!targetWsId || !goal.workspaceId || targetWsId === goal.workspaceId)
            const effectiveReuseSessionId = step.targetSessionId || (canReusePlanSession ? goal.activeWorkerSessionId : null)

            if (typeof amadeus.dispatchDshTask === 'function') {
              const workspaces = listDshWorkspacesSafe()
              const targetWs = workspaces.find((w) => w.id === (step.targetWorkspaceId || goal.workspaceId))
              const dshModelsNow = await listDshModelsSafe()
              cachedDshModelsForRouter = dshModelsNow
              const routeDecision = !effectiveReuseSessionId
                ? subagentModelRouter.routeModel({
                    prompt: enrichedPrompt,
                    title: step.title,
                    complexityHint: step.complexityHint || '',
                  })
                : null
              const stepTitle = `[ReAct ${step.index + 1}/${goal.steps.length}] ${step.title}`.slice(0, 56)
              const stepAttempt = recordDispatchAttempt({
                action: 'react-step', title: stepTitle, workspaceId: targetWs?.id || goal.workspaceId || null,
                status: step.retryCount > 0 ? 'retrying' : 'dispatching', attempts: (step.retryCount || 0) + 1, error: null,
              })
              const wsPick = resolveAllowedWorkspace(targetWs?.id || step.targetWorkspaceId || goal.workspaceId || null)
              if (!wsPick.ok && Array.isArray(persistedSettings.allowedWorkspaceIds) && persistedSettings.allowedWorkspaceIds.length > 0 && !effectiveReuseSessionId) {
                return { ok: false, error: wsPick.reason, transient: false }
              }
              const fencedWs = wsPick.workspace || targetWs
              const dRes = await amadeus.dispatchDshTask({
                ...(effectiveReuseSessionId ? { sessionId: effectiveReuseSessionId } : {}),
                ...(fencedWs?.id ? { workspaceId: fencedWs.id } : step.targetWorkspaceId || goal.workspaceId ? { workspaceId: step.targetWorkspaceId || goal.workspaceId } : {}),
                ...(Array.isArray(persistedSettings.allowedWorkspaceIds) && persistedSettings.allowedWorkspaceIds.length > 0 ? { allowedWorkspaceIds: persistedSettings.allowedWorkspaceIds } : {}),
                ...(fencedWs?.path ? { cwd: fencedWs.path } : {}),
                ...(routeDecision?.ok && routeDecision.routedModel ? { provider: routeDecision.routedModel.provider, model: routeDecision.routedModel.model } : {}),
                mode: 'queue',
                title: stepTitle,
                prompt: enrichedPrompt,
              })
              recordDispatchAttempt({
                ...stepAttempt,
                status: dRes?.ok && dRes.value ? 'running' : 'failed',
                sessionId: dRes?.value?.sessionId ?? null,
                taskId: dRes?.value?.taskId ?? null,
                error: dRes?.ok ? null : (dRes?.message || dRes?.code || 'dispatch-failed'),
              })
              if (dRes?.ok && dRes.value) {
                if (!effectiveReuseSessionId && dRes.value.sessionId) {
                  if (routeDecision?.ok && routeDecision.routedModel && typeof amadeus.configureDshSession === 'function') {
                    await amadeus.configureDshSession({
                      sessionId: dRes.value.sessionId,
                      provider: routeDecision.routedModel.provider,
                      model: routeDecision.routedModel.model,
                      isReusedSession: false,
                    }).catch(() => {})
                  }
                  if (step?.ephemeral === true) {
                    ephemeralSessionRegistry.registerEphemeral({
                      sessionId: dRes.value.sessionId,
                      taskId: dRes.value.taskId,
                      goalId: goal.goalId,
                      title: goal.title || step.title,
                      workspaceId: targetWs?.id || goal.workspaceId || null,
                      routedModel: routeDecision?.routedModel || null,
                      routingReason: routeDecision?.routingReason || 'react-ephemeral-worker',
                      complexity: routeDecision?.complexity || 'standard',
                      poolSource: routeDecision?.poolSource || 'dsh-native',
                      rejectedRequestedModel: routeDecision?.rejectedRequestedModel || null,
                    })
                  }
                }
                return {
                  ok: true,
                  async: true,
                  taskId: dRes.value.taskId,
                  sessionId: dRes.value.sessionId,
                  ...(routeDecision?.routedModel ? { routedModel: routeDecision.routedModel, routingReason: routeDecision.routingReason } : {}),
                  ...(effectiveReuseSessionId
                    ? { reuseReason: step.targetSessionId ? 'step-target-session' : 'intra-plan-worker-session' }
                    : { ephemeral: true }),
                }
              }
              return {
                ok: false,
                error: dRes?.message || dRes?.code || 'dispatch-failed',
                transient: dRes?.code === 'transient-error',
              }
            }
            if (effectiveReuseSessionId && typeof amadeus.steerDshTask === 'function') {
              ephemeralSessionRegistry.touchActivity(effectiveReuseSessionId)
              const steerRes = await runTrackedDispatch(
                'react:steerDshTask',
                { action: 'react-steer', sessionId: effectiveReuseSessionId, title: step.title },
                () => amadeus.steerDshTask({ sessionId: effectiveReuseSessionId, text: enrichedPrompt }),
              )
              if (steerRes?.ok && steerRes.value) {
                return {
                  ok: true,
                  async: true,
                  taskId: steerRes.value.taskId,
                  sessionId: steerRes.value.sessionId,
                  reuseReason: step.targetSessionId ? 'step-target-session' : 'intra-plan-worker-session',
                }
              }
              return {
                ok: false,
                error: steerRes?.message || steerRes?.code || 'steer-failed',
                transient: steerRes?.code === 'transient-error',
              }
            }
            return { ok: false, error: 'dsh-work-bridge unavailable', transient: false }
          },
          probeWorker: async (goal, step) => {
            const tasks = listDshTasksSafe()
            const matched = tasks.find(
              (t) => (step.boundTaskId && t.taskId === step.boundTaskId) || (step.targetSessionId && t.sessionId === step.targetSessionId),
            )
            if (matched) {
              if (matched.status === 'completed') return { status: 'completed', summary: matched.summary || '已完成' }
              if (matched.status === 'error') return { status: 'failed', error: matched.error || 'task-error' }
              if (matched.status === 'running' || matched.status === 'queued') return { status: 'running' }
            }
            if (step.targetSessionId && typeof amadeus.probeSessionLive === 'function') {
              const p = await amadeus.probeSessionLive(step.targetSessionId, 6).catch(() => null)
              if (p && p.ok) {
                if (p.running) return { status: 'running' }
                if (p.lastAssistantText) return { status: 'completed', summary: redactSecretTokens(p.lastAssistantText).slice(0, 320) }
              }
            }
            return { status: 'unknown' }
          },
          planNext: async ({ goal, completedStep, observation }) => {
            const nextPending = goal.steps.find((s) => s.index > goal.currentStepIndex && s.status === 'pending')
            const completedSummaries = goal.steps
              .filter((s) => s.status === 'completed')
              .map((s) => `#${s.index + 1} ${s.title}: ${s.resultSummary || 'ok'}`)
              .join('\n')
            const sys = [
              '你是 Amadeus 多步 Async ReAct 认知编排器。根据总目标、已完成步骤的真实证据与剩余待执行步骤，决定下一步行动。',
              '只输出严格 JSON（禁止 Markdown）：',
              '{"decision":"continue-next-step"|"add-step"|"retry-step"|"complete"|"ask-human"|"fail","reason":"简短原因","nextPromptOverride":"可选：结合上步真实产出细化下一步指令","finalSummary":"仅当 complete 时汇总全部真实成果","question":"仅当 ask-human 时给出一个具体问题","error":"仅当 fail 时给出失败原因","step":{"title":"...","kind":"worker-session|verify|read-session|query-knowledge","prompt":"..."}}',
              '准则：若仍有未执行的后续步骤（如执行或验证），优先 continue-next-step 并在 nextPromptOverride 中带入前步事实；若全部步骤均已完成且有明确证据，返回 complete。',
            ].join('\n')
            const kbCtx = knowledgeIndex.formatKnowledgeContextForPrompt({
              query: goal.objective,
              workspaceId: goal.workspaceId,
              limit: 4,
            })
            const userPrompt = JSON.stringify({
              objective: goal.objective,
              completedStep: completedStep ? { index: completedStep.index, title: completedStep.title, status: completedStep.status, resultSummary: completedStep.resultSummary, error: completedStep.error } : null,
              completedSummaries,
              nextPlannedStep: nextPending ? { index: nextPending.index, title: nextPending.title, kind: nextPending.kind, prompt: nextPending.prompt } : null,
              remainingStepsCount: goal.steps.filter((s) => s.index > goal.currentStepIndex && s.status === 'pending').length,
              observation,
              knowledgeContext: kbCtx.slice(0, 600),
            })
            const ctrl = new AbortController()
            const tm = setTimeout(() => ctrl.abort('react-plan-timeout'), 6000)
            try {
              const out = await runBoundedModelText({
                system: sys,
                userText: userPrompt,
                maxTokens: 320,
                llmCfg: lastLlmConfig,
                signal: ctrl.signal,
              })
              if (out.ok && out.text) {
                const m = /\{[\s\S]*\}/.exec(out.text)
                if (m) {
                  const parsed = JSON.parse(m[0])
                  if (parsed.decision === 'continue-next-step' && nextPending) {
                    return {
                      decision: 'continue-next-step',
                      ...(typeof parsed.nextPromptOverride === 'string' && parsed.nextPromptOverride.trim()
                        ? { nextPromptOverride: parsed.nextPromptOverride.trim().slice(0, 1800) }
                        : {}),
                      reason: String(parsed.reason || 'llm-continue-next-step').slice(0, 140),
                    }
                  }
                  if (parsed.decision === 'add-step' && parsed.step && typeof parsed.step.prompt === 'string') {
                    return {
                      decision: 'add-step',
                      step: {
                        title: String(parsed.step.title || '增补核验步骤').slice(0, 120),
                        kind: ['worker-session', 'read-session', 'query-knowledge', 'explore-workspace', 'verify', 'synthesize'].includes(parsed.step.kind)
                          ? parsed.step.kind
                          : 'verify',
                        prompt: parsed.step.prompt.slice(0, 1800),
                      },
                      reason: String(parsed.reason || 'llm-add-step').slice(0, 140),
                    }
                  }
                  if (parsed.decision === 'ask-human' && typeof parsed.question === 'string' && parsed.question.trim()) {
                    return {
                      decision: 'ask-human',
                      question: parsed.question.trim().slice(0, 320),
                      reason: String(parsed.reason || 'llm-needs-human').slice(0, 140),
                    }
                  }
                  if (parsed.decision === 'fail' && typeof parsed.error === 'string' && parsed.error.trim()) {
                    return {
                      decision: 'fail',
                      error: parsed.error.trim().slice(0, 320),
                      reason: String(parsed.reason || 'llm-fail').slice(0, 140),
                    }
                  }
                  if (parsed.decision === 'complete' && !nextPending) {
                    return {
                      decision: 'complete',
                      finalSummary: String(parsed.finalSummary || completedSummaries || '全部步骤已完成').slice(0, 700),
                      reason: String(parsed.reason || 'llm-complete').slice(0, 140),
                    }
                  }
                }
              }
            } catch {
              /* fall through to deterministic next-step progression */
            } finally {
              clearTimeout(tm)
            }

            if (nextPending) {
              return { decision: 'continue-next-step', reason: 'deterministic-advance-next-step' }
            }
            return {
              decision: 'complete',
              finalSummary:
                completedSummaries ||
                `多步目标「${goal.title}」已执行完毕。`,
              reason: 'all-steps-completed',
            }
          },
          onGoalUpdate: (goal, ev) => {
            broadcastEvent('react_goal_update', { goal, event: ev, recordedAt: Date.now() })
            if (typeof amadeus.publishSharedWorkspaceFact === 'function') {
              amadeus.publishSharedWorkspaceFact({
                originSessionId: `react:${goal.goalId}`,
                title: `多步目标:${goal.title}`,
                summary: `[${goal.status}|pref=${goal.reportingPreference || 'default'}] ${ev.kind} (step ${Math.min(goal.currentStepIndex + 1, goal.steps.length)}/${goal.steps.length}) ${ev.step?.resultSummary || goal.finalSummary || ''}`.slice(0, 260),
                classification: 'dsh-activity-progress',
              })
            }
            /* HF-1: Retain Amadeus-spawned worker sessions active on completion (idle grace >= 30m); only archive immediately if explicitly marked archiveAfterIdleMs === 0. */
            if (ev.kind === 'completed' && goal.status === 'completed') {
              const candidateSids = new Set()
              if (goal.activeWorkerSessionId) candidateSids.add(goal.activeWorkerSessionId)
              for (const st of goal.steps || []) if (st?.targetSessionId) candidateSids.add(st.targetSessionId)
              for (const sid of candidateSids) {
                if (!ephemeralSessionRegistry.isEphemeral(sid)) continue
                const rec = ephemeralSessionRegistry.markCompleted(sid, { conclusionWritten: true })
                if (rec && rec.archiveAfterIdleMs === 0) void maybeAutoArchiveEphemeralSession({ sessionId: sid, conclusionWritten: true, reason: `async-react-goal-completed:${goal.goalId}` }).catch(() => {})
              }
            }
            /* Unified Event-Driven Cognitive Loop: wake cognitive evaluator on intermediate & terminal milestones (ZERO hardcoded onComplete-only gate!). */
            if (['step-started', 'step-completed', 'completed', 'failed', 'needs-human', 'restart-recovery'].includes(ev.kind)) {
              void wakeCognitiveEngineOnEvent({ goal, event: ev }).catch(() => {})
            }
            broadcastEvent('state', buildSanitizedState())
          },
        })
      : null

  /* M1.5-R6: Unified Continuous Proactive Vision/Screen Sensing Evaluator (AHI Sensing -> Global Workspace -> Semantic Proactive). */
  /* Phase A-1.1 Unified Visual Pipeline Wrapper:
   * Delegates 100% of VLM observation to the single visualWatchObserver (max 1 VLM call per frame, NEVER 2x),
   * preserves sensory:stream-controller private buffer, knowledgeIndex summary, and proactiveSensory API compatibility. */
  const evaluateVisualFrameProactively = async ({
    channel = 'screen',
    imageDataUrl,
    fastImageDataUrl = null,
    blockGrid = null,
    width = 1280,
    height = 720,
    screenHash = null,
    correlationId = null,
    forceAnalyze = false,
    skipSlowDescribe = false,
    syncAwaitPerception = true,
  } = {}) => {
    const ch = channel === 'video' ? 'video' : 'screen'
    const streamName = ch === 'video' ? 'camera' : 'screen'
    const st = visualProactiveState[ch]
    const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
    const now = Date.now()
    const rawStr = typeof imageDataUrl === 'string' ? imageDataUrl : ''
    const computedHash =
      typeof screenHash === 'string' && screenHash.trim()
        ? screenHash.trim()
        : rawStr
          ? createHash('sha256').update(rawStr).digest('hex').slice(0, 24)
          : `${ch}-${now}`
    const currSample = sampleBytesSignature(rawStr)
    const hadPrev = st.lastHash !== null
    const exactDuplicate = hadPrev && computedHash === st.lastHash
    const changeScore = exactDuplicate ? 0 : computeVisualChangeScore(st.lastSample, currSample)
    const visionBudget = {
      channel: ch,
      configuredMaxImages: Math.max(1, Math.min(200, Number(persistedSettings.contextMaxImages) || 10)),
      unlimitedImages: Boolean(persistedSettings.contextImagesUnlimited),
      bufferedFrames: ch === 'screen' ? screenFrameBuffer.length : cameraFrameBuffer.length,
      perCallImageCap: 1,
    }
    const pushSensory = (hint, confidence, salience, corr) => {
      const fn = sensory ? (ch === 'screen' ? sensory.pushScreenFrame : sensory.pushVideoFrame) : null
      return typeof fn === 'function'
        ? fn({ width, height, screenHash: computedHash, rawImageBase64: rawStr, descriptionHint: hint, confidence, salience, correlationId: corr })
        : { ok: true }
    }

    const activeWatches = visualStreamNode.listActiveWatches(streamName)
    const effectiveIdleCooldownMs =
      proactiveVisionCooldownMs !== 8000
        ? Math.max(0, Number(proactiveVisionCooldownMs) || 0)
        : Math.max(3000, Number(persistedSettings.visionIdlePatrolIntervalMs) || 12000)
    const withinCooldown = hadPrev && !forceAnalyze && activeWatches.length === 0 && now - st.lastVisionAt < effectiveIdleCooldownMs
    const skipExactDup = exactDuplicate && activeWatches.length === 0 && !forceAnalyze
    if (skipExactDup || withinCooldown || skipSlowDescribe) {
      const sensoryRes = pushSensory(st.lastSummary || (ch === 'screen' ? '桌面画面无显著变化' : '摄像头画面无显著变化'), 0.78, 0.1, correlationId || `${ch}-idle-${now}`)
      return {
        ok: true,
        sensoryRes,
        proactiveSensory: {
          channel: ch,
          frameHash: computedHash,
          changeDetected: false,
          changeScore,
          visionCalled: false,
          skippedReason: exactDuplicate ? 'duplicate-frame' : withinCooldown ? 'vision-cooldown' : 'deferred-live-frame',
          decision: 'absorb-silently',
          spokeAloud: false,
          rawBytesContainedInWorkspace: false,
          visionBudget,
        },
      }
    }

    const prevSummary = st.lastSummary || ''
    const obsRes = await visualWatchObserver.observeFrame({
      stream: streamName,
      rawImageBase64: rawStr,
      fastImageBase64: fastImageDataUrl || rawStr,
      blockGrid: Array.isArray(blockGrid) ? blockGrid : null,
      width,
      height,
      observedAt: now,
      forceEvaluate: Boolean(forceAnalyze || !hadPrev || (activeWatches.length === 0 && computedHash !== st.lastHash)),
    })

    if (!obsRes || !obsRes.evaluated) {
      const sensoryRes = pushSensory(st.lastSummary || '画面静默巡视中', 0.78, 0.1, correlationId || `${ch}-patrol-${now}`)
      return {
        ok: true,
        sensoryRes,
        proactiveSensory: {
          channel: ch,
          frameHash: computedHash,
          changeDetected: false,
          changeScore: obsRes?.changeScore ?? changeScore,
          visionCalled: false,
          skippedReason: obsRes?.queuedAsLatest ? 'single-inflight-queued' : 'below-threshold',
          decision: 'absorb-silently',
          spokeAloud: false,
          rawBytesContainedInWorkspace: false,
          visionBudget,
        },
      }
    }

    const descriptionHint = obsRes.stateSummary || `已捕获 ${width}x${height} 实时${ch === 'screen' ? '桌面' : '摄像头'}画面`
    const confidence = typeof obsRes.confidence === 'number' ? obsRes.confidence : 0.85
    const visionModelUsed = obsRes.visionModelUsed || 'visual-watch-vlm'
    st.lastHash = computedHash
    st.lastSample = currSample
    st.lastVisionAt = now
    if (obsRes.stateSummary) {
      st.lastSummary = obsRes.stateSummary
      if (ch === 'screen') lastScreenSummary = obsRes.stateSummary
      lastScreenObservedHash = ch === 'screen' ? computedHash : lastScreenObservedHash
    }

    const sensoryRes = pushSensory(descriptionHint, confidence, !hadPrev ? 0.52 : Math.max(0.75, Math.min(0.95, 0.72 + changeScore * 0.25)), correlationId || `${ch}-${now}`)
    if (obsRes.stateSummary) {
      knowledgeIndex.recordVisualObservation({
        observationId: sensoryRes?.observationId || `vis-${ch}-${now}`,
        channel: ch,
        summary: obsRes.stateSummary,
        confidence,
      })
    }

    let semEval = { decision: 'absorb-silently', reason: 'single-observer-silence', spokeAloud: false, spokenText: '', modelRouteUsed: visionModelUsed }
    if (obsRes.perceptionEvent) {
      semEval = {
        decision: 'routed-to-cognition',
        reason: obsRes.perceptionEvent.stateDigest || 'perception-workspace-event',
        spokeAloud: false,
        spokenText: '',
        modelRouteUsed: 'unified-cognitive-main-brain',
      }
      if (syncAwaitPerception) {
        /* Explicit sync single-frame HTTP callers (e.g. R6-4 /api/sensory/screen/frame) await the unified main-brain result
         * while background capture timers never block VLM st.inFlight or frame acquisition. */
        const evId = obsRes.perceptionEvent.eventId
        const pendingP = pendingPerceptionPromises.get(evId)
        if (pendingP) {
          const gateOutcome = await pendingP.catch(() => null)
          const brainOut = gateOutcome?.outcome
          if (brainOut && typeof brainOut === 'object') {
            semEval = {
              decision: brainOut.decision || (brainOut.spokeAloud ? 'speak-now' : 'routed-to-cognition'),
              reason: brainOut.reason || semEval.reason,
              spokeAloud: Boolean(brainOut.spokeAloud),
              spokenText: String(brainOut.spokenText || ''),
              modelRouteUsed: 'unified-cognitive-main-brain',
            }
          }
        }
      }
    }

    const logEntry = {
      id: `vis-pro-${ch}-${now}`,
      channel: ch,
      frameHash: computedHash,
      changeDetected: hadPrev || Boolean(obsRes.stateSummary),
      isBaseline: !hadPrev,
      changeScore: obsRes.changeScore ?? changeScore,
      visionCalled: true,
      visionModelUsed,
      summary: descriptionHint,
      decision: semEval.decision,
      reason: semEval.reason,
      spokeAloud: Boolean(semEval.spokeAloud),
      spokenText: semEval.spokenText || '',
      modelRouteUsed: semEval.modelRouteUsed,
      rawBytesContainedInWorkspace: false,
      visionBudget,
      recordedAt: now,
    }
    sensoryProactiveLog.push(logEntry)
    if (sensoryProactiveLog.length > 50) sensoryProactiveLog.splice(0, sensoryProactiveLog.length - 50)
    broadcastEvent('sensory_proactive_decision', logEntry)

    return { ok: true, sensoryRes, summary: descriptionHint, confidence, visionModelUsed, proactiveSensory: logEntry }
  }

  /* R-5 Mechanical Guard: NEVER spawn a new ReAct plan or DSH Worker session to cancel/stop an existing plan or session! */
  const isCancelOrStopGoalIntent = (title = '', objective = '') => {
    const t = String(title || '').trim()
    const o = String(objective || '').trim()
    const combined = `${t} ${o}`.trim()
    if (!combined) return false
    const zhTitleStop =
      /^(?:终止|停止|取消|中止|打断|关掉|关闭|停掉|别再查|别查了)/.test(t) &&
      /(?:计划|任务|会话|运行|在跑|调研|核验|session|goal|plan)/i.test(combined)
    const zhDirectStop =
      /^(?:终止|停止|取消|中止|打断|停掉)(?:当前|全部|所有|刚才|那个|正在)?(?:在跑|运行中|进行中)?(?:任务|计划|会话)/.test(t) ||
      /(?:终止|停止|取消).{0,24}(?:计划|任务).{0,12}(?:并|且)?(?:停止|关闭|取消).{0,12}会话/.test(combined)
    const enDirectStop = /^(?:cancel|stop|abort|terminate)\s+(?:all\s+|current\s+|running\s+)?(?:plan|goal|task|session)s?\b/i.test(t)
    return zhTitleStop || zhDirectStop || enDirectStop
  }

  /* Direct R-5 Deterministic Control Primitive: cancels AsyncReAct goal(s) + directly cancels DSH session(s) with 0 new sessions created! */
  const cancelGoalAndSessions = ({ goalId = null, sessionId = null, cancelAll = false, reason = 'user-requested-stop' } = {}) => {
    const cancelledGoalIds = []
    const targetSessionIds = new Set()
    const receipts = []

    if (typeof sessionId === 'string' && sessionId.trim()) {
      targetSessionIds.add(sessionId.trim())
    }
    if (asyncReactEngine) {
      const allGoals = asyncReactEngine.listGoals()
      const targets = goalId
        ? allGoals.filter((g) => g.goalId === goalId)
        : cancelAll
          ? allGoals.filter((g) => !['completed', 'failed', 'cancelled'].includes(g.status))
          : !sessionId
            ? allGoals.filter((g) => !['completed', 'failed', 'cancelled'].includes(g.status)).slice(0, 1)
            : allGoals.filter(
                (g) =>
                  !['completed', 'failed', 'cancelled'].includes(g.status) &&
                  (g.activeWorkerSessionId === sessionId ||
                    (Array.isArray(g.linkedSessions) && g.linkedSessions.includes(sessionId))),
              )
      for (const g of targets) {
        const cancelled = asyncReactEngine.cancelGoal(g.goalId, reason)
        if (cancelled) {
          cancelledGoalIds.push(g.goalId)
          markTaskRead({ id: `goal:${g.goalId}`, goalId: g.goalId })
          if (g.activeWorkerSessionId) targetSessionIds.add(g.activeWorkerSessionId)
          for (const ls of Array.isArray(g.linkedSessions) ? g.linkedSessions : []) {
            if (ls) targetSessionIds.add(ls)
          }
          for (const st of Array.isArray(g.steps) ? g.steps : []) {
            if (st?.targetSessionId) targetSessionIds.add(st.targetSessionId)
            if (st?.boundTaskId && typeof amadeus.cancelDshTask === 'function') {
              const ct = amadeus.cancelDshTask(st.boundTaskId)
              if (Array.isArray(ct?.receipts)) receipts.push(...ct.receipts)
            }
          }
        }
      }
    }

    if (cancelAll || (!goalId && !sessionId)) {
      for (const t of listDshTasksSafe()) {
        if (t && (t.status === 'running' || t.status === 'queued')) {
          if (t.sessionId) targetSessionIds.add(t.sessionId)
          if (typeof amadeus.cancelDshTask === 'function') {
            const ct = amadeus.cancelDshTask(t.taskId)
            if (Array.isArray(ct?.receipts)) receipts.push(...ct.receipts)
          }
        }
      }
    }

    const cancelledSessionIds = []
    for (const sid of targetSessionIds) {
      if (typeof amadeus.cancelDshSession === 'function') {
        const scRes = amadeus.cancelDshSession(sid, reason)
        if (scRes?.ok) cancelledSessionIds.push(sid)
        if (Array.isArray(scRes?.receipts)) receipts.push(...scRes.receipts)
      }
    }

    if (receipts.length === 0) {
      const now = Date.now()
      const gen = amadeus.currentGeneration()
      receipts.push(
        { state: 'receive', reason, recordedAt: now, generation: gen },
        { state: 'control-applied', reason: 'no-active-session-or-goal-already-idle', recordedAt: now, generation: gen },
        { state: 'quiescent', reason: 'cancel-control-quiescent', recordedAt: now, generation: gen },
      )
    }

    broadcastEvent('state', buildSanitizedState())
    return {
      ok: true,
      action: 'cancel_goal_and_sessions',
      newSessionsCreated: 0,
      cancelledGoalIds,
      cancelledSessionIds,
      receipts,
      summary:
        cancelledGoalIds.length > 0 || cancelledSessionIds.length > 0
          ? `已通过机械控制原语直接停止（零新会话）：计划 ${cancelledGoalIds.length} 个（${cancelledGoalIds.join(', ') || '无'}），会话 ${cancelledSessionIds.length} 个（${cancelledSessionIds.join(', ') || '无'}），已排干静默。`
          : '已执行直连停止检查（零新会话）：当前已无正在运行的后台计划或会话。',
    }
  }

  const sweepZombieGoalsNow = async () => {
    if (!asyncReactEngine || typeof asyncReactEngine.sweepZombieGoals !== 'function') {
      return { ok: true, sweptCount: 0, sweptGoalIds: [] }
    }
    const activeSessionIds = new Set()
    try {
      const liveSessions = typeof amadeus.listDshSessions === 'function' ? await amadeus.listDshSessions() : []
      for (const s of Array.isArray(liveSessions) ? liveSessions : []) {
        if (s && s.running && s.sessionId) activeSessionIds.add(s.sessionId)
      }
    } catch {}
    for (const t of listDshTasksSafe()) {
      if (t && (t.status === 'running' || t.status === 'queued') && t.sessionId) {
        activeSessionIds.add(t.sessionId)
      }
    }
    const resSweep = asyncReactEngine.sweepZombieGoals(activeSessionIds)
    if (resSweep.sweptCount > 0) {
      broadcastEvent('state', buildSanitizedState())
    }
    return { ok: true, ...resSweep }
  }

  /* Run non-blocking startup zombie sweep so stale historical goals converge immediately on Desktop boot. */
  let bootSweepTimer = null
  if (enableBackgroundLoops && asyncReactEngine) {
    bootSweepTimer = setTimeout(() => {
      bootSweepTimer = null
      void sweepZombieGoalsNow().catch(() => {})
    }, 1800)
    if (typeof bootSweepTimer.unref === 'function') bootSweepTimer.unref()
  }
  /* Spec 016 Hotfix: Pre-warm Fun-ASR-Nano GPU worker non-blockingly at boot so first spoken word never waits 25s! */
  let bootAsrWarmTimer = null
  if (enableBackgroundLoops && !process.env.VITEST && persistedSettings.asrProvider === 'fun-asr-nano') {
    bootAsrWarmTimer = setTimeout(() => {
      bootAsrWarmTimer = null
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (asrStage && typeof asrStage.warmupFunAsr === 'function') {
        void asrStage.warmupFunAsr().catch(() => {})
      }
    }, 2500)
    if (typeof bootAsrWarmTimer.unref === 'function') bootAsrWarmTimer.unref()
  }

  let unsubscribeDshTasks = null
  if (typeof amadeus.onDshTaskUpdate === 'function') {
    unsubscribeDshTasks = amadeus.onDshTaskUpdate((task) => {
      if (durableExecutionStore && (task.status === 'completed' || task.status === 'error') && typeof durableExecutionStore.enqueueOutbox === 'function') {
        try {
          durableExecutionStore.enqueueOutbox({
            idempotencyKey: `dsh-task-${task.status}:${task.taskId}`,
            workId: task.taskId,
            sessionId: task.sessionId || null,
            kind: task.status === 'completed' ? 'worker-ready' : 'worker-failed',
            title: task.title || '后台任务',
            summary: String(task.status === 'completed' ? (task.summary || '已完成') : (task.error || '执行异常')).slice(0, 480),
            payload: { status: task.status, taskId: task.taskId },
          })
        } catch {}
      }
      broadcastEvent('dsh_task', task)
      broadcastEvent('state', buildSanitizedState())
      if (asyncReactEngine && typeof asyncReactEngine.onWorkerTaskUpdate === 'function') {
        void asyncReactEngine
          .onWorkerTaskUpdate(task)
          .then((ownedByReact) => {
            if (ownedByReact && task.taskId) liveDeliveredTaskIds.add(task.taskId)
            if (!ownedByReact && (task.status === 'completed' || task.status === 'error')) {
              void announceCompletedDshTask(task).catch(() => {})
              if (task.status === 'completed' && task.sessionId && ephemeralSessionRegistry.isEphemeral(task.sessionId)) {
                const rec = ephemeralSessionRegistry.markCompleted(task.sessionId, { conclusionWritten: true })
                if (rec && rec.archiveAfterIdleMs === 0) void maybeAutoArchiveEphemeralSession({ sessionId: task.sessionId, conclusionWritten: true, reason: `ephemeral-task-completed:${task.taskId}` }).catch(() => {})
              }
            }
          })
          .catch(() => {
            if (task.status === 'completed' || task.status === 'error') {
              void announceCompletedDshTask(task).catch(() => {})
            }
          })
      } else if (task.status === 'completed' || task.status === 'error') {
        void announceCompletedDshTask(task).catch(() => {})
        if (task.status === 'completed' && task.sessionId && ephemeralSessionRegistry.isEphemeral(task.sessionId)) {
          const rec = ephemeralSessionRegistry.markCompleted(task.sessionId, { conclusionWritten: true })
          if (rec && rec.archiveAfterIdleMs === 0) void maybeAutoArchiveEphemeralSession({ sessionId: task.sessionId, conclusionWritten: true, reason: `ephemeral-task-completed:${task.taskId}` }).catch(() => {})
        }
      }
    })
  }

  let explorerBootTimer = null
  let explorerIntervalTimer = null
  const runAutonomousWatchdogExploreCheck = async () => {
    if (activeControllers.size > 0) return
    const check = await proactiveExplorer.needsAutoDeepExplore().catch(() => ({ needed: false }))
    if (!check?.needed) return
    const res = await proactiveExplorer.exploreOnce({ force: false, deep: true }).catch(() => null)
    if (res && res.ok && !res.skipped) {
      cognitiveEventSeq += 1
      const entry = {
        id: `cog-wd-${Date.now()}-${cognitiveEventSeq}`,
        goalId: 'watchdog-auto-explore',
        goalTitle: '后台自主深度探究',
        reportingPreference: 'final-only',
        eventKind: 'watchdog-idle',
        stepIndex: null,
        stepTitle: check.reason,
        action: 'deep_explore_knowledge',
        reason: check.reason,
        spokeAloud: false,
        spokenText: '',
        modelRouteUsed: 'watchdog-deep-explorer',
        result: {
          workspacesExplored: res.workspacesExplored,
          sessionsExplored: res.sessionsExplored,
          userFactsSynthesized: res.userFactsSynthesized,
        },
        recordedAt: Date.now(),
      }
      cognitiveEventLog.push(entry)
      if (cognitiveEventLog.length > 80) cognitiveEventLog.splice(0, cognitiveEventLog.length - 80)
      broadcastEvent('cognitive_event_decision', entry)
      broadcastEvent('state', buildSanitizedState())
    }
  }
  if (enableBackgroundLoops) {
    explorerBootTimer = setTimeout(() => {
      explorerBootTimer = null
      void runAutonomousWatchdogExploreCheck().catch(() => {})
    }, 6000)
    if (typeof explorerBootTimer.unref === 'function') explorerBootTimer.unref()
    explorerIntervalTimer = setInterval(() => {
      void runAutonomousWatchdogExploreCheck().catch(() => {})
      void ephemeralSessionRegistry.sweepIdleEphemeralSessions({ hasActiveReference: hasActiveEphemeralRef, idleGraceMs: typeof persistedSettings.ephemeralArchiveIdleGraceMs === 'number' ? persistedSettings.ephemeralArchiveIdleGraceMs : 30 * 60_000, archiveFn: typeof amadeus.archiveDshSession === 'function' ? (sid, opts) => amadeus.archiveDshSession(sid, opts) : null }).catch(() => {})
    }, 2 * 60_000)
    if (typeof explorerIntervalTimer.unref === 'function') explorerIntervalTimer.unref()
  }

  let unsubscribeWorkspace = null
  if (typeof amadeus.onWorkspaceUpdate === 'function') {
    unsubscribeWorkspace = amadeus.onWorkspaceUpdate(() => {
      broadcastEvent('state', buildSanitizedState())
    })
  }

  let unsubscribeCheckpoint = null
  if (typeof amadeus.onCheckpoint === 'function') {
    unsubscribeCheckpoint = amadeus.onCheckpoint((cp) => {
      broadcastEvent('workspace_checkpoint', cp)
      broadcastEvent('state', buildSanitizedState())
    })
  }

  const announcedPausePointIds = new Set()
  const rememberPauseAnnouncement = (key) => {
    if (announcedPausePointIds.has(key)) return false
    announcedPausePointIds.add(key)
    while (announcedPausePointIds.size > 128) {
      const oldest = announcedPausePointIds.values().next().value
      if (oldest === undefined) break
      announcedPausePointIds.delete(oldest)
    }
    return true
  }

  let unsubscribeApprovals = null
  if (typeof amadeus.onApprovalUpdate === 'function') {
    unsubscribeApprovals = amadeus.onApprovalUpdate((approvals) => {
      broadcastEvent('approval_update', { approvals, recordedAt: Date.now() })
      broadcastEvent('state', buildSanitizedState())
      for (const a of Array.isArray(approvals) ? approvals : []) {
        if (!a || a.status !== 'pending' || !a.approvalId) continue
        if (!rememberPauseAnnouncement(`appr:${a.approvalId}`)) continue
        const toolLabel = a.toolName || '受控工具'
        const sessLabel = a.sessionTitle || '当前任务'
        void emitProactiveSpokenMessage({
          source: 'pause-point-approval',
          title: `待确认审批：${toolLabel}`,
          spokenText: `「${sessLabel}」请求执行 ${toolLabel}，需要你确认放行或拒绝，审批卡片已经发到界面上了。`,
          semanticDecision: 'pause_point_approval',
          semanticReason: `approval:${a.approvalId}`,
          modelRouteUsed: 'native-pause-point',
          highPriority: true,
        }).catch(() => {})
      }
    })
  }

  let unsubscribeUserQuestions = null
  if (typeof amadeus.onUserQuestionChange === 'function') {
    unsubscribeUserQuestions = amadeus.onUserQuestionChange(() => {
      const questions =
        typeof amadeus.listPendingUserQuestions === 'function' ? [...amadeus.listPendingUserQuestions()] : []
      if (typeof amadeus.upsertDisplayCuaWorker === 'function' && typeof amadeus.getDisplayViewModel === 'function') {
        const qBySid = new Map()
        for (const q of questions) {
          if (!q || (q.state !== 'open' && q.state !== 'pending') || !q.sessionId) continue
          qBySid.set(q.sessionId, (qBySid.get(q.sessionId) || 0) + 1)
        }
        const curTabs = amadeus.getDisplayViewModel(false)?.cua?.tabs || []
        for (const tab of curTabs) {
          const qCnt = qBySid.get(tab.sessionId) || 0
          if (qCnt !== (tab.pendingQuestionCount || 0)) {
            amadeus.upsertDisplayCuaWorker({
              sessionId: tab.sessionId,
              pendingQuestionCount: qCnt,
              status: qCnt > 0 ? 'waiting-question' : tab.status === 'waiting-question' ? 'running' : tab.status,
            })
          }
        }
        for (const [sid, qCnt] of qBySid.entries()) {
          if (!curTabs.some((t) => t.sessionId === sid)) {
            const firstQ = questions.find((x) => x && x.sessionId === sid)
            amadeus.upsertDisplayCuaWorker({
              sessionId: sid,
              title: firstQ?.sessionTitle || `Worker ${String(sid).slice(0, 12)}`,
              status: 'waiting-question',
              pendingQuestionCount: qCnt,
            })
          }
        }
      }
      broadcastEvent('user_questions_update', { questions, recordedAt: Date.now() })
      broadcastEvent('state', buildSanitizedState())
      for (const q of questions) {
        if (!q || (q.state !== 'open' && q.state !== 'pending') || !q.questionId) continue
        if (!rememberPauseAnnouncement(`q:${q.questionId}`)) continue
        const firstPrompt = q.questions?.[0]?.question ? String(q.questions[0].question).slice(0, 80) : '有一项选择需要你确认'
        void emitProactiveSpokenMessage({
          source: 'pause-point-question',
          title: `待确认问题：${q.sessionTitle || 'Amadeus'}`,
          spokenText: `需要你确认一下：${firstPrompt}，选项已经呈现在界面上了。`,
          semanticDecision: 'pause_point_question',
          semanticReason: `question:${q.questionId}`,
          modelRouteUsed: 'native-pause-point',
          highPriority: true,
        }).catch(() => {})
      }
    })
  }

  let unsubscribeTimeline = null
  if (typeof amadeus.onTimelineUpdate === 'function') {
    unsubscribeTimeline = amadeus.onTimelineUpdate((tl) => {
      broadcastEvent('timeline_update', tl)
      broadcastEvent('state', buildSanitizedState())
    })
  }

  let unsubscribeDisplayChange = null
  if (typeof amadeus.onDisplayChange === 'function') {
    unsubscribeDisplayChange = amadeus.onDisplayChange((vm) => {
      broadcastEvent('display_update', { viewModel: vm, recordedAt: Date.now() })
    })
  }
  let displayCarouselTimer = null
  if (typeof amadeus.tickDisplayCarousel === 'function') {
    displayCarouselTimer = setInterval(() => {
      try {
        amadeus.tickDisplayCarousel()
      } catch {
        /* non-fatal */
      }
    }, 1000)
    if (typeof displayCarouselTimer.unref === 'function') displayCarouselTimer.unref()
  }

  /* Dynamic runtime website/channel adapter registry: ANY new site/channel mounts as standard input-channel + output-channel without core or studio code changes. */
  const dynamicSiteChannels = new Map()
  const SITE_TRANSCRIPT_SCHEMA = {
    type: 'object',
    properties: {
      text: { type: 'string', maxLength: 1024 },
      correlationId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer', minimum: 0 },
      emotionHint: { type: 'string', maxLength: 32 },
    },
    required: ['text', 'correlationId', 'generation'],
    additionalProperties: false,
  }
  const SITE_UTTERANCE_SCHEMA = {
    type: 'object',
    properties: {
      utteranceId: { type: 'string', maxLength: 128 },
      text: { type: 'string', maxLength: 1024 },
      emotion: { type: 'string', maxLength: 32 },
      correlationId: { type: 'string', maxLength: 128 },
      generation: { type: 'integer', minimum: 0 },
      provenanceKind: { type: 'string', maxLength: 32 },
      originId: { type: 'string', maxLength: 128 },
      evidenceCount: { type: 'integer', minimum: 0 },
      modelBacked: { type: 'boolean' },
      interrupted: { type: 'boolean' },
    },
    required: [
      'utteranceId',
      'text',
      'emotion',
      'correlationId',
      'generation',
      'provenanceKind',
      'originId',
      'evidenceCount',
      'modelBacked',
      'interrupted',
    ],
    additionalProperties: false,
  }

  const normalizeSiteSlug = (raw) => {
    const slug = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
    return slug && /^[a-z0-9]/.test(slug) ? slug : ''
  }

  /* Phase C2 (Rv-5): Dynamic site channel adapter extracted to bundles/amadeus/components/bridge-runtime/site-channel-connector.js */
  const siteChannelConnector = createDynamicSiteChannelConnector({
    amadeus,
    dynamicSiteChannels,
    normalizeSiteSlug: (...a) => normalizeSiteSlug(...a),
    SITE_TRANSCRIPT_SCHEMA,
    SITE_UTTERANCE_SCHEMA,
    broadcastEvent: (...a) => broadcastEvent(...a),
    buildSanitizedState: (...a) => buildSanitizedState(...a),
  })

  const formatMountedTopology = (t) => ({
    topologyId: t.topologyId,
    label: t.label,
    revision: t.revision,
    status: t.status,
    runMode: t.runMode || 'run-once',
    interruptDomain: t.interruptDomain || 'background-topology',
    compiledDirectPlanIR: Boolean(t.compiledDirectPlanIR),
    nodeConfigs: t.nodeConfigs || {},
    targetBinding: t.targetBinding ?? null,
    savedTemplateId: t.savedTemplateId,
    runsCount: t.runsCount,
    lastRunMs: t.lastRunMs,
    checksRun: t.checksRun,
    selectedCapabilities: t.selectedCapabilities,
    constraints: t.constraints,
    nodes: t.pipeline.nodes.map((n) => ({
      nodeId: n.nodeId,
      capabilityId: n.capabilityId,
      activation: n.activation,
    })),
    edges: t.pipeline.edges.map((e) => ({
      relation: e.relation,
      from: `${e.from.nodeId}.${e.from.port}`,
      to: `${e.to.nodeId}.${e.to.port}`,
    })),
    workspaceRelations: t.pipeline.workspaceRelations.map((r) => ({
      relationId: r.relationId,
      nodePath: r.node.nodePath,
      readFields: r.readScope.fields,
      writeKinds: r.writeCandidate.kinds,
      maxReadBytes: r.readScope.maxBytes,
    })),
    sessionRelations: t.pipeline.sessionRelations.map((r) => ({
      relationId: r.relationId,
      from: r.from.nodePath,
      to: r.to,
      delivery: r.delivery,
      messageKinds: r.messageKinds,
    })),
  })

  const formatSelfPipelineSnapshot = (snap) => {
    if (!snap) return null
    return {
      topologyId: snap.topologyId,
      profile: snap.profile,
      revision: snap.revision,
      generation: snap.generation,
      interactionMode: snap.interactionMode,
      targetSessionId: snap.targetSessionId,
      reason: snap.reason,
      activeComponents: [...snap.activeComponents],
      branches: snap.branches.map((b) => ({
        branchId: b.branchId,
        role: b.role,
        stages: [...b.stages],
        relationKind: b.relationKind,
      })),
      mountedTopology: snap.mountedTopology ? formatMountedTopology(snap.mountedTopology) : null,
      lastControlFrame: snap.lastControlFrame,
      recentControlFrames: [...snap.recentControlFrames].slice(-8),
      history: snap.history.slice(-10).map((h) => ({
        revision: h.revision,
        profile: h.profile,
        previousProfile: h.previousProfile,
        reason: h.reason,
        targetSessionId: h.targetSessionId,
        compiledOnRuntime: h.compiledOnRuntime,
        mountedRevision: h.mountedRevision,
        activeComponents: [...h.activeComponents],
        branches: h.branches,
        frameKind: h.frameKind,
        recordedAt: h.recordedAt,
      })),
      updatedAt: snap.updatedAt,
    }
  }

  const buildTopologyRuntimeView = () => {
    const cat = amadeus.catalogSnapshot()
    return {
      selfPipeline:
        typeof amadeus.getSelfPipelineSnapshot === 'function'
          ? formatSelfPipelineSnapshot(amadeus.getSelfPipelineSnapshot())
          : null,
      catalog: {
        inputChannels: cat.components
          .filter((c) => c.category === 'input-channel')
          .map((c) => ({ componentId: c.componentId, capabilityId: c.capabilityId, sourceId: c.sourceId, eventTypes: c.outputs.map((p) => p.eventType) })),
        processing: cat.components
          .filter((c) => c.category === 'processing')
          .map((c) => ({ componentId: c.componentId, capabilityId: c.capabilityId, execution: c.execution })),
        outputChannels: cat.components
          .filter((c) => c.category === 'output-channel')
          .map((c) => ({ componentId: c.componentId, capabilityId: c.capabilityId, audienceScope: c.audienceScope })),
      },
      siteChannels: [...dynamicSiteChannels.values()].map((ch) => ({
        siteId: ch.siteId,
        label: ch.label,
        sourceId: ch.sourceId,
        inputCapabilityId: ch.inputCapabilityId,
        outputCapabilityId: ch.outputCapabilityId,
        audienceScope: ch.audienceScope,
        deliveries: ch.deliveries.slice(-5),
      })),
      mountedTopologies:
        typeof amadeus.listMountedTopologies === 'function'
          ? amadeus.listMountedTopologies().map(formatMountedTopology)
          : [],
      savedTemplates:
        typeof amadeus.listTopologyTemplates === 'function' ? [...amadeus.listTopologyTemplates()] : [],
      nodes: typeof amadeus.listNodes === 'function' ? amadeus.listNodes() : [],
    }
  }

  const buildSanitizedState = () => {
    const ws = amadeus.workspace.snapshot()
    const allowedSet = new Set(allowedSpeechClassifications)
    const voiceM = getVoiceCtrl()?.metrics() ?? null
    const avatarS = getAvatarCtrl()?.avatarState() ?? null
    const visionM = getAvatarCtrl()?.visionMetrics() ?? null
    const catalog = amadeus.catalogSnapshot()
    const localCfg = loadLocalConfigSafe()
    const l2d = inspectLocalLive2d(localCfg)
    const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
    const localAsrAvail = asrStage?.detectAvailability?.() ?? { ready: false, modelName: null, label: null }
    const localAsrInfo = asrStage?.info?.() ?? null

    /* Strictly boolean flags & non-secret metadata only; NEVER emit API keys. */
    return {
      generation: amadeus.currentGeneration(),
      principalId: amadeus.principalId,
      personaId: amadeus.personaId,
      decoupledTalkerReady: isDecoupledTalkerActive(),
      talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
      registeredComponentCount: amadeus.registeredComponentCount(),
      components: catalog.components.map((c) => ({
        componentId: c.componentId,
        version: c.version,
        category: c.category,
        capabilityId: c.capabilityId,
        maxInstances: c.maxInstances ?? 8,
        activations: Array.isArray(c.activations) ? [...c.activations] : [],
        ...(c.category === 'input-channel' ? { sourceId: c.sourceId } : {}),
        ...(c.category === 'output-channel' ? { audienceScope: c.audienceScope } : {}),
        inputs: (c.inputs || []).map((p) => ({
          name: p.name,
          eventType: p.eventType,
          required: Boolean(p.required),
          purpose: p.purpose,
          classification: p.classification,
          maxPayloadBytes: p.maxPayloadBytes,
        })),
        outputs: (c.outputs || []).map((p) => ({
          name: p.name,
          eventType: p.eventType,
          classification: p.classification,
          maxPayloadBytes: p.maxPayloadBytes,
        })),
        targetBindingSupported: true,
      })),
      localCapabilities: {
        hasFishAudioKey: Boolean(localCfg?.fishAudio?.apiKey),
        fishVoiceId: localCfg?.fishAudio?.voiceId || null,
        hasDeepSeekKey: Boolean(localCfg?.deepseek?.apiKey),
        deepseekVisionModel: localCfg?.deepseek?.visionModel || 'deepseek-flash',
        hasMosslandKey: Boolean(localCfg?.mossland?.apiKey),
        mosslandModel:
          localCfg?.mossland?.model ||
          persistedSettings.mosslandModel ||
          'moss-transcribe-diarize-flash-2026-09-02',
        live2dReady: l2d.ready,
        live2dModelFile: l2d.modelFile,
        live2dExpressions: l2d.expressions,
        live2dMotions: l2d.motions,
        localAsrReady: localAsrAvail.ready,
        localAsrModel: localAsrAvail.modelName,
        localAsrLabel: localAsrInfo
          ? `本地 Whisper-${localAsrInfo.model} (${String(localAsrInfo.device).toUpperCase()})`
          : localAsrAvail.label,
        dshBuiltinStt:
          typeof amadeus.getDshSpeechToTextStatus === 'function'
            ? amadeus.getDshSpeechToTextStatus()
            : { available: false, ready: false, phase: 'unsupported', providerId: null, providerName: null, languages: [], streamingNative: false },
        dshWorkCapable: typeof amadeus.dispatchDshTask === 'function',
        nativeCameraReady: existsSync(LOCAL_CAMERA_SCRIPT_PATH),
        screenObserveReady: existsSync(LOCAL_SCREEN_SCRIPT_PATH),
        screenActive: screenObserveTimer !== null,
        videoActive: videoObserveTimer !== null,
        activeSensoryChildProcs: activeScreenChildProcs.size + activeVideoChildProcs.size,
        audioOwnerClientId: getAudioOwnerSnapshot().clientId,
        audioOwnerRole: getAudioOwnerSnapshot().role,
      },
      dshWorkspaces: listDshWorkspacesSafe({ includeAll: true }),
      duplexStreamMode,
      dshTasks: listDshTasksSafe(),
      permissions:
        typeof amadeus.getPermissionCatalog === 'function'
          ? amadeus.getPermissionCatalog()
          : { supported: false, defaultPreset: null, amadeusPreset: persistedSettings.amadeusPermissionPreset || 'workspace-write', options: [], defaultOptions: [] },
      pendingApprovals:
        typeof amadeus.listPendingApprovals === 'function' ? [...amadeus.listPendingApprovals()] : [],
      timeline:
        typeof amadeus.readSessionTimeline === 'function' ? amadeus.readSessionTimeline() : null,
      sharedWorkspace:
        typeof amadeus.readSharedWorkspaceSnapshot === 'function' ? amadeus.readSharedWorkspaceSnapshot() : null,
      selfPipeline:
        typeof amadeus.getSelfPipelineSnapshot === 'function'
          ? formatSelfPipelineSnapshot(amadeus.getSelfPipelineSnapshot())
          : null,
      settings: persistedSettings,
      recentHistory: chatLedger.list(60),
      memory: {
        totalPersisted: chatLedger.size(),
        restoredFocusCount,
        ledgerPath: chatLedger.path,
      },
      knowledge: {
        counts: knowledgeIndex.snapshot().counts,
        explorer: proactiveExplorer.status(),
        path: knowledgeIndex.path,
      },
      reactGoals: asyncReactEngine ? asyncReactEngine.listGoals().slice(0, 12) : [],
      cognitiveEvents: cognitiveEventLog.slice(-16),
      watchPolicies: listWatchPoliciesSnapshot(),
      quarantinedWatchPolicies: quarantinedWatchPolicies.slice(-32),
      watchedSessionIds: typeof amadeus.listWatchedSessionIds === 'function' ? [...amadeus.listWatchedSessionIds()] : [],
      sensoryProactiveLog: sensoryProactiveLog.slice(-12),
      routeTelemetry: lastRouteTelemetry,
      voice: voiceM
        ? {
            speakerActive: voiceM.speakerActive,
            echoSuppressedCount: voiceM.echoSuppressedCount,
            bargeInCount: voiceM.bargeInCount,
            ttsAbortedCount: voiceM.ttsAbortedCount,
            stoppedMidUtteranceCount: voiceM.stoppedMidUtteranceCount,
            droppedLateChunks: voiceM.droppedLateChunks,
            recentReceipts: voiceM.bargeInReceipts.slice(-9),
          }
        : null,
      avatar: avatarS
        ? {
            speaking: avatarS.speaking,
            mouthOpenY: avatarS.mouthOpenY,
            expression: avatarS.expression,
            bargeInResets: avatarS.bargeInResets,
            droppedStaleFrames: avatarS.droppedStaleFrames,
          }
        : null,
      vision: {
        recentObservations: visionM ? visionM.submittedObservations.slice(-3) : [],
        screenActive: screenObserveTimer !== null,
        videoActive: videoObserveTimer !== null,
        screenFrameCount: screenFrameBuffer.length,
        cameraFrameCount: cameraFrameBuffer.length,
        lastScreenSummary,
        visionQualityMode: visualStreamNode.getQualityMode(),
        visionMotionThreshold: visualStreamNode.getMotionThreshold?.() ?? persistedSettings.visionMotionThreshold,
        visionWatchPatrolIntervalMs: visualStreamNode.getStaticPatrolIntervalMs?.() ?? persistedSettings.visionWatchPatrolIntervalMs,
        visionIdlePatrolIntervalMs: visualStreamNode.getIdlePatrolIntervalMs?.() ?? persistedSettings.visionIdlePatrolIntervalMs,
        activeVisualWatches: visualStreamNode.listActiveWatches('all'),
        visualObserverDiag: visualWatchObserver.getDiagnostics(),
      },
      readTaskIds: { ...taskReadState.readIds },
      ambientTelemetry: buildAmbientTelemetrySnapshot(),
      sessionControlCapabilities:
        typeof amadeus.getSessionControlCapabilities === 'function' ? amadeus.getSessionControlCapabilities() : null,
      mcpServers: typeof amadeus.listMcpServers === 'function' ? amadeus.listMcpServers() : [],
      archivedSessionIds:
        typeof amadeus.listArchivedDshSessionIds === 'function' ? amadeus.listArchivedDshSessionIds() : [],
      pendingUserQuestions:
        typeof amadeus.listPendingUserQuestions === 'function' ? amadeus.listPendingUserQuestions() : [],
      recentSessionFaults:
        typeof amadeus.listRecentSessionFaults === 'function' ? amadeus.listRecentSessionFaults() : [],
      workSessions:
        typeof amadeus.listWorkSessions === 'function' ? amadeus.listWorkSessions({ includeArchived: false }) : [],
      standingIntentions: [...getStandingIntentions()],
      durableWorkSummary:
        durableExecutionStore && typeof durableExecutionStore.formatWorkspaceSummary === 'function'
          ? durableExecutionStore.formatWorkspaceSummary()
          : null,
      nativeRouter: nativeRouter.getStatus(),
      mountedTopologies:
        typeof amadeus.listMountedTopologyProjections === 'function' ? amadeus.listMountedTopologyProjections() : [],
      displayViewModel:
        typeof amadeus.getDisplayViewModel === 'function' ? amadeus.getDisplayViewModel(false) : null,
      workspaceSpotlight:
        typeof amadeus.getWorkspaceSpotlight === 'function' ? amadeus.getWorkspaceSpotlight() : null,
      persistenceHealth:
        typeof amadeus.getPersistenceHealth === 'function' ? amadeus.getPersistenceHealth() : null,
      sessionBindings:
        typeof amadeus.listSessionBindings === 'function' ? amadeus.listSessionBindings() : [],
      watchdogHealth: typeof amadeus.getWatchdogHealth === 'function' ? amadeus.getWatchdogHealth() : null,
      recoveryHealth: typeof amadeus.getRecoveryHealthSnapshot === 'function' ? amadeus.getRecoveryHealthSnapshot() : null,
      eventCursor: getLatestEventSeq(),
      recentDispatchAttempts: recentDispatchAttempts.slice(-12),
      audioDiagnostics: clientAudioDiagnostics,
      attentionWindow: amadeus?.workspace?.getAttentionWindowMetrics?.() ?? null,
      wiringTelemetry: { threadSubscriptions: amadeus?.getThreadSubscriptionMetrics?.() ?? null, liveProjection: amadeus?.liveProjection?.getProjectionMetrics?.() ?? null, reflexDegraded: amadeus?.reflexDegraded?.getSnapshot?.() ?? null, talkerLatency: unifiedTalker?.getLastLatencyTelemetry?.() ?? null, sessionPools: amadeus?.listSessionPools?.() ?? [] },
      routerBatchMetrics: bgRouterTriggerBatcher ? bgRouterTriggerBatcher.getMetrics() : null,
      outboxSchedulerMetrics: outboxScheduler ? outboxScheduler.getMetrics() : null,
      curatedMcpStatus: typeof amadeus.getCuratedMcpStatusSync === 'function' ? amadeus.getCuratedMcpStatusSync() : null,
      continuationProgressCount: amadeus?.continuationTracker?.listAll?.().length ?? 0,
      workspaceProjection: (() => {
        const spotProj = typeof amadeus.buildSpotlightProjection === 'function' ? amadeus.buildSpotlightProjection(4096) : null
        const bucketSummary = spotProj?.bucketSummary ?? amadeus.listTemporalBucketSummary?.() ?? {}
        return {
          attentionWindow: amadeus?.workspace?.getAttentionWindowMetrics?.() ?? null,
          frameRevision: ws.frameRevision,
          generation: ws.generation,
          capturedAt: ws.capturedAt,
          spotlight: spotProj?.spotlight ?? (typeof amadeus.getWorkspaceSpotlight === 'function' ? amadeus.getWorkspaceSpotlight() : null),
          bucketSummary,
          recentFoldedPackets: spotProj?.recentFoldedPackets ?? [],
          activeIntents: spotProj?.activeIntents ?? ws.intents.filter((i) => i.status === 'active').slice(-4),
          activeActivities: spotProj?.activeActivities ?? ws.activities.slice(-5),
          intents: ws.intents.filter((i) => i.status === 'active').slice(-4),
          situation: ws.situation
            .filter((s) => s.status === 'active' && allowedSet.has(s.classification))
            .slice(-6)
            .map((s) => ({
              itemId: s.itemId,
              classification: s.classification,
              provenanceKind: s.provenance.kind,
              confidence: s.provenance.confidence ?? null,
              summary: s.provenance.summary,
            })),
        }
      })(),
    }
  }

  const buildSanitizedDshWorkspaceContext = async (selectedWorkspaceId) => {
    const rawWorkspaces = listDshWorkspacesSafe()
    const workspaces = rawWorkspaces.slice(0, 16).map((w) => ({
      id: String(w.id),
      title: redactSecretTokens(String(w.title || w.path || w.id)).slice(0, 96),
      path: redactSecretTokens(String(w.path || '')).slice(0, 180),
      sessionCount: typeof w.sessionCount === 'number' ? w.sessionCount : 0,
      sessionIds: Array.isArray(w.sessionIds) ? w.sessionIds.slice(0, 10).map(String) : [],
    }))
    const normalizedId =
      typeof selectedWorkspaceId === 'string' && selectedWorkspaceId.trim().length > 0
        ? selectedWorkspaceId.trim()
        : null
    const selectedWorkspace = normalizedId
      ? workspaces.find((w) => w.id === normalizedId) ?? null
      : null

    let rawSessions = []
    if (typeof amadeus.listDshSessions === 'function') {
      let listTm = null
      try {
        rawSessions = await Promise.race([
          amadeus.listDshSessions({ limit: 200 }),
          new Promise((resolve) => {
            listTm = setTimeout(() => resolve([]), 1200)
          }),
        ])
      } catch {
        rawSessions = []
      } finally {
        if (listTm) clearTimeout(listTm)
      }
    }
    const allNormalized = (Array.isArray(rawSessions) ? rawSessions : []).map((s) => ({
      sessionId: String(s.sessionId || ''),
      title: s.title ? redactSecretTokens(String(s.title)).slice(0, 96) : null,
      workspaceId: s.workspaceId ? String(s.workspaceId) : null,
      cwd: s.cwd ? redactSecretTokens(String(s.cwd)).slice(0, 180) : null,
      running: Boolean(s.running),
      archived: Boolean(s.archived),
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : 0,
    }))
    /* Preserve real user-named sessions alongside newest sessions so long-lived user sessions (e.g. MC/chores/email) are never truncated away. */
    const userNamed = allNormalized.filter((s) => s.title && !s.title.startsWith('[Amadeus]'))
    const amadeusNamed = allNormalized.filter((s) => !s.title || s.title.startsWith('[Amadeus]'))
    const seenSids = new Set()
    const recentSessions = []
    for (const s of [...userNamed, ...amadeusNamed]) {
      if (!s.sessionId || seenSids.has(s.sessionId)) continue
      seenSids.add(s.sessionId)
      recentSessions.push(s)
      if (recentSessions.length >= 60) break
    }
    const activeTasks = listDshTasksSafe().slice(0, 8)

    return {
      selectedWorkspaceId: normalizedId,
      selectedWorkspace,
      workspaces,
      recentSessions,
      activeTasks,
    }
  }

  /* Milestone 1.4 Hot-Path Caches: nativeRouter foreground turns NEVER block on listDshSessions / listDshModels;
   * they read memory cache in <1ms and refresh asynchronously in the background. */
  const fastWsContextCache = { key: '', at: 0, value: null, refreshing: false }
  const fastDshModelsCache = { at: 0, refreshing: false }
  const getFastWorkspaceContext = (selectedWorkspaceId) => {
    const normalizedId = typeof selectedWorkspaceId === 'string' && selectedWorkspaceId.trim() ? selectedWorkspaceId.trim() : null
    const key = normalizedId || '__default__'
    const nowTs = Date.now()
    if (!fastWsContextCache.refreshing && (!fastWsContextCache.value || fastWsContextCache.key !== key || nowTs - fastWsContextCache.at > 15_000)) {
      fastWsContextCache.refreshing = true
      void buildSanitizedDshWorkspaceContext(normalizedId)
        .then((ctxObj) => {
          fastWsContextCache.key = key
          fastWsContextCache.at = Date.now()
          fastWsContextCache.value = ctxObj
        })
        .catch(() => {})
        .finally(() => {
          fastWsContextCache.refreshing = false
        })
    }
    if (fastWsContextCache.value && fastWsContextCache.key === key) {
      return fastWsContextCache.value
    }
    const rawWorkspaces = listDshWorkspacesSafe()
    const workspaces = rawWorkspaces.slice(0, 16).map((w) => ({
      id: String(w.id),
      title: redactSecretTokens(String(w.title || w.path || w.id)).slice(0, 96),
      path: redactSecretTokens(String(w.path || '')).slice(0, 180),
      sessionCount: typeof w.sessionCount === 'number' ? w.sessionCount : 0,
      sessionIds: Array.isArray(w.sessionIds) ? w.sessionIds.slice(0, 10).map(String) : [],
    }))
    return {
      selectedWorkspaceId: normalizedId,
      selectedWorkspace: normalizedId ? (workspaces.find((w) => w.id === normalizedId) ?? null) : null,
      workspaces,
      recentSessions: fastWsContextCache.value?.recentSessions ?? [],
      activeTasks: listDshTasksSafe().slice(0, 8),
    }
  }
  const getFastDshModels = () => {
    const nowTs = Date.now()
    if (!fastDshModelsCache.refreshing && (cachedDshModelsForRouter.length === 0 || nowTs - fastDshModelsCache.at > 30_000)) {
      fastDshModelsCache.refreshing = true
      void listDshModelsSafe()
        .then((models) => {
          cachedDshModelsForRouter = models
          fastDshModelsCache.at = Date.now()
        })
        .catch(() => {})
        .finally(() => {
          fastDshModelsCache.refreshing = false
        })
    }
    return cachedDshModelsForRouter
  }

  const VALID_KURISU_EXPS = new Set([
    'neutral', 'joy', 'smile1', 'smile2', 'shy', 'shy2', 'surprise', 'anger', 'sadness', 'unhappy',
  ])
  const VALID_KURISU_MOTS = new Set([
    'neutral', 'joy', 'smile1', 'smile2', 'shy', 'shy2', 'surprise', 'anger', 'sadness', 'unhappy',
    'random1', 'random2', 'random3', 'random4', 'random5',
  ])
  let avatarActionSeq = 0

  const dispatchAvatarAction = (patch, { streamRes = null } = {}) => {
    const gen = amadeus.currentGeneration()
    avatarActionSeq += 1
    const rawExp = typeof patch?.expression === 'string' ? patch.expression.trim().toLowerCase() : ''
    const rawMot = typeof patch?.motion === 'string' ? patch.motion.trim().toLowerCase() : ''
    const action = {
      actionId: `av-${gen}-${avatarActionSeq}`,
      expression: rawExp && VALID_KURISU_EXPS.has(rawExp) ? rawExp : undefined,
      motion: rawMot && VALID_KURISU_MOTS.has(rawMot) ? rawMot : undefined,
      generation: gen,
      recordedAt: Date.now(),
    }
    if (!action.expression && !action.motion) {
      action.expression = 'neutral'
      action.motion = 'neutral'
    }
    broadcastEvent('avatar_action', action)
    if (streamRes) {
      writeSse(streamRes, 'avatar_action', action)
    }
    const lipsyncEdge = typeof amadeus.getEdge === 'function' ? amadeus.getEdge('edge.avatar.lipsync') : undefined
    if (lipsyncEdge && !lipsyncEdge.metrics().disposed) {
      lipsyncEdge.push({
        frameId: `avatar-act-${gen}-${avatarActionSeq}-${Date.now()}`,
        generation: gen,
        timestampMs: Date.now(),
        byteLength: 128,
        payload: {
          actionId: action.actionId,
          expression: action.expression,
          emotion: action.expression,
          motion: action.motion,
          utteranceId: 'avatar-action',
          generation: gen,
        },
      })
    } else {
      getAvatarCtrl()?.applyAvatarAction?.(action)
    }
    return action
  }

  /* Downstream DSH session-dispatcher executor: receives structured signals strictly over the
   * negotiated structured-envelope port channel (ZERO keyword regex gate), submits inference
   * provenance into Global Workspace, validates against live workspaces/sessions & maxConcurrent=4,
   * and executes single or multi-action concurrent DSH session schedules. */
  const matchWorkspaceFromText = (text, workspaces, selectedWorkspaceId) => {
    const allowedIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
      ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    const pool =
      allowedIds.length > 0
        ? workspaces.filter((w) => allowedIds.includes(String(w.id || '').trim()))
        : workspaces
    const lower = String(text || '').toLowerCase()
    for (const w of pool) {
      const id = String(w.id || '')
      const title = String(w.title || '')
      if (id && lower.includes(id.toLowerCase())) return w
      if (title.length >= 2 && lower.includes(title.toLowerCase())) return w
    }
    if (selectedWorkspaceId) {
      const sel = pool.find((w) => w.id === selectedWorkspaceId)
      if (sel) return sel
    }
    if (persistedSettings.defaultWorkspaceId) {
      const defWs = pool.find((w) => w.id === persistedSettings.defaultWorkspaceId)
      if (defWs) return defWs
    }
    return pool[0] ?? null
  }

  const resolveTargetSession = (action, recentSessions, activeTasks) => {
    const rawSid = typeof action?.sessionId === 'string' ? action.sessionId.trim() : ''
    if (rawSid) {
      const exact = recentSessions.find((s) => s.sessionId === rawSid)
      if (exact) return exact
      const partial = recentSessions.find((s) => s.sessionId.startsWith(rawSid))
      if (partial) return partial
      /* Allow explicit sessionId even if older than top-30 list */
      return { sessionId: rawSid, title: action.title || rawSid, running: false }
    }
    const rawTitle = typeof action?.title === 'string' ? action.title.trim().toLowerCase() : ''
    if (rawTitle.length >= 2) {
      const byTitle = recentSessions.find(
        (s) => typeof s.title === 'string' && s.title.toLowerCase().includes(rawTitle),
      )
      if (byTitle) return byTitle
    }
    const runningTask = activeTasks.find((t) => t.status === 'running' || t.status === 'queued')
    if (runningTask) return { sessionId: runningTask.sessionId, title: runningTask.title, running: true, taskId: runningTask.taskId }
    return null
  }

  const handleNegotiatedStructuredSignal = async (signalPayload, ctxRec) => {
    const actions = Array.isArray(signalPayload?.actions) ? signalPayload.actions.slice(0, 4) : []
    if (actions.length === 0) return []

    /* R-2 / R-3: Record the language component's structured signal into Global Workspace as provenance='inference'. */
    try {
      const nowMs = Date.now()
      amadeus.workspace.submitSituationItem(
        makeWsEnvelope({
          messageId: `sig-inf-${signalPayload.correlationId}-${nowMs}`, correlationId: String(signalPayload.correlationId || ctxRec.correlationId),
          participantId: 'amadeus-speech-composer', generation: ctxRec.generation, nowMs, kind: 'candidate', classification: 'cognition-signal',
          provenance: { kind: 'inference', originId: 'amadeus-speech-composer', evidenceIds: [ctxRec.utteranceId], summary: `[结构化信号:${signalPayload.intent || 'orchestrate'}] ${actions.length}项并发调度 (${redactSecretTokens(String(signalPayload.reason || '')).slice(0, 120)})`, confidence: 0.85 },
          payload: { itemId: `sig-item-${signalPayload.correlationId}-${nowMs}`, subject: 'structured-session-orchestration', validFrom: nowMs, validUntil: nowMs + 120_000, status: 'active' },
        }),
        nowMs,
      )
    } catch {}

    /* Execute all planned actions concurrently (bounded to maxConcurrent=4 inside dsh-work-bridge). */
    const results = await Promise.all(
      actions.map(async (act) => {
        const normalizedAct = { ...act }
        if (
          (normalizedAct.action === 'continue-session' ||
            normalizedAct.action === 'steer-session' ||
            normalizedAct.action === 'read-session' ||
            normalizedAct.action === 'cancel-session') &&
          !normalizedAct.sessionId
        ) {
          const matched = resolveTargetSession(
            normalizedAct,
            ctxRec.dshWorkspaceContext.recentSessions ?? [],
            listDshTasksSafe(),
          )
          if (matched?.sessionId) {
            normalizedAct.sessionId = matched.sessionId
            if (!normalizedAct.title && matched.title) normalizedAct.title = matched.title
          }
        }
        if (normalizedAct.action === 'steer-session') normalizedAct.action = 'continue-session'
        const outcome = await executeForegroundSessionAction({
          planned: normalizedAct,
          dshWorkspaceContext: ctxRec.dshWorkspaceContext,
          selectedWorkspaceId: ctxRec.selectedWorkspaceId,
        })
        if (outcome) {
          ctxRec.executedActions.push(outcome)
          const evPayload = {
            utteranceId: ctxRec.utteranceId,
            generation: ctxRec.generation,
            channelId: 'chan.default.speech-to-dispatcher',
            ...outcome,
          }
          if (!ctxRec.signal.aborted) {
            writeSse(ctxRec.res, 'session_action', evPayload)
          }
          broadcastEvent('session_action', evPayload)
          if (typeof amadeus.publishSharedWorkspaceFact === 'function' && outcome.summary) {
            amadeus.publishSharedWorkspaceFact({
              originSessionId: outcome.sessionId || 'amadeus-dsh-session-dispatcher',
              title: `DSH会话调度:${outcome.action}`,
              summary: outcome.summary,
              classification: 'dsh-task-result',
            })
          }
        }
        return outcome
      }),
    )
    return results.filter(Boolean)
  }

  const ACTION_NAME_ALIASES = {
    create_session: 'create-session',
    continue_session: 'continue-session',
    steer_session: 'continue-session',
    'steer-session': 'continue-session',
    read_session: 'read-session',
    cancel_session: 'cancel-session',
    'add-visual-watch': 'add_visual_watch',
    'update-visual-watch': 'update_visual_watch',
    'remove-visual-watch': 'remove_visual_watch',
    'set-vision-quality': 'set_vision_quality',
  }

  /* Phase C2 (Rv-5): Foreground session action executor extracted to bundles/amadeus/components/bridge-runtime/foreground-session-executor.js */
  const executeForegroundSessionAction = createForegroundSessionActionExecutor({
    amadeus,
    ACTION_NAME_ALIASES,
    visualStreamNode,
    upsertStandingIntention,
    durableExecutionStore,
    broadcastEvent,
    buildSanitizedState,
    purgePendingVisualProactive,
    getPersistedSettings: () => persistedSettings,
    setPersistedSettings: (next) => { persistedSettings = next },
    savePersistedSettingsFileSafe,
    resolvedSettingsPath,
    knowledgeIndex,
    redactSecretTokens,
    isProtectedRouterSid,
    resolveAllowedSessionTarget,
    getObserveCursorCache: () => {
      if (!execRouterAction._workerObserveCursorCache) execRouterAction._workerObserveCursorCache = new Map()
      return execRouterAction._workerObserveCursorCache
    },
    getAsyncReactEngine: () => asyncReactEngine,
    upsertWatchPolicy,
    cancelGoalAndSessions,
    isCancelOrStopGoalIntent,
    resolveAllowedWorkspace,
    getCachedDshModelsForRouter: () => cachedDshModelsForRouter,
    setCachedDshModelsForRouter: (m) => { cachedDshModelsForRouter = m },
    listDshModelsSafe,
    getFastDshModels,
    resolveAuthorizedFailoverModelsGlobal,
    subagentModelRouter,
    runTrackedDispatch,
    ephemeralSessionRegistry,
  })

  const abortAllActiveStreams = (reason) => {
    for (const ctrl of activeControllers) {
      if (!ctrl.signal.aborted) ctrl.abort(reason)
    }
    activeControllers.clear()
  }

  const triggerBargeIn = (reason = 'user-live-barge-in') => {
    abortAllActiveStreams(reason)
    if (activeRouterTurn) activeRouterTurn.aborted = true
    if (nativeRouter?.isAvailable?.()) {
      try { nativeRouter.cancel({ kind: 'user' }) } catch {}
    }
    speechOutputPipeline.invalidateDeferredSpeech?.({ reason })
    if (typeof amadeus.commitVocalInterruption === 'function') {
      try {
        amadeus.commitVocalInterruption({ reason })
      } catch {}
    }
    const voiceCtrl = getVoiceCtrl()
    let nextGeneration
    let receipts = []
    if (voiceCtrl) {
      const res = voiceCtrl.performBargeIn(reason, Date.now())
      nextGeneration = res.nextGeneration
      receipts = [...res.receipts]
    } else {
      nextGeneration = amadeus.advanceGeneration(Date.now())
    }
    if (typeof amadeus.dispatchControlFrame === 'function') {
      const ctrlRes = amadeus.dispatchControlFrame({
        kind: 'InterruptionFrame',
        reason,
        nowMs: Date.now(),
      })
      if (ctrlRes?.receipts?.length) {
        receipts.push(...ctrlRes.receipts)
      }
    }
    const payload = {
      reason,
      nextGeneration,
      receipts,
      live2d: { expression: 'surprise', motion: 'surprise', mouthOpenY: 0 },
      recordedAt: Date.now(),
    }
    broadcastEvent('barge_in', payload)
    broadcastEvent('state', buildSanitizedState())
    return payload
  }

  const handleRequest = async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1')
    const rawPath = urlObj.pathname
    const pathname = rawPath.startsWith('/amadeus-studio')
      ? rawPath.slice('/amadeus-studio'.length) || '/'
      : rawPath

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      })
      res.end()
      return
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/studio')) {
      const html = readFileSync(STUDIO_HTML_PATH, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
      return
    }

    /* Path B Pure Transparent Desk-Pet Page (strictly loopback token-gated). */
    if (req.method === 'GET' && pathname === '/pet') {
      const tok = String(urlObj.searchParams.get('token') || '')
      if (!tok || tok !== petAccessToken) {
        sendJson(res, 403, { ok: false, error: 'Invalid or missing Desk-Pet loopback token' })
        return
      }
      if (!existsSync(PET_HTML_PATH)) {
        sendJson(res, 404, { ok: false, error: 'pet.html not found' })
        return
      }
      const html = readFileSync(PET_HTML_PATH, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
      return
    }

    if (req.method === 'GET' && pathname === '/api/pet/status') {
      const petUrl = `http://${boundListenHost}:${boundListenPort}/amadeus-studio/pet?token=${petAccessToken}`
      sendJson(res, 200, {
        ok: true,
        nativeHostAvailable: existsSync(NATIVE_PET_SCRIPT_PATH) && existsSync(PET_HTML_PATH),
        petRunning: petChildProc !== null && !petChildProc.killed,
        petToken: petAccessToken,
        petUrl,
        mode: petChildProc !== null && !petChildProc.killed ? 'path-b-edgewebview2-transparent' : 'idle',
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/pet/launch') {
      const petUrl = `http://${boundListenHost}:${boundListenPort}/amadeus-studio/pet?token=${petAccessToken}`
      if (!existsSync(NATIVE_PET_SCRIPT_PATH) || !existsSync(PET_HTML_PATH)) {
        sendJson(res, 200, {
          ok: false,
          fallbackMode: 'in-dsh-overlay',
          error: 'Native Path B Desk-Pet script missing; falling back to in-DSH pure overlay.',
          petUrl,
        })
        return
      }
      if (petChildProc && !petChildProc.killed) {
        sendJson(res, 200, {
          ok: true,
          alreadyRunning: true,
          mode: 'winforms-edgewebview2-layered-transparent',
          pid: petChildProc.pid,
          petUrl,
        })
        return
      }
      try {
        const pyExe = resolveLocalPythonExe()
        const child = spawn(pyExe, ['-u', NATIVE_PET_SCRIPT_PATH, petUrl], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: false,
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
          },
        })
        petChildProc = child
        child.on('close', () => {
          if (petChildProc === child) petChildProc = null
          audioArbitrator.releaseByRole('pet')
        })
        child.on('error', () => {
          if (petChildProc === child) petChildProc = null
          audioArbitrator.releaseByRole('pet')
        })
        /* Wait up to 3000ms for real transparency_applied/startup stdout or non-zero stderr failure. */
        const launchState = await new Promise((resolveLaunch) => {
          let errOut = ''
          let outBuf = ''
          let settled = false
          const done = (v) => {
            if (settled) return
            settled = true
            clearTimeout(tm)
            resolveLaunch(v)
          }
          const tm = setTimeout(() => {
            if (errOut.trim()) {
              done({ ok: false, fallbackMode: 'in-dsh-overlay', error: errOut.trim().slice(-400), pid: child.pid })
            } else {
              done({ ok: true, mode: 'winforms-edgewebview2-layered-transparent', pid: child.pid })
            }
          }, 3000)
          child.stderr.setEncoding('utf8')
          child.stderr.on('data', (d) => { errOut = (errOut + String(d)).slice(-800) })
          child.once('exit', (code) => {
            if (code !== 0) done({ ok: false, fallbackMode: 'in-dsh-overlay', error: errOut.trim() || `pet host exited ${code}`, exitCode: code })
          })
          child.stdout.setEncoding('utf8')
          child.stdout.on('data', (d) => {
            outBuf += String(d)
            for (const ln of outBuf.split(/\r?\n/)) {
              if (!ln.trim()) continue
              try {
                const parsed = JSON.parse(ln.trim())
                if (parsed.event === 'transparency_applied') {
                  done({
                    ok: Boolean(parsed.visible !== false),
                    mode: 'winforms-edgewebview2-layered-transparent',
                    pid: child.pid,
                    transparency: parsed,
                    stderr: errOut.trim() || null,
                  })
                }
              } catch {}
            }
          })
        })
        sendJson(res, 200, { ...launchState, petUrl })
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          fallbackMode: 'in-dsh-overlay',
          error: err instanceof Error ? err.message : String(err),
          petUrl,
        })
      }
      return
    }

    if (req.method === 'POST' && pathname === '/api/pet/close') {
      if (petChildProc && !petChildProc.killed) {
        try { petChildProc.kill() } catch {}
        petChildProc = null
      }
      audioArbitrator.releaseByRole('pet')
      sendJson(res, 200, { ok: true, petRunning: false })
      return
    }

    if (req.method === 'POST' && pathname === '/api/audio/claim') {
      const body = await readJsonBody(req).catch(() => ({}))
      const out = claimAudioOwner({
        clientId: body.clientId,
        role: body.role,
        force: Boolean(body.force),
      })
      broadcastEvent('audio_owner', out)
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/audio/release') {
      const body = await readJsonBody(req).catch(() => ({}))
      const out = audioArbitrator.release(body.clientId)
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/tts/diagnostics') {
      sendJson(res, 200, { ok: true, ...audioArbitrator.getDiagnostics() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/tts/diagnostics') {
      const body = await readJsonBody(req).catch(() => ({}))
      const entry = audioArbitrator.recordStage(body)
      sendJson(res, 200, { ok: true, entry })
      return
    }

    if (req.method === 'GET' && pathname === '/api/speech/pipeline/diagnostics') {
      sendJson(res, 200, {
        ok: true,
        speechPipeline: speechOutputPipeline.getDiagnostics(),
        audioArbitrator: audioArbitrator.getDiagnostics(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/voice/state') {
      const body = await readJsonBody(req).catch(() => ({}))
      const payload = {
        clientId: typeof body.clientId === 'string' ? body.clientId : null,
        speaking: Boolean(body.speaking),
        mouthLevel: typeof body.mouthLevel === 'number' && Number.isFinite(body.mouthLevel)
          ? Math.max(0, Math.min(1, body.mouthLevel))
          : 0,
        recordedAt: Date.now(),
      }
      if (!payload.speaking) {
        foregroundPlaybackActive = false
        foregroundPlaybackUpdatedAt = 0
        vocalPropSpeakingSince = 0
        if (typeof amadeus.reportVocalPlaybackCursor === 'function') {
          try { amadeus.reportVocalPlaybackCursor({ speaking: false }) } catch {}
        }
        void drainPendingVisualProactive()
      }
      broadcastEvent('voice_state', payload)
      sendJson(res, 200, { ok: true, ...payload })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/subagent-models') {
      const allModels = await listDshModelsSafe()
      cachedDshModelsForRouter = allModels
      const poolInfo = subagentModelRouter.getEffectivePool()
      sendJson(res, 200, {
        ok: true,
        source: poolInfo.source,
        nativeSourcePath: poolInfo.nativeSourcePath,
        nativeAllowedModels: poolInfo.nativeModels,
        effectiveAllowedModels: poolInfo.models,
        customEnabled: Boolean(persistedSettings.subagentAllowedModelsCustom),
        allModels,
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/sessions/ephemeral') {
      sendJson(res, 200, {
        ok: true,
        ...ephemeralSessionRegistry.snapshot(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/sessions/ephemeral/route-preview') {
      const body = await readJsonBody(req).catch(() => ({}))
      cachedDshModelsForRouter = await listDshModelsSafe()
      const routed = subagentModelRouter.routeModel({
        prompt: typeof body.prompt === 'string' ? body.prompt : '',
        title: typeof body.title === 'string' ? body.title : '',
        complexityHint: typeof body.complexityHint === 'string' ? body.complexityHint : '',
        requestedProvider: typeof body.provider === 'string' ? body.provider : '',
        requestedModel: typeof body.model === 'string' ? body.model : '',
      })
      sendJson(res, 200, { ok: true, ...routed })
      return
    }

    if (req.method === 'POST' && pathname === '/api/sessions/ephemeral/auto-archive') {
      const body = await readJsonBody(req).catch(() => ({}))
      const out = await maybeAutoArchiveEphemeralSession({
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
        conclusionWritten: body.conclusionWritten !== false,
        needsHumanApproval: Boolean(body.needsHumanApproval),
        reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'explicit-ephemeral-completion',
      })
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/asr/warmup') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (!asrStage) {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-stage-asr bundle is not active' })
        return
      }
      const provider = persistedSettings.asrProvider || 'fun-asr-nano'
      if (provider === 'fun-asr-nano' && typeof asrStage.warmupFunAsr === 'function') {
        const resWarm = await asrStage.warmupFunAsr()
        broadcastEvent('state', buildSanitizedState())
        sendJson(res, resWarm && resWarm.ok ? 200 : 503, { ok: Boolean(resWarm && resWarm.ok), provider, result: resWarm })
        return
      }
      if (typeof asrStage.warmup === 'function') {
        const booted = await asrStage.warmup()
        broadcastEvent('state', buildSanitizedState())
        sendJson(res, booted && booted.ok ? 200 : 503, booted)
        return
      }
      sendJson(res, 503, { ok: false, code: 'unsupported', error: 'No warmup handler for active ASR provider' })
      return
    }

    if (req.method === 'GET' && pathname === '/api/asr/status') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      const funAsrNano =
        asrStage && typeof asrStage.funAsrStatus === 'function'
          ? asrStage.funAsrStatus()
          : detectFunAsrNanoAvailability()
      const dshBuiltinStt =
        asrStage && typeof asrStage.dshBuiltinSttStatus === 'function'
          ? asrStage.dshBuiltinSttStatus()
          : { available: false }
      sendJson(res, 200, {
        ok: true,
        activeProvider: persistedSettings.asrProvider || 'fun-asr-nano',
        funAsrNano,
        dshBuiltinStt,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/ui/focus-main') {
      broadcastEvent('focus_main_panel', { recordedAt: Date.now() })
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, buildSanitizedState())
      return
    }

    if (req.method === 'GET' && pathname === '/api/settings') {
      const models = await listDshModelsSafe()
      sendJson(res, 200, {
        ok: true,
        settings: persistedSettings,
        settingsPath: resolvedSettingsPath,
        persistenceSource: lastPersistenceSource,
        dshModels: models,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/settings') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const { patch, rejectedSecretFields } = inspectAndSanitizeSettingsPatch(body, persistedSettings)
      if (
        (typeof patch.dshProvider === 'string' && patch.dshProvider !== persistedSettings.dshProvider) ||
        (typeof patch.dshModel === 'string' && patch.dshModel !== persistedSettings.dshModel)
      ) {
        /* User explicitly changed configured router model: clear 429 sticky override immediately. */
        stickyHealthyRouterModel = null
      }
      const next = { ...persistedSettings, ...patch }
      const saved = await persistSettingsWithHost(next)
      persistedSettings = saved.settings
      if (persistedSettings.amadeusPermissionPreset && typeof amadeus.setAmadeusPermissionPreset === 'function') {
        try {
          amadeus.setAmadeusPermissionPreset(persistedSettings.amadeusPermissionPreset)
        } catch {}
      }
      lastPersonaName = persistedSettings.personaName
      lastPersonaStyle = persistedSettings.personaStyle
      lastLlmConfig = {
        mode: persistedSettings.llmMode,
        dshProvider: persistedSettings.dshProvider,
        dshModel: persistedSettings.dshModel,
        model: persistedSettings.directModel,
        visionModel: persistedSettings.visionModel,
      }
      const propagatedPolicies = propagateSettingsToComponents(persistedSettings)
      propagatedPolicies.personaAuthority = await syncPersonaAuthorityFromSettings(persistedSettings)
      broadcastEvent('settings_updated', persistedSettings)
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, saved.ok ? 200 : 500, {
        ok: saved.ok,
        persistenceSource: saved.persistenceSource,
        settings: persistedSettings,
        settingsPath: saved.path,
        propagatedPolicies,
        rejectedSecretFields,
        ...(saved.error ? { error: saved.error } : {}),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/barge-in/evaluate') {
      const body = await readJsonBody(req).catch(() => ({}))
      const text = typeof body.text === 'string' ? body.text : ''
      const isSpeaking = Boolean(body.isSpeaking)
      const isThinking = Boolean(body.isThinking)
      const decision =
        typeof amadeus.evaluateSemanticBargeIn === 'function'
          ? amadeus.evaluateSemanticBargeIn({ text, isSpeaking, isThinking })
          : { decision: text.trim() ? 'interrupt-and-respond' : 'ignore-backchannel', shouldInterrupt: Boolean(text.trim() && isSpeaking), shouldSendTurn: Boolean(text.trim()), reason: 'fallback' }
      sendJson(res, 200, { ok: true, ...decision })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh-models') {
      const models = await listDshModelsSafe()
      const preferred = chooseDefaultDshModel(models)
      const visionPreferred = chooseVisionDshModel(models)
      sendJson(res, 200, {
        ok: true,
        available: models.length > 0,
        models,
        defaultSelection: preferred ? { provider: preferred.provider, model: preferred.model } : null,
        visionSelection: visionPreferred ? { provider: visionPreferred.provider, model: visionPreferred.model } : null,
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/workspaces') {
      const workspaces = listDshWorkspacesSafe({ includeAll: true })
      const sessions = typeof amadeus.listDshSessions === 'function' ? [...(await amadeus.listDshSessions())] : []
      const tasks = listDshTasksSafe()
      sendJson(res, 200, {
        ok: true,
        capable: typeof amadeus.dispatchDshTask === 'function',
        workspaces,
        sessions,
        tasks,
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/session-permission') {
      const sid = String(urlObj.searchParams.get('sessionId') || '').trim()
      if (!sid) {
        sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        return
      }
      const perm =
        typeof amadeus.readSessionPermissionState === 'function'
          ? amadeus.readSessionPermissionState(sid)
          : { supported: false, preset: null, sandboxMode: null, approvalPolicy: null, pendingApprovalCount: 0, reason: 'unsupported' }
      sendJson(res, 200, { ok: true, sessionId: sid, permissionState: perm })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/permissions') {
      const cat =
        typeof amadeus.getPermissionCatalog === 'function'
          ? amadeus.getPermissionCatalog()
          : { supported: false, defaultPreset: null, amadeusPreset: persistedSettings.amadeusPermissionPreset || 'workspace-write', options: [], defaultOptions: [], reason: 'unsupported' }
      const sid = String(urlObj.searchParams.get('sessionId') || '').trim()
      const sessionPermission =
        sid && typeof amadeus.readSessionPermissionState === 'function'
          ? amadeus.readSessionPermissionState(sid)
          : null
      sendJson(res, 200, {
        ok: true,
        ...cat,
        ...(sessionPermission ? { sessionId: sid, sessionPermission } : {}),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/permissions') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const preset = typeof body.preset === 'string' ? body.preset.trim() : ''
      if (!preset) {
        sendJson(res, 400, { ok: false, error: 'preset is required' })
        return
      }
      if (body.target === 'session' || (typeof body.sessionId === 'string' && body.sessionId.trim())) {
        const sid = String(body.sessionId || '').trim()
        if (typeof amadeus.setSessionPermissionPreset !== 'function') {
          sendJson(res, 501, { ok: false, code: 'unsupported', error: 'setSessionPermissionPreset unsupported' })
          return
        }
        const out = amadeus.setSessionPermissionPreset(sid, preset)
        broadcastEvent('state', buildSanitizedState())
        sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
        return
      }
      if (typeof amadeus.setAmadeusPermissionPreset !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'setAmadeusPermissionPreset unsupported' })
        return
      }
      const out = amadeus.setAmadeusPermissionPreset(preset)
      if (out.ok) {
        const saved = await persistSettingsWithHost({ ...persistedSettings, amadeusPermissionPreset: preset })
        persistedSettings = saved.settings
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : 400, { ...out, catalog: amadeus.getPermissionCatalog?.() })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/approvals') {
      const approvals =
        typeof amadeus.listPendingApprovals === 'function' ? [...amadeus.listPendingApprovals()] : []
      sendJson(res, 200, { ok: true, approvals })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/approvals/resolve') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : ''
      const rawDecision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : ''
      const decision =
        rawDecision === 'approve' || rawDecision === 'allow'
          ? 'approve'
          : rawDecision === 'modify' || rawDecision === 'steer'
            ? 'modify'
            : rawDecision === 'deny' || rawDecision === 'reject' || rawDecision === 'cancel'
              ? 'deny'
              : ''
      if (!approvalId || !decision) {
        sendJson(res, 400, { ok: false, error: 'approvalId and decision (approve|modify|deny) are required' })
        return
      }
      if (typeof amadeus.resolvePendingApproval !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'resolvePendingApproval unsupported' })
        return
      }
      const resolved = await amadeus.resolvePendingApproval({
        approvalId,
        decision,
        ...(typeof body.steerText === 'string' && body.steerText.trim() ? { steerText: body.steerText.trim() } : {}),
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, resolved.ok ? 200 : resolved.code === 'not-found' ? 404 : 409, resolved)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/timeline') {
      const sid = String(urlObj.searchParams.get('sessionId') || '').trim() || null
      if (typeof amadeus.readSessionTimeline !== 'function') {
        sendJson(res, 200, { ok: true, supported: false, sessionId: sid, trees: [], annotations: [], activeTreeId: null, reports: [], error: null })
        return
      }
      const tl = amadeus.readSessionTimeline(sid)
      const bySession = {}
      const activeTaskSids = new Set(listDshTasksSafe().slice(0, 6).map((t) => t.sessionId))
      if (sid) activeTaskSids.add(sid)
      for (const s of activeTaskSids) {
        const view = amadeus.readSessionTimeline(s)
        if (view.supported && (view.trees.length > 0 || s === sid)) {
          bySession[s] = view
        }
      }
      sendJson(res, 200, { ok: true, ...tl, bySession })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/tasks') {
      sendJson(res, 200, {
        ok: true,
        tasks: listDshTasksSafe(),
        concurrency:
          typeof amadeus.getConcurrencyStatus === 'function'
            ? amadeus.getConcurrencyStatus()
            : { activeCount: 0, maxConcurrent: 4, runningSessionIds: [], queuedCount: 0, runningCount: 0 },
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/search') {
      const body = await readJsonBody(req).catch(() => ({}))
      const query = typeof body.query === 'string' ? body.query.trim() : ''
      const hits =
        query && typeof amadeus.searchDshSessions === 'function'
          ? [...(await amadeus.searchDshSessions(query))]
          : []
      sendJson(res, 200, { ok: true, query, items: hits })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/tasks') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.dispatchDshTask !== 'function') {
        sendJson(res, 503, { ok: false, error: 'DSH work bridge unavailable in this profile' })
        return
      }
      const promptText = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (!promptText) {
        sendJson(res, 400, { ok: false, error: 'prompt is required' })
        return
      }
      const dshModels = await listDshModelsSafe()
      cachedDshModelsForRouter = dshModels
      const isReuseExisting = typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      const routeDecision = !isReuseExisting
        ? subagentModelRouter.routeModel({
            prompt: promptText,
            title: typeof body.title === 'string' ? body.title : '',
            complexityHint: typeof body.complexityHint === 'string' ? body.complexityHint : '',
            requestedProvider: typeof body.provider === 'string' ? body.provider : '',
            requestedModel: typeof body.model === 'string' ? body.model : '',
          })
        : null
      const preferred =
        routeDecision?.ok && routeDecision.routedModel
          ? routeDecision.routedModel
          : chooseDefaultDshModel(dshModels)
      let resolvedWsId = typeof body.workspaceId === 'string' && body.workspaceId ? body.workspaceId : ''
      if (!resolvedWsId && typeof body.workspace === 'string' && body.workspace.trim()) {
        const q = body.workspace.trim().toLowerCase()
        const wsList = typeof amadeus.listDshWorkspaces === 'function' ? amadeus.listDshWorkspaces() : []
        const hit = wsList.find(
          (w) =>
            String(w.title || '').toLowerCase().includes(q) ||
            String(w.path || '').toLowerCase().includes(q) ||
            String(w.id || '') === body.workspace.trim(),
        )
        if (hit) resolvedWsId = hit.id
      }
      const dispatched = await amadeus.dispatchDshTask({
        ...(resolvedWsId ? { workspaceId: resolvedWsId } : {}),
        ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd } : {}),
        ...(typeof body.sessionId === 'string' && body.sessionId ? { sessionId: body.sessionId } : {}),
        ...(typeof body.sessionMode === 'string' && body.sessionMode.trim() ? { sessionMode: body.sessionMode.trim() } : {}),
        ...(typeof body.topologyId === 'string' && body.topologyId.trim() ? { topologyId: body.topologyId.trim() } : {}),
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : promptText.slice(0, 32),
        prompt: promptText,
        ...(preferred ? { provider: preferred.provider, model: preferred.model } : {}),
        generation: amadeus.currentGeneration(),
      })
      if (!dispatched.ok) {
        sendJson(res, 502, dispatched)
        return
      }
      if (isReuseExisting && typeof body.sessionId === 'string' && body.sessionId) ephemeralSessionRegistry.touchActivity(body.sessionId)
      if (!isReuseExisting && dispatched.value?.sessionId) {
        if (preferred && typeof amadeus.configureDshSession === 'function') {
          await amadeus.configureDshSession({
            sessionId: dispatched.value.sessionId,
            provider: preferred.provider,
            model: preferred.model,
            isReusedSession: false,
          }).catch(() => {})
        }
        if (body.ephemeral === true || body.origin === 'amadeus-temp') {
          ephemeralSessionRegistry.registerEphemeral({
            sessionId: dispatched.value.sessionId,
            taskId: dispatched.value.taskId,
            title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : promptText.slice(0, 48),
            workspaceId: dispatched.value.workspaceId || resolvedWsId || null,
            routedModel: preferred || null,
            routingReason: routeDecision?.routingReason || 'dsh-task-pool-route',
            complexity: routeDecision?.complexity || 'standard',
            poolSource: routeDecision?.poolSource || 'dsh-native',
            rejectedRequestedModel: routeDecision?.rejectedRequestedModel || null,
          })
        }
      }
      sendJson(res, 200, {
        ok: true,
        task: dispatched.value,
        routedModel: preferred || null,
        routingReason: routeDecision?.routingReason || '',
        rejectedRequestedModel: routeDecision?.rejectedRequestedModel || null,
        ephemeral: Boolean(!isReuseExisting && (body.ephemeral === true || body.origin === 'amadeus-temp')),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/tasks/cancel') {
      const body = await readJsonBody(req).catch(() => ({}))
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
      if (!taskId || typeof amadeus.cancelDshTask !== 'function') {
        sendJson(res, 400, { ok: false, error: 'taskId is required' })
        return
      }
      const cancelled = amadeus.cancelDshTask(taskId)
      if (!cancelled.ok) {
        sendJson(res, 404, cancelled)
        return
      }
      broadcastEvent('barge_in', {
        reason: `cancel-dsh-task:${taskId}`,
        nextGeneration: amadeus.currentGeneration(),
        receipts: cancelled.receipts,
        recordedAt: Date.now(),
      })
      sendJson(res, 200, cancelled)
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/tasks/steer') {
      const body = await readJsonBody(req).catch(() => ({}))
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!text || typeof amadeus.steerDshTask !== 'function') {
        sendJson(res, 400, { ok: false, error: 'text is required and steerDshTask must be available' })
        return
      }
      const steered = await amadeus.steerDshTask({
        ...(typeof body.taskId === 'string' && body.taskId ? { taskId: body.taskId } : {}),
        ...(typeof body.sessionId === 'string' && body.sessionId ? { sessionId: body.sessionId } : {}),
        text,
      })
      if (!steered.ok) {
        sendJson(res, 502, steered)
        return
      }
      sendJson(res, 200, { ok: true, task: steered.value })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/active-session') {
      const body = await readJsonBody(req).catch(() => ({}))
      const sid = typeof body.sessionId === 'string' ? body.sessionId.trim() : null
      if (typeof amadeus.setActiveClientSessionId === 'function') {
        amadeus.setActiveClientSessionId(sid)
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, activeClientSessionId: sid })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/session-tail') {
      const sid = urlObj.searchParams.get('sessionId') || ''
      const maxM = Math.min(16, Math.max(1, Number(urlObj.searchParams.get('maxMessages')) || 8))
      if (!sid || typeof amadeus.readDshSessionTail !== 'function') {
        sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        return
      }
      const tail = await amadeus.readDshSessionTail(sid, maxM)
      sendJson(res, tail.ok ? 200 : 404, tail)
      return
    }

    if (req.method === 'GET' && pathname === '/api/workspace/shared') {
      const snap =
        typeof amadeus.readSharedWorkspaceSnapshot === 'function' ? amadeus.readSharedWorkspaceSnapshot() : null
      sendJson(res, 200, { ok: Boolean(snap), sharedWorkspace: snap, routeTelemetry: lastRouteTelemetry })
      return
    }

    if (req.method === 'GET' && pathname === '/api/workspace/live') {
      const snap =
        typeof amadeus.readSharedWorkspaceSnapshot === 'function' ? amadeus.readSharedWorkspaceSnapshot() : null
      sendJson(res, 200, {
        ok: Boolean(snap),
        frameRevision: snap?.frameRevision ?? 0,
        focus: snap?.focus ?? [],
        peripheral: snap?.peripheral ?? [],
        conflicts: snap?.conflicts ?? [],
        intents: snap?.intents ?? [],
        liveActivities: snap?.liveActivities ?? [],
        pendingCheckpoints: snap?.pendingCheckpoints ?? [],
        deliveryStats: snap?.deliveryStats ?? null,
        routeTelemetry: lastRouteTelemetry,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/checkpoint/resolve') {
      const body = await readJsonBody(req).catch(() => ({}))
      const checkpointId = typeof body.checkpointId === 'string' ? body.checkpointId.trim() : ''
      const decision =
        body.decision === 'approve' || body.decision === 'steer' || body.decision === 'cancel'
          ? body.decision
          : ''
      if (!checkpointId || !decision || typeof amadeus.resolveCheckpoint !== 'function') {
        sendJson(res, 400, { ok: false, error: 'checkpointId and valid decision (approve|steer|cancel) are required' })
        return
      }
      const resolved = await amadeus.resolveCheckpoint({
        checkpointId,
        decision,
        ...(typeof body.steerText === 'string' && body.steerText.trim() ? { steerText: body.steerText.trim() } : {}),
        ...(typeof body.expectedGeneration === 'number' && Number.isFinite(body.expectedGeneration)
          ? { expectedGeneration: body.expectedGeneration }
          : {}),
        ...(typeof body.expectedFrameRevision === 'number' && Number.isFinite(body.expectedFrameRevision)
          ? { expectedFrameRevision: body.expectedFrameRevision }
          : {}),
        ...(typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? { nowMs: body.nowMs } : {}),
      })
      broadcastEvent('state', buildSanitizedState())
      const statusCode = resolved.ok
        ? 200
        : resolved.code === 'not-found'
          ? 404
          : resolved.code === 'stale-approval' || resolved.code === 'already-resolved'
            ? 409
            : resolved.code === 'unsupported'
              ? 503
              : 400
      sendJson(res, statusCode, resolved)
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/intent/revise') {
      const body = await readJsonBody(req).catch(() => ({}))
      const goal = typeof body.goal === 'string' ? body.goal.trim() : ''
      if (!goal || typeof amadeus.reviseIntentAndSteer !== 'function') {
        sendJson(res, 400, { ok: false, error: 'goal is required' })
        return
      }
      const revised = await amadeus.reviseIntentAndSteer({
        ...(typeof body.intentId === 'string' && body.intentId ? { intentId: body.intentId } : {}),
        goal,
        ...(typeof body.sessionId === 'string' && body.sessionId ? { sessionId: body.sessionId } : {}),
        ...(typeof body.taskId === 'string' && body.taskId ? { taskId: body.taskId } : {}),
        ...(typeof body.steerText === 'string' && body.steerText ? { steerText: body.steerText } : {}),
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, revised.ok ? 200 : 400, revised)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/session-probe') {
      const sid = urlObj.searchParams.get('sessionId') || ''
      const maxM = Math.min(16, Math.max(1, Number(urlObj.searchParams.get('maxMessages')) || 8))
      if (!sid || typeof amadeus.probeSessionLive !== 'function') {
        sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        return
      }
      const probe = await amadeus.probeSessionLive(sid, maxM)
      sendJson(res, probe.ok ? 200 : 404, probe)
      return
    }

    if (req.method === 'GET' && pathname === '/api/topology/runtime') {
      sendJson(res, 200, { ok: true, ...buildTopologyRuntimeView() })
      return
    }

    /* M2-G1: Thin forwarding shell for unified AmadeusNode spotlight inspect() & control(). */
    if (req.method === 'GET' && pathname === '/api/nodes') {
      const category = urlObj.searchParams.get('category') || undefined
      const channel = urlObj.searchParams.get('channel') || undefined
      const nodes =
        typeof amadeus.listNodes === 'function'
          ? [...amadeus.listNodes({ ...(category ? { category } : {}), ...(channel ? { channel } : {}) })]
          : []
      const workerPreset =
        typeof amadeus.getWorkerPresetStatus === 'function' ? amadeus.getWorkerPresetStatus() : null
      sendJson(res, 200, { ok: true, nodes, workerPreset })
      return
    }

    if (req.method === 'POST' && pathname === '/api/nodes/inspect') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || typeof body.nodeId !== 'string' || !body.nodeId.trim()) {
        sendJson(res, 400, { ok: false, error: body.__error || 'nodeId is required' })
        return
      }
      if (typeof amadeus.inspectNode !== 'function') {
        sendJson(res, 501, { ok: false, error: 'inspectNode unsupported' })
        return
      }
      const result = await amadeus.inspectNode(body.nodeId.trim(), body.query && typeof body.query === 'object' ? body.query : {})
      sendJson(res, result.ok ? 200 : 404, result)
      return
    }

    if (req.method === 'POST' && pathname === '/api/nodes/control') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || typeof body.nodeId !== 'string' || !body.nodeId.trim() || typeof body.action !== 'string') {
        sendJson(res, 400, { ok: false, error: body.__error || 'nodeId and action are required' })
        return
      }
      if (typeof amadeus.controlNode !== 'function') {
        sendJson(res, 501, { ok: false, error: 'controlNode unsupported' })
        return
      }
      const result = await amadeus.controlNode(body.nodeId.trim(), {
        action: body.action,
        requestMessageId: typeof body.requestMessageId === 'string' && body.requestMessageId ? body.requestMessageId : `http-ctrl-${Date.now()}`,
        ...(body.cursor !== undefined ? { cursor: body.cursor } : {}),
        ...(body.policy && typeof body.policy === 'object' ? { policy: body.policy } : {}),
        ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      })
      if (body.policy && (body.policy.removeWatch || body.policy.clearWatches)) {
        purgePendingVisualProactive(body.policy.removeWatch || '')
      }
      sendJson(res, result.ok ? 200 : 400, result)
      return
    }

    if (req.method === 'POST' && pathname === '/api/channels/site/connect') {
      const body = await readJsonBody(req).catch(() => ({}))
      const result = siteChannelConnector.connect({ siteId: body.siteId, label: body.label })
      sendJson(res, result.ok ? 200 : 400, { ...result, runtime: buildTopologyRuntimeView() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/channels/site/disconnect') {
      const body = await readJsonBody(req).catch(() => ({}))
      const result = siteChannelConnector.disconnect(body.siteId)
      sendJson(res, result.ok ? 200 : 404, { ...result, runtime: buildTopologyRuntimeView() })
      return
    }

    /* M2-G1 Final Closure: Thin Host Control Plane HTTP routes (Fast-Tier & Steady-Tier shared). */
    if (req.method === 'POST' && pathname === '/api/components/register') {
      const body = await readJsonBody(req).catch(() => ({}))
      if (typeof amadeus.registerDynamicComponent !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'registerDynamicComponent unavailable' })
        return
      }
      const permissionPreset =
        (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
        persistedSettings.permissionPreset ||
        'auto'
      const allowedWorkspacePaths = listDshWorkspacesSafe()
        .map((w) => String(w?.path || '').trim())
        .filter(Boolean)
      const spec = { ...body }
      delete spec.approved
      delete spec.hostApprovalVerified
      const out = amadeus.registerDynamicComponent(spec, {
        permissionPreset,
        createdBy: body.createdBy === 'user' || body.createdBy === 'config' ? body.createdBy : 'model',
        hostApprovalVerified: false,
        allowedWorkspacePaths,
      })
      if (out?.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out?.ok ? 200 : out?.code === 'approval-required' ? 403 : 422, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/components/unregister') {
      const body = await readJsonBody(req).catch(() => ({}))
      const capabilityId = typeof body.capabilityId === 'string' ? body.capabilityId.trim() : ''
      if (!capabilityId || typeof amadeus.unregisterDynamicComponent !== 'function') {
        sendJson(res, 400, { ok: false, code: 'invalid-spec', error: 'capabilityId is required' })
        return
      }
      const out = await amadeus.unregisterDynamicComponent(capabilityId, {
        ...(typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason.trim() } : {}),
      })
      if (out?.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out?.ok ? 200 : 404, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/submit') {
      const body = await readJsonBody(req).catch(() => ({}))
      if (typeof amadeus.submitDynamicTopology !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'submitDynamicTopology unavailable' })
        return
      }
      const clean = { ...body }
      delete clean.approved
      delete clean.hostApprovalVerified
      const allowedWorkspaceIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
        ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
        : []
      const permissionPreset =
        (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
        persistedSettings.permissionPreset ||
        'auto'
      const defaultWsPick = resolveAllowedWorkspace(persistedSettings.defaultWorkspaceId || null)
      const defaultWorkspaceId = defaultWsPick?.ok && defaultWsPick.workspace?.id ? defaultWsPick.workspace.id : null
      const out = await amadeus.submitDynamicTopology({
        ...clean,
        permissionPreset,
        approved: false,
        hostApprovalVerified: false,
        ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
        ...(allowedWorkspaceIds.length > 0 ? { allowedWorkspaceIds } : {}),
        createdBy: body.createdBy === 'user' || body.createdBy === 'config' ? body.createdBy : 'model',
      })
      if (out?.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out?.ok ? 200 : out?.code === 'approval-required' ? 403 : 422, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/channels/in') {
      const body = await readJsonBody(req).catch(() => ({}))
      const out = await ingestHttpChannelInBody(body)
      if (out.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.httpStatus || (out.ok ? 200 : 422), out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/language/compose') {
      const body = await readJsonBody(req).catch(() => ({}))
      const channelId = typeof body.channelId === 'string' && body.channelId.trim() ? body.channelId.trim() : 'external'
      const text = typeof body.text === 'string' ? body.text.trim() : typeof body.prompt === 'string' ? body.prompt.trim() : ''
      const trustDomain =
        typeof body.trustDomain === 'string' && body.trustDomain.trim() ? body.trustDomain.trim() : 'external-untrusted'
      const correlationId =
        typeof body.correlationId === 'string' && body.correlationId.trim() ? body.correlationId.trim() : `corr-http-lang-${Date.now()}`
      if (!text || typeof amadeus.composeChannelLanguage !== 'function') {
        sendJson(res, 400, { ok: false, error: 'text is required and composeChannelLanguage must be available' })
        return
      }
      /* Phase C0 (Rv-2): GW adopts SpeechIntent BEFORE Language composes (unless caller supplied an existing valid speechIntentId). */
      let speechIntent = body.speechIntent && typeof body.speechIntent === 'object' ? body.speechIntent : undefined
      let speechIntentId =
        typeof body.speechIntentId === 'string' && body.speechIntentId.trim() ? body.speechIntentId.trim() : undefined
      if (!speechIntent && !speechIntentId && typeof amadeus.adoptSpeechDecision === 'function') {
        const adopted = amadeus.adoptSpeechDecision({
          audienceRef: `channel:${channelId}`,
          channelId,
          trustDomain,
          purpose: typeof body.purpose === 'string' && body.purpose.trim() ? body.purpose.trim() : 'answer',
          correlationId,
          ...(typeof body.dataPurpose === 'string' && body.dataPurpose.trim() ? { dataPurpose: body.dataPurpose.trim() } : {}),
          summaryPreview: text.slice(0, 180),
        })
        if (!adopted?.ok) {
          sendJson(res, 422, { ok: false, code: adopted?.code || 'gw-unavailable', error: adopted?.message || 'GW speech decision denied' })
          return
        }
        speechIntent = adopted.value
      }
      const composed = await amadeus.composeChannelLanguage({
        channelId,
        text,
        trustDomain,
        ...(speechIntent ? { speechIntent } : {}),
        ...(speechIntentId ? { speechIntentId } : {}),
        ...(typeof body.dataPurpose === 'string' && body.dataPurpose.trim() ? { dataPurpose: body.dataPurpose.trim() } : {}),
        correlationId,
        ...(typeof body.personaTone === 'string' && body.personaTone.trim() ? { personaTone: body.personaTone.trim() } : {}),
        ...(typeof body.provider === 'string' && body.provider.trim() ? { provider: body.provider.trim() } : {}),
        ...(typeof body.model === 'string' && body.model.trim() ? { model: body.model.trim() } : {}),
      })
      sendJson(res, composed?.ok ? 200 : 422, composed)
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/invoke') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      if (!topologyId || typeof amadeus.invokeTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'topologyId is required' })
        return
      }
      const out = await amadeus.invokeTopology(
        topologyId,
        body.payload && typeof body.payload === 'object' ? body.payload : {},
        typeof body.targetNodeId === 'string' && body.targetNodeId.trim() ? { targetNodeId: body.targetNodeId.trim() } : undefined,
      )
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out?.ok ? 200 : 422, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/stop') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      if (!topologyId || typeof amadeus.stopDynamicTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'topologyId is required' })
        return
      }
      const actor =
        body.actor === 'human' || body.actor === 'background-session' || body.actor === 'model' ? body.actor : 'model'
      const out = amadeus.stopDynamicTopology({
        topologyId,
        actor,
        reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : `${actor}-http-stop`,
      })
      const drainOutcome = out?.drainPromise ? await out.drainPromise : null
      if (out?.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out?.ok ? 200 : out?.code === 'permission-denied' ? 403 : 404, {
        ...out,
        drainOutcome,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/synthesize') {
      const body = await readJsonBody(req).catch(() => ({}))
      const goal = typeof body.goal === 'string' ? body.goal.trim() : ''
      if (!goal || typeof amadeus.synthesizeConstraints !== 'function' || typeof amadeus.mountTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'goal is required and dynamic topology runtime must be active' })
        return
      }
      const activeSid =
        typeof body.targetSessionId === 'string' && body.targetSessionId.trim()
          ? body.targetSessionId.trim()
          : typeof amadeus.getActiveClientSessionId === 'function'
            ? amadeus.getActiveClientSessionId()
            : null
      const synth = amadeus.synthesizeConstraints({
        goal,
        ...(typeof body.topologyId === 'string' && body.topologyId.trim() ? { topologyId: body.topologyId.trim() } : {}),
        ...(typeof body.preferredInputCapabilityId === 'string' && body.preferredInputCapabilityId ? { preferredInputCapabilityId: body.preferredInputCapabilityId } : {}),
        ...(typeof body.preferredOutputScope === 'string' && body.preferredOutputScope ? { preferredOutputScope: body.preferredOutputScope } : {}),
        ...(typeof body.bypassDeliberation === 'boolean' ? { bypassDeliberation: body.bypassDeliberation } : {}),
        ...(typeof body.attachObserveBranch === 'boolean' ? { attachObserveBranch: body.attachObserveBranch } : {}),
        ...(typeof body.attachWorkspaceRelation === 'boolean' ? { attachWorkspaceRelation: body.attachWorkspaceRelation } : {}),
        ...(activeSid ? { targetSessionId: activeSid } : {}),
      })
      if (!synth.ok) {
        sendJson(res, 422, synth)
        return
      }
      const mountedRes = amadeus.mountTopology({
        topologyId: synth.constraints.targetPipelineId,
        label: typeof body.label === 'string' && body.label.trim() ? body.label.trim() : goal.slice(0, 48),
        constraints: synth.constraints,
      })
      if (!mountedRes.ok) {
        sendJson(res, 422, { ...mountedRes, reasoning: synth.reasoning })
        return
      }
      let savedTemplate = null
      if (body.saveAsTemplate && typeof amadeus.saveTopologyTemplate === 'function') {
        savedTemplate = amadeus.saveTopologyTemplate({
          label: mountedRes.topology.label,
          description: synth.reasoning,
          constraints: mountedRes.topology.constraints,
          sourceTopologyId: mountedRes.topology.topologyId,
        })
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: true,
        reasoning: synth.reasoning,
        topology: formatMountedTopology(mountedRes.topology),
        receipts: mountedRes.receipts,
        savedTemplate,
        runtime: buildTopologyRuntimeView(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/amend') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      const expectedRevision = Number(body.expectedRevision)
      if (Array.isArray(body.nodes) && body.nodes.length > 0 && typeof amadeus.amendDynamicTopology === 'function') {
        const clean = { ...body }
        delete clean.approved
        delete clean.hostApprovalVerified
        const allowedWorkspaceIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
          ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
          : []
        const permissionPreset =
          (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
          persistedSettings.permissionPreset ||
          'auto'
        const defaultWsPick = resolveAllowedWorkspace(persistedSettings.defaultWorkspaceId || null)
        const defaultWorkspaceId = defaultWsPick?.ok && defaultWsPick.workspace?.id ? defaultWsPick.workspace.id : null
        const out = await amadeus.amendDynamicTopology({
          ...clean,
          topologyId,
          expectedRevision,
          permissionPreset,
          approved: false,
          hostApprovalVerified: false,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
          ...(allowedWorkspaceIds.length > 0 ? { allowedWorkspaceIds } : {}),
          createdBy: body.createdBy === 'user' || body.createdBy === 'config' ? body.createdBy : 'model',
        })
        if (out?.ok) broadcastEvent('state', buildSanitizedState())
        sendJson(res, out?.ok ? 200 : out?.code === 'revision-mismatch' ? 409 : out?.code === 'approval-required' ? 403 : 422, out)
        return
      }
      const goal = typeof body.goal === 'string' ? body.goal.trim() : ''
      if (!topologyId || !Number.isSafeInteger(expectedRevision) || !goal || typeof amadeus.amendTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'topologyId, expectedRevision, and goal are required' })
        return
      }
      const activeSid =
        typeof amadeus.getActiveClientSessionId === 'function' ? amadeus.getActiveClientSessionId() : null
      const synth = amadeus.synthesizeConstraints({
        goal,
        topologyId,
        ...(typeof body.bypassDeliberation === 'boolean' ? { bypassDeliberation: body.bypassDeliberation } : {}),
        ...(typeof body.attachObserveBranch === 'boolean' ? { attachObserveBranch: body.attachObserveBranch } : {}),
        ...(typeof body.attachWorkspaceRelation === 'boolean' ? { attachWorkspaceRelation: body.attachWorkspaceRelation } : {}),
        ...(activeSid ? { targetSessionId: activeSid } : {}),
      })
      if (!synth.ok) {
        sendJson(res, 422, synth)
        return
      }
      const amended = amadeus.amendTopology({
        topologyId,
        expectedRevision,
        label: typeof body.label === 'string' && body.label.trim() ? body.label.trim() : goal.slice(0, 48),
        nextConstraints: synth.constraints,
      })
      if (!amended.ok) {
        sendJson(res, amended.code === 'revision-mismatch' ? 409 : 422, amended)
        return
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: true,
        reasoning: synth.reasoning,
        previousRevision: amended.previousRevision,
        topology: formatMountedTopology(amended.topology),
        receipts: amended.receipts,
        runtime: buildTopologyRuntimeView(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/unmount') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      if (!topologyId || typeof amadeus.unmountTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'topologyId is required' })
        return
      }
      const resUnmount = amadeus.unmountTopology(topologyId)
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, resUnmount.ok ? 200 : 404, { ...resUnmount, runtime: buildTopologyRuntimeView() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/execute') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim() : '测试动态拓扑消息'
      if (!topologyId || typeof amadeus.executeMountedTopology !== 'function') {
        sendJson(res, 400, { ok: false, error: 'topologyId is required' })
        return
      }
      const topo = typeof amadeus.getMountedTopology === 'function' ? amadeus.getMountedTopology(topologyId) : null
      if (topo) {
        for (const cap of topo.selectedCapabilities) {
          const m = /^cap\.site\.([^.]+)\.in$/.exec(cap)
          if (m && dynamicSiteChannels.has(m[1])) {
            dynamicSiteChannels.get(m[1]).setPendingInbound({ text, emotionHint: 'smile' })
          }
        }
      }
      const execRes = await amadeus.executeMountedTopology(topologyId, body.initialInputs || {})
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, execRes.ok ? 200 : 422, { ...execRes, runtime: buildTopologyRuntimeView() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/templates/save') {
      const body = await readJsonBody(req).catch(() => ({}))
      const topologyId = typeof body.topologyId === 'string' ? body.topologyId.trim() : ''
      const topo = topologyId && typeof amadeus.getMountedTopology === 'function' ? amadeus.getMountedTopology(topologyId) : null
      if (!topo || typeof amadeus.saveTopologyTemplate !== 'function') {
        sendJson(res, 404, { ok: false, error: 'mounted topology not found' })
        return
      }
      const tpl = amadeus.saveTopologyTemplate({
        label: typeof body.label === 'string' && body.label.trim() ? body.label.trim() : topo.label,
        description: `${topo.selectedCapabilities.join(' -> ')}`,
        constraints: topo.constraints,
        sourceTopologyId: topo.topologyId,
      })
      sendJson(res, 200, { ok: true, template: tpl, runtime: buildTopologyRuntimeView() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/topology/templates/instantiate') {
      const body = await readJsonBody(req).catch(() => ({}))
      const templateId = typeof body.templateId === 'string' ? body.templateId.trim() : ''
      const list = typeof amadeus.listTopologyTemplates === 'function' ? amadeus.listTopologyTemplates() : []
      const tpl = list.find((t) => t.templateId === templateId)
      if (!tpl || typeof amadeus.mountTopology !== 'function') {
        sendJson(res, 404, { ok: false, error: 'template not found' })
        return
      }
      const mountedRes = amadeus.mountTopology({
        topologyId: tpl.constraints.targetPipelineId,
        label: tpl.label,
        constraints: tpl.constraints,
        savedTemplateId: tpl.templateId,
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, mountedRes.ok ? 200 : 422, {
        ...mountedRes,
        ...(mountedRes.ok ? { topology: formatMountedTopology(mountedRes.topology) } : {}),
        runtime: buildTopologyRuntimeView(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/sync-recent') {
      const synced =
        typeof amadeus.syncRecentDshSessionsToWorkspace === 'function'
          ? await amadeus.syncRecentDshSessionsToWorkspace(6)
          : 0
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: true,
        synced,
        sharedWorkspace:
          typeof amadeus.readSharedWorkspaceSnapshot === 'function' ? amadeus.readSharedWorkspaceSnapshot() : null,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/publish') {
      const body = await readJsonBody(req).catch(() => ({}))
      if (typeof amadeus.publishSharedWorkspaceFact !== 'function') {
        sendJson(res, 503, { ok: false, error: 'Shared workspace publish unavailable' })
        return
      }
      const pub = amadeus.publishSharedWorkspaceFact({
        title: typeof body.title === 'string' ? body.title : '用户共享笔记',
        summary: typeof body.summary === 'string' ? body.summary : '',
        originSessionId: typeof body.originSessionId === 'string' ? body.originSessionId : 'amadeus-ui',
      })
      if (!pub.ok) {
        sendJson(res, 400, pub)
        return
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, ...pub.value })
      return
    }

    /* Read-only local Live2D runtime & model asset serving (path-traversal guarded, never copied into repo). */
    if (req.method === 'GET' && pathname.startsWith('/api/avatar-assets/vendor/')) {
      const localCfg = loadLocalConfigSafe()
      const l2d = inspectLocalLive2d(localCfg)
      if (!l2d.ready || !l2d.vendorDir) {
        sendJson(res, 404, { ok: false, error: 'Local Live2D vendor directory is not configured' })
        return
      }
      const rel = pathname.slice('/api/avatar-assets/vendor/'.length)
      const target = safeResolveUnder(l2d.vendorDir, rel)
      if (!target || !existsSync(target) || !statSync(target).isFile()) {
        sendJson(res, 404, { ok: false, error: 'Vendor asset not found' })
        return
      }
      const mime = MIME_BY_EXT[extname(target).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(readFileSync(target))
      return
    }

    if (req.method === 'GET' && pathname.startsWith('/api/avatar-assets/model/')) {
      const localCfg = loadLocalConfigSafe()
      const l2d = inspectLocalLive2d(localCfg)
      if (!l2d.ready || !l2d.modelDir) {
        sendJson(res, 404, { ok: false, error: 'Local Live2D model directory is not configured' })
        return
      }
      const rel = pathname.slice('/api/avatar-assets/model/'.length)
      const target = safeResolveUnder(l2d.modelDir, rel)
      if (!target || !existsSync(target) || !statSync(target).isFile()) {
        sendJson(res, 404, { ok: false, error: 'Model asset not found' })
        return
      }
      const mime = MIME_BY_EXT[extname(target).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(readFileSync(target))
      return
    }

    if (req.method === 'GET' && pathname === '/api/chat/history') {
      const rawLimit = Number(urlObj.searchParams.get('limit'))
      const entries =
        Number.isFinite(rawLimit) && rawLimit > 0 ? chatLedger.list(Math.min(500, Math.floor(rawLimit))) : chatLedger.list()
      sendJson(res, 200, {
        ok: true,
        ledgerPath: chatLedger.path,
        count: entries.length,
        entries,
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/memory/context') {
      const q = urlObj.searchParams.get('q') || ''
      const rawLimit = Number(urlObj.searchParams.get('rawLimit')) || 28
      const recallLimit = Number(urlObj.searchParams.get('recallLimit')) || 6
      const tiered = chatLedger.buildTieredContext({ query: q, rawLimit, recallLimit })
      sendJson(res, 200, {
        ok: true,
        ledgerPath: chatLedger.path,
        restoredFocusCount,
        ...tiered,
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/knowledge') {
      sendJson(res, 200, {
        ok: true,
        ...knowledgeIndex.snapshot(),
        explorer: proactiveExplorer.status(),
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/knowledge/query') {
      const q = urlObj.searchParams.get('q') || ''
      const workspaceId = urlObj.searchParams.get('workspaceId') || null
      const limit = Number(urlObj.searchParams.get('limit')) || 8
      const out = knowledgeIndex.queryKnowledge({ query: q, workspaceId, limit })
      sendJson(res, 200, { ok: true, ...out })
      return
    }

    if (req.method === 'POST' && pathname === '/api/knowledge/user-model') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const saved = knowledgeIndex.upsertUserFact(body)
      if (!saved) {
        sendJson(res, 400, { ok: false, error: 'key and value are required' })
        return
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, fact: saved })
      return
    }

    if (req.method === 'POST' && pathname === '/api/knowledge/explore') {
      const body = await readJsonBody(req).catch(() => ({}))
      const out = await proactiveExplorer.exploreOnce({
        force: body.force !== false,
        deep: body.deep !== false,
        workspaceIds: Array.isArray(body.workspaceIds) ? body.workspaceIds : null,
        focusTopic: typeof body.focusTopic === 'string' ? body.focusTopic : '',
        maxWorkspaces: Number(body.maxWorkspaces) || 6,
        maxSessions: Number(body.maxSessions) || 20,
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/react/events') {
      sendJson(res, 200, {
        ok: true,
        count: cognitiveEventLog.length,
        events: [...cognitiveEventLog],
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/audio/echo-ref') {
      const body = await readJsonBody(req).catch(() => ({}))
      registerTtsEchoRef({
        speechText: typeof body.speechText === 'string' ? body.speechText : typeof body.text === 'string' ? body.text : '',
        subtitleText: typeof body.subtitleText === 'string' ? body.subtitleText : '',
        durationMs: Number(body.durationMs) || 3500,
      })
      sendJson(res, 200, { ok: true, activeRefs: antiNoisePipeline.echoSnapshot().activeRefs })
      return
    }

    if (req.method === 'GET' && pathname === '/api/sensory/proactive-log') {
      sendJson(res, 200, {
        ok: true,
        count: sensoryProactiveLog.length,
        entries: [...sensoryProactiveLog],
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/react/goals') {
      sendJson(res, 200, {
        ok: Boolean(asyncReactEngine),
        goals: asyncReactEngine ? asyncReactEngine.listGoals() : [],
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/react/goals') {
      if (!asyncReactEngine) {
        sendJson(res, 503, { ok: false, error: 'async-react-engine-unavailable' })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const objective = String(body.objective || body.prompt || body.title || '').trim()
      if (!objective) {
        sendJson(res, 400, { ok: false, error: 'objective is required' })
        return
      }
      /* R-5 Mechanical Guard: reject spawning a new ReAct goal to stop/cancel existing plans/sessions! */
      if (isCancelOrStopGoalIntent(body.title || objective, objective)) {
        sendJson(res, 400, {
          ok: false,
          code: 'cancel-must-not-spawn-session',
          error: 'R-5 机械守卫：禁止为取消/停止已有任务创建新的 ReAct 计划或会话，请调用 /api/control/cancel-goal-and-sessions。',
        })
        return
      }
      const rawSteps =
        Array.isArray(body.steps) && body.steps.length > 0
          ? body.steps.map((s, idx) => ({
              title: String(s.title || `步骤${idx + 1}`).slice(0, 120),
              kind: ['worker-session', 'read-session', 'query-knowledge', 'explore-workspace', 'deep-explore', 'verify', 'synthesize'].includes(s.kind)
                ? s.kind
                : 'worker-session',
              prompt: String(s.prompt || objective),
              targetSessionId: s.targetSessionId || s.sessionId || null,
              targetWorkspaceId: s.targetWorkspaceId || s.workspaceId || body.workspaceId || null,
            }))
          : [
              { title: '步骤1-调研现状', kind: 'worker-session', prompt: `先调研当前状态与背景：${objective}`, targetWorkspaceId: body.workspaceId || null },
              { title: '步骤2-执行操作', kind: 'worker-session', prompt: `依据调研结果执行目标操作：${objective}`, targetWorkspaceId: body.workspaceId || null },
              { title: '步骤3-验证结果', kind: 'verify', prompt: `验证执行结果并整理清晰结论：${objective}`, targetWorkspaceId: body.workspaceId || null },
            ]
      const pref = ['default', 'every-step', 'final-only', 'custom'].includes(body.reportingPreference)
        ? body.reportingPreference
        : 'default'
      const goal = asyncReactEngine.createGoal({
        title: String(body.title || objective.slice(0, 48)),
        objective,
        source: ['user', 'sensory', 'explorer', 'system'].includes(body.source) ? body.source : 'user',
        workspaceId: typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : persistedSettings.defaultWorkspaceId || null,
        maxSteps: Number(body.maxSteps) || 6,
        reportingPreference: pref,
        reportingNote: typeof body.reportingNote === 'string' ? body.reportingNote : null,
        steps: rawSteps,
      })
      sendJson(res, 200, { ok: true, goal })
      return
    }

    if (pathname.startsWith('/api/react/goals/')) {
      if (!asyncReactEngine) {
        sendJson(res, 503, { ok: false, error: 'async-react-engine-unavailable' })
        return
      }
      const tail = pathname.slice('/api/react/goals/'.length)
      const parts = tail.split('/').filter(Boolean)
      const targetGoalId = decodeURIComponent(parts[0] || '')
      if (req.method === 'GET' && parts.length === 1) {
        const goal = asyncReactEngine.getGoal(targetGoalId)
        sendJson(res, goal ? 200 : 404, goal ? { ok: true, goal } : { ok: false, error: 'goal-not-found' })
        return
      }
      if (req.method === 'POST' && parts.length === 2 && parts[1] === 'verify-resume') {
        const goal = await asyncReactEngine.verifyAndResumeGoal(targetGoalId)
        sendJson(res, goal ? 200 : 404, goal ? { ok: true, goal } : { ok: false, error: 'goal-not-found' })
        return
      }
      if (req.method === 'POST' && parts.length === 2 && parts[1] === 'cancel') {
        const body = await readJsonBody(req).catch(() => ({}))
        const goal = asyncReactEngine.cancelGoal(targetGoalId, typeof body.reason === 'string' ? body.reason : 'cancelled-by-user')
        sendJson(res, goal ? 200 : 404, goal ? { ok: true, goal } : { ok: false, error: 'goal-not-found' })
        return
      }
    }

    if (req.method === 'POST' && pathname === '/api/avatar/action') {
      const body = await readJsonBody(req).catch(() => ({}))
      const action = dispatchAvatarAction(body)
      sendJson(res, 200, { ok: true, ...action })
      return
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      req.setTimeout?.(0)
      res.setTimeout?.(0)
      if (outboxScheduler) outboxScheduler.notifyReconnected()
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      })
      sseClients.add(res)
      ensureSseHeartbeat()
      const rawSince = req.headers['last-event-id'] ?? urlObj.searchParams.get('sinceSeq')
      const sinceSeq = rawSince !== null && rawSince !== undefined && String(rawSince).trim() !== '' ? Number(rawSince) : 0
      if (Number.isInteger(sinceSeq) && sinceSeq > 0) {
        const replay = replayBridgeEventsSince(sinceSeq)
        if (replay.cursorGap) {
          writeSse(res, 'cursor_gap', { cursorGap: true, sinceSeq, earliestSeq: replay.earliestSeq, latestSeq: replay.latestSeq })
          const snap = publishBridgeEvent('state', buildSanitizedState())
          writeSse(res, 'state', snap.payload, snap.seq)
        } else {
          let sentState = false
          for (const ev of replay.events) {
            writeSse(res, ev.eventName, ev.payload, ev.seq)
            if (ev.eventName === 'state') sentState = true
          }
          if (!sentState) writeSse(res, 'state', buildSanitizedState(), getLatestEventSeq() || 1)
        }
      } else {
        const curSeq = getLatestEventSeq()
        const snapState = buildSanitizedState()
        const initSeq = curSeq > 0 ? curSeq : publishBridgeEvent('state', snapState).seq
        writeSse(res, 'state', snapState, initSeq)
      }
      const detachSse = () => {
        sseClients.delete(res)
        if (sseClients.size === 0) stopSseHeartbeat()
      }
      req.on('close', detachSse)
      res.on('close', detachSse)
      res.on('error', detachSse)
      return
    }

    if (req.method === 'POST' && pathname === '/api/playback/progress') {
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      if (!turnManager || typeof turnManager.recordPlaybackProgress !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-turn-manager bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const prog = turnManager.recordPlaybackProgress(body)
      if (typeof body.speaking === 'boolean' && prog.code !== 'stale-generation') {
        foregroundPlaybackActive = body.speaking
        foregroundPlaybackUpdatedAt = body.speaking ? Date.now() : 0
        if (!body.speaking) {
          vocalPropSpeakingSince = 0
          void drainDeferredWorkspaceSpeechIfIdle()
          if (outboxScheduler && humanTurnPendingCount === 0 && activeControllers.size === 0) outboxScheduler.notifyUserIdle()
        }
      }
      if (typeof amadeus.reportVocalPlaybackCursor === 'function') {
        if (body.speaking === false && prog.code !== 'stale-generation') {
          amadeus.reportVocalPlaybackCursor({ ...body, speaking: false })
        } else if (prog.ok) {
          amadeus.reportVocalPlaybackCursor({
            ...body,
            speaking: body.speaking !== false,
            playedText: typeof prog.playedPrefix === 'string' && prog.playedPrefix ? prog.playedPrefix : body.playedText,
          })
        }
      }
      if (body.speaking === false) {
        void drainPendingVisualProactive()
      }
      sendJson(res, prog.ok ? 200 : prog.code === 'stale-generation' ? 409 : 400, prog)
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/duplex-mode') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const mode = body.mode === 'simultaneous-overlap' || body.duplexStreamMode === 'simultaneous-overlap' ? 'simultaneous-overlap' : 'normal'
      const out = setDuplexStreamMode(mode, typeof body.reason === 'string' ? body.reason : 'api-duplex-mode')
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/durable/works') {
      const works = durableExecutionStore ? durableExecutionStore.listWorks({ includeEnded: true }) : []
      const outbox = durableExecutionStore ? durableExecutionStore.listOutbox({ status: 'all' }) : []
      const summary = durableExecutionStore ? durableExecutionStore.formatWorkspaceSummary() : null
      sendJson(res, 200, { ok: true, works, outbox, summary })
      return
    }

    if (req.method === 'GET' && pathname === '/api/recovery/health') {
      const health =
        typeof amadeus.getRecoveryHealthSnapshot === 'function'
          ? amadeus.getRecoveryHealthSnapshot()
          : { ok: true, activeRecoveries: 0, failedCount: 0, sessions: [], recentFailovers: [], updatedAt: Date.now() }
      sendJson(res, 200, { ok: true, health })
      return
    }

    if (req.method === 'GET' && pathname === '/api/llm/traffic') {
      const traffic =
        typeof amadeus.getLlmTrafficSnapshot === 'function'
          ? amadeus.getLlmTrafficSnapshot()
          : { windowMs: 60_000, total: 0, ok: 0, rateLimited429: 0, error: 0, byCaller: {}, byModel: {}, throttledProviders: [], sampledAt: Date.now() }
      sendJson(res, 200, { ok: true, traffic })
      return
    }

    if (req.method === 'POST' && pathname === '/api/durable/works/retry') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const workId = typeof body.workId === 'string' ? body.workId.trim() : ''
      if (!workId || !durableExecutionStore) {
        sendJson(res, 400, { ok: false, error: 'missing workId or durable store unavailable' })
        return
      }
      const updated = durableExecutionStore.retryWork(workId)
      if (!updated) {
        sendJson(res, 404, { ok: false, error: `durable work not found: ${workId}` })
        return
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, work: updated })
      return
    }

    if (req.method === 'POST' && pathname === '/api/durable/works/human-message') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const workId = typeof body.workId === 'string' ? body.workId.trim() : ''
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!workId || !text || !durableExecutionStore) {
        sendJson(res, 400, { ok: false, error: 'missing workId/text or durable store unavailable' })
        return
      }
      const updated = durableExecutionStore.deliverHumanMessage(workId, text)
      if (!updated) {
        sendJson(res, 404, { ok: false, error: `durable work not found: ${workId}` })
        return
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, work: updated })
      return
    }

    if (req.method === 'POST' && pathname === '/api/turn/arbitrate') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const incomingText = typeof body.text === 'string' ? body.text.trim() : ''
      const inputChannel = body.inputChannel === 'text' ? 'text' : 'voice'
      if (!incomingText) {
        sendJson(res, 200, {
          ok: true,
          decision: 'append-stream',
          legacyDecision: 'continue-and-feed',
          inputChannel,
          shouldInterrupt: false,
          feedToPipeline: false,
          mergeWithPending: false,
          waitForClauseEnd: false,
          reason: 'empty-input',
          generation: amadeus.currentGeneration(),
        })
        return
      }
      /* M2-G2 Layers 1 & 2 Anti-Noise Defense: AEC/TTS echo & near-field human voice confidence gate BEFORE model arbitration. */
      if (inputChannel === 'voice') {
        const noiseVerdict = antiNoisePipeline.evaluate({
          text: incomingText,
          rms: typeof body.rms === 'number' ? body.rms : null,
          snrDb: typeof body.snrDb === 'number' ? body.snrDb : null,
          speechConfidence: typeof body.speechConfidence === 'number' ? body.speechConfidence : null,
          isSpeaking: Boolean(body.isSpeaking),
          aecSuppressed: Boolean(body.aecSuppressed),
          echoSimilarity: typeof body.echoSimilarity === 'number' ? body.echoSimilarity : null,
        })
        if (!noiseVerdict.accepted) {
          const isNearFieldBackchannel =
            noiseVerdict.layer !== 'L1-echo' &&
            (typeof body.rms !== 'number' || body.rms >= 0.015) &&
            (typeof body.speechConfidence !== 'number' || body.speechConfidence >= 0.5) &&
            /^(?:嗯+|哦+|噢+|啊+|好|好的|对|对对|行|继续|没问题|明白|知道了|ok|okay|uh-?huh|yeah|yes|right|sure|continue|go on)[。！!.,，\s]*$/i.test(incomingText)
          const rejectDecision = isNearFieldBackchannel ? 'backchannel-continue' : 'ignore-noise'
          sendJson(res, 200, {
            ok: true,
            decision: rejectDecision,
            legacyDecision: isNearFieldBackchannel ? 'continue-and-feed' : 'ignore-noise',
            inputChannel,
            shouldInterrupt: false,
            feedToPipeline: false,
            recordToHistory: false,
            mergeWithPending: false,
            waitForClauseEnd: false,
            antiNoiseLayer: noiseVerdict.layer,
            reason: isNearFieldBackchannel ? 'backchannel-continue-no-interrupt' : noiseVerdict.reason,
            generation: amadeus.currentGeneration(),
            receipts: [],
          })
          return
        }
      }
      const wsSnap = amadeus.workspace.snapshot()
      const activeIntents = (wsSnap.intents || []).filter((i) => i.status === 'active').map((i) => i.goal).slice(-3)
      const recentChat = (typeof chatLedger.list === 'function' ? chatLedger.list(4) : [])
        .map((m) => ({ role: m.role, text: String(m.content || '').slice(0, 120) }))
      const taskContext = typeof body.taskContext === 'string' ? body.taskContext.slice(0, 320) : ''
      const isSpeaking = Boolean(body.isSpeaking)
      const isGenerating = Boolean(body.isGenerating || body.isThinking || activeControllers.size > 0)
      const playedText = typeof body.playedText === 'string' ? body.playedText.slice(0, 200) : ''
      const generatingText = typeof body.generatingText === 'string' ? body.generatingText.slice(0, 200) : ''
      const pendingQueueCount = Number(body.pendingQueueCount) || 0
      const pendingTexts = Array.isArray(body.pendingTexts) ? body.pendingTexts.map((t) => String(t || '').slice(0, 120)).slice(0, 4) : []
      const msSinceLastInput = typeof body.msSinceLastInput === 'number' ? body.msSinceLastInput : Infinity
      const simultaneousOverlap =
        Boolean(body.simultaneousOverlap) ||
        duplexStreamMode === 'simultaneous-overlap' ||
        /simultaneous-overlap|同声传译|实时口译|同传|边听边译|连续口述/i.test(`${taskContext} ${activeIntents.join(' ')}`)

      /* R-5 Mechanical emergency stop ALWAYS takes immediate precedence over model judgement
       * (in simultaneous-overlap mode, only standalone short stop commands <=12 chars trigger emergency stop so
       * source-language sentences containing "stop" like "We must stop ignoring..." are NEVER cut!). */
      const safety =
        typeof amadeus.evaluateMechanicalSafetyGate === 'function'
          ? amadeus.evaluateMechanicalSafetyGate({ text: incomingText })
          : { action: 'delegate' }
      const isStandaloneStop =
        /^(停|停下|停一下|立刻停止|闭嘴|别说了|不要说了|停止播报|stop|stop now|cancel)[。！!.,，\s]*$/i.test(incomingText)
      if ((!simultaneousOverlap || incomingText.length <= 12) && (safety.action === 'emergency-stop' || isStandaloneStop)) {
        const barge = triggerBargeIn('mechanical-emergency-stop')
        sendJson(res, 200, {
          ok: true,
          decision: 'interrupt-and-pivot',
          legacyDecision: 'barge-in-interrupt',
          inputChannel,
          shouldInterrupt: true,
          feedToPipeline: false,
          mergeWithPending: false,
          waitForClauseEnd: false,
          reason: 'r5-mechanical-emergency-stop',
          generation: barge.nextGeneration,
          receipts: barge.receipts,
        })
        return
      }
      const activeReactCount = asyncReactEngine
        ? asyncReactEngine.listGoals().filter((g) => !['completed', 'failed', 'cancelled'].includes(g.status)).length
        : 0
      const collaborativeTaskActive = Boolean(body.collaborativeTaskActive) || activeReactCount > 0

      const backchannelRe = /^(?:嗯+|哦+|噢+|啊+|好|好的|对|对对|行|继续|没问题|明白|知道了|ok|okay|uh-?huh|yeah|yes|right|sure|continue|go on)[。！!.,，\s]*$/i
      const isRapidShortTextBurst =
        inputChannel === 'text' &&
        ((isGenerating && !isSpeaking && !playedText.trim()) ||
          (msSinceLastInput <= 2600 && incomingText.length <= 28 && (isGenerating || pendingTexts.length > 0)))

      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      const baseline =
        turnManager && typeof turnManager.arbitrateTurn === 'function'
          ? turnManager.arbitrateTurn({
              text: incomingText,
              inputChannel,
              isSpeaking,
              isGenerating,
              playedText,
              pendingQueueCount,
              msSinceLastInput,
              pendingTextCount: pendingTexts.length,
              hasActiveStreamContext: Boolean(taskContext || activeIntents.length > 0),
              defaultYieldOnClearInput: true,
              simultaneousOverlap,
              collaborativeTaskActive,
            })
          : backchannelRe.test(incomingText)
            ? { decision: 'backchannel-continue', shouldInterrupt: false, feedToPipeline: false, mergeWithPending: false, waitForCurrent: false, reason: 'backchannel-continue-no-interrupt' }
            : isRapidShortTextBurst
              ? { decision: 'merge-pending', shouldInterrupt: false, feedToPipeline: true, mergeWithPending: true, waitForCurrent: false, reason: 'rapid-short-text-burst-merge' }
              : simultaneousOverlap
                ? { decision: 'append-stream', shouldInterrupt: false, feedToPipeline: true, mergeWithPending: false, waitForCurrent: false, reason: 'simultaneous-overlap-append-stream' }
                : collaborativeTaskActive
                  ? { decision: 'steer-active', shouldInterrupt: false, feedToPipeline: true, mergeWithPending: false, waitForCurrent: false, reason: 'collaborative-task-steer-active' }
                  : { decision: isSpeaking || isGenerating ? 'interrupt-and-pivot' : 'append-stream', shouldInterrupt: isSpeaking || isGenerating, feedToPipeline: true, mergeWithPending: false, waitForCurrent: false, reason: 'default-yield-on-clear-input' }

      const arbSys = [
        '你是 Amadeus 通用语义回合仲裁器（TurnArbitrator）。遵循「默认让权 + 3 类例外」原则：',
        '只输出严格 JSON：{"decision":"interrupt-and-pivot"|"append-stream"|"steer-active"|"queue-after-current"|"merge-pending"|"backchannel-continue"|"ignore-noise","reason":"简短原因"}',
        '重要红线：绝不可把轻微 ASR 漏字、同音错别字、口语断句或简短补充判断为 ignore-noise！宁可放行交由主脑自然回复或追问澄清，只有完全无意义的纯杂音/回声才用 ignore-noise。',
        '默认规则：正常对话下（simultaneousOverlap=false），只要用户在说话或思考期间给出清晰的新指令或补充信息（如“再补充一下/改成…”），默认立刻停下听用户说（interrupt-and-pivot）！',
        '仅以下 3 类明确例外不粗暴打断：',
        '1) append-stream：当前明确处于边听边说流式协同态（simultaneousOverlap=true，如同声传译/连续口述），绝不打断在途播报，后台并发追加下一段进播报队列；',
        '2) steer-active / merge-pending：仅当 collaborativeTaskActive=true 且用户在给后台多步任务追加细节时可用 steer-active；极短时间内连发碎片短文字合并用 merge-pending；',
        '3) ignore-noise / backchannel-continue：纯环境杂音/自回声（ignore-noise）或纯附和词如“嗯/好的/继续”（backchannel-continue），不打断、不进对话管道。',
      ].join('\n')
      const arbUser = JSON.stringify({
        arbitration: true,
        inputChannel,
        simultaneousOverlap,
        collaborativeTaskActive,
        activeIntents,
        recentChat,
        taskContext,
        playbackThreeState: {
          isSpeaking,
          isGenerating,
          playedText,
          generatingText,
          pendingQueueCount,
          pendingTexts,
          msSinceLastInput: Number.isFinite(msSinceLastInput) ? msSinceLastInput : null,
        },
        incomingText,
      })
      const skipRedundantArbLlm =
        backchannelRe.test(incomingText) || isRapidShortTextBurst || simultaneousOverlap
      const ac = new AbortController()
      const arbTimeoutMs = simultaneousOverlap ? 2000 : 1200
      const tm = setTimeout(() => ac.abort('arbitrate-timeout'), arbTimeoutMs)
      let modelRes = { ok: false, text: '', route: skipRedundantArbLlm ? 'deterministic-short-circuit' : 'fallback' }
      if (!skipRedundantArbLlm) {
        try {
          modelRes = await runBoundedModelText({
            system: arbSys,
            userText: arbUser,
            maxTokens: 140,
            llmCfg: lastLlmConfig,
            caller: 'turnArbitrator',
            priority: 'interactive-human',
            signal: ac.signal,
          })
        } catch {
          modelRes = { ok: false, text: '', route: 'fallback' }
        } finally {
          clearTimeout(tm)
        }
      } else {
        clearTimeout(tm)
      }

      const VALID_DECISIONS = ['interrupt-and-pivot', 'append-stream', 'steer-active', 'queue-after-current', 'merge-pending', 'backchannel-continue', 'ignore-noise']
      let decision = VALID_DECISIONS.includes(baseline.decision) ? baseline.decision : 'interrupt-and-pivot'
      let reason = baseline.reason || 'turn-arbitrator-baseline'
      if (modelRes.ok && modelRes.text) {
        const m = /\{[\s\S]*\}/.exec(modelRes.text)
        if (m) {
          try {
            const p = JSON.parse(m[0])
            if (VALID_DECISIONS.includes(p.decision)) {
              decision = p.decision
            } else if (p.decision === 'continue-and-feed') {
              decision = 'append-stream'
            } else if (p.decision === 'yield-after-clause') {
              decision = 'queue-after-current'
            } else if (p.decision === 'barge-in-interrupt') {
              decision = 'interrupt-and-pivot'
            }
            if (typeof p.reason === 'string' && p.reason.trim()) reason = p.reason.trim().slice(0, 140)
          } catch {}
        }
      }

      /* Deterministic safety reinforcement: rapid short text burst stays merge-pending; pure backchannel stays backchannel-continue;
       * persistent simultaneousOverlap stays append-stream (never accidentally cut in-flight translation!). */
      if (baseline.decision === 'backchannel-continue' && decision !== 'ignore-noise') {
        decision = 'backchannel-continue'
      } else if (baseline.decision === 'merge-pending' && decision !== 'interrupt-and-pivot' && decision !== 'ignore-noise') {
        decision = 'merge-pending'
      } else if (simultaneousOverlap && decision === 'interrupt-and-pivot') {
        decision = 'append-stream'
        reason = 'simultaneous-overlap-protected-append-stream'
      }

      let receipts = []
      let generation = amadeus.currentGeneration()
      if (decision === 'interrupt-and-pivot') {
        const b = triggerBargeIn('semantic-interrupt-and-pivot')
        generation = b.nextGeneration
        receipts = b.receipts
      }
      const isNonPipeline = decision === 'ignore-noise' || decision === 'backchannel-continue'
      const legacyDecision =
        decision === 'ignore-noise'
          ? 'ignore-noise'
          : decision === 'interrupt-and-pivot'
            ? 'barge-in-interrupt'
            : decision === 'queue-after-current'
              ? 'yield-after-clause'
              : 'continue-and-feed'
      const outPayload = {
        ok: true,
        decision,
        legacyDecision,
        inputChannel,
        shouldInterrupt: decision === 'interrupt-and-pivot',
        feedToPipeline: !isNonPipeline,
        recordToHistory: !isNonPipeline,
        mergeWithPending: decision === 'merge-pending',
        waitForClauseEnd: decision === 'queue-after-current',
        reason,
        modelRouteUsed: modelRes.route,
        generation,
        receipts,
      }
      broadcastEvent('turn_arbitration_decision', {
        ...outPayload,
        incomingPreview: incomingText.slice(0, 64),
        recordedAt: Date.now(),
      })
      sendJson(res, 200, outPayload)
      return
    }

    if (req.method === 'POST' && pathname === '/api/proactive/evaluate') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      /* CF-5 Decommission: GW decides FIRST via evaluateProactiveSpeechGate; composer runs ONLY if GW allows speak-now */
      const title = typeof body.title === 'string' ? body.title : '后台事件'
      const summary = typeof body.summary === 'string' ? body.summary : ''
      const highPriority = Boolean(body.highPriority)
      const gwDecision =
        amadeus && amadeus.workspace && typeof amadeus.workspace.evaluateProactiveSpeechGate === 'function'
          ? amadeus.workspace.evaluateProactiveSpeechGate({
              salienceScore: highPriority ? 0.92 : 0.78,
              highPriority,
              mode: highPriority ? 'prompted-target' : 'unprompted-anomaly',
              humanBusy: false,
              nowMs: Date.now(),
            })
          : { action: 'absorb-silently', reason: 'gw-unavailable' }
      if (gwDecision.action !== 'speak-now') {
        sendJson(res, 200, {
          ok: true,
          decision: gwDecision.action,
          shouldSpeak: false,
          spokenText: '',
          reason: gwDecision.reason || 'gw-gate-absorbed',
          authority: 'global-workspace',
        })
        return
      }
      const out = await evaluateSemanticProactiveEvent({
        title,
        eventKind: typeof body.eventKind === 'string' ? body.eventKind : 'task-progress',
        summary,
        userPreference: typeof body.userPreference === 'string' ? body.userPreference : '',
        highPriority,
      })
      sendJson(res, 200, { ...out, authority: 'global-workspace' })
      return
    }

    if (req.method === 'POST' && pathname === '/api/turn/proactive') {
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      if (!turnManager || typeof turnManager.evaluateProactiveTrigger !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-turn-manager bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const result = turnManager.evaluateProactiveTrigger(body, typeof body.nowMs === 'number' ? body.nowMs : Date.now())
      if (result.allowed && result.spokenCandidate) {
        broadcastEvent('proactive_turn', {
          triggerKind: result.triggerKind,
          text: result.spokenCandidate,
          generation: amadeus.currentGeneration(),
          recordedAt: Date.now(),
        })
      }
      sendJson(res, 200, { ok: true, ...result })
      return
    }

    if (req.method === 'POST' && pathname === '/api/turn/filler') {
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      if (!turnManager || typeof turnManager.buildFillerTransition !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-turn-manager bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const filler = turnManager.buildFillerTransition(body)
      sendJson(res, 200, { ok: true, ...filler })
      return
    }

    if (req.method === 'POST' && pathname === '/api/barge-in') {
      const body = await readJsonBody(req).catch(() => ({}))
      const reason = typeof body.reason === 'string' && body.reason.length > 0 ? body.reason : 'user-live-barge-in'
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      let interruptLedger = null
      if (turnManager && typeof turnManager.commitInterrupt === 'function') {
        interruptLedger = turnManager.commitInterrupt({
          utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : undefined,
          generation: typeof body.generation === 'number' ? body.generation : undefined,
          reason,
          playedText: typeof body.playedText === 'string' ? body.playedText : undefined,
          completedSentences: Array.isArray(body.completedSentences) ? body.completedSentences : undefined,
          activeSentenceIndex: typeof body.activeSentenceIndex === 'number' ? body.activeSentenceIndex : undefined,
          activeSentenceRatio: typeof body.activeSentenceRatio === 'number' ? body.activeSentenceRatio : undefined,
        })
        if (interruptLedger.ok && interruptLedger.historyEntry) {
          recordChatEntry({
            role: 'assistant',
            content: interruptLedger.historyEntry,
            playedPrefix: interruptLedger.playedPrefix,
            interrupted: true,
            provenance: 'barge-in-prefix',
            utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : null,
            generation: typeof body.generation === 'number' ? body.generation : amadeus.currentGeneration(),
          })
        }
      }
      const result = triggerBargeIn(reason)
      sendJson(res, 200, {
        ok: true,
        ...result,
        ...(interruptLedger && interruptLedger.ok
          ? {
              playedPrefix: interruptLedger.playedPrefix,
              interruptedHistoryEntry: interruptLedger.historyEntry,
              unplayedOmitted: interruptLedger.unplayedOmitted,
            }
          : {}),
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/tasks/read-state') {
      sendJson(res, 200, { ok: true, readTaskIds: { ...taskReadState.readIds } })
      return
    }

    if (req.method === 'POST' && pathname === '/api/tasks/mark-read') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const resolvedId =
        typeof body.id === 'string' && body.id.trim()
          ? body.id
          : typeof body.taskKey === 'string' && body.taskKey.trim()
            ? body.taskKey
            : typeof body.taskId === 'string' && body.taskId.trim()
              ? body.taskId
              : undefined
      const out = markTaskRead({
        id: resolvedId,
        goalId: typeof body.goalId === 'string' ? body.goalId : undefined,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/control/cancel-goal-and-sessions') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const out = cancelGoalAndSessions({
        goalId: typeof body.goalId === 'string' && body.goalId.trim() ? body.goalId.trim() : null,
        sessionId: typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null,
        cancelAll: Boolean(body.cancelAll),
        reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'user-requested-stop',
      })
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/tasks/sweep-zombies') {
      const out = await sweepZombieGoalsNow()
      sendJson(res, 200, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/tasks/dismiss') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const taskKey =
        typeof body.id === 'string' && body.id.trim()
          ? body.id.trim()
          : typeof body.taskKey === 'string' && body.taskKey.trim()
            ? body.taskKey.trim()
            : ''
      const goalId =
        typeof body.goalId === 'string' && body.goalId.trim()
          ? body.goalId.trim()
          : taskKey.startsWith('goal:')
            ? taskKey.slice(5)
            : null
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : taskKey.startsWith('sess:')
            ? taskKey.slice(5)
            : null
      let removedGoal = false
      if (goalId && asyncReactEngine) {
        const g = asyncReactEngine.getGoal(goalId)
        if (g && !['completed', 'failed', 'cancelled'].includes(g.status)) {
          cancelGoalAndSessions({ goalId, reason: 'dismissed-by-user' })
        }
        removedGoal = Boolean(asyncReactEngine.removeGoal?.(goalId))
      }
      const readOut = markTaskRead({ id: taskKey || undefined, goalId: goalId || undefined, sessionId: sessionId || undefined })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, removedGoal, ...readOut })
      return
    }

    if (req.method === 'POST' && pathname === '/api/tasks/clear-finished') {
      const cleared = asyncReactEngine && typeof asyncReactEngine.clearFinishedGoals === 'function'
        ? asyncReactEngine.clearFinishedGoals()
        : { clearedCount: 0, clearedGoalIds: [] }
      for (const gid of cleared.clearedGoalIds || []) {
        markTaskRead({ id: `goal:${gid}`, goalId: gid })
      }
      for (const t of listDshTasksSafe()) {
        if (t && ['completed', 'cancelled', 'error'].includes(t.status)) {
          markTaskRead({ id: `task:${t.taskId}`, sessionId: t.sessionId || undefined })
        }
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: true,
        clearedGoals: cleared.clearedCount,
        clearedGoalIds: cleared.clearedGoalIds,
        readTaskIds: { ...taskReadState.readIds },
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/sensory/diagnostics') {
      sendJson(res, 200, {
        ok: true,
        video: {
          active: Boolean(videoObserveActive),
          timerActive: videoObserveTimer !== null,
          fps: clampVisionFps(persistedSettings.cameraFps, DEFAULT_CAMERA_FPS),
          intervalMs: videoActiveIntervalMs,
          sessionToken: videoSessionToken,
          inFlight: Boolean(videoCaptureInFlight),
          activeChildProcs: activeVideoChildProcs.size,
          bufferedFrames: cameraFrameBuffer.length,
          totalCaptured: videoTotalCaptured,
          lastCapturedAt: videoLastCapturedAt,
        },
        screen: {
          active: Boolean(screenObserveActive),
          timerActive: screenObserveTimer !== null,
          fps: clampVisionFps(persistedSettings.screenFps, DEFAULT_SCREEN_FPS),
          intervalMs: screenActiveIntervalMs,
          sessionToken: screenSessionToken,
          inFlight: Boolean(screenCaptureInFlight),
          activeChildProcs: activeScreenChildProcs.size,
          bufferedFrames: screenFrameBuffer.length,
          totalCaptured: screenTotalCaptured,
          lastCapturedAt: screenLastCapturedAt,
        },
        mic: { ...clientAudioDiagnostics },
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/watch-policies') {
      sendJson(res, 200, {
        ok: true,
        policies: listWatchPoliciesSnapshot(),
        quarantined: quarantinedWatchPolicies.slice(-32),
        watchedSessionIds: typeof amadeus.listWatchedSessionIds === 'function' ? [...amadeus.listWatchedSessionIds()] : [],
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/watch-policies') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const out = upsertWatchPolicy({
        targetSessionId: body.targetSessionId || body.sessionId || '',
        sessionTitle: typeof body.sessionTitle === 'string' ? body.sessionTitle : null,
        cadenceMode: body.cadenceMode === 'realtime-watch' ? 'realtime-watch' : 'ambient-low-friction',
        naturalDirective: typeof body.naturalDirective === 'string' ? body.naturalDirective : '',
        active: body.active !== false,
        explicitGlobal: body.explicitGlobal === true,
        expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : null,
        ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
        commitmentId: typeof body.commitmentId === 'string' ? body.commitmentId : null,
        scope: body.scope && typeof body.scope === 'object' ? body.scope : null,
      })
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
      return
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/watch-policies/')) {
      const sid = decodeURIComponent(pathname.slice('/api/watch-policies/'.length))
      const out = removeWatchPolicy(sid)
      sendJson(res, out.ok ? 200 : 404, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/proactive/events') {
      const filterSid = urlObj.searchParams.get('sessionId') || ''
      const contentEvents = filterSid
        ? sessionContentEventLog.filter((e) => e.sessionId === filterSid)
        : sessionContentEventLog
      const cogEvents = filterSid
        ? cognitiveEventLog.filter((e) => e.sessionId === filterSid)
        : cognitiveEventLog
      sendJson(res, 200, {
        ok: true,
        sessionContentEvents: contentEvents.slice(-100),
        cognitiveEvents: cogEvents.slice(-100),
        watchPolicies: listWatchPoliciesSnapshot(),
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/audio/diagnostics') {
      const antiNoiseStats = antiNoisePipeline.getStats()
      sendJson(res, 200, {
        ok: true,
        clientDiagnostics: clientAudioDiagnostics,
        activeEchoRefs: antiNoiseStats.activeEchoRefs,
        antiNoise: antiNoiseStats,
        vocalProprioception: typeof amadeus.getVocalProprioception === 'function' ? amadeus.getVocalProprioception() : null,
        vadThreshold: persistedSettings.vadThreshold,
        asrProvider: persistedSettings.asrProvider,
        ttsEnabled: persistedSettings.ttsEnabled !== false,
      })
      return
    }

    /* M2-G2: Thin forwarding shell for MOSS-VL spatiotemporal salience targets, observation & metrics. */
    if (req.method === 'GET' && pathname === '/api/salience/targets') {
      const targets = typeof amadeus.listPromptedTargets === 'function' ? [...amadeus.listPromptedTargets()] : []
      sendJson(res, 200, { ok: true, targets })
      return
    }

    if (req.method === 'POST' && pathname === '/api/salience/targets') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || typeof body.targetId !== 'string' || !body.targetId.trim()) {
        sendJson(res, 400, { ok: false, error: body.__error || 'targetId is required' })
        return
      }
      if (typeof amadeus.addPromptedTarget !== 'function') {
        sendJson(res, 501, { ok: false, error: 'addPromptedTarget unsupported' })
        return
      }
      const target = amadeus.addPromptedTarget({
        targetId: body.targetId.trim(),
        description: typeof body.description === 'string' ? body.description : body.targetId.trim(),
        keywords: Array.isArray(body.keywords) ? body.keywords.map(String) : [],
        ...(Array.isArray(body.nodeIds) ? { nodeIds: body.nodeIds.map(String) } : {}),
        ...(typeof body.ttlMs === 'number' ? { ttlMs: body.ttlMs } : {}),
      })
      sendJson(res, 200, { ok: true, target })
      return
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/salience/targets/')) {
      const tid = decodeURIComponent(pathname.slice('/api/salience/targets/'.length))
      const removed = typeof amadeus.removePromptedTarget === 'function' ? amadeus.removePromptedTarget(tid) : false
      sendJson(res, removed ? 200 : 404, { ok: removed, targetId: tid })
      return
    }

    if (req.method === 'POST' && pathname === '/api/salience/observe') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || typeof body.nodeId !== 'string' || !body.nodeId.trim()) {
        sendJson(res, 400, { ok: false, error: body.__error || 'nodeId is required' })
        return
      }
      if (typeof amadeus.evaluateSpatiotemporalObservation !== 'function') {
        sendJson(res, 501, { ok: false, error: 'evaluateSpatiotemporalObservation unsupported' })
        return
      }
      const out = await amadeus.evaluateSpatiotemporalObservation({
        nodeId: body.nodeId.trim(),
        absTime: typeof body.absTime === 'number' ? body.absTime : Date.now(),
        summary: typeof body.summary === 'string' ? body.summary : '',
        ...(typeof body.activityState === 'string' ? { activityState: body.activityState } : {}),
        ...(typeof body.stateHash === 'string' ? { stateHash: body.stateHash } : {}),
        ...(typeof body.isError === 'boolean' ? { isError: body.isError } : {}),
        ...(typeof body.changeScore === 'number' ? { changeScore: body.changeScore } : {}),
        ...(typeof body.stallThresholdMs === 'number' ? { stallThresholdMs: body.stallThresholdMs } : {}),
        ...(body.inspectCursor !== undefined ? { inspectCursor: body.inspectCursor } : {}),
        doNotDisturb: typeof body.doNotDisturb === 'boolean' ? body.doNotDisturb : Boolean(persistedSettings.doNotDisturb),
      })
      sendJson(res, out.ok ? 200 : 400, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/salience/metrics') {
      const metrics = typeof amadeus.getSalienceMetrics === 'function' ? amadeus.getSalienceMetrics() : null
      sendJson(res, 200, { ok: Boolean(metrics), metrics })
      return
    }

    /* M2-G2 (§14.3): Thin forwarding shell for amadeus-display (3 right-sidebar views) & DSH native @ references. */
    if (req.method === 'GET' && pathname === '/api/display/state') {
      if (typeof amadeus.getDisplayViewModel !== 'function') {
        sendJson(res, 501, { ok: false, error: 'getDisplayViewModel unsupported' })
        return
      }
      const viewModel = amadeus.getDisplayViewModel(true)
      sendJson(res, 200, { ok: true, viewModel })
      return
    }

    if (req.method === 'POST' && pathname === '/api/display/control') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || !body || typeof body.action !== 'string') {
        sendJson(res, 400, { ok: false, error: body?.__error || 'action is required' })
        return
      }
      if (typeof amadeus.controlDisplay !== 'function') {
        sendJson(res, 501, { ok: false, error: 'controlDisplay unsupported' })
        return
      }
      if (body.action === 'select-topology-node' && typeof body.nodeId === 'string' && body.nodeId.trim() && !body.inspect) {
        try {
          const insp = typeof amadeus.inspectNode === 'function' ? await amadeus.inspectNode(body.nodeId.trim(), { maxItems: 6 }) : null
          if (insp && typeof insp === 'object') body.inspect = insp
        } catch {}
      }
      const ctrlRes = amadeus.controlDisplay(body)
      sendJson(res, ctrlRes.ok ? 200 : 400, ctrlRes)
      return
    }

    if (req.method === 'GET' && pathname === '/api/display/cua-frame') {
      const sid = (urlObj.searchParams.get('sessionId') || '').trim()
      const vm = typeof amadeus.getDisplayViewModel === 'function' ? amadeus.getDisplayViewModel(false) : null
      const tab = sid && vm?.cua?.tabs ? vm.cua.tabs.find((t) => t.sessionId === sid) : vm?.cua?.tabs?.[0] || null
      const getLatestPriv =
        typeof visualStreamNode.getLatestPrivateFrame === 'function'
          ? (stream) => visualStreamNode.getLatestPrivateFrame(stream, { quality: 'fast' })
          : () => null
      const latestScreen = getLatestPriv('screen')
      const latestCam = getLatestPriv('camera')
      const chosen = latestScreen || latestCam || null
      const dataUrl =
        chosen && typeof chosen.imageDataUrl === 'string' && chosen.imageDataUrl.length > 0
          ? chosen.imageDataUrl
          : chosen && typeof chosen.jpegBase64 === 'string' && chosen.jpegBase64.length > 0
            ? `data:${chosen.mimeType || 'image/jpeg'};base64,${chosen.jpegBase64}`
            : null
      sendJson(res, 200, {
        ok: true,
        sessionId: sid || tab?.sessionId || null,
        mode: tab?.frameRxId ? 'dsh-frame-forwarding' : 'cua-snapshot-fallback',
        frameRxId: tab?.frameRxId || null,
        windowId: tab?.windowId || null,
        appName: tab?.appName || null,
        dataUrl,
        capturedAt: chosen?.observedAt || chosen?.capturedAt || tab?.snapshotUpdatedAt || null,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/persistence/recover') {
      const body = await readJsonBody(req).catch(() => ({}))
      const rawTarget = typeof body?.store === 'string' ? body.store.trim().toLowerCase() : 'all'
      const target = rawTarget === 'durable' || rawTarget === 'bindings' ? rawTarget : 'all'
      if (typeof amadeus.recoverCorruptPersistence !== 'function') {
        sendJson(res, 501, { ok: false, error: 'recoverCorruptPersistence unsupported' })
        return
      }
      const resRec = amadeus.recoverCorruptPersistence(target)
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: Boolean(resRec.ok),
        unlockedStores: resRec.unlockedStores,
        persistenceHealth: resRec.health,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/workspace/spotlight') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || !body || typeof body.targetId !== 'string' || !body.targetId.trim()) {
        sendJson(res, 400, { ok: false, error: body?.__error || 'targetId is required' })
        return
      }
      if (typeof amadeus.focusWorkspaceSpotlight !== 'function') {
        sendJson(res, 501, { ok: false, error: 'focusWorkspaceSpotlight unsupported' })
        return
      }
      const spotRes = amadeus.focusWorkspaceSpotlight({
        targetId: body.targetId.trim(),
        ...(body.targetKind ? { targetKind: body.targetKind } : {}),
        ...(body.sessionId ? { sessionId: String(body.sessionId).trim() } : body.targetKind === 'session' ? { sessionId: body.targetId.trim() } : {}),
        ...((body.label || body.targetLabel) ? { label: String(body.label || body.targetLabel).trim() } : {}),
        ...(typeof body.salienceScore === 'number' ? { salienceScore: body.salienceScore } : typeof body.salience === 'number' ? { salienceScore: body.salience <= 1 ? Math.round(body.salience * 100) : body.salience } : {}),
        ...(body.reason ? { reason: String(body.reason).trim() } : {}),
        ...(typeof body.force === 'boolean' ? { force: body.force } : {}),
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, spotRes.ok ? 200 : 400, { ...spotRes, spotlight: spotRes.ok ? spotRes.value : null })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/session/tail') {
      const sid = (urlObj.searchParams.get('sessionId') || '').trim()
      const maxM = Math.min(40, Math.max(1, Number(urlObj.searchParams.get('maxMessages')) || 20))
      if (!sid) {
        sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        return
      }
      if (typeof amadeus.readDshSessionTail !== 'function') {
        sendJson(res, 501, { ok: false, error: 'readDshSessionTail unsupported' })
        return
      }
      const tail = await amadeus.readDshSessionTail(sid, maxM).catch((err) => ({
        ok: false,
        sessionId: sid,
        error: err instanceof Error ? err.message : String(err),
        messages: [],
      }))
      sendJson(res, 200, tail)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/references') {
      const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase()
      const reqWsId = (urlObj.searchParams.get('workspaceId') || '').trim()
      const allowedWsIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
        ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
        : []
      const sessionsRaw =
        typeof amadeus.listDshSessions === 'function'
          ? await amadeus.listDshSessions({
              limit: 32,
              includeArchived: false,
              ...(allowedWsIds.length > 0 ? { workspaceIds: allowedWsIds } : {}),
            }).catch(() => [])
          : []
      const sessions = (Array.isArray(sessionsRaw) ? sessionsRaw : [])
        .filter((s) => s && s.sessionId)
        .filter((s) => !q || String(s.title || s.sessionId).toLowerCase().includes(q))
        .slice(0, 16)
        .map((s) => ({
          kind: 'session',
          id: s.sessionId,
          label: String(s.title || s.sessionId).slice(0, 64),
          uri: `dsh-session:${s.sessionId}`,
          insertText: `@[${String(s.title || s.sessionId).replace(/[\\\]]/g, (m) => `\\${m}`).slice(0, 48)}](dsh-session:${s.sessionId})`,
        }))
      const files = []
      const wsPick = resolveAllowedWorkspace(reqWsId || persistedSettings.defaultWorkspaceId || '', '', null)
      const wsRoot = wsPick?.ok && wsPick.workspace?.path ? wsPick.workspace.path : ''
      if (wsRoot && existsSync(wsRoot)) {
        try {
          const entries = readdirSync(wsRoot, { withFileTypes: true }).slice(0, 80)
          for (const ent of entries) {
            if (!ent || !ent.name || ent.name.startsWith('.') || ent.name === 'node_modules') continue
            if (q && !ent.name.toLowerCase().includes(q)) continue
            const fullPath = join(wsRoot, ent.name)
            const norm = fullPath.replace(/\\/g, '/')
            files.push({
              kind: 'file',
              id: fullPath,
              label: ent.isDirectory() ? `${ent.name}/` : ent.name,
              uri: `dsh-resource://file/${encodeURI(norm)}`,
              insertText: `@"${fullPath}"`,
            })
            if (files.length >= 16) break
          }
        } catch {}
      }
      const vm = typeof amadeus.getDisplayViewModel === 'function' ? amadeus.getDisplayViewModel(false) : null
      const resources = []
      for (const topo of (vm?.topology?.items || []).slice(0, 6)) {
        const label = `拓扑:${topo.title || topo.topologyId}`
        if (q && !label.toLowerCase().includes(q) && !topo.topologyId.toLowerCase().includes(q)) continue
        resources.push({
          kind: 'resource',
          id: topo.topologyId,
          label,
          uri: `dsh-resource://amadeus/topology/${encodeURIComponent(topo.topologyId)}`,
          insertText: `@[${label}](dsh-resource://amadeus/topology/${encodeURIComponent(topo.topologyId)})`,
        })
      }
      for (const rep of (vm?.reports?.filteredItems || []).slice(0, 6)) {
        const label = `报告:${rep.title}`
        if (q && !label.toLowerCase().includes(q) && !rep.reportId.toLowerCase().includes(q)) continue
        resources.push({
          kind: 'resource',
          id: rep.reportId,
          label,
          uri: `dsh-resource://amadeus/report/${encodeURIComponent(rep.reportId)}`,
          insertText: `@[${label.replace(/[\\\]]/g, (m) => `\\${m}`).slice(0, 48)}](dsh-resource://amadeus/report/${encodeURIComponent(rep.reportId)})`,
        })
      }
      sendJson(res, 200, { ok: true, sessions, files, resources })
      return
    }

    /* M2-G3: Thin forwarding shell for Focus Viewport (merged into Topology UI) & Autonomous Model-Pool Router. */
    if (req.method === 'GET' && pathname === '/api/focus/viewport') {
      if (typeof amadeus.getFocusViewportSnapshot !== 'function') {
        sendJson(res, 501, { ok: false, error: 'getFocusViewportSnapshot unsupported' })
        return
      }
      const snap = await amadeus.getFocusViewportSnapshot()
      sendJson(res, 200, snap)
      return
    }

    if (req.method === 'POST' && pathname === '/api/focus/select') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.setFocusViewportTarget !== 'function') {
        sendJson(res, 501, { ok: false, error: 'setFocusViewportTarget unsupported' })
        return
      }
      const selected = amadeus.setFocusViewportTarget(
        typeof body.nodeId === 'string' && body.nodeId.trim() ? body.nodeId.trim() : null,
        typeof body.note === 'string' ? body.note : '',
      )
      const snap = typeof amadeus.getFocusViewportSnapshot === 'function' ? await amadeus.getFocusViewportSnapshot() : null
      sendJson(res, 200, { ok: true, ...selected, snapshot: snap })
      return
    }

    if (req.method === 'POST' && pathname === '/api/route/autonomous') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error || typeof body.preferredRoute !== 'string') {
        sendJson(res, 400, { ok: false, error: body.__error || 'preferredRoute is required' })
        return
      }
      if (typeof amadeus.routeAutonomousTurn !== 'function') {
        sendJson(res, 501, { ok: false, error: 'routeAutonomousTurn unsupported' })
        return
      }
      const allowedModels = Array.isArray(body.allowedModels)
        ? body.allowedModels
        : subagentModelRouter.getEffectiveAllowedModels?.() || []
      const decision = amadeus.routeAutonomousTurn({
        preferredRoute: body.preferredRoute,
        allowedModels,
        ...(body.requestedModel ? { requestedModel: body.requestedModel } : {}),
        ...(typeof body.targetNodeId === 'string' ? { targetNodeId: body.targetNodeId } : {}),
        ...(body.sessionOptions && typeof body.sessionOptions === 'object' ? { sessionOptions: body.sessionOptions } : {}),
        ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      })
      sendJson(res, 200, decision)
      return
    }

    if (req.method === 'POST' && pathname === '/api/audio/diagnostics') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      clientAudioDiagnostics = {
        ...clientAudioDiagnostics,
        ...body,
        updatedAt: Date.now(),
      }
      sendJson(res, 200, { ok: true, clientDiagnostics: clientAudioDiagnostics })
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/mcp/servers') {
      const servers = typeof amadeus.listMcpServers === 'function' ? amadeus.listMcpServers() : []
      const caps = typeof amadeus.getSessionControlCapabilities === 'function' ? amadeus.getSessionControlCapabilities() : null
      sendJson(res, 200, { ok: true, servers, capabilities: caps })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/sessions/archive') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const targetSid = String(body.sessionId || '').trim()
      if (isProtectedRouterSid(targetSid)) {
        sendJson(res, 403, {
          ok: false,
          archived: false,
          sessionId: targetSid,
          code: 'protected-router-session',
          message: 'R-5: 机械拒绝归档当前活跃的 amadeus-router 主会话',
        })
        return
      }
      if (typeof amadeus.archiveDshSession !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'archiveDshSession unavailable' })
        return
      }
      const out = await amadeus.archiveDshSession(targetSid, { stopActivity: Boolean(body.stopActivity) })
      if (out.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : out.code === 'protected-router-session' ? 403 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/sessions/unarchive') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.unarchiveDshSession !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'unarchiveDshSession unavailable' })
        return
      }
      const out = await amadeus.unarchiveDshSession(String(body.sessionId || ''))
      if (out.ok) broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/sessions/control') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.configureDshSession !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'configureDshSession unavailable' })
        return
      }
      const out = await amadeus.configureDshSession({
        sessionId: String(body.sessionId || ''),
        provider: typeof body.provider === 'string' ? body.provider : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        reasoningEffort: typeof body.reasoningEffort === 'string' ? body.reasoningEffort : undefined,
        agentPreset: typeof body.agentPreset === 'string' ? body.agentPreset : typeof body.mode === 'string' ? body.mode : undefined,
        permissionPreset: typeof body.permissionPreset === 'string' ? body.permissionPreset : undefined,
        isReusedSession: body.isReusedSession !== false,
        allowMcpServers: Array.isArray(body.allowMcpServers) ? body.allowMcpServers : Array.isArray(body.mcpServers) ? body.mcpServers : undefined,
        denyMcpServers: Array.isArray(body.denyMcpServers) ? body.denyMcpServers : undefined,
      })
      sendJson(res, out.ok || out.unsupported.length > 0 ? 200 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/sessions/compact') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.compactDshSession !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'compactDshSession unavailable' })
        return
      }
      const out = await amadeus.compactDshSession(String(body.sessionId || ''))
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/sessions/command') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.executeDshSessionCommand !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'executeDshSessionCommand unavailable' })
        return
      }
      const out = await amadeus.executeDshSessionCommand({
        sessionId: String(body.sessionId || ''),
        commandLine: String(body.commandLine || body.line || body.command || ''),
      })
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/skills') {
      const sid = urlObj.searchParams.get('sessionId') || null
      if (typeof amadeus.listDshSessionSkills !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', skills: [] })
        return
      }
      const out = await amadeus.listDshSessionSkills(sid)
      sendJson(res, out.ok ? 200 : 501, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/file-references') {
      const sid = urlObj.searchParams.get('sessionId') || ''
      const q = urlObj.searchParams.get('query') || ''
      if (typeof amadeus.listDshSessionFileReferences !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', references: [] })
        return
      }
      const out = await amadeus.listDshSessionFileReferences(sid, q)
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
      return
    }

    if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/dsh/sessions/observe') {
      const body = req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {}
      const sid = String(body.sessionId || urlObj.searchParams.get('sessionId') || '').trim()
      if (!sid) {
        sendJson(res, 400, { ok: false, error: 'sessionId is required' })
        return
      }
      if (typeof amadeus.observeDshSessionFull !== 'function') {
        sendJson(res, 501, { ok: false, code: 'unsupported', error: 'observeDshSessionFull unavailable' })
        return
      }
      const beforeSeqRaw = body.beforeSeq ?? urlObj.searchParams.get('beforeSeq')
      const maxMsgRaw = body.maxMessages ?? urlObj.searchParams.get('maxMessages')
      const foldRaw = body.foldThresholdChars ?? urlObj.searchParams.get('foldThresholdChars')
      const out = await amadeus.observeDshSessionFull({
        sessionId: sid,
        ...(beforeSeqRaw !== undefined && beforeSeqRaw !== null && beforeSeqRaw !== '' ? { beforeSeq: Number(beforeSeqRaw) } : {}),
        ...(maxMsgRaw !== undefined && maxMsgRaw !== null && maxMsgRaw !== '' ? { maxMessages: Number(maxMsgRaw) } : {}),
        ...(foldRaw !== undefined && foldRaw !== null && foldRaw !== '' ? { foldThresholdChars: Number(foldRaw) } : {}),
        ...(Array.isArray(body.expandSeqs) ? { expandSeqs: body.expandSeqs } : {}),
      })
      sendJson(res, out.ok ? 200 : out.code === 'unsupported' ? 501 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/knowledge/drill-down') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const workspaces = listDshWorkspacesSafe()
      const drill = knowledgeIndex.epistemicDrillDownReadOnly({
        query: String(body.query || ''),
        workspaces,
        maxFiles: Number(body.maxFiles) || 10,
        maxDepth: Number(body.maxDepth) || 4,
      })
      sendJson(res, 200, drill)
      return
    }

    if (req.method === 'POST' && pathname === '/api/turn/stream-track') {
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      if (!turnManager || typeof turnManager.evaluateStreamingInput !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-turn-manager streaming tracker is not active' })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const decision = turnManager.evaluateStreamingInput({
        utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : undefined,
        generation: typeof body.generation === 'number' ? body.generation : undefined,
        partialText: typeof body.partialText === 'string' ? body.partialText : '',
        committedText: typeof body.committedText === 'string' ? body.committedText : '',
        isSpeaking: Boolean(body.isSpeaking),
        isThinking: Boolean(body.isThinking),
        playedText: typeof body.playedText === 'string' ? body.playedText : undefined,
        completedSentences: Array.isArray(body.completedSentences) ? body.completedSentences : undefined,
        activeSentenceIndex: typeof body.activeSentenceIndex === 'number' ? body.activeSentenceIndex : undefined,
        activeSentenceRatio: typeof body.activeSentenceRatio === 'number' ? body.activeSentenceRatio : undefined,
      })
      if (!decision.ok && decision.code === 'stale-generation') {
        sendJson(res, 409, decision)
        return
      }
      let bargeInResult = null
      if (decision.shouldInterrupt) {
        if (decision.interruptedHistoryEntry) {
          recordChatEntry({
            role: 'assistant',
            content: decision.interruptedHistoryEntry,
            playedPrefix: decision.playedPrefix || '',
            interrupted: true,
            provenance: decision.action === 'interrupt-steer' ? 'streaming-steer-prefix' : 'barge-in-prefix',
            utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : null,
            generation: typeof body.generation === 'number' ? body.generation : amadeus.currentGeneration(),
          })
        }
        bargeInResult = triggerBargeIn(decision.reason || decision.action)
      }
      const payload = {
        ...decision,
        ...(bargeInResult ? { nextGeneration: bargeInResult.nextGeneration, receipts: bargeInResult.receipts } : {}),
        recordedAt: Date.now(),
      }
      broadcastEvent('turn_arbitration', payload)
      sendJson(res, 200, payload)
      return
    }

    if (req.method === 'POST' && pathname === '/api/asr/stream/chunk') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (!asrStage || typeof asrStage.pushStreamChunk !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-stage-asr streaming stabilizer is not active' })
        return
      }
      const body = await readJsonBody(req, 4 * 1024 * 1024).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const pcmBase64 = typeof body.pcmBase64 === 'string' ? body.pcmBase64 : ''
      if (!pcmBase64) {
        sendJson(res, 400, { ok: false, error: 'pcmBase64 is required' })
        return
      }
      const pcmBuffer = Buffer.from(pcmBase64, 'base64')
      const effectiveAsrCfg = resolveEffectiveAsrConfig(body.asrConfig)
      if (typeof body.rms === 'number' && body.rms >= (persistedSettings.vadThreshold || 0.045)) {
        lastUserVoiceAt = Date.now()
      }
      const resChunk = await asrStage.pushStreamChunk({
        sessionId: typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : 'http-stream',
        pcmBuffer,
        sampleRate: typeof body.sampleRate === 'number' ? body.sampleRate : 16000,
        generation: typeof body.generation === 'number' ? body.generation : amadeus.currentGeneration(),
        language: typeof body.language === 'string' ? body.language : 'zh',
        asrConfig: effectiveAsrCfg,
      })
      if (!resChunk.ok) {
        const status =
          resChunk.code === 'stale-generation' ? 409 : resChunk.code === 'busy' ? 429 : 502
        sendJson(res, status, resChunk)
        return
      }
      const probeText = resChunk.deltaCommitted || resChunk.committed || resChunk.partial || ''
      const guardRes = evaluateStreamAsrGuard({
        channel: 'http-chunk',
        sessionId: resChunk.sessionId,
        asrStage,
        text: probeText,
        resObj: resChunk,
        meta: body,
      })
      if (guardRes.rejected) {
        sendJson(res, 200, {
          ...resChunk,
          partial: '',
          interimText: '',
          committed: '',
          deltaCommitted: '',
          filtered: true,
          hallucinationSkipped: Boolean(guardRes.hallucinationSkipped),
          echoFiltered: Boolean(guardRes.echoFiltered),
          filterReason: guardRes.reason,
          ...(guardRes.echoFiltered ? { echoReason: guardRes.reason } : {}),
        })
        return
      }
      if (resChunk.partial || resChunk.deltaCommitted) {
        lastUserVoiceAt = Date.now()
      }
      let arbitration = null
      const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
      if (
        turnManager &&
        typeof turnManager.evaluateStreamingInput === 'function' &&
        (resChunk.partial || resChunk.deltaCommitted) &&
        (body.isSpeaking || body.isThinking)
      ) {
        arbitration = turnManager.evaluateStreamingInput({
          partialText: resChunk.partial || '',
          committedText: resChunk.deltaCommitted || resChunk.committed || '',
          generation: resChunk.generation,
          isSpeaking: Boolean(body.isSpeaking),
          isThinking: Boolean(body.isThinking),
          deferUnformedPartial: true,
          utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : null,
        })
        if (arbitration?.shouldInterrupt) {
          triggerBargeIn(`streaming-${arbitration.action}`)
        }
      }
      if (resChunk.partial) {
        broadcastEvent('asr_partial', {
          sessionId: resChunk.sessionId,
          generation: resChunk.generation,
          partial: resChunk.partial,
          interimText: resChunk.interimText ?? resChunk.partial,
          committed: resChunk.committed,
          latencyMs: resChunk.latencyMs,
          audioDurationMs: resChunk.audioDurationMs,
        })
      }
      if (resChunk.deltaCommitted) {
        broadcastEvent('asr_committed', {
          sessionId: resChunk.sessionId,
          generation: resChunk.generation,
          committed: resChunk.committed,
          deltaCommitted: resChunk.deltaCommitted,
          interimText: resChunk.interimText ?? resChunk.partial ?? '',
          trimmedPcmBytes: resChunk.trimmedPcmBytes ?? 0,
          latencyMs: resChunk.latencyMs,
          audioDurationMs: resChunk.audioDurationMs,
          overlapType: resChunk.overlapType,
        })
      }
      sendJson(res, 200, { ...resChunk, ...(arbitration ? { arbitration } : {}) })
      return
    }

    if (req.method === 'POST' && pathname === '/api/asr/stream/flush') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (!asrStage || typeof asrStage.flushStream !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-stage-asr streaming stabilizer is not active' })
        return
      }
      const body = await readJsonBody(req).catch(() => ({}))
      const flushed = asrStage.flushStream(typeof body.sessionId === 'string' ? body.sessionId : 'http-stream')
      const flushGuard = evaluateStreamAsrGuard({
        channel: 'http-flush',
        sessionId: flushed.sessionId,
        asrStage,
        text: flushed.deltaCommitted || flushed.committed || '',
        resObj: flushed,
        meta: body,
      })
      if (flushGuard.rejected) {
        sendJson(res, 200, {
          ...flushed,
          partial: '',
          interimText: '',
          committed: '',
          deltaCommitted: '',
          filtered: true,
          hallucinationSkipped: Boolean(flushGuard.hallucinationSkipped),
          echoFiltered: Boolean(flushGuard.echoFiltered),
          filterReason: flushGuard.reason,
        })
        return
      }
      if (flushed.deltaCommitted) {
        broadcastEvent('asr_committed', flushed)
      }
      sendJson(res, 200, flushed)
      return
    }

    if (req.method === 'POST' && pathname === '/api/asr/stream/reset') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (!asrStage || typeof asrStage.resetStream !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-stage-asr streaming stabilizer is not active' })
        return
      }
      const body = await readJsonBody(req).catch(() => ({}))
      asrStage.resetStream(typeof body.sessionId === 'string' ? body.sessionId : undefined)
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'POST' && pathname === '/api/asr') {
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      if (!asrStage || typeof asrStage.transcribe !== 'function') {
        sendJson(res, 503, {
          ok: false,
          code: 'unsupported',
          error: 'amadeus-stage-asr bundle is not active',
        })
        return
      }
      const body = await readJsonBody(req, 10 * 1024 * 1024).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const asrCfg = resolveEffectiveAsrConfig(body.asrConfig ?? {})
      const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
      if (!audioBase64) {
        sendJson(res, 400, { ok: false, error: 'audioBase64 is required' })
        return
      }
      const ctrl = new AbortController()
      activeControllers.add(ctrl)
      try {
        const audioBuffer = Buffer.from(audioBase64, 'base64')
        const mimeType = typeof body.mimeType === 'string' ? body.mimeType : 'audio/wav'
        const result = await asrStage.transcribe({
          audioBuffer,
          mimeType,
          language: asrCfg.language || 'zh',
          asrConfig: asrCfg,
          signal: ctrl.signal,
        })
        if (!result.ok) {
          sendJson(res, 502, result)
          return
        }
        const rawCleaned = typeof result.text === 'string' ? result.text.trim() : ''
        const oneShotGuard = evaluateStreamAsrGuard({
          channel: 'http-oneshot',
          text: rawCleaned,
          resObj: result,
          meta: body,
        })
        const cleanedText = oneShotGuard.rejected ? '' : rawCleaned
        const whileSpeaking = Boolean(body.whileSpeaking)
        const isThinking = Boolean(body.isThinking) || activeControllers.size > 1
        const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
        let bargeInDecision
        if (turnManager && typeof turnManager.evaluateDuplexInput === 'function') {
          const duplex = turnManager.evaluateDuplexInput({
            text: cleanedText,
            isSpeaking: whileSpeaking,
            isThinking,
          })
          bargeInDecision = {
            action: duplex.action,
            decision:
              duplex.action === 'soft-duck-restore' || duplex.action === 'ignore-noise'
                ? 'ignore-backchannel'
                : duplex.action === 'stop-only'
                  ? 'stop-only'
                  : 'interrupt-and-respond',
            shouldInterrupt: duplex.shouldInterrupt,
            shouldSendTurn: duplex.shouldSendTurn,
            restoreVolume: duplex.restoreVolume,
            reason: duplex.reason,
          }
        } else if (typeof amadeus.evaluateSemanticBargeIn === 'function') {
          bargeInDecision = amadeus.evaluateSemanticBargeIn({
            text: cleanedText,
            isSpeaking: whileSpeaking,
            isThinking,
          })
        } else {
          bargeInDecision = {
            decision: cleanedText ? 'interrupt-and-respond' : 'ignore-backchannel',
            shouldInterrupt: Boolean(cleanedText && whileSpeaking),
            shouldSendTurn: Boolean(cleanedText),
            reason: 'fallback',
          }
        }
        sendJson(res, 200, {
          ok: true,
          text: bargeInDecision.reason === 'empty-or-asr-hallucination' ? '' : cleanedText,
          filtered: Boolean(result.filtered) || Boolean(oneShotGuard.rejected) || bargeInDecision.reason === 'empty-or-asr-hallucination',
          hallucinationSkipped: Boolean(result.hallucinationSkipped || oneShotGuard.hallucinationSkipped),
          ...(oneShotGuard.rejected ? { filterReason: oneShotGuard.reason, echoFiltered: Boolean(oneShotGuard.echoFiltered) } : {}),
          bargeInDecision,
          provider: result.provider || 'local-faster-whisper',
          latencyMs: result.latencyMs ?? null,
          device: result.device ?? null,
          generation: amadeus.currentGeneration(),
        })
      } finally {
        activeControllers.delete(ctrl)
      }
      return
    }

    if (req.method === 'POST' && pathname === '/api/tts/stream') {
      const ttsStage = amadeus.getRuntimeHandle('voice:stage-tts')
      if (!ttsStage || typeof ttsStage.synthesizeAudioStream !== 'function') {
        sendJson(res, 503, {
          ok: false,
          code: 'unsupported',
          error: 'amadeus-stage-tts streaming stage is not active',
        })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const requestedGen = typeof body.generation === 'number' ? body.generation : amadeus.currentGeneration()
      if (requestedGen < amadeus.currentGeneration()) {
        sendJson(res, 409, {
          ok: false,
          code: 'stale-generation',
          message: 'Audio stream rejected because generation advanced after barge-in.',
          currentGeneration: amadeus.currentGeneration(),
        })
        return
      }
      const cleanTtsText = stripAvatarControlTags(String(body.text || '')).trim()
      const uttId = typeof body.utteranceId === 'string' ? body.utteranceId : null
      const sentIdx = typeof body.index === 'number' ? body.index : null
      if (!cleanTtsText) {
        audioArbitrator.recordStage({
          stage: 'drop',
          utteranceId: uttId,
          index: sentIdx,
          generation: requestedGen,
          dropReason: 'empty-text-after-strip',
        })
        sendJson(res, 400, { ok: false, code: 'empty-text', error: 'Text empty after control tag stripping' })
        return
      }
      /* Unified SpeechOutputPipeline server-side TTS synthesis idempotency guard for /api/tts/stream.
       * Phase R-1.5: Lock is released in finally if synthesis fails, aborts, or writes 0 bytes so fallback /api/tts succeeds! */
      const synthDedup = speechOutputPipeline.checkSynthIdempotency({
        speechItemId: typeof body.speechItemId === 'string' ? body.speechItemId : '',
        utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : '',
        index: typeof body.index === 'number' ? body.index : 0,
        triggerSource: typeof body.triggerSource === 'string' && body.triggerSource ? body.triggerSource : 'clause',
        allowReplay: Boolean(body.allowReplay),
      })
      if (synthDedup.duplicate) {
        audioArbitrator.recordStage({
          stage: 'drop',
          utteranceId: body.utteranceId || null,
          index: typeof body.index === 'number' ? body.index : 0,
          generation: requestedGen,
          dropReason: `DUPLICATE_SUPPRESSED:${synthDedup.reason}`,
        })
        res.writeHead(204, {
          'X-Amadeus-Dedup-Blocked': '1',
          'Access-Control-Allow-Origin': '*',
        })
        res.end()
        return
      }
      if (typeof body.text === 'string' && body.text.trim()) {
        registerTtsEchoRef({
          speechText: body.text,
          subtitleText: typeof body.subtitleText === 'string' ? body.subtitleText : '',
          durationMs: Math.max(1500, Math.min(18000, body.text.length * 160)),
        })
      }

      const localCfg = loadLocalConfigSafe()
      const incomingCfg = body.ttsConfig ?? {}
      const provider =
        incomingCfg.provider || persistedSettings.ttsProvider || (localCfg?.fishAudio?.apiKey ? 'fish-audio' : 'openai-compat')
      const resolvedApiKey =
        (typeof incomingCfg.apiKey === 'string' && incomingCfg.apiKey.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.apiKey : '')
      const rawLang =
        (typeof body.speechLanguage === 'string' && body.speechLanguage.trim()) ||
        (typeof incomingCfg.speechLanguage === 'string' && incomingCfg.speechLanguage.trim()) ||
        (persistedSettings.speechLanguage && persistedSettings.speechLanguage !== 'follow-subtitle'
          ? persistedSettings.speechLanguage
          : persistedSettings.subtitleLanguage === 'ja'
            ? 'ja'
            : persistedSettings.subtitleLanguage === 'en'
              ? 'en'
              : persistedSettings.subtitleLanguage === 'zh'
                ? 'zh'
                : inferAutoSpeechLanguageFromText(cleanTtsText))
      const resolvedSpeechLanguage = ['zh', 'ja', 'en'].includes(rawLang.toLowerCase()) ? rawLang.toLowerCase() : 'zh'
      const langSlotVoice =
        resolvedSpeechLanguage === 'zh'
          ? persistedSettings.ttsVoiceZh
          : resolvedSpeechLanguage === 'ja'
            ? persistedSettings.ttsVoiceJa
            : resolvedSpeechLanguage === 'en'
              ? persistedSettings.ttsVoiceEn
              : ''
      const voiceSlotUsed =
        typeof incomingCfg.voice === 'string' && incomingCfg.voice.trim()
          ? 'explicit'
          : langSlotVoice
            ? `lang-${resolvedSpeechLanguage}`
            : 'default'
      console.info(
        `[Amadeus][lang-check] route=/api/tts/stream sub=${persistedSettings.subtitleLanguage || 'auto'} sp=${persistedSettings.speechLanguage || 'follow-subtitle'} resolved=${resolvedSpeechLanguage} voiceSlot=${voiceSlotUsed}`,
      )
      const resolvedVoice =
        (typeof incomingCfg.voice === 'string' && incomingCfg.voice.trim()) ||
        langSlotVoice ||
        (typeof persistedSettings.ttsVoice === 'string' && persistedSettings.ttsVoice.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.voiceId : '')
      const resolvedBaseUrl =
        (typeof incomingCfg.baseUrl === 'string' && incomingCfg.baseUrl.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.baseUrl : '')
      const resolvedModel =
        (typeof incomingCfg.model === 'string' && incomingCfg.model.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.model || 's2.1-pro-free' : '')

      const synthStartAt = Date.now()
      let firstChunkLogged = false
      let bytesWritten = 0
      let synthCommitted = false
      audioArbitrator.recordStage({
        stage: 'synthStart',
        utteranceId: uttId,
        index: sentIdx,
        generation: requestedGen,
        detail: `${provider}:${resolvedSpeechLanguage}:${cleanTtsText.slice(0, 48)}`,
      })

      const ctrl = new AbortController()
      activeControllers.add(ctrl)
      /* CRITICAL Spec 016 fix: listen to res.on('close') when !res.writableEnded — NEVER req.on('close'),
         which in Node 22 fires as soon as POST body completes and randomly aborts TTS mid-synthesis! */
      res.on('close', () => {
        if (!res.writableEnded && !ctrl.signal.aborted) ctrl.abort('client-disconnected')
      })

      let headersWritten = false
      try {
        const result = await ttsStage.synthesizeAudioStream({
          provider,
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          model: resolvedModel,
          voice: resolvedVoice,
          speechLanguage: resolvedSpeechLanguage,
          appId: incomingCfg.appId,
          cluster: incomingCfg.cluster,
          speed:
            typeof incomingCfg.speed === 'number'
              ? incomingCfg.speed
              : Number(persistedSettings.ttsSpeed) || 1.0,
          text: cleanTtsText,
          generation: requestedGen,
          signal: ctrl.signal,
          onStart(meta) {
            if (!headersWritten && !res.headersSent) {
              headersWritten = true
              res.writeHead(200, {
                'Content-Type': meta?.mimeType || 'audio/mpeg',
                'Transfer-Encoding': 'chunked',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
                'X-Amadeus-TTS-Delivery': meta?.deliveryMode || 'buffered-prefetch',
                'X-Amadeus-Generation': String(requestedGen),
                'X-Amadeus-Speech-Language': resolvedSpeechLanguage,
                'X-Amadeus-Voice-Slot': voiceSlotUsed,
              })
            }
          },
          onChunk(chunkBuf) {
            if (!firstChunkLogged && chunkBuf && chunkBuf.length > 0) {
              firstChunkLogged = true
              audioArbitrator.recordStage({
                stage: 'firstChunkMs',
                utteranceId: uttId,
                index: sentIdx,
                generation: requestedGen,
                ms: Date.now() - synthStartAt,
              })
            }
            if (!headersWritten && !res.headersSent) {
              headersWritten = true
              res.writeHead(200, {
                'Content-Type': 'audio/mpeg',
                'Transfer-Encoding': 'chunked',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
                'X-Amadeus-TTS-Delivery': 'streaming',
                'X-Amadeus-Generation': String(requestedGen),
                'X-Amadeus-Speech-Language': resolvedSpeechLanguage,
                'X-Amadeus-Voice-Slot': voiceSlotUsed,
              })
            }
            if (!res.writableEnded && chunkBuf && chunkBuf.length > 0) {
              bytesWritten += chunkBuf.length
              res.write(chunkBuf)
            }
          },
        })
        if (!result.ok || bytesWritten <= 0) {
          const failCode = !result.ok ? (result.code || result.error || 'unknown') : 'empty-audio-stream'
          console.warn(
            `[Amadeus][tts] /api/tts/stream failed (releasing idempotency lock): provider=${provider} model=${resolvedModel || 'default'} code=${failCode} message=${String(result?.message || '').slice(0, 140)}`,
          )
          audioArbitrator.recordStage({
            stage: 'drop',
            utteranceId: uttId,
            index: sentIdx,
            generation: requestedGen,
            dropReason: `tts-synth-failed:${failCode}`,
          })
          if (!headersWritten && !res.headersSent) {
            const status = result.code === 'stale-generation' ? 409 : result.code === 'missing-credentials' ? 400 : 502
            sendJson(res, status, !result.ok ? result : { ok: false, code: 'empty-audio-stream', message: 'TTS stream returned 0 audio bytes.' })
          } else if (!res.writableEnded) {
            res.end()
          }
          return
        }
        synthCommitted = true
        if (!res.writableEnded) res.end()
      } finally {
        if (!synthCommitted && synthDedup.speechItemId) {
          speechOutputPipeline.releaseSynthIdempotency({ speechItemId: synthDedup.speechItemId })
        }
        activeControllers.delete(ctrl)
      }
      return
    }

    if (req.method === 'POST' && pathname === '/api/tts') {
      const ttsStage = amadeus.getRuntimeHandle('voice:stage-tts')
      if (!ttsStage || typeof ttsStage.synthesizeAudio !== 'function') {
        sendJson(res, 503, {
          ok: false,
          code: 'unsupported',
          error: 'amadeus-stage-tts bundle is not active',
        })
        return
      }
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const requestedGen = typeof body.generation === 'number' ? body.generation : amadeus.currentGeneration()
      if (requestedGen < amadeus.currentGeneration()) {
        sendJson(res, 409, {
          ok: false,
          code: 'stale-generation',
          message: 'Audio chunk rejected because generation advanced after barge-in.',
          currentGeneration: amadeus.currentGeneration(),
        })
        return
      }
      const cleanTtsText = stripAvatarControlTags(String(body.text || ''))
      if (!cleanTtsText.trim()) {
        sendJson(res, 400, { ok: false, code: 'empty-text', error: 'Text empty after control tag stripping' })
        return
      }
      /* Unified SpeechOutputPipeline server-side TTS synthesis idempotency guard for /api/tts fallback */
      const synthDedup = speechOutputPipeline.checkSynthIdempotency({
        speechItemId: typeof body.speechItemId === 'string' ? body.speechItemId : '',
        utteranceId: typeof body.utteranceId === 'string' ? body.utteranceId : '',
        index: typeof body.index === 'number' ? body.index : 0,
        triggerSource: 'fallback',
        allowReplay: Boolean(body.allowReplay),
      })
      if (synthDedup.duplicate) {
        audioArbitrator.recordStage({
          stage: 'drop',
          utteranceId: body.utteranceId || null,
          index: typeof body.index === 'number' ? body.index : 0,
          generation: requestedGen,
          dropReason: `DUPLICATE_SUPPRESSED:${synthDedup.reason}`,
        })
        res.writeHead(204, {
          'X-Amadeus-Dedup-Blocked': '1',
          'Access-Control-Allow-Origin': '*',
        })
        res.end()
        return
      }
      if (typeof body.text === 'string' && body.text.trim()) {
        registerTtsEchoRef({
          speechText: body.text,
          subtitleText: typeof body.subtitleText === 'string' ? body.subtitleText : '',
          durationMs: Math.max(1500, Math.min(18000, body.text.length * 160)),
        })
      }

      const localCfg = loadLocalConfigSafe()
      const incomingCfg = body.ttsConfig ?? {}
      const provider =
        incomingCfg.provider || persistedSettings.ttsProvider || (localCfg?.fishAudio?.apiKey ? 'fish-audio' : 'openai-compat')
      const resolvedApiKey =
        (typeof incomingCfg.apiKey === 'string' && incomingCfg.apiKey.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.apiKey : '')
      const rawLang =
        (typeof body.speechLanguage === 'string' && body.speechLanguage.trim()) ||
        (typeof incomingCfg.speechLanguage === 'string' && incomingCfg.speechLanguage.trim()) ||
        (persistedSettings.speechLanguage && persistedSettings.speechLanguage !== 'follow-subtitle'
          ? persistedSettings.speechLanguage
          : persistedSettings.subtitleLanguage === 'ja'
            ? 'ja'
            : persistedSettings.subtitleLanguage === 'en'
              ? 'en'
              : persistedSettings.subtitleLanguage === 'zh'
                ? 'zh'
                : inferAutoSpeechLanguageFromText(cleanTtsText))
      const resolvedSpeechLanguage = ['zh', 'ja', 'en'].includes(rawLang.toLowerCase()) ? rawLang.toLowerCase() : 'zh'
      console.info(
        `[Amadeus][lang-check] route=/api/tts sub=${persistedSettings.subtitleLanguage || 'auto'} sp=${persistedSettings.speechLanguage || 'follow-subtitle'} resolved=${resolvedSpeechLanguage}`,
      )
      const langSlotVoice =
        resolvedSpeechLanguage === 'zh'
          ? persistedSettings.ttsVoiceZh
          : resolvedSpeechLanguage === 'ja'
            ? persistedSettings.ttsVoiceJa
            : resolvedSpeechLanguage === 'en'
              ? persistedSettings.ttsVoiceEn
              : ''
      const resolvedVoice =
        (typeof incomingCfg.voice === 'string' && incomingCfg.voice.trim()) ||
        langSlotVoice ||
        (typeof persistedSettings.ttsVoice === 'string' && persistedSettings.ttsVoice.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.voiceId : '')
      const resolvedBaseUrl =
        (typeof incomingCfg.baseUrl === 'string' && incomingCfg.baseUrl.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.baseUrl : '')
      const resolvedModel =
        (typeof incomingCfg.model === 'string' && incomingCfg.model.trim()) ||
        (provider === 'fish-audio' ? localCfg?.fishAudio?.model || 's2.1-pro-free' : '')

      const ctrl = new AbortController()
      activeControllers.add(ctrl)
      let synthCommitted = false
      try {
        const result = await ttsStage.synthesizeAudio({
          provider,
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          model: resolvedModel,
          voice: resolvedVoice,
          speechLanguage: resolvedSpeechLanguage,
          appId: incomingCfg.appId,
          cluster: incomingCfg.cluster,
          speed:
            typeof incomingCfg.speed === 'number'
              ? incomingCfg.speed
              : Number(persistedSettings.ttsSpeed) || 1.0,
          text: cleanTtsText,
          generation: requestedGen,
          signal: ctrl.signal,
        })
        if (result.code === 'stale-generation' || requestedGen < amadeus.currentGeneration() || ctrl.signal.aborted) {
          sendJson(res, 409, {
            ok: false,
            code: 'stale-generation',
            message: result.message || 'TTS discarded after barge-in.',
            currentGeneration: amadeus.currentGeneration(),
          })
          return
        }
        if (!result.ok || !result.audioBuffer || result.audioBuffer.length === 0) {
          console.warn(
            `[Amadeus][tts] /api/tts failed (releasing idempotency lock): provider=${provider} model=${resolvedModel || 'default'} code=${result?.code || 'empty'} message=${String(result?.message || '').slice(0, 140)}`,
          )
          sendJson(res, 502, result.ok ? { ok: false, code: 'empty-audio', message: 'TTS returned 0 bytes.' } : result)
          return
        }
        synthCommitted = true
        res.writeHead(200, {
          'Content-Type': result.mimeType || 'audio/mpeg',
          'Cache-Control': 'no-store',
          'X-Amadeus-Generation': String(requestedGen),
          'Access-Control-Allow-Origin': '*',
        })
        res.end(result.audioBuffer)
      } finally {
        if (!synthCommitted && synthDedup.speechItemId) {
          speechOutputPipeline.releaseSynthIdempotency({ speechItemId: synthDedup.speechItemId })
        }
        activeControllers.delete(ctrl)
      }
      return
    }

    if (req.method === 'POST' && (pathname === '/api/sensory/video/frame' || pathname === '/api/sensory/screen/frame')) {
      const isScreen = pathname === '/api/sensory/screen/frame'
      const chName = isScreen ? 'screen' : 'video'
      const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
      const pushFn = sensory ? (isScreen ? sensory.pushScreenFrame : sensory.pushVideoFrame) : null
      if (typeof pushFn !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-sensory-stream bundle is not active' })
        return
      }
      const body = await readJsonBody(req, 6 * 1024 * 1024).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const rawUrl =
        typeof body.imageDataUrl === 'string' && body.imageDataUrl.startsWith('data:image/')
          ? body.imageDataUrl
          : typeof body.rawImageBase64 === 'string' && body.rawImageBase64.startsWith('data:image/')
            ? body.rawImageBase64
            : null
      const isStaleGen = typeof body.generation === 'number' && body.generation < amadeus.currentGeneration()
      if (rawUrl && !isStaleGen) {
        const w = body.width || (isScreen ? 1280 : 640)
        const h = body.height || (isScreen ? 720 : 480)
        pushVisualRingFrame({
          imageDataUrl: rawUrl,
          mimeType: body.mimeType || 'image/jpeg',
          width: w,
          height: h,
          source: chName,
          ...(typeof body.observedAt === 'number' && Number.isFinite(body.observedAt) ? { observedAt: body.observedAt } : {}),
          ...(typeof body.summary === 'string' && body.summary.trim() ? { summary: body.summary.trim() } : {}),
          skipNodePush: true,
        })
        const visEval = await evaluateVisualFrameProactively({
          channel: chName,
          imageDataUrl: rawUrl,
          width: w,
          height: h,
          screenHash: body.screenHash || null,
          correlationId: body.correlationId || null,
          forceAnalyze: Boolean(body.forceAnalyze),
        })
        const out =
          visEval.proactiveSensory?.skippedReason === 'duplicate-frame'
            ? { ok: true, deduplicated: true, code: 'deduplicated', proactiveSensory: visEval.proactiveSensory }
            : { ...(visEval.sensoryRes || { ok: true }), proactiveSensory: visEval.proactiveSensory }
        broadcastEvent('state', buildSanitizedState())
        sendJson(res, out.ok ? 200 : out.code === 'stale-generation' ? 409 : 429, out)
        return
      }
      const out = pushFn(body)
      if (out.proactiveDecision?.allowed && out.proactiveDecision?.spokenCandidate) {
        broadcastEvent('proactive_turn', { triggerKind: 'vision-observation', text: out.proactiveDecision.spokenCandidate, generation: amadeus.currentGeneration(), recordedAt: Date.now() })
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : out.code === 'stale-generation' ? 409 : 429, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/screen/start') {
      const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
      if (!sensory || typeof sensory.pushScreenFrame !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-sensory-stream bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch(() => ({}))
      const defaultScrMs = fpsToIntervalMs(persistedSettings.screenFps, DEFAULT_SCREEN_FPS)
      const intervalMs = Math.max(100, Math.min(30000, Number(body.intervalMs) || defaultScrMs))
      screenActiveIntervalMs = intervalMs
      /* R-4 race-free activation: allocate monotonic token & fresh AbortController BEFORE any await. */
      screenSessionToken += 1
      const myToken = screenSessionToken
      screenObserveActive = true
      if (screenAbortCtrl) {
        try { screenAbortCtrl.abort('restarted') } catch {}
      }
      screenAbortCtrl = new AbortController()
      const mySignal = screenAbortCtrl.signal
      persistedSettings = { ...persistedSettings, screenObserveEnabled: true }
      savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
      propagateSettingsToComponents(persistedSettings)
      if (screenObserveTimer !== null) {
        clearInterval(screenObserveTimer)
        screenObserveTimer = null
      }
      lastScreenObservedHash = null
      const firstSample = await captureAndProcessScreenOnce({
        forceDescribe: true,
        skipSlowDescribe: false,
        asyncEval: true,
        token: myToken,
        signal: mySignal,
      })
      /* CRITICAL: Never arm interval if user stopped or restarted while firstSample was awaiting! */
      if (screenObserveActive && myToken === screenSessionToken && firstSample.ok) {
        const tickScreen = () => {
          if (!screenObserveActive || myToken !== screenSessionToken) {
            if (screenObserveTimer !== null) {
              clearInterval(screenObserveTimer)
              screenObserveTimer = null
            }
            return
          }
          void captureAndProcessScreenOnce({
            forceDescribe: false,
            skipSlowDescribe: false,
            asyncEval: true,
            token: myToken,
            signal: mySignal,
          }).catch(() => {})
        }
        activeScreenRunnerFn = tickScreen
        screenObserveTimer = setInterval(tickScreen, screenActiveIntervalMs)
      } else if (myToken === screenSessionToken) {
        screenObserveActive = false
        persistedSettings = { ...persistedSettings, screenObserveEnabled: false }
        savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, firstSample.ok || firstSample.code === 'stopped' ? 200 : 503, {
        ok: Boolean(firstSample.ok),
        screenActive: screenObserveActive && screenObserveTimer !== null,
        sessionToken: myToken,
        intervalMs,
        firstSample,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/screen/capture-once') {
      const prevEnabled = Boolean(persistedSettings.screenObserveEnabled)
      if (!prevEnabled) {
        propagateSettingsToComponents({ ...persistedSettings, screenObserveEnabled: true })
      }
      const sample = await captureAndProcessScreenOnce({ forceDescribe: true })
      if (!prevEnabled && screenObserveTimer === null) {
        propagateSettingsToComponents(persistedSettings)
      }
      sendJson(res, sample.ok ? 200 : 503, sample)
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/screen/stop') {
      const body = await readJsonBody(req).catch(() => ({}))
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'user-stop-screen'
      const stopped = stopManagedScreenObserve(reason)
      sendJson(res, 200, stopped)
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/video/start') {
      const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
      if (!sensory || typeof sensory.pushVideoFrame !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-sensory-stream bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch(() => ({}))
      const defaultCamMs = fpsToIntervalMs(persistedSettings.cameraFps, DEFAULT_CAMERA_FPS)
      const intervalMs = Math.max(40, Math.min(30000, Number(body.intervalMs) || defaultCamMs))
      videoActiveIntervalMs = intervalMs
      const cameraIndex = Number.isInteger(body.cameraIndex) ? body.cameraIndex : 0
      /* R-4 race-free activation: allocate monotonic token & fresh AbortController BEFORE any await. */
      videoSessionToken += 1
      const myToken = videoSessionToken
      videoObserveActive = true
      if (videoAbortCtrl) {
        try { videoAbortCtrl.abort('restarted') } catch {}
      }
      videoAbortCtrl = new AbortController()
      const mySignal = videoAbortCtrl.signal
      persistedSettings = { ...persistedSettings, videoCallEnabled: true }
      savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
      propagateSettingsToComponents(persistedSettings)
      const sampleVideoOnce = async () => {
        if (!videoObserveActive || myToken !== videoSessionToken) return { ok: false, code: 'stopped' }
        if (videoCaptureInFlight) return { ok: false, code: 'throttled' }
        videoCaptureInFlight = true
        let cap = null
        try {
          cap =
            typeof videoCaptureFn === 'function'
              ? await videoCaptureFn(cameraIndex)
              : await captureNativeSingleFrame(cameraIndex, { trackSet: activeVideoChildProcs, signal: mySignal })
          if (!videoObserveActive || myToken !== videoSessionToken) return { ok: false, code: 'stopped' }
          if (!cap || !cap.ok || !cap.imageDataUrl) return { ok: false, error: cap?.error || 'camera_capture_failed' }
          videoTotalCaptured += 1
          videoLastCapturedAt = Date.now()
          pushVisualRingFrame({
            imageDataUrl: cap.imageDataUrl,
            fastImageDataUrl: cap.fastImageDataUrl || cap.imageDataUrl,
            blockGrid: Array.isArray(cap.blockGrid) ? cap.blockGrid : null,
            mimeType: 'image/jpeg',
            width: cap.width || 1280,
            height: cap.height || 720,
            source: 'video',
            skipNodePush: true,
          })
        } finally {
          /* Phase R-1: Release capture lock immediately after acquiring frame; NEVER block capture on slow VLM / main-brain! */
          videoCaptureInFlight = false
        }
        void evaluateVisualFrameProactively({
          channel: 'video',
          imageDataUrl: cap.imageDataUrl,
          fastImageDataUrl: cap.fastImageDataUrl || cap.imageDataUrl,
          blockGrid: Array.isArray(cap.blockGrid) ? cap.blockGrid : null,
          width: cap.width || 1280,
          height: cap.height || 720,
          correlationId: `vid-${Date.now()}`,
          forceAnalyze: false,
          syncAwaitPerception: false,
        }).catch((err) => {
          console.warn('[Amadeus][visual-vlm] async video eval error:', err instanceof Error ? err.message : String(err))
        })
        return {
          ok: true,
          asyncEval: true,
          sensoryAccepted: true,
          bufferedFrames: cameraFrameBuffer.length,
          provenanceKind: 'inference',
          rawBytesContainedInWorkspace: false,
        }
      }
      if (videoObserveTimer !== null) {
        clearInterval(videoObserveTimer)
        videoObserveTimer = null
      }
      const firstSample = await sampleVideoOnce()
      /* CRITICAL: Never arm interval if user stopped or restarted while firstSample was awaiting! */
      if (videoObserveActive && myToken === videoSessionToken && (firstSample.ok || firstSample.code === 'throttled')) {
        const tickVideo = () => {
          if (!videoObserveActive || myToken !== videoSessionToken) {
            if (videoObserveTimer !== null) {
              clearInterval(videoObserveTimer)
              videoObserveTimer = null
            }
            return
          }
          void sampleVideoOnce().catch(() => {})
        }
        activeVideoRunnerFn = tickVideo
        videoObserveTimer = setInterval(tickVideo, videoActiveIntervalMs)
      } else if (myToken === videoSessionToken) {
        videoObserveActive = false
        persistedSettings = { ...persistedSettings, videoCallEnabled: false }
        savePersistedSettingsFileSafe(persistedSettings, resolvedSettingsPath)
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, firstSample.ok || firstSample.code === 'stopped' ? 200 : 503, {
        ok: Boolean(firstSample.ok),
        videoActive: videoObserveActive && videoObserveTimer !== null,
        sessionToken: myToken,
        intervalMs,
        firstSample,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/video/stop') {
      const body = await readJsonBody(req).catch(() => ({}))
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'user-stop-video'
      const stopped = stopManagedVideoObserve(reason)
      sendJson(res, 200, stopped)
      return
    }

    if (req.method === 'GET' && pathname === '/api/dsh/questions') {
      const questions =
        typeof amadeus.listPendingUserQuestions === 'function' ? amadeus.listPendingUserQuestions() : []
      const faults =
        typeof amadeus.listRecentSessionFaults === 'function' ? amadeus.listRecentSessionFaults() : []
      sendJson(res, 200, { ok: true, questions, faults })
      return
    }

    if (req.method === 'POST' && pathname === '/api/dsh/questions/answer') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.answerUserQuestion !== 'function') {
        sendJson(res, 503, { ok: false, error: 'userQuestions seam unavailable' })
        return
      }
      const out = await amadeus.answerUserQuestion({
        questionId: String(body.questionId || ''),
        answers: Array.isArray(body.answers) ? body.answers : [],
        answeredBy: body.answeredBy === 'amadeus-delegated' ? 'amadeus-delegated' : body.answeredBy === 'user-voice' ? 'user-voice' : 'user-ui',
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : 404, out)
      return
    }

    if (req.method === 'GET' && pathname === '/api/work-sessions') {
      const includeArchived = urlObj.searchParams.get('includeArchived') === '1'
      const sessions =
        typeof amadeus.listWorkSessions === 'function' ? amadeus.listWorkSessions({ includeArchived }) : []
      sendJson(res, 200, { ok: true, sessions })
      return
    }

    if (req.method === 'POST' && pathname === '/api/work-sessions') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      if (typeof amadeus.registerWorkSession !== 'function') {
        sendJson(res, 503, { ok: false, error: 'workSessionRegistry unavailable' })
        return
      }
      const out = amadeus.registerWorkSession(body)
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : 400, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/work-sessions/archive') {
      const body = await readJsonBody(req).catch(() => ({}))
      if (typeof amadeus.archiveWorkSession !== 'function') {
        sendJson(res, 503, { ok: false, error: 'workSessionRegistry unavailable' })
        return
      }
      const out = amadeus.archiveWorkSession(String(body.workSessionId || ''), String(body.reason || 'user-archived'))
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, out.ok ? 200 : 404, out)
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/region') {
      const body = await readJsonBody(req).catch(() => ({}))
      const rawReg = body.region && typeof body.region === 'object' ? body.region : null
      const tb = {
        source: ['camera', 'screen', 'window', 'region'].includes(String(body.source || '').toLowerCase())
          ? String(body.source).toLowerCase()
          : rawReg
            ? 'region'
            : activeVisionTargetBinding.source,
        ...(body.hwnd !== undefined ? { hwnd: body.hwnd ? String(body.hwnd).trim() : null } : {}),
        ...(body.title !== undefined ? { title: body.title ? String(body.title).trim() : null } : {}),
        ...(rawReg && Number(rawReg.width) > 0 && Number(rawReg.height) > 0
          ? {
              region: {
                x: Math.max(0, Math.round(Number(rawReg.x) || 0)),
                y: Math.max(0, Math.round(Number(rawReg.y) || 0)),
                width: Math.max(16, Math.round(Number(rawReg.width))),
                height: Math.max(16, Math.round(Number(rawReg.height))),
              },
            }
          : body.region === null
            ? { region: null }
            : {}),
        ...(typeof body.fps === 'number' && Number.isFinite(body.fps) ? { fps: body.fps } : {}),
        ...(typeof body.quality === 'string' && body.quality.trim() ? { quality: body.quality.trim() } : {}),
      }
      activeVisionTargetBinding = {
        ...activeVisionTargetBinding,
        ...tb,
      }
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `vis-region-${Date.now()}`,
        policy: { targetBinding: activeVisionTargetBinding },
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, ctrlRes.ok ? 200 : 400, {
        ok: Boolean(ctrlRes.ok),
        targetBinding: activeVisionTargetBinding,
        receipts: ctrlRes.receipts || [],
      })
      return
    }

    if (req.method === 'GET' && pathname === '/api/vision/windows') {
      const listed = await listLocalWindows()
      sendJson(res, listed.ok ? 200 : 503, listed)
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/window/attach') {
      const body = await readJsonBody(req).catch(() => ({}))
      const target = String(body.hwnd || body.target || body.title || '').trim()
      if (!target) {
        sendJson(res, 400, { ok: false, error: 'hwnd or title is required' })
        return
      }
      const node = createWindowCaptureNode({
        hwnd: target,
        windowTitle: typeof body.title === 'string' ? body.title : target,
      })
      const existing = attachedWindowNodes.get(node.nodeId)
      if (existing) {
        sendJson(res, 200, { ok: true, nodeId: node.nodeId, alreadyAttached: true })
        return
      }
      const disposeNode = typeof amadeus.registerNode === 'function' ? amadeus.registerNode(node) : () => {}
      attachedWindowNodes.set(node.nodeId, { node, dispose: disposeNode })
      const firstInsp = await node.inspect({ refresh: true })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, firstInsp.ok ? 200 : 502, { ok: Boolean(firstInsp.ok), nodeId: node.nodeId, inspection: firstInsp })
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/window/detach') {
      const body = await readJsonBody(req).catch(() => ({}))
      const nid = String(body.nodeId || '').trim()
      const entry = attachedWindowNodes.get(nid)
      if (!entry) {
        sendJson(res, 404, { ok: false, error: `window node not attached: ${nid}` })
        return
      }
      const ctrlRes = await entry.node.control({ action: 'cancelAndDrain', reason: 'user-window-detach' })
      try { entry.dispose() } catch {}
      attachedWindowNodes.delete(nid)
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, { ok: true, nodeId: nid, receipts: ctrlRes.receipts || [] })
      return
    }

    if (req.method === 'GET' && pathname === '/api/vision/timeline') {
      const streamParam = urlObj.searchParams.get('stream') || 'all'
      const windowMs = Math.max(0, Number(urlObj.searchParams.get('windowMs')) || 300_000)
      const maxItems = Math.max(1, Math.min(64, Number(urlObj.searchParams.get('maxItems')) || 24))
      const insp = visualStreamNode.inspect({
        windowMs,
        maxItems,
        filter: streamParam === 'camera' || streamParam === 'screen' ? { stream: streamParam } : {},
      })
      sendJson(res, 200, {
        ok: true,
        ...insp,
        observerDiag: visualWatchObserver.getDiagnostics(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/watch') {
      const body = await readJsonBody(req).catch(() => ({}))
      const op = String(body.op || (body.removeWatch ? 'remove' : body.clearWatches ? 'clear' : 'add')).trim()
      const policy = {}
      if (op === 'clear') policy.clearWatches = true
      else if (op === 'remove') policy.removeWatch = body.watchId || body.removeWatch || ''
      else if (body.condition) {
        const wid = body.watchId || `vw-${Date.now()}`
        policy.addWatch = {
          watchId: wid,
          stream: body.stream === 'screen' ? 'screen' : body.stream === 'camera' ? 'camera' : 'all',
          condition: String(body.condition).trim(),
          qualityHint: body.qualityHint === 'high' ? 'high' : undefined,
        }
        const intTxt = String(
          body.intentionText ||
            body.goalContext ||
            body.responseIntent ||
            body.reply ||
            body.followUp ||
            body.task ||
            body.actionText ||
            '',
        ).trim()
        if (intTxt) {
          upsertStandingIntention({ watchId: wid, triggerCondition: String(body.condition).trim(), intentionText: intTxt })
        }
        if (durableExecutionStore && typeof durableExecutionStore.upsertWatch === 'function') {
          durableExecutionStore.upsertWatch({
            watchId: wid,
            stream: policy.addWatch.stream,
            condition: policy.addWatch.condition,
            ...(policy.addWatch.qualityHint ? { qualityHint: policy.addWatch.qualityHint } : {}),
          })
        }
      }
      if (['auto', 'fast', 'high'].includes(body.defaultQuality || body.visionQualityMode)) {
        policy.defaultQuality = body.defaultQuality || body.visionQualityMode
      }
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `api-vision-watch-${Date.now()}`,
        policy,
      })
      if (policy.removeWatch || policy.clearWatches) {
        purgePendingVisualProactive(policy.removeWatch || '')
      }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, ctrlRes.ok ? 200 : 400, {
        ok: Boolean(ctrlRes.ok),
        receipts: ctrlRes.receipts || [],
        activeWatches: visualStreamNode.listActiveWatches('all'),
        qualityMode: visualStreamNode.getQualityMode(),
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/sensory/stop') {
      const sensory = amadeus.getRuntimeHandle('sensory:stream-controller')
      if (!sensory || typeof sensory.stopAll !== 'function') {
        sendJson(res, 503, { ok: false, code: 'unsupported', error: 'amadeus-sensory-stream bundle is not active' })
        return
      }
      const body = await readJsonBody(req).catch(() => ({}))
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'studio-sensory-stop'
      const target =
        body.channel === 'video'
          ? stopManagedVideoObserve(reason)
          : body.channel === 'screen'
            ? stopManagedScreenObserve(reason)
            : {
                ok: true,
                screenActive: false,
                videoActive: false,
                receipts: [
                  ...stopManagedScreenObserve(reason).receipts,
                  ...stopManagedVideoObserve(reason).receipts,
                ],
              }
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, target)
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/capture-native') {
      const body = await readJsonBody(req).catch(() => ({}))
      const avatarCtrl = getAvatarCtrl()
      if (!avatarCtrl) {
        sendJson(res, 503, { ok: false, error: 'amadeus-avatar-vision bundle is not active' })
        return
      }
      const cameraIndex = Number.isInteger(body.cameraIndex) ? body.cameraIndex : 0
      const cap = await captureNativeSingleFrame(cameraIndex)
      if (!cap.ok || !cap.imageDataUrl) {
        sendJson(res, 503, {
          ok: false,
          source: 'native-camera',
          error: cap.error || 'native_camera_capture_failed',
        })
        return
      }
      const width = Number(cap.width) || 640
      const height = Number(cap.height) || 480
      const rawImageBase64 = cap.imageDataUrl
      let descriptionHint = `用户通过单帧本地相机采集了一帧 ${width}x${height} 画面`
      let confidence = 0.65
      let visionModelUsed = 'local-meta'
      const localCfg = loadLocalConfigSafe()
      const llmCfg = body.llmConfig ?? {}

      /* Try 1: DSH Desktop native ctx.llm + ctx.attachments (e.g. deepseek-v4.1-flash). */
      const dshModels = await listDshModelsSafe()
      const dshVis =
        llmCfg.dshProvider && llmCfg.dshModel
          ? { provider: llmCfg.dshProvider, model: llmCfg.dshModel }
          : chooseVisionDshModel(dshModels)
      let described = false
      let visionDebug = null
      if (dshVis && typeof amadeus.describeDshImage === 'function') {
        const commaIdx = rawImageBase64.indexOf(',')
        if (commaIdx > 0) {
          const bytes = Buffer.from(rawImageBase64.slice(commaIdx + 1), 'base64')
          const dshRes = await amadeus.describeDshImage({
            provider: dshVis.provider,
            model: dshVis.model,
            imageBuffer: bytes,
            mimeType: 'image/jpeg',
            promptText: '请简洁客观描述这张画面里的主体、环境与光线，不要编造看不清的细节。',
          })
          if (dshRes.ok && dshRes.value.text.trim().length > 0) {
            descriptionHint = dshRes.value.text.trim().slice(0, 280)
            confidence = 0.84
            visionModelUsed = `dsh:${dshVis.provider}/${dshVis.model}`
            described = true
          } else {
            visionDebug = dshRes.ok ? 'dsh-vision-empty-text' : `${dshRes.code}:${dshRes.message}`
          }
        }
      }

      /* Try 2: Local DeepSeek / OpenAI-compatible vision API. */
      if (!described) {
        const vKey = (typeof llmCfg.apiKey === 'string' && llmCfg.apiKey.trim()) || localCfg?.deepseek?.apiKey
        const vBase =
          (typeof llmCfg.baseUrl === 'string' && llmCfg.baseUrl.trim()) ||
          localCfg?.deepseek?.baseUrl ||
          'https://api.deepseek.com/v1'
        const vModel =
          (typeof llmCfg.visionModel === 'string' && llmCfg.visionModel.trim()) ||
          localCfg?.deepseek?.visionModel ||
          'deepseek-flash'
        if (vKey) {
          const visionRes = await streamOpenAiCompatibleChat({
            baseUrl: vBase,
            apiKey: vKey,
            model: vModel,
            maxTokens: 140,
            messages: [
              {
                role: 'system',
                content: '用一句简洁中文客观描述画面主体和环境光线，不要编造看不清的细节。',
              },
              {
                role: 'user',
                content: [
                  { type: 'text', text: '请简洁描述这张画面。' },
                  { type: 'image_url', image_url: { url: rawImageBase64 } },
                ],
              },
            ],
          })
          if (visionRes.ok && visionRes.text.trim().length > 0) {
            descriptionHint = visionRes.text.trim().slice(0, 280)
            confidence = 0.82
            visionModelUsed = `direct:${vModel}`
          }
        }
      }

      /* Raw image stays strictly on private edge.vision.raw-frames; Workspace gets inference-only summary. */
      const pushRes = avatarCtrl.observeRawFrame({
        frameId: `native-cam-${Date.now()}`,
        width,
        height,
        rawImageBase64,
        descriptionHint,
        confidence,
        correlationId: `native-vis-${Date.now()}`,
      })

      /* CF-5 Decommission: studio-bridge no longer mutates topology behind GW/TopologyRuntime's back (read-only snapshot only) */
      const selfPipelineView =
        typeof amadeus.getSelfTopologySnapshot === 'function'
          ? formatSelfPipelineSnapshot(amadeus.getSelfTopologySnapshot())
          : null

      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: Boolean(pushRes.ok),
        source: 'native-camera',
        backend: cap.backend || 'cv2',
        width,
        height,
        bytes: cap.bytes || 0,
        provenanceKind: 'inference',
        confidence,
        summary: descriptionHint,
        visionModelUsed,
        ...(visionDebug ? { visionDebug } : {}),
        rawImageBroadcastedToWorkspace: false,
        previewDataUrl: rawImageBase64,
        selfPipeline: selfPipelineView,
      })
      return
    }

    if (req.method === 'POST' && pathname === '/api/vision/frame') {
      const body = await readJsonBody(req, 4 * 1024 * 1024).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const avatarCtrl = getAvatarCtrl()
      if (!avatarCtrl) {
        sendJson(res, 503, { ok: false, error: 'amadeus-avatar-vision bundle is not active' })
        return
      }
      const width = Math.min(320, Math.max(32, Number(body.width) || 320))
      const height = Math.min(240, Math.max(32, Number(body.height) || 240))
      const rawImageBase64 = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : ''
      let descriptionHint =
        typeof body.descriptionHint === 'string' && body.descriptionHint.trim().length > 0
          ? body.descriptionHint.trim().slice(0, 260)
          : `用户手动捕获了一帧 ${width}x${height} 摄像头画面`
      let confidence = typeof body.confidence === 'number' ? body.confidence : 0.65
      let visionModelUsed = 'local-meta'
      let visionDebug = null

      const localCfg = loadLocalConfigSafe()
      const llmCfg = body.llmConfig ?? {}

      /* Only invoke real multimodal vision when caller did not supply a synthetic test hint and image bytes are present. */
      if (!body.descriptionHint && rawImageBase64.startsWith('data:image/')) {
        /* Try 1: DSH Desktop native ctx.llm + ctx.attachments (e.g. deepseek-v4.1-flash). */
        const dshModels = await listDshModelsSafe()
        const dshVis =
          (llmCfg.dshProvider && llmCfg.dshModel
            ? { provider: llmCfg.dshProvider, model: llmCfg.dshModel }
            : chooseVisionDshModel(dshModels))
        let described = false
        if (dshVis && typeof amadeus.describeDshImage === 'function') {
          const commaIdx = rawImageBase64.indexOf(',')
          const mimeMatch = /^data:(image\/[^;]+);base64,/i.exec(rawImageBase64)
          if (commaIdx > 0) {
            const bytes = Buffer.from(rawImageBase64.slice(commaIdx + 1), 'base64')
            const dshRes = await amadeus.describeDshImage({
              provider: dshVis.provider,
              model: dshVis.model,
              imageBuffer: bytes,
              mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg',
              promptText: '请简洁客观描述这张画面里的主体和光线。',
            })
            if (dshRes.ok && dshRes.value.text.trim().length > 0) {
              descriptionHint = dshRes.value.text.trim().slice(0, 280)
              confidence = 0.82
              visionModelUsed = `dsh:${dshVis.provider}/${dshVis.model}`
              described = true
            }
          }
        }

        /* Try 2: Local DeepSeek / OpenAI-compatible vision API (deepseek-flash / DeepSeek-V4.1-Flash). */
        if (!described) {
          const vKey = (typeof llmCfg.apiKey === 'string' && llmCfg.apiKey.trim()) || localCfg?.deepseek?.apiKey
          const vBase = (typeof llmCfg.baseUrl === 'string' && llmCfg.baseUrl.trim()) || localCfg?.deepseek?.baseUrl || 'https://api.deepseek.com/v1'
          const vModel = (typeof llmCfg.visionModel === 'string' && llmCfg.visionModel.trim()) || localCfg?.deepseek?.visionModel || 'deepseek-flash'
          if (vKey) {
            const visionRes = await streamOpenAiCompatibleChat({
              baseUrl: vBase,
              apiKey: vKey,
              model: vModel,
              maxTokens: 140,
              messages: [
                {
                  role: 'system',
                  content: '用一句简洁中文客观描述画面主体和环境光线，不要编造看不清的细节。',
                },
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: '请简洁描述这张画面。' },
                    { type: 'image_url', image_url: { url: rawImageBase64 } },
                  ],
                },
              ],
            })
            if (visionRes.ok && visionRes.text.trim().length > 0) {
              descriptionHint = visionRes.text.trim().slice(0, 280)
              confidence = 0.8
              visionModelUsed = `direct:${vModel}`
            }
          }
        }
      }

      /* Raw image stays strictly on private edge.vision.raw-frames; Workspace gets inference-only summary. */
      const pushRes = avatarCtrl.observeRawFrame({
        frameId: `live-cam-${Date.now()}`,
        width,
        height,
        rawImageBase64,
        descriptionHint,
        confidence,
        correlationId: `vis-${Date.now()}`,
      })
      broadcastEvent('state', buildSanitizedState())
      sendJson(res, 200, {
        ok: pushRes.ok,
        provenanceKind: 'inference',
        confidence,
        summary: descriptionHint,
        visionModelUsed,
        ...(visionDebug ? { visionDebug } : {}),
        rawImageBroadcastedToWorkspace: false,
      })
      return
    }

  /* CF-1 Mechanical Input Separation helper: internal-record or non-human inputSource NEVER enters role:'user'! */
  const handleNonHumanChatStreamIngress = (body, userText, res) => {
    const explicitInputSource = typeof body.inputSource === 'string' && body.inputSource.trim() ? body.inputSource.trim() : null
    const explicitDataPurpose = typeof body.dataPurpose === 'string' && body.dataPurpose.trim() ? body.dataPurpose.trim().toLowerCase() : null
    const physicalGuard =
      typeof amadeus.guardInternalControlNotUserRole === 'function'
        ? amadeus.guardInternalControlNotUserRole({
            role: 'user',
            physicalType: body.physicalType,
            internalControl: body.internalControl === true || body.internalReminder === true || body.isInternal === true,
            provenance: body.provenance,
            text: userText,
          })
        : { allowed: true }
    const isNonHumanSource =
      !physicalGuard.allowed ||
      (explicitInputSource !== null && !TRUSTED_HUMAN_SOURCES.has(explicitInputSource)) ||
      body.internalControl === true ||
      body.internalReminder === true ||
      body.isInternal === true
    const isInternalOnly = !physicalGuard.allowed || explicitDataPurpose === 'internal-record' || isInternalRecordText(userText)
    if (!isInternalOnly && !isNonHumanSource) return false
    const nowTs = Date.now()
    const corr = typeof body.correlationId === 'string' && body.correlationId.trim() ? body.correlationId.trim() : `corr-nonhuman-${nowTs}`
    if (typeof amadeus.submitTemporalPacket === 'function') {
      amadeus.submitTemporalPacket(
        {
          protocolVersion: '1.0',
          tier: 'component-gw',
          nodeId: explicitInputSource || 'internal-reminder',
          messageId: `msg-nh-${nowTs}`,
          correlationId: corr,
          causationId: null,
          generation: amadeus.currentGeneration(),
          temporal: { observedAt: nowTs, deltaMs: 0, deltaBaseline: 'first', durationMs: 0, expiresAt: nowTs + 600_000 },
          folded: { stage: isInternalOnly ? 'internal-record' : 'reminder', summary: userText.slice(0, 220), provenance: 'fact', evidenceIds: [corr] },
          salience: { mode: 'unprompted-anomaly', score: isInternalOnly ? 0.2 : 0.72 },
          dataPurpose: isInternalOnly ? 'internal-record' : 'human-expression',
        },
        { bucketKey: isInternalOnly ? 'internal' : `source:${explicitInputSource || 'internal-reminder'}`, nowMs: nowTs },
      )
    }
    sendJson(res, 200, {
      ok: true,
      absorbed: isInternalOnly,
      admitted: true,
      spokeAloud: false,
      ledgerWrittenAsUser: false,
      inputSource: explicitInputSource || 'internal-record',
      dataPurpose: isInternalOnly ? 'internal-record' : 'human-expression',
    })
    return true
  }

  const resolveVerifiedHumanSource = (body) => {
    const s = typeof body.inputSource === 'string' && body.inputSource.trim() ? body.inputSource.trim() : null
    return s || (body.source === 'voice' ? 'human-voice' : 'human-ui')
  }

    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req).catch((e) => ({ __error: e.message }))
      if (body.__error) {
        sendJson(res, 400, { ok: false, error: body.__error })
        return
      }
      const userText = typeof body.text === 'string' ? body.text.trim() : ''
      if (!userText) {
        sendJson(res, 400, { ok: false, error: 'text is required' })
        return
      }
      if (handleNonHumanChatStreamIngress(body, userText, res)) return
      const verifiedHumanSource = resolveVerifiedHumanSource(body)

      const arbitrationMode = typeof body.arbitrationMode === 'string' ? body.arbitrationMode.trim() : ''
      const routerRunningForeground =
        nativeRouter.isAvailable() &&
        nativeRouter.getStatus().status === 'running' &&
        (!activeRouterTurn || activeRouterTurn.priority === 'human')
      const preserveInFlight =
        arbitrationMode === 'append-stream' ||
        arbitrationMode === 'queue-after-current' ||
        arbitrationMode === 'steer-active' ||
        body.steer === true ||
        (routerRunningForeground && !body.bargeIn)
      const wasInterrupted = !preserveInFlight && (activeControllers.size > 0 || Boolean(body.bargeIn))
      if (wasInterrupted) {
        triggerBargeIn('new-turn-barge-in')
      }
      lastUserTurnAt = Date.now()
      speechOutputPipeline.invalidateDeferredSpeech?.({ reason: 'user-new-turn' })

      const generation = amadeus.currentGeneration()
      turnSeq += 1
      const utteranceId = `live-utt-${generation}-${turnSeq}`
      const correlationId = typeof body.correlationId === 'string' ? body.correlationId : `live-corr-${turnSeq}`
      const personaName =
        typeof body.personaName === 'string' && body.personaName.trim()
          ? body.personaName.trim()
          : persistedSettings.personaName
      const personaStyle =
        typeof body.personaStyle === 'string' && body.personaStyle.trim()
          ? body.personaStyle.trim()
          : persistedSettings.personaStyle
      lastPersonaName = personaName
      lastPersonaStyle = personaStyle
      const mergedLlmCfg = {
        mode: persistedSettings.llmMode,
        dshProvider: persistedSettings.dshProvider,
        dshModel: persistedSettings.dshModel,
        model: persistedSettings.directModel,
        visionModel: persistedSettings.visionModel,
        ...(body.llmConfig && typeof body.llmConfig === 'object' ? body.llmConfig : {}),
      }
      lastLlmConfig = mergedLlmCfg

      const ctrl = new AbortController()
      activeControllers.add(ctrl)

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      })

      /* M2-G0: detect genuine client disconnects on res 'close' (!res.writableEnded), not req 'close'. */
      res.on('close', () => {
        if (!res.writableEnded && !ctrl.signal.aborted) ctrl.abort('client-disconnected')
      })

      let userEntryRecorded = false
      const recordUserInputOnce = (interruptedFlag = false) => {
        if (userEntryRecorded) return
        userEntryRecorded = true
        recordChatEntry({
          role: 'user',
          content: userText,
          interrupted: interruptedFlag,
          provenance: 'user-input',
          inputSource: verifiedHumanSource,
          trustedHumanInput: true,
          utteranceId,
          correlationId,
          causationId: null,
          generation,
        })
      }

      try {
        const turnStartedAt = Date.now()
        /* M2-G0: Persist user turn upfront so any subsequent abort/error/timeout never loses user input from chat ledger. */
        recordUserInputOnce(false)
        const localCfg = loadLocalConfigSafe()

        /* R-5 Mechanical safety gate (zero business/domain regexes): handles explicit emergency stop, pending DSH approval & 1B checkpoint resolution. */
        let directiveOverride = ''
        const pendingNative = typeof amadeus.listPendingApprovals === 'function' ? amadeus.listPendingApprovals() : []
        if (pendingNative.length > 0 && typeof amadeus.resolvePendingApproval === 'function') {
          const norm = userText.trim().replace(/[。！!.,，\s]+$/g, '')
          const approveMatch = /^(同意|允许|批准|放行|通过|可以|approve|allow)$/i.test(norm)
          const denyMatch = /^(拒绝|不同意|不允许|驳回|禁止|不批|deny|reject)$/i.test(norm)
          if (approveMatch || denyMatch) {
            const top = pendingNative[0]
            const dec = approveMatch ? 'approve' : 'deny'
            const r = await amadeus.resolvePendingApproval({ approvalId: top.approvalId, decision: dec })
            if (r.ok) {
              directiveOverride = `已机械执行你的审批决定（${dec === 'approve' ? '允许' : '拒绝'}会话「${top.sessionTitle}」的工具 ${top.toolName}）。请用一句话简洁告知用户。`
            }
          }
        }
        const safety =
          typeof amadeus.evaluateMechanicalSafetyGate === 'function'
            ? amadeus.evaluateMechanicalSafetyGate({ text: userText })
            : { action: 'delegate', reason: 'no-safety-gate' }

        if (
          (safety.action === 'checkpoint-negotiate' || safety.action === 'checkpoint-resolve') &&
          safety.targetCheckpointId &&
          (safety.suggestedDecision === 'approve' ||
            safety.suggestedDecision === 'steer' ||
            safety.suggestedDecision === 'cancel') &&
          typeof amadeus.resolveCheckpoint === 'function'
        ) {
          const resolved = await amadeus.resolveCheckpoint({
            checkpointId: safety.targetCheckpointId,
            decision: safety.suggestedDecision,
            steerText: userText,
          })
          if (typeof amadeus.dispatchControlFrame === 'function') {
            amadeus.dispatchControlFrame({
              kind: 'CheckpointFrame',
              reason: `checkpoint-${safety.suggestedDecision}:${safety.targetCheckpointId}`,
              correlationId,
            })
          }
          if (resolved.ok && resolved.checkpoint) {
            directiveOverride = `已按你的决定机械处置检查点「${resolved.checkpoint.title}」（状态：${resolved.checkpoint.status}）。请用简短自然口语向用户确认。`
          }
        }

        /* Unified Stage 1+2 Foreground Duplex Topology: topo.foreground.duplex owns 100% of live foreground turns (zero zombie amadeus-k4-foreground). */
        const canUseNativeRouter = nativeRouter.isAvailable() && !body.forceDemo && !directiveOverride && userText.trim().length > 0
        let activeTopology = await ensureForegroundDuplexTopology()
        if (!activeTopology && !canUseNativeRouter) {
          writeSse(res, 'error', {
            utteranceId,
            generation,
            message: `Foreground duplex topology could not be compiled (${lastTopologyCompileError || 'topo.foreground.duplex unavailable'}).`,
          })
          res.end()
          return
        }

        const selectedWorkspaceId =
          typeof body.selectedWorkspaceId === 'string' && body.selectedWorkspaceId.trim()
            ? body.selectedWorkspaceId.trim()
            : typeof body.workspaceId === 'string' && body.workspaceId.trim()
              ? body.workspaceId.trim()
              : persistedSettings.defaultWorkspaceId || null
        /* Milestone 1.4 Hot Path: when nativeRouter handles the turn, read memory caches in <1ms and refresh asynchronously;
         * NEVER block foreground human chat on listDshSessions / listDshModels / evaluateControlPlane! */
        const dshWorkspaceContext = canUseNativeRouter
          ? getFastWorkspaceContext(selectedWorkspaceId)
          : await buildSanitizedDshWorkspaceContext(selectedWorkspaceId)

        /* Automatically negotiate standard dual-port channels (text-stream + structured-envelope). */
        ensureDefaultPortChannels()

        const availableDshModels = body.forceDemo
          ? []
          : canUseNativeRouter
            ? getFastDshModels()
            : await listDshModelsSafe()
        const preferredModel = chooseDefaultDshModel(availableDshModels)
        const activeSemanticModelName =
          mergedLlmCfg.dshProvider && mergedLlmCfg.dshModel
            ? `dsh:${mergedLlmCfg.dshProvider}/${mergedLlmCfg.dshModel}`
            : preferredModel
              ? `dsh:${preferredModel.provider}/${preferredModel.model}`
              : mergedLlmCfg.mode === 'direct'
                ? `direct:${mergedLlmCfg.model || 'deepseek-flash'}`
                : 'local-demo-dual-port'

        const liveControlPlaneAdapter = (input) => ({
          action: 'keep-hot-path',
          reason: `dual-port-semantic-pipeline:ws=${String(input?.event?.metadata?.selectedWorkspaceId ?? 'none')}`,
          modelUsed: activeSemanticModelName,
        })

        let controlPlaneSummary = null
        if (!canUseNativeRouter && typeof amadeus.evaluateControlPlane === 'function') {
          try {
            const cpOutcome = await amadeus.evaluateControlPlane(
              {
                eventId: `cp-${correlationId}`,
                kind: 'user-utterance',
                summary: redactSecretTokens(userText).slice(0, 240),
                channelScope: 'foreground',
                metadata: {
                  selectedWorkspaceId,
                  workspaceCount: dshWorkspaceContext.workspaces.length,
                  activeSessionCount: dshWorkspaceContext.recentSessions.length,
                },
                occurredAt: Date.now(),
              },
              {
                adapter: typeof controlPlaneAdapter === 'function' ? controlPlaneAdapter : liveControlPlaneAdapter,
                signal: ctrl.signal,
              },
            )
            controlPlaneSummary = {
              ok: Boolean(cpOutcome?.ok),
              action: cpOutcome?.decision?.action ?? 'keep-hot-path',
              reason: cpOutcome?.decision?.reason ?? 'control-plane-evaluated',
              modelUsed: cpOutcome?.decision?.modelUsed ?? activeSemanticModelName,
              topologyChanged: Boolean(cpOutcome?.topologyChanged),
            }
            if (cpOutcome?.topologyChanged) {
              const refreshed = await ensureForegroundDuplexTopology()
              if (refreshed) activeTopology = refreshed
            }
          } catch (cpErr) {
            controlPlaneSummary = {
              ok: false,
              action: 'keep-hot-path',
              reason: cpErr instanceof Error ? cpErr.message : String(cpErr),
              modelUsed: activeSemanticModelName,
              topologyChanged: false,
            }
          }
        }

        const topoIdSafe = activeTopology?.topologyId ?? 'dsh-native-router'
        const topoRevSafe = activeTopology?.revision ?? 1
        const topoCapsSafe = activeTopology?.selectedCapabilities ?? ['dsh-native-router']
        const initialEmotion = detectEmotion(userText)
        const initialL2d = EMOTION_TO_LIVE2D[initialEmotion] ?? EMOTION_TO_LIVE2D.neutral
        const hasRealSemanticModel = !body.forceDemo && activeSemanticModelName !== 'local-demo-dual-port'
        lastRouteTelemetry = {
          mode: hasRealSemanticModel
            ? 'dual-port-semantic-orchestrated'
            : topoCapsSafe.includes('cap.cognition.deliberation')
              ? 'hybrid-orchestrated'
              : 'fast-direct',
          reason: controlPlaneSummary
            ? `cp:${controlPlaneSummary.action}(${controlPlaneSummary.reason})|k4:${topoIdSafe}@rev${topoRevSafe}`
            : `k4-topology:${topoIdSafe}@rev${topoRevSafe}`,
          deliberationSkipped: !hasRealSemanticModel && !topoCapsSafe.includes('cap.cognition.deliberation'),
          topologySummary: `${topoCapsSafe.join(' -> ')} | structuredSignal -> amadeus-dsh-session-dispatcher`,
          selectedWorkspaceId,
          controlPlane: controlPlaneSummary,
          recordedAt: Date.now(),
        }

        const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
        turnManager?.beginUtterance?.({ utteranceId, generation, sentences: [], fullText: '' })

        writeSse(res, 'meta', {
          utteranceId,
          correlationId,
          generation,
          topologyId: topoIdSafe,
          topologyRevision: topoRevSafe,
          selectedWorkspaceId,
          controlPlane: controlPlaneSummary,
          emotion: initialEmotion,
          live2d: initialL2d,
          stage: 'speech-composer',
          projectionOnly: true,
        })

        let speechSummary = null
        let deliveredUtterance = null
        let streamedText = ''
        let streamedDeltaSeq = 0

        const signalTurnContext = {
          utteranceId,
          correlationId,
          generation,
          dshWorkspaceContext,
          selectedWorkspaceId,
          res,
          signal: ctrl.signal,
          pendingPromises: [],
          executedActions: [],
        }
        activeSignalContexts.set(correlationId, signalTurnContext)

        const directStreamFn = async ({ system, history, userText: promptText, signal, onDelta }) => {
          const directKey =
            (typeof mergedLlmCfg.apiKey === 'string' && mergedLlmCfg.apiKey.trim()) ||
            (mergedLlmCfg.mode === 'direct' || !body.forceDemo ? localCfg?.deepseek?.apiKey : '')
          if (!directKey || body.forceDemo) return { ok: false }
          const directBase =
            (typeof mergedLlmCfg.baseUrl === 'string' && mergedLlmCfg.baseUrl.trim()) ||
            localCfg?.deepseek?.baseUrl ||
            'https://api.deepseek.com/v1'
          const directModel =
            (typeof mergedLlmCfg.model === 'string' && mergedLlmCfg.model.trim()) ||
            localCfg?.deepseek?.chatModel ||
            'deepseek-flash'
          const resStream = await streamOpenAiCompatibleChat({
            baseUrl: directBase,
            apiKey: directKey,
            model: directModel,
            messages: [
              { role: 'system', content: system },
              ...history.map((m) => ({ role: m.role, content: m.text })),
              { role: 'user', content: promptText },
            ],
            maxTokens: 1536,
            temperature: 0.75,
            signal,
            onDelta,
          })
          return { ...resStream, route: `direct:${directModel}` }
        }

        const sourceClientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : null
        const sourceRole = body.clientRole === 'pet' ? 'pet' : 'main'
        if (sourceClientId) {
          /* Spec 016: Active chat sender renews/reclaims audio lease immediately so dead pet never starves main UI. */
          claimAudioOwner({ clientId: sourceClientId, role: sourceRole, force: sourceRole === 'pet' || !(petChildProc && !petChildProc.killed) })
        }
        const resolvedAudioOwnerId = getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId
        broadcastEvent('chat_sync', {
          phase: 'user',
          sourceClientId,
          utteranceId,
          generation,
          text: userText,
          audioOwnerClientId: resolvedAudioOwnerId,
          recordedAt: Date.now(),
        })

        let llmFirstTokenAt = null
        let firstClauseAt = null
        let llmDoneAt = null

        /* Isolated per-channel visual attachment (screen vs camera never evict each other) governed by user-configured
         * contextMaxImages / contextImagesUnlimited settings (zero brittle keyword gate blocking screen vision). */
        const screenActiveNow = screenObserveTimer !== null
        const videoActiveNow = videoObserveTimer !== null
        if (screenActiveNow) {
          const latestScreen = screenFrameBuffer[screenFrameBuffer.length - 1]
          if (!latestScreen || Date.now() - latestScreen.capturedAt > 2000) {
            if (canUseNativeRouter) {
              /* Milestone 1.4 Hot Path: read latest buffered frames immediately; never block foreground chat on sync screenshot! */
              void captureAndProcessScreenOnce({ forceDescribe: false, skipSlowDescribe: true }).catch(() => {})
            } else {
              await captureAndProcessScreenOnce({ forceDescribe: false, skipSlowDescribe: true }).catch(() => {})
            }
          }
        }
        const screenAvailable = screenFrameBuffer.length > 0
        const videoAvailable = videoActiveNow && cameraFrameBuffer.length > 0
        const visualStreamActive = screenActiveNow || screenAvailable || videoActiveNow || uploadedFrameBuffer.length > 0
        const wantsVisualCompare = /(?:对比|比较|连续|变化|动作|前后|几帧|刚才这几个)/.test(userText)
        const unlimitedImages = Boolean(persistedSettings.contextImagesUnlimited)
        const configuredMaxImages = Math.max(1, Math.min(200, Number(persistedSettings.contextMaxImages) || 10))
        const activeChannels = (screenAvailable ? 1 : 0) + (videoAvailable ? 1 : 0)
        const desiredPerTurn = wantsVisualCompare
          ? unlimitedImages
            ? screenFrameBuffer.length + cameraFrameBuffer.length + uploadedFrameBuffer.length
            : Math.min(configuredMaxImages, Math.max(3, activeChannels * 2))
          : activeChannels + (uploadedFrameBuffer.length > 0 ? 1 : 0)
        const maxVisualImages = visualStreamActive
          ? unlimitedImages
            ? Math.max(desiredPerTurn, screenFrameBuffer.length + cameraFrameBuffer.length + uploadedFrameBuffer.length)
            : Math.min(configuredMaxImages, desiredPerTurn)
          : 0

        const pickedFrames = []
        if (maxVisualImages > 0) {
          if (wantsVisualCompare) {
            const merged = [
              ...(screenAvailable ? screenFrameBuffer : []),
              ...(videoAvailable ? cameraFrameBuffer : []),
              ...uploadedFrameBuffer,
            ].sort((a, b) => a.capturedAt - b.capturedAt)
            pickedFrames.push(...(unlimitedImages ? merged : merged.slice(-maxVisualImages)))
          } else {
            if (screenAvailable) {
              pickedFrames.push(screenFrameBuffer[screenFrameBuffer.length - 1])
            }
            if (videoAvailable) {
              pickedFrames.push(cameraFrameBuffer[cameraFrameBuffer.length - 1])
            }
            if (uploadedFrameBuffer.length > 0) {
              pickedFrames.push(uploadedFrameBuffer[uploadedFrameBuffer.length - 1])
            }
          }
        }
        const finalPicked = unlimitedImages ? pickedFrames : pickedFrames.slice(-Math.max(0, maxVisualImages))
        const visualImagesForTurn = []
        const attachedSources = []
        for (const frame of finalPicked) {
          const commaIdx = frame.imageDataUrl.indexOf(',')
          if (commaIdx > 0) {
            visualImagesForTurn.push({
              imageBuffer: Buffer.from(frame.imageDataUrl.slice(commaIdx + 1), 'base64'),
              mimeType: frame.mimeType || 'image/jpeg',
              label: frame.label || (frame.source === 'screen' ? '[屏幕画面]' : '[摄像头画面]'),
            })
            attachedSources.push(frame.source)
          }
        }
        const visionBudgetTelemetry = {
          visualStreamActive,
          screenActive: screenActiveNow,
          videoActive: videoActiveNow,
          screenBufferedFrames: screenFrameBuffer.length,
          cameraBufferedFrames: cameraFrameBuffer.length,
          bufferedRingFrames: screenFrameBuffer.length + cameraFrameBuffer.length,
          attachedImageCount: visualImagesForTurn.length,
          attachedSources,
          maxAllowed: unlimitedImages ? null : maxVisualImages,
          configuredMaxImages,
          unlimitedImages,
          historicalImagesStripped: true,
        }

        const tieredMemory = chatLedger.buildTieredContext({
          query: userText,
          rawLimit: 28,
          recallLimit: 6,
        })
        knowledgeIndex.extractUserModelHintsFromTurn(userText, correlationId)
        const memoryContextParts = []
        /* Phase A-1.2a Fix: Anti-truncation Visual Episodic Memory placed FIRST so cognition prompt budget never clips dual boundaries. */
        const visualEpisodicTimeline = visualStreamNode.formatVisualMemoryForPrompt({
          attachedFrames: finalPicked,
          configuredMaxImages,
          maxItems: 64,
        })
        if (visualEpisodicTimeline) memoryContextParts.push(visualEpisodicTimeline)
        if (tieredMemory.rollingSummary) memoryContextParts.push(tieredMemory.rollingSummary)
        if (tieredMemory.recalledEntries.length > 0) {
          memoryContextParts.push(
            '按需召回历史片段：\n' +
              tieredMemory.recalledEntries
                .map((e) => `[${e.role}|${new Date(e.recordedAt).toISOString().slice(5, 16)}] ${e.content.slice(0, 200)}`)
                .join('\n'),
          )
        }
        const memoryContextText = memoryContextParts.join('\n')
        const knowledgeQueryRes = knowledgeIndex.queryKnowledge({
          query: userText,
          workspaceId: selectedWorkspaceId,
          limit: 8,
        })
        const knowledgeContextText = knowledgeIndex.formatKnowledgeContextForPrompt({
          query: userText,
          workspaceId: selectedWorkspaceId,
          limit: 8,
        })

        /* Amadeus Global Workspace unification (R-2 / R-3 / R-6): project bounded memory recall & knowledge hits
         * into WorkspaceFrame as classification-tagged candidates so all authorized participants share one unified
         * consciousness stage while restricted audiences never see ungranted private slices. */
        try {
          if (amadeus.workspace && typeof amadeus.workspace.submitCandidate === 'function') {
            const toSafeEnvelopeId = (raw, prefix = 'id') => String(raw || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120) || `${prefix}-${Date.now()}`
            const wsNow = Date.now(), safeCorrId = toSafeEnvelopeId(correlationId, 'corr')
            if (tieredMemory.recalledEntries.length > 0) {
              const topRec = tieredMemory.recalledEntries[0], recEvId = toSafeEnvelopeId(topRec.entryId, 'chat')
              amadeus.workspace.submitCandidate(makeWsEnvelope({
                messageId: toSafeEnvelopeId(`mem-cand-${safeCorrId}-${wsNow}`, 'mem'), correlationId: safeCorrId, participantId: 'amadeus-chat-ledger', generation, nowMs: wsNow, kind: 'candidate', classification: 'memory-recall',
                provenance: { kind: 'fact', originId: 'amadeus-chat-ledger', evidenceIds: [recEvId], summary: `[记忆召回] ${redactSecretTokens(topRec.content).slice(0, 200)}`, confidence: 0.9 },
                payload: { candidateId: toSafeEnvelopeId(`cand-mem-${safeCorrId}`, 'cmem'), priority: 75, payloadSummary: `[记忆召回] ${redactSecretTokens(topRec.content).slice(0, 220)}`, detailRef: recEvId },
              }), wsNow)
            }
            if (knowledgeQueryRes.hits.length > 0) {
              const topHit = knowledgeQueryRes.hits[0], hitEvId = toSafeEnvelopeId(topHit.id || topHit.pointer, 'kbhit')
              amadeus.workspace.submitCandidate(makeWsEnvelope({
                messageId: toSafeEnvelopeId(`kb-cand-${safeCorrId}-${wsNow}`, 'kb'), correlationId: safeCorrId, participantId: 'amadeus-knowledge-index', generation, nowMs: wsNow, kind: 'candidate', classification: 'knowledge-hit',
                provenance: { kind: ['fact', 'user', 'inference'].includes(topHit.provenance) ? topHit.provenance : 'fact', originId: 'amadeus-knowledge-index', evidenceIds: [hitEvId], summary: `[知识索引|${topHit.pointer}] ${redactSecretTokens(topHit.title)}: ${redactSecretTokens(topHit.summary).slice(0, 180)}`, confidence: 0.88 },
                payload: { candidateId: toSafeEnvelopeId(`cand-kb-${safeCorrId}`, 'ckb'), priority: 80, payloadSummary: `[${topHit.pointer}] ${redactSecretTokens(topHit.title)}: ${redactSecretTokens(topHit.summary).slice(0, 180)}`, detailRef: hitEvId },
              }), wsNow)
            }
            if (typeof amadeus.workspace.selectFocus === 'function') amadeus.workspace.selectFocus(wsNow)
          }
        } catch {}

        /* Milestone 1: When DSH 0.2.3 Native Persistent Router is available, route foreground chat directly
         * through nativeRouter.followup()/steer() (single-pass with strong-schema Tools & assistant-stream -> SpeechOutputPipeline). */
        const ambientTelemetry = buildAmbientTelemetrySnapshot()
        const preActionReceipts = []
        if (canUseNativeRouter) {
          routerTurnSeq += 1
          const routerPending = []
          const makeSegmentId = (segIdx) => `${utteranceId}:seg-${segIdx}`
          const turn = {
            turnId: `fg-${routerTurnSeq}`,
            priority: 'human',
            fullText: '',
            segmentText: '',
            segmentIndex: 0,
            segmentClauseIdx: 0,
            segments: [],
            clauseBuf: '',
            clauseIdx: 0,
            stepCount: 0,
            lastAttemptKey: '',
            aborted: false,
            streamRes: res,
            avatarFilter: createAvatarTagFilter((patch) => dispatchAvatarAction(patch, { streamRes: res })),
            onStepCommit(info) {
              if (ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
              const segId = makeSegmentId(info.segmentIndex)
              const nextSegId = makeSegmentId(info.nextSegmentIndex)
              recordUserInputOnce(false)
              recordChatEntry({
                role: 'assistant',
                content: info.text,
                interrupted: false,
                provenance: 'assistant-turn',
                utteranceId: segId,
                segmentId: segId,
                stepIndex: info.stepIndex,
                generation,
              })
              const commitPayload = {
                utteranceId,
                segmentId: segId,
                nextSegmentId: nextSegId,
                segmentIndex: info.segmentIndex,
                stepIndex: info.stepIndex,
                text: info.text,
                generation,
              }
              writeSse(res, 'step_commit', commitPayload)
              broadcastEvent('chat_sync', { phase: 'step_commit', sourceClientId, ...commitPayload })
            },
            onStepBoundary(info) {
              if (ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
              writeSse(res, 'step_boundary', { utteranceId, segmentId: makeSegmentId(info.segmentIndex || 0), nextSegmentId: makeSegmentId(info.nextSegmentIndex || 1), generation, ...info })
            },
            onDelta(delta) {
              if (ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
              if (llmFirstTokenAt === null) llmFirstTokenAt = Date.now()
              streamedDeltaSeq += 1
              streamedText += delta
              const segId = makeSegmentId(turn.segmentIndex || 0)
              writeSse(res, 'delta', { utteranceId, segmentId: segId, segmentIndex: turn.segmentIndex || 0, generation, seq: streamedDeltaSeq, delta })
              broadcastEvent('chat_sync', { phase: 'delta', sourceClientId, utteranceId, segmentId: segId, segmentIndex: turn.segmentIndex || 0, generation, seq: streamedDeltaSeq, delta, audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId })
            },
            onClause(cleanClause, idx) {
              if (ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
              const nowTs = Date.now()
              if (firstClauseAt === null) firstClauseAt = nowTs
              const delivery =
                typeof speechOutputPipeline.decideSpeechDelivery === 'function'
                  ? speechOutputPipeline.decideSpeechDelivery({ text: cleanClause, source: 'chat', ttsEnabled: persistedSettings.ttsEnabled !== false })
                  : { action: 'speak-now', reason: 'default' }
              if (delivery.action === 'skip-voice-text-only' || delivery.action === 'defer-to-workspace') {
                return
              }
              const segId = makeSegmentId(turn.segmentIndex || 0)
              const segClauseNum = turn.segmentClauseIdx++
              routerPending.push(
                speechOutputPipeline.prepareClause({ source: 'chat', utteranceId: segId, clauseIndex: segClauseNum, subtitleText: cleanClause, speechText: cleanClause, generation, preferredClientId: sourceClientId, preferredRole: sourceRole, signal: ctrl.signal }).then((gated) => {
                  if (!gated || !gated.accepted || gated.duplicate || ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
                  if (gated.speechText) turn.emittedSpeechClauses.push(gated.speechText)
                  turnManager?.appendUtteranceSentence?.({ utteranceId, generation, sentence: gated.subtitleText || gated.speechText })
                  const sentPayload = { speechItemId: gated.speechItemId || `${segId}:${gated.index}`, triggerSource: 'clause', utteranceId: segId, parentUtteranceId: utteranceId, segmentId: segId, segmentIndex: turn.segmentIndex || 0, generation, index: gated.index, text: gated.subtitleText, subtitleText: gated.subtitleText, speechText: gated.speechText, subtitleLanguage: gated.subtitleLanguage, speechLanguage: gated.speechLanguage, dualTrack: gated.dualTrack, speakAloud: gated.speakAloud, ttsEnabled: persistedSettings.ttsEnabled !== false, ttsVoice: gated.ttsVoice, ttsSpeed: gated.ttsSpeed, pipelineSource: 'unified-speech-output-pipeline', emotion: initialEmotion, live2d: initialL2d, emittedAt: nowTs, audioOwnerClientId: gated.audioOwnerClientId }
                  writeSse(res, 'sentence', sentPayload)
                  broadcastEvent('chat_sync', { phase: 'sentence', sourceClientId, ...sentPayload })
                }),
              )
            },
            onEnd: null,
            emittedSpeechClauses: [],
          }
          let resolveTurnDone = () => {}
          turn.donePromise = new Promise((r) => {
            resolveTurnDone = r
          })
          const isSteerTurn = body.steer === true || arbitrationMode === 'steer-active'
          const isExplicitSimultaneous =
            arbitrationMode === 'simultaneous-overlap' || duplexStreamMode === 'simultaneous-overlap'
          const isAppendStream = arbitrationMode === 'append-stream'
          const isExplicitInterrupt =
            body.bargeIn === true || arbitrationMode === 'interrupt-foreground' || arbitrationMode === 'barge-in'
          const isConcurrentAppend = isExplicitSimultaneous || isAppendStream
          const onAbortRouter = () => {
            turn.aborted = true
            if (activeRouterTurn === turn && !isConcurrentAppend) {
              nativeRouter.cancel({ kind: 'user' })
            }
          }
          ctrl.signal.addEventListener('abort', onAbortRouter, { once: true })
          try {
            let turnHandled = false
            let turnDonePayload = null
            let turnInterruptedPayload = null
            let parallelInstanceUsed = null

            const evaluateTurnArbitration = async () => {
              const checkLiveHumanBusy = () => {
                const routerStatusNow = nativeRouter.getStatus()
                const activeTurnIsHuman = Boolean(
                  activeRouterTurn && activeRouterTurn.priority === 'human' && !activeRouterTurn.aborted,
                )
                return (
                  activeTurnIsHuman ||
                  (routerStatusNow.status === 'running' && (!activeRouterTurn || activeRouterTurn.priority === 'human'))
                )
              }
              let liveHumanRouterBusy = checkLiveHumanBusy()
              /* 1a. Explicit simultaneous-overlap while foreground turn is mid-flight -> spawn parallel Language instance immediately! */
              if (isExplicitSimultaneous && liveHumanRouterBusy) {
                return {
                  decision: 'parallel-language',
                  reason: 'simultaneous-overlap-parallel-language',
                }
              }
              /* 1b. Ordinary append-stream while another foreground turn is running: wait up to 120ms for fast turns to finish
               * cleanly without cross-talk; if still busy, steer the single primary router cleanly (NEVER spawn a competing
               * parallel-language mouth on ordinary chat — parallel-language is strictly reserved for simultaneous-overlap!). */
              if (isAppendStream && liveHumanRouterBusy) {
                const curActive = activeRouterTurn
                if (curActive && curActive.donePromise) {
                  await Promise.race([
                    curActive.donePromise,
                    new Promise((r) => setTimeout(r, 120)),
                  ])
                }
                liveHumanRouterBusy = checkLiveHumanBusy()
                if (liveHumanRouterBusy) {
                  return {
                    decision: 'steer-active',
                    reason: 'append-stream-single-mouth-steer',
                  }
                }
                return {
                  decision: 'direct',
                  reason: 'append-stream-clean-handoff',
                }
              }
              /* 2. Explicit hard barge-in / interrupt-foreground while foreground turn is active -> cancel ONLY foreground-dialog (NEVER background workers)! */
              if (isExplicitInterrupt && liveHumanRouterBusy) {
                return {
                  decision: 'interrupt-foreground',
                  reason: 'dialog-mode-foreground-yield',
                }
              }
              /* 3. Explicit supplement OR mid-turn human utterance while router is running -> fuse live via nativeRouter.steer()! */
              if (isSteerTurn || liveHumanRouterBusy) {
                return {
                  decision: 'steer-active',
                  reason: isSteerTurn ? 'supplement-steer-fusion' : 'mid-turn-live-steer',
                }
              }
              /* 4. Foreground idle (even when 2+ background workers are running!) -> direct immediate response! */
              return {
                decision: 'direct',
                reason: 'foreground-idle-direct',
              }
            }

            const executeRouterTurn = async ({ arbitrationDecision }) => {
              const settleRouterPendingWithAudit = async () => {
                if (routerPending.length === 0) return
                const settled = await Promise.allSettled(routerPending)
                for (const item of settled) {
                  if (item.status === 'rejected') {
                    console.warn(
                      `[Amadeus][clause-dispatch] rejected (corr=${correlationId}, utt=${utteranceId}):`,
                      item.reason instanceof Error ? item.reason.message : String(item.reason),
                    )
                  }
                }
              }
              /* Phase C0 (2.2 / C0-3): When GW or Language circuit-breaker is tripped, return honest refusal
               * and NEVER resurrect Router as a fallback second mouth! */
              const cbStart = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
              if (cbStart?.gwUnavailable || cbStart?.languageUnavailable) {
                const cbCode = cbStart.gwUnavailable ? 'gw-unavailable' : 'language-unavailable'
                turnInterruptedPayload = { utteranceId, correlationId, generation, reason: cbCode, code: cbCode, text: '' }
                turnHandled = true
                return { ok: false, code: cbCode, text: '', utteranceId, routeUsed: cbCode }
              }
              /* Brain-Body MVP Decoupled Path: 0-tool single-step streaming Talker + parallel non-blocking Async Router!
               * Active whenever real DSH ctx.llm.stream AND nativeRouter are both available (zero blocking on worker_dispatch/tools). */
              if (isDecoupledTalkerActive() && arbitrationDecision !== 'parallel-language') {
                humanTurnPendingCount += 1
                activeHumanTurns.set(turn.turnId, turn)
                try {
                  const { talkerRes, asyncRouterDispatched, plannedSpeechIntent } = await runDecoupledForegroundTalkerStep({
                    userText,
                    utteranceId,
                    correlationId,
                    generation,
                    pickedFrames: finalPicked,
                    sourceClientId,
                    sourceRole,
                    mergedLlmCfg,
                    availableDshModels,
                    preferredModel,
                    signal: ctrl.signal,
                    streamRes: res,
                    onDelta: (d) => turn.onDelta(d),
                    onClause: (c, i) => turn.onClause(c, i),
                    initialEmotion,
                    initialL2d,
                  })
                  await settleRouterPendingWithAudit()
                  llmDoneAt = Date.now()
                  if (llmFirstTokenAt === null && typeof talkerRes.timing?.firstTokenAt === 'number') {
                    llmFirstTokenAt = talkerRes.timing.firstTokenAt
                  }
                  const talkerTtftMs =
                    typeof talkerRes.timing?.ttftMs === 'number'
                      ? talkerRes.timing.ttftMs
                      : llmFirstTokenAt !== null
                        ? Math.max(0, llmFirstTokenAt - turnStartedAt)
                        : null
                  const talkerFirstClauseMs = firstClauseAt !== null ? Math.max(0, firstClauseAt - turnStartedAt) : null
                  const talkerHeadStartMs = firstClauseAt !== null ? Math.max(0, llmDoneAt - firstClauseAt) : null
                  const finalText = stripAvatarControlTags(talkerRes.text || streamedText).trim()
                  const finalSegId = makeSegmentId(0)
                  const effLang = speechOutputPipeline.resolveEffectiveLanguages?.() || { subtitleLanguage: persistedSettings.subtitleLanguage, speechLanguage: persistedSettings.speechLanguage, dualTrack: false }
                  const interrupted = Boolean(talkerRes.interrupted || ctrl.signal.aborted || turn.aborted || generation < amadeus.currentGeneration())
                  if (!interrupted && (talkerRes.code === 'language-unavailable' || talkerRes.code === 'gw-unavailable')) {
                    turnInterruptedPayload = { utteranceId, correlationId, generation, reason: talkerRes.code, code: talkerRes.code, text: '' }
                    turnHandled = true
                    return { ok: false, code: talkerRes.code, text: '', utteranceId, routeUsed: talkerRes.code }
                  }
                  if (!interrupted && talkerRes.ok) {
                    recordUserInputOnce(false)
                    if (finalText) {
                      turn.segments.push({ segmentIndex: 0, stepIndex: 1, text: finalText })
                      recordChatEntry({
                        role: 'assistant',
                        content: finalText,
                        interrupted: false,
                        provenance: 'decoupled-talker-turn',
                        utteranceId: finalSegId,
                        correlationId: talkerRes.correlationId || correlationId,
                        causationId: (talkerRes.speechIntent || plannedSpeechIntent)?.intentId || `tfp-user-${utteranceId}`,
                        segmentId: finalSegId,
                        stepIndex: 1,
                        generation,
                      })
                    }
                    turnDonePayload = {
                      utteranceId,
                      correlationId: talkerRes.correlationId || correlationId,
                      speechIntent: talkerRes.speechIntent || plannedSpeechIntent,
                      segmentId: finalSegId,
                      segments: turn.segments,
                      generation,
                      topologyId: FOREGROUND_DUPLEX_TOPOLOGY_ID,
                      topologyRevision: topoRevSafe,
                      executedNodes: ['studio-turn-in', 'turn-arbiter', 'talker-single-step', 'speech-sanitizer', 'speaker-studio-sse-out', 'avatar-control'],
                      decoupledTalker: true,
                      toolCallsInTalker: 0,
                      talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
                      hotVisionInjected: Boolean(talkerRes.hotVisionInjected),
                      honestVisionDegraded: Boolean(talkerRes.honestVisionDegraded),
                      asyncRouterDispatched,
                      text: finalText,
                      fullTurnText: finalText,
                      speechText: turn.emittedSpeechClauses.length > 0 ? turn.emittedSpeechClauses.join('') : finalText,
                      subtitleLanguage: effLang.subtitleLanguage,
                      speechLanguage: effLang.speechLanguage,
                      dualTrackMode: Boolean(effLang.dualTrack),
                      emotion: initialEmotion,
                      live2d: initialL2d,
                      modelBacked: true,
                      modelRouteUsed: 'decoupled-talker-stream',
                      streamingTiming: { preRouterMs: Math.max(0, (talkerRes.timing?.startedAt ?? turnStartedAt) - turnStartedAt), ttftMs: talkerTtftMs, firstClauseMs: talkerFirstClauseMs, totalMs: Math.max(0, llmDoneAt - turnStartedAt), llmFirstTokenAt, firstClauseAt, llmDoneAt, headStartMs: talkerHeadStartMs },
                      visionBudgetTelemetry,
                      audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
                      interrupted: false,
                    }
                    turnHandled = true
                  } else if (interrupted) {
                    turnInterruptedPayload = { utteranceId, generation, reason: 'barge-in-or-abort', text: finalText }
                    turnHandled = true
                  }
                  if (turnHandled) {
                    return { text: finalText, expression: initialL2d.expression, motion: initialL2d.motion, utteranceId, routeUsed: 'decoupled-talker-stream' }
                  }
                } finally {
                  activeHumanTurns.delete(turn.turnId)
                  humanTurnPendingCount = Math.max(0, humanTurnPendingCount - 1)
                  resolveTurnDone()
                }
              }
              if (arbitrationDecision === 'parallel-language') {
                parallelLanguageSeq += 1
                const instanceId = `${FOREGROUND_DUPLEX_TOPOLOGY_ID}:language#${parallelLanguageSeq}`
                parallelInstanceUsed = instanceId
                activeHumanTurns.set(turn.turnId, turn)
                try {
                  const parOut = await runParallelLanguageInstance({
                    instanceId,
                    userText,
                    utteranceId,
                    generation,
                    sourceClientId,
                    sourceRole,
                    mergedLlmCfg,
                    availableDshModels,
                    preferredModel,
                    signal: ctrl.signal,
                    res,
                    initialEmotion,
                    initialL2d,
                    onDelta: (d) => turn.onDelta(d),
                    onClause: (c, i) => turn.onClause(c, i),
                  })
                  await settleRouterPendingWithAudit()
                  llmDoneAt = Date.now()
                  const finalText = stripAvatarControlTags(parOut.text || streamedText).trim()
                  const finalSegId = makeSegmentId(0)
                  const effLang = speechOutputPipeline.resolveEffectiveLanguages?.() || {
                    subtitleLanguage: persistedSettings.subtitleLanguage,
                    speechLanguage: persistedSettings.speechLanguage,
                    dualTrack: false,
                  }
                  if (!ctrl.signal.aborted && !turn.aborted) {
                    recordUserInputOnce(false)
                    if (finalText) {
                      turn.segments.push({ segmentIndex: 0, stepIndex: 1, text: finalText })
                      recordChatEntry({
                        role: 'assistant',
                        content: finalText,
                        interrupted: false,
                        provenance: 'parallel-language-instance',
                        utteranceId: finalSegId,
                        segmentId: finalSegId,
                        stepIndex: 1,
                        generation,
                      })
                    }
                    turnDonePayload = {
                      utteranceId,
                      segmentId: finalSegId,
                      segments: turn.segments,
                      generation,
                      topologyId: FOREGROUND_DUPLEX_TOPOLOGY_ID,
                      topologyRevision: topoRevSafe,
                      executedNodes: ['turnIn', 'turnArbiter', 'router', 'parallel-language', 'sanitizer', 'speaker', 'avatar'],
                      instanceId,
                      concurrentParallel: true,
                      text: finalText,
                      fullTurnText: finalText,
                      speechText: turn.emittedSpeechClauses.length > 0 ? turn.emittedSpeechClauses.join('') : finalText,
                      subtitleLanguage: effLang.subtitleLanguage,
                      speechLanguage: effLang.speechLanguage,
                      dualTrackMode: Boolean(effLang.dualTrack),
                      emotion: initialEmotion,
                      live2d: initialL2d,
                      modelBacked: true,
                      modelRouteUsed: 'parallel-language-instance',
                      visionBudgetTelemetry,
                      audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
                      interrupted: false,
                    }
                    turnHandled = true
                  } else {
                    turnInterruptedPayload = { utteranceId, generation, reason: 'barge-in-or-abort', text: finalText }
                    turnHandled = true
                  }
                  return {
                    text: finalText,
                    expression: initialL2d.expression,
                    motion: initialL2d.motion,
                    utteranceId,
                    routeUsed: 'parallel-language-instance',
                  }
                } finally {
                  activeHumanTurns.delete(turn.turnId)
                }
              }

              /* Foreground nativeRouter turn (direct / interrupt-foreground / steer-active) — ZERO routerTurnChain blocking! */
              humanTurnPendingCount += 1
              activeHumanTurns.set(turn.turnId, turn)
              const prevTurn = activeRouterTurn
              if (prevTurn && prevTurn !== turn) {
                if (prevTurn.priority !== 'human' && !prevTurn.isUrgent) {
                  /* Extra Human Slot: immediately yield any non-urgent background turn in 0ms! */
                  prevTurn.aborted = true
                  prevTurn.preemptedByHuman = true
                  try { nativeRouter.cancel({ kind: 'user' }) } catch {}
                } else if (arbitrationDecision === 'interrupt-foreground') {
                  /* Interrupt ONLY foreground-dialog (NEVER cancels any background Worker or background topology!). */
                  prevTurn.aborted = true
                  try { nativeRouter.cancel({ kind: 'user' }) } catch {}
                } else if (arbitrationDecision === 'steer-active') {
                  /* Mark prior turn handed off cleanly without corrupting its own SSE/segments. */
                  prevTurn.handedOffToSteer = true
                }
              }
              turn.ownedByStudioRecovery = true
              activeRouterTurn = turn
              try {
                const routerProvider = mergedLlmCfg.dshProvider || preferredModel?.provider || ''
                const routerModel = mergedLlmCfg.dshModel || preferredModel?.model || ''
                const rawInitialModelRef = routerProvider && routerModel ? { provider: routerProvider, model: routerModel } : null
                const authorizedModels = await resolveAuthorizedFailoverModelsGlobal(availableDshModels)
                const initialModelRef = pickStickyOrConfiguredRouterModel(rawInitialModelRef, authorizedModels)
                if (initialModelRef?.provider) {
                  amadeus.setActiveRouterProvider?.(initialModelRef.provider)
                }
                if (initialModelRef && typeof nativeRouter.selectModel === 'function') {
                  await nativeRouter.ensureReady?.()
                  nativeRouter.selectModel(initialModelRef)
                }
                const routerFollowupAt = Date.now()
                const preRouterMs = Math.max(0, routerFollowupAt - turnStartedAt)
                console.info(
                  `[Amadeus][lang-check] route=dsh-native-router sub=${persistedSettings.subtitleLanguage || 'auto'} sp=${persistedSettings.speechLanguage || 'follow-subtitle'} userChars=${userText.length}`,
                )

                let resumeInjectedCount = 0
                const effectiveRouterWhenIdleTimeoutMs =
                  typeof routerWhenIdleTimeoutMs === 'number' && Number.isFinite(routerWhenIdleTimeoutMs) && routerWhenIdleTimeoutMs >= 20
                    ? Math.floor(routerWhenIdleTimeoutMs)
                    : 60_000
                const runRouterAttempt = async (attemptCtx) => {
                  const attemptProv = attemptCtx?.model?.provider || initialModelRef?.provider || routerProvider || 'dsh-default'
                  const attemptMod = attemptCtx?.model?.model || initialModelRef?.model || routerModel || 'default'
                  const activeModelForAttempt =
                    attemptCtx?.model ||
                    initialModelRef ||
                    (attemptProv && attemptMod ? { provider: attemptProv, model: attemptMod } : null)
                  if (attemptCtx?.model && typeof nativeRouter.selectModel === 'function') {
                    await nativeRouter.ensureReady?.()
                    nativeRouter.selectModel({ provider: attemptCtx.model.provider, model: attemptCtx.model.model })
                  }
                  await injectWorkspaceDeltaIfChanged()
                  const allowResumePrefix =
                    Boolean(attemptCtx?.isResume) &&
                    resumeInjectedCount < 1 &&
                    !userText.trim().startsWith('[断点续跑]')
                  if (allowResumePrefix) {
                    resumeInjectedCount += 1
                    if (!turn.fullText.trim()) {
                      turn.clauseBuf = ''
                      turn.segmentText = ''
                    }
                  }
                  const basePromptForAttempt = allowResumePrefix
                    ? `[断点续跑] ${attemptCtx.resumeHint || '请核查已有进度后从断点继续，严禁重复外部副作用。'}\n用户原请求：${userText}`
                    : userText
                  const negotiatedPayload = await buildNegotiatedNativeRouterInput(
                    basePromptForAttempt,
                    finalPicked,
                    activeModelForAttempt,
                    availableDshModels,
                  )
                  const driveRequestId = `amadeus-router-req-${utteranceId}-a${attemptCtx?.attempt ?? 0}`
                  const driveRes =
                    arbitrationDecision === 'steer-active' && !attemptCtx?.isResume
                      ? await nativeRouter.steer(negotiatedPayload, { kind: 'user', requestId: driveRequestId })
                      : await nativeRouter.followup(negotiatedPayload, { kind: 'user', requestId: driveRequestId })
                  if (!driveRes.ok) {
                    const err = new Error(driveRes.error || 'native-router-dispatch-failed')
                    if (typeof amadeus.recordLlmTrafficOutcome === 'function') {
                      amadeus.recordLlmTrafficOutcome({ provider: attemptProv, model: attemptMod, caller: 'nativeRouter', status: 'error' })
                    }
                    throw err
                  }
                  await nativeRouter.whenIdle({
                    timeoutMs: effectiveRouterWhenIdleTimeoutMs,
                    bootGraceMs: Math.min(1_500, effectiveRouterWhenIdleTimeoutMs),
                  })
                  const capturedErr = typeof nativeRouter.consumeLastError === 'function' ? nativeRouter.consumeLastError() : null
                  const idleWaitTimedOut =
                    typeof nativeRouter.wasLastWaitTimedOut === 'function' && nativeRouter.wasLastWaitTimedOut()
                  if (idleWaitTimedOut && !capturedErr) {
                    /* DS P1 #3: NEVER pretend completion (return true + clear activeRouterTurn) and drop subsequent stream chunks!
                     * Mark observable still-running state, keep activeRouterTurn attached for late deltas until onStreamEnd settles it. */
                    turn.stillRunningAfterTimeout = true
                    turn.timedOutAt = Date.now()
                    turn.onLateSettlement = () => {
                      const lateText = stripAvatarControlTags(turn.segmentText || '').trim()
                      if (lateText) {
                        const lateSegId = makeSegmentId(turn.segmentIndex || 0)
                        recordChatEntry({
                          role: 'assistant',
                          content: lateText,
                          interrupted: false,
                          provenance: 'assistant-turn-late-settled',
                          utteranceId: lateSegId,
                          segmentId: lateSegId,
                          stepIndex: turn.stepCount,
                          generation,
                        })
                        broadcastEvent('chat_sync', {
                          phase: 'done',
                          utteranceId: lateSegId,
                          text: lateText,
                          generation,
                          lateSettled: true,
                          sourceClientId,
                        })
                      }
                    }
                    broadcastEvent('turn_progress', {
                      utteranceId,
                      requestId: driveRequestId,
                      status: 'running-long',
                      stillRunning: true,
                      waitMs: effectiveRouterWhenIdleTimeoutMs,
                      recordedAt: turn.timedOutAt,
                    })
                    console.warn(
                      `[Amadeus][native-router] whenIdle-timeout (${effectiveRouterWhenIdleTimeoutMs}ms) without error; preserving stream listener in observable stillRunning state`,
                    )
                    return { stillRunning: true, timedOutWait: true, requestId: driveRequestId }
                  }
                  if (capturedErr) {
                    const errObj = capturedErr instanceof Error ? capturedErr : new Error(String(capturedErr))
                    const errMsg = `${errObj.message} ${String((capturedErr && typeof capturedErr === 'object' ? capturedErr.status : '') || '')}`
                    if (/archive[-_\s]*admission|session.*archived|archived.*session/i.test(errMsg)) {
                      if (typeof nativeRouter.healSessionIfUnhealthy === 'function') {
                        await nativeRouter.healSessionIfUnhealthy('archive-admission').catch(() => {})
                      }
                    }
                    const is429 = /\b429\b|rate[\s_-]*limit|too many requests|overloaded|超出请求限流|请求限流/i.test(errMsg)
                    if (is429 && typeof amadeus.recordProviderRateLimit === 'function') {
                      const rawRetryAfter = capturedErr && typeof capturedErr === 'object' ? Number(capturedErr.retryAfterMs || 0) : 0
                      amadeus.recordProviderRateLimit(attemptProv, {
                        caller: 'nativeRouter',
                        model: attemptMod,
                        retryAfterMs: Number.isFinite(rawRetryAfter) && rawRetryAfter > 0 ? Math.max(rawRetryAfter, STICKY_MODEL_COOLDOWN_MS) : STICKY_MODEL_COOLDOWN_MS,
                      })
                    } else if (typeof amadeus.recordLlmTrafficOutcome === 'function') {
                      amadeus.recordLlmTrafficOutcome({ provider: attemptProv, model: attemptMod, caller: 'nativeRouter', status: 'error' })
                    }
                    throw errObj
                  }
                  if (typeof amadeus.recordLlmTrafficOutcome === 'function') {
                    amadeus.recordLlmTrafficOutcome({ provider: attemptProv, model: attemptMod, caller: 'nativeRouter', status: 'ok' })
                  }
                  return true
                }

                const recoveryResult =
                  typeof amadeus.executeWithSessionRecovery === 'function'
                    ? await amadeus.executeWithSessionRecovery({
                        sessionId: nativeRouter.sessionId,
                        workId: `router-turn-${utteranceId}`,
                        title: `Amadeus 会话：${userText.slice(0, 32)}`,
                        inputText: userText,
                        initialModel: initialModelRef,
                        authorizedModels,
                        ...(Array.isArray(recoveryBackoffMs) && recoveryBackoffMs.length > 0 ? { tier1BackoffMs: recoveryBackoffMs } : {}),
                        isUserCancelled: () => Boolean(ctrl.signal.aborted || turn.aborted || generation < amadeus.currentGeneration()),
                        reconnectSession: async () => {
                          if (typeof nativeRouter.reconnect === 'function') {
                            await nativeRouter.reconnect()
                          } else {
                            await nativeRouter.ensureReady?.()
                          }
                        },
                        switchModel: async (nextModel, prevModel) => {
                          await nativeRouter.ensureReady?.()
                          const ok = typeof nativeRouter.selectModel === 'function'
                            ? nativeRouter.selectModel({ provider: nextModel.provider, model: nextModel.model })
                            : false
                          if (ok) pinStickyHealthyRouterModel(nextModel, prevModel?.provider || initialModelRef?.provider || '')
                          return ok
                        },
                        onFailover: (ev) => {
                          const [toProv, ...toModParts] = String(ev?.to || '').split('/')
                          const [fromProv] = String(ev?.from || '').split('/')
                          if (toProv && toModParts.length > 0) {
                            pinStickyHealthyRouterModel({ provider: toProv, model: toModParts.join('/') }, fromProv || '')
                          }
                          console.info(`[Amadeus][recovery] model_failover ${ev.from} -> ${ev.to} reason=${ev.reason}`)
                          broadcastEvent('model_failover', ev)
                          broadcastEvent('state', buildSanitizedState())
                        },
                        onTier3Persist: async (report) => {
                          if (durableExecutionStore && typeof durableExecutionStore.upsertWork === 'function') {
                            durableExecutionStore.upsertWork({
                              workId: report.workId || `router-fail-${Date.now()}`,
                              title: report.title,
                              promptPreview: report.inputText.slice(0, 200),
                              sessionId: report.sessionId,
                              workspaceId: selectedWorkspaceId,
                              stage: 'failed',
                              assignmentStatus: 'ended',
                              lastError: `${report.lastError} | tier1=${report.tier1Attempts} models=${report.attemptedModels.join(',')}`,
                              humanHoldReason: '会话三级自主恢复已耗尽，进度已保存，网络恢复后可一键重试或人工接管',
                              unreadInputs: report.inputText
                                ? [{ id: `in-${report.at}`, text: report.inputText, fromHuman: true, at: report.at }]
                                : [],
                            })
                          }
                        },
                        runAttempt: runRouterAttempt,
                      })
                    : await runRouterAttempt({ tier: 0, attempt: 0, model: initialModelRef, isResume: false, resumeHint: null })
                        .then(() => ({ ok: true, recovered: false, userCancelled: false, exhausted: false, tierUsed: 0, failovers: [], fallbackMessage: null }))
                        .catch((err) => ({ ok: false, recovered: false, userCancelled: false, exhausted: false, tierUsed: 0, failovers: [], fallbackMessage: null, lastError: err instanceof Error ? err.message : String(err) }))

                if (!recoveryResult.ok && !recoveryResult.userCancelled && !recoveryResult.exhausted) {
                  console.warn('[Amadeus][native-router] non-recoverable dispatch failure:', recoveryResult.lastError || 'unknown')
                  return { text: '', routeUsed: 'fallback-needed' }
                }
                if (recoveryResult.exhausted && recoveryResult.fallbackMessage) {
                  const fbText = recoveryResult.fallbackMessage
                  turn.onDelta?.(fbText)
                  turn.onClause?.(fbText, turn.clauseIdx++)
                  await Promise.allSettled(routerPending)
                  llmDoneAt = Date.now()
                  recordUserInputOnce(false)
                  const finalSegId = makeSegmentId(turn.segmentIndex || 0)
                  recordChatEntry({
                    role: 'assistant',
                    content: fbText,
                    interrupted: false,
                    provenance: 'recovery-tier3-fallback',
                    utteranceId: finalSegId,
                    segmentId: finalSegId,
                    stepIndex: turn.stepCount,
                    generation,
                  })
                  const effLang = speechOutputPipeline.resolveEffectiveLanguages?.() || { subtitleLanguage: persistedSettings.subtitleLanguage, speechLanguage: persistedSettings.speechLanguage, dualTrack: false }
                  turnDonePayload = {
                    utteranceId,
                    segmentId: finalSegId,
                    segments: [{ segmentIndex: 0, stepIndex: 0, text: fbText }],
                    generation,
                    topologyId: FOREGROUND_DUPLEX_TOPOLOGY_ID,
                    topologyRevision: topoRevSafe,
                    executedNodes: ['studio-turn-in', 'turn-arbiter', 'router-speech-composer', 'session-recovery-tier3', 'speech-sanitizer', 'speaker-studio-sse-out', 'avatar-control'],
                    text: fbText,
                    fullTurnText: fbText,
                    speechText: fbText,
                    subtitleLanguage: effLang.subtitleLanguage,
                    speechLanguage: effLang.speechLanguage,
                    dualTrackMode: Boolean(effLang.dualTrack),
                    emotion: 'neutral',
                    live2d: EMOTION_TO_LIVE2D.neutral,
                    modelBacked: false,
                    modelRouteUsed: 'session-recovery-tier3',
                    recoveryExhausted: true,
                    recoveryTier: 3,
                    failovers: recoveryResult.failovers || [],
                    streamingTiming: {
                      preRouterMs,
                      ttftMs: llmFirstTokenAt !== null ? Math.max(0, llmFirstTokenAt - turnStartedAt) : null,
                      firstClauseMs: firstClauseAt !== null ? Math.max(0, firstClauseAt - turnStartedAt) : null,
                      totalMs: Math.max(0, llmDoneAt - turnStartedAt),
                      llmFirstTokenAt,
                      firstClauseAt,
                      llmDoneAt,
                      headStartMs: firstClauseAt !== null ? Math.max(0, llmDoneAt - firstClauseAt) : null,
                    },
                    visionBudgetTelemetry,
                    audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
                    interrupted: false,
                  }
                  turnHandled = true
                  return { text: fbText, expression: 'neutral', motion: 'neutral', utteranceId, routeUsed: 'session-recovery-tier3' }
                }

                await settleRouterPendingWithAudit()
                llmDoneAt = Date.now()
                const ttftMs = llmFirstTokenAt !== null ? Math.max(0, llmFirstTokenAt - turnStartedAt) : null
                const firstClauseMs = firstClauseAt !== null ? Math.max(0, firstClauseAt - turnStartedAt) : null
                const totalMs = Math.max(0, llmDoneAt - turnStartedAt)
                const routeLabel = arbitrationDecision === 'steer-active' ? 'dsh-native-router-steer' : 'dsh-native-router'
                console.info(
                  `[Amadeus][latency] preRouterMs=${preRouterMs} ttftMs=${ttftMs} firstClauseMs=${firstClauseMs} totalMs=${totalMs} route=${routeLabel}`,
                )
                const finalSegText = stripAvatarControlTags(turn.segmentText || '').trim()
                const finalSegId = makeSegmentId(turn.segmentIndex || 0)
                const effLang = speechOutputPipeline.resolveEffectiveLanguages?.() || { subtitleLanguage: persistedSettings.subtitleLanguage, speechLanguage: persistedSettings.speechLanguage, dualTrack: false }
                const interrupted = Boolean(recoveryResult.userCancelled || ctrl.signal.aborted || turn.aborted || generation < amadeus.currentGeneration())
                const fullTurnText =
                  turn.segments.length > 0
                    ? [...turn.segments.map((s) => s.text), ...(finalSegText ? [finalSegText] : [])].join('\n\n')
                    : stripAvatarControlTags(turn.fullText || streamedText)
                const finalText = finalSegText || fullTurnText
                if (!interrupted) {
                  recordUserInputOnce(false)
                  if (finalSegText) {
                    turn.segments.push({ segmentIndex: turn.segmentIndex || 0, stepIndex: turn.stepCount, text: finalSegText })
                    recordChatEntry({
                      role: 'assistant',
                      content: finalSegText,
                      interrupted: false,
                      provenance: 'assistant-turn',
                      utteranceId: finalSegId,
                      segmentId: finalSegId,
                      stepIndex: turn.stepCount,
                      generation,
                    })
                  }
                  const finalSpeechText = turn.emittedSpeechClauses.length > 0 ? turn.emittedSpeechClauses.join('') : finalText
                  turnDonePayload = {
                    utteranceId,
                    segmentId: finalSegId,
                    segments: turn.segments,
                    generation,
                    topologyId: FOREGROUND_DUPLEX_TOPOLOGY_ID,
                    topologyRevision: topoRevSafe,
                    executedNodes: ['studio-turn-in', 'turn-arbiter', 'router-speech-composer', 'speech-sanitizer', 'speaker-studio-sse-out', 'avatar-control'],
                    steered: arbitrationDecision === 'steer-active',
                    text: finalText,
                    fullTurnText,
                    speechText: finalSpeechText,
                    subtitleLanguage: effLang.subtitleLanguage,
                    speechLanguage: effLang.speechLanguage,
                    dualTrackMode: Boolean(effLang.dualTrack),
                    emotion: initialEmotion,
                    live2d: initialL2d,
                    modelBacked: true,
                    modelRouteUsed: routeLabel,
                    recovered: Boolean(recoveryResult.recovered),
                    recoveryTier: recoveryResult.tierUsed ?? 0,
                    failovers: recoveryResult.failovers || [],
                    streamingTiming: { preRouterMs, ttftMs, firstClauseMs, totalMs, llmFirstTokenAt, firstClauseAt, llmDoneAt, headStartMs: firstClauseAt !== null ? Math.max(0, llmDoneAt - firstClauseAt) : null },
                    visionBudgetTelemetry,
                    audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
                    interrupted: false,
                    ...(turn.stillRunningAfterTimeout ? { stillRunning: true, timedOutWait: true } : {}),
                  }
                  turnHandled = true
                } else {
                  turnInterruptedPayload = { utteranceId, generation, reason: 'barge-in-or-abort', text: fullTurnText }
                  turnHandled = true
                }
                return {
                  text: finalText,
                  expression: initialL2d.expression,
                  motion: initialL2d.motion,
                  utteranceId,
                  routeUsed: routeLabel,
                  ...(turn.stillRunningAfterTimeout ? { stillRunning: true, timedOutWait: true } : {}),
                }
              } finally {
                /* DS P1 #3: Keep activeRouterTurn attached when turn is stillRunningAfterTimeout so late deltas are NEVER dropped! */
                if (activeRouterTurn === turn && !turn.stillRunningAfterTimeout) activeRouterTurn = null
                activeHumanTurns.delete(turn.turnId)
                humanTurnPendingCount = Math.max(0, humanTurnPendingCount - 1)
                resolveTurnDone()
              }
            }

            /* Execute EVERY live foreground turn through topo.foreground.duplex so TopologyRuntime genuinely owns
             * live traffic and records real runsCount, lastRunMs, edge handoffCount, and R-1 receipts! */
            if (typeof amadeus.invokeTopology === 'function' && activeTopology) {
              let invRes = await amadeus.invokeTopology(
                FOREGROUND_DUPLEX_TOPOLOGY_ID,
                {
                  text: userText,
                  correlationId,
                  generation,
                },
                {
                  runtimeContext: {
                    evaluateTurnArbitration,
                    executeRouterTurn,
                    onOutputDelivered: () => {},
                  },
                  signal: ctrl.signal,
                },
              )
              if ((!invRes?.ok || !turnHandled) && !ctrl.signal.aborted) {
                /* Auto-renew expiring/stale foreground topology once and retry if executeRouterTurn never ran. */
                if (!turnHandled) {
                  activeTopology = await ensureForegroundDuplexTopology()
                  if (activeTopology) {
                    invRes = await amadeus.invokeTopology(
                      FOREGROUND_DUPLEX_TOPOLOGY_ID,
                      {
                        text: userText,
                        correlationId,
                        generation,
                      },
                      {
                        runtimeContext: {
                          evaluateTurnArbitration,
                          executeRouterTurn,
                          onOutputDelivered: () => {},
                        },
                        signal: ctrl.signal,
                      },
                    )
                  }
                }
                if (!turnHandled && !ctrl.signal.aborted) {
                  console.warn(
                    `[Amadeus][foreground-duplex] invokeTopology did not complete router turn (${invRes?.error || 'unknown'}); falling back directly to executeRouterTurn`,
                  )
                  const arb = await evaluateTurnArbitration()
                  await executeRouterTurn({ arbitrationDecision: arb.decision })
                }
              }
            } else {
              const arb = await evaluateTurnArbitration()
              await executeRouterTurn({ arbitrationDecision: arb.decision })
            }

            if (turnHandled) {
              if (turnDonePayload) {
                writeSse(res, 'done', turnDonePayload)
                broadcastEvent('chat_sync', { phase: 'done', sourceClientId, ...turnDonePayload })
                broadcastEvent('state', buildSanitizedState())
              } else if (turnInterruptedPayload) {
                writeSse(res, 'interrupted', turnInterruptedPayload)
              }
              activeSignalContexts.delete(correlationId)
              res.end()
              return
            }
          } catch (routerErr) {
            console.warn('[Amadeus][native-router] runtime error, falling back:', routerErr instanceof Error ? routerErr.message : String(routerErr))
          } finally {
            ctrl.signal.removeEventListener('abort', onAbortRouter)
          }
        }
        if (!activeTopology) {
          writeSse(res, 'error', { utteranceId, generation, message: `Foreground duplex topology unavailable (${lastTopologyCompileError || 'topo.foreground.duplex'}).` })
          res.end()
          return
        }

        /* Headless fallback pre-action planner ONLY when host lacks ctx.agents. */
        const activeReactPlansForPre = asyncReactEngine
          ? asyncReactEngine.listGoals().filter((g) => !['completed', 'failed', 'cancelled'].includes(g.status)).slice(0, 4).map((g) => ({ goalId: g.goalId, title: g.title, status: g.status, reportingPreference: g.reportingPreference }))
          : []
        const hasActionableTargets =
          (dshWorkspaceContext.workspaces?.length > 0) || (dshWorkspaceContext.recentSessions?.length > 0) || activeReactPlansForPre.length > 0 ||
          ambientTelemetry.pendingCount > 0 || videoObserveTimer !== null || screenObserveTimer !== null || visualStreamNode.listActiveWatches('all').length > 0 ||
          /(盯着|看着|竖.*大拇指|举手|点头|挥手|出现.*说|看到.*说|看清楚|高清|取消.*盯|别盯|停.*看|别看)/.test(userText)
        if (!body.forceDemo && hasRealSemanticModel && hasActionableTargets && userText.trim().length > 0 && !directiveOverride) {
          const preCtrl = new AbortController()
          const preTm = setTimeout(() => preCtrl.abort('pre-speech-plan-timeout'), 16000)
          try {
            const preRes = await runCompactFallbackPlan({
              userText, ambientTelemetry,
              pendingUserQuestions: typeof amadeus.listPendingUserQuestions === 'function' ? amadeus.listPendingUserQuestions() : [],
              standingIntentions: getStandingIntentions(), activeWatchPolicies: listWatchPoliciesSnapshot(),
              activeVisualWatches: visualStreamNode.listActiveWatches('all'), visionQualityMode: visualStreamNode.getQualityMode(),
              knowledgeContextSnippet: knowledgeContextText.slice(0, 1200),
              recentTurns: tieredMemory.recentMessages.slice(-6).map((m) => ({ role: m.role, text: m.content.slice(0, 120) })),
              knowledgeStats: knowledgeIndex.snapshot().counts, activePlans: activeReactPlansForPre,
              mcpServers: typeof amadeus.listMcpServers === 'function' ? amadeus.listMcpServers().map((m) => m.server) : [],
              workspaces: (dshWorkspaceContext.workspaces || []).slice(0, 10).map((w) => ({ id: w.id, title: w.title })),
              recentSessions: (dshWorkspaceContext.recentSessions || []).slice(0, 14).map((s) => ({ sessionId: s.sessionId, title: s.title, running: s.running })),
            }, mergedLlmCfg, preCtrl.signal, 'foreground-pre-speech-planner')
            if (preRes.ok && preRes.parsed && (preRes.parsed.needsAction === true || preRes.parsed.intent === 'orchestrate') && Array.isArray(preRes.parsed.actions) && preRes.parsed.actions.length > 0) {
              const preOutcomes = await handleNegotiatedStructuredSignal({ intent: 'pre-speech-act-before-claim', reason: String(preRes.parsed.reason || 'semantic-pre-action').slice(0, 160), actions: preRes.parsed.actions.slice(0, 4), correlationId, generation }, signalTurnContext)
              for (const out of preOutcomes) if (out) preActionReceipts.push(out)
            }
          } catch (preErr) {
            if (!preCtrl.signal.aborted) preActionReceipts.push({ ok: false, action: 'pre-speech-action-error', error: preErr instanceof Error ? preErr.message : String(preErr || 'planner execution failed'), summary: `前置动作执行异常（未生效）：${preErr instanceof Error ? preErr.message : String(preErr || 'unknown')}` })
          } finally { clearTimeout(preTm) }
        }

        const execRes = await amadeus.executeMountedTopology(
          activeTopology.topologyId,
          {
            rawTurn: {
              text: userText,
              correlationId,
              generation,
              emotionHint: initialEmotion,
            },
          },
          {
            signal: ctrl.signal,
            runtimeContext: {
              utteranceId,
              personaName,
              personaStyle,
              subtitleLanguage:
                typeof body.subtitleLanguage === 'string' && body.subtitleLanguage.trim()
                  ? body.subtitleLanguage.trim()
                  : persistedSettings.subtitleLanguage,
              speechLanguage:
                typeof body.speechLanguage === 'string' && body.speechLanguage.trim()
                  ? body.speechLanguage.trim()
                  : persistedSettings.speechLanguage,
              allowedClassifications: allowedSpeechClassifications,
              recentHistory: tieredMemory.recentMessages,
              memoryContext: memoryContextText,
              knowledgeContext: knowledgeContextText,
              actionReceipts: preActionReceipts,
              ambientTelemetry,
              watchPolicies: listWatchPoliciesSnapshot(),
              dshWorkspaceContext,
              llmConfig: mergedLlmCfg,
              forceDemo: Boolean(body.forceDemo),
              wasInterrupted,
              directiveOverride,
              visualImages: visualImagesForTurn,
              maxVisualImages,
              unlimitedVisualImages: unlimitedImages,
              directStreamFn,
              onAvatarAction(patch) {
                if (!ctrl.signal.aborted && generation === amadeus.currentGeneration()) {
                  dispatchAvatarAction(patch, { streamRes: res })
                }
              },
              onStructuredSignal(sig) {
                if (ctrl.signal.aborted || generation !== amadeus.currentGeneration()) return
                /* Deduplicate: if Act-Before-Claim pre-speech planner already executed actions for this turn, skip duplicate dispatch. */
                if (preActionReceipts.length > 0) return
                ensureDefaultPortChannels()
                const framePayload = { ...sig, correlationId, generation }
                if (negotiatedSpeechToDispatcher && !negotiatedSpeechToDispatcher.edge.metrics().disposed) {
                  negotiatedSpeechToDispatcher.edge.push({
                    frameId: `sig-${correlationId}-${Date.now()}`,
                    generation,
                    timestampMs: Date.now(),
                    byteLength: Buffer.byteLength(JSON.stringify(framePayload), 'utf8'),
                    payload: framePayload,
                  })
                } else {
                  signalTurnContext.pendingPromises.push(
                    handleNegotiatedStructuredSignal(framePayload, signalTurnContext),
                  )
                }
              },
              onDelta(delta) {
                if (!ctrl.signal.aborted && generation === amadeus.currentGeneration()) {
                  if (llmFirstTokenAt === null) llmFirstTokenAt = Date.now()
                  streamedDeltaSeq += 1
                  streamedText += delta
                  writeSse(res, 'delta', { utteranceId, generation, seq: streamedDeltaSeq, delta })
                  broadcastEvent('chat_sync', {
                    phase: 'delta',
                    sourceClientId,
                    utteranceId,
                    generation,
                    seq: streamedDeltaSeq,
                    delta,
                    audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
                  })
                }
              },
              onSentence(sent) {
                if (!ctrl.signal.aborted && generation === amadeus.currentGeneration()) {
                  const nowTs = Date.now()
                  if (firstClauseAt === null) firstClauseAt = nowTs
                  const cleanSent = stripAvatarControlTags(sent.text)
                  const cleanSpeech = stripAvatarControlTags(sent.speechText || sent.text)
                  if (!cleanSent && !cleanSpeech) return
                  const pipelineGatePromise = speechOutputPipeline.prepareClause({
                    source: 'chat',
                    utteranceId,
                    clauseIndex: typeof sent.index === 'number' ? sent.index : 0,
                    subtitleText: cleanSent || cleanSpeech,
                    speechText: cleanSpeech || cleanSent,
                    generation,
                    preferredClientId: sourceClientId,
                    preferredRole: sourceRole,
                    signal: ctrl.signal,
                  })
                  signalTurnContext.pendingPromises.push(
                    pipelineGatePromise.then((gated) => {
                      if (!gated || gated.duplicate || ctrl.signal.aborted || generation !== amadeus.currentGeneration()) {
                        return
                      }
                      turnManager?.appendUtteranceSentence?.({
                        utteranceId,
                        generation,
                        sentence: gated.subtitleText || gated.speechText,
                      })
                      const sentPayload = {
                        speechItemId: gated.speechItemId || `${utteranceId}:${gated.index}`,
                        triggerSource: 'clause',
                        utteranceId,
                        generation,
                        index: gated.index,
                        text: gated.subtitleText,
                        subtitleText: gated.subtitleText,
                        speechText: gated.speechText,
                        subtitleLanguage: gated.subtitleLanguage,
                        speechLanguage: gated.speechLanguage,
                        dualTrack: gated.dualTrack,
                        speakAloud: gated.speakAloud,
                        ttsEnabled: persistedSettings.ttsEnabled !== false,
                        ttsVoice: gated.ttsVoice,
                        ttsSpeed: gated.ttsSpeed,
                        pipelineSource: 'unified-speech-output-pipeline',
                        emotion: sent.emotion,
                        live2d: sent.live2d,
                        emittedAt: nowTs,
                        audioOwnerClientId: gated.audioOwnerClientId,
                      }
                      writeSse(res, 'sentence', sentPayload)
                      broadcastEvent('chat_sync', {
                        phase: 'sentence',
                        sourceClientId,
                        ...sentPayload,
                      })
                    }),
                  )
                }
              },
              onSpeechComplete(summary) {
                llmDoneAt = Date.now()
                speechSummary = summary
              },
              onOutputDelivered(utt) {
                deliveredUtterance = utt
              },
            },
          },
        )
        if (llmDoneAt === null) llmDoneAt = Date.now()

        /* Wait for downstream negotiated structured-envelope dispatches (prompt admission only, non-blocking to background execution). */
        if (signalTurnContext.pendingPromises.length > 0) {
          await Promise.allSettled(signalTurnContext.pendingPromises)
        }
        activeSignalContexts.delete(correlationId)

        if (speechSummary?.modelBacked && speechSummary?.modelRouteUsed) {
          lastRouteTelemetry = {
            ...lastRouteTelemetry,
            mode: 'dual-port-semantic-orchestrated',
            deliberationSkipped: false,
            controlPlane: {
              ...(lastRouteTelemetry.controlPlane ?? { ok: true, topologyChanged: false }),
              action: signalTurnContext.executedActions.length > 0 ? 'mcp-tool-direct' : 'keep-hot-path',
              modelUsed: speechSummary.modelRouteUsed,
            },
            recordedAt: Date.now(),
          }
        }

        const finalText = stripAvatarControlTags(
          String(speechSummary?.text ?? deliveredUtterance?.text ?? streamedText ?? ''),
        )
        const interrupted = Boolean(
          execRes.aborted ||
            speechSummary?.interrupted ||
            ctrl.signal.aborted ||
            generation < amadeus.currentGeneration(),
        )

        if (!interrupted && execRes.ok) {
          recordUserInputOnce(false)
          recordChatEntry({
            role: 'assistant',
            content: finalText,
            interrupted: false,
            provenance: 'assistant-turn',
            utteranceId,
            generation,
          })
          const donePayload = {
            utteranceId,
            generation,
            topologyId: execRes.topologyId,
            topologyRevision: execRes.revision,
            executedNodes: execRes.executedNodes ?? [],
            text: finalText,
            speechText: stripAvatarControlTags(String(speechSummary?.speechText ?? finalText)),
            subtitleLanguage: speechSummary?.subtitleLanguage ?? persistedSettings.subtitleLanguage,
            speechLanguage: speechSummary?.speechLanguage ?? persistedSettings.speechLanguage,
            dualTrackMode: Boolean(speechSummary?.dualTrackMode),
            emotion: speechSummary?.emotion ?? initialEmotion,
            live2d: speechSummary?.live2d ?? initialL2d,
            modelBacked: Boolean(speechSummary?.modelBacked),
            modelRouteUsed: speechSummary?.modelRouteUsed ?? 'local-demo',
            streamingTiming: {
              llmFirstTokenAt,
              firstClauseAt,
              llmDoneAt,
              headStartMs: firstClauseAt !== null ? Math.max(0, llmDoneAt - firstClauseAt) : null,
            },
            visionBudgetTelemetry,
            audioOwnerClientId: getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
            ...(speechSummary?.dshFallbackReason ? { dshFallbackReason: speechSummary.dshFallbackReason } : {}),
            interrupted: false,
          }
          writeSse(res, 'done', donePayload)
          broadcastEvent('chat_sync', {
            phase: 'done',
            sourceClientId,
            ...donePayload,
          })
        } else if (!interrupted && !execRes.ok) {
          writeSse(res, 'error', {
            utteranceId,
            generation,
            topologyId: execRes.topologyId,
            topologyRevision: execRes.revision,
            message: execRes.error || 'topology-execution-failed',
          })
        } else {
          writeSse(res, 'aborted', {
            utteranceId,
            generation,
            topologyId: execRes.topologyId,
            topologyRevision: execRes.revision,
            executedNodes: execRes.executedNodes ?? [],
            currentGeneration: amadeus.currentGeneration(),
            partialText: finalText,
          })
        }
        broadcastEvent('state', buildSanitizedState())
        res.end()
      } catch (err) {
        if (ctrl.signal.aborted) {
          writeSse(res, 'aborted', { utteranceId, generation, currentGeneration: amadeus.currentGeneration() })
        } else {
          writeSse(res, 'error', {
            utteranceId,
            generation,
            message: err instanceof Error ? err.message : String(err),
          })
        }
        res.end()
      } finally {
        activeSignalContexts.delete(correlationId)
        activeControllers.delete(ctrl)
        void drainPendingVisualProactive()
        void drainDeferredWorkspaceSpeechIfIdle()
        if (outboxScheduler && humanTurnPendingCount === 0 && activeControllers.size === 0 && !foregroundPlaybackActive) {
          outboxScheduler.notifyUserIdle()
        }
      }
      return
    }

    sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` })
  }

  /* Zero-dependency RFC 6455 WebSocket upgrade handler for continuous 16kHz PCM audio streaming (/amadeus-studio/ws/audio-stream). */
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

  const encodeWsFrame = (payloadBuf, opcode = 0x1) => {
    const len = payloadBuf.length
    let header
    if (len < 126) {
      header = Buffer.alloc(2)
      header[0] = 0x80 | opcode
      header[1] = len
    } else if (len < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    return Buffer.concat([header, payloadBuf])
  }

  const sendWsJson = (socket, obj) => {
    if (!socket || socket.destroyed || !socket.writable) return
    try {
      socket.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1))
    } catch {
      /* ignore write on closing socket */
    }
  }

  const handleUpgrade = (req, socket, head) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1')
    const rawPath = urlObj.pathname
    if (rawPath !== '/amadeus-studio/ws/audio-stream' && rawPath !== '/ws/audio-stream') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const wsKey = req.headers['sec-websocket-key']
    if (typeof wsKey !== 'string' || !wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const acceptKey = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
    )
    activeWsSockets.add(socket)

    let rxBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    const defaultSessionId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    const handleWsMessage = async (textPayload) => {
      let msg
      try {
        msg = JSON.parse(textPayload)
      } catch {
        sendWsJson(socket, { type: 'error', code: 'invalid-json', message: 'WebSocket message must be JSON.' })
        return
      }
      const asrStage = amadeus.getRuntimeHandle('voice:stage-asr')
      const sessionId = typeof msg.sessionId === 'string' && msg.sessionId ? msg.sessionId : defaultSessionId

      if (msg.type === 'flush') {
        if (!asrStage || typeof asrStage.flushStream !== 'function') {
          sendWsJson(socket, { type: 'error', code: 'unsupported', message: 'ASR streaming stage inactive.' })
          return
        }
        const flushed = asrStage.flushStream(sessionId)
        const wsFlushGuard = evaluateStreamAsrGuard({
          channel: 'ws-flush',
          sessionId,
          asrStage,
          text: flushed.deltaCommitted || flushed.committed || '',
          resObj: flushed,
          meta: msg,
        })
        if (wsFlushGuard.rejected) {
          sendWsJson(socket, {
            type: 'asr_flushed',
            ...flushed,
            partial: '',
            interimText: '',
            committed: '',
            deltaCommitted: '',
            filtered: true,
            hallucinationSkipped: Boolean(wsFlushGuard.hallucinationSkipped),
            echoFiltered: Boolean(wsFlushGuard.echoFiltered),
            filterReason: wsFlushGuard.reason,
          })
          return
        }
        sendWsJson(socket, { type: 'asr_flushed', ...flushed })
        if (flushed.deltaCommitted) broadcastEvent('asr_committed', flushed)
        return
      }
      if (msg.type === 'reset') {
        asrStage?.resetStream?.(sessionId)
        sendWsJson(socket, { type: 'asr_reset', ok: true, sessionId })
        return
      }
      if (msg.type === 'audio_chunk') {
        if (!asrStage || typeof asrStage.pushStreamChunk !== 'function') {
          sendWsJson(socket, { type: 'error', code: 'unsupported', message: 'ASR streaming stage inactive.' })
          return
        }
        const pcmBuffer = typeof msg.pcmBase64 === 'string' && msg.pcmBase64 ? Buffer.from(msg.pcmBase64, 'base64') : Buffer.alloc(0)
        if (typeof msg.rms === 'number' && msg.rms >= (persistedSettings.vadThreshold || 0.045)) {
          lastUserVoiceAt = Date.now()
        }
        const resChunk = await asrStage.pushStreamChunk({
          sessionId,
          pcmBuffer,
          sampleRate: typeof msg.sampleRate === 'number' ? msg.sampleRate : 16000,
          generation: typeof msg.generation === 'number' ? msg.generation : amadeus.currentGeneration(),
          language: typeof msg.language === 'string' ? msg.language : 'zh',
          asrConfig: resolveEffectiveAsrConfig(msg.asrConfig),
        })
        if (!resChunk.ok) {
          sendWsJson(socket, { type: 'error', ...resChunk })
          return
        }
        const wsGuard = evaluateStreamAsrGuard({
          channel: 'ws-chunk',
          sessionId: resChunk.sessionId,
          asrStage,
          text: resChunk.deltaCommitted || resChunk.committed || resChunk.partial || '',
          resObj: resChunk,
          meta: msg,
        })
        if (wsGuard.rejected) {
          sendWsJson(socket, {
            type: 'asr_update',
            sessionId: resChunk.sessionId,
            generation: resChunk.generation,
            partial: '',
            interimText: '',
            committed: '',
            deltaCommitted: '',
            filtered: true,
            hallucinationSkipped: Boolean(wsGuard.hallucinationSkipped),
            echoFiltered: Boolean(wsGuard.echoFiltered),
            filterReason: wsGuard.reason,
          })
          return
        }
        sendWsJson(socket, { type: 'asr_update', ...resChunk })
        if (resChunk.partial) {
          broadcastEvent('asr_partial', {
            sessionId: resChunk.sessionId,
            generation: resChunk.generation,
            partial: resChunk.partial,
            interimText: resChunk.interimText ?? resChunk.partial,
            committed: resChunk.committed,
            latencyMs: resChunk.latencyMs,
            audioDurationMs: resChunk.audioDurationMs,
          })
        }
        if (resChunk.deltaCommitted) {
          broadcastEvent('asr_committed', {
            sessionId: resChunk.sessionId,
            generation: resChunk.generation,
            committed: resChunk.committed,
            deltaCommitted: resChunk.deltaCommitted,
            interimText: resChunk.interimText ?? resChunk.partial ?? '',
            trimmedPcmBytes: resChunk.trimmedPcmBytes ?? 0,
            latencyMs: resChunk.latencyMs,
            audioDurationMs: resChunk.audioDurationMs,
            overlapType: resChunk.overlapType,
          })
        }
        const turnManager = amadeus.getRuntimeHandle('duplex:turn-manager')
        if (
          msg.isSpeaking &&
          turnManager &&
          typeof turnManager.evaluateStreamingInput === 'function' &&
          (resChunk.partial || resChunk.deltaCommitted)
        ) {
          const arb = turnManager.evaluateStreamingInput({
            utteranceId: typeof msg.utteranceId === 'string' ? msg.utteranceId : undefined,
            generation: resChunk.generation,
            partialText: resChunk.partial,
            committedText: resChunk.deltaCommitted || resChunk.committed,
            isSpeaking: Boolean(msg.isSpeaking),
            isThinking: Boolean(msg.isThinking),
            deferUnformedPartial: true,
          })
          sendWsJson(socket, { type: 'turn_arbitration', ...arb })
          broadcastEvent('turn_arbitration', arb)
        }
      }
    }

    const drainFrames = () => {
      while (rxBuf.length >= 2) {
        const b0 = rxBuf[0]
        const b1 = rxBuf[1]
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2
        if (payloadLen === 126) {
          if (rxBuf.length < 4) return
          payloadLen = rxBuf.readUInt16BE(2)
          offset = 4
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) return
          payloadLen = Number(rxBuf.readBigUInt64BE(2))
          offset = 10
        }
        const maskLen = masked ? 4 : 0
        if (rxBuf.length < offset + maskLen + payloadLen) return
        const maskKey = masked ? rxBuf.subarray(offset, offset + 4) : null
        const rawPayload = Buffer.from(rxBuf.subarray(offset + maskLen, offset + maskLen + payloadLen))
        rxBuf = rxBuf.subarray(offset + maskLen + payloadLen)
        if (maskKey) {
          for (let i = 0; i < rawPayload.length; i += 1) {
            rawPayload[i] ^= maskKey[i & 3]
          }
        }
        if (opcode === 0x8) {
          /* Close frame */
          try {
            socket.write(encodeWsFrame(Buffer.alloc(0), 0x8))
          } catch {}
          socket.end()
          return
        }
        if (opcode === 0x9) {
          /* Ping -> Pong */
          try {
            socket.write(encodeWsFrame(rawPayload, 0xa))
          } catch {}
          continue
        }
        if (opcode === 0x1) {
          void handleWsMessage(rawPayload.toString('utf8'))
        }
      }
    }

    socket.on('data', (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk])
      drainFrames()
    })
    const cleanupWs = () => {
      activeWsSockets.delete(socket)
    }
    socket.on('close', cleanupWs)
    socket.on('error', cleanupWs)
    drainFrames()
  }

  let server = null
  return {
    handleRequest,
    handleUpgrade,
    triggerBargeIn,
    state: buildSanitizedState,
    getServerTimeouts: () => ({ requestTimeout: server ? server.requestTimeout : 0, timeout: server ? server.timeout : 0 }),
    isHeartbeatActive: () => sseHeartbeatTimer !== null,
    isTransientErrorText,
    retryTransientOp,
    getNativeRouterStatus: () => nativeRouter.getStatus(),
    getWatchdogHealth: () => (typeof amadeus.getWatchdogHealth === 'function' ? amadeus.getWatchdogHealth() : null),
    reconcileDurableWorkOnBoot,
    drainDurableOutbox,
    emitProactiveSpokenMessage,
    outboxScheduler,
    triggerGwSpotlightTalker,
    ingestChannelInPacket,
    getDurableExecutionSnapshot: () => (durableExecutionStore ? durableExecutionStore.snapshot() : null),
    triggerPerceptionForTest: (ev) => handlePerceptionViaMainBrain(ev),
    evaluateRealtimeSessionEvent,
    evaluateExecutionContinuityPulse,
    async listen(port = 18420, host = '127.0.0.1') {
      if (server !== null) return server.address()
      server = createServer((req, res) => {
        void handleRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
          }
        })
      })
      /* Disable Node 24's 5-minute default requestTimeout/timeout so long-idle SSE streams never drop. */
      server.requestTimeout = 0
      server.timeout = 0
      server.on('upgrade', (req, socket, head) => {
        handleUpgrade(req, socket, head)
      })
      await new Promise((resolvePromise, reject) => {
        server.once('error', reject)
        server.listen(port, host, resolvePromise)
      })
      const addr = server.address()
      if (addr && typeof addr === 'object') {
        boundListenPort = addr.port
        boundListenHost = addr.address === '::' || addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address
      }
      return addr
    },
    async close() {
      stopSseHeartbeat()
      for (const disposeProbe of watchdogProbeDisposers.splice(0)) {
        try { disposeProbe() } catch {}
      }
      if (typeof amadeus.stopWatchdog === 'function') {
        try { amadeus.stopWatchdog() } catch {}
      }
      if (nativeRouter && typeof nativeRouter.dispose === 'function') {
        try { nativeRouter.dispose() } catch {}
      }
      if (petChildProc && !petChildProc.killed) {
        try { petChildProc.kill() } catch {}
        petChildProc = null
      }
      cameraFrameBuffer.length = 0
      screenFrameBuffer.length = 0
      uploadedFrameBuffer.length = 0
      abortAllActiveStreams('bridge-closed')
      for (const sock of activeWsSockets) {
        try {
          sock.destroy()
        } catch {
          /* ignore */
        }
      }
      activeWsSockets.clear()
      if (typeof unsubscribeDshTasks === 'function') {
        unsubscribeDshTasks()
        unsubscribeDshTasks = null
      }
      if (typeof unsubscribeWorkspace === 'function') {
        unsubscribeWorkspace()
        unsubscribeWorkspace = null
      }
      if (typeof unsubscribeCheckpoint === 'function') {
        unsubscribeCheckpoint()
        unsubscribeCheckpoint = null
      }
      if (typeof unsubscribeApprovals === 'function') {
        unsubscribeApprovals()
        unsubscribeApprovals = null
      }
      if (typeof unsubscribeTimeline === 'function') {
        unsubscribeTimeline()
        unsubscribeTimeline = null
      }
      if (typeof unsubscribeUserQuestions === 'function') {
        unsubscribeUserQuestions()
        unsubscribeUserQuestions = null
      }
      if (typeof unsubscribeDisplayChange === 'function') {
        unsubscribeDisplayChange()
        unsubscribeDisplayChange = null
      }
      if (displayCarouselTimer !== null) {
        clearInterval(displayCarouselTimer)
        displayCarouselTimer = null
      }
      for (const disposeNode of bridgeNodeDisposers.splice(0)) {
        try { disposeNode() } catch {}
      }
      for (const ch of dynamicSiteChannels.values()) {
        try {
          ch.dispose()
        } catch {
          /* ignore */
        }
      }
      dynamicSiteChannels.clear()
      if (explorerBootTimer !== null) {
        clearTimeout(explorerBootTimer)
        explorerBootTimer = null
      }
      if (explorerIntervalTimer !== null) {
        clearInterval(explorerIntervalTimer)
        explorerIntervalTimer = null
      }
      if (asyncReactEngine && typeof asyncReactEngine.dispose === 'function') {
        try { asyncReactEngine.dispose() } catch {}
      }
      if (typeof unregLedgerParticipant === 'function') {
        try { unregLedgerParticipant() } catch {}
        unregLedgerParticipant = null
      }
      if (typeof unregKnowledgeParticipant === 'function') {
        try { unregKnowledgeParticipant() } catch {}
        unregKnowledgeParticipant = null
      }
      if (proactiveFlushTimer !== null) {
        clearTimeout(proactiveFlushTimer)
        proactiveFlushTimer = null
      }
      pendingProactiveBatch = []
      videoSessionToken += 1
      screenSessionToken += 1
      videoObserveActive = false
      screenObserveActive = false
      if (videoAbortCtrl) {
        try { videoAbortCtrl.abort() } catch {}
        videoAbortCtrl = null
      }
      if (screenAbortCtrl) {
        try { screenAbortCtrl.abort() } catch {}
        screenAbortCtrl = null
      }
      if (screenObserveTimer !== null) {
        clearInterval(screenObserveTimer)
        screenObserveTimer = null
      }
      if (videoObserveTimer !== null) {
        clearInterval(videoObserveTimer)
        videoObserveTimer = null
      }
      if (bootSweepTimer !== null) {
        clearTimeout(bootSweepTimer)
        bootSweepTimer = null
      }
      if (bootDurableReconcileTimer !== null) {
        clearTimeout(bootDurableReconcileTimer)
        bootDurableReconcileTimer = null
      }
      if (outboxScheduler && typeof outboxScheduler.dispose === 'function') {
        try { outboxScheduler.dispose() } catch {}
      }
      if (bootAsrWarmTimer !== null) {
        clearTimeout(bootAsrWarmTimer)
        bootAsrWarmTimer = null
      }
      for (const delTm of [...pendingPerceptionCleanupTimers]) {
        clearTimeout(delTm)
      }
      pendingPerceptionCleanupTimers.clear()
      pendingPerceptionPromises.clear()
      /* Milestone 1.4: On host shutdown, clear only in-memory wakeup buffers — NEVER wipe persisted standingIntentions or durable visual watches on disk! */
      if (perceptionWakeupGate && typeof perceptionWakeupGate.purge === 'function') {
        try { perceptionWakeupGate.purge('') } catch {}
      }
      if (perceptionWakeupGate && typeof perceptionWakeupGate.dispose === 'function') {
        try { perceptionWakeupGate.dispose() } catch {}
      }
      if (visualWatchObserver && typeof visualWatchObserver.dispose === 'function') {
        try { visualWatchObserver.dispose() } catch {}
      }
      for (const entry of attachedWindowNodes.values()) {
        try { entry.dispose() } catch {}
      }
      attachedWindowNodes.clear()
      for (const proc of activeScreenChildProcs) {
        try { proc.kill() } catch {}
      }
      activeScreenChildProcs.clear()
      for (const proc of activeVideoChildProcs) {
        try { proc.kill() } catch {}
      }
      activeVideoChildProcs.clear()
      if (typeof unsubscribeUserQuestions === 'function') {
        try { unsubscribeUserQuestions() } catch {}
        unsubscribeUserQuestions = null
      }
      for (const disposeFg of fgBuiltinDisposers.splice(0)) {
        try { disposeFg() } catch {}
      }
      if (typeof unsubTopologyLifecycle === 'function') {
        try { unsubTopologyLifecycle() } catch {}
      }
      if (typeof unsubSignalChannel === 'function') {
        try { unsubSignalChannel() } catch {}
        unsubSignalChannel = null
      }
      if (negotiatedSpeechToDispatcher) {
        try { negotiatedSpeechToDispatcher.release() } catch {}
        negotiatedSpeechToDispatcher = null
      }
      if (negotiatedSpeechToSse) {
        try { negotiatedSpeechToSse.release() } catch {}
        negotiatedSpeechToSse = null
      }
      activeSignalContexts.clear()
      if (typeof unsubscribeSessionContent === 'function') {
        try { unsubscribeSessionContent() } catch {}
        unsubscribeSessionContent = null
      }
      if (sessionContentBatcher && typeof sessionContentBatcher.dispose === 'function') {
        try { sessionContentBatcher.dispose() } catch {}
      }
      sessionEvalQueues.clear()
      sessionEvalRunning.clear()
      disposeSessionDispatcher()
      disposeDshSessionStream()
      disposeDshSessionStreamSource()
      disposeAmbientTelemetry()
      disposeAmbientTelemetrySource()
      disposeStudioSseOut()
      disposeStudioTurnIn()
      disposeStudioTurnSource()
      for (const client of sseClients) {
        try {
          client.end()
        } catch {
          /* ignore */
        }
      }
      sseClients.clear()
      if (server !== null) {
        const s = server
        server = null
        await new Promise((resolvePromise) => {
          s.close(() => resolvePromise())
          if (typeof s.closeAllConnections === 'function') s.closeAllConnections()
        })
      }
    },
  }
}
