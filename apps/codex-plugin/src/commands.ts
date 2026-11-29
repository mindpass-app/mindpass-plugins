/**
 * The plugin's commands. Codex CLI's prompt box refuses an unknown slash command itself
 * ("Unrecognized command '/mindpass:status'", tui/src/bottom_pane/chat_composer.rs), before any
 * hook sees it, so they are typed as words: `mindpass status`. The prompt hook answers them and
 * blocks the prompt. `/mindpass:status` is accepted too, for `codex exec`, which has no prompt box.
 *
 * The commands themselves are agent-core's (packages/agent-core/src/commands.ts), shared with the
 * plugins for other agents.
 */
import type { CommandOptions } from '@mindpass/agent-core';

/** The client id sent with each call, and this plugin's profile (its own connection, see main.ts). */
export const CLIENT = 'codex-cli';
export const PROFILE = 'codex';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Codex CLI plugin';

export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `mindpass ${c}${arg ? ` ${arg}` : ''}` };
