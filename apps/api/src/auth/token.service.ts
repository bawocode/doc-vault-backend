import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { exportJWK, generateKeyPair, importJWK, type JWK, jwtVerify, SignJWT, errors } from 'jose';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

const ISSUER = 'docvault';
const AUDIENCE = 'docvault-app';
const ALG = 'EdDSA';

export interface AccessClaims {
  sub: string; // user id
  exp?: number; // set on verify
  sid: string; // refresh-token family (session) id
  authTime: number; // epoch seconds of the interactive sign-in (re-auth checks, ADR-0006)
  amr: string[];
}

export class InvalidTokenError extends Error {
  constructor(readonly expired: boolean) {
    super(expired ? 'token expired' : 'token invalid');
  }
}

type JoseKey = Awaited<ReturnType<typeof importJWK>>;
type SigningKey = { kid: string; privateKey: JoseKey; publicKey: JoseKey };

/**
 * Access tokens: short-lived EdDSA JWTs (ADR-0006). Keys come from JWT_PRIVATE_KEYS (JWK set) with
 * JWT_ACTIVE_KID used for signing; every key in the set still verifies, which allows rotation. Outside
 * production an ephemeral key is generated per process if none is configured.
 */
@Injectable()
export class TokenService implements OnModuleInit {
  private readonly log = new Logger(TokenService.name);
  private keys = new Map<string, SigningKey>();
  private activeKid = '';

  constructor(@Inject(ENV) private readonly env: Env) {}

  async onModuleInit(): Promise<void> {
    if (this.env.JWT_PRIVATE_KEYS) {
      const jwks = JSON.parse(this.env.JWT_PRIVATE_KEYS) as JWK[];
      for (const jwk of jwks) {
        if (!jwk.kid) throw new Error('every JWT key needs a kid');
        const { d: _private, ...pub } = jwk;
        this.keys.set(jwk.kid, {
          kid: jwk.kid,
          privateKey: await importJWK(jwk, ALG),
          publicKey: await importJWK(pub, ALG),
        });
      }
      this.activeKid = this.env.JWT_ACTIVE_KID ?? '';
      if (!this.keys.has(this.activeKid)) throw new Error('JWT_ACTIVE_KID is not in JWT_PRIVATE_KEYS');
    } else {
      const { privateKey, publicKey } = await generateKeyPair(ALG, { crv: 'Ed25519' });
      this.activeKid = `ephemeral-${Date.now()}`;
      this.keys.set(this.activeKid, { kid: this.activeKid, privateKey, publicKey });
      this.log.warn('JWT_PRIVATE_KEYS not set: using an ephemeral signing key (tokens die on restart)');
    }
  }

  async signAccess(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }> {
    const key = this.keys.get(this.activeKid)!;
    const now = Math.floor(Date.now() / 1000);
    const exp = now + this.env.ACCESS_TOKEN_TTL_S;
    const token = await new SignJWT({ sid: claims.sid, auth_time: claims.authTime, amr: claims.amr })
      .setProtectedHeader({ alg: ALG, kid: key.kid, typ: 'JWT' })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .sign(key.privateKey);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(
        token,
        (header) => {
          const key = header.kid ? this.keys.get(header.kid) : undefined;
          if (!key) throw new errors.JWKSNoMatchingKey();
          return key.publicKey;
        },
        { issuer: ISSUER, audience: AUDIENCE, algorithms: [ALG] },
      );
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string')
        throw new InvalidTokenError(false);
      return {
        sub: payload.sub,
        exp: payload.exp,
        sid: payload.sid,
        authTime: Number(payload.auth_time),
        amr: Array.isArray(payload.amr) ? (payload.amr as string[]) : [],
      };
    } catch (e) {
      if (e instanceof InvalidTokenError) throw e;
      throw new InvalidTokenError(e instanceof errors.JWTExpired);
    }
  }
}

/** Generates a private JWK for JWT_PRIVATE_KEYS (used by keys.cli.ts and tests). */
export async function generateSigningJwk(kid: string): Promise<JWK> {
  const { privateKey } = await generateKeyPair(ALG, { crv: 'Ed25519', extractable: true });
  return { ...(await exportJWK(privateKey)), kid, alg: ALG, use: 'sig' };
}
