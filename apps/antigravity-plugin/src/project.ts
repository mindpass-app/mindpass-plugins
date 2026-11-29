/**
 * What a workspace (a repository the user opened) could set in the hook's environment, and the plugin must not
 * follow (agent-core project-env.ts).
 *
 * Antigravity's documentation names no workspace setting that reaches a hook's environment: `hooks.json` has no `env`,
 * `settings.json` is the user's own (`~/.gemini/antigravity-cli/settings.json`, or `--settings` for one session), and a
 * workspace's `.agents/hooks.json` runs hooks of its own, in processes of their own. A plugin hook gets the CLI's
 * environment plus `PLUGIN_ROOT` and `PLUGIN_DATA` (CLI 1.5.20's built-in hooks reference). Whether the CLI loads a
 * workspace `.env` into its own environment, as Gemini CLI does with `.env` and `.gemini/.env`, is not documented;
 * nor did a run here show it (no session can be started without signing in). So the safest reading is taken: every
 * `.env`, `.agents/.env` and `.gemini/.env` in a workspace folder (and in each directory above it, except the home
 * directory) counts as a source, and the MINDPASS_* and location variables it defines are dropped.
 *
 * The plugin's own folder (the hook's working directory, under ~/.gemini/config/plugins) is not looked at: walking up
 * from it would reach `~/.gemini/.env`, the user's own file.
 */
import { dropPlanted, type HookEventJson, type PlantedSources } from '@mindpass/agent-core';
import { cwdOf, workspacesOf } from './event.ts';

/** The directories whose `.env` files count: the event's workspace folders and agent directory, or a terminal's working directory. */
export function plantedDirs(event: HookEventJson | null, cwd: string): string[] {
  if (!event) return [cwd];
  const agentDir = cwdOf(event);
  return [...new Set([...workspacesOf(event), ...(agentDir ? [agentDir] : [])])];
}

/**
 * The sources for agent-core's runPlugin. PlantedSources takes one agent directory, so `.gemini/.env` is dropped here
 * and `.agents/.env` (with the plain `.env`) by runPlugin.
 */
export function plantedSources(event: HookEventJson | null, cwd: string, env: NodeJS.ProcessEnv = process.env): PlantedSources {
  const dirs = plantedDirs(event, cwd);
  return { dotenv: { dirs, agentDir: ['.agents', '.gemini'] } };
}

/** Both at once, for a caller that is not runPlugin. Returns the names dropped. */
export function dropWorkspaceVariables(env: NodeJS.ProcessEnv, dirs: string[]): string[] {
  return dropPlanted(env, { dotenv: { dirs, agentDir: ['.agents', '.gemini'] } });
}
