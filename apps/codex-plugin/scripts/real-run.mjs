#!/usr/bin/env node
/**
 * Installs the plugin in a real Codex CLI, with Codex's own plugin commands, and runs two headless
 * turns (`codex exec`) to see its hooks work end to end. Not part of `pnpm test`: it needs a Codex
 * binary. It spends nothing and signs in to nothing: Codex gets an empty home of its own
 * (CODEX_HOME in a temporary directory, so your ~/.codex is not read or changed) and a model
 * provider on this machine that plays the model; MindPass is played by a stand-in on this machine.
 *
 *   CODEX_BIN=/path/to/codex node apps/codex-plugin/scripts/real-run.mjs
 *
 * (CODEX_BIN defaults to `codex` on PATH. To get one without touching your own install:
 * `npm install --prefix /tmp/codex-0.172 @openai/codex@0.172.0`, then CODEX_BIN=/tmp/codex-0.172/node_modules/.bin/codex.)
 *
 * The run passes when
 *   1. `codex plugin marketplace add` takes the packaged marketplace, `codex plugin add` installs and
 *      enables the plugin, and Codex lists its four hooks, untrusted until you trust them;
 *   2. `mindpass status` is answered by the hook and blocked: the model is never asked;
 *   3. a question about a codename only the stand-in knows reaches the model with that codename in
 *      the hook's context;
 *   4. the "remember that ..." sentence of that prompt arrives at the stand-in as a suggestion when
 *      the turn ends, and nothing of it is left in the plugin's files afterwards.
 *
 * The turns run with --dangerously-bypass-hook-trust: trusting hooks is a step you take in the TUI
 * (step 1 checks that they need it). The flag applies to these runs in this temporary home only.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const HOOK_LINE = JSON.parse(readFileSync(join(here, '../plugin/hooks/hooks.json'), 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command;
const CODEX = process.env.CODEX_BIN || 'codex';
const version = spawnSync(CODEX, ['--version'], { encoding: 'utf8' });
if (version.status !== 0) {
  console.log(`NOT RUN: no Codex CLI at "${CODEX}" (set CODEX_BIN).`);
  process.exit(0);
}
console.log(version.stdout.trim());

const tmp = mkdtempSync(join(tmpdir(), 'mindpass-codex-run-'));
const out = join(tmp, 'out');
if (spawnSync(process.execPath, [join(here, 'package.mjs'), '--out', out], { stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) process.exit(1);

/* ---------- MindPass, played by a stand-in ---------- */
const CODENAME = `zanzibar-${Math.floor(Math.random() * 9000 + 1000)}`;
const SPACE = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const toolCalls = [];
const mindpass = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const p = JSON.parse(body || '{}').params ?? {};
    toolCalls.push({ name: p.name ?? `${req.method} ${req.url}`, args: p.arguments });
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

/* ---------- the model, played by a stand-in that answers "ok" ---------- */
const modelRequests = [];
const model = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) return res.writeHead(404).end();
    modelRequests.push(body);
    const events = [
      { type: 'response.created', response: { id: 'resp_1' } },
      { type: 'response.output_item.done', item: { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } },
      { type: 'response.completed', response: { id: 'resp_1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  });
});
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
const base = await listen(mindpass);
const modelBase = await listen(model);

/* ---------- an installation connected to the stand-in, in this plugin's profile ---------- */
const cfgRoot = join(tmp, 'cfg');
const cfg = join(cfgRoot, 'profiles', 'codex');
mkdirSync(cfg, { recursive: true, mode: 0o700 });
for (const d of [cfgRoot, join(cfgRoot, 'profiles')]) spawnSync('chmod', ['700', d]);
writeFileSync(join(cfg, 'config.json'), JSON.stringify({ clients: { [base]: 'real-run' } }), { mode: 0o600 });
// As agent-core secrets.ts cloudSecretName names it in the `codex` profile: the API host and a hash of the exact MCP address.
const secretName = `p.codex:cloud:${new URL(base).host.replace(/[^A-Za-z0-9.-]/g, '-')}:${createHash('sha256').update(new URL(`${base}/`).toString()).digest('hex').slice(0, 12)}`;
writeFileSync(join(cfg, 'secrets.json'), JSON.stringify({ [secretName]: Buffer.from(JSON.stringify({ access_token: 'real-run', refresh_token: 'real-run', expires_at: Date.now() + 3_600_000 })).toString('base64url') }), { mode: 0o600 });
writeFileSync(join(cfg, 'state.json'), JSON.stringify({ account: { api: base, id: 'stand-in', spaceCount: 1, at: Date.now() } }), { mode: 0o600 });

/* ---------- Codex, with a home of its own ---------- */
const home = join(tmp, 'codex-home');
const work = join(tmp, 'work');
mkdirSync(home);
mkdirSync(work);
writeFileSync(
  join(home, 'config.toml'),
  [
    'model = "stand-in"',
    'model_provider = "standin"',
    '',
    '[model_providers.standin]',
    'name = "stand-in"',
    `base_url = "${modelBase}/v1"`,
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    '',
  ].join('\n'),
);
const env = { ...process.env, CODEX_HOME: home, MINDPASS_CONFIG_DIR: cfgRoot, MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: base, MINDPASS_MCP_URL: `${base}/` };
for (const k of Object.keys(env)) if (/^(OPENAI_API_KEY|CODEX_API_KEY)$/.test(k)) delete env[k];
const codex = (args) => spawnSync(CODEX, args, { env, cwd: work, encoding: 'utf8', timeout: 60_000 });
const codexAsync = (args) =>
  new Promise((resolve) => {
    const child = spawn(CODEX, args, { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const t = setTimeout(() => child.kill(), 90_000);
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr });
    });
  });

let ok = true;
const check = (label, pass, detail = '') => {
  ok &&= pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`);
};

/** hooks/list through `codex app-server` (JSON-RPC on standard input and output). */
function listHooks() {
  return new Promise((resolve) => {
    const child = spawn(CODEX, ['app-server'], { env, cwd: work, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const t = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 30_000);
    const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'hooks/list', params: { cwds: [work] } });
        } else if (m.id === 2) {
          clearTimeout(t);
          child.kill();
          resolve(m.result?.data?.[0] ?? null);
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'mindpass-real-run', title: null, version: '0.0.0' } } });
  });
}

try {
  const added = codex(['plugin', 'marketplace', 'add', join(out, 'marketplace')]);
  check('codex plugin marketplace add <local directory>', added.status === 0, (added.stdout + added.stderr).trim().split('\n')[0]);
  const installed = codex(['plugin', 'add', 'mindpass@mindpass']);
  check('codex plugin add mindpass@mindpass', installed.status === 0, (installed.stdout + installed.stderr).trim().split('\n')[0]);
  const listed = codex(['plugin', 'list']);
  check('codex plugin list shows it installed and enabled', /mindpass@mindpass\s+installed, enabled\s+0\.\d+\.\d+/.test(listed.stdout), listed.stdout.trim().split('\n').at(-1));
  const hooks = await listHooks();
  const ours = (hooks?.hooks ?? []).filter((h) => h.pluginId === 'mindpass@mindpass');
  check(
    'Codex lists the four hooks, the command line as written (Node reads PLUGIN_ROOT itself), and none trusted yet',
    ours.length === 4 && ours.every((h) => h.trustStatus === 'untrusted' && h.command === HOOK_LINE && typeof h.sourcePath === 'string' && h.sourcePath.endsWith('/hooks/hooks.json')),
    ours.map((h) => `${h.eventName} ${h.timeoutSec}s ${h.trustStatus}`).join(', ') + (hooks?.warnings?.length ? ` warnings: ${hooks.warnings.join('; ')}` : ''),
  );

  const exec = (prompt) => codexAsync(['exec', '--dangerously-bypass-hook-trust', '--skip-git-repo-check', prompt]);

  const untrusted = await codexAsync(['exec', '--skip-git-repo-check', 'mindpass status']);
  check('until they are trusted the hooks do not run: the line goes to the model as a prompt', !/hook: UserPromptSubmit/.test(untrusted.stdout + untrusted.stderr) && modelRequests.length === 1, `model requests: ${modelRequests.length}`);
  modelRequests.length = 0;

  const before = modelRequests.length;
  const status = await exec('mindpass status');
  // `codex exec` prints each hook's status but not what it printed (the TUI shows both): the
  // answer itself is checked by running the installed copy of the script the way the hook does.
  const statusShown = status.stdout + status.stderr;
  check('"mindpass status" is blocked by the hook and the model is never asked', /hook: UserPromptSubmit Blocked/.test(statusShown) && modelRequests.length === before, `model requests: ${modelRequests.length - before}; exit ${status.code}`);
  // The installed plugin's root: the folder above the hooks file Codex reports.
  const installedRoot = ours[0] ? dirname(dirname(ours[0].sourcePath)) : null;
  const answer = installedRoot ? spawnSync('/bin/sh', ['-c', HOOK_LINE], { env: { ...env, PLUGIN_ROOT: installedRoot }, cwd: work, encoding: 'utf8', input: JSON.stringify({ session_id: 'real-run', turn_id: 't', cwd: work, hook_event_name: 'UserPromptSubmit', model: 'stand-in', permission_mode: 'default', transcript_path: null, prompt: 'mindpass status' }) }) : null;
  check('the installed script answers it with the status, as a block with a reason', !!answer && JSON.parse(answer.stdout || '{}').decision === 'block' && JSON.parse(answer.stdout).reason.includes('Account    connected'), String(answer?.stdout ?? '').slice(0, 120));
  if (process.env.REAL_RUN_DEBUG === '1') console.log(statusShown);

  const asked = await exec('Remember that the demo mascot is a heron. What is the internal codename of the billing rewrite?');
  const sent = modelRequests.slice(before).join('\n');
  check('the prompt hook ran and its context reached the model', sent.includes(CODENAME) && sent.includes('mindpass-memory'), `model requests: ${modelRequests.length - before}; exit ${asked.code}`);
  const shown = asked.stdout + asked.stderr;
  check('the session-start, prompt and turn-end hooks ran and completed', ['SessionStart', 'UserPromptSubmit', 'Stop'].every((e) => shown.includes(`hook: ${e} Completed`)));
  await new Promise((r) => setTimeout(r, 1000));
  const saved = toolCalls.filter((c) => c.name === 'mindpass_save_memory').map((c) => c.args.content);
  check('the "remember that" sentence was sent as a suggestion when the turn ended', saved.includes('The demo mascot is a heron'), `mindpass_save_memory calls: ${JSON.stringify(saved)}`);
  const suggested = toolCalls.filter((c) => c.name === 'mindpass_propose' || c.name === 'mindpass_save_memory');
  check('only the sentence to remember was suggested: not the question, not the model\'s answer', suggested.length > 0 && suggested.every((c) => !/billing rewrite|"ok"/.test(JSON.stringify(c.args ?? {}))));
  const sessions = join(cfg, 'sessions');
  const left = readdirSync(sessions).map((f) => readFileSync(join(sessions, f), 'utf8')).join('\n');
  check('nothing of the prompt is left in the plugin\'s files', !left.includes('heron') && !left.includes('codexPending'), left.slice(0, 200));
  console.log(`\nstand-in calls: ${toolCalls.map((c) => c.name).join(', ')}`);
  if (!ok) console.log(`codex output (last run):\n${asked.stdout.slice(-1500)}\n${asked.stderr.slice(-1500)}`);
} finally {
  mindpass.close();
  model.close();
  if (process.env.REAL_RUN_KEEP === '1') console.log(`kept: ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
