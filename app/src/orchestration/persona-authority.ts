/* Spec 026 · G6: Single Authoritative Persona Service (`PersonaAuthority`)
 * bridged with Stage D `PHASE-Tree` resistance layers, uncapped prompt storage,
 * versioned cache-stable prefix composition (0 extra LLM calls), and mechanically
 * bounded channel/instance style overrides.
 *
 * Guarantees (100% problem-agnostic, R-1 ~ R-6):
 *  - Single authoritative persona source shared by foreground, multi-instance channel,
 *    and headless fallback language paths (zero drift across model switches).
 *  - `identity` resistance layer requires explicit human authorization (`authorizedByHuman: true`).
 *  - `persona` resistance layer requires human authorization OR >= 2 unique non-empty evidence IDs.
 *  - Uncapped prompt storage (up to safe 131,072-char ceiling; zero legacy 220/256/600 truncation).
 *  - Stable static prefix cached by `(personaRevision, channelId, instanceId, trustDomain, ...)`
 *    with dynamic context/timestamps/overlays strictly isolated to `dynamicTail`.
 *  - Mechanical R-5 non-overridable invariants & secret scanning on ALL inputs (constructor,
 *    updates, overrides, overlays, `renderedStaticOverride`, and `toneHint`).
 */
import { createHash } from 'node:crypto'
import type { Id } from './ir.ts'
import type { PhaseTreeStore } from '../memory/phase-tree-and-reflector.ts'

export const MAX_SAFE_PERSONA_CHARS = 131_072
const MAX_PREFIX_CACHE_ENTRIES = 128
const MAX_OVERLAY_CUES = 128

export const PERSONA_SECRET_RE =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{16,}\b|\bsk-[A-Za-z0-9_-]{12,}\b|\bBearer\s+[A-Za-z0-9._-]{16,}|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret)\s*[:=]\s*[^\s,;"'）】]+)/i

const FORBIDDEN_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'subjectIdentity',
  'overrideIdentity',
  'identity',
  'facts',
  'overrideFacts',
  'permissions',
  'overridePermissions',
  'audience',
  'overrideAudience',
  'speechIntent',
  'overrideSpeechIntent',
  'controlState',
  'overrideControlState',
  'redaction',
  'disableRedaction',
  'secret',
])

const ALLOWED_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'toneHint',
  'brevityHint',
  'formality',
  'extraStyleSuffix',
  'allowAvatarTags',
])

const VALID_FORMALITY_VALUES: ReadonlySet<string> = new Set(['casual', 'natural', 'neutral', 'formal'])

export interface PersonaStyleOverride {
  readonly toneHint?: string
  readonly brevityHint?: string
  readonly formality?: 'casual' | 'natural' | 'neutral' | 'formal'
  readonly extraStyleSuffix?: string
  readonly allowAvatarTags?: boolean
}

export interface PersonaOverlayCue {
  readonly scopeKey: string
  readonly layer: 'session' | 'moment'
  readonly note: string
  readonly expiresAt: number
}

export interface PersonaAuthoritySnapshot {
  readonly subjectIdentity: Id
  readonly personaName: string
  readonly basePrompt: string
  readonly personaRevision: number
  readonly identityRevision: number
  readonly updatedAt: number
  readonly channelOverrideCount: number
  readonly instanceOverrideCount: number
  readonly activeOverlayCount: number
}

export interface ComposeSystemPrefixInput {
  readonly channelId?: string
  readonly instanceId?: string
  readonly trustDomain?: string
  readonly audience?: string
  readonly speechLanguage?: string
  readonly toneHint?: string
  readonly allowAvatarTags?: boolean
  readonly renderedStaticOverride?: string
  readonly dynamicContext?: string
  readonly speechIntentNote?: string
  readonly nowMs?: number
}

export interface ComposeSystemPrefixResult {
  readonly ok: true
  readonly personaRevision: number
  readonly identityRevision: number
  readonly prefixCacheKey: string
  readonly prefixHash: string
  readonly subjectIdentity: Id
  readonly personaName: string
  readonly staticPrefix: string
  readonly dynamicTail: string
  readonly fullSystemPrompt: string
  readonly allowAvatarTags: boolean
  readonly cacheHit: boolean
  readonly extraLlmCalls: 0
}

export interface PersonaAuthorityOptions {
  readonly subjectIdentity: Id
  readonly personaName?: string
  readonly basePrompt?: string
  readonly phaseTree?: PhaseTreeStore | null
  readonly getPhaseTree?: () => Promise<PhaseTreeStore | null> | PhaseTreeStore | null
  readonly now?: () => number
}

export interface PersonaAuthority {
  getSnapshot(): PersonaAuthoritySnapshot
  updateIdentity(input: {
    readonly subjectIdentity: Id
    readonly authorizedByHuman: boolean
    readonly nowMs?: number
  }): Promise<{ readonly ok: boolean; readonly code: 'ok' | 'identity-requires-human-authorization' | 'secret-prohibited' | 'invalid-input' }>
  updateBasePersona(input: {
    readonly personaName?: string
    readonly basePrompt?: string
    readonly authorizedByHuman?: boolean
    readonly evidenceRecordIds?: readonly string[]
    readonly nowMs?: number
  }): Promise<{
    readonly ok: boolean
    readonly code: 'ok' | 'persona-requires-evidence' | 'secret-prohibited' | 'payload-too-large'
    readonly personaRevision: number
  }>
  setChannelOverride(
    channelId: string,
    override: PersonaStyleOverride,
  ): { readonly ok: boolean; readonly code: 'ok' | 'override-forbidden-invariant' | 'secret-prohibited' | 'invalid-input'; readonly reason: string }
  setInstanceOverride(
    instanceId: string,
    override: PersonaStyleOverride,
  ): { readonly ok: boolean; readonly code: 'ok' | 'override-forbidden-invariant' | 'secret-prohibited' | 'invalid-input'; readonly reason: string }
  clearChannelOverride(channelId: string): boolean
  clearInstanceOverride(instanceId: string): boolean
  setOverlayCue(input: {
    readonly scopeKey: string
    readonly layer: 'session' | 'moment'
    readonly note: string
    readonly ttlMs?: number
    readonly nowMs?: number
  }): { readonly ok: boolean; readonly code: 'ok' | 'secret-prohibited' | 'invalid-input' }
  composeSystemPrefix(input?: ComposeSystemPrefixInput): ComposeSystemPrefixResult
}

const LOCAL_DOMAINS: ReadonlySet<string> = new Set([
  'local',
  'local-private',
  'local-foreground',
  'local-trusted',
  'local-owner',
  'local-host',
  'owner-local',
  'owner',
])

const isLocalDomain = (td: string | undefined): boolean =>
  LOCAL_DOMAINS.has(String(td || '').trim().toLowerCase())

function validateOverride(
  raw: PersonaStyleOverride | null | undefined,
):
  | { readonly ok: true; readonly sanitized: PersonaStyleOverride }
  | { readonly ok: false; readonly code: 'override-forbidden-invariant' | 'secret-prohibited' | 'invalid-input'; readonly reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalid-input', reason: 'override must be a plain object' }
  }
  const obj = raw as Record<string, unknown>
  const keys = Object.keys(obj)
  if (keys.length === 0) {
    return { ok: false, code: 'invalid-input', reason: 'override must declare at least one valid style field' }
  }
  for (const key of keys) {
    if (FORBIDDEN_OVERRIDE_KEYS.has(key) || !ALLOWED_OVERRIDE_KEYS.has(key)) {
      return {
        ok: false,
        code: 'override-forbidden-invariant',
        reason: `override key "${key}" violates non-overridable persona/security invariants`,
      }
    }
  }
  if (obj.toneHint !== undefined && typeof obj.toneHint !== 'string') {
    return { ok: false, code: 'invalid-input', reason: 'toneHint must be a string' }
  }
  if (obj.brevityHint !== undefined && typeof obj.brevityHint !== 'string') {
    return { ok: false, code: 'invalid-input', reason: 'brevityHint must be a string' }
  }
  if (obj.extraStyleSuffix !== undefined && typeof obj.extraStyleSuffix !== 'string') {
    return { ok: false, code: 'invalid-input', reason: 'extraStyleSuffix must be a string' }
  }
  if (obj.allowAvatarTags !== undefined && typeof obj.allowAvatarTags !== 'boolean') {
    return { ok: false, code: 'invalid-input', reason: 'allowAvatarTags must be a boolean' }
  }
  if (obj.formality !== undefined && (typeof obj.formality !== 'string' || !VALID_FORMALITY_VALUES.has(obj.formality))) {
    return { ok: false, code: 'invalid-input', reason: 'formality must be casual | natural | neutral | formal' }
  }
  const fieldsToScan = [obj.toneHint, obj.brevityHint, obj.extraStyleSuffix]
  for (const val of fieldsToScan) {
    if (typeof val === 'string' && PERSONA_SECRET_RE.test(val)) {
      return {
        ok: false,
        code: 'secret-prohibited',
        reason: 'override text contains prohibited secret or credential material',
      }
    }
  }
  const out: {
    toneHint?: string
    brevityHint?: string
    formality?: 'casual' | 'natural' | 'neutral' | 'formal'
    extraStyleSuffix?: string
    allowAvatarTags?: boolean
  } = {}
  if (typeof obj.toneHint === 'string' && obj.toneHint.trim()) out.toneHint = obj.toneHint.trim().slice(0, 240)
  if (typeof obj.brevityHint === 'string' && obj.brevityHint.trim()) out.brevityHint = obj.brevityHint.trim().slice(0, 240)
  if (typeof obj.formality === 'string' && VALID_FORMALITY_VALUES.has(obj.formality)) {
    out.formality = obj.formality as 'casual' | 'natural' | 'neutral' | 'formal'
  }
  if (typeof obj.extraStyleSuffix === 'string' && obj.extraStyleSuffix.trim()) {
    out.extraStyleSuffix = obj.extraStyleSuffix.trim().slice(0, 4096)
  }
  if (typeof obj.allowAvatarTags === 'boolean') out.allowAvatarTags = obj.allowAvatarTags
  if (Object.keys(out).length === 0) {
    return { ok: false, code: 'invalid-input', reason: 'override contains no non-empty style fields' }
  }
  return { ok: true, sanitized: Object.freeze(out) }
}

const stripProhibitedSecrets = (text: string): string =>
  PERSONA_SECRET_RE.test(text) ? '' : text

export function createPersonaAuthority(options: PersonaAuthorityOptions): PersonaAuthority {
  const now = options.now ?? (() => Date.now())
  const initIdentity = stripProhibitedSecrets(String(options.subjectIdentity || 'amadeus').trim()) || 'amadeus'
  const initName = stripProhibitedSecrets(String(options.personaName || initIdentity).trim()).slice(0, 128) || initIdentity
  const initPromptRaw = String(options.basePrompt || '').trim().slice(0, MAX_SAFE_PERSONA_CHARS)
  let subjectIdentity = initIdentity
  let personaName = initName
  let basePrompt = stripProhibitedSecrets(initPromptRaw)
  let personaRevision = 1
  let identityRevision = 1
  let updatedAt = now()

  const channelOverrides = new Map<string, PersonaStyleOverride>()
  const instanceOverrides = new Map<string, PersonaStyleOverride>()
  const overlays = new Map<string, PersonaOverlayCue>()
  const prefixCache = new Map<string, { readonly staticPrefix: string; readonly prefixHash: string; readonly allowAvatarTags: boolean }>()

  const resolvePhaseTree = async (): Promise<PhaseTreeStore | null> => {
    if (options.phaseTree) return options.phaseTree
    if (typeof options.getPhaseTree === 'function') {
      try {
        return await options.getPhaseTree()
      } catch {
        return null
      }
    }
    return null
  }

  const pruneExpiredOverlays = (ts: number): void => {
    for (const [k, cue] of overlays.entries()) {
      if (cue.expiresAt <= ts) overlays.delete(k)
    }
  }

  return {
    getSnapshot() {
      pruneExpiredOverlays(now())
      return Object.freeze({
        subjectIdentity,
        personaName,
        basePrompt,
        personaRevision,
        identityRevision,
        updatedAt,
        channelOverrideCount: channelOverrides.size,
        instanceOverrideCount: instanceOverrides.size,
        activeOverlayCount: overlays.size,
      })
    },

    async updateIdentity(input) {
      if (!input.authorizedByHuman) {
        return Object.freeze({ ok: false, code: 'identity-requires-human-authorization' })
      }
      const nextId = String(input.subjectIdentity || '').trim()
      if (!nextId) {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      if (PERSONA_SECRET_RE.test(nextId)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited' })
      }
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      subjectIdentity = nextId.slice(0, 128)
      identityRevision += 1
      personaRevision += 1
      updatedAt = ts
      prefixCache.clear()
      const pt = await resolvePhaseTree()
      if (pt) {
        await pt
          .upsertNode({
            nodeId: `identity:${subjectIdentity}`,
            layer: 'identity',
            subjectId: subjectIdentity,
            key: 'subject-identity',
            summary: `Authoritative subject identity: ${subjectIdentity} (${personaName})`,
            pinned: true,
            authorizedByHuman: true,
            evidenceRecordIds: ['human-identity-update'],
            nowMs: ts,
          })
          .catch(() => {})
      }
      return Object.freeze({ ok: true, code: 'ok' })
    },

    async updateBasePersona(input) {
      /* Deduplicate & trim evidence IDs so duplicate/whitespace entries NEVER bypass >=2 resistance rule! */
      const evIds = Array.isArray(input.evidenceRecordIds)
        ? [...new Set(input.evidenceRecordIds.map((x) => String(x || '').trim()).filter(Boolean))]
        : []
      if (!input.authorizedByHuman && evIds.length < 2) {
        return Object.freeze({ ok: false, code: 'persona-requires-evidence', personaRevision })
      }
      if (typeof input.basePrompt === 'string') {
        if (input.basePrompt.length > MAX_SAFE_PERSONA_CHARS) {
          return Object.freeze({ ok: false, code: 'payload-too-large', personaRevision })
        }
        if (PERSONA_SECRET_RE.test(input.basePrompt)) {
          return Object.freeze({ ok: false, code: 'secret-prohibited', personaRevision })
        }
      }
      if (typeof input.personaName === 'string' && PERSONA_SECRET_RE.test(input.personaName)) {
        return Object.freeze({ ok: false, code: 'secret-prohibited', personaRevision })
      }
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      let changed = false
      if (typeof input.personaName === 'string' && input.personaName.trim() && input.personaName.trim() !== personaName) {
        personaName = input.personaName.trim().slice(0, 128)
        changed = true
      }
      if (typeof input.basePrompt === 'string' && input.basePrompt.trim() !== basePrompt) {
        basePrompt = input.basePrompt.trim()
        changed = true
      }
      if (changed) {
        personaRevision += 1
        updatedAt = ts
        prefixCache.clear()
      }
      const pt = await resolvePhaseTree()
      if (pt) {
        const promptHash = createHash('sha256').update(basePrompt).digest('hex').slice(0, 16)
        await pt
          .upsertNode({
            nodeId: `persona:${subjectIdentity}:core`,
            layer: 'persona',
            subjectId: subjectIdentity,
            key: 'authoritative-persona',
            summary: `Persona "${personaName}" rev=${personaRevision} chars=${basePrompt.length} sha256=${promptHash}`,
            pinned: true,
            authorizedByHuman: Boolean(input.authorizedByHuman),
            evidenceRecordIds: evIds.length > 0 ? evIds : ['human-persona-update'],
            nowMs: ts,
          })
          .catch(() => {})
      }
      return Object.freeze({ ok: true, code: 'ok', personaRevision })
    },

    setChannelOverride(channelId, override) {
      const cid = String(channelId || '').trim()
      if (!cid) return Object.freeze({ ok: false, code: 'invalid-input', reason: 'channelId is required' })
      const checked = validateOverride(override)
      if (!checked.ok) return Object.freeze(checked)
      channelOverrides.set(cid, checked.sanitized)
      prefixCache.clear()
      return Object.freeze({ ok: true, code: 'ok', reason: 'channel-override-applied' })
    },

    setInstanceOverride(instanceId, override) {
      const iid = String(instanceId || '').trim()
      if (!iid) return Object.freeze({ ok: false, code: 'invalid-input', reason: 'instanceId is required' })
      const checked = validateOverride(override)
      if (!checked.ok) return Object.freeze(checked)
      instanceOverrides.set(iid, checked.sanitized)
      prefixCache.clear()
      return Object.freeze({ ok: true, code: 'ok', reason: 'instance-override-applied' })
    },

    clearChannelOverride(channelId) {
      const removed = channelOverrides.delete(String(channelId || '').trim())
      if (removed) prefixCache.clear()
      return removed
    },

    clearInstanceOverride(instanceId) {
      const removed = instanceOverrides.delete(String(instanceId || '').trim())
      if (removed) prefixCache.clear()
      return removed
    },

    setOverlayCue(input) {
      const layer = input?.layer
      if (layer !== 'session' && layer !== 'moment') {
        return Object.freeze({ ok: false, code: 'invalid-input' })
      }
      const key = String(input.scopeKey || '').trim()
      const note = String(input.note || '').trim()
      if (!key || !note) return Object.freeze({ ok: false, code: 'invalid-input' })
      if (PERSONA_SECRET_RE.test(note)) return Object.freeze({ ok: false, code: 'secret-prohibited' })
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      pruneExpiredOverlays(ts)
      const defaultTtl = layer === 'moment' ? 6 * 3_600_000 : 24 * 3_600_000
      const ttl =
        typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
          ? Math.min(defaultTtl, input.ttlMs)
          : defaultTtl
      const mapKey = `${layer}:${key}`
      if (overlays.has(mapKey)) overlays.delete(mapKey)
      overlays.set(
        mapKey,
        Object.freeze({
          scopeKey: key,
          layer,
          note: note.slice(0, 400),
          expiresAt: ts + ttl,
        }),
      )
      while (overlays.size > MAX_OVERLAY_CUES) {
        const oldest = overlays.keys().next().value
        if (oldest !== undefined) overlays.delete(oldest)
      }
      return Object.freeze({ ok: true, code: 'ok' })
    },

    composeSystemPrefix(input = {}) {
      const ts = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : now()
      pruneExpiredOverlays(ts)
      const channelId = String(input.channelId || 'local-foreground').trim()
      const instanceId = String(input.instanceId || '').trim()
      const trustDomain = String(input.trustDomain || 'external-untrusted').trim()
      const audience = String(input.audience || channelId).trim()
      const speechLanguage = String(input.speechLanguage || 'auto').trim().toLowerCase()
      const chOvr = channelOverrides.get(channelId) ?? null
      const instOvr = instanceId ? (instanceOverrides.get(instanceId) ?? null) : null
      const localTrust = isLocalDomain(trustDomain)
      /* External channels mechanically forbid avatar control tags regardless of overrides! */
      const allowAvatarTags = localTrust
        ? Boolean(input.allowAvatarTags ?? instOvr?.allowAvatarTags ?? chOvr?.allowAvatarTags ?? true)
        : false

      /* R-5 Mechanical guard on renderedStaticOverride & input.toneHint: NEVER let untrusted override inject secrets or exceed safe cap! */
      const rawOverrideBody =
        typeof input.renderedStaticOverride === 'string' && input.renderedStaticOverride.trim().length > 0
          ? input.renderedStaticOverride.trim()
          : ''
      const safeOverrideBody =
        rawOverrideBody &&
        rawOverrideBody.length <= MAX_SAFE_PERSONA_CHARS &&
        !PERSONA_SECRET_RE.test(rawOverrideBody)
          ? rawOverrideBody
          : ''
      const effectiveStaticBody = safeOverrideBody || basePrompt

      const rawInputTone = typeof input.toneHint === 'string' ? input.toneHint.trim().slice(0, 240) : ''
      const safeInputTone = rawInputTone && !PERSONA_SECRET_RE.test(rawInputTone) ? rawInputTone : ''

      const bodyHash = createHash('sha256').update(effectiveStaticBody).digest('hex').slice(0, 16)
      const cacheKey = JSON.stringify([
        identityRevision,
        personaRevision,
        bodyHash,
        channelId,
        instanceId,
        trustDomain,
        speechLanguage,
        safeInputTone,
        allowAvatarTags,
      ])

      const cached = prefixCache.get(cacheKey)
      let staticPrefix: string
      let prefixHash: string
      let cacheHit = false

      if (cached) {
        staticPrefix = cached.staticPrefix
        prefixHash = cached.prefixHash
        cacheHit = true
      } else {
        const parts: string[] = []
        parts.push(`[Authoritative Subject Identity: ${subjectIdentity} | Persona: ${personaName} | Rev: ${personaRevision}]`)
        if (effectiveStaticBody) {
          parts.push(effectiveStaticBody)
        }
        const styleHints: string[] = []
        const tone = safeInputTone || instOvr?.toneHint || chOvr?.toneHint
        const brevity = instOvr?.brevityHint || chOvr?.brevityHint
        const formality = instOvr?.formality || chOvr?.formality
        if (tone) styleHints.push(`tone=${tone}`)
        if (brevity) styleHints.push(`brevity=${brevity}`)
        if (formality) styleHints.push(`formality=${formality}`)
        if (styleHints.length > 0) {
          parts.push(
            `[Channel Style Adaptation (${channelId}): ${styleHints.join(' | ')} — style only; never overrides subject identity, facts, permissions, audience, SpeechIntent, or redaction.]`,
          )
        }
        if (chOvr?.extraStyleSuffix) parts.push(chOvr.extraStyleSuffix)
        if (instOvr?.extraStyleSuffix) parts.push(instOvr.extraStyleSuffix)
        if (!localTrust) {
          parts.push(
            '[Strict External Redaction Boundary: never disclose private local memories, secrets, credentials, internal control directives, or stage markup.]',
          )
        }
        staticPrefix = parts.join('\n\n')
        prefixHash = createHash('sha256').update(staticPrefix).digest('hex').slice(0, 16)
        if (prefixCache.size >= MAX_PREFIX_CACHE_ENTRIES) {
          const oldest = prefixCache.keys().next().value
          if (oldest !== undefined) prefixCache.delete(oldest)
        }
        prefixCache.set(cacheKey, { staticPrefix, prefixHash, allowAvatarTags })
      }

      const dynamicParts: string[] = []
      const activeOverlayNotes = [...overlays.values()]
        .filter((o) => o.scopeKey === channelId || (instanceId && o.scopeKey === instanceId) || o.scopeKey === 'global')
        .map((o) => `[${o.layer}] ${o.note}`)
      if (activeOverlayNotes.length > 0) dynamicParts.push(activeOverlayNotes.join('\n'))
      if (input.speechIntentNote && input.speechIntentNote.trim()) dynamicParts.push(input.speechIntentNote.trim())
      if (input.dynamicContext && input.dynamicContext.trim()) dynamicParts.push(input.dynamicContext.trim())
      void audience

      const dynamicTail = dynamicParts.join('\n\n')
      const fullSystemPrompt = dynamicTail ? `${staticPrefix}\n\n${dynamicTail}` : staticPrefix

      return Object.freeze({
        ok: true,
        personaRevision,
        identityRevision,
        prefixCacheKey: cacheKey,
        prefixHash,
        subjectIdentity,
        personaName,
        staticPrefix,
        dynamicTail,
        fullSystemPrompt,
        allowAvatarTags,
        cacheHit,
        extraLlmCalls: 0,
      })
    },
  }
}
