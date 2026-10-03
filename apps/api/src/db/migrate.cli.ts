import { Pool } from 'pg';
import { migrateDown, migrateUp, migrationStatus } from './migrate.js';

/**
 * `node dist/db/migrate.cli.js up|down [steps]|status` — runs with the schema-owner login role
 * (DATABASE_URL_OWNER). `down` refuses to run when NODE_ENV=production.
 */
async function main(): Promise<void> {
  const [command = 'up', stepsArg] = process.argv.slice(2);
  const url = process.env.DATABASE_URL_OWNER;
  if (!url) throw new Error('DATABASE_URL_OWNER is required for migrations');
  const pool = new Pool({ connectionString: url, max: 1, application_name: 'docvault-migrate' });
  try {
    if (command === 'up') {
      const r = await migrateUp(pool);
      console.log(r.applied.length ? `applied: ${r.applied.join(', ')}` : 'up to date');
    } else if (command === 'down') {
      if (process.env.NODE_ENV === 'production')
        throw new Error('down migrations are disabled in production');
      const r = await migrateDown(pool, Number(stepsArg ?? 1));
      console.log(`reverted: ${r.reverted.join(', ') || 'nothing'}`);
    } else if (command === 'status') {
      for (const m of await migrationStatus(pool)) console.log(`${m.applied ? '[x]' : '[ ]'} ${m.name}`);
    } else {
      throw new Error(`unknown command ${command}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
