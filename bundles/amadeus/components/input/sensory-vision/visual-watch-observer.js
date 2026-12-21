/* @local/amadeus/components/input/sensory-vision/visual-watch-observer.js
 * MOSS-VL-Realtime inspired visual observation & edge-triggered watch observer:
 * - Single in-flight per stream, drop-old-keep-latest (R-4: never queues stale video frames).
 * - `<|silence|>` active-silence protocol: quiet frames produce zero chat/speech interruption.
 * - Rising-edge watch triggering (false -> true speaks immediately; sustained hold does NOT spam; release resets edge).
 * - Adaptive dual-quality routing: fast (~512px) patrol by default, automatic one-shot escalation to HD (~1280px)
 *   when watch/user demands fine text/code OR VLM signals needHighRes / `<|need_high_res|>`, then auto-fallback to fast.
 * - Writes every meaningful visual state change into `visualNode.recordVisualEpisode` for timestamped temporal recall. */

const FINE_DETAIL_RE =
  /文字|小字|代码|报错|错误|日志|终端|纸|书|文档|表格|数字|公式|屏幕|清晰|细看|放大|read|text|code|error|log|zoom|detail/i

function formatClockLabel(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now())
  const pad = (v) => String(v).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function buildVisualWatchPrompt({
  stream = 'camera',
  absTime = Date.now(),
  deltaT = 0,
  prevSummary = '',
  activeWatches = [],
  quality = 'fast',
  escalatedFromFast = false,
} = {}) {
  const targetLabel = stream === 'screen' ? '用户当前电脑屏幕截图' : '用户实时摄像头画面'
  const clock = formatClockLabel(absTime)
  const watchLines =
    Array.isArray(activeWatches) && activeWatches.length > 0
      ? activeWatches.map((w) => `- watchId="${w.watchId}" | 视觉关注条件="${w.condition}"`).join('\n')
      : '（当前无专项视觉关注条件，仅需客观记录有显著变化的画面/动作或紧急异常）'

  return [
    `你是 Amadeus 的 MOSS-VL 式实时视觉皮层感知器，正在客观观察【${targetLabel}】。`,
    `职责边界：你只负责客观视觉感知与证据提取，绝不替大脑编造台词或决定发言。`,
    `绝对时间：${clock}（距离上次视觉观察 deltaT=${Math.round(deltaT)}ms；当前画质路线=${quality}${escalatedFromFast ? '，已为你升级高清帧复看' : ''}）。`,
    `上一帧视觉状态摘要：${prevSummary || '（尚无上一帧状态）'}`,
    `当前活跃注意偏置（Attention Biases）：`,
    watchLines,
    ``,
    `请严格只输出一段合法 JSON（不要 Markdown 代码块，不要额外解释），格式如下：`,
    `{`,
    `  "silence": true 或 false,`,
    `  "needHighRes": true 或 false,`,
    `  "salience": "none" 或 "notable" 或 "urgent",`,
    `  "stateSummary": "30字以内客观描述当前画面/手势/文字/动作变化（如无显著变化简写现状）",`,
    `  "matchedWatches": [`,
    `    { "watchId": "...", "matched": true 或 false, "evidence": "画面中支持该判断的简短客观视觉证据" }`,
    `  ]`,
    `}`,
    `规则：`,
    `1. 只有画面清晰满足某条 watchId 条件时才将 matched 设为 true 并填写客观 evidence；未满足必须为 false，严禁误判！`,
    `2. silence=true 仅表示“此刻不需要打断主脑开口”，绝不代表跳过观察或丢弃记忆！无论 silence 为 true 还是 false，都必须输出上述完整 JSON 并填写 25~30 字以内客观 stateSummary（严禁直接输出裸 <|silence|> 丢弃摘要）。`,
    `3. 若所有注意偏置均未命中且无紧急异常（如严重报错弹窗/编译错误/失败警报），将 silence 设为 true、salience 设为 "none"，仍如实填写 stateSummary 供视觉时间线记忆更新。`,
    `4. 若当前是 fast 路线且画面中的小字/代码/纸张文字太模糊无法确认细节，设 needHighRes=true，系统会自动用高清原图再让你细看一次。`,
    `5. 若画面推翻了上一帧状态（例如用户放下了手或切走了页面），必须在 stateSummary 中如实更新。`,
  ].join('\n')
}

const URGENT_PLAIN_TEXT_RE =
  /TS\d{3,5}|(?<!无|没有|未见|未发现)(?:编译报错|报错弹窗|异常弹窗|错误弹窗|严重报错)|fatal|unhandled exception|crash|error:/i

function normalizeSalience(raw) {
  const v = String(raw || '').trim().toLowerCase()
  if (v === 'urgent' || v === 'notable' || v === 'none') return v
  return 'none'
}

export function parseVisualWatchVlmOutput(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rawText = typeof raw.rawText === 'string' ? raw.rawText : ''
    const hasSilenceToken = /<\|silence\|>/i.test(rawText)
    const hasNeedHighToken = /<\|need_high_res\|>/i.test(rawText)
    return {
      ok: raw.ok !== false,
      parsedJson: true,
      rawText,
      silence: typeof raw.silence === 'boolean' ? raw.silence : hasSilenceToken,
      needHighRes: Boolean(raw.needHighRes || hasNeedHighToken),
      salience: normalizeSalience(raw.salience),
      stateSummary: String(raw.stateSummary || '').trim(),
      matchedWatches: Array.isArray(raw.matchedWatches) ? raw.matchedWatches : [],
    }
  }
  const text = String(raw || '').trim()
  if (!text) {
    return { ok: false, parsedJson: false, rawText: '', silence: true, needHighRes: false, salience: 'none', stateSummary: '', matchedWatches: [] }
  }
  const hasSilenceToken = /<\|silence\|>/i.test(text)
  const hasNeedHighToken = /<\|need_high_res\|>/i.test(text)
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const jsonStart = cleaned.indexOf('{')
  const jsonEnd = cleaned.lastIndexOf('}')
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1))
      return {
        ok: true,
        parsedJson: true,
        rawText: text,
        silence: typeof parsed.silence === 'boolean' ? parsed.silence : hasSilenceToken,
        needHighRes: Boolean(parsed.needHighRes || hasNeedHighToken),
        salience: normalizeSalience(parsed.salience),
        stateSummary: String(parsed.stateSummary || '').trim(),
        matchedWatches: Array.isArray(parsed.matchedWatches) ? parsed.matchedWatches : [],
      }
    } catch {
      /* fallback to plain text */
    }
  }
  const summaryPlain = hasSilenceToken ? '' : text.slice(0, 240)
  const plainUrgent = !hasSilenceToken && URGENT_PLAIN_TEXT_RE.test(summaryPlain)
  return {
    ok: true,
    parsedJson: false,
    rawText: text,
    silence: hasSilenceToken || !plainUrgent,
    needHighRes: hasNeedHighToken,
    salience: plainUrgent ? 'urgent' : 'none',
    stateSummary: summaryPlain,
    matchedWatches: [],
  }
}

export function createVisualWatchObserver({
  visualNode,
  invokeVlm,
  amadeus = null,
  reflexDegraded = null,
  getGeneration = null,
  onPerceptionEvent = null,
  onWatchTriggered = null,
  onStateUpdated = null,
  motionThreshold = 0.06,
  idleMotionThreshold = 0.14,
  staticPatrolIntervalMs = 2000,
  idlePatrolIntervalMs = 8000,
} = {}) {
  const getReflexRuntime = () => reflexDegraded || amadeus?.reflexDegraded || null
  const makeStreamState = () => ({
    inFlight: false,
    pendingLatest: null,
    lastEvaluatedAt: 0,
    lastAbsTime: 0,
    lastStateSummary: '',
    lastUrgentKey: '',
    watchMatchState: new Map(),
    droppedCount: 0,
    evalCount: 0,
    highResEscalationCount: 0,
  })

  const streamStates = {
    camera: makeStreamState(),
    screen: makeStreamState(),
  }

  let disposed = false

  const pickInitialQuality = (activeWatches, frame) => {
    if (frame && frame.forceHighRes === true) return 'high'
    const mode = typeof visualNode?.getQualityMode === 'function' ? visualNode.getQualityMode() : 'auto'
    if (mode === 'high') return 'high'
    if (mode === 'fast') return 'fast'
    if (
      Array.isArray(activeWatches) &&
      activeWatches.some((w) => w.qualityHint === 'high' || FINE_DETAIL_RE.test(w.condition || ''))
    ) {
      return 'high'
    }
    return 'fast'
  }

  const runEvaluation = async (bucketKey, frame, meta) => {
    const st = streamStates[bucketKey]
    if (disposed || typeof invokeVlm !== 'function') {
      return { ok: false, skipped: true }
    }
    st.inFlight = true
    try {
      const absTime = Number.isFinite(frame.observedAt) ? frame.observedAt : Date.now()
      const deltaT = st.lastAbsTime > 0 ? Math.max(0, absTime - st.lastAbsTime) : 0
      const activeWatches =
        typeof visualNode?.listActiveWatches === 'function' ? visualNode.listActiveWatches(bucketKey) : []

      let qualityUsed = pickInitialQuality(activeWatches, frame)
      const fetchFrame = (q) => {
        if (typeof visualNode?.getLatestPrivateFrame === 'function') {
          const priv = visualNode.getLatestPrivateFrame(bucketKey, { quality: q, roi: frame.roi || null })
          if (priv && priv.ok && priv.imageDataUrl) return priv.imageDataUrl
        }
        return q === 'high'
          ? frame.rawImageBase64 || frame.fastImageBase64 || ''
          : frame.fastImageBase64 || frame.rawImageBase64 || ''
      }

      const initialImage = fetchFrame(qualityUsed)
      if (!initialImage) {
        return { ok: false, skipped: true, reason: 'no_image' }
      }

      const callOne = async (q, imgUrl, escalatedFromFast = false) => {
        const prompt = buildVisualWatchPrompt({
          stream: bucketKey,
          absTime,
          deltaT,
          prevSummary: st.lastStateSummary,
          activeWatches,
          quality: q,
          escalatedFromFast,
        })
        const raw = await invokeVlm({
          stream: bucketKey,
          quality: q,
          imageDataUrl: imgUrl,
          prompt,
          absTime,
          deltaT,
          timeLabel: formatClockLabel(absTime),
          prevSummary: st.lastStateSummary,
          activeWatches,
          escalatedFromFast,
        })
        const parseInput = raw && typeof raw === 'object' && typeof raw.text === 'string' ? raw.text : raw
        const p = parseVisualWatchVlmOutput(parseInput)
        return {
          ...p,
          confidence: raw && typeof raw === 'object' && typeof raw.confidence === 'number' ? raw.confidence : 0.85,
          visionModelUsed: raw && typeof raw === 'object' && typeof raw.visionModelUsed === 'string' ? raw.visionModelUsed : 'visual-watch-vlm',
        }
      }

      let parsed = await callOne(qualityUsed, initialImage, false)
      st.evalCount += 1

      /* Adaptive dual-quality auto-escalation: fast patrol detects blur/fine text -> auto re-inspect ONCE with HD frame! */
      if (qualityUsed === 'fast' && parsed.needHighRes) {
        const hdImage = fetchFrame('high')
        if (hdImage && hdImage !== initialImage) {
          qualityUsed = 'high'
          st.highResEscalationCount += 1
          parsed = await callOne('high', hdImage, true)
          st.evalCount += 1
        }
      }

      st.lastAbsTime = absTime
      st.lastEvaluatedAt = absTime

      const matchedMap = new Map()
      for (const m of parsed.matchedWatches) {
        if (!m || typeof m !== 'object') continue
        const wid = String(m.watchId || '').trim()
        if (!wid) continue
        matchedMap.set(wid, {
          matched: Boolean(m.matched),
          evidence: String(m.evidence || m.reason || '').trim(),
          spokenReply: String(m.spokenReply || '').trim(),
        })
      }

      const triggeredEvents = []
      const risingAttentions = []
      const matchedWatchIds = []
      const activeIds = new Set(activeWatches.map((w) => w.watchId))
      for (const existingId of [...st.watchMatchState.keys()]) {
        if (!activeIds.has(existingId)) st.watchMatchState.delete(existingId)
      }

      for (const w of activeWatches) {
        const m = matchedMap.get(w.watchId)
        const nowMatched = Boolean(m && m.matched)
        const wasMatched = Boolean(st.watchMatchState.get(w.watchId))
        st.watchMatchState.set(w.watchId, nowMatched)
        if (nowMatched) matchedWatchIds.push(w.watchId)

        /* Rising edge (false -> true): emit ONLY pure visual evidence (zero business task or spoken script). */
        if (!wasMatched && nowMatched) {
          const evidence = (m && m.evidence) || parsed.stateSummary || w.condition
          risingAttentions.push({
            watchId: w.watchId,
            condition: w.condition,
            evidence,
          })
          const ev = {
            watchId: w.watchId,
            stream: bucketKey,
            condition: w.condition,
            evidence,
            spokenReply: (m && m.spokenReply) || '好。',
            stateSummary: parsed.stateSummary || w.condition,
            absTime,
            observedAt: absTime,
            deltaT,
            deltaMs: deltaT,
            qualityUsed,
            edge: 'rising',
          }
          triggeredEvents.push(ev)
          if (typeof onWatchTriggered === 'function') {
            try {
              await onWatchTriggered(ev)
            } catch {
              /* isolate callback */
            }
          }
        }
      }

      /* Layer 1 -> Layer 2 pure objective PerceptionEvent (ZERO business task, ZERO spokenReply template).
       * Emit for active watch rising edge OR unprompted urgent/notable non-silent scene change;
       * studio-bridge's proactiveRestraint/cooldown/DND mechanical budget decides whether to wake the router. */
      let perceptionEvent = null
      const isUnpromptedSalient =
        activeWatches.length === 0 &&
        (parsed.salience === 'urgent' || parsed.salience === 'notable') &&
        !parsed.silence &&
        Boolean(parsed.stateSummary) &&
        parsed.stateSummary !== st.lastUrgentKey
      if (risingAttentions.length > 0 || isUnpromptedSalient) {
        if (isUnpromptedSalient) st.lastUrgentKey = parsed.stateSummary
        const matchedWatchIds = risingAttentions.map((a) => a.watchId)
        const stateDigest =
          matchedWatchIds.length > 0
            ? `att:${matchedWatchIds.slice().sort().join(',')}`
            : `${parsed.salience === 'urgent' ? 'urgent' : 'notable'}:${bucketKey}:${String(parsed.stateSummary || '').slice(0, 48)}`
        const obsText = parsed.stateSummary || risingAttentions.map((a) => a.evidence || a.condition).join('；')
        const eventId = `perc-${bucketKey}-${absTime}-${st.evalCount}`
        const sourceNodeId = visualNode?.nodeId || 'node.visual.streams'
        const temporalPacket = Object.freeze({
          protocolVersion: '1.0.0',
          messageId: `tfp-${eventId}`,
          correlationId: `corr-${sourceNodeId}-${bucketKey}`,
          causationId: null,
          tier: 'component-gw',
          nodeId: sourceNodeId,
          instanceId: `${sourceNodeId}:${bucketKey}`,
          generation:
            typeof getGeneration === 'function'
              ? Math.max(1, Number(getGeneration()) || 1)
              : 1,
          temporal: Object.freeze({
            observedAt: absTime,
            deltaMs: deltaT,
            durationMs: 0,
            expiresAt: absTime + 1_200_000,
          }),
          salience: Object.freeze({
            mode: matchedWatchIds.length > 0 ? 'prompted-target' : 'unprompted-anomaly',
            score: matchedWatchIds.length > 0 || parsed.salience === 'urgent' ? 0.92 : 0.72,
          }),
          folded: Object.freeze({
            stage: matchedWatchIds.length > 0 ? 'watch-rising' : 'salient-change',
            summary: String(obsText || '视觉显著变化').slice(0, 220),
            provenance: 'inference',
            evidenceIds: Object.freeze([eventId, ...matchedWatchIds].slice(0, 8)),
          }),
          expandRef: Object.freeze({
            handleId: `latest:${bucketKey}`,
            inspectCursor: `${bucketKey}:${st.evalCount}`,
            availableRepresentations: Object.freeze(['raw', 'compressed', 'derived']),
            trustDomain: 'local-trusted',
          }),
        })
        perceptionEvent = {
          eventId,
          sourceNodeId,
          modality: 'vision',
          stream: bucketKey,
          observedAt: absTime,
          deltaMs: deltaT,
          stateDigest,
          observation: obsText,
          salience: parsed.salience !== 'none' ? parsed.salience : 'notable',
          matchedWatchIds,
          matchedWatches: risingAttentions,
          matchedAttentions: risingAttentions,
          evidence: risingAttentions.map((a) => a.evidence).filter(Boolean).join('；'),
          qualityUsed,
          temporalPacket,
        }
        if (typeof onPerceptionEvent === 'function') {
          /* Phase R-1 (R-4 non-blocking): fire asynchronously so VLM releases st.inFlight immediately to consume pendingLatest! */
          void Promise.resolve()
            .then(() => onPerceptionEvent(perceptionEvent))
            .catch((cbErr) => {
              console.warn('[Amadeus][visual-watch] onPerceptionEvent error:', cbErr instanceof Error ? cbErr.message : String(cbErr))
            })
        }
      } else if (activeWatches.length === 0 && parsed.salience !== 'urgent') {
        st.lastUrgentKey = ''
      }

      if (parsed.stateSummary) {
        st.lastStateSummary = parsed.stateSummary
        if (typeof visualNode?.recordVisualEpisode === 'function') {
          visualNode.recordVisualEpisode({
            stream: bucketKey,
            summary: parsed.stateSummary,
            observedAt: absTime,
            matchedWatchIds,
            qualityUsed,
            kind: triggeredEvents.length > 0 ? 'watch-trigger' : parsed.silence ? 'silent-state' : 'state-update',
          })
        }
      }

      const result = {
        ok: parsed.ok,
        parsedJson: Boolean(parsed.parsedJson),
        stream: bucketKey,
        evaluated: true,
        silence: parsed.silence && triggeredEvents.length === 0,
        salience: parsed.salience || (triggeredEvents.length > 0 ? 'notable' : 'none'),
        qualityUsed,
        stateSummary: parsed.stateSummary,
        matchedWatchIds,
        confidence: parsed.confidence ?? 0.85,
        visionModelUsed: parsed.visionModelUsed || 'visual-watch-vlm',
        triggeredEvents,
        perceptionEvent,
        absTime,
        deltaT,
        changeScore: meta ? meta.changeScore : 0,
      }
      if (typeof onStateUpdated === 'function') {
        try {
          onStateUpdated(result)
        } catch {
          /* isolate callback */
        }
      }
      return result
    } finally {
      st.inFlight = false
      const pending = st.pendingLatest
      st.pendingLatest = null
      if (pending && !disposed) {
        /* R-4 drop-old-keep-latest: drain the single newest frame captured while VLM was busy */
        void runEvaluation(bucketKey, pending.frame, pending.meta)
      }
    }
  }

  const observeFrame = async (streamOrFrame = {}, maybeFrame = null) => {
    if (disposed) return { ok: false, evaluated: false, reason: 'disposed' }
    const frame =
      typeof streamOrFrame === 'string'
        ? { ...(maybeFrame && typeof maybeFrame === 'object' ? maybeFrame : {}), stream: streamOrFrame }
        : streamOrFrame && typeof streamOrFrame === 'object'
          ? streamOrFrame
          : {}
    const bucketKey = frame.stream === 'screen' ? 'screen' : 'camera'
    const st = streamStates[bucketKey]
    const ts = Number.isFinite(frame.observedAt) ? frame.observedAt : Date.now()

    /* W-3.4 (G8): Synchronous local-reflex executes BEFORE slow VLM or GW deliberation (records real p50/p95)! */
    const reflexRt = getReflexRuntime()
    let localReflexRes = null
    if (reflexRt && typeof reflexRt.triggerLocalReflex === 'function') {
      try {
        localReflexRes = reflexRt.triggerLocalReflex({
          reflexId: `vis-reflex-${bucketKey}-${ts}-${st.evalCount}`,
          capability: 'local-observe',
          triggerKind: `visual-frame:${bucketKey}`,
          recordEvidence: true,
          handler: () => ({ stream: bucketKey, observedAt: ts, motionScore: Number(frame.motionScore ?? 0) }),
        })
      } catch {
        localReflexRes = null
      }
    }

    /* Always push frame into private dual-quality buffer + compute true 8x6 block motion diff first */
    const meta =
      typeof visualNode?.pushFrame === 'function'
        ? visualNode.pushFrame({
            ...frame,
            stream: bucketKey,
            observedAt: ts,
          })
        : { changeScore: typeof frame.motionScore === 'number' ? frame.motionScore : 1, maxBlockDiff: typeof frame.motionScore === 'number' ? frame.motionScore : 1 }

    /* When GW is disconnected, preserve ONLY declared local observation & bounded evidence; do NOT trigger slow proactive wake! */
    const gwDisconnected =
      (reflexRt && typeof reflexRt.isGwConnected === 'function' && !reflexRt.isGwConnected()) ||
      Boolean(typeof amadeus?.getCircuitBreakerState === 'function' && amadeus.getCircuitBreakerState()?.gwUnavailable)
    if (gwDisconnected) {
      return {
        ok: true,
        evaluated: false,
        degradedLocalOnly: true,
        stream: bucketKey,
        localReflexOk: Boolean(localReflexRes?.ok),
        changeScore: typeof meta?.maxBlockDiff === 'number' ? meta.maxBlockDiff : Number(meta?.changeScore || 0),
      }
    }

    const activeWatches =
      typeof visualNode?.listActiveWatches === 'function' ? visualNode.listActiveWatches(bucketKey) : []
    const hasWatches = activeWatches.length > 0
    const curMotionGate =
      typeof visualNode?.getMotionThreshold === 'function' ? visualNode.getMotionThreshold() : motionThreshold
    const curPatrolMs =
      typeof visualNode?.getStaticPatrolIntervalMs === 'function'
        ? visualNode.getStaticPatrolIntervalMs()
        : staticPatrolIntervalMs
    const curIdlePatrolMs =
      typeof visualNode?.getIdlePatrolIntervalMs === 'function'
        ? visualNode.getIdlePatrolIntervalMs()
        : idlePatrolIntervalMs
    const curIdleMotionGate =
      typeof visualNode?.getMotionThreshold === 'function'
        ? Math.max(curMotionGate, Math.min(idleMotionThreshold, curMotionGate * 2))
        : idleMotionThreshold
    const elapsed = st.lastEvaluatedAt > 0 ? Math.max(0, ts - st.lastEvaluatedAt) : Infinity
    const diffScore = typeof meta?.maxBlockDiff === 'number' ? meta.maxBlockDiff : Number(meta?.changeScore || 0)

    const shouldEvaluate =
      frame.forceEvaluate === true ||
      (hasWatches
        ? diffScore >= curMotionGate || elapsed >= curPatrolMs
        : diffScore >= curIdleMotionGate || elapsed >= curIdlePatrolMs)

    if (!shouldEvaluate) {
      return { ok: true, evaluated: false, silence: true, changeScore: diffScore, hasWatches }
    }

    if (st.inFlight) {
      /* R-4: single in-flight, drop-old-keep-latest! */
      if (st.pendingLatest) st.droppedCount += 1
      st.pendingLatest = { frame: { ...frame, stream: bucketKey, observedAt: ts }, meta }
      return { ok: true, evaluated: false, queuedAsLatest: true, changeScore: diffScore }
    }

    return runEvaluation(bucketKey, { ...frame, stream: bucketKey, observedAt: ts }, meta)
  }

  const getDiagnostics = () => ({
    camera: {
      inFlight: streamStates.camera.inFlight,
      evalCount: streamStates.camera.evalCount,
      droppedCount: streamStates.camera.droppedCount,
      highResEscalationCount: streamStates.camera.highResEscalationCount,
      lastStateSummary: streamStates.camera.lastStateSummary,
    },
    screen: {
      inFlight: streamStates.screen.inFlight,
      evalCount: streamStates.screen.evalCount,
      droppedCount: streamStates.screen.droppedCount,
      highResEscalationCount: streamStates.screen.highResEscalationCount,
      lastStateSummary: streamStates.screen.lastStateSummary,
    },
  })

  const clearWatchState = (watchId = null) => {
    for (const bucket of [streamStates.camera, streamStates.screen]) {
      if (watchId) bucket.watchMatchState.delete(String(watchId))
      else bucket.watchMatchState.clear()
    }
  }

  const dispose = () => {
    disposed = true
    streamStates.camera.pendingLatest = null
    streamStates.screen.pendingLatest = null
    streamStates.camera.watchMatchState.clear()
    streamStates.screen.watchMatchState.clear()
  }

  return {
    observeFrame,
    clearWatchState,
    getDiagnostics,
    dispose,
  }
}

/* Phase A-1.2a: Thalamus Legal-Boundary Perception Wakeup Gate.
 * Routes objective PerceptionEvents to the single Cognitive Main Brain (onWakeCognition),
 * NEVER directly to Speaker/TTS:
 * - Stable stateDigest dedup while queued
 * - Foreground-busy bounded deferral + deterministic drain on turn/playback idle (zero black-hole drops)
 * - Serialized single-in-flight cognitive lock (prevents concurrent main-brain races)
 * - Revocation immediately purges pending wakeups & edge state (zero residual ignition). */
export function createPerceptionWakeupGate({
  isBusy,
  getBusyReasons,
  isAttentionActive,
  isWatchActive,
  onWakeCognition,
  publishFact,
  emitSpeech,
  onClearWatchState,
  ttlMs = 30_000,
  pollMs = 250,
  maxItems = 8,
} = {}) {
  const queue = []
  let timer = null
  let draining = false
  const checkActive = typeof isAttentionActive === 'function' ? isAttentionActive : isWatchActive
  const wakeFn = typeof onWakeCognition === 'function' ? onWakeCognition : emitSpeech
  const busyReasonLabel = () => {
    const reasons = typeof getBusyReasons === 'function' ? getBusyReasons() : []
    const list = Array.isArray(reasons) ? [...reasons] : []
    if (draining && !list.includes('gate-draining')) list.push('gate-draining')
    return list.length > 0 ? list.join(',') : 'unknown-busy'
  }

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const isEventStillValid = (it, nowMs) => {
    if (!it || nowMs > it.expiresAt) return false
    const watchIds = Array.isArray(it.watchIds) ? it.watchIds : []
    if (watchIds.length > 0 && typeof checkActive === 'function') {
      return watchIds.some((wid) => checkActive(wid))
    }
    return true
  }

  const prune = (nowMs = Date.now()) => {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (!isEventStillValid(queue[i], nowMs)) queue.splice(i, 1)
    }
  }

  const drain = async () => {
    clearTimer()
    prune(Date.now())
    if (queue.length === 0) return
    if (draining || (typeof isBusy === 'function' && isBusy())) {
      console.info('[Amadeus][perception-gate] deferred drain (busy:', busyReasonLabel(), '), queued=', queue.length)
      if (timer === null) timer = setTimeout(() => void drain(), pollMs)
      return
    }
    draining = true
    try {
      while (queue.length > 0 && !(typeof isBusy === 'function' && isBusy())) {
        const it = queue.shift()
        if (!isEventStillValid(it, Date.now())) continue
        console.info('[Amadeus][perception-gate] releasing deferred event:', it.stableKey)
        if (typeof wakeFn === 'function') {
          try {
            await wakeFn(it.event)
          } catch (wakeErr) {
            console.warn('[Amadeus][perception-gate] wakeFn error:', wakeErr instanceof Error ? wakeErr.message : String(wakeErr))
          }
        }
      }
    } finally {
      draining = false
      if (queue.length > 0 && timer === null) {
        timer = setTimeout(() => void drain(), pollMs)
      }
    }
  }

  const enqueue = async (perceptionEvent) => {
    if (!perceptionEvent || typeof perceptionEvent !== 'object') return { woke: false, deferred: false }
    const stableKey = String(perceptionEvent.stateDigest || perceptionEvent.stableKey || perceptionEvent.eventId || Date.now())
    const watchIds = Array.isArray(perceptionEvent.matchedWatchIds)
      ? perceptionEvent.matchedWatchIds.map((id) => String(id || '').trim()).filter(Boolean)
      : Array.isArray(perceptionEvent.matchedAttentions)
        ? perceptionEvent.matchedAttentions.map((a) => String(a?.watchId || '').trim()).filter(Boolean)
        : perceptionEvent.watchId
          ? [String(perceptionEvent.watchId)]
          : []
    const payloadObj = perceptionEvent.payload && !perceptionEvent.modality ? perceptionEvent.payload : perceptionEvent
    if (typeof publishFact === 'function') {
      try { publishFact(perceptionEvent) } catch {}
    }
    if (!draining && !(typeof isBusy === 'function' && isBusy())) {
      console.info('[Amadeus][perception-gate] immediate wakeup:', stableKey)
      draining = true
      let outcome = null
      try {
        if (typeof wakeFn === 'function') outcome = await wakeFn(payloadObj)
      } catch (wakeErr) {
        console.warn('[Amadeus][perception-gate] immediate wakeFn error:', wakeErr instanceof Error ? wakeErr.message : String(wakeErr))
      } finally {
        draining = false
      }
      if (queue.length > 0) void drain()
      return { woke: true, deferred: false, outcome }
    }
    console.info('[Amadeus][perception-gate] queued (busy:', busyReasonLabel(), '):', stableKey, 'watchIds=', watchIds.join(','))
    const rec = { stableKey, watchIds, event: payloadObj, expiresAt: Date.now() + ttlMs }
    const idx = queue.findIndex((q) => q.stableKey === stableKey)
    if (idx >= 0) queue[idx] = rec
    else {
      queue.push(rec)
      while (queue.length > maxItems) queue.shift()
    }
    if (timer === null) timer = setTimeout(() => void drain(), pollMs)
    return { woke: false, deferred: true }
  }

  const purge = (watchId = '') => {
    const cleanId = String(watchId || '').trim()
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (!cleanId) {
        queue.splice(i, 1)
      } else if (Array.isArray(queue[i].watchIds) && queue[i].watchIds.includes(cleanId)) {
        queue[i].watchIds = queue[i].watchIds.filter((id) => id !== cleanId)
        if (queue[i].watchIds.length === 0) queue.splice(i, 1)
      }
    }
    if (queue.length === 0) clearTimer()
    if (typeof onClearWatchState === 'function') onClearWatchState(cleanId || null)
  }

  const dispose = () => {
    clearTimer()
    queue.length = 0
  }

  return { enqueue, enqueueOrEmit: enqueue, drain, purge, dispose, size: () => queue.length }
}

export const createVisualProactiveGate = createPerceptionWakeupGate
