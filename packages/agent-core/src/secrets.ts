/**
 * Where tokens are kept: the OS keychain where one can be reached from a plain process, otherwise
 * a 0600 file in the configuration directory.
 *
 * - macOS: the login keychain, through /usr/bin/security. A value is written through the tool's
 *   standard input, never as a command-line argument (arguments are visible to other processes).
 * - Linux: the Secret Service, through `secret-tool` when it is installed and a session answers.
 * - Windows, and anywhere the keychain cannot be used: `secrets.json`, readable by its owner only.
 *
 * Values are stored base64url-encoded, so no value needs quoting on the way in.
 *
 * A secret's name says which endpoint it is for (the hosts, and a hash of the exact address). A
 * token is looked up under the name of the address it is about to be sent to, so a changed
 * address (a setting planted by a project, a typo) finds no token rather than sending one there.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { type AgentConfig, currentProfile, readJsonFile, updateJsonFileAsync } from './config.ts';

export const KEYCHAIN_SERVICE = 'app.mindpass.agent';

export interface SecretStore {
  /** Where a value written now goes. */
  readonly kind: 'keychain' | 'file';
  /** `signal`: stops waiting, and ends the helper program that was asked. */
  get(name: string, signal?: AbortSignal): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** Runs a program with an argument list (no shell). Resolves with its exit code and output; rejects when it cannot start. */
export type Run = (cmd: string, args: string[], stdin?: string, signal?: AbortSignal) => Promise<{ code: number; stdout: string }>;

const RUN_TIMEOUT_MS = 4000;

/** Helper programs still running that only read. They are ended when this process ends; one that writes is left to finish. */
const readers = new Set<ChildProcess>();
let exitHook = false;

export const run: Run = (cmd, args, stdin, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const reading = stdin === undefined;
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    if (reading) {
      readers.add(child);
      if (!exitHook) {
        exitHook = true;
        process.on('exit', () => {
          for (const c of readers) c.kill('SIGKILL');
        });
      }
    }
    let stdout = '';
    const end = () => child.kill('SIGKILL');
    const timer = setTimeout(end, RUN_TIMEOUT_MS);
    // A read nobody waits for any more is ended; a write is allowed to complete.
    if (reading) signal?.addEventListener('abort', end, { once: true });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', end);
      readers.delete(child);
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.on('error', (e) => {
      settle();
      reject(e);
    });
    child.on('close', (code) => {
      settle();
      resolve({ code: code ?? 1, stdout });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin ?? '');
  });

const encode = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
const decode = (v: string) => Buffer.from(v.trim(), 'base64url').toString('utf8');
/** Names are ours (letters, digits, dot, dash, colon, starting with a letter or digit so none reads as an option); anything else never reaches a command. */
const safeName = (name: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(name)) throw new Error('bad secret name');
  return name;
};

export function fileStore(dir: string): SecretStore {
  const path = join(dir, 'secrets.json');
  const read = () => readJsonFile<Record<string, string>>(path) ?? {};
  return {
    kind: 'file',
    get: async (name) => {
      const v = read()[safeName(name)];
      return typeof v === 'string' ? decode(v) : null;
    },
    set: async (name, value) => {
      safeName(name);
      await updateJsonFileAsync<Record<string, string>>(path, (all) => {
        all[name] = encode(value);
      });
    },
    delete: async (name) => {
      if (!(safeName(name) in read())) return;
      await updateJsonFileAsync<Record<string, string>>(path, (all) => {
        delete all[name];
      });
    },
  };
}

interface Keychain {
  get(name: string, signal?: AbortSignal): Promise<string | null>;
  set(name: string, encoded: string): Promise<boolean>;
  delete(name: string): Promise<void>;
}

function macKeychain(exec: Run): Keychain {
  const bin = '/usr/bin/security';
  return {
    get: async (name, signal) => {
      const r = await exec(bin, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', name, '-w'], undefined, signal);
      return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    },
    // `security -i` reads commands from standard input. The value is base64url, so it has no
    // character the command reader treats specially.
    set: async (name, encoded) => (await exec(bin, ['-i'], `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -w ${encoded}\n`)).code === 0,
    // An empty standard input, given explicitly: a delete is a write and is left to finish.
    delete: async (name) => void (await exec(bin, ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', name], '')),
  };
}

function linuxKeychain(exec: Run): Keychain {
  const attrs = (name: string) => ['service', KEYCHAIN_SERVICE, 'account', name];
  return {
    get: async (name, signal) => {
      const r = await exec('secret-tool', ['lookup', ...attrs(name)], undefined, signal);
      return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    },
    // secret-tool reads the secret from standard input.
    set: async (name, encoded) => (await exec('secret-tool', ['store', '--label=MindPass agent', ...attrs(name)], encoded)).code === 0,
    delete: async (name) => void (await exec('secret-tool', ['clear', ...attrs(name)], '')),
  };
}

/**
 * The store for this machine. With a keychain: a read asks the keychain first and the file second
 * (a value written while the keychain was unavailable is still found); a write goes to the
 * keychain and, only if the keychain refuses it, to the file; whichever place a value is written
 * to, the other copy is removed, so a token never lives in two places.
 */
export function openSecretStore(cfg: Pick<AgentConfig, 'dir' | 'secretStore'>, deps: { platform?: NodeJS.Platform; run?: Run } = {}): SecretStore {
  const file = fileStore(cfg.dir);
  const platform = deps.platform ?? process.platform;
  const exec = deps.run ?? run;
  const chain = cfg.secretStore === 'file' ? null : platform === 'darwin' ? macKeychain(exec) : platform === 'linux' ? linuxKeychain(exec) : null;
  if (!chain) return file;
  const attempt = async <T>(f: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await f();
    } catch {
      // The tool is not installed, could not be started, or was stopped.
      return otherwise;
    }
  };
  return {
    kind: 'keychain',
    get: async (name, signal) => {
      const v = await attempt(() => chain.get(safeName(name), signal), null);
      if (v !== null) {
        try {
          return decode(v);
        } catch {
          return null;
        }
      }
      return file.get(name);
    },
    set: async (name, value) => {
      if (await attempt(() => chain.set(safeName(name), encode(value)), false)) await file.delete(name);
      else {
        await file.set(name, value);
        await attempt(() => chain.delete(name), undefined);
      }
    },
    delete: async (name) => {
      await attempt(() => chain.delete(safeName(name)), undefined);
      await file.delete(name);
    },
  };
}

const host = (url: string) => new URL(url).host.replace(/[^A-Za-z0-9.-]/g, '-');
const addressHash = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 12);

/**
 * The secret that holds the cloud tokens for one API host and one MCP address. A test server's
 * tokens never meet production's, and tokens are never sent to an MCP address other than the one
 * they were stored for.
 */
// `p.<profile>:` and not `<profile>/`: a secret's name allows no slash (safeName), and an unprofiled name starts with
// `cloud:` or `desktop:`, so the two can never be the same name.
const inProfile = (name: string) => (currentProfile() ? `p.${currentProfile()}:${name}` : name);
export const cloudSecretName = (api: string, mcp: string): string => inProfile(`cloud:${host(api)}:${addressHash(mcp)}`);
/** The secret that holds the desktop app's token for one exact address. */
export const desktopSecretName = (url: string): string => inProfile(`desktop:${host(url)}:${addressHash(url)}`);
