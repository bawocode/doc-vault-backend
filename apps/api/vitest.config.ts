import { defineConfig } from 'vitest/config';

/** Unit tests: fast, no containers. */
export default defineConfig({
  test: { globals: true, root: './', include: ['src/**/*.spec.ts'] },
});
