"""Generates the highlight-geometry fixtures in packages/contracts/fixtures/layout/ (ADR-0003, VIEW-1/3).

Each fixture is a real layout artefact (the read stage's own output for a generated document) plus
cases: a phrase, its page-text char range, and the boxes a correct highlight must cover. The expected
boxes come from sources independent of the worker's word boxes:

- single column: Helvetica metrics at the exact coordinates reportlab drew the text;
- OCR scan: Pillow's bounding box for the text drawn into the scanned image;
- two columns, rotated page, DOCX rendition: PDFium's own text search (FPDFText_Find) with its loose
  char boxes, mapped to display space by a rotation transform written out separately below.

The mobile app's HighlightResolver must match these with IoU >= 0.8 (geometry test in doc-vault-mobile).

Run (needs Gotenberg on :53000 and tesseract or TESSERACT_CMD):
    .venv/bin/python scripts/make_layout_fixtures.py
"""

from __future__ import annotations

import asyncio
import gzip
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pypdfium2 as pdfium
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import getFont
from reportlab.pdfgen import canvas

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from docvault_worker.read import docx
from docvault_worker.read.extract import ExtractOptions, extract
from docvault_worker.read.layout import build_layout

OUT = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures" / "layout"
W, H = A4
FONT = "Helvetica"
ASC, DESC = getFont(FONT).face.ascent / 1000, getFont(FONT).face.descent / 1000  # 0.718, -0.207


def norm_box(x0: float, y0_top: float, x1: float, y1_top: float, w: float = W, h: float = H) -> list[float]:
    return [round(x0 / w, 4), round(y0_top / h, 4), round(x1 / w, 4), round(y1_top / h, 4)]


def metric_box(x: float, baseline: float, text: str, size: float) -> list[float]:
    """Box of `text` drawn at (x, baseline) in PDF space, as display-space normalised coords."""
    width = getFont(FONT).stringWidth(text, size)
    return norm_box(x, H - (baseline + ASC * size), x + width, H - (baseline + DESC * size))


# --- documents ------------------------------------------------------------------------------------


def single_column(path: Path) -> list[dict]:
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setFont(FONT, 11)
    lines = [
        "This tenancy agreement is made between the landlord and the tenant named below.",
        "The tenant must give two months written notice to end the tenancy early. The deposit",
        "is held in a government approved protection scheme and returned within ten days.",
    ]
    for i, line in enumerate(lines):
        c.drawString(60, 760 - i * 18, line)
    c.showPage()
    c.save()
    # Same-line phrase, and a phrase that wraps onto the next line (two rects expected).
    l1 = lines[1]
    a = l1.index("written notice")
    x_a = 60 + getFont(FONT).stringWidth(l1[:a], 11)
    b = l1.index("The deposit")
    x_b = 60 + getFont(FONT).stringWidth(l1[:b], 11)
    return [
        {"phrase": "written notice", "expected": [metric_box(x_a, 760 - 18, "written notice", 11)]},
        {
            "phrase": "The deposit\r\nis held",
            "expected": [
                metric_box(x_b, 760 - 18, "The deposit", 11),
                metric_box(60, 760 - 36, "is held", 11),
            ],
        },
    ]


def two_column(path: Path) -> list[dict]:
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setFont(FONT, 10)
    left = ["Section one covers the payment", "schedule and the late fee of", "two percent per month."]
    right = [
        "Section two covers repairs. The",
        "landlord fixes the boiler within",
        "seven days of being told.",
    ]
    for i, (lt, rt) in enumerate(zip(left, right, strict=True)):
        c.drawString(50, 760 - i * 14, lt)
        c.drawString(320, 760 - i * 14, rt)
    c.showPage()
    c.save()
    return [{"phrase": "late fee", "oracle": "pdfium"}, {"phrase": "fixes the boiler", "oracle": "pdfium"}]


def rotated(path: Path) -> list[dict]:
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setFont(FONT, 12)
    c.drawString(60, 780, "Rotated schedule of payments due each quarter")
    c.drawString(60, 760, "Final instalment falls on the last working day")
    c.setPageRotation(90)
    c.showPage()
    c.save()
    return [{"phrase": "Final instalment", "oracle": "pdfium"}]


def scanned(path: Path) -> list[dict]:
    img = Image.new("L", (1240, 1754), 255)
    draw = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=44)
    lines = ["WARRANTY CARD", "Valid for two years from purchase", "Keep this card safe"]
    cases = []
    for i, line in enumerate(lines):
        draw.text((120, 200 + i * 90), line, fill=0, font=font)
    phrase = "two years"
    line = lines[1]
    x = 120 + draw.textlength(line[: line.index(phrase)], font=font)
    x0, y0, x1, y1 = draw.textbbox((x, 290), phrase, font=font)
    cases.append(
        {
            "phrase": phrase,
            "expected": [
                [round(x0 / 1240, 4), round(y0 / 1754, 4), round(x1 / 1240, 4), round(y1 / 1754, 4)]
            ],
        }
    )
    buf = path.with_suffix(".png")
    img.save(buf)
    c = canvas.Canvas(str(path), pagesize=A4)
    c.drawImage(ImageReader(str(buf)), 0, 0, width=W, height=H)
    c.showPage()
    c.save()
    return cases


def docx_rendition(path: Path) -> list[dict]:
    from docx import Document

    d = Document()
    d.add_heading("Home insurance policy", level=1)
    d.add_paragraph(
        "An excess of two hundred and fifty thousand naira applies to each claim under this policy."
    )
    d.add_paragraph("Claims must be reported within thirty days of discovering the loss.")
    src = path.with_suffix(".docx")
    d.save(str(src))
    asyncio.run(docx.convert_to_pdf(os.environ.get("GOTENBERG_URL", "http://localhost:53000"), src, path))
    return [{"phrase": "within thirty days", "oracle": "pdfium"}]


# --- oracle ---------------------------------------------------------------------------------------


def to_display_independent(
    left: float, bottom: float, right: float, top: float, w: float, h: float, rot: int
) -> list[float]:
    """PDF user space (bottom-left origin) → display space after a clockwise /Rotate, normalised."""
    # Corner points in top-left-origin unrotated space.
    pts = [(left, h - top), (right, h - bottom)]
    if rot == 90:  # clockwise: x' = h - y, y' = x ; displayed size h × w
        pts, dw, dh = [(h - y, x) for x, y in pts], h, w
    elif rot == 180:
        pts, dw, dh = [(w - x, h - y) for x, y in pts], w, h
    elif rot == 270:
        pts, dw, dh = [(y, w - x) for x, y in pts], h, w
    else:
        dw, dh = w, h
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return [round(min(xs) / dw, 4), round(min(ys) / dh, 4), round(max(xs) / dw, 4), round(max(ys) / dh, 4)]


def pdfium_boxes(pdf: Path, phrase: str) -> list[list[float]]:
    """PDFium finds the phrase; its loose char boxes are unioned per line (split at line breaks)."""
    doc = pdfium.PdfDocument(str(pdf))
    page = doc[0]
    w, h = page.get_size()
    rot = page.get_rotation() % 360
    tp = page.get_textpage()
    text = tp.get_text_range(0, tp.count_chars())
    found = tp.search(phrase.replace("\r\n", " "), match_case=True).get_next()
    if found is None:
        raise SystemExit(f"pdfium did not find {phrase!r} in {pdf.name}")
    index, count = found
    lines: list[list[float]] = []
    current: list[float] | None = None
    for i in range(index, index + count):
        if text[i] in "\r\n":
            if current:
                lines.append(current)
            current = None
            continue
        if text[i].isspace():
            continue
        left, bottom, right, top = tp.get_charbox(i, loose=True)
        current = (
            [left, bottom, right, top]
            if current is None
            else [
                min(current[0], left),
                min(current[1], bottom),
                max(current[2], right),
                max(current[3], top),
            ]
        )
    if current:
        lines.append(current)
    doc.close()
    return [to_display_independent(*box, w, h, rot) for box in lines]


# --- main -----------------------------------------------------------------------------------------


def main() -> None:
    tesseract = os.environ.get("TESSERACT_CMD") or shutil.which("tesseract")
    if not tesseract:
        tesseract = str(Path(__file__).resolve().parent / "tesseract-docker.sh")
    opts = ExtractOptions(
        max_pages=10,
        ocr_min_chars=50,
        tesseract_cmd=tesseract,
        ocr_langs="eng",
        ocr_dpi=300,
        ocr_timeout_s=120,
    )
    OUT.mkdir(parents=True, exist_ok=True)
    makers = {
        "single-column": single_column,
        "two-column": two_column,
        "rotated": rotated,
        "ocr": scanned,
        "docx-rendition": docx_rendition,
    }
    with tempfile.TemporaryDirectory() as tmp:
        for name, make in makers.items():
            pdf = Path(tmp) / f"{name}.pdf"
            cases = make(pdf)
            result = extract(pdf, Path(tmp), opts)
            layout = json.loads(gzip.decompress(build_layout(result.pages)))
            text = layout["pages"][0]["text"]
            out_cases = []
            for case in cases:
                start = text.find(case["phrase"])
                if start < 0:
                    raise SystemExit(f"{name}: phrase {case['phrase']!r} not in page text {text[:200]!r}")
                expected = case.get("expected") or pdfium_boxes(pdf, case["phrase"])
                out_cases.append(
                    {
                        "page": 1,
                        "phrase": case["phrase"],
                        "charRange": [start, start + len(case["phrase"])],
                        "expected": expected,
                        "oracle": case.get("oracle", "metrics" if name != "ocr" else "pillow"),
                    }
                )
            (OUT / f"{name}.json").write_text(
                json.dumps({"layout": layout, "cases": out_cases}, ensure_ascii=False, indent=1) + "\n"
            )
            print(
                f"{name}: {len(out_cases)} case(s), "
                f"rot={layout['pages'][0]['rot']}, ocr={layout['pages'][0]['ocr']}"
            )


if __name__ == "__main__":
    main()
