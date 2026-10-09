import { generateKeyPairSync } from 'node:crypto';
import { GooglePlayVerifier, PlayTokenInvalid } from './play-verifier.js';

describe('GooglePlayVerifier', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = JSON.stringify({
    project_id: 'p',
    client_email: 'play@p.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  });
  const calls: { url: string; method: string; auth?: string }[] = [];
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let purchase: { status: number; body: unknown } = { status: 200, body: {} };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      auth: (init?.headers as Record<string, string> | undefined)?.authorization,
    });
    if (url.startsWith('https://oauth2.googleapis.com/token'))
      return reply(200, { access_token: 'at-1', expires_in: 3600 });
    if (url.endsWith(':acknowledge')) return reply(200, {});
    return reply(purchase.status, purchase.body);
  }) as typeof fetch;
  const v = new GooglePlayVerifier('app.docvault', account, fetchImpl);

  it('reads the purchase state, order, time, account id and acknowledgement', async () => {
    purchase = {
      status: 200,
      body: {
        purchaseState: 0,
        orderId: 'GPA.1',
        purchaseTimeMillis: '1791000000000',
        obfuscatedExternalAccountId: 'k',
        acknowledgementState: 0,
      },
    };
    const p = await v.verify('premium_lifetime', 'tok/en');
    expect(p).toEqual({
      state: 'purchased',
      orderId: 'GPA.1',
      purchasedAt: new Date(1791000000000),
      obfuscatedAccountId: 'k',
      acknowledged: false,
    });
    const get = calls.find((c) => c.url.includes('/purchases/products/'))!;
    expect(get.url).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/app.docvault/purchases/products/premium_lifetime/tokens/tok%2Fen',
    );
    expect(get.auth).toBe('Bearer at-1');
    purchase = { status: 200, body: { purchaseState: 2 } };
    expect((await v.verify('premium_lifetime', 't')).state).toBe('pending');
    purchase = { status: 200, body: { purchaseState: 1 } };
    expect((await v.verify('premium_lifetime', 't')).state).toBe('cancelled');
    expect(calls.filter((c) => c.url.startsWith('https://oauth2')).length).toBe(1); // token cached
  });

  it('an unknown token is invalid; other failures are retryable', async () => {
    purchase = { status: 400, body: {} };
    await expect(v.verify('premium_lifetime', 'x')).rejects.toBeInstanceOf(PlayTokenInvalid);
    purchase = { status: 503, body: {} };
    await expect(v.verify('premium_lifetime', 'x')).rejects.not.toBeInstanceOf(PlayTokenInvalid);
  });

  it('acknowledges', async () => {
    await v.acknowledge('premium_lifetime', 'tok');
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      url: expect.stringMatching(/tokens\/tok:acknowledge$/),
    });
  });
});
