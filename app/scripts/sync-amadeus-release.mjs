#!/usr/bin/env node
/* CF-0 Canonical Clean Release Sync & Rollback Backup Script.
 * Verifies exact target absolute paths, archives previous working bundles/amadeus/core/lib into
 * .local/release-backups/core-lib-prev/, cleans stale chunks, copies fresh core-host bundle,
 * writes verifiable build-manifest.json, and runs verify-release-baseline.mjs.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectReleaseBaseline } from './verify-release-baseline.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(APP_ROOT, '..')

const SRC_CORE_HOST_LIB = resolve(REPO_ROOT, 'bundles', 'amadeus-core-host', 'lib')
const DST_AMADEUS_CORE_LIB = resolve(REPO_ROOT, 'bundles', 'amadeus', 'core', 'lib')
const ROLLBACK_BACKUP_DIR = resolve(REPO_ROOT, '.local', 'release-backups', 'core-lib-prev')
const BRIDGE_EXE = resolve(APP_ROOT, 'lib', 'windows', 'superagent-bridge.exe')
const BUNDLE_CLIENT = resolve(REPO_ROOT, 'bundles', 'amadeus', 'client.js')
const PLAYBOOK_DOC = resolve(REPO_ROOT, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md')

/* Safety guard: verify exact expected absolute target directory before touching any files. */
if (!DST_AMADEUS_CORE_LIB.toLowerCase().endsWith(join('bundles', 'amadeus', 'core', 'lib').toLowerCase())) {
  throw new Error(`Refusing unexpected release sync target: ${DST_AMADEUS_CORE_LIB}`)
}
if (!existsSync(SRC_CORE_HOST_LIB)) {
  throw new Error(`Missing built core host lib directory: ${SRC_CORE_HOST_LIB}. Run build-core-host-bundle.mjs first.`)
}
if (!existsSync(BRIDGE_EXE)) {
  throw new Error(`Missing compiled Windows bridge binary: ${BRIDGE_EXE}. Run build-windows-bridge.mjs first.`)
}

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

/* 1. Controlled rollback backup of previous core/lib outside published bundle */
if (existsSync(DST_AMADEUS_CORE_LIB)) {
  mkdirSync(dirname(ROLLBACK_BACKUP_DIR), { recursive: true })
  rmSync(ROLLBACK_BACKUP_DIR, { recursive: true, force: true })
  cpSync(DST_AMADEUS_CORE_LIB, ROLLBACK_BACKUP_DIR, { recursive: true })
}

/* 2. Clean target generated lib directory completely (eliminates stale core-plugin-*.js chunks) */
rmSync(DST_AMADEUS_CORE_LIB, { recursive: true, force: true })
mkdirSync(DST_AMADEUS_CORE_LIB, { recursive: true })

/* 3. Copy ONLY freshly built core-host artifacts */
cpSync(SRC_CORE_HOST_LIB, DST_AMADEUS_CORE_LIB, { recursive: true })

/* 4. Also prune any stray duplicated chunk under orchestration/ subfolder if present */
const dstOrchDir = join(DST_AMADEUS_CORE_LIB, 'orchestration')
if (existsSync(dstOrchDir)) {
  for (const f of readdirSync(dstOrchDir)) {
    if (/^core-plugin-.*\.js$/.test(f) || f.endsWith('.d.ts')) {
      rmSync(join(dstOrchDir, f), { force: true })
    }
  }
}

const chunks = readdirSync(DST_AMADEUS_CORE_LIB).filter((f) => /^core-plugin-.*\.js$/.test(f))
if (chunks.length !== 1) {
  throw new Error(`Expected exactly 1 core-plugin chunk after sync, found ${chunks.length}: ${chunks.join(', ')}`)
}
const chunkFile = chunks[0]
const chunkSha256 = sha256(join(DST_AMADEUS_CORE_LIB, chunkFile))
const bridgeExeSha256 = sha256(BRIDGE_EXE)
const clientSha256 = existsSync(BUNDLE_CLIENT) ? sha256(BUNDLE_CLIENT) : null
const playbookSha256 = existsSync(PLAYBOOK_DOC) ? sha256(PLAYBOOK_DOC) : null
const builtAt = new Date().toISOString()
const buildId = `amadeus-${builtAt.replace(/[:.]/g, '-')}-${chunkSha256.slice(0, 8)}`

const manifest = {
  schemaVersion: 1,
  buildId,
  builtAt,
  chunkFile,
  chunkSha256,
  bridgeExeSha256,
  clientSha256,
  playbookSha256,
  rollbackBackupDir: ROLLBACK_BACKUP_DIR,
}
writeFileSync(join(DST_AMADEUS_CORE_LIB, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')

/* 5. Verify complete release baseline immediately */
const report = inspectReleaseBaseline({ repoRoot: REPO_ROOT })
const pyBool = (v) => (v ? 'True' : 'False')
console.log(`sync-amadeus-release: buildId=${buildId} chunk=${chunkFile}`)
console.log(`CHUNKS=${report.CHUNKS}`)
console.log(`BRIDGE_EXE_EXISTS=${pyBool(report.BRIDGE_EXE_EXISTS)}`)
console.log(`BRIDGE_EXE_USABLE=${pyBool(report.BRIDGE_EXE_USABLE)}`)
console.log(`INDEX_HAS_SKILL=${pyBool(report.INDEX_HAS_SKILL)}`)
console.log(`CLIENT_PARITY=${pyBool(report.CLIENT_PARITY)}`)
console.log(`PLAYBOOK_SYNC_PARITY=${pyBool(report.PLAYBOOK_SYNC_PARITY)}`)
console.log(`DOMAIN_HITS=${report.DOMAIN_HITS}`)
console.log(`PRIVATE_DATA_IN_PACKAGE=${report.PRIVATE_DATA_IN_PACKAGE}`)
console.log(`PORTABLE_CONTRACT_PARITY=${pyBool(report.PORTABLE_CONTRACT_PARITY)}`)
console.log(`PORTABLE_REQUIRED_REFERENCES=${report.PORTABLE_REQUIRED_REFERENCES}`)
console.log(`BUILD_MANIFEST_MATCH=${pyBool(report.BUILD_MANIFEST_MATCH)}`)

if (!report.ok) {
  for (const e of report.errors) console.error(`SYNC_VERIFY_ERROR: ${e}`)
  process.exit(1)
}
