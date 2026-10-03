"""OCR fallback for pages with (almost) no text layer (ARCH p.3: < 50 chars)."""

import csv
import io
import shlex
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .geometry import Word


@dataclass(frozen=True)
class OcrPage:
    text: str
    words: list[Word]  # normalised display coords
    mean_confidence: float


def run_tesseract(cmd: str, image: Path, langs: str, timeout_s: float) -> str:
    """`cmd` is the tesseract executable (native in the image; a Docker shim in local dev)."""
    argv = [*shlex.split(cmd), str(image), "stdout", "-l", langs, "--psm", "3", "tsv"]
    out = subprocess.run(argv, capture_output=True, timeout=timeout_s, check=True)  # noqa: S603 - fixed argv, no shell
    return out.stdout.decode("utf-8", errors="replace")


def parse_tsv(tsv: str, width: int, height: int, min_conf: float = 0.0) -> OcrPage:
    """Builds page text from Tesseract words, keeping char offsets and boxes aligned with the text."""
    rows = list(csv.DictReader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE))
    text = io.StringIO()
    words: list[Word] = []
    confs: list[float] = []
    pos = 0
    last: tuple[str, str, str] | None = None
    for r in rows:
        word = (r.get("text") or "").strip()
        try:
            conf = float(r.get("conf") or -1)
        except ValueError:
            conf = -1
        if not word or conf < min_conf:
            continue
        key = (r["block_num"], r["par_num"], r["line_num"])
        if last is not None:
            sep = "\n" if key != last else " "
            if last[:2] != key[:2]:
                sep = "\n\n"  # new paragraph
            text.write(sep)
            pos += len(sep)
        left, top, w, h = (int(r[k]) for k in ("left", "top", "width", "height"))
        words.append(
            Word(pos, pos + len(word), left / width, top / height, (left + w) / width, (top + h) / height)
        )
        text.write(word)
        pos += len(word)
        confs.append(conf)
        last = key
    return OcrPage(text.getvalue(), words, sum(confs) / len(confs) if confs else 0.0)
