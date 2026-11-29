#!/usr/bin/env node
/** Bundles the plugin's one script, plugin/dist/mindpass.mjs, with agent-core's shared build (plugin-kit/build.mjs). */
import { build } from 'esbuild';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '../../packages/agent-core/plugin-kit/build.mjs';

await buildPlugin(build, { root: dirname(fileURLToPath(import.meta.url)), outfile: 'plugin/dist/mindpass.mjs' });
