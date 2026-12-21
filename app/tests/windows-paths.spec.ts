/**
 * Windows path rules and the resource lifecycle of a failed or early-ended test.
 *
 * The path assertions exercise the platform rule the configuration and docs use, independent of the host the suite
 * runs on: a drive-absolute path is native on Windows, a drive-relative or UNC one names no directory this plugin
 * may use, and documentation keeps forward slashes everywhere. The lifecycle assertions cover the two failure paths
 * the Windows suites need: a Runtime whose asynchronous initialization fails, and a test body that throws after the
 * fixture handed out its resources. Both must end the resources they started, close SQLite, free the state lock and
 * leave a deletable directory, without waiting for an assertion to pass first.
 */
import { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { describe, expect, it, vi } from 'vitest'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { Config, machineOf } from '../src/deployment.ts'
import { agentCredentialHelper, workerGitConfig } from '../src/infra/environment.ts'
import { insideRoot, nativeAbsolute, repoRelative } from '../src/infra/platform.ts'
import { SettingsSchema } from '../src/policy.ts'
import { testMachine } from './fixtures/deployment.ts'
import { startRuntime, type Host } from './fixtures/host.ts'
import { argvAs, WINDOWS } from './fixtures/platform-cli.ts'

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
/** The error a promise failed with; a promise that resolved instead fails this test. */
const failure = (promise: Promise<void>): Promise<Error> => promise.then(
  () => { throw new Error('expected the promise to fail') }, (error: unknown) => error as Error)

describe('native absolute paths', () => {
  it('accepts a drive-absolute path on Windows, and refuses drive-relative, rooted and UNC paths', () => {
    expect(nativeAbsolute('C:\\state', 'win32')).toBe(true)
    expect(nativeAbsolute('C:/state', 'win32')).toBe(true)
    expect(nativeAbsolute('D:\\', 'win32')).toBe(true)
    // A drive-relative path names a directory of whatever drive the process last used, and a rooted path without a
    // drive depends on the drive it runs from: neither can be configured.
    expect(nativeAbsolute('C:state', 'win32')).toBe(false)
    expect(nativeAbsolute('C:', 'win32')).toBe(false)
    expect(nativeAbsolute('\\state', 'win32')).toBe(false)
    // A UNC path names another machine's share, which no deployment setting here identifies.
    expect(nativeAbsolute('\\\\server\\share', 'win32')).toBe(false)
    expect(nativeAbsolute('//server/share', 'win32')).toBe(false)
    expect(nativeAbsolute('relative/state', 'win32')).toBe(false)
    expect(nativeAbsolute('', 'win32')).toBe(false)
  })
  it('keeps every legal POSIX absolute path, and refuses a drive path on another platform', () => {
    expect(nativeAbsolute('/srv/state', 'linux')).toBe(true)
    expect(nativeAbsolute('/', 'linux')).toBe(true)
    expect(nativeAbsolute('relative/state', 'linux')).toBe(false)
    expect(nativeAbsolute('C:\\state', 'linux')).toBe(false)
    // POSIX-form absolute paths already appear in this repository's configuration files and fixtures, so Windows
    // accepts them too; what Windows adds is its own native form.
    expect(nativeAbsolute('/srv/state', 'win32')).toBe(true)
  })
  it('applies the same rule to the configuration the plugin reads', () => {
    expect(() => Config({ stateDir: 'C:relative' })).toThrow()
    expect(() => Config({ stateDir: '\\\\server\\share' })).toThrow()
    expect(() => Config({ stateDir: '//server/share' })).toThrow()
    expect(machineOf(Config({ stateDir: '/srv/state' })).stateDir).toBe('/srv/state')
    if (process.platform === 'win32') expect(machineOf(Config({ stateDir: 'C:\\state' })).stateDir).toBe('C:\\state')
    // The schema reads one configuration file anywhere; the running platform refuses what it cannot address.
    else expect(() => machineOf(Config({ stateDir: 'C:\\state' }))).toThrow('this platform addresses')
  })
  it('writes documentation paths with forward slashes and keeps containment a prefix check on components', () => {
    expect(repoRelative(process.cwd(), join(process.cwd(), 'docs', '007-architecture.md'))).toBe('docs/007-architecture.md')
    expect(insideRoot('/srv/state', '/srv/state/work/prompt.md')).toBe(true)
    expect(insideRoot('/srv/state', '/srv/state')).toBe(true)
    expect(insideRoot('/srv/state', '/srv/state/../outside.md')).toBe(false)
    expect(insideRoot('/srv/state', '/srv/state-other/prompt.md')).toBe(false)
  })
})

/** What the runtime needs from the DSH host before setup resolves: a loopback Web server, one subprocess probe and the Session services. */
function hostContext(options: { workspace: 'fail' | 'work'; stateDir: string; onDispose: () => void; answers: (argv: string[]) => string }) {
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  const subprocess = { spawn: vi.fn((spec: { argv: readonly string[] }) => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: reader(options.answers(argv)), stderr: reader('') } }
  }) }
  const persistence = { flush: vi.fn(async () => {}), open: vi.fn(async () => ({ read: async () => ({ events: [] }), [Symbol.asyncDispose]: async () => {} })) }
  const services = {
    agents: new Map(),
    sessionController: { resolveAgent: vi.fn(async () => ({ error: { code: 'session/not-found' } })) },
    workspaceRegistry: { create: async () => { if (options.workspace === 'fail') throw new Error('workspace unavailable'); return { id: 'workspace' } } },
    sessionPersistence: persistence,
    permissionPresets: { set: () => {} },
    llm: { resolveCallConfig: vi.fn(async (value: unknown) => value) },
    webServer: { host: '127.0.0.1', port: 3082, register: vi.fn(() => options.onDispose) },
    subprocess,
  }
  const ctx = new Context()
  for (const [name, service] of Object.entries(services)) ctx.reflect.provide(name, service)
  return { ctx, subprocess, persistence }
}

/**
 * A Runtime whose setup has already applied the worker environment and registered the management route, and whose
 * asynchronous initialization then fails on the workspace, so `stop()` has real resources to release.
 */
function failingStart(stateDir: string) {
  const cli = stateWithSource(stateDir)
  const before = process.env.GIT_CONFIG_GLOBAL
  let disposed = 0
  const { ctx, persistence } = hostContext({ workspace: 'fail', stateDir, onDispose: () => { disposed++ }, answers: argv => {
    if (argv.join(' ') === `${cli} api user`) return '{"login":"agent-bot","id":7}'
    if (argv.join(' ') === `${cli} api repos/acme/widgets --jq {name: .full_name, push: .permissions.push}`) return '{"name":"acme/widgets","push":true}'
    if (argv.slice(0, 6).join(' ') === 'git config -z --show-origin --get-all credential.https://github.com.helper') {
      return `file:${workerGitConfig(stateDir)}\0${agentCredentialHelper(stateDir, { cli })}\0`
    }
    return ''
  } })
  const runtime = new Runtime(ctx, testMachine({ stateDir }), vi.fn())
  return { runtime, ctx, persistence, before, disposed: () => disposed }
}

/** Asserts the parts `stop()` must release even when a disposer throws: route, environment, SQLite and state lock. */
async function expectReleased(runtime: Runtime, stateDir: string, before: string | undefined, disposed: () => number,
  close: { mock: { calls: unknown[] } }) {
  expect(disposed()).toBe(1)
  expect(close.mock.calls).toHaveLength(1)
  // The same handle the Runtime opened refuses statements, which only a closed handle does.
  expect(() => runtime.store.db.prepare('SELECT 1')).toThrow()
  // The lock is gone: another holder can take the directory and no lock directory is left behind.
  const lock = lockSync(stateDir, { stale: 30_000 })
  await lock()
  expect(existsSync(`${stateDir}.lock`)).toBe(false)
  // Setup's environment was undone.
  expect(process.env.GIT_CONFIG_GLOBAL).toBe(before)
  rmSync(stateDir, { recursive: true, force: true })
  expect(existsSync(stateDir)).toBe(false)
}

/**
 * A state directory whose GitHub Source configures an existing CLI, so setup resolves before the Session failure.
 * Windows accepts only a native image here, so its stand-in is a real PE answering from the same table; POSIX keeps
 * the shell script. The failure this test observes is the workspace's, after setup, on either platform.
 */
function stateWithSource(stateDir: string): string {
  mkdirSync(stateDir, { recursive: true })
  const cli = WINDOWS ? argvAs(join(stateDir, 'agent-gh.exe')) : join(stateDir, 'agent-gh')
  if (!WINDOWS) writeFileSync(cli, '#!/bin/sh\n', { mode: 0o755 })
  const store = new Store(join(stateDir, 'orchestrator.sqlite'))
  try {
    store.saveSettings(SettingsSchema.parse({ sources: { github: { enabled: true, config: { repository: 'acme/widgets', cli } } } }))
  } finally { store.close() }
  return cli
}

describe('runtime resources on a failed start', () => {
  it('releases what it acquired when asynchronous initialization fails, keeping the original error', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'windows-init-failure-'))
    const { runtime, before, disposed } = failingStart(stateDir)
    let close: ReturnType<typeof vi.spyOn> | undefined
    try {
      // The failure happens after the management route registered and setup applied its environment, so both need release.
      close = vi.spyOn(Store.prototype, 'close')
      await expect(runtime.ready).rejects.toThrow('workspace unavailable')
      const original = await failure(runtime.ready)
      expect(original.message).toBe('workspace unavailable')
      expect(disposed()).toBe(1)
      // Store closed: its SQLite handle refuses further statements.
      expect(() => runtime.store.db.prepare('SELECT 1')).toThrow()
      expect(close).toHaveBeenCalledTimes(1)
      // Lock released: another process can take the state directory, and no lock directory is left.
      const lock = lockSync(stateDir, { stale: 30_000 })
      await lock()
      expect(existsSync(`${stateDir}.lock`)).toBe(false)
      // The setup environment is back to what the host had before.
      expect(process.env.GIT_CONFIG_GLOBAL).toBe(before)
      // Stopping again shares the release: the same error stays the one the caller sees.
      await runtime.stop()
      await runtime.stop()
      expect((await failure(runtime.ready)).message).toBe('workspace unavailable')
      // The directory is deletable because the database handle and the lock are gone, without a retry.
      rmSync(stateDir, { recursive: true, force: true })
      expect(existsSync(stateDir)).toBe(false)
    } finally {
      close?.mockRestore()
      // A failed assertion must not leave the state directory behind either: this is the same release path, run last.
      await runtime.stop().catch(() => {})
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
  it('keeps a setup-pending start paused and usable, and closes once on stop', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'windows-setup-pending-'))
    let disposed = 0
    const { ctx } = hostContext({ workspace: 'work', stateDir, onDispose: () => { disposed++ }, answers: () => '' })
    const runtime = new Runtime(ctx, testMachine({ stateDir }), vi.fn())
    const close = vi.spyOn(Store.prototype, 'close')
    try {
      // No Source is configured, so setup reports a problem rather than failing: this is a normal paused start.
      await runtime.ready
      expect(runtime.health['runtime']).toMatchObject({ state: 'paused', code: 'setupPending' })
      // The UI and stores stay available while setup waits; nothing was released.
      expect(disposed).toBe(0)
      expect(runtime.store.settings().sources).toEqual({})
      expect(() => lockSync(stateDir, { stale: 30_000 })).toThrow()
      await runtime.stop()
      await runtime.stop()
      expect(disposed).toBe(1)
      expect(() => runtime.store.db.prepare('SELECT 1')).toThrow()
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      await runtime.stop()
      close.mockRestore()
      // The state directory goes even when one of the assertions above fails, so a rerun starts clean.
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
  it('leaves nothing behind when the fixture cannot finish starting, before a caller holds it', async () => {
    // A seed that throws stands for any failure between the fixture's first resource and the Host it returns.
    let failedDirectory = ''
    const error = await startRuntime(store => { failedDirectory = dirname(store.db.location()!); throw new Error('the seed failed') }).then(
      () => { throw new Error('expected the fixture to fail') }, (failure: unknown) => failure as Error)
    expect(error.message).toBe('the seed failed')
    // The Store the seed saw, its lock and the directory are gone, so nothing this failed start opened stays.
    expect(failedDirectory).not.toBe('')
    expect(existsSync(failedDirectory)).toBe(false)
    expect(existsSync(`${failedDirectory}.lock`)).toBe(false)
  }, 20_000)
  it('ends a started fixture and its own process when the test body throws before its assertions pass', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    const pid = child.pid!
    const exited = new Promise<void>(resolve => { child.once('exit', () => resolve()) })
    let host: Host | undefined
    try {
      host = await startRuntime()
      // The cleanup responsibility is registered before any assertion; this body fails the way a test does.
      throw new Error('the test body failed before its assertions')
    } catch (error) {
      expect(String(error)).toContain('the test body failed before its assertions')
    } finally {
      // What the consuming suite's afterEach does, in the order W-04 requires: process first, then the fixture.
      child.kill()
      await exited
      await host?.stop()
    }
    expect(alive(pid)).toBe(false)
    expect(() => host!.runtime.store.db.prepare('SELECT 1')).toThrow()
    expect(existsSync(host!.directory)).toBe(false)
    expect(existsSync(`${host!.directory}.lock`)).toBe(false)
  }, 20_000)
  it('releases the route, environment, database and lock when executor.dispose throws during stop', async () => {
    // The host's own value, before setup applies the worker's: a failing stop must put it back.
    const before = process.env.GIT_CONFIG_GLOBAL
    const host = await startRuntime()
    const runtime = host.runtime
    const disposers = (runtime as unknown as { disposers: (() => void)[] }).disposers
    let invoked = 0
    // Count the disposer Runtime registered in initialize (the management route) without replacing what it does.
    for (const [index, dispose] of disposers.entries()) disposers[index] = () => { invoked++; dispose() }
    const close = vi.spyOn(Store.prototype, 'close')
    const sessionsDispose = vi.spyOn(runtime.sessions, 'dispose')
    const executorDispose = vi.spyOn(runtime.executor, 'dispose').mockImplementation(() => { throw new Error('executor dispose failed') })
    const applied = process.env.GIT_CONFIG_GLOBAL
    expect(applied).toContain('worker-gitconfig')
    try {
      // The drain itself succeeds; the failure happens in the finally block, where every later step must still run.
      const error = await failure(runtime.stop())
      expect(error.message).toBe('executor dispose failed')
      expect(executorDispose).toHaveBeenCalledTimes(1)
      // The other dispose still ran, and so did the disposer the Runtime registered.
      expect(sessionsDispose).toHaveBeenCalledTimes(1)
      expect(invoked).toBe(1)
      // Setup's environment, SQLite and the state lock were released even though dispose threw.
      expect(process.env.GIT_CONFIG_GLOBAL).toBe(before)
      expect(close.mock.calls).toHaveLength(1)
      expect(() => runtime.store.db.prepare('SELECT 1')).toThrow()
      const lock = lockSync(host.directory, { stale: 30_000 })
      await lock()
      expect(existsSync(`${host.directory}.lock`)).toBe(false)
      // A repeated stop shares the same release: no second close and no second disposer call.
      await failure(runtime.stop())
      expect(close.mock.calls).toHaveLength(1)
      expect(invoked).toBe(1)
      // The directory goes, which an open database handle on Windows would not allow.
      rmSync(host.directory, { recursive: true, force: true })
      expect(existsSync(host.directory)).toBe(false)
    } finally {
      executorDispose.mockRestore(); sessionsDispose.mockRestore(); close.mockRestore()
      await host.stop().catch(() => {})
      // A failed assertion must not leave this test's environment or directory for the next one. A handle the bug
      // left open can keep the directory itself, so this cleanup never replaces the assertion's own failure.
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = before
      try { rmSync(host.directory, { recursive: true, force: true }) } catch { /* Reported by the assertion above. */ }
    }
  }, 30_000)
  it('releases the route, environment, database and lock when sessions.dispose throws during stop', async () => {
    const before = process.env.GIT_CONFIG_GLOBAL
    const host = await startRuntime()
    const runtime = host.runtime
    const disposers = (runtime as unknown as { disposers: (() => void)[] }).disposers
    let invoked = 0
    for (const [index, dispose] of disposers.entries()) disposers[index] = () => { invoked++; dispose() }
    const close = vi.spyOn(Store.prototype, 'close')
    const executorDispose = vi.spyOn(runtime.executor, 'dispose')
    const sessionsDispose = vi.spyOn(runtime.sessions, 'dispose').mockImplementation(() => { throw new Error('sessions dispose failed') })
    const applied = process.env.GIT_CONFIG_GLOBAL
    expect(applied).toContain('worker-gitconfig')
    try {
      const error = await failure(runtime.stop())
      expect(error.message).toBe('sessions dispose failed')
      expect(executorDispose).toHaveBeenCalledTimes(1)
      expect(sessionsDispose).toHaveBeenCalledTimes(1)
      expect(invoked).toBe(1)
      expect(process.env.GIT_CONFIG_GLOBAL).toBe(before)
      expect(close.mock.calls).toHaveLength(1)
      expect(() => runtime.store.db.prepare('SELECT 1')).toThrow()
      const lock = lockSync(host.directory, { stale: 30_000 })
      await lock()
      expect(existsSync(`${host.directory}.lock`)).toBe(false)
      await failure(runtime.stop())
      expect(close.mock.calls).toHaveLength(1)
      expect(invoked).toBe(1)
      rmSync(host.directory, { recursive: true, force: true })
      expect(existsSync(host.directory)).toBe(false)
    } finally {
      executorDispose.mockRestore(); sessionsDispose.mockRestore(); close.mockRestore()
      await host.stop().catch(() => {})
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = before
      try { rmSync(host.directory, { recursive: true, force: true }) } catch { /* Reported by the assertion above. */ }
    }
  }, 30_000)
})
