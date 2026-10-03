import { generateSigningJwk, InvalidTokenError, TokenService } from './token.service.js';
import type { Env } from '../config/env.js';

const baseEnv = { ACCESS_TOKEN_TTL_S: 900, NODE_ENV: 'test' } as Env;

async function service(env: Partial<Env> = {}): Promise<TokenService> {
  const s = new TokenService({ ...baseEnv, ...env } as Env);
  await s.onModuleInit();
  return s;
}

const claims = {
  sub: '0192a3b4-0000-7000-8000-00000000000a',
  sid: 'fam-1',
  authTime: 1_700_000_000,
  amr: ['otp'],
};

describe('TokenService', () => {
  it('signs and verifies an access token round trip', async () => {
    const s = await service();
    const { token, expiresAt } = await s.signAccess(claims);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 890_000);
    await expect(s.verifyAccess(token)).resolves.toMatchObject(claims);
  });

  it('rejects tokens signed by a different key', async () => {
    const a = await service();
    const b = await service();
    const { token } = await a.signAccess(claims);
    await expect(b.verifyAccess(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('reports expiry distinctly', async () => {
    const s = await service({ ACCESS_TOKEN_TTL_S: 60 });
    const { token } = await s.signAccess(claims);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    try {
      await expect(s.verifyAccess(token)).rejects.toMatchObject({ expired: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('verifies tokens from a retired key during rotation, signs only with the active key', async () => {
    const oldKey = await generateSigningJwk('k-old');
    const newKey = await generateSigningJwk('k-new');
    const before = await service({ JWT_PRIVATE_KEYS: JSON.stringify([oldKey]), JWT_ACTIVE_KID: 'k-old' });
    const { token: oldToken } = await before.signAccess(claims);

    const after = await service({
      JWT_PRIVATE_KEYS: JSON.stringify([oldKey, newKey]),
      JWT_ACTIVE_KID: 'k-new',
    });
    await expect(after.verifyAccess(oldToken)).resolves.toMatchObject({ sub: claims.sub });
    const { token: newToken } = await after.signAccess(claims);
    expect(JSON.parse(Buffer.from(newToken.split('.')[0]!, 'base64url').toString()).kid).toBe('k-new');
  });

  it('refuses an alg=none token', async () => {
    const s = await service();
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: 'x', sid: 'y', iss: 'docvault', aud: 'docvault-app' }),
    ).toString('base64url');
    await expect(s.verifyAccess(`${header}.${payload}.`)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('fails fast on a misconfigured key set', async () => {
    const k = await generateSigningJwk('k1');
    await expect(service({ JWT_PRIVATE_KEYS: JSON.stringify([k]), JWT_ACTIVE_KID: 'k2' })).rejects.toThrow(
      /JWT_ACTIVE_KID/,
    );
  });
});
