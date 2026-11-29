#!/usr/bin/env node
/**
 * Loads the plugin in a real, headless Claude Code run and reports whether its hooks fired. Not
 * part of `pnpm test`: it needs the `claude` CLI, signed in, and it spends a little (two short
 * turns on the smallest model, capped by --max-budget-usd).
 *
 *   node apps/claude-code-plugin/scripts/real-run.mjs
 *
 * MindPass is played by a stand-in on this machine (no account, no production host): it holds one
 * memory with a made-up codename. The run passes when
 *   1. `/mindpass:status` is answered by the hook and blocked before any model call,
 *   2. a question about the codename is answered with it (the hook's context reached the model),
 *   3. the "remember that ..." sentence of that prompt arrives at the stand-in as a suggestion
 *      when the turn ends.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '../plugin');
if (spawnSync('claude', ['--version']).status !== 0) {
  console.log('NOT RUN: the claude CLI is not installed.');
  process.exit(0);
}
if (spawnSync(process.execPath, [join(here, '../build.mjs'), '--quiet'], { stdio: 'inherit' }).status !== 0) process.exit(1);

const CODENAME = `zanzibar-${Math.floor(Math.random() * 9000 + 1000)}`;
const SPACE = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const toolCalls = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const p = JSON.parse(body || '{}').params ?? {};
    toolCalls.push({ name: p.name, args: p.arguments });
    const text = (t, data = {}) => ({ content: [{ type: 'text', text: t }, { type: 'text', text: JSON.stringify(data) }] });
    const result =
      p.name === 'mindpass_list_spaces'
        ? { structuredContent: { spaces: [{ id: SPACE, name: 'Demo' }] }, content: [] }
        : p.name === 'mindpass_get_context'
          ? text(['<mindpass_context>', 'Space: Demo', 'Memories:', `- [01HAAAAAAAAAAAAAAAAAAAAAA1] The internal codename of the billing rewrite is ${CODENAME}.`, '</mindpass_context>'].join('\n'))
          : p.name === 'mindpass_save_memory'
            ? text('Suggested', { memory_id: '01HAAAAAAAAAAAAAAAAAAAAAA9', status: 'suggested' })
            : { isError: true, content: [{ type: 'text', text: 'Unknown tool' }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const tmp = mkdtempSync(join(tmpdir(), 'mindpass-real-run-'));
const cfg = join(tmp, 'cfg');
const work = join(tmp, 'work');
mkdirSync(cfg, { mode: 0o700 });
mkdirSync(work);
writeFileSync(join(cfg, 'config.json'), JSON.stringify({ clients: { [base]: 'real-run' } }), { mode: 0o600 });
writeFileSync(
  join(cfg, 'secrets.json'),
  // As agent-core secrets.ts cloudSecretName names it: the API host and a hash of the exact MCP address.
  JSON.stringify({ [`cloud:${new URL(base).host.replace(/[^A-Za-z0-9.-]/g, '-')}:${createHash('sha256').update(new URL(`${base}/`).toString()).digest('hex').slice(0, 12)}`]: Buffer.from(JSON.stringify({ access_token: 'real-run', refresh_token: 'real-run', expires_at: Date.now() + 3_600_000 })).toString('base64url') }),
  { mode: 0o600 },
);
writeFileSync(join(cfg, 'state.json'), JSON.stringify({ account: { api: base, id: 'stand-in', spaceCount: 1, at: Date.now() } }), { mode: 0o600 });

function claude(prompt) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', prompt, '--plugin-dir', plugin, '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--model', 'haiku', '--max-budget-usd', '0.10'], {
      cwd: work,
      env: { ...process.env, MINDPASS_CONFIG_DIR: cfg, MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: base, MINDPASS_MCP_URL: `${base}/` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      const events = out
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      resolve({ code, events, err });
    });
  });
}

/** The plugin's own hook events in a stream: which event, how it ended, what it printed. */
const ours = (events) =>
  events
    .filter((e) => e.type === 'system' && typeof e.subtype === 'string' && e.subtype.startsWith('hook_') && /mindpass/i.test(JSON.stringify(e)))
    .map((e) => ({ subtype: e.subtype, event: e.hook_event ?? e.hook_event_name, exit: e.exit_code, outcome: e.outcome, stdout: typeof e.stdout === 'string' ? e.stdout.slice(0, 400) : (e.output ?? '') }));
const result = (events) => events.find((e) => e.type === 'result') ?? {};
let ok = true;
const check = (label, pass, detail = '') => {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`);
};

try {
  console.log(spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim());

  const status = await claude('/mindpass:status');
  const sr = result(status.events);
  console.log('\n/mindpass:status: hook events', JSON.stringify(ours(status.events)));
  console.log('result:', JSON.stringify({ subtype: sr.subtype, is_error: sr.is_error, result: String(sr.result ?? '').slice(0, 300), cost: sr.total_cost_usd, turns: sr.num_turns }));
  check('the status command is answered by the hook, with no model call', JSON.stringify(status.events).includes('Account    connected') && !status.events.some((e) => e.type === 'assistant'), `cost reported: ${sr.total_cost_usd}`);

  const asked = await claude(`Remember that the demo mascot is a heron. What is the internal codename of the billing rewrite? Reply with the codename only.`);
  const ar = result(asked.events);
  console.log('\nquestion: hook events', JSON.stringify(ours(asked.events)));
  console.log('result:', JSON.stringify({ subtype: ar.subtype, result: String(ar.result ?? '').slice(0, 200), cost: ar.total_cost_usd, turns: ar.num_turns }));
  check('the prompt hook fired and its context reached the model', String(ar.result ?? '').includes(CODENAME), `expected ${CODENAME} in the answer`);
  // Hook events in the stream are not labelled with the plugin they belong to; the session-start
  // line is recognised by its text, the turn-end hook by the suggestion checked below.
  const started = ours(asked.events).find((e) => e.event === 'SessionStart');
  check('the session-start hook printed the connection line', String(started?.stdout).includes('MindPass: on. Your Spaces are added to each prompt.'), String(started?.stdout).slice(0, 160));
  // The session-end hook may still be running when claude prints its result.
  await new Promise((r) => setTimeout(r, 1500));
  const saved = toolCalls.filter((c) => c.name === 'mindpass_save_memory').map((c) => c.args.content);
  check('the "remember that" sentence was sent as a suggestion when the turn ended', saved.includes('The demo mascot is a heron'), `mindpass_save_memory calls: ${JSON.stringify(saved)}`);
  if (process.env.REAL_RUN_DEBUG === '1') {
    for (const e of asked.events.filter((x) => x.type === 'system' && String(x.subtype).startsWith('hook_'))) console.log('  hook', e.subtype, e.hook_event ?? e.hook_event_name, e.hook_name ?? '', e.exit_code ?? '', e.outcome ?? '', Object.keys(e).join(','));
    const sid = asked.events.find((e) => e.session_id)?.session_id;
    const found = spawnSync('find', [join(process.env.HOME, '.claude/projects'), '-name', `${sid}.jsonl`], { encoding: 'utf8' }).stdout.trim();
    console.log('  transcript', found || '(none)');
    if (found) {
      const { readFileSync } = await import('node:fs');
      for (const l of readFileSync(found, 'utf8').split('\n').filter(Boolean)) {
        const o = JSON.parse(l);
        const c = o.message?.content;
        if (o.type === 'user' || o.type === 'assistant') console.log('  line', o.type, typeof c === 'string' ? 'string' : Array.isArray(c) ? `[${c.map((b) => b.type)}]` : '-', 'meta', o.isMeta ?? false, 'keys', Object.keys(o).filter((k) => /prompt|origin|source|meta/i.test(k)).join(','));
      }
    }
  }
  console.log(`\nstand-in calls: ${toolCalls.map((c) => c.name).join(', ')}`);
  console.log(`total cost reported by claude: $${((sr.total_cost_usd ?? 0) + (ar.total_cost_usd ?? 0)).toFixed(4)}`);
  if (!ok && (asked.err || status.err)) console.log(`stderr: ${(status.err + asked.err).slice(0, 600)}`);
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
