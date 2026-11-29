/**
 * The MindPass plugin for Devin (the Devin CLI, and Devin Local in Devin Desktop, which runs the same agent harness and
 * the same hooks): agent-core's one plugin (plugin.ts) with Devin's adapter.
 *
 *   node mindpass.mjs hook               one hook event as JSON on standard input (hooks.json)
 *   node mindpass.mjs <command> ...      a command from a terminal: connect, status, pause, resume, space, disconnect
 *   node mindpass.mjs desktop <url>      use the desktop app; the token is read from standard input
 *
 * What is Devin's own (https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks.md):
 *
 * - UserPromptSubmit (`prompt`): a command is answered and the prompt blocked; Devin's own command lines are left
 *   alone; otherwise the sentences worth suggesting are kept (agent-core pending.ts) and the context is added.
 * - Stop carries no prompt (`stop_hook_active`; its `last_assistant_message` is never read), so what was kept at the
 *   prompt is sent as suggestions there; SessionEnd sends what is left.
 * - PostCompaction: the context added before is gone from the conversation, so it is forgotten and the next prompt
 *   adds it again (PostCompaction cannot add context itself: only UserPromptSubmit, SessionStart and PostToolUse can).
 * - Answers in Devin's shapes only (output.ts).
 */
import { homedir } from 'node:os';
import {
  type Candidate,
  answerEvent,
  CODE_HEADER,
  DEFAULTS,
  forgetContext,
  giveBack,
  hasLocalBrowser,
  inUse as coreInUse,
  type HookEventJson,
  type HookKit,
  keepFromPrompt,
  loadConfig,
  PENDING_MAX,
  parseCommand,
  readState,
  runPlugin,
  sendKept,
  sessionStore,
  suggestionLine,
  sweepPending,
  takePending,
  updateState,
  wantsCode,
  withoutCodeRow,
} from '@mindpass/agent-core';
import { CLIENT, connectInTerminal, HELP, OPTIONS, PROFILE, USAGE } from './commands.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, SESSION_END_LIMIT_MS } from './limits.ts';
import { block, type DevinOutput, forDevin } from './output.ts';
import { isDevinCommand, ownSkill } from './slash.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Whether anything could be read or suggested (agent-core inUse). */
function inUse(): boolean {
  try {
    return coreInUse(loadConfig());
  } catch {
    return false;
  }
}

const sessionOf = (event: HookEventJson) => sessionStore(loadConfig().dir, str(event.session_id));

function sweep(): void {
  try {
    sweepPending(loadConfig().dir);
  } catch {
    /* nothing to sweep */
  }
}

/** Sends kept candidates as suggestions (agent-core sendKept): how many MindPass took, and what to try again at the next turn end. */
async function send(list: Candidate[], cwd: string | undefined, budgetMs: number): Promise<{ sent: number; again: Candidate[]; link: string | null }> {
  if (!list.length) return { sent: 0, again: [], link: null };
  const r = await sendKept(list, { client: CLIENT, ...(cwd ? { cwd } : {}), budgetMs, deadline: Date.now() + budgetMs, atLeastOnce: true });
  return { sent: r.sent, again: r.rest, link: r.link };
}

/**
 * The status answer without a connection code: while a terminal `connect` waits for its approval, status repeats the
 * code, and a blocked prompt's reason may reach the model (output.ts, block).
 */
function withoutCode(text: string, code?: string): string {
  // The status block's row for a code in progress (agent-core wording.ts withoutCodeRow), whatever form the code takes
  // in it (the page address may carry it too); the whole code block (wording.ts codeText, from CODE_HEADER to the end
  // or a blank line) wherever it is; then the code itself wherever else it might be.
  let out = withoutCodeRow(text);
  const at = out.startsWith(CODE_HEADER) ? 0 : out.indexOf(`\n${CODE_HEADER}`) + 1;
  if (at > 0 || out.startsWith(CODE_HEADER)) {
    const end = out.indexOf('\n\n', at);
    out = `${out.slice(0, at)}MindPass: the code is shown in the terminal where you ran connect.${end < 0 ? '' : out.slice(end)}`;
  }
  if (code) out = out.split(code).join('(the code shown in your terminal)');
  return out;
}

function statusWithoutCode(text: string): string {
  try {
    return withoutCode(text, readState(loadConfig().dir).connecting?.userCode || undefined);
  } catch {
    return withoutCode(text);
  }
}

/** Whether an answer shows a connection code: agent-core's code text (commands.ts, codeText), or the code waiting in state.json. */
function carriesCode(text: string): boolean {
  if (text.startsWith(CODE_HEADER) || text.includes(`\n${CODE_HEADER}`) || withoutCodeRow(text) !== text) return true;
  try {
    const code = readState(loadConfig().dir).connecting?.userCode;
    return !!code && text.includes(code);
  } catch {
    return false;
  }
}

/** Forgets the connection attempt waiting in state.json (agent-core's waiting process stops once it is gone). */
function dropConnecting(): void {
  try {
    updateState(loadConfig().dir, (s) => {
      delete s.connecting;
    });
  } catch {
    /* it times out on its own */
  }
}

/** The prompt as one of this plugin's commands, answered; null when it is not one. */
async function command(prompt: string, kit: HookKit): Promise<DevinOutput | null> {
  if (/^\s*mindpass(?:[ \t]+help)?\s*$/i.test(prompt) || /^\s*\/mindpass:help\s*$/i.test(prompt)) return block(HELP);
  const skill = ownSkill(prompt);
  const line = skill ? `/mindpass:${skill.name}${skill.arg ? ` ${skill.arg}` : ''}` : prompt;
  const asked = parseCommand(line, { words: true });
  if (asked?.name === 'connect') {
    // A code is never put in a block (commands.ts, connectInTerminal): `connect code`, and `connect` where the browser
    // sign-in would connect with a code anyway, name the terminal command and start nothing.
    if (wantsCode(asked.arg)) return block(connectInTerminal(kit.script));
    if (!hasLocalBrowser()) return block(connectInTerminal(kit.script, 'no_browser'));
    // The browser sign-in, started in a process of its own: the answer is its address, which is no secret.
    const c = await kit.command(line);
    if (c && !carriesCode(c.text)) return block(c.text);
    // It still falls back to a code when 127.0.0.1 cannot be listened on: that answer is not given here either, and
    // the code waiting in the background (which nobody sees) is dropped: its process sees that and stops, storing nothing.
    if (c) dropConnecting();
    return block(connectInTerminal(kit.script, 'no_browser'));
  }
  const c = await kit.command(line);
  if (!c) return skill ? block(HELP) : null;
  return block(c.name === 'status' ? statusWithoutCode(c.text) : c.text);
}

async function answer(event: HookEventJson, kit: HookKit): Promise<DevinOutput | null> {
  const name = str(event.hook_event_name);
  const sessionId = str(event.session_id);
  const cwd = str(event.cwd) ?? str(process.env.DEVIN_PROJECT_DIR);
  const base = { ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) };

  switch (name) {
    case 'UserPromptSubmit': {
      const prompt = str(event.prompt);
      if (!prompt) return null;
      const answered = await command(prompt, kit);
      if (answered) return answered;
      // One of Devin's own command lines or skills: not a question to look context up for, and nothing in it to keep.
      if (isDevinCommand(prompt, { projectDirs: [str(process.env.DEVIN_PROJECT_DIR), cwd], home: homedir() })) return null;
      // Here too, not only at session start: a session can run for days.
      sweep();
      // Paused or not connected: nothing is suggested, so nothing is kept for it either.
      try {
        if (inUse()) keepFromPrompt(sessionOf(event), prompt);
      } catch {
        /* an unusable configuration: nothing is kept, and the lookup below says nothing either */
      }
      return forDevin(name, await answerEvent({ kind: 'prompt', ...base, prompt }, { client: CLIENT, vocab: OPTIONS }));
    }
    case 'SessionStart': {
      sweep();
      return forDevin(name, await answerEvent({ kind: 'start', ...base }, { client: CLIENT, vocab: OPTIONS }));
    }
    case 'Stop': {
      // A turn end Devin fires again because a stop hook made the agent go on: nothing is done, so a turn never loops.
      if (event.stop_hook_active === true) return null;
      const session = sessionOf(event);
      if (!inUse()) {
        // Paused, disconnected, or the desktop address removed: what was kept for this session is deleted, not sent.
        takePending(session, { all: true, max: PENDING_MAX });
        return null;
      }
      const taken = takePending(session);
      const { sent, again, link } = await send(taken, cwd, DEFAULTS.saveBudgetMs);
      if (again.length) giveBack(session, again);
      return sent > 0 ? forDevin(name, { line: suggestionLine(sent, link) }) : null;
    }
    case 'SessionEnd': {
      // The last chance: what is not sent now is dropped with the session's notes. In batches of the most one call
      // takes, while there is time for another before the hook's own limit.
      const started = Date.now();
      const session = sessionOf(event);
      let rest = takePending(session, { all: true, max: PENDING_MAX });
      if (!inUse()) return null;
      while (rest.length && Date.now() - started + DEFAULTS.sessionEndSaveBudgetMs < SESSION_END_LIMIT_MS - 500) {
        await send(rest.slice(0, DEFAULTS.maxSavesPerCall), cwd, DEFAULTS.sessionEndSaveBudgetMs);
        rest = rest.slice(DEFAULTS.maxSavesPerCall);
      }
      return null;
    }
    case 'PostCompaction': {
      forgetContext(sessionOf(event));
      return null;
    }
    default:
      return null;
  }
}

runPlugin(
  {
    profile: PROFILE,
    commands: OPTIONS,
    words: true,
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: SESSION_END_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    // Devin passes no project-set variables to hooks that its documentation names (a project's .devin/config.json takes
    // only permissions, read_config_from and hooks), but it imports Claude Code's settings files: what those set is
    // not followed, from the project's root and from the event's directory (README, "Evidence").
    planted: (event, cwd) => ({ claudeSettings: [process.env.DEVIN_PROJECT_DIR, process.env.CLAUDE_PROJECT_DIR, (event ? str(event.cwd) : undefined) ?? cwd] }),
    isSessionEnd: (event) => event.hook_event_name === 'SessionEnd',
    hook: answer,
    usage: USAGE,
  },
  import.meta.url,
);
