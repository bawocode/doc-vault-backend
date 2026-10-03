"""PDF extraction: per-page text, word boxes, headings, OCR fallback and thumbnails.

Runs in a short-lived child process (see `run_isolated`): a malicious or broken PDF that crashes
PDFium or exhausts memory takes down only the child, and the job fails with a classified error.
"""

from __future__ import annotations

import os
import re
import resource
import sys
import tempfile
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass, field
from functools import partial
from multiprocessing import get_context
from pathlib import Path
from typing import Any

from .errors import FILE_CORRUPT, PDF_ENCRYPTED, TOO_LARGE, ReadFailure
from .geometry import Word, to_display
from .ocr import parse_tsv, run_tesseract

THUMB_SIZES = {"s": (88, 112), "m": (176, 224), "l": (352, 448)}  # 2× and 4× of the 44×56 card thumb


@dataclass(frozen=True)
class Heading:
    page: int  # 1-based
    offset: int  # char offset in that page's text where the heading starts
    level: int  # 0 = top level
    title: str


@dataclass
class PageData:
    number: int  # 1-based
    width: float  # displayed (rotated) size in points
    height: float
    rotation: int
    text: str
    words: list[Word]
    ocr: bool = False
    ocr_confidence: float | None = None
    line_font_sizes: list[tuple[int, int, float]] = field(
        default_factory=list
    )  # (start, end, size) per text line


@dataclass
class ExtractResult:
    pages: list[PageData]
    headings: list[Heading]
    thumbnails: dict[str, str]  # size → file path (WebP)


@dataclass(frozen=True)
class ExtractOptions:
    max_pages: int
    ocr_min_chars: int
    tesseract_cmd: str
    ocr_langs: str
    ocr_dpi: int
    ocr_timeout_s: float


def _limit_resources() -> None:
    """Child-process limits. RLIMIT_AS isn't enforced on macOS; containers also cap memory."""
    if sys.platform.startswith("linux"):
        two_gb = 2 * 1024**3
        resource.setrlimit(resource.RLIMIT_AS, (two_gb, two_gb))
    os.nice(5)


def run_isolated(pdf: Path, out_dir: Path, opts: ExtractOptions, timeout_s: float) -> ExtractResult:
    """Extraction in a fresh 'spawn' child with resource limits and a wall-clock timeout."""
    with ProcessPoolExecutor(
        max_workers=1, mp_context=get_context("spawn"), initializer=_limit_resources
    ) as pool:
        future = pool.submit(extract, pdf, out_dir, opts)
        try:
            return future.result(timeout=timeout_s)
        except FutureTimeout:
            for proc in pool._processes.values():  # the executor can't cancel a running task
                proc.kill()
            raise TimeoutError(f"extraction exceeded {timeout_s:.0f} s") from None
        except BrokenProcessPool as e:
            raise ReadFailure(FILE_CORRUPT, "the parser crashed on this file") from e


def extract(pdf_path: Path, out_dir: Path, opts: ExtractOptions) -> ExtractResult:
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    try:
        doc = pdfium.PdfDocument(str(pdf_path))
    except pdfium.PdfiumError as e:
        code = getattr(e, "err_code", None)
        raise ReadFailure(PDF_ENCRYPTED if code == 4 else FILE_CORRUPT, str(e)) from None
    try:
        if len(doc) == 0:
            raise ReadFailure(FILE_CORRUPT, "no pages")
        if len(doc) > opts.max_pages:
            raise ReadFailure(TOO_LARGE, f"{len(doc)} pages")
        pages: list[PageData] = []
        for index in range(len(doc)):
            page = doc[index]
            rotation = page.get_rotation() % 360
            w, h = page.get_size()
            text_page = page.get_textpage()
            n = text_page.count_chars()
            text = text_page.get_text_range(0, n) if n else ""
            if len(text) != n:  # PDFium normally keeps these 1:1; fall back to per-char reads if not
                text = "".join(text_page.get_text_range(i, 1) or " " for i in range(n))
            # Loose boxes (font ascent→descent) give every word on a line the same height, so highlights form an
            # even band instead of hugging each glyph (ADR-0003; geometry fixtures in packages/contracts).
            words = _words(text, partial(text_page.get_charbox, loose=True), w, h, rotation)
            line_sizes = _line_font_sizes(text, partial(raw.FPDFText_GetFontSize, text_page.raw))
            disp_w, disp_h = (h, w) if rotation in (90, 270) else (w, h)
            data = PageData(index + 1, disp_w, disp_h, rotation, text, words, line_font_sizes=line_sizes)
            if len(text.strip()) < opts.ocr_min_chars:
                _ocr_page(page, data, opts)
            pages.append(data)
            text_page.close()
            page.close()
        headings = _outline_headings(doc, pages) or _heuristic_headings(pages)
        thumbnails = _thumbnails(doc, out_dir)
        return ExtractResult(pages, headings, thumbnails)
    finally:
        doc.close()


def _words(
    text: str, charbox: Callable[[int], tuple[float, float, float, float]], w: float, h: float, rotation: int
) -> list[Word]:
    words: list[Word] = []
    start: int | None = None
    box: list[float] | None = None
    for i, ch in enumerate(text + " "):
        if ch.isspace() or i == len(text):
            if start is not None and box is not None:
                x0, y0, x1, y1 = to_display((box[0], box[1], box[2], box[3]), w, h, rotation)
                words.append(Word(start, i, x0, y0, x1, y1))
            start, box = None, None
            continue
        left, bottom, right, top = charbox(i)
        if right <= left and top <= bottom:  # zero-size glyph: keep the word but don't extend its box
            if start is None:
                start = i
            continue
        if start is None:
            start, box = i, [left, bottom, right, top]
        elif box is None:
            box = [left, bottom, right, top]
        else:
            box = [min(box[0], left), min(box[1], bottom), max(box[2], right), max(box[3], top)]
    return words


def _line_font_sizes(text: str, font_size: Callable[[int], float]) -> list[tuple[int, int, float]]:
    out: list[tuple[int, int, float]] = []
    pos = 0
    for line in text.split("\r\n") if "\r\n" in text else text.split("\n"):
        end = pos + len(line)
        sizes = [round(font_size(i), 1) for i in range(pos, end) if not text[i].isspace()]
        if sizes:
            out.append((pos, end, Counter(sizes).most_common(1)[0][0]))
        pos = end + (2 if "\r\n" in text else 1)
    return out


def _ocr_page(page: Any, data: PageData, opts: ExtractOptions) -> None:
    scale = opts.ocr_dpi / 72
    image = page.render(scale=scale, grayscale=True).to_pil()  # rendered in display orientation
    with tempfile.TemporaryDirectory() as tmp:
        png = Path(tmp) / "page.png"
        image.save(png)
        tsv = run_tesseract(opts.tesseract_cmd, png, opts.ocr_langs, opts.ocr_timeout_s)
    ocr = parse_tsv(tsv, image.width, image.height, min_conf=10)
    if len(ocr.text.strip()) > len(data.text.strip()):
        data.text, data.words, data.ocr, data.ocr_confidence = ocr.text, ocr.words, True, ocr.mean_confidence
        data.line_font_sizes = []


def _outline_headings(doc: Any, pages: list[PageData]) -> list[Heading]:
    """Bookmarks (PDF outline; Word headings via the rendition) located in the page text."""
    found: list[Heading] = []
    for item in doc.get_toc(max_depth=4):
        dest = item.get_dest()
        title = (item.get_title() or "").strip()
        if dest is None or not title:
            continue
        page_no = dest.get_index() + 1
        if not 1 <= page_no <= len(pages):
            continue
        offset = _find_title(pages[page_no - 1].text, title)
        found.append(Heading(page_no, offset, item.level, title))
    return sorted(found, key=lambda x: (x.page, x.offset))


def _find_title(text: str, title: str) -> int:
    """Where a bookmark title appears in the page text (whitespace-insensitive); 0 if it doesn't."""
    pattern = r"\s+".join(re.escape(w) for w in title.split())
    m = re.search(pattern, text, re.IGNORECASE)
    return m.start() if m else 0


def _heuristic_headings(pages: list[PageData]) -> list[Heading]:
    """No outline: short lines set noticeably larger than body text, ranked by size into levels."""
    sizes = [s for p in pages for (_, _, s) in p.line_font_sizes]
    if not sizes:
        return []
    body = Counter(sizes).most_common(1)[0][0]
    candidates: list[tuple[PageData, int, int, float]] = []
    for p in pages:
        for start, end, size in p.line_font_sizes:
            line = p.text[start:end].strip()
            if size >= body * 1.2 and 2 <= len(line) <= 120 and not line.endswith((".", ",", ";")):
                candidates.append((p, start, end, size))
    levels = sorted({c[3] for c in candidates}, reverse=True)[:3]
    return [
        Heading(p.number, start, levels.index(size), p.text[start:end].strip())
        for p, start, end, size in candidates
        if size in levels
    ]


def _thumbnails(doc: Any, out_dir: Path) -> dict[str, str]:
    """Page 1, top-anchored crop at the card's 44×56 aspect so letterheads stay recognisable."""
    from PIL import Image

    first = doc[0].render(scale=2.5).to_pil().convert("RGB")
    out: dict[str, str] = {}
    for key, (tw, th) in THUMB_SIZES.items():
        scaled_h = round(first.height * tw / first.width)
        img = first.resize((tw, scaled_h), Image.Resampling.LANCZOS)
        if scaled_h >= th:
            img = img.crop((0, 0, tw, th))
        else:
            canvas = Image.new("RGB", (tw, th), "white")
            canvas.paste(img, (0, 0))
            img = canvas
        path = out_dir / f"thumb-{key}.webp"
        img.save(path, "WEBP", quality=80, method=6)
        out[key] = str(path)
    return out
