"""Shared worker lifecycle: BullMQ options, heartbeat file, graceful shutdown on SIGTERM/SIGINT."""

import asyncio
import signal
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import structlog
from bullmq import Worker

from .config import RuntimeSettings

log = structlog.get_logger()

Processor = Callable[[Any, str], Awaitable[Any]]


def worker_options(settings: RuntimeSettings, **overrides: Any) -> dict[str, Any]:
    opts: dict[str, Any] = {
        "connection": str(settings.REDIS_URL),
        "prefix": settings.QUEUE_PREFIX,
        "concurrency": settings.WORKER_CONCURRENCY,
        "lockDuration": settings.LOCK_DURATION_MS,
        "stalledInterval": settings.STALLED_INTERVAL_MS,
        "maxStalledCount": settings.MAX_STALLED_COUNT,
    }
    opts.update(overrides)
    return opts


async def _heartbeat(path: Path, interval: float, stop: asyncio.Event) -> None:
    while not stop.is_set():
        await asyncio.to_thread(path.write_text, str(int(time.time())))
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except TimeoutError:
            pass


async def run_until_signalled(settings: RuntimeSettings, queue: str, processor: Processor) -> None:
    """Runs one queue's Worker until SIGTERM/SIGINT, then closes gracefully.

    ``Worker.close()`` (non-forced) stops taking new jobs and waits for active ones to finish, so a
    deploy doesn't abandon work mid-way; anything still running when the container is killed is
    recovered by BullMQ's stalled-job check on another worker.
    """
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)

    worker = Worker(queue, processor, worker_options(settings))
    heartbeat = asyncio.create_task(
        _heartbeat(Path(settings.HEARTBEAT_FILE), settings.HEARTBEAT_INTERVAL_S, stop)
    )
    log.info("worker.started", queue=queue, concurrency=settings.WORKER_CONCURRENCY)

    await stop.wait()
    log.info("worker.stopping", queue=queue)
    await worker.close()
    await heartbeat
    await asyncio.to_thread(Path(settings.HEARTBEAT_FILE).unlink, missing_ok=True)
    log.info("worker.stopped", queue=queue)
