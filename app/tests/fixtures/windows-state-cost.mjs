/**
 * The fixed cost fixture for the Group 4 state-protection batch.
 *
 * It reproduces, unchanged, the two original inputs whose bridge cost this batch closes:
 *   - the four migration records of `tests/migration.spec.ts` "writes the removed auto-merge threshold ..." — each one
 *     seeded as schema 10 exactly as `opened()` does it, including `defaultPrompts()`; and
 *   - the three sidecar shapes of `tests/store.spec.ts` "judges an existing sidecar before SQLite may take it ..." —
 *     a `-wal` hard link, a `-shm` hard link and a `-wal` directory, each with its real `mklink /H` exit code, sentinel
 *     bytes, sentinel identity and reopen assertion.
 *
 * Both groups' original functional assertions must pass first. Only then are the bridge counts judged, and only within a
 * Store construction window: a bridge process started by anything else (an independent `readAcl`, a probe, the shape
 * preparation itself) is not part of the count. SQLite constructions are counted per window too, so a real pre refusal
 * can be shown to stop before any database is opened.
 *
 * Expected after the batch: 8 successful migration constructions = 8 pre + 8 post = 16, and for the sidecars
 * 6 successful constructions + 3 real pre refusals = 6 pre + 6 post + 3 pre = 15.
 *
 * Exit codes: 0 both groups' assertions passed and both counts are exact; 1 both groups passed but a count differs
 * (the RED reading); 2 a group's own assertion failed, or an unexpected error ended the run.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
// The writable CommonJS surfaces, taken before anything imports their ESM namespaces.
const cjsSqlite = require('node:sqlite')

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, '..', '..')
const BRIDGE = join(APP, 'lib', 'windows', 'superagent-bridge.exe')

if (process.platform !== 'win32') {
  console.error('windows-state-cost: this fixture needs the real Windows bridge and NTFS ACLs')
  process.exit(2)
}
if (!existsSync(BRIDGE)) {
  console.error(`windows-state-cost: the bridge is not built at ${BRIDGE}; run pnpm build`)
  process.exit(2)
}

// ---------------------------------------------------------------------------------------------------------------
// Counting: only a bridge process started inside a Store construction window is part of the cost.
// ---------------------------------------------------------------------------------------------------------------

/** One window's record: bridge starts by fixed command name, and how many SQLite handles were constructed. */
const windows = []
let window = null

/** Records one bridge start against the open window; the launch itself is handed to the real builtin untouched. */
function countStart(file, args) {
  if (window !== null && String(file).toLowerCase() === BRIDGE.toLowerCase()) {
    const action = String(args?.[0] ?? '?')
    window.actions[action] = (window.actions[action] ?? 0) + 1
    window.calls.push(action)
  }
}
const realExecFileSync = execFileSync
const realSpawnSync = spawnSync
function countingExecFileSync(file, args, options) {
  countStart(file, args)
  return realExecFileSync.call(this, file, args, options)
}
// The production seam is `spawnSync` (it observes the whole process), so the count must wrap that call too: counting only
// `execFileSync` would report zero for every real Store construction while the windows looked empty.
function countingSpawnSync(file, args, options) {
  countStart(file, args)
  return realSpawnSync.call(this, file, args, options)
}

// The original constructor is taken from the CommonJS module before it is patched; importing the ESM namespace first
// would snapshot the unwrapped export and leave the count silently at zero.
const RealDatabaseSync = cjsSqlite.DatabaseSync
function CountingDatabaseSync(...args) {
  if (window !== null) window.databases += 1
  return Reflect.construct(RealDatabaseSync, args, CountingDatabaseSync)
}
CountingDatabaseSync.prototype = RealDatabaseSync.prototype
Object.setPrototypeOf(CountingDatabaseSync, RealDatabaseSync)

// Both species are patched on the CommonJS builtin objects, which are writable; `syncBuiltinESMExports` then republishes
// them so the ESM imports `src/` makes resolve to the same functions. Nothing here imports the `node:sqlite` ESM
// namespace earlier than this point, because doing so would capture the unpatched constructor.
const cjsChildProcess = require('node:child_process')
cjsChildProcess.execFileSync = countingExecFileSync
cjsChildProcess.spawnSync = countingSpawnSync
cjsSqlite.DatabaseSync = CountingDatabaseSync
syncBuiltinESMExports()

const { Store } = await import(new URL('../../src/app/store.ts', import.meta.url).href)
const { Prompts, defaultPrompts } = await import(new URL('../../src/app/prompts.ts', import.meta.url).href)
const { fileIdentity } = await import(new URL('../../src/infra/windows.ts', import.meta.url).href)
const { DatabaseSync } = await import('node:sqlite')

/**
 * Runs one Store construction as a cost window. `label` is what the count report names it by; the constructor's own
 * outcome (a Store, or the refusal it throws) is handed back untouched so each group asserts the real behaviour.
 */
function storeWindow(label, construct) {
  const record = { label, actions: {}, calls: [], databases: 0, refused: false }
  window = record
  try {
    return construct()
  } catch (error) {
    record.refused = true
    throw error
  } finally {
    window = null
    windows.push(record)
  }
}

const failures = []
function check(condition, message) {
  if (!condition) failures.push(message)
}

// ---------------------------------------------------------------------------------------------------------------
// Group A: the four migration records, seeded as schema 10 exactly as `tests/migration.spec.ts` does.
// ---------------------------------------------------------------------------------------------------------------

const actor = { source: 'feishu', id: 'ou_alice' }
const mandate = basis => ({ strength: 'explicit', policyVersion: 'v1', basis, actor, scope: 'small' })

/** The schema 10 seed of the spec: a real Store creates the file, then the raw rewrite, then the Store under test. */
function schema10(path, records, rows = {}) {
  storeWindow('migration seed', () => new Store(path).close())
  const db = new DatabaseSync(path)
  db.exec('DROP TABLE outbox; CREATE TABLE outbox (id TEXT PRIMARY KEY, value TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0)')
  const set = (name, value) => db.prepare('INSERT INTO kv VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(name, JSON.stringify(value))
  set('schema', 10)
  for (const [name, value] of Object.entries(records)) set(name, value)
  for (const ticket of rows.ticket ?? []) db.prepare('INSERT INTO ticket VALUES (?,?)').run(ticket.id, JSON.stringify(ticket))
  for (const thread of rows.thread ?? []) db.prepare('INSERT INTO thread VALUES (?,?)').run(thread.key, JSON.stringify(thread))
  for (const trigger of rows.trigger ?? []) db.prepare('INSERT INTO trigger VALUES (?,?,?)').run(trigger.id, JSON.stringify(trigger), trigger.at)
  db.exec('CREATE TABLE inbox (id TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.close()
}

function migrationGroup(directory) {
  const opened = records => {
    const path = join(directory, `db-${Math.random()}.sqlite`)
    schema10(path, records)
    return storeWindow('migration store', () => new Store(path))
  }
  const before = { policy: { autoMergeLineLimit: 350, members: [{ name: 'Alice', feishuId: 'ou_alice', github: 'alice' }, { name: 'Bob', feishuId: 'ou_bob', github: '' }] } }
  // Record 1: the removed auto-merge threshold and member identities become one new prompt version.
  const store = opened({ 'settings-before-9': before })
  const prompts = new Prompts(store, () => 100000, () => undefined, () => true)
  const migrated = prompts.current()
  check(migrated.revision === 1, 'A1 revision is 1')
  check(migrated.previousRevision === 0, 'A1 previousRevision is 0')
  check(migrated.source === 'settings-migration', 'A1 source is settings-migration')
  check(String(migrated.config.delivery).includes('it changes fewer than 350 lines (additions plus deletions);'), 'A1 delivery carries the threshold')
  check(String(migrated.config.skills.identities).includes('- Alice (Feishu ou_alice) is @alice on GitHub'), 'A1 identities name Alice')
  check(!String(migrated.config.skills.identities).includes('Bob'), 'A1 identities drop a member with one identity')
  check(store.get('settings-before-9') === undefined, 'A1 the old settings record is consumed')
  store.close()
  // Record 2: the default threshold and nobody with two identities change nothing.
  const unchanged = opened({ 'settings-before-9': { policy: { members: [{ name: 'Bob', feishuId: 'ou_bob', github: '' }] } } })
  check(new Prompts(unchanged, () => 100000, () => undefined, () => true).current().revision === 0, 'A2 nothing to migrate stays at revision 0')
  unchanged.close()
  // Record 3: an own saved version gains the threshold as its own sentence, with `defaultPrompts()` as its base.
  const own = opened({ 'settings-before-9': { policy: { autoMergeLineLimit: 80 } }, 'prompt-revision': 1,
    'prompt-version:1': { revision: 1, previousRevision: 0, savedAt: '', source: 'panel', config: { ...defaultPrompts(), delivery: 'Deliver PRs.' } } })
  check(new Prompts(own, () => 100000, () => undefined, () => true).current().config.delivery
    === 'Deliver PRs.\nEnable auto-merge only on a PR that changes fewer than 80 lines (additions plus deletions).', 'A3 the own version gains the 80-line threshold')
  own.close()
  // Record 4: an earlier version already wrote the settings text, so nothing changes again.
  const done = opened({ 'settings-before-9': before, 'prompt-settings-text': 1 })
  check(new Prompts(done, () => 100000, () => undefined, () => true).current().revision === 0, 'A4 an earlier migration is not repeated')
  done.close()
}

// ---------------------------------------------------------------------------------------------------------------
// Group B: the three sidecar shapes, with their real links, sentinel bytes and identity, and the reopen assertion.
// ---------------------------------------------------------------------------------------------------------------

function sidecarGroup(directory) {
  const sentinel = 'sentinel; no SQLite header may replace this'
  const cases = [
    ['-wal', (path, external) => {
      writeFileSync(external, sentinel)
      check(spawnSync('cmd.exe', ['/c', 'mklink', '/H', `${path}-wal`, external], { windowsHide: true }).status === 0, 'B0 wal hard link created')
    }],
    ['-shm', (path, external) => {
      writeFileSync(external, sentinel)
      check(spawnSync('cmd.exe', ['/c', 'mklink', '/H', `${path}-shm`, external], { windowsHide: true }).status === 0, 'B1 shm hard link created')
    }],
    ['-wal', (path, external) => { writeFileSync(external, sentinel); mkdirSync(`${path}-wal`) }],
  ]
  for (const [index, [suffix, shape]] of cases.entries()) {
    const own = mkdtempSync(join(directory, `sidecar-${index}-`))
    try {
      const path = join(own, 'orchestrator.sqlite')
      const first = storeWindow(`sidecar ${index} open`, () => new Store(path))
      first.set('kept', 'value')
      first.close()
      const external = join(own, 'sentinel.txt')
      shape(path, external)
      const before = readFileSync(external)
      const beforeIdentity = fileIdentity(external)
      let refused = false
      try {
        storeWindow(`sidecar ${index} refused`, () => new Store(path))
      } catch (error) {
        refused = /not a plain (file|directory)|symbolic link|not a regular file/.test(String(error?.message ?? error))
      }
      check(refused, `B${index} the ${suffix} shape is refused before SQLite takes it`)
      check(readFileSync(external).equals(before), `B${index} the sentinel bytes are untouched`)
      check(JSON.stringify(fileIdentity(external)) === JSON.stringify(beforeIdentity), `B${index} the sentinel identity is unchanged`)
      rmSync(`${path}${suffix}`, { recursive: true, force: true })
      const reopened = storeWindow(`sidecar ${index} reopen`, () => new Store(path))
      try { check(reopened.get('kept') === 'value', `B${index} the database still opens cleanly`) } finally { reopened.close() }
    } finally {
      rmSync(own, { recursive: true, force: true })
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Run both groups, then judge the counts. Functional results are reported before any count is judged.
// ---------------------------------------------------------------------------------------------------------------

const root = mkdtempSync(join(tmpdir(), 'windows-state-cost-'))
let fatal = null
try {
  try {
    const migrationDirectory = mkdtempSync(join(root, 'migration-'))
    migrationGroup(migrationDirectory)
    rmSync(migrationDirectory, { recursive: true, force: true })
  } catch (error) {
    fatal = `migration group threw: ${error?.stack ?? error}`
  }
  const sidecarDirectory = mkdtempSync(join(root, 'sidecar-'))
  try {
    sidecarGroup(sidecarDirectory)
  } catch (error) {
    fatal = `sidecar group threw: ${error?.stack ?? error}`
  } finally {
    rmSync(sidecarDirectory, { recursive: true, force: true })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

const migrationWindows = windows.filter(entry => entry.label.startsWith('migration'))
const sidecarWindows = windows.filter(entry => entry.label.startsWith('sidecar'))
const total = list => list.reduce((sum, entry) => sum + entry.calls.length, 0)
const bucket = list => list.reduce((map, entry) => {
  for (const action of entry.calls) map[action] = (map[action] ?? 0) + 1
  return map
}, {})

const report = {
  migration: { constructions: migrationWindows.length, bridge: total(migrationWindows), actions: bucket(migrationWindows),
    expected: 16, perWindow: migrationWindows.map(entry => ({ label: entry.label, calls: entry.calls, databases: entry.databases })) },
  sidecar: { constructions: sidecarWindows.length, bridge: total(sidecarWindows), actions: bucket(sidecarWindows),
    expected: 15, perWindow: sidecarWindows.map(entry => ({ label: entry.label, calls: entry.calls, databases: entry.databases,
      refused: entry.refused })) },
}

console.log('windows-state-cost: original functional assertions')
for (const failure of failures) console.log(`  ASSERTION FAILED: ${failure}`)
console.log(failures.length === 0 ? `  both groups passed (${migrationWindows.length} migration constructions, ${sidecarWindows.length} sidecar constructions)` : `  ${failures.length} assertion(s) failed`)
if (fatal !== null) console.log(`  ${fatal}`)
console.log('windows-state-cost: real bridge starts inside Store construction windows, by fixed command')
console.log(`  migration: ${report.migration.bridge} (expected ${report.migration.expected}) ${JSON.stringify(report.migration.actions)}`)
console.log(`  sidecar:   ${report.sidecar.bridge} (expected ${report.sidecar.expected}) ${JSON.stringify(report.sidecar.actions)}`)
for (const entry of [...report.migration.perWindow, ...report.sidecar.perWindow])
  console.log(`    ${entry.label}: ${entry.calls.join(',') || '(none)'} sqlite=${entry.databases}${entry.refused ? ' refused' : ''}`)
/**
 * The report goes to the evidence directory this run was told to use, never to `app/`: a fixture that writes into the
 * package root leaves a diagnostic where the tree's own files live. `STATE_COST_REPORT_DIR` names that directory; when it
 * is unset the report goes to the OS temporary directory instead of the repository.
 */
const reportFile = join(process.env.STATE_COST_REPORT_DIR ?? tmpdir(), 'windows-state-cost.report.json')
writeFileSync(reportFile, JSON.stringify({ failures, fatal, ...report }, null, 2) + '\n')

// Mechanical per-window shape assertions, not only the two totals: a successful Store is exactly one `state-pre` then one
// `state-post` and one SQLite construction; a refused Store is exactly one `state-pre`, no `state-post`, and no SQLite at
// all. A run whose totals happen to add up while a window has the wrong order or an extra construction is still a failure,
// which is exactly what a bare sum would hide.
const sequenceFailures = []
for (const entry of [...report.migration.perWindow, ...report.sidecar.perWindow]) {
  const expected = entry.refused ? ['state-pre'] : ['state-pre', 'state-post']
  if (JSON.stringify(entry.calls) !== JSON.stringify(expected))
    sequenceFailures.push(`${entry.label}: actions ${JSON.stringify(entry.calls)} != ${JSON.stringify(expected)}`)
  const expectedDatabases = entry.refused ? 0 : 1
  if (entry.databases !== expectedDatabases)
    sequenceFailures.push(`${entry.label}: sqlite constructions ${entry.databases} != ${expectedDatabases}`)
  // A refused window must be one the sidecar group really exercises; a migration window never refuses.
  if (entry.refused && !entry.label.startsWith('sidecar'))
    sequenceFailures.push(`${entry.label}: a migration window refused`)
}
console.log('windows-state-cost: per-window shape')
for (const failure of sequenceFailures) console.log(`  SHAPE FAILED: ${failure}`)
console.log(sequenceFailures.length === 0 ? '  every window is one pre + one post and one SQLite, or one pre and none'
  : `  ${sequenceFailures.length} window(s) do not match`)
writeFileSync(reportFile,
  JSON.stringify({ failures, fatal, sequenceFailures, ...report }, null, 2) + '\n')

if (fatal !== null || failures.length > 0) process.exit(2)
if (sequenceFailures.length > 0) process.exit(1)
if (report.migration.bridge !== report.migration.expected || report.sidecar.bridge !== report.sidecar.expected) process.exit(1)
process.exit(0)
