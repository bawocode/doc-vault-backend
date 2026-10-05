import { defineConfig } from 'vitest/config';

/** Evals (opt-in, not CI): real Postgres+pgvector, Redis and SeaweedFS via Testcontainers. */
export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/eval/*.eval-spec.ts'],
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    fileParallelism: false,
  },
});
