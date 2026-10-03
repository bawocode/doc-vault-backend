import { defineConfig } from 'vitest/config';

/** Integration tests: real Postgres+pgvector, Redis and SeaweedFS via Testcontainers. */
export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.int-spec.ts'],
    testTimeout: 180_000,
    hookTimeout: 240_000,
    fileParallelism: false,
  },
});
