# Plan: Document Intelligence (2026-10-08)

Five features, one foundation. Status: **approved 2026-10-08, P0 next** (decisions in §6).

| # | Feature | In one line |
|---|---|---|
| 1 | Tell me what I need to know | A proactive brief per document: money, dates, things to review, what's coming up |
| 2 | Document intelligence → reminders | Dates with meaning (expiry, renewal, notice deadline…) become suggested reminders |
| 3 | Find anything | Natural-language search over content, dates, amounts, people and meaning, with direct answers |
| 4 | Important things detection | Entities, events, obligations and "items to review", each with its source passage |
| 5 | Document-to-action | From a fact to an action: reminder, calendar, draft email, compare versions, find contact |

## 1. What exists today (and what it means for the plan)

- **Read stage** (Python): page text with per-word layout, chunks with headings, OCR for scans. Every passage has exact character offsets, so the viewer can highlight any quote. This is the evidence layer the new features need.
- **Summary stage**: the model returns schema-validated JSON (title, 160-character summary, up to 5 key points linked to chunks, tags, docType, suggested category, example questions), with one corrective retry and background retries. A **circuit breaker** and **per-call usage/cost metering** exist.
- **Search**: lexical (Postgres full-text, now index-backed), semantic (pgvector, Qwen3-Embedding-0.6B), hybrid fusion. Ask and Research produce citation-checked answers.
- **Reminders** (built on 2026-10-07): dates found on the phone by regex, local notifications. No meaning is attached ("due", "expires" come from nearby words) and nothing is synced.
- **Queues**: BullMQ with per-user fairness priority, global concurrency per model-bound stage, and a reaper that resumes unfinished work (2026-10-08).
- **Model**: local Qwen3-4B on CPU, one request at a time (seconds to minutes per call under load). A hosted model is supported by the provider abstraction, but none is enabled; using one needs your approval (cost and privacy).

**Gap.** Nothing stores structured facts. Today's summary is prose; dates, amounts, parties and obligations aren't queryable, so features 2–5 have nothing to stand on. The research agrees with this: one extraction pipeline that writes **typed, evidence-backed facts** should feed all five features.

## 2. Foundation: the facts pipeline (do this first)

### 2.1 Data model (server, owner RLS like every user table)

- `document_facts`: one row per extracted item.
  - `id`, `user_id`, `document_id`
  - `kind`: `date_event` | `amount` | `party` | `identifier` | `obligation` | `review_item` | `term`
  - `type`: for example `expiry`, `renewal`, `notice_deadline`, `payment_due`, `start`, `end`, `probation_end`, `effective`, `salary`, `premium`, `deposit`, `interest_rate`, `policy_number`, `auto_renewal`, `non_compete`
  - `label`: the human line, e.g. "Cover expires"
  - Typed values: `value_text`, `value_date`, `value_num`, `currency`, `unit`
  - Evidence: `quote` (verbatim), `page`, `char_start`, `char_end`, `chunk_id`
  - `confidence`: computed, not the model's own
  - `status`: `suggested` | `confirmed` | `edited` | `dismissed`; the user's edits always win, as with summaries today (CARD-5)
  - `extractor_version`, `model`, `created_at`
- `document_briefs`: per document. `doc_type`, short narrative, sections as JSON referencing fact ids, `extractor_version`.
- `entities` + `document_entities`: normalised people and organisations with aliases, for "my agreement with John". Trigram index on names.
- `reminders`: move to the server so they sync across devices and survive reinstalls. Each is linked to a fact and its lead time, has snooze and done state, and is pushed by the existing notify queue (FCM) as well as locally. Today's device-only reminders migrate once.
- Export and delete-all include all of the above; deleting a document cascades.

### 2.2 Pipeline: a new `ingest-extract` stage

It runs after *read*, beside summarise and embed, at model-bound priority, and the reaper resumes it.

1. **Classify** the type. Reuse the summary's `docType` when it's present; otherwise one short call.
   - Types: lease, employment contract, insurance policy, ID document (passport, visa, licence), payslip, bill/invoice, warranty, loan/credit agreement, tax letter, subscription, certificate, generic.
2. **Extract** with a **small schema for that type**, plus a generic fallback schema. Small models do much better on narrow schemas than on one large one.
   - Locally: llama.cpp `json_schema` (constrained decoding, so the output always parses).
   - Hosted: structured outputs.
   - Each item must carry a verbatim `quote`.
   - The document text is wrapped as untrusted data, with no tools available (prompt-injection defence).
3. **Verify the evidence.** Find each quote in the stored page text (exact match, then fuzzy) and record its offsets. **Drop an item whose quote can't be found.** This is the cheapest guard against made-up content.
4. **Re-parse in code.** Dates and amounts are parsed again from the quote with deterministic parsers. When the model's value disagrees, the item is downgraded to "please confirm".
5. **Relative dates** ("12 months from the start date", "60 days' notice") come back as *expressions* and are resolved in code against other extracted anchors. If an anchor is missing, the item is "needs confirmation". The model never does date arithmetic.
6. **Score confidence** from: the quote was found, the re-parse agrees, the item fits the document type, and the OCR quality.
7. **Write** facts, entities and the brief in one transaction, then publish `sync`.

Existing documents are backfilled at the lowest priority (the same mechanism as the reaper's catch-up), so new uploads always come first.

### 2.3 Model strategy

| Tier | Model | Good for | Cost |
|---|---|---|---|
| Core (default) | Local Qwen3-4B, constrained JSON | Simple single-value fields: expiry, renewal, amounts, parties, numbers | No API cost; slow on CPU, so it competes with summaries for the one slot |
| Full analysis (opt-in) | Hosted (e.g. Claude Haiku 5.5) | Obligations, review items, long contracts, relative dates | About $0.0014 per 5-page document, half with batch (list price, approximate) |

The research shows small models are reliable at producing valid JSON but much weaker at getting values right on hard items. **Measure before deciding**: build a gold set of 60–100 labelled documents across the types above and track exact-match accuracy for dates and amounts and recall for obligations. Then decide per feature which tier is good enough.

### 2.4 Evaluation (part of the foundation)

- **Gold set:** your own documents (best) or synthetic ones we write, with labelled facts. Scripts follow the pattern of the existing `eval:research` and `eval:ask`.
- **Metrics:**
  - date and amount exact match;
  - event-type accuracy;
  - quote-found rate;
  - false "review item" rate;
  - brief faithfulness, judged against the source.
- **CI:** CI runs on fixtures with the fake model only; real-model evals run by hand and their results are recorded, like Stage 6/10.

## 3. The five features on top

### F1. "Here's what you need to know" (brief)

- **Where:** a card at the top of the document (viewer Summary tab and side panel), plus a one-line teaser on the library card ("Probation ends in 23 days").
- **Sections, by type:** 💰 Money · 📅 Important dates · ⚠️ Items to review · 🔔 Coming up (countdowns computed on the device, so "in 23 days" is always current).
- **Every line is tappable** and opens the viewer at the highlighted source passage. That's already built for citations and highlights.
- **Wording:** "This document states…" and "items to review". Never "you should" or "this is unfair". There's a persistent note: "AI-generated · may contain errors · not legal, tax or financial advice · check the original".
- **Low-confidence items** show "Please confirm" with ✓/✎/✕ controls, and the answer feeds back into the fact's status.

### F2. Document intelligence → reminders

- **Reminders are suggested, never created silently**, for every future `date_event`: "Insurance expires 18 Mar 2027 · Remind me 30 days before?", with one-tap accept.
- **Lead-time defaults by type** (editable):

  | Type | Default reminders |
  |---|---|
  | Passport or visa | 6 months and 1 month |
  | Driving licence | 60 and 14 days |
  | Insurance | 30 and 7 days |
  | Subscription | 7 days |
  | Warranty | 30 days |
  | Loan payment | 3 days |
  | Tax deadline | 30 and 7 days |

- **Notice periods** get the reminder on the **cancellation deadline**, not the end date. "Lease ends 30 Jun; 2 months' notice" gives a reminder before 30 Apr. For auto-renewals, this is the date that matters.
- **Behaviour:** snooze (1 week / 1 month / pick a date), "Done / renewed" (which offers to add the new document and retire the old reminders), and a weekly digest for items not yet in their window. Notification text never shows sensitive values on the lock screen.
- **Dedupe:** reminders are deduplicated across versions of the same document (same type and counterparty).
- **Retention without noise:** only real deadlines push. Everything else goes in the digest and a "Coming up" view in the Library.

### F3. "Find anything" search

- **One search box.** Queries are understood in two layers:
  1. A **fast rule-based parser** for common shapes, with no model call: amounts ("paid $2,400"), date words ("expire", "due", "renew"), "with <Name>", "mentioning <place>", comparisons ("above 10%").
  2. When that isn't confident, a **query plan from the model**: a fixed JSON schema with `intent` (find / answer / list), `doc_types`, `entities`, `amount{op,value,currency}`, `date_range`, `field_filters`, `semantic_text` and `keywords`.
- **The plan compiles to parameterised SQL** over facts and entities, combined with the existing hybrid search. The model never writes SQL.
- **Answer-style questions** ("when does my insurance expire?") are **answered from facts first**, as an answer card with the quote and a "go to passage" link. When several documents match (two policies), it lists them rather than picking one. If no fact exists, it falls back to the existing Ask (citation-checked).
- **Latency:** lexical and semantic results show instantly and are refined when the plan arrives. The query planner gets priority over background extraction for the one model slot, or a small dedicated slot.
- **Eval:** a query set of 40–60 queries in the shapes above, scored on whether the right document is in the top 3 and whether the answer is correct.

### F4. Important things (details)

- **A "Details" tab per document** with:
  - **People and organisations**, with roles: landlord, employer, insurer.
  - **Places and addresses**, **amounts**, **reference numbers**: policy, account and contract numbers, copyable.
  - **Events**: expiration, renewal, payment, deadline, appointment, termination, effective date.
  - **Obligations**: "You must notify the company 30 days before termination", with the quote.
  - **Items to review**, from a fixed catalogue:
    - automatic renewal;
    - early-termination fee;
    - notice period;
    - non-compete / non-solicit;
    - price escalation;
    - liability limits;
    - confidentiality;
    - penalty or late fees;
    - deposit conditions.

    Each is phrased "Potentially important: this agreement contains an automatic renewal clause", **always with the exact passage**.
- **The catalogue is fixed and reviewable**, so the model only fills slots and invents no categories.
- **Confirm or dismiss per item.** Dismissed items don't come back after re-extraction.

### F5. Document-to-action

- **Each fact type maps to actions:**

  | Fact | Actions |
  |---|---|
  | Date | Create reminder · Add to calendar (.ics, no calendar permission needed) |
  | Party with contact details | Find contact (emails, phones, addresses found across your documents) · Call / email via the system |
  | Lease or contract end | Draft a renewal or notice email · Compare with the previous version |
  | Amount or payment | Show all payments to this payee |

- **Draft email:** the model drafts the email from the facts, and it's labelled "AI draft". It opens in the user's mail app through the share sheet. **DocVault never sends anything itself.**
- **Compare with previous:** document lineage (same type and counterparty, older date) gives a side-by-side of the facts (rent £1,250 → £1,320; notice 1 → 2 months), each with both passages. It's computed from facts, so it's cheap and needs no model.
- **Safety:** actions only ever produce drafts or open system screens. Nothing runs from model output without a tap (prompt-injection defence).

## 4. Cross-cutting

- **Trust:**
  - Evidence or nothing, everywhere.
  - "Not found" rather than a guess.
  - User edits win.
  - AI labelling where answers are generated, per EU AI Act Art. 50 (in force 2 Aug 2026): the search and Ask interface says it's AI; drafts are labelled.
  - No marketing claims of legal or financial expertise. The FTC's DoNotPay order is the cautionary tale.
- **Privacy:**
  - The local model is the default.
  - Hosted analysis is **opt-in per user**, ideally per document.
  - Send only text, never images of IDs.
  - Redact ID numbers when a task doesn't need them.
  - Record which documents went to a provider. Needs a DPA and a privacy-notice update before release.
- **Security:**
  - Document text is untrusted: delimited, no tools during extraction, schema-constrained output, actions are drafts.
  - Hidden text (white-on-white, tiny fonts) is flagged.
- **Performance:**
  - `ingest-extract` shares the one model slot locally. Extraction runs after the summary, at lower priority than fresh uploads, and backfill runs at the lowest priority.
  - In production a hosted model, or a second slot, removes the contention.
- **Versioning:** `extractor_version` on every fact and brief, so a better extractor can re-run (the reaper pattern) without overwriting confirmed or edited items.

## 5. Phasing (each phase shippable and evidence-gated)

| Phase | Contents | Rough size |
|---|---|---|
| **P0 Foundation** | Facts / briefs / entities / server reminders schema + RLS; `ingest-extract` (classify → typed schemas → verify → re-parse → resolve → score); backfill; gold set + eval script; fake-model fixtures for CI | Largest: about 1.5× a normal stage |
| **P1 Brief + smart reminders** | F1 card and teaser; F2 suggestions with type lead times, notice-deadline logic, snooze/done, digest; migrate device reminders; push via notify | One stage |
| **P2 Find anything** | Rule parser + query-plan schema + SQL compiler; answer cards from facts; query eval set | One stage |
| **P3 Important things** | Details tab; obligations and review-item catalogue; confirm/dismiss | Half a stage (it reads P0 data) |
| **P4 Actions** | Action registry, .ics, contact finder, draft email (labelled, share sheet), version compare | Half a stage |

P1 depends on P0. P2, P3 and P4 each depend only on P0 and can be reordered.

## 6. Decisions needed before starting

1. **Hosted model for full analysis?** It's opt-in and costs about $0.0014 per document on Haiku 5.5 at list price. Or local-only for now, accepting weaker obligation and review-item quality (measured first with the gold set).
2. **Move reminders to the server**, so they sync across devices and can be pushed? Recommended.
3. **Gold set:** label 60–100 of your real documents (best signal, stays on this machine), or synthetic documents we write?
4. **Order:** P0 → P1 → P2 → P3 → P4 as above, or Find anything earlier?
5. **Markets for the disclaimer wording:** UK, US, EU, Nigeria? This affects the copy, not the build.

### Decisions (2026-10-08, yours)
1. **Local model first.** Everything is built on Qwen3-4B with constrained JSON. Accuracy is measured on the synthetic gold set before any hosted option is considered. No cost; no document leaves the server.
2. **Reminders move to the server.** They sync, are delivered by push and on the device, and today's phone-only reminders migrate once.
3. **Gold set: synthetic documents** with known answers (no personal data). They serve CI fixtures and model measurement.
4. **Order:** P0 foundation → P1 brief + smart reminders → P2 Find anything → P3 details → P4 actions.
5. Disclaimer markets: still open (it changes copy only; asked again before P1 ships).
