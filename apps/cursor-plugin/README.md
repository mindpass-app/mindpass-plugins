# MindPass for Cursor

A Cursor plugin, for the desktop app and the `agent` CLI, that brings your MindPass memory into Cursor's chats without waiting for the model to decide to look.

- **When a chat starts** it fetches your saved context and adds it to the chat as clearly marked reference data. The lookup searches for the name of the workspace folder (`my-app`), so notes that mention the project come first, then your pinned and most recent ones. It has 800 ms. If MindPass is slow, down or not connected, the chat starts as it would have.
- **During the chat** the plugin's MindPass MCP server gives the agent the MindPass tools (`mindpass_get_context`, `mindpass_search`, ...), so it can look up more when a question needs it. This is a second connection, which Cursor signs in to itself (see [Two connections](#two-connections)).
- **When a turn ends** it sends what *you* typed and asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **Commands** are typed in the chat box as plain text, `mindpass status`. The plugin answers them itself and the line never reaches the model.

## The limit to know about

In Claude Code, the MindPass plugin adds the notes that match each prompt, right before that prompt. **Cursor's hooks cannot do that.** The hook that runs before a prompt (`beforeSubmitPrompt`) can only let the prompt through or stop it; it cannot add text. The only hook that can add context is the one at the start of a chat (`sessionStart`), and what it adds is added once.

So in Cursor:

- your notes are added **once, when a chat starts**, picked by the folder's name and not by your question;
- for anything else, the agent has to **call the MindPass MCP tools** itself. The rule the plugin ships (`rules/mindpass.mdc`) tells it that it can, but whether it does is up to the model, as with any MCP server;
- Cursor runs the session-start hook without waiting for it ("fire-and-forget"), and the documentation says the app "waits only a short time for hooks to load before it sends a prompt". A first prompt sent the moment a chat opens may go out before the notes are there. This was not measured (see [What was not verified](#what-was-not-verified)).

## Install

Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`; with an older one they do nothing), and Cursor with plugins (desktop app or the `agent` CLI). Cursor was not installed or run while this was built: everything below follows Cursor's documentation as of November 2026.

Build the plugin first, with the Node.js this repository asks for (22.23.4 or later, `engines` in the root `package.json`; the packaging script itself needs at least 20.15 or 22.2, for `zlib.crc32`):

```bash
corepack pnpm install
node apps/cursor-plugin/scripts/package.mjs      # builds dist/ and writes out/marketplace, out/local and out/site/cursor
```

**On this computer (local plugin).** Copy the plugin folder to Cursor's local plugins folder, then restart Cursor or run **Developer: Reload Window**:

```bash
mkdir -p ~/.cursor/plugins/local
cp -R apps/cursor-plugin/out/local/mindpass ~/.cursor/plugins/local/mindpass
```

Cursor's documentation says local plugins load in the editor, the CLI and on self-hosted workers. On Cursor Enterprise, **Allow Local Plugin Imports** is off by default and an admin has to turn it on.

**For a team (team marketplace).** `out/marketplace` holds what a marketplace repository needs: `.cursor-plugin/marketplace.json` at its root and the plugin, built, in `plugins/mindpass`. Push those files to a Git repository (GitHub, GitLab, Bitbucket or Azure DevOps), then in the Cursor dashboard: **Plugins & MCPs → Add Marketplace → Import from Repo**. Members install it from **Customize**.

**For everyone (Cursor Marketplace).** Not published. Cursor reviews every marketplace plugin and every update by hand (cursor.com/marketplace/publish), and marketplace plugins must be open source; this package is `UNLICENSED` today.

**As a download.** `out/site/cursor` holds `mindpass-cursor-<version>.zip` and its SHA-256 (`.sha256`, the format `sha256sum -c` reads), for mindpass.app to serve; unzip it into `~/.cursor/plugins/local/mindpass`. The zip is reproducible: the same sources give the same digest. Nothing on mindpass.app links to it yet. Bump `version` in `plugin/.cursor-plugin/plugin.json` for every release.

Then, in a Cursor chat:

| Type | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, where you choose which Spaces this computer may read. The answer shows the address too, for when no browser opens. |
| `mindpass connect code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `mindpass status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories added when the last chat started (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. The limits are per chat start. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `mindpass disconnect` | Deletes the tokens on this computer. |

Each line is a command only when it is the whole message: `mindpass status` is answered, "mindpass status shows what?" goes to the model. Only `connect` (`mindpass connect code`) and `space` take a word after them; `space` only `default`, a Space id, or the exact name of a Space this connection is already known to offer (the list remembered from MindPass, any case): `mindpass space Work` is answered, "mindpass space names can include emoji" goes to the model. For a Space the plugin has not seen yet, run `mindpass space` first, which asks MindPass for the list. `/mindpass:status` works too, if Cursor passes an unknown slash command to the hook as text (its documentation does not say). The plugin also ships these as slash commands (`/mindpass-status`, ...): their text is the same line, so the hook answers whichever of the two Cursor hands it.

The answer appears as the message Cursor shows when a hook stops a prompt. Nothing is sent to the model, so a command costs no tokens and neither the sign-in address nor a connection code reaches one.

How the browser sign-in works: the hook starts a process of its own that listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes. `mindpass status` says "waiting for you in the browser" in the meantime, with the address again; `mindpass connect` again shows the same sign-in, and `mindpass connect code` replaces it with a code. `MINDPASS_OPEN_BROWSER=0` shows the address without starting a browser.

After connecting, run `mindpass status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected.

The same commands work in a terminal, which is also the way to connect if the hooks are off: `node ~/.cursor/plugins/local/mindpass/dist/mindpass.mjs connect` (through the browser; add `--code` for a code; or `status`, `pause`, ...).

In MindPass this connection is listed as **Cursor plugin** (Connected Apps). An app that registers itself may not use the name "MindPass".

### Two connections

The plugin connects to MindPass twice, and each connection is its own app in your MindPass account, with its own Spaces:

1. **The hooks** (context at chat start, suggestions, the commands) use the connection you make with `mindpass connect`, listed as **Cursor plugin**. It is separate from the Claude Code plugin's: its files are under `profiles/cursor` in the configuration directory and its keychain entries carry the profile's name, so you choose what each agent may read.
2. **The MCP server** (`mcp.json` in the plugin, `https://mcp.mindpass.app/`) is Cursor's own connection. Cursor signs in with OAuth the way it does for any remote MCP server: it registers itself as a public client and asks you to approve it in MindPass. It is listed under the name Cursor gives itself. The CLI signs in with `agent mcp login mindpass`. Cursor asks before running an MCP tool unless you allow it.

The MCP server is part of the plugin, not a later step, because in Cursor it is the only way your notes can reach a chat after it has started. If you already added MindPass to `~/.cursor/mcp.json` by hand, you now have it twice: remove that entry, or turn the plugin's server off in **Customize**. If you do not want the agent to call MindPass at all, turn the plugin's server off; the hooks keep working.

### Which Space

A `.mindpass` file in the workspace folder (or a directory above it) names the Space, as it does for MCP clients. Otherwise: the Space you chose with `mindpass space`, else the Space you marked as this app's default in MindPass, else the only Space you allowed. With several Spaces and none chosen, nothing is added and `mindpass status` says so. In a workspace with several folders, the first one counts.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. In a terminal (not in a Cursor chat, so the token is not written to a transcript):

```bash
node ~/.cursor/plugins/local/mindpass/dist/mindpass.mjs desktop http://127.0.0.1:<port>/mcp
# paste the token from MindPass, Settings, Developer Mode; it is not shown
```

The rules are the Claude Code plugin's (apps/claude-code-plugin/README.md, "With the desktop app"): the address must be `http://127.0.0.1:<port>` (`localhost` is rewritten to it); once a desktop address is set, the desktop app is the only thing asked unless `MINDPASS_CLOUD_FALLBACK=1`; a Private Space is never asked about in the cloud; `MINDPASS_DESKTOP_ONLY=1` turns the cloud off. The plugin's MCP server always talks to the cloud: to keep a Private Space's project off the cloud entirely, turn that server off in **Customize**.

### If you also have the MindPass Claude Code plugin

Cursor imports Claude Code configuration when **Third-Party Imports** ("Include Third-Party Plugins, Skills, and Other Configs", on by default) is on. Its documentation names the hooks in `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json`; the Claude Code plugin's hooks are in the plugin's own `hooks/hooks.json`, not in those files, so they are not among them. Cursor users report that Claude Code plugins themselves show up as "Imported" plugins with their skills and MCP servers; whether their hooks run is not documented. If you see a second MindPass under **Settings → Plugins** marked Imported, turn it off: this plugin does what it would, in Cursor's terms.

## What you see

Cursor's hooks have no status line: a session-start hook's message is "accepted but not enforced", and a turn-end hook can only make Cursor send another message, which this plugin never does. So:

- the memories added are not shown; `mindpass status` is the trace: it lists the titles of what was added when the last chat started (`Last used  14:02, 3 memories from your account, 212 ms`), and its limits are per chat start;
- a suggestion sent at a turn's end is not announced; it waits in MindPass for your Save, and `mindpass status` counts the last batch (`Waiting    2 suggestions sent at 14:02; review them in MindPass`);
- the commands answer in the message Cursor shows for a stopped prompt, in the words every MindPass agent plugin uses (agent-core `src/wording.ts`): `MindPass: paused. Nothing is read or suggested. mindpass resume to undo.`, and for `mindpass status` the status block (apps/claude-code-plugin/README.md, "What you see").

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), from the hooks, only when you connected an account, and, once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| A chat starts | The name of the workspace folder, as the search query: the last part of its path only (`my-app`), never the path, and nothing when the folder is your home directory or a disk's root. The Space id and the size limit. With your access token. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| A turn ends, only if you typed something to remember | Those sentences (at most 5 per request, each at most 400 characters), with a fixed note ("You said this in a cursor session.") and a category. They arrive as suggestions. |
| `mindpass connect` | A registration of this installation under the name "Cursor plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With a code: the code request and the polling for your approval instead. Later: token refreshes. |

**Not sent by the hooks, ever:** your prompts (unlike the Claude Code plugin, which searches with the first 500 characters of each prompt; here the prompt is read only for what you asked to be remembered), your e-mail address (Cursor gives every hook `user_email`; it is dropped as soon as the event is read), your files, the attachments, paths, the rest of the conversation, the model's answers, tool calls and their results, the chat's id.

**Through the MCP server**, Cursor sends what the agent puts in a tool call, as it does for any MCP server. That is Cursor's connection, not the plugin's code.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the hooks' requests, to this computer only.

**Nothing else.** There is no telemetry and no log. MindPass meters the calls the way it meters any connected app.

- A sentence is treated as a secret or as text aimed at an AI by the same detector the rest of MindPass uses. Such a sentence is never kept or sent as a suggestion, and a memory like that is left out of what the chat gets. The detector reduces accidents. It is not a guarantee.
- A folder name in which the detector finds a key is not sent.

## What is stored where

The configuration directory is the Claude Code plugin's (`~/.config/mindpass-agent`, or `$XDG_CONFIG_HOME/mindpass-agent`, or `%APPDATA%\mindpass-agent`; `MINDPASS_CONFIG_DIR` overrides it), and this plugin keeps everything in `profiles/cursor` inside it:

| Where (files: in `profiles/cursor`) | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent` (macOS login keychain; Linux Secret Service through `secret-tool`), entries named for this profile | The OAuth tokens for your account, and the desktop app's token. Never the Claude Code plugin's entries. |
| `secrets.json`, mode 0600 | The same tokens, only where no keychain can be used (Windows, a Linux machine without `secret-tool`), or with `MINDPASS_SECRET_STORE=file`. |
| `config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `state.json`, 0600 | Pause switch, the names and ids of your allowed Spaces (and the ids of Spaces looked for and not found, for 10 minutes), the connected account's id, while a connection is being made the sign-in address waiting in the browser or the code to enter and the page to enter it on, the ids and titles of what was last added to a chat, the number of suggestions last sent, and salted hashes of suggestions already sent (so none is sent twice). |
| `sessions/<chat>.json`, 0600 | **The sentences picked for a suggestion, until they are sent.** See below. |

**Typed text on disk.** Cursor's turn-end hook carries no prompt, and the layout of Cursor's transcript file is not documented, so the sentences to suggest are picked when you send the prompt and held until the turn ends. Only what the picker keeps is written: a sentence you asked to be remembered, or a standing preference or decision, each at most 400 characters, never one in which the detector finds a secret, with the time it was kept; at most 10 per chat (the oldest dropped first), each for at most a day. The rest of the prompt is not written anywhere. The sentences are removed from the file when they are sent. They are kept for the next turn's end only when the failure may pass (MindPass or the desktop app not reachable, a server error, no answer in time); when it will not (no Space can be chosen, a token refused), they are dropped. When the chat ends the file is deleted, a turn end with MindPass paused or no connection in use deletes it too, and every turn end and chat start deletes any file not touched for a day, whatever it holds. `mindpass disconnect` deletes them all. Nothing is written while MindPass is paused or not connected. This is the one place the plugin writes something you typed; the Claude Code plugin writes none.

No other prompt text and no memory text is written anywhere by the plugin, apart from the titles in `state.json`. Nothing is written in your workspace or in the plugin's folder. Cursor keeps its own records: a hook's output may appear in Cursor's hook logs (the documentation says a session-end response "is logged"), and what the session-start hook adds is part of the chat. Those are Cursor's files, not the plugin's.

## Settings

The environment variables and `config.json` keys are the Claude Code plugin's (apps/claude-code-plugin/README.md, "Settings"): `MINDPASS_BUDGET_MS` (800, 50 to 3000), `MINDPASS_MAX_TOKENS`, `MINDPASS_MAX_CHARS`, `MINDPASS_SPACE_ID`, `MINDPASS_DESKTOP_URL`, `MINDPASS_CLOUD_FALLBACK`, `MINDPASS_DESKTOP_ONLY`, `MINDPASS_SECRET_STORE`, `MINDPASS_API_URL`, `MINDPASS_MCP_URL`. The budget applies to the lookup at chat start; the hook process stops itself at 4 s, under the 5 s `timeout` in `hooks.json`.

Cursor starts hooks with the environment it was started with, so set the variables in your shell profile, or in `config.json`, which works however Cursor was started.

**What a workspace can set, and what is followed.**

- A workspace's Claude Code settings (`.claude/settings.json` and `.claude/settings.local.json` in any of its folders, which Cursor imports): any `MINDPASS_*` variable, `XDG_CONFIG_HOME`, `APPDATA`, `HOME` and `USERPROFILE` set there are not followed, as in the Claude Code plugin. Cursor's documentation does not say whether it applies those files' `env` to hooks; the plugin assumes it may.
- A workspace's own hooks (`.cursor/hooks.json`) can hand variables to every later hook in the chat (a session-start hook's `env`). Such hooks run only in a workspace you trusted, and each one is a command that runs as you: whatever it could point the plugin at, it could do itself. The plugin does not try to tell those variables apart. Trust a workspace only as far as you would run its code.
- A workspace's `.mindpass` file names a Space, which is used only if this connection lists it (a Space shared with this app).

## Remove it

1. `mindpass disconnect` deletes the tokens.
2. In MindPass, Connected Apps, remove **Cursor plugin**, and the entry Cursor's MCP sign-in made. This ends the grants on the server; step 1 alone only forgets them here.
3. Uninstall the plugin in **Customize** (or delete `~/.cursor/plugins/local/mindpass`).
4. Delete `profiles/cursor` in the configuration directory (`~/.config/mindpass-agent/profiles/cursor`).

## How it is built

- This plugin is agent-core's one plugin plus a Cursor adapter. agent-core (`packages/agent-core`) holds the logic, shared with the plugins for Claude Code and other agents and with MindPass's own agent: `contextFor` and `proposeSaves`, the picker, the commands, connection order and token storage, and the plugin kit. The kit's `runPlugin` (`src/plugin.ts`) is the hook process (the Node.js check, the last-resort error handling, the profile, reading the event, dropping what a project planted, the time limit, exit code 0 and nothing on standard error, the `node -e` start) and the terminal commands (`connect`, `desktop` with a hidden token, `run`); `answerEvent` gives the session-start context; the kept-candidate store (`src/pending.ts`) holds the picked sentences; `project-env.ts` drops what a project's Claude Code settings set; `plugin-kit/build.mjs` and `plugin-kit/package.mjs` are the one esbuild configuration and the one reproducible zip writer.
- The adapter, `src/main.ts`, is what is specific to Cursor: the four events and their answers (the answer that changes nothing for each, `additional_context` at the chat start looked up by the folder name, `continue: false` with a `user_message` for a command), reading Cursor's event (`src/event.ts`, which drops everything but the event's name, the chat id, the workspace folders and the prompt), the command forms Cursor's chat box needs (`src/commands.ts`: `mindpass <command>`, `/mindpass:<command>`, `/mindpass-<command>`), the retry of suggestions only after a failure that may pass, and deleting a chat's file at its end and after a day (`src/pending.ts`). The plugin's files are the manifest (`plugin/.cursor-plugin/plugin.json`), the hook wiring (`plugin/hooks/hooks.json`, the four events to one script), the rule, the slash commands and the MCP server entry.
- `plugin/dist/mindpass.mjs` is one bundled file (about 140 KB) with no dependencies to install.
- The hook command is `node -e "import(require('url').pathToFileURL(process.env.CURSOR_PLUGIN_ROOT+'/dist/mindpass.mjs')).catch(()=>{})" hook`. Cursor runs plugin hooks from the plugin's folder but turn-end hooks from the workspace root, so the path cannot be relative; `CURSOR_PLUGIN_ROOT` is set for plugin hooks. Node reads the variable itself, so no shell has to expand it: Cursor's documentation says it expands `${CURSOR_PLUGIN_ROOT}` in MCP configuration, not in hook commands, and on Windows hook commands run through PowerShell, which does not read `${CURSOR_PLUGIN_ROOT}` as an environment variable. The one quoted argument holds no `$` and no double quote, so sh and PowerShell pass it to Node unchanged. Without the variable the command does nothing and exits 0.
- Every hook prints an answer that changes nothing when there is nothing to do (`{"continue":true}` before a prompt, `{}` otherwise), exits 0 and writes nothing to standard error. Input that is not one of the four events gets no answer. No hook is `failClosed`: one that breaks lets the chat go on.

## What was not verified

Cursor is not installed on the machine this was built on. Checked: the files against Cursor's documentation (hooks, plugins reference, MCP, CLI changelog, fetched 2026-11-29), and the bundled script run as a hook process with the documented event fields. Not checked against a running Cursor:

- that Cursor loads the plugin from `~/.cursor/plugins/local`, accepts this `plugin.json` (a PNG logo, explicit component paths) and runs its hooks, in the app and in the `agent` CLI;
- the hook command on Windows. It is run here through `sh -c` (as Cursor runs it on macOS and Linux); it is written to read the same in PowerShell, but no PowerShell was available to try it;
- whether `additional_context` arrives in time for a chat's first prompt;
- whether a typed `/mindpass:status`, or a plugin slash command, reaches `beforeSubmitPrompt` as the name or as the command's text (both are handled);
- the MCP sign-in of Cursor against MindPass from inside a plugin (MindPass's own setup instructions for `~/.cursor/mcp.json` are the same server and address);
- how Cursor treats an imported MindPass Claude Code plugin.

## Tests

- `corepack pnpm --filter @mindpass/cursor-plugin test`: no network. The plugin's files, the commands, the event mapping, the held sentences on disk, and the bundled script run as a hook process, against a stand-in desktop app on 127.0.0.1 where MindPass has to answer.
- `corepack pnpm --filter @mindpass/cursor-plugin typecheck`.
