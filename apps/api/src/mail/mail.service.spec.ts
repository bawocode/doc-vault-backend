import { ResendMailer } from './mail.service.js';
import type { Env } from '../config/env.js';

describe('ResendMailer (OQ-5 adapter)', () => {
  const env = {
    RESEND_BASE_URL: 'https://mail.test/',
    RESEND_API_KEY: 're_test',
    MAIL_FROM: 'DocVault <a@b.c>',
  } as Env;
  const mail = { to: 'bawo@example.com', subject: '123456 is your code', text: 't', html: '<p>h</p>' };

  it('posts one message with the key as a bearer token', async () => {
    const calls: [string, RequestInit][] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response('{"id":"x"}', { status: 200 });
    }) as unknown as typeof fetch;
    await new ResendMailer(env, fake).send(mail);
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe('https://mail.test/emails');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer re_test');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'DocVault <a@b.c>',
      to: ['bawo@example.com'],
      subject: mail.subject,
      text: 't',
      html: '<p>h</p>',
    });
  });

  it('fails with the status only (no body, which may echo the address)', async () => {
    const fake = (async () =>
      new Response('{"message":"bawo@example.com is invalid"}', { status: 422 })) as unknown as typeof fetch;
    await expect(new ResendMailer(env, fake).send(mail)).rejects.toThrow(/^mail provider returned 422$/);
  });
});
