import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Config, executable, machineOf, resolveDeployment, resolveFeishuBot, type Machine, type Probe } from '../src/deployment.ts'
import { gitEnv } from './fixtures/git.ts'
import { answerKey, argvAs, responses, WINDOWS } from './fixtures/platform-cli.ts'

const exec = promisify(execFile)
let dir: string
let path: string
/** The scripted answers this test's Windows stand-ins read: `["stdout", "stderr", "exitCode"]` per exact argv. */
let table: Record<string, readonly [string, string, string]> = {}
const scripted = (entries: Record<string, readonly [string, string, string]>): void => { table = { ...table, ...entries } }
const program = (file: string, body = ''): string => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file }
/**
 * A stand-in CLI at `file`. On Windows it is a real PE built from the argv fixture, and its answers come from the fixed
 * table keyed by the argv it actually receives: nothing about the program is simulated, only its output is scripted.
 * The fixture's own file name decides a Feishu consumer mode, so a bot stand-in is never named `lark-bot-*.exe`.
 */
const cli = (file: string): string => WINDOWS ? argvAs(file) : program(file)
/** Fake gh CLI signed in as `login` with configurable push access to acme/widgets (including its former name acme/gadgets). */
const gh = (file: string, login: string, push = true): string => {
  if (!WINDOWS) return program(file, `case "$*" in\n  "api user") echo '{"login":"${login}","id":7}' ;;\n  "api repos/acme/"*" --jq {name: .full_name, push: .permissions.push}") echo '{"name":"acme/widgets","push":${push}}' ;;\n  *) exit 1 ;;\nesac`)
  const access = `{"name":"acme/widgets","push":${push}}\n`
  scripted({
    [answerKey('api', 'user')]: [`{"login":"${login}","id":7}\n`, '', '0'],
    [answerKey('api', 'repos/acme/widgets', '--jq', '{name: .full_name, push: .permissions.push}')]: [access, '', '0'],
    [answerKey('api', 'repos/acme/gadgets', '--jq', '{name: .full_name, push: .permissions.push}')]: [access, '', '0'],
  })
  return argvAs(file)
}
/** Fake lark-cli returning canned auth, strict-mode, and bot info responses. */
const lark = (status: object, mode = 'bot', bot: object = { bot: { open_id: 'ou_bot', app_name: 'Widgets Bot' }, code: 0 }): string => {
  if (!WINDOWS) return `case "$*" in\n  "auth status") echo '${JSON.stringify(status)}' ;;\n  "config strict-mode") echo 'strict-mode: ${mode} (source: profile)' ;;\n  "api GET /open-apis/bot/v3/info --as bot --format ndjson") echo '${JSON.stringify(bot)}' ;;\nesac`
  // Every Feishu command of one run answers from this same table; the notification flags are data, not an `env` command.
  scripted({
    [answerKey('auth', 'status')]: [`${JSON.stringify(status)}\n`, '', '0'],
    [answerKey('config', 'strict-mode')]: [`strict-mode: ${mode} (source: profile)\n`, '', '0'],
    [answerKey('api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'ndjson')]: [`${JSON.stringify(bot)}\n`, '', '0'],
  })
  return argvAs(join(dir, 'bin', 'lark-cli.exe'))
}
const minimal = (overrides: Record<string, unknown> = {}) => ({ stateDir: join(dir, 'state'), ...overrides })
const machine = (overrides: Partial<Machine> = {}): Machine => ({ ...machineOf(Config(minimal())), ...overrides })
/**
 * Runs commands like worker shells do, but locally: the stand-ins first on PATH, then the system's git. The scripted
 * table travels in the child's environment, which is also how the product hands a probe its PATH and Feishu flags.
 */
const probe: Probe = async (argv, env) => (await exec(argv[0]!, argv.slice(1), {
  env: { ...process.env, PATH: path, HOME: dir, DSH_TEST_RESPONSES: responses(table), ...env }, windowsHide: true,
})).stdout
const setupError = (place: string, code: string, values: Record<string, unknown> = {}) => expect.objectContaining({ place, code, values: expect.objectContaining(values) })
/** The installed name of a stand-in CLI: the Windows shim form carries `.exe`, because Windows cannot start a bare name. */
const cliOf = (name: string): string => join(dir, 'bin', WINDOWS ? `${name}.exe` : name)
/** A Windows stand-in that answers exactly these commands, and prints its own argv for anything else. */
const answering = (name: string, entries: Record<string, readonly [string, string, string]>): string => {
  scripted(entries)
  return argvAs(join(dir, 'bin', `${name}.exe`))
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'deployment-'))
  mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'state', 'worker-bin'), { recursive: true }); mkdirSync(join(dir, 'widgets', 'src'), { recursive: true })
  table = {}
  path = [join(dir, 'state-link', 'worker-bin'), `${join(dir, 'state', 'worker-bin')}${WINDOWS ? '' : '/'}`, join(dir, 'bin'),
    ...WINDOWS ? [] : ['/usr/bin', '/bin']].join(delimiter)
  gh(cliOf('gh'), 'Agent-Bot')
  lark({ appId: 'cli_bot', brand: 'lark', identities: { bot: { status: 'ready' } } })
  // Stale worker shims with the same binary name must be skipped regardless of PATH normalization or directory aliases.
  WINDOWS ? argvAs(join(dir, 'state', 'worker-bin', 'gh.exe')) : program(join(dir, 'state', 'worker-bin', 'gh'))
  // A real junction needs no privilege on Windows; a POSIX directory link is the same alias there.
  symlinkSync(join(dir, 'state'), join(dir, 'state-link'), process.platform === 'win32' ? 'junction' : 'dir')
  await exec('git', ['init', '-q', join(dir, 'widgets')], { env: gitEnv() })
  await exec('git', ['-C', join(dir, 'widgets'), 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git'], { env: gitEnv() })
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

// Setup spawns CLI subprocesses that can take several seconds when tests run in parallel.
vi.setConfig({ testTimeout: 30_000 })

describe('configuration schema', () => {
  it('requires only the state directory and reads the editable fields through references', () => {
    expect(() => Config({})).toThrow('stateDir')
    const read = machineOf(Config({ stateDir: join(dir, 'state') }))
    // Limits are volatile references that the loader updates in place and callers read when used.
    expect({ ...read, promptMaxChars: read.promptMaxChars.get(), admissionContextMaxPages: read.admissionContextMaxPages.get(),
      admissionContextTimeoutMs: read.admissionContextTimeoutMs.get() })
      .toEqual({ stateDir: join(dir, 'state'), promptMaxChars: 100000, admissionContextMaxPages: 10, admissionContextTimeoutMs: 15000 })
    expect(() => Config(minimal({ stateDir: 'relative/dir' }))).toThrow()
    expect(() => Config(minimal({ stateDir: '~/dir' }))).toThrow()
  })
  it('names keys the configuration does not define, and where the values of older keys live now', () => {
    const raw = minimal({ repository: 'acme/widgets', repositoryPath: '/srv/widgets', blockedCommands: [], author: { name: 'Alice' }, extra: 1 })
    expect(() => machineOf(Config(raw))).toThrow('keys it does not use: repository (now on the GitHub Source), repositoryPath (now in the prepare command of the Execution settings), blockedCommands (now in the Execution settings), author (now prompt text), extra;')
  })
})

describe('setup', () => {
  it('reads the repository from the GitHub Source and the accounts from their CLIs, skipping the worker shims', async () => {
    const deployment = await resolveDeployment(machine(), { repository: 'acme/widgets', cli: WINDOWS ? 'gh.exe' : 'gh' }, probe, path)
    expect(deployment).toMatchObject({ repository: 'acme/widgets', github: { cli: cliOf('gh'), login: 'Agent-Bot', noreply: '7+Agent-Bot@users.noreply.github.com' } })
    expect(WINDOWS ? deployment.github : { ...deployment.github, kind: undefined, prefix: undefined })
      .toEqual({ cli: cliOf('gh'), login: 'Agent-Bot', noreply: '7+Agent-Bot@users.noreply.github.com', kind: 'pe', prefix: [] })
    expect(deployment).not.toHaveProperty('feishu')
    // A renamed repository is still resolved by its old name; notifications carry GitHub's current full_name.
    expect((await resolveDeployment(machine(), { repository: 'acme/gadgets', cli: WINDOWS ? 'gh.exe' : 'gh' }, probe, path)).repository).toBe('acme/widgets')
  })
  it('names what setup needs and where it is set', async () => {
    const cliName = WINDOWS ? 'gh.exe' : 'gh'
    const needs = (place: string, code: string, values: Record<string, unknown>, github: unknown) =>
      expect(resolveDeployment(machine(), github, probe, path)).rejects.toEqual(setupError(place, code, values))
    const repository = 'acme/widgets'
    await needs('github', 'repositoryUnset', {}, { cli: cliName })
    await needs('github', 'agentCliUnset', {}, { repository })
    // A named file that is not there is reported with its own reason: on Windows a missing image cannot be started.
    const missing = { output: WINDOWS ? `${join(dir, 'missing')} cannot be started: it does not exist` : `${join(dir, 'missing')} is not an executable file` }
    await needs('github', 'agentCliMissing', missing, { repository, cli: join(dir, 'missing') })
    await needs('github', 'agentCliMissing', { output: 'bin/gh must be a command name or an absolute path' }, { repository, cli: 'bin/gh' })
    // A CLI whose `api user` fails cannot prove a signed-in account.
    const signedOut = WINDOWS ? answering('gh-broken', { [answerKey('api', 'user')]: ['', 'not logged in\n', '1'] })
      : program(join(dir, 'bin', 'gh-broken'), 'exit 1')
    await needs('github', 'agentCliSignedOut', { output: WINDOWS ? expect.stringContaining('not logged in') : expect.anything() }, { repository, cli: signedOut })
    await needs('github', 'repositoryReadOnly', { account: 'Agent-Bot', repository: 'acme/widgets' }, { repository, cli: gh(cliOf('gh-reader'), 'Agent-Bot', false) })
    // Signed in, but the account cannot read the repository, or the CLI names no account.
    const unreadable = WINDOWS ? answering('gh-outsider', {
      [answerKey('api', 'user')]: ['{"login":"Agent-Bot","id":7}\n', '', '0'],
      [answerKey('api', 'repos/acme/widgets', '--jq', '{name: .full_name, push: .permissions.push}')]: ['', 'HTTP 404\n', '1'],
    }) : program(join(dir, 'bin', 'gh-outsider'),
      `case "$*" in\n  "api user") echo '{"login":"Agent-Bot","id":7}' ;;\n  *) echo 'HTTP 404' >&2; exit 1 ;;\nesac`)
    const output = expect.stringContaining('HTTP 404') as unknown
    await needs('github', 'repositoryUnreadable', { account: 'Agent-Bot', repository: 'acme/widgets', output }, { repository, cli: unreadable })
    const anonymous = WINDOWS ? answering('gh-anonymous', { [answerKey('api', 'user')]: ['{}\n', '', '0'] })
      : program(join(dir, 'bin', 'gh-anonymous'), `echo '{}'`)
    await needs('github', 'agentCliNoAccount', {}, { repository, cli: anonymous })
    expect(() => executable('nothing-here', join(dir, 'bin'))).toThrow('nothing-here is not an executable file on PATH')
  })
  it('reads the Feishu bot from a bot-only lark-cli, or finds none when the Feishu Source names no CLI', async () => {
    const cliName = WINDOWS ? 'lark-cli.exe' : 'lark-cli'
    expect(await resolveFeishuBot(machine(), {}, probe, path)).toBeUndefined()
    const bot = { cli: cliOf('lark-cli'), appId: 'cli_bot', brand: 'lark', botId: 'ou_bot', name: 'Widgets Bot' }
    // On Windows the resolved target is recorded too: the interpreter kind and the fixed prefix a shim starts it with.
    expect(await resolveFeishuBot(machine(), { cli: cliName }, probe, path)).toEqual(WINDOWS ? { ...bot, kind: 'pe', prefix: [] } : bot)
    const refuses = async (code: string, values: Record<string, unknown> = {}) =>
      expect(resolveFeishuBot(machine(), { cli: cliName }, probe, path)).rejects.toEqual(setupError('feishu', code, values))
    lark({ identities: { bot: { status: 'ready' } } })
    await refuses('feishuNoApp')
    lark({ appId: 'cli_bot', identities: { bot: { status: 'missing' } } })
    await refuses('feishuBotNotReady', { app: 'cli_bot', status: 'missing' })
    lark({ appId: 'cli_bot', identities: { bot: { status: 'ready' } } }, 'off')
    await refuses('feishuUserIdentity', { mode: 'off' })
    lark({ appId: 'cli_bot', identities: { bot: { status: 'ready' } } }, 'bot', { code: 0, data: {} })
    await refuses('feishuNoBot')
    if (WINDOWS) scripted({ [answerKey('auth', 'status')]: ['', 'not configured\n', '1'] })
    else program(join(dir, 'bin', 'lark-cli'), 'echo "not configured" >&2; exit 1')
    await refuses('feishuCliFailed', { output: expect.stringContaining('not configured') })
  })
})
