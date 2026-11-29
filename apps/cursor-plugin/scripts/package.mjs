#!/usr/bin/env node
/**
 * Packages the plugin for Cursor, three ways:
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/marketplace: a marketplace repository's contents, `.cursor-plugin/marketplace.json` at its root and the
 *    plugin (with its built dist/) in plugins/mindpass. Cursor imports a team marketplace from a Git URL
 *    (Dashboard, Plugins & MCPs, Add Marketplace, Import from Repo), so these files are what goes into that
 *    repository. The public Cursor Marketplace takes a Git repository too, after a manual review
 *    (cursor.com/marketplace/publish).
 * 2. <out>/local/mindpass: the plugin folder alone, to copy to ~/.cursor/plugins/local/mindpass. Local plugins load
 *    in the editor and in the CLI after a restart (or Developer: Reload Window).
 * 3. <out>/site/cursor: mindpass-cursor-<version>.zip of the plugin folder and its SHA-256 (`.sha256`, in the format
 *    `sha256sum -c` reads), for mindpass.app to serve as a download. The zip is reproducible (agent-core's
 *    plugin-kit/package.mjs: sorted entries, fixed dates, a build from the package's own directory), so the same
 *    sources give the same digest. `--site <dir>` also copies these files to <dir>.
 *
 * The hooks run plugin/dist/mindpass.mjs, which is built and not committed, which is why every way carries a copy
 * of the plugin folder with dist/ in it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const siteCopy = siteArg ? resolve(siteArg) : null;
const plugin = join(root, 'plugin');

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, '.cursor-plugin/plugin.json'), 'utf8'));
const { name, version, description, homepage } = manifest;
if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name ?? '')) throw new Error('plugin.json needs a lowercase kebab-case name');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z');

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const owner = { name: 'MindPass' };

/* ---------- 1. a marketplace repository ---------- */
const market = join(out, 'marketplace');
rmSync(market, { recursive: true, force: true });
mkdirSync(join(market, '.cursor-plugin'), { recursive: true });
cpSync(plugin, join(market, 'plugins', name), { recursive: true });
writeFileSync(
  join(market, '.cursor-plugin/marketplace.json'),
  json({
    name: 'mindpass',
    owner,
    metadata: { description: 'MindPass for Cursor.', version },
    plugins: [{ name, source: `plugins/${name}`, description, version, homepage, category: 'productivity' }],
  }),
);

/* ---------- 2. a local plugin folder ---------- */
const local = join(out, 'local', name);
rmSync(join(out, 'local'), { recursive: true, force: true });
mkdirSync(dirname(local), { recursive: true });
cpSync(plugin, local, { recursive: true });

/* ---------- 3. the download mindpass.app serves ---------- */
const zipName = `${name}-cursor-${version}.zip`;
const site = join(out, 'site/cursor');
rmSync(site, { recursive: true, force: true });
const { sha256, bytes } = writeZip(site, zipName, entriesOf(plugin));
copySite(site, siteCopy);
console.log(
  `marketplace: ${market}\nlocal plugin: ${local}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteCopy ? `\ncopied to: ${siteCopy}` : ''}`,
);
