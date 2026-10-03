# DocVault — Requirements Inventory

Status: **Reviewed (Phase 1); stands as the requirements baseline** · Sources: see `docs/source/README.md`

## How to read this

Every requirement has an ID, a **type**, and a source reference:

| Type | Meaning |
|---|---|
| **E** | Explicit. Stated in ARCH or the Product Design. Build it as written. |
| **I** | Engineering inference. Not stated, but needed for an explicit requirement to work. |
| **P** | Proposal. A conservative choice where the sources are silent. Needs approval (see `open-questions.md`). |
| **U** | Unresolved. The sources conflict or leave a decision open. Blocks the related stage until decided. |

**Phase** is the ARCH roadmap phase (ARCH p.12–13): **P1** Library (wk 1–4), **P2** Hybrid search + Ask (wk 5–8), **P3** Research + polish (wk 9–12), **L** Later (not v1).

Acceptance criteria live in `acceptance-criteria.md`, keyed by the same IDs.

---

## 0. Product goals and boundaries

| ID | Requirement | Type | Source |
|---|---|---|---|
| G-1 | Every uploaded document is findable within 2 s by keyword, meaning, category or tag. | E | ARCH p.1 |
| G-2 | Every document shows as a card with a summary and 3–5 key points before it is opened. | E | ARCH p.1 |
| G-3 | Answers carry citations, and each claim links to the page and passage it came from. | E | ARCH p.1 |
| G-4 | Works for a personal library of 10–5,000 documents on a mid-range Android or iOS phone. | E | ARCH p.1 |
| G-5 | User documents are never used to train models and can be deleted completely. | E | ARCH p.1, p.11 |
| B-1 | **Out of scope for v1:** multi-user sharing or collaboration, real-time collaboration, editing document contents, web clipping. | E | ARCH p.1, HO-5 |
| B-2 | **Later (not v1):** shared categories, web app, category suggestions from folder names, document comparison, outside-knowledge answers. | E | ARCH p.13, HO-5 |
| B-3 | No invented plan tiers, prices, file-size or file-count limits. | E | BRIEF constraints, HO-5 #1–2 |
| B-4 | "Share" means sharing **the file**: a copy through the OS share sheet, or an expiring, revocable link. It is not collaboration. | E | ARCH p.11, HO-5 #8, SCR-p26 |

---

## 1. Authentication and account (AUTH)

*User problem: get in quickly and securely on mobile, with no password friction.*

| ID | Requirement | Type | Phase | Screen | Backend / data / security notes | Source |
|---|---|---|---|---|---|---|
| AUTH-1 | Onboarding states the value in plain language, gives four privacy facts, and is short and skippable. | E | P1 | Onboarding (SCR-p6) | Static content | SCR-p6, HO-4 |
| AUTH-2 | Sign in or create an account with **email** (one "Continue" entry point: the server decides between sign-in and sign-up). | E | P1 | SignIn (SCR-p7) | Account-lookup endpoint must not reveal whether an account exists (rate-limit it, and give the same UX for both cases, e.g. an email code). | SCR-p7 |
| AUTH-3 | Email + **password** sign-in, with "Forgot password?" | E (design) / **U** (ARCH says "Email + passkeys") | P1 | SignIn-Error (SCR-p8) | argon2id hashing. Password reset needs transactional email. | SCR-p8 vs ARCH p.12 → OQ-4 |
| AUTH-4 | **Passkey** sign-in. | E | P1/P3 | SignIn, Profile | WebAuthn server. Needs a real domain with apple-app-site-association and assetlinks.json. | ARCH p.12, SCR-p7 |
| AUTH-5 | **Sign in with Apple** and **Google**. | E | P1/P3 | Onboarding, SignIn | Verify the ID token server-side. Apple sign-in is mandatory on iOS if Google is offered (App Store rule 4.8). | ARCH p.12, SCR-p6 |
| AUTH-6 | Inline validation runs on blur. The error banner is announced and focus moves to the first invalid field. A 10 s timeout turns the button into a retry ("Taking longer than usual"). | E | P1 | SCR-p8 | — | SCR-p8 annotations |
| AUTH-7 | Sessions use a short-lived access token and a rotating refresh token, stored in Keychain or Keystore. | I | P1 | — | Refresh-token reuse detection. Revoke all sessions on account deletion. | — |
| AUTH-8 | Profile lists the sign-in methods ("Passkey on this phone · Email · Google"). | E | P3 | Profile (SCR-p38) | Identities table | SCR-p38 |
| AUTH-9 | Optional **biometric app lock** (Face ID / BiometricPrompt), "Ask every time the app opens". | E | P3 | Profile | Local only | ARCH p.11, SCR-p38 |

## 2. Library and document cards (LIB, CARD)

*User problem: know what a file is without opening it, and browse a large library fast.*

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| LIB-1 | Library is the home tab: a feed of cards, newest first, with a document count. | E | P1 | Library-Home (SCR-p10) | Paginated feed from the local mirror | ARCH p.9 |
| LIB-2 | Search bar at the top of Library. Search is not a separate tab. | E | P1 | SCR-p10 | — | ARCH p.8, BRIEF |
| LIB-3 | Category chip row (All + user categories) filters the feed. Sample categories (Work, Finance, Personal, Manuals) are seeded and editable. | E | P1 | SCR-p9/10 | Seed on sign-up | ARCH p.9, SCR-p9 |
| LIB-4 | Sort: Recent / Name A–Z / Largest first (bottom sheet). | E | P1 | DS-3 | Server and local sort | ARCH p.9, DS-3 |
| LIB-5 | Pull-to-refresh, plus automatic background sync (no gesture-only path). | E | P1 | — | Delta sync (OFF-2) | ARCH p.9, HO-1 |
| LIB-6 | First-use empty state with an "Upload documents" button and a share-from-any-app hint. | E | P1 | Library-Empty (SCR-p9) | — | SCR-p9 |
| LIB-7 | Extended "Add" FAB on Library and Categories only. It hides on scroll-down and returns on scroll-up. | E | P1 | DS-3 | — | ARCH p.8, HO-3 |
| LIB-8 | "Select" mode in Library for multi-select actions (the alternative to long-press). | E | P1 | Doc-Actions (SCR-p26) | Bulk move and delete endpoints | DS-5, HO-1 |
| LIB-9 | The feed mixes documents and **Research notes**. | E | P3 | SCR-p10 | Feed union type | ARCH p.6, DS-4 |
| LIB-10 | A banner with a "Review" button and a badge on the Library tab show "N documents ready, confirm their suggested categories". | E | P1 | Feedback (SCR-p44) | Count of pending suggestions | HO-3, SCR-p44 |
| CARD-1 | Card anatomy: page-1 thumbnail (44×56, file-type label), title (2 lines), category badge (+N), metadata (type · pages · date), summary (≤160 chars, 2 lines), up to 3 key points, tag chips. | E | P1 | DS-4 | Server thumbnails at 3 sizes (PERF-6) | ARCH p.9–10, DS-4, HO-3 |
| CARD-2 | Card variants: **Ready · Uploading (with %, Pause, Choose category) · Processing (stage stepper: Uploading → Reading → Summarising → Ready, with an ETA past 10 s) · Failed (names the stage, the reason and the next step; Retry re-runs only that stage; "Keep file only") · Scanned/OCR (lower-confidence badge) · Search result (snippet replaces summary) · Research note.** | E | P1 (Research P3) | DS-4 | Per-stage status persisted (PROC-*) | DS-4, HO-3 |
| CARD-3 | The card is one screen-reader node: "{title}, {type}, {pages} pages, {categories}, {status}. {summary}", with actions exposed as custom actions. | E | P1 | — | — | HO-3 |
| CARD-4 | Tap opens the viewer. Long-press and the ⋯ menu open the same actions menu: Open, Ask about this document, Move to category…, Edit title/summary/tags, Share file…, Delete…. | E | P1 (Share P3) | SCR-p26 | — | ARCH p.9, SCR-p26 |
| CARD-5 | Every AI field (title, summary, key points, tags, category) is editable inline. **User edits survive re-processing.** | E | P1 | Viewer-Summary (SCR-p23) | Per-field "user-edited" provenance | ARCH p.10, DS-4 |
| CARD-6 | A failed summary does not block the document ("Summary unavailable right now, we'll retry in the background"). | E | P1 | DS-4 | Summary status is independent of searchability | DS-4 |

## 3. Upload and ingestion (UPL, PROC)

*User problem: get files in with zero effort and never wait on processing.*

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| UPL-1 | Add sheet: Choose from Files; Import from Photos (photos become a scanned PDF); Scan with camera (multi-page, edge detection). | E | Files P1; Photos and camera P3 | Add-Sheet (SCR-p18) | Platform document scanner (HO-5 E) | ARCH p.9, SCR-p18 |
| UPL-2 | Share-sheet import from any app opens a category picker, then the file is queued. | E | P3 | — | iOS Share Extension, Android share target | ARCH p.10 flow 4 |
| UPL-3 | Multi-select. The review screen lists the files with size and pages, plus an optional category ("Let DocVault suggest" or pick one). | E | P1 | Add-Picker (SCR-p19) | — | SCR-p19 |
| UPL-4 | Supported for reading: **PDF and DOCX**. Other types are kept as files with an "unsupported" viewer state, not rejected. No invented size limits. | E | P1 | Viewer-States (SCR-p25) | A server safety ceiling is still needed → OQ-11 | HO-5 #2 |
| UPL-5 | **Resumable** upload in 5 MB parts that survives app kills and network loss. Pause supported. | E | P1 | DS-4 | S3 multipart with presigned part URLs (ADR proposal) | ARCH p.2, HO-3 |
| UPL-6 | **SHA-256 dedupe:** the same file twice gives one record plus extra category links. The UI says "Already in your library, we'll link it instead". No re-upload. | E | P1 | SCR-p19/20 | Hash on device. Unique on (user_id, sha256), **scoped per user**. | ARCH p.2, HO-5 #3 |
| UPL-7 | The card appears immediately on pick, with a **local** thumbnail and page count. The user can rename or categorise while it uploads, and the edits apply when the server record exists. | E | P1 | SCR-p20 | Client-generated document ID so edits attach offline (proposal) | ARCH p.2, p.10 |
| UPL-8 | Offline queue: uploads wait, keep their chosen category, and resume by themselves, even after the app is closed. "Upload on mobile data" toggle (default: Wi-Fi only). | E | P1 | Offline-Queue (SCR-p42) | Android WorkManager; iOS background URLSession | ARCH p.10, SCR-p42 |
| UPL-9 | Batch snackbar ("2 uploading, 1 linked. Keep browsing."). Progress lives on cards, never in toasts. | E | P1 | SCR-p20 | — | HO-2 §2 |
| PROC-1 | Pipeline stages: **upload → parse (+OCR) → chunk → summarise → index (lexical + embeddings + doc vector) → notify.** Each stage is an idempotent queued job. A failure retries that stage only. | E | P1/P2 | — | BullMQ queues (BG doc) | ARCH p.2–3 |
| PROC-2 | OCR fallback when a page has fewer than 50 chars of text. The document is flagged `ocr=true` and shows a lower-confidence badge. | E | P1 | DS-4 | Tesseract in the worker | ARCH p.3–4 |
| PROC-3 | Parse keeps per-page text **with bounding boxes**. Chunks are structure-aware (heading, then paragraph), 300–500 tokens, 15% overlap, and keep `page_from`/`page_to` and `heading_path`. | E | P1 (parse), P2 (chunk) | — | `document_page` table (I) | ARCH p.3 |
| PROC-4 | Summarise in **one LLM call** over the first 8k tokens plus a chunk sample. Output: title, 2-sentence summary, 3–5 key points, 5 tags, suggested category, document type, language. | E | P1 | — | Validate against a schema before persisting | ARCH p.3 |
| PROC-5 | Embed in batches of 64. Store a **versioned** embedding per chunk, plus a document-level vector from the summary. | E | P2 | — | `embedding_version`; re-index job | ARCH p.3, p.6 |
| PROC-6 | Targets: 100-page PDF ready in under 45 s (budget), "roughly 20–40 s"; summary within 30 s for small files. | E | P1/P2 | — | — | ARCH p.3, p.11 |
| PROC-7 | Processing detail sheet (tap a processing card) shows each stage with timing and an OCR note. | E | P1 | SCR-p44 | Stage timestamps on job rows | SCR-p44 |
| PROC-8 | Notify: the card moves to Ready. Push one notification per batch ("2 documents are ready"). It can be turned off. | E | P1 (in-app), P3 (push) | SCR-p44 | APNs/FCM. Batching window → OQ-15 | ARCH p.3, HO-5 D |
| PROC-9 | Summarise once per unique file hash (cost control). | E / **U** | P1 | — | Scoped **per user** only; cross-user reuse is a privacy leak → OQ-10 | ARCH p.11 |
| PROC-10 | Password-protected or unreadable files fail at "Reading" with a specific message and the "Retry reading" / "Keep file only" actions. | E | P1 | DS-4 | Error taxonomy | DS-4 |
| PROC-11 | A document never stays in a processing state forever. Stuck jobs are detected and moved to failed or retried. | I | P1 | — | Reaper job | prompt AC |

## 4. Categories and tags (CAT, TAG)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| CAT-1 | Categories tab: 2-column tile grid with a tinted icon, name and count. Research-notes tile and Uncategorised tile ("N documents waiting for a category"). | E | P1 | Categories (SCR-p35) | Virtual tiles | ARCH p.9, SCR-p35 |
| CAT-2 | Create, rename, **merge**, **reorder**; one level of nesting (shown as "› Sub" in the parent tile). | E | P1 | Categories-Manage (SCR-p36) | `parent_id`; depth ≤ 1 enforced in the DB | ARCH p.6, SCR-p36 |
| CAT-3 | A document can be in **several** categories (many-to-many). | E | P1 | SCR-p36 | `document_category` | ARCH p.6 |
| CAT-4 | Move: drag a card onto a tile, **and** an accessible "Move to category…" multi-select picker. | E | P1 (picker), P3 (drag) | SCR-p36 | — | ARCH p.9, DS-5 |
| CAT-5 | Category feed with an empty state ("Drop files here or share from any app"), "Might belong here" suggestions and a scoped search bar. | E | P1 | Category-Empty (SCR-p37) | — | ARCH p.10, SCR-p37 |
| CAT-6 | 8 colour swatches (Work, Finance, Personal, Manuals, Research, teal, rose, slate). The label is always shown. | E | P1 | DS-2 | Store a token key, not a hex | DS-2 |
| CAT-7 | **AI suggestion sheet** ("File this under Finance?"): category plus suggested tags, with Accept / Change / Skip for now. It appears on the first open after Ready, **once per document**. Skip never re-prompts. Accept confirms the category and all suggested tags. | E | P1 | Categorise-Sheet (SCR-p21) | `suggestion_state` on the document | ARCH p.10, HO-3, HO-5 #4 |
| CAT-8 | Suggestions look like suggestions (dashed, muted, "Finance?", "· suggested") until confirmed. The choice is reversible from the card menu. | E | P1 | DS-4 | — | HO-2 §3 |
| TAG-1 | Tags have a source (ai/user) and a confirmed flag. AI tags stay muted until confirmed. Add or remove tags inline. | E | P1 | DS-4, SCR-p23 | `document_tag.source`, `confirmed` | ARCH p.7, HO-3 |

## 5. Search (SRCH)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| SRCH-1 | Keyword results on **every keystroke** in under 150 ms. | E | P1 | Search-Typing (SCR-p13) | Local SQLite FTS5 first (SCR-p13 annotation), plus a server lexical request (debounce 0, cancel the previous one) | ARCH p.11, HO-3 |
| SRCH-2 | Meaning-based results merge in under 400 ms, **appended under a "Related by meaning" divider; rows already shown never move or reorder**. Related rows explain themselves ("Related: cancelling cover"). | E | P2 | Search-Merged (SCR-p14) | Semantic request at a 250 ms debounce | HO-2 §5, HO-3 |
| SRCH-3 | Server retrieval: hard filters first (user, category, tags, type, date) applied **inside** both indexes; lexical top 50 with title and phrase boost; vector cosine (HNSW) top 50; **RRF k=60**; cross-encoder re-rank of the top 30 to keep 10; group by document with the best chunk as the snippet. | E | P2 | — | See ARCH-REV §4 on the lexical-vs-fused list conflict | ARCH p.4 |
| SRCH-4 | Search-result card: highlighted snippet, page and section path ("Page 7 · 4 Termination"), "Open page N →". | E | P1 | DS-4 | `ts_headline` or offsets; heading path | DS-4 |
| SRCH-5 | Filters sheet: category, tags, document type (PDF / Word / Scanned), date added (any / 90 days / this year / custom). Shows a result count ("Show 3 results"). | E | P1 | Search-Filters (SCR-p15) | Count endpoint | SCR-p15 |
| SRCH-6 | No-results state: suggestions, "Search all categories and types", alternative terms, recent searches, OCR hint. | E | P1 | Search-NoResults (SCR-p16) | Synonyms from a small thesaurus (optional) | SCR-p16, ARCH p.4 |
| SRCH-7 | "Ask about these N results" opens Ask scoped to those documents. | E | P2 | SCR-p14 | Ask scope = a document ID list | ARCH p.9 |
| SRCH-8 | Offline search: keyword only over this phone's cache, with an explicit banner ("Searching the 38 documents saved on this phone…") and a note about documents not yet cached. | E | P1 | Search-Offline (SCR-p17) | FTS5 over cards plus cached text | ARCH p.10, SCR-p17 |
| SRCH-9 | Query normalisation: lowercase, strip punctuation, detect language, optional cached synonym expansion. | E | P2 | — | — | ARCH p.4 |
| SRCH-10 | Per-user recency tie-breaker (recently opened documents win ties). | E | P2 | — | `last_opened_at` | ARCH p.5 |
| SRCH-11 | Degrade to lexical-only when the vector service is degraded. Cache query embeddings for 24 h. | E | P2 | — | Circuit breaker; Redis cache | ARCH p.11 |
| SRCH-12 | "Similar documents" from the viewer summary sheet, ranked by document vector. | E | P3 | SCR-p23 | Confirm before P3 (HO-5 B) | ARCH p.5, p.13 |
| SRCH-13 | Results only ever include documents the requesting user owns, including while documents are still processing. | I | P1 | — | RLS plus query predicates; tests | ARCH p.11 |

## 6. Document viewer (VIEW)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| VIEW-1 | **One viewer** is the destination for cards, search hits, key-point page links and citation chips. Contract: `open(documentId, page?, highlight?{chunkId\|text, pageBounds[]}, origin)`. | E | P1 (P2 for citations) | Viewer (SCR-p22) | Page bounding boxes from parse | HO-1, HO-3 |
| VIEW-2 | Native PDF rendering, page slider ("7 / 12"), prev/next. | E | P1 | SCR-p22 | — | ARCH p.9 |
| VIEW-3 | Opens at the target page with the passage highlighted, scrolled into view before the push transition ends. A citation origin shows a "Cited passage · page 7 · 5 Renewal · Back to answer" bar. | E | P2 | SCR-p22 | — | HO-3 |
| VIEW-4 | Back returns to the origin with state restored (query and results, or answer and scroll offset). | E | P1/P2 | — | Shared navigation state | HO-1 |
| VIEW-5 | Summary sheet: category, editable summary, **up to 5 key points each with a page link**, tags, "Ask about this document", "Similar documents". | E | P1 | Viewer-Summary (SCR-p23) | Key points need source pages (I) | SCR-p23 |
| VIEW-6 | Find in document: match count, list with page and snippet, step through matches. | E | P1 | Viewer-Search (SCR-p24) | Needs per-page text (online or cached) | ARCH p.9, SCR-p24 |
| VIEW-7 | States: loading ("Opening page 1 of 86 · 4.2 MB"), unsupported type (Open in another app / Remove), not cached and offline ("What the card already knows"). | E | P1 | Viewer-States (SCR-p25) | Short-lived signed URL | SCR-p25 |
| VIEW-8 | **DOCX**: platform viewer where available, otherwise an extracted-text view with the same highlight behaviour and "Open in another app". **Both open at the cited page.** | E / **U** | P1 | — | DOCX has no intrinsic pages → OQ-2 | HO-2, HO-5 C |
| VIEW-9 | The viewer header ⋯ menu offers the same actions as the card. | E | P1 | — | — | DS-4 |
| VIEW-10 | Opening a document updates `last_opened_at` and caches the file and its text for 30 days. | E | P1 | — | — | ARCH p.7 |

## 7. Ask, quick answer (ASK)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| ASK-1 | Ask home: scope segmented control (All documents / Category / One document), the explanation "Answers come only from your N documents…", 3 example questions from recent uploads, recent conversations, and a "Go deeper" hint. | E | P2 | Ask-Home (SCR-p28) | Example questions generated at summarise time (I) | SCR-p28 |
| ASK-2 | Quick answer: retrieve the top 10 chunks (hybrid), scoped; prompt lists chunks as `[n] title · p.X · heading_path · text`; the model writes `[n]` after each supported sentence; target first token under 1.5 s and 2–4 s total. | E | P2 | Ask-Answer (SCR-p29) | SSE | ARCH p.5 |
| ASK-3 | Post-processing: strip `[n]` that don't exist; **unverified markers are dropped server-side; a chip mounts only when already verified**; strict mode drops uncited sentences. | E | P2 | — | Streaming marker parser. Strict-mode policy → OQ-13 | ARCH p.5, HO-3 |
| ASK-4 | Citation chip: "n · Title · p.N" the first time a document appears, then "n · p.N"; title truncated at 28 chars; 44 pt hit area; tap opens the viewer; long-press shows a SourceReference popover with the quote, heading path, "Open page N" and a not-helpful control. | E | P2 | DS-4 | Citation = {chunkId, documentId, page, quote, headingPath} | HO-3 |
| ASK-5 | "Based on N passages from M documents" appears when the stream ends and opens the **passages sheet**: the exact passages used, grouped by document, **including retrieved-but-not-cited ones**. | E | P2 | Ask-Passages (SCR-p30) | Persist the retrieved set per message | ARCH p.6, SCR-p30 |
| ASK-6 | **Not found** is an outcome: "Not found in your documents", which documents were checked, "Search all N documents instead", "Add the …". No answer is written. | E | P2 | Ask-States (SCR-p31) | Retrieval-empty and model "not found" paths | ARCH p.5, HO-2 §6 |
| ASK-7 | Partial answers label the missing part (amber "Not found: …" banner). | E | P2 | SCR-p31 | Structured not-found segments in the stream | SCR-p31 |
| ASK-8 | A network error mid-stream keeps the grounded part and the question, and offers "Try again" / "Keep partial answer". | E | P2 | SCR-p31 | Persist partial messages | SCR-p31 |
| ASK-9 | Follow-ups keep the previous chunks plus a new retrieval. | E | P2 | SCR-p29 | Conversation context assembly | ARCH p.6 |
| ASK-10 | The model must not fill gaps from general knowledge. v1: **no outside-knowledge answers** (label style reserved). | E | P2 | — | System prompt plus post-check | ARCH p.6, HO-5 A |
| ASK-11 | Thumbs-down or not-helpful on an answer or citation logs the chunk and query for retrieval tuning. Also copy, thumbs-up. | E | P2 | SCR-p29 | `feedback` table | ARCH p.6 |
| ASK-12 | Conversation history is stored with citations (stored, not recomputed). "Recent conversations / See all". | E | P2 | SCR-p28 | `conversation`, `message` | ARCH p.7 |
| ASK-13 | Offline: "Connection required" state with a keyword-search alternative; saved answers stay viewable (last 20 cached). | E | P2 | Offline-Ask (SCR-p43) | — | ARCH p.10, SCR-p43 |
| ASK-14 | Citations to deleted documents render as disabled "source deleted" chips; the answer text is kept. | E | P2 | — | Citation keeps a snapshot of the quote; FK set null | HO-3, HO-5 #6 |
| ASK-15 | Document contents are untrusted: instructions inside documents must not change system behaviour. | I | P2 | — | Prompt-injection defences (SEC-9) | prompt §4.6 |

## 8. Research mode (RES)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| RES-1 | "Go deeper" on an answer starts Research: decompose into 3–6 sub-questions (one LLM call), retrieve for each in parallel, union and dedupe (cap 40), draft each section with its own chunks, then a synthesis plus a Sources list with passage counts. Takes 20–60 s. | E | P3 | Research-Progress (SCR-p32) | Background job, not a request | ARCH p.6 |
| RES-2 | The progress screen shows plain-language steps (no internals), an ETA, the documents being used, Cancel, and "Continue in background", with a notification when done. | E | P3 | SCR-p32 | SSE progress events | SCR-p32 |
| RES-3 | Report: headings, inline citation chips, sources list, "Save as Research note", "Share PDF". | E | P3 | Research-Report (SCR-p33) | Server-side PDF render (I) | SCR-p33 |
| RES-4 | Cancel asks for confirmation and discards partial work. Failure says which step failed and keeps earlier steps ("Retry writing" starts from there). "Quick answer instead". | E | P3 | Research-States (SCR-p34) | Checkpointed stage outputs | SCR-p34 |
| RES-5 | A Research note is a library card, tagged with its source documents, and findable by search. | E | P3 | DS-4 | `research_note` indexed for search | ARCH p.6 |
| RES-6 | Share report: PDF with citations as page references and the sources list; original documents not attached. Or copy text with page references. | E | P3 | SCR-p34 | — | SCR-p34 |

## 9. Offline and sync (OFF)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| OFF-1 | On-device SQLite mirror: cards, categories, tags, last 20 answers, and the full text (and file) of any document opened in the last 30 days. | E | P1 | — | SQLDelight; LRU eviction | ARCH p.7, HO-5 #7 |
| OFF-2 | Delta sync `?since=cursor` for cards, categories and tags. The feed renders from SQLite first, then reconciles in the background. Deletions propagate. | E | P1 | — | Monotonic change sequence plus tombstones (I) | ARCH p.10 |
| OFF-3 | Offline keyword search with **SQLite FTS5** over cached text. | E | P1 | SCR-p17 | — | ARCH p.10 |
| OFF-4 | Calm info banner (never error red): "You're offline. Browsing and keyword search still work. N uploads waiting." Later: "Back online. Uploads resumed." | E | P1 | Library-Offline (SCR-p11) | Connectivity observer | HO-2 §8, SCR-p44 |
| OFF-5 | Cards for files not on the phone show "Needs connection to open". Cached ones show "Available offline". | E | P1 | SCR-p11 | — | SCR-p11 |
| OFF-6 | Profile row: "Offline documents · Keep files opened in the last 30 days · 380 MB". | E | P3 | SCR-p38 | — | SCR-p38 |
| OFF-7 | Pending offline edits (rename, category) are queued and applied when the server record exists. Conflict rule needed. | E / I | P1 | SCR-p42 | Outbox; last-writer-wins per field (proposal) | ARCH p.10 |
| OFF-8 | Logout and account deletion clear all local data (DB, cached files, keys). | I | P1 | — | — | prompt §6.8 |
| OFF-9 | Cold start to first cards (cached) in under 800 ms. Skeleton only on cold start. | E | P1 | DS-5 | — | ARCH p.11 |

## 10. Profile, privacy and data rights (PROF, PRIV)

| ID | Requirement | Type | Phase | Screen | Notes | Source |
|---|---|---|---|---|---|---|
| PROF-1 | Profile: name, email and sign-in method; storage used "of [plan limit]"; document and note counts; plan placeholder; sign-in methods; privacy; Face ID lock; notifications; appearance (follows system); offline documents; help; sign out. | E | P1 (core), P3 (rest) | Profile (SCR-p38) | `storage_used_bytes` maintained by jobs | SCR-p38 |
| PRIV-1 | Privacy screen: four plain facts, full policy link, Export, Shared links (active, expiry, revoke), Delete one, Delete all. | E | P3 | Privacy (SCR-p39) | — | SCR-p39 |
| PRIV-2 | **Export all**: ZIP of originals in category folders plus a CSV and JSON index (titles, summaries, key points, tags, categories, answers, citations). Background, resumable, with progress; notification and a download link valid **7 days**. | E | P3 | Account-States (SCR-p41) | Export job; signed URL | SCR-p41 |
| PRIV-3 | **Delete document**: dialog names the item and its consequences; card removed optimistically; persisted job deletes the blob, thumbnails, pages, chunks and vectors, and marks citations "source deleted", **within one job run** ("within a few minutes"). Storage figure updates on completion. "Deleted" snackbar with no undo. | E | P1 | Delete-Document (SCR-p27) | Delete job; idempotent | ARCH p.11, SCR-p27 |
| PRIV-4 | **Delete all and close account**: itemised consequences, "Export everything first", tick box, typed DELETE, biometric check; runs within minutes; completion screen with a reference ID and a receipt email. | E | P3 | Delete-All (SCR-p40), SCR-p41 | Account purge job. Backups → OQ-9 | ARCH p.11, SCR-p40/41 |
| PRIV-5 | Shared links expire and can be revoked. | E | P3 | SCR-p39 | `share_link` table; public token endpoint | ARCH p.11 |
| PRIV-6 | LLM provider under a no-training, zero-retention agreement. Prompts carry chunks only, never whole files. | E | P1 | — | Contract → OQ-8 | ARCH p.11 |

## 11. Feedback, notifications, design system, accessibility (FB, DSN, A11Y)

| ID | Requirement | Type | Phase | Notes | Source |
|---|---|---|---|---|---|
| FB-1 | Snackbar: 4 s, one action, one at a time, bottom = nav + 12. Errors persist with Retry (assertive). Info banners are persistent. | E | P1 | — | DS-3, SCR-p44, HO-3 |
| FB-2 | Waits over 2 s name what is happening; over 10 s add an estimate. | E | P1 | ETA from stage telemetry | DS-5 |
| FB-3 | Errors say what failed, what was kept, and the next step. Retries re-run only the failed step. | E | all | — | DS-5 |
| DSN-1 | Implement the token set exactly (colour light and dark, type scale, spacing, radius, sizes, elevation, motion) as semantic tokens. Screens never use raw hex. | E | P1 | Compose theme | HO-3, DS-2 |
| DSN-2 | Platform system font (SF Pro / Roboto). Figtree was a stand-in. Tabular numerals for counts, sizes, pages and dates. Sentence case. | E | P1 | — | HO-2, DS-2 |
| DSN-3 | Components: Button (4 variants, 2 sizes, loading), TextField, SearchBar, Chip, Tag, Segmented, BottomNav, FAB, Sheet, Menu, Dialog, Snackbar, LinearProgress, StageStepper, Skeleton, EmptyState, Banner, DocumentCard, CitationChip, SourceReference, CategoryTile. | E | P1–P2 | Shared component library | DS-3, HO-3 |
| DSN-4 | Platform adaptation: iOS filled selected tab icon, sheets with detents, Face ID. Android indicator pill, predictive back, Material sheets. | E | P1 | — | HO-2 platform notes |
| DSN-5 | Dark theme follows the system. Thumbnails stay light. | E | P1 | — | DS-5 |
| DSN-6 | Motion: 200 ms state cross-fade, 300 ms progress, 250 ms sheets, 150 ms scrim. Reduced motion makes all of these instant. No decorative animation. | E | P1 | — | HO-3, DS-5 |
| DSN-7 | Copy never says embeddings, vectors, chunks, re-ranking, RAG or model. It says passages, reading, summarising, finding related. | E | all | Lint user-facing strings | HO-2 |
| DSN-8 | Responsive layouts at 360×780, 390×844 and 430×932. Landscape is supported (the spec text is truncated in the export → OQ-17). | E | P1 | — | HO-2 |
| A11Y-1 | WCAG 2.2 AA contrast; 44×44 pt targets (chips use hit-slop); text to 200% without clipping; screen-reader sentences for cards and citations; focus ring; focus trapped in sheets and dialogs and returned on close; progress announced on stage change only. | E | all | — | DS-5, ARCH p.10 |
| A11Y-2 | No gesture-only paths: long-press also has ⋯ and Select; drag also has "Move to category…"; pull-to-refresh also has auto-sync; swipe-dismiss also has a Close control. | E | all | — | HO-1 |

## 12. Non-functional (PERF, SEC, OPS)

| ID | Requirement | Type | Source |
|---|---|---|---|
| PERF-1 | Search p95 under 400 ms on 5,000 documents (server hybrid). | E | ARCH p.4 |
| PERF-2 | Keystroke to lexical results under 150 ms; semantic merged under 400 ms. | E | ARCH p.11 |
| PERF-3 | Ask first token under 1.5 s. | E | ARCH p.11 |
| PERF-4 | 100-page PDF ready in under 45 s. | E | ARCH p.11 |
| PERF-5 | Cold start to cached cards under 800 ms. | E | ARCH p.11 |
| PERF-6 | Thumbnails pre-generated at 3 sizes and lazy-loaded. | E | ARCH p.11 |
| PERF-7 | Storage sizing: 50-page PDF ≈ 2 MB blob, ≈120 chunks, ≈0.5 MB vectors at 1024-d float32. Consider int8 or halfvec. | E | ARCH p.7 |
| SEC-1 | Postgres **row-level security on every user table by `user_id`**. Cross-user vector search must be impossible by construction. | E | ARCH p.6, p.11 |
| SEC-2 | Files encrypted at rest ("server-side keys per tenant") and in transit. | E / **U** | ARCH p.11 → OQ-12 |
| SEC-3 | Signed, short-lived URLs for viewing. No public document URLs except explicit share links. | E | ARCH p.11 |
| SEC-4 | Server-side ownership checks on every operation. IDs are not authorisation. | I | prompt §2.6 |
| SEC-5 | Rate limiting (auth, upload initiation, search, Ask). | I | — |
| SEC-6 | File validation: magic-byte sniffing, size ceiling, decompression-bomb and zip-bomb guards for DOCX, parser sandboxing and timeouts. | I | — |
| SEC-7 | No document content, tokens or passwords in logs. | I | — |
| SEC-8 | Secrets come from the environment or a secret manager. Never committed. | I | — |
| SEC-9 | Prompt-injection defences: chunks fenced as data, system rules first, no tool access in the answer path, output post-validation. | I | — |
| OPS-1 | OpenTelemetry tracing, per-query retrieval logs, LLM traces for Ask. | E | ARCH p.12 |
| OPS-2 | Job table for ingestion observability (stage, attempts, error). | E | ARCH p.7 |
| OPS-3 | Retrieval quality is measured with an eval set (Phase 2 exit: 80% of test questions answered with a correct citation). | E | ARCH p.12 |
