/**
 * Stage 9 sign-in: Google and Apple ID tokens (verified against a local JWKS standing in for the
 * providers' published keys) and passkeys (a software authenticator producing real WebAuthn data).
 */
import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import request from 'supertest';
import { CapturingMailer, createTestApp, signIn } from './support/app.js';
import { startInfra, type TestInfra } from './support/containers.js';
import { SoftPasskey } from './support/webauthn.js';

const RP_ID = 'docvault.test';
const ORIGIN = 'https://docvault.test';

describe('native sign-in and passkeys (Stage 9)', () => {
  let infra: TestInfra;
  let app: INestApplication;
  let jwks: Server;
  let key: CryptoKey;
  let otherKey: CryptoKey;
  const mailer = new CapturingMailer();
  const api = () => request(app.getHttpServer());
  const ok = (r: request.Response) => {
    expect(r.status).toBe(200);
    return r;
  };
  const device = () => ({ id: randomUUID(), platform: 'android' as const });

  const idToken = (
    claims: Record<string, unknown>,
    opts: { iss?: string; aud?: string; exp?: string; signWith?: CryptoKey } = {},
  ) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? 'https://accounts.google.com')
      .setAudience(opts.aud ?? 'google-client')
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '5m')
      .sign(opts.signWith ?? key);
  const google = (claims: Record<string, unknown>, nonce = 'n-1', opts = {}) =>
    idToken({ nonce, email_verified: true, ...claims }, opts).then((t) =>
      api().post('/v1/auth/google').send({ idToken: t, nonce, device: device() }),
    );

  beforeAll(async () => {
    ({ privateKey: key } = (await generateKeyPair('RS256', { extractable: true })) as {
      privateKey: CryptoKey;
    });
    ({ privateKey: otherKey } = (await generateKeyPair('RS256', { extractable: true })) as {
      privateKey: CryptoKey;
    });
    const publicJwk = { ...(await exportJWK(key)), kid: 'k1', alg: 'RS256', use: 'sig' };
    delete (publicJwk as Record<string, unknown>).d;
    for (const k of ['p', 'q', 'dp', 'dq', 'qi']) delete (publicJwk as Record<string, unknown>)[k];
    jwks = createServer((_, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [publicJwk] }));
    }).listen(0, '127.0.0.1');
    await new Promise((r) => jwks.once('listening', r));
    const url = `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/keys`;
    infra = await startInfra({ migrate: true });
    app = await createTestApp(
      {
        ...infra.env,
        GOOGLE_CLIENT_IDS: 'google-client, google-client-ios',
        GOOGLE_JWKS_URL: url,
        APPLE_CLIENT_IDS: 'app.docvault',
        APPLE_JWKS_URL: url,
        PASSKEY_RP_ID: RP_ID,
        PASSKEY_ORIGINS: `${ORIGIN},android:apk-key-hash:test`,
        ANDROID_PACKAGE: 'app.docvault',
        ANDROID_CERT_SHA256: 'AA:BB:CC',
      },
      mailer,
    );
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
    jwks?.close();
  });

  it('lists the methods this server has switched on', async () => {
    const r = await api().get('/v1/auth/providers').expect(200);
    expect(r.body.methods).toEqual(['email', 'passkey', 'google', 'apple']);
  });

  it('serves Digital Asset Links for passkeys; the Apple file stays off until configured', async () => {
    const r = await api().get('/.well-known/assetlinks.json').expect(200);
    expect(r.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'app.docvault',
      sha256_cert_fingerprints: ['AA:BB:CC'],
    });
    expect(r.body[0].relation).toContain('delegate_permission/common.get_login_creds');
    await api().get('/.well-known/apple-app-site-association').expect(404);
  });

  describe('Google', () => {
    it('creates an account on first sign-in, then signs the same person in by subject', async () => {
      const first = await google({ sub: 'g-100', email: 'Grace@Example.com' }).then(ok);
      expect(first.body).toMatchObject({ isNewUser: true, user: { email: 'grace@example.com' } });
      const me = await api()
        .get('/v1/me')
        .set({ Authorization: `Bearer ${first.body.accessToken}` })
        .expect(200);
      expect(me.body.signInMethods.sort()).toEqual(['email', 'google']);
      const cats = await api()
        .get('/v1/categories')
        .set({ Authorization: `Bearer ${first.body.accessToken}` })
        .expect(200);
      expect(cats.body.items.length).toBeGreaterThan(0); // sample categories, as for email sign-up

      // Same Google account, email changed at Google: still the same DocVault account.
      const again = await google({ sub: 'g-100', email: 'grace.new@example.com' }).then(ok);
      expect(again.body).toMatchObject({
        isNewUser: false,
        user: { id: first.body.user.id, email: 'grace@example.com' },
      });
    });

    it('links to an existing email-code account with the same verified address', async () => {
      const hana = await signIn(app, mailer, 'hana@example.com');
      const r = await google({ sub: 'g-200', email: 'hana@example.com' }).then(ok);
      expect(r.body).toMatchObject({ isNewUser: false, user: { id: hana.userId } });
    });

    it('refuses tokens that are forged, for another app, expired, replayed with another nonce, or unverified', async () => {
      const bad = async (res: request.Response, status: number, code: string) => {
        expect(res.status).toBe(status);
        expect(res.body.error.code).toBe(code);
      };
      await bad(
        await google({ sub: 'g-x', email: 'x@example.com' }, 'n-1', { signWith: otherKey }),
        401,
        'ID_TOKEN_INVALID',
      );
      await bad(
        await google({ sub: 'g-x', email: 'x@example.com' }, 'n-1', { aud: 'someone-else' }),
        401,
        'ID_TOKEN_INVALID',
      );
      await bad(
        await google({ sub: 'g-x', email: 'x@example.com' }, 'n-1', { iss: 'https://evil.example' }),
        401,
        'ID_TOKEN_INVALID',
      );
      await bad(
        await google({ sub: 'g-x', email: 'x@example.com' }, 'n-1', { exp: '-10m' }),
        401,
        'ID_TOKEN_INVALID',
      );
      const t = await idToken({ sub: 'g-x', email: 'x@example.com', email_verified: true, nonce: 'n-1' });
      await bad(
        await api().post('/v1/auth/google').send({ idToken: t, nonce: 'n-2', device: device() }),
        401,
        'ID_TOKEN_INVALID',
      );
      // An unverified address can't create an account (or take over one with that address).
      await signIn(app, mailer, 'victim@example.com');
      const takeover = await google({ sub: 'g-evil', email: 'victim@example.com', email_verified: false });
      await bad(takeover, 400, 'EMAIL_REQUIRED');
    });
  });

  describe('Apple', () => {
    it('checks the hashed nonce and recognises the person later without an email', async () => {
      const raw = 'raw-nonce-123';
      const hashed = createHash('sha256').update(raw).digest('hex');
      const t1 = await idToken(
        { sub: 'a-1', email: 'ivy@privaterelay.appleid.com', email_verified: 'true', nonce: hashed },
        { iss: 'https://appleid.apple.com', aud: 'app.docvault' },
      );
      const first = await api()
        .post('/v1/auth/apple')
        .send({ idToken: t1, nonce: raw, device: device() })
        .expect(200);
      expect(first.body.isNewUser).toBe(true);
      const t2 = await idToken(
        { sub: 'a-1', nonce: hashed },
        { iss: 'https://appleid.apple.com', aud: 'app.docvault' },
      );
      const later = await api()
        .post('/v1/auth/apple')
        .send({ idToken: t2, nonce: raw, device: device() })
        .expect(200);
      expect(later.body.user.id).toBe(first.body.user.id);
      // The hash itself is not accepted as the nonce.
      await api().post('/v1/auth/apple').send({ idToken: t2, nonce: hashed, device: device() }).expect(401);
    });
  });

  describe('passkeys', () => {
    it('register while signed in, then sign in with it (no email typed); a challenge works once', async () => {
      const jo = await signIn(app, mailer, 'jo@example.com');
      const pk = new SoftPasskey(RP_ID, ORIGIN);
      const options = await api().post('/v1/auth/passkey/register/options').set(jo.auth).expect(200);
      expect(options.body).toMatchObject({
        rp: { id: RP_ID },
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      const saved = await api()
        .post('/v1/auth/passkey/register/verify')
        .set(jo.auth)
        .send({ response: pk.register(options.body.challenge), label: 'Pixel 8' })
        .expect(201);
      expect(saved.body).toMatchObject({ label: 'Pixel 8', lastUsedAt: null });
      const me = await api().get('/v1/me').set(jo.auth).expect(200);
      expect(me.body.signInMethods.sort()).toEqual(['email', 'passkey']);

      const login = await api().post('/v1/auth/passkey/login/options').expect(200);
      const assertion = pk.assert(login.body.options.challenge, jo.userId);
      const session = await api()
        .post('/v1/auth/passkey/login/verify')
        .send({ challengeId: login.body.challengeId, response: assertion, device: device() })
        .expect(200);
      expect(session.body.user).toEqual({ id: jo.userId, email: 'jo@example.com' });
      // Replaying the same challenge fails.
      await api()
        .post('/v1/auth/passkey/login/verify')
        .send({ challengeId: login.body.challengeId, response: assertion, device: device() })
        .expect(401);
    });

    it('rejects a wrong origin, an unknown passkey, and a sign counter that goes backwards', async () => {
      const kim = await signIn(app, mailer, 'kim@example.com');
      const pk = new SoftPasskey(RP_ID, ORIGIN);
      const o1 = await api().post('/v1/auth/passkey/register/options').set(kim.auth).expect(200);
      await api()
        .post('/v1/auth/passkey/register/verify')
        .set(kim.auth)
        .send({ response: pk.register(o1.body.challenge, 'https://phish.example') })
        .expect(401);
      const o2 = await api().post('/v1/auth/passkey/register/options').set(kim.auth).expect(200);
      await api()
        .post('/v1/auth/passkey/register/verify')
        .set(kim.auth)
        .send({ response: pk.register(o2.body.challenge) })
        .expect(201);

      const stranger = new SoftPasskey(RP_ID, ORIGIN);
      const l1 = await api().post('/v1/auth/passkey/login/options').expect(200);
      await api()
        .post('/v1/auth/passkey/login/verify')
        .send({
          challengeId: l1.body.challengeId,
          response: stranger.assert(l1.body.options.challenge, kim.userId),
          device: device(),
        })
        .expect(401);

      const l2 = await api().post('/v1/auth/passkey/login/options').expect(200);
      await api()
        .post('/v1/auth/passkey/login/verify')
        .send({
          challengeId: l2.body.challengeId,
          response: pk.assert(l2.body.options.challenge, kim.userId, 5),
          device: device(),
        })
        .expect(200);
      const l3 = await api().post('/v1/auth/passkey/login/options').expect(200);
      await api()
        .post('/v1/auth/passkey/login/verify')
        .send({
          challengeId: l3.body.challengeId,
          response: pk.assert(l3.body.options.challenge, kim.userId, 3),
          device: device(),
        })
        .expect(401);
    });

    it('lists and removes only your own passkeys; a removed passkey stops working', async () => {
      const lee = await signIn(app, mailer, 'lee@example.com');
      const max = await signIn(app, mailer, 'max@example.com');
      const pk = new SoftPasskey(RP_ID, ORIGIN);
      const o = await api().post('/v1/auth/passkey/register/options').set(lee.auth).expect(200);
      const saved = await api()
        .post('/v1/auth/passkey/register/verify')
        .set(lee.auth)
        .send({ response: pk.register(o.body.challenge) })
        .expect(201);
      expect((await api().get('/v1/auth/passkeys').set(max.auth).expect(200)).body.items).toEqual([]);
      await api().delete(`/v1/auth/passkeys/${saved.body.id}`).set(max.auth).expect(404);
      await api().delete(`/v1/auth/passkeys/${saved.body.id}`).set(lee.auth).expect(204);
      const l = await api().post('/v1/auth/passkey/login/options').expect(200);
      await api()
        .post('/v1/auth/passkey/login/verify')
        .send({
          challengeId: l.body.challengeId,
          response: pk.assert(l.body.options.challenge, lee.userId),
          device: device(),
        })
        .expect(401);
      const me = await api().get('/v1/me').set(lee.auth).expect(200);
      expect(me.body.signInMethods).toEqual(['email']);
    });
  });
});
