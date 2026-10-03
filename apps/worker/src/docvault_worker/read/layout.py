"""Layout artefact v1 (ADR-0003): page text + word boxes, the viewer's source for highlights and find."""

import gzip
import json

from .extract import PageData


def build_layout(pages: list[PageData]) -> bytes:
    payload = {
        "v": 1,
        "pages": [
            {
                "n": p.number,
                "w": round(p.width, 2),
                "h": round(p.height, 2),
                "rot": p.rotation,
                "ocr": p.ocr,
                "text": p.text,
                "words": [w.as_row() for w in p.words],
            }
            for p in pages
        ],
    }
    return gzip.compress(
        json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"), mtime=0
    )
