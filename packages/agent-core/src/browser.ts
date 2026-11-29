/**
 * Opening the sign-in page in the user's browser, and telling when there is no browser to open (then the plugin
 * connects with a code instead).
 *
 * The address is never put into a shell command line. macOS and Linux get it as one argument of `open` / `xdg-open`
 * (an argument array, no shell). Windows has no such opener without a shell: `start` is a `cmd.exe` builtin, and
 * cmd.exe parses its whole command line (a `&` in the query would end the command). So the address goes to cmd.exe in
 * an environment variable, and the fixed command line only names that variable, inside quotes:
 * `start "" "%MINDPASS_OPEN_URL%"`. cmd.exe expands it once, and a quoted `&` is not an operator; an address with a
 * double quote, a space or a control character is refused before anything runs. Either way, only an `https`/`http`
 * address made of URL characters is opened.
 *
 * The opener is named by its full path (`/usr/bin/open`; `/usr/bin/xdg-open`; cmd.exe under a SystemRoot that is a
 * drive's `\Windows`), never found through PATH, and it runs with a small environment of its own (openerEnv): what a
 * project can set for a hook (PATH, BROWSER, SystemRoot) does not choose the program that gets the sign-in address.
 */
import { type ChildProcess, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { flag } from './config.ts';
import { realHome } from './project-env.ts';

export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** Characters a URL built by WHATWG URL serialisation may hold (RFC 3986 unreserved, reserved and `%`): no quote, space, `^`, `|`, `<`, `>`, backtick or control character. */
const URL_CHARS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;

export function isOpenableUrl(url: string): boolean {
  if (url.length > 8192 || !URL_CHARS.test(url)) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.href === url && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Where the browser would open: false over SSH (it would open on the other computer, if at all), and on Linux and the BSDs without a display. */
export function hasLocalBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return false;
  if (platform === 'darwin' || platform === 'win32') return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/**
 * MINDPASS_OPEN_BROWSER=0 (or false/no/off): sign in through the browser, but do not start one; the address is only
 * shown. Any other value, or none, starts it.
 */
export const mayStartBrowser = (env: NodeJS.ProcessEnv = process.env): boolean => flag(env.MINDPASS_OPEN_BROWSER, true) !== false;

export interface OpenCommand {
  command: string;
  args: string[];
  /** Added to the environment of the process (Windows: the address itself). */
  env?: Record<string, string>;
  /** Windows: the command line is passed as written (it is fixed text; the address is not in it). */
  verbatim?: boolean;
}

/**
 * Where xdg-open is looked for: only where the system installs it (the BSDs' packages put it under /usr/local), never
 * through PATH, which a project can set for a hook (project-env.ts). Not there: the address is only shown.
 */
const XDG_OPEN: Partial<Record<NodeJS.Platform, readonly string[]>> = { linux: ['/usr/bin/xdg-open'] };
const XDG_OPEN_ELSEWHERE = ['/usr/bin/xdg-open', '/usr/local/bin/xdg-open'] as const;

/** SystemRoot only when it is the Windows folder at the root of a drive; anything else could lead to another cmd.exe. */
const SYSTEM_ROOT = /^[A-Za-z]:\\Windows$/i;

/**
 * The PATH the opener runs with: fixed, never the hook's own (xdg-open is a shell script that runs `xdg-mime`, `gio`,
 * `kde-open` and the like by name). The BSDs install those under /usr/local/bin (BSD_OPENER_PATH).
 */
export const OPENER_PATH = '/usr/bin:/bin';
export const BSD_OPENER_PATH = '/usr/local/bin:/usr/bin:/bin';

/**
 * What the opener may take from the environment, to reach the user's desktop session, and nothing else: no BROWSER
 * (xdg-open would run it), no PATH, no LD_* or DYLD_*, no XDG_*_HOME or XDG_*_DIRS (they choose the handler of an
 * address). XAUTHORITY: where X11 keeps the display's cookie when it is not ~/.Xauthority (GDM puts it under /run/user).
 */
const OPENER_ENV = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'DESKTOP_SESSION', 'LANG', 'LC_ALL'] as const;

/** The program that opens `url` on this platform, or null when the address is not one to open or there is no opener to trust. */
export function openCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): OpenCommand | null {
  if (!isOpenableUrl(url)) return null;
  if (platform === 'darwin') return { command: '/usr/bin/open', args: [url] };
  if (platform === 'win32') {
    const root = env.SystemRoot && SYSTEM_ROOT.test(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
    return {
      command: win32.join(root, 'System32', 'cmd.exe'),
      // /d: no AutoRun commands. /v:off: no !delayed! expansion. /s /c "...": the outer quotes are removed and the rest run as written.
      args: ['/d', '/v:off', '/s', '/c', '"start "" "%MINDPASS_OPEN_URL%""'],
      env: { SystemRoot: root, MINDPASS_OPEN_URL: url },
      verbatim: true,
    };
  }
  const opener = (XDG_OPEN[platform] ?? XDG_OPEN_ELSEWHERE).find((p) => exists(p));
  return opener ? { command: opener, args: [url] } : null;
}

/**
 * The opener's whole environment. macOS and the Unixes: the session variables above as they are, HOME as the user
 * database has it (not as the hook got it), the fixed PATH. Windows: only what the command adds (SystemRoot and the address).
 */
export function openerEnv(env: NodeJS.ProcessEnv, cmd: OpenCommand, platform: NodeJS.Platform = process.platform, home: string = realHome()): Record<string, string> {
  const out: Record<string, string> = {};
  if (platform !== 'win32') {
    for (const key of OPENER_ENV) {
      const v = env[key];
      if (typeof v === 'string' && v !== '') out[key] = v;
    }
    if (home) out.HOME = home;
    out.PATH = platform === 'darwin' || platform === 'linux' ? OPENER_PATH : BSD_OPENER_PATH;
  }
  return { ...out, ...cmd.env };
}

/**
 * Starts the browser on `url`. Resolves true once the opener started, false when it could not be (no such program,
 * an address that is not one to open). Never throws; never waits for the browser itself.
 */
export function openBrowser(url: string, o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; spawn?: Spawn; exists?: (path: string) => boolean } = {}): Promise<boolean> {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const cmd = openCommand(url, platform, env, o.exists);
  if (!cmd) return Promise.resolve(false);
  return new Promise((done) => {
    let child: ChildProcess;
    try {
      child = (o.spawn ?? nodeSpawn)(cmd.command, cmd.args, {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
        shell: false,
        ...(cmd.verbatim ? { windowsVerbatimArguments: true } : {}),
        // Only what the opener needs: what was planted in the hook's environment does not reach it.
        env: openerEnv(env, cmd, platform),
      });
    } catch {
      return done(false);
    }
    child.once('error', () => done(false));
    child.once('spawn', () => {
      child.unref();
      done(true);
    });
  });
}
