import { defineConfig } from 'vitest/config';

const slow = Boolean(process.env.CI);

// Most tests start the bundled script as a process, several times over.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: slow ? 60_000 : 20_000, hookTimeout: slow ? 60_000 : 10_000 },
});
