import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { AuditService, type RequestMeta } from '../audit/audit.service.js';
import { hmac } from '../auth/crypto.js';
import { OtpService } from '../auth/otp.service.js';
import { AppError } from '../common/error-envelope.filter.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { refreshTokens, users } from '../db/schema/index.js';
import { REDIS } from '../infra/infra.module.js';
import { QueueService } from '../jobs/queue.service.js';
import { confirmDeletionCodeMail, MAILER, type Mailer } from '../mail/mail.service.js';
import type { DeletionReceiptDto, ReauthTokenDto } from './privacy.dto.js';

const REAUTH_TTL_S = 5 * 60;
const reauthKey = (userId: string, token: string) =>
  `dv:reauth:${userId}:${createHash('sha256').update(token).digest('hex')}`;

/** Re-authentication and delete-all (PRIV-4, SCR-p40/41). */
@Injectable()
export class AccountService {
  constructor(
    private readonly db: DbService,
    private readonly otp: OtpService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
    private readonly queues: QueueService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Sends a fresh code to the account's email: proof the person holding the phone owns the account. */
  async startReauth(userId: string): Promise<void> {
    await this.limiter.enforce({ key: `reauth:${userId}`, max: 3, windowSeconds: 15 * 60 });
    const email = await this.email(userId);
    const code = await this.otp.issue(email);
    await this.mailer.send(confirmDeletionCodeMail(email, code)).catch(() => {
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'EMAIL_UNAVAILABLE',
        "We couldn't send the email right now. Try again in a moment.",
      );
    });
  }

  /** Verifies the code and returns a single-use token valid for 5 minutes. */
  async verifyReauth(userId: string, code: string, meta: RequestMeta): Promise<ReauthTokenDto> {
    await this.otp.verify(await this.email(userId), code);
    const token = randomBytes(32).toString('base64url');
    await this.redis.set(reauthKey(userId, token), '1', 'EX', REAUTH_TTL_S);
    await this.db.withUserTx(userId, (tx) => this.audit.record(tx, userId, 'auth.reauth', meta));
    return { reauthToken: token, expiresAt: new Date(Date.now() + REAUTH_TTL_S * 1000).toISOString() };
  }

  /**
   * Starts delete-all: consumes the reauth token, signs out every device, blocks sign-in, and queues
   * the purge. Returns the reference shown on the completion screen and in the receipt email.
   */
  async deleteAccount(userId: string, reauthToken: string, meta: RequestMeta): Promise<DeletionReceiptDto> {
    const consumed = await this.redis.getdel(reauthKey(userId, reauthToken));
    if (!consumed)
      throw new AppError(
        HttpStatus.FORBIDDEN,
        'REAUTH_REQUIRED',
        'Confirm with the code we email you, then try again.',
      );
    const email = await this.email(userId);
    const reference = `DV-${Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('')}-${new Date().getUTCFullYear()}`;
    const emailHash = hmac(this.env.OTP_PEPPER, `email|${email.toLowerCase()}`).toString('hex');
    await this.db.withUserTx(userId, async (tx) => {
      await tx
        .update(users)
        .set({ deletingAt: sql`coalesce(${users.deletingAt}, now())` })
        .where(eq(users.id, userId));
      await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId)); // every device signed out now
      await this.audit.record(tx, userId, 'account.delete_requested', meta, { reference });
    });
    await this.queues.enqueueAccountPurge({ v: 1, userId, reference, emailHash });
    return { reference };
  }

  private async email(userId: string): Promise<string> {
    const [u] = await this.db.withUserTx(userId, (tx) =>
      tx.select({ email: users.email }).from(users).where(eq(users.id, userId)),
    );
    if (!u) throw new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Sign in again.');
    return u.email;
  }
}
