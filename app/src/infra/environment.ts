/**
 * Process environment and CLI shims that bind git, gh, and lark-cli to the deployment's accounts and block disallowed commands.
 * Variables read by workers avoid `KEY|PASSWORD|SECRET|TOKEN` in their names because DSH strips credential-shaped variables from child environments.
 * Provides default-path guardrails rather than an OS-level security boundary, as workers run under the operator's OS user.
 *
 * On Windows a shim is a copy of the built bridge under the command's name (`gh.exe`), beside a private manifest
 * (`gh.exe.shim.json`) naming what it starts. No shell sits between a worker and its target, so an argument can never
 * become a command; the manifest carries no credentials, and the launcher re-checks its owner, shape and the digest of
 * its own image before it starts anything. POSIX keeps the shell shims it always wrote.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { CliTarget, Deployment, TargetKind } from '../deployment.ts'
import { SetupError } from '../setup.ts'
import { CliError } from './commands.ts'
import { boundaryProblem, bridgeFile, currentSid, fileIdentity, inspectEntries, plainFile, protectEntry, readAcl, sameDirectoryEntry,
  SYSTEM_SID, type InspectedEntry } from './windows.ts'

const MARKER = '# Written by dsh-superagent on every start; edits are lost.'
/** Markers of files written under the project's earlier names (`dsh-tag`, `dsh-go`, `dsh-freelancer`), which `dsh-superagent` owns and replaces too. */
const LEGACY_MARKERS = ['dsh-tag', 'dsh-go', 'dsh-freelancer'].map(name => `# Written by ${name} on every start; edits are lost.`)
/** Commands workers need, which `blockedCommands` cannot block: the shims and git. */
export const WORKER_COMMANDS: readonly string[] = ['gh', 'git', 'lark-cli']
export const workerBin = (stateDir: string): string => join(stateDir, 'worker-bin')
export const workerGitConfig = (stateDir: string): string => join(stateDir, 'worker-gitconfig')
const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`
const gitQuote = (value: string): string => `"${value.replace(/[\\"]/g, char => `\\${char}`)}"`
/**
 * The `!`-prefixed credential helper git runs through its own shell. The program and its fixed leading arguments are
 * the deployment's resolved target; nothing from a user's business argv is ever appended here, only git's own
 * `auth git-credential` protocol arguments.
 */
export const credentialHelper = (target: string | readonly string[]): string => {
  const argv = typeof target === 'string' ? [target] : target
  return `!${argv.map(shellQuote).join(' ')} auth git-credential`
}

/**
 * The helper value the agent's git configuration must hold on this platform. On Windows git runs a `!` helper by
 * handing the rest of the line to its own shell, so everything placed there is a command string: the one fixed program
 * is the worker's own `gh` shim, and the deployment's resolved target and fixed prefix (a node script, for example) live
 * in that shim's private manifest instead. A node script or any business argv would otherwise become part of a command
 * git executes. POSIX keeps the resolved target as before.
 */
export const agentCredentialHelper = (stateDir: string, github: Pick<Deployment['github'], 'cli' | 'prefix'>): string =>
  process.platform === 'win32'
    ? credentialHelper(join(workerBin(stateDir), `gh${SHIM_EXTENSION}`))
    : credentialHelper([github.cli, ...(github.prefix ?? [])])

/**
 * True when both names reach the same directory. The OS decides the identity: a junction alias resolves to its target,
 * and Windows compares the resulting names without regard to case.
 */
export function sameDirectory(a: string, b: string): boolean {
  return sameDirectoryEntry(a, b)
}
export function withoutDirectory(path: string, dir: string): string {
  return path.split(delimiter).filter(entry => !sameDirectory(entry, dir)).join(delimiter)
}

/**
 * The variables that tell git which repository, work tree and index to act on. A host started inside git, such as by
 * `git rebase --exec`, passes them on, and a git started below it would act on that repository. GIT_CEILING_DIRECTORIES is
 * kept: it names no repository, and it stops git's search for one where the operator chose.
 */
export const GIT_LOCATION: readonly string[] = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']

/**
 * Returns environment variable overrides that strip ambient GitHub tokens, interactive prompts, the repository the host's own
 * environment may name, and operator git identity/config overrides.
 */
export function agentVariables(stateDir: string): Record<string, string | undefined> {
  return {
    GH_TOKEN: undefined, GITHUB_TOKEN: undefined,
    // A worker's git finds the repository from its directory, never from the host's environment.
    ...Object.fromEntries(GIT_LOCATION.map(name => [name, undefined])),
    GIT_CONFIG_GLOBAL: workerGitConfig(stateDir), GIT_CONFIG_NOSYSTEM: '1',
    // Clear environment git config overrides; configuration passed through the environment would otherwise reach every git command the agent runs.
    GIT_CONFIG_COUNT: undefined, GIT_CONFIG_PARAMETERS: undefined,
    // When the credential helper has no answer, git must fail rather than prompt; `GIT_ASKPASS: ''` also overrides `core.askPass` and `SSH_ASKPASS`.
    GIT_ASKPASS: '', SSH_ASKPASS: undefined, GIT_TERMINAL_PROMPT: '0',
    // Clear operator commit identity variables; prompts specify commit identity and operator env vars would override what a worker sets.
    GIT_AUTHOR_NAME: undefined, GIT_COMMITTER_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_EMAIL: undefined,
  }
}

/**
 * True when a regular file starts with the dsh-superagent marker in its first two lines and no other name can reach it.
 * A symbolic link, directory, hard link of another name, or other non-regular file never counts as written by dsh-superagent:
 * replacing it would change content this plugin never wrote. Only a missing file is answered `false`; an entry this
 * process cannot look at or read is an error, because an unverifiable file must not be overwritten.
 */
async function written(file: string): Promise<boolean> {
  let entry
  try { entry = await lstat(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!entry.isFile() || !plainFile(file)) return false
  const head = (await readFile(file, 'utf8')).split('\n', 2)
  return [MARKER, ...LEGACY_MARKERS].some(marker => head.includes(marker))
}

/**
 * Creates `file` as a new, exclusively created plain file and returns its descriptor. The name is predictable, so an
 * entry already there — a file another process left, a directory, a symbolic link or a hard link — is refused rather
 * than written through; `wx` asks the OS to create the name itself, and `fstat` confirms what was created is a regular
 * single-link file.
 */
async function createOwn(file: string, mode: number): Promise<Awaited<ReturnType<typeof open>>> {
  let handle: Awaited<ReturnType<typeof open>>
  try { handle = await open(file, 'wx', mode) } catch (error) {
    // An occupied name — whatever is there — is a foreign file this plugin does not write through or delete.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new SetupError('foreignFile', { file })
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1) throw new SetupError('foreignFile', { file })
    return handle
  } catch (error) {
    await handle.close().catch(() => {})
    // This plugin created the name, so it may remove a shape it did not expect; that removal is its own cleanup.
    await unlink(file).catch(() => {})
    throw error
  }
}

/**
 * Narrows an existing managed directory or file this account owns that carries another principal's access, or refuses
 * it. The owner and the ACL are read for the entry itself rather than inherited from the state directory, because
 * protecting a parent does not rewrite a child's explicit rules; the second read is independent of the write.
 *
 * Only an ACL that is too wide is rewritten. The one rewrite this plugin performs is a protected DACL of the current
 * account and SYSTEM, so it can never grant access to a principal the boundary excludes — but an explicit deny or a
 * foreign owner is a refusal, not something to be overwritten. A name that does not exist yet is left for its first
 * creation. A platform without a DACL has nothing to adopt.
 */
function adoptExisting(file: string, want: 'file' | 'directory'): void {
  if (process.platform !== 'win32') return
  // Identity and ACL come from one bridge answer, as everywhere else; a read failure is a refusal, not a reason to write.
  adoptInspected(inspectEntries([file]), [want])
}

/**
 * The same judgment for several entries from one bridge answer, so a start with a shim image and manifest per command
 * costs one `inspect` call rather than one process per entry. Each entry is judged against the shape its owner writes
 * before any byte is written; a missing entry is left for its first creation, and one whose ACL could not be read is
 * refused because this process cannot verify it.
 */
function adoptInspected(entries: readonly InspectedEntry[], wants: readonly ('file' | 'directory')[]): void {
  if (process.platform !== 'win32') return
  const sid = currentSid()
  entries.forEach((entry, index) => {
    const file = entry.path
    const want = wants[index]!
    if (!entry.identity.exists) return
    if (entry.acl === undefined) throw new SetupError('foreignFile', { file })
    const acl = entry.acl
    // The name must hold the shape its owner writes: a file where the shim directory belongs, or a directory where the
    // git configuration belongs, would make the write below replace or write through it.
    const shape = want === 'directory' ? entry.identity.directory === true : entry.identity.directory === false && plainFile(file)
    if (!shape || entry.identity.reparse) throw new SetupError('foreignFile', { file })
    if (acl.owner.toLowerCase() !== sid.toLowerCase()) throw new SetupError('foreignFile', { file })
    // A deny rule is not a widening to undo: this write would remove it, so the entry is refused instead.
    if (acl.aces.some(ace => ace.type !== 'allow')) throw new SetupError('foreignFile', { file })
    if (boundaryProblem(acl, sid) === undefined) return
    protectEntry(file)
    const left = boundaryProblem(readAcl(file), sid)
    if (left) throw new SetupError('environmentFailed', { output: `${file} is outside the state directory's access boundary after protection: ${left}` })
  })
}

async function own(file: string, text: string, mode = 0o644): Promise<void> {
  // Only a missing file is written; an existing one must read as this plugin's, or the name is refused. `written` answers
  // false only for a missing path, a non-own shape or a foreign marker; a read error propagates and refuses the write.
  const existing = await written(file)
  if (!existing) {
    let present = true
    try { await lstat(file) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') present = false; else throw error }
    if (present) throw new SetupError('foreignFile', { file })
  }
  const temporary = `${file}.${process.pid}.tmp`
  // The temporary name is predictable, so it is created exclusively: an occupied name refuses the write instead of
  // following whatever is there.
  const handle = await createOwn(temporary, mode)
  try { await handle.writeFile(text, 'utf8') } catch (error) { await handle.close().catch(() => {}); throw error }
  await handle.close()
  await rename(temporary, file)
  // The new file inherits from its parent directory, which a running host may have widened after the start; the entry
  // is judged again after this write so what git reads stays inside the boundary too.
  adoptExisting(file, 'file')
}

/** The agent's isolated git configuration, shared by both platform writers. */
const gitConfiguration = (stateDir: string, github: Pick<Deployment['github'], 'cli' | 'prefix'>): string => [
  MARKER,
  // Make git refuse to commit without an explicit identity set by the worker instead of guessing from the operator's OS user.
  '[user]', '\tuseConfigOnly = true',
  '[credential]', '\thelper =',
  '[credential "https://github.com"]', `\thelper = ${gitQuote(agentCredentialHelper(stateDir, github))}`,
  '[url "https://github.com/"]', '\tinsteadOf = git@github.com:', '\tinsteadOf = ssh://git@github.com:',
  // Include Git LFS filters because the operator's global gitconfig (which usually holds them) is ignored.
  '[filter "lfs"]', '\tclean = git-lfs clean -- %f', '\tsmudge = git-lfs smudge -- %f', '\tprocess = git-lfs filter-process', '\trequired = true',
].join('\n') + '\n'

/** The shims a deployment needs: `gh`, `lark-cli` and one refusal per blocked command. */
function shimsOf(github: Deployment['github'], feishu: Deployment['feishu'] | undefined, blockedCommands: readonly string[]): { name: string; target?: CliTarget; failure?: string }[] {
  const shims: { name: string; target?: CliTarget; failure?: string }[] = [
    { name: 'gh', target: github },
    feishu ? { name: 'lark-cli', target: feishu }
      : { name: 'lark-cli', failure: 'lark-cli is unavailable: this installation has no Feishu bot.' },
  ]
  for (const name of new Set(blockedCommands.filter(entry => !WORKER_COMMANDS.includes(entry)))) {
    shims.push({ name, failure: `${name} is blocked in this installation; use gh, which acts as ${github.login}.` })
  }
  return shims
}

/**
 * Atomically writes worker CLI shims and the isolated git configuration file into the state directory, refusing to overwrite foreign files.
 * Each shim strips the shim directory from PATH before it runs its target so a wrapper resolving `gh` or `lark-cli` by name reaches the real binary.
 */
export async function writeEnvironment(deployment: Pick<Deployment, 'stateDir' | 'github' | 'feishu'>, blockedCommands: readonly string[]): Promise<void> {
  const shims = shimsOf(deployment.github, deployment.feishu, blockedCommands)
  if (process.platform === 'win32') await writeWindowsEnvironment(deployment, shims)
  else await writePosixEnvironment(deployment, shims)
  await own(workerGitConfig(deployment.stateDir), gitConfiguration(deployment.stateDir, deployment.github))
}

/**
 * The POSIX writer: a `#!/bin/sh` script per command that drops the shim directory from PATH and execs its target.
 * Each is written to a temporary file and renamed into place, so no command ever resolves past the shim directory.
 */
async function writePosixEnvironment(deployment: Pick<Deployment, 'stateDir'>, shims: { name: string; target?: CliTarget; failure?: string }[]): Promise<void> {
  const dir = workerBin(deployment.stateDir)
  await mkdir(dir, { recursive: true })
  adoptExisting(dir, 'directory')
  adoptExisting(workerGitConfig(deployment.stateDir), 'file')
  const before = await readdir(dir)
  for (const name of before) {
    const file = join(dir, name)
    // Every existing shim is judged on its own owner, real DACL and shape before this write may replace it.
    adoptExisting(file, 'file')
    if (!await written(file)) throw new SetupError('foreignFile', { file })
  }
  const withoutShims = [
    `self=${shellQuote(dir)}`, 'rest=', 'IFS=:', 'set -f',
    'for entry in $PATH; do [ "$entry" = "$self" ] || rest="${rest:+$rest:}$entry"; done',
    'set +f', 'unset IFS', 'PATH=$rest', 'export PATH',
  ].join('\n')
  const run = (argv: readonly string[]): string => `${withoutShims}\nexec ${argv.map(shellQuote).join(' ')} "$@"`
  const fail = (message: string): string => `echo ${shellQuote(message)} >&2\nexit 1`
  const kept = new Set<string>()
  for (const shim of shims) {
    const temporary = join(dir, `.${shim.name}.${process.pid}.tmp`)
    const body = shim.target ? run([shim.target.cli, ...(shim.target.prefix ?? [])]) : fail(shim.failure!)
    const handle = await createOwn(temporary, 0o755)
    try { await handle.writeFile(`#!/bin/sh\n${MARKER}\n${body}\n`, 'utf8') } catch (error) { await handle.close().catch(() => {}); throw error }
    await handle.close()
    await rename(temporary, join(dir, shim.name))
    adoptExisting(join(dir, shim.name), 'file')
    kept.add(shim.name)
  }
  for (const name of before) if (!kept.has(name)) await unlink(join(dir, name))
}

/** The manifest that names what one Windows shim starts; its name is fixed beside the shim. */
const shimManifest = (shim: string): string => `${shim}.shim.json`
/** Windows cannot start an extensionless image, as this host's probe shows, so every shim carries `.exe`. */
const SHIM_EXTENSION = '.exe'

/**
 * The Windows writer: one fixed PE per command, copied from the built bridge, beside a private manifest. An image is
 * written under a temporary name and renamed into place, so a name is never written through; the manifest is written to
 * a same-volume temporary, read back, then renamed over the old name. A failed replace keeps the old complete pair and
 * fails setup rather than continuing with half an environment.
 *
 * The pair is one generation: the manifest's `digest` is this image's bytes and its `generation` is a name over that
 * digest and the whole target configuration, so a replaced image or an edited target is a different generation rather
 * than the same pair with one half changed.
 *
 * Three updates exist, and each has its own commit:
 * - first creation, where neither name holds anything and both halves are new names;
 * - the same image with another target, where the manifest alone changes and one rename is the whole commit;
 * - another image, where both names change. There the old image is moved aside by rename (which keeps the file itself,
 *   so its bytes and identity survive) after both names have answered the OS's own replaceability check, and the
 *   manifest's atomic replace is the commit. An image a process is running, or a manifest another process holds, fails
 *   that check before either name moves; a failure after it moves the old image back, so both old files are what they
 *   were and the old generation still starts its original target. A pair this writer never leaves half-written is
 *   refused by name rather than completed by guesswork.
 */
async function writeWindowsEnvironment(deployment: Pick<Deployment, 'stateDir' | 'github' | 'feishu'>, shims: { name: string; target?: CliTarget; failure?: string }[]): Promise<void> {
  const { stateDir } = deployment
  const dir = workerBin(stateDir)
  let built: Buffer
  try { built = await readFile(bridgeFile()) } catch (error) {
    throw new SetupError('environmentFailed', { output: `the Windows bridge is not built at ${bridgeFile()}: ${(error as Error).message}; run pnpm build` })
  }
  const digest = createHash('sha256').update(built).digest('hex')
  const owner = currentSid()
  await mkdir(dir, { recursive: true })
  const before = await readdir(dir)
  pruneFailedLeftovers()
  // Everything this write may touch — the shim directory, the git configuration and every claimed entry already there —
  // is judged from one bridge answer: owner, real DACL and shape, before a single byte is written. A temporary this
  // plugin's earlier interrupted start left is recognized by its own bytes and removed after this write; any other name —
  // a foreign file, another process's temporary, a second name — is a refusal, because this plugin neither writes through
  // it nor deletes it.
  const claimed = before.filter(claimedName)
  const asides = before.filter(asideName)
  const judged = [dir, workerGitConfig(stateDir), ...claimed.map(name => join(dir, name)), ...asides.map(name => join(dir, name))]
  adoptInspected(inspectEntries(judged), ['directory', 'file', ...claimed.map(() => 'file' as const), ...asides.map(() => 'file' as const)])
  // An aside file is resolved before the pair is judged: a start killed between the two renames leaves the old image
  // there, and the manifest that is still in place is what proves which image belongs under the name.
  await recoverAsides(dir, asides, owner)
  for (const name of (await readdir(dir)).filter(name => !asides.includes(name))) {
    const file = join(dir, name)
    if (!claimedName(name)) {
      if (!await ownLeftover(file, name, built, digest, owner, dir)) throw new SetupError('foreignFile', { file })
      // Verified by its own bytes and, when its writer is this process, by the registration a failed attempt left: this is
      // a temporary this plugin's own attempt really created and could not remove. It is removed before the new write, and
      // the registration dies with it so the next same-named file is judged on its own.
      await unlink(file)
      failedLeftovers.delete(file)
      continue
    }
    await assertOwnEntry(dir, name, owner, built, digest)
  }
  const keep = new Set<string>()
  /** Entries this write created or renamed into place, judged together after the loop: one bridge call, same rule. */
  const written: string[] = []
  for (const shim of shims) {
    // A refusal shim is the same image with a fixed message: the launcher prints it and exits 1 without starting anything.
    const target = shim.target ?? { cli: bridgeFile(), kind: 'refuse' as const, prefix: [shim.failure!] }
    const file = join(dir, shim.name + SHIM_EXTENSION)
    const manifest = shimManifest(file)
    const prefix = target.prefix ?? []
    const kind = target.kind ?? 'pe'
    const body = manifestBody({ target: target.cli, kind, prefix }, { owner, digest, stateDir, generation: generate(digest, kind, target.cli, prefix) })
    const existing = await readIfPresent(file)
    const existingManifest = await readIfPresent(manifest)
    // Three boundaries, decided before a byte is written: an image that must change, a manifest that must change, and a
    // pair that already is this exact generation and is therefore left alone. A restart that changes nothing keeps both
    // files' identity, so a running host is never disturbed by its own restart.
    const changesImage = existing === undefined || !existing.equals(built)
    const changesManifest = existingManifest === undefined || !existingManifest.equals(Buffer.from(body, 'utf8'))
    if (!changesImage && !changesManifest) { keep.add(shim.name + SHIM_EXTENSION); keep.add(shimManifest(file).slice(dir.length + 1)); continue }
    // Both names are asked before either moves. `r+` is refused with EBUSY while a process is running that image, or
    // holding a read-share-only handle on either name, so a worker executing the current shim and a manifest another
    // process pinned are both refused here — before this write has touched either half. Only what survives this check
    // reaches the ordering below, and the aside file is what a failure after it is restored from.
    if (changesImage && existing !== undefined && !await replaceable(file)) {
      throw new SetupError('environmentFailed', { output: `${file} could not be replaced: it is running or held by another process, so the running image and its manifest stay as they were` })
    }
    if (changesManifest && existingManifest !== undefined && !await replaceable(manifest)) {
      throw new SetupError('environmentFailed', { output: `${manifest} could not be replaced: it is held by another process, so the shim and its manifest stay as they were` })
    }
    const temporary = join(dir, `.${shim.name}${SHIM_EXTENSION}.${process.pid}.tmp`)
    /** Where the old image goes: a rename keeps the file itself, so its bytes and identity survive until the commit. */
    const aside = join(dir, `.${shim.name}${SHIM_EXTENSION}.${process.pid}.previous.tmp`)
    const manifestTemporaryName = join(dir, `.${shim.name}${SHIM_EXTENSION}.${process.pid}.json.tmp`)
    let movedAside = false
    /** Whether this attempt's own rename put its image at the pair's name; only that is this attempt's to withdraw. */
    let imageInstalled = false
    /** Which temporaries this attempt itself created; a name `createOwn` refused is not this attempt's to remove. */
    let imageTemporary = false
    let manifestTemporary = false
    // Every failure between here and the commit — creating either temporary, writing it, closing it, reading it back, or
    // either rename — is caught by this one boundary. Once this attempt has put its image at the pair's name, the rollback
    // runs for all of them, not only for the renames: a temporary that cannot be created or closed after the image was
    // installed would otherwise leave a half-written pair. That covers a first creation too, where there is no old image to
    // move aside: the attempt withdraws the image it installed and the name goes back to holding nothing.
    try {
      if (changesImage) {
        const handle = await createOwn(temporary, 0o755)
        imageTemporary = true
        try { await handle.write(built) } catch (error) { await handle.close().catch(() => {}); throw error }
        await handle.close()
        if (existing !== undefined) {
          try { await rename(file, aside); movedAside = true } catch (error) {
            throw new SetupError('environmentFailed', { output: `${file} could not be replaced: it could not be moved aside, so the running image and its manifest stay as they were: ${(error as Error).message}` })
          }
        }
        await rename(temporary, file)
        imageTemporary = false
        failedLeftovers.delete(temporary)
        imageInstalled = true
      }
      if (changesManifest) {
        const handle = await createOwn(manifestTemporaryName, 0o644)
        manifestTemporary = true
        try { await handle.writeFile(body, 'utf8') } catch (error) { await handle.close().catch(() => {}); throw error }
        await handle.close()
        if (await readFile(manifestTemporaryName, 'utf8') !== body) throw new SetupError('environmentFailed', { output: `${manifest} did not read back as it was written` })
        // This one rename is the commit.
        await rename(manifestTemporaryName, manifest)
        manifestTemporary = false
        failedLeftovers.delete(manifestTemporaryName)
      }
    } catch (error) {
      // What this attempt installed is undone, and that undo is read back; a rollback that did not happen is reported
      // instead of the original refusal, because the pair's state matters more than the trigger. Only names this attempt
      // created are removed: a temporary another writer holds is never deleted here.
      const reason = error instanceof SetupError ? error : new SetupError('environmentFailed', { output: `${changesImage ? file : manifest} could not be replaced: the running image and its manifest stay as they were: ${(error as Error).message}` })
      if (imageTemporary) {
        try { await unlink(temporary) } catch { await recordFailedLeftover(temporary) }
        imageTemporary = false
      }
      if (manifestTemporary) {
        try { await unlink(manifestTemporaryName) } catch { await recordFailedLeftover(manifestTemporaryName) }
        manifestTemporary = false
      }
      // The image is put back when this attempt moved the old one aside or installed its own. The two flags are not
      // interchangeable and neither subsumes the other: a first creation has no old image, so its old state is "no image"
      // and `restoreImage` removes the image this attempt installed; a replacement has one, so the aside is what goes
      // back. A failure between the aside rename and the install rename leaves the name empty and the old file in the
      // aside, which only `movedAside` records — a rollback keyed on the install alone would leave the pair half written.
      // A name this attempt never renamed into place is never deleted here.
      if (movedAside || imageInstalled) await restoreImage(file, aside, existing)
      throw reason
    }
    if (movedAside) await unlink(aside).catch(() => {})
    keep.add(shim.name + SHIM_EXTENSION)
    written.push(file)
    written.push(manifest)
    keep.add(shimManifest(file).slice(dir.length + 1))
  }
  // The entries this write created are judged together: the same owner, shape and DACL rule as every entry above, in one
  // bridge call. A name an earlier start already held was judged with the rest before this loop.
  if (written.length) adoptInspected(inspectEntries(written), written.map(() => 'file' as const))
  // Cleanup touches this plugin's own names only: a shim or manifest of a command it no longer writes, or a temporary its
  // own interrupted start left. Every one of them was accepted as this plugin's above, and any other name in the directory
  // was never this plugin's to remove.
  for (const name of before) if (claimedName(name) && !keep.has(name)) await unlink(join(dir, name))
}

/**
 * Resolves the aside names a start killed in the middle of a generational replace left behind, before the shim names are
 * judged. An aside file holds the old image. If the shim name is missing — the kill landed between the two renames of
 * the replacement — the aside is the generation in place, and it is renamed back. If the shim name holds the new built
 * image already, the manifest on disk is read: one that names the aside's bytes means the commit had not happened, so
 * the old image goes back over the new one; one that names the shim's bytes means the commit had happened, so the aside
 * is this plugin's own leftover and is removed. Anything this cannot decide — an aside this account does not own, a file
 * that is not this plugin's image, a manifest naming neither file — is refused by name, because a half-written pair is
 * not something this writer completes by guessing.
 */
async function recoverAsides(dir: string, asides: readonly string[], owner: string): Promise<void> {
  for (const name of asides) {
    const aside = join(dir, name)
    const image = asideImage(name)
    const pid = asidePid(name)
    if (image === undefined || pid === undefined) throw new SetupError('foreignFile', { file: aside })
    // An aside whose writer is still running is that writer's own generation mid-commit: this start must not restore
    // over it, delete it, or judge the pair while it is being changed. A live writer fails the start closed instead.
    if (!writerGone(pid)) throw new SetupError('environmentFailed', { output: `${aside} belongs to a Windows shim write that is still running; the shim and its manifest are left as they are` })
    const file = join(dir, image)
    const asideBytes = await readFile(aside)
    if (!carriesProduct(asideBytes)) throw new SetupError('foreignFile', { file: aside })
    const present = await readIfPresent(file)
    if (present === undefined) {
      // The name the old image belongs under is empty: the aside is the generation that was in place, so it goes back.
      await rename(aside, file)
      continue
    }
    if (present.equals(asideBytes)) {
      // The aside is another name for what is already there; removing it changes nothing this plugin did not write.
      await unlink(aside)
      continue
    }
    const manifest = await readIfPresent(shimManifest(file)).catch(() => undefined)
    const parsed = manifest === undefined ? undefined : manifestValue(manifest.toString('utf8'), owner)
    if (parsed === undefined) throw new SetupError('foreignFile', { file: aside })
    const asideDigest = createHash('sha256').update(asideBytes).digest('hex')
    if (parsed.digest === asideDigest) {
      // The commit never happened: the manifest still names the old image, so the old image goes back over the new one.
      await rename(aside, file)
      continue
    }
    if (parsed.digest === createHash('sha256').update(present).digest('hex')) { await unlink(aside); continue }
    throw new SetupError('foreignFile', { file: aside })
  }
}

/**
 * Reads a file that may not be there; any other failure is the caller's reason to refuse, not a missing file.
 */
async function readIfPresent(file: string): Promise<Buffer | undefined> {
  try { return await readFile(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * True when this process may replace this name, judged by the OS rather than by reading the file: opening an existing
 * file with write access is refused while a process runs that image or holds it read-share-only. That is the same
 * refusal a rename would meet, asked before the write has moved anything. A name that cannot be opened at all is
 * answered false, so an unverifiable entry is never treated as replaceable.
 */
async function replaceable(file: string): Promise<boolean> {
  let handle
  try { handle = await open(file, 'r+') } catch { return false }
  await handle.close().catch(() => {})
  return true
}

/**
 * Puts the image name back to the generation it held before a failure later in this write. The old image is a file that
 * was moved aside by rename, so putting it back returns that same file — its bytes and identity — rather than a copy of
 * them; a first creation has no old image, so the new one is removed instead. The result is read back, because a restore
 * that did not happen must be reported rather than assumed.
 */
async function restoreImage(file: string, aside: string, existing: Buffer | undefined): Promise<void> {
  try {
    if (existing === undefined) await unlink(file)
    else await rename(aside, file)
  } catch (error) {
    throw new SetupError('environmentFailed', { output: `${file} could not be put back to the generation that was there; the file it is in is ${aside}: ${(error as Error).message}` })
  }
  const restored = await readIfPresent(file)
  if (existing === undefined) {
    if (restored !== undefined) throw new SetupError('environmentFailed', { output: `${file} is still present after a failed first creation` })
    return
  }
  if (restored === undefined || !restored.equals(existing)) throw new SetupError('environmentFailed', { output: `${file} does not read back as the generation that was there; the file it is in is ${aside}` })
}

/**
 * The generation name of one complete generation: the image's own digest and the whole target configuration (kind,
 * absolute target and fixed prefix). An image replaced by another build, or a target edited while the image stays, is a
 * different generation, so a manifest cannot be paired with half of another one.
 */
const generate = (digest: string, kind: string, target: string, prefix: readonly string[]): string =>
  createHash('sha256').update([digest, kind, target, ...prefix].join('\u0000')).digest('hex').slice(0, 32)

/** The exact manifest bytes: one fixed member set, so a launcher that does not know a member refuses the shim. */
function manifestBody(target: { target: string; kind: TargetKind | 'refuse'; prefix: string[] }, values: { owner: string; digest: string; stateDir: string; generation: string }): string {
  return JSON.stringify({
    format: 1,
    owner: values.owner,
    generation: values.generation,
    kind: target.kind,
    target: target.target,
    prefix: target.prefix,
    // The shim directory is dropped from a child's PATH, so a target that calls `gh` by name reaches the real program.
    removeFromPath: [workerBin(values.stateDir)],
    digest: values.digest,
  }) + '\n'
}

/**
 * The names this plugin claims in the shim directory: one shim image, or the manifest beside it. A claimed name is
 * exactly `<command>.exe` with its `<command>.exe.shim.json`; a JSON at another name, an extensionless file or a stray
 * `.exe` a person put there by hand is a foreign entry, refused rather than deleted. A temporary an interrupted start
 * left cannot be told from one another process made, so it is judged by its own bytes and otherwise refused.
 */
const SAFE_COMMAND = /^[a-z0-9][a-z0-9._-]*$/i
const claimedName = (name: string): boolean => {
  const lower = name.toLowerCase()
  if (lower.endsWith('.shim.json')) return SAFE_COMMAND.test(name.slice(0, -'.shim.json'.length)) && lower.endsWith(`${SHIM_EXTENSION}.shim.json`)
  return lower.endsWith(SHIM_EXTENSION) && SAFE_COMMAND.test(name.slice(0, -SHIM_EXTENSION.length))
}
const MANIFEST_MEMBERS = 'digest,format,generation,kind,owner,prefix,removeFromPath,target'
/** The marker every image this plugin built carries, so an unrelated PE cannot pass as one of its shims. */
const PRODUCT_MARKER = 'dsh-superagent/worker-shim'
/** The fixed value every current generation name has: 32 lower-case hex characters, as the bridge also requires. */
const GENERATION_SHAPE = /^[0-9a-f]{32}$/
/** An earlier generation of this same plugin used 16 hex characters; it is still this plugin's own pair, not a foreign one. */
const LEGACY_GENERATION_SHAPE = /^[0-9a-f]{16}$/
const DIGEST_SHAPE = /^[0-9a-f]{64}$/

/** What one manifesto of this plugin says: its own digest and the whole target configuration its generation covers. */
interface OwnManifest { digest: string; generation: string; kind: string; target: string; prefix: string[]; removeFromPath: string[] }

/** The manifest text as this account's fixed eight-member object, or undefined when it is anything else. */
function manifestValue(text: string, owner: string): OwnManifest | undefined {
  let parsed: Record<string, unknown>
  try { parsed = JSON.parse(text) as Record<string, unknown> } catch { return undefined }
  if (Object.keys(parsed).sort().join(',') !== MANIFEST_MEMBERS) return undefined
  if (parsed.format !== 1 || typeof parsed.owner !== 'string' || typeof parsed.digest !== 'string' || typeof parsed.generation !== 'string') return undefined
  if (parsed.owner.toLowerCase() !== owner.toLowerCase()) return undefined
  if (typeof parsed.target !== 'string' || typeof parsed.kind !== 'string') return undefined
  if (!Array.isArray(parsed.prefix) || !parsed.prefix.every(item => typeof item === 'string')) return undefined
  if (!Array.isArray(parsed.removeFromPath) || !parsed.removeFromPath.every(item => typeof item === 'string')) return undefined
  if (!DIGEST_SHAPE.test(parsed.digest.toLowerCase()) || !(GENERATION_SHAPE.test(parsed.generation.toLowerCase())
    || LEGACY_GENERATION_SHAPE.test(parsed.generation.toLowerCase()))) return undefined
  return { digest: parsed.digest.toLowerCase(), generation: parsed.generation.toLowerCase(), kind: parsed.kind,
    target: parsed.target, prefix: parsed.prefix as string[], removeFromPath: parsed.removeFromPath as string[] }
}

/**
 * One of the temporary names a Windows shim write creates before it renames the finished file into place. The two kinds
 * are distinct on purpose: an image temporary holds the built PE, while a manifest temporary holds the complete JSON a
 * commit would rename into place. They are judged by their own content below, never by shape alone.
 */
const imageLeftoverName = (name: string): boolean => /^\..+\.exe\.\d+\.tmp$/i.test(name)
const manifestLeftoverName = (name: string): boolean => /^\..+\.exe\.\d+\.json\.tmp$/i.test(name)
const leftoverName = (name: string): boolean => imageLeftoverName(name) || manifestLeftoverName(name)
/** The writer pid a temporary name carries; the name is fixed, so this is the one owner it can belong to. */
const leftoverPid = (name: string): number | undefined => {
  const pid = /^\..+\.exe\.(\d+)(?:\.json)?\.tmp$/i.exec(name)?.[1]
  return pid === undefined ? undefined : Number(pid)
}
/** The image name a temporary belongs to, so a temporary is tied to a claimed pair rather than to an arbitrary command. */
const leftoverImage = (name: string): string | undefined => /^\.(.+\.exe)\.\d+(?:\.json)?\.tmp$/i.exec(name)?.[1]
/**
 * One of the aside names a generational replace uses for the old image. It is a rename of the old file, not a copy, so
 * the bytes and identity under this name are the old generation's own until the commit either finishes or is undone.
 */
const asideName = (name: string): boolean => /^\..+\.exe\.\d+\.previous\.tmp$/i.test(name)
/** The claimed image name an aside name belongs to, or undefined when it is not one. */
const asideImage = (name: string): string | undefined => /^\.(.+\.exe)\.\d+\.previous\.tmp$/i.exec(name)?.[1]
/** The writer pid an aside name carries, which is the process whose generational replace it belongs to. */
const asidePid = (name: string): number | undefined => {
  const pid = /^\..+\.exe\.(\d+)\.previous\.tmp$/i.exec(name)?.[1]
  return pid === undefined ? undefined : Number(pid)
}

/**
 * Whether the writer a temporary name carries has provably exited. Only a pid the OS says does not exist is gone: a pid
 * that exists — this account's or another's — and a query that fails for any other reason are both treated as a live
 * writer, so its temporary is neither removed nor taken over. A killed writer's file is thus recoverable, and a running
 * writer's file is not.
 */
function writerGone(pid: number): boolean {
  try { process.kill(pid, 0); return false } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/**
 * Temporaries this process created and then failed to remove in the same attempt: the only same-process names its later
 * writes may reclaim. A temporary name carries a pid, and a pid is not an attempt: a live write of this same process has
 * a temporary under exactly this name too, and its bytes and ACL are indistinguishable from a failed attempt's. Ownership
 * is therefore an explicit record made only after `createOwn` really created the file and the attempt's own cleanup could
 * not delete it — never inferred from the pid and matching bytes. Each record carries the file identity and the bytes the
 * attempt left, so a name that has been replaced is a different file and is refused, not inherited.
 *
 * The map is bounded by the number of temporaries a process can fail to clean, which is at most two per shim it was
 * writing; a record is removed when its file is consumed, when the write that finds it succeeds, and when a later start
 * sees the file gone. Nothing survives a process restart, because no future start may act on another process's failure
 * without the file itself proving it, which the bytes-and-ACL rule already does for a gone writer.
 */
interface FailedLeftover { readonly identity: string; readonly bytes: Buffer }
const failedLeftovers = new Map<string, FailedLeftover>()
/** How many records one process may hold; far above one write's two temporaries per shim, so a leak is a bug, not growth. */
const FAILED_LEFTOVER_LIMIT = 64

/** Records a temporary this attempt created and could not remove, with the identity and bytes it left under the name. */
async function recordFailedLeftover(file: string): Promise<void> {
  try {
    const identity = fileIdentity(file)
    if (!identity.exists || identity.directory === true) return
    const bytes = await readFile(file)
    if (failedLeftovers.size >= FAILED_LEFTOVER_LIMIT) failedLeftovers.delete(failedLeftovers.keys().next().value!)
    failedLeftovers.set(file, { identity: leftoverIdentity(identity.volume, identity.index, identity.nlink ?? 1), bytes })
  } catch {
    // A file that cannot be identified or read is not registered: the next write refuses it as foreign instead of taking
    // a record's word for it. The attempt's original failure is what the caller reports.
  }
}

/** The identity string a record compares against, so a replaced name is a different file even at the same path. */
const leftoverIdentity = (volume: number | undefined, index: string | undefined, links: number): string =>
  `${volume ?? '?'}:${index ?? '?'}:${links}`

/** Drops records whose files are gone, so a name that disappears does not hold a licence for a later file at that path. */
function pruneFailedLeftovers(): void {
  for (const file of [...failedLeftovers.keys()]) {
    try { if (!fileIdentity(file).exists) failedLeftovers.delete(file) } catch { failedLeftovers.delete(file) }
  }
}

/** True when this exact path still holds the file a failed attempt recorded, by identity, link count and bytes. */
function registeredLeftover(file: string, bytes: Buffer): boolean {
  const record = failedLeftovers.get(file)
  if (record === undefined) return false
  try {
    const identity = fileIdentity(file)
    if (!identity.exists || identity.directory === true) return false
    const now = leftoverIdentity(identity.volume, identity.index, identity.nlink ?? 1)
    return now === record.identity && bytes.equals(record.bytes)
  } catch { return false }
}

/**
 * True when the entry is one of this plugin's own interrupted writes, so removing it changes nothing it did not create.
 * A temporary name is necessary but not sufficient. The entry must be a plain single-link file this account owns, its
 * writer must be a pid the OS says has exited — or this very process with a record of the attempt that created it — and
 * its bytes must be exactly what this writer puts under that name: an image temporary holds the built bridge image byte
 * for byte, and a manifest temporary holds the complete eight-member manifest of this account for this image — the digest
 * is the built image's, the generation is exactly what that digest and the recorded target configuration produce, and
 * `removeFromPath` names this state directory's own shim directory. The pid check is what separates another writer's live
 * temporary from a writer that has ended; for this process the name and matching bytes are not enough, because a second
 * write of this process may be inside that very attempt, so only the record a failed attempt left licenses its removal.
 * A JSON file that merely contains a marker is not enough; a complete-looking manifest for another image, configuration or
 * state directory is another generation and is refused.
 */
async function ownLeftover(file: string, name: string, built: Buffer, digest: string, owner: string, dir: string): Promise<boolean> {
  if (!leftoverName(name)) return false
  const pid = leftoverPid(name)
  const image = leftoverImage(name)
  // A temporary whose name is not fully this plugin's shape, whose command is not a claimed name, or whose writer is
  // neither provably exited nor this process with a registration, is not a leftover this plugin may remove.
  if (pid === undefined || image === undefined || !claimedName(image)) return false
  if (pid !== process.pid && !writerGone(pid)) return false
  let entry
  try { entry = await lstat(file) } catch { return false }
  if (!entry.isFile() || entry.nlink !== 1 || !plainFile(file)) return false
  let acl
  try { acl = readAcl(file) } catch { return false }
  if (acl.owner.toLowerCase() !== owner.toLowerCase()) return false
  if (acl.aces.some(ace => ace.type !== 'allow')) return false
  const bytes = await readFile(file)
  if (imageLeftoverName(name)) {
    if (!bytes.equals(built)) return false
    return pid !== process.pid || registeredLeftover(file, bytes)
  }
  const manifest = manifestValue(bytes.toString('utf8'), owner)
  if (manifest === undefined) return false
  if (manifest.digest !== digest) return false
  if (manifest.kind !== 'pe' && manifest.kind !== 'node' && manifest.kind !== 'refuse') return false
  if (manifest.removeFromPath.length !== 1 || manifest.removeFromPath[0] !== dir) return false
  if (manifest.generation !== generate(manifest.digest, manifest.kind, manifest.target, manifest.prefix)) return false
  return pid !== process.pid || registeredLeftover(file, bytes)
}

/** True when these bytes are an image this plugin built: a real PE carrying its fixed product marker. */
const PRODUCT_MARKER_UTF8 = Buffer.from(PRODUCT_MARKER, 'utf8')
const PRODUCT_MARKER_UTF16 = Buffer.from(PRODUCT_MARKER, 'utf16le')
const carriesProduct = (bytes: Buffer): boolean =>
  bytes.length >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a
  && (bytes.includes(PRODUCT_MARKER_UTF8) || bytes.includes(PRODUCT_MARKER_UTF16))

/**
 * Refuses the entry at `name` unless it is this plugin's own Windows shim or its manifest: an image this plugin built
 * (its fixed product marker is in the bytes), paired with a manifest owned by this account with exactly the fixed member
 * set, whose digest is that image's bytes and whose generation is exactly what that digest and target configuration
 * produce. Owner and DACL were judged by the caller. This is ownership recognition, not an OS identity: another process
 * of this account can copy the whole image and compute the same generation, which is why the state directory's owner and
 * DACL remain the actual boundary. An unrelated program at a claimed name fails the marker test; a forged manifest over
 * an unrelated program fails it too, and neither is deleted or replaced.
 */
async function assertOwnEntry(dir: string, name: string, owner: string, built: Buffer, digest: string): Promise<void> {
  const manifestName = name.toLowerCase().endsWith('.shim.json') ? name : `${name}.shim.json`
  const imageName = manifestName.slice(0, -'.shim.json'.length)
  const image = join(dir, imageName)
  const manifest = join(dir, manifestName)
  let text: string
  let parsed: OwnManifest | undefined
  try { text = await readFile(manifest, 'utf8'); parsed = manifestValue(text, owner) } catch { parsed = undefined }
  // A manifest that is not this account's fixed member set is the foreign entry; otherwise the image its digest does not
  // match is. Either way the refusal names the file an operator has to move.
  if (parsed === undefined) throw new SetupError('foreignFile', { file: manifest })
  const bytes = await readIfPresent(image).catch(() => undefined)
  if (bytes === undefined) throw new SetupError('foreignFile', { file: image })
  if (createHash('sha256').update(bytes).digest('hex') !== parsed.digest) throw new SetupError('foreignFile', { file: image })
  // The generation binds the image and the whole target configuration; a manifest edited to another target while keeping
  // the digest must not be treated as the same generation.
  if (parsed.generation !== generate(parsed.digest, parsed.kind, parsed.target, parsed.prefix)) throw new SetupError('foreignFile', { file: manifest })
  if (parsed.kind !== 'pe' && parsed.kind !== 'node' && parsed.kind !== 'refuse') throw new SetupError('foreignFile', { file: manifest })
  // An unrelated program copied to a claimed name is not this plugin's image, whatever manifest sits beside it.
  if (!carriesProduct(bytes)) throw new SetupError('foreignFile', { file: image })
  // The built image need not equal this one — an earlier generation of the same program is still this plugin's — but an
  // image whose digest is the built digest must be exactly those bytes.
  if (parsed.digest === digest && !bytes.equals(built)) throw new SetupError('foreignFile', { file: image })
}

/** Applies environment overrides and prepends worker shims to `process.env.PATH`, returning a restore callback. */
export function applyEnvironment(variables: Record<string, string | undefined>, stateDir: string, path: string): () => void {
  const values = { ...variables, PATH: [workerBin(stateDir), path].join(delimiter) }
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]))
  const apply = (env: Record<string, string | undefined>): void => { for (const [name, value] of Object.entries(env)) { if (value === undefined) delete process.env[name]; else process.env[name] = value } }
  apply(values)
  return () => { apply(previous) }
}

/**
 * Spawns a command through the DSH subprocess runtime, which strips credential-shaped environment variables. `env`
 * travels in the spawn spec, which merges it over that scrubbed base; `undefined` removes an ambient name.
 */
export async function runAsWorker(subprocess: SubprocessRuntime, argv: string[], cwd: string, signal: AbortSignal, env?: Record<string, string | undefined>): Promise<string> {
  const handle = subprocess.spawn({ argv, cwd, graceMs: 2000, signal, ...env ? { env } : {}, stdio: { stdin: 'ignore', stdout: { maxBytes: 1 << 20 }, stderr: { maxBytes: 1 << 16 } } })
  const { exitCode } = await handle.done
  const read = (reader: SubprocessOutputReader | undefined): string => reader?.readFrom(0).text ?? ''
  if (exitCode === 0) return read(handle.collected.stdout)
  const ended = exitCode === null ? 'was stopped before it finished' : `exited with ${exitCode}`
  throw new CliError(read(handle.collected.stderr).trim() || `${argv.join(' ')} ${ended}`, undefined, exitCode ?? undefined)
}

/** Verifies that worker git invocations resolve the deployment's GitHub credential helper. */
export async function verifyEnvironment(deployment: Pick<Deployment, 'github' | 'stateDir'>, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void> {
  const { github, stateDir } = deployment
  // `-z` separates fields with NUL and never quotes paths.
  const helpers = (await runAsWorker(subprocess, ['git', 'config', '-z', '--show-origin', '--get-all', 'credential.https://github.com.helper'], stateDir, AbortSignal.any([signal, AbortSignal.timeout(60_000)])).catch(() => '')).split('\0')
  if (helpers.join('\0') !== [`file:${workerGitConfig(stateDir)}`, agentCredentialHelper(stateDir, github), ''].join('\0')) throw new SetupError('gitTooOld')
}

/**
 * Verifies that a ticket directory's local or worktree git config defines no custom `credential.*` or `http.*extraheader`
 * keys, which the agent's git would read from the repository's own config and act on.
 */
export async function verifyDirectory(directory: string, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void> {
  const keys = ['git', 'config', '-z', '--show-scope', '--get-regexp', '^(credential\\..*|http\\..*extraheader)$']
  // `git config --get-regexp` exits with code 1 when no keys match.
  const output = await runAsWorker(subprocess, keys, directory, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
    .catch((error: unknown) => { if (error instanceof CliError && error.exitCode === 1) return ''; throw error })
  const scoped = output.split('\0')
  const local = scoped.flatMap((scope, index) => index % 2 === 0 && (scope === 'local' || scope === 'worktree') ? [scoped[index + 1]!.split('\n')[0]!] : [])
  if (local.length) throw new Error(`The git configuration of the repository in ${directory} sets ${local.join(', ')}, which the agent's git would also read; remove them.`)
}
