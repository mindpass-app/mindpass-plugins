#!/usr/bin/env node
/**
 * Measures what the prompt hook costs on this machine, as wall-clock time of the whole process
 * (start node, read the event, do the work, print, exit), which is what a user waits for.
 *
 *   pnpm --filter @mindpass/claude-code-plugin measure
 *
 * Cases:
 *   node alone          `node -e ""`, the floor nothing here can go below
 *   not connected       the hook with no connection: its own overhead (no network, no keychain)
 *   connected           the hook against a stand-in MindPass on this machine that answers at once:
 *                       overhead plus one local HTTP round trip (the Space list is asked for
 *                       once and remembered; token file, no keychain)
 *   connected, keychain the same with the tokens in the OS keychain (macOS only; adds one run of
 *                       /usr/bin/security). Only with MEASURE_KEYCHAIN=1: it writes one item to
 *                       the login keychain and removes it.
 *
 *   turn end            the Stop hook reading 400 KB of new transcript and finding nothing to suggest
 *
 * Network time to the real MindPass is not included: it depends on where the user is.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../plugin/dist/mindpass.mjs');
const RUNS = Number(process.env.MEASURE_RUNS ?? 30);
const SPACE = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const context = ['<mindpass_context>', 'Space: Work', 'Memories:', ...Array.from({ length: 12 }, (_, i) => `- [01HAAAAAAAAAAAAAAAAAAAAA${String(i).padStart(2, '0')}] Memory ${i}: the release branch is cut on Tuesdays and the team prefers pnpm.`), '</mindpass_context>'].join('\n');

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const name = JSON.parse(body || '{}').params?.name;
    const result = name === 'mindpass_list_spaces' ? { structuredContent: { spaces: [{ id: SPACE, name: 'Work' }] }, content: [] } : { content: [{ type: 'text', text: context }, { type: 'text', text: '{}' }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const tmp = mkdtempSync(join(tmpdir(), 'mindpass-measure-'));
const env = (dir, extra = {}) => ({ PATH: process.env.PATH, HOME: process.env.HOME, MINDPASS_CONFIG_DIR: join(tmp, dir), MINDPASS_API_URL: base, MINDPASS_MCP_URL: `${base}/`, ...extra });
const tokens = JSON.stringify({ access_token: 'measure', refresh_token: 'measure', expires_at: Date.now() + 3_600_000 });
// As agent-core secrets.ts cloudSecretName names it: the API host and a hash of the exact MCP address.
const secretName = `cloud:${new URL(base).host.replace(/[^A-Za-z0-9.-]/g, '-')}:${createHash('sha256').update(new URL(`${base}/`).toString()).digest('hex').slice(0, 12)}`;

function connect(dir, store) {
  const d = join(tmp, dir);
  spawnSync(process.execPath, [script, 'resume'], { env: env(dir, { MINDPASS_SECRET_STORE: store }) });
  writeFileSync(join(d, 'config.json'), JSON.stringify({ clients: { [base]: 'measure-client' } }), { mode: 0o600 });
  if (store === 'file') writeFileSync(join(d, 'secrets.json'), JSON.stringify({ [secretName]: Buffer.from(tokens).toString('base64url') }), { mode: 0o600 });
  else spawnSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s app.mindpass.agent -a ${secretName} -w ${Buffer.from(tokens).toString('base64url')}\n` });
}

/** Asynchronous, so the stand-in server in this process can answer while the hook runs. */
function once(args, e, input) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(process.execPath, args, { env: e, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', () => resolve({ ms: performance.now() - started, out }));
    child.stdin.end(input);
  });
}

async function measure(label, args, e, input, expectContext) {
  const times = [];
  for (let i = 0; i < RUNS + 3; i++) {
    // A new session each time, so the context is added every run (the same text is not repeated within one session).
    const r = await once(args, e, input.replace('SESSION', `measure-${label.length}-${i}`));
    if (expectContext && !r.out.includes('additionalContext')) throw new Error(`${label}: the hook added no context`);
    if (i >= 3) times.push(r.ms);
  }
  times.sort((a, b) => a - b);
  const at = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))].toFixed(0).padStart(4);
  console.log(`${label.padEnd(22)} median ${at(0.5)} ms   p90 ${at(0.9)} ms   min ${times[0].toFixed(0).padStart(4)} ms   (${RUNS} runs)`);
  return times[Math.floor(times.length / 2)];
}

const event = JSON.stringify({ session_id: 'SESSION', cwd: tmp, hook_event_name: 'UserPromptSubmit', prompt: 'When do we cut the release branch?' });
try {
  console.log(`node ${process.version} on ${process.platform} ${process.arch}`);
  const floor = await measure('node alone', ['-e', ''], env('none'), '', false);
  const idle = await measure('not connected', [script, 'hook'], env('none', { MINDPASS_SECRET_STORE: 'file' }), event, false);
  connect('file', 'file');
  const file = await measure('connected', [script, 'hook'], env('file', { MINDPASS_SECRET_STORE: 'file' }), event, true);
  console.log(`the hook's own overhead: ${(idle - floor).toFixed(0)} ms over starting node when idle, ${(file - floor).toFixed(0)} ms with a local round trip`);
  // The end of a turn with nothing to suggest: read 400 KB of new transcript (the size one real
  // turn added in a test run) and find no candidate. No network.
  const transcript = join(tmp, 'turn.jsonl');
  const record = JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(200_000) }] } });
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'What time is it?' } })}\n${record}\n${record}\n`);
  await measure('turn end, no suggestion', [script, 'hook'], env('file', { MINDPASS_SECRET_STORE: 'file' }), JSON.stringify({ session_id: 'SESSION', cwd: tmp, hook_event_name: 'Stop', stop_hook_active: false, transcript_path: transcript }), false);
  if (process.platform === 'darwin' && process.env.MEASURE_KEYCHAIN === '1') {
    connect('keychain', 'auto');
    try {
      const chain = await measure('connected, keychain', [script, 'hook'], env('keychain'), event, true);
      console.log(`reading the token from the keychain adds ${(chain - file).toFixed(0)} ms`);
    } finally {
      spawnSync('/usr/bin/security', ['delete-generic-password', '-s', 'app.mindpass.agent', '-a', secretName]);
    }
  }
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
