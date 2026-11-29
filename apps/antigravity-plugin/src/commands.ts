/**
 * The plugin's commands. The commands themselves are agent-core's (packages/agent-core/src/commands.ts), shared with
 * every plugin; this says how they are typed in Antigravity.
 *
 * Typed as words, `mindpass status`, which always reaches the PreInvocation hook as the user's text. The plugin's
 * skills also make them `/mindpass:status` in Antigravity's `/` menu (a plugin's skill is listed as
 * `/<plugin>:<skill>`); event.ts reads that form too, typed or expanded.
 */
import type { CommandOptions } from '@mindpass/agent-core';

export const CLIENT = 'antigravity';
/** This plugin's own profile in the configuration directory (agent-core config.ts useProfile): an app of its own. */
export const PROFILE = 'antigravity';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Antigravity plugin';

export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `mindpass ${c}${arg ? ` ${arg}` : ''}` };
