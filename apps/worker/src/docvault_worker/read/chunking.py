"""Structure-aware chunking (ARCH p.3): split by heading, then paragraph/sentence; 300–500 tokens with
~15 % overlap; every chunk keeps exact (page, char offset) bounds and its heading path.

Token counts are estimated (words / 0.75). Embedding limits (8k tokens) are far above our 500-token
chunks, so an estimate is enough here; Stage 5 can recount with the provider's tokenizer.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

from .extract import Heading, PageData

TARGET_TOKENS = 400
MAX_TOKENS = 500
MIN_TOKENS = 300
OVERLAP_RATIO = 0.15

_SENTENCE_END = re.compile(r"(?<=[.!?])[\"')\]]?\s+(?=[A-Z0-9\"'(\[])")
_PARAGRAPH_BREAK = re.compile(r"(?:\r?\n){2,}")


def estimate_tokens(text: str) -> int:
    words = len(text.split())
    return max(1, math.ceil(words / 0.75)) if words else 0


@dataclass(frozen=True)
class Unit:
    """A sentence (or short paragraph) located in the page text."""

    page: int
    start: int
    end: int
    tokens: int
    heading: tuple[str, ...]


@dataclass(frozen=True)
class Chunk:
    ordinal: int
    page_from: int
    start_offset: int
    page_to: int
    end_offset: int
    heading_path: tuple[str, ...]
    text: str
    token_count: int


def build_chunks(pages: list[PageData], headings: list[Heading]) -> list[Chunk]:
    units = _units(pages, headings)
    texts = {p.number: p.text for p in pages}
    chunks: list[Chunk] = []
    i = 0
    while i < len(units):
        heading = units[i].heading
        j, tokens = i, 0
        while j < len(units) and units[j].heading == heading:
            if tokens and tokens + units[j].tokens > MAX_TOKENS:
                break
            tokens += units[j].tokens
            j += 1
            if tokens >= TARGET_TOKENS:
                break
        chunks.append(_make(len(chunks), units[i:j], texts))
        if j >= len(units):
            break
        if units[j].heading != heading:
            i = j  # hard boundary at a heading: no overlap across sections
            continue
        # Overlap: step back over trailing units worth ~15 % of this chunk (at least one unit forward).
        back, k = 0, j
        while k - 1 > i and back + units[k - 1].tokens <= math.ceil(tokens * OVERLAP_RATIO):
            k -= 1
            back += units[k].tokens
        i = k if k > i else j
    return chunks


def _make(ordinal: int, span: list[Unit], texts: dict[int, str]) -> Chunk:
    first, last = span[0], span[-1]
    parts: list[str] = []
    for page in range(first.page, last.page + 1):
        t = texts[page]
        a = first.start if page == first.page else 0
        b = last.end if page == last.page else len(t)
        parts.append(t[a:b])
    text = " ".join(" ".join(parts).split())
    return Chunk(
        ordinal,
        first.page,
        first.start,
        last.page,
        last.end,
        first.heading,
        text,
        max(1, sum(u.tokens for u in span)),
    )


def _units(pages: list[PageData], headings: list[Heading]) -> list[Unit]:
    marks = sorted(headings, key=lambda h: (h.page, h.offset))
    units: list[Unit] = []
    path: list[str] = []
    mi = 0
    for page in pages:
        for p_start, p_end in _paragraphs(page.text):
            for s_start, s_end in _sentences(page.text, p_start, p_end):
                while mi < len(marks) and (marks[mi].page, marks[mi].offset) <= (page.number, s_start):
                    level = marks[mi].level
                    path = [*path[:level], marks[mi].title]
                    mi += 1
                tokens = estimate_tokens(page.text[s_start:s_end])
                if tokens:
                    units.extend(_split_long(page.number, s_start, s_end, page.text, tuple(path), tokens))
    return units


def _split_long(
    page: int, start: int, end: int, text: str, heading: tuple[str, ...], tokens: int
) -> list[Unit]:
    """A single sentence longer than the max (tables, run-on lists) is cut at word boundaries."""
    if tokens <= MAX_TOKENS:
        return [Unit(page, start, end, tokens, heading)]
    out: list[Unit] = []
    words = [(m.start() + start, m.end() + start) for m in re.finditer(r"\S+", text[start:end])]
    per = int(TARGET_TOKENS * 0.75)
    for k in range(0, len(words), per):
        group = words[k : k + per]
        out.append(
            Unit(page, group[0][0], group[-1][1], estimate_tokens(text[group[0][0] : group[-1][1]]), heading)
        )
    return out


def _paragraphs(text: str) -> list[tuple[int, int]]:
    spans, pos = [], 0
    for m in _PARAGRAPH_BREAK.finditer(text):
        spans.append((pos, m.start()))
        pos = m.end()
    spans.append((pos, len(text)))
    return [(a, b) for a, b in spans if text[a:b].strip()]


def _sentences(text: str, start: int, end: int) -> list[tuple[int, int]]:
    seg = text[start:end]
    spans, pos = [], 0
    for m in _SENTENCE_END.finditer(seg):
        spans.append((start + pos, start + m.start()))
        pos = m.end()
    spans.append((start + pos, end))
    out = []
    for a, b in spans:
        while a < b and text[a].isspace():
            a += 1
        while b > a and text[b - 1].isspace():
            b -= 1
        if a < b:
            out.append((a, b))
    return out
