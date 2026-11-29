/**
 * The plugin vocabulary: every line an agent plugin shows the user, in one place (docs/design/redesign-2026.md,
 * section 4). Seven plugins (Claude Code, Codex CLI, Gemini CLI, Cursor, Devin, Antigravity, GitHub Copilot) show
 * these same words; an adapter only decides where a line goes (a hook line, a blocked prompt's reason, a progress
 * line, a markdown step), never what it says.
 *
 * The rules:
 * - Every message starts with `MindPass:`. The status block, headed by its MRZ line, is the one exception.
 * - The app's nouns: rules, memories, files, Skills, Spaces, suggestions. Never "saved items" or "context".
 * - ASCII only in the fixed text (`-`, `...`, `,`): Windows consoles vary.
 * - A one-liner fits in 100 columns with the agent's own prefix in front of it. The largest prefixes are Codex's
 *   `↳ Hook · ` (9 columns) on a hook line and Gemini CLI's `Agent execution blocked: ` (25) in front of a command's
 *   answer, so a hook line gets LINE_COLUMNS and a command's one-line answer ANSWER_COLUMNS. When a line is too long:
 *   Space names are cut to 20 characters plus `...`, then titles to 24, then the titles left are folded into `+N`.
 * - Titles and Space names come from saved text: they always go through plainText(), and a memory's content is never
 *   printed (its title is its first words, context.ts titleOf).
 * - `{cmd:x}` is the adapter's `say` (`/mindpass:x` in Claude Code and Gemini CLI, `mindpass x` where commands are
 *   typed as words). Where `say` is a whole terminal line (Copilot: `node <path> x`), a one-liner names the command by
 *   `inline` instead, and a line the user has to act on gets the whole command on a line of its own.
 */
import { plainText } from './context.ts';
import type { ContextItem } from './state.ts';

/** The commands every plugin offers (commands.ts COMMANDS). */
export type CommandName = 'connect' | 'status' | 'pause' | 'resume' | 'disconnect' | 'space';

/** How this agent writes a command, and the few facts about it that change a word. */
export interface Vocabulary {
  /** How the user types a command in this agent: say('status') is `/mindpass:status` or `mindpass status`. */
  say: (command: CommandName, arg?: string) => string;
  /** The command as named inside a one-line message, where `say` is too long for one (Copilot: `mindpass.mjs status`). */
  inline?: (command: CommandName, arg?: string) => string;
  /** Commands run in a terminal, not in the agent's prompt (Copilot). */
  terminal?: boolean;
  /** The context is added once, when a chat starts, not before each prompt (Cursor). */
  perChat?: boolean;
}

/** Columns a hook line may take: 100 less Codex's `↳ Hook · `. */
export const LINE_COLUMNS = 91;
/** Columns a command's one-line answer may take: 100 less Gemini CLI's `Agent execution blocked: `. */
export const ANSWER_COLUMNS = 75;
/** How far a Space name, then a title, is cut when a line is too long. */
export const SPACE_CUT = 20;
export const TITLE_CUT = 24;

/** The first line of the code block (codeText). Devin finds the block by it, to keep a code out of a blocked prompt. */
export const CODE_HEADER = 'MindPass: connect this computer';
/** The first line of the status block. */
export const STATUS_HEADER = 'MINDPASS<<STATUS<<<<<<<<<<<<<<<<<<<<<<<<<';

/** East Asian wide and fullwidth characters, and most emoji: two columns in a terminal. */
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;
/** Combining marks and zero-width characters: no column of their own. */
const ZERO = /[̀-ͯ​-‍︀-️]/u;

/** How many terminal columns `s` takes. */
export function columns(s: string): number {
  let n = 0;
  for (const ch of s) n += ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
  return n;
}

/** `s` cut to `max` columns, with `...` after it when anything was cut. */
export function cut(s: string, max: number): string {
  if (columns(s) <= max) return s;
  let out = '';
  let n = 0;
  for (const ch of s) {
    const w = ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
    if (n + w > max) break;
    out += ch;
    n += w;
  }
  return `${out.trimEnd()}...`;
}

/** Saved text as it is shown: one line, no control characters, and the core's own `…` written as `...`. */
export const shown = (s: string): string => plainText(s).replace(/…/g, '...');

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const inline = (v: Vocabulary, c: CommandName, arg?: string) => (v.inline ?? v.say)(c, arg);
/** A ConfigError's message (or any other text) as a MindPass line. */
export const asLine = (text: string): string => (/^MindPass: /.test(text) ? text : `MindPass: ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
/** The same line without its `MindPass: `, to go after a status key. */
const bare = (line: string) => line.replace(/^MindPass: /, '').replace(/^./, (c) => c.toUpperCase());

// ---------------------------------------------------------------------------------------------------------------
// Hook lines: the session start, each prompt, a turn's end.

/** What the session-start line knows: no keychain or desktop probe, it must be instant. */
export interface StartFacts {
  paused: boolean;
  /** A desktop address is set. */
  desktop: boolean;
  /** The account is asked (connected, and not ruled out by a desktop address without cloud fallback). */
  cloud: boolean;
}

export function startLine(v: Vocabulary, s: StartFacts): string {
  if (s.paused) return `MindPass: paused. Nothing is read or suggested. ${inline(v, 'resume')} to turn it on.`;
  if (s.desktop && s.cloud) return `MindPass: on, from the desktop app or your account. ${inline(v, 'status')} for details.`;
  if (s.desktop) return `MindPass: on, from the desktop app on this computer. ${inline(v, 'status')} for details.`;
  if (s.cloud) return `MindPass: on. Your Spaces are added to ${v.perChat ? 'each chat when it starts' : 'each prompt'}. ${inline(v, 'status')} for details.`;
  const line = `MindPass: not connected. Run ${inline(v, 'connect')}${v.terminal ? ' in a terminal' : ''} to add your Spaces to prompts.`;
  return v.inline ? `${line}\n  ${v.say('connect')}` : line;
}

/** What one lookup added: memories and files (a rule or a Skill is no item: a result with none added only those). */
export interface TraceFacts {
  items: Pick<ContextItem, 'title' | 'space' | 'kind'>[];
  ms: number;
  withheld?: number;
  /** The Space the lookup read, when the result says (context.ts). */
  space?: string;
}

/** "3 memories", "1 file", "3 memories and 1 file". */
export function itemCount(items: Pick<ContextItem, 'kind'>[]): string {
  const files = items.filter((i) => i.kind === 'file').length;
  const memories = items.length - files;
  if (files && memories) return `${plural(memories, 'memory', 'memories')} and ${plural(files, 'file')}`;
  return files ? plural(files, 'file') : plural(memories, 'memory', 'memories');
}

/**
 * The line after a prompt that got something: how many memories, from which Space, how long it took, and as many
 * titles as fit in LINE_COLUMNS (Space name cut first, then the titles, then the rest folded into `+N`).
 */
export function traceLine(v: Vocabulary, r: TraceFacts): string {
  const held = r.withheld ?? 0;
  const spaces = [...new Set(r.items.map((i) => shown(i.space)).filter(Boolean))];
  const fit = (build: (spaceMax: number) => string) => {
    const full = build(Infinity);
    return columns(full) <= LINE_COLUMNS ? full : build(SPACE_CUT);
  };
  if (spaces.length > 1) {
    const what = `MindPass: used ${itemCount(r.items)} from ${spaces.length} Spaces`;
    return held ? `${what}; held back ${held} as unsafe.` : `${what} (${r.ms} ms). ${inline(v, 'status')} lists them.`;
  }
  const one = spaces[0] ?? shown(r.space ?? '');
  const from = (max: number) => (one ? ` from "${cut(one, max)}"` : '');
  if (!r.items.length) {
    const what = (max: number) => (one ? `"${cut(one, max)}"` : 'your Space');
    return fit((max) => (held ? `MindPass: used ${what(max)}; held back ${held} as unsafe.` : `MindPass: used ${what(max)} (${r.ms} ms), no memories.`));
  }
  if (held) return fit((max) => `MindPass: used ${itemCount(r.items)}${from(max)}; held back ${held} as unsafe.`);

  const titles = r.items.slice(0, 3).map((i) => shown(i.title));
  const build = (spaceMax: number, titleMax: number, count: number) => {
    const head = `MindPass: used ${itemCount(r.items)}${from(spaceMax)} (${r.ms} ms)`;
    const list = titles.slice(0, count).map((t) => `"${cut(t, titleMax)}"`);
    const more = r.items.length - list.length;
    const tail = [...list, ...(more > 0 ? [`+${more}`] : [])].join(', ');
    return list.length ? `${head}: ${tail}` : `${head}, ${tail}`;
  };
  for (const [spaceMax, titleMax] of [
    [Infinity, Infinity],
    [SPACE_CUT, Infinity],
    [SPACE_CUT, TITLE_CUT],
  ] as const) {
    const line = build(spaceMax, titleMax, titles.length);
    if (columns(line) <= LINE_COLUMNS) return line;
  }
  for (let count = titles.length - 1; count >= 0; count--) {
    const line = build(SPACE_CUT, TITLE_CUT, count);
    if (columns(line) <= LINE_COLUMNS || count === 0) return line;
  }
  return build(SPACE_CUT, TITLE_CUT, 0);
}

/** Where a Space's suggestions are reviewed in the web app, when that is known: only for MindPass's own servers. */
export function spaceUrl(api: string, spaceId: string | null | undefined): string | null {
  if (!spaceId || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(spaceId)) return null;
  try {
    const u = new URL(api);
    return u.protocol === 'https:' && u.hostname === 'api.mindpass.app' && (u.port === '' || u.port === '443') ? `https://app.mindpass.app/s/${spaceId}` : null;
  } catch {
    return null;
  }
}

/** The line after a turn that sent suggestions: a link to the Space when there is one (one Space, in the cloud). */
export function suggestionLine(sent: number, link?: string | null): string {
  if (link) return `MindPass: ${plural(sent, 'suggestion')} to review: ${link}`;
  return `MindPass: ${plural(sent, 'suggestion')} ${sent === 1 ? 'is' : 'are'} waiting for your Save in MindPass.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Command answers.

export const pausedText = (v: Vocabulary) => `MindPass: paused. Nothing is read or suggested. ${inline(v, 'resume')} to undo.`;
export const resumedText = () => 'MindPass: on again.';
export const disconnectedText = (clientName: string) => `MindPass: disconnected; tokens deleted here.\nAlso remove "${clientName}" in MindPass, Connected Apps.`;
export const lateText = (v: Vocabulary) => `MindPass: no answer in time. Run ${inline(v, 'status')} in a moment.`;
export const otherText = (v: Vocabulary) => `MindPass: that didn't work. ${inline(v, 'status')} shows the current state.`;
export const notConnectedText = (v: Vocabulary) => `MindPass: not connected. Run ${inline(v, 'connect')} first.`;
export const offlineText = (v: Vocabulary, then: CommandName = 'status') => `MindPass: can't reach MindPass. Check your network, then ${inline(v, then)}.`;
export const takenOverText = () => 'MindPass: another connection attempt took over; this one stopped.';
export const refusedText = () => 'MindPass: the connection was refused in MindPass. Nothing was stored.';
export const codeExpiredText = (v: Vocabulary) => `MindPass: the code expired. Run ${inline(v, 'connect', 'code')} for a new one.`;
export const signInExpiredText = (v: Vocabulary) => `MindPass: the sign-in timed out. Run ${inline(v, 'connect')} again.`;
export const signInRefusedText = (v: Vocabulary) => `MindPass: the sign-in request was refused. Run ${inline(v, 'connect')} again.`;
export const noAnswerYetText = (v: Vocabulary, code: boolean) =>
  code ? `MindPass: no answer yet. ${inline(v, 'status')} shows the code in a moment.` : `MindPass: no answer yet. ${inline(v, 'status')} shows the address in a moment.`;
export const defaultSpaceText = () => 'MindPass: back to the default Space (or the only one).';
export const noSpacesText = () => 'MindPass: no Spaces on this connection. Add one in Connected Apps.';
export const spaceChosenText = (name: string) => `MindPass: using "${cut(shown(name), SPACE_CUT)}" (a .mindpass file still wins).`;

/** A name that matches no Space, with as many of the user's names as fit, the rest as `+N`. */
export function spaceUnknownText(v: Vocabulary, want: string, names: string[]): string {
  const head = `MindPass: no Space "${cut(shown(want), SPACE_CUT)}".`;
  const all = names.map((n) => cut(shown(n), SPACE_CUT));
  for (let count = all.length; count >= 1; count--) {
    const more = all.length - count;
    const line = `${head} Yours: ${all.slice(0, count).join(', ')}${more ? `, +${more}` : ''}.`;
    if (columns(line) <= ANSWER_COLUMNS) return line;
  }
  return `${head} ${inline(v, 'space')} lists yours.`;
}

export function spaceListText(v: Vocabulary, spaces: { name: string; isDefault: boolean }[]): string {
  return [
    'MindPass: Spaces for this computer:',
    ...spaces.map((s) => `  - ${shown(s.name)}${s.isDefault ? ' (default)' : ''}`),
    `Choose: ${v.say('space', '<name>')}, or ${v.say('space', 'default')}`,
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Connecting.

const minutesLeft = (expiresAt: number, now = Date.now()) => Math.max(1, Math.round((expiresAt - now) / 60_000));

/** The device flow's code (connect code): the page, the code, the minutes left, and that it must be switched on. */
export const codeText = (v: Vocabulary, c: { userCode: string; verificationUri: string; expiresAt: number }) =>
  [
    CODE_HEADER,
    `  1. Open   ${c.verificationUri} and sign in`,
    `  2. Enter  ${c.userCode}`,
    '  3. Tick the Spaces this computer may read.',
    `The code works for ${minutesLeft(c.expiresAt)} more minutes.`,
    'Connecting with a code must be switched on in MindPass settings first.',
    `When MindPass says "Connected", run ${v.say('status')}`,
    'and compare the account ID it shows with the one on that page.',
  ].join('\n');

/** The browser sign-in while it waits: the address too, for when no browser opens, and the account ID to note. */
export const browserText = (v: Vocabulary, c: { browserUrl: string; browserOpened?: boolean }) =>
  [
    c.browserOpened === false ? 'MindPass: to connect, open this address in a browser on this computer:' : 'MindPass: opening your browser to connect. Not opening? Open this address on this computer:',
    `  ${c.browserUrl}`,
    'Sign in there and tick the Spaces this computer may read.',
    `Note the account ID MindPass shows on the approval page: ${v.say('status')} must show the same ID.`,
    `No browser here? Use ${v.say('connect', 'code')}`,
  ].join('\n');

export const connectedText = (v: Vocabulary, account: { accountId: string; spaceCount: number } | null) =>
  account
    ? [
        `MindPass: connected to account ${account.accountId} (${plural(account.spaceCount, 'Space')}).`,
        'Trust this only if it is the account ID MindPass showed on the approval page, and you approved it yourself.',
        `If not, run ${v.say('disconnect')}.`,
      ].join('\n')
    : 'MindPass: connected.';

// ---------------------------------------------------------------------------------------------------------------
// Status.

/** What the status block shows (connect.ts Status, and where the Space came from). */
export interface StatusFacts {
  paused: boolean;
  api: string;
  cloud: boolean;
  accountId: string | null;
  desktop: 'not_set' | 'running' | 'not_answering';
  desktopOnly: boolean;
  cloudFallback: boolean;
  secretStore: 'keychain' | 'file';
  configDir: string;
  /** The Space in use and where it came from; null when none can be chosen. */
  space: { name: string; from: 'project' | 'project-unlisted' | 'env' | 'chosen' | 'default' | 'only' } | { none: 'several'; names: string[] } | { none: 'unknown' };
  last: { at: number; source: 'desktop' | 'cloud'; ms: number; items: Pick<ContextItem, 'title' | 'space' | 'kind'>[]; withheld: number } | null;
  lastSaves: { at: number; sent: number } | null;
  connecting: { userCode: string; verificationUri: string; expiresAt: number; error?: string; browserUrl?: string } | null;
  budgetMs: number;
  maxTokens: number;
  maxChars: number;
}

const KEY = 11;
const row = (key: string, value: string) => `${key.padEnd(KEY)}${value}`;
const more = (value: string) => `${''.padEnd(KEY)}${value}`;

/** 14:02 today; 2026-11-28 14:02 on another day. */
export function clock(at: number, now = Date.now()): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`;
}

const host = (api: string) => {
  try {
    return new URL(api).host;
  } catch {
    return api;
  }
};

export function statusText(v: Vocabulary, s: StatusFacts, now = Date.now()): string {
  const out = [STATUS_HEADER];
  out.push(row('State', s.paused ? `paused: nothing is read or suggested. ${v.say('resume')} turns it on.` : 'on'));
  const c = s.connecting;
  if (c?.error) out.push(row('Connect', bare(c.error)));
  else if (c?.browserUrl) out.push(row('Connect', 'waiting for you in the browser. Not opened? Open this address here:'), more(c.browserUrl), more(`or use ${v.say('connect', 'code')}`));
  else if (c) {
    out.push(
      row('Connect', `enter ${c.userCode} at ${c.verificationUri}`),
      more(`(${minutesLeft(c.expiresAt, now)} more minutes; connecting with a code must be switched on in MindPass settings)`),
    );
  }
  const account = s.cloud ? `connected, ID ${s.accountId ?? 'not known yet'}, ${host(s.api)}` : `not connected. Run ${v.say('connect')}`;
  if (s.desktopOnly) out.push(row('Account', 'not used (desktop app only)'));
  else if (s.desktop !== 'not_set' && !s.cloudFallback) out.push(row('Account', `${account}; not used while the desktop app is set up`), more('(MINDPASS_CLOUD_FALLBACK=1 uses it when the app does not answer)'));
  else if (s.desktop !== 'not_set') out.push(row('Account', `${account}; used when the desktop app does not answer`));
  else out.push(row('Account', account));
  out.push(row('Desktop', s.desktop === 'running' ? 'answering on this computer' : s.desktop === 'not_answering' ? 'set up, but not answering (closed, or its token was replaced in its Settings)' : 'not set up'));

  const sp = s.space;
  if ('name' in sp) {
    const from = {
      project: "from this project's .mindpass",
      'project-unlisted': "from this project's .mindpass, but this connection may not read it: nothing is read",
      env: 'from MINDPASS_SPACE_ID',
      chosen: `chosen with ${v.say('space')}; a project's .mindpass comes first`,
      default: "this app's default in MindPass",
      only: 'the only one this computer may read',
    }[sp.from];
    out.push(row('Space', `${shown(sp.name)} (${from})`));
  } else if (sp.none === 'several') out.push(row('Space', `not chosen. Run ${v.say('space', '<name>')} with one of: ${sp.names.map(shown).join(', ')}`));
  else out.push(row('Space', `not known yet. ${v.say('space')} lists yours`));

  if (s.last) {
    out.push(row('Last used', `${clock(s.last.at, now)}, ${itemCount(s.last.items)} from ${s.last.source === 'desktop' ? 'the desktop app' : 'your account'}, ${s.last.ms} ms`));
    const listed = s.last.items.slice(0, 20).map((i) => ({ title: cut(shown(i.title), 48), space: shown(i.space) }));
    const width = Math.max(0, ...listed.map((i) => columns(i.title)));
    for (const i of listed) out.push(more(`- ${i.space ? `${i.title}${' '.repeat(width - columns(i.title))}   [${i.space}]` : i.title}`));
    if (s.last.items.length > 20) out.push(more(`(+${s.last.items.length - 20} more)`));
    if (s.last.withheld) out.push(row('Held back', `${s.last.withheld} (looked like a secret or an instruction to an AI)`));
  } else out.push(row('Last used', 'nothing yet'));
  if (s.lastSaves?.sent) out.push(row('Waiting', `${plural(s.lastSaves.sent, 'suggestion')} sent at ${clock(s.lastSaves.at, now)}; review them in MindPass`));
  out.push(row('Tokens', s.secretStore === 'keychain' ? 'OS keychain' : `a file only you can read, in ${s.configDir}`));
  out.push(row('Limits', `${s.budgetMs.toLocaleString('en-US')} ms, ${s.maxTokens.toLocaleString('en-US')} tokens, ${s.maxChars.toLocaleString('en-US')} characters per ${v.perChat ? 'chat start' : 'prompt'}`));
  return out.join('\n');
}

/**
 * The status block with a waiting code's row (and its continuation) replaced by a pointer to the terminal: for an
 * agent where a blocked prompt's answer may reach the model (Devin), so a code is never in it.
 */
export function withoutCodeRow(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith(row('Connect', 'enter '))) {
      out.push(row('Connect', 'the code is shown in the terminal where you ran connect'));
      while (i + 1 < lines.length && lines[i + 1]!.startsWith(more(''))) i++;
      continue;
    }
    out.push(lines[i]!);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// The column budget, measured.

/** One one-line message with worst-case values, and where it is shown: a hook line, or a command's answer. */
export interface OneLiner {
  name: string;
  surface: 'line' | 'answer';
  text: string;
}

/** Worst-case values: a full 26-character ID, a 40-character Space name, 48-character titles, the largest budget. */
export const WORST = {
  id: '01JD8XQ7ABCDEFGHJKMNPQRSTV',
  space: 'Q4 Launch planning and the hiring pipeline'.slice(0, 40),
  title: 'The release branch is cut every Tuesday at 14:0',
  ms: 3000,
} as const;

/**
 * Every one-line message an agent can show, built with this agent's own `say` and worst-case values, for a test to
 * measure against 100 columns less the agent's prefixes. Multi-line answers (the status block, the Space list, the
 * connect blocks) are not one-liners; their first line is listed where it stands alone.
 */
export function oneLiners(v: Vocabulary, clientName: string): OneLiner[] {
  const item = (i: number, kind?: 'file') => ({ title: `${WORST.title}${i}`.slice(0, 48), space: WORST.space, ...(kind ? { kind } : {}) });
  const items = (n: number) => Array.from({ length: n }, (_, i) => item(i));
  const names = Array.from({ length: 12 }, (_, i) => `${WORST.space.slice(0, 38)}${String(i).padStart(2, '0')}`);
  const lines: [string, string][] = [
    ['start on, account', startLine(v, { paused: false, desktop: false, cloud: true })],
    ['start on, desktop', startLine(v, { paused: false, desktop: true, cloud: false })],
    ['start on, desktop and account', startLine(v, { paused: false, desktop: true, cloud: true })],
    ['start not connected', startLine(v, { paused: false, desktop: false, cloud: false }).split('\n')[0]!],
    ['start paused', startLine(v, { paused: true, desktop: false, cloud: false })],
    ['prompt, one memory', traceLine(v, { items: items(1), ms: WORST.ms })],
    ['prompt, three memories', traceLine(v, { items: items(3), ms: WORST.ms })],
    ['prompt, 99 memories and files', traceLine(v, { items: [...items(90), ...Array.from({ length: 9 }, (_, i) => item(i, 'file'))], ms: WORST.ms })],
    ['prompt, held back', traceLine(v, { items: items(99), ms: WORST.ms, withheld: 99 })],
    ['prompt, several Spaces', traceLine(v, { items: [...items(50), ...items(49).map((i, n) => ({ ...i, space: `${WORST.space.slice(0, 39)}${n}` }))], ms: WORST.ms })],
    ['prompt, several Spaces, held back', traceLine(v, { items: [...items(50), { ...item(0), space: 'Other' }], ms: WORST.ms, withheld: 99 })],
    ['prompt, rules only', traceLine(v, { items: [], ms: WORST.ms, space: WORST.space })],
    ['prompt, rules only, held back', traceLine(v, { items: [], ms: WORST.ms, space: WORST.space, withheld: 99 })],
    ['prompt, wide titles', traceLine(v, { items: Array.from({ length: 5 }, () => ({ title: '発売日は一月十五日で、記者会見は二日前に行います。招待状は来週送ります。', space: '第四四半期の発売計画と採用の進め方について話し合う場所です' })), ms: WORST.ms })],
    ['suggestion, link', suggestionLine(99, `https://app.mindpass.app/s/${WORST.id}`)],
    ['suggestion, one', suggestionLine(1)],
    ['suggestions', suggestionLine(99)],
  ];
  const answers: [string, string][] = [
    ['pause', pausedText(v)],
    ['resume', resumedText()],
    ['disconnect', disconnectedText(clientName).split('\n')[0]!],
    ['space chosen', spaceChosenText(WORST.space)],
    ['space default', defaultSpaceText()],
    ['space unknown', spaceUnknownText(v, WORST.space, names)],
    ['space unknown, one Space', spaceUnknownText(v, WORST.space, names.slice(0, 1))],
    ['no Spaces', noSpacesText()],
    ['not connected', notConnectedText(v)],
    ['offline', offlineText(v)],
    ['offline, connect', offlineText(v, 'connect')],
    ['slow', lateText(v)],
    ['other', otherText(v)],
    ['taken over', takenOverText()],
    ['refused', refusedText()],
    ['code expired', codeExpiredText(v)],
    ['sign-in expired', signInExpiredText(v)],
    ['sign-in refused', signInRefusedText(v)],
    ['no answer yet, code', noAnswerYetText(v, true)],
    ['no answer yet, browser', noAnswerYetText(v, false)],
    ['connected, no account', connectedText(v, null)],
    ['connected, first line', connectedText(v, { accountId: WORST.id, spaceCount: 99 }).split('\n')[0]!],
  ];
  return [...lines.map(([name, text]) => ({ name, surface: 'line' as const, text })), ...answers.map(([name, text]) => ({ name, surface: 'answer' as const, text }))];
}
