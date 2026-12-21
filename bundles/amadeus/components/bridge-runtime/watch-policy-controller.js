/* Spec 026 · G1 (IR-2A): Scoped Watch Policy Controller extracted from studio-bridge.js
 * to keep studio-bridge.js a slim transport shell (<15,200 lines) while enforcing explicit
 * watch scopes, bounded in-memory Maps, expiry enforcement, and legacy policy quarantine. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const DEFAULT_WATCH_POLICY_TTL_MS = 24 * 3600_000
const MAX_WATCH_POLICIES = 64
const MAX_QUARANTINED_POLICIES = 64

export function createWatchPolicyController({
  amadeus,
  filePath = null,
  redactSecretTokens = (s) => String(s || ''),
  listDshTasksSafe = () => [],
  broadcastState = () => {},
} = {}) {
  const watchPolicies = new Map()
  const quarantinedWatchPolicies = []

  const pruneWatchPoliciesMap = () => {
    while (watchPolicies.size > MAX_WATCH_POLICIES) {
      const oldestKey = watchPolicies.keys().next().value
      if (oldestKey === undefined) break
      watchPolicies.delete(oldestKey)
    }
  }

  const loadSafe = () => {
    if (!filePath) return
    try {
      if (!existsSync(filePath)) return
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      const list = Array.isArray(parsed?.policies) ? parsed.policies : []
      const existingQuarantined = Array.isArray(parsed?.quarantined) ? parsed.quarantined : []
      for (const q of existingQuarantined) {
        if (q && typeof q === 'object') quarantinedWatchPolicies.push(q)
      }
      const now = Date.now()
      if (typeof amadeus?.migrateLegacyWatchPolicies === 'function') {
        const report = amadeus.migrateLegacyWatchPolicies(list, now)
        for (const q of report.quarantined || []) quarantinedWatchPolicies.push(q)
        for (const item of report.active || []) {
          watchPolicies.set(item.targetSessionId, {
            ...item,
            realtimeAttached: false,
            attachSource: null,
            recentReports: Array.isArray(item.recentReports) ? [...item.recentReports].slice(-12) : [],
          })
        }
      } else {
        for (const item of list) {
          if (!item || typeof item !== 'object') continue
          const sid = typeof item.targetSessionId === 'string' ? item.targetSessionId.trim() : ''
          const hasScope = item.scope && typeof item.scope === 'object'
          const exp = typeof item.expiresAt === 'number' && Number.isFinite(item.expiresAt) ? item.expiresAt : null
          if (!sid || !hasScope || exp === null || exp <= now || (sid === 'global' && item.scope?.explicitGlobal !== true)) {
            quarantinedWatchPolicies.push({
              targetSessionId: sid || '(missing)',
              sessionTitle: typeof item.sessionTitle === 'string' ? item.sessionTitle : null,
              naturalDirective: String(item.naturalDirective || '').slice(0, 1000),
              status: 'quarantined-legacy',
              quarantineReason: !sid
                ? 'missing-target-session-id'
                : !hasScope
                  ? 'missing-explicit-scope'
                  : exp === null
                    ? 'missing-expires-at'
                    : 'expired-or-unscoped-global',
              originalUpdatedAt: Number(item.updatedAt) || null,
              quarantinedAt: now,
            })
            continue
          }
          watchPolicies.set(sid, {
            targetSessionId: sid,
            sessionTitle: typeof item.sessionTitle === 'string' ? item.sessionTitle : null,
            naturalDirective: String(item.naturalDirective || '').slice(0, 1000),
            cadenceMode: item.cadenceMode === 'realtime-watch' ? 'realtime-watch' : 'ambient-low-friction',
            scope: item.scope,
            expiresAt: exp,
            revision: Number(item.revision) || 1,
            commitmentId: typeof item.commitmentId === 'string' ? item.commitmentId : null,
            realtimeAttached: false,
            attachSource: null,
            active: item.active !== false,
            updatedAt: Number(item.updatedAt) || now,
            recentReports: Array.isArray(item.recentReports) ? item.recentReports.slice(-12) : [],
          })
        }
      }
      pruneWatchPoliciesMap()
      if (quarantinedWatchPolicies.length > MAX_QUARANTINED_POLICIES) {
        quarantinedWatchPolicies.splice(0, quarantinedWatchPolicies.length - MAX_QUARANTINED_POLICIES)
      }
    } catch {}
  }

  const saveSafe = () => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const payload = {
        schemaVersion: 2,
        updatedAt: Date.now(),
        policies: [...watchPolicies.values()].slice(-MAX_WATCH_POLICIES),
        quarantined: quarantinedWatchPolicies.slice(-MAX_QUARANTINED_POLICIES),
      }
      writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8')
    } catch {}
  }

  loadSafe()

  const listSnapshot = () => {
    const now = Date.now()
    return [...watchPolicies.values()].map((p) => ({
      targetSessionId: p.targetSessionId,
      sessionTitle: p.sessionTitle,
      naturalDirective: p.naturalDirective,
      cadenceMode: p.cadenceMode,
      scope: p.scope || null,
      expiresAt: p.expiresAt || null,
      expired: Boolean(p.expiresAt && p.expiresAt <= now),
      revision: p.revision || 1,
      commitmentId: p.commitmentId || null,
      realtimeAttached: Boolean(p.realtimeAttached),
      attachSource: p.attachSource,
      active: Boolean(p.active && (!p.expiresAt || p.expiresAt > now)),
      updatedAt: p.updatedAt,
      recentReportCount: Array.isArray(p.recentReports) ? p.recentReports.length : 0,
    }))
  }

  const listQuarantined = () => quarantinedWatchPolicies.slice(-32)

  const upsert = ({
    targetSessionId = '',
    sessionTitle = null,
    cadenceMode = 'realtime-watch',
    naturalDirective = '',
    active = true,
    explicitGlobal = false,
    expiresAt = null,
    ttlMs = DEFAULT_WATCH_POLICY_TTL_MS,
    commitmentId = null,
    scope = null,
  } = {}) => {
    const rawSid = String(targetSessionId || '').trim()
    if (!rawSid || (rawSid === 'global' && explicitGlobal !== true)) {
      return {
        ok: false,
        action: 'update_watch_policy',
        sessionId: rawSid || null,
        realtimeAttached: false,
        code: 'scope-required',
        error: 'Watch 策略必须明确绑定目标 targetSessionId（严禁省略目标静默升级为 global）',
        summary: '未指定明确作用域目标，拒绝静默升级为全局观测策略。',
      }
    }
    const sid = rawSid
    const now = Date.now()
    if (expiresAt !== null && expiresAt !== undefined) {
      if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now) {
        return {
          ok: false,
          action: 'update_watch_policy',
          sessionId: sid,
          realtimeAttached: false,
          code: 'expired',
          error: 'Watch 策略的 expiresAt 已过期或无效',
          summary: '观测策略已过期，拒绝写入。',
        }
      }
    }
    const resolvedExpiresAt =
      typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > now
        ? expiresAt
        : now + Math.max(60_000, Number(ttlMs) || DEFAULT_WATCH_POLICY_TTL_MS)
    const resolvedScope =
      scope && typeof scope === 'object'
        ? { ...scope, explicitGlobal: sid === 'global' ? true : Boolean(scope.explicitGlobal) }
        : {
            kind: sid === 'global' ? 'global' : 'session',
            principalId: 'local-user',
            targetSessionId: sid === 'global' ? null : sid,
            ...(sid === 'global' ? { explicitGlobal: true } : {}),
            ...(commitmentId ? { commitmentId } : {}),
            expiresAt: resolvedExpiresAt,
          }
    const cleanDir = redactSecretTokens(String(naturalDirective || '').trim()).slice(0, 1000)
    if (!cleanDir) {
      return {
        ok: false,
        action: 'update_watch_policy',
        sessionId: sid,
        realtimeAttached: false,
        code: 'empty-directive',
        error: 'naturalDirective 不能为空',
        summary: '未提供有效的观测指令，未能更新会话观测策略。',
      }
    }
    const normalizedMode = cadenceMode === 'realtime-watch' ? 'realtime-watch' : 'ambient-low-friction'
    let realtimeAttached = false
    let attachSource = null
    if (active) {
      if (sid === 'global') {
        const knownSessions = listDshTasksSafe().map((t) => t.sessionId)
        if (typeof amadeus?.attachSessionRealtimeWatch === 'function') {
          if (knownSessions.length > 0) {
            for (const ks of knownSessions.slice(0, 8)) {
              const r = amadeus.attachSessionRealtimeWatch(ks)
              if (r?.realtimeAttached) {
                realtimeAttached = true
                attachSource = r.source || 'session-event-bus'
              }
            }
          }
          if (!realtimeAttached) {
            const probe = amadeus.attachSessionRealtimeWatch('__global_probe__')
            if (probe?.realtimeAttached) {
              realtimeAttached = true
              attachSource = probe.source || 'session-event-bus'
              amadeus.detachSessionRealtimeWatch?.('__global_probe__')
            } else {
              return {
                ok: false,
                action: 'update_watch_policy',
                sessionId: sid,
                realtimeAttached: false,
                code: probe?.code || 'unsupported',
                error: probe?.reason || '宿主未暴露实时会话观测接缝',
                summary: `无法挂载全局实时观测流：${probe?.reason || '宿主不支持'}`,
              }
            }
          }
        } else {
          return {
            ok: false,
            action: 'update_watch_policy',
            sessionId: sid,
            realtimeAttached: false,
            code: 'unsupported',
            error: 'attachSessionRealtimeWatch unavailable',
            summary: '当前宿主未提供实时会话事件订阅能力，无法开启实时盯盘。',
          }
        }
      } else {
        if (typeof amadeus?.attachSessionRealtimeWatch !== 'function') {
          return {
            ok: false,
            action: 'update_watch_policy',
            sessionId: sid,
            realtimeAttached: false,
            code: 'unsupported',
            error: 'attachSessionRealtimeWatch unavailable',
            summary: `无法绑定会话 ${sid} 的实时观测流：宿主接口不可用。`,
          }
        }
        const attachRes = amadeus.attachSessionRealtimeWatch(sid)
        if (!attachRes || !attachRes.ok || !attachRes.realtimeAttached) {
          return {
            ok: false,
            action: 'update_watch_policy',
            sessionId: sid,
            realtimeAttached: false,
            code: attachRes?.code || 'attach-failed',
            error: attachRes?.reason || 'attachSessionRealtimeWatch failed',
            summary: `未能绑定会话 ${sid} 的实时观测流：${attachRes?.reason || '挂载失败'}`,
          }
        }
        realtimeAttached = true
        attachSource = attachRes.source || 'session-event-bus'
      }
    } else if (sid !== 'global' && typeof amadeus?.detachSessionRealtimeWatch === 'function') {
      amadeus.detachSessionRealtimeWatch(sid)
    }

    const prev = watchPolicies.get(sid)
    const nextPolicy = {
      targetSessionId: sid,
      sessionTitle: typeof sessionTitle === 'string' && sessionTitle.trim() ? sessionTitle.trim() : prev?.sessionTitle || null,
      naturalDirective: cleanDir,
      cadenceMode: normalizedMode,
      scope: resolvedScope,
      expiresAt: resolvedExpiresAt,
      revision: (Number(prev?.revision) || 0) + 1,
      commitmentId: typeof commitmentId === 'string' && commitmentId.trim() ? commitmentId.trim() : prev?.commitmentId || null,
      realtimeAttached,
      attachSource,
      active: Boolean(active),
      updatedAt: now,
      recentReports: prev?.recentReports ? [...prev.recentReports].slice(-12) : [],
    }
    watchPolicies.set(sid, nextPolicy)
    pruneWatchPoliciesMap()
    saveSafe()

    if (typeof amadeus?.publishSharedWorkspaceFact === 'function') {
      try {
        amadeus.publishSharedWorkspaceFact({
          originSessionId: sid === 'global' ? undefined : sid,
          title: `WatchPolicy:${nextPolicy.sessionTitle || sid}`.slice(0, 64),
          summary: `[mode=${normalizedMode}|attached=${realtimeAttached}] ${cleanDir}`.slice(0, 320),
        })
      } catch {}
    }
    broadcastState()
    return {
      ok: true,
      action: 'update_watch_policy',
      sessionId: sid,
      sessionTitle: nextPolicy.sessionTitle,
      cadenceMode: normalizedMode,
      naturalDirective: cleanDir,
      realtimeAttached,
      attachSource,
      receiptKind: 'control-applied',
      policy: nextPolicy,
      summary: `已真实更新${sid === 'global' ? '全局' : `会话「${nextPolicy.sessionTitle || sid}」`}观测契约（realtimeAttached=${realtimeAttached}，cadenceMode=${normalizedMode}，策略：${cleanDir.slice(0, 120)}）。`,
    }
  }

  const remove = (targetSessionId) => {
    const sid = String(targetSessionId || '').trim()
    if (!sid || !watchPolicies.has(sid)) return { ok: false, removed: false, sessionId: sid }
    watchPolicies.delete(sid)
    if (sid !== 'global' && typeof amadeus?.detachSessionRealtimeWatch === 'function') {
      amadeus.detachSessionRealtimeWatch(sid)
    }
    saveSafe()
    broadcastState()
    return { ok: true, removed: true, sessionId: sid }
  }

  const resolveEffective = (sessionId, nowMs = Date.now()) => {
    const sid = String(sessionId || '').trim()
    if (sid && watchPolicies.has(sid)) {
      const p = watchPolicies.get(sid)
      if (p && p.active && (!p.expiresAt || p.expiresAt > nowMs)) return p
    }
    if (watchPolicies.has('global')) {
      const g = watchPolicies.get('global')
      if (g && g.active && g.scope?.explicitGlobal === true && (!g.expiresAt || g.expiresAt > nowMs)) return g
    }
    return null
  }

  return {
    watchPolicies,
    quarantinedWatchPolicies,
    saveSafe,
    listSnapshot,
    listQuarantined,
    upsert,
    remove,
    resolveEffective,
  }
}
