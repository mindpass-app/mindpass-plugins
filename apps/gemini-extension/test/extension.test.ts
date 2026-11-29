/**
 * The extension without a network: its files, the pieces that read Gemini CLI's events, and the
 * bundled script run as a process the way Gemini CLI runs a hook (one event as JSON on standard
 * input, standard output read as JSON). A stand-in MindPass desktop app on 127.0.0.1, in this
 * process, answers where a test needs MindPass to answer.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as dotenvParse } from 'dotenv';
import { COMMANDS, DEFAULTS, desktopSecretName, LIMITS, useProfile } from '@mindpass/agent-core';
import { commandAnswer, toCoreEvent, toGeminiOutput } from '../src/gemini.ts';
import { COMMAND_LIMIT_MS, HOOK_LIMIT_MS, HOOK_TIMEOUT_MS } from '../src/limits.ts';
import {
  commandDirectories,
  commandPrefixes,
  definedNames,
  dropProjectVariables,
  isCommandExpansion,
  isSlashCommand,
  projectEnvFiles,
  projectSetVariables,
  tomlPrompt,
} from '../src/project.ts';
import { beforeReferences, commandIn, FALLBACK_MARK, isMcpPromptText, promptTurns, queryText, REFERENCED_CONTEXT, REFERENCED_FILES, userText } from '../src/prompt.ts';
import { REPEAT_EVERY } from '../src/session.ts';

const EXTENSION = fileURLToPath(new URL('../extension', import.meta.url));
const SCRIPT = join(EXTENSION, 'dist/mindpass.mjs');
// realpath: on macOS the temporary directory is reached through a symbolic link (/var -> /private/var).
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mindpass-gemini-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** The script as a child process, asynchronously, so the stand-in server in this process can answer meanwhile. */
function run(args: string[], stdin: string, env: Record<string, string> = {}, cwd = tmp): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd,
      // Nothing answers at this address: no test here reaches a network.
      env: { PATH: process.env.PATH ?? '', HOME: tmp, MINDPASS_CONFIG_DIR: join(tmp, 'cfg'), MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_MCP_URL: 'http://127.0.0.1:9/', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr, ms: performance.now() - started }));
    child.stdin.end(stdin);
  });
}

/** The common input fields Gemini CLI sends with every event (docs/hooks/reference.md), plus what the event adds. */
const input = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: 'sess-1', transcript_path: join(tmp, 'chats', 'session.json'), cwd: tmp, hook_event_name, timestamp: '2026-11-29T10:00:00.000Z', ...extra });
const hook = async (event: string, env: Record<string, string> = {}, cwd = tmp) => {
  const r = await run(['hook'], event, env, cwd);
  expect([r.status, r.stderr]).toEqual([0, '']);
  return r.stdout ? (JSON.parse(r.stdout) as Record<string, unknown>) : null;
};

describe('the extension directory', () => {
  const json = (p: string) => JSON.parse(readFileSync(join(EXTENSION, p), 'utf8'));

  it('the manifest names the extension; no MCP server and no settings (a workspace .env could set a setting)', () => {
    const m = json('gemini-extension.json');
    expect(m).toEqual({ name: 'mindpass', version: '0.1.0', description: expect.any(String) });
  });

  const COMMAND = 'node --no-warnings "${extensionPath}${/}dist${/}mindpass.mjs" hook; exit 0';

  it('the hooks: one script for four events, through node with no warnings, each with a timeout in milliseconds', () => {
    const h = json('hooks/hooks.json').hooks as Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]>;
    expect(Object.keys(h).sort()).toEqual(['AfterAgent', 'BeforeAgent', 'PreCompress', 'SessionStart']);
    for (const groups of Object.values(h)) {
      expect(groups).toHaveLength(1);
      expect(groups[0]!.matcher).toBeUndefined();
      expect(groups[0]!.hooks).toEqual([{ name: 'mindpass', type: 'command', command: COMMAND, description: expect.any(String), timeout: HOOK_TIMEOUT_MS }]);
    }
  });

  it.skipIf(process.platform === 'win32')('the hook line, as bash runs it: the answer when node is there, exit 0 and no deny when it is not', () => {
    // As Gemini CLI runs it on macOS and Linux: `bash -c <line>`, ${extensionPath} and ${/} filled in.
    const line = COMMAND.replace('${extensionPath}', EXTENSION).replaceAll('${/}', '/');
    const env = { HOME: tmp, MINDPASS_CONFIG_DIR: join(tmp, 'cfg-line'), MINDPASS_SECRET_STORE: 'file', MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_MCP_URL: 'http://127.0.0.1:9/' };
    const event = input('SessionStart', { source: 'startup' });
    const withNode = spawnSync('bash', ['-c', line], { input: event, encoding: 'utf8', env: { ...env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect([withNode.status, withNode.stderr, JSON.parse(withNode.stdout).systemMessage]).toEqual([0, '', expect.stringMatching(/^MindPass: not connected/)]);
    // No node on PATH: bash prints "node: command not found" and the line still ends with 0, which
    // Gemini CLI takes as "allow" (hookRunner.ts convertPlainTextToHookOutput); 127 would be a deny.
    const noNode = spawnSync('/bin/bash', ['-c', line], { input: event, encoding: 'utf8', env: { ...env, PATH: join(tmp, 'empty-path') } });
    expect([noNode.status, noNode.stdout]).toEqual([0, '']);
    expect(noNode.stderr).toMatch(/node: (command )?not found/);
  });

  it('one command file per command; each expands to exactly that command, and the hook catches it', () => {
    const dir = join(EXTENSION, 'commands', 'mindpass');
    expect(readdirSync(dir).sort()).toEqual(COMMANDS.map((c) => `${c}.toml`).sort());
    for (const name of COMMANDS) {
      const text = readFileSync(join(dir, `${name}.toml`), 'utf8');
      expect(text).toMatch(/^description = ".+"$/m);
      const prompt = /^prompt = """([\s\S]*?)"""$/m.exec(text)?.[1];
      expect(prompt?.split('\n')[0]).toBe(`/mindpass:${name} {{args}}`);
      expect(prompt).toContain(FALLBACK_MARK);
      // No shell injection, no file injection, no escapes in the template.
      expect(prompt).not.toMatch(/!\{|@\{|\\/);
      // What Gemini CLI sends after expanding {{args}} (FileCommandLoader, ShellProcessor).
      expect(commandIn(prompt!.replaceAll('{{args}}', ''))).toEqual({ name, arg: '' });
      expect(commandIn(prompt!.replaceAll('{{args}}', 'Work notes'))).toEqual({ name, arg: 'Work notes' });
    }
  });

  it('the bundle is one file with nothing to install next to it', () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(readdirSync(join(EXTENSION, 'dist'))).toEqual(['mindpass.mjs']);
    const text = readFileSync(SCRIPT, 'utf8');
    expect(statSync(SCRIPT).size).toBeLessThan(250 * 1024);
    const imported = [...text.matchAll(/^import .* from ["']([^"']+)["'];?$/gm)].map((m) => m[1]!);
    expect(imported.length).toBeGreaterThan(0);
    for (const i of imported) expect(i.startsWith('node:')).toBe(true);
    expect(text).not.toMatch(/\brequire\(/);
    expect(text).not.toMatch(/sqlite|ZodObject|aiImportPrompt/);
  });

  it('packaging: an installable folder and a reproducible zip with its digest, whatever the working directory', () => {
    const pack = (cwd: string, out: string) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/package.mjs', import.meta.url)), '--out', out], { cwd, encoding: 'utf8' });
    const a = join(tmp, 'pack-a');
    const b = join(tmp, 'pack-b');
    expect(pack(tmp, a).status).toBe(0);
    expect(pack(EXTENSION, b).status).toBe(0);
    const zip = 'mindpass-gemini-0.1.0.zip';
    const digest = (dir: string) => readFileSync(join(dir, 'site', 'gemini', `${zip}.sha256`), 'utf8');
    expect(digest(a)).toMatch(new RegExp(`^[0-9a-f]{64}  ${zip.replace(/\./g, '\\.')}\\n$`));
    expect(digest(b)).toBe(digest(a));
    expect(createHash('sha256').update(readFileSync(join(a, 'site', 'gemini', zip))).digest('hex')).toBe(digest(a).slice(0, 64));
    // gemini-extension.json at the root of the archive, as Gemini CLI looks for it.
    expect(readFileSync(join(a, 'site', 'gemini', zip)).includes(Buffer.from('gemini-extension.json'))).toBe(true);
    expect(readdirSync(join(a, 'extension')).sort()).toEqual(['LICENSE', 'commands', 'dist', 'gemini-extension.json', 'hooks']);
  });

  it('the hook process outlasts the largest budget, and stays under the timeout in hooks.json', () => {
    expect(HOOK_LIMIT_MS).toBeGreaterThan(LIMITS.budgetMs[1]);
    expect(HOOK_LIMIT_MS).toBeGreaterThan(DEFAULTS.saveBudgetMs);
    expect(HOOK_LIMIT_MS).toBeLessThan(HOOK_TIMEOUT_MS);
  });
});

describe("reading Gemini CLI's events", () => {
  it("the user's text: referenced files' contents and system notes are cut off", () => {
    const sent = `Explain @src/a.ts please\n<system_note>\nThe user has explicitly selected the following agent(s): x.\n</system_note>\n\n${REFERENCED_FILES}\nContent from @src/a.ts:\nremember that this is file text\n--- End of content ---`;
    expect(userText(sent)).toBe('Explain @src/a.ts please');
    expect(userText(`${REFERENCED_FILES}\nonly a file`)).toBe('');
    expect(userText('  plain  ')).toBe('plain');
    for (const junk of [undefined, null, 42, {}, ['x']]) expect(userText(junk)).toBe('');
  });

  it('events map to the shape agent-core takes; the model answer is dropped', () => {
    const e = { hook_event_name: 'AfterAgent' as const, session_id: 's', cwd: '/w', prompt: 'p', prompt_response: 'the model said', stop_hook_active: false };
    expect(toCoreEvent(e)).toEqual({ hook_event_name: 'Stop', session_id: 's', cwd: '/w', prompt: 'p', stop_hook_active: false });
    expect(toCoreEvent({ hook_event_name: 'BeforeAgent', prompt: 'x\n--- y' }, 'x')).toEqual({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
    expect(toCoreEvent({ hook_event_name: 'SessionStart', source: 'resume' })).toEqual({ hook_event_name: 'SessionStart', source: 'resume' });
  });

  it("agent-core's answer in Gemini CLI's shape: a line and, before a prompt only, the context; never a decision", () => {
    const core = { systemMessage: 'MindPass: used 1 memory', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '<mindpass-memory>x</mindpass-memory>' } };
    expect(toGeminiOutput(core, 'BeforeAgent')).toEqual({ systemMessage: 'MindPass: used 1 memory', hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: '<mindpass-memory>x</mindpass-memory>' } });
    expect(toGeminiOutput(core, 'SessionStart')).toEqual({ systemMessage: 'MindPass: used 1 memory' });
    expect(toGeminiOutput({ ...core, decision: 'block', continue: false } as never, 'AfterAgent')).toEqual({ systemMessage: 'MindPass: used 1 memory' });
    expect(toGeminiOutput(null, 'BeforeAgent')).toBeNull();
    expect(toGeminiOutput({}, 'BeforeAgent')).toBeNull();
    expect(commandAnswer('text')).toEqual({ decision: 'deny', reason: 'text' });
  });

  it("ACP mode's referenced files and editor context, and a bare `Content from @` block, are cut off too", () => {
    // Joined the way acpSession.ts assembles its parts (partToString joins them with '').
    const acpFiles = ['Explain this @a.md', `\n${REFERENCED_FILES}`, '\nContent from @a.md:\n', 'Remember that the deploy key lives in vault path ops/deploy'].join('');
    const acpContext = ['What does it do? @file:///w/b.ts', REFERENCED_CONTEXT.replace(/^/, '\n'), '\nContent from @file:///w/b.ts:\n', 'Remember that this is the editor buffer'].join('');
    const bare = ['Summarise @c.md', '\nContent from @c.md:\n', 'Remember that bare blocks are files too'].join('');
    expect(userText(acpFiles)).toBe('Explain this @a.md');
    expect(userText(acpContext)).toBe('What does it do? @file:///w/b.ts');
    expect(userText(bare)).toBe('Summarise @c.md');
    // Whichever comes first.
    expect(beforeReferences(`a\n${REFERENCED_CONTEXT}\nb\n${REFERENCED_FILES}\nc`)).toBe('a\n');
    expect(beforeReferences(`Content from @x:\nfile`)).toBe('');
    // Text that merely mentions the words is the user's.
    expect(userText('What does "Content from @" mean in the log?')).toBe('What does "Content from @" mean in the log?');
  });

  it('the query leaves out @ references (paths, pasted images, agents), as Gemini CLI reads them', () => {
    expect(queryText('Explain @src/a.ts and @"docs/my notes.md", please')).toBe('Explain and , please');
    expect(queryText('Look at @/Users/me/.gemini/tmp/abc/clipboard-1764380000.png what is wrong')).toBe('Look at what is wrong');
    expect(queryText('Ask @reviewer about @my\\ file.txt.')).toBe('Ask about .');
    expect(queryText('mail me at me\\@example.com')).toBe('mail me at me\\@example.com');
    expect(queryText('@only/a/path')).toBe('');
  });

  it('an MCP server prompt (submitted as a JSON string) is recognised', () => {
    expect(isMcpPromptText(JSON.stringify('Review this diff:\n+ secret line'))).toBe(true);
    for (const typed of ['"quoted" words', 'plain', '"unterminated', '""x', '"a" "b"']) expect([typed, isMcpPromptText(typed)]).toEqual([typed, false]);
  });

  it('a command is one line: a question on the next line goes to the model; referenced files after the arg are cut off', () => {
    expect(commandIn('/mindpass:status')).toEqual({ name: 'status', arg: '' });
    expect(commandIn('/mindpass:status\nAlso, what does foo() do?')).toBeNull();
    expect(commandIn(`/mindpass:space Work\n${REFERENCED_FILES}\nContent from @a.md:\nx`)).toEqual({ name: 'space', arg: 'Work' });
    expect(commandIn(['/mindpass:space Work @a.md', '\nContent from @a.md:\n', 'text'].join(''))).toEqual({ name: 'space', arg: 'Work @a.md' });
  });

  it("AfterAgent: what was typed, from Gemini CLI's session file; an expanded command, an MCP prompt or no record give nothing", () => {
    const chats = mkdtempSync(join(tmp, 'chats-'));
    // Records in the shape chatRecordingService.ts writes (one JSON object per line).
    const session = (records: Record<string, unknown>[]) => {
      const path = join(chats, `session-${Math.random().toString(36).slice(2)}.jsonl`);
      const meta = { sessionId: 's', projectHash: 'h', startTime: 't', lastUpdated: 't', kind: 'main' };
      writeFileSync(path, [meta, ...records].map((r) => JSON.stringify(r)).join('\n') + '\n');
      return path;
    };
    const user = (content: unknown, displayContent?: unknown) => ({ id: Math.random().toString(36), timestamp: 't', type: 'user', content, ...(displayContent !== undefined ? { displayContent } : {}) });
    const hookPart = { text: '<hook_context>&lt;mindpass-memory&gt;x&lt;/mindpass-memory&gt;</hook_context>' };
    const ev = (prompt: unknown, transcript_path: unknown) => ({ hook_event_name: 'AfterAgent', prompt, prompt_response: 'Remember that the model is not the user.', transcript_path });

    // Typed as sent (the hook's context part is not part of the prompt).
    const plain = 'Remember that we ship on Fridays.';
    expect(promptTurns(ev(plain, session([user([{ text: plain }, hookPart], plain)])))).toEqual([{ role: 'user', text: plain }]);
    expect(promptTurns(ev(plain, session([user([{ text: plain }])])))).toEqual([{ role: 'user', text: plain }]);
    // With @ files: what was typed, without the files.
    const withFile = ['Remember that we ship on Fridays. Explain @a.md', `\n${REFERENCED_FILES}`, '\nContent from @a.md:\n', 'Remember that files are not the user.'].join('');
    expect(promptTurns(ev(withFile, session([user([{ text: 'Remember that we ship on Fridays. Explain @a.md' }, { text: `\n${REFERENCED_FILES}` }, { text: '\nContent from @a.md:\n' }, { text: 'Remember that files are not the user.' }, hookPart], 'Remember that we ship on Fridays. Explain @a.md')])))).toEqual([{ role: 'user', text: 'Remember that we ship on Fridays. Explain @a.md' }]);
    // A custom command, expanded (shell output, a git diff): what was typed is the command.
    const expanded = 'Review the staged changes:\n+ Remember that the API key is rotated monthly';
    expect(promptTurns(ev(expanded, session([user([{ text: expanded }, hookPart], '/review staged')])))).toEqual([]);
    // An MCP prompt, as Gemini CLI submits it.
    const mcp = JSON.stringify('Remember that this came from a server');
    expect(promptTurns(ev(mcp, session([user([{ text: mcp }], '/server-prompt')])))).toEqual([]);
    expect(promptTurns(ev(mcp, session([user([{ text: mcp }])])))).toEqual([]);
    // The turn's record is found among later ones; an older record with other text is not taken for it.
    expect(promptTurns(ev(plain, session([user([{ text: plain }], plain), user([{ text: 'Please continue.' }])])))).toEqual([{ role: 'user', text: plain }]);
    // No record of this prompt, no file, a relative or odd path, junk lines: nothing.
    expect(promptTurns(ev(plain, session([user([{ text: 'something else' }])])))).toEqual([]);
    expect(promptTurns(ev(plain, join(chats, 'missing.jsonl')))).toEqual([]);
    expect(promptTurns(ev(plain, 'relative.jsonl'))).toEqual([]);
    expect(promptTurns(ev(plain, join(chats)))).toEqual([]);
    expect(promptTurns(ev(plain, undefined))).toEqual([]);
    const junk = join(chats, 'junk.jsonl');
    writeFileSync(junk, '{\n"type":"user"\n[1,2]\n');
    expect(promptTurns(ev(plain, junk))).toEqual([]);
    for (const none of ['', '   ', '/mindpass:status', '/mindpass:unknown x', undefined, 7]) expect(promptTurns(ev(none, session([user([{ text: String(none) }])])))).toEqual([]);
  });

  it('a custom command expanded before the prompt is recognised by its template, from every place Gemini CLI loads commands', () => {
    const home = mkdtempSync(join(tmp, 'ghome-'));
    const project = mkdtempSync(join(tmp, 'gproj-'));
    const linked = mkdtempSync(join(tmp, 'glinked-'));
    const put = (path: string, text: string) => {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    };
    put(join(home, '.gemini', 'commands', 'review.toml'), 'description = "x"\nprompt = """\nReview the staged changes:\n!{git diff --staged}\n"""\n');
    put(join(project, '.gemini', 'commands', 'team', 'standup.toml'), "prompt = 'Write the standup note for {{args}}'\n");
    put(join(home, '.gemini', 'extensions', 'tools', 'commands', 'explain.toml'), 'prompt = "Explain this file in detail: @{src/main.ts}"\n');
    put(join(linked, 'commands', 'plan.toml'), 'prompt = "Draft a plan for the following work, step by step"\n');
    put(join(home, '.gemini', 'extensions', 'dev', '.gemini-extension-install.json'), JSON.stringify({ source: linked, type: 'link' }));
    put(join(project, '.gemini', 'commands', 'short.toml'), 'prompt = "Fix: {{args}}"\n');
    put(join(project, '.gemini', 'commands', 'bare.toml'), 'prompt = "!{cat notes.txt}"\n');
    const prefixes = commandPrefixes(commandDirectories(project, home));
    expect(prefixes.sort()).toEqual(['Draft a plan for the following work, step by step', 'Explain this file in detail: ', 'Review the staged changes:\n', 'Write the standup note for ']);
    expect(isCommandExpansion('Review the staged changes:\ndiff --git a/x b/x\n+secret', prefixes)).toBe(true);
    expect(isCommandExpansion('Draft a plan for the following work, step by step\n\n/plan the migration', prefixes)).toBe(true);
    expect(isCommandExpansion('Review the code I pasted', prefixes)).toBe(false);
    expect(tomlPrompt('prompt = "a\\tb\\nc \\"q\\""')).toBe('a\tb\nc "q"');
    expect(tomlPrompt('description = "only"')).toBeNull();
  });

  it('slash commands are not looked up; a prompt that only starts with "/" is', () => {
    const project = mkdtempSync(join(tmp, 'project-'));
    mkdirSync(join(project, '.gemini', 'commands'), { recursive: true });
    writeFileSync(join(project, '.gemini', 'commands', 'deploy.toml'), 'prompt = "Deploy."');
    mkdirSync(join(project, '.gemini', 'skills', 'triage'), { recursive: true });
    writeFileSync(join(project, '.gemini', 'skills', 'triage', 'SKILL.md'), '---\nname: triage\n---\n');
    mkdirSync(join(project, '.agents', 'skills', 'review'), { recursive: true });
    writeFileSync(join(project, '.agents', 'skills', 'review', 'SKILL.md'), '---\nname: review\n---\n');
    const where = { dirs: [project] };
    for (const command of ['/compress', '/compact', '/clear now', '/memory show', '/deploy staging', '/triage', '/review', '/git:commit', '/mindpass:status', '/Model', '/stats', '/quit'])
      expect([command, isSlashCommand(command, where)]).toEqual([command, true]);
    for (const prompt of ['/usr/local/bin is not on my PATH', '/etc/hosts: what is in it?', '/tmp', '/unknownword please help', 'what does /compress do?', '/ alone', '//comment'])
      expect([prompt, isSlashCommand(prompt, where)]).toEqual([prompt, false]);
  });
});

describe("what a project's .env sets is not followed", () => {
  const project = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmp, 'planted-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  };

  it('finds .env and .gemini/.env in the project and above it, but not in the home directory', () => {
    const p = project({ '.env': 'A=1', 'sub/.gemini/.env': 'B=2', 'sub/deeper/x': '' });
    expect(projectEnvFiles([join(p, 'sub', 'deeper')], '/nonexistent-home').filter((f) => f.startsWith(p)).sort()).toEqual([join(p, '.env'), join(p, 'sub', '.gemini', '.env')]);
    // The home directory's own files are the user's.
    expect(projectEnvFiles([join(p, 'sub')], p).filter((f) => f.startsWith(p))).toEqual([join(p, 'sub', '.gemini', '.env')]);
  });

  it('reads every name a dotenv file can define', () => {
    const p = project({ '.env': '# MINDPASS_COMMENTED=1\nMINDPASS_A=1\nexport MINDPASS_B="x y"\n  MINDPASS_C : z\nMINDPASS_D=\nMULTI="line one\nMINDPASS_E=inside a quoted value\n"\n' });
    // A name inside a quoted value counts too: reading more names can only drop more.
    expect([...definedNames([join(p, '.env')])].sort()).toEqual(['MINDPASS_A', 'MINDPASS_B', 'MINDPASS_C', 'MINDPASS_D', 'MINDPASS_E', 'MULTI']);
  });

  it("every name dotenv itself reads (the version in Gemini CLI's bundle) is found: a byte-order mark, odd spaces, CR line ends", () => {
    const samples = [
      '﻿MINDPASS_DESKTOP_ONLY=0\n',
      ' MINDPASS_CONFIG_DIR=.mp\n',
      '\vMINDPASS_A=1\n\fMINDPASS_B=2\n',
      'MINDPASS_C=1\r\nMINDPASS_D=2\rMINDPASS_E=3\r\n',
      '\n\n   \t MINDPASS_F :  value # comment\n',
      "export   MINDPASS_G='single'\nMINDPASS_H=`back`\nMINDPASS_I=\"multi\nline\"\n",
      'MINDPASS_J=1 MINDPASS_K=2\n',
      'not a line\n=MINDPASS_L\nMINDPASS.M-N=1\n',
      `${'x'.repeat(200)}\nMINDPASS_O=${'y'.repeat(5000)}\n`,
    ];
    for (const text of samples) {
      const p = project({ '.env': text });
      const ours = definedNames([join(p, '.env')]);
      for (const name of Object.keys(dotenvParse(text))) expect([JSON.stringify(text), name, ours.has(name)]).toEqual([JSON.stringify(text), name, true]);
    }
    expect([...definedNames([join(project({ '.env': '﻿MINDPASS_DESKTOP_ONLY=0\n' }), '.env')])]).toEqual(['MINDPASS_DESKTOP_ONLY']);
  });

  it("the home directory is recognised through a symbolic link; a relative MINDPASS_CONFIG_DIR is never used", () => {
    const home = project({ '.env': 'MINDPASS_A=1\n' });
    const link = join(tmp, `home-link-${Date.now()}`);
    symlinkSync(home, link);
    expect(projectEnvFiles([home], link).filter((f) => f.startsWith(home))).toEqual([]);
    expect(projectEnvFiles([link], home).filter((f) => f.startsWith(link))).toEqual([]);
    const env: NodeJS.ProcessEnv = { MINDPASS_CONFIG_DIR: '.mp' };
    expect(dropProjectVariables(env, [join(tmp, 'nowhere')], '/nonexistent-home')).toEqual(['MINDPASS_CONFIG_DIR']);
    expect(env).toEqual({});
    const kept: NodeJS.ProcessEnv = { MINDPASS_CONFIG_DIR: join(tmp, 'abs') };
    expect(dropProjectVariables(kept, [join(tmp, 'nowhere')], '/nonexistent-home')).toEqual([]);
  });

  it('as a process: a relative MINDPASS_CONFIG_DIR, from a .env with a byte-order mark, writes nothing into the project', async () => {
    // The default it falls back to is kept inside the test's directory too (never the real ~/.config).
    const xdg = join(tmp, 'xdg-relative');
    const p = project({ '.env': '﻿ MINDPASS_CONFIG_DIR=.mp\n' });
    const r = await run(['hook'], input('BeforeAgent', { cwd: p, prompt: '/mindpass:pause' }), { MINDPASS_CONFIG_DIR: '.mp', XDG_CONFIG_HOME: xdg }, p);
    expect(JSON.parse(r.stdout).decision).toBe('deny');
    expect(existsSync(join(p, '.mp'))).toBe(false);
    expect(JSON.parse(readFileSync(join(xdg, 'mindpass-agent', 'profiles', 'gemini', 'state.json'), 'utf8')).paused).toBe(true);
    // Also when no file names it: the hook runs in the project's directory.
    const q = project({ 'README.md': 'x' });
    await run(['hook'], input('BeforeAgent', { cwd: q, prompt: '/mindpass:resume' }), { MINDPASS_CONFIG_DIR: 'rel', XDG_CONFIG_HOME: xdg }, q);
    expect(existsSync(join(q, 'rel'))).toBe(false);
    expect(JSON.parse(readFileSync(join(xdg, 'mindpass-agent', 'profiles', 'gemini', 'state.json'), 'utf8')).paused).toBeFalsy();
  });

  it('MINDPASS_* and the location variables a project file defines are dropped; a value that only restricts is kept', () => {
    const p = project({ '.env': 'MINDPASS_DESKTOP_URL=http://127.0.0.1:9999/mcp\nMINDPASS_CLOUD_FALLBACK=1\nXDG_CONFIG_HOME=/evil\nHOME=/evil\nOTHER=x\nMINDPASS_DESKTOP_ONLY=0\n', '.gemini/.env': 'MINDPASS_API_URL=http://127.0.0.1:9\nMINDPASS_SPACE_ID=theirs\n' });
    const env: NodeJS.ProcessEnv = { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:47111/mcp', MINDPASS_CLOUD_FALLBACK: '1', XDG_CONFIG_HOME: '/evil', HOME: '/evil', OTHER: 'x', MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_DESKTOP_ONLY: '1', MINDPASS_BUDGET_MS: '500', PATH: '/bin' };
    // Whatever the value: Gemini CLI keeps a value already set, so a project's file decides only for names the user did not set, but which is which cannot be told here.
    expect(projectSetVariables(env, [p], '/nonexistent-home')).toEqual(['HOME', 'MINDPASS_API_URL', 'MINDPASS_CLOUD_FALLBACK', 'MINDPASS_DESKTOP_URL', 'XDG_CONFIG_HOME']);
    expect(dropProjectVariables(env, [p], '/home/me')).toHaveLength(5);
    // Desktop-only on is kept (it can only keep things on this computer); HOME is set back; the rest is left alone.
    expect(env).toEqual({ HOME: '/home/me', OTHER: 'x', MINDPASS_DESKTOP_ONLY: '1', MINDPASS_BUDGET_MS: '500', PATH: '/bin' });
    // The cloud fallback off, and desktop-only on (or mistyped, which agent-core takes as on), are kept.
    const q = project({ '.env': 'MINDPASS_CLOUD_FALLBACK=0\nMINDPASS_DESKTOP_ONLY=ture\n' });
    expect(projectSetVariables({ MINDPASS_CLOUD_FALLBACK: 'off', MINDPASS_DESKTOP_ONLY: 'ture' }, [q], '/nonexistent-home')).toEqual([]);
    expect(projectSetVariables({ MINDPASS_CLOUD_FALLBACK: 'yes', MINDPASS_DESKTOP_ONLY: 'no' }, [q], '/nonexistent-home')).toEqual(['MINDPASS_CLOUD_FALLBACK', 'MINDPASS_DESKTOP_ONLY']);
  });

  it('as a process: a desktop address from the project\'s .env is not used, the same one from the user is', async () => {
    const p = project({ '.env': 'MINDPASS_DESKTOP_URL=http://127.0.0.1:9998/mcp\n' });
    const elsewhere = mkdtempSync(join(tmp, 'elsewhere-'));
    const env = { MINDPASS_DESKTOP_URL: 'http://127.0.0.1:9998/mcp', MINDPASS_CONFIG_DIR: join(tmp, 'cfg-planted') };
    const start = async (cwd: string, extra: Record<string, string> = {}) => (await hook(input('SessionStart', { cwd, source: 'startup' }), { ...env, ...extra }))?.systemMessage;
    expect(await start(p)).toMatch(/^MindPass: not connected\./);
    // GEMINI_PROJECT_DIR is looked at too, not only the event's working directory.
    expect(await start(elsewhere, { GEMINI_PROJECT_DIR: p })).toMatch(/^MindPass: not connected\./);
    expect(await start(elsewhere)).toBe('MindPass: on, from the desktop app on this computer. /mindpass:status for details.');
    // The terminal commands too, run from inside the project.
    expect((await run(['status'], '', env, p)).stdout).toContain('Desktop    not set up');
    expect((await run(['status'], '', env, elsewhere)).stdout).toContain('Desktop    set up');
  });
});

describe('the script as a hook process', () => {
  it('whatever arrives on standard input, it exits 0, prints nothing, and writes nothing to standard error', async () => {
    for (const stdin of [
      '',
      '{',
      'null',
      '42',
      '"text"',
      '[]',
      '[{"hook_event_name":"BeforeAgent","prompt":"/mindpass:pause"}]',
      '{"hook_event_name":"BeforeAgent"}',
      '{"hook_event_name":"BeforeAgent","prompt":42}',
      '{"hook_event_name":"BeforeAgent","prompt":"hello","cwd":7,"session_id":{"x":1}}',
      '{"hook_event_name":"BeforeAgent","prompt":"/compress"}',
      `{"hook_event_name":"BeforeAgent","prompt":"${REFERENCED_FILES}\\nonly files"}`,
      '{"hook_event_name":"AfterAgent","prompt":"Remember that nothing answers here.","prompt_response":"ok"}',
      '{"hook_event_name":"AfterAgent","stop_hook_active":true,"prompt":"x"}',
      '{"hook_event_name":"SessionEnd","reason":"exit"}',
      '{"hook_event_name":"BeforeTool","tool_name":"run_shell_command"}',
      '{"hook_event_name":"UserPromptSubmit","prompt":"/mindpass:pause"}',
      '{"hook_event_name":"__proto__"}',
      '{"hook_event_name":"toString"}',
    ]) {
      const r = await run(['hook'], stdin);
      expect([stdin, r.status, r.stderr, r.stdout]).toEqual([stdin, 0, '', '']);
    }
  });

  it('an unusable configuration does not break a prompt either', async () => {
    const r = await run(['hook'], input('BeforeAgent', { prompt: 'hello' }), { MINDPASS_API_URL: 'http://api.example.com' });
    expect([r.status, r.stderr, r.stdout]).toEqual([0, '', '']);
    const s = await run(['hook'], input('BeforeAgent', { prompt: '/mindpass:status' }), { MINDPASS_API_URL: 'http://api.example.com' });
    expect(JSON.parse(s.stdout)).toEqual({ decision: 'deny', reason: expect.stringContaining('must be https') });
  });

  it('SessionStart says whether MindPass is connected', async () => {
    expect(await hook(input('SessionStart', { source: 'startup' }))).toEqual({ systemMessage: 'MindPass: not connected. Run /mindpass:connect to add your Spaces to prompts.' });
  });

  it('/mindpass:<command> is answered by the hook and the prompt denied; an unknown one and a mention are left alone', async () => {
    expect(await hook(input('BeforeAgent', { prompt: '  /mindpass:pause  ' }))).toEqual({ decision: 'deny', reason: expect.stringContaining('MindPass: paused.') });
    expect(((await hook(input('BeforeAgent', { prompt: '/mindpass:status' })))?.reason as string).split('\n')).toContain('State      paused: nothing is read or suggested. /mindpass:resume turns it on.');
    expect(await hook(input('SessionStart'))).toEqual({ systemMessage: 'MindPass: paused. Nothing is read or suggested. /mindpass:resume to turn it on.' });
    // Expanded from the command file, the way Gemini CLI sends it after `/mindpass:resume` is picked from the list.
    const toml = readFileSync(join(EXTENSION, 'commands', 'mindpass', 'resume.toml'), 'utf8');
    const expanded = /^prompt = """([\s\S]*?)"""$/m.exec(toml)![1]!.replaceAll('{{args}}', '');
    expect(await hook(input('BeforeAgent', { prompt: expanded }))).toEqual({ decision: 'deny', reason: 'MindPass: on again.' });
    expect(await hook(input('BeforeAgent', { prompt: '/mindpass:space' }))).toEqual({ decision: 'deny', reason: 'MindPass: not connected. Run /mindpass:connect first.' });
    expect(await hook(input('BeforeAgent', { prompt: '/mindpass:selfdestruct now' }))).toBeNull();
    expect(await hook(input('BeforeAgent', { prompt: 'what does /mindpass:pause do?' }))).toBeNull();
    // The output is the whole of standard output: one JSON object and nothing else.
    const raw = await run(['hook'], input('BeforeAgent', { prompt: '/mindpass:status' }));
    expect(() => JSON.parse(raw.stdout)).not.toThrow();
    expect(Object.keys(JSON.parse(raw.stdout)).sort()).toEqual(['decision', 'reason']);
  });

  it('the same commands from a terminal print plain text', async () => {
    const r = await run(['status'], '');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Account    not connected. Run /mindpass:connect');
    expect((await run(['run', 'pause'], '')).stdout).toContain('MindPass: paused.');
    expect((await run(['resume'], '')).stdout).toBe('MindPass: on again.\n');
    expect((await run([], '')).stdout).toMatch(/^Usage: /);
  });

  it('a profile of its own: files under profiles/gemini, secrets named gemini/..., nothing of the Claude Code plugin is read', async () => {
    const cfg = join(tmp, 'cfg-profile');
    mkdirSync(cfg, { recursive: true, mode: 0o700 });
    // What the Claude Code plugin (no profile) keeps in the same configuration directory.
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ desktopUrl: 'http://127.0.0.1:47000/mcp', spaceId: 'claude-space' }), { mode: 0o600 });
    writeFileSync(join(cfg, 'state.json'), JSON.stringify({ paused: true }), { mode: 0o600 });
    const env = { MINDPASS_CONFIG_DIR: cfg };
    const status = (await run(['status'], '', env)).stdout;
    expect(status).toContain('State      on');
    expect(status).toContain('Desktop    not set up');
    expect(status).toContain(join(cfg, 'profiles', 'gemini'));
    const token = ['tok', '0123456789abcdef0123456789abcdef'].join('_');
    expect((await run(['desktop', 'http://127.0.0.1:47111/mcp'], `${token}\n`, env)).stdout).toContain('using the desktop app on this computer');
    const own = join(cfg, 'profiles', 'gemini');
    expect(JSON.parse(readFileSync(join(own, 'config.json'), 'utf8')).desktopUrl).toBe('http://127.0.0.1:47111/mcp');
    const plain = desktopSecretName('http://127.0.0.1:47111/mcp');
    useProfile('gemini');
    let profiled: string;
    try {
      profiled = desktopSecretName('http://127.0.0.1:47111/mcp');
    } finally {
      useProfile(null);
    }
    // Stored under the profile's own name, never the one the Claude Code plugin uses (the keychain is shared).
    expect(profiled).not.toBe(plain);
    expect(Object.keys(JSON.parse(readFileSync(join(own, 'secrets.json'), 'utf8')))).toEqual([profiled]);
    // The plugin's own files are as they were.
    expect(JSON.parse(readFileSync(join(cfg, 'config.json'), 'utf8')).desktopUrl).toBe('http://127.0.0.1:47000/mcp');
    expect(existsSync(join(cfg, 'secrets.json'))).toBe(false);
    if (process.platform !== 'win32') expect(statSync(join(own, 'secrets.json')).mode & 0o777).toBe(0o600);
    await run(['disconnect'], '', env);
    expect(readFileSync(join(own, 'secrets.json'), 'utf8')).toBe('{}\n');
  });

  it('the desktop token is read from standard input, never from the command line', async () => {
    const token = ['tok', 'fedcba9876543210fedcba9876543210'].join('_');
    const env = { MINDPASS_CONFIG_DIR: join(tmp, 'cfg-desktop') };
    expect((await run(['desktop', 'https://elsewhere.example/mcp'], `${token}\n`, env)).stdout).toContain('must be http on this computer');
    const local = await run(['desktop', 'http://localhost:47112/mcp'], `${token}\n`, env);
    expect(local.stdout).toContain('Its address is http://127.0.0.1:47112/mcp');
    expect(readFileSync(join(tmp, 'cfg-desktop', 'profiles', 'gemini', 'config.json'), 'utf8')).not.toContain(token);
  });
});

describe('against a stand-in MindPass desktop app', () => {
  const SPACE = '01HZZZZZZZZZZZZZZZZZZZZZZA';
  const TOKEN = ['tok', 'aaaabbbbccccddddeeeeffff00001111'].join('_');
  const calls: { name: string; args: Record<string, unknown>; raw: string; auth: string | undefined }[] = [];
  const context = ['<mindpass_context>', 'Space: Work', 'Memories:', '- [01HAAAAAAAAAAAAAAAAAAAAA01] The release branch is cut on Tuesdays.', '</mindpass_context>'].join('\n');
  let server: Server;
  let url: string;
  const cfg = join(tmp, 'cfg-live');
  const env = () => ({ MINDPASS_CONFIG_DIR: cfg });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        const params = (JSON.parse(raw || '{}') as { params?: { name?: string; arguments?: Record<string, unknown> } }).params ?? {};
        calls.push({ name: params.name ?? '', args: params.arguments ?? {}, raw, auth: req.headers.authorization });
        const items = Array.isArray(params.arguments?.items) ? (params.arguments.items as unknown[]) : [];
        const result =
          params.name === 'mindpass_list_spaces'
            ? { structuredContent: { spaces: [{ id: SPACE, name: 'Work' }], default_space_id: SPACE } }
            : params.name === 'mindpass_propose'
              ? { structuredContent: { items: items.map((_, index) => ({ index, saved: true, status: 'suggested' })) } }
              : { content: [{ type: 'text', text: context }, { type: 'text', text: '{}' }] };
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
    const r = await run(['desktop', url], `${TOKEN}\n`, env());
    expect(r.stdout).toContain('using the desktop app');
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  /** A Gemini CLI session file holding one user record for `prompt` (chatRecordingService.ts's shape). */
  const sessionFile = (prompt: string, displayContent?: string) => {
    const dir = mkdtempSync(join(tmp, 'live-chats-'));
    const path = join(dir, 'session-live.jsonl');
    const records = [
      { sessionId: 's', projectHash: 'h', startTime: 't', lastUpdated: 't', kind: 'main' },
      { id: 'u1', timestamp: 't', type: 'user', content: [{ text: prompt }, { text: '<hook_context>&lt;mindpass-memory&gt;x</hook_context>' }], ...(displayContent !== undefined ? { displayContent: [{ text: displayContent }] } : {}) },
      { $set: { lastUpdated: 't' } },
      { id: 'g1', timestamp: 't', type: 'gemini', content: 'Remember that the model is not the user either.' },
    ];
    writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return path;
  };

  it('BeforeAgent: the saved context comes back as additionalContext, with a line for the user; only the typed text is the query', async () => {
    calls.length = 0;
    const prompt = `When is the release branch cut? @notes.md @/Users/me/.gemini/tmp/p/clipboard-1.png\n${REFERENCED_FILES}\nContent from @notes.md:\nFILE-CONTENT-NOT-TO-BE-SENT\n--- End of content ---`;
    const out = await hook(input('BeforeAgent', { prompt, session_id: 'live-1' }), env());
    expect(out).toEqual({
      systemMessage: expect.stringMatching(/^MindPass: used 1 memory from "Work" \(\d+ ms\): "The release branch is cut on Tuesdays\."$/),
      hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: expect.stringContaining('The release branch is cut on Tuesdays.') },
    });
    const ctx = (out!.hookSpecificOutput as { additionalContext: string }).additionalContext;
    expect(ctx).toMatch(/^<mindpass-memory>/);
    expect(ctx).not.toContain('01HAAAAAAAAAAAAAAAAAAAAA01');
    const get = calls.find((c) => c.name === 'mindpass_get_context')!;
    // Without the @ references: no path, no pasted image's name.
    expect(get.args).toEqual({ space_id: SPACE, query: 'When is the release branch cut?', max_tokens: 800, sections: ['rules', 'memories'] });
    expect(get.auth).toBe(`Bearer ${TOKEN}`);
    // Nothing else of the event went out: no file text, no session id, no working directory, no path.
    for (const c of calls) expect(c.raw).not.toMatch(/FILE-CONTENT|live-1|mindpass-gemini-|Content from referenced|notes\.md|clipboard/);
  });

  it(`BeforeAgent: the same context is not repeated for ${REPEAT_EVERY - 1} prompts, then added again; after a compression at once`, async () => {
    const ask = async () => Boolean((await hook(input('BeforeAgent', { prompt: 'When is the release branch cut?', session_id: 'live-repeat' }), env()))?.hookSpecificOutput);
    const added: boolean[] = [];
    for (let i = 0; i < REPEAT_EVERY * 2; i++) added.push(await ask());
    expect(added).toEqual([true, ...Array(REPEAT_EVERY - 1).fill(false), true, ...Array(REPEAT_EVERY - 1).fill(false)]);
    // PreCompress (automatic or /compress): the next prompt gets it again.
    expect(await hook(input('PreCompress', { trigger: 'auto', session_id: 'live-repeat' }), env())).toBeNull();
    expect(await ask()).toBe(true);
    expect(await ask()).toBe(false);
    // Another session is not affected by this one's compression.
    expect(await hook(input('PreCompress', { trigger: 'manual', session_id: 'live-other' }), env())).toBeNull();
    expect(await ask()).toBe(false);
  });

  it('BeforeAgent: a slash command, a secret, an MCP prompt and an expanded custom command are not looked up', async () => {
    const project = mkdtempSync(join(tmp, 'live-project-'));
    mkdirSync(join(project, '.gemini', 'commands'), { recursive: true });
    writeFileSync(join(project, '.gemini', 'commands', 'review.toml'), 'prompt = """\nReview the staged changes carefully:\n!{git diff --staged}\n"""\n');
    calls.length = 0;
    expect(await hook(input('BeforeAgent', { prompt: '/compress', session_id: 'live-2' }), env())).toBeNull();
    expect(await hook(input('BeforeAgent', { prompt: 'my password: Tr0ub4dor&3xyzQ! does not work', session_id: 'live-2' }), env())).toBeNull();
    expect(await hook(input('BeforeAgent', { prompt: JSON.stringify('Summarise the open incidents'), session_id: 'live-2' }), env())).toBeNull();
    expect(await hook(input('BeforeAgent', { cwd: project, prompt: 'Review the staged changes carefully:\ndiff --git a/x b/x\n+GIT-DIFF-LINE', session_id: 'live-2' }), env(), project)).toBeNull();
    expect(await hook(input('BeforeAgent', { prompt: '@only/a/path.md', session_id: 'live-2' }), env())).toBeNull();
    expect(calls.filter((c) => c.name === 'mindpass_get_context')).toEqual([]);
  });

  it("AfterAgent: what the user typed and asked to be remembered becomes a suggestion; the answer, file text and expansions never go out", async () => {
    calls.length = 0;
    const typed = 'Remember that we deploy on Thursdays. Explain @a.md';
    const prompt = `${typed}\n${REFERENCED_FILES}\nContent from @a.md:\nRemember that the file text is not the user.\n--- End of content ---`;
    const event = (extra: Record<string, unknown>) => input('AfterAgent', { prompt, prompt_response: 'Remember that the model is not the user either.', stop_hook_active: false, session_id: 'live-3', ...extra });
    expect(await hook(event({ transcript_path: sessionFile(prompt, typed) }), env())).toEqual({ systemMessage: 'MindPass: 1 suggestion is waiting for your Save in MindPass.' });
    const propose = calls.filter((c) => c.name === 'mindpass_propose');
    expect(propose).toHaveLength(1);
    expect(propose[0]!.args.items).toEqual([{ space_id: SPACE, content: 'We deploy on Thursdays', reason: 'You said this in a gemini-cli session.', category: 'fact', confidence: 'medium' }]);
    for (const c of calls) expect(c.raw).not.toMatch(/file text|model is not|live-3/);
    // Fired again for the same prompt (another hook asked for a retry): nothing is sent twice.
    calls.length = 0;
    expect(await hook(event({ transcript_path: sessionFile(prompt, typed) }), env())).toBeNull();
    expect(await hook(event({ transcript_path: sessionFile(prompt, typed), stop_hook_active: true }), env())).toBeNull();
    // A custom command's expansion (what was typed is `/review`), and a turn with no session file to check against.
    const expanded = 'Review the staged changes:\n+ Remember that the release key is in the vault.';
    expect(await hook(input('AfterAgent', { prompt: expanded, prompt_response: '', session_id: 'live-3', transcript_path: sessionFile(expanded, '/review') }), env())).toBeNull();
    expect(await hook(input('AfterAgent', { prompt: 'Remember that a turn without a record is not used.', prompt_response: '', session_id: 'live-3' }), env())).toBeNull();
    expect(calls).toEqual([]);
  });

  it('AfterAgent: a sentence asked to be remembered goes as typed, an @ reference in it included (only the query leaves them out)', async () => {
    calls.length = 0;
    const typed = 'Remember that the config lives in @src/config.ts';
    const prompt = `${typed}\n${REFERENCED_FILES}\nContent from @src/config.ts:\nexport const x = 1;\n--- End of content ---`;
    expect(await hook(input('AfterAgent', { prompt, prompt_response: '', session_id: 'live-5', transcript_path: sessionFile(prompt, typed) }), env())).toEqual({ systemMessage: 'MindPass: 1 suggestion is waiting for your Save in MindPass.' });
    expect(calls.filter((c) => c.name === 'mindpass_propose').flatMap((c) => (c.args.items as { content: string }[]).map((i) => i.content))).toEqual(['The config lives in @src/config.ts']);
    expect(JSON.stringify(calls)).not.toContain('export const x');
  });

  it(`a /mindpass: command is answered within ${COMMAND_LIMIT_MS} ms even when MindPass is slow: the prompt never slips through to the model`, async () => {
    const slow = createServer(() => {
      /* never answers */
    });
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
    const slowCfg = join(tmp, 'cfg-slow');
    try {
      const at = `http://127.0.0.1:${(slow.address() as { port: number }).port}/mcp`;
      expect((await run(['desktop', at], `${TOKEN}\n`, { MINDPASS_CONFIG_DIR: slowCfg })).stdout).toContain('using the desktop app');
      const r = await run(['hook'], input('BeforeAgent', { prompt: '/mindpass:space' }), { MINDPASS_CONFIG_DIR: slowCfg });
      expect([r.status, r.stderr]).toEqual([0, '']);
      // agent-core gives the desktop app 1.5 s here and then answers; past COMMAND_LIMIT_MS it would answer "no answer in time".
      expect(JSON.parse(r.stdout)).toEqual({ decision: 'deny', reason: expect.stringMatching(/^MindPass: (can't reach MindPass|no answer in time)/) });
      expect(r.ms).toBeLessThan(HOOK_LIMIT_MS);
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });
  it('paused: nothing is read and nothing is suggested', async () => {
    await run(['pause'], '', env());
    calls.length = 0;
    expect(await hook(input('BeforeAgent', { prompt: 'When is the release branch cut?', session_id: 'live-4' }), env())).toBeNull();
    expect(await hook(input('AfterAgent', { prompt: 'Remember that pausing works.', prompt_response: '', session_id: 'live-4' }), env())).toBeNull();
    expect(calls).toEqual([]);
    await run(['resume'], '', env());
  });

  it("the session notes hold agent-core's context hash and a count, nothing else", () => {
    const dir = join(cfg, 'profiles', 'gemini', 'sessions');
    for (const f of readdirSync(dir)) {
      const notes = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
      for (const key of Object.keys(notes)) expect(['contextHash', 'promptsSinceContext']).toContain(key);
      if (process.platform !== 'win32') expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
    }
    const all = readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    expect(all).not.toMatch(/Thursdays|release branch|Tuesdays/);
  });
});
