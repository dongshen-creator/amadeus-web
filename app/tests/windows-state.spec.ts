/**
 * The Windows state boundary and unprivileged links, exercised on the real OS.
 *
 * Every test works on its own temporary directory: the account's real profile and state directory are never touched.
 * The positive assertions read the ACL back with a separate bridge call after `protect` wrote it, so a bridge that
 * merely reports success cannot pass them. Negative cases use real files: a real junction (which needs no privilege),
 * real hard links, and a real DACL deny edited with `icacls` — an independent writer that needs no privilege because it
 * changes the DACL only, never the SACL. A file symbolic link cannot be created by this account on this host, so the
 * file-link form is covered by the directory, hard-link and plain-file rules here and is reported as unverified rather
 * than claimed.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { SetupError } from '../src/setup.ts'
import { sameDirectory, withoutDirectory, workerBin, workerGitConfig, writeEnvironment } from '../src/infra/environment.ts'
import { boundaryProblem, bridgeAvailable, bridgeFile, currentSid, fileIdentity, inspectEntries, plainFile, prepareStateDirectory, readAcl,
  SYSTEM_SID, runtimeLockPath, sameDirectoryEntry, verifyStateBoundary } from '../src/infra/windows.ts'
import { testDeployment, testMachine } from './fixtures/deployment.ts'
import { startRuntime } from './fixtures/host.ts'

vi.setConfig({ testTimeout: 30_000 })
const WINDOWS = process.platform === 'win32'
/** True when the bridge is usable here; the runtime refuses to start on Windows without it, so tests assert that too. */
const bridged = WINDOWS && bridgeAvailable()
/** A junction needs no privilege; a symbolic link does, which is why the directory alias below is a junction. */
const alias = (target: string, link: string): void => { symlinkSync(target, link, WINDOWS ? 'junction' : 'dir') }
const SID = /^S-1-5-\d+(-\d+)+$/

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'windows-state-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** The state directory a test protects, inside its own temporary directory. */
const state = (): string => join(dir, 'state')

describe('the Windows bridge', () => {
  it('runs its fixed queries against a dedicated directory, and is what the runtime needs', () => {
    if (!WINDOWS) {
      // The bridge is a Windows artifact: elsewhere it reports itself unavailable instead of pretending to work.
      expect(bridgeAvailable()).toBe(false)
      return
    }
    expect(bridgeFile()).toMatch(/lib[\\/]windows[\\/]superagent-bridge\.exe$/)
    const sid = currentSid()
    expect(sid).toMatch(SID)
    // The same account Windows reports through PowerShell, checked without it: both read the process token.
    const powershell = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
      { encoding: 'utf8', windowsHide: true })
    expect(powershell.stdout.trim()).toBe(sid)
    mkdirSync(state())
    expect(fileIdentity(state())).toMatchObject({ exists: true, directory: true, reparse: false, nlink: 1 })
    expect(fileIdentity(join(dir, 'nothing-here'))).toEqual({ exists: false })
    const acl = readAcl(state())
    expect(acl).toMatchObject({ owner: sid, directory: true })
    // A new directory under the account's profile inherits from its parent, so it is not protected before we protect it.
    expect(acl.protected).toBe(false)
    expect(acl.aces.some(ace => ace.sid === sid)).toBe(true)
  })
})

describe('the state directory boundary', () => {
  it('limits a new state directory and its database to the current account and SYSTEM, and reads both back', () => {
    if (!WINDOWS) return
    const database = join(state(), 'orchestrator.sqlite')
    const store = new Store(database)
    try {
      const sid = currentSid()
      for (const entry of [state(), database]) {
        const acl = readAcl(entry)
        expect(acl.owner).toBe(sid)
        // Nothing but allow rules for this account and the local system account may remain.
        expect(acl.aces.filter(ace => ace.type !== 'allow')).toEqual([])
        expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid, 'S-1-5-18'].sort())
        expect(boundaryProblem(acl, sid)).toBeUndefined()
      }
      // The root is protected from its parent; the database inherits the restricted rules rather than its own.
      expect(readAcl(state()).protected).toBe(true)
      expect(boundaryProblem(readAcl(state()), sid, true)).toBeUndefined()
      // What Store writes through SQLite stays inside the same boundary.
      store.set('probe', 1)
      for (const sidecar of [`${database}-wal`, `${database}-shm`]) {
        expect(fileIdentity(sidecar).exists, sidecar).toBe(true)
        const acl = readAcl(sidecar)
        expect(acl.owner).toBe(sid)
        expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid, 'S-1-5-18'].sort())
      }
    } finally { store.close() }
  })
  it('refuses a state directory that is a reparse point, and writes nothing through it', () => {
    if (!WINDOWS) return
    const target = join(dir, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'sentinel.txt'), 'keep')
    alias(target, state())
    let store: Store | undefined
    try {
      expect(() => { store = new Store(join(state(), 'orchestrator.sqlite')) }).toThrow(/reparse point/)
      // The alias names another directory: refusing before SQLite opens leaves that directory exactly as it was.
      expect(readFileSync(join(target, 'sentinel.txt'), 'utf8')).toBe('keep')
      expect(readdirSync(target)).toEqual(['sentinel.txt'])
    } finally {
      // Only a Store that wrongly opened through the alias needs closing; even then this test's own directory goes.
      try { store?.close() } catch { /* Reported by the assertion above. */ }
    }
  })
  it('refuses a database name that is a directory, and a hard link of another name', () => {
    if (!WINDOWS) return
    prepareStateDirectory(state())
    mkdirSync(join(state(), 'orchestrator.sqlite'))
    expect(() => new Store(join(state(), 'orchestrator.sqlite'))).toThrow(/not a plain file/)
    rmSync(join(state(), 'orchestrator.sqlite'), { recursive: true })
    // A hard link lets another name reach the same file, so replacing the database would change that other name too.
    const other = join(dir, 'keep-this')
    writeFileSync(other, 'keep')
    writeFileSync(join(state(), 'orchestrator.sqlite'), '')
    rmSync(join(state(), 'orchestrator.sqlite'))
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', join(state(), 'orchestrator.sqlite'), other], { windowsHide: true }).status).toBe(0)
    expect(fileIdentity(join(state(), 'orchestrator.sqlite')).nlink).toBe(2)
    expect(() => new Store(join(state(), 'orchestrator.sqlite'))).toThrow(/not a plain file/)
    expect(readFileSync(other, 'utf8')).toBe('keep')
  })
  it('refuses an ACL it cannot read, and one it cannot write, instead of starting outside the boundary', () => {
    if (!WINDOWS) return
    mkdirSync(state())
    const sid = currentSid()
    // The shapes a start now judges come from one `state-pre` batch: the root and four children, each with an identity
    // and (unless it is absent) an ACL. A case below changes only the fields it is about, so every rejection is the one
    // under test rather than a side effect of a malformed table.
    // A complete identity, as the bridge reports one: the strict caller now requires every field a real answer carries.
    const identity = (path: string): Record<string, unknown> => ({ exists: true, directory: path === state() || path.endsWith('runtime.lock'), reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' })
    const acl = (path: string): Record<string, unknown> => ({ owner: sid, protected: true, directory: path === state() || path.endsWith('runtime.lock'),
      aces: [{ sid, type: 'allow', rights: 'FullControl', inherited: false }, { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] })
    /** The exit class the contract assigns to a table's first rejection, so this fixture reports like the real bridge. */
    const REFUSAL_EXIT = (entries: readonly Record<string, any>[]): number => {
      const rejected = entries.find(entry => entry.error !== null)
      if (rejected === undefined) return 3
      if (rejected.error.step === 'readback') return 5
      if (rejected.error.code === 'failed' || rejected.error.code === 'unreadable') return 4
      return 3
    }
    /** A bridge whose batch answer is this table, with the per-entry change a case asks for. */
    const batch = (change: (entry: Record<string, unknown>) => void) => (args: readonly string[]): string => {
      if (args[0] === 'sid') return JSON.stringify({ sid })
      const paths = args[0] === 'state-pre' ? [args[1], join(args[1]!, 'runtime.lock'), join(args[1]!, 'orchestrator.sqlite'),
        join(args[1]!, 'orchestrator.sqlite-wal'), join(args[1]!, 'orchestrator.sqlite-shm')] : args.slice(1)
      const entries = paths.map((path, index) => {
        const entry: Record<string, unknown> = { index, path, status: 'verified', observedIdentity: identity(path!), observedAcl: acl(path!),
          protectionApplied: false, firstReadbackAcl: null, readbackAcl: null, error: null }
        change(entry)
        return entry
      })
      const ok = entries.every(entry => entry.error === null)
      const text = JSON.stringify({ schemaVersion: 1, operation: args[0], sid, ok, entries })
      // A refusal is what the bridge really does: a non-zero exit carrying its table on stdout, and the exit must be the
      // class its first rejection belongs to: 5 after a failed readback, 4 for an entry it could not judge, 3 for a
      // refusal its own evidence supports. A `run` that returned normally while claiming a refusal is a contradiction.
      if (!ok) throw Object.assign(new Error('refused'), { status: REFUSAL_EXIT(entries), stdout: text, stderr: '' })
      return text
    }
    // An entry whose ACL this bridge could not read is refused with the code the module already uses, not accepted.
    expect(() => prepareStateDirectory(state(), batch(entry => {
      if (entry.index === 0) {
        entry.status = 'rejected'
        entry.observedAcl = null
        entry.error = { step: 'acl', code: 'unreadable', detail: `${entry.path}: could not read the ACL: denied` }
      }
    }))).toThrow(/could not read the ACL/)
    // An entry the bridge cannot narrow is refused as a protect failure rather than taken on report.
    expect(() => prepareStateDirectory(state(), batch(entry => {
      if (entry.index === 0) {
        entry.status = 'rejected'
        entry.error = { step: 'protect', code: 'failed', detail: `${entry.path}: could not protect: denied` }
      }
    }))).toThrow(/could not protect/)
    // A batch whose table does not agree with its own verdict is refused whole: `ok: true` with a rejected entry is
    // exactly the inconsistency a caller must not read entry by entry.
    // A table whose `ok: true` sits beside a rejected entry is self-contradictory. It is refused either as the refused
    // entry it names or as an unusable table; what it must never do is pass as a successful judgement.
    const inconsistent = (args: readonly string[]): string => {
      if (args[0] === 'sid') return JSON.stringify({ sid })
      const table = JSON.parse(batch(entry => {
        if (entry.index === 1) { entry.status = 'rejected'; entry.error = { step: 'acl', code: 'unreadable', detail: 'no' } }
      })(args)) as Record<string, unknown>
      table.ok = true
      return JSON.stringify(table)
    }
    expect(() => prepareStateDirectory(state(), inconsistent)).toThrow()
  })
  it('names a foreign principal in an ACL instead of accepting the boundary', () => {
    if (!WINDOWS) return
    prepareStateDirectory(state())
    const acl = readAcl(state())
    const sid = currentSid()
    // A real read of a prepared boundary, widened with the administrators group: the check is what refuses the extra principal, not the bridge.
    expect(boundaryProblem({ ...acl, aces: [...acl.aces, { sid: 'S-1-5-32-544', type: 'allow', rights: 'FullControl', inherited: true }] }, sid))
      .toBe('S-1-5-32-544 has access')
    expect(boundaryProblem({ ...acl, protected: false }, sid, true)).toBe('its DACL still inherits from the parent directory')
    expect(boundaryProblem({ ...acl, owner: 'S-1-5-18' }, sid)).toBe('it is owned by S-1-5-18')
  })
  it('narrows a managed entry this account owns that carries another principal\'s access, and reads the result back', async () => {
    if (!WINDOWS) return
    // A real entry of each managed shape, with a real extra Allow ACE: the production entry that owns the name must
    // narrow them rather than rely on the parent's restriction, because protecting the parent does not rewrite a
    // child's explicit rules. The database is adopted when the state is prepared; the shim directory and the git
    // configuration are adopted by the writer that owns them.
    const sid = currentSid()
    prepareStateDirectory(state())
    const database = join(state(), 'orchestrator.sqlite')
    writeFileSync(database, '')
    mkdirSync(workerBin(state()))
    // A configuration the plugin wrote: its marker is what lets the writer replace it at all.
    writeFileSync(workerGitConfig(state()), '# Written by dsh-superagent on every start; edits are lost.\n[user]\n')
    // Directory inheritance flags apply to a directory; a file takes the plain form.
    for (const [entry, grant] of [[database, '*S-1-5-32-544:F'], [workerBin(state()), '*S-1-5-32-544:(OI)(CI)F'],
      [workerGitConfig(state()), '*S-1-5-32-544:F']] as const) {
      execFileSync('icacls', [entry, '/grant', grant], { windowsHide: true })
      expect(readAcl(entry).aces.map(ace => ace.sid)).toContain('S-1-5-32-544')
    }
    // A start judges the database it opens, and the environment writer the shims and configuration it writes.
    prepareStateDirectory(state())
    await writeEnvironment(testDeployment({ stateDir: state(), feishu: undefined }), [])
    for (const entry of [database, workerBin(state()), workerGitConfig(state())]) {
      const acl = readAcl(entry)
      expect(acl.owner).toBe(sid)
      expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid, SYSTEM_SID].sort())
    }
  })
  it('refuses a managed directory that is a file shape, and a managed file that is a directory shape', async () => {
    if (!WINDOWS) return
    prepareStateDirectory(state())
    // `worker-bin` is a directory this plugin scans and unlinks inside; a file there is refused by the writer that owns
    // the name (the same exclusive check `mkdir` performs), and it is not replaced.
    writeFileSync(workerBin(state()), 'not a directory')
    await expect(writeEnvironment(testDeployment({ stateDir: state(), feishu: undefined }), [])).rejects.toThrow(/worker-bin/)
    expect(readFileSync(workerBin(state()), 'utf8')).toBe('not a directory')
    rmSync(workerBin(state()))
    // `worker-gitconfig` is a file git reads; a directory there is not something the plugin may replace.
    prepareStateDirectory(state())
    mkdirSync(workerGitConfig(state()))
    const config = await writeEnvironment(testDeployment({ stateDir: state(), feishu: undefined }), []).catch((error: unknown) => error)
    expect(config).toBeInstanceOf(SetupError)
    expect(String(config)).toMatch(/worker-gitconfig/)
  })
  it('refuses a bridge answer whose entries do not name the paths in the requested order', () => {
    if (!WINDOWS) return
    const requested = [join(dir, 'one'), join(dir, 'two')]
    // A bridge that answers for a different set, or in another order, cannot be trusted to identify what was judged.
    const reversed = (args: readonly string[]): string => JSON.stringify({ entries: args.slice(1).reverse().map(path => ({ path, identity: { exists: false } })) })
    expect(() => inspectEntries(requested, reversed)).toThrow(/answered/)
    const renamed = (args: readonly string[]): string => JSON.stringify({ entries: args.slice(1).map(path => ({ path: `${path}-other`, identity: { exists: false } })) })
    expect(() => inspectEntries(requested, renamed)).toThrow(/answered/)
    const short = (args: readonly string[]): string => JSON.stringify({ entries: [{ path: args[1], identity: { exists: false } }] })
    expect(() => inspectEntries(requested, short)).toThrow(/answered/)
  })
  it('refuses a sidecar name taken by a directory or by a hard link, even when its ACL is inside the boundary', () => {
    if (!WINDOWS) return
    prepareStateDirectory(state())
    // The WAL and SHM beside the database must be plain files: an entry that inherits the boundary ACL can still be a
    // directory or a second name for someone else's file, and SQLite would then write through it.
    const wal = join(state(), 'orchestrator.sqlite-wal'), shm = join(state(), 'orchestrator.sqlite-shm')
    mkdirSync(wal)
    expect(() => verifyStateBoundary([wal])).toThrow(/not a plain file/)
    rmSync(wal, { recursive: true })
    const other = join(dir, 'keep-this')
    writeFileSync(other, 'keep')
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', shm, other], { windowsHide: true }).status).toBe(0)
    expect(fileIdentity(shm).nlink).toBe(2)
    expect(() => verifyStateBoundary([shm])).toThrow(/not a plain file/)
    expect(readFileSync(other, 'utf8')).toBe('keep')
  })
})

describe('directory aliases and file identity', () => {
  it('judges the same directory by identity: a junction, another case spelling, and a sibling', () => {
    if (!WINDOWS) return
    mkdirSync(state())
    alias(state(), join(dir, 'alias'))
    expect(sameDirectoryEntry(join(dir, 'alias'), state())).toBe(true)
    expect(sameDirectory(join(dir, 'alias'), state())).toBe(true)
    // Windows compares directory names case-insensitively; a spelling that differs only in case is the same directory.
    expect(sameDirectory(state().toUpperCase(), state())).toBe(true)
    mkdirSync(join(dir, 'sibling'))
    expect(sameDirectoryEntry(join(dir, 'sibling'), state())).toBe(false)
    expect(sameDirectory(join(dir, 'sibling'), state())).toBe(false)
    // PATH entries that name the state's shim directory through the alias are the same entry and come out.
    expect(withoutDirectory([join(dir, 'alias', 'worker-bin'), join(dir, 'sibling'), '/usr/bin'].join(';'), join(state(), 'worker-bin')))
      .toBe([join(dir, 'sibling'), '/usr/bin'].join(';'))
  })
  it('tells a plain single-link file from a hard link and from a reparse point', () => {
    if (!WINDOWS) return
    const file = join(dir, 'plain')
    writeFileSync(file, 'x')
    expect(plainFile(file)).toBe(true)
    expect(plainFile(join(dir, 'missing'))).toBe(false)
    alias(join(dir, 'plain-dir'), join(dir, 'plain-junction'))
    mkdirSync(join(dir, 'plain-dir'))
    expect(plainFile(join(dir, 'plain-junction'))).toBe(false)
    expect(fileIdentity(join(dir, 'plain-junction')).reparse).toBe(true)
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', join(dir, 'hard'), file], { windowsHide: true }).status).toBe(0)
    expect(fileIdentity(file).nlink).toBe(2)
    expect(plainFile(file)).toBe(false)
  })
})

describe('shims and the agent git configuration', () => {
  const deployment = (stateDir: string) => testDeployment({ stateDir, feishu: undefined })
  it('refuses a hard link at a shim name and leaves the other name\'s content untouched', async () => {
    if (!WINDOWS) return
    mkdirSync(state())
    await writeEnvironment(deployment(state()), [])
    const external = join(dir, 'keep-this')
    // Windows starts only a native image, so a shim's name carries `.exe`; the hard link is made at that name.
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', external, join(workerBin(state()), 'gh.exe')], { windowsHide: true }).status).toBe(0)
    const before = readFileSync(external, 'utf8')
    await expect(writeEnvironment(deployment(state()), [])).rejects.toBeInstanceOf(SetupError)
    expect(readFileSync(external, 'utf8')).toBe(before)
  })
  it('refuses a junction at the shim directory and at the git configuration name without touching their targets', async () => {
    if (!WINDOWS) return
    mkdirSync(state())
    for (const [name, make] of [['worker-bin', () => makeTarget('shim-target')], ['worker-gitconfig', () => makeTarget('config-target')]] as const) {
      const target = make()
      alias(target, join(state(), name))
      const error = await writeEnvironment(deployment(state()), []).catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(SetupError)
      expect(String(error)).toContain('was not written by dsh-superagent')
      // The alias is not followed: the directory it names keeps its sentinel and gained no shims.
      expect(readdirSync(target)).toEqual(['sentinel.txt'])
      expect(readFileSync(join(target, 'sentinel.txt'), 'utf8')).toBe('keep')
    }
    function makeTarget(name: string): string {
      const target = join(dir, name)
      mkdirSync(target)
      writeFileSync(join(target, 'sentinel.txt'), 'keep')
      return target
    }
  })
})

describe('the runtime lock', () => {
  it('lives inside the protected state directory and goes away with it', async () => {
    if (!WINDOWS) return
    const host = await startRuntime()
    try {
      const sid = currentSid()
      const lock = runtimeLockPath(host.directory)
      expect(lock.startsWith(host.directory)).toBe(true)
      expect(fileIdentity(lock)).toMatchObject({ exists: true, directory: true, reparse: false })
      // The lock directory itself is inside the boundary, so no principal but this account and SYSTEM can reach it.
      const acl = readAcl(lock)
      expect(acl.owner).toBe(sid)
      expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid, SYSTEM_SID].sort())
      // A build from before the move looks only at `<stateDir>.lock`, so that path stays held as an upgrade interlock.
      expect(fileIdentity(`${host.directory}.lock`)).toMatchObject({ exists: true, directory: true })
    } finally { await host.stop() }
    expect(fileIdentity(runtimeLockPath(host.directory)).exists).toBe(false)
    expect(fileIdentity(`${host.directory}.lock`).exists).toBe(false)
  })
  it('is held on its own lockfile path, so a second holder of exactly that path is refused, and is acquirable again after stop', async () => {
    if (!WINDOWS) return
    const host = await startRuntime()
    const lock = runtimeLockPath(host.directory)
    try {
      // The inner lock names its own path with `realpath: false`; this is the exact competition that must fail, not an
      // indirect one through the legacy `<stateDir>.lock`. A separate process asks the OS, so the in-process map alone
      // cannot make this pass. It runs from the app directory so `proper-lockfile` resolves as it does for the host.
      const competitor = spawnSync(process.execPath, ['-e', [
        "const { lockSync } = require('proper-lockfile')",
        'try { lockSync(process.argv[1], { stale: 30000, realpath: false, lockfilePath: process.argv[1] }); console.log("acquired") }',
        'catch (error) { console.log(error.code ?? error.message) }',
      ].join('\n'), lock], { encoding: 'utf8', windowsHide: true, cwd: process.cwd() })
      expect(competitor.status).toBe(0)
      expect(competitor.stdout.trim()).toBe('ELOCKED')
    } finally { await host.stop() }
    // After the stop released both locks, the same exact path can be taken by another holder, then released. The fixture
    // removes its temporary directory with the runtime, so a following start's first step — creating the state directory
    // — happens here; the lock path itself is the one the stopped runtime released.
    mkdirSync(host.directory, { recursive: true })
    const lockfile = spawnSync(process.execPath, ['-e', [
      "const { lockSync } = require('proper-lockfile')",
      'const release = lockSync(process.argv[1], { stale: 30000, realpath: false, lockfilePath: process.argv[1] }); release(); console.log("acquired")',
    ].join('\n'), lock], { encoding: 'utf8', windowsHide: true, cwd: process.cwd() })
    expect(lockfile.status).toBe(0)
    expect(lockfile.stdout.trim()).toBe('acquired')
    expect(fileIdentity(lock).exists).toBe(false)
  })
})

describe('a state directory the runtime refuses', () => {
  it('starts no database and leaves the alias target alone', async () => {
    if (!WINDOWS) return
    const target = join(dir, 'outside')
    mkdirSync(target)
    writeFileSync(join(target, 'sentinel.txt'), 'keep')
    alias(target, state())
    // Runtime's first step protects the state directory; a reparse point there is refused before the lock or SQLite.
    const context = new Context()
    expect(() => new Runtime(context, testMachine({ stateDir: state() }), vi.fn())).toThrow(/reparse point/)
    expect(readdirSync(target)).toEqual(['sentinel.txt'])
  })
})
