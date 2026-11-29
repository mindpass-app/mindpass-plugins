/**
 * What the hook prints, in the shapes Codex CLI accepts.
 *
 * Codex refuses any output field it does not know (its output types are `deny_unknown_fields`,
 * codex-rs/hooks/src/schema.rs at rust-v0.172.0) and then reports the hook as failed, so nothing
 * agent-core might add for another agent is passed through unchecked.
 */
import { COMMANDS, type HookOutput } from '@mindpass/agent-core';

/** What `mindpass` alone, or `mindpass help`, answers in a prompt. */
export const HELP = [
  'MindPass: commands (type one as the whole prompt):',
  '  mindpass connect       connect this computer to your MindPass account, in your browser',
  '  mindpass connect code  connect with a code instead',
  '  mindpass status        connection, Space, and the memories last used',
  '  mindpass pause         stop reading and suggesting (mindpass resume turns it back on)',
  '  mindpass space [name]  list your Spaces, or choose one',
  '  mindpass disconnect    delete the tokens on this computer',
].join('\n');

export const USAGE = `Usage: mindpass.mjs ${COMMANDS.filter((c) => c !== 'space').join(' | ')} | space [name] | desktop <http://127.0.0.1:port/mcp>`;

/**
 * agent-core's answer for one event in the shape Codex takes: `systemMessage` (shown to the user as
 * a warning line), and `hookSpecificOutput.additionalContext` for the two events that may add
 * context for the model. SessionEnd prints nothing.
 */
export function forCodex(eventName: string | undefined, out: HookOutput | null | undefined): Record<string, unknown> | null {
  if (!out || typeof out !== 'object' || !eventName || eventName === 'SessionEnd') return null;
  const shaped: Record<string, unknown> = {};
  if (typeof out.systemMessage === 'string' && out.systemMessage) shaped.systemMessage = out.systemMessage;
  const extra = out.hookSpecificOutput;
  if (
    (eventName === 'UserPromptSubmit' || eventName === 'SessionStart') &&
    extra &&
    extra.hookEventName === eventName &&
    typeof extra.additionalContext === 'string' &&
    extra.additionalContext
  ) {
    shaped.hookSpecificOutput = { hookEventName: eventName, additionalContext: extra.additionalContext };
  }
  return Object.keys(shaped).length ? shaped : null;
}

/**
 * Stops the turn and shows `reason` to the user. A blocked prompt is not recorded in the
 * conversation and does not reach the model (codex-rs/core/src/session/turn.rs,
 * run_hooks_and_record_inputs). No additionalContext goes with it: Codex keeps a blocked hook's
 * context for later turns.
 */
export const block = (reason: string) => ({ decision: 'block', reason: reason.trim() || 'MindPass.' });
