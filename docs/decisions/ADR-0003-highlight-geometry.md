# ADR-0003 · Server-computed page layout; shared overlay rendering

**Status:** Accepted · **Sources:** ARCH p.3 ("page text with bounding boxes"), HO-3 viewer contract (`pageBounds[]`), GAP-1, R-02, R-14

## Context

Highlights for citations and search hits, plus find-in-document, must behave the same on Android and iOS, online and offline.
- Android `PdfRenderer` exposes no text layer before API 35.
- PDFKit has text search, but its geometry differs from Android's.
- A native-search approach would give different results on each platform and none on older Android versions.

## Decision

### Worker (read stage)

The worker writes a **layout artefact** per document to `u/{userId}/d/{docId}/layout.v1.json.gz`. It is versioned and gzip-compressed.

```json
{ "v": 1, "pages": [ { "n": 1, "w": 595.0, "h": 842.0, "rot": 0, "ocr": false,
    "text": "…page text…",
    "words": [[charStart, charEnd, x0, y0, x1, y1], …] } ] }
```

- Coordinates are normalised to 0–1 in the rendered page's orientation.
- `text` is exactly the page text stored in `document_pages.text`.
- Chunks store `(page_from, start_offset)` and `(page_to, end_offset)` into that text.
- OCR pages take their words from Tesseract `image_to_data`.

### Client (shared Kotlin)

`HighlightResolver(layout, page, charRange) → List<Rect>`:
1. Collect words overlapping the range.
2. Merge them into line rects.

Find-in-document:
- A shared normalising search over `pages[].text`: case-folding, diacritics, hyphenation at line breaks.
- Maps matches to rects the same way.

The citation quote range is the chunk range, or a narrower sentence range when the citation carries one (ADR-0009, native citations).

### Rendering

- `expect class PdfPageRenderer` renders page bitmaps at screen density, tiled for large pages.
- Compose draws the bitmap with highlight overlays (`highlight/passage`, `passageActive` tokens) and scrolls the target rect into view before the push transition completes (DS-5 motion).

### Caching and fallback

- The layout artefact is downloaded with the file when a document is opened and cached for 30 days alongside it.
- If it is unavailable while online, the viewer still renders but shows no highlight. The miss is logged.

## Consequences

**Benefits**
- Identical highlight and find behaviour on both platforms, testable in `commonTest` with geometry fixtures (IoU ≥ 0.8).
- Works offline.
- Does not depend on API 35.

**Costs**
- One extra artefact per document, roughly 30–80 KB gzipped per 10 pages, to be measured.
- Text selection and copy are not provided natively. They are not required by the design.

## Alternatives

- **Native text search per platform.** Inconsistent; no text layer on Android before API 35.
- **Embedding PDFKit `PDFView` / androidx.pdf viewer.** Separate highlight APIs, harder to share state and tests.
- **Highlights from search alone (no stored geometry).** Fails for OCR pages and for quotes that differ slightly from the page text.

## Stage 3 implementation notes (2026-10-04)

- **Loose character boxes.** Word boxes come from PDFium's loose character boxes (font ascent to descent), not tight glyph boxes. Every word on a line then has the same height, so a highlight reads as one even band. Tight boxes gave uneven heights and IoU 0.75–0.78 against font-metric expectations. OCR pages keep Tesseract's word boxes.
- **Resolver.** It merges words into one rect per *text* line, splitting at line breaks in the page text, not at box positions. This keeps rotated pages and multi-column layouts correct.
- **Geometry fixtures.** These are real layout artefacts with independently derived expected boxes (font metrics, Pillow, PDFium text search). They live in `packages/contracts/fixtures/layout/` and are vendored into the mobile repo, where `HighlightGeometryTest` requires IoU ≥ 0.8.
- **Overlay.** Highlights are drawn with a multiply blend, so the page's text stays fully visible through the `highlight/passage` colour.
- **Layout download.** The artefact is served with `Content-Encoding: gzip`. The client inflates it itself if the transport didn't.
- **Not done yet:** tiling for very large pages. Pages render at screen width, capped at 1600 px.
