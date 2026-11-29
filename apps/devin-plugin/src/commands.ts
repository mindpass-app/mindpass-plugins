/**
 * The plugin's commands in Devin's words. The commands themselves are agent-core's (packages/agent-core/src/commands.ts),
 * shared with every plugin; this plugin is its own app in MindPass (profile `devin`), apart from the other agents'.
 */
import type { CommandOptions } from '@mindpass/agent-core';

export const PROFILE = 'devin';
export const CLIENT = 'devin';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Devin plugin';

/**
 * Typed as words, the whole prompt (`mindpass status`). Devin turns a plugin's skills into `/mindpass:<skill>` slash
 * commands, and whether its prompt hook sees such a line as typed is not documented, so the words are the form the
 * answers name. `/mindpass:<name>` is answered too when the hook does see it.
 */
export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `mindpass ${c}${arg ? ` ${arg}` : ''}` };

/** What `mindpass` alone, or `mindpass help`, answers in a prompt. */
export const HELP = [
  'MindPass: commands (type one as the whole prompt):',
  '  mindpass connect       connect this computer to your MindPass account, in your browser',
  '  mindpass connect code  how to connect with a code instead (in a terminal)',
  '  mindpass status        connection, Space, and the memories last used',
  '  mindpass pause         stop reading and suggesting (mindpass resume turns it back on)',
  '  mindpass space [name]  list your Spaces, or choose one',
  '  mindpass disconnect    delete the tokens on this computer',
].join('\n');

/** The terminal line for `script` (this bundle), quoted for a POSIX shell, PowerShell and cmd alike. */
export function terminalLine(script: string, command: string): string {
  return `node "${script}" ${command}`;
}

/**
 * The answer to `mindpass connect code` typed in a prompt, and to `mindpass connect` where the browser sign-in would
 * connect with a code anyway (over SSH, on Linux without a display, or when 127.0.0.1 cannot be listened on). Devin
 * documents a block's reason as "shown to the agent", so the connection code is never put in one: a code the model saw
 * could be passed on, and whoever enters it decides which account this computer is connected to. The device flow runs
 * in a terminal instead. (The browser sign-in's address is no such secret: the sign-in can only come back to the
 * listener on this computer, so `mindpass connect` answers with it in the block.)
 */
export function connectInTerminal(script: string, why: 'asked' | 'no_browser' = 'asked'): string {
  return [
    why === 'no_browser'
      ? 'MindPass: no browser sign-in here (over SSH, without a display, or 127.0.0.1 could not be listened on), so connect with a code. Run this in a terminal of your own (not through Devin, so the code stays out of the conversation):'
      : 'MindPass: to connect with a code, run this in a terminal of your own (not through Devin, so the code stays out of the conversation):',
    '',
    `  ${terminalLine(script, 'connect --code')}`,
    '',
    'It shows a code and the page to enter it on, and waits until you approve. Then type "mindpass status" here.',
  ].join('\n');
}

export const USAGE = 'Usage: mindpass.mjs connect [--code] | status | pause | resume | disconnect | space [name] | desktop <http://127.0.0.1:port/mcp>';
