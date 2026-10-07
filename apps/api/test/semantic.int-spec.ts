/**
 * Stage 5: embed stage, semantic search (Mode A tail), hybrid retrieval (Mode B) with the deterministic
 * fake embedder. Covers SRCH-3 (filters inside the vector query), SRCH-13 (no semantic hit before
 * embeddings exist), X-1, both query plans (exact scan and HNSW), and degradation when the embedder is down.
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { QUEUE_PREFIX } from '../src/jobs/queues.js';
import { RetrievalService } from '../src/search/retrieval.service.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, type TestInfra } from './support/containers.js';
import { randomPdfLike, uploadFile } from './support/upload.js';

const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`not met within ${ms} ms; last: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

describe('embeddings, semantic search and hybrid retrieval (Stage 5)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let alice: SignedIn;
  let bob: SignedIn;
  let pg: Client;
  let redis: Redis;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());
  const get = (id: string) =>
    http()
      .get(`/v1/documents/${id}`)
      .set(alice.auth)
      .then((r) => r.body);

  async function readDoc(
    who: SignedIn,
    filename: string,
    pages: string[],
    opts: { ocr?: boolean; enqueue?: boolean } = {},
  ) {
    const { document } = await uploadFile(
      app,
      who.auth,
      randomPdfLike(2000 + Math.floor(Math.random() * 6000)),
      { filename },
    );
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    try {
      await w.query('BEGIN');
      await w.query("select set_config('app.user_id', $1, true)", [who.userId]);
      for (const [i, text] of pages.entries()) {
        const heading = text.split('\r\n')[0]!;
        await w.query(
          'insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, $2, $3, 595, 842, $4, $5)',
          [document.id, i + 1, who.userId, text.length, text],
        );
        await w.query(
          `insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, heading_path, heading_text, text, token_count, fts_config)
           values (gen_random_uuid(), $1, $2, $3, $4, 0, $4, $5, $6, $7, $8, 40, 'english')`,
          [document.id, who.userId, i, i + 1, text.length, [heading], heading, text],
        );
      }
      await w.query(
        "update documents set stage = 'summarise', index_status = 'lexical', fts_config = 'english', page_count = $2, ocr = $3 where id = $1",
        [document.id, pages.length, opts.ocr ?? false],
      );
      await w.query('COMMIT');
    } finally {
      await w.end();
    }
    if (opts.enqueue !== false) await enqueue(who, document.id);
    return document.id as string;
  }

  async function enqueue(who: SignedIn, documentId: string, attempts = 2) {
    const s = new Queue('ingest-summarise', { connection: redis, prefix: QUEUE_PREFIX });
    await s.add(
      'summarise',
      { v: 1, userId: who.userId, documentId, pipelineVersion: 1 },
      { jobId: `summarise.${documentId}.1`, attempts: 2 },
    );
    await s.close();
    const e = new Queue('ingest-embed', { connection: redis, prefix: QUEUE_PREFIX });
    await e.add(
      'embed',
      { v: 1, userId: who.userId, documentId, embeddingVersion: 1 },
      { jobId: `embed.${documentId}.1`, attempts, backoff: { type: 'fixed', delay: 100 } },
    );
    await e.close();
  }

  const semantic = (who: SignedIn, query: Record<string, string>) =>
    http()
      .get('/v1/search/semantic')
      .query(query)
      .set(who.auth)
      .then((r) => {
        // Says what came back: a 404 here once under full-suite load, not reproducible alone.
        if (r.status !== 200) throw new Error(`semantic ${r.status}: ${JSON.stringify(r.body)}`);
        assertMatchesSchema('SemanticResponseDto', r.body);
        return r.body as {
          items: {
            documentId: string;
            relatedLabel: string | null;
            match: { page: number; snippet: string } | null;
          }[];
          degraded: boolean;
        };
      });

  let lease: string;
  let manual: string;
  let receipt: string;

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    // The production cut-off (0.62) is tuned for the real model; the fake embedder's hashed vectors sit
    // further apart, and these tests are about filters and plumbing, not match quality.
    infra.env = { ...infra.env, SEMANTIC_MAX_DISTANCE: 0.9 };
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-sem@example.com');
    bob = await signIn(app, mailer, 'bob-sem@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    lease = await readDoc(alice, 'lease.pdf', [
      'Ending the tenancy\r\nThe tenant may end the tenancy early by giving the landlord two months written notice.',
      'Deposit\r\nThe deposit is held in a protection scheme and returned within ten days after the tenancy ends.',
    ]);
    manual = await readDoc(alice, 'manual.pdf', [
      'Battery care\r\nFast charging needs the supplied charger. Keep the battery above thirty percent during updates.',
    ]);
    receipt = await readDoc(
      alice,
      'receipt.pdf',
      ['Receipt\r\nHardware store receipt for a battery charger and two extension cables, total paid 4200.'],
      { ocr: true },
    );
    await until(
      () => Promise.all([lease, manual, receipt].map(get)),
      (ds) => ds.every((d) => d.status === 'ready' && d.indexStatus === 'done'),
    );
  }, 300_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('embeds every chunk at the current version plus a document vector, then Ready with index done', async () => {
    const r = await pg.query(
      'select count(*)::int as n, count(embedding)::int as e, min(embedding_version) as v from chunks where document_id = $1',
      [lease],
    );
    expect(r.rows[0]).toEqual({ n: 2, e: 2, v: 1 });
    const d = await pg.query(
      'select doc_vector is not null as has, doc_vector_version from documents where id = $1',
      [lease],
    );
    expect(d.rows[0]).toEqual({ has: true, doc_vector_version: 1 });
    const usage = await pg.query(
      "select count(*)::int as n from ai_usage where user_id = $1 and purpose = 'embed.chunks' and outcome = 'ok'",
      [alice.userId],
    );
    expect(usage.rows[0].n).toBeGreaterThan(0);
  });

  it('semantic search returns the closest documents with a related label, excludes rows already shown', async () => {
    const r = await semantic(alice, { q: 'how much notice to end the tenancy' });
    expect(r.degraded).toBe(false);
    expect(r.items[0]!.documentId).toBe(lease);
    expect(r.items[0]!.relatedLabel).toBe('ending the tenancy');
    expect(r.items[0]!.match!.page).toBe(1);
    const excluded = await semantic(alice, { q: 'how much notice to end the tenancy', exclude: lease });
    expect(excluded.items.map((i) => i.documentId)).not.toContain(lease);
    // Second identical query is served from the per-user query-embedding cache.
    expect((await redis.keys(`dv:qemb:${alice.userId}:*`)).length).toBeGreaterThan(0);
  });

  it('filters are inside the vector query: limit 1 still finds the filtered document (SRCH-3)', async () => {
    const top = await semantic(alice, { q: 'battery charger', limit: '1' });
    expect(top.items.map((i) => i.documentId)).toEqual([manual]);
    const scanned = await semantic(alice, { q: 'battery charger', types: 'scanned', limit: '1' });
    expect(scanned.items.map((i) => i.documentId)).toEqual([receipt]);
  });

  it("never returns a document before its embeddings exist (SRCH-13), nor another user's (X-1)", async () => {
    const pending = await readDoc(
      alice,
      'pending.pdf',
      ['Pending\r\nThe tenancy notice period for the garage is one month.'],
      { enqueue: false },
    );
    const r = await semantic(alice, { q: 'tenancy notice period garage' });
    expect(r.items.map((i) => i.documentId)).not.toContain(pending);
    expect((await semantic(bob, { q: 'tenancy notice' })).items).toEqual([]);
  });

  it('hybrid retrieval fuses lexical and vector ranks at chunk level (Mode B)', async () => {
    const retrieval = app.get(RetrievalService);
    const r = await retrieval.retrieve(alice.userId, { q: 'deposit returned after the tenancy' }, 5);
    expect(r.degraded).toBe(false);
    expect(r.chunks[0]!.documentId).toBe(lease);
    expect(r.chunks[0]!.text).toContain('deposit');
    expect(r.chunks[0]!.lexRank).not.toBeNull();
    expect(r.chunks[0]!.vecRank).not.toBeNull();
    expect(r.chunks.every((c, i) => i === 0 || c.score <= r.chunks[i - 1]!.score)).toBe(true);
  });

  it('the HNSW plan returns the same top result as the exact scan', async () => {
    const hnswApp = await createTestApp({ ...infra.env, SEMANTIC_EXACT_SCAN_MAX: 0 }, mailer);
    try {
      // Each app instance signs with its own ephemeral key, so sign in against this one.
      const me = await signIn(hnswApp, mailer, alice.email);
      const r = await request(hnswApp.getHttpServer())
        .get('/v1/search/semantic')
        .query({ q: 'how much notice to end the tenancy' })
        .set(me.auth)
        .expect(200);
      expect(r.body.items[0].documentId).toBe(lease);
    } finally {
      await hnswApp.close();
    }
  });

  it('embedder down: semantic search degrades and documents stay keyword-searchable with lexical_degraded', async () => {
    const down = {
      ...infra.env,
      EMBED_PROVIDER: 'openai-compatible' as const,
      EMBED_BASE_URL: 'http://127.0.0.1:9',
      EMBED_MODEL: 'none',
      EMBED_TIMEOUT_MS: 2000,
    };
    const downApp = await createTestApp(down, mailer);
    try {
      const me = await signIn(downApp, mailer, alice.email);
      const r = await request(downApp.getHttpServer())
        .get('/v1/search/semantic')
        .query({ q: 'a query nobody has cached' })
        .set(me.auth)
        .expect(200);
      expect(r.body).toEqual({ items: [], degraded: true });
      const retrieval = downApp.get(RetrievalService);
      const lexOnly = await retrieval.retrieve(alice.userId, { q: 'deposit returned' }, 5);
      expect(lexOnly.degraded).toBe(true);
      expect(lexOnly.chunks[0]!.documentId).toBe(lease);
    } finally {
      await downApp.close();
    }

    await worker.close();
    const downWorker = await createTestWorker(down);
    try {
      const id = await readDoc(
        alice,
        'kites.pdf',
        ['Kites\r\nThe kite festival is held on the beach every August.'],
        { enqueue: false },
      );
      await enqueue(alice, id, 1);
      const d = await until(
        () => get(id),
        (b) => b.indexStatus === 'lexical_degraded' && b.status === 'ready',
      );
      expect(d.status).toBe('ready');
      const hits = await http()
        .get('/v1/search/lexical')
        .query({ q: 'kite festival' })
        .set(alice.auth)
        .expect(200);
      expect(hits.body.items.map((i: { documentId: string }) => i.documentId)).toContain(id);
      const q = new Queue('ingest-embed', { connection: redis, prefix: QUEUE_PREFIX });
      const retry = await q.getJob(`embed.${id}.1.r1`);
      expect(retry && (await retry.isDelayed())).toBe(true);
      await q.close();
    } finally {
      await downWorker.close();
    }
  });
});
