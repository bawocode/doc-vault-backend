/**
 * Document Intelligence P4 (docs/plans/document-intelligence.md F5): contacts found across documents,
 * compare with the previous version, and an AI draft email that is only returned (never sent).
 */
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import request from 'supertest';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';

const lease = (start: string, end: string, rent: string, notice: string) => [
  `ASSURED SHORTHOLD TENANCY AGREEMENT\nThis agreement is made between Brightway Lettings Ltd (the Landlord) and Ada Obi (the Tenant).\n` +
    `Property: Flat 4, 12 Albion Road, London.\nThe tenancy begins on ${start} and ends on ${end}.\n` +
    `The rent is £${rent} per month, payable in advance on the first day of each month.`,
  `TERMINATION\nThe Tenant must give ${notice} months' written notice before the end of the tenancy.\n` +
    `CONTACT\nBrightway Lettings Ltd, Lettings team\nEmail: lettings@brightway.example\nTel: 020 7946 0000`,
];

describe('document actions (P4)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let redis: Redis;
  let alice: SignedIn;
  let bob: SignedIn;
  let older: string;
  let newer: string;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const intel = (id: string) =>
    until(
      () =>
        api()
          .get(`/v1/documents/${id}/intelligence`)
          .set(alice.auth)
          .then((r) => r.body),
      (b) => b.status === 'done',
      60_000,
    );

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-actions@example.com');
    bob = await signIn(app, mailer, 'bob-actions@example.com');
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    older = await seedReadDocument(
      { app, infra, redis },
      alice,
      'Tenancy 2025.pdf',
      lease('1 March 2025', '28 February 2026', '1,250.00', 'one'),
    );
    newer = await seedReadDocument(
      { app, infra, redis },
      alice,
      'Tenancy 2026.pdf',
      lease('1 March 2026', '28 February 2027', '1,320.00', 'two'),
    );
    await intel(older);
    await intel(newer);
  }, 300_000);

  afterAll(async () => {
    redis?.disconnect();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it("find contact: the landlord's email, phone and address from the documents, with passages", async () => {
    const b = await intel(newer);
    const landlord = b.entities.find((e: { role: string }) => e.role === 'landlord');
    expect(landlord.name).toBe('Brightway Lettings Ltd');
    const res = await api().get(`/v1/entities/${landlord.id}/contacts`).set(alice.auth).expect(200);
    expect(res.body.entityName).toBe('Brightway Lettings Ltd');
    const byKind = (k: string) =>
      res.body.items.filter((c: { kind: string }) => c.kind === k).map((c: { value: string }) => c.value);
    expect(byKind('email')).toEqual(['lettings@brightway.example']);
    expect(byKind('phone')).toEqual(['020 7946 0000']);
    expect(byKind('address')).toContain('Flat 4, 12 Albion Road, London');
    expect(res.body.items[0].quote).toMatch(/Brightway|lettings@/);
    await api().get(`/v1/entities/${landlord.id}/contacts`).set(bob.auth).expect(404);
  });

  it('compare with previous: the older lease, fact by fact, changes marked', async () => {
    const res = await api().get(`/v1/documents/${newer}/compare`).set(alice.auth).expect(200);
    expect(res.body.previous.id).toBe(older);
    const rent = res.body.rows.find((r: { type: string }) => r.type === 'rent');
    expect(rent).toMatchObject({ changed: true, before: { valueNum: 1250 }, after: { valueNum: 1320 } });
    expect(rent.before.quote).toMatch(/1,250/);
    expect(res.body.rows.find((r: { type: string }) => r.type === 'landlord').changed).toBe(false);
    // The older one has nothing before it.
    expect(
      (await api().get(`/v1/documents/${older}/compare`).set(alice.auth).expect(200)).body,
    ).toMatchObject({ previous: null, rows: [] });
    await api().get(`/v1/documents/${newer}/compare`).set(bob.auth).expect(404);
  });

  it('draft email: written from the facts, addressed to the counterparty, labelled, never sent', async () => {
    const sentBefore = mailer.sent.length;
    const res = await api()
      .post(`/v1/documents/${newer}/draft-email`)
      .set(alice.auth)
      .send({ purpose: 'notice' })
      .expect(200);
    expect(res.body).toMatchObject({
      to: 'lettings@brightway.example',
      recipientName: 'Brightway Lettings Ltd',
      aiDraft: true,
    });
    expect(res.body.subject).toMatch(/^Notice/);
    expect(res.body.body).toMatch(/Dear Brightway Lettings Ltd/);
    expect(res.body.body).toMatch(/28 February 2027/);
    expect(mailer.sent.length).toBe(sentBefore); // nothing leaves DocVault
    await api()
      .post(`/v1/documents/${newer}/draft-email`)
      .set(alice.auth)
      .send({ purpose: 'threaten' })
      .expect(400);
    await api()
      .post(`/v1/documents/${newer}/draft-email`)
      .set(bob.auth)
      .send({ purpose: 'notice' })
      .expect(404);
  });
});
