import { defineConfig } from 'drizzle-kit';

// Generates table DDL from src/db/schema. RLS, triggers, roles and functions live in hand-written
// migrations in the same folder (ADR-0007). Applied by src/db/migrate.ts, never at app start.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './migrations',
  casing: 'snake_case',
});
