/* Global Workspace Knowledge Index & Read-Only Deep Proactive Explorer (M1.5-R6 Refactored).
 * Implements AHI Keeping + Understanding layers:
 * - Multi-depth read-only workspace scanner covering real user subdirectories (skipping .env/secrets/keys/binaries)
 * - Real historical DSH session transcript reader (not just titles)
 * - Real LLM semantic User Model & Atlas synthesis with strict provenance ('fact'|'user'|'inference') and sourceRefs pointers
 * - Mechanical R-6 privacy/secret barrier + incremental cursor for autonomous Watchdog background exploration */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { extractSearchTokens, redactSecretTokens, scoreTextMatch } from './chat-ledger.js'

export const KNOWLEDGE_INDEX_SCHEMA_VERSION = 1

const SENSITIVE_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
  '.turbo',
  'coverage',
  '_tmp_inspect',
  '_tmp_review',
  '_素材',
  '.agents',
  '财务',
])

const SENSITIVE_FILE_RE =
  /(^|[\\/])(\.env(\..+)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*secret.*|.*credential.*|.*password.*|.*passwd.*|.*token.*|\.credentials\.yaml.*|amadeus-local-secrets\.json|id_rsa.*|id_ed25519.*|\.npmrc|\.netrc|\.pypirc)$/i

const READABLE_DOC_EXTS = new Set(['.md', '.txt', '.json', '.yml', '.yaml', '.toml'])
const PRIORITY_ROOT_FILES = new Set([
  'readme.md',
  'agents.md',
  'package.json',
  'pyproject.toml',
  'cargo.toml',
  'go.mod',
  'governance.md',
])

export function isSensitivePath(relOrAbsPath) {
  if (typeof relOrAbsPath !== 'string' || !relOrAbsPath) return true
  if (SENSITIVE_FILE_RE.test(relOrAbsPath)) return true
  const parts = relOrAbsPath.split(/[\\/]+/)
  for (const p of parts) {
    const low = p.toLowerCase()
    if (SENSITIVE_DIR_NAMES.has(low) || SENSITIVE_DIR_NAMES.has(p)) return true
    if (low.startsWith('_tmp')) return true
  }
  return false
}

export function resolveKnowledgeIndexPath(explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath.trim().length > 0) return explicitPath.trim()
  if (process.env.AMADEUS_KNOWLEDGE_INDEX_PATH && process.env.AMADEUS_KNOWLEDGE_INDEX_PATH.trim().length > 0) {
    return process.env.AMADEUS_KNOWLEDGE_INDEX_PATH.trim()
  }
  if (process.env.VITEST) return null
  const dshHome = process.env.DSH_HOME || '~/.dsh'
  return join(dshHome, 'amadeus-knowledge-index.json')
}

function atomicWriteJson(filePath, dataObj) {
  if (!filePath) return
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(dataObj, null, 2), 'utf8')
    try {
      renameSync(tmpPath, filePath)
    } catch {
      writeFileSync(filePath, JSON.stringify(dataObj, null, 2), 'utf8')
    }
  } catch {
    /* non-fatal if storage path temporarily unavailable */
  }
}

function summarizeFileContent(relPath, rawText, maxSummaryChars = 460) {
  const safeText = redactSecretTokens(String(rawText || ''))
  const lines = safeText.split(/\r?\n/)
  const nonEmpty = []
  let firstLine = 1
  let lastLine = 1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    if (nonEmpty.length === 0) firstLine = i + 1
    lastLine = i + 1
    nonEmpty.push(trimmed)
    if (nonEmpty.join(' ').length >= maxSummaryChars || nonEmpty.length >= 16) break
  }
  const summary = nonEmpty.join(' ').slice(0, maxSummaryChars)
  return {
    summary,
    excerpt: nonEmpty.join('\n').slice(0, 1200),
    pointer: `${relPath.replace(/\\/g, '/')}:L${firstLine}-L${lastLine}`,
  }
}

function extractTopKeywords(text, limit = 18) {
  const toks = extractSearchTokens(text)
  return toks.filter((t) => t.length >= 2 && !/^\d+$/.test(t)).slice(0, limit)
}

export function createGlobalKnowledgeIndex({ indexPath } = {}) {
  const resolvedPath = resolveKnowledgeIndexPath(indexPath)
  const state = {
    schemaVersion: KNOWLEDGE_INDEX_SCHEMA_VERSION,
    updatedAt: Date.now(),
    userModel: [],
    workspaceAtlas: {},
    sessionAtlas: {},
    visualMemory: [],
    exploreCursor: {
      lastDeepExploreAt: 0,
      deepExploreRuns: 0,
      exploredSessionUpdatedAt: {},
    },
  }

  /* Restore persisted index on boot. */
  if (resolvedPath && existsSync(resolvedPath)) {
    try {
      const parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.userModel)) state.userModel = parsed.userModel.slice(0, 200)
        if (parsed.workspaceAtlas && typeof parsed.workspaceAtlas === 'object') {
          state.workspaceAtlas = parsed.workspaceAtlas
        }
        if (parsed.sessionAtlas && typeof parsed.sessionAtlas === 'object') {
          state.sessionAtlas = parsed.sessionAtlas
        }
        if (Array.isArray(parsed.visualMemory)) state.visualMemory = parsed.visualMemory.slice(-40)
        if (parsed.exploreCursor && typeof parsed.exploreCursor === 'object') {
          state.exploreCursor = {
            lastDeepExploreAt: Number(parsed.exploreCursor.lastDeepExploreAt) || 0,
            deepExploreRuns: Number(parsed.exploreCursor.deepExploreRuns) || 0,
            exploredSessionUpdatedAt:
              parsed.exploreCursor.exploredSessionUpdatedAt && typeof parsed.exploreCursor.exploredSessionUpdatedAt === 'object'
                ? parsed.exploreCursor.exploredSessionUpdatedAt
                : {},
          }
        }
        if (typeof parsed.updatedAt === 'number') state.updatedAt = parsed.updatedAt
      }
    } catch {
      /* start fresh on corrupt file */
    }
  }

  const persist = () => {
    state.updatedAt = Date.now()
    atomicWriteJson(resolvedPath, state)
  }

  const upsertUserFact = ({
    category = 'preference',
    key = '',
    value = '',
    provenance = 'user',
    confidence = 0.85,
    sourceRefs = null,
    evidenceRefs = [],
    observedAt = null,
    volatility = null,
    evidenceDepth = null,
  } = {}) => {
    const cleanKey = redactSecretTokens(String(key || '').trim()).slice(0, 96)
    const cleanVal = redactSecretTokens(String(value || '').trim()).slice(0, 512)
    if (!cleanKey || !cleanVal) return null
    const validCat = ['identity', 'preference', 'habit', 'environment', 'goal', 'project'].includes(category)
      ? category
      : 'preference'
    const validProv = ['live-sensor', 'fact', 'user', 'tool', 'inference'].includes(provenance) ? provenance : 'inference'
    const safeConf = typeof confidence === 'number' && Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.8
    const rawRefs = Array.isArray(sourceRefs) && sourceRefs.length > 0 ? sourceRefs : Array.isArray(evidenceRefs) ? evidenceRefs : []
    const safeRefs = [
      ...new Set(
        rawRefs
          .filter((r) => typeof r === 'string' && r.trim() && !isSensitivePath(r))
          .map((r) => redactSecretTokens(r.trim()).slice(0, 180)),
      ),
    ].slice(0, 8)
    const now = Date.now()
    const safeObservedAt = typeof observedAt === 'number' && Number.isFinite(observedAt) ? observedAt : now
    const safeVolatility =
      volatility === 'volatile-state' || volatility === 'static-content'
        ? volatility
        : 'static-content'
    const safeDepth =
      evidenceDepth === 'pointer-only' || evidenceDepth === 'content-verified' || evidenceDepth === 'live-observation'
        ? evidenceDepth
        : validProv === 'live-sensor'
          ? 'live-observation'
          : safeRefs.length > 0
            ? 'content-verified'
            : 'pointer-only'
    const existingIdx = state.userModel.findIndex((u) => u.category === validCat && u.key === cleanKey)
    const record = {
      factId: existingIdx >= 0 ? state.userModel[existingIdx].factId : `um-${validCat}-${now}-${state.userModel.length + 1}`,
      category: validCat,
      key: cleanKey,
      value: cleanVal,
      provenance: validProv,
      confidence: safeConf,
      observedAt: safeObservedAt,
      volatility: safeVolatility,
      evidenceDepth: safeDepth,
      sourceRefs: safeRefs,
      evidenceRefs: safeRefs,
      updatedAt: now,
    }
    if (existingIdx >= 0) {
      state.userModel[existingIdx] = record
    } else {
      state.userModel.push(record)
      if (state.userModel.length > 200) state.userModel.splice(0, state.userModel.length - 200)
    }
    persist()
    return record
  }

  const upsertWorkspaceAtlas = (entry) => {
    if (!entry || !entry.workspaceId) return null
    const wsId = String(entry.workspaceId).trim().slice(0, 128)
    const prev = state.workspaceAtlas[wsId]
    const cleanKeyFiles = Array.isArray(entry.keyFiles)
      ? entry.keyFiles
          .filter((f) => f && typeof f.relPath === 'string' && !isSensitivePath(f.relPath))
          .slice(0, 28)
          .map((f) => ({
            relPath: redactSecretTokens(f.relPath).slice(0, 180),
            pointer: redactSecretTokens(String(f.pointer || f.relPath)).slice(0, 220),
            summary: redactSecretTokens(String(f.summary || '')).slice(0, 420),
            sizeBytes: Number(f.sizeBytes) || 0,
            updatedAt: Number(f.updatedAt) || Date.now(),
          }))
      : []
    const record = {
      workspaceId: wsId,
      title: redactSecretTokens(String(entry.title || wsId)).slice(0, 128),
      path: redactSecretTokens(String(entry.path || '')).slice(0, 260),
      summary: redactSecretTokens(String(entry.summary || '')).slice(0, 720),
      keywords: Array.isArray(entry.keywords)
        ? [...new Set(entry.keywords.map((k) => redactSecretTokens(String(k)).slice(0, 48)).filter(Boolean))].slice(0, 28)
        : [],
      entities: Array.isArray(entry.entities)
        ? [...new Set(entry.entities.map((k) => redactSecretTokens(String(k)).slice(0, 64)).filter(Boolean))].slice(0, 28)
        : [],
      keyFiles: cleanKeyFiles,
      recentProgress: redactSecretTokens(String(entry.recentProgress || '')).slice(0, 360),
      lastExploredAt: Date.now(),
      exploreVersion: (prev?.exploreVersion || 0) + 1,
    }
    state.workspaceAtlas[wsId] = record
    persist()
    return record
  }

  const upsertSessionAtlas = (entry) => {
    if (!entry || !entry.sessionId) return null
    const sid = String(entry.sessionId).trim().slice(0, 128)
    const record = {
      sessionId: sid,
      title: redactSecretTokens(String(entry.title || 'untitled')).slice(0, 160),
      workspaceId: entry.workspaceId ? String(entry.workspaceId).slice(0, 128) : null,
      cwd: entry.cwd ? redactSecretTokens(String(entry.cwd)).slice(0, 260) : null,
      summary: redactSecretTokens(String(entry.summary || '')).slice(0, 720),
      keywords: Array.isArray(entry.keywords)
        ? [...new Set(entry.keywords.map((k) => redactSecretTokens(String(k)).slice(0, 48)).filter(Boolean))].slice(0, 24)
        : [],
      toolsUsed: Array.isArray(entry.toolsUsed)
        ? [...new Set(entry.toolsUsed.map((t) => String(t).slice(0, 64)).filter(Boolean))].slice(0, 16)
        : [],
      pointer: redactSecretTokens(String(entry.pointer || `session:${sid}`)).slice(0, 220),
      messageCount: Number(entry.messageCount) || 0,
      observedAt: Number(entry.observedAt || entry.updatedAt) || Date.now(),
      volatility: entry.volatility === 'static-content' ? 'static-content' : 'volatile-state',
      evidenceDepth:
        entry.evidenceDepth === 'live-observation' || entry.evidenceDepth === 'content-verified' || entry.evidenceDepth === 'pointer-only'
          ? entry.evidenceDepth
          : entry.summary && String(entry.summary).trim().length > 24
            ? 'content-verified'
            : 'pointer-only',
      updatedAt: Number(entry.updatedAt) || Date.now(),
      lastExploredAt: Date.now(),
    }
    state.sessionAtlas[sid] = record
    state.exploreCursor.exploredSessionUpdatedAt[sid] = record.updatedAt
    const sKeys = Object.keys(state.sessionAtlas)
    if (sKeys.length > 200) {
      sKeys.sort((a, b) => (state.sessionAtlas[a].updatedAt || 0) - (state.sessionAtlas[b].updatedAt || 0))
      for (const oldKey of sKeys.slice(0, sKeys.length - 200)) {
        delete state.sessionAtlas[oldKey]
      }
    }
    persist()
    return record
  }

  const markDeepExploreCompleted = () => {
    state.exploreCursor.lastDeepExploreAt = Date.now()
    state.exploreCursor.deepExploreRuns = (state.exploreCursor.deepExploreRuns || 0) + 1
    persist()
  }

  const recordVisualObservation = ({ observationId, channel = 'screen', summary = '', confidence = 0.78 } = {}) => {
    const clean = redactSecretTokens(String(summary || '').trim()).slice(0, 420)
    if (!clean) return null
    const rec = {
      observationId: String(observationId || `vis-mem-${Date.now()}`),
      channel: String(channel || 'screen').slice(0, 32),
      summary: clean,
      provenance: 'inference',
      confidence: typeof confidence === 'number' && Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.78,
      recordedAt: Date.now(),
    }
    state.visualMemory.push(rec)
    if (state.visualMemory.length > 40) state.visualMemory.splice(0, state.visualMemory.length - 40)
    persist()
    return rec
  }

  const extractUserModelHintsFromTurn = (userText, entryId = 'chat') => {
    if (typeof userText !== 'string' || userText.trim().length < 4) return []
    const clean = redactSecretTokens(userText.trim())
    const saved = []
    const prefMatch = /(?:记住|请记住|以后(?:都|尽量|帮我)?|我习惯|我喜欢|偏好)([^\n。！？!?]{4,120})/.exec(clean)
    if (prefMatch && prefMatch[1]) {
      const val = prefMatch[1].trim()
      if (val && val.length >= 4 && !val.includes('[REDACTED_SECRET]') && !/^(一下|了吗|吗|？)$/.test(val)) {
        const rec = upsertUserFact({
          category: 'preference',
          key: `stated-${extractTopKeywords(val, 2).join('-') || 'note'}`,
          value: val,
          provenance: 'user',
          confidence: 0.9,
          sourceRefs: [`chat:${entryId}`],
        })
        if (rec) saved.push(rec)
      }
    }
    return saved
  }

  const queryKnowledge = ({ query = '', workspaceId = null, limit = 10 } = {}) => {
    const safeLimit = Math.max(1, Math.min(24, Math.floor(Number(limit) || 10)))
    const qTokens = extractSearchTokens(query)
    const candidates = []

    for (const u of state.userModel) {
      const hay = `${u.category} ${u.key} ${u.value} ${(u.sourceRefs || u.evidenceRefs || []).join(' ')}`
      const base = qTokens.length > 0 ? scoreTextMatch(qTokens, hay) : 0.8
      const identityBoost = /我是谁|关于我|个人|画像|偏好|项目|在做什么|什么事/.test(query) ? 2.0 : 0.4
      const score = base + identityBoost
      if (score > 0.5 || qTokens.length === 0) {
        candidates.push({
          kind: 'user-model',
          id: u.factId,
          title: `${u.category}:${u.key}`,
          pointer: (u.sourceRefs && u.sourceRefs[0]) || (u.evidenceRefs && u.evidenceRefs[0]) || `userModel:${u.factId}`,
          summary: u.value,
          provenance: u.provenance,
          score: Number(score.toFixed(3)),
          updatedAt: u.updatedAt,
        })
      }
    }

    for (const ws of Object.values(state.workspaceAtlas)) {
      const wsBoost = workspaceId && ws.workspaceId === workspaceId ? 1.5 : 0
      const wsHay = `${ws.title} ${ws.summary} ${(ws.keywords || []).join(' ')} ${(ws.entities || []).join(' ')}`
      const wsScore = qTokens.length > 0 ? scoreTextMatch(qTokens, wsHay) + wsBoost : 0.8 + wsBoost
      if (wsScore > wsBoost || (workspaceId && ws.workspaceId === workspaceId)) {
        candidates.push({
          kind: 'workspace',
          id: ws.workspaceId,
          title: ws.title,
          pointer: ws.path || `workspace:${ws.workspaceId}`,
          summary: ws.summary || ws.recentProgress || ws.title,
          provenance: 'fact',
          score: Number(wsScore.toFixed(3)),
          updatedAt: ws.lastExploredAt,
        })
      }
      for (const f of ws.keyFiles || []) {
        const fHay = `${ws.title} ${f.relPath} ${f.summary}`
        const fScore = qTokens.length > 0 ? scoreTextMatch(qTokens, fHay) + wsBoost * 0.5 : 0
        if (fScore > wsBoost * 0.5) {
          candidates.push({
            kind: 'workspace-file',
            id: `${ws.workspaceId}:${f.relPath}`,
            title: `${ws.title}/${f.relPath}`,
            pointer: f.pointer || `${ws.path}/${f.relPath}`,
            summary: f.summary,
            provenance: 'fact',
            score: Number(fScore.toFixed(3)),
            updatedAt: f.updatedAt,
          })
        }
      }
    }

    for (const sess of Object.values(state.sessionAtlas)) {
      const sHay = `${sess.title} ${sess.summary} ${(sess.keywords || []).join(' ')} ${(sess.toolsUsed || []).join(' ')}`
      const sScore = qTokens.length > 0 ? scoreTextMatch(qTokens, sHay) : 0.4
      if (sScore > 0) {
        candidates.push({
          kind: 'session',
          id: sess.sessionId,
          title: sess.title,
          pointer: sess.pointer || `session:${sess.sessionId}`,
          summary: sess.summary,
          provenance: 'fact',
          score: Number(sScore.toFixed(3)),
          updatedAt: sess.updatedAt,
        })
      }
    }

    for (const v of state.visualMemory.slice(-10)) {
      const vScore = qTokens.length > 0 ? scoreTextMatch(qTokens, `${v.channel} ${v.summary}`) : 0.3
      if (vScore > 0) {
        candidates.push({
          kind: 'visual-memory',
          id: v.observationId,
          title: `视觉感知(${v.channel})`,
          pointer: `sensory:${v.channel}:${v.observationId}`,
          summary: v.summary,
          provenance: 'inference',
          score: Number(vScore.toFixed(3)),
          updatedAt: v.recordedAt,
        })
      }
    }

    candidates.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    const hits = candidates.slice(0, safeLimit)
    const userProfileSummary = state.userModel
      .slice(-14)
      .map((u) => {
        const ref = (u.sourceRefs && u.sourceRefs[0]) || (u.evidenceRefs && u.evidenceRefs[0]) || ''
        const depth = u.evidenceDepth || (ref ? 'content-verified' : 'pointer-only')
        const vol = u.volatility || 'static-content'
        const obs = u.observedAt || u.updatedAt ? new Date(u.observedAt || u.updatedAt).toISOString().slice(0, 16) : ''
        return `[${u.provenance}|${depth}|${vol}${obs ? `|obs=${obs}` : ''}|${u.category}${ref ? `|src=${ref}` : ''}] ${u.key}: ${u.value}`
      })
      .join(' ; ')
    return { hits, userProfileSummary }
  }

  const formatKnowledgeContextForPrompt = ({ query = '', workspaceId = null, limit = 10 } = {}) => {
    const { hits, userProfileSummary } = queryKnowledge({ query, workspaceId, limit })
    const lines = []
    if (userProfileSummary) {
      lines.push(`User Model (${state.userModel.length}条): ${userProfileSummary}`)
    }
    if (hits.length > 0) {
      const hitLines = hits.map((h) => {
        const depth = h.evidenceDepth || (h.kind === 'workspace-file' ? 'content-verified' : h.summary && h.summary.length > 24 ? 'content-verified' : 'pointer-only')
        const vol = h.volatility || (h.kind === 'session' ? 'volatile-state' : 'static-content')
        const obs = h.updatedAt ? new Date(h.updatedAt).toISOString().slice(0, 16) : ''
        return `[${h.kind}|${h.provenance}|${depth}|${vol}${obs ? `|obs=${obs}` : ''}|ptr=${h.pointer}] ${h.title}: ${String(h.summary || '').slice(0, 180)}`
      })
      lines.push(`Global Knowledge Index Hits:\n${hitLines.join('\n')}`)
    }
    return lines.join('\n')
  }

  /* Tier 1 Generic Read-Only Epistemic Drill-Down (R-3/R-6):
   * Searches authorized workspace directory trees AND reads actual matching file contents (skipping secrets/binaries)
   * so pointer-only directory/title clues are promoted to content-verified excerpts with exact sourceRefs! */
  const epistemicDrillDownReadOnly = ({
    query = '',
    workspaces = [],
    maxFiles = 12,
    maxDepth = 4,
    maxCharsPerFile = 2200,
  } = {}) => {
    const rawQ = String(query || '').trim()
    const now = Date.now()
    if (!rawQ) {
      return { ok: true, query: rawQ, evidenceDepth: 'pointer-only', hits: [], observedAt: now }
    }
    const qLower = rawQ.toLowerCase()
    const terms = [...new Set([qLower, ...extractSearchTokens(rawQ).filter((t) => t.length >= 2)])].slice(0, 12)
    const hits = []
    const visitedFiles = new Set()

    const scoreTextMatch = (haystack) => {
      const low = String(haystack || '').toLowerCase()
      if (!low) return 0
      let score = 0
      if (low.includes(qLower)) score += 10
      for (const t of terms) {
        if (low.includes(t)) score += t.length >= 3 ? 3 : 2
      }
      return score
    }

    const inspectMatchedFile = (wsTitle, wsPath, absFile, pathBoost = 0) => {
      if (hits.length >= maxFiles || visitedFiles.has(absFile)) return
      const rel = relative(wsPath, absFile)
      if (!rel || rel.startsWith('..') || isSensitivePath(rel)) return
      visitedFiles.add(absFile)
      try {
        const st = statSync(absFile)
        if (!st.isFile() || st.size === 0 || st.size > 512 * 1024) return
        const ext = extname(absFile).toLowerCase()
        const base = basename(absFile).toLowerCase()
        if (!READABLE_DOC_EXTS.has(ext) && !PRIORITY_ROOT_FILES.has(base)) return
        const raw = readFileSync(absFile, 'utf8').slice(0, 12_000)
        const contentScore = scoreTextMatch(raw)
        const totalScore = pathBoost + contentScore
        if (totalScore <= 0) return
        const relNorm = rel.replace(/\\/g, '/')
        const safeRaw = redactSecretTokens(raw)
        const lines = safeRaw.split(/\r?\n/)
        /* Locate the tightest line window around the best match */
        let hitLineIdx = lines.findIndex((ln) => scoreTextMatch(ln) > 0)
        if (hitLineIdx < 0) hitLineIdx = 0
        const startLine = Math.max(0, hitLineIdx - 2)
        const endLine = Math.min(lines.length, startLine + 24)
        const excerpt = lines.slice(startLine, endLine).join('\n').trim().slice(0, maxCharsPerFile)
        if (!excerpt) return
        const pointer = `${relNorm}:L${startLine + 1}-L${Math.max(startLine + 1, endLine)}`
        hits.push({
          kind: 'workspace-file',
          workspaceTitle: wsTitle,
          relPath: relNorm,
          pointer,
          sourceRef: pointer,
          title: `${wsTitle}/${relNorm}`,
          excerpt,
          score: totalScore,
          provenance: 'fact',
          volatility: 'static-content',
          evidenceDepth: 'content-verified',
          observedAt: now,
        })
      } catch {
        /* ignore unreadable file */
      }
    }

    const walkWs = (wsTitle, wsPath, dirPath, depth, ancestorMatched) => {
      if (depth > maxDepth || hits.length >= maxFiles * 2) return
      let entries = []
      try {
        entries = readdirSync(dirPath, { withFileTypes: true })
      } catch {
        return
      }
      const matchedDirs = []
      const otherDirs = []
      for (const ent of entries) {
        const full = join(dirPath, ent.name)
        const rel = relative(wsPath, full)
        if (!rel || isSensitivePath(rel)) continue
        const nameScore = scoreTextMatch(ent.name) + scoreTextMatch(rel)
        if (ent.isFile()) {
          if (ancestorMatched || nameScore > 0) {
            inspectMatchedFile(wsTitle, wsPath, full, ancestorMatched ? 6 + nameScore : nameScore)
          } else if (depth <= 2 && READABLE_DOC_EXTS.has(extname(ent.name).toLowerCase())) {
            inspectMatchedFile(wsTitle, wsPath, full, 0)
          }
        } else if (ent.isDirectory()) {
          if (nameScore > 0 || ancestorMatched) matchedDirs.push({ full, boost: true })
          else otherDirs.push({ full, boost: false })
        }
      }
      for (const d of matchedDirs) walkWs(wsTitle, wsPath, d.full, depth + 1, true)
      for (const d of otherDirs.slice(0, 18)) {
        if (hits.length >= maxFiles * 2) break
        walkWs(wsTitle, wsPath, d.full, depth + 1, false)
      }
    }

    for (const ws of Array.isArray(workspaces) ? workspaces.slice(0, 8) : []) {
      if (!ws?.path || !existsSync(ws.path)) continue
      walkWs(ws.title || ws.id || 'workspace', ws.path, ws.path, 0, false)
    }

    hits.sort((a, b) => b.score - a.score)
    const topHits = hits.slice(0, maxFiles)
    return {
      ok: true,
      query: rawQ,
      evidenceDepth: topHits.length > 0 ? 'content-verified' : 'pointer-only',
      hits: topHits,
      observedAt: now,
    }
  }

  const groundedUserFactCount = () =>
    state.userModel.filter((u) => Array.isArray(u.sourceRefs || u.evidenceRefs) && (u.sourceRefs || u.evidenceRefs).some((r) => !r.startsWith('chat:live-corr'))).length

  const snapshot = () => ({
    schemaVersion: state.schemaVersion,
    path: resolvedPath,
    updatedAt: state.updatedAt,
    exploreCursor: state.exploreCursor,
    counts: {
      userModel: state.userModel.length,
      groundedUserModel: groundedUserFactCount(),
      workspaces: Object.keys(state.workspaceAtlas).length,
      sessions: Object.keys(state.sessionAtlas).length,
      visualMemory: state.visualMemory.length,
    },
    userModel: state.userModel,
    workspaceAtlas: Object.values(state.workspaceAtlas),
    sessionAtlas: Object.values(state.sessionAtlas),
    visualMemory: state.visualMemory.slice(-12),
  })

  return {
    path: resolvedPath,
    upsertUserFact,
    upsertWorkspaceAtlas,
    upsertSessionAtlas,
    markDeepExploreCompleted,
    recordVisualObservation,
    extractUserModelHintsFromTurn,
    queryKnowledge,
    formatKnowledgeContextForPrompt,
    epistemicDrillDownReadOnly,
    groundedUserFactCount,
    snapshot,
  }
}

/* Read-only Deep Proactive Background Explorer:
 * Recursively scans authorized workspace subdirectories + reads real historical DSH session transcripts
 * and synthesizes grounded User Model facts via real LLM (strictly enforcing R-6 zero-secret barrier). */
export function createProactiveExplorer({
  knowledgeIndex,
  amadeus,
  synthesizeWithLlm = null,
  isBusy = () => false,
  getAllowedWorkspaceIds = () => [],
} = {}) {
  let exploring = false
  let lastRunAt = 0
  let totalRuns = 0

  const deepScanWorkspaceReadOnly = (wsPath, { maxFiles = 42, maxDepth = 4 } = {}) => {
    if (!wsPath || !existsSync(wsPath)) return { keyFiles: [], rawExcerpts: [], summary: '', keywords: [] }
    const discoveredFiles = []
    const rawExcerpts = []

    const tryInspectFile = (absFile) => {
      if (discoveredFiles.length >= maxFiles) return
      const rel = relative(wsPath, absFile)
      if (!rel || rel.startsWith('..') || isSensitivePath(rel)) return
      try {
        const st = statSync(absFile)
        if (!st.isFile() || st.size === 0 || st.size > 256 * 1024) return
        const ext = extname(absFile).toLowerCase()
        const base = basename(absFile).toLowerCase()
        if (!READABLE_DOC_EXTS.has(ext) && !PRIORITY_ROOT_FILES.has(base)) return
        const raw = readFileSync(absFile, 'utf8').slice(0, 6144)
        const { summary, excerpt, pointer } = summarizeFileContent(rel, raw, 420)
        if (!summary) return
        discoveredFiles.push({
          relPath: rel.replace(/\\/g, '/'),
          pointer,
          summary,
          sizeBytes: st.size,
          updatedAt: Math.floor(st.mtimeMs || Date.now()),
        })
        rawExcerpts.push({
          pointer,
          relPath: rel.replace(/\\/g, '/'),
          excerpt: excerpt.slice(0, 720),
        })
      } catch {
        /* ignore unreadable file */
      }
    }

    const walkDir = (dirPath, depth) => {
      if (depth > maxDepth || discoveredFiles.length >= maxFiles) return
      let entries = []
      try {
        entries = readdirSync(dirPath, { withFileTypes: true })
      } catch {
        return
      }
      const priorityFiles = []
      const normalFiles = []
      const subDirs = []
      for (const ent of entries) {
        const full = join(dirPath, ent.name)
        const rel = relative(wsPath, full)
        if (!rel || isSensitivePath(rel)) continue
        if (ent.isFile()) {
          if (PRIORITY_ROOT_FILES.has(ent.name.toLowerCase())) priorityFiles.push(full)
          else if (READABLE_DOC_EXTS.has(extname(ent.name).toLowerCase())) normalFiles.push(full)
        } else if (ent.isDirectory()) {
          subDirs.push({ name: ent.name, full })
        }
      }
      /* Prioritize high-signal profile/people/study/project/docs directories first. */
      const dirPriority = (name) => {
        if (/^(生活档案|个人|人脉|联系人|关系|profile|about|学习|研究|兴趣项目|项目|docs?|复盘|健康)$/i.test(name)) return 0
        if (/^(工具|社交|娱乐|notes?|specs?)$/i.test(name)) return 1
        return 2
      }
      subDirs.sort((a, b) => dirPriority(a.name) - dirPriority(b.name))

      for (const f of priorityFiles) tryInspectFile(f)
      for (const f of normalFiles.slice(0, depth === 0 ? 8 : 5)) tryInspectFile(f)
      for (const d of subDirs.slice(0, 12)) {
        if (discoveredFiles.length >= maxFiles) break
        walkDir(d.full, depth + 1)
      }
    }

    walkDir(wsPath, 0)

    const combinedText = discoveredFiles.map((f) => `${f.relPath}: ${f.summary}`).join(' ; ')
    return {
      keyFiles: discoveredFiles,
      rawExcerpts,
      summary: combinedText.slice(0, 680),
      keywords: extractTopKeywords(combinedText, 24),
    }
  }

  const exploreOnce = async ({
    force = false,
    deep = true,
    workspaceIds = null,
    focusTopic = '',
    maxWorkspaces = 6,
    maxSessions = 20,
  } = {}) => {
    if (exploring) return { ok: true, skipped: true, reason: 'already-exploring' }
    if (!force && isBusy()) return { ok: true, skipped: true, reason: 'foreground-busy' }
    exploring = true
    let workspacesExplored = 0
    let sessionsExplored = 0
    let workspaceFactsProjected = 0
    let userFactsSynthesized = 0
    const synthesisEvidence = []
    try {
      const allowedSet = new Set(
        (typeof getAllowedWorkspaceIds === 'function' ? getAllowedWorkspaceIds() : []).filter(
          (x) => typeof x === 'string' && x.trim(),
        ),
      )
      const requestedSet = new Set(
        (Array.isArray(workspaceIds) ? workspaceIds : []).filter((x) => typeof x === 'string' && x.trim()),
      )
      const allWorkspaces = typeof amadeus.listDshWorkspaces === 'function' ? amadeus.listDshWorkspaces() : []
      let targetWorkspaces = allowedSet.size > 0 ? allWorkspaces.filter((w) => allowedSet.has(w.id)) : allWorkspaces
      if (requestedSet.size > 0) {
        const filtered = targetWorkspaces.filter((w) => requestedSet.has(w.id))
        if (filtered.length > 0) targetWorkspaces = filtered
      }
      targetWorkspaces = targetWorkspaces.slice(0, maxWorkspaces)

      for (const ws of targetWorkspaces) {
        const scanned = deepScanWorkspaceReadOnly(ws.path, { maxFiles: deep ? 22 : 10, maxDepth: deep ? 3 : 1 })
        const rec = knowledgeIndex.upsertWorkspaceAtlas({
          workspaceId: ws.id,
          title: ws.title || ws.id,
          path: ws.path || '',
          summary: scanned.summary || `工作区 ${ws.title || ws.id}（${ws.sessionCount || 0} 个关联会话）`,
          keywords: scanned.keywords,
          entities: scanned.keyFiles.map((f) => f.relPath),
          keyFiles: scanned.keyFiles,
          recentProgress: `已深度索引 ${scanned.keyFiles.length} 份文档`,
        })
        if (rec) {
          workspacesExplored += 1
          for (const ex of scanned.rawExcerpts.slice(0, 12)) {
            synthesisEvidence.push(`[文件|工作区=${rec.title}|ptr=${ex.pointer}]\n${ex.excerpt}`)
          }
          if (typeof amadeus.publishSharedWorkspaceFact === 'function' && scanned.summary) {
            amadeus.publishSharedWorkspaceFact({
              originSessionId: 'amadeus-proactive-explorer',
              title: `知识索引:${rec.title}`,
              summary: `${rec.title} (${rec.keyFiles.length}份文档): ${scanned.summary.slice(0, 220)}`,
              classification: 'shared-workspace-fact',
            })
            workspaceFactsProjected += 1
          }
        }
      }

      if (typeof amadeus.listDshSessions === 'function') {
        const sessions = (await amadeus.listDshSessions().catch(() => [])).slice(0, maxSessions)
        for (const sess of sessions) {
          let tailSummary = sess.title || sess.sessionId
          let transcriptBlock = ''
          const toolsUsed = []
          let msgCount = 0
          if (typeof amadeus.readDshSessionTail === 'function') {
            const tail = await amadeus.readDshSessionTail(sess.sessionId, deep ? 14 : 8).catch(() => null)
            if (tail && tail.ok) {
              msgCount = Number(tail.messageCount) || (tail.messages ? tail.messages.length : 0)
              const excerpts = []
              for (const m of tail.messages || []) {
                if (Array.isArray(m.toolsCalled)) toolsUsed.push(...m.toolsCalled)
                if (m.text && m.text.trim()) {
                  excerpts.push(`${m.role}: ${redactSecretTokens(m.text.trim()).slice(0, 220)}`)
                }
              }
              if (excerpts.length > 0) {
                tailSummary = excerpts.slice(-4).join(' | ')
                transcriptBlock = excerpts.slice(-6).join('\n')
              }
            }
          }
          const pointer = `session:${sess.sessionId}#msg:${msgCount}`
          const sRec = knowledgeIndex.upsertSessionAtlas({
            sessionId: sess.sessionId,
            title: sess.title || sess.sessionId,
            cwd: sess.cwd || null,
            summary: tailSummary,
            keywords: extractTopKeywords(`${sess.title || ''} ${tailSummary}`, 16),
            toolsUsed,
            pointer,
            messageCount: msgCount,
            updatedAt: sess.updatedAt || Date.now(),
          })
          if (sRec) {
            sessionsExplored += 1
            if (transcriptBlock) {
              synthesisEvidence.push(`[历史会话|标题=${sRec.title}|ptr=${pointer}]\n${transcriptBlock.slice(0, 620)}`)
            }
          }
        }
      }

      /* Real LLM Semantic User Model & Project Synthesis (grounded strictly in read evidence, zero invention, zero secrets). */
      let synthMeta = null
      if (deep && typeof synthesizeWithLlm === 'function' && synthesisEvidence.length > 0) {
        const evidenceCorpus = redactSecretTokens(synthesisEvidence.join('\n\n')).slice(0, 12000)
        const synthesized = await synthesizeWithLlm({
          focusTopic: String(focusTopic || '全面提炼用户的真实身份背景、学业/研究方向、日常事务、活跃项目与交互习惯'),
          evidenceCorpus,
        }).catch((err) => ({ userModel: [], meta: { ok: false, error: err instanceof Error ? err.message : String(err) } }))
        synthMeta = synthesized?.meta || null
        if (synthesized && Array.isArray(synthesized.userModel)) {
          for (const item of synthesized.userModel.slice(0, 18)) {
            if (!item || typeof item.value !== 'string' || !item.value.trim()) continue
            const rawRefs = Array.isArray(item.sourceRefs)
              ? item.sourceRefs
              : Array.isArray(item.evidenceRefs)
                ? item.evidenceRefs
                : typeof item.sourceRefs === 'string' && item.sourceRefs.trim()
                  ? [item.sourceRefs.trim()]
                  : typeof item.sourceRef === 'string' && item.sourceRef.trim()
                    ? [item.sourceRef.trim()]
                    : typeof item.source === 'string' && item.source.trim()
                      ? [item.source.trim()]
                      : []
            const refs = rawRefs.filter((r) => typeof r === 'string' && r.trim())
            if (refs.length === 0) continue
            const saved = knowledgeIndex.upsertUserFact({
              category: item.category || 'identity',
              key: item.key || `fact-${userFactsSynthesized + 1}`,
              value: item.value,
              provenance: item.provenance === 'inference' ? 'inference' : 'fact',
              confidence: typeof item.confidence === 'number' ? item.confidence : 0.88,
              sourceRefs: refs,
            })
            if (saved) userFactsSynthesized += 1
          }
        }
        knowledgeIndex.markDeepExploreCompleted()
      }

      lastRunAt = Date.now()
      totalRuns += 1
      return {
        ok: true,
        skipped: false,
        deep: Boolean(deep),
        workspacesExplored,
        sessionsExplored,
        workspaceFactsProjected,
        userFactsSynthesized,
        evidenceChunksRead: synthesisEvidence.length,
        synthMeta,
        indexStats: knowledgeIndex.snapshot().counts,
      }
    } finally {
      exploring = false
    }
  }

  const needsAutoDeepExplore = async () => {
    if (exploring) return { needed: false, reason: 'already-exploring' }
    const snap = knowledgeIndex.snapshot()
    if ((snap.counts.groundedUserModel || 0) < 5) {
      return { needed: true, reason: `groundedUserModel=${snap.counts.groundedUserModel || 0} (<5)` }
    }
    const allWs = typeof amadeus.listDshWorkspaces === 'function' ? amadeus.listDshWorkspaces() : []
    for (const ws of allWs) {
      if (!snap.workspaceAtlas.some((w) => w.workspaceId === ws.id)) {
        return { needed: true, reason: `unindexed-workspace:${ws.title || ws.id}` }
      }
    }
    if (typeof amadeus.listDshSessions === 'function') {
      const sessions = (await amadeus.listDshSessions().catch(() => [])).slice(0, 12)
      const cursorMap = snap.exploreCursor?.exploredSessionUpdatedAt || {}
      for (const s of sessions) {
        if (!cursorMap[s.sessionId] || (s.updatedAt && s.updatedAt > cursorMap[s.sessionId])) {
          return { needed: true, reason: `unindexed-or-updated-session:${s.sessionId}` }
        }
      }
    }
    return { needed: false, reason: 'index-up-to-date' }
  }

  return {
    exploreOnce,
    needsAutoDeepExplore,
    status: () => ({ exploring, lastRunAt, totalRuns }),
  }
}
