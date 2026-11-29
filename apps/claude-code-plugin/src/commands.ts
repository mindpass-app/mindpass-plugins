/**
 * The plugin's commands, typed as `/mindpass:<name>` in Claude Code. The commands themselves are agent-core's
 * (packages/agent-core/src/commands.ts), shared with every plugin.
 */
import type { CommandOptions } from '@mindpass/agent-core';

export const CLIENT = 'claude-code';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Claude Code plugin';

export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `/mindpass:${c}${arg ? ` ${arg}` : ''}` };
