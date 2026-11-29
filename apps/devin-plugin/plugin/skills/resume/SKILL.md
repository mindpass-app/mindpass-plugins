---
name: resume
description: Turn MindPass back on after a pause
triggers:
  - user
---
[mindpass-skill resume]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command. Tell the user exactly this, and nothing else:

MindPass: no answer here. Type `mindpass resume` as the whole prompt, or run `node dist/mindpass.mjs resume` in a terminal, in the folder you installed the MindPass plugin from.
