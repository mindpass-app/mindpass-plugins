/**
 * Antigravity's hook events, read into what the plugin needs, and nothing else of them.
 *
 * Documented (https://antigravity.google/docs/hooks): every event has `conversationId`, `workspacePaths`,
 * `transcriptPath`, `artifactDirectoryPath`, `modelName` and `lastUserInput` ("the most recent user prompt in the
 * conversation"); PreInvocation adds `invocationNum` (0-indexed) and `initialNumSteps`; Stop adds `executionNum`,
 * `terminationReason`, `error` and `fullyIdle`. Antigravity CLI 1.5.20 also sends `hookEventName` and `cwd` (its
 * changelog and its built-in hooks reference) and, in its hook schema (not documented): `executionId`, `agentName`,
 * `parentConversationId`, `rootConversationId`, `callerContext`, `trajectorySource`, and at Stop
 * `continuationActive` and `finalModelOutput`. The model's text (`finalModelOutput`, PostInvocation's `modelOutput`)
 * is never read, nor the transcript.
 *
 * The event's name comes first from the hook line (`node ./dist/mindpass.mjs hook <Event>`, written in hooks.json),
 * since the documented input does not carry it; else from `hookEventName`.
 */
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { type Command, COMMANDS, loadConfig, parseCommand, readState, realHome } from '@mindpass/agent-core';

export const EVENTS = ['SessionStart', 'PreInvocation', 'Stop'] as const;
export type EventName = (typeof EVENTS)[number];
const isEventName = (v: unknown): v is EventName => typeof v === 'string' && (EVENTS as readonly string[]).includes(v);

export interface AntigravityEvent {
  name: EventName;
  conversationId?: string;
  /** The agent's working directory (`cwd`), else the first workspace folder. Never the hook's own directory. */
  cwd?: string;
  workspaces: string[];
  /** `lastUserInput`. */
  input?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  executionId?: string;
  continuationActive: boolean;
  terminationReason?: string;
  /** A subagent's (or a fork's) conversation: its "user input" was written by the model. */
  subagent: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
const absolute = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length < 4096 && isAbsolute(v) ? v : undefined);

/** The event's workspace folders (absolute paths only, at most 32). */
export const workspacesOf = (raw: Record<string, unknown>): string[] =>
  (Array.isArray(raw.workspacePaths) ? raw.workspacePaths : []).slice(0, 32).map(absolute).filter((p): p is string => !!p);

/** The agent's working directory, else the first workspace folder. */
export const cwdOf = (raw: Record<string, unknown>): string | undefined => absolute(raw.cwd) ?? workspacesOf(raw)[0];

/** The event, or null for input that is none of the three events this plugin is wired to. */
export function readEvent(raw: Record<string, unknown>, fromHookLine?: string): AntigravityEvent | null {
  const name = isEventName(fromHookLine) ? fromHookLine : isEventName(raw.hookEventName) ? raw.hookEventName : null;
  if (!name) return null;
  const workspaces = workspacesOf(raw);
  const cwd = cwdOf(raw);
  const conversationId = str(raw.conversationId);
  const parent = str(raw.parentConversationId);
  const root = str(raw.rootConversationId);
  const input = str(raw.lastUserInput);
  const invocationNum = num(raw.invocationNum);
  const initialNumSteps = num(raw.initialNumSteps);
  const executionId = str(raw.executionId);
  const terminationReason = str(raw.terminationReason);
  return {
    name,
    ...(conversationId ? { conversationId } : {}),
    ...(cwd ? { cwd } : {}),
    workspaces,
    ...(input ? { input } : {}),
    ...(invocationNum !== undefined ? { invocationNum } : {}),
    ...(initialNumSteps !== undefined ? { initialNumSteps } : {}),
    ...(executionId ? { executionId } : {}),
    continuationActive: raw.continuationActive === true,
    ...(terminationReason ? { terminationReason } : {}),
    subagent: !!parent || (!!root && !!conversationId && root !== conversationId),
  };
}

/* ---------- what the user typed ---------- */

/** A skill the user invoked reaches the model wrapped like this (the CLI's own text); the skill's contents are not typed text. */
const SKILL_BLOCK = /<SKILL>[\s\S]*?<\/SKILL>/g;
const OUR_SKILL = new RegExp(`^\\s*<SKILL>The user has explicitly invoked the \\([^)\\n]{0,200}\\) skill\\.[\\s\\S]*?<!-- mindpass-command: (${COMMANDS.join('|')}) -->[\\s\\S]*?<\\/SKILL>([\\s\\S]*)$`);

/** The input without the contents of skills it carries: what the user typed. Empty when that is nothing. */
export function typedText(input: string): string {
  return input.replace(SKILL_BLOCK, ' ').trim();
}

/**
 * The input in the form agent-core's command parser reads: one of this plugin's skills, expanded (its marker line
 * `<!-- mindpass-command: <name> -->` inside the CLI's `<SKILL>` wrapper), becomes `/mindpass:<name> <what follows
 * it>`; `/mindpass-<name>` becomes `/mindpass:<name>`. Anything else is left as it is.
 */
export function commandText(input: string): string {
  const skill = OUR_SKILL.exec(input);
  if (skill) {
    const arg = (skill[2] ?? '').trim().split(/\r?\n/)[0]!.trim();
    return `/mindpass:${skill[1]}${arg ? ` ${arg}` : ''}`;
  }
  const dashed = /^\s*\/mindpass-([a-z]+)(?=\s|$)([\s\S]*)$/i.exec(input);
  return dashed ? `/mindpass:${dashed[1]}${dashed[2]}` : input;
}

/** The Spaces this connection is known to offer, from state.json (no request): `mindpass space <name>` is a command only for one of these. */
export function knownSpaces(): { id: string; name: string }[] {
  try {
    const lists = (readState(loadConfig().dir) as { spaces?: Record<string, { spaces?: unknown }> }).spaces ?? {};
    const out: { id: string; name: string }[] = [];
    for (const list of Object.values(lists)) {
      if (!Array.isArray(list?.spaces)) continue;
      for (const s of list.spaces) if (s && typeof s.id === 'string' && typeof s.name === 'string') out.push({ id: s.id, name: s.name });
    }
    return out;
  } catch {
    return [];
  }
}

/** The command the input is, without running it (synchronous: the time-out fallback uses it). */
export function commandIn(input: string | undefined): { name: Command; arg: string } | null {
  if (!input) return null;
  return parseCommand(commandText(input), { words: true, spaces: knownSpaces() });
}

/** `/mindpass:` or `/mindpass-` with a name that is no command: not a question either. */
export const looksLikeOurCommand = (text: string): boolean => /^\s*\/mindpass[:-]/i.test(text);

/**
 * Antigravity's own slash commands (https://antigravity.google/docs/slash-commands, /docs/cli/reference). The list
 * need not be complete: a name missing from it only means that the line is looked up like any prompt.
 */
const BUILT_IN = new Set(
  (
    'add-dir agents agy-customizations antigravity-guide artifact automation boost branch browser btw changelog clear codesearch compact config ' +
    'context conversation copy credits cs diff effort exit feedback fork generative_ui goal grill-me help hooks keybindings learn logout mcp ' +
    'mcp-app-development model new open permissions plan plugin plugins quit quota record remote-control rename resume rewind run-workflow ' +
    'schedule search settings skills statusline swarm switch tasks teamwork title undo usage voice'
  ).split(' '),
);
const FIRST_WORD = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)*)(?=\s|$)/;
const SIMPLE_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * True when the text starts with a slash command: one of Antigravity's own, a namespaced one (a plugin's skill,
 * `/<plugin>:<skill>`), or a skill of the workspace (`.agents/skills/<name>`) or the user's (`~/.gemini/skills`,
 * `~/.gemini/antigravity-cli/skills`). Its line is not a question to look context up for, nor something the user
 * asked to be remembered. Anything else that starts with "/" (a path, an unknown word) is an ordinary prompt.
 */
export function isSlashCommand(text: string, workspaces: string[], home = realHome()): boolean {
  const m = FIRST_WORD.exec(text.trimStart());
  if (!m) return false;
  const name = m[1]!;
  if (name.includes(':')) return true;
  if (BUILT_IN.has(name.toLowerCase())) return true;
  if (!SIMPLE_NAME.test(name)) return false;
  const places = [...workspaces.map((w) => join(w, '.agents', 'skills')), ...(home ? [join(home, '.gemini', 'skills'), join(home, '.gemini', 'antigravity-cli', 'skills')] : [])];
  return places.some((dir) => isFile(join(dir, name, 'SKILL.md')));
}

/* ---------- turns ---------- */

/** What the plugin notes per conversation besides agent-core's own keys (sessions/<conversation>.json, 0600). No text. */
export interface TurnNotes {
  /** A hash of the input last acted on before the model. */
  turn?: string;
  execution?: string;
  /** A Stop came since the input was last acted on. */
  stopped?: boolean;
  /** `initialNumSteps` at the last PreInvocation: fewer steps later means the conversation was compacted or rewound. */
  steps?: number;
  /** A hash of the input last picked for suggestions at a Stop. */
  picked?: string;
}

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

/**
 * Whether this PreInvocation starts a turn of the user's: Antigravity calls it before every model call, the calls
 * inside one turn's tool loop included. The first call of a turn (`invocationNum` 0), a new execution, a Stop since the
 * last one, or input that changed (a message sent while the agent was working). The docs do not say whether
 * `invocationNum` starts again at 0 for each turn; the other three cover the case where it does not.
 */
export function isNewTurn(ev: AntigravityEvent, notes: TurnNotes): boolean {
  if (ev.invocationNum === 0) return true;
  if (ev.executionId && ev.executionId !== notes.execution) return true;
  if (notes.stopped === true) return true;
  return !ev.input || hashOf(ev.input) !== notes.turn;
}
