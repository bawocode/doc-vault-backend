import type { VerifiedIdentity } from './oidc.js';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditService, type RequestMeta } from '../audit/audit.service.js';
import { SAMPLE_CATEGORIES } from '../categories/seed.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService, type Tx } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { authIdentities, categories, devices, refreshTokens, users } from '../db/schema/index.js';
import { MAILER, type Mailer, signInCodeMail } from '../mail/mail.service.js';
import { normaliseEmail, opaqueToken, sha256 } from './crypto.js';
import { OtpService } from './otp.service.js';
import { TokenService } from './token.service.js';

export interface DeviceInfo {
  id: string;
  platform: 'android' | 'ios';
  appVersion?: string;
}

export interface Session {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  userId: string;
  email: string;
  isNewUser: boolean;
}

const unauthenticated = (code = 'UNAUTHENTICATED', message = 'Please sign in again.') =>
  new AppError(HttpStatus.UNAUTHORIZED, code, message);

const deleting = () =>
  new AppError(
    HttpStatus.FORBIDDEN,
    'ACCOUNT_DELETING',
    'This account is being deleted. You can create a new one in a few minutes.',
  );

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    private readonly db: DbService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Always succeeds from the caller's point of view (202), whether or not an account exists, so the
   * endpoint can't be used to discover registered emails (ADR-0006, AUTH-2).
   */
  async startEmail(rawEmail: string, meta: RequestMeta): Promise<void> {
    const email = normaliseEmail(rawEmail);
    const emailKey = sha256(email).toString('hex');
    await this.limiter.enforce(
      { key: `otp-start:email:${emailKey}`, max: 3, windowSeconds: 15 * 60 },
      {
        key: `otp-start:ip:${sha256(meta.ip ?? 'unknown').toString('hex')}`,
        max: 20,
        windowSeconds: 60 * 60,
      },
    );
    const code = await this.otp.issue(email);
    try {
      await this.mailer.send(signInCodeMail(email, code));
    } catch (e) {
      // The user sees "check your email"; delivery failures are an operational alert, not a leak.
      this.log.error(`sign-in code delivery failed: ${(e as Error).message}`);
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'EMAIL_UNAVAILABLE',
        "We couldn't send the email right now. Try again in a moment.",
      );
    }
  }

  async verifyEmail(rawEmail: string, code: string, device: DeviceInfo, meta: RequestMeta): Promise<Session> {
    const email = normaliseEmail(rawEmail);
    await this.limiter.enforce({
      key: `otp-verify:ip:${sha256(meta.ip ?? 'unknown').toString('hex')}`,
      max: 30,
      windowSeconds: 15 * 60,
    });
    try {
      await this.otp.verify(email, code);
    } catch (e) {
      await this.db
        .withAnonymousTx((tx) => this.audit.record(tx, null, 'auth.code_failed', meta))
        .catch(() => undefined);
      throw e;
    }

    const { userId, isNewUser } = await this.findOrCreateUser(email, meta);
    const session = await this.issueSession(userId, device, Math.floor(Date.now() / 1000), ['otp']);
    return { ...session, email, isNewUser };
  }

  /** Native and passkey sign-in attempts per IP (the providers verify the person; this bounds abuse). */
  async limitNativeSignIn(meta: RequestMeta): Promise<void> {
    await this.limiter.enforce({
      key: `native-sign-in:ip:${sha256(meta.ip ?? 'unknown').toString('hex')}`,
      max: 30,
      windowSeconds: 15 * 60,
    });
  }

  /**
   * Native sign-in (Google / Apple, Stage 9). The provider's subject is the identity; a verified email
   * that already belongs to an account links to it (the provider vouched for the address).
   */
  async signInWithProvider(
    identity: VerifiedIdentity,
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<Session> {
    const { userId, isNewUser, email } = await this.findOrCreateUser(identity.email, meta, {
      provider: identity.provider,
      subject: identity.subject,
    });
    const session = await this.issueSession(userId, device, Math.floor(Date.now() / 1000), [
      identity.provider,
    ]);
    return { ...session, email, isNewUser };
  }

  /** Passkey sign-in: the credential already identifies the user (verified by PasskeyService). */
  async signInWithPasskey(userId: string, device: DeviceInfo, meta: RequestMeta): Promise<Session> {
    const email = await this.db.withUserTx(userId, async (tx) => {
      const [u] = await tx
        .select({ email: users.email, deletingAt: users.deletingAt })
        .from(users)
        .where(eq(users.id, userId));
      if (!u)
        throw new AppError(
          HttpStatus.UNAUTHORIZED,
          'PASSKEY_INVALID',
          "That passkey isn't linked to an account.",
        );
      if (u.deletingAt) throw deleting();
      await this.audit.record(tx, userId, 'auth.sign_in', meta, { method: 'passkey' });
      return u.email;
    });
    const session = await this.issueSession(userId, device, Math.floor(Date.now() / 1000), ['hwk', 'user']);
    return { ...session, email, isNewUser: false };
  }

  private async findOrCreateUser(
    email: string | null,
    meta: RequestMeta,
    link?: { provider: 'google' | 'apple'; subject: string },
  ): Promise<{ userId: string; isNewUser: boolean; email: string }> {
    const method = link?.provider ?? 'email_code';
    const byLink = link ? await this.lookupIdentity(link.provider, link.subject) : null;
    const existing = byLink ?? (email ? await this.lookupIdentity('email', email) : null);
    if (existing) {
      const accountEmail = await this.db.withUserTx(existing, async (tx) => {
        // Delete-all in progress (PRIV-4): sessions were revoked; a new sign-in must not let anyone back in.
        const [u] = await tx
          .select({ email: users.email, deletingAt: users.deletingAt })
          .from(users)
          .where(eq(users.id, existing));
        if (u?.deletingAt) throw deleting();
        if (link && !byLink) {
          await tx
            .insert(authIdentities)
            .values({ id: newId(), userId: existing, provider: link.provider, subject: link.subject, email })
            .onConflictDoNothing();
        }
        await tx
          .update(authIdentities)
          .set({ lastUsedAt: new Date() })
          .where(
            and(
              eq(authIdentities.provider, link?.provider ?? 'email'),
              eq(authIdentities.subject, link?.subject ?? email!),
            ),
          );
        await this.audit.record(tx, existing, 'auth.sign_in', meta, {
          method,
          ...(link && !byLink ? { linked: true } : {}),
        });
        return u?.email ?? email ?? '';
      });
      return { userId: existing, isNewUser: false, email: accountEmail };
    }

    if (!email)
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'EMAIL_REQUIRED',
        'We need your email address to create an account. Try again and share your email.',
      );
    const userId = newId();
    try {
      // The new user's id is the RLS context, so the user can only ever create rows for itself.
      await this.db.withUserTx(userId, async (tx) => {
        await tx.insert(users).values({ id: userId, email });
        await tx
          .insert(authIdentities)
          .values({ id: newId(), userId, provider: 'email', subject: email, email });
        if (link)
          await tx
            .insert(authIdentities)
            .values({ id: newId(), userId, provider: link.provider, subject: link.subject, email });
        await tx
          .insert(categories)
          .values(SAMPLE_CATEGORIES.map((c, i) => ({ id: newId(), userId, ...c, sortOrder: i })));
        await this.audit.record(tx, userId, 'auth.sign_up', meta, { method });
      });
      return { userId, isNewUser: true, email };
    } catch (e) {
      // Two sign-ins for the same new account raced; the other one created it.
      if (pgCode(e) === PG.uniqueViolation) {
        const winner =
          (link && (await this.lookupIdentity(link.provider, link.subject))) ||
          (await this.lookupIdentity('email', email));
        if (winner) return { userId: winner, isNewUser: false, email };
      }
      throw e;
    }
  }

  private lookupIdentity(provider: string, subject: string): Promise<string | null> {
    return this.db.withAnonymousTx(async (tx) => {
      const r = await tx.execute<{ user_id: string | null }>(
        sql`select auth_find_identity(${provider}, ${subject}) as user_id`,
      );
      return r.rows[0]?.user_id ?? null;
    });
  }

  private async issueSession(
    userId: string,
    device: DeviceInfo,
    authTime: number,
    amr: string[],
    familyId = newId(),
    tx?: Tx,
  ): Promise<Omit<Session, 'isNewUser' | 'email'>> {
    const refreshToken = opaqueToken();
    const write = async (t: Tx) => {
      await t
        .insert(devices)
        .values({
          id: newId(),
          installId: device.id,
          userId,
          platform: device.platform,
          appVersion: device.appVersion ?? null,
        })
        .onConflictDoUpdate({
          target: [devices.userId, devices.installId],
          set: { lastSeenAt: new Date(), appVersion: device.appVersion ?? null },
        });
      await t.insert(refreshTokens).values({
        id: newId(),
        userId,
        familyId,
        tokenHash: sha256(refreshToken),
        deviceId: device.id,
        authTime: new Date(authTime * 1000),
        amr,
        expiresAt: this.refreshExpiry(),
      });
    };
    if (tx) await write(tx);
    else await this.db.withUserTx(userId, write);
    const access = await this.tokens.signAccess({ sub: userId, sid: familyId, authTime, amr });
    return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken, userId };
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + this.env.REFRESH_TTL_DAYS * 86_400_000);
  }

  /**
   * Rotation with reuse detection (ADR-0006): every refresh token works once. Presenting one that was
   * already rotated (or revoked) means it leaked or a client misbehaved — the whole family is revoked.
   */
  async refresh(token: string, meta: RequestMeta): Promise<Session> {
    const hash = sha256(token);
    const found = await this.db.withAnonymousTx(async (tx) => {
      const r = await tx.execute<{
        id: string;
        user_id: string;
        family_id: string;
        expires_at: Date;
        revoked_at: Date | null;
        replaced_by: string | null;
      }>(sql`select * from auth_find_refresh_token(${hash})`);
      return r.rows[0];
    });
    if (!found) throw unauthenticated();
    if (found.revoked_at || found.replaced_by) {
      // A retry of a refresh whose response never arrived (mobile networks, proxies retrying a POST)
      // presents the just-rotated token again: within a short grace it gets a new pair in the same
      // session instead of being treated as theft. Anything later, or a revoked family, is reuse.
      const retried = found.revoked_at ? null : await this.graceRotation(found);
      if (retried) return this.sessionFor(found, retried);
      await this.revokeFamily(found.user_id, found.family_id, 'auth.refresh_reuse', meta);
      throw unauthenticated('REFRESH_REUSED', 'For your security, please sign in again.');
    }
    if (new Date(found.expires_at) <= new Date())
      throw unauthenticated('TOKEN_EXPIRED', 'Your session expired. Please sign in again.');

    const rotated = await this.db.withUserTx(found.user_id, async (tx) => {
      const newTokenId = newId();
      // Atomic claim: only one concurrent request can rotate a given token.
      const claimed = await tx
        .update(refreshTokens)
        .set({ replacedBy: newTokenId, lastUsedAt: new Date() })
        .where(
          and(
            eq(refreshTokens.id, found.id),
            isNull(refreshTokens.replacedBy),
            isNull(refreshTokens.revokedAt),
          ),
        )
        .returning({
          deviceId: refreshTokens.deviceId,
          authTime: refreshTokens.authTime,
          amr: refreshTokens.amr,
        });
      const row = claimed[0];
      if (!row) return null;
      const refreshToken = opaqueToken();
      await tx.insert(refreshTokens).values({
        id: newTokenId,
        userId: found.user_id,
        familyId: found.family_id,
        tokenHash: sha256(refreshToken),
        deviceId: row.deviceId,
        authTime: row.authTime,
        amr: row.amr,
        expiresAt: this.refreshExpiry(),
      });
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, found.user_id));
      return {
        refreshToken,
        authTime: Math.floor(row.authTime.getTime() / 1000),
        amr: row.amr,
        email: u?.email ?? '',
      };
    });
    if (!rotated) {
      // Lost the race to a parallel refresh with the same token (a retried request): same grace.
      const retried = await this.graceRotation(found);
      if (retried) return this.sessionFor(found, retried);
      await this.revokeFamily(found.user_id, found.family_id, 'auth.refresh_reuse', meta);
      throw unauthenticated('REFRESH_REUSED', 'For your security, please sign in again.');
    }
    return this.sessionFor(found, rotated);
  }

  private async sessionFor(
    found: { user_id: string; family_id: string },
    rotated: { refreshToken: string; authTime: number; amr: string[]; email: string },
  ): Promise<Session> {
    const access = await this.tokens.signAccess({
      sub: found.user_id,
      sid: found.family_id,
      authTime: rotated.authTime,
      amr: rotated.amr,
    });
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: rotated.refreshToken,
      userId: found.user_id,
      email: rotated.email,
      isNewUser: false,
    };
  }

  /**
   * The token was rotated moments ago and its successor is still live: issue another token in the
   * same family (the successor stays valid in case the client did get it). Null when outside the
   * grace window or the family has been revoked.
   */
  private async graceRotation(found: {
    id: string;
    user_id: string;
    family_id: string;
    replaced_by: string | null;
  }) {
    if (!found.replaced_by || this.env.REFRESH_REUSE_GRACE_S === 0) return null;
    return this.db.withUserTx(found.user_id, async (tx) => {
      const [old] = await tx.select().from(refreshTokens).where(eq(refreshTokens.id, found.id));
      if (!old?.lastUsedAt || Date.now() - old.lastUsedAt.getTime() > this.env.REFRESH_REUSE_GRACE_S * 1000)
        return null;
      const [next] = await tx
        .select({ revokedAt: refreshTokens.revokedAt })
        .from(refreshTokens)
        .where(eq(refreshTokens.id, found.replaced_by!));
      if (!next || next.revokedAt) return null;
      const refreshToken = opaqueToken();
      await tx.insert(refreshTokens).values({
        id: newId(),
        userId: found.user_id,
        familyId: found.family_id,
        tokenHash: sha256(refreshToken),
        deviceId: old.deviceId,
        authTime: old.authTime,
        amr: old.amr,
        expiresAt: this.refreshExpiry(),
      });
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, found.user_id));
      return {
        refreshToken,
        authTime: Math.floor(old.authTime.getTime() / 1000),
        amr: old.amr,
        email: u?.email ?? '',
      };
    });
  }

  /** Revokes the session family the refresh token belongs to (must be the caller's own). */
  async logout(userId: string, token: string, meta: RequestMeta): Promise<void> {
    await this.db.withUserTx(userId, async (tx) => {
      const rows = await tx
        .select({ familyId: refreshTokens.familyId, deviceId: refreshTokens.deviceId })
        .from(refreshTokens)
        .where(and(eq(refreshTokens.userId, userId), eq(refreshTokens.tokenHash, sha256(token))));
      const familyId = rows[0]?.familyId;
      if (!familyId) return; // unknown or someone else's token: nothing to do, reveal nothing
      await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
      // A signed-out phone must not keep getting this account's notifications.
      if (rows[0]?.deviceId)
        await tx
          .update(devices)
          .set({ pushToken: null })
          .where(and(eq(devices.userId, userId), eq(devices.installId, rows[0].deviceId)));
      await this.audit.record(tx, userId, 'auth.logout', meta);
    });
  }

  private async revokeFamily(
    userId: string,
    familyId: string,
    action: 'auth.refresh_reuse',
    meta: RequestMeta,
  ) {
    await this.db.withUserTx(userId, async (tx) => {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
      await this.audit.record(tx, userId, action, meta, { familyId });
    });
  }
}
