import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * S9 (SPEC 4.5): the package is ready to publish (nothing here publishes it). The build compiles
 * src/ to ESM JavaScript with type declarations, and package.json points at that output and ships
 * only it, with the README and package.json that npm always adds.
 */
const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as Record<string, unknown>;
const out = mkdtempSync(join(tmpdir(), 'mindpass-sdk-build-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('@mindpass/sdk build output', () => {
  it('package.json points at dist and ships only dist', () => {
    // Kept private (owner, 2026-11-28): only MindPass's own agent uses it for now. The package is
    // otherwise ready to publish; set private to false (and SDK_PUBLISHED on the site) when it is.
    expect(pkg.private).toBe(true);
    expect(pkg.version).toBe('0.1.0');
    expect(pkg.type).toBe('module');
    expect(pkg.files).toEqual(['dist']);
    // A scoped package is published restricted unless it says otherwise.
    expect(pkg.publishConfig).toEqual({ access: 'public' });
    expect(pkg.exports).toEqual({ '.': { types: './dist/index.d.ts', import: './dist/index.js' } });
    expect(pkg.main).toBe('./dist/index.js');
    expect(pkg.types).toBe('./dist/index.d.ts');
    expect(typeof pkg.license).toBe('string');
    // No runtime dependencies: nothing else is installed with it.
    expect(Object.keys((pkg.dependencies as object | undefined) ?? {})).toEqual([]);
    expect(existsSync(join(pkgDir, 'README.md'))).toBe(true);
    // No script publishes it: publishing is a release the owner runs by hand.
    expect(Object.keys(pkg.scripts as object).filter((s) => /publish|release/.test(s))).toEqual([]);
  });

  it('compiles to an ESM module with declarations that exposes the SDK', async () => {
    const tsc = createRequire(join(pkgDir, 'package.json')).resolve('typescript/bin/tsc');
    execFileSync(process.execPath, [tsc, '-p', join(pkgDir, 'tsconfig.build.json'), '--outDir', out], { stdio: 'pipe' });
    expect(readdirSync(out).sort()).toEqual(['index.d.ts', 'index.js']);
    const js = readFileSync(join(out, 'index.js'), 'utf8');
    expect(js).not.toMatch(/from\s+['"]\.[^'"]*\.ts['"]/);
    expect(js).not.toMatch(/\brequire\(/);
    const dts = readFileSync(join(out, 'index.d.ts'), 'utf8');
    for (const name of ['class MindPass', 'reviewCandidates(', 'propose(', 'getContext(', 'ReviewCandidatesResult']) expect(dts).toContain(name);
    const mod = (await import(pathToFileURL(join(out, 'index.js')).href)) as typeof import('../src/index.ts');
    expect(typeof mod.MindPass.prototype.reviewCandidates).toBe('function');
    expect(typeof mod.MindPass.prototype.propose).toBe('function');
    expect(mod.RETRYABLE_TOOLS.has('mindpass_review_candidates')).toBe(true);
  }, 60_000);
});
