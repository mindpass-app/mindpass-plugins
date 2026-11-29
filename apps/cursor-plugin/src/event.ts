/**
 * A Cursor hook event (https://cursor.com/docs/hooks), reduced to the fields this plugin uses. Everything else Cursor
 * sends is dropped here, as soon as the input is parsed: `user_email` above all, but also the model, the
 * attachments, the transcript path and Cursor's version. None of it is stored or sent anywhere.
 */
import { homedir, userInfo } from 'node:os';
import { basename, isAbsolute, parse, resolve } from 'node:path';

export type EventName = 'sessionStart' | 'beforeSubmitPrompt' | 'stop' | 'sessionEnd';
const NAMES: readonly string[] = ['sessionStart', 'beforeSubmitPrompt', 'stop', 'sessionEnd'];

export interface CursorEvent {
  name: EventName;
  /** The chat: `conversation_id`, or `session_id` (the same value, the only one sessionEnd is documented to carry). */
  chat: string | undefined;
  /** The first workspace folder, as an absolute path. Read on this computer only (a `.mindpass` file); never sent. */
  root: string | undefined;
  /** Every workspace folder (a multi-root workspace has several), for the check of what a project set (project.ts). */
  roots: string[];
  /** beforeSubmitPrompt only. */
  prompt: string | undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** The event, or null for anything that is not one of the four events this plugin answers. */
export function readEvent(raw: unknown): CursorEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  const name = str(e.hook_event_name);
  if (!name || !NAMES.includes(name)) return null;
  const roots = (Array.isArray(e.workspace_roots) ? e.workspace_roots : []).slice(0, 50).filter((r): r is string => typeof r === 'string' && r.length > 0 && r.length < 4096 && isAbsolute(r));
  return {
    name: name as EventName,
    chat: str(e.conversation_id) ?? str(e.session_id),
    root: roots[0],
    roots,
    prompt: name === 'beforeSubmitPrompt' && typeof e.prompt === 'string' ? e.prompt : undefined,
  };
}

const realHome = (): string => {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
};

/**
 * What the session-start lookup searches for: the name of the workspace folder (the last part of its path, e.g.
 * `my-app`), never the path. Nothing when there is no folder, or the folder is the home directory or a disk's root
 * (whose name says nothing about a project and may be the user's own name).
 */
export function folderQuery(root: string | undefined): string {
  if (!root) return '';
  const full = resolve(root);
  if (full === parse(full).root || full === resolve(realHome())) return '';
  const name = basename(full)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name.length <= 80 ? name : '';
}
