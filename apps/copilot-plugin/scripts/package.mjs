#!/usr/bin/env node
/**
 * Packages the plugin for GitHub Copilot, three ways:
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/local/mindpass: the plugin folder alone (plugin.json and hooks.json at its root, dist/ built).
 *    `copilot plugin install <that folder>` installs it on this computer with nothing published; Copilot in VS Code
 *    finds plugins the CLI installed.
 * 2. <out>/marketplace: a marketplace repository's contents, `.github/plugin/marketplace.json` at its root and the
 *    plugin, built, in plugins/mindpass. `copilot plugin marketplace add <that directory or a repository holding it>`
 *    then `copilot plugin install mindpass@mindpass-copilot`. Pushed to a repository on its own, it also installs with
 *    `copilot plugin install OWNER/REPO:plugins/mindpass`.
 * 3. <out>/site/copilot: mindpass-copilot-<version>.zip of the plugin folder and its SHA-256 (`.sha256`, the format
 *    `shasum -a 256 -c` reads), for mindpass.app to serve as a download. The zip is reproducible (agent-core's
 *    plugin-kit: sorted entries, fixed dates, a build from a fixed directory), so the same sources give the same digest.
 *    `--site <dir>` also copies these files to <dir>.
 *
 * The hooks run dist/mindpass.mjs, which is built and not committed, which is why every way carries a copy of the
 * plugin folder with dist/ in it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const plugin = join(root, 'plugin');

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, 'plugin.json'), 'utf8'));
const { name, version, description, homepage, author, license, keywords, category } = manifest;
// Copilot's legacy manifest: kebab-case, at most 64 characters (docs.github.com, CLI plugin reference).
if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(name ?? '')) throw new Error('plugin.json needs a lowercase kebab-case name');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z');

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const MARKETPLACE = 'mindpass-copilot';

/* ---------- 1. a local plugin folder ---------- */
const local = join(out, 'local', name);
rmSync(join(out, 'local'), { recursive: true, force: true });
mkdirSync(dirname(local), { recursive: true });
cpSync(plugin, local, { recursive: true });

/* ---------- 2. a marketplace repository ---------- */
const market = join(out, 'marketplace');
rmSync(market, { recursive: true, force: true });
mkdirSync(join(market, '.github/plugin'), { recursive: true });
cpSync(plugin, join(market, 'plugins', name), { recursive: true });
writeFileSync(
  join(market, '.github/plugin/marketplace.json'),
  json({
    name: MARKETPLACE,
    owner: { name: 'MindPass' },
    metadata: { description: 'MindPass for GitHub Copilot.', version },
    plugins: [{ name, source: `./plugins/${name}`, description, version, author, homepage, license, keywords, category }],
  }),
);

/* ---------- 3. the download mindpass.app serves ---------- */
const zipName = `${name}-copilot-${version}.zip`;
const site = join(out, 'site/copilot');
rmSync(site, { recursive: true, force: true });
const { sha256, bytes } = writeZip(site, zipName, entriesOf(plugin));
copySite(site, siteArg ? resolve(siteArg) : null);
console.log(
  `local plugin: ${local}\nmarketplace: ${market}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteArg ? `\ncopied to: ${resolve(siteArg)}` : ''}`,
);
