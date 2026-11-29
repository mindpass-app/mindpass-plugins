/**
 * Small local state in `state.json` (0600): the pause switch, which Spaces a connection offers,
 * what was last handed to the agent (ids and titles, for the status command), and salted hashes
 * of suggestions already sent. No prompt text and no memory text beyond those titles.
 */
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJsonFile, updateJsonFile, updateJsonFileAsync, withJsonFileLock } from './config.ts';

export interface ContextItem {
  id: string;
  title: string;
  space: string;
  /** A file of the Space; a memory has no kind. */
  kind?: 'file';
}

export interface SpaceList {
  at: number;
  defaultId: string | null;
  spaces: { id: string; name: string }[];
  /** Spaces looked for in this list and not found, with when: not asked for again for SPACES_TTL_MS. */
  missing?: Record<string, number>;
}

/** The last time context was actually handed to the agent. A prompt that got nothing leaves this as it was. */
export interface LastTurn {
  at: number;
  source: 'desktop' | 'cloud';
  ms: number;
  items: ContextItem[];
  /** Items left out because they looked unsafe (a secret, or text addressed to an AI). */
  withheld: number;
}

export interface AgentState {
  paused?: boolean;
  /** By connection (`desktop`, or `cloud:<api host>`). */
  spaces?: Record<string, SpaceList>;
  /** By client name. */
  last?: Record<string, LastTurn>;
  /** By client name: suggestions sent in the last proposeSaves call that sent any. */
  lastSaves?: Record<string, { at: number; sent: number }>;
  salt?: string;
  /** Salted hashes of suggestions already sent (newest last). */
  sent?: string[];
  /** The account the cloud connection belongs to, as GET /oauth/connection answered. */
  account?: { api: string; id: string; spaceCount: number; at: number };
  /**
   * A connection in progress. With a code: what the person has to enter, and where. Through the browser: `browserUrl`,
   * the sign-in address (its PKCE challenge and state; the verifier never leaves the waiting process), with `userCode`
   * and `verificationUri` empty, and whether a browser was started. `attempt` and `pid`: which waiting process it
   * belongs to (a browser sign-in that finds another attempt here stops).
   *
   * While the listener waits, `browserUrl` carries a live state: whoever has it can approve the request in their own
   * account and send the code to this computer's listener, which then connects to that account (only the account ID
   * MindPass showed on the approval page tells). It is here because the waiting process hands it to the command that
   * started it (and status shows it) through this file, which is 0600. It goes when the attempt ends: replaced by the
   * account once connected, dropped from a failed attempt's entry (commands.ts keepError), replaced by a newer attempt.
   */
  connecting?: { api: string; userCode: string; verificationUri: string; expiresAt: number; error?: string; browserUrl?: string; browserOpened?: boolean; attempt?: string; pid?: number };
}

const SENT_KEPT = 500;
export const SPACES_TTL_MS = 10 * 60_000;

const file = (dir: string) => join(dir, 'state.json');

export function readState(dir: string): AgentState {
  const s = readJsonFile<AgentState>(file(dir));
  return s && typeof s === 'object' ? s : {};
}

/** Read, change, write, under the file's lock (config.ts updateJsonFile), so two processes do not lose each other's change. */
export function updateState(dir: string, change: (s: AgentState) => void): AgentState {
  return updateJsonFile<AgentState>(file(dir), change);
}

/** The same, for async paths: waiting for the lock does not block the event loop. */
export function updateStateAsync(dir: string, change: (s: AgentState) => void): Promise<AgentState> {
  return updateJsonFileAsync<AgentState>(file(dir), change);
}

/** Holds the state file's lock across `fn`, which may await (config.ts withJsonFileLock). */
export function withStateLock<R>(dir: string, fn: (io: { read(): AgentState; change(c: (s: AgentState) => void): AgentState }) => Promise<R>): Promise<R> {
  return withJsonFileLock<AgentState, R>(file(dir), fn);
}

/** Whether the process that wrote a `connecting` entry is still there (a browser sign-in whose process died has no listener). */
export function processAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists, under another user.
    return (e as { code?: string }).code === 'EPERM';
  }
}

/** A hash that says "this text was sent before" without keeping the text. */
export function sentHash(s: AgentState, text: string): string {
  s.salt ??= randomBytes(16).toString('hex');
  return createHash('sha256').update(s.salt).update('\n').update(text.trim().toLowerCase().replace(/\s+/g, ' ')).digest('hex').slice(0, 24);
}

export function rememberSent(s: AgentState, hashes: string[]): void {
  s.sent = [...new Set([...(s.sent ?? []), ...hashes])].slice(-SENT_KEPT);
}
