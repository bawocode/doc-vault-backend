/**
 * Stage 4: the summarise stage with the deterministic fake model, plus the edit / tag / suggestion /
 * category / bulk endpoints. Covers PROC-4/CARD-6 (validation, retry, failed_retrying but Ready),
 * CARD-5 (user edits survive re-processing), CAT-7 (suggestion once), metering without content.
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { QUEUE_PREFIX } from '../src/jobs/queues.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { roleUri, startInfra, type TestInfra } from './support/containers.js';
import { randomPdfLike, uploadFile } from './support/upload.js';

const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`not met within ${ms} ms; last: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

const INVOICE = [
  'Invoice 0042\r\nInvoice 0042 from Rowan Supplies to Meridian Analytics for twelve office chairs. Payment is due within thirty days of the invoice date.',
  'Terms\r\nLate payments accrue interest at two percent per month. The total paid by bank transfer was 4200.',
];

describe('summaries, suggestions, tags and categories (Stage 4)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let alice: SignedIn;
  let bob: SignedIn;
  let pg: Client;
  let redis: Redis;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());
  const get = (id: string, who = alice) =>
    http()
      .get(`/v1/documents/${id}`)
      .set(who.auth)
      .then((r) => r.body);

  /** What the Python read stage does, then the summarise + embed jobs it enqueues. */
  async function readDoc(
    who: SignedIn,
    filename: string,
    pages: string[],
    opts: { summariseJobId?: string } = {},
  ) {
    const { document } = await uploadFile(
      app,
      who.auth,
      randomPdfLike(2000 + Math.floor(Math.random() * 5000)),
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
        "update documents set stage = 'summarise', index_status = 'lexical', fts_config = 'english', page_count = $2 where id = $1",
        [document.id, pages.length],
      );
      await w.query('COMMIT');
    } finally {
      await w.end();
    }
    await enqueue(who, document.id, opts.summariseJobId);
    return document.id as string;
  }

  async function enqueue(who: SignedIn, documentId: string, summariseJobId?: string) {
    const summarise = new Queue('ingest-summarise', { connection: redis, prefix: QUEUE_PREFIX });
    await summarise.add(
      'summarise',
      { v: 1, userId: who.userId, documentId, pipelineVersion: 1, reason: 'ingest' },
      {
        jobId: summariseJobId ?? `summarise.${documentId}.1`,
        attempts: 2,
        backoff: { type: 'fixed', delay: 100 },
      },
    );
    await summarise.close();
    const embed = new Queue('ingest-embed', { connection: redis, prefix: QUEUE_PREFIX });
    await embed.add(
      'embed',
      { v: 1, userId: who.userId, documentId, embeddingVersion: 1 },
      { jobId: `embed.${documentId}.1` },
    );
    await embed.close();
  }

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-sum@example.com');
    bob = await signIn(app, mailer, 'bob-sum@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
  }, 300_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('fills the card: AI title, summary, key points with pages, unconfirmed tags, a pending suggestion; Ready', async () => {
    const id = await readDoc(alice, 'invoice_0042.pdf', INVOICE);
    const d = await until(
      () => get(id),
      (b) => b.status === 'ready',
    );
    assertMatchesSchema('DocumentDetailDto', d);
    expect(d).toMatchObject({
      title: 'Invoice 0042',
      titleSource: 'ai',
      summaryStatus: 'done',
      docType: 'invoice',
    });
    expect(d.summary.length).toBeLessThanOrEqual(160);
    expect(d.keyPoints.length).toBeGreaterThan(0);
    expect(d.keyPoints.every((k: { page?: number }) => k.page === 1 || k.page === 2)).toBe(true);
    expect(d.tags.length).toBeGreaterThan(0);
    expect(
      d.tags.every((t: { source: string; confirmed: boolean }) => t.source === 'ai' && !t.confirmed),
    ).toBe(true);
    expect(d.suggestion).toMatchObject({ state: 'pending', categoryName: 'Finance' });

    // Embedding calls are metered too (Stage 5); this test is about the summary call.
    const usage = await pg.query("select * from ai_usage where user_id = $1 and purpose = 'summarise'", [
      alice.userId,
    ]);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({ purpose: 'summarise', provider: 'fake', outcome: 'ok' });
    expect(usage.rows[0].input_tokens).toBeGreaterThan(0);
    // Metering stores no content (ADR-0009): only counters and labels.
    expect(Object.keys(usage.rows[0]).sort()).toEqual([
      'cache_read_tokens',
      'cost_micros',
      'created_at',
      'id',
      'input_tokens',
      'latency_ms',
      'model',
      'outcome',
      'output_tokens',
      'provider',
      'purpose',
      'user_id',
    ]);
  });

  it('retries once after invalid output, then succeeds (PROC-4)', async () => {
    const id = await readDoc(alice, '[fake:malformed] receipt.pdf', INVOICE);
    await until(
      () => get(id),
      (b) => b.status === 'ready',
    );
    const outcomes = await pg.query(
      "select outcome from ai_usage where user_id = $1 and purpose = 'summarise' and created_at > now() - interval '1 minute' order by created_at",
      [alice.userId],
    );
    expect(outcomes.rows.map((r) => r.outcome).slice(-2)).toEqual(['invalid_output', 'ok']);
    expect((await get(id)).summaryStatus).toBe('done');
  });

  it('still invalid after the retry: Ready and keyword-searchable with failed_retrying, background re-try queued (CARD-6)', async () => {
    const id = await readDoc(alice, '[fake:malformed-always] notes.pdf', [
      'Gardening\r\nThe zucchini bed needs watering every evening in summer.',
    ]);
    const d = await until(
      () => get(id),
      (b) => b.status === 'ready',
    );
    expect(d.summaryStatus).toBe('failed_retrying');
    expect(d.summary).toBeNull();
    const hits = await http().get('/v1/search/lexical').query({ q: 'zucchini' }).set(alice.auth).expect(200);
    expect(hits.body.items.map((i: { documentId: string }) => i.documentId)).toContain(id);
    const q = new Queue('ingest-summarise', { connection: redis, prefix: QUEUE_PREFIX });
    const retry = await q.getJob(`summarise.${id}.1.r1`);
    expect(retry && (await retry.isDelayed())).toBe(true);
    await q.close();
  });

  it('user edits survive re-processing, and AI never re-adds tags the user changed (CARD-5)', async () => {
    const id = await readDoc(alice, 'lease.pdf', [
      'Tenancy\r\nThe tenant pays rent on the first of each month. The landlord holds the deposit in a protection scheme.',
    ]);
    const before = await until(
      () => get(id),
      (b) => b.status === 'ready',
    );
    await http()
      .patch(`/v1/documents/${id}`)
      .set(alice.auth)
      .send({ title: 'My flat lease', summary: 'Mine.', keyPoints: [{ text: 'Rent on the 1st', page: 1 }] })
      .expect(200);
    const aiTag = before.tags[0];
    await http().delete(`/v1/documents/${id}/tags/${aiTag.id}`).set(alice.auth).expect(200);
    const added = await http()
      .post(`/v1/documents/${id}/tags`)
      .set(alice.auth)
      .send({ name: 'Flat' })
      .expect(201);
    expect(added.body.tags).toContainEqual(
      expect.objectContaining({ name: 'flat', source: 'user', confirmed: true }),
    );

    // Force a re-run, as a pipeline-version reprocess would.
    await pg.query("update documents set summary_status = 'pending' where id = $1", [id]);
    await enqueue(alice, id, `summarise.${id}.1.again`);
    const after = await until(
      () => get(id),
      (b) => b.summaryStatus === 'done',
    );
    expect(after).toMatchObject({
      title: 'My flat lease',
      titleSource: 'user',
      summary: 'Mine.',
      keyPoints: [{ text: 'Rent on the 1st', page: 1 }],
    });
    expect(after.userEdited).toEqual({ title: true, summary: true, keyPoints: true });
    expect(after.tags.map((t: { name: string }) => t.name)).not.toContain(aiTag.name);
    expect(after.tags.map((t: { name: string }) => t.name)).toContain('flat');
  });

  it('suggestion: accept files it and confirms tags; skip never re-prompts; change keeps only chosen tags (CAT-7)', async () => {
    const a = await readDoc(
      alice,
      'invoice-a.pdf',
      INVOICE.map((p) => p.replace('0042', '0101')),
    );
    const da = await until(
      () => get(a),
      (b) => b.status === 'ready' && b.suggestion.state === 'pending',
    );
    const accepted = await http()
      .post(`/v1/documents/${a}/suggestion`)
      .set(alice.auth)
      .send({ action: 'accept' })
      .expect(200);
    expect(accepted.body.categoryIds).toEqual([da.suggestion.categoryId]);
    expect(accepted.body.tags.every((t: { confirmed: boolean }) => t.confirmed)).toBe(true);
    expect(accepted.body.suggestion.state).toBe('accepted');

    const b = await readDoc(
      alice,
      'invoice-b.pdf',
      INVOICE.map((p) => p.replace('0042', '0202')),
    );
    await until(
      () => get(b),
      (x) => x.suggestion.state === 'pending',
    );
    await http().post(`/v1/documents/${b}/suggestion`).set(alice.auth).send({ action: 'skip' }).expect(200);
    await pg.query("update documents set summary_status = 'pending' where id = $1", [b]);
    await enqueue(alice, b, `summarise.${b}.1.again`);
    const rerun = await until(
      () => get(b),
      (x) => x.summaryStatus === 'done',
    );
    expect(rerun.suggestion.state).toBe('skipped');

    const c = await readDoc(
      alice,
      'invoice-c.pdf',
      INVOICE.map((p) => p.replace('0042', '0303')),
    );
    const dc = await until(
      () => get(c),
      (x) => x.suggestion.state === 'pending',
    );
    const [work] = (await http().get('/v1/categories').set(alice.auth)).body.items.filter(
      (x: { name: string }) => x.name === 'Work',
    );
    const keep = dc.tags[0].id;
    const changed = await http()
      .post(`/v1/documents/${c}/suggestion`)
      .set(alice.auth)
      .send({ action: 'change', categoryIds: [work.id], keepTagIds: [keep] })
      .expect(200);
    expect(changed.body.categoryIds).toEqual([work.id]);
    expect(changed.body.tags.map((t: { id: string }) => t.id)).toEqual([keep]);

    await http().post(`/v1/documents/${c}/suggestion`).set(bob.auth).send({ action: 'skip' }).expect(404);
  });

  it('categories: merge moves documents, children and suggestions; order sets one level; tags autocomplete', async () => {
    const cats = (await http().get('/v1/categories').set(alice.auth)).body.items as {
      id: string;
      name: string;
    }[];
    const finance = cats.find((x) => x.name === 'Finance')!;
    const receipts = (
      await http()
        .post('/v1/categories')
        .set(alice.auth)
        .send({ name: 'Receipts', colorKey: 'teal', iconKey: 'receipt' })
        .expect(201)
    ).body;
    const sub = (
      await http()
        .post('/v1/categories')
        .set(alice.auth)
        .send({ name: '2026', colorKey: 'slate', iconKey: 'folder', parentId: receipts.id })
        .expect(201)
    ).body;
    const doc = await readDoc(alice, 'till.pdf', [
      'Receipt\r\nTill receipt for groceries, total paid 31 at the corner shop on Monday.',
    ]);
    await until(
      () => get(doc),
      (b) => b.status === 'ready',
    );
    await http()
      .put(`/v1/documents/${doc}/categories`)
      .set(alice.auth)
      .send({ categoryIds: [receipts.id, finance.id] })
      .expect(200);

    const merged = await http()
      .post(`/v1/categories/${receipts.id}/merge`)
      .set(alice.auth)
      .send({ intoCategoryId: finance.id })
      .expect(200);
    expect(merged.body.id).toBe(finance.id);
    expect((await get(doc)).categoryIds).toEqual([finance.id]);
    const after = (await http().get('/v1/categories').set(alice.auth)).body.items as {
      id: string;
      parentId: string | null;
    }[];
    expect(after.find((x) => x.id === sub.id)!.parentId).toBe(finance.id);
    expect(after.find((x) => x.id === receipts.id)).toBeUndefined();

    const top = after
      .filter((x) => x.parentId === null)
      .map((x) => x.id)
      .reverse();
    await http().put('/v1/categories/order').set(alice.auth).send({ ids: top }).expect(204);
    const reordered = (await http().get('/v1/categories').set(alice.auth)).body.items.filter(
      (x: { parentId: string | null }) => x.parentId === null,
    );
    expect(reordered.map((x: { id: string }) => x.id)).toEqual(top);
    await http()
      .put('/v1/categories/order')
      .set(alice.auth)
      .send({ ids: [top[0], sub.id] })
      .expect(400);

    const t = await http().get('/v1/tags').query({ query: 'inv' }).set(alice.auth).expect(200);
    assertMatchesSchema('TagListDto', t.body);
    expect(t.body.items.map((x: { name: string }) => x.name)).toContain('invoice');
    expect((await http().get('/v1/tags').set(bob.auth).expect(200)).body.items).toEqual([]);
  });

  it('bulk: per-document results; one missing id does not fail the rest', async () => {
    const one = await readDoc(alice, 'bulk-1.pdf', [
      'Bulk one\r\nThe first bulk document is about kites and string.',
    ]);
    const two = await readDoc(alice, 'bulk-2.pdf', [
      'Bulk two\r\nThe second bulk document is about boats and sails.',
    ]);
    await until(
      () => get(two),
      (b) => b.status === 'ready',
    );
    const [cat] = (await http().get('/v1/categories').set(alice.auth)).body.items;
    const missing = '0192a3b4-0000-7000-8000-00000000dead';
    const r = await http()
      .post('/v1/documents/bulk')
      .set(alice.auth)
      .send({ action: 'addCategory', documentIds: [one, two, missing], categoryIds: [cat.id] })
      .expect(200);
    assertMatchesSchema('BulkResponseDto', r.body);
    expect(r.body.results).toEqual([
      { id: one, ok: true, error: null },
      { id: two, ok: true, error: null },
      { id: missing, ok: false, error: 'DOCUMENT_NOT_FOUND' },
    ]);
    const del = await http()
      .post('/v1/documents/bulk')
      .set(alice.auth)
      .send({ action: 'delete', documentIds: [one, two] })
      .expect(200);
    expect(del.body.results.every((x: { ok: boolean }) => x.ok)).toBe(true);
    await http().get(`/v1/documents/${one}`).set(alice.auth).expect(404);
  });
});
