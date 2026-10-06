/**
 * Stage 9 notifications (OQ-15): device registration, one batched "documents ready" push per window,
 * the user's switches, dead tokens forgotten, sign-out stops pushes, and the export-ready push.
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { LogPushSender, type PushMessage, type PushResult } from '../src/notify/push.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { seedReadDocument, until } from './support/seed.js';

/** Records sends; tokens starting with "dead" are rejected like FCM's UNREGISTERED. */
class TestPush extends LogPushSender {
  override async send(token: string, platform: 'android' | 'ios', message: PushMessage): Promise<PushResult> {
    if (token.startsWith('dead')) return 'invalid_token';
    return super.send(token, platform, message);
  }
}

describe('notifications (Stage 9, OQ-15)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let pg: Client;
  let redis: Redis;
  const mailer = new CapturingMailer();
  const push = new TestPush();
  const api = () => request(app.getHttpServer());
  const ctx = () => ({ app, infra, redis });
  const BATCH_MS = 3000;

  const registerDevice = (who: SignedIn, pushToken: string | null, installId: string = randomUUID()) =>
    api()
      .put(`/v1/devices/${installId}`)
      .set(who.auth)
      .send({ platform: 'android', pushToken, appVersion: '0.9.0' })
      .expect(204)
      .then(() => installId);
  const sentTo = (token: string) => push.sent.filter((s) => s.token === token);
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
    const env = { ...infra.env, NOTIFY_BATCH_MS: BATCH_MS };
    app = await createTestApp(env, mailer);
    worker = await createTestWorker(env, new CapturingMailer(), push);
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

  it('documents that become ready within one window arrive as one notification', async () => {
    const alice = await signIn(app, mailer, 'alice-notify@example.com');
    await registerDevice(alice, 'tok-alice');
    const a = await seedReadDocument(ctx(), alice, 'Lease Agreement.pdf', [
      'Rent\r\nThe rent is £1,250 per month.',
    ]);
    const b = await seedReadDocument(ctx(), alice, 'Home Insurance.pdf', [
      'Excess\r\nAn excess of £250 applies.',
    ]);
    await ready(alice, a);
    await ready(alice, b);
    const sends = await until(
      () => Promise.resolve(sentTo('tok-alice')),
      (s) => s.length > 0,
      BATCH_MS + 20_000,
    );
    // Wait out a second window: nothing more should arrive for documents already covered.
    await new Promise((r) => setTimeout(r, BATCH_MS + 1500));
    expect(sentTo('tok-alice')).toHaveLength(1);
    expect(sends[0]!.message.title).toBe('2 documents are ready');
    expect(sends[0]!.message.data).toEqual({ kind: 'documents_ready' });
    const { rows } = await pg.query(
      'select count(*)::int as n from documents where user_id = $1 and ready_notified_at is null',
      [alice.userId],
    );
    expect(rows[0].n).toBe(0);
  });

  it('respects "Document ready" off and "titles in notifications" off', async () => {
    const bob = await signIn(app, mailer, 'bob-notify@example.com');
    await registerDevice(bob, 'tok-bob');
    await api()
      .patch('/v1/me')
      .set(bob.auth)
      .send({ settings: { notifications: { showTitles: false } } })
      .expect(200);
    const one = await seedReadDocument(ctx(), bob, 'Medical letter.pdf', ['Letter\r\nResults are normal.']);
    await ready(bob, one);
    const [send] = await until(
      () => Promise.resolve(sentTo('tok-bob')),
      (s) => s.length > 0,
      BATCH_MS + 20_000,
    );
    expect(send!.message).toMatchObject({ title: '1 document is ready', body: 'Open DocVault to see them.' });
    expect(JSON.stringify(send!.message)).not.toContain('Medical');

    await api()
      .patch('/v1/me')
      .set(bob.auth)
      .send({ settings: { notifications: { documentReady: false } } })
      .expect(200);
    const two = await seedReadDocument(ctx(), bob, 'Payslip.pdf', ['Pay\r\nNet pay £2,000.']);
    await ready(bob, two);
    await until(
      () =>
        pg
          .query('select ready_notified_at from documents where id = $1', [two])
          .then((r) => r.rows[0]?.ready_notified_at),
      (v) => Boolean(v),
      BATCH_MS + 20_000,
    );
    expect(sentTo('tok-bob')).toHaveLength(1); // marked as covered, but nothing sent
  });

  it('forgets a token the push service rejects, and sign-out stops pushes to that phone', async () => {
    const carol = await signIn(app, mailer, 'carol-notify@example.com');
    const dead = await registerDevice(carol, 'dead-token');
    await seedReadDocument(ctx(), carol, 'Gym.pdf', ['Gym\r\nThe gym costs £35.']).then((id) =>
      ready(carol, id),
    );
    await until(
      () =>
        pg
          .query('select push_token from devices where user_id = $1 and install_id = $2', [
            carol.userId,
            dead,
          ])
          .then((r) => r.rows[0]),
      (row) => row && row.push_token === null,
      BATCH_MS + 20_000,
    );

    // The device used at sign-in is the session's device: logging out clears its token.
    const installId = carol.deviceId;
    await registerDevice(carol, 'tok-carol', installId);
    await api()
      .post('/v1/auth/logout')
      .set(carol.auth)
      .send({ refreshToken: carol.refreshToken })
      .expect(204);
    const { rows } = await pg.query('select push_token from devices where user_id = $1 and install_id = $2', [
      carol.userId,
      installId,
    ]);
    expect(rows[0].push_token).toBeNull();
  });

  it('a finished export is notified at once, without the batching window', async () => {
    const dana = await signIn(app, mailer, 'dana-notify@example.com');
    await registerDevice(dana, 'tok-dana');
    await api().post('/v1/exports').set(dana.auth).expect(202);
    const sends = await until(
      () => Promise.resolve(sentTo('tok-dana')),
      (s) => s.some((x) => x.message.data.kind === 'export_ready'),
      30_000,
    );
    const e = sends.find((x) => x.message.data.kind === 'export_ready')!;
    expect(e.message.title).toBe('Your export is ready');
    expect(e.message.data.exportId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('device ids are per user: another user cannot touch my device row (X-1)', async () => {
    const erin = await signIn(app, mailer, 'erin-notify@example.com');
    const frank = await signIn(app, mailer, 'frank-notify@example.com');
    const id = await registerDevice(erin, 'tok-erin');
    await registerDevice(frank, 'tok-frank', id); // same install id, different user: a separate row
    const { rows } = await pg.query(
      'select user_id, push_token from devices where install_id = $1 order by push_token',
      [id],
    );
    expect(rows).toEqual([
      { user_id: erin.userId, push_token: 'tok-erin' },
      { user_id: frank.userId, push_token: 'tok-frank' },
    ]);
    await api().put(`/v1/devices/not-a-uuid`).set(erin.auth).send({ platform: 'android' }).expect(400);
  });
});
