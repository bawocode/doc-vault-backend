"""PDFium extraction on generated documents. OCR/DOCX cases need Docker (tesseract shim, Gotenberg)."""

import asyncio
import os
import shutil
import urllib.request
from pathlib import Path

import pytest

from docvault_worker.read import docx
from docvault_worker.read.errors import FILE_CORRUPT, PDF_ENCRYPTED, TOO_LARGE, ReadFailure
from docvault_worker.read.extract import ExtractOptions, run_isolated

from .fixtures import documents as fx

SHIM = str(Path(__file__).parents[1] / "scripts" / "tesseract-docker.sh")
TESSERACT = os.environ.get("TESSERACT_CMD") or (
    shutil.which("tesseract") or (SHIM if shutil.which("docker") else "")
)
GOTENBERG = os.environ.get("GOTENBERG_URL", "http://localhost:53000")


def opts(**kw: object) -> ExtractOptions:
    base = {
        "max_pages": 2000,
        "ocr_min_chars": 50,
        "tesseract_cmd": TESSERACT or "false",
        "ocr_langs": "eng",
        "ocr_dpi": 300,
        "ocr_timeout_s": 60.0,
    }
    return ExtractOptions(**{**base, **kw})  # type: ignore[arg-type]


def gotenberg_up() -> bool:
    try:
        with urllib.request.urlopen(f"{GOTENBERG}/health", timeout=2):  # noqa: S310 - local test URL
            return True
    except OSError:
        return False


def test_outline_headings_text_and_thumbnails(tmp_path: Path) -> None:
    r = run_isolated(fx.outline_pdf(tmp_path / "o.pdf"), tmp_path, opts(), 120)
    assert len(r.pages) == 3
    assert [(h.page, h.level, h.title) for h in r.headings] == [
        (1, 0, "Introduction"),
        (2, 0, "Payment terms"),
        (2, 1, "Late fees"),
        (3, 0, "Termination"),
    ]
    p = r.pages[0]
    assert p.text.startswith("Introduction") and not p.ocr
    first = p.words[0]
    assert p.text[first.start : first.end] == "Introduction"
    # Heading drawn at x=60pt, baseline 780pt on A4 (595×842): near the top-left in display space.
    assert 0.09 < first.x0 < 0.11 and 0.04 < first.y0 < 0.07
    assert set(r.thumbnails) == {"s", "m", "l"}
    from PIL import Image

    assert Image.open(r.thumbnails["m"]).size == (176, 224)


def test_font_size_headings_without_outline(tmp_path: Path) -> None:
    r = run_isolated(fx.font_headings_pdf(tmp_path / "f.pdf"), tmp_path, opts(), 120)
    assert [(h.page, h.title) for h in r.headings] == [(1, "Warranty"), (2, "Exclusions")]


def test_rotated_page_reports_display_size(tmp_path: Path) -> None:
    r = run_isolated(fx.rotated_pdf(tmp_path / "r.pdf"), tmp_path, opts(), 120)
    p = r.pages[0]
    assert p.rotation == 90 and p.width > p.height
    w = next(w for w in p.words if p.text[w.start : w.end] == "Rotated")
    # Text runs top→bottom after a 90° clockwise turn, near the right edge.
    assert (w.y1 - w.y0) > (w.x1 - w.x0) and w.x0 > 0.85


@pytest.mark.parametrize(
    ("make", "code"), [(fx.encrypted_pdf, PDF_ENCRYPTED), (fx.corrupt_pdf, FILE_CORRUPT)]
)
def test_unreadable_pdfs_are_classified(tmp_path: Path, make, code: str) -> None:  # type: ignore[no-untyped-def]
    with pytest.raises(ReadFailure) as e:
        run_isolated(make(tmp_path / "x.pdf"), tmp_path, opts(), 60)
    assert e.value.code == code


def test_page_limit(tmp_path: Path) -> None:
    with pytest.raises(ReadFailure) as e:
        run_isolated(fx.outline_pdf(tmp_path / "o.pdf"), tmp_path, opts(max_pages=2), 60)
    assert e.value.code == TOO_LARGE


@pytest.mark.integration
@pytest.mark.skipif(not TESSERACT, reason="needs tesseract or Docker")
def test_scanned_page_is_ocrd(tmp_path: Path) -> None:
    r = run_isolated(fx.scanned_pdf(tmp_path / "s.pdf"), tmp_path, opts(), 180)
    p = r.pages[0]
    assert p.ocr and (p.ocr_confidence or 0) > 70
    assert "Total amount paid 4200" in p.text
    w = next(w for w in p.words if p.text[w.start : w.end] == "SCANNED")
    assert 0.08 < w.x0 < 0.12 and 0.08 < w.y0 < 0.12  # drawn at (120, 160) px on a 1240×1754 image


@pytest.mark.integration
@pytest.mark.skipif(not gotenberg_up(), reason="needs Gotenberg (docker compose up gotenberg)")
def test_docx_rendition_keeps_word_headings(tmp_path: Path) -> None:
    src = fx.headings_docx(tmp_path / "h.docx")
    docx.check_zip(src)
    asyncio.run(docx.convert_to_pdf(GOTENBERG, src, tmp_path / "h.pdf"))
    r = run_isolated(tmp_path / "h.pdf", tmp_path, opts(), 120)
    assert [(h.level, h.title) for h in r.headings] == [(0, "Lease agreement"), (1, "Rent"), (1, "Repairs")]
