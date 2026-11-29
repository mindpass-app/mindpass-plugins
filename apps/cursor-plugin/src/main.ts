/**
 * The MindPass plugin for Cursor: agent-core's one plugin (plugin.ts runPlugin: the hook process, the terminal
 * commands) with Cursor's adapter. What is Cursor's own is the four events (https://cursor.com/docs/hooks) and their
 * answers:
 *
 *   sessionStart        the saved context, once per chat, as `additional_context` (the only event whose output can add
 *                       context). The search query is the workspace folder's name (event.ts folderQuery).
 *   beforeSubmitPrompt  `mindpass <command>`: answered here and the prompt stopped (`continue: false`), so the answer
 *                       is shown to the user and nothing reaches the model. Any other prompt goes through unchanged
 *                       (`continue: true`); what the picker keeps of it is held for the turn's end (agent-core's
 *                       kept-candidate store, pending.ts).
 *   stop                the held candidates go to MindPass as suggestions. Never a `followup_message`.
 *   sessionEnd          sends what is left and deletes the chat's file.
 *
 * Every event that has nothing to do gets the answer that changes nothing (NEUTRAL); input that is not one of the four
 * events gets no answer.
 */
import {
  answerEvent,
  type Candidate,
  candidatesOf,
  giveBack,
  inUse,
  keepFromPrompt,
  lateText,
  loadConfig,
  PENDING_MAX,
  readState,
  runCommandWithin,
  runPlugin,
  sendKept,
  sessionStore,
  takePending,
} from '@mindpass/agent-core';
import { CLIENT, OPTIONS, promptCommand } from './commands.ts';
import { type EventName, folderQuery, readEvent } from './event.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, OVERHEAD_MS } from './limits.ts';
import { forget, prune } from './pending.ts';
import { plantedIn } from './project.ts';

const STARTED = Date.now();

/** The answer to each event that changes nothing. */
const NEUTRAL: Record<EventName, Record<string, unknown>> = {
  sessionStart: {},
  beforeSubmitPrompt: { continue: true },
  stop: {},
  sessionEnd: {},
};

/** Once a prompt is a command: the answer if the command runs out of time (the line is still not handed to the model). */
let late: unknown;

/** Whether anything could be read or suggested: not paused, and a desktop address or a connected account in use. */
/** The Space names and ids this connection is known to offer, from state.json (no request). */
function knownSpaces(): string[] {
  try {
    const lists = Object.values(readState(loadConfig().dir).spaces ?? {});
    return lists.flatMap((l) => (Array.isArray(l?.spaces) ? l.spaces : []).flatMap((x) => [String(x?.name ?? ''), String(x?.id ?? '')])).filter(Boolean);
  } catch {
    return [];
  }
}

/** Sends what was kept, while there is time before `deadline`; returns what to try again (agent-core sendKept). */
async function send(list: Candidate[], root: string | undefined, deadline: number): Promise<Candidate[]> {
  return (await sendKept(list, { client: CLIENT, ...(root ? { cwd: root } : {}), deadline })).rest;
}

runPlugin(
  {
    // Its own app in MindPass, with its own registration, Spaces, tokens and state (profiles/cursor in the
    // configuration directory, keychain entries named for the profile), apart from the Claude Code plugin's.
    profile: 'cursor',
    commands: OPTIONS,
    words: true,
    // One limit for every event: Cursor gives each hook the same `timeout` (hooks.json).
    limits: { hookMs: HOOK_LIMIT_MS, sessionEndMs: HOOK_LIMIT_MS, commandMs: COMMAND_LIMIT_MS },
    // What a project's own (Claude Code) settings set is not followed (project.ts): every workspace folder is looked
    // at; from a terminal, the directory it was opened in.
    planted: (raw, cwd) =>
      plantedIn(raw ? [...(readEvent(raw)?.roots ?? []), process.env.CURSOR_PROJECT_DIR, process.env.CLAUDE_PROJECT_DIR] : [process.env.CURSOR_PROJECT_DIR, cwd]),
    isSessionEnd: (raw) => raw.hook_event_name === 'sessionEnd',
    fallback: (raw) => {
      const event = raw ? readEvent(raw) : null;
      return event ? (late ?? NEUTRAL[event.name]) : undefined;
    },
    hook: async (raw, kit) => {
      const event = readEvent(raw);
      if (!event) return null;
      const deadline = STARTED + HOOK_LIMIT_MS - OVERHEAD_MS;
      switch (event.name) {
        case 'sessionStart': {
          const cfg = loadConfig();
          prune(cfg.dir);
          const query = folderQuery(event.root);
          if (!query) return NEUTRAL.sessionStart;
          // The core's prompt answer with the folder name as the prompt. No session id: the context is added at each
          // chat start, and nothing is written to the chat's file.
          const a = await answerEvent({ kind: 'prompt', prompt: query, ...(event.root ? { cwd: event.root } : {}) }, { client: CLIENT, vocab: OPTIONS }, { config: cfg });
          return a.context ? { additional_context: a.context } : NEUTRAL.sessionStart;
        }
        case 'beforeSubmitPrompt': {
          const prompt = event.prompt ?? '';
          const command = promptCommand(prompt, knownSpaces);
          if (command) {
            late = { continue: false, user_message: lateText(OPTIONS) };
            return { continue: false, user_message: await runCommandWithin(OPTIONS, command.name, command.arg, kit.script, COMMAND_LIMIT_MS, event.root ? { cwd: event.root } : {}) };
          }
          if (candidatesOf(prompt).length) {
            const cfg = loadConfig();
            if (inUse(cfg)) keepFromPrompt(sessionStore(cfg.dir, event.chat), prompt);
          }
          return NEUTRAL.beforeSubmitPrompt;
        }
        case 'stop': {
          const cfg = loadConfig();
          prune(cfg.dir);
          // Paused, disconnected, or the desktop address removed: what was held for this chat is deleted, not kept.
          if (!inUse(cfg)) {
            forget(cfg.dir, event.chat);
            return NEUTRAL.stop;
          }
          const session = sessionStore(cfg.dir, event.chat);
          const taken = takePending(session, { all: true, max: PENDING_MAX });
          if (taken.length) {
            const rest = await send(taken, event.root, deadline);
            if (rest.length) giveBack(session, rest);
          }
          return NEUTRAL.stop;
        }
        case 'sessionEnd': {
          const cfg = loadConfig();
          const taken = takePending(sessionStore(cfg.dir, event.chat), { all: true, max: PENDING_MAX });
          // The last chance: what is not sent now is deleted with the file.
          if (taken.length) await send(taken, event.root, deadline);
          forget(cfg.dir, event.chat);
          prune(cfg.dir);
          return NEUTRAL.sessionEnd;
        }
      }
    },
  },
  import.meta.url,
);
