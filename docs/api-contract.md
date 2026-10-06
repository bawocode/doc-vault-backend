# DocVault — API Contract (v1)

Status: **Phase 2, for approval**

**Machine-readable parts**
- `packages/contracts/schemas/` (JSON Schema): queue payloads, the `/v1/events` stream and the Ask stream.
- The REST OpenAPI spec is generated **code-first** from NestJS DTOs starting in Stage 1, committed as `packages/contracts/openapi.json` (JSON: no YAML dependency; `pnpm --filter @docvault/api openapi`).
- CI fails if the generated spec differs from the committed one, or if the Kotlin DTO contract tests break.

**This document** defines the surface, the rules and the error cases that the generated spec must match. No endpoint exists for out-of-scope features (B-1).

## 1. Conventions

| Topic | Rule |
|---|---|
| Base | `https://api.<domain>/v1`; JSON UTF-8; camelCase; `null` for absent optional values |
| Auth | `Authorization: Bearer <access JWT>` on everything except `/health/*`, `/v1/auth/{email/start,email/verify,refresh}` and `GET /s/{token}` |
| Authorisation | Every resource is looked up **inside the user's RLS transaction**. Another user's ID returns **404** (never 403, so existence never leaks). |
| IDs | UUID strings. `documentId` is client-generated UUIDv7 at upload. |
| Pagination | Cursor based: `?cursor=&limit=` (default 50, max 200) → `{ items, nextCursor }` |
| Idempotency | `Idempotency-Key: <uuid>` accepted on all unsafe POSTs. Responses are cached per (user, key) for 24 h. Uploads and messages are also naturally idempotent on their client IDs. |
| Time | ISO-8601 UTC strings |
| Versioning | URL major version. Additive changes are allowed within v1. The mobile app sends `X-App-Version`; the server may return `426 APP_UPDATE_REQUIRED`. |
| Rate limits | `429` with `Retry-After`, plus `RateLimit-*` headers |
| Request ID | `X-Request-Id` is echoed on every response and included in the error body |

### Error envelope

```json
{ "error": { "code": "DOCUMENT_NOT_FOUND", "message": "Plain-language message safe to show", "details": { "field": "title" }, "requestId": "01J…" } }
```

| HTTP | Codes (non-exhaustive) |
|---|---|
| 400 | `VALIDATION_FAILED` (details: `fields[] {path, code}`), `UNSUPPORTED_SCOPE` |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `REFRESH_REUSED` |
| 403 | `REAUTH_REQUIRED` (destructive actions), `QUOTA_EXCEEDED_STORAGE` |
| 404 | `*_NOT_FOUND` |
| 409 | `CONFLICT_STATE` (for example, retrying a document that isn't failed), `CATEGORY_NAME_TAKEN`, `CATEGORY_DEPTH` |
| 410 | `SYNC_RESET`, `LINK_EXPIRED` |
| 413 | `FILE_TOO_LARGE` (server ceiling, OQ-11) |
| 422 | `UPLOAD_INCOMPLETE`, `INVALID_PART` |
| 426 | `APP_UPDATE_REQUIRED` |
| 429 | `RATE_LIMITED`, `QUOTA_EXCEEDED` (AI daily limits) |
| 503 | `DEPENDENCY_UNAVAILABLE` (readiness), `AI_UNAVAILABLE` |

## 2. Endpoints

**Legend:** 🔒 = authenticated · ↻ = idempotent · **Stage** = when it ships.

### Health

| Method | Path | Notes | Stage |
|---|---|---|---|
| GET | `/health/live` | Process up | 0 |
| GET | `/health/ready` | DB, Redis, S3 reachable → 200, else 503 with the failing component (no secrets) | 0 |

### Auth and account

| Method | Path | Request → Response | Notes | Stage |
|---|---|---|---|---|
| POST | `/v1/auth/email/start` | `{email}` → **202** `{}` | Always 202; rate limited per email and IP; code sent if allowed | 1 |
| POST | `/v1/auth/email/verify` | `{email, code, device:{id, platform, appVersion}}` → `{accessToken, accessTokenExpiresAt, refreshToken, user, isNewUser}` | Creates the account and seeds the 4 sample categories on first verify. 400 `CODE_INVALID` with attempts remaining; 410 `CODE_EXPIRED`. | 1 |
| POST | `/v1/auth/refresh` | `{refreshToken}` → same token pair | Rotation; reuse → 401 `REFRESH_REUSED` and the token family is revoked | 1 |
| POST | `/v1/auth/logout` 🔒 | `{refreshToken}` → 204 | Revokes the token family | 1 |
| POST | `/v1/auth/reauth/start` 🔒 · `/v1/auth/reauth/verify` 🔒 | start → **202** (code emailed; 3 per 15 min); verify `{code}` → `{reauthToken, expiresAt}` (5 min, single use) | Required by `POST /v1/account/delete` and identity removal | 8 |
| GET | `/v1/auth/providers` | → `{methods: ["email", "passkey"?, "google"?, "apple"?]}` | The app shows only methods switched on here | 9 |
| POST | `/v1/auth/passkey/login/options` · `/login/verify` | options → `{challengeId, options (PublicKeyCredentialRequestOptionsJSON)}`; verify `{challengeId, response (AuthenticationResponseJSON), device}` → token pair | Discoverable credentials (no email typed); challenge single-use, 5 min; user verification required; a sign counter that goes backwards → 401 `PASSKEY_INVALID`. Off (404 `PROVIDER_DISABLED`) until `PASSKEY_RP_ID`/`PASSKEY_ORIGINS` are set. | 9 |
| POST | `/v1/auth/passkey/register/options` 🔒 · `/register/verify` 🔒 | creation options; verify `{response (RegistrationResponseJSON), label?}` → **201** `{id, label, createdAt, lastUsedAt}` | | 9 |
| GET · DELETE | `/v1/auth/passkeys` 🔒 · `/v1/auth/passkeys/{id}` 🔒 | `{items}` · 204 | Email code always remains, so removing a passkey never locks anyone out | 9 |
| POST | `/v1/auth/apple` · `/v1/auth/google` | `{idToken, nonce, device}` → token pair | Token checked against the provider's keys, issuer, our client ids, expiry and nonce (Apple: sha256 of the raw nonce). A verified email that matches an account links to it; unverified → 400 `EMAIL_REQUIRED`. Bad token → 401 `ID_TOKEN_INVALID`. Off until client ids are set. | 9 |
| GET | `/v1/me` 🔒 | → `{id, email, displayName, plan, storageUsedBytes, storageQuotaBytes, documentCount, researchNoteCount, signInMethods[], settings}` | Profile (SCR-p38) | 1 |
| PATCH | `/v1/me` 🔒 | `{displayName?, settings?{notifications:{documentReady, researchFinished, showTitles}}}` | `showTitles` (Stage 9): document titles in notification text, default on | 1 |
| POST | `/v1/account/delete` 🔒 | `{confirm:"DELETE", reauthToken}` → **202** `{reference}`; no or used token → 403 `REAUTH_REQUIRED` | Account purge job (PRIV-4). Sessions end at once; sign-in during the purge → 403 `ACCOUNT_DELETING`. POST rather than DELETE-with-body, which some proxies drop (Stage 8). | 8 |
| PUT | `/v1/devices/{installId}` 🔒 ↻ | `{platform, pushToken? (null clears), appVersion?}` → 204 | Rows are per user (the same install id under another account is a separate row). Logout clears the session device's token. | 9 |
| DELETE | `/v1/me/identities/{id}` 🔒 | — | Not built: passkeys are removed via `/v1/auth/passkeys/{id}`; Google/Apple unlinking waits for a design need | — |

### Uploads

| Method | Path | Request → Response | Notes | Stage |
|---|---|---|---|---|
| POST | `/v1/uploads` 🔒 ↻ (on `documentId`) | `{documentId, filename, mimeType, sizeBytes, sha256 (hex), pageCount?, title?, categoryIds?[]}` → **201** `{status:"upload", uploadId, partSize, partCount, parts:[{partNumber, url, expiresAt}]}` · **200** `{status:"duplicate", documentId, linkedCategoryIds[]}` | Quota check (403); size ceiling (413); first 20 part URLs. Files ≤ 5 MiB are a 1-part upload (S3 allows the last part to be smaller). Unsupported types upload the same way and are stored without processing. | 2 |
| GET | `/v1/uploads/{uploadId}` 🔒 | → `{status, partSize, partCount, completedParts:[n…]}` | Resume after app kill | 2 |
| POST | `/v1/uploads/{uploadId}/parts` 🔒 | `{partNumbers:[…≤50]}` → `{parts:[{partNumber, url, expiresAt}]}` | URL TTL 15 min | 2 |
| POST | `/v1/uploads/{uploadId}/complete` 🔒 ↻ | `{}` → `{document}` | Server-side `ListParts` (the client doesn't send ETags); 422 `UPLOAD_INCOMPLETE` lists missing parts | 2 |
| DELETE | `/v1/uploads/{uploadId}` 🔒 | → 204 | Abort; removes the document (tombstone) | 2 |

### Documents

| Method | Path | Request → Response | Notes | Stage |
|---|---|---|---|---|
| GET | `/v1/documents/{id}` 🔒 | → `Document` (below) plus `keyPoints` (≤5) plus `processing:{stages:[{stage, status, startedAt, finishedAt, note?}]}` | Detail, viewer summary sheet, processing sheet (SCR-p44) | 2 |
| PATCH | `/v1/documents/{id}` 🔒 | `{title?, summary?, keyPoints?[{text, page?}]}` | Sets `user_edited` flags (CARD-5) | 2 / 4 |
| PUT | `/v1/documents/{id}/categories` 🔒 ↻ | `{categoryIds:[…]}` | Set-replace (SCR-p36 "Save in 2 categories") | 2 |
| POST | `/v1/documents/{id}/tags` 🔒 | `{name}` → `Tag` | User tag, confirmed | 4 |
| DELETE | `/v1/documents/{id}/tags/{tagId}` 🔒 | — | — | 4 |
| POST | `/v1/documents/{id}/suggestion` 🔒 ↻ | `{action:"accept"\|"skip"\|"change", categoryIds?[], keepTagIds?[]}` | accept: suggested category + all suggested tags confirmed. skip: never re-prompt. change: categories set and tags per `keepTagIds`. | 4 |
| POST | `/v1/documents/{id}/retry` 🔒 | → 202 `{document}` | Only when `status=failed`; re-runs `failure_stage` only (409 otherwise) | 2 |
| POST | `/v1/documents/{id}/keep-file-only` 🔒 | → `{document}` | Failed read → `ready` with `not_applicable` (DS-4 "Keep file only") | 2 |
| DELETE | `/v1/documents/{id}` 🔒 ↻ | → **202** | `status=deleting`; purge job (PRIV-3) | 2 |
| POST | `/v1/documents/bulk` 🔒 ↻ | `{action:"delete"\|"setCategories"\|"addCategory", documentIds[≤200], categoryIds?}` → `{results:[{id, ok, error?}]}` | Select mode (LIB-8) | 4 |
| GET | `/v1/documents/{id}/file` 🔒 | → `{viewUrl, originalUrl, layoutUrl, expiresAt, viewSizeBytes, layoutVersion}` | Signed GET URLs, 5 min. `viewUrl` = rendition for DOCX, original for PDF. | 3 |
| GET | `/v1/documents/{id}/thumbnail?size=s\|m\|l` 🔒 | → **302** to a signed URL | Cached on device | 2 |
| POST | `/v1/documents/{id}/opened` 🔒 | → 204 | Sets `last_opened_at` (recency tie-break, Profile cache) | 3 |
| GET | `/v1/documents/{id}/similar` 🔒 | → `SimilarListDto` (see Research) | Document-vector ranking (P3, OQ-20) | 10 |

**`Document` (card) payload**, also used in sync:

```json
{ "id": "…", "title": "Home Insurance Policy", "titleSource": "ai", "originalFilename": "policy.pdf",
  "fileType": "pdf", "mimeType": "application/pdf", "sizeBytes": 1834221, "pageCount": 12, "language": "en",
  "status": "ready", "stage": "done", "failure": null,
  "ocr": false, "summary": "Buildings and contents cover …", "keyPoints": [{"text": "Excess of ₦250,000 …", "page": 3}],
  "docType": "insurance policy", "summaryStatus": "done", "indexStatus": "done",
  "categoryIds": ["…"], "tags": [{"id": "…", "name": "excess", "source": "ai", "confirmed": false}],
  "suggestion": {"state": "pending", "categoryId": "…", "categoryName": "Finance"},
  "userEdited": {"title": false, "summary": false, "keyPoints": false},
  "thumbnailVersion": 1, "createdAt": "…", "updatedAt": "…", "readyAt": "…", "lastOpenedAt": null }
```

`failure` is `{stage, code}` when set. The message text is produced client-side from `code`, so the copy stays in the app's string tables and is localisable.

### Categories and tags

| Method | Path | Notes | Stage |
|---|---|---|---|
| GET | `/v1/categories` 🔒 | `{items:[{id, name, colorKey, iconKey, parentId, sortOrder, documentCount}]}` (also via sync) | 1 |
| POST | `/v1/categories` 🔒 | `{name, colorKey, iconKey, parentId?}`; 409 `CATEGORY_NAME_TAKEN` / `CATEGORY_DEPTH` | 1 |
| PATCH | `/v1/categories/{id}` 🔒 | `{name?, colorKey?, iconKey?, parentId?}` | 1 |
| DELETE | `/v1/categories/{id}` 🔒 | Documents are kept (links removed); children are deleted too unless moved first (the client offers to merge) | 1 |
| POST | `/v1/categories/{id}/merge` 🔒 | `{intoCategoryId}`: moves links, deletes the source | 4 |
| PUT | `/v1/categories/order` 🔒 | `{ids:[…]}`: full order within each parent | 4 |
| GET | `/v1/tags?query=` 🔒 | Autocomplete, top 20 | 4 |

### Sync and events

| Method | Path | Notes | Stage |
|---|---|---|---|
| GET | `/v1/sync?cursor=&limit=500` 🔒 | `{documents[], categories[], researchNotes[], tombstones:[{entity, id}], nextCursor, hasMore}`. No cursor = full sync. 410 `SYNC_RESET` if the cursor is older than 90 days (ADR-0008). | 2 |
| GET | `/v1/events` 🔒 | `text/event-stream`. Events per `schemas/events.schema.json`: `sync`, `document.progress`, `research.progress`, `export.progress`, plus a `: ping` comment every 15 s. The stream closes when the token expires; the client reconnects. | 2 |

### Search

| Method | Path | Request → Response | Stage |
|---|---|---|---|
| GET | `/v1/search/lexical` 🔒 | `?q=&categoryIds=&tagIds=&types=pdf,docx,scanned&addedFrom=&addedTo=&scope=documents\|notes\|all&limit=20` → `{items: SearchHit[], total}` | 3 |
| GET | `/v1/search/semantic` 🔒 | Same filters plus `exclude=id,id` → `{items: SearchHit[] (with relatedLabel), degraded: boolean}` | 5 |

```json
// SearchHit
{ "kind": "document", "documentId": "…", "score": 0.82,
  "match": { "page": 7, "headingPath": ["4. Termination"], "snippet": "…either party may end this agreement by giving 30 days' written notice…",
             "highlights": [[52, 66]], "chunkId": "…", "charRange": [1180, 1420] },
  "relatedLabel": null }
```

- `match` is `null` when only the title matched (no passage to show).
- `highlights` are `[start, end)` offsets into `snippet`.
- `charRange` is in page-text offsets, used by the viewer highlight (ADR-0003).
- `kind: "research_note"` hits carry `noteId` instead of `documentId`.

### Ask

| Method | Path | Request → Response | Stage |
|---|---|---|---|
| GET | `/v1/ask/suggestions` 🔒 | → `{questions:[{text, documentId}] (≤3)}` from recent Ready documents | 6 |
| POST | `/v1/conversations` 🔒 | `{scope:{type:"all"\|"category"\|"document"\|"documents", ids:[]}}` → `Conversation` | 6 |
| GET | `/v1/conversations?cursor=` 🔒 | Recent conversations list (Ask home, "See all") | 6 |
| GET | `/v1/conversations/{id}` 🔒 | → conversation plus messages with `citations[]`, `retrieved[]`, `gaps[]`, `basedOn` | 6 |
| DELETE | `/v1/conversations/{id}` 🔒 | — | 6 |
| POST | `/v1/conversations/{id}/messages` 🔒 ↻ (on `clientMessageId`) | `{question (≤2000 chars), clientMessageId}`, `Accept: text/event-stream` → stream per `schemas/ask-stream.schema.json` | 6 |
| POST | `/v1/messages/{id}/feedback` 🔒 | `{rating:"up"\|"down", citationIndex?, reason?}` | 6 |

**Ask stream events, in order:**
1. `message.start` `{messageId, passageCount, documentCount}`
2. Then, in sentence order: `text` `{delta}` | `cite` `{index, chunkId, documentId, documentTitle, page, quote, headingPath, charRange}` | `gap` `{text}`
3. `message.end` `{status:"complete"|"not_found"|"partial", basedOn:{passages, documents}, checkedDocuments?:[{id, title}]}`

`error` `{code, message, retryable}` can replace `message.end`.

**Client disconnect:** the server aborts generation and stores `status=partial`. `GET /v1/conversations/{id}` then returns the saved partial answer.

### Research (Stage 10)

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/research` 🔒 | `{question?, scope?, messageId?}` → **202** `ResearchDto`. `messageId` = "Go deeper" on an answer: question and scope come from its conversation. One active report per user (409 `RESEARCH_IN_PROGRESS` with `details.researchId`); `RESEARCH_DAILY_LIMIT` per day (429 `QUOTA_EXCEEDED`). |
| GET | `/v1/research` · `/v1/research/{id}` 🔒 | `ResearchDto {id, question, scope, status (queued·decomposing·retrieving·writing·verifying·complete·failed·cancelled), step (running or failed), subQuestions, sectionsDone, passagesFound, documentsUsed, etaSeconds, report?{overview, sections[], sources[{documentId, title, passages}]}, errorCode, background, noteId, createdAt, completedAt}`. Parts use the Ask segment/citation shapes. |
| POST | `/v1/research/{id}/cancel` 🔒 | Partial work discarded (RES-4) |
| POST | `/v1/research/{id}/retry` 🔒 | From `failed` only; resumes at `step`, keeping finished steps and sections |
| POST | `/v1/research/{id}/background` 🔒 | "Continue in background": notify on completion (OQ-15, `settings.notifications.researchFinished`) |
| POST | `/v1/research/{id}/note` 🔒 | `{title?}` → **201** `NoteDto` (idempotent per report) |
| GET | `/v1/research/{id}/pdf` 🔒 | → `application/pdf` attachment, rendered by Gotenberg (LibreOffice route) from self-contained HTML; citations as "(Title, p. N)", sources list, no originals |
| GET | `/v1/research-notes?q=` 🔒 | `{items: NoteDto[]}`; `q` = full-text search over title and report (RES-5) |
| DELETE | `/v1/research-notes/{id}` 🔒 | 204 |
| GET | `/v1/documents/{id}/similar` 🔒 | `{status: ok \| not_indexed, items:[{id, title, similarity}]}`: up to 10 of the user's documents by document-vector cosine distance ≤ `SIMILAR_MAX_DISTANCE` (OQ-20) |

Progress is also published as `/v1/events` `research.progress`; the app polls `GET /v1/research/{id}` every 2 s while a report runs. Stage 10 deviations: research notes are listed via `/v1/research-notes` (not in `/v1/sync`), "save" is `POST …/note`, and the PDF streams directly rather than via a signed URL.

### Privacy (Stage 8)

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/exports` 🔒 ↻ | → **202** `ExportDto`; while one is queued or running, returns that one (one active export per user) |
| GET | `/v1/exports` 🔒 | The 5 most recent `{items: ExportDto[]}` |
| GET | `/v1/exports/{id}` 🔒 | `ExportDto {id, status (queued·running·ready·failed·cancelled·expired), progress:{phase, filesDone, filesTotal, bytesDone, bytesTotal}, downloadUrl (while ready; valid until expiresAt, 7 days), sizeBytes, expiresAt, errorCode}` |
| POST | `/v1/exports/{id}/cancel` · `/resume` 🔒 | → `ExportDto`. Resume only from `failed`; it continues from the checkpoint. |
| POST | `/v1/documents/{id}/share` 🔒 | `{expiresInDays: 1 \| 7 \| 30}` (the app defaults to 7) → **201** `{id, documentId, documentTitle, expiresAt, active, useCount, createdAt, url}`. The URL (and its token) is returned once; only a SHA-256 of the token is stored. |
| GET | `/v1/share-links` 🔒 | Active links and those ended in the last 30 days, active first (SCR-p39); revoked links leave the list |
| DELETE | `/v1/share-links/{id}` 🔒 | Revoke → 204 |
| GET | `/.well-known/assetlinks.json` · `/.well-known/apple-app-site-association` (public) | Served when `ANDROID_PACKAGE`+`ANDROID_CERT_SHA256` / `APPLE_APP_IDS` are set, for the passkey domain (Stage 9) |
| GET | `/s/{token}` (public) | Valid → **302** to a 5-minute signed URL (`Content-Disposition: attachment; filename=…`). Unknown, expired, revoked or deleted-document links all → the same plain-text **404**, so a link's state can't be probed. 60 per minute per IP. `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`. No content preview, no metadata. |

Stage 8 note: the share route sits under the document (ownership checked in the path, like the other document actions), expiry is the three choices agreed for Stage 8 rather than 1–30, and `export.progress` events are not emitted yet (the app polls `GET /v1/exports/{id}` every 2 s while an export runs).

## 3. Contract testing

- `packages/contracts/fixtures/api/*.json` holds example REST payloads (validated against `openapi.json`, no undeclared fields); `fixtures/examples.json` holds queue and stream examples.
- API integration tests validate **real** responses against `openapi.json` (`test/contract.int-spec.ts`).
- NestJS e2e tests validate real responses against the OpenAPI schema.
- Kotlin `commonTest` decodes every fixture with the hand-written DTOs (strict mode, unknown keys allowed). A failure means the client and server disagree.
- Python worker models are generated from `queue-payloads.schema.json`; the `datamodel-codegen` output is committed and checked for drift in CI.
