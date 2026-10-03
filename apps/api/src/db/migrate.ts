import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolClient } from 'pg';

/**
 * Minimal SQL migration runner (ADR-0007). Files: `NNNN_name.sql` (up) and optional
 * `NNNN_name.down.sql` (local/CI only — production is forward-only). Each migration runs in its own
 * transaction under an advisory lock; applied files are checksummed so edits to history fail loudly.
 * drizzle-kit only generates SQL into the same folder; it never applies anything.
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const LOCK_KEY = 727_001; // arbitrary, stable advisory-lock id for DocVault migrations
const UP = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export interface MigrationResult {
  applied: string[];
  reverted: string[];
}

const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex');

async function listMigrations(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((f) => UP.test(f) && !f.endsWith('.down.sql')).sort();
}

async function withLock<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    return await fn(client);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

async function applied(c: PoolClient): Promise<Map<string, string>> {
  const { rows } = await c.query<{ name: string; checksum: string }>(
    'SELECT name, checksum FROM schema_migrations ORDER BY name',
  );
  return new Map(rows.map((r) => [r.name, r.checksum]));
}

async function inTx(c: PoolClient, fn: () => Promise<void>): Promise<void> {
  await c.query('BEGIN');
  try {
    await fn();
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

export async function migrateUp(pool: Pool, dir = MIGRATIONS_DIR): Promise<MigrationResult> {
  return withLock(pool, async (c) => {
    const done = await applied(c);
    const result: MigrationResult = { applied: [], reverted: [] };
    for (const file of await listMigrations(dir)) {
      const sql = await readFile(`${dir}/${file}`, 'utf8');
      const known = done.get(file);
      if (known) {
        if (known !== checksum(sql))
          throw new Error(`Applied migration ${file} was modified (checksum mismatch)`);
        continue;
      }
      await inTx(c, async () => {
        await c.query(sql);
        await c.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          file,
          checksum(sql),
        ]);
      });
      result.applied.push(file);
    }
    return result;
  });
}

export async function migrateDown(pool: Pool, steps = 1, dir = MIGRATIONS_DIR): Promise<MigrationResult> {
  return withLock(pool, async (c) => {
    const names = [...(await applied(c)).keys()].sort().reverse().slice(0, steps);
    const result: MigrationResult = { applied: [], reverted: [] };
    for (const file of names) {
      const downFile = file.replace(/\.sql$/, '.down.sql');
      const sql = await readFile(`${dir}/${downFile}`, 'utf8').catch(() => {
        throw new Error(`No down migration for ${file}`);
      });
      await inTx(c, async () => {
        await c.query(sql);
        await c.query('DELETE FROM schema_migrations WHERE name = $1', [file]);
      });
      result.reverted.push(file);
    }
    return result;
  });
}

export async function migrationStatus(
  pool: Pool,
  dir = MIGRATIONS_DIR,
): Promise<{ name: string; applied: boolean }[]> {
  return withLock(pool, async (c) => {
    const done = await applied(c);
    return (await listMigrations(dir)).map((name) => ({ name, applied: done.has(name) }));
  });
}
