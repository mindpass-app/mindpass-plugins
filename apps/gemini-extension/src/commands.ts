/**
 * The extension's commands, typed as `/mindpass:<name>` in Gemini CLI. The commands themselves are agent-core's
 * (packages/agent-core/src/commands.ts), shared with every plugin.
 */
import type { CommandOptions } from '@mindpass/agent-core';

export { type Command, parseCommand } from '@mindpass/agent-core';

/** The client id sent with each call, and this extension's own profile in the configuration directory. */
export const CLIENT = 'gemini-cli';
export const PROFILE = 'gemini';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Gemini CLI extension';

export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `/mindpass:${c}${arg ? ` ${arg}` : ''}` };
