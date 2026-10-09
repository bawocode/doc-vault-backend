import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { hmac } from '../auth/crypto.js';
import type { Tx } from '../db/db.service.js';
import { auditEvents } from '../db/schema/index.js';
import { auditEvents as auditEventsMetric } from '../metrics/metrics.js';
import { newId } from '../common/ids.js';

export type AuditAction =
  | 'auth.sign_in'
  | 'auth.sign_up'
  | 'auth.code_failed'
  | 'auth.refresh_reuse'
  | 'auth.logout'
  | 'auth.reauth'
  | 'account.delete_requested'
  | 'auth.passkey_added'
  | 'auth.passkey_removed'
  | 'billing.premium_granted';

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

/** Security-relevant events only, never content (security-architecture §9). IPs are stored as HMACs. */
@Injectable()
export class AuditService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  async record(
    tx: Tx,
    userId: string | null,
    action: AuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown> = {},
  ) {
    auditEventsMetric.inc({ action });
    await tx.insert(auditEvents).values({
      id: newId(),
      userId,
      action,
      ipHash: meta.ip ? hmac(this.env.OTP_PEPPER, `ip|${meta.ip}`) : null,
      userAgent: meta.userAgent?.slice(0, 200) ?? null,
      metadata,
    });
  }
}
