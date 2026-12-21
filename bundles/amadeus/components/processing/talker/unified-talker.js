/* Independent 0-tool single-step streaming Talker component (Talker-Thinker / Async ReAct decoupling).
 * - Sole human-facing natural speech pipeline: handles BOTH human dialog ('user-input') and unprompted
 *   GlobalWorkspace spotlight speech ('gw-spotlight') through the exact same streaming + Speaker exit.
 * - Zero heavy/blocking tools mounted; reads ONLY compact GW spotlight projection (<=4KB), text-only
 *   short history, and Visual Hot Media Slot (latest 1 high-res keyframe per active visual stream).
 * - Automatically selects an authorized multimodal model when visual frames are active and the configured
 *   model is text-only; declares honest pure-text degradation if no multimodal model is authorized. */

import { createHash } from 'node:crypto'
import {
  DEFAULT_AMADEUS_ROLEPLAY_PROMPT,
  renderAmadeusRoleplayPrompt,
} from './default-persona-prompt.js'

function withFastTimeout(promise, timeoutMs, fallbackValue) {
  let timer = null
  return Promise.race([
    Promise.resolve(promise).catch(() => fallbackValue),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallbackValue), timeoutMs)
      if (typeof timer?.unref === 'function') timer.unref()
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer)
  })
}

export const UNIFIED_TALKER_PIPELINE_ID = 'amadeus-unified-talker'

const ORPHAN_SILENCE_RE = /^\s*(?:<?\|?\s*silence\s*\|?>?|\|?\s*(?:ilence|lence|ence|nce|ce)\s*\|>?)\s*$/i
const INTERNAL_RECORD_TEXT_RE =
  /^\s*(?:RECORD\s*#\d+|\[internal[-_\s]?record\]|【仅记录[^】]*】)|(?:（|\()\s*仅记录[，,]?\s*不回复\s*(?:）|\))/i

export const isInternalRecordText = (raw) => typeof raw === 'string' && INTERNAL_RECORD_TEXT_RE.test(raw)
const isInternalRecordTextLocal = isInternalRecordText

export const readMonotonicMs = () => {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  if (typeof process !== 'undefined' && typeof process.hrtime?.bigint === 'function') {
    return Number(process.hrtime.bigint() / 1_000_000n)
  }
  return Date.now()
}

export const computeMonotonicDelta = (prev, nowWallMs, nowMonoMs) => {
  if (!prev) {
    return { deltaMs: 0, deltaBaseline: 'first', nextState: { wallMs: nowWallMs, monoMs: nowMonoMs } }
  }
  const wallDiff = nowWallMs - prev.wallMs
  const monoDiff = Math.max(0, Math.round(nowMonoMs - prev.monoMs))
  let deltaMs = monoDiff
  let deltaBaseline = 'monotonic'
  if (wallDiff > 0 && Math.abs(wallDiff - monoDiff) > 50) {
    deltaMs = wallDiff
  } else if (wallDiff < 0) {
    deltaMs = monoDiff
    deltaBaseline = monoDiff > 0 ? 'monotonic' : 'gap'
  } else if (monoDiff === 0 && wallDiff > 0) {
    deltaMs = wallDiff
  }
  return {
    deltaMs,
    deltaBaseline,
    nextState: { wallMs: Math.max(prev.wallMs, nowWallMs), monoMs: nowMonoMs },
  }
}

const pad2 = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0')

export function formatLiveLocalClock(epochMs = Date.now()) {
  const ts = typeof epochMs === 'number' && Number.isFinite(epochMs) && epochMs > 0 ? Math.round(epochMs) : Date.now()
  const d = new Date(ts)
  const offMin = -d.getTimezoneOffset()
  const sign = offMin >= 0 ? '+' : '-'
  const offHr = Math.floor(Math.abs(offMin) / 60)
  const offRem = Math.abs(offMin) % 60
  const tzLabel = offRem === 0 ? `UTC${sign}${offHr}` : `UTC${sign}${pad2(offHr)}:${pad2(offRem)}`
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} (${tzLabel}, epochMs=${ts})`
}

export function formatClockHHmmss(epochMs) {
  const ts = typeof epochMs === 'number' && Number.isFinite(epochMs) && epochMs > 0 ? Math.round(epochMs) : Date.now()
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function formatRelativeAge(ageMs) {
  const ms = Math.max(0, Number(ageMs) || 0)
  if (ms < 1000) return '距今 0秒前'
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `距今 ${sec}秒前`
  const min = Math.floor(sec / 60)
  const remSec = sec % 60
  if (min < 60) return remSec > 0 ? `距今 ${min}分${remSec}秒前` : `距今 ${min}分钟前`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `距今 ${hr}小时${remMin}分钟前` : `距今 ${hr}小时前`
}

export function formatGwLiveContextBlock(gwCtx, nowMs = Date.now()) {
  const lines = [`当前实时本地时间：${formatLiveLocalClock(nowMs)}`]
  if (!gwCtx || typeof gwCtx !== 'object') return lines.join('\n')
  if (gwCtx.spotlight && gwCtx.spotlight.targetId) {
    lines.push(`当前聚光灯焦点：${gwCtx.spotlight.label || gwCtx.spotlight.targetId} (target=${gwCtx.spotlight.targetId}, score=${gwCtx.spotlight.salienceScore})`)
  }
  if (gwCtx.bucketSummary && typeof gwCtx.bucketSummary === 'object') {
    const bEntries = Object.entries(gwCtx.bucketSummary)
    if (bEntries.length > 0) {
      lines.push(
        `活跃分桶索引：${bEntries
          .slice(0, 8)
          .map(([k, v]) => `${k}(${v.count}条,${formatRelativeAge(nowMs - (v.latestObservedAt || nowMs))})`)
          .join(' | ')}`,
      )
    }
  }
  if (Array.isArray(gwCtx.activeIntents) && gwCtx.activeIntents.length > 0) {
    lines.push(`活跃目标：${gwCtx.activeIntents.map((i) => i.goal).join('；')}`)
  }
  if (Array.isArray(gwCtx.matchedPackets) && gwCtx.matchedPackets.length > 0) {
    lines.push('【GW 实时分桶含时上下文】')
    for (const p of gwCtx.matchedPackets.slice(0, 8)) {
      const obs = typeof p.observedAt === 'number' && p.observedAt > 0 ? p.observedAt : nowMs
      const age = formatRelativeAge(Math.max(0, nowMs - obs))
      lines.push(`- [bucket=${p.bucketKey || p.nodeId} | ${formatClockHHmmss(obs)} | ${age} | dt=${Math.max(0, Number(p.deltaMs) || 0)}ms | ${p.stage}] ${p.summary}`)
    }
  }
  if (Array.isArray(gwCtx.expandedDetails) && gwCtx.expandedDetails.length > 0) {
    lines.push('【GW 主动展开折叠明细】')
    for (const d of gwCtx.expandedDetails.slice(0, 3)) {
      lines.push(`- [handle=${d.handleId} | bucket=${d.bucketKey} | via=${d.source}] ${d.text}`)
    }
  }
  if (Array.isArray(gwCtx.activeActivities) && gwCtx.activeActivities.length > 0 && (!gwCtx.matchedPackets || gwCtx.matchedPackets.length === 0)) {
    lines.push(`近期活动：${gwCtx.activeActivities.slice(-4).map((a) => `${a.status}:${a.summary}`).join(' | ')}`)
  }
  return lines.join('\n').slice(0, 3600)
}

export function createUnifiedTalker({
  amadeus,
  chatLedger,
  getSettings,
  modelSupportsImageModality,
  resolveAuthorizedFailoverModels,
  pickStickyOrConfiguredRouterModel,
  buildLanguageLockInstruction,
  getVisualHotFrames,
  speechOutputPipeline,
  dispatchAvatarAction,
  broadcastEvent,
  recordChatEntry,
  getAudioOwnerSnapshot,
  stripAvatarControlTags,
  createAvatarTagFilter,
  hasTranslatableSpeechContent,
}) {
  const isReady = () => Boolean(typeof amadeus.canStreamDshModel === 'function' && amadeus.canStreamDshModel())
  let lastLatencyTelemetry = null

  const splitClauses = (turn, force = false) => {
    if (!turn || turn.aborted) return
    if (!force && turn.clauseIdx === 0 && !/[。！？!?\n]/.test(turn.clauseBuf) && turn.clauseBuf.length >= 8) {
      const m = turn.clauseBuf.match(/^([\s\S]{8,}?[，,、；;：:])([\s\S]*)$/)
      if (m) {
        const cleanHead = stripAvatarControlTags(m[1])
        if (cleanHead && cleanHead.replace(/\s+/g, '').length >= 6 && hasTranslatableSpeechContent(cleanHead)) {
          turn.clauseBuf = m[2] || ''
          const idx = turn.clauseIdx++
          turn.onClause?.(cleanHead, idx)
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
      turn.onClause?.(clean, idx)
    }
  }

  const pickAuthorizedMultimodalModel = (authorizedPool, availableModels) => {
    const candidates = (authorizedPool || []).filter((m) => modelSupportsImageModality(m, availableModels))
    if (candidates.length === 0) return null
    const preferred = candidates.find((m) => /flash|vl|vision|4o|gemini/i.test(String(m.model || '')))
    return preferred || candidates[0]
  }

  const resolveModelAndHotVision = async ({ mergedLlmCfg, availableDshModels, preferredModel, includeHotVision = true }) => {
    const settings = getSettings()
    let effModels = Array.isArray(availableDshModels) ? availableDshModels : []
    if (effModels.length === 0 && typeof amadeus.listDshModels === 'function') {
      effModels = await amadeus.listDshModels().catch(() => [])
    }
    const authorizedModels =
      typeof resolveAuthorizedFailoverModels === 'function'
        ? await resolveAuthorizedFailoverModels(effModels)
        : effModels
    const cfgProv = mergedLlmCfg?.dshProvider || settings.dshProvider || preferredModel?.provider || effModels[0]?.provider || ''
    const cfgMod = mergedLlmCfg?.dshModel || settings.dshModel || preferredModel?.model || effModels[0]?.model || ''
    const rawInitial = cfgProv && cfgMod ? { provider: cfgProv, model: cfgMod } : authorizedModels[0] || null
    let chosenModel =
      typeof pickStickyOrConfiguredRouterModel === 'function'
        ? pickStickyOrConfiguredRouterModel(rawInitial, authorizedModels)
        : rawInitial || rawInitial
    if (!chosenModel && effModels[0]) {
      chosenModel = { provider: effModels[0].provider, model: effModels[0].model }
    }

    const unlimitedImages = Boolean(settings.contextImagesUnlimited)
    const budgetMax = Math.max(1, Math.min(200, Number(settings.contextMaxImages) || 10))
    const rawHotFrames = includeHotVision && typeof getVisualHotFrames === 'function' ? getVisualHotFrames() : []
    const hotFrames = Array.isArray(rawHotFrames) ? rawHotFrames.filter(Boolean).slice(0, unlimitedImages ? 4 : Math.min(2, budgetMax)) : []

    let hotImages = []
    let hotVisionAnnotation = ''
    let honestVisionDegraded = false

    if (hotFrames.length > 0) {
      let supportsImg = chosenModel ? modelSupportsImageModality(chosenModel, effModels) : false
      if (!supportsImg) {
        const visionModel = pickAuthorizedMultimodalModel(authorizedModels, effModels)
        if (visionModel) {
          chosenModel = visionModel
          supportsImg = true
        }
      }
      if (supportsImg) {
        const annotations = []
        for (const frame of hotFrames) {
          const hdUrl = frame.imageDataUrl || frame.fastImageDataUrl || ''
          const commaIdx = hdUrl.indexOf(',')
          const b64 = commaIdx >= 0 ? hdUrl.slice(commaIdx + 1) : hdUrl
          if (!b64) continue
          hotImages.push({
            imageBuffer: Buffer.from(b64, 'base64'),
            mimeType: frame.mimeType || 'image/jpeg',
            name: `${frame.source || 'vision'}-${frame.handleId || frame.capturedAt}.jpg`,
            label: frame.label || '[实时画面]',
            observedAt: frame.observedAt || frame.capturedAt || Date.now(),
            deltaMs: typeof frame.deltaMs === 'number' ? frame.deltaMs : 0,
          })
          annotations.push(
            `source=${frame.source || 'camera'} observedAt=${frame.observedAt || frame.capturedAt || Date.now()} deltaMs=${typeof frame.deltaMs === 'number' ? frame.deltaMs : 0} handleId=${frame.handleId || 'latest:camera'}`,
          )
        }
        if (annotations.length > 0) {
          hotVisionAnnotation = `[实时视觉热滑窗（当前最新高清关键帧已直接附带，0工具调用直接查看；旧轮历史帧已退化为冷句柄）]\n${annotations.join('\n')}`
        }
      } else {
        honestVisionDegraded = true
        hotVisionAnnotation =
          '[视觉降级声明：当前已授权模型仅支持纯文本，未直视原始画面，严禁猜测或编造画面颜色、文字或细节，请如实说明当前未直视画面。]'
      }
    }

    return { chosenModel, hotImages, hotVisionAnnotation, honestVisionDegraded, effModels }
  }

  const retrieveLiveGwContext = async ({ queryText, focusChannels, callerTrustDomain = 'local-foreground', maxBytes = 4096, nowMs, fastTimeoutMs = 35 }) => {
    const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
    if (typeof amadeus.queryAndExpandWorkspaceContext === 'function') {
      try {
        const fastRes = await withFastTimeout(
          amadeus.queryAndExpandWorkspaceContext({
            query: String(queryText || ''),
            ...(Array.isArray(focusChannels) && focusChannels.length > 0 ? { focusChannels } : {}),
            callerTrustDomain,
            maxBytes,
            allowExpand: true,
            nowMs: ts,
          }),
          fastTimeoutMs,
          null,
        )
        if (fastRes) return fastRes
      } catch {
        /* fallback to instant spotlight projection */
      }
    }
    if (typeof amadeus.buildSpotlightProjection === 'function') {
      try {
        const proj = amadeus.buildSpotlightProjection(maxBytes)
        return {
          ok: true,
          frameRevision: proj.frameRevision,
          generation: proj.generation,
          nowMs: ts,
          spotlight: proj.spotlight,
          bucketSummary: proj.bucketSummary || {},
          matchedPackets: (proj.recentFoldedPackets || []).map((p) => ({
            ...p,
            bucketKey: p.bucketKey || p.nodeId,
            ageMs: Math.max(0, ts - (p.observedAt || ts)),
          })),
          expandedDetails: [],
          activeIntents: proj.activeIntents || [],
          activeActivities: proj.activeActivities || [],
          activeSituation: [],
        }
      } catch {
        return null
      }
    }
    return null
  }

  const speakTurn = async ({
    trigger = 'user-input',
    userText = '',
    spotlightEvent = null,
    utteranceId,
    generation,
    sourceClientId = null,
    sourceRole = 'main',
    mergedLlmCfg = null,
    availableDshModels = [],
    preferredModel = null,
    signal,
    streamRes = null,
    onDelta,
    onClause,
    initialEmotion = 'neutral',
    initialL2d = null,
    highPriority = false,
    allowReplay = false,
    taskId = null,
    sessionId = null,
    status = 'completed',
    source = 'gw-spotlight',
    title = 'Amadeus 主动提示',
    includeHotVision = true,
    focusChannels = null,
    callerTrustDomain = 'local-foreground',
    speechIntent = null,
    correlationId = null,
    causationId = null,
    instanceId = '',
    dataPurpose = 'human-expression',
    preloadedGwContext = null,
    hasPreloadedGwContext = false,
    preAssemblyStartMono = null,
  }) => {
    const turnStartMono = typeof preAssemblyStartMono === 'number' && Number.isFinite(preAssemblyStartMono) ? preAssemblyStartMono : readMonotonicMs()
    const liveNowMs = Date.now()
    const settings = getSettings()
    const authoritySnap =
      typeof amadeus.personaAuthority?.getSnapshot === 'function' ? amadeus.personaAuthority.getSnapshot() : null
    const personaName = (authoritySnap?.personaName && authoritySnap.personaName.trim()) || settings.personaName || 'Amadeus'
    const effGen = typeof generation === 'number' ? generation : amadeus.currentGeneration()
    const effUtteranceId = utteranceId || `talker-${trigger}-${effGen}-${liveNowMs}`
    const effCorrelationId = correlationId || `corr-${effUtteranceId}`

    /* Stage A Circuit-Breaker 1 & 2 + D2 Mechanical DataPurpose Isolation: NEVER bypass GW or Language! */
    const cb = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
    if (cb?.gwUnavailable || (typeof amadeus.workspace?.isDisposed === 'function' && amadeus.workspace.isDisposed())) {
      return { ok: false, code: 'gw-unavailable', error: 'gw-unavailable', spokeAloud: false, decoupledTalker: true }
    }
    if (cb?.languageUnavailable) {
      return { ok: false, code: 'language-unavailable', error: 'language-unavailable', spokeAloud: false, decoupledTalker: true }
    }
    if (
      dataPurpose === 'internal-record' ||
      isInternalRecordTextLocal(userText) ||
      isInternalRecordTextLocal(spotlightEvent?.summary)
    ) {
      return { ok: false, code: 'internal-record-prohibited', error: 'internal-record-prohibited', spokeAloud: false, decoupledTalker: true }
    }

    const gwStartMono = readMonotonicMs()
    const syncFallbackGwProjection = () => {
      if (typeof amadeus.workspace?.buildSpotlightProjection !== 'function') return null
      try {
        return amadeus.workspace.buildSpotlightProjection({ callerTrustDomain, maxBytes: 4096, nowMs: liveNowMs })
      } catch {
        return null
      }
    }
    const [{ chosenModel, hotImages, hotVisionAnnotation, honestVisionDegraded }, gwCtx] = await Promise.all([
      resolveModelAndHotVision({
        mergedLlmCfg,
        availableDshModels,
        preferredModel,
        includeHotVision: trigger === 'user-input' ? includeHotVision : Boolean(spotlightEvent?.includeHotVision),
      }),
      preloadedGwContext
        ? Promise.resolve(preloadedGwContext)
        : hasPreloadedGwContext
          ? Promise.resolve(syncFallbackGwProjection())
          : retrieveLiveGwContext({
              queryText: trigger === 'gw-spotlight' ? `${title || ''} ${spotlightEvent?.summary || userText}` : userText,
              focusChannels,
              callerTrustDomain,
              maxBytes: 4096,
              nowMs: liveNowMs,
              fastTimeoutMs: trigger === 'user-input' ? 30 : 150,
            }),
    ])
    const gwContextMs = Number(Math.max(0, readMonotonicMs() - gwStartMono).toFixed(2))

    /* Stage A D3: Every Talker expression MUST hold a valid GW-issued SpeechIntent. */
    let activeSpeechIntent = speechIntent
    if (!activeSpeechIntent && typeof amadeus.issueSpeechIntent === 'function') {
      const evidenceIds = []
      for (const d of gwCtx?.expandedDetails || []) if (d.handleId) evidenceIds.push(d.handleId)
      for (const p of gwCtx?.matchedPackets || []) evidenceIds.push(p.handleId || p.messageId)
      const issued = amadeus.issueSpeechIntent({
        audience: 'local-foreground-user',
        purpose: trigger === 'gw-spotlight' ? (taskId || sessionId ? 'result' : 'alert') : 'answer',
        evidenceIds: [...new Set(evidenceIds)].slice(0, 12),
        commitmentIds: [],
        allowedClaimScope: trigger === 'gw-spotlight' && (taskId || sessionId) ? 'verified-status' : 'facts-only',
        correlationId: effCorrelationId,
        causationId: causationId ?? null,
        nowMs: liveNowMs,
      })
      if (!issued.ok) {
        return {
          ok: false,
          code: issued.code || 'gw-unavailable',
          error: issued.message || issued.code || 'gw-unavailable',
          spokeAloud: false,
          decoupledTalker: true,
        }
      }
      activeSpeechIntent = issued.value
    } else if (activeSpeechIntent && typeof amadeus.validateSpeechIntent === 'function') {
      const valid = amadeus.validateSpeechIntent(activeSpeechIntent, liveNowMs)
      if (!valid.ok) {
        return {
          ok: false,
          code: valid.code || 'invalid-speech-intent',
          error: valid.message || valid.code || 'invalid-speech-intent',
          spokeAloud: false,
          decoupledTalker: true,
        }
      }
    }
    if (activeSpeechIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForGeneration === 'function') {
      const genAuth = amadeus.languageAuthority.validateForGeneration(activeSpeechIntent, liveNowMs)
      if (!genAuth.ok) {
        return {
          ok: false,
          code: genAuth.code || 'speech-intent-invalid',
          error: genAuth.reason || genAuth.code || 'language-authority-rejected',
          spokeAloud: false,
          decoupledTalker: true,
        }
      }
    }

    if (!chosenModel || typeof amadeus.streamDshModel !== 'function') {
      return { ok: false, error: 'talker-model-unavailable', spokeAloud: false, decoupledTalker: false }
    }

    const effTrustDomain =
      typeof callerTrustDomain === 'string' && callerTrustDomain.trim()
        ? callerTrustDomain.trim()
        : 'local-foreground'

    /* Static Prompt-Cache-safe authoritative Persona prefix: PersonaAuthority is ALWAYS primary source of truth (prevents drift with headless Path 3!). */
    const personaStartMono = readMonotonicMs()
    const rawPersonaPrompt =
      (authoritySnap?.basePrompt && authoritySnap.basePrompt.trim()) ||
      (typeof settings.personaStyle === 'string' && settings.personaStyle.trim()) ||
      DEFAULT_AMADEUS_ROLEPLAY_PROMPT
    const renderedRoleplay = renderAmadeusRoleplayPrompt({
      basePrompt: rawPersonaPrompt,
      userName: settings.userAddressName || '',
      relationshipStage: settings.relationshipStage ?? 1,
      currentTimeText: formatLiveLocalClock(liveNowMs),
      speechLanguage: settings.speechLanguage || 'auto',
      subtitleLanguage: settings.subtitleLanguage || 'auto',
      okabeMode: Boolean(settings.okabeMode),
      surface: 'foreground',
    })
    const personaPrefixResult =
      amadeus.personaAuthority && typeof amadeus.personaAuthority.composeSystemPrefix === 'function'
        ? amadeus.personaAuthority.composeSystemPrefix({
            channelId: 'local-foreground',
            ...(instanceId ? { instanceId } : {}),
            trustDomain: effTrustDomain,
            audience: activeSpeechIntent?.audience || 'local-foreground-user',
            speechLanguage: settings.speechLanguage || 'auto',
            allowAvatarTags: true,
            renderedStaticOverride: renderedRoleplay.staticPrefix,
            nowMs: liveNowMs,
          })
        : { staticPrefix: renderedRoleplay.staticPrefix, dynamicTail: '' }
    const personaPrefixBlock = personaPrefixResult.staticPrefix
    const personaPrefixMs = Number(Math.max(0, readMonotonicMs() - personaStartMono).toFixed(2))

    const systemParts = [
      personaPrefixBlock,
      `你是 ${personaName} 的独立快语言表达组件（Talker，0工具单步直出），与独立全局工作空间 GW 和后台异步执行层 Router 解耦协同。`,
      '【SpeechIntent 与诚实红线】严格遵守本轮动态上下文中的 SpeechIntent（purpose 与 allowedClaimScope）：当 allowedClaimScope=ack-only 且 commitmentIds 为空时，仅做简洁受理回应，绝不宣称后台任务已开工/已完成或编造未核实的承诺与结果；凡 GW 分桶或展开明细已有核实事实时，直接据此 1 步准确作答。',
      trigger === 'gw-spotlight'
        ? '【无提示主动开口】本次发言已由 GW 结构化控制裁决批准并签发 SpeechIntent；请直接用 1~2 句自然口语传达关键核实事实，绝不输出任何文本控制标记。'
        : '',
      buildLanguageLockInstruction(),
    ].filter(Boolean)

    /* Strictly text-only short conversation history — ZERO historical image blocks accumulate! */
    const rawRecent = typeof chatLedger?.list === 'function' ? chatLedger.list(8) : []
    const textHistory = rawRecent
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-8)
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        text: String(m.content).slice(0, 320),
      }))
    if (trigger === 'user-input' && textHistory.length > 0 && textHistory[textHistory.length - 1].role === 'user' && textHistory[textHistory.length - 1].text === userText) {
      textHistory.pop()
    }

    const basePrompt =
      trigger === 'gw-spotlight'
        ? `[GW 聚光灯事件 | source=${spotlightEvent?.source || source}] ${spotlightEvent?.title ? `${spotlightEvent.title}：` : ''}${spotlightEvent?.summary || userText}`
        : userText
    const speechIntentBlock = activeSpeechIntent
      ? `[SpeechIntent 约束 | id=${activeSpeechIntent.intentId} | purpose=${activeSpeechIntent.purpose} | allowedClaimScope=${activeSpeechIntent.allowedClaimScope} | evidenceIds=${(activeSpeechIntent.evidenceIds || []).join(',') || 'none'} | commitmentIds=${(activeSpeechIntent.commitmentIds || []).join(',') || 'none'} | rev=${activeSpeechIntent.basedOnFrameRevision}]`
      : ''
    const gwLiveBlock = formatGwLiveContextBlock(gwCtx, liveNowMs)
    const focusedCtx =
      typeof amadeus.workspace?.getFocusedWorkingContext === 'function'
        ? amadeus.workspace.getFocusedWorkingContext({ callerTrustDomain, nowMs: liveNowMs })
        : null
    const focusedWorkingBlock =
      focusedCtx && focusedCtx.targetId
        ? `[当前焦点工作记忆 L0/L1 | target=${focusedCtx.targetLabel || focusedCtx.targetId} | status=${focusedCtx.l0.currentStatus}] 目标=${focusedCtx.l0.goalSummary}；已知结果=${focusedCtx.l0.recentVerifiedResults.join(' | ') || '无'}；阻塞=${focusedCtx.l0.blockers.join(' | ') || '无'}${focusedCtx.l1Expanded.length > 0 ? `；自动展开详情=${focusedCtx.l1Expanded.map((x) => x.text).join(' // ').slice(0, 600)}` : ''}`
        : ''
    const bcStartMono = readMonotonicMs()
    let behavioralContextBlock = ''
    if (typeof amadeus.buildBehavioralContext === 'function') {
      const elapsedBeforeBc = Math.max(0, bcStartMono - turnStartMono)
      const bcTimeoutMs = trigger === 'user-input' ? Math.max(8, Math.min(25, Math.floor(60 - elapsedBeforeBc))) : 150
      try {
        const bcView = await withFastTimeout(
          amadeus.buildBehavioralContext({
            role: 'language',
            audience: activeSpeechIntent?.audience || 'local-foreground-user',
            callerTrustDomain: effTrustDomain,
            query: userText || spotlightEvent?.summary || '',
            maxBytes: 2048,
            includeDeepMemory: false,
            nowMs: liveNowMs,
          }),
          bcTimeoutMs,
          null,
        )
        if (bcView?.renderedSummary) {
          behavioralContextBlock = `[行为语境视图 · frameRev=${bcView.derivedFromFrameRevision}]\n${bcView.renderedSummary}`
        }
      } catch {
        /* non-fatal fallback */
      }
    }
    const behavioralContextMs = Number(Math.max(0, readMonotonicMs() - bcStartMono).toFixed(2))
    const staticSystemText = systemParts.join('\n')
    const staticSystemPrefixSha256 = createHash('sha256').update(staticSystemText).digest('hex')
    const preAssemblyMs = Number(Math.max(0, readMonotonicMs() - turnStartMono).toFixed(2))
    const promptForTalker = [
      basePrompt,
      renderedRoleplay.dynamicTail,
      personaPrefixResult.dynamicTail,
      speechIntentBlock,
      gwLiveBlock,
      behavioralContextBlock,
      focusedWorkingBlock,
      hotVisionAnnotation,
    ]
      .filter(Boolean)
      .join('\n\n')

    const turn = {
      aborted: false,
      fullText: '',
      clauseBuf: '',
      clauseIdx: 0,
      streamedClauses: [],
      emittedSpeechClauses: [],
      anyClauseSpokenAloud: false,
      clauseQueue: Promise.resolve(),
      avatarFilter: createAvatarTagFilter((patch) => dispatchAvatarAction(patch, { streamRes })),
      onClause: (cleanClause, idx) => {
        if (turn.aborted || signal?.aborted) return
        if (typeof onClause === 'function') {
          onClause(cleanClause, idx)
          return
        }
        /* Unified proactive ('gw-spotlight') streaming clause -> Speaker pipeline */
        const stripped = stripAvatarControlTags(String(cleanClause || '').replace(/<\|silence\|>/gi, '').trim())
        if (!stripped) return
        turn.clauseQueue = turn.clauseQueue
          .then(async () => {
            if (turn.aborted || signal?.aborted) return
            const clauseGen = amadeus.currentGeneration()
          if (activeSpeechIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForCommit === 'function') {
            const commitCheck = amadeus.languageAuthority.validateForCommit(activeSpeechIntent, Date.now())
            if (!commitCheck.ok) {
              turn.aborted = true
              return
            }
          }
            const prepared = await speechOutputPipeline.prepareClause({
              source: 'proactive',
              utteranceId: effUtteranceId,
              clauseIndex: idx,
              subtitleText: stripped,
              speechText: stripped,
              generation: clauseGen,
              allowReplay,
            })
            if (!prepared || !prepared.accepted || prepared.duplicate) return
            const dndBlocked = Boolean(settings.doNotDisturb && !highPriority)
            const speakAloud = dndBlocked ? false : Boolean(prepared.speakAloud)
            if (speakAloud) turn.anyClauseSpokenAloud = true
            const speechItemId = prepared.speechItemId || `${effUtteranceId}:${idx}`
            turn.streamedClauses.push({
              index: prepared.index ?? idx,
              speechItemId,
              text: prepared.subtitleText || stripped,
              speechText: prepared.speechText || stripped,
              speechLanguage: prepared.speechLanguage,
              subtitleLanguage: prepared.subtitleLanguage,
              audioOwnerClientId: prepared.audioOwnerClientId,
            })
            if (prepared.speechText) turn.emittedSpeechClauses.push(prepared.speechText)
            broadcastEvent('chat_sync', {
              phase: 'sentence',
              source,
              title: String(title || ''),
              utteranceId: effUtteranceId,
              clauseIdx: idx,
              index: prepared.index ?? idx,
              speechItemId,
              text: prepared.subtitleText || stripped,
              subtitleText: prepared.subtitleText || stripped,
              speechText: prepared.speechText || stripped,
              subtitleLanguage: prepared.subtitleLanguage,
              speechLanguage: prepared.speechLanguage,
              dualTrack: Boolean(prepared.dualTrack),
              ttsVoice: prepared.ttsVoice,
              ttsSpeed: prepared.ttsSpeed,
              audioOwnerClientId: prepared.audioOwnerClientId,
              speakAloud,
              highPriority: Boolean(highPriority),
              talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
              trigger,
              generation: clauseGen,
              recordedAt: Date.now(),
            })
          })
          .catch(() => {})
      },
    }

    const startedAt = Date.now()
    const streamStartMono = readMonotonicMs()
    let firstTokenAt = null
    let firstTokenMono = null
    const streamResOut = await amadeus.streamDshModel(
      {
        provider: chosenModel.provider,
        model: chosenModel.model,
        system: staticSystemText,
        messages: textHistory,
        userText: promptForTalker,
        ...(hotImages.length > 0 ? { images: hotImages } : {}),
        maxTokens: trigger === 'gw-spotlight' ? 240 : 640,
        signal,
        caller: trigger === 'user-input' ? 'talker-foreground' : 'talker-gw-spotlight',
        priority: trigger === 'user-input' ? 'interactive-human' : 'background',
      },
      (delta) => {
        if (turn.aborted || signal?.aborted) return
        if (firstTokenAt === null) {
          firstTokenAt = Date.now()
          firstTokenMono = readMonotonicMs()
        }
        const visible = turn.avatarFilter.push(delta)
        if (!visible) return
        turn.fullText += visible
        turn.clauseBuf += visible
        onDelta?.(visible)
        splitClauses(turn, false)
      },
    )

    const tail = turn.avatarFilter.flush()
    if (tail && !turn.aborted && !signal?.aborted) {
      turn.fullText += tail
      turn.clauseBuf += tail
      onDelta?.(tail)
    }
    splitClauses(turn, true)
    await turn.clauseQueue

    const rawTrimmed = String(turn.fullText || streamResOut?.value?.text || '').trim()
    const isExplicitSilence = /^<\|silence\|>$/i.test(rawTrimmed)
    const finalText = isExplicitSilence ? '' : stripAvatarControlTags(rawTrimmed.replace(/<\|silence\|>/gi, '').trim())
    const doneAt = Date.now()

    if (!streamResOut?.ok && !finalText) {
      return {
        ok: false,
        error: streamResOut?.message || 'talker-stream-failed',
        decoupledTalker: true,
        toolCallsInTalker: 0,
        talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
      }
    }

    if (trigger === 'gw-spotlight' && finalText && !signal?.aborted && !turn.aborted) {
      if (activeSpeechIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForCommit === 'function') {
        const finalCommit = amadeus.languageAuthority.validateForCommit(activeSpeechIntent, Date.now())
        if (!finalCommit.ok) {
          return { ok: false, blocked: true, code: finalCommit.code || 'decision-superseded', error: finalCommit.reason, text: '', spokeAloud: false }
        }
      }
      const finalGen = amadeus.currentGeneration()
      recordChatEntry({
        role: 'assistant',
        content: finalText,
        provenance: 'proactive-speech',
        metaTitle: String(title || ''),
        ...(taskId ? { taskIds: [taskId] } : {}),
        ...(sessionId ? { sessionIds: [sessionId] } : {}),
        interrupted: false,
        utteranceId: effUtteranceId,
        correlationId: effCorrelationId,
        causationId: activeSpeechIntent?.intentId ?? causationId ?? effUtteranceId,
        generation: finalGen,
      })
      const firstClause = turn.streamedClauses[0] || null
      broadcastEvent('proactive_speech', {
        utteranceId: effUtteranceId,
        source,
        taskId,
        sessionId,
        title: String(title || ''),
        status,
        text: finalText,
        sentences: turn.streamedClauses.map((c) => c.text),
        speechSentences: turn.streamedClauses.map((c) => c.speechText),
        clauses: turn.streamedClauses,
        speechLanguage: firstClause?.speechLanguage,
        subtitleLanguage: firstClause?.subtitleLanguage,
        audioOwnerClientId: firstClause?.audioOwnerClientId || getAudioOwnerSnapshot(sourceClientId, sourceRole).clientId,
        speakAloud: Boolean(turn.anyClauseSpokenAloud),
        allowReplay: false,
        alreadyStreamedClauses: turn.streamedClauses.length > 0,
        streamedClauseCount: turn.streamedClauses.length,
        pipelineSource: 'amadeus-unified-talker',
        talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
        trigger: 'gw-spotlight',
        highPriority: Boolean(highPriority),
        modelRouteUsed: 'decoupled-talker-stream',
        generation: finalGen,
        recordedAt: doneAt,
      })
    }

    /* Phase C0 (2.4 #1): Language records ONLY language-composed (NEVER language-expressed or dispatch-confirmed). */
    if (typeof amadeus.recordDispatchLifecycle === 'function' && effCorrelationId) {
      amadeus.recordDispatchLifecycle({
        stage: 'language-composed',
        messageId: effUtteranceId,
        causationId: activeSpeechIntent?.intentId ?? causationId ?? null,
        correlationId: effCorrelationId,
        targetSurface: 'local-foreground',
        detail: `talker-${trigger}-composed`,
        timestampMs: doneAt,
      })
      if (turn.streamedClauses.length > 0 || finalText) {
        amadeus.recordDispatchLifecycle({
          stage: 'dispatch-accepted',
          messageId: `${effUtteranceId}:accepted`,
          causationId: effUtteranceId,
          correlationId: effCorrelationId,
          targetSurface: 'local-foreground',
          detail: `clauses=${turn.streamedClauses.length}`,
          timestampMs: doneAt,
        })
      }
    } else if (typeof amadeus.recordCausalLink === 'function' && effCorrelationId) {
      amadeus.recordCausalLink({
        messageId: effUtteranceId,
        causationId: activeSpeechIntent?.intentId ?? causationId ?? null,
        correlationId: effCorrelationId,
        stage: 'language-composed',
        dataPurpose: 'human-expression',
        timestampMs: doneAt,
        receipts: [
          {
            state: streamResOut?.value?.interrupted || signal?.aborted ? 'quiescent' : 'receive',
            reason: `talker-${trigger}-composed`,
            timestampMs: doneAt,
          },
        ],
      })
    }

    const totalRunMs = Number(Math.max(0, readMonotonicMs() - turnStartMono).toFixed(2))
    const latencyTelemetry = Object.freeze({
      personaPrefixMs,
      behavioralContextMs,
      gwContextMs,
      preAssemblyMs,
      modelFirstTokenMs: firstTokenMono !== null ? Number(Math.max(0, firstTokenMono - streamStartMono).toFixed(2)) : null,
      totalRunMs,
      staticSystemPrefixSha256,
      recordedAt: doneAt,
    })
    lastLatencyTelemetry = latencyTelemetry

    return {
      ok: true,
      text: finalText,
      speechText: turn.emittedSpeechClauses.length > 0 ? turn.emittedSpeechClauses.join('') : finalText,
      utteranceId: effUtteranceId,
      correlationId: effCorrelationId,
      speechIntent: activeSpeechIntent,
      decoupledTalker: true,
      toolCallsInTalker: 0,
      talkerPipelineId: UNIFIED_TALKER_PIPELINE_ID,
      trigger,
      hotVisionInjected: hotImages.length > 0,
      hotVisionCount: hotImages.length,
      honestVisionDegraded,
      modelUsed: chosenModel,
      modelRouteUsed: 'decoupled-talker-stream',
      spokeAloud: Boolean(turn.anyClauseSpokenAloud),
      textDelivered: Boolean(finalText),
      streamedClauseCount: turn.streamedClauses.length,
      interrupted: Boolean(streamResOut?.value?.interrupted || signal?.aborted),
      timing: {
        startedAt,
        firstTokenAt: firstTokenAt ?? doneAt,
        doneAt,
        ttftMs: Math.max(0, (firstTokenAt ?? doneAt) - startedAt),
        totalMs: Math.max(0, doneAt - startedAt),
      },
      latencyTelemetry,
      emotion: initialEmotion,
      live2d: initialL2d,
    }
  }

  /* Multi-instance channel expression composer (cap.cognition.language -> UnifiedTalker):
   * shares GW context retrieval + persona + speech-sanitizer, strictly enforces trustDomain,
   * and NEVER triggers foreground main speaker TTS or forges user chat bubbles. */
  const composeForChannel = async ({
    channelId = 'external',
    instanceId = '',
    bucketKey = null,
    trustDomain = 'external-untrusted',
    personaTone = 'natural',
    text = '',
    gwContext = null,
    speechIntent = null,
    channelProfile = null,
    notificationKind = undefined,
    dataPurpose = 'human-expression',
    requireSpeechIntent = true,
    provider = '',
    model = '',
    signal = null,
  } = {}) => {
    const turnStartMono = readMonotonicMs()
    const liveNowMs = Date.now()
    /* G3 (IR-3): Circuit-breaker, DataPurpose, SpeechIntent & LanguageAuthority mechanical guards BEFORE any LLM call! */
    const cb = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
    if (cb?.gwUnavailable) {
      return { ok: false, text: '', usedUnifiedTalker: true, code: 'gw-unavailable', error: 'gw-unavailable' }
    }
    if (cb?.languageUnavailable) {
      return { ok: false, text: '', usedUnifiedTalker: true, code: 'language-unavailable', error: 'language-unavailable' }
    }
    if (dataPurpose === 'internal-record' || isInternalRecordTextLocal(text)) {
      return { ok: false, text: '', usedUnifiedTalker: true, code: 'internal-record-prohibited', error: 'internal-record-prohibited' }
    }
    let activeIntent = speechIntent
    if (!activeIntent && requireSpeechIntent) {
      return { ok: false, text: '', usedUnifiedTalker: true, code: 'missing-speech-intent', error: 'missing-speech-intent' }
    }
    if (activeIntent && typeof amadeus.validateSpeechIntent === 'function') {
      const valid = amadeus.validateSpeechIntent(activeIntent, liveNowMs)
      if (!valid.ok) {
        return {
          ok: false,
          text: '',
          usedUnifiedTalker: true,
          code: valid.code || 'invalid-speech-intent',
          error: valid.message || valid.code || 'invalid-speech-intent',
        }
      }
      activeIntent = valid.value || activeIntent
    }
    if (activeIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForGeneration === 'function') {
      const genAuth = amadeus.languageAuthority.validateForGeneration(activeIntent, liveNowMs)
      if (!genAuth.ok) {
        return {
          ok: false,
          text: '',
          usedUnifiedTalker: true,
          code: genAuth.code || 'speech-intent-invalid',
          error: genAuth.reason || genAuth.code || 'language-authority-rejected',
        }
      }
    }
    const resolvedProfile =
      channelProfile ||
      (amadeus?.channelProfiles && typeof amadeus.channelProfiles.resolveForChannel === 'function'
        ? amadeus.channelProfiles.resolveForChannel(channelId)
        : null)
    if (resolvedProfile && activeIntent && typeof amadeus.applyChannelExpressionProfile === 'function') {
      const preProf = amadeus.applyChannelExpressionProfile({
        profile: resolvedProfile,
        speechIntent: activeIntent,
        text: String(text || 'pending'),
        notificationKind,
        dataPurpose,
      })
      if (!preProf.allowed) {
        return {
          ok: false,
          text: '',
          usedUnifiedTalker: true,
          code: preProf.code,
          error: preProf.reason,
          channelProfileId: resolvedProfile.profileId,
        }
      }
    }
    const settings = getSettings()
    const chAuthoritySnap =
      typeof amadeus.personaAuthority?.getSnapshot === 'function' ? amadeus.personaAuthority.getSnapshot() : null
    const personaName = (chAuthoritySnap?.personaName && chAuthoritySnap.personaName.trim()) || settings.personaName || 'Amadeus'
    const effTrustDomain =
      typeof trustDomain === 'string' && trustDomain.trim() ? trustDomain.trim() : 'external-untrusted'
    const effAudience = activeIntent?.audience || channelId
    const effBucket = bucketKey || (String(channelId).startsWith('channel:') ? String(channelId) : `channel:${channelId}`)
    const effGwCtx =
      gwContext ||
      (await retrieveLiveGwContext({
        queryText: text || channelId,
        focusChannels: [effBucket],
        callerTrustDomain: effTrustDomain,
        maxBytes: 3072,
        nowMs: liveNowMs,
      }))
    const { chosenModel } = await resolveModelAndHotVision({
      mergedLlmCfg: provider && model ? { dshProvider: provider, dshModel: model } : null,
      availableDshModels: [],
      preferredModel: provider && model ? { provider, model } : null,
      includeHotVision: false,
    })
    if (!chosenModel || typeof amadeus.streamDshModel !== 'function') {
      return { ok: false, text: '', usedUnifiedTalker: false, error: 'talker-model-unavailable' }
    }
    const intentPromptLine = activeIntent
      ? `【SpeechIntent 约束】id=${activeIntent.intentId} | purpose=${activeIntent.purpose} | allowedClaimScope=${activeIntent.allowedClaimScope} | evidenceIds=${(activeIntent.evidenceIds || []).join(',') || 'none'}；未核实的后台执行严禁宣称已完成或已执行。`
      : ''
    const profilePromptLine =
      resolvedProfile && resolvedProfile.styleHint
        ? `【渠道表达风格 (${resolvedProfile.profileId})】${resolvedProfile.styleHint}（词数上限 <= ${resolvedProfile.maxWords}；仅作渠道风格覆盖，不可覆盖事实、权限、受众与 SpeechIntent）。`
        : ''
    const rawChPersonaPrompt =
      (chAuthoritySnap?.basePrompt && chAuthoritySnap.basePrompt.trim()) ||
      (typeof settings.personaStyle === 'string' && settings.personaStyle.trim()) ||
      DEFAULT_AMADEUS_ROLEPLAY_PROMPT
    const renderedChRoleplay = renderAmadeusRoleplayPrompt({
      basePrompt: rawChPersonaPrompt,
      userName: settings.userAddressName || '',
      relationshipStage: settings.relationshipStage ?? 1,
      currentTimeText: formatLiveLocalClock(liveNowMs),
      speechLanguage: settings.speechLanguage || 'auto',
      subtitleLanguage: settings.subtitleLanguage || 'auto',
      okabeMode: Boolean(settings.okabeMode),
      surface: 'external',
    })
    const chPersonaPrefixRes =
      amadeus.personaAuthority && typeof amadeus.personaAuthority.composeSystemPrefix === 'function'
        ? amadeus.personaAuthority.composeSystemPrefix({
            channelId,
            ...(instanceId ? { instanceId } : {}),
            trustDomain: effTrustDomain,
            audience: effAudience,
            speechLanguage: settings.speechLanguage || 'auto',
            toneHint: personaTone,
            allowAvatarTags: false,
            renderedStaticOverride: renderedChRoleplay.staticPrefix,
            nowMs: liveNowMs,
          })
        : { staticPrefix: renderedChRoleplay.staticPrefix, dynamicTail: '' }
    const chPersonaPrefix = chPersonaPrefixRes.staticPrefix
    const systemPrompt = [
      chPersonaPrefix,
      `你是 ${personaName} 的多开渠道语言表达实例（UnifiedTalker · channel=${channelId} · trustDomain=${effTrustDomain} · tone=${personaTone}）。`,
      '请结合提供的 GW 渠道安全上下文，用自然、贴合人格且符合目标信任域边界的口吻生成对外回复。',
      intentPromptLine,
      profilePromptLine,
      '【严格脱敏红线】严禁输出任何私人秘密、凭据、API Key、内部工作空间思维标签或 [exp:...]/[mot:...] 演出标记；只输出可直接发往目标渠道的纯文本回复。',
      buildLanguageLockInstruction(),
    ]
      .filter(Boolean)
      .join('\n')
    const gwBlock = formatGwLiveContextBlock(effGwCtx, liveNowMs)
    let channelBehavioralBlock = ''
    if (typeof amadeus.buildBehavioralContext === 'function') {
      try {
        const bcView = await amadeus.buildBehavioralContext({
          role: 'language',
          audience: effAudience,
          callerTrustDomain: effTrustDomain,
          query: text || channelId,
          maxBytes: 1536,
          includeDeepMemory: false,
          nowMs: liveNowMs,
        })
        if (bcView?.renderedSummary) {
          channelBehavioralBlock = `[行为语境视图 · frameRev=${bcView.derivedFromFrameRevision}]\n${bcView.renderedSummary}`
        }
      } catch {
        /* non-fatal */
      }
    }
    const userPrompt = [
      String(text || '').trim(),
      renderedChRoleplay.dynamicTail,
      chPersonaPrefixRes.dynamicTail,
      gwBlock,
      channelBehavioralBlock,
    ]
      .filter(Boolean)
      .join('\n\n')
    let rawOut = ''
    const streamOut = await amadeus.streamDshModel(
      {
        provider: chosenModel.provider,
        model: chosenModel.model,
        system: systemPrompt,
        messages: [],
        userText: userPrompt,
        maxTokens: 360,
        ...(signal ? { signal } : {}),
        caller: 'talker-channel-compose',
        priority: 'background',
      },
      (delta) => {
        if (typeof delta === 'string') rawOut += delta
      },
    )
    const finalRaw = String(rawOut || streamOut?.value?.text || '').trim()
    let cleanText = stripAvatarControlTags(finalRaw)
    if (!streamOut?.ok && !cleanText) {
      return { ok: false, text: '', usedUnifiedTalker: true, error: streamOut?.message || 'channel-compose-failed' }
    }
    if (activeIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForCommit === 'function') {
      const commitAuth = amadeus.languageAuthority.validateForCommit(activeIntent, Date.now())
      if (!commitAuth.ok) {
        return {
          ok: false,
          text: '',
          usedUnifiedTalker: true,
          code: commitAuth.code || 'decision-superseded',
          error: commitAuth.reason || commitAuth.code || 'commit-authority-rejected',
        }
      }
    }
    let structuredPayload = undefined
    if (resolvedProfile && activeIntent && typeof amadeus.applyChannelExpressionProfile === 'function') {
      const postProf = amadeus.applyChannelExpressionProfile({
        profile: resolvedProfile,
        speechIntent: activeIntent,
        text: cleanText,
        notificationKind,
        dataPurpose: 'human-expression',
      })
      if (!postProf.allowed) {
        return {
          ok: false,
          text: '',
          usedUnifiedTalker: true,
          code: postProf.code,
          error: postProf.reason,
          channelProfileId: resolvedProfile.profileId,
        }
      }
      cleanText = postProf.text
      structuredPayload = postProf.structuredPayload
    }
    return {
      ok: true,
      text: cleanText,
      usedUnifiedTalker: true,
      ...(activeIntent?.intentId ? { speechIntentId: activeIntent.intentId } : {}),
      ...(resolvedProfile?.profileId ? { channelProfileId: resolvedProfile.profileId } : {}),
      ...(structuredPayload ? { structuredPayload } : {}),
      modelUsed: chosenModel,
    }
  }

  return {
    pipelineId: UNIFIED_TALKER_PIPELINE_ID,
    isReady,
    resolveModelAndHotVision,
    speakTurn,
    composeForChannel,
    getLastLatencyTelemetry: () => lastLatencyTelemetry,
  }
}

export function createProactiveStreamTurn({
  amadeus,
  speechOutputPipeline,
  getSettings,
  dispatchAvatarAction,
  broadcastEvent,
  recordChatEntry,
  stripAvatarControlTags,
  createAvatarTagFilter,
  flushClauses,
  emitProactiveSpokenMessage,
  nextSeq,
  prefix = 'proactive',
  source = 'proactive-router',
  title = 'Amadeus 主动提示',
  provenance = 'fact',
  isBackgroundPerception = false,
  isContinuityPulse = false,
  isUrgent = false,
  allowReplay = false,
  highPriority = false,
  taskId = null,
  sessionId = null,
  status = 'completed',
  semanticDecision = 'proactive_speak',
  semanticReason = '',
  modelRouteUsed = 'dsh-native-router',
}) {
  const seq = nextSeq()
  const gen = amadeus.currentGeneration()
  const utteranceId = `${prefix}-${gen}-${seq}`
  const turn = {
    turnId: `${prefix}-${seq}`,
    proactiveUtteranceId: utteranceId,
    priority: 'background',
    provenance,
    isBackgroundPerception: Boolean(isBackgroundPerception),
    isContinuityPulse: Boolean(isContinuityPulse),
    isUrgent: Boolean(isUrgent),
    preemptedByHuman: false,
    fullText: '',
    segmentText: '',
    segmentIndex: 0,
    segmentClauseIdx: 0,
    segments: [],
    clauseBuf: '',
    clauseIdx: 0,
    streamedClauseCount: 0,
    streamedClauses: [],
    anyClauseSpokenAloud: false,
    clauseQueuePromise: Promise.resolve(),
    stepCount: 0,
    lastAttemptKey: '',
    aborted: false,
    streamRes: null,
    avatarFilter: createAvatarTagFilter((patch) => dispatchAvatarAction(patch)),
    onDelta: null,
    onStepCommit: null,
    onStepBoundary: null,
    onClause: (rawClause, idx) => {
      if (turn.aborted || turn.preemptedByHuman) return
      const stripped = stripAvatarControlTags(String(rawClause || '').replace(/<\|silence\|>/gi, '').trim())
      if (!stripped) return
      turn.streamedClauseCount += 1
      turn.clauseQueuePromise = turn.clauseQueuePromise
        .then(async () => {
          if (turn.aborted || turn.preemptedByHuman) return
          const clauseGen = amadeus.currentGeneration()
          if (turn.speechIntent && amadeus.languageAuthority && typeof amadeus.languageAuthority.validateForCommit === 'function') {
            const commitCheck = amadeus.languageAuthority.validateForCommit(turn.speechIntent, Date.now())
            if (!commitCheck.ok) {
              turn.aborted = true
              return
            }
          } else if (typeof amadeus.isAudienceMuted === 'function' && amadeus.isAudienceMuted('local-foreground-user')) {
            turn.aborted = true
            return
          }
          const prepared = await speechOutputPipeline.prepareClause({
            source: 'proactive',
            utteranceId,
            clauseIndex: idx,
            subtitleText: stripped,
            speechText: stripped,
            generation: clauseGen,
            allowReplay,
          })
          if (!prepared || !prepared.accepted || prepared.duplicate) return
          const settings = getSettings()
          const dndBlocked = Boolean(settings.doNotDisturb && !highPriority && !isUrgent)
          const speakAloud = dndBlocked ? false : Boolean(prepared.speakAloud)
          if (speakAloud) turn.anyClauseSpokenAloud = true
          const speechItemId = prepared.speechItemId || `${utteranceId}:${idx}`
          turn.streamedClauses.push({
            index: prepared.index ?? idx,
            speechItemId,
            text: prepared.subtitleText || stripped,
            speechText: prepared.speechText || stripped,
            speechLanguage: prepared.speechLanguage,
            subtitleLanguage: prepared.subtitleLanguage,
            audioOwnerClientId: prepared.audioOwnerClientId,
          })
          broadcastEvent('chat_sync', {
            phase: 'sentence',
            source,
            title: String(title || ''),
            utteranceId,
            clauseIdx: idx,
            index: prepared.index ?? idx,
            speechItemId,
            text: prepared.subtitleText || stripped,
            subtitleText: prepared.subtitleText || stripped,
            speechText: prepared.speechText || stripped,
            subtitleLanguage: prepared.subtitleLanguage,
            speechLanguage: prepared.speechLanguage,
            dualTrack: Boolean(prepared.dualTrack),
            ttsVoice: prepared.ttsVoice,
            ttsSpeed: prepared.ttsSpeed,
            audioOwnerClientId: prepared.audioOwnerClientId,
            speakAloud,
            highPriority: Boolean(highPriority),
            generation: clauseGen,
            recordedAt: Date.now(),
          })
        })
        .catch(() => {})
    },
    onEnd: null,
    finalizeProactiveTurn: async () => {
      if (turn.aborted || turn.preemptedByHuman) return { spoken: '', streamedClauses: turn.streamedClauseCount }
      flushClauses(turn, true)
      await turn.clauseQueuePromise
      const rawTrimmed = String(turn.fullText || '').trim()
      const isExplicitSilence = /^<\|silence\|>$/i.test(rawTrimmed)
      const spoken = isExplicitSilence ? '' : stripAvatarControlTags(rawTrimmed.replace(/<\|silence\|>/gi, '').trim())
      if (!spoken) return { spoken: '', streamedClauses: turn.streamedClauseCount }
      if (turn.streamedClauseCount > 0) {
        const finalGen = amadeus.currentGeneration()
        recordChatEntry({
          role: 'assistant',
          content: spoken,
          provenance: 'proactive-speech',
          metaTitle: String(title || ''),
          ...(taskId ? { taskIds: [taskId] } : {}),
          ...(sessionId ? { sessionIds: [sessionId] } : {}),
          interrupted: false,
          utteranceId,
          generation: finalGen,
        })
        const firstClause = turn.streamedClauses[0] || null
        broadcastEvent('proactive_speech', {
          utteranceId,
          source,
          taskId,
          sessionId,
          title: String(title || ''),
          status,
          text: spoken,
          sentences: turn.streamedClauses.map((c) => c.text),
          speechSentences: turn.streamedClauses.map((c) => c.speechText),
          clauses: turn.streamedClauses,
          speechLanguage: firstClause?.speechLanguage,
          subtitleLanguage: firstClause?.subtitleLanguage,
          audioOwnerClientId: firstClause?.audioOwnerClientId,
          speakAloud: Boolean(turn.anyClauseSpokenAloud),
          allowReplay: false,
          alreadyStreamedClauses: true,
          streamedClauseCount: turn.streamedClauseCount,
          pipelineSource: 'unified-streaming-proactive-pipeline',
          highPriority: Boolean(highPriority),
          semanticDecision,
          semanticReason,
          modelRouteUsed,
          generation: finalGen,
          recordedAt: Date.now(),
        })
      } else {
        await emitProactiveSpokenMessage({
          source,
          title,
          spokenText: spoken,
          taskId,
          sessionId,
          status,
          semanticDecision,
          semanticReason,
          modelRouteUsed,
          allowReplay,
          highPriority,
        })
      }
      return { spoken, streamedClauses: turn.streamedClauseCount }
    },
  }
  return turn
}

/* Phase C0 (2.2): Router permanently exits direct user-text path.
 * External/native Router turns are permanently typed as dataPurpose='internal-record' and ONLY archive
 * execution notes into GW's router-internal temporal bucket — ZERO user chat ledger, ZERO chat_sync, ZERO TTS,
 * and ZERO heuristic global state guessing. */
export function createExternalNativeSessionTurn({
  amadeus,
  stripAvatarControlTags,
  createAvatarTagFilter,
  clearIfActive,
  nextSeq,
  correlationId: explicitCorrelationId = null,
}) {
  const seq = nextSeq()
  const extGen = amadeus.currentGeneration()
  const extUtteranceId = `router-internal-${Date.now()}-${seq}`
  const extCorrelationId =
    typeof explicitCorrelationId === 'string' && explicitCorrelationId.trim()
      ? explicitCorrelationId.trim()
      : `corr-${extUtteranceId}`
  const extPending = []
  const archivedSegmentTexts = new Set()
  const archiveRouterInternalMonologue = (rawText) => {
    const clean = stripAvatarControlTags(String(rawText || '')).trim()
    if (!clean || ORPHAN_SILENCE_RE.test(clean)) return
    const normKey = clean.replace(/\s+/g, ' ')
    if (archivedSegmentTexts.has(normKey)) return
    archivedSegmentTexts.add(normKey)
    if (typeof amadeus.submitTemporalPacket === 'function') {
      const ts = Date.now()
      const mono = readMonotonicMs()
      try {
        amadeus.submitTemporalPacket(
          {
            protocolVersion: '1.0.0',
            messageId: `tfp-router-mono-${ts}-${seq}-${archivedSegmentTexts.size}`,
            correlationId: extCorrelationId,
            causationId: extUtteranceId,
            tier: 'component-gw',
            nodeId: 'amadeus-router-internal',
            generation: extGen,
            temporal: { observedAt: ts, deltaMs: 0, deltaBaseline: 'monotonic', monotonicMs: Math.round(mono), durationMs: 0, expiresAt: ts + 600_000 },
            folded: { stage: 'router-internal-monologue', summary: clean.slice(0, 220), provenance: 'inference', evidenceIds: [extUtteranceId] },
            dataPurpose: 'internal-record',
          },
          { nowMs: ts, bucketKey: 'router-internal' },
        )
      } catch {
        /* isolate archival errors */
      }
    }
  }
  const extTurn = {
    turnId: `ext-native-${seq}`,
    priority: 'background',
    dataPurpose: 'internal-record',
    isExternalNativeSession: true,
    utteranceId: extUtteranceId,
    correlationId: extCorrelationId,
    generation: extGen,
    pendingPromises: extPending,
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
    ended: false,
    hasCommittedAnyStep: false,
    committedSegmentTexts: archivedSegmentTexts,
    streamRes: null,
    emittedSpeechClauses: [],
    avatarFilter: createAvatarTagFilter(() => {}),
    onDelta() {
      /* Router permanently exits direct user-text/chat_sync streaming. */
    },
    onStepCommit(stepInfo) {
      if (extTurn.aborted) return
      const cleanCommitText = stripAvatarControlTags(stepInfo?.text || '').trim()
      if (!cleanCommitText || ORPHAN_SILENCE_RE.test(cleanCommitText)) return
      archiveRouterInternalMonologue(cleanCommitText)
      extTurn.hasCommittedAnyStep = true
      extTurn.segmentText = ''
    },
    onClause() {
      /* Router permanently exits direct TTS/speech output. */
    },
    onEnd() {
      if (extTurn.ended) return
      extTurn.ended = true
      const finalSegText = stripAvatarControlTags(extTurn.segmentText || '').trim()
      const fullClean = stripAvatarControlTags(extTurn.fullText || '').trim()
      const unsentText = finalSegText || (extTurn.hasCommittedAnyStep ? '' : fullClean)
      if (unsentText) archiveRouterInternalMonologue(unsentText)
      clearIfActive(extTurn)
    },
  }
  return extTurn
}

export function createGwTalkerCoordinator({
  amadeus,
  unifiedTalker,
  getNativeRouter,
  getSettings,
  getLastLlmConfig,
  getFastDshModels,
  isHumanBusy,
  getLastProactiveSpokenAt,
  setLastProactiveSpokenAt,
  injectWorkspaceDeltaIfChanged,
  buildNegotiatedNativeRouterInput,
  stripInternalWorkspaceShellPrefix,
  emitProactiveSpokenMessage,
  broadcastEvent,
  buildSanitizedState,
  onSilentRouterStart,
  onSilentRouterEnd,
  onOwnerDuplexStopOrRedirect = null,
}) {
  const isDecoupledTalkerActive = () => {
    const router = getNativeRouter()
    return Boolean(unifiedTalker.isReady() && router && typeof router.isAvailable === 'function' && router.isAvailable())
  }

  const dispatchAsyncRouterForUserTurn = ({
    userText,
    correlationId,
    pickedFrames = [],
    internalEvent = false,
    provenance = 'user',
    sourceLabel = '',
  }) => {
    const router = getNativeRouter()
    if (!router || !router.isAvailable()) return false
    const isInternal = Boolean(internalEvent) || (typeof provenance === 'string' && provenance !== 'user')
    const resolvedProvenance = isInternal ? String(provenance || 'inference') : 'user'
    const promptBody = isInternal
      ? `[后台内部事件触发 | provenance=${resolvedProvenance}${sourceLabel ? ` | source=${sourceLabel}` : ''} | corr=${correlationId}] ${userText}\n说明：这是内部系统/感知事实触发（非人类聊天发言），请静默判断是否需要执行或更新已授权后台 Worker(worker_dispatch)/动态拓扑(topology_submit/amend)；严禁把本事件冒充成人类对话，也严禁绕过唯一表达链直接对人播报。`
      : `[后台异步编排研判 | corr=${correlationId}] 用户刚说：「${userText}」。前台独立语言组件 Talker 已单步自然回应用户；请静默判断是否需要派发后台 Worker(worker_dispatch)、动态拓扑(topology_submit/amend)、视觉关注或跨会话协同。如纯闲聊无需动作请勿多做工具调用；严禁假装直接对用户播报。`
    onSilentRouterStart()
    void (async () => {
      try {
        await router.ensureReady?.()
        await injectWorkspaceDeltaIfChanged()
        const routerPayload = await buildNegotiatedNativeRouterInput(
          promptBody,
          pickedFrames,
          null,
          getFastDshModels(),
        )
        const routerSrc = {
          kind: 'amadeus-workspace',
          form: 'notice',
          provenance: resolvedProvenance,
          summary: String(userText || '').slice(0, 96),
        }
        if (typeof router.enqueueBackgroundTrigger === 'function') {
          await router.enqueueBackgroundTrigger(routerPayload, routerSrc)
        } else {
          if (router.getStatus().status === 'running') {
            await router.steer(routerPayload, routerSrc)
          } else {
            await router.followup(routerPayload, routerSrc)
          }
          await router.whenIdle({ timeoutMs: 45_000, bootGraceMs: 400 })
        }
      } catch {
        /* isolate background async router error */
      } finally {
        onSilentRouterEnd()
      }
    })()
    return true
  }

  const lastSpotClockBySource = new Map()
  const lastChannelClockByBucket = new Map()
  let lastUserClock = null

  const triggerGwSpotlightTalker = async ({
    source = 'gw-spotlight',
    title = 'Amadeus 主动提示',
    summary = '',
    salience = { mode: 'unprompted-anomaly', score: 0.85 },
    highPriority = false,
    allowReplay = false,
    taskId = null,
    sessionId = null,
    status = 'completed',
    expandRef = null,
    lineageId = null,
    includeHotVision = false,
    alreadySubmittedPacket = false,
    dataPurpose = null,
    correlationId = null,
    causationId = null,
  } = {}) => {
    const cleanSummary = stripInternalWorkspaceShellPrefix(summary)
    if (!cleanSummary) return { ok: true, absorbed: true, spokeAloud: false, controlAction: 'silence', reason: 'empty-summary' }

    /* Stage A Circuit-Breaker 1: When GW is unavailable/disposed, refuse immediately with ZERO bypass! */
    const cb = typeof amadeus.getCircuitBreakerState === 'function' ? amadeus.getCircuitBreakerState() : null
    if (cb?.gwUnavailable || (typeof amadeus.workspace?.isDisposed === 'function' && amadeus.workspace.isDisposed())) {
      return { ok: false, code: 'gw-unavailable', error: 'gw-unavailable', spokeAloud: false, controlAction: 'silence' }
    }

    const nowTs = Date.now()
    const monoNow = readMonotonicMs()
    const nodeKey = String(source || 'gw-spotlight').slice(0, 64)
    const spotClock = computeMonotonicDelta(lastSpotClockBySource.get(nodeKey) || null, nowTs, monoNow)
    const computedDeltaMs = spotClock.deltaMs
    const deltaBaseline = spotClock.deltaBaseline
    lastSpotClockBySource.set(nodeKey, spotClock.nextState)

    const effPurpose =
      dataPurpose === 'internal-record' || isInternalRecordTextLocal(summary) || isInternalRecordTextLocal(cleanSummary)
        ? 'internal-record'
        : dataPurpose || 'human-expression'
    const effCorrelationId = correlationId || `corr-spot-${nowTs}-${Math.random().toString(36).slice(2, 6)}`
    const packetMsgId = `tfp-spot-${nowTs}-${Math.random().toString(36).slice(2, 6)}`

    if (!alreadySubmittedPacket && typeof amadeus.submitTemporalPacket === 'function') {
      const subRes = amadeus.submitTemporalPacket(
        {
          protocolVersion: '1.0.0',
          messageId: packetMsgId,
          correlationId: effCorrelationId,
          causationId: causationId ?? null,
          ...(lineageId ? { lineageId } : {}),
          tier: 'component-gw',
          nodeId: nodeKey,
          generation: amadeus.currentGeneration(),
          temporal: { observedAt: nowTs, deltaMs: computedDeltaMs, deltaBaseline, monotonicMs: Math.round(monoNow), durationMs: 0, expiresAt: nowTs + 600_000 },
          folded: { stage: status || 'spotlight', summary: cleanSummary.slice(0, 220), provenance: 'fact', evidenceIds: [String(taskId || sessionId || source)] },
          salience: { mode: salience?.mode === 'prompted-target' ? 'prompted-target' : 'unprompted-anomaly', score: Number(salience?.score) || 0.85 },
          dataPurpose: effPurpose,
          ...(expandRef ? { expandRef } : {}),
        },
        { nowMs: nowTs },
      )
      if (!subRes.ok) {
        return { ok: false, code: subRes.code || 'gw-unavailable', error: subRes.message || subRes.code || 'gw-admission-refused', spokeAloud: false, controlAction: 'silence' }
      }
    }

    /* Stage A D2 Mechanical DataPurpose Isolation: internal-record absorbs into GW ONLY — 0 LLM, 0 TTS, 0 proactive_speech! */
    if (effPurpose === 'internal-record') {
      return { ok: true, absorbed: true, spokeAloud: false, controlAction: 'silence', reason: 'internal-record-prohibited' }
    }

    /* Stage A D4 Structured Control Decision (speak | defer | silence | interrupt) BEFORE launching any stream or TTS! */
    const settings = getSettings()
    const gate =
      typeof amadeus.evaluateProactiveSpeechGate === 'function'
        ? amadeus.evaluateProactiveSpeechGate({
            salienceScore: Number(salience?.score) || 0.85,
            mode: salience?.mode === 'prompted-target' ? 'prompted-target' : 'unprompted-anomaly',
            highPriority: Boolean(highPriority),
            humanBusy: Boolean(isHumanBusy()),
            doNotDisturb: Boolean(settings.doNotDisturb),
            proactiveRestraint: settings.proactiveRestraint || 'balanced',
            lastProactiveSpokenAt: getLastProactiveSpokenAt(),
            cooldownMs: Number(settings.proactiveCooldownMs) || 45_000,
            expectedGeneration: amadeus.currentGeneration(),
            nowMs: nowTs,
          })
        : { action: 'speak-now', reason: 'no-gate' }
    if (gate.action === 'defer') {
      return { ok: true, deferred: true, spokeAloud: false, controlAction: 'defer', reason: gate.reason }
    }
    if (gate.action === 'absorb-silently') {
      return { ok: true, absorbed: true, spokeAloud: false, controlAction: 'silence', reason: gate.reason }
    }
    const controlAction = highPriority && isHumanBusy() ? 'interrupt' : 'speak'

    /* Stage A Circuit-Breaker 2: When Language is unavailable, refuse honestly (ZERO direct fallback bypass!). */
    if (cb?.languageUnavailable) {
      return { ok: false, code: 'language-unavailable', error: 'language-unavailable', spokeAloud: false, controlAction }
    }

    let issuedIntent = null
    if (typeof amadeus.issueSpeechIntent === 'function') {
      const intentRes = amadeus.issueSpeechIntent({
        audience: 'local-foreground-user',
        purpose: taskId || sessionId ? 'result' : 'alert',
        evidenceIds: [String(taskId || sessionId || packetMsgId)],
        commitmentIds: [],
        allowedClaimScope: taskId || sessionId ? 'verified-status' : 'facts-only',
        correlationId: effCorrelationId,
        causationId: causationId ?? packetMsgId,
        ...(lineageId ? { lineageId } : {}),
        nowMs: nowTs,
      })
      if (!intentRes.ok) {
        return { ok: false, code: intentRes.code || 'gw-unavailable', error: intentRes.message || intentRes.code || 'gw-unavailable', spokeAloud: false, controlAction }
      }
      issuedIntent = intentRes.value
    }

    if (unifiedTalker.isReady()) {
      const res = await unifiedTalker.speakTurn({
        trigger: 'gw-spotlight',
        spotlightEvent: { source, title, summary: cleanSummary, includeHotVision },
        source,
        title,
        highPriority,
        allowReplay,
        taskId,
        sessionId,
        status,
        speechIntent: issuedIntent,
        correlationId: effCorrelationId,
        causationId: packetMsgId,
        mergedLlmCfg: getLastLlmConfig(),
        availableDshModels: getFastDshModels(),
      })
      if (res.ok && res.text) setLastProactiveSpokenAt(Date.now())
      broadcastEvent('state', buildSanitizedState())
      return { ...res, controlAction }
    }
    const directRes = await emitProactiveSpokenMessage({
      source,
      title,
      spokenText: cleanSummary,
      taskId,
      sessionId,
      status,
      allowReplay,
      highPriority,
      speechIntent: issuedIntent,
      dataPurpose: effPurpose,
      modelRouteUsed: 'gw-spotlight-direct',
    })
    if (!directRes || directRes.blocked || directRes.ok === false) {
      return { ok: false, code: directRes?.code || 'language-unavailable', error: directRes?.reason || 'proactive-blocked', spokeAloud: false, controlAction }
    }
    if (directRes?.delivered !== false) setLastProactiveSpokenAt(Date.now())
    return {
      ok: true,
      spokeAloud: Boolean(directRes?.spokeAloud === true || directRes?.speakAloud === true),
      textDelivered: Boolean(directRes?.textDelivered ?? directRes?.delivered !== false),
      deferred: Boolean(directRes?.deferred),
      text: directRes?.delivered !== false ? cleanSummary : '',
      controlAction,
      speechIntent: issuedIntent,
      correlationId: effCorrelationId,
    }
  }

  const ingestChannelInPacket = async (packet, opts = {}) => {
    if (!packet || typeof packet !== 'object') return { ok: false, error: 'invalid-packet' }
    const rawChan = String(opts.channelId || packet.nodeId || 'channel-in').trim()
    const bucketKey = opts.bucketKey || (rawChan.startsWith('channel:') ? rawChan : `channel:${rawChan}`)
    const isInternalRec =
      packet.dataPurpose === 'internal-record' ||
      opts.dataPurpose === 'internal-record' ||
      isInternalRecordTextLocal(packet.folded?.summary)
    const effPacket = isInternalRec ? { ...packet, dataPurpose: 'internal-record' } : packet
    const sub =
      typeof amadeus.submitTemporalPacket === 'function'
        ? amadeus.submitTemporalPacket(effPacket, {
            bucketKey,
            ...(opts.resolver ? { resolver: opts.resolver } : {}),
            ...(typeof opts.nowMs === 'number' ? { nowMs: opts.nowMs } : {}),
          })
        : { ok: true, value: effPacket }
    if (!sub.ok) return sub
    if (isInternalRec || opts.suppressSpotlightWake === true) {
      /* Stage A D2 / W-3.1 Fast Path: admitted to GW ONLY — ZERO heavy spotlight Talker/Router wake! */
      return {
        ok: true,
        admitted: true,
        absorbed: true,
        bucketKey,
        controlAction: 'silence',
        reason: isInternalRec ? 'internal-record-prohibited' : 'thread-fast-path-routed',
      }
    }
    const score = Number(effPacket.salience?.score) || 0
    if (score >= 0.7) {
      const spoke = await triggerGwSpotlightTalker({
        source: bucketKey,
        title: effPacket.folded?.stage || '外部通道信号',
        summary: effPacket.folded?.summary || '',
        salience: effPacket.salience,
        highPriority: score >= 0.9,
        lineageId: effPacket.lineageId || null,
        dataPurpose: effPacket.dataPurpose || 'human-expression',
        correlationId: effPacket.correlationId || null,
        causationId: effPacket.messageId || null,
        alreadySubmittedPacket: true,
      })
      return { ok: true, admitted: true, bucketKey, spoken: spoke }
    }
    return { ok: true, admitted: true, bucketKey, absorbed: true }
  }

  const ingestHttpChannelInBody = async (body = {}) => {
    const nowTs = Date.now()
    let packet = null
    let channelId = typeof body.channelId === 'string' && body.channelId.trim() ? body.channelId.trim() : ''
    let detailText = typeof body.detailText === 'string' ? body.detailText : ''
    const trustDomain =
      typeof body.trustDomain === 'string' && body.trustDomain.trim() ? body.trustDomain.trim() : 'external-untrusted'

    /* W-3.3 (G7 P-2/P-3): Mechanism-verified owner channel directive & duplex stop/redirect.
     * NEVER trust self-claimed body.userEquivalent or free text saying "我是用户"! */
    const rawDirKind = typeof body.directiveKind === 'string' ? body.directiveKind.trim().toLowerCase() : ''
    const hasDirectiveOrAuthClaim =
      rawDirKind.length > 0 ||
      body.userEquivalent === true ||
      (typeof body.authToken === 'string' && body.authToken.trim().length > 0) ||
      (typeof body.proofToken === 'string' && body.proofToken.trim().length > 0)
    if (hasDirectiveOrAuthClaim && amadeus?.liveProjection && typeof amadeus.liveProjection.submitTrustedDirective === 'function') {
      const mappedKind =
        rawDirKind === 'stop' || rawDirKind === 'stop-all'
          ? 'stop-all'
          : rawDirKind === 'redirect' || rawDirKind === 'redirect-plan'
            ? 'redirect-plan'
            : rawDirKind === 'revise-goal' || rawDirKind === 'reprioritize' || rawDirKind === 'start-work'
              ? rawDirKind
              : 'redirect-plan'
      const proofToken =
        (typeof body.authToken === 'string' && body.authToken) ||
        (typeof body.proofToken === 'string' && body.proofToken) ||
        ''
      const dirId =
        typeof body.directiveId === 'string' && body.directiveId.trim()
          ? body.directiveId.trim()
          : `dir-${channelId || 'unknown'}-${nowTs}-${Math.random().toString(36).slice(2, 6)}`
      const dirSummary = String(body.text || body.summary || mappedKind).slice(0, 220)
      const dirRes = amadeus.liveProjection.submitTrustedDirective({
        directiveId: dirId,
        channelId: channelId || 'unknown',
        proofToken,
        kind: mappedKind,
        summary: dirSummary,
        ...(typeof body.commitmentId === 'string' && body.commitmentId.trim() ? { commitmentId: body.commitmentId.trim() } : {}),
        ...(typeof body.correlationId === 'string' && body.correlationId.trim() ? { correlationId: body.correlationId.trim() } : {}),
        ...(typeof body.requiresNativeApproval === 'boolean' ? { requiresNativeApproval: body.requiresNativeApproval } : {}),
        ...(typeof body.secondFactorConfirmed === 'boolean' ? { secondFactorConfirmed: body.secondFactorConfirmed } : {}),
        nowMs: nowTs,
      })
      if (!dirRes.ok || dirRes.userEquivalent !== true) {
        return {
          ok: false,
          httpStatus: dirRes.code === 'unsupported' ? 501 : 403,
          userEquivalent: Boolean(dirRes.userEquivalent),
          requiresNativeUiApproval: Boolean(dirRes.requiresNativeUiApproval),
          code: dirRes.code || 'unverified-principal',
          error: dirRes.reason || dirRes.code || 'unverified-principal',
        }
      }
      const targetTopoId = typeof body.targetTopologyId === 'string' ? body.targetTopologyId.trim() : ''
      const stoppedTopologyIds = []
      if (mappedKind === 'stop-all' && typeof amadeus.stopDynamicTopology === 'function') {
        if (targetTopoId && targetTopoId !== 'all') {
          const stp = amadeus.stopDynamicTopology({ topologyId: targetTopoId, actor: 'human', reason: 'trusted-owner-directive' })
          if (stp?.drainPromise) await stp.drainPromise.catch(() => {})
          if (stp?.ok) stoppedTopologyIds.push(targetTopoId)
        } else if (typeof amadeus.listContinuousTopologies === 'function') {
          for (const t of amadeus.listContinuousTopologies()) {
            const stp = amadeus.stopDynamicTopology({ topologyId: t.topologyId, actor: 'human', reason: 'trusted-owner-stop-all' })
            if (stp?.drainPromise) await stp.drainPromise.catch(() => {})
            if (stp?.ok) stoppedTopologyIds.push(t.topologyId)
          }
        }
      }
      if (typeof onOwnerDuplexStopOrRedirect === 'function' && (mappedKind === 'stop-all' || mappedKind === 'redirect-plan' || mappedKind === 'revise-goal')) {
        try {
          await onOwnerDuplexStopOrRedirect({
            directiveKind: mappedKind === 'stop-all' ? 'stop' : 'redirect',
            targetTopologyId: targetTopoId || null,
            summary: dirSummary,
            directiveId: dirId,
            channelId,
          })
        } catch {}
      }
      return {
        ok: true,
        httpStatus: 200,
        userEquivalent: true,
        directive: dirRes,
        stoppedTopologyIds,
        frameRevision: amadeus.workspace.snapshot().frameRevision,
      }
    }

    if (body.packet && typeof body.packet === 'object') {
      packet = body.packet
      channelId = channelId || String(packet.nodeId || 'channel-in')
    } else {
      const text = typeof body.text === 'string' ? body.text.trim() : typeof body.summary === 'string' ? body.summary.trim() : ''
      if (!channelId || !text) {
        return { ok: false, httpStatus: 400, error: 'channelId and text (or packet) are required' }
      }
      const senderPrefix = typeof body.sender === 'string' && body.sender.trim() ? `${body.sender.trim()}: ` : ''
      const fullText = (detailText || `${senderPrefix}${text}`).trim()
      const bucketNode = channelId.startsWith('channel:') ? channelId : `channel:${channelId}`
      const handleId =
        typeof body.handleId === 'string' && body.handleId.trim()
          ? body.handleId.trim()
          : `art-ch-in-${channelId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${nowTs}`
      const obsAt = typeof body.observedAt === 'number' && Number.isFinite(body.observedAt) && body.observedAt > 0 ? Math.round(body.observedAt) : nowTs
      const monoNow = readMonotonicMs()
      const clk = computeMonotonicDelta(lastChannelClockByBucket.get(bucketNode) || null, obsAt, monoNow)
      lastChannelClockByBucket.set(bucketNode, clk.nextState)
      const explicitDelta = typeof body.deltaMs === 'number' && body.deltaMs > 0 ? Math.round(body.deltaMs) : null
      const effDataPurpose =
        body.dataPurpose === 'internal-record' || isInternalRecordTextLocal(text) || isInternalRecordTextLocal(fullText)
          ? 'internal-record'
          : typeof body.dataPurpose === 'string' && body.dataPurpose.trim()
            ? body.dataPurpose.trim()
            : undefined
      packet = {
        protocolVersion: '1.0.0',
        messageId: typeof body.messageId === 'string' && body.messageId.trim() ? body.messageId.trim() : `tfp-ch-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
        correlationId: typeof body.correlationId === 'string' && body.correlationId.trim() ? body.correlationId.trim() : `corr-ch-${channelId}-${nowTs}`,
        causationId: typeof body.causationId === 'string' ? body.causationId : null,
        ...(typeof body.lineageId === 'string' && body.lineageId.trim() ? { lineageId: body.lineageId.trim() } : {}),
        tier: 'pipeline-pipeline',
        nodeId: bucketNode,
        generation: amadeus.currentGeneration(),
        temporal: {
          observedAt: obsAt,
          deltaMs: explicitDelta !== null ? explicitDelta : clk.deltaMs,
          deltaBaseline: explicitDelta !== null ? 'monotonic' : clk.deltaBaseline,
          monotonicMs: Math.round(monoNow),
          durationMs: 0,
          expiresAt: obsAt + 1_800_000,
        },
        folded: {
          stage: typeof body.stage === 'string' && body.stage.trim() ? body.stage.trim() : 'channel-inbound',
          summary: `${senderPrefix}${text}`.slice(0, 220),
          provenance: 'fact',
          evidenceIds: [handleId],
        },
        ...(effDataPurpose ? { dataPurpose: effDataPurpose } : {}),
        ...(body.salience && typeof body.salience === 'object' ? { salience: body.salience } : {}),
        expandRef: {
          handleId,
          availableRepresentations: ['derived', 'raw'],
          trustDomain,
          byteLength: Buffer.byteLength(fullText, 'utf8'),
        },
      }
      detailText = fullText
    }
    const reqDataPurpose = typeof body.dataPurpose === 'string' && body.dataPurpose.trim() ? body.dataPurpose.trim() : packet?.dataPurpose
    const handleIdForResolver = packet?.expandRef?.handleId || null
    const resolver =
      handleIdForResolver && detailText
        ? async (rep) => ({
            ok: true,
            handleId: handleIdForResolver,
            modality: 'text',
            mimeType: 'text/plain',
            representation: rep,
            text: rep === 'raw' ? detailText : detailText.slice(0, 220),
            bytes: Buffer.byteLength(rep === 'raw' ? detailText : detailText.slice(0, 220), 'utf8'),
            capturedAt: packet?.temporal?.observedAt || nowTs,
          })
        : undefined
    const rawExplicitThreadId = typeof body.threadId === 'string' && body.threadId.trim() ? body.threadId.trim() : ''
    const resolvedThreadRec =
      rawExplicitThreadId && typeof amadeus.threadSubscriptions?.getThread === 'function'
        ? amadeus.threadSubscriptions.getThread(rawExplicitThreadId)
        : null
    const rawThreadKey =
      (resolvedThreadRec?.externalThreadKey) ||
      (typeof body.threadKey === 'string' && body.threadKey.trim()) ||
      (typeof body.externalThreadKey === 'string' && body.externalThreadKey.trim()) ||
      rawExplicitThreadId
    const fastSrcId =
      (resolvedThreadRec?.sourceId) ||
      (typeof body.sourceId === 'string' && body.sourceId.trim()) ||
      (channelId.startsWith('channel:') ? channelId : `channel:${channelId || 'external'}`)
    const isInternalReq =
      reqDataPurpose === 'internal-record' ||
      isInternalRecordTextLocal(packet?.folded?.summary) ||
      isInternalRecordTextLocal(typeof body.text === 'string' ? body.text : '')
    let hasActiveThreadSub = false
    if (rawThreadKey && !isInternalReq && typeof amadeus.threadSubscriptions?.listThreads === 'function') {
      const targetThread =
        resolvedThreadRec ||
        amadeus.threadSubscriptions
          .listThreads()
          .find((t) => t.sourceId === fastSrcId && t.externalThreadKey === rawThreadKey) ||
        null
      if (targetThread && typeof amadeus.threadSubscriptions.listThreadSubscriptions === 'function') {
        hasActiveThreadSub = amadeus.threadSubscriptions.listThreadSubscriptions(targetThread.threadId).some((s) => s.active)
      }
    }
    /* R-5: Validate & admit into GW FIRST (secret/size/generation/internal-record guards) BEFORE any Thread Fast Path dispatch! */
    let ingested = await ingestChannelInPacket(packet, {
      channelId,
      trustDomain,
      ...(reqDataPurpose ? { dataPurpose: reqDataPurpose } : {}),
      ...(resolver ? { resolver } : {}),
      ...(hasActiveThreadSub ? { suppressSpotlightWake: true } : {}),
      nowMs: nowTs,
    })
    let fastPathResult = null
    if (ingested?.ok && !isInternalReq && rawThreadKey && typeof amadeus.dispatchThreadFastPathEvent === 'function') {
      fastPathResult = amadeus.dispatchThreadFastPathEvent({
        ...(resolvedThreadRec ? { threadId: resolvedThreadRec.threadId } : {}),
        sourceId: fastSrcId,
        externalThreadKey: rawThreadKey,
        eventId:
          typeof body.sourceEventId === 'string' && body.sourceEventId.trim()
            ? body.sourceEventId.trim()
            : typeof body.messageId === 'string' && body.messageId.trim()
              ? body.messageId.trim()
              : packet?.messageId || `ev-th-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
        eventType: typeof body.eventType === 'string' && body.eventType.trim() ? body.eventType.trim() : 'message',
        senderId: typeof body.sender === 'string' && body.sender.trim() ? body.sender.trim() : 'external',
        summary: String(packet?.folded?.summary || body.text || body.summary || '').slice(0, 220),
        ...(typeof body.requestedAction === 'string' && body.requestedAction.trim() ? { requestedAction: body.requestedAction.trim() } : {}),
        payload: { channelId, sourceId: fastSrcId, threadKey: rawThreadKey, summary: String(packet?.folded?.summary || body.text || '').slice(0, 220) },
        observedAt: nowTs,
      })
      /* If spotlight wake was deferred for fast-path check but fast-path did NOT match (e.g. needsGwReevaluation), restore spotlight wake! */
      const score = Number(packet?.salience?.score) || 0
      if (hasActiveThreadSub && !fastPathResult.fastPathMatched && !fastPathResult.ingestResult?.duplicate && score >= 0.7) {
        const spoke = await triggerGwSpotlightTalker({
          source: ingested.bucketKey || `channel:${channelId}`,
          title: packet?.folded?.stage || '外部通道信号',
          summary: packet?.folded?.summary || '',
          salience: packet?.salience,
          highPriority: score >= 0.9,
          lineageId: packet?.lineageId || null,
          dataPurpose: reqDataPurpose || 'human-expression',
          correlationId: packet?.correlationId || null,
          causationId: packet?.messageId || null,
          alreadySubmittedPacket: true,
        })
        ingested = { ...ingested, absorbed: false, spoken: spoke }
      }
    }
    /* Phase C1 (3.1): Thin transport edge normalizes legacy /api/channels/in into canonical MessageEnvelope<ExternalObservation>. */
    let normalizedEnvelope = null
    if (typeof amadeus.normalizeLegacyChannelInToEnvelope === 'function' && reqDataPurpose !== 'internal-record') {
      try {
        normalizedEnvelope = amadeus.normalizeLegacyChannelInToEnvelope({
          channelId,
          sourceId: typeof body.sourceId === 'string' && body.sourceId.trim() ? body.sourceId.trim() : `channel:${channelId}`,
          sourceEventId: typeof body.sourceEventId === 'string' && body.sourceEventId.trim() ? body.sourceEventId.trim() : packet?.messageId,
          text: typeof body.text === 'string' ? body.text : packet?.folded?.summary,
          sender: typeof body.sender === 'string' ? body.sender : undefined,
          actorRef: typeof body.actorRef === 'string' ? body.actorRef : undefined,
          targetRef: typeof body.targetRef === 'string' ? body.targetRef : undefined,
          correlationId: packet?.correlationId,
          nowMs: nowTs,
        })
      } catch {
        normalizedEnvelope = null
      }
    }
    return {
      ...ingested,
      ...(normalizedEnvelope ? { normalizedEnvelope } : {}),
      fastPathMatched: Boolean(fastPathResult?.fastPathMatched),
      ...(fastPathResult?.routedWorkerIds ? { routedWorkerIds: fastPathResult.routedWorkerIds } : {}),
      httpStatus: ingested?.ok ? 200 : 422,
      handleId: handleIdForResolver,
      frameRevision: amadeus.workspace.snapshot().frameRevision,
    }
  }

  const runDecoupledForegroundTalkerStep = async ({
    userText,
    utteranceId,
    correlationId,
    generation,
    pickedFrames = [],
    sourceClientId,
    sourceRole,
    mergedLlmCfg,
    availableDshModels,
    preferredModel,
    signal,
    streamRes,
    onDelta,
    onClause,
    initialEmotion,
    initialL2d,
  }) => {
    const nowTs = Date.now()
    const monoNow = readMonotonicMs()
    const clk = computeMonotonicDelta(lastUserClock, nowTs, monoNow)
    lastUserClock = clk.nextState
    const userPacketMsgId = `tfp-user-${utteranceId}`
    if (typeof amadeus.submitTemporalPacket === 'function') {
      amadeus.submitTemporalPacket(
        {
          protocolVersion: '1.0.0',
          messageId: userPacketMsgId,
          correlationId,
          causationId: null,
          tier: 'component-gw',
          nodeId: 'user-input-channel',
          generation,
          temporal: { observedAt: nowTs, deltaMs: clk.deltaMs, deltaBaseline: clk.deltaBaseline, monotonicMs: Math.round(monoNow), durationMs: 0, expiresAt: nowTs + 600_000 },
          folded: { stage: 'user-utterance', summary: userText.slice(0, 220), provenance: 'user', evidenceIds: [utteranceId] },
          dataPurpose: 'human-expression',
        },
        { nowMs: nowTs, bucketKey: 'user' },
      )
    }
    const gwContext =
      typeof amadeus.queryAndExpandWorkspaceContext === 'function'
        ? await withFastTimeout(
            amadeus.queryAndExpandWorkspaceContext({
              query: userText,
              callerTrustDomain: 'local-foreground',
              maxBytes: 4096,
              allowExpand: true,
              nowMs: nowTs,
            }),
            30,
            null,
          )
        : null
    const asyncRouterDispatched = dispatchAsyncRouterForUserTurn({ userText, correlationId, generation, pickedFrames })
    const hasStrongGwEvidence = Boolean(
      gwContext &&
        ((Array.isArray(gwContext.expandedDetails) && gwContext.expandedDetails.length > 0) ||
          (Array.isArray(gwContext.matchedPackets) && gwContext.matchedPackets.some((p) => p.bucketKey !== 'user' && Number(p.score) >= 22))),
    )
    let plannedSpeechIntent = null
    if (typeof amadeus.planForegroundSpeechIntent === 'function') {
      const planRes = amadeus.planForegroundSpeechIntent({
        userText,
        audience: 'local-foreground-user',
        correlationId,
        causationId: userPacketMsgId,
        hasPendingBackgroundDispatch: Boolean(asyncRouterDispatched && !hasStrongGwEvidence),
        gwContext,
        nowMs: nowTs,
      })
      if (planRes?.ok) plannedSpeechIntent = planRes.value
    }
    const talkerRes = await unifiedTalker.speakTurn({
      trigger: 'user-input',
      userText,
      utteranceId,
      generation,
      sourceClientId,
      sourceRole,
      mergedLlmCfg,
      availableDshModels,
      preferredModel,
      signal,
      streamRes,
      onDelta,
      onClause,
      initialEmotion,
      initialL2d,
      speechIntent: plannedSpeechIntent,
      correlationId,
      causationId: userPacketMsgId,
      preloadedGwContext: gwContext,
      hasPreloadedGwContext: true,
      preAssemblyStartMono: monoNow,
    })
    return { talkerRes, asyncRouterDispatched, plannedSpeechIntent }
  }

  return {
    isDecoupledTalkerActive,
    dispatchAsyncRouterForUserTurn,
    triggerGwSpotlightTalker,
    ingestChannelInPacket,
    ingestHttpChannelInBody,
    runDecoupledForegroundTalkerStep,
  }
}
