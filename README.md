<p align="center">
  <img src="packages/agent-core/plugin-kit/brand/icon.png" width="112" height="112" alt="MindPass">
</p>

<h1 align="center">MindPass plugins for AI agents</h1>

<p align="center"><strong>Never explain yourself to AI again.</strong></p>

<p align="center">
  <a href="https://mindpass.app">mindpass.app</a> ·
  <a href="https://mindpass.app/how-it-works">How it works</a> ·
  <a href="https://mindpass.app/developers">For developers</a>
</p>

## About MindPass

MindPass is one memory for all your AI apps. You write down once who you are, how you like to work, and what you are
working on: your rules, projects and Skills, in a Space for each part of your life. Claude, ChatGPT, Gemini, Cursor and
the coding agents below read them when you say so, so you stop repeating yourself to every new chat and every new tool.

You stay in charge of it. Each app sees only the Spaces you allow, what an app wants to remember arrives as a suggestion
and reaches another AI only after you approve it, and you can disconnect any app or delete everything at any time. That
is why it looks like a passport: one identity you carry to every AI app, stamped by each app you let in.

## What these plugins do

The MindPass plugins for Claude Code, Codex, Cursor, Devin Desktop (formerly Windsurf), Antigravity, GitHub Copilot and
Gemini CLI bring that memory into your coding agent without you asking each time. Before a prompt, a plugin adds your
saved context as clearly marked reference data; when a turn ends, it sends what you asked to be remembered to MindPass
as suggestions for your review.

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
