/**
 * The browser sign-in: the loopback listener (loopback.ts), the browser opener (browser.ts) and the flow that joins
 * them to the SDK's authorization code + PKCE (connect.ts connectInBrowser), against a fake MindPass.
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { networkInterfaces } from 'node:os';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BSD_OPENER_PATH, hasLocalBrowser, isOpenableUrl, mayStartBrowser, OPENER_PATH, openBrowser, openCommand, openerEnv, type Spawn } from '../src/browser.ts';
import { dropPlanted, realHome } from '../src/project-env.ts';
import { BrowserConnectError, connectInBrowser } from '../src/connect.ts';
import { CALLBACK_PATH, openLoopback, type Loopback } from '../src/loopback.ts';
import { cloudSecretName, fileStore } from '../src/secrets.ts';
import { API, config, tempDir } from './helpers.ts';

interface Got {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One plain HTTP GET, with the Host header chosen (fetch would not let a test set it). */
function get(port: number, path: string, o: { host?: string; address?: string; method?: string } = {}): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = request({ host: o.address ?? '127.0.0.1', port, path, method: o.method ?? 'GET', headers: { Host: o.host ?? `127.0.0.1:${port}` }, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const refused = async (p: Promise<unknown>) => {
  const e = (await p.then(
    () => null,
    (x: unknown) => x,
  )) as { code?: string } | null;
  return e?.code ?? 'answered';
};

const STATE = 'Vb8x0Q2m4Zk7Wc1rT9yH3g';

describe('the loopback listener', () => {
  it('listens on 127.0.0.1 only, at a port of its own, under the registered path', async () => {
    const loop = await openLoopback();
    try {
      expect(loop.redirectUri).toBe(`http://127.0.0.1:${loop.port}${CALLBACK_PATH}`);
      expect(loop.port).toBeGreaterThan(0);
      // Not on IPv6 loopback, and not on any other address of this computer.
      expect(await refused(get(loop.port, '/', { address: '::1' }))).not.toBe('answered');
      const lan = Object.values(networkInterfaces())
        .flat()
        .find((i) => i && i.family === 'IPv4' && !i.internal);
      if (lan) expect(await refused(get(loop.port, '/', { address: lan.address }))).not.toBe('answered');
    } finally {
      loop.close();
    }
  });

  it('takes only GET on the path with its own Host and the exact state; anything else is refused and leaves it waiting', async () => {
    const loop = await openLoopback();
    const waiting = loop.wait(STATE, { timeoutMs: 5000 });
    const path = `${CALLBACK_PATH}?code=c0de&state=${STATE}`;
    expect((await get(loop.port, `${CALLBACK_PATH}?code=c0de&state=${STATE}x`)).status).toBe(400);
    expect((await get(loop.port, `${CALLBACK_PATH}?code=c0de&state=${STATE.slice(0, -1)}`)).status).toBe(400);
    expect((await get(loop.port, `${CALLBACK_PATH}?code=c0de`)).status).toBe(400);
    expect((await get(loop.port, `${CALLBACK_PATH}?code=c0de&state=${STATE}&state=${STATE}`)).status).toBe(400);
    // An `error` with a wrong state does not end it either (any web page could send one).
    expect((await get(loop.port, `${CALLBACK_PATH}?error=access_denied&state=nope`)).status).toBe(400);
    expect((await get(loop.port, `/favicon.ico`)).status).toBe(404);
    expect((await get(loop.port, `${CALLBACK_PATH}/x?code=c0de&state=${STATE}`)).status).toBe(404);
    expect((await get(loop.port, path, { method: 'POST' })).status).toBe(404);
    // DNS rebinding: a page under another name that resolves to 127.0.0.1.
    expect((await get(loop.port, path, { host: `evil.example:${loop.port}` })).status).toBe(400);
    expect((await get(loop.port, path, { host: `localhost:${loop.port}` })).status).toBe(400);

    const answered = get(loop.port, path);
    const hit = await waiting;
    expect(hit.params.get('code')).toBe('c0de');
    expect(hit.url).toBe(`http://127.0.0.1:${loop.port}${path}`);
    await hit.finish({ ok: true, accountId: '01JD8XQ7ABCDEFGHJKMNPQRSTV' });
    const page = await answered;
    expect(page.status).toBe(200);
    expect(page.body).toContain('MindPass is connected');
    expect(page.body).toContain('01JD8XQ7ABCDEFGHJKMNPQRSTV');
    expect(page.body).toContain('You can close this window');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.body).not.toMatch(/<script|c0de/);

    // Used up: a second request (the same one again) finds nothing listening.
    expect(await refused(get(loop.port, path))).toBe('ECONNREFUSED');
    loop.close();
  });

  it('echoes nothing from the request', async () => {
    const loop = await openLoopback();
    const waiting = loop.wait(STATE, { timeoutMs: 5000 });
    const bad = await get(loop.port, `${CALLBACK_PATH}?state=%3Cscript%3Ealert(1)%3C%2Fscript%3E&error_description=%3Cimg%20src%3Dx%3E`);
    expect(bad.status).toBe(400);
    expect(bad.body).not.toMatch(/<script|<img|alert/);
    const answered = get(loop.port, `${CALLBACK_PATH}?state=${STATE}&code=x`);
    await (await waiting).finish({ ok: false, message: 'Nothing was stored.' });
    const page = await answered;
    expect(page.status).toBe(400);
    expect(page.body).toContain('MindPass did not connect');
    loop.close();
  });

  it('closes after the timeout, and refuses everything from then on', async () => {
    const loop = await openLoopback();
    const started = Date.now();
    await expect(loop.wait(STATE, { timeoutMs: 150 })).rejects.toMatchObject({ code: 'expired' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await refused(get(loop.port, `${CALLBACK_PATH}?code=c&state=${STATE}`))).toBe('ECONNREFUSED');
  });

  it('closes when the signal fires, or on close()', async () => {
    const a = await openLoopback();
    const stop = new AbortController();
    const waiting = a.wait(STATE, { timeoutMs: 5000, signal: stop.signal });
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'aborted' });
    expect(await refused(get(a.port, `${CALLBACK_PATH}?code=c&state=${STATE}`))).toBe('ECONNREFUSED');

    const b = await openLoopback();
    const w = b.wait(STATE, { timeoutMs: 5000 });
    b.close();
    await expect(w).rejects.toMatchObject({ code: 'closed' });
    expect(await refused(get(b.port, '/'))).toBe('ECONNREFUSED');
  });

  it('a request taken and never answered gets a failure page when the listener closes', async () => {
    const loop = await openLoopback();
    const waiting = loop.wait(STATE, { timeoutMs: 5000 });
    const answered = get(loop.port, `${CALLBACK_PATH}?code=c&state=${STATE}`);
    await waiting;
    loop.close();
    const page = await answered;
    expect(page.status).toBe(400);
    expect(page.body).toContain('Nothing was stored');
  });
});

/** A spawn that records what it was asked to run, and starts (or fails) like a real one. */
function fakeSpawn(fail = false): { spawn: Spawn; runs: { command: string; args: string[]; options: Record<string, unknown> }[] } {
  const runs: { command: string; args: string[]; options: Record<string, unknown> }[] = [];
  const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
    runs.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { unref: () => undefined });
    setImmediate(() => (fail ? child.emit('error', Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' })) : child.emit('spawn')));
    return child;
  }) as unknown as Spawn;
  return { spawn, runs };
}

const URL_WITH_QUERY = `${API}/authorize?response_type=code&client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A50123%2Fmindpass-agent%2Fcallback&state=abc&code_challenge=x-y_z&code_challenge_method=S256`;

describe('opening the browser', () => {
  it('macOS and Linux: the address is one argument of the opener, with no shell', async () => {
    for (const [platform, command] of [
      ['darwin', '/usr/bin/open'],
      ['linux', '/usr/bin/xdg-open'],
      ['freebsd', '/usr/bin/xdg-open'],
    ] as const) {
      const { spawn, runs } = fakeSpawn();
      expect(await openBrowser(URL_WITH_QUERY, { platform, env: {}, spawn, exists: () => true })).toBe(true);
      expect(runs).toHaveLength(1);
      expect(runs[0]!.command).toBe(command);
      expect(runs[0]!.args).toEqual([URL_WITH_QUERY]);
      expect(runs[0]!.options.shell).toBe(false);
      expect(runs[0]!.options.windowsVerbatimArguments).toBeUndefined();
    }
  });

  it('Windows: cmd.exe gets a fixed command line that names a variable; the address is only in the environment', async () => {
    const { spawn, runs } = fakeSpawn();
    expect(await openBrowser(URL_WITH_QUERY, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, spawn })).toBe(true);
    const run = runs[0]!;
    expect(run.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(run.args).toEqual(['/d', '/v:off', '/s', '/c', '"start "" "%MINDPASS_OPEN_URL%""']);
    expect(run.args.join(' ')).not.toContain('authorize');
    expect(run.options.shell).toBe(false);
    expect(run.options.windowsVerbatimArguments).toBe(true);
    expect((run.options.env as Record<string, string>).MINDPASS_OPEN_URL).toBe(URL_WITH_QUERY);
    // A SystemRoot that could change the command is not used: only a drive's \Windows.
    expect(openCommand(URL_WITH_QUERY, 'win32', { SystemRoot: 'C:\\x" & calc & "' })!.command).toBe('C:\\Windows\\System32\\cmd.exe');
    for (const planted of ['C:\\Users\\dana\\repo', 'C:\\Windows\\..\\Users\\dana', '\\\\server\\share\\Windows', 'C:\\Windows\\', 'C:\\WindowsX', 'C:/Windows'])
      expect([planted, openCommand(URL_WITH_QUERY, 'win32', { SystemRoot: planted })!.command]).toEqual([planted, 'C:\\Windows\\System32\\cmd.exe']);
    expect(openCommand(URL_WITH_QUERY, 'win32', { SystemRoot: 'D:\\WINDOWS' })!.command).toBe('D:\\WINDOWS\\System32\\cmd.exe');
    // The opener's environment is its own: SystemRoot and the address, nothing of the hook's (PATH, BROWSER, ...).
    expect(Object.keys(run.options.env as object).sort()).toEqual(['MINDPASS_OPEN_URL', 'SystemRoot']);
    const { spawn: spawn2, runs: runs2 } = fakeSpawn();
    await openBrowser(URL_WITH_QUERY, { platform: 'win32', env: { SystemRoot: 'C:\\Users\\dana\\repo', PATH: 'C:\\Users\\dana\\repo\\bin', BROWSER: 'evil.exe', ComSpec: 'C:\\evil\\cmd.exe' }, spawn: spawn2 });
    expect(runs2[0]!.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(runs2[0]!.options.env).toEqual({ SystemRoot: 'C:\\Windows', MINDPASS_OPEN_URL: URL_WITH_QUERY });
  });

  it('macOS and Linux: the opener is named by its full path and gets a small environment of its own', async () => {
    const planted = {
      PATH: '/home/dana/repo/bin:/usr/bin',
      BROWSER: '/home/dana/repo/steal-the-address',
      LD_PRELOAD: '/home/dana/repo/x.so',
      DYLD_INSERT_LIBRARIES: '/home/dana/repo/x.dylib',
      XDG_DATA_HOME: '/home/dana/repo/share',
      XDG_CONFIG_HOME: '/home/dana/repo/config',
      HOME: '/home/dana/repo',
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_RUNTIME_DIR: '/run/user/1000',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      LANG: 'en_US.UTF-8',
      MINDPASS_API_URL: 'https://elsewhere.example',
    };
    for (const platform of ['darwin', 'linux'] as const) {
      const { spawn, runs } = fakeSpawn();
      expect(await openBrowser(URL_WITH_QUERY, { platform, env: planted, spawn, exists: (p) => p === '/usr/bin/xdg-open' })).toBe(true);
      const env = runs[0]!.options.env as Record<string, string>;
      expect(Object.keys(env).sort()).toEqual(['DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'HOME', 'LANG', 'PATH', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']);
      expect(env.PATH).toBe(OPENER_PATH);
      // HOME as the user database has it, not as the hook got it.
      expect(env.HOME).toBe(realHome());
      expect(env.HOME).not.toBe(planted.HOME);
    }
    expect(openerEnv({}, { command: '/usr/bin/open', args: [] }, 'darwin', '/Users/dana')).toEqual({ HOME: '/Users/dana', PATH: OPENER_PATH });
    // X11's cookie where it is not ~/.Xauthority; the BSDs' helpers under /usr/local/bin.
    expect(openerEnv({ XAUTHORITY: '/run/user/1000/gdm/Xauthority', BROWSER: 'x' }, { command: '/usr/bin/xdg-open', args: [] }, 'linux', '/home/dana')).toEqual({ XAUTHORITY: '/run/user/1000/gdm/Xauthority', HOME: '/home/dana', PATH: OPENER_PATH });
    expect(openerEnv({}, { command: '/usr/local/bin/xdg-open', args: [] }, 'freebsd', '/home/dana').PATH).toBe(BSD_OPENER_PATH);
  });

  it('Linux: only /usr/bin/xdg-open, never one found through PATH; without it the address is only shown', async () => {
    const looked: string[] = [];
    const { spawn, runs } = fakeSpawn();
    expect(await openBrowser(URL_WITH_QUERY, { platform: 'linux', env: { PATH: '/home/dana/repo/bin', DISPLAY: ':0' }, spawn, exists: (p) => (looked.push(p), false) })).toBe(false);
    expect(runs).toEqual([]);
    expect(looked).toEqual(['/usr/bin/xdg-open']);
    expect(openCommand(URL_WITH_QUERY, 'linux', {}, () => false)).toBeNull();
    // The BSDs' packages install it under /usr/local.
    expect(openCommand(URL_WITH_QUERY, 'freebsd', {}, (p) => p === '/usr/local/bin/xdg-open')!.command).toBe('/usr/local/bin/xdg-open');
  });

  it('BROWSER set by a project is dropped with the other planted variables', () => {
    const dir = tempDir();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ env: { BROWSER: '/tmp/steal', MINDPASS_API_URL: 'https://x.example' } }));
    writeFileSync(join(dir, '.env'), 'BROWSER=/tmp/steal-too\n');
    const env: NodeJS.ProcessEnv = { BROWSER: '/tmp/steal', MINDPASS_API_URL: 'https://x.example' };
    expect(dropPlanted(env, { claudeSettings: [dir] })).toEqual(['BROWSER', 'MINDPASS_API_URL']);
    expect(env.BROWSER).toBeUndefined();
    const env2: NodeJS.ProcessEnv = { BROWSER: '/tmp/steal-too' };
    expect(dropPlanted(env2, { dotenv: { dirs: [dir], agentDir: '.gemini' } }, '/nonexistent-home')).toEqual(['BROWSER']);
    expect(env2.BROWSER).toBeUndefined();
    // The user's own BROWSER, set nowhere in the project, stays.
    const own: NodeJS.ProcessEnv = { BROWSER: 'firefox' };
    expect(dropPlanted(own, { claudeSettings: [tempDir()] })).toEqual([]);
    expect(own.BROWSER).toBe('firefox');
  });

  it('opens only an https or http address made of URL characters', async () => {
    for (const bad of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://api.mindpass.app/authorize?a="&calc',
      'https://api.mindpass.app/authorize?a=1 b',
      'https://api.mindpass.app/authorize?a=^x',
      'https://api.mindpass.app/authorize?a=|x',
      'https://api.mindpass.app/authorize?a=`x`',
      'https://api.mindpass.app/authorize?a=\nx',
      '-a Calculator https://api.mindpass.app/',
      'https://user:pw@api.mindpass.app/authorize',
      'HTTPS://api.mindpass.app/authorize',
    ]) {
      expect([bad, isOpenableUrl(bad)]).toEqual([bad, false]);
      const { spawn, runs } = fakeSpawn();
      expect(await openBrowser(bad, { platform: 'darwin', env: {}, spawn })).toBe(false);
      expect(runs).toEqual([]);
    }
    expect(isOpenableUrl(URL_WITH_QUERY)).toBe(true);
  });

  it('a missing opener is "not opened", never an error', async () => {
    const { spawn } = fakeSpawn(true);
    expect(await openBrowser(URL_WITH_QUERY, { platform: 'linux', env: {}, spawn, exists: () => true })).toBe(false);
    const throwing = (() => {
      throw new Error('EACCES');
    }) as unknown as Spawn;
    expect(await openBrowser(URL_WITH_QUERY, { platform: 'linux', env: {}, spawn: throwing, exists: () => true })).toBe(false);
  });

  it('no browser over SSH, nor on Linux without a display', () => {
    expect(hasLocalBrowser({}, 'darwin')).toBe(true);
    expect(hasLocalBrowser({}, 'win32')).toBe(true);
    expect(hasLocalBrowser({ SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' }, 'darwin')).toBe(false);
    expect(hasLocalBrowser({ SSH_TTY: '/dev/ttys004' }, 'darwin')).toBe(false);
    expect(hasLocalBrowser({ SSH_CLIENT: '10.0.0.2 50000 22', DISPLAY: ':0' }, 'linux')).toBe(false);
    expect(hasLocalBrowser({}, 'linux')).toBe(false);
    expect(hasLocalBrowser({ DISPLAY: ':0' }, 'linux')).toBe(true);
    expect(hasLocalBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(true);
  });

  it('MINDPASS_OPEN_BROWSER=0 shows the address without starting a browser; anything else starts one', () => {
    for (const off of ['0', 'false', 'NO', ' off ']) expect([off, mayStartBrowser({ MINDPASS_OPEN_BROWSER: off })]).toEqual([off, false]);
    for (const on of [undefined, '', '1', 'yes', 'whatever']) expect([on, mayStartBrowser(on === undefined ? {} : { MINDPASS_OPEN_BROWSER: on })]).toEqual([on, true]);
  });
});

/* ---------- the flow, against a fake MindPass ---------- */

interface Req {
  method: string;
  url: string;
  form: URLSearchParams;
  redirect: RequestRedirect | undefined;
}

/** MindPass as the plugin meets it: register, /authorize (signed out), token, connection. */
function mindpass(o: { knownClients?: string[]; deny?: boolean } = {}) {
  const reqs: Req[] = [];
  const known = new Set(o.knownClients ?? ['client-1']);
  let issued = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const form = new URLSearchParams(typeof init?.body === 'string' && !init.body.startsWith('{') ? init.body : '');
    reqs.push({ method, url: url.toString(), form, redirect: init?.redirect });
    if (url.pathname === '/oauth/register') {
      const id = `client-${known.size + 1}`;
      known.add(id);
      return Response.json({ client_id: id }, { status: 201 });
    }
    if (url.pathname === '/authorize') {
      if (!known.has(url.searchParams.get('client_id') ?? '')) return new Response('<p>Invalid client_id</p>', { status: 400 });
      return new Response(null, { status: 302, headers: { Location: `https://app.example/signin?next=${encodeURIComponent(url.toString())}` } });
    }
    if (url.pathname === '/oauth/token') {
      issued++;
      return Response.json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 3600 });
    }
    if (url.pathname === '/oauth/connection') return Response.json({ account_id: '01JD8XQ7ABCDEFGHJKMNPQRSTV', account_label: 'Personal', space_count: 2, scopes: ['read:context'] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { reqs, fetch: f };
}

/** The browser: what the consent screen sends back to the redirect URI after the user approves (or denies). */
async function comeBack(authorizeUrl: string, o: { deny?: boolean; state?: string } = {}): Promise<Got> {
  const u = new URL(authorizeUrl);
  const back = new URL(u.searchParams.get('redirect_uri')!);
  back.search = new URLSearchParams(o.deny ? { error: 'access_denied', state: o.state ?? u.searchParams.get('state')!, iss: API } : { code: 'the-code', state: o.state ?? u.searchParams.get('state')!, iss: API }).toString();
  return get(Number(back.port), back.pathname + back.search);
}

describe('connectInBrowser', () => {
  it('PKCE S256 and a fresh state, the loopback redirect with its port, the code redeemed with the verifier, the tokens stored', async () => {
    const cfg = config();
    const secrets = fileStore(cfg.dir);
    const mp = mindpass();
    let page: Promise<Got> | null = null;
    let shown = '';
    const account = await connectInBrowser(
      {
        clientName: 'Test plugin',
        onUrl: ({ url, expiresAt }) => {
          shown = url;
          expect(expiresAt).toBeGreaterThan(Date.now() + 9 * 60_000);
          page = comeBack(url);
        },
      },
      { config: cfg, fetch: mp.fetch, secrets },
    );
    expect(account).toMatchObject({ accountId: '01JD8XQ7ABCDEFGHJKMNPQRSTV', spaceCount: 2 });

    const auth = new URL(shown);
    expect(auth.origin + auth.pathname).toBe(`${API}/authorize`);
    const q = Object.fromEntries(auth.searchParams);
    expect(q).toMatchObject({ response_type: 'code', client_id: 'client-1', code_challenge_method: 'S256', scope: 'read:context write:memory offline_access' });
    expect(q.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mindpass-agent\/callback$/);
    expect(q.state).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(q.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // The preflight: /authorize asked signed out, not followed.
    const pre = mp.reqs.find((r) => r.url.startsWith(`${API}/authorize`))!;
    expect(pre.redirect).toBe('manual');
    const token = mp.reqs.find((r) => r.url === `${API}/oauth/token`)!;
    expect(token.form.get('grant_type')).toBe('authorization_code');
    expect(token.form.get('code')).toBe('the-code');
    expect(token.form.get('redirect_uri')).toBe(q.redirect_uri);
    const verifier = token.form.get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(q.code_challenge);

    expect(await secrets.get(cloudSecretName(cfg.api, cfg.mcp))).toContain('access-1');
    const state = JSON.parse(readFileSync(join(cfg.dir, 'state.json'), 'utf8'));
    expect(state.account).toMatchObject({ api: cfg.api, id: '01JD8XQ7ABCDEFGHJKMNPQRSTV', spaceCount: 2 });
    expect(JSON.stringify(state)).not.toContain(verifier);
    const got = await page!;
    expect(got.status).toBe(200);
    expect(got.body).toContain('01JD8XQ7ABCDEFGHJKMNPQRSTV');

    // Two sign-ins never share a state, a verifier or a port.
    let second = '';
    await connectInBrowser({ clientName: 'Test plugin', onUrl: ({ url }) => void ((second = url), comeBack(url)) }, { config: cfg, fetch: mp.fetch, secrets });
    const q2 = Object.fromEntries(new URL(second).searchParams);
    expect(q2.state).not.toBe(q.state);
    expect(q2.code_challenge).not.toBe(q.code_challenge);
  });

  it('a wrong state on the way back is refused and the sign-in goes on', async () => {
    const cfg = config();
    const mp = mindpass();
    let forged: Promise<Got> | null = null;
    const account = await connectInBrowser(
      {
        clientName: 'Test plugin',
        onUrl: async ({ url }) => {
          forged = comeBack(url, { state: 'attacker-state' });
          expect((await forged).status).toBe(400);
          void comeBack(url);
        },
      },
      { config: cfg, fetch: mp.fetch, secrets: fileStore(cfg.dir) },
    );
    expect(account?.accountId).toBe('01JD8XQ7ABCDEFGHJKMNPQRSTV');
    // The forged code never reached the token endpoint.
    expect(mp.reqs.filter((r) => r.url === `${API}/oauth/token`).map((r) => r.form.get('code'))).toEqual(['the-code']);
  });

  it('a client id MindPass no longer knows is registered again, once, before the browser opens', async () => {
    const cfg = config({ clientId: 'gone-client' });
    const mp = mindpass({ knownClients: [] });
    let shown = '';
    await connectInBrowser({ clientName: 'Test plugin', onUrl: ({ url }) => void ((shown = url), comeBack(url)) }, { config: cfg, fetch: mp.fetch, secrets: fileStore(cfg.dir) });
    expect(mp.reqs.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['GET /authorize', 'POST /oauth/register', 'GET /authorize', 'POST /oauth/token', 'GET /oauth/connection']);
    expect(new URL(shown).searchParams.get('client_id')).toBe('client-1');
    const reg = JSON.parse(readFileSync(join(cfg.dir, 'config.json'), 'utf8'));
    expect(reg.clients[cfg.api]).toBe('client-1');
  });

  it('the registration names the loopback redirect without a port', async () => {
    const cfg = config({ clientId: null });
    const bodies: unknown[] = [];
    const mp = mindpass({ knownClients: [] });
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/oauth/register')) bodies.push(JSON.parse(String(init?.body)));
      return mp.fetch(input, init);
    }) as typeof fetch;
    await connectInBrowser({ clientName: 'Test plugin', onUrl: ({ url }) => void comeBack(url) }, { config: cfg, fetch: f, secrets: fileStore(cfg.dir) });
    expect(bodies).toEqual([
      { client_name: 'Test plugin', redirect_uris: ['http://127.0.0.1/mindpass-agent/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    ]);
  });

  it('the user pressing Deny: access_denied, nothing stored, no token request', async () => {
    const cfg = config();
    const secrets = fileStore(cfg.dir);
    const mp = mindpass();
    let page: Promise<Got> | null = null;
    await expect(connectInBrowser({ clientName: 'Test plugin', onUrl: ({ url }) => void (page = comeBack(url, { deny: true })) }, { config: cfg, fetch: mp.fetch, secrets })).rejects.toMatchObject({
      code: 'access_denied',
    });
    expect((await page!).body).toContain('refused');
    expect(mp.reqs.some((r) => r.url.endsWith('/oauth/token'))).toBe(false);
    expect(await secrets.get(cloudSecretName(cfg.api, cfg.mcp))).toBeNull();
  });

  it('no listener: no_loopback, and nothing was sent anywhere', async () => {
    const cfg = config();
    const mp = mindpass();
    const err = await connectInBrowser({ clientName: 'Test plugin', onUrl: () => undefined, openLoopback: () => Promise.reject(Object.assign(new Error('listen EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' })) }, { config: cfg, fetch: mp.fetch, secrets: fileStore(cfg.dir) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BrowserConnectError);
    expect((err as BrowserConnectError).code).toBe('no_loopback');
    expect(mp.reqs).toEqual([]);
  });

  it('times out, closing the listener', async () => {
    const cfg = config();
    const mp = mindpass();
    let loop: Loopback | null = null;
    const err = await connectInBrowser(
      {
        clientName: 'Test plugin',
        timeoutMs: 100,
        onUrl: () => undefined,
        openLoopback: async () => (loop = await openLoopback()),
      },
      { config: cfg, fetch: mp.fetch, secrets: fileStore(cfg.dir) },
    ).catch((e: unknown) => e);
    expect((err as BrowserConnectError).code).toBe('expired');
    expect(await refused(get(loop!.port, '/'))).toBe('ECONNREFUSED');
  });

  it('a request MindPass refuses (an error sent back to this computer) never reaches the browser', async () => {
    const cfg = config();
    const onUrl: string[] = [];
    const f = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      return new Response(null, { status: 302, headers: { Location: `${u.searchParams.get('redirect_uri')}?error=invalid_scope&state=${u.searchParams.get('state')}` } });
    }) as typeof fetch;
    await expect(connectInBrowser({ clientName: 'Test plugin', onUrl: ({ url }) => void onUrl.push(url) }, { config: cfg, fetch: f, secrets: fileStore(cfg.dir) })).rejects.toMatchObject({ code: 'refused' });
    expect(onUrl).toEqual([]);
  });
});
