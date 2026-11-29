/**
 * When the same saved context is added again.
 *
 * agent-core does not add a context identical to the one it added last in the session (it is
 * already in the conversation), until the next SessionStart. In Gemini CLI the earlier context can
 * leave the conversation without a SessionStart: chat compression (automatic, or /compress),
 * /rewind, and resuming a saved chat (/chat resume) keep the session. So:
 *
 * - PreCompress, which Gemini CLI fires before every compression (packages/core/src/context/
 *   chatCompressionService.ts, automatic and manual), forgets the last context;
 * - and an identical context is added again at least at every REPEAT_EVERY-th prompt, for /rewind
 *   and /chat resume, which fire no hook. Between those it would only cost tokens a second time.
 *
 * Kept per session (the session notes, 0600): agent-core's hash of the last context, and how many
 * prompts were looked up since it was added. No text.
 */
import { forgetContext as forgetCoreContext, loadConfig, type SessionStore, sessionStore } from '@mindpass/agent-core';

export const REPEAT_EVERY = 5;

/** This session's notes, or null when there is no session id or the configuration cannot be used. */
export function notesFor(sessionId: unknown): SessionStore | null {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  try {
    return sessionStore(loadConfig().dir, sessionId);
  } catch {
    return null;
  }
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Before a lookup: forgets the last context when it was added REPEAT_EVERY - 1 or more prompts ago, so it is added again. */
export function beforeLookup(notes: SessionStore | null): void {
  if (!notes) return;
  try {
    const s = notes.get();
    if (s.contextHash !== undefined && count(s.promptsSinceContext) >= REPEAT_EVERY - 1) forget(notes);
  } catch {
    /* the context is then simply not repeated */
  }
}

/** agent-core's forgetContext, and this file's own count with it. */
function forget(notes: SessionStore): void {
  forgetCoreContext(notes);
  if (notes.get().promptsSinceContext === undefined) return;
  notes.update((n) => {
    delete n.promptsSinceContext;
  });
}

/** After a lookup: counts the prompts since a context was last added. */
export function afterLookup(notes: SessionStore | null, added: boolean): void {
  if (!notes) return;
  try {
    if (!added && notes.get().contextHash === undefined) return;
    notes.update((n) => {
      n.promptsSinceContext = added ? 0 : count(n.promptsSinceContext) + 1;
    });
  } catch {
    /* counted again next time */
  }
}

/** PreCompress: the last context is about to be summarised away. */
export function forgetContext(notes: SessionStore | null): void {
  if (!notes) return;
  try {
    if (notes.get().contextHash === undefined) return;
    forget(notes);
  } catch {
    /* repeated at the next REPEAT_EVERY-th prompt instead */
  }
}
