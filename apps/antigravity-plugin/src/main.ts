/**
 * The MindPass plugin for Google Antigravity: agent-core's one plugin (plugin.ts) with Antigravity's adapter.
 *
 *   SessionStart   one line for the user (whether MindPass is connected), shown and not sent to the model.
 *   PreInvocation  Antigravity runs it before every model call. A command (`mindpass status`, `/mindpass:status`)
 *                  is answered with an `errorMessage` step and `terminationBehavior: "terminate"`, so the answer is
 *                  shown and the model is not called. On the first call of a user's turn only (event.ts isNewTurn),
 *                  any other prompt gets the saved context as a `systemMessage` step, with the trace line for the
 *                  user in its `renderInfo.markdown` (which the model does not get; output.ts). Calls inside the
 *                  turn's tool loop add nothing: an injected step stays in the conversation.
 *   Stop           what the user typed (`lastUserInput`, never the model's text) goes through agent-core's picker,
 *                  and what it keeps is sent as suggestions. Always `{}`: the agent is never kept running.
 *
 * Every answer is JSON on standard output, exit code 0, nothing on standard error (https://antigravity.google/docs/hooks).
 * A subagent's conversation (its "user input" is written by the model) gets nothing at all.
 */
import { fileURLToPath } from 'node:url';
import { answerEvent, candidatesOf, forgetContext, type HookEventJson, lateText, loadConfig, pluginArgs, runPlugin, type SessionStore, sessionStore } from '@mindpass/agent-core';
import { CLIENT, OPTIONS, PROFILE } from './commands.ts';
import { type AntigravityEvent, commandIn, commandText, hashOf, isNewTurn, isSlashCommand, looksLikeOurCommand, readEvent, type TurnNotes, typedText } from './event.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS } from './limits.ts';
import { forUser, terminate, withContext } from './output.ts';
import { plantedSources } from './project.ts';

const SCRIPT = fileURLToPath(import.meta.url);
/** The event named on the hook line in hooks.json (`hook <Event>`). */
const HOOK_LINE_EVENT = pluginArgs(SCRIPT)[1];

function notesOf(ev: AntigravityEvent): SessionStore | null {
  if (!ev.conversationId) return null;
  try {
    return sessionStore(loadConfig().dir, ev.conversationId);
  } catch {
    return null;
  }
}

const read = (s: SessionStore | null): TurnNotes => {
  try {
    return (s?.get() ?? {}) as TurnNotes;
  } catch {
    return {};
  }
};

const note = async (s: SessionStore | null, change: (n: TurnNotes) => void): Promise<void> => {
  try {
    await s?.updateAsync((n) => change(n as TurnNotes));
  } catch {
    /* noted again next time */
  }
};

/** What the turn's input is, for the lookup and the picker: typed text that is no command, no slash command and no skill's contents. */
function questionOf(ev: AntigravityEvent): string | null {
  if (!ev.input || commandIn(ev.input)) return null;
  const text = typedText(ev.input);
  if (!text || looksLikeOurCommand(text) || isSlashCommand(text, ev.workspaces)) return null;
  return text;
}

async function preInvocation(ev: AntigravityEvent, command: (prompt: string) => Promise<{ text: string } | null>): Promise<unknown> {
  if (!ev.input) return {};
  const session = notesOf(ev);
  const notes = read(session);
  const fresh = isNewTurn(ev, notes);
  // Fewer steps than at the last call: the conversation was compacted or rewound, and the context added earlier may be gone.
  const shrank = ev.initialNumSteps !== undefined && typeof notes.steps === 'number' && ev.initialNumSteps < notes.steps;
  if (shrank && session) forgetContext(session);
  await note(session, (n) => {
    if (ev.initialNumSteps !== undefined) n.steps = ev.initialNumSteps;
    if (fresh) {
      n.turn = hashOf(ev.input!);
      if (ev.executionId) n.execution = ev.executionId;
      delete n.stopped;
    }
  });
  // A command is answered whenever it is the input, not only on a turn's first call: it must never reach the model.
  const c = await command(commandText(ev.input));
  if (c) return terminate(c.text);
  if (!fresh) return {};
  const question = questionOf(ev);
  if (!question) return {};
  const a = await answerEvent({ kind: 'prompt', prompt: question, ...(ev.conversationId ? { sessionId: ev.conversationId } : {}), ...(ev.cwd ? { cwd: ev.cwd } : {}) }, { client: CLIENT, vocab: OPTIONS });
  return a.context ? { injectSteps: [withContext(a.context, a.line)] } : {};
}

/** A turn that another hook (or this plugin) ended before the model, or that the user cancelled: nothing of it is suggested. */
const NOT_SUGGESTED = /^(TERMINAL_CUSTOM_HOOK|USER_CANCELED)$/i;

async function stop(ev: AntigravityEvent): Promise<unknown> {
  const session = notesOf(ev);
  const notes = read(session);
  // A Stop hook (another plugin's) kept the agent going: this turn's input was handled at its first Stop.
  if (ev.continuationActive) return {};
  const question = ev.terminationReason && NOT_SUGGESTED.test(ev.terminationReason) ? null : questionOf(ev);
  const picked = question ? hashOf(question) : undefined;
  const again = picked !== undefined && notes.picked === picked;
  await note(session, (n) => {
    n.stopped = true;
    if (picked) n.picked = picked;
  });
  if (!question || again) return {};
  const list = candidatesOf(question);
  if (!list.length) return {};
  await answerEvent({ kind: 'turnEnd', ...(ev.conversationId ? { sessionId: ev.conversationId } : {}), ...(ev.cwd ? { cwd: ev.cwd } : {}) }, { client: CLIENT, vocab: OPTIONS, candidates: () => list });
  return {};
}

runPlugin(
  {
    profile: PROFILE,
    commands: OPTIONS,
    words: true,
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: HOOK_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    planted: (event: HookEventJson | null, cwd: string) => plantedSources(event, cwd),
    fallback: (raw) => {
      const ev = raw ? readEvent(raw, HOOK_LINE_EVENT) : null;
      if (!ev) return undefined;
      // Out of time on a command: it still does not go to the model.
      if (ev.name === 'PreInvocation' && !ev.subagent && commandIn(ev.input)) return terminate(lateText(OPTIONS));
      return {};
    },
    hook: async (raw, kit) => {
      const ev = readEvent(raw, HOOK_LINE_EVENT);
      if (!ev) return null;
      if (ev.subagent) return {};
      if (ev.name === 'PreInvocation') return preInvocation(ev, kit.command);
      if (ev.name === 'Stop') return stop(ev);
      const a = await answerEvent({ kind: 'start', ...(ev.conversationId ? { sessionId: ev.conversationId } : {}), ...(ev.cwd ? { cwd: ev.cwd } : {}) }, { client: CLIENT, vocab: OPTIONS });
      return a.line ? { injectSteps: [forUser(a.line)] } : {};
    },
    usage: 'Usage: mindpass.mjs connect [--code] | status | pause | resume | disconnect | space [name] | desktop <http://127.0.0.1:port/mcp>',
  },
  import.meta.url,
);
