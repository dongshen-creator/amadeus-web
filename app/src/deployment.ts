/** Plugin configuration and startup verification for repository access and agent CLI identities. */
import { LIMITS } from './limits.ts'
import { accessSync, closeSync, constants, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { basename, delimiter, extname, join } from 'node:path'
import type { Volatile } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { runAsWorker, sameDirectory, withoutDirectory, workerBin } from './infra/environment.ts'
import { nativeAbsolute } from './infra/platform.ts'
import { SetupError } from './setup.ts'

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** A schema field naming a directory: a drive-absolute or POSIX absolute path, never drive-relative or UNC (see `nativeAbsolute`). */
const absolute = (description: string) => s.string().pattern(/^(?:[A-Za-z]:[\\/]|\/(?!\/))/).description(`${description} Absolute path.`)
/** Plugin configuration of the dsh-superagent entry. Volatile fields apply without a restart because dsh-superagent reads them on each use; changing `stateDir` remounts the plugin. */
export const Config = s.object({
  stateDir: absolute('Directory for the database, locks, worker shims, the agent\'s git configuration and, by default, the ticket directories.').required(),
  promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(100000)
    .description('Largest saved prompt configuration, in characters.').volatile(),
  admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10)
    .description('Pages of thread context one assessment may read.').volatile(),
  admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1)
    .default(15000).description('Time limit of one context read during an assessment, in milliseconds.').volatile(),
})
export type DeploymentConfig = ReturnType<typeof Config>
export interface Machine {
  stateDir: string
  promptMaxChars: Volatile<number>
  admissionContextMaxPages: Volatile<number>
  admissionContextTimeoutMs: Volatile<number>
}
const MOVED: Record<string, string> = {
  repository: 'on the GitHub Source', branchPrefix: 'in the prepare command of the Execution settings', github: 'on the GitHub Source',
  feishu: 'on the Feishu Source', author: 'prompt text', repositoryPath: 'in the prepare command of the Execution settings',
  worktreeRoot: 'the ticket directory of the Execution settings', blockedCommands: 'in the Execution settings',
}

/** Read machine settings and reject unknown configuration keys (naming where deprecated keys moved). */
export function machineOf(config: DeploymentConfig): Machine {
  const unknown = Object.keys(config).filter(key => !(key in (Config.dict ?? {})))
  if (unknown.length) throw new Error(`dsh-superagent configuration has keys it does not use: ${unknown.map(key => MOVED[key] ? `${key} (now ${MOVED[key]})` : key).join(', ')}; docs/006-deployment.md lists the keys`)
  const { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config
  // The schema admits both path forms so one configuration file can be read anywhere; the running
  // platform then accepts only what it can address, refusing a drive path on POSIX and a UNC path here.
  if (!nativeAbsolute(stateDir)) throw new Error(`stateDir must be an absolute path this platform addresses: ${stateDir}`)
  return { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs }
}

export const GithubAccountsSchema = z.object({
  repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, 'owner/name').default(''),
  cli: z.string().trim().default(''),
})
export const FeishuBotSchema = z.object({ cli: z.string().trim().default('') })
/** Source configuration keys that affect deployment setup and trigger a restart when changed. */
export const SETUP_FIELDS: Readonly<Record<string, readonly string[]>> = { github: Object.keys(GithubAccountsSchema.shape), feishu: Object.keys(FeishuBotSchema.shape) }

/** The configured agent CLI: its absolute program, how it is started, and any fixed leading arguments (a node script). */
export interface CliTarget { cli: string; kind?: TargetKind; prefix?: string[] }
export interface Deployment extends Machine {
  repository: string
  github: CliTarget & { login: string; noreply: string }
  feishu?: FeishuBot
}
export interface FeishuBot extends CliTarget { appId: string; brand: 'feishu' | 'lark'; botId: string; name: string }

/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
export function executable(name: string, path: string, exclude?: string): string {
  if (process.platform === 'win32') {
    // Windows finds a bare name through PATHEXT and judges what it finds as a native image; both are the same rules
    // `resolveTarget` applies, so the two entry points cannot disagree about which file a configuration names.
    const named = nativeAbsolute(name)
    if (!named && /[\\/]/.test(name)) throw new Error(`${name} must be a command name or an absolute path`)
    if (named) {
      const problem = nativeProblem(name)
      if (problem) throw new Error(`${name} cannot be started: ${problem}`)
      return name
    }
    return nativeByName(name, path, exclude)
  }
  // A name carrying a separator is a path, and a path must be absolute: on Windows `C:\tools\gh` and
  // `\\server\share\gh` both carry one, and neither may be searched for as a bare name.
  const named = nativeAbsolute(name)
  if (!named && /[\\/]/.test(name)) throw new Error(`${name} must be a command name or an absolute path`)
  const candidates = named ? [name] : path.split(delimiter).filter(dir => nativeAbsolute(dir) && !(exclude && sameDirectory(dir, exclude))).map(dir => join(dir, name))
  for (const candidate of candidates) {
    try { if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate } }
    catch { /* Not an executable file here; try the next PATH directory. */ }
  }
  throw new Error(`${name} is not an executable file${named ? '' : ' on PATH'}`)
}

/** What the Windows launcher starts: a native image, or `node.exe` with one explicitly named script. */
export type TargetKind = 'pe' | 'node'
export interface ResolvedTarget {
  /** The absolute program Windows starts. */
  file: string
  kind: TargetKind
  /** Fixed leading arguments, such as the script a `node.exe` target runs. */
  prefix: string[]
}

/** Extensions Windows can start directly as a native image; `.com` is the same historical PE form. */
const NATIVE_EXTENSIONS = new Set(['.exe', '.com'])
/** Script files an explicit `node.exe` target may run. Naming one of these asks for Node, never for a shell. */
const NODE_SCRIPTS = new Set(['.js', '.mjs', '.cjs'])
/** What the host's PATHEXT search order is when the variable is unset, as cmd.exe documents it. */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC'

/**
 * Why `file` cannot be started as a native image, or undefined when it can. The name's extension must be one Windows
 * starts directly and the file must actually be a PE image with one name: an extensionless copy, a shell wrapper renamed
 * to `.exe`, a directory or a hard link is refused, whatever its mode bits say.
 */
function nativeProblem(file: string): string | undefined {
  let entry
  try { entry = statSync(file) } catch { return 'it does not exist' }
  if (!entry.isFile()) return 'it is not a regular file'
  if (entry.nlink !== 1) return `it has ${entry.nlink} links`
  const extension = extname(file).toLowerCase()
  if (!NATIVE_EXTENSIONS.has(extension)) return `it is not a native Windows executable (${extension || 'no extension'})`
  let handle
  try {
    handle = openSync(file, 'r')
    const header = Buffer.alloc(2)
    readSync(handle, header, 0, 2, 0)
    if (header[0] !== 0x4d || header[1] !== 0x5a) return 'it is not a PE image'
  } catch (error) { return `it cannot be read: ${(error as Error).message}` }
  finally { if (handle !== undefined) closeSync(handle) }
  return undefined
}

/** The PATH directories this deployment may search, in order, with the real shim directory and its aliases removed. */
function searchPath(path: string, exclude: string | undefined): string[] {
  return path.split(delimiter).filter(dir => nativeAbsolute(dir) && !(exclude && sameDirectory(dir, exclude)))
}

/**
 * The directory entry's own spelling of `name`. Windows matches file names without regard to case, so the search above
 * can name `gh.EXE` for a file stored as `gh.exe`; the manifest records the name the OS reports, which is also the name
 * a second lookup would find. A directory that cannot be listed keeps the caller's spelling.
 */
function entryName(dir: string, name: string): string {
  let entries: string[]
  try { entries = readdirSync(dir) } catch { return name }
  return entries.find(entry => entry.toLowerCase() === name.toLowerCase()) ?? name
}

/** A bare name's absolute form when it is a native image, searching PATH then PATHEXT as Windows does. */
function nativeByName(name: string, path: string, exclude: string | undefined): string {
  const extension = extname(name).toLowerCase()
  if (extension) {
    // An explicit extension names one file: a wrapper extension is refused rather than bypassed by a later candidate.
    if (!NATIVE_EXTENSIONS.has(extension)) throw new Error(`${name} is a ${extension} file; a Windows worker command runs only a native .exe, or an explicit node.exe with a .js/.mjs/.cjs script`)
    for (const dir of searchPath(path, exclude)) {
      if (!existsSync(join(dir, name))) continue
      const candidate = join(dir, entryName(dir, name))
      const problem = nativeProblem(candidate)
      if (problem) throw new Error(`${candidate} cannot be started: ${problem}`)
      return candidate
    }
    throw new Error(`${name} is not an executable file on PATH`)
  }
  // Windows tries each PATHEXT extension in each directory. A wrapper found first is a refusal, not something to skip:
  // the operator configured a name that resolves to a program this plugin will not hand to a shell.
  const extensions = (process.env.PATHEXT ?? DEFAULT_PATHEXT).split(';').filter(entry => entry.length > 0)
  for (const dir of searchPath(path, exclude)) {
    for (const suffix of extensions) {
      if (!existsSync(join(dir, name + suffix))) continue
      const candidate = join(dir, entryName(dir, name + suffix))
      if (!NATIVE_EXTENSIONS.has(suffix.toLowerCase())) throw new Error(`${candidate} is a ${suffix.toLowerCase()} file; a Windows worker command runs only a native .exe, or an explicit node.exe with a .js/.mjs/.cjs script`)
      const problem = nativeProblem(candidate)
      if (problem) throw new Error(`${candidate} cannot be started: ${problem}`)
      return candidate
    }
  }
  throw new Error(`${name} is not an executable file on PATH`)
}

/** The `node.exe` this host provides, which an explicit script target is started with. */
function nodeProgram(path: string, exclude: string | undefined): string {
  for (const dir of searchPath(path, exclude)) {
    const candidate = join(dir, 'node.exe')
    if (!existsSync(candidate)) continue
    const problem = nativeProblem(candidate)
    if (problem) throw new Error(`${candidate} cannot be started: ${problem}`)
    return candidate
  }
  throw new Error('node.exe is not an executable file on PATH, so the named script has no interpreter')
}

/** The one script an explicit Node target runs: a plain single-link file the operator named, never a package entry. */
function scriptFile(name: string, path: string, exclude: string | undefined): string {
  const named = nativeAbsolute(name)
  if (!named && /[\\/]/.test(name)) throw new Error(`${name} must be a command name or an absolute path`)
  const candidates = named ? [name] : searchPath(path, exclude).map(dir => join(dir, name))
  for (const candidate of candidates) {
    let entry
    try { entry = statSync(candidate) } catch { continue }
    if (!entry.isFile()) continue
    if (entry.nlink !== 1) throw new Error(`${candidate} has ${entry.nlink} links; a script target runs one file this plugin can inspect`)
    return candidate
  }
  throw new Error(`${name} is not a script file${named ? '' : ' on PATH'}`)
}

/**
 * Resolves what a worker command starts, and how. On Windows a native PE starts directly; a `.js`/`.mjs`/`.cjs` name
 * means the host's own `node.exe` runs that one script, and an explicit `node.exe <script>` argv is resolved the same way
 * by `resolveArgv`. The script is resolved now and recorded in the fixed prefix, so nothing searches a bare name or reads
 * a package manifest later. A `.cmd`, `.bat`, `.ps1` or extensionless target fails closed: this plugin never hands a
 * worker command to cmd, sh or PowerShell, and never infers an npm script entry. On POSIX the file is the executable it
 * always was, started directly.
 */
export function resolveTarget(name: string, path: string = process.env.PATH ?? '', exclude?: string): ResolvedTarget {
  if (process.platform !== 'win32') return { file: executable(name, path, exclude), kind: 'pe', prefix: [] }
  const extension = extname(name).toLowerCase()
  if (NODE_SCRIPTS.has(extension)) {
    const script = scriptFile(name, path, exclude)
    return { file: nodeProgram(path, exclude), kind: 'node', prefix: [script] }
  }
  // A name with a separator must be an absolute path this platform addresses; a relative or UNC name is refused rather
  // than searched for as a bare name.
  if (!nativeAbsolute(name) && /[\\/]/.test(name)) throw new Error(`${name} must be a command name or an absolute path`)
  // An absolute path is judged by the same rules as a found one; a bare name is searched as Windows does.
  const file = nativeAbsolute(name) ? name : nativeByName(name, path, exclude)
  if (nativeAbsolute(name)) {
    const problem = nativeProblem(file)
    if (problem) throw new Error(`${name} cannot be started: ${problem}`)
  }
  return { file, kind: 'pe', prefix: [] }
}

/**
 * Resolves a configured argument vector: its first element is the program, the rest are fixed arguments. An explicit
 * `node.exe <script>` is a node target: the host's `node.exe` is the program, and the one named script is resolved and
 * recorded as its fixed first argument, so the launcher never searches a bare name or reads a package manifest.
 */
export function resolveArgv(argv: readonly string[], path: string = process.env.PATH ?? '', exclude?: string): ResolvedTarget {
  const [program, ...rest] = argv
  if (program === undefined) throw new Error('the command names no program')
  const target = resolveTarget(program, path, exclude)
  // A bare `node.exe` is a native program; with exactly one script after it, the pair is the explicit node target.
  if (target.kind !== 'pe' || basename(target.file).toLowerCase() !== 'node.exe' || rest.length === 0) {
    return { ...target, prefix: [...target.prefix, ...rest] }
  }
  const [first, ...more] = rest as [string, ...string[]]
  const script = scriptFile(first, path, exclude)
  if (!NODE_SCRIPTS.has(extname(script).toLowerCase())) {
    throw new Error(`${first} is not a Node script; an explicit node.exe target runs one .js, .mjs or .cjs file`)
  }
  return { file: target.file, kind: 'node', prefix: [script, ...more] }
}

export type Probe = (argv: string[], env?: Record<string, string | undefined>) => Promise<string>
/** Run startup checks through DSH's worker subprocess service with worker shims removed from PATH so a `gh` wrapper script reaches the real binary. */
export function workerProbe(subprocess: SubprocessRuntime, stateDir: string, cwd: string, signal: AbortSignal): Probe {
  const path = withoutDirectory(process.env.PATH ?? '', workerBin(stateDir))
  // PATH and a caller's variables travel in the spawn spec's `env` field, which the public subprocess service merges
  // over its own scrubbed environment; no `env` program is started to set them.
  return (argv, env) => runAsWorker(subprocess, argv, cwd, AbortSignal.any([signal, AbortSignal.timeout(60_000)]), { PATH: path, ...env })
}

const GithubUser = z.object({ login: z.string().regex(/^[A-Za-z0-9-]+$/), id: z.number().int().positive() })
const RepositoryAccess = z.object({ name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), push: z.boolean().nullable() })
function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined /* Non-JSON output; the caller surfaces the setup failure. */ }
  const result = schema.safeParse(value)
  return result.success ? result.data : undefined
}
/** Verify the agent's GitHub CLI identity and push access to the configured repository. */
export async function resolveDeployment(machine: Machine, github: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<Deployment> {
  const { stateDir } = machine
  const accounts = GithubAccountsSchema.parse(github ?? {})
  const remote = accounts.repository
  if (!remote) throw new SetupError('repositoryUnset')
  if (!accounts.cli) throw new SetupError('agentCliUnset')
  let target: ResolvedTarget
  try { target = resolveTarget(accounts.cli, path, workerBin(stateDir)) } catch (error) { throw new SetupError('agentCliMissing', { output: reason(error) }) }
  const cli = target.file
  const cliArgv = [cli, ...target.prefix]
  // Probes start the resolved program the way a shim will: a node target gets its audited script as fixed argv.
  const text = await probe([...cliArgv, 'api', 'user']).catch((error: unknown) => { throw new SetupError('agentCliSignedOut', { output: reason(error) }) })
  const agent = parsed(GithubUser, text)
  if (!agent) throw new SetupError('agentCliNoAccount')
  // Use the canonical repository name returned by GitHub so renamed repositories match incoming notifications.
  const access = parsed(RepositoryAccess, await probe([...cliArgv, 'api', `repos/${remote}`, '--jq', '{name: .full_name, push: .permissions.push}']).catch((error: unknown) => {
    throw new SetupError('repositoryUnreadable', { account: agent.login, repository: remote, output: reason(error) })
  }))
  if (!access) throw new SetupError('repositoryUnreported', { repository: remote })
  const repository = access.name
  if (access.push !== true) throw new SetupError('repositoryReadOnly', { account: agent.login, repository })
  return { ...machine, repository, github: { cli, login: agent.login, noreply: `${agent.id}+${agent.login}@users.noreply.github.com`, kind: target.kind, prefix: target.prefix } }
}

const AuthStatus = z.object({ appId: z.string().regex(/^cli_[A-Za-z0-9]+$/), brand: z.enum(['feishu', 'lark']).default('feishu'), identities: z.object({ bot: z.object({ status: z.string() }) }) })
const BotInfo = z.object({ bot: z.object({ open_id: z.string().regex(/^ou_[A-Za-z0-9]+$/), app_name: z.string().default('') }) })
/**
 * Verify that the configured Feishu CLI is authenticated as a bot and restricted to strict mode `bot`.
 * Workers invoke this CLI as `lark-cli`, so a CLI that also permits a user identity would let workers act as that user.
 */
export async function resolveFeishuBot(machine: Machine, feishu: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<FeishuBot | undefined> {
  const { cli: name } = FeishuBotSchema.parse(feishu ?? {})
  if (!name) return undefined
  const fail = (error: unknown): never => { throw error instanceof SetupError ? error : new SetupError('feishuCliFailed', { output: reason(error) }) }
  let target: ResolvedTarget
  try { target = resolveTarget(name, path, workerBin(machine.stateDir)) } catch (error) { return fail(error) }
  const cli = target.file
  // The notifier flags travel in the spawn spec's `env`, not as an `env` command before the CLI.
  const flags = { LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' }
  const run = (...args: string[]): Promise<string> => probe([cli, ...target.prefix, ...args], flags).catch(fail)
  const text = await run('auth', 'status')
  const status = parsed(AuthStatus, text.slice(text.indexOf('{')))
  if (!status) return fail(new SetupError('feishuNoApp'))
  if (status.identities.bot.status !== 'ready') fail(new SetupError('feishuBotNotReady', { app: status.appId, status: status.identities.bot.status }))
  const mode = /strict-mode:\s*(\w+)/.exec(await run('config', 'strict-mode'))?.[1]
  if (mode !== 'bot') fail(new SetupError('feishuUserIdentity', { mode: mode ?? 'unknown' }))
  // `--format json` unwraps only `data`, whereas this endpoint returns the payload under `bot`.
  const info = parsed(BotInfo, (await run('api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'ndjson')).split('\n')[0] ?? '')
  if (!info) return fail(new SetupError('feishuNoBot'))
  return { cli, appId: status.appId, brand: status.brand, botId: info.bot.open_id, name: info.bot.app_name, kind: target.kind, prefix: target.prefix }
}
