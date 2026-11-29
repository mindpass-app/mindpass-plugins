/**
 * What a repository (one the user cloned) can set for this plugin's hook process in Copilot, and the plugin must not
 * take from it.
 *
 * Copilot CLI 1.0.116 added an `env` setting: "Environment variables added to every process Copilot starts for you:
 * shell tool commands, your own ! shell commands, local stdio MCP servers, local LSP servers, hooks and extensions"
 * (`copilot help config`, 1.0.117). Settings are read from `~/.copilot/settings.json` and, for a repository, from
 * `.github/copilot/settings.json` and `.github/copilot/settings.local.json`; nothing there says a repository may not
 * set `env`, so it is assumed that it may. A repository could then point the plugin at another address, at a
 * configuration of its own (XDG_CONFIG_HOME, HOME), or switch the cloud fallback on. Every MINDPASS_* variable and the
 * location variables such a file sets are dropped (HOME and USERPROFILE are set back to the real home directory), as
 * agent-core's project-env does for Claude Code settings. The user's own `~/.copilot/settings.json` is the user's and
 * is followed.
 *
 * A file that is not plain JSON (a comment, a trailing comma) is still looked at: every watched name written in it as
 * a key is dropped, whatever its value. That can only drop more.
 *
 * Copilot also reads a repository's `.claude/settings.json` and `.claude/settings.local.json`, but only for hooks,
 * `enabledPlugins` and `extraKnownMarketplaces` (`copilot help config`), not for `env`; agent-core's claudeSettings
 * source is passed as well, which can only drop more.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { realHome, samePath } from '@mindpass/agent-core';

const LOCATION_VARIABLES = ['XDG_CONFIG_HOME', 'APPDATA', 'HOME', 'USERPROFILE'];
/** Names a browser opener would follow (xdg-open runs $BROWSER): the sign-in address must not go to a program a project chose. */
const OPENER_VARIABLES = ['BROWSER'];
const watched = (key: string) => key.startsWith('MINDPASS_') || LOCATION_VARIABLES.includes(key) || OPENER_VARIABLES.includes(key);

export const SETTINGS_FILES = ['.github/copilot/settings.json', '.github/copilot/settings.local.json'];

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

/** The watched variables in `env` that a repository's Copilot settings (in one of `dirs`) set. */
export function copilotSettingsVariables(env: NodeJS.ProcessEnv, dirs: (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const dir of new Set(dirs.filter((d): d is string => typeof d === 'string' && d.length > 0))) {
    for (const file of SETTINGS_FILES) {
      const path = join(dir, file);
      if (!isFile(path)) continue;
      let text: string;
      try {
        // A settings file is small; a huge one is not read.
        if (statSync(path).size > 1_000_000) continue;
        text = readFileSync(path, 'utf8').replace(/^﻿/, '');
      } catch {
        continue;
      }
      let vars: unknown;
      try {
        vars = (JSON.parse(text) as { env?: unknown } | null)?.env;
      } catch {
        // Not plain JSON: any watched name written as a key counts.
        for (const m of text.matchAll(/"((?:MINDPASS_[A-Za-z0-9_]*)|XDG_CONFIG_HOME|APPDATA|HOME|USERPROFILE)"\s*:/g)) if (env[m[1]!] !== undefined) found.add(m[1]!);
        continue;
      }
      if (!vars || typeof vars !== 'object') continue;
      for (const [key, value] of Object.entries(vars as Record<string, unknown>)) {
        if (watched(key) && env[key] !== undefined && env[key] === String(value)) found.add(key);
      }
    }
  }
  return [...found].sort();
}

/**
 * The repository a directory is in: the nearest directory at or above it with a `.git` entry (Copilot reads
 * repository settings at the repository's root, and a session can start in a subfolder). Undefined when there is none.
 */
export function repositoryRoot(dir: string | undefined): string | undefined {
  // A relative folder would be read against this process's own working directory: not the session's.
  if (!dir || !isAbsolute(dir)) return undefined;
  let d = resolve(dir);
  for (let i = 0; i < 64; i++) {
    if (existsSync(join(d, '.git'))) return d;
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

/**
 * The directories whose repository settings could have set this process's environment.
 *
 * - A hook: the project Copilot names (`COPILOT_PROJECT_DIR`, also `CLAUDE_PROJECT_DIR`: the repository's root, or the
 *   session's folder outside one), the event's `cwd` and the repository it is in. Not the hook process's own working
 *   directory: Copilot runs a plugin's hooks in the plugin's folder.
 * - A terminal command: where it is run, and the repository that is in.
 *
 * The home directory is never one (a dotfiles repository can make it look like a repository's root): what is there is
 * the user's own.
 */
export function settingsDirs(from: { eventCwd?: string | undefined; env?: NodeJS.ProcessEnv; cwd?: string }, home = realHome()): string[] {
  const env = from.env ?? {};
  const dirs = from.cwd !== undefined ? [from.cwd, repositoryRoot(from.cwd)] : [env.COPILOT_PROJECT_DIR, env.CLAUDE_PROJECT_DIR, from.eventCwd, repositoryRoot(from.eventCwd)];
  const isHome = (d: string) => !!home && samePath(d, home);
  return [...new Set(dirs.filter((d): d is string => typeof d === 'string' && d.length > 0 && isAbsolute(d) && !isHome(d)))];
}

/** Removes what copilotSettingsVariables finds. Returns the names dropped. */
export function dropCopilotSettings(env: NodeJS.ProcessEnv, dirs: (string | undefined)[], home = realHome()): string[] {
  const found = copilotSettingsVariables(env, dirs);
  for (const key of found) {
    if ((key === 'HOME' || key === 'USERPROFILE') && home) env[key] = home;
    else delete env[key];
  }
  return found;
}
