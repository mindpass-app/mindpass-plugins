/**
 * Lines that are Devin's own commands, not questions: they are not looked up, and nothing in them is kept.
 *
 * - Devin's built-in slash commands (https://docs.devin.ai/cli/reference/commands.md, the slash command table, and
 *   https://docs.devin.ai/cli/essential-commands.md; v3000.15.14). The list need not be complete: a name missing from
 *   it only means that the line is looked up like any prompt.
 * - A namespaced one, `/<plugin>:<skill>` (a plugin's skills: https://docs.devin.ai/cli/extensibility/plugins/overview.md).
 * - `/<name>` for a skill Devin loads from the project or the user's folders
 *   (https://docs.devin.ai/cli/extensibility/skills/overview.md, and the other tools' folders it reads:
 *   https://docs.devin.ai/cli/reference/configuration/read-config-from.md).
 *
 * Anything else that starts with "/" (a path such as `/usr/local/bin`, an unknown word) is an ordinary prompt.
 *
 * Also: the marker line this plugin's own skills start with, for the case where Devin hands the prompt hook a skill's
 * text instead of the typed `/mindpass:<skill>` (not documented either way).
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Command, isCommand } from '@mindpass/agent-core';

const BUILT_IN = new Set(
  (
    'accept-edits add-dir agents archive ask autonomous billing btw bug bypass clear cloud cloud-setup code compact confetti config context continue ' +
    'copy exit export fast feedback fork fusion goal handoff help hooks login login-status logout ls mcp mode model mouse normal open org pickup plan ' +
    'platform plugins recap remove-dir rename repo resume revert rm-session rules session-stats shortcuts skills smart ssh steps subagents theme ' +
    'undo-add-dir update upgrade usage vim workspace'
  ).split(' '),
);

const FIRST_WORD = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)*)(?=\s|$)/;
const SIMPLE_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;

/** Where Devin reads skills from, relative to a project directory and to the home directory. */
export const PROJECT_SKILL_DIRS = ['.devin/skills', '.agents/skills', '.windsurf/skills', '.codeium/skills', '.claude/skills', '.github/skills', '.codex/skills', '.kiro/skills'];
export const HOME_SKILL_DIRS = ['.config/devin/skills', '.agents/skills', '.codeium/windsurf/skills', '.claude/skills', '.copilot/skills', '.codex/skills', '.kiro/skills'];

const isFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

/** True when `prompt` starts with one of Devin's commands or a skill it would run (see above). */
export function isDevinCommand(prompt: string, where: { projectDirs: (string | undefined)[]; home?: string | undefined }): boolean {
  const m = FIRST_WORD.exec(prompt.trimStart());
  if (!m) return false;
  const name = m[1]!;
  if (name.includes(':')) return true;
  if (BUILT_IN.has(name.toLowerCase())) return true;
  if (!SIMPLE_NAME.test(name)) return false;
  const has = (base: string | undefined, dirs: string[]) => !!base && dirs.some((d) => isFile(join(base, d, name, 'SKILL.md')));
  return where.projectDirs.some((p) => has(p, PROJECT_SKILL_DIRS)) || has(where.home, HOME_SKILL_DIRS);
}

/** `[mindpass-skill <command> <arg>]`, the first line of this plugin's skills (plugin/skills/<command>/SKILL.md). */
const SKILL_MARK = /^\[mindpass-skill ([a-z]+)(?:[ \t]+([^\]\r\n]*))?\][ \t]*(?:\r?\n|$)/;
/** What may come before it when Devin hands over a skill's text: one opening tag, and the skill's frontmatter. */
const OPENING_TAG = /^<[A-Za-z][\w:.-]*(?:\s[^>\r\n]*)?>[ \t]*(?:\r?\n|$)/;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * The command one of this plugin's own skills stands for, when the prompt is that skill's text. The skills can only be
 * started by the user (`triggers: [user]`), so the marker means the user typed `/mindpass:<command>`. The marker counts
 * only at the very start of the prompt (after at most one opening tag and the frontmatter): a marker further down, in
 * pasted text or a file's contents, is an ordinary prompt. An argument Devin did not fill in (`$ARGUMENTS` left as it
 * is) counts as none.
 */
export function ownSkill(prompt: string): { name: Command; arg: string } | null {
  let text = prompt.replace(/^﻿/, '').trimStart();
  let tagged = false;
  let fronted = false;
  for (let i = 0; i < 2; i++) {
    const tag = tagged ? null : OPENING_TAG.exec(text);
    if (tag) {
      tagged = true;
      text = text.slice(tag[0].length).trimStart();
      continue;
    }
    const front = fronted ? null : FRONTMATTER.exec(text);
    if (front) {
      fronted = true;
      text = text.slice(front[0].length).trimStart();
    }
  }
  const m = SKILL_MARK.exec(text);
  if (!m || !isCommand(m[1]!)) return null;
  const arg = (m[2] ?? '').trim();
  return { name: m[1]! as Command, arg: arg === '$ARGUMENTS' || arg === '$1' ? '' : arg };
}
