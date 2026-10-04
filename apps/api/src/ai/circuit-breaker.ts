import { AiError } from './types.js';

/**
 * Per-provider circuit breaker (ADR-0009 cost guard): after `threshold` consecutive transient
 * failures, calls fail fast for `coolDownMs`, then one trial call is let through.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly threshold = 5,
    private readonly coolDownMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): 'closed' | 'open' | 'half-open' {
    if (this.failures < this.threshold) return 'closed';
    return this.now() - this.openedAt >= this.coolDownMs ? 'half-open' : 'open';
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') throw new AiError('ProviderUnavailable', 'circuit open');
    try {
      const result = await fn();
      this.failures = 0;
      return result;
    } catch (e) {
      if (e instanceof AiError && e.transient) {
        this.failures++;
        if (this.failures >= this.threshold) this.openedAt = this.now();
      }
      throw e;
    }
  }
}
