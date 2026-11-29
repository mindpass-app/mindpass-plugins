#!/usr/bin/env node
/**
 * Packages the extension for Gemini CLI's own extension commands, two ways:
 *
 *   node scripts/package.mjs [--out <dir>] [--site <dir>]
 *
 * 1. <out>/extension: the installable folder (gemini-extension.json, hooks/, commands/ and the built
 *    dist/). `gemini extensions install <that folder>` copies it into ~/.gemini/extensions/mindpass;
 *    `gemini extensions link <that folder>` uses it in place.
 * 2. <out>/site/gemini: what mindpass.app serves at /gemini/: `mindpass-gemini-<version>.zip`, the
 *    same folder with gemini-extension.json at the root of the archive, and
 *    `mindpass-gemini-<version>.zip.sha256` (`<hex>  <name>`, the format `shasum -c` reads). The
 *    zip is reproducible (agent-core's plugin-kit/package.mjs: sorted entries, fixed dates, fixed
 *    modes), so the same source gives the same digest. Gemini CLI does not install from a zip URL;
 *    the user unzips it and installs the folder. Attached as the only asset of a GitHub release, the
 *    same zip is what `gemini extensions install https://github.com/<owner>/<repo>` picks (Gemini CLI
 *    takes a release's one asset whose name names no platform). `--site <dir>` also copies these
 *    files to <dir>.
 *
 * The hooks run extension/dist/mindpass.mjs, which is built and not committed, which is why neither
 * way points into this repository.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrom, cliOptions, copySite, entriesOf, writeZip } from '../../../packages/agent-core/plugin-kit/package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { out: outArg, site: siteArg } = cliOptions(root);
const out = resolve(outArg);
const siteCopy = siteArg ? resolve(siteArg) : null;
const extension = join(root, 'extension');

buildFrom(root);
if (!existsSync(join(extension, 'dist/mindpass.mjs'))) throw new Error('build did not write extension/dist/mindpass.mjs');

const manifest = JSON.parse(readFileSync(join(extension, 'gemini-extension.json'), 'utf8'));
const { name, version } = manifest;
if (name !== 'mindpass') throw new Error('gemini-extension.json must name the extension "mindpass"');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('gemini-extension.json needs a version x.y.z');

/* ---------- 1. the installable folder ---------- */
const folder = join(out, 'extension');
rmSync(folder, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(extension, folder, { recursive: true });

/* ---------- 2. the files mindpass.app serves ---------- */
const zipName = `mindpass-gemini-${version}.zip`;
const site = join(out, 'site/gemini');
rmSync(site, { recursive: true, force: true });
// Finder's .DS_Store files are not part of the extension.
const entries = entriesOf(extension).filter((e) => e.name.split('/').pop() !== '.DS_Store');
const { sha256, bytes } = writeZip(site, zipName, entries);
copySite(site, siteCopy);
console.log(`extension folder: ${folder}\nsite files: ${site} (${zipName}, ${(bytes / 1024).toFixed(1)} KB, sha256 ${sha256})${siteCopy ? `\ncopied to: ${siteCopy}` : ''}`);
