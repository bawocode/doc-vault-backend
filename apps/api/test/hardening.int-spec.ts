/**
 * Stage 11 hardening: a generated IDOR sweep over every route that takes an id (OWASP API1, SEC-4),
 * security headers (API8) and per-user rate limits (API4, SEC-5).
 */
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';
import { randomPdfLike } from './support/upload.js';

describe('hardening (Stage 11)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: Awaited<ReturnType<typeof createTestWorker>>;
  let pg: Client;
  let redis: Redis;
  let alice: SignedIn;
  let bob: SignedIn;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    worker = await createTestWorker(infra.env);
    alice = await signIn(app, mailer, 'alice-hard@example.com');
    bob = await signIn(app, mailer, 'bob-hard@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    redis = new Redis(infra.env.REDIS_URL, { maxRetriesPerRequest: null });
  }, 180_000);

  afterAll(async () => {
    redis?.disconnect();
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it("IDOR sweep: Bob, holding every one of Alice's ids, can read, change or delete nothing", async () => {
    // Alice's resources, one of each kind a route can address.
    const doc = await seedReadDocument({ app, infra, redis }, alice, 'Lease.pdf', [
      'Rent\r\nThe rent is £1,250 per month.',
    ]);
    await until(
      () =>
        api()
          .get(`/v1/documents/${doc}`)
          .set(alice.auth)
          .then((r) => r.body),
      (d) => d.status === 'ready',
      60_000,
    );
    const tagged = await api()
      .post(`/v1/documents/${doc}/tags`)
      .set(alice.auth)
      .send({ name: 'private-tag' });
    expect(tagged.status).toBeLessThan(300);
    const tagId = (tagged.body.tags as { id: string; name: string }[]).find(
      (t) => t.name === 'private-tag',
    )!.id;
    const cat = (
      await api()
        .post('/v1/categories')
        .set(alice.auth)
        .send({ name: 'Alice only', colorKey: 'teal', iconKey: 'folder' })
        .expect(201)
    ).body.id as string;
    const cat2 = (
      await api()
        .post('/v1/categories')
        .set(alice.auth)
        .send({ name: 'Alice two', colorKey: 'slate', iconKey: 'folder' })
        .expect(201)
    ).body.id as string;
    const conv = (
      await api()
        .post('/v1/conversations')
        .set(alice.auth)
        .send({ scope: { type: 'all', ids: [] } })
        .expect(201)
    ).body.id as string;
    await api()
      .post(`/v1/conversations/${conv}/messages`)
      .set(alice.auth)
      .send({ question: 'What is the rent?', clientMessageId: randomUUID() })
      .buffer(true)
      .parse((r, cb) => {
        r.on('data', () => undefined);
        r.on('end', () => cb(null, ''));
      });
    const msg = (
      await pg.query("select id from messages where conversation_id = $1 and role = 'assistant'", [conv])
    ).rows[0].id as string;
    const share = (
      await api().post(`/v1/documents/${doc}/share`).set(alice.auth).send({ expiresInDays: 7 }).expect(201)
    ).body.id as string;
    const exp = (await api().post('/v1/exports').set(alice.auth).expect(202)).body.id as string;
    const research = (
      await api().post('/v1/research').set(alice.auth).send({ question: 'What is the rent?' }).expect(202)
    ).body.id as string;
    await until(
      () =>
        api()
          .get(`/v1/research/${research}`)
          .set(alice.auth)
          .then((r) => r.body),
      (r) => r.status === 'complete',
      60_000,
    );
    const note = (await api().post(`/v1/research/${research}/note`).set(alice.auth).send({}).expect(201)).body
      .id as string;
    const upload = (
      await api()
        .post('/v1/uploads')
        .set(alice.auth)
        .send({
          documentId: randomUUID(),
          filename: 'half.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 9_000_000,
          sha256: randomPdfLike(10).toString('hex').padEnd(64, '0').slice(0, 64),
        })
    ).body.uploadId as string | undefined;

    const ids: Record<string, string> = {
      documents: doc,
      categories: cat,
      conversations: conv,
      messages: msg,
      'share-links': share,
      exports: exp,
      research,
      'research-notes': note,
      uploads: upload ?? randomUUID(),
      passkeys: randomUUID(),
    };
    const bodies: Record<string, unknown> = {
      'PATCH /v1/documents/{id}': { title: 'Pwned' },
      'PATCH /v1/categories/{id}': { name: 'Pwned' },
      'POST /v1/categories/{id}/merge': { targetId: cat2 },
      'PUT /v1/documents/{id}/categories': { categoryIds: [] },
      'POST /v1/documents/{id}/tags': { name: 'pwned' },
      'POST /v1/documents/{id}/share': { expiresInDays: 7 },
      'POST /v1/messages/{id}/feedback': { rating: 'down' },
      'POST /v1/conversations/{id}/messages': { question: 'Leak it', clientMessageId: randomUUID() },
    };
    const spec = SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth().build());
    const results: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      if (!path.includes('{') || path.startsWith('/s/') || path.startsWith('/v1/devices/')) continue; // devices are per user by design (notify spec)
      const kind = path.split('/')[2] === 'auth' ? 'passkeys' : path.split('/')[2]!;
      const url = path.replace('{id}', ids[kind] ?? randomUUID()).replace('{tagId}', tagId);
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        if (!item[method]) continue;
        const res = await api()
          [method](url)
          .set(bob.auth)
          .send((bodies[`${method.toUpperCase()} ${path}`] ?? {}) as object);
        const ok =
          method === 'get' || method === 'delete' ? res.status === 404 : [400, 404, 409].includes(res.status);
        results.push(`${ok ? 'ok ' : 'BAD'} ${method.toUpperCase()} ${path} → ${res.status}`);
      }
    }
    expect(results.filter((r) => r.startsWith('BAD'))).toEqual([]);
    expect(results.length).toBeGreaterThan(30);

    // And nothing of Alice's changed.
    const d = (await api().get(`/v1/documents/${doc}`).set(alice.auth).expect(200)).body;
    expect(d.title).not.toBe('Pwned');
    expect(d.tags.map((t: { name: string }) => t.name)).toContain('private-tag');
    expect(d.tags.map((t: { name: string }) => t.name)).not.toContain('pwned');
    const cats = (await api().get('/v1/categories').set(alice.auth).expect(200)).body.items.map(
      (c: { name: string }) => c.name,
    );
    expect(cats).toEqual(expect.arrayContaining(['Alice only', 'Alice two']));
    await api().get(`/v1/conversations/${conv}`).set(alice.auth).expect(200);
    expect(
      (await api().get('/v1/share-links').set(alice.auth).expect(200)).body.items.map(
        (l: { id: string }) => l.id,
      ),
    ).toContain(share);
    expect((await api().get(`/v1/research/${research}`).set(alice.auth).expect(200)).body.status).toBe(
      'complete',
    );
    expect(
      (await api().get('/v1/research-notes').set(alice.auth).expect(200)).body.items.map(
        (n: { id: string }) => n.id,
      ),
    ).toContain(note);
    const fb = await pg.query('select count(*)::int as n from feedback where message_id = $1', [msg]);
    expect(fb.rows[0].n).toBe(0);
  });

  it('security headers on every response (OWASP API8)', async () => {
    for (const r of [
      await api().get('/health/live'),
      await api().get('/v1/me').set(alice.auth),
      await api().get('/v1/me'),
    ]) {
      expect(r.headers).toMatchObject({
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
      });
      expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(r.headers['strict-transport-security']).toMatch(/max-age=\d+/);
      expect(r.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('per-user rate limits: one account is stopped, others are not (SEC-5)', async () => {
    const put = (who: SignedIn) =>
      api().put(`/v1/devices/${who.deviceId}`).set(who.auth).send({ platform: 'android' });
    // Fixed 60 s window: send the 60 in concurrent batches so a slow, loaded run can't straddle it.
    const statuses: number[] = [];
    for (let b = 0; b < 6; b++)
      statuses.push(
        ...(await Promise.all(Array.from({ length: 10 }, () => put(alice)))).map((r) => r.status),
      );
    expect(statuses.filter((s) => s !== 204)).toEqual([]);
    const limited = await put(alice);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: 'RATE_LIMITED' });
    expect(limited.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    await put(bob).expect(204); // another user is unaffected
  });
});
