---
name: space
description: List the MindPass Spaces this computer may use, or choose one
argument-hint: "[name | default]"
triggers:
  - user
---
[mindpass-skill space $ARGUMENTS]

The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).

Do not run any command. Tell the user exactly this, and nothing else:

MindPass: no answer here. Type `mindpass space` as the whole prompt, or run `node dist/mindpass.mjs space [name]` in a terminal, in the folder you installed the MindPass plugin from.
