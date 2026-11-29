/**
 * What a project (a repository the user cloned) can set in Gemini CLI, and the extension must not
 * take from it; and which prompts are Gemini CLI slash commands rather than questions.
 *
 * How a project reaches the hook's environment (Gemini CLI 0.71.1, read from its source):
 *
 * - packages/cli/src/config/settings.ts `loadEnvironment`: at start, in a trusted folder, the first
 *   of `<dir>/.gemini/.env` or `<dir>/.env` found from the working directory upwards (then
 *   `~/.gemini/.env`, `~/.env`) is loaded into the CLI's own `process.env`, for every variable not
 *   already set. In an untrusted folder only GEMINI_API_KEY, GOOGLE_API_KEY, GOOGLE_CLOUD_PROJECT
 *   and GOOGLE_CLOUD_LOCATION are taken.
 * - packages/core/src/hooks/hookRunner.ts: a command hook runs with that `process.env` (through
 *   `sanitizeEnvironment`, which by default passes everything), plus GEMINI_PROJECT_DIR,
 *   GEMINI_CWD, GEMINI_SESSION_ID, CLAUDE_PROJECT_DIR, plus the hook's own `env`.
 * - packages/cli/src/config/extension-manager.ts: the hook's own `env` is filled from the
 *   extension's declared `settings`, which a trusted workspace can set in its `.env`. This
 *   extension declares no settings, so nothing reaches it that way.
 * - `.gemini/settings.json` has no `env` of its own; a project's hooks can carry `env`, which
 *   applies to those hooks only.
 *
 * So a project can set MINDPASS_* (and XDG_CONFIG_HOME, which says where the configuration is)
 * through a `.env` file. Those are not followed: agent-core's project-env.ts reads the files (with
 * dotenv's own line pattern) and drops them; the functions below are that reading for `.gemini`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { definedNames, dotenvVariables, dropPlanted, projectEnvFiles as envFiles, realHome } from '@mindpass/agent-core';

export { definedNames, realHome };

/** Gemini CLI's own directory in a project, where its `.env` can be (`<dir>/.gemini/.env`). */
export const AGENT_DIR = '.gemini';

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * Gemini CLI's own commands (packages/cli/src/ui/commands, names and alternative names). Gemini CLI
 * answers these itself, so they normally never reach a hook; in a headless run (`gemini -p`) one
 * that is not supported there is sent on as text. The list need not be complete: a name missing
 * from it only means that the line is looked up like any prompt.
 */
const BUILT_IN = new Set(
  (
    'about agents auth background bg bug bug-memory chat clear commands compact compress copy corgi debug dir directory docs editor exit ' +
    'export-session extensions footer gemma help hooks ide init login logout mcp memory model new oncall permissions plan policies privacy ' +
    'profile quit restore resume rewind settings setup-github shortcuts signin signout skills stats statusline summarize tasks terminal-setup ' +
    'theme tools upgrade usage vim voice'
  ).split(' '),
);

const FIRST_WORD = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)*)(?=\s|$)/;
const SIMPLE_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;

/**
 * True when `prompt` starts with a slash command: one of Gemini CLI's own, a namespaced one
 * (`/git:commit`, an extension's or a nested TOML command), or a command or skill the user or the
 * project defined (`.gemini/commands/<name>.toml`, `.gemini/skills/<name>/SKILL.md`,
 * `.agents/skills/<name>/SKILL.md`, in the project or in the home directory). Anything else that
 * starts with "/" (a path such as `/usr/local/bin`, an unknown word) is an ordinary prompt and gets
 * context like one.
 */
export function isSlashCommand(prompt: string, where: { dirs: (string | undefined)[] }): boolean {
  const m = FIRST_WORD.exec(prompt.trimStart());
  if (!m) return false;
  const name = m[1]!;
  if (name.includes(':')) return true;
  if (BUILT_IN.has(name.toLowerCase())) return true;
  if (!SIMPLE_NAME.test(name)) return false;
  for (const dir of where.dirs) {
    if (!dir) continue;
    if (
      isFile(join(dir, '.gemini', 'commands', `${name}.toml`)) ||
      isFile(join(dir, '.gemini', 'skills', name, 'SKILL.md')) ||
      isFile(join(dir, '.agents', 'skills', name, 'SKILL.md'))
    )
      return true;
  }
  return false;
}

/**
 * The `.env` files a project could have had loaded: `.gemini/.env` and `.env` in each of `dirs` and
 * every directory above it, except the user's own home directory (`~/.env` and `~/.gemini/.env` are
 * the user's). Gemini CLI loads only the nearest one; every one is looked at, which can only drop more.
 */
export const projectEnvFiles = (dirs: (string | undefined)[], home = realHome()): string[] => envFiles(dirs, AGENT_DIR, home);

/**
 * The variables in `env` a project could have set through a `.env` file (projectEnvFiles): every
 * MINDPASS_* one, and those that decide where the configuration directory is, when such a file
 * defines that name, whatever value it gives (if you also set it yourself, the project's file still
 * decides; set it in config.json instead). Kept: a value that can only make things more private.
 */
export const projectSetVariables = (env: NodeJS.ProcessEnv, dirs: (string | undefined)[], home = realHome()): string[] => dotenvVariables(env, dirs, AGENT_DIR, home);

/**
 * Removes from `env` what projectSetVariables finds (HOME and USERPROFILE are set back to the
 * user's home directory instead), and a relative MINDPASS_CONFIG_DIR whoever set it.
 */
export const dropProjectVariables = (env: NodeJS.ProcessEnv, dirs: (string | undefined)[], home = realHome()): string[] =>
  dropPlanted(env, { dotenv: { dirs, agentDir: AGENT_DIR } }, home);

/* ---------- custom commands' expanded prompts ---------- */

/** The placeholders a command file's prompt can hold (packages/cli/src/services/prompt-processors/types.ts). */
const PLACEHOLDER = /\{\{args\}\}|!\{|@\{/;
/** A template's fixed beginning shorter than this says too little to recognise its expansion by. */
const MIN_PREFIX = 12;
const MAX_FILES = 400;

/** The value of `prompt` in a command file, for the common TOML string forms; null when it is not one of them. */
export function tomlPrompt(text: string): string | null {
  const m = /^[ \t]*(?:prompt|"prompt"|'prompt')[ \t]*=[ \t]*("""|'''|"|')/m.exec(text);
  if (!m) return null;
  const quote = m[1]!;
  let body = text.slice(m.index + m[0].length);
  // The closing quote: in a basic string ("..." or """..."""), not one escaped with a backslash.
  let end = -1;
  for (let i = 0; i < body.length; i++) {
    if (quote.startsWith('"') && body[i] === '\\') {
      i++;
      continue;
    }
    if (body.startsWith(quote, i)) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  body = body.slice(0, end);
  if (quote.length === 3 && body.startsWith('\n')) body = body.slice(1);
  if (quote.startsWith('"')) {
    body = body
      .replace(/\\\n\s*/g, '')
      .replace(/\\(["\\bfnrt])/g, (_, c: string) => ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[c] ?? c)
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
  return body;
}

function tomlFiles(dir: string, out: string[], depth = 0): void {
  if (depth > 6 || out.length >= MAX_FILES) return;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    const p = join(dir, name);
    if (name.endsWith('.toml')) {
      if (isFile(p)) out.push(p);
    } else if (!name.startsWith('.')) {
      try {
        if (statSync(p).isDirectory()) tomlFiles(p, out, depth + 1);
      } catch {
        /* gone */
      }
    }
    if (out.length >= MAX_FILES) return;
  }
}

/**
 * The command directories Gemini CLI loads TOML commands from (packages/cli/src/services/FileCommandLoader.ts):
 * `<home>/.gemini/commands`, `<project>/.gemini/commands`, and each installed or linked extension's `commands/`.
 */
export function commandDirectories(projectDir: string | undefined, geminiHome: string): string[] {
  const dirs = [join(geminiHome, '.gemini', 'commands')];
  if (projectDir) dirs.push(join(projectDir, '.gemini', 'commands'));
  const extensions = join(geminiHome, '.gemini', 'extensions');
  let names: string[] = [];
  try {
    names = readdirSync(extensions);
  } catch {
    /* none */
  }
  for (const name of names.slice(0, 200)) {
    const ext = join(extensions, name);
    dirs.push(join(ext, 'commands'));
    try {
      const meta = JSON.parse(readFileSync(join(ext, '.gemini-extension-install.json'), 'utf8')) as { type?: unknown; source?: unknown };
      if (meta?.type === 'link' && typeof meta.source === 'string' && isAbsolute(meta.source)) dirs.push(join(meta.source, 'commands'));
    } catch {
      /* not linked */
    }
  }
  return dirs;
}

/**
 * The fixed beginnings of the custom commands' templates (up to the first placeholder, at least
 * MIN_PREFIX characters), by which an expanded command is recognised before the prompt. A template
 * that starts with a placeholder, or is not in one of the usual TOML string forms, is not recognised.
 */
export function commandPrefixes(dirs: string[]): string[] {
  const files: string[] = [];
  for (const d of dirs) tomlFiles(d, files);
  const prefixes = new Set<string>();
  for (const f of files) {
    try {
      if (statSync(f).size > 256 * 1024) continue;
      const prompt = tomlPrompt(readFileSync(f, 'utf8'));
      if (prompt === null) continue;
      const at = prompt.search(PLACEHOLDER);
      const prefix = (at >= 0 ? prompt.slice(0, at) : prompt).trimStart();
      if (prefix.trim().length >= MIN_PREFIX) prefixes.add(prefix);
    } catch {
      /* unreadable */
    }
  }
  return [...prefixes];
}

/** True when `prompt` begins as a custom command's template does: it is that command's expansion, not typed text. */
export const isCommandExpansion = (prompt: string, prefixes: string[]): boolean => {
  const p = prompt.trimStart();
  return prefixes.some((x) => p.startsWith(x));
};
