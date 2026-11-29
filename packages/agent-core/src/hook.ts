/**
 * One entry point for agent hooks. An agent's hook runner hands over an event as JSON; this
 * answers with the JSON to print, or null to print nothing.
 *
 * The shape is the one Claude Code documents (https://code.claude.com/docs/en/hooks): the event's
 * name in `hook_event_name`, the prompt in `prompt`, and context returned as
 * `hookSpecificOutput.additionalContext`. Nothing here is specific to one agent beyond that
 * shape. Unknown events, unknown fields and missing fields are all tolerated: the answer is then
 * null, and the agent carries on as if no hook ran.
 *
 * - prompt submitted  -> contextFor, inside its time budget
 * - session started   -> one line saying whether MindPass is connected
 * - turn ended        -> proposeSaves for what the user said since the last time
 * - session ended     -> the same, as a last sweep with a budget of about a second (a session-end
 *                        hook gets about 1.5 s in all, so the work is done at each turn's end)
 */
import { createHash } from 'node:crypto';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, loadConfig, readJsonFile, updateJsonFile, updateJsonFileAsync } from './config.ts';
import { status } from './connect.ts';
import { contextFor, type Deps, recordInjected } from './context.ts';
import { type Candidate, proposeSaves, type TranscriptTurn } from './saves.ts';
import { spaceUrl, startLine, suggestionLine, traceLine, type Vocabulary } from './wording.ts';

export interface HookEvent {
  hook_event_name?: unknown;
  session_id?: unknown;
  cwd?: unknown;
  prompt?: unknown;
  source?: unknown;
  stop_hook_active?: unknown;
  transcript_path?: unknown;
  [k: string]: unknown;
}

export interface HookOutput {
  /** A short line the agent shows to the user. */
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext?: string };
}

export interface HookOptions {
  client: string;
  /** How this agent writes a command, for the lines that name one (default SLASH). */
  vocab?: Vocabulary;
  /**
   * Reads what was said since the last call for this session, in the agent's own transcript
   * format. Without it nothing is proposed at the end of a turn.
   */
  transcript?: (event: HookEvent, session: SessionStore) => TranscriptTurn[] | Promise<TranscriptTurn[]>;
  /** Instead of `transcript`: save candidates the adapter already kept (pending.ts), sent as they are. */
  candidates?: (event: PluginEvent, session: SessionStore) => Candidate[] | Promise<Candidate[]>;
}

/** Per-session notes (0600, in `sessions/`): a text hash and whatever the transcript reader keeps. No text. */
export interface SessionStore {
  get(): Record<string, unknown>;
  update(change: (s: Record<string, unknown>) => void): void;
  /** The same, waiting for the file's lock without blocking the event loop. */
  updateAsync(change: (s: Record<string, unknown>) => void): Promise<void>;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function sessionStore(dir: string, sessionId: string | undefined): SessionStore {
  // The id becomes a file name: keep only what is safe in one.
  const id = (sessionId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const path = id ? join(dir, 'sessions', `${id}.json`) : null;
  const get = () => (path ? (readJsonFile<Record<string, unknown>>(path) ?? {}) : {});
  return {
    get,
    update: (change) => {
      if (path) updateJsonFile<Record<string, unknown>>(path, change);
    },
    updateAsync: async (change) => {
      if (path) await updateJsonFileAsync<Record<string, unknown>>(path, change);
    },
  };
}

/**
 * A store whose changes are kept in memory and written in one go by `flush`, with the async lock.
 * For a transcript reader that changes its position synchronously on a path (the session end)
 * where the thread must not be blocked waiting for a lock.
 */
function deferredStore(store: SessionStore): SessionStore & { flush(): Promise<void> } {
  const changes: ((s: Record<string, unknown>) => void)[] = [];
  let view: Record<string, unknown> | null = null;
  const current = () => (view ??= store.get());
  return {
    get: () => ({ ...current() }),
    update: (change) => {
      change(current());
      changes.push(change);
    },
    updateAsync: async (change) => {
      change(current());
      changes.push(change);
    },
    flush: async () => {
      if (!changes.length) return;
      const all = changes.splice(0);
      await store.updateAsync((s) => {
        for (const c of all) c(s);
      });
    },
  };
}

const SESSION_NOTES_KEPT_MS = 14 * 24 * 3600_000;

/** Removes the notes of sessions not touched for two weeks, so the directory does not grow for ever. */
export function pruneSessions(dir: string, now = Date.now()): void {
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
      if (now - statSync(join(folder, name)).mtimeMs > SESSION_NOTES_KEPT_MS) unlinkSync(join(folder, name));
    } catch {
      /* gone already */
    }
  }
}

/** How commands are written when an adapter does not say: Claude Code's `/mindpass:<name>`. */
export const SLASH: Vocabulary = { say: (c, arg) => `/mindpass:${c}${arg ? ` ${arg}` : ''}` };

/** What happened in the agent, in no agent's words. Each adapter reads its own event into this. */
export interface PluginEvent {
  /** prompt: before a prompt goes to the model; start: a session starts (or is cleared or compacted); turnEnd; end: the session ends. */
  kind: 'prompt' | 'start' | 'turnEnd' | 'end';
  sessionId?: string;
  cwd?: string;
  prompt?: string;
  /** A turn end the agent fires again because a hook made it continue: nothing is done, so a turn never loops on us. */
  continuing?: boolean;
}

/** The core's answer, in no agent's words: each adapter writes it in its agent's format. */
export interface CoreAnswer {
  /** Text to add to the model's context (already wrapped and made safe). */
  context?: string;
  /** One short line for the user. */
  line?: string;
}

export interface AnswerOptions {
  client: string;
  /** How this agent writes a command, for the lines that name one (default SLASH; usually the adapter's CommandOptions). */
  vocab?: Vocabulary;
  /**
   * What the user said since the last call for this session, in the agent's own format. Without it (and without
   * `candidates`) nothing is proposed at a turn end.
   */
  transcript?: (event: HookEvent, session: SessionStore) => TranscriptTurn[] | Promise<TranscriptTurn[]>;
  /**
   * Instead of a transcript: the save candidates the adapter already picked and kept (pending.ts). They are sent as
   * they are, without going through the picker again.
   */
  candidates?: (event: PluginEvent, session: SessionStore) => Candidate[] | Promise<Candidate[]>;
  /** The original event, handed to `transcript` (adapters that read a transcript need its fields). */
  raw?: HookEvent;
}

/** Forgets the context last added in a session, so the same text is added again at the next prompt. */
export function forgetContext(session: SessionStore): void {
  try {
    if (session.get().contextHash !== undefined) session.update((s) => delete s.contextHash);
  } catch {
    /* nothing to forget */
  }
}

/** The agent-neutral heart of every plugin: context before a prompt, the start line, suggestions at a turn end. */
export async function answerEvent(ev: PluginEvent, opts: AnswerOptions, deps: Deps = {}): Promise<CoreAnswer> {
  try {
    const cwd = ev.cwd;
    const vocab = opts.vocab ?? SLASH;
    const cfg = deps.config ?? loadConfig(deps.env);
    const session = sessionStore(cfg.dir, ev.sessionId);

    if (ev.kind === 'prompt') {
      if (!ev.prompt) return {};
      const r = await contextFor(ev.prompt, { ...(cwd ? { cwd } : {}), client: opts.client, record: false }, { ...deps, config: cfg });
      if (!r.text) return {};
      // The same text as the turn before is already in the conversation: adding it again only costs tokens.
      const hash = createHash('sha256').update(r.text).digest('hex').slice(0, 24);
      if (session.get().contextHash === hash) return {};
      try {
        session.update((s) => {
          s.contextHash = hash;
        });
      } catch {
        /* the text is simply added again next turn */
      }
      // Noted only now: this text is what the agent gets.
      recordInjected(cfg.dir, opts.client, r);
      return { context: r.text, line: traceLine(vocab, r) };
    }

    if (ev.kind === 'start') {
      // After a compaction or a clear the earlier context is gone from the conversation.
      forgetContext(session);
      pruneSessions(cfg.dir);
      const s = await status({ client: opts.client, probe: false }, { ...deps, config: cfg });
      return { line: startLine(vocab, { paused: s.paused, desktop: s.desktop !== 'not_set', cloud: s.cloudUsed }) };
    }

    // A turn end or the session end.
    if (ev.continuing) return {};
    let turns: TranscriptTurn[] = [];
    let picked: Candidate[] | null = null;
    if (opts.candidates) picked = await opts.candidates(ev, session);
    else if (opts.transcript) {
      const deferred = deferredStore(session);
      try {
        turns = await opts.transcript(opts.raw ?? {}, deferred);
      } finally {
        await deferred.flush().catch(() => undefined);
      }
    } else return {};
    if (picked ? !picked.length : !turns.length) return {};
    // A session-end hook gets about a second and a half in all, so the sweep takes less than that.
    const budgetMs = ev.kind === 'end' ? DEFAULTS.sessionEndSaveBudgetMs : DEFAULTS.saveBudgetMs;
    const list = picked;
    let link: string | null = null;
    const sentTo = (to: { spaceId: string; source: string }) => {
      link = to.source === 'cloud' ? spaceUrl(cfg.api, to.spaceId) : null;
    };
    const r = await proposeSaves(list ? [] : turns, { ...(cwd ? { cwd } : {}), client: opts.client, budgetMs, sentTo, ...(list ? { extract: () => list } : {}) }, { ...deps, config: cfg });
    return r.sent > 0 && ev.kind === 'turnEnd' ? { line: suggestionLine(r.sent, link) } : {};
  } catch {
    return {};
  }
}

const KINDS: Record<string, PluginEvent['kind']> = { UserPromptSubmit: 'prompt', SessionStart: 'start', Stop: 'turnEnd', SessionEnd: 'end' };

/** A Claude-Code-shaped event in, the JSON Claude Code reads out (or null): answerEvent in Claude Code's words. */
export async function handleHookEvent(event: HookEvent, opts: HookOptions, deps: Deps = {}): Promise<HookOutput | null> {
  if (!event || typeof event !== 'object') return null;
  const name = str(event.hook_event_name);
  const kind = name ? KINDS[name] : undefined;
  if (!kind) return null;
  const cwd = str(event.cwd);
  const sessionId = str(event.session_id);
  const prompt = str(event.prompt);
  if (kind === 'prompt' && !prompt) return null;
  if (kind === 'turnEnd' || kind === 'end') if (!opts.transcript && !opts.candidates) return null;
  const a = await answerEvent(
    { kind, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}), ...(prompt ? { prompt } : {}), continuing: event.stop_hook_active === true },
    { client: opts.client, ...(opts.vocab ? { vocab: opts.vocab } : {}), ...(opts.candidates ? { candidates: opts.candidates } : opts.transcript ? { transcript: opts.transcript } : {}), raw: event },
    deps,
  );
  if (kind === 'prompt') return a.context ? { ...(a.line ? { systemMessage: a.line } : {}), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: a.context } } : null;
  return a.line ? { systemMessage: a.line } : null;
}
