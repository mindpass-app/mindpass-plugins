---
name: pause
description: Pause MindPass: nothing is read before a prompt and nothing is suggested
triggers:
  - user
---
[mindpass-skill pause]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command. Tell the user exactly this, and nothing else:

MindPass: no answer here. Type `mindpass pause` as the whole prompt, or run `node dist/mindpass.mjs pause` in a terminal, in the folder you installed the MindPass plugin from.
