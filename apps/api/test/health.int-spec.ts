import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { ErrorEnvelopeFilter } from '../src/common/error-envelope.filter.js';
import { applyEnv, startInfra, type TestInfra } from './support/containers.js';

describe('health (real Postgres, Redis, SeaweedFS)', () => {
  let infra: TestInfra;
  let app: INestApplication;

  beforeAll(async () => {
    infra = await startInfra();
    applyEnv(infra.env);
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    app.useGlobalFilters(new ErrorEnvelopeFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await infra?.stop();
  });

  it('live is 200 without touching dependencies', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200, { status: 'ok' });
  });

  it('ready becomes 200 once every dependency is connected', async () => {
    // Like an orchestrator: poll readiness. Redis fails fast until its connection is open,
    // so "not ready" immediately after boot is correct behaviour, not an error.
    let res = await request(app.getHttpServer()).get('/health/ready');
    for (let i = 0; i < 20 && res.status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 250));
      res = await request(app.getHttpServer()).get('/health/ready');
    }
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', checks: { database: 'ok', redis: 'ok', storage: 'ok' } });
  });

  it('ready is 503 and names only the failing dependency when Redis is down', async () => {
    await infra.redis.stop();
    const res = await request(app.getHttpServer()).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'unavailable',
      checks: { database: 'ok', redis: 'fail', storage: 'ok' },
    });
  });
});
