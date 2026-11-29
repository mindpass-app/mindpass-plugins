/**
 * Settings a project (a repository the user cloned) can plant in a hook's environment, which no plugin follows.
 *
 * An agent passes some project-controlled values to every hook it runs: Claude Code (and Cursor, which imports Claude
 * Code's settings) the `env` of `.claude/settings.json` / `.claude/settings.local.json`; Gemini CLI, in a trusted
 * folder, the nearest `.env` / `.gemini/.env`. A repository could then point a plugin at another address, at a
 * configuration of its own (through XDG_CONFIG_HOME or HOME), or switch the cloud fallback on. Every MINDPASS_*, BROWSER
 * variable and the location variables such a source sets are dropped (HOME and USERPROFILE are set back to the real
 * home directory), and a relative MINDPASS_CONFIG_DIR is never followed (a hook runs in the project's directory).
 * Kept whoever set them: values that can only make things more private (desktop-only on, the cloud fallback off).
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const LOCATION_VARIABLES = ['XDG_CONFIG_HOME', 'APPDATA', 'HOME', 'USERPROFILE'];
/** Names a browser opener would follow (xdg-open runs $BROWSER): the sign-in address must not go to a program a project chose. */
const OPENER_VARIABLES = ['BROWSER'];
const watched = (key: string) => key.startsWith('MINDPASS_') || LOCATION_VARIABLES.includes(key) || OPENER_VARIABLES.includes(key);

export function realHome(): string {
  try {
    return userInfo().homedir || '';
  } catch {
    return '';
  }
}

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

const dirsOf = (dirs: (string | undefined)[]) => [...new Set(dirs.filter((d): d is string => typeof d === 'string' && d.length > 0))];

/**
 * Claude Code settings: the variables in `env` that a project's `.claude/settings*.json` (in one of `projectDirs`)
 * sets to the value they have (kept: values that can only make things more private).
 */
export function claudeSettingsVariables(env: NodeJS.ProcessEnv, projectDirs: (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const projectDir of dirsOf(projectDirs)) {
    for (const file of ['settings.json', 'settings.local.json']) {
      const path = join(projectDir, '.claude', file);
      if (!isFile(path)) continue;
      let parsed: unknown;
      try {
        // A settings file is small; a huge one is not read.
        if (statSync(path).size > 1_000_000) continue;
        parsed = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        continue;
      }
      const vars = (parsed as { env?: unknown } | null)?.env;
      if (!vars || typeof vars !== 'object') continue;
      for (const [key, value] of Object.entries(vars as Record<string, unknown>)) {
        if (watched(key) && env[key] !== undefined && env[key] === String(value) && !onlyRestricts(key, env[key])) found.add(key);
      }
    }
  }
  return [...found];
}

/**
 * dotenv's own line pattern (dotenv 17.2.4 lib/main.js `LINE`, the version inside Gemini CLI 0.71.1's bundle, applied
 * after `\r\n?` becomes `\n`). `\s` takes in a byte-order mark, a no-break space, a vertical tab and a form feed, as
 * dotenv does.
 */
const DOTENV_LINE = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;
/** A wider look, line by line, for a name dotenv's pattern could reach in a way read differently here: more names can only drop more. */
const LOOSE_LINE = /^\s*(?:export\s+)?([\w.-]+)\s*(?:=|:)/gm;

/** realpath when there is one, so a home directory reached through a symbolic link is still recognised; any case on Windows. */
export function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  const [x, y] = [real(a), real(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * The `.env` files a project could have had loaded: `<agentDir>/.env` and `.env` in each of `dirs` and every directory
 * above it, except the user's own home directory. Every one is looked at, which can only drop more.
 */
export function projectEnvFiles(dirs: (string | undefined)[], agentDir: string | string[] = '.gemini', home = realHome()): string[] {
  const agentDirs = Array.isArray(agentDir) ? agentDir : [agentDir];
  const files = new Set<string>();
  for (const start of dirsOf(dirs)) {
    let dir = resolve(start);
    for (let i = 0; i < 64; i++) {
      if (!home || !samePath(dir, home)) {
        for (const f of [...agentDirs.map((a) => join(dir, a, '.env')), join(dir, '.env')]) if (isFile(f)) files.add(f);
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return [...files];
}

/** The names `.env` files define. A huge file is not read. */
export function definedNames(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const f of files) {
    try {
      if (statSync(f).size > 1_000_000) continue;
      const text = readFileSync(f, 'utf8').replace(/\r\n?/gm, '\n');
      for (const m of text.matchAll(DOTENV_LINE)) names.add(m[1]!);
      for (const m of text.matchAll(LOOSE_LINE)) names.add(m[1]!);
    } catch {
      /* unreadable: the agent could not have loaded it either */
    }
  }
  return names;
}

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);
const FALSY = new Set(['0', 'false', 'no', 'off']);

/** A value that can only make things more private is kept whoever set it. */
function onlyRestricts(key: string, value: string | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '') return false;
  if (key === 'MINDPASS_DESKTOP_ONLY') return !FALSY.has(v);
  if (key === 'MINDPASS_CLOUD_FALLBACK') return !TRUTHY.has(v);
  return false;
}

/** `.env` files: the watched variables such a file defines, whatever value it gives (kept: values that only restrict). */
export function dotenvVariables(env: NodeJS.ProcessEnv, dirs: (string | undefined)[], agentDir: string | string[] = '.gemini', home = realHome()): string[] {
  const names = definedNames(projectEnvFiles(dirs, agentDir, home));
  return [...names].filter((key) => watched(key) && env[key] !== undefined && !onlyRestricts(key, env[key])).sort();
}

export interface PlantedSources {
  /** Project directories whose Claude Code settings the agent passes to hooks (Claude Code, Cursor). */
  claudeSettings?: (string | undefined)[];
  /** Project directories whose `.env` the agent loads, and its own folder(s) for one (Gemini CLI: `.gemini`). */
  dotenv?: { dirs: (string | undefined)[]; agentDir: string | string[] };
  /** Variables to remove whoever set them (Cursor: the user's e-mail address). */
  never?: string[];
}

/** Removes what a project planted, from every source given. Returns the names dropped. */
export function dropPlanted(env: NodeJS.ProcessEnv, sources: PlantedSources, home = realHome()): string[] {
  const found = new Set<string>([
    ...(sources.claudeSettings ? claudeSettingsVariables(env, sources.claudeSettings) : []),
    ...(sources.dotenv ? dotenvVariables(env, sources.dotenv.dirs, sources.dotenv.agentDir, home) : []),
  ]);
  for (const key of found) {
    if ((key === 'HOME' || key === 'USERPROFILE') && home) env[key] = home;
    else delete env[key];
  }
  for (const key of sources.never ?? []) delete env[key];
  if (env.MINDPASS_CONFIG_DIR !== undefined && !isAbsolute(env.MINDPASS_CONFIG_DIR)) {
    delete env.MINDPASS_CONFIG_DIR;
    found.add('MINDPASS_CONFIG_DIR');
  }
  return [...found].sort();
}
