"""DOCX → PDF rendition (ADR-0004, ADR-0013): zip-bomb checks here, conversion in the Gotenberg sidecar."""

import asyncio
import zipfile
from pathlib import Path

import httpx

from .errors import DOCX_INVALID, ReadFailure

MAX_ENTRIES = 10_000
MAX_UNCOMPRESSED = 500 * 1024 * 1024
MAX_RATIO = 100  # real DOCX XML expands ~20–30×; bombs expand 1000×+ (ADR-0013)
NESTED_ARCHIVE_SUFFIXES = (".zip", ".docx", ".xlsx", ".pptx", ".jar", ".7z", ".rar", ".gz")


def check_zip(path: Path) -> None:
    """Rejects decompression bombs and nested archives before anything parses the document."""
    size = path.stat().st_size
    try:
        with zipfile.ZipFile(path) as z:
            infos = z.infolist()
    except zipfile.BadZipFile as e:
        raise ReadFailure(DOCX_INVALID, "not a zip") from e
    if len(infos) > MAX_ENTRIES:
        raise ReadFailure(DOCX_INVALID, f"{len(infos)} entries")
    total = sum(i.file_size for i in infos)
    if total > min(MAX_RATIO * size, MAX_UNCOMPRESSED):
        raise ReadFailure(DOCX_INVALID, f"expands to {total} bytes")
    if any(i.filename.lower().endswith(NESTED_ARCHIVE_SUFFIXES) for i in infos):
        raise ReadFailure(DOCX_INVALID, "nested archive")


async def convert_to_pdf(gotenberg_url: str, docx: Path, out: Path, timeout_s: float = 120.0) -> None:
    """LibreOffice conversion via Gotenberg. 4xx = the file is the problem; 5xx/timeouts = retry."""
    async with httpx.AsyncClient(timeout=timeout_s) as client:
        with docx.open("rb") as f:
            files = {
                "files": (
                    "document.docx",
                    f,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            }
            # PDF bookmarks from Word headings give us heading_path (ADR-0004).
            data = {"exportBookmarks": "true", "exportFormFields": "false"}
            r = await client.post(
                f"{gotenberg_url.rstrip('/')}/forms/libreoffice/convert", files=files, data=data
            )
    if 400 <= r.status_code < 500:
        raise ReadFailure(DOCX_INVALID, f"conversion rejected ({r.status_code})")
    r.raise_for_status()
    await asyncio.to_thread(out.write_bytes, r.content)
