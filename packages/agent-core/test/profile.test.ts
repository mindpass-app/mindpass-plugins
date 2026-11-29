import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommandWithin, wantsCode } from '../src/commands.ts';
import { cachedSpaces, pluginArgs, withAliases } from '../src/plugin.ts';
import { symlinkSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { cloudSecretName, configDir, fileStore, currentProfile, desktopSecretName, parseCommand, useProfile } from '../src/index.ts';

afterEach(() => useProfile(null));

describe('profiles: one connection per agent', () => {
  it('keeps the old directory and secret names without a profile', () => {
    expect(configDir({ MINDPASS_CONFIG_DIR: '/x/mp' })).toBe('/x/mp');
    expect(cloudSecretName('https://api.mindpass.app', 'https://mcp.mindpass.app/')).toMatch(/^cloud:/);
  });

  it('gives a profile its own directory and its own keychain names', () => {
    const plain = cloudSecretName('https://api.mindpass.app', 'https://mcp.mindpass.app/');
    useProfile('codex');
    expect(currentProfile()).toBe('codex');
    expect(configDir({ MINDPASS_CONFIG_DIR: '/x/mp' })).toBe(join('/x/mp', 'profiles', 'codex'));
    expect(cloudSecretName('https://api.mindpass.app', 'https://mcp.mindpass.app/')).toBe(`p.codex:${plain}`);
    expect(desktopSecretName('http://127.0.0.1:4000/mcp')).toMatch(/^p\.codex:desktop:/);
  });

  it('stores and reads tokens under a profile, the longest profile name and a long host included', async () => {
    const store = fileStore(mkdtempSync(join(tmpdir(), 'mp-profile-')));
    for (const p of ['gemini', `a${'b'.repeat(30)}`]) {
      useProfile(p);
      for (const name of [cloudSecretName('https://api.some-long-staging-host.example.com', 'https://mcp.some-long-staging-host.example.com/'), desktopSecretName('http://127.0.0.1:47111/mcp')]) {
        await store.set(name, 'token-value');
        expect(await store.get(name)).toBe('token-value');
      }
    }
    useProfile(null);
    expect(await store.get(desktopSecretName('http://127.0.0.1:47111/mcp'))).toBeNull();
  });

  it('refuses a name that could leave the directory', () => {
    for (const bad of ['../x', 'a/b', 'X', '', 'a'.repeat(40)]) expect(() => useProfile(bad)).toThrow();
  });
});

describe('parseCommand', () => {
  it('reads /mindpass:<name> everywhere and `mindpass <name>` only where words are on', () => {
    expect(parseCommand('/mindpass:status')).toEqual({ name: 'status', arg: '' });
    expect(parseCommand('  /mindpass:space  Q4 Launch ')).toEqual({ name: 'space', arg: 'Q4 Launch' });
    expect(parseCommand('mindpass connect')).toBeNull();
    expect(parseCommand('mindpass connect', { words: true })).toEqual({ name: 'connect', arg: '' });
    expect(parseCommand('MindPass Status', { words: true })).toEqual({ name: 'status', arg: '' });
  });

  it('in words, takes only the bare command, and a Space argument only when it is known', () => {
    for (const p of ['mindpass pause button does nothing when clicked, fix it', 'mindpass status endpoint returns 500 - why?', 'Mindpass connect flow: write tests for it', 'mindpass disconnect handler leaks sockets', 'mindpass space\nthe space picker is broken', 'mindpass space names can include emoji'])
      expect(parseCommand(p, { words: true }), p).toBeNull();
    const spaces = [{ id: '01HZX3J7Q8K9V2M4N6P8R0S2T4', name: 'Q4 Launch' }];
    expect(parseCommand('mindpass space q4 launch', { words: true, spaces })).toEqual({ name: 'space', arg: 'q4 launch' });
    expect(parseCommand('mindpass space default', { words: true })).toEqual({ name: 'space', arg: 'default' });
    expect(parseCommand('mindpass space 01HZX3J7Q8K9V2M4N6P8R0S2T4', { words: true })).toEqual({ name: 'space', arg: '01HZX3J7Q8K9V2M4N6P8R0S2T4' });
    expect(parseCommand('mindpass space', { words: true })).toEqual({ name: 'space', arg: '' });
    // Typed with the slash, the argument is taken as given.
    expect(parseCommand('/mindpass:space anything at all')).toEqual({ name: 'space', arg: 'anything at all' });
  });

  it('is never a command inside a longer prompt or with an unknown name', () => {
    expect(parseCommand('please /mindpass:status')).toBeNull();
    expect(parseCommand('/mindpass:delete-everything')).toBeNull();
    expect(parseCommand('mindpass is great, status?', { words: true })).toBeNull();
    expect(parseCommand('what does mindpass connect to', { words: true })).toBeNull();
  });

  it('`connect code` (or `--code`) asks for the code flow, in words too; any other word after connect is a prompt', () => {
    expect(parseCommand('/mindpass:connect code')).toEqual({ name: 'connect', arg: 'code' });
    expect(parseCommand('mindpass connect code', { words: true })).toEqual({ name: 'connect', arg: 'code' });
    expect(parseCommand('MindPass Connect --CODE', { words: true })).toEqual({ name: 'connect', arg: '--CODE' });
    for (const p of ['mindpass connect to what?', 'mindpass connect code flow is broken', 'mindpass connect codes', 'mindpass connect browser', 'mindpass connect code\nplease'])
      expect([p, parseCommand(p, { words: true })]).toEqual([p, null]);
    expect(wantsCode('code')).toBe(true);
    expect(wantsCode(' --code ')).toBe(true);
    expect(wantsCode('')).toBe(false);
    expect(wantsCode('codes')).toBe(false);
  });
});

describe('runCommandWithin', () => {
  it('answers in time even when the command does not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-late-'));
    // A Space list from an address that never answers.
    const env = { MINDPASS_CONFIG_DIR: dir, MINDPASS_API_URL: 'http://127.0.0.1:9', MINDPASS_MCP_URL: 'http://127.0.0.1:9/' };
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      const started = Date.now();
      const text = await runCommandWithin({ client: 't', clientName: 'Test app', say: (c) => `/mindpass:${c}` }, 'space', '', '/nonexistent', 50);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(typeof text).toBe('string');
    } finally {
      process.env = saved;
    }
  });
});

describe('cachedSpaces', () => {
  it('reads every connection\'s cached list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-spaces-'));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ spaces: { cloud: { at: 1, spaces: [{ id: 'a', name: 'Work' }] }, desktop: { at: 1, spaces: [{ id: 'b', name: 'Private' }] } } }));
    const saved = process.env.MINDPASS_CONFIG_DIR;
    process.env.MINDPASS_CONFIG_DIR = dir;
    try {
      expect(cachedSpaces()).toEqual([{ id: 'a', name: 'Work' }, { id: 'b', name: 'Private' }]);
    } finally {
      if (saved === undefined) delete process.env.MINDPASS_CONFIG_DIR;
      else process.env.MINDPASS_CONFIG_DIR = saved;
    }
  });
});

describe('the plugin kit', () => {
  it('reads an alias of the slash form as /mindpass:<name>', () => {
    expect(withAliases('/mindpass-status', ['mindpass-'])).toBe('/mindpass:status');
    expect(withAliases('/mindpass:mindpass-space Work', ['mindpass-'])).toBe('/mindpass:space Work');
    expect(withAliases('/mindpass-status please', [])).toBe('/mindpass-status please');
    expect(withAliases('tell me about /mindpass-status', ['mindpass-'])).toBe('tell me about /mindpass-status');
  });

  it('finds its arguments when started through a linked folder, and with node -e', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-args-'));
    const script = join(dir, 'mindpass.mjs');
    writeFileSync(script, '');
    const link = join(mkdtempSync(join(tmpdir(), 'mp-link-')), 'plugin');
    symlinkSync(dir, link);
    expect(pluginArgs(script, ['node', join(link, 'mindpass.mjs'), 'status'])).toEqual(['status']);
    expect(pluginArgs(script, ['node', script, 'hook'])).toEqual(['hook']);
    expect(pluginArgs(script, ['node', 'hook'])).toEqual(['hook']);
  });
});
