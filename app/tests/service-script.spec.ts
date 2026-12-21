/**
 * Tests for the service entry point. The fifteen targets below are the original POSIX ones and are unchanged: on a
 * POSIX host they run `scripts/dsh-superagent` with stubbed `ps`, `tmux` and `dsh` binaries, exactly as before.
 *
 * On Windows the same fifteen targets are answered by `scripts/dsh-superagent-win.mjs` over the reviewed bridge, against
 * real processes instead of stubbed listings. No target is skipped, renamed or marked todo: what changes on Windows is
 * the observation behind each assertion (a real exclusive handle for the lock, a real private console and Job for the
 * background process, a real pid identity record for "is this the service"), which is exactly what the platform-
 * difference register records. `WINDOWS_BRANCH` is the only switch, and each target names its Windows evidence.
 */
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync }
  from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

const WINDOWS_BRANCH = process.platform === 'win32'
const APP = resolve(import.meta.dirname, '..')
const WIN_CLI = join(APP, 'scripts', 'dsh-superagent-win.mjs')
const WIN_BRIDGE = join(APP, 'lib', 'windows', 'superagent-bridge.exe')
const WIN_TARGET = join(APP, 'tests', 'fixtures', 'windows-process.cjs')

let root: string
let closePidCase: (() => Promise<void>) | undefined
/** Every real fixture process a Windows target started, by the pid its own report named; ended in `afterEach`. */
let fixtures: number[] = []
/** The root the Windows entry writes: this test's own state root, never the checkout's `.artifacts`. */
const winRoot = () => root
const winControl = (profile: string) => join(winRoot(), '.artifacts', 'control', 'profiles', profile)
/** Runs the Windows entry with the temporary state root; a non-zero exit is a value, not a rejection. */
function winRun(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolveRun => execFile(process.execPath, [WIN_CLI, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 120_000,
    // The state root is this test's own `.artifacts` directory, the same layout the POSIX body asserts under `root`;
    // `root` itself stays a scratch directory so the checkout's real `.artifacts` is never named.
    env: { ...process.env, DSH_SUPERAGENT_ARTIFACTS: join(winRoot(), '.artifacts'),
      DSH_SUPERAGENT_PROFILE: '', DSH_SUPERAGENT_URL: '' } },
  (error, stdout, stderr) => resolveRun({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })))
}
/** Lifetime of the one PID-record test, including continuations after Vitest cancels it. */
function winPidCase(caseRoot: string, signal: AbortSignal) {
  const control = join(caseRoot, '.artifacts', 'control', 'profiles', 'superagent')
  const record = () => JSON.parse(readFileSync(join(control, 'service.pid'), 'utf8')) as {
    pid: number; creation: string; entry: string; generation: string
  }
  function launch(args: string[], timeout = 120_000) {
    let outcome: { code: number; stdout: string; stderr: string } | undefined
    const child = execFile(process.execPath, [WIN_CLI, ...args], {
      encoding: 'utf8', windowsHide: true, timeout,
      env: { ...process.env, DSH_SUPERAGENT_ARTIFACTS: join(caseRoot, '.artifacts'),
        DSH_SUPERAGENT_PROFILE: '', DSH_SUPERAGENT_URL: '' },
    }, (error, stdout, stderr) => {
      outcome = { code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr }
    })
    // execFile installs its callback handler first; our close follows the actual stdio closure.
    const done = new Promise<NonNullable<typeof outcome>>((resolve, reject) => {
      child.once('close', () => outcome ? resolve(outcome) : reject(new Error('PID test command closed without an outcome')))
    })
    return { pid: child.pid, done }
  }
  let closing = false
  let first: { pid: number | undefined; url: string } | undefined
  let pending: ReturnType<typeof launch>['done'] | undefined
  let firstRecord: ReturnType<typeof record> | undefined
  async function start(url: string, timeout: number, port: number) {
    signal.throwIfAborted()
    if (closing) throw new Error('PID test no longer admits commands')
    const run = launch(['start', '--profile', 'superagent', '--url', url, '--timeout', String(timeout),
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port })])
    const opening = !first
    first ??= { pid: run.pid, url }
    pending = run.done.then(result => {
      if (opening && result.code === 0) firstRecord = record()
      return result
    })
    return pending
  }
  async function close() {
    closing = true
    // Leave time to surface an explicit failure before the existing 10 s hook budget.
    const deadline = performance.now() + 9_500
    const remaining = () => Math.max(0, Math.floor(deadline - performance.now()))
    async function wait<T>(work: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`PID test did not drain; preserving ${caseRoot}`)), remaining())
        })])
      } finally { clearTimeout(timer) }
    }
    if (pending) await wait(pending)
    if (first) {
      const started = record()
      if (!firstRecord || started.pid !== firstRecord.pid || started.creation !== firstRecord.creation
        || started.generation !== firstRecord.generation) {
        throw new Error(`PID test cannot prove the original service generation; preserving ${caseRoot}`)
      }
      const path = join(control, `supervisor-${first.pid}.jsonl`)
      const report = () => readFileSync(path, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as {
        pid?: number; creation?: string; target?: number; job?: boolean; drained?: boolean; stopped?: boolean; exit?: number
      })
      const rows = report()
      if (!first.pid || started.entry !== WIN_CLI || !started.creation || !started.generation || !Number.isInteger(started.pid) || started.pid <= 0
        || !rows.some(row => Number.isInteger(row.pid) && row.creation)
        || !rows.some(row => row.target === started.pid && row.job === true)) {
        throw new Error(`PID test cannot prove the owned service; preserving ${caseRoot}`)
      }
      const budget = remaining()
      if (budget <= 0) throw new Error(`PID test stop exceeded the cleanup budget; preserving ${caseRoot}`)
      // The real stop entry revalidates the private profile and process identity; never signal a PID from the test.
      const stopped = await wait(launch(['stop', '--profile', 'superagent', '--url', first.url,
        '--stop-timeout', String(Math.min(6, budget / 1000))], budget).done)
      const finalRows = report()
      if (stopped.code !== 0 || !finalRows.some(row => row.drained === true)
        || !finalRows.some(row => row.stopped === true && Number.isInteger(row.exit))) {
        throw new Error(`PID test stop did not confirm native drain; preserving ${caseRoot}: ${stopped.stderr}`)
      }
    }
    rmSync(caseRoot, { recursive: true, force: true })
  }
  return { record, start, close }
}

const winBridge = (...args: string[]): { code: number; text: string } => {
  try { return { code: 0, text: execFileSync(WIN_BRIDGE, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).trim() } }
  catch (error) {
    const out = String((error as { stdout?: string }).stdout ?? '').trim()
    return { code: (error as { status?: number }).status ?? -1, text: out || String((error as { stderr?: string }).stderr ?? '').trim() }
  }
}
/**
 * The OS description of several pids in one bridge process. The answer is positional, so an entry naming another pid is
 * a refusal rather than a value matched up by guesswork, and an entry the bridge could not attribute stays a refusal
 * instead of being read as "gone".
 */
function winDescribeAll(pids: number[]): Map<number, { exists: boolean; exe: string }> {
  const wanted = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))]
  const answer = new Map<number, { exists: boolean; exe: string }>()
  if (wanted.length === 0) return answer
  const listed = winBridge('service', 'describe-many', ...wanted.map(pid => String(pid)))
  if (listed.code !== 0) throw new Error(`the bridge did not describe ${wanted.join(', ')}: ${listed.text}`)
  const entries = (JSON.parse(listed.text) as {
    entries?: { pid?: number; exists?: boolean; exe?: string; unqueryable?: boolean }[] }).entries ?? []
  if (entries.length !== wanted.length)
    throw new Error(`the bridge answered ${entries.length} descriptions for ${wanted.length} pids`)
  entries.forEach((entry, index) => {
    const asked = wanted[index]
    if (asked === undefined || entry.pid !== asked)
      throw new Error(`the bridge described pid ${entry.pid} where ${wanted[index]} was asked`)
    // An entry the bridge could not attribute is a refusal, never "gone"; its image is unknown, so no caller acts on it.
    answer.set(asked, entry.unqueryable === true
      ? { exists: false, exe: '' }
      : { exists: entry.exists === true, exe: String(entry.exe ?? '') })
  })
  return answer
}
const winAlive = (pid: number): boolean => winDescribeAll([pid]).get(pid)?.exists === true
const winRecorded = (profile: string): number => {
  try { return Number(JSON.parse(readFileSync(join(winControl(profile), 'service.pid'), 'utf8')).pid ?? 0) } catch { return 0 }
}
const winWait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
/** Polls until the OS says every pid ended; answers whether all did within the bound. One bridge process per round. */
async function winGone(pids: number | number[], ms = 15_000): Promise<boolean> {
  const wanted = typeof pids === 'number' ? [pids] : pids
  if (wanted.length === 0) return true
  const deadline = Date.now() + ms
  const allGone = (): boolean => {
    const described = winDescribeAll(wanted)
    return wanted.every(pid => described.get(pid)?.exists !== true)
  }
  while (Date.now() < deadline) { if (allGone()) return true; await winWait(100) }
  return allGone()
}
/** The supervisor and target pids named by this state root's own reports: the only pids the cleanup may touch. */
function winReportedPids(): number[] {
  const seen = new Set<number>()
  const profiles = join(winRoot(), '.artifacts', 'control', 'profiles')
  if (!existsSync(profiles)) return []
  for (const profile of readdirSync(profiles)) {
    const directory = join(profiles, profile)
    for (const name of readdirSync(directory).filter(entry => entry.endsWith('.jsonl'))) {
      for (const line of readFileSync(join(directory, name), 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const value = JSON.parse(line) as { pid?: unknown; target?: unknown }
          if (typeof value.pid === 'number') seen.add(value.pid)
          if (typeof value.target === 'number') seen.add(value.target)
        } catch { /* a partial line is not a report */ }
      }
    }
  }
  return [...seen]
}
/** A free loopback port: reserved, then released, so a fixture can bind it. */
const winPort = (): Promise<number> => new Promise((done, fail) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => done(port)) })
  probe.on('error', fail)
})
/** Starts the reviewed fixture through the entry and remembers the pid it recorded. */
async function winStart(profile: string, url: string, mode = 'ready', port = 0, timeout = 30,
  state?: unknown): Promise<{ code: number; stdout: string; stderr: string }> {
  const spec = JSON.stringify(state === undefined ? { mode, port } : { mode, port, state })
  const answer = await winRun('start', '--profile', profile, '--url', url, '--timeout', String(timeout),
    '--test-target', WIN_TARGET, '--test-argument', spec)
  const pid = winRecorded(profile)
  if (pid) fixtures.push(pid)
  return answer
}


let server: Server | undefined
let sleepers: ChildProcess[] = []
const control = (profile: string) => join(root, '.artifacts', 'control', 'profiles', profile)
const program = (name: string, body: string) => writeFileSync(join(root, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
/** Spawn a dummy process whose PID can be listed by the fake ps binary; ignoreInterrupt simulates a hung graceful stop. */
function sleeper(ignoreInterrupt = false): number {
  const [program, args] = ignoreInterrupt ? ['sh', ['-c', 'trap "" INT; exec sleep 60']] as const : ['sleep', ['60']] as const
  const child = spawn(program, [...args], { stdio: 'ignore' })
  sleepers.push(child)
  return child.pid!
}
const service = (pid: number, profile = 'superagent') => `${pid} node node /opt/my tools/dsh --profile ${profile} --no-open`
/** Write active process lines (`pid ucomm args`) for the fake ps binary. Entries prefixed with `after:<pid> ` appear only after that PID exits. */
const processes = (...lines: string[]) => writeFileSync(join(root, 'ps.txt'), lines.map(line => `${line}\n`).join(''))
const started = (...lines: string[]) => writeFileSync(join(root, 'ps-started.txt'), lines.map(line => `${line}\n`).join(''))
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'service script '))
  fixtures = []
  if (WINDOWS_BRANCH) {
    // The Windows branch needs no stubs: the entry drives real OS objects, so only the state root exists here.
    mkdirSync(join(root, '.artifacts'), { recursive: true })
    return
  }
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'bin'))
  copyFileSync(join(import.meta.dirname, '..', 'scripts', 'dsh-superagent'), join(root, 'scripts', 'dsh-superagent'))
  processes()
  program('ps', `list='${root}/ps.txt'; [ -f '${root}/launched' ] && [ -f '${root}/ps-started.txt' ] && list='${root}/ps-started.txt'
want=; while [ $# -gt 0 ]; do [ "$1" = -p ] && want=$2; shift; done
while IFS= read -r line; do
  case "$line" in after:*) dep=\${line#after:}; dep=\${dep%% *}; kill -0 "$dep" 2>/dev/null && continue; line=\${line#after:$dep };; esac
  pid=\${line%% *}; kill -0 "$pid" 2>/dev/null || continue
  if [ -z "$want" ] || [ "$pid" = "$want" ]; then printf '%s\\n' "$line"; fi
done < "$list"`)
  // Log tmux invocations and simulate session creation by outputting the pane PID.
  program('tmux', `for a in "$@"; do printf '%s\\n' "$a"; done >> '${root}/tmux.log'; echo --- >> '${root}/tmux.log'\n`
    + `case "$1" in has-session) exit 1;; new-*) touch '${root}/launched'; cat '${root}/pane';; esac`)
  program('dsh', 'exit 0')
})
afterEach(async () => {
  if (closePidCase) {
    const close = closePidCase
    closePidCase = undefined
    await close()
    return
  }
  server?.close(); server = undefined
  for (const child of sleepers) child.kill()
  sleepers = []
  if (WINDOWS_BRANCH) {
    // Every process this test created is named by its own report; end those, wait for the OS to agree, then remove the
    // root. Nothing is killed by image name, and a pid that was already gone is simply skipped.
    const reported = winReportedPids()
    const described = winDescribeAll(reported)
    for (const pid of reported) {
      const entry = described.get(pid)
      if (entry?.exists !== true) continue
      const exe = entry.exe.toLowerCase()
      if (!exe.endsWith('superagent-bridge.exe') && !exe.endsWith('node.exe')) continue
      try { process.kill(pid) } catch { /* already gone */ }
    }
    await winGone(reported, 10_000)
    for (let attempt = 0; attempt < 40; attempt++) {
      try { rmSync(root, { recursive: true, force: true }); return } catch { await winWait(150) }
    }
  }
  rmSync(root, { recursive: true, force: true })
})
function run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  if (WINDOWS_BRANCH) return winRun(...args)
  return new Promise(resolve => execFile('python3', [join(root, 'scripts', 'dsh-superagent'), ...args],
    { env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, DSH_SUPERAGENT_PROFILE: '', DSH_SUPERAGENT_URL: '' },
      timeout: 20_000 },
    (error, stdout, stderr) => resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })))
}
const READY = { health: { runtime: { state: 'ready', detail: '' } }, setup: { problem: null, feishuProblem: null } }
/** Start a mock HTTP server that returns 503 until tmux launches the service (unless always is true). */
async function answering(state: unknown = READY, always = false): Promise<string> {
  server = createServer((_request, response) => {
    if (!always && !existsSync(join(root, 'launched'))) { response.writeHead(503).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state))
  })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`
}
const status = async (profile: string, url = 'http://127.0.0.1:9') =>
  JSON.parse((await run('status', '--profile', profile, '--url', url)).stdout) as { pids: number[]; manually_stopped: boolean }

it('refuses to stop when two processes serve the profile, before it writes the stop marker', async () => {
  if (WINDOWS_BRANCH) {
    // Two real services of one profile, each through the same bridge entry the Windows start uses, so both have a private
    // console and their own Job, with two distinct supervisors and two distinct targets. `stop` must refuse to choose and
    // write no marker. Neither service needs an HTTP answer: the refusal is about two verified instances, not readiness.
    //
    // Both are spawned before either report is awaited: the refusal is about the state after both exist, and paying one
    // readiness wait in sequence would only add seconds every run. No budget is raised; the case is made cheaper.
    const directory = winControl('superagent')
    mkdirSync(directory, { recursive: true })
    mkdirSync(join(root, '.artifacts', 'logs', 'superagent'), { recursive: true })
    const reports: string[] = []
    for (const tag of [9001, 9002]) {
      const log = join(root, '.artifacts', 'logs', 'superagent', `instance-${tag}.log`)
      writeFileSync(log, '')
      const report = join(directory, `supervisor-${tag}.jsonl`)
      reports.push(report)
      // The spec names must keep the entry's own `supervisor-<digits>.json` shape, so both are found as this profile's.
      const specPath = join(directory, `supervisor-${tag}.json`)
      writeFileSync(specPath, JSON.stringify({ program: process.execPath, argv: [process.execPath, WIN_TARGET,
        JSON.stringify({ mode: 'ready', port: 0 })], log, report, ready: '"event":"ready"', workingDirectory: APP,
        stopRequest: join(directory, `stop-request-${tag}`), readyTimeout: 30, stopTimeout: 30 }))
      expect(winBridge('service', 'spawn', specPath).code).toBe(0)
    }
    const deadline = Date.now() + 30_000
    const reported = (): boolean => reports.every(report =>
      existsSync(report) && readFileSync(report, 'utf8').includes('"target":'))
    while (Date.now() < deadline && !reported()) await winWait(50)
    expect(reported()).toBe(true)
    // The two reports name two distinct live targets, each parented by its own live supervisor: the refusal below is
    // therefore over two real instances, not over one record read twice.
    const facts = reports.map(report => {
      const lines = readFileSync(report, 'utf8').split('\n').filter(line => line.trim())
        .map(line => JSON.parse(line) as { pid?: number; target?: number })
      // A report whose first line names no pid, or that never named a target, is 0 here and fails the assertions below;
      // it is not silently turned into another process's number.
      return { supervisor: Number(lines[0]?.pid ?? 0),
        target: Number(lines.find(line => typeof line.target === 'number')?.target ?? 0) }
    })
    // Two different targets, each named by a different supervisor: a refusal over two entries of one pid would not be the
    // same-profile multi-instance case. The stop below only refuses after `liveInstances` verified each entry's parent
    // and image against the OS, so the evidence for "two real instances" is the refusal itself, not these report lines.
    const [first, second] = facts
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) throw new Error('both supervisors must have reported before the refusal is read')
    expect(first.target).toBeGreaterThan(0)
    expect(second.target).toBeGreaterThan(0)
    expect(first.target).not.toBe(second.target)
    expect(first.supervisor).not.toBe(second.supervisor)
    for (const fact of facts) fixtures.push(fact.target)
    expect(await run('stop', '--profile', 'superagent', '--url', 'http://127.0.0.1:9'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Multiple dsh-superagent processes found') })
    expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
    return
  }
  processes(service(sleeper()), `${sleeper()} node node /opt/dsh --profile=superagent`)
  expect(await run('stop')).toMatchObject({ code: 1, stderr: expect.stringContaining('Multiple dsh-superagent processes found') })
  expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
})
it('keeps a stop per profile', async () => {
  if (WINDOWS_BRANCH) {
    // Each profile has its own control directory, so one profile's marker is invisible to another.
    expect(await run('stop', '--profile', 'one')).toMatchObject({ code: 0,
      stdout: expect.stringContaining('Automatic recovery is paused') })
    expect(await status('one')).toMatchObject({ manually_stopped: true })
    expect(await status('two')).toMatchObject({ manually_stopped: false })
    expect(await run('--respect-stop', 'start', '--profile', 'one'))
      .toMatchObject({ code: 0, stdout: expect.stringContaining('Intentional stop is active') })
    return
  }
  expect(await run('stop', '--profile', 'one')).toMatchObject({ code: 0, stdout: expect.stringContaining('Automatic recovery is paused') })
  expect(await status('one')).toMatchObject({ manually_stopped: true })
  expect(await status('two')).toMatchObject({ manually_stopped: false })
  const skipped = await run('--respect-stop', 'start', '--profile', 'one')
  expect(skipped).toMatchObject({ code: 0, stdout: expect.stringContaining('Intentional stop is active') })
})
it('takes no `dsh plugin` command of the profile for its service', async () => {
  if (WINDOWS_BRANCH) {
    // A real plugin-shaped command line, and no service at all: the Windows path lists nothing, because it never scans
    // command lines — a service is only what this profile's own record and reports name.
    const plugin = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', 'plugin', '--profile', 'superagent',
      'add', 'link:/x'], { stdio: 'ignore', detached: true, windowsHide: true })
    plugin.unref()
    await winWait(400)
    expect(winAlive(plugin.pid!)).toBe(true)
    expect(await status('superagent')).toMatchObject({ pids: [] })
    plugin.kill()
    return
  }
  const service = sleeper()
  processes(`${sleeper()} node node /opt/my tools/dsh plugin --profile superagent add link:/x`,
    `${service} node node /opt/my tools/dsh --profile superagent --no-open`)
  expect(await status('superagent')).toMatchObject({ pids: [service] })
})
it('records the service PID at start, and still refuses a second instance the scan finds', async ({ signal }) => {
  if (WINDOWS_BRANCH) {
    // The record is written from the OS description of the started process, and a second live service of the same
    // profile makes `start` refuse instead of creating another supervisor.
    const fixture = winPidCase(root, signal)
    closePidCase = fixture.close
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    expect((await fixture.start(url, 30, port)).code).toBe(0)
    const pid = fixture.record().pid
    expect(pid).toBeGreaterThan(0)
    const written = fixture.record()
    expect(written).toMatchObject({ pid, entry: WIN_CLI })
    expect(await fixture.start(url, 10, 0))
      .toMatchObject({ code: 0, stdout: expect.stringContaining(`dsh-superagent already running (PID ${pid})`) })
    expect(fixture.record().pid).toBe(pid)
    return
  }
  const url = await answering()
  const pid = sleeper()
  writeFileSync(join(root, 'pane'), `${pid}\n`)
  started(service(pid))
  const start = await run('start', '--url', url, '--timeout', '10')
  expect(start).toMatchObject({ code: 0, stdout: expect.stringContaining(`"pids": [\n    ${pid}\n  ]`) })
  expect(readFileSync(join(control('superagent'), 'service.pid'), 'utf8')).toBe(`${pid}\n`)
  const tmux = readFileSync(join(root, 'tmux.log'), 'utf8').split('---\n').find(call => call.startsWith('new-session'))!.split('\n')
  // The checkout's path, which has a space, is one argument, and the log path inside it is quoted for the shell.
  const checkout = realpathSync(root)
  expect(tmux).toEqual(expect.arrayContaining(['-P', '-F', '#{pane_pid}', '-c', checkout]))
  const log = new RegExp(`>> '${checkout}/\\.artifacts/dsh-superagent-superagent-\\d{8}-\\d{6}-\\d+\\.log' 2>&1$`)
  expect(tmux.find(word => word.startsWith('umask 077; exec '))).toMatch(log)
  const second = sleeper()
  started(service(pid), `${second} node node /opt/dsh --profile superagent`)
  const again = await run('start', '--url', url, '--timeout', '10')
  expect(again).toMatchObject({ code: 1, stderr: expect.stringContaining('Multiple dsh-superagent processes') })
  expect(await status('superagent')).toMatchObject({ pids: [pid, second] })
}, 20_000)
it('waits only for the process it stopped', async () => {
  if (WINDOWS_BRANCH) {
    // Two independent profiles run at once: stopping one must return as soon as that one drained, and must leave the
    // other running. The proof is that the other process is still alive and the stop returned before its own bound.
    const [one, two] = await Promise.all([winPort(), winPort()])
    expect((await winStart('one', `http://127.0.0.1:${one}`, 'ready', one)).code).toBe(0)
    expect((await winStart('two', `http://127.0.0.1:${two}`, 'ready', two)).code).toBe(0)
    const other = winRecorded('two')
    const began = Date.now()
    expect(await run('stop', '--profile', 'one', '--url', `http://127.0.0.1:${one}`, '--stop-timeout', '30'))
      .toMatchObject({ code: 0, stdout: expect.stringContaining('dsh-superagent stopped') })
    expect(Date.now() - began).toBeLessThan(20_000)
    expect(winAlive(other)).toBe(true)
    return
  }
  const pid = sleeper()
  // Another instance shows up once the stopped one ended.
  processes(service(pid), `after:${pid} ${sleeper()} node node /opt/dsh --profile superagent`)
  expect(await run('stop', '--stop-timeout', '5')).toMatchObject({ code: 0, stdout: expect.stringContaining('dsh-superagent stopped') })
}, 20_000)
it('keeps only the newest logs it wrote for the profile', async () => {
  if (WINDOWS_BRANCH) {
    // Logs live under `<state>/logs/<profile>`, and pruning matches this entry's own file names only.
    const port = await winPort()
    const own = join(root, '.artifacts', 'logs', 'superagent')
    const other = join(root, '.artifacts', 'logs', 'other')
    mkdirSync(own, { recursive: true }); mkdirSync(other, { recursive: true })
    for (let index = 0; index < 25; index++) {
      const file = join(own, `dsh-superagent-superagent-20260901000${String(index).padStart(3, '0')}-1.log`)
      writeFileSync(file, '')
      utimesSync(file, 1_700_000_000 + index, 1_700_000_000 + index)
    }
    for (let index = 0; index < 25; index++) writeFileSync(join(other, `dsh-superagent-other-20260901000${index}-1.log`), '')
    expect((await winStart('superagent', `http://127.0.0.1:${port}`, 'ready', port)).code).toBe(0)
    const kept = readdirSync(own).filter(name => name.startsWith('dsh-superagent-superagent-'))
    expect(kept).toHaveLength(20)
    expect(kept).not.toContain('dsh-superagent-superagent-20260901000000-1.log')
    expect(readdirSync(other)).toHaveLength(25)
    return
  }
  const url = await answering()
  const pid = sleeper()
  writeFileSync(join(root, 'pane'), `${pid}\n`)
  started(service(pid))
  mkdirSync(join(root, '.artifacts'), { recursive: true })
  for (const profile of ['superagent', 'other']) for (let index = 0; index < 25; index++) {
    const log = join(root, '.artifacts', `dsh-superagent-${profile}-20260901-0000${String(index).padStart(2, '0')}-1.log`)
    writeFileSync(log, '')
    utimesSync(log, 1_700_000_000 + index, 1_700_000_000 + index)
  }
  writeFileSync(join(root, '.artifacts', 'dsh-superagent-20260901-000000-1.log'), '')
  expect(await run('start', '--url', url, '--timeout', '10')).toMatchObject({ code: 0 })
  const logs = readdirSync(join(root, '.artifacts'))
  const own = logs.filter(name => name.startsWith('dsh-superagent-superagent-')).sort()
  expect(own).toHaveLength(20)
  // The oldest went; the new one stays, with the newest earlier ones. Another profile's logs and older names stay.
  expect(own).not.toContain('dsh-superagent-superagent-20260901-000000-1.log')
  expect(own.filter(name => !name.startsWith('dsh-superagent-superagent-20260901-'))).toHaveLength(1)
  expect(logs.filter(name => name.startsWith('dsh-superagent-other-'))).toHaveLength(25)
  expect(logs).toContain('dsh-superagent-20260901-000000-1.log')
}, 20_000)
it('reports a service whose Feishu bot setup could not check as running, and reads an answer with keys missing', async () => {
  if (WINDOWS_BRANCH) {
    // The service is a real fixture; the three health shapes come from the fixture's own loopback server, so the exits
    // are decided by the same tolerant reading the POSIX script uses.
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    const feishu = { health: { runtime: { state: 'ready', detail: '' }, feishu: { state: 'paused', detail: '' } },
      setup: { problem: null, feishuProblem: { code: 'feishuNoBot', detail: 'No bot' } } }
    expect((await winStart('superagent', url, 'ready', port, 30, feishu)).code).toBe(0)
    expect((await run('status', '--profile', 'superagent', '--url', url)).code).toBe(0)
    // A body with the runtime entry but no other key is still a healthy answer.
    expect((await winRun('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).code).toBe(0)
    expect((await winStart('superagent', url, 'ready', port, 30,
      { health: { runtime: { state: 'ready' } } })).code).toBe(0)
    expect((await run('status', '--profile', 'superagent', '--url', url)).code).toBe(0)
    // A runtime that reports an error is not a running service. The bound is short because this start can only end in
    // that refusal: the fixture answers 200 with an error runtime, so readiness is never reached.
    expect((await winRun('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).code).toBe(0)
    expect((await winStart('superagent', url, 'ready', port, 3,
      { health: { runtime: { state: 'error' } } })).code).toBe(1)
    return
  }
  processes(service(sleeper()))
  const feishu = { health: { runtime: { state: 'ready', detail: '' }, feishu: { state: 'paused', detail: '' } },
    setup: { problem: null, feishuProblem: { code: 'feishuNoBot', detail: 'No bot' } } }
  expect(await run('status', '--url', await answering(feishu, true))).toMatchObject({ code: 0 })
  server!.close()
  expect(await run('status', '--url', await answering({ health: { runtime: { state: 'ready' } } }, true))).toMatchObject({ code: 0 })
  server!.close()
  expect(await run('status', '--url', await answering({ health: { runtime: { state: 'error' } } }, true))).toMatchObject({ code: 1 })
}, 20_000)
it('exits 2 while a part such as a Source reports an error, which a restart does not fix, and prints what it reports', async () => {
  if (WINDOWS_BRANCH) {
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    const github = { health: { runtime: { state: 'ready', detail: '' }, github: { state: 'error', detail: 'bad token' } }, setup: {} }
    const started = await winStart('superagent', url, 'ready', port, 30, github)
    expect(started).toMatchObject({ code: 2,
      stdout: expect.stringContaining('github reports an error, which a restart does not fix: bad token') })
    const checked = await run('status', '--profile', 'superagent', '--url', url)
    expect(checked.code).toBe(2)
    expect(JSON.parse(checked.stdout)).toMatchObject({ errors: { github: 'bad token' } })
    return
  }
  processes(service(sleeper()))
  const github = { health: { runtime: { state: 'ready', detail: '' }, github: { state: 'error', detail: 'bad token' } }, setup: {} }
  const url = await answering(github, true)
  const checked = await run('status', '--url', url)
  expect(checked.code).toBe(2)
  expect(JSON.parse(checked.stdout)).toMatchObject({ errors: { github: 'bad token' } })
  expect(await run('start', '--url', url, '--timeout', '10'))
    .toMatchObject({ code: 2, stdout: expect.stringContaining('github reports an error, which a restart does not fix: bad token') })
}, 20_000)
it('exits 3 while the service waits for setup, from status and from start, which a restart does not fix', async () => {
  if (WINDOWS_BRANCH) {
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    const waiting = { health: { runtime: { state: 'paused', detail: '' } },
      setup: { problem: { code: 'repositoryUnset', detail: 'The GitHub Source names no repository.' }, feishuProblem: null } }
    expect(await winStart('superagent', url, 'ready', port, 30, waiting)).toMatchObject({ code: 3,
      stdout: expect.stringContaining('waiting for setup: The GitHub Source names no repository.') })
    expect((await run('status', '--profile', 'superagent', '--url', url)).code).toBe(3)
    return
  }
  processes(service(sleeper()))
  const waiting = { health: { runtime: { state: 'paused', detail: '' } },
    setup: { problem: { code: 'repositoryUnset', detail: 'The GitHub Source names no repository.' }, feishuProblem: null } }
  const url = await answering(waiting, true)
  expect(await run('status', '--url', url)).toMatchObject({ code: 3 })
  expect(await run('start', '--url', url, '--timeout', '10'))
    .toMatchObject({ code: 3, stdout: expect.stringContaining('waiting for setup: The GitHub Source names no repository.') })
}, 20_000)
it('restarts the service, and a restart whose graceful stop timed out does not keep recovery off', async () => {
  if (WINDOWS_BRANCH) {
    // A healthy restart drains the first fixture and starts a second one; no marker is written, and the record names the
    // new pid. A fixture that ignores the console event makes the stop time out, and a restart must then not start one.
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    expect((await winStart('superagent', url, 'ready', port)).code).toBe(0)
    const first = winRecorded('superagent')
    expect(await winRun('restart', '--profile', 'superagent', '--url', url, '--timeout', '20', '--stop-timeout', '20',
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port }))).toMatchObject({ code: 0 })
    const second = winRecorded('superagent')
    fixtures.push(second)
    expect(second).toBeGreaterThan(0)
    expect(second).not.toBe(first)
    expect(await winGone(first)).toBe(true)
    expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
    // An ignoring target: the restart's stop times out, the old pid keeps running, and no replacement appears.
    expect((await winRun('stop', '--profile', 'superagent', '--url', url, '--stop-timeout', '20')).code).toBe(0)
    expect((await winStart('superagent', url, 'ignore', port)).code).toBe(0)
    const stubborn = winRecorded('superagent')
    expect(await winRun('restart', '--profile', 'superagent', '--url', url, '--timeout', '10', '--stop-timeout', '3',
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port })))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(winRecorded('superagent')).toBe(stubborn)
    expect(winAlive(stubborn)).toBe(true)
    expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
    return
  }
  const url = await answering()
  const old = sleeper(), pid = sleeper()
  processes(service(old))
  writeFileSync(join(root, 'pane'), `${pid}\n`)
  started(service(pid))
  const restarted = await run('restart', '--url', url, '--timeout', '10', '--stop-timeout', '5')
  expect(restarted).toMatchObject({ code: 0, stdout: expect.stringContaining('dsh-superagent stopped.') })
  expect(restarted.stdout).not.toContain('Automatic recovery is paused')
  expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
  expect(readFileSync(join(control('superagent'), 'service.pid'), 'utf8')).toBe(`${pid}\n`)
  // A service that does not stop in time is left running, and the next check may restart it.
  rmSync(join(root, 'launched'))
  processes(service(sleeper(true)))
  expect(await run('restart', '--url', url, '--timeout', '10', '--stop-timeout', '1'))
    .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
  expect(await status('superagent')).toMatchObject({ manually_stopped: false })
}, 20_000)
it('refuses a second control operation while one holds the profile\'s lock', async () => {
  if (WINDOWS_BRANCH) {
    // A real exclusive handle another process holds, not a flock emulation: the second caller is refused by the OS.
    mkdirSync(control('superagent'), { recursive: true })
    const lock = join(control('superagent'), 'operation.lock')
    const holder = spawn(WIN_BRIDGE, ['service', 'hold', lock, '30'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    sleepers.push(holder)
    await new Promise<void>(done => holder.stdout!.once('data', () => done()))
    expect(await run('status')).toMatchObject({ code: 1,
      stderr: expect.stringContaining('Another dsh-superagent control operation is in progress') })
    holder.kill()
    return
  }
  mkdirSync(control('superagent'), { recursive: true })
  const held = join(root, 'held')
  const holder = spawn('python3', ['-c', `import fcntl, pathlib, time
lock = open(${JSON.stringify(join(control('superagent'), 'operation.lock'))}, 'a')
fcntl.flock(lock, fcntl.LOCK_EX)
pathlib.Path(${JSON.stringify(held)}).touch()
time.sleep(30)`], { stdio: 'ignore' })
  sleepers.push(holder)
  while (!existsSync(held)) await new Promise(resolve => setTimeout(resolve, 50))
  expect(await run('status')).toMatchObject({ code: 1,
    stderr: expect.stringContaining('Another dsh-superagent control operation is in progress') })
}, 20_000)
it('refuses to start a service while no process runs it but something answers at its URL', async () => {
  if (WINDOWS_BRANCH) {
    // A loopback server answers while no service process exists: a duplicate startup is refused, and no fixture starts.
    const url = await answering(READY, true)
    expect(await winRun('start', '--profile', 'superagent', '--url', url, '--timeout', '5',
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port: 0 })))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('An existing orchestrator answers at this URL') })
    expect(winRecorded('superagent')).toBe(0)
    return
  }
  const url = await answering(READY, true)
  expect(await run('start', '--url', url, '--timeout', '5'))
    .toMatchObject({ code: 1, stderr: expect.stringContaining('An existing orchestrator answers at this URL') })
  expect(readFileSync(join(root, 'tmux.log'),
    'utf8').split('---\n').filter(Boolean).map(call => call.split('\n')[0])).toEqual(['has-session'])
}, 20_000)
it('starts the service in a new window of the profile\'s tmux session when the session exists', async () => {
  if (WINDOWS_BRANCH) {
    // Windows has no tmux session, so the equivalent observation is one supervisor per profile: a second `start` while
    // the first runs reports the running pid through the same backend and creates no second supervisor.
    const port = await winPort()
    const url = `http://127.0.0.1:${port}`
    expect((await winStart('superagent', url, 'ready', port)).code).toBe(0)
    const pid = winRecorded('superagent')
    const supervisors = readdirSync(join(root, '.artifacts', 'control', 'profiles', 'superagent'))
      .filter(name => name.endsWith('.jsonl')).length
    expect(await winRun('start', '--profile', 'superagent', '--url', url, '--timeout', '10',
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'ready', port: 0 })))
      .toMatchObject({ code: 0, stdout: expect.stringContaining(`dsh-superagent already running (PID ${pid})`) })
    expect(readdirSync(join(root, '.artifacts', 'control', 'profiles', 'superagent'))
      .filter(name => name.endsWith('.jsonl'))).toHaveLength(supervisors)
    return
  }
  program('tmux', `for a in "$@"; do printf '%s\\n' "$a"; done >> '${root}/tmux.log'; echo --- >> '${root}/tmux.log'\n`
    + `case "$1" in has-session) exit 0;; new-*) touch '${root}/launched'; cat '${root}/pane';; esac`)
  const url = await answering()
  const pid = sleeper()
  writeFileSync(join(root, 'pane'), `${pid}\n`)
  started(service(pid))
  expect(await run('start', '--url', url, '--timeout', '10')).toMatchObject({ code: 0 })
  const calls = readFileSync(join(root, 'tmux.log'), 'utf8').split('---\n').map(call => call.split('\n'))
  expect(calls.find(call => call[0] === 'new-window')).toEqual(expect.arrayContaining(['-t', '=dsh-superagent:']))
  expect(calls.some(call => call[0] === 'new-session')).toBe(false)
}, 20_000)
it('exits 1 when the started service does not answer in time, and leaves its process running', async () => {
  if (WINDOWS_BRANCH) {
    // The fixture reaches ready but serves 503, so the health check never succeeds; the started process stays alive.
    const port = await winPort()
    const answer = await winRun('start', '--profile', 'superagent', '--url', `http://127.0.0.1:${port}`, '--timeout', '3',
      '--test-target', WIN_TARGET, '--test-argument', JSON.stringify({ mode: 'silent', port }))
    expect(answer).toMatchObject({ code: 1, stderr: expect.stringContaining('Startup health check timed out') })
    const pid = winRecorded('superagent')
    expect(pid).toBeGreaterThan(0)
    fixtures.push(pid)
    expect(winAlive(pid)).toBe(true)
    return
  }
  const pid = sleeper()
  writeFileSync(join(root, 'pane'), `${pid}\n`)
  started(service(pid))
  expect(await run('start', '--url', 'http://127.0.0.1:9', '--timeout', '2'))
    .toMatchObject({ code: 1, stderr: expect.stringContaining('Startup health check timed out') })
  expect(() => process.kill(pid, 0)).not.toThrow()
}, 20_000)
it('does not signal a process that took the recorded service PID, and keeps a stop that timed out', async () => {
  if (WINDOWS_BRANCH) {
    // A live process whose identity differs from the record (a different creation time) is never signalled. Because that
    // process is alive and cannot be proven to be this service, the stop is refused and the record is kept: clearing it
    // would report a stop for a process that is still running. Then a real fixture that ignores the console event keeps
    // the stop and its marker.
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: true, windowsHide: true })
    other.unref()
    await winWait(400)
    const described = JSON.parse(winBridge('service', 'describe', String(other.pid)).text) as { creation: string; exe: string; identity: string }
    mkdirSync(control('superagent'), { recursive: true })
    const last = described.creation.slice(-1)
    writeFileSync(join(control('superagent'), 'service.pid'), JSON.stringify({ pid: other.pid,
      creation: `${described.creation.slice(0, -1)}${last === '0' ? '1' : '0'}`, exe: described.exe,
      identity: described.identity, entry: WIN_CLI, generation: 'not-this-service' }) + '\n')
    expect(await run('stop', '--stop-timeout', '2')).toMatchObject({ code: 1 })
    expect(winAlive(other.pid!)).toBe(true)
    expect(existsSync(join(control('superagent'), 'service.pid'))).toBe(true)
    expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(false)
    other.kill()
    rmSync(join(control('superagent'), 'service.pid'), { force: true })
    const port = await winPort()
    expect((await winStart('superagent', `http://127.0.0.1:${port}`, 'ignore', port)).code).toBe(0)
    expect(await run('stop', '--profile', 'superagent', '--url', `http://127.0.0.1:${port}`, '--stop-timeout', '2'))
      .toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
    expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(true)
    return
  }
  mkdirSync(control('superagent'), { recursive: true })
  const other = sleeper()
  processes(`${other} sleep sleep 60`)
  writeFileSync(join(control('superagent'), 'service.pid'), `${other}\n`)
  expect(await run('stop', '--stop-timeout', '1')).toMatchObject({ code: 0 })
  expect(() => process.kill(other, 0)).not.toThrow()
  // A service that does not stop in time keeps the stop, so recovery does not start it again.
  rmSync(join(control('superagent'), 'manually-stopped'))
  processes(service(sleeper(true)))
  expect(await run('stop', '--stop-timeout', '1')).toMatchObject({ code: 1, stderr: expect.stringContaining('Graceful stop timed out') })
  expect(existsSync(join(control('superagent'), 'manually-stopped'))).toBe(true)
}, 20_000)
