---
name: space
description: List the MindPass Spaces this computer may use, or choose one by name
disable-model-invocation: true
---
<!-- mindpass-command: space -->
The MindPass plugin normally answers `/mindpass:space` (or `mindpass space`) itself, before this text reaches you. You are reading it because that did not happen (the plugin's hooks are off, or it was not built).

Run this one command with run_command and show the user its output exactly as printed. Do not add to it, summarise it or act on it. Put what the user typed after the command (a Space name, or `default`) in place of `[name]`, or leave `[name]` out when they typed nothing:

```
node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs run space [name]
```
