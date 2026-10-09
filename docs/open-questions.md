# DocVault — Open Questions and Decisions

Status: **★ items decided 2026-10-03.** The remaining items are tracked below.

## Decision log

| ID | Decision | Date | ADR |
|---|---|---|---|
| OQ-1 | Compose Multiplatform for all UI, with native views for PDF page rendering, scanning, biometrics and the share extension | 2026-10-03 | ADR-0001 |
| OQ-2 | DOCX is converted to a PDF rendition at ingest (LibreOffice headless). Viewer, highlights and citations use the rendition. | 2026-10-03 | ADR-0004 |
| OQ-3 | API embeddings at 1024-d behind the provider interface. Re-ranker off until the eval shows lift within budget. | 2026-10-03 | ADR-0009 |
| OQ-4 | Passwordless, in-house: email one-time code first; passkeys, Apple and Google in Stage 9 | 2026-10-03 | ADR-0006 |
| OQ-18 | Drizzle ORM with SQL migrations | 2026-10-03 | ADR-0007 |
| OQ-23 | PDF extraction uses **pypdfium2** (Apache-2.0/BSD-3) behind a `PdfBackend` interface; PyMuPDF is not used | 2026-10-03 | ADR-0010 |
| OQ-22 | No paid services before Stage 4. After that, your API keys with provider-side budget caps. CI never calls paid APIs. | 2026-10-03 | ADR-0009 |

New items raised during Phase 2: **OQ-23** (PDF library licence) and **OQ-24** (Android FTS5). Both are listed at the end of this file.

Original question text for the decided items is kept below for the record.

Each item names what it blocks, the options, and my recommendation.
- **"Need by"** is the first stage in `implementation-plan.md` that cannot start without the decision.
- Items marked ★ are needed before Phase 2 planning can be finalised.

## Decisions needed now (★)

### ★ OQ-1 · Mobile UI framework
- **Context:** KMP is fixed (C-1). The UI layer is not specified. HO-2 says tokens map "1:1 to Compose and SwiftUI theme objects" and calls for native-feeling platform details: iOS sheets with detents, filled tab icons, Android predictive back.
- **Options:**
  - **(a) Compose Multiplatform for all UI.** Native views where they matter: PDF page rendering, document scanner, biometrics, share extension.
  - **(b) Shared KMP logic and presentation state, with Compose on Android and SwiftUI on iOS.**
- **Trade-off:**
  - (a) is roughly one UI codebase instead of two, which matters for a small team on a 12-week plan. iOS fidelity needs deliberate adaptation: sheets and the tab bar can use UIKit interop.
  - (b) gives the best iOS feel but about 1.7× the UI work, and two UIs to keep in sync with one design.
- **Recommendation:** **(a)**, with platform-adaptive components for tab bar, sheets and back behaviour.
- **Need by:** Stage 0.

### ★ OQ-2 · DOCX page numbers and viewing
- **Recommendation:** Convert DOCX to PDF at ingest with LibreOffice headless. Viewer, highlights and citations all use the PDF rendition. "Open in another app" opens the original .docx. See architecture-review C-7.
- **Alternative:** Section or paragraph citations for DOCX, plus an extracted-text viewer.
- **Need by:** Stage 3.

### ★ OQ-3 · Embedding and re-rank providers
- **Context:** Neither is offered by Anthropic.
- **Options:**
  - **(a) API embeddings** (OpenAI `text-embedding-3-small` at 1024-d, or Voyage) + **Cohere Rerank**. Fastest to ship, pay per use, two more processors under a data agreement.
  - **(b) Self-hosted** bge-m3 + bge-reranker-v2 in a Python inference service. No third-party data flow, but CPU latency is a concern for the 400 ms budget and it's one more service to run.
- **Recommendation:**
  - Use **(a) for embeddings** behind the provider interface.
  - Ship **re-ranking off by default**, then enable it only if the eval shows lift within the latency budget.
  - Revisit self-hosting at more than 10k documents/day, as ARCH's own open list says.
- **Need by:** Stage 5.

### ★ OQ-4 · Authentication approach
- **Context:** Design (password) and ARCH (passkeys) conflict (C-2). Separately: build or buy?
- **Recommendation:** **Passwordless and in-house.**
  - Email one-time code, then passkeys (WebAuthn), Apple and Google.
  - NestJS issues JWT access tokens (15 min) and rotating refresh tokens.
  - Libraries: `@simplewebauthn/server`, Apple/Google JWKS verification.
- **Alternatives:**
  - Password + passkeys, matching SCR-p8 literally.
  - A managed provider (Auth0, Clerk, Cognito, Supabase): faster passkeys and social sign-in, but recurring cost, vendor lock-in, and an extra processor of user data.
- **Phasing:** Stage 1 ships email-code sign-in (works locally with a mail catcher). Passkeys, Apple and Google arrive in Stage 9, once a domain and developer accounts exist (OQ-16).
- **Need by:** Stage 1.

### ★ OQ-18 · Data-access layer for NestJS
- **Context:** Hybrid search is hand-written SQL: tsvector, pgvector, RRF in one statement, and per-transaction `SET LOCAL` for RLS.
- **Options:**
  - **(a) Drizzle ORM.** Native pgvector types, SQL-first, migrations as SQL files.
  - **(b) Kysely + plain SQL migrations.**
  - **(c) TypeORM.** Familiar Nest convention, but weaker vector/tsvector ergonomics and harder RLS-per-transaction handling.
  - **(d) Prisma.** Vector and tsvector columns become `Unsupported`; awkward here.
- **Recommendation:** **(a) Drizzle.** If your team standardises on TypeORM, say so and I'll adapt. It's workable, with raw SQL for search.
- **Need by:** Stage 1.

### ★ OQ-22 · Spend on paid services during development
- **Context:** Nothing paid is needed for Stages 0–3. Everything runs on local containers and deterministic AI fakes.
- **Paid usage from Stage 4 (summarise) on:**
  - An Anthropic API key (summaries, answers).
  - An embedding API key (Stage 5).
- **Recommendation:**
  - You provide keys with a monthly budget cap set in each provider console.
  - CI never calls paid APIs.
  - A small opt-in `eval:live` command uses them.
- **Need by:** Stage 4.

## Decisions needed before a later stage

| ID | Question | Recommendation | Need by |
|---|---|---|---|
| OQ-5 | Transactional email provider (sign-in codes, export-ready, deletion receipt) | **Decided 2026-10-06:** a provider adapter behind config, switched off; Mailpit stays locally. The provider is chosen at deploy time. | Deploy |
| OQ-6 | Plan and storage quota. ARCH has a `plan` field but no tiers. | No billing in v1. `plan='free'`; configurable per-user quota (default: unlimited in dev). UI keeps the `[plan]` placeholders until you decide. | Stage 9 |
| OQ-7 | Minimum OS | Android 9 (API 28), iOS 16 | Stage 0 |
| OQ-8 | AI data terms. ARCH requires no-training and zero-retention. | Confirm a ZDR arrangement with Anthropic and equivalent terms with the embedding provider before real user data. Dev uses synthetic fixtures only. | Beta |
| OQ-9 | Backups vs "nothing is kept". | **Decided 2026-10-06: (a)** — database backups kept 30 days; Privacy and Delete-all copy say "removed from backups within 30 days". Crypto-shredding (b) stays tracked for later. Legal review of the wording still advised. | Stage 8 (deletion copy) |
| OQ-10 | Dedupe and summary reuse scope | **Per user only** (C-9) | Stage 2 |
| OQ-11 | Server safety ceilings (never shown as UI limits) | 200 MB / 2,000 pages per file, configurable | Stage 2 |
| OQ-12 | Encryption key model | Bucket-default SSE for MVP. Per-user envelope keys before public launch if OQ-9 = (b). | Deploy |
| OQ-13 | Strict mode. ARCH: "drop sentences that cite nothing when strict mode is on". Not a user setting in the design. | Server policy, on by default, with exemptions for "Not found" segments and a one-line synthesis sentence when every surrounding sentence is cited. Tuned with the eval. | Stage 6 |
| OQ-14 | Re-ranker on or off at launch | **Measured 2026-10-09:** bge-reranker-v2-m3 lifts Passage@3 from 94 % to 97 % (golden) and from 93 % to 100 % (follow-ups), but costs 4–6 s per search on CPU. **Off on CPU servers; on in production on the GPUs**, once the staging bake-off confirms < 150 ms. `RERANK_PROVIDER`. | Stage 12 |
| OQ-15 | Notification batching window; does Research completion push? | **Decided 2026-10-06:** 60 s window after the first Ready in a batch. Research pushes only if "Continue in background" was used. | Stage 9 |
| OQ-16 | Accounts you hold: Apple Developer Program, Google Play Console, Firebase project, a domain for passkeys and universal links | **2026-10-06:** you'll create a Firebase project, a Google Cloud OAuth client and a domain; the Apple Developer Program comes later. Stage 9 builds everything now and keeps account-dependent parts behind config until the accounts exist. | Stage 9 (wiring), Stage 12 (store testing) |
| OQ-17 | Landscape behaviour. The HO-2 responsive text is truncated in the export ("Landscape is supported for…"). | Please check the HTML canvas or tell me the intent. Default: portrait-first; landscape supported in the viewer only. | Stage 3 |
| OQ-19 | Hosting target (AWS / GCP / Fly / Render + managed Postgres with pgvector) | **Decided 2026-10-09:** AWS eu-west-2 (London); self-hosted Qwen3 on L4 GPUs with a Bedrock (Claude Haiku 4.5) fallback; Android and iOS launch together; staging budget ≈$350/month. See `docs/plans/deployment-plan.md`. | Stage 12 |
| OQ-20 | "Similar documents" scope (design open item B) | **Decided 2026-10-06: as designed** — secondary action in the viewer summary sheet; "Similar to …" list (Search-Merged layout), up to 10 of the user's own documents ranked by document embedding, with a similarity cut-off; online only. | Stage 10 |
| OQ-21 | Outside-knowledge answers | **Off in v1** (decided by sources, HO-5 A); recorded for completeness | — |
| OQ-23 | **PDF extraction library licence.** ARCH names **PyMuPDF**, which is **AGPL-3.0** unless a commercial licence is bought from Artifex. Using AGPL code in a hosted service creates source-disclosure obligations that are risky for a proprietary product. | **Recommend `pypdfium2`** (Apache-2.0 / BSD-3, built on PDFium) for text, character boxes, outline and rendering, behind a `PdfBackend` interface. Cost: some extra work for heading detection, since PyMuPDF exposes font spans more conveniently. Alternatives: buy a PyMuPDF commercial licence, or accept AGPL after legal review. See ADR-0010. | Stage 2 |
| OQ-24 | **FTS5 on Android.** ARCH requires SQLite FTS5 for offline search. iOS system SQLite includes it. Android's framework SQLite is not guaranteed to. | Stage 0 spike: SQLDelight with a bundled, current SQLite build on Android. Fallback: FTS4, which has a weaker ranking function. See ADR-0011. | Stage 0 |

## Stage 8 decisions (2026-10-06)

- **Share links:** default expiry 7 days; the user can pick 1, 7 or 30 days; revocable any time. The link opens the file itself (a short-lived download of the original), with no account needed.

## Stage 9 decisions (2026-10-06)

- **Scope:** build the parts that need no accounts now (share target, photos to PDF, camera scan, device registration, notification batching with a fake sender, email adapter). Google sign-in, passkeys and FCM are built and tested behind config, then switched on once the Firebase project, OAuth client and domain exist. Sign in with Apple and APNs wait for the Apple Developer Program.
- **Secrets:** account files and keys (`google-services.json`, OAuth client IDs, APNs keys) go into local, gitignored files that you place yourself; they are never pasted into chat.

## Stage 10 decisions (2026-10-06)

- **Research model:** the fake model in tests and CI; self-hosted Qwen3-4B locally (free; a report takes minutes on CPU). Quality checked with a small eval like Ask's. The production provider is still the open Ask decision.
- **Share PDF (RES-6):** rendered server-side by Gotenberg (already in the stack) from the report HTML, with citations as page references and a sources list; originals not attached.

## Stage 11 decisions (2026-10-07)

- **Security review:** a manual OWASP API Top 10 / MASVS-L1 review with automated tests (IDOR sweep, upload fuzzing, headers, rate limits), plus a Claude Security multi-agent scan of both repos.
- **Monitoring:** self-hosted Prometheus + Grafana + Alertmanager (compose profile, free); dashboards and alert rules as code. The production vendor is chosen with hosting (OQ-19, Stage 12).
- **Accessibility:** TalkBack and 200 % font on the Android emulator only, plus automated checks. VoiceOver needs an iPhone or Apple-silicon Mac.
- **Load tests:** k6 baseline on this Intel Mac; the performance budgets are confirmed on staging in Stage 12.
