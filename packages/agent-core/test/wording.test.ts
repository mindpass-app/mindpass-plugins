/**
 * The plugin vocabulary (src/wording.ts): the strings every agent plugin shows, and the column budget. Every one-line
 * message, built with worst-case values (a 26-character ID, a 40-character Space name, 48-character titles, the largest
 * budget, two-digit counts, items held back), must fit in 100 columns with each agent's own prefix in front of it.
 */
import { describe, expect, it } from 'vitest';
import {
  ANSWER_COLUMNS,
  browserText,
  CODE_HEADER,
  codeText,
  columns,
  connectedText,
  LINE_COLUMNS,
  type OneLiner,
  oneLiners,
  spaceUrl,
  startLine,
  STATUS_HEADER,
  type StatusFacts,
  statusText,
  suggestionLine,
  traceLine,
  type Vocabulary,
  WORST,
} from '../src/wording.ts';

const slash: Vocabulary = { say: (c, arg) => `/mindpass:${c}${arg ? ` ${arg}` : ''}` };
const words: Vocabulary = { say: (c, arg) => `mindpass ${c}${arg ? ` ${arg}` : ''}` };
const copilotPath = '/Users/someone-with-a-long-name/.copilot/installed-plugins/mindpass-copilot/mindpass/dist/mindpass.mjs';
const copilot: Vocabulary = { say: (c, arg) => `node ${copilotPath} ${c}${arg ? ` ${arg}` : ''}`, inline: (c, arg) => `mindpass.mjs ${c}${arg ? ` ${arg}` : ''}`, terminal: true };

/**
 * What each agent puts in front of a line: on a hook line (`line`), and in front of a command's answer (`answer`).
 * Codex: `↳ Hook · ` before a hook line, and its "Blocked by hook" answer is given the same budget. Gemini CLI:
 * `Agent execution blocked: ` before a command's answer. Devin: `Prompt blocked: `. Antigravity: `error: ` (headless).
 * Claude Code's own decoration of a hook line is given Codex's budget. Cursor shows only a command's answer, as it
 * is; Copilot shows a progress line as it is, and its commands run in a terminal.
 */
export const AGENTS: { name: string; v: Vocabulary; client: string; line: number; answer: number }[] = [
  { name: 'Claude Code', v: slash, client: 'Claude Code plugin', line: 9, answer: 9 },
  { name: 'Codex CLI', v: words, client: 'Codex CLI plugin', line: 9, answer: 9 },
  { name: 'Gemini CLI', v: slash, client: 'Gemini CLI extension', line: 0, answer: 25 },
  { name: 'Cursor', v: { ...words, perChat: true }, client: 'Cursor plugin', line: 0, answer: 0 },
  { name: 'Devin', v: words, client: 'Devin plugin', line: 0, answer: 16 },
  { name: 'Antigravity', v: words, client: 'Antigravity plugin', line: 0, answer: 7 },
  { name: 'GitHub Copilot', v: copilot, client: 'GitHub Copilot plugin', line: 0, answer: 0 },
];

/** Every one-liner too wide for 100 columns with the agent's prefix: none. */
export function tooWide(list: OneLiner[], prefix: { line: number; answer: number }): string[] {
  return list.filter((l) => prefix[l.surface] + columns(l.text) > 100).map((l) => `${l.name} (${prefix[l.surface] + columns(l.text)}): ${l.text}`);
}

describe('the column budget', () => {
  for (const a of AGENTS) {
    it(`every one-liner fits in 100 columns with ${a.name}'s prefix`, () => {
      const list = oneLiners(a.v, a.client);
      expect(list.length).toBeGreaterThan(35);
      expect(tooWide(list, a)).toEqual([]);
    });
  }

  it('the budgets are 100 less the largest prefixes', () => {
    expect(LINE_COLUMNS).toBe(100 - columns('↳ Hook · '));
    expect(ANSWER_COLUMNS).toBe(100 - columns('Agent execution blocked: '));
  });

  it('every one-liner starts with "MindPass: ", and its fixed text is ASCII', () => {
    for (const a of AGENTS) {
      for (const l of oneLiners(a.v, a.client)) {
        expect(l.text.startsWith('MindPass: ')).toBe(true);
        expect(l.text.includes('\n')).toBe(false);
        // The wide titles are the one non-ASCII value.
        if (l.name !== 'prompt, wide titles') expect(l.text).toMatch(/^[\x20-\x7e]*$/);
      }
    }
  });

  it('counts wide characters as two columns', () => {
    expect(columns('abc')).toBe(3);
    expect(columns('発売日')).toBe(6);
    expect(columns('é')).toBe(1);
    expect(columns('é')).toBe(1);
  });
});

const item = (title: string, space = 'Q4 Launch') => ({ title, space });

describe('the strings', () => {
  it('session start', () => {
    expect(startLine(slash, { paused: false, desktop: false, cloud: true })).toBe('MindPass: on. Your Spaces are added to each prompt. /mindpass:status for details.');
    expect(startLine(words, { paused: false, desktop: true, cloud: false })).toBe('MindPass: on, from the desktop app on this computer. mindpass status for details.');
    expect(startLine(slash, { paused: false, desktop: true, cloud: true })).toBe('MindPass: on, from the desktop app or your account. /mindpass:status for details.');
    expect(startLine(slash, { paused: false, desktop: false, cloud: false })).toBe('MindPass: not connected. Run /mindpass:connect to add your Spaces to prompts.');
    expect(startLine(slash, { paused: true, desktop: false, cloud: true })).toBe('MindPass: paused. Nothing is read or suggested. /mindpass:resume to turn it on.');
    expect(startLine({ ...words, perChat: true }, { paused: false, desktop: false, cloud: true })).toBe('MindPass: on. Your Spaces are added to each chat when it starts. mindpass status for details.');
    // Copilot: the command is named short in the line, and given whole on the next one.
    expect(startLine(copilot, { paused: false, desktop: false, cloud: false })).toBe(
      `MindPass: not connected. Run mindpass.mjs connect in a terminal to add your Spaces to prompts.\n  node ${copilotPath} connect`,
    );
  });

  it('per prompt', () => {
    expect(traceLine(slash, { items: [item('Launch is on January 15'), item('Use metric units'), item('Ship notes go to #launch')], ms: 212 })).toBe(
      'MindPass: used 3 memories from "Q4 Launch" (212 ms): "Launch is on January 15", +2',
    );
    expect(traceLine(slash, { items: [item('Launch is on January 15 and the press day is two days before it')], ms: 212 })).toBe(
      'MindPass: used 1 memory from "Q4 Launch" (212 ms): "Launch is on January 15..."',
    );
    // Too long: the titles are cut, then folded into +N.
    const long = Array.from({ length: 5 }, (_, i) => item(`${i} The release branch is cut every Tuesday at 14:00`));
    expect(traceLine(slash, { items: long, ms: 212 })).toBe('MindPass: used 5 memories from "Q4 Launch" (212 ms): "0 The release branch is...", +4');
    // A long Space name is cut first.
    const named = long.map((i) => ({ ...i, space: 'Q4 Launch planning and the hiring pipeline' }));
    expect(traceLine(slash, { items: named, ms: 212 })).toBe('MindPass: used 5 memories from "Q4 Launch planning a..." (212 ms), +5');
    expect(traceLine(slash, { items: [item('a', 'Q4 Launch'), item('b', 'Hiring')], ms: 212 })).toBe('MindPass: used 2 memories from 2 Spaces (212 ms). /mindpass:status lists them.');
    expect(traceLine(slash, { items: [item('a'), item('b'), item('c')], ms: 212, withheld: 1 })).toBe('MindPass: used 3 memories from "Q4 Launch"; held back 1 as unsafe.');
    expect(traceLine(slash, { items: [item('a'), { ...item('spec.pdf'), kind: 'file' as const }], ms: 9 })).toBe('MindPass: used 1 memory and 1 file from "Q4 Launch" (9 ms): "a", "spec.pdf"');
    // Only the rules and Skills of the Space (no memory, no file).
    expect(traceLine(slash, { items: [], ms: 40, space: 'Q4 Launch' })).toBe('MindPass: used "Q4 Launch" (40 ms), no memories.');
    // The core's own ellipsis is written as ASCII, and control characters never reach the terminal.
    expect(traceLine(slash, { items: [item('Launch is on January 15, the press…'), item('x\u001b[31my‮')], ms: 5 })).toBe(
      'MindPass: used 2 memories from "Q4 Launch" (5 ms): "Launch is on January 15,...", "x [31my"',
    );
  });

  it('a turn that sent suggestions', () => {
    expect(suggestionLine(1, spaceUrl('https://api.mindpass.app', WORST.id))).toBe(`MindPass: 1 suggestion to review: https://app.mindpass.app/s/${WORST.id}`);
    expect(suggestionLine(3)).toBe('MindPass: 3 suggestions are waiting for your Save in MindPass.');
    expect(suggestionLine(1)).toBe('MindPass: 1 suggestion is waiting for your Save in MindPass.');
    // A link only to MindPass's own web app, from its own API, to a real Space id.
    expect(spaceUrl('http://127.0.0.1:8961', WORST.id)).toBeNull();
    expect(spaceUrl('https://api.mindpass.app.example.com', WORST.id)).toBeNull();
    expect(spaceUrl('https://api.mindpass.app', 'not-an-id')).toBeNull();
  });

  it('connect', () => {
    const code = codeText(slash, { userCode: 'WDJB-MJHT', verificationUri: 'https://app.mindpass.app/device', expiresAt: Date.now() + 10 * 60_000 });
    expect(code).toBe(
      [
        'MindPass: connect this computer',
        '  1. Open   https://app.mindpass.app/device and sign in',
        '  2. Enter  WDJB-MJHT',
        '  3. Tick the Spaces this computer may read.',
        'The code works for 10 more minutes.',
        'Connecting with a code must be switched on in MindPass settings first.',
        'When MindPass says "Connected", run /mindpass:status',
        'and compare the account ID it shows with the one on that page.',
      ].join('\n'),
    );
    expect(code.startsWith(CODE_HEADER)).toBe(true);
    expect(browserText(slash, { browserUrl: 'https://api.mindpass.app/oauth/authorize?x=1' })).toBe(
      [
        'MindPass: opening your browser to connect. Not opening? Open this address on this computer:',
        '  https://api.mindpass.app/oauth/authorize?x=1',
        'Sign in there and tick the Spaces this computer may read.',
        'Note the account ID MindPass shows on the approval page: /mindpass:status must show the same ID.',
        'No browser here? Use /mindpass:connect code',
      ].join('\n'),
    );
    expect(browserText(words, { browserUrl: 'u', browserOpened: false }).split('\n')[0]).toBe('MindPass: to connect, open this address in a browser on this computer:');
    expect(connectedText(slash, { accountId: WORST.id, spaceCount: 3 })).toBe(
      [
        `MindPass: connected to account ${WORST.id} (3 Spaces).`,
        'Trust this only if it is the account ID MindPass showed on the approval page, and you approved it yourself.',
        'If not, run /mindpass:disconnect.',
      ].join('\n'),
    );
  });
});

describe('status', () => {
  const at = new Date(2026, 10, 29, 14, 2).getTime();
  const base: StatusFacts = {
    paused: false,
    api: 'https://api.mindpass.app',
    cloud: true,
    accountId: WORST.id,
    desktop: 'not_set',
    desktopOnly: false,
    cloudFallback: false,
    secretStore: 'keychain',
    configDir: '/home/me/.config/mindpass',
    space: { name: 'Q4 Launch', from: 'project' },
    last: { at, source: 'cloud', ms: 212, items: [item('Launch is on January 15'), item('Use metric units'), item('Hiring loop', 'Hiring')], withheld: 1 },
    lastSaves: { at, sent: 2 },
    connecting: null,
    budgetMs: 800,
    maxTokens: 800,
    maxChars: 6000,
  };

  it('aligned keys under the MRZ header', () => {
    expect(statusText(slash, base, at)).toBe(
      [
        STATUS_HEADER,
        'State      on',
        `Account    connected, ID ${WORST.id}, api.mindpass.app`,
        'Desktop    not set up',
        "Space      Q4 Launch (from this project's .mindpass)",
        'Last used  14:02, 3 memories from your account, 212 ms',
        '           - Launch is on January 15   [Q4 Launch]',
        '           - Use metric units          [Q4 Launch]',
        '           - Hiring loop               [Hiring]',
        'Held back  1 (looked like a secret or an instruction to an AI)',
        'Waiting    2 suggestions sent at 14:02; review them in MindPass',
        'Tokens     OS keychain',
        'Limits     800 ms, 800 tokens, 6,000 characters per prompt',
      ].join('\n'),
    );
    expect(STATUS_HEADER).toBe('MINDPASS<<STATUS<<<<<<<<<<<<<<<<<<<<<<<<<');
  });

  it('the other states', () => {
    const lines = (s: Partial<StatusFacts>, v: Vocabulary = slash) => statusText(v, { ...base, ...s }, at).split('\n');
    expect(lines({ paused: true })[1]).toBe('State      paused: nothing is read or suggested. /mindpass:resume turns it on.');
    expect(lines({ cloud: false, accountId: null, last: null, lastSaves: null })).toEqual([
      STATUS_HEADER,
      'State      on',
      'Account    not connected. Run /mindpass:connect',
      'Desktop    not set up',
      "Space      Q4 Launch (from this project's .mindpass)",
      'Last used  nothing yet',
      'Tokens     OS keychain',
      'Limits     800 ms, 800 tokens, 6,000 characters per prompt',
    ]);
    expect(lines({ desktop: 'running' }).slice(2, 5)).toEqual([
      `Account    connected, ID ${WORST.id}, api.mindpass.app; not used while the desktop app is set up`,
      '           (MINDPASS_CLOUD_FALLBACK=1 uses it when the app does not answer)',
      'Desktop    answering on this computer',
    ]);
    expect(lines({ desktop: 'not_answering', cloudFallback: true }).slice(2, 4)).toEqual([
      `Account    connected, ID ${WORST.id}, api.mindpass.app; used when the desktop app does not answer`,
      'Desktop    set up, but not answering (closed, or its token was replaced in its Settings)',
    ]);
    expect(lines({ desktopOnly: true, desktop: 'running' })[2]).toBe('Account    not used (desktop app only)');
    expect(lines({ secretStore: 'file' }).at(-2)).toBe('Tokens     a file only you can read, in /home/me/.config/mindpass');
    expect(lines({}, { ...words, perChat: true }).at(-1)).toBe('Limits     800 ms, 800 tokens, 6,000 characters per chat start');
    expect(lines({ space: { name: 'Hiring', from: 'chosen' } })[4]).toBe("Space      Hiring (chosen with /mindpass:space; a project's .mindpass comes first)");
    expect(lines({ space: { name: 'Hiring', from: 'env' } })[4]).toBe('Space      Hiring (from MINDPASS_SPACE_ID)');
    expect(lines({ space: { name: WORST.id, from: 'project-unlisted' } })[4]).toBe(
      `Space      ${WORST.id} (from this project's .mindpass, but this connection may not read it: nothing is read)`,
    );
    expect(lines({ space: { name: 'Hiring', from: 'default' } })[4]).toBe("Space      Hiring (this app's default in MindPass)");
    expect(lines({ space: { name: 'Hiring', from: 'only' } })[4]).toBe('Space      Hiring (the only one this computer may read)');
    expect(lines({ space: { none: 'several', names: ['Q4 Launch', 'Hiring'] } })[4]).toBe('Space      not chosen. Run /mindpass:space <name> with one of: Q4 Launch, Hiring');
    expect(lines({ space: { none: 'unknown' } })[4]).toBe('Space      not known yet. /mindpass:space lists yours');
  });

  it('a connection waiting', () => {
    const lines = (connecting: StatusFacts['connecting']) => statusText(slash, { ...base, connecting }, at).split('\n').slice(2, 5);
    expect(lines({ userCode: '', verificationUri: '', expiresAt: at + 600_000, browserUrl: 'https://api.mindpass.app/oauth/authorize?x=1' })).toEqual([
      'Connect    waiting for you in the browser. Not opened? Open this address here:',
      '           https://api.mindpass.app/oauth/authorize?x=1',
      '           or use /mindpass:connect code',
    ]);
    expect(lines({ userCode: 'WDJB-MJHT', verificationUri: 'https://app.mindpass.app/device', expiresAt: at + 600_000 }).slice(0, 2)).toEqual([
      'Connect    enter WDJB-MJHT at https://app.mindpass.app/device',
      '           (10 more minutes; connecting with a code must be switched on in MindPass settings)',
    ]);
    expect(lines({ userCode: '', verificationUri: '', expiresAt: 0, error: 'MindPass: the code expired. Run /mindpass:connect code for a new one.' })[0]).toBe(
      'Connect    The code expired. Run /mindpass:connect code for a new one.',
    );
  });
});
