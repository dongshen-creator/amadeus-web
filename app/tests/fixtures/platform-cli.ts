/**
 * Real Windows programs for the Group 3 tests, built from the fixed C# sources with the in-box .NET Framework compiler.
 *
 * The tests observe Windows itself: `windows-argv.cs` reports the argv array a process actually received, answers from
 * a fixed table, holds a file the way a running image does, and stays alive until it is terminated. The bridge is
 * compiled from its own source as well, so a test can copy it under a shim name without depending on `pnpm build`.
 *
 * Nothing is downloaded or installed, and no shell is involved: `csc.exe` is passed a fixed argument array. A build is
 * published for the machine (see below), because every spec file that imports this module would otherwise pay for it.
 *
 * A published artifact is proved by a completion record written by the build that produced it, not by the file's shape
 * alone: the record names the fixed source and compiler identity, the artifact's exact byte length and its digest, and a
 * reader accepts the artifact only when all of them still agree. A file that merely looks like a PE — a copied image, a
 * truncated one, a fake header — is not a publication of this source, so it is rebuilt rather than handed to a test.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const WINDOWS = process.platform === 'win32'

/** The in-box compiler, which needs no SDK, no package restore and no network. */
const COMPILER = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

/** The repository root, from this file's own location (`tests/fixtures`). */
const ROOT = join(import.meta.dirname, '..', '..')

/**
 * One published build per source for the whole machine, not one per test process: vitest runs each spec file in its own
 * process, so an in-process cache alone would start `csc.exe` once per file and starve the tests that share the CPU. The
 * key is the source bytes and the compiler's path and its own identity, so an edited source, another compiler build or
 * another host publishes its own copy instead of sharing one.
 */
const cacheDirectory = join(tmpdir(), 'dsh-platform-cli-cache')
/** In-process reuse of an already verified publication: the path is checked again on each use, never assumed. */
const cache = new Map<string, string>()
/** A published image smaller than this cannot be a PE image this compiler wrote. */
const MIN_IMAGE_BYTES = 1024
/** The largest section count a PE this compiler writes could have; a larger value is a malformed header, not a layout. */
const MAX_SECTIONS = 96
/**
 * How long a waiter waits for another process's build before it gives up. It is a bound on this process's patience
 * only: a waiter that reaches it fails, and never removes a lock whose owner it cannot prove finished. A test may set
 * `DSH_TEST_BUILD_WAIT_MS` to a short value; production keeps the default, and no other behaviour depends on the number.
 */
const WAIT_LIMIT_MS = (() => {
  const configured = Number(process.env.DSH_TEST_BUILD_WAIT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 120_000
})()
/** How often a waiter looks again; short enough that a released lock is taken over promptly, long enough to idle. */
const POLL_MS = Math.max(10, Math.min(100, Math.floor(WAIT_LIMIT_MS / 20)))

/** Blocks this thread for `ms`, so a process waiting on another's build spends no CPU polling. */
const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * What the lock records about the process building: the pid to judge, when it registered, and a token only that build
 * holds. The token is what makes a release its own: a process that finds a lock later cannot claim to have written it.
 */
interface LockRecord { pid: number; started: number; token: string }

/** The one record a lock names its owner in; its content carries the generation token the lock was registered under. */
const OWNER_RECORD = 'owner.json'
/**
 * One build generation's registration marker: `generation.<24 hex token>.json`. The token is random per registration and
 * never reused, so this *name* — not the reused lock path — identifies the generation. Taking over a dead owner means
 * unlinking exactly the marker of the generation that was judged: if another build won the same path in between, its
 * marker has another name, the unlink finds nothing, and the late waiter removes nothing of the new owner's.
 */
const generationMarker = (token: string): string => `generation.${token}.json`
const MARKER_TOKEN = /^generation\.([0-9a-f]{24})\.json$/

/** The record as one lock directory writes it, or undefined when it is anything else. */
function recordOf(text: string): LockRecord | undefined {
  try {
    const value = JSON.parse(text) as Partial<LockRecord>
    if (typeof value.pid !== 'number' || !Number.isInteger(value.pid) || value.pid <= 0) return undefined
    if (typeof value.started !== 'number' || typeof value.token !== 'string' || value.token.length === 0) return undefined
    return { pid: value.pid, started: value.started, token: value.token }
  } catch { return undefined }
}

/**
 * The registration a lock directory holds: its record and the marker name of that same generation. No record (a builder
 * between its two steps), an unreadable record, a token with no marker, or more than one marker are all "cannot judge":
 * the caller waits instead of taking anything over.
 */
function lockRecord(lock: string): { record: LockRecord; marker: string } | undefined {
  const record = recordOf((() => { try { return readFileSync(join(lock, OWNER_RECORD), 'utf8') } catch { return '' } })())
  if (record === undefined) return undefined
  const marker = generationMarker(record.token)
  if (!MARKER_TOKEN.test(marker)) return undefined
  try { if (!statSync(join(lock, marker)).isFile()) return undefined } catch { return undefined }
  return { record, marker }
}


/**
 * Whether the process that registered a lock can still be building, answered by the OS and never by the record's age.
 * `true` is a live pid; `false` is one the OS says does not exist; `undefined` is a pid this process cannot judge (it
 * exists but belongs to someone else, or the query failed), which is treated exactly like a live owner. Age is not
 * evidence of exit: a long compile is still a compile, and deleting its lock would let two processes write one name.
 */
function alive(pid: number): boolean | undefined {
  try { process.kill(pid, 0); return true } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    // EPERM means the process exists but this one may not signal it: alive, and not a reason to take the lock.
    if (code === 'EPERM') return true
    return undefined
  }
}

/** One published artifact: what was built, from which fixed inputs, and the exact bytes that were published. */
interface Publication { format: 1; key: string; source: string; compiler: string; bytes: number; digest: string }

/** Where one artifact's completion record lives: beside it, under a name of this protocol's own. */
const publicationFile = (out: string): string => join(dirname(out), `${basename(out)}.published.json`)

/** The completion record as this protocol writes it, or undefined when it is anything else. */
function publicationOf(out: string): Publication | undefined {
  try {
    const value = JSON.parse(readFileSync(publicationFile(out), 'utf8')) as Partial<Publication>
    if (value.format !== 1) return undefined
    if (typeof value.key !== 'string' || typeof value.source !== 'string' || typeof value.compiler !== 'string') return undefined
    if (typeof value.bytes !== 'number' || !Number.isInteger(value.bytes) || value.bytes <= 0) return undefined
    if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)) return undefined
    return { format: 1, key: value.key, source: value.source, compiler: value.compiler, bytes: value.bytes, digest: value.digest }
  } catch { return undefined }
}

/**
 * Explains why these bytes are not a complete PE image, or undefined when they are: the DOS marker, the PE signature
 * where the DOS header names it, a plausible section table, and every section's raw bytes inside the file. The last
 * check is what a header-only check cannot do: an image truncated in the middle of its code still carries a valid `MZ`
 * and `PE\0\0`, and would fail at run time instead of here.
 */
function peProblem(bytes: Buffer): string | undefined {
  if (bytes.length < MIN_IMAGE_BYTES) return `it is ${bytes.length} bytes, smaller than any image this compiler writes`
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) return 'it does not start with the DOS marker'
  if (bytes.length < 64) return 'it is too short to hold a DOS header'
  const at = bytes.readUInt32LE(0x3c)
  if (at < 64 || at + 24 > bytes.length) return `its DOS header names a PE offset (${at}) outside the file`
  if (bytes.subarray(at, at + 4).toString('latin1') !== 'PE\u0000\u0000') return `it has no PE signature at the offset its DOS header names (${at})`
  const sections = bytes.readUInt16LE(at + 6)
  const optional = bytes.readUInt16LE(at + 20)
  if (sections === 0 || sections > MAX_SECTIONS) return `its COFF header names ${sections} sections`
  const table = at + 24 + optional
  if (table + sections * 40 > bytes.length) return 'its section table does not fit inside the file'
  for (let index = 0; index < sections; index++) {
    const entry = table + index * 40
    const rawSize = bytes.readUInt32LE(entry + 16)
    const rawAt = bytes.readUInt32LE(entry + 20)
    if (rawSize === 0) continue
    if (rawAt + rawSize > bytes.length) return `section ${index} extends to ${rawAt + rawSize} bytes, past the file's ${bytes.length}`
  }
  return undefined
}

/**
 * True when `out` is the artifact this exact source and compiler published: a completion record for this key whose
 * source digest, compiler identity, byte length and digest still match, and a file that is a complete PE image.
 * Anything else — a missing record, a record for another build, a truncated file, a copied image, a fake header — is not
 * this publication, and is rebuilt rather than trusted.
 */
function published(out: string, key: string, source: string): boolean {
  const record = publicationOf(out)
  if (record === undefined || record.key !== key) return false
  if (record.source !== sourceDigest(source) || record.compiler !== COMPILER) return false
  let bytes: Buffer
  try { bytes = readFileSync(out) } catch { return false }
  if (bytes.length !== record.bytes) return false
  if (createHash('sha256').update(bytes).digest('hex') !== record.digest) return false
  return peProblem(bytes) === undefined
}

/** The digest of a source file, which is what the completion record carries as its fixed input. */
const sourceDigest = (source: string): string => createHash('sha256').update(readFileSync(source)).digest('hex')

/** The key one source and one compiler publish under. */
const publishKey = (source: string): string =>
  createHash('sha256').update(readFileSync(source)).update(COMPILER).update(String(statSync(COMPILER).size)).digest('hex').slice(0, 16)

/**
 * Builds one source into `out` under a lock only one process may hold. The lock is a directory created exclusively, and
 * its owner registers a record whose *name* carries a random token: `owner.json.<pid>.<token>.json`. That name is the
 * generation identity, not the directory path. A waiter that judged the record dead takes over by unlinking exactly that
 * record, which succeeds only while this generation is still the one in the directory; if another process re-created the
 * same lock path in the meantime, its record has a different name, so the late waiter's unlink finds nothing, removes
 * nothing of the new owner's, and goes back to waiting. The now-empty directory is removed by `rmdir`, which refuses to
 * remove a directory that still holds anything, and the next exclusive create decides who builds.
 *
 * An owner this process cannot judge — no record, several records, an unreadable record, a name that disagrees with the
 * record it holds, a pid it may not signal — is never taken over; the waiter waits until its own bound and then fails,
 * leaving the lock as it found it. Age is never evidence of exit: a long compile is still a compile.
 *
 * The artifact is compiled to a private temporary, verified as a complete PE image, and renamed into place; the
 * completion record is written the same way after it. A compiler that fails leaves neither, and a process killed between
 * the two renames leaves an artifact whose record does not match, which the next build replaces.
 */
function build(source: string, out: string, key: string): void {
  const lock = `${out}.lock`
  const token = randomBytes(12).toString('hex')
  const marker = generationMarker(token)
  const deadline = Date.now() + WAIT_LIMIT_MS
  let building = false
  while (!building) {
    if (published(out, key, source)) return
    try {
      mkdirSync(lock)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const held = lockRecord(lock)
      // Only a pid the OS says does not exist is grounds for a takeover; every other answer, including "no record yet"
      // and "cannot judge", leaves the lock alone. The takeover is bound to the marker of the generation that was judged.
      if (held !== undefined && alive(held.record.pid) === false && claim(lock, held.marker)) continue
      if (Date.now() >= deadline) {
        throw new Error(`${out} was not published within ${WAIT_LIMIT_MS}ms; ${lock} is still held by ${held === undefined ? 'a build that has not registered' : `pid ${held.record.pid}`}`)
      }
      sleep(POLL_MS)
      continue
    }
    // Registration is as small as it can be, but it is still two steps: a waiter that reads the directory before this
    // line has run sees no record, and its rule is to wait rather than to assume the lock is abandoned. Both names are
    // created exclusively, so a name another process planted is refused rather than written through; the record goes
    // last, so a directory with a record always also holds the marker that identifies its generation.
    let markerWritten = false
    try {
      writeFileSync(join(lock, marker), token, { encoding: 'utf8', flag: 'wx' })
      markerWritten = true
      writeFileSync(join(lock, OWNER_RECORD), JSON.stringify({ pid: process.pid, started: Date.now(), token } satisfies LockRecord),
        { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      // This build removes only the names it itself created; a name another process occupied stays, and the directory is
      // removed only if this build left it empty.
      if (markerWritten) rmSync(join(lock, marker), { force: true })
      try { rmdirSync(lock) } catch { /* A directory that still holds an entry is not this build's to remove. */ }
      throw error
    }
    building = true
  }
  const temporary = join(dirname(out), `.${basename(out)}.${process.pid}.${token}.tmp`)
  try {
    // A test counts compiler runs through this line; without the variable the build is exactly the one compiler call.
    const log = process.env.DSH_TEST_CSC_LOG
    if (log !== undefined) writeFileSync(log, `${process.pid}\n`, { flag: 'a' })
    execFileSync(COMPILER, ['-nologo', '-target:exe', '-optimize+', '-warnaserror+', `-out:${temporary}`, source], { stdio: 'pipe' })
    const bytes = readFileSync(temporary)
    const problem = peProblem(bytes)
    // Only a verified complete image is renamed to the published name: a compiler that wrote a partial file leaves
    // nothing a later process could consume, because the temporary is removed instead.
    if (problem !== undefined) throw new Error(`the compiler did not write a complete PE image at ${temporary}: ${problem}`)
    renameSync(temporary, out)
    const publication: Publication = { format: 1, key, source: sourceDigest(source), compiler: COMPILER, bytes: bytes.length,
      digest: createHash('sha256').update(bytes).digest('hex') }
    const recordTemporary = `${publicationFile(out)}.${process.pid}.${token}.tmp`
    writeFileSync(recordTemporary, JSON.stringify(publication), 'utf8')
    renameSync(recordTemporary, publicationFile(out))
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  } finally { release(lock, token) }
}

/**
 * Takes over one judged generation: the generation marker's own name is its identity, so removing that exact name
 * succeeds only while the generation that was judged is still the one in the lock directory. A record another process
 * registered under the same path has a different token and marker, so a late waiter cannot remove a live owner's
 * registration; its unlink finds nothing and it goes back to waiting. The record and the directory are then removed with
 * `rmdir`, which refuses a directory that still holds anything: an entry this protocol did not create is never deleted,
 * and the takeover reports failure.
 */
function claim(lock: string, judgedMarker: string): boolean {
  try { unlinkSync(join(lock, judgedMarker)) } catch { return false }
  // The record belongs to the generation whose marker was just removed; if another writer has since registered here,
  // this start must not touch it, so the record is only removed when it still names the same generation.
  const markerToken = MARKER_TOKEN.exec(judgedMarker)?.[1]
  const record = recordOf((() => { try { return readFileSync(join(lock, OWNER_RECORD), 'utf8') } catch { return '' } })())
  if (record === undefined || record.token !== markerToken) return false
  try { unlinkSync(join(lock, OWNER_RECORD)) } catch { return false }
  try { rmdirSync(lock) } catch { return false }
  return true
}

/**
 * Removes only the generation this process registered: the record's token is this build's own, so a registration another
 * build wrote is not this build's to delete. `rmdir` keeps the removal to a directory this build left empty.
 */
function release(lock: string, token: string): void {
  const held = lockRecord(lock)
  if (held === undefined || held.record.token !== token || held.record.pid !== process.pid) return
  try {
    unlinkSync(join(lock, held.marker))
    unlinkSync(join(lock, OWNER_RECORD))
    rmdirSync(lock)
  } catch { /* The directory or its record is not one this build may remove. */ }
}

/** Compiles one fixed C# source into a cached `name`, once per source for the machine, and returns the built path. */
function compile(source: string, name: string): string {
  if (!WINDOWS) throw new Error('the Group 3 fixtures are Windows PE programs; this platform cannot build or run them')
  if (!existsSync(COMPILER)) throw new Error(`the in-box .NET Framework compiler is missing at ${COMPILER}`)
  const key = publishKey(source)
  const directory = join(cacheDirectory, key)
  const out = join(directory, name)
  // The in-process entry is a hint, not an answer: the same check runs again, so a file removed or replaced under this
  // process is rebuilt instead of being handed to a test as a valid program.
  const cached = cache.get(name)
  if (cached !== undefined && published(cached, key, source)) return cached
  mkdirSync(directory, { recursive: true })
  if (!published(out, key, source)) build(source, out, key)
  if (!published(out, key, source)) throw new Error(`${out} is not a published image for this source after its build`)
  cache.set(name, out)
  return out
}

/** The argv-echo and bot-event program, built from `tests/fixtures/windows-argv.cs`. */
export const argvFixture = (): string => compile(join(ROOT, 'tests', 'fixtures', 'windows-argv.cs'), 'windows-argv.exe')

/** The bridge, built from `scripts/windows/superagent-bridge.cs`; a copy under another name is a worker shim. */
export const bridgeFixture = (): string => compile(join(ROOT, 'scripts', 'windows', 'superagent-bridge.cs'), 'superagent-bridge.exe')

/** Places a fresh copy of a built program at `path`, so a test can name it `gh.exe`, `lark-bot-ready.exe` or a shim. */
export function place(source: string, path: string): string {
  mkdirSync(join(path, '..'), { recursive: true })
  copyFileSync(source, path)
  return path
}

/** The argv-echo program under a caller-chosen name, which is how the Feishu consumer's mode is selected. */
export const argvAs = (path: string): string => place(argvFixture(), path)

/** The bridge under a caller-chosen name: `gh.exe` and `lark-cli.exe` are shims, `superagent-bridge.exe` is the helper. */
export const bridgeAs = (path: string): string => place(bridgeFixture(), path)

/** A scripted answer table for the argv-echo program: `[stdout, stderr, exitCode]` per exact argv. */
export function responses(table: Record<string, readonly [string, string, string]>): string {
  return JSON.stringify(table)
}

/** One key of the answer table: the whole argv, joined the way the fixture looks it up. */
export const answerKey = (...argv: string[]): string => argv.join('\u0001')

export interface Report { argv0: string; argv: string[]; env: Record<string, string | null> }

/** Runs a program and parses the argv-echo answer it prints. */
export function report(exe: string, argv: string[], env: Record<string, string | undefined> = {}): Report {
  const text = execFileSync(exe, argv, { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  return JSON.parse(text) as Report
}

/**
 * The publication protocol itself, for the tests that drive it: the cache root this module uses, the key one source and
 * compiler publish under, the completion record's path, and the one check a reader makes. Exported so a test can seed a
 * bad cache in an isolated TEMP and observe the real build path rather than a reimplementation of it.
 */
export const publicationProtocol = {
  cacheDirectory,
  publishKey,
  publicationFile,
  published,
  peProblem,
  WAIT_LIMIT_MS,
} as const

/**
 * The build itself, for the one test that needs a source this module does not ship: the same `build` the two fixed
 * sources go through, with the same fixed compiler argument array, the same lock protocol and the same publication
 * check. Only the source and the output name are the caller's — nothing here starts an arbitrary command, and there is
 * no second copy of the build — so a failure it reports is the real compiler's failure and its cleanup is the real one.
 */
export const buildProtocol = { build, COMPILER } as const
