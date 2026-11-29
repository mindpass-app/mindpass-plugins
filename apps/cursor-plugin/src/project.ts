/**
 * What a workspace (a repository the user opened) can set in Cursor, and the plugin must not take from it.
 *
 * Cursor runs the hooks a project's Claude Code settings define (`.claude/settings.json`,
 * `.claude/settings.local.json`; "Third-Party Imports", on by default). Whether it also applies their `env` block to
 * hooks is not documented, so it is assumed that it may: a variable such a file sets is not followed, by agent-core's
 * rule for Claude Code settings (project-env.ts dropPlanted), the one the Claude Code plugin follows. The user's e-mail
 * address, which Cursor hands its hooks, is removed whoever set it.
 *
 * A workspace's own `.cursor/hooks.json` can also hand variables to later hooks (a sessionStart hook's `env`). Those
 * hooks run only in a workspace the user trusted, and a hook is a command: whatever it could point this plugin at, it
 * can already do itself. That is the boundary Cursor draws, and this file does not pretend to draw another.
 */
import { dropPlanted, type PlantedSources } from '@mindpass/agent-core';

/** The planted-variable sources for the given project directories. */
export const plantedIn = (projectDirs: (string | undefined)[]): PlantedSources => ({ claudeSettings: projectDirs, never: ['CURSOR_USER_EMAIL'] });

/** Removes from `env` what the projects' Claude Code settings set, and the user's e-mail address. */
export const dropProjectVariables = (env: NodeJS.ProcessEnv, projectDirs: (string | undefined)[]): string[] => dropPlanted(env, plantedIn(projectDirs));
