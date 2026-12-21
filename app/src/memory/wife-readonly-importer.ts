/* Spec 026 · G4 (CM-2): Authorized Read-Only One-Way Curated Memory Importer (.wife -> Host Amadeus SQLite DB).
 * Guarantees:
 *  - Prefers public MCP `show` tool first; falls back to read-only directory scan ONLY when MCP lacks bulk output.
 *  - Strictly ONE-WAY read-only: NEVER writes, modifies, or deletes any file in the source directory.
 *  - Deterministic SHA-256 content-hash deduplication -> 100% idempotent & incremental across repeated runs.
 *  - Tagged `sourceOriginId: 'wife-import'`, `trustDomain: 'local-trusted'`, filtered through mechanical secret scanner.
 *  - `dryRun: true` produces count-only stats; ZERO body text or secret snippets in return payload or logs.
 *  - Checks store health upfront and fails honestly on degraded store or write failures (R-1 no fake success).
 *  - Honors BOTH recordId tombstones AND persistent normalized-text tombstones across restarts!
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { containsSensitiveSecretText } from './curation-guardrails.ts'
import {
  CURATED_RETRACTED_TOMBSTONES_KV_KEY,
  normalizeCuratedMemoryText,
  type CuratedMcpToolResult,
} from './curated-mcp-bridge.ts'
import type { SqliteMemoryStore } from './sqlite-memory-store.ts'

export interface CuratedReadOnlyImportOptions {
  readonly store: SqliteMemoryStore
  readonly subjectId?: string
  readonly principalId?: string
  readonly dryRun?: boolean
  readonly invokeMcpShow?: (() => Promise<CuratedMcpToolResult>) | null
  readonly fallbackWifeDir?: string | null
  readonly now?: () => number
}

export interface CuratedReadOnlyImportResult {
  readonly ok: boolean
  readonly dryRun: boolean
  readonly sourceMode: 'mcp-show' | 'readonly-dir-fallback' | 'none'
  readonly totalScanned: number
  readonly importedCount: number
  readonly skippedDuplicates: number
  readonly skippedSecrets: number
  readonly skippedRetracted: number
  readonly failedWrites: number
  readonly errorCode: string | null
}

const READABLE_EXTS = new Set(['.md', '.txt', '.json', '.jsonl'])
const MAX_FALLBACK_FILES = 64
const MAX_IMPORT_ENTRIES = 4096
const MAX_FILE_BYTES = 512 * 1024
const KNOWN_JSON_ARRAY_KEYS = ['memories', 'facts', 'items', 'entries', 'notes', 'records'] as const

function parseMemoryLinesFromText(raw: string): string[] {
  const out: string[] = []
  const lines = String(raw || '').split(/\r?\n/)
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    /* Skip pure markdown headings, horizontal rules, code fences */
    if (/^#{1,6}\s/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed) || /^```/.test(trimmed)) continue
    const cleaned = trimmed.replace(/^[-*+•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim()
    if (cleaned.length < 6) continue
    out.push(cleaned.slice(0, 1200))
  }
  return out
}

function extractEntriesFromJsonValue(parsed: unknown): string[] {
  const out: string[] = []
  const collectArray = (arr: readonly unknown[]): void => {
    for (const item of arr) {
      if (typeof item === 'string' && item.trim().length >= 6) {
        out.push(item.trim().slice(0, 1200))
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        const body = String(rec['fact'] ?? rec['content'] ?? rec['text'] ?? rec['summary'] ?? '').trim()
        if (body.length >= 6) out.push(body.slice(0, 1200))
      }
    }
  }
  if (Array.isArray(parsed)) {
    collectArray(parsed)
    return out
  }
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>
    for (const key of KNOWN_JSON_ARRAY_KEYS) {
      if (Array.isArray(rec[key])) collectArray(rec[key] as readonly unknown[])
    }
    const direct = String(rec['fact'] ?? rec['content'] ?? rec['text'] ?? '').trim()
    if (direct.length >= 6) out.push(direct.slice(0, 1200))
  }
  return out
}

function readTextsFromDirReadOnly(dirPath: string): string[] {
  if (!dirPath || !existsSync(dirPath)) return []
  const texts: string[] = []
  let filesScanned = 0

  const walk = (cur: string, depth: number): void => {
    if (depth > 3 || filesScanned >= MAX_FALLBACK_FILES || texts.length >= MAX_IMPORT_ENTRIES) return
    let entries
    try {
      entries = readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      return
    }
    for (const entry of entries) {
      if (filesScanned >= MAX_FALLBACK_FILES || texts.length >= MAX_IMPORT_ENTRIES) break
      if (entry.name.startsWith('.git') || entry.name === 'node_modules') continue
      const full = join(cur, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.isFile() && READABLE_EXTS.has(extname(entry.name).toLowerCase())) {
        filesScanned += 1
        try {
          const st = statSync(full)
          if (st.size <= 0 || st.size > MAX_FILE_BYTES) continue
          const raw = readFileSync(full, 'utf8')
          const ext = extname(entry.name).toLowerCase()
          if (ext === '.json') {
            try {
              const parsed = JSON.parse(raw) as unknown
              for (const line of extractEntriesFromJsonValue(parsed)) {
                if (texts.length < MAX_IMPORT_ENTRIES) texts.push(line)
              }
            } catch {
              /* Never dump malformed raw JSON syntax into world-fact records */
            }
            continue
          }
          if (ext === '.jsonl') {
            for (const rawLine of raw.split(/\r?\n/)) {
              if (texts.length >= MAX_IMPORT_ENTRIES) break
              const t = rawLine.trim()
              if (!t) continue
              try {
                const parsed = JSON.parse(t) as unknown
                for (const entryText of extractEntriesFromJsonValue(parsed)) {
                  if (texts.length < MAX_IMPORT_ENTRIES) texts.push(entryText)
                }
              } catch {
                /* Skip malformed JSONL line without importing raw JSON noise */
              }
            }
            continue
          }
          for (const line of parseMemoryLinesFromText(raw)) {
            if (texts.length < MAX_IMPORT_ENTRIES) texts.push(line)
          }
        } catch {
          /* ignore unreadable single file */
        }
      }
    }
  }
  walk(dirPath, 0)
  return texts
}

export async function importCuratedMemoriesReadOnly(
  options: CuratedReadOnlyImportOptions,
): Promise<CuratedReadOnlyImportResult> {
  const { store } = options
  const subjectId = String(options.subjectId || 'amadeus').trim() || 'amadeus'
  const principalId = String(options.principalId || 'owner').trim() || 'owner'
  const dryRun = Boolean(options.dryRun)
  const ts = typeof options.now === 'function' ? options.now() : Date.now()

  /* R-1 honest health check upfront: never report ok:true on a degraded or closed store! */
  const st = store.status()
  if (!st.ready || st.degraded) {
    return Object.freeze({
      ok: false,
      dryRun,
      sourceMode: 'none',
      totalScanned: 0,
      importedCount: 0,
      skippedDuplicates: 0,
      skippedSecrets: 0,
      skippedRetracted: 0,
      failedWrites: 0,
      errorCode: 'memory-store-degraded',
    })
  }

  let sourceMode: 'mcp-show' | 'readonly-dir-fallback' | 'none' = 'none'
  let rawEntries: string[] = []

  /* 1. Prefer public MCP `show` tool first (never touch disk unless MCP lacks bulk output). */
  if (typeof options.invokeMcpShow === 'function') {
    try {
      const showRes = await options.invokeMcpShow()
      if (showRes && showRes.ok) {
        if (Array.isArray(showRes.items) && showRes.items.length > 0) {
          rawEntries = showRes.items
            .map((x) => String(x?.text || '').trim().slice(0, 1200))
            .filter((t) => t.length >= 6)
            .slice(0, MAX_IMPORT_ENTRIES)
        } else if (typeof showRes.text === 'string' && showRes.text.trim()) {
          rawEntries = parseMemoryLinesFromText(showRes.text).slice(0, MAX_IMPORT_ENTRIES)
        }
        if (rawEntries.length > 0) sourceMode = 'mcp-show'
      }
    } catch {
      /* fall through to optional read-only fallback */
    }
  }

  /* 2. Fallback read-only directory scan ONLY when MCP show is unavailable or empty. */
  if (rawEntries.length === 0 && typeof options.fallbackWifeDir === 'string' && options.fallbackWifeDir.trim()) {
    const dirEntries = readTextsFromDirReadOnly(options.fallbackWifeDir.trim())
    if (dirEntries.length > 0) {
      rawEntries = dirEntries
      sourceMode = 'readonly-dir-fallback'
    }
  }

  if (rawEntries.length === 0) {
    return Object.freeze({
      ok: true,
      dryRun,
      sourceMode,
      totalScanned: 0,
      importedCount: 0,
      skippedDuplicates: 0,
      skippedSecrets: 0,
      skippedRetracted: 0,
      failedWrites: 0,
      errorCode: null,
    })
  }

  /* Load cross-recordId normalized-text tombstones (from KV index + retracted SQLite records) so forgotten facts NEVER resurrect! */
  const retractedTextSet = new Set<string>()
  try {
    const tombIdx = await store.kvGet<{ normalizedTexts?: string[] }>(CURATED_RETRACTED_TOMBSTONES_KV_KEY)
    if (Array.isArray(tombIdx?.normalizedTexts)) {
      for (const nt of tombIdx.normalizedTexts) if (typeof nt === 'string' && nt.length >= 4) retractedTextSet.add(nt)
    }
    const retractedRows = await store.listRecords({ status: 'retracted', limit: 2048 })
    for (const r of retractedRows) {
      const nt = normalizeCuratedMemoryText(r.content)
      if (nt.length >= 4) retractedTextSet.add(nt)
    }
  } catch {
    /* continue with per-recordId tombstone checks */
  }

  let importedCount = 0
  let skippedDuplicates = 0
  let skippedSecrets = 0
  let skippedRetracted = 0
  let failedWrites = 0
  const seenInBatch = new Set<string>()

  for (const content of rawEntries) {
    /* Mechanical secret filter — never persist or echo secret text! */
    if (containsSensitiveSecretText(content)) {
      skippedSecrets += 1
      continue
    }
    const normalized = content.replace(/\s+/g, ' ').trim().slice(0, 1200)
    const lowerNorm = normalized.toLowerCase()
    const hash = createHash('sha256').update(normalized, 'utf8').digest('hex')
    if (seenInBatch.has(hash)) {
      skippedDuplicates += 1
      continue
    }
    seenInBatch.add(hash)

    const recordId = `wife-imp-${hash.slice(0, 20)}`
    const canonicalOriginKey = `wife-import:${hash}`

    /* Honor BOTH recordId tombstones AND cross-recordId text tombstones across restarts! */
    if (retractedTextSet.has(lowerNorm) || (await store.isRetracted(recordId))) {
      skippedRetracted += 1
      continue
    }
    const existing = await store.getRecord(recordId)
    if (existing) {
      if (existing.status === 'retracted') {
        skippedRetracted += 1
      } else {
        skippedDuplicates += 1
      }
      continue
    }

    if (dryRun) {
      importedCount += 1
      continue
    }

    const putRes = await store.putRecord({
      recordId,
      eventDedupKey: canonicalOriginKey,
      kind: 'world-fact',
      subjectId,
      principalId,
      sourceOriginId: 'wife-import',
      canonicalOriginKey,
      provenance: 'user',
      trustDomain: 'local-trusted',
      title: `Curated Memory ${hash.slice(0, 8)}`,
      content: normalized,
      tags: ['wife-import', 'curated'],
      confidence: 0.9,
      occurredAt: ts,
    })
    if (putRes.ok) {
      if (putRes.deduplicated) skippedDuplicates += 1
      else importedCount += 1
    } else if (putRes.code === 'retracted-tombstone') {
      skippedRetracted += 1
    } else {
      failedWrites += 1
    }
  }

  /* Strictly count-only return — ZERO body text or file paths! */
  return Object.freeze({
    ok: failedWrites === 0,
    dryRun,
    sourceMode,
    totalScanned: rawEntries.length,
    importedCount,
    skippedDuplicates,
    skippedSecrets,
    skippedRetracted,
    failedWrites,
    errorCode: failedWrites > 0 ? 'partial-write-failure' : null,
  })
}
