import { EnvValidationError, loadEnv } from './env.js';

const valid = {
  DATABASE_URL_APP: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'bucket',
  OTP_PEPPER: 'x'.repeat(32),
};

describe('loadEnv', () => {
  it('parses a minimal valid environment with defaults', () => {
    const env = loadEnv(valid);
    expect(env.ROLE).toBe('api');
    expect(env.PORT).toBe(3000);
    expect(env.S3_FORCE_PATH_STYLE).toBe(false);
  });

  it('decodes a literal \\n in the embedding query prefix', () => {
    const env = loadEnv({ ...valid, EMBED_QUERY_PREFIX: String.raw`Instruct: find it\nQuery: ` });
    expect(env.EMBED_QUERY_PREFIX).toBe('Instruct: find it\nQuery: ');
  });

  it('fails fast listing every missing variable', () => {
    expect(() => loadEnv({})).toThrow(EnvValidationError);
    try {
      loadEnv({});
    } catch (e) {
      const issues = (e as EnvValidationError).issues.join('\n');
      for (const key of ['DATABASE_URL_APP', 'REDIS_URL', 'S3_REGION', 'S3_BUCKET'])
        expect(issues).toContain(key);
    }
  });

  it('never echoes secret values in the error', () => {
    try {
      loadEnv({ ...valid, DATABASE_URL_APP: 'not a url with password hunter2' });
      throw new Error('expected failure');
    } catch (e) {
      expect((e as Error).message).toContain('DATABASE_URL_APP');
      expect((e as Error).message).not.toContain('hunter2');
    }
  });

  it('requires JWT signing keys in production only', () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: 'production' })).toThrow(/JWT_PRIVATE_KEYS/);
    expect(loadEnv({ ...valid, NODE_ENV: 'development' }).JWT_PRIVATE_KEYS).toBeUndefined();
  });

  it('the fake purchase verifier: refused in production, allowed on the shared test server only', () => {
    const prod = {
      ...valid,
      NODE_ENV: 'production',
      JWT_PRIVATE_KEYS: '{"keys":[]}',
      JWT_ACTIVE_KID: 'k',
      SUMMARIES_ENABLED: 'false',
      EMBEDDINGS_ENABLED: 'false',
    };
    expect(() => loadEnv(prod)).toThrow(/BILLING_VERIFIER/);
    expect(() => loadEnv({ ...prod, DEPLOY_ENV: 'staging' })).toThrow(/BILLING_VERIFIER/);
    expect(loadEnv({ ...prod, DEPLOY_ENV: 'test' }).BILLING_VERIFIER).toBe('fake');
  });

  it('rejects a short OTP pepper', () => {
    expect(() => loadEnv({ ...valid, OTP_PEPPER: 'short' })).toThrow(/OTP_PEPPER/);
  });

  it('rejects an unknown ROLE', () => {
    expect(() => loadEnv({ ...valid, ROLE: 'admin' })).toThrow(/ROLE/);
  });
});
