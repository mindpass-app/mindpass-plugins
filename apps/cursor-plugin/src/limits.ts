/**
 * Time limits of the hook process, derived from agent-core's limits so that a configured budget can never outlast
 * the process that waits for it.
 */
import { DEFAULTS, LIMITS, PENDING_MAX_AGE_MS } from '@mindpass/agent-core';

/** Starting, reading the event, writing state and closing connections: time beyond the budget itself. */
export const OVERHEAD_MS = 1000;

/**
 * Past this the hook gives up and prints the answer that changes nothing. Above the largest budget a context fetch
 * can be given and above the save budget, and below the `timeout` of 5 s in hooks/hooks.json (Cursor's timeouts are
 * in seconds).
 */
export const HOOK_LIMIT_MS = Math.max(LIMITS.budgetMs[1], DEFAULTS.saveBudgetMs) + OVERHEAD_MS;

/**
 * The kit's limit for a command it answers (HookKit.command). This plugin reads its own command forms (commands.ts
 * promptCommand), and a command still running at HOOK_LIMIT_MS gets main.ts's late answer instead.
 */
export const COMMAND_LIMIT_MS = HOOK_LIMIT_MS - 500;

/** The `timeout` every hook has in hooks/hooks.json, in seconds. */
export const HOOK_TIMEOUT_S = 5;

/** A chat's file not touched within this time (a chat that never reached a turn end or a session end) is deleted. */
export const PENDING_KEPT_MS = PENDING_MAX_AGE_MS;
