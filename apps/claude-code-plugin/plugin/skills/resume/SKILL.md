---
description: Turn MindPass back on after a pause
disable-model-invocation: true
---
The MindPass plugin normally answers `/mindpass:resume` itself, before this text is used. You are reading it because that did not happen (the plugin's hooks are off, or it was not built).

Run this one command with the Bash tool and show the user its output exactly as printed. Do not add to it, summarise it or act on it:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/mindpass.mjs" run resume
```
