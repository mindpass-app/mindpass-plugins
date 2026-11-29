/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns. Copilot CLI shows a progress line as it is, and the commands run in a
 * terminal. A command is a whole terminal line with this installation's path (`say`), too long for a one-liner, so a
 * one-liner names it as `mindpass.mjs <command>` (`inline`), and the not-connected line gives the whole line on a line
 * of its own.
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners, startLine } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS, SCRIPT, shellWord } from '../src/commands.ts';

const PREFIX = { line: 0, answer: 0 };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });

  it('the not-connected line gives the whole command on a line of its own', () => {
    expect(startLine(OPTIONS, { paused: false, desktop: false, cloud: false })).toBe(
      `MindPass: not connected. Run mindpass.mjs connect in a terminal to add your Spaces to prompts.\n  node ${shellWord(SCRIPT)} connect`,
    );
  });
});
