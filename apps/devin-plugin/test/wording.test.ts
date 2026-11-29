/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns with what Devin puts in front of it. A hook line is a `systemMessage`; a
 * command's answer is a blocked prompt's reason, which Devin's binary writes after `Prompt blocked: ` (16 columns).
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';

const PREFIX = { line: 0, answer: columns('Prompt blocked: ') };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });
});
