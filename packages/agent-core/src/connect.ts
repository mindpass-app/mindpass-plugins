/**
 * Connecting, disconnecting and reporting: what the connect, status, pause, resume and disconnect
 * commands of every client are built from.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectedAccount, DeviceCodePrompt } from '../../sdk/src/index.ts';
import { type AgentConfig, ConfigError, loadConfig, safeUrl, updateStoredConfig, usesCloud } from './config.ts';
import { cloudSdk, openDesktop, tokenBox } from './connection.ts';
import { type Deps, withConnection } from './context.ts';
import { CALLBACK_PATH, LOOPBACK_HOST, type Loopback, LoopbackError, openLoopback } from './loopback.ts';
import { cloudSecretName, desktopSecretName, openSecretStore, type SecretStore } from './secrets.ts';
import { type AgentState, type LastTurn, processAlive, readState, updateState, withStateLock } from './state.ts';

/** Registered once per installation and API host (RFC 7591); a public client, so there is no client secret. */
async function registerClient(cfg: AgentConfig, name: string, f: typeof fetch, signal?: AbortSignal): Promise<string> {
  const res = await f(`${cfg.api}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      // The browser sign-in's loopback redirect (connectInBrowser). Registered without a port: the
      // listener's port is new each time, and MindPass accepts any port on a registered loopback
      // redirect (RFC 8252 7.3; the same scheme, IP literal and path). A loopback address, so an
      // authorization code cannot be sent anywhere but this computer. The code flow names it too
      // (a device grant is tied to the client's registered redirect), so it stays exactly as it was.
      redirect_uris: [`http://${LOOPBACK_HOST}${CALLBACK_PATH}`],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
    ...(signal ? { signal } : {}),
  });
  const body = (await res.json().catch(() => null)) as { client_id?: unknown } | null;
  if (!res.ok || typeof body?.client_id !== 'string') throw new Error(`MindPass did not register this app (HTTP ${res.status}).`);
  updateStoredConfig(cfg.dir, (c) => {
    (c.clients ??= {})[cfg.api] = body.client_id as string;
  });
  return body.client_id;
}

export interface ConnectOptions {
  /** The app name the user sees on the MindPass approval page. A registered app may not claim the name "MindPass". */
  clientName: string;
  /** Called once with the code to show the person. */
  onCode: (prompt: DeviceCodePrompt) => void | Promise<void>;
  signal?: AbortSignal;
  /** The attempt whose state.json `connecting` entry this is: the tokens are stored only while it is still its own (keepConnection). */
  attempt?: string;
}

/**
 * Connects to the cloud with a code (RFC 8628, through @mindpass/sdk): the person opens the page,
 * signs in, enters the code and chooses the Spaces. Resolves once they approve and the tokens are
 * in the secret store. Returns the account the connection belongs to; show its id to the person
 * (see connectWithCode in the SDK for why).
 */
export async function connect(opts: ConnectOptions, deps: Deps = {}): Promise<ConnectedAccount | null> {
  const cfg = deps.config ?? loadConfig(deps.env);
  if (cfg.desktopOnly) throw new ConfigError('This installation is set to use the desktop app only.');
  const f = deps.fetch ?? fetch;
  const secrets = deps.secrets ?? openSecretStore(cfg);
  const run = async (clientId: string) => {
    const box = tokenBox(null);
    const account = await cloudSdk(cfg, clientId, box.storage, f).connectWithCode({ onCode: opts.onCode, ...(opts.signal ? { signal: opts.signal } : {}) });
    try {
      // Stopped while the last poll was on its way: what it brought is not kept.
      if (opts.signal?.aborted) throw Object.assign(new Error('Connecting was cancelled'), { code: 'aborted' });
      await keepConnection(cfg, secrets, box.value, account, opts.attempt);
    } catch (e) {
      // Tokens not kept are not left working: their grant is ended.
      await revokeTokens(cfg, clientId, box.value, f);
      throw e;
    }
    return account;
  };
  if (cfg.clientId) {
    try {
      return await run(cfg.clientId);
    } catch (e) {
      // The registration is gone on the server (removed, or another environment): register again, once.
      if ((e as { code?: string }).code !== 'invalid_client') throw e;
    }
  }
  return run(await registerClient(cfg, opts.clientName, f, opts.signal));
}

/** How long a revocation may take: it runs on the way out of an attempt that is over, never under the caller's signal. */
const REVOKE_TIMEOUT_MS = 5000;

/**
 * Ends the grant of tokens a sign-in obtained and then threw away (stopped, taken over by a newer attempt, or not
 * stored), so that no working grant is left that nothing on this computer holds: an RFC 7009 revocation at
 * /oauth/token, as MindPass's own apps sign out. The refresh token is sent, which ends the whole grant (the server
 * records it as revoked); without one, the access token. Best effort and never throws: the person is told nothing was
 * stored, and Connected Apps still lists anything left.
 */
export async function revokeTokens(cfg: AgentConfig, clientId: string, tokens: string | null, f: typeof fetch): Promise<void> {
  if (!tokens) return;
  let t: { access_token?: unknown; refresh_token?: unknown };
  try {
    t = JSON.parse(tokens) as typeof t;
  } catch {
    return;
  }
  const refresh = typeof t.refresh_token === 'string' && t.refresh_token ? t.refresh_token : null;
  const token = refresh ?? (typeof t.access_token === 'string' && t.access_token ? t.access_token : null);
  if (!token) return;
  try {
    const res = await f(`${cfg.api}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, token_type_hint: refresh ? 'refresh_token' : 'access_token', client_id: clientId }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => undefined);
  } catch {
    /* not reached: the grant stays until it is removed in Connected Apps or expires */
  }
}

/** Thrown when an attempt's tokens arrive after a newer attempt took its place in state.json: they are not stored. */
export const takenOverError = () => Object.assign(new Error('Another connection attempt took over.'), { code: 'taken_over' as const });

/**
 * Stores the tokens of a new connection and the account it belongs to; the previous connection's Space lists go.
 *
 * `attempt`: the attempt these tokens belong to (its state.json `connecting` entry). Under the state file's lock, held
 * across the keychain write, they are stored only while that entry is still this attempt's: an older attempt that
 * finishes after a newer one started does not replace the newer one's tokens nor remove its entry (it rejects with
 * takenOverError, and the caller revokes what it got). Without `attempt` (a connect that wrote no entry, such as
 * apps/agent's), the tokens are stored as they are and any waiting attempt's entry is removed (it then stops).
 */
async function keepConnection(cfg: AgentConfig, secrets: SecretStore, tokens: string | null, account: ConnectedAccount | null, attempt?: string): Promise<void> {
  if (!tokens) throw new Error('MindPass approved the connection but sent no tokens.');
  const record = (s: AgentState) => {
    if (attempt === undefined || s.connecting?.attempt === attempt) delete s.connecting;
    for (const key of Object.keys(s.spaces ?? {})) if (key !== 'desktop') delete s.spaces![key];
    s.account = { api: cfg.api, id: account?.accountId ?? '', spaceCount: account?.spaceCount ?? 0, at: Date.now() };
  };
  if (attempt === undefined) {
    await secrets.set(cloudSecretName(cfg.api, cfg.mcp), tokens);
    updateState(cfg.dir, record);
    return;
  }
  const kept = await withStateLock(cfg.dir, async (io) => {
    if (io.read().connecting?.attempt !== attempt) return false;
    await secrets.set(cloudSecretName(cfg.api, cfg.mcp), tokens);
    // Read again: a writer that took the lock over as stale (a keychain write past 2 s) may have changed the file.
    io.change(record);
    return true;
  });
  if (!kept) throw takenOverError();
}

/* ---------- the browser sign-in ---------- */

/** How long the browser sign-in waits for the user: as long as a device code lasts. */
export const BROWSER_SIGN_IN_MS = 10 * 60_000;

export class BrowserConnectError extends Error {
  constructor(
    /**
     * `no_loopback`: 127.0.0.1 could not be listened on; nothing was sent anywhere (connect with a code instead).
     * `refused`: MindPass would not start this sign-in. `access_denied`: the user refused it in MindPass.
     * `expired`: the user did not finish in time. `aborted`: stopped by the caller. `callback`: the browser came back
     * without a code.
     */
    readonly code: 'no_loopback' | 'refused' | 'access_denied' | 'expired' | 'aborted' | 'callback',
    message: string,
  ) {
    super(message);
  }
}

/** What the person is shown: the sign-in address, and until when the listener waits for it. */
export interface BrowserPrompt {
  url: string;
  expiresAt: number;
}

export interface BrowserConnectOptions {
  /** The app name the user sees on the MindPass approval page. A registered app may not claim the name "MindPass". */
  clientName: string;
  /** Called once, when the listener is ready for the browser, with the address to open. */
  onUrl: (prompt: BrowserPrompt) => void | Promise<void>;
  signal?: AbortSignal;
  /** The attempt whose state.json `connecting` entry this is: the tokens are stored only while it is still its own (keepConnection). */
  attempt?: string;
  /** Default BROWSER_SIGN_IN_MS. */
  timeoutMs?: number;
  /** For tests: opens the listener. */
  openLoopback?: () => Promise<Loopback>;
}

/**
 * Asks /authorize, as the browser will but signed out and without following the answer, whether MindPass takes this
 * request: a redirect that does not come back to this computer (it goes to sign-in) means it does.
 * `invalid_client`: MindPass does not know this client id (a registration removed after long disuse, or one made with
 * another MindPass), and the browser would only show an error page; the caller registers again.
 */
async function preflight(f: typeof fetch, url: string, redirectUri: string, signal: AbortSignal): Promise<'ok' | 'invalid_client' | 'refused'> {
  let res: Response;
  try {
    res = await f(url, { method: 'GET', redirect: 'manual', signal });
  } catch (e) {
    if (signal.aborted) throw e;
    // Not reached (a network problem): left to the browser, which says what is wrong.
    return 'ok';
  }
  const location = res.headers.get('Location');
  const text = res.status === 400 ? await res.text().catch(() => '') : (await res.body?.cancel().catch(() => undefined), '');
  if (res.status >= 300 && res.status < 400 && location) {
    // An error is sent back to the redirect URI (a refused scope, say), which is this computer's listener.
    let back: URL | null = null;
    try {
      back = new URL(location, url);
    } catch {
      return 'refused';
    }
    return back.origin === new URL(redirectUri).origin ? 'refused' : 'ok';
  }
  if (res.status === 400 && /Invalid client_id/.test(text)) return 'invalid_client';
  // Busy or down: left to the browser too.
  return res.status === 429 || res.status >= 500 ? 'ok' : 'refused';
}

/**
 * Connects to the cloud through the browser: OAuth 2.1 authorization code with PKCE (S256, through @mindpass/sdk)
 * and a loopback redirect (RFC 8252 7.3) to a one-use listener on 127.0.0.1 (loopback.ts). The person signs in on
 * the page that `onUrl` gets, on MindPass's own consent screen, and chooses the Account and Spaces there. Resolves once
 * the code is redeemed and the tokens are in the secret store, with the account the connection belongs to (GET
 * /oauth/connection), which the caller shows exactly as it does after a code.
 *
 * Rejects with BrowserConnectError `no_loopback`, before anything is sent anywhere, when the listener cannot be opened.
 */
export async function connectInBrowser(opts: BrowserConnectOptions, deps: Deps = {}): Promise<ConnectedAccount | null> {
  const cfg = deps.config ?? loadConfig(deps.env);
  if (cfg.desktopOnly) throw new ConfigError('This installation is set to use the desktop app only.');
  const f = deps.fetch ?? fetch;
  const secrets = deps.secrets ?? openSecretStore(cfg);
  const timeoutMs = opts.timeoutMs ?? BROWSER_SIGN_IN_MS;
  let loop: Loopback;
  try {
    loop = await (opts.openLoopback ?? openLoopback)();
  } catch {
    throw new BrowserConnectError('no_loopback', 'Could not listen on 127.0.0.1 for the browser.');
  }
  try {
    const setup = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
    const prepare = async (clientId: string) => {
      const box = tokenBox(null);
      const mp = cloudSdk(cfg, clientId, box.storage, f, loop.redirectUri);
      // A fresh PKCE verifier (S256) and state for this sign-in, kept in `box` in this process only, for handleRedirect.
      const url = await mp.authorizeUrl();
      return { clientId, box, mp, url, verdict: await preflight(f, url, loop.redirectUri, setup) };
    };
    let p = cfg.clientId ? await prepare(cfg.clientId) : null;
    // No client yet, or MindPass no longer knows it: register, once.
    if (!p || p.verdict === 'invalid_client') p = await prepare(await registerClient(cfg, opts.clientName, f, setup));
    if (p.verdict !== 'ok') throw new BrowserConnectError('refused', 'MindPass did not accept this sign-in request.');
    // Only MindPass's own sign-in page is ever handed to the browser.
    if (!p.url.startsWith(`${cfg.api}/authorize?`)) throw new BrowserConnectError('refused', 'Unexpected sign-in address.');
    const state = new URL(p.url).searchParams.get('state') ?? '';
    const waiting = loop.wait(state, { timeoutMs, ...(opts.signal ? { signal: opts.signal } : {}) });
    // Handled below; this keeps a failing onUrl from leaving an unhandled rejection behind.
    waiting.catch(() => undefined);
    await opts.onUrl({ url: p.url, expiresAt: Date.now() + timeoutMs });
    let hit: Awaited<typeof waiting>;
    try {
      hit = await waiting;
    } catch (e) {
      if (e instanceof LoopbackError) throw new BrowserConnectError(e.code === 'expired' ? 'expired' : 'aborted', e.message);
      throw e;
    }
    let kept = false;
    try {
      // The listener took only this sign-in's state. handleRedirect checks it again and the issuer, then redeems the
      // code with the verifier (a code is useless without it).
      if (hit.params.get('error') === 'access_denied') throw new BrowserConnectError('access_denied', 'The connection was refused in MindPass.');
      if (!(await p.mp.handleRedirect(hit.url))) throw new BrowserConnectError('callback', 'The browser came back without a code.');
      const account = await p.mp.connection().catch(() => null);
      // Another connect took over meanwhile: the newest attempt is the one kept.
      if (opts.signal?.aborted) throw new BrowserConnectError('aborted', 'Connecting was cancelled.');
      await keepConnection(cfg, secrets, p.box.value, account, opts.attempt);
      kept = true;
      await hit.finish({ ok: true, accountId: account?.accountId ?? null });
      return account;
    } catch (e) {
      await hit.finish({
        ok: false,
        message: e instanceof BrowserConnectError && e.code === 'access_denied' ? 'The connection was refused in MindPass. Nothing was stored.' : 'Nothing was stored. Go back to your terminal or agent and connect again.',
      });
      // The code was redeemed but the tokens are not kept (stopped, taken over, not stored): their grant is ended.
      if (!kept) await revokeTokens(cfg, p.clientId, p.box.value, f);
      throw e;
    }
  } finally {
    loop.close();
  }
}

/** Forgets the cloud tokens and the desktop token on this computer. The grant itself is ended by the user in MindPass, Connected Apps. */
export async function disconnect(deps: Deps = {}): Promise<void> {
  const cfg = deps.config ?? loadConfig(deps.env);
  const secrets = deps.secrets ?? openSecretStore(cfg);
  await secrets.delete(cloudSecretName(cfg.api, cfg.mcp));
  if (cfg.desktopUrl) await secrets.delete(desktopSecretName(cfg.desktopUrl));
  updateStoredConfig(cfg.dir, (c) => {
    delete c.desktopUrl;
  });
  updateState(cfg.dir, (s) => {
    delete s.account;
    delete s.spaces;
    delete s.last;
    delete s.connecting;
  });
  // Per-session notes: what a plugin kept between hooks (sentences waiting to be suggested) goes with the connection.
  rmSync(join(cfg.dir, 'sessions'), { recursive: true, force: true });
}

/**
 * Points this installation at the desktop app's local MCP server (Settings, Developer Mode shows
 * both values). Returns the address kept: always on 127.0.0.1, so `rewritten` is true when
 * `localhost` was given (config.ts safeUrl says why).
 */
export async function setDesktop(url: string, token: string, deps: Deps = {}): Promise<{ url: string; rewritten: boolean }> {
  const cfg = deps.config ?? loadConfig(deps.env);
  const clean = safeUrl(url.trim(), 'The desktop app address', true);
  if (!/^[\x21-\x7e]{16,512}$/.test(token.trim())) throw new ConfigError('That does not look like the token MindPass shows.');
  const secrets = deps.secrets ?? openSecretStore(cfg);
  // The token of an address no longer used is not kept.
  if (cfg.desktopUrl && cfg.desktopUrl !== clean) await secrets.delete(desktopSecretName(cfg.desktopUrl));
  await secrets.set(desktopSecretName(clean), token.trim());
  updateStoredConfig(cfg.dir, (c) => {
    c.desktopUrl = clean;
  });
  updateState(cfg.dir, (s) => {
    delete s.spaces?.desktop;
  });
  return { url: clean, rewritten: new URL(url.trim()).hostname.toLowerCase() === 'localhost' };
}

export function setPaused(paused: boolean, deps: Deps = {}): void {
  const cfg = deps.config ?? loadConfig(deps.env);
  updateState(cfg.dir, (s) => {
    if (paused) s.paused = true;
    else delete s.paused;
  });
}

/** Chooses the Space used where a project has no `.mindpass` file. `null` clears the choice. */
export function setSpace(spaceId: string | null, deps: Deps = {}): void {
  const cfg = deps.config ?? loadConfig(deps.env);
  updateStoredConfig(cfg.dir, (c) => {
    if (spaceId) c.spaceId = spaceId;
    else delete c.spaceId;
  });
}

/** Asks MindPass which Spaces this installation may use (desktop app first, then the account, where the cloud is used), and remembers the answer. */
export async function listSpaces(deps: Deps = {}): Promise<{ id: string; name: string; isDefault: boolean }[]> {
  const cfg = deps.config ?? loadConfig(deps.env);
  const r = await withConnection(cfg, deps, AbortSignal.timeout(5000), 1500, true, async (link) => ({ key: link.key, answer: await link.listSpaces() }));
  const spaces = (Array.isArray(r.value.answer?.spaces) ? r.value.answer.spaces : []).map((s) => ({ id: String(s.id), name: String(s.name ?? '') }));
  const defaultId = typeof r.value.answer?.default_space_id === 'string' ? r.value.answer.default_space_id : null;
  updateState(cfg.dir, (s) => {
    (s.spaces ??= {})[r.value.key] = { at: Date.now(), defaultId, spaces };
  });
  return spaces.map((s) => ({ ...s, isDefault: s.id === defaultId }));
}

export interface Status {
  paused: boolean;
  api: string;
  /** Tokens for the cloud are stored. Not a check that the server still accepts them. */
  cloud: boolean;
  /** The cloud is asked at all: false with desktop-only, and with a desktop address unless cloud fallback was allowed. */
  cloudUsed: boolean;
  accountId: string | null;
  desktop: 'not_set' | 'running' | 'not_answering';
  desktopOnly: boolean;
  cloudFallback: boolean;
  secretStore: 'keychain' | 'file';
  spaceId: string | null;
  /** Spaces each connection offered when it was last asked (names and ids). */
  spaces: { id: string; name: string; isDefault: boolean }[];
  /** The last time context was handed to the agent. */
  last: LastTurn | null;
  lastSaves: { at: number; sent: number } | null;
  /** A connection in progress: a code to enter (device flow), or `browserUrl` while it waits for the browser sign-in. */
  connecting: { userCode: string; verificationUri: string; expiresAt: number; error?: string; browserUrl?: string } | null;
  budgetMs: number;
  maxTokens: number;
  maxChars: number;
  configDir: string;
}

/** What the status command shows. `probe: false` skips the keychain and the desktop app (for a session-start line that must be instant). */
export async function status(opts: { client: string; probe?: boolean }, deps: Deps = {}): Promise<Status> {
  const cfg = deps.config ?? loadConfig(deps.env);
  const s = readState(cfg.dir);
  const secrets = deps.secrets ?? openSecretStore(cfg);
  const probe = opts.probe !== false;
  const account = s.account?.api === cfg.api ? s.account : null;
  let cloud = account !== null;
  let desktop: Status['desktop'] = cfg.desktopUrl ? 'not_answering' : 'not_set';
  if (probe) {
    cloud = cfg.clientId !== null && (await secrets.get(cloudSecretName(cfg.api, cfg.mcp)).catch(() => null)) !== null;
    if (cfg.desktopUrl) {
      try {
        const link = await openDesktop(cfg, secrets, AbortSignal.timeout(700), deps.fetch ?? fetch);
        if (link) {
          await link.listSpaces();
          desktop = 'running';
        }
      } catch {
        desktop = 'not_answering';
      }
    }
  }
  const lists = Object.values(s.spaces ?? {});
  const seen = new Set<string>();
  const spaces = lists.flatMap((l) => l.spaces.map((sp) => ({ ...sp, isDefault: sp.id === l.defaultId }))).filter((sp) => !seen.has(sp.id) && seen.add(sp.id));
  const connecting =
    s.connecting && s.connecting.api === cfg.api && (s.connecting.error || (s.connecting.expiresAt > Date.now() && (!s.connecting.browserUrl || processAlive(s.connecting.pid)))) ? s.connecting : null;
  return {
    paused: s.paused === true,
    api: cfg.api,
    cloud,
    cloudUsed: cloud && usesCloud(cfg),
    accountId: account?.id || null,
    desktop,
    desktopOnly: cfg.desktopOnly,
    cloudFallback: cfg.cloudFallback,
    secretStore: secrets.kind,
    spaceId: cfg.spaceId,
    spaces,
    last: s.last?.[opts.client] ?? null,
    lastSaves: s.lastSaves?.[opts.client] ?? null,
    connecting: connecting
      ? {
          userCode: connecting.userCode,
          verificationUri: connecting.verificationUri,
          expiresAt: connecting.expiresAt,
          ...(connecting.error ? { error: connecting.error } : {}),
          ...(connecting.browserUrl ? { browserUrl: connecting.browserUrl } : {}),
        }
      : null,
    budgetMs: cfg.budgetMs,
    maxTokens: cfg.maxTokens,
    maxChars: cfg.maxChars,
    configDir: cfg.dir,
  };
}
