---
name: connect
description: Connect this computer to your MindPass account in your browser (with "code": how to connect with a code, in a terminal of your own)
argument-hint: "[code]"
triggers:
  - user
---
[mindpass-skill connect $ARGUMENTS]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command: a connection code must not appear in this conversation. Tell the user exactly this, and nothing else:

MindPass: to connect, run this in a terminal of your own (not through Devin), in the folder you installed the MindPass plugin from:

```
node dist/mindpass.mjs connect
```

It opens your browser on the MindPass sign-in page (and shows its address), and waits until you approve. Add `--code` to connect with a code instead: it shows a code and the page to enter it on. Over SSH and without a display it uses a code by itself.
