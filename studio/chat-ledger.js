/* Versioned JSONL chat history ledger for @local/amadeus-live-studio with mechanical secret redaction
 * and M1.5-R6 tiered long-context memory (expanded recent raw window + rolling structured summary + on-demand recall).
 * Persists Amadeus foreground conversation turns, interrupted playedPrefix records, causal links, and proactive reports
 * independently of DSH Session.append() (which rejects unregistered custom event types). */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const CHAT_LEDGER_SCHEMA_VERSION = 1

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*/g,
  /\bsk-(?:live-|proj-|fish-)?[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/g,
]

export function redactSecretTokens(input) {
  if (typeof input !== 'string' || input.length === 0) return ''
  let out = input
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED_SECRET]')
  }
  return out
}

export function extractSearchTokens(text) {
  if (typeof text !== 'string' || !text.trim()) return []
  const cleaned = redactSecretTokens(text).toLowerCase()
  const tokens = new Set()
  const latinMatches = cleaned.match(/[a-z0-9][a-z0-9._:-]{1,48}/g) || []
  for (const w of latinMatches) {
    if (w.length >= 2) tokens.add(w)
    for (const part of w.split(/[-_.:/]+/)) {
      if (part.length >= 2) tokens.add(part)
    }
  }
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cjkRuns) {
    if (run.length <= 6) tokens.add(run)
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2))
    }
  }
  return [...tokens]
}

export function scoreTextMatch(queryTokens, haystackText) {
  if (!Array.isArray(queryTokens) || queryTokens.length === 0) return 0
  if (typeof haystackText !== 'string' || !haystackText) return 0
  const hay = haystackText.toLowerCase()
  let score = 0
  for (const tok of queryTokens) {
    if (hay.includes(tok)) {
      /* Longer Latin/identifier tokens carry higher precision than 2-char CJK bigrams. */
      score += tok.length >= 5 ? 3.5 : tok.length >= 3 ? 2.0 : 1.0
    }
  }
  return score
}

export function resolveChatLedgerPath(explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath.trim().length > 0) {
    return explicitPath.trim()
  }
  if (process.env.AMADEUS_CHAT_LEDGER_PATH && process.env.AMADEUS_CHAT_LEDGER_PATH.trim().length > 0) {
    return process.env.AMADEUS_CHAT_LEDGER_PATH.trim()
  }
  /* Never pollute real ~/.dsh during vitest runs unless a test explicitly supplies ledgerPath or AMADEUS_CHAT_LEDGER_PATH. */
  if (process.env.VITEST) {
    return null
  }
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'amadeus-chat-ledger.jsonl')
}

function normalizeStringArray(raw, maxItems = 8, maxLen = 128) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((x) => typeof x === 'string' && x.trim()).map((x) => redactSecretTokens(x.trim()).slice(0, maxLen)))].slice(
    0,
    maxItems,
  )
}

export const TRUSTED_HUMAN_INPUT_SOURCES = new Set(['human-ui', 'human-voice'])

const HISTORICAL_CONTAMINATION_RE =
  /(?:^\s*RECORD\s*#\d+|仅记录\s*[，,、]?\s*不回复|\[GW\s*发言候选|\[GW\s*自驱下一步意图|\[执行连续性事实脉冲|\[持久汇报|\[视觉触发执行回执\]|\[系统内部提醒\]|\[内部思考\]|\[断点续跑\]|\brouterDirective\b)/i

export function classifyHistoricalContamination(raw) {
  if (!raw || typeof raw !== 'object') return { contaminated: false, reason: null }
  if (raw.contaminated === true) {
    return { contaminated: true, reason: typeof raw.contaminationReason === 'string' ? raw.contaminationReason : 'marked-contaminated' }
  }
  const role = raw.role
  const prov = typeof raw.provenance === 'string' ? raw.provenance : ''
  const src = typeof raw.inputSource === 'string' ? raw.inputSource.trim() : ''
  const content = String(raw.content ?? '')
  if (role === 'user' || prov === 'user-input') {
    if (src && !TRUSTED_HUMAN_INPUT_SOURCES.has(src)) {
      return { contaminated: true, reason: `non-human-input-source:${src}` }
    }
    if (HISTORICAL_CONTAMINATION_RE.test(content)) {
      return { contaminated: true, reason: 'internal-directive-in-user-entry' }
    }
  }
  return { contaminated: false, reason: null }
}

export function createChatLedger({ ledgerPath, maxInMemory = 1000 } = {}) {
  const resolvedPath = resolveChatLedgerPath(ledgerPath)
  const cap = Math.max(40, Math.min(5000, Number(maxInMemory) || 1000))
  const entries = []
  let seq = 0

  const normalizeRecord = (raw) => {
    if (!raw || typeof raw !== 'object') return null
    const role = raw.role === 'user' || raw.role === 'assistant' || raw.role === 'system' ? raw.role : 'assistant'
    const content = redactSecretTokens(String(raw.content ?? '')).slice(0, 8192)
    const inputSource = typeof raw.inputSource === 'string' && raw.inputSource.trim() ? raw.inputSource.trim() : null
    const contam = classifyHistoricalContamination({ ...raw, role, content, inputSource })
    const speechText =
      typeof raw.speechText === 'string' && raw.speechText.trim()
        ? redactSecretTokens(raw.speechText).slice(0, 4096)
        : null
    const playedPrefix =
      typeof raw.playedPrefix === 'string' ? redactSecretTokens(raw.playedPrefix).slice(0, 4096) : null
    const metaTitle =
      typeof raw.metaTitle === 'string' && raw.metaTitle.trim()
        ? redactSecretTokens(raw.metaTitle.trim()).slice(0, 160)
        : null
    return {
      schemaVersion: CHAT_LEDGER_SCHEMA_VERSION,
      entryId: typeof raw.entryId === 'string' && raw.entryId ? raw.entryId : `chat-${Date.now()}-${++seq}`,
      role,
      content,
      ...(speechText ? { speechText } : {}),
      playedPrefix,
      interrupted: Boolean(raw.interrupted),
      provenance: typeof raw.provenance === 'string' && raw.provenance ? raw.provenance : 'assistant-turn',
      ...(inputSource ? { inputSource } : {}),
      ...(contam.contaminated ? { contaminated: true, contaminationReason: contam.reason } : { contaminated: false }),
      utteranceId: typeof raw.utteranceId === 'string' && raw.utteranceId ? raw.utteranceId : null,
      correlationId: typeof raw.correlationId === 'string' && raw.correlationId ? raw.correlationId : null,
      causationId: typeof raw.causationId === 'string' && raw.causationId ? raw.causationId : null,
      taskIds: normalizeStringArray(raw.taskIds),
      sessionIds: normalizeStringArray(raw.sessionIds),
      ...(metaTitle ? { metaTitle } : {}),
      generation: typeof raw.generation === 'number' && Number.isFinite(raw.generation) ? raw.generation : 0,
      frameRevision:
        typeof raw.frameRevision === 'number' && Number.isFinite(raw.frameRevision) ? raw.frameRevision : 0,
      recordedAt: typeof raw.recordedAt === 'number' && Number.isFinite(raw.recordedAt) ? raw.recordedAt : Date.now(),
    }
  }

  /* Restore existing JSONL entries on boot; skip blank or corrupted lines safely. */
  if (resolvedPath && existsSync(resolvedPath)) {
    try {
      const rawText = readFileSync(resolvedPath, 'utf8')
      for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed)
          const rec = normalizeRecord(parsed)
          if (rec) entries.push(rec)
        } catch {
          /* ignore malformed trailing/corrupt line */
        }
      }
      if (entries.length > cap) {
        entries.splice(0, entries.length - cap)
      }
    } catch {
      /* start empty if file cannot be read */
    }
  }

  const buildRollingSummary = (olderEntries, maxSummaryChars = 2200) => {
    if (!Array.isArray(olderEntries) || olderEntries.length === 0) return ''
    const userTopics = []
    const refs = new Set()
    const milestones = []
    for (const e of olderEntries) {
      for (const tid of e.taskIds || []) refs.add(`task:${tid}`)
      for (const sid of e.sessionIds || []) refs.add(`session:${sid}`)
      const compact = String(e.content || '').replace(/\s+/g, ' ').trim()
      if (!compact) continue
      if (e.role === 'user') {
        userTopics.push(compact.slice(0, 96))
      }
      if (e.role === 'user' || e.provenance === 'proactive-speech' || (e.taskIds && e.taskIds.length > 0)) {
        const ts = new Date(e.recordedAt || Date.now()).toISOString().slice(5, 16).replace('T', ' ')
        milestones.push(`[${ts} ${e.role === 'user' ? '用户' : 'Amadeus'}] ${compact.slice(0, 110)}`)
      }
    }
    const header = `较早历史共 ${olderEntries.length} 条记录（用户话题 ${userTopics.length} 次${refs.size > 0 ? `，关联 ${[...refs].slice(0, 8).join(', ')}` : ''}）。`
    /* Keep earliest anchor + evenly sampled middle + most recent older milestones so nothing critical disappears. */
    const picked = []
    if (milestones.length <= 12) {
      picked.push(...milestones)
    } else {
      picked.push(...milestones.slice(0, 4))
      const midStart = Math.floor(milestones.length / 2) - 1
      picked.push(...milestones.slice(Math.max(4, midStart), Math.max(4, midStart) + 3))
      picked.push(...milestones.slice(-5))
    }
    const body = `${header}\n${picked.join('\n')}`
    return body.length > maxSummaryChars ? `${body.slice(0, maxSummaryChars - 1)}…` : body
  }

  const buildTieredContext = ({
    query = '',
    rawLimit = 28,
    maxSummaryChars = 2200,
    recallLimit = 6,
  } = {}) => {
    const safeRawLimit = Math.max(6, Math.min(80, Math.floor(Number(rawLimit) || 28)))
    const safeRecallLimit = Math.max(0, Math.min(16, Math.floor(Number(recallLimit) || 6)))
    const cleanEntries = entries.filter((e) => !e.contaminated)
    const splitIdx = Math.max(0, cleanEntries.length - safeRawLimit)
    const olderEntries = cleanEntries.slice(0, splitIdx)
    const recentSlice = cleanEntries.slice(splitIdx)

    const recentMessages = recentSlice.map((e) => ({
      entryId: e.entryId,
      role: e.role === 'user' ? 'user' : 'assistant',
      content: e.content,
      recordedAt: e.recordedAt,
      provenance: e.provenance,
      taskIds: e.taskIds || [],
      sessionIds: e.sessionIds || [],
    }))

    const rollingSummary = buildRollingSummary(olderEntries, maxSummaryChars)

    const queryTokens = extractSearchTokens(query)
    const recalledEntries = []
    if (queryTokens.length > 0 && olderEntries.length > 0 && safeRecallLimit > 0) {
      const scored = []
      for (let i = 0; i < olderEntries.length; i += 1) {
        const e = olderEntries[i]
        const textToScore = `${e.metaTitle || ''} ${e.content || ''} ${(e.sessionIds || []).join(' ')} ${(e.taskIds || []).join(' ')}`
        const baseScore = scoreTextMatch(queryTokens, textToScore)
        if (baseScore > 0) {
          const recencyBonus = (i / Math.max(1, olderEntries.length)) * 0.35
          scored.push({ entry: e, score: Number((baseScore + recencyBonus).toFixed(3)) })
        }
      }
      scored.sort((a, b) => b.score - a.score || b.entry.recordedAt - a.entry.recordedAt)
      for (const item of scored.slice(0, safeRecallLimit)) {
        recalledEntries.push({
          entryId: item.entry.entryId,
          role: item.entry.role,
          content: item.entry.content.slice(0, 320),
          recordedAt: item.entry.recordedAt,
          provenance: item.entry.provenance,
          taskIds: item.entry.taskIds || [],
          sessionIds: item.entry.sessionIds || [],
          score: item.score,
        })
      }
    }

    const latestTopics = recentSlice
      .filter((e) => e.role === 'user' && e.content.trim().length > 0)
      .slice(-4)
      .map((e) => e.content.replace(/\s+/g, ' ').trim().slice(0, 120))

    return {
      totalPersisted: entries.length,
      recentCount: recentMessages.length,
      olderCount: olderEntries.length,
      recentMessages,
      rollingSummary,
      recalledEntries,
      latestTopics,
    }
  }

  return {
    path: resolvedPath,
    append(recordInput) {
      const rec = normalizeRecord(recordInput)
      if (!rec) return null
      entries.push(rec)
      while (entries.length > cap) entries.shift()
      if (resolvedPath) {
        try {
          mkdirSync(dirname(resolvedPath), { recursive: true })
          appendFileSync(resolvedPath, `${JSON.stringify(rec)}\n`, 'utf8')
        } catch {
          /* non-fatal if disk path is temporarily unavailable */
        }
      }
      return rec
    },
    list(limit) {
      if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
        return entries.slice(-Math.floor(limit))
      }
      return [...entries]
    },
    listVerifiedHumanEntries(limit) {
      const verified = entries.filter(
        (e) =>
          e.role === 'user' &&
          e.provenance === 'user-input' &&
          !e.contaminated &&
          (!e.inputSource || TRUSTED_HUMAN_INPUT_SOURCES.has(e.inputSource)),
      )
      if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
        return verified.slice(-Math.floor(limit))
      }
      return verified
    },
    recentForPrompt(limit = 28) {
      return entries
        .filter((e) => !e.contaminated)
        .slice(-Math.max(1, Math.floor(limit)))
        .map((e) => ({
          role: e.role === 'user' ? 'user' : 'assistant',
          content: e.content,
        }))
    },
    buildTieredContext,
    size() {
      return entries.length
    },
  }
}
