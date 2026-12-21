/**
 * Group 4: the Windows operations entry over the one reviewed bridge.
 *
 * Every test drives real OS objects: an exclusive file handle a second process must lose, a created process with a
 * private console and a Job, a console event that either reaches the target or does not. Nothing is simulated by a stub
 * `ps`/`tmux`/`dsh` binary, and no pid is trusted on its own: it is only acted on after the bridge described it.
 *
 * Two things are redirected per test. The state root (`DSH_SUPERAGENT_ARTIFACTS`) points inside this test's temporary
 * directory, so the checkout's `.artifacts` is never written; and the service target is always the reviewed fixture
 * `tests/fixtures/windows-process.cjs`, never a DSH host and never the host's real profile.
 *
 * Cleanup is part of the design, not an afterthought: a test owns every process it created, so it ends them by the exact
 * pid its own report recorded (never by image name, never by a kill tree), waits for the OS to agree they are gone, and
 * only then removes the temporary root. A failing assertion therefore cannot leave a supervisor or a fixture behind.
 */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { WINDOWS } from './fixtures/platform-cli.ts'

const APP = resolve(import.meta.dirname, '..')
const CLI = join(APP, 'scripts', 'dsh-superagent-win.mjs')
const BRIDGE = join(APP, 'lib', 'windows', 'superagent-bridge.exe')
const TARGET = join(APP, 'tests', 'fixtures', 'windows-process.cjs')
const NODE = process.execPath
const TEN_MIB = 10 * 1024 * 1024

let root: string
let servers: Server[] = []

/** Paths inside this test's own state root; nothing here is shared with another test or with the checkout. */
const control = (profile: string): string => join(root, 'control', 'profiles', profile)
const record = (profile: string): string => join(control(profile), 'service.pid')
const marker = (profile: string): string => join(control(profile), 'manually-stopped')
const logs = (profile: string): string => join(root, 'logs', profile)

interface Run { code: number; stdout: string; stderr: string }
/** Runs the entry to completion with the temporary state root; a non-zero exit is a value, not a rejection. */
const run = (...argv: string[]): Promise<Run> => new Promise(resolveRun => {
  execFile(NODE, [CLI, ...argv], { encoding: 'utf8', windowsHide: true, timeout: 120_000,
    env: { ...process.env, DSH_SUPERAGENT_ARTIFACTS: root, DSH_SUPERAGENT_PROFILE: '', DSH_SUPERAGENT_URL: '' } },
  (error, stdout, stderr) => resolveRun({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr }))
})

/** One bridge subcommand's JSON answer; a refusal keeps the bridge's own exit code and message instead of throwing. */
const bridge = (...argv: string[]): { code: number; text: string } => {
  try { return { code: 0, text: execFileSync(BRIDGE, argv, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).trim() } }
  catch (error) {
    // A refusal is written to stderr, the same channel the entry point reads its `error`/`detail` from.
    const stdout = String((error as { stdout?: string }).stdout ?? '').trim()
    const stderr = String((error as { stderr?: string }).stderr ?? '').trim()
    return { code: (error as { status?: number }).status ?? -1, text: stdout || stderr }
  }
}
/**
 * The OS description of several pids, asked of the bridge in one process rather than one process per pid. The answer is
 * positional, so an entry naming another pid is a refusal rather than a value matched up by guesswork; an entry the
 * bridge could not attribute (`unqueryable`) is kept as a refusal, never turned into "gone".
 */
function describeAll(pids: number[]): Map<number, { exists: boolean; exe?: string; unqueryable?: string }> {
  const wanted = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))]
  const answer = new Map<number, { exists: boolean; exe?: string; unqueryable?: string }>()
  if (wanted.length === 0) return answer
  const listed = bridge('service', 'describe-many', ...wanted.map(pid => String(pid)))
  if (listed.code !== 0) throw new Error(`the bridge did not describe ${wanted.join(', ')}: ${listed.text}`)
  const entries = (JSON.parse(listed.text) as {
    entries?: { pid?: number; exists?: boolean; exe?: string; unqueryable?: boolean }[] }).entries ?? []
  if (entries.length !== wanted.length)
    throw new Error(`the bridge answered ${entries.length} descriptions for ${wanted.length} pids`)
  entries.forEach((entry, index) => {
    const asked = wanted[index]
    if (asked === undefined || entry.pid !== asked)
      throw new Error(`the bridge described pid ${entry.pid} where ${wanted[index]} was asked`)
    // The entry answers the pid the caller asked for at that position, so the key is the asked value, not a read field.
    answer.set(asked, entry.unqueryable
      ? { exists: false, unqueryable: String(entry.pid) }
      : { exists: entry.exists === true, exe: entry.exe })
  })
  return answer
}
/** Whether the OS still has a pid, asked of the bridge rather than inferred from a log line or a record. */
const alive = (pid: number): boolean => describeAll([pid]).get(pid)?.exists === true
/** The recorded pid of a profile, or 0 when it has no record. */
const recordedPid = (profile: string): number => {
  try { return Number(JSON.parse(readFileSync(record(profile), 'utf8')).pid ?? 0) } catch { return 0 }
}
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
/**
 * Polls until the OS says every pid ended, and answers the last description it read. The caller asserts per pid, so a
 * case that names seventy members still makes seventy assertions; only the number of bridge processes changes.
 */
async function awaitGone(pids: number[], ms = 15_000): Promise<Map<number, { exists: boolean; exe?: string }>> {
  const deadline = Date.now() + ms
  let described = describeAll(pids)
  while (Date.now() < deadline && pids.some(pid => described.get(pid)?.exists === true)) {
    await wait(100)
    described = describeAll(pids)
  }
  return described
}
/** Polls until the OS says every pid ended; answers whether all did within the bound. One bridge process per round. */
async function gone(pids: number | number[], ms = 15_000): Promise<boolean> {
  const wanted = typeof pids === 'number' ? [pids] : pids
  if (wanted.length === 0) return true
  const described = await awaitGone(wanted, ms)
  return wanted.every(pid => described.get(pid)?.exists !== true)
}
/** A loopback port nothing is listening on: reserved, then released, so a fixture can bind it. */
const freePort = (): Promise<number> => new Promise((done, fail) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => done(port)) })
  probe.on('error', fail)
})

/** The state a healthy run serves, in the exact shape the POSIX script reads. */
const ready = { health: { runtime: { state: 'ready', detail: '' } }, setup: { problem: null, feishuProblem: null } }
/** The state that makes a component report an error, and the state that waits for setup. */
const componentError = { health: { runtime: { state: 'ready', detail: '' }, github: { state: 'error', detail: 'bad token' } }, setup: {} }
const waiting = { health: { runtime: { state: 'paused', detail: '' } },
  setup: { problem: { code: 'repositoryUnset', detail: 'The GitHub Source names no repository.' }, feishuProblem: null } }
/** An HTTP server answering one fixed body: used only where the question is "the URL answers but no process runs". */
async function answering(body: unknown, status = 200): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** The supervisor specification argument for the reviewed fixture: one mode, one port, one optional state body. */
const spec = (mode: string, port: number, state?: unknown): string =>
  JSON.stringify(state === undefined ? { mode, port } : { mode, port, state })

/** The pid the reviewed fixture recorded for one role, read from its own JSON lines rather than inferred from text order. */
function fixturePid(directory: string, role: string): number {
  let names: string[]
  try { names = readdirSync(directory) } catch { return 0 }
  for (const name of names) {
    const text = readFileSync(join(directory, name), 'utf8')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line) as { pid?: unknown; role?: unknown }
        if (value.role === role && typeof value.pid === 'number') return value.pid
      } catch { /* a partial line is not a record */ }
    }
  }
  return 0
}

/** The child pids the fixture's own `many` record names, in its order. */
function manyPids(directory: string): number[] {
  let names: string[]
  try { names = readdirSync(directory) } catch { return [] }
  for (const name of names) {
    for (const line of readFileSync(join(directory, name), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line) as { event?: unknown; children?: unknown }
        if (value.event === 'many' && Array.isArray(value.children)) return value.children.filter((pid): pid is number => typeof pid === 'number')
      } catch { /* a partial line is not a record */ }
    }
  }
  return []
}

/** Starts the service through the CLI against the fixture, and answers the CLI's own result. */
const start = (profile: string, url: string, mode = 'ready', port = 0, timeout = 30, state?: unknown): Promise<Run> =>
  run('start', '--profile', profile, '--url', url, '--timeout', String(timeout), '--test-target', TARGET,
    '--test-argument', spec(mode, port, state))

/** Every supervisor pid this test root's own reports name. The report is this test's, so the pid is this test's. */
function supervisorPids(): number[] {
  const pids = new Set<number>()
  const profiles = join(root, 'control', 'profiles')
  if (!existsSync(profiles)) return []
  for (const profile of readdirSync(profiles)) {
    const directory = join(profiles, profile)
    for (const name of readdirSync(directory)) {
      if (!name.endsWith('.jsonl')) continue
      for (const line of readFileSync(join(directory, name), 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const value = JSON.parse(line) as { pid?: unknown; target?: unknown }
          if (typeof value.pid === 'number') pids.add(value.pid)
          if (typeof value.target === 'number') pids.add(value.target)
        } catch { /* a partially written line is not a report */ }
      }
    }
  }
  return [...pids]
}

/**
 * Whether this root holds a supervisor's own file: the start specification the entry writes before spawning it, or a
 * report the supervisor writes while it runs. Either file can exist before any report line names a pid.
 */
function hasSupervisorEvidence(): boolean {
  const profiles = join(root, 'control', 'profiles')
  if (!existsSync(profiles)) return false
  return readdirSync(profiles).some(profile => {
    const directory = join(profiles, profile)
    return readdirSync(directory).some(name => name.endsWith('.jsonl') || /^supervisor-.*\.json$/.test(name))
  })
}

/**
 * Ends everything this test created, by exact pid, and only when the bridge still describes that pid as the image it
 * was: a supervisor first (which closes its Job), then anything the report named that is somehow still running.
 */
async function cleanup(awaitDrain: (pids: number[], ms: number) => Promise<boolean> = gone): Promise<void> {
  const pidS = supervisorPids()
  // A supervisor writes its specification and report before any report line names a pid. An empty pid set is not proof
  // that nothing was started, and gone([]) is vacuously true, so keep the root and its evidence instead of deleting it.
  if (pidS.length === 0 && hasSupervisorEvidence()) {
    for (const server of servers) server.close()
    servers = []
    throw new Error(`cleanup found supervisor evidence under ${root} but no pid was reported; keeping ${root}`)
  }
  // One bridge answer for every pid this root named, then one kill per pid that the answer proved is this test's own
  // image: a supervisor is the bridge image, a fixture is the Node image. Nothing is signalled from a guess.
  const described = pidS.length > 0 ? describeAll(pidS) : new Map<number, { exists: boolean; exe?: string }>()
  const own = pidS.filter(pid => {
    const entry = described.get(pid)
    if (entry?.exists !== true) return false
    const exe = String(entry.exe ?? '').toLowerCase()
    return exe.endsWith('superagent-bridge.exe') || exe.endsWith('node.exe')
  })
  for (const pid of own) {
    try { process.kill(pid) } catch { /* already gone */ }
  }
  const drained = await awaitDrain(own, 10_000)
  for (const server of servers) server.close()
  servers = []
  // A false answer is not a clean end: keep the root, because deleting it here would erase the reports and logs that
  // explain why a process outlived the bound. The error names the exact pids so the failure is actionable.
  if (!drained) throw new Error(`cleanup could not confirm pid(s) ${own.join(', ')} ended within 10s; keeping ${root}`)
  // The log handle and the working directory are released once the processes are gone; retry briefly for the OS.
  for (let attempt = 0; attempt < 40; attempt++) {
    try { rmSync(root, { recursive: true, force: true }); return } catch { await wait(150) }
  }
  rmSync(root, { recursive: true, force: true })
}

beforeAll(() => {
  if (!WINDOWS) return
  // The suite drives a real private console and a real Job through the shipped image; both are Windows-only, and a
  // missing image is a build precondition reported once rather than a per-test mystery.
  if (!existsSync(BRIDGE)) throw new Error(`the Windows bridge is not built at ${BRIDGE}; run pnpm build`)
})
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'windows-service-')) })
afterEach(async () => { await cleanup() })

describe.runIf(WINDOWS)('the cleanup drain', () => {
  it('keeps the root and reports the pid when cleanup cannot confirm the drain', async () => {
    // A real child this test owns, named in this root's own report so cleanup has a pid to act on. The injected wait is
    // the only thing redirected: it never observes the end, so cleanup must not treat "still there" as done.
    const child = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
    const pid = child.pid!
    try {
      await wait(300)
      expect(alive(pid)).toBe(true)
      mkdirSync(control('drain'), { recursive: true })
      writeFileSync(join(control('drain'), 'report.jsonl'), JSON.stringify({ pid }) + '\n')
      // RED: the original cleanup ignores the wait's answer and deletes the root; GREEN: it refuses and names the pid.
      await expect(cleanup(async () => false)).rejects.toThrow(new RegExp(String(pid)))
      expect(existsSync(root)).toBe(true)
    } finally {
      // The child is this test's: end it by the exact pid and wait until the OS agrees, so nothing is left behind.
      try { process.kill(pid) } catch { /* already gone */ }
      expect(await gone(pid)).toBe(true)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the root when supervisor evidence exists but no pid was reported', async () => {
    // The entry writes a supervisor's specification before its first report line can name a pid. An empty pid set makes
    // gone([]) vacuously true, so cleanup must treat these files as an unattributed launch and keep the root, not erase
    // the only evidence of it. This test creates those files only; the pid in their names is never signalled.
    const directory = control('starting')
    const supervisor = 4_000_012_345
    try {
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, `supervisor-${supervisor}.json`), JSON.stringify({ program: NODE,
        argv: [NODE, TARGET, spec('ready', 0)], log: join(logs('starting'), 'starting.log'),
        report: join(directory, `supervisor-${supervisor}.jsonl`), ready: '"event":"ready"', workingDirectory: APP,
        stopRequest: join(directory, `stop-request-${supervisor}`), readyTimeout: 30, stopTimeout: 30 }))
      writeFileSync(join(directory, `supervisor-${supervisor}.jsonl`), '')
      // RED: the original cleanup sees no pid, gone([]) is true, and removes the root; GREEN: it refuses, names the
      // unattributed supervisor files, and keeps the root.
      await expect(cleanup()).rejects.toThrow(/but no pid was reported/)
      expect(existsSync(root)).toBe(true)
      expect(existsSync(join(directory, `supervisor-${supervisor}.json`))).toBe(true)
    } finally {
      // No process was created here, so there is nothing to end; remove only this test's synthetic root.
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe.runIf(WINDOWS)('the exclusive operation handle', () => {
  it('keeps one real cross-process holder and reports a second caller as busy', async () => {
    mkdirSync(control('superagent'), { recursive: true })
    const lock = join(control('superagent'), 'operation.lock')
    const first = spawn(BRIDGE, ['service', 'hold', lock, '30'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    await new Promise<void>(done => first.stdout!.once('data', () => done()))
    const second = bridge('service', 'hold', lock, '1')
    expect(second.code).toBe(1)
    expect(second.text).toContain('"error":"busy"')
    // The CLI meets the same refusal and exits 1; it does not queue as another start.
    expect(await run('status', '--profile', 'superagent'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Another dsh-superagent control operation is in progress') })
    first.kill()
    await wait(500)
  }, 60_000)

  it('releases the handle when its owner dies, and an orphan file is not a lock', async () => {
    mkdirSync(control('superagent'), { recursive: true })
    const lock = join(control('superagent'), 'operation.lock')
    const holder = spawn(BRIDGE, ['service', 'hold', lock, '30'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    await new Promise<void>(done => holder.stdout!.once('data', () => done()))
    expect(bridge('service', 'hold', lock, '1')).toMatchObject({ code: 1 })
    // The owner is ended abruptly: the OS closing its handles is the only release the design relies on.
    holder.kill('SIGKILL')
    await wait(1_000)
    expect(existsSync(lock)).toBe(true)
    const after = bridge('service', 'hold', lock, '1')
    expect(after.code).toBe(0)
    expect(after.text).toContain('"held":true')
    // A leftover file with no holder is still there, and the CLI must not read it as a held lock.
    const status = await run('status', '--profile', 'superagent')
    expect(status.stderr).not.toContain('control operation is in progress')
    expect(existsSync(lock)).toBe(true)
  }, 60_000)
  it('refuses a second link at the lock name, and leaves the other name untouched', async () => {
    mkdirSync(control('superagent'), { recursive: true })
    const lock = join(control('superagent'), 'operation.lock')
    const sentinel = join(root, 'sentinel.txt')
    writeFileSync(sentinel, 'not a lock\n')
    // A real hard link: the lock name and the sentinel are one file with two names, so holding the lock would hold a file
    // this profile never made, and deleting or writing it would change the other name too.
    linkSync(sentinel, lock)
    const held = bridge('service', 'hold', lock, '1')
    expect(held.code).toBe(3)
    expect(held.text).toContain('"error":"lock-entry"')
    expect(held.text).toContain('has 2 links')
    // The CLI refuses with that reason rather than reporting a busy operation it did not measure, and writes nothing.
    const status = await run('status', '--profile', 'superagent')
    expect(status).toMatchObject({ code: 1, stderr: expect.stringContaining('has 2 links') })
    expect(readFileSync(sentinel, 'utf8')).toBe('not a lock\n')
    expect(existsSync(lock)).toBe(true)
  }, 60_000)

  it('refuses a reparse point at the lock name, without locking through it', async () => {
    mkdirSync(control('superagent'), { recursive: true })
    const lock = join(control('superagent'), 'operation.lock')
    const target = join(root, 'elsewhere')
    mkdirSync(target)
    // A junction needs no privilege. It is a real reparse point, so a lock "on" it would lock a directory somewhere else.
    symlinkSync(target, lock, 'junction')
    const held = bridge('service', 'hold', lock, '1')
    expect(held.code).toBe(3)
    expect(held.text).toContain('"error":"lock-entry"')
    expect(held.text).toContain('is a reparse point')
    const status = await run('status', '--profile', 'superagent')
    expect(status).toMatchObject({ code: 1, stderr: expect.stringContaining('is a reparse point') })
    // The junction itself is still there and still a reparse point: nothing was replaced or followed.
    expect(JSON.parse(bridge('identify', lock).text).reparse).toBe(true)
  }, 60_000)
})

describe.runIf(WINDOWS)('process identity', () => {
  it('never signals a different process that holds the recorded pid, and clears the record of one that is gone', async () => {
    const other = spawn(NODE, ['-e', 'setTimeout(() => {}, 180000)'], { stdio: 'ignore', detached: true, windowsHide: true })
    other.unref()
    const pid = other.pid!
    await wait(400)
    expect(alive(pid)).toBe(true)
    const described = JSON.parse(bridge('service', 'describe', String(pid)).text) as { creation: string; exe: string; identity: string }
    mkdirSync(control('superagent'), { recursive: true })
    // Same pid and image, different creation time: that is exactly what a reused pid looks like to this design. The live
    // process is never signalled, and — because it is alive and cannot be proven to be this service — the record is kept
    // and the stop is refused. Clearing it here would report a successful stop for a process that is still running.
    const last = described.creation.slice(-1)
    const creation = `${described.creation.slice(0, -1)}${last === '0' ? '1' : '0'}`
    writeFileSync(record('superagent'), JSON.stringify({ pid, creation, exe: described.exe, identity: described.identity,
      entry: CLI, generation: 'not-this-service' }) + '\n')
    const stopped = await run('stop', '--profile', 'superagent', '--url', 'http://127.0.0.1:9', '--stop-timeout', '3')
    expect(stopped.code).toBe(1)
    expect(alive(pid)).toBe(true)
    expect(existsSync(record('superagent'))).toBe(true)
    expect(existsSync(marker('superagent'))).toBe(false)
    other.kill()
    // A record naming a pid the OS does not have is cleared, and nothing is signalled or waited on: that is the one case
    // this entry can prove by itself, and it stays a clean stop.
    writeFileSync(record('superagent'), JSON.stringify({ pid: 999_999_999, creation: '0', exe: described.exe,
      identity: described.identity, entry: CLI, generation: 'gone' }) + '\n')
    expect(await run('stop', '--profile', 'superagent', '--url', 'http://127.0.0.1:9', '--stop-timeout', '2'))
      .toMatchObject({ code: 0 })
    expect(existsSync(record('superagent'))).toBe(false)
  }, 90_000)

  it('does not take a plugin-shaped command with the same profile for the service', async () => {
    // A real process whose command line is a `dsh plugin` subcommand of this profile. The Windows path has no command
    // scan at all, so it is not listed: listing comes only from this profile's own record and supervisor reports.
    const plugin = spawn(NODE, ['-e', 'setTimeout(() => {}, 120000)', 'plugin', '--profile', 'superagent', 'add', 'link:/x'],
      { stdio: 'ignore', detached: true, windowsHide: true })
    plugin.unref()
    await wait(400)
    expect(alive(plugin.pid!)).toBe(true)
    const status = await run('status', '--profile', 'superagent', '--url', 'http://127.0.0.1:9')
    expect(status.code).toBe(1)
    expect(JSON.parse(status.stdout).pids).toEqual([])
    plugin.kill()
  }, 60_000)

  it('records the started pid with its creation time, image, file identity, entry and generation', async () => {
    const port = await freePort()
    expect((await start('superagent', `http://127.0.0.1:${port}`, 'ready', port)).code).toBe(0)
    const written = JSON.parse(readFileSync(record('superagent'), 'utf8')) as Record<string, unknown>
    const described = JSON.parse(bridge('service', 'describe', String(written.pid)).text) as Record<string, unknown>
    expect(written).toMatchObject({ pid: described.pid, creation: described.creation, exe: described.exe, identity: described.identity })
    // A FILETIME tick count is emitted as a string: about 1.3e17 exceeds what a JS number can hold exactly.
    expect(String(written.creation)).toMatch(/^\d{15,}$/)
    expect(written.entry).toBe(CLI)
    expect(String(written.generation)).toMatch(/^\d+-\d+$/)
  }, 90_000)

  it('refuses to choose between two live instances of one profile, and writes no stop marker', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    expect(JSON.parse((await run('status', '--profile', 'superagent', '--url', url)).stdout).pids).toHaveLength(1)
    // A second supervisor for the same profile, created the way the entry creates one: a detached image with its own
    // private console, a real Job, and a real fixture target. Its target needs no HTTP server to be a second instance.
    const secondSpec = join(control('superagent'), 'supervisor-raced.json')
    const secondReport = join(control('superagent'), 'supervisor-raced.jsonl')
    const secondLog = join(root, 'logs', 'superagent', 'raced.log')
    mkdirSync(join(root, 'logs', 'superagent'), { recursive: true })
    writeFileSync(secondLog, '')
    writeFileSync(secondSpec, JSON.stringify({ program: NODE, argv: [NODE, TARGET, spec('ready', 0)], log: secondLog,
      report: secondReport, ready: '"event":"ready"', workingDirectory: APP,
      stopRequest: join(control('superagent'), 'stop-request-raced'), readyTimeout: 30, stopTimeout: 30 }))
    // The same image and the same entry the CLI uses: the bridge spawns it detached so it owns a private console.
    const raced = bridge('service', 'spawn', secondSpec)
    expect(raced.code).toBe(0)
    expect(Number(JSON.parse(raced.text).supervisor)).toBeGreaterThan(0)
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (existsSync(secondReport) && readFileSync(secondReport, 'utf8').includes('"target":')) break
      await wait(100)
    }
    // Two real targets, each with its own supervisor: the CLI must refuse to choose, and must not write a marker.
    const listed = JSON.parse((await run('status', '--profile', 'superagent', '--url', url)).stdout).pids as number[]
    expect(listed).toHaveLength(2)
    const stopped = await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '5')
    expect(stopped).toMatchObject({ code: 1, stderr: expect.stringContaining('Multiple dsh-superagent processes found') })
    expect(existsSync(marker('superagent'))).toBe(false)
    // Both are still running: a refusal is not a partial stop.
    for (const pid of listed) expect(alive(pid)).toBe(true)
  }, 120_000)
})

describe.runIf(WINDOWS)('background lifetime', () => {
  it('leaves the started fixture running after the command that started it has exited', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    expect(pid).toBeGreaterThan(0)
    expect(alive(pid)).toBe(true)
    expect((await run('status', '--profile', 'superagent', '--url', url)).code).toBe(0)
  }, 90_000)

  it('gives the supervisor a private console that contains only its own process, then the target', async () => {
    const port = await freePort()
    expect((await start('superagent', `http://127.0.0.1:${port}`, 'ready', port)).code).toBe(0)
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    // The console was allocated, and before the target existed its only member was the supervisor itself.
    expect(report).toContain('"console":true')
    const before = /"membersBefore":\[([^\]]*)\]/.exec(report)?.[1] ?? ''
    const early = before.split(',').filter(Boolean).map(Number)
    expect(early).toHaveLength(1)
    const supervisor = JSON.parse(report.split('\n').find(line => line.includes('"membersBefore"'))!).pid as number
    expect(early[0]).toBe(supervisor)
    // The target joined the Job before it was resumed, and the one-member console is what the stop path verifies.
    expect(report).toContain('"job":true')
    const after = /"membersAfter":\[([^\]]*)\]/.exec(report)?.[1] ?? ''
    expect(after.split(',').filter(Boolean).map(Number)).toEqual([supervisor])
  }, 90_000)
})

describe.runIf(WINDOWS)('readiness and the four exits', () => {
  it('reports a ready service as 0 from both start and status', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const status = await run('status', '--profile', 'superagent', '--url', url)
    expect(status.code).toBe(0)
    expect(JSON.parse(status.stdout)).toMatchObject({ health: { runtime: 'ready' }, manually_stopped: false })
  }, 90_000)

  it('exits 2 for a component error a restart does not fix, and prints what it reports', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const started = await start('superagent', url, 'ready', port, 30, componentError)
    expect(started).toMatchObject({ code: 2,
      stdout: expect.stringContaining('github reports an error, which a restart does not fix: bad token') })
    const status = await run('status', '--profile', 'superagent', '--url', url)
    expect(status.code).toBe(2)
    expect(JSON.parse(status.stdout)).toMatchObject({ errors: { github: 'bad token' } })
  }, 90_000)

  it('exits 3 while the service waits for setup, from status and from start', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect(await start('superagent', url, 'ready', port, 30, waiting)).toMatchObject({ code: 3,
      stdout: expect.stringContaining('dsh-superagent is waiting for setup: The GitHub Source names no repository.') })
    expect((await run('status', '--profile', 'superagent', '--url', url)).code).toBe(3)
  }, 90_000)

  it('times out a start whose target exists but never becomes ready, and leaves it running', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const answer = await run('start', '--profile', 'superagent', '--url', url, '--timeout', '3',
      '--test-target', TARGET, '--test-argument', spec('silent', port))
    expect(answer).toMatchObject({ code: 1, stderr: expect.stringContaining('Startup health check timed out') })
    const pid = recordedPid('superagent')
    expect(pid).toBeGreaterThan(0)
    expect(alive(pid)).toBe(true)
  }, 90_000)

  it('answers an argument error with 2 and a usage line, which is not a component error', async () => {
    expect(await run('start', '--timeout', '0')).toMatchObject({ code: 2, stderr: expect.stringContaining('usage:') })
    expect(await run('start', '--profile', 'bad name')).toMatchObject({ code: 2, stderr: expect.stringContaining('usage:') })
    expect(await run('frobnicate')).toMatchObject({ code: 2, stderr: expect.stringContaining('usage:') })
    expect(await run('start', '--stop-timeout', '-1')).toMatchObject({ code: 2, stderr: expect.stringContaining('usage:') })
  }, 60_000)

  it('refuses a start while nothing serves the profile but something answers at its URL', async () => {
    const url = await answering(ready)
    expect(await run('start', '--profile', 'superagent', '--url', url, '--timeout', '5',
      '--test-target', TARGET, '--test-argument', spec('ready', 0)))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('An existing orchestrator answers at this URL') })
    expect(recordedPid('superagent')).toBe(0)
  }, 90_000)
})

describe.runIf(WINDOWS)('stopping', () => {
  it('drains the target through its own console group and reports the stop', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20'))
      .toMatchObject({ code: 0, stdout: expect.stringContaining('Automatic recovery is paused') })
    expect(await gone(pid)).toBe(true)
    expect(existsSync(record('superagent'))).toBe(false)
    expect(existsSync(marker('superagent'))).toBe(true)
  }, 90_000)

  it('keeps the target and the supervisor when a graceful stop times out, with no forced kill', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ignore', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const began = Date.now()
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '3'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(Date.now() - began).toBeGreaterThanOrEqual(2_500)
    expect(alive(pid)).toBe(true)
    // A timeout is not a stop: the record stays, recovery stays off, and the supervisor reports the contract's request.
    expect(existsSync(record('superagent'))).toBe(true)
    expect(existsSync(marker('superagent'))).toBe(true)
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    expect(report).toContain('"requested":"ctrl-c"')
    expect(report).toContain('"event":0')
    expect(report).toContain('"group":0')
    expect(report).toContain('"sent":true')
    // The contract's event is CTRL_C_EVENT, so a substitution by Ctrl+Break must be visible as a different event.
    expect(report).not.toContain('"requested":"ctrl-break"')
    // A timed-out drain never reports success: there is no `drained:true` in this report.
    expect(report).not.toContain('"drained":true')
    // The target's own record proves which console event reached it: SIGINT, and it ignored exactly that one.
    const log = readdirSync(logs('superagent')).map(name => readFileSync(join(logs('superagent'), name), 'utf8')).join('')
    expect(log).toContain('"signal":"SIGINT"')
    expect(log).toContain('"event":"ignored"')
  }, 120_000)

  it('drains a target that started a child of its own, so the whole own subtree is gone', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'child', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
    // The child recorded its own SIGINT and exit, which is what makes "the job drained" an observation rather than a claim.
    const text = readdirSync(logs('superagent')).map(name => readFileSync(join(logs('superagent'), name), 'utf8')).join('')
    expect(text).toContain('"event":"childExit"')
    expect(text.match(/"role":"child"[^\n]*"signal":"SIGINT"/) ?? []).toHaveLength(1)
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    // Both members were in the Job when the request was sent, and the drain decision carries its witness.
    expect(report).toContain('"requested":"ctrl-c"')
    const witness = JSON.parse(/"witness":(\[[^\]]*\])/.exec(report)?.[1] ?? '[]') as { alive: boolean }[]
    expect(witness.length).toBeGreaterThanOrEqual(2)
    for (const member of witness) expect(member.alive).toBe(false)
  }, 120_000)

  it('keeps a target and its child when both ignore the event, and reports no drain', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'child-ignore', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const childPid = fixturePid(logs('superagent'), 'child')
    expect(childPid).toBeGreaterThan(0)
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '3'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    // Both console members recorded the contract event and ignored it; neither was killed to make the stop succeed.
    expect(alive(pid)).toBe(true)
    expect(alive(childPid)).toBe(true)
    const log = readdirSync(logs('superagent')).map(name => readFileSync(join(logs('superagent'), name), 'utf8')).join('')
    expect(log).toContain('"event":"ignored"')
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    expect(report).not.toContain('"drained":true')
  }, 120_000)

  it('waits for a Job member that outlives the main target, instead of reporting a drain when the main pid ends', async () => {
    // A detached child leaves libuv's own kill-on-close Job, so it survives its parent's exit while still being a member
    // of the supervisor's Job. It is measured not to be a console member, so this case is about the Job wait: the main
    // pid ends first, and the supervisor must report that fact, keep the Job open, and never call it a drain.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'child-detached', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const childPid = fixturePid(logs('superagent'), 'child')
    expect(childPid).toBeGreaterThan(0)
    // The main target is this test's own process, described before it is ended: no kill by image, no tree.
    const described = JSON.parse(bridge('service', 'describe', String(pid)).text) as { creation: string }
    expect(described.creation).toBeTruthy()
    process.kill(pid)
    expect(await gone(pid)).toBe(true)
    // The supervisor now has a Job with one member and no main target. It says so in its own report, and it stays.
    const reportPath = join(control('superagent'),
      readdirSync(control('superagent')).find(name => name.endsWith('.jsonl'))!)
    const deadline = Date.now() + 15_000
    let report = ''
    while (Date.now() < deadline) {
      report = readFileSync(reportPath, 'utf8')
      if (report.includes('"mainExited"')) break
      await wait(100)
    }
    expect(report).toContain('"mainExited"')
    expect(report).not.toContain('"drained":true')
    expect(alive(childPid)).toBe(true)
    // A stop now cannot reach that detached member through the console, so it must time out rather than claim a drain.
    // The wait is on the supervisor, not the dead main pid, which is the state this case exists to pin down.
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '3'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(readFileSync(reportPath, 'utf8')).not.toContain('"drained":true')
    expect(alive(childPid)).toBe(true)
  }, 120_000)

  it('waits for a child that ends after its own delay, and reports the drain only once it is gone', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await run('start', '--profile', 'superagent', '--url', url, '--timeout', '30',
      '--test-target', TARGET, '--test-argument', JSON.stringify({ mode: 'child-delayed', port, childDelayMs: 1500 })))
      .code).toBe(0)
    const pid = recordedPid('superagent')
    const childPid = fixturePid(logs('superagent'), 'child')
    const began = Date.now()
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    // The child's own delay is 1.5 s, so a drain decided before it could have ended is not this case.
    expect(Date.now() - began).toBeGreaterThanOrEqual(1_200)
    expect(await gone(pid)).toBe(true)
    expect(await gone(childPid)).toBe(true)
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    const witness = JSON.parse(/"witness":(\[[^\]]*\])/.exec(report)?.[1] ?? '[]') as { alive: boolean }[]
    expect(witness.length).toBeGreaterThanOrEqual(2)
    for (const member of witness) expect(member.alive).toBe(false)
  }, 120_000)

  it('reads a Job larger than one query buffer as a whole Job, and drains every member it names', async () => {
    // The OS answers a too-small Job buffer with ERROR_MORE_DATA and the true member count (measured with an independent
    // probe: `assigned:140` against a 64-slot buffer — its 70 `ping` children were started with CREATE_NO_WINDOW, so each
    // also brought a conhost.exe into the Job). A supervisor that treated that answer as unverifiable would never stop a
    // large Job; one that read it as the short list would close the Job with members still inside. Both are observable
    // here: this fixture's children inherit one console, so the Job is the supervisor plus 70 pings.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await run('start', '--profile', 'superagent', '--url', url, '--timeout', '60', '--test-target', TARGET,
      '--test-argument', JSON.stringify({ mode: 'many', port, manyChildren: 70 }))).code).toBe(0)
    const pid = recordedPid('superagent')
    const children = manyPids(logs('superagent'))
    expect(children.length).toBe(70)
    // One bridge answer covers all seventy: the same per-pid existence question, asked once rather than seventy times.
    const before = describeAll(children)
    for (const child of children) expect(before.get(child)?.exists).toBe(true)
    // Every console member is the supervisor, the target or a Job member, so the broadcast is allowed and must reach all.
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '30')).toMatchObject({ code: 0 })
    // The drain is observed as one batch and asserted per member: seventy members stay seventy assertions.
    const drained = await awaitGone([pid, ...children])
    expect(drained.get(pid)?.exists).toBe(false)
    for (const child of children) expect(drained.get(child)?.exists).toBe(false)
    const report = readdirSync(control('superagent')).filter(name => name.endsWith('.jsonl'))
      .map(name => readFileSync(join(control('superagent'), name), 'utf8')).join('')
    expect(report).toContain('"requested":"ctrl-c"')
    expect(report).not.toContain('"refused":"job-unverifiable"')
    const witness = JSON.parse(/"witness":(\[[^\]]*\])/.exec(report)?.[1] ?? '[]') as { pid: number; alive: boolean }[]
    // The witness names every member the request covered, and each one is measured dead at the decision.
    expect(witness.length).toBe(children.length + 1)
    for (const member of witness) expect(member.alive).toBe(false)
  }, 180_000)

  it('refuses to broadcast while a console member is outside the Job, and drains once it is gone', async () => {
    // A same-account process can attach to the supervisor's private console (measured: AttachConsole answers true). It is
    // then a console member that is not in the Job, so a whole-console CTRL_C_EVENT would reach a process this supervisor
    // does not own. The supervisor must refuse, keep everything alive, and broadcast only after the outsider is gone.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const reportPath = join(control('superagent'), readdirSync(control('superagent')).find(name => name.endsWith('.jsonl'))!)
    const supervisor = JSON.parse(readFileSync(reportPath, 'utf8').split('\n')
      .find(line => line.includes('"membersBefore"'))!).pid as number
    expect(supervisor).toBeGreaterThan(0)

    // The outsider: FreeConsole, AttachConsole(supervisor), report its own pid, wait. PowerShell is in-box and the helper
    // is this test's own process, ended by its exact pid.
    const helper = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      '$s = @"\nusing System;\nusing System.Runtime.InteropServices;\npublic static class C {\n'
      + '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();\n'
      + '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);\n}\n"@\n'
      + 'Add-Type -TypeDefinition $s\n[void][C]::FreeConsole()\n'
      + '$ok = [C]::AttachConsole([uint32]$env:ATTACH_PID)\n'
      + '@{ attached = $ok; pid = $PID } | ConvertTo-Json -Compress\n'
      + 'while ($true) { Start-Sleep -Milliseconds 500 }'],
    { env: { ...process.env, ATTACH_PID: String(supervisor) }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let answer = ''
    helper.stdout!.setEncoding('utf8')
    helper.stdout!.on('data', chunk => { answer += chunk })
    const attachDeadline = Date.now() + 20_000
    while (Date.now() < attachDeadline && !answer.includes('attached')) await wait(100)
    expect(answer).toContain('"attached":true')
    const outsider = Number(/"pid":(\d+)/.exec(answer)?.[1] ?? 0)
    expect(outsider).toBeGreaterThan(0)

    // The stop now cannot be a whole-console broadcast: it must fail closed, with the outsider named in its own report.
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '4'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(alive(pid)).toBe(true)
    expect(alive(supervisor)).toBe(true)
    expect(alive(outsider)).toBe(true)
    const refused = readFileSync(reportPath, 'utf8')
    expect(refused).toContain('"refused":"console-member-outside-job"')
    expect(refused).toContain(`"foreign":[${outsider}]`)
    expect(refused).not.toContain('"requested":"ctrl-c"')

    // With the outsider gone the same supervisor must be able to serve the next stop: no replacement, no forced kill.
    try { process.kill(outsider) } catch { /* already gone */ }
    expect(await gone(outsider)).toBe(true)
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
    expect(await gone(supervisor)).toBe(true)
    expect(readFileSync(reportPath, 'utf8')).toContain('"drained":true')
  }, 180_000)

  it('stops a profile with no process cleanly and leaves an unrelated process untouched', async () => {
    const unrelated = spawn(NODE, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: true, windowsHide: true })
    unrelated.unref()
    await wait(400)
    expect(await run('stop', '--profile', 'empty', '--url', 'http://127.0.0.1:9', '--stop-timeout', '2'))
      .toMatchObject({ code: 0, stdout: expect.stringContaining('dsh-superagent stopped') })
    expect(alive(unrelated.pid!)).toBe(true)
    unrelated.kill()
  }, 60_000)

  it('does not start a replacement when a restart\'s graceful stop times out, and writes no marker', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ignore', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    expect(await run('restart', '--profile', 'superagent', '--url', url, '--timeout', '10', '--stop-timeout', '3',
      '--test-target', TARGET, '--test-argument', spec('ready', 0)))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(recordedPid('superagent')).toBe(pid)
    expect(alive(pid)).toBe(true)
    // A restart writes no marker, so a timed-out stop leaves recovery on; the fixture is ended by this test's cleanup.
    expect(existsSync(marker('superagent'))).toBe(false)
  }, 120_000)

  it('honours a manual stop marker with --respect-stop, per profile', async () => {
    expect((await run('stop', '--profile', 'one', '--url', 'http://127.0.0.1:9')).code).toBe(0)
    expect(await run('--respect-stop', 'start', '--profile', 'one', '--url', 'http://127.0.0.1:9'))
      .toMatchObject({ code: 0, stdout: expect.stringContaining('Intentional stop is active') })
    expect(JSON.parse((await run('status', '--profile', 'two', '--url', 'http://127.0.0.1:9')).stdout).manually_stopped).toBe(false)
    expect(JSON.parse((await run('status', '--profile', 'one', '--url', 'http://127.0.0.1:9')).stdout).manually_stopped).toBe(true)
  }, 60_000)

  it('restarts a healthy service, with a new pid and no recovery marker left behind', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const first = recordedPid('superagent')
    expect(await run('restart', '--profile', 'superagent', '--url', url, '--timeout', '20', '--stop-timeout', '20',
      '--test-target', TARGET, '--test-argument', spec('ready', port))).toMatchObject({ code: 0 })
    const second = recordedPid('superagent')
    expect(second).toBeGreaterThan(0)
    expect(second).not.toBe(first)
    expect(await gone(first)).toBe(true)
    expect(existsSync(marker('superagent'))).toBe(false)
  }, 120_000)
})

describe.runIf(WINDOWS)('the stop route', () => {
  it('keeps the stop route across a repeat start, so the next stop still reaches the supervisor', async () => {
    // A repeat `start` must not rebuild the record without the route: the old defect wrote a description-only record, and
    // the following stop then had no request file to create and waited until its timeout without signalling anything.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const before = JSON.parse(readFileSync(record('superagent'), 'utf8')) as { stopRequest?: string; generation?: string }
    expect(typeof before.stopRequest).toBe('string')
    expect((await start('superagent', url, 'ready', 0)).code).toBe(0)
    const after = JSON.parse(readFileSync(record('superagent'), 'utf8')) as { stopRequest?: string; generation?: string }
    expect(after.stopRequest).toBe(before.stopRequest)
    expect(after.generation).toBe(before.generation)
    expect(recordedPid('superagent')).toBe(pid)
    // The route works: the stop drains the same supervisor instead of timing out without a request.
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
  }, 120_000)

  it('restores a complete route when the entry that started the service no longer has its record', async () => {
    // The supervisor is not this entry's child: the bridge spawns it as a detached image with its own private console. A
    // record lost by an interrupted entry therefore leaves a live instance whose specification is still on disk, and a
    // later start must recover the route from that specification rather than writing a record it cannot act on.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    rmSync(record('superagent'), { force: true })
    expect((await start('superagent', url, 'ready', 0)).code).toBe(0)
    const written = JSON.parse(readFileSync(record('superagent'), 'utf8')) as { pid?: number; stopRequest?: string }
    expect(written.pid).toBe(pid)
    expect(typeof written.stopRequest).toBe('string')
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
  }, 120_000)

  it('refuses to stop a record with no usable stop route instead of waiting emptily', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const current = JSON.parse(readFileSync(record('superagent'), 'utf8')) as Record<string, unknown>
    delete current.stopRequest
    writeFileSync(record('superagent'), JSON.stringify(current) + '\n')
    // The specification on disk names the route too. A record without one but a live specification with one is a route
    // this entry can still use, so the case removes both: with neither, the only honest answer is a refusal.
    const specification = readdirSync(control('superagent')).find(name => /^supervisor-\d+\.json$/.test(name))!
    const specBody = JSON.parse(readFileSync(join(control('superagent'), specification), 'utf8')) as Record<string, unknown>
    delete specBody.stopRequest
    writeFileSync(join(control('superagent'), specification), JSON.stringify(specBody))
    const began = Date.now()
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '5'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('no usable stop request') })
    // The refusal is immediate: it did not wait out the timeout for a request it never wrote.
    expect(Date.now() - began).toBeLessThan(4_000)
    expect(alive(pid)).toBe(true)
    // A path outside this profile's control is never written through, even when the record names it.
    const foreign = join(root, 'foreign-request')
    writeFileSync(record('superagent'), JSON.stringify({ ...current, stopRequest: foreign }) + '\n')
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '5'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('no usable stop request') })
    expect(existsSync(foreign)).toBe(false)
    expect(alive(pid)).toBe(true)
  }, 120_000)
})

describe.runIf(WINDOWS)('a recorded identity that does not verify', () => {
  /** The record this test's own start wrote, as an object a case may damage one field of. */
  const recordBody = (): Record<string, unknown> => JSON.parse(readFileSync(record('superagent'), 'utf8')) as Record<string, unknown>

  /**
   * Starts the reviewed fixture, damages exactly one field of the record this run wrote, then requires every action that
   * must not act to refuse while the target is still alive, leave the record as it was, write no stop request and no
   * marker. The damage is applied to a record the real OS wrote, so the case is about this entry's own identity judgment
   * rather than about a synthetic description.
   */
  async function refusesWhenDamaged(damage: (body: Record<string, unknown>) => void): Promise<void> {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    expect(pid).toBeGreaterThan(0)
    // The record the fixture's own start wrote is the input; after the damage it still names the live target's pid.
    const damaged = recordBody()
    damage(damaged)
    writeFileSync(record('superagent'), JSON.stringify(damaged) + '\n')
    const routes = readdirSync(control('superagent')).filter(name => name.startsWith('stop-request-'))
    const routeState = routes.map(name => statSync(join(control('superagent'), name)).mtimeMs)

    // A repeat start is refused as well: an identity it cannot verify is not a licence to reuse the record or to write
    // a fresh, apparently-authorized one over it.
    const repeat = await start('superagent', url, 'ready', 0)
    expect(repeat.code).toBe(1)

    const stopped = await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '3')
    expect(stopped.code).toBe(1)
    // Nothing was claimed: the target is alive, the record is still there, no marker exists, and no request appeared.
    expect(alive(pid)).toBe(true)
    expect(existsSync(record('superagent'))).toBe(true)
    expect(existsSync(marker('superagent'))).toBe(false)
    expect(readdirSync(control('superagent')).filter(name => name.startsWith('stop-request-'))).toEqual(routes)
    expect(routes.map(name => statSync(join(control('superagent'), name)).mtimeMs)).toEqual(routeState)
    // The record left behind is the damaged one, byte for byte: neither action repaired it into a plausible record.
    expect(recordBody()).toEqual(damaged)
  }

  it('refuses stop and a repeat start when the record carries no identity, and keeps everything it must', async () => {
    await refusesWhenDamaged(body => { body.identity = null })
  }, 120_000)

  it('refuses stop and a repeat start when the record carries no image', async () => {
    await refusesWhenDamaged(body => { delete body.exe })
  }, 120_000)

  it('refuses stop and a repeat start when the record carries no fixed entry', async () => {
    await refusesWhenDamaged(body => { body.entry = 'scripts/another-entry.mjs' })
  }, 120_000)

  it('refuses stop and a repeat start when the record carries no generation', async () => {
    await refusesWhenDamaged(body => { delete body.generation })
  }, 120_000)

  it('refuses stop when the record names another image than the process the OS describes', async () => {
    await refusesWhenDamaged(body => { body.identity = String(body.identity) + '0' })
  }, 120_000)

  it('still stops a healthy service whose record verifies, as the control for every refusal above', async () => {
    // The control: the same start, no damage, and the same actions succeed. Without it the refusals above could be a
    // service that never stops rather than an identity that is checked.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    expect((await start('superagent', url, 'ready', port)).code).toBe(0)
    const pid = recordedPid('superagent')
    const before = recordBody()
    expect(String(before.identity ?? '')).not.toBe('')
    // A healthy repeat start keeps the record it verified, including the route and the generation a stop depends on.
    expect((await start('superagent', url, 'ready', 0)).code).toBe(0)
    const after = recordBody()
    expect(after.stopRequest).toBe(before.stopRequest)
    expect(after.generation).toBe(before.generation)
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
    expect(existsSync(record('superagent'))).toBe(false)
  }, 120_000)
})

describe.runIf(WINDOWS)('logs', () => {
  it('keeps the newest twenty logs of this profile and never prunes another profile', async () => {
    const port = await freePort()
    mkdirSync(logs('superagent'), { recursive: true })
    mkdirSync(logs('other'), { recursive: true })
    for (let index = 0; index < 25; index++) {
      const file = join(logs('superagent'), `dsh-superagent-superagent-202609010000${String(index).padStart(2, '0')}-1.log`)
      writeFileSync(file, '')
      utimesSync(file, 1_700_000_000 + index, 1_700_000_000 + index)
    }
    for (let index = 0; index < 25; index++) writeFileSync(join(logs('other'), `dsh-superagent-other-202609010000${index}-1.log`), '')
    expect((await start('superagent', `http://127.0.0.1:${port}`, 'ready', port)).code).toBe(0)
    const own = readdirSync(logs('superagent')).filter(name => name.startsWith('dsh-superagent-superagent-'))
    expect(own).toHaveLength(20)
    expect(own).not.toContain('dsh-superagent-superagent-20260901000000-1.log')
    expect(readdirSync(logs('other'))).toHaveLength(25)
  }, 120_000)

  it('segments a running log at the size bound without rewriting it, and never cuts a line', async () => {
    // The old shape of this check pre-made an oversized file and looked at its tail; that is not what the runtime does.
    // Here the target really writes 26 MiB of numbered whole lines, so the supervisor's segmentation crosses the bound
    // twice while it runs, and every retained segment can be checked for size, order and line integrity.
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const started = await run('start', '--profile', 'superagent', '--url', url, '--timeout', '30',
      '--test-target', TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port, bulkLines: 26_624 }))
    expect(started.code).toBe(0)
    const pid = recordedPid('superagent')
    // Wait for the target's own end-of-output record, which is the fact that the bulk body was fully written.
    const deadline = Date.now() + 60_000
    let done = false
    while (Date.now() < deadline) {
      const text = readdirSync(logs('superagent')).map(name => readFileSync(join(logs('superagent'), name), 'utf8')).join('')
      if (text.includes('"event":"bulk-done"')) { done = true; break }
      await wait(200)
    }
    expect(done).toBe(true)
    expect(await run('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).toMatchObject({ code: 0 })
    expect(await gone(pid)).toBe(true)
    const names = readdirSync(logs('superagent')).filter(name => name.startsWith('dsh-superagent-superagent-')).sort()
    // 26 MiB at a 10 MiB bound needs at least three segments; a single truncated file would satisfy neither size nor order.
    expect(names.length).toBeGreaterThanOrEqual(3)
    let total = 0
    let lastNumber = -1
    for (const name of names) {
      const size = statSync(join(logs('superagent'), name)).size
      expect(size).toBeLessThanOrEqual(TEN_MIB)
      total += size
      const text = readFileSync(join(logs('superagent'), name), 'utf8')
      // A rotation happens between whole lines. The target's own events are JSON lines; the bulk body is numbered body
      // lines of 1023 characters plus their newline. Neither may arrive torn, so every complete line is one of the two.
      for (const line of text.split('\n').slice(0, -1))
        expect(line === '' || /^\d{8} x{1014}$/.test(line) || (line.startsWith('{') && line.endsWith('}'))).toBe(true)
      // The numbering increases across the boundary between segments, which a rewrite of a single file cannot show.
      const first = /^(\d{8}) /m.exec(text)
      if (first) { expect(Number(first[1])).toBeGreaterThan(lastNumber); lastNumber = Number(first[1]) }
    }
    expect(total).toBeGreaterThan(TEN_MIB)
    // The retained window keeps the newest segments, so the final line of the whole log is the last line written.
    const newest = names.at(-1)!
    expect(readFileSync(join(logs('superagent'), newest), 'utf8')).toContain('"event":"bulk-done"')
  }, 180_000)
})

describe.runIf(WINDOWS)('the production target', () => {
  it('refuses the installed host when its version does not satisfy engines, without touching engines', async () => {
    // The refusal must come from the version gate, before any process exists. This is only reachable on the production
    // path (no reviewed test target), and this host's real `dsh` is known not to satisfy the range.
    const engines = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).engines.dsh as string
    expect(engines).toBe('^0.2.1-alpha.2')
    const answer = await run('start', '--profile', 'production', '--url', 'http://127.0.0.1:9', '--timeout', '5')
    expect(answer.code).toBe(1)
    expect(answer.stderr).toMatch(/does not satisfy this package's engines|dsh must be on PATH/)
    expect(recordedPid('production')).toBe(0)
    expect(existsSync(join(root, 'logs', 'production'))).toBe(false)
  }, 60_000)
})
