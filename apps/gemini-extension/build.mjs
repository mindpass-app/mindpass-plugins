#!/usr/bin/env node
/** Bundles the extension's one script, extension/dist/mindpass.mjs, with agent-core's shared build (plugin-kit/build.mjs). */
import { build } from 'esbuild';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '../../packages/agent-core/plugin-kit/build.mjs';

await buildPlugin(build, { root: dirname(fileURLToPath(import.meta.url)), outfile: 'extension/dist/mindpass.mjs' });
