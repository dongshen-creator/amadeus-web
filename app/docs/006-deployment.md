# 006 Deployment

Use this guide to install, configure and operate dsh-superagent. It covers accounts, startup checks, upgrades and troubleshooting, building on [001 Domain model](001-domain.md) through [005 Panel](005-panel.md).

## What runs

- **A dedicated DeepSeek Harness profile**, called `superagent` in this guide. Create it from the Web profile template. It loads the bundle and serves its panel on `127.0.0.1`. Keep it separate from the profile you work in: the plugin changes process-wide `PATH` and git settings, and its process needs independent restarts and upgrades.
- **An agent GitHub account.** The agent comments, pushes branches and opens pull requests as this account, through a GitHub CLI signed in only as that account.
- **Optional:** a Feishu bot for chat requests.

Plugin configuration holds the state directory and machine limits. Use the panel for everything else: Sources for the repository and accounts, Policy for allowed lists, and Execution for worker directories and commands.

### Permissions and isolation

The bundle defines `dsh-superagent-worker` for Executors and `dsh-superagent-router` for the main Session. They appear in the DeepSeek Harness preset list but are intended only for dsh-superagent. Do not select them for personal Sessions or disable their configuration rows. The application needs them to create and resume its Sessions.

Opening a blank managed Session in the Web UI can select the profile's default preset. dsh-superagent restores its role-specific preset before the first turn.

Both presets run with `danger-full-access` as the operator's OS user and read messages from subscribed Threads. Account wrappers choose the agent's credentials by default; they do not isolate the process. A worker can execute programs by path and read the operator's home directory. For isolation, use a dedicated OS account containing only the agent's credentials.

## Prerequisites

- Node.js 22.19+ or 24+, pnpm and git 2.32+. The POSIX service script also needs Python 3.8+ and tmux; Windows uses `scripts/dsh-superagent-win.mjs` and the in-box .NET Framework compiler instead, so neither is required there.
- GitHub CLI (`gh`) 2.48 or later. Source CLI fields must point to `gh` or `lark-cli` wrappers; the host relies on their subcommands and output formats.
- A repository on github.com; GitHub Enterprise Server is not supported. To create a checkout per Ticket, keep a local clone from which the prepare command can add worktrees. Install `git-lfs` if that repository uses Git LFS.
- A model provider configured for DeepSeek Harness. dsh-superagent uses the profile's default model unless the Eval or Execution settings name another.
- For Feishu: `lark-cli` (tested with 1.0.90) and a Feishu or Lark app with a bot

## Accounts

### Agent GitHub account

1. Create a GitHub user account for the agent and give it write access to the repository. A GitHub App cannot be the agent, because dsh-superagent reads the account's notifications.
2. Give it a GitHub CLI that uses only its own credentials:

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/gh-agent <<'EOF'
   #!/bin/sh
   GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
   EOF
   chmod +x ~/.local/bin/gh-agent
   gh-agent auth login
   gh-agent api user --jq .login
   ```

   Sign in as the agent account; the last command prints its login. dsh-superagent reads the login the same way.

### Feishu bot (optional)

1. Create a self-built app with the bot capability. Grant it the permissions to receive message events, read and send chat messages, and read chat members, then publish the app version.
2. Give the bot its own `lark-cli` configuration, restricted to the bot identity, and a wrapper:

   ```sh
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config init --app-id <cli_…> --app-secret-stdin
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config strict-mode bot --global
   cat > ~/.local/bin/lark-bot <<'EOF'
   #!/bin/sh
   export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent"
   exec lark-cli "$@"
   EOF
   chmod +x ~/.local/bin/lark-bot
   ```

   The first command reads the app secret from standard input. Use a separate configuration directory: `lark-cli` allows one profile per app id, and your personal configuration may already contain a user login for that app.

   The host refuses a CLI that can act as a user. It reads the app id, Feishu/Lark brand and bot `open_id` from the bot configuration.

   Both configurations share the keychain entry for the app secret. To remove only the bot configuration, delete its directory; do not run `lark-cli config remove`, which would affect the shared secret.

## Install

Run this block once, on a machine that has no `superagent` profile yet:

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.3
git clone <this repository> dsh-superagent && cd dsh-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:$PWD"
```

The pinned version above is public; other versions must satisfy `engines.dsh` in `package.json`.

The fourth command creates `~/.dsh/profiles/superagent` from the DeepSeek Harness Web template. The fifth installs this bundle. Set `DSH_HOME` to relocate the default `~/.dsh` directory.

Run the profile-creation command only for a new installation. If the profile already exists, that command replaces it and deletes its `cordis.patch.yml`, including machine configuration. Do not use it for upgrades.

## Machine configuration

Copy [examples/profile.cordis.patch.yml](../examples/profile.cordis.patch.yml) to `~/.dsh/profiles/superagent/cordis.patch.yml`, replacing that file, and replace every `<placeholder>`. For Feishu, also enable the `dsh-superagent-feishu` entry there. The `webserver` entry sets the panel's port.

| Key | Required | Meaning |
| --- | --- | --- |
| `stateDir` | yes | Absolute path: the database, the lock, the command shims in `worker-bin`, the agent's git configuration and, by default, the Ticket directories in `work`. Back it up before upgrades |
| `promptMaxChars`, `admissionContextMaxPages`, `admissionContextTimeoutMs` | no | The largest saved prompt configuration, and how many Thread pages one assessment reads within what time |

After the first start, edit machine limits in **Settings → Deployment** or the DeepSeek Harness Plugin Manager. Changes apply without restart. `stateDir` cannot be changed there. Invalid values or unknown configuration keys prevent startup; the log identifies the key.

## Start and stop

```sh
scripts/dsh-superagent start
scripts/dsh-superagent status
```

`start` runs `dsh --profile superagent` in tmux session `dsh-superagent`, or `dsh-<profile>` for another profile. It waits up to one minute for the runtime to become ready or report a setup requirement. On a first run it prints the missing setup information. It refuses duplicate instances, including ones started outside this script.

`stop` and `restart` request graceful shutdown and wait up to five minutes for Executors. They never force-kill the process or touch other tmux sessions.

`status` prints process ids, health and setup problems. For a different profile or port, use `--profile` and `--url`, or set `DSH_SUPERAGENT_PROFILE` and `DSH_SUPERAGENT_URL`.

`status`, `start` and `restart` exit with one of four codes:

| Code | Meaning |
| --- | --- |
| 0 | The service runs normally |
| 1 | It does not run, runs twice, does not answer, or its runtime reports an error; a restart may fix it |
| 2 | It runs, but a part other than the runtime, such as a Source or a Policy sync (`sync:<source id>`), reports an error; a restart does not fix it |
| 3 | It runs and waits for setup; a restart does not fix it |

A Source that is still starting counts as normal operation. So does a Feishu bot that setup could not check.

`status` returns failed parts and their details under `errors`, and setup requirements under `setup`. `start` and `restart` print those problems as lines; they exit 1 if the service never comes up. Only an intentional `stop` pauses automatic recovery.

Each profile stores logs and control files under `.artifacts/`:

- Startup logs: `dsh-superagent-<profile>-<date>-<time>-<pid>.log`, where the pid belongs to the script. The newest 20 are kept.
- Control files: `control/profiles/<profile>/`, containing the stop marker, lock and process id.

Open the URL printed in the log, then choose **Superagent** in the sidebar.

### Windows

Windows has neither tmux nor a POSIX shell, so the same four actions are served by `scripts/dsh-superagent-win.mjs`, which drives `lib/windows/superagent-bridge.exe`:

```powershell
node scripts\dsh-superagent-win.mjs start --profile superagent --url http://127.0.0.1:3082
node scripts\dsh-superagent-win.mjs status
```

The options, the four exit codes and the messages are the ones above, so a runbook or an hourly check reads the same output on both platforms. What differs is the mechanism the platform offers, not the contract:

- **The background process** is a supervisor the bridge starts with `CreateProcessW` and `DETACHED_PROCESS`, so it owns a private console instead of inheriting the caller's. It clears an inherited ignore-`Ctrl+C` attribute, creates a Job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, starts `dsh` suspended, assigns it to the Job before resuming it, and does not allow breakaway. A supervisor that dies abnormally takes the whole subtree with it rather than leaving orphans. No Windows service and no autostart entry is created.
- **The console event** a stop sends is `CTRL_C_EVENT` with process group 0, never `CTRL_BREAK_EVENT` aimed at one pid, and only after the OS lists every process in the private console as the supervisor itself or a member of its Job. A process outside the Job would receive the same event, so that case is refused instead of broadcast to. `dsh` is started without `CREATE_NEW_PROCESS_GROUP`, a flag that would disable `Ctrl+C` for it.
- **The process id record** in `control/profiles/<profile>/service.pid` holds the pid, creation time, image path, file identity, the fixed entry and a generation. Every one of those fields is checked before anything acts on the record, and a record is written only from a complete OS description — a description that could not supply the image, identity or creation time is refused rather than recorded as if its identity were known. A pid that another program now holds differs in creation time, so it is never signalled. When the recorded pid is *alive* but the record does not verify — a reused pid, a foreign image, or a missing identity, image, entry or generation — `stop` exits 1 and changes nothing: no signal, no stop request, no marker, and the record stays exactly as it was, so the damage stays visible instead of being erased into a clean-looking stop. A record is cleared only when the OS says its pid is gone, which is the one case the entry can prove on its own. A repeat `start` refuses the same damaged record instead of rewriting it from the process description, so a corrupted record is never laundered into an authorized one without a fresh start ever running. The creation time is written as a decimal string: the FILETIME tick count is about 1.3e17, past what a JavaScript number holds exactly.
- **The operation lock** is a file opened by a helper process with `FILE_SHARE_NONE`, so the OS refuses a second control operation and releases the lock when its owner exits. A leftover file is not a lock and is never adopted.
- **`stop`** writes the stop-request file its supervisor polls; the supervisor sends the console event and then waits until the OS reports every Job member gone. It reports the drain as `drained` with the member witness, or as `drained: false` with the members still live. A timeout exits 1 and leaves every process and the Job itself running, with no replacement and no forced kill; a later `stop` or `status` still reaches that supervisor. The same wait covers a main process that ended before a Job member did: the Job, not the main pid, decides when the run is over. Nothing is force-killed and `taskkill`, `Stop-Process` and `TerminateJobObject` are not used.
- **Logs** live under `.artifacts/logs/<profile>/` as `dsh-superagent-<profile>-<date>-<time>-<pid>.log`. The target's output reaches the supervisor through a pipe, and a reader appends whole lines and rotates to a `.N` continuation segment at ten mebibytes, so a live segment is never rewritten and no line is cut; one line that alone exceeds the bound is cut and the dropped bytes are recorded in a marker line. The newest twenty segments of that profile are kept together, across runs. A segment is deleted only as a whole file, after its identity is read again, and only under this profile's own segment name.

The bridge is built by `pnpm build` with the in-box .NET Framework compiler (`csc.exe`) from the single fixed source `scripts/windows/superagent-bridge.cs`; it needs no download, no elevation and no system policy change.

`start` on Windows always uses the installed `dsh` for a production run, and refuses a host that does not satisfy `package.json`'s `engines.dsh` instead of installing or switching one. The controlled `--test-target` seam exists for the tests only and never becomes a command entry point.

### Hourly check

Create the hourly check in the DeepSeek Harness profile you normally use, not in `superagent`. It must keep running when the agent service is down. Ask an agent in that profile to create an hourly schedule using this prompt, with the checkout path filled in:

```text
Check dsh-superagent: run `scripts/dsh-superagent --profile superagent status` in <checkout>. Exit 0: do nothing and say nothing. Exit 2: do not restart; tell me each part under `errors` with its detail, unless you already told me about the same ones. Exit 3: do not restart; tell me what `setup` says setup needs, unless you already told me. If it reports manually_stopped: true, leave it stopped. Otherwise (exit 1) run `scripts/dsh-superagent --profile superagent --respect-stop restart`, which exits the same way: 0 means it recovered, so say nothing; 2 and 3 are reported as above; if it exits 1 or fails otherwise, read the newest .artifacts/dsh-superagent-superagent-*.log and the Troubleshooting section of docs/006-deployment.md, fix what you can, and tell me what was wrong and what you did.
```

`--respect-stop` preserves an intentional stop. Only `stop` writes the marker; `start` clears it. `restart` writes no marker, so the check can recover a restart whose shutdown timed out.

## Settings

Setup must succeed before polling or work starts. Overview lists missing requirements and links to their settings. A settings change runs setup again. If you fix something outside the application, such as CLI authentication, choose **Check again**.

1. **Sources.** Set the GitHub repository (`owner/name`) and agent CLI, for example `/home/me/.local/bin/gh-agent`. Requests normally arrive through the agent account's notifications. A new Issue or comment mentioning the account arrives on the next poll; adding a mention by editing an existing Issue body does not. Post a new comment instead. For Feishu, set the bot CLI, chats, each chat's receive-all or mentions-only mode, and whether to receive direct messages.
2. **Policy.** The two example rules can be edited or removed. Under **On each Source**, add the GitHub accounts and Feishu users who may ask for work; until a list has someone, no request can become a Ticket. With Feishu, a chat can be chosen to sync the list from, at startup and on **Sync now**.
3. **Execution.** The directory root and a prepare command. To give each Ticket a checkout of the repository:

   ```sh
   git -C /home/me/src/widgets fetch --no-tags "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" "${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET" &&
   git -C /home/me/src/widgets worktree add -b "agent/$DSH_SUPERAGENT_NAME" "$DSH_SUPERAGENT_DIR" "refs/dsh-superagent/$DSH_SUPERAGENT_TICKET"
   ```

   That text is POSIX shell text. Windows cannot run it, and the executor does not hand it to `cmd`, `sh` or PowerShell: a non-empty `prepare` on Windows needs the optional `prepareArgv`, an explicit program and arguments, such as `["C:\\Program Files\\Git\\cmd\\git.exe", "-C", "C:\\src\\widgets", "worktree", "add", "C:\\work\\ticket"]`. The program is resolved the same restricted way as a worker command (see **Worker commands on Windows**), and the ticket's execution variables are in its environment. An empty `prepare` keeps its original meaning on every platform: only the directory is prepared.

   List personal CLIs, such as one signed in to your own account, as blocked commands.
4. **Prompts.** Set the team sections: the GitHub disclosure line, review bots, the commit author and the auto-merge condition.

### Management API

The panel uses a local HTTP API that agents can also call. `SETUP.md` uses it to save settings, and the service script reads `GET state`.

Send requests to `http://127.0.0.1:<port>/orchestrator/api/` with `x-orchestrator-request: 1`. The host must be `127.0.0.1:<port>` or `localhost:<port>`. Missing headers or an `Origin` from another site receive 403.

API saves have the panel's permissions. They can change execution environment and setup account fields, unlike saves made through the main Session's tools.

Agents may rely on these routes and fields. The other routes in `src/app/api.ts` serve the panel and change with it.

| Request | Answer |
| --- | --- |
| `GET state` | What every page reads: `setup`, with `problem` and `feishuProblem`, each `null` or a setup problem with `place`, `code`, `values` and `detail`, and `accounts` once setup resolved them; `health`, an entry per part, below, with `state` (`starting`, `ready`, `paused` or `error`), `detail` and `at`; `load`, the Executor Sessions `running`, the Tickets `queued` and `maxWorkers`; `paused`; and `masterId` |
| `GET settings` | `blocks`: `policy`, `eval` and `executor`, each with its `value` and its `revision`; `sources`: the Source instances, each with `id`, `kind`, `installed`, its block's `value`, `{"enabled": …, "config": {…}}`, and `revision`, its kind's form, and its setup `problem` when it has one; `policyVersion`; and `environment`, the execution environment's `root` and `variables` |
| `GET sources` | Each Source's status: `state` (`missing`, `off`, `error`, `setup`, `starting`, `paused` or `ready`), the `health` of its parts, its setup `problem`, the last day's `stats`, the Triggers it `filtered` in that day, and the messages it `dropped` in that day, newest drop first, each with its `channel`, `preview`, `ticket` (`id` and `title`) when it was for one, its `thread` when the store has it, and `dropped.at` and `dropped.reason`, `channelGone` or `channelIgnored` |
| `PUT settings/<block>` with `{"value": …, "revision": n}` | Saves one block: `saved`, the block's new `revision`, `policy_changed` and `restarting`. `value` is the whole block, as `GET settings` holds it; a missing key takes its default |
| `POST executor/pause` with `{"paused": true}` or `false` | Pauses or resumes processing: `paused` |
| `POST setup/check` | Runs setup again by restarting dsh-superagent: `restarting: true`. Refused when setup has nothing to fix |
| `POST policy-sync/<source id>` | Syncs that Source's allowed list now: `policy`, the Source's part as saved |
| `GET prompts`, `PUT prompts` with `{"config", "baseRevision"}` | Reads the prompt configuration: `current`, with its `revision` and `config`, `defaults`, `sections`, the team sections in the order Sessions read them, `skillName`, the pattern of a team skill's name, `builtin`, the names a team skill cannot take, and `skillPrefix`, which Sessions load a skill's name under. Or saves it: the new `revision` |
| `POST tickets/<id>/retry`, `POST tickets/<id>/stop` | Retries or stops a Ticket, as the panel does |

Health entries are grouped by responsibility:

| Entry | Reports |
| --- | --- |
| `runtime` | The application itself |
| `models` | Sessions waiting on a model-budget retry |
| `evals` | Unavailable Evals from the last hour with no later judgement or dismissal |
| `assessment`, `launch`, `delivery`, `relay`, `notice`, `reply` | Stored work described in [003 Execution](003-execution.md); delivery counts waiting work, while reply covers Channel messages |
| `worker` | Executor Session event handling; appears after its first failure |
| `github`, `feishu`, `history` | Source polling, events and history recovery |
| `sync:<source id>` | Allowed-list synchronization |

A refusal has a status and `error`, its English text:

- 400: an invalid value (`issues`, each with its `path`), a failed account check (`setup`), a fixed refusal (`code` and `values`), or a body that is not JSON or is too large.
- 404: something that does not exist.
- 409: a stale revision.
- 500: anything else.

The blocks:

- `source:github`, `source:feishu`: `{"enabled": true, "config": {…}}`. GitHub's config has `repository` and `cli`, and the switches `observeIssues`, `observePulls`, `observeComments` and `observeCi`, off by default, which receive every new Issue, new pull request and comment in the repository and the default branch's CI; Feishu's has `cli`, `chats` as `[{"chatId": "oc_…", "name": "…", "listen": "mentions"}]` (or `"all"`), `directMessages`, and `otherChats` as `"none"` or `"mentions"`.
- `policy`: `{"rules": […], "sources": {"github": {"allowed": [{"id": "<login>"}], "bots": [{"id": "dependabot[bot]"}]}, "feishu": {"allowed": [{"id": "ou_…", "name": "…"}], "syncChat": "oc_…", "admission": {"oc_…": {"unlistedAddressed": "explicit"}}}}}`. `bots` lists the bots whose messages may become inferred candidates. An `admission` row is keyed by chat id, `other` or `direct` for Feishu, and by `issues`, `pulls`, `comments` or `ci` for GitHub; an unset cell takes its default (see [002 Authorization](002-authorization.md)).
- `eval`: `mode`, `timeoutSeconds` and `model`.
- `executor`: `model`, `maxWorkers`, `directory`, `prepare`, `prepareArgv` and `blockedCommands`. The processing pause is a setting of its own, `paused`, which `POST executor/pause` sets. `prepareArgv` is an optional list of 1–64 non-empty strings of at most 4096 characters: the program and fixed arguments a Windows prepare step runs instead of POSIX shell text.

Changing a repository or CLI runs the corresponding setup check first. A failed check returns 400 with details in `setup`. A successful account change, or any save while setup is pending, returns `restarting: true`. The API is temporarily unavailable while the application restarts.

```sh
api=http://127.0.0.1:3082/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' $api/settings | jq '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' $api/settings/source:github \
  -d "{\"value\": {\"enabled\": true, \"config\": {\"repository\": \"acme/widgets\", \"cli\": \"$HOME/.local/bin/gh-agent\"}}, \"revision\": $rev}"
```

## Setup checks

Setup uses the DeepSeek Harness subprocess service, as worker shells do. It removes environment variables whose names contain KEY, PASSWORD, SECRET or TOKEN.

Setup verifies the GitHub repository and the agent's push access, writes the worker environment, and checks that git uses only the agent credentials for github.com. A Feishu setup failure disables only the Feishu Source.

The process environment that setup writes:

- **Command shims** in `<stateDir>/worker-bin`, first on `PATH`: `gh` runs the agent's CLI; `lark-cli` runs the bot's CLI; blocked commands fail. A shim removes its own directory from `PATH` before it runs its target.
- **git configuration** in `<stateDir>/worker-gitconfig`: replaces the operator's global and system git configuration. It selects the worker's `gh` shim as the github.com credential helper, rewrites GitHub SSH addresses to HTTPS and defines Git LFS filters. On POSIX that helper is still the resolved agent CLI with its fixed prefix; on Windows a git `!` helper is a command string git hands to its own shell, so only the fixed shim program and the fixed `auth git-credential` subcommand go there, and the configured target with its fixed arguments (a node script, for example) stays inside that shim's private manifest. No business argument is ever placed in the helper string. Personal git settings such as an HTTP proxy do not apply. No commit identity is set here, git never prompts for credentials, and `GH_TOKEN` and `GITHUB_TOKEN` are removed.

The startup checks run through the DeepSeek Harness subprocess service, which takes `PATH` and the Feishu notifier flags as environment data (`subprocess.env`); no `env` program is started to set them, because Windows has none.

### Worker commands on Windows

Windows has no extensionless executables and no shebang line. A configured CLI, and the program a `prepareArgv` names, is therefore resolved like this:

- A bare name is searched along `PATH` using `PATHEXT`, in this account's own environment. A name with a separator must be drive-absolute; a relative name and a UNC share are refused.
- Only a native image can be started: the file's extension must be `.exe` or `.com`, it must be a regular single-link file whose first bytes are `MZ`, and it must not be a reparse point. A `.cmd`, `.bat` or `.ps1` file, a directory, an extensionless file and a shell script renamed to `.exe` are all refused with the reason, never started through a shell. The plugin never passes `shell: true`.
- A `.js`, `.mjs` or `.cjs` file named as the CLI means the host's own `node.exe` runs that one file: the interpreter is resolved beside it, and the script becomes a fixed leading argument. Nothing guesses a package entry point.
- The shim directory and any junction alias of it are skipped during the search. A shim forwards to the absolute target resolved at setup, so it can never resolve by bare name again and land back on itself.

Each shim is the built bridge, `lib/windows/superagent-bridge.exe`, copied under the command's name with an `.exe` extension. Beside it is a private manifest, `<name>.exe.shim.json`, with exactly these members:

| Member | Holds |
| --- | --- |
| `format` | `1`; a launcher that does not know the format refuses the shim |
| `owner` | The SID of the account that wrote it |
| `generation` | The generation name over the image's own digest and the whole target configuration (kind, absolute target and fixed prefix), in 32 lower-case hex characters |
| `kind` | `pe`, `node` or `refuse` |
| `target` | The absolute program to start |
| `prefix` | The fixed arguments before the caller's, such as the script of a `node.exe` target |
| `removeFromPath` | The directories dropped from the child's `PATH` |
| `digest` | The SHA-256 of the shim image beside it |

The manifest holds no credential. The launcher checks everything at the moment it would start something, not only when the pair was written, and refuses with exit code 3 and a diagnostic before `CreateProcessW`:

- The manifest is a plain single-link file this account owns whose real DACL holds only this account and `SYSTEM`; an explicit deny, a widened rule such as an added `Administrators` allow, a foreign owner or a DACL that cannot be read refuses the shim. The entry's identity and size are read from the open handle, exactly its size is read back through that handle, and the name is checked to still reach the same entry afterwards, so one read is one complete generation rather than two halves stitched across a rename.
- It is exactly the eight members above; a repeated, missing or unknown member, a format this launcher does not speak, or a value that cannot be represented (a NUL, an unbounded length) is refused. `digest` is 64 hex characters and must be this image's own bytes; `generation` is 32 hex characters and must be exactly what that digest, kind, target and prefix produce, so a replaced image or an edited target is a different generation and a mixed pair is refused.
- The target is a plain single-link file, not a reparse point; a native target is a real PE image (`MZ`, and a PE signature where the DOS header names it), not merely a file named `.exe`; a `node` target is `node.exe` plus one absolute plain `.js`, `.mjs` or `.cjs` script as its first fixed argument. A target that is this shim's own file (by volume and file index, or by the OS's canonical name) or another copy of this plugin's launcher is refused, so a shim cannot recurse into itself or start another shim.
- The target, the Node script and every `removeFromPath` directory must be in one of the absolute forms this plugin accepts, judged by the same rule the TypeScript side uses rather than by the OS's looser "is rooted": a drive letter followed by `\` or `/`, or a single leading `/`. A drive-relative path (`D:relative`), a backslash root-relative path (`\dir\file`), a two-leading-separator path and a UNC share are refused before any file is opened. The single-forward-slash form is kept because it already worked.
- The check that a target is a real image and not this plugin's own launcher applies to both target kinds. A `node` target is not exempt: a copy of the bridge named `node.exe` is refused by the same rule as a copy named `gh.exe`, before `CreateProcessW` and without starting it. Only then do the Node-specific rules run, and they add just the `node.exe` name and one absolute plain script.
- The directories named in `removeFromPath` and the shim's own directory are resolved by the OS once, and every `PATH` entry is compared by that resolved identity: a junction alias, a different case, a trailing separator and the long form of the same directory are all dropped. An entry whose identity cannot be resolved is dropped too, rather than kept unverified.

Arguments are passed as one `CreateProcessW` command line built with the standard quoting rules; nothing is handed to `cmd`, `sh` or PowerShell, and an argument is never a command entry point. A NUL or a line past the Windows limit fails instead of being truncated. Trailing backslashes are doubled only when a closing quote is appended for that argument: the backslashes before a closing quote must be doubled or they would escape it, while an argument that is not quoted has no closing quote, so its backslashes are passed on exactly as many times as the caller sent them.

Startup of the same complete generation writes nothing: an image whose bytes and manifest are already the built pair is left with its identity and bytes unchanged. A changed image or target is a new generation, and the writer separates the three updates it knows:

- First creation, where neither name holds anything: both halves are new names.
- The same image with another target, where only the manifest changes: one atomic rename of the manifest is the whole commit. A failure there leaves the old manifest and the unchanged image exactly as they were.
- Another image, where both names change. Both names are asked the OS's own replaceability question first (`open` for writing): an image a process is running, or a manifest another process holds, is refused there, before either half has moved. The old image is then moved aside by rename, which keeps the file itself — the same bytes and the same file identity, not a copy — and the new image is renamed into place. Writing the new manifest to a same-volume temporary, reading it back, and renaming it over the old manifest is the single commit. Everything after this attempt's image reaches the pair's name — creating either temporary, writing it, closing it, reading it back, either rename — is one failure boundary: only a name this attempt itself created is removed, and the image is put back whenever this attempt moved the old one aside **or** installed its own. Those are separate facts and neither stands in for the other: after the aside rename but before the install rename the pair's name is empty and the old file sits in the aside, which only the aside records, so a rollback keyed on the install alone would leave a half-written pair; a first creation has no aside at all, so only the install says what to withdraw. The five states follow: nothing moved or installed leaves the pair alone; the old image moved aside and the install refused puts the old image back from the aside; a first creation whose install succeeded but whose manifest failed withdraws the image it installed and reads the name back as empty; a replacement whose install succeeded but whose manifest failed puts the old image back from the aside; and a manifest-only change never touches the image. In every state that rolls back, the restore is read back, because a rollback that did not happen must be reported rather than assumed. A rollback that does not happen is reported in place of the original failure, because the pair's state matters more than the trigger. A name this attempt never renamed into place is never deleted, so a temporary another writer or a person put there is refused and kept.

Two kinds of temporary exist and they are not interchangeable: `.<command>.exe.<pid>.tmp` holds the built PE, and `.<command>.exe.<pid>.json.tmp` holds the complete manifest JSON a commit would rename into place. Both carry the writer's pid in a fixed name, so a later start can tell which process they belong to and whether that process still exists.

An interrupted generation is recovered before the pair is judged. An aside whose writer is still alive fails the start closed — the shim and its manifest are left exactly as that writer left them — and only a pid the OS says does not exist is recoverable. Then the aside is resolved by the on-disk manifest: a manifest naming the aside's digest means the commit did not happen, so the aside is renamed back over the new image; a manifest naming the new image means it did, so the aside is this plugin's own leftover and is removed; a manifest naming neither is refused rather than guessed at.

A leftover temporary is removed only when it is provably this plugin's own uncommitted write: the name is one of the two fixed patterns, the image name it belongs to is a claimed pair, the file is a plain single-link file this account owns whose ACL holds only allow rules, and its content is exactly what this writer puts under that name. A pid the OS says has exited is enough for another process's leftover, because that writer cannot be inside the attempt any more. A temporary whose pid is this very process is different: a pid is not an attempt, and two writes of one live process use the same fixed name, so the same pid and even byte-identical content do not show that the file belongs to an attempt that ended. That case is decided by an attempt record instead: a temporary is registered only after this writer's own `createOwn` really created it and this attempt's own cleanup could not remove it, the record carries the file identity and the exact bytes the attempt left, and a later write may remove the file only while the name still reaches that same file with those same bytes — a replaced name, edited content, a second link or a foreign rule is refused, and a record is dropped when its file is consumed or gone, so it can never license a later live attempt under the same name. A live write of this process therefore keeps its temporary and the other call fails closed instead of deleting it. For an image temporary that content is the built bytes; for a manifest temporary it is the fixed eight-member object whose `digest` is the built image, whose `kind` is one this writer emits, whose `removeFromPath` is exactly this state directory's `worker-bin`, and whose `generation` is recomputed over that digest and target configuration. A JSON that merely contains a marker string, a temporary of another live pid, an unregistered same-pid temporary, or one naming another image or another state directory is refused and kept.

A failed replace leaves the previous complete pair in place and fails setup, and the temporary is removed; a failed first creation leaves nothing behind, so the next start is the same first creation again rather than a refused half pair. Only "does not exist" is treated as a missing entry, while a read that fails for any other reason (a deny, a sharing violation) refuses the setup instead of being taken as absent. Because the pair is only ever observed complete, an update that cannot be made safely — a running image, a held manifest, a reader pinning a generation — fails closed before the old pair is disturbed rather than being reported as live.

An entry this plugin did not write — a foreign file, a second hard link, a reparse point, a deny rule, a manifest naming another owner — is refused and left alone. What identifies an entry as this plugin's own, for a known command name, is the combination of: the fixed name slot (`<command>.exe` and `<command>.exe.shim.json`), a private manifest this account owns with the fixed eight-member shape and the boundary DACL, an image this plugin built (the fixed product marker in its bytes, in either encoding the compiler may store it), and a digest and recomputed generation that agree with that image and that target configuration. Matching a digest alone is not enough, so an unrelated program copied to a claimed name with a hand-written manifest is refused and kept. That marker is recognition, not an OS identity: another process of this account can copy this plugin's image and compute the same generation, which is why the state directory's owner and DACL, not the marker, carry the actual boundary. A generation file is removed only after its own bytes identify it as this plugin's in that sense.

A file in `worker-bin` or `worker-gitconfig` that dsh-superagent did not write stops setup. A Ticket directory inside a git repository whose own configuration adds credentials fails the Ticket.

### The state directory's access boundary (Windows)

On Windows the state directory is narrowed to the account running the plugin and the local `SYSTEM` account before SQLite opens anything in it. The mode bits alone would leave the parent directory's inherited access in place, so the DACL is written and read back:

- A directory the plugin creates gets a protected DACL that allows only the current account's exact SID and `S-1-5-18`, and child entries inherit it. The database, its `-wal` and `-shm` sidecars, `worker-bin`, `worker-gitconfig` and the runtime lock all stay inside that boundary; each is verified by reading its real ACL, not by trusting the write.
- Protecting the parent does not rewrite a child's explicit rules, so every managed entry that already exists is judged on its own: its owner must be this account, its shape must be the one the name calls for (a plain single-link file for the database, its sidecars and `worker-gitconfig`; a real directory for `worker-bin` and for the `runtime.lock` directory), and its ACL must hold only this account and `SYSTEM`. An entry this account owns that is merely too wide is narrowed and read back by a second bridge call; a foreign owner, a reparse point, a deny rule or an ACL the bridge cannot read is refused. The database, any sidecar already beside it and the lock are judged when the state directory is prepared, before SQLite may open the database; the shims and the git configuration by the environment writer that owns them, so a name that already holds a different shape is refused by the code that would have replaced it.
- An existing `-wal` or `-shm` is judged before SQLite takes it, because the first pragma opens an existing sidecar and writes through it: the plugin reads each sidecar that is already there, applies the same plain-single-link-file, owner and ACL rule, and narrows a widening or refuses it. A sidecar that is not there is normal — a fresh store and a cleanly closed database have none — and is left for SQLite to create rather than required to exist beforehand.
- Writes are fail-closed. A shim, the git configuration or a temporary file is created exclusively under a plugin-unique, predictable name, with no following and no second hard link: an occupied name, a link or a junction there is refused and never written through. An existing file is replaced only when it reads as one this plugin wrote (its marker line); a file whose read fails is treated as unverifiable and refused, so only "does not exist" leads to a write. A file the plugin created for itself is the only one it removes. Each shim that is already present is judged on its own owner, real DACL and shape before it is replaced, so an entry that is widened is narrowed before the replace and a foreign or denied one is refused before it is taken.
- After the first write opens the database, the `-wal` and `-shm` sidecars exist and are read again together with the database: each must be a plain single-link file inside the boundary. A sidecar that is missing, a directory or a second name for another file stops startup rather than being skipped.
- A Store construction costs one `state-pre` batch before SQLite opens anything and one read-only `state-post` batch after the first write created the WAL and SHM. `state-pre <stateDir>` judges the fixed five names in order — the root, `runtime.lock`, the database and both sidecars — and answers one bounded line with a fixed entry table, so the root and its children are judged from one process start. The bridge observes every child and keeps its refusal before the root write can change an inheritance, writes only entries it can safely narrow, re-reads every surviving child after a root write, and takes two independent ACL readbacks of each entry it wrote. `state-post <path> [<path> [<path>]]` judges one to three existing plain files and never writes a DACL. Each entry carries its status, the identity and ACL really observed, whether this batch wrote it, and both readbacks, so a caller can tell a missing optional child from a name it could not judge: an OS-confirmed absence is `missing-allowed`, while an unreadable identity or ACL, a second link, a reparse point and a foreign owner are refusals. The exit code and `ok` must agree, the table must name exactly the requested paths in order, and a table that does not is refused whole instead of read entry by entry. The caller runs each batch as one observed process and judges that whole result, not the standard output alone: the launch error, the exit status or terminating signal, both streams and the bounded 1 MiB buffer are all part of its evidence, so a process that never started, one killed by a signal, one that answered past the buffer and one that exited with a refusal stay distinguishable and are classified before any table is read.
- One `lib/windows/superagent-bridge.exe inspect` call answers the identity and ACL of every entry a start judges, so the check costs one process rather than one per entry. State preparation uses it once for the state directory, the runtime lock, the database and both sidecars and judges all of them from that answer; the environment writer uses it twice: once for the shim directory, `worker-gitconfig` and every claimed entry already there, before anything is written, and once for the shim images and manifests the write created, judged together afterwards. `inspect` and `acl` only read; `protect` is the one bridge operation that writes, replacing the DACL and reading it back, and the TypeScript side refuses an `inspect` answer whose entries are not exactly the requested paths in the requested order. A protect that did not take is caught by the separate read, never accepted on the writer's report.
- An existing state directory is used only when this account owns it and its ACL can be read and restricted. An entry owned by another principal, a reparse point such as a junction, a directory where the database file belongs, or a database with more than one hard link stops startup instead of being replaced. Ownership is never taken and administrator rights are not requested.
- `stateDir` must name a real directory, not an alias. The runtime lock is a directory at `<stateDir>/runtime.lock`, inside the boundary; a build from before this change looked only at `<stateDir>.lock`, so that path is held as an upgrade interlock while the new lock is held. Each lock is released through its own `lockfilePath`, and a second process that takes exactly the inner path is refused while the runtime holds it.
- The boundary is checked before SQLite opens, so an alias or a foreign file, an existing sidecar included, is refused before anything is written through it. This is a boundary against other accounts, not a sandbox: another process running as the same account, and an administrator, can still reach these files.
- What this release does not verify on this host: a file symbolic link (creating one needs a privilege this account lacks, so the file-link form is covered by the junction, hard-link and plain-file rules rather than by a real link), a state directory owned by a different account (one this account cannot construct), and the POSIX branch on a real POSIX machine.

On other platforms the same directory is created with mode `0700` and the database with `0600`, as before.

## Try it

From an allowed GitHub account, open an Issue or post a comment containing `@<agent login> <request>`. Within a polling interval (one minute by default), Overview should show a Ticket. The agent acknowledges the request, works in its own Session and directory, and delivers in the original conversation. For Feishu, mention the bot in a configured chat.

## Upgrade

1. Wait until no Executor is in the middle of a turn.
2. Back up `<stateDir>/orchestrator.sqlite`.
3. Run `git pull && pnpm install && pnpm build`.
4. Run `scripts/dsh-superagent restart` and inspect its status.

A restart ends running Assignments and starts replacements with recovery notes. Team text and overridden prompt parts are retained; parts without overrides follow the new defaults. Review parts marked **Default updated** after upgrading.

A database migrated by a newer version cannot be opened by an older one. Rollback therefore requires the pre-upgrade backup. After upgrading DeepSeek Harness itself, restart the running instance so the panel loads matching artifacts.

### Agent presets

The worker and router presets move shell commands to the background after 5 seconds. A Session cannot load without its preset. Keep the `dsh-superagent-worker` and `dsh-superagent-router` rows in `cordis.patch.yml` while their Sessions are in use; otherwise resume fails with `agent-preset/not-found`.

## Troubleshooting

Setup problems appear on the overview with a link to the fix, in the panel's language; the log and the API show the English text below.

| Symptom | Cause and fix |
| --- | --- |
| `The agent GitHub CLI is not set.` | Set the agent's CLI on the GitHub card |
| `The agent GitHub CLI was not found.` | Set the wrapper's absolute path, or a command name on `PATH` |
| `The agent GitHub CLI cannot read its account` | Sign the wrapper in with `auth login` |
| `@… cannot read …` or `@… cannot push to …` | Give the agent account write access to the repository |
| `The GitHub Source names no repository.` | Set the repository, `owner/name`, on the GitHub card |
| A Ticket fails with `The prepare command failed: …` | The output names the cause, such as a wrong clone path; fix the command, then retry the Ticket |
| `git does not read the github.com credential configuration dsh-superagent writes` | Install git 2.32 or later |
| A Ticket fails with `The git configuration of the repository in … sets …` | Remove the named credential or `http.*.extraheader` settings from the clone's `.git/config` |
| `… was not written by dsh-superagent` | Move the named file out of `<stateDir>/worker-bin` or `<stateDir>/worker-gitconfig`, or choose another `stateDir` |
| `The bot lark-cli allows user identities` | Point the Feishu Source at a bot-only configuration, as in Feishu bot above |
| `The bot lark-cli does not work.` or `The bot identity of app … is …` | Check the configuration's app id and secret |
| `The Feishu bot is not a member of the chat.` | Add the bot to the chat in the chat's settings; the next attempt succeeds |
| `status` exits 2 | A part reports an error, which a restart does not fix: `errors` names each part, as listed under Management API, with its detail; each part clears its own entry once it works again |
| `status` exits 3 | Setup waits: `setup` says what is missing, and the overview links to the setting that fixes it |
| `status` exits 1 | The service does not run, runs twice, does not answer, or its runtime reports an error; the output and the newest log say which |
| `… timed out after 90 s`, `… was stopped by …`, `… exited with code …` or `… could not run: …` | A CLI failed without printing why; run the named program by hand as the operator's user to see its own message |
| The panel says dsh-superagent is not answering | It is restarting, or did not start because of its configuration; the DeepSeek Harness log names the cause |
| `dsh-superagent configuration has keys it does not use` (log) | Remove the named keys; the message says where each value lives now |
| The log says the plugin is incompatible with the running dsh | Install a DeepSeek Harness version within the `engines.dsh` range |
| The panel shows "Failed to load plugins" after a DeepSeek Harness upgrade | Restart the running instance |
| Nothing happens after a mention | Check that the author is on the Source's allowed list, the Source is on, and processing is not paused. On GitHub, a mention added by editing an Issue's body is not received; mention the agent in a comment |
