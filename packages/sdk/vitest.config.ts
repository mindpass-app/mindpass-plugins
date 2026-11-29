import { defineConfig } from 'vitest/config';

// CI runners are about half as fast as a developer machine; heavy tests (long inputs, large
// exports, the detector's processor-time bound) get room there without loosening local runs.
const slow = Boolean(process.env.CI);

export default defineConfig({
  test: { testTimeout: slow ? 60_000 : 5_000, hookTimeout: slow ? 60_000 : 10_000 },
});
