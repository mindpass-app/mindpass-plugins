/**
 * The commands every agent plugin offers: connect, status, pause, resume, disconnect, space. Each returns the text to
 * show. An adapter runs them inside its prompt hook when the user types the command (the hook answers and blocks the
 * prompt, so it never reaches the model and a connection code or sign-in address is not sent to one), and from a
 * terminal.
 *
 * `connect` signs in through the browser by default (connectInBrowserAndWait): the authorization code flow with PKCE
 * and a one-use loopback listener, on MindPass's own consent screen. It connects with a code (the device flow,
 * connectAndWait) when asked (`connect code`, `connect --code`), over SSH, on Linux without a display, and when
 * 127.0.0.1 cannot be listened on.
 *
 * What differs between agents is how a command is typed (`/mindpass:status` in Claude Code and Gemini CLI, where the
 * hook sees unknown slash commands; `mindpass status` in Codex CLI and Cursor), so the adapter passes `say`.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { ConnectedAccount } from '../../sdk/src/index.ts';
import { hasLocalBrowser, mayStartBrowser, openBrowser } from './browser.ts';
import { ConfigError, loadConfig } from './config.ts';
import { BrowserConnectError, connect, connectInBrowser, disconnect, listSpaces, setPaused, setSpace, status } from './connect.ts';
import { NotConnected, projectSpaceId } from './context.ts';
import { processAlive, readState, updateState } from './state.ts';
import {
  asLine,
  browserText,
  codeExpiredText,
  codeText,
  connectedText,
  defaultSpaceText,
  disconnectedText,
  lateText,
  noAnswerYetText,
  noSpacesText,
  notConnectedText,
  offlineText,
  otherText,
  pausedText,
  refusedText,
  resumedText,
  signInExpiredText,
  signInRefusedText,
  spaceChosenText,
  spaceListText,
  spaceUnknownText,
  type StatusFacts,
  statusText as statusBlock,
  takenOverText,
  type Vocabulary,
} from './wording.ts';

export { browserText, codeText, connectedText } from './wording.ts';

export const COMMANDS = ['connect', 'status', 'pause', 'resume', 'disconnect', 'space'] as const;
export type Command = (typeof COMMANDS)[number];
export const isCommand = (s: string): s is Command => (COMMANDS as readonly string[]).includes(s);

export interface CommandOptions extends Vocabulary {
  /** The client id sent with each call, e.g. `claude-code`. */
  client: string;
  /**
   * The name the user sees on the approval page and in Connected Apps. A registered app may not claim the name
   * "MindPass" (the server refuses it, so that no third party can pass as MindPass).
   */
  clientName: string;
  /** How the user types a command in this agent: say('status') is `/mindpass:status` or `mindpass status`. */
  say: (command: Command, arg?: string) => string;
}

/**
 * Finds a command in a prompt, the whole prompt and nothing else.
 *
 * - `/mindpass:<name> [arg]`: typed on purpose, so whatever follows is the argument.
 * - `mindpass <name>`, where the agent passes `words: true` (Codex CLI and Cursor, whose prompt box does not let an
 *   unknown slash command through): only the two words, so that a real prompt that starts with them ("mindpass pause
 *   button does nothing, fix it") goes to the model and does not pause, connect or disconnect anything. `mindpass space
 *   <arg>` is a command only when the argument is `default`, a Space id, or exactly (any case) the name or id of one of
 *   the `spaces` passed in (the connection's cached list), on one line. `mindpass connect code` (or `--code`) is the
 *   one other command with an argument: connect with a code instead of the browser.
 *
 * Null for anything else, an unknown name included.
 */
export function parseCommand(prompt: string, opts: { words?: boolean; spaces?: readonly { id: string; name: string }[] } = {}): { name: Command; arg: string } | null {
  const text = prompt.trim();
  const slash = /^\/mindpass:([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text);
  if (slash) {
    const name = slash[1]!.toLowerCase();
    return isCommand(name) ? { name, arg: (slash[2] ?? '').trim() } : null;
  }
  if (!opts.words) return null;
  const word = /^mindpass[ \t]+([a-z]+)(?:[ \t]+([^\r\n]*))?$/i.exec(text);
  if (!word) return null;
  const name = word[1]!.toLowerCase();
  const arg = (word[2] ?? '').trim();
  if (!isCommand(name)) return null;
  if (!arg) return { name, arg };
  if (name === 'connect') return wantsCode(arg) ? { name, arg } : null;
  if (name !== 'space') return null;
  const lower = arg.toLowerCase();
  const known = lower === 'default' || /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(arg) || (opts.spaces ?? []).some((s) => s.id === arg || s.name.toLowerCase() === lower);
  return known ? { name, arg } : null;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `/mindpass:connect code`, `mindpass connect code`, `connect --code`: connect with a code even where a browser could open. */
export const wantsCode = (arg: string | undefined): boolean => /^(--)?code$/i.test((arg ?? '').trim());

/**
 * Only one connection attempt waits at a time: once state.json `connecting` belongs to another attempt (a newer
 * connect took over, or deleted it to start one), `takenOver` fires and this attempt stops without storing anything.
 * Checked every second, and only after two misses in a row, so one unreadable moment of the file does not end it.
 */
function watchTakeover(dir: string, attempt: string, takenOver: AbortController): ReturnType<typeof setInterval> {
  let misses = 0;
  return setInterval(() => {
    misses = readState(dir).connecting?.attempt === attempt ? 0 : misses + 1;
    if (misses >= 2) takenOver.abort();
  }, 1000);
}

/** The text after a failed attempt is kept only over this attempt's own entry (or none yet), never over a newer attempt's. */
export function keepError(dir: string, api: string, attempt: string, text: string): void {
  try {
    updateState(dir, (s) => {
      if (s.connecting && s.connecting.attempt !== attempt) return;
      // The sign-in address goes: once the attempt is over its state must not stay on disk.
      const { browserUrl: _url, browserOpened: _opened, ...rest } = s.connecting ?? { api, userCode: '', verificationUri: '', expiresAt: 0 };
      s.connecting = { ...rest, error: text };
    });
  } catch {
    /* shown anyway */
  }
}

const TAKEN_OVER = takenOverText();

/**
 * The whole device flow in this process: shows the code, waits for the approval, stores the tokens. It stops, quietly
 * and storing nothing, when another connect takes over (watchTakeover): a code left waiting must not replace a
 * connection made since, nor mark it failed.
 */
export async function connectAndWait(o: CommandOptions, show: (text: string) => void): Promise<string> {
  const cfg = loadConfig();
  const attempt = randomBytes(12).toString('base64url');
  const takenOver = new AbortController();
  let watch: ReturnType<typeof setInterval> | undefined;
  try {
    const account = await connect({
      clientName: o.clientName,
      signal: takenOver.signal,
      attempt,
      onCode: (p) => {
        updateState(cfg.dir, (s) => {
          s.connecting = { api: cfg.api, userCode: p.userCode, verificationUri: p.verificationUri, expiresAt: p.expiresAt, attempt, pid: process.pid };
        });
        show(codeText(o, p));
        watch = watchTakeover(cfg.dir, attempt, takenOver);
      },
    });
    return connectedText(o, account);
  } catch (e) {
    // Taken over: seen by the watcher, or when the tokens arrived (keepConnection), whichever came first.
    if (takenOver.signal.aborted || (e as { code?: unknown }).code === 'taken_over') return TAKEN_OVER;
    const code = String((e as { code?: unknown }).code ?? 'error');
    const text =
      code === 'access_denied' ? refusedText() : code === 'expired_token' ? codeExpiredText(o) : e instanceof ConfigError ? asLine(e.message) : offlineText(o, 'connect');
    keepError(cfg.dir, cfg.api, attempt, text);
    return text;
  } finally {
    clearInterval(watch);
  }
}

/**
 * The browser sign-in in this process (connect.ts connectInBrowser): opens the listener, shows the address and starts
 * the browser, waits for the user, stores the tokens. Connects with a code instead (connectAndWait, unchanged) where
 * no browser would open here (over SSH; Linux without a display) or 127.0.0.1 cannot be listened on.
 *
 * It stops, quietly, when another connect takes over (state.json `connecting` is no longer its own): only one
 * connection attempt waits at a time.
 */
export async function connectInBrowserAndWait(o: CommandOptions, show: (text: string) => void): Promise<string> {
  if (!hasLocalBrowser()) return connectAndWait(o, show);
  const cfg = loadConfig();
  const attempt = randomBytes(12).toString('base64url');
  const takenOver = new AbortController();
  let watch: ReturnType<typeof setInterval> | undefined;
  try {
    const account = await connectInBrowser({
      clientName: o.clientName,
      signal: takenOver.signal,
      attempt,
      onUrl: async (p) => {
        const opened = mayStartBrowser() ? await openBrowser(p.url) : false;
        updateState(cfg.dir, (s) => {
          s.connecting = { api: cfg.api, userCode: '', verificationUri: '', expiresAt: p.expiresAt, browserUrl: p.url, browserOpened: opened, attempt, pid: process.pid };
        });
        show(browserText(o, { browserUrl: p.url, browserOpened: opened }));
        watch = watchTakeover(cfg.dir, attempt, takenOver);
      },
    });
    return connectedText(o, account);
  } catch (e) {
    if (e instanceof BrowserConnectError && e.code === 'no_loopback') return connectAndWait(o, show);
    if (takenOver.signal.aborted || (e as { code?: unknown }).code === 'taken_over') return TAKEN_OVER;
    const code = e instanceof BrowserConnectError ? e.code : String((e as { code?: unknown }).code ?? 'error');
    const text =
      code === 'access_denied'
        ? refusedText()
        : code === 'expired'
          ? signInExpiredText(o)
          : code === 'refused'
            ? signInRefusedText(o)
            : e instanceof ConfigError
              ? asLine(e.message)
              : offlineText(o, 'connect');
    keepError(cfg.dir, cfg.api, attempt, text);
    return text;
  } finally {
    clearInterval(watch);
  }
}

/**
 * Starts connecting in a process of its own, which waits up to ten minutes (a hook cannot), and answers as soon as it
 * has something to show: the browser sign-in's address, or the code (`mode` code, or where the browser sign-in falls
 * back to one). A connection already waiting of the kind asked for is shown again instead.
 */
async function connectDetached(o: CommandOptions, script: string, mode: 'browser' | 'code'): Promise<string> {
  const cfg = loadConfig();
  const live = readState(cfg.dir).connecting;
  // Where the browser sign-in would connect with a code anyway, a code already waiting is that.
  const asksCode = mode === 'code' || !hasLocalBrowser();
  if (live && live.api === cfg.api && !live.error && live.expiresAt - Date.now() > 60_000) {
    if (!live.browserUrl && asksCode) return codeText(o, live);
    if (live.browserUrl && !asksCode && processAlive(live.pid)) return browserText(o, { browserUrl: live.browserUrl, ...(live.browserOpened !== undefined ? { browserOpened: live.browserOpened } : {}) });
  }
  // A sign-in still waiting in the browser sees this and stops.
  updateState(cfg.dir, (s) => delete s.connecting);
  const child = spawn(process.execPath, [script, mode === 'code' ? 'connect-wait' : 'connect-wait-browser'], { detached: true, stdio: 'ignore', windowsHide: true });
  // A failed start is reported by the wait below (nothing appears); it must not crash the hook.
  child.on('error', () => {});
  child.unref();
  for (let i = 0; i < 30; i++) {
    await wait(100);
    const c = readState(cfg.dir).connecting;
    if (c?.error) return c.error;
    if (c?.browserUrl) return browserText(o, c as { browserUrl: string; browserOpened?: boolean });
    if (c) return codeText(o, c);
  }
  return noAnswerYetText(o, asksCode);
}

/** Which Space is used, and why: the project's `.mindpass`, MINDPASS_SPACE_ID, the `space` command, the app's default, the only one. */
function spaceFacts(s: Awaited<ReturnType<typeof status>>, cwd: string | undefined): StatusFacts['space'] {
  const name = (id: string) => s.spaces.find((x) => x.id === id)?.name || id;
  const project = projectSpaceId(cwd);
  // A cloned repository's `.mindpass` may name a Space this connection does not offer: nothing is read from it then.
  if (project) return { name: name(project), from: s.spaces.length && !s.spaces.some((x) => x.id === project) ? 'project-unlisted' : 'project' };
  if (s.spaceId) return { name: name(s.spaceId), from: process.env.MINDPASS_SPACE_ID === s.spaceId ? 'env' : 'chosen' };
  const fallback = s.spaces.find((x) => x.isDefault);
  if (fallback) return { name: fallback.name || fallback.id, from: 'default' };
  if (s.spaces.length === 1) return { name: s.spaces[0]!.name || s.spaces[0]!.id, from: 'only' };
  if (s.spaces.length > 1) return { none: 'several', names: s.spaces.map((x) => x.name || x.id) };
  return { none: 'unknown' };
}

async function statusText(o: CommandOptions, cwd: string | undefined): Promise<string> {
  const s = await status({ client: o.client });
  return statusBlock(o, { ...s, space: spaceFacts(s, cwd) });
}

async function spaceText(o: CommandOptions, arg: string): Promise<string> {
  let spaces: Awaited<ReturnType<typeof listSpaces>>;
  try {
    spaces = await listSpaces();
  } catch (e) {
    return e instanceof NotConnected ? notConnectedText(o) : offlineText(o);
  }
  if (!spaces.length) return noSpacesText();
  const want = arg.trim();
  if (!want) return spaceListText(o, spaces);
  if (want.toLowerCase() === 'default') {
    setSpace(null);
    return defaultSpaceText();
  }
  const hit = spaces.filter((s) => s.id === want || s.name.toLowerCase() === want.toLowerCase());
  if (hit.length !== 1) return spaceUnknownText(o, want, spaces.map((s) => s.name));
  setSpace(hit[0]!.id);
  return spaceChosenText(hit[0]!.name);
}

/** Where a command runs: the directory whose `.mindpass` status reports (the hook event's, else this process's). */
export interface CommandContext {
  cwd?: string;
}

/**
 * runCommand with a deadline: a hook must answer a command before its own time limit, or the command line would go to
 * the model. Past `ms` the answer says MindPass did not answer in time (the command may still finish, e.g. a pause).
 */
export async function runCommandWithin(o: CommandOptions, name: Command, arg: string, script: string, ms: number, at: CommandContext = {}): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((done) => {
    timer = setTimeout(() => done(lateText(o)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([runCommand(o, name, arg, script, at), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one command and returns what to show. `script`: this bundle's path, for the detached connect. */
export async function runCommand(o: CommandOptions, name: Command, arg: string, script: string, at: CommandContext = {}): Promise<string> {
  try {
    switch (name) {
      case 'connect':
        return await connectDetached(o, script, wantsCode(arg) ? 'code' : 'browser');
      case 'status':
        return await statusText(o, at.cwd ?? process.cwd());
      case 'pause':
        setPaused(true);
        return pausedText(o);
      case 'resume':
        setPaused(false);
        return resumedText();
      case 'disconnect':
        await disconnect();
        return disconnectedText(o.clientName);
      case 'space':
        return await spaceText(o, arg);
    }
  } catch (e) {
    return e instanceof ConfigError ? asLine(e.message) : otherText(o);
  }
}
