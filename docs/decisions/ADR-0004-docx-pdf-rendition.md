# ADR-0004 · DOCX → PDF rendition at ingest

**Status:** Accepted (2026-10-03, OQ-2) · **Sources:** HO-2 "Word files", HO-5 C, C-6, C-7, R-03

## Context

The design requires Word citations to "open at the cited page" with the same highlight behaviour as PDFs. DOCX has no intrinsic pages.

## Decision

**Conversion**
- The worker converts DOCX to PDF using LibreOffice headless:
  `soffice --headless --norestore --convert-to pdf:writer_pdf_Export`
- It runs in a per-document temporary profile directory, in a subprocess with CPU, memory and time limits.
- The container has **no outbound internet**, which blocks fetching remote linked images.
- The rendition is stored at `u/{userId}/d/{docId}/rendition.pdf`.
- All page text, layout, chunks, thumbnails and citations derive from the rendition, so DOCX and PDF share one pipeline after conversion.

**User-facing behaviour**
- `page_count` for DOCX is the rendition's page count.
- The viewer renders the rendition.
- "Open in another app" exports the **original** .docx via the share sheet.
- Copy never claims the page numbers match Microsoft Word.

**Headings**
- PDF bookmarks generated from Word heading styles provide `heading_path`.

**Pre-conversion checks (zip-bomb protection)**
- Total uncompressed size ≤ 100× the file size (was 10×; see ADR-0013) and ≤ 500 MB.
- At most 10,000 zip entries.
- A file failing these checks fails at Reading with `DOCX_INVALID`.

**Libraries:** python-docx and Mammoth are not needed.

## Consequences

**Benefits**
- One code path for viewer, highlights, citations and thumbnails.
- Page numbers match what the user sees inside DocVault.

**Costs**
- About 0.5 GB larger worker image.
- About 2–6 s per document, to be measured.
- Pagination can differ from Word; complex layouts (text boxes, SmartArt) can render imperfectly. Fixture comparisons cover this.

## Alternatives

- **Section or paragraph locations for DOCX.** Breaks "opens at page N" and needs a second viewer.
- **Native Word viewers.** Not available consistently on both platforms, and cannot highlight.
