---
name: status
description: Show whether MindPass is on, the Space, and which memories the last prompt used (titles only)
triggers:
  - user
---
[mindpass-skill status]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command. Tell the user exactly this, and nothing else:

MindPass: no answer here. Type `mindpass status` as the whole prompt, or run `node dist/mindpass.mjs status` in a terminal, in the folder you installed the MindPass plugin from.
