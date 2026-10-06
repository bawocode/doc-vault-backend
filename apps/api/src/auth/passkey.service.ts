import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { AuditService, type RequestMeta } from '../audit/audit.service.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { authIdentities, passkeyCredentials, users } from '../db/schema/index.js';
import { REDIS } from '../infra/infra.module.js';
import { sha256 } from './crypto.js';

const CHALLENGE_TTL_S = 300;
const invalid = () =>
  new AppError(
    HttpStatus.UNAUTHORIZED,
    'PASSKEY_INVALID',
    "That passkey didn't work. Try again or use an email code.",
  );

export interface PasskeySummary {
  id: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

/**
 * Passkeys (WebAuthn, Stage 9). Registration needs a signed-in user; sign-in uses discoverable
 * credentials (no email typed). Challenges live in Redis for 5 minutes and work once. User
 * verification (biometric or device PIN) is required. Off until PASSKEY_RP_ID is set: the relying
 * party is a domain we serve the Digital Asset Links / apple-app-site-association files from.
 */
@Injectable()
export class PasskeyService {
  private readonly origins: string[];

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.origins = (env.PASSKEY_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private get rpId(): string {
    if (!this.env.PASSKEY_RP_ID || this.origins.length === 0)
      throw new AppError(HttpStatus.NOT_FOUND, 'PROVIDER_DISABLED', 'Passkeys are not available yet.');
    return this.env.PASSKEY_RP_ID;
  }

  async registrationOptions(userId: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const rpID = this.rpId;
    const { email, existing } = await this.db.withUserTx(userId, async (tx) => {
      const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
      const creds = await tx
        .select({ credentialId: passkeyCredentials.credentialId, transports: passkeyCredentials.transports })
        .from(passkeyCredentials);
      return { email: u!.email, existing: creds };
    });
    const options = await generateRegistrationOptions({
      rpName: this.env.PASSKEY_RP_NAME,
      rpID,
      userName: email,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({
        id: c.credentialId.toString('base64url'),
        transports: c.transports,
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: CHALLENGE_TTL_S * 1000,
    });
    await this.redis.set(`dv:passkey:reg:${userId}`, options.challenge, 'EX', CHALLENGE_TTL_S);
    return options;
  }

  async register(
    userId: string,
    response: RegistrationResponseJSON,
    label: string | undefined,
    meta: RequestMeta,
  ): Promise<PasskeySummary> {
    const rpID = this.rpId;
    const challenge = await this.redis.getdel(`dv:passkey:reg:${userId}`);
    if (!challenge) throw invalid();
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origins,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      throw invalid();
    }
    if (!verified.verified) throw invalid();
    const cred = verified.registrationInfo.credential;
    const credentialId = Buffer.from(cred.id, 'base64url');
    const row = await this.db
      .withUserTx(userId, async (tx) => {
        const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
        const [r] = await tx
          .insert(passkeyCredentials)
          .values({
            id: newId(),
            userId,
            credentialId,
            publicKey: Buffer.from(cred.publicKey),
            signCount: cred.counter,
            transports: cred.transports ?? [],
            label: label?.trim().slice(0, 80) || null,
          })
          .returning();
        await tx
          .insert(authIdentities)
          .values({ id: newId(), userId, provider: 'passkey', subject: cred.id, email: u?.email ?? null })
          .onConflictDoNothing();
        await this.audit.record(tx, userId, 'auth.passkey_added', meta);
        return r!;
      })
      .catch((e: unknown) => {
        if (pgCode(e) === PG.uniqueViolation)
          throw new AppError(HttpStatus.CONFLICT, 'PASSKEY_EXISTS', 'This passkey is already saved.');
        throw e;
      });
    return toSummary(row);
  }

  /** Sign-in step 1: a challenge for any passkey on the phone (discoverable credentials). */
  async authenticationOptions(
    meta: RequestMeta,
  ): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const rpID = this.rpId;
    await this.limiter.enforce({
      key: `passkey-options:ip:${sha256(meta.ip ?? 'unknown').toString('hex')}`,
      max: 30,
      windowSeconds: 15 * 60,
    });
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      timeout: CHALLENGE_TTL_S * 1000,
    });
    const challengeId = randomUUID();
    await this.redis.set(`dv:passkey:login:${challengeId}`, options.challenge, 'EX', CHALLENGE_TTL_S);
    return { challengeId, options };
  }

  /** Sign-in step 2: returns the user the passkey belongs to (the caller issues the session). */
  async authenticate(challengeId: string, response: AuthenticationResponseJSON): Promise<string> {
    const rpID = this.rpId;
    const challenge = await this.redis.getdel(`dv:passkey:login:${challengeId}`);
    if (!challenge) throw invalid();
    const found = await this.db.withAnonymousTx(async (tx) => {
      const r = await tx.execute<{
        id: string;
        user_id: string;
        public_key: Buffer;
        sign_count: string;
        transports: string[];
      }>(sql`select * from auth_find_passkey(${Buffer.from(response.rawId, 'base64url')})`);
      return r.rows[0];
    });
    if (!found) throw invalid();
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origins,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: response.rawId,
          publicKey: new Uint8Array(found.public_key),
          counter: Number(found.sign_count),
          transports: found.transports as never,
        },
      });
    } catch {
      throw invalid(); // includes a sign counter that went backwards (a cloned authenticator)
    }
    if (!verified.verified) throw invalid();
    await this.db.withUserTx(found.user_id, (tx) =>
      tx
        .update(passkeyCredentials)
        .set({ signCount: verified.authenticationInfo.newCounter, lastUsedAt: sql`now()` })
        .where(eq(passkeyCredentials.id, found.id)),
    );
    return found.user_id;
  }

  async list(userId: string): Promise<PasskeySummary[]> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(passkeyCredentials).orderBy(passkeyCredentials.createdAt),
    );
    return rows.map(toSummary);
  }

  async remove(userId: string, id: string, meta: RequestMeta): Promise<void> {
    const removed = await this.db.withUserTx(userId, async (tx) => {
      const [r] = await tx.delete(passkeyCredentials).where(eq(passkeyCredentials.id, id)).returning();
      if (!r) return false;
      await tx
        .delete(authIdentities)
        .where(
          and(
            eq(authIdentities.provider, 'passkey'),
            eq(authIdentities.subject, r.credentialId.toString('base64url')),
          ),
        );
      await this.audit.record(tx, userId, 'auth.passkey_removed', meta);
      return true;
    });
    if (!removed)
      throw new AppError(HttpStatus.NOT_FOUND, 'PASSKEY_NOT_FOUND', 'That passkey was already removed.');
  }
}

function toSummary(r: typeof passkeyCredentials.$inferSelect): PasskeySummary {
  return {
    id: r.id,
    label: r.label,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  };
}
