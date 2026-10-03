import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppError } from '../common/error-envelope.filter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { REDIS } from '../infra/infra.module.js';
import { hmac, safeEqual, sha256, sixDigitCode } from './crypto.js';

export const OTP_TTL_SECONDS = 600;
export const OTP_MAX_ATTEMPTS = 5;

interface StoredCode {
  hash: string; // hex HMAC(pepper, email|code) — the code itself is never stored
  attempts: number;
}

/**
 * Email one-time codes (ADR-0006). One live code per email: a new request replaces the previous one.
 * Keys are derived from a hash of the email so raw addresses never appear in Redis keys.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private key(email: string): string {
    return `dv:otp:${sha256(email).toString('hex')}`;
  }

  private digest(email: string, code: string): Buffer {
    return hmac(this.env.OTP_PEPPER, `${email}|${code}`);
  }

  /** Creates and stores a new code; returns it for delivery (the caller must not log it). */
  async issue(email: string): Promise<string> {
    const code = sixDigitCode();
    const stored: StoredCode = { hash: this.digest(email, code).toString('hex'), attempts: 0 };
    await this.redisCall(() =>
      this.redis.set(this.key(email), JSON.stringify(stored), 'EX', OTP_TTL_SECONDS),
    );
    return code;
  }

  /** Redis outage → 503 with a plain next step, not a 500 (DS-5 error pattern). */
  private async redisCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch {
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'DEPENDENCY_UNAVAILABLE',
        'Sign-in is unavailable right now. Try again in a moment.',
      );
    }
  }

  /** Verifies and consumes a code. Throws CODE_EXPIRED (410) or CODE_INVALID (400, attempts left). */
  async verify(email: string, code: string): Promise<void> {
    const key = this.key(email);
    // Count the attempt atomically before comparing, so parallel guesses can't exceed the limit.
    const raw = await this.redisCall(() => this.redis.get(key));
    if (!raw) throw new AppError(HttpStatus.GONE, 'CODE_EXPIRED', 'That code has expired. Send a new code.');
    const stored = JSON.parse(raw) as StoredCode;
    const attempts = await this.redisCall(() =>
      this.redis.eval(
        `local v = redis.call('GET', KEYS[1]); if not v then return -1 end
       local d = cjson.decode(v); d.attempts = d.attempts + 1
       redis.call('SET', KEYS[1], cjson.encode(d), 'KEEPTTL'); return d.attempts`,
        1,
        key,
      ),
    );
    if (Number(attempts) < 0)
      throw new AppError(HttpStatus.GONE, 'CODE_EXPIRED', 'That code has expired. Send a new code.');
    if (Number(attempts) > OTP_MAX_ATTEMPTS) {
      await this.redis.del(key);
      throw new AppError(HttpStatus.GONE, 'CODE_EXPIRED', 'Too many tries with that code. Send a new code.');
    }
    if (!safeEqual(this.digest(email, code), Buffer.from(stored.hash, 'hex'))) {
      const remaining = OTP_MAX_ATTEMPTS - Number(attempts);
      if (remaining <= 0) await this.redis.del(key);
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'CODE_INVALID',
        "That code didn't work. Check the latest email or send a new code.",
        {
          attemptsRemaining: Math.max(remaining, 0),
        },
      );
    }
    await this.redis.del(key); // single use
  }
}
