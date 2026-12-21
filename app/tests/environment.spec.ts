import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SENSITIVE_ENV_PATTERN, type SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { GIT_LOCATION, agentCredentialHelper, agentVariables, runAsWorker, verifyDirectory, withoutDirectory, workerBin, workerGitConfig, writeEnvironment }
  from '../src/infra/environment.ts'
import { CliError } from '../src/infra/commands.ts'
import { currentSid, fileIdentity, readAcl, SYSTEM_SID } from '../src/infra/windows.ts'
import { testDeployment } from './fixtures/deployment.ts'
import { gitEnv } from './fixtures/git.ts'
import { argvAs, WINDOWS as REAL_WINDOWS } from './fixtures/platform-cli.ts'

// Git and shell subprocesses can exceed the 5s default timeout when the test suite runs in parallel.
vi.setConfig({ testTimeout: 30_000 })
const exec = promisify(execFile)
let dir: string
const program = (path: string, body: string): string => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path }
/**
 * A stand-in CLI on this host: a real PE built from the argv fixture on Windows, because only an image Windows can start
 * is a worker command there, and the original `#!/bin/sh` program everywhere else. The fixture's name `lark-cli.exe`
 * would make it a bot consumer, so the argv-echo name is what a command stand-in wants.
 */
const cliProgram = (path: string, body: string): string => REAL_WINDOWS ? argvAs(path) : program(path, body)
/**
 * The argv a real PE stand-in receives when its name carries no mode: it prints one JSON object describing the argv.
 * `cliProgram` bodies are not consulted on Windows; each test asserts the argv it asked for instead.
 */
const report = (stdout: string): { argv0: string; argv: string[]; env: Record<string, string | null> } => {
  const line = stdout.trim().split(/\r?\n/).pop() ?? ''
  return JSON.parse(line) as { argv0: string; argv: string[]; env: Record<string, string | null> }
}
/**
 * Gives an existing file a second name. A hard link needs no privilege anywhere, so the Windows form of the second-name
 * rule is exercised on the real OS; the POSIX form of the same rule, a file symbolic link, is created in its own test.
 */
const hardLink = (target: string, name: string): number => process.platform === 'win32'
  ? spawnSync('cmd.exe', ['/c', 'mklink', '/H', name, target], { windowsHide: true }).status ?? 1
  : (spawnSync('ln', [target, name], { windowsHide: true }).status ?? 1)
/** True on the host whose boundary is an NTFS DACL rather than POSIX mode bits. */
const WINDOWS = process.platform === 'win32'
/** The current account's SID, read by the independent bridge process. */
const sid = (): string => currentSid()
/** Runs `icacls` with a fixed argument list: a DACL-only edit, no owner change and no SACL, so no privilege is needed. */
const icacls = (...args: string[]): string => execFileSync('icacls', args, { encoding: 'utf8', windowsHide: true })
/** Worker shell environment after DSH strips credential-shaped variables. */
const workerEnv = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SENSITIVE_ENV_PATTERN.test(entry[0])))
/**
 * Runs a program and reports what really happened: its exit code, its stdout and its stderr, rather than throwing a
 * `Command failed` that hides whether a shim refused, the target failed, or the harness gave up waiting. `deadlineMs` is
 * this run's own bound, and a run that reaches it is reported as `timedOut`, which the caller asserts against explicitly —
 * a timeout is never read as a pass. The default is the original 10 s this spec always allowed a shim run: the shim does
 * only fixed, local work, so a run that needs longer is a real failure to report rather than a reason to wait more.
 */
const runCaptured = (command: string, args: string[], options: { env?: NodeJS.ProcessEnv; deadlineMs?: number } = {}):
Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: options.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = '', stderr = '', timedOut = false
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, options.deadlineMs ?? 10_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, timedOut, stdout, stderr }) })
  })
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'environment-')); mkdirSync(join(dir, 'real')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('worker shims', () => {
  it('run a wrapper that calls `gh` by name without reaching the shim again, and keep the caller\'s other PATH entries', async () => {
    if (REAL_WINDOWS) {
      // A real PE stand-in at `real\gh.exe` reports the argv and the PATH it received. The shim is found by bare name,
      // starts that absolute image, and hands it a PATH without the shim directory: a `gh` lookup by name cannot land
      // back on the shim, and the caller's own entries arrive unchanged.
      const target = cliProgram(join(dir, 'real', 'gh.exe'), '')
      await writeEnvironment(testDeployment({ stateDir: dir, github: { ...testDeployment().github, cli: target }, feishu: undefined }), [])
      const bin = workerBin(dir)
      const path = [bin, join(dir, 'venv'), join(dir, 'real')].join(delimiter)
      const run = await runCaptured('gh', ['api', 'user'], {
        env: { ...process.env, PATH: path, DSH_TEST_ENV_KEYS: 'PATH' }, deadlineMs: 10_000,
      })
      // The whole run is reported first, so a failure below names the shim's own exit and words instead of only a timeout.
      expect({ code: run.code, signal: run.signal, timedOut: run.timedOut, stderr: run.stderr }).toEqual({ code: 0, signal: null, timedOut: false, stderr: '' })
      const answer = report(run.stdout)
      expect(answer.argv0).toBe(target)
      expect(answer.argv).toEqual(['api', 'user'])
      expect(answer.env.PATH!.split(delimiter)).toEqual([join(dir, 'venv'), join(dir, 'real')])
      return
    }
    program(join(dir, 'real', 'gh'), 'echo "{\\"login\\":\\"agent-bot\\",\\"config\\":\\"$GH_CONFIG_DIR\\",\\"path\\":\\"$PATH\\"}"')
    const wrapper = program(join(dir, 'gh-agent'), `GH_CONFIG_DIR=${dir}/agent-config exec gh "$@"`)
    await writeEnvironment(testDeployment({ stateDir: dir, github: { ...testDeployment().github, cli: wrapper }, feishu: undefined }), [])
    const bin = workerBin(dir)
    const path = [bin, join(dir, 'venv'), join(dir, 'real'), '/usr/bin', '/bin'].join(':')
    const { stdout } = await exec('gh', ['api', 'user'], { env: { PATH: path }, timeout: 10_000 })
    expect(JSON.parse(stdout)).toEqual({ login: 'agent-bot', config: `${dir}/agent-config`, path: [join(dir, 'venv'), join(dir, 'real'), '/usr/bin', '/bin'].join(':') })
  })
  it('make `lark-cli` fail without a Feishu bot and each blocked command fail with the agent\'s login', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir, feishu: undefined }), ['personal-gh'])
    const bin = workerBin(dir)
    // The refusal is the shim's own fixed message; a Windows console line ends in CRLF.
    const ending = REAL_WINDOWS ? '\r\n' : '\n'
    const bot = REAL_WINDOWS ? 'lark-cli.exe' : 'lark-cli'
    const blocked = REAL_WINDOWS ? 'personal-gh.exe' : 'personal-gh'
    await expect(exec(join(bin, bot), ['im', '+chat-list'])).rejects.toMatchObject({ code: 1, stderr: `lark-cli is unavailable: this installation has no Feishu bot.${ending}` })
    await expect(exec(join(bin, blocked), [])).rejects.toMatchObject({ code: 1, stderr: `personal-gh is blocked in this installation; use gh, which acts as agent-bot.${ending}` })
  })
  it('keep `gh` and `lark-cli` working, and shim no `git`, when the blocked commands name the commands workers need', async () => {
    const gh = cliProgram(join(dir, 'gh-agent.exe'), '')
    const lark = cliProgram(join(dir, 'lark-bot.exe'), '')
    const base = testDeployment()
    await writeEnvironment(testDeployment({ stateDir: dir, github: { ...base.github, cli: gh }, feishu: { ...base.feishu!, cli: lark } }), ['gh', 'git', 'lark-cli'])
    const bin = workerBin(dir)
    const ghRun = await exec(join(bin, REAL_WINDOWS ? 'gh.exe' : 'gh'), ['api', 'user'])
    const larkRun = await exec(join(bin, REAL_WINDOWS ? 'lark-cli.exe' : 'lark-cli'), ['im'])
    if (REAL_WINDOWS) {
      // A real program starts: the argv it reports is the one the worker asked for, forwarded unchanged.
      expect(report(ghRun.stdout).argv).toEqual(['api', 'user'])
      expect(report(larkRun.stdout).argv).toEqual(['im'])
    } else {
      expect([ghRun.stdout, larkRun.stdout]).toEqual(['gh api user\n', 'lark im\n'])
    }
    expect(readdirSync(bin).map(name => name.replace(/\.exe(\.shim\.json)?$/, ''))).not.toContain('git')
  })
  it('replace only what dsh-superagent wrote and refuse anything else in its places', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), ['old-cli'])
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    const bin = workerBin(dir)
    if (REAL_WINDOWS) expect(readdirSync(bin).sort()).toEqual(['gh.exe', 'gh.exe.shim.json', 'lark-cli.exe', 'lark-cli.exe.shim.json'])
    else expect(readdirSync(bin).sort()).toEqual(['gh', 'lark-cli'])
    // A foreign name in the shim directory is refused by name and left byte for byte, whatever it contains.
    const notes = join(bin, REAL_WINDOWS ? 'notes.txt' : 'notes')
    writeFileSync(notes, `notes\nmore\n${readFileSync(join(bin, REAL_WINDOWS ? 'gh.exe' : 'gh'), 'utf8').split('\n')[1] ?? ''}\n`)
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${notes} was not written by dsh-superagent`)
    expect(readFileSync(notes, 'utf8')).toContain('notes')
    rmSync(notes)
    writeFileSync(workerGitConfig(dir), '[user]\n\tname = someone\n')
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${workerGitConfig(dir)} was not written by dsh-superagent`)
    expect(readFileSync(workerGitConfig(dir), 'utf8')).toBe('[user]\n\tname = someone\n')
  })
  it('refuses a symbolic link at a shim name on POSIX, and a hard link of the shim on Windows', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    if (WINDOWS) {
      // A file symbolic link needs a privilege this account does not hold on Windows; a hard link is the second name the
      // OS lets this account create, and the rule is the same one: the file is reachable under a name the plugin did not write.
      const shim = join(workerBin(dir), 'gh.exe')
      expect(hardLink(shim, join(workerBin(dir), 'link.exe'))).toBe(0)
      expect(fileIdentity(join(workerBin(dir), 'link.exe')).nlink).toBe(2)
      await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(/worker-bin[\\/](gh\.exe|link\.exe)/)
      // Neither name was rewritten: the shim and its second name still hold the same original bytes.
      expect(readFileSync(join(workerBin(dir), 'link.exe'))).toEqual(readFileSync(shim))
      expect(readFileSync(join(workerBin(dir), 'link.exe')).subarray(0, 2).toString()).toBe('MZ')
      return
    }
    // The original POSIX negative, restored exactly: a file symbolic link at the shim name, refused by name.
    symlinkSync(join(workerBin(dir), 'gh'), join(workerBin(dir), 'link'))
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow('link was not written by dsh-superagent')
    // The link still points at the shim; the plugin wrote through neither name.
    expect(readFileSync(join(workerBin(dir), 'link'), 'utf8')).toBe(readFileSync(join(workerBin(dir), 'gh'), 'utf8'))
  })
  it('refuses an occupied temporary name instead of writing through it', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    if (REAL_WINDOWS) {
      // The Windows writer's temporary names are its own shape: `.gh.exe.<pid>.tmp` and `.gh.exe.<pid>.json.tmp`. An
      // occupied name is refused unless its bytes are this plugin's own interrupted write, and is left as it was.
      for (const name of [`.gh.exe.${process.pid}.tmp`, `.gh.exe.${process.pid}.json.tmp`]) {
        const file = join(workerBin(dir), name)
        writeFileSync(file, 'someone else')
        await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${file} was not written by dsh-superagent`)
        expect(readFileSync(file, 'utf8')).toBe('someone else')
        rmSync(file)
      }
      // The shim and its manifest themselves were left as the previous start wrote them.
      expect(readdirSync(workerBin(dir)).sort()).toEqual(['gh.exe', 'gh.exe.shim.json', 'lark-cli.exe', 'lark-cli.exe.shim.json'])
      return
    }
    const shimTemp = join(workerBin(dir), `.gh.${process.pid}.tmp`)
    const configTemp = `${workerGitConfig(dir)}.${process.pid}.tmp`
    // The names are this plugin's, and predictable: another process may have left a file, a directory or a link there.
    writeFileSync(shimTemp, 'someone else')
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${shimTemp} was not written by dsh-superagent`)
    expect(readFileSync(shimTemp, 'utf8')).toBe('someone else')
    rmSync(shimTemp)
    writeFileSync(configTemp, 'someone else')
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${configTemp} was not written by dsh-superagent`)
    expect(readFileSync(configTemp, 'utf8')).toBe('someone else')
    rmSync(configTemp)
    // The shim and the git configuration themselves were left as the previous start wrote them.
    expect(readdirSync(workerBin(dir)).sort()).toEqual(['gh', 'lark-cli'])
  })
  it.runIf(WINDOWS)('judges each existing shim\'s own owner and ACL before it is replaced, not only after', async () => {
    const state = join(dir, 'shim-before')
    mkdirSync(state)
    await writeEnvironment(testDeployment({ stateDir: state }), [])
    const shim = join(workerBin(state), REAL_WINDOWS ? 'gh.exe' : 'gh')
    // The file this platform always rewrites is the one made read-only: POSIX renames the shim script into place, while
    // Windows always replaces the manifest, whose bytes name the generation. Either way the replace must fail.
    const replaced = REAL_WINDOWS ? `${shim}.shim.json` : shim
    icacls(shim, '/grant', '*S-1-5-32-544:F')
    if (REAL_WINDOWS) icacls(replaced, '/grant', '*S-1-5-32-544:F')
    expect(readAcl(shim).aces.map(ace => ace.sid)).toContain('S-1-5-32-544')
    // Making the replaced entry read-only is what makes "before" observable: the replace now fails with EPERM, so a run
    // that narrowed the ACL only after the replace leaves the widened rules on disk, while one that judged the entries
    // before the replace has already brought them inside the boundary. A DACL write does not need the read-only bit.
    // The second write names another target, so the manifest really must change: a write that would change nothing is
    // left alone by design (it keeps both files' identity for a restart), and would never reach the replace this test is
    // about. The image is the same bridge either way, so only the manifest is rewritten.
    chmodSync(replaced, 0o444)
    let refused: unknown
    const changed = testDeployment({ stateDir: state, github: { ...testDeployment().github, cli: join(dir, 'real', 'gh-agent.exe') } })
    try {
      await writeEnvironment(changed, []).then(() => undefined, (error: unknown) => { refused = error })
    } finally { chmodSync(replaced, 0o644) }
    expect(refused).toBeInstanceOf(Error)
    // The shim and, on Windows, its manifest were accepted and narrowed before the failing replace: their own ACLs now
    // hold only the boundary, while the shim image still holds the bytes the previous start wrote.
    const judged = REAL_WINDOWS ? [shim, replaced] : [shim]
    for (const entry of judged) {
      const acl = readAcl(entry)
      expect(acl.owner).toBe(sid())
      expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid(), SYSTEM_SID].sort())
    }
    if (REAL_WINDOWS) expect(readFileSync(shim).subarray(0, 2).toString()).toBe('MZ')
    else expect(readFileSync(shim, 'utf8')).toContain('# Written by dsh-superagent')
  })
  it.runIf(WINDOWS)('refuses an existing shim with an explicit deny before replacing it, and leaves it untouched', async () => {
    const state = join(dir, 'shim-deny')
    mkdirSync(state)
    await writeEnvironment(testDeployment({ stateDir: state }), [])
    const shim = join(workerBin(state), REAL_WINDOWS ? 'gh.exe' : 'gh')
    const before = readFileSync(shim)
    // A real explicit deny of this account's read on the existing shim: the entry cannot be verified as the plugin's, so
    // it is refused rather than replaced. A deny is never a widening to undo, and a replace would remove it.
    icacls(shim, '/deny', `*${sid()}:(RD)`)
    let refused: unknown
    try {
      await writeEnvironment(testDeployment({ stateDir: state }), []).then(() => undefined, (error: unknown) => { refused = error })
      expect(String(refused)).toContain(shim)
    } finally {
      icacls(shim, '/remove:d', `*${sid()}`)
      icacls(shim, '/grant', `*${sid()}:F`)
    }
    expect(readFileSync(shim)).toEqual(before)
  })
  it.runIf(WINDOWS)('narrows an existing shim directory and git configuration this account owns that carry another principal\'s access', async () => {
    const state = join(dir, 'state')
    mkdirSync(state)
    await writeEnvironment(testDeployment({ stateDir: state }), [])
    // A real extra Allow ACE for BUILTIN\Administrators on entries this account owns: the production entry must narrow
    // them, and an independent ACL read shows the result rather than trusting the writer's report.
    icacls(workerBin(state), '/grant', '*S-1-5-32-544:(OI)(CI)F')
    icacls(workerGitConfig(state), '/grant', '*S-1-5-32-544:F')
    expect(readAcl(workerBin(state)).aces.map(ace => ace.sid)).toContain('S-1-5-32-544')
    expect(readAcl(workerGitConfig(state)).aces.map(ace => ace.sid)).toContain('S-1-5-32-544')
    await writeEnvironment(testDeployment({ stateDir: state }), [])
    // The managed directory, the configuration file and the shim rewritten after the narrowing all hold only the boundary.
    const shim = join(workerBin(state), REAL_WINDOWS ? 'gh.exe' : 'gh')
    for (const entry of [workerBin(state), workerGitConfig(state), shim]) {
      const acl = readAcl(entry)
      expect(acl.owner).toBe(sid())
      expect([...new Set(acl.aces.map(ace => ace.sid))].sort()).toEqual([sid(), SYSTEM_SID].sort())
    }
  })
  it.runIf(WINDOWS)('refuses to overwrite an existing git configuration whose read is denied, and leaves it untouched', async () => {
    const state = join(dir, 'denied')
    mkdirSync(state)
    await writeEnvironment(testDeployment({ stateDir: state }), [])
    const config = workerGitConfig(state)
    const before = readFileSync(config, 'utf8')
    // A real DACL deny of FILE_READ_DATA for this account: lstat still reports the file, reading it fails with EPERM.
    icacls(config, '/deny', `*${sid()}:(RD)`)
    let refused: unknown
    try {
      // A file the process cannot read cannot be verified as its own, so it must not be replaced.
      await writeEnvironment(testDeployment({ stateDir: state }), []).then(() => undefined, (error: unknown) => { refused = error })
    } finally {
      // Lift the deny before reading the file back, and restore the access the deny split off; the test's own read would
      // otherwise fail for the same reason the product refused.
      icacls(config, '/remove:d', `*${sid()}`)
      icacls(config, '/grant', `*${sid()}:F`)
    }
    expect(String(refused)).toMatch(/worker-gitconfig/)
    expect(readFileSync(config, 'utf8')).toBe(before)
  })
  it('replaces the files it wrote under the project\'s earlier names', async () => {
    if (REAL_WINDOWS) {
      // A Windows shim has no marker line: the earlier generation is its own image-plus-manifest pair, which the next
      // start accepts by digest and removes when the blocked list no longer names it.
      await writeEnvironment(testDeployment({ stateDir: dir }), ['old-cli', 'older-cli'])
      const bin = workerBin(dir)
      expect(readdirSync(bin).sort()).toEqual(['gh.exe', 'gh.exe.shim.json', 'lark-cli.exe', 'lark-cli.exe.shim.json',
        'old-cli.exe', 'old-cli.exe.shim.json', 'older-cli.exe', 'older-cli.exe.shim.json'])
      await writeEnvironment(testDeployment({ stateDir: dir }), [])
      expect(readdirSync(bin).sort()).toEqual(['gh.exe', 'gh.exe.shim.json', 'lark-cli.exe', 'lark-cli.exe.shim.json'])
      expect(readFileSync(workerGitConfig(dir), 'utf8')).toContain('Written by dsh-superagent')
      return
    }
    await writeEnvironment(testDeployment({ stateDir: dir }), ['old-cli', 'older-cli'])
    const legacy = (file: string, name: string) => writeFileSync(file, readFileSync(file, 'utf8').replace('Written by dsh-superagent', `Written by ${name}`))
    legacy(join(workerBin(dir), 'old-cli'), 'dsh-tag'); legacy(join(workerBin(dir), 'older-cli'), 'dsh-freelancer'); legacy(workerGitConfig(dir), 'dsh-go')
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    expect(readdirSync(workerBin(dir)).sort()).toEqual(['gh', 'lark-cli'])
    expect(readFileSync(workerGitConfig(dir), 'utf8')).toContain('Written by dsh-superagent')
  })
})

describe('agent git configuration', () => {
  it('ignores the operator\'s global and system git configuration, also after DSH drops credential-shaped variables', async () => {
    const home = join(dir, 'home'); mkdirSync(home)
    // Operator configuration that rewrites HTTPS to SSH, enables commit signing, and sets a credential helper.
    writeFileSync(join(home, '.gitconfig'), '[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n[commit]\n\tgpgsign = true\n[credential]\n\thelper = osxkeychain\n')
    // A path with a space and, on Windows, backslashes: exactly the shape the helper's shell quoting has to carry.
    const cli = REAL_WINDOWS ? join(dir, 'agent tools', 'gh.exe') : '/opt/agent tools/gh'
    const deployment = testDeployment({ stateDir: dir, github: { ...testDeployment().github, cli } })
    await writeEnvironment(deployment, [])
    // Operator identity variables and git's fallback from the OS username must not apply to worker commits.
    const env = workerEnv({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '12', GIT_AUTHOR_NAME: 'Operator', GIT_COMMITTER_EMAIL: 'operator@example.com', ...agentVariables(dir) })
    const git = async (...args: string[]): Promise<string> => (await exec('git', args, { cwd: dir, env })).stdout.trim()
    await git('init', '-q', 'repo')
    await exec('git', ['-C', 'repo', 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git'], { cwd: dir, env })
    expect(await git('-C', 'repo', 'remote', 'get-url', '--push', 'origin')).toBe('https://github.com/acme/widgets.git')
    // `-z` separates fields with NUL and never quotes the origin path, so the assertion reads the file git actually read
    // and the helper value it parsed back, on either platform.
    expect((await git('config', '-z', '--show-origin', '--get-all', 'credential.https://github.com.helper')).split('\0'))
      .toEqual([`file:${workerGitConfig(dir)}`, agentCredentialHelper(dir, { cli }), ''])
    expect(await git('config', '--get-all', 'credential.helper')).toBe('')
    await expect(git('config', 'commit.gpgsign')).rejects.toThrow()
    await expect(git('config', 'core.abbrev')).rejects.toThrow()
    expect(env).not.toHaveProperty('GIT_AUTHOR_NAME')
    expect(env).not.toHaveProperty('GIT_COMMITTER_EMAIL')
    await expect(git('-C', 'repo', 'commit', '--allow-empty', '-q', '-m', 'without identity')).rejects.toMatchObject({ stderr: expect.stringContaining('no email was given') })
    await git('-C', 'repo', '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', 'commit', '--allow-empty', '-q', '-m', 'with identity')
    expect(await git('-C', 'repo', 'log', '-1', '--format=%an <%ae> / %cn <%ce>')).toBe('Alice <alice@example.com> / Alice <alice@example.com>')
  })
})

it('fails instead of asking the operator\'s askpass helpers when the agent\'s credential helper has no answer', async () => {
  const log = join(dir, 'asked')
  // A stand-in that would record being asked. On Windows the same file is a real PE: it writes the marker when started,
  // so a run that consulted it is visible, and it prints a fixed synthetic secret nothing real depends on.
  const askpass = REAL_WINDOWS ? argvAs(join(dir, 'askpass.exe')) : program(join(dir, 'askpass'), `echo asked >> ${log}; echo operator-secret`)
  const agent = cliProgram(join(dir, 'real', REAL_WINDOWS ? 'gh.exe' : 'gh'), 'exit 0')
  const deployment = testDeployment({ stateDir: dir, github: { ...testDeployment().github, cli: agent } })
  await writeEnvironment(deployment, [])
  const env = workerEnv({ PATH: process.env.PATH, HOME: dir, GIT_ASKPASS: askpass, SSH_ASKPASS: askpass, ...agentVariables(dir) })
  await exec('git', ['init', '-q', 'repo'], { cwd: dir, env })
  await exec('git', ['-C', 'repo', 'config', 'core.askPass', askpass], { cwd: dir, env })
  const fill = exec('git', ['-C', 'repo', 'credential', 'fill'], { cwd: dir, env, timeout: 10_000 })
  fill.child.stdin?.end('protocol=https\nhost=github.com\n\n')
  await expect(fill).rejects.toMatchObject({ stderr: expect.stringContaining('terminal prompts disabled') })
  // No askpass program was started: the deny path is a refusal, not a prompt routed through the operator's helper.
  expect(() => readFileSync(log, 'utf8')).toThrow()
})

it('removes every spelling of a directory from PATH and keeps the other entries', () => {
  mkdirSync(join(dir, 'state', 'worker-bin'), { recursive: true })
  // A real junction on Windows, a directory link on POSIX: both are aliases the OS resolves to the same directory.
  symlinkSync(join(dir, 'state'), join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const bin = join(dir, 'state', 'worker-bin')
  // The fixture joins PATH entries with the running platform's separator, as the worker environment does.
  const path = [`${bin}/`, join(dir, 'link', 'worker-bin'), '/usr/bin', 'node_modules/.bin']
  expect(withoutDirectory(path.join(delimiter), bin)).toBe(['/usr/bin', 'node_modules/.bin'].join(delimiter))
})

/** Minimal SubprocessRuntime backed by child_process.spawn with an isolated global git config. */
const subprocess = (config: string): SubprocessRuntime => ({
  spawn: ({ argv, cwd }: { argv: readonly string[]; cwd: string }) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: gitEnv({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }) })
    const output = { stdout: '', stderr: '' }
    child.stdout.on('data', chunk => { output.stdout += String(chunk) })
    child.stderr.on('data', chunk => { output.stderr += String(chunk) })
    const reader = (name: 'stdout' | 'stderr') => ({ readFrom: () => ({ text: output[name], nextOffset: 0, lossy: false }) })
    const done = new Promise(resolve => child.on('close', code => resolve({ exitCode: code, signal: null })))
    return { done, collected: { stdout: reader('stdout'), stderr: reader('stderr') } }
  },
}) as unknown as SubprocessRuntime
describe('ticket directory check', () => {
  const signal = new AbortController().signal
  const env = () => gitEnv({ GIT_CONFIG_GLOBAL: join(dir, 'global'), GIT_CONFIG_NOSYSTEM: '1' })
  const git = (...args: string[]) => exec('git', args, { cwd: dir, env: env() })
  const check = (directory: string) => verifyDirectory(join(dir, directory), subprocess(join(dir, 'global')), signal)
  beforeEach(() => { writeFileSync(join(dir, 'global'), '[credential]\n\thelper = global-helper\n') })
  it('passes a directory whose repository adds no credentials, and one outside any repository', async () => {
    await git('init', '-q', 'repo')
    await expect(check('repo')).resolves.toBeUndefined()
    // When no config key matches at all, git config --get-regexp exits with status 1.
    writeFileSync(join(dir, 'global'), '')
    await expect(check('real')).resolves.toBeUndefined()
  })
  it('names the credential settings of the repository\'s own configuration', async () => {
    await git('init', '-q', 'repo')
    await git('-C', 'repo', 'config', 'http.https://github.com/.extraheader', 'AUTHORIZATION: basic x')
    await expect(check('repo')).rejects.toThrow('sets http.https://github.com/.extraheader')
  })
  it('fails when git cannot read the repository\'s configuration, instead of passing it', async () => {
    await git('init', '-q', 'repo')
    writeFileSync(join(dir, 'repo', '.git', 'config'), '[core\n')
    await expect(check('repo')).rejects.toThrow(/bad config/)
  })
  it('reports a failed command\'s exit status', async () => {
    const failing = ['sh', '-c', 'echo nope >&2; exit 3']
    const error = await runAsWorker(subprocess(join(dir, 'global')), failing, dir, signal).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CliError)
    expect(error).toMatchObject({ message: 'nope', exitCode: 3 })
  })
})

describe('the repository the host\'s environment names', () => {
  it('is left alone by the tests\' git and named in no worker\'s environment, as when they run inside `git rebase --exec`', async () => {
    // A scratch repository stands for the one under test, which `git rebase --exec` names in GIT_DIR and GIT_WORK_TREE.
    await exec('git', ['init', '-q', 'scratch'], { cwd: dir, env: gitEnv() })
    const config = () => readFileSync(join(dir, 'scratch', '.git', 'config'), 'utf8')
    const before = config()
    vi.stubEnv('GIT_DIR', join(dir, 'scratch', '.git')); vi.stubEnv('GIT_WORK_TREE', join(dir, 'scratch'))
    // The operator's limit on git's search for a repository names none, and stays.
    vi.stubEnv('GIT_CEILING_DIRECTORIES', dir)
    try {
      // What the tests do: a repository of their own, checked as a ticket directory.
      await exec('git', ['init', '-q', 'repo'], { cwd: dir, env: gitEnv({ GIT_CONFIG_GLOBAL: join(dir, 'global'), GIT_CONFIG_NOSYSTEM: '1' }) })
      writeFileSync(join(dir, 'global'), '')
      await expect(verifyDirectory(join(dir, 'repo'), subprocess(join(dir, 'global')), new AbortController().signal)).resolves.toBeUndefined()
      expect(readdirSync(join(dir, 'repo'))).toContain('.git')
      expect(config()).toBe(before)
      // The worker environment, which workers' shells and the host's own commands get, names no repository.
      const env = workerEnv({ ...process.env, ...agentVariables(dir) })
      for (const name of GIT_LOCATION) expect(env, name).not.toHaveProperty(name)
      expect(env.GIT_CEILING_DIRECTORIES).toBe(dir)
    } finally { vi.unstubAllEnvs() }
  })
})
