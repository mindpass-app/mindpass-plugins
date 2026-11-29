/**
 * Every plugin shows the same MindPass icon: plugin-kit/brand/icon.png, rendered from icon.svg (the site's mark in
 * gold foil on a passport cover).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const icon = readFileSync(join(repo, 'packages/agent-core/plugin-kit/brand/icon.png'));

describe('brand', () => {
  it.each([
    'apps/claude-code-plugin/plugin/.claude-plugin/icon.png',
    'apps/codex-plugin/plugin/assets/icon.png',
    'apps/cursor-plugin/plugin/assets/logo.png',
    'apps/devin-plugin/plugin/assets/icon.png',
    'apps/antigravity-plugin/plugin/assets/logo.png',
  ])('%s is the MindPass icon', (file) => {
    expect(readFileSync(join(repo, file)).equals(icon)).toBe(true);
  });

  it('is a 512 x 512 PNG', () => {
    expect(icon.subarray(1, 4).toString()).toBe('PNG');
    expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([512, 512]);
  });
});
