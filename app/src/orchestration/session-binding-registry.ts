/* Thin persistent SessionBindingRegistry for three canonical binding classes:
 *   - subject:primary
 *   - channel:<ch>:<thread> (supports idle hibernation & on-demand wake/resume)
 *   - topology:<topo>:<node> (preserved as 'completed' on finish, NEVER stealth-archived) */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type SessionBindingState = 'active' | 'hibernated' | 'completed' | 'archived'

export interface SessionBindingRecord {
  readonly bindingKey: string
  readonly sessionId: string
  readonly role: string
  readonly trustDomain: string
  readonly topologyId: string | null
  readonly nodeId: string | null
  readonly sessionTitle: string | null
  readonly state: SessionBindingState
  readonly createdAt: number
  readonly lastActiveAt: number
  /** Independent monotonic session generation (replaces stacked -v2-v2 suffixes). */
  readonly generation?: number
  /** Independent recovery revision counter for transparent failover tracking. */
  readonly recoveryRevision?: number
  /** Historical physical session IDs mapped into this stable logical binding key. */
  readonly legacyAliases?: readonly string[]
}

export interface UpsertSessionBindingInput {
  readonly bindingKey: string
  readonly sessionId: string
  readonly role?: string
  readonly trustDomain?: string
  readonly topologyId?: string | null
  readonly nodeId?: string | null
  readonly sessionTitle?: string | null
  readonly state?: SessionBindingState
  readonly nowMs?: number
  readonly generation?: number
  readonly recoveryRevision?: number
  readonly legacyAliases?: readonly string[]
}

export interface SessionBindingRegistryOptions {
  readonly filePath?: string | null
  readonly now?: () => number
}

export interface SessionBindingPersistenceHealth {
  readonly ok: boolean
  readonly corruptLocked: boolean
  readonly corruptBackupPath: string | null
  readonly recoveredFromBak: boolean
  readonly recoveredFromBakAt: number | null
  readonly lastPersistError: string | null
}

export interface SessionBindingRegistry {
  readonly filePath: string | null
  getPersistenceHealth(): SessionBindingPersistenceHealth
  acknowledgeCorruptBackupAndUnlock(): boolean
  upsert(input: UpsertSessionBindingInput): SessionBindingRecord
  get(bindingKey: string): SessionBindingRecord | undefined
  findBySessionId(sessionId: string): SessionBindingRecord | undefined
  list(filter?: {
    readonly state?: SessionBindingState
    readonly prefix?: string
    readonly topologyId?: string
  }): readonly SessionBindingRecord[]
  hibernate(bindingKey: string, nowMs?: number): SessionBindingRecord | null
  wake(
    bindingKey: string,
    resumeFn?: (sessionId: string) => Promise<unknown> | unknown,
    nowMs?: number,
  ): Promise<SessionBindingRecord | null>
  markCompleted(bindingKey: string, nowMs?: number): SessionBindingRecord | null
  remove(bindingKey: string): boolean
  dispose(): void
}

const VALID_STATES = new Set<SessionBindingState>(['active', 'hibernated', 'completed', 'archived'])

function normalizeState(raw: unknown, fallback: SessionBindingState): SessionBindingState {
  return typeof raw === 'string' && VALID_STATES.has(raw as SessionBindingState)
    ? (raw as SessionBindingState)
    : fallback
}

function freezeBinding(rec: SessionBindingRecord): SessionBindingRecord {
  return Object.freeze({
    ...rec,
    ...(Array.isArray(rec.legacyAliases) ? { legacyAliases: Object.freeze([...rec.legacyAliases]) } : {}),
  })
}

export function createSessionBindingRegistry(options: SessionBindingRegistryOptions = {}): SessionBindingRegistry {
  const filePath = typeof options.filePath === 'string' && options.filePath.trim() ? options.filePath.trim() : null
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const bindings = new Map<string, SessionBindingRecord>()
  let writeSeq = 0
  let corruptWriteLocked = false
  let corruptBackupPath: string | null = null
  let recoveredFromBak = false
  let recoveredFromBakAt: number | null = null
  let lastPersistError: string | null = null
  let corruptWarnedWrite = false

  const persist = (): void => {
    if (!filePath) return
    if (corruptWriteLocked) {
      if (!corruptWarnedWrite) {
        corruptWarnedWrite = true
        console.error(
          `[Amadeus][session-bindings] Refusing to overwrite corrupt snapshot "${filePath}" (backup preserved at "${corruptBackupPath}")`,
        )
      }
      return
    }
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const payload = JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: now(),
          bindings: [...bindings.values()].sort((a, b) => a.bindingKey.localeCompare(b.bindingKey)),
        },
        null,
        2,
      )
      writeSeq += 1
      const tmpPath = `${filePath}.tmp-${process.pid}-${writeSeq}`
      const bakPath = `${filePath}.bak`
      writeFileSync(tmpPath, payload, 'utf8')
      /* DS P2 #7: Keep a .bak copy of previous known-good bindings before Windows atomic replace. */
      if (existsSync(filePath)) {
        try {
          copyFileSync(filePath, bakPath)
        } catch {
          /* best-effort backup */
        }
      }
      let replaced = false
      let lastRenameErr: unknown = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          renameSync(tmpPath, filePath)
          replaced = true
          break
        } catch (err) {
          lastRenameErr = err
          if (attempt === 1 && existsSync(filePath)) {
            try {
              if (existsSync(bakPath)) unlinkSync(bakPath)
              renameSync(filePath, bakPath)
              renameSync(tmpPath, filePath)
              replaced = true
              break
            } catch (swapErr) {
              lastRenameErr = swapErr
            }
          }
        }
      }
      if (!replaced) {
        lastPersistError = lastRenameErr instanceof Error ? lastRenameErr.message : String(lastRenameErr || 'atomic-rename-failed')
        console.error(`[Amadeus][session-bindings] Atomic persist failed for "${filePath}": ${lastPersistError}`)
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath)
        } catch {
          /* ignore */
        }
        return
      }
      lastPersistError = null
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : String(err)
      console.error(`[Amadeus][session-bindings] Persist error for "${filePath}": ${lastPersistError}`)
    }
  }

  const hydrateBindingsFromParsed = (parsed: { bindings?: unknown[] }): void => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('corrupt-session-bindings: top-level value is not an object')
    }
    if (Array.isArray(parsed?.bindings)) {
      for (const raw of parsed.bindings) {
        if (!raw || typeof raw !== 'object') continue
        const r = raw as Record<string, unknown>
        const key = typeof r['bindingKey'] === 'string' ? r['bindingKey'].trim() : ''
        const sid = typeof r['sessionId'] === 'string' ? r['sessionId'].trim() : ''
        if (!key || !sid) continue
        const ts = now()
        bindings.set(
          key,
          freezeBinding({
            bindingKey: key,
            sessionId: sid,
            role: typeof r['role'] === 'string' && r['role'].trim() ? r['role'].trim() : 'generic',
            trustDomain:
              typeof r['trustDomain'] === 'string' && r['trustDomain'].trim() ? r['trustDomain'].trim() : 'local-trusted',
            topologyId: typeof r['topologyId'] === 'string' && r['topologyId'].trim() ? r['topologyId'].trim() : null,
            nodeId: typeof r['nodeId'] === 'string' && r['nodeId'].trim() ? r['nodeId'].trim() : null,
            sessionTitle:
              typeof r['sessionTitle'] === 'string' && r['sessionTitle'].trim() ? r['sessionTitle'].trim() : null,
            state: normalizeState(r['state'], 'active'),
            createdAt: typeof r['createdAt'] === 'number' && Number.isFinite(r['createdAt']) ? r['createdAt'] : ts,
            lastActiveAt:
              typeof r['lastActiveAt'] === 'number' && Number.isFinite(r['lastActiveAt']) ? r['lastActiveAt'] : ts,
            ...(typeof r['generation'] === 'number' && Number.isFinite(r['generation'])
              ? { generation: Math.max(0, Math.floor(r['generation'])) }
              : {}),
            ...(typeof r['recoveryRevision'] === 'number' && Number.isFinite(r['recoveryRevision'])
              ? { recoveryRevision: Math.max(0, Math.floor(r['recoveryRevision'])) }
              : {}),
            ...(Array.isArray(r['legacyAliases'])
              ? {
                  legacyAliases: [
                    ...new Set(
                      (r['legacyAliases'] as unknown[])
                        .map((a) => (typeof a === 'string' ? a.trim() : ''))
                        .filter(Boolean),
                    ),
                  ],
                }
              : {}),
          }),
        )
      }
    }
  }

  const tryHydrateBindingsFromBak = (): boolean => {
    if (!filePath) return false
    const bakPath = `${filePath}.bak`
    if (!existsSync(bakPath)) return false
    try {
      const bakParsed = JSON.parse(readFileSync(bakPath, 'utf8')) as { bindings?: unknown[] }
      bindings.clear()
      hydrateBindingsFromParsed(bakParsed)
      return true
    } catch {
      return false
    }
  }

  if (filePath && existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { bindings?: unknown[] }
      hydrateBindingsFromParsed(parsed)
    } catch (loadErr) {
      /* DS P2 #7 + Power-outage self-healing: ALWAYS preserve corrupt copy to <file>.corrupt.<ts>;
       * auto-recover from healthy .bak when available; lock overwrite ONLY when no healthy .bak exists. */
      const errMsg = loadErr instanceof Error ? loadErr.message : String(loadErr)
      const backup = `${filePath}.corrupt.${now()}`
      try {
        copyFileSync(filePath, backup)
        corruptBackupPath = backup
      } catch {
        corruptBackupPath = filePath
      }
      if (tryHydrateBindingsFromBak()) {
        recoveredFromBak = true
        recoveredFromBakAt = now()
        corruptWriteLocked = false
        lastPersistError = null
        console.error(
          `[Amadeus][session-bindings] CORRUPT JSON DETECTED in "${filePath}" (${errMsg}). Corrupt copy preserved at "${corruptBackupPath}"; auto-recovered ${bindings.size} binding(s) from healthy ".bak" and restored primary snapshot.`,
        )
        persist()
      } else {
        corruptWriteLocked = true
        lastPersistError = `corrupt-json-load:${errMsg}`
        console.error(
          `[Amadeus][session-bindings] CORRUPT JSON DETECTED in "${filePath}" (${errMsg}) with no healthy ".bak". Backup saved to "${corruptBackupPath}"; overwrite locked until explicit recovery.`,
        )
      }
    }
  } else if (filePath && !existsSync(filePath) && tryHydrateBindingsFromBak()) {
    recoveredFromBak = true
    recoveredFromBakAt = now()
    corruptWriteLocked = false
    lastPersistError = null
    console.warn(
      `[Amadeus][session-bindings] Primary snapshot "${filePath}" missing on boot; auto-recovered ${bindings.size} binding(s) from healthy ".bak".`,
    )
    persist()
  }

  return {
    filePath,
    getPersistenceHealth(): SessionBindingPersistenceHealth {
      return Object.freeze({
        ok: !corruptWriteLocked && lastPersistError === null,
        corruptLocked: corruptWriteLocked,
        corruptBackupPath,
        recoveredFromBak,
        recoveredFromBakAt,
        lastPersistError,
      })
    },
    acknowledgeCorruptBackupAndUnlock(): boolean {
      if (!corruptWriteLocked) return false
      corruptWriteLocked = false
      corruptWarnedWrite = false
      lastPersistError = null
      persist()
      return true
    },
    upsert(input: UpsertSessionBindingInput): SessionBindingRecord {
      const key = String(input.bindingKey || '').trim()
      const sid = String(input.sessionId || '').trim()
      if (!key || !sid) throw new Error('SessionBindingRegistry.upsert requires non-empty bindingKey and sessionId')
      const prev = bindings.get(key)
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      const rec = freezeBinding({
        bindingKey: key,
        sessionId: sid,
        role: typeof input.role === 'string' && input.role.trim() ? input.role.trim() : (prev?.role ?? 'generic'),
        trustDomain:
          typeof input.trustDomain === 'string' && input.trustDomain.trim()
            ? input.trustDomain.trim()
            : (prev?.trustDomain ?? 'local-trusted'),
        topologyId:
          input.topologyId !== undefined
            ? input.topologyId
              ? String(input.topologyId).trim()
              : null
            : (prev?.topologyId ?? null),
        nodeId:
          input.nodeId !== undefined ? (input.nodeId ? String(input.nodeId).trim() : null) : (prev?.nodeId ?? null),
        sessionTitle:
          input.sessionTitle !== undefined
            ? input.sessionTitle
              ? String(input.sessionTitle).trim().slice(0, 120)
              : null
            : (prev?.sessionTitle ?? null),
        state: normalizeState(input.state, prev?.state ?? 'active'),
        createdAt: prev?.createdAt ?? ts,
        lastActiveAt: ts,
        ...(typeof input.generation === 'number' && Number.isFinite(input.generation)
          ? { generation: Math.max(0, Math.floor(input.generation)) }
          : prev?.generation !== undefined
            ? { generation: prev.generation }
            : {}),
        ...(typeof input.recoveryRevision === 'number' && Number.isFinite(input.recoveryRevision)
          ? { recoveryRevision: Math.max(0, Math.floor(input.recoveryRevision)) }
          : prev?.recoveryRevision !== undefined
            ? { recoveryRevision: prev.recoveryRevision }
            : {}),
        ...(Array.isArray(input.legacyAliases) || Array.isArray(prev?.legacyAliases)
          ? {
              legacyAliases: [
                ...new Set([
                  ...(prev?.legacyAliases ?? []),
                  ...(Array.isArray(input.legacyAliases)
                    ? input.legacyAliases.map((a) => String(a || '').trim()).filter(Boolean)
                    : []),
                ]),
              ],
            }
          : {}),
      })
      bindings.set(key, rec)
      persist()
      return rec
    },
    get(bindingKey: string): SessionBindingRecord | undefined {
      return bindings.get(String(bindingKey || '').trim())
    },
    findBySessionId(sessionId: string): SessionBindingRecord | undefined {
      const sid = String(sessionId || '').trim()
      if (!sid) return undefined
      for (const rec of bindings.values()) {
        if (rec.sessionId === sid) return rec
      }
      return undefined
    },
    list(filter?): readonly SessionBindingRecord[] {
      let arr = [...bindings.values()]
      if (filter?.state) arr = arr.filter((r) => r.state === filter.state)
      if (filter?.prefix) arr = arr.filter((r) => r.bindingKey.startsWith(filter.prefix!))
      if (filter?.topologyId) arr = arr.filter((r) => r.topologyId === filter.topologyId)
      return Object.freeze(arr.sort((a, b) => b.lastActiveAt - a.lastActiveAt))
    },
    hibernate(bindingKey: string, nowMs?: number): SessionBindingRecord | null {
      const key = String(bindingKey || '').trim()
      const prev = bindings.get(key)
      if (!prev) return null
      const next = freezeBinding({
        ...prev,
        state: 'hibernated',
        lastActiveAt: typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now(),
      })
      bindings.set(key, next)
      persist()
      return next
    },
    async wake(
      bindingKey: string,
      resumeFn?: (sessionId: string) => Promise<unknown> | unknown,
      nowMs?: number,
    ): Promise<SessionBindingRecord | null> {
      const key = String(bindingKey || '').trim()
      const prev = bindings.get(key)
      if (!prev) return null
      if (typeof resumeFn === 'function') {
        await resumeFn(prev.sessionId)
      }
      const next = freezeBinding({
        ...prev,
        state: 'active',
        lastActiveAt: typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now(),
      })
      bindings.set(key, next)
      persist()
      return next
    },
    markCompleted(bindingKey: string, nowMs?: number): SessionBindingRecord | null {
      const key = String(bindingKey || '').trim()
      const prev = bindings.get(key)
      if (!prev) return null
      /* Strictly NEVER stealth-archive on completion; keep state='completed' visible and observable. */
      const next = freezeBinding({
        ...prev,
        state: 'completed',
        lastActiveAt: typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : now(),
      })
      bindings.set(key, next)
      persist()
      return next
    },
    remove(bindingKey: string): boolean {
      const deleted = bindings.delete(String(bindingKey || '').trim())
      if (deleted) persist()
      return deleted
    },
    dispose(): void {
      bindings.clear()
    },
  }
}
