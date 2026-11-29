/**
 * The plugin vocabulary (agent-core wording.ts) with this plugin's own commands: every one-line message, with
 * worst-case values, fits in 100 columns. Cursor shows no hook line, and a command's answer is the stopped prompt's
 * `user_message`, shown as it is. Its Spaces are added once per chat, so status says "per chat start".
 */
import { describe, expect, it } from 'vitest';
import { columns, oneLiners, statusText } from '@mindpass/agent-core';
import { CLIENT_NAME, OPTIONS } from '../src/commands.ts';

const PREFIX = { line: 0, answer: 0 };

describe('the column budget', () => {
  it('every one-liner fits in 100 columns with the prefix', () => {
    const list = oneLiners(OPTIONS, CLIENT_NAME);
    expect(list.length).toBeGreaterThan(35);
    expect(list.filter((l) => PREFIX[l.surface] + columns(l.text) > 100).map((l) => l.text)).toEqual([]);
  });

  it('the limits are per chat start', () => {
    const text = statusText(OPTIONS, {
      paused: false,
      api: 'https://api.mindpass.app',
      cloud: false,
      accountId: null,
      desktop: 'not_set',
      desktopOnly: false,
      cloudFallback: false,
      secretStore: 'keychain',
      configDir: '/x',
      space: { none: 'unknown' },
      last: null,
      lastSaves: null,
      connecting: null,
      budgetMs: 800,
      maxTokens: 800,
      maxChars: 6000,
    });
    expect(text.split('\n').at(-1)).toBe('Limits     800 ms, 800 tokens, 6,000 characters per chat start');
  });
});
