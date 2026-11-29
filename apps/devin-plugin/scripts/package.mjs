#!/usr/bin/env node
/**
 * Packages the plugin for Devin's own plugin command, on agent-core's plugin kit (plugin-kit/package.mjs):
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/plugin/mindpass: the installable folder, in Devin's plugin layout (.devin-plugin/plugin.json, a root
 *    hooks.json, skills/, and the built dist/mindpass.mjs). `devin plugins install --local <that folder>` works on this
 *    computer with nothing published (https://docs.devin.ai/cli/extensibility/plugins/overview.md, "Installing a
 *    plugin"). Devin links a local install to its folder, so the folder must stay where it is.
 * 2. <out>/site/devin: what mindpass.app serves at /devin/. Devin installs a plugin from GitHub, a git URL or a local
 *    folder, not from an archive address, so the download is the same folder as a zip, mindpass-devin-<version>.zip
 *    (one top folder, mindpass-devin-<version>, which is the plugin), with its SHA-256 next to it in the format
 *    `shasum -a 256 -c` reads, and latest.json. The zip is reproducible (the kit's zipOf: sorted entries, fixed dates
 *    and modes), so the same sources give the same digest. `--site <dir>` also copies these files to <dir>.
 *
 * dist/ is built and not committed, which is why neither way points into this repository.
 */
import { existsSync, readFileSync, rmSync, writeFileSync, cpSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = join(root, 'plugin');
export const SITE_BASE = 'https://mindpass.app/devin';

const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const siteCopy = siteArg ? resolve(siteArg) : null;

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, '.devin-plugin/plugin.json'), 'utf8'));
const { name, version } = manifest;
if (name !== 'mindpass') throw new Error('plugin.json: the name is the /mindpass: namespace (.devin-plugin/plugin.json)');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z (.devin-plugin/plugin.json)');

/* ---------- 1. the installable folder ---------- */
const folder = join(out, 'plugin', name);
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
cpSync(plugin, folder, { recursive: true });

/* ---------- 2. the files mindpass.app serves ---------- */
const top = `mindpass-devin-${version}`;
const zipName = `${top}.zip`;
const site = join(out, 'site/devin');
rmSync(site, { recursive: true, force: true });
const { sha256, bytes } = writeZip(site, zipName, entriesOf(plugin, `${top}/`));
writeFileSync(join(site, 'latest.json'), `${JSON.stringify({ name, version, url: `${SITE_BASE}/${zipName}`, sha256 }, null, 2)}\n`);
copySite(site, siteCopy);
console.log(`plugin folder: ${folder}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteCopy ? `\ncopied to: ${siteCopy}` : ''}`);
