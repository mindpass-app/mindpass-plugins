#!/usr/bin/env node
/**
 * Packages the plugin for installing with Codex CLI's own plugin commands:
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/marketplace: a Codex marketplace directory, `.agents/plugins/marketplace.json` whose one
 *    entry is a local source, ./plugins/mindpass (the plugin folder with its built dist/).
 *    `codex plugin marketplace add <that directory>` works on this computer with nothing published.
 * 2. <out>/site/codex: what mindpass.app serves at /codex/. Codex installs a plugin from a local
 *    directory, a Git repository or an npm package, not from an archive URL
 *    (codex-rs/core-plugins/src/marketplace.rs at rust-v0.172.0), so the download is the same
 *    marketplace directory as a zip, mindpass-codex-<version>.zip, with its SHA-256 next to it
 *    (mindpass-codex-<version>.zip.sha256, in the format `shasum -a 256 -c` reads). Unzipped it is
 *    one folder, mindpass-codex-<version>, to add as a local marketplace. The zip is reproducible
 *    (sorted entries, fixed dates, built from a fixed directory), so the same sources give the same
 *    digest. `--site <dir>` also copies these files to <dir>.
 *
 * The plugin's hooks run plugin/dist/mindpass.mjs, which is built and not committed, which is why
 * neither way points into this repository.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const plugin = join(root, 'plugin');
export const SITE_BASE = 'https://mindpass.app/codex';

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, '.codex-plugin/plugin.json'), 'utf8'));
const { name, version } = manifest;
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z (.codex-plugin/plugin.json)');

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
/** The marketplace file (codex-rs/core-plugins/src/marketplace.rs, RawMarketplaceManifest). */
const marketplaceJson = json({
  name: 'mindpass',
  interface: { displayName: 'MindPass' },
  plugins: [
    {
      name,
      source: { source: 'local', path: `./plugins/${name}` },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    },
  ],
});

/* ---------- 1. a local marketplace directory ---------- */
const market = join(out, 'marketplace');
rmSync(market, { recursive: true, force: true });
mkdirSync(join(market, '.agents/plugins'), { recursive: true });
cpSync(plugin, join(market, 'plugins', name), { recursive: true });
writeFileSync(join(market, '.agents/plugins/marketplace.json'), marketplaceJson);

/* ---------- 2. the files mindpass.app serves ---------- */
const top = `mindpass-codex-${version}`;
const entries = [{ name: `${top}/.agents/plugins/marketplace.json`, data: Buffer.from(marketplaceJson) }, ...entriesOf(plugin, `${top}/plugins/${name}/`)].sort((a, b) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
);
const zipName = `${top}.zip`;
const site = join(out, 'site/codex');
rmSync(site, { recursive: true, force: true });
const { sha256, bytes } = writeZip(site, zipName, entries);
writeFileSync(join(site, 'latest.json'), json({ name, version, url: `${SITE_BASE}/${zipName}`, sha256 }));
copySite(site, siteArg ? resolve(siteArg) : null);
console.log(`marketplace: ${market}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteArg ? `\ncopied to: ${resolve(siteArg)}` : ''}`);
