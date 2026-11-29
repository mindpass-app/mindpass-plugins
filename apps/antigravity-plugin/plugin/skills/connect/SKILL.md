---
name: connect
description: Connect this computer to your MindPass account in your browser (or with a code)
disable-model-invocation: true
---
<!-- mindpass-command: connect -->
The MindPass plugin normally answers `/mindpass:connect` (or `mindpass connect`) itself, before this text reaches you. You are reading it because that did not happen (the plugin's hooks are off, or it was not built).

Do not run any command: a connection code must not appear in this conversation. Tell the user exactly this, and nothing else:

MindPass: to connect, run this in a terminal of your own (not through Antigravity):

```
node ~/.gemini/config/plugins/mindpass/dist/mindpass.mjs connect
```

It opens your browser on the MindPass sign-in page (and shows its address), and waits until you approve. Add `--code` to connect with a code instead: it shows a code and the page to enter it on. Over SSH and without a display it uses a code by itself. Then type `mindpass status` here.
