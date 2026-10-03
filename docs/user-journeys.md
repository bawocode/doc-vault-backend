# DocVault — User Journeys

Status: **Reviewed (Phase 1) and current.**
- Journeys J1–J4 are ARCH's "Key flows" (ARCH p.10).
- Journeys J1–J6 also match the design's prototypes P1–P6 (DS-1, HO-4).
- Others are derived from the screen inventory. Anything **inferred** is marked *(I)*.

State legend: **L** loading · **E** empty · **S** success · **F** failure · **C** cancel · **R** retry · **O** offline.

---

## J0 · First launch and sign-in
Onboarding (SCR-p6) → "Continue with email" → SignIn (SCR-p7) → email code *(I, pending OQ-4)* → Library-Empty (SCR-p9).
- **L:** button keeps its label and shows a spinner; after 10 s it becomes "Taking longer than usual" with retry (SCR-p8).
- **F:** banner announced, focus on the first invalid field; inline validation on blur.
- **E:** Library-Empty with the share hint; sample categories are editable.
- **O:** "Connection required to sign in" *(I)*.
- Apple / Google / passkey paths come later (Stage 9).

## J1 · First upload (prototype P1, ARCH flow 1)
1. Add FAB → Add sheet (SCR-p18) → Choose from Files → system picker, multi-select.
2. Add-Picker (SCR-p19): each file with size and pages.
   - A duplicate shows "Already in your library… we'll link it".
   - Category is optional ("Let DocVault suggest").
   - Button: "Upload 2 and link 1".
3. Cards appear instantly (SCR-p20) with a local thumbnail.
   - Stepper: Uploading % → Reading → Summarising → Ready.
   - Snackbar: "2 uploading, 1 linked. Keep browsing."
4. Within about 30 s, summary and tags fill in. Banner: "2 documents ready. Confirm their suggested categories. [Review]" (SCR-p44).
5. First open of a Ready card → "File this under Finance?" sheet (SCR-p21): **Accept / Change / Skip**. Asked once per document.

States:
- **L:** stepper; ETA past 10 s.
- **F (upload):** "Connection lost during upload, resumes automatically" (info, no button).
- **F (read):** "Couldn't read this file … password-protected" with **Retry reading / Keep file only**.
- **F (summary):** "Summary unavailable right now, we'll retry in the background" (card still Ready and searchable).
- **C:** Pause on an uploading card; remove from queue (SCR-p42).
- **R:** retry re-runs the failed stage only.
- **S:** card Ready plus suggestion.
- **Unsupported type:** kept as a file; viewer shows the "unsupported" state (SCR-p25).

## J2 · Find a lost document (prototype P2, ARCH flow 2)
1. Tap the search bar.
2. Each keystroke shows keyword results immediately (local first, then server).
3. "Finding related…" in the header line; meaning-based results append under "Related by meaning" (SCR-p13/14). Nothing above moves.
4. A result card shows the snippet, "Page 7 · 4 Termination" and "Open page 7 →".
5. The viewer opens at the matched page with the passage highlighted.
6. Back restores the query and results.

States:
- **E:** no-results with alternatives, "Search all categories and types", recent searches, OCR hint (SCR-p16).
- **Filters:** sheet with a live count (SCR-p15).
- **O:** keyword only over the documents saved on this phone, with a banner; "Ask about these results, needs connection" (SCR-p17).
- **F:** semantic failure shows lexical results only, silently degraded *(I)*.
- **C:** Cancel exits to the feed and restores scroll.

## J3 · Ask and verify (prototype P3, ARCH flow 3)
1. Ask tab (SCR-p28) → scope segmented control: All / Category / One document → type or tap an example.
2. "Answering from 4 passages…" → the answer streams; chips mount with their sentence (SCR-p29).
3. When the stream ends: "Based on 4 passages from 2 documents" → passages sheet (SCR-p30) shows cited and not-cited passages.
4. Tap chip [2] → viewer at page 7, highlighted, "Cited passage · Back to answer" (SCR-p22).
5. Back returns to the **same answer at the same scroll position**.
6. Follow-up questions keep the passages and look for more.

States:
- **E (retrieval empty):** "Not found in your documents", documents checked, "Search all N documents instead", "Add the …" (SCR-p31).
- **Partial:** amber "Not found: …" segment.
- **F (mid-stream):** grounded part kept; "Try again / Keep partial answer"; question saved.
- **O:** "Connection required" with a keyword alternative; saved answers available (SCR-p43).
- **C:** stop generation *(I: the design shows no explicit stop control for quick answers; a closing gesture cancels the SSE request)*.
- **Long-press chip:** SourceReference popover with a not-helpful control.
- **Deleted source:** disabled "source deleted" chip.

## J4 · Share from another app (ARCH flow 4)
OS share sheet → DocVault → category picker → done. The card is waiting in Library next time the app opens.
- **O:** queued.
- **F:** queue item shows the error with retry *(I)*.
- Platform: iOS Share Extension writes to an App Group container; Android `ACTION_SEND` / `SEND_MULTIPLE` activity. (Stage 9.)

## J5 · Deep research (prototype P4)
1. Answer → "Go deeper" → Research-Progress (SCR-p32): 4 plain steps, ETA, documents used, **Cancel / Continue in background**.
2. Report (SCR-p33): sections with chips, "Dates that overlap", sources list → **Save as Research note**, **Share PDF**.

States:
- **C:** "Stop this research?" confirm, partial work discarded, question kept (SCR-p34).
- **F:** which step failed, what was kept, **Retry writing** / **Quick answer instead**.
- **S:** "Saved to Library as a Research note [View]".
- **Background:** notification when ready (OQ-15).

## J6 · Offline upload and recovery (prototype P5)
1. Go offline → Library-Offline banner (SCR-p11): "synced 09:12", search bar shows "Search by keyword (offline)".
2. Add two documents → "2 uploads waiting for connection". The user can rename and choose a category now (SCR-p42); "Upload on mobile data" toggle.
3. Reconnect → "Back online. Uploads resumed · 2 of 2 sending" → normal J1 flow.

States:
- Card not cached: "Needs connection to open".
- Viewer offline: "This file isn't on your phone yet" plus "What the card already knows" (SCR-p25).
- App killed while queued: uploads resume on next connectivity, even without opening the app (UPL-8).

## J7 · Privacy and deletion (prototype P6)
1. Profile (SCR-p38) → Privacy and your data (SCR-p39): four facts, Export, Shared links, Delete one, Delete all.
2. **Delete one** (from the card or viewer menu): dialog SCR-p27 → card removed optimistically → "'X' deleted" snackbar, no undo → storage figure drops when the job completes.
3. **Delete all** (SCR-p40): itemised list → "Export everything first" → tick box → type DELETE → Face ID → completion screen with a reference ID and receipt (SCR-p41).

States:
- **F:** delete job failure retries automatically; the user sees the document gone (optimistic) and the server guarantees completion *(I)*.
- **O:** delete queued in the outbox; the card is hidden locally *(I)*.

## J8 · Export all data (from J7)
Export → "Preparing your export" with progress (summaries → conversations → originals 17/44) → **Continue in background / Cancel export** → notification + download link valid 7 days (SCR-p41).
- **F:** snackbar "Export failed at 38 %. Nothing was lost. [Resume]" (SCR-p44).

## J9 · Organise categories
- Categories tab (SCR-p35) → Edit (SCR-p36):
  - reorder (drag handle **or** arrows);
  - rename by tapping;
  - merge an empty category into another;
  - one level of nesting.
- Move a document: drag the card onto a tile **or** "Move to category…" picker (multi-select, "Save in 2 categories").
- Empty category (SCR-p37): guidance, "Add to Receipts", "Move existing documents here", "Might belong here" suggestions.
- Uncategorised tile lists documents waiting for a category.

## J10 · Open and inspect a document
- Card tap → Viewer (SCR-p22) → page slider and prev/next.
- Summary sheet (SCR-p23):
  - edit summary and tags;
  - key points link to pages;
  - "Ask about this document" (Ask scoped to one document);
  - "Similar documents" (Stage 10).
- Find in document (SCR-p24): N matches, step through them.

States:
- **L:** "Opening page 1 of 86 · 4.2 MB".
- **Unsupported:** "We can't show this file type yet" with Open in another app / Remove.
- **O, not cached:** "This file isn't on your phone yet".

## J11 · Account and settings
Profile shows storage, plan placeholder, sign-in methods, Face ID lock toggle, notifications, appearance, offline documents size, help, sign out.
- **L:** "Loading your account…" (SCR-p41).
- Sign out wipes local data *(I)* after confirming that pending uploads will be lost *(I, needs copy)*.

## J12 · Network failure recovery (cross-cutting)
- Any server call: inline error at the point of action with what was kept and a retry (DS-5).
- Background jobs: one snackbar at a time.
- Reconnect never shows skeletons (DS-3); cached content stays put while reconciling.
