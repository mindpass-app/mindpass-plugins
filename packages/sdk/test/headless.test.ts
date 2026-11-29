import { describe, expect, it } from 'vitest';
import { MindPass, MindPassError, RETRYABLE_TOOLS, backoffMs, retryAfterMs, seconds } from '../src/index.ts';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

const CODES = {
  device_code: 'DEVICE',
  user_code: 'WDJB-MJHT',
  verification_uri: 'https://app.mindpass.app/device',
  expires_in: 600,
  interval: 5,
};
const oauthError = (error: string, status = 400, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error, ...extra }), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const tokens = (extra: Record<string, unknown> = {}) => Response.json({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, ...extra });
const CONNECTION = { client_id: 'c1', account_id: '01JACCT0000000000000000000', account_label: 'Personal', space_count: 2, scopes: ['read:context', 'write:memory'] };

/** A client whose token endpoint answers each poll with the next entry of `polls`, recording every wait. */
function headless(polls: (Response | Error)[], start: Response = Response.json(CODES), connection: () => Response = () => Response.json(CONNECTION)) {
  const storage = mem();
  const waits: number[] = [];
  const requests: { url: string; body: URLSearchParams }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, body: new URLSearchParams(String(init.body)) });
    if (url.endsWith('/oauth/device_authorization')) return start;
    if (url.endsWith('/oauth/connection')) return connection();
    const next = polls.shift();
    if (!next) throw new Error('unexpected poll');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const mp = new MindPass({ clientId: 'c1', storage, fetch: fakeFetch, sleep: async (ms) => void waits.push(ms), random: () => 0 });
  return { mp, storage, waits, requests };
}

describe('connectWithCode (device authorization grant)', () => {
  it('asks for a code, hands it to onCode, polls at the interval and stores the tokens once approved', async () => {
    const { mp, storage, waits, requests } = headless([oauthError('authorization_pending'), oauthError('authorization_pending'), tokens()]);
    const shown: unknown[] = [];
    const before = Date.now();
    const account = await mp.connectWithCode({ onCode: (p) => void shown.push(p) });
    expect(shown).toHaveLength(1);
    // The code and the page to type it on. Nothing that carries the code in a link.
    expect(Object.keys(shown[0] as object).sort()).toEqual(['expiresAt', 'userCode', 'verificationUri']);
    expect(shown[0]).toMatchObject({ userCode: 'WDJB-MJHT', verificationUri: 'https://app.mindpass.app/device' });
    // Which account was connected, for the host to print.
    expect(account).toEqual({ accountId: '01JACCT0000000000000000000', accountLabel: 'Personal', spaceCount: 2, spaceCountAvailable: true, scopes: ['read:context', 'write:memory'] });
    expect(requests.at(-1)!.url).toBe('https://api.mindpass.app/oauth/connection');
    expect((shown[0] as { expiresAt: number }).expiresAt).toBeGreaterThanOrEqual(before + 600_000);
    expect(requests[0]!.url).toBe('https://api.mindpass.app/oauth/device_authorization');
    expect(Object.fromEntries(requests[0]!.body)).toEqual({ client_id: 'c1', scope: 'read:context write:memory read:skills offline_access', resource: 'https://mcp.mindpass.app/' });
    expect(Object.fromEntries(requests[1]!.body)).toEqual({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'DEVICE', client_id: 'c1' });
    // Never earlier than the interval: 5 s plus a margin, before every poll, the first included.
    expect(waits).toEqual([5250, 5250, 5250]);
    expect(mp.connected).toBe(true);
    expect(JSON.parse(storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'AT', refresh_token: 'RT' });
  });

  it('adds 5 seconds for good on every slow_down, and follows a longer interval the server names', async () => {
    const { mp, waits } = headless([oauthError('slow_down'), oauthError('authorization_pending'), oauthError('slow_down', 400, { interval: 30 }), oauthError('authorization_pending'), tokens()]);
    await mp.connectWithCode({ onCode: () => {} });
    expect(waits).toEqual([5250, 10250, 10250, 30250, 30250]);
  });

  it('uses 5 seconds when the server names no interval', async () => {
    const { mp, waits } = headless([tokens()], Response.json({ ...CODES, interval: undefined }));
    await mp.connectWithCode({ onCode: () => {} });
    expect(waits).toEqual([5250]);
  });

  it('reads interval and expires_in defensively: nonsense never makes a zero-delay loop or an endless wait', async () => {
    expect([seconds('7', 5, 1, 300), seconds(7.5, 5, 1, 300), seconds('abc', 5, 1, 300), seconds(null, 5, 1, 300), seconds(Number.NaN, 5, 1, 300), seconds(Infinity, 5, 1, 300)]).toEqual([7, 7.5, 5, 5, 5, 5]);
    expect([seconds(0, 5, 1, 300), seconds(-10, 5, 1, 300), seconds(1e9, 5, 1, 300), seconds('', 5, 1, 300), seconds({}, 5, 1, 300)]).toEqual([1, 1, 300, 5, 5]);
    for (const [interval, firstWait] of [['abc', 5250], [0, 1250], [-3, 1250], [null, 5250], ['2', 2250], [1e9, 300_250]] as const) {
      const { mp, waits } = headless([oauthError('authorization_pending'), tokens()], Response.json({ ...CODES, interval }));
      await mp.connectWithCode({ onCode: () => {} });
      expect(waits).toEqual([firstWait, firstWait]);
    }
    // A slow_down whose interval is not a number still adds the 5 seconds.
    const slow = headless([oauthError('slow_down', 400, { interval: 'soon' }), tokens()]);
    await slow.mp.connectWithCode({ onCode: () => {} });
    expect(slow.waits).toEqual([5250, 10250]);
    // expires_in: ten minutes when unreadable, never more than half an hour, and "0" is already over.
    for (const [expires, least, most] of [['never', 599_000, 601_000], [undefined, 599_000, 601_000], [1e12, 1_799_000, 1_801_000], [-5, -1000, 1000]] as const) {
      let expiresAt = 0;
      const h = headless([tokens()], Response.json({ ...CODES, expires_in: expires }));
      const before = Date.now();
      await h.mp.connectWithCode({ onCode: (p) => void (expiresAt = p.expiresAt) }).catch(() => undefined);
      expect(expiresAt - before).toBeGreaterThanOrEqual(least);
      expect(expiresAt - before).toBeLessThanOrEqual(most);
    }
  });

  it('still connects when MindPass cannot say which account: the answer is null, not an error', async () => {
    const { mp } = headless([tokens()], Response.json(CODES), () => new Response('nope', { status: 404 }));
    expect(await mp.connectWithCode({ onCode: () => {} })).toBeNull();
    expect(mp.connected).toBe(true);
  });

  it('backs off, doubling to at most a minute, after 429, 5xx and connection failures, then carries on', async () => {
    const { mp, waits } = headless([
      new Error('connection reset'),
      oauthError('server_error', 503),
      oauthError('invalid_request', 429, {}, { 'Retry-After': '45' }),
      new Error('timeout'),
      new Error('timeout'),
      oauthError('authorization_pending'),
      tokens(),
    ]);
    await mp.connectWithCode({ onCode: () => {} });
    expect(waits).toEqual([5250, 10250, 20250, 45250, 60250, 60250, 5250]);
    expect(mp.connected).toBe(true);
  });

  it('rejects when the owner denies, and when the code expires', async () => {
    const denied = headless([oauthError('authorization_pending'), oauthError('access_denied')]);
    await expect(denied.mp.connectWithCode({ onCode: () => {} })).rejects.toMatchObject({ code: 'access_denied', status: 400 });
    expect(denied.mp.connected).toBe(false);
    const expired = headless([oauthError('expired_token')]);
    await expect(expired.mp.connectWithCode({ onCode: () => {} })).rejects.toMatchObject({ code: 'expired_token' });
    // Past its own deadline it stops without asking again.
    const late = headless([], Response.json({ ...CODES, expires_in: 0 }));
    await expect(late.mp.connectWithCode({ onCode: () => {} })).rejects.toMatchObject({ code: 'expired_token' });
    expect(late.requests).toHaveLength(1);
  });

  it('stops polling on any other error', async () => {
    const { mp, requests } = headless([oauthError('invalid_grant')]);
    await expect(mp.connectWithCode({ onCode: () => {} })).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(requests).toHaveLength(2);
  });

  it('rejects with the server error when no code can be issued, without calling onCode', async () => {
    const { mp } = headless([], oauthError('unauthorized_client', 403, { error_description: 'MindPass has blocked this app, so it cannot connect.' }));
    let called = false;
    await expect(mp.connectWithCode({ onCode: () => void (called = true) })).rejects.toMatchObject({ code: 'unauthorized_client', status: 403, message: 'MindPass has blocked this app, so it cannot connect.' });
    expect(called).toBe(false);
  });

  it('stops when the signal fires', async () => {
    const controller = new AbortController();
    const storage = mem();
    const fakeFetch = (async (url: string) => (url.endsWith('/oauth/device_authorization') ? Response.json(CODES) : oauthError('authorization_pending'))) as unknown as typeof fetch;
    const mp = new MindPass({ clientId: 'c1', storage, fetch: fakeFetch, sleep: () => new Promise(() => {}) });
    const waiting = mp.connectWithCode({ onCode: () => {}, signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await expect(waiting).rejects.toMatchObject({ code: 'aborted' });
  });

  it('connect() without a browser uses the code flow when given onCode, and says how otherwise', async () => {
    const { mp } = headless([tokens()]);
    await expect(mp.connect()).rejects.toMatchObject({ code: 'NO_BROWSER' });
    let code = '';
    await mp.connect({ onCode: (p) => void (code = p.userCode) });
    expect(code).toBe('WDJB-MJHT');
    expect(mp.connected).toBe(true);
    // No redirect URI is needed for the code flow; the browser flow says it needs one.
    await expect(mp.authorizeUrl()).rejects.toBeInstanceOf(MindPassError);
  });
});

/* ---------- refresh ---------- */

const rpc = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result });
const spaces = () => rpc({ content: [{ type: 'text', text: '{}' }], structuredContent: { spaces: [] }, isError: false });
const saved = () => rpc({ content: [{ type: 'text', text: 'Saved as a suggestion.' }, { type: 'text', text: JSON.stringify({ memory_id: 'M', status: 'suggested' }) }], isError: false });

/** A connected client with stored tokens; `handler` answers every request. */
function client(handler: (url: string, init: RequestInit, n: number) => Response | Promise<Response>, stored: Record<string, unknown> = { access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3_600_000 }, opts: Record<string, unknown> = {}) {
  const storage = mem();
  storage.setItem('mindpass.sdk.tokens', JSON.stringify(stored));
  const waits: number[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  }) as unknown as typeof fetch;
  const mp = new MindPass({ clientId: 'c1', storage, fetch: fakeFetch, sleep: async (ms) => void waits.push(ms), random: () => 0, ...opts });
  const tokenCalls = () => calls.filter((c) => c.url.endsWith('/oauth/token'));
  const toolCalls = () => calls.filter((c) => !c.url.endsWith('/oauth/token'));
  return { mp, storage, waits, calls, tokenCalls, toolCalls };
}

const expiredTokens = { access_token: 'OLD', refresh_token: 'RT1', expires_at: Date.now() - 1000 };

describe('refresh', () => {
  it('keeps the stored refresh token when the refresh response has none', async () => {
    let refreshes = 0;
    const c = client((url) => {
      if (!url.endsWith('/oauth/token')) return spaces();
      refreshes++;
      return Response.json({ access_token: `AT${refreshes}`, expires_in: 0 });
    }, expiredTokens);
    await c.mp.listSpaces();
    expect(JSON.parse(c.storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'AT1', refresh_token: 'RT1' });
    // The next call can still refresh, with the token that was kept.
    await c.mp.listSpaces();
    expect(new URLSearchParams(String(c.tokenCalls()[1]!.init.body)).get('refresh_token')).toBe('RT1');
    expect(new Headers(c.toolCalls()[1]!.init.headers).get('Authorization')).toBe('Bearer AT2');
  });

  it('uses a new refresh token when the server rotates it', async () => {
    const c = client((url) => (url.endsWith('/oauth/token') ? Response.json({ access_token: 'AT1', refresh_token: 'RT2', expires_in: 3600 }) : spaces()), expiredTokens);
    await c.mp.listSpaces();
    expect(JSON.parse(c.storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'AT1', refresh_token: 'RT2' });
  });

  it('calls made together share one refresh', async () => {
    const c = client(async (url) => {
      if (!url.endsWith('/oauth/token')) return spaces();
      await new Promise((r) => setTimeout(r, 5));
      return Response.json({ access_token: 'AT1', refresh_token: 'RT2', expires_in: 3600 });
    }, expiredTokens);
    await Promise.all([c.mp.listSpaces(), c.mp.listSpaces(), c.mp.listSkills()]);
    expect(c.tokenCalls()).toHaveLength(1);
    expect(c.toolCalls()).toHaveLength(3);
  });

  it('a refresh the server cannot serve right now is retried, and never costs the stored tokens', async () => {
    let n = 0;
    const flaky = client((url) => {
      if (!url.endsWith('/oauth/token')) return spaces();
      return ++n < 3 ? new Response('upstream', { status: 503 }) : Response.json({ access_token: 'AT1', expires_in: 3600 });
    }, expiredTokens);
    await flaky.mp.listSpaces();
    expect(flaky.tokenCalls()).toHaveLength(3);
    expect(flaky.waits).toEqual([250, 500]);

    const down = client((url) => (url.endsWith('/oauth/token') ? new Response('upstream', { status: 503 }) : spaces()), expiredTokens, { maxRetries: 1 });
    await expect(down.mp.listSpaces()).rejects.toMatchObject({ code: 'server_error', status: 503 });
    expect(down.mp.connected).toBe(true);
    expect(JSON.parse(down.storage.getItem('mindpass.sdk.tokens')!).refresh_token).toBe('RT1');
  });

  it('a refused refresh disconnects', async () => {
    const c = client((url) => (url.endsWith('/oauth/token') ? oauthError('invalid_grant', 400, { error_description: 'This app was disconnected' }) : spaces()), expiredTokens);
    await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: 'invalid_grant', message: 'This app was disconnected' });
    expect(c.mp.connected).toBe(false);
    expect(c.tokenCalls()).toHaveLength(1);
  });
});

/* ---------- retries ---------- */

describe('retry with back-off', () => {
  it('back-off doubles from 500 ms to a cap of 8 s, half of it jitter', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n, () => 0))).toEqual([250, 500, 1000, 2000, 4000, 4000, 4000]);
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n, () => 0.999999))).toEqual([500, 1000, 2000, 4000, 8000, 8000, 8000]);
    for (let i = 0; i < 200; i++) {
      const ms = backoffMs(2);
      expect(ms).toBeGreaterThanOrEqual(1000);
      expect(ms).toBeLessThanOrEqual(2000);
    }
  });

  it('reads Retry-After as seconds or as a date', () => {
    const res = (v?: string) => new Response(null, { headers: v ? { 'Retry-After': v } : {} });
    expect(retryAfterMs(res('60'))).toBe(60_000);
    expect(retryAfterMs(res('0'))).toBe(0);
    expect(retryAfterMs(res('Wed, 21 Oct 2026 07:28:30 GMT'), Date.parse('2026-10-21T07:28:00Z'))).toBe(30_000);
    expect(retryAfterMs(res('Wed, 21 Oct 2026 07:28:00 GMT'), Date.parse('2026-10-21T08:00:00Z'))).toBe(0);
    expect(retryAfterMs(res('soon'))).toBeNull();
    expect(retryAfterMs(res())).toBeNull();
  });

  it('names exactly the tools that only read', () => {
    expect([...RETRYABLE_TOOLS].sort()).toEqual(['mindpass_get_context', 'mindpass_get_handoff', 'mindpass_get_skill', 'mindpass_list_skills', 'mindpass_list_spaces', 'mindpass_read_artifact', 'mindpass_review_candidates', 'mindpass_search']);
    expect(RETRYABLE_TOOLS.has('mindpass_save_memory')).toBe(false);
    expect(RETRYABLE_TOOLS.has('mindpass_create_handoff')).toBe(false);
    expect(RETRYABLE_TOOLS.has('mindpass_propose')).toBe(false);
  });

  it('a read is sent again after 429, 5xx and a network failure, with the same request, and succeeds', async () => {
    const c = client((_url, _init, n) => {
      if (n === 1) return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests' } }), { status: 429 });
      if (n === 2) return new Response('bad gateway', { status: 502 });
      if (n === 3) throw new TypeError('fetch failed');
      return spaces();
    });
    expect(await c.mp.listSpaces()).toEqual({ spaces: [] });
    expect(c.calls).toHaveLength(4);
    expect(c.waits).toEqual([250, 500, 1000]);
    expect(new Set(c.calls.map((x) => String(x.init.body))).size).toBe(1);
  });

  it('waits at least as long as Retry-After', async () => {
    const c = client((_url, _init, n) => (n === 1 ? new Response('{}', { status: 429, headers: { 'Retry-After': '7' } }) : spaces()));
    await c.mp.listSpaces();
    expect(c.waits).toEqual([7000]);
  });

  it('does not wait out a Retry-After longer than the cap: the error is thrown with it', async () => {
    const c = client(() => new Response('{}', { status: 429, headers: { 'Retry-After': '3600' } }));
    await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfterMs: 3_600_000 });
    expect(c.calls).toHaveLength(1);
    expect(c.waits).toEqual([]);
  });

  it('gives up after maxRetries more attempts, and not at all with maxRetries 0', async () => {
    const c = client(() => new Response('down', { status: 500 }));
    await expect(c.mp.getContext({ spaceId: 'S' })).rejects.toMatchObject({ code: 'server_error', status: 500 });
    expect(c.calls).toHaveLength(4);
    const off = client(() => new Response('down', { status: 500 }), undefined, { maxRetries: 0 });
    await expect(off.mp.getContext({ spaceId: 'S' })).rejects.toMatchObject({ code: 'server_error' });
    expect(off.calls).toHaveLength(1);
    const unreachable = client(() => {
      throw new TypeError('fetch failed');
    });
    await expect(unreachable.mp.listSkills()).rejects.toMatchObject({ code: 'network_error' });
    expect(unreachable.calls).toHaveLength(4);
  });

  it('a write is never sent twice: saveMemory and createHandoff surface 429, 5xx and network failures at once', async () => {
    for (const fail of [() => new Response('{}', { status: 429, headers: { 'Retry-After': '2' } }), () => new Response('down', { status: 503 }), () => Promise.reject(new TypeError('fetch failed'))]) {
      const c = client(() => fail());
      await expect(c.mp.saveMemory({ spaceId: 'S', content: 'x' })).rejects.toBeInstanceOf(MindPassError);
      await expect(c.mp.createHandoff({ spaceId: 'S', bullets: ['a'] })).rejects.toBeInstanceOf(MindPassError);
      await expect(c.mp.propose([{ spaceId: 'S', content: 'x' }])).rejects.toBeInstanceOf(MindPassError);
      expect(c.calls).toHaveLength(3);
      expect(c.waits).toEqual([]);
    }
    const limited = client(() => new Response('{}', { status: 429, headers: { 'Retry-After': '2' } }));
    await expect(limited.mp.saveMemory({ spaceId: 'S', content: 'x' })).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 2000 });
    const lost = client(() => Promise.reject(new TypeError('fetch failed')));
    await expect(lost.mp.saveMemory({ spaceId: 'S', content: 'x' })).rejects.toMatchObject({ code: 'network_error', message: expect.stringContaining('may or may not') });
    // And a write that works is sent once.
    const ok = client(() => saved());
    expect(await ok.mp.saveMemory({ spaceId: 'S', content: 'x' })).toEqual({ memory_id: 'M', status: 'suggested' });
    expect(ok.calls).toHaveLength(1);
  });

  it('a 401 from MindPass is answered by one refresh and one more try, for reads and for writes', async () => {
    for (const run of [(mp: MindPass) => mp.listSpaces(), (mp: MindPass) => mp.saveMemory({ spaceId: 'S', content: 'x' })]) {
      const c = client((url, init) => {
        if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 });
        if (new Headers(init.headers).get('Authorization') === 'Bearer AT') return new Response('', { status: 401 });
        return String(init.body).includes('save_memory') ? saved() : spaces();
      });
      await run(c.mp);
      expect(c.tokenCalls()).toHaveLength(1);
      expect(c.toolCalls()).toHaveLength(2);
      expect(c.waits).toEqual([]);
      expect(JSON.parse(c.storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'AT2', refresh_token: 'RT2' });
    }
  });

  it('a 401 that survives the refresh is an error, and the tokens are kept', async () => {
    const c = client((url) => (url.endsWith('/oauth/token') ? Response.json({ access_token: 'AT2', expires_in: 3600 }) : new Response('', { status: 401 })));
    await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: 'not_connected', status: 401 });
    // The call, one refresh, the call again. No more.
    expect(c.toolCalls()).toHaveLength(2);
    expect(c.tokenCalls()).toHaveLength(1);
    expect(c.mp.connected).toBe(true);
    expect(JSON.parse(c.storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'AT2', refresh_token: 'RT' });
  });

  it('a 401 with no refresh token is an error, and nothing is dropped', async () => {
    const c = client(() => new Response('', { status: 401 }), { access_token: 'AT', expires_at: Date.now() + 3_600_000 });
    await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: 'not_connected' });
    expect(c.calls).toHaveLength(1);
    expect(c.mp.connected).toBe(true);
  });

  it('a 401 followed by a refresh the server refuses disconnects', async () => {
    const c = client((url) => (url.endsWith('/oauth/token') ? oauthError('invalid_grant', 400, { error_description: 'This app was disconnected' }) : new Response('', { status: 401 })));
    await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(c.mp.connected).toBe(false);
    expect(c.toolCalls()).toHaveLength(1);
  });
});

describe('stored tokens are dropped only when the server says the grant or client is no longer good', () => {
  const html = (status: number) => new Response('<html>Access denied</html>', { status, headers: { 'Content-Type': 'text/html' } });

  it('kept: a firewall\'s 403, a captive portal\'s 200, a 404, and an OAuth error that is not about the grant', async () => {
    for (const answer of [() => html(403), () => html(200), () => html(404), () => Response.json({ ok: true }), () => oauthError('invalid_request'), () => oauthError('unauthorized_client', 400), () => oauthError('temporarily_unavailable', 400)]) {
      const c = client((url) => (url.endsWith('/oauth/token') ? answer() : spaces()), expiredTokens);
      await expect(c.mp.listSpaces()).rejects.toBeInstanceOf(MindPassError);
      expect(c.mp.connected).toBe(true);
      expect(JSON.parse(c.storage.getItem('mindpass.sdk.tokens')!)).toMatchObject({ access_token: 'OLD', refresh_token: 'RT1' });
      expect(c.toolCalls()).toHaveLength(0);
    }
  });

  it('dropped: invalid_grant and invalid_client', async () => {
    for (const error of ['invalid_grant', 'invalid_client']) {
      const c = client((url) => (url.endsWith('/oauth/token') ? oauthError(error, error === 'invalid_client' ? 401 : 400) : spaces()), expiredTokens);
      await expect(c.mp.listSpaces()).rejects.toMatchObject({ code: error });
      expect(c.mp.connected).toBe(false);
    }
  });

  it('connection() says which account, refreshing once on a 401', async () => {
    const c = client((url, init) => {
      if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'AT2', expires_in: 3600 });
      expect(url).toBe('https://api.mindpass.app/oauth/connection');
      return new Headers(init.headers).get('Authorization') === 'Bearer AT' ? new Response('{"error":"invalid_token"}', { status: 401 }) : Response.json(CONNECTION);
    });
    expect(await c.mp.connection()).toEqual({ accountId: CONNECTION.account_id, accountLabel: 'Personal', spaceCount: 2, spaceCountAvailable: true, scopes: CONNECTION.scopes });
    // A token that may only write is told which account, and not how many Spaces: spaceCount stays
    // a number (0, as before), and spaceCountAvailable says it was not given.
    const { space_count: _count, ...withoutCount } = CONNECTION;
    const writeOnly = client(() => Response.json({ ...withoutCount, scopes: ['write:memory'] }));
    const w = await writeOnly.mp.connection();
    expect(w).toEqual({ accountId: CONNECTION.account_id, accountLabel: 'Personal', spaceCount: 0, spaceCountAvailable: false, scopes: ['write:memory'] });
    // What existing callers wrote still type-checks: spaceCount is a number.
    const total: number = w!.spaceCount + 1;
    expect(total).toBe(1);
    const bad = client(() => Response.json({ something: 'else' }));
    await expect(bad.mp.connection()).rejects.toMatchObject({ code: 'connection_error' });
  });
});

/* ---------- reviewCandidates (mindpass_review_candidates, S9) ---------- */

describe('reviewCandidates', () => {
  const details = { count: 1, dropped: 0, scanned: 12, candidates: [{ kind: 'exact_duplicate', memory_ids: ['M1', 'M2'] }] };
  const text = 'exact_duplicate M1, M2: same text\n  - [M1] Launch is on January 15\n  - [M2] Launch is on January 15';
  const answer = () => rpc({ content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(details) }], isError: false });

  it('sends the server’s argument names and returns the candidates with the text', async () => {
    const c = client(() => answer());
    const r = await c.mp.reviewCandidates({ spaceId: 'S', kinds: ['exact_duplicate', 'possible_conflict'], maxTokens: 900 });
    expect(JSON.parse(String(c.toolCalls()[0]!.init.body)).params).toEqual({
      name: 'mindpass_review_candidates',
      arguments: { space_id: 'S', kinds: ['exact_duplicate', 'possible_conflict'], max_tokens: 900 },
    });
    expect(r).toEqual({ ...details, text });
    // Only what was given is sent.
    await c.mp.reviewCandidates({ spaceId: 'S' });
    expect(JSON.parse(String(c.toolCalls()[1]!.init.body)).params.arguments).toEqual({ space_id: 'S' });
  });

  it('is a read: sent again after 429, a 5xx and a network failure, like the other reads', async () => {
    const c = client((_url, _init, n) => {
      if (n === 1) return new Response('{}', { status: 429 });
      if (n === 2) return new Response('bad gateway', { status: 503 });
      if (n === 3) throw new TypeError('fetch failed');
      return answer();
    });
    expect((await c.mp.reviewCandidates({ spaceId: 'S' })).count).toBe(1);
    expect(c.calls).toHaveLength(4);
    expect(c.waits).toEqual([250, 500, 1000]);
  });

  it('an empty Space answers with no candidates; a MindPass without the tool says so as a tool error', async () => {
    const empty = client(() => rpc({ content: [{ type: 'text', text: 'No candidates.' }, { type: 'text', text: JSON.stringify({ count: 0, dropped: 0, scanned: 0, candidates: [] }) }], isError: false }));
    expect(await empty.mp.reviewCandidates({ spaceId: 'S' })).toEqual({ count: 0, dropped: 0, scanned: 0, candidates: [], text: 'No candidates.' });
    const old = client(() => rpc({ content: [{ type: 'text', text: 'Unknown tool: mindpass_review_candidates' }], isError: true }));
    await expect(old.mp.reviewCandidates({ spaceId: 'S' })).rejects.toMatchObject({ code: 'tool_error' });
  });

  it('propose() is there to answer a candidate, and is never sent again', async () => {
    const c = client(() => new Response('bad gateway', { status: 502 }));
    await expect(c.mp.propose([{ spaceId: 'S', content: 'Launch is on January 15', replacesMemoryId: 'M2' }])).rejects.toMatchObject({ code: 'server_error', status: 502 });
    expect(c.calls).toHaveLength(1);
  });
});
