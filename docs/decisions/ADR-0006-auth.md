# ADR-0006 · Passwordless in-house authentication

**Status:** Accepted (2026-10-03, OQ-4) · **Sources:** ARCH p.12, SCR-p6–8, C-2 · Details: `docs/security-architecture.md` §2

## Context

ARCH specifies email + passkeys + Apple/Google. The design's error screen shows a password field. We chose passwordless, built in-house.

## Decision

**Email one-time code (Stage 1)**
- `POST /v1/auth/email/start` always returns 202, whether or not the account exists (no enumeration).
- A 6-digit code is stored hashed in Redis:
  - TTL 10 minutes;
  - at most 5 verify attempts;
  - at most 3 starts per email per 15 minutes, plus per-IP limits.
- Verify signs the user in, or creates the account on first verify. This matches SCR-p7: "We'll check whether you already have an account and take you to the right place."

**Tokens**
- **Access token:** JWT signed with EdDSA (Ed25519) using `jose`. 15-minute TTL. Claims: `sub`, `sid`, `iat`, `exp`, `amr`. The key ID (`kid`) supports rotation.
- **Refresh token:** opaque, 256-bit random, stored as SHA-256.
  - Rotated on every use within a token family.
  - Reuse of a rotated token revokes the whole family and signals compromise.
  - 60-day idle expiry.

**Re-authentication**
- Destructive server actions (delete all, removing a sign-in method) require `auth_time` within 5 minutes.
- Otherwise the client calls `POST /v1/auth/reauth`: email code now, passkey from Stage 9.
- The biometric prompt before delete-all is a **client-side UX gate**, not a server control.

**Stage 9 additions**
- **Passkeys:** WebAuthn via `@simplewebauthn/server`, using Android Credential Manager and iOS `ASAuthorization`. Requires a domain with `apple-app-site-association` and `assetlinks.json` (OQ-16).
- **Sign in with Apple and Google:** ID-token verification against the provider's JWKS (audience, issuer, nonce). Identities are linked by verified email only after an explicit confirmation step, to prevent takeover by an unverified email claim.

**Mobile storage**
- Tokens are stored in Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, so background uploads can refresh) or a Keystore-wrapped encrypted store.
- A single-flight refresh runs on 401.

**Copy change:** the SCR-p8 copy ("email or password doesn't match") becomes "That code didn't work. Check the latest email or send a new code."

## Consequences

**Benefits**
- No password storage, resets or breach-reuse risk.
- Works locally with Mailpit.

**Costs**
- Depends on email deliverability until passkeys ship.
- We own WebAuthn correctness. Mitigated by using a mature library and the test vectors.

## Alternatives

- **Email + password.** Literal reading of SCR-p8.
- **Managed IdP** (Auth0, Clerk, Cognito, Supabase). Faster social sign-in and passkeys, but recurring cost, lock-in and an additional data processor.

## Stage 1 implementation notes (2026-10-03)

- **Code-entry screen (design proposal).** The design has no code screen, because it assumed passwords. The app adds "Check your email", derived from the SignIn-Error frame (SCR-p8):
  - code field with one-time-code autofill;
  - auto-submit at 6 digits;
  - error banner;
  - "Send a new code" with a 30 s cooldown;
  - "Use a different email".

  Needs design review.
- **Copy change:** SCR-p8's "email or password doesn't match" becomes "That code didn't work. Check the latest email or send a new code."
- **Hidden until Stage 9:** Apple, Google and passkey buttons (SCR-p6/p7). Terms and Privacy are plain text until the legal pages exist.
- **Logout and access tokens:** access JWTs are stateless for their 15 minutes; logout revokes the refresh family, so a leaked access token works until it expires.
