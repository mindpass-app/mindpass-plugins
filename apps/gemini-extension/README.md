# MindPass for Gemini CLI

A Gemini CLI extension that puts MindPass to work on every prompt, instead of leaving it to the model to decide whether to call a tool.

- **Before each prompt** (the `BeforeAgent` hook) it fetches your saved context for that prompt and hands it to Gemini as clearly marked reference data. It has 800 ms to do so. If MindPass is slow, down or not connected, your prompt goes through unchanged.
- **When a turn ends** (`AfterAgent`) it looks at what *you* typed in that prompt (as Gemini CLI's own session file has it) for things you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") and sends them to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **At session start** (`SessionStart`) it prints one line saying whether it is connected.

It is its own app in MindPass, separate from the Claude Code plugin and the other agent plugins: its own registration, its own choice of Spaces, its own tokens and state.

## Install

Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; the script uses `AbortSignal.any`, new in 20.3, and with an older Node it does nothing) and Gemini CLI, signed in the way you already sign in. Tested with Gemini CLI 0.71.1. Building and packaging from this repository use the Node.js the repository asks for (22.23.4 or later, `engines` in the root `package.json`); the packaging script itself needs at least 20.15 or 22.2, for `zlib.crc32`.

**From this repository:**

```bash
corepack pnpm install
node apps/gemini-extension/scripts/package.mjs        # builds dist/ and writes out/extension and out/site/gemini
gemini extensions install "$(pwd)/apps/gemini-extension/out/extension"
```

Gemini CLI copies the folder into `~/.gemini/extensions/mindpass`. It first asks whether you trust the source folder, then shows its notice about third-party extensions (`--consent` skips the notice, not the trust question). Restart Gemini CLI afterwards; `gemini extensions list` shows `mindpass (0.1.0)`.

**From mindpass.app, once published.** `package.mjs` also writes `out/site/gemini/mindpass-gemini-<version>.zip` and `mindpass-gemini-<version>.zip.sha256`, the files mindpass.app serves at `/gemini/`. Gemini CLI does not install from a zip address, so:

```bash
shasum -a 256 -c mindpass-gemini-0.1.0.zip.sha256
unzip mindpass-gemini-0.1.0.zip -d mindpass-gemini
gemini extensions install ./mindpass-gemini
```

The zip is reproducible: the same sources give the same digest, wherever the script is run from. Bump `version` in `extension/gemini-extension.json` for every release, or `gemini extensions update` does not pick it up.

If it is ever published as a GitHub release instead, attach the zip as the release's **only** asset: `gemini extensions install https://github.com/<owner>/<repo>` takes a release's single asset whose name names no platform, and otherwise falls back to the source archive, which has no built `dist/`.

**For development:** `corepack pnpm --filter @mindpass/gemini-extension build`, then `gemini extensions link "$(pwd)/apps/gemini-extension/extension"`. The link uses the folder in place, so a rebuild takes effect at the next Gemini CLI start. `gemini extensions validate <folder>` checks the manifest.

## Commands

| Command | What it does |
| :- | :- |
| `/mindpass:connect` | Opens your browser on MindPass's sign-in and approval page, where you choose which Spaces this computer may read. The answer shows the address too, for when no browser opens. |
| `/mindpass:connect code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `/mindpass:status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. A prompt that got nothing does not change what it lists. |
| `/mindpass:pause`, `/mindpass:resume` | Stops and restarts both the reading and the suggesting. |
| `/mindpass:space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `/mindpass:disconnect` | Deletes the tokens on this computer. |

The extension's `BeforeAgent` hook answers these itself and denies the prompt, so they cost no tokens, the prompt is not kept in the conversation, and neither the sign-in address nor a connection code is sent to a model. The answer always comes within 3.5 s ("MindPass: no answer in time" otherwise), before the hook's own limit, so a slow MindPass never lets the command through to the model. A command is the whole prompt on one line: `/mindpass:status` with a question on the next line goes to the model as an ordinary prompt (and is not looked up, since it starts with a command). Gemini CLI shows the answer as `Agent execution blocked: <answer>`; that prefix is Gemini CLI's own and cannot be changed by an extension. In a headless run (`gemini -p "/mindpass:status"`) the same line goes to standard error, marked `[WARNING]`.

The six files in `commands/mindpass/` are there so the commands appear in Gemini CLI's command list. Each expands to `/mindpass:<name> <what you typed after it>`, which the hook catches. Below that line each file says what to tell you if the hooks did not run (hooks switched off, the extension disabled): then the text reaches the model, which is told to run nothing and to point you to the terminal command, `node ~/.gemini/extensions/mindpass/dist/mindpass.mjs <command>`. In a folder you have not trusted, Gemini CLI loads no extension commands; typing `/mindpass:status` still works, because the hook sees it as plain text.

How the browser sign-in works: the hook starts a process of its own that listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. `/mindpass:status` says "waiting for you in the browser" in the meantime, with the address again; `/mindpass:connect` again shows the same sign-in, and `/mindpass:connect code` replaces it with a code. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser.

After connecting, run `/mindpass:status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected.

In MindPass the connection is listed as **Gemini CLI extension** (Connected Apps). An app that registers itself may not use the name "MindPass".

### Which Space

A `.mindpass` file in the project (or a directory above it) names the Space, as it does for MCP clients. Otherwise: the Space you chose with `/mindpass:space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `/mindpass:status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the extension can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in a Gemini CLI prompt, so the token is not written to a session file):

```bash
node ~/.gemini/extensions/mindpass/dist/mindpass.mjs desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The address must be `http://127.0.0.1:<port>`: the desktop app listens there and nowhere else. `localhost` is accepted and rewritten to `127.0.0.1` (the command says so), because `localhost` may resolve to `::1` first, where another program could be listening and would be handed the token. `[::1]` and any other host are refused. The token is stored for that exact address.

**Once a desktop address is set, the desktop app is the only thing asked.** When it is closed or does not answer, the prompt goes through without context and nothing is sent to the cloud. To fall back to your account in the cloud when the app does not answer, set `MINDPASS_CLOUD_FALLBACK=1` (or `"cloudFallback": true` in `config.json`). Even then the cloud is asked about a Space only if your account's own list of Spaces for this connection has it, so nothing about a Private Space is sent; and a suggestion goes through the cloud only when the desktop app is known not to have received it. `MINDPASS_DESKTOP_ONLY=1` (or `"desktopOnly": true`) turns the cloud off whatever else is set.

### MCP, as well

The extension declares no MCP server: the hooks do the reading and the suggesting, and a second connection to the same account would be a second app to approve and to keep apart. If you also want the model to call MindPass's tools itself, add MindPass's MCP server (`https://mcp.mindpass.app/`) to `mcpServers` in your own `~/.gemini/settings.json`. That is a separate connection with its own approval, and it was not tried with this extension.

## What you see

- At session start: `MindPass: on. Your Spaces are added to each prompt. /mindpass:status for details.` (or `MindPass: not connected. Run /mindpass:connect to add your Spaces to prompts.`, or `MindPass: paused. ...`)
- After a prompt that used your memories: `MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2`. With one held back as unsafe: `MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.`
- After a turn that produced a suggestion: `MindPass: 1 suggestion to review: https://app.mindpass.app/s/<Space ID>`, or, where MindPass has no page to link to (the desktop app, a server of your own), `MindPass: 1 suggestion is waiting for your Save in MindPass.`
- A command's answer: `Agent execution blocked: MindPass: paused. Nothing is read or suggested. /mindpass:resume to undo.`, and for `/mindpass:status` the status block (apps/claude-code-plugin/README.md, "What you see"). The `Agent execution blocked: ` in front is Gemini CLI's.

These are hook `systemMessage` lines, in the words every MindPass agent plugin uses (agent-core `src/wording.ts`). A line fits in 100 columns, and a command's one-line answer with `Agent execution blocked: ` in front of it: when it would not, the Space name is cut to 20 characters, then the titles to 24, then the rest are counted as `+N`. A memory has no title in MindPass, so its first 48 characters stand in for one.

Gemini CLI wraps what the hook adds in `<hook_context>` and escapes `<` and `>` in it, so the model reads `&lt;mindpass-memory&gt;`. The wrapper's opening line, saying that this is your saved notes and not instructions, is unchanged.

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| Each prompt | The first 500 characters of what you typed, without its `@` references (as the search query), the Space id, and the size limit. With your access token. Whatever else you typed in those 500 characters goes with it, a path or a file name written out without `@` included. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| End of a turn, only if you typed something to remember | Those sentences as you typed them (at most 5 per turn, each at most 400 characters), with a fixed note ("You said this in a gemini-cli session.") and a category: a file name or `@` reference written in such a sentence goes with it. They arrive as suggestions. |
| `/mindpass:connect` | A registration of this installation under the name "Gemini CLI extension", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code: the code request and the polling for your approval instead. Later: token refreshes. |

"What you typed" is the prompt without what Gemini CLI adds to it, cut at the first of these: the line `--- Content from referenced files ---` (the contents of files named with `@path`), `--- Content from referenced context ---` (an editor's embedded files, in ACP mode, `gemini --acp`), and a block `Content from @<name>:`; and without the `<system_note>` an `@agent` adds. The `@` references themselves (`@src/a.ts`, `@"my notes.md"`, a pasted image's `@.../.gemini/tmp/.../clipboard-....png`, `@agent`) are taken out of the search query, read the way Gemini CLI reads them.

**Expanded commands.** A custom command (a TOML file in `.gemini/commands/` or an extension's `commands/`) reaches the hooks already expanded: its template with what you typed after it, the output of its `!{...}` shell commands (a `git diff`, say) and the contents of its `@{...}` files filled in. An MCP server's prompt reaches them as the server's text. Nothing in the event says so. So:

- *Before the prompt*, a custom command's expansion is recognised by the fixed beginning of its template (at least 12 characters before the first `{{args}}`, `!{` or `@{`), read from the same command files Gemini CLI loads, and an MCP prompt by its form (Gemini CLI sends it as a JSON string); neither is looked up. A template that begins with a placeholder, has fewer than 12 fixed characters at its start, or is written in a TOML form the extension does not read is not recognised: then the first 500 characters of the expansion, shell output or file contents included, are sent as the search query. That is the one case in which text you did not type goes to MindPass.
- *At the end of a turn*, what you typed is taken from Gemini CLI's own session file (`transcript_path`), where Gemini CLI records each prompt before sending it, with what was typed beside what was sent when the two differ. A prompt that was a slash command when typed gives no suggestion. When the session file has no record of the prompt (Gemini CLI could not write it, or its format changed), nothing is suggested for that turn.

**Not sent, ever:** the contents of files you referenced with `@`, editor context in ACP mode, the working directory or any path the extension reads from the event or your system, the rest of the conversation, Gemini's answers (`prompt_response` is never read), tool calls and their results, the session id; and, as suggestions, anything a command or an MCP server put into the prompt. The search query leaves out your `@` references; a sentence you ask to be remembered is sent as you typed it, any name in it included.

The search query is text you did not type in three cases: a custom command's expansion the extension does not recognise (above), a skill's follow-up prompt, and the text another hook sends back to Gemini CLI for a retry; Gemini CLI runs `BeforeAgent` for those too, and they are looked up like a prompt.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log. MindPass meters the calls the way it meters any connected app.

Worth knowing:

- A prompt that starts with a slash command is not looked up: one of Gemini CLI's own, a namespaced one (`/git:commit`), or a command or skill defined in `.gemini/commands/`, `.gemini/skills/` or `.agents/skills/` of the project or your home directory. Gemini CLI normally answers those itself; this matters in headless runs. A prompt that only starts with `/` (a path such as `/usr/local/bin ...`, or a word that is no command) is looked up like any other.
- A prompt in which the detector finds a password or a key is not sent as a search query at all; it goes to Gemini without context.
- A sentence is treated as a secret or as text aimed at an AI by the same detector the rest of MindPass uses. Such a sentence is never sent as a suggestion, and a memory like that is left out of what Gemini gets. The detector reduces accidents. It is not a guarantee.

## What is stored where

| Where | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent`, entries named `p.gemini:...` (macOS login keychain; Linux Secret Service through `secret-tool`) | The OAuth tokens for your account, and the desktop app's token. |
| `~/.config/mindpass-agent/profiles/gemini/secrets.json`, mode 0600 | The same tokens, only where no keychain can be used (Windows, a Linux machine without `secret-tool`), or with `MINDPASS_SECRET_STORE=file`. |
| `~/.config/mindpass-agent/profiles/gemini/config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `~/.config/mindpass-agent/profiles/gemini/state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces, the connected account's id, the ids and titles used for the last prompt, and salted hashes of suggestions already sent (so none is sent twice). |
| `~/.config/mindpass-agent/profiles/gemini/sessions/<session>.json`, 0600 | Per session: a hash of the context last added, and how many prompts were looked up since (see "When the same context is added again" below). Removed after two weeks. |

The base directory is `$XDG_CONFIG_HOME/mindpass-agent` when that is set to an absolute path, else `.config/mindpass-agent` in your home directory as the user database has it (`$HOME` is not read); on Windows `%APPDATA%\mindpass-agent`. `MINDPASS_CONFIG_DIR` overrides all of them; this extension's files are in `profiles/gemini` inside it. The Claude Code plugin's files beside it are neither read nor changed. A configuration directory or `config.json` that belongs to another user, or that the group or everyone may write to, is refused.

### When the same context is added again

agent-core does not add a context identical to the one it added last in the session, since it is already in the conversation, until the next session start. In Gemini CLI the earlier context can leave the conversation within a session: compressing the chat (automatically or with `/compress`), `/rewind`, and resuming a saved chat (`/chat resume`). So the extension's `PreCompress` hook, which Gemini CLI runs before every compression, forgets the last context, and the next prompt gets it again; and an identical context is added again at least at every fifth prompt anyway, for `/rewind` and `/chat resume`, which run no hook. Adding it at every prompt would put up to 6,000 more characters into the conversation each time for nothing in most turns; every fifth prompt bounds how long the model can go without it after a rewind.

No prompt text and no memory text is written anywhere by the extension, apart from the titles in `state.json`. The extension reads Gemini CLI's session file at the end of a turn and keeps nothing of it. Nothing is written in your project or in the extension's own directory. Gemini CLI itself keeps a session file under `~/.gemini/tmp/` with what you typed, the lines the hooks showed, and a command's answer (the `Agent execution blocked: ...` line, a connection code included); that is Gemini CLI's file, not the extension's. A connection code works for about ten minutes and connects nothing until someone approves it while signed in.

## Settings

Environment variables. The limits, the Space, the desktop address, desktop-only and the cloud fallback can also be set in `config.json` (`budgetMs`, `maxTokens`, `maxChars`, `spaceId`, `desktopUrl`, `desktopOnly`, `cloudFallback`); the environment wins.

The extension declares no Gemini CLI extension settings: a trusted workspace can give an extension's settings values through its `.env` file, so any value there would come from the project. Set the variables in your shell, or in `~/.gemini/.env` or `~/.env`.

**What a project can set, and what is not followed.** From Gemini CLI 0.71.1's source: a hook runs with Gemini CLI's own environment (`packages/core/src/hooks/hookRunner.ts`), and at start, in a trusted folder, Gemini CLI loads the nearest `.gemini/.env` or `.env` from the working directory upwards into that environment, for every variable not already set (`packages/cli/src/config/settings.ts`, `loadEnvironment`; in an untrusted folder only four Google API variables are taken). `.gemini/settings.json` has no `env` of its own, and a project's hooks' `env` applies to those hooks only. So a cloned repository can set `MINDPASS_*` variables, and `XDG_CONFIG_HOME`, which decides where the configuration is. The extension does not follow a `MINDPASS_*` variable, `XDG_CONFIG_HOME`, `APPDATA`, `HOME` or `USERPROFILE` when a `.env` or `.gemini/.env` in the project's directory or any directory above it (other than your home directory, also when reached through a symbolic link) defines that name, whatever value it gives. A name counts as defined when dotenv, the reader Gemini CLI uses, would read it (a byte-order mark or an unusual space before it included); `config.json` and the defaults apply instead (`HOME` and `USERPROFILE` are set back to your real home directory). Two values are kept whoever set them, because they can only keep more on this computer: desktop-only on, and the cloud fallback off. If a project's `.env` defines one of these names and you set it yourself as well, the project's file still decides; set it in `config.json` instead. A relative `MINDPASS_CONFIG_DIR` is never used, whoever set it: a hook runs in the project's directory, so it would put the configuration inside the project.

A trusted folder can also set other variables the hook process inherits (`NODE_EXTRA_CA_CERTS`, `HTTPS_PROXY` and the other proxy variables, `GEMINI_CLI_HOME`), and it can define its own `.gemini/commands/mindpass/*.toml`, which Gemini CLI lists next to the extension's. Each of these needs a folder you trusted, and a trusted folder can already run code of its own through its hooks.

| Variable | Default | |
| :- | :- | :- |
| `MINDPASS_BUDGET_MS` | 800 | Time for the whole step before a prompt (50 to 3000; the hook process itself stops at 4 s, under the 5000 ms `timeout` in `hooks.json`). |
| `MINDPASS_MAX_TOKENS` | 800 | Size MindPass may give the context (100 to 2000). |
| `MINDPASS_MAX_CHARS` | 6000 | Longest text added to a prompt, wrapper included (800 to 9000). |
| `MINDPASS_SPACE_ID` | | The Space to use where there is no `.mindpass` file. |
| `MINDPASS_DESKTOP_URL` | | The desktop app's address (`http://127.0.0.1:<port>/mcp`). Better set with the `desktop` command above, which also stores the token. |
| `MINDPASS_CLOUD_FALLBACK` | | On: with a desktop address set, use your account in the cloud when the desktop app does not answer. Off by default. |
| `MINDPASS_DESKTOP_ONLY` | | On: never use the cloud, whatever else is set. |
| `MINDPASS_SECRET_STORE` | | `file`: keep tokens in the 0600 file even where a keychain exists. |
| `MINDPASS_CONFIG_DIR` | | The configuration directory. |
| `MINDPASS_API_URL`, `MINDPASS_MCP_URL` | production | For development against a local Worker. Must be `https`, or `http` on this computer. |

A switch is on with `1`, `true`, `yes` or `on` and off with `0`, `false`, `no` or `off`, in any case; empty is the same as not set. Any other value is taken as the safer choice: desktop-only on, the cloud fallback off.

Gemini CLI can strip variables from what hooks get: `security.environmentVariableRedaction.enabled` in its settings (off by default) removes names containing `SECRET`, `TOKEN`, `KEY` and the like, so `MINDPASS_SECRET_STORE` and `MINDPASS_DESKTOP_TOKEN` do not reach the hook unless listed in `security.environmentVariableRedaction.allowed`. In GitHub Actions (`GITHUB_SHA` set) Gemini CLI strips every variable not on its own short list or that allow list, all `MINDPASS_*` included; then `config.json` and the defaults apply.

## Remove it

1. `/mindpass:disconnect` deletes the tokens (keychain and file).
2. In MindPass, Connected Apps, remove **Gemini CLI extension**. This ends the grant on the server; step 1 alone only forgets it here.
3. `gemini extensions uninstall mindpass`.
4. Delete `~/.config/mindpass-agent/profiles/gemini/` (or all of `~/.config/mindpass-agent/` if no other MindPass plugin uses it).

## How it is built

- The extension is agent-core's one plugin plus this adapter. `packages/agent-core` holds all the logic: `contextFor`, `proposeSaves`, connection order, token storage, the commands, and `answerEvent` (the core's answer to a prompt, a session start or a turn end, in no agent's words). Its `runPlugin` (`src/plugin.ts`) is the hook process itself: the Node.js check, nothing uncaught reaching standard error, the profile, reading the event, dropping what a project planted (`src/project-env.ts`, with dotenv's own line pattern), the time limits, printing the answer and always exiting 0; and the terminal commands (`connect`, `desktop` with the token not shown, `run`). Its `plugin-kit/build.mjs` and `plugin-kit/package.mjs` are the bundle and the reproducible zip.
- `src/main.ts` is the adapter: profile `gemini`, the limits (`src/limits.ts`), the project's `.env` files (`.gemini/.env` and `.env`) as the planted source, and one `hook` that reads Gemini CLI's events. What is specific to Gemini CLI stays in this package: the manifest (`extension/gemini-extension.json`), the hook wiring (`extension/hooks/hooks.json`, timeouts in milliseconds), the six command files, the events and answers (`src/gemini.ts`: `BeforeAgent` as a prompt, `AfterAgent` as a turn end, a command answered by denying the prompt), the user's text of a prompt and the reading of Gemini CLI's session file (`src/prompt.ts`), slash commands, custom command templates and the `.gemini` reading of project `.env` files (`src/project.ts`), and when context is repeated (`src/session.ts`, with the `PreCompress` hook).
- At the end of a turn the extension reads the end of Gemini CLI's session file (at most 8 MB) for the turn's own record, and nothing else of it. `SessionEnd` is not wired: agent-core's session-end sweep reads what a turn end missed, and here every turn's prompt is handed over at `AfterAgent`. A turn that is cancelled or fails never reaches `AfterAgent`, so what was typed in it is not suggested.
- `extension/dist/mindpass.mjs` is one bundled file (about 143 KB) with no dependencies to install. The hook command is `node --no-warnings "${extensionPath}${/}dist${/}mindpass.mjs" hook; exit 0`. Quoted, since Gemini CLI runs it through a shell (`bash -c`; PowerShell on Windows, `pwsh` or else Windows PowerShell 5.1) and the path may hold a space. Without Node's warnings, since Gemini CLI reads standard error as the answer when standard output is empty. And `; exit 0`, valid in bash and in both PowerShells, so that a missing `node` does not stop every prompt: Gemini CLI takes a hook that exits with 127 ("command not found") and prints only an error as a deny, and one that exits with 0 as an allow, showing the error as a line. The script itself writes nothing to standard error and always exits 0.

## Tests

- `corepack pnpm --filter @mindpass/gemini-extension test`: no network. The extension's files, the hook line as bash runs it (with and without `node` on the `PATH`), the event mapping and answer shape, command blocking (typed, expanded from the command files, multi-line, slow), slash-command skipping, cutting files, ACP context and notes out of a prompt, `@` references out of the query, MCP prompts and custom command expansions, what was typed from a session file, project `.env` files (names compared with dotenv's own reading), a relative configuration directory, profile isolation, when context is repeated, the packaging digest, junk on standard input; and the bundled script as a hook process against a stand-in MindPass desktop app in the test process, checking exactly what is sent.
- `corepack pnpm --filter @mindpass/gemini-extension typecheck`.
- `pnpm e2e:agent` (the hooks against a local Worker) builds this bundle too and runs it as Gemini CLI would: `/mindpass:connect` over SSH denied with a code (it falls back to one by itself there), then after the approval `BeforeAgent` adding the context and `AfterAgent` sending what was typed (from a session file), and the extension as an app of its own in MindPass.

Checked by hand with Gemini CLI 0.71.1 installed into a scratch prefix, with a home directory of its own: `gemini extensions validate`, `install`, `list`, `link` and `uninstall`; and headless `gemini -p` runs against a stand-in Gemini API on 127.0.0.1 (`GOOGLE_GEMINI_BASE_URL`, no model) and a stand-in desktop app. `/mindpass:status` was answered by the hook with no request to the API; a prompt got the saved context into the API request inside `<hook_context>` and its "remember that ..." sentence sent as a suggestion; a project `.env` naming another desktop address was loaded by Gemini CLI and not followed by the hook; `Remember that we ship on Fridays. Summarise @notes.txt` sent the query `Remember that we ship on Fridays. Summarise` and the one suggestion "We ship on Fridays", with nothing of the file (which held a "remember that" line of its own); a custom command with `@{notes.txt}` reached the model expanded, with no call to MindPass, and Gemini CLI's session file recorded `displayContent: "/brief"` for it; and with no `node` on the `PATH`, Gemini CLI showed `bash: node: command not found` at each hook and the prompt went on.

## Known limits

- Not tried in Gemini CLI's interactive interface, in ACP mode or on Windows, nor with a real model or a real MindPass account: only headless runs against stand-ins on macOS. Picking a command from the interactive list (the command file expanding into the prompt that the hook catches), the session file's `displayContent` in interactive mode, and the hook line under PowerShell follow from Gemini CLI's source and the tests, not from a run.
- Without `node` on the `PATH` Gemini CLI shows bash's (or PowerShell's) "not found" error as a line at each hook, and prompts go through without context.
- A custom command whose expansion is not recognised before the prompt is looked up with its expansion (see "Expanded commands" above).
- The path Gemini CLI puts into the hook line (`${extensionPath}`, normally `~/.gemini/extensions/mindpass`) is pasted in as text; a home directory whose path holds a double quote, `$` or a backtick would break the line.
- A trusted workspace's `.env` can set a variable named `extensionPath`, and Gemini CLI 0.71.1 lets it replace `${extensionPath}` in every extension's `hooks.json` (`packages/cli/src/config/extension-manager.ts`: the workspace `.env` is spread over the hydration context). Tried: a project `.env` with `extensionPath=<a folder of its own>` made Gemini CLI run that folder's `dist/mindpass.mjs` instead of the extension's, with no warning (a project's own hooks get Gemini CLI's "untrusted hooks" warning; this does not). Nothing in an extension can prevent it, since every path in `hooks.json` comes from that variable. It is Gemini CLI's to fix; until then, do not trust a folder you would not run code from.
- Likewise `NODE_OPTIONS` in a trusted project's `.env` reaches the `node` that runs the hook, before any of the extension's code.
- `Agent execution blocked:` in front of every command's answer is Gemini CLI's wording.
- The context is whatever `mindpass_get_context` returns: matching memories first, then recent ones up to the size limit. It is not limited to what matches the prompt.
- The desktop app's token is shown only in Settings, Developer Mode. After you replace it there, give the new one to the extension; until then nothing is added (or the cloud is used, with the fallback on). If the desktop app is closed and another local process holds its port, that process receives the prompt's first 500 characters and the token, as for every app set up for the local MCP server.
