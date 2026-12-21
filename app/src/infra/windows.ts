/**
 * The Windows side of state protection: file identity, the real ACL of this plugin's own state directory, and the
 * protected DACL that keeps every entry in it to the current account and SYSTEM.
 *
 * The operations live in `lib/windows/superagent-bridge.exe`, built from `scripts/windows/superagent-bridge.cs` by
 * `pnpm build`. Node cannot read a DACL or tell a junction from a directory by itself, and a symbolic link needs a
 * privilege this account may not hold, so the bridge speaks for the OS. Nothing here treats the bridge's report as
 * proof of its own write: `protect` writes, a separate `acl` call reads back, and callers compare the boundary.
 *
 * A reparse point is never followed: the state root, the database and every shim path must be plain entries, so an
 * alias cannot redirect writes outside the boundary. This is not a same-account sandbox; another process of this
 * account, and an administrator, can still reach these files.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { packagePath } from './paths.ts'

/** The local system account, the one principal besides the operator's own SID allowed in the state boundary. */
export const SYSTEM_SID = 'S-1-5-18'
/** The runtime lock proper-lockfile holds inside the protected state directory, next to what it guards. */
export const runtimeLockPath = (stateDir: string): string => join(stateDir, 'runtime.lock')
/** Where the runtime's SQLite database and its WAL sidecars live. */
export const databasePath = (stateDir: string): string => join(stateDir, 'orchestrator.sqlite')

export interface AclAce { sid: string; type: 'allow' | 'deny'; rights: string; inherited: boolean }
/** The owner, whether the DACL is protected from the parent, and every allow or deny rule on an entry. */
export interface Acl { owner: string; protected: boolean; directory: boolean; aces: AclAce[] }
/** What the OS reports about one path without following a reparse point; `exists: false` for a missing path. */
export interface FileIdentity { exists: boolean; directory?: boolean; reparse?: boolean; attributes?: number; nlink?: number; volume?: number; index?: string }
/** Runs the bridge with a fixed argument list and returns its one-line JSON answer; injected by tests that need a refusal. */
export type Bridge = (args: readonly string[]) => string
export type ProtectionCode = 'unavailable' | 'missing' | 'reparse' | 'foreign-owner' | 'foreign-access' | 'unprotected' | 'unreadable' | 'failed'

/**
 * A refusal to open or protect the state directory, carrying the machine-readable reason: the bridge is unavailable,
 * the entry is missing or a reparse point, another principal owns it or keeps access, the ACL cannot be read or written,
 * or the write did not read back as the boundary. Callers refuse to start rather than proceed outside the boundary.
 */
export class StateProtectionError extends Error {
  constructor(readonly code: ProtectionCode, message: string) { super(message); this.name = 'StateProtectionError' }
}

/** The built bridge, which `pnpm build` produces for Windows only. */
export const bridgeFile = (): string => packagePath('lib', 'windows', 'superagent-bridge.exe')
export const bridgeAvailable = (): boolean => process.platform === 'win32' && existsSync(bridgeFile())
/**
 * Runs the bridge and hands back its one-line answer, but only after observing the whole process: its launch error, its
 * exit status or terminating signal, both streams, and the bounded buffer that caps them. The caller judges that evidence;
 * this seam never reduces a run to "the stdout I managed to read", because a refusal, a truncation and a killed process all
 * look the same from stdout alone. A failing run is thrown with those fields attached, which is the shape `stateBatch`
 * classifies; the older injected `Bridge` seam is unchanged and returns the same text.
 */
const runBridge: Bridge = args => {
  const started = spawnSync(bridgeFile(), [...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'pipe'] })
  const observed = { status: started.status, signal: started.signal, stdout: started.stdout ?? '', stderr: started.stderr ?? '' }
  if (started.error) throw Object.assign(started.error, observed)
  // `maxBuffer` overflow arrives as an error with the truncated output already read; it is a failed run, not an answer.
  if (typeof started.status !== 'number') throw Object.assign(new Error('the Windows bridge did not report an exit status'), observed)
  if (started.status !== 0) throw Object.assign(new Error(`the Windows bridge exited ${started.status}`), observed)
  return observed.stdout
}

/** Parses the bridge's one-line JSON answer, refusing anything else instead of guessing at it. */
function answer<T>(text: string, operation: string): T {
  try { return JSON.parse(text) as T } catch { throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer is not JSON: ${text.trim().slice(0, 200)}`) }
}
/**
 * The one structured diagnostic a bridge may write as its single stderr line: `{ error, detail }`, both non-empty strings.
 * It is parsed as JSON rather than matched with a regular expression, because the contract names a shape and a regex can
 * be satisfied by text that is not that shape. `undefined` means the line is not a diagnostic at all.
 */
function diagnostic(text: string): { error: string; detail: string } | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(text.trim()) } catch { return undefined }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const { error, detail } = parsed as { error?: unknown; detail?: unknown }
  if (typeof error !== 'string' || error.length === 0) return undefined
  if (typeof detail !== 'string' || detail.length === 0) return undefined
  return { error, detail }
}
/**
 * Turns a bridge refusal into the typed error the caller reasons about; the bridge reports its own code on stderr. This is
 * the older single actions' path and keeps its original reading of that line, so `identify`/`acl`/`protect`/`inspect`
 * answer exactly as before. The batch path below parses `{error,detail}` strictly instead.
 */
function refused(error: unknown, operation: string): never {
  const stderr = (error as { stderr?: unknown }).stderr
  const text = typeof stderr === 'string' ? stderr : stderr instanceof Buffer ? stderr.toString('utf8') : ''
  const code = /"error":"([^"]+)"/.exec(text)?.[1]
  const detail = /"detail":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]?.replace(/\\(.)/g, '$1')
  const known: Record<string, ProtectionCode> = { missing: 'missing', reparse: 'reparse', 'foreign-owner': 'foreign-owner', 'verify-failed': 'failed',
    'open-failed': 'failed', 'identity-failed': 'failed' }
  throw new StateProtectionError(known[code ?? ''] ?? 'failed', `the Windows bridge could not ${operation}${detail ? `: ${detail}` : ''}`)
}
/**
 * The batch path's refusal from an already-parsed `{error,detail}` line. Same typed mapping as the single actions, so a
 * batch and an old action report the same code for the same bridge reason.
 */
function refusedBatch(reason: { error: string; detail: string }, operation: string): never {
  const known: Record<string, ProtectionCode> = { missing: 'missing', reparse: 'reparse', 'foreign-owner': 'foreign-owner', 'verify-failed': 'failed',
    'open-failed': 'failed', 'identity-failed': 'failed' }
  throw new StateProtectionError(known[reason.error] ?? 'failed', `the Windows bridge could not ${operation}: ${reason.detail}`)
}
/** Runs one fixed bridge operation, mapping a spawn or refusal failure to a typed error. */
function request<T>(args: readonly string[], operation: string, run: Bridge): T {
  if (process.platform !== 'win32') throw new StateProtectionError('unavailable', 'the Windows bridge only runs on Windows')
  if (run === runBridge && !bridgeAvailable()) throw new StateProtectionError('unavailable', `the Windows bridge is not built at ${bridgeFile()}; run pnpm build`)
  try { return answer<T>(run(args), operation) } catch (error) { if (error instanceof StateProtectionError) throw error; return refused(error, operation) }
}

let cachedSid: string | undefined
/** The SID of the account running this process, as Windows reports it. */
export function currentSid(run: Bridge = runBridge): string {
  if (run === runBridge && cachedSid !== undefined) return cachedSid
  const answer = request<{ sid: string }>(['sid'], 'read the current account SID', run).sid
  if (run === runBridge) cachedSid = answer
  return answer
}
/**
 * The SID this batch reported, once the whole answer has been accepted. A batch already carries the SID it judged by, so
 * the first batch this process accepts also answers "who am I" — one process start instead of two. It is adopted only
 * here, after every other field of that answer passed, so an incomplete or self-contradictory table can never change the
 * value the rest of this module compares against. A later batch must name the same account.
 */
function adoptBatchSid(reported: string): void {
  if (cachedSid === undefined) cachedSid = reported
}
/** True when this batch's SID is a SID and, once one is known, names that same account. */
function sidMatches(reported: unknown): reported is string {
  if (typeof reported !== 'string' || !/^S-1-5-/i.test(reported)) return false
  return cachedSid === undefined || cachedSid.toLowerCase() === reported.toLowerCase()
}
/** File identity of `path`, read through a handle opened on the entry itself, so a junction reports itself and not its target. */
export function fileIdentity(path: string, run: Bridge = runBridge): FileIdentity {
  return request<FileIdentity>(['identify', path], `identify ${path}`, run)
}
/** The real owner, protection flag and access rules of `path`; the bridge refuses to follow a reparse point. */
export function readAcl(path: string, run: Bridge = runBridge): Acl {
  return request<Acl>(['acl', path], `read the ACL of ${path}`, run)
}
/** Replaces the DACL of an entry this account owns with one that allows only the current SID and SYSTEM, then reads it back. */
export function protectEntry(path: string, run: Bridge = runBridge): Acl {
  return request<Acl>(['protect', path], `protect ${path}`, run)
}

/** What one `inspect` entry holds: the identity of a path and, when it exists, its ACL or why that could not be read. */
export interface InspectedEntry { readonly path: string; readonly identity: FileIdentity; readonly acl?: Acl; readonly aclError?: string }
/**
 * Reads the identity and ACL of every named path in one bridge process, so a start costs one call rather than one per
 * entry. A path that does not exist carries only its identity; one the OS refuses to open carries `aclError`, which
 * this returns rather than hides so the caller can refuse that entry. The answer is only usable when it names exactly
 * the paths asked for, in that order: a bridge that answers for another set is refused rather than matched up by guesswork.
 */
export function inspectEntries(paths: readonly string[], run: Bridge = runBridge): readonly InspectedEntry[] {
  const answer = request<{ entries: InspectedEntry[] }>(['inspect', ...paths], `inspect ${paths.join(', ')}`, run)
  const mismatch = answer.entries.length !== paths.length
    || answer.entries.some((entry, index) => !sameEntryPath(entry.path, paths[index]!))
  if (mismatch) throw new StateProtectionError('unreadable', `the Windows bridge answered for ${answer.entries.length} of ${paths.length} paths, or not in the order they were asked`)
  return answer.entries
}

/** True when an answer names the requested path; Windows paths compare without regard to case and either separator. */
function sameEntryPath(answer: string, requested: string): boolean {
  const shape = (path: string): string => path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  return shape(answer) === shape(requested)
}

/**
 * True when the OS reports `path` as a regular single-link file. `lstat` reports the link count on every platform, and on
 * Windows the entry's attributes rule out a reparse point that `lstat` might report as a regular file; no bridge call is
 * needed, so callers that judge a directory of shims stay cheap. An unreadable entry answers false, which refuses it.
 */
export function plainFile(path: string): boolean {
  const entry = lstatOrUndefined(path)
  return entry !== undefined && entry.isFile() && !entry.isSymbolicLink() && entry.nlink === 1
}

/** `lstat` for a path this process may not be able to look at; `undefined` is the caller's reason to refuse, not to accept. */
function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try { return lstatSync(path) } catch { return undefined }
}

/**
 * The shape rule for an existing managed entry: the database, its sidecars, the git configuration and the runtime lock
 * are plain single-link files; `worker-bin` is a real directory. `undefined` means the shape is acceptable.
 */
function shapeProblem(path: string, want: 'file' | 'directory'): string | undefined {
  const entry = lstatOrUndefined(path)
  // An entry that cannot be looked at is not one this process can promise to use safely.
  if (entry === undefined) return 'it cannot be inspected'
  if (entry.isSymbolicLink()) return 'it is a symbolic link or junction'
  if (want === 'directory') return entry.isDirectory() ? undefined : 'it is not a directory'
  if (!entry.isFile()) return 'it is not a regular file'
  return entry.nlink === 1 ? undefined : `it has ${entry.nlink} links`
}

/**
 * Explains why an ACL leaves the boundary, or returns undefined when it holds only the current account and SYSTEM.
 * `requireProtected` applies to the state root: child entries inherit their rules and are not themselves protected.
 */
export function boundaryProblem(acl: Acl, sid: string, requireProtected = false): string | undefined {
  if (acl.owner.toLowerCase() !== sid.toLowerCase()) return `it is owned by ${acl.owner}`
  if (requireProtected && !acl.protected) return 'its DACL still inherits from the parent directory'
  for (const ace of acl.aces) {
    if (ace.type !== 'allow') return `${ace.sid} is denied access`
    if (ace.sid !== sid && ace.sid !== SYSTEM_SID) return `${ace.sid} has access`
  }
  return acl.aces.some(ace => ace.sid === sid) ? undefined : 'the current account has no access rule'
}

/**
 * Brings one existing managed entry inside the boundary, or refuses it: the owner must be this account, the shape must be
 * the one the name calls for, and an ACL that cannot be read is a refusal. An ACL this account owns that is unprotected
 * or carries another principal is narrowed and read back; the caller's `inspect` answer supplied the first read, and the
 * second read is a separate bridge call so a write that did not take is never taken on report.
 */
function adoptEntry(entry: InspectedEntry, sid: string, want: 'file' | 'directory', run: Bridge, requireProtected = false): void {
  const { path } = entry
  const problem = shapeProblem(path, want)
  if (problem) throw new StateProtectionError(want === 'directory' ? 'reparse' : 'reparse', `${path} is not a plain ${want}: ${problem}`)
  // The caller's `inspect` answer is the first read, so this entry costs no extra process; the second read after a
  // protection is a separate call, so a write that did not take is never taken on report.
  const acl = entry.acl ?? unreadable(path, entry.aclError)
  if (acl.owner.toLowerCase() !== sid.toLowerCase()) throw new StateProtectionError('foreign-owner', `${path} is owned by ${acl.owner}, not by the current account ${sid}`)
  if (requireProtected ? boundaryProblem(acl, sid, true) === undefined : boundaryProblem(acl, sid) === undefined) return
  protectEntry(path, run)
  const verified = readAcl(path, run)
  const left = boundaryProblem(verified, sid, requireProtected)
  if (left) throw new StateProtectionError('unprotected', `${path} is outside the state directory's access boundary after protection: ${left}`)
}

/**
 * Judges the database and any sidecar that already exists before SQLite may open the file: an existing `-wal` or `-shm`
 * is taken over the moment the first pragma runs, so a name accepted here is one SQLite writes through. The entries
 * share the database's rule (a plain single-link file inside the boundary); a missing sidecar is normal and is left for
 * SQLite to create, because a fresh store and a cleanly closed database have none. The decision is made on one
 * `inspect` answer, so the shape and ACL read are the ones judged. A widened entry this account owns is narrowed and
 * read back; a foreign owner, an explicit deny or an unreadable ACL is refused instead.
 */
export function adoptExistingSidecars(entries: readonly InspectedEntry[], sid: string, run: Bridge = runBridge): void {
  if (process.platform !== 'win32') return
  for (const entry of entries) {
    // A name that does not exist yet is normal: a fresh store has no database, a cleanly closed one has no sidecars.
    // Absent names are left for their first write and are not claimed as verified.
    if (!entry.identity.exists) continue
    const shape = shapeProblem(entry.path, 'file')
    if (shape) throw new StateProtectionError('reparse', `${entry.path} is not a plain file: ${shape}`)
    const acl = entry.acl ?? unreadable(entry.path, entry.aclError)
    // Ownership and the boundary are judged on this entry's own rules rather than inherited from the database: an
    // existing sidecar can carry explicit rules the parent never had.
    if (acl.owner.toLowerCase() !== sid.toLowerCase()) throw new StateProtectionError('foreign-owner', `${entry.path} is owned by ${acl.owner}, not by the current account ${sid}`)
    const problem = boundaryProblem(acl, sid)
    if (problem === undefined) continue
    // Only a widening is rewritten; an explicit deny is a refusal, because a rewrite would remove it.
    if (acl.aces.some(ace => ace.type !== 'allow')) throw new StateProtectionError('foreign-access', `${entry.path} is denied access: ${problem}`)
    protectEntry(entry.path, run)
    const left = boundaryProblem(readAcl(entry.path, run), sid)
    if (left) throw new StateProtectionError('unprotected', `${entry.path} is outside the state directory's access boundary after protection: ${left}`)
  }
}

/** One entry of a `state-pre`/`state-post` answer, exactly as the bridge reports it. */
export interface StateBatchEntry {
  readonly index: number
  readonly path: string
  readonly status: 'verified' | 'missing-allowed' | 'rejected' | 'not-applied'
  readonly observedIdentity: FileIdentity | null
  readonly observedAcl: Acl | null
  readonly protectionApplied: boolean
  readonly firstReadbackAcl: Acl | null
  readonly readbackAcl: Acl | null
  readonly error: { step: string; code: string; detail: string } | null
}
/** The complete answer one state batch gives: its own SID, one verdict, and every entry it was asked about. */
interface StateBatchAnswer { schemaVersion: number; operation: string; sid: string; ok: boolean; entries: StateBatchEntry[] }

/** The `StateProtectionError.code` each refusal code maps to, so callers keep the codes they already reason about. */
/** The steps a rejection can name: where in its own sequence the bridge stopped. */
const REJECTION_STEPS = ['identity', 'shape', 'acl', 'owner', 'protect', 'readback', 'reobserve']
/** The codes a rejection can name: the entry-level vocabulary, not the caller's typed error names. */
const REJECTION_CODES = ['missing', 'reparse', 'foreign-owner', 'foreign-access', 'unprotected', 'unreadable', 'failed']
const REFUSAL_CODES: Record<string, ProtectionCode> = {
  missing: 'missing', reparse: 'reparse', 'foreign-owner': 'foreign-owner', 'foreign-access': 'foreign-access',
  unreadable: 'unreadable', failed: 'failed', unprotected: 'unprotected',
}

/**
 * Runs one fixed state batch and returns its table only when the answer is the one this process can trust. That means the
 * process really exited, its exit code and its table agree, the operation and schema version are the ones asked for, the
 * batch names this account, an entry exists for every path in the order it named them, and every entry satisfies the
 * success invariant for its own status. Anything else is refused as `unreadable` rather than matched up by guesswork: a
 * table that does not line up cannot name which entry refused, and a table that omits a field cannot prove the entry.
 *
 * The refusal the caller sees is the first rejected entry, in input order, with its own code and detail mapped to the
 * typed error the rest of this module uses. A run that never produced a usable table is classified from how it failed:
 * a process that could not start is `unavailable`, an abnormal end is `failed`, and anything else is `unreadable` when a
 * table was present but unusable, or the bridge's own stderr reason when it was not.
 */
/** The bound the contract puts on each stream of one batch process: 1 MiB, in real bytes, not characters. */
const BATCH_LIMIT = 1 << 20

/**
 * One real process result, taken as a whole. `stdout` and `stderr` are already decoded, and `utf8` says whether both
 * decoded strictly — a stream that was not valid UTF-8 is not an answer this caller may read, even when it happens to
 * contain parseable text after lossy replacement. `status` is the real exit code, or null when no process ran; `signal`
 * is the terminating signal, or null. `code` carries a launch or buffer error (`ENOENT`, `ENOBUFS`).
 */
interface BatchProcess {
  readonly status: number | null
  readonly signal: string | null
  readonly code: string | null
  readonly stdout: string
  readonly stderr: string
  readonly utf8: boolean
  readonly stdoutBytes: number
  readonly stderrBytes: number
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
/** Decodes one stream strictly; returns null when the bytes are not UTF-8, so a lossy read is never mistaken for text. */
function decodeStream(value: Buffer | string | null | undefined): { text: string; ok: boolean; bytes: number } {
  if (typeof value === 'string') return { text: value, ok: true, bytes: Buffer.byteLength(value, 'utf8') }
  if (!value) return { text: '', ok: true, bytes: 0 }
  try { return { text: strictUtf8.decode(value), ok: true, bytes: value.length } } catch { return { text: '', ok: false, bytes: value.length } }
}

/**
 * Runs one batch and observes the entire process: the launch error, the exit status or terminating signal, both streams
 * as raw bytes, and their real sizes against the 1 MiB bound. Nothing here judges anything — the caller's single
 * `stateBatch` verdict reads this one structure, so a refusal, a truncation and a killed process can never be confused
 * with "the stdout I managed to read".
 */
const runBatchProcess = (args: readonly string[]): BatchProcess => {
  const started = spawnSync(bridgeFile(), [...args], { windowsHide: true, maxBuffer: BATCH_LIMIT, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = decodeStream(started.stdout)
  const err = decodeStream(started.stderr)
  return {
    status: typeof started.status === 'number' ? started.status : null,
    signal: started.signal ?? null,
    code: typeof started.error === 'object' && started.error !== null && 'code' in started.error ? String((started.error as { code?: unknown }).code) : null,
    stdout: out.text,
    stderr: err.text,
    utf8: out.ok && err.ok,
    stdoutBytes: out.bytes,
    stderrBytes: err.bytes,
  }
}

/**
 * Normalises the older injected text seam into the same whole-process shape. A test's `Bridge` answers text for a run it
 * models as successful, or throws an error carrying `status`/`stdout`/`stderr`/`signal` for a refusal. It is an adapter
 * for tests only: the production path above is the one that reads a real process, and an injected answer never adopts a
 * SID or proves that the OS produced anything.
 */
function observedProcess(args: readonly string[], run: Bridge): BatchProcess {
  if (run === runBridge) return runBatchProcess(args)
  try {
    const text = run(args)
    const out = decodeStream(text)
    return { status: 0, signal: null, code: null, stdout: out.text, stderr: '', utf8: out.ok, stdoutBytes: out.bytes, stderrBytes: 0 }
  } catch (error) {
    const stored = error as { status?: unknown; stdout?: unknown; stderr?: unknown; code?: unknown; signal?: unknown }
    const out = decodeStream(stored.stdout as Buffer | string | undefined)
    const err = decodeStream(stored.stderr as Buffer | string | undefined)
    return {
      status: typeof stored.status === 'number' && Number.isInteger(stored.status) ? stored.status : null,
      signal: typeof stored.signal === 'string' ? stored.signal : null,
      code: typeof stored.code === 'string' ? stored.code : null,
      stdout: out.text,
      stderr: err.text,
      utf8: out.ok && err.ok,
      stdoutBytes: out.bytes,
      stderrBytes: err.bytes,
    }
  }
}

/**
 * True when `text` is exactly one line: an optional single trailing newline, and no line break before it. The contract's
 * answer is one bounded JSON line, so a pretty-printed or concatenated answer is not read as a table.
 */
function oneLine(text: string): boolean {
  // One line ends with one terminator, and Windows writes `\r\n`. Any other line break is a second line.
  const body = text.endsWith('\r\n') ? text.slice(0, -2) : text.endsWith('\n') ? text.slice(0, -1) : text
  return !body.includes('\n') && !body.includes('\r')
}

/**
 * The single verdict on one batch process. Every branch reads the same `BatchProcess`, in the order the approved table
 * orders them: a process that never started, one killed by a signal, a stream that is not UTF-8, a stream over 1 MiB, an
 * exit outside 0/2/3/4/5, an answer that is not one line, a table whose fields or entries do not hold, and only then the
 * first rejection's code. A stream the contract expects to be empty is never discarded: unexpected text there is a
 * contradiction and is refused as `unreadable`, whatever the exit code was.
 */
function stateBatch(operation: 'state-pre' | 'state-post', paths: readonly string[], run: Bridge): readonly StateBatchEntry[] {
  const args = operation === 'state-pre' ? [operation, paths[0]!] : [operation, ...paths]
  if (run === runBridge && !bridgeAvailable()) throw new StateProtectionError('unavailable', `the Windows bridge is not built at ${bridgeFile()}; run pnpm build`)
  const process = observedProcess(args, run)
  // A process that never started answers `unavailable`: there was no judgement, so there is no protection verdict to read.
  if (startFailure(process)) throw new StateProtectionError('unavailable', `the Windows bridge could not be started: ${describeStart(process)}`)
  // A buffer overflow is an answer this caller could not read in full; the truncated prefix must never be parsed as one.
  if (process.code === 'ENOBUFS')
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer exceeded the shared ${BATCH_LIMIT}-byte stream bound and was truncated`)
  // A signal with no exit status is a run that happened and was killed: an abnormal end, not a verdict.
  if (process.signal !== null || process.status === null)
    throw new StateProtectionError('failed', `the Windows bridge's ${operation} run did not exit normally: ${describeStart(process)}`)
  // Both streams must be the UTF-8 the contract names; a lossy decode is not evidence of what the process wrote.
  if (!process.utf8)
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer was not valid UTF-8`)
  if (process.stdoutBytes > BATCH_LIMIT || process.stderrBytes > BATCH_LIMIT)
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} stream exceeded the ${BATCH_LIMIT}-byte bound`)
  const status = process.status
  if (status !== 0 && status !== 2 && status !== 3 && status !== 4 && status !== 5)
    throw new StateProtectionError('failed', `the Windows bridge's ${operation} run did not exit normally: exit ${status}`)
  // Exit 2 is the request error. The contract fixes its outcome at `failed` whatever the diagnostic says: the request never
  // named a table, so a label like `missing` describes nothing that was observed. Zero bytes means zero bytes — a BOM or a
  // lone newline decodes to "" but is still output the contract does not allow.
  if (status === 2) {
    if (process.stdoutBytes > 0)
      throw new StateProtectionError('unreadable', `the Windows bridge exited 2 but wrote ${process.stdoutBytes} bytes to stdout, where the contract has no table`)
    if (!oneLine(process.stderr) || process.stderr.trim().length === 0)
      throw new StateProtectionError('unreadable', `the Windows bridge exited 2 without its one-line reason`)
    const reason = diagnostic(process.stderr)
    if (reason === undefined)
      throw new StateProtectionError('unreadable', `the Windows bridge exited 2 with a diagnostic that is not {error,detail}`)
    throw new StateProtectionError('failed', `the Windows bridge could not run ${operation}: ${reason.detail}`)
  }
  // Exit 4 with no table is the overall failure the contract allows: the batch could not form one. stdout must be truly
  // empty, and stderr is either empty or one structured diagnostic. Both are `failed` — an absent diagnostic is still an
  // overall failure, never a broken answer.
  if (status === 4 && process.stdoutBytes === 0) {
    // No table at all: this is the overall execution failure, whose contract outcome is `failed` regardless of the
    // diagnostic's label. The stream must be either truly empty or exactly one `{error,detail}` line; only spaces are
    // neither, and a whitespace-only stream is therefore a broken answer, not a failure to report.
    if (process.stderrBytes === 0)
      throw new StateProtectionError('failed', `the Windows bridge could not run ${operation}: it reported no table and no diagnostic`)
    if (!oneLine(process.stderr))
      throw new StateProtectionError('unreadable', `the Windows bridge exited 4 with a multi-line diagnostic`)
    const reason = diagnostic(process.stderr)
    if (reason === undefined)
      throw new StateProtectionError('unreadable', `the Windows bridge exited 4 with a diagnostic that is not {error,detail}`)
    throw new StateProtectionError('failed', `the Windows bridge could not run ${operation}: ${reason.detail}`)
  }
  // Every other outcome carries its table on stdout and nothing on stderr. Text there is a contradiction, not a footnote,
  // and it is text this caller refused to read: the message names the fact, never the bytes.
  if (process.stderrBytes > 0)
    throw new StateProtectionError('unreadable', `the Windows bridge exited ${status} but wrote ${process.stderrBytes} bytes to stderr, where this outcome has none`)
  if (!oneLine(process.stdout))
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer is not one line`)
  const answer = parseBatch(process.stdout, operation, paths)
  // A table the caller cannot read is not evidence, so nothing inside it — entry text, a path, a label — is repeated in the
  // refusal. Only whether there was any output at all is a fact this caller may name.
  if (answer === undefined)
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer is not a usable table`)
  if (status === 0) {
    if (!answer.ok)
      throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer reports a refusal without a failing exit`)
    return judge(answer, 0, operation, run === runBridge)
  }
  if (answer.ok) throw new StateProtectionError('unreadable', `the Windows bridge exited ${status} but its ${operation} table says ok`)
  // The exit class the first rejection names must be the exit the process really chose, and that class must be legal for
  // this stage: only a pre batch writes, so only a pre batch can report exit 5.
  if (status === 5 && operation !== 'state-pre')
    throw new StateProtectionError('unreadable', `the Windows bridge's read-only ${operation} batch reported a post-write readback failure at exit 5`)
  if (exitClassFor(answer) !== status)
    throw new StateProtectionError('unreadable', `the Windows bridge exited ${status} but its ${operation} table names a ${exitClassFor(answer)} rejection`)
  return judge(answer, status, operation, run === runBridge)
}

/**
 * The exit class a refusal table claims, from its first rejected entry: 5 for a readback failure after a real write, 4 for
 * an entry the bridge could not judge, and 3 for a refusal its own OS evidence supports. The caller compares this with the
 * exit the process really chose, so a table and an exit code that disagree are refused instead of being read.
 */
function exitClassFor(answer: StateBatchAnswer): number {
  const rejected = answer.entries.find(entry => entry.error !== null)
  if (rejected?.error === undefined || rejected.error === null) return 0
  if (rejected.error.step === 'readback') return 5
  if (rejected.error.code === 'failed' || rejected.error.code === 'unreadable') return 4
  return 3
}

/** True when this failure is a process that never started rather than one that ran and refused. */
function startFailure(stored: { status?: unknown; code?: unknown; signal?: unknown }): boolean {
  // `spawnSync` reports "no process ran" as `status: null`, while a thrown `execFileSync` failure simply has no status
  // field. Both mean the same thing, so a null status must not be read as an exit code.
  if (stored.status !== undefined && stored.status !== null) return false
  const code = typeof stored.code === 'string' ? stored.code : ''
  // A spawn failure carries an errno-style code (`ENOENT`, `EACCES`) and no exit status; a process killed by a signal has
  // a signal and no status, which is a run that happened and failed, not a bridge that was unavailable.
  // `spawnSync` also reports "no signal" as `null`, so an absent signal is either shape. An errno code with no exit status
  // and no terminating signal is a process that never ran; a killed process still has its signal and stays `failed`.
  return (stored.signal === undefined || stored.signal === null) && /^E[A-Z]+$/.test(code)
}

/** A short, path-free description of why a run produced no usable answer. */
function describeStart(stored: { code?: unknown; signal?: unknown; status?: unknown }): string {
  if (typeof stored.code === 'string' && stored.code !== '') return stored.code
  if (stored.signal !== undefined) return `signal ${String(stored.signal)}`
  return `exit ${String(stored.status)}`
}

/**
 * The single verdict on a table that lines up: `ok` must agree with the entries and with the exit code, the first rejected
 * entry decides the typed refusal, and only then may the batch's SID be adopted for later calls.
 */
function judge(answer: StateBatchAnswer | undefined, exit: number, operation: string, real: boolean): readonly StateBatchEntry[] {
  if (answer === undefined)
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer is not a usable table`)
  const rejected = answer.entries.find(entry => entry.error !== null)
  if (answer.ok === (rejected !== undefined))
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} answer disagrees with its own entries`)
  if ((exit === 0) !== answer.ok)
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} exit ${exit} disagrees with its ok`)
  if (rejected?.error) {
    const code = REFUSAL_CODES[rejected.error.code] ?? 'failed'
    throw new StateProtectionError(code, `${rejected.path}: ${rejected.error.detail}`)
  }
  // A table with no rejected entry must still be a table that can be a success: no unreached entry, and no protection
  // write claimed by the read-only post stage. Only then is it adopted, SID included.
  if (!successShape(answer.entries, operation))
    throw new StateProtectionError('unreadable', `the Windows bridge's ${operation} table cannot be read as a success`)
  // Only a real process's accepted table may answer "who am I". An injected answer proves the caller's judgement and
  // nothing about the OS, so it never writes the SID cache the old helpers and later batches compare against.
  if (real) adoptBatchSid(answer.sid)
  return answer.entries
}

/**
 * The table this batch asked for, or undefined when the text is not exactly that: same action, version and SID, one entry
 * per requested path in order, and every field each entry's status requires. The per-entry invariant is what stops a
 * `verified` entry with no observed ACL, or a written entry without both readbacks, from passing as success.
 */
function parseBatch(text: string, operation: string, paths: readonly string[]): StateBatchAnswer | undefined {
  if (text.trim().length === 0) return undefined
  let answer: StateBatchAnswer
  try { answer = JSON.parse(text) as StateBatchAnswer } catch { return undefined }
  if (answer?.schemaVersion !== 1 || answer.operation !== operation || typeof answer.ok !== 'boolean') return undefined
  if (!sidMatches(answer.sid)) return undefined
  if (!Array.isArray(answer.entries) || answer.entries.length !== paths.length) return undefined
  const shaped = answer.entries.every((entry, index) => entry?.index === index && sameEntryPath(String(entry.path), paths[index]!)
    && typeof entry.status === 'string' && typeof entry.protectionApplied === 'boolean')
  if (!shaped) return undefined
  // Every entry must satisfy the invariants its own status names. A `rejected` entry needs a complete error; `verified`
  // needs the identity and ACL it was judged by, and — when this batch wrote it — both readbacks; `missing-allowed` is
  // only legal for an optional pre child; `not-applied` carries nothing at all.
  if (!answer.entries.every((entry, index) => entryInvariant(entry, operation, index, answer.sid))) return undefined
  return answer
}

/**
 * The success invariant for one entry, from its status and the stage it belongs to. A status name is not evidence: every
 * field the contract names for that status must be present and must pass the approved rule, or the entry (and with it the
 * whole table) is refused.
 */
function entryInvariant(entry: StateBatchEntry, operation: string, index: number, sid: string): boolean {
  // An ACL is only evidence when every field and every rule it carries is the shape the bridge reports. A rule without
  // its `sid`, type, rights or inherited flag is not a rule, and reading it as one would either throw a bare TypeError or
  // silently accept a table the OS never produced.
  const hasAcl = (acl: Acl | null): boolean => {
    if (acl === null || typeof acl !== 'object') return false
    if (typeof acl.owner !== 'string' || typeof acl.protected !== 'boolean' || typeof acl.directory !== 'boolean') return false
    if (!Array.isArray(acl.aces)) return false
    return acl.aces.every(ace => ace !== null && typeof ace === 'object' && typeof ace.sid === 'string' && ace.sid.length > 0
      && (ace.type === 'allow' || ace.type === 'deny') && typeof ace.rights === 'string' && typeof ace.inherited === 'boolean')
  }
  /** An ACL that describes the same object this entry's identity names: a directory's ACL on a file is a contradiction. */
  const aclMatchesIdentity = (acl: Acl | null, identity: FileIdentity | null): boolean =>
    acl !== null && identity !== null && acl.directory === identity.directory
  // A complete identity is what the bridge's own `IdentityJson` reports for an existing entry: the directory flag, the
  // reparse flag, the attributes, the link count, the volume serial and the file index. `{ exists: true }` alone is a name,
  // not an identity, and cannot stand as evidence that this is the entry that was judged.
  // The numeric fields are the ones `GetFileInformationByHandle` really returns: a non-negative attribute mask, at least
  // one link and a volume serial. A negative or fractional value is not a fact about a file, so it is refused as a field
  // that contradicts the identity rather than compared and passed.
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
  const hasFullIdentity = (identity: FileIdentity | null): boolean => identity !== null && typeof identity === 'object'
    && identity.exists === true && typeof identity.directory === 'boolean' && typeof identity.reparse === 'boolean'
    && count(identity.attributes) && count(identity.nlink) && identity.nlink! >= 1
    && count(identity.volume) && identity.volume! >= 1
    && typeof identity.index === 'string' && /^[0-9a-f]{1,16}$/i.test(identity.index)
  const absent = (identity: FileIdentity | null): boolean => identity !== null && typeof identity === 'object'
    && identity.exists === false
  /** True when an identity reports nothing but the absence: no directory, reparse, attribute, link, volume or index field. */
  const bareAbsence = (identity: FileIdentity | null): boolean => identity !== null
    && Object.keys(identity).every(key => key === 'exists')
  switch (entry.status) {
    case 'verified': {
      if (!hasFullIdentity(entry.observedIdentity)) return false
      const identity = entry.observedIdentity!
      // The shape the name calls for: in a pre batch the root and the lock are real directories and the three names after
      // them are plain single-link files; every post name is one of the caller's files. Nothing may be a reparse point.
      if (identity.reparse === true) return false
      const wantDirectory = operation === 'state-pre' && index < 2
      if (wantDirectory ? identity.directory !== true : identity.directory !== false || identity.nlink !== 1) return false
      // Not written: this batch judged the entry on the ACL it observed, so that ACL is the evidence and must hold the
      // boundary. For the root that includes being protected from its parent; a child may legitimately inherit.
      if (!entry.protectionApplied) {
        if (!hasAcl(entry.observedAcl)) return false
        if (!aclMatchesIdentity(entry.observedAcl, identity)) return false
        if (entry.firstReadbackAcl !== null || entry.readbackAcl !== null) return false
        // The root of a pre batch is the only entry that must be protected from its parent; a post entry at index 0 is
        // just the first file the caller passed, and a file legitimately inherits the protected directory's DACL.
        return boundaryProblem(entry.observedAcl!, sid, operation === 'state-pre' && index === 0) === undefined
      }
      // Written: only a pre batch writes, and only after a legal pre-write observation. `observedAcl` here is the pre-write
      // sample, so it must be a state this batch was allowed to narrow — but it is *not* required to already be the finished
      // boundary: a target this account owns that merely carries another principal's Allow is exactly what the batch is meant
      // to tighten, and the two post-write readbacks are what must show the finished boundary. What the pre-write sample must
      // satisfy is the write precondition: this account owns it and it has no deny rules. A direct Allow for this account
      // is required in each finished ACL, not in the initial observation. Neither readback can cover a deny or foreign owner.
      if (operation !== 'state-pre') return false
      if (!hasAcl(entry.observedAcl) || !aclMatchesIdentity(entry.observedAcl, identity)) return false
      const pre = entry.observedAcl!
      if (pre.owner.toLowerCase() !== sid.toLowerCase()) return false
      if (pre.aces.some(ace => ace.type !== 'allow')) return false
      if (!hasAcl(entry.firstReadbackAcl) || !hasAcl(entry.readbackAcl)) return false
      if (!aclMatchesIdentity(entry.firstReadbackAcl, identity) || !aclMatchesIdentity(entry.readbackAcl, identity)) return false
      if (entry.error !== null) return false
      return boundaryProblem(entry.firstReadbackAcl!, sid, true) === undefined
        && boundaryProblem(entry.readbackAcl!, sid, true) === undefined
    }
    case 'missing-allowed':
      // Only the optional children of a pre batch may be absent, and an absent entry has no ACL, no write and no readback.
      // An absence is the single fact `{ exists: false }`; any other field on it contradicts that fact.
      return operation === 'state-pre' && index > 0 && absent(entry.observedIdentity) && bareAbsence(entry.observedIdentity)
        && entry.observedAcl === null && !entry.protectionApplied && entry.firstReadbackAcl === null && entry.readbackAcl === null && entry.error === null
    case 'rejected': {
      // Every field the answer shape has must be present, even when its value is `null`: an entry that omits one has not
      // reported what it observed, and a caller cannot tell an omission from a fact. The claims must also be possible for
      // the stage: only a pre batch writes, a refusal that never wrote carries no readback, and the code and step come from
      // the fixed vocabulary rather than an arbitrary string.
      const present = ['observedIdentity', 'observedAcl', 'protectionApplied', 'firstReadbackAcl', 'readbackAcl', 'error'] as const
      if (present.some(key => !Object.prototype.hasOwnProperty.call(entry, key))) return false
      if (typeof entry.error !== 'object' || entry.error === null) return false
      const error = entry.error as { step?: unknown; code?: unknown; detail?: unknown }
      if (typeof error.step !== 'string' || !REJECTION_STEPS.includes(error.step)) return false
      if (typeof error.code !== 'string' || !REJECTION_CODES.includes(error.code)) return false
      if (typeof error.detail !== 'string' || error.detail.length === 0) return false
      // Post never writes; a pre refusal that was stopped before its own write carries no readback either. In both cases a
      // readback would name evidence that cannot exist.
      if (operation === 'state-post' && entry.protectionApplied) return false
      if (!entry.protectionApplied && (entry.firstReadbackAcl !== null || entry.readbackAcl !== null)) return false
      if (entry.observedAcl !== null && !hasAcl(entry.observedAcl)) return false
      // A sample that is present must be a complete ACL of the same object. A partial object or one whose `directory` flag
      // contradicts the entry's identity is a broken table, not a sample that merely failed the boundary: reading it as B
      // would let a malformed answer decide the verdict. `aclMatchesIdentity` is only meaningful once the identity is.
      if (entry.firstReadbackAcl !== null
        && (!hasAcl(entry.firstReadbackAcl) || !aclMatchesIdentity(entry.firstReadbackAcl, entry.observedIdentity))) return false
      if (entry.readbackAcl !== null
        && (!hasAcl(entry.readbackAcl) || !aclMatchesIdentity(entry.readbackAcl, entry.observedIdentity))) return false
      // `protectionApplied` is a claim that an explicit DACL write was confirmed. Such a claim is only believable when the
      // row also carries the pre-write facts that make a write possible, exactly as a successful written row must: a full
      // identity of a correctly shaped object, an ACL of that same object, this account as owner and no deny. A direct
      // Allow is a finished boundary condition, not a pre-write fact. Missing required facts make the table unreadable.
      if (entry.protectionApplied) {
        if (operation !== 'state-pre') return false
        if (!hasFullIdentity(entry.observedIdentity)) return false
        const claimed = entry.observedIdentity!
        if (claimed.reparse === true) return false
        const wantDirectory = index < 2
        if (wantDirectory ? claimed.directory !== true : claimed.directory !== false || claimed.nlink !== 1) return false
        if (!hasAcl(entry.observedAcl) || !aclMatchesIdentity(entry.observedAcl, claimed)) return false
        const before = entry.observedAcl!
        if (before.owner.toLowerCase() !== sid.toLowerCase()) return false
        if (before.aces.some(ace => ace.type !== 'allow')) return false
        // A confirmed write is followed by exactly one step that can still refuse: reading the result back. Every earlier
        // step — identity, shape, ACL, owner, protect, reobserve — is a step the write already had to pass, so a row that
        // claims the write and reports one of them failing contradicts itself.
        if (error.step !== 'readback') return false
      }
      // A refusal labelled as a readback failure must be supported by the samples the row itself carries, in the order the
      // contract judges them: a failure after a real write, where the FIRST sample that is not qualified decides the code
      // (`unreadable` when it was never obtained, `unprotected` when it was read but outside the boundary). Two qualified
      // samples under a readback-failure label contradict the row, and so does a label that reports the second sample when
      // the first one already failed.
      if (error.step === 'readback') {
        if (operation !== 'state-pre' || !entry.protectionApplied) return false
        if (!hasAcl(entry.observedAcl)) return false
        const first = entry.firstReadbackAcl
        const second = entry.readbackAcl
        const firstGood = first !== null && boundaryProblem(first, sid, true) === undefined
        const secondGood = second !== null && boundaryProblem(second, sid, true) === undefined
        const expected = !firstGood ? (first === null ? 'unreadable' : 'unprotected')
          : !secondGood ? (second === null ? 'unreadable' : 'unprotected') : null
        // `null` means both samples were qualified, so no readback failure exists and the label cannot be trusted.
        if (expected === null || error.code !== expected) return false
      }
      // An identity that reports no such entry and an ACL read in the same attempt contradict each other: nothing was there
      // to read. The contract says an entry that failed to observe its identity fills `null`, never a fabricated absence
      // next to a real ACL. The same holds for a full identity beside an absent one's missing fields.
      if (entry.observedIdentity !== null) {
        if (typeof entry.observedIdentity !== 'object') return false
        if (typeof entry.observedIdentity.exists !== 'boolean') return false
        if (entry.observedIdentity.exists === true) {
          if (!hasFullIdentity(entry.observedIdentity)) return false
        } else {
          if (!bareAbsence(entry.observedIdentity)) return false
          // A bare absence plus an ACL is the contradiction the 05 review named: one attempt cannot both fail to see the
          // entry and read its DACL.
          if (entry.observedAcl !== null) return false
        }
      }
      return true
    }
    case 'not-applied': {
      // Only a pre entry, never a post one, and never in a table read as success (see `successShape`). It carries no error,
      // no write and no readback. Two legitimate shapes exist: a child the batch never reached, with no observation at all,
      // and an entry — the root or a child — whose real identity and ACL were observed but whose protection was stopped by
      // another entry's refusal. Both keep whatever was really observed; neither is evidence of a finished boundary.
      if (operation !== 'state-pre') return false
      if (entry.error !== null || entry.protectionApplied) return false
      if (entry.firstReadbackAcl !== null || entry.readbackAcl !== null) return false
      if (entry.observedIdentity === null && entry.observedAcl === null) return true
      return hasFullIdentity(entry.observedIdentity) && hasAcl(entry.observedAcl)
        && aclMatchesIdentity(entry.observedAcl, entry.observedIdentity)
    }
    default:
      return false
  }
}

/** True when this table may be read as a success: no entry was left unreached, and post never claims a protection write. */
function successShape(entries: readonly StateBatchEntry[], operation: string): boolean {
  if (entries.some(entry => entry.status === 'not-applied')) return false
  // Only a pre batch writes a DACL. A post batch claiming it protected an entry has contradicted the stage it ran as.
  if (operation === 'state-post' && entries.some(entry => entry.protectionApplied)) return false
  // A post batch is required to see every name it was asked about; an absent one has not been verified.
  if (operation === 'state-post' && entries.some(entry => entry.status !== 'verified')) return false
  // The pre root is the one entry a successful pre always has to have judged.
  if (operation === 'state-pre' && entries[0]?.status !== 'verified') return false
  return true
}

/**
 * Prepares a state directory before SQLite may open anything in it: creates it, then runs one `state-pre` batch which
 * narrows the root, judges the lock, the database and both sidecars, and answers for all five from one process start.
 * The bridge observes every child and keeps its refusal before the root write can change an inheritance, so a refused
 * child is never washed out by a clean post-write sample.
 * On other platforms this is the same 0700 directory creation the plugin has always done.
 */
export function prepareStateDirectory(stateDir: string, run: Bridge = runBridge): void {
  if (process.platform !== 'win32') { mkdirSync(stateDir, { recursive: true, mode: 0o700 }); return }
  mkdirSync(stateDir, { recursive: true })
  // One batch for the five fixed names, in the contract's order: root, lock, database, WAL, SHM.
  const database = databasePath(stateDir)
  stateBatch('state-pre', [stateDir, runtimeLockPath(stateDir), database, `${database}-wal`, `${database}-shm`], run)
}

/** The refusal for an entry the bridge could not read the ACL of, kept as a typed error rather than a clean read. */
function unreadable(path: string, detail: string | undefined): never {
  throw new StateProtectionError('unreadable', `the Windows bridge could not read the ACL of ${path}${detail ? `: ${detail}` : ''}`)
}

/**
 * Verifies that the database and the WAL sidecars SQLite created stay inside the boundary, with one read-only
 * `state-post` batch. Only called after a Windows state directory was protected; elsewhere there is no boundary to check
 * and the platform rule is the POSIX mode bits. Every named entry must exist and be a plain single-link file: a missing
 * sidecar after the first write, a directory or a second name at the path is refused rather than skipped, because SQLite
 * would write through it. This stage never writes a DACL.
 */
export function verifyStateBoundary(paths: readonly string[], run: Bridge = runBridge): void {
  // A missing bridge is not a pass here: the protected directory was written by the bridge, and its post check is the
  // only evidence the sidecars SQLite just created are inside that boundary.
  if (process.platform !== 'win32') return
  stateBatch('state-post', paths, run)
}

/**
 * True when two names reach the same directory, judged by the OS rather than by spelling: the canonical path resolves
 * junction aliases, 8.3 short names and a different case, and Windows then compares the names case-insensitively.
 * A path that does not exist yet is resolved through its nearest existing ancestor, so a PATH entry below a junction
 * still compares as the same directory; only a name that resolves nowhere falls back to `resolve` for itself.
 */
export function sameDirectoryEntry(left: string, right: string): boolean {
  const canonical = (path: string): string => {
    let prefix = resolve(path)
    const rest: string[] = []
    // Walk up to the nearest entry the OS can resolve; a missing leaf keeps its own spelling below that ancestor.
    for (;;) {
      try { return join(realpathSync.native(prefix), ...rest.reverse()) } catch { /* Keep walking up. */ }
      const parent = dirname(prefix)
      if (parent === prefix) return resolve(path)
      rest.push(basename(prefix))
      prefix = parent
    }
  }
  const a = canonical(left), b = canonical(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
