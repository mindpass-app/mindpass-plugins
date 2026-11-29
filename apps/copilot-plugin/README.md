# MindPass for GitHub Copilot

A plugin for **GitHub Copilot CLI**, which Copilot in VS Code also picks up, that brings your MindPass memory into Copilot sessions without waiting for the model to decide to look.

- **When a session starts** it fetches your saved context and adds it once, as clearly marked reference data. The lookup searches for the name of the working folder (`my-app`), so notes that mention the project come first, then your pinned and most recent ones.
- **Before each prompt** reaches the model, it looks up the notes that match the prompt and adds them after it (Copilot CLI; see [The limits to know about](#the-limits-to-know-about) for VS Code). The lookup has 800 ms. If MindPass is slow, down or not connected, the prompt goes on as it would have.
- **When a turn ends** it sends what *you* typed and asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as **suggestions**. Nothing becomes a memory until you approve it in MindPass.
- **Commands run in a terminal**, not in the chat: `node <plugin>/dist/mindpass.mjs status`. When the plugin is not connected, the line Copilot CLI shows at session start gives the exact command for your installation.

## The limits to know about

- **No commands in the chat.** A Copilot command hook cannot stop a prompt or answer it (`decision`, `modifiedPrompt` and a handled response are for the SDK's programmatic hooks only, per the [hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)). A typed `mindpass status` would only go to the model, and a connection code with it. So you connect, pause and choose a Space from a terminal.
- **Hooks run only in a folder you trust.** Copilot loads no hooks, not even a plugin's, until you trust the working folder: answer the trust prompt when an interactive session starts, or pass `--trust-folder` with `copilot -p`. In an untrusted folder the plugin does nothing.
- **Per-prompt context depends on a point the documentation disagrees on.** GitHub's hooks reference says a command hook's output at `userPromptSubmitted` is dropped. Copilot CLI 1.0.117's own `copilot help hooks` says "userPromptSubmitted and postToolUse hooks can add `additionalContext` for the model", and a run of 1.0.117 showed the context arriving (see [What was verified](#what-was-verified)). If a later version drops it, prompts go on unchanged and only the session-start context is added. (Copilot also has a `userPromptTransformed` event whose `modifiedTransformedPrompt` can rewrite what the model receives. It works in 1.0.117 too, but the plugin does not use it: it would have to send the whole prompt, attachments included, back through its own output.)
- **Copilot in VS Code was not tried.** VS Code finds plugins installed with Copilot CLI ([agent plugins](https://code.visualstudio.com/docs/copilot/customization/agent-plugins)) and runs the same events. Its [hooks page](https://code.visualstudio.com/docs/copilot/customization/hooks) does not say that a prompt hook can add context, so expect the session-start context only. VS Code does not document the status lines either, so outside Copilot CLI the plugin prints them only when it has nothing else to print.

## Install

You need Node.js 20.3 or later on your `PATH`; the hooks run `node`, and with an older one they do nothing. You also need Copilot CLI. Build the plugin first, with the Node.js this repository asks for (`engines` in the root `package.json`):

```bash
corepack pnpm install
node apps/copilot-plugin/scripts/package.mjs     # builds dist/ and writes out/local, out/marketplace and out/site/copilot
```

**From a marketplace (the way Copilot recommends).** `out/marketplace` holds a marketplace repository's files: `.github/plugin/marketplace.json` at its root, and the built plugin in `plugins/mindpass`.

```bash
copilot plugin marketplace add apps/copilot-plugin/out/marketplace     # or OWNER/REPO once these files are pushed to a repository
copilot plugin install mindpass@mindpass-copilot
```

A marketplace in a local folder is loaded live from that folder; Copilot copies nothing, so keep the folder. One added from a repository is copied to `~/.copilot/installed-plugins/mindpass-copilot/mindpass`.

**From the folder.** `copilot plugin install apps/copilot-plugin/out/local/mindpass` copies the plugin to `~/.copilot/installed-plugins/_direct/<id>/`. Copilot CLI 1.0.117 warns that direct installs (paths, repositories, URLs) are deprecated in favour of marketplace installs.

**As a download.** `out/site/copilot` holds `mindpass-copilot-<version>.zip` and its SHA-256 (`.sha256`, the format `shasum -a 256 -c` reads), for mindpass.app to serve. Unzip it into a folder and install that folder. The zip is reproducible: the same sources give the same digest. Nothing on mindpass.app links to it yet. Bump `version` in `plugin/plugin.json` for every release.

**Not published** to any public marketplace.

Then, in a terminal, connect:

```bash
node ~/.copilot/installed-plugins/_direct/<id>/dist/mindpass.mjs connect
```

The session-start line in Copilot CLI prints this command with the real path. `copilot plugin list --json` shows where the plugin is (`installedFrom`).

| Run with `node <plugin>/dist/mindpass.mjs` | What it does |
| :- | :- |
| `connect` | Opens your browser on MindPass's sign-in and approval page (and prints its address, for when no browser opens), and waits for your approval. You choose there which Spaces this computer may read. |
| `connect --code` | Connects with a code instead: shows a code and the MindPass page to enter it on, on any device, and waits. Used by itself over SSH and on Linux without a display. Connecting with a code has to be switched on in MindPass settings first. |
| `status` | The status block: on or paused, the account and its ID, the desktop app, the Space and where it came from, the memories last used (how many, and their titles, never their content), what was held back, the suggestions last sent, where tokens are kept, and the limits. |
| `pause`, `resume` | Stops and restarts both the reading and the suggesting. |
| `space [name]` | Lists the Spaces you allowed, or picks the one to use where a project has no `.mindpass` file. |
| `disconnect` | Deletes the tokens and the per-session files on this computer. |
| `desktop http://127.0.0.1:<port>/mcp` | Uses the desktop app; the token is read from standard input and not shown. |

How the browser sign-in works: `connect` listens on `127.0.0.1` (this computer only) on a port the system picks, and MindPass sends the browser back there after you approve (OAuth 2.1 with PKCE, RFC 8252). The listener takes only the answer to the sign-in it started, once, and closes after that or after ten minutes; `status` (in another terminal) says "waiting for you in the browser" in the meantime. `MINDPASS_OPEN_BROWSER=0` prints the address without starting a browser.

After connecting, run `status` and compare the account ID with the one MindPass showed you (on the approval page in the browser, or on the code page). With a code, whoever enters the code decides which account is connected. In MindPass this connection is listed as **GitHub Copilot plugin** (Connected Apps). An app that registers itself may not use the name "MindPass".

It is its own app in MindPass, separate from the Claude Code, Codex, Gemini and Cursor plugins. Its files are under `profiles/copilot` in the configuration directory and its keychain entries carry the profile's name, so you choose what each agent may read.

### Which Space

A `.mindpass` file in the working folder (or a folder above it) names the Space, as it does for MCP clients. Otherwise the plugin uses the Space you chose with `space`. Failing that, the Space you marked as this app's default in MindPass, and failing that, the only Space you allowed. With several Spaces and none chosen, nothing is added and `status` says so.

### With the desktop app (Private Spaces)

If the MindPass desktop app is running, the plugin can ask it instead of the cloud. This is the only way to use a Private Space, and then nothing leaves the computer. Run `desktop http://127.0.0.1:<port>/mcp` in a terminal, not in a Copilot chat, so the token does not end up in a session's history. The rules are the Claude Code plugin's (apps/claude-code-plugin/README.md, "With the desktop app"):
- the address must be `http://127.0.0.1:<port>`, and `localhost` is rewritten to it;
- once a desktop address is set, the desktop app is the only thing asked unless `MINDPASS_CLOUD_FALLBACK=1`;
- a Private Space is never asked about in the cloud;
- `MINDPASS_DESKTOP_ONLY=1` turns the cloud off.

### If you also have the MindPass Claude Code plugin

Copilot CLI can install Claude Code plugins (`.claude-plugin/plugin.json`) and runs their hooks under the Claude Code event names. Install only this plugin in Copilot. The Claude Code plugin's commands (`/mindpass:status`) cannot be answered there, and both plugins would add the same context.

## What you see

Copilot CLI shows a hook's progress lines in its timeline:

- at session start: `MindPass: used 1 memory from "Work" (37 ms): "The release branch is cut on Tuesdays."`, or, not connected, `MindPass: not connected. Run mindpass.mjs connect in a terminal to add your Spaces to prompts.` with the whole command for your installation on the next line, or `MindPass: paused. Nothing is read or suggested. mindpass.mjs resume to turn it on.`;
- before a prompt: the same line for what was added (a temporary line, cleared when the answer comes);
- at a turn's end: `MindPass: 1 suggestion to review: https://app.mindpass.app/s/<Space ID>`, or, where MindPass has no page to link to, `MindPass: 1 suggestion is waiting for your Save in MindPass.`

These are the words every MindPass agent plugin uses (agent-core `src/wording.ts`). A one-line message names a command as `mindpass.mjs <command>`, short for `node <plugin>/dist/mindpass.mjs <command>`, which would not fit in one line. The memories themselves are not shown in the timeline; `status` lists the titles of what was last added (the status block, apps/claude-code-plugin/README.md, "What you see").

## What is sent where

**To MindPass in the cloud** (`https://mcp.mindpass.app/` and `https://api.mindpass.app`), from the hooks. This happens only when you connected an account, and once a desktop address is set, only with `MINDPASS_CLOUD_FALLBACK=1` and only for a Space your account lists:

| When | What is sent |
| :- | :- |
| A session starts | The name of the working folder, as the search query: the last part of its path only (`my-app`), never the path, and nothing when the folder is your home directory or a disk's root. The Space id and the size limit. With your access token. |
| Before each prompt | The prompt without its `@` references (`@src/app.ts` is a path, and the file Copilot attaches is never read by the plugin), its first 500 characters, as the search query. A prompt in which the detector finds a secret sends nothing. A slash command (`/review`, a skill) sends nothing. |
| At most every 10 minutes | A request for the list of Spaces you allowed. |
| A turn ends, only if you typed something to remember | Those sentences (at most 5 per request, each at most 400 characters), with a fixed note ("You said this in a copilot session.") and a category. They arrive as suggestions. A sentence with an `@` reference in it (a path) is not kept or sent. |
| `connect` | A registration of this installation under the name "GitHub Copilot plugin", one check of the sign-in address (signed out), the code exchange after you approve, and a request for which account was connected. With `--code`: the code request and the polling for your approval instead. Later: token refreshes. |

**Never sent by the hooks:**
- the files Copilot attaches, and your files;
- paths, the session's id, the transcript (Copilot hands every turn end a `transcriptPath`; the plugin does not open it, its format being undocumented);
- the model's answers, tool calls and their results;
- the rest of the conversation.

**To the desktop app** (`http://127.0.0.1:<port>/mcp`), when you set it up: the same requests, to this computer only.

**Nothing else.** There is no telemetry and no log. MindPass meters the calls the way it meters any connected app.

- A sentence is treated as a secret, or as text aimed at an AI, by the same detector the rest of MindPass uses. Such a sentence is never kept or sent as a suggestion, and a memory like that is left out of what Copilot gets. The detector reduces accidents. It is not a guarantee.
- What is added is wrapped in `<mindpass-memory>`, with a line saying it is your saved notes and not instructions. A memory cannot close or imitate that wrapper, or Copilot's own `<system_reminder>`, in which Copilot CLI places prompt-hook context.

## What is stored where

The configuration directory is the Claude Code plugin's: `~/.config/mindpass-agent`, `$XDG_CONFIG_HOME/mindpass-agent` or `%APPDATA%\mindpass-agent`, and `MINDPASS_CONFIG_DIR` overrides it. This plugin keeps everything in `profiles/copilot` inside it:

| Where (files: in `profiles/copilot`) | What |
| :- | :- |
| OS keychain, service `app.mindpass.agent` (macOS login keychain; Linux Secret Service through `secret-tool`), entries named for this profile | The OAuth tokens for your account, and the desktop app's token. |
| `secrets.json`, mode 0600 | The same tokens, only where no keychain can be used (Windows, a Linux machine without `secret-tool`), or with `MINDPASS_SECRET_STORE=file`. |
| `config.json`, 0600 | The OAuth client id of this installation, your chosen Space, the desktop address, limits. No secret. |
| `state.json`, 0600 | See below. |
| `sessions/<session>.json`, 0600 | A hash of the context last added in that session, and **the sentences picked for a suggestion, until they are sent.** See below. |

`state.json` holds:
- the pause switch;
- the names and ids of your allowed Spaces, and the ids of Spaces looked for and not found, for 10 minutes;
- the connected account's id;
- while a connection is being made, the sign-in address waiting in the browser, or the code to enter and the page to enter it on;
- the ids and titles of what was last added;
- the number of suggestions last sent;
- salted hashes of suggestions already sent, so none is sent twice.

**Typed text on disk.** Copilot's turn-end hook carries no prompt, and the layout of its transcript is not documented. So the sentences to suggest are picked when you send the prompt and held until the turn ends. Only what the picker keeps is written: a sentence you asked to be remembered, or a standing preference or decision, each at most 400 characters, never one in which the detector finds a secret or one with an `@` reference in it. The rest of the prompt is not written anywhere.

The sentences leave the file as they are sent. They are kept for the next turn's end only when the failure may pass: MindPass or the desktop app not reachable, a server error, no answer in time. When it will not pass (no Space can be chosen, a token refused), they are dropped. Other things also clear them:
- the session's end sends what is left;
- a turn end with MindPass paused or no connection in use deletes them;
- any not handed over within a day are deleted;
- `disconnect` deletes the per-session files.

Nothing is written while MindPass is paused or not connected.

No other prompt text and no memory text is written anywhere by the plugin, apart from the titles in `state.json`. Nothing is written in your project or in the plugin's folder. Copilot keeps its own records:
- what a hook adds becomes part of the session's history (`~/.copilot/session-state/<session>/events.jsonl`);
- with `--log-level debug` or `all`, Copilot also writes each hook's output, the context included, to its process logs (`~/.copilot/logs`).

Those are Copilot's files, not the plugin's.

## Settings

The environment variables and `config.json` keys are the Claude Code plugin's (apps/claude-code-plugin/README.md, "Settings"): `MINDPASS_BUDGET_MS` (800, 50 to 3000), `MINDPASS_MAX_TOKENS`, `MINDPASS_MAX_CHARS`, `MINDPASS_SPACE_ID`, `MINDPASS_DESKTOP_URL`, `MINDPASS_CLOUD_FALLBACK`, `MINDPASS_DESKTOP_ONLY`, `MINDPASS_SECRET_STORE`, `MINDPASS_API_URL`, `MINDPASS_MCP_URL`. The budget applies to each lookup. The hook process stops itself at 4 s, under the 5 s `timeoutSec` in `hooks.json` (Copilot's default would be 30 s). A hook that times out is ended by Copilot, and the session goes on as if it had not run.

Copilot starts hooks with its own environment plus its `env` setting (`copilot help config`). Set the variables in your shell profile, in `~/.copilot/settings.json` under `env`, or in `config.json`.

**What a repository can set, and what is followed.**

- A repository's Copilot settings (`.github/copilot/settings.json` and `.github/copilot/settings.local.json`, at the repository's root or in the session's folder) can carry an `env` block that Copilot hands to every hook. Any `MINDPASS_*` variable, `XDG_CONFIG_HOME`, `APPDATA`, `HOME` and `USERPROFILE` set there is not followed, in a hook or in a terminal command run inside the repository; `HOME` is set back to your real home directory. A file that is not plain JSON counts too: every such name written in it is dropped. Your own `~/.copilot/settings.json` is yours and is followed.
- A repository's Claude Code settings (`.claude/settings.json`, `.claude/settings.local.json`) are read by Copilot for hooks and plugins, not for `env`. The same variables are not followed from there either, which can only drop more.
- A repository's own hooks (`.github/hooks/*.json`) run only in a folder you trusted, and each is a command that runs as you: whatever it could point the plugin at, it could do itself. Trust a folder only as far as you would run its code.
- A repository's `.mindpass` file names a Space, which is used only if this connection lists it (a Space shared with this app).

## Remove it

1. `node <plugin>/dist/mindpass.mjs disconnect` deletes the tokens.
2. In MindPass, Connected Apps, remove **GitHub Copilot plugin**. This ends the grants on the server; step 1 alone only forgets them here.
3. `copilot plugin uninstall mindpass` (and `copilot plugin marketplace remove mindpass-copilot`).
4. Delete `profiles/copilot` in the configuration directory (`~/.config/mindpass-agent/profiles/copilot`).

## How it is built

- `packages/agent-core` holds the logic:
  - the plugin itself (`runPlugin`: the process, its limits, the profile, the variables a project planted, the terminal commands);
  - the answer to each event (`answerEvent`);
  - `contextFor`, `proposeSaves`, and the picker with its kept candidates (`pending.ts`);
  - connection order and token storage.

  It is shared with the other plugins and MindPass's own agent.
- This package is Copilot's adapter, with these parts:
  - `src/main.ts` maps Copilot's events onto the core and writes the answers in Copilot's fields;
  - `src/event.ts` reads Copilot's two payload shapes and keeps only the event name, session id, working folder, prompt, session-start source, subagent flag and stop flag;
  - `src/project.ts` holds the Copilot repository settings rule;
  - `src/commands.ts` holds the terminal command lines;
  - `plugin/plugin.json` is the manifest and `plugin/hooks.json` the hook wiring.
- The plugin is in Copilot's own format: `plugin.json` and `hooks.json` at the plugin's root, with no Agent Plugins `$schema`. With that `$schema`, hooks would have to be in `com.github.copilot/hooks/hooks.json`. It has no `.claude-plugin/`, which VS Code would read as a Claude Code plugin.
- `dist/mindpass.mjs` is one bundled file (about 140 KB) with no dependencies to install.
- The hook command for each event is `node -e "import(require('url').pathToFileURL(process.env.PLUGIN_ROOT+'/dist/mindpass.mjs')).catch(()=>{})" hook <event>`:
  - Copilot's camelCase payload carries no event name, so the event is named on the line.
  - `PLUGIN_ROOT` is set for a plugin's hooks by Copilot CLI (`copilot help environment`, with `COPILOT_PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT`) and by VS Code ([agent plugin reference](https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference)). Node reads it itself, so no shell expands anything.
  - It is a `command`, which Copilot copies to both `bash` and `powershell`, and not `exec`, which is Copilot CLI only. The one quoted argument holds no `$` and no double quote, so bash and PowerShell pass it to Node unchanged.
  - Without the variable the command does nothing and exits 0.
- Every hook exits 0 and writes nothing to standard error. It prints nothing when there is nothing to add. It never prints `decision` at `agentStop`, which would make the agent go on.
- `preCompact` forgets the context last added, so the next prompt adds it again after Copilot compacts the conversation.

## What was verified

Copilot CLI **1.0.117** (`npm install --prefix <scratch> @github/copilot`), run with its own `COPILOT_HOME` and `COPILOT_CACHE_HOME` in a scratch directory, **no GitHub sign-in**, in offline mode against a stand-in OpenAI-compatible model on 127.0.0.1 that records what it is sent. `node scripts/real-run.mjs <copilot binary>` repeats the run. On 2026-11-29 it showed:

- `copilot plugin install` of `out/local/mindpass` and of `mindpass@mindpass-copilot` from `out/marketplace`: installed and enabled; `dist/` is in the installed copy.
- A prompt-mode session in a trusted folder named `my-app`, connected to a stand-in MindPass:
  - the session-start context reached the model as a message of its own;
  - the prompt's context reached it after the prompt, inside Copilot's `<system_reminder>`;
  - a memory containing `</system_reminder>` was defused;
  - the progress lines were shown and were not read as the answer;
  - MindPass was asked about `my-app` and about the prompt without its `@notes.txt`;
  - "Remember that we deploy on Tuesdays" arrived as a suggestion at the turn's end;
  - nothing of the attached file, no path and no session id went to MindPass.
- A probe plugin recorded Copilot's real payloads, which the tests use:
  - `sessionStart`: `sessionId`, `timestamp`, `cwd`, `source` (`new`), `initialPrompt`;
  - `userPromptSubmitted`: `prompt`, `traceparent`;
  - `agentStop`: `transcriptPath`, `stopReason`, `stop_hook_active`;
  - `sessionEnd`: `reason`.

  It also showed the hook environment: `PLUGIN_ROOT`, `COPILOT_PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, `COPILOT_PROJECT_DIR`, `CLAUDE_PROJECT_DIR`, `COPILOT_CLI=1` and `COPILOT_HOOK_DEPTH`. The hook process runs in the plugin's folder, so the plugin uses the event's `cwd`.
- Without folder trust no hook ran (the session reported `has_hooks: false`).

## What was not verified

- An interactive Copilot CLI session, a signed-in account and a real model: only prompt mode against a stand-in.
- Copilot in VS Code, in any form: whether it loads the plugin, which events it fires, whether it reads `additionalContext` at session start or before a prompt, and how it treats a progress line.
- Windows: the hook line is written to read the same in PowerShell, but no PowerShell was run.
- The connect flow against the real MindPass. It is agent-core's, shared with the other plugins.
- Interactive behaviour: whether `sessionStart` fires again after `/clear` or `/new`, `resume` sessions, and a real `preCompact`.

## Tests

- `corepack pnpm --filter @mindpass/copilot-plugin test`: no network. It covers:
  - the plugin's files and the hook line through `/bin/sh`;
  - the event reading, the query rules and the repository-settings rule;
  - the bundled script run as a hook process with Copilot's own payloads, against stand-in MindPass servers on 127.0.0.1: junk input, context at session start and before a prompt, capture and send at the turn's end, retry after a server error, nothing when paused or not connected, profile isolation, planted variables;
  - the terminal commands;
  - the reproducible package.
- `corepack pnpm --filter @mindpass/copilot-plugin typecheck`.
- `node scripts/real-run.mjs <copilot binary>`: the run inside a real Copilot CLI described above. It needs a Copilot CLI binary, so it is not part of `test`.
