/* Stage D · Group D2: 6 Native Curation Guardrails (independent of any external MCP server).
 *  1. Staged candidate promotion requires >=2 independent canonical origins OR deliberate human confirmation
 *  2. Verified user facts accept ONLY verified human input sources (`human-ui`, `human-voice`, `human-explicit-confirm`)
 *  3. Bounded Identity (<=1200 tokens) & Project (<=800 tokens) projections with measurable token accounting
 *  4. Containment-only merge vs `superseded` history on conflict (never silently overwrites conflicts)
 *  5. Mechanical secret/sensitive filter blocking API keys, tokens, passwords, and private keys
 *  6. Rule hardening emits `reflection-proposal` only (`requiresHumanApproval: true`), never auto-edits rules/skills
 */
import type { DualTrackMemoryService } from './dual-track-and-retraction.ts'
import type { SqliteMemoryStore } from './sqlite-memory-store.ts'
import type { CanonicalMemoryRecord } from './types.ts'

const VERIFIED_HUMAN_SOURCES = new Set(['human-ui', 'human-voice', 'human-explicit-confirm'])

const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
  /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/,
  /(?:api[_-]?key|access[_-]?token|secret[_-]?key|password|passwd|私钥|密码)\s*[:=：]\s*\S{6,}/i,
]

export function containsSensitiveSecretText(text: string): boolean {
  const s = String(text || '')
  return SECRET_TEXT_PATTERNS.some((re) => re.test(s))
}

/** Deterministic lightweight token estimator for CJK + ASCII text (CJK ~1.1 tok/char, ASCII ~0.28 tok/char). */
export function estimateMemoryTokens(text: string): number {
  const s = String(text || '')
  if (!s) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i)
    if ((code >= 0x3400 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.1 + other * 0.28))
}

export interface NativeCurationGuardrailsOptions {
  readonly store: SqliteMemoryStore
  readonly dualTrack: DualTrackMemoryService
  readonly now?: () => number
}

export interface BoundedCuratedProjectionResult {
  readonly identity: readonly string[]
  readonly project: readonly string[]
  readonly identityTokens: number
  readonly projectTokens: number
  readonly identityDropped: number
  readonly projectDropped: number
}

export interface NativeCurationGuardrails {
  admitUserFact(input: {
    readonly recordId: string
    readonly subjectId: string
    readonly principalId: string
    readonly sourceOriginId: string
    readonly trustDomain: string
    readonly trustedInputSource: string
    readonly title?: string
    readonly content: string
    readonly occurredAt: number
    readonly pinned?: boolean
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly record?: CanonicalMemoryRecord }>

  promoteStagedCandidate(input: {
    readonly recordId: string
    readonly subjectId: string
    readonly principalId: string
    readonly trustDomain: string
    readonly targetKind: 'world-fact' | 'mental-model' | 'observation'
    readonly title: string
    readonly content: string
    readonly evidenceOrigins: readonly string[]
    readonly humanConfirmed: boolean
    readonly occurredAt: number
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly record?: CanonicalMemoryRecord }>

  mergeOrSupersedeFact(input: {
    readonly existingRecordId: string
    readonly newRecordId: string
    readonly subjectId: string
    readonly principalId: string
    readonly sourceOriginId: string
    readonly trustDomain: string
    readonly trustedInputSource: string
    readonly content: string
    readonly occurredAt: number
  }): Promise<{
    readonly ok: boolean
    readonly code?: string
    readonly resolution?: 'merged-contained' | 'superseded-conflict'
    readonly record?: CanonicalMemoryRecord
  }>

  buildBoundedCuratedProjection(input: {
    readonly identityItems: readonly string[]
    readonly projectItems: readonly string[]
    readonly maxIdentityTokens?: number
    readonly maxProjectTokens?: number
  }): BoundedCuratedProjectionResult

  proposeRuleHardening(input: {
    readonly proposalId: string
    readonly subjectId: string
    readonly principalId: string
    readonly trustDomain: string
    readonly title: string
    readonly rationale: string
    readonly suggestedChange: string
    readonly evidenceRecordIds: readonly string[]
    readonly occurredAt: number
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly record?: CanonicalMemoryRecord }>
}

export function createNativeCurationGuardrails(options: NativeCurationGuardrailsOptions): NativeCurationGuardrails {
  const { store, dualTrack } = options

  return {
    async admitUserFact(input) {
      if (containsSensitiveSecretText(input.content) || containsSensitiveSecretText(input.title || '')) {
        return { ok: false, code: 'secret-filtered' }
      }
      if (!VERIFIED_HUMAN_SOURCES.has(String(input.trustedInputSource || '').trim().toLowerCase())) {
        return { ok: false, code: 'unverified-human-source' }
      }
      const res = await dualTrack.recordMemory({
        recordId: input.recordId,
        kind: 'world-fact',
        subjectId: input.subjectId,
        principalId: input.principalId,
        sourceOriginId: input.sourceOriginId,
        provenance: 'user',
        trustDomain: input.trustDomain,
        title: input.title ?? '用户事实',
        content: input.content,
        pinned: Boolean(input.pinned),
        occurredAt: input.occurredAt,
        metadata: { trustedInputSource: input.trustedInputSource },
      })
      return { ok: res.ok, ...(res.code ? { code: res.code } : {}), ...(res.record ? { record: res.record } : {}) }
    },

    async promoteStagedCandidate(input) {
      if (containsSensitiveSecretText(input.content) || containsSensitiveSecretText(input.title)) {
        return { ok: false, code: 'secret-filtered' }
      }
      const uniqueOrigins = [...new Set(input.evidenceOrigins.map((x) => String(x).trim()).filter(Boolean))]
      if (!input.humanConfirmed && uniqueOrigins.length < 2) {
        /* Still save as staged-candidate so nothing is silently lost, while refusing direct promotion */
        await store.putRecord({
          recordId: `staged:${input.recordId}`,
          kind: 'staged-candidate',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: uniqueOrigins[0] || `staged:${input.recordId}`,
          provenance: 'inference',
          trustDomain: input.trustDomain,
          title: input.title,
          content: input.content,
          occurredAt: input.occurredAt,
          metadata: { evidenceOrigins: uniqueOrigins, awaitingCorroboration: true },
        })
        return { ok: false, code: 'requires-corroboration-or-confirm' }
      }
      const res = await dualTrack.recordMemory({
        recordId: input.recordId,
        kind: input.targetKind,
        subjectId: input.subjectId,
        principalId: input.principalId,
        sourceOriginId: uniqueOrigins[0] || `confirmed:${input.recordId}`,
        provenance: input.humanConfirmed ? 'user' : input.targetKind === 'world-fact' ? 'fact' : 'inference',
        trustDomain: input.trustDomain,
        title: input.title,
        content: input.content,
        occurredAt: input.occurredAt,
        metadata: {
          promotedFromStaged: true,
          humanConfirmed: input.humanConfirmed,
          independentOrigins: uniqueOrigins,
        },
      })
      return { ok: res.ok, ...(res.code ? { code: res.code } : {}), ...(res.record ? { record: res.record } : {}) }
    },

    async mergeOrSupersedeFact(input) {
      if (containsSensitiveSecretText(input.content)) {
        return { ok: false, code: 'secret-filtered' }
      }
      if (!VERIFIED_HUMAN_SOURCES.has(String(input.trustedInputSource || '').trim().toLowerCase())) {
        return { ok: false, code: 'unverified-human-source' }
      }
      const existing = await store.getRecord(input.existingRecordId)
      if (!existing) {
        const res = await dualTrack.recordMemory({
          recordId: input.newRecordId,
          kind: 'world-fact',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: input.sourceOriginId,
          provenance: 'user',
          trustDomain: input.trustDomain,
          content: input.content,
          occurredAt: input.occurredAt,
        })
        return {
          ok: res.ok,
          ...(res.code ? { code: res.code } : {}),
          resolution: 'superseded-conflict',
          ...(res.record ? { record: res.record } : {}),
        }
      }

      const oldNorm = existing.content.trim().toLowerCase()
      const newNorm = input.content.trim().toLowerCase()
      /* Containment-only merge: strictly when one cleanly contains the other with no contradiction markers */
      const hasNegationChange =
        /(?:不再|改为|改成|换成|不是|取消|rather than|instead of|no longer)/i.test(input.content) &&
        !/(?:不再|改为|改成|换成|不是|取消|rather than|instead of|no longer)/i.test(existing.content)
      if (!hasNegationChange && (newNorm.includes(oldNorm) || oldNorm.includes(newNorm))) {
        const mergedText = newNorm.length >= oldNorm.length ? input.content : existing.content
        const res = await dualTrack.supersedeMemory({
          oldRecordId: existing.recordId,
          newRecord: {
            recordId: input.newRecordId,
            kind: 'world-fact',
            subjectId: input.subjectId,
            principalId: input.principalId,
            sourceOriginId: input.sourceOriginId,
            provenance: 'user',
            trustDomain: input.trustDomain,
            title: existing.title,
            content: mergedText,
            occurredAt: input.occurredAt,
          },
        })
        return {
          ok: res.ok,
          ...(res.code ? { code: res.code } : {}),
          resolution: 'merged-contained',
          ...(res.record ? { record: res.record } : {}),
        }
      }

      /* Conflict -> NEVER overwrite silently; record new fact and mark old record superseded! */
      const sup = await dualTrack.supersedeMemory({
        oldRecordId: existing.recordId,
        newRecord: {
          recordId: input.newRecordId,
          kind: 'world-fact',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: input.sourceOriginId,
          provenance: 'user',
          trustDomain: input.trustDomain,
          title: existing.title,
          content: input.content,
          occurredAt: input.occurredAt,
        },
      })
      return {
        ok: sup.ok,
        ...(sup.code ? { code: sup.code } : {}),
        resolution: 'superseded-conflict',
        ...(sup.record ? { record: sup.record } : {}),
      }
    },

    buildBoundedCuratedProjection(input) {
      const maxId = Math.max(100, Math.floor(input.maxIdentityTokens ?? 1200))
      const maxProj = Math.max(100, Math.floor(input.maxProjectTokens ?? 800))

      const fit = (items: readonly string[], budget: number): { kept: string[]; tokens: number; dropped: number } => {
        const kept: string[] = []
        let tokens = 0
        let dropped = 0
        for (const raw of items) {
          const clean = String(raw || '').trim()
          if (!clean || containsSensitiveSecretText(clean)) {
            dropped += 1
            continue
          }
          const t = estimateMemoryTokens(clean)
          if (tokens + t > budget) {
            dropped += 1
            continue
          }
          kept.push(clean)
          tokens += t
        }
        return { kept, tokens, dropped }
      }

      const idFit = fit(input.identityItems, maxId)
      const projFit = fit(input.projectItems, maxProj)
      return Object.freeze({
        identity: Object.freeze(idFit.kept),
        project: Object.freeze(projFit.kept),
        identityTokens: idFit.tokens,
        projectTokens: projFit.tokens,
        identityDropped: idFit.dropped,
        projectDropped: projFit.dropped,
      })
    },

    async proposeRuleHardening(input) {
      if (containsSensitiveSecretText(input.suggestedChange) || containsSensitiveSecretText(input.rationale)) {
        return { ok: false, code: 'secret-filtered' }
      }
      const res = await dualTrack.recordDerivedMemory({
        sourceRecordIds: input.evidenceRecordIds,
        relation: 'supports',
        derived: {
          recordId: input.proposalId,
          kind: 'reflection-proposal',
          subjectId: input.subjectId,
          principalId: input.principalId,
          sourceOriginId: `rule-proposal:${input.proposalId}`,
          provenance: 'inference',
          trustDomain: input.trustDomain,
          title: input.title,
          content: `${input.rationale}\n建议变更：${input.suggestedChange}`,
          occurredAt: input.occurredAt,
          metadata: {
            requiresHumanApproval: true,
            approvedByHuman: false,
            autoApplyForbidden: true,
            suggestedChange: input.suggestedChange,
          },
        },
      })
      return { ok: res.ok, ...(res.code ? { code: res.code } : {}), ...(res.record ? { record: res.record } : {}) }
    },
  }
}
