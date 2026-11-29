/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns with what Codex puts in front of it: `↳ Hook · ` (9 columns) before a hook
 * line; a blocked prompt's answer, under "Blocked by hook", is given the same budget.
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';

const PREFIX = { line: columns('↳ Hook · '), answer: columns('↳ Hook · ') };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(PREFIX.line).toBe(9);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });
});
