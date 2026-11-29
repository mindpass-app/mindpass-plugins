# MindPass for Codex CLI

A plugin for OpenAI's Codex CLI that puts MindPass to work on every prompt, instead of leaving it to the model to decide whether to call a tool.

- **Before each prompt** it fetches your saved context for that prompt and working directory and hands it to Codex as clearly marked reference data. It has 800 ms to do so. If MindPass is slow, down or not connected, your prompt goes through unchanged.
- **When a turn ends** it sends what *you* typed to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **At session start** it prints one line saying whether it is connected.

In MindPass this plugin is an app of its own, **Codex CLI plugin**, with its own connection, Spaces and tokens, apart from the Claude Code plugin. You choose separately what each agent may read.

Tested with Codex CLI 0.172.0 (macOS). Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; the script uses `AbortSignal.any`, new in 20.3, and with an older Node it does nothing). Building and packaging from this repository use the Node.js the repository asks for (22.23.4 or later, `engines` in the root `package.json`); the packaging script itself needs at least 20.15 or 22.2, for `zlib.crc32`.

## Install

**From a download** (once mindpass.app serves it at `/codex/`):

```bash
curl -fsSLO https://mindpass.app/codex/mindpass-codex-0.1.0.zip
curl -fsSLO https://mindpass.app/codex/mindpass-codex-0.1.0.zip.sha256
shasum -a 256 -c mindpass-codex-0.1.0.zip.sha256          # must say OK
unzip mindpass-codex-0.1.0.zip -d ~/.local/share          # any place you keep; Codex reads it from there
codex plugin marketplace add ~/.local/share/mindpass-codex-0.1.0
codex plugin add mindpass@mindpass
```

Codex installs plugins from a local folder, a Git repository or an npm package, not from an archive address, so the download is a marketplace folder that you add as a local one. Codex copies the plugin into its own cache (`~/.codex/plugins/cache/mindpass/mindpass/<version>`) when it installs it.

**From this repository**, with nothing published:

```bash
corepack pnpm install
node apps/codex-plugin/scripts/package.mjs        # builds dist/ and writes out/marketplace and out/site/codex
codex plugin marketplace add "$(pwd)/apps/codex-plugin/out/marketplace"
codex plugin add mindpass@mindpass
```

Instead of `codex plugin add` you can open `/plugins` in Codex and install **MindPass** there. Either way Codex writes this to `~/.codex/config.toml`:

```toml
[plugins."mindpass@mindpass"]
enabled = true
```

`codex plugin list` should then show `mindpass@mindpass  installed, enabled`.

### Trust the hooks (required)

**Installing or enabling the plugin does not let its hooks run.** Codex runs a plugin's hooks only after you trust them, and the trust is tied to a hash of the hook definitions *and of the plugin's files*.

- The next time you start `codex`, it says **Hooks need review** and offers *Review hooks*, *Trust all and continue*, or *Continue without trusting (hooks won't run)*. You can also open `/hooks` at any time.
- You will see four MindPass hooks (SessionStart, UserPromptSubmit, Stop, SessionEnd), each running `node -e "import(...process.env.PLUGIN_ROOT+'/dist/mindpass.mjs'...)" hook`. Trust them.
- **After every update of the plugin Codex asks again**, because the files changed. Until you trust them again the hooks do not run at all.

Until the hooks are trusted, nothing in this README happens: no context is added, and a line like `mindpass connect` goes to the model as an ordinary prompt (it contains nothing secret; the sign-in address or the code is shown in the answer, not typed by you).

`codex exec` runs only trusted hooks too (or every enabled hook with `--dangerously-bypass-hook-trust`, which is meant for automation that vets hooks itself).

## Commands

Codex's prompt box refuses unknown slash commands itself (*Unrecognized command '/mindpass:connect'*), before any plugin sees them, so MindPass's commands are typed as words, as the whole prompt:

| Command | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, where you choose which Spaces this computer may read. The answer shows the address too, for when no browser opens. |
| `mindpass connect code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `mindpass status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `mindpass disconnect` | Deletes the tokens on this computer. |
| `mindpass` | Lists these. |

The prompt hook answers them and blocks the prompt: Codex shows **Blocked by hook** with the answer under it, and the prompt is neither recorded in the conversation nor sent to the model (no tokens are spent, and neither the sign-in address nor a connection code reaches a model). A command is only the bare command, as the whole prompt: `mindpass` and its name, nothing after it (upper or lower case does not matter). Anything more is an ordinary prompt and goes to the model, so `mindpass pause button does nothing when clicked, fix it` or `mindpass disconnect handler leaks sockets` pauses or disconnects nothing. The commands that take a word after it are `mindpass connect code` (or `--code`), and `mindpass space <name>`, the latter only when `<name>` is `default`, a Space id, or the name or id of a Space this connection is known to offer (the list the plugin last got from MindPass, kept in `state.json`); on one line. Before the plugin has seen your Spaces (nothing looked up yet), `mindpass space Work` is a prompt: type `mindpass space` first to list them. `/mindpass:status` (and `/mindpass:space <anything>`) works too where no prompt box is in the way. A sentence that only mentions a command (`what does mindpass connect do?`) is an ordinary prompt.

The same commands run in a terminal, which is also the way to use them with `codex exec` (it prints a hook's status, not its text):

```bash
node ~/.codex/plugins/cache/mindpass/mindpass/0.1.0/dist/mindpass.mjs status     # connect, pause, resume, space [name], disconnect
```

How the browser sign-in works: the hook starts a process of its own that listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. `mindpass status` says "waiting for you in the browser" in the meantime, with the address again; `mindpass connect` again shows the same sign-in, and `mindpass connect code` replaces it with a code. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser.

After connecting, run `mindpass status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected.

### Which Space

A `.mindpass` file in the project (or a directory above it) names the Space, as it does for MCP clients. Otherwise: the Space you chose with `mindpass space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `mindpass status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in a Codex prompt, so the token is not written to Codex's session files):

```bash
node ~/.codex/plugins/cache/mindpass/mindpass/0.1.0/dist/mindpass.mjs desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The address must be `http://127.0.0.1:<port>`; `localhost` is rewritten to it (it may resolve to `::1`, where another program could listen), and any other host is refused. **Once a desktop address is set, the desktop app is the only thing asked**: when it is closed, the prompt goes through without context and nothing is sent to the cloud. `MINDPASS_CLOUD_FALLBACK=1` (or `"cloudFallback": true` in `config.json`) lets the cloud answer when the app does not, for Spaces your account lists only; `MINDPASS_DESKTOP_ONLY=1` turns the cloud off whatever else is set. The rules are the same as for the Claude Code plugin (apps/claude-code-plugin/README.md, "With the desktop app").

## What you see

In the Codex TUI, as hook lines:

- At session start: `↳ Hook · MindPass: on. Your Spaces are added to each prompt. mindpass status for details.` (or `MindPass: not connected. Run mindpass connect to add your Spaces to prompts.`, or `MindPass: paused. ...`)
- After a prompt that used your memories: `↳ Hook · MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2`. With one held back as unsafe: `MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.`
- After a turn that produced a suggestion: `↳ Hook · MindPass: 1 suggestion to review: https://app.mindpass.app/s/<Space ID>`, or, where MindPass has no page to link to (the desktop app, a server of your own), `MindPass: 1 suggestion is waiting for your Save in MindPass.`
- A command's answer, under **Blocked by hook**: the same words as in every MindPass plugin (`MindPass: paused. Nothing is read or suggested. mindpass resume to undo.`), and for `mindpass status` the status block (apps/claude-code-plugin/README.md, "What you see").

The words are agent-core's (`src/wording.ts`), shared by every MindPass agent plugin. A line fits in 100 columns with `↳ Hook · ` in front of it: when it would not, the Space name is cut to 20 characters, then the titles to 24, then the rest are counted as `+N`. The memories themselves are not printed in the TUI; Codex gives them to the model as developer context. A memory has no title in MindPass, so its first 48 characters stand in for one.

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| Each prompt you type | The first 500 characters of the prompt (as the search query), the Space id, and the size limit. With your access token. Whatever you typed in those 500 characters goes with it, a path or a file name included. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| End of a turn, only if you typed something to remember | Those sentences (at most 5 per turn, each at most 400 characters), with a fixed note ("You said this in a codex-cli session.") and a category. They arrive as suggestions. |
| `mindpass connect` | A registration of this installation under the name "Codex CLI plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code: the code request and the polling for your approval instead. Later: token refreshes. |

**Not sent, ever:** your files, the working directory or any path the plugin reads from the event or your system (a path you type into the prompt itself is part of the query, above), the rest of the conversation, Codex's answers (`last_assistant_message` is ignored), tool calls and their results, the session and turn ids, the model name, your git state.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log. MindPass meters the calls the way it meters any connected app.

Worth knowing:

- Not looked up: the `mindpass` commands; a line that starts with one of Codex's own commands (`/plan ...`, `/status ...`, `/prompts:...`: Codex sends some of these on as text); and a **subagent's prompt** (Codex marks it with `agent_id`): the model wrote it, so it is never taken as a command, nothing in it is kept, and it is not looked up (the turn that started the subagent was). A line that only starts with `/` (a path such as `/usr/local/bin ...`) is looked up like any other.
- `/review`: a review runs as a thread of its own, whose prompt reaches the prompt hook without anything in the event that says it is a review, and that thread gets no turn-end or session-end hook. The prompts Codex writes for it (review the current changes, the changes against a branch, a commit) are recognised by their fixed text and are neither looked up nor kept. A custom review (`/review` with your own instructions) sends your text as it is, so it is treated as a prompt: it is looked up, and a sentence to remember in it is kept. Since that thread has no turn end, such a sentence is sent at a later turn end only if Codex gives the review thread your session's id (not verified); otherwise it is dropped after a day.
- A prompt in which the detector finds a password or a key is not sent as a search query at all; it goes to Codex without context.
- A sentence is treated as a secret or as text aimed at an AI by the same detector the rest of MindPass uses. Such a sentence is never kept and never sent as a suggestion, and a memory like that is left out of what Codex gets. The detector reduces accidents. It is not a guarantee.

## What is stored where

Everything is in this plugin's own profile directory, `~/.config/mindpass-agent/profiles/codex/` (see below for how the base is found), apart from the Claude Code plugin's files one level up.

| Where | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent`, names starting `p.codex:` (macOS login keychain; Linux Secret Service through `secret-tool`) | The OAuth tokens for your account, and the desktop app's token. |
| `profiles/codex/secrets.json`, mode 0600 | The same tokens, only where no keychain can be used (Windows, a Linux machine without `secret-tool`), or with `MINDPASS_SECRET_STORE=file`. |
| `profiles/codex/config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `profiles/codex/state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces, the connected account's id, the ids and titles used for the last prompt, and salted hashes of suggestions already sent (so none is sent twice). |
| `profiles/codex/sessions/<session>.json`, 0600 | Per Codex session: a hash of the context last added (so the same text is not added twice), and **the sentences waiting to be suggested** (below). Removed after two weeks. |

**The sentences waiting to be suggested.** Codex's session file is not a stable format, so the plugin does not read it. Instead the prompt hook runs the suggestion picker on your prompt as it arrives and writes down only the sentences it would send, as it would send them (for "Remember that the mascot is a heron": "The mascot is a heron" and its category), nothing else of the prompt, and nothing that looks like a secret or like text aimed at an AI. At most 10 per session. When the turn ends, the turn-end hook takes them out of the file *before* sending them, and sends only what is then gone from the file: if the file cannot be written, nothing is sent (at most 5 per turn; the rest wait for the next turn end, and the session end takes the last ones and empties the list). Anything not handed over within a day is dropped: at every turn end, and at every prompt and every session start for sessions that ended without saying so (a crash, a closed terminal), so this holds even if you trusted only the prompt hook. If sending fails, those sentences are not retried. While paused, nothing is written down.

The directory is `$XDG_CONFIG_HOME/mindpass-agent` when that is set to an absolute path, else `.config/mindpass-agent` in your home directory as the user database has it (`$HOME` is not read); on Windows `%APPDATA%\mindpass-agent`. `MINDPASS_CONFIG_DIR` overrides all of them. A configuration directory or `config.json` that belongs to another user, or that the group or everyone may write to, is refused (nothing is added to prompts until it is fixed with `chmod go-w`).

Apart from those sentences and the titles in `state.json`, no prompt text and no memory text is written anywhere by the plugin, and nothing is written in your project or in the plugin's own folder. Codex itself keeps what a hook added in its session files (`~/.codex/sessions/`), as it keeps every prompt, and keeps the text you typed in its prompt history; those are Codex's files, not the plugin's. The UserPromptSubmit hook sets `"additionalContextLimit": 0`: Codex otherwise writes hook context longer than about 2,500 tokens in full to a file in the system's temporary directory and gives the model a preview; the plugin's own limit (6,000 characters by default, 9,000 at most) keeps the context bounded instead.

## Settings

Environment variables, the same as for the Claude Code plugin; the limits, the Space, the desktop address, desktop-only and the cloud fallback can also be set in `profiles/codex/config.json` (`budgetMs`, `maxTokens`, `maxChars`, `spaceId`, `desktopUrl`, `desktopOnly`, `cloudFallback`); the environment wins.

| Variable | Default | |
| :- | :- | :- |
| `MINDPASS_BUDGET_MS` | 800 | Time for the whole step before a prompt (50 to 3000; the hook process itself stops at 4 s, under the 5 s `timeout` in `hooks.json`). |
| `MINDPASS_MAX_TOKENS` | 800 | Size MindPass may give the context (100 to 2000). |
| `MINDPASS_MAX_CHARS` | 6000 | Longest text added to a prompt, wrapper included (800 to 9000). |
| `MINDPASS_SPACE_ID` | | The Space to use where there is no `.mindpass` file. |
| `MINDPASS_DESKTOP_URL` | | The desktop app's address. Better set with the `desktop` command above, which also stores the token. |
| `MINDPASS_CLOUD_FALLBACK` | | On: with a desktop address set, use your account in the cloud when the desktop app does not answer. Off by default. |
| `MINDPASS_DESKTOP_ONLY` | | On: never use the cloud, whatever else is set. |
| `MINDPASS_SECRET_STORE` | | `file`: keep tokens in the 0600 file even where a keychain exists. |
| `MINDPASS_API_URL`, `MINDPASS_MCP_URL` | production | For development against a local Worker. Must be `https`, or `http` on this computer. |

A switch is on with `1`, `true`, `yes` or `on` and off with `0`, `false`, `no` or `off`, in any case; any other value is taken as the safer choice.

**Where the variables come from.** A Codex hook gets the environment Codex itself was started with (plus `~/.codex/.env`, which is yours), and the plugin's root and data paths. A project cannot add to it: a trusted project's `.codex/config.toml` can set `shell_environment_policy`, but that applies to the commands the model runs, not to hooks, and hook definitions have no environment of their own (codex-rs/hooks/src/registry.rs and engine/command_runner.rs at rust-v0.172.0). So, unlike the Claude Code plugin, this plugin has no project settings to filter out; set the variables in your shell. (A tool of your own that changes the environment per directory, such as direnv, applies before Codex starts, like for any program.)

## Use MindPass through MCP instead (or as well)

Codex can also talk to MindPass's MCP server directly. Then the model decides when to fetch context or save something, and nothing happens on its own:

```bash
codex mcp add mindpass --url https://mcp.mindpass.app/      # sign-in through OAuth in the browser
```

The plugin does not bundle an MCP server configuration, so installing it does not add one.

## Remove it

1. `mindpass disconnect` (or the terminal command) deletes the tokens (keychain and file).
2. In MindPass, Connected Apps, remove **Codex CLI plugin**. This ends the grant on the server; step 1 alone only forgets it here.
3. `codex plugin remove mindpass@mindpass`, and `codex plugin marketplace remove mindpass`.
4. Delete `~/.config/mindpass-agent/profiles/codex/` (and the unzipped marketplace folder, if you downloaded it).

## How it is built

- This plugin is agent-core's one plugin plus a Codex adapter. `packages/agent-core` holds the program itself (`src/plugin.ts`, `runPlugin`: the hook process, exit 0 and nothing on standard error whatever happens, time limits, the profile, the commands and the terminal modes), the agent-neutral answers (`answerEvent`: context before a prompt, the session-start line, suggestions at a turn end), the store of save candidates kept between a prompt and its turn end (`src/pending.ts`), and the shared build and packaging (`plugin-kit/`). It is shared with the Claude Code plugin, the other agents' plugins and MindPass's own agent.
- The adapter (`src/main.ts`) holds only what is Codex's own: its event names, commands typed as words, its own command lines and /review prompts left alone (`src/slash.ts`), the candidates kept from the prompt instead of reading Codex's transcript, and output in exactly the fields Codex accepts (`src/output.ts`: Codex rejects any unknown field and then reports the hook as failed). Besides it there are the manifest (`plugin/.codex-plugin/plugin.json`), the hook wiring (`plugin/hooks/hooks.json`), the time limits (`src/limits.ts`) and the marketplace layout (`scripts/package.mjs`).
- `plugin/dist/mindpass.mjs` is one bundled file (about 140 KB) with no dependencies to install. `useProfile('codex')` runs before anything else in it.
- The hook command is one line, `node -e "import(require('url').pathToFileURL(process.env.PLUGIN_ROOT+'/dist/mindpass.mjs')).catch(()=>{})" hook`, run by your shell (`$SHELL -c`; `cmd /C` on Windows); Codex has no `args` form. Codex sets `PLUGIN_ROOT` in the hook's environment, and Node reads it itself. The simpler `node "${PLUGIN_ROOT}/dist/mindpass.mjs" hook` is not used: Codex would paste the path into the line as text before the shell runs it, so a double quote, `$`, backtick or backslash in the path would break the line, and a backtick would run what follows it. The one quoted argument holds no `$`, backtick or double quote, so the shell passes it to Node unchanged. Without the variable the command does nothing and exits 0.
- Timeouts are in seconds: 5 for the prompt, session-start and turn-end hooks (with none, Codex would wait 600 s); 3 for SessionEnd, the most Codex allows. The script stops itself first: at 4 s, and at 2.5 s for SessionEnd.
- The manifest is `.codex-plugin/plugin.json`. Codex's documentation describes a root `plugin.json` (Agent Plugins format, with Codex fields under `extensions."com.openai"`), but Codex 0.172.0 loads no hooks for a plugin in that format (codex-rs/core-plugins/src/loader.rs), so there is deliberately no root `plugin.json`.

`scripts/package.mjs` writes `out/marketplace` (a marketplace folder for this computer: `.agents/plugins/marketplace.json` and `plugins/mindpass`) and `out/site/codex` (what mindpass.app serves: `mindpass-codex-<version>.zip`, its `.sha256`, and `latest.json`). The zip is reproducible: the same sources give the same digest, whatever directory the script runs from. Bump `version` in `plugin/.codex-plugin/plugin.json` for every release.

## Tests

- `corepack pnpm --filter @mindpass/codex-plugin test`: no network. The plugin's files, the output shapes, Codex's command lines, the kept sentences (picked, bounded, deduplicated, swept, deleted when handed over), and the bundled script run as a process with Codex-shaped events against a stand-in MindPass on 127.0.0.1 that records every request: word commands answered and never sent, subagent prompts ignored, context in the right shape, suggestions sent at the turn end and the session end, pause, profile isolation, the desktop token, and the packaged zip built twice from two directories to the same bytes.
- `CODEX_BIN=<codex> node apps/codex-plugin/scripts/real-run.mjs`: installs the packaged marketplace in a real Codex CLI with its own plugin commands, in an empty `CODEX_HOME` of its own, and runs `codex exec` turns against a stand-in MindPass and a stand-in model on this machine (no OpenAI sign-in, no model, no cost). It checks that the four hooks are listed and untrusted, do not run until trusted, block `mindpass status` without a model request, put the context in front of the model, and send the "remember that" sentence as a suggestion and leave nothing of it behind. To get a Codex without touching yours: `npm install --prefix /tmp/codex-0.172 @openai/codex@0.172.0`.

## Limits

- **The hooks must be trusted, and trusted again after each update** (above). Codex's documentation says plugins with lifecycle hooks are not eligible for its public plugin directory, so MindPass is installed from its own marketplace folder.
- `codex exec` shows a hook's status (`hook: UserPromptSubmit Blocked`) but not its text, so the session line, the trace lines and the commands' answers are visible only in the TUI. Use the terminal commands with `codex exec`.
- Suggestions come only from what you typed in the prompt box. A sentence to remember that you give while a turn is running (steering input) goes through the same hook and is kept the same way.
- When a turn ends without a turn-end hook (interrupted, or Codex closed while it ran), its sentences wait for the next turn end or the session end, and are dropped after a day.
- Tested on macOS only. On Windows the hook line runs through `cmd /C`; it is written to work there, but that was not tried. If the plugin's folder path (inside your Codex home) contains a backslash on macOS or Linux, the hooks do nothing: Node refuses such a path as a module address. Nothing else runs in that case either.
- What is noted in the Claude Code plugin's README about the desktop app's token and the loopback port applies here too.
