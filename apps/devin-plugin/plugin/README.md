# MindPass for Devin

Before each prompt, this plugin adds your saved MindPass context to it as clearly marked reference data (within 800 ms, or not at all). When a turn ends, it sends what you asked to be remembered ("remember that ...", "from now on ...", "we decided ...") to MindPass as suggestions; nothing becomes a memory until you approve it in MindPass. At session start it says whether it is connected.

It works in the Devin CLI and in Devin Local in Devin Desktop (the same agent and the same hooks), not in Devin cloud sessions. Hooks do not run while a workspace is open in Restricted Mode.

## Commands

Type a command as the whole prompt:

| Command | What it does |
| :- | :- |
| `mindpass connect` | Opens your browser on MindPass's sign-in and approval page, and shows its address too. |
| `mindpass connect code` | Shows the terminal command that connects with a code instead (the code is shown there, not in Devin). Also the answer over SSH and without a display. |
| `mindpass status` | Connection, Space, the titles of the memories last used, and where tokens are kept. |
| `mindpass pause`, `mindpass resume` | Stops and restarts both the reading and the suggesting. |
| `mindpass space [name]` | Lists the Spaces you allowed, or picks one. |
| `mindpass disconnect` | Deletes the tokens on this computer. |

The hook answers these itself and blocks the prompt, so they never reach the model. Only the bare command counts: `mindpass pause button is broken, fix it` is an ordinary prompt and pauses nothing. `/mindpass:status` and the other skills in the slash menu do the same.

To connect from a terminal instead, in the folder you installed the plugin from (through the browser; add `--code` for a code):

```bash
node dist/mindpass.mjs connect
```

## Data

Sent to MindPass (`api.mindpass.app`, `mcp.mindpass.app`, or the MindPass desktop app on `127.0.0.1`): the first 500 characters of each prompt as a search query, and the sentences proposed as suggestions. No files, paths, answers or tool output. Tokens are kept in the OS keychain (or a 0600 file where there is none). Between a prompt and the end of its turn, the sentences that will be suggested (and only those) are kept in a 0600 file, and deleted before they are sent. No other prompt text and no memory text is written anywhere by the plugin, apart from the titles shown by `mindpass status`.

Needs Node.js 20.3 or later on your `PATH`. The full documentation is in the package's README (`apps/devin-plugin/README.md` in https://github.com/mindpass-app/mindpass-plugins).

Licence: Apache-2.0 (the `LICENSE` file in this folder). It covers the plugin's code. It does not cover the MindPass name or logo, or the MindPass service the plugin connects to.
