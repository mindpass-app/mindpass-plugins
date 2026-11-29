/**
 * What the hook prints, in the shapes Devin documents (https://docs.devin.ai/cli/extensibility/hooks/overview.md,
 * "Output format"), and nothing else.
 *
 * Devin reads a hook's standard output into typed structures (its binary names an internally tagged
 * `ClaudeHookSpecificOutput` and reports "Hook output is not a JSON hook output object"), so nothing agent-core or
 * another adapter might add (Claude Code's `suppressOriginalPrompt`, say) is passed through: an output that failed to
 * parse would lose the block, and the command line would go to the model.
 *
 * - UserPromptSubmit: `hookSpecificOutput.additionalContext`, and the trace line as `systemMessage` (a field Devin's
 *   output type has; where Devin shows it is not documented); or a block (below).
 * - SessionStart and Stop: the line as `systemMessage` only. Never a `decision`: a SessionStart block refuses the
 *   session, and a Stop block makes the agent go on.
 * - SessionEnd and PostCompaction: nothing.
 */
import type { CoreAnswer } from '@mindpass/agent-core';

export type DevinOutput = { decision: 'block'; reason: string; systemMessage: string } | { systemMessage?: string; hookSpecificOutput?: { hookEventName: 'UserPromptSubmit'; additionalContext: string } };

/** agent-core's answer for one event in the shape Devin takes, or null to print nothing. */
export function forDevin(eventName: string | undefined, a: CoreAnswer | null | undefined): DevinOutput | null {
  if (!a || typeof a !== 'object') return null;
  const line = typeof a.line === 'string' && a.line ? a.line : undefined;
  if (eventName === 'UserPromptSubmit') {
    if (typeof a.context !== 'string' || !a.context) return null;
    return { ...(line ? { systemMessage: line } : {}), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: a.context } };
  }
  if (eventName === 'SessionStart' || eventName === 'Stop') return line ? { systemMessage: line } : null;
  return null;
}

/**
 * Blocks the prompt: it is not sent to the model, and `reason` is the answer. Devin documents the reason as "shown to
 * the agent"; its binary has a `PromptBlocked` event among those it sends to the screen (README, "Evidence"). Whether
 * the user sees it is not confirmed, so the same text also goes in `systemMessage` (a field of the same output type as
 * `decision` and `reason`): at worst the answer is shown twice, never not at all. Nothing secret goes in either
 * (commands.ts, connectInTerminal; main.ts, the status answer).
 */
export const block = (reason: string): DevinOutput => {
  const text = reason.trim() || 'MindPass.';
  return { decision: 'block', reason: text, systemMessage: text };
};
