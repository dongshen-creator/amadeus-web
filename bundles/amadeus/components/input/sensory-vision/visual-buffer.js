/* @local/amadeus/components/input/sensory-vision/visual-buffer.js
 * Single-source-of-truth MOSS-VL visual perception node (M2-G1 + M2-G3 Reinforcement):
 * - True local 8x6 grayscale block motion diff (computeBlockMotionDiff) so small single-hand/thumb gestures trigger reliably.
 * - Adaptive dual-quality private frame storage (HD ~1280px original + fast ~512px patrol) with strict R-6 isolation
 *   (raw image bytes NEVER enter Global Workspace or inspect() output).
 * - Session-level Visual Episodic Memory (timestamped Visual Timeline + DSH-aligned rolling compaction) for temporal recall.
 * - K7 modulatePolicy watch conditions (addWatch / removeWatch / defaultQuality / motionThreshold) with R-1 receipts. */

const FINE_DETAIL_CONDITION_RE =
  /文字|小字|代码|报错|错误|日志|终端|纸|书|文档|表格|数字|公式|屏幕|清晰|细看|放大|read|text|code|error|log|zoom|detail/i

export function sampleBytesSignature(rawStr, samples = 128) {
  if (typeof rawStr !== 'string' || rawStr.length === 0) return null
  const commaIdx = rawStr.indexOf(',')
  const body = commaIdx >= 0 ? rawStr.slice(commaIdx + 1) : rawStr
  const len = body.length
  if (len === 0) return null
  const out = new Uint8Array(samples)
  for (let i = 0; i < samples; i += 1) {
    const pos = Math.floor((i * len) / samples)
    out[i] = body.charCodeAt(pos) & 0xff
  }
  return { len, sig: out }
}

export function computeVisualChangeScore(prevSample, currSample) {
  if (!currSample) return 0
  if (!prevSample) return 1
  const lenDiff = Math.abs(prevSample.len - currSample.len) / Math.max(1, Math.max(prevSample.len, currSample.len))
  let diffSum = 0
  const n = Math.min(prevSample.sig.length, currSample.sig.length)
  for (let i = 0; i < n; i += 1) {
    diffSum += Math.abs(prevSample.sig[i] - currSample.sig[i]) / 255
  }
  const byteDiff = n > 0 ? diffSum / n : 0
  return Number(Math.min(1, byteDiff * 1.6 + lenDiff * 0.8).toFixed(3))
}

/**
 * Computes local block-wise grayscale motion difference across an 8x6 (48-cell) block grid.
 * Even a single small-area hand/thumb movement shifts 1+ local blocks cleanly above threshold,
 * unlike global averages or raw Base64 byte sampling.
 */
export function computeBlockMotionDiff(prevGrid, currGrid, blockDiffThreshold = 0.06) {
  if (!Array.isArray(currGrid) || currGrid.length === 0) {
    return { maxBlockDiff: 0, meanBlockDiff: 0, changedBlocks: 0, hotBlockIndex: -1 }
  }
  if (!Array.isArray(prevGrid) || prevGrid.length !== currGrid.length) {
    return {
      maxBlockDiff: 1,
      meanBlockDiff: 1,
      changedBlocks: currGrid.length,
      hotBlockIndex: 0,
    }
  }
  const n = currGrid.length
  const gate = Math.max(0.01, Math.min(0.8, Number(blockDiffThreshold) || 0.06))
  let maxDiff = 0
  let sumDiff = 0
  let changedBlocks = 0
  let hotBlockIndex = -1
  for (let i = 0; i < n; i += 1) {
    const a = Number(prevGrid[i])
    const b = Number(currGrid[i])
    const diff = Number.isFinite(a) && Number.isFinite(b) ? Math.abs(b - a) / 255 : 0
    sumDiff += diff
    if (diff >= gate) changedBlocks += 1
    if (diff > maxDiff) {
      maxDiff = diff
      hotBlockIndex = i
    }
  }
  return {
    maxBlockDiff: Number(maxDiff.toFixed(4)),
    meanBlockDiff: Number((sumDiff / Math.max(1, n)).toFixed(4)),
    changedBlocks,
    hotBlockIndex,
  }
}

function formatClockLabel(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now())
  const pad = (v) => String(v).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function normalizeQualityMode(raw) {
  const v = String(raw || '').trim().toLowerCase()
  if (v === 'fast' || v === 'high' || v === 'auto') return v
  return 'auto'
}

export function createVisualStreamNode({
  nodeId = 'node.visual.streams',
  maxFramesPerStream = 12,
  maxTimelineEntries = 200,
  changeThreshold = 0.06,
  staticPatrolIntervalMs = 1500,
  idlePatrolIntervalMs = 12000,
  defaultQuality = 'auto',
  onPolicyModulated = null,
  onCancelAndDrain = null,
} = {}) {
  const makeBucket = () => ({
    frames: [],
    timeline: [],
    foldedSegments: [],
    foldedSummary: '',
    earliestObservedAt: 0,
    latestObservedAt: 0,
    lastSample: null,
    lastBlockGrid: null,
    lastObservedAt: 0,
    lastEpisodeAt: 0,
    lastEpisodeSummary: '',
    seq: 0,
    episodeSeq: 0,
    privateLatest: null,
  })
  const streams = {
    camera: makeBucket(),
    screen: makeBucket(),
  }
  let paused = false
  let threshold = Math.max(0.02, Math.min(0.95, Number(changeThreshold) || 0.06))
  let patrolIntervalMs = Math.max(500, Math.min(30_000, Number(staticPatrolIntervalMs) || 1500))
  let idlePatrolMs = Math.max(3000, Math.min(60_000, Number(idlePatrolIntervalMs) || 12000))
  let qualityMode = normalizeQualityMode(defaultQuality)
  let targetKeywords = []
  let activeTargetBinding = {
    source: 'screen',
    hwnd: null,
    title: null,
    region: null,
    fps: 1,
    quality: qualityMode,
  }
  const watches = new Map()
  let lastIgnitionAt = 0
  const listeners = new Set()

  const emitSalience = (sig) => {
    if (paused || listeners.size === 0) return
    for (const cb of listeners) {
      try {
        cb(sig)
      } catch {
        /* isolate subscriber */
      }
    }
  }

  const recordVisualEpisode = ({
    stream = 'camera',
    summary = '',
    observedAt = Date.now(),
    matchedWatchIds = [],
    qualityUsed = 'fast',
    kind = 'observation',
  } = {}) => {
    const clean = String(summary || '').trim().slice(0, 480)
    if (!clean) return null
    const bucketKey = stream === 'screen' ? 'screen' : 'camera'
    const bucket = streams[bucketKey]
    const ts = Number.isFinite(observedAt) ? observedAt : Date.now()
    const matchedList = Array.isArray(matchedWatchIds)
      ? matchedWatchIds.map((x) => String(x || '').trim()).filter(Boolean)
      : []

    /* Deduplicate identical non-watch summaries within 1.5s to keep episodic timeline crisp */
    if (
      matchedList.length === 0 &&
      bucket.lastEpisodeSummary === clean &&
      bucket.lastEpisodeAt > 0 &&
      Math.abs(ts - bucket.lastEpisodeAt) < 1500
    ) {
      return bucket.timeline[bucket.timeline.length - 1] || null
    }

    const deltaT = bucket.lastEpisodeAt > 0 ? Math.max(0, ts - bucket.lastEpisodeAt) : 0
    if (bucket.earliestObservedAt === 0 || ts < bucket.earliestObservedAt) bucket.earliestObservedAt = ts
    if (ts > bucket.latestObservedAt) bucket.latestObservedAt = ts
    bucket.lastEpisodeAt = ts
    bucket.lastEpisodeSummary = clean
    bucket.episodeSeq += 1

    const entry = Object.freeze({
      seq: bucket.episodeSeq,
      stream: bucketKey,
      absTime: ts,
      observedAt: ts,
      deltaT,
      deltaMs: deltaT,
      timeLabel: formatClockLabel(ts),
      summary: clean,
      matchedWatchIds: Object.freeze(matchedList),
      qualityUsed: qualityUsed === 'high' ? 'high' : 'fast',
      kind: String(kind || 'observation'),
    })
    bucket.timeline.push(entry)

    /* Anti-truncation timestamped folding: keep recent 200 exact entries, fold older into [fromTime~toTime] segments */
    if (bucket.timeline.length > maxTimelineEntries) {
      const evictCount = Math.max(1, Math.min(20, bucket.timeline.length - maxTimelineEntries + 10))
      const evicted = bucket.timeline.splice(0, evictCount)
      const firstEv = evicted[0]
      const lastEv = evicted[evicted.length - 1]
      const segSummary = evicted.map((e) => `[${e.timeLabel}] ${e.summary}`).join(' -> ')
      bucket.foldedSegments.push(
        Object.freeze({
          stream: bucketKey,
          fromTime: firstEv.absTime,
          toTime: lastEv.absTime,
          fromLabel: firstEv.timeLabel,
          toLabel: lastEv.timeLabel,
          count: evicted.length,
          summary: segSummary.slice(0, 360),
        }),
      )
      while (bucket.foldedSegments.length > 32) bucket.foldedSegments.shift()
      const combined = bucket.foldedSummary ? `${bucket.foldedSummary} -> ${segSummary}` : segSummary
      bucket.foldedSummary = combined.length > 1600 ? `...${combined.slice(-1580)}` : combined
    }
    return entry
  }

  const pushFrame = ({
    stream = 'camera',
    frameId = '',
    rawImageBase64 = '',
    fastImageBase64 = '',
    blockGrid = null,
    width = 0,
    height = 0,
    summary = '',
    confidence = 0.8,
    observedAt = Date.now(),
  } = {}) => {
    const bucketKey = stream === 'screen' ? 'screen' : 'camera'
    const bucket = streams[bucketKey]
    const rawTs = Number.isFinite(observedAt) ? observedAt : Date.now()
    const prevAt = bucket.lastObservedAt
    const ts = prevAt > 0 ? Math.max(prevAt, rawTs) : rawTs
    const frameDeltaMs = prevAt > 0 ? Math.max(0, ts - prevAt) : 0
    const hasGrid = Array.isArray(blockGrid) && blockGrid.length > 0
    const blockDiff = hasGrid
      ? computeBlockMotionDiff(bucket.lastBlockGrid, blockGrid, threshold)
      : null
    const sample = sampleBytesSignature(fastImageBase64 || rawImageBase64)
    const byteChangeScore = computeVisualChangeScore(bucket.lastSample, sample)
    const changeScore = blockDiff ? blockDiff.maxBlockDiff : byteChangeScore

    bucket.lastSample = sample
    if (hasGrid) bucket.lastBlockGrid = blockGrid.slice()
    bucket.lastObservedAt = ts
    bucket.seq += 1

    /* Keep HD + fast raw frames STRICTLY inside private node memory (R-6: never exposed in inspect()). */
    const hdUrl = typeof rawImageBase64 === 'string' && rawImageBase64.length > 0 ? rawImageBase64 : ''
    const fastUrl =
      typeof fastImageBase64 === 'string' && fastImageBase64.length > 0 ? fastImageBase64 : hdUrl
    if (hdUrl || fastUrl) {
      bucket.privateLatest = {
        frameId: frameId || `${bucketKey}-${bucket.seq}`,
        hdImageDataUrl: hdUrl || fastUrl,
        fastImageDataUrl: fastUrl || hdUrl,
        width: Number(width) || 0,
        height: Number(height) || 0,
        observedAt: ts,
        deltaMs: frameDeltaMs,
        blockDiff,
      }
    }

    const cleanSummary = String(summary || '').slice(0, 480)
    if (cleanSummary) {
      recordVisualEpisode({
        stream: bucketKey,
        summary: cleanSummary,
        observedAt: ts,
        qualityUsed: 'fast',
        kind: 'frame-summary',
      })
    }

    const lowerSummary = cleanSummary.toLowerCase()
    const matchedTarget = targetKeywords.find((k) => lowerSummary.includes(k))
    const shouldEmitToGw = Boolean(matchedTarget || changeScore >= threshold)

    /* Store ONLY bounded sanitized metadata in the inspectable ring buffer (R-6: zero rawImageBase64 in Workspace). */
    const meta = Object.freeze({
      seq: bucket.seq,
      stream: bucketKey,
      frameId: frameId || `${bucketKey}-${bucket.seq}`,
      summary: cleanSummary,
      confidence: Number.isFinite(confidence) ? confidence : 0.8,
      changeScore,
      maxBlockDiff: blockDiff ? blockDiff.maxBlockDiff : changeScore,
      meanBlockDiff: blockDiff ? blockDiff.meanBlockDiff : changeScore,
      changedBlocks: blockDiff ? blockDiff.changedBlocks : 0,
      hotBlockIndex: blockDiff ? blockDiff.hotBlockIndex : -1,
      byteLength: hdUrl.length,
      fastByteLength: fastUrl.length,
      hasHdFrame: Boolean(hdUrl),
      observedAt: ts,
      deltaMs: frameDeltaMs,
      digestedLocally: !shouldEmitToGw,
      emittedToGw: shouldEmitToGw,
    })
    bucket.frames.push(meta)
    while (bucket.frames.length > maxFramesPerStream) bucket.frames.shift()

    if (shouldEmitToGw) {
      const deltaT = lastIgnitionAt > 0 ? Math.max(0, ts - lastIgnitionAt) : 0
      const duration = frameDeltaMs
      lastIgnitionAt = ts
      const handleId = `art-vis-${bucketKey}-${ts}-${bucket.seq}`
      const foldedSummary = (cleanSummary || `${bucketKey} local motion (${changeScore})`).slice(0, 220)
      const temporalPacket = Object.freeze({
        protocolVersion: '1.0.0',
        messageId: `tfp-${nodeId}-${ts}-${bucket.seq}`,
        correlationId: `corr-${nodeId}-${bucketKey}`,
        causationId: null,
        tier: 'intra-component',
        nodeId,
        instanceId: `${nodeId}:${bucketKey}`,
        generation: 0,
        temporal: Object.freeze({
          observedAt: ts,
          deltaMs: frameDeltaMs,
          durationMs: duration,
          expiresAt: ts + 1_200_000,
        }),
        salience: Object.freeze({
          mode: matchedTarget ? 'prompted-target' : 'unprompted-anomaly',
          score: matchedTarget ? Math.max(0.85, changeScore) : changeScore,
        }),
        folded: Object.freeze({
          stage: 'salient-frame',
          summary: foldedSummary,
          provenance: 'fact',
          evidenceIds: Object.freeze([meta.frameId]),
        }),
        expandRef: Object.freeze({
          handleId,
          inspectCursor: `${bucketKey}:${bucket.seq}`,
          availableRepresentations: Object.freeze(['raw', 'compressed', 'derived']),
          trustDomain: 'local-trusted',
          byteLength: hdUrl.length || fastUrl.length,
        }),
      })
      emitSalience({
        nodeId,
        absTime: ts,
        observedAt: ts,
        deltaT,
        deltaMs: frameDeltaMs,
        duration,
        mode: matchedTarget ? 'prompted-target' : 'unprompted-anomaly',
        score: matchedTarget ? Math.max(0.85, changeScore) : changeScore,
        summary: foldedSummary,
        inspectCursor: `${bucketKey}:${bucket.seq}`,
        expandRef: temporalPacket.expandRef,
        temporalPacket,
      })
    }
    return meta
  }

  /**
   * Internal-only accessor for the vision VLM observer (never exposed in Global Workspace projections).
   * Supports adaptive dual-quality ('fast' ~512px vs 'high' ~1280px original) + optional ROI metadata.
   */
  const getLatestPrivateFrame = (stream = 'camera', { quality = 'fast', roi = null } = {}) => {
    const bucketKey = stream === 'screen' ? 'screen' : 'camera'
    const priv = streams[bucketKey].privateLatest
    if (!priv) {
      return { ok: false, stream: bucketKey, quality, imageDataUrl: '', hdAvailable: false, observedAt: 0, roi }
    }
    const useHigh = quality === 'high'
    const imageDataUrl = useHigh
      ? priv.hdImageDataUrl || priv.fastImageDataUrl
      : priv.fastImageDataUrl || priv.hdImageDataUrl
    return {
      ok: Boolean(imageDataUrl),
      stream: bucketKey,
      frameId: priv.frameId,
      quality: useHigh ? 'high' : 'fast',
      imageDataUrl,
      hdAvailable: Boolean(priv.hdImageDataUrl),
      width: priv.width,
      height: priv.height,
      observedAt: priv.observedAt,
      roi: roi && typeof roi === 'object' ? { ...roi } : null,
    }
  }

  const listActiveWatches = (stream = 'all') => {
    const out = []
    for (const w of watches.values()) {
      if (!w.active) continue
      if (stream === 'all' || w.stream === 'all' || w.stream === stream) {
        out.push({ ...w })
      }
    }
    return out
  }

  const getQualityMode = () => qualityMode
  const getMotionThreshold = () => threshold
  const getStaticPatrolIntervalMs = () => patrolIntervalMs
  const getIdlePatrolIntervalMs = () => idlePatrolMs
  const setVisionTuning = ({ motionThreshold, watchPatrolIntervalMs, staticPatrolIntervalMs: spMs, idlePatrolIntervalMs: ipMs, qualityMode: qMode } = {}) => {
    if (typeof motionThreshold === 'number' && Number.isFinite(motionThreshold)) {
      threshold = Math.max(0.02, Math.min(0.3, motionThreshold))
    }
    const nextWatchMs = typeof watchPatrolIntervalMs === 'number' && Number.isFinite(watchPatrolIntervalMs)
      ? watchPatrolIntervalMs
      : (typeof spMs === 'number' && Number.isFinite(spMs) ? spMs : null)
    if (nextWatchMs !== null) {
      patrolIntervalMs = Math.max(500, Math.min(10_000, Math.round(nextWatchMs)))
    }
    if (typeof ipMs === 'number' && Number.isFinite(ipMs)) {
      idlePatrolMs = Math.max(3000, Math.min(60_000, Math.round(ipMs)))
    }
    if (typeof qMode === 'string' && qMode.trim()) {
      qualityMode = normalizeQualityMode(qMode)
    }
    return { motionThreshold: threshold, watchPatrolIntervalMs: patrolIntervalMs, idlePatrolIntervalMs: idlePatrolMs, qualityMode }
  }

  return {
    nodeId,
    category: 'input-channel',
    label: 'Visual Streams (Camera & Screen)',
    ports: Object.freeze({
      channels: Object.freeze(['visual-frame', 'viewport-window', 'event-salience']),
      inputs: Object.freeze([]),
      outputs: Object.freeze([
        Object.freeze({
          direction: 'out',
          name: 'visualFrame',
          eventType: 'evt.channel.visual-frame',
          schema: { type: 'object', additionalProperties: true },
          maxPayloadBytes: 16384,
          classification: 'visual-frame',
        }),
      ]),
    }),
    pushFrame,
    recordVisualEpisode,
    getLatestPrivateFrame,
    listActiveWatches,
    getQualityMode,
    getMotionThreshold,
    getStaticPatrolIntervalMs,
    getIdlePatrolIntervalMs,
    setVisionTuning,
    inspect(query = {}) {
      const now = Date.now()
      const filter = query && typeof query.filter === 'object' && query.filter ? query.filter : {}
      const requestedStream = filter.stream === 'screen' ? 'screen' : filter.stream === 'camera' ? 'camera' : 'all'
      const maxItems = Math.max(1, Math.min(maxTimelineEntries, Number(query.maxItems) || 12))
      const windowMs =
        typeof query.windowMs === 'number' && Number.isFinite(query.windowMs) && query.windowMs > 0
          ? query.windowMs
          : 0

      const pickFrames = (key) => {
        const list = streams[key].frames
        const start =
          typeof query.cursor === 'number' && Number.isFinite(query.cursor) && query.cursor >= 0
            ? Math.floor(query.cursor)
            : Math.max(0, list.length - Math.min(maxFramesPerStream, maxItems))
        return list.slice(start, start + maxFramesPerStream)
      }

      const pickTimeline = (key) => {
        const list = streams[key].timeline
        if (list.length === 0) return []
        const anchorTs = Math.max(list[list.length - 1].absTime || 0, streams[key].lastObservedAt || 0)
        const filtered = windowMs > 0 ? list.filter((e) => anchorTs - e.absTime <= windowMs) : list
        return filtered.slice(-maxItems)
      }

      if (requestedStream === 'camera' || requestedStream === 'screen') {
        const frames = pickFrames(requestedStream)
        const timeline = pickTimeline(requestedStream)
        const b = streams[requestedStream]
        const last = frames[frames.length - 1]
        const lastEp = timeline[timeline.length - 1]
        return {
          ok: true,
          nodeId,
          observedAt: Math.max(last ? last.observedAt : 0, lastEp ? lastEp.absTime : 0) || now,
          evidenceDepth: frames.length > 0 || timeline.length > 0 ? 'live-observation' : 'pointer-only',
          cursor: last ? `${requestedStream}:${last.seq}` : null,
          hasMore: false,
          slice: {
            stream: requestedStream,
            paused,
            changeThreshold: threshold,
            qualityMode,
            staticPatrolIntervalMs: patrolIntervalMs,
            activeWatches: listActiveWatches(requestedStream),
            frames,
            timeline,
            earliestObservedAt: b.earliestObservedAt || null,
            latestObservedAt: b.latestObservedAt || null,
            earliestLabel: b.earliestObservedAt ? formatClockLabel(b.earliestObservedAt) : null,
            latestLabel: b.latestObservedAt ? formatClockLabel(b.latestObservedAt) : null,
            foldedSegments: [...b.foldedSegments],
            foldedSummary: b.foldedSummary || '',
          },
        }
      }

      const camFrames = pickFrames('camera')
      const scrFrames = pickFrames('screen')
      const mergedTimeline = [...pickTimeline('camera'), ...pickTimeline('screen')]
        .sort((a, b) => a.absTime - b.absTime)
        .slice(-maxItems)
      const mergedSegments = [...streams.camera.foldedSegments, ...streams.screen.foldedSegments].sort(
        (a, b) => a.fromTime - b.fromTime,
      )
      const earliests = [streams.camera.earliestObservedAt, streams.screen.earliestObservedAt].filter((t) => t > 0)
      const earliestAll = earliests.length > 0 ? Math.min(...earliests) : null
      const latestAll = Math.max(streams.camera.latestObservedAt || 0, streams.screen.latestObservedAt || 0) || null
      const latestAt = Math.max(
        camFrames[camFrames.length - 1]?.observedAt || 0,
        scrFrames[scrFrames.length - 1]?.observedAt || 0,
        mergedTimeline[mergedTimeline.length - 1]?.absTime || 0,
        now,
      )
      return {
        ok: true,
        nodeId,
        observedAt: latestAt,
        evidenceDepth:
          camFrames.length > 0 || scrFrames.length > 0 || mergedTimeline.length > 0
            ? 'live-observation'
            : 'pointer-only',
        cursor: `all:${streams.camera.seq}:${streams.screen.seq}`,
        hasMore: false,
        slice: {
          stream: 'all',
          paused,
          changeThreshold: threshold,
          qualityMode,
          targetBinding: { ...activeTargetBinding, ...(activeTargetBinding.region ? { region: { ...activeTargetBinding.region } } : {}) },
          staticPatrolIntervalMs: patrolIntervalMs,
          activeWatches: listActiveWatches('all'),
          camera: camFrames,
          screen: scrFrames,
          timeline: mergedTimeline,
          earliestObservedAt: earliestAll,
          latestObservedAt: latestAll,
          earliestLabel: earliestAll ? formatClockLabel(earliestAll) : null,
          latestLabel: latestAll ? formatClockLabel(latestAll) : null,
          foldedSegments: mergedSegments,
          foldedSummary: [streams.camera.foldedSummary, streams.screen.foldedSummary].filter(Boolean).join(' | '),
        },
      }
    },
    salienceGate: {
      subscribe(cb) {
        if (typeof cb !== 'function') return () => {}
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    async control(cmd) {
      const now = Date.now()
      const reqId = String(cmd?.requestMessageId || `vis-ctrl-${now}`)
      const action = cmd?.action
      if (action === 'pause') {
        paused = true
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
            { state: 'quiescent', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'resume' || action === 'start') {
        paused = false
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'cancelAndDrain') {
        paused = true
        streams.camera.frames.length = 0
        streams.screen.frames.length = 0
        streams.camera.privateLatest = null
        streams.screen.privateLatest = null
        watches.clear()
        if (typeof onCancelAndDrain === 'function') await onCancelAndDrain(cmd?.reason || 'cancelAndDrain')
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
            { state: 'quiescent', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'modulatePolicy') {
        const policy = cmd?.policy && typeof cmd.policy === 'object' ? cmd.policy : {}
        if (typeof policy.changeThreshold === 'number' && Number.isFinite(policy.changeThreshold)) {
          threshold = Math.max(0.01, Math.min(0.95, policy.changeThreshold))
        }
        if (typeof policy.motionThreshold === 'number' && Number.isFinite(policy.motionThreshold)) {
          threshold = Math.max(0.01, Math.min(0.95, policy.motionThreshold))
        }
        if (typeof policy.staticPatrolIntervalMs === 'number' && Number.isFinite(policy.staticPatrolIntervalMs)) {
          patrolIntervalMs = Math.max(500, Math.min(30_000, Math.round(policy.staticPatrolIntervalMs)))
        }
        if (typeof policy.watchPatrolIntervalMs === 'number' && Number.isFinite(policy.watchPatrolIntervalMs)) {
          patrolIntervalMs = Math.max(500, Math.min(10_000, Math.round(policy.watchPatrolIntervalMs)))
        }
        if (typeof policy.idlePatrolIntervalMs === 'number' && Number.isFinite(policy.idlePatrolIntervalMs)) {
          idlePatrolMs = Math.max(3000, Math.min(60_000, Math.round(policy.idlePatrolIntervalMs)))
        }
        if (typeof policy.defaultQuality === 'string' && policy.defaultQuality.trim()) {
          qualityMode = normalizeQualityMode(policy.defaultQuality)
        }
        if (typeof policy.visionQualityMode === 'string' && policy.visionQualityMode.trim()) {
          qualityMode = normalizeQualityMode(policy.visionQualityMode)
        }
        if (policy.targetBinding && typeof policy.targetBinding === 'object') {
          const tb = policy.targetBinding
          const nextSrc = ['camera', 'screen', 'window', 'region'].includes(String(tb.source || '').toLowerCase())
            ? String(tb.source).toLowerCase()
            : activeTargetBinding.source
          const nextQ = typeof tb.quality === 'string' && tb.quality.trim() ? normalizeQualityMode(tb.quality) : qualityMode
          qualityMode = nextQ
          const nextFps =
            typeof tb.fps === 'number' && Number.isFinite(tb.fps) && tb.fps > 0
              ? Math.max(0.1, Math.min(10, tb.fps))
              : activeTargetBinding.fps
          const rawReg = tb.region && typeof tb.region === 'object' ? tb.region : null
          const nextRegion =
            rawReg &&
            Number.isFinite(Number(rawReg.width)) &&
            Number.isFinite(Number(rawReg.height)) &&
            Number(rawReg.width) > 0 &&
            Number(rawReg.height) > 0
              ? {
                  x: Math.max(0, Math.round(Number(rawReg.x) || 0)),
                  y: Math.max(0, Math.round(Number(rawReg.y) || 0)),
                  width: Math.max(16, Math.round(Number(rawReg.width))),
                  height: Math.max(16, Math.round(Number(rawReg.height))),
                }
              : tb.region === null
                ? null
                : activeTargetBinding.region
          activeTargetBinding = {
            source: nextSrc,
            hwnd: tb.hwnd !== undefined ? (tb.hwnd ? String(tb.hwnd).trim() : null) : activeTargetBinding.hwnd,
            title: tb.title !== undefined ? (tb.title ? String(tb.title).trim() : null) : activeTargetBinding.title,
            region: nextRegion,
            fps: nextFps,
            quality: nextQ,
          }
        }
        if (Array.isArray(policy.targetKeywords)) {
          targetKeywords = policy.targetKeywords
            .map((k) => String(k || '').trim().toLowerCase())
            .filter(Boolean)
            .slice(0, 16)
        }
        if (policy.clearWatches === true) {
          watches.clear()
        }
        if (policy.addWatch && typeof policy.addWatch === 'object') {
          const w = policy.addWatch
          const condition = String(w.condition || '').trim()
          if (condition) {
            const watchId = String(w.watchId || `watch-${Date.now()}-${watches.size + 1}`).trim()
            const streamVal = w.stream === 'screen' ? 'screen' : w.stream === 'camera' ? 'camera' : 'all'
            const qualityHint =
              w.qualityHint === 'high' || FINE_DETAIL_CONDITION_RE.test(condition) ? 'high' : 'auto'
            /* Pure visual focus cue ONLY — business tasks & spoken scripts live in GlobalWorkspace standingIntentions. */
            watches.set(watchId, {
              watchId,
              stream: streamVal,
              condition,
              qualityHint,
              createdAt: now,
              active: true,
            })
          }
        }
        if (policy.updateWatch && typeof policy.updateWatch === 'object') {
          const u = policy.updateWatch
          const targetId = String(u.watchId || '').trim()
          const existing = targetId ? watches.get(targetId) : null
          if (existing) {
            const nextCondition =
              typeof u.condition === 'string' && u.condition.trim() ? u.condition.trim() : existing.condition
            const nextStream =
              u.stream === 'screen' ? 'screen' : u.stream === 'camera' ? 'camera' : u.stream === 'all' ? 'all' : existing.stream
            const nextQHint =
              u.qualityHint === 'high' || FINE_DETAIL_CONDITION_RE.test(nextCondition) ? 'high' : 'auto'
            watches.set(targetId, {
              ...existing,
              stream: nextStream,
              condition: nextCondition,
              qualityHint: nextQHint,
              updatedAt: now,
            })
          }
        }
        if (policy.removeWatch) {
          const targetId =
            typeof policy.removeWatch === 'string'
              ? policy.removeWatch.trim()
              : String(policy.removeWatch.watchId || '').trim()
          if (targetId && watches.has(targetId)) {
            watches.delete(targetId)
          } else if (targetId) {
            for (const [id, w] of watches.entries()) {
              if (w.condition.includes(targetId)) watches.delete(id)
            }
          }
        }
        if (typeof onPolicyModulated === 'function') await onPolicyModulated(policy)
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
          applied: {
            qualityMode,
            motionThreshold: threshold,
            staticPatrolIntervalMs: patrolIntervalMs,
            targetBinding: { ...activeTargetBinding, ...(activeTargetBinding.region ? { region: { ...activeTargetBinding.region } } : {}) },
            activeWatches: listActiveWatches('all'),
          },
        }
      }
      return {
        ok: false,
        receipts: [
          { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'unsupported', detail: `unsupported action ${String(action)}` },
        ],
        error: `unsupported:${String(action)}`,
      }
    },

    getTemporalSlice(stream = 'camera', { count = 6 } = {}) {
      const bucketKey = stream === 'screen' ? 'screen' : 'camera'
      const bucket = streams[bucketKey]
      const limit = Math.max(1, Math.min(24, Number(count) || 6))
      return bucket.frames.slice(-limit).map((f) => ({
        seq: f.seq,
        frameId: f.frameId,
        stream: f.stream,
        observedAt: f.observedAt,
        deltaMs: f.deltaMs ?? 0,
        changeScore: f.changeScore,
        digestedLocally: Boolean(f.digestedLocally),
        emittedToGw: Boolean(f.emittedToGw),
        summary: f.summary,
      }))
    },

    formatVisualMemoryForPrompt({ attachedFrames = [], configuredMaxImages = 10, maxItems = 48 } = {}) {
      const snap = this.inspect({ windowMs: 0, maxItems })?.slice || {}
      const items = Array.isArray(snap.timeline) ? snap.timeline : []
      const segs = Array.isArray(snap.foldedSegments) ? snap.foldedSegments : []
      const folded = String(snap.foldedSummary || '').trim()
      const picked = Array.isArray(attachedFrames) ? attachedFrames : []
      if (items.length === 0 && segs.length === 0 && !folded && picked.length === 0) return ''
      const imgFrom = picked.length > 0 ? formatClockLabel(picked[0].capturedAt) : '无'
      const imgTo = picked.length > 0 ? formatClockLabel(picked[picked.length - 1].capturedAt) : '无'
      const memFrom = snap.earliestLabel || items[0]?.timeLabel || imgFrom
      const memTo = snap.latestLabel || items[items.length - 1]?.timeLabel || imgTo
      const lines = [
        '视觉时序记忆与边界声明（Visual Episodic Memory）：',
        `- 当前附带原图窗口：${imgFrom} ~ ${imgTo}（共 ${picked.length} 张，受 contextMaxImages=${configuredMaxImages} 限制，仅限原始图像张数）`,
        `- 完整文字视觉记忆覆盖范围：${memFrom} ~ ${memTo}（共 ${items.length} 条近期记录 + ${segs.length} 段早期折叠摘要，不受 contextMaxImages 截断）`,
        '- 诚实准则（R-3/R-6）：文字覆盖范围内即使原图已滚出也须据下方时间戳如实作答；早于最早观测时间或空白段须如实说明起点与原图边界，绝不编造，也不把超出窗口当成没发生过。',
      ]
      for (const seg of segs.slice(-6)) {
        lines.push(`早期折叠段 [${seg.fromLabel} ~ ${seg.toLabel}]（${seg.count}条）：${seg.summary}`)
      }
      if (segs.length === 0 && folded) lines.push(`早期视觉折叠摘要：${folded}`)
      for (const ep of items.slice(-24)) {
        lines.push(`[${ep.timeLabel}|${ep.stream}|${ep.qualityUsed}] ${ep.summary}`)
      }
      return lines.join('\n')
    },
  }
}
