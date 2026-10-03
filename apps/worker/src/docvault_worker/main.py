"""Entry point: ``python -m docvault_worker.main`` (container CMD)."""

import asyncio
from typing import Any

from .config import Settings
from .infra.db import Database
from .infra.queues import Producers
from .infra.storage import Storage
from .logging import configure_logging
from .read import pipeline
from .runtime import run_until_signalled

INGEST_READ = "ingest-read"


async def run(settings: Settings) -> None:
    db = Database(settings.DATABASE_URL_WORKER, max_size=settings.WORKER_CONCURRENCY + 1)
    await db.open()
    deps = pipeline.Deps(
        settings, db, Storage(settings), Producers(str(settings.REDIS_URL), settings.QUEUE_PREFIX)
    )

    async def process_ingest_read(job: Any, _token: str) -> Any:
        return await pipeline.process(deps, job)

    try:
        await run_until_signalled(settings, INGEST_READ, process_ingest_read)
    finally:
        await deps.producers.close()
        await db.close()


def main() -> None:
    settings = Settings()  # type: ignore[call-arg]  # values come from the environment
    configure_logging(settings.LOG_LEVEL, settings.LOG_FORMAT)
    asyncio.run(run(settings))


if __name__ == "__main__":
    main()
