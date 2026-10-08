"""The ingest-read stage (data-flows §2–4, background-processing §2 stage protocol)."""

from __future__ import annotations

import asyncio
import json
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import structlog
from bullmq import UnrecoverableError
from psycopg.types.json import Jsonb

from ..config import Settings
from ..contracts.generated import IngestRead
from ..ids import uuid7
from ..infra.db import Database
from ..infra.queues import Producers
from ..infra.storage import Storage, document_prefix
from . import docx, language
from .chunking import build_chunks
from .errors import HASH_MISMATCH, READ_FAILED, ReadFailure
from .extract import ExtractOptions, ExtractResult, run_isolated
from .layout import build_layout
from .sniff import require_kind

log = structlog.get_logger()


@dataclass
class Deps:
    settings: Settings
    db: Database
    storage: Storage
    producers: Producers


@dataclass
class Artefacts:
    result: ExtractResult
    language: str | None
    fts_config: str
    keys: dict[str, Any]  # rendition_key, layout_key, thumb_keys
    written: list[str]  # every object key this attempt wrote (cleanup if the document vanished)


async def process(deps: Deps, job: Any) -> dict[str, Any]:
    try:
        payload = IngestRead.model_validate(job.data)
    except ValueError as e:
        log.error("job.payload_invalid", job_id=job.id)
        raise UnrecoverableError("PAYLOAD_INVALID") from e
    user_id, doc_id = str(payload.userId.root), str(payload.documentId.root)
    bound = log.bind(job_id=job.id, document_id=doc_id, attempt=job.attemptsMade + 1)
    started = time.monotonic()

    skip = await _begin(deps, payload, job.id)
    if skip:
        bound.info("read.skipped", reason=skip)
        return {"skipped": skip}

    try:
        artefacts = await _work(deps, payload, user_id, doc_id)
    except ReadFailure as e:
        bound.warning("read.failed", code=e.code)
        await _fail(deps, user_id, doc_id, job.id, e.code, started)
        raise UnrecoverableError(e.code) from None
    except Exception as e:
        final = job.attemptsMade + 1 >= int(job.opts.get("attempts") or 1)
        bound.warning("read.error", error=type(e).__name__, final=final)
        if final:
            await _fail(deps, user_id, doc_id, job.id, READ_FAILED, started)
        raise

    committed = await _commit(deps, payload, job.id, artefacts, started)
    if not committed:
        await deps.storage.delete_keys(artefacts.written)
        bound.info("read.discarded", reason="document no longer processing")
        return {"skipped": "cancelled"}
    await deps.producers.enqueue_next_stages(
        user_id, doc_id, payload.pipelineVersion, backlog=await _summary_backlog(deps, user_id)
    )
    await deps.producers.publish(user_id, {"type": "sync"})
    pages = len(artefacts.result.pages)
    bound.info(
        "read.done",
        pages=pages,
        ocr_pages=sum(p.ocr for p in artefacts.result.pages),
        duration_ms=int((time.monotonic() - started) * 1000),
    )
    return {"pages": pages}


async def _begin(deps: Deps, p: IngestRead, bull_job_id: str) -> str | None:
    """Step 2: lock, check the document still wants this read, mark the job row running."""
    user_id, doc_id = str(p.userId.root), str(p.documentId.root)
    async with deps.db.user_tx(user_id) as tx:
        cur = await tx.execute(
            "select status, stage, pipeline_version from documents where id = %s for update", (doc_id,)
        )
        row = await cur.fetchone()
        if row is None or row["status"] == "deleting":
            return "cancelled"
        if (
            row["status"] != "processing"
            or row["stage"] != "read"
            or row["pipeline_version"] != p.pipelineVersion
        ):
            return "duplicate"
        cur = await tx.execute(
            "update jobs set status = 'running', started_at = now(), error_code = null, error_detail = null"
            " where document_id = %s and bull_job_id = %s",
            (doc_id, bull_job_id),
        )
        if cur.rowcount == 0:  # enqueued without a row (e.g. by hand); keep the history complete
            await tx.execute(
                "insert into jobs (id, user_id, document_id, queue, stage, status, bull_job_id, started_at)"
                " values (%s, %s, %s, 'ingest-read', 'read', 'running', %s, now())",
                (uuid7(), user_id, doc_id, bull_job_id),
            )
    await deps.producers.publish(
        user_id, {"type": "document.progress", "documentId": doc_id, "stage": "read"}
    )
    return None


async def _work(deps: Deps, p: IngestRead, user_id: str, doc_id: str) -> Artefacts:
    """Step 3: everything slow, with no transaction open."""
    s = deps.settings
    prefix = document_prefix(user_id, doc_id)
    with tempfile.TemporaryDirectory(prefix="dv-read-", dir=s.TEMP_DIR) as tmp:
        work = Path(tmp)
        original = work / "original"
        size, digest = await deps.storage.download(p.blobKey, original)
        if size != p.sizeBytes or digest != p.sha256:
            raise ReadFailure(HASH_MISMATCH, "stored bytes differ from the declared size/hash")
        kind = require_kind(original, p.declaredFileType.value)
        written: list[str] = []
        keys: dict[str, Any] = {"rendition_key": None}
        pdf = original
        if kind == "docx":
            docx.check_zip(original)
            pdf = work / "rendition.pdf"
            await docx.convert_to_pdf(s.GOTENBERG_URL, original, pdf, s.GOTENBERG_TIMEOUT_S)
        opts = ExtractOptions(
            max_pages=s.MAX_PAGES,
            ocr_min_chars=s.OCR_MIN_CHARS,
            tesseract_cmd=s.TESSERACT_CMD,
            ocr_langs=s.OCR_LANGS,
            ocr_dpi=s.OCR_DPI,
            ocr_timeout_s=s.OCR_PAGE_TIMEOUT_S,
        )
        result = await asyncio.to_thread(run_isolated, pdf, work, opts, s.EXTRACT_TIMEOUT_S)
        lang, fts = language.detect("\n".join(page.text for page in result.pages))

        if kind == "docx":
            keys["rendition_key"] = prefix + "rendition.pdf"
            await deps.storage.put_file(keys["rendition_key"], pdf, "application/pdf")
            written.append(keys["rendition_key"])
        keys["layout_key"] = prefix + "layout.v1.json.gz"
        layout = await asyncio.to_thread(build_layout, result.pages)
        await deps.storage.put_bytes(keys["layout_key"], layout, "application/json", encoding="gzip")
        written.append(keys["layout_key"])
        thumbs: dict[str, str] = {}
        for size_key, path in result.thumbnails.items():
            thumbs[size_key] = prefix + f"thumb-{size_key}.webp"
            await deps.storage.put_file(thumbs[size_key], Path(path), "image/webp")
            written.append(thumbs[size_key])
        keys["thumb_keys"] = thumbs
        return Artefacts(result, lang, fts, keys, written)


async def _summary_backlog(deps: Deps, user_id: str) -> int:
    """This user's documents still waiting for a summary: the fairness priority for the next stages."""
    try:
        async with deps.db.user_tx(user_id) as tx:
            cur = await tx.execute(
                "select count(*) as n from documents where user_id = %s and summary_status = 'pending'"
                " and status <> 'deleting'",
                (user_id,),
            )
            row = await cur.fetchone()
            return int(row["n"]) if row else 1
    except Exception:  # priority is an optimisation; never fail a read over it
        return 1


async def _commit(deps: Deps, p: IngestRead, bull_job_id: str, a: Artefacts, started: float) -> bool:
    """Step 4: re-lock, re-check, replace pages + chunks, advance the stage — all in one transaction."""
    user_id, doc_id = str(p.userId.root), str(p.documentId.root)
    pages = a.result.pages
    chunks = build_chunks(pages, a.result.headings)
    async with deps.db.user_tx(user_id) as tx:
        cur = await tx.execute("select status, stage from documents where id = %s for update", (doc_id,))
        row = await cur.fetchone()
        if row is None or row["status"] != "processing" or row["stage"] != "read":
            return False
        await tx.execute("delete from chunks where document_id = %s", (doc_id,))
        await tx.execute("delete from document_pages where document_id = %s", (doc_id,))
        async with tx.cursor() as c:
            await c.executemany(
                "insert into document_pages (document_id, page_no, user_id, width_pt, height_pt,"
                " rotation, ocr, char_count, text) values (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                [
                    (
                        doc_id,
                        pg.number,
                        user_id,
                        pg.width,
                        pg.height,
                        pg.rotation,
                        pg.ocr,
                        len(pg.text),
                        pg.text.replace("\x00", ""),
                    )
                    for pg in pages
                ],
            )
            await c.executemany(
                "insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to,"
                " end_offset, heading_path, heading_text, text, token_count, fts_config)"
                " values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::regconfig)",
                [
                    (
                        uuid7(),
                        doc_id,
                        user_id,
                        ch.ordinal,
                        ch.page_from,
                        ch.start_offset,
                        ch.page_to,
                        ch.end_offset,
                        list(ch.heading_path),
                        " ".join(ch.heading_path),
                        ch.text.replace("\x00", ""),
                        ch.token_count,
                        a.fts_config,
                    )
                    for ch in chunks
                ],
            )
        ocr_pages = sum(pg.ocr for pg in pages)
        await tx.execute(
            "update documents set page_count = %s, language = %s, fts_config = %s::regconfig, ocr = %s,"
            " ocr_pages = %s, rendition_key = %s, layout_key = %s, thumb_keys = %s, stage = 'summarise',"
            " index_status = 'lexical' where id = %s",
            (
                len(pages),
                a.language,
                a.fts_config,
                ocr_pages > 0,
                ocr_pages,
                a.keys["rendition_key"],
                a.keys["layout_key"],
                Jsonb(a.keys["thumb_keys"]),
                doc_id,
            ),
        )
        await _finish_job(tx, doc_id, bull_job_id, "succeeded", None, started)
    return True


async def _fail(deps: Deps, user_id: str, doc_id: str, bull_job_id: str, code: str, started: float) -> None:
    async with deps.db.user_tx(user_id) as tx:
        await tx.execute(
            "update documents set status = 'failed', failure_stage = 'read', failure_code = %s"
            " where id = %s and status = 'processing'",
            (code, doc_id),
        )
        await _finish_job(tx, doc_id, bull_job_id, "failed", code, started)
    await deps.producers.publish(user_id, {"type": "sync"})


async def _finish_job(
    tx: Any, doc_id: str, bull_job_id: str, status: str, code: str | None, started: float
) -> None:
    await tx.execute(
        "update jobs set status = %s, error_code = %s, finished_at = now(), duration_ms = %s"
        " where document_id = %s and bull_job_id = %s",
        (status, code, int((time.monotonic() - started) * 1000), doc_id, bull_job_id),
    )


def describe(result: ExtractResult) -> str:
    """Debug helper: a compact summary of an extraction (used by scripts/read_local.py)."""
    return json.dumps(
        {
            "pages": len(result.pages),
            "ocr": [p.number for p in result.pages if p.ocr],
            "headings": [(h.page, h.level, h.title) for h in result.headings[:20]],
        },
        ensure_ascii=False,
    )
