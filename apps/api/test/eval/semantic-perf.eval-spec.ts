/**
 * Semantic search benchmark (PERF-1, ADR-0002): p95 < 400 ms for a 5,000-document / ~600k-chunk user
 * in a multi-tenant database, and the data behind SEMANTIC_EXACT_SCAN_MAX and hnsw.ef_search.
 *
 * Vectors are synthetic but clustered (500 topic centres + per-chunk noise), which behaves like real
 * embeddings for an ANN index; uniformly random vectors would be an unrealistic worst case. Query
 * embeddings are pre-seeded into the per-user cache, so timings are the server's own work — the model
 * call is measured separately by the retrieval eval. Not part of CI:
 *
 *   pnpm perf:semantic          (PERF_SCALE=0.02 for a quick smoke run)
 *
 * Writes docs/evals/semantic-perf.md.
 */
import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { QUERY_EMBEDDER } from '../../src/ai/ai.module.js';
import type { Embedder } from '../../src/ai/embedder.js';
import { DbService } from '../../src/db/db.service.js';
import { VectorIndex } from '../../src/search/vector-index.js';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from '../support/app.js';
import { startInfra, type TestInfra } from '../support/containers.js';
import { randomPdfLike, uploadFile } from '../support/upload.js';

const OUT = fileURLToPath(new URL('../../../../docs/evals/', import.meta.url));
const SCALE = Number(process.env.PERF_SCALE ?? 1); // 0.1 for a quick smoke run

interface BenchUser {
  key: string;
  docs: number;
  chunksPerDoc: number;
}
const USERS: BenchUser[] = [
  { key: 'big', docs: Math.round(5000 * SCALE), chunksPerDoc: 120 }, // PERF-1 target user
  { key: 't1', docs: Math.round(500 * SCALE), chunksPerDoc: 50 }, // other tenants share the index
  { key: 't2', docs: Math.round(500 * SCALE), chunksPerDoc: 50 },
  { key: 'm5k', docs: 50, chunksPerDoc: 100 },
  { key: 'm20k', docs: 200, chunksPerDoc: 100 },
  { key: 'm50k', docs: 500, chunksPerDoc: 100 },
  { key: 'm100k', docs: 1000, chunksPerDoc: 100 }, // just above the exact-scan limit
];
const QUERIES = 40;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
};
const fmt = (xs: number[]) => `${pct(xs, 0.5).toFixed(0)} / ${pct(xs, 0.95).toFixed(0)}`;

describe('semantic search benchmark (PERF-1)', () => {
  let infra: TestInfra;
  let pg: Client;
  let redis: Redis;
  const mailer = new CapturingMailer();
  // Three servers over one database: production config, exact scan forced, HNSW forced.
  const apps: Record<'prod' | 'exact' | 'hnsw' | 'hnsw200', INestApplication> = {} as never;
  const signed: Record<string, Record<string, SignedIn>> = { prod: {} };
  const categories: Record<string, string> = {};
  const lines: string[] = [];
  let buildSeconds = 0;
  let totalChunks = 0;

  beforeAll(async () => {
    infra = await startInfra({
      migrate: true,
      postgres: {
        settings: {
          shared_buffers: '1GB',
          effective_cache_size: '3GB',
          max_parallel_maintenance_workers: '6',
        },
        shmBytes: 2.5 * 1024 ** 3,
      },
    });
    apps.prod = await createTestApp(infra.env, mailer);
    apps.exact = await createTestApp({ ...infra.env, SEMANTIC_EXACT_SCAN_MAX: 100_000_000 }, mailer);
    apps.hnsw = await createTestApp({ ...infra.env, SEMANTIC_EXACT_SCAN_MAX: 0 }, mailer);
    apps.hnsw200 = await createTestApp(
      { ...infra.env, SEMANTIC_EXACT_SCAN_MAX: 0, SEMANTIC_EF_SEARCH: 200 },
      mailer,
    );
    // Only the production server is called over HTTP; the others are driven through their services.
    for (const u of USERS) signed.prod![u.key] = await signIn(apps.prod, mailer, `perf-${u.key}@example.com`);
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() }); // superuser: bulk load
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });

    // Clustered synthetic vectors, generated inside Postgres.
    await pg.query(`
      create unlogged table bench_centers as
        select g as cid, l2_normalize((select array_agg(random()::real - 0.5) from generate_series(1, 1024) where g >= 0)::vector) as v
        from generate_series(0, 499) g;
      create unlogged table bench_noise as
        select g as nid, (select array_agg((random()::real - 0.5) * 0.06) from generate_series(1, 1024) where g >= 0)::vector as v
        from generate_series(0, 1998) g;
      create unlogged table bench_qnoise as
        select g as nid, (select array_agg((random()::real - 0.5) * 0.08) from generate_series(1, 1024) where g >= 0)::vector as v
        from generate_series(0, ${QUERIES - 1}) g;
      create unlogged table bench_docs (doc_id uuid, user_id uuid, ord int);
      drop index chunks_embedding_hnsw;`);

    const cols = (
      await pg.query<{ column_name: string }>(
        `select column_name from information_schema.columns
         where table_schema = 'public' and table_name = 'documents' and is_generated = 'NEVER'
           and column_name not in ('id', 'sha256', 'title', 'original_filename', 'created_at', 'updated_at')`,
      )
    ).rows.map((r) => `"${r.column_name}"`);
    const text =
      'Synthetic passage text standing in for a real chunk of a scanned or typed document. '.repeat(5);

    for (const u of USERS) {
      const s = signed.prod![u.key]!;
      const { document } = await uploadFile(apps.prod, s.auth, randomPdfLike(4096), {
        filename: 'template.pdf',
      });
      await pg.query(
        `update documents set status = 'ready', stage = 'done', index_status = 'done', summary_status = 'done',
           page_count = 1, ready_at = now() where id = $1`,
        [document.id],
      );
      await pg.query(
        `insert into documents (id, sha256, title, original_filename, created_at, updated_at, ${cols.join(', ')})
         select gen_random_uuid(), sha256((g || ':' || $1::text)::bytea), 'Synthetic ' || g,
                'synthetic-' || g || '.pdf', now() - (g || ' minutes')::interval, now(), ${cols.map((c) => `t.${c}`).join(', ')}
         from documents t, generate_series(1, $2::int - 1) g where t.id = $3`,
        [s.userId, u.docs, document.id],
      );
      await pg.query(
        `insert into bench_docs select id, user_id, (row_number() over (order by id))::int from documents where user_id = $1`,
        [s.userId],
      );
      await pg.query(
        `insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset,
           heading_path, heading_text, text, token_count, fts_config, embedding, embedding_version)
         select gen_random_uuid(), b.doc_id, b.user_id, k, 1, 0, 1, 400, array['Section ' || k], 'Section ' || k, $2,
                100, 'english', l2_normalize(c.v + n.v)::halfvec(1024), 1
         from bench_docs b cross join generate_series(0, $3::int - 1) k
         join bench_centers c on c.cid = (b.ord * 7 + k / 40) % 500
         join bench_noise n on n.nid = (b.ord * 131 + k) % 1999
         where b.user_id = $1`,
        [s.userId, text, u.chunksPerDoc],
      );
      // A category on 2% of the user's documents: the selective-filter case for the ANN index.
      const cat = await request(apps.prod.getHttpServer())
        .post('/v1/categories')
        .set(s.auth)
        .send({ name: 'Bench', colorKey: 'teal', iconKey: 'receipt' })
        .expect(201);
      categories[u.key] = cat.body.id;
      await pg.query(
        `insert into document_categories (document_id, category_id, user_id)
         select doc_id, $2, user_id from bench_docs where user_id = $1 and ord % 50 = 0`,
        [s.userId, cat.body.id],
      );
      totalChunks += u.docs * u.chunksPerDoc;
    }

    // Build the index the way a reindex would (same definition as migration 0006).
    const t0 = performance.now();
    await pg.query(`set maintenance_work_mem = '2GB'`);
    await pg.query(`set max_parallel_maintenance_workers = 6`);
    await pg.query(
      'create index chunks_embedding_hnsw on chunks using hnsw (embedding halfvec_cosine_ops) with (m = 16, ef_construction = 64)',
    );
    buildSeconds = (performance.now() - t0) / 1000;
    await pg.query('analyze');
  }, 4 * 3_600_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    for (const app of Object.values(apps)) await app?.close();
    await infra?.stop();
  });

  /** Query vectors near the user's own topics, pre-seeded into the query-embedding cache. */
  async function seedQueries(u: BenchUser, userId: string): Promise<{ q: string; v: number[] }[]> {
    const embedder = apps.prod.get<Embedder>(QUERY_EMBEDDER);
    const out: { q: string; v: number[] }[] = [];
    for (let i = 0; i < QUERIES; i++) {
      const r = await pg.query<{ v: string }>(
        `select l2_normalize(c.v + q.v)::text as v from bench_centers c, bench_qnoise q
         where c.cid = (($1::int * 37 + 1) * 7 + $2::int) % 500 and q.nid = $1`,
        [i, u.key.length],
      );
      const v = JSON.parse(r.rows[0]!.v) as number[];
      const q = `bench ${u.key} query ${i}`;
      const key = `dv:qemb:${userId}:${createHash('sha256').update(`${embedder.model}|${infra.env.EMBEDDING_VERSION}|${q}`).digest('hex')}`;
      await redis.set(key, JSON.stringify(v), 'EX', 86_400);
      out.push({ q, v });
    }
    return out;
  }

  async function nearest(
    app: 'exact' | 'hnsw' | 'hnsw200',
    userId: string,
    v: number[],
    categoryId?: string,
  ) {
    const index = apps[app].get(VectorIndex);
    const t0 = performance.now();
    const hits = await apps[app]
      .get(DbService)
      .withUserTx(userId, (tx) =>
        index.nearestChunks(
          tx,
          userId,
          v,
          { q: 'x', categoryIds: categoryId ? [categoryId] : undefined },
          100,
        ),
      );
    return { ms: performance.now() - t0, ids: hits.slice(0, 10).map((h) => h.chunkId), n: hits.length };
  }

  it(
    'measures exact vs HNSW latency and recall per library size, and end-to-end p95 for the big user',
    async () => {
      const pgVersion = (await pg.query('select version()')).rows[0].version as string;
      const vectorVersion = (await pg.query("select extversion from pg_extension where extname = 'vector'"))
        .rows[0].extversion as string;
      lines.push(
        '# Semantic search benchmark (PERF-1)',
        '',
        `${totalChunks.toLocaleString('en-GB')} chunks across ${USERS.length} users in one database (1024-d halfvec, clustered synthetic vectors). ` +
          `HNSW m=16, ef_construction=64; queries use iterative relaxed-order scan, re-sorted. ` +
          `Postgres ${pgVersion.split(' ')[1]}, pgvector ${vectorVersion}, shared_buffers 1GB, in Docker on a ${cpus().length}-thread Intel Mac shared with other projects' containers.`,
        '',
        `HNSW build over all chunks: **${(buildSeconds / 60).toFixed(1)} min** (maintenance_work_mem 2GB, 6 parallel workers).`,
        '',
        '## Exact scan vs HNSW, by library size (database time incl. the size check, ms, p50 / p95; recall@10 of HNSW vs exact)',
        '',
        '| User | Chunks | Filter | Exact | HNSW ef=100 | recall@10 | HNSW ef=200 | recall@10 | ef=100 short results |',
        '|---|---|---|---|---|---|---|---|---|',
      );
      for (const u of USERS.filter((x) => x.key !== 't1' && x.key !== 't2')) {
        const userId = signed.prod![u.key]!.userId;
        const queries = await seedQueries(u, userId);
        for (const filtered of [false, true]) {
          const cat = filtered ? categories[u.key] : undefined;
          // The exact scan of the big library takes seconds per query; a subset is enough for its p95.
          const qs = u.key === 'big' && !filtered ? queries.slice(0, 15) : queries;
          // Each method runs as its own batch, so one doesn't evict the other's pages between queries.
          const run = async (app: 'exact' | 'hnsw' | 'hnsw200') => {
            const out = [];
            for (const { v } of qs) out.push(await nearest(app, userId, v, cat));
            return out;
          };
          const h100 = await run('hnsw');
          const h200 = await run('hnsw200');
          const ex = await run('exact');
          const recallOf = (hs: typeof ex) =>
            hs.map((h, i) => {
              const truth = new Set(ex[i]!.ids);
              return truth.size ? h.ids.filter((id) => truth.has(id)).length / truth.size : 1;
            });
          const short = h100.filter((h, i) => h.n < ex[i]!.n).length; // scan budget exhausted by other tenants' rows
          const r100 = recallOf(h100);
          const r200 = recallOf(h200);
          const exact = ex.map((e) => e.ms);
          const hnsw = h100.map((h) => h.ms);
          const recalls = r100;
          const mean = (rs: number[]) =>
            `${((rs.reduce((a, b) => a + b, 0) / rs.length) * 100).toFixed(1)} % (min ${(Math.min(...rs) * 100).toFixed(0)} %)`;
          lines.push(
            `| ${u.key} | ${(u.docs * u.chunksPerDoc).toLocaleString('en-GB')} | ${filtered ? 'category (2% of docs)' : 'none'} | ${fmt(exact)} | ${fmt(hnsw)} | ${mean(recalls)} | ${fmt(h200.map((h) => h.ms))} | ${mean(r200)} | ${short} / ${qs.length} |`,
          );
        }
      }

      // End to end through the API with the production config (cached query embedding).
      const big = USERS[0]!;
      const s = signed.prod!.big!;
      const queries = await seedQueries(big, s.userId);
      const http = request(apps.prod.getHttpServer());
      const e2e: Record<string, number[]> = { none: [], category: [] };
      for (const filtered of [false, true]) {
        for (const { q } of queries) {
          const t0 = performance.now();
          await http
            .get('/v1/search/semantic')
            .query({ q, limit: 20, ...(filtered ? { categoryIds: categories.big } : {}) })
            .set(s.auth)
            .expect(200);
          e2e[filtered ? 'category' : 'none']!.push(performance.now() - t0);
        }
      }
      const counts: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        await apps.prod.get(DbService).withUserTx(s.userId, (tx) =>
          tx.execute(
            // Same statement VectorIndex runs to pick exact vs HNSW.
            sql`select count(*)::int as n from (select 1 from chunks where user_id = ${s.userId} and embedding_version = 1 limit ${infra.env.SEMANTIC_EXACT_SCAN_MAX + 1}) s`,
          ),
        );
        counts.push(performance.now() - t0);
      }
      const p95 = Math.max(pct(e2e.none!, 0.95), pct(e2e.category!, 0.95));
      lines.push(
        '',
        `## End to end: GET /v1/search/semantic for the ${(big.docs * big.chunksPerDoc).toLocaleString('en-GB')}-chunk user (production config, ms, p50 / p95)`,
        '',
        '| Filter | Server time (query embedding cached) |',
        '|---|---|',
        `| none | ${fmt(e2e.none!)} |`,
        `| category (2% of docs) | ${fmt(e2e.category!)} |`,
        '',
        `Of which the per-query chunk count (exact-vs-HNSW decision): ${fmt(counts)} ms.`,
        '',
        `PERF-1, semantic leg only (p95 < 400 ms, query embedding cached): **${p95 < 400 ? 'met' : 'NOT met'}** (worst p95 ${p95.toFixed(0)} ms). The lexical leg at this size is not measured here (synthetic chunk text is identical). ` +
          'An uncached query adds the embedding call: 266 / 335 ms (p50 / p95) for Qwen3-Embedding-0.6B on this CPU (docs/evals/retrieval-qwen3-embedding-0.6b.md).',
      );
      mkdirSync(OUT, { recursive: true });
      writeFileSync(`${OUT}semantic-perf${SCALE === 1 ? '' : `-scale-${SCALE}`}.md`, `${lines.join('\n')}\n`);
      console.log(lines.join('\n'));
    },
    4 * 3_600_000,
  );
});
