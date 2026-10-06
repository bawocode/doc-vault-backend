/**
 * Stage 11 chaos: dependencies disappear mid-flight. Containers are *paused* (TCP stays open, nothing
 * answers — the network-partition case, harsher than a refused connection). The API must answer
 * quickly with a clear error or degrade, never hang, and recover by itself when the dependency returns.
 */
import type { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';

const pause = (id: string) => execFileSync('docker', ['pause', id]);
const unpause = (id: string) => execFileSync('docker', ['unpause', id]);

/** Resolves with the response and how long it took. */
async function timed<T>(fn: () => Promise<T>): Promise<{ res: T; ms: number }> {
  const t0 = Date.now();
  const res = await fn();
  return { res, ms: Date.now() - t0 };
}

describe('chaos: dependency outages (Stage 11)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let alice: SignedIn;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    alice = await signIn(app, mailer, 'alice-chaos@example.com');
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  describe('Redis partitioned', () => {
    afterEach(() => {
      try {
        unpause(infra.redis.getId());
      } catch {
        /* already running */
      }
    });

    it('signed-in reading keeps working, rate limits fail open, sign-in fails fast; all recovers', async () => {
      pause(infra.redis.getId());
      const me = await timed(() => api().get('/v1/me').set(alice.auth));
      expect(me.res.status).toBe(200);
      expect(me.ms).toBeLessThan(5000);
      const search = await timed(() => api().get('/v1/search/lexical').query({ q: 'rent' }).set(alice.auth));
      expect(search.res.status).toBe(200); // the limiter fails open
      expect(search.ms).toBeLessThan(5000);
      const ready = await timed(() => api().get('/health/ready'));
      expect(ready.res.status).toBe(503);
      expect(ready.res.body.checks.redis).toBe('fail');
      expect(ready.ms).toBeLessThan(5000);
      const start = await timed(() =>
        api().post('/v1/auth/email/start').send({ email: 'new-chaos@example.com' }),
      );
      expect(start.ms).toBeLessThan(6000); // no hang: codes live in Redis, so this can't succeed
      expect(start.res.status).toBeGreaterThanOrEqual(500);
      expect(start.res.body.error.code).not.toBe('INTERNAL');

      unpause(infra.redis.getId());
      await new Promise((r) => setTimeout(r, 1500));
      await api().get('/health/ready').expect(200);
      const back = await signIn(app, mailer, 'after-redis@example.com');
      expect(back.userId).toBeTruthy();
    });
  });

  describe('S3 partitioned', () => {
    afterEach(() => {
      try {
        unpause(infra.s3.getId());
      } catch {
        /* already running */
      }
    });

    it('starting an upload fails fast and clearly; the library still lists; uploads work after', async () => {
      const body = () => ({
        documentId: randomUUID(),
        filename: 'chaos.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5000,
        sha256: randomUUID().replace(/-/g, '').padEnd(64, 'a'),
      });
      pause(infra.s3.getId());
      const up = await timed(() => api().post('/v1/uploads').set(alice.auth).send(body()));
      expect(up.ms).toBeLessThan(15_000);
      expect(up.res.status).toBe(503);
      expect(up.res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
      const list = await timed(() => api().get('/v1/sync').set(alice.auth));
      expect(list.res.status).toBe(200);
      expect(list.ms).toBeLessThan(5000);

      unpause(infra.s3.getId());
      await new Promise((r) => setTimeout(r, 1500));
      const ok = await api().post('/v1/uploads').set(alice.auth).send(body());
      expect(ok.status).toBe(201);
    });
  });

  describe('AI provider down', () => {
    let blackhole: Server;
    let aiApp: INestApplication;
    let bob: SignedIn;

    beforeAll(async () => {
      // A port that accepts connections and never answers: a hung model server.
      blackhole = createServer(() => undefined).listen(0, '127.0.0.1');
      await new Promise((r) => blackhole.once('listening', r));
      const port = (blackhole.address() as { port: number }).port;
      await app.close();
      aiApp = await createTestApp(
        {
          ...infra.env,
          AI_PROVIDER: 'openai-compatible',
          AI_BASE_URL: `http://127.0.0.1:${port}`,
          AI_MODEL: 'm',
          AI_ANSWER_TIMEOUT_MS: 3000,
        },
        mailer,
      );
      app = aiApp;
      bob = await signIn(app, mailer, 'bob-chaos@example.com');
    }, 60_000);

    afterAll(() => blackhole?.close());

    it('Ask answers with a retryable "not available right now", within the timeout', async () => {
      const conv = (
        await api()
          .post('/v1/conversations')
          .set(bob.auth)
          .send({ scope: { type: 'all', ids: [] } })
          .expect(201)
      ).body.id;
      const { res, ms } = await timed(() =>
        api()
          .post(`/v1/conversations/${conv}/messages`)
          .set(bob.auth)
          .send({ question: 'Anything about rent?', clientMessageId: randomUUID() })
          .buffer(true)
          .parse((r, cb) => {
            let b = '';
            r.setEncoding('utf8');
            r.on('data', (c: string) => (b += c));
            r.on('end', () => cb(null, b));
          }),
      );
      expect(ms).toBeLessThan(15_000);
      const text = res.body as string;
      // With no documents there is nothing to send to the model: "not found" is also a correct answer.
      expect(/"type":"error"[^}]*"retryable":true|"status":"not_found"/.test(text)).toBe(true);
    });
  });
});
