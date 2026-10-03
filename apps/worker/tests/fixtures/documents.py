"""Generated test documents. Built at test time (no binary fixtures in git) from reportlab / python-docx."""

import io
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas
from reportlab.pdfgen.canvas import Canvas

LOREM = (
    "Payment is due within thirty days of the invoice date. Late payments accrue interest at two percent "
    "per month. The tenant must keep the premises in good repair. Either party may end this agreement "
    "with sixty days written notice. Notices must be delivered by registered post or email. "
)


def _paragraphs(c: Canvas, y: float, n: int, size: int = 11) -> float:
    c.setFont("Helvetica", size)
    for i in range(n):
        line = f"{i + 1}. " + LOREM
        words, current = line.split(), ""
        for w in words:
            if c.stringWidth(current + " " + w, "Helvetica", size) > 480:
                c.drawString(60, y, current)
                y -= size * 1.4
                current = w
            else:
                current = f"{current} {w}".strip()
        c.drawString(60, y, current)
        y -= size * 2.4
    return y


def outline_pdf(path: Path) -> Path:
    """Three pages, each with a heading registered in the PDF outline (bookmarks)."""
    c = canvas.Canvas(str(path), pagesize=A4)
    for i, title in enumerate(["Introduction", "Payment terms", "Termination"]):
        c.bookmarkPage(f"s{i}")
        c.addOutlineEntry(title, f"s{i}", level=0)
        c.setFont("Helvetica-Bold", 20)
        c.drawString(60, 780, title)
        if i == 1:
            c.bookmarkPage("s1a")
            c.addOutlineEntry("Late fees", "s1a", level=1)
        _paragraphs(c, 740, 6)
        c.showPage()
    c.save()
    return path


def font_headings_pdf(path: Path) -> Path:
    """No outline: headings are only distinguishable by font size."""
    c = canvas.Canvas(str(path), pagesize=A4)
    for title in ["Warranty", "Exclusions"]:
        c.setFont("Helvetica-Bold", 18)
        c.drawString(60, 780, title)
        _paragraphs(c, 740, 5)
        c.showPage()
    c.save()
    return path


def rotated_pdf(path: Path) -> Path:
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setFont("Helvetica", 14)
    c.drawString(60, 780, "Rotated page marker text for geometry checks and more words here")
    _paragraphs(c, 740, 2)
    c.setPageRotation(90)
    c.showPage()
    c.save()
    return path


def scanned_pdf(path: Path) -> Path:
    """An image-only page (no text layer) so the OCR path runs."""
    img = Image.new("L", (1240, 1754), 255)
    draw = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=44)
    for i, line in enumerate(["SCANNED RECEIPT", "Total amount paid 4200", "Thank you for your order"]):
        draw.text((120, 160 + i * 90), line, fill=0, font=font)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    buf.seek(0)
    c = canvas.Canvas(str(path), pagesize=A4)
    c.drawImage(ImageReader(buf), 0, 0, width=A4[0], height=A4[1])
    c.showPage()
    c.save()
    return path


def encrypted_pdf(path: Path) -> Path:
    from reportlab.lib.pdfencrypt import StandardEncryption

    c = canvas.Canvas(str(path), pagesize=A4, encrypt=StandardEncryption("user-pw", "owner-pw"))
    c.drawString(60, 780, "secret")
    c.showPage()
    c.save()
    return path


def corrupt_pdf(path: Path) -> Path:
    path.write_bytes(b"%PDF-1.7\n1 0 obj << /Type /Catalog >> broken stream without xref\n%%EOF")
    return path


def headings_docx(path: Path) -> Path:
    from docx import Document

    d = Document()
    d.add_heading("Lease agreement", level=1)
    d.add_paragraph(LOREM * 2)
    d.add_heading("Rent", level=2)
    d.add_paragraph(LOREM * 3)
    d.add_heading("Repairs", level=2)
    d.add_paragraph(LOREM * 2)
    d.save(str(path))
    return path


def bomb_docx(path: Path) -> Path:
    """Looks like a DOCX but expands far beyond the ratio limit."""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", b"<w:document/>" + b" " * (60 * 1024 * 1024))
    return path


def nested_docx(path: Path) -> Path:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "<w:document/>")
        z.writestr("word/embeddings/inner.zip", b"PK\x05\x06" + b"\0" * 18)
    return path
