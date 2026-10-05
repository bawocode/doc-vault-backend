import { loadEnv } from '../config/env.js';
import { queryEmbedder } from './ai.module.js';
import { FakeEmbedder, OpenAICompatibleEmbedder } from './embedder.js';

const base = {
  DATABASE_URL_APP: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'bucket',
  OTP_PEPPER: 'x'.repeat(32),
};
const real = {
  ...base,
  EMBED_PROVIDER: 'openai-compatible',
  EMBED_BASE_URL: 'http://embed:8080',
  EMBED_MODEL: 'm',
};

describe('query embedder (ADR-0009)', () => {
  it('reuses the document embedder unless a query server is configured', () => {
    const docs = new FakeEmbedder();
    expect(queryEmbedder(loadEnv(real), docs)).toBe(docs);
    expect(queryEmbedder(loadEnv(base), docs)).toBe(docs);
  });

  it('uses a separate client for EMBED_QUERY_BASE_URL, with the same model', () => {
    const docs = new FakeEmbedder();
    const q = queryEmbedder(loadEnv({ ...real, EMBED_QUERY_BASE_URL: 'http://embed-query:8080' }), docs);
    expect(q).not.toBe(docs);
    expect(q).toBeInstanceOf(OpenAICompatibleEmbedder);
    expect(q.model).toBe('m');
  });
});
