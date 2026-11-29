# MindPass for Google Antigravity

An Antigravity plugin that puts MindPass to work on every prompt, instead of leaving it to the model to decide whether to call a tool. It is agent-core's one plugin (`packages/agent-core/src/plugin.ts`) with Antigravity's adapter (`src/`).

- **Before the model answers a prompt** (the `PreInvocation` hook) it fetches your saved context for that prompt and adds it to the conversation as clearly marked reference data. It has 800 ms to do so. If MindPass is slow, down or not connected, your prompt goes through unchanged. Antigravity calls `PreInvocation` before *every* model call, the calls of a turn's tool loop included; the plugin acts on the first call of each of your turns only, since an injected step stays in the conversation.
- **When a turn ends** (`Stop`) it looks at what *you* typed (`lastUserInput`, never the model's answer) for things you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") and sends them to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **At session start** (`SessionStart`) it shows one line saying whether it is connected.

It is its own app in MindPass, separate from the Claude Code plugin, the Gemini CLI extension and the other agent plugins: its own registration ("Antigravity plugin"), its own choice of Spaces, its own tokens and state (`useProfile('antigravity')`).

## Install

Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; the script uses `AbortSignal.any`, new in 20.3, and with an older Node it does nothing) and the Antigravity CLI, App or IDE, signed in the way you already sign in. Tried with Antigravity CLI 1.5.20. Building and packaging from this repository use the Node.js the repository asks for (`engines` in the root `package.json`).

**From this repository:**

```bash
corepack pnpm install
node apps/antigravity-plugin/scripts/package.mjs     # builds dist/ and writes out/plugin and out/site/antigravity
agy plugin validate --strict apps/antigravity-plugin/out/plugin
agy plugin install "$(pwd)/apps/antigravity-plugin/out/plugin"
```

`agy plugin install` copies the folder into `~/.gemini/config/plugins/mindpass` and prints what it installed: 6 skills, 1 MCP server, 1 hook. `agy plugin list` then shows `mindpass (enabled, 0.1.0)`. Start a new conversation afterwards. In the App or IDE the same folder is installed from **Customizations**.

**From mindpass.app, once published.** `package.mjs` also writes `out/site/antigravity/mindpass-antigravity-<version>.zip` and `mindpass-antigravity-<version>.zip.sha256`, the files mindpass.app serves at `/antigravity/`. `agy plugin validate` reads the zip (a file or its https address); `agy plugin install` takes a folder, so:

```bash
shasum -a 256 -c mindpass-antigravity-0.1.0.zip.sha256
unzip mindpass-antigravity-0.1.0.zip -d mindpass-antigravity
agy plugin install ./mindpass-antigravity
```

The zip is reproducible: the same sources give the same digest, wherever the script is run from. Bump `version` in `plugin/.antigravity-plugin/plugin.json` for every release.

**From GitHub, if it is published there.** `agy plugin install https://github.com/<owner>/<repo>` installs a repository whose root is the plugin folder. Commit the contents of `out/plugin` there, **with** `dist/`: the hooks run `dist/mindpass.mjs`, which is built, not committed in this repository.

### Antigravity and Gemini CLI share `~/.gemini`

They do not share files. Gemini CLI keeps extensions in `~/.gemini/extensions/` and its settings in `~/.gemini/settings.json`; Antigravity keeps plugins in `~/.gemini/config/plugins/`, hooks in `~/.gemini/config/hooks.json` and the CLI's settings in `~/.gemini/antigravity-cli/settings.json`. MindPass's own files are elsewhere (below), one profile each: `profiles/gemini` for the Gemini CLI extension, `profiles/antigravity` for this plugin.

One thing to watch: `agy plugin import gemini` (and Antigravity's first-launch migration, which offers the same) turns Gemini CLI extensions into Antigravity plugins under their own names, and `agy plugin import claude` does the same with Claude Code plugins. The MindPass Gemini CLI extension and the MindPass Claude Code plugin are both named `mindpass`, so importing either **replaces this plugin**. Tried with the Gemini CLI extension: `agy plugin import gemini` put a converted copy in `~/.gemini/config/plugins/mindpass` in place of this one (its six commands as skills, its Gemini CLI hooks under a key Antigravity does not run, no `dist/`), so MindPass did nothing any more. Do not import them; if you did, run `agy plugin install` with this folder again, which puts it back (`agy plugin list` then still says `Source: gemini-cli`, from the CLI's import record; the files are this plugin's). The Claude Code import was not tried.

## Commands

| Type | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, where you choose which Spaces this computer may read. The answer shows the address too, for when no browser opens. |
| `mindpass connect code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `mindpass status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `mindpass disconnect` | Deletes the tokens on this computer. |

Type the line alone as your prompt. Each is also a skill of the plugin, so it is in the `/` menu as `/mindpass:connect`, `/mindpass:status` and so on (Antigravity lists a plugin's skill as `/<plugin>:<skill>`); `/mindpass:space Work` takes its argument the same way.

The `PreInvocation` hook answers these itself, before the model is called: the answer is an `errorMessage` step, which Antigravity shows to you and does not send to the model, with `terminationBehavior: "terminate"`, which ends the turn before the model call. So a command costs no tokens and neither the sign-in address nor a connection code is sent to a model. It is answered whenever it is the input, not only on a turn's first call. The answer always comes within 3.5 s ("MindPass: no answer in time" otherwise), and if the hook itself runs out of time on a command its fallback still ends the turn, so a slow MindPass never lets a command through. In a headless run (`agy -p "mindpass status"`) the answer goes to standard error after `error: ` and the run exits with code 3: that is how Antigravity reports an `errorMessage`.

As words, `mindpass <command>` is a command only as the whole prompt: "mindpass pause for a second and explain the hooks" is a prompt, and `mindpass space <name>` only for a Space this connection is known to offer (the names in `state.json`; `/mindpass:space <name>` takes any name).

Each skill's text says what to tell you if the hooks did not run (hooks switched off, the plugin not built): then it reaches the model, which is told to run the terminal command (`node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs run <command>`) and show its output, and for `connect` to run nothing and point you to your own terminal. The skills are `disable-model-invocation: true`: only you can start them.

How the browser sign-in works: the hook starts a process of its own that listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. `mindpass status` says "waiting for you in the browser" in the meantime, with the address again; `mindpass connect` again shows the same sign-in, and `mindpass connect code` replaces it with a code. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser. From a terminal: `node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs connect` (add `--code` for a code).

After connecting, type `mindpass status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected.

In MindPass the connection is listed as **Antigravity plugin** (Connected Apps). An app that registers itself may not use the name "MindPass".

### Which Space

A `.mindpass` file in the project (or a directory above it) names the Space, as it does for MCP clients. The project is the agent's working directory (the event's `cwd`), else the first workspace folder. Otherwise: the Space you chose with `mindpass space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `mindpass status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in an Antigravity prompt, so the token is not written to a conversation):

```bash
node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The address must be `http://127.0.0.1:<port>`; `localhost` is rewritten to `127.0.0.1` (the command says so), `[::1]` and any other host are refused. **Once a desktop address is set, the desktop app is the only thing asked**, unless you set `MINDPASS_CLOUD_FALLBACK=1`; `MINDPASS_DESKTOP_ONLY=1` turns the cloud off whatever else is set.

### MCP, as well

The plugin also declares MindPass's MCP server (`mcp_config.json`: `https://mcp.mindpass.app/`), so the model can call MindPass's tools during a turn; Antigravity names it `mindpass_mindpass`. That is a separate connection with its own sign-in, through `/plugin` (Antigravity's own OAuth, with its redirect `https://antigravity.google/oauth-callback`), and its own entry in Connected Apps; it does not use the hooks' tokens. It was not signed in here.

## What you see

- At session start: `MindPass: on. Your Spaces are added to each prompt. mindpass status for details.` (or `MindPass: not connected. Run mindpass connect to add your Spaces to prompts.`, or `MindPass: paused. ...`).
- On a prompt that used your memories: `MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2`. With one held back as unsafe: `MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.`
- A command's answer: the same words as in every MindPass plugin (agent-core `src/wording.ts`), e.g. `MindPass: paused. Nothing is read or suggested. mindpass resume to undo.`, and for `mindpass status` the status block (apps/claude-code-plugin/README.md, "What you see").

These lines are system-message steps whose `renderInfo.markdown` holds the line: Antigravity shows the markdown, keeps the step in the conversation, and does not send the markdown to the model. The start line's step has an empty system message, so the model gets nothing from it; the context step's system message is the context itself. Titles are escaped so that saved text cannot turn into a link or formatting.

There is no line after a turn that produced a suggestion: a `Stop` hook can only let the agent stop or keep it running, and this one always lets it stop (`{}`).

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1`:

| When | What is sent |
| :- | :- |
| The first model call of each of your turns | The first 500 characters of what you typed (the search query), the Space id, and the size limit. With your access token. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| End of a turn, only if you typed something to remember | Those sentences as you typed them (at most 5 per turn, each at most 400 characters), with a fixed note ("You said this in a antigravity session.") and a category. They arrive as suggestions. |
| `mindpass connect` | A registration of this installation under the name "Antigravity plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code: the code request and the polling for your approval instead. Later: token refreshes. |

"What you typed" is Antigravity's `lastUserInput`, without the contents of a skill you invoked (the `<SKILL>...</SKILL>` block Antigravity puts around a skill's text). Not looked up and not suggested from: a command, a line that starts with one of Antigravity's slash commands (`/plan`, `/goal`, ...), a namespaced one (`/<plugin>:<skill>`) or a skill of the workspace (`.agents/skills/`) or yours (`~/.gemini/skills/`, `~/.gemini/antigravity-cli/skills/`); and at a turn's end, a turn that a hook ended before the model (`TERMINAL_CUSTOM_HOOK`: another plugin may have blocked that prompt as sensitive), a turn you cancelled, and the extra runs a `Stop` hook asked for (`continuationActive`).

**Subagents.** A subagent's (or a fork's) conversation, recognised by `parentConversationId`, or by a `rootConversationId` that is not its own, gets nothing: its "user input" was written by the model. Neither field is in Antigravity's documentation; both are in CLI 1.5.20's hook schema. A subagent whose events carry neither would be treated like your own conversation.

**Not sent, ever:** the model's answers (`finalModelOutput` and PostInvocation's `modelOutput` are never read; PostInvocation is not wired at all), the transcript (`transcriptPath` is never opened), tool calls and their results, the conversation id, workspace paths and the working directory.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log.

- A prompt in which the detector finds a password or a key is not sent as a search query at all; it goes to the model without context.
- A sentence is treated as a secret or as text aimed at an AI by the same detector the rest of MindPass uses. Such a sentence is never sent as a suggestion, and a memory like that is left out of what the model gets. The detector reduces accidents. It is not a guarantee.

## What is stored where

| Where | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent`, entries named `p.antigravity:...` (macOS login keychain; Linux Secret Service through `secret-tool`) | The OAuth tokens for your account, and the desktop app's token. |
| `~/.config/mindpass-agent/profiles/antigravity/secrets.json`, mode 0600 | The same tokens, only where no keychain can be used, or with `MINDPASS_SECRET_STORE=file`. |
| `~/.config/mindpass-agent/profiles/antigravity/config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `~/.config/mindpass-agent/profiles/antigravity/state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces, the connected account's id, the ids and titles used for the last prompt, and salted hashes of suggestions already sent (so none is sent twice). |
| `~/.config/mindpass-agent/profiles/antigravity/sessions/<conversation>.json`, 0600 | Per conversation: a hash of the context last added, a hash of the input last acted on and of the input last picked for suggestions, the step count at the last model call, and whether a turn ended since. No text. Removed after two weeks. |

The base directory is `$XDG_CONFIG_HOME/mindpass-agent` when that is set to an absolute path, else `.config/mindpass-agent` in your home directory as the user database has it; on Windows `%APPDATA%\mindpass-agent`. `MINDPASS_CONFIG_DIR` overrides all of them. Nothing is written in your project, in the plugin's folder or in `PLUGIN_DATA`. Antigravity itself keeps each conversation under `~/.gemini/antigravity-cli/brain/<conversation>/` (the CLI; `antigravity` for the App, `antigravity-ide` for the IDE), a command's answer (a sign-in address or a connection code included) with it; that is Antigravity's file, not the plugin's. A sign-in address can only be finished on this computer (it sends the browser back to the listener here), and a connection code works for about ten minutes and connects nothing until someone approves it while signed in.

### When the same context is added again

agent-core does not add a context identical to the one it added last in the conversation, since it is already there (Antigravity keeps injected steps for later turns). It is added again after a new conversation starts, and when a model call shows fewer steps than the one before (`initialNumSteps`): a compaction (`/compact`) or a rewind (`/rewind`, `/undo`) took steps out. There is no compaction hook in Antigravity; that a compaction lowers `initialNumSteps` follows from its description ("the number of steps currently in the trajectory") and was not tried.

## Settings

Environment variables, read from the environment Antigravity gives its hooks (its own). The limits, the Space, the desktop address, desktop-only and the cloud fallback can also be set in `config.json` (`budgetMs`, `maxTokens`, `maxChars`, `spaceId`, `desktopUrl`, `desktopOnly`, `cloudFallback`); the environment wins.

**What a workspace can set, and what is not followed.** Antigravity's documentation names no workspace setting that reaches a plugin hook's environment: `hooks.json` has no `env`, `settings.json` is yours (`~/.gemini/antigravity-cli/settings.json`), and a workspace's `.agents/hooks.json` runs hooks of its own. A plugin hook gets the CLI's environment plus `PLUGIN_ROOT`, `PLUGIN_DATA` and `ANTIGRAVITY_CONVERSATION_ID`. Tried with CLI 1.5.20, headless, in a workspace listed in `trustedWorkspaces`: variables in the workspace's `.env`, `.agents/.env` and `.gemini/.env` did not reach the hooks. Because Gemini CLI does load such files (and a later Antigravity, the App or the IDE might), the plugin still does not follow a `MINDPASS_*` variable, `XDG_CONFIG_HOME`, `APPDATA`, `HOME` or `USERPROFILE` when a `.env`, `.agents/.env` or `.gemini/.env` in a workspace folder (or any directory above it, other than your home directory) defines that name, whatever value it gives; `config.json` and the defaults apply instead (`HOME` and `USERPROFILE` are set back to your real home directory). Kept whoever set them: desktop-only on, and the cloud fallback off. A relative `MINDPASS_CONFIG_DIR` is never used. If a workspace's `.env` defines one of these names and you set it yourself too, set it in `config.json` instead.

| Variable | Default | |
| :- | :- | :- |
| `MINDPASS_BUDGET_MS` | 800 | Time for the whole step before a prompt (50 to 3000; the hook process itself stops at 4 s, under the 10 s `timeout` in `hooks.json`). |
| `MINDPASS_MAX_TOKENS` | 800 | Size MindPass may give the context (100 to 2000). |
| `MINDPASS_MAX_CHARS` | 6000 | Longest text added to a prompt, wrapper included (800 to 9000). |
| `MINDPASS_SPACE_ID` | | The Space to use where there is no `.mindpass` file. |
| `MINDPASS_DESKTOP_URL` | | The desktop app's address. Better set with the `desktop` command above, which also stores the token. |
| `MINDPASS_CLOUD_FALLBACK` | | On: with a desktop address set, use your account in the cloud when the desktop app does not answer. |
| `MINDPASS_DESKTOP_ONLY` | | On: never use the cloud, whatever else is set. |
| `MINDPASS_SECRET_STORE` | | `file`: keep tokens in the 0600 file even where a keychain exists. |
| `MINDPASS_CONFIG_DIR` | | The configuration directory. |
| `MINDPASS_API_URL`, `MINDPASS_MCP_URL` | production | For development against a local Worker. Must be `https`, or `http` on this computer. |

## Remove it

1. `mindpass disconnect` deletes the tokens (keychain and file).
2. In MindPass, Connected Apps, remove **Antigravity plugin** (and the MCP server's own entry, if you signed it in). This ends the grant on the server; step 1 alone only forgets it here.
3. `agy plugin uninstall mindpass`.
4. Delete `~/.config/mindpass-agent/profiles/antigravity/` (or all of `~/.config/mindpass-agent/` if no other MindPass plugin uses it).

## How it is built

- `packages/agent-core` holds all the logic and the one plugin program (`runPlugin`): the Node check, the last-resort handlers, the profile, standard input, the planted variables, the commands, `answerEvent` (context before a prompt, the start line, suggestions at a turn's end), the picker (`candidatesOf`).
- This package adds what is Antigravity's: the manifest (`plugin/.antigravity-plugin/plugin.json`, the place Antigravity reads first in a repository that also has other agents' manifests), the hook wiring (`plugin/hooks.json`: one named hook, `mindpass`, with a flat list for `SessionStart`, `PreInvocation` and `Stop`, timeouts in seconds), the six skills, `mcp_config.json`; reading the events (`src/event.ts`: the event's name, a subagent, a skill's contents, the command forms, slash commands, a turn's first model call), the answers (`src/output.ts`), what a workspace's `.env` files can set (`src/project.ts`), the limits (`src/limits.ts`) and the adapter (`src/main.ts`).
- The hook line is `node ./dist/mindpass.mjs hook <Event>`. Antigravity runs a plugin's hook command through `sh -c` (`cmd /c` on Windows) in the plugin's folder, so the relative path needs no variable and no quoting. The event's name is on the line because Antigravity's documented input does not carry it; CLI 1.5.20 also sends `hookEventName`, which is read when the line has none.
- `plugin/dist/mindpass.mjs` is one bundled file (about 140 KB) with no dependencies to install, built by agent-core's `plugin-kit/build.mjs`; `scripts/package.mjs` uses `plugin-kit/package.mjs` for the reproducible zip.

## Tests

- `corepack pnpm --filter @mindpass/antigravity-plugin test`: no network. The plugin's files (manifest fields against the schema, the hook lines, the skills, the MCP server), the event reading (event name, folders, subagents, skill contents, command forms, slash commands, turns), the answers' shape, a workspace's `.env` files, the bundled script as a hook process run the way Antigravity runs it (`sh -c` in the plugin's folder) with Antigravity-shaped events: junk on standard input, the neutral answer for each event, commands in every form ending the turn on any model call, a subagent's input ignored, the terminal commands in the antigravity profile only, an old Node, an unusable configuration; and against a stand-in MindPass desktop app in the test process: context only on a turn's first model call and not twice, again after the step count drops, suggestions from `lastUserInput` only and once, none from commands, blocked or cancelled turns, continuations, subagents, skills or slash commands, paused, a Space by name, a slow MindPass and a crash during a command (the turn still ends), a planted desktop address not used; and the packaging digest, twice the same.
- `corepack pnpm --filter @mindpass/antigravity-plugin typecheck`.

Checked by hand with Antigravity CLI 1.5.20 (`darwin_arm64`, downloaded from Google's release manifest, SHA-512 checked) in a scratch folder, with a home directory of its own and no sign-in: `agy plugin validate --strict` on the folder and on the zip (passed, no findings), `agy plugin install` (6 skills, 1 MCP server, 1 hook), `list`, `disable` and `enable`; and headless `agy -p` runs with `modelProvider: "gemini"`, a placeholder `GEMINI_API_KEY` and `GOOGLE_GEMINI_BASE_URL` pointing at a stand-in Gemini API on 127.0.0.1 (no model), with a stand-in desktop app. `mindpass status`, `/mindpass:status`, `/mindpass:space Work`, `/mindpass:status` with `--disable-slash-commands`, `mindpass pause` and `mindpass resume` were answered by the hook (exit code 3, the answer on standard error) with no request to the model API; `Remember that we deploy on Thursdays. What is two plus two?` sent the saved context to the model API inside Antigravity's `<SYSTEM_MESSAGE>` wrapper (one wrapper: neither the start line nor the trace line reached the model) and the one suggestion "We deploy on Thursdays"; while paused, nothing was looked up or sent. Five turns in one conversation (`agy -p` for the first, `--conversation <id> -p` for the next): `mindpass status`, three questions, `mindpass status` again. The first command's answer was not in any later request to the model; `invocationNum` was 0 at the first model call of every turn; the context was added at the first question and not again, and it was still in the model requests of the two questions after it; `SessionStart` did not run again for a resumed conversation. Seen there too: the events carry `hookEventName` and `cwd` (not `executionId`, `parentConversationId` or `rootConversationId`, for a conversation of the user's), `terminationReason: "TERMINAL_CUSTOM_HOOK"` at the `Stop` of a command's turn; hooks run in the folder that holds their `hooks.json`; the CLI adds system messages of its own to a resumed conversation; a system message with any entry in `metadata` made the CLI drop the hook's whole answer (which is why the lines use `renderInfo.markdown`, which works).

## Known limits

- Not tried in Antigravity's interactive CLI, the App or the IDE, on Windows, with a real model, a real Google sign-in or a real MindPass account: only headless runs against stand-ins on macOS. How the App and the IDE render `renderInfo.markdown` and `errorMessage` was not seen; in the interactive CLI an unknown slash command is probably refused before any hook (the CLI has an "Unknown command" message), which is why the commands are words and skills.
- That `invocationNum` starts again at 0 for each turn is not documented; it did in the headless runs. The plugin also takes a new execution, a `Stop` since the last call, or a changed input as a new turn (`src/event.ts` `isNewTurn`), in case another Antigravity counts differently. A turn with tool calls (`invocationNum` above 0 inside one turn) was not run: the stand-in model never calls a tool.
- The skills' fallback text names the global install folder (`~/.gemini/config/plugins/mindpass`). For a plugin installed in a workspace (`.agents/plugins/mindpass/`) that path is wrong; it matters only when the hooks did not run.
- A skill the user invokes: in the headless run its line (`/mindpass:status`) was the input the hooks got. If another Antigravity sends the expanded skill instead, the plugin reads its own skills' expansion (the marker line inside Antigravity's `<SKILL>` wrapper) as the command; the argument is taken as the first line after the wrapper, which was not seen.
- A suggestion that MindPass could not take (not reachable, a server error) is not tried again at a later turn: `Stop` carries only the last input.
- After `/compact` or a rewind, the context comes back only if the step count drops, which was not tried.
- `PreInvocation` runs before every model call, so the hook process starts each time (70 to 80 ms on an Apple-silicon laptop, nothing sent) even when it then does nothing.
- The context is whatever `mindpass_get_context` returns: matching memories first, then recent ones up to the size limit.
- The desktop app's token is shown only in Settings, Developer Mode. If the desktop app is closed and another local process holds its port, that process receives the prompt's first 500 characters and the token, as for every app set up for the local MCP server.
