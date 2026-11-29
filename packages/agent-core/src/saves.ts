/**
 * proposeSaves: picks what a conversation says is worth keeping and sends it to MindPass as
 * SUGGESTIONS. Each one waits in MindPass for the user's review; nothing here writes a memory
 * directly. It goes through the existing suggestion path: mindpass_propose where this MindPass
 * offers it (FEATURES.propose), otherwise mindpass_save_memory, one call per item.
 *
 * The built-in picker uses fixed rules and no model. It reads only what the USER wrote (an
 * assistant's words are never saved as the user's memory) and keeps a sentence only when the user
 * plainly asked for it to be remembered or stated a standing preference or decision. A caller
 * with a model of its own passes `extract` instead.
 */
import { looksUnsafe } from '@mindpass/engine/sensitive';
import type { ProposedMemory, SuggestionCategory } from '../../sdk/src/index.ts';
import { type AgentConfig, DEFAULTS, loadConfig } from './config.ts';
import type { SaveOutcome, Source } from './connection.ts';
import { type Deps, NoSpace, resolveSpace, withConnection, withinBudget } from './context.ts';
import { readState, rememberSent, sentHash, updateStateAsync } from './state.ts';

export interface TranscriptTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface Candidate {
  content: string;
  category?: SuggestionCategory;
  /** Shown to the user next to the suggestion (at most 300 characters). */
  reason?: string;
}

export interface SaveOptions {
  cwd?: string;
  client: string;
  signal?: AbortSignal;
  /** Replaces the built-in picker. */
  extract?: (transcript: TranscriptTurn[]) => Candidate[] | Promise<Candidate[]>;
  budgetMs?: number;
  /** Told where the suggestions went once any was sent: the Space, and the desktop app or the cloud (for a link to them). */
  sentTo?: (to: { spaceId: string; source: Source }) => void;
}

const MIN_CHARS = 12;
const MAX_CHARS = 400;

const REMEMBER = /^(?:please\s+)?(?:remember|note|keep in mind|don'?t forget)\s+(?:that\s+|this\s*[:,]\s*)?(.{8,})$/i;
const REMEMBER_HE = /^(?:בבקשה\s+)?(?:תזכור|תזכרי|זכור|זכרי|תרשום|תרשמי|שים לב|שימי לב)\s+(?:ש|כי\s+|:\s*)?(.{6,})$/;
const STANDING = /^(?:from now on|going forward|in (?:this|the) (?:project|repo|repository|codebase)),?\s+.{8,}$/i;
const STANDING_HE = /^(?:מעכשיו|מהיום|בפרויקט הזה),?\s+.{6,}$/;
const PREFERENCE = /^(?:i|we)\s+(?:always|never|prefer|usually|only)\s+.{6,}$/i;
const PREFERENCE_HE = /^(?:אני|אנחנו)\s+(?:תמיד|אף פעם|מעדיף|מעדיפה|מעדיפים|בדרך כלל)\s+.{4,}$/;
const DECISION = /^(?:we|i)(?:'ve| have)?\s+(?:decided|agreed|chose|settled on)\s+.{6,}$/i;
const DECISION_HE = /^(?:החלטנו|החלטתי|סיכמנו)\s+.{4,}$/;

/** Sentences of one user message, without pasted blocks, code and quoted lines. */
function sentences(text: string): string[] {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*(>|\||#|\/|\$|[-*]\s*\[)/.test(l))
    .join('\n');
  return prose
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, ''))
    .filter(Boolean);
}

/** The built-in picker (see the top of this file). */
export function extractCandidates(transcript: TranscriptTurn[]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (content: string, category: SuggestionCategory) => {
    const c = content.trim();
    const key = c.toLowerCase();
    if (c.length < MIN_CHARS || c.length > MAX_CHARS || seen.has(key)) return;
    seen.add(key);
    out.push({ content: c[0]!.toUpperCase() + c.slice(1), category });
  };
  for (const turn of transcript) {
    if (turn.role !== 'user' || typeof turn.text !== 'string') continue;
    for (const s of sentences(turn.text)) {
      // A question asks; it does not state. Code-like lines are not notes.
      if (s.endsWith('?') || s.length > MAX_CHARS || /[`{}<>]|=>|\\/.test(s)) continue;
      const asked = REMEMBER.exec(s) ?? REMEMBER_HE.exec(s);
      if (asked) add(asked[1]!, 'fact');
      else if (STANDING.test(s) || STANDING_HE.test(s)) add(s, 'instruction');
      else if (DECISION.test(s) || DECISION_HE.test(s)) add(s, 'decision');
      else if (PREFERENCE.test(s) || PREFERENCE_HE.test(s)) add(s, 'preference');
    }
  }
  return out;
}

/**
 * Sends new candidates as suggestions. Never throws: any failure, a timeout or a pause answers
 * with what was sent so far (plus `reason`). A candidate that looks unsafe (a secret, or text
 * addressed to an AI) is not sent, and neither is one this installation sent before.
 *
 * `sent` counts only what MindPass answered is `suggested`, that is, waiting for the user's
 * review. If MindPass says it stored something any other way, it is not counted and the answer
 * carries `reason: 'not_suggested'`.
 */
export async function proposeSaves(transcript: TranscriptTurn[], opts: SaveOptions, deps: Deps = {}): Promise<{ sent: number; reason?: string }> {
  let cfg: AgentConfig;
  try {
    cfg = deps.config ?? loadConfig(deps.env);
  } catch {
    return { sent: 0, reason: 'error' };
  }
  try {
    const state = readState(cfg.dir);
    if (state.paused) return { sent: 0, reason: 'paused' };
    const already = new Set(state.sent ?? []);
    const picked = await (opts.extract ?? extractCandidates)(transcript);
    const fresh: { c: Candidate; hash: string }[] = [];
    for (const c of picked) {
      const content = typeof c?.content === 'string' ? c.content.trim() : '';
      if (content.length < MIN_CHARS || content.length > 4000 || looksUnsafe(content)) continue;
      const hash = sentHash(state, content);
      if (already.has(hash)) continue;
      already.add(hash);
      fresh.push({ c: { ...c, content }, hash });
      if (fresh.length >= DEFAULTS.maxSavesPerCall) break;
    }
    if (!fresh.length) return { sent: 0, reason: 'nothing_new' };

    const budget = opts.budgetMs ?? DEFAULTS.saveBudgetMs;
    // Hashes of what MindPass said it kept: not sent again.
    const done: string[] = [];
    let suggested = 0;
    let reason: string | undefined;
    // Where they went, for the line that links to them (wording.ts suggestionLine).
    let where: { spaceId: string; source: Source } | undefined;
    try {
      const outcome = await withinBudget(budget, opts.signal, (signal) =>
        withConnection(cfg, deps, signal, Math.round(budget * DEFAULTS.desktopShare), false, async (link) => {
          const spaceId = await resolveSpace(link, cfg, opts.cwd, Date.now());
          if (!spaceId) throw new NoSpace();
          where = { spaceId, source: link.source };
          const items: ProposedMemory[] = fresh.map(({ c }) => ({
            spaceId,
            content: c.content,
            reason: (c.reason ?? `You said this in a ${opts.client} session.`).slice(0, 300),
            ...(c.category ? { category: c.category } : {}),
            confidence: 'medium',
          }));
          const note = (hash: string, o: SaveOutcome) => {
            if (!o.saved) return;
            done.push(hash);
            // Counted only when MindPass says it is waiting for the user's review.
            if (o.status === 'suggested') suggested++;
            else reason = 'not_suggested';
          };
          const batch = await link.propose(items);
          if (batch !== 'unsupported') {
            batch.forEach((o, i) => note(fresh[i]!.hash, o));
            return;
          }
          for (const { c, hash } of fresh) note(hash, await link.saveMemory({ spaceId, content: c.content }));
        }),
      );
      if (!outcome.done) reason = 'timeout';
    } catch {
      reason = 'error';
    }
    const sent = suggested;
    // Remembered even after a failure part-way: what did go out is not sent again.
    try {
      if (done.length) {
        await updateStateAsync(cfg.dir, (s) => {
          s.salt ??= state.salt;
          rememberSent(s, done);
          if (sent > 0) (s.lastSaves ??= {})[opts.client] = { at: Date.now(), sent };
        });
      }
    } catch {
      /* worst case a suggestion is offered twice; the server and the user both see duplicates */
    }
    if (sent > 0 && where) opts.sentTo?.(where);
    return reason ? { sent, reason } : { sent };
  } catch {
    return { sent: 0, reason: 'error' };
  }
}
