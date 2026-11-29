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
 * and below the `timeout` of 5000 ms in extension/hooks/hooks.json (Gemini CLI counts hook
 * timeouts in milliseconds).
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/**
 * A `/mindpass:` command is answered within this, well inside HOOK_LIMIT_MS: a command still
 * running at the hook's limit would print nothing, and the prompt would go to the model.
 */
export const COMMAND_LIMIT_MS = 3500;

/** The `timeout` every hook in hooks.json has, in milliseconds. A test keeps the two in step. */
export const HOOK_TIMEOUT_MS = 5000;
