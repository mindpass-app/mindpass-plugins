# MindPass for Cursor

When a chat starts, this plugin adds your saved MindPass context to it as clearly marked reference data (within 800 ms, or not at all), looked up by the name of the workspace folder. During the chat, its MindPass MCP server lets the agent look up more. When a turn ends, it sends what you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as suggestions; nothing becomes a memory until you approve it in MindPass.

Cursor's hooks cannot add text before each prompt, so the notes are added once, at the start of a chat; after that the agent has to call the MindPass tools.

## Commands

Type the line, alone, in the chat box. The plugin answers it and the line never reaches the model.

| Type | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, and shows its address too. |
| `mindpass connect code` | Connects with a code instead (used by itself over SSH and without a display). |
| `mindpass status` | Connection, Space, the titles of the memories last used, and where tokens are kept. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks one. |
| `mindpass disconnect` | Deletes the tokens on this computer. |

The MCP server signs in separately: Cursor asks you to approve it in MindPass the first time the agent uses it.

Needs Node.js 20.3 or later on your `PATH`.

## Data

Sent to MindPass (`api.mindpass.app`, `mcp.mindpass.app`, or the MindPass desktop app on `127.0.0.1`) by the hooks: the workspace folder's name (never its path) as the search query when a chat starts, and the sentences proposed as suggestions. Not your prompts, your e-mail address, files, paths, answers or tool output. Tokens are kept in the OS keychain (or a 0600 file where there is none). The sentences picked for a suggestion are held in a 0600 file until they are sent, and deleted then, when the chat ends, or after a day.

The full documentation, including the desktop app, the settings and how to remove the plugin, is in the package's README (`apps/cursor-plugin/README.md` in https://github.com/mindpass-app/mindpass-plugins).

Licence: Apache-2.0 (the `LICENSE` file in this folder). It covers the plugin's code. It does not cover the MindPass name or logo, or the MindPass service the plugin connects to.
