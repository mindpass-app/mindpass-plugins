/**
 * Time limits of the hook process, derived from agent-core's limits so that a configured budget can never outlast the
 * process that waits for it.
 */
import { DEFAULTS, LIMITS } from '@mindpass/agent-core';

/** Starting, reading the event, writing state and closing connections: time beyond the budget itself. */
export const OVERHEAD_MS = 1000;

/**
 * Past this the hook gives up and prints nothing. Above the largest budget a prompt can be given (contextFor ends
 * inside its budget, the reserve included) and above a turn end's save budget, and below the `timeout` of 5 s in
 * hooks.json (Devin counts it in seconds; a timed-out hook is logged as an error and does not block:
 * https://docs.devin.ai/cli/extensibility/hooks/overview.md, "Exit Codes").
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/**
 * The same for SessionEnd. Devin does not document how long it waits for a session-end hook, so hooks.json asks for
 * 3 s and the hook ends well inside it; the sweep itself has DEFAULTS.sessionEndSaveBudgetMs (about 1 s).
 */
export const SESSION_END_LIMIT_MS = 2500;

/** A command typed in a prompt is answered within this, before the hook's own limit, so it never reaches the model. */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;

/** The `timeout` values hooks.json sets, in seconds (tested against it). */
export const HOOK_TIMEOUT_SEC = 5;
export const SESSION_END_TIMEOUT_SEC = 3;
