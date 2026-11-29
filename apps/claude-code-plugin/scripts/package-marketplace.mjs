#!/usr/bin/env node
/**
 * Packages the plugin for installing with Claude Code's own plugin commands, two ways:
 *
 *   node scripts/package-marketplace.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/marketplace: a marketplace directory whose entry points at ./plugins/mindpass (the plugin folder with
 *    its built dist/). `claude plugin marketplace add <that directory>` works on this computer with nothing
 *    published; `mindpass-agent claude` uses it when it runs from the repository.
 * 2. <out>/site/claude: what mindpass.app serves at /claude/. A marketplace.json fetched on its own carries only
 *    itself, so its entry cannot be a relative path (code.claude.com/docs/en/plugins/host-marketplace); it is an
 *    `archive` source, a zip of the plugin folder pinned by its SHA-256. The zip is reproducible (sorted entries,
 *    fixed dates), so the same source gives the same digest. `--site <dir>` also copies these files to <dir>; the
 *    landing site's build passes its dist/claude.
 *
 * The plugin's hooks run plugin/dist/mindpass.mjs, which is built and not committed, which is why neither way
 * points into this repository. Publishing the site files is part of the landing site's deploy (docs/release.md).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const plugin = join(root, 'plugin');
export const SITE_BASE = 'https://mindpass.app/claude';

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin/plugin.json'), 'utf8'));
const { name, version, description, homepage } = manifest;
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z');

const owner = { name: 'MindPass', url: 'https://mindpass.app' };
const entry = { name, displayName: manifest.displayName, description, homepage, category: 'productivity' };
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

/* ---------- 1. a local marketplace directory ---------- */
const market = join(out, 'marketplace');
rmSync(market, { recursive: true, force: true });
mkdirSync(join(market, '.claude-plugin'), { recursive: true });
cpSync(plugin, join(market, 'plugins', name), { recursive: true });
writeFileSync(
  join(market, '.claude-plugin/marketplace.json'),
  json({ name: 'mindpass', owner, description: 'MindPass for Claude Code.', plugins: [{ ...entry, source: `./plugins/${name}` }] }),
);

/* ---------- 2. the files mindpass.app serves ---------- */
const zipName = `${name}-${version}.zip`;
const site = join(out, 'site/claude');
rmSync(site, { recursive: true, force: true });
// The digest is in marketplace.json, so no .sha256 file beside it.
const { sha256, bytes } = writeZip(site, zipName, entriesOf(plugin), { sha256File: false });
writeFileSync(
  join(site, 'marketplace.json'),
  json({ name: 'mindpass', owner, description: 'MindPass for Claude Code.', plugins: [{ ...entry, source: { source: 'archive', url: `${SITE_BASE}/${zipName}`, sha256 } }] }),
);
copySite(site, siteArg ? resolve(siteArg) : null);
console.log(`marketplace: ${market}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteArg ? `\ncopied to: ${resolve(siteArg)}` : ''}`);
