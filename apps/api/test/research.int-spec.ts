/**
 * Stage 10: Research (RES-1…6) with the fake model, and Similar documents (SRCH-12, OQ-20).
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { ResearchProcessor } from '../src/research/research.processor.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { parseSse, seedReadDocument, until } from './support/seed.js';

describe('research and similar documents (Stage 10)', () => {
  let infra: TestInfra;
  let gotenberg: StartedTestContainer;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let pg: Client;
  let redis: Redis;
  let alice: SignedIn;
  let bob: SignedIn;
  let lease: string;
  let leaseCopy: string;
  let policy: string;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const ctx = () => ({ app, infra, redis });

  const ready = (who: SignedIn, id: string) =>
    until(
      () =>
        api()
          .get(`/v1/documents/${id}`)
          .set(who.auth)
          .then((r) => r.body),
      (d) => d.status === 'ready',
      60_000,
    );
  const finished = (who: SignedIn, id: string, ms = 60_000) =>
    until(
      () =>
        api()
          .get(`/v1/research/${id}`)
          .set(who.auth)
          .then((r) => r.body),
      (r) => ['complete', 'failed', 'cancelled'].includes(r.status),
      ms,
    );

  beforeAll(async () => {
    [infra, gotenberg] = await Promise.all([
      startInfra({ migrate: true }),
      new GenericContainer('gotenberg/gotenberg:8.37.0-libreoffice')
        .withExposedPorts(3000)
        .withWaitStrategy(Wait.forHttp('/health', 3000))
        .withStartupTimeout(120_000)
        .start(),
    ]);
    const env = {
      ...infra.env,
      GOTENBERG_URL: `http://${gotenberg.getHost()}:${gotenberg.getMappedPort(3000)}`,
      // One user starts 8 reports within a minute here; the per-user limit (5/min) is tested in hardening.
      RATE_LIMIT_MULTIPLIER: 10,
    };
    app = await createTestApp(env, mailer);
    worker = await createTestWorker(env);
    alice = await signIn(app, mailer, 'alice-research@example.com');
    bob = await signIn(app, mailer, 'bob-research@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    const leaseText = [
      'Rent\r\nThe rent is £1,250 per month, payable on the first day of each month.',
      'Deposit\r\nA deposit of £1,500 is held in a protection scheme and returned within 10 days of the end of the tenancy.',
      'Notice\r\nThe tenant may end the tenancy by giving two months notice in writing.',
    ];
    lease = await seedReadDocument(ctx(), alice, 'Lease Agreement.pdf', leaseText);
    leaseCopy = await seedReadDocument(ctx(), alice, 'Lease Agreement copy.pdf', leaseText);
    policy = await seedReadDocument(ctx(), alice, 'Home Insurance.pdf', [
      'Excess\r\nAn excess of £250 applies to every claim made under this policy.',
      'Renewal\r\nThe policy renews on 1 March each year unless cancelled with 14 days notice.',
    ]);
    for (const id of [lease, leaseCopy, policy]) await ready(alice, id);
  }, 240_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await gotenberg?.stop();
    await infra?.stop();
  });

  it('writes a report: sub-questions, a cited section for each, an overview and the sources', async () => {
    const start = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'What does the lease say about rent and deposit?' })
      .expect(202);
    assertMatchesSchema('ResearchDto', start.body);
    expect(start.body.status).toBe('queued');
    const r = await finished(alice, start.body.id);
    assertMatchesSchema('ResearchDto', r);
    expect(r.status).toBe('complete');
    expect(r.subQuestions).toHaveLength(3);
    expect(r.passagesFound).toBeGreaterThan(0);
    expect(r.passagesFound).toBeLessThanOrEqual(40);
    const report = r.report;
    expect(report.sections).toHaveLength(3);
    expect(report.overview.status).toBe('complete');
    // Every chip points at a citation of its own part, and every citation at a real chunk.
    for (const part of [report.overview, ...report.sections]) {
      const indices = new Set(part.citations.map((c: { index: number }) => c.index));
      for (const s of part.segments.filter((x: { type: string }) => x.type === 'cite'))
        expect(indices.has(s.index)).toBe(true);
      for (const c of part.citations) expect(c.index).toBeLessThanOrEqual(r.passagesFound);
    }
    const all = [report.overview, ...report.sections].flatMap(
      (p: { citations: { documentId: string }[] }) => p.citations,
    );
    expect(
      all.some((c: { documentId: string }) => c.documentId === lease || c.documentId === leaseCopy),
    ).toBe(true);
    expect(report.sources.length).toBeGreaterThan(0);
    expect(report.sources.every((s: { title: string; passages: number }) => s.title && s.passages > 0)).toBe(
      true,
    );
    const { rows } = await pg.query(
      'select count(*)::int as n from research_sources where research_id = $1',
      [r.id],
    );
    expect(rows[0].n).toBe(report.sources.length);
  });

  it('"Go deeper" researches the question an answer replied to, in that conversation\'s scope', async () => {
    const conv = await api()
      .post('/v1/conversations')
      .set(alice.auth)
      .send({ scope: { type: 'document', ids: [policy] } })
      .expect(201);
    const res = await api()
      .post(`/v1/conversations/${conv.body.id}/messages`)
      .set(alice.auth)
      .send({ question: 'What is the excess?', clientMessageId: randomUUID() })
      .buffer(true)
      .parse((r, cb) => {
        let body = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (body += c));
        r.on('end', () => cb(null, body));
      });
    const messageId = parseSse(res.body as string).find((e) => e.data.type === 'message.start')!.data
      .messageId as string;
    const start = await api().post('/v1/research').set(alice.auth).send({ messageId }).expect(202);
    expect(start.body).toMatchObject({
      question: 'What is the excess?',
      scope: { type: 'document', ids: [policy] },
    });
    const r = await finished(alice, start.body.id);
    expect(r.status).toBe('complete');
    const docs = new Set(
      [r.report.overview, ...r.report.sections].flatMap((p: { citations: { documentId: string }[] }) =>
        p.citations.map((c) => c.documentId),
      ),
    );
    expect([...docs]).toEqual([policy]); // the scope held
    await api().post('/v1/research').set(bob.auth).send({ messageId }).expect(404); // not Bob's answer
  });

  it('one report at a time; cancel discards the work', async () => {
    const slow = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'Rent and notice in the lease [fake:slow]' })
      .expect(202);
    const busy = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'Another one' })
      .expect(409);
    expect(busy.body.error).toMatchObject({
      code: 'RESEARCH_IN_PROGRESS',
      details: { researchId: slow.body.id },
    });
    await until(
      () =>
        api()
          .get(`/v1/research/${slow.body.id}`)
          .set(alice.auth)
          .then((r) => r.body),
      (r) => r.status === 'writing',
      30_000,
    );
    const cancelled = await api().post(`/v1/research/${slow.body.id}/cancel`).set(alice.auth).expect(200);
    expect(cancelled.body.status).toBe('cancelled');
    await new Promise((r) => setTimeout(r, 3000)); // let the worker notice and stop
    const after = (await api().get(`/v1/research/${slow.body.id}`).set(alice.auth).expect(200)).body;
    expect(after).toMatchObject({
      status: 'cancelled',
      report: null,
      sectionsDone: 0,
      passagesFound: 0,
      subQuestions: [],
    });
  });

  it('a failure keeps finished steps, and Retry resumes where it stopped (RES-4)', async () => {
    // Created directly and driven through the processor, so attempts are explicit.
    const id = randomUUID();
    await pg.query(
      "insert into research_runs (id, user_id, question) values ($1, $2, 'What does the lease say about the deposit? [fake:error-once]')",
      [id, alice.userId],
    );
    const processor = worker.get(ResearchProcessor);
    const job = { userId: alice.userId, researchId: id };
    // Each sub-question's first stream fails once: attempt 1 dies on section 1, and so on.
    await expect(processor.process(job, { attempt: 1, maxAttempts: 2 })).rejects.toThrow();
    await processor.process(job, { attempt: 2, maxAttempts: 2 }); // final attempt: marks failed
    let r = (await api().get(`/v1/research/${id}`).set(alice.auth).expect(200)).body;
    expect(r).toMatchObject({
      status: 'failed',
      step: 'write',
      errorCode: 'AI_PROVIDER_UNAVAILABLE',
      sectionsDone: 1,
    });
    expect(r.subQuestions).toHaveLength(3); // decomposition kept
    const before = (await pg.query('select sections from research_runs where id = $1', [id])).rows[0]
      .sections;

    const retried = await api().post(`/v1/research/${id}/retry`).set(alice.auth).expect(200);
    expect(retried.body.status).toBe('queued');
    // The worker's own retries (backoff 15 s, 30 s) absorb the remaining one-off failures:
    // section 3, then the overview.
    r = await until(
      () =>
        api()
          .get(`/v1/research/${id}`)
          .set(alice.auth)
          .then((x) => x.body),
      (x) => x.status === 'complete' || (x.status === 'failed' && x.errorCode !== 'AI_PROVIDER_UNAVAILABLE'),
      150_000,
    );
    expect(r.status).toBe('complete');
    const after = (await pg.query('select sections from research_runs where id = $1', [id])).rows[0].sections;
    expect(after[0]).toEqual(before[0]); // the section written before the failure was not rewritten
  }, 240_000);

  it('saves a report as a searchable note; notes are private', async () => {
    const start = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'When does the insurance policy renew?' })
      .expect(202);
    const r = await finished(alice, start.body.id);
    const note = await api().post(`/v1/research/${r.id}/note`).set(alice.auth).send({}).expect(201);
    assertMatchesSchema('NoteDto', note.body);
    expect(note.body).toMatchObject({ title: 'When does the insurance policy renew?', researchId: r.id });
    expect(note.body.sources.map((s: { id: string }) => s.id)).toContain(policy);
    const found = await api()
      .get('/v1/research-notes')
      .query({ q: 'renews March' })
      .set(alice.auth)
      .expect(200);
    expect(found.body.items.map((n: { id: string }) => n.id)).toEqual([note.body.id]);
    expect(found.body.items[0].snippet).toMatch(/March/);
    expect(
      (await api().get('/v1/research-notes').query({ q: 'renews March' }).set(bob.auth).expect(200)).body
        .items,
    ).toEqual([]);
    await api().delete(`/v1/research-notes/${note.body.id}`).set(bob.auth).expect(404);
    await api().get(`/v1/research/${r.id}`).set(bob.auth).expect(404);
    const me = await api().get('/v1/me').set(alice.auth).expect(200);
    expect(me.body.researchNoteCount).toBe(1);
  });

  it('renders the report as a PDF with page references (RES-6)', async () => {
    const start = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'What is the notice period in the lease?' })
      .expect(202);
    const r = await finished(alice, start.body.id);
    const pdf = await api()
      .get(`/v1/research/${r.id}/pdf`)
      .set(alice.auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(
      /attachment; filename="What is the notice period in the lease\.pdf"/,
    );
    const body = pdf.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(body.length).toBeGreaterThan(2000);
  }, 120_000);

  it("similar documents: the closest of your own, never itself, never someone else's", async () => {
    const r = await api().get(`/v1/documents/${lease}/similar`).set(alice.auth).expect(200);
    assertMatchesSchema('SimilarListDto', r.body);
    expect(r.body.status).toBe('ok');
    expect(r.body.items[0]).toMatchObject({ id: leaseCopy });
    expect(r.body.items[0].similarity).toBeGreaterThan(0.9); // same text, slightly different title
    expect(r.body.items.map((x: { id: string }) => x.id)).not.toContain(lease);
    await api().get(`/v1/documents/${lease}/similar`).set(bob.auth).expect(404);
  });

  it('deleting a cited document scrubs it from reports and notes (ASK-14)', async () => {
    const start = await api()
      .post('/v1/research')
      .set(alice.auth)
      .send({ question: 'What is the insurance excess?' })
      .expect(202);
    const r = await finished(alice, start.body.id);
    await api().post(`/v1/research/${r.id}/note`).set(alice.auth).send({}).expect(201);
    await api()
      .delete(`/v1/documents/${policy}`)
      .set(alice.auth)
      .expect((x) => expect([200, 202, 204]).toContain(x.status));
    await until(
      () =>
        pg.query('select count(*)::int as n from documents where id = $1', [policy]).then((x) => x.rows[0].n),
      (n) => n === 0,
      60_000,
    );
    const after = (await api().get(`/v1/research/${r.id}`).set(alice.auth).expect(200)).body;
    const cites = [after.report.overview, ...after.report.sections].flatMap(
      (p: { citations: { documentId: string; deleted: boolean; quote: string | null }[] }) => p.citations,
    );
    for (const c of cites.filter((c: { documentId: string }) => c.documentId === policy))
      expect(c).toMatchObject({ deleted: true, quote: null });
    const row = (await pg.query('select passages, report_text from research_runs where id = $1', [r.id]))
      .rows[0];
    expect(JSON.stringify(row.passages)).not.toContain(policy);
    expect(row.report_text).not.toContain('Home Insurance');
    const note = (await pg.query('select body from research_notes where research_id = $1', [r.id])).rows[0];
    expect(note.body).not.toContain('Home Insurance');
  });
});
