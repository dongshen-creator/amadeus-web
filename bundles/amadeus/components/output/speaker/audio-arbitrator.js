/* Unique Speaker Audio Arbitrator & TTS Pipeline Diagnostic Ring (Spec 016).
 * Fixes all 5 root causes of intermittent silent TTS:
 *  1. Leased heartbeat audio ownership (default 15s TTL) — if Desk-Pet closes/crashes without release,
 *     main UI automatically reclaims ownership instead of starving silently.
 *  2. Active-sender ownership resolution — explicit claim/release + preferred fallback prevents both ends
 *     going silent simultaneously.
 *  3. Full tts-pipeline telemetry ring (enqueue -> synthStart -> firstChunkMs -> playStart -> playEnd / dropReason)
 *     so zero synthesis/decode/playback errors are ever silently swallowed.
 */

export const DEFAULT_AUDIO_LEASE_TTL_MS = 15_000
export const MAX_PIPELINE_LOG_ENTRIES = 120

export function createAudioArbitrator(options = {}) {
  const leaseTtlMs =
    typeof options.leaseTtlMs === 'number' && Number.isFinite(options.leaseTtlMs) && options.leaseTtlMs >= 1000
      ? options.leaseTtlMs
      : DEFAULT_AUDIO_LEASE_TTL_MS
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now()
  const onOwnerChange = typeof options.onOwnerChange === 'function' ? options.onOwnerChange : null

  let ownerClientId = null
  let ownerRole = null
  let ownerHeartbeatAt = 0
  let ownerSeq = 0
  const pipelineLog = []
  const stats = {
    enqueued: 0,
    synthStarted: 0,
    played: 0,
    dropped: 0,
    reclaimedExpired: 0,
    fallbackRecovered: 0,
  }

  const isExpired = (nowMs) => {
    if (!ownerClientId) return false
    return nowMs - ownerHeartbeatAt > leaseTtlMs
  }

  const clearIfExpired = (nowMs) => {
    if (!ownerClientId) return false
    if (!isExpired(nowMs)) return false
    const staleOwner = ownerClientId
    const staleRole = ownerRole
    ownerClientId = null
    ownerRole = null
    ownerHeartbeatAt = 0
    stats.reclaimedExpired += 1
    recordStage({
      stage: 'ownerExpired',
      clientId: staleOwner,
      role: staleRole,
      detail: `lease-ttl-${leaseTtlMs}ms-expired`,
      at: nowMs,
    })
    return true
  }

  const notifyOwner = (prevOwner) => {
    if (prevOwner !== ownerClientId && onOwnerChange) {
      ownerSeq += 1
      try {
        onOwnerChange({
          audioOwnerClientId: ownerClientId,
          role: ownerRole,
          seq: ownerSeq,
          at: nowFn(),
        })
      } catch {}
    }
  }

  const recordStage = (entry = {}) => {
    const stage = String(entry.stage || 'event').trim()
    const item = {
      seq: pipelineLog.length + 1,
      at: typeof entry.at === 'number' ? entry.at : nowFn(),
      stage,
      utteranceId: typeof entry.utteranceId === 'string' ? entry.utteranceId : null,
      index: typeof entry.index === 'number' ? entry.index : null,
      generation: typeof entry.generation === 'number' ? entry.generation : null,
      clientId: typeof entry.clientId === 'string' ? entry.clientId : null,
      role: typeof entry.role === 'string' ? entry.role : null,
      ms: typeof entry.ms === 'number' ? entry.ms : null,
      dropReason: typeof entry.dropReason === 'string' ? entry.dropReason : null,
      detail: typeof entry.detail === 'string' ? entry.detail.slice(0, 240) : null,
    }
    pipelineLog.push(item)
    if (pipelineLog.length > MAX_PIPELINE_LOG_ENTRIES) {
      pipelineLog.splice(0, pipelineLog.length - MAX_PIPELINE_LOG_ENTRIES)
    }
    if (stage === 'enqueue') stats.enqueued += 1
    else if (stage === 'synthStart') stats.synthStarted += 1
    else if (stage === 'playEnd') stats.played += 1
    else if (stage === 'drop' || item.dropReason) stats.dropped += 1
    else if (stage === 'fallbackRecovered') stats.fallbackRecovered += 1
    return item
  }

  const claim = ({ clientId, role = 'main', force = false, nowMs } = {}) => {
    const t = typeof nowMs === 'number' ? nowMs : nowFn()
    const cid = typeof clientId === 'string' ? clientId.trim() : ''
    if (!cid) {
      return { ok: false, audioOwnerClientId: ownerClientId, role: ownerRole, reclaimedExpired: false }
    }
    const prev = ownerClientId
    const expiredCleared = clearIfExpired(t)
    const shouldTake =
      !ownerClientId ||
      ownerClientId === cid ||
      Boolean(force) ||
      (role === 'main' && ownerRole === 'pet' && expiredCleared)

    if (shouldTake) {
      ownerClientId = cid
      ownerRole = String(role || 'main')
      ownerHeartbeatAt = t
      notifyOwner(prev)
    }
    return {
      ok: true,
      audioOwnerClientId: ownerClientId,
      role: ownerRole,
      granted: ownerClientId === cid,
      reclaimedExpired: expiredCleared,
      leaseTtlMs,
    }
  }

  const heartbeat = ({ clientId, role = 'main', nowMs } = {}) => {
    const t = typeof nowMs === 'number' ? nowMs : nowFn()
    const cid = typeof clientId === 'string' ? clientId.trim() : ''
    if (!cid) return { ok: false, audioOwnerClientId: ownerClientId }
    const prev = ownerClientId
    const expiredCleared = clearIfExpired(t)
    if (!ownerClientId || ownerClientId === cid) {
      ownerClientId = cid
      ownerRole = String(role || ownerRole || 'main')
      ownerHeartbeatAt = t
      notifyOwner(prev)
    }
    return {
      ok: true,
      audioOwnerClientId: ownerClientId,
      role: ownerRole,
      reclaimedExpired: expiredCleared,
    }
  }

  const release = (clientId) => {
    const cid = typeof clientId === 'string' ? clientId.trim() : ''
    const prev = ownerClientId
    if (!cid || ownerClientId === cid) {
      ownerClientId = null
      ownerRole = null
      ownerHeartbeatAt = 0
      notifyOwner(prev)
    }
    return { ok: true, audioOwnerClientId: ownerClientId }
  }

  const releaseByRole = (role) => {
    const prev = ownerClientId
    if (ownerRole && ownerRole === role) {
      ownerClientId = null
      ownerRole = null
      ownerHeartbeatAt = 0
      notifyOwner(prev)
    }
    return { ok: true, audioOwnerClientId: ownerClientId }
  }

  const resolveOwner = ({ preferredClientId = null, preferredRole = 'main', nowMs } = {}) => {
    const t = typeof nowMs === 'number' ? nowMs : nowFn()
    const prev = ownerClientId
    const expiredCleared = clearIfExpired(t)
    if (!ownerClientId && typeof preferredClientId === 'string' && preferredClientId.trim()) {
      ownerClientId = preferredClientId.trim()
      ownerRole = String(preferredRole || 'main')
      ownerHeartbeatAt = t
      notifyOwner(prev)
    }
    return {
      audioOwnerClientId: ownerClientId,
      role: ownerRole,
      expiredCleared,
      leaseAgeMs: ownerClientId ? Math.max(0, t - ownerHeartbeatAt) : null,
      leaseTtlMs,
    }
  }

  const getDiagnostics = () => {
    const t = nowFn()
    clearIfExpired(t)
    return {
      audioOwnerClientId: ownerClientId,
      ownerRole,
      leaseTtlMs,
      leaseAgeMs: ownerClientId ? Math.max(0, t - ownerHeartbeatAt) : null,
      stats: { ...stats },
      pipelineLog: pipelineLog.slice(-60),
    }
  }

  return {
    claim,
    heartbeat,
    release,
    releaseByRole,
    resolveOwner,
    recordStage,
    getDiagnostics,
  }
}
