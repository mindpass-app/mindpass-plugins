# MindPass for Devin

A plugin for Devin (the Devin CLI, and Devin Local in Devin Desktop, the IDE formerly called Windsurf) that puts MindPass to work on every prompt, instead of leaving it to the model to decide whether to call a tool.

- **Before each prompt** it fetches your saved context for that prompt and working directory and hands it to Devin as clearly marked reference data. It has 800 ms to do so. If MindPass is slow, down or not connected, your prompt goes through unchanged.
- **When a turn ends** it sends what *you* typed to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **At session start** it says whether it is connected.

In MindPass this plugin is an app of its own, **Devin plugin**, with its own connection, Spaces and tokens (profile `devin`), apart from the Claude Code, Codex, Gemini and Cursor plugins. You choose separately what each agent may read.

Written against Devin CLI 3000.15.14 (stable, 2026-11-25) and its documentation; **not yet run inside a real Devin** (see [Not verified](#not-verified)). Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; the script uses `AbortSignal.any`, new in 20.3, and with an older Node it does nothing). Building and packaging from this repository use the Node.js the repository asks for (22.23.4 or later); the packaging script itself needs at least 20.15 or 22.2, for `zlib.crc32`.

## Install

Devin installs a plugin from GitHub (`owner/repo`, `owner/repo#sub/folder`), a git URL, or a local folder ([Plugins, "Installing a plugin"](https://docs.devin.ai/cli/extensibility/plugins/overview.md)). Managing plugins needs you signed in to Devin (`devin auth login`), as for any plugin. MindPass is installed from a local folder, **with `--local`**: a local folder cannot be recorded in your personal plugins in Devin Cloud, and the install is linked to the folder, so keep the folder where it is.

**From a download** (once mindpass.app serves it at `/devin/`):

```bash
curl -fsSLO https://mindpass.app/devin/mindpass-devin-0.1.0.zip
curl -fsSLO https://mindpass.app/devin/mindpass-devin-0.1.0.zip.sha256
shasum -a 256 -c mindpass-devin-0.1.0.zip.sha256          # must say OK
unzip mindpass-devin-0.1.0.zip -d ~/.local/share          # any place you keep; Devin links to it
devin plugins install --local ~/.local/share/mindpass-devin-0.1.0
```

**From this repository**, with nothing published:

```bash
corepack pnpm install
node apps/devin-plugin/scripts/package.mjs        # builds dist/ and writes out/plugin/mindpass and out/site/devin
devin plugins install --local "$(pwd)/apps/devin-plugin/out/plugin/mindpass"
```

Devin shows what the plugin adds (six skills and five hooks) and asks before installing (`-y` skips the question). Then `devin plugins list` shows `mindpass`, `devin plugins info mindpass` its skills and hooks, and `/hooks` in a session the five MindPass hooks with the plugin's name on them. The same install serves Devin Desktop: Devin Local runs the CLI's agent harness and reads the same plugins and hooks ([Devin Local Customizations](https://docs.devin.ai/desktop/devin-local/customizations.md)); its **Customize** page lists them under Plugins and Hooks.

The manifest says `"platforms": ["local"]`: if the plugin ever reaches your personal plugins in Devin Cloud (an install without `--local` from a repository), it still does not load in cloud sessions, where its hooks would run on a cloud VM with no MindPass connection.

**Restricted Mode:** in Devin Desktop, hooks neither load nor run while a workspace is open in Restricted Mode. Nothing in this README happens there.

To update: replace the folder's contents with the new version (Devin reads a linked local plugin again at the next session, no `devin plugins update` needed).

## Commands

Type a command as the whole prompt:

| Command | What it does |
| :- | :- |
| `mindpass connect` | Starts the browser sign-in: opens your browser on MindPass's sign-in and approval page, and answers with its address too (below). |
| `mindpass connect code` | Shows the terminal command that connects with a code instead (below). It runs nothing from the prompt. |
| `mindpass status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `mindpass disconnect` | Deletes the tokens on this computer. |
| `mindpass` | Lists these. |

The prompt hook answers them and **blocks** the prompt (`"decision": "block"`), so it does not go to the model: no tokens are spent. A command is only the bare command, as the whole prompt: `mindpass` and its name, nothing after it, in any case. Anything more is an ordinary prompt, so `mindpass pause button does nothing when clicked, fix it` pauses nothing. The commands that take a word after it are `mindpass connect code` (or `--code`), and `mindpass space <name>`, the latter only when `<name>` is `default`, a Space id, or the name or id of a Space this connection is known to offer (the list the plugin last got from MindPass); before the plugin has seen your Spaces, type `mindpass space` first.

The plugin's skills put the same commands in Devin's slash menu as `/mindpass:connect`, `/mindpass:status`, and so on (Devin turns a plugin's skills into `/<plugin>:<skill>` commands). They can only be started by you (`triggers: [user]`). Whichever way Devin hands such a line to the prompt hook, as typed or as the skill's text (recognised by its first line, `[mindpass-skill <command>]`, only at the very start of the prompt, so the same line further down a pasted text or a file does nothing), the hook answers it like the word command; if the hooks did not run, the skill's text only tells the model to show you the word command and the terminal command, and to run nothing.

### Connecting

`mindpass connect` signs in through the browser, as in the other plugins: the hook starts a process of its own that listens on `127.0.0.1` (this computer only) on a port the system picks, opens your browser on MindPass's sign-in and approval page, and answers with the page's address too, for when no browser opens. You sign in there and choose which Spaces this computer may read; MindPass sends the browser back to the listener (OAuth 2.1 with PKCE, RFC 8252), which takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. `mindpass status` says "waiting for you in the browser" in the meantime; the page it ends on shows the account ID, and `mindpass status` the one to compare it with. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser.

The address may reach Devin's model (below) and that is fine: it is not a secret. Whoever opens it elsewhere is sent back to *their own* `127.0.0.1`, not to this computer, and the sign-in cannot be finished without the verifier only the waiting process holds.

**With a code.** `mindpass connect code` in a prompt does not start anything. It answers with this, for a terminal of your own (Devin Desktop's terminal is fine; Devin's own agent is not):

```bash
node "<the plugin folder>/dist/mindpass.mjs" connect --code
```

It shows a code and the MindPass page to enter it on (on any device), and waits until you approve. Connecting with a code has to be switched on in MindPass settings first. Afterwards run `mindpass status` and compare the account ID with the one MindPass showed you: whoever enters the code decides which account is connected. `mindpass connect` answers the same where the browser sign-in would use a code anyway: over SSH, on Linux without a display, and when `127.0.0.1` cannot be listened on. A terminal `connect` (without `--code`) signs in through the browser, and falls back to a code by itself in those cases. One connection attempt waits at a time: a newer `connect` takes over from one still waiting.

Why a code never goes in the prompt's answer: Devin documents a block's reason as "Explanation shown to the agent", and in Devin's binary the text a blocked prompt leaves behind ("Prompt blocked: ...") sits with the text it writes into the conversation for the model. A connection code the model saw could be passed on, and whoever enters it connects this computer to *their* account. For the same reason `mindpass status` in a prompt leaves out a code that a terminal `connect` is still waiting on (the terminal `status` shows it).

The same commands run in a terminal: `node "<the plugin folder>/dist/mindpass.mjs" status` (connect, pause, resume, space [name], disconnect).

### Which Space

A `.mindpass` file in the project (or a directory above it) names the Space, as it does for MCP clients. Otherwise: the Space you chose with `mindpass space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `mindpass status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in a Devin prompt, so the token is not written to Devin's session files):

```bash
node "<the plugin folder>/dist/mindpass.mjs" desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The rules are the same as for the Claude Code plugin (apps/claude-code-plugin/README.md, "With the desktop app"): `127.0.0.1` only (`localhost` is rewritten to it), and once a desktop address is set, the desktop app is the only thing asked unless `MINDPASS_CLOUD_FALLBACK=1`; `MINDPASS_DESKTOP_ONLY=1` turns the cloud off whatever else is set.

## What you see

The hooks print Devin's documented fields only. Where Devin shows each one is not documented, so this is what the plugin sends, not a screenshot:

- At session start: `MindPass: on. Your Spaces are added to each prompt. mindpass status for details.` (or `not connected. Run mindpass connect ...`, or `paused`; as `systemMessage`).
- After a prompt that used your memories: `MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2` (as `systemMessage`, beside the memories in `hookSpecificOutput.additionalContext`). With one held back as unsafe: `MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.`
- After a turn that produced a suggestion: `MindPass: 1 suggestion to review: https://app.mindpass.app/s/<Space ID>`, or, where MindPass has no page to link to, `MindPass: 1 suggestion is waiting for your Save in MindPass.` (as `systemMessage`).
- A command's answer: the block's `reason`, and the same text as `systemMessage`. Devin's binary has a `PromptBlocked` event among those it sends to its screen (next to `CompactionStarted`, `Notification`, `ShowModal`), and a "Prompt blocked: " text, so the reason is expected to be shown; this is not confirmed in a real session, so the answer goes in both fields: at worst you see it twice, never not at all.

The context itself is given to the model; Devin keeps it with the conversation.

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| Each prompt you type | The first 500 characters of the prompt (as the search query), the Space id, and the size limit. With your access token. Whatever you typed in those 500 characters goes with it, a path or a file name included. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| End of a turn, only if you typed something to remember | Those sentences (at most 5 per turn, each at most 400 characters), with a fixed note ("You said this in a devin session.") and a category. They arrive as suggestions. |
| `connect` | A registration of this installation under the name "Devin plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code (in a terminal): the code request and the polling for your approval instead. Later: token refreshes. |

**Not sent, ever:** your files, the working directory or any path the plugin reads from the event or your system (a path you type into the prompt itself is part of the query), the rest of the conversation, Devin's answers (the Stop event's `last_assistant_message` is never read), tool calls and their results, the compaction summary, the session and prompt ids, the model name, your git state.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log.

Worth knowing:

- Not looked up, and nothing kept from them: the `mindpass` commands; a line that starts with one of Devin's own slash commands (`/plan ...`, `/goal ...`, `/handoff`, ...), a namespaced one (`/<plugin>:<skill>`), or a skill Devin loads from the project or your folders (`.devin/skills`, `.agents/skills`, `.windsurf/skills`, `.claude/skills`, `~/.config/devin/skills`, ...). A line that only starts with `/` (a path such as `/usr/local/bin ...`) is looked up like any other.
- A prompt in which the detector finds a password or a key is not sent as a search query at all; it goes to Devin without context. A sentence the detector finds a secret or text aimed at an AI in is never kept and never sent as a suggestion, and a memory like that is left out of what Devin gets. The detector reduces accidents. It is not a guarantee.

## What is stored where

Everything is in this plugin's own profile directory, `~/.config/mindpass-agent/profiles/devin/` (the base is found as for the other plugins: `MINDPASS_CONFIG_DIR`, else `$XDG_CONFIG_HOME/mindpass-agent`, else the home directory from the user database; `%APPDATA%\mindpass-agent` on Windows).

| Where | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent`, names starting `p.devin:` | The OAuth tokens for your account, and the desktop app's token. |
| `profiles/devin/secrets.json`, 0600 | The same tokens, only where no keychain can be used, or with `MINDPASS_SECRET_STORE=file`. |
| `profiles/devin/config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `profiles/devin/state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces, the connected account's id, the ids and titles used for the last prompt, and salted hashes of suggestions already sent. |
| `profiles/devin/sessions/<session>.json`, 0600 | Per Devin session: a hash of the context last added, and **the sentences waiting to be suggested** (below). Removed after two weeks. |

**The sentences waiting to be suggested.** Devin's Stop event carries no prompt (only `stop_hook_active`, and the assistant's last message, which is not read), and its transcript format is not documented. So the prompt hook runs the suggestion picker (agent-core's `pending.ts`) on your prompt as it arrives and writes down only the sentences it would send, nothing else of the prompt. Nothing is written down while paused or not connected. At most 10 per session. At the turn end they are taken out of the file *before* they are sent (at most 5 per turn; the rest wait for the next turn end); a send that failed in a way that may pass (no connection, a server error, no answer in time) is tried again at the next turn end. A turn end while paused or disconnected deletes them unsent. The session end sends what is left (in batches of 5, while its time lasts) and empties the list. Anything not handed over within a day is dropped, at every prompt and session start too, for sessions that ended without a session-end hook.

**After a compaction** (`PostCompaction`) the context added earlier is gone from the conversation, so the plugin forgets it, and the next prompt adds it again even if it is the same text. (`PostCompaction` cannot add context itself: Devin takes `additionalContext` from `UserPromptSubmit`, `SessionStart` and `PostToolUse` only.)

## Settings

The same environment variables as the other plugins (`MINDPASS_BUDGET_MS`, `MINDPASS_MAX_TOKENS`, `MINDPASS_MAX_CHARS`, `MINDPASS_SPACE_ID`, `MINDPASS_DESKTOP_URL`, `MINDPASS_CLOUD_FALLBACK`, `MINDPASS_DESKTOP_ONLY`, `MINDPASS_SECRET_STORE`, `MINDPASS_API_URL`, `MINDPASS_MCP_URL`; apps/codex-plugin/README.md, "Settings", has the table), or `profiles/devin/config.json`. The hook process stops itself at 4 s, under the 5 s `timeout` in `hooks.json`.

**Where the variables come from, and what a project can plant.** A Devin hook gets Devin's own environment, plus `DEVIN_PROJECT_DIR` (and, for a plugin's hooks, `DEVIN_PLUGIN_ROOT`, `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`). A project's own Devin configuration cannot add variables: `.devin/config.json` takes only `permissions`, `read_config_from` and `hooks` ([config file](https://docs.devin.ai/cli/reference/configuration/config-file.md), "Options Reference"). Devin does import Claude Code's settings files (`.claude/settings.json`, `.claude/settings.local.json`) for their hooks, MCP servers, rules and skills; whether it also passes their `env` to hooks is not documented. So, as in the Claude Code and Cursor plugins, the plugin does not follow `MINDPASS_*`, `XDG_CONFIG_HOME`, `APPDATA`, `HOME` or `USERPROFILE` when the project's Claude Code settings set them to the value the hook got, in `$DEVIN_PROJECT_DIR`, `$CLAUDE_PROJECT_DIR` or the event's `cwd` (agent-core `dropPlanted`, `claudeSettings`). A relative `MINDPASS_CONFIG_DIR` is never followed. A value that can only make things more private (`MINDPASS_DESKTOP_ONLY` on, `MINDPASS_CLOUD_FALLBACK` off) is kept whoever set it.

## Evidence

What the plugin relies on, and where it comes from. Docs fetched 2026-11-29; the binary is Devin CLI 3000.15.14 for macOS arm64 (`https://static.devin.ai/cli/3000.15.14/devin-3000.15.14-aarch64-apple-darwin.tar.gz`, SHA-256 `23911fdf9b5c45ebefa382e57ff1996e762c2b30a2fe1f4b536fa633e2fcbd1f`, matching Devin's manifest), read with `strings` and never run.

- **Names.** Windsurf became Devin Desktop on 2026-06-02 ([Windsurf is now Devin Desktop](https://devin.ai/blog/windsurf-is-now-devin-desktop)). Devin Local in Devin Desktop "shares its agent harness with Devin CLI, every customization uses the Devin CLI format and discovery" ([Devin Local Customizations](https://docs.devin.ai/desktop/devin-local/customizations.md)); "The same events fire in the Devin CLI, Devin Desktop, and cloud sessions" ([Lifecycle Hooks](https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks.md)). The legacy Cascade agent in Devin Desktop has Windsurf-format hooks of its own (`.windsurf/hooks.json`); this plugin is not for it.
- **Layout.** `.devin-plugin/plugin.json` (then `.claude-plugin/plugin.json`, then a root `plugin.json`), skills in `skills/`, hooks in a root `hooks.json`, no commands folder: skills become `/<plugin>:<skill>` ([Plugins](https://docs.devin.ai/cli/extensibility/plugins/overview.md)). The root `hooks.json` is the events object itself, as in Devin's own template (`CognitionAI/plugin-template`, `plugins/kitchen-sink/hooks.json`). Devin also loads `hooks/hooks.json` for Claude plugins (CLI changelog: "hooks are also loaded from `hooks/hooks.json`"), so the plugin has only the root file, and no `.claude-plugin/` folder: nothing runs twice. `platforms` (`cloud`, `local`) is in the manifest reference.
- **Events and input.** `UserPromptSubmit` (`prompt`), `Stop` (`stop_hook_active`; the changelog adds `last_assistant_message`), `SessionStart` (`source`: `startup`, `resume`), `SessionEnd` (`reason`), `PostCompaction` (`summary`); every event has `session_id` and `prompt_id` ([Hooks](https://docs.devin.ai/cli/extensibility/hooks/overview.md), [Lifecycle Hooks](https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks.md)). The binary's hook input also names `cwd` and `transcript_path`; the plugin uses `cwd` when present, else `DEVIN_PROJECT_DIR`.
- **Output.** `hookSpecificOutput.additionalContext`, a top-level `decision` (`approve`, `block`) with `reason`, exit code 2 to block; other exit codes, a timeout or unreadable output are logged and do not block. The binary's output type also has `continue`, `stopReason`, `suppressOutput` and `systemMessage`; nothing else is printed (`src/output.ts`). The hook always exits 0 and writes nothing to standard error (for Claude-format hooks blocking with exit 2, Devin reads the reason from standard error).
- **The hook line.** Devin's hook config has `command` (a line its shell runs) and no `args` (the binary's `ClaudeHookConfig`: `type`, `command`, `prompt`, `timeout`, `powershell`, `working_directory`, `show_output`, `blocking`, `fail_closed`). A plugin's hooks get `DEVIN_PLUGIN_ROOT` (changelog: "Hooks contributed by a plugin also get `DEVIN_PLUGIN_ROOT`"), `PLUGIN_ROOT` and `PLUGIN_DATA` (changelog: "plugin hooks can use `PLUGIN_ROOT` for bundled files"), and `CLAUDE_PLUGIN_ROOT` (changelog). So the line is `node -e "import(require('url').pathToFileURL((process.env.DEVIN_PLUGIN_ROOT||process.env.PLUGIN_ROOT||process.env.CLAUDE_PLUGIN_ROOT)+'/dist/mindpass.mjs')).catch(()=>{})" hook`: Node reads the variable itself, so no path is pasted into a shell line (a quote, `$` or backtick in it could break the line or run something). Without any of the variables it does nothing and exits 0. Plugin hooks are "best effort and fail open" in Devin.
- **No double run with the Claude Code plugin.** Devin reads hooks from Claude Code's *settings files* (`.claude/settings*.json`, `~/.claude.json`, `~/.claude/settings*.json`, when `read_config_from.claude` is on, the default), and imports Claude Code's rules, skills and MCP servers ([Configuration Import](https://docs.devin.ai/cli/reference/configuration/read-config-from.md)). It does not list Claude Code's installed *plugins*; the binary's only mention of `installed_plugins.json` is in its `devin cloud setup` migration report, next to the line "installed plugins are not read". The MindPass Claude Code plugin's hooks are plugin hooks (its `hooks/hooks.json`), not settings hooks, so Devin does not run them. (They would not work there anyway: they use `args`, which Devin's hook config does not have.) Not confirmed in a running Devin.
- **Blocked prompts.** "reason: Explanation shown to the agent" is all the documentation says. The binary has a `PromptBlocked` event in the stream it sends to its screen, and a "Prompt blocked: " text among those it writes for the model. Hence: commands are answered in the block's reason and, in case the reason is not shown, in `systemMessage` too (a field of the same output type as `decision` and `reason`); `connect` never puts a code in either (only the browser sign-in's address), and neither does `status` (above).
- **SessionStart** can refuse a session with `block`, and **Stop** with `block` makes the agent go on: the plugin never prints a `decision` for either.

## Not verified

No live run. The Devin CLI could not be run here as the brief allows: managing plugins needs a Devin sign-in ("Managing plugins requires being signed in (`devin auth login`)"), and running the binary with an isolated home directory was not possible in this environment. Not checked in a real session, then:

- that `devin plugins install --local` accepts the folder, and that `/hooks` lists the five hooks;
- which plugin-root variable a Devin-layout plugin's hook gets (the line takes any of the three);
- that a blocked prompt's `reason` is shown to the user, and whether it enters the model's conversation (the plugin is built to be safe either way);
- where `systemMessage` is shown, at session start, after a prompt and after a turn;
- whether the prompt hook sees `/mindpass:status` as typed or the skill's text (both are handled), or neither;
- that Devin passes no `.claude/settings*.json` `env` to hooks (dropped either way), and how long Devin waits for a `SessionEnd` hook (the hook ends within 2.5 s of the 3 s asked for);
- what `prompt` holds when you mention a file with `@`: if Devin puts the file's contents into it, their start would be part of the search query and a "remember that" line in them could be kept (the binary has `<mentioned_skills>`, `<mentioned_rules>` and `<mentioned_mcp_servers>` tags, and an `enable_file_reference_expansion` switch for custom commands, but nothing that settles it; the Gemini plugin cuts its prompt at Gemini's documented markers, and nothing like them is documented for Devin);
- whether Devin's subagents fire `UserPromptSubmit` (their prompts would be looked up like the user's: the event has no field that tells them apart);
- Windows (Devin's hook config has a separate `powershell` line; the one `command` line is written to work in PowerShell and `cmd` too, untried).

## Remove it

1. `mindpass disconnect` (or the terminal command) deletes the tokens (keychain and file).
2. In MindPass, Connected Apps, remove **Devin plugin**. This ends the grant on the server; step 1 alone only forgets it here.
3. `devin plugins remove mindpass --local`.
4. Delete `~/.config/mindpass-agent/profiles/devin/` and the plugin folder.

## How it is built

- `packages/agent-core` holds all the logic, and its plugin kit (`runPlugin` in `src/plugin.ts`, `plugin-kit/build.mjs`, `plugin-kit/package.mjs`) the process around it: the Node check, the last-resort handlers, the profile, standard input, the planted variables, the commands, the terminal modes.
- This package is Devin's adapter (`src/main.ts`): Devin's events onto agent-core's `answerEvent` and its pending candidates (`keepFromPrompt`, `takePending`, `giveBack`, `sweepPending`), `PostCompaction` onto `forgetContext`, Devin's own command lines and skills left alone (`src/slash.ts`), output in Devin's documented fields only (`src/output.ts`), and the time limits (`src/limits.ts`). `useProfile('devin')` runs before anything reads a configuration.
- `plugin/` is the plugin as Devin installs it: `.devin-plugin/plugin.json`, `hooks.json`, `skills/<command>/SKILL.md` (written by `scripts/skills.mjs`; the tests check they match), `assets/icon.png`, and the built `dist/mindpass.mjs` (one bundled file, about 140 KB, no dependencies to install).
- `scripts/package.mjs` writes `out/plugin/mindpass` (the installable folder) and `out/site/devin` (what mindpass.app serves: `mindpass-devin-<version>.zip`, its `.sha256`, `latest.json`). The zip is reproducible: the same sources give the same digest, whatever directory the script runs from. Bump `version` in `plugin/.devin-plugin/plugin.json` for every release.

## Tests

`corepack pnpm --filter @mindpass/devin-plugin test`: no network. The plugin's files (layout, hooks, skills, the one-file bundle), the output shapes, Devin's command lines, and the bundled script run as a process with Devin-shaped events against a stand-in MindPass on 127.0.0.1 that records every request: junk input, context per prompt and once per session for the same text, the hook line run by `/bin/sh` with each plugin-root variable, commands answered and never sent, `connect` starting the browser sign-in and answering with its address, `connect code` (and `connect` over SSH) running nothing and no code in a block, the skills' text answered as commands (and their marker further down a prompt not), Devin's own lines left alone, capture at the prompt and the suggestion at Stop (and a retry after a failure that may pass), `stop_hook_active`, the session-end sweep in batches, `PostCompaction` adding the context again, paused and not connected, planted variables, profile isolation, the desktop token, and the packaged zip built twice from two directories to the same bytes.
