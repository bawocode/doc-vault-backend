/**
 * Document Intelligence P0 (docs/plans/document-intelligence.md): after the summary, the extract
 * stage stores evidence-backed facts; the owner's verdicts win; the reaper backfills older documents.
 * Fake model: deterministic keyword extraction over the real passages (src/ai/fake-extract.ts).
 */
import type { INestApplication } from '@nestjs/common';
import { EXTRACTOR_VERSION } from '../src/intelligence/catalog.js';
import { assemble } from '../src/intelligence/extraction.js';
import { goldSet } from '../src/intelligence/eval/gold.js';
import { ReaperService } from '../src/jobs/processors/reaper.service.js';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';

describe('document intelligence (P0)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let redis: Redis;
  let pg: Client;
  let alice: SignedIn;
  let bob: SignedIn;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const gold = goldSet(1);
  const lease = gold.find((d) => d.id === 'lease-1')!;
  const insurance = gold.find((d) => d.id === 'insurance-1')!;

  const intel = (who: SignedIn, id: string) =>
    api()
      .get(`/v1/documents/${id}/intelligence`)
      .set(who.auth)
      .then((r) => r.body);
  const extracted = (who: SignedIn, id: string) =>
    until(
      () => intel(who, id),
      (b) => b.status === 'done',
      60_000,
    );

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-intel@example.com');
    bob = await signIn(app, mailer, 'bob-intel@example.com');
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    redis?.disconnect();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('extracts facts after the summary, each quoting the page text at its offsets', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Lease.pdf', lease.pages);
    const body = await extracted(alice, id);
    const byType = (t: string) => body.facts.find((f: { type: string }) => f.type === t);
    const end = lease.expected.find((e) => e.type === 'end')!.value;
    const rent = lease.expected.find((e) => e.type === 'rent')!.value;
    expect(byType('end')).toMatchObject({ kind: 'date_event', valueDate: end, label: 'Ends' });
    expect(byType('rent')).toMatchObject({ kind: 'amount', valueNum: rent, currency: 'GBP' });
    expect(byType('auto_renewal')?.quote).toMatch(/renew automatically/);
    // Every quote is the page text at its offsets (the viewer highlights exactly that).
    const pages = (await pg.query('select page_no, text from document_pages where document_id = $1', [id]))
      .rows as { page_no: number; text: string }[];
    for (const f of body.facts as { page: number; charStart: number; charEnd: number; quote: string }[]) {
      expect(pages.find((p) => p.page_no === f.page)!.text.slice(f.charStart, f.charEnd)).toBe(f.quote);
    }
    expect(body.entities.map((e: { name: string }) => e.name)).toEqual(
      expect.arrayContaining([lease.expected.find((e) => e.type === 'landlord')!.value]),
    );
    expect(body.docType).toBeTruthy();
  });

  it("owner's verdicts win: dismissed facts stay gone after re-extraction, edits are kept", async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Motor policy.pdf', insurance.pages);
    const body = await extracted(alice, id);
    const premium = body.facts.find((f: { type: string }) => f.type === 'premium');
    const expiry = body.facts.find((f: { type: string }) => f.type === 'expiry');
    await api().patch(`/v1/facts/${premium.id}`).set(alice.auth).send({ status: 'dismissed' }).expect(200);
    const edited = await api()
      .patch(`/v1/facts/${expiry.id}`)
      .set(alice.auth)
      .send({ valueDate: '2030-01-01' })
      .expect(200);
    expect(edited.body).toMatchObject({ status: 'edited', valueDate: '2030-01-01', needsReview: false });
    await api().patch(`/v1/facts/${expiry.id}`).set(alice.auth).send({ valueDate: 'tomorrow' }).expect(400);

    // Re-extract (as a new extractor version would): the owner's dismissal and edit survive.
    await pg.query("update documents set intel_status = 'pending' where id = $1", [id]);
    await worker
      .get((await import('../src/intelligence/intelligence.service.js')).IntelligenceService)
      .extract(alice.userId, id);
    const after = await intel(alice, id);
    expect(after.facts.some((f: { type: string }) => f.type === 'premium')).toBe(false);
    const expiries = after.facts.filter((f: { type: string }) => f.type === 'expiry');
    expect(expiries.map((f: { valueDate: string }) => f.valueDate)).toEqual(['2030-01-01']);
  });

  it('another user sees and changes nothing', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Private lease.pdf', lease.pages);
    const body = await extracted(alice, id);
    await api().get(`/v1/documents/${id}/intelligence`).set(bob.auth).expect(404);
    await api()
      .patch(`/v1/facts/${body.facts[0].id}`)
      .set(bob.auth)
      .send({ status: 'dismissed' })
      .expect(404);
    expect((await intel(alice, id)).facts).toHaveLength(body.facts.length);
  });

  it('the reaper backfills documents from before the feature, at the lowest priority', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Old lease.pdf', lease.pages);
    await extracted(alice, id);
    await pg.query('SET session_replication_role = replica');
    try {
      await pg.query('delete from document_facts where document_id = $1', [id]);
      await pg.query(
        "update documents set intel_status = 'pending', updated_at = now() - interval '20 minutes' where id = $1",
        [id],
      );
    } finally {
      await pg.query('SET session_replication_role = DEFAULT');
    }
    const report = await worker.get(ReaperService).sweep();
    expect(report.resumedExtractions).toBeGreaterThanOrEqual(1);
    const back = await extracted(alice, id);
    expect(back.facts.length).toBeGreaterThan(3);
  });

  it('sync carries the soonest upcoming date; date facts carry reminder lead times', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Next policy.pdf', insurance.pages);
    const body = await extracted(alice, id);
    const dates = body.facts.filter((f: { kind: string }) => f.kind === 'date_event');
    for (const f of dates) expect(Array.isArray(f.leadDays) && f.leadDays.length > 0).toBe(true);
    for (const f of body.facts.filter((f: { kind: string }) => f.kind !== 'date_event'))
      expect(f.leadDays).toBeNull();
    const expiry = dates.find((f: { type: string }) => f.type === 'expiry');
    // Push every other date into the past so the edited expiry is the next event.
    for (const f of dates.filter((f: { id: string }) => f.id !== expiry.id))
      await api().patch(`/v1/facts/${f.id}`).set(alice.auth).send({ valueDate: '2001-01-01' }).expect(200);
    await api().patch(`/v1/facts/${expiry.id}`).set(alice.auth).send({ valueDate: '2031-03-18' }).expect(200);
    const sync = await api().get('/v1/sync').set(alice.auth).expect(200);
    const doc = sync.body.documents.find((d: { id: string }) => d.id === id);
    expect(doc.nextEvent).toMatchObject({ type: 'expiry', date: '2031-03-18' });
    await api().patch(`/v1/facts/${expiry.id}`).set(alice.auth).send({ status: 'dismissed' }).expect(200);
    const again = await api().get('/v1/sync').set(alice.auth).expect(200);
    expect(again.body.documents.find((d: { id: string }) => d.id === id).nextEvent).toBeNull();
  });

  it('reminders: client-id upsert, done/snooze as updates, delete; private to the owner', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Passport.pdf', insurance.pages);
    const rid = '0192f3a0-2222-7000-8000-0000000000e1';
    const body = {
      documentId: id,
      title: 'Passport expires',
      dueDate: '2031-03-18',
      leadDays: 180,
      notifyAt: '2030-09-19T08:00:00.000Z',
    };
    const created = await api().put(`/v1/reminders/${rid}`).set(alice.auth).send(body).expect(200);
    expect(created.body).toMatchObject({ id: rid, status: 'active', leadDays: 180, snoozedUntil: null });
    // Same id again (an offline retry) replaces, never duplicates.
    await api().put(`/v1/reminders/${rid}`).set(alice.auth).send(body).expect(200);
    const snoozed = await api()
      .put(`/v1/reminders/${rid}`)
      .set(alice.auth)
      .send({ ...body, snoozedUntil: '2030-09-26T08:00:00.000Z' })
      .expect(200);
    expect(snoozed.body.snoozedUntil).toBe('2030-09-26T08:00:00.000Z');
    let list = await api().get('/v1/reminders').set(alice.auth).expect(200);
    expect(list.body.items.filter((r: { id: string }) => r.id === rid)).toHaveLength(1);

    // Bob can't see, take over, or delete it, nor point a reminder at Alice's document.
    expect((await api().get('/v1/reminders').set(bob.auth).expect(200)).body.items).toHaveLength(0);
    await api()
      .put(`/v1/reminders/${rid}`)
      .set(bob.auth)
      .send({ ...body, documentId: null })
      .expect(404);
    await api().delete(`/v1/reminders/${rid}`).set(bob.auth).expect(404);
    await api()
      .put('/v1/reminders/0192f3a0-2222-7000-8000-0000000000e2')
      .set(bob.auth)
      .send(body)
      .expect(404);

    await api()
      .put(`/v1/reminders/${rid}`)
      .set(alice.auth)
      .send({ ...body, leadDays: 999 })
      .expect(400);
    await api()
      .put(`/v1/reminders/${rid}`)
      .set(alice.auth)
      .send({ ...body, status: 'done' })
      .expect(200);
    list = await api().get('/v1/reminders').set(alice.auth).expect(200);
    expect(list.body.items.find((r: { id: string }) => r.id === rid).status).toBe('done');
    await api().delete(`/v1/reminders/${rid}`).set(alice.auth).expect(204);
    await api().delete(`/v1/reminders/${rid}`).set(alice.auth).expect(404);
  });

  it('details: addresses, review items phrased with their passage, obligations', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Flat lease.pdf', lease.pages);
    const body = await extracted(alice, id);
    const address = body.facts.find((f: { kind: string }) => f.kind === 'place');
    expect(address).toMatchObject({ type: 'address', label: 'Address', note: null });
    expect(address.valueText).toBe(lease.expected.find((e) => e.type === 'address')!.value);
    const renewal = body.facts.find((f: { type: string }) => f.type === 'auto_renewal');
    expect(renewal.note).toBe('Potentially important: this agreement contains an automatic renewal clause.');
    for (const f of body.facts as { kind: string; note: string | null }[]) {
      if (f.kind === 'review_item') expect(f.note).toMatch(/^Potentially important: /);
    }
  });

  it('dismissed items can be listed and restored', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Restore lease.pdf', lease.pages);
    const body = await extracted(alice, id);
    const rent = body.facts.find((f: { type: string }) => f.type === 'rent');
    await api().patch(`/v1/facts/${rent.id}`).set(alice.auth).send({ status: 'dismissed' }).expect(200);
    expect((await intel(alice, id)).facts.some((f: { id: string }) => f.id === rent.id)).toBe(false);
    const all = await api()
      .get(`/v1/documents/${id}/intelligence`)
      .query({ includeDismissed: 'true' })
      .set(alice.auth)
      .expect(200);
    expect(all.body.facts.find((f: { id: string }) => f.id === rent.id).status).toBe('dismissed');
    await api().patch(`/v1/facts/${rent.id}`).set(alice.auth).send({ status: 'suggested' }).expect(200);
    expect((await intel(alice, id)).facts.find((f: { id: string }) => f.id === rent.id).status).toBe(
      'suggested',
    );
    await api().patch(`/v1/facts/${rent.id}`).set(alice.auth).send({ status: 'nonsense' }).expect(400);
  });

  it('a newer extractor re-extracts older documents, keeping what the owner touched', async () => {
    const id = await seedReadDocument({ app, infra, redis }, alice, 'Upgrade lease.pdf', lease.pages);
    const first = await extracted(alice, id);
    const deposit = first.facts.find((f: { type: string }) => f.type === 'deposit');
    await api().patch(`/v1/facts/${deposit.id}`).set(alice.auth).send({ status: 'dismissed' }).expect(200);
    // As if extracted by version 1, before addresses existed.
    await pg.query('SET session_replication_role = replica');
    try {
      await pg.query("delete from document_facts where document_id = $1 and kind = 'place'", [id]);
      await pg.query('update document_briefs set extractor_version = 1 where document_id = $1', [id]);
    } finally {
      await pg.query('SET session_replication_role = DEFAULT');
    }
    const reaper = worker.get(ReaperService);
    expect((await reaper.sweep()).upgradedExtractions).toBeGreaterThanOrEqual(1);
    expect((await intel(alice, id)).status).toBe('pending');
    await pg.query('SET session_replication_role = replica');
    try {
      await pg.query("update documents set updated_at = now() - interval '20 minutes' where id = $1", [id]);
    } finally {
      await pg.query('SET session_replication_role = DEFAULT');
    }
    await reaper.sweep();
    const after = await extracted(alice, id);
    expect(after.facts.some((f: { kind: string }) => f.kind === 'place')).toBe(true);
    expect(after.facts.some((f: { type: string }) => f.type === 'deposit')).toBe(false);
    const v = await pg.query('select extractor_version from document_briefs where document_id = $1', [id]);
    expect(v.rows[0].extractor_version).toBe(EXTRACTOR_VERSION);
  });

  it('the fake extractor + assembly cover the gold set (CI smoke for the pipeline shape)', async () => {
    const { fakeExtract } = await import('../src/ai/fake-extract.js');
    let matched = 0;
    let expected = 0;
    for (const d of goldSet(1)) {
      const pages = d.pages.map((text, i) => ({ page: i + 1, text }));
      const raw = fakeExtract({ docType: d.docType, passages: pages });
      const { facts } = assemble({ docType: d.docType, items: raw.items as never, pages });
      for (const e of d.expected.filter((x) => x.kind === 'date_event')) {
        expected++;
        if (facts.some((f) => f.type === e.type && f.valueDate === e.value)) matched++;
      }
    }
    expect(matched / expected).toBeGreaterThan(0.6);
  });
});
