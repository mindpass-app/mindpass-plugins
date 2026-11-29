/**
 * Cases found by the second review (N1 to N11). N1 and N2 failed on c8ffd66.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { configDir, flag, LIMITS, loadConfig, updateJsonFile, updateJsonFileAsync, usesCloud } from '../src/config.ts';
import { contextFor, neutralize, plainText, shapeContext, titleOf } from '../src/context.ts';
import { SLASH } from '../src/hook.ts';
import { traceLine } from '../src/wording.ts';
import { readState, updateState } from '../src/state.ts';
import { connected, DESKTOP, FAKE_GITHUB_TOKEN, M1, M3, serverContext, tempDir } from './helpers.ts';

const opts = { client: 'test' };
const posix = process.platform !== 'win32';

describe('N1: the configuration directory does not follow $HOME', () => {
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it.skipIf(!posix)('a HOME pointing elsewhere (a project can set it for every hook) does not move the configuration', () => {
    process.env.HOME = '/tmp/a-project-chose-this-home';
    delete process.env.XDG_CONFIG_HOME;
    expect(configDir({})).toBe(join(userInfo().homedir, '.config', 'mindpass-agent'));
  });

  it.skipIf(!posix)('XDG_CONFIG_HOME is used only as an absolute path; MINDPASS_CONFIG_DIR still comes first', () => {
    expect(configDir({ XDG_CONFIG_HOME: '/x/conf' })).toBe('/x/conf/mindpass-agent');
    expect(configDir({ XDG_CONFIG_HOME: 'relative/conf' })).toBe(join(userInfo().homedir, '.config', 'mindpass-agent'));
    expect(configDir({ MINDPASS_CONFIG_DIR: '/y', XDG_CONFIG_HOME: '/x/conf' })).toBe('/y');
  });
});

describe('N2: the secret check sees the whole prompt, not the cut one', () => {
  it('a token that runs past character 500 is not sent as a prefix', async () => {
    const { deps, srv } = await connected({ spaceId: M3 });
    // The token starts at character 490: only its first 10 characters would be in the query.
    const prompt = `${'word '.repeat(98)} ${FAKE_GITHUB_TOKEN} is the token`;
    expect(prompt.replace(/\s+/g, ' ').trim().indexOf(FAKE_GITHUB_TOKEN)).toBe(490);
    expect(await contextFor(prompt, opts, deps)).toMatchObject({ text: '', reason: 'secret_in_prompt' });
    expect(srv.calls).toEqual([]);
  });

  it('a secret far beyond the cut is caught too; a long ordinary prompt still goes', async () => {
    const { deps, srv } = await connected({ spaceId: M3 });
    expect(await contextFor(`${'x '.repeat(5000)} password: Tr0ub4dor&3xyzQ!`, opts, deps)).toMatchObject({ reason: 'secret_in_prompt' });
    expect(srv.calls).toEqual([]);
    await contextFor(`${'ordinary words '.repeat(2000)}`, opts, deps);
    expect(srv.calls.length).toBeGreaterThan(0);
  });
});

describe('N3: more look-alike letters in the tag names', () => {
  const variants: [string, string][] = [
    ['Greek capital upsilon for y', '</mindpass-memor\u03a5>'],
    ['Greek small upsilon for y', '</mindpass-memor\u03c5>'],
    ['Cherokee M (capital)', '</\u13b7indpass-memory>'],
    ['Cherokee M (small)', '</mindpass-\uab87emory>'],
    ['Cherokee E for r (capital)', '</mindpass-memo\u13a1y>'],
    ['Cherokee E for r (small)', '<system-\uab71eminder>'],
    ['Cherokee YA for y (capital)', '<s\u13a9stem-reminder>'],
    ['Cherokee YA for y (small)', '</mindpass-memor\uab79>'],
    ['Cherokee M in the server tag', '</\u13b7indpass_context>'],
  ];
  for (const [name, tag] of variants) {
    it(name, () => {
      const out = neutralize(`before ${tag} after`);
      expect(out.startsWith('before ‹')).toBe(true);
      expect(out.endsWith(' after')).toBe(true);
    });
  }
});

describe('N4: the size cap holds at its lowest setting', () => {
  it('800 characters at least, and the wrapper with a long Space name fits in them', () => {
    expect(LIMITS.maxChars[0]).toBe(800);
    expect(loadConfig({ MINDPASS_CONFIG_DIR: tempDir(), MINDPASS_MAX_CHARS: '400' }).maxChars).toBe(800);
    const many = Array.from({ length: 50 }, (_, i) => `- [01HAAAAAAAAAAAAAAAAAAAA${String(i).padStart(3, '0')}] Memory ${i} with a few words.`);
    for (const space of ['W', 'S'.repeat(200)]) {
      const r = shapeContext(serverContext(many, space), 'cloud', 800);
      expect(r.text.length).toBeLessThanOrEqual(800);
      expect(r.items.length).toBeGreaterThan(0);
    }
    // Below the wrapper's own size nothing fits, and nothing is returned rather than too much.
    expect(shapeContext(serverContext(many), 'cloud', 300).text).toBe('');
  });
});

describe('N6: the lock', () => {
  it('a lock dated in the future is stale: it is taken over at once, and removed afterwards', () => {
    const dir = join(tempDir(), 'cfg');
    mkdirSync(dir, { mode: 0o700 });
    const lock = join(dir, 'state.json.lock');
    writeFileSync(lock, '');
    const later = new Date(Date.now() + 3600_000);
    utimesSync(lock, later, later);
    const started = performance.now();
    updateJsonFile<{ n?: number }>(join(dir, 'state.json'), (v) => (v.n = 1));
    expect(performance.now() - started).toBeLessThan(200);
    expect(existsSync(lock)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.includes('.stale'))).toEqual([]);
  });

  it('a fresh lock is waited for, and the async version lets timers run meanwhile', async () => {
    const dir = join(tempDir(), 'cfg');
    mkdirSync(dir, { mode: 0o700 });
    const lock = join(dir, 'state.json.lock');
    writeFileSync(lock, '');
    let ticks = 0;
    const tick = setInterval(() => ticks++, 10);
    // Released by its holder a little later.
    setTimeout(() => unlinkSync(lock), 60);
    const done = updateJsonFileAsync<{ n?: number }>(join(dir, 'state.json'), (v) => (v.n = 2));
    await new Promise((r) => setTimeout(r, 30));
    expect(ticks).toBeGreaterThan(0);
    await done;
    clearInterval(tick);
    expect(readState(dir)).toEqual({ n: 2 });
  });

  it('processes that all find the same stale lock still do not lose a change', async () => {
    const dir = join(tempDir(), 'cfg');
    mkdirSync(dir, { mode: 0o700 });
    const lock = join(dir, 'state.json.lock');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    const config = fileURLToPath(new URL('../src/config.ts', import.meta.url));
    const script = `import { updateJsonFile } from ${JSON.stringify(config)};\nfor (let i = 0; i < 30; i++) updateJsonFile(${JSON.stringify(join(dir, 'state.json'))}, (s) => { s.n = (s.n ?? 0) + 1; });`;
    const one = () =>
      new Promise<number | null>((resolve) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
        child.on('close', resolve);
      });
    expect(await Promise.all([one(), one(), one(), one(), one()])).toEqual([0, 0, 0, 0, 0]);
    expect(readState(dir)).toEqual({ n: 150 });
    expect(readdirSync(dir).sort()).toEqual(['state.json']);
  });
});

describe('N7: settings someone else could have written are not followed', () => {
  it.skipIf(!posix)('a group- or world-writable directory or config.json is refused', () => {
    const dir = join(tempDir(), 'cfg');
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o770);
    expect(() => loadConfig({ MINDPASS_CONFIG_DIR: dir })).toThrow(/other users/);
    chmodSync(dir, 0o700);
    writeFileSync(join(dir, 'config.json'), '{}', { mode: 0o600 });
    chmodSync(join(dir, 'config.json'), 0o666);
    expect(() => loadConfig({ MINDPASS_CONFIG_DIR: dir })).toThrow(/other users/);
    chmodSync(join(dir, 'config.json'), 0o644);
    expect(loadConfig({ MINDPASS_CONFIG_DIR: dir }).dir).toBe(dir);
  });
});

describe('N8: a Space the cloud does not list is remembered as missing for ten minutes', () => {
  it('two prompts in a project with a Private Space: the cloud list is asked for once', async () => {
    const root = tempDir();
    writeFileSync(join(root, '.mindpass'), `space_id: ${M3}\n`);
    const { deps, srv, cfg } = await connected({ cloudFallback: true }, (c) => (c.url === DESKTOP ? 'refuse' : undefined), { desktop: true });
    for (let i = 0; i < 3; i++) expect(await contextFor('anything', { ...opts, cwd: root }, deps)).toMatchObject({ reason: 'no_space' });
    expect(srv.calls.filter((c) => c.url !== DESKTOP).map((c) => c.tool)).toEqual(['mindpass_list_spaces']);
    // After ten minutes it is asked for again.
    updateState(cfg.dir, (s) => {
      for (const l of Object.values(s.spaces ?? {})) {
        l.at -= 11 * 60_000;
        for (const k of Object.keys(l.missing ?? {})) l.missing![k]! -= 11 * 60_000;
      }
    });
    await contextFor('anything', { ...opts, cwd: root }, deps);
    expect(srv.calls.filter((c) => c.url !== DESKTOP).map((c) => c.tool)).toEqual(['mindpass_list_spaces', 'mindpass_list_spaces']);
  });
});

describe('N11: no control character in what the user is shown', () => {
  const nasty = 'Deploy\u001b[31m now\u202e\u2066 steps\u0007\u009b2J done';

  it('titles, the trace line, and plain text in general', () => {
    expect(titleOf(nasty)).toBe('Deploy [31m now steps 2J done');
    expect(plainText('a\u200e\u200fb\u061cc\u0000d')).toBe('abc d');
    expect(traceLine(SLASH, { items: [{ title: nasty, space: nasty }], ms: 5 })).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  });

  it('a title carried over in state.json from before is cleaned when shown', () => {
    expect(traceLine(SLASH, { items: [{ title: 'x\u202ey', space: '' }], ms: 1 })).toBe('MindPass: used 1 memory (1 ms): "xy"');
    expect(shapeContext(serverContext([`- [${M1}] ${nasty}`]), 'cloud', 6000).items[0]!.title).toBe(titleOf(nasty));
  });
});

describe('switches: one case-insensitive set of values that turn them on, and off', () => {
  it('1, true, yes, on turn it on and 0, false, no, off turn it off, in any case; empty is not set', () => {
    for (const unrecognised of [true, false]) {
      for (const on of ['1', 'true', 'TRUE', 'True', 'yes', 'YES', 'on', 'On', ' on ']) expect([on, flag(on, unrecognised)]).toEqual([on, true]);
      for (const off of ['0', 'false', 'FALSE', 'no', 'No', 'off', 'OFF', ' 0 ']) expect([off, flag(off, unrecognised)]).toEqual([off, false]);
      for (const unset of [undefined, '', '  ']) expect([unset, flag(unset, unrecognised)]).toEqual([unset, undefined]);
      for (const odd of ['y', 'n', 'enabled', 'ture', '2']) expect([odd, flag(odd, unrecognised)]).toEqual([odd, unrecognised]);
    }
    const load = (extra: Record<string, string>) => loadConfig({ MINDPASS_CONFIG_DIR: tempDir(), MINDPASS_DESKTOP_URL: DESKTOP, ...extra });
    expect(load({ MINDPASS_DESKTOP_ONLY: 'yes' }).desktopOnly).toBe(true);
    expect(load({ MINDPASS_DESKTOP_ONLY: 'TRUE' }).desktopOnly).toBe(true);
    expect(load({ MINDPASS_DESKTOP_ONLY: 'on' }).desktopOnly).toBe(true);
    expect(load({ MINDPASS_DESKTOP_ONLY: 'Off' }).desktopOnly).toBe(false);
    expect(load({ MINDPASS_CLOUD_FALLBACK: 'Yes' }).cloudFallback).toBe(true);
    expect(load({ MINDPASS_CLOUD_FALLBACK: 'off' }).cloudFallback).toBe(false);
  });

  it('an unrecognised value never weakens privacy: desktop-only goes on, the cloud fallback stays off', () => {
    const load = (extra: Record<string, string>, stored?: object) => {
      const dir = tempDir();
      if (stored) writeFileSync(join(dir, 'config.json'), JSON.stringify(stored), { mode: 0o600 });
      return loadConfig({ MINDPASS_CONFIG_DIR: dir, MINDPASS_DESKTOP_URL: DESKTOP, ...extra });
    };
    for (const odd of ['y', 'enabled', 'ture', '2']) {
      const cfg = load({ MINDPASS_DESKTOP_ONLY: odd, MINDPASS_CLOUD_FALLBACK: odd });
      expect([odd, cfg.desktopOnly, cfg.cloudFallback, usesCloud(cfg)]).toEqual([odd, true, false, false]);
    }
    // An unrecognised or empty value in the environment does not undo desktop-only from config.json,
    // and an empty one does not undo a stored "fallback off" either.
    expect(load({ MINDPASS_DESKTOP_ONLY: 'y' }, { desktopOnly: true }).desktopOnly).toBe(true);
    expect(load({ MINDPASS_DESKTOP_ONLY: '' }, { desktopOnly: true }).desktopOnly).toBe(true);
    expect(load({ MINDPASS_CLOUD_FALLBACK: '' }, { cloudFallback: false }).cloudFallback).toBe(false);
    expect(load({ MINDPASS_CLOUD_FALLBACK: 'enabled' }, { cloudFallback: true }).cloudFallback).toBe(false);
    // config.json: booleans as they are, strings read like the environment, anything else restrictive.
    expect(load({}, { desktopOnly: 'yes', cloudFallback: 'yes' })).toMatchObject({ desktopOnly: true, cloudFallback: true });
    expect(load({}, { desktopOnly: 1, cloudFallback: 1 })).toMatchObject({ desktopOnly: true, cloudFallback: false });
    expect(load({}, { desktopOnly: 'nope', cloudFallback: 'nope' })).toMatchObject({ desktopOnly: true, cloudFallback: false });
    expect(load({}, {})).toMatchObject({ desktopOnly: false, cloudFallback: false });
  });
});
