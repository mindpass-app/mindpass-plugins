import { defineConfig } from 'vitest/config';

const slow = Boolean(process.env.CI);

export default defineConfig({
  test: { testTimeout: slow ? 60_000 : 5_000, hookTimeout: slow ? 60_000 : 10_000 },
});
