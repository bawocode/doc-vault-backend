"""Stage 0 spike (ADR-0005): Python BullMQ consumer driven by a Node producer.

Driven by apps/api/test/queue-interop.int-spec.ts, which starts this process, sends jobs to queue
``spike`` with a ``behaviour`` field, and observes the outcome from Node. Not production code.

Behaviours:
  ok             validate payload against the generated contract model, return a result
  fail-until-3   raise on attempts 1-2 (retry + exponential backoff), succeed on attempt 3
  unrecoverable  raise UnrecoverableError (must fail immediately, no retry)
  sleep          sleep `seconds` (lock renewal across long jobs, kill -9 / SIGTERM tests)
  reply          enqueue a job onto `spike-reply` for a Node worker to consume
"""

import asyncio
import os
from typing import Any

from bullmq import Queue, UnrecoverableError

from docvault_worker.config import RuntimeSettings
from docvault_worker.contracts.generated import Notify
from docvault_worker.logging import configure_logging
from docvault_worker.runtime import run_until_signalled

settings = RuntimeSettings()  # type: ignore[call-arg]
reply_queue: Queue | None = None


async def process(job: Any, _token: str) -> Any:
    behaviour = job.data.get("behaviour")
    attempt = job.attemptsMade + 1
    if behaviour == "ok":
        Notify.model_validate(job.data["payload"])  # contract check across languages
        return {"pid": os.getpid(), "attempt": attempt}
    if behaviour == "fail-until-3":
        if attempt < 3:
            raise RuntimeError(f"transient failure on attempt {attempt}")
        return {"attempt": attempt}
    if behaviour == "unrecoverable":
        raise UnrecoverableError("PDF_ENCRYPTED")
    if behaviour == "sleep":
        await asyncio.sleep(float(job.data["seconds"]))
        return {"pid": os.getpid(), "slept": job.data["seconds"]}
    if behaviour == "reply":
        global reply_queue
        reply_queue = reply_queue or Queue(
            "spike-reply", {"connection": str(settings.REDIS_URL), "prefix": settings.QUEUE_PREFIX}
        )
        await reply_queue.add("from-python", {"echo": job.data["echo"]}, {"jobId": f"reply:{job.id}"})
        return {"replied": True}
    raise UnrecoverableError(f"unknown behaviour {behaviour!r}")


if __name__ == "__main__":
    configure_logging("info", "json")
    asyncio.run(run_until_signalled(settings, "spike", process))
