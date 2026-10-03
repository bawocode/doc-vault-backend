/**
 * api-contract.md §3: real responses satisfy packages/contracts/openapi.json — including "no
 * undeclared fields" — so the committed spec (and the Kotlin DTOs tested against the same spec's
 * fixtures) can't silently drift from what the server sends.
 */
import type { INestApplication } from '@nestjs/common';
import { assertMatchesSchema } from '@docvault/contracts/openapi-validator';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { CapturingMailer, createTestApp } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';

describe('responses match the OpenAPI contract', () => {
  let infra: TestInfra;
  let app: INestApplication;
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
  });
  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  it('auth, account and category responses', async () => {
    const email = 'contract@example.com';
    await http().post('/v1/auth/email/start').send({ email }).expect(202);
    const verify = await http()
      .post('/v1/auth/email/verify')
      .send({ email, code: mailer.lastCodeFor(email), device: { id: randomUUID(), platform: 'ios' } })
      .expect(200);
    assertMatchesSchema('SessionDto', verify.body);
    const auth = { Authorization: `Bearer ${verify.body.accessToken}` };

    assertMatchesSchema(
      'SessionDto',
      (await http().post('/v1/auth/refresh').send({ refreshToken: verify.body.refreshToken }).expect(200))
        .body,
    );
    assertMatchesSchema('MeDto', (await http().get('/v1/me').set(auth).expect(200)).body);
    assertMatchesSchema(
      'MeDto',
      (await http().patch('/v1/me').set(auth).send({ displayName: 'Bawo' }).expect(200)).body,
    );
    assertMatchesSchema('CategoryListDto', (await http().get('/v1/categories').set(auth).expect(200)).body);
    const created = await http()
      .post('/v1/categories')
      .set(auth)
      .send({ name: 'Receipts', colorKey: 'teal', iconKey: 'receipt' })
      .expect(201);
    assertMatchesSchema('CategoryDto', created.body);
    assertMatchesSchema(
      'CategoryDto',
      (await http().patch(`/v1/categories/${created.body.id}`).set(auth).send({ name: 'Bills' }).expect(200))
        .body,
    );
  });

  it('every error uses the envelope', async () => {
    const responses = await Promise.all([
      http().get('/v1/me'),
      http().post('/v1/auth/email/verify').send({ email: 'x' }),
      http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: 'x'.repeat(43) }),
      http().get('/nope'),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 400, 401, 404]);
    for (const r of responses) assertMatchesSchema('#error', r.body);
  });
});
