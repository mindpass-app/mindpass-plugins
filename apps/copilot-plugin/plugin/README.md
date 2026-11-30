# MindPass for GitHub Copilot

Brings your MindPass memory into Copilot CLI (and Copilot in VS Code, which loads plugins the CLI installed) without waiting for the model to decide to look:

- when a session starts, your saved context is added once, looked up by the name of the working folder;
- in Copilot CLI, before each prompt reaches the model, the notes that match it are added to it;
- when a turn ends, what you asked to be remembered is sent to MindPass as a **suggestion** for you to approve.

Needs Node.js 20.3 or later on your `PATH`. Commands run in a terminal, not in the chat:

```bash
node <this folder>/dist/mindpass.mjs connect    # in your browser (--code for a code); then: status, pause, resume, space [name], disconnect
```

When the plugin is not connected, the line Copilot CLI shows at session start gives the exact command for this installation. Everything about what is sent and stored, and the limits: https://mindpass.app/developers and `apps/copilot-plugin/README.md` in https://github.com/mindpass-app/mindpass-plugins.

Licence: Apache-2.0 (the `LICENSE` file in this folder). It covers the plugin's code. It does not cover the MindPass name or logo, or the MindPass service the plugin connects to.
