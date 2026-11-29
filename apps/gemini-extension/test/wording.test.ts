/**
 * The plugin vocabulary (agent-core wording.ts) with this extension's own commands: every one-line message, with
 * worst-case values, fits in 100 columns with what Gemini CLI puts in front of it. A hook line is shown as it is; a
 * command's answer after `Agent execution blocked: ` (25 columns), Gemini CLI's own words for a denied prompt.
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';

const PREFIX = { line: 0, answer: columns('Agent execution blocked: ') };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(PREFIX.answer).toBe(25);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });
});
