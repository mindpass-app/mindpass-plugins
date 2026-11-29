/**
 * The MindPass plugin for GitHub Copilot (Copilot CLI, and Copilot in VS Code, which loads the plugins the CLI
 * installed): agent-core's one plugin (plugin.ts) with Copilot's adapter. Copilot's events
 * (https://docs.github.com/en/copilot/reference/hooks-reference, `copilot help hooks`):
 *
 *   sessionStart         the start line, and the saved context once, as `additionalContext`, looked up with the
 *                        working folder's name (event.ts folderQuery: never a path).
 *   userPromptSubmitted  the saved context for this prompt, as `additionalContext` (the prompt, without its `@`
 *                        references, is the query), and what the picker keeps of the prompt is held for the turn's end
 *                        (agent-core pending.ts).
 *   agentStop            the held candidates go to MindPass as suggestions. Never a `decision`.
 *   preCompact           the context last added is forgotten, so the next prompt gets it again.
 *   sessionEnd           what is left is sent; nothing is kept after it.
 *
 * `additionalContext` at userPromptSubmitted: GitHub's hooks reference says a command hook's output there is dropped;
 * Copilot CLI 1.0.117's own `copilot help hooks` says "userPromptSubmitted and postToolUse hooks can add
 * `additionalContext` for the model", and a run of 1.0.117 against a stand-in model showed it arrive, after the prompt
 * inside `<system_reminder>` (README, "What was verified"). Where it is dropped, the prompt goes on unchanged and only
 * the session-start context is there.
 *
 * Copilot cannot block or answer a prompt from a command hook, so the commands run from a terminal (commands.ts).
 *
 * This plugin is its own app in MindPass: the profile 'copilot' gives it a connection, Spaces, tokens and state of its
 * own, apart from the other plugins', so the user chooses what Copilot may read.
 */
import { createHash } from 'node:crypto';
import {
  answerEvent,
  type Candidate,
  candidatesOf,
  contextFor,
  DEFAULTS,
  forgetContext,
  giveBack,
  inUse as coreInUse,
  type HookEventJson,
  loadConfig,
  pluginArgs,
  runPlugin,
  sendKept,
  sessionStore,
  suggestionLine,
  sweepPending,
  takePending,
  traceLine,
} from '@mindpass/agent-core';
import { CLIENT, OPTIONS, PROFILE, SCRIPT, USAGE } from './commands.ts';
import { type CopilotEvent, folderQuery, hasReference, queryOf, readEvent } from './event.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, SESSION_END_LIMIT_MS } from './limits.ts';
import { dropCopilotSettings, settingsDirs } from './project.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** The event's name as plugin/hooks.json passes it: `hook <name>`. */
const argName = (): string | undefined => pluginArgs(SCRIPT)[1];

/**
 * A line for the user. Copilot CLI shows a progress line (`{"type":"progress","message":...}` on a line of its own) in
 * its timeline and removes it before it reads the hook's answer. Copilot CLI sets COPILOT_CLI=1 in its hooks
 * (`copilot help environment`); anywhere else a progress line is not documented, and extra output could make the
 * answer unreadable, so a line is printed there only when nothing else is (`alone`).
 */
function withLine(line: string | undefined, answer: Record<string, unknown> | null, temporary = false): unknown {
  if (!line) return answer;
  const progress = JSON.stringify({ type: 'progress', message: line, ...(temporary ? { temporary: true } : {}) });
  if (!answer) return progress;
  return process.env.COPILOT_CLI === '1' ? `${progress}\n${JSON.stringify(answer)}` : answer;
}

/** Whether anything could be read or suggested (agent-core inUse). */
function inUse(): boolean {
  try {
    return coreInUse(loadConfig());
  } catch {
    return false;
  }
}

const session = (ev: CopilotEvent) => sessionStore(loadConfig().dir, ev.sessionId);

/** Drops kept candidates older than a day from sessions that never ended. Never throws. */
function sweep(): void {
  try {
    sweepPending(loadConfig().dir);
  } catch {
    /* nothing to sweep */
  }
}

/** Removes a session's kept candidates without sending them (paused, disconnected). Never throws. */
function discard(ev: CopilotEvent): void {
  try {
    takePending(session(ev), { all: true });
  } catch {
    /* nothing kept */
  }
}

/** The session and its working directory: the event's own `cwd` (the hook process runs in the plugin's folder). */
const common = (ev: CopilotEvent) => ({ ...(ev.sessionId ? { sessionId: ev.sessionId } : {}), ...(ev.cwd ? { cwd: ev.cwd } : {}) });


async function sessionStart(ev: CopilotEvent): Promise<unknown> {
  sweep();
  const a = await answerEvent({ kind: 'start', ...common(ev) }, { client: CLIENT, vocab: OPTIONS });
  // A resumed session already holds what was added before; a subagent gets its context from the turn that started it.
  if (ev.source !== 'resume' && !ev.subagent && inUse()) {
    const query = folderQuery(ev.cwd);
    if (query) {
      const r = await contextFor(query, { ...(ev.cwd ? { cwd: ev.cwd } : {}), client: CLIENT });
      if (r.text) {
        // The first prompt's lookup adds nothing when it finds this same text (agent-core answerEvent's rule).
        try {
          const hash = createHash('sha256').update(r.text).digest('hex').slice(0, 24);
          session(ev).update((s) => {
            s.contextHash = hash;
          });
        } catch {
          /* the text is simply added again at the first prompt */
        }
        return withLine(traceLine(OPTIONS, r), { additionalContext: r.text });
      }
    }
  }
  return withLine(a.line, null);
}

async function promptSubmitted(ev: CopilotEvent): Promise<unknown> {
  const prompt = ev.prompt;
  // A subagent's prompt was written by the model; a slash command (a skill, a custom command) is not a question to
  // look context up for, nor a statement to keep.
  if (!prompt || ev.subagent) return null;
  const query = queryOf(prompt);
  if (!query) return null;
  sweep();
  // Paused or not connected: nothing is suggested, so nothing is kept for it either. A sentence with an `@` reference
  // in it (`@src/config.ts`: a path) is not kept, so no path goes out as a suggestion.
  if (inUse()) {
    try {
      const found = candidatesOf(prompt).filter((c) => !hasReference(c.content));
      // giveBack is the kit's "add these to the session's kept candidates" (keepFromPrompt takes a whole prompt).
      if (found.length) giveBack(session(ev), found);
    } catch {
      /* an unusable configuration: nothing is kept */
    }
  }
  const a = await answerEvent({ kind: 'prompt', ...common(ev), prompt: query }, { client: CLIENT, vocab: OPTIONS });
  return a.context ? withLine(a.line, { additionalContext: a.context }, true) : null;
}

async function turnEnd(ev: CopilotEvent, kind: 'turnEnd' | 'end'): Promise<unknown> {
  if (kind === 'turnEnd' && (ev.continuing || ev.subagent)) return null;
  // Paused, disconnected, or the desktop address removed: what was held for this session is deleted, not kept.
  if (!inUse()) {
    discard(ev);
    return null;
  }
  // Taken out of the session's notes first, so only what is gone from disk is sent: one call's worth at a turn's end
  // (the rest waits for the next), everything at the session's end (agent-core sendKept batches it).
  let taken: Candidate[] = [];
  try {
    taken = takePending(session(ev), kind === 'end' ? { all: true } : {});
  } catch {
    taken = [];
  }
  const budgetMs = kind === 'end' ? DEFAULTS.sessionEndSaveBudgetMs : DEFAULTS.saveBudgetMs;
  const r = taken.length ? await sendKept(taken, { client: CLIENT, ...(ev.cwd ? { cwd: ev.cwd } : {}), budgetMs, deadline: Date.now() + budgetMs, atLeastOnce: true }) : { sent: 0, rest: [], link: null };
  // A failure that may pass: tried again at the next turn's end (what did go out is remembered and not sent twice).
  if (kind === 'turnEnd' && r.rest.length) {
    try {
      giveBack(session(ev), r.rest);
    } catch {
      /* dropped */
    }
  }
  const a = { line: r.sent > 0 ? suggestionLine(r.sent, r.link) : undefined };
  // agentStop reads only `decision` and `reason`: a line alone changes nothing whoever reads it.
  return kind === 'turnEnd' ? withLine(a.line, null, true) : null;
}

function preCompact(ev: CopilotEvent): null {
  try {
    forgetContext(session(ev));
  } catch {
    /* nothing to forget */
  }
  return null;
}

async function answer(raw: HookEventJson, arg: string | undefined): Promise<unknown> {
  const ev = readEvent(raw, arg);
  if (!ev) return null;
  switch (ev.name) {
    case 'sessionStart':
      return sessionStart(ev);
    case 'userPromptSubmitted':
      return promptSubmitted(ev);
    case 'agentStop':
      return turnEnd(ev, 'turnEnd');
    case 'sessionEnd':
      return turnEnd(ev, 'end');
    case 'preCompact':
      return preCompact(ev);
  }
}

runPlugin(
  {
    profile: PROFILE,
    commands: OPTIONS,
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: SESSION_END_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    planted: (event, cwd) => {
      // A hook: the session's folder (the hook process itself runs in the plugin's folder). A terminal command: where
      // it is run.
      const dirs = event ? settingsDirs({ eventCwd: str(event.cwd) ?? str(event.workingDirectory), env: process.env }) : settingsDirs({ cwd });
      // Copilot's own repository settings (project.ts); the kit's source reads Claude Code's.
      dropCopilotSettings(process.env, dirs);
      return { claudeSettings: dirs };
    },
    isSessionEnd: (event) => readEvent(event, argName())?.name === 'sessionEnd',
    // Past the limit the hook prints nothing: Copilot then carries on as if no hook ran.
    fallback: () => null,
    hook: (event) => answer(event, argName()),
    usage: USAGE,
  },
  import.meta.url,
);
