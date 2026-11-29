/**
 * Time limits of the hook process. They are derived from agent-core's limits so that a configured
 * budget can never outlast the process that waits for it.
 */
import { DEFAULTS, LIMITS } from '@mindpass/agent-core';

/** Starting, reading the event, writing state and closing connections: time beyond the budget itself. */
export const OVERHEAD_MS = 1000;

/**
 * Past this the hook gives up and prints nothing. Above the largest budget a prompt can be given
 * (contextFor ends inside its budget, the reserve included) and above a turn end's save budget,
 * and below the `timeout` of 5 s in hooks/hooks.json.
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/**
 * The same for SessionEnd. Claude Code gives a session-end hook about 1.5 s in all, whatever the
 * plugin's `timeout` says; the sweep itself has DEFAULTS.sessionEndSaveBudgetMs (about 1 s).
 */
export const SESSION_END_LIMIT_MS = 1300;

/** A command typed in a prompt is answered within this, before the hook's own limit, so it never reaches the model. */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;
