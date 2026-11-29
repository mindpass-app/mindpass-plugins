/**
 * @mindpass/sdk — "Connect with MindPass" for third-party apps (SPEC 4.5).
 *
 *   const mp = new MindPass({ clientId, redirectUri });
 *   await mp.connect();                         // redirects to MindPass; returns after handleRedirect()
 *   const { context, version } = await mp.getContext({ spaceId, query });
 *   const again = await mp.getContext({ spaceId, query, ifVersion: version }); // again.unchanged === true
 *   await mp.saveMemory({ spaceId, content });  // lands as a suggestion the user approves
 *   await mp.propose([{ spaceId, content, reason, category: 'decision', confidence: 'high' }]); // up to 20 at once
 *   const review = await mp.reviewCandidates({ spaceId });                 // duplicates, conflicts, past review dates
 *   const { skills } = await mp.listSkills();
 *   const { hits } = await mp.search({ spaceId, query: 'renewal date' });   // memories and file pages
 *   const page = await mp.readArtifact({ artifactId: hits[0].id, page: hits[0].page });
 *   const latest = await mp.getHandoff({ spaceId });                        // the newest handoff you may read
 *
 * Where there is no browser on the machine (a remote dev box, a container, a job someone started):
 *
 *   const mp = new MindPass({ clientId, storage });
 *   const account = await mp.connectWithCode({ onCode: ({ userCode, verificationUri }) => console.log(`Open ${verificationUri} and enter ${userCode}`) });
 *   // Print the account ID. Trust the connection only if you saw "Connected" on that page yourself
 *   // and the ID shown there is this one (see connectWithCode).
 *   console.log(`Connected to MindPass account ${account?.accountId} (${account?.spaceCountAvailable ? account.spaceCount : 'write-only, no'} Spaces)`);
 *
 * OAuth 2.1 authorization code + PKCE (S256) against api.mindpass.app, resource mcp.mindpass.app;
 * or the device authorization grant (RFC 8628) with connectWithCode. Either way the result is the
 * same kind of grant: limited to the Spaces the user chose, expiring, and revocable by the user in
 * Connected Apps. There are no API keys or personal access tokens.
 * Calls go to the same MCP endpoint as AI apps, with the same scopes and rules.
 *
 * Retries. A call that only reads (RETRYABLE_TOOLS) is sent again after HTTP 429, a 5xx or a
 * network failure: up to `maxRetries` more times, waiting with capped exponential back-off and
 * jitter, and at least as long as the server's Retry-After. A call that writes (saveMemory,
 * propose, createHandoff) is never sent again by the SDK: the server has no idempotency key for them, so a
 * second send after an unclear failure could store the same thing twice. Their errors carry
 * `status` and `retryAfterMs`, and the caller decides.
 */

export type MindPassScope = 'read:context' | 'write:memory' | 'read:skills';

export interface MindPassOptions {
  clientId: string;
  /** Needed for connect() in a browser. Not used by connectWithCode(). */
  redirectUri?: string;
  scopes?: MindPassScope[];
  /** Where tokens live. Defaults to sessionStorage in browsers, memory elsewhere. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  issuer?: string;
  resource?: string;
  fetch?: typeof fetch;
  /** How many more times a read is sent after 429, 5xx or a network failure. Default 3; 0 turns retries off. */
  maxRetries?: number;
  /** The longest the SDK waits before one retry, Retry-After included. A longer Retry-After is not waited out: the error is thrown. Default 60,000 ms. */
  maxRetryDelayMs?: number;
  /** Waits `ms`. For tests. */
  sleep?: (ms: number) => Promise<void>;
  /** A number in [0, 1) for jitter. For tests. */
  random?: () => number;
}

interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
}

export type ContextSection = 'rules' | 'skills' | 'files' | 'memories';
export type SectionCounts = Record<ContextSection, number>;

export interface ContextResult {
  /** The context text. Empty when `unchanged` is true. */
  context: string;
  /** True when `ifVersion` still matched: nothing you would receive has changed. */
  unchanged: boolean;
  /** Pass as `ifVersion` on the next call with the same arguments. */
  version: string;
  /** Estimated tokens of `context` (UTF-8 bytes / 4, rounded up). Never more than `maxTokens`. Absent when unchanged. */
  token_estimate?: number;
  /** Items in `context`, per section. Absent when unchanged. */
  included?: SectionCounts;
  /** Items that did not fit, per section. Ask again with a larger `maxTokens` or fewer `sections`. Absent when unchanged. */
  dropped?: SectionCounts;
}

export interface SkillResult {
  id: string;
  /** Absent when `unchanged` is true. */
  name?: string;
  shortcut?: string;
  /** The skill's instructions. Empty when `unchanged` is true. */
  instructions: string;
  unchanged: boolean;
  version: string;
}

export interface SearchHit {
  kind: 'memory' | 'file';
  /** The memory's id (usable as `replacesMemoryId`) or the file's id (for `readArtifact`). */
  id: string;
  /** File hits: the page that holds the match. */
  page?: number;
  /** A memory hit: the memory, or a part of it around the match. A file hit: "<filename>: <snippet>". */
  text: string;
}

export interface SearchResult {
  /** The hit lines as MindPass sent them. */
  text: string;
  hits: SearchHit[];
  /** Hits among the best `limit` that did not fit `maxTokens`. */
  dropped: number;
  /** True when more than `limit` items match. */
  more: boolean;
  /** Files of the Space that have text but could not be searched. */
  unsearchedFiles: number;
  /** Ids of those files (the newest few), to read by page with `readArtifact`. */
  unsearchedFileIds: string[];
}

export interface ArtifactPage {
  id: string;
  filename: string;
  /** False when the file has no readable text; `text` then says so. */
  readable: boolean;
  text: string;
  page?: number;
  pages?: number;
}

export interface HandoffSaved {
  handoff_id: string;
  /** `held`: stored, but no other app can read it until the Space owner allows it. */
  status: 'saved' | 'held';
  waiting_for?: 'policy_choice' | 'approval';
  readable_by_other_apps: boolean;
  /** The sentence MindPass answered with. */
  message: string;
}

/** What an app may say about a suggestion (the server's fixed lists). */
export type SuggestionCategory = 'preference' | 'profile' | 'project' | 'decision' | 'constraint' | 'instruction' | 'fact' | 'other';
export type SuggestionConfidence = 'low' | 'medium' | 'high';

/** One memory for propose(). */
export interface ProposedMemory {
  spaceId: string;
  content: string;
  /** The id of the memory this one updates. */
  replacesMemoryId?: string;
  /** Why it is worth keeping, shown to the user next to it (at most 300 characters). */
  reason?: string;
  category?: SuggestionCategory;
  confidence?: SuggestionConfidence;
}

/** The outcome of one item of propose(), in the order sent. */
export interface ProposeItemResult {
  index: number;
  saved: boolean;
  memory_id: string | null;
  /** `suggested`: waiting for the user's approval in MindPass. */
  status: 'suggested' | 'active' | null;
  /** Why it was not saved: PLAN_LIMIT, RATE_LIMITED, NOT_FOUND (no such Space for this app), VALIDATION, ... */
  error: string | null;
}

export interface ProposeResult {
  saved: number;
  not_saved: number;
  items: ProposeItemResult[];
  /** One line per item, as MindPass answered. */
  message: string;
}

export type ReviewCandidateKind = 'exact_duplicate' | 'near_duplicate' | 'possible_conflict' | 'past_review_date';

/**
 * What reviewCandidates() returns (mindpass_review_candidates). MindPass finds the candidates with
 * fixed rules, no model; your app (or the user's AI) judges them and answers with propose().
 */
export interface ReviewCandidatesResult {
  /** Candidates listed in `text`. */
  count: number;
  /** Candidates found that did not fit `maxTokens`. Ask again with a larger budget to see them. */
  dropped: number;
  /** Memories looked at. */
  scanned: number;
  /** True when the Space has more memories than one call looks at. */
  more?: boolean;
  /** Each candidate's kind and the memories involved, in the order of `text`. */
  candidates: { kind: ReviewCandidateKind; memory_ids: string[] }[];
  /** The candidates as MindPass wrote them: per candidate a line with its kind, ids and why, then each memory's text. */
  text: string;
}

export interface HandoffResult {
  /** False when `spaceId` was given and the Space has no handoff you may read. */
  found: boolean;
  /** The handoff's bullets with the Space's context, as one text. Empty when not found. */
  context: string;
  handoff_id: string | null;
  space_id: string;
  written_by?: 'user' | 'app';
  written_by_client_id?: string | null;
  token_estimate?: number;
  included?: SectionCounts;
  dropped?: SectionCounts;
  bullets_dropped?: number;
}

export class MindPassError extends Error {
  /** The HTTP status, when the error came from a response. */
  readonly status?: number;
  /** How long the server asked callers to wait (Retry-After), in milliseconds. */
  readonly retryAfterMs?: number;
  constructor(
    readonly code: string,
    message: string,
    extra: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = 'MindPassError';
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
  }
}

/* ---------- connecting with a code (device authorization grant, RFC 8628) ---------- */

/** What to show the person: the code, and where to enter it. */
export interface DeviceCodePrompt {
  /** For example "WDJB-MJHT". */
  userCode: string;
  /** The page to open, on any device with a browser. The code is always typed there: no link carries it. */
  verificationUri: string;
  /** When the code stops working (ms since the epoch). */
  expiresAt: number;
}

export interface ConnectWithCodeOptions {
  /** Called once with the code to display. Polling starts when it returns. */
  onCode: (prompt: DeviceCodePrompt) => void | Promise<void>;
  /** Stops waiting; connectWithCode then rejects with code "aborted". */
  signal?: AbortSignal;
}

/**
 * Which MindPass Account an app is connected to. Whoever enters the code decides that, so after
 * connecting with a code print `accountId` for the person running the app, and tell them to trust
 * the connection only if (1) they themselves saw "Connected" on the MindPass page, and (2) the
 * account ID shown there is exactly this one. If either is not so, someone else entered the code:
 * the app is connected to THEIR account, and anything it saves goes to them.
 *
 * `accountLabel` is not evidence of anything: it is a name the owner chose and is the same default
 * ("Personal") for most accounts, an attacker's included. Compare the ID. Never an email here.
 */
export interface ConnectedAccount {
  accountId: string;
  /** The label the owner gave the Account. The same default for most accounts: do not show it as proof of whose account this is. */
  accountLabel: string | null;
  /** How many Spaces the app was given. 0 when the server does not say (see `spaceCountAvailable`). */
  spaceCount: number;
  /**
   * Whether the server gave the count. The count is only given to a token that may read
   * (`read:context`), so for an app connected for writing only this is false and `spaceCount` is 0
   * without meaning "no Spaces". Always set by this SDK; optional so existing code that builds a
   * ConnectedAccount itself still compiles.
   */
  spaceCountAvailable?: boolean;
  scopes: string[];
}

/**
 * A number of seconds from a server response, whatever it sent: a missing, non-numeric, negative
 * or absurd value becomes `fallback` or is clamped to [min, max], so a bad `interval` cannot make
 * a zero-delay loop and a bad `expires_in` cannot make a wait that never ends.
 */
export function seconds(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}

/** Added to every poll interval, so a poll never arrives early. */
const POLL_MARGIN_MS = 250;
/** The longest wait between polls after connection problems. */
const POLL_MAX_WAIT_MS = 60_000;

/* ---------- retry rules ---------- */

/**
 * Tools that only read, so sending the same call again is safe. mindpass_save_memory,
 * mindpass_propose and mindpass_create_handoff are not here: each send creates a new suggestion or handoff, and the
 * server offers no idempotency key, so the SDK never repeats them.
 */
export const RETRYABLE_TOOLS: ReadonlySet<string> = new Set([
  'mindpass_list_spaces',
  'mindpass_get_context',
  'mindpass_list_skills',
  'mindpass_get_skill',
  'mindpass_read_artifact',
  'mindpass_get_handoff',
  'mindpass_search',
  'mindpass_review_candidates',
]);

const RETRY_BASE_MS = 500;
const RETRY_CAP_MS = 8_000;

/** Retry-After as milliseconds from now: delta-seconds or an HTTP date. Null when absent or unreadable. */
export function retryAfterMs(res: Pick<Response, 'headers'>, now = Date.now()): number | null {
  const raw = res.headers.get('Retry-After')?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * The wait before retry number `attempt` (0 for the first): exponential (500 ms, 1 s, 2 s, ...)
 * capped at 8 s, with "equal jitter": half of it fixed, half random, so clients that failed
 * together do not retry together.
 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: unknown;
  error?: string;
  error_description?: string;
  interval?: unknown;
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    return {} as T;
  }
}

const KEY = 'mindpass.sdk';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const verifier = base64url(raw);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

export class MindPass {
  private readonly issuer: string;
  private readonly resource: string;
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  private readonly f: typeof fetch;
  private readonly maxRetries: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  /** The refresh in flight, shared by every call that needs it. */
  private refreshing: Promise<Tokens> | null = null;
  private rpcId = 0;

  constructor(private readonly o: MindPassOptions) {
    this.issuer = o.issuer ?? 'https://api.mindpass.app';
    this.resource = o.resource ?? 'https://mcp.mindpass.app/';
    this.storage = o.storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : memoryStorage());
    this.f = o.fetch ?? fetch.bind(globalThis);
    this.maxRetries = Math.max(0, o.maxRetries ?? 3);
    this.maxRetryDelayMs = o.maxRetryDelayMs ?? 60_000;
    this.sleep = o.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = o.random ?? Math.random;
  }

  get connected(): boolean {
    return this.tokens() !== null;
  }

  /** Builds the authorize URL and stores the PKCE verifier and state. */
  async authorizeUrl(): Promise<string> {
    const redirectUri = this.redirectUri();
    const { verifier, challenge } = await pkcePair();
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    this.storage.setItem(`${KEY}.pkce`, JSON.stringify({ verifier, state }));
    const u = new URL(`${this.issuer}/authorize`);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.o.clientId,
      redirect_uri: redirectUri,
      scope: this.scope(),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: this.resource,
    }).toString();
    return u.toString();
  }

  private redirectUri(): string {
    if (!this.o.redirectUri) throw new MindPassError('invalid_request', 'Set redirectUri to connect through the browser, or use connectWithCode().');
    return this.o.redirectUri;
  }

  private scope(): string {
    return [...(this.o.scopes ?? ['read:context', 'write:memory', 'read:skills']), 'offline_access'].join(' ');
  }

  /**
   * In a browser: sends it to MindPass, where the user picks an Account and Spaces. Where there is
   * no browser: connects with a code when `onCode` is given (see connectWithCode), and otherwise
   * rejects with NO_BROWSER.
   */
  async connect(o: Partial<ConnectWithCodeOptions> = {}): Promise<void> {
    if (typeof window === 'undefined') {
      if (o.onCode) {
        await this.connectWithCode({ onCode: o.onCode, signal: o.signal });
        return;
      }
      throw new MindPassError('NO_BROWSER', 'There is no browser here. Call connectWithCode({ onCode }) to connect with a code instead.');
    }
    window.location.assign(await this.authorizeUrl());
  }

  /* ---------- connecting with a code (device authorization grant, RFC 8628) ---------- */

  /**
   * Connects from a machine with no browser. Asks MindPass for a code, hands it to `onCode` to
   * show the person (who opens the page on any device, signs in, enters the code and chooses the
   * Account, Spaces and permissions), then waits. Resolves once they approve and the tokens are
   * stored. Rejects with code `access_denied` if they refuse, `expired_token` if the code runs out
   * (10 minutes), `aborted` if `signal` fires, or the server's error for anything else.
   *
   * Returns which Account the app was connected to (null if MindPass could not be asked). Print
   * its `accountId` for whoever runs the app and have them compare it with the account ID the
   * MindPass page showed them after they pressed Connect: the person who entered the code decides
   * which account that is. If they did not see that page say "Connected", or the IDs differ, the
   * connection is someone else's and must not be used. `connection()` returns the same later.
   *
   * Polls no faster than the server's `interval`, adds 5 seconds on every `slow_down` (RFC 8628
   * 3.5), and doubles the wait (to at most a minute) after a 429, a 5xx or a connection failure.
   * Only start this when a person asked to connect; show the code only to them.
   */
  async connectWithCode(o: ConnectWithCodeOptions): Promise<ConnectedAccount | null> {
    const started = await this.f(`${this.issuer}/oauth/device_authorization`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.o.clientId, scope: this.scope(), resource: this.resource }).toString(),
    });
    const codes = await readJson<{
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: unknown;
      interval?: unknown;
      error?: string;
      error_description?: string;
    }>(started);
    if (!started.ok || !codes.device_code || !codes.user_code || !codes.verification_uri) {
      throw new MindPassError(codes.error ?? 'device_error', codes.error_description ?? 'Could not start connecting with a code', {
        status: started.status,
        retryAfterMs: retryAfterMs(started) ?? undefined,
      });
    }
    // Ten minutes when the server does not say, and never more than half an hour.
    const expiresAt = Date.now() + seconds(codes.expires_in, 600, 0, 1800) * 1000;
    await o.onCode({ userCode: codes.user_code, verificationUri: codes.verification_uri, expiresAt });

    // RFC 8628 3.2: 5 seconds when the server names no interval. Never under a second.
    let interval = seconds(codes.interval, 5, 1, 300) * 1000;
    let wait = interval;
    for (;;) {
      await this.pause(wait + POLL_MARGIN_MS, o.signal);
      if (Date.now() >= expiresAt) throw new MindPassError('expired_token', 'The code expired before it was approved. Start again.');
      let res: Response;
      try {
        res = await this.f(`${this.issuer}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: codes.device_code, client_id: this.o.clientId }).toString(),
        });
      } catch {
        // A connection problem: poll less often (RFC 8628 3.5).
        wait = Math.min(Math.max(wait * 2, interval), POLL_MAX_WAIT_MS);
        continue;
      }
      const body = await readJson<TokenResponse>(res);
      if (res.ok && body.access_token) {
        this.storeTokens(body, null);
        return this.connection().catch(() => null);
      }
      if (body.error === 'authorization_pending') {
        wait = interval;
      } else if (body.error === 'slow_down') {
        // For this and every later poll.
        interval = Math.max(interval + 5000, seconds(body.interval, 0, 0, 300) * 1000);
        wait = Math.max(interval, retryAfterMs(res) ?? 0);
      } else if (res.status === 429 || res.status >= 500) {
        wait = Math.min(Math.max(wait * 2, interval, retryAfterMs(res) ?? 0), POLL_MAX_WAIT_MS);
      } else {
        // access_denied, expired_token, or anything else: polling is over.
        throw new MindPassError(body.error ?? 'device_error', body.error_description ?? 'Could not connect to MindPass', { status: res.status });
      }
    }
  }

  /** Waits, or rejects as soon as the signal fires. */
  private async pause(ms: number, signal?: AbortSignal): Promise<void> {
    const aborted = () => new MindPassError('aborted', 'Connecting was cancelled');
    if (signal?.aborted) throw aborted();
    if (!signal) return this.sleep(ms);
    let stop!: () => void;
    const fired = new Promise<never>((_, reject) => {
      stop = () => reject(aborted());
      signal.addEventListener('abort', stop, { once: true });
    });
    try {
      await Promise.race([this.sleep(ms), fired]);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  /** Call on your redirect page. Returns false when the URL is not a MindPass callback. */
  async handleRedirect(url: string = typeof window !== 'undefined' ? window.location.href : ''): Promise<boolean> {
    const u = new URL(url);
    const code = u.searchParams.get('code');
    const error = u.searchParams.get('error');
    const saved = JSON.parse(this.storage.getItem(`${KEY}.pkce`) ?? 'null') as { verifier: string; state: string } | null;
    if (error) throw new MindPassError(error, u.searchParams.get('error_description') ?? 'The user did not connect');
    if (!code || !saved) return false;
    if (u.searchParams.get('state') !== saved.state) throw new MindPassError('invalid_state', 'State mismatch');
    if (u.searchParams.has('iss') && u.searchParams.get('iss') !== this.issuer) throw new MindPassError('invalid_issuer', 'Unexpected issuer');
    this.storage.removeItem(`${KEY}.pkce`);
    await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri(), code_verifier: saved.verifier }, null);
    return true;
  }

  disconnect(): void {
    this.storage.removeItem(`${KEY}.tokens`);
  }

  private tokens(): Tokens | null {
    return JSON.parse(this.storage.getItem(`${KEY}.tokens`) ?? 'null') as Tokens | null;
  }

  /* ---------- tokens and refresh ---------- */

  /**
   * Stores a token response. A refresh response may leave out `refresh_token` (RFC 6749 6: the
   * server "MAY issue a new refresh token"); the one already held then stays in use.
   */
  private storeTokens(body: TokenResponse, previous: Tokens | null): Tokens {
    const t: Tokens = {
      access_token: body.access_token!,
      refresh_token: body.refresh_token ?? previous?.refresh_token,
      expires_at: Date.now() + seconds(body.expires_in, 3600, 0, 366 * 24 * 3600) * 1000,
    };
    this.storage.setItem(`${KEY}.tokens`, JSON.stringify(t));
    return t;
  }

  /**
   * One token request. `previous` is the stored tokens when this is a refresh. The stored tokens
   * are dropped only when the authorization server itself says the grant or the client is no
   * longer good (`invalid_grant`, `invalid_client`). Anything else (a 429, a 5xx, a network
   * failure, a 403 from a firewall, a captive portal's page, a 200 that is not a token response)
   * says nothing about the grant, so the tokens are kept and the error is thrown.
   */
  private async tokenRequest(params: Record<string, string>, previous: Tokens | null): Promise<Tokens> {
    const refresh = params.grant_type === 'refresh_token';
    // A refresh can be sent again: the server still accepts the previous refresh token once after
    // a rotation. An authorization code cannot.
    const res = await this.send(refresh, () =>
      this.f(`${this.issuer}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...params, client_id: this.o.clientId, resource: this.resource }).toString(),
      }),
    );
    const body = await readJson<TokenResponse>(res);
    if (res.status === 429 || res.status >= 500) {
      throw new MindPassError(res.status === 429 ? 'rate_limited' : 'server_error', body.error_description ?? 'MindPass is not available right now. Try again shortly.', {
        status: res.status,
        retryAfterMs: retryAfterMs(res) ?? undefined,
      });
    }
    if (!res.ok || !body.access_token) {
      if (body.error === 'invalid_grant' || body.error === 'invalid_client') this.disconnect();
      throw new MindPassError(body.error ?? 'token_error', body.error_description ?? 'Could not connect to MindPass', { status: res.status });
    }
    return this.storeTokens(body, previous);
  }

  /** The access token to send; refreshed first when it is about to expire, or when `force` (it was just refused). */
  private async accessToken(force = false): Promise<string> {
    const t = this.tokens();
    if (!t) throw new MindPassError('not_connected', 'Connect with MindPass first');
    if (!force && t.expires_at - 60_000 >= Date.now()) return t.access_token;
    if (!t.refresh_token) throw new MindPassError('not_connected', 'Connect with MindPass again');
    // One refresh at a time: calls made together share it, so a rotated refresh token is never
    // presented twice.
    this.refreshing ??= this.tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token }, t).finally(() => {
      this.refreshing = null;
    });
    return (await this.refreshing).access_token;
  }

  /**
   * A request that carries the access token. A 401 is answered by refreshing once and sending the
   * request once more (a 401 means it was refused before anything was done, so this is safe for
   * writes too). The stored tokens are not dropped here: only a refresh the server refuses with
   * `invalid_grant` or `invalid_client` does that (tokenRequest).
   */
  private async authed(retryable: boolean, make: (token: string) => Promise<Response>): Promise<Response> {
    const res = await this.send(retryable, async () => make(await this.accessToken()));
    if (res.status !== 401 || !this.tokens()?.refresh_token) return res;
    const token = await this.accessToken(true);
    return this.send(retryable, () => make(token));
  }

  /* ---------- which account ---------- */

  /**
   * Which Account this app is connected to, and how many Spaces it was given. Print it after
   * connecting with a code (connectWithCode returns it too).
   */
  async connection(): Promise<ConnectedAccount> {
    const res = await this.authed(true, (token) => this.f(`${this.issuer}/oauth/connection`, { method: 'GET', headers: { Authorization: `Bearer ${token}` } }));
    const body = await readJson<{ account_id?: string; account_label?: string | null; space_count?: number; scopes?: string[]; error?: string }>(res);
    if (!res.ok || typeof body.account_id !== 'string') {
      throw new MindPassError(res.status === 401 ? 'not_connected' : (body.error ?? 'connection_error'), 'Could not read which account is connected', { status: res.status });
    }
    return {
      accountId: body.account_id,
      accountLabel: typeof body.account_label === 'string' ? body.account_label : null,
      spaceCount: typeof body.space_count === 'number' ? body.space_count : 0,
      spaceCountAvailable: typeof body.space_count === 'number',
      scopes: Array.isArray(body.scopes) ? body.scopes.filter((x): x is string => typeof x === 'string') : [],
    };
  }

  /* ---------- retry with back-off ---------- */

  /**
   * Sends a request, and when `retryable`, sends it again after a 429, a 5xx or a network failure:
   * up to `maxRetries` more times, waiting backoffMs() or the server's Retry-After, whichever is
   * longer. A Retry-After beyond `maxRetryDelayMs` is not waited out. Returns the last response;
   * the caller turns a 429 or 5xx that is still there into an error. Throws `network_error` when no
   * response ever came.
   */
  private async send(retryable: boolean, make: () => Promise<Response>): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await make();
      } catch (e) {
        if (e instanceof MindPassError) throw e;
      }
      if (res && res.status !== 429 && res.status < 500) return res;
      const asked = res ? retryAfterMs(res) : null;
      if (!retryable || attempt >= this.maxRetries || (asked !== null && asked > this.maxRetryDelayMs)) {
        if (res) return res;
        throw new MindPassError('network_error', retryable ? 'Could not reach MindPass' : 'Could not reach MindPass. The request may or may not have been received.');
      }
      await this.sleep(Math.min(Math.max(asked ?? 0, backoffMs(attempt, this.random)), this.maxRetryDelayMs));
    }
  }

  /**
   * One tools/call. A list tool answers with `structuredContent`. A tool whose answer is text sends
   * it once, as the first content block, with a second block holding its JSON details.
   */
  private async tool<T>(name: string, args: Record<string, unknown>): Promise<{ text: string; data: T }> {
    const payload = JSON.stringify({ jsonrpc: '2.0', id: ++this.rpcId, method: 'tools/call', params: { name, arguments: args } });
    // Reads are sent again after 429, 5xx or a network failure; writes never are (RETRYABLE_TOOLS).
    const res = await this.authed(RETRYABLE_TOOLS.has(name), (token) =>
      this.f(this.resource, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'X-MindPass-Client': 'sdk',
        },
        body: payload,
      }),
    );
    if (res.status === 401) {
      // Still refused after a refresh (or there was nothing to refresh with). The tokens stay: a
      // refresh the server refuses is what drops them.
      throw new MindPassError('not_connected', 'MindPass refused this app. Connect with MindPass again.', { status: 401 });
    }
    const body = await readJson<{
      result?: { isError?: boolean; structuredContent?: T; content?: { text: string }[] };
      error?: { message: string };
    }>(res);
    if (res.status === 429 || res.status >= 500) {
      throw new MindPassError(res.status === 429 ? 'rate_limited' : 'server_error', body.error?.message ?? 'MindPass is not available right now', {
        status: res.status,
        retryAfterMs: retryAfterMs(res) ?? undefined,
      });
    }
    if (body.error) throw new MindPassError('rpc_error', body.error.message);
    const blocks = body.result?.content ?? [];
    if (body.result?.isError) throw new MindPassError('tool_error', blocks[0]?.text ?? 'Failed');
    if (body.result?.structuredContent !== undefined) return { text: '', data: body.result.structuredContent };
    try {
      return { text: blocks[0]?.text ?? '', data: (blocks.length > 1 ? JSON.parse(blocks[blocks.length - 1]!.text) : {}) as T };
    } catch {
      throw new MindPassError('bad_response', 'MindPass sent an answer this SDK version cannot read');
    }
  }

  async listSpaces() {
    return (await this.tool<{ spaces: { id: string; name: string }[]; /** The Space the user marked as this app's default, when there is one. */ default_space_id?: string }>('mindpass_list_spaces', {})).data;
  }
  /**
   * `maxTokens` caps the whole text (default 1,200). `sections` picks what to include (default all).
   * With `ifVersion` set to an earlier result's `version`, an unchanged context comes back as
   * `{ unchanged: true, context: '' }`.
   */
  async getContext(
    a: ({ spaceId: string; bundleId?: never } | { bundleId: string; spaceId?: never }) & { query?: string; maxTokens?: number; sections?: ContextSection[]; ifVersion?: string },
  ): Promise<ContextResult> {
    // A collection (bundle_id) is compiled across its Spaces that this app may read (SPEC 13 ADR-5).
    const r = await this.tool<Omit<ContextResult, 'context' | 'unchanged'> & { unchanged?: boolean }>('mindpass_get_context', {
      ...(a.bundleId ? { bundle_id: a.bundleId } : { space_id: a.spaceId }),
      ...(a.query ? { query: a.query } : {}),
      ...(a.maxTokens ? { max_tokens: a.maxTokens } : {}),
      ...(a.sections ? { sections: a.sections } : {}),
      ...(a.ifVersion ? { if_version: a.ifVersion } : {}),
    });
    const unchanged = r.data.unchanged === true;
    return { ...r.data, unchanged, context: unchanged ? '' : r.text };
  }
  /** Lands as a suggestion; the user approves it in MindPass before any AI sees it. */
  async saveMemory(a: { spaceId: string; content: string; replacesMemoryId?: string }) {
    const r = await this.tool<{ memory_id: string; status: 'suggested' }>('mindpass_save_memory', {
      space_id: a.spaceId,
      content: a.content,
      ...(a.replacesMemoryId ? { replaces_memory_id: a.replacesMemoryId } : {}),
    });
    return r.data;
  }
  /**
   * Suggests up to 20 memories in one call (mindpass_propose). Each lands as a suggestion the user
   * approves in MindPass. One item that cannot be saved does not stop the others: `items` says,
   * per item, whether it was saved and if not why. Never sent again by the SDK (it writes).
   * Needs a MindPass that offers mindpass_propose; one that does not answers "Unknown tool".
   */
  async propose(items: ProposedMemory[]): Promise<ProposeResult> {
    const r = await this.tool<Omit<ProposeResult, 'message'>>('mindpass_propose', {
      items: items.map((i) => ({
        space_id: i.spaceId,
        content: i.content,
        ...(i.replacesMemoryId ? { replaces_memory_id: i.replacesMemoryId } : {}),
        ...(i.reason ? { reason: i.reason } : {}),
        ...(i.category ? { category: i.category } : {}),
        ...(i.confidence ? { confidence: i.confidence } : {}),
      })),
    });
    return { ...r.data, message: r.text };
  }
  /**
   * Upkeep candidates for one Space (mindpass_review_candidates, `read:context`): exact and near
   * duplicates, possible conflicts and memories past their review date. Only reads, so it is sent
   * again after a 429, a 5xx or a network failure like the other reads. Answer a candidate with
   * propose() (a replacement with `replacesMemoryId`, or a merged text) or by telling the user.
   * Needs a MindPass that offers mindpass_review_candidates; one that does not answers "Unknown tool".
   */
  async reviewCandidates(a: { spaceId: string; kinds?: ReviewCandidateKind[]; maxTokens?: number }): Promise<ReviewCandidatesResult> {
    const r = await this.tool<Partial<Omit<ReviewCandidatesResult, 'text'>>>('mindpass_review_candidates', {
      space_id: a.spaceId,
      ...(a.kinds ? { kinds: a.kinds } : {}),
      ...(a.maxTokens !== undefined ? { max_tokens: a.maxTokens } : {}),
    });
    return { count: 0, dropped: 0, scanned: 0, candidates: [], ...r.data, text: r.text };
  }
  async listSkills(a: { spaceId?: string } = {}) {
    const r = await this.tool<{ skills: { id: string; name: string; shortcut: string; space_id: string | null }[] }>(
      'mindpass_list_skills',
      a.spaceId ? { space_id: a.spaceId } : {},
    );
    return r.data;
  }
  async getSkill(a: { shortcut?: string; skillId?: string; ifVersion?: string }): Promise<SkillResult> {
    const r = await this.tool<Omit<SkillResult, 'instructions' | 'unchanged'> & { unchanged?: boolean }>('mindpass_get_skill', {
      ...(a.shortcut ? { shortcut: a.shortcut } : {}),
      ...(a.skillId ? { skill_id: a.skillId } : {}),
      ...(a.ifVersion ? { if_version: a.ifVersion } : {}),
    });
    const unchanged = r.data.unchanged === true;
    return { ...r.data, unchanged, instructions: unchanged ? '' : r.text };
  }
  /**
   * Finds memories and file pages of a Space that contain words of `query` (at least 3 letters or
   * digits each). `in` limits it to one kind; `limit` defaults to 5 (at most 20); `maxTokens` caps
   * the returned text (default 600).
   */
  async search(a: { spaceId: string; query: string; in?: 'memories' | 'files'; limit?: number; maxTokens?: number }): Promise<SearchResult> {
    const r = await this.tool<{ hits: number; dropped: number; more?: boolean; unsearched_files?: number }>('mindpass_search', {
      space_id: a.spaceId,
      query: a.query,
      ...(a.in ? { in: a.in } : {}),
      ...(a.limit ? { limit: a.limit } : {}),
      ...(a.maxTokens ? { max_tokens: a.maxTokens } : {}),
    });
    const hits: SearchHit[] = [];
    for (const line of r.text.split('\n')) {
      const m = /^memory (\S+): (.*)$/.exec(line);
      const f = m ? null : /^file (\S+) page (\d+) (.*)$/.exec(line);
      if (m) hits.push({ kind: 'memory', id: m[1]!, text: m[2]! });
      else if (f) hits.push({ kind: 'file', id: f[1]!, page: Number(f[2]), text: f[3]! });
    }
    const notice = r.data.unsearched_files ? (r.text.split('\n').find((l) => l.startsWith('(Not searched: ')) ?? '') : '';
    return {
      text: r.text,
      hits,
      dropped: r.data.dropped ?? 0,
      more: r.data.more === true,
      unsearchedFiles: r.data.unsearched_files ?? 0,
      unsearchedFileIds: notice.match(/\b[0-9A-Z]{26}\b/g) ?? [],
    };
  }
  /** One page of a file's extracted text (page 1 when `page` is omitted). */
  async readArtifact(a: { artifactId: string; page?: number }): Promise<ArtifactPage> {
    const r = await this.tool<{ id: string; filename: string; readable?: boolean; page?: number; pages?: number }>('mindpass_read_artifact', {
      artifact_id: a.artifactId,
      ...(a.page ? { page: a.page } : {}),
    });
    return { ...r.data, readable: r.data.readable !== false, text: r.text };
  }
  /** Saves up to 5 bullets on where the work stands. The Space owner's handoff policy may hold or refuse it; `status` says. */
  async createHandoff(a: { spaceId: string; bullets: string[] }): Promise<HandoffSaved> {
    const r = await this.tool<Omit<HandoffSaved, 'message'>>('mindpass_create_handoff', { space_id: a.spaceId, bullets: a.bullets });
    return { ...r.data, message: r.text };
  }
  /**
   * Loads a handoff with its Space's context: one by `handoffId`, or with `spaceId` the newest one
   * in that Space this app may read (`found: false` when there is none).
   */
  async getHandoff(a: { handoffId: string; spaceId?: string } | { handoffId?: undefined; spaceId: string }): Promise<HandoffResult> {
    const r = await this.tool<Omit<HandoffResult, 'found' | 'context'>>('mindpass_get_handoff', {
      ...(a.handoffId ? { handoff_id: a.handoffId } : {}),
      ...(a.spaceId ? { space_id: a.spaceId } : {}),
    });
    const found = typeof r.data.handoff_id === 'string';
    return { ...r.data, found, context: found ? r.text : '' };
  }
}
