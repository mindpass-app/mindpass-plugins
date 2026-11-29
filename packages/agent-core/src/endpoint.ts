/**
 * Where an agent's own MCP client finds MindPass's tools, and the bearer token to send: for an agent
 * that registers MindPass's MCP server for its model (MindPass's own agent, SPEC 4.9), next to the
 * context and suggestions the core adds itself. Moved here from apps/agent at the swap to this package.
 */
import { type AgentConfig, loadConfig, usesCloud } from './config.ts';
import { cloudSdk, openDesktop, type Source, tokenBox } from './connection.ts';
import type { Deps } from './context.ts';
import { cloudSecretName, desktopSecretName, openSecretStore } from './secrets.ts';

/** What an MCP client needs to reach MindPass's tools. */
export interface McpEndpoint {
  url: string;
  headers: Record<string, string>;
  source: Source;
}

const DESKTOP_PROBE_MS = 700;
const REFRESH_MS = 5000;
/** The longest a read of the secret store may take here. */
const SECRET_READ_MS = 1500;
/** A token with less than this left is refreshed before it is handed to the model's MCP client. */
const REFRESH_AHEAD_MS = 5 * 60_000;
/** After a refresh that did not succeed, none is tried again for this long (per secret, in this process). */
export const REFRESH_BACKOFF_MS = 60_000;
const refreshFailedAt = new Map<string, number>();
/** For tests: forgets the refreshes that failed. */
export const forgetRefreshFailures = (): void => refreshFailedAt.clear();

/**
 * Where the model's MCP client finds MindPass's tools, and the bearer token to send. The same
 * order and rules as the core's own calls (context.ts withConnection):
 *
 *  - the desktop app, when an address is set and it answers, with the token stored for that exact
 *    address;
 *  - otherwise the cloud, only where the core would use the cloud (`usesCloud`: not with
 *    desktop-only, and not with a desktop address unless the user allowed the cloud as a
 *    fallback), with the tokens stored for this API host and this MCP address;
 *  - otherwise null: the model gets no MindPass tools.
 *
 * The model's MCP client cannot refresh a token, so one with less than five minutes left is
 * refreshed here first and the rotated pair stored, as the core stores it. A refresh that fails is
 * not tried again for a minute; meanwhile a token that has not expired is still handed over, and
 * an expired one is not. Every wait is bounded, and `signal` ends it.
 */
export async function mcpEndpoint(deps: Deps = {}, signal?: AbortSignal): Promise<McpEndpoint | null> {
  let cfg: AgentConfig;
  try {
    cfg = deps.config ?? loadConfig(deps.env);
  } catch {
    return null;
  }
  const bounded = (ms: number) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
  const secrets = deps.secrets ?? openSecretStore(cfg);
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  if (cfg.desktopUrl) {
    try {
      const probe = bounded(DESKTOP_PROBE_MS);
      const link = await openDesktop(cfg, secrets, probe, f);
      const token = await secrets.get(desktopSecretName(cfg.desktopUrl), probe);
      if (link && token) {
        await link.listSpaces();
        return { url: cfg.desktopUrl, headers: { Authorization: `Bearer ${token}` }, source: 'desktop' };
      }
    } catch {
      /* not answering */
    }
  }
  if (signal?.aborted || !usesCloud(cfg) || !cfg.clientId) return null;
  const name = cloudSecretName(cfg.api, cfg.mcp);
  const read = async (): Promise<{ access_token?: unknown; expires_at?: unknown } | null> => {
    try {
      const v = JSON.parse((await secrets.get(name, bounded(SECRET_READ_MS))) ?? 'null') as unknown;
      return v && typeof v === 'object' ? (v as { access_token?: unknown; expires_at?: unknown }) : null;
    } catch {
      return null;
    }
  };
  const held = await read();
  if (!held || typeof held.access_token !== 'string') return null;
  const expiresAt = typeof held.expires_at === 'number' ? held.expires_at : 0;
  if (expiresAt - REFRESH_AHEAD_MS < now()) {
    const failedAt = refreshFailedAt.get(name);
    if (failedAt !== undefined && now() - failedAt < REFRESH_BACKOFF_MS) {
      return expiresAt > now() ? { url: cfg.mcp, headers: { Authorization: `Bearer ${held.access_token}` }, source: 'cloud' } : null;
    }
    // The SDK refreshes a token only in its last minute; this one is handed to it as expired, so
    // the next authenticated call refreshes it first.
    const box = tokenBox(JSON.stringify({ ...held, expires_at: 0 }));
    const timed: typeof fetch = (input, init) => f(input, { ...init, signal: bounded(REFRESH_MS) });
    try {
      await cloudSdk(cfg, cfg.clientId, box.storage, timed).connection();
    } catch {
      /* judged below by what was stored */
    }
    let refreshed = false;
    try {
      if (box.changed()) {
        if (box.value === null) await secrets.delete(name);
        else if (JSON.parse(box.value)?.expires_at !== 0) {
          await secrets.set(name, box.value);
          refreshed = true;
        }
      }
    } catch {
      /* kept as it was */
    }
    if (refreshed) refreshFailedAt.delete(name);
    else refreshFailedAt.set(name, now());
    if (!refreshed && expiresAt <= now()) return null;
  }
  const token = (await read())?.access_token;
  return typeof token === 'string' ? { url: cfg.mcp, headers: { Authorization: `Bearer ${token}` }, source: 'cloud' } : null;
}
