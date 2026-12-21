/* Sub-Agent Model Pool Router (aligned with DSH native subagent-model-selection-settings)
 * & Ephemeral Session Provenance + Auto-Archive Registry (@local/amadeus/components/processing/session-orchestrator).
 * Strictly R-6 compliant: reads DSH's own cordis.patch.yml / cordis.yml subagent-model-selection-settings
 * without creating a second model registry, and hard-blocks auto-archiving any user-owned pre-existing session.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function normalizeModelEntry(entry) {
  if (!entry) return null
  if (typeof entry === 'string') {
    const raw = entry.trim()
    const idx = raw.indexOf('/')
    if (idx > 0 && idx < raw.length - 1) {
      return { provider: raw.slice(0, idx).trim(), model: raw.slice(idx + 1).trim() }
    }
    return null
  }
  if (typeof entry === 'object') {
    const provider = typeof entry.provider === 'string' ? entry.provider.trim() : ''
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    if (provider && model) return { provider, model }
  }
  return null
}

export function dedupeModelPool(list) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const m = normalizeModelEntry(raw)
    if (!m) continue
    const key = `${m.provider}/${m.model}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(m)
  }
  return out
}

/**
 * Parse DSH's native `subagent-model-selection-settings` (`@deepseek-ai/dsh-tool-subagent/model-selection-settings`)
 * block from cordis.patch.yml (or cordis.yml fallback).
 */
export function parseSubagentAllowedModelsFromYaml(yamlText) {
  const text = typeof yamlText === 'string' ? yamlText : ''
  if (!text) return { found: false, enabled: false, allowedModels: [] }
  const lines = text.split(/\r?\n/)
  let inBlock = false
  let blockIndent = -1
  let inAllowed = false
  let enabled = true
  const allowedModels = []
  let pending = null

  const flushPending = () => {
    if (pending && pending.provider && pending.model) {
      allowedModels.push({ provider: pending.provider, model: pending.model })
    }
    pending = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]
    const stripped = rawLine.trim()
    if (!stripped || stripped.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length

    if (!inBlock) {
      if (
        /^-\s*id:\s*subagent-model-selection-settings\b/.test(stripped) ||
        /^name:\s*["']?@deepseek-ai\/dsh-tool-subagent\/model-selection-settings["']?/.test(stripped)
      ) {
        inBlock = true
        blockIndent = indent
      }
      continue
    }

    /* Leaving the top-level plugin item block */
    if (indent <= blockIndent && stripped.startsWith('- ')) {
      flushPending()
      break
    }

    if (/^enabled:\s*(true|false)\b/i.test(stripped)) {
      enabled = /^enabled:\s*true\b/i.test(stripped)
      continue
    }

    if (/^allowedModels:\s*(\[\])?$/.test(stripped)) {
      inAllowed = !stripped.endsWith('[]')
      continue
    }

    if (inAllowed) {
      const mListProv = /^-\s*provider:\s*["']?([^"'\s#]+)["']?/.exec(stripped)
      if (mListProv) {
        flushPending()
        pending = { provider: mListProv[1].trim(), model: '' }
        continue
      }
      const mListMod = /^-\s*model:\s*["']?([^"'\s#]+)["']?/.exec(stripped)
      if (mListMod) {
        flushPending()
        pending = { provider: '', model: mListMod[1].trim() }
        continue
      }
      const mProv = /^provider:\s*["']?([^"'\s#]+)["']?/.exec(stripped)
      if (mProv && pending) {
        pending.provider = mProv[1].trim()
        continue
      }
      const mMod = /^model:\s*["']?([^"'\s#]+)["']?/.exec(stripped)
      if (mMod && pending) {
        pending.model = mMod[1].trim()
        continue
      }
      if (!stripped.startsWith('-') && !stripped.startsWith('provider:') && !stripped.startsWith('model:')) {
        flushPending()
        inAllowed = false
      }
    }
  }
  flushPending()
  return { found: inBlock, enabled, allowedModels: dedupeModelPool(allowedModels) }
}

export function readDshNativeSubagentAllowedModels({ dshHome } = {}) {
  const base = dshHome || process.env.DSH_HOME || '~/.dsh'
  const candidates = [
    join(base, 'profiles', 'desktop', 'cordis.patch.yml'),
    join(base, 'profiles', 'desktop', 'cordis.yml'),
  ]
  for (const fp of candidates) {
    if (!existsSync(fp)) continue
    try {
      const parsed = parseSubagentAllowedModelsFromYaml(readFileSync(fp, 'utf8'))
      if (parsed.found) {
        return {
          ok: true,
          sourcePath: fp,
          enabled: parsed.enabled,
          allowedModels: parsed.allowedModels,
        }
      }
    } catch {
      /* continue */
    }
  }
  return { ok: false, sourcePath: null, enabled: false, allowedModels: [] }
}

export function classifyTaskComplexity({ prompt = '', title = '', complexityHint = '' } = {}) {
  const hint = String(complexityHint || '').trim().toLowerCase()
  if (['light', 'standard', 'heavy'].includes(hint)) return hint
  const combined = `${title || ''} ${prompt || ''}`.trim()
  if (combined.length >= 260 || /(?:架构|重构|深度调研|对比分析|源码审计|多步|benchmark|migration|security|design)/i.test(combined)) {
    return 'heavy'
  }
  if (combined.length <= 72 && /(?:查询|检查|状态|列出|确认|简单|ping|check|list|status|read)/i.test(combined)) {
    return 'light'
  }
  return 'standard'
}

function scoreModelForComplexity(m, complexity) {
  const id = `${m.provider}/${m.model}`.toLowerCase()
  const isFast = /(?:flash|mini|lite|nano|haiku|small)/i.test(id)
  const isHeavy = /(?:reasoner|r1|pro|kimi|opus|sonnet|v4|max|chat)/i.test(id)
  if (complexity === 'light') {
    return (isFast ? 100 : 20) + (id.includes('deepseek') ? 10 : 0)
  }
  if (complexity === 'heavy') {
    return (isHeavy ? 100 : 30) + (isFast ? -25 : 15)
  }
  return (isFast ? 55 : 65) + (id.includes('chat') ? 20 : 0)
}

export function createSubagentModelPoolRouter({
  getSettings = () => ({}),
  getNativePool = () => readDshNativeSubagentAllowedModels(),
  getAllDshModels = () => [],
} = {}) {
  const getEffectivePool = () => {
    const settings = getSettings() || {}
    const native = getNativePool() || { ok: false, sourcePath: null, enabled: false, allowedModels: [] }
    const customList = dedupeModelPool(settings.subagentAllowedModels)
    if (settings.subagentAllowedModelsCustom && customList.length > 0) {
      return {
        source: 'amadeus-custom',
        models: customList,
        nativeModels: native.allowedModels || [],
        nativeSourcePath: native.sourcePath || null,
      }
    }
    if (customList.length > 0) {
      return {
        source: 'amadeus-custom',
        models: customList,
        nativeModels: native.allowedModels || [],
        nativeSourcePath: native.sourcePath || null,
      }
    }
    if (Array.isArray(native.allowedModels) && native.allowedModels.length > 0) {
      return {
        source: 'dsh-native',
        models: native.allowedModels,
        nativeModels: native.allowedModels,
        nativeSourcePath: native.sourcePath || null,
      }
    }
    const fallback = dedupeModelPool(getAllDshModels())
    return {
      source: 'dsh-fallback',
      models: fallback,
      nativeModels: [],
      nativeSourcePath: native.sourcePath || null,
    }
  }

  return {
    getEffectivePool,

    routeModel({ prompt = '', title = '', complexityHint = '', requestedProvider = '', requestedModel = '' } = {}) {
      const poolInfo = getEffectivePool()
      const pool = poolInfo.models
      const complexity = classifyTaskComplexity({ prompt, title, complexityHint })

      if (pool.length === 0) {
        return {
          ok: false,
          routedModel: null,
          complexity,
          routingReason: 'empty-subagent-model-pool',
          poolSource: poolInfo.source,
          poolSize: 0,
          poolEnforced: true,
          rejectedRequestedModel: requestedProvider && requestedModel ? `${requestedProvider}/${requestedModel}` : null,
        }
      }

      const reqProv = String(requestedProvider || '').trim()
      const reqMod = String(requestedModel || '').trim()
      let rejectedRequestedModel = null
      if (reqProv && reqMod) {
        const exact = pool.find((m) => m.provider === reqProv && m.model === reqMod)
        if (exact) {
          return {
            ok: true,
            routedModel: { ...exact },
            complexity,
            routingReason: `requested-in-pool(${poolInfo.source},complexity=${complexity})`,
            poolSource: poolInfo.source,
            poolSize: pool.length,
            poolEnforced: true,
            rejectedRequestedModel: null,
          }
        }
        rejectedRequestedModel = `${reqProv}/${reqMod}`
      }

      const ranked = [...pool].sort((a, b) => scoreModelForComplexity(b, complexity) - scoreModelForComplexity(a, complexity))
      const chosen = ranked[0]
      return {
        ok: true,
        routedModel: { ...chosen },
        complexity,
        routingReason: rejectedRequestedModel
          ? `out-of-pool-blocked(${rejectedRequestedModel})->routed-by-complexity(${complexity},${poolInfo.source})`
          : `autonomous-pool-route(complexity=${complexity},source=${poolInfo.source})`,
        poolSource: poolInfo.source,
        poolSize: pool.length,
        poolEnforced: true,
        rejectedRequestedModel,
      }
    },
  }
}

export const DEFAULT_EPHEMERAL_ARCHIVE_IDLE_GRACE_MS = 30 * 60_000

export function createEphemeralSessionRegistry({
  filePath = null,
  ephemeralArchiveIdleGraceMs = DEFAULT_EPHEMERAL_ARCHIVE_IDLE_GRACE_MS,
  now = () => Date.now(),
} = {}) {
  const defaultGraceMs = Math.max(0, Number.isFinite(Number(ephemeralArchiveIdleGraceMs)) ? Math.floor(Number(ephemeralArchiveIdleGraceMs)) : DEFAULT_EPHEMERAL_ARCHIVE_IDLE_GRACE_MS)
  const records = new Map()
  const auditLog = []

  const loadFromDisk = () => {
    if (!filePath || !existsSync(filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      if (Array.isArray(parsed?.records)) {
        for (const r of parsed.records) {
          if (r && typeof r.sessionId === 'string' && r.sessionId.trim()) {
            records.set(r.sessionId, r)
          }
        }
      }
      if (Array.isArray(parsed?.auditLog)) {
        auditLog.push(...parsed.auditLog.slice(-60))
      }
    } catch {
      /* ignore corrupt file */
    }
  }

  const saveToDisk = () => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const payload = JSON.stringify(
        {
          version: 1,
          updatedAt: now(),
          records: [...records.values()].slice(-200),
          auditLog: auditLog.slice(-80),
        },
        null,
        2,
      )
      const tmp = `${filePath}.${process.pid}.${now()}.tmp`
      writeFileSync(tmp, payload, 'utf8')
      try {
        renameSync(tmp, filePath)
      } catch {
        writeFileSync(filePath, payload, 'utf8')
      }
    } catch {
      /* non-fatal */
    }
  }

  loadFromDisk()

  const pushAudit = (entry) => {
    auditLog.push({ ts: now(), ...entry })
    while (auditLog.length > 80) auditLog.shift()
    saveToDisk()
  }

  const performArchiveNow = async ({ rec, sid, archiveFn, reason }) => {
    if (typeof archiveFn !== 'function') {
      return { ok: false, archived: false, skipped: true, sessionId: sid, reason: 'archive-fn-unavailable' }
    }
    let resArch = await archiveFn(sid, { stopActivity: false })
    if (
      resArch &&
      !resArch.ok &&
      /active\s*\(turn\)|session is active/i.test(String(resArch.message || resArch.error || ''))
    ) {
      await new Promise((r) => setTimeout(r, 600))
      resArch = await archiveFn(sid, { stopActivity: true })
    }
    if (resArch && resArch.ok) {
      rec.status = 'archived'
      rec.archivedAt = now()
      rec.archiveReceipt = { ok: true, archived: Boolean(resArch.archived ?? true), reason }
      pushAudit({ event: 'auto-archived', sessionId: sid, routedModel: rec.routedModel, reason })
      return { ok: true, archived: true, sessionId: sid, record: rec, receipt: rec.archiveReceipt }
    }
    rec.status = 'archive-failed'
    rec.archiveReceipt = { ok: false, error: resArch?.message || resArch?.code || 'archive-failed' }
    pushAudit({ event: 'auto-archive-failed', sessionId: sid, error: rec.archiveReceipt.error })
    return { ok: false, archived: false, sessionId: sid, record: rec, error: rec.archiveReceipt.error }
  }

  return {
    registerEphemeral({
      sessionId,
      taskId = null,
      goalId = null,
      title = '',
      workspaceId = null,
      routedModel = null,
      routingReason = '',
      complexity = 'standard',
      poolSource = 'dsh-native',
      rejectedRequestedModel = null,
      archiveAfterIdleMs = null,
    } = {}) {
      const sid = String(sessionId || '').trim()
      if (!sid) return null
      const ts = now()
      const explicitGrace =
        typeof archiveAfterIdleMs === 'number' && Number.isFinite(archiveAfterIdleMs) && archiveAfterIdleMs >= 0
          ? Math.floor(archiveAfterIdleMs)
          : null
      const rec = {
        sessionId: sid,
        taskId: taskId || null,
        goalId: goalId || null,
        title: String(title || '').slice(0, 120),
        workspaceId: workspaceId || null,
        ephemeral: true,
        origin: 'amadeus-temp',
        routedModel: routedModel ? { ...routedModel } : null,
        routingReason: String(routingReason || ''),
        complexity,
        poolSource,
        rejectedRequestedModel: rejectedRequestedModel || null,
        archiveAfterIdleMs: explicitGrace,
        status: 'active',
        createdAt: ts,
        lastActivityAt: ts,
        completedAt: null,
        conclusionWritten: false,
        archivedAt: null,
        archiveReceipt: null,
      }
      records.set(sid, rec)
      while (records.size > 200) {
        const oldest = records.keys().next().value
        if (oldest === undefined) break
        records.delete(oldest)
      }
      pushAudit({ event: 'registered-ephemeral', sessionId: sid, taskId, goalId, routedModel, routingReason, archiveAfterIdleMs: explicitGrace })
      return rec
    },

    touchActivity(sessionId) {
      const rec = records.get(String(sessionId || '').trim())
      if (!rec) return null
      rec.lastActivityAt = now()
      rec.completedAt = null
      if (rec.status === 'archived' || rec.status === 'completed-retained') {
        rec.status = 'active'
        rec.archivedAt = null
      }
      saveToDisk()
      return rec
    },

    markCompleted(sessionId, { conclusionWritten = true } = {}) {
      const rec = records.get(String(sessionId || '').trim())
      if (!rec) return null
      const ts = now()
      rec.completedAt = ts
      rec.lastActivityAt = ts
      rec.conclusionWritten = Boolean(conclusionWritten)
      if (rec.status !== 'archived') rec.status = 'completed-retained'
      pushAudit({ event: 'completed-retained', sessionId: rec.sessionId, conclusionWritten: rec.conclusionWritten })
      return rec
    },

    isEphemeral(sessionId) {
      const rec = records.get(String(sessionId || '').trim())
      return Boolean(rec && rec.ephemeral === true && rec.origin === 'amadeus-temp')
    },

    get(sessionId) {
      return records.get(String(sessionId || '').trim()) || null
    },

    findByTaskOrGoal({ taskId = null, goalId = null } = {}) {
      for (const rec of records.values()) {
        if (taskId && rec.taskId === taskId) return rec
        if (goalId && rec.goalId === goalId) return rec
      }
      return null
    },

    async autoArchiveIfEligible({
      sessionId,
      conclusionWritten = false,
      needsHumanApproval = false,
      hasActiveReference = null,
      archiveAfterIdleMs = undefined,
      idleGraceMs = undefined,
      archiveFn,
      reason = 'ephemeral-completed-conclusion-persisted',
    } = {}) {
      const sid = String(sessionId || '').trim()
      if (!sid) {
        return { ok: false, archived: false, skipped: true, reason: 'missing-session-id' }
      }
      const rec = records.get(sid)
      if (!rec || rec.ephemeral !== true || rec.origin !== 'amadeus-temp') {
        pushAudit({ event: 'auto-archive-blocked', sessionId: sid, reason: 'user-owned-session-protected' })
        return { ok: true, archived: false, skipped: true, sessionId: sid, reason: 'user-owned-session-protected' }
      }
      if (rec.archivedAt) {
        return { ok: true, archived: true, alreadyArchived: true, sessionId: sid, record: rec }
      }
      if (needsHumanApproval) {
        pushAudit({ event: 'auto-archive-deferred', sessionId: sid, reason: 'needs-human-approval' })
        return { ok: true, archived: false, skipped: true, sessionId: sid, reason: 'needs-human-approval' }
      }
      const refLocked = typeof hasActiveReference === 'function' ? Boolean(hasActiveReference(sid, rec)) : Boolean(hasActiveReference)
      if (refLocked) {
        pushAudit({ event: 'auto-archive-blocked', sessionId: sid, reason: 'active-reference-protected' })
        return { ok: true, archived: false, skipped: true, sessionId: sid, reason: 'active-reference-protected' }
      }
      if (!conclusionWritten && !rec.conclusionWritten) {
        pushAudit({ event: 'auto-archive-deferred', sessionId: sid, reason: 'conclusion-not-written' })
        return { ok: true, archived: false, skipped: true, sessionId: sid, reason: 'conclusion-not-written' }
      }
      /* HF-1: Retain completed Amadeus sessions active during idle grace (default 30m) unless caller explicitly opted into archiveAfterIdleMs === 0! */
      const effectiveGraceMs =
        typeof archiveAfterIdleMs === 'number' && Number.isFinite(archiveAfterIdleMs) && archiveAfterIdleMs >= 0
          ? Math.floor(archiveAfterIdleMs)
          : typeof rec.archiveAfterIdleMs === 'number' && Number.isFinite(rec.archiveAfterIdleMs) && rec.archiveAfterIdleMs >= 0
            ? Math.floor(rec.archiveAfterIdleMs)
            : typeof idleGraceMs === 'number' && Number.isFinite(idleGraceMs) && idleGraceMs >= 0
              ? Math.floor(idleGraceMs)
              : defaultGraceMs
      const lastRefTs = Math.max(Number(rec.lastActivityAt) || 0, Number(rec.completedAt) || 0, Number(rec.createdAt) || 0)
      const idleElapsedMs = Math.max(0, now() - lastRefTs)
      if (effectiveGraceMs > 0 && idleElapsedMs < effectiveGraceMs) {
        if (!rec.completedAt) rec.completedAt = now()
        rec.conclusionWritten = true
        rec.status = 'completed-retained'
        pushAudit({
          event: 'auto-archive-retained-idle-grace',
          sessionId: sid,
          idleElapsedMs,
          effectiveGraceMs,
        })
        return {
          ok: true,
          archived: false,
          skipped: true,
          sessionId: sid,
          reason: 'idle-grace-retained',
          eligibleAfterMs: effectiveGraceMs - idleElapsedMs,
        }
      }
      return performArchiveNow({ rec, sid, archiveFn, reason })
    },

    async sweepIdleEphemeralSessions({
      hasActiveReference = null,
      idleGraceMs = undefined,
      archiveFn,
      reason = 'ephemeral-idle-grace-expired',
    } = {}) {
      const archivedSessionIds = []
      const retainedSessionIds = []
      for (const rec of [...records.values()]) {
        if (!rec || rec.archivedAt || !rec.completedAt) continue
        const res = await this.autoArchiveIfEligible({
          sessionId: rec.sessionId,
          conclusionWritten: Boolean(rec.conclusionWritten),
          needsHumanApproval: false,
          hasActiveReference,
          idleGraceMs,
          archiveFn,
          reason,
        })
        if (res.archived) archivedSessionIds.push(rec.sessionId)
        else retainedSessionIds.push(rec.sessionId)
      }
      return { ok: true, archivedSessionIds, retainedSessionIds }
    },

    snapshot() {
      return {
        defaultIdleGraceMs: defaultGraceMs,
        records: [...records.values()].slice(-50),
        auditLog: auditLog.slice(-40),
      }
    },
  }
}
