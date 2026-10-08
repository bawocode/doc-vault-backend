import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { createS3Client } from '../src/infra/infra.module.js';
import { RESUME_PRIORITY, ReaperService } from '../src/jobs/processors/reaper.service.js';
import { QUEUE_PREFIX } from '../src/jobs/queues.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, TEST_BUCKET, type TestInfra } from './support/containers.js';
import { randomPdfLike, uploadFile } from './support/upload.js';

const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end)
      throw new Error(`condition not met within ${ms} ms; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

describe('documents, sync, events, purge, reaper (Stage 2 slice)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let alice: SignedIn;
  let bob: SignedIn;
  let pg: Client; // superuser: only to arrange time-based states and inspect residue
  let s3: S3Client;
  let redis: Redis;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());

  /** What the Python read stage does on success (slice 5 implements it for real). */
  async function simulateRead(userId: string, documentId: string) {
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    try {
      await w.query('BEGIN');
      await w.query("select set_config('app.user_id', $1, true)", [userId]);
      await w.query(
        "insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, 1, $2, 595, 842, 21, 'notice period applies')",
        [documentId, userId],
      );
      await w.query(
        "insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, text, token_count, fts_config) values (gen_random_uuid(), $1, $2, 0, 1, 0, 1, 21, 'notice period applies', 3, 'english')",
        [documentId, userId],
      );
      await w.query(
        "update documents set stage = 'summarise', index_status = 'lexical', page_count = 1 where id = $1",
        [documentId],
      );
      await w.query('COMMIT');
    } finally {
      await w.end();
    }
    for (const [q, id] of [
      ['ingest-summarise', `summarise.${documentId}.1`],
      ['ingest-embed', `embed.${documentId}.1`],
    ] as const) {
      const queue = new Queue(q, { connection: redis, prefix: QUEUE_PREFIX });
      await queue.add(
        q,
        {
          v: 1,
          userId,
          documentId,
          ...(q === 'ingest-embed' ? { embeddingVersion: 1 } : { pipelineVersion: 1 }),
        },
        { jobId: id },
      );
      await queue.close();
    }
  }

  /** The updated_at trigger would undo a plain UPDATE; replica mode skips triggers for this session. */
  async function backdate(documentId: string, interval: string) {
    await pg.query('SET session_replication_role = replica');
    try {
      await pg.query(`update documents set updated_at = now() - interval '${interval}' where id = $1`, [
        documentId,
      ]);
    } finally {
      await pg.query('SET session_replication_role = DEFAULT');
    }
  }

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice@example.com');
    bob = await signIn(app, mailer, 'bob@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    s3 = createS3Client(infra.env);
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    redis?.disconnect();
    s3?.destroy();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('after the read, summarise and embed stages, a document becomes Ready and syncs', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(2048));
    expect(document.status).toBe('processing');
    await simulateRead(alice.userId, document.id);
    const ready = await until(
      () => http().get(`/v1/documents/${document.id}`).set(alice.auth),
      (r) => r.body.status === 'ready',
    );
    assertMatchesSchema('DocumentDetailDto', ready.body);
    expect(ready.body).toMatchObject({ stage: 'done', indexStatus: 'done', pageCount: 1 });
    expect(ready.body.processing[0]).toMatchObject({ stage: 'read', status: 'queued', attempt: 1 });
  });

  it('sync: full, incremental, paginated, and correct when a transaction commits after the cursor', async () => {
    for (let i = 0; i < 4; i++) await uploadFile(app, bob.auth, randomPdfLike(1000 + i));
    const full = await http().get('/v1/sync?limit=2').set(bob.auth).expect(200);
    assertMatchesSchema('SyncResponseDto', full.body);
    expect(full.body.hasMore).toBe(true);
    expect(full.body.categories).toHaveLength(4);
    const seen = new Set<string>(full.body.documents.map((d: { id: string }) => d.id));
    let cursor = full.body.nextCursor as string;
    for (let page = 0; page < 5; page++) {
      const r = await http().get(`/v1/sync?limit=2&cursor=${cursor}`).set(bob.auth).expect(200);
      r.body.documents.forEach((d: { id: string }) => seen.add(d.id));
      expect(r.body.categories).toEqual([]); // only on a cycle's first page
      cursor = r.body.nextCursor;
      if (!r.body.hasMore) break;
    }
    expect(seen.size).toBe(4);
    const quiet = await http().get(`/v1/sync?cursor=${cursor}`).set(bob.auth).expect(200);
    const target = [...seen][0]!;

    // A worker transaction that started before the next cursor was taken but commits after it.
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    await w.query('BEGIN');
    await w.query("select set_config('app.user_id', $1, true)", [bob.userId]);
    await w.query("update documents set title = 'Edited by a slow transaction' where id = $1", [target]);
    const mid = await http().get(`/v1/sync?cursor=${quiet.body.nextCursor}`).set(bob.auth).expect(200);
    expect(mid.body.documents.map((d: { id: string }) => d.id)).not.toContain(target); // not committed yet
    await w.query('COMMIT');
    await w.end();
    const after = await http().get(`/v1/sync?cursor=${mid.body.nextCursor}`).set(bob.auth).expect(200);
    expect(after.body.documents.find((d: { id: string }) => d.id === target)?.title).toBe(
      'Edited by a slow transaction',
    );
  });

  it('rename and set categories are visible in incremental sync; other users see nothing', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(3000));
    const base = (await http().get('/v1/sync').set(alice.auth)).body.nextCursor;
    await http()
      .patch(`/v1/documents/${document.id}`)
      .set(alice.auth)
      .send({ title: 'Home Insurance Policy' })
      .expect(200);
    const finance = (await http().get('/v1/categories').set(alice.auth)).body.items.find(
      (c: { name: string }) => c.name === 'Finance',
    ).id;
    const withCat = await http()
      .put(`/v1/documents/${document.id}/categories`)
      .set(alice.auth)
      .send({ categoryIds: [finance] })
      .expect(200);
    expect(withCat.body).toMatchObject({
      categoryIds: [finance],
      title: 'Home Insurance Policy',
      titleSource: 'user',
      userEdited: { title: true },
    });
    const inc = await http().get(`/v1/sync?cursor=${base}`).set(alice.auth).expect(200);
    expect(inc.body.documents.map((d: { id: string }) => d.id)).toEqual([document.id]);
    expect((await http().get(`/v1/documents/${document.id}`).set(bob.auth)).status).toBe(404);
    expect(
      (await http().get('/v1/sync').set(bob.auth)).body.documents.map((d: { id: string }) => d.id),
    ).not.toContain(document.id);
  });

  it('delete: 202, hidden immediately, purge removes every object and row (residue zero), tombstone syncs', async () => {
    const file = randomPdfLike(4096);
    const { document } = await uploadFile(app, alice.auth, file);
    const prefix = `u/${alice.userId}/d/${document.id}/`;
    for (const k of ['thumb-s.webp', 'layout.v1.json.gz']) {
      await s3.send(new PutObjectCommand({ Bucket: TEST_BUCKET, Key: prefix + k, Body: 'x' }));
    }
    const usedBefore = (await http().get('/v1/me').set(alice.auth)).body.storageUsedBytes;
    const cursor = (await http().get('/v1/sync').set(alice.auth)).body.nextCursor;

    await http().delete(`/v1/documents/${document.id}`).set(alice.auth).expect(202);
    expect((await http().get(`/v1/documents/${document.id}`).set(alice.auth)).status).toBe(404);

    await until(
      () => pg.query('select count(*)::int as n from documents where id = $1', [document.id]),
      (r) => r.rows[0].n === 0,
    );
    for (const t of [
      'document_pages',
      'chunks',
      'document_categories',
      'document_tags',
      'jobs',
      'upload_sessions',
    ]) {
      expect(
        (await pg.query(`select count(*)::int as n from ${t} where document_id = $1`, [document.id])).rows[0]
          .n,
      ).toBe(0);
    }
    const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
    expect(
      (await s3.send(new ListObjectsV2Command({ Bucket: TEST_BUCKET, Prefix: prefix }))).KeyCount ?? 0,
    ).toBe(0);
    expect((await http().get('/v1/me').set(alice.auth)).body.storageUsedBytes).toBe(usedBefore - file.length);
    const inc = await http().get(`/v1/sync?cursor=${cursor}`).set(alice.auth).expect(200);
    expect(inc.body.tombstones).toContainEqual({ entity: 'document', id: document.id });
  });

  it('retry re-runs only a failed read (new job id); keep-file-only stops trying; wrong states are 409', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(5000));
    expect((await http().post(`/v1/documents/${document.id}/retry`).set(alice.auth)).status).toBe(409);
    await pg.query(
      "update documents set status = 'failed', failure_stage = 'read', failure_code = 'PDF_ENCRYPTED' where id = $1",
      [document.id],
    );
    const failed = await http().get(`/v1/documents/${document.id}`).set(alice.auth);
    expect(failed.body.failure).toEqual({ stage: 'read', code: 'PDF_ENCRYPTED' });

    const retried = await http().post(`/v1/documents/${document.id}/retry`).set(alice.auth).expect(202);
    expect(retried.body).toMatchObject({ status: 'processing', stage: 'read', failure: null });
    const q = new Queue('ingest-read', { connection: redis, prefix: QUEUE_PREFIX });
    expect(await q.getJob(`read.${document.id}.1.2`)).toBeDefined();
    await q.close();

    await pg.query(
      "update documents set status = 'failed', failure_stage = 'read', failure_code = 'FILE_CORRUPT' where id = $1",
      [document.id],
    );
    const kept = await http().post(`/v1/documents/${document.id}/keep-file-only`).set(alice.auth).expect(200);
    expect(kept.body).toMatchObject({
      status: 'ready',
      failure: null,
      summaryStatus: 'not_applicable',
      indexStatus: 'not_applicable',
    });
  });

  it('a failed document can be deleted (regression: check constraint on failure_stage)', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(6000));
    await pg.query(
      "update documents set status = 'failed', failure_stage = 'read', failure_code = 'PDF_ENCRYPTED' where id = $1",
      [document.id],
    );
    await http().delete(`/v1/documents/${document.id}`).set(alice.auth).expect(202);
    await http().get(`/v1/documents/${document.id}`).set(alice.auth).expect(404);
  });

  it('reaper: re-queues a lost read, times out a stuck one, expires abandoned uploads, re-queues purges', async () => {
    const reaper = worker.get(ReaperService);
    const q = new Queue('ingest-read', { connection: redis, prefix: QUEUE_PREFIX });

    const lost = (await uploadFile(app, alice.auth, randomPdfLike(6000))).document;
    await (await q.getJob(`read.${lost.id}.1.1`))?.remove(); // simulate a crash after commit, before enqueue
    await backdate(lost.id, '5 minutes');

    const stuck = (await uploadFile(app, alice.auth, randomPdfLike(6100))).document;
    await backdate(stuck.id, '25 minutes');

    const abandoned = await http()
      .post('/v1/uploads')
      .set(alice.auth)
      .send({
        documentId: '0192a3b4-0000-7000-8000-0000000000aa',
        filename: 'left.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 10,
        sha256: 'c'.repeat(64),
      })
      .expect(201);
    await pg.query("update upload_sessions set expires_at = now() - interval '1 minute' where id = $1", [
      abandoned.body.uploadId,
    ]);

    const report = await reaper.sweep();
    expect(report).toMatchObject({ requeuedRead: 1, timedOut: 1, expiredUploads: 1 });
    expect(await q.getJob(`read.${lost.id}.1.1`)).toBeDefined();
    expect((await http().get(`/v1/documents/${stuck.id}`).set(alice.auth)).body.failure).toEqual({
      stage: 'read',
      code: 'STAGE_TIMEOUT',
    });
    expect(
      (await http().get(`/v1/documents/${abandoned.body.documentId}`).set(alice.auth)).body.failure,
    ).toEqual({ stage: 'upload', code: 'UPLOAD_EXPIRED' });
    expect((await reaper.sweep()).requeuedRead).toBe(0); // idempotent: the job is live now
    await q.close();
  });

  it('reaper resumes ready documents whose summary or embeddings never finished (model down, job lost)', async () => {
    const reaper = worker.get(ReaperService);
    const summarise = new Queue('ingest-summarise', { connection: redis, prefix: QUEUE_PREFIX });
    const embed = new Queue('ingest-embed', { connection: redis, prefix: QUEUE_PREFIX });
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(6300));
    // Ready with keyword search, but the summary and embeddings never ran (their jobs are gone).
    await pg.query('SET session_replication_role = replica');
    try {
      await pg.query(
        "update documents set status = 'ready', stage = 'done', summary_status = 'pending', index_status = 'lexical' where id = $1",
        [document.id],
      );
    } finally {
      await pg.query('SET session_replication_role = DEFAULT');
    }
    await (await summarise.getJob(`summarise.${document.id}.1`))?.remove();
    await (await embed.getJob(`embed.${document.id}.1`))?.remove();
    await backdate(document.id, '20 minutes');

    const report = await reaper.sweep();
    expect(report).toMatchObject({ resumedSummaries: 1, resumedEmbeddings: 1 });
    const resumed = (
      await summarise.getJobs(['waiting', 'prioritized', 'delayed', 'active', 'completed', 'failed'])
    ).filter((j) => j.data.documentId === document.id);
    expect(resumed.map((j) => j.id)).toEqual([
      expect.stringMatching(new RegExp(`^summarise\\.${document.id}\\.1\\.resume\\d+$`)),
    ]);
    // Catch-up never jumps a fresh upload: lowest priority (un-prioritised jobs would run first).
    expect(resumed[0]!.opts.priority).toBe(RESUME_PRIORITY);
    // A second sweep in the same window doesn't pile up duplicates.
    expect(await reaper.sweep()).toMatchObject({ resumedSummaries: 0, resumedEmbeddings: 0 });

    // Recently changed documents are left alone (the normal pipeline may still be on it).
    await backdate(document.id, '1 minute');
    for (const j of resumed) await j.remove().catch(() => undefined);
    expect((await reaper.sweep()).resumedSummaries).toBe(0);
    await summarise.close();
    await embed.close();
  });

  it('events: a change publishes `sync` on the owner stream only; streams start with a catch-up sync', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(7000));
    // Test apps already listen on 127.0.0.1 (support/app.ts).
    const port = (app.getHttpServer().address() as { port: number }).port;
    const read = async (auth: Record<string, string>, ms: number) => {
      const ctl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/v1/events`, { headers: auth, signal: ctl.signal });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const reader = res.body!.getReader();
      let text = '';
      const timer = setTimeout(() => ctl.abort(), ms);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += new TextDecoder().decode(value);
        }
      } catch {
        /* aborted */
      } finally {
        clearTimeout(timer);
      }
      return text;
    };
    const aliceStream = read(alice.auth, 2500);
    const bobStream = read(bob.auth, 2500);
    await new Promise((r) => setTimeout(r, 700));
    await http().patch(`/v1/documents/${document.id}`).set(alice.auth).send({ title: 'Renamed' }).expect(200);
    const [a, b] = await Promise.all([aliceStream, bobStream]);
    expect(a.match(/event: sync/g)?.length ?? 0).toBeGreaterThanOrEqual(2); // catch-up + rename
    expect(b.match(/event: sync/g)?.length ?? 0).toBe(1); // catch-up only
    expect(a).toContain('data: {"type":"sync"}');
  });

  it('thumbnail redirects to a short-lived signed URL once generated, 404 before', async () => {
    const { document } = await uploadFile(app, alice.auth, randomPdfLike(8000));
    expect((await http().get(`/v1/documents/${document.id}/thumbnail`).set(alice.auth)).status).toBe(404);
    const key = `u/${alice.userId}/d/${document.id}/thumb-m.webp`;
    await s3.send(new PutObjectCommand({ Bucket: TEST_BUCKET, Key: key, Body: 'webp-bytes' }));
    await pg.query(`update documents set thumb_keys = $2 where id = $1`, [
      document.id,
      JSON.stringify({ s: key, m: key, l: key }),
    ]);
    const r = await http().get(`/v1/documents/${document.id}/thumbnail?size=m`).set(alice.auth).expect(302);
    expect(r.headers.location).toContain('X-Amz-Expires=300');
    expect(await (await fetch(r.headers.location!)).text()).toBe('webp-bytes');
    expect((await http().get(`/v1/documents/${document.id}/thumbnail`).set(bob.auth)).status).toBe(404);
  });
});
