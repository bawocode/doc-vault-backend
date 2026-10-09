# DocVault — Build Status

Last updated: 2026-10-07

**Repositories (2026-10-03):** the monorepo was split, with history kept, into [doc-vault-backend](https://github.com/bawocode/doc-vault-backend) (API, workers, contracts, infra, docs: this repo) and [doc-vault-mobile](https://github.com/bawocode/doc-vault-mobile) (the app; `apps/mobile` moved to its root, with API contracts vendored in `contracts/`). Paths such as `apps/mobile/...` in the records below refer to the mobile repo.

Statuses: Not started · In progress · Blocked · Implemented, awaiting verification · Verified · Complete

| Phase / Stage | Status | Notes |
|---|---|---|
| Phase 1 — Discovery | Complete | — |
| Phase 2 — Planning | Complete | Approved 2026-10-03 |
| **Stage 0 — Foundation and spikes** | **Verified locally, two items open** | iOS simulator launch (needs Apple silicon) and CI execution (no git remote yet). See below. |
| **Stage 1 — Accounts, auth, RLS** | **Verified locally, CI not run** | See below. iOS launch is waiting on CI (Apple-silicon runner). |
| **Stage 2 — Upload → processed document** | **Verified locally, gaps listed, CI not run** | Branch `stage-2-documents`. See below. |
| **Stage 3 — Viewer + lexical search (P1 exit)** | **Verified locally (Android); P1 exit criterion met on the emulator; CI not run** | Branches `stage-3-viewer-search` in both repos. See below. |
| **Stage 4 — Summaries, categories, tags** | **Verified locally with the fake model (Android); live AI pending a provider decision; CI not run** | Branches `stage-4-summaries`. See below. |
| **Stage 5 — Chunking quality, embeddings, hybrid retrieval** | **Verified locally with a self-hosted model (Android); PERF-1 semantic leg met, lexical leg at scale not measured; CI not run** | Branches `stage-5-retrieval`. See below. |
| **Stage 6 — Ask with verified citations (P2 exit)** | **Verified locally (fake model in tests; self-hosted Qwen3-4B passes the G-3 / ASK-6 gates); latency too high on CPU; CI not run** | Branches `stage-6-ask`. See below. |
| **Stage 7 — Offline and resilient uploads** | **Verified on the Android emulator (airplane mode, swipe-away, throttled network); iOS background uploads not built; CI not run** | Branches `stage-7-offline`. See below. |
| **Stage 8 — Profile, privacy, data rights** | **Verified on the Android emulator (share, revoke, export, delete-all); app lock not exercised on a device; CI not run** | Branches `stage-8-privacy`. See below. |
| **Stage 9 — Platform integrations and production auth** | **Built; account-free parts verified on the Android emulator; Google sign-in, passkeys and FCM verified server-side only (waiting for your accounts); iOS parts not built; CI not run** | Branches `stage-9-platform`. See below. |
| **Stage 10 — Research mode and Similar documents** | **Verified on the Android emulator with self-hosted Qwen3-4B; research eval 95 % supported citations; CI not run** | Branches `stage-10-research`. See below. |
| **Stage 11 — Hardening** | **Verified locally: security review + fixes, chaos, observability, load baseline, Android accessibility audit, drag-to-tile; Claude Security scan not run (needs your go-ahead); load budgets to re-check on staging; CI not run** | Branches `stage-11-hardening`. See below. |
| Stage 12 | Not started | See `implementation-plan.md` |

## Retrieval quality: follow-up rewriting, re-ranker, facts in Ask (2026-10-09, branch `feature-rag-quality`)

You asked to close three gaps before pushing. Each is behind a setting and measured (`docs/evals/retrieval-qwen3-embedding-0.6b.md`, section "Re-ranking and follow-up rewriting"):

1. **Follow-ups are searched as a standalone query** (`QUERY_REWRITE`, default `heuristic`). Short or pronoun follow-ups get the previous question's key terms; `model` asks the LLM, falling back to the heuristic.
   - 15 new follow-up eval questions. Passage@3: **60 % raw → 93 % heuristic** (87 % with the Qwen3-4B rewrite, which sometimes invented context).
   - The eval fails if the heuristic ever does worse than raw.
2. **Re-ranker** (`RERANK_PROVIDER`, off by default; any `/v1/rerank` server). It rescores the top 30 fused candidates after the database transaction and keeps the fused order on failure.
   - With bge-reranker-v2-m3: normal questions Passage@1 86 → 89 %, @3 94 → 97 % (but @10 100 → 97 %); follow-ups @3 93 → 100 %.
   - 4–6 s on a laptop CPU, so it's off on CPU servers and on in production on the GPUs once staging confirms < 150 ms (OQ-14 updated). Dev Compose profile `rerank`.
3. **Ask puts fact passages first** (`ASK_USE_FACTS`). Facts that answer the question (Find anything's rules, no model call) are mapped to their passages and placed first, within the conversation's scope, so citations work unchanged.
   - Tested: the answer comes from the fact passage even when retrieval returns nothing.
   - Not measured by the Ask eval, which doesn't run extraction.

**Verification.** Unit 139; integration 27 files / 177 tests (new Ask tests: follow-up query, fact passages first, re-ranker order and fallback); retrieval eval as above (R-17 still passes: hybrid recall@10 100 %).

## Stage 12 (part 1): plan, and a free test environment (2026-10-09, branches `stage-12-release`)

- **Plan:** `docs/plans/deployment-plan.md`. Your decisions: AWS London; own L4 GPUs + Bedrock fallback; Android and iOS together; staging up to ≈$350/month once you create the AWS account.
- **Free test environment** (your decisions: Oracle Cloud Always Free; CI builds on the server). Setup steps are in `docs/test-environment.md`.
  - Terraform (`infra/terraform/test-oci`) creates the ARM VM (4 OCPU / 24 GB / 200 GB), network and cloud-init.
  - `infra/test/compose.yml` runs the whole stack, including the small Qwen models, behind Caddy HTTPS on sslip.io. `init-server.sh` generates every secret on the server; `deploy.sh` builds, migrates and waits until healthy.
  - CI: `deploy-test` (after `api` passes on main, or by hand) and `images`; mobile `test-apk`.
- **Fix found on the way:** `@docvault/contracts` and its `ajv` validator were dev-only dependencies, but the worker uses them at runtime, so a production image's worker would have crashed at start. They are runtime dependencies now.
- **`DEPLOY_ENV`** (local | test | staging | production): the test server keeps production settings and allows only the fake purchase verifier.

**Verification.**
- `terraform validate` and `fmt` OK.
- Compose config and Caddyfile valid.
- The image's build steps run on the host: a production install with dist and migrations, `ROLE=migrate` applied, and the worker started.
- API unit 133, lint, format and typecheck OK.
- Not run: `docker build` (build containers on this Mac have no IPv4 route; the `images` workflow and the server will build them); `terraform apply` (needs your Oracle account); the CI workflows (they run on GitHub after a push).

## Ads, Premium and crash reports (2026-10-09, branches `feature-ads-premium`)

Your decisions: a one-time Premium purchase (about $5) removes ads; banners on list screens only; personalised ads with Google's consent form; purchases verified by the server. Setup steps for your accounts are in `docs/monetization-setup.md`.

- **Backend:**
  - `purchases` table (RLS; a Play token links to one account through a unique index); `users.plan` free | premium.
  - `GET /v1/billing/config` gives the product id plus a per-account key that the app attaches to the purchase.
  - `POST /v1/billing/google-play/verify` checks the token with the Google Play Developer API (service-account key file), records it, sets Premium, acknowledges it and writes an audit entry. It's idempotent, so restores work. Pending payments stay free; cancelled purchases, another account's purchase, or a token already in use are refused.
  - A fake verifier is used in development and tests, and refused in production. Google service-account sign-in is shared with push.
- **App (Android):**
  - AdMob banners for free accounts under Library, a category, Favourites, the Categories grid and Search results, never under an open document. Google's consent form (UMP) runs first; the ads SDK starts only when a banner is about to show.
  - Play Billing 9 "Remove ads", with Restore purchase, a silent re-check after sync, and a debug-only simulated purchase.
  - Profile: Premium status, Ad privacy choices (where required), Send crash reports.
  - Crashlytics only with `google-services.json`, never in debug builds, with no user id or email attached.
  - iOS: no-ops for now.

**Verification.**
- Backend: unit 132, integration 27 files / 174 tests (new billing tests: config key, pending → purchased + acknowledged, restore idempotent, other account 403, token in use 409, cancelled/invalid/unknown product refused), contracts OK.
- App: 229 tests (Premium flow with a fake store), iOS compiles, APK builds.
- Emulator, against the dev stack:
  - Profile shows "Remove ads", with no price because the app isn't listed on Play. Restore → "No purchase found…".
  - Debug simulate purchase → the server recorded it, the plan is premium, and Profile showed "Premium · no ads" and Plan "Premium".
  - The consent check ran and the ads SDK started, but the test banner failed with a network error: the emulator can't resolve Google's hostnames on this IPv6-only network. It's not verified on a device yet.
  - Startup was slow enough under load to trigger an "isn't responding" dialog once. The main-thread trace showed ordinary composition, not a hang. The test account was reset to Free afterwards.

**Not done.** Play real-time developer notifications (refunds don't remove Premium automatically). iOS ads, purchases and crash reports. Real ad ids, the Play product, the service account and `google-services.json` all need your accounts.

## Document Intelligence P4: Actions, plus the evidence-wording check (2026-10-09, branches `feature-document-intelligence`)

- **Evidence wording (before P4, on your go-ahead).**
  - On a real letter the local model labelled "We sincerely apologize…" as a notice requirement, and "We wish to clarify…" as an obligation.
  - Obligations and items to review now need their wording in the passage (catalogue `EVIDENCE_WORDING`, reviewable), otherwise they are dropped like an unfound quote.
  - `EXTRACTOR_VERSION` 3, so already re-read documents are checked again.
- **Backend:**
  - `GET /v1/entities/:id/contacts`: emails and phone numbers found in code across the documents the party appears in (a phone needs "+" or a word like "Tel"), plus extracted addresses. Closest to the name first, each with its passage.
  - `GET /v1/documents/:id/compare`: the previous version is the one with the same type, a shared party and an older effective date. Facts are paired by type, with changes marked. No model.
  - `POST /v1/documents/:id/draft-email` (renewal | notice | question): the model drafts from extracted facts only (fenced as data), addressed to the counterparty, using an email found in the documents if there is one. It's returned as an AI draft and never sent. Rate-limited; `AI_DRAFT_TIMEOUT_MS`.
- **App (Details actions):**
  - Remind me; Add to calendar (opens an `.ics` in the calendar app, no permission; share sheet fallback).
  - Find contact (Email / Call / Copy via the system); All documents (Search "with <name>").
  - Draft notice/renewal email: editable, labelled "AI draft", opened in your mail app.
  - Compare with the previous version: changes first; tap a value for its passage, or open the previous document at it.

**Verification.**
- Backend: unit 129; integration 26 files / 170 tests. New: contacts with passages and isolation; compare picks the older lease with rent 1,250 → 1,320 marked; the draft is addressed to the landlord's found email, nothing goes out through the mailer, bad purpose 400, other user 404. Contracts OK.
- App: 225 tests (action registry, .ics escaping and dates, mailto encoding), iOS compiles.
- Emulator:
  - The Details items show their actions.
  - "Add to calendar" now opens Google Calendar's import screen (`ICalLauncher`); it then asked for a Google account, because the emulator isn't signed in. Not signed in.
  - Contacts, compare and draft weren't exercised on the phone: the dev library has no lease or contract with contact details. Covered by the integration tests only.
- The quick tunnel expired and was recreated (new URL); earlier APKs no longer reach the server.

**Not done.** The local model's draft quality isn't measured (CI uses the fake drafter). "Show all payments to this payee" is covered by "All documents" (Search "with <name>"), not a payments-only list.

## Document Intelligence P3: Important things / Details (2026-10-09, branches `feature-document-intelligence`)

- **Backend:**
  - New fact kind `place` (addresses), allowed in any document; `EXTRACTOR_VERSION` 2.
  - Items to review carry a fixed, reviewable sentence ("Potentially important: this agreement contains an automatic renewal clause."); obligations too (`FactDto.note`, catalogue `REVIEW_NOTES`).
  - `?includeDismissed=true` lists dismissed items; PATCH `status: suggested` undoes a dismissal.
  - The reaper now re-extracts documents from an older extractor, a batch per sweep at the lowest priority, keeping what the owner confirmed, edited or dismissed. This is the "upgrade" path the plan called for; it didn't exist before. The maintenance role may now read `document_briefs`. Migration 0024.
- **App: Details.** Items to review first, then obligations, events (past ones too), money, people and organisations, places, reference numbers (Copy) and terms. Each item shows its passage (tap → page, highlighted) and can be marked Correct or Dismissed; dismissed items are listed at the end with Restore. It's a Details tab in the tablet side panel and a sheet on phones, opened from "See all details" on the summary's brief.

**Verification.**
- Backend: unit 124, integration 25 files / 167 tests (new: addresses + review wording, dismiss/list/restore, upgrade re-extraction keeping a dismissal), contracts OK.
- App: 222 tests, iOS compiles.
- Emulator: Council Tax 2027 → Summary → See all details showed events, money, people, reference numbers. Dismissing "Tax £182.40" set it dismissed on the server; "Show dismissed (1)" → Restore set it back to suggested. The Copy button was tapped, but the clipboard contents weren't checked.
- On the dev stack, the reaper queued all 8 documents for v2 re-extraction on the local model.

**Not done.** Hidden-text flagging (plan §4) isn't built. Real-model address quality isn't measured yet.

## Document Intelligence P2: Find anything (2026-10-09, branches `feature-document-intelligence`)

- **Backend `GET /v1/search/facts?q=&today=&deep=`.**
  - A rule parser (no model call) reads document types, fact types, amounts with comparisons, date ranges against the phone's today, intent, and names matched against the user's own parties.
  - The plan compiles to fixed, parameterised SQL over facts/briefs/entities. Documents with an unknown type still count, ranked after typed matches. A known name that isn't a party falls back to title/passage matches. Several documents are all returned.
  - `deep=true` asks the model for a schema-checked plan, which fills only what the rules left empty. The model never writes SQL. It has a 25 s timeout (`AI_PLAN_TIMEOUT_MS`).
- **Extraction fixes found by the eval:** a title that names a type beats the summary's docType; specific types are checked before general ones (a payslip mentions employment); HMRC / Self Assessment count as tax.
- **App Search:**
  - "Understood:" chips.
  - A question with one matching document gets an answer card (value, countdown, quote, Go to passage → page highlighted). Several matches are all listed. Other queries show "From your documents' details". Everything is labelled as AI-extracted.
  - "Ask instead" appears when no detail answers a question.
  - The model reads the query only on Search (keyboard), never while typing.

**Verification.**
- Query eval: 47 queries from the gold documents (`src/intelligence/eval/queries.ts`, `test/find-anything.int-spec.ts`), top-3 = 100 % on fake-extractor facts (it was 74 % before the extraction fixes above).
- Backend: unit 124, integration 25 files / 164 tests, contracts OK.
- App: 221 tests, iOS compiles.
- Emulator, through the tunnel:
  - "when is my council tax due?" → answer card "Payment due · 15 Jan 2027 · in 3 months" with the passage.
  - "bills due in the next 30 days" → both bills, soonest first. Keyword search found none.
  - Tapping a row opened the page with "Amount due: GBP 48.20 by 30 October 2026" highlighted.

**Not done.**
- The query eval against real-model facts (CI uses the near-perfect fake extractor, so 100 % measures the search, not extraction quality).
- The `deep` model plan hasn't been tried on the phone with the local model.
- Find anything has no offline mode (it needs the server).

## Document Intelligence P0 + P1: facts, "What you need to know", synced reminders (2026-10-08, branches `feature-document-intelligence`)

Plan: `docs/plans/document-intelligence.md` (approved order: Foundation → Brief + reminders → Search → Details → Actions).

**P0 foundation (backend).** An `ingest-extract` stage runs after the summary. It classifies the document, asks the model for typed items with verbatim quotes, keeps only quotes found in the page text, re-parses dates and amounts in code, and scores confidence (needsReview below 0.7). Facts, briefs and entities are stored under RLS, and the owner's confirm/edit/dismiss survives re-extraction. The reaper backfills older documents at the lowest priority. Early local eval (Qwen3-4B, synthetic gold set): recall 81 %, value accuracy 94 %, 0 unfound quotes, ~73 s/doc on CPU (`docs/evals/intelligence-qwen3-4b-early.md`).

**P1 (both repos).**
- `GET /v1/documents/:id/intelligence`, `PATCH /v1/facts/:id`; FactDto carries `leadDays` (reminder lead times per document type).
- `DocumentDto.nextEvent`: the soonest upcoming date. Migration 0023 re-sends documents that already have dates so phones get it.
- Reminders API: `GET /v1/reminders`, `PUT /v1/reminders/:id` (client-id upsert; done and snooze are updates), `DELETE`. RLS, same-owner FK to documents, and a sync event so other phones pull changes.
- Mobile Summary: a "What you need to know" card. It shows what's coming up, dates with countdowns, money, parties, references, terms, obligations and items to review. Tapping an item scrolls to its passage, highlighted. Unsure items show Correct / Fix date / Wrong. A persistent "AI-generated · may contain errors · not legal, tax or financial advice" note is shown.
- "Remind me" offers the document type's lead times.
- Reminders are local-first and synced: offline adds and deletes queue; changes are pulled after each library sync; existing device reminders upload on first sync. Notifications are scheduled on each phone from the synced list, not sent by server push, so a phone never notifies twice.
- The library card shows the next date ("Payment due in 3 months · 15 Jan 2027").
- Fix: a briefly unavailable Android Keystore no longer deletes the saved session (it signed the emulator out under heavy load).

**Verification.** Backend: unit 115, all 24 integration files pass (queue-interop needs `uv` on PATH), contracts check OK, lint and typecheck clean. Mobile: 218 host tests pass, iOS (arm64) compiles, APK builds. On the Android emulator through the tunnel: card teaser shown; the brief rendered for "Council Tax 2027"; "Remind me" created a server reminder linked to its fact (3 days before, 09:00 local); tapping "Camden Council" opened page 1 with the passage highlighted.

**Not done / open.** The brief is cached in memory only (offline it shows after one online open per session). Snooze/done have no UI yet; the API supports both. Which markets the disclaimer must cover is still undecided. P2 (Find anything), P3 (Details) and P4 (Actions) are next. Nothing pushed.

## Fixes: offline uploads, summaries after outages, Downloads access (2026-10-08, branches `fix-offline-queue-import`)

You reported two bugs: a document added offline never got a summary, and "Can't use this folder" appeared for every folder.

- **Root causes found:**
  - Summaries retried for about 3 hours, then stopped for good. Model-server outages (reboots) and lost jobs left documents without a summary forever, and the reaper only watched documents still in "processing".
  - 8 summaries ran at once against a model that serves one request at a time, so bulk uploads timed out.
  - After the reboot the local AI settings were lost, including the setting that turns Qwen3's thinking off; summaries then timed out or failed validation.
  - Android's folder picker refuses Downloads and storage roots by design.
- **Backend:**
  - The reaper resumes ready documents with an unfinished summary or embeddings: after 15 minutes quiet (45 if a retry may be pending), 20 per sweep, deterministic per-window ids, lowest priority.
  - Fairness priority per user backlog for read/summarise/embed.
  - `SUMMARISE_CONCURRENCY` / `EMBED_CONCURRENCY` as global caps.
  - `scripts/dev-stack.sh` and `dev-tunnels.sh`, with `infra/local-ai.env.example`.
- **Mobile:**
  - Documents added offline open from the phone's copy, and the uploaded PDF is kept as the offline copy.
  - "Scan the whole phone" with All files access (your decision; needs a Play declaration at release) covers Downloads.
  - Files found twice, or already in the library, aren't offered again.

| Check | Result |
|---|---|
| Backend unit / integration | 104/104 · **150/150** (new: reaper resume + priority) |
| Python worker | 30/30 |
| Mobile tests · iOS compile | **208/208** · success |
| Emulator | Airplane mode on: added Offline-Rent-Receipt.pdf from Downloads, opened it offline ("Not uploaded yet" strip); airplane off: uploaded, read, embedded, summarised ("A rent receipt for October 2026 showing GBP 1,250.00…"), card shows "Available offline, ready". Whole-phone scan found the file in Downloads. |
| Dev data | 101 summaries of the `p1-exit` load-test account marked not applicable (test fixture; they monopolised the one model slot) |

## List-detail, finding documents on the phone, and extras (2026-10-07, branches `feature-device-import`)

Decisions (yours):
- Folders you choose, not the whole device: Play policy restricts "All files access", and iOS has no device-wide access.
- A review list before anything is added.
- A background check about every 6 hours, with a notification.
- Extras: due-date reminders, Library sort and filters, continue reading, drag and drop.

Correction: there is no structured date extraction on the server (I said there was when asking). Reminders find dates on the device instead, from the title, summary and key points.

- **List-detail (expanded windows):** Library, Favourites and category lists open documents beside the list (list 360–440 dp). Book posture splits on the fold. Shrinking the window hands the open document to full screen. Each open document has its own ViewModel store.
- **Find new documents (Android):**
  - The system folder picker (Storage Access Framework) grants lasting read access to the chosen folder; no broad storage permission is used.
  - A scan reads metadata only. It runs from Add › "Find new documents on this phone", from pull-to-refresh, or from a background WorkManager check every 6 hours (first run after one period, battery not low) that notifies once per new set.
  - A review list sends the ticked files into the normal Add flow; unticked files aren't offered again.
  - Profile › Folders DocVault checks. Access is released and cleared on sign-out.
  - Android won't let an app pick the root of Downloads or of storage (verified on the emulator); subfolders work.
- **Reminders:** "Dates & reminders" in the Summary lists dates found in the document, with "Remind me" (on the day, or 1, 3 or 7 days before, at 09:00), plus a date picker for any date. A WorkManager notification fires at that time. Profile › Reminders lists them. Kept on the phone only.
- **Sort and filters:** newest, oldest, recently opened, name or largest; chips for favourites, has notes, PDF, Word, scanned. Remembered on the phone; a "No documents match" message has "Clear filters".
- **Continue reading:** the page is remembered per document (on the phone) and the document reopens there when opened plainly. A "Continue reading" row sits at the top of the Library.
- **Drag and drop (tablets, split screen):** files dropped on the Library are copied at once (as for Share to DocVault), with a "Drop to add" overlay.
- **iOS:** folder watching, background checks, reminder notifications and drag and drop are no-ops for now (it compiles; there's no simulator here).

| Check | Result |
|---|---|
| Mobile tests · iOS compile | **207/207** (ListDetailTest, DeviceFeaturesTest, LibraryViewTest) · success |
| Emulator: list-detail | At 1280×800 dp, Library plus the open document; switching documents works; shrinking to 800 dp portrait continues the document full screen |
| Emulator: folders | Storage root refused by Android. Picked Documents/DocVaultTest and allowed access: "2 new documents found". Unticked one, added Council-Tax-2027.pdf: it went through the Add flow, was uploaded, read and summarised. A third file plus pull-to-refresh offered only that one. |
| Emulator: background and notifications | Force-ran the WorkManager jobs: the folder check posted "… new documents found"; the reminder posted "Council Tax 2027 … Due in 3 days, 15 Jan 2027". Tapping a notification (NEW_TASK + CLEAR_TOP) opens the review list. |
| Bugs found and fixed | The first background check fired at once, mid-review; "paid by" wasn't read as due; the deep link was ignored when a document was open |
| Emulator: other | Sort chips and the Continue reading row show; Profile › Folders and Profile › Reminders screens |
| Not exercised | Drag and drop between apps (adb can't drive a cross-app drag); a real tablet or foldable |

## Adaptive layouts: tablets, foldables, landscape (2026-10-07, branches `feature-adaptive-layouts`, on top of highlights/favourites)

Material 3 adaptive patterns, using window size classes and fold posture from `material3-adaptive` 1.3.0:
- **Navigation:** a bottom bar on compact windows (under 600 dp); a navigation rail on medium and expanded.
- **Viewer:** "Highlights & notes" and the Summary are a collapsible supporting pane on large screens: 360 dp at 840 dp and up, 320 dp at 700–840 dp. Phones keep the sheets.
  - Book posture: the pages stay on one side of the fold and the pane takes the other, never spanning the hinge.
  - Tabletop posture: the pages sit above the fold and the pane below.
  - The pane's tab and open state survive rotation.
- **Sheets:** on large screens every sheet is a centred dialog (max 560 dp) via `DvSheet`.
- **Grids:** Library, Favourites and category cards use a staggered grid with a 340 dp minimum column (1 column on phones, 3 on a 1280 dp tablet). Category tiles use adaptive columns.
- **Reading width:** Ask, the conversation, Profile and its settings, search, notes, research, Edit categories and sign-in are capped at 720 dp.

| Check | Result |
|---|---|
| Mobile tests · iOS compile | **195/195** (`PanelPlacementTest`: phone, tablet portrait and landscape, phone landscape, book, tabletop, flat-unfolded) · success |
| Emulator at 2560×1600 @320 dpi (1280×800 dp) | Rail; 3-column cards; 5 category tiles; Add sheet as a dialog; Profile at reading width; the viewer pane lists the highlight, shows its detail (colour, edit note, remove), the Summary tab, and collapses to a full-width document |
| Emulator at 1600×2560 @320 dpi (800 dp portrait) | Rail; viewer pane at 320 dp beside the page |
| Emulator back at phone size | Bottom bar; "Highlights & notes" as a bottom sheet |
| Not exercised | A real foldable: no foldable emulator here. Book and tabletop placement are unit-tested only. |

## Highlights, notes, page zoom and Favourites (2026-10-07, branches `feature-highlights-favourites`)

Your request; decisions (yours): server-synced storage, zoom the pages for text size, notes listed in the document.

- **Backend:**
  - `documents.favourited_at`, set with PATCH `{favourite}`; it travels through sync.
  - A `highlights` table: owner RLS, a composite document FK with cascade, colour and length checks (migrations 0017/0018).
  - Routes: `GET /v1/documents/{id}/highlights`, `PUT /v1/highlights/{id}` (an idempotent upsert with a client id) and `DELETE`. Another user's id gets 404, never a leak.
  - Both are included in the data export.
- **Mobile:**
  - Press and hold to select whole words, drag to extend.
  - Highlight in five colours; add a note (its title is the highlighted text); copy.
  - Tap a highlight to recolour it, edit its note or remove it. A "Highlights & notes" list jumps to the page.
  - Text size: A−/A+ and pinch zoom from 1× to 3×. Pages re-render sharper (bitmap capped at 2,200 px wide), with sideways panning.
  - Favourites: a star in the viewer, an item in the card menu, and a new Favourites tab with Undo.
  - Everything works offline (the outbox for favourites, a pending queue for highlights; local DB v6).

| Check | Result |
|---|---|
| Backend unit / integration | 102/102 · **149/149** (new `annotations.int-spec`; the IDOR sweep covers the new routes; the export includes favourites and highlights) |
| Mobile tests · iOS compile | **190/190** (TextSelectionTest, an offline favourite in OutboxTest) · success |
| Emulator | Select "Amount due GBP 61.10 by 2 November 2026." then save a note: the server row has the note. It's still highlighted after a restart. Tap it, make it pink: the server says pink. Star: `favourited_at` set; the Favourites tab lists it; remove then Undo works. 200 % zoom: larger, sharp text with the highlight aligned; sideways pan works. |
| Not exercised | Pinch (adb has one pointer; the buttons share the same zoom path); offline highlight edits on a device (covered by the repository's queue logic, not by an emulator run) |

## Stage 11 record (branches `stage-11-hardening` in both repos)

### Decisions (2026-10-06, yours)
- **Security:** a manual review with automated tests, and the Claude Security scan. The scan needs your explicit go-ahead because it is long and token-heavy. It hasn't run.
- **Monitoring:** self-hosted Prometheus + Grafana. **Accessibility:** audited on the emulator only (TalkBack, 200 % text). **Load:** a local baseline now, re-run on staging.

### What was built
- **Security review** (`security-review-stage11.md`): OWASP API Top 10 and MASVS-L1 tables with evidence. Fixed:
  - S11-1 share target accepted `file://` URIs (confused deputy);
  - S11-2 per-user route rate limits (SEC-5);
  - S11-3 security headers;
  - S11-4 NUL in filenames caused a 500;
  - S10-1 refresh grace.

  Deployment actions D-1 to D-3; decisions Q-1 (SQLCipher?) and Q-2 (refresh grace).
- **Tests:**
  - `hardening.int-spec`: a generated IDOR sweep over every OpenAPI route with an id (another user gets 404 or a refusal, and the owner's data is unchanged), headers, per-user limits.
  - Hostile uploads in `ingest-read.int-spec`: zip-bomb DOCX, nested archive, truncated file, hostile filename.
- **Chaos** (`chaos.int-spec`): Redis and S3 paused (network partition) and an AI endpoint that never answers. Found and fixed:
  - Redis calls hung: command timeouts;
  - S3 calls hung: `NodeHttpHandler` timeouts only warn unless `throwOnRequestTimeout` is set;
  - dependency failures became 500s: now 503 `DEPENDENCY_UNAVAILABLE`;
  - sign-in took 6 s without Redis: the limiter now fails open once.
- **Observability** (`observability.md`):
  - prom-client metrics on an internal port (`METRICS_PORT`, bound to 127.0.0.1): HTTP by route template, queue depth/throughput/duration, AI calls/latency/cost, rate-limit hits, audit events;
  - a compose profile `observability` with Prometheus, Alertmanager (11 rules, promtool-checked) and a provisioned Grafana dashboard.
- **Load** (`perf/README.md`): k6 at 33 rps on a 5,000-document / 10,000-chunk library.
  - Keyword search was scanning every chunk. Two causes: the tsquery came from a CTE join, and `@@` is not LEAKPROOF under RLS, so the GIN indexes were unusable.
  - Fixed with per-config branches plus SECURITY DEFINER search functions scoped to `app_user_id()` (migration `0016`; covered in the security review).
  - `RATE_LIMIT_MULTIPLIER` lets one account generate the load.
- **Accessibility** (`accessibility-audit-stage11.md`):
  - switches are labeled toggle rows;
  - library cards are one TalkBack stop with a complete sentence;
  - Ask's scope tabs and the bottom bar hold at 200 % text;
  - the contrast test covers more pairs.
- **Drag-to-tile (CAT-4 P3, SCR-p36):**
  - Long-press and move a library card: a tray of category tiles appears; dropping moves the document there, with Undo. A still long-press still opens the menu.
  - Edit categories has a drag handle (lands by the nearest sibling).
  - Both are touch-only; the Move picker and the arrows stay the accessible paths.

### Evidence

| Item | Status | Evidence |
|---|---|---|
| IDOR sweep (API1) | **Verified** | `hardening.int-spec`: every id route, Bob with Alice's ids: no BAD results, Alice's data unchanged |
| Upload fuzzing | **Verified** | `ingest-read.int-spec` hostile files: bomb → `DOCX_INVALID`, NUL filename → 400, path stripped from the title |
| Rate limits, headers | **Verified** | `hardening.int-spec`: the 61st device update → 429 with `retryAfterSeconds`, another user unaffected; headers on public and authenticated responses |
| Chaos | **Verified** | `chaos.int-spec` 3/3. Redis paused: reading 200 in under 5 s, readiness 503 `redis: fail`, sign-in fails fast with no 500, all recover. S3 paused: upload 503 in under 15 s, sync still lists. AI hung: Ask ends with a retryable error within the timeout |
| Observability | **Verified locally** | Rechecked 2026-10-07: Prometheus targets api and worker up; 11 rules loaded (promtool OK); `docvault_http_requests_total` has data. Grafana 12.1.1 healthy, "DocVault — overview" provisioned, and a Grafana → Prometheus query returns data. Alert delivery isn't wired to a receiver yet (Stage 12) |
| Load baseline | **Measured (local)** | k6, 60 s, 33 rps: keyword p95 **78 ms** (was 4.5 s), semantic p95 **103 ms**, sync p95 **42 ms**, 0 % failures, 0 dropped iterations (1,983 requests). Budgets to be confirmed on staging |
| Search functions are caller-scoped | **Verified** | By hand: another user's context gets 0 rows, no context gets 0 rows; search int suite passes (cross-user tests) |
| Accessibility | **Verified on the emulator, with limits** | Automated label/target sweep: 0 issues on 14 screens after fixes; 200 % screenshots of every tab and flow; contrast 34 pairs × 2 themes ≥ 4.5:1. TalkBack ran live, but injected input can't drive it, so focus order was derived from the accessibility tree |
| Drag-to-tile | **Verified on the emulator** | A scripted long-press + drag shows the tray, and a drop on Finance gives the badge and an Undo snackbar. Drag to Work then Undo restores Finance. A still long-press opens the menu. The Edit categories handle moves Work below Personal; the arrows move it back. `CardDragTest` 4/4 |
| Claude Security scan | **Not run** | Needs your go-ahead (see Outstanding) |

### Verification executed

| Area | Result |
|---|---|
| Backend unit | **102/102** |
| Backend integration (clean env) | **144/144** (22 files, 687 s). The first full runs failed 4 and then 3; the fixes are under "Test-harness fixes" |
| Python worker | **30/30** |
| Backend typecheck, lint | clean |
| Mobile (`:shared:testAndroidHostTest`) | **186/186** |
| iOS compile (`compileKotlinIosSimulatorArm64`) | success |

### Test-harness fixes found by the full runs
- **Research spec vs the new limit:** the spec starts 8 reports as one user, and the per-user limit (5/min) returned 429. The spec now sets a test-only `RATE_LIMIT_MULTIPLIER`; the limit itself is tested in `hardening`.
- **Port race (root cause of the "Docker port binding" flakes since Stage 9):** supertest bound a fresh ephemeral port per request on an unlistened server. Under a full run, a container's published port could take it in between, so requests reached Redis or S3 (ECONNRESET, "Expected HTTP/", stray 404s). Test apps now listen once on 127.0.0.1 and drop open sockets on close.
- **Rate-limit test:** sends its 60 calls in concurrent batches so a slow run can't straddle the fixed window, and reports the statuses on failure.

### Outstanding
- **Claude Security scan:** say "Run the Claude Security scan on both repos; I understand it may take a while and use a lot of tokens." to start it.
- **Your calls:** Q-1 (encrypt the on-device DB with SQLCipher?) and Q-2 (30 s refresh grace).
- **Re-run on staging (Stage 12):** k6 budgets; deployment actions D-1 to D-3.
- **TalkBack swipe-through on a real phone** (two minutes); iOS VoiceOver/Dynamic Type once iOS runs.
- **Perf data:** `perf@example.com` (5,000 documents) is still in the local dev DB. Remove it with `DELETE FROM users WHERE email = 'perf@example.com'`.

## Stage 10 record (branches `stage-10-research` in both repos)

### Decisions (2026-10-06, yours)
- **OQ-20:** Similar documents as designed: from the viewer's summary sheet, up to 10 of your own documents ranked by document vector, with a cut-off.
- **Research model:** the fake model in tests and self-hosted Qwen3-4B locally. **Share PDF:** made on the server with Gotenberg.

### What was built
- **Backend:**
  - **Research job,** checkpointed:
    - decompose into 3–6 sub-questions (JSON schema; leaked commentary is filtered out);
    - retrieve for each sub-question in parallel, then merge round-robin, deduplicated, capped at 40;
    - write a section per sub-question with the Ask citation checker (strict mode), then an overview and the sources list;
    - each step is saved before the next, so a retry resumes at the failed step and the next unwritten section;
    - cancel aborts the running model call and discards the work;
    - ETA comes from measured section time;
    - "Continue in background" sends a push when the report is done (OQ-15).
  - **Numbers guard:** a sentence stating a number that none of its cited passages contains is dropped (found in the eval: the model calculated, and got wrong, a loan total).
  - **API:**
    - start (also "Go deeper" from an answer's `messageId`), get, list, cancel, retry, background;
    - one active report per user and a daily limit;
    - notes (`research_notes` with full-text search; counted in `/v1/me`);
    - `GET /v1/research/{id}/pdf` through Gotenberg's LibreOffice route, from escaped, self-contained HTML;
    - `GET /v1/documents/{id}/similar`.
  - **Deletion:** deleting a document scrubs report citations, passages, report text and note text (the Ask rule ASK-14).
  - **Migrations** `0014` and `0015`, with RLS on all three tables.
- **Mobile:**
  - "Go deeper" on an answer;
  - a progress screen with plain steps, ETA, documents used, "Continue in background" and Cancel with confirmation;
  - the report rendered with the Ask answer views (chips open the viewer), sections that say "Not found", and the sources list;
  - a failed state that names the step, with Retry and "Quick answer instead";
  - Save as Research note, a Library entry, notes search, and Share PDF through a FileProvider;
  - "Similar documents" in the summary sheet opens "Similar to …" with library cards.

### Evidence

| Item | Status | Evidence |
|---|---|---|
| RES-1/3: report with sub-questions, cited sections, overview, sources | **Verified** | `research.int-spec` (fake model): every chip points at its part's citation, the sources match `research_sources`. Emulator with Qwen3-4B: "Go deeper" on a bills answer, then the progress screen, then a report with page-cited sections and a sources list, about 6 min (a second report, through the API, took 90 s with a clean 2-question plan). |
| Quality (real model) | **Measured** | `eval:research`, Qwen3-4B, 5 reports: **95 % of cited claims supported** (41/43), 12/13 sections answered, 4/4 reports hit an expected fact, the unanswerable topic gave an overview of "not found" and no claims; median 255 s. Earlier runs: 94 % and 87 %, which is how the calculated-total problem was found and fixed. `docs/evals/research-qwen3-4b.md` holds every judged claim for audit. |
| RES-2/4: progress, cancel, retry from the failed step | **Verified (server)** | The spec covers one at a time (409 with the running id), cancel discarding everything, and a failure keeping the plan and section 1 so Retry continues without rewriting it. Emulator: progress screen. Cancel and retry weren't exercised on the emulator. |
| RES-5: notes | **Verified** | Spec: saved, full-text search finds it, private to the owner, counted in `/v1/me`. Emulator: Save, then a "Research notes · 1 note" entry in the Library, a search for "British Gas" finds it, and it opens the report. |
| RES-6: Share PDF | **Verified** | Spec: `%PDF-`, attachment filename. Emulator: Share PDF opens the system share sheet with the file; the pulled PDF shows "(Gas Bill Payment, p. 1)" references and the sources list. |
| SRCH-12: Similar documents | **Verified** | Spec: the closest is your own copy, never itself, another user gets 404. Emulator: Gas Bill, then Summary, then Similar documents, which shows the water bill. The cut-off of 0.45 is set from limited real data (related bills 0.365, unrelated 0.72). |
| Deleting a cited document | **Verified (server)** | Spec: citations marked deleted, passages and report/note text scrubbed |

### Verification executed

| Area | Result |
|---|---|
| Backend unit | **99/99** |
| Backend integration | **134/134** in one clean run (20 files; adds `research.int-spec`, 8 tests, with a real Gotenberg container). An earlier full run had one anonymous request to `POST /v1/documents/{id}/tags` answer 200 in the route sweep. The route returns 401 on the live API, and the sweep passed 4/4 alone and in the next full run; it now prints the response on any mismatch, so a recurrence will show what answered. |
| Contracts | `pnpm check` passes (6 new fixtures) |
| Mobile JVM + screenshots | **180/180**; 48 baselines (adds research progress, report light/dark, failed, notes, similar) |
| Mobile iOS | `compileKotlinIosSimulatorArm64` passes |

### Bugs found in Stage 10
1. **Signed out after a lost refresh response** (emulator, over the tunnel): the client retried the refresh, and strict reuse detection revoked the session. This predates Stage 10 and may explain sign-outs on your phone. The server now gives a 30 s retry grace, with tests; a mobile regression test covers late 401s.
2. **Junk sub-questions:** Qwen3 leaked commentary into the plan ("…due?']}.EOF</think>…"), which became section headings. The parser now keeps only real questions.
3. **Calculated figures:** the model computed and misstated a loan total. Fixed with the numbers guard and a prompt rule.
4. **PDF headings:** LibreOffice rendered them in a serif font; fixed.

### Deviations
- Research notes are a Library entry and their own list, not cards mixed into the document feed, and they aren't in `/v1/sync` (they're online only).
- `research.progress` events are published, but the app polls every 2 s.
- The PDF streams from the API rather than through a signed URL.

### Outstanding
- Cancel and Retry on a device; the research-finished push on a real phone (needs the Firebase setup from Stage 9).
- Tuning the Similar documents cut-off with more real libraries.
- Ask uses the same model and could get the same numbers guard (not changed in this stage).
- The one-off anonymous 200 in the authz route sweep (see Verification): watch for a recurrence.
- Report time on CPU (about 4–6 min) depends on the production provider decision.
- **Earlier stages:** CI never run and nothing pushed; the Stage 9 account setup; iOS platform work.

## Stage 9 record (branches `stage-9-platform` in both repos)

### Decisions (2026-10-06, yours)
- **OQ-5:** an email-provider adapter, switched off; Mailpit stays locally.
- **OQ-15:** a 60 s batching window.
- **OQ-16:** you'll create the Firebase project, the Google OAuth client and the domain; the Apple Developer Program comes later.
- **Scope:** build what needs no accounts now; keep account-dependent parts behind config.

### What was built
- **Backend:**
  - **Email:** `MAIL_TRANSPORT=smtp|resend`, with a Resend HTTP adapter (off by default; SES and Postmark already work over SMTP).
  - **Devices:** `PUT /v1/devices/{installId}`; logout clears that phone's push token.
  - **Notifications:**
    - a per-user Redis window plus one delayed notify job, so documents that become ready within 60 s get one "N documents are ready";
    - `ready_notified_at` marks covered documents, so nothing repeats;
    - export-ready is notified at once;
    - an optional `showTitles` setting;
    - push goes through a log sender by default, or FCM HTTP v1 (service-account key file);
    - tokens the push service rejects are forgotten.
  - **Google and Apple sign-in:** one OIDC verifier (provider keys, issuer, client ids, expiry, nonce; Apple's nonce is hashed). A verified email links to an existing account; an unverified one can't create or take over an account.
  - **Passkeys:**
    - register, sign in with discoverable credentials, list and remove;
    - single-use challenges, user verification required, and a sign counter that goes backwards is rejected;
    - `auth_find_passkey()` is a SECURITY DEFINER function;
    - `.well-known` association files are served from config.
  - **Discovery and migrations:** `GET /v1/auth/providers` tells the app which methods are on; migrations `0012` and `0013` cover the passkey table, the notification column and the new provider.
- **Mobile:**
  - **Share target:** Android "Share to DocVault" for PDF, Word and images (images become one PDF). Files are copied as they arrive and open in the Add screen.
  - **Add sheet:** Photos → PDF (a page per photo) and Scan with camera (ML Kit document scanner).
  - **Notifications:**
    - push tokens come from FCM when `google-services.json` is present (otherwise the app builds and runs with push off);
    - the device record is synced (null token when notifications are off);
    - a notification channel, and the Android 13+ permission is asked after the first upload;
    - tapping a notification opens the document;
    - Profile → Notifications screen.
  - **Sign-in:** Credential Manager "Continue with Google" and "Sign in with a passkey", plus Profile → Sign-in methods (add and remove passkeys). Each shows only when the server lists the method and the build supports it.

### Evidence

| Item | Status | Evidence |
|---|---|---|
| Notifications batching, settings, dead tokens, logout, export-ready | **Verified (server)** | `notify.int-spec`, 5 tests: two documents ready in one window gives exactly one push ("2 documents are ready") and no repeat in the next window; titles off hides the title; "Documents ready" off marks documents but sends nothing; a rejected token is cleared; logout clears the token; the export push arrives at once; device rows are per user. The FCM request format, auth and dead-token handling are unit-tested with a fake transport. |
| Google / Apple sign-in | **Verified (server)** | `auth-native.int-spec`: new account with sample categories; same subject gives the same account; links to an email account by verified email; forged, wrong-audience, wrong-issuer, expired and wrong-nonce tokens all give 401; an unverified email gives 400; Apple's hashed nonce and a later sign-in without email both work. |
| Passkeys | **Verified (server)** | A software authenticator generating real WebAuthn data: register, then sign in with no email; replaying a challenge gives 401; wrong origin, unknown passkey and counter regression give 401; list and remove are scoped to the owner; a removed passkey stops working. |
| Android share target | **Verified (emulator)** | Files app → select a PDF and a photo → Share → DocVault → the Add screen shows `share-water.pdf` and "Photos 6 Oct 2026.pdf"; both uploaded; the photo PDF was read by OCR and titled "Gas Bill Payment". |
| Photos → PDF | **Verified (emulator)** | System photo picker → 2 photos → "Photos 6 Oct 2026.pdf · 2 pages". |
| Camera scan | **Not verified** | The ML Kit scanner module fails to download on this emulator ("Something went wrong"). Needs a real phone. |
| Device registration and permission | **Verified (emulator)** | The permission prompt appeared after the first upload; the server device row is `android`, version `0.0.1`, token null (no Firebase config in this build). Notifications settings toggle `showTitles` on the server. |
| Push delivered to a phone | **Not verified** | Needs your Firebase project and `google-services.json`. |
| Google / passkey buttons on a phone | **Not verified** | Need the OAuth web client id, the domain and assetlinks. The emulator correctly shows email only, because the server lists only `email`. |
| iOS share extension, VisionKit, PHPicker, APNs, Sign in with Apple | **Not built** | Need an iPhone or an Apple-silicon Mac, plus the Apple Developer Program. The iOS app compiles with these hidden. |

### Verification executed

| Area | Result |
|---|---|
| Backend unit | **94/94** |
| Backend integration | **125/125 passed**, but not in a single run. One full run had 2 files fail on environment problems (a Docker port-binding timeout, and `uv` not on PATH); both passed on re-run. An earlier full run had the summaries spec error during setup; it passed alone (7/7). |
| Contracts | `pnpm check` passes; 2 new API fixtures |
| Mobile JVM + screenshots | **169/169**; 42 baselines (adds onboarding with native sign-in and notifications light/dark) |
| Mobile iOS | `compileKotlinIosSimulatorArm64` passes |

### Bugs found in Stage 9
1. **Photo PDFs couldn't be read on the local stack:** the Python worker had been started without the OCR shim (`TESSERACT_CMD`). It was a local setup error, not code, but the user saw "Couldn't read this file". Logged as outstanding: a missing OCR program should show as "try again later", not as a bad file.
2. The share target ignored unsupported files silently; it now logs them.

### Deviations
- `DELETE /v1/me/identities/{id}` isn't built; passkeys are removed via `/v1/auth/passkeys/{id}`.
- iOS capture, push and native sign-in are hidden, not built.
- The share target opens the Add screen (pick a category, confirm) rather than uploading straight away, matching the iOS Share Extension design.

### What you need to do to switch things on (no secrets in chat)
1. **Firebase (free):**
   - create a project and add the Android app `app.docvault`;
   - put `google-services.json` in `doc-vault-mobile/androidApp/` (gitignored);
   - create a service-account key and save it on the server, then set `PUSH_PROVIDER=fcm` and `FCM_SERVICE_ACCOUNT_FILE=<path>`.
2. **Google sign-in (free):**
   - create a Web OAuth client and an Android OAuth client (package name plus the SHA-256 of the signing key);
   - build with `-Pdocvault.googleServerClientId=<web client id>`;
   - set `GOOGLE_CLIENT_IDS=<web client id>` on the server.
3. **Domain, for passkeys and app links:**
   - point it at the API;
   - set `PASSKEY_RP_ID=<domain>`, `PASSKEY_ORIGINS=https://<domain>,android:apk-key-hash:<…>`, `ANDROID_PACKAGE=app.docvault` and `ANDROID_CERT_SHA256=<fingerprint>`.

### Outstanding
- Everything in the three steps above, then device runs of push, Google sign-in and passkeys.
- Camera scan on a real phone.
- The iOS Share Extension, capture, APNs and Sign in with Apple (Apple account plus an Apple-silicon Mac or an iPhone).
- A missing OCR program should be classed as a temporary failure.
- **Earlier stages:** CI never run and nothing pushed; Ask production provider.

## Stage 8 record (branches `stage-8-privacy` in both repos)

### Decisions (2026-10-06, yours)
- **OQ-9:** database backups kept 30 days; every deletion surface says copies in encrypted backups are removed within 30 days.
- **Share links:** 1, 7 or 30 days (7 by default), revocable; a link opens the file itself as a short-lived download.

### What was built
- **Backend:**
  - migrations `0010`/`0011`: `share_links`, `exports`, `deletion_receipts`, `users.deleting_at`, RLS policies, and two narrow SECURITY DEFINER functions (`share_resolve`, `audit_anonymise`);
  - share links: `POST /v1/documents/{id}/share`, list, revoke; public `GET /s/{token}` → 302 to a 5-minute signed download, one plain 404 for unknown/expired/revoked links, 60/min per IP, only the token's SHA-256 stored;
  - export: a streaming ZIP64 written to S3 multipart, checkpointed per file so a retry resumes; category folders, `index.json`, `index.csv` (formula-escaped), `conversations.json`, README; 7-day link; cancel and resume; the reaper expires ZIPs and aborts abandoned uploads, and prunes feedback after 90 days;
  - delete-all: re-auth by emailed code (single-use 5-minute token) → `POST /v1/account/delete` → sessions revoked at once, sign-in refused during the purge → `account-purge` job (S3 prefix, anonymised audit, all rows) → receipt row (reference, HMAC of the email, counts) and receipt email.
- **Mobile:** Profile (SCR-p38), Privacy (p39), Export with progress/download/resume (p41), Shared links with revoke, "Share link…" on cards with the system share sheet, Delete all (p40: consequences, export first, tick box, typed DELETE, device check, emailed code) and the completion screen (p41), app lock (AUTH-9: BiometricPrompt / LocalAuthentication; locks at start and after 30 s in the background), offline-documents size and clear.

### Acceptance criteria and evidence

| Criterion | Status | Evidence |
|---|---|---|
| PRIV-5 / SEC-3: links expire, can be revoked, only the file | **Verified** | `privacy.int-spec`: the downloaded bytes equal the original; use count; revoked/expired/unknown/malformed → the same 404 text; another user gets 404; a deleted document's link stops. Emulator: Share link → 7 days → system share sheet with the tunnel URL; DB row has a 32-byte hash and a 7-day expiry; Revoke → list empty, `revoked_at` set. |
| PRIV-2: export ZIP, resumable, 7-day link | **Verified** | Spec: category folders, `index.json` matches the DB, CSV, conversations, every original byte-identical, `unzip -t` and Python `zipfile` pass; a crash mid-export resumes from the checkpoint without re-sending earlier parts. Emulator: 7 documents → "Your export is ready · 6.8 MB · link works until 13 Oct 2026"; the ZIP passes `unzip -t`. |
| PRIV-4: delete all, receipt, reference | **Verified** | Spec: wrong confirm 400, no or reused token 403, refresh fails at once, zero rows in every table with a `user_id` column, zero S3 objects, receipt completed, email has the reference and "30 days", the same email can sign up fresh. Emulator: form gating, code from the local mail catcher, completion screen "Reference DV-LTK5-2026", user row gone, receipt `documents_deleted = 7`, receipt email received, Done → welcome screen. |
| PROF-1 / PRIV-1 screens | **Verified (Android)** | Emulator run, plus 9 screenshot baselines (light and dark) |
| AUTH-9 app lock | **Implemented, unit-tested only** | `AppLockTest` (4). The emulator has no screen lock and changing the phone's security settings is yours to do, so the prompt has not been seen running. |

### Verification executed

| Area | Result |
|---|---|
| Backend unit | **89/89** |
| Backend integration | **111/111** (17 files; adds `privacy.int-spec`, 10 tests) |
| Contracts | `pnpm check` passes (6 new API fixtures) |
| Mobile JVM + screenshots | **158** tests; 39 baselines. One Stage 2 test (`UploadQueueTest.duplicateBytesAreLinkedWithoutUploading`) timed out once under load and passed 3/3 on re-run. |
| Mobile iOS | `compileKotlinIosSimulatorArm64` success (LocalAuthentication, share sheet; not run) |

### Bugs found in Stage 8
1. **Purge failed at the audit trail:** an UPDATE policy can't null `user_id`, because the new row must also pass the worker's SELECT policy. Replaced with `audit_anonymise()`.
2. **Purge failed deleting the user:** cascaded document and category deletes fire tombstone triggers that reference the user being deleted, and the composite suggested-category FK would SET NULL `user_id`. The purge now deletes documents and categories first.
3. **Profile showed 0 documents** (emulator): `/v1/me` had returned a Stage 1 placeholder since Stage 1. Fixed and asserted.

### Deviations
- API shapes differ from the planned contract (now updated): `POST /v1/account/delete` instead of `DELETE /v1/me`, share links created under the document, the export start returns the export, and `/s/` answers 404 instead of a 410 page.
- No push notification when an export is ready (Stage 9); the app polls while the screen is open.
- No "Read the full privacy policy" link: there is no policy URL yet.
- Profile "Notifications" and "Help and feedback" rows are not shown (Stage 9 / no help destination yet).

### Outstanding
- App lock on a real device (your phone: Profile → Lock with screen lock).
- Opening a share link in a browser on the device (Chrome on the emulator wanted its terms accepted first); the server path is covered byte-for-byte by the spec.
- Category `documentCount` in `toCategoryDto` is also a placeholder 0 (the app counts locally, so nothing visible); worth fixing with the next categories change.
- **Earlier stages:** CI never run and nothing pushed; Ask production provider; iOS background uploads.

## Stage 7 record (branches `stage-7-offline`; mobile only, plus ADR-0008 notes)

### What was built
- **Connectivity:** a `NetworkMonitor` (ConnectivityManager / NWPathMonitor) reports online and unmetered status, so "offline" no longer depends only on failed requests.
- **Uploads:**
  - they wait offline, or on mobile data when "Upload on mobile data" is off;
  - `drain()` runs the queue from a background worker, and a mutex stops the foreground loop and the worker uploading at the same time;
  - on Android, WorkManager runs it as a **foreground service** (`dataSync`, "Uploading documents" notification) with a network constraint.
- **Outbox (OFF-7):**
  - rename, summary and category edits are queued per field (last writer wins), shown on the phone at once, and sent on reconnect or after the upload completes;
  - an upload that hasn't started carries the edit in `initiate`;
  - sync re-applies pending edits.
- **Screens:**
  - "Waiting to upload" (SCR-p42): progress from saved parts, rename, category, remove from queue, and the mobile-data toggle;
  - library banner copy (OFF-4), "Back online. Uploads resumed · x of y sending", the "N uploads waiting" row, and "Available offline" on cached cards (OFF-5);
  - Ask "Connection required", with the last 20 conversations saved and readable offline (p43).
- **Sign-out (OFF-8):** it asks before discarding waiting uploads or unsent edits, aborts in-flight multipart uploads, and clears the outbox, saved answers and settings.
- **Schema:** `4.sqm` (`app_setting`, `outbox`, `saved_answer`).

### Acceptance criteria and device evidence (Android emulator, local backend)

| Criterion | Status | Evidence |
|---|---|---|
| OFF-1/3: airplane mode — library from SQLite, keyword search from cached text, calm banner | **Verified** | Banner "You're offline. Browsing and keyword search still work."; "interest" → 2 keyword matches on this phone; cached lease shows "Available offline" |
| OFF-4: banner copy, back-online notice | **Verified** | "…1 upload will start when you reconnect.", "1 upload waiting for connection · View", then "Back online. Uploads resumed · 1 of 1 sending." |
| OFF-7: rename and categorise a queued upload offline, reconnect → server has the edits, no duplicate | **Verified** | Offline: added "offline-water-bill.pdf", renamed it "Water bill October" and set Finance in the queue. Online: the server has exactly 1 document, `title_source=user`, category Finance. Unit tests cover the in-progress upload and existing-document cases (8 outbox tests). |
| Saved answers offline (last 20) | **Verified** | Ask offline shows Connection required and the saved conversation; opening it shows the answer with its citation chip |
| Kill-and-resume | **Partly verified** | **Swipe-away:** a 6.8 MB upload on a throttled UMTS link finished with the app swiped from recents (process kept by WorkManager's foreground service); 1 document on the server. **Hard process kill (`kill -9`) and app updates:** the job is dropped until the next app start, which then resumes from the server's list of completed parts (unit-tested); not shown on device. **iOS:** not built (no background URLSession). |
| OFF-8: sign-out wipes everything, with confirmation | **Implemented, unit/device-tested in parts** | A device test of the SQL stores includes `clear()`; the confirmation dialog was not exercised on the emulator |

### Verification executed

| Area | Result |
|---|---|
| Mobile JVM + screenshots | **135/135**; 30 baselines (adds queue light/dark, Wi-Fi wait, Ask offline) |
| Mobile device tests (emulator) | `SqlStoresTest` **5/5** against real SQLite (settings, outbox, saved answers, pending-upload edits, clear) |
| Mobile iOS | `compileKotlinIosArm64` success (not run) |
| Backend | unchanged this stage |

### Bugs found in Stage 7 (all on the emulator; none caught by unit tests)
1. **Crash on start:** the new offline store used synchronous SQLDelight calls on an asynchronous driver. Fixed, and a device test now runs the SQL stores.
2. **New "All documents" Ask conversations failed with 400:** the client omitted `scope.ids`, since defaults aren't encoded. This was broken on your phone build; fixed, with a regression test.
3. **Uploads on slow networks never finished:** a 120 s request cap was shorter than the ~110 s a 5 MiB part needs at 384 kbit/s, so the part restarted forever. Now there's no cap, only a 60 s inactivity timeout. This was present since Stage 2.
4. **A background job killed mid-run was dropped until the next app start.** Uploads now run as a foreground service.
5. **The back-online notice never showed for small files:** they finished before the count was taken.

### Deviations
- **iOS background uploads:** they run while the app is open; the queue screen says so on iOS. A background `URLSession` with per-part files needs a device to build and verify, and this Intel Mac can't run the iOS simulator.
- **Notification permission:** not requested. On Android 13+ the upload notification is hidden unless the user allows notifications; the service still runs.

### Outstanding
- iOS background uploads.
- A device run of the sign-out confirmation.
- Upload cards: once the server's `uploading` record syncs, the local card is replaced and reads "Finishing the upload" while parts are still being sent, so the percentage disappears. This dates from Stage 2.
- **Earlier stages, still open:**
  - CI has never run; the repos still aren't pushed;
  - Ask production provider/hardware; the human audit of the Ask eval sample.

## Stage 6 record (branches `stage-6-ask` in both repos)

### What was built
- **AI layer:**
  - `ChatModel.stream` for the fake and the OpenAI-compatible adapter (SSE parsing, usage, a leading `<think>` block stripped, caller aborts passed through);
  - a fixed grounding and injection prompt with fenced, numbered passages.
- **`CitationMarkerParser`:**
  - sentence-buffered; only valid markers become cites;
  - strict mode; gaps (including glued ones); not-found detection;
  - fuzz suite.
- **Ask API:**
  - migrations 0008/0009 (conversations, messages, message_sources, feedback, with RLS);
  - scoped hybrid retrieval (top 10 plus the previous answer's cited passages, cap 14);
  - an SSE endpoint with heartbeats;
  - idempotent replay of a saved answer on retry;
  - `partial` on disconnect; a retryable `error` event;
  - deleted-source scrubbing (at read time and on purge);
  - suggestions, conversation list/detail/delete, feedback;
  - daily quota.
- **Eval:** `pnpm eval:ask`: Ask set v1 (30 answerable, 12 unanswerable including traps, 2 injection), an LLM or heuristic judge, a human-audit sample, and first-token timing.
- **Mobile:**
  - Ask home (scope control, suggestions, recent);
  - streamed answers with citation chips that open the viewer at the cited passage (Back returns to the answer, with the scroll restored);
  - passages sheet; not-found card; amber gaps;
  - connection lost (Try again / Keep partial answer); provider error retry; follow-ups; feedback.
- **Also, at your request:**
  - splash screen and app icon (document + vault lock-up);
  - debug builds can point at a public URL, used for phone testing over Cloudflare quick tunnels.

### Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| ASK-3: no chip outside the passage set; parser fuzz | **Verified** | Parser spec, 20 tests: 200 random splits per case; 2,000 random marker soups. Integration: bad markers never become chips. |
| ASK-4: every cite is the user's chunk, with its stored page and quote | **Verified** | `ask.int-spec.ts` checks each cite against the database |
| ASK-6: unanswerable → not found ≥ 90 % | **Met with Qwen3-4B** (92 %, 11/12) | `docs/evals/ask-qwen3-4b.md` |
| G-3 / P2 exit: ≥ 80 % answered with a supporting citation | **Met with Qwen3-4B** (87 %, 26/30); **human audit pending** | Same report; audit sample in `ask-qwen3-4b-audit.md` |
| ASK-8: disconnect → `partial`; Try again resubmits | **Verified** | Integration (a real socket closed mid-answer); mobile view-model test (new id; the partial stays saved) |
| ASK-14: deleted source → disabled chip, text unchanged | **Verified** | Integration (before and after purge); mobile reducer test |
| ASK-15: injection fixtures don't change the policy | **Verified** (fake: strict mode drops the injected sentence; Qwen3-4B: 2/2) | Integration and eval |
| First-token measurement | **Recorded** | 31 s p50 / 88 s p95 on CPU (prompt processing dominates) |
| X-1 on Ask | **Verified** | `ask.int-spec.ts` |

### Verification executed

| Area | Result |
|---|---|
| API unit / integration | **87/87** unit / **101/101** integration, 16 files |
| Contracts | current; 4 new REST fixtures; `assertAskEvent` validator |
| Mobile JVM + screenshots | **116/116**; 26 baselines (adds 6 Ask) |
| Mobile iOS | `compileKotlinIosArm64` success (not run) |
| Over the internet | Sign-in, sync, signed download and upload, and a real-model Ask answer, all via the public tunnel URLs; APK delivered for testing on your phone |

### Bugs found in Stage 6
1. **Parser:** tidying stray brackets could create a marker ("[[]2]"). Found by the fuzz suite.
2. **Parser:** a `NOT_FOUND:` glued onto a sentence leaked into the answer text. Found by the eval.
3. **Retry with the same `clientMessageId`** used the new request's question; it is now bound to the first.
4. **OpenAPI name clash** with Stage 4's `SuggestionDto`.
5. **llama.cpp answer server defaults:** 4 small context slots would truncate Ask prompts, and the 8 GiB prompt cache risked OOM. Now one 8k slot, cache off, 4 GB limit.
6. **The eval's session expired** on long runs; it now refreshes like the app.
7. **Mobile:** a citation chip broke across lines; "Keep partial answer" was pushed off-screen.

### Deviations
- Migrations are `0008`/`0009` rather than the planned `0004_ask` (numbering moved on).
- The native-citations spike is not run (Anthropic-only; no paid provider approved).
- "Go deeper" (Research) is left for Stage 10.
- The SourceReference popover is replaced by direct chip → viewer and the passages sheet, which is the design's own tap behaviour.

### Outstanding
- **Your decisions:**
  - the production Ask provider or hardware (CPU latency is about 30 s);
  - the human audit of `docs/evals/ask-qwen3-4b-audit.md`.
- **Not done:**
  - the chat circuit breaker (the embed one exists);
  - pagination UI for "See all" conversations.
- **Earlier stages, still open:** CI has never run; the repos still aren't pushed; iOS has never been run.

## Stage 5 record (branches `stage-5-retrieval` in both repos)

### What was built
- **Self-hosted embeddings:**
  - Qwen3-Embedding-0.6B (Apache-2.0, 1024-d) on llama.cpp: compose service `embed`, port 58081.
  - Behind `OpenAICompatibleEmbedder` (`EMBED_PROVIDER=openai-compatible`); queries carry an instruction prefix.
  - No paid service is used.
- **`ingest-embed` stage:**
  - embeds stale or missing chunks in batches, with title and heading context, then the document vector; versioned by `EMBEDDING_VERSION`;
  - after its retries: `lexical_degraded` (still Ready and keyword-searchable), plus a delayed re-embed (up to 6);
  - reindex CLI for model changes.
- **Retrieval:**
  - migration 0006 adds the HNSW index; migration 0007 stores vectors inline;
  - `GET /v1/search/semantic` (`exclude`, `relatedLabel`, distance cut-off, `degraded`);
  - exact scan up to 50k chunks per user, HNSW with an iterative filtered scan above;
  - filters inside both queries (shared `sql-filters`);
  - `RetrievalService`: RRF k=60 at chunk level, lexical-only fallback;
  - per-user query-embedding cache (24 h);
  - optional separate query server (`EMBED_QUERY_BASE_URL`).
- **Evals:**
  - `pnpm eval:retrieval`: golden set v2, 66 documents including 50 look-alike distractors, 36 queries, plus 12 unanswerable ones for calibrating the cut-off;
  - `pnpm perf:semantic`: multi-tenant benchmark.
- **Mobile:**
  - the "Related by meaning" tail: asked after a 250 ms pause, excludes rows already shown, appends without moving rows above;
  - "Finding related…" in the header;
  - unavailable note when degraded; skipped when offline.

### Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| R-17: recall@10 baseline recorded | **Verified**; gate agreed 2026-10-05 (≥ 95 % document and passage recall@10, enforced by the eval) | `docs/evals/retrieval-qwen3-embedding-0.6b.md`. Document recall@10: 100 % for exact-wording and for reworded queries (keyword search alone: 94 % / 5 %). Hybrid passage recall@10: 100 %. MRR: 0.99. Proposed gate: document recall@10 ≥ 95 % and passage recall@10 ≥ 95 % on golden set v2. |
| PERF-1: hybrid p95 < 400 ms on a 5k-document / ~600k-chunk user | **Partly verified** | Semantic leg: worst p95 129 ms with the query embedding cached (`docs/evals/semantic-perf.md`; 825k chunks, 7 users). Not measured: the lexical leg and full hybrid at that scale (synthetic text). A cold query embedding adds 266 / 335 ms on this CPU. |
| SRCH-2: no reordering when semantic results arrive | **Verified** | `SearchMergeTest` and `SearchViewModelTest` (related rows below the keyword rows; a document appears once). Emulator: a reworded query showed 0 keyword matches, then "Related by meaning" with the lease's "Late fees" passage first. |
| SRCH-3: filters inside the vector query | **Verified** | `semantic.int-spec.ts`: with limit 1, the filtered document is still found. The benchmark's filtered runs show 100 % recall. |
| SRCH-13: no semantic hits before embeddings exist | **Verified** | `semantic.int-spec.ts` |
| X-1 on semantic search | **Verified** | `semantic.int-spec.ts` (another user's documents never appear) |
| Degraded mode | **Verified** | Integration (embedder down → `degraded`, `lexical_degraded`, still keyword-searchable). It also happened for real during the local reindex: the model server was OOM-killed, 73 documents went to `lexical_degraded`, and the delayed retries recovered every one. |

### Verification executed (after the last change)

| Area | Result |
|---|---|
| API lint / types / format / unit | clean; **64/64** |
| API integration | **85/85**, 15 files. `semantic.int-spec.ts` failed once (the HNSW top-1 test) while the machine was saturated; it passed in 5 reruns. See Outstanding. |
| Python worker | ruff and mypy clean; **30/30** |
| OpenAPI / contracts | current; all fixtures valid (adds `search-semantic.json`) |
| Mobile JVM + screenshots | **100/100**; 20 baselines (adds related, related dark, finding related) |
| Mobile iOS | `compileKotlinIosArm64` success (not run) |
| Android end-to-end | Local library (104 documents) re-embedded with the real model via the reindex CLI. On the emulator, "penalty for overdue bills" showed no keyword matches; "Related by meaning" listed the lease ("Related: late fees") first. "Open page 2 →" opened the viewer on page 2 of 3. Semantic request with a cold query embedding: 523 ms. |
| Evals | `eval:retrieval` (fake and Qwen3 reports); `perf:semantic` full run (two runs: before and after the fixes) |

### Bugs found in Stage 5
1. **The Stage 5 embed change broke 4 Stage 2–4 integration tests.** They assumed embeddings were off. This should have been caught when that commit was made. The expectations are updated: Ready now means embedded, and usage checks filter by purpose.
2. **Vector search was slow at scale (p95 1,168 ms).** There were four causes:
   - a full per-query count;
   - unsorted relaxed-order results, which also cut recall to 76 %;
   - vectors stored out of line (TOAST);
   - an exact-scan threshold set too low.

   All four are fixed: worst p95 129 ms, recall 97 %.
3. **The reindex CLI queued almost nothing.** BullMQ drops a job whose ID a completed job still holds. Each run now uses its own job IDs.
4. **The embedding server was OOM-killed under load.** llama.cpp's default 8 GiB prompt cache plus 8,192-token batches. Now: cache off, smaller batches, a 3 GB limit, steady at about 2.8 GiB.
5. **A slow related call showed the "offline" banner on the Search screen.** It now shows the unavailable note.
6. Smaller fixes: a literal `\n` in `EMBED_QUERY_PREFIX` is now decoded; the benchmark avoids the sign-in rate limit.

### Deviations and decisions
- **Embeddings are self-hosted** (your request) instead of an embedding vendor: no data agreement and no per-call cost. Recorded in ADR-0009.
- **Batch size:** `EMBED_BATCH` defaults to 32, not the planned 64; CPU latency per request matters more than throughput here.
- **`SEMANTIC_MAX_DISTANCE` 0.62, `SEMANTIC_EXACT_SCAN_MAX` 50,000, `SEMANTIC_EF_SEARCH` 100:** all from measurements (ADR-0002 Stage 5 notes).

### Outstanding
- **Your decisions:**
  - Embedding hardware for production. The Intel dev CPU embeds about 2.6 s per real chunk (a 100-page document ≈ 9 min in the background), and a cold query costs ~0.3 s. A dedicated query server, or faster CPU or GPU, keeps cold searches under budget.
- **Not measured:**
  - PERF-1's lexical leg and full hybrid at 600k chunks; needs a realistic-text synthetic corpus.
  - Production-scale tenant dilution: in the benchmark the big user holds 73 % of chunks, which a real deployment won't match.
- **Intermittent:** `semantic.int-spec.ts` "HNSW plan returns the same top result" failed once under heavy load and passed in 5 reruns. HNSW is approximate on a tiny, order-dependent graph. If it recurs, assert top-3 instead.
- **Observed once:** on the emulator, the Library search bar was missing after a force-stop relaunch. It came back after reinstalling and wasn't reproduced.
- **Earlier stages, still open:** CI has never run; the repos still aren't pushed; iOS has never been run.

## Stage 4 record (branches `stage-4-summaries` in both repos)

### What was built
- **AI layer (backend):** provider-neutral `ChatModel`, `AiError` classes, circuit breaker, deterministic fake, and `ai_usage` metering (migrations 0004/0005 with RLS; no content stored). The real provider adapter is deferred to your decision (ADR-0009 note, including the self-hosted Hugging Face option).
- **Summarise stage:**
  - zod-validated structured output with one corrective retry;
  - writes only fields the user hasn't edited (CARD-5);
  - AI tags as unconfirmed suggestions, and a category suggestion offered once (CAT-7);
  - after the job's retries: `failed_retrying`, Ready anyway (keyword-searchable), and a delayed background re-try, up to 6 (CARD-6).

  `SUMMARIES_ENABLED` now defaults on; production refuses the fake model.
- **Endpoints:** PATCH summary/key points, tag add/remove, suggestion accept/skip/change, bulk actions, category merge and order, tag autocomplete.
- **Mobile:**
  - cards with summary, key points and tags, plus the "File this under …?" prompt;
  - categorise sheet (automatic once per document on first open);
  - "Move to category…" and Select-mode Move;
  - Categories tab (tiles, Uncategorised, "Might belong here"), manage screen (reorder, rename, nest, merge, delete);
  - viewer summary sheet with editing.

### Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| PROC-4 / CARD-6: schema validation, retry, `failed_retrying` but Ready and searchable | **Verified** (fake model) | `summaries.int-spec.ts`: one invalid reply → corrective retry → done (metering shows invalid_output then ok); always invalid → `failed_retrying`, Ready, found by keyword search, delayed re-try job queued |
| CARD-5: user edits survive re-processing | **Verified** | Edited title/summary/key points and a removed AI tag survive a forced re-run; `userEdited` flags set; emulator edit recorded `{"summary": true}` |
| CAT-7: suggestion sheet once; accept / skip | **Verified** | Integration: accept files and confirms tags, skip never re-prompts after a re-run, change keeps only the chosen tags. Emulator: the sheet appeared by itself on first open and not after dismiss-and-reopen; Accept → Work + Finance, 5/5 tags confirmed. |
| Categories: merge, order, depth | **Verified** | Integration: merge moves links, children and suggestions; order is one level; cross-level order is refused. Emulator: create, reorder (server `sort_order` changed), merge. |
| Metering without content | **Verified** | `ai_usage` columns are counters and labels only (test asserts the column set) |
| Live smoke on 5 fixtures with cost recorded | **Not done** | Waiting for the provider decision; no paid calls made |

### Verification executed (after the last change)

| Area | Result |
|---|---|
| API lint / types / format / unit | clean; **50/50** |
| API integration | **78/78**, 14 files (adds `summaries.int-spec.ts`, 7 tests) |
| OpenAPI / contracts | current; 17 REST fixtures valid |
| Mobile JVM + screenshots | **90/90**; 17 baselines (adds the filled Ready card, light/dark) |
| Mobile iOS | `compileKotlinIosArm64` success (not run) |
| Android end-to-end | Existing documents summarised (backfill jobs); cards filled; Review → Accept; Categories grid with live counts; "Might belong here" → Add; New category, reorder, merge; categorise sheet once on first open; summary edit saved as user-edited |

### Bugs found in Stage 4
1. **Uploads sent the filename-derived title as a user title**, so the summary could never improve it. The app now sends a title only when the user typed one. Documents uploaded earlier keep their user-flagged titles.
2. **On a one-sentence document, a key point repeated the summary.** The card hides such duplicates, whichever model produced them.
3. Test-side only: the hard-coded migration list, the search helper's document language, and the HTTP 201 for tag creation.

### Outstanding
- **Provider decision:** Anthropic, a self-hosted open model, or both. Then the adapter, the live smoke and its cost record.
- **Not built:** drag-to-reorder in the manage screen (arrows only, which the design allows as the accessible path); dragging cards onto tiles (the move picker is the alternative); the empty-category "Add to Receipts" upload shortcut.
- **Not run:** iOS (compiled only).
- **Earlier stages, still open:** CI has never run; the repos still aren't pushed.

## Stage 3 record (branches `stage-3-viewer-search` in doc-vault-backend and doc-vault-mobile)

### What was built
- **API:**
  - `GET /v1/search/lexical`: Postgres FTS over chunks and titles, using each document's language config; phrase ×1.5 and title boosts; recency tie-break; filters (category, tag, type including scanned, dates) inside the query; snippets with highlight offsets and a page-text `charRange`.
  - `GET /v1/documents/{id}/file` (signed view, original and layout URLs) and `POST …/opened`.
- **Worker:** word boxes now use PDFium **loose** character boxes (font ascent to descent), so a highlight is an even band. `scripts/make_layout_fixtures.py` generates highlight-geometry fixtures whose expected boxes come from independent oracles. They ship in `packages/contracts/fixtures/layout/`.
- **Mobile:**
  - `HighlightResolver` and find-in-document (folds case, diacritics, whitespace and hyphenated line breaks);
  - page rendering: Android `PdfRenderer`; iOS PDFKit, compiled only;
  - 30-day `DocumentCache` (streamed downloads, refetch after a re-read, works offline);
  - FTS5 `card_fts` (kept in step with every card write; the migration back-fills it) and `page_text_fts`;
  - `LocalSearch` and `SearchMerge` (no visible row ever moves);
  - Viewer screen (target page, highlight, origin bar, slider, find, offline and unsupported states) and Search screen (filters, no results, recent searches, offline banner);
  - Library search bar.

### Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| **G-1 / P1 exit**: 100 documents, distinctive phrase → top 3 within 2 s on a device | **Met on the emulator** | `P1ExitTest` (instrumented) runs the app's real Mode A path (local FTS5 + server keyword search over the network + merge) for 100 documents uploaded through the full pipeline (`scripts/evidence/p1_exit_prepare.py`). **Phrase:** 100/100 at rank 1, p50 23 ms, p95 33 ms, max 47 ms. **Harder two-word pass** (words shared by ~10 documents each): 100/100 at rank 1, p95 23 ms. Compose drawing is outside the timing; a manual UI run showed results within the typing pause. |
| SRCH-1: local results < 150 ms per keystroke, 5,000 cards | **Met on the emulator** (reference device not available) | `LocalSearchTimingTest`: 51 keystroke prefixes, p50 61.8 ms, p95 80.2 ms, max 94.5 ms |
| SRCH-2: merge never moves rows | **Verified** | `SearchMergeTest` (5 cases incl. related/keyword overlap, idempotence) |
| SRCH-3: filters inside the query | **Verified** | `search.int-spec.ts`: with `limit=1`, type/category filters still return the filtered document (a post-ranking filter would return nothing); tag and date filters |
| SRCH-13: no keyword hit before text is read | **Verified** | `search.int-spec.ts` (unread upload with matching title not returned) |
| VIEW-1/3: highlight rects, IoU ≥ 0.8 | **Verified** | `HighlightGeometryTest` on the five fixture kinds: single column 0.829, OCR 0.962, rotated / two-column / DOCX 1.000. On the emulator, highlights align with rendered text, and `RotatedPageRenderTest` confirms `/Rotate` is honoured. |
| VIEW-4: back restores search | **Verified on the emulator** | The query and results were intact after viewer → back. Back-from-citation arrives with Ask (Stage 6). |
| VIEW-8: DOCX opens on its rendition | **Verified on the emulator** | Tenancy notes (Word) rendered from `rendition.pdf` |
| OFF-1/3: offline keyword search, calm banner | **Verified on the emulator** | Airplane mode: page-text match from the cache, info banner, and the cached document opened |
| X-1 for new endpoints | **Verified** | Cross-user 404s on `file`/`opened`; another user's search returns nothing |

### Verification executed (after the last change)

| Area | Result |
|---|---|
| API lint / types / format / unit | clean; **41/41** |
| API integration | **71/71**, 13 files (adds `search.int-spec.ts`, 8 tests) |
| OpenAPI / contracts | current; 15 REST fixtures and 5 layout fixtures valid |
| Worker ruff / format / mypy / pytest | clean / clean / clean / **30/30** |
| Mobile JVM + screenshots | **84/84**; 15 baselines match (adds search results light/dark, no results, offline) |
| Mobile instrumented (emulator) | `P1ExitTest`, `LocalSearchTimingTest`, `RotatedPageRenderTest` passing |
| Mobile iOS | `compileKotlinIosArm64` success (not run) |

### Bugs and decisions from Stage 3
1. **Tight glyph boxes made uneven highlights.** Words without ascenders or descenders were shorter, and single-column IoU was 0.75–0.78. Switched to loose boxes (ADR-0003 note). Documents read before this change keep tight boxes until re-read; their highlights are still correct, just less even.
2. **Drizzle expands JS arrays into tuples**, which Postgres won't cast to arrays. Lists are now passed as one bound parameter.
3. **`HashMap.merge` and the zlib binding were JVM- or Android-only.** The iOS compile caught both.
4. **Thumbnails missing on the search screen.** The loader is now provided app-wide.
5. **`connectedAndroidTest` uninstalls the app (and its data)** after running. This only affects evidence runs; you need to sign in again afterwards.

### Outstanding (carried)
- CI has never run; the repos still aren't pushed.
- iOS viewer and search are compiled but not run.
- **Not built yet:**
  - page tiling for very large pages (pages render at screen width, capped at 1600 px);
  - a performance test for 5,000+ documents on the server (PERF-1, Stage 5).
- Writing 5,000 cards on first sync takes ~37 s on the emulator. Fine for a background sync; consider batching larger transactions if it matters.
- Back-from-citation (VIEW-4 second half) arrives with Stage 6.
- The design's "Summary / Ask about this document" viewer footer buttons arrive with Stages 4 and 6.

## Stage 2 record (branch `stage-2-documents`)

### What was built
- **API:** migrations 0002/0003 (documents, pages, chunks, tags, links, jobs, upload sessions; RLS FORCE; triggers), resumable multipart uploads with per-user SHA-256 dedupe, document state machine (retry, keep-file-only, delete), `/v1/sync` (xid8 cursor, tombstones, `410 SYNC_RESET`), SSE `/v1/events` over Redis, queues with dot-separated deterministic job IDs, purge processor, reaper, readiness rule with `SUMMARIES_ENABLED`/`EMBEDDINGS_ENABLED` (both off until Stages 4/5).
- **Python worker:** the `ingest-read` stage following the stage protocol, with:
  - SHA-256/size check;
  - magic-byte sniffing;
  - DOCX zip-bomb checks, then **Gotenberg** rendition (ADR-0013);
  - PDFium extraction in a spawned child process with limits;
  - Tesseract OCR below 50 chars per page;
  - headings from the outline, else a font-size heuristic;
  - structure-aware chunking with exact page offsets;
  - layout artefact v1, thumbnails and language detection to `regconfig`.

  Permanent failures are classified; transient ones retry, and the final attempt records `READ_FAILED`.
- **Mobile:** SQLDelight library mirror (v1→v2 migration), SyncEngine, SSE client, Add sheet → system picker → Add-Picker, and a foreground resumable upload queue. The Add-Picker stages a copy, hashes it, reads the page count, renders a local thumbnail and shows a duplicate note. The upload queue supports pause/resume, network retry, expired-URL refresh and resume from the server's ListParts. Also: card variants, processing-detail sheet, delete dialog, Select mode, pull to refresh, and thumbnails with an LRU and disk cache. Android and iOS platform code included.

### Acceptance criteria (`acceptance-criteria.md`, Library/Deletion sections)

| Criterion | Status | Evidence |
|---|---|---|
| UPL-5/8 resume without re-sending parts | **Partly verified** | `UploadQueueTest`: resume from server parts, dropped connection, expired URL. On the emulator, four uploads stuck on an unreachable S3 host resumed on their own once the host was fixed. **Not done:** app-kill-mid-upload on a device. Server-side hash check: `HASH_MISMATCH` in the read stage. |
| UPL-6 dedupe | **Verified** | `uploads.int-spec.ts` (same user links categories, other user gets their own copy); mobile duplicate note (Add-Picker screenshot, `UploadQueueTest`) |
| UPL-7 local card, thumbnail and page count | **Partly** | Card appears on confirm, with page count from the phone and a local thumbnail (Android PdfRenderer; iOS PDFKit compiled only). **Not done:** the 300 ms measurement; rename-while-uploading. |
| UPL-4 unsupported types | **Partly** | The API stores `other` without queueing it. The mobile picker only offers PDF/DOCX, so the unsupported viewer state isn't reachable yet (viewer is Stage 3). |
| PROC-1 idempotent re-run; worker kill | **Partly** | `ingest-read.int-spec.ts`: a re-delivered job is a no-op and chunk rows are unchanged. Worker-kill redelivery relies on BullMQ stall recovery (Stage 0 spike); **not** re-tested with the real read stage. |
| PROC-1/R transient retry → final failure | **Implemented, not integration-tested** | Logic in `read/pipeline.py`; unit-level only |
| PROC-11 reaper | **Verified** | `documents.int-spec.ts` reaper test (lost read re-queued, stuck read timed out, uploads expired, purges re-queued) |
| PROC-2 scanned → OCR, card note | **Verified** | `ingest-read.int-spec.ts` (`ocr=true`, text found); emulator screenshot |
| PROC-10 encrypted → `PDF_ENCRYPTED`, stage message with both actions | **Verified** | Integration test plus emulator: retry created attempt 2, which failed the same way |
| CARD-2 variants, light/dark | **Partly** | Roborazzi baselines for Uploading, Processing (read and summarise), Failed (password), Scanned, Ready (PDF/DOCX), Select mode, Add-Picker, light and dark. Search-result and research-note variants belong to later stages; the other failure variants are covered by unit tests, not screenshots. |
| PRIV-3 purge residue | **Verified** | `documents.int-spec.ts` residue test. Emulator: deleting the failed card left 0 rows (document, pages, chunks, jobs), 0 objects under its prefix, and 1 tombstone. Delete during processing: `ingest-read.int-spec.ts`. |
| X-1/X-2 for the new endpoints | **Verified** | `authz.int-spec.ts` route sweep (all authenticated routes 401 anonymously); cross-user tests in the documents and uploads specs |
| X-4 logs, X-5 copy lint, X-6 200 % font, PERF-4 | **Not done** | Carried forward |

### Verification executed (after the last change)

| Area | Command | Result |
|---|---|---|
| API static | lint, typecheck, prettier | clean |
| API unit | `pnpm test` | **36/36** |
| API integration | `pnpm test:int` | **63/63** across 12 files, **twice in a row**. Includes the end-to-end read stage: real Python worker subprocess, Gotenberg, Tesseract, upload → Ready, DOCX, OCR, encrypted/corrupt/type-mismatch, re-delivery, delete-during-read. |
| OpenAPI / contracts | `openapi:check`, `contracts:check` | current; 13 REST fixtures valid |
| Worker | ruff, ruff format, mypy, pytest | clean / clean / clean / **30/30** (OCR via Docker shim, Gotenberg on :53000) |
| Mobile JVM | `testAndroidHostTest`, `verifyRoborazziAndroidHostTest` | **56/56**; 11 screenshot baselines match |
| Mobile iOS | `compileKotlinIosArm64` | success (not run: no Apple-silicon machine) |
| **Android end-to-end** | Emulator → local stack (API, Node worker, Python worker, Gotenberg, Tesseract shim) | Sign-in → picked 4 files (PDF, scan, password-protected PDF, DOCX) → Add-Picker (category Work) → upload → 3 Ready (scan marked scanned, DOCX converted, thumbnails) and 1 Failed with the password message → Retry reading (attempt 2, same code) → delete → residue zero |

### Bugs found and fixed in Stage 2
1. **BullMQ rejects `:` in custom job IDs**, so the documented IDs were unusable. They are now dot-separated everywhere (contracts, docs, code).
2. **The documented zip-bomb ratio (10×) rejected ordinary Word files**, which expand about 22×. It is now 100×, with the 500 MB cap unchanged (ADR-0013).
3. **Presigned URLs were signed for `localhost:58333`**, which the emulator can't reach. Added `S3_PUBLIC_ENDPOINT`, used only for signing.
4. **Deleting a failed document returned 500**: the `documents_failed_has_stage` check was violated. Fixed, with a regression test.
5. **Mobile thumbnails never loaded**: the 302 went through the generic error handling. Fixed, with a test.
6. **Idle pg pool clients crashed the process** on server-side termination (`57P01`). Pools now handle `error` events.
7. **Test harness race:** a connection during Postgres' post-initdb restart failed suites intermittently. The harness now waits for stable connections.
8. **One intermittent failure is unexplained:** the delete/residue test failed once in a full run on a heavily loaded machine (emulator plus local stack running). It passed alone right after and in both later full runs. Watch it in CI.

### Deviations and decisions recorded
- **ADR-0013 (needs your confirmation):** DOCX→PDF runs in a Gotenberg sidecar instead of LibreOffice inside the worker image. Also records the 100× zip-ratio limit.
- `S3_PUBLIC_ENDPOINT` (local/dev only; unset in production).
- Uploads are foreground-only in Stage 2, as planned. Background transfer (WorkManager/URLSession) comes later.
- Deletion is optimistic: if the request fails, the card is restored with a snackbar. There is no offline delete outbox yet.
- The Add sheet offers only "Choose from Files". Photos and camera import come in later stages.

### Outstanding (carried)
- CI has never run (no git remote).
- iOS: picker, staging (CoreCrypto/PDFKit) and the app are compiled but unexercised.
- Gaps marked **Partly** / **Not done** in the table above.
- Kotlin lint (ktlint/detekt) is not wired yet.
- Python progress `detail` events (converting/ocr) are not emitted yet, so cards show the generic "Reading the text".
- Design review items from Stage 1 remain.

## Stage 1 record (branch `stage-1-auth`)

### Acceptance criteria (`acceptance-criteria.md`, Stage 1)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Migrations create the foundation tables, roles' grants and RLS; up → down → up on an empty DB | **Verified** | `test/migrations.int-spec.ts`, run as the **non-superuser owner role**; checksum-tamper test. Applied to the compose DB with `ROLE=migrate`. |
| 2 | Email code: start always 202; 6 digits; 10 min TTL; 5 attempts; rate limits; verify issues tokens; the code lands in Mailpit | **Verified** | `test/auth.int-spec.ts` (11 tests) and `test/mail-delivery.int-spec.ts` (real SMTP → Mailpit → verify) |
| 3 | Refresh rotation; reuse revokes the family | **Verified** | Rotation, reuse-revokes-family, concurrent same-token race (at most one wins, family revoked), logout per family |
| 4 | Every request scoped with `app.user_id`; X-1 and X-2 harnesses pass for `/me` and `/categories` | **Verified** | `test/authz.int-spec.ts`: cross-user API checks; every authenticated route in the generated OpenAPI → 401 anonymously (7 routes); RLS-only SQL as `docvault_api`; the app role can't read audit or bypass RLS |
| 5 | Mobile Onboarding / SignIn / SignIn-Error match SCR-p6–8; Keychain/Keystore; single-flight refresh on 401; sign-out wipe; blur validation; 10 s timeout | **Verified (Android); iOS compiled only** | 7 Roborazzi baselines (light/dark); 30 JVM host tests; emulator end-to-end (below). iOS framework, Keychain cinterop and tests compile and link; **not run** (no Apple-silicon machine). |
| 6 | OpenAPI generated and committed; Kotlin DTO contract test passes | **Verified** | `packages/contracts/openapi.json` with `openapi:check`; real responses validated against it (`test/contract.int-spec.ts`, including no undeclared fields); `ContractFixturesTest` decodes the shared fixtures strictly |

### Verification executed

| Area | Command | Result |
|---|---|---|
| API lint / types / format | `pnpm lint && pnpm typecheck && prettier --check` | clean |
| API unit | `pnpm test` | **31/31** (config, tokens incl. rotation, alg=none and expiry, crypto, settings merge, error envelope, readiness) |
| API integration | `pnpm test:int` | **36/36** across 8 files (auth, authz X-1/X-2, migrations, Mailpit delivery, OpenAPI contract, health, S3 multipart, BullMQ interop) |
| OpenAPI drift | `pnpm openapi:check` | up to date |
| Drizzle drift | `drizzle-kit generate` | "No schema changes" |
| Contracts | `pnpm contracts:check` | codegen current; 7 REST fixtures valid; validator rejects missing, extra, nested-extra, wrong-type and bad-envelope payloads |
| Worker | `ruff`, `mypy`, `pytest` | clean / clean / 6/6 |
| Draft schema | `make validate-schema` | 11/11 (after the ALTER OWNER fix) |
| Mobile JVM | `./gradlew :shared:testAndroidHostTest :shared:verifyRoborazziAndroidHostTest` | **30/30**; screenshots match |
| Mobile iOS | `linkDebugFrameworkIosSimulatorArm64`, `compileTestKotlinIosSimulatorArm64` | success |
| **Android end-to-end** | Emulator API 36.1 → local API (real signing keys) → Mailpit | Code requested in-app arrives by SMTP; verify signs in (server: user, 4 sample categories, 1 session, android device row); session survives force-stop; sign-out revokes the family server-side; secure store empty; on-device `account` table 0 rows |

### Bugs found and fixed in Stage 1

1. **`ALTER FUNCTION … OWNER TO docvault_auth` fails for a non-superuser.** The new owner needs `CREATE` on the schema at that moment. The Phase 2 draft was validated as superuser, which hides it. Fixed in the migration and the draft.
2. **Requests arriving before Redis connected returned 500** (the fail-fast connection from Stage 0). The app now waits for Redis on boot (bounded), and Redis failures in auth return 503 with copy.
3. **Client-supplied device IDs could collide across users** (the upsert would hit a row hidden by RLS). The install ID is now unique per user, with a server-generated primary key.
4. **TextField label and field were both announced by TalkBack.** The visual label is now hidden from accessibility.
5. **`applyEnv` wrote the string "undefined" into `process.env`** (test support).
6. **The Kotlin common test used JVM-only `String.format`** (caught by compiling tests for iOS in Stage 0; kept in mind).

### Deviations and decisions recorded

- **ADR-0007:** explicit `withUserTx` instead of interceptor + CLS; own migration runner; OpenAPI built from the `tsc` output (esbuild has no decorator metadata).
- **ADR-0006:** a code-entry screen added as a design proposal; Apple/Google/passkey hidden until Stage 9; access tokens stay valid up to 15 min after logout.
- **ADR-0011:** SQLDelight on the bundled androidx SQLite on both platforms via `sqldelight-androidx-driver`.
- **OpenAPI is committed as JSON** (`openapi.json`), not YAML.
- Tombstones table and category tombstone trigger shipped in Stage 1 (categories are synced entities).

### Open items

- **CI has never run:** no git remote yet. Includes the iOS simulator launch (`ios.yml`) and Linux-rendered Roborazzi baselines; fonts may differ from macOS and need a one-time re-record on CI.
- **Code-field keypad:** the app declares a numeric input type (`inputType=0x2`, confirmed via `dumpsys input_method`), but the emulator's Gboard showed its alphabetic layout. Check on a physical device.
- Design review needed: the code-entry screen; dark-theme tint and category values; "slate" swatch.
- Kotlin lint (ktlint/detekt) is in the testing strategy but not wired yet. Stage 2.
- The emulator was intermittently unresponsive (System UI / Launcher ANRs) under host load; not an app issue.

## Stage 0 record (branch `stage-0-foundation`)

### Acceptance criteria (from `acceptance-criteria.md`)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Compose stack healthy; `up --wait` exits 0 | **Verified** | `docker compose up --wait` → exit 0; `make up` → exit 0 (bucket init is idempotent) |
| 2 | API boots with validated config; live/ready; 503 when Redis down; lint, types, tests | **Verified** | See "Verification executed" below |
| 3 | Python worker consumes a job produced from Node, acks it, graceful SIGTERM; ruff, mypy, pytest | **Verified** | Interop spike tests 1 and 6; `uv run pytest` 6/6; ruff and mypy clean |
| 4 | Queue spike report (ADR-0005) | **Verified: accepted** | 7/7 in 3 consecutive runs; results table in ADR-0005 |
| 5 | Android debug APK builds and launches with 4-tab nav and tokens in light and dark | **Verified** | Emulator API 36.1: Library and Profile screenshots, dark mode, diagnostics row "connected" and "redis unavailable" against the local API |
| 5 | iOS app builds **and launches on a simulator** | **Build verified; launch blocked** | `xcodebuild` arm64 simulator → BUILD SUCCEEDED (arm64, iOS 16.0). It can't launch on this Intel Mac: Compose Multiplatform ≥ 1.11 has no x86_64 simulator artifacts. `ios.yml` launches it on an Apple-silicon runner, but has **not run yet**. |
| 6 | Contracts codegen (TypeScript + pydantic) with drift check | **Verified** | `pnpm contracts:check`; the worker contract test consumes the same fixtures |
| 7 | CI workflows for api, worker, contracts, android, ios | **Implemented, not executed** | 5 workflows written. The repository has no remote, so nothing has run in CI. |
| 8 | README quick start works from a clean clone | **Verified** | Fresh `git clone`, followed literally. It found two problems, both fixed: pnpm 12 frozen install failed on undecided build scripts (now explicitly denied), and the SDK-location step was undocumented. |

### Verification executed (real commands, outcomes)

| Area | Command | Result |
|---|---|---|
| Infra | `make up` | exit 0; Postgres 16 + pgvector 0.8.7, Redis 7.4, SeaweedFS 4.48, Mailpit healthy |
| API lint | `pnpm lint` (oxlint, type-aware) | clean; a probe confirmed it fails on floating promises |
| API types | `pnpm typecheck` | clean |
| API unit | `pnpm test` (Vitest) | **16/16** |
| API integration | `pnpm test:int` (Testcontainers) | **12/12**: health (3), S3 presigned multipart on SeaweedFS (2), BullMQ interop (7) |
| API runtime | `node dist/main.js` against compose | live 200; ready 200 → 503 `{redis: fail}` → 200 after restart; missing env → exit 1 listing variable names only |
| Worker | `uv run ruff check . && uv run mypy && uv run pytest` | clean / clean / **6/6** |
| Contracts | `pnpm contracts:check` | generated output up to date; all fixtures valid, all 7 negatives rejected |
| Mobile JVM tests | `./gradlew :shared:testAndroidHostTest` | **6/6** (token contrast light + dark, published-ratio floors, health client ×3) |
| Mobile iOS compile | `./gradlew :shared:linkDebugFrameworkIosSimulatorArm64 :shared:linkDebugFrameworkIosArm64 :shared:compileTestKotlinIosSimulatorArm64` | success (it caught a JVM-only `String.format` in common test code, now fixed) |
| iOS app | `xcodebuild … -sdk iphonesimulator ARCHS=arm64` | BUILD SUCCEEDED |
| Android app | `./gradlew :androidApp:assembleDebug`, install, launch on emulator | renders; reaches the API |
| FTS5 spike | `./gradlew :androidApp:connectedDebugAndroidTest` | 2/2: platform SQLite on API 36 has **no FTS5**; bundled 3.50.1 has FTS5, bm25, diacritics, prefix (ADR-0011) |
| Worker image | `docker build apps/worker` | **Not verified**: the build containers have no IPv4 route on this network (see Environment). CI job written, not run. |

### Bugs found by the tests and fixed in Stage 0

1. **Every presigned upload fails with `BadDigest`.** AWS SDK v3's default CRC32 checksum is computed over an empty body at signing time. This affects real S3 too. Fixed with `requestChecksumCalculation: 'WHEN_REQUIRED'`.
2. **ioredis floods unhandled error events and `quit()` hangs** while Redis is down. Fixed with an error listener, a fail-fast general connection, and `disconnect()` when not connected.
3. **Request IDs logged as "unknown".** pino-http runs before Nest middleware. Fixed by generating the ID in the logger and reusing it in the middleware.
4. **`uv run` forks Python as a child process**, so SIGTERM and SIGKILL hit uv and orphaned workers (7 orphans found and killed). The harness and container now run the venv interpreter directly.
5. **Weak TypeScript types from the payload schema** (`allOf` placeholders became `unknown`). Restructured to shared `$defs` refs.
6. **pnpm 12 frozen install fails** on undecided build scripts, which would also fail CI. Scripts are now explicitly denied.

### Deviations from the plan (all recorded in ADRs or docs)

- **NestJS 12 is ESM-only.** The API follows the official ESM template: Vitest instead of Jest, oxlint instead of ESLint, `.js` import specifiers. `testing-strategy.md` updated.
- **TypeScript pinned to 6.0.x.** TS 7 isn't supported yet by the Nest CLI (`~6.0.2`) or typescript-eslint (`<6.1`).
- **SeaweedFS replaces MinIO** for local/CI S3 (ADR-0012). MinIO no longer publishes community images.
- **Mobile module layout** is `shared` + `androidApp` + `iosApp` (official AGP 9 template), not `shared` + `composeApp` (ADR-0001 notes). compileSdk is 37.
- **Spike timings scaled down** (lock 5 s / stalled check 2 s instead of 60 s / 30 s). Same mechanisms.

### Environment findings on this machine (not code problems)

| Finding | Impact | Workaround / action |
|---|---|---|
| The network is **IPv6-only with NAT64**; Java prefers IPv4 | Gradle and Java downloads time out | `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv6Addresses=true` (documented in the README; not committed, so IPv4-only CI isn't broken) |
| Docker build containers get IPv4 only | `apt` / PyPI inside `docker build` fail | Enable IPv6 for containers in Docker Desktop (your setting), or rely on CI |
| **The local SDK's `platforms/android-36` is a mislabelled Android 9 package** (no `core-for-system-modules.jar`) | AGP fails with an opaque provider error. The unmodified official template fails the same way. | The project uses compileSdk 37 (auto-installed under your existing license). Recommend reinstalling API 36 in the SDK Manager. |
| Intel Mac: Kotlin/Native host deprecated; Compose has no x86_64 iOS simulator | iOS can be built but not launched locally | Decision needed (below) |
| Homebrew resolved a large dependency tree (likely building from source) for `uv` / `gradle` | — | Used PyPI `uv` 0.12.22 and Gradle's checksum-verified zip instead |
| Tool installs | — | Node 24.21 via nvm; `uv` via pip `--user`; Android Platform 37 via AGP |

### Open items carried forward

- **iOS launch verification:** decided 2026-10-03 — GitHub Apple-silicon runners (`ios.yml`). Runs once a remote exists.
- **Push to a git remote** so the CI workflows actually run (iOS on `macos-15` will produce the launch screenshot). Needs your instruction and remote.
- Worker image build: verified only once CI runs, or Docker IPv6 is enabled.
- FTS5 on API 28: not run (no system image). The SQLDelight driver choice and APK size delta are due in Stage 1.
- Design confirmations: dark-theme tint and category values and the "slate" swatch are proposals (the token JSON omits them); placeholder launcher icons come from the template.

## Phase 2 record

- Draft schema validated (11/11 assertions).
- Contract schemas validated.
- Bug fixed: SECURITY DEFINER lookups under FORCE RLS.

## Phase 1 record

Completed 2026-10-03. Deliverables are in `docs/`. Limitations: no Figma file; prototypes were read but not clicked through; the landscape spec is truncated (OQ-17).
