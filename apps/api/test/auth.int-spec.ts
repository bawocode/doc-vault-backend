import { Client } from 'pg';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { CapturingMailer, createTestApp, signIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';

const device = () => ({ id: randomUUID(), platform: 'ios' as const, appVersion: '0.0.1' });

describe('auth: email code, sessions, refresh rotation (ADR-0006)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let redis: Redis;
  let pg: Client;
  /** Moves the user's last rotation outside the retry grace (as if the replay came minutes later). */
  const ageRotation = (userId: string) =>
    pg.query(
      "update refresh_tokens set last_used_at = now() - interval '5 minutes' where user_id = $1 and replaced_by is not null",
      [userId],
    );
  const mailer = new CapturingMailer();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    redis = new Redis(infra.env.REDIS_URL);
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
  });
  beforeEach(async () => {
    await redis.flushall(); // isolate rate-limit windows and codes between tests
    mailer.sent.length = 0;
  });
  afterAll(async () => {
    redis?.disconnect();
    await app?.close();
    await pg?.end();
    await infra?.stop();
  });

  it('start returns the same 202 for new and existing accounts (no enumeration)', async () => {
    await signIn(app, mailer, 'existing@example.com');
    mailer.sent.length = 0;
    const a = await http().post('/v1/auth/email/start').send({ email: 'existing@example.com' });
    const b = await http().post('/v1/auth/email/start').send({ email: 'nobody-yet@example.com' });
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(a.body).toEqual(b.body);
    expect(mailer.sent.map((m) => m.to)).toEqual(['existing@example.com', 'nobody-yet@example.com']);
  });

  it('first verify creates the account with 4 sample categories; the next is a sign-in', async () => {
    const first = await signIn(app, mailer, 'New.User@Example.com');
    const me = await http().get('/v1/me').set(first.auth).expect(200);
    expect(me.body).toMatchObject({ email: 'new.user@example.com', plan: 'free', signInMethods: ['email'] });
    const cats = await http().get('/v1/categories').set(first.auth).expect(200);
    expect(cats.body.items.map((c: { name: string }) => c.name)).toEqual([
      'Work',
      'Finance',
      'Personal',
      'Manuals',
    ]);

    await http().post('/v1/auth/email/start').send({ email: 'new.user@example.com' }).expect(202);
    const again = await http()
      .post('/v1/auth/email/verify')
      .send({
        email: 'new.user@example.com',
        code: mailer.lastCodeFor('new.user@example.com'),
        device: device(),
      })
      .expect(200);
    expect(again.body.isNewUser).toBe(false);
    expect(again.body.user.id).toBe(first.userId);
  });

  it('a wrong code reports attempts left; the 5th wrong try burns the code; a used code is gone', async () => {
    const email = 'guesser@example.com';
    await http().post('/v1/auth/email/start').send({ email }).expect(202);
    const right = mailer.lastCodeFor(email);
    const wrong = right === '000000' ? '111111' : '000000';
    for (let left = 4; left >= 0; left--) {
      const r = await http().post('/v1/auth/email/verify').send({ email, code: wrong, device: device() });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'CODE_INVALID', details: { attemptsRemaining: left } });
    }
    const after = await http().post('/v1/auth/email/verify').send({ email, code: right, device: device() });
    expect(after.status).toBe(410);
    expect(after.body.error.code).toBe('CODE_EXPIRED');

    await http().post('/v1/auth/email/start').send({ email }).expect(202);
    const fresh = mailer.lastCodeFor(email);
    await http().post('/v1/auth/email/verify').send({ email, code: fresh, device: device() }).expect(200);
    const replay = await http().post('/v1/auth/email/verify').send({ email, code: fresh, device: device() });
    expect(replay.status).toBe(410); // single use
  });

  it('codes expire (TTL enforced in Redis)', async () => {
    const email = 'slow@example.com';
    await http().post('/v1/auth/email/start').send({ email }).expect(202);
    const keys = await redis.keys('dv:otp:*');
    expect(keys).toHaveLength(1);
    const ttl = await redis.ttl(keys[0]!);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
    await redis.del(keys[0]!); // simulate expiry
    const r = await http()
      .post('/v1/auth/email/verify')
      .send({ email, code: mailer.lastCodeFor(email), device: device() });
    expect(r.status).toBe(410);
  });

  it('rate-limits code requests per email (3 per 15 min)', async () => {
    const email = 'spammy@example.com';
    for (let i = 0; i < 3; i++) await http().post('/v1/auth/email/start').send({ email }).expect(202);
    const r = await http().post('/v1/auth/email/start').send({ email });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
    expect(r.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(mailer.sent).toHaveLength(3);
  });

  it('refresh rotates: the new pair works, the old refresh token is single-use', async () => {
    const s = await signIn(app, mailer, 'rotate@example.com');
    const r1 = await http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    expect(r1.body.refreshToken).not.toBe(s.refreshToken);
    expect(r1.body.user).toEqual({ id: s.userId, email: 'rotate@example.com' });
    await http()
      .get('/v1/me')
      .set({ Authorization: `Bearer ${r1.body.accessToken}` })
      .expect(200);
    const r2 = await http().post('/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken }).expect(200);
    expect(r2.body.refreshToken).not.toBe(r1.body.refreshToken);
  });

  it('reusing a rotated refresh token after the grace window revokes the whole family (theft detection)', async () => {
    const s = await signIn(app, mailer, 'stolen@example.com');
    const legit = await http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    await ageRotation(s.userId); // the replay comes after the 30 s retry grace
    const replay = await http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_REUSED');
    // The legitimate client's newest token is dead too: everyone in the family must sign in again.
    const after = await http().post('/v1/auth/refresh').send({ refreshToken: legit.body.refreshToken });
    expect(after.status).toBe(401);
  });

  it('a retried refresh within the grace (lost response) gets a new pair in the same session', async () => {
    // Found on the emulator over a tunnel: the client resent the refresh after its response was
    // lost; strict reuse detection signed the user out.
    const s = await signIn(app, mailer, 'retry@example.com');
    const first = await http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    const retry = await http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    expect(retry.body.refreshToken).not.toBe(first.body.refreshToken);
    // Both successors work (the client may have received either), and the session continues.
    await http().post('/v1/auth/refresh').send({ refreshToken: retry.body.refreshToken }).expect(200);
    await http().post('/v1/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(200);
    const { rows } = await pg.query(
      "select count(*)::int as n from audit_events where user_id = $1 and action = 'auth.refresh_reuse'",
      [s.userId],
    );
    expect(rows[0].n).toBe(0);
  });

  it('two concurrent refreshes with the same token both succeed in one session', async () => {
    const s = await signIn(app, mailer, 'racy@example.com');
    const results = await Promise.all(
      [1, 2].map(() => http().post('/v1/auth/refresh').send({ refreshToken: s.refreshToken })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const { rows } = await pg.query(
      'select count(distinct family_id)::int as n from refresh_tokens where user_id = $1',
      [s.userId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('logout revokes the session family; other sessions stay signed in', async () => {
    const phone = await signIn(app, mailer, 'twodevices@example.com');
    const tablet = await signIn(app, mailer, 'twodevices@example.com');
    await http()
      .post('/v1/auth/logout')
      .set(phone.auth)
      .send({ refreshToken: phone.refreshToken })
      .expect(204);
    expect((await http().post('/v1/auth/refresh').send({ refreshToken: phone.refreshToken })).status).toBe(
      401,
    );
    await http().post('/v1/auth/refresh').send({ refreshToken: tablet.refreshToken }).expect(200);
  });

  it('protected routes reject missing, malformed and forged tokens', async () => {
    expect((await http().get('/v1/me')).body.error.code).toBe('UNAUTHENTICATED');
    expect((await http().get('/v1/me').set({ Authorization: 'Bearer not-a-jwt' })).status).toBe(401);
    const s = await signIn(app, mailer, 'forger@example.com');
    const [h, p] = s.accessToken.split('.');
    const forged = `${h}.${p}.${'A'.repeat(86)}`;
    expect(
      (
        await http()
          .get('/v1/me')
          .set({ Authorization: `Bearer ${forged}` })
      ).status,
    ).toBe(401);
  });

  it('validation errors list fields without echoing submitted values', async () => {
    const r = await http()
      .post('/v1/auth/email/verify')
      .send({ email: 'not-an-email', code: '12ab', device: { id: 'x', platform: 'windows' }, extra: 'nope' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
    const paths = r.body.error.details.fields.map((f: { path: string }) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['email', 'code', 'device.id', 'device.platform', 'extra']));
    expect(JSON.stringify(r.body)).not.toContain('12ab');
  });
});
