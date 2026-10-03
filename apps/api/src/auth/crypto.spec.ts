import { normaliseEmail, opaqueToken, safeEqual, sixDigitCode } from './crypto.js';

describe('auth crypto helpers', () => {
  it('codes are always six digits, zero-padded, and vary', () => {
    const codes = Array.from({ length: 2000 }, sixDigitCode);
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(1900);
  });
  it('refresh tokens are 256-bit url-safe strings', () => {
    const t = opaqueToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(opaqueToken()).not.toBe(t);
  });
  it('safeEqual handles different lengths without throwing', () => {
    expect(safeEqual(Buffer.from('ab'), Buffer.from('ab'))).toBe(true);
    expect(safeEqual(Buffer.from('ab'), Buffer.from('abc'))).toBe(false);
  });
  it('normalises emails for identity lookup', () => {
    expect(normaliseEmail('  Bawo@Example.COM ')).toBe('bawo@example.com');
  });
});
