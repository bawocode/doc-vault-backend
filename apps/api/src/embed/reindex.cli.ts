/**
 * Re-index after an embedding model / version change (ADR-0009): enqueues `ingest-embed` for every
 * document with chunks not at the current EMBEDDING_VERSION. Idempotent (deterministic job ids).
 *
 *   node dist/embed/reindex.cli.js            # needs DATABASE_URL_MAINT, REDIS_URL, EMBEDDING_VERSION
 */
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { loadEnv } from '../config/env.js';
import { QUEUE_PREFIX, QUEUES } from '../jobs/queues.js';

async function main() {
  const env = loadEnv();
  if (!env.DATABASE_URL_MAINT)
    throw new Error('DATABASE_URL_MAINT is required (the maintenance role reads every user)');
  const pool = new Pool({ connectionString: env.DATABASE_URL_MAINT, max: 1 });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUES.ingestEmbed, { connection: redis, prefix: QUEUE_PREFIX });
  try {
    const { rows } = await pool.query<{ user_id: string; id: string }>(
      `select distinct d.user_id, d.id from documents d join chunks c on c.document_id = d.id
       where d.status in ('processing','ready') and c.embedding_version is distinct from $1`,
      [env.EMBEDDING_VERSION],
    );
    for (const r of rows) {
      await queue.add(
        'embed',
        {
          v: 1,
          userId: r.user_id,
          documentId: r.id,
          embeddingVersion: env.EMBEDDING_VERSION,
          reason: 'reindex',
        },
        {
          jobId: `embed.${r.id}.${env.EMBEDDING_VERSION}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 15_000 },
          priority: 10,
        },
      );
    }
    console.log(`queued ${rows.length} document(s) for embedding version ${env.EMBEDDING_VERSION}`);
  } finally {
    await queue.close();
    redis.disconnect();
    await pool.end();
  }
}

void main();
