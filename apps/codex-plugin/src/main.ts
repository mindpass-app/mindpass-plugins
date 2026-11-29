/**
 * The MindPass plugin for Codex CLI: agent-core's one plugin (plugin.ts) with Codex's adapter. What is Codex's own:
 * its event shape, commands typed as words (its prompt box refuses an unknown slash command), its own command lines
 * and /review prompts left alone (slash.ts), the save candidates kept between a prompt and its turn end instead of a
 * transcript reader (agent-core's pending store: Codex's rollout file is not a stable format), and output in exactly
 * the fields Codex accepts (output.ts).
 *
 * This plugin is its own app in MindPass: the profile 'codex' gives it a connection, Spaces, tokens and state of its
 * own, apart from the Claude Code plugin's, so the user chooses what Codex may read.
 */
import {
  answerEvent,
  type Candidate,
  type HookEventJson,
  type HookKit,
  keepFromPrompt,
  loadConfig,
  type PluginEvent,
  readState,
  runPlugin,
  sessionStore,
  sweepPending,
  takePending,
} from '@mindpass/agent-core';
import { CLIENT, OPTIONS, PROFILE } from './commands.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, SESSION_END_LIMIT_MS } from './limits.ts';
import { block, forCodex, HELP, USAGE } from './output.ts';
import { isCodexCommand, isReviewPrompt } from './slash.ts';

const KINDS: Record<string, PluginEvent['kind']> = { UserPromptSubmit: 'prompt', SessionStart: 'start', Stop: 'turnEnd', SessionEnd: 'end' };

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Drops kept candidates older than a day from sessions that never ended. Never throws. */
function sweep(): void {
  try {
    sweepPending(loadConfig().dir);
  } catch {
    /* nothing to sweep */
  }
}

/** Keeps the prompt's save candidates for this session. Never throws. */
function keep(sessionId: string | undefined, prompt: string): void {
  try {
    const cfg = loadConfig();
    // Paused: nothing is suggested, so nothing is kept for it either.
    if (readState(cfg.dir).paused) return;
    keepFromPrompt(sessionStore(cfg.dir, sessionId), prompt);
  } catch {
    /* an unusable configuration: nothing is kept */
  }
}

/**
 * What a turn end (at most one call's worth; the rest waits for the next) or the session end (the last of them, the
 * rest dropped) hands over: taken out of the session's real notes first, so only what is gone from disk is sent.
 */
function candidates(ev: PluginEvent): Candidate[] {
  try {
    return takePending(sessionStore(loadConfig().dir, ev.sessionId), ev.kind === 'end' ? { all: true } : {});
  } catch {
    return [];
  }
}

async function hook(event: HookEventJson, kit: HookKit): Promise<unknown> {
  const name = str(event.hook_event_name);
  const kind = name ? KINDS[name] : undefined;
  if (!kind) return null;
  const sessionId = str(event.session_id);
  const cwd = str(event.cwd);
  const prompt = str(event.prompt);
  if (kind === 'prompt') {
    if (!prompt) return null;
    // A subagent's prompt (agent_id is set) was written by the model, not typed: it is never a command, nothing in it
    // is kept, and it is not looked up (the turn that started it was).
    if (event.agent_id !== undefined || event.agent_type !== undefined) return null;
    // `mindpass <command>` is answered here: the text is shown to the user and the prompt is blocked, so it does not
    // go to the model (no tokens, and a connection code is not sent to one). Only the bare command counts ("mindpass
    // pause button is broken" is a prompt), and `mindpass space <name>` only for a Space this connection is known to
    // offer (the Spaces cached in state.json, read without asking MindPass).
    const command = await kit.command(prompt);
    if (command) return block(command.text);
    if (/^\s*mindpass(?:\s+help)?\s*$/i.test(prompt)) return block(HELP);
    // One of Codex's own command lines, or the prompt Codex writes for a /review thread: not a question to look
    // context up for, and nothing in it to keep.
    if (isCodexCommand(prompt) || isReviewPrompt(prompt)) return null;
    // Here too, not only at session start: the prompt hook may be the only one the user trusted.
    sweep();
    keep(sessionId, prompt);
  }
  if (kind === 'start') sweep();
  const a = await answerEvent(
    { kind, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}), ...(prompt ? { prompt } : {}), continuing: event.stop_hook_active === true },
    { client: CLIENT, vocab: OPTIONS, candidates },
  );
  if (kind === 'prompt') return a.context ? forCodex(name, { ...(a.line ? { systemMessage: a.line } : {}), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: a.context } }) : null;
  return forCodex(name, a.line ? { systemMessage: a.line } : null);
}

runPlugin(
  {
    profile: PROFILE,
    commands: OPTIONS,
    words: true,
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: SESSION_END_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    isSessionEnd: (event) => event.hook_event_name === 'SessionEnd',
    // Past the limit the hook prints nothing: Codex then carries on as if no hook ran.
    fallback: () => null,
    hook,
    usage: USAGE,
  },
  import.meta.url,
);
