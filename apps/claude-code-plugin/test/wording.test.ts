/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns with what Claude Code puts in front of it. A blocked prompt's reason comes on a
 * line of its own, under "UserPromptSubmit operation blocked by hook:" (seen in scripts/real-run.mjs); how the TUI
 * decorates a hook's systemMessage is not documented, so both are given Codex's budget (`↳ Hook · `, 9 columns).
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';

const PREFIX = { line: 9, answer: 9 };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });
});
