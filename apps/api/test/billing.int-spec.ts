/** Premium (remove ads): server-verified Play purchases on the account (fake verifier). */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PLAY_VERIFIER } from '../src/billing/billing.tokens.js';
import type { FakePlayVerifier } from '../src/billing/play-verifier.js';
import { CapturingMailer, createTestApp, signIn, type SignedIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';

describe('billing: premium', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let alice: SignedIn;
  let bob: SignedIn;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const verify = (who: SignedIn, purchaseToken: string, productId = 'premium_lifetime') =>
    api().post('/v1/billing/google-play/verify').set(who.auth).send({ productId, purchaseToken });
  const key = async (who: SignedIn) =>
    (await api().get('/v1/billing/config').set(who.auth).expect(200)).body.obfuscatedAccountId as string;

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    app = await createTestApp(infra.env, mailer);
    alice = await signIn(app, mailer, 'alice-billing@example.com');
    bob = await signIn(app, mailer, 'bob-billing@example.com');
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  it('config: the product and a per-account key that reveals nothing', async () => {
    const res = await api().get('/v1/billing/config').set(alice.auth).expect(200);
    expect(res.body).toMatchObject({ premiumProductId: 'premium_lifetime', plan: 'free' });
    expect(res.body.obfuscatedAccountId).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.obfuscatedAccountId).not.toContain(alice.userId.replace(/-/g, ''));
    expect(await key(bob)).not.toBe(res.body.obfuscatedAccountId);
  });

  it("a pending payment isn't premium yet; once it clears it is, acknowledged, once", async () => {
    const k = await key(alice);
    expect((await verify(alice, `fake:pending:${k}`).expect(200)).body).toEqual({
      plan: 'free',
      state: 'pending',
    });
    const token = `fake:purchased:${k}`;
    expect((await verify(alice, token).expect(200)).body).toEqual({ plan: 'premium', state: 'purchased' });
    expect((app.get(PLAY_VERIFIER) as FakePlayVerifier).acknowledged.has(token)).toBe(true);
    expect((await api().get('/v1/me').set(alice.auth).expect(200)).body.plan).toBe('premium');
    // Restoring on another phone: same token, same account → fine.
    expect((await verify(alice, token).expect(200)).body.plan).toBe('premium');
  });

  it("another account can't use someone's purchase", async () => {
    const aliceKey = await key(alice);
    expect((await verify(bob, `fake:purchased:${aliceKey}`).expect(403)).body.error.code).toBe(
      'PURCHASE_OTHER_ACCOUNT',
    );
    // A purchase without an account id, already linked to Alice: the token index stops Bob.
    await verify(alice, 'fake:purchased:').expect(200);
    expect((await verify(bob, 'fake:purchased:').expect(409)).body.error.code).toBe('PURCHASE_IN_USE');
    expect((await api().get('/v1/me').set(bob.auth).expect(200)).body.plan).toBe('free');
  });

  it('bad input is refused', async () => {
    const k = await key(bob);
    expect((await verify(bob, `fake:cancelled:${k}`).expect(409)).body.error.code).toBe('PURCHASE_CANCELLED');
    expect((await verify(bob, 'not-a-real-token').expect(400)).body.error.code).toBe('PURCHASE_INVALID');
    expect((await verify(bob, `fake:purchased:${k}`, 'gold_coins').expect(400)).body.error.code).toBe(
      'UNKNOWN_PRODUCT',
    );
    await api()
      .post('/v1/billing/google-play/verify')
      .send({ productId: 'premium_lifetime', purchaseToken: 'x' })
      .expect(401);
  });
});
