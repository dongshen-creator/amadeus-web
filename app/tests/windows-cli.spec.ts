/**
 * Group 3: what Windows itself does with the plugin's worker commands.
 *
 * Every assertion here runs a real PE program built from `tests/fixtures/windows-argv.cs`: the argv a target receives
 * is compared item by item against the array the test passed, because a printed joined string cannot prove the array.
 * The bridge is compiled from its own source, so a shim is the same image the build ships.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, linkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExecutorConfigSchema } from '../src/policy.ts'
import { executable, resolveArgv, resolveTarget } from '../src/deployment.ts'
import { applyEnvironment, withoutDirectory, writeEnvironment, workerBin, workerGitConfig } from '../src/infra/environment.ts'
import { bridgeFile, currentSid, fileIdentity } from '../src/infra/windows.ts'
import { testDeployment } from './fixtures/deployment.ts'
import { answerKey, argvAs, argvFixture, bridgeAs, bridgeFixture, publicationProtocol, report, responses, WINDOWS } from './fixtures/platform-cli.ts'

vi.setConfig({ testTimeout: 60_000 })
let dir: string
let path: string
/** A real PE with the given file name: the shim entry, a PATH target, or a wrapper the host runs itself. */
const pe = (file: string): string => argvAs(file)
/** The argv fixture's answer table, written where a test's child reads it. */
const table = (entries: Record<string, readonly [string, string, string]>): string => {
  const file = join(dir, 'responses.json')
  writeFileSync(file, responses(entries))
  return file
}
const shimManifest = (shim: string) => JSON.parse(readFileSync(`${shim}.shim.json`, 'utf8')) as Record<string, unknown>
const digest = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')
const digestFromBytes = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** True only when the OS says the process does not exist; every other answer counts as still running. */
const writerGone = (pid: number): boolean => { try { process.kill(pid, 0); return false } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' } }
/** The generation the plugin writes for one complete (image digest, kind, target, prefix) configuration. */
const generation = (image: string, kind: string, target: string, prefix: readonly string[]): string =>
  createHash('sha256').update([digest(image), kind, target, ...prefix].join('\u0000')).digest('hex').slice(0, 32)
interface Run { stdout: string; stderr: string; code: number }
/** Runs a program to completion; a non-zero exit rejects with the child's own stdout, stderr and exit code. */
const run = (program: string, argv: string[], env: Record<string, string> = {}): Promise<Run> => new Promise((resolve, reject) => {
  execFile(program, argv, { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }, (error, stdout, stderr) => {
    if (error) reject(Object.assign(error, { stdout, stderr }))
    else resolve({ stdout, stderr, code: 0 })
  })
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'windows-cli-'))
  mkdirSync(join(dir, 'real'))
  mkdirSync(join(dir, 'bin'))
  path = [join(dir, 'bin'), join(dir, 'real')].join(delimiter)
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe.runIf(WINDOWS)('resolving a configured command on Windows', () => {
  it('runs a native PE by its resolved absolute path, and refuses a shell wrapper even when the OS would start it', () => {
    const target = pe(join(dir, 'bin', 'gh.exe'))
    expect(resolveTarget('gh', path, join(dir, 'worker-bin'))).toEqual({ file: target, kind: 'pe', prefix: [] })
    // `cmd /c gh` would run this; a worker command is never handed to a shell, so a .cmd is refused by name.
    writeFileSync(join(dir, 'bin', 'gh.cmd'), '@echo off\r\n')
    rmSync(target)
    expect(() => resolveTarget('gh', path)).toThrow(/gh\.cmd/)
    expect(() => resolveTarget('gh.cmd', path)).toThrow(/gh\.cmd/)
    // A .ps1 and a .bat are refused the same way, whether named in the configuration or found on PATH.
    writeFileSync(join(dir, 'bin', 'gh.ps1'), 'exit 0\n')
    expect(() => resolveTarget('gh.ps1', path)).toThrow(/gh\.ps1/)
    writeFileSync(join(dir, 'bin', 'gh.bat'), '@echo off\r\n')
    expect(() => resolveTarget('gh.bat', path)).toThrow(/gh\.bat/)
  })
  it('does not accept an extensionless file because it can be executed, or a directory, or a file that is not a PE', () => {
    // The bytes are a real PE, but Windows cannot start them under a name without an extension, so they are not a target.
    const bare = pe(join(dir, 'bin', 'gh'))
    expect(() => resolveTarget('gh', path)).toThrow(/gh/)
    rmSync(bare)
    // A directory with the name an executable would have is not one, and X_OK says nothing useful about it.
    mkdirSync(join(dir, 'bin', 'gh.exe'))
    expect(() => resolveTarget('gh', path)).toThrow(/gh\.exe/)
    rmSync(join(dir, 'bin', 'gh.exe'), { recursive: true })
    // A text file named .exe is refused by its bytes, not by its name or its mode.
    writeFileSync(join(dir, 'bin', 'gh.exe'), '#!/bin/sh\necho not a PE\n')
    chmodSync(join(dir, 'bin', 'gh.exe'), 0o755)
    expect(() => resolveTarget('gh', path)).toThrow(/gh\.exe/)
    expect(existsSync(join(dir, 'bin', 'gh.exe'))).toBe(true)
  })
  it('names a native node.exe as the program, and only an explicit node.exe plus script as a node target', () => {
    const node = pe(join(dir, 'bin', 'node.exe'))
    const script = join(dir, 'bin', 'agent.mjs')
    writeFileSync(script, 'process.exit(0)\n')
    // `node.exe` itself is a native image: what makes a target a node target is the script resolved beside it.
    expect(resolveTarget(node, path)).toEqual({ file: node, kind: 'pe', prefix: [] })
    // A script named as the command means the host's own node.exe runs that one script, resolved now.
    expect(resolveTarget(script, path)).toEqual({ file: node, kind: 'node', prefix: [script] })
    expect(resolveArgv([node, script], path)).toEqual({ file: node, kind: 'node', prefix: [script] })
    // Another program with a fixed argument is a native PE target: nothing guesses an interpreter for its argument.
    const fake = pe(join(dir, 'bin', 'node2.exe'))
    expect(resolveArgv([fake, script], path)).toEqual({ file: fake, kind: 'pe', prefix: [script] })
    // The one script an explicit pair runs must itself be a Node script, never a package entry or an arbitrary file.
    const text = join(dir, 'bin', 'notes.txt')
    writeFileSync(text, 'not a script\n')
    expect(() => resolveArgv([node, text], path)).toThrow(/not a Node script/)
    // A script with no node.exe on PATH has no interpreter to start it, rather than falling back to file association.
    expect(() => resolveTarget(script, join(dir, 'real'))).toThrow(/node\.exe is not an executable file on PATH/)
  })
  it('keeps the path rules of the rest of the deployment: no relative names, no UNC shares, no searched separators', () => {
    expect(() => resolveTarget('bin/gh', path)).toThrow('bin/gh must be a command name or an absolute path')
    expect(() => resolveTarget('bin\\gh', path)).toThrow('must be a command name or an absolute path')
    expect(() => resolveTarget('\\\\server\\share\\gh.exe', path)).toThrow('must be a command name or an absolute path')
    // An absolute path judged unstartable names the reason: a missing file is not a shell wrapper to be searched for.
    expect(() => resolveTarget(join(dir, 'missing', 'gh.exe'), path)).toThrow(/gh\.exe cannot be started: it does not exist/)
    // The worker shim directory and a junction alias of it are never searched, so a shim cannot shadow its own target.
    const state = join(dir, 'state')
    mkdirSync(join(state, 'worker-bin'), { recursive: true })
    pe(join(state, 'worker-bin', 'gh.exe'))
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', join(dir, 'state-link'), state], { windowsHide: true })
    expect(() => resolveTarget('gh', [join(dir, 'state-link', 'worker-bin'), join(dir, 'real')].join(delimiter), join(state, 'worker-bin'))).toThrow(/not an executable file/)
    // The forward target is the resolved absolute file, never a second name lookup that could land back on the shim.
    const forward = join(dir, 'real', 'gh.exe')
    pe(forward)
    expect(resolveTarget('gh', [join(state, 'worker-bin'), join(dir, 'real')].join(delimiter), join(state, 'worker-bin')).file).toBe(forward)
  })
  it('keeps `executable` as the resolved file the rest of the deployment reads, and keeps its diagnostics', () => {
    const target = pe(join(dir, 'real', 'gh.exe'))
    expect(executable('gh', path, join(dir, 'worker-bin'))).toBe(target)
    expect(() => executable('nothing-here', path)).toThrow('nothing-here is not an executable file on PATH')
  })
})

describe.runIf(WINDOWS)('the worker shims the plugin writes', () => {
  /** A deployment whose GitHub CLI is a real PE that reports the argv it receives. */
  const deployment = (overrides: Parameters<typeof testDeployment>[0] = {}) => testDeployment({
    stateDir: dir, github: { ...testDeployment().github, cli: target }, feishu: undefined, ...overrides,
  })
  let target: string
  beforeEach(() => { target = pe(join(dir, 'real', 'gh.exe')) })

  it('writes a fixed PE per command with a private manifest, and forwards the exact argv to the configured target', async () => {
    await writeEnvironment(deployment(), ['personal-gh'])
    const bin = workerBin(dir)
    // One image and one manifest per command, and nothing else: the manifest is a separate private file, not a shim.
    expect(readdirSync(bin).sort()).toEqual(['gh.exe', 'gh.exe.shim.json', 'lark-cli.exe', 'lark-cli.exe.shim.json', 'personal-gh.exe', 'personal-gh.exe.shim.json'])
    // Each shim is the built bridge, not a script: the same bytes, one digest the manifest names.
    expect(readFileSync(join(bin, 'gh.exe')).subarray(0, 2).toString()).toBe('MZ')
    const manifest = shimManifest(join(bin, 'gh.exe'))
    expect(Object.keys(manifest).sort()).toEqual(['digest', 'format', 'generation', 'kind', 'owner', 'prefix', 'removeFromPath', 'target'])
    expect(manifest).toMatchObject({ format: 1, owner: currentSid(), kind: 'pe', target, prefix: [] })
    expect(manifest.digest).toBe(digest(join(bin, 'gh.exe')))
    // Nothing in the manifest is a credential: the target path is all a shim needs.
    expect(JSON.stringify(manifest)).not.toMatch(/token|password|secret|authorization/i)

    // The argv array is compared item by item: an empty argument, a space, Unicode and an emoji, a quote, a trailing
    // backslash, each metacharacter Windows shells treat specially, and the two expansion forms.
    const argv = ['', 'a b', '中文😀', 'a"b', 'C:\\path with space\\', '&', '|', '<', '>', '^', '%PATH%', '!value!', 'a b&|<>^%"!']
    const { stdout } = await run(join(bin, 'gh.exe'), argv)
    expect(JSON.parse(stdout)).toEqual({ argv0: target, argv, env: {} })
  })
  it('doubles trailing backslashes only where a closing quote follows, so an unquoted argument keeps its own count', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    // Every shape the quoting rule distinguishes, compared element by element against the array handed to the OS: an
    // unquoted argument ending in one backslash, two trailing backslashes, an empty string, a space followed by a
    // trailing backslash (quoted, so its backslash must be doubled only because a quote follows), and a quote followed
    // by a backslash. A joined string could not tell a doubled backslash from two arguments; the array can.
    const shapes = ['tail\\', 'C:\\path\\', 'two\\\\', '', 'x y\\', 'mid\\\\dle', 'q"uote\\', 'plain', 'spaced tail \\']
    const { stdout } = await run(shim, ['--report', ...shapes])
    expect(JSON.parse(stdout)).toEqual({ argv0: target, argv: ['--report', ...shapes], env: {} })
    // The same shapes through the manifest's fixed prefix as well, so the rule is the one both call sites use.
    const fixed = ['--fixed\\', 'C:\\fixed path\\']
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: target, prefix: fixed } }), [])
    const second = await run(shim, ['--report', ...shapes])
    expect(JSON.parse(second.stdout)).toEqual({ argv0: target, argv: [...fixed, '--report', ...shapes], env: {} })
  })
  it('passes the fixed prefix before the caller\'s arguments, and starts an explicit node target the same way', async () => {
    const node = pe(join(dir, 'real', 'node.exe'))
    const script = join(dir, 'real', 'agent.mjs')
    writeFileSync(script, 'process.exit(0)\n')
    // An explicit node target records the interpreter and the one script it runs as the shim's fixed prefix.
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: node, kind: 'node', prefix: [script, '--fixed'] } }), [])
    const manifest = shimManifest(join(workerBin(dir), 'gh.exe'))
    expect(manifest).toMatchObject({ kind: 'node', target: node, prefix: [script, '--fixed'] })
    // Starting the shim runs the interpreter with that prefix, then the caller's argv, in order and unchanged.
    const { stdout } = await run(join(workerBin(dir), 'gh.exe'), ['api', 'user'])
    expect(JSON.parse(stdout)).toEqual({ argv0: node, argv: [script, '--fixed', 'api', 'user'], env: {} })
    // The bridge refuses a node manifest whose prefix names no script: kind node requires the audited script.
    const good = readFileSync(join(workerBin(dir), 'gh.exe.shim.json'), 'utf8')
    writeFileSync(join(workerBin(dir), 'gh.exe.shim.json'), JSON.stringify({ ...JSON.parse(good), prefix: [] }))
    await expect(run(join(workerBin(dir), 'gh.exe'), ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('no script') })
  })
  it('strips the shim directory from a child\'s PATH, so a target that calls `gh` by name reaches the real program', async () => {
    // The target is this same fixture, and it reports the PATH it received.
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const { stdout } = await run(join(bin, 'gh.exe'), ['--report'], { DSH_TEST_ENV_KEYS: 'PATH', PATH: [bin, join(dir, 'real'), 'C:\\Windows'].join(delimiter) })
    const received = JSON.parse(stdout) as { env: { PATH: string } }
    expect(received.env.PATH.split(delimiter)).toEqual([join(dir, 'real'), 'C:\\Windows'])
  })
  it('refuses a command Windows cannot start, and keeps the original diagnostics for a missing bot and a blocked command', async () => {
    await writeEnvironment(deployment(), ['personal-gh'])
    const bin = workerBin(dir)
    // The failure shims are real programs too: they exit 1 and print the message the plugin always printed. A Windows
    // console line ends in CRLF, so the assertion compares the message itself rather than a POSIX line ending.
    await expect(run(join(bin, 'lark-cli.exe'), ['im'])).rejects.toMatchObject({ code: 1,
      stderr: 'lark-cli is unavailable: this installation has no Feishu bot.\r\n' })
    await expect(run(join(bin, 'personal-gh.exe'), [])).rejects.toMatchObject({ code: 1,
      stderr: 'personal-gh is blocked in this installation; use gh, which acts as agent-bot.\r\n' })
  })
  it('refuses a NUL or a command line past the Windows limit instead of truncating it, and never starts a shell', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    // Node refuses both while it builds the spawn request, before any process exists: a NUL is not representable in a
    // command line, and a line at or past the Windows limit is ENAMETOOLONG. The bridge keeps its own guard for a direct
    // PE caller, but no such request is observable through Node, so the test asserts the refusal that really happens
    // instead of fabricating a launcher exit code.
    await expect(run(shim, ['a\u0000b'])).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    await expect(run(shim, ['x'.repeat(32767)])).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
    // A large request Windows can carry is forwarded byte for byte: nothing truncates it on the way to the target.
    const large = 'z'.repeat(20000)
    const { stdout } = await run(shim, ['--report', large])
    expect(JSON.parse(stdout)).toEqual({ argv0: target, argv: ['--report', large], env: {} })
  })
  it('refuses a manifest that names another build, another owner, or a member it does not know', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const good = readFileSync(`${shim}.shim.json`, 'utf8')
    const write = (value: unknown) => writeFileSync(`${shim}.shim.json`, JSON.stringify(value))
    const original = JSON.parse(good) as Record<string, unknown>
    write({ ...original, digest: 'f'.repeat(64) })
    await expect(run(shim, ['api', 'user'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('digest') })
    write({ ...original, owner: 'S-1-5-18' })
    await expect(run(shim, ['api', 'user'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('owner') })
    write({ ...original, extra: true })
    await expect(run(shim, ['api', 'user'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('extra') })
    const { prefix: _prefix, ...missing } = original
    write(missing)
    await expect(run(shim, ['api', 'user'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('prefix') })
    writeFileSync(`${shim}.shim.json`, good)
    expect(JSON.parse((await run(shim, ['api', 'user'])).stdout)).toEqual({ argv0: target, argv: ['api', 'user'], env: {} })
  })
  it('replaces the manifest atomically, keeps the old one when the update cannot be written, and refuses a foreign file', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const before = readFileSync(`${shim}.shim.json`, 'utf8')
    // A held manifest cannot be renamed over: setup fails, the old complete version stays, and no half-written file
    // is left under the real name.
    const holder = execFile(argvFixture(), ['--hold', `${shim}.shim.json`, '4000'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('error', reject) })
    const other = pe(join(dir, 'real', 'gh2.exe'))
    await expect(writeEnvironment(deployment({ github: { ...testDeployment().github, cli: other } }), [])).rejects.toThrow()
    expect(readFileSync(`${shim}.shim.json`, 'utf8')).toBe(before)
    holder.kill(); await new Promise<void>(resolve => holder.once('close', () => resolve()))
    // A manifest another process left is not this plugin's: it is refused by name and left byte for byte.
    writeFileSync(`${shim}.shim.json`, '{"someone":"else"}')
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(/shim\.json/)
    expect(readFileSync(`${shim}.shim.json`, 'utf8')).toBe('{"someone":"else"}')
  })
  it('cleans only generation files it wrote itself, and leaves a running shim\'s image alone', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    // An interrupted start's temporary is recognized by its own bytes — the built bridge, as this image is — and removed
    // once this start no longer needs it.
    writeFileSync(join(bin, '.gh.exe.1234.tmp'), readFileSync(join(bin, 'gh.exe')))
    await writeEnvironment(deployment(), [])
    expect(readdirSync(bin)).not.toContain('.gh.exe.1234.tmp')
    // A temporary under the same shape carrying other bytes is refused rather than deleted: the name alone does not make
    // an entry this plugin's.
    writeFileSync(join(bin, '.gh.exe.4321.tmp'), 'someone else')
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(/gh\.exe\.4321\.tmp/)
    expect(readFileSync(join(bin, '.gh.exe.4321.tmp'), 'utf8')).toBe('someone else')
    rmSync(join(bin, '.gh.exe.4321.tmp'))
    // Any other foreign name is a refusal too, and the file stays exactly as it was.
    writeFileSync(join(bin, 'gh.exe.old-generation'), 'foreign')
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(/gh\.exe\.old-generation/)
    expect(readFileSync(join(bin, 'gh.exe.old-generation'), 'utf8')).toBe('foreign')
    rmSync(join(bin, 'gh.exe.old-generation'))
    // A shim runs from its own image: rewriting the manifest under it does not change the program it is executing,
    // and the run still answers with the argv it was started with.
    const running = run(join(bin, 'gh.exe'), ['--sleep', '1500']).then(() => 'finished', () => 'failed')
    await new Promise(resolve => setTimeout(resolve, 200))
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: pe(join(dir, 'real', 'gh3.exe')) } }), [])
    expect(await running).toBe('finished')
  })
  it('refuses to write through a symbolic link or a second name at a shim path', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const copy = join(dir, 'elsewhere.exe')
    execFileSync('cmd.exe', ['/c', 'mklink', '/H', join(workerBin(dir), 'gh-link.exe'), shim], { windowsHide: true })
    expect(fileIdentity(join(workerBin(dir), 'gh-link.exe')).nlink).toBe(2)
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(/gh(\.exe)?|gh-link\.exe/)
    expect(readFileSync(shim, 'utf8') === readFileSync(join(workerBin(dir), 'gh-link.exe'), 'utf8')).toBe(true)
    expect(existsSync(copy)).toBe(false)
  })
})

describe.runIf(WINDOWS)('the restricted argv the Executor may run instead of POSIX shell text', () => {
  it('is a bounded list of strings, and stays an optional field of the Executor settings', () => {
    expect(ExecutorConfigSchema.parse({})).toMatchObject({ prepare: '' })
    expect(ExecutorConfigSchema.parse({}).prepareArgv).toBeUndefined()
    const argv = ['C:\\tools\\prepare.exe', '--workspace', 'C:\\work\\one']
    expect(ExecutorConfigSchema.parse({ prepareArgv: argv }).prepareArgv).toEqual(argv)
    expect(() => ExecutorConfigSchema.parse({ prepareArgv: [] })).toThrow()
    expect(() => ExecutorConfigSchema.parse({ prepareArgv: ['x'.repeat(4097)] })).toThrow()
    expect(() => ExecutorConfigSchema.parse({ prepareArgv: Array.from({ length: 65 }, () => 'x') })).toThrow()
    expect(() => ExecutorConfigSchema.parse({ prepareArgv: [1] })).toThrow()
    expect(() => ExecutorConfigSchema.parse({ prepareArgv: argv, unknown: 1 })).toThrow()
  })
})

describe.runIf(WINDOWS)('worker PATH and the Feishu notifier variables', () => {
  it('goes through the public subprocess env field, not through a POSIX env command', async () => {
    // `applyEnvironment` still prepends the shim directory; the probe hands PATH to the child as data.
    const restore = applyEnvironment({}, dir, join(dir, 'real'))
    try {
      expect(process.env.PATH!.split(delimiter)[0]).toBe(workerBin(dir))
    } finally { restore() }
    // The fake seam records exactly what the host asked of it, which is the observable contract.
    const spawn = vi.fn((spec: { argv: readonly string[] }) => ({ done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: { stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } } }))
    const { workerProbe } = await import('../src/deployment.ts')
    const probe = workerProbe({ spawn } as never, dir, dir, new AbortController().signal)
    await probe([join(dir, 'real', 'gh.exe'), 'api', 'user'])
    expect(spawn).toHaveBeenCalledOnce()
    const spec = spawn.mock.calls[0]![0] as unknown as { argv: string[]; env?: Record<string, string | undefined> }
    expect(spec.argv[0]).not.toBe('env')
    expect(spec.argv).toEqual([join(dir, 'real', 'gh.exe'), 'api', 'user'])
    expect(spec.env?.PATH?.split(delimiter)).not.toContain(workerBin(dir))
    // The probe passes the host's own PATH with only the shim directory removed: it adds no directory of its own, so a
    // target that calls `gh` by name reaches the real program the operator's environment already names.
    expect(spec.env?.PATH).toBe(withoutDirectory(process.env.PATH ?? '', workerBin(dir)))
  })
})

describe.runIf(WINDOWS)('the launcher checks at start, not only when the shim is written', () => {
  const deployment = (overrides: Parameters<typeof testDeployment>[0] = {}) => testDeployment({
    stateDir: dir, github: { ...testDeployment().github, cli: real }, feishu: undefined, ...overrides,
  })
  let real: string
  beforeEach(() => { real = pe(join(dir, 'real', 'gh.exe')) })
  const icacls = (...args: string[]): void => { execFileSync('icacls', args, { windowsHide: true, stdio: 'ignore' }) }

  it('drops a junction alias of the shim directory from the child PATH, by the directory\'s own identity', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    // A junction is the alias a Windows PATH really carries: its name differs from the shim directory's, and only the
    // OS file identity says they are the same directory. A textual comparison keeps it and lets the child reach the shim.
    const alias = join(dir, 'bin-alias')
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', alias, bin], { windowsHide: true })
    const { stdout } = await run(join(bin, 'gh.exe'), ['--report'],
      { DSH_TEST_ENV_KEYS: 'PATH', PATH: [alias, join(dir, 'real')].join(delimiter) })
    expect(JSON.parse(stdout).env.PATH.split(delimiter)).toEqual([join(dir, 'real')])
    // The same directory spelled with another case and a trailing separator is the same directory too.
    const cased = bin.toUpperCase() + '\\'
    const second = await run(join(bin, 'gh.exe'), ['--report'],
      { DSH_TEST_ENV_KEYS: 'PATH', PATH: [cased, join(dir, 'real')].join(delimiter) })
    expect(JSON.parse(second.stdout).env.PATH.split(delimiter)).toEqual([join(dir, 'real')])
  })

  it('refuses a manifest whose DACL grants another principal, denies one, or cannot be read', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const manifest = `${shim}.shim.json`
    // TypeScript wrote the manifest inside the protected boundary; the launcher still reads the real DACL at start,
    // because a widening after that write is not something a saved check can know about.
    icacls(manifest, '/grant', '*S-1-5-32-544:R')
    await expect(run(shim, ['api', 'user'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('boundary') })
    icacls(manifest, '/remove:g', '*S-1-5-32-544')
    // An explicit deny of another principal leaves the file readable, so the launcher reads the DACL and refuses the rule
    // itself: a deny is not a narrowing this launcher may undo, and the target is never started. Guest is used because a
    // deny of the owner's own read access would make the DACL unreadable, which is the separate case below.
    icacls(manifest, '/deny', '*S-1-5-32-546:(R)')
    const denied = await run(shim, ['api', 'user']).catch(error => error as Run & { stdout: string })
    expect(denied).toMatchObject({ code: 3, stdout: '', stderr: expect.stringContaining('boundary') })
    icacls(manifest, '/remove:d', '*S-1-5-32-546')
    // A deny of read access makes the manifest unreadable; that is a refusal too, not a reason to start the target.
    icacls(manifest, '/deny', `*${currentSid()}:(R)`)
    const unreadable = await run(shim, ['api', 'user']).catch(error => error as Run & { stdout: string })
    expect(unreadable).toMatchObject({ code: 3, stdout: '', stderr: expect.stringContaining('manifest') })
    // The deny rule is this test's own fixture; removing it is what lets the temporary tree be deleted again, and it is
    // removed by the same SID spelling `icacls` wrote it with.
    icacls(manifest, '/remove:d', `*${currentSid()}`)
  })

  it('fails setup when a running shim image would have to be replaced, and keeps the old complete pair', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // An earlier generation of this same program: the bridge's bytes with a trailing marker, which Windows still starts
    // (measured on this host) and whose digest is not the built image's. Its manifest is the complete pair for it.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    const olderManifest = { ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }
    writeFileSync(manifest, JSON.stringify(olderManifest))
    expect(olderManifest.digest).not.toBe(digest(bridgeFile()))
    // The older pair runs, and this process holds its image the way a loaded image does: read sharing only.
    const holder = execFile(shim, ['--hold', shim, '8000'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('error', reject) })
    try {
      // The built bytes have changed since the pair was written, so this start must replace the image while it runs. The
      // OS refuses that rename; setup fails, and both halves of the old complete generation stay exactly as they were.
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining('could not be replaced') })
      expect(readFileSync(shim)).toEqual(older)
      expect(JSON.parse(readFileSync(manifest, 'utf8')).digest).toBe(digest(shim))
      expect(JSON.parse(readFileSync(manifest, 'utf8')).generation).toBe(generation(shim, 'pe', real, []))
      // The pair still runs while held, and the run ends by its own timer rather than by a kill this plugin performed.
      const code = await new Promise<number | null>((resolve, reject) => { holder.once('exit', resolve); holder.once('error', reject) })
      expect(code).toBe(0)
    } finally { if (holder.exitCode === null) holder.kill() }
  })

  it('starts the same complete generation again without touching it, and only a real change rewrites the pair', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const imageBefore = statSync(shim)
    const manifestBefore = readFileSync(`${shim}.shim.json`, 'utf8')
    // The same deployment is the same complete generation: nothing is rewritten, and both halves keep their identity and
    // bytes. This is the idempotent start a restart performs, kept separate from the change case below.
    await writeEnvironment(deployment(), [])
    expect(statSync(shim).ino).toBe(imageBefore.ino)
    expect(statSync(shim).mtimeMs).toBe(imageBefore.mtimeMs)
    expect(readFileSync(`${shim}.shim.json`, 'utf8')).toBe(manifestBefore)
    // A different target is a different generation: the manifest now names the new configuration, and image and manifest
    // still agree with each other afterwards.
    const other = pe(join(dir, 'real', 'gh2.exe'))
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: other } }), [])
    const after = shimManifest(shim)
    expect(after).toMatchObject({ target: other, digest: digest(shim),
      generation: generation(shim, 'pe', other, []) })
    // The new pair runs: the same image, under a manifest naming the changed target.
    expect(JSON.parse((await run(shim, ['api'])).stdout)).toEqual({ argv0: other, argv: ['api'], env: {} })
  })

  it('fails closed before touching either file when a different image would have to replace a really held manifest', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // An earlier complete pair of this plugin's own: the bridge's bytes plus a marker Windows still starts, under the
    // manifest that names them. This is what an older start of the plugin leaves, and what a failed update must keep.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const imageIno = statSync(shim).ino
    const manifestBefore = readFileSync(manifest, 'utf8')
    // The manifest is held read-share only, the way another process pins it. The image is writable and would change, so
    // the image rename would succeed and the manifest rename would then fail — the exact order that used to destroy the
    // old pair. The writer must refuse before it moves either name, not after the image has been replaced.
    const holder = execFile(argvFixture(), ['--hold', manifest, '8000'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('error', reject) })
    try {
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining('could not be replaced') })
      // Both halves are the old generation: same bytes, and the image is the same file under the same name.
      expect(readFileSync(shim)).toEqual(older)
      expect(statSync(shim).ino).toBe(imageIno)
      expect(readFileSync(manifest, 'utf8')).toBe(manifestBefore)
      expect(shimManifest(shim)).toMatchObject({ digest: digest(shim), generation: generation(shim, 'pe', real, []) })
      // And the old shim still starts its original target, which is what "the old pair is still valid" has to mean.
      const { stdout } = await run(shim, ['--report'])
      expect(JSON.parse(stdout).argv0).toBe(real)
      // A retry after the holder is gone is a legal change, so the failure above is a refusal and not a dead end.
      await new Promise<void>(resolve => { holder.once('exit', () => resolve()) })
      await writeEnvironment(deployment(), [])
      expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
      expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    } finally { if (holder.exitCode === null) holder.kill() }
  })

  it('keeps the old pair when the image itself is running, and refuses before renaming anything', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const manifestBefore = readFileSync(manifest, 'utf8')
    // The old image is the program this process runs, and it holds its own file the way a loaded image does. Windows
    // refuses to rename over a running image, so the writer cannot install a different one: it must fail with the old
    // pair whole and still startable, rather than leave a new image beside an old manifest.
    const runner = execFile(shim, ['--hold', shim, '8000'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { runner.stdout!.once('data', () => resolve()); runner.once('error', reject) })
    try {
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining('could not be replaced') })
      expect(readFileSync(shim)).toEqual(older)
      expect(readFileSync(manifest, 'utf8')).toBe(manifestBefore)
      expect(shimManifest(shim).digest).toBe(digest(shim))
      // The run that held the image ends by its own timer; the pair was never replaced under it.
      const code = await new Promise<number | null>((resolve, reject) => { runner.once('exit', resolve); runner.once('error', reject) })
      expect(code).toBe(0)
      expect(readFileSync(shim)).toEqual(older)
    } finally { if (runner.exitCode === null) runner.kill() }
  })

  it('recovers its own uncommitted generation after an interrupt, restoring the old pair before setup completes again', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // An earlier complete generation of this plugin's own, written by the writer and then aged, so the recovery has old
    // bytes and an old file identity to put back rather than a pair this test fabricated.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const oldBytes = readFileSync(shim)
    const oldIdentity = statSync(shim).ino
    const oldManifest = readFileSync(manifest, 'utf8')
    const gate = join(dir, 'commit-gate')
    const entered = join(dir, 'commit-entered')
    const moduleUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'infra', 'environment.ts')).href
    // A real writer process, driven through the real `writeEnvironment`, paused at the one operation that commits the new
    // generation: the rename of the complete manifest temporary over the manifest. Only that call is gated; every file
    // operation is the real one, and the new image really is in place while the process is paused.
    const code = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const original = fs.promises.rename; let paused = false;
      fs.promises.rename = async function (from, to) {
        if (!paused && String(to) === ${JSON.stringify(manifest)} && String(from).endsWith('.json.tmp')) {
          paused = true; fs.writeFileSync(${JSON.stringify(entered)}, 'manifest-temporary-complete');
          const until = Date.now() + 20000;
          while (!fs.existsSync(${JSON.stringify(gate)})) {
            if (Date.now() > until) throw new Error('schedule gate timeout');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          throw new Error('writer interrupted at the manifest commit');
        }
        return original.call(this, from, to);
      }; syncBuiltinESMExports();
      const m = await import(${JSON.stringify(moduleUrl)});
      const deployment = ${JSON.stringify({ stateDir: dir, github: { ...testDeployment().github, cli: real }, feishu: undefined })};
      try { await m.writeEnvironment(deployment, []); console.log(JSON.stringify({ written: true })) }
      catch (error) { console.log(JSON.stringify({ written: false, message: String(error && error.message || error) })); process.exit(9) }`
    const writer = execFile(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', code], { windowsHide: true })
    let stdout = '', stderr = ''
    writer.stdout!.on('data', data => stdout += data)
    writer.stderr!.on('data', data => stderr += data)
    const closed = new Promise<number | null>(resolve => writer.once('close', resolve))
    const writerPid = writer.pid!
    try {
      await vi.waitFor(() => expect(existsSync(entered)).toBe(true), { timeout: 20_000, interval: 20 })
      // The state the review's probe found: the new image is installed, the old image is in the aside, and the complete
      // manifest temporary is written but uncommitted. The manifest on disk still names the old generation.
      const aside = join(bin, `.gh.exe.${writerPid}.previous.tmp`)
      const manifestTemporary = join(bin, `.gh.exe.${writerPid}.json.tmp`)
      expect(existsSync(aside)).toBe(true)
      expect(existsSync(manifestTemporary)).toBe(true)
      expect(JSON.parse(readFileSync(manifestTemporary, 'utf8'))).toMatchObject({ format: 1, owner: currentSid(), digest: digestFromBytes(readFileSync(bridgeFile())) })
      expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
      expect(readFileSync(shim).equals(oldBytes)).toBe(false)
      // Refuse the write while its owner is still running, before interrupting anything: another start must not consume a
      // live writer's aside or temporary. Whatever words the refusal uses, the pair is left exactly as the paused writer
      // left it, so the assertion is about the files, not about one implementation's message.
      await expect(writeEnvironment(deployment(), [])).rejects.toThrow()
      expect(existsSync(aside)).toBe(true)
      expect(existsSync(manifestTemporary)).toBe(true)
      expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
      expect(readFileSync(shim).equals(oldBytes)).toBe(false)
      writeFileSync(gate, 'interrupt')
      // The writer's own gate throws, so it ends at the interrupted commit with its exit reported; the pid a start would
      // judge is then really gone.
      expect(await closed).toBe(9)
      await vi.waitFor(() => expect(writerGone(writerPid)).toBe(true), { timeout: 10_000, interval: 20 })
      // The recovery runs before this write can touch anything: the manifest is pinned read-share only, so the write is
      // refused at its own preflight. What is on disk at that moment is the point of the test — the old image is back from
      // the aside (its own bytes and its own file identity), the old manifest is unchanged, and the committed temporary
      // that used to block every later start is gone.
      const pin = execFile(argvFixture(), ['--hold', manifest, '15000'], { windowsHide: true })
      await new Promise<void>((resolve, reject) => { pin.stdout!.once('data', () => resolve()); pin.once('error', reject) })
      try {
        await expect(writeEnvironment(deployment(), [])).rejects.toThrow()
        expect(existsSync(aside)).toBe(false)
        expect(existsSync(manifestTemporary)).toBe(false)
        expect(readFileSync(shim)).toEqual(oldBytes)
        expect(statSync(shim).ino).toBe(oldIdentity)
        expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
        // And the restored generation really starts its original target, so the recovery left a usable pair, not just bytes.
        expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
      } finally { pin.kill(); await new Promise<void>(resolve => pin.once('close', () => resolve())) }
      // With nothing held the same start now completes: the interrupted generation is gone for good rather than blocking
      // forever, and the completed pair names the built image and starts its original target.
      await writeEnvironment(deployment(), [])
      expect(existsSync(aside)).toBe(false)
      expect(existsSync(manifestTemporary)).toBe(false)
      expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
      expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
      expect(shimManifest(shim)).toMatchObject({ target: real, digest: digest(shim), generation: generation(shim, 'pe', real, []) })
      expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
      // A second start of the same generation is the idempotent case and keeps both identities.
      const settled = statSync(shim).ino
      await writeEnvironment(deployment(), [])
      expect(statSync(shim).ino).toBe(settled)
    } finally {
      if (writer.exitCode === null) { writer.kill(); await closed.catch(() => {}) }
    }
  })

  it('keeps the old pair bytes, identity and manifest when a different image\'s commit fails after the aside, and the old shim starts', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // An earlier complete generation: the bridge's bytes plus a marker Windows still starts, under the manifest that names
    // them. The image must really change, so the aside, the image rename and the restore are all on this path.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const oldBytes = readFileSync(shim)
    const oldIdentity = statSync(shim).ino
    const oldManifest = readFileSync(manifest, 'utf8')
    // A holder sharing read and write but not delete lets the writer's write-access preflight pass and makes the manifest
    // rename fail. The image differs, so the writer has already moved the old image aside and installed the new one; the
    // restore path is what this test observes. The existing same-image test never reaches this path.
    const holder = execFile(argvFixture(), ['--hold-write', manifest, '15000'], { windowsHide: true })
    // Hold the single close event from the moment the child exists. A real program can finish on its own, by its own timer
    // or a load race, before this write's finally runs; it emits close exactly once. A listener attached only then would
    // miss it and wait forever. The promise is registered here and the finally drains this same one; it is never re-attached.
    const closed = new Promise<void>((resolve, reject) => { holder.once('close', () => resolve()); holder.once('error', reject) })
    await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('error', reject) })
    try {
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining('could not be replaced') })
      // Both halves are the old generation, byte for byte and by file identity: the aside was put back, not copied.
      expect(readFileSync(shim)).toEqual(oldBytes)
      expect(statSync(shim).ino).toBe(oldIdentity)
      expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
      expect(shimManifest(shim)).toMatchObject({ digest: digest(shim), generation: generation(shim, 'pe', real, []) })
      // No temporary or aside survives the failed attempt, and the old pair really starts its original target.
      expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
      expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    } finally { holder.kill(); await closed }
    // With the holder gone the same change commits, so the refusal above was not a dead end.
    await writeEnvironment(deployment(), [])
    expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('drains a holder that ended on its own, because the close event was held from spawn rather than re-attached in finally', async () => {
    // The 602 path holds one close promise from the moment its holder exists. A real program can end on its own (its own
    // timer, or a load race) before any finally runs, emitting close exactly once; that promise still drains afterwards.
    // The regression is the invariant in a short, concrete form: re-attaching a fresh listener only after the child ends
    // would wait for an event already spent. This test uses a real fixture and stays well under the default timeout.
    const holder = execFile(argvFixture(), ['--sleep', '200'], { windowsHide: true })
    // Registered while the child is alive, exactly as 602 registers it: this is the event the fix drains.
    const closed = new Promise<void>((resolve, reject) => { holder.once('close', () => resolve()); holder.once('error', reject) })
    // The child ends by its own timer; the held promise resolves once, and later awaits of it keep resolving at once.
    await closed
    expect(holder.exitCode).toBe(0)
    holder.kill()
    await closed
    expect(holder.exitCode).toBe(0)
  })

  it('refuses a foreign manifest temporary at a claimed leftover name and keeps it, and takes over no live writer\'s temp', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const live = execFile(process.execPath, ['-e', 'console.log("LIVE-READY"); setTimeout(() => {}, 30000)'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { live.stdout!.once('data', () => resolve()); live.once('error', reject) })
    try {
      // A manifest temporary whose writer pid is really alive. Even with a legal complete manifest body, a start must not
      // consume it: its owner may be mid-commit, so it waits and refuses rather than restoring or deleting under it.
      const complete = shimManifest(join(bin, 'gh.exe'))
      const liveTemp = join(bin, `.gh.exe.${live.pid}.json.tmp`)
      writeFileSync(liveTemp, JSON.stringify(complete))
      await expect(writeEnvironment(deployment(), [])).rejects.toThrow(`${liveTemp} was not written by dsh-superagent`)
      expect(readFileSync(liveTemp, 'utf8')).toBe(JSON.stringify(complete))
      rmSync(liveTemp)
    } finally { live.kill(); await new Promise<void>(resolve => live.once('close', () => resolve())) }
    // A dead pid with a manifest that is not this writer's own generation is a foreign file: kept, refused, never deleted.
    const ended = execFile(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true })
    await new Promise<void>(resolve => ended.once('close', () => resolve()))
    const foreign = join(bin, `.gh.exe.${ended.pid}.json.tmp`)
    const forged = { ...shimManifest(join(bin, 'gh.exe')), digest: 'f'.repeat(64) }
    writeFileSync(foreign, JSON.stringify(forged))
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(`${foreign} was not written by dsh-superagent`)
    expect(readFileSync(foreign, 'utf8')).toBe(JSON.stringify(forged))
    // A complete manifest of this account for another state directory is another generation, and is kept too.
    writeFileSync(foreign, JSON.stringify({ ...shimManifest(join(bin, 'gh.exe')), removeFromPath: [join(dir, 'elsewhere')] }))
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(`${foreign} was not written by dsh-superagent`)
    rmSync(foreign)
    // The real leftover this writer's own dead pid would leave is removed, and the start completes: the check above is
    // about ownership, not about refusing every temporary forever.
    const owned = join(bin, `.gh.exe.${ended.pid}.tmp`)
    writeFileSync(owned, readFileSync(bridgeFile()))
    await writeEnvironment(deployment(), [])
    expect(existsSync(owned)).toBe(false)
  })

  it('takes a first creation back to no pair when the manifest name is taken, and keeps the foreign name it refused', async () => {
    // The healthy control first: a first creation with nothing in the way completes both halves, and the image really starts
    // its target. Everything below is compared against this state.
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    // Another command's complete pair, to prove this write never disturbs a pair it did not create.
    const other = join(bin, 'lark-cli.exe')
    const otherBytes = readFileSync(other)
    const otherManifest = readFileSync(`${other}.shim.json`, 'utf8')
    // The gh pair becomes a first creation again: with both halves gone the next write installs an image where nothing was,
    // so `existing` is undefined and there is no old image to move aside.
    rmSync(shim)
    rmSync(manifest)
    const sentinelName = join(bin, `.gh.exe.${process.pid}.json.tmp`)
    const sentinel = Buffer.from('foreign-sentinel')
    const original = fs.promises.rename
    let gated = false
    fs.promises.rename = async function (from, to) {
      const result = await original.call(this, from, to)
      // Exactly after this attempt's image is installed, a real exclusive-create collision at the name the writer takes
      // next. The sentinel is a genuine foreign file made by `wx`, not a simulated syscall result.
      if (!gated && String(to) === shim && String(from).endsWith('.tmp')) {
        gated = true
        writeFileSync(sentinelName, sentinel, { flag: 'wx' })
      }
      return result
    }
    try {
      syncBuiltinESMExports()
      await expect(writeEnvironment(deployment(), [])).rejects.toThrow()
    } finally { fs.promises.rename = original; syncBuiltinESMExports() }
    // The schedule really landed: without this the file assertions below would describe a state the test never produced.
    expect(gated).toBe(true)
    // The refused name still holds exactly the bytes this test put there, and the image this attempt installed is withdrawn,
    // so a failure before the commit leaves no half pair — no orphan image and no manifest.
    expect(readFileSync(sentinelName)).toEqual(sentinel)
    expect(existsSync(shim)).toBe(false)
    expect(existsSync(manifest)).toBe(false)
    // The pair this write did not create is untouched, and the only temporary is the sentinel this test itself made.
    expect(readFileSync(other)).toEqual(otherBytes)
    expect(readFileSync(`${other}.shim.json`, 'utf8')).toBe(otherManifest)
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([basename(sentinelName)])
    // Once the test removes its own sentinel, the same input completes: the failed attempt left nothing for the next write
    // to refuse, which is what "back to no pair" has to mean.
    rmSync(sentinelName)
    await writeEnvironment(deployment(), [])
    expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
    expect(shimManifest(shim)).toMatchObject({ target: real, digest: digest(shim), generation: generation(shim, 'pe', real, []) })
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('takes a first creation back when its own manifest cannot be read back or committed, by the same rule', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // Both named injection points below are deterministic errors at one operation, not a faked success: the readback reports
    // bytes the write did not put there, and the commit rename is refused. Each is scoped to the exact path this write uses.
    const attempt = async (install: () => () => void): Promise<void> => {
      rmSync(shim, { force: true })
      rmSync(manifest, { force: true })
      const restore = install()
      try { await expect(writeEnvironment(deployment(), [])).rejects.toThrow() }
      finally { restore() }
      // The same rollback rule as the refused name: this attempt's image goes, and no manifest or temporary is left behind.
      expect(existsSync(shim)).toBe(false)
      expect(existsSync(manifest)).toBe(false)
      expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
      // And the directory returns to a usable state, so the rollback did not block the next write.
      await writeEnvironment(deployment(), [])
      expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    }
    // Readback: the manifest temporary is written and closed, then read again before the commit; here that read answers
    // other bytes once, exactly at this write's own temporary name.
    await attempt(() => {
      const originalRead = fs.promises.readFile
      let injected = false
      fs.promises.readFile = async function (path: Parameters<typeof originalRead>[0], options?: Parameters<typeof originalRead>[1]) {
        if (!injected && String(path) === join(bin, `.gh.exe.${process.pid}.json.tmp`)) {
          injected = true
          return '{"format":1}\n' as never
        }
        return originalRead.call(this, path, options) as never
      }
      syncBuiltinESMExports()
      return () => { fs.promises.readFile = originalRead; syncBuiltinESMExports() }
    })
    // Commit: the single rename that would publish the manifest is refused, after the image is already installed.
    await attempt(() => {
      const original = fs.promises.rename
      let injected = false
      fs.promises.rename = async function (from: Parameters<typeof original>[0], to: Parameters<typeof original>[1]) {
        if (!injected && String(to) === manifest && String(from).endsWith('.json.tmp')) {
          injected = true
          throw Object.assign(new Error('injected refusal at the manifest commit'), { code: 'EPERM' })
        }
        return original.call(this, from, to)
      }
      syncBuiltinESMExports()
      return () => { fs.promises.rename = original; syncBuiltinESMExports() }
    })
  })

  it('restores the old image from the aside when the new image cannot be installed, and the old shim starts', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
    // An earlier complete generation under its own manifest, so this write really moves the old image aside and then tries
    // to install a different one. The bytes carry a marker Windows still starts, so the old pair can be started below.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const oldBytes = readFileSync(shim)
    const oldIdentity = statSync(shim).ino
    const oldManifest = readFileSync(manifest, 'utf8')
    const aside = join(bin, `.gh.exe.${process.pid}.previous.tmp`)
    const temporary = join(bin, `.gh.exe.${process.pid}.tmp`)
    // A real holder pins the temporary this attempt has just written, so the rename that installs it meets a genuine EBUSY.
    // No syscall result is faked: the gate only decides when to open the real handle, and every rename still runs for real.
    const original = fs.promises.rename
    const closed: Promise<void>[] = []
    let holder: ReturnType<typeof execFile> | undefined
    let gated = false
    const release = async (): Promise<void> => {
      if (holder === undefined) return
      const exited = closed.pop()
      holder.kill()
      await exited
      holder = undefined
    }
    try {
      fs.promises.rename = async function (from: Parameters<typeof original>[0], to: Parameters<typeof original>[1]) {
        const result = await original.call(this, from, to)
        if (!gated && String(from) === shim && String(to) === aside) {
          gated = true
          const child = execFile(argvFixture(), ['--hold', temporary, '15000'], { windowsHide: true })
          holder = child
          closed.push(new Promise<void>(resolve => child.once('close', () => resolve())))
          await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('error', reject) })
        }
        return result
      }
      syncBuiltinESMExports()
      // The failure has to be this attempt's image install, not some earlier refusal: the gate fired and the refusal names
      // the temporary whose rename was blocked.
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
      expect(gated).toBe(true)
      // The old image is back under its own name from the aside — by file identity, not a copy of its bytes — and the old
      // manifest is untouched, so the pair is the generation that was there.
      expect(readFileSync(shim)).toEqual(oldBytes)
      expect(statSync(shim).ino).toBe(oldIdentity)
      expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
      expect(existsSync(aside)).toBe(false)
      // The old pair really starts its original target.
      expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
      // The only temporary left is this attempt's own, still pinned by the holder; nothing else survives the failure.
      expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([basename(temporary)])
    } finally {
      fs.promises.rename = original
      syncBuiltinESMExports()
      await release()
    }
    // With the holder gone the same write completes in this same live process: its own leftover is cleaned, not mistaken
    // for another writer's file, and the pair becomes one complete generation again.
    await writeEnvironment(deployment(), [])
    expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
    expect(shimManifest(shim)).toMatchObject({ digest: digest(shim), generation: generation(shim, 'pe', real, []) })
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
  })

  it('clears its own held temporary and completes the same write in the same live process after the holder is released', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    writeFileSync(shim, older)
    writeFileSync(manifest, JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) }))
    const oldBytes = readFileSync(shim)
    const oldIdentity = statSync(shim).ino
    const oldManifest = readFileSync(manifest, 'utf8')
    const aside = join(bin, `.gh.exe.${process.pid}.previous.tmp`)
    const temporary = join(bin, `.gh.exe.${process.pid}.tmp`)
    const original = fs.promises.rename
    const closed: Promise<void>[] = []
    let holder: ReturnType<typeof execFile> | undefined
    let gated = false
    const release = async (): Promise<void> => {
      if (holder === undefined) return
      const exited = closed.pop()
      holder.kill()
      await exited
      holder = undefined
    }
    try {
      fs.promises.rename = async function (from: Parameters<typeof original>[0], to: Parameters<typeof original>[1]) {
        const result = await original.call(this, from, to)
        if (!gated && String(from) === shim && String(to) === aside) {
          gated = true
          const child = execFile(argvFixture(), ['--hold', temporary, '15000'], { windowsHide: true })
          holder = child
          closed.push(new Promise<void>(resolve => child.once('close', () => resolve())))
          await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('error', reject) })
        }
        return result
      }
      syncBuiltinESMExports()
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
      expect(gated).toBe(true)
      // The failed attempt leaves the old pair exactly as it was, which is the premise of the retry below.
      expect(readFileSync(shim)).toEqual(oldBytes)
      expect(statSync(shim).ino).toBe(oldIdentity)
      expect(readFileSync(manifest, 'utf8')).toBe(oldManifest)
      expect(existsSync(aside)).toBe(false)
    } finally {
      fs.promises.rename = original
      syncBuiltinESMExports()
      await release()
    }
    // The same process, with the holder gone: the temporary it left under its own pid belongs to it, so the write removes
    // it and completes instead of refusing a file as foreign.
    await writeEnvironment(deployment(), [])
    expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
    expect(shimManifest(shim)).toMatchObject({ digest: digest(shim), generation: generation(shim, 'pe', real, []) })
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(real)
  })

  it('does not delete an active same-process writer\'s image temporary, and the writer that owns it completes', async () => {
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    // A first creation: neither name holds anything, so the only entry B can see under A's name is A's own image temporary.
    // That is the state the independent probe found, made here with two real calls in one process.
    const other = pe(join(dir, 'real', 'gh-live.exe'))
    const second = deployment({ github: { ...testDeployment().github, cli: other } })
    const temporary = join(bin, `.gh.exe.${process.pid}.tmp`)
    const original = fs.promises.rename
    let gated = false
    let enterA: () => void = () => {}
    let resumeA: () => void = () => {}
    const enteredA = new Promise<void>(resolve => { enterA = resolve })
    const gateA = new Promise<void>(resolve => { resumeA = resolve })
    let a: Promise<void> | undefined
    let b: Promise<void> | undefined
    try {
      // The gate decides only when A resumes: its image temporary has really been written and closed, and its real install
      // rename is held until B has run. Every filesystem call below is the native one.
      fs.promises.rename = async function (from, to) {
        if (!gated && String(from) === temporary && String(to) === shim) {
          gated = true
          enterA()
          await gateA
        }
        return original.call(this, from, to)
      }
      syncBuiltinESMExports()
      a = writeEnvironment(second, [])
      await enteredA
      expect(readFileSync(temporary)).toEqual(readFileSync(bridgeFile()))
      // B sees A's complete temporary under the same pid while A is still inside its write. A has not failed and has no
      // record of a failed attempt, so B refuses by that same name instead of consuming it or reporting success.
      b = writeEnvironment(second, [])
      await expect(b).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
    } finally {
      resumeA()
      fs.promises.rename = original
      syncBuiltinESMExports()
      await Promise.allSettled([a, b].filter((promise): promise is Promise<void> => promise !== undefined))
    }
    // A's own rename is the proof B did not delete or consume its file: only the owner's write can complete it.
    expect(shimManifest(shim)).toMatchObject({ target: other, digest: digest(shim), generation: generation(shim, 'pe', other, []) })
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(other)
    // And the same input is not a dead end once no writer is in flight.
    await writeEnvironment(second, [])
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(other)
  })

  it('keeps two successive blocked-command revisions from deleting each other\'s active temporary', async () => {
    // A complete environment first, so both revisions are updates of names that already exist: the first adds `probe-one`,
    // the second adds `probe-one` and `probe-two` while the first is still writing.
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const other = pe(join(dir, 'real', 'gh-live.exe'))
    const second = deployment({ github: { ...testDeployment().github, cli: other } })
    const temporary = join(bin, `.probe-one.exe.${process.pid}.tmp`)
    const shim = join(bin, 'probe-one.exe')
    const original = fs.promises.rename
    let gated = false
    let enterA: () => void = () => {}
    let resumeA: () => void = () => {}
    const enteredA = new Promise<void>(resolve => { enterA = resolve })
    const gateA = new Promise<void>(resolve => { resumeA = resolve })
    let a: Promise<void> | undefined
    let b: Promise<void> | undefined
    try {
      fs.promises.rename = async function (from, to) {
        if (!gated && String(from) === temporary && String(to) === shim) {
          gated = true
          enterA()
          await gateA
        }
        return original.call(this, from, to)
      }
      syncBuiltinESMExports()
      a = writeEnvironment(second, ['probe-one'])
      await enteredA
      expect(readFileSync(temporary)).toEqual(readFileSync(bridgeFile()))
      b = writeEnvironment(second, ['probe-one', 'probe-two'])
      await expect(b).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
    } finally {
      resumeA()
      fs.promises.rename = original
      syncBuiltinESMExports()
      await Promise.allSettled([a, b].filter((promise): promise is Promise<void> => promise !== undefined))
    }
    // The first revision's work is complete: its blocked command is a real refusal shim that exits 1 with its own message,
    // and it did not delete the second revision's anything. The refused revision wrote nothing of its own, so its image
    // need not exist yet; what matters is that the first one survived and no temporary was left.
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    await expect(run(join(bin, 'probe-one.exe'), [])).rejects.toMatchObject({ code: 1,
      stderr: 'probe-one is blocked in this installation; use gh, which acts as agent-bot.\r\n' })
    expect(existsSync(join(bin, 'probe-two.exe'))).toBe(false)
    // Replaying the refused revision once no writer is in flight completes it, and both revisions' shims then exist.
    await writeEnvironment(second, ['probe-one', 'probe-two'])
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    for (const name of ['probe-one', 'probe-two']) {
      await expect(run(join(bin, `${name}.exe`), [])).rejects.toMatchObject({ code: 1,
        stderr: `${name} is blocked in this installation; use gh, which acts as agent-bot.\r\n` })
    }
  })

  it('does not delete an active same-process writer\'s manifest temporary while that write is still running', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    // The image stays the built one and only the fixed prefix changes, so this update's only temporary is the manifest's.
    // Its body is complete and would commit successfully; the point is that another call must not delete it mid-write.
    const other = real
    const second = deployment({ github: { ...testDeployment().github, cli: other, prefix: ['--fixed'] } })
    const temporary = join(bin, `.gh.exe.${process.pid}.json.tmp`)
    const original = fs.promises.rename
    let gated = false
    let enterA: () => void = () => {}
    let resumeA: () => void = () => {}
    const enteredA = new Promise<void>(resolve => { enterA = resolve })
    const gateA = new Promise<void>(resolve => { resumeA = resolve })
    let a: Promise<void> | undefined
    let b: Promise<void> | undefined
    try {
      fs.promises.rename = async function (from, to) {
        if (!gated && String(from) === temporary && String(to) === manifest) {
          gated = true
          enterA()
          await gateA
        }
        return original.call(this, from, to)
      }
      syncBuiltinESMExports()
      a = writeEnvironment(second, [])
      await enteredA
      expect(JSON.parse(readFileSync(temporary, 'utf8'))).toMatchObject({ format: 1, owner: currentSid(), target: other, prefix: ['--fixed'] })
      b = writeEnvironment(second, [])
      await expect(b).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
    } finally {
      resumeA()
      fs.promises.rename = original
      syncBuiltinESMExports()
      await Promise.allSettled([a, b].filter((promise): promise is Promise<void> => promise !== undefined))
    }
    expect(shimManifest(shim)).toMatchObject({ target: other, prefix: ['--fixed'], digest: digest(shim), generation: generation(shim, 'pe', other, ['--fixed']) })
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(JSON.parse((await run(shim, ['--report'])).stdout)).toEqual({ argv0: other, argv: ['--fixed', '--report'], env: {} })
  })

  it('keeps a same-pid temporary with no failed-attempt registration, for both temporary kinds', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    // A same-pid image temporary whose bytes are exactly the built image, and a same-pid manifest temporary whose body is
    // exactly this generation's complete manifest. Neither came from an attempt that ended and recorded it, so the name,
    // the pid and matching bytes are not an ownership proof: both are kept and the write is refused.
    const image = join(bin, `.gh.exe.${process.pid}.tmp`)
    writeFileSync(image, readFileSync(bridgeFile()))
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(`${image} was not written by dsh-superagent`)
    expect(readFileSync(image)).toEqual(readFileSync(bridgeFile()))
    rmSync(image)
    const json = join(bin, `.gh.exe.${process.pid}.json.tmp`)
    const complete = readFileSync(`${shim}.shim.json`)
    writeFileSync(json, complete)
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(`${json} was not written by dsh-superagent`)
    expect(readFileSync(json)).toEqual(complete)
    rmSync(json)
    // The refusal is about ownership, not about refusing every same-pid name forever: with neither file there the write
    // completes and the installed pair is untouched.
    await writeEnvironment(deployment(), [])
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('reclaims a registered failed attempt only while it is the same file, and never reuses the record', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    const shim = join(bin, 'gh.exe')
    const manifest = `${shim}.shim.json`
    const temporary = join(bin, `.gh.exe.${process.pid}.tmp`)
    const aside = join(bin, `.gh.exe.${process.pid}.previous.tmp`)
    // An earlier complete generation, so each attempt really replaces the image and reaches the install rename.
    const older = Buffer.concat([readFileSync(bridgeFile()), Buffer.from('an earlier generation')])
    const olderManifest = (): string => JSON.stringify({ ...shimManifest(shim), digest: digest(shim),
      generation: generation(shim, 'pe', real, []) })
    // One real failed attempt that ends with its own image temporary still on disk: a real holder pins that temporary, so
    // the install rename and the attempt's own cleanup both fail. That is the only situation in which this writer records
    // a leftover. The holder is released before the assertions, and the old pair was put back.
    const failWithHeldTemporary = async (): Promise<void> => {
      writeFileSync(shim, older)
      writeFileSync(manifest, olderManifest())
      const original = fs.promises.rename
      const closed: Promise<void>[] = []
      let holder: ReturnType<typeof execFile> | undefined
      let gated = false
      try {
        fs.promises.rename = async function (from, to) {
          const result = await original.call(this, from, to)
          if (!gated && String(from) === shim && String(to) === aside) {
            gated = true
            const child = execFile(argvFixture(), ['--hold', temporary, '15000'], { windowsHide: true })
            holder = child
            closed.push(new Promise<void>(resolve => child.once('close', () => resolve())))
            await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('error', reject) })
          }
          return result
        }
        syncBuiltinESMExports()
        await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining(temporary) })
        expect(gated).toBe(true)
        expect(existsSync(temporary)).toBe(true)
      } finally {
        fs.promises.rename = original
        syncBuiltinESMExports()
        if (holder !== undefined) {
          const exited = closed.pop()
          holder.kill()
          await exited
        }
      }
      expect(readFileSync(shim)).toEqual(older)
      expect(existsSync(aside)).toBe(false)
    }
    const refused = async (file: string): Promise<void> => {
      await expect(writeEnvironment(deployment(), [])).rejects.toMatchObject({ message: expect.stringContaining(file) })
      expect(existsSync(file)).toBe(true)
    }
    // 1. The same bytes under a new file identity: the record names the file the attempt created, not this name.
    await failWithHeldTemporary()
    const recorded = readFileSync(temporary)
    rmSync(temporary)
    writeFileSync(temporary, recorded)
    await refused(temporary)
    rmSync(temporary)
    // 2. The same file with different bytes.
    await failWithHeldTemporary()
    writeFileSync(temporary, Buffer.concat([readFileSync(bridgeFile()), Buffer.from('edited after the failure')]))
    await refused(temporary)
    rmSync(temporary)
    // 3. The same file reachable under a second name.
    await failWithHeldTemporary()
    const twin = join(dir, 'twin-image.bin')
    linkSync(temporary, twin)
    await refused(temporary)
    rmSync(twin)
    rmSync(temporary)
    // 4. The same file with an explicit deny rule, which this writer never writes and never takes over.
    await failWithHeldTemporary()
    execFileSync('icacls', [temporary, '/deny', '*S-1-5-32-546:(R)'], { windowsHide: true, stdio: 'ignore' })
    await refused(temporary)
    execFileSync('icacls', [temporary, '/remove:d', '*S-1-5-32-546'], { windowsHide: true, stdio: 'ignore' })
    rmSync(temporary)
    // The untouched file of a fresh failure is what the record is for: the retry clears exactly it and completes.
    await failWithHeldTemporary()
    await writeEnvironment(deployment(), [])
    expect(readFileSync(shim)).toEqual(readFileSync(bridgeFile()))
    expect(readdirSync(bin).filter(name => name.endsWith('.tmp'))).toEqual([])
    // The record died with that success: a fresh same-pid temporary under the same name is not licensed by it.
    writeFileSync(temporary, readFileSync(bridgeFile()))
    await refused(temporary)
    rmSync(temporary)
    await writeEnvironment(deployment(), [])
  })

  it('commits a same-image manifest-only change atomically, and keeps the old manifest when that commit fails', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const manifest = `${shim}.shim.json`
    // The image is the built one, so only the manifest changes. The manifest is a separate name and its replace is the
    // whole commit: nothing about the image can be half-written by this update.
    const imageIno = statSync(shim).ino
    const other = pe(join(dir, 'real', 'gh2.exe'))
    // A holder that shares read and write but not delete lets the writer's write-access preflight pass while refusing
    // the rename itself, which is the only deterministic way to fail the commit after the check.
    const holder = execFile(argvFixture(), ['--hold-write', manifest, '8000'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { holder.stdout!.once('data', () => resolve()); holder.once('error', reject) })
    try {
      const before = readFileSync(manifest, 'utf8')
      await expect(writeEnvironment(deployment({ github: { ...testDeployment().github, cli: other } }), []))
        .rejects.toMatchObject({ message: expect.stringContaining('could not be replaced') })
      // The manifest is byte for byte what it was, and the image was never touched — no aside file is left behind either.
      expect(readFileSync(manifest, 'utf8')).toBe(before)
      expect(statSync(shim).ino).toBe(imageIno)
      expect(readdirSync(workerBin(dir)).filter(name => name.endsWith('.tmp'))).toEqual([])
    } finally { holder.kill(); await new Promise<void>(resolve => holder.once('close', () => resolve())) }
    // With the holder gone the same change commits: the manifest names the new target and the image is the same file.
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: other } }), [])
    expect(shimManifest(shim)).toMatchObject({ target: other, digest: digest(shim), generation: generation(shim, 'pe', other, []) })
    expect(statSync(shim).ino).toBe(imageIno)
    expect(JSON.parse((await run(shim, ['--report'])).stdout).argv0).toBe(other)
  })

  it('refuses a target with a second name, and runs the same bytes with one link as the healthy control', async () => {
    // The healthy control first: one link is what an audited target has, and it starts.
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    expect(JSON.parse((await run(shim, ['api'])).stdout)).toEqual({ argv0: real, argv: ['api'], env: {} })
    // A hard link is a second name for the same file, so the bytes the manifest names are reachable under another entry
    // this plugin never audited. The launcher refuses it before CreateProcessW, whatever the TypeScript resolver saw.
    const twin = join(dir, 'real', 'gh-twin.exe')
    linkSync(real, twin)
    expect(fileIdentity(twin).nlink).toBe(2)
    // The manifest is one complete generation over image and target, so the target edit carries the generation that target
    // and this image produce: the refusal below is the launcher's link rule, not a stale generation name.
    const manifest = shimManifest(shim)
    const target = twin
    writeFileSync(`${shim}.shim.json`, JSON.stringify({ ...manifest, target,
      generation: generation(join(workerBin(dir), 'gh.exe'), 'pe', target, []) }))
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('links') })
  })

  it('refuses an image and manifest pair that only happens to sit at a claimed name', async () => {
    await writeEnvironment(deployment(), [])
    const bin = workerBin(dir)
    // A real program this plugin did not build, paired with a structurally valid manifest naming these bytes. The old
    // rule called it the plugin's own because owner and digest agreed, then deleted it as an obsolete command.
    const foreign = pe(join(bin, 'foreign.exe'))
    const body = { format: 1, owner: currentSid(), generation: 'f'.repeat(32), kind: 'pe', target: real, prefix: [],
      removeFromPath: [bin], digest: digest(foreign) }
    writeFileSync(`${foreign}.shim.json`, JSON.stringify(body))
    const before = readFileSync(foreign)
    await expect(writeEnvironment(deployment(), [])).rejects.toThrow(/foreign\.exe/)
    expect(readFileSync(foreign)).toEqual(before)
    expect(JSON.parse(readFileSync(`${foreign}.shim.json`, 'utf8'))).toMatchObject({ digest: digest(foreign) })
  })

  it('refuses a target that is this shim or another copy of the launcher, an unknown kind, and a node target that is not the explicit pair', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const manifest = `${shim}.shim.json`
    const good = shimManifest(shim)
    const write = (value: Record<string, unknown>) => writeFileSync(manifest, JSON.stringify(value))
    // A manifest naming the running image would spawn this shim forever. It is refused before CreateProcessW, and the
    // refusal is a diagnostic and exit code rather than a process this test would have to find and kill.
    write({ ...good, target: shim, generation: generation(shim, 'pe', shim, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('own shims') })
    // Another copy of this launcher, under a name the manifest names and with no manifest beside it, is recognized by
    // the product marker in its bytes: a shim may not start another, so a direct cycle cannot be built through a copy.
    const copy = bridgeAs(join(dir, 'real', 'other.exe'))
    write({ ...good, target: copy, generation: generation(shim, 'pe', copy, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('own shims') })
    // Only the three kinds the plugin writes may be started; anything else is refused rather than guessed at.
    const shell = join(dir, 'real', 'gh.sh')
    writeFileSync(shell, 'exit 0\n')
    write({ ...good, kind: 'shell', target: shell, generation: generation(shim, 'shell', shell, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('kind') })
    // A node target is only the explicit pair: node.exe plus the one absolute Node script it runs. An interpreter with
    // an arbitrary first argument, a relative script, and a file that is not a Node script are each refused.
    const node = process.execPath
    write({ ...good, kind: 'node', target: real, prefix: [join(dir, 'notes.js')],
      generation: generation(shim, 'node', real, [join(dir, 'notes.js')]) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('node.exe') })
    write({ ...good, kind: 'node', target: node, prefix: ['notes.js'],
      generation: generation(shim, 'node', node, ['notes.js']) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    const notes = join(dir, 'notes.txt')
    writeFileSync(notes, '')
    write({ ...good, kind: 'node', target: node, prefix: [notes],
      generation: generation(shim, 'node', node, [notes]) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not a Node script') })
    // The same shim with the manifest this plugin wrote still runs, and the missing manifest is a refusal of its own.
    write(good)
    expect(JSON.parse((await run(shim, ['api'])).stdout)).toEqual({ argv0: real, argv: ['api'], env: {} })
    rmSync(manifest)
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('missing') })
  })

  it('refuses a root-relative or drive-relative target, node script or PATH entry before any OS open, and keeps the accepted forms', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const manifest = `${shim}.shim.json`
    const good = shimManifest(shim)
    const write = (value: Record<string, unknown>) => writeFileSync(manifest, JSON.stringify(value))
    // A root-relative name (one leading separator) and a drive-relative one (`D:dir`) both reach a real file this shim
    // would start, and both are refused: they mean different things to different processes, so the manifest may not name
    // either. A drive-absolute spelling of the same file is the healthy control and still runs.
    const rootRelative = real.replace(/^[A-Za-z]:/, '')
    write({ ...good, target: rootRelative, generation: generation(shim, 'pe', rootRelative, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    const driveRelative = `${real[0]}:${real.slice(3)}`
    write({ ...good, target: driveRelative, generation: generation(shim, 'pe', driveRelative, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    // A node script is judged by the same rule, separately from the interpreter.
    write({ ...good, kind: 'node', target: process.execPath, prefix: [rootRelative],
      generation: generation(shim, 'node', process.execPath, [rootRelative]) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    // A PATH entry the shim removes is judged too: a relative entry cannot be compared against a child's PATH, and a UNC
    // share would make the launcher touch another machine, so both are refused.
    write({ ...good, removeFromPath: [driveRelative], generation: generation(shim, 'pe', real, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    write({ ...good, removeFromPath: ['\\\\server\\share'], generation: generation(shim, 'pe', real, []) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('not absolute') })
    // The refusal is a diagnostic, not a place to echo the manifest's other content: no business argv appears in it.
    write({ ...good, target: rootRelative, generation: generation(shim, 'pe', rootRelative, []) })
    const refused = await run(shim, ['api', '--secret-business-argument']).catch(error => error as Run & { stdout: string })
    expect(refused).toMatchObject({ code: 3, stdout: '' })
    expect((refused as Run).stderr).not.toContain('--secret-business-argument')
    // The healthy control: the drive-absolute target this plugin resolves still starts with the argv unchanged.
    write(good)
    expect(JSON.parse((await run(shim, ['api'])).stdout)).toEqual({ argv0: real, argv: ['api'], env: {} })
  })

  it('refuses a launcher copy named node.exe for both kinds, and starts the real node.exe with an ordinary script', async () => {
    await writeEnvironment(deployment(), [])
    const shim = join(workerBin(dir), 'gh.exe')
    const manifest = `${shim}.shim.json`
    const good = shimManifest(shim)
    const write = (value: Record<string, unknown>) => writeFileSync(manifest, JSON.stringify(value))
    const script = join(dir, 'real', 'agent.mjs')
    writeFileSync(script, 'process.exit(0)\n')
    // A copy of this launcher is a shim whatever its name. This one is named node.exe and carries its own private
    // refusal manifest, so if the outer shim started it the inner shim would print its sentinel instead of running a
    // program. The guard is the one both kinds share, so naming the copy `node.exe` does not make it the interpreter.
    const copy = join(dir, 'nested', 'node.exe')
    bridgeAs(copy)
    writeFileSync(`${copy}.shim.json`, JSON.stringify({ ...good, kind: 'refuse', target: copy, prefix: ['NESTED-SENTINEL'],
      generation: generation(copy, 'refuse', copy, ['NESTED-SENTINEL']) }))
    write({ ...good, kind: 'node', target: copy, prefix: [script], generation: generation(shim, 'node', copy, [script]) })
    const refused = await run(shim, ['api']).catch(error => error as Run)
    expect(refused).toMatchObject({ code: 3, stderr: expect.stringContaining('own shims') })
    expect((refused as Run).stderr).not.toContain('NESTED-SENTINEL')
    // A copy with no manifest beside it is recognized by its product marker, so the same name cannot smuggle it in.
    const bare = join(dir, 'bare', 'node.exe')
    bridgeAs(bare)
    write({ ...good, kind: 'node', target: bare, prefix: [script], generation: generation(shim, 'node', bare, [script]) })
    await expect(run(shim, ['api'])).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('own shims') })
    // The real interpreter this host runs, with an ordinary script, is the healthy control and really completes: the
    // bridge hands it the script and the caller's argv, and node exits 0.
    write({ ...good, kind: 'node', target: process.execPath, prefix: [script],
      generation: generation(shim, 'node', process.execPath, [script]) })
    const completed = await run(shim, ['api', 'user'])
    expect(completed.code).toBe(0)
  })

  it('names only the fixed worker gh shim and the protocol subcommand in the agent git configuration', async () => {
    await writeEnvironment(deployment(), [])
    // The configured CLI may be a Node script with fixed arguments; none of that belongs in a `!` shell fragment, which
    // would hand git a general command string with operator-controlled argv. The shim is the one fixed program.
    const value = execFileSync('git', ['config', '-z', '--file', workerGitConfig(dir), '--get', 'credential.https://github.com.helper'],
      { encoding: 'utf8', windowsHide: true }).replace(/\0$/, '')
    expect(value).toBe(`!'${join(workerBin(dir), 'gh.exe')}' auth git-credential`)
    expect(value).not.toContain('node')
    expect(value).not.toContain(real)
  })

  it('is started by real git as that program, and receives exactly the protocol subcommand and stage', async () => {
    // The real target records the argv it received and answers git's own protocol with a fixed synthetic identity.
    const reportPath = join(dir, 'credential-argv.json')
    await writeEnvironment(deployment({ github: { ...testDeployment().github, cli: real, prefix: ['--credential', reportPath] } }), [])
    const input = 'protocol=https\nhost=github.com\n\n'
    const stdout = execFileSync('git', ['credential', 'fill'], { input, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, GIT_CONFIG_GLOBAL: workerGitConfig(dir), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' } })
    expect(stdout).toContain('username=agent-bot')
    expect(stdout).toContain('password=synthetic-credential')
    // The business argv lives in the private manifest; git added only its own protocol words. Nothing of `git`'s request
    // could become a command, and no operator argv was placed in the shell fragment.
    expect(JSON.parse(readFileSync(reportPath, 'utf8')).argv).toEqual(['--credential', reportPath, 'auth', 'git-credential', 'get'])
  })

  it('starts the shim from the same directory spelled with a space, a quote, a dollar sign and a percent', async () => {
    // Git runs a `!` helper through its own shell even on Windows, so the helper string is observed with a real git for
    // each path shape rather than assumed from POSIX quoting.
    for (const name of ['state with space', "state'quote", 'state$dollar', 'state%percent']) {
      const state = join(dir, name)
      mkdirSync(join(state, 'worker-bin'), { recursive: true })
      const target = pe(join(dir, 'real', `gh-${name.replaceAll(/[^a-z]/gi, '')}.exe`))
      const reportPath = join(state, 'credential-argv.json')
      await writeEnvironment(testDeployment({ stateDir: state, github: { ...testDeployment().github, cli: target, prefix: ['--credential', reportPath] }, feishu: undefined }), [])
      const stdout = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', windowsHide: true,
        env: { ...process.env, GIT_CONFIG_GLOBAL: workerGitConfig(state), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' } })
      expect(stdout, name).toContain('username=agent-bot')
      expect(JSON.parse(readFileSync(reportPath, 'utf8')).argv, name).toEqual(['--credential', reportPath, 'auth', 'git-credential', 'get'])
    }
  })
})

/**
 * The fixture cache the Group 3 tests share. It is a build artifact store, not a test: a published image is reused only
 * when a completion record from the build that made it still matches the file and the fixed source and compiler, so a
 * fake or truncated file is rebuilt instead of run. Each test here works in its own TEMP, so nothing machine-wide is
 * written or deleted.
 */
describe.runIf(WINDOWS)('the fixture cache publishes only what a build of the fixed source completed', () => {
  const protocol = publicationProtocol
  const fixtureSource = join(import.meta.dirname, 'fixtures', 'windows-argv.cs')
  const key = protocol.publishKey(fixtureSource)
  let temp: string
  let cacheDir: string
  let output: string
  beforeEach(() => {
    temp = mkdtempSync(join(dir, 'cache-'))
    cacheDir = join(temp, 'dsh-platform-cli-cache', key)
    mkdirSync(cacheDir, { recursive: true })
    output = join(cacheDir, 'windows-argv.exe')
  })
  /** Runs the real fixture module in a child process with this test's TEMP, and returns what it published. */
  const publishInChild = (extraEnv: Record<string, string> = {}): Promise<{ exit: number | null; stdout: string; stderr: string }> => new Promise((resolve, reject) => {
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'fixtures', 'platform-cli.ts')).href
    const code = `const m = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify({ published: m.argvFixture() }))`
    const child = execFile(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', code],
      { env: { ...process.env, TEMP: temp, TMP: temp, DSH_TEST_BUILD_WAIT_MS: '3000', ...extraEnv }, windowsHide: true })
    let stdout = '', stderr = ''
    child.stdout!.on('data', data => stdout += data)
    child.stderr!.on('data', data => stderr += data)
    child.once('error', reject)
    child.once('close', exit => resolve({ exit, stdout, stderr }))
  })
  /** Plants a file and a record that claim to be this build, with whatever the test wants each half to say. */
  const plant = (bytes: Buffer, record: Record<string, unknown> | undefined): void => {
    writeFileSync(output, bytes)
    if (record !== undefined) writeFileSync(protocol.publicationFile(output), JSON.stringify(record))
  }
  const realRecord = (bytes: Buffer): Record<string, unknown> => ({
    format: 1, key, source: createHash('sha256').update(readFileSync(fixtureSource)).digest('hex'),
    compiler: join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex'),
  })

  it('rebuilds an MZ-and-offset fake, a truncated real image, and a missing or wrong completion record', async () => {
    // The review's fake: 1024 bytes with `MZ` and a legal e_lfanew pointing at zero bytes, which the old shape check
    // accepted. The record below is even a correct record for those bytes, so only the PE check can refuse them.
    const fake = Buffer.alloc(1024)
    fake.write('MZ')
    fake.writeUInt32LE(64, 0x3c)
    plant(fake, realRecord(fake))
    expect(protocol.peProblem(fake)).toBeDefined()
    expect(protocol.published(output, key, fixtureSource)).toBe(false)
    const afterFake = await publishInChild()
    expect(afterFake.exit, afterFake.stderr).toBe(0)
    const published = JSON.parse(afterFake.stdout).published as string
    expect(published).toBe(output)
    expect(readFileSync(output).equals(fake)).toBe(false)
    expect(protocol.published(output, key, fixtureSource)).toBe(true)
    // A truncated real image: the first 2048 bytes of a genuine build, which still carries `MZ` and `PE\0\0` but whose
    // sections run past the end. It is not a publication either.
    const genuine = readFileSync(bridgeFixture())
    const truncated = genuine.subarray(0, 2048)
    expect(truncated.subarray(0, 2).toString()).toBe('MZ')
    expect(protocol.peProblem(truncated)).toContain('past the file')
    plant(truncated, realRecord(truncated))
    expect(protocol.published(output, key, fixtureSource)).toBe(false)
    // A genuine image with no record at all, and one with a record naming other bytes: both are not this publication.
    plant(genuine, undefined)
    expect(protocol.published(output, key, fixtureSource)).toBe(false)
    plant(genuine, { ...realRecord(genuine), digest: 'f'.repeat(64) })
    expect(protocol.published(output, key, fixtureSource)).toBe(false)
    // And a record for another source is refused too, so an edited fixture cannot reuse an old build.
    plant(genuine, { ...realRecord(genuine), source: 'e'.repeat(64) })
    expect(protocol.published(output, key, fixtureSource)).toBe(false)
  })

  it('accepts two concurrent real publish requests as one build, and leaves the loser with the winner\'s artifact', async () => {
    // Two child processes ask for the same fixture at the same moment in the same TEMP. The exclusive lock directory
    // decides which one compiles; the other waits for the completion record and returns the same verified path.
    const first = publishInChild()
    const second = publishInChild()
    const [a, b] = await Promise.all([first, second])
    expect(a.exit, a.stderr).toBe(0)
    expect(b.exit, b.stderr).toBe(0)
    expect(JSON.parse(a.stdout).published).toBe(output)
    expect(JSON.parse(b.stdout).published).toBe(output)
    // One artifact, one record, and a record that matches the artifact it names.
    expect(protocol.published(output, key, fixtureSource)).toBe(true)
    const record = JSON.parse(readFileSync(protocol.publicationFile(output), 'utf8')) as { bytes: number; digest: string }
    expect(readFileSync(output).length).toBe(record.bytes)
    expect(createHash('sha256').update(readFileSync(output)).digest('hex')).toBe(record.digest)
    // No lock is left behind by either process.
    expect(existsSync(`${output}.lock`)).toBe(false)
    // The compiled program really runs, so the artifact was not merely well formed.
    expect(JSON.parse(execFileSync(output, ['--report'], { encoding: 'utf8', windowsHide: true })).argv).toEqual(['--report'])
  })

  it('never deletes a lock whose owner is alive, however old its record is, and fails the waiter at its own bound', async () => {
    // An owner that is really alive and really registered this lock: its record is aged far past any wait bound, which is
    // exactly the case the old rule deleted. Age is not evidence of exit.
    const owner = execFile(process.execPath, ['-e', 'console.log("OWNER-READY"); setTimeout(() => {}, 30000)'], { windowsHide: true })
    await new Promise<void>((resolve, reject) => { owner.stdout!.once('data', () => resolve()); owner.once('error', reject) })
    try {
      const lock = `${output}.lock`
      // The record is the fixed `owner.json` name every version of this protocol reads, and the marker names the
      // generation it registers. The old bytes are named exactly as before, so the test's verdict is about behaviour.
      mkdirSync(lock, { recursive: true })
      writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: owner.pid, started: Date.now() - 121_000, token: 'a'.repeat(24) }))
      writeFileSync(join(lock, `generation.${'a'.repeat(24)}.json`), 'a'.repeat(24))
      const answer = await publishInChild()
      // The child failed at its own bound rather than taking the lock, and the lock is still there with its record intact.
      expect(answer.exit).not.toBe(0)
      expect(`${answer.stderr}${answer.stdout}`).toContain('still held by')
      expect(existsSync(lock)).toBe(true)
      expect(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))).toMatchObject({ pid: owner.pid, token: 'a'.repeat(24) })
      expect(existsSync(join(lock, `generation.${'a'.repeat(24)}.json`))).toBe(true)
      // The artifact was never published, so nothing was handed to a test from a build that never ran.
      expect(existsSync(output)).toBe(false)
    } finally { owner.kill(); await new Promise<void>(resolve => owner.once('close', () => resolve())) }
    // With the owner really gone the very next request recovers the stale lock and publishes.
    const recovered = await publishInChild()
    expect(recovered.exit, recovered.stderr).toBe(0)
    expect(protocol.published(output, key, fixtureSource)).toBe(true)
    expect(existsSync(`${output}.lock`)).toBe(false)
    expect(existsSync(output)).toBe(true)
    expect(existsSync(protocol.publicationFile(output))).toBe(true)
    // The recovered artifact is the one the record names, and it really runs.
    const publication = JSON.parse(readFileSync(protocol.publicationFile(output), 'utf8')) as { bytes: number; digest: string }
    expect(readFileSync(output).length).toBe(publication.bytes)
    expect(createHash('sha256').update(readFileSync(output)).digest('hex')).toBe(publication.digest)
    expect(JSON.parse(execFileSync(output, ['--report'], { encoding: 'utf8', windowsHide: true })).argv).toEqual(['--report'])
  })

  it('recovers one dead-owner lock with exactly one compile when two real waiters race it', async () => {
    // One dead owner's directory: a real pid that has really exited, registered under the generation-named record.
    const ended = execFile(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true })
    await new Promise<void>(resolve => ended.once('close', () => resolve()))
    const lock = `${output}.lock`
    mkdirSync(lock, { recursive: true })
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: ended.pid, started: Date.now() - 60_000, token: 'd'.repeat(24) }))
    writeFileSync(join(lock, `generation.${'d'.repeat(24)}.json`), 'd'.repeat(24))
    const compilerLog = join(temp, 'compiler-runs.log')
    const first = publishInChild({ DSH_TEST_CSC_LOG: compilerLog })
    const second = publishInChild({ DSH_TEST_CSC_LOG: compilerLog })
    const [a, b] = await Promise.all([first, second])
    // Both requests really completed, with the same artifact: neither failed on a lock the other had already taken over.
    expect(a.exit, a.stderr).toBe(0)
    expect(b.exit, b.stderr).toBe(0)
    expect(JSON.parse(a.stdout).published).toBe(output)
    expect(JSON.parse(b.stdout).published).toBe(output)
    // Exactly one compiler run happened: the stale takeover admitted one builder, not two.
    expect(readFileSync(compilerLog, 'utf8').trim().split(/\r?\n/)).toHaveLength(1)
    // One artifact and one record, still agreeing, and no lock left behind by either waiter.
    expect(protocol.published(output, key, fixtureSource)).toBe(true)
    const publication = JSON.parse(readFileSync(protocol.publicationFile(output), 'utf8')) as { bytes: number; digest: string }
    expect(readFileSync(output).length).toBe(publication.bytes)
    expect(createHash('sha256').update(readFileSync(output)).digest('hex')).toBe(publication.digest)
    expect(existsSync(lock)).toBe(false)
  })

  it('keeps a newly registered live owner\'s lock when a late waiter\'s stale check is delayed past the re-registration', async () => {
    // This is the ABA interleaving in real processes. A waiter judges a dead owner's record, then pauses before it acts on
    // that judgment; while it is paused another build wins the reused path and registers a live owner under a new record
    // name; when the late waiter resumes it must not remove the live registration. The pause is the only thing the gate
    // inserts: every filesystem operation, and the ownership answer, remain the real ones.
    const ended = execFile(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true })
    await new Promise<void>(resolve => ended.once('close', () => resolve()))
    const lock = `${output}.lock`
    const deadMarker = `generation.${'e'.repeat(24)}.json`
    mkdirSync(lock, { recursive: true })
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: ended.pid, started: Date.now() - 60_000, token: 'e'.repeat(24) }))
    writeFileSync(join(lock, deadMarker), 'e'.repeat(24))
    const gate = join(temp, 'claim-gate')
    const entered = join(temp, 'claim-entered')
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'fixtures', 'platform-cli.ts')).href
    // The gate pauses the waiter at its first destructive action against the generation it judged: removing the lock
    // directory by rename, or removing a registration name inside it. That is the protocol's own act of takeover, whichever
    // way it is spelled, so the test does not depend on one implementation's internals and every filesystem operation
    // below is still the real one called with the real arguments.
    const code = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const lock = ${JSON.stringify(lock)};
      let paused = false;
      const pause = () => {
        if (paused) return;
        paused = true; fs.writeFileSync(${JSON.stringify(entered)}, 'judged-dead-owner');
        const until = Date.now() + 20000;
        while (!fs.existsSync(${JSON.stringify(gate)})) {
          if (Date.now() > until) throw new Error('schedule gate timeout');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      };
      const renameSync = fs.renameSync, unlinkSync = fs.unlinkSync, rmdirSync = fs.rmdirSync;
      fs.renameSync = function (from, to) { if (String(from) === lock) pause(); return renameSync.call(this, from, to); };
      fs.unlinkSync = function (target) { if (String(target).startsWith(lock + '\\\\') || String(target).startsWith(lock + '/')) pause(); return unlinkSync.call(this, target); };
      fs.rmdirSync = function (target) { if (String(target) === lock) pause(); return rmdirSync.call(this, target); };
      syncBuiltinESMExports();
      const m = await import(${JSON.stringify(moduleUrl)});
      console.log(JSON.stringify({ published: m.argvFixture() }));`
    const waiter = execFile(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', code],
      { env: { ...process.env, TEMP: temp, TMP: temp, DSH_TEST_BUILD_WAIT_MS: '6000', DSH_TEST_CSC_LOG: join(temp, 'late-waiter-runs.log') }, windowsHide: true })
    let stdout = '', stderr = ''
    waiter.stdout!.on('data', data => stdout += data)
    waiter.stderr!.on('data', data => stderr += data)
    const closed = new Promise<{ exit: number | null; stdout: string; stderr: string }>(resolve =>
      waiter.once('close', exit => resolve({ exit, stdout, stderr })))
    try {
      await vi.waitFor(() => expect(existsSync(entered)).toBe(true), { timeout: 20_000, interval: 20 })
      // The live owner wins the same path while the waiter is paused: the old generation's marker and record are gone, and
      // a new generation with a live pid and its own marker now sits under the same lock name.
      rmSync(lock, { recursive: true, force: true })
      mkdirSync(lock)
      const liveToken = 'f'.repeat(24)
      writeFileSync(join(lock, `generation.${liveToken}.json`), liveToken)
      writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, started: Date.now(), token: liveToken }))
      writeFileSync(gate, 'continue-late-waiter')
      const result = await closed
      // The late waiter must not have become a second builder: it never got a lock, so it failed at its own bound instead
      // of publishing beside the live owner, and the live owner's registration is still exactly where it was.
      expect(result.exit).not.toBe(0)
      expect(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))).toMatchObject({ pid: process.pid, token: liveToken })
      expect(existsSync(join(lock, `generation.${liveToken}.json`))).toBe(true)
      expect(existsSync(lock)).toBe(true)
      expect(existsSync(output)).toBe(false)
      // Its own compile never happened, so the compiler log it would have written does not exist.
      expect(existsSync(join(temp, 'late-waiter-runs.log'))).toBe(false)
    } finally {
      if (waiter.exitCode === null) { waiter.kill(); await new Promise<void>(resolve => waiter.once('close', () => resolve())) }
    }
  })

  it('does not take over a lock whose registration never appeared, and does not publish a failed compile', async () => {
    // The mkdir-then-write window: a lock directory with no record yet. A waiter must not assume it is abandoned, because
    // the builder may be between its two steps; it waits, then fails, and the directory it found is still there.
    const lock = `${output}.lock`
    mkdirSync(lock, { recursive: true })
    const answer = await publishInChild()
    expect(answer.exit).not.toBe(0)
    expect(`${answer.stderr}${answer.stdout}`).toContain('has not registered')
    expect(existsSync(lock)).toBe(true)
    expect(readdirSync(lock)).toEqual([])
    expect(existsSync(output)).toBe(false)
    rmSync(lock, { recursive: true, force: true })
    // A compiler that really fails publishes neither an artifact nor a record. The request goes through the same `build`
    // this module uses for its own two sources — the same fixed compiler argument array, the same lock protocol, the same
    // publication check — with an isolated invalid C# source, so the failure below is the real compiler's refusal and the
    // cleanup is the real one, not an assertion about a name that was never built.
    const failing = join(temp, 'not-csharp.cs')
    writeFileSync(failing, 'this is not C#\n')
    const failingKey = protocol.publishKey(failing)
    const failingOut = join(cacheDir, 'not-csharp.exe')
    const compilerLog = join(temp, 'failing-compiler-runs.log')
    const failingRequest = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(resolve => {
      const moduleUrl = pathToFileURL(join(import.meta.dirname, 'fixtures', 'platform-cli.ts')).href
      // `buildProtocol.build` is the module's own build, not a copy of it: a second implementation could pass while the
      // real path stayed broken. The child reports the compiler's own message, so the test cannot pass on a refusal that
      // never reached csc.
      const code = `const m = await import(${JSON.stringify(moduleUrl)})
        const fs = await import('node:fs')
        try {
          m.buildProtocol.build(${JSON.stringify(failing)}, ${JSON.stringify(failingOut)}, ${JSON.stringify(failingKey)})
          console.log(JSON.stringify({ compiled: true }))
        } catch (error) {
          console.log(JSON.stringify({ compiled: false, message: String(error && error.message || error),
            artifact: fs.existsSync(${JSON.stringify(failingOut)}),
            record: fs.existsSync(${JSON.stringify(protocol.publicationFile(failingOut))}) }))
        }`
      const child = execFile(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', code],
        { env: { ...process.env, TEMP: temp, TMP: temp, DSH_TEST_CSC_LOG: compilerLog }, windowsHide: true })
      let stdout = '', stderr = ''
      child.stdout!.on('data', data => stdout += data)
      child.stderr!.on('data', data => stderr += data)
      child.once('error', error => resolve({ exit: null, stdout, stderr: String(error) }))
      child.once('close', exit => resolve({ exit, stdout, stderr }))
    })
    // The child itself completed: it caught the build's failure and reported it, so the evidence below is its own report.
    expect(failingRequest.exit, failingRequest.stderr).toBe(0)
    const outcome = JSON.parse(failingRequest.stdout) as { compiled: boolean; message: string; artifact: boolean; record: boolean }
    // The compiler really ran and really refused: csc was invoked (the log line proves it) and its own error is reported.
    expect(readFileSync(compilerLog, 'utf8').trim().split(/\r?\n/)).toHaveLength(1)
    expect(outcome.compiled).toBe(false)
    expect(outcome.message).toMatch(/Command failed|not C#|error CS/)
    // No artifact, no completion record and no lock: the failed build cleaned up every name it had created.
    expect(outcome.artifact).toBe(false)
    expect(outcome.record).toBe(false)
    expect(existsSync(failingOut)).toBe(false)
    expect(existsSync(protocol.publicationFile(failingOut))).toBe(false)
    expect(existsSync(`${failingOut}.lock`)).toBe(false)
    expect(readdirSync(cacheDir).filter(name => name.endsWith('.tmp'))).toEqual([])
    // And the failed name is not publishable afterwards: the reader refuses it even if someone plants a PE there.
    expect(protocol.published(failingOut, failingKey, failing)).toBe(false)
  })
})

describe('the Windows-only guarantees on this host', () => {  it('are unverified where the Windows fixtures cannot run, and are not claimed as POSIX equivalents', () => {
    // This branch is a report, not a pass. On Windows the real fixtures above ran and proved the guarantees; elsewhere
    // this test states that they are unverified here, rather than turning the whole suite into a skipped placeholder.
    if (WINDOWS) {
      expect(process.platform).toBe('win32')
      return
    }
    expect(WINDOWS).toBe(false)
    expect(process.platform).not.toBe('win32')
  })
})
