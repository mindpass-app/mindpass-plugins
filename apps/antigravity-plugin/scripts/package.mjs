#!/usr/bin/env node
/**
 * Packages the plugin for Antigravity, two ways, on agent-core's plugin kit (plugin-kit/package.mjs):
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/plugin: the installable plugin folder (`.antigravity-plugin/plugin.json`, hooks.json, mcp_config.json,
 *    skills/, assets/ and the built dist/). `agy plugin install <that folder>` copies it into
 *    ~/.gemini/config/plugins/mindpass. The same folder's contents, committed with dist/ at the root of a GitHub
 *    repository, are what `agy plugin install https://github.com/<owner>/<repo>` takes.
 * 2. <out>/site/antigravity: `mindpass-antigravity-<version>.zip` (the same folder, plugin.json's folder at the root
 *    of the archive) and `mindpass-antigravity-<version>.zip.sha256` (`<hex>  <name>`, the format `shasum -a 256 -c`
 *    reads), for mindpass.app to serve. The zip is reproducible: the same sources give the same digest. `agy plugin
 *    validate` reads a zip (a file or an https address); `agy plugin install` takes a folder, so the user unzips it
 *    first. `--site <dir>` also copies these files to <dir>.
 *
 * The hooks run plugin/dist/mindpass.mjs, which is built and not committed, which is why both ways carry a copy of
 * the plugin folder with dist/ in it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const plugin = join(root, 'plugin');

buildFrom(root);
if (!existsSync(join(plugin, 'dist/mindpass.mjs'))) throw new Error('build did not write plugin/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(plugin, '.antigravity-plugin/plugin.json'), 'utf8'));
const { name, version } = manifest;
if (name !== 'mindpass') throw new Error('plugin.json must name the plugin "mindpass"');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('plugin.json needs a version x.y.z');

// A Finder file is never part of the plugin.
const entries = entriesOf(plugin).filter((e) => !e.name.split('/').includes('.DS_Store'));

/* ---------- 1. the installable folder ---------- */
const folder = join(out, 'plugin');
rmSync(folder, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(plugin, folder, { recursive: true, filter: (src) => !src.endsWith('.DS_Store') });

/* ---------- 2. the files mindpass.app serves ---------- */
const zipName = `${name}-antigravity-${version}.zip`;
const site = join(out, 'site/antigravity');
rmSync(site, { recursive: true, force: true });
const { sha256, bytes } = writeZip(site, zipName, entries);
copySite(site, siteArg ? resolve(siteArg) : null);
console.log(`plugin folder: ${folder}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteArg ? `\ncopied to: ${resolve(siteArg)}` : ''}`);
