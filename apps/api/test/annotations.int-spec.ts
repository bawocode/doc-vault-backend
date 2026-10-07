/**
 * Favourites and highlights with notes (2026-10-07): owner-only, idempotent saves with client ids,
 * favourites travel through sync, highlights go when their document goes.
 */
import type { INestApplication } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';

describe('favourites and highlights', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let redis: Redis;
  let alice: SignedIn;
  let bob: SignedIn;
  let lease: string;
  let other: string;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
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

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-notes@example.com');
    bob = await signIn(app, mailer, 'bob-notes@example.com');
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    const ctx = { app, infra, redis };
    lease = await seedReadDocument(ctx, alice, 'Lease.pdf', [
      'Rent\r\nThe rent is £1,250 per month.',
      'Ending\r\nEither party may end the tenancy with two months notice.',
    ]);
    other = await seedReadDocument(ctx, alice, 'Policy.pdf', ['Cover\r\nThe policy covers fire and flood.']);
    await ready(alice, lease);
    await ready(alice, other);
  }, 180_000);

  afterAll(async () => {
    redis?.disconnect();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('favourite: PATCH marks and unmarks; it shows in sync and is not a content edit', async () => {
    const on = await api()
      .patch(`/v1/documents/${lease}`)
      .set(alice.auth)
      .send({ favourite: true })
      .expect(200);
    assertMatchesSchema('DocumentDto', on.body);
    expect(on.body.favouritedAt).toEqual(expect.any(String));
    expect(on.body.userEdited).toMatchObject({ title: false, summary: false });
    const sync = await api().get('/v1/sync').set(alice.auth).expect(200);
    const docs = sync.body.documents as { id: string; favouritedAt: string | null }[];
    expect(docs.find((d) => d.id === lease)!.favouritedAt).toBe(on.body.favouritedAt);
    expect(docs.find((d) => d.id === other)!.favouritedAt).toBeNull();
    // Marking again keeps the original time (the Favourites tab orders by it).
    const again = await api()
      .patch(`/v1/documents/${lease}`)
      .set(alice.auth)
      .send({ favourite: true })
      .expect(200);
    expect(again.body.favouritedAt).toBe(on.body.favouritedAt);
    const off = await api()
      .patch(`/v1/documents/${lease}`)
      .set(alice.auth)
      .send({ favourite: false })
      .expect(200);
    expect(off.body.favouritedAt).toBeNull();
    await api().patch(`/v1/documents/${lease}`).set(bob.auth).send({ favourite: true }).expect(404);
  });

  it('highlights: create, list in reading order, change colour and note, retry-safe, delete', async () => {
    const h1 = randomUUID();
    const h2 = randomUUID();
    const body = (page: number, start: number, end: number, text: string, extra: object = {}) => ({
      documentId: lease,
      page,
      startOffset: start,
      endOffset: end,
      text,
      color: 'yellow',
      ...extra,
    });
    await api()
      .put(`/v1/highlights/${h2}`)
      .set(alice.auth)
      .send(body(2, 7, 40, 'Either party may end the tenancy'))
      .expect(200);
    const created = await api()
      .put(`/v1/highlights/${h1}`)
      .set(alice.auth)
      .send(body(1, 5, 33, 'The rent is £1,250 per month', { note: '  Check the standing order  ' }))
      .expect(200);
    assertMatchesSchema('HighlightDto', created.body);
    expect(created.body.note).toBe('Check the standing order'); // trimmed; the title is the text
    // A retried create (lost response) is the same highlight, not a duplicate.
    await api()
      .put(`/v1/highlights/${h1}`)
      .set(alice.auth)
      .send(body(1, 5, 33, 'The rent is £1,250 per month', { note: 'Check the standing order' }))
      .expect(200);

    const list = await api().get(`/v1/documents/${lease}/highlights`).set(alice.auth).expect(200);
    assertMatchesSchema('HighlightListDto', list.body);
    expect((list.body.items as { id: string }[]).map((h) => h.id)).toEqual([h1, h2]);

    const recoloured = await api()
      .put(`/v1/highlights/${h1}`)
      .set(alice.auth)
      .send(body(1, 5, 33, 'The rent is £1,250 per month', { color: 'pink', note: null }))
      .expect(200);
    expect(recoloured.body).toMatchObject({ color: 'pink', note: null, createdAt: created.body.createdAt });

    await api().delete(`/v1/highlights/${h2}`).set(alice.auth).expect(204);
    await api().delete(`/v1/highlights/${h2}`).set(alice.auth).expect(404);
    expect((await api().get(`/v1/documents/${lease}/highlights`).set(alice.auth)).body.items).toHaveLength(1);
  });

  it('validation: colour, empty range, page beyond the document, moving to another document', async () => {
    const id = randomUUID();
    const base = { documentId: lease, page: 1, startOffset: 0, endOffset: 4, text: 'Rent', color: 'yellow' };
    await api()
      .put(`/v1/highlights/${id}`)
      .set(alice.auth)
      .send({ ...base, color: 'orange' })
      .expect(400);
    await api()
      .put(`/v1/highlights/${id}`)
      .set(alice.auth)
      .send({ ...base, endOffset: 0 })
      .expect(400);
    await api()
      .put(`/v1/highlights/${id}`)
      .set(alice.auth)
      .send({ ...base, page: 9 })
      .expect(400);
    await api().put(`/v1/highlights/${id}`).set(alice.auth).send(base).expect(200);
    await api()
      .put(`/v1/highlights/${id}`)
      .set(alice.auth)
      .send({ ...base, documentId: other })
      .expect(409);
  });

  it("another user can't see, change, take over or delete a highlight, or highlight your document", async () => {
    const id = randomUUID();
    const base = { documentId: lease, page: 1, startOffset: 0, endOffset: 4, text: 'Rent', color: 'yellow' };
    await api().put(`/v1/highlights/${id}`).set(alice.auth).send(base).expect(200);
    await api().get(`/v1/documents/${lease}/highlights`).set(bob.auth).expect(404);
    await api().put(`/v1/highlights/${randomUUID()}`).set(bob.auth).send(base).expect(404); // Alice's document
    const bobDoc = await seedReadDocument({ app, infra, redis }, bob, 'Bob.pdf', [
      'Mine\r\nBob owns this one.',
    ]);
    await ready(bob, bobDoc);
    // Alice's highlight id, Bob's own document: refused without revealing the id exists.
    await api()
      .put(`/v1/highlights/${id}`)
      .set(bob.auth)
      .send({ ...base, documentId: bobDoc, text: 'Mine' })
      .expect(404);
    await api().delete(`/v1/highlights/${id}`).set(bob.auth).expect(404);
    const mine = (await api().get(`/v1/documents/${lease}/highlights`).set(alice.auth)).body.items as {
      id: string;
      text: string;
    }[];
    expect(mine.find((h) => h.id === id)!.text).toBe('Rent');
  });

  it('deleting the document removes its highlights', async () => {
    await api()
      .put(`/v1/highlights/${randomUUID()}`)
      .set(alice.auth)
      .send({
        documentId: other,
        page: 1,
        startOffset: 0,
        endOffset: 5,
        text: 'Cover',
        color: 'blue',
        note: 'Renew in May',
      })
      .expect(200);
    await api()
      .delete(`/v1/documents/${other}`)
      .set(alice.auth)
      .expect((r) => expect([200, 202, 204]).toContain(r.status));
    await api().get(`/v1/documents/${other}/highlights`).set(alice.auth).expect(404);
    // Gone from the table once the purge runs, not just hidden (owner connection, no RLS context).
    const pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    try {
      await until(
        () =>
          pg
            .query('select count(*)::int as n from highlights where document_id = $1', [other])
            .then((r) => r.rows[0].n as number),
        (n) => n === 0,
        60_000,
      );
    } finally {
      await pg.end();
    }
  });
});
