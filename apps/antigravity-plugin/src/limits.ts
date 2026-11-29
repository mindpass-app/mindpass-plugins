/**
 * Time limits of the hook process, derived from agent-core's limits so that a configured budget can never outlast
 * the process that waits for it.
 *
 * Antigravity runs hooks synchronously: the agent loop waits for each one (https://antigravity.google/docs/hooks; a
 * hook's `timeout` defaults to 30 s). Each hook in plugin/hooks.json gets a shorter `timeout`, HOOK_TIMEOUT_S, so a
 * hook that hangs before its own limit (a slow Node start, say) holds the agent up for that long at most. A hook that
 * times out or fails is logged and ignored by Antigravity (fail-open).
 */
import { DEFAULTS, LIMITS } from '@mindpass/agent-core';

/** Starting, reading the event, writing state and closing connections: time beyond the budget itself. */
export const OVERHEAD_MS = 1000;

/**
 * Past this the hook gives up and prints its fallback. Above the largest budget a prompt can be given (contextFor ends
 * inside its budget, the reserve included) and above a turn end's save budget, and below HOOK_TIMEOUT_S.
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/** A command typed in a prompt is answered within this, before the hook's own limit, so it never reaches the model. */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;

/** The `timeout` every hook has in plugin/hooks.json, in seconds (Antigravity counts them in seconds). A test keeps the two in step. */
export const HOOK_TIMEOUT_S = 10;

/** Antigravity's own default `timeout`, for a hook that sets none. */
export const ANTIGRAVITY_DEFAULT_TIMEOUT_S = 30;
