# MindPass for Antigravity

Before the model answers a prompt, this plugin adds your saved MindPass context to the conversation as clearly marked reference data (within 800 ms, or not at all), once per prompt: not again for the model calls of the same turn's tool loop. When the turn ends, it sends what you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as suggestions; nothing becomes a memory until you approve it in MindPass. Only what you typed is read for that, never the model's answers.

## Commands

Type the line, alone, as your prompt, or pick it from the `/` menu (`/mindpass:status` and so on). The plugin answers it, the turn ends before the model is called, and the line never reaches the model.

| Type | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, and shows its address too. |
| `mindpass connect code` | Connects with a code instead (used by itself over SSH and without a display). |
| `mindpass status` | Connection, Space, the titles of the memories last used, and where tokens are kept. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks one. |
| `mindpass disconnect` | Deletes the tokens on this computer. |

Its MindPass MCP server (`mindpass_mindpass` in Antigravity) lets the agent look up more during a turn. It signs in separately, through `/plugin`.

Needs Node.js 20.3 or later on your `PATH`.

## Data

Sent to MindPass (`api.mindpass.app`, `mcp.mindpass.app`, or the MindPass desktop app on `127.0.0.1`) by the hooks: the first 500 characters of what you typed, as the search query, and the sentences proposed as suggestions. Not the conversation id, paths, files, the model's answers or tool output. Tokens are kept in the OS keychain (or a 0600 file where there is none).

The full documentation, including the desktop app, the settings and how to remove the plugin, is in the package's README (`apps/antigravity-plugin/README.md` in https://github.com/mindpass-app/mindpass-plugins).

Licence: Apache-2.0 (the `LICENSE` file in this folder). It covers the plugin's code. It does not cover the MindPass name or logo, or the MindPass service the plugin connects to.
