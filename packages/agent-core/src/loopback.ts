/**
 * The loopback redirect of the browser sign-in (RFC 8252 7.3): a one-use HTTP listener on 127.0.0.1, on a port the OS
 * picks, that waits for the browser to come back from MindPass's consent screen with an authorization code.
 *
 * - Bound to 127.0.0.1 only (never 0.0.0.0, never `localhost`, which may be ::1 where another program could listen).
 * - Only `GET <path>` with the Host this listener was given (`127.0.0.1:<port>`) and the exact `state` of this sign-in
 *   is taken. Anything else (another path, a favicon, another Host such as a DNS-rebinding page, a wrong, repeated or
 *   missing state) gets a 4xx and does not use the listener up: a web page that finds the port cannot end the
 *   sign-in, and it cannot guess a 128-bit state.
 * - The first request with the right state uses it up: the listener stops accepting connections at once, and every
 *   connection is closed once that request is answered. A second request is refused.
 * - It closes by itself after `timeoutMs`, or when `signal` fires.
 * - The page it answers with is fixed text (and, on success, the account id MindPass returned, to compare with the one
 *   MindPass showed on the approval page: the plugin's own report cannot tell an approval made in someone else's
 *   account from the person's own); nothing from the request is echoed. No script, no outside resource, no referrer, not cached, not framed.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The path registered for every plugin installation (connect.ts registerClient). The port is not part of it. */
export const CALLBACK_PATH = '/mindpass-agent/callback';
export const LOOPBACK_HOST = '127.0.0.1';

export class LoopbackError extends Error {
  constructor(
    readonly code: 'expired' | 'aborted' | 'closed',
    message: string,
  ) {
    super(message);
  }
}

export type FinishPage = { ok: true; accountId: string | null } | { ok: false; message: string };

/** The request that came back with the right state. Answer it with `finish`: the browser waits for that page. */
export interface CallbackHit {
  /** The full callback URL, as the SDK's handleRedirect reads it. */
  url: string;
  params: URLSearchParams;
  /** Resolves once the page is sent (at most about 2 s). */
  finish(page: FinishPage): Promise<void>;
}

export interface Loopback {
  port: number;
  /** `http://127.0.0.1:<port><path>`: the redirect_uri to send. */
  redirectUri: string;
  /**
   * Resolves with the first request to the callback path that carries `state`. Rejects with LoopbackError `expired`
   * after `timeoutMs`, `aborted` when `signal` fires, `closed` after close(). The listener no longer accepts
   * connections whichever happens. Called once.
   */
  wait(state: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<CallbackHit>;
  /** Closes everything; a request taken but not yet answered is answered with a failure page first. */
  close(): void;
}

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  Connection: 'close',
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The account ID check, on the page a used-up listener answers with. */
const OVER_CHECK = 'If your terminal or agent says it connected, check that the account ID it shows is the one MindPass showed on the approval page. If it is not, disconnect: the connection is not yours.';

export function page(title: string, lines: string[]): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MindPass</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;line-height:1.5"><h1 style="font-size:1.25rem">${escapeHtml(title)}</h1>${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('')}</body></html>`;
}

export function finishPage(p: FinishPage): { status: number; body: string } {
  return p.ok
    ? {
        status: 200,
        body: page('MindPass is connected', [
          p.accountId ? `This computer is now connected to the MindPass account with the ID ${p.accountId}.` : 'This computer is connected to MindPass.',
          ...(p.accountId ? ['Check that this is the account ID MindPass showed on the approval page. If it is not, disconnect in your terminal or agent: the connection is not yours.'] : []),
          'You can close this window and go back to your terminal or agent.',
        ]),
      }
    : { status: 400, body: page('MindPass did not connect', [p.message, 'You can close this window.']) };
}

function answer(res: ServerResponse, status: number, body: string, then?: () => void): void {
  try {
    res.writeHead(status, HEADERS);
    res.end(body, then);
  } catch {
    then?.();
  }
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Opens the listener. Rejects when 127.0.0.1 cannot be listened on (the caller connects with a code instead). */
export function openLoopback(path: string = CALLBACK_PATH): Promise<Loopback> {
  return new Promise((resolveOpen, rejectOpen) => {
    let expected: string | null = null;
    /** No request is taken any more (one was, or the wait ended). */
    let over = false;
    let onHit: ((hit: CallbackHit) => void) | null = null;
    let onEnd: ((e: LoopbackError) => void) | null = null;
    /** The taken request, until it is answered. */
    let pending: ServerResponse | null = null;
    /** A request was taken: its answer closes the connections once it is sent. */
    let taken = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let port = 0;

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      // A request on a connection already open when the listener was used up; a new one is refused (it stops listening).
      if (over) return answer(res, 410, page('This sign-in is over', [OVER_CHECK, 'You can close this window.']));
      // Only the address this listener was given: a page under another host name that resolves here (DNS rebinding) is not it.
      if (req.headers.host !== `${LOOPBACK_HOST}:${port}`) return answer(res, 400, page('Wrong address', ['This address is only for MindPass on this computer.']));
      let url: URL;
      try {
        url = new URL(req.url ?? '/', `http://${LOOPBACK_HOST}:${port}`);
      } catch {
        return answer(res, 400, page('Not found', []));
      }
      if (req.method !== 'GET' || url.pathname !== path) return answer(res, 404, page('Not found', []));
      const state = url.searchParams.getAll('state');
      // One state, and exactly this sign-in's. Anything else leaves this sign-in waiting.
      if (!expected || !onHit || state.length !== 1 || !sameSecret(state[0]!, expected)) {
        return answer(res, 400, page('This sign-in did not start here', ['Nothing was connected. To connect MindPass, use the page your terminal or agent opened.']));
      }
      const hit = onHit;
      stopTaking();
      pending = res;
      taken = true;
      hit({
        url: url.toString(),
        params: url.searchParams,
        finish: (p) =>
          new Promise<void>((done) => {
            if (pending !== res) return done();
            pending = null;
            const { status, body } = finishPage(p);
            // Resolved once the page is handed to the OS (or after 2 s), so a process that exits next does not cut it off.
            const cap = setTimeout(done, 2000);
            answer(res, status, body, () => {
              clearTimeout(cap);
              server.closeAllConnections();
              done();
            });
          }),
      });
    });

    /** No new connection and no other request is taken; connections with nothing in flight are closed now. */
    const stopTaking = () => {
      over = true;
      onHit = null;
      onEnd = null;
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections();
    };
    const end = (e: LoopbackError) => {
      const reject = onEnd;
      stopTaking();
      reject?.(e);
      if (pending) {
        const res = pending;
        pending = null;
        const { status, body } = finishPage({ ok: false, message: 'Nothing was stored. Go back to your terminal or agent and connect again.' });
        answer(res, status, body, () => server.closeAllConnections());
      } else if (!taken) server.closeAllConnections();
    };

    server.on('error', (e) => {
      if (!port) rejectOpen(e);
    });
    // There is no body to read: nothing is kept waiting long and nothing big is read.
    server.requestTimeout = 30_000;
    server.headersTimeout = 10_000;
    server.maxHeadersCount = 64;
    server.listen({ port: 0, host: LOOPBACK_HOST, exclusive: true }, () => {
      port = (server.address() as AddressInfo).port;
      resolveOpen({
        port,
        redirectUri: `http://${LOOPBACK_HOST}:${port}${path}`,
        wait: (state, o) =>
          new Promise<CallbackHit>((resolve, reject) => {
            if (over || expected !== null) return reject(new LoopbackError('closed', 'The sign-in listener is closed.'));
            if (!state) return reject(new LoopbackError('closed', 'No state to wait for.'));
            expected = state;
            onHit = resolve;
            onEnd = reject;
            if (o.signal?.aborted) return end(new LoopbackError('aborted', 'Connecting was cancelled.'));
            timer = setTimeout(() => end(new LoopbackError('expired', 'The sign-in was not finished in time.')), o.timeoutMs);
            o.signal?.addEventListener('abort', () => end(new LoopbackError('aborted', 'Connecting was cancelled.')), { once: true });
          }),
        close: () => end(new LoopbackError('closed', 'The sign-in listener is closed.')),
      });
    });
  });
}
