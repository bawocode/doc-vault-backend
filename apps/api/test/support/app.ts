import { PUSH_SENDER, type PushSender } from '../../src/notify/push.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/common/configure-app.js';
import type { Env } from '../../src/config/env.js';
import { MAILER, type Mailer, type OutgoingMail } from '../../src/mail/mail.service.js';
import { applyEnv } from './containers.js';

/** Captures outgoing mail instead of sending it, so tests can read sign-in codes. */
export class CapturingMailer implements Mailer {
  readonly sent: OutgoingMail[] = [];
  async send(mail: OutgoingMail): Promise<void> {
    this.sent.push(mail);
  }
  lastCodeFor(email: string): string {
    const mail = [...this.sent].reverse().find((m) => m.to === email.toLowerCase());
    const code = mail?.subject.match(/^(\d{6}) /)?.[1];
    if (!code) throw new Error(`no sign-in code sent to ${email}`);
    return code;
  }
}

/** `mailer: null` keeps the real SMTP mailer (used by the Mailpit delivery test). */
export async function createTestApp(
  env: Env,
  mailer: Mailer | null = new CapturingMailer(),
): Promise<INestApplication> {
  applyEnv(env);
  const builder = Test.createTestingModule({ imports: [AppModule] });
  const mod = await (mailer ? builder.overrideProvider(MAILER).useValue(mailer) : builder).compile();
  // TEST_LOGS=1 shows server-side logs (e.g. the cause behind a 500) when debugging a test.
  const app = mod.createNestApplication({ logger: process.env.TEST_LOGS ? ['error', 'warn'] : false });
  configureApp(app, env);
  await app.init();
  // Listen once and keep the port. Unlistened, supertest binds a fresh ephemeral port per request,
  // and under a full parallel run a Docker-published port can take it in between: requests then
  // reach Redis or S3 (ECONNRESET, "Expected HTTP/", stray 404s). Found in Stage 11.
  await app.listen(0, '127.0.0.1');
  // A listening server's close() waits for open sockets (streams, paused upstreams): drop them first.
  const server = app.getHttpServer() as import('node:http').Server;
  const close = app.close.bind(app);
  app.close = async () => {
    server.closeAllConnections();
    await close();
  };
  return app;
}

export interface SignedIn {
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  /** The install id sent at sign-in (the session's device). */
  deviceId: string;
  auth: { Authorization: string };
}

/** Full email-code sign-in through the public API, as the app does it. */
export async function signIn(
  app: INestApplication,
  mailer: CapturingMailer,
  email: string,
): Promise<SignedIn> {
  const http = request(app.getHttpServer());
  await http.post('/v1/auth/email/start').send({ email }).expect(202);
  const deviceId = randomUUID();
  const res = await request(app.getHttpServer())
    .post('/v1/auth/email/verify')
    .send({ email, code: mailer.lastCodeFor(email), device: { id: deviceId, platform: 'android' } });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    userId: res.body.user.id,
    email,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    deviceId,
    auth: { Authorization: `Bearer ${res.body.accessToken}` },
  };
}

/** A ROLE=worker application context (Node queue consumers + reaper), as deployed. */
export async function createTestWorker(
  env: Env,
  mailer: Mailer | null = new CapturingMailer(),
  push?: PushSender,
): Promise<import('@nestjs/common').INestApplicationContext> {
  applyEnv({ ...env, ROLE: 'worker' });
  const { WorkerModule } = await import('../../src/worker.module.js');
  let builder = Test.createTestingModule({ imports: [WorkerModule] });
  if (mailer) builder = builder.overrideProvider(MAILER).useValue(mailer);
  if (push) builder = builder.overrideProvider(PUSH_SENDER).useValue(push);
  const ctx = await builder.compile();
  const app = ctx.createNestApplication({ logger: process.env.TEST_LOGS ? ['error', 'warn'] : false });
  await app.init();
  applyEnv(env); // restore ROLE=api for anything created afterwards
  return app;
}
