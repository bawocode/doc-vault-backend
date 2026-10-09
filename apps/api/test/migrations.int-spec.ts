import { cpSync, mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { MIGRATIONS_DIR, migrateDown, migrateUp, migrationStatus } from '../src/db/migrate.js';
import { bootstrapRoles, roleUri, startInfra, type TestInfra } from './support/containers.js';

describe('migrations (database-design §8)', () => {
  let infra: TestInfra;
  let owner: Pool;

  beforeAll(async () => {
    infra = await startInfra();
    await bootstrapRoles(infra.postgres.getConnectionUri());
    owner = new Pool({ connectionString: roleUri(infra.postgres, 'docvault_owner'), max: 1 });
  });
  afterAll(async () => {
    await owner?.end();
    await infra?.stop();
  });

  it('up → down (all) → up on an empty database, as the non-superuser owner role', async () => {
    const first = await migrateUp(owner);
    expect(first.applied).toEqual([
      '0000_foundation_tables.sql',
      '0001_foundation_security.sql',
      '0002_documents_tables.sql',
      '0003_documents_security.sql',
      '0004_ai_tables.sql',
      '0005_ai_security.sql',
      '0006_vector_index.sql',
      '0007_embedding_storage.sql',
      '0008_ask_tables.sql',
      '0009_ask_security.sql',
      '0010_privacy_tables.sql',
      '0011_privacy_security.sql',
      '0012_stage9_platform.sql',
      '0013_stage9_security.sql',
      '0014_research_tables.sql',
      '0015_research_security.sql',
      '0016_search_functions.sql',
      '0017_annotations.sql',
      '0018_annotations_security.sql',
      '0019_document_intelligence.sql',
      '0020_document_intelligence_security.sql',
      '0021_reminders.sql',
      '0022_reminders_security.sql',
      '0023_resync_next_event.sql',
      '0024_fact_kind_place.sql',
      '0025_purchases.sql',
      '0026_purchases_security.sql',
    ]);
    expect((await migrateUp(owner)).applied).toEqual([]); // idempotent

    const down = await migrateDown(owner, 27);
    expect(down.reverted).toEqual([
      '0026_purchases_security.sql',
      '0025_purchases.sql',
      '0024_fact_kind_place.sql',
      '0023_resync_next_event.sql',
      '0022_reminders_security.sql',
      '0021_reminders.sql',
      '0020_document_intelligence_security.sql',
      '0019_document_intelligence.sql',
      '0018_annotations_security.sql',
      '0017_annotations.sql',
      '0016_search_functions.sql',
      '0015_research_security.sql',
      '0014_research_tables.sql',
      '0013_stage9_security.sql',
      '0012_stage9_platform.sql',
      '0011_privacy_security.sql',
      '0010_privacy_tables.sql',
      '0009_ask_security.sql',
      '0008_ask_tables.sql',
      '0007_embedding_storage.sql',
      '0006_vector_index.sql',
      '0005_ai_security.sql',
      '0004_ai_tables.sql',
      '0003_documents_security.sql',
      '0002_documents_tables.sql',
      '0001_foundation_security.sql',
      '0000_foundation_tables.sql',
    ]);
    const { rows } = await owner.query(
      "select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name <> 'schema_migrations'",
    );
    expect(rows[0].n).toBe(0);

    expect((await migrateUp(owner)).applied).toHaveLength(27);
    expect((await migrationStatus(owner)).every((m) => m.applied)).toBe(true);
  });

  it('refuses to run when an applied migration was edited', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dv-migrations-'));
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      appendFileSync(join(dir, '0000_foundation_tables.sql'), '\n-- sneaky edit\n');
      await expect(migrateUp(owner, dir)).rejects.toThrow(/0000_foundation_tables\.sql was modified/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
