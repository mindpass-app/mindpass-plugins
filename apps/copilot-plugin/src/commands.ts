/**
 * The plugin's commands: connect, status, pause, resume, space, disconnect (agent-core's, packages/agent-core/src/commands.ts).
 *
 * Copilot cannot answer them inside a chat: a command hook at `userPromptSubmitted` can add context but cannot block
 * or answer the prompt (`decision`, `modifiedPrompt` and a handled response are for the SDK's programmatic hooks only:
 * https://docs.github.com/en/copilot/reference/hooks-reference), so a typed `mindpass status` would only go to the
 * model, and a connection code with it. They are run from a terminal instead, with the plugin's own script:
 * `node <plugin>/dist/mindpass.mjs status`.
 */
import { fileURLToPath } from 'node:url';
import type { Command, CommandOptions } from '@mindpass/agent-core';

/** The client id sent with each call, and this plugin's profile (its own connection, see main.ts). */
export const CLIENT = 'copilot';
export const PROFILE = 'copilot';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'GitHub Copilot plugin';

/** This bundle's own path once built (every module of the bundle has the bundle's import.meta.url). */
export const SCRIPT = fileURLToPath(import.meta.url);

/** A path as one shell word: as it is when nothing in it needs quoting, else quoted for this platform's shell. */
export function shellWord(path: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[\w@%+=:,./\\-]+$/.test(path) && (platform === 'win32' || !path.includes('\\'))) return path;
  // PowerShell and cmd both read a double-quoted word; a double quote cannot be in a Windows path.
  if (platform === 'win32') return `"${path}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The terminal line for a command, e.g. `node /Users/me/.copilot/installed-plugins/_direct/x/dist/mindpass.mjs status`. */
export function say(command: Command, arg?: string, script = SCRIPT): string {
  return `node ${shellWord(script)} ${command}${arg ? ` ${arg}` : ''}`;
}

/**
 * Commands are terminal lines. A one-line message names one by the script's name (`mindpass.mjs status`): the whole line,
 * with the installation's path, would not fit in one; a line the user has to act on gives the whole line too (wording.ts).
 */
export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => say(c, arg), inline: (c, arg) => `mindpass.mjs ${c}${arg ? ` ${arg}` : ''}`, terminal: true };

export const USAGE = [
  'MindPass: commands for GitHub Copilot, run in a terminal:',
  `  ${say('connect')}    connect: opens your browser on the MindPass sign-in page and waits (add --code for a code)`,
  `  ${say('status')}    the connection, the Space, and the memories last used`,
  `  ${say('pause')}  (also: resume, disconnect, space [name])`,
  `  node ${shellWord(SCRIPT)} desktop http://127.0.0.1:<port>/mcp    use the desktop app (the token is read from standard input)`,
].join('\n');
