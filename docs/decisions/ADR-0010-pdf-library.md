# ADR-0010 · PDF extraction library

**Status:** Accepted (2026-10-03, OQ-23): pypdfium2 · **Sources:** ARCH p.3, p.12 (PyMuPDF)

## Context

ARCH names PyMuPDF. PyMuPDF and MuPDF are dual-licensed: **AGPL-3.0** or a commercial Artifex licence. Running AGPL software as part of a network service can oblige you to offer the corresponding source of the combined work to users. That needs legal sign-off for a proprietary app.

## Decision

- Wrap extraction in a `PdfBackend` protocol:
  - `open`
  - `page_count`
  - `page_text_with_char_boxes`
  - `outline`
  - `render(page, dpi)`
  - `is_encrypted`
- Ship **`pypdfium2`** (Apache-2.0 / BSD-3; Google's PDFium) as the default.
- Use PDFium's raw text API for font size per character, to drive heading heuristics where the outline is missing.
- Tesseract (Apache-2.0) via `pytesseract` for OCR.
- LibreOffice (MPL-2.0) runs as a separate process, which is fine.

## Consequences

- No copyleft exposure.
- Somewhat more code for heading detection than PyMuPDF's span API would need.
- A PyMuPDF backend can be added later behind the same interface if you buy a licence.

## Your options

1. **Approve pypdfium2** (recommended).
2. Buy a PyMuPDF commercial licence and use PyMuPDF as ARCH says.
3. Accept AGPL after legal review.
