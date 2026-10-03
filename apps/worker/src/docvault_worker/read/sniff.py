"""File-type detection from magic bytes. The declared type is advisory (security-architecture §5)."""

import zipfile
from pathlib import Path
from typing import Literal

from .errors import UNSUPPORTED_TYPE, ReadFailure

Kind = Literal["pdf", "docx"]


def sniff(path: Path) -> Kind | None:
    with path.open("rb") as f:
        head = f.read(1024)
    if b"%PDF-" in head[:1024]:  # some producers put a few bytes before the header
        return "pdf"
    if head.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(path) as z:
                names = set(z.namelist())
        except zipfile.BadZipFile:
            return None
        if "[Content_Types].xml" in names and "word/document.xml" in names:
            return "docx"
    return None


def require_kind(path: Path, declared: str) -> Kind:
    """The real type must be supported and match what the client declared."""
    actual = sniff(path)
    if actual is None or actual != declared:
        raise ReadFailure(UNSUPPORTED_TYPE, f"declared {declared}, detected {actual}")
    return actual
