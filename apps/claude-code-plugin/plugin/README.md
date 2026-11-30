# MindPass for Claude Code

Before each prompt, this plugin adds your saved MindPass context to it as clearly marked reference data (within 800 ms, or not at all). When a turn ends, it sends what you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as suggestions; nothing becomes a memory until you approve it in MindPass. At session start it prints one line saying whether it is connected.

## Commands

| Command | What it does |
| :- | :- |
| `/mindpass:connect` | Opens your browser on MindPass's approval page, and shows its address too. |
| `/mindpass:connect code` | Connects with a code instead (used by itself over SSH and without a display). |
| `/mindpass:status` | Connection, Space, the titles of the memories last used, and where tokens are kept. |
| `/mindpass:pause`, `/mindpass:resume` | Stops and restarts both the reading and the suggesting. |
| `/mindpass:space [name]` | Lists the Spaces you allowed, or picks one. |
| `/mindpass:disconnect` | Deletes the tokens on this computer. |

## Install

```bash
claude plugin install mindpass --marketplace https://mindpass.app/claude/marketplace.json
```

or inside Claude Code: `/plugin marketplace add https://mindpass.app/claude/marketplace.json`, then `/plugin install mindpass@mindpass`. Then run `/mindpass:connect`. Connecting with a code has to be switched on in MindPass settings first.

Needs Node.js 20.3 or later on your `PATH` (the hooks run `node`).

## Data

Sent to MindPass (`api.mindpass.app`, `mcp.mindpass.app`, or the MindPass desktop app on `127.0.0.1`): the first 500 characters of each prompt as a search query, and the sentences proposed as suggestions. No files, paths, answers or tool output. Tokens are kept in the OS keychain (or a 0600 file where there is none). No prompt text and no memory text is written anywhere by the plugin, apart from the titles shown by `/mindpass:status`.

The full documentation, including the desktop app, the settings and how to remove the plugin, is in the package's README (`apps/claude-code-plugin/README.md` in https://github.com/mindpass-app/mindpass-plugins).

Licence: Apache-2.0 (the `LICENSE` file in this folder). It covers the plugin's code. It does not cover the MindPass name or logo, or the MindPass service the plugin connects to.
