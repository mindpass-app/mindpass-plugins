---
name: disconnect
description: Delete the MindPass tokens kept on this computer
triggers:
  - user
---
[mindpass-skill disconnect]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command. Tell the user exactly this, and nothing else:

MindPass: no answer here. Type `mindpass disconnect` as the whole prompt, or run `node dist/mindpass.mjs disconnect` in a terminal, in the folder you installed the MindPass plugin from.
