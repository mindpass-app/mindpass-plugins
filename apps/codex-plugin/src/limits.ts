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
 * and below the `timeout` of 5 s in hooks/hooks.json (Codex counts it in seconds; with no
 * `timeout` it would wait 600 s).
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/** A command typed in a prompt is answered within this, so it is always blocked with an answer before the hook gives up. */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;

/**
 * The same for SessionEnd. Codex caps a session-end hook's `timeout` at 3 s (and defaults it to 1 s:
 * codex-rs/hooks/src/engine/discovery.rs, normalize_command_hook), so hooks.json asks for 3 s. The
 * sweep itself has agent-core's DEFAULTS.sessionEndSaveBudgetMs (about 1 s).
 */
export const SESSION_END_LIMIT_MS = 2500;

/** Codex's own limits, as read in its source (rust-v0.172.0), for the tests. */
export const CODEX = { sessionEndMaxTimeoutSec: 3 } as const;
