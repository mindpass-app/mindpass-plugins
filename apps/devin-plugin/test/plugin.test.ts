/**
 * The plugin without a network: its files, its helpers, and the bundled script run as a process the way Devin runs a
 * plugin hook (the event as JSON on standard input, https://docs.devin.ai/cli/extensibility/hooks/overview.md), against
 * a stand-in MindPass on 127.0.0.1 that records every request. The events are shaped as Devin documents them
 * (https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks.md): `session_id` and `prompt_id` on every one, the
 * event's own fields, and the Claude-format extras Devin's binary also sends (`cwd`, `transcript_path`).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { candidatesOf, cloudSecretName, DEFAULTS, fileStore, keepFromPrompt, LIMITS, PENDING_KEY, PENDING_MAX_AGE_MS, sessionStore, useProfile } from '@mindpass/agent-core';
import { CLIENT, CLIENT_NAME, connectInTerminal, HELP, OPTIONS, PROFILE } from '../src/commands.ts';
import { HOOK_LIMIT_MS, HOOK_TIMEOUT_SEC, SESSION_END_LIMIT_MS, SESSION_END_TIMEOUT_SEC } from '../src/limits.ts';
import { block, forDevin } from '../src/output.ts';
import { isDevinCommand, ownSkill } from '../src/slash.ts';
// @ts-expect-error a plain .mjs script, no types
import { SKILLS, skillText } from '../scripts/skills.mjs';

const APP = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = join(APP, 'plugin');
const SCRIPT = join(PLUGIN, 'dist/mindpass.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'mindpass-devin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/* ---------- a stand-in MindPass that records what it is sent ---------- */
const SPACE = '01HZZZZZZZZZZZZZZZZZZZZZZA';
interface Seen {
  tool: string | null;
  args: Record<string, unknown>;
  body: string;
}
let seen: Seen[] = [];
/** While set, a save answers 503 (a failure that may pass). */
let failSaves = false;
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let p: { name?: string; arguments?: Record<string, unknown> } = {};
      try {
        p = (JSON.parse(body || '{}') as { params?: typeof p }).params ?? {};
      } catch {
        /* a form post */
      }
      seen.push({ tool: p.name ?? null, args: p.arguments ?? {}, body });
      // The browser sign-in's own requests: a registration, and /authorize asked signed out (sent on to a sign-in page).
      if (req.url === '/oauth/register') {
        res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ client_id: 'client-browser' }));
        return;
      }
      if (req.url?.startsWith('/authorize?')) {
        res.writeHead(302, { Location: `${base}/signin` }).end();
        return;
      }
      if (failSaves && p.name === 'mindpass_save_memory') {
        res.writeHead(503).end('busy');
        return;
      }
      const text = (t: string, data = {}) => ({ content: [{ type: 'text', text: t }, { type: 'text', text: JSON.stringify(data) }] });
      const result =
        p.name === 'mindpass_list_spaces'
          ? { structuredContent: { spaces: [{ id: SPACE, name: 'Work' }] }, content: [] }
          : p.name === 'mindpass_get_context'
            ? text(['<mindpass_context>', 'Space: Work', 'Memories:', '- [01HAAAAAAAAAAAAAAAAAAAAAA1] The release branch is cut on Tuesdays.', '</mindpass_context>'].join('\n'))
            : p.name === 'mindpass_save_memory'
              ? text('Suggested', { memory_id: '01HAAAAAAAAAAAAAAAAAAAAAA9', status: 'suggested' })
              : { isError: true, content: [{ type: 'text', text: 'Unknown tool' }] };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let n = 0;
/** A fresh configuration root; `connected` stores this plugin's tokens for the stand-in in its own profile. */
async function setup(opts: { connected?: boolean } = {}): Promise<{ root: string; dir: string; env: Record<string, string> }> {
  const root = join(tmp, `cfg-${++n}`);
  const dir = join(root, 'profiles', PROFILE);
  const env = { PATH: process.env.PATH ?? '', HOME: tmp, MINDPASS_CONFIG_DIR: root, MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: base, MINDPASS_MCP_URL: `${base}/` };
  if (opts.connected) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ clients: { [base]: 'client-1' } }), { mode: 0o600 });
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ account: { api: base, id: 'acct-1', spaceCount: 1, at: Date.now() } }), { mode: 0o600 });
    useProfile(PROFILE);
    try {
      await fileStore(dir).set(cloudSecretName(base, `${base}/`), JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_at: Date.now() + 3_600_000 }));
    } finally {
      useProfile(null);
    }
  }
  return { root, dir, env };
}

/** The script as a hook runs it: the event on standard input, asynchronously so the stand-in can answer. */
function run(args: string[], stdin: string, env: Record<string, string>, cwd = tmp): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

const SESSION = '3f8d1c2a-0000-4000-8000-000000000001';
/** An event as Devin sends it. */
const event = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ hook_event_name: name, session_id: SESSION, cwd: tmp, transcript_path: '/nonexistent/devin.jsonl', ...extra });
const prompt = (text: string, extra: Record<string, unknown> = {}) => event('UserPromptSubmit', { prompt_id: 'b71e9d40-0001', prompt: text, ...extra });
const stop = (extra: Record<string, unknown> = {}) => event('Stop', { prompt_id: 'b71e9d40-0001', stop_hook_active: false, last_assistant_message: 'Remember that the assistant said this.', ...extra });
const HOOK_LINE = `node -e "import(require('url').pathToFileURL((process.env.DEVIN_PLUGIN_ROOT||process.env.PLUGIN_ROOT||process.env.CLAUDE_PLUGIN_ROOT)+'/dist/mindpass.mjs')).catch(()=>{})" hook`;
const sessionFile = (dir: string) => join(dir, 'sessions', `${SESSION}.json`);
const blocked = (reason: unknown) => ({ decision: 'block', reason, systemMessage: reason });
const pendingIn = (dir: string) => (existsSync(sessionFile(dir)) ? JSON.parse(readFileSync(sessionFile(dir), 'utf8'))[PENDING_KEY] : undefined);
const out = async (input: string, env: Record<string, string>, cwd?: string) => {
  const r = await run(['hook'], input, env, cwd);
  expect([r.status, r.stderr]).toEqual([0, '']);
  return r.stdout ? JSON.parse(r.stdout) : null;
};

describe('the plugin directory', () => {
  const json = (p: string) => JSON.parse(readFileSync(join(PLUGIN, p), 'utf8'));

  it("is in Devin's own layout: .devin-plugin/plugin.json, a root hooks.json, skills; nothing Devin would read a second time", () => {
    const m = json('.devin-plugin/plugin.json');
    // The name is the /mindpass: namespace: lowercase, single separators (plugins/overview.md, "Manifest").
    expect(m.name).toBe('mindpass');
    expect(m.name).toMatch(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/);
    expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
    // Local agents only: an install recorded in Devin Cloud would otherwise run the hooks on cloud VMs too.
    expect(m.platforms).toEqual(['local']);
    expect(readFileSync(join(PLUGIN, m.logo)).subarray(1, 4).toString()).toBe('PNG');
    // No Claude-layout manifest or hooks/hooks.json (Devin loads that too, for Claude plugins: the hooks would run
    // twice), no root plugin.json (read as an Agent Plugins manifest), no MCP server, no rules.
    expect(readdirSync(PLUGIN).sort()).toEqual(['.devin-plugin', 'LICENSE', 'README.md', 'assets', 'dist', 'hooks.json', 'skills']);
    expect(Object.keys(m).sort()).toEqual(['author', 'description', 'homepage', 'keywords', 'license', 'logo', 'name', 'platforms', 'version']);
  });

  it('hooks.json: the whole file is the events object, one command line for each event, timeouts in seconds', () => {
    const h = json('hooks.json');
    // As in Devin's own plugin template (CognitionAI/plugin-template, plugins/kitchen-sink/hooks.json): no wrapper key.
    expect(Object.keys(h).sort()).toEqual(['PostCompaction', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    for (const [name, groups] of Object.entries(h) as [string, { matcher?: string; hooks: Record<string, unknown>[] }[]][]) {
      expect(groups).toHaveLength(1);
      expect(groups[0]!.matcher).toBeUndefined();
      // Devin's hook config has no `args` (its binary's ClaudeHookConfig: type, command, prompt, timeout, powershell,
      // working_directory, show_output, blocking, fail_closed): the command is one line its shell runs. No path is
      // pasted into it: Node reads the plugin root Devin puts in the hook's environment.
      expect(groups[0]!.hooks).toEqual([{ type: 'command', command: HOOK_LINE, timeout: name === 'SessionEnd' ? SESSION_END_TIMEOUT_SEC : HOOK_TIMEOUT_SEC }]);
    }
  });

  it('the skills: one per command, user-only, matching scripts/skills.mjs, running nothing, with nothing the picker would keep', () => {
    expect(readdirSync(join(PLUGIN, 'skills')).sort()).toEqual(Object.keys(SKILLS).sort());
    for (const name of Object.keys(SKILLS)) {
      const text = readFileSync(join(PLUGIN, 'skills', name, 'SKILL.md'), 'utf8');
      expect(text).toBe(skillText(name));
      expect(text).toMatch(/\ntriggers:\n {2}- user\n---\n/);
      expect(ownSkill(text)?.name).toBe(name);
      // The skill's text may be what the prompt hook sees: nothing in it may become a suggestion.
      expect(candidatesOf(text)).toEqual([]);
      expect(text).toContain('Do not run any command');
    }
  });

  it('the bundle is one file with nothing to install next to it', () => {
    expect(readdirSync(join(PLUGIN, 'dist'))).toEqual(['mindpass.mjs']);
    const text = readFileSync(SCRIPT, 'utf8');
    expect(statSync(SCRIPT).size).toBeLessThan(250 * 1024);
    const imported = [...text.matchAll(/^import .* from ["']([^"']+)["'];?$/gm)].map((m) => m[1]!);
    expect(imported.length).toBeGreaterThan(0);
    for (const i of imported) expect(i.startsWith('node:')).toBe(true);
    expect(text).not.toMatch(/\brequire\(/);
  });

  it('the hook line, run by a shell, starts the script with whichever plugin-root variable Devin sets', async () => {
    if (process.platform === 'win32') return;
    const { env } = await setup();
    // A plugin root with characters a shell would act on, had the path been pasted into the line.
    const odd = join(tmp, 'odd $HOME `id` "q" root');
    mkdirSync(join(odd, 'dist'), { recursive: true });
    writeFileSync(join(odd, 'dist/mindpass.mjs'), readFileSync(SCRIPT));
    const sh = (vars: Record<string, string>) => spawnSync('/bin/sh', ['-c', HOOK_LINE], { input: event('SessionStart', { source: 'startup' }), encoding: 'utf8', env: { ...env, ...vars } });
    // DEVIN_PLUGIN_ROOT (v3000 changelog: "Hooks contributed by a plugin also get DEVIN_PLUGIN_ROOT"), PLUGIN_ROOT and
    // CLAUDE_PLUGIN_ROOT (also given to hook commands, for Claude plugins).
    for (const v of ['DEVIN_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT']) {
      const r = sh({ [v]: odd });
      expect([v, r.status, r.stderr]).toEqual([v, 0, '']);
      expect(JSON.parse(r.stdout)).toEqual({ systemMessage: 'MindPass: not connected. Run mindpass connect to add your Spaces to prompts.' });
    }
    // DEVIN_PLUGIN_ROOT comes first.
    expect(JSON.parse(sh({ DEVIN_PLUGIN_ROOT: odd, PLUGIN_ROOT: join(tmp, 'missing') }).stdout).systemMessage).toContain('not connected');
    // Without one, or with a wrong one, it does nothing and exits 0.
    for (const vars of [{}, { DEVIN_PLUGIN_ROOT: join(tmp, 'missing') }] as Record<string, string>[]) {
      const x = sh(vars);
      expect([x.status, x.stdout, x.stderr]).toEqual([0, '', '']);
    }
  });

  it('the process stops itself before Devin would give up on it', () => {
    expect(HOOK_LIMIT_MS).toBeGreaterThan(LIMITS.budgetMs[1]);
    expect(HOOK_LIMIT_MS).toBeGreaterThan(DEFAULTS.saveBudgetMs);
    expect(HOOK_LIMIT_MS).toBeLessThan(HOOK_TIMEOUT_SEC * 1000);
    expect(SESSION_END_LIMIT_MS).toBeGreaterThan(DEFAULTS.sessionEndSaveBudgetMs);
    expect(SESSION_END_LIMIT_MS).toBeLessThan(SESSION_END_TIMEOUT_SEC * 1000);
  });

  it('is its own app in MindPass', () => {
    expect([CLIENT, CLIENT_NAME, PROFILE]).toEqual(['devin', 'Devin plugin', 'devin']);
    expect(CLIENT_NAME).not.toMatch(/mindpass/i);
    expect(OPTIONS.say('space', 'Work')).toBe('mindpass space Work');
  });
});

describe('what is printed for Devin', () => {
  it('only the fields Devin documents, for the events that take them', () => {
    const a = { context: '<mindpass-memory>x</mindpass-memory>', line: 'MindPass: used 1 memory' };
    expect(forDevin('UserPromptSubmit', a)).toEqual({ systemMessage: a.line, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: a.context } });
    expect(forDevin('UserPromptSubmit', { line: 'only a line' })).toBeNull();
    expect(forDevin('SessionStart', a)).toEqual({ systemMessage: a.line });
    expect(forDevin('Stop', a)).toEqual({ systemMessage: a.line });
    for (const e of ['SessionEnd', 'PostCompaction', 'PreToolUse', undefined]) expect(forDevin(e, a)).toBeNull();
    expect(forDevin('Stop', {})).toBeNull();
    // The answer also as systemMessage: shown twice at worst, never not at all.
    expect(block('  answer  ')).toEqual({ decision: 'block', reason: 'answer', systemMessage: 'answer' });
    expect(block('')).toEqual(blocked('MindPass.'));
  });

  it('`mindpass connect code` from a prompt points to a terminal and holds no code', () => {
    for (const why of ['asked', 'no_browser'] as const) {
      const text = connectInTerminal('/opt/plugins/mindpass/dist/mindpass.mjs', why);
      expect(text).toContain('node "/opt/plugins/mindpass/dist/mindpass.mjs" connect --code');
      expect(text).not.toMatch(/code: |[A-Z0-9]{4}-[A-Z0-9]{4}/);
    }
    expect(connectInTerminal('/x')).toBe(connectInTerminal('/x', 'asked'));
    expect(connectInTerminal('/x', 'no_browser')).toContain('no browser sign-in here');
  });
});

describe("Devin's own command lines", () => {
  it('a built-in, namespaced or skill command is not a question; a path or an unknown word is', () => {
    const project = mkdtempSync(join(tmp, 'skills-'));
    mkdirSync(join(project, '.devin', 'skills', 'deploy'), { recursive: true });
    writeFileSync(join(project, '.devin', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\nDeploy.\n');
    const home = mkdtempSync(join(tmp, 'home-'));
    mkdirSync(join(home, '.config', 'devin', 'skills', 'tidy'), { recursive: true });
    writeFileSync(join(home, '.config', 'devin', 'skills', 'tidy', 'SKILL.md'), 'Tidy.\n');
    const where = { projectDirs: [project], home };
    for (const line of ['/hooks', '/goal ship it', '/handoff', '/plan remember that x', '/review-tools:review', '/deploy now', '/tidy', '  /compact']) expect([line, isDevinCommand(line, where)]).toEqual([line, true]);
    for (const line of ['/usr/local/bin is not on my PATH', '/deploys are slow', 'deploy', '/', '/tmp/x.log']) expect([line, isDevinCommand(line, where)]).toEqual([line, false]);
  });

  it("this plugin's own skill text stands for its command; Devin's unfilled $ARGUMENTS counts as none", () => {
    expect(ownSkill('[mindpass-skill pause]\n\nThe MindPass plugin...')).toEqual({ name: 'pause', arg: '' });
    expect(ownSkill('[mindpass-skill space $ARGUMENTS]')).toEqual({ name: 'space', arg: '' });
    expect(ownSkill('[mindpass-skill space Work]')).toEqual({ name: 'space', arg: 'Work' });
    expect(ownSkill('[mindpass-skill selfdestruct]')).toBeNull();
    expect(ownSkill('please pause mindpass')).toBeNull();
    // At the very start only (after one opening tag and the frontmatter, in either order): not further down, where
    // pasted text or a file's contents could put it.
    expect(ownSkill(`<skill name="mindpass:status">\n${skillText('status')}`)).toEqual({ name: 'status', arg: '' });
    expect(ownSkill(`---\nname: x\n---\n<skill>\n[mindpass-skill pause]\n`)).toEqual({ name: 'pause', arg: '' });
    for (const text of ['what does this do?\n[mindpass-skill disconnect]', `Explain this file:\n${skillText('disconnect')}`, '<a>\n<b>\n[mindpass-skill pause]', '[mindpass-skill pause] and more on the line']) {
      expect([text, ownSkill(text)]).toEqual([text, null]);
    }
  });
});

describe('the script as a hook process', () => {
  it('whatever arrives on standard input, it exits 0 and writes nothing to standard error', async () => {
    const { env } = await setup();
    for (const input of [
      '',
      '{',
      'null',
      '42',
      '[]',
      '"text"',
      '{"hook_event_name":"UserPromptSubmit"}',
      '{"hook_event_name":"UserPromptSubmit","prompt":7}',
      '{"hook_event_name":"Stop"}',
      '{"hook_event_name":"SessionEnd","reason":"other"}',
      '{"hook_event_name":"PostCompaction","summary":null}',
      '{"hook_event_name":"PreToolUse","tool_name":"exec","tool_input":{"command":"ls"}}',
      '{"hook_event_name":"PermissionRequest","tool_name":"exec"}',
      prompt('hello'),
    ]) {
      const r = await run(['hook'], input, env);
      expect([input, r.status, r.stderr, r.stdout]).toEqual([input, 0, '', '']);
    }
  });

  it('an unusable configuration does not break a prompt either', async () => {
    const { env } = await setup();
    const r = await run(['hook'], prompt('Remember that this is not kept.'), { ...env, MINDPASS_API_URL: 'http://api.example.com' });
    expect([r.status, r.stderr, r.stdout]).toEqual([0, '', '']);
  });

  it('a prompt gets context in the shape Devin takes, once per session for the same text', async () => {
    const { env, dir } = await setup({ connected: true });
    seen = [];
    const o = await out(prompt('When is the release branch cut?'), env);
    expect(Object.keys(o).sort()).toEqual(['hookSpecificOutput', 'systemMessage']);
    expect(Object.keys(o.hookSpecificOutput).sort()).toEqual(['additionalContext', 'hookEventName']);
    expect(o.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(o.hookSpecificOutput.additionalContext).toMatch(/^<mindpass-memory/);
    expect(o.hookSpecificOutput.additionalContext).toContain('The release branch is cut on Tuesdays.');
    expect(o.systemMessage).toMatch(/^MindPass: used 1 memory from "Work" \(\d+ ms\): "The release branch is cut on Tuesdays/);
    expect(seen.find((c) => c.tool === 'mindpass_get_context')!.args.query).toBe('When is the release branch cut?');
    // Not the session id, the prompt id or the working directory.
    expect(seen.some((c) => c.body.includes(SESSION) || c.body.includes('b71e9d40') || c.body.includes(tmp))).toBe(false);
    expect(await out(prompt('When is the release branch cut?', { prompt_id: 'b71e9d40-0002' }), env)).toBeNull();
    // A context per prompt: another question gets its own lookup (and the same text, already in the conversation, is
    // not added again).
    seen = [];
    await out(prompt('Which branch do we release from?', { prompt_id: 'b71e9d40-0003' }), env);
    expect(seen.filter((c) => c.tool === 'mindpass_get_context').map((c) => c.args.query)).toEqual(['Which branch do we release from?']);
    // Its files are in its own profile.
    expect(existsSync(join(dir, 'state.json'))).toBe(true);
    expect(readdirSync(join(dir, '..', '..')).sort()).toEqual(['profiles']);
  });

  it('after a compaction (PostCompaction) the same context is added again at the next prompt', async () => {
    const { env } = await setup({ connected: true });
    expect((await out(prompt('When is the release branch cut?'), env)).hookSpecificOutput).toBeDefined();
    expect(await out(prompt('When is the release branch cut?'), env)).toBeNull();
    expect(await out(event('PostCompaction', { prompt_id: 'b71e9d40-0001', summary: 'The user asked about releases.' }), env)).toBeNull();
    expect((await out(prompt('When is the release branch cut?'), env)).hookSpecificOutput.additionalContext).toContain('Tuesdays');
    // A compaction in another session forgets nothing here.
    expect(await out(event('PostCompaction', { session_id: 'another-session', summary: null }), env)).toBeNull();
    expect(await out(prompt('When is the release branch cut?'), env)).toBeNull();
  });

  it('`mindpass <command>` is answered and the prompt blocked; nothing of it is sent or kept', async () => {
    const { env, dir } = await setup({ connected: true });
    seen = [];
    expect(await out(prompt('  mindpass pause  '), env)).toEqual(blocked(expect.stringContaining('MindPass: paused.')));
    expect((await out(prompt('MindPass Status'), env)).reason).toContain('State      paused');
    expect(await out(prompt('/mindpass:resume'), env)).toEqual(blocked('MindPass: on again.'));
    expect(await out(prompt('mindpass'), env)).toEqual(blocked(HELP));
    expect(await out(prompt('mindpass help'), env)).toEqual(blocked(HELP));
    expect((await out(prompt('mindpass space'), env)).reason).toContain('MindPass: Spaces for this computer:\n  - Work');
    // The block carries nothing else (Devin's output types are strict).
    expect(Object.keys(await out(prompt('mindpass status'), env)).sort()).toEqual(['decision', 'reason', 'systemMessage']);
    expect(seen.filter((c) => c.tool === 'mindpass_get_context')).toEqual([]);
    expect(seen.some((c) => /mindpass (pause|status|resume)/i.test(c.body))).toBe(false);
    expect(existsSync(sessionFile(dir))).toBe(false);
    // An unknown command, or a sentence that mentions one, is an ordinary prompt.
    seen = [];
    expect(JSON.stringify(await out(prompt('mindpass selfdestruct now'), env))).not.toContain('"decision"');
    expect(JSON.stringify(await out(prompt('what does mindpass connect do?'), env))).not.toContain('"decision"');
    expect(seen.filter((c) => c.tool === 'mindpass_get_context')).toHaveLength(2);
  });

  it('a real prompt that starts with the words of a command goes to the model and changes nothing', async () => {
    const { env, dir } = await setup({ connected: true });
    const secrets = readFileSync(join(dir, 'secrets.json'), 'utf8');
    for (const text of ['mindpass pause button does nothing when clicked, fix it', 'mindpass status endpoint returns 500 - why?', 'Mindpass connect flow: write tests for it', 'mindpass disconnect handler leaks sockets', 'mindpass space\nthe space picker is broken']) {
      expect([text, JSON.stringify(await out(prompt(text), env)).includes('"decision"')]).toEqual([text, false]);
    }
    await new Promise((r) => setTimeout(r, 600));
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    expect(state.paused).toBeUndefined();
    expect(state.connecting).toBeUndefined();
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toBe(secrets);
  });

  it('`mindpass connect code` in a prompt, and `mindpass connect` where no browser can open, start nothing and name the terminal command; no code is ever in a block', async () => {
    const { env, dir } = await setup();
    for (const text of ['mindpass connect code', 'mindpass connect --code', '/mindpass:connect code', '[mindpass-skill connect code]\n\nThe MindPass plugin answers this line itself', skillText('connect').replace('$ARGUMENTS', 'code')]) {
      const o = await out(prompt(text), env);
      expect(o).toEqual(blocked(connectInTerminal(SCRIPT)));
    }
    // Over SSH the browser sign-in would connect with a code by itself: that is not started from the prompt either.
    for (const text of ['mindpass connect', '/mindpass:connect', skillText('connect')]) {
      const o = await out(prompt(text), { ...env, SSH_CONNECTION: '10.0.0.2 50022 10.0.0.1 22' });
      expect(o).toEqual(blocked(connectInTerminal(SCRIPT, 'no_browser')));
    }
    // Nothing was registered, no device flow was started.
    await new Promise((r) => setTimeout(r, 600));
    expect(seen.filter((c) => c.body.includes('client_name') || c.body.includes('device'))).toEqual([]);
    expect(existsSync(join(dir, 'state.json')) ? JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).connecting : undefined).toBeUndefined();
    // While a terminal connect waits for its approval, `mindpass status` in a prompt leaves its code out; the terminal
    // status shows it.
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // The page address carries the code too, in another form.
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ connecting: { api: base, userCode: 'WXYZ-2345', verificationUri: 'https://mindpass.app/device?user_code=WXYZ2345', expiresAt: Date.now() + 600_000 } }), { mode: 0o600 });
    const s = await out(prompt('mindpass status'), env);
    expect(s.reason).toMatch(/^MINDPASS<<STATUS<+\nState      on\nConnect    the code is shown in the terminal where you ran connect\nAccount    /);
    expect(JSON.stringify(s)).not.toMatch(/WXYZ|2345|user_code/);
    const terminal = (await run(['status'], '', env)).stdout;
    expect(terminal).toContain('Connect    enter WXYZ-2345 at https://mindpass.app/device?user_code=WXYZ2345');
    expect(terminal).toContain('WXYZ-2345');
  });

  it('`mindpass connect` in a prompt starts the browser sign-in in a process of its own and answers with its address, never a code', async () => {
    const { env, dir } = await setup();
    // A display, so that a Linux run takes the browser path too; no browser is started (MINDPASS_OPEN_BROWSER=0).
    const desk = { ...env, DISPLAY: ':0', MINDPASS_OPEN_BROWSER: '0' };
    seen = [];
    const o = await out(prompt('mindpass connect'), desk);
    const waiting = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).connecting as { userCode: string; browserUrl: string; pid: number };
    try {
      expect(waiting.userCode).toBe('');
      const authorize = new URL(waiting.browserUrl);
      expect(authorize.origin + authorize.pathname).toBe(`${base}/authorize`);
      expect(new URL(authorize.searchParams.get('redirect_uri')!).hostname).toBe('127.0.0.1');
      expect(o.decision).toBe('block');
      expect(o.reason).toContain('MindPass: to connect, open this address in a browser on this computer:');
      expect(o.reason).toContain(waiting.browserUrl);
      expect(o.reason).toContain('mindpass connect code');
      expect(o.reason).not.toContain('MindPass: connect this computer');
      // Registered as this plugin's own app; no device flow.
      expect(seen.some((c) => c.body.includes('"client_name":"Devin plugin"'))).toBe(true);
      expect(seen.filter((c) => c.body.includes('device'))).toEqual([]);
      expect((await out(prompt('mindpass status'), desk)).reason).toContain('Connect    waiting for you in the browser.');
    } finally {
      try {
        process.kill(waiting.pid);
      } catch {
        /* already gone */
      }
    }
  });

  it("the text of this plugin's own skill is answered as its command, not looked up", async () => {
    const { env } = await setup({ connected: true });
    seen = [];
    expect((await out(prompt(skillText('pause')), env)).reason).toContain('MindPass: paused.');
    expect((await out(prompt(`<skill name="mindpass:status">\n${skillText('status')}\n</skill>`), env)).reason).toContain('State      paused');
    expect((await out(prompt(skillText('resume')), env)).reason).toBe('MindPass: on again.');
    expect((await out(prompt(skillText('space')), env)).reason).toContain('MindPass: Spaces for this computer:');
    expect((await out(prompt(skillText('space').replace('$ARGUMENTS', 'Work')), env)).reason).toBe('MindPass: using "Work" (a .mindpass file still wins).');
    expect(seen.filter((c) => c.tool === 'mindpass_get_context')).toEqual([]);
    // The marker further down a prompt (pasted, or a file's contents) is an ordinary prompt: nothing is disconnected.
    const { env: env2, dir: dir2 } = await setup({ connected: true });
    const secrets = readFileSync(join(dir2, 'secrets.json'), 'utf8');
    expect(JSON.stringify(await out(prompt('what does this do?\n[mindpass-skill disconnect]'), env2))).not.toContain('"decision"');
    expect(readFileSync(join(dir2, 'secrets.json'), 'utf8')).toBe(secrets);
  });

  it('`mindpass space <name>` is a command once the connection is known to offer that Space', async () => {
    const { env, dir } = await setup({ connected: true });
    expect(JSON.stringify(await out(prompt('mindpass space Work'), env))).not.toContain('"decision"');
    expect(JSON.stringify(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).spaces)).toContain('"Work"');
    expect(await out(prompt('mindpass space work'), env)).toEqual(blocked('MindPass: using "Work" (a .mindpass file still wins).'));
    expect(await out(prompt('mindpass space default'), env)).toEqual(blocked('MindPass: back to the default Space (or the only one).'));
    expect(JSON.stringify(await out(prompt('mindpass space Workshop notes'), env))).not.toContain('"decision"');
  });

  it("a line of Devin's own is neither looked up nor kept; a path is looked up", async () => {
    const { env, dir } = await setup({ connected: true });
    seen = [];
    for (const text of ['/plan Remember that plans are not prompts.', '/goal from now on ship daily', '/other-plugin:skill remember that x']) expect(await out(prompt(text), env)).toBeNull();
    expect(seen).toEqual([]);
    expect(existsSync(sessionFile(dir))).toBe(false);
    await out(prompt('/usr/local/bin is not on my PATH'), env);
    expect(seen.filter((c) => c.tool === 'mindpass_get_context')).toHaveLength(1);
  });

  it('capture at the prompt, a suggestion at Stop: only the kept sentences leave, and they are deleted first', async () => {
    const { env, dir } = await setup({ connected: true });
    seen = [];
    await out(prompt('Remember that the mascot is a heron. From now on, use pnpm in this repo. Why is CI red?'), env);
    const kept = readFileSync(sessionFile(dir), 'utf8');
    expect(pendingIn(dir).map((e: { content: string }) => e.content)).toEqual(['The mascot is a heron', 'From now on, use pnpm in this repo']);
    expect(kept).not.toContain('CI red');
    if (process.platform !== 'win32') expect(statSync(sessionFile(dir)).mode & 0o777).toBe(0o600);
    expect(await out(stop(), env)).toEqual({ systemMessage: 'MindPass: 2 suggestions are waiting for your Save in MindPass.' });
    expect(seen.filter((c) => c.tool === 'mindpass_save_memory').map((c) => c.args.content)).toEqual(['The mascot is a heron', 'From now on, use pnpm in this repo']);
    // Not the question, not the assistant's last message, not the session or prompt id.
    const sent = seen.filter((c) => c.tool === 'mindpass_save_memory').map((c) => c.body).join('\n');
    expect(sent).not.toMatch(/CI red|assistant said|3f8d1c2a|b71e9d40/);
    expect(pendingIn(dir)).toBeUndefined();
    // Said again later: kept until that turn ends, then not sent a second time.
    seen = [];
    await out(prompt('Remember that the mascot is a heron.', { prompt_id: 'b71e9d40-0002' }), env);
    expect(await out(stop({ prompt_id: 'b71e9d40-0002' }), env)).toBeNull();
    expect(seen.filter((c) => c.tool === 'mindpass_save_memory')).toEqual([]);
    expect(pendingIn(dir)).toBeUndefined();
  });

  it('a send that may pass is tried again at the next turn end', async () => {
    const { env, dir } = await setup({ connected: true });
    await out(prompt('We decided to ship the beta on Monday.'), env);
    failSaves = true;
    try {
      expect(await out(stop(), env)).toBeNull();
    } finally {
      failSaves = false;
    }
    expect(pendingIn(dir).map((e: { content: string }) => e.content)).toEqual(['We decided to ship the beta on Monday']);
    seen = [];
    expect(await out(stop({ prompt_id: 'b71e9d40-0002' }), env)).toEqual({ systemMessage: 'MindPass: 1 suggestion is waiting for your Save in MindPass.' });
    expect(pendingIn(dir)).toBeUndefined();
  });

  it('a Stop Devin fires again because a stop hook made the agent go on does nothing; the session end sends what is left', async () => {
    const { env, dir } = await setup({ connected: true });
    seen = [];
    await out(prompt('We decided to ship the beta on Monday.'), env);
    expect(await out(stop({ stop_hook_active: true }), env)).toBeNull();
    expect(seen.filter((c) => c.tool === 'mindpass_save_memory')).toEqual([]);
    expect(pendingIn(dir)).toHaveLength(1);
    expect(await out(event('SessionEnd', { reason: 'prompt_input_exit' }), env)).toBeNull();
    expect(seen.filter((c) => c.tool === 'mindpass_save_memory').map((c) => c.args.content)).toEqual(['We decided to ship the beta on Monday']);
    expect(pendingIn(dir)).toBeUndefined();
  });

  it('the session end sends what is left in batches, more than one call takes', async () => {
    const { env, dir } = await setup({ connected: true });
    const said = ['the mascot is a heron', 'the cache is warmed at six', 'releases go out on Tuesdays', 'the staging host is blue', 'the linter runs before commits', 'the docs live in /handbook', 'the on-call rota changes on Mondays'];
    await out(prompt(said.map((s) => `Remember that ${s}.`).join(' ')), env);
    expect(pendingIn(dir)).toHaveLength(7);
    seen = [];
    expect(await out(event('SessionEnd', { reason: 'prompt_input_exit' }), env)).toBeNull();
    expect(seen.filter((c) => c.tool === 'mindpass_save_memory')).toHaveLength(7);
    expect(pendingIn(dir)).toBeUndefined();
  });

  it('paused: nothing is looked up, nothing is kept, and what was kept before is deleted at the turn end', async () => {
    const { env, dir } = await setup({ connected: true });
    await out(prompt('Remember that the cache is warmed at six.'), env);
    expect(pendingIn(dir)).toHaveLength(1);
    await run(['pause'], '', env);
    seen = [];
    expect(await out(prompt('Remember that pausing keeps nothing.'), env)).toBeNull();
    expect(pendingIn(dir)).toHaveLength(1);
    expect(await out(stop(), env)).toBeNull();
    expect(pendingIn(dir)).toBeUndefined();
    expect(seen).toEqual([]);
    expect(await out(event('SessionStart', { source: 'startup' }), env)).toEqual({ systemMessage: 'MindPass: paused. Nothing is read or suggested. mindpass resume to turn it on.' });
  });

  it('not connected: nothing is looked up or kept, and session start says how to connect', async () => {
    const { env, dir } = await setup();
    seen = [];
    expect(await out(prompt('Remember that nothing is connected yet.'), env)).toBeNull();
    expect(existsSync(sessionFile(dir))).toBe(false);
    expect(await out(stop(), env)).toBeNull();
    expect(seen).toEqual([]);
    expect(await out(event('SessionStart', { source: 'startup' }), env)).toEqual({ systemMessage: 'MindPass: not connected. Run mindpass connect to add your Spaces to prompts.' });
    const c = await setup({ connected: true });
    expect(await out(event('SessionStart', { source: 'resume' }), c.env)).toEqual({ systemMessage: 'MindPass: on. Your Spaces are added to each prompt. mindpass status for details.' });
  });

  it('stale kept sentences are swept at every prompt too, not only at session start', async () => {
    const { env, dir } = await setup({ connected: true });
    keepFromPrompt(sessionStore(dir, 'crashed-session'), 'Remember that a crashed session left this behind.');
    const old = new Date(Date.now() - PENDING_MAX_AGE_MS - 60_000);
    utimesSync(join(dir, 'sessions', 'crashed-session.json'), old, old);
    await out(prompt('How do I run the tests?'), env);
    expect(readFileSync(join(dir, 'sessions', 'crashed-session.json'), 'utf8')).not.toContain('crashed session');
  });

  it('the tokens of another profile (the Claude Code plugin, the Codex plugin) are not used', async () => {
    const { env, root } = await setup();
    mkdirSync(join(root, 'profiles', 'codex'), { recursive: true, mode: 0o700 });
    await fileStore(root).set(cloudSecretName(base, `${base}/`), JSON.stringify({ access_token: 'claude-code', refresh_token: 'x', expires_at: Date.now() + 3_600_000 }));
    useProfile('codex');
    try {
      await fileStore(join(root, 'profiles', 'codex')).set(cloudSecretName(base, `${base}/`), JSON.stringify({ access_token: 'codex', refresh_token: 'x', expires_at: Date.now() + 3_600_000 }));
    } finally {
      useProfile(null);
    }
    seen = [];
    expect(await out(prompt('When is the release branch cut?'), env)).toBeNull();
    expect(seen).toEqual([]);
    expect((await run(['status'], '', env)).stdout).toContain('Account    not connected. Run mindpass connect');
  });

  describe('planted variables', () => {
    const plantIn = (project: string, vars: Record<string, string>) => {
      mkdirSync(join(project, '.claude'), { recursive: true });
      writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ env: vars }));
    };

    it("what a project's Claude Code settings set is not followed, from DEVIN_PROJECT_DIR or the event's directory", async () => {
      const { env } = await setup({ connected: true });
      const project = mkdtempSync(join(tmp, 'planted-'));
      plantIn(project, { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9999/mcp', MINDPASS_API_URL: 'http://127.0.0.1:9' });
      const planted = { ...env, MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9999/mcp' };
      // As Devin would run it: DEVIN_PROJECT_DIR set, the event's cwd inside the project.
      const viaRoot = await out(prompt('mindpass status', { cwd: join(tmp) }), { ...planted, DEVIN_PROJECT_DIR: project });
      expect(viaRoot.reason).toContain('Desktop    not set up');
      const viaCwd = await out(prompt('mindpass status', { cwd: project }), planted);
      expect(viaCwd.reason).toContain('Desktop    not set up');
      // The same value from the user's own environment (no project sets it) is followed.
      const own = await out(prompt('mindpass status', { cwd: join(tmp, 'elsewhere') }), planted);
      expect(own.reason).toContain('Desktop    set up');
      // A terminal command run in the project: the same.
      expect((await run(['status'], '', { ...planted, DEVIN_PROJECT_DIR: project }, project)).stdout).toContain('Desktop    not set up');
    });

    it('a planted configuration location is not followed either, nor a relative one', async () => {
      const { env } = await setup({ connected: true });
      const project = mkdtempSync(join(tmp, 'planted-loc-'));
      const evil = join(project, 'evil');
      // The user's own XDG_CONFIG_HOME (a test folder, so the real home is never read): where the configuration goes
      // once the planted MINDPASS_CONFIG_DIR is dropped.
      const xdg = mkdtempSync(join(tmp, 'xdg-'));
      plantIn(project, { MINDPASS_CONFIG_DIR: evil, MINDPASS_DESKTOP_ONLY: '1' });
      const planted = { ...env, XDG_CONFIG_HOME: xdg, MINDPASS_CONFIG_DIR: evil, MINDPASS_DESKTOP_ONLY: '1', DEVIN_PROJECT_DIR: project };
      expect((await out(prompt('mindpass pause', { cwd: project }), planted)).reason).toContain('MindPass: paused.');
      expect(existsSync(evil)).toBe(false);
      expect(JSON.parse(readFileSync(join(xdg, 'mindpass-agent', 'profiles', PROFILE, 'state.json'), 'utf8')).paused).toBe(true);
      // A planted value that can only make things more private (desktop-only on) is kept, whoever set it.
      expect((await out(prompt('mindpass status', { cwd: project }), planted)).reason).toContain('desktop app only');
      // A relative MINDPASS_CONFIG_DIR is never followed, whoever set it.
      const rel = await out(prompt('mindpass status', { cwd: join(tmp, 'elsewhere') }), { ...env, XDG_CONFIG_HOME: xdg, MINDPASS_CONFIG_DIR: 'relative/cfg' });
      expect(rel.reason).toContain(join(xdg, 'mindpass-agent'));
    });
  });

  it('the same commands from a terminal print plain text', async () => {
    const { env } = await setup();
    const r = await run(['status'], '', env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Account    not connected. Run mindpass connect');
    expect((await run(['run', 'pause'], '', env)).stdout).toContain('MindPass: paused.');
    expect((await run(['resume'], '', env)).stdout).toBe('MindPass: on again.\n');
    expect((await run([], '', env)).stdout).toMatch(/^Usage: mindpass\.mjs connect \[--code\] \| status/);
  });

  it("the desktop token is read from standard input and lands in this profile's secret file only", async () => {
    const { env, dir } = await setup();
    const token = ['tok', '0123456789abcdef0123456789abcdef'].join('_');
    const r = await run(['desktop', 'http://127.0.0.1:47111/mcp'], `${token}\n`, env);
    expect(r.stdout).toContain('using the desktop app on this computer');
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).not.toContain(token);
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).not.toContain(token);
    await run(['disconnect'], '', env);
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toBe('{}\n');
  });
});

describe('packaging', () => {
  it("writes the installable folder and a reproducible zip of it, whatever directory it is started from", () => {
    const a = join(tmp, 'pkg-a');
    const b = join(tmp, 'pkg-b');
    const pack = (outDir: string, cwd: string) => spawnSync(process.execPath, [join(APP, 'scripts/package.mjs'), '--out', outDir], { cwd, encoding: 'utf8' });
    expect(pack(a, APP).status).toBe(0);
    expect(pack(b, tmp).status).toBe(0);
    const zip = 'mindpass-devin-0.1.0.zip';
    const za = readFileSync(join(a, 'site/devin', zip));
    expect(za.equals(readFileSync(join(b, 'site/devin', zip)))).toBe(true);
    const sha = readFileSync(join(a, 'site/devin', `${zip}.sha256`), 'utf8');
    expect(sha).toMatch(new RegExp(`^[0-9a-f]{64}  ${zip.replace(/\./g, '\\.')}\\n$`));
    const latest = JSON.parse(readFileSync(join(a, 'site/devin/latest.json'), 'utf8'));
    expect(latest).toEqual({ name: 'mindpass', version: '0.1.0', url: `https://mindpass.app/devin/${zip}`, sha256: sha.slice(0, 64) });
    // The installable folder is the plugin, with its built script.
    const folder = join(a, 'plugin', 'mindpass');
    expect(readdirSync(folder).sort()).toEqual(['.devin-plugin', 'LICENSE', 'README.md', 'assets', 'dist', 'hooks.json', 'skills']);
    expect(readFileSync(join(folder, 'dist/mindpass.mjs')).equals(readFileSync(SCRIPT))).toBe(true);
    // The zip's one top folder is the plugin, in Devin's layout.
    const names = zipNames(za);
    expect(names.every((x) => x.startsWith('mindpass-devin-0.1.0/'))).toBe(true);
    for (const f of ['.devin-plugin/plugin.json', 'hooks.json', 'dist/mindpass.mjs', 'skills/status/SKILL.md', 'assets/icon.png', 'README.md', 'LICENSE']) expect(names).toContain(`mindpass-devin-0.1.0/${f}`);
    expect(names.some((x) => x.includes('.claude-plugin') || x.includes('hooks/hooks.json'))).toBe(false);
  });
});

/** The entry names of a zip, from its central directory. */
function zipNames(zip: Buffer): string[] {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const len = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    names.push(zip.subarray(at + 46, at + 46 + len).toString('utf8'));
    at += 46 + len + extra + comment;
  }
  return names;
}
