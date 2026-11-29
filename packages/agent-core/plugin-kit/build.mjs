/**
 * The one build of every agent plugin: its src/main.ts (the adapter, with @mindpass/agent-core, the SDK and the
 * sensitive-content detector inside it) bundled into one file with no node_modules next to it, so a hook starts by
 * reading a single file.
 *
 * Built from the plugin's own directory whatever the caller's working directory: esbuild writes source paths relative
 * to it, and the packaged zip's digest must not depend on where the build was started.
 *
 *   import { build } from 'esbuild';
 *   await buildPlugin(build, { root: here, outfile: 'plugin/dist/mindpass.mjs' });
 *
 * esbuild is passed in: it is each plugin's own dev dependency.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';

export async function buildPlugin(build, { root, outfile, entry = 'src/main.ts', quiet = process.argv.includes('--quiet') }) {
  const out = join(root, outfile);
  await build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    treeShaking: true,
    minifySyntax: true,
    legalComments: 'none',
    logLevel: 'warning',
  });
  if (!quiet) console.log(`${outfile} ${(statSync(out).size / 1024).toFixed(1)} KB`);
  return out;
}
