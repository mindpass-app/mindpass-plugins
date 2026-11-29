/**
 * What a project (a repository the user cloned) can set in Claude Code, and the plugin must not
 * take from it.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { claudeSettingsVariables, dropPlanted } from '@mindpass/agent-core';

/**
 * Claude Code's own commands. A prompt that starts with one of these is a command line, not a
 * question to look context up for. The list need not be complete: a name missing from it only
 * means that the line is looked up like any prompt.
 */
const BUILT_IN = new Set(
  (
    'add-dir agents bashes btw bug chrome clear compact config context copy cost debug doctor effort exit export extra-usage fast feedback files fork ' +
    'help hooks ide init insights install-github-app keybindings login logout loop mcp memory mobile model output-style permissions plan plugin plugins ' +
    'pr-comments privacy-settings quit release-notes remote-env rename resume review rewind sandbox schedule security-review settings simplify skills ' +
    'stats status statusline tasks teleport terminal-setup theme todos upgrade usage vim'
  ).split(' '),
);

const FIRST_WORD = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)*)(?=\s|$)/;
const SIMPLE_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * True when `prompt` starts with a slash command: one of Claude Code's own, a namespaced one
 * (`/plugin:command`), or a command or skill the user or the project defined
 * (`.claude/commands/<name>.md`, `.claude/skills/<name>/SKILL.md`, in the project or in the home
 * directory). Anything else that starts with "/" (a path such as `/usr/local/bin`, an unknown
 * word) is an ordinary prompt and gets context like one.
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
    if (isFile(join(dir, '.claude', 'commands', `${name}.md`)) || isFile(join(dir, '.claude', 'skills', name, 'SKILL.md'))) return true;
  }
  return false;
}

/**
 * The variables in `env` that a project's own Claude Code settings (`.claude/settings.json`, `.claude/settings.local.json`
 * in each of `projectDirs`) set: agent-core's project-env, which every plugin shares.
 */
export const projectSetVariables = (env: NodeJS.ProcessEnv, projectDirs: (string | undefined)[]): string[] => claudeSettingsVariables(env, projectDirs);

/** Removes from `env` what projectSetVariables finds (HOME and USERPROFILE are set back to the real home directory). */
export const dropProjectVariables = (env: NodeJS.ProcessEnv, projectDirs: (string | undefined)[]): string[] => dropPlanted(env, { claudeSettings: projectDirs });
