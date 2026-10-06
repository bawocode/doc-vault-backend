import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { AppError } from '../common/error-envelope.filter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export type OidcProvider = 'google' | 'apple';

export interface VerifiedIdentity {
  provider: OidcProvider;
  subject: string;
  /** Present and verified, or null (Apple sends the email only on the first sign-in). */
  email: string | null;
}

interface ProviderConfig {
  issuers: string[];
  audiences: string[];
  jwks: JWTVerifyGetKey;
  /** Apple puts sha256(rawNonce) in the token; Google puts the nonce itself. */
  hashedNonce: boolean;
}

const invalid = () =>
  new AppError(HttpStatus.UNAUTHORIZED, 'ID_TOKEN_INVALID', "We couldn't confirm that sign-in. Try again.");

/**
 * Verifies Google / Apple ID tokens from the phone's native sign-in (Stage 9): signature against the
 * provider's published keys, issuer, audience (our client ids), expiry, nonce and a verified email.
 * A provider with no client ids configured is switched off.
 */
@Injectable()
export class OidcVerifier {
  private readonly providers = new Map<OidcProvider, ProviderConfig>();

  constructor(@Inject(ENV) env: Env) {
    const ids = (v?: string) =>
      (v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const google = ids(env.GOOGLE_CLIENT_IDS);
    if (google.length)
      this.providers.set('google', {
        issuers: ['https://accounts.google.com', 'accounts.google.com'],
        audiences: google,
        jwks: createRemoteJWKSet(new URL(env.GOOGLE_JWKS_URL)),
        hashedNonce: false,
      });
    const apple = ids(env.APPLE_CLIENT_IDS);
    if (apple.length)
      this.providers.set('apple', {
        issuers: ['https://appleid.apple.com'],
        audiences: apple,
        jwks: createRemoteJWKSet(new URL(env.APPLE_JWKS_URL)),
        hashedNonce: true,
      });
  }

  enabled(provider: OidcProvider): boolean {
    return this.providers.has(provider);
  }

  async verify(provider: OidcProvider, idToken: string, nonce: string): Promise<VerifiedIdentity> {
    const cfg = this.providers.get(provider);
    if (!cfg)
      throw new AppError(
        HttpStatus.NOT_FOUND,
        'PROVIDER_DISABLED',
        'This sign-in method is not available yet.',
      );
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, cfg.jwks, {
        issuer: cfg.issuers,
        audience: cfg.audiences,
        algorithms: ['RS256', 'ES256'],
        clockTolerance: 60,
      }));
    } catch {
      throw invalid();
    }
    const expectedNonce = cfg.hashedNonce ? createHash('sha256').update(nonce).digest('hex') : nonce;
    if (typeof payload.sub !== 'string' || payload.nonce !== expectedNonce) throw invalid();
    const verified = payload.email_verified === true || payload.email_verified === 'true';
    const email = typeof payload.email === 'string' && verified ? payload.email.toLowerCase() : null;
    return { provider, subject: payload.sub, email };
  }
}
