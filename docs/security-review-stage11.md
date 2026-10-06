# Security review — Stage 11 (2026-10-07)

Scope: `doc-vault-backend` (NestJS API, Node workers, Python read worker, Postgres RLS, S3, BullMQ) and `doc-vault-mobile` (KMP app, Android shell). Method: a manual review against the OWASP API Security Top 10 (2023) and OWASP MASVS-L1, with each control backed by an automated test where one is possible. A Claude Security multi-agent scan was chosen as well, but it needs your confirmation to start (see Outstanding).

## Findings fixed in this stage

| # | Finding | Severity | Fix | Test |
|---|---|---|---|---|
| S11-1 | **Android share target accepted `file://` URIs.** Any app could send DocVault a share intent pointing into DocVault's own private storage; the app copied that file into the Add screen (confused deputy). | High (mobile) | Only `content://` URIs that another app grants are read; our own FileProvider is refused. | `SharedUriTest` |
| S11-2 | **No per-user rate limits** on search, upload initiation, Ask, Research, PDF, Similar, export, share-link creation and device updates (SEC-5). One account could flood the model or storage. | Medium | `@RateLimit` per user with a global guard after auth; limits are generous for people. | `hardening.int-spec` (per-user isolation, 429 with `retryAfterSeconds`) |
| S11-3 | **No security response headers** (OWASP API8). | Low | nosniff, frame `DENY`, `Referrer-Policy: no-referrer`, CSP `default-src 'none'`, CORP, HSTS, `Cache-Control: no-store` by default. | `hardening.int-spec` |
| S11-4 | **A NUL byte in an upload filename caused a 500** (Postgres text can't hold NUL), and path segments in names reached titles. | Low | Control characters are refused (400); titles take the last path segment only. Storage keys never used names. | `ingest-read.int-spec` (hostile file names) |
| S10-1 | **A lost refresh response signed the user out** (strict reuse detection; found during Stage 10). | Medium (availability) | A 30 s retry grace for a just-rotated token; reuse after that still revokes the family. | `auth.int-spec` |

**Reviewed change: keyword search runs through SECURITY DEFINER functions** (`search_chunk_hits`, `search_title_hits`, migration 0016; added for performance, see `perf/README.md`). They bypass RLS as `docvault_auth`, which can read only the search columns: ids, `user_id`, `fts_config` and the tsvectors. Each function takes the user only from `app_user_id()`, never a parameter. It returns nothing when no user is set, and only that user's rows otherwise. `search_path` is pinned, and only `docvault_app` and `docvault_worker` can execute them. Checked by the search integration suite (cross-user isolation) and by hand (another user's context gets 0 rows; no context gets 0 rows).

## Requires action at deployment (Stage 12)

| # | Item | Why | Action |
|---|---|---|---|
| D-1 | **Gotenberg must have no outbound network.** | LibreOffice can fetch remote resources a DOCX references (SSRF from the conversion host). Locally the container has egress, because the dev API runs on the host and reaches it through a published port. | Run Gotenberg on an internal network with a deny-all egress policy; only the worker and API reach it. |
| D-2 | **TLS everywhere, with HSTS.** | The headers are sent, but only take effect over HTTPS. | Terminate TLS at the edge; never serve the API over HTTP. |
| D-3 | **Secrets from a secret manager** (SEC-8): JWT keys, OTP pepper, DB roles, S3 keys, the FCM key file, the Resend key. | They're in `.env` locally. | Secret manager plus rotation runbook. |

## Decisions for you

| # | Item | Options |
|---|---|---|
| Q-1 | **On-device database is not encrypted** (document text, summaries, saved answers live in the app sandbox; tokens are in Keystore/Keychain; `allowBackup=false`). MASVS-L1 accepts sandbox storage; L2 would want encryption. | (a) Accept for v1 (sandbox + app lock). (b) SQLCipher for the local DB (+~3 MB, some CPU cost). |
| Q-2 | **The 30 s refresh-retry grace** lets a stolen refresh token replayed inside 30 s of a legitimate rotation get a session. | Keep 30 s (recommended), shorten, or 0 (strict). |

## OWASP API Security Top 10 (2023)

| Risk | Status | Evidence |
|---|---|---|
| API1 Broken object-level authorization | **Controlled** | Three layers: service scoping, Postgres RLS (FORCE) on every user table, composite `(id, user_id)` FKs. **Generated IDOR sweep** over every route with an id: another user's ids give 404 or refusal, and nothing of the owner's changes (`hardening.int-spec`). RLS-only checks in `authz.int-spec` (X-2). |
| API2 Broken authentication | **Controlled** | EdDSA access JWTs (15 min, algorithm pinned), opaque rotating refresh tokens hashed at rest with family reuse detection, email codes peppered and rate-limited, passkeys (UV required, counter checked), OIDC with nonce/aud/iss checks. Tests: `auth`, `auth-native`. |
| API3 Broken object property-level authorization | **Controlled** | `whitelist` + `forbidNonWhitelisted` validation on every body; DTOs list what a client may set (no `userId`, status or plan fields). |
| API4 Unrestricted resource consumption | **Controlled** | Per-user and per-IP limits (S11-2); body size cap (Express default 100 kB for JSON); upload ceilings (200 MB / 2,000 pages); DOCX bomb guards (entry count, total size, expansion ratio, nested archives — fuzz-tested); AI daily quotas (Ask, Research); one active export and research per user. |
| API5 Broken function-level authorization | **Controlled** | Deny-by-default global guard; `@Public` on exactly the public routes (auth start/verify/refresh, providers, passkey login, OIDC, `/s/{token}`, health, `.well-known`). The authz sweep checks every authenticated OpenAPI route rejects anonymous calls. |
| API6 Unrestricted access to sensitive business flows | **Controlled** | Delete-all needs a fresh emailed code + typed DELETE (+ device check in the app); share links are rate-limited and expire; sign-in codes rate-limited per email and IP. |
| API7 Server-side request forgery | **Partly** | Every outbound URL (AI, embeddings, JWKS, FCM, Resend, Gotenberg) comes from configuration, never from a request. Remaining: DOCX remote references through Gotenberg (D-1). |
| API8 Security misconfiguration | **Controlled** | Headers (S11-3), `x-powered-by` off, CORS off (mobile-only API), error envelope never echoes input or stack traces, `trust proxy` configured. |
| API9 Improper inventory management | **Controlled** | One OpenAPI document generated from code and contract-tested against fixtures (backend and mobile); no versionless or debug routes. |
| API10 Unsafe consumption of APIs | **Controlled** | Model output is untrusted: citation markers verified, strict mode, numbers guard, JSON schema for structured output, prompt-injection eval (2/2). OIDC/JWKS responses verified by signature. |

## OWASP MASVS-L1 (mobile)

| Area | Status | Evidence |
|---|---|---|
| STORAGE | **Pass, with Q-1** | Tokens in Android Keystore (AES-GCM) / iOS Keychain; `allowBackup=false`; sign-out and delete-all wipe local data; share cache replaced on each share; captured photos deleted after staging. |
| CRYPTO | **Pass** | Platform keystores only; no custom crypto. |
| AUTH | **Pass** | Server-side sessions; refresh rotation; app lock (biometric/device credential) gates the UI; destructive actions need re-auth. |
| NETWORK | **Pass** | HTTPS only in release (cleartext allowed only in debug, only to the emulator host); no HTTP logging; no certificate pinning by design (security-architecture §11). |
| PLATFORM | **Pass after S11-1** | Exported: launcher activity (share filter validated by S11-1), no other exported components; FileProvider limited to `cache/share`; notification extras carry ids only (the server authorizes). |
| CODE | **Pass** | Dependencies from Maven Central/Google; no WebView; no dynamic code loading. |
| RESILIENCE | Not in L1 | — |
| PRIVACY | **Pass** | Export, delete-all, shared-link control, notification titles switch; no analytics SDKs. |

## Outstanding
- The Claude Security scan (needs your go-ahead: "Run the Claude Security scan on both repos; I understand it may take a while and use a lot of tokens.").
- D-1 to D-3 at deployment; Q-1 and Q-2 are your calls.
- iOS-specific review once the iOS app can be built and run.
