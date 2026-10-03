import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const sha256 = (input: string | Buffer): Buffer => createHash('sha256').update(input).digest();

export const hmac = (key: string, input: string): Buffer => createHmac('sha256', key).update(input).digest();

/** Constant-time comparison for secrets of equal length. */
export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Uniformly random 6-digit code, zero-padded ("004213"). */
export const sixDigitCode = (): string => randomInt(0, 1_000_000).toString().padStart(6, '0');

/** 256-bit opaque refresh token, URL-safe. Only its SHA-256 is stored. */
export const opaqueToken = (): string => randomBytes(32).toString('base64url');

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();
