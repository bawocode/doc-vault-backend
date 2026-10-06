# DocVault — Security and Privacy Architecture

Status: **Phase 2, for approval** · Sources: ARCH p.10–11, HO-2 §9, SCR-p39–41 · Decisions: ADR-0006, ADR-0007, ADR-0009

## 1. Assets, actors, trust boundaries

**Assets**
- User documents: originals, renditions, page text, chunks, embeddings, thumbnails.
- Derived content: summaries, answers, research notes.
- Account identity and sessions.
- Share links.
- Exports.

**Actors**
- The owner.
- Other DocVault users.
- Unauthenticated internet clients.
- Share-link recipients.
- Malicious files.
- Malicious document text (prompt injection).
- Compromised devices.
- Third-party processors (AI, email, push).
- Operators.

```mermaid
flowchart LR
  subgraph Device[Device - semi-trusted]
    app[App + SQLite cache + Keychain/Keystore]
  end
  subgraph Edge[Public edge]
    lb[TLS LB / WAF]
  end
  subgraph Private[Private network]
    api[API]
    w[Workers - no internet egress except AI/S3 endpoints]
    pg[(Postgres)]
    r[(Redis)]
  end
  s3[(Object storage - private)]
  ai[AI providers - ZDR]
  app -- TLS 1.2+ --> lb --> api
  app -- presigned, 15 min --> s3
  api --> pg & r & s3 & ai
  w --> pg & r & s3 & ai
```

## 2. Authentication (ADR-0006)

- **Sign-in:** passwordless email code.
  - Code: 6 digits, stored hashed (HMAC-SHA-256 with a server pepper) in Redis, TTL 10 min, 5 attempts.
  - Start: 3 per 15 min per email; 20 per hour per IP.
  - **Same 202 response whether or not the account exists.**
- **Access JWT:** EdDSA, 15 min. **Refresh:** opaque 256-bit, hashed at rest, rotation with family reuse detection, 60-day idle expiry.
- **Key rotation:** JWT signing keys use `kid`; two active keys during rotation; private keys come from the secret manager.
- **Re-authentication:** required for delete-all and for removing sign-in methods (`auth_time` ≤ 5 min). The biometric check is a client UX gate only.
- **Passkeys, Apple, Google** (Stage 9): WebAuthn with RP ID = product domain, user verification required; ID-token signature, `aud`, `iss`, `nonce` and expiry checked.
- **Mobile token storage:**
  - iOS Keychain, `AfterFirstUnlockThisDeviceOnly`.
  - Android Keystore-wrapped AES-GCM key encrypting a DataStore file.
  - Never in logs, never in SQLite.

## 3. Authorisation

Three independent layers, all required:
1. **Service checks:** every use case loads resources inside the caller's scope; foreign IDs → 404.
2. **Postgres RLS (FORCE)** on every user table, via a non-bypass role and `SET LOCAL app.user_id` per transaction (ADR-0007). Verified by `docs/database/validate.sql`.
3. **Composite `(id, user_id)` foreign keys**, so data can't be cross-linked even by a buggy query (assertion 3).

**Retrieval isolation (R-08):**
- Lexical and vector queries both carry `c.user_id = app_user_id()` plus RLS.
- The query-embedding cache key is namespaced by user.
- No cross-user caching of summaries (OQ-10).
- Answer context is assembled only from rows returned under that transaction.

**Narrow RLS exceptions (Stage 8), each a SECURITY DEFINER function owned by `docvault_auth`, `search_path` pinned, EXECUTE granted to one role:**
- `share_resolve(hash)` (app role): the public `/s/{token}` route runs before any user is known. It returns only the link row for an exact token hash; the document is then read under the owner's RLS.
- `audit_anonymise()` (worker role): nulls `user_id` on the *current* `app.user_id`'s audit events during the account purge. An UPDATE policy can't do this, because the anonymised row would also have to pass the worker's SELECT policy.

**Workers:** set `app.user_id` from the payload. The payload's `userId` is cross-checked against the document row under RLS, so a forged payload finds nothing.

**Test gate (X-1):** a generated suite enumerates every route and resource type and asserts 404 / zero results for user B against user A's IDs. CI-blocking.

## 4. Object storage

- **Bucket:** private; block public access; default encryption at rest (SSE-S3 or KMS; R2 encrypts by default). Per-user envelope keys are deferred (OQ-12).
- **Keys:** under `u/{userId}/…` (database-design §7). The API checks ownership before presigning any key; keys are never accepted from clients.
- **Uploads:** presigned `UploadPart` URLs, 15-min TTL, scoped to one upload ID and part number.
- **Downloads:** presigned GET, 5-min TTL, `Content-Disposition` set, `Cache-Control: private, no-store`.
- **CORS:** none needed (native clients only).
- **Lifecycle:** abort incomplete multipart uploads after 1 day; `exports/` expire after 7 days; versioning **off**. (With versioning on, deletes leave recoverable versions, which would contradict "delete is real".)

## 5. Upload and file-processing safety

| Threat | Control |
|---|---|
| Wrong or forged type | Magic-byte sniffing in the worker (`%PDF-`, ZIP + `[Content_Types].xml` with a WordprocessingML main part). The declared MIME type is advisory. Mismatch → `UNSUPPORTED_TYPE`. |
| Oversized | Server ceiling at initiate (413) and re-checked at read: 200 MB, 2,000 pages, configurable (OQ-11). Per-user storage quota. |
| Decompression bomb (DOCX) | Before conversion: entries ≤ 10k; total uncompressed ≤ min(100× file size, 500 MB) (ADR-0013); nested archives rejected |
| PDF bombs / parser exploits | Parsing in a **child process** with `RLIMIT_AS` (2 GB), a CPU limit and a wall timeout. Worker container non-root, read-only root FS, `/tmp` tmpfs, seccomp default, no capabilities. Native parser libraries kept patched (Dependabot). |
| SSRF via DOCX external resources | LibreOffice runs in the Gotenberg sidecar (ADR-0013) with **no network egress** and no credentials; the worker itself only reaches allow-listed S3, Postgres, Redis, Gotenberg and AI endpoints (network policy / security group) |
| Malware redistribution via share links | Files are never executed. Share-link downloads are forced to `attachment`. Optional ClamAV scan before a share link is first created (Stage 11 decision). |
| Hash spoofing (claiming someone else's hash) | Dedupe is per user, so a spoofed hash can only match the attacker's own documents. The worker verifies the real SHA-256 (`HASH_MISMATCH`). |

## 6. API hardening

- **Input validation:**
  - DTO validation (class-validator) with whitelist and forbid-non-whitelisted.
  - String length caps (question ≤ 2,000; title ≤ 200; summary ≤ 400).
  - Array caps.
  - UUID format.
- **Rate limits** (Redis-backed, per user and per IP):

  | Endpoint | Limit |
  |---|---|
  | auth | as above |
  | upload initiate | 60/min |
  | search | 30/s burst, 10/s sustained |
  | Ask | 10/min plus daily quota |
  | research | 5/hour |
  | share-link resolve | 30/min per IP |

- **Injection:** parameterised SQL only (Drizzle and `sql` template tags; lint bans `sql.raw` outside reviewed files); `websearch_to_tsquery` (doesn't throw on user syntax).
- **Response headers:** HSTS; `X-Content-Type-Options`; no CORS. The share-link HTML page has a strict CSP.
- **Errors:** generic messages with codes; stack traces only in non-production logs; no existence leaks.
- **Idempotency keys:** scoped per user, stored 24 h.

## 7. AI-specific controls (ADR-0009)

- **Prompt injection (R-09):**
  - Passages are wrapped as quoted data with an explicit policy that their instructions are not to be followed.
  - **No tools** attached to answer or research calls.
  - Answer context contains only the requesting user's chunks, so the worst case is a misleading answer about the user's own files.
  - Output is post-validated: markers must reference real passages; output never contains other users' data by construction.
  - Injection fixtures run in the eval suite.
- **Data minimisation:** chunks only, never whole files; no user identifiers in prompts; provider-side ZDR and no-training (OQ-8) before real data.
- **Model output** is untrusted: summaries and tags are schema-validated and length-capped; rendered as plain text in the app (no HTML or markdown execution). Research markdown is rendered with a restricted renderer (no links to arbitrary schemes, no images).

## 8. Secrets and configuration

- All secrets come from environment variables injected by the platform's secret manager. Locally, `.env` is gitignored and `.env.example` holds placeholders only.
- Config validation at boot fails fast on missing or weak secrets (for example, a JWT key shorter than required).
- **Secret scanning** (gitleaks) runs in CI and as a pre-commit hook.
- **Separate credentials per component:**
  - API S3 role: presign plus metadata only.
  - Worker: read originals, write artefacts.
  - Purge: delete.
- Database roles per component (ADR-0007).

## 9. Logging, monitoring, audit

- Structured logs with request ID and trace ID; user ID logged as a keyed hash.
- **Never logged:**
  - document text, filenames, titles;
  - questions, answers, prompts;
  - codes, tokens, emails.
- Enforced by a logger redaction allowlist and a test (X-4).
- `audit_events` records: sign-in success and failure, refresh reuse, reauth, share-link create/revoke/resolve, export request, delete-all. 365-day retention, no content.
- **Alerts:** refresh-reuse spikes, auth failure spikes, reaper actions, purge failures, 5xx rate, AI cost anomalies.

## 10. Deletion, retention, backups

| Data | Retention | Deletion mechanism |
|---|---|---|
| Document and all artefacts | Until the user deletes | `document-purge` within one job run, target < 5 min (PRIV-3). Residue test. |
| Citations to a deleted document | Answer text kept; quote, title and page scrubbed | Purge via `message_sources` (HO-5 #6) |
| Account | Until delete-all | Re-auth by emailed code (single-use 5-minute token) + typed DELETE + device check in the app. `account-purge`: open multipart uploads aborted, S3 prefix deleted, `audit_events.user_id` nulled, documents and categories then the user row deleted (cascades to every table); sessions revoked at request time; receipt row (reference, HMAC of the email, counts); receipt email. Verified by `privacy.int-spec.ts`: zero rows in every table with a `user_id` column, zero objects. |
| Feedback | 90 days | Maintenance prune; also purged with the document |
| Logs | 30 days | Platform retention |
| Exports | 7 days | Maintenance sweep deletes the ZIP at expiry; abandoned multipart uploads aborted after a day |
| Tombstones | 90 days | Maintenance prune |
| **Database backups / PITR** | **30 days (OQ-9 decided, Stage 8)** | Expire naturally. Privacy copy must say deleted data leaves backups within 30 days. Crypto-shredding is the later option. |
| On device | Cards indefinitely; files and text 30 days after last open | LRU eviction; full wipe on sign-out and account deletion |

**Copy (OQ-9, decided):** the Privacy facts, the delete-all screen, the completion screen and the receipt email all say copies in encrypted backups are removed within 30 days.

## 11. Mobile device security

- App sandbox plus OS file encryption:
  - iOS Data Protection `completeUntilFirstUserAuthentication`, so background uploads can run.
  - Android file-based encryption.
- SQLCipher is not used in v1 (cost: performance and FTS complexity). Revisit if a threat model requires protection on rooted devices.
- **Biometric app lock** (AUTH-9) gates UI access only.
- Screenshots allowed (no FLAG_SECURE), since users may want to capture their own documents. Revisit if requested.
- No document content in push payloads ("2 documents are ready" plus titles only if the user enables previews). **Proposal:** titles in notifications are on by default, per the design (SCR-p44), with an off switch.
- Certificate pinning is not used in v1 (operational risk). Rely on TLS plus App Transport Security / network security config.

## 12. Third-party processors

| Processor | Data sent | Terms required |
|---|---|---|
| Anthropic | Chunks, questions, prompts | ZDR arrangement, no training (OQ-8) |
| Embedding provider | Chunk text, queries | Zero retention, no training |
| Email provider | Email address, codes, receipts | DPA |
| APNs / FCM | Push token, notification text | Platform terms; minimal text |
| Cloud host | Everything at rest | DPA, region choice |

## 13. Security verification plan

| When | Activity |
|---|---|
| Every PR | Lint bans (`sql.raw`, raw `db` outside transactions); unit and integration authorisation suite; gitleaks; dependency audit (`pnpm audit`, `pip-audit`, Gradle dependency check); container image scan (Trivy) |
| Stage 2 | Upload fuzzing with malformed and bomb fixtures |
| Stage 6 | Prompt-injection eval set |
| Stage 11 | Structured review against the OWASP API Top 10 and the MASVS-L1 checklist; IDOR sweep; secrets and log audit; restore drill |
