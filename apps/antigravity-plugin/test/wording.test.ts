/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns with what Antigravity puts in front of it. A hook line is a step's
 * `renderInfo.markdown` (its escapes are not shown); a command's answer an `errorMessage`, after `error: ` in a
 * headless run (7 columns). The escaped line still holds the same words.
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';
import { markdownText } from '../src/output.ts';

const PREFIX = { line: 0, answer: columns('error: ') };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
    // Rendered, the markdown shows the line itself.
    for (const l of list) expect(markdownText(l.text).replace(/\\(.)/g, '$1')).toBe(l.text);
  });
});
