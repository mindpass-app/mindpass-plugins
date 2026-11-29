/**
 * The plugin's commands, typed in Cursor's chat box as plain text: `mindpass status`. The commands themselves are
 * agent-core's (packages/agent-core/src/commands.ts), shared with the plugins for other agents.
 *
 * Cursor's prompt hook can only let a prompt through or stop it with a message to the user, so a command is answered
 * by stopping the prompt: the answer is shown to the user, nothing reaches the model, and a connection code is never
 * sent to one.
 */
import { type Command, type CommandOptions, parseCommand } from '@mindpass/agent-core';

export const CLIENT = 'cursor';
/** The name the user sees on the approval page and in Connected Apps (a registered app may not claim "MindPass"). */
export const CLIENT_NAME = 'Cursor plugin';

/** Cursor adds the Spaces once, when a chat starts (main.ts sessionStart), not before each prompt. */
export const OPTIONS: CommandOptions = { client: CLIENT, clientName: CLIENT_NAME, say: (c, arg) => `mindpass ${c}${arg ? ` ${arg}` : ''}`, perChat: true };

/** A Space id (a ULID). */
const SPACE_ID = /^[0-9A-Za-z]{26}$/;

/**
 * The command a prompt is, or null. Accepted, as the whole prompt and nothing else:
 *
 * - `mindpass <command>`, the way the README tells users to type it. Typed as words, a command takes no argument,
 *   except `mindpass space <name>`, and only when `<name>` is `default`, a Space id, or exactly the name of a Space
 *   this connection is known to offer (`knownSpaces`: the names and ids remembered in state.json, read without asking
 *   MindPass). A sentence that merely starts with the words ("mindpass connect to what?", "mindpass space names can
 *   include emoji") is a prompt and goes to the model.
 * - `/mindpass:<command> [arg]`, as in Claude Code, in case Cursor hands an unknown slash command to the hook as text.
 * - `/mindpass-<command> [arg]`, the plugin's own slash commands (plugin/commands), in case Cursor hands the hook the
 *   command's name instead of its text (whose text is `mindpass <command>` and is caught by the first form).
 */
export function promptCommand(prompt: string, knownSpaces: () => string[] = () => []): { name: Command; arg: string } | null {
  if (typeof prompt !== 'string') return null;
  const text = prompt.trim();
  const named = /^\/(?:mindpass:)?mindpass-([a-z]+)(?=\s|$)([\s\S]*)$/i.exec(text);
  const slashed = named ? `/mindpass:${named[1]}${named[2]}` : text;
  // agent-core applies the rules for the word form; the known names and ids are each passed as both.
  const c = parseCommand(slashed, { words: true, spaces: knownSpaces().map((s) => ({ id: s, name: s })) });
  if (!c || slashed.startsWith('/') || c.arg === '' || c.name !== 'space') return c;
  const arg = c.arg.toLowerCase();
  if (arg === 'default' || SPACE_ID.test(c.arg)) return c;
  return knownSpaces().some((s) => s.toLowerCase() === arg) ? c : null;
}
