import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AuditService, type RequestMeta } from '../audit/audit.service.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { purchases, users } from '../db/schema/index.js';
import type { BillingConfigDto, BillingStatusDto } from './billing.dto.js';
import { PLAY_VERIFIER } from './billing.tokens.js';
import { type PlayVerifier, PlayTokenInvalid } from './play-verifier.js';

/**
 * Premium (removes ads): a one-time Google Play purchase, verified by the server with Google and
 * recorded on the account, so it follows the account to other phones and can't be faked by a patched
 * app. A purchase token links to exactly one account.
 */
@Injectable()
export class BillingService {
  private readonly log = new Logger(BillingService.name);

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(PLAY_VERIFIER) private readonly play: PlayVerifier,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The id the phone attaches to a purchase: stable per account, reveals nothing about it. */
  accountKey(userId: string): string {
    return createHash('sha256').update(`docvault-billing:${userId}`).digest('hex').slice(0, 64);
  }

  async config(userId: string): Promise<BillingConfigDto> {
    const plan = await this.db.withUserTx(userId, async (tx) => {
      const [u] = await tx.select({ plan: users.plan }).from(users).where(eq(users.id, userId));
      return u?.plan ?? 'free';
    });
    return {
      premiumProductId: this.env.PREMIUM_PRODUCT_ID,
      obfuscatedAccountId: this.accountKey(userId),
      plan,
    };
  }

  async verifyGooglePlay(
    userId: string,
    productId: string,
    token: string,
    meta: RequestMeta,
  ): Promise<BillingStatusDto> {
    if (productId !== this.env.PREMIUM_PRODUCT_ID) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'UNKNOWN_PRODUCT', "That isn't a DocVault product.");
    }
    let p;
    try {
      p = await this.play.verify(productId, token);
    } catch (e) {
      if (e instanceof PlayTokenInvalid)
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          'PURCHASE_INVALID',
          "Google Play doesn't recognise this purchase.",
        );
      this.log.warn(`play verify failed: ${(e as Error).message}`);
      throw new AppError(
        HttpStatus.BAD_GATEWAY,
        'STORE_UNAVAILABLE',
        "Couldn't reach Google Play. Your purchase is safe; we'll check again.",
      );
    }
    if (p.obfuscatedAccountId && p.obfuscatedAccountId !== this.accountKey(userId)) {
      throw new AppError(
        HttpStatus.FORBIDDEN,
        'PURCHASE_OTHER_ACCOUNT',
        'This purchase belongs to another DocVault account.',
      );
    }
    if (p.state === 'cancelled') {
      throw new AppError(
        HttpStatus.CONFLICT,
        'PURCHASE_CANCELLED',
        'This purchase was cancelled or refunded.',
      );
    }

    const state = p.state === 'purchased' ? 'purchased' : 'pending';
    let granted = false;
    try {
      granted = await this.db.withUserTx(userId, async (tx) => {
        const [existing] = await tx
          .select({ id: purchases.id, state: purchases.state })
          .from(purchases)
          .where(and(eq(purchases.platform, 'google_play'), eq(purchases.purchaseToken, token)));
        if (existing) {
          await tx.update(purchases).set({ state, orderId: p.orderId }).where(eq(purchases.id, existing.id));
        } else {
          await tx.insert(purchases).values({
            id: newId(),
            userId,
            platform: 'google_play',
            productId,
            purchaseToken: token,
            orderId: p.orderId,
            state,
            purchasedAt: p.purchasedAt,
          });
        }
        if (state !== 'purchased') return false;
        const [u] = await tx.select({ plan: users.plan }).from(users).where(eq(users.id, userId));
        if (u?.plan === 'premium') return false;
        await tx.update(users).set({ plan: 'premium' }).where(eq(users.id, userId));
        await this.audit.record(tx, userId, 'billing.premium_granted', meta, {
          platform: 'google_play',
          productId,
        });
        return true;
      });
    } catch (e) {
      // The token is linked to another account (invisible under RLS, caught by the unique index).
      if (pgCode(e) === PG.uniqueViolation) {
        throw new AppError(
          HttpStatus.CONFLICT,
          'PURCHASE_IN_USE',
          'This purchase is already linked to another DocVault account.',
        );
      }
      throw e;
    }
    // Unacknowledged purchases are refunded by Google after three days: acknowledge once recorded.
    if (state === 'purchased' && !p.acknowledged) {
      try {
        await this.play.acknowledge(productId, token);
      } catch (e) {
        this.log.warn(`play acknowledge failed (the app retries): ${(e as Error).message}`);
      }
    }
    if (granted) this.log.log('premium granted (google_play)');
    return { plan: state === 'purchased' ? 'premium' : 'free', state };
  }
}
