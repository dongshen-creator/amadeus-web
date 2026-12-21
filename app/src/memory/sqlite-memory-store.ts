/* Stage D · Group D0: Recoverable SQLite + FTS5 Memory Store running on a dedicated Node Worker Thread.
 * Design guarantees:
 *  - Zero external npm dependencies (uses Node 24 built-in `node:sqlite` + FTS5 verified on DSH embedded Node 24.22.3)
 *  - Synchronous SQLite disk I/O runs strictly inside a Worker Thread (never blocks DSH main event loop!)
 *  - Embedded Worker script (`eval: true`) guarantees single-chunk bundle compatibility (`CHUNKS=1`)
 *  - Corruption detection copies bad DB to `.corrupt.<ts>`, raises alert, refuses silent empty overwrite, degrades gracefully
 *  - CJK bigram + ASCII FTS5 tokenization for accurate Chinese + code identifier search even when embedding models are absent
 *  - Retraction tombstones block late async vector/derived writes across restarts
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type {
  CanonicalAssetInput,
  CanonicalAssetRef,
  CanonicalMemoryInput,
  CanonicalMemoryRecord,
  EmbeddingSlotDescriptor,
  EmbeddingVectorHit,
  EmbeddingVectorWrite,
  EvidenceLink,
  MemoryRecordKind,
  MemoryRecordStatus,
  MemorySearchHit,
  MemorySearchQuery,
  MemoryStoreStatus,
} from './types.ts'

export const MEMORY_SCHEMA_VERSION = 1

export function tokenizeForCjkFts(text: string): string {
  const raw = String(text || '').trim().toLowerCase()
  if (!raw) return ''
  const parts: string[] = []
  const seen = new Set<string>()
  const push = (tok: string): void => {
    if (!tok || seen.has(tok)) return
    seen.add(tok)
    parts.push(tok)
  }
  /* Keep ASCII/alphanumeric/underscore/path-like words intact for code identifiers */
  const asciiMatches = raw.match(/[a-z0-9_./:-]{2,}/g) ?? []
  for (const m of asciiMatches) {
    push(m)
    for (const seg of m.split(/[/._:-]+/)) {
      if (seg.length >= 2) push(seg)
    }
  }
  /* Generate CJK character bigrams (+ single char fallback for 1-char segments) */
  const cjkRuns = raw.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) ?? []
  for (const run of cjkRuns) {
    if (run.length === 1) {
      push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      push(run.slice(i, i + 2))
    }
    if (run.length <= 6) push(run)
  }
  return parts.join(' ')
}

export function isLocalTrustDomain(td: string): boolean {
  const s = String(td || '').trim().toLowerCase()
  return s === 'local-foreground' || s === 'local-private' || s === 'local-trusted' || s === 'owner-local' || s === 'local'
}

export function canAudienceReadTrustDomain(callerTrustDomain: string, recordTrustDomain: string): boolean {
  if (isLocalTrustDomain(callerTrustDomain)) return true
  return !isLocalTrustDomain(recordTrustDomain)
}

/* Worker thread source executed via `new Worker(source, { eval: true })` so tsdown bundles into 1 clean chunk! */
const SQLITE_WORKER_SOURCE = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dbPath = workerData.dbPath;
const SCHEMA_VERSION = workerData.schemaVersion || 1;
let db = null;

function tokenizeForCjkFts(text) {
  const raw = String(text || '').trim().toLowerCase();
  if (!raw) return '';
  const parts = [];
  const seen = new Set();
  const push = (t) => { if (!t || seen.has(t)) return; seen.add(t); parts.push(t); };
  const ascii = raw.match(/[a-z0-9_./:-]{2,}/g) || [];
  for (const m of ascii) {
    push(m);
    for (const seg of m.split(/[/._:-]+/)) { if (seg.length >= 2) push(seg); }
  }
  const cjk = raw.match(/[\\u3400-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]+/g) || [];
  for (const run of cjk) {
    if (run.length === 1) { push(run); continue; }
    for (let i = 0; i < run.length - 1; i += 1) push(run.slice(i, i + 2));
    if (run.length <= 6) push(run);
  }
  return parts.join(' ');
}

function isLocalTd(td) {
  const s = String(td || '').trim().toLowerCase();
  return s === 'local-foreground' || s === 'local-private' || s === 'local-trusted' || s === 'owner-local' || s === 'local';
}

function canReadTd(callerTd, recTd) {
  if (isLocalTd(callerTd)) return true;
  return !isLocalTd(recTd);
}

function parseJson(s, fallback) {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
}

function rowToRecord(row) {
  if (!row) return null;
  return {
    recordId: row.record_id,
    eventDedupKey: row.event_dedup_key || null,
    kind: row.kind,
    subjectId: row.subject_id,
    principalId: row.principal_id,
    sourceOriginId: row.source_origin_id,
    canonicalOriginKey: row.canonical_origin_key,
    provenance: row.provenance,
    trustDomain: row.trust_domain,
    status: row.status,
    supersededBy: row.superseded_by || null,
    title: row.title || '',
    content: row.content || '',
    entities: parseJson(row.entities_json, []),
    tags: parseJson(row.tags_json, []),
    assetIds: parseJson(row.asset_ids_json, []),
    dshSessionRef: row.dsh_session_ref || null,
    deliveryLevel: row.delivery_level || 'none',
    confidence: Number(row.confidence ?? 1),
    pinned: Boolean(row.pinned),
    occurredAt: Number(row.occurred_at),
    recordedAt: Number(row.recorded_at),
    validFrom: Number(row.valid_from),
    validUntil: row.valid_until === null || row.valid_until === undefined ? null : Number(row.valid_until),
    retractedAt: row.retracted_at === null || row.retracted_at === undefined ? null : Number(row.retracted_at),
    metadata: parseJson(row.metadata_json, {}),
  };
}

function openAndMigrate() {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  /* Pre-check existing non-empty file magic header so corrupt binary files are NEVER silently overwritten! */
  if (fs.existsSync(dbPath)) {
    const stat = fs.statSync(dbPath);
    if (stat.size > 0) {
      const fd = fs.openSync(dbPath, 'r');
      const hdr = Buffer.alloc(16);
      const readLen = fs.readSync(fd, hdr, 0, 16, 0);
      fs.closeSync(fd);
      const magic = hdr.subarray(0, readLen).toString('utf8');
      if (!magic.startsWith('SQLite format 3')) {
        throw new Error('CORRUPT_DB_HEADER: invalid SQLite magic header');
      }
    }
  }

  db = new DatabaseSync(dbPath);
  const qc = db.prepare('PRAGMA quick_check').get();
  const qcVal = qc ? Object.values(qc)[0] : 'error';
  if (String(qcVal).toLowerCase() !== 'ok') {
    db.close();
    db = null;
    throw new Error('CORRUPT_DB_CHECK: PRAGMA quick_check=' + qcVal);
  }
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(\`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS canonical_records (
        record_id TEXT PRIMARY KEY,
        event_dedup_key TEXT UNIQUE,
        kind TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        source_origin_id TEXT NOT NULL,
        canonical_origin_key TEXT NOT NULL,
        provenance TEXT NOT NULL,
        trust_domain TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by TEXT,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        entities_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        asset_ids_json TEXT NOT NULL DEFAULT '[]',
        dsh_session_ref TEXT,
        delivery_level TEXT NOT NULL DEFAULT 'none',
        confidence REAL NOT NULL DEFAULT 1.0,
        pinned INTEGER NOT NULL DEFAULT 0,
        occurred_at INTEGER NOT NULL,
        recorded_at INTEGER NOT NULL,
        valid_from INTEGER NOT NULL,
        valid_until INTEGER,
        retracted_at INTEGER,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_rec_subject ON canonical_records(subject_id, status, occurred_at);
      CREATE INDEX IF NOT EXISTS idx_rec_origin ON canonical_records(canonical_origin_key);
      CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
        record_id UNINDEXED,
        fts_tokens
      );
      CREATE TABLE IF NOT EXISTS evidence_links (
        link_id TEXT PRIMARY KEY,
        source_record_id TEXT NOT NULL,
        derived_record_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ev_src ON evidence_links(source_record_id);
      CREATE INDEX IF NOT EXISTS idx_ev_dst ON evidence_links(derived_record_id);
      CREATE TABLE IF NOT EXISTS retraction_tombstones (
        record_id TEXT PRIMARY KEY,
        retracted_at INTEGER NOT NULL,
        reason TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS canonical_assets (
        asset_id TEXT PRIMARY KEY,
        modality TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        trust_domain TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        captured_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS embedding_slots (
        slot_id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL,
        model_revision TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        modality TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS embedding_vectors (
        slot_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        asset_id TEXT,
        vector_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (slot_id, record_id)
      );
      CREATE TABLE IF NOT EXISTS kv_meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    \`);
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(SCHEMA_VERSION, Date.now());
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function cosineSim(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function handleRequest(op, payload) {
  if (op === 'init') {
    openAndMigrate();
    return { ok: true, schemaVersion: SCHEMA_VERSION };
  }
  if (op === 'close') {
    if (db) { try { db.close(); } catch {} db = null; }
    return { ok: true };
  }
  if (!db) throw new Error('DB_NOT_OPEN');

  switch (op) {
    case 'putRecord': {
      const r = payload;
      const tomb = db.prepare('SELECT record_id FROM retraction_tombstones WHERE record_id = ?').get(r.recordId);
      if (tomb) {
        return { ok: false, code: 'retracted-tombstone', deduplicated: false };
      }
      if (r.eventDedupKey) {
        const dup = db.prepare('SELECT * FROM canonical_records WHERE event_dedup_key = ?').get(r.eventDedupKey);
        if (dup) {
          return { ok: true, deduplicated: true, record: rowToRecord(dup) };
        }
      }
      const existing = db.prepare('SELECT * FROM canonical_records WHERE record_id = ?').get(r.recordId);
      if (existing && existing.status === 'retracted') {
        return { ok: false, code: 'retracted-tombstone', deduplicated: false };
      }
      const ftsText = tokenizeForCjkFts([r.title, r.content, ...(r.entities || []), ...(r.tags || [])].join(' '));
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(\`
          INSERT OR REPLACE INTO canonical_records (
            record_id, event_dedup_key, kind, subject_id, principal_id, source_origin_id,
            canonical_origin_key, provenance, trust_domain, status, superseded_by, title, content,
            entities_json, tags_json, asset_ids_json, dsh_session_ref, delivery_level, confidence,
            pinned, occurred_at, recorded_at, valid_from, valid_until, retracted_at, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        \`).run(
          r.recordId, r.eventDedupKey, r.kind, r.subjectId, r.principalId, r.sourceOriginId,
          r.canonicalOriginKey, r.provenance, r.trustDomain, r.status, r.supersededBy, r.title, r.content,
          JSON.stringify(r.entities || []), JSON.stringify(r.tags || []), JSON.stringify(r.assetIds || []),
          r.dshSessionRef, r.deliveryLevel, r.confidence, r.pinned ? 1 : 0,
          r.occurredAt, r.recordedAt, r.validFrom, r.validUntil, r.retractedAt, JSON.stringify(r.metadata || {})
        );
        db.prepare('DELETE FROM records_fts WHERE record_id = ?').run(r.recordId);
        if (r.status === 'active') {
          db.prepare('INSERT INTO records_fts (record_id, fts_tokens) VALUES (?, ?)').run(r.recordId, ftsText);
        }
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
      const saved = db.prepare('SELECT * FROM canonical_records WHERE record_id = ?').get(r.recordId);
      return { ok: true, deduplicated: false, record: rowToRecord(saved) };
    }

    case 'getRecord': {
      const row = db.prepare('SELECT * FROM canonical_records WHERE record_id = ?').get(payload.recordId);
      return rowToRecord(row);
    }

    case 'listRecords': {
      const clauses = [];
      const args = [];
      if (payload.subjectId) { clauses.push('subject_id = ?'); args.push(payload.subjectId); }
      if (payload.status) { clauses.push('status = ?'); args.push(payload.status); }
      if (payload.kind) { clauses.push('kind = ?'); args.push(payload.kind); }
      const where = clauses.length > 0 ? ' WHERE ' + clauses.join(' AND ') : '';
      const limit = Math.max(1, Math.min(500, Number(payload.limit) || 200));
      const rows = db.prepare('SELECT * FROM canonical_records' + where + ' ORDER BY occurred_at DESC LIMIT ?').all(...args, limit);
      return rows.map(rowToRecord);
    }

    case 'updateRecordStatus': {
      const { recordId, status, supersededBy, retractedAt } = payload;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE canonical_records SET status = ?, superseded_by = COALESCE(?, superseded_by), retracted_at = COALESCE(?, retracted_at) WHERE record_id = ?')
          .run(status, supersededBy ?? null, retractedAt ?? null, recordId);
        if (status !== 'active') {
          db.prepare('DELETE FROM records_fts WHERE record_id = ?').run(recordId);
        }
        if (status === 'retracted') {
          db.prepare('INSERT OR REPLACE INTO retraction_tombstones (record_id, retracted_at, reason) VALUES (?, ?, ?)').run(recordId, retractedAt || Date.now(), payload.reason || 'retracted');
          db.prepare('DELETE FROM embedding_vectors WHERE record_id = ?').run(recordId);
        }
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
      return { ok: true };
    }

    case 'isRetracted': {
      const row = db.prepare('SELECT record_id FROM retraction_tombstones WHERE record_id = ?').get(payload.recordId);
      return Boolean(row);
    }

    case 'addEvidenceLink': {
      const l = payload;
      db.prepare('INSERT OR REPLACE INTO evidence_links (link_id, source_record_id, derived_record_id, relation, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(l.linkId, l.sourceRecordId, l.derivedRecordId, l.relation, l.createdAt);
      return { ok: true };
    }

    case 'getEvidenceLinksFrom': {
      const rows = db.prepare('SELECT * FROM evidence_links WHERE source_record_id = ?').all(payload.sourceRecordId);
      return rows.map((r) => ({
        linkId: r.link_id,
        sourceRecordId: r.source_record_id,
        derivedRecordId: r.derived_record_id,
        relation: r.relation,
        createdAt: Number(r.created_at),
      }));
    }

    case 'getEvidenceLinksTo': {
      const rows = db.prepare('SELECT * FROM evidence_links WHERE derived_record_id = ?').all(payload.derivedRecordId);
      return rows.map((r) => ({
        linkId: r.link_id,
        sourceRecordId: r.source_record_id,
        derivedRecordId: r.derived_record_id,
        relation: r.relation,
        createdAt: Number(r.created_at),
      }));
    }

    case 'searchFts': {
      const q = payload;
      const nowMs = typeof q.nowMs === 'number' ? q.nowMs : Date.now();
      const limit = Math.max(1, Math.min(100, Number(q.limit) || 20));
      const tokens = tokenizeForCjkFts(q.query || '').split(/\\s+/).filter(Boolean).slice(0, 16);
      if (tokens.length === 0) return [];
      const matchExpr = tokens.map((t) => '"' + t.replace(/"/g, '') + '"').join(' OR ');
      const rows = db.prepare(\`
        SELECT c.*, bm25(records_fts) AS bm25_rank
        FROM records_fts f
        JOIN canonical_records c ON c.record_id = f.record_id
        WHERE records_fts MATCH ?
        ORDER BY bm25_rank ASC
        LIMIT ?
      \`).all(matchExpr, limit * 4);

      const out = [];
      for (const row of rows) {
        const rec = rowToRecord(row);
        if (!rec) continue;
        if (!q.includeAuditRetracted && rec.status !== 'active') continue;
        if (q.subjectId && rec.subjectId !== q.subjectId) continue;
        if (!canReadTd(q.callerTrustDomain || 'external-untrusted', rec.trustDomain)) continue;
        if (rec.validUntil !== null && rec.validUntil <= nowMs) continue;
        if (Array.isArray(q.kinds) && q.kinds.length > 0 && !q.kinds.includes(rec.kind)) continue;
        if (q.timeRange && typeof q.timeRange.fromMs === 'number' && rec.occurredAt < q.timeRange.fromMs) continue;
        if (q.timeRange && typeof q.timeRange.toMs === 'number' && rec.occurredAt > q.timeRange.toMs) continue;
        if (Array.isArray(q.entities) && q.entities.length > 0) {
          const lowSet = new Set(rec.entities.map((e) => String(e).toLowerCase()));
          if (!q.entities.some((want) => lowSet.has(String(want).toLowerCase()))) continue;
        }
        const rankScore = 1 / (1 + Math.max(0, Math.abs(Number(row.bm25_rank) || 0)));
        out.push({ recordId: rec.recordId, rankScore, record: rec });
        if (out.length >= limit) break;
      }
      return out;
    }

    case 'putCanonicalAssetMeta': {
      const a = payload;
      db.prepare(\`
        INSERT OR REPLACE INTO canonical_assets
          (asset_id, modality, mime_type, sha256, bytes, file_path, subject_id, trust_domain, summary, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      \`).run(a.assetId, a.modality, a.mimeType, a.sha256, a.bytes, a.filePath, a.subjectId, a.trustDomain, a.summary, a.capturedAt);
      return { ok: true };
    }

    case 'getCanonicalAssetMeta': {
      const row = db.prepare('SELECT * FROM canonical_assets WHERE asset_id = ?').get(payload.assetId);
      if (!row) return null;
      return {
        assetId: row.asset_id,
        modality: row.modality,
        mimeType: row.mime_type,
        sha256: row.sha256,
        bytes: Number(row.bytes),
        filePath: row.file_path,
        subjectId: row.subject_id,
        trustDomain: row.trust_domain,
        summary: row.summary || '',
        capturedAt: Number(row.captured_at),
      };
    }

    case 'upsertEmbeddingSlot': {
      const s = payload;
      db.prepare(\`
        INSERT OR REPLACE INTO embedding_slots (slot_id, model_id, model_revision, dimensions, modality, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      \`).run(s.slotId, s.modelId, s.modelRevision, s.dimensions, s.modality, s.active ? 1 : 0, s.createdAt);
      return { ok: true };
    }

    case 'listEmbeddingSlots': {
      return db.prepare('SELECT * FROM embedding_slots ORDER BY created_at ASC').all().map((s) => ({
        slotId: s.slot_id,
        modelId: s.model_id,
        modelRevision: s.model_revision,
        dimensions: Number(s.dimensions),
        modality: s.modality,
        active: Boolean(s.active),
        createdAt: Number(s.created_at),
      }));
    }

    case 'putEmbeddingVector': {
      const v = payload;
      /* Tombstone guard: late async vector write arriving after retraction MUST be rejected! */
      const tomb = db.prepare('SELECT record_id FROM retraction_tombstones WHERE record_id = ?').get(v.recordId);
      if (tomb) return { ok: false, code: 'retracted-tombstone' };
      const rec = db.prepare('SELECT status FROM canonical_records WHERE record_id = ?').get(v.recordId);
      if (!rec || rec.status !== 'active') return { ok: false, code: 'record-not-active' };
      db.prepare(\`
        INSERT OR REPLACE INTO embedding_vectors (slot_id, record_id, asset_id, vector_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
      \`).run(v.slotId, v.recordId, v.assetId ?? null, JSON.stringify(v.vector), v.updatedAt);
      return { ok: true };
    }

    case 'searchEmbeddingSlot': {
      const { slotId, queryVector, subjectId, callerTrustDomain, nowMs, limit } = payload;
      const ts = typeof nowMs === 'number' ? nowMs : Date.now();
      const maxOut = Math.max(1, Math.min(100, Number(limit) || 20));
      const rows = db.prepare(\`
        SELECT v.slot_id, v.record_id, v.asset_id, v.vector_json, c.subject_id, c.trust_domain, c.status, c.valid_until
        FROM embedding_vectors v
        JOIN canonical_records c ON c.record_id = v.record_id
        WHERE v.slot_id = ? AND c.status = 'active'
      \`).all(slotId);
      const scored = [];
      for (const r of rows) {
        if (subjectId && r.subject_id !== subjectId) continue;
        if (!canReadTd(callerTrustDomain || 'external-untrusted', r.trust_domain)) continue;
        if (r.valid_until !== null && r.valid_until !== undefined && Number(r.valid_until) <= ts) continue;
        const vec = parseJson(r.vector_json, null);
        const score = cosineSim(queryVector, vec);
        if (score >= -1) {
          scored.push({ slotId: r.slot_id, recordId: r.record_id, assetId: r.asset_id || null, score });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, maxOut);
    }

    case 'kvSet': {
      db.prepare('INSERT OR REPLACE INTO kv_meta (k, v, updated_at) VALUES (?, ?, ?)').run(payload.k, JSON.stringify(payload.v), Date.now());
      return { ok: true };
    }

    case 'kvGet': {
      const row = db.prepare('SELECT v FROM kv_meta WHERE k = ?').get(payload.k);
      return row ? parseJson(row.v, null) : null;
    }

    default:
      throw new Error('UNKNOWN_OP:' + op);
  }
}

parentPort.on('message', (msg) => {
  try {
    const result = handleRequest(msg.op, msg.payload);
    parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
`

export interface SqliteMemoryStoreOptions {
  readonly dbPath: string
  readonly assetDir: string
  readonly onAlert?: (message: string) => void
  readonly now?: () => number
}

export interface PutRecordResult {
  readonly ok: boolean
  readonly code?: 'missing-identity' | 'retracted-tombstone' | 'backend-unavailable' | 'invalid-input'
  readonly deduplicated: boolean
  readonly record?: CanonicalMemoryRecord
  readonly message?: string
}

export interface SqliteMemoryStore {
  status(): MemoryStoreStatus
  putRecord(input: CanonicalMemoryInput): Promise<PutRecordResult>
  getRecord(recordId: string): Promise<CanonicalMemoryRecord | null>
  listRecords(filter?: { readonly subjectId?: string; readonly status?: MemoryRecordStatus; readonly kind?: MemoryRecordKind; readonly limit?: number }): Promise<readonly CanonicalMemoryRecord[]>
  updateRecordStatus(input: {
    readonly recordId: string
    readonly status: MemoryRecordStatus
    readonly supersededBy?: string | null
    readonly retractedAt?: number | null
    readonly reason?: string
  }): Promise<{ readonly ok: boolean; readonly code?: string }>
  isRetracted(recordId: string): Promise<boolean>
  addEvidenceLink(link: EvidenceLink): Promise<{ readonly ok: boolean }>
  getEvidenceLinksFrom(sourceRecordId: string): Promise<readonly EvidenceLink[]>
  getEvidenceLinksTo(derivedRecordId: string): Promise<readonly EvidenceLink[]>
  searchFts(query: MemorySearchQuery): Promise<readonly MemorySearchHit[]>
  putCanonicalAsset(input: CanonicalAssetInput): Promise<{ readonly ok: boolean; readonly code?: string; readonly ref?: CanonicalAssetRef }>
  readCanonicalAsset(assetId: string): Promise<{ readonly ok: boolean; readonly code?: 'asset-missing' | 'asset-corrupt' | 'backend-unavailable'; readonly ref?: CanonicalAssetRef; readonly data?: Buffer }>
  upsertEmbeddingSlot(slot: EmbeddingSlotDescriptor): Promise<{ readonly ok: boolean }>
  listEmbeddingSlots(): Promise<readonly EmbeddingSlotDescriptor[]>
  putEmbeddingVector(entry: EmbeddingVectorWrite): Promise<{ readonly ok: boolean; readonly code?: string }>
  searchEmbeddingSlot(input: {
    readonly slotId: string
    readonly queryVector: readonly number[]
    readonly subjectId?: string
    readonly callerTrustDomain: string
    readonly nowMs?: number
    readonly limit?: number
  }): Promise<readonly EmbeddingVectorHit[]>
  kvSet(key: string, value: unknown): Promise<{ readonly ok: boolean }>
  kvGet<T = unknown>(key: string): Promise<T | null>
  close(): Promise<void>
}

export async function createSqliteMemoryStore(options: SqliteMemoryStoreOptions): Promise<SqliteMemoryStore> {
  const now = options.now ?? (() => Date.now())
  const dbPath = path.resolve(options.dbPath)
  const assetDir = path.resolve(options.assetDir)
  let worker: Worker | null = null
  let ready = false
  let degraded = false
  let corruptBackupPath: string | null = null
  let alertMsg: string | null = null
  let reqSeq = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  const emitAlert = (msg: string): void => {
    alertMsg = msg
    try {
      options.onAlert?.(msg)
    } catch {
      /* isolate alert listener */
    }
  }

  const rpc = <T = unknown>(op: string, payload?: unknown): Promise<T> => {
    if (!worker) {
      return Promise.reject(new Error('WORKER_UNAVAILABLE'))
    }
    const id = ++reqSeq
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      worker!.postMessage({ id, op, payload })
    })
  }

  const startWorker = async (): Promise<void> => {
    worker = new Worker(SQLITE_WORKER_SOURCE, {
      eval: true,
      workerData: { dbPath, schemaVersion: MEMORY_SCHEMA_VERSION },
    })
    worker.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const waiter = pending.get(msg.id)
      if (!waiter) return
      pending.delete(msg.id)
      if (msg.ok) waiter.resolve(msg.result)
      else waiter.reject(new Error(msg.error || 'SQLITE_WORKER_ERROR'))
    })
    worker.on('error', (err) => {
      degraded = true
      ready = false
      emitAlert(`SQLite memory worker error: ${err.message}`)
      for (const [, w] of pending) w.reject(err)
      pending.clear()
    })
    worker.on('exit', () => {
      worker = null
      for (const [, w] of pending) w.reject(new Error('SQLITE_WORKER_EXITED'))
      pending.clear()
    })

    try {
      await rpc('init')
      ready = true
      degraded = false
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      ready = false
      degraded = true
      /* Preserve corrupt DB by backing it up to `.corrupt.<ts>` and REFUSING silent empty overwrite! */
      if (fs.existsSync(dbPath) && /CORRUPT|not a database|malformed|disk image/i.test(msg)) {
        const backup = `${dbPath}.corrupt.${now()}`
        try {
          fs.copyFileSync(dbPath, backup)
          corruptBackupPath = backup
        } catch {
          corruptBackupPath = null
        }
      }
      emitAlert(`SQLite memory store degraded (${msg})${corruptBackupPath ? `; backed up to ${corruptBackupPath}` : ''}`)
      if (worker) {
        await worker.terminate().catch(() => {})
        worker = null
      }
    }
  }

  await startWorker()

  const store: SqliteMemoryStore = {
    status(): MemoryStoreStatus {
      return Object.freeze({
        ready,
        degraded,
        schemaVersion: MEMORY_SCHEMA_VERSION,
        dbPath,
        assetDir,
        corruptBackupPath,
        alert: alertMsg,
        workerActive: worker !== null,
      })
    },

    async putRecord(input) {
      if (!ready || degraded) {
        return { ok: false, code: 'backend-unavailable', deduplicated: false, message: alertMsg ?? 'memory store degraded' }
      }
      if (
        !String(input.recordId || '').trim() ||
        !String(input.subjectId || '').trim() ||
        !String(input.principalId || '').trim() ||
        !String(input.sourceOriginId || '').trim() ||
        !String(input.trustDomain || '').trim()
      ) {
        return {
          ok: false,
          code: 'missing-identity',
          deduplicated: false,
          message: 'D0 identity guard: recordId, subjectId, principalId, sourceOriginId, and trustDomain are mandatory.',
        }
      }
      const ts = now()
      const normalized: CanonicalMemoryRecord = {
        recordId: input.recordId.trim(),
        eventDedupKey: input.eventDedupKey ? input.eventDedupKey.trim() : null,
        kind: input.kind,
        subjectId: input.subjectId.trim(),
        principalId: input.principalId.trim(),
        sourceOriginId: input.sourceOriginId.trim(),
        canonicalOriginKey: (input.canonicalOriginKey || input.sourceOriginId).trim(),
        provenance: input.provenance,
        trustDomain: input.trustDomain.trim().toLowerCase(),
        status: 'active',
        supersededBy: null,
        title: String(input.title || '').trim(),
        content: String(input.content || '').trim(),
        entities: [...(input.entities ?? [])].map((e) => String(e).trim()).filter(Boolean),
        tags: [...(input.tags ?? [])].map((t) => String(t).trim()).filter(Boolean),
        assetIds: [...(input.assetIds ?? [])].map((a) => String(a).trim()).filter(Boolean),
        dshSessionRef: input.dshSessionRef ? String(input.dshSessionRef).trim() : null,
        deliveryLevel: input.deliveryLevel ?? 'none',
        confidence: typeof input.confidence === 'number' && Number.isFinite(input.confidence) ? Math.max(0, Math.min(1, input.confidence)) : 1,
        pinned: Boolean(input.pinned),
        occurredAt: input.occurredAt,
        recordedAt: ts,
        validFrom: input.validFrom ?? input.occurredAt,
        validUntil: input.validUntil ?? null,
        retractedAt: null,
        metadata: input.metadata ?? {},
      }
      return rpc<PutRecordResult>('putRecord', normalized)
    },

    async getRecord(recordId) {
      if (!ready || degraded) return null
      return rpc<CanonicalMemoryRecord | null>('getRecord', { recordId })
    },

    async listRecords(filter = {}) {
      if (!ready || degraded) return []
      return rpc<CanonicalMemoryRecord[]>('listRecords', filter)
    },

    async updateRecordStatus(input) {
      if (!ready || degraded) return { ok: false, code: 'backend-unavailable' }
      return rpc<{ ok: boolean }>('updateRecordStatus', input)
    },

    async isRetracted(recordId) {
      if (!ready || degraded) return false
      return rpc<boolean>('isRetracted', { recordId })
    },

    async addEvidenceLink(link) {
      if (!ready || degraded) return { ok: false }
      return rpc<{ ok: boolean }>('addEvidenceLink', link)
    },

    async getEvidenceLinksFrom(sourceRecordId) {
      if (!ready || degraded) return []
      return rpc<EvidenceLink[]>('getEvidenceLinksFrom', { sourceRecordId })
    },

    async getEvidenceLinksTo(derivedRecordId) {
      if (!ready || degraded) return []
      return rpc<EvidenceLink[]>('getEvidenceLinksTo', { derivedRecordId })
    },

    async searchFts(query) {
      if (!ready || degraded) return []
      return rpc<MemorySearchHit[]>('searchFts', query)
    },

    async putCanonicalAsset(input) {
      if (!ready || degraded) return { ok: false, code: 'backend-unavailable' }
      if (!String(input.assetId || '').trim() || !String(input.subjectId || '').trim()) {
        return { ok: false, code: 'missing-identity' }
      }
      const buf = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data)
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
      fs.mkdirSync(assetDir, { recursive: true })
      const filePath = path.join(assetDir, `${sha256}.bin`)
      if (!fs.existsSync(filePath)) {
        const tmpPath = `${filePath}.tmp.${process.pid}.${now()}`
        fs.writeFileSync(tmpPath, buf)
        fs.renameSync(tmpPath, filePath)
      }
      const ref: CanonicalAssetRef = Object.freeze({
        assetId: input.assetId.trim(),
        modality: input.modality,
        mimeType: input.mimeType,
        sha256,
        bytes: buf.byteLength,
        filePath,
        subjectId: input.subjectId.trim(),
        trustDomain: input.trustDomain.trim().toLowerCase(),
        summary: String(input.summary || '').trim(),
        capturedAt: input.capturedAt,
      })
      await rpc('putCanonicalAssetMeta', ref)
      return { ok: true, ref }
    },

    async readCanonicalAsset(assetId) {
      if (!ready || degraded) return { ok: false, code: 'backend-unavailable' }
      const ref = await rpc<CanonicalAssetRef | null>('getCanonicalAssetMeta', { assetId })
      if (!ref || !fs.existsSync(ref.filePath)) {
        return { ok: false, code: 'asset-missing', ...(ref ? { ref } : {}) }
      }
      try {
        const data = fs.readFileSync(ref.filePath)
        const digest = crypto.createHash('sha256').update(data).digest('hex')
        if (digest !== ref.sha256) {
          return { ok: false, code: 'asset-corrupt', ref }
        }
        return { ok: true, ref, data }
      } catch {
        return { ok: false, code: 'asset-missing', ref }
      }
    },

    async upsertEmbeddingSlot(slot) {
      if (!ready || degraded) return { ok: false }
      return rpc<{ ok: boolean }>('upsertEmbeddingSlot', slot)
    },

    async listEmbeddingSlots() {
      if (!ready || degraded) return []
      return rpc<EmbeddingSlotDescriptor[]>('listEmbeddingSlots')
    },

    async putEmbeddingVector(entry) {
      if (!ready || degraded) return { ok: false, code: 'backend-unavailable' }
      return rpc<{ ok: boolean; code?: string }>('putEmbeddingVector', entry)
    },

    async searchEmbeddingSlot(input) {
      if (!ready || degraded) return []
      return rpc<EmbeddingVectorHit[]>('searchEmbeddingSlot', input)
    },

    async kvSet(key, value) {
      if (!ready || degraded) return { ok: false }
      return rpc<{ ok: boolean }>('kvSet', { k: key, v: value })
    },

    async kvGet<T = unknown>(key: string) {
      if (!ready || degraded) return null
      return rpc<T | null>('kvGet', { k: key })
    },

    async close() {
      if (worker) {
        try {
          await rpc('close')
        } catch {
          /* ignore */
        }
        await worker.terminate().catch(() => {})
        worker = null
      }
      ready = false
    },
  }

  return store
}
