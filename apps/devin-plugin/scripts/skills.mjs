#!/usr/bin/env node
/**
 * Writes plugin/skills/<command>/SKILL.md, one per command, so that `/mindpass:<command>` exists in Devin's slash menu.
 * Run by hand after changing the wording here; the files are committed, and the tests check they match this.
 *
 * The prompt hook answers a command itself. A skill's text is used only when that did not happen (the hooks did not
 * run: Restricted Mode in Devin Desktop, a hook that failed to load, the plugin not built), or when Devin hands the
 * hook the skill's text instead of the typed line: its first line, `[mindpass-skill <command>]`, is how the hook
 * knows it (src/slash.ts, ownSkill). The text runs no command, so a connection code never reaches the conversation,
 * and it holds none of the phrases the save picker keeps.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SKILLS = {
  connect: 'Connect this computer to your MindPass account in your browser (with "code": how to connect with a code, in a terminal of your own)',
  status: 'Show whether MindPass is on, the Space, and which memories the last prompt used (titles only)',
  pause: 'Pause MindPass: nothing is read before a prompt and nothing is suggested',
  resume: 'Turn MindPass back on after a pause',
  space: 'List the MindPass Spaces this computer may use, or choose one',
  disconnect: 'Delete the MindPass tokens kept on this computer',
};

export function skillText(name) {
  const mark = name === 'space' || name === 'connect' ? `[mindpass-skill ${name} $ARGUMENTS]` : `[mindpass-skill ${name}]`;
  const typed = name === 'space' ? 'mindpass space' : `mindpass ${name}`;
  const hint = name === 'space' ? ['argument-hint: "[name | default]"'] : name === 'connect' ? ['argument-hint: "[code]"'] : [];
  const front = ['---', `name: ${name}`, `description: ${SKILLS[name]}`, ...hint, 'triggers:', '  - user', '---'];
  const body =
    name === 'connect'
      ? [
          'The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).',
          '',
          'Do not run any command: a connection code must not appear in this conversation. Tell the user exactly this, and nothing else:',
          '',
          'MindPass: to connect, run this in a terminal of your own (not through Devin), in the folder you installed the MindPass plugin from:',
          '',
          '```',
          'node dist/mindpass.mjs connect',
          '```',
          '',
          'It opens your browser on the MindPass sign-in page (and shows its address), and waits until you approve. Add `--code` to connect with a code instead: it shows a code and the page to enter it on. Over SSH and without a display it uses a code by itself.',
        ]
      : [
          'The MindPass plugin answers this line itself, before it reaches you. You are reading it because that did not happen (its hooks did not run).',
          '',
          'Do not run any command. Tell the user exactly this, and nothing else:',
          '',
          `MindPass: no answer here. Type \`${typed}\` as the whole prompt, or run \`node dist/mindpass.mjs ${name === 'space' ? 'space [name]' : name}\` in a terminal, in the folder you installed the MindPass plugin from.`,
        ];
  return [...front, mark, '', ...body, ''].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const name of Object.keys(SKILLS)) {
    const dir = join(root, 'plugin', 'skills', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skillText(name));
  }
  console.log(`plugin/skills: ${Object.keys(SKILLS).join(', ')}`);
}
