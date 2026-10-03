import { runProbes } from './readiness.js';

describe('runProbes', () => {
  it('is ready when every probe resolves', async () => {
    await expect(runProbes({ a: async () => 1, b: async () => 2 }, 100)).resolves.toEqual({
      ready: true,
      checks: { a: 'ok', b: 'ok' },
    });
  });

  it('names failing and timed-out probes without throwing', async () => {
    const result = await runProbes(
      {
        ok: async () => undefined,
        broken: () => Promise.reject(new Error('connection refused')),
        hung: () => new Promise(() => undefined),
      },
      50,
    );
    expect(result).toEqual({ ready: false, checks: { ok: 'ok', broken: 'fail', hung: 'fail' } });
  });
});
