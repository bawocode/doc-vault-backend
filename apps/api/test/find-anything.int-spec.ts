/**
 * Document Intelligence P2 "Find anything" (docs/plans/document-intelligence.md F3): the query set over
 * the gold documents must find the right document in the top 3; questions are answered from facts with
 * their passage; several matching documents are all returned; other users' facts never appear.
 * Facts come from the fake extractor (src/ai/fake-extract.ts), so this scores the search, not the model.
 */
import type { INestApplication } from '@nestjs/common';
import { writeFileSync } from 'node:fs';
import { Redis } from 'ioredis';
import request from 'supertest';
import { goldSet } from '../src/intelligence/eval/gold.js';
import { querySet, scoreQueries } from '../src/intelligence/eval/queries.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';

describe('find anything (P2)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let redis: Redis;
  let alice: SignedIn;
  let bob: SignedIn;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const gold = goldSet(1);
  const goldOf = new Map<string, string>(); // document id → gold id
  const TODAY = '2026-10-08';

  const facts = (who: SignedIn, q: string, deep = false) =>
    api()
      .get('/v1/search/facts')
      .query({ q, today: TODAY, ...(deep ? { deep: 'true' } : {}) })
      .set(who.auth)
      .expect(200)
      .then((r) => r.body);

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-find@example.com');
    bob = await signIn(app, mailer, 'bob-find@example.com');
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    for (const d of gold) {
      const id = await seedReadDocument({ app, infra, redis }, alice, `${d.title}.pdf`, d.pages);
      goldOf.set(id, d.id);
    }
    for (const id of goldOf.keys()) {
      await until(
        () =>
          api()
            .get(`/v1/documents/${id}/intelligence`)
            .set(alice.auth)
            .then((r) => r.body),
        (b) => b.status === 'done',
        120_000,
      );
    }
  }, 600_000);

  afterAll(async () => {
    redis?.disconnect();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('the query set finds the right document in the top 3', async () => {
    const results = [];
    const debug: string[] = [];
    for (const query of querySet(gold)) {
      const body = await facts(alice, query.q);
      const topDocs: string[] = [];
      for (const i of body.items as { documentId: string }[]) {
        const g = goldOf.get(i.documentId)!;
        if (!topDocs.includes(g)) topDocs.push(g);
      }
      results.push({ query, topDocs });
      if (process.env.FIND_DEBUG && !topDocs.slice(0, 3).includes(query.expect))
        debug.push(
          [
            'MISS',
            query.q,
            JSON.stringify(body.plan),
            JSON.stringify(
              (
                body.items as {
                  documentId: string;
                  docType: string;
                  fact: { type: string; valueText: string };
                }[]
              )
                .slice(0, 4)
                .map((i) => [goldOf.get(i.documentId), i.docType, i.fact.type, i.fact.valueText]),
            ),
          ].join(' '),
        );
    }
    const score = scoreQueries(results);
    if (process.env.FIND_EVAL_OUT)
      writeFileSync(process.env.FIND_EVAL_OUT, JSON.stringify({ ...score, debug }, null, 2));
    expect(score.n).toBeGreaterThanOrEqual(40);
    expect(score.top3).toBeGreaterThanOrEqual(0.8);
  });

  it('a question is answered from a fact, with the passage to open', async () => {
    const lease = gold.find((d) => d.id === 'lease-1')!;
    const end = lease.expected.find((e) => e.type === 'end')!.value;
    const body = await facts(alice, 'When does my lease end?');
    expect(body.plan).toMatchObject({
      intent: 'answer',
      docTypes: ['lease'],
      confident: true,
      source: 'rules',
    });
    const top = body.items[0];
    expect(goldOf.get(top.documentId)).toBe('lease-1');
    expect(top.fact).toMatchObject({ type: 'end', valueDate: end });
    expect(top.fact.quote.length).toBeGreaterThan(5);
    expect(top.fact.page).toBeGreaterThanOrEqual(1);
  });

  it('several matching documents are all returned (never just one picked)', async () => {
    const body = await facts(alice, 'What expires?');
    const expiring = gold.filter((d) => d.expected.some((e) => e.type === 'expiry')).length;
    expect(body.documentCount).toBeGreaterThanOrEqual(Math.min(3, expiring));
  });

  it('no structure, no fact results: the ordinary search handles it', async () => {
    const body = await facts(alice, 'holiday photos from spain');
    expect(body).toMatchObject({ items: [], documentCount: 0, plan: { confident: false, entities: [] } });
  });

  it('deep: the model reads a query the rules could not, and only fills what they left empty', async () => {
    const shallow = await facts(alice, '[fake:plan] my cover for the motor');
    expect(shallow.plan.confident).toBe(false);
    const deep = await facts(alice, '[fake:plan] my cover for the motor', true);
    expect(deep.plan).toMatchObject({
      source: 'model',
      docTypes: ['insurance_policy'],
      factTypes: ['expiry'],
    });
    expect(goldOf.get(deep.items[0].documentId)).toBe('insurance-1');
  });

  it("another user's facts never appear", async () => {
    expect((await facts(bob, 'When does my lease end?')).items).toEqual([]);
    expect((await facts(bob, 'rent over £1')).items).toEqual([]);
  });

  it('validates input', async () => {
    await api().get('/v1/search/facts').query({ q: '' }).set(alice.auth).expect(400);
    await api().get('/v1/search/facts').query({ q: 'x', today: 'tomorrow' }).set(alice.auth).expect(400);
    await api().get('/v1/search/facts').query({ q: 'rent' }).expect(401);
  });
});
