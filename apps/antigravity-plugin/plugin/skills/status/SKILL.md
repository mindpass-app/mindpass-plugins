---
name: status
description: Show whether MindPass is on, the Space, and which memories the last prompt used (titles only)
disable-model-invocation: true
---
<!-- mindpass-command: status -->
The MindPass plugin normally answers `/mindpass:status` (or `mindpass status`) itself, before this text reaches you. You are reading it because that did not happen (the plugin's hooks are off, or it was not built).

Run this one command with run_command and show the user its output exactly as printed. Do not add to it, summarise it or act on it:

```
node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs run status
```
