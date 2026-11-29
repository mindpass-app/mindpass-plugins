/**
 * Save candidates waiting for the end of a turn: agent-core's kept-candidate store (pending.ts: keepFromPrompt,
 * takePending, giveBack), in `sessions/<chat>.json` of the cursor profile. Cursor's turn-end hook (`stop`) carries no
 * prompt and the format of its transcript file is not documented, so the prompt hook keeps what the picker kept of the
 * prompt and nothing else of it.
 *
 * What Cursor asks for (now agent-core's too): a chat's file is deleted, not only emptied, when nothing is in use at a turn end and when the
 * chat ends (forget), and a chat's file not touched for a day is deleted whatever it holds (prune), so nothing typed
 * lingers on disk.
 */
import { forgetSession, pruneSessionFiles } from '@mindpass/agent-core';
import { PENDING_KEPT_MS } from './limits.ts';

/** Deletes a chat's file and its lock (agent-core forgetSession). */
export const forget = (dir: string, chat: string | undefined): void => forgetSession(dir, chat);

/** Deletes the files of chats not touched for a day (agent-core pruneSessionFiles). */
export const prune = (dir: string, now = Date.now()): void => pruneSessionFiles(dir, PENDING_KEPT_MS, now);
