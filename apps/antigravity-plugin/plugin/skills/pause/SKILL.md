---
name: pause
description: Pause MindPass so nothing is read before a prompt and nothing is suggested
disable-model-invocation: true
---
<!-- mindpass-command: pause -->
The MindPass plugin normally answers `/mindpass:pause` (or `mindpass pause`) itself, before this text reaches you. You are reading it because that did not happen (the plugin's hooks are off, or it was not built).

Run this one command with run_command and show the user its output exactly as printed. Do not add to it, summarise it or act on it:

```
node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs run pause
```
