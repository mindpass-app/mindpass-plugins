/**
 * Gemini CLI's hook events and answers (docs/hooks/reference.md of Gemini CLI 0.71.1, and
 * packages/core/src/hooks/types.ts), mapped to agent-core's events (answerEvent's kinds; toCoreEvent
 * gives the Claude Code-shaped event the transcript reader is handed).
 *
 *   SessionStart -> start   (SessionStart)      one line saying whether MindPass is connected
 *   BeforeAgent  -> prompt  (UserPromptSubmit)  saved context for the prompt, as hookSpecificOutput.additionalContext
 *   AfterAgent   -> turnEnd (Stop)              suggestions from what the user wrote in the turn's prompt
 *
 * SessionEnd is not used: agent-core's session-end sweep reads what a turn end missed from a
 * transcript, and here every turn's prompt is handed over at AfterAgent; nothing of a prompt is
 * kept between hooks to sweep up later.
 */
import type { CoreAnswer, HookEvent, HookOutput, PluginEvent } from '@mindpass/agent-core';

export const EVENTS = { SessionStart: 'SessionStart', BeforeAgent: 'UserPromptSubmit', AfterAgent: 'Stop' } as const;
export const KINDS = { SessionStart: 'start', BeforeAgent: 'prompt', AfterAgent: 'turnEnd' } as const satisfies Record<keyof typeof EVENTS, PluginEvent['kind']>;
export type GeminiEvent = keyof typeof EVENTS;

export const isGeminiEvent = (name: unknown): name is GeminiEvent => typeof name === 'string' && Object.hasOwn(EVENTS, name);

/** What a hook prints on standard output; Gemini CLI parses it as JSON. */
export interface GeminiOutput {
  systemMessage?: string;
  decision?: 'deny';
  reason?: string;
  hookSpecificOutput?: { hookEventName: 'BeforeAgent'; additionalContext: string };
}

/** The event agent-core takes for a Gemini CLI event; `prompt` replaced by the user's own text. */
export function toCoreEvent(event: HookEvent & { hook_event_name: GeminiEvent }, prompt?: string): HookEvent {
  const core: HookEvent = { ...event, hook_event_name: EVENTS[event.hook_event_name] };
  if (prompt !== undefined) core.prompt = prompt;
  // The model's answer is never read, nor handed on.
  delete core.prompt_response;
  return core;
}

/**
 * agent-core's answer in Gemini CLI's shape. Only a line for the user and, before a prompt, the
 * context: never a decision, `continue` or anything else that changes what Gemini CLI does.
 * (Gemini CLI escapes `<` and `>` in additionalContext and wraps it in `<hook_context>`.)
 */
export function toGeminiOutput(out: HookOutput | null, event: GeminiEvent): GeminiOutput | null {
  if (!out || typeof out !== 'object') return null;
  const r: GeminiOutput = {};
  if (typeof out.systemMessage === 'string' && out.systemMessage) r.systemMessage = out.systemMessage;
  const context = out.hookSpecificOutput?.additionalContext;
  if (event === 'BeforeAgent' && typeof context === 'string' && context) r.hookSpecificOutput = { hookEventName: 'BeforeAgent', additionalContext: context };
  return Object.keys(r).length ? r : null;
}

/** agent-core's answer (answerEvent) in Gemini CLI's shape: toGeminiOutput of it as agent-core's handleHookEvent would write it. */
export function geminiAnswer(a: CoreAnswer, event: GeminiEvent): GeminiOutput | null {
  if (event === 'BeforeAgent') {
    if (!a.context) return null;
    return toGeminiOutput({ ...(a.line ? { systemMessage: a.line } : {}), hookSpecificOutput: { hookEventName: EVENTS[event], additionalContext: a.context } }, event);
  }
  return a.line ? toGeminiOutput({ systemMessage: a.line }, event) : null;
}

/**
 * The answer to a `/mindpass:<command>`: the prompt is denied, so it is dropped from the
 * conversation and never reaches the model, and Gemini CLI shows "Agent execution blocked: <reason>".
 * No systemMessage: Gemini CLI would show it a second time, and it takes the place of the reason.
 */
export const commandAnswer = (text: string): GeminiOutput => ({ decision: 'deny', reason: text });
