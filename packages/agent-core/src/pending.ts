/**
 * Save candidates kept between a prompt and its turn end, for agents whose turn end carries no prompt and whose
 * transcript is not a stable or documented format (Codex CLI, Cursor). The prompt hook runs the picker on what the
 * user typed and keeps only what it kept: a sentence the user asked to be remembered, or a standing preference or
 * decision, none that the detector finds a secret or text aimed at an AI in. Nothing else of the prompt is written.
 *
 * Kept in the session's notes (`sessions/<session>.json`, 0600, in the plugin's own profile directory), under
 * PENDING_KEY, at most PENDING_MAX per session (oldest dropped first), each for at most PENDING_MAX_AGE_MS.
 *
 * - take(): removes them from disk first and hands over only what is really gone from the file (a write that fails
 *   hands over nothing; they are dropped after a day instead).
 * - giveBack(): for a send that failed in a way that may pass (no connection, a server error, no answer in time), so
 *   the next turn end tries again; anything else is dropped.
 * - sweepPending(): sessions that ended without a session-end hook (a crash, a closed terminal).
 */
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { looksUnsafe } from '@mindpass/engine/sensitive';
import { type AgentConfig, DEFAULTS, loadConfig, usesCloud } from './config.ts';
import { readState } from './state.ts';
import { spaceUrl } from './wording.ts';
import { proposeSaves } from './saves.ts';
import type { SessionStore } from './hook.ts';
import { sessionStore } from './hook.ts';
import { type Candidate, extractCandidates } from './saves.ts';

export const PENDING_KEY = 'pending';
/** Kept per session between a prompt and its turn end. */
export const PENDING_MAX = 2 * DEFAULTS.maxSavesPerCall;
/** A candidate not handed over within a day is dropped (a turn of a day is not expected; a crash is). */
export const PENDING_MAX_AGE_MS = 24 * 3600_000;

interface Kept extends Candidate {
  at: number;
}

const valid = (v: unknown): v is Kept => !!v && typeof v === 'object' && typeof (v as Kept).content === 'string' && typeof (v as Kept).at === 'number';

/** The well-formed, fresh candidates in a session's notes. */
export function pendingOf(notes: Record<string, unknown>, now = Date.now()): Kept[] {
  const list = notes[PENDING_KEY];
  if (!Array.isArray(list)) return [];
  return list.filter(valid).filter((e) => now - e.at < PENDING_MAX_AGE_MS && e.at - now < 60_000).slice(-PENDING_MAX);
}

/** What the picker keeps from one prompt, minus anything that looks unsafe. */
export function candidatesOf(prompt: string): Candidate[] {
  return extractCandidates([{ role: 'user', text: prompt }])
    .filter((c) => !looksUnsafe(c.content))
    .map((c) => ({ content: c.content, ...(c.category ? { category: c.category } : {}) }));
}

function add(session: SessionStore, found: Candidate[], now: number): number {
  const has = pendingOf(session.get(), now).length > 0 || session.get()[PENDING_KEY] !== undefined;
  if (!found.length && !has) return 0;
  let added = 0;
  session.update((s) => {
    const kept = pendingOf(s, now);
    const seen = new Set(kept.map((e) => e.content.toLowerCase()));
    for (const c of found) {
      if (seen.has(c.content.toLowerCase())) continue;
      seen.add(c.content.toLowerCase());
      kept.push({ ...c, at: now });
      added++;
    }
    const bounded = kept.slice(-PENDING_MAX);
    if (bounded.length) s[PENDING_KEY] = bounded;
    else delete s[PENDING_KEY];
  });
  return added;
}

/** Keeps what the picker finds in `prompt` for this session (and drops stale ones). Writes nothing when there is nothing. */
export function keepFromPrompt(session: SessionStore, prompt: string, now = Date.now()): number {
  return add(session, candidatesOf(prompt), now);
}

/**
 * Takes up to `max` candidates out of the session's notes (all of them with `all`), removing them from disk first, and
 * returns only those really gone from the file.
 */
export function take(session: SessionStore, opts: { all?: boolean; max?: number; now?: number } = {}): Candidate[] {
  const now = opts.now ?? Date.now();
  const list = pendingOf(session.get(), now);
  if (!list.length && session.get()[PENDING_KEY] === undefined) return [];
  // All means all: a session end hands over every kept candidate, the sender batches them.
  const taken = opts.all ? list : list.slice(0, opts.max ?? DEFAULTS.maxSavesPerCall);
  const rest = opts.all ? [] : list.slice(taken.length);
  try {
    session.update((s) => {
      if (rest.length) s[PENDING_KEY] = rest;
      else delete s[PENDING_KEY];
    });
  } catch {
    return [];
  }
  const still = new Set(pendingOf(session.get(), now).map((e) => `${e.at}\u0000${e.content}`));
  return taken.filter((e) => !still.has(`${e.at}\u0000${e.content}`)).map(({ at: _at, ...c }) => c);
}

/** Puts candidates back after a send that failed in a way that may pass. */
export function giveBack(session: SessionStore, list: Candidate[], now = Date.now()): void {
  if (list.length) add(session, list, now);
}

/** Drops the candidates of sessions not touched for PENDING_MAX_AGE_MS. */
export function sweepPending(dir: string, now = Date.now()): number {
  const folder = join(dir, 'sessions');
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return 0;
  }
  let swept = 0;
  for (const name of names.slice(0, 2000)) {
    if (!name.endsWith('.json')) continue;
    try {
      if (now - statSync(join(folder, name)).mtimeMs < PENDING_MAX_AGE_MS) continue;
      const store = sessionStore(dir, name.slice(0, -'.json'.length));
      if (store.get()[PENDING_KEY] === undefined) continue;
      store.update((s) => delete s[PENDING_KEY]);
      swept++;
    } catch {
      /* gone already */
    }
  }
  return swept;
}

const fileId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);

/** Deletes a session's notes file and its lock (a chat that ended, or nothing in use). */
export function forgetSession(dir: string, sessionId: string | undefined): void {
  if (!sessionId || !fileId(sessionId)) return;
  const path = join(dir, 'sessions', `${fileId(sessionId)}.json`);
  for (const p of [path, `${path}.lock`]) {
    try {
      unlinkSync(p);
    } catch {
      /* not there */
    }
  }
}

/** Deletes the notes files of sessions not touched for `maxAgeMs` (default a day), so nothing typed lingers on disk. */
export function pruneSessionFiles(dir: string, maxAgeMs = PENDING_MAX_AGE_MS, now = Date.now()): void {
  const folder = join(dir, 'sessions');
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names.slice(0, 2000)) {
    if (!name.endsWith('.json')) continue;
    try {
      if (now - statSync(join(folder, name)).mtimeMs > maxAgeMs) unlinkSync(join(folder, name));
    } catch {
      /* gone already */
    }
  }
}

/** Whether MindPass is in use for this configuration: not paused, and a desktop address or a cloud connection to use. */
export function inUse(cfg: AgentConfig): boolean {
  const s = readState(cfg.dir);
  if (s.paused) return false;
  return cfg.desktopUrl !== null || (s.account?.api === cfg.api && usesCloud(cfg));
}

/**
 * fetch that notes whether a request failed in a way that may pass: no connection, no answer in time, or a server error
 * (5xx, 408, 429). proposeSaves answers every failure with the same `error`; this tells a passing one from one that
 * stays (not connected, no Space chosen, a token refused), which made no request fail.
 */
function watchedFetch(): { fetch: typeof fetch; failed: () => boolean } {
  let failed = false;
  return {
    failed: () => failed,
    fetch: async (input, init) => {
      try {
        const res = await fetch(input, init);
        if (res.status >= 500 || res.status === 408 || res.status === 429) failed = true;
        return res;
      } catch (e) {
        failed = true;
        throw e;
      }
    },
  };
}

/**
 * Sends kept candidates as suggestions, at most DEFAULTS.maxSavesPerCall per call, while there is time before
 * `deadline` (a Date.now() time). Returns what is still to be sent: the rest after the time ran out, and the whole
 * batch when the failure may pass (what did go out is remembered and never sent twice). After a failure that stays, or
 * a pause, nothing is returned. Hand the result to giveBack to try again at the next turn end.
 */
export async function sendKept(list: Candidate[], opts: { client: string; cwd?: string; deadline: number; budgetMs?: number; atLeastOnce?: boolean; config?: AgentConfig }): Promise<{ sent: number; rest: Candidate[]; link: string | null }> {
  let rest = list;
  let sent = 0;
  // Where what was sent went: one Space in the cloud gets a link to it (wording.ts suggestionLine).
  const to = new Set<string>();
  const done = () => {
    const [only] = [...to];
    if (to.size !== 1 || !only || only.startsWith('desktop:')) return null;
    try {
      return spaceUrl((opts.config ?? loadConfig()).api, only);
    } catch {
      return null;
    }
  };
  // Each call gets `budgetMs` (default DEFAULTS.saveBudgetMs; a session end gives less).
  const per = opts.budgetMs ?? DEFAULTS.saveBudgetMs;
  // atLeastOnce: the first call is made whatever the clock says (the caller already gave it its own budget).
  let first = opts.atLeastOnce === true;
  while (rest.length && (first || Date.now() + per <= opts.deadline)) {
    first = false;
    const batch = rest.slice(0, DEFAULTS.maxSavesPerCall);
    const watch = watchedFetch();
    const sentTo = (w: { spaceId: string; source: string }) => to.add(w.source === 'desktop' ? `desktop:${w.spaceId}` : w.spaceId);
    const r = await proposeSaves([], { ...(opts.cwd ? { cwd: opts.cwd } : {}), client: opts.client, extract: () => batch, budgetMs: per, sentTo }, { fetch: watch.fetch, ...(opts.config ? { config: opts.config } : {}) });
    sent += r.sent;
    if (r.reason === 'timeout' || (r.reason === 'error' && watch.failed())) return { sent, rest, link: done() };
    if (r.reason === 'error' || r.reason === 'paused') return { sent, rest: [], link: done() };
    rest = rest.slice(batch.length);
  }
  return { sent, rest, link: done() };
}
