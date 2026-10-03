"""Entry point: ``python -m docvault_worker.main`` (container CMD)."""

import asyncio
from typing import Any

import structlog
from bullmq import UnrecoverableError
from pydantic import ValidationError

from .config import Settings
from .contracts.generated import IngestRead
from .logging import configure_logging
from .runtime import run_until_signalled

INGEST_READ = "ingest-read"
log = structlog.get_logger()


async def process_ingest_read(job: Any, _token: str) -> None:
    """Validates the payload contract. The read stage itself is implemented in Stage 2."""
    try:
        payload = IngestRead.model_validate(job.data)
    except ValidationError as e:
        # A malformed payload is a producer bug: fail permanently, never retry (background-processing §2).
        log.error("job.payload_invalid", job_id=job.id, errors=e.error_count())
        raise UnrecoverableError("PAYLOAD_INVALID") from e
    log.warning("job.not_implemented", job_id=job.id, document_id=str(payload.documentId.root))
    raise UnrecoverableError("NOT_IMPLEMENTED")


def main() -> None:
    settings = Settings()  # type: ignore[call-arg]  # values come from the environment
    configure_logging(settings.LOG_LEVEL, settings.LOG_FORMAT)
    asyncio.run(run_until_signalled(settings, INGEST_READ, process_ingest_read))


if __name__ == "__main__":
    main()
