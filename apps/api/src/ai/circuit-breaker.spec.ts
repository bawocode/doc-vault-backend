import { CircuitBreaker } from './circuit-breaker.js';
import { AiError } from './types.js';

describe('CircuitBreaker', () => {
  it('opens after consecutive transient failures, fails fast, then lets one trial through', async () => {
    let t = 0;
    const cb = new CircuitBreaker(2, 1000, () => t);
    const fail = () => cb.run(() => Promise.reject(new AiError('Timeout', 'slow')));
    await expect(fail()).rejects.toThrow('slow');
    await expect(fail()).rejects.toThrow('slow');
    expect(cb.state).toBe('open');
    await expect(cb.run(() => Promise.resolve(1))).rejects.toMatchObject({ kind: 'ProviderUnavailable' });
    t = 1000;
    expect(cb.state).toBe('half-open');
    await expect(cb.run(() => Promise.resolve(1))).resolves.toBe(1);
    expect(cb.state).toBe('closed');
  });

  it('does not count bad requests or invalid output', async () => {
    const cb = new CircuitBreaker(1);
    await expect(cb.run(() => Promise.reject(new AiError('InvalidOutput', 'x')))).rejects.toThrow();
    expect(cb.state).toBe('closed');
  });
});
