import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { createTestApp } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';

interface MailpitList {
  messages: { ID: string; Subject: string; To: { Address: string }[] }[];
}

/** Stage 1 AC 2: a real SMTP round trip — the code arrives in Mailpit and signs the user in. */
describe('sign-in code delivery over SMTP (Mailpit)', () => {
  let infra: TestInfra;
  let mailpit: StartedTestContainer;
  let app: INestApplication;
  let api: string;

  beforeAll(async () => {
    [infra, mailpit] = await Promise.all([
      startInfra({ migrate: true }),
      new GenericContainer('axllent/mailpit:v1.31')
        .withExposedPorts(1025, 8025)
        .withWaitStrategy(Wait.forHttp('/readyz', 8025))
        .start(),
    ]);
    api = `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`;
    app = await createTestApp(
      { ...infra.env, SMTP_URL: `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}` },
      null, // real SmtpMailer
    );
  });
  afterAll(async () => {
    await app?.close();
    await Promise.allSettled([infra?.stop(), mailpit?.stop()]);
  });

  it('delivers a 6-digit code that signs the user in', async () => {
    const email = 'mailpit-user@example.com';
    await request(app.getHttpServer()).post('/v1/auth/email/start').send({ email }).expect(202);

    const list = (await (await fetch(`${api}/api/v1/messages`)).json()) as MailpitList;
    const msg = list.messages.find((m) => m.To.some((t) => t.Address === email));
    expect(msg).toBeDefined();
    const code = msg!.Subject.match(/^(\d{6}) is your DocVault sign-in code$/)?.[1];
    expect(code).toMatch(/^\d{6}$/);

    const body = (await (await fetch(`${api}/api/v1/message/${msg!.ID}`)).json()) as { Text: string };
    expect(body.Text).toContain(`Your DocVault sign-in code is ${code}.`);
    expect(body.Text).toContain('expires in 10 minutes');

    const res = await request(app.getHttpServer())
      .post('/v1/auth/email/verify')
      .send({ email, code, device: { id: randomUUID(), platform: 'android' } })
      .expect(200);
    expect(res.body).toMatchObject({ isNewUser: true, user: { email } });
  });
});
