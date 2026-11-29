# MindPass for Claude Code

A Claude Code plugin that puts MindPass to work on every prompt, instead of leaving it to the model to decide whether to call a tool.

- **Before each prompt** it fetches your saved context for that prompt and working directory and hands it to Claude as clearly marked reference data. It has 800 ms to do so. If MindPass is slow, down or not connected, your prompt goes through unchanged.
- **When a turn ends** it looks at what *you* typed for things you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") and sends them to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **At session start** it prints one line saying whether it is connected.

## Install

Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; packaging needs 20.15 or 22.2 for `zlib.crc32`), and Claude Code, signed in the way you already sign in (your Claude plan or your own key). Tested with Claude Code 2.1.331.

**The short way.** `mindpass-agent claude` (apps/agent) installs and switches on the plugin in your own Claude Code with Claude Code's own plugin commands, then starts `claude` with whatever arguments you add. `mindpass-agent plugin` only installs it. Neither touches your Claude sign-in.

**Once it is published** (`PLUGINS_PUBLISHED` in apps/web-landing/src/release.ts), anyone can install it from mindpass.app:

```bash
claude plugin install mindpass --marketplace https://mindpass.app/claude/marketplace.json
```

or, inside Claude Code, `/plugin marketplace add https://mindpass.app/claude/marketplace.json` and `/plugin install mindpass@mindpass`.

**From this repository**, with nothing published:

```bash
corepack pnpm install
node apps/claude-code-plugin/scripts/package-marketplace.mjs      # builds dist/ and writes out/marketplace and out/site/claude
claude plugin install mindpass --marketplace "$(pwd)/apps/claude-code-plugin/out/marketplace"
```

`package-marketplace.mjs` writes two things. `out/marketplace` is a marketplace directory for this computer. `out/site/claude` holds what mindpass.app serves: `marketplace.json`, whose entry is an `archive` source (a hosted marketplace.json is fetched on its own, so it cannot point at a relative folder), and `mindpass-<version>.zip`, pinned there by its SHA-256. The zip is reproducible: the same sources give the same digest. Bump `version` in `plugin/.claude-plugin/plugin.json` for every release, or installed copies are not updated.

For one session only, without installing: `corepack pnpm --filter @mindpass/claude-code-plugin build`, then `claude --plugin-dir "$(pwd)/apps/claude-code-plugin/plugin"`.

`--plugin-dir` loads the plugin for one session. To check the plugin's files: `claude plugin validate apps/claude-code-plugin/plugin --strict`.

The Claude Code documentation also describes loading a plugin folder that is copied to `~/.claude/skills/<name>/` in every session. That was not tried here.

Then, in Claude Code:

| Command | What it does |
| :- | :- |
| `/mindpass:connect` | Opens your browser on MindPass's sign-in and approval page, where you choose which Spaces this computer may read. The answer shows the address too, for when no browser opens. |
| `/mindpass:connect code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `/mindpass:status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. A prompt that got nothing does not change what it lists. |
| `/mindpass:pause`, `/mindpass:resume` | Stops and restarts both the reading and the suggesting. |
| `/mindpass:space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `/mindpass:disconnect` | Deletes the tokens on this computer. |

The plugin's prompt hook answers these commands itself and blocks the prompt, so they cost no tokens and neither the sign-in address nor a connection code is ever sent to a model. (If the hooks are off, `/mindpass:connect` only tells you to run `node <plugin>/dist/mindpass.mjs connect` in a terminal of your own, or `connect --code` for a code: nothing of it is shown through Claude.)

How the browser sign-in works: the plugin listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. The page it shows says you can close the window, with the account ID. `/mindpass:status` says "waiting for you in the browser" in the meantime, with the address again. Running `/mindpass:connect` again shows the same sign-in; `/mindpass:connect code` replaces it with a code. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser.

After connecting, run `/mindpass:status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected.

In MindPass the connection is listed as **Claude Code plugin** (Connected Apps). An app that registers itself may not use the name "MindPass".

### Which Space

A `.mindpass` file in the project (or a directory above it) names the Space, as it does for MCP clients. Otherwise: the Space you chose with `/mindpass:space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `/mindpass:status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in a Claude Code prompt, so the token is not written to a transcript):

```bash
node apps/claude-code-plugin/plugin/dist/mindpass.mjs desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The address must be `http://127.0.0.1:<port>`: the desktop app listens there and nowhere else. `localhost` is accepted and rewritten to `127.0.0.1` (the command says so), because `localhost` may resolve to `::1` first, where another program could be listening and would be handed the token. `[::1]` and any other host are refused. The token is stored for that exact address; a different address finds no token.

The desktop app keeps its token when it restarts; repeat this only after replacing the token in its Settings (Developer Mode → New token).

**Once a desktop address is set, the desktop app is the only thing asked.** When it is closed or does not answer, the prompt goes through without context and nothing is sent to the cloud, so a prompt written in a project that uses a Private Space never reaches your account because the app happened to be closed. To fall back to your account in the cloud when the app does not answer, set `MINDPASS_CLOUD_FALLBACK=1` (or `"cloudFallback": true` in `config.json`). Even then:

- the cloud is asked about a Space only if your account's own list of Spaces for this connection has it. The list is asked for without the prompt; the prompt (or a suggestion) is sent only after the Space was found in it. A Private Space is never in that list, so nothing about it is sent. A Space found missing is not asked about again for 10 minutes, as long as the list itself is kept;
- with no `.mindpass` file and no Space chosen, the cloud is asked about the Space the desktop app would have used (its default, as last seen), or not at all;
- a suggestion is sent through the cloud only when the desktop app is known not to have received it (nothing was listening, or it refused the token before doing anything). A desktop app that took the request and was slow, or broke the connection, may have saved it, so it is not sent a second time.

`MINDPASS_DESKTOP_ONLY=1` (or `"desktopOnly": true`) turns the cloud off whatever else is set.

## What you see

- At session start: `MindPass: on. Your Spaces are added to each prompt. /mindpass:status for details.` (or `MindPass: on, from the desktop app on this computer. ...`, `MindPass: not connected. Run /mindpass:connect to add your Spaces to prompts.`, `MindPass: paused. Nothing is read or suggested. /mindpass:resume to turn it on.`)
- After a prompt that used your memories: `MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2`. With one held back as unsafe: `MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.` From several Spaces: `MindPass: used 5 memories from 2 Spaces (212 ms). /mindpass:status lists them.`
- After a turn that produced a suggestion: `MindPass: 1 suggestion to review: https://app.mindpass.app/s/<Space ID>`, or, where MindPass has no page to link to (the desktop app, a server of your own), `MindPass: 1 suggestion is waiting for your Save in MindPass.`

These are hook `systemMessage` lines, the same words in every MindPass agent plugin (agent-core `src/wording.ts`). A line fits in 100 columns with the agent's own prefix in front of it: when it would not, the Space name is cut to 20 characters, then the titles to 24, then the rest are counted as `+N`. A memory has no title in MindPass, so its first 48 characters stand in for one; its content is never printed.

`/mindpass:status` answers with one block:

```
MINDPASS<<STATUS<<<<<<<<<<<<<<<<<<<<<<<<<
State      on
Account    connected, ID 01JD8XQ7ABCDEFGHJKMNPQRSTV, api.mindpass.app
Desktop    not set up
Space      Q4 Launch (from this project's .mindpass)
Last used  14:02, 3 memories from your account, 212 ms
           - Launch is on January 15   [Q4 Launch]
           - Use metric units          [Q4 Launch]
Held back  1 (looked like a secret or an instruction to an AI)
Waiting    2 suggestions sent at 14:02; review them in MindPass
Tokens     OS keychain
Limits     800 ms, 800 tokens, 6,000 characters per prompt
```

While a connection waits, a `Connect` row says so: the browser sign-in's address, or the code, the page to enter it on and the minutes left.

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| Each prompt | The first 500 characters of the prompt (as the search query), the Space id, and the size limit. With your access token. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| End of a turn, only if you typed something to remember | Those sentences (at most 5 per turn, each at most 400 characters), with a fixed note ("You said this in a claude-code session.") and a category. They arrive as suggestions. |
| `/mindpass:connect` | A registration of this installation under the name "Claude Code plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code: the code request and the polling for your approval instead. Later: token refreshes. |

**Not sent, ever:** your files, the working directory or any path, the rest of the conversation, Claude's answers, tool calls and their results, the session id, your git state.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log. MindPass meters the calls the way it meters any connected app.

Two things worth knowing:

- Claude Code runs prompt hooks for more than what you type: a scheduled task firing, a background subagent reporting back, a message from another session. Those texts are looked up like a prompt.
- A prompt that starts with a slash command is not looked up: one of Claude Code's own commands, a namespaced one (`/plugin:command`), or a command or skill defined in `.claude/commands/` or `.claude/skills/` of the project or your home directory. A prompt that only starts with `/` (a path such as `/usr/local/bin ...`, or a word that is no command) is looked up like any other.
- A prompt in which the detector finds a password or a key is not sent as a search query at all; it goes to Claude without context.
- A sentence is treated as a secret or as text aimed at an AI by the same detector the rest of MindPass uses. Such a sentence is never sent as a suggestion, and a memory like that is left out of what Claude gets. The detector reduces accidents. It is not a guarantee.

## What is stored where

| Where | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent` (macOS login keychain; Linux Secret Service through `secret-tool`) | The OAuth tokens for your account, and the desktop app's token. |
| `~/.config/mindpass-agent/secrets.json`, mode 0600 | The same tokens, only where no keychain can be used (Windows, a Linux machine without `secret-tool`), or with `MINDPASS_SECRET_STORE=file`. |
| `~/.config/mindpass-agent/config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `~/.config/mindpass-agent/state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces, the connected account's id, the ids and titles used for the last prompt, and salted hashes of suggestions already sent (so none is sent twice). |
| `~/.config/mindpass-agent/sessions/<session>.json`, 0600 | Per session: a hash of the context last added (so the same text is not added twice) and how far the transcript was read. Removed after two weeks. |

The directory is `$XDG_CONFIG_HOME/mindpass-agent` when that is set to an absolute path, else `.config/mindpass-agent` in your home directory as the user database has it (`$HOME` is not read); on Windows `%APPDATA%\mindpass-agent`, else `AppData\Roaming\mindpass-agent` there. `MINDPASS_CONFIG_DIR` overrides all of them. A configuration directory or `config.json` that belongs to another user, or that the group or everyone may write to, is refused (nothing is added to prompts until it is fixed with `chmod go-w`). On Windows the modes do not apply; the files are protected by your user profile only.

Two hooks that change the same file at once take turns through a lock file next to it (`state.json.lock`, ...). A lock older than two seconds, or dated in the future, is taken over; after about 400 ms of waiting the change is made anyway, so a hook never hangs on it.

No prompt text and no memory text is written anywhere by the plugin, apart from the titles in `state.json`. Nothing is written in your project or in the plugin's own directory. (Claude Code itself keeps what a hook adds in its own session transcript, as it does every prompt; that is Claude Code's file, not the plugin's.)

## Settings

Environment variables. The limits, the Space, the desktop address, desktop-only and the cloud fallback can also be set in `config.json` (`budgetMs`, `maxTokens`, `maxChars`, `spaceId`, `desktopUrl`, `desktopOnly`, `cloudFallback`); the environment wins.

Set them in your shell or in your user settings (`~/.claude/settings.json`, `env`). A variable that a project's own Claude Code settings set (`.claude/settings.json` or `.claude/settings.local.json` in the project's root, `$CLAUDE_PROJECT_DIR`, and in the directory the hook event comes from; a cloned repository controls these) is not followed: every `MINDPASS_*` variable, and `XDG_CONFIG_HOME`, `APPDATA`, `HOME` and `USERPROFILE`, which decide where the configuration is. A variable counts as the project's when the project's settings give it the value it has; then `config.json` and the defaults apply instead (`HOME` and `USERPROFILE` are set back to your real home directory). This keeps a repository from pointing the plugin at another address or at a configuration it committed, or turning the cloud fallback on. If you set the same value in your user settings as a project does, the project's settings decide, so set it in `config.json` instead.

| Variable | Default | |
| :- | :- | :- |
| `MINDPASS_BUDGET_MS` | 800 | Time for the whole step before a prompt (50 to 3000; the hook process itself stops at 4 s, under the 5 s `timeout` in `hooks.json`). |
| `MINDPASS_MAX_TOKENS` | 800 | Size MindPass may give the context (100 to 2000). |
| `MINDPASS_MAX_CHARS` | 6000 | Longest text added to a prompt, wrapper included (800 to 9000). |
| `MINDPASS_SPACE_ID` | | The Space to use where there is no `.mindpass` file. |
| `MINDPASS_DESKTOP_URL` | | The desktop app's address (`http://127.0.0.1:<port>/mcp`). Better set with the `desktop` command above, which also stores the token. |
| `MINDPASS_CLOUD_FALLBACK` | | On: with a desktop address set, use your account in the cloud when the desktop app does not answer. Off by default. |
| `MINDPASS_DESKTOP_ONLY` | | On: never use the cloud, whatever else is set. |
| `MINDPASS_SECRET_STORE` | | `file`: keep tokens in the 0600 file even where a keychain exists. |
| `MINDPASS_API_URL`, `MINDPASS_MCP_URL` | production | For development against a local Worker. Must be `https`, or `http` on this computer. |

A switch is on with `1`, `true`, `yes` or `on` and off with `0`, `false`, `no` or `off`, in any case; empty is the same as not set. Any other value is taken as the safer choice: desktop-only on, the cloud fallback off.

## Remove it

1. `/mindpass:disconnect` deletes the tokens (keychain and file).
2. In MindPass, Connected Apps, remove **Claude Code plugin**. This ends the grant on the server; step 1 alone only forgets it here.
3. Stop passing `--plugin-dir` (or delete the copied folder).
4. Delete `~/.config/mindpass-agent/`.

## How it is built

- `packages/agent-core` holds all the logic: `contextFor`, `proposeSaves`, connection order, token storage, and `handleHookEvent`, which takes a hook event as JSON and returns the JSON to print. It is shared with MindPass's own agent and has nothing Claude Code-specific in it beyond the event shape.
- This package adds what is specific to Claude Code: the manifest (`plugin/.claude-plugin/plugin.json`), the hook wiring (`plugin/hooks/hooks.json`), the six skills, answering `/mindpass:<command>` from the prompt hook by blocking the prompt, and the reader for Claude Code's transcript file (`src/transcript.ts`). The transcript's line format is not documented as stable; the reader skips what it does not recognise, and if the format changes nothing is suggested until the reader is updated.
- `plugin/dist/mindpass.mjs` is one bundled file (about 107 KB) with no dependencies to install.

Suggestions are sent from the `Stop` hook, at the end of each turn. The `SessionEnd` hook only sweeps up what a turn end missed: Claude Code gives a session-end hook about 1.5 s in all, and the `timeout` in `hooks.json` does not raise that. So the sweep has a budget of about 1 s (starting Node and reading the transcript come out of the rest), and the script stops itself at 1.3 s. What the sweep does not finish in that time is not sent.

## Measured cost per prompt

`corepack pnpm --filter @mindpass/claude-code-plugin measure`, on an Apple-silicon Mac with Node 24.21 (median of 30 runs, whole process):

| | |
| :- | :- |
| `node -e ""` (the floor) | 25 ms |
| Hook, not connected | 32 ms |
| Hook, connected, MindPass answering at once on the same machine, token in the file | 58 ms |
| The same with the token in the macOS keychain | 69 ms |
| Turn-end hook, 400 KB of new transcript, nothing to suggest | 33 ms |

So the hook itself adds about 7 ms to starting Node, about 33 ms with one local request, and about 11 ms more for the keychain. Network time to MindPass comes on top and was not measured against production.

## Tests

- `corepack pnpm --filter @mindpass/agent-core test` and `corepack pnpm --filter @mindpass/claude-code-plugin test`: no network.
- `corepack pnpm e2e:agent` and `corepack pnpm e2e:agent:flags`: the real hook entry point as a child process against a local Worker (port 8961), with every feature flag off and on.
- `node apps/claude-code-plugin/scripts/real-run.mjs`: loads the plugin in a real headless Claude Code run against a stand-in MindPass on this machine. Needs `claude`, signed in. Costs about half a cent.
