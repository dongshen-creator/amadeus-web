/* M2 Stage D · Group D0: Memory Contract, Canonical Store & Recoverable SQLite Storage.
 * Verifies all 6 D0 RED -> GREEN assertions:
 *  1. Cross-restart persistence consistency (close + reopen from disk preserves canonical records, FTS5 search, evidence links)
 *  2. Event deduplication (re-submitting same eventDedupKey never creates duplicate experience records)
 *  3. Missing identity/source refusal (never merges unidentified/anonymous input into fake shared history)
 *  4. Corrupt DB preservation (renames/copies to .corrupt.<ts>, alerts, refuses silent empty overwrite)
 *  5. Missing canonical asset file returns honest 'asset-missing' refusal (never crashes or fabricates bytes)
 *  6. Unavailable/corrupt backend degrades gracefully without crashing the host
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSqliteMemoryStore } from '../../src/memory/index.ts'

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('M2 Stage D · D0: Canonical Store & Recoverable SQLite Storage (Worker Thread)', () => {
  it('D0-1 & D0-2: Cross-restart persistence consistency and strict eventDedupKey deduplication', async () => {
    const dir = mkTmpDir('amadeus-d0-persist-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    const store1 = await createSqliteMemoryStore({ dbPath, assetDir })
    expect(store1.status().ready).toBe(true)
    expect(store1.status().degraded).toBe(false)

    const w1 = await store1.putRecord({
      recordId: 'mem-exp-1',
      eventDedupKey: 'evt:session-1:turn-42',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin:chat:42',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '编译链路偏好',
      content: '用户明确偏好本地离线构建并且每次同步前必须清空旧 chunk。',
      occurredAt: 2_400_000_000_000,
    })
    expect(w1.ok).toBe(true)
    expect(w1.deduplicated).toBe(false)

    /* Re-ingesting the EXACT same eventDedupKey MUST deduplicate rather than duplicating experience! */
    const wDup = await store1.putRecord({
      recordId: 'mem-exp-1-retry',
      eventDedupKey: 'evt:session-1:turn-42',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin:chat:42',
      provenance: 'user',
      trustDomain: 'local-foreground',
      title: '编译链路偏好',
      content: '用户明确偏好本地离线构建并且每次同步前必须清空旧 chunk。',
      occurredAt: 2_400_000_000_000,
    })
    expect(wDup.ok).toBe(true)
    expect(wDup.deduplicated).toBe(true)
    expect(wDup.record?.recordId).toBe('mem-exp-1')

    await store1.close()

    /* Reopen completely fresh Worker Thread against the same SQLite DB -> cross-restart consistency! */
    const store2 = await createSqliteMemoryStore({ dbPath, assetDir })
    const fetched = await store2.getRecord('mem-exp-1')
    expect(fetched?.content).toContain('离线构建')
    const all = await store2.listRecords({ subjectId: 'user:primary' })
    expect(all).toHaveLength(1)

    const ftsHits = await store2.searchFts({ query: '离线构建', subjectId: 'user:primary', callerTrustDomain: 'local-foreground' })
    expect(ftsHits.length).toBeGreaterThanOrEqual(1)
    expect(ftsHits[0]!.recordId).toBe('mem-exp-1')

    await store2.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D0-3: Refuses writes missing required identity/source fields (never merges into fake shared history)', async () => {
    const dir = mkTmpDir('amadeus-d0-ident-')
    const store = await createSqliteMemoryStore({
      dbPath: path.join(dir, 'memory.sqlite'),
      assetDir: path.join(dir, 'assets'),
    })

    const bad1 = await store.putRecord({
      recordId: 'mem-anon-1',
      kind: 'world-fact',
      subjectId: '',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-1',
      provenance: 'fact',
      trustDomain: 'local-foreground',
      content: '匿名无主体内容',
      occurredAt: 2_400_000_001_000,
    })
    expect(bad1.ok).toBe(false)
    expect(bad1.code).toBe('missing-identity')

    const bad2 = await store.putRecord({
      recordId: 'mem-nosrc-2',
      kind: 'world-fact',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: '',
      provenance: 'fact',
      trustDomain: 'local-foreground',
      content: '缺少来源标识',
      occurredAt: 2_400_000_001_000,
    })
    expect(bad2.ok).toBe(false)
    expect(bad2.code).toBe('missing-identity')

    expect(await store.listRecords({})).toHaveLength(0)
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D0-4 & D0-6: Corrupt SQLite file is backed up to .corrupt.<ts>, raises alert, refuses silent empty overwrite, and degrades gracefully without crashing host', async () => {
    const dir = mkTmpDir('amadeus-d0-corrupt-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    /* Plant garbage bytes as a corrupted DB file */
    fs.writeFileSync(dbPath, Buffer.from('THIS IS CORRUPT SQLITE DATA NOT A VALID HEADER 0xDEADBEEF', 'utf8'))

    const alerts: string[] = []
    const store = await createSqliteMemoryStore({
      dbPath,
      assetDir,
      onAlert: (msg) => alerts.push(msg),
    })

    const st = store.status()
    expect(st.ready).toBe(false)
    expect(st.degraded).toBe(true)
    expect(st.corruptBackupPath).toBeTruthy()
    expect(fs.existsSync(st.corruptBackupPath!)).toBe(true)
    expect(alerts.length).toBeGreaterThanOrEqual(1)

    /* Original corrupt file MUST NOT be silently overwritten with a fresh empty DB! */
    const backupFiles = fs.readdirSync(dir).filter((f) => f.includes('.corrupt.'))
    expect(backupFiles.length).toBeGreaterThanOrEqual(1)

    /* Host survives & queries degrade honestly without throwing */
    const writeWhenDegraded = await store.putRecord({
      recordId: 'mem-fail-1',
      kind: 'experience',
      subjectId: 'user:primary',
      principalId: 'amadeus:primary',
      sourceOriginId: 'origin-1',
      provenance: 'user',
      trustDomain: 'local-foreground',
      content: '降级期间拒绝静默覆盖',
      occurredAt: 2_400_000_002_000,
    })
    expect(writeWhenDegraded.ok).toBe(false)
    expect(writeWhenDegraded.code).toBe('backend-unavailable')

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('D0-5: Off-DB canonical asset storage returns honest asset-missing when underlying file disappears', async () => {
    const dir = mkTmpDir('amadeus-d0-asset-')
    const dbPath = path.join(dir, 'memory.sqlite')
    const assetDir = path.join(dir, 'assets')

    const store = await createSqliteMemoryStore({ dbPath, assetDir })
    const saved = await store.putCanonicalAsset({
      assetId: 'asset-img-1',
      modality: 'image',
      mimeType: 'image/png',
      data: Buffer.from('FAKE_PNG_BINARY_BYTES_12345'),
      subjectId: 'user:primary',
      trustDomain: 'local-foreground',
      capturedAt: 2_400_000_003_000,
    })
    expect(saved.ok).toBe(true)
    expect(saved.ref?.filePath).toBeTruthy()

    const readOk = await store.readCanonicalAsset('asset-img-1')
    expect(readOk.ok).toBe(true)
    expect(readOk.data?.toString('utf8')).toBe('FAKE_PNG_BINARY_BYTES_12345')

    /* Delete underlying canonical asset file on disk -> MUST honestly return asset-missing! */
    fs.unlinkSync(saved.ref!.filePath)
    const readMissing = await store.readCanonicalAsset('asset-img-1')
    expect(readMissing.ok).toBe(false)
    expect(readMissing.code).toBe('asset-missing')

    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
