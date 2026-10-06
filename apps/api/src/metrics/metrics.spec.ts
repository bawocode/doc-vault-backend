import { bucketOf } from '../common/rate-limiter.js';
import { httpRequests, rateLimited, registry, routeLabel, startMetricsServer } from './metrics.js';

describe('metrics (Stage 11)', () => {
  it('labels requests by route template, never by concrete path', () => {
    expect(routeLabel({ baseUrl: '', route: { path: '/v1/documents/:id' } })).toBe('/v1/documents/:id');
    expect(routeLabel({})).toBe('unmatched'); // 404 probes can't create new series
  });

  it('rate-limit buckets keep the family, never a user id or hashed IP', () => {
    expect(bucketOf('user:01a11223-b769-71ab-957d-13fade4f3078:search')).toBe('search');
    expect(bucketOf('otp-verify:ip:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08')).toBe(
      'otp-verify',
    );
    expect(bucketOf('reauth:01a11223-b769-71ab-957d-13fade4f3078')).toBe('reauth');
  });

  it('serves the registry on the internal port only at /metrics', async () => {
    httpRequests.inc({ method: 'GET', route: '/v1/me', status: '2xx' });
    rateLimited.inc({ bucket: 'search' });
    const server = startMetricsServer(39_464, '127.0.0.1')!;
    await new Promise((r) => server.once('listening', r));
    try {
      const body = await (await fetch('http://127.0.0.1:39464/metrics')).text();
      expect(body).toContain('docvault_http_requests_total{method="GET",route="/v1/me",status="2xx"}');
      expect(body).toContain('docvault_rate_limited_total{bucket="search"}');
      expect(body).toContain('docvault_process_cpu_seconds_total');
      expect((await fetch('http://127.0.0.1:39464/')).status).toBe(404);
    } finally {
      server.close();
    }
    expect(startMetricsServer(undefined, '127.0.0.1')).toBeNull();
    expect(await registry.getMetricsAsJSON()).not.toHaveLength(0);
  });
});
