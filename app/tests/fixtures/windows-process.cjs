// The reviewed synthetic service target for the Windows operations tests. It is not a plugin, a model loop, or a DSH
// host: it only exercises what the operations backend must do to a real process — report ready, serve the management
// state over loopback HTTP, record the console event that reaches it, and end when asked (or refuse, to test timeouts).
//
// Started by the supervisor, never by the test directly: `process.argv[2]` is the JSON spec below, and the supervisor's
// log is this process's stdout. Every option is fixed by a small vocabulary, so a test can express a state the backend
// must distinguish without any test inventing free-form behavior.
//
//   { "mode": "ready" | "silent" | "ignore" | "child" | "warning" | "child-ignore" | "child-delayed" | "child-detached" | "many" }
//     ready            serves a healthy state and ends on CTRL_C_EVENT after writing its own signal record
//     silent           reaches ready and serves 503, so a readiness timeout is a real one
//     ignore           reaches ready but ignores the console event, so a graceful stop times out
//     child            starts one child in the same console; the parent ends after the event only once that child ended
//     warning          reaches ready and reports a non-runtime error and a setup problem
//     child-ignore     both parent and child ignore the event, so the supervisor must keep waiting and the stop times out
//     child-delayed    both end on the event, the child after a delay, so the supervisor must wait for a late member
//     child-detached   the child is detached: the parent can end first while that Job member lives on, and the detached
//                      child is outside this console (measured), so this mode tests the Job wait, not event arrival
//     many             starts "manyChildren" lightweight children in this console and this Job, so the Job's member list
//                      can exceed a fixed query buffer; each pid is recorded, and the parent stays until the event
//   plus: {"port": 3082, "state": {...}, "childDelayMs": 1000, "generation": "...", "manyChildren": 65} — a `port` of 0
//   means "no server".
//
// The child's own records are the evidence a stop reached the whole subtree. A parent never kills its child: a stop that
// did not reach the child must remain visible as a child that is still alive, not be hidden behind a TerminateProcess.
// CommonJS, because the package is ESM (`"type": "module"`) and this fixture must stay a plain script Node can load
// without a module resolution step: the supervisor starts `node.exe` with this file and one JSON argument.
const { createServer } = require('node:http')
const { spawn } = require('node:child_process')
const { existsSync, writeSync } = require('node:fs')
const { join } = require('node:path')

// Every record is written synchronously to the process's own stdout descriptor, which the supervisor hands it as a pipe.
// An asynchronous write can still be queued when the process ends, and `process.exit` then drops it: the parent's own
// `exit` and `childExit` lines would vanish while the child's (written earlier, by another process) survived. A record
// that may be the only evidence of how a process ended must be at the OS before that process leaves.
const note = line => writeSync(1, line + '\n')
const spec = JSON.parse(process.argv[2])
const mode = spec.mode ?? 'ready'
const port = spec.port ?? 0
const release = spec.release ?? null
const role = spec.role ?? 'parent'

/** The management state a healthy or warning run serves, with the same keys the POSIX script reads. */
const state = spec.state ?? {
  health: { runtime: { state: 'ready', detail: '' } },
  setup: { problem: null, feishuProblem: null },
}
const healthy = mode !== 'warning' && mode !== 'silent'

let server = null
let child = null
let ending = false

/**
 * Ends cleanly: closes the server, records the exit the process is about to take, and only then exits. The exit code is
 * whatever the caller recorded, never a guess: a missing code is left as null so a test cannot read an abnormal end as a
 * graceful zero.
 */
function end(code) {
  if (ending) return
  ending = true
  key('exit', { code: code === null || code === undefined ? null : code })
  server?.close()
  // A null code is never turned into a successful 0: only an explicit number may leave as that code.
  setTimeout(() => process.exit(typeof code === 'number' ? code : 1), 20)
}

function key(name, value = {}) {
  note(JSON.stringify({ event: name, pid: process.pid, role, generation: spec.generation ?? null, ...value }))
}

/** The signal record of one console event, with the generation so a test can tell two runs apart. */
function recordSignal(signal, ignored) {
  key(ignored ? 'ignored' : 'signal', { signal, generation: spec.generation ?? null })
}

// The contract's request is CTRL_C_EVENT, which Node reports as SIGINT. SIGBREAK is recorded too, because an
// implementation that substituted Ctrl+Break must be visible as a different event rather than pass as the contract one.
//
// `ignoring` marks a process that records the event and deliberately stays alive. `child-ignore` means both roles ignore:
// the parent must live on too, because a non-detached child dies with its parent through libuv's own Job, and a child that
// is dead cannot be evidence that an ignored request left a Job member alive.
const ignoring = mode === 'ignore' || mode === 'child-ignore'
const delayed = mode === 'child-delayed' && role === 'child' ? Number(spec.childDelayMs ?? 1500) : 0
// A parent in these modes ends only after its child has ended by itself, so the child is never taken down by the parent's
// exit. The console event still reaches the parent; it just does not end the run before the subtree it owns has ended.
const waitsForChild = role === 'parent' && (mode === 'child' || mode === 'child-delayed')

process.on('SIGINT', () => {
  if (ignoring) { recordSignal('SIGINT', true); return }
  recordSignal('SIGINT', false)
  if (waitsForChild) return
  if (delayed > 0) { setTimeout(() => end(0), delayed); return }
  end(0)
})
process.on('SIGBREAK', () => {
  if (ignoring) { recordSignal('SIGBREAK', true); return }
  recordSignal('SIGBREAK', false)
  if (waitsForChild) return
  end(0)
})
process.on('SIGTERM', () => { recordSignal('SIGTERM', false); if (!waitsForChild) end(0) })

if (role === 'parent' && ['child', 'child-ignore', 'child-delayed', 'child-detached'].includes(mode)) {
  // One reviewed child, a copy of this same script in its own role: it exists to prove that a drain covers the subtree
  // and that a stop which only reached the main pid leaves a Job member alive to be observed. The parent never kills it.
  //
  // Two measured arrangements, and the mode picks the one the case needs:
  //   - non-detached (child, child-ignore, child-delayed): the child inherits this console, so it is a console member and
  //     receives CTRL_C_EVENT,0 (measured: three console members, the child's own SIGINT recorded). It also sits in
  //     libuv's own kill-on-close Job, so it must outlive the parent only when the parent waits for it — which is
  //     exactly what these modes do.
  //   - detached (child-detached): it leaves libuv's Job, survives this parent's exit, and stays in the supervisor's Job;
  //     it is NOT a console member (measured), so this mode is about the Job wait, never about event arrival.
  const detached = mode === 'child-detached'
  const childMode = mode === 'child' ? 'ready' : mode === 'child-detached' ? 'ready' : mode
  child = spawn(process.execPath, [process.argv[1], JSON.stringify({ mode: childMode, port: 0, role: 'child',
    childDelayMs: spec.childDelayMs, generation: `${spec.generation ?? 'x'}-child` })],
  { stdio: ['ignore', 'inherit', 'inherit'], detached })
  // The child's own exit is recorded as the OS reported it: a null code (a signal end) stays null instead of becoming 0.
  child.on('exit', (code, signal) => { key('childExit', { code: code === null ? null : code, signal: signal ?? null }) })
  if (mode === 'child' || mode === 'child-delayed') {
    // The parent ends only after its child has ended by itself. It never kills the child: if the console request did not
    // reach the child, that child must still be observable as alive, which a TerminateProcess here would hide.
    child.on('exit', () => end(0))
  }
}

if (port > 0) {
  server = createServer((request, response) => {
    if (request.url !== '/orchestrator/api/state') { response.writeHead(404).end(); return }
    if (request.headers['x-orchestrator-request'] !== '1') { response.writeHead(400).end(); return }
    if (!healthy) { response.writeHead(503).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state))
  })
  server.listen(port, '127.0.0.1', () => key('ready', { port }))
} else {
  // No server and no release file means nothing else would hold the event loop open, and Node would exit right after
  // printing `ready` — a console signal handler does not keep it alive by itself. One inert interval is the keep-alive.
  key('ready', { port: 0 })
  setInterval(() => {}, 60_000)
}

// `many` starts a fixed number of console and Job members, each recorded by its own pid. The Job's member list then holds
// more processes than one fixed query buffer names, which is what makes a truncated answer observable: the supervisor
// must report the query as unverifiable and keep every member, never read a short list as an empty Job. The members are
// the in-box `ping` on loopback: long-lived, one process each, and small, because this fixture exists to make a Job large,
// not to load the machine. They inherit this console, so they are console members too.
if (mode === 'many') {
  const count = Number(spec.manyChildren ?? 70)
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'ping.exe')
  const spawned = []
  for (let index = 0; index < count; index++) {
    // No `windowsHide`: that flag makes libuv pass CREATE_NO_WINDOW, which gives each child a console of its own (and a
    // conhost.exe process with it). These members must inherit this fixture's console, so they stay on the supervisor's
    // console and in its Job, one process each.
    const kid = spawn(system, ['-n', '600', '127.0.0.1'], { stdio: 'ignore' })
    spawned.push(kid.pid)
  }
  key('many', { children: spawned })
}
if (Number(spec.bulkLines ?? 0) > 0) {
  const count = Number(spec.bulkLines)
  const line = `${'x'.repeat(1023)}\n`
  let written = 0
  const pump = () => {
    while (written < count) {
      const batch = Math.min(256, count - written)
      let text = ''
      for (let index = 0; index < batch; index++) { text += `${String(written + index).padStart(8, '0')} ${line.slice(9)}`; written++ }
      note(text.slice(0, -1))
    }
    key('bulk-done', { lines: count })
  }
  setImmediate(pump)
}

if (release) {
  const timer = setInterval(() => { if (existsSync(release)) { clearInterval(timer); end(0) } }, 25)
}
