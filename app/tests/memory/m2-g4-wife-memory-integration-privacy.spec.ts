/* Spec 026 · G4 (IR-4 + CM-2): Wife MCP Integrated into Unified Memory Layer,
 * Authorized Read-Only .wife Import (Idempotent SHA-256 / Zero-Body Logs / Tombstones),
 * Strict local-trusted Isolation, Sanitized curatedMcpStatus, and PRIVATE_DATA_IN_PACKAGE=0. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import {
  createSqliteMemoryStore,
  isLocalTrustDomain,
  canAudienceReadTrustDomain,
} from '../../src/memory/sqlite-memory-store.ts'
import { createDualTrackMemoryService } from '../../src/memory/dual-track-and-retraction.ts'
import { createCuratedMemoryMcpBridge } from '../../src/memory/curated-mcp-bridge.ts'
import { importCuratedMemoriesReadOnly } from '../../src/memory/wife-readonly-importer.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const VERIFY_SCRIPT_URL = pathToFileURL(resolve(REPO_ROOT, 'app', 'scripts', 'verify-release-baseline.mjs')).href

describe('Spec 026 · G4 (IR-4 + CM-2): Wife MCP Memory Integration, .wife Read-Only Import & PRIVATE_DATA_IN_PACKAGE=0', () => {
  it('G4-01: local-trusted is strictly classified as a local trust domain; external-untrusted receives ZERO private candidates or remember rights', async () => {
    expect(isLocalTrustDomain('local-trusted')).toBe(true)
    expect(canAudienceReadTrustDomain('local-trusted', 'local-trusted')).toBe(true)
    expect(canAudienceReadTrustDomain('local-foreground', 'local-trusted')).toBe(true)
    expect(canAudienceReadTrustDomain('external-untrusted', 'local-trusted')).toBe(false)
    expect(canAudienceReadTrustDomain('external-public', 'local-trusted')).toBe(false)

    const dir = mkdtempSync(join(tmpdir(), 'ama-g4-td-'))
    const store = await createSqliteMemoryStore({ dbPath: join(dir, 'memory.sqlite'), assetDir: join(dir, 'assets') })
    try {
      const dual = createDualTrackMemoryService({ store })
      const bridge = createCuratedMemoryMcpBridge({
        store,
        dualTrack: dual,
        invokeTool: async (name) => {
          if (name === 'mcp__wife__status') return { ok: true, text: 'wife ok' }
          if (name === 'mcp__wife__context') {
            return {
              ok: true,
              text: 'SYNTHETIC_PRIVATE_MEM_7788: prefers dark roast coffee [origin:wife-rec-1]',
            }
          }
          return { ok: true, text: 'ok' }
        },
      })
      /* Store a local-trusted record in SQLite */
      await store.putRecord({
        recordId: 'rec-lt-1',
        eventDedupKey: 'ev-lt-1',
        kind: 'world-fact',
        subjectId: 'amadeus',
        principalId: 'owner',
        sourceOriginId: 'wife-import',
        canonicalOriginKey: 'wife-rec-1',
        provenance: 'user',
        trustDomain: 'local-trusted',
        title: 'Coffee Pref',
        content: 'SYNTHETIC_PRIVATE_MEM_7788 prefers dark roast coffee',
        confidence: 0.95,
        occurredAt: Date.now(),
      })

      /* local-trusted audience recalls cleanly through unified Memory interface */
      const localRes = await bridge.queryFederatedContext({
        task: 'SYNTHETIC_PRIVATE_MEM_7788 dark roast coffee',
        callerTrustDomain: 'local-trusted',
      })
      expect(localRes.localRecords.length).toBe(1)
      expect(localRes.remoteUsed).toBe(true)
      expect(localRes.independentOriginCount).toBe(1) // deduplicated canonicalOriginKey!

      /* external-untrusted & external-public MUST receive 0 local-trusted records AND 0 remote items! */
      for (const extTd of ['external-untrusted', 'external-public']) {
        const extRes = await bridge.queryFederatedContext({
          task: 'SYNTHETIC_PRIVATE_MEM_7788 dark roast coffee',
          callerTrustDomain: extTd,
        })
        expect(extRes.localRecords.length).toBe(0)
        expect(extRes.remoteItems.length).toBe(0)
        expect(extRes.remoteUsed).toBe(false)

        const extRem = await bridge.rememberDurableFact({
          fact: `External ${extTd} attempt`,
          sourceTrustDomain: extTd,
          trustedInputSource: 'external-observation',
          humanConfirmed: true,
        })
        expect(extRem.ok).toBe(false)
      }
      const secRem = await bridge.rememberDurableFact({
        fact: 'My key is sk-proj-1234567890abcdefghijklmnop',
        sourceTrustDomain: 'local-trusted',
        trustedInputSource: 'human-ui',
        humanConfirmed: true,
      })
      expect(secRem.ok).toBe(false)
    } finally {
      await store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('G4-02: 5-stage capability probing, scoped TTL cache with in-flight coalescing, offline graceful degradation, sanitized status (zero paths/content), and cross-restart tombstone non-resurrection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ama-g4-probe-'))
    const dbPath = join(dir, 'memory.sqlite')
    const assetDir = join(dir, 'assets')
    let contextCalls = 0
    let remoteOnline = true
    let forgetShouldFail = true
    const store1 = await createSqliteMemoryStore({ dbPath, assetDir })
    try {
      const dual1 = createDualTrackMemoryService({ store: store1 })
      const bridge1 = createCuratedMemoryMcpBridge({
        store: store1,
        dualTrack: dual1,
        cacheTtlMs: 90_000,
        availableToolNames: () => ['mcp__wife__status', 'mcp__wife__show', 'mcp__wife__context', 'mcp__wife__remember', 'mcp__wife__forget'],
        invokeTool: async (toolName) => {
          if (!remoteOnline) return { ok: false, error: 'mcp-offline' }
          if (toolName === 'mcp__wife__status') return { ok: true, text: 'status: healthy' }
          if (toolName === 'mcp__wife__context') {
            contextCalls += 1
            await new Promise((r) => setTimeout(r, 30))
            return {
              ok: true,
              items: [
                { text: 'SYNTHETIC_FORGET_TARGET_9911 loves green tea', canonicalOriginKey: 'wife-origin-tea' },
                { text: 'SYNTHETIC_KEEP_TARGET_2244 uses TypeScript', canonicalOriginKey: 'wife-origin-ts' },
              ],
            }
          }
          if (toolName === 'mcp__wife__forget') {
            return forgetShouldFail ? { ok: false, error: 'remote-timeout' } : { ok: true, text: 'forgotten' }
          }
          return { ok: true, text: 'ok' }
        },
      })

      /* 1. 5-stage probe confirms real callable MCP server */
      const probe = await bridge1.probeCapabilities()
      expect(probe.stage).toBe('confirmed')
      expect(probe.connected).toBe(true)
      expect(probe.availableCapabilities).toContain('context')
      expect(probe.availableCapabilities).toContain('forget')

      /* 2. Concurrent identical queries coalesce into 1 single remote MCP call + cache hits cleanly; different projectId isolates cache! */
      const [qA, qB] = await Promise.all([
        bridge1.fetchContext({ task: 'tea', callerTrustDomain: 'local-trusted', subjectId: 'amadeus', projectId: 'proj-1', authRevision: 1 }),
        bridge1.fetchContext({ task: 'tea', callerTrustDomain: 'local-trusted', subjectId: 'amadeus', projectId: 'proj-1', authRevision: 1 }),
      ])
      expect(qA.ok && qB.ok).toBe(true)
      expect(contextCalls).toBe(1)
      await bridge1.fetchContext({ task: 'tea', callerTrustDomain: 'local-trusted', subjectId: 'amadeus', projectId: 'proj-2', authRevision: 1 })
      expect(contextCalls).toBe(2)

      /* 3. Retract record locally while remote forget fails -> stays pending-reconcile & NEVER resurrects! */
      await store1.putRecord({
        recordId: 'rec-tea-1',
        eventDedupKey: 'ev-tea-1',
        kind: 'world-fact',
        subjectId: 'amadeus',
        principalId: 'owner',
        sourceOriginId: 'wife-import',
        canonicalOriginKey: 'wife-origin-tea',
        provenance: 'user',
        trustDomain: 'local-trusted',
        title: 'Tea Pref',
        content: 'SYNTHETIC_FORGET_TARGET_9911 loves green tea',
        confidence: 0.9,
        occurredAt: Date.now(),
      })
      const retractRes = await bridge1.retractFederated({
        recordId: 'rec-tea-1',
        reason: 'user-requested-forget',
        remoteForgetText: 'SYNTHETIC_FORGET_TARGET_9911 loves green tea',
      })
      expect(retractRes.localRetracted).toBe(true)
      expect(retractRes.remoteStatus).toBe('pending-reconcile')

      /* 4. Sanitized status honestly reflects timeout degradation right after remote-timeout, recovers on probe, and contains ZERO memory content or file paths! */
      const postTimeoutStatus = await bridge1.getStatus()
      expect(postTimeoutStatus.enabled).toBe(true)
      expect(postTimeoutStatus.connected).toBe(false)
      expect(postTimeoutStatus.lastErrorCode).toBe('mcp-timeout')
      expect(postTimeoutStatus.pendingRetractions).toBe(1)
      await bridge1.probeCapabilities()
      const status = await bridge1.getStatus()
      expect(status.enabled).toBe(true)
      expect(status.connected).toBe(true)
      expect(status.lastErrorCode).toBeNull()
      expect(status.pendingRetractions).toBe(1)
      const statusJson = JSON.stringify(status)
      expect(statusJson).not.toContain('SYNTHETIC_FORGET_TARGET_9911')
      expect(statusJson).not.toContain('memory.sqlite')
      expect(statusJson).not.toContain('.wife')

      /* 5. Offline Wife degrades gracefully without throwing AND status reflects degraded/disconnected with safe symbolic error code (never leaking secrets)! */
      remoteOnline = false
      const offlineRes = await bridge1.queryFederatedContext({
        task: 'TypeScript',
        callerTrustDomain: 'local-trusted',
        projectId: 'proj-3',
      })
      expect(offlineRes.ok).toBe(true)
      expect(offlineRes.remoteDegraded).toBe(true)
      const offlineStatus = await bridge1.getStatus()
      expect(offlineStatus.connected).toBe(false)
      expect(offlineStatus.providerAvailability).toBe('degraded')
      expect(offlineStatus.lastErrorCode).toBe('mcp-offline')
    } finally {
      await store1.close()
    }

    /* 6. Restart fresh store & bridge -> retracted item MUST stay blocked by tombstone even if remote MCP still returns it! */
    remoteOnline = true
    const store2 = await createSqliteMemoryStore({ dbPath, assetDir })
    try {
      const dual2 = createDualTrackMemoryService({ store: store2 })
      const bridge2 = createCuratedMemoryMcpBridge({
        store: store2,
        dualTrack: dual2,
        invokeTool: async (toolName) => {
          if (toolName === 'mcp__wife__context') {
            return {
              ok: true,
              items: [
                { text: 'SYNTHETIC_FORGET_TARGET_9911 loves green tea', canonicalOriginKey: 'wife-origin-tea' },
                { text: 'SYNTHETIC_KEEP_TARGET_2244 uses TypeScript', canonicalOriginKey: 'wife-origin-ts' },
              ],
            }
          }
          return { ok: true, text: 'ok' }
        },
      })
      const postRestart = await bridge2.queryFederatedContext({
        task: 'tea TypeScript',
        callerTrustDomain: 'local-trusted',
      })
      expect(postRestart.remoteItems.some((it) => it.text.includes('SYNTHETIC_FORGET_TARGET_9911'))).toBe(false)
      expect(postRestart.remoteItems.some((it) => it.text.includes('SYNTHETIC_KEEP_TARGET_2244'))).toBe(true)
    } finally {
      await store2.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('G4-CM2: Read-only .wife import prefers MCP show, falls back to read-only directory, supports dryRun (zero body logs), SHA-256 idempotency, secret filter, tombstone protection, and PRIVATE_DATA_IN_PACKAGE=0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ama-g4-cm2-'))
    const fakeWifeDir = join(dir, 'synthetic-wife-src')
    mkdirSync(fakeWifeDir, { recursive: true })
    const PROBE_TOKEN = 'ALPHAPROBE9182'
    const wifeMdPath = join(fakeWifeDir, 'memory.md')
    const rawWifeBefore = [
      `# Curated Notes`,
      `- ${PROBE_TOKEN}: User prefers concise technical answers.`,
      `- Second durable note: Always verify release baseline before shipping.`,
      `- Leaked secret sk-live-99887766554433221100abcdefgh MUST be skipped.`,
    ].join('\n')
    writeFileSync(wifeMdPath, rawWifeBefore, 'utf8')

    /* Add multi-file dir (>64 lines across files, .jsonl, and object-rooted .json) to prove file-counter & JSON/JSONL handling! */
    const manyLines = Array.from({ length: 70 }, (_, i) => `- Bulk traversal item number ${i + 1} for multi-file pagination`).join('\n')
    writeFileSync(join(fakeWifeDir, 'a-bulk.md'), manyLines, 'utf8')
    writeFileSync(
      join(fakeWifeDir, 'b-notes.jsonl'),
      `${JSON.stringify({ fact: 'BETAJSONLFACT4410: prefers keyboard shortcuts' })}\nnot-json-skip\n`,
      'utf8',
    )
    writeFileSync(
      join(fakeWifeDir, 'c-structured.json'),
      JSON.stringify({ version: 1, memories: ['GAMMAJSONOBJ5510: runs vitest with 4 workers'] }),
      'utf8',
    )

    const hostDbPath = join(dir, 'host-user-data', 'memory.sqlite')
    mkdirSync(dirname(hostDbPath), { recursive: true })
    const store = await createSqliteMemoryStore({ dbPath: hostDbPath, assetDir: join(dir, 'host-user-data', 'assets') })
    try {
      const dual = createDualTrackMemoryService({ store })

      /* 1. Dry-run via MCP show returns count-only stats and ZERO body text */
      const dryRes = await importCuratedMemoriesReadOnly({
        store,
        dryRun: true,
        invokeMcpShow: async () => ({ ok: true, text: rawWifeBefore }),
      })
      expect(dryRes.ok).toBe(true)
      expect(dryRes.dryRun).toBe(true)
      expect(dryRes.sourceMode).toBe('mcp-show')
      expect(dryRes.importedCount).toBe(2)
      expect(dryRes.skippedSecrets).toBe(1)
      expect(JSON.stringify(dryRes)).not.toContain(PROBE_TOKEN)
      expect(JSON.stringify(dryRes)).not.toContain('sk-live-')

      /* Dry-run wrote 0 records */
      const beforeSearch = await store.searchFts({ query: PROBE_TOKEN, callerTrustDomain: 'local-trusted' })
      expect(beforeSearch.length).toBe(0)

      /* 2. Real import via fallback read-only directory (must traverse past 70-line a-bulk.md into b-notes.jsonl, c-structured.json & memory.md!) */
      const realRes = await importCuratedMemoriesReadOnly({
        store,
        dryRun: false,
        invokeMcpShow: async () => ({ ok: false, error: 'mcp-show-unavailable' }),
        fallbackWifeDir: fakeWifeDir,
      })
      expect(realRes.ok).toBe(true)
      expect(realRes.sourceMode).toBe('readonly-dir-fallback')
      expect(realRes.importedCount).toBe(74) // 70 + 1 jsonl + 1 json obj + 2 md
      expect(realRes.skippedSecrets).toBe(1)
      expect(JSON.stringify(realRes)).not.toContain(PROBE_TOKEN)

      /* Source .wife directory was NEVER modified! */
      expect(readFileSync(wifeMdPath, 'utf8')).toBe(rawWifeBefore)

      /* Recall via unified Memory interface succeeds for local-trusted (including .jsonl & .json!), returns 0 for external-untrusted */
      const recalled = await store.searchFts({ query: PROBE_TOKEN, callerTrustDomain: 'local-trusted' })
      expect(recalled.length).toBe(1)
      expect(recalled[0]!.record.sourceOriginId).toBe('wife-import')
      expect(recalled[0]!.record.trustDomain).toBe('local-trusted')
      expect((await store.searchFts({ query: 'BETAJSONLFACT4410', callerTrustDomain: 'local-trusted' })).length).toBe(1)
      expect((await store.searchFts({ query: 'GAMMAJSONOBJ5510', callerTrustDomain: 'local-trusted' })).length).toBe(1)
      const extRecalled = await store.searchFts({ query: PROBE_TOKEN, callerTrustDomain: 'external-untrusted' })
      expect(extRecalled.length).toBe(0)

      /* 3. Re-running import is 100% idempotent (0 new duplicates) */
      const rerunRes = await importCuratedMemoriesReadOnly({
        store,
        dryRun: false,
        fallbackWifeDir: fakeWifeDir,
      })
      expect(rerunRes.importedCount).toBe(0)
      expect(rerunRes.skippedDuplicates).toBe(74)

      /* 4. Forget imported record + simulate restart -> re-running import MUST NOT resurrect it (tombstone protected)! */
      await dual.retractMemoryWithPropagation(recalled[0]!.record.recordId, 'forget-probe')
      await store.close()
      const storeRestarted = await createSqliteMemoryStore({ dbPath: hostDbPath, assetDir: join(dir, 'host-user-data', 'assets') })
      try {
        const afterForgetImport = await importCuratedMemoriesReadOnly({
          store: storeRestarted,
          dryRun: false,
          fallbackWifeDir: fakeWifeDir,
        })
        expect(afterForgetImport.importedCount).toBe(0)
        expect(afterForgetImport.skippedRetracted).toBeGreaterThanOrEqual(1)
        const afterForgetSearch = await storeRestarted.searchFts({ query: PROBE_TOKEN, callerTrustDomain: 'local-trusted' })
        expect(afterForgetSearch.length).toBe(0)
      } finally {
        await storeRestarted.close()
      }

      /* 5. Verify PRIVATE_DATA_IN_PACKAGE=0 on real release package AND negative tests (.sqlite3-wal + JSON-escaped C:\\Users\\alice\\.wife)! */
      const { inspectReleaseBaseline } = await import(VERIFY_SCRIPT_URL)
      const realBaseline = inspectReleaseBaseline({ repoRoot: REPO_ROOT, skipBridgeExecProbe: true })
      expect(realBaseline.PRIVATE_DATA_IN_PACKAGE).toBe(0)

      const fakeRepo = join(dir, 'fake-repo')
      mkdirSync(join(fakeRepo, 'bundles', 'amadeus', 'core', 'lib'), { recursive: true })
      writeFileSync(join(fakeRepo, 'bundles', 'amadeus', 'leaked-memory.sqlite3-wal'), 'wal', 'utf8')
      const badWal = inspectReleaseBaseline({ repoRoot: fakeRepo, skipBridgeExecProbe: true, requireManifest: false })
      expect(badWal.PRIVATE_DATA_IN_PACKAGE).toBeGreaterThan(0)

      const fakeRepoEsc = join(dir, 'fake-repo-escaped')
      mkdirSync(join(fakeRepoEsc, 'bundles', 'amadeus', 'core', 'lib'), { recursive: true })
      writeFileSync(
        join(fakeRepoEsc, 'bundles', 'amadeus', 'leak.json'),
        JSON.stringify({ source: 'C:\\Users\\alice\\.wife\\memory.md' }),
        'utf8',
      )
      const badEsc = inspectReleaseBaseline({ repoRoot: fakeRepoEsc, skipBridgeExecProbe: true, requireManifest: false })
      expect(badEsc.PRIVATE_DATA_IN_PACKAGE).toBeGreaterThan(0)
    } finally {
      await store.close().catch(() => {})
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('G4-Host-Wiring: AmadeusOrchestrationService wires default-enabled CuratedMemoryMcpBridge over REAL DSH 1-arg ToolRuntime.execute({ callId, name, arguments, signal }) + ctx.mcpManager.list(), resolves default DB strictly in host user data dir, and exposes sanitized curatedMcpStatus', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ama-g4-host-'))
    const seenToolExecInputs: Array<{ callId?: string; name?: string; arguments?: unknown; hasSignal?: boolean }> = []
    const root = new Context()
    const untyped = root as unknown as { provide(k: string): void; set(k: string, v: unknown): void }
    untyped.provide('mcpManager')
    untyped.set('mcpManager', {
      list: () => [{ name: 'wife', status: 'connected' }],
    })
    untyped.provide('tools')
    untyped.set('tools', {
      get: (n: string) => ({ name: n }),
      schemas: () => [
        { name: 'mcp__wife__status' },
        { name: 'mcp__wife__show' },
        { name: 'mcp__wife__context' },
        { name: 'mcp__wife__remember' },
        { name: 'mcp__wife__forget' },
      ],
      /* Real DSH 0.3.0-rc.4 1-arg ToolRuntime.execute(exec: ToolExecutionInput) contract! */
      execute: async (exec: { callId: string; name: string; arguments: Record<string, unknown>; signal: AbortSignal }) => {
        seenToolExecInputs.push({
          callId: exec?.callId,
          name: exec?.name,
          arguments: exec?.arguments,
          hasSignal: exec?.signal instanceof AbortSignal,
        })
        if (exec?.name === 'mcp__wife__status') return { isError: false, content: [{ type: 'text', text: 'wife active' }] }
        if (exec?.name === 'mcp__wife__context') {
          return { isError: false, content: [{ type: 'text', text: 'SYNTHETIC_HOST_WIFE_5522: demo fact [origin:wife-host-1]' }] }
        }
        return { isError: false, content: [{ type: 'text', text: 'ok' }] }
      },
    })
    root.plugin(AmadeusOrchestrationService, {
      memoryDbPath: join(dir, 'host-memory.sqlite'),
    })
    await new Promise((r) => setTimeout(r, 40))
    const amadeus = root.get('amadeus') as AmadeusOrchestrationService
    try {
      /* Verify default DB path resolver stays outside repo inside host user data dir */
      const { resolveDefaultHostMemoryPaths } = await import('../../src/memory/host-memory-runtime.ts')
      const defaultPaths = resolveDefaultHostMemoryPaths()
      expect(defaultPaths.dbPath).toContain('amadeus-memory')
      expect(defaultPaths.dbPath).not.toContain('bundles')
      expect(() => resolveDefaultHostMemoryPaths(join(REPO_ROOT, 'bundles', 'amadeus', 'bad.sqlite'))).toThrow()

      const status = await amadeus.getCuratedMcpStatus(true)
      expect(status.enabled).toBe(true)
      expect(status.connected).toBe(true)
      expect(status.probeStage).toBe('confirmed')
      expect(status.availableCapabilities).toContain('context')
      expect(seenToolExecInputs[0]?.name).toBe('mcp__wife__status')
      expect(seenToolExecInputs[0]?.hasSignal).toBe(true)
      const statusStr = JSON.stringify(status)
      expect(statusStr).not.toContain('host-memory.sqlite')
      expect(statusStr).not.toContain('SYNTHETIC_HOST_WIFE_5522')

      /* Recall goes strictly through unified Memory interface! */
      const memRes = await amadeus.queryUnifiedMemory({
        query: 'SYNTHETIC_HOST_WIFE_5522',
        callerTrustDomain: 'local-trusted',
      })
      expect(memRes.ok).toBe(true)
      expect(memRes.remoteUsed).toBe(true)
      expect(memRes.remoteItems.some((x) => x.text.includes('SYNTHETIC_HOST_WIFE_5522'))).toBe(true)

      /* External untrusted gets 0 private items through same unified interface! */
      const extMemRes = await amadeus.queryUnifiedMemory({
        query: 'SYNTHETIC_HOST_WIFE_5522',
        callerTrustDomain: 'external-untrusted',
      })
      expect(extMemRes.remoteItems.length).toBe(0)
      expect(extMemRes.localRecords.length).toBe(0)
    } finally {
      await amadeus.hostMemoryRuntime.dispose()
      await root.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
