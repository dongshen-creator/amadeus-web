/**
 * The fixed state batches (`state-pre`, `state-post`) on the real OS.
 *
 * Every case runs against its own temporary state root and the shipped bridge image, and the cases that need a real
 * DACL or a real link create one rather than describing it. Where a shape needs a privilege or another principal this
 * account cannot produce (a foreign owner, an unreadable DACL), the case injects the bridge answer instead and says so:
 * an injected refusal proves the caller refuses, never that the OS produced it.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { bridgeAvailable, bridgeFile, currentSid, fileIdentity, prepareStateDirectory, readAcl, StateProtectionError, SYSTEM_SID, verifyStateBoundary } from '../src/infra/windows.ts'

const WINDOWS = process.platform === 'win32'
const bridged = WINDOWS && bridgeAvailable()

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'windows-state-batch-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const state = (): string => join(root, 'state')
/** Runs the shipped image itself, so a case can judge the raw answer the caller parses. */
const bridge = (...args: string[]): { status: number; stdout: string; stderr: string } => {
  const result = spawnSync(bridgeFile(), args, { encoding: 'utf8', windowsHide: true })
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}
const batch = (...args: string[]): { status: number; answer: Record<string, unknown> } => {
  // One run, not two: a second run would see the state the first one wrote.
  const result = bridge(...args)
  return { status: result.status, answer: JSON.parse(result.stdout) as Record<string, unknown> }
}
const entries = (answer: Record<string, unknown>): Record<string, any>[] => answer.entries as Record<string, any>[]
/** A state root this account owns and the bridge has already narrowed, as a healthy pre leaves it. */
/** The five fixed pre names for the current test's root, in the contract's order. */
const paths = (): string[] => [state(), join(state(), 'runtime.lock'), join(state(), 'orchestrator.sqlite'),
  join(state(), 'orchestrator.sqlite-wal'), join(state(), 'orchestrator.sqlite-shm')]

const prepared = (): string => { mkdirSync(state(), { recursive: true }); prepareStateDirectory(state()); return state() }

describe.runIf(bridged)('the fixed pre batch', () => {
  it('creates the contract answer for a new directory and takes two real readbacks of the root it narrowed', () => {
    // SB-01: a real first open. The answer names the batch's own SID, the five fixed entries in order, and the root it
    // wrote, with two distinct readbacks that are each inside the boundary.
    mkdirSync(state())
    const { status, answer } = batch('state-pre', state())
    expect(status).toBe(0)
    expect(answer.schemaVersion).toBe(1)
    expect(answer.operation).toBe('state-pre')
    expect(answer.ok).toBe(true)
    expect(answer.sid).toBe(currentSid())
    expect(entries(answer).map(entry => entry.index)).toEqual([0, 1, 2, 3, 4])
    expect(entries(answer).map(entry => entry.path.toLowerCase())).toEqual([
      state(), join(state(), 'runtime.lock'), join(state(), 'orchestrator.sqlite'),
      join(state(), 'orchestrator.sqlite-wal'), join(state(), 'orchestrator.sqlite-shm')].map(path => path.toLowerCase()))
    const [rootEntry, ...children] = entries(answer)
    expect(rootEntry!.status).toBe('verified')
    expect(rootEntry!.protectionApplied).toBe(true)
    expect(rootEntry!.firstReadbackAcl.owner).toBe(currentSid())
    expect(rootEntry!.readbackAcl.owner).toBe(currentSid())
    expect(rootEntry!.firstReadbackAcl.protected).toBe(true)
    expect(rootEntry!.readbackAcl.protected).toBe(true)
    // The four children did not exist yet, and a missing optional child is the only accepted absence.
    expect(children.map(entry => entry.status)).toEqual(['missing-allowed', 'missing-allowed', 'missing-allowed', 'missing-allowed'])
    expect(children.every(entry => entry.observedIdentity.exists === false && entry.observedAcl === null)).toBe(true)
    // A real independent read agrees with the readback the batch reported.
    expect(readAcl(state()).protected).toBe(true)
  })

  it('leaves an already protected root and a healthy child alone, and writes nothing', () => {
    // SB-02: an already qualified root and lock. The answer says `verified` with no write and no readback, and the real
    // ACLs afterwards are the ones measured before.
    const dir = prepared()
    const lock = join(dir, 'runtime.lock')
    mkdirSync(lock)
    execFileSync('icacls', [lock, '/inheritance:r', '/grant', `*${currentSid()}:(OI)(CI)F`, `/grant`, `*${SYSTEM_SID}:(OI)(CI)F`], { windowsHide: true })
    const before = { root: readAcl(dir), lock: readAcl(lock) }
    const { status, answer } = batch('state-pre', dir)
    expect(status).toBe(0)
    const [rootEntry, lockEntry] = entries(answer)
    expect(rootEntry!.status).toBe('verified')
    expect(rootEntry!.protectionApplied).toBe(false)
    expect(rootEntry!.firstReadbackAcl).toBeNull()
    expect(rootEntry!.readbackAcl).toBeNull()
    expect(lockEntry!.status).toBe('verified')
    expect(lockEntry!.protectionApplied).toBe(false)
    expect(JSON.stringify(readAcl(dir))).toBe(JSON.stringify(before.root))
    expect(JSON.stringify(readAcl(lock))).toBe(JSON.stringify(before.lock))
  })

  it('narrows a root and a child this account owns that carry another principal, and reads each back twice', () => {
    // SB-03/SB-05: a real owned widening on the root and on the lock directory. Both are rewritten, each with two real
    // readbacks that hold only this account and SYSTEM; an inherited widening on a file child is left alone.
    mkdirSync(state())
    execFileSync('icacls', [state(), '/grant', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true })
    const lock = join(state(), 'runtime.lock')
    mkdirSync(lock)
    execFileSync('icacls', [lock, '/grant', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true })
    expect(readAcl(state()).aces.map(ace => ace.sid)).toContain('S-1-5-32-544')
    const { status, answer } = batch('state-pre', state())
    expect(status).toBe(0)
    const [rootEntry, lockEntry] = entries(answer)
    expect(rootEntry!.protectionApplied).toBe(true)
    expect(lockEntry!.protectionApplied).toBe(true)
    for (const entry of [rootEntry!, lockEntry!]) {
      expect(entry.firstReadbackAcl).not.toBeNull()
      expect(entry.readbackAcl).not.toBeNull()
      for (const acl of [entry.firstReadbackAcl, entry.readbackAcl]) {
        expect(acl.owner).toBe(currentSid())
        expect([...new Set(acl.aces.map((ace: { sid: string }) => ace.sid))].sort()).toEqual([currentSid(), SYSTEM_SID].sort())
      }
    }
    // The template followed each target's real type: both objects are directories, and each readback says so. A file
    // template written onto the lock directory (or the reverse) would report the wrong shape here even when the SIDs look
    // right, so this is the assertion that keeps the two templates apart.
    expect(rootEntry!.firstReadbackAcl.directory).toBe(true)
    expect(rootEntry!.readbackAcl.directory).toBe(true)
    expect(lockEntry!.firstReadbackAcl.directory).toBe(true)
    expect(lockEntry!.readbackAcl.directory).toBe(true)
    // An independent read agrees for both.
    for (const path of [state(), lock]) {
      expect([...new Set(readAcl(path).aces.map(ace => ace.sid))].sort()).toEqual([currentSid(), SYSTEM_SID].sort())
    }
  })

  it('refuses a root that is a junction before looking at any child, and reports the four as not applied', () => {
    // SB-06: a real junction. Nothing is written through it, the target is untouched, and the four children answer
    // `not-applied` with no identity, no ACL and no error, because the batch never looked.
    const target = join(root, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'sentinel.txt'), 'keep')
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/J', state(), target], { windowsHide: true }).status).toBe(0)
    const { status, answer } = batch('state-pre', state())
    expect(status).toBe(3)
    expect(answer.ok).toBe(false)
    const [rootEntry, ...children] = entries(answer)
    expect(rootEntry!.status).toBe('rejected')
    expect(rootEntry!.error.code).toBe('reparse')
    expect(String(rootEntry!.error.detail)).toMatch(/reparse point/)
    expect(children.map(entry => entry.status)).toEqual(['not-applied', 'not-applied', 'not-applied', 'not-applied'])
    expect(children.every(entry => entry.observedIdentity === null && entry.observedAcl === null && entry.error === null)).toBe(true)
    expect(readFileSync(join(target, 'sentinel.txt'), 'utf8')).toBe('keep')
    expect(readdirSync(target)).toEqual(['sentinel.txt'])
    // The caller refuses with the same code it has always used.
    expect(() => prepareStateDirectory(state())).toThrow(/reparse point/)
  })

  it('refuses a lock that is a file, a database that is a directory and a sidecar with two names, before SQLite opens', () => {
    // SB-06: real shapes. Each is refused as a shape, and a sidecar hard link leaves the other name's bytes alone.
    const dir = prepared()
    writeFileSync(join(dir, 'runtime.lock'), 'not a directory')
    const { status, answer } = batch('state-pre', dir)
    expect(status).toBe(3)
    expect(entries(answer)[1]!.error.code).toBe('reparse')
    rmSync(join(dir, 'runtime.lock'))
    mkdirSync(join(dir, 'orchestrator.sqlite'))
    const asDirectory = batch('state-pre', dir)
    expect(asDirectory.status).toBe(3)
    expect(entries(asDirectory.answer)[2]!.error.code).toBe('reparse')
    rmSync(join(dir, 'orchestrator.sqlite'), { recursive: true })
    // A real hard link at a sidecar name: refused, and the link's other name keeps its bytes.
    const other = join(root, 'keep-this')
    writeFileSync(other, 'keep')
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', join(dir, 'orchestrator.sqlite-wal'), other], { windowsHide: true }).status).toBe(0)
    const linked = batch('state-pre', dir)
    expect(linked.status).toBe(3)
    expect(entries(linked.answer)[3]!.error.code).toBe('reparse')
    expect(String(entries(linked.answer)[3]!.error.detail)).toMatch(/is not a plain file/)
    expect(readFileSync(other, 'utf8')).toBe('keep')
  })

  it('refuses a missing root and an entry it cannot judge, and never reports either as an absent optional child', () => {
    // SB-07: the root is required, so its absence is a refusal; a child the bridge cannot answer for is a refusal too,
    // even though an absent optional child is allowed. The two are different statuses on purpose.
    const missingRoot = batch('state-pre', join(root, 'not-there'))
    expect(missingRoot.status).toBe(3)
    expect(entries(missingRoot.answer)[0]!.error.code).toBe('missing')
    // An injected identity failure (this account cannot make one real) is `failed`, not `missing-allowed`.
    const sidelined = (args: readonly string[]): string => {
      const paths = [args[1]!, join(args[1]!, 'runtime.lock'), join(args[1]!, 'orchestrator.sqlite'),
        join(args[1]!, 'orchestrator.sqlite-wal'), join(args[1]!, 'orchestrator.sqlite-shm')]
      // The root and the first two children are healthy; the WAL child is the one this batch could not judge. Its
      // identity is null (the bridge could not observe it) and it carries a complete error, which is what the contract
      // requires of a refusal; the healthy entries carry the ACL they were judged by.
      // The ACL's own `directory` must agree with the identity this entry reports, so it is built per entry type rather
      // than shared: only the root and the lock are directories.
      const aclFor = (directory: boolean) => ({ owner: currentSid(), protected: true, directory,
        aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false },
          { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] })
      const table = paths.map((path, index) => index === 3
        ? { index, path, status: 'rejected', observedIdentity: null, observedAcl: null, protectionApplied: false,
          firstReadbackAcl: null, readbackAcl: null, error: { step: 'identity', code: 'failed', detail: `${path}: identity-failed: 5` } }
        : { index, path, status: 'verified', observedIdentity: { exists: true, directory: index < 2, reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' },
          observedAcl: aclFor(index < 2), protectionApplied: false, firstReadbackAcl: null, readbackAcl: null, error: null })
      // A refusal is a non-zero exit carrying its table on stdout, which is how the bridge reports one; a `run` that
      // returned normally while claiming a refusal would be a contradiction the caller must not read as a verdict.
      const text = JSON.stringify({ schemaVersion: 1, operation: 'state-pre', sid: currentSid(), ok: false, entries: table })
      throw Object.assign(new Error('exit 4'), { status: 4, stdout: text, stderr: '' })
    }
    expect(() => prepareStateDirectory(state(), sidelined)).toThrow(/identity-failed/)
  })

  it('keeps a real deny the pre batch read before the root write, so no narrowing can erase it', () => {
    // SB-09, one refusal condition only: a child carrying a real deny ACE for this account. No second link and no other
    // shape defect is added, so the refusal really is the deny the batch read. The root is a real widened directory, so
    // the batch would have narrowed it had the child not refused first.
    mkdirSync(state())
    execFileSync('icacls', [state(), '/grant', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true })
    const widenedBefore = readAcl(state())
    const database = join(state(), 'orchestrator.sqlite')
    writeFileSync(database, 'keep')
    expect(spawnSync('cmd.exe', ['/c', 'icacls', database, '/deny', `*${currentSid()}:(R)`], { windowsHide: true }).status).toBe(0)
    const { status, answer } = batch('state-pre', state())
    const sqliteEntry = entries(answer)[2]!
    expect(sqliteEntry.status).toBe('rejected')
    // The refusal is this batch's own observation of the deny, whichever code path it took to see it.
    expect(sqliteEntry.error.step === 'acl' || sqliteEntry.error.step === 'identity').toBe(true)
    expect(['foreign-access', 'unreadable', 'failed']).toContain(sqliteEntry.error.code)
    // Nothing was written anywhere: the root's ACL is byte-identical and reports no write, and so does the child.
    expect(JSON.stringify(readAcl(state()))).toBe(JSON.stringify(widenedBefore))
    expect(entries(answer)[0]!.protectionApplied).toBe(false)
    expect(sqliteEntry.protectionApplied).toBe(false)
    expect(status).not.toBe(0)
    execFileSync('icacls', [database, '/remove:d', `*${currentSid()}`], { windowsHide: true })
  })

  it('refuses a sidecar with a second name as a shape defect, with no deny involved', () => {
    // SB-06/SB-09 separation: a plain single-link violation observed on its own. The bytes of the other name are the
    // assertion, so this proves the shape rule fired rather than an ACL rule that happened to also be present.
    const dir = prepared()
    const other = join(root, 'second-name')
    writeFileSync(other, 'keep')
    expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', join(dir, 'orchestrator.sqlite-wal'), other], { windowsHide: true }).status).toBe(0)
    const { status, answer } = batch('state-pre', dir)
    const wal = entries(answer)[3]!
    expect(status).toBe(3)
    expect(wal.status).toBe('rejected')
    expect(wal.error.step).toBe('shape')
    expect(wal.error.code).toBe('reparse')
    expect(String(wal.error.detail)).toMatch(/is not a plain file/)
    expect(readFileSync(other, 'utf8')).toBe('keep')
  })
})

describe.runIf(bridged)('the fixed post batch', () => {
  it('judges one, two and three real files after the first write, and never writes a DACL', () => {
    // SB-08/SB-11: the post stage is read-only. A real Store creates the database and its sidecars; the post batch reads
    // them and reports the same boundary the earlier write established, with no write of its own.
    const dir = prepared()
    const database = join(dir, 'orchestrator.sqlite')
    const store = new Store(database)
    try {
      store.set('probe', 1)
      for (const count of [1, 2, 3]) {
        const paths = [database, `${database}-wal`, `${database}-shm`].slice(0, count)
        const before = paths.map(path => JSON.stringify(readAcl(path)))
        const { status, answer } = batch('state-post', ...paths)
        expect(status).toBe(0)
        expect(answer.operation).toBe('state-post')
        expect(entries(answer).map(entry => entry.status)).toEqual(paths.map(() => 'verified'))
        expect(entries(answer).every(entry => entry.protectionApplied === false && entry.firstReadbackAcl === null && entry.readbackAcl === null)).toBe(true)
        expect(paths.map(path => JSON.stringify(readAcl(path)))).toEqual(before)
      }
    } finally { store.close() }
  })

  it('refuses a missing path, a third name at the same file, and a wrong number of arguments', () => {
    // SB-08/SB-11: every post name is required and must be a plain single-link file; the request itself is bounded.
    const dir = prepared()
    const database = join(dir, 'orchestrator.sqlite')
    const store = new Store(database)
    try {
      store.set('probe', 1)
      const missing = batch('state-post', join(dir, 'not-there.sqlite'))
      expect(missing.status).toBe(3)
      expect(entries(missing.answer)[0]!.error.code).toBe('missing')
      // The WAL a live Store holds refuses a second name, so the link is made at a free name and the post batch judges
      // that name: the rule under test is the second link, not which file carries it.
      const other = join(root, 'second-name')
      const linkedName = join(dir, 'linked-probe.sqlite')
      writeFileSync(other, 'keep')
      expect(spawnSync('cmd.exe', ['/c', 'mklink', '/H', linkedName, other], { windowsHide: true }).status).toBe(0)
      const linked = batch('state-post', linkedName)
      expect(linked.status).toBe(3)
      expect(String(entries(linked.answer)[0]!.error.detail)).toMatch(/is not a plain file/)
      expect(readFileSync(other, 'utf8')).toBe('keep')
      // No paths, four paths, a relative path and a UNC share are all request errors: exit 2, empty stdout, one line of
      // reason on stderr, and no table to misread.
      for (const args of [['state-post'], ['state-post', database, database, database, database],
        ['state-post', 'orchestrator.sqlite'], ['state-post', '\\\\server\\share\\db.sqlite']]) {
        const result = bridge(...args)
        expect(result.status).toBe(2)
        expect(result.stdout.trim()).toBe('')
        expect(JSON.parse(result.stderr.trim()).error).toBe('usage')
      }
    } finally { store.close() }
  })

  it('refuses a missing bridge for the post stage instead of passing', () => {
    // SB-14: the post stage runs only with a built bridge. The check is the module's, not a moved image: the shared PE is
    // never renamed or removed by a test.
    expect(bridgeAvailable()).toBe(true)
    expect(bridgeFile()).toMatch(/superagent-bridge\.exe$/)
    const dir = prepared()
    const database = join(dir, 'orchestrator.sqlite')
    const store = new Store(database)
    try {
      store.set('probe', 1)
      // A run function that reports the bridge as unstartable is the shape a missing image has for the caller. The
      // database handle is still closed by the Store path, and the typed error comes through unchanged.
      const unavailable = (args: readonly string[]): string => {
        void args
        // A real spawn failure carries an errno code and no exit status; that is what makes it `unavailable`.
        throw Object.assign(new Error('spawn superagent-bridge.exe ENOENT'), { code: 'ENOENT', stderr: '{"error":"open-failed","detail":"not built"}' })
      }
      expect(() => verifyStateBoundary([database], unavailable)).toThrow(/could not be started/)
      store.close()
      // The same database opens again with the real bridge: the refusal left nothing that blocks a later start.
      const reopened = new Store(database)
      try { expect(reopened.get('probe')).toBe(1) } finally { reopened.close() }
    } catch (error) {
      try { store.close() } catch { /* already closed by the assertion above */ }
      throw error
    }
  })
})

describe.runIf(bridged)('the caller against a bridge answer it cannot trust', () => {
  /** A table that is well formed for these paths, before a case breaks exactly one thing about it. */
  const table = (change?: (answer: Record<string, any>) => void): ((args: readonly string[]) => string) => (args) => {
    if (args[0] === 'sid') return JSON.stringify({ sid: currentSid() })
    const answer: Record<string, any> = { schemaVersion: 1, operation: args[0], sid: currentSid(), ok: true,
      entries: paths().map((path, index) => ({ index, path, status: 'verified',
        observedIdentity: { exists: true, directory: index < 2, reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' },
        observedAcl: { owner: currentSid(), protected: true, directory: index < 2,
          aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false },
            { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] },
        protectionApplied: false, firstReadbackAcl: null, readbackAcl: null, error: null })) }
    change?.(answer)
    return JSON.stringify(answer)
  }
  it('judges the two readbacks separately: a good one never covers a bad one', () => {
    // SB-04: after a real write both readback samples are evidence, and each is judged on its own. Each case below keeps
    // one sample perfect and makes the other one a complete, valid ACL object that is outside the boundary — the state a
    // single boolean could never report. The pair requirement (both present after a write) is a separate invariant.
    mkdirSync(state())
    const good = { owner: currentSid(), protected: true, directory: true,
      aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false },
        { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] }
    const outside = { ...good, aces: [...good.aces, { sid: 'S-1-5-32-544', type: 'allow', rights: 'Read', inherited: false }] }
    /** A root entry this batch really wrote, with `first`/`second` as its two samples and the diagnosis it claims. */
    const written = (first: object, second: object) => (args: readonly string[]): string => {
      if (args[0] === 'sid') return JSON.stringify({ sid: currentSid() })
      // The root is the entry this batch wrote, so it is the only one carrying samples; every entry's ACL keeps the
      // shape of its own identity.
      const table = paths().map((path, index) => ({ index, path, status: 'verified',
        observedIdentity: { exists: true, directory: index < 2, reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' },
        observedAcl: index < 2 ? good : { ...good, directory: false }, protectionApplied: index === 0,
        firstReadbackAcl: index === 0 ? first : null, readbackAcl: index === 0 ? second : null, error: null }))
      return JSON.stringify({ schemaVersion: 1, operation: 'state-pre', sid: currentSid(), ok: true, entries: table })
    }
    // Both samples good: this is the control, and it must be accepted.
    expect(() => prepareStateDirectory(state(), written(good, good))).not.toThrow()
    // A single foreign Allow in the *first* sample is not covered by a perfect second one, and vice versa. Neither is
    // accepted, and neither is the claim that the entry was verified.
    expect(() => prepareStateDirectory(state(), written(outside, good))).toThrow(/could not be judged|outside the access boundary|not a usable table/)
    expect(() => prepareStateDirectory(state(), written(good, outside))).toThrow(/could not be judged|outside the access boundary|not a usable table/)
    // A written entry that reports only one sample is incomplete: both are required after a write.
    const oneSample = (args: readonly string[]): string => {
      const text = written(good, good)(args)
      const answer = JSON.parse(text) as { entries: Record<string, unknown>[] }
      answer.entries[0]!.readbackAcl = null
      return JSON.stringify(answer)
    }
    expect(() => prepareStateDirectory(state(), oneSample)).toThrow(/not a usable table/)
  })

  it('refuses a wrong count, a renamed or reordered entry, and a wrong index', () => {
    // SB-10: exactly the five entries, in the fixed order, with the input's paths. Anything else cannot name which entry
    // refused, so it is refused whole.
    mkdirSync(state())
    expect(() => prepareStateDirectory(state(), table(answer => { answer.entries.pop() }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.entries[1].path = join(state(), 'runtime.lock-other') }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.entries.reverse() }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.entries[2].index = 7 }))).toThrow(/not a usable table/)
  })

  it('refuses a wrong schema version, operation, SID, or a verdict that disagrees with its entries', () => {
    // SB-10/SB-11: the envelope is judged before any entry is read, and `ok` must agree with the table.
    mkdirSync(state())
    expect(() => prepareStateDirectory(state(), table(answer => { answer.schemaVersion = 2 }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.operation = 'state-post' }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.sid = SYSTEM_SID }))).toThrow(/not a usable table/)
    expect(() => prepareStateDirectory(state(), table(answer => { answer.entries[3].status = 'rejected'
      answer.entries[3].error = { step: 'acl', code: 'unreadable', detail: 'no' } }))).toThrow(/disagrees with its own entries/)
  })

  it('refuses malformed, truncated and over-long answers as unreadable rather than reading them', () => {
    // SB-11: a broken answer is unreadable, not a partial success. Each of these is a real bridge output shape a spawn
    // could produce (a truncated line, a huge line, a signal ending the process).
    mkdirSync(state())
    const broken = (text: string) => (args: readonly string[]): string => {
      void args
      return text
    }
    // The typed code is what a caller reasons about; the wording of the message is not the contract. Each broken answer
    // must be `unreadable`, including the one over the 1 MiB stream bound, which now names that bound in its message.
    const codeOf = (call: () => void): string => {
      try { call(); return 'accepted' } catch (error) { return error instanceof StateProtectionError ? error.code : `other:${error?.constructor?.name}` }
    }
    expect(codeOf(() => prepareStateDirectory(state(), broken('{"schemaVersion":1,"operation":"state-pre"')))).toBe('unreadable')
    expect(codeOf(() => prepareStateDirectory(state(), broken(`${'x'.repeat(2 * 1024 * 1024)}`)))).toBe('unreadable')
    // An empty answer carries no table at all, which is unreadable: never an empty success.
    expect(codeOf(() => prepareStateDirectory(state(), broken('')))).toBe('unreadable')
  })

  it('reads each stage outcome from its own facts, not from the diagnostic label', () => {
    // R-C3: the exit class and the streams decide the batch outcome; an entry-level label inside a whole-batch failure or a
    // request error describes nothing that was observed, so it cannot change the typed code. A stream that should be empty
    // must be zero bytes — a whitespace-only or BOM-only stream is output the contract does not allow.
    const table = (change?: (answer: Record<string, any>) => void): ((args: readonly string[]) => string) => (args) => {
      if (args[0] === 'sid') return JSON.stringify({ sid: currentSid() })
      const answer: Record<string, any> = { schemaVersion: 1, operation: args[0], sid: currentSid(), ok: true,
        entries: paths().map((path, index) => ({ index, path, status: 'verified',
          observedIdentity: { exists: true, directory: index < 2, reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' },
          observedAcl: { owner: currentSid(), protected: true, directory: index < 2,
            aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false },
              { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] },
          protectionApplied: false, firstReadbackAcl: null, readbackAcl: null, error: null })) }
      change?.(answer)
      return JSON.stringify(answer)
    }
    /** A run that ends with `status`/`stderr` and never returns normally, which is how a real process refusal arrives. */
    const ended = (status: number, stdout: string, stderr: string) => (args: readonly string[]): string => {
      void args
      throw Object.assign(new Error(`exit ${status}`), { status, stdout, stderr })
    }
    mkdirSync(state())
    const codeOf = (call: () => void): string => {
      try { call(); return 'accepted' } catch (error) { return error instanceof StateProtectionError ? error.code : `other:${error?.constructor?.name}` }
    }
    // A success table plus any output on stderr is contradictory, however the text reads: whitespace is not an empty stream.
    expect(codeOf(() => prepareStateDirectory(state(), ended(0, table()( ['state-pre', state()]), '   ')))).toBe('unreadable')
    expect(codeOf(() => prepareStateDirectory(state(), ended(0, table()( ['state-pre', state()]), '\n')))).toBe('unreadable')
    // A request error is the typed `failed` even when its one-line diagnostic names an entry-level code.
    expect(codeOf(() => prepareStateDirectory(state(), ended(2, '', '{"error":"missing","detail":"x"}')))).toBe('failed')
    // An overall failure with no table is `failed`; whitespace-only stderr is neither absent nor a diagnostic.
    expect(codeOf(() => prepareStateDirectory(state(), ended(4, '', '')))).toBe('failed')
    expect(codeOf(() => prepareStateDirectory(state(), ended(4, '', '{"error":"missing","detail":"x"}')))).toBe('failed')
    expect(codeOf(() => prepareStateDirectory(state(), ended(4, '', '   ')))).toBe('unreadable')
  })

  it('judges a post-write readback failure by the samples the row carries', () => {
    // R-C3's sample table: only a real pre write can report a readback failure, the first sample that is not qualified
    // decides the code (never obtained -> unreadable, obtained but outside the boundary -> unprotected), and two qualified
    // samples under that label contradict the row. A malformed sample is a broken table, not a sample that failed.
    const written = (first: object | null, second: object | null, code: string): ((args: readonly string[]) => string) => (args) => {
      if (args[0] === 'sid') return JSON.stringify({ sid: currentSid() })
      const acl = (directory: boolean, extra: object[] = []) => ({ owner: currentSid(), protected: true, directory,
        aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false }, ...extra,
          { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] })
      const answer: Record<string, any> = { schemaVersion: 1, operation: 'state-pre', sid: currentSid(), ok: false,
        entries: paths().map((path, index) => ({ index, path,
          status: index === 0 ? 'rejected' : 'not-applied',
          observedIdentity: index === 0
            ? { exists: true, directory: true, reparse: false, attributes: 16, nlink: 1, volume: 1, index: 'a' } : null,
          observedAcl: index === 0 ? acl(true) : null,
          protectionApplied: index === 0,
          firstReadbackAcl: index === 0 ? first : null,
          readbackAcl: index === 0 ? second : null,
          error: index === 0 ? { step: 'readback', code, detail: 'sample fixture' } : null })) }
      return JSON.stringify(answer)
    }
    const ended = (console_text: string) => (args: readonly string[]): string => {
      void args
      throw Object.assign(new Error('exit 5'), { status: 5, stdout: console_text, stderr: '' })
    }
    mkdirSync(state())
    const qualified = { owner: currentSid(), protected: true, directory: true,
      aces: [{ sid: currentSid(), type: 'allow', rights: 'FullControl', inherited: false },
        { sid: SYSTEM_SID, type: 'allow', rights: 'FullControl', inherited: false }] }
    const outside = { ...qualified, aces: [...qualified.aces, { sid: 'S-1-5-32-544', type: 'allow', rights: 'Read', inherited: false }] }
    const codeOf = (call: () => void): string => {
      try { call(); return 'accepted' } catch (error) { return error instanceof StateProtectionError ? error.code : `other:${error?.constructor?.name}` }
    }
    expect(codeOf(() => prepareStateDirectory(state(), ended(written(qualified, qualified, 'unprotected')(['state-pre', state()]))))).toBe('unreadable')
    expect(codeOf(() => prepareStateDirectory(state(), ended(written(outside, null, 'unreadable')(['state-pre', state()]))))).toBe('unreadable')
    expect(codeOf(() => prepareStateDirectory(state(), ended(written(null, qualified, 'unreadable')(['state-pre', state()]))))).toBe('unreadable')
    expect(codeOf(() => prepareStateDirectory(state(), ended(written(outside, qualified, 'unprotected')(['state-pre', state()]))))).toBe('unprotected')
    expect(codeOf(() => prepareStateDirectory(state(), ended(written(qualified, outside, 'unprotected')(['state-pre', state()]))))).toBe('unprotected')
    // A sample of the wrong object kind is a broken table, never a sample that merely failed the boundary.
    expect(codeOf(() => prepareStateDirectory(state(), ended(written({ ...qualified, directory: false }, qualified, 'unprotected')(['state-pre', state()]))))).toBe('unreadable')
  })

  it('does not adopt a write whose own facts contradict it', () => {
    // R-C3: a row that claims a confirmed write is held to the same pre-write facts a successful write needs — a full
    // identity of a correctly shaped object, an ACL of that object this account owns with no deny, and a current-account
    // Allow. `protectionApplied` is a claim, not evidence: when any of those facts is missing or contradicts the claim, the
    // table is broken and the row's own diagnostic must not be repeated to the caller. A refusal before protection cannot
    // claim the write succeeded either.
    //
    // The table is built from a real capture for this directory, so the identities and ACLs under test are the ones the
    // bridge itself reported; only the fact under test is replaced.
    mkdirSync(state())
    for (const name of ['runtime.lock']) mkdirSync(join(state(), name))
    for (const name of ['orchestrator.sqlite', 'orchestrator.sqlite-wal', 'orchestrator.sqlite-shm']) writeFileSync(join(state(), name), 'x')
    const captured = bridge('state-pre', state())
    expect(captured.status).toBe(0)
    const MARKER = 'MARKER-CONTRADICTORY-ROW'
    /** A pre table from the real capture whose root row is a rejected, claimed write with `row` applied over it. */
    const rejectedWrite = (row: Record<string, unknown>): string => {
      const answer = JSON.parse(captured.stdout) as Record<string, any>
      answer.ok = false
      const root = answer.entries[0]
      root.status = 'rejected'
      root.protectionApplied = true
      root.firstReadbackAcl = null
      root.readbackAcl = null
      root.error = { step: 'readback', code: 'unreadable', detail: MARKER }
      Object.assign(root, row)
      for (const later of answer.entries.slice(1)) { later.status = 'not-applied'; later.error = null }
      return JSON.stringify(answer)
    }
    const ended = (status: number, body: string) => (args: readonly string[]): string => {
      void args
      throw Object.assign(new Error(`exit ${status}`), { status, stdout: body, stderr: '' })
    }
    const outcome = (body: string, status = 5): { code: string; message: string } => {
      try { prepareStateDirectory(state(), ended(status, body)); return { code: 'accepted', message: '' } } catch (error) {
        return { code: error instanceof StateProtectionError ? error.code : `other:${error?.constructor?.name}`,
          message: String((error as Error)?.message ?? '') }
      }
    }
    const qualified = JSON.parse(captured.stdout).entries[0].observedAcl

    // Control: the same claimed write with the facts the capture really observed is a legal readback failure and keeps its
    // diagnostic, so the cases below differ only in the fact under test.
    const legal = outcome(rejectedWrite({}))
    expect(legal.code).toBe('unreadable')
    expect(legal.message).toContain(MARKER)

    // A claimed write with no pre-write identity cannot be corroborated.
    const noIdentity = outcome(rejectedWrite({ observedIdentity: null, observedAcl: null }))
    expect(noIdentity.code).toBe('unreadable')
    expect(noIdentity.message).not.toContain(MARKER)

    // A claimed write whose pre-write ACL carries a deny for this account could not have been narrowed.
    const denied = outcome(rejectedWrite({ observedAcl: { ...qualified,
      aces: [{ sid: currentSid(), type: 'deny', rights: 'Read', inherited: false }, ...qualified.aces] } }))
    expect(denied.code).toBe('unreadable')
    expect(denied.message).not.toContain(MARKER)

    // A claimed write whose pre-write owner is not this account could not have been written either.
    const foreignOwner = outcome(rejectedWrite({ observedAcl: { ...qualified, owner: 'S-1-5-32-544' } }))
    expect(foreignOwner.code).toBe('unreadable')
    expect(foreignOwner.message).not.toContain(MARKER)

    // A row that reports the protect step failing may not also claim that write was confirmed: the two statements cannot
    // both be true, so the table is broken rather than a protection failure with a valid diagnosis.
    const protectsFailed = outcome(rejectedWrite({
      error: { step: 'protect', code: 'failed', detail: MARKER } }), 4)
    expect(protectsFailed.code).toBe('unreadable')
    expect(protectsFailed.message).not.toContain(MARKER)
    // Control for that pair: the same protect failure with no claimed write is a legal refusal and keeps its diagnostic.
    const protectOnly = outcome(rejectedWrite({ protectionApplied: false,
      error: { step: 'protect', code: 'failed', detail: MARKER } }), 4)
    expect(protectOnly.code).toBe('failed')
    expect(protectOnly.message).toContain(MARKER)
  })

  /**
   * A real pre capture of this test's own root, plus the builders the two trust cases below vary one fact of. Building from
   * the capture keeps every identity and ACL the bridge itself reported; only the fact under test is replaced.
   */
  const claimedReport = () => {
    mkdirSync(state())
    mkdirSync(join(state(), 'runtime.lock'))
    for (const name of ['orchestrator.sqlite', 'orchestrator.sqlite-wal', 'orchestrator.sqlite-shm']) writeFileSync(join(state(), name), 'x')
    const captured = bridge('state-pre', state())
    expect(captured.status).toBe(0)
    const MARKER = 'MARKER-UNTRUSTED-REPORT'
    /** The capture's root as a confirmed write that stopped at `step`, with every later entry never reached. */
    const claimedWrite = (step: string, code: string): string => {
      const answer = JSON.parse(captured.stdout) as Record<string, any>
      answer.ok = false
      const root = answer.entries[0]
      root.status = 'rejected'
      root.protectionApplied = true
      root.firstReadbackAcl = null
      root.readbackAcl = null
      root.error = { step, code, detail: MARKER }
      for (const later of answer.entries.slice(1)) { later.status = 'not-applied'; later.error = null }
      return JSON.stringify(answer)
    }
    /**
     * The same text with the root's `error` object written before its other fields. Field order is not part of the contract,
     * so it may not decide whether the marker reaches the caller; it also puts the marker inside the window a fallback
     * would repeat, which is what makes the assertion below discriminating.
     */
    const errorFirst = (text: string): string => {
      const answer = JSON.parse(text) as Record<string, any>
      const { error, ...facts } = answer.entries[0]
      answer.entries[0] = { error, ...facts }
      return JSON.stringify(answer)
    }
    /** A table with one entry too few, its marker early, so the whole-table fallback is the path under test. */
    const shortTable = (text: string): string => {
      const answer = JSON.parse(text) as Record<string, any>
      answer.entries.pop()
      const { error, ...facts } = answer.entries[0]
      answer.entries[0] = { error, ...facts }
      return JSON.stringify({ entries: answer.entries, ...answer })
    }
    const ended = (status: number, stdout: string, stderr = '') => (args: readonly string[]): string => {
      void args
      throw Object.assign(new Error(`exit ${status}`), { status, stdout, stderr })
    }
    const outcomeOf = (body: string, status: number, stderr = ''): { code: string; message: string } => {
      try { prepareStateDirectory(state(), ended(status, body, stderr)); return { code: 'accepted', message: '' } } catch (error) {
        return { code: error instanceof StateProtectionError ? error.code : `other:${error?.constructor?.name}`,
          message: String((error as Error)?.message ?? '') }
      }
    }
    return { captured, MARKER, claimedWrite, errorFirst, shortTable, outcomeOf }
  }

  it('does not require a direct Allow in the pre-write ACL when both readbacks qualify', () => {
    const report = claimedReport()
    const answer = JSON.parse(report.captured.stdout) as Record<string, any>
    const root = answer.entries[0]
    expect(root.protectionApplied).toBe(true)
    const withoutOwn = (aces: { sid: string }[]) => aces.filter(ace => ace.sid !== answer.sid)
    root.observedAcl.aces = withoutOwn(root.observedAcl.aces)
    expect(report.outcomeOf(JSON.stringify(answer), 0).code).toBe('accepted')

    // The same missing grant is a failure in either finished readback, not in the initial observation.
    for (const sample of ['firstReadbackAcl', 'readbackAcl']) {
      const bad = structuredClone(answer)
      const acl = bad.entries[0][sample]
      acl.aces = withoutOwn(acl.aces)
      expect(report.outcomeOf(JSON.stringify(bad), 0).code, sample).toBe('unreadable')
    }
  })

  it('preserves a readback refusal without a direct Allow in the pre-write ACL', () => {
    const report = claimedReport()
    const captured = JSON.parse(report.captured.stdout) as Record<string, any>
    const answer = JSON.parse(report.claimedWrite('readback', 'unprotected')) as Record<string, any>
    const root = answer.entries[0]
    const withoutOwn = (aces: { sid: string }[]) => aces.filter(ace => ace.sid !== answer.sid)
    root.observedAcl.aces = withoutOwn(root.observedAcl.aces)
    root.firstReadbackAcl = captured.entries[0].firstReadbackAcl
    root.firstReadbackAcl.aces = withoutOwn(root.firstReadbackAcl.aces)
    root.readbackAcl = captured.entries[0].readbackAcl
    const refusal = report.outcomeOf(JSON.stringify(answer), 5)
    expect(refusal.code).toBe('unprotected')
    expect(refusal.message).toContain(report.MARKER)
  })

  it('trusts a refusal report only when its own facts support it', () => {
    // T1: `protectionApplied` says the DACL write was confirmed, so the only refusal that can follow that write is its
    // readback. A row that claims the write and reports a *pre-write* step failing contradicts itself; the whole table is
    // unreadable and the row's detail is not the caller's to see.
    //
    // The rows are built from a real capture of this directory, so the identities and ACLs are the ones the bridge itself
    // reported; only the contradicting fact is replaced.
    const report = claimedReport()
    // Controls: a genuine readback failure after the confirmed write keeps its own detail, and a clean success is accepted.
    const readbackFailure = report.outcomeOf(report.claimedWrite('readback', 'unreadable'), 5)
    expect(readbackFailure.code).toBe('unreadable')
    expect(readbackFailure.message).toContain(report.MARKER)
    expect(report.outcomeOf(report.captured.stdout, 0).code).toBe('accepted')
    // A claimed write cannot be refused by any step the write already had to pass.
    for (const step of ['identity', 'shape', 'acl', 'owner', 'reobserve']) {
      const refused = report.outcomeOf(report.claimedWrite(step, 'failed'), 4)
      expect(refused.code, `${step} may not follow a confirmed write`).toBe('unreadable')
      expect(refused.message).not.toContain(report.MARKER)
    }
  })

  it('never repeats text from a table it refused to read', () => {
    // T2: nothing a table the caller refused to read may carry is repeated — no stdout prefix, no entry text, no stderr
    // fragment, no marker. Field order may not decide whether text is repeated.
    const report = claimedReport()
    const protectContradiction = report.outcomeOf(report.claimedWrite('protect', 'failed'), 4)
    expect(protectContradiction.code).toBe('unreadable')
    expect(protectContradiction.message).not.toContain(report.MARKER)
    const reordered = report.outcomeOf(report.errorFirst(report.claimedWrite('protect', 'failed')), 4)
    expect(reordered.code).toBe('unreadable')
    expect(reordered.message).not.toContain(report.MARKER)
    const wrongCount = report.outcomeOf(report.shortTable(report.claimedWrite('protect', 'failed')), 4)
    expect(wrongCount.code).toBe('unreadable')
    expect(wrongCount.message).not.toContain(report.MARKER)
    // An answer with text on stderr has no table the caller may read, and that text is not repeated either.
    const strayStderr = report.outcomeOf(report.captured.stdout, 0, report.MARKER)
    expect(strayStderr.code).toBe('unreadable')
    expect(strayStderr.message).not.toContain(report.MARKER)
  })
})
