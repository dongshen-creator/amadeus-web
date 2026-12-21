#!/usr/bin/env node
/**
 * Manage a local dsh-superagent service on Windows (one DSH profile, default `superagent`), the Windows counterpart of
 * `scripts/dsh-superagent`. It answers the same four exits, accepts the same options, and reports the same states, but
 * every operating-system step goes through `lib/windows/superagent-bridge.exe`:
 *
 *   0  a single instance runs normally (runtime ready or paused) with no component error
 *   1  not running, duplicated, unreachable, a runtime error, or a start/stop that failed
 *   2  a component such as a Source reports an error — a restart does not fix it
 *   3  the service waits for setup — a restart does not fix it
 *
 * Argument errors are also 2 but print a usage line, so they are told apart from a component error by context.
 *
 * What this script does NOT do: load the plugin, start a DSH host, decide whether a real host is healthy, or reach any
 * network beyond the loopback URL it is given. `start` refuses when the installed dsh does not satisfy this package's
 * `engines.dsh`, which is a fact about the host, not something this script may install or work around.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BRIDGE = join(ROOT, 'lib', 'windows', 'superagent-bridge.exe')
const KEEP_LOGS = 20
const SERVICE_ENTRY = join(ROOT, 'scripts', 'dsh-superagent-win.mjs')
/** The state root this process uses; the tests point it at their own temporary directory. */
const ARTIFACTS = process.env.DSH_SUPERAGENT_ARTIFACTS ? resolve(process.env.DSH_SUPERAGENT_ARTIFACTS) : join(ROOT, '.artifacts')

const MESSAGES = {
  multiple: 'Multiple dsh-superagent processes found; refusing to choose one.',
  multipleStart: 'Multiple dsh-superagent processes found; refusing to start another.',
  timeout: 'Graceful stop timed out; no forced kill was sent. Check status.',
  stoppedMarker: 'dsh-superagent stopped. Automatic recovery is paused until start/restart.',
  stopped: 'dsh-superagent stopped.',
  busy: 'Another dsh-superagent control operation is in progress.',
  respectStop: 'Intentional stop is active; automatic recovery skipped.',
  duplicate: 'An existing orchestrator answers at this URL; refusing duplicate startup.',
  already: pid => `dsh-superagent already running (PID ${pid}); no duplicate started.`,
  startTimeout: 'Startup health check timed out; inspect the log. Any running process was left intact.',
  noHost: version => `dsh ${version} does not satisfy this package's engines (^0.2.1-alpha.2); refusing to start it.`,
  noBridge: path => `the Windows bridge is not built at ${path}; run pnpm build.`,
}

// ---------------------------------------------------------------------------------------------------------------------
// Arguments: the same names, defaults and validation as the POSIX script, so a caller switches platform and not habits.
// ---------------------------------------------------------------------------------------------------------------------

/** Parses the fixed option set. An unknown option or a bad value is an argument error, which exits 2 with usage. */
function parse(argv) {
  const args = { action: null, profile: process.env.DSH_SUPERAGENT_PROFILE || 'superagent',
    url: process.env.DSH_SUPERAGENT_URL || 'http://127.0.0.1:3082', timeout: 60, stopTimeout: 300,
    respectStop: false, target: undefined, targetArg: undefined }
  const value = (name, at) => {
    if (at + 1 >= argv.length) throw new Usage(`${name} needs a value`)
    return argv[at + 1]
  }
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at]
    if (word === '--profile') { args.profile = value(word, at++); continue }
    if (word === '--url') { args.url = value(word, at++); continue }
    if (word === '--timeout') { args.timeout = Number(value(word, at++)); continue }
    if (word === '--stop-timeout') { args.stopTimeout = Number(value(word, at++)); continue }
    if (word === '--respect-stop') { args.respectStop = true; continue }
    // The controlled test target: an absolute native executable and a reviewed script argument. It is a test seam, not
    // a general command entry point — the production target is fixed below, and the value never becomes a shell string.
    if (word === '--test-target') { args.target = value(word, at++); continue }
    if (word === '--test-argument') { args.targetArg = value(word, at++); continue }
    if (word.startsWith('-')) throw new Usage(`unrecognized argument ${word}`)
    if (args.action !== null) throw new Usage(`unexpected argument ${word}`)
    args.action = word
  }
  if (!['start', 'stop', 'restart', 'status'].includes(args.action ?? ''))
    throw new Usage('the action must be start, stop, restart or status')
  if (!Number.isFinite(args.timeout) || args.timeout <= 0 || !Number.isFinite(args.stopTimeout) || args.stopTimeout <= 0)
    throw new Usage('--timeout and --stop-timeout must be positive')
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(args.profile)) throw new Usage('--profile must be a DSH profile name')
  return args
}

class Usage extends Error {}
/** A failure the CLI reports as exit 1, with the POSIX script's wording where one exists. */
class Failure extends Error {}

// ---------------------------------------------------------------------------------------------------------------------
// The bridge: every OS primitive is one subprocess call with a fixed argument list.
// ---------------------------------------------------------------------------------------------------------------------

/** Runs one bridge subcommand and parses its single JSON answer. */
function bridge(args, options = {}) {
  if (!existsSync(BRIDGE)) throw new Failure(MESSAGES.noBridge(BRIDGE))
  const text = execFileSync(BRIDGE, args, { encoding: 'utf8', windowsHide: true, timeout: options.timeout ?? 60_000 })
  try { return JSON.parse(text) } catch { throw new Failure(`the Windows bridge answered ${String(text).slice(0, 200)}`) }
}

/** Runs a bridge subcommand that may refuse; a refusal is returned as `{ code, error, detail }` rather than thrown. */
function attempt(args, options = {}) {
  try { return { code: 0, answer: bridge(args, options) } }
  catch (error) {
    const stderr = String(error.stderr ?? '')
    const detail = /"detail":"((?:[^"\\]|\\.)*)"/.exec(stderr)?.[1]?.replace(/\\(.)/g, '$1')
    const code = /"error":"([^"]+)"/.exec(stderr)?.[1]
    if (typeof error.code === 'number' && error.code !== 0) return { code: error.code, error: code, detail }
    throw error
  }
}

const controlDir = profile => join(ARTIFACTS, 'control', 'profiles', profile)
const lockPath = profile => join(controlDir(profile), 'operation.lock')
const recordPath = profile => join(controlDir(profile), 'service.pid')
const markerPath = profile => join(controlDir(profile), 'manually-stopped')
const logDir = profile => join(ARTIFACTS, 'logs', profile)
const stopped = profile => existsSync(markerPath(profile))
/** Records an intentional stop, the same marker and content the POSIX entry writes. */
const writeMarker = profile => writeFileSync(markerPath(profile), new Date().toISOString() + '\n')

/**
 * Creates this profile's control directory when it is absent and otherwise proves it is this account's own: the owner is
 * the current SID and the DACL admits only that SID and SYSTEM. The check runs before any write, so a directory another
 * principal owns, a reparse point, or one this account cannot read is a refusal rather than a place to put a record.
 *
 * One bridge process answers the identity, the ACL and this account's SID together; the ownership judgement needs all
 * three of the same entry at the same moment, so asking for them separately only added process starts.
 *
 * `protect` is the bridge's own ACL writer; it is called only on a directory this call just created (or one that is
 * already owner-correct but unprotected), and its answer is the read-back ACL it verified, which is checked again here.
 */
function ensureControl(profile) {
  const directory = controlDir(profile)
  // Verified once per process. The judgement is a fact of this run, not of the directory forever: a later entry verifies
  // again, and nothing here is cached across processes. Without this, one action paid the same inspection two or three
  // times — `main`, then the record write, then the stop — for a directory it had already proven and had not left.
  if (verifiedControl.has(directory)) return
  mkdirSync(directory, { recursive: true })
  const inspected = bridge(['inspect', directory])
  const entry = inspected.entries?.[0]
  if (!entry || !inspected.sid) throw new Failure(`the Windows bridge did not answer for the control directory ${directory}`)
  const identity = entry.identity ?? {}
  if (identity.exists !== true || identity.directory !== true || identity.reparse === true) {
    throw new Failure(`the control directory ${directory} is not a plain directory; refusing to use it`)
  }
  const sid = String(inspected.sid)
  if (entry.aclError) throw new Failure(`the control directory ${directory} could not be read: ${entry.aclError}`)
  let acl = entry.acl
  if (!acl) throw new Failure(`the control directory ${directory} has no ACL this account can read; refusing to use it`)
  if (String(acl.owner ?? '') !== sid) {
    throw new Failure(`the control directory ${directory} is owned by ${acl.owner}; refusing to use it`)
  }
  if (acl.protected !== true) {
    // Restrict it through the bridge and check the read-back it answers after writing; a failure there is a refusal.
    acl = bridge(['protect', directory])
    if (acl.protected !== true || String(acl.owner) !== sid)
      throw new Failure(`the control directory ${directory} could not be protected for this account`)
  }
  for (const rule of acl.aces ?? []) {
    if (rule.type !== 'allow' || (String(rule.sid) !== sid && String(rule.sid) !== 'S-1-5-18'))
      throw new Failure(`the control directory ${directory} admits ${rule.sid}; refusing to use it`)
  }
  verifiedControl.add(directory)
}

/** The control directories this process has already judged and not changed; see `ensureControl`. */
const verifiedControl = new Set()

/**
 * Whether a path this entry is about to write, or to act on, is one it may touch. A missing path is fine — the caller is
 * creating it — but an existing one must be a plain single-link file this account owns. A reparse point or a hard link is
 * refused: writing through either would reach a file somewhere else, and reading a request through one would act on a
 * path this profile never wrote.
 */
function controlFile(path) {
  const inspected = bridge(['inspect', path])
  const entry = inspected.entries?.[0]
  if (!entry || !inspected.sid)
    throw new Failure(`the Windows bridge did not answer for ${path}; refusing to write it`)
  const identity = entry.identity ?? {}
  if (identity.exists !== true) return true
  if (identity.directory || identity.reparse === true || identity.nlink !== 1) return false
  if (entry.aclError) return false
  return String(entry.acl?.owner ?? '') === String(inspected.sid)
}

/**
 * The profile's live instances, each established from several facts rather than one: a supervisor specification this
 * entry wrote in this profile's own control directory, the report that specification names, and the OS descriptions of
 * both the supervisor and the target it reported. A report number alone never becomes an instance: the target must still
 * exist, its parent must be the supervisor, and that supervisor must still be the bridge image. A `dsh plugin` command
 * with the same profile is never listed, because nothing here scans command lines.
 *
 * The record is a second, independent source. Its pid is only an instance when the OS description matches the record
 * field by field (see `isService`), so a reused pid is not this profile's service. An unverifiable recorded pid is a
 * refusal: this account may own a process it cannot inspect, and starting another beside it would be worse than stopping.
 */
/** The verified live instances, with the supervisor and stop route each one's facts establish. */
function liveInstances(profile) {
  const answer = bridge(['service', 'instances', controlDir(profile), profile])
  if (answer.recordedUnverifiable)
    throw new Failure(`the recorded process ${answer.recordedPid} of profile ${profile} cannot be queried`)
  const found = new Map()
  const facts = specFacts(profile)
  const record = readRecord(profile)
  const recordedPid = record && Number.isInteger(record.pid) ? record.pid : 0
  // One description per distinct pid, taken together: the same OS facts this function used to read two at a time, read in
  // one bridge process. Each fact is still verified individually below against its own supervisor and target.
  const wanted = [recordedPid]
  for (const fact of facts) wanted.push(fact.supervisor, fact.target)
  for (const entry of answer.found ?? []) wanted.push(Number(entry.supervisor), Number(entry.pid))
  const described = describeMany(wanted)

  for (const fact of facts) {
    const supervisor = described.get(fact.supervisor) ?? null
    const target = described.get(fact.target) ?? null
    // The supervisor must be alive and be the one reviewed image, and — when its report named a creation time — be the
    // very process that wrote that report. A pid is reused by the OS as soon as the supervisor ended; without this a
    // report left by a finished supervisor could turn an unrelated live process into a "still draining" instance, and a
    // start would refuse beside a service that does not exist. A report from an older build has no creation time, so it
    // keeps the pid-and-image judgement it was written for.
    if (!alive(supervisor)) continue
    if (!/superagent-bridge\.exe$/i.test(String(supervisor.exe ?? ''))) continue
    if (fact.supervisorCreation && String(supervisor.creation ?? '') !== String(fact.supervisorCreation)) continue
    // The target may be gone while the supervisor still holds its Job — that is exactly the "main exited, a Job member
    // lives on" state a stop must not report as nothing running, and its route is still the way to ask that supervisor
    // to drain.
    if (!alive(target)) {
      found.set(fact.target, { pid: fact.target, supervisor: fact.supervisor, route: fact.route, source: 'spec',
        targetAlive: false })
      continue
    }
    if (Number(target.parent ?? 0) !== fact.supervisor) continue
    found.set(fact.target, { pid: fact.target, supervisor: fact.supervisor, route: fact.route, source: 'spec',
      targetAlive: true })
  }

  // A report the bridge found with no readable specification beside it is still a live target of this profile. It is
  // listed so a second start or a stop refuses to choose, but it carries no route: a stop then says so instead of
  // guessing a file name.
  for (const entry of answer.found ?? []) {
    if (!Number.isInteger(entry.pid) || entry.pid <= 0 || found.has(entry.pid)) continue
    const supervisor = described.get(Number(entry.supervisor)) ?? null
    const target = described.get(entry.pid) ?? null
    if (!alive(supervisor) || !alive(target)) continue
    if (Number(target.parent ?? 0) !== entry.supervisor) continue
    found.set(entry.pid, { pid: entry.pid, supervisor: entry.supervisor, route: null, source: 'report' })
  }

  if (recordedPid > 0) {
    const describedRecord = described.get(recordedPid) ?? null
    if (alive(describedRecord) && isService(describedRecord, profile)) {
      const route = stopRoute(profile, record)
      const known = found.get(record.pid)
      if (!route && !known?.route)
        throw new Failure(`the service record of profile ${profile} names no usable stop request; refusing to act on it`)
      found.set(record.pid, { pid: record.pid, supervisor: known?.supervisor ?? 0, route: route ?? known.route,
        source: 'record' })
    } else if (!alive(describedRecord)) {
      // The recorded pid is gone. This call is a reader: it reports the record as stale by not listing it and removes
      // nothing. Clearing is the stopped instance's own business, done only by the action that verified the ending.
    }
  }
  return [...found.values()]
}

/** Describes a pid, or answers null when the OS no longer has it. */
function describe(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const answer = bridge(['service', 'describe', String(pid)])
  return answer.exists ? answer : null
}

/**
 * Describes several pids in one bridge process. This exists because every bridge call is a process start: a caller that
 * verifies a target and its supervisor paid two starts per fact, and the supervisor's readiness poll paid them again on
 * every round. The answer is positional, so a bridge that names another set is refused rather than matched up by guesswork;
 * `unqueryable` inside an entry is returned with the entry, never turned into `exists:false`.
 */
function describeMany(pids) {
  const wanted = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))]
  if (wanted.length === 0) return new Map()
  if (wanted.length === 1) {
    // One pid keeps the single-pid call: a refusal there arrives as a thrown `unqueryable` with its own detail, and the
    // caller's refusal path stays the one it always used.
    return new Map([[wanted[0], describe(wanted[0])]])
  }
  const answer = bridge(['service', 'describe-many', ...wanted.map(String)])
  const entries = answer.entries
  if (!Array.isArray(entries) || entries.length !== wanted.length
    || entries.some((entry, index) => Number(entry.pid) !== wanted[index]))
    throw new Failure(`the Windows bridge answered for ${Array.isArray(entries) ? entries.length : 0} processes, not the `
      + `${wanted.length} asked for, or not in the order they were asked`)
  const described = new Map()
  for (const entry of entries) {
    if (entry.unqueryable) throw new Failure(String(entry.detail ?? `process ${entry.pid} cannot be queried`))
    described.set(Number(entry.pid), entry.exists === true ? entry : null)
  }
  return described
}

/** Whether a description names a process the OS currently has, measured rather than inferred from the describe answer. */
function alive(described) {
  return described !== null && described !== undefined && described.exists !== false && described.pid > 0
}

/**
 * The supervisor specifications this profile wrote, with the supervisor and target their own reports name. A specification
 * this entry did not write (no `report`, or a report outside this control directory) is skipped: it cannot establish a
 * process of this profile.
 */
function specFacts(profile) {
  const directory = controlDir(profile)
  const facts = []
  let names
  try { names = readdirSync(directory).filter(name => /^supervisor-\d+\.json$/.test(name)) } catch { return facts }
  for (const name of names) {
    let spec
    try { spec = JSON.parse(readFileSync(join(directory, name), 'utf8')) } catch { continue }
    const report = typeof spec.report === 'string' ? spec.report : ''
    if (!report || resolve(dirname(report)) !== resolve(directory)) continue
    let supervisor = 0
    let target = 0
    let supervisorCreation = ''
    let text
    try { text = readFileSync(report, 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line)
        if (typeof value.pid === 'number') supervisor = value.pid
        // The supervisor writes its own creation time; a report from an older build has none, which leaves the check
        // below at the pid-and-image judgement rather than refusing a report this build did not write.
        if (typeof value.creation === 'string') supervisorCreation = value.creation
        if (typeof value.target === 'number') target = value.target
      } catch { /* a partially written line is not a fact */ }
    }
    if (supervisor <= 0 || target <= 0) continue
    const route = typeof spec.stopRequest === 'string' && stopRoute(profile, { stopRequest: spec.stopRequest })
      ? spec.stopRequest : null
    facts.push({ supervisor, target, route, supervisorCreation })
  }
  return facts
}

/**
 * Whether a described process is the service this profile started. Every part must agree with the record: pid, creation
 * time, executable path, the image's file identity, the fixed entry, and a generation. A described process with no record
 * cannot be this profile's recorded service, because nothing about it was ever established here.
 *
 * A mismatch is not "probably it": the answer is false, and the caller must not signal, clear or adopt anything.
 */
function isService(described, profile) {
  if (!alive(described)) return false
  if (!described.exe || !described.identity) return false
  const recorded = readRecord(profile)
  if (!recorded || recorded.pid !== described.pid) return false
  return recordMismatch(recorded, described) === null
}

/**
 * Why a record does not describe this live process, or null when it does. Every field a later stop relies on is named
 * separately so the refusal says which one failed, and a missing value is reported as missing rather than as a mismatch:
 * an identity this entry never obtained cannot be read as "the same" merely because both sides are empty.
 *
 * `described` is the OS answer for the pid. Its own `pid` is the same field checked first, so a caller can pass a record
 * and a description for the pid the record names and get the whole judgement in one place.
 */
function recordMismatch(recorded, described) {
  if (!recorded || typeof recorded !== 'object') return 'there is no record'
  if (!described || !alive(described)) return 'the recorded process is not alive'
  if (recorded.pid !== described.pid) return `it names pid ${recorded.pid}, not ${described.pid}`
  if (recorded.creation === undefined || String(recorded.creation) !== String(described.creation))
    return 'its creation time does not match the process'
  if (!described.identity || !recorded.identity) return 'its image identity is missing'
  if (String(recorded.identity) !== String(described.identity)) return 'its image identity does not match the process'
  if (!described.exe || !recorded.exe) return 'its image path is missing'
  if (resolve(String(recorded.exe)).toLowerCase() !== resolve(String(described.exe)).toLowerCase())
    return 'its image path does not match the process'
  if (String(recorded.entry ?? '') !== SERVICE_ENTRY) return 'its fixed entry is not this entry'
  if (typeof recorded.generation !== 'string' || recorded.generation.length === 0) return 'its generation is missing'
  // The route is judged by the caller: an instance may still carry one from the specification it read, and a record is
  // only unusable for the route if neither source names one. Identity here is about the process, not about the file.
  return null
}

/** The record this profile keeps, with the parts needed to recognize the same process later. */
function readRecord(profile) {
  try {
    const text = readFileSync(recordPath(profile), 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch { return null }
}

/**
 * Writes the record this profile keeps. Every field a later call needs to prove the same process is here: pid, creation
 * time, image, image identity, the fixed entry, the generation, and the stop-request route its supervisor polls. The route
 * is required, not optional: a record without it is a service the next `stop` could not reach.
 */
function writeRecord(profile, described, route) {
  ensureControl(profile)
  if (!described || !Number.isInteger(described.pid) || described.pid <= 0)
    throw new Failure(`cannot record a service for profile ${profile}: the description has no usable pid`)
  if (!route) throw new Failure(`cannot record a service for profile ${profile}: no stop-request route`)
  // The OS description this record is built from is the only source of these fields. A description the bridge could not
  // complete — a missing image, identity or creation time — is refused here rather than written as a record that looks
  // authorized and then cannot be verified by the next stop. Unknown identity is never recorded as if it were known.
  for (const [field, value] of [['creation', described.creation], ['exe', described.exe], ['identity', described.identity]]) {
    if (typeof value !== 'string' || value.length === 0)
      throw new Failure(`cannot record a service for profile ${profile}: the OS description has no ${field};`
        + ' refusing to write a record whose identity would be unknown')
  }
  if (!controlFile(recordPath(profile)))
    throw new Failure(`the service record of profile ${profile} is a reparse point or a foreign file; refusing to write it`)
  const record = { pid: described.pid, creation: described.creation, exe: described.exe, identity: described.identity,
    entry: SERVICE_ENTRY, generation: `${process.pid}-${Date.now()}`, stopRequest: route }
  writeFileSync(recordPath(profile), JSON.stringify(record) + '\n')
}

/**
 * The stop-request route of a record, proven to be one this profile may write: the file name must be the one this entry
 * uses for this profile's control directory, and the path itself must not be a reparse point or a foreign file. A record
 * naming some other path is not followed — writing there would create a file outside this profile's control.
 */
function stopRoute(profile, record) {
  const route = record?.stopRequest
  if (typeof route !== 'string' || route.length === 0) return null
  const expected = resolve(controlDir(profile))
  if (resolve(dirname(route)) !== expected) return null
  if (!/^stop-request-\d+$/.test(route.slice(expected.length + 1))) return null
  return route
}

// ---------------------------------------------------------------------------------------------------------------------
// The management API: the same URL, header and tolerant reading as the POSIX script.
// ---------------------------------------------------------------------------------------------------------------------

/** The healthy/warning shape the CLI reasons about, or null when the URL does not answer or does not parse. */
function state(url) {
  return new Promise(resolveState => {
    const target = new URL(url.endsWith('/') ? url : `${url}/`)
    const path = new URL('orchestrator/api/state', target).toString()
    const request = httpRequest(path, { method: 'GET', headers: { 'x-orchestrator-request': '1' }, timeout: 2000 }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        if (response.statusCode !== 200) { resolveState(null); return }
        try {
          const value = JSON.parse(body)
          const health = value.health ?? {}
          const setup = value.setup ?? {}
          const entries = Object.fromEntries(Object.entries(health).map(([name, entry]) => [name, entry && typeof entry === 'object' ? entry : {}]))
          resolveState({ health: Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.state])),
            errors: Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.state === 'error')
              .map(([name, entry]) => [name, String(entry.detail ?? '')])),
            setup: setup.problem ?? null, feishu: setup.feishuProblem ?? null })
        } catch { resolveState(null) }
      })
    })
    request.on('timeout', () => { request.destroy(); resolveState(null) })
    request.on('error', () => resolveState(null))
    request.end()
  })
}

const runtimeUp = current => current !== null && ['ready', 'paused'].includes(current.health.runtime)
const partErrors = current => Object.fromEntries(Object.entries(current.errors).filter(([name]) => name !== 'runtime').sort())
/** Additive: 0 normal, 2 component error, 3 setup wait, 1 not usable. */
function outcome(pids, current) {
  if (pids.length !== 1 || !runtimeUp(current)) return 1
  if (current.setup) return 3
  return Object.keys(partErrors(current)).length > 0 ? 2 : 0
}

// ---------------------------------------------------------------------------------------------------------------------
// Actions.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The status answer, printed as the POSIX script prints it: one JSON object with the same keys.
 *
 * `observed` is the same question already answered by the caller in this round — the instances it just verified and the
 * state it just read. Passing it is not a shortcut past verification: it is the *same* observation reused, so the answer
 * and the readiness decision the caller already made describe one moment rather than two that could differ.
 */
async function statusOf(args, observed) {
  const instances = observed ? observed.instances : liveInstances(args.profile)
  const pids = instances.map(instance => instance.pid)
  const current = observed ? observed.current : (pids.length > 0 ? await state(args.url) : null)
  const body = { pids, cwd: ROOT, url: args.url, manually_stopped: stopped(args.profile),
    health: current?.health ?? null, errors: current?.errors ?? null, setup: current?.setup ?? null, feishu: current?.feishu ?? null }
  return { body, code: outcome(pids, current), current }
}

/**
 * Stops the one verified instance: write the request file its supervisor polls, then wait for that supervisor to end.
 *
 * The wait is on the supervisor's pid, not the target's: the target can end while the supervisor keeps waiting for a Job
 * member a late or ignoring process still holds, and reporting success there would claim a drain that has not happened.
 * A record with no usable route is refused before any marker is written; it is never silently treated as "nothing runs".
 */
async function stop(args, intentional = true) {
  const listed = liveInstances(args.profile)
  if (listed.length > 1) throw new Failure(MESSAGES.multiple)
  if (listed.length === 0) {
    // Nothing this profile verified is running. That is only the same as "nothing runs" when the record's own pid is
    // gone too: a record whose pid is *alive* is not evidence of a stop, it is evidence of a process this entry cannot
    // account for — a reused pid, a foreign image, or a damaged record — and clearing it would turn an unknown identity
    // into a clean-looking success while that process may still be serving the profile. So the record is cleared only
    // when the OS says its pid is dead, which is the one case this entry can prove by itself.
    const record = readRecord(args.profile)
    if (record) {
      const described = Number.isInteger(record.pid) ? describe(record.pid) : null
      if (described !== null) {
        const mismatch = recordMismatch(record, described)
        throw new Failure(`the process ${record.pid} named by the record of profile ${args.profile} is alive but`
          + ` cannot be verified (${mismatch ?? 'it is not listed as an instance'}); refusing to stop or clear it`)
      }
      // Its pid is not there: the record is a fact this entry can check on its own, so it is cleared.
      rmSync(recordPath(args.profile), { force: true })
    }
    // The POSIX entry still records an intentional stop, so a monitor that honours it does not restart the service.
    if (intentional) { ensureControl(args.profile); writeMarker(args.profile) }
    process.stdout.write((intentional ? MESSAGES.stoppedMarker : MESSAGES.stopped) + '\n')
    return
  }
  const record = readRecord(args.profile)
  const described = record && Number.isInteger(record.pid) ? describe(record.pid) : null
  // With the main target gone, the record's pid is dead by design; the live instance is then the supervisor its own
  // specification and report name, and that is the process a stop must route to and wait for.
  const mainAlive = described !== null
  const instance = mainAlive
    ? listed.find(entry => entry.pid === record.pid)
    : listed.find(entry => entry.targetAlive === false)
  if (mainAlive && described && !isService(described, args.profile))
    // The pid is alive but this profile cannot prove it is the service the record describes: a different image, a reused
    // pid, or a record whose identity is gone. That is not "already stopped" — the target may still be running. Refusing
    // is the only honest answer: no signal, no request, no marker, and the record is left exactly as it was so the damage
    // stays visible instead of being erased into a clean-looking stop.
    throw new Failure(`the live process ${record.pid} of profile ${args.profile} does not match its service record;`
      + ' refusing to stop or clear it')
  if (instance) {
    // The route and the supervisor both come from an instance this call verified. A record whose process is alive but
    // whose instance could not be established is refused: waiting on a pid this profile cannot account for would either
    // return a success it did not observe or a timeout it cannot explain.
    const route = instance.route ?? stopRoute(args.profile, record)
    if (!route)
      throw new Failure(`the service record of profile ${args.profile} names no usable stop request; refusing to signal it`)
    if (!controlFile(route))
      throw new Failure(`the stop request of profile ${args.profile} is a reparse point or a foreign file; refusing to write it`)
    // The marker is written before the request, so a monitor honours an intentional stop even if the drain times out.
    if (intentional) { ensureControl(args.profile); writeMarker(args.profile) }
    if (mainAlive) {
      // Re-verify immediately before the write: the process may have ended and its pid been reused between the two reads.
      const again = describe(record.pid)
      if (again && (!isService(again, args.profile) || String(again.creation) !== String(described.creation)))
        throw new Failure(`process ${record.pid} changed identity while the stop was being prepared; no signal was sent`)
    }
    if (!requestStop(route))
      throw new Failure(`the stop request of profile ${args.profile} could not be written; no supervisor was signalled`)
    const watched = instance.supervisor
    if (!(watched > 0))
      throw new Failure(`the supervisor of profile ${args.profile} is not named by any of its own reports; refusing to wait blindly`)
    const deadline = Date.now() + args.stopTimeout * 1000
    // The supervisor is the process that must end: the target can exit while the supervisor still waits for a Job member.
    // A timeout exits without touching the record, the Job, or any member: the same supervisor must still be able to
    // serve the next request, and a status shows what is actually there.
    while (Date.now() < deadline) {
      // One bridge process answers both pids of this round: the same two facts as before, read at the same moment.
      const round = describeMany(mainAlive ? [watched, record.pid] : [watched])
      const supervisorGone = !round.get(watched)
      const mainGone = !mainAlive || !round.get(record.pid)
      if (supervisorGone && mainGone) break
      await sleep(200)
    }
    {
      const final = describeMany(mainAlive ? [watched, record.pid] : [watched])
      if (final.get(watched) || (mainAlive && final.get(record.pid))) throw new Failure(MESSAGES.timeout)
    }
  }
  rmSync(recordPath(args.profile), { force: true })
  process.stdout.write((intentional ? MESSAGES.stoppedMarker : MESSAGES.stopped) + '\n')
}

/**
 * Asks a supervisor to drain its target, by creating the request file its specification names. The path was proven above
 * to be this profile's own; a write that fails answers false, so the caller refuses instead of waiting for a request that
 * was never made.
 */
function requestStop(stopRequest) {
  try {
    mkdirSync(dirname(stopRequest), { recursive: true })
    writeFileSync(stopRequest, 'stop\n')
    return true
  } catch { return false }
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

/** Whether the installed host satisfies `engines.dsh`; a version this package cannot serve is a refusal, not a guess. */
function hostRefusal() {
  let version = ''
  try { version = execFileSync('dsh', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 }).trim() } catch { version = 'missing' }
  const constraint = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).engines?.dsh ?? ''
  const wanted = /^\^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(constraint)
  const found = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version)
  if (!found) return MESSAGES.noHost(version || 'missing')
  if (!wanted) return null
  const [, major, minor, patch, pre] = found
  const [wantMajor, wantMinor, wantPatch] = [Number(wanted[1]), Number(wanted[2]), Number(wanted[3])]
  const majorNumber = Number(major)
  // A caret range on a pre-release admits that same major/minor/patch line and nothing older; a later release is fine.
  const same = Number(minor) === wantMinor && Number(patch) === wantPatch
  if (majorNumber !== wantMajor) return MESSAGES.noHost(version)
  if (Number(minor) < wantMinor || (Number(minor) === wantMinor && Number(patch) < wantPatch)) return MESSAGES.noHost(version)
  if (pre && !wanted[4]) return null
  if (pre && wanted[4] && Number(minor) === wantMinor && Number(patch) === wantPatch) return null
  return same || Number(minor) > wantMinor || Number(patch) > wantPatch ? null : MESSAGES.noHost(version)
}

/**
 * Prunes this profile's logs to the newest 20 segments, without touching another profile and without rewriting any file.
 *
 * Rotation belongs to the supervisor: it cuts a segment between whole lines while writing, so an over-bound file is never
 * produced in the first place. This function only removes whole files, and only ones the bridge still identifies as a
 * regular file with one link and no reparse point: a same-named file that replaced a log is another file, and a hard link
 * or a junction is not this profile's log however it is named.
 */
function pruneLogs(profile) {
  const directory = logDir(profile)
  if (!existsSync(directory)) return
  const own = new RegExp(`^dsh-superagent-${profile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{14}-\\d+\\.log(\\.\\d+)?$`)
  const candidates = []
  for (const name of readdirSync(directory)) {
    if (!own.test(name)) continue
    candidates.push(join(directory, name))
  }
  if (candidates.length === 0) return
  // One bridge process answers the identity of every candidate. The judgement is the same one a single `identify` made:
  // only a plain file with one link and no reparse point is a log this entry made. `inspect` refuses the whole batch when
  // one path cannot be opened, so that case falls back to per-file answers, where an unreadable file is skipped exactly
  // as before rather than making the other files unjudged.
  let answered
  try {
    const inspected = bridge(['inspect', ...candidates])
    answered = new Map((inspected.entries ?? []).map(entry => [entry.path, entry.identity]))
  } catch {
    answered = new Map()
    for (const path of candidates) {
      try { answered.set(path, bridge(['identify', path])) } catch { /* skipped: not a log this entry can judge */ }
    }
  }
  const entries = []
  for (const path of candidates) {
    const identity = answered.get(path)
    if (!identity || identity.exists !== true || identity.directory || identity.reparse || identity.nlink !== 1) continue
    entries.push({ path, at: statSync(path).mtimeMs })
  }
  entries.sort((left, right) => left.at - right.at)
  for (const entry of entries.slice(0, Math.max(0, entries.length - KEEP_LOGS))) rmSync(entry.path, { force: true })
}

/** The log path for this start: a fixed name under this profile's own directory, never a shared file. */
function logPath(profile) {
  const directory = logDir(profile)
  mkdirSync(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  return join(directory, `dsh-superagent-${profile}-${stamp}-${process.pid}.log`)
}

/** The production target: the installed dsh, with this profile, and no shell in between. */
function productionTarget(profile) {
  let dsh = ''
  try { dsh = execFileSync('where', ['dsh'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 }).split(/\r?\n/)[0].trim() } catch { dsh = '' }
  if (!dsh) throw new Failure('dsh must be on PATH.')
  return { program: dsh, argv: [dsh, '--profile', profile, '--no-open'] }
}

/** Starts the supervisor for this profile and waits for it to report a target and then readiness. */
async function start(args) {
  const listed = liveInstances(args.profile)
  if (listed.length > 1) throw new Failure(MESSAGES.multipleStart)
  if (listed.length === 1) {
    // The instance was established by the same facts a stop uses. A second start writes nothing it did not just verify:
    // the record is reused when it still describes this process, and rebuilt only from that process's own description
    // and the route its live specification names. No route means the next stop could not reach it, so the start says so
    // instead of writing a record with a hole in it.
    const instance = listed[0]
    const described = describe(instance.pid)
    if (instance.targetAlive === false) {
      // The supervisor is still draining a Job after the main pid ended. Another start would be a second instance beside
      // that live supervisor, so it is refused; the record is left as it was, and the supervisor's own stop route is the
      // way an operator ends it.
      throw new Failure(`the service of profile ${args.profile} is still draining a Job member after its main process ended;`
        + ' stop it before starting another')
    }
    if (!alive(described)) throw new Failure(`the service of profile ${args.profile} ended while the start was checking it`)
    const existing = readRecord(args.profile)
    const route = stopRoute(args.profile, existing) ?? instance.route ?? null
    if (!route)
      throw new Failure(`the service of profile ${args.profile} has no usable stop request; refusing to record it as running`)
    if (existing) {
      // A record that exists is a claim this entry already made, and a second start either honours it or refuses it. It is
      // honoured only when it names this very process in every field a stop will rely on — a record that names the live
      // pid but has lost its identity, image, entry or generation cannot authorize anything, and quietly rewriting it
      // from the OS description would launder a damaged record into a clean one without a fresh start ever running.
      const mismatch = recordMismatch(existing, described)
      if (mismatch)
        throw new Failure(`the service of profile ${args.profile} keeps a record that does not verify (${mismatch});`
          + ' refusing to start beside it or to replace it')
    } else if (!Number.isInteger(instance.pid) || instance.pid <= 0) {
      throw new Failure(`the service of profile ${args.profile} has no process this start could record`)
    } else {
      // No record at all: the instance was still established from its own specification, report and the OS description
      // of both processes, so writing one here is a first record for a process this entry verified, not a repair.
      writeRecord(args.profile, described, route)
    }
    rmSync(markerPath(args.profile), { force: true })
    process.stdout.write(MESSAGES.already(instance.pid) + '\n')
  } else {
    // The controlled target is a native executable plus the reviewed fixture script and its JSON spec. The program is
    // always an .exe (CreateProcessW starts no script directly), and no shell ever parses any part of this array.
    const target = args.target
      ? { program: process.execPath, argv: [process.execPath, resolve(args.target), args.targetArg ?? '{}'] }
      : productionTarget(args.profile)
    if (!args.target) {
      const refusal = hostRefusal()
      if (refusal) throw new Failure(refusal)
    }
    if (await state(args.url) !== null) throw new Failure(MESSAGES.duplicate)
    const log = logPath(args.profile)
    writeFileSync(log, '', { mode: 0o600 })
    pruneLogs(args.profile)
    const report = join(controlDir(args.profile), `supervisor-${process.pid}.jsonl`)
    ensureControl(args.profile)
    const spec = join(controlDir(args.profile), `supervisor-${process.pid}.json`)
    const stopRequest = join(controlDir(args.profile), `stop-request-${process.pid}`)
    writeFileSync(spec, JSON.stringify({ program: target.program, argv: target.argv, log, report,
      ready: '"event":"ready"', workingDirectory: ROOT, stopRequest,
      readyTimeout: args.timeout, stopTimeout: args.stopTimeout }), { mode: 0o600 })
    // The bridge starts the supervisor itself: a child of this process would inherit this console, and a supervisor
    // without a console of its own could not install the console handler the stop path depends on.
    bridge(['service', 'spawn', spec], { timeout: 60_000 })
    // Wait for the report to name the target, then for readiness, within the caller's timeout.
    const deadline = Date.now() + args.timeout * 1000
    let reported = null
    while (Date.now() < deadline) {
      reported = readReport(report)
      if (reported.target) break
      await sleep(50)
    }
    if (reported && reported.target) {
      const described = describe(reported.target)
      if (described) {
        // The record is written from the OS description of the target and the route this start's own specification names;
        // both are facts of this run, so a later stop never has to guess either.
        writeRecord(args.profile, described, stopRequest)
        process.stdout.write(`Log: ${log}\n`)
      }
    }
    rmSync(markerPath(args.profile), { force: true })
    while (Date.now() < deadline) {
      const current = await state(args.url)
      const instances = liveInstances(args.profile)
      const pids = instances.map(instance => instance.pid)
      if (pids.length > 0 && runtimeUp(current)) {
        // The instances and the state this round just verified are the ones the printed answer describes.
        const { body, code } = await statusOf(args, { instances, current })
        process.stdout.write(JSON.stringify(body, null, 2) + '\n')
        if (current.setup) {
          process.stdout.write('dsh-superagent is waiting for setup: ' + String(current.setup.detail ?? '') + '\n')
          process.stdout.write('Open the URL DSH printed in the log, then the dsh-superagent overview.\n')
        }
        if (current.feishu) process.stdout.write('dsh-superagent runs without Feishu: ' + String(current.feishu.detail ?? '') + '\n')
        for (const [name, detail] of Object.entries(partErrors(current))) {
          process.stdout.write(`${name} reports an error, which a restart does not fix: ${detail}\n`)
        }
        return code
      }
      await sleep(250)
    }
    await statusOf(args)
    throw new Failure(MESSAGES.startTimeout)
  }
  // The already-running branch still verifies readiness: a second start must not claim success for a dead service.
  const deadline = Date.now() + args.timeout * 1000
  while (Date.now() < deadline) {
    const current = await state(args.url)
    const instances = liveInstances(args.profile)
    if (instances.length > 0 && runtimeUp(current)) {
      const { body, code } = await statusOf(args, { instances, current })
      process.stdout.write(JSON.stringify(body, null, 2) + '\n')
      return code
    }
    await sleep(250)
  }
  throw new Failure(MESSAGES.startTimeout)
}

/** The supervisor's report, as the last state of each fact it wrote. */
function readReport(path) {
  const facts = { pid: null, target: null, ready: false, exit: null, requested: null, drained: null, refused: null }
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue
      let value
      try { value = JSON.parse(line) } catch { continue }
      if (typeof value.pid === 'number') facts.pid = value.pid
      if (typeof value.target === 'number') facts.target = value.target
      if (value.ready === true) facts.ready = true
      if (typeof value.exit === 'number') facts.exit = value.exit
      if (typeof value.requested === 'string') facts.requested = value.requested
      if (value.drained !== undefined) facts.drained = value.drained
      if (typeof value.refused === 'string') facts.refused = value.refused
    }
  } catch { /* no report yet */ }
  return facts
}

// ---------------------------------------------------------------------------------------------------------------------
// Entry: the operation lock, the respect-stop rule, and the action dispatch.
// ---------------------------------------------------------------------------------------------------------------------

async function main(argv) {
  let args
  try { args = parse(argv) } catch (error) {
    if (error instanceof Usage) { process.stderr.write(`usage: dsh-superagent-win.mjs <start|stop|restart|status> [options]\n${error.message}\n`); return 2 }
    throw error
  }
  ensureControl(args.profile)
  // The exclusive handle is the lock. It is held by a child that lives exactly as long as the operation, so the OS
  // releases it even if this process is killed: a leftover file is not a lock and is never deleted or adopted. The child
  // also judges the entry it holds — a reparse point, a second link, a directory or a foreign owner is refused rather
  // than used — so a refusal is reported with its own reason instead of being read as "busy".
  const holder = spawn(BRIDGE, ['service', 'lock', lockPath(args.profile)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let lockStderr = ''
  holder.stderr.setEncoding('utf8')
  holder.stderr.on('data', chunk => { lockStderr += String(chunk) })
  // The guard timer is cleared once the child answers: a live unref'd timer would keep this process alive for its whole
  // span after the operation ended, which showed up as a fixed ten-second delay on every action. The child's own exit is
  // the second answer: a refusal must not wait for the guard.
  const held = await new Promise(resolveHeld => {
    const guard = setTimeout(() => resolveHeld('timeout'), 10_000)
    const answer = value => { clearTimeout(guard); resolveHeld(value) }
    holder.once('error', () => answer('spawn-failed'))
    holder.stdout.once('data', () => answer('held'))
    // `close` rather than `exit`: it fires after the child's stderr is drained, so the refusal's own JSON is complete.
    holder.once('close', () => answer('refused'))
  })
  if (held !== 'held') {
    try { holder.kill() } catch { /* nothing to stop */ }
    const error = /"error":"([^"]+)"/.exec(lockStderr)?.[1]
    const detail = /"detail":"((?:[^"\\]|\\.)*)"/.exec(lockStderr)?.[1]?.replace(/\\(.)/g, '$1')
    if (error === 'busy') throw new Failure(MESSAGES.busy)
    if (error === 'lock-entry') throw new Failure(detail ?? `the operation lock of profile ${args.profile} is not usable`)
    throw new Failure(MESSAGES.busy)
  }
  try {
    if (args.respectStop && ['start', 'restart'].includes(args.action) && stopped(args.profile)) {
      process.stdout.write(MESSAGES.respectStop + '\n')
      return 0
    }
    if (args.action === 'status') { const { body, code } = await statusOf(args); process.stdout.write(JSON.stringify(body, null, 2) + '\n'); return code }
    if (args.action === 'stop' || args.action === 'restart') await stop(args, args.action === 'stop')
    if (args.action === 'start' || args.action === 'restart') return await start(args)
    return 0
  } finally {
    // Closing the child's stdin ends its hold; the OS would release the handle on exit anyway.
    try { holder.stdin.end() } catch { /* it may have exited */ }
    try { holder.kill() } catch { /* already gone */ }
  }
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (error instanceof Failure) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
  else { process.stderr.write(String(error?.stack ?? error) + '\n'); process.exitCode = 1 }
}
