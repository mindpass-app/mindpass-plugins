/**
 * Time limits of the hook process. They are derived from agent-core's limits so that a configured budget can never
 * outlast the process that waits for it.
 */
import { DEFAULTS, LIMITS } from '@mindpass/agent-core';

/** Starting, reading the event, writing state and closing connections: time beyond the budget itself. */
export const OVERHEAD_MS = 1000;

/**
 * The `timeoutSec` of every hook in plugin/hooks.json. Copilot's default is 30 s, and a hook that times out is killed
 * and the event goes on as if it had not run (fail-open), so a short one only bounds how long a prompt can wait.
 */
export const HOOK_TIMEOUT_S = 5;

/**
 * Past this the hook gives up and prints nothing. Above the largest budget a prompt can be given (contextFor ends
 * inside its budget, the reserve included) and above a turn end's save budget, and below HOOK_TIMEOUT_S.
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/**
 * The same for sessionEnd. Copilot CLI runs a session-end hook detached, with its full timeoutSec, but ends it along
 * with the CLI when the user quits; the sweep itself has DEFAULTS.sessionEndSaveBudgetMs (about 1 s).
 */
export const SESSION_END_LIMIT_MS = DEFAULTS.sessionEndSaveBudgetMs + OVERHEAD_MS;

/** Not used to answer a prompt (Copilot cannot block one from a command hook); the kit asks for it. */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;
