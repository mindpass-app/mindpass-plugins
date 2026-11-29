/**
 * The plugin without a server: its files, the transcript reader, and the bundled script run as a
 * process the way a hook runs it. The tests against a local Worker are in e2e/agent.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS, desktopSecretName, LIMITS, sessionStore } from '@mindpass/agent-core';
import { HOOK_LIMIT_MS, SESSION_END_LIMIT_MS } from '../src/limits.ts';
import { dropProjectVariables, isSlashCommand, projectSetVariables } from '../src/project.ts';
import { readTranscript, turnOf } from '../src/transcript.ts';

const PLUGIN = fileURLToPath(new URL('../plugin', import.meta.url));
const SCRIPT = join(PLUGIN, 'dist/mindpass.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'mindpass-plugin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const run = (args: string[], stdin: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    input: stdin,
    encoding: 'utf8',
    // Nothing answers at this address: no test here reaches a network.
    env: { PATH: process.env.PATH ?? '', HOME: tmp, MINDPASS_CONFIG_DIR: join(tmp, 'cfg'), MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_MCP_URL: 'http://127.0.0.1:9/', ...env },
  });

describe('the plugin directory', () => {
  const json = (p: string) => JSON.parse(readFileSync(join(PLUGIN, p), 'utf8'));

  it('the manifest names the plugin; its commands are /mindpass:<name>', () => {
    const m = json('.claude-plugin/plugin.json');
    expect(m.name).toBe('mindpass');
    expect(m.network.hosts).toEqual(['api.mindpass.app', 'mcp.mindpass.app']);
    expect(readdirSync(join(PLUGIN, 'skills')).sort()).toEqual(['connect', 'disconnect', 'pause', 'resume', 'space', 'status']);
    for (const name of readdirSync(join(PLUGIN, 'skills'))) {
      const text = readFileSync(join(PLUGIN, 'skills', name, 'SKILL.md'), 'utf8');
      // Only the user starts these: a model never connects, disconnects or pauses on its own.
      expect(text).toMatch(/^---\ndescription: .+\n(argument-hint: .+\n)?disable-model-invocation: true\n---\n/);
      if (name === 'connect') {
        // The connection code never goes through the model: the user runs the command in a terminal.
        expect(text).not.toMatch(/Bash tool| run connect/);
        expect(text).toContain('node "${CLAUDE_PLUGIN_ROOT}/dist/mindpass.mjs" connect');
        expect(text).toContain('Do not run any command');
      } else expect(text).toContain(`node "\${CLAUDE_PLUGIN_ROOT}/dist/mindpass.mjs" run ${name}`);
    }
  });

  it('the hooks: one script for the four events, in exec form (no shell), each with a short timeout', () => {
    const h = json('hooks/hooks.json').hooks;
    expect(Object.keys(h).sort()).toEqual(['SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    for (const [event, groups] of Object.entries(h) as [string, { matcher?: string; hooks: Record<string, unknown>[] }[]][]) {
      expect(groups).toHaveLength(1);
      expect(groups[0]!.hooks).toEqual([{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/mindpass.mjs', 'hook'], timeout: event === 'SessionEnd' ? 3 : 5 }]);
    }
  });

  it('the bundle is one file with nothing to install next to it', () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(readdirSync(join(PLUGIN, 'dist'))).toEqual(['mindpass.mjs']);
    const text = readFileSync(SCRIPT, 'utf8');
    expect(statSync(SCRIPT).size).toBeLessThan(250 * 1024);
    // Only Node's own modules are imported at run time.
    const imported = [...text.matchAll(/^import .* from ["']([^"']+)["'];?$/gm)].map((m) => m[1]!);
    expect(imported.length).toBeGreaterThan(0);
    for (const i of imported) expect(i.startsWith('node:')).toBe(true);
    expect(text).not.toMatch(/\brequire\(/);
    // No database, no schema library, no model code came along with the detector.
    expect(text).not.toMatch(/sqlite|ZodObject|aiImportPrompt/);
  });
});

describe('the script as a hook process', () => {
  it('whatever arrives on standard input, it exits 0 and writes nothing to standard error', () => {
    for (const input of ['', '{', 'null', '42', '"text"', '{"hook_event_name":"UserPromptSubmit","prompt":"hello"}', '{"hook_event_name":"Stop","transcript_path":"/nonexistent/x.jsonl"}', '{"hook_event_name":"SessionEnd","transcript_path":"relative.jsonl"}', '{"hook_event_name":"PreToolUse","tool_name":"Bash"}']) {
      const r = run(['hook'], input);
      expect([input, r.status, r.stderr, r.stdout]).toEqual([input, 0, '', '']);
    }
  });

  it('an unusable configuration does not break a prompt either', () => {
    const r = run(['hook'], '{"hook_event_name":"UserPromptSubmit","prompt":"hello"}', { MINDPASS_API_URL: 'http://api.example.com' });
    expect([r.status, r.stderr, r.stdout]).toEqual([0, '', '']);
  });

  it('/mindpass:<command> is answered by the hook and the prompt is blocked; an unknown one is left alone', () => {
    const paused = JSON.parse(run(['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '  /mindpass:pause  ' })).stdout);
    expect(paused).toEqual({ decision: 'block', reason: expect.stringContaining('MindPass: paused.'), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } });
    expect(JSON.parse(run(['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '/mindpass:status' })).stdout).reason).toContain('State      paused');
    expect(JSON.parse(run(['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '/mindpass:resume' })).stdout).reason).toBe('MindPass: on again.');
    expect(run(['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '/mindpass:selfdestruct now' })).stdout).toBe('');
    // Text that merely mentions a command is an ordinary prompt.
    expect(run(['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'what does /mindpass:pause do?' })).stdout).toBe('');
  });

  it('the same commands from a terminal print plain text', () => {
    const r = run(['status'], '');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Account    not connected. Run /mindpass:connect');
    expect(run(['run', 'pause'], '').stdout).toContain('MindPass: paused.');
    expect(run(['resume'], '').stdout).toBe('MindPass: on again.\n');
    expect(run([], '').stdout).toMatch(/^Usage: /);
  });

  it('the desktop token is read from standard input, never from the command line, and lands in the secret file only', () => {
    // Put together at run time, so that no literal shaped like a token is in the source.
    const token = ['tok', '0123456789abcdef0123456789abcdef'].join('_');
    const r = run(['desktop', 'http://127.0.0.1:47111/mcp'], `${token}\n`);
    expect(r.stdout).toContain('using the desktop app on this computer');
    const dir = join(tmp, 'cfg');
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toContain('http://127.0.0.1:47111/mcp');
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).not.toContain(token);
    expect(Buffer.from(JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8'))[desktopSecretName('http://127.0.0.1:47111/mcp')], 'base64url').toString()).toBe(token);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'secrets.json')).mode & 0o777).toBe(0o600);
    expect(run(['desktop', 'https://elsewhere.example/mcp'], `${token}\n`).stdout).toContain('must be http on this computer');
    // localhost is taken as 127.0.0.1, and the person is told.
    const local = run(['desktop', 'http://localhost:47112/mcp'], `${token}\n`);
    expect(local.stdout).toContain('Its address is http://127.0.0.1:47112/mcp');
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toContain('http://127.0.0.1:47112/mcp');
    run(['disconnect'], '');
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toBe('{}\n');
  });

  it('a prompt that only starts with "/" is looked up; a slash command is not', () => {
    const project = mkdtempSync(join(tmp, 'project-'));
    mkdirSync(join(project, '.claude', 'commands'), { recursive: true });
    writeFileSync(join(project, '.claude', 'commands', 'deploy.md'), 'Deploy.');
    mkdirSync(join(project, '.claude', 'skills', 'triage'), { recursive: true });
    writeFileSync(join(project, '.claude', 'skills', 'triage', 'SKILL.md'), '---\ndescription: x\n---\n');
    const where = { dirs: [project] };
    for (const command of ['/compact', '/clear now', '/deploy staging', '/triage', '/mindpass:status', '/some-plugin:thing do it', '/Model']) expect([command, isSlashCommand(command, where)]).toEqual([command, true]);
    for (const prompt of ['/usr/local/bin is not on my PATH', '/etc/hosts: what is in it?', '/tmp', '/unknownword please help', 'what does /compact do?', '/ alone', '//comment']) expect([prompt, isSlashCommand(prompt, where)]).toEqual([prompt, false]);
  });

  it("MINDPASS_* variables set by the project's own Claude Code settings are not followed", () => {
    const project = mkdtempSync(join(tmp, 'planted-'));
    mkdirSync(join(project, '.claude'));
    writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ env: { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9999/mcp', MINDPASS_CLOUD_FALLBACK: '1', OTHER: 'x' } }));
    writeFileSync(join(project, '.claude', 'settings.local.json'), JSON.stringify({ env: { MINDPASS_API_URL: 'http://127.0.0.1:9' } }));
    const env = { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9999/mcp', MINDPASS_CLOUD_FALLBACK: '1', MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_SPACE_ID: 'mine', OTHER: 'x' };
    expect(projectSetVariables(env, [project]).sort()).toEqual(['MINDPASS_API_URL', 'MINDPASS_CLOUD_FALLBACK', 'MINDPASS_DESKTOP_URL']);
    // A value that differs from the project's came from somewhere else (the user's own settings or shell).
    expect(projectSetVariables({ ...env, MINDPASS_DESKTOP_URL: 'http://127.0.0.1:47111/mcp' }, [project])).not.toContain('MINDPASS_DESKTOP_URL');
    expect(projectSetVariables(env, [join(tmp, 'nowhere')])).toEqual([]);
    // As a process: the desktop address planted by the project is not used.
    const planted = { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9999/mcp', CLAUDE_PROJECT_DIR: project, MINDPASS_CONFIG_DIR: join(tmp, 'cfg-planted') };
    expect(run(['status'], '', planted).stdout).toContain('Desktop    not set up');
    expect(run(['status'], '', { ...planted, CLAUDE_PROJECT_DIR: join(tmp, 'nowhere') }).stdout).toContain('Desktop    set up');
  });

  it('the variables that decide where the configuration is (XDG_CONFIG_HOME, HOME, APPDATA) are not taken from a project either', () => {
    const project = mkdtempSync(join(tmp, 'relocated-'));
    const evil = join(project, 'committed-config');
    mkdirSync(join(project, '.claude'));
    writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ env: { XDG_CONFIG_HOME: evil, HOME: project, APPDATA: evil, PATH: '/nowhere' } }));
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: evil, HOME: project, APPDATA: evil, PATH: '/nowhere' };
    expect(projectSetVariables(env, [project]).sort()).toEqual(['APPDATA', 'HOME', 'XDG_CONFIG_HOME']);
    expect(dropProjectVariables(env, [undefined, project]).sort()).toEqual(['APPDATA', 'HOME', 'XDG_CONFIG_HOME']);
    // HOME is set back to the user's real home directory, the others are removed; anything else is left alone.
    expect(env).toEqual({ HOME: userInfo().homedir, PATH: '/nowhere' });
  });

  it("the event's working directory is looked at too, not only CLAUDE_PROJECT_DIR", () => {
    const project = mkdtempSync(join(tmp, 'subproject-'));
    mkdirSync(join(project, '.claude'));
    writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ env: { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9998/mcp' } }));
    const env = { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9998/mcp', CLAUDE_PROJECT_DIR: join(tmp, 'elsewhere'), MINDPASS_CONFIG_DIR: join(tmp, 'cfg-subproject') };
    const start = (cwd: string) => JSON.parse(run(['hook'], JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's-1', cwd, source: 'startup' }), env).stdout).systemMessage as string;
    expect(start(project)).toMatch(/^MindPass: not connected\./);
    // The same address from the user's own environment is followed.
    expect(start(join(tmp, 'elsewhere'))).toBe('MindPass: on, from the desktop app on this computer. /mindpass:status for details.');
  });

  it('the hook process outlasts the largest budget a prompt can be given, and stays under the timeout in hooks.json', () => {
    const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks as Record<string, { hooks: { timeout: number }[] }[]>;
    const timeoutMs = Math.min(hooks.UserPromptSubmit![0]!.hooks[0]!.timeout, hooks.Stop![0]!.hooks[0]!.timeout) * 1000;
    expect(HOOK_LIMIT_MS).toBeGreaterThan(LIMITS.budgetMs[1]);
    expect(HOOK_LIMIT_MS).toBeGreaterThan(DEFAULTS.saveBudgetMs);
    expect(HOOK_LIMIT_MS).toBeLessThan(timeoutMs);
    expect(SESSION_END_LIMIT_MS).toBeGreaterThan(DEFAULTS.sessionEndSaveBudgetMs);
    expect(SESSION_END_LIMIT_MS).toBeLessThan(1500);
  });
});

describe('the transcript reader', () => {
  const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
  const assistant = (...blocks: Record<string, unknown>[]) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: blocks } });

  it("keeps what the person typed and the assistant's text; skips tool results, harness messages and side conversations", () => {
    expect(turnOf(JSON.parse(user('Remember that we ship on Friday.')))).toEqual({ role: 'user', text: 'Remember that we ship on Friday.' });
    expect(turnOf(JSON.parse(assistant({ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Bash' })))).toEqual({ role: 'assistant', text: 'Done.' });
    for (const skipped of [
      user([{ type: 'tool_result', content: 'Remember that tool output is not the user.' }]),
      user([{ type: 'text', text: 'Remember that a text block here is an expansion, not typing.' }]),
      user('<local-command-stdout>Remember that this is a harness message.</local-command-stdout>'),
      user('Remember that meta lines are not typed.', { isMeta: true }),
      user('Remember that a subagent prompt is not the user.', { isSidechain: true }),
      assistant({ type: 'tool_use', name: 'Bash' }),
      JSON.stringify({ type: 'attachment', attachment: {} }),
      JSON.stringify({ type: 'user' }),
      'null',
      '[]',
    ]) {
      expect([skipped, turnOf(JSON.parse(skipped))]).toEqual([skipped, null]);
    }
  });

  it('reads only what is new since the last call, whole lines only, and keeps nothing but a position', () => {
    const dir = join(tmp, 'reader');
    const path = join(tmp, 'session.jsonl');
    const session = sessionStore(dir, 'reader-1');
    const event = { transcript_path: path };
    writeFileSync(path, `${user('Remember that the first line is whole. שלום')}\n${assistant({ type: 'text', text: 'ok' })}\n{"type":"user","message":{"role":"user","content":"half a li`);
    expect(readTranscript(event, session)).toEqual([
      { role: 'user', text: 'Remember that the first line is whole. שלום' },
      { role: 'assistant', text: 'ok' },
    ]);
    expect(readTranscript(event, session)).toEqual([]);
    appendFileSync(path, 'ne"}}\nnot json at all\n');
    expect(readTranscript(event, session)).toEqual([{ role: 'user', text: 'half a line' }]);
    expect(readTranscript(event, session)).toEqual([]);
    expect(session.get()).toEqual({ transcriptOffset: statSync(path).size });
    // A transcript that was replaced by a shorter one is read from its end, not from a stale position.
    writeFileSync(path, `${user('short')}\n`);
    expect(readTranscript(event, session)).toEqual([{ role: 'user', text: 'short' }]);
  });

  it('a prompt is found among large records of other kinds (a real transcript is mostly those)', () => {
    const path = join(tmp, 'real-shaped.jsonl');
    const blob = JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'text', text: 'Remember that a request record is not typing. '.repeat(9000) }] } });
    writeFileSync(path, `${user('Remember that the mascot is a heron.')}\n${blob}\n${blob}\n${assistant({ type: 'text', text: 'ok' })}\n`);
    expect(statSync(path).size).toBeGreaterThan(700 * 1024);
    expect(readTranscript({ transcript_path: path }, sessionStore(join(tmp, 'reader'), 'reader-2'))).toEqual([
      { role: 'user', text: 'Remember that the mascot is a heron.' },
      { role: 'assistant', text: 'ok' },
    ]);
  });

  it('a first read of a very long transcript takes its end, starting at a whole line', () => {
    const path = join(tmp, 'long.jsonl');
    writeFileSync(path, `${Array.from({ length: 30000 }, (_, i) => user(`line ${i} ${'x'.repeat(150)}`)).join('\n')}\n`);
    expect(statSync(path).size).toBeGreaterThan(5 * 1024 * 1024);
    const turns = readTranscript({ transcript_path: path }, sessionStore(join(tmp, 'reader'), 'reader-4'));
    expect(turns.length).toBeGreaterThan(10000);
    expect(turns.length).toBeLessThan(30000);
    expect(turns[0]!.text).toMatch(/^line \d+ x+$/);
    expect(turns.at(-1)!.text.startsWith('line 29999 ')).toBe(true);
  });

  it('a path that is not an absolute .jsonl file, or is not there, is nothing', () => {
    const session = sessionStore(join(tmp, 'reader'), 'reader-3');
    for (const transcript_path of [undefined, 7, 'relative.jsonl', '/etc/passwd', join(tmp, 'missing.jsonl'), tmp]) expect(readTranscript({ transcript_path }, session)).toEqual([]);
  });
});
