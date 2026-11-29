# MindPass plugins for AI agents

The MindPass plugins for Claude Code, Codex, Cursor, Devin Desktop (formerly Windsurf), Antigravity, GitHub Copilot and
Gemini CLI. Before a prompt, a plugin adds your saved [MindPass](https://mindpass.app) context as clearly marked reference
data; when a turn ends, it sends what you asked to be remembered to MindPass as suggestions for your review.

All seven are one plugin: `packages/agent-core` holds everything they share (the hook process, the commands, sign-in,
what is kept between a prompt and the end of its turn, packaging, and every line a plugin shows you). Each `apps/*`
package is a thin adapter: that agent's events, answers and manifest.

| Agent | Package |
| :- | :- |
| Claude Code | `apps/claude-code-plugin` |
| Codex | `apps/codex-plugin` |
| Cursor | `apps/cursor-plugin` |
| Devin Desktop | `apps/devin-plugin` |
| Antigravity | `apps/antigravity-plugin` |
| GitHub Copilot | `apps/copilot-plugin` |
| Gemini CLI | `apps/gemini-extension` |

`packages/sdk` is the MindPass SDK the core signs in and calls MindPass with. `packages/engine` holds only the two
files the plugins compile in: the sensitive-content detector (a prompt that holds a password or a key is never sent as
a search query) and the defuser for forged context tags.

Each package's README says what is sent to MindPass, what is stored on your computer, and how to install and remove it.
Install steps for everyone are on https://mindpass.app/developers.

## Develop

Needs Node.js 22 or later and pnpm (`corepack enable`).

```sh
pnpm install
pnpm typecheck
pnpm test
```

The tests need no network. The end-to-end tests that run the plugins against a MindPass server are not in this
repository.

This repository is generated from MindPass's own, where the plugins are developed; pull requests are read, and a change
that is taken is made there and appears here with the next export.

## Licence

Apache-2.0 (`LICENSE`). It covers this code. It does not cover the MindPass name or logo (section 6 of the licence), or
the MindPass service the plugins connect to, which its terms govern (https://mindpass.app/terms).
