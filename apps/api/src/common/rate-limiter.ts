import { rateLimited } from '../metrics/metrics.js';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS } from '../infra/infra.module.js';
import { AppError } from './error-envelope.filter.js';

export interface Limit {
  key: string; // already namespaced and free of raw PII (hash emails/IPs before passing)
  max: number;
  windowSeconds: number;
}

/**
 * Fixed-window limiter on Redis (INCR + EXPIRE in one MULTI). Fails *open* when Redis is down so an
 * outage degrades protection instead of locking every user out; the outage itself is alerted on.
 */
@Injectable()
export class RateLimiter {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async consume(limit: Limit): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const key = `dv:rl:${limit.key}`;
    try {
      const res = await this.redis.multi().incr(key).expire(key, limit.windowSeconds, 'NX').ttl(key).exec();
      const count = Number(res?.[0]?.[1] ?? 0);
      const ttl = Number(res?.[2]?.[1] ?? limit.windowSeconds);
      return { allowed: count <= limit.max, retryAfterSeconds: Math.max(ttl, 1) };
    } catch {
      return { allowed: true, retryAfterSeconds: -1 }; // -1: Redis unavailable
    }
  }

  /** Consumes every limit; throws 429 RATE_LIMITED with Retry-After details on the first exceeded. */
  async enforce(...limits: Limit[]): Promise<void> {
    for (const limit of limits) {
      const r = await this.consume(limit);
      if (r.retryAfterSeconds === -1) return; // fail open once, not once per limit (Redis down)
      if (!r.allowed) {
        // Bucket family only (e.g. "search", "otp-verify"): never the user id or hashed IP.
        rateLimited.inc({ bucket: bucketOf(limit.key) });
        throw new AppError(
          HttpStatus.TOO_MANY_REQUESTS,
          'RATE_LIMITED',
          'Too many attempts. Please wait and try again.',
          {
            retryAfterSeconds: r.retryAfterSeconds,
          },
        );
      }
    }
  }
}

/** "user:<uuid>:search" → "search"; "otp-verify:ip:<hash>" → "otp-verify". */
export function bucketOf(key: string): string {
  const parts = key
    .split(':')
    .filter((p) => p !== 'user' && p !== 'ip' && p !== 'email' && !/^[0-9a-f-]{16,}$/i.test(p));
  return parts[0] ?? 'other';
}
