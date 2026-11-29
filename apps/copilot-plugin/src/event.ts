/**
 * A Copilot hook event (https://docs.github.com/en/copilot/reference/hooks-reference), reduced to the fields this
 * plugin uses. Everything else Copilot sends (the timestamp, trace context, the session's first prompt, the stop
 * reason, the transcript path, the session-end reason) is dropped here, as soon as the input is parsed. The transcript
 * (`transcriptPath`, the session's events.jsonl) is not read: its format is not documented.
 *
 * Copilot sends the camelCase payload to hooks registered under camelCase names (`sessionId`, `cwd`, `transcriptPath`,
 * and, alone in snake case, `stop_hook_active`), and the snake_case "VS Code compatible" payload to PascalCase names
 * (`hook_event_name`, `session_id`, `stop_hook_active`). The camelCase payload carries no event name, so
 * plugin/hooks.json names the event on the command line (`... hook sessionStart`). Both spellings of every field are
 * read, whichever form arrives.
 */
import { userInfo, homedir } from 'node:os';
import { basename, parse, resolve } from 'node:path';

export type EventName = 'sessionStart' | 'userPromptSubmitted' | 'agentStop' | 'preCompact' | 'sessionEnd';

const NAMES: Record<string, EventName> = {
  sessionStart: 'sessionStart',
  SessionStart: 'sessionStart',
  userPromptSubmitted: 'userPromptSubmitted',
  UserPromptSubmit: 'userPromptSubmitted',
  agentStop: 'agentStop',
  Stop: 'agentStop',
  preCompact: 'preCompact',
  PreCompact: 'preCompact',
  sessionEnd: 'sessionEnd',
  SessionEnd: 'sessionEnd',
};

export interface CopilotEvent {
  name: EventName;
  sessionId: string | undefined;
  /** The session's working directory. Read on this computer only (a `.mindpass` file, the folder's name); never sent. */
  cwd: string | undefined;
  /** userPromptSubmitted: what the user typed. */
  prompt: string | undefined;
  /** sessionStart: `startup`, `resume` or `new`. */
  source: string | undefined;
  /** The event comes from inside a subagent: its prompt was written by the model, not typed. */
  subagent: boolean;
  /** agentStop fired again because a hook made the agent continue. */
  continuing: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** The event name from the command line (`hook <name>`), else from a snake_case payload's `hook_event_name`. */
export function eventName(arg: string | undefined, raw: Record<string, unknown>): EventName | null {
  if (arg !== undefined) return NAMES[arg] ?? null;
  const n = str(raw.hook_event_name);
  return n ? (NAMES[n] ?? null) : null;
}

/** The event, or null for anything that is not one of the events this plugin answers. */
export function readEvent(raw: unknown, arg: string | undefined): CopilotEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  const name = eventName(arg, e);
  if (!name) return null;
  return {
    name,
    sessionId: str(e.sessionId) ?? str(e.session_id),
    cwd: str(e.cwd) ?? str(e.workingDirectory),
    prompt: name === 'userPromptSubmitted' && typeof e.prompt === 'string' ? e.prompt : undefined,
    source: str(e.source),
    subagent: [e.agentId, e.agent_id, e.parentAgentId, e.parent_agent_id].some((v) => v !== undefined && v !== null),
    continuing: e.stop_hook_active === true || e.stopHookActive === true,
  };
}

/**
 * A prompt that is a command line, not a question: it starts with `/<name>` (a Copilot slash command, a skill or a
 * custom command such as `/review`, `/my-skill`, `/plugin:skill`). A prompt that only starts with "/" (a path such as
 * `/usr/local/bin`, which has a second "/") is a prompt.
 */
export function isSlashCommand(prompt: string): boolean {
  return /^\/[A-Za-z0-9][\w.-]*(?::[\w.-]+)*(?=\s|$)/.test(prompt.trimStart());
}

/**
 * What is searched for with a prompt: the prompt without its `@` references (`@src/app.ts`, a file or folder Copilot
 * attaches: a path, and the attached content is never read from here), or nothing for a slash command.
 */
const REFERENCE = /(^|\s)@\S+/g;

/** Whether a text holds an `@` reference (a file or folder Copilot attaches, written as its path). */
export const hasReference = (text: string): boolean => /(^|\s)@\S/.test(text);

export function queryOf(prompt: string): string {
  if (isSlashCommand(prompt)) return '';
  return prompt
    .replace(REFERENCE, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const realHome = (): string => {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
};

/**
 * What the session-start lookup searches for: the name of the working folder (the last part of its path, e.g.
 * `my-app`), never the path. Nothing when there is no folder, or the folder is the home directory or a disk's root
 * (whose name says nothing about a project and may be the user's own name). The Cursor plugin's rule
 * (apps/cursor-plugin/src/event.ts).
 */
export function folderQuery(root: string | undefined, home = realHome()): string {
  if (!root) return '';
  const full = resolve(root);
  if (full === parse(full).root || full === resolve(home)) return '';
  const name = basename(full)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[؜‎‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name.length <= 80 ? name : '';
}
