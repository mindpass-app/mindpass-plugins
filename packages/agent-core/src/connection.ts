/**
 * The two ways to reach MindPass, in the order they are tried:
 *
 *  1. The desktop app's loopback MCP server (SPEC 4.6), when the user gave its address and token.
 *     It is the only place a Private Space can be read, and what is sent to it stays on the
 *     computer.
 *  2. The cloud MCP endpoint, with the tokens @mindpass/sdk obtained through the browser sign-in
 *     (authorization code with PKCE and a loopback redirect) or the device flow.
 *     Once a desktop address is set, the cloud is used only if the user allowed it
 *     (config.ts usesCloud).
 *
 * Both answer the same tools (packages/engine), so one small interface covers them.
 */
import { MindPass, MindPassError, type ProposedMemory } from '../../sdk/src/index.ts';
import { type AgentConfig, usesCloud } from './config.ts';
import { cloudSecretName, desktopSecretName, type SecretStore } from './secrets.ts';

export type Source = 'desktop' | 'cloud';

export interface SpacesAnswer {
  spaces: { id: string; name: string }[];
  default_space_id?: string;
}

/** What MindPass said about one thing it was asked to save. Only `suggested` is a suggestion waiting for the user. */
export interface SaveOutcome {
  saved: boolean;
  status: string | null;
}

export interface Link {
  readonly source: Source;
  /** The key of this connection in the local state. */
  readonly key: string;
  listSpaces(): Promise<SpacesAnswer>;
  getContext(a: { spaceId: string; query: string; maxTokens: number }): Promise<string>;
  /** One outcome per item, in order; `unsupported` when this MindPass has no mindpass_propose. */
  propose(items: ProposedMemory[]): Promise<SaveOutcome[] | 'unsupported'>;
  saveMemory(a: { spaceId: string; content: string }): Promise<SaveOutcome>;
  /** Stores tokens the SDK refreshed during the calls. */
  close(): Promise<void>;
}

/**
 * The request did nothing: it was never sent (nobody listening, no such host), or it was refused
 * before it ran (a token from an earlier launch). The next connection may be tried, for a write
 * too. Anything else, a timeout included, may have arrived, and is not this.
 */
export class Unreachable extends Error {}

const SECTIONS = ['rules', 'memories'] as const;
/** The SDK's storage key for its tokens. */
const SDK_TOKENS = 'mindpass.sdk.tokens';
/** System errors that mean no connection was made, so nothing was sent. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT']);

type Fetch = typeof fetch;

/** fetch that stops with `signal`, whatever signal the caller passed. */
const bound =
  (f: Fetch, signal: AbortSignal): Fetch =>
  (input, init) =>
    f(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });

const unknownTool = (e: unknown) => e instanceof Error && /unknown tool/i.test(e.message);

/** True when a failed fetch never got as far as a connection. */
function neverSent(e: unknown): boolean {
  for (let cause: unknown = e, depth = 0; cause && typeof cause === 'object' && depth < 4; cause = (cause as { cause?: unknown }).cause, depth++) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && NOT_SENT.has(code)) return true;
    // Several addresses tried, every one refused.
    const errors = (cause as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0 && errors.every((x) => NOT_SENT.has(String((x as { code?: unknown })?.code)))) return true;
  }
  return false;
}

const outcome = (v: unknown): SaveOutcome => {
  const o = (v ?? {}) as { saved?: unknown; status?: unknown };
  return { saved: o.saved !== false && typeof o.status === 'string', status: typeof o.status === 'string' ? o.status : null };
};

/* ---------- desktop ---------- */

interface RpcBody {
  result?: { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };
  error?: { message?: string };
}

/** One tools/call to a stateless Streamable HTTP MCP server. */
async function callTool(f: Fetch, url: string, token: string, name: string, args: Record<string, unknown>): Promise<{ text: string; data: unknown }> {
  let res: Response;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      redirect: 'error',
    });
  } catch (e) {
    // Only a connection that was never made is known not to have delivered anything. A timeout
    // or a broken connection may have: the request can be on its way or already carried out.
    if (neverSent(e)) throw new Unreachable('not listening');
    throw new Error('no answer');
  }
  // Refused before anything ran: the token is from an earlier launch (401), or this is not the app.
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new Unreachable(`refused ${res.status}`);
  const body = (await res.json().catch(() => null)) as RpcBody | null;
  if (!res.ok || !body) throw new Error(`desktop ${res.status}`);
  if (body.error) throw new Error(body.error.message ?? 'rpc error');
  const blocks = body.result?.content ?? [];
  if (body.result?.isError) throw new Error(blocks[0]?.text ?? 'tool error');
  if (body.result?.structuredContent !== undefined) return { text: '', data: body.result.structuredContent };
  let data: unknown = {};
  if (blocks.length > 1) {
    try {
      data = JSON.parse(blocks[blocks.length - 1]?.text ?? '{}');
    } catch {
      data = {};
    }
  }
  return { text: blocks[0]?.text ?? '', data };
}

export async function openDesktop(cfg: AgentConfig, secrets: SecretStore, signal: AbortSignal, f: Fetch = fetch): Promise<Link | null> {
  if (!cfg.desktopUrl) return null;
  const url = cfg.desktopUrl;
  // Looked up under this exact address: a token stored for another address is never sent here.
  const token = await secrets.get(desktopSecretName(url), signal);
  if (!token) return null;
  const call = (name: string, args: Record<string, unknown>) => callTool(bound(f, signal), url, token, name, args);
  return {
    source: 'desktop',
    key: 'desktop',
    listSpaces: async () => (await call('mindpass_list_spaces', {})).data as SpacesAnswer,
    getContext: async (a) => (await call('mindpass_get_context', { space_id: a.spaceId, ...(a.query ? { query: a.query } : {}), max_tokens: a.maxTokens, sections: SECTIONS })).text,
    propose: async (items) => {
      try {
        const r = await call('mindpass_propose', {
          items: items.map((i) => ({ space_id: i.spaceId, content: i.content, ...(i.reason ? { reason: i.reason } : {}), ...(i.category ? { category: i.category } : {}), ...(i.confidence ? { confidence: i.confidence } : {}) })),
        });
        const list = (r.data as { items?: unknown }).items;
        return items.map((_, i) => outcome(Array.isArray(list) ? list.find((x) => (x as { index?: unknown })?.index === i) : null));
      } catch (e) {
        if (unknownTool(e)) return 'unsupported';
        throw e;
      }
    },
    saveMemory: async (a) => outcome((await call('mindpass_save_memory', { space_id: a.spaceId, content: a.content })).data),
    close: async () => undefined,
  };
}

/* ---------- cloud ---------- */

/** The SDK's synchronous storage, filled from the secret store before a call and written back after it. */
export function tokenBox(initial: string | null) {
  let value = initial;
  const other = new Map<string, string>();
  return {
    storage: {
      getItem: (k: string) => (k === SDK_TOKENS ? value : (other.get(k) ?? null)),
      setItem: (k: string, v: string) => void (k === SDK_TOKENS ? (value = v) : other.set(k, v)),
      removeItem: (k: string) => void (k === SDK_TOKENS ? (value = null) : other.delete(k)),
    },
    get value() {
      return value;
    },
    changed: () => value !== initial,
  };
}

/** `redirectUri`: only for the browser sign-in (connect.ts connectInBrowser), the loopback listener's address. */
export function cloudSdk(cfg: AgentConfig, clientId: string, storage: ReturnType<typeof tokenBox>['storage'], f: Fetch, redirectUri?: string): MindPass {
  // No retries: a hook has one short budget, and the caller falls back to "nothing" instead.
  return new MindPass({ clientId, issuer: cfg.api, resource: cfg.mcp, scopes: ['read:context', 'write:memory'], storage, fetch: f, maxRetries: 0, ...(redirectUri ? { redirectUri } : {}) });
}

export async function openCloud(cfg: AgentConfig, secrets: SecretStore, signal: AbortSignal, f: Fetch = fetch): Promise<Link | null> {
  if (!usesCloud(cfg) || !cfg.clientId) return null;
  const name = cloudSecretName(cfg.api, cfg.mcp);
  const stored = await secrets.get(name, signal);
  if (!stored) return null;
  const box = tokenBox(stored);
  const mp = cloudSdk(cfg, cfg.clientId, box.storage, bound(f, signal));
  return {
    source: 'cloud',
    key: `cloud:${new URL(cfg.api).host}`,
    listSpaces: () => mp.listSpaces(),
    getContext: async (a) => (await mp.getContext({ spaceId: a.spaceId, ...(a.query ? { query: a.query } : {}), maxTokens: a.maxTokens, sections: [...SECTIONS] })).context,
    propose: async (items) => {
      try {
        const r = await mp.propose(items);
        return items.map((_, i) => outcome(r.items?.find((x) => x.index === i)));
      } catch (e) {
        if (e instanceof MindPassError && unknownTool(e)) return 'unsupported';
        throw e;
      }
    },
    saveMemory: async (a) => outcome(await mp.saveMemory(a)),
    // A refresh rotates the refresh token; the new pair must be kept or the next call is refused.
    // A grant the server ended (the SDK dropped the tokens) is removed here too.
    close: async () => {
      if (!box.changed()) return;
      if (box.value === null) await secrets.delete(name);
      else await secrets.set(name, box.value);
    },
  };
}
