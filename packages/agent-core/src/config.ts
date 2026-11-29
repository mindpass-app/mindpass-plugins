/**
 * Where the agent-side piece talks to, and its limits. Values come from the environment, then
 * from `config.json` in the configuration directory, then from the production defaults.
 *
 * Nothing here is a secret: tokens live in the secret store (secrets.ts).
 */
import { chmodSync, closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

/** Production hosts (the same values as HOSTS.api and OAUTH_RESOURCES.mcp in @mindpass/shared-types; a test pins them). */
export const PRODUCTION = { api: 'https://api.mindpass.app', mcp: 'https://mcp.mindpass.app/' } as const;

export const DEFAULTS = {
  /** The whole pre-query step, in milliseconds. */
  budgetMs: 800,
  /** What the server may put in a context (`max_tokens` of mindpass_get_context). */
  maxTokens: 800,
  /** The longest text handed to the agent, in characters, wrapper included. */
  maxChars: 6000,
  /** The share of the budget the desktop app gets before the cloud is tried. */
  desktopShare: 0.5,
  /** The budget of one proposeSaves call. */
  saveBudgetMs: 1500,
  /**
   * The same at the end of a session. Claude Code gives a session-end hook about 1.5 s in all,
   * and a plugin's own `timeout` does not raise that; starting Node and reading the transcript
   * come out of it too, so the sweep gets about a second.
   */
  sessionEndSaveBudgetMs: 1000,
  /** Candidates sent by one proposeSaves call. */
  maxSavesPerCall: 5,
} as const;

/** Hard bounds: a configured value outside them is clamped. */
export const LIMITS = {
  // The upper bound stays well under a hook's own time limit (the plugin derives its limit from it).
  budgetMs: [50, 3000],
  maxTokens: [100, 2000],
  // Claude Code replaces hook context longer than 10,000 characters with a file path and a preview.
  // The lower bound leaves room for the wrapper (about 520 characters) and at least one short item.
  maxChars: [800, 9000],
} as const;

export interface AgentConfig {
  /** The configuration directory (0700). */
  dir: string;
  /** The OAuth issuer and REST host. */
  api: string;
  /** The MCP endpoint (the OAuth resource). */
  mcp: string;
  /** The desktop app's loopback MCP endpoint, when the user set one. Always on 127.0.0.1. */
  desktopUrl: string | null;
  /** True: never talk to the cloud, whatever else is set. */
  desktopOnly: boolean;
  /**
   * With a desktop address set, the cloud is not used unless this is true: a prompt written for a
   * Private Space must not reach the cloud because the desktop app happened to be closed.
   */
  cloudFallback: boolean;
  /** The OAuth client registered for this installation at `api`. */
  clientId: string | null;
  /** A Space chosen by the user for every project without a `.mindpass` file. */
  spaceId: string | null;
  budgetMs: number;
  maxTokens: number;
  maxChars: number;
  /** `file`: keep tokens in the 0600 file even where an OS keychain exists. */
  secretStore: 'auto' | 'file';
}

/** Whether this installation may talk to the cloud at all. */
export const usesCloud = (cfg: Pick<AgentConfig, 'desktopOnly' | 'desktopUrl' | 'cloudFallback'>): boolean => !cfg.desktopOnly && (cfg.desktopUrl === null || cfg.cloudFallback);

/** What `config.json` may hold. */
export interface StoredConfig {
  api?: string;
  mcp?: string;
  desktopUrl?: string;
  desktopOnly?: boolean;
  cloudFallback?: boolean;
  /** OAuth client ids, by issuer. */
  clients?: Record<string, string>;
  spaceId?: string;
  budgetMs?: number;
  maxTokens?: number;
  maxChars?: number;
}

export class ConfigError extends Error {}

/** Hosts that mean "this computer" for the API of a local development Worker. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A base URL that tokens and prompts may be sent to: https, or http on this machine only. Anything
 * else (a typo that points at a plain-http host, a file URL, credentials in the URL) is refused.
 *
 * `desktop`: the desktop app's address. The app listens on 127.0.0.1 and nowhere else, so that is
 * the only host accepted. `localhost` is rewritten to it: a resolver may answer `localhost` with
 * ::1 first, and a process listening there would be handed the desktop token.
 */
export function safeUrl(value: string, what: string, desktop = false): string {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new ConfigError(`${what} is not a URL`);
  }
  if (u.username || u.password) throw new ConfigError(`${what} must not carry credentials`);
  if (desktop) {
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
    if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') throw new ConfigError(`${what} must be http on this computer, at 127.0.0.1`);
    return u.toString();
  }
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)))) throw new ConfigError(`${what} must be https (http is accepted for this computer only)`);
  return u.toString();
}

const clamp = (v: unknown, [min, max]: readonly [number, number], fallback: number): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** What turns a MINDPASS_* switch on, and off, in any case and with spaces around it. */
const TRUTHY = new Set(['1', 'true', 'yes', 'on']);
const FALSY = new Set(['0', 'false', 'no', 'off']);

/**
 * A switch from the environment: true for 1/true/yes/on, false for 0/false/no/off (any case),
 * undefined when it is not set or empty (the stored setting applies). Any other value (`y`,
 * `ture`, `enabled`) gives `unrecognised`, which the caller sets to the restrictive choice: a
 * mistyped switch never sends to the cloud what the user meant to keep off it.
 */
export const flag = (v: string | undefined, unrecognised: boolean): boolean | undefined => {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (s === '') return undefined;
  if (TRUTHY.has(s)) return true;
  if (FALSY.has(s)) return false;
  return unrecognised;
};

/** The same for a switch in config.json: a boolean as it is, a string as flag reads it, any other value `unrecognised`. */
const storedFlag = (v: unknown, unrecognised: boolean): boolean | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return flag(v, unrecognised);
  return unrecognised;
};

/** The user's home directory from the user database, not from $HOME (which a project's settings can set). */
function realHome(): string {
  try {
    const home = userInfo().homedir;
    if (home) return home;
  } catch {
    /* no entry for this user */
  }
  return homedir();
}

/**
 * The configuration directory: MINDPASS_CONFIG_DIR, else the platform's per-user configuration
 * folder: $XDG_CONFIG_HOME (an absolute path only), else `.config` in the user's home directory
 * as the user database has it; on Windows %APPDATA%, else `AppData\Roaming` there. $HOME is not
 * read. (The Claude Code plugin does not follow these variables when a project's own settings
 * set them.)
 */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = baseConfigDir(env);
  return profile ? join(base, 'profiles', profile) : base;
}

function baseConfigDir(env: NodeJS.ProcessEnv): string {
  if (env.MINDPASS_CONFIG_DIR) return env.MINDPASS_CONFIG_DIR;
  const usable = (v: string | undefined) => (v && isAbsolute(v) ? v : null);
  if (process.platform === 'win32') return join(usable(env.APPDATA) ?? join(realHome(), 'AppData', 'Roaming'), 'mindpass-agent');
  return join(usable(env.XDG_CONFIG_HOME) ?? join(realHome(), '.config'), 'mindpass-agent');
}

let profile: string | null = null;

/**
 * Gives this process a connection of its own: a plugin for another agent (Codex CLI, Gemini CLI, Cursor) is its own app
 * in MindPass, with its own registration, Spaces, tokens and state, so the user chooses what each agent may read. Its
 * files go to `profiles/<name>` in the configuration directory and its keychain entries are named `<name>/...`. Without
 * a profile (the Claude Code plugin and mindpass-agent) everything stays where it always was.
 */
export function useProfile(name: string | null): void {
  if (name !== null && !/^[a-z][a-z0-9-]{1,30}$/.test(name)) throw new Error(`not a profile name: ${name}`);
  profile = name;
}

export const currentProfile = (): string | null => profile;

/** Reads a JSON file; null when it is missing or not JSON. */
export function readJsonFile<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

const posix = process.platform !== 'win32';

/**
 * Makes `dir` a directory only its owner can open (0700), and fails closed: if it belongs to
 * another user, or cannot be made private, nothing is written into it. On Windows the modes mean
 * nothing; the directory is protected by the user profile's own access rules.
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!posix) return;
  const before = statSync(dir);
  if (!before.isDirectory()) throw new ConfigError(`${dir} is not a directory`);
  if (typeof process.getuid === 'function' && before.uid !== process.getuid()) throw new ConfigError(`${dir} belongs to another user`);
  // An existing directory keeps its old mode through mkdir; tighten it.
  if ((before.mode & 0o777) !== 0o700) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      throw new ConfigError(`${dir} could not be made private`);
    }
    if ((statSync(dir).mode & 0o077) !== 0) throw new ConfigError(`${dir} could not be made private`);
  }
}

/**
 * Writes a file only its owner can read (0600) in a private directory (ensurePrivateDir), through
 * a temporary file and a rename, so a reader never sees half of it.
 */
export function writePrivateFile(path: string, text: string): void {
  const dir = dirname(path);
  ensurePrivateDir(dir);
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to remove */
    }
    throw e;
  }
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const LOCK_TRIES = 80;
const LOCK_WAIT_MS = 5;
const LOCK_STALE_MS = 2000;
/** A lock whose time is further ahead than this is stale too (a clock set back, or a planted file). */
const LOCK_FUTURE_MS = 1000;

const isStale = (mtimeMs: number): boolean => {
  const age = Date.now() - mtimeMs;
  return age > LOCK_STALE_MS || age < -LOCK_FUTURE_MS;
};

/** The lock is ours (its inode, to check on release); someone else holds it; try again at once; or locking cannot work here. */
type Attempt = { ino: number } | 'busy' | 'again' | 'unavailable';

function tryLock(lock: string): Attempt {
  try {
    closeSync(openSync(lock, 'wx', 0o600));
    return { ino: statSync(lock).ino };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return 'unavailable';
  }
  try {
    if (!isStale(statSync(lock).mtimeMs)) return 'busy';
    // A stale lock is taken over by moving it aside under a name of this process's own: a rename
    // of one file succeeds once, so two processes that both found it stale cannot both remove it
    // (the second would otherwise remove the fresh lock a third had just taken).
    const aside = `${lock}.${randomBytes(6).toString('hex')}.stale`;
    renameSync(lock, aside);
    // What was moved aside may be a fresh lock taken between the look and the rename: put it back
    // (a link fails if a newer lock is already there).
    if (!isStale(statSync(aside).mtimeMs)) {
      try {
        linkSync(aside, lock);
      } catch {
        /* a newer lock took its place */
      }
      unlinkSync(aside);
      return 'busy';
    }
    unlinkSync(aside);
    return 'again';
  } catch {
    // Released or taken over meanwhile.
    return 'again';
  }
}

function release(lock: string, ino: number): void {
  try {
    // Only our own lock: one taken over as stale and taken again belongs to someone else now.
    if (statSync(lock).ino === ino) unlinkSync(lock);
  } catch {
    /* taken over as stale */
  }
}

function changeFile<T extends object>(path: string, change: (value: T) => void): T {
  const read = readJsonFile<T>(path);
  const value = (read && typeof read === 'object' ? read : {}) as T;
  change(value);
  writePrivateFile(path, `${JSON.stringify(value)}\n`);
  return value;
}

/**
 * Reads a JSON file, changes it and writes it back while holding `<path>.lock`, so two processes
 * changing the same file (two hooks of two sessions, a hook and a command) do not lose each
 * other's change. A lock left by a process that died (older than two seconds, or dated in the
 * future) is taken over. If the lock cannot be had within about 400 ms the change is made without
 * it: a hook must not hang on a file.
 *
 * This one waits by blocking the thread (short waits, for callers that are synchronous); a caller
 * in an async path uses updateJsonFileAsync, whose waits let timers and requests go on.
 */
export function updateJsonFile<T extends object>(path: string, change: (value: T) => void): T {
  ensurePrivateDir(dirname(path));
  const lock = `${path}.lock`;
  let held: { ino: number } | null = null;
  for (let i = 0; i < LOCK_TRIES && !held; i++) {
    const a = tryLock(lock);
    if (a === 'unavailable') break;
    if (typeof a === 'object') held = a;
    else if (a === 'busy') Atomics.wait(sleepCell, 0, 0, LOCK_WAIT_MS);
  }
  try {
    return changeFile(path, change);
  } finally {
    if (held) release(lock, held.ino);
  }
}

/** updateJsonFile with waits that do not block the event loop. */
export async function updateJsonFileAsync<T extends object>(path: string, change: (value: T) => void): Promise<T> {
  ensurePrivateDir(dirname(path));
  const lock = `${path}.lock`;
  let held: { ino: number } | null = null;
  for (let i = 0; i < LOCK_TRIES && !held; i++) {
    const a = tryLock(lock);
    if (a === 'unavailable') break;
    if (typeof a === 'object') held = a;
    else if (a === 'busy') await new Promise<void>((r) => setTimeout(r, LOCK_WAIT_MS));
  }
  try {
    return changeFile(path, change);
  } finally {
    if (held) release(lock, held.ino);
  }
}

/**
 * Holds `<path>.lock`, taken as updateJsonFileAsync takes it, while `fn` runs, which may await something else (a
 * keychain write) between reading the file and changing it: `read` gives the file as it is now, `change` reads, changes
 * and writes it under the same lock. A lock older than LOCK_STALE_MS (2 s) can be taken over by another process, so
 * `fn` must be short; `change` reads the file again, so a change made meanwhile by a writer that took over is not lost.
 */
export async function withJsonFileLock<T extends object, R>(path: string, fn: (io: { read(): T; change(c: (value: T) => void): T }) => Promise<R>): Promise<R> {
  ensurePrivateDir(dirname(path));
  const lock = `${path}.lock`;
  let held: { ino: number } | null = null;
  for (let i = 0; i < LOCK_TRIES && !held; i++) {
    const a = tryLock(lock);
    if (a === 'unavailable') break;
    if (typeof a === 'object') held = a;
    else if (a === 'busy') await new Promise<void>((r) => setTimeout(r, LOCK_WAIT_MS));
  }
  try {
    return await fn({
      read: () => {
        const v = readJsonFile<T>(path);
        return (v && typeof v === 'object' ? v : {}) as T;
      },
      change: (c) => changeFile(path, c),
    });
  } finally {
    if (held) release(lock, held.ino);
  }
}

export function readStoredConfig(dir: string): StoredConfig {
  const c = readJsonFile<StoredConfig>(join(dir, 'config.json'));
  return c && typeof c === 'object' ? c : {};
}

export function updateStoredConfig(dir: string, change: (c: StoredConfig) => void): void {
  updateJsonFile<StoredConfig>(join(dir, 'config.json'), change);
}

/**
 * Settings that someone other than the user could have written are not followed: they say where
 * prompts and tokens go. Refused: a configuration directory or config.json owned by another user,
 * or writable by the group or by everyone.
 */
function checkWritableOnlyByOwner(path: string, what: string): void {
  if (!posix) return;
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    return; // not there yet
  }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new ConfigError(`${what} ${path} belongs to another user`);
  if ((st.mode & 0o022) !== 0) throw new ConfigError(`${what} ${path} can be changed by other users; make it writable by you only (chmod go-w)`);
}

/** Throws ConfigError when a configured URL is not acceptable, or the configuration could have been written by someone else. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const dir = configDir(env);
  checkWritableOnlyByOwner(dir, 'The configuration directory');
  checkWritableOnlyByOwner(join(dir, 'config.json'), 'The configuration file');
  const stored = readStoredConfig(dir);
  const api = safeUrl(env.MINDPASS_API_URL || stored.api || PRODUCTION.api, 'The MindPass API address').replace(/\/$/, '');
  const mcp = safeUrl(env.MINDPASS_MCP_URL || stored.mcp || PRODUCTION.mcp, 'The MindPass MCP address');
  const desktop = env.MINDPASS_DESKTOP_URL || stored.desktopUrl;
  return {
    dir,
    api,
    mcp,
    desktopUrl: desktop ? safeUrl(desktop, 'The desktop app address', true) : null,
    // An unrecognised value is the restrictive choice: desktop-only on, the cloud fallback off.
    desktopOnly: flag(env.MINDPASS_DESKTOP_ONLY, true) ?? storedFlag(stored.desktopOnly, true) ?? false,
    cloudFallback: flag(env.MINDPASS_CLOUD_FALLBACK, false) ?? storedFlag(stored.cloudFallback, false) ?? false,
    clientId: stored.clients?.[api] ?? null,
    spaceId: env.MINDPASS_SPACE_ID || stored.spaceId || null,
    budgetMs: clamp(env.MINDPASS_BUDGET_MS ?? stored.budgetMs, LIMITS.budgetMs, DEFAULTS.budgetMs),
    maxTokens: clamp(env.MINDPASS_MAX_TOKENS ?? stored.maxTokens, LIMITS.maxTokens, DEFAULTS.maxTokens),
    maxChars: clamp(env.MINDPASS_MAX_CHARS ?? stored.maxChars, LIMITS.maxChars, DEFAULTS.maxChars),
    secretStore: env.MINDPASS_SECRET_STORE === 'file' ? 'file' : 'auto',
  };
}
