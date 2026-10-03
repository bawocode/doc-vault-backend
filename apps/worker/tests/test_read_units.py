import itertools
import uuid
from pathlib import Path

import pytest

from docvault_worker.ids import uuid7
from docvault_worker.read import docx, language
from docvault_worker.read.chunking import MAX_TOKENS, build_chunks, estimate_tokens
from docvault_worker.read.errors import DOCX_INVALID, UNSUPPORTED_TYPE, ReadFailure
from docvault_worker.read.extract import Heading, PageData
from docvault_worker.read.geometry import to_display
from docvault_worker.read.ocr import parse_tsv
from docvault_worker.read.sniff import require_kind, sniff

from .fixtures import documents as fx


def page(n: int, text: str) -> PageData:
    return PageData(n, 600, 800, 0, text, [])


SENTENCE = "The tenant pays rent on the first day of every month without fail. "


# --- geometry ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("rotation", "expected"),
    [
        (0, (0.1, 0.2, 0.3, 0.4)),
        (90, (0.6, 0.1, 0.8, 0.3)),
        (180, (0.7, 0.6, 0.9, 0.8)),
        (270, (0.2, 0.7, 0.4, 0.9)),
    ],
)
def test_to_display_handles_every_rotation(rotation: int, expected: tuple[float, ...]) -> None:
    # Page 100×100 pt; box x 10–30, top edge 20 pt below the page top (y=80), bottom edge 40 (y=60).
    got = to_display((10, 60, 30, 80), 100, 100, rotation)
    assert got == pytest.approx(expected)


def test_to_display_normalises_against_rotated_size() -> None:
    # A 200×100 landscape-unrotated page shown at 90° is 100 wide, 200 tall.
    x0, y0, x1, y1 = to_display((0, 0, 200, 100), 200, 100, 90)
    assert (x0, y0, x1, y1) == pytest.approx((0, 0, 1, 1))


# --- chunking ---------------------------------------------------------------------------------------


def test_chunks_respect_token_bounds_and_overlap() -> None:
    text = SENTENCE * 200  # ~2.6k tokens
    chunks = build_chunks([page(1, text)], [])
    assert len(chunks) > 3
    assert all(c.token_count <= MAX_TOKENS for c in chunks)
    assert all(c.token_count >= 300 for c in chunks[:-1])
    for a, b in itertools.pairwise(chunks):
        assert b.start_offset < a.end_offset  # ~15 % overlap
        assert b.start_offset > a.start_offset  # always moves forward


def test_chunk_offsets_point_at_the_page_text() -> None:
    p1, p2 = page(1, SENTENCE * 3), page(2, SENTENCE * 3)
    (chunk,) = build_chunks([p1, p2], [])
    assert (chunk.page_from, chunk.start_offset) == (1, 0)
    assert (chunk.page_to, chunk.end_offset) == (2, len(p2.text.rstrip()))
    assert chunk.text.startswith("The tenant pays")


def test_headings_are_hard_boundaries_and_build_paths() -> None:
    body = SENTENCE * 5
    text = "Rent\n" + body + "\n\nLate fees\n" + body + "\n\nRepairs\n" + body
    headings = [
        Heading(1, 0, 0, "Rent"),
        Heading(1, text.index("Late fees"), 1, "Late fees"),
        Heading(1, text.index("Repairs"), 0, "Repairs"),
    ]
    chunks = build_chunks([page(1, text)], headings)
    assert [c.heading_path for c in chunks] == [("Rent",), ("Rent", "Late fees"), ("Repairs",)]
    assert chunks[1].start_offset == text.index("Late fees")


def test_overlong_sentence_is_split_at_word_boundaries() -> None:
    text = "word " * 2000
    chunks = build_chunks([page(1, text)], [])
    assert all(c.token_count <= MAX_TOKENS for c in chunks)
    assert all(text[c.start_offset] != " " for c in chunks)


def test_empty_document_has_no_chunks() -> None:
    assert build_chunks([page(1, ""), page(2, "   \n")], []) == []


def test_estimate_tokens() -> None:
    assert estimate_tokens("") == 0
    assert estimate_tokens("one two three") == 4


# --- OCR TSV ----------------------------------------------------------------------------------------

TSV = (
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
    "1\t1\t0\t0\t0\t0\t0\t0\t1000\t2000\t-1\t\n"
    "5\t1\t1\t1\t1\t1\t100\t200\t100\t40\t95.5\tHello\n"
    "5\t1\t1\t1\t1\t2\t220\t200\t120\t40\t90\tworld\n"
    "5\t1\t1\t1\t2\t1\t100\t260\t80\t40\t5\tnoise\n"
    "5\t1\t1\t2\t1\t1\t100\t400\t90\t40\t80\tNext\n"
)


def test_parse_tsv_keeps_offsets_and_boxes_aligned() -> None:
    ocr = parse_tsv(TSV, 1000, 2000, min_conf=10)
    assert ocr.text == "Hello world\n\nNext"
    for w in ocr.words:
        assert ocr.text[w.start : w.end] in {"Hello", "world", "Next"}
    assert ocr.words[0].as_row() == [0, 5, 0.1, 0.1, 0.2, 0.12]
    assert ocr.mean_confidence == pytest.approx((95.5 + 90 + 80) / 3)


# --- sniffing and DOCX safety -----------------------------------------------------------------------


def test_sniff_detects_real_types(tmp_path: Path) -> None:
    assert sniff(fx.corrupt_pdf(tmp_path / "a.pdf")) == "pdf"
    assert sniff(fx.headings_docx(tmp_path / "b.docx")) == "docx"
    (tmp_path / "c.bin").write_bytes(b"\x89PNG\r\n")
    assert sniff(tmp_path / "c.bin") is None


def test_declared_type_must_match(tmp_path: Path) -> None:
    pdf = fx.corrupt_pdf(tmp_path / "a.pdf")
    with pytest.raises(ReadFailure) as e:
        require_kind(pdf, "docx")
    assert e.value.code == UNSUPPORTED_TYPE


def test_zip_checks_accept_real_docx_and_reject_bombs(tmp_path: Path) -> None:
    docx.check_zip(fx.headings_docx(tmp_path / "ok.docx"))
    for make in (fx.bomb_docx, fx.nested_docx):
        with pytest.raises(ReadFailure) as e:
            docx.check_zip(make(tmp_path / f"{make.__name__}.docx"))
        assert e.value.code == DOCX_INVALID


# --- language, ids ----------------------------------------------------------------------------------


def test_language_maps_to_postgres_config() -> None:
    assert language.detect(SENTENCE * 3) == ("en", "english")
    assert language.detect("Le locataire paie le loyer le premier jour de chaque mois sans faute.") == (
        "fr",
        "french",
    )
    assert language.detect("short") == (None, "simple")


def test_uuid7_is_versioned_and_time_ordered() -> None:
    a, b = uuid7(), uuid7()
    assert a.version == 7 and a.variant == uuid.RFC_4122
    assert a.bytes[:6] <= b.bytes[:6]
