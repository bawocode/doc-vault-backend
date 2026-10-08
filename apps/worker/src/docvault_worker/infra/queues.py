"""Producer side for the stages after read, plus user events (contracts: queue-payloads, events)."""

import json
from typing import Any

import structlog
from bullmq import Queue
from redis.asyncio import Redis

from ..contracts.generated import IngestEmbed, IngestSummarise

log = structlog.get_logger()

INGEST_SUMMARISE = "ingest-summarise"
INGEST_EMBED = "ingest-embed"
EMBEDDING_VERSION = 1

# Mirrors apps/api/src/jobs/queue.service.ts defaults (background-processing §1).
_RETENTION = {"removeOnComplete": {"age": 86_400, "count": 10_000}, "removeOnFail": {"age": 7 * 86_400}}
_STAGE_OPTS = {"attempts": 5, "backoff": {"type": "exponential", "delay": 15_000}, **_RETENTION}


def fair_priority(backlog: int) -> int:
    """Lower runs first; capped well inside BullMQ's limit (mirrors fairPriority in queue.service.ts)."""
    return min(max(1, backlog), 100_000)


def user_events_channel(user_id: str) -> str:
    return f"dv:user:{user_id}:events"  # must match apps/api/src/events/events.publisher.ts


class Producers:
    def __init__(self, redis_url: str, prefix: str) -> None:
        self.redis: Redis = Redis.from_url(redis_url)
        self.summarise = Queue(INGEST_SUMMARISE, {"connection": redis_url, "prefix": prefix})
        self.embed = Queue(INGEST_EMBED, {"connection": redis_url, "prefix": prefix})

    async def enqueue_next_stages(
        self, user_id: str, document_id: str, pipeline_version: int, backlog: int = 1
    ) -> None:
        """Deterministic ids: re-adding after a crash/redelivery is a no-op while the job exists.

        `backlog` (this user's documents still waiting for a summary) sets the BullMQ priority, so a
        bulk batch doesn't hold up other users' single uploads (matches fairPriority in queue.service.ts).
        """
        priority = {"priority": fair_priority(backlog)}
        summarise = IngestSummarise.model_validate(
            {
                "v": 1,
                "userId": user_id,
                "documentId": document_id,
                "pipelineVersion": pipeline_version,
                "reason": "ingest",
            }
        )
        embed = IngestEmbed.model_validate(
            {
                "v": 1,
                "userId": user_id,
                "documentId": document_id,
                "embeddingVersion": EMBEDDING_VERSION,
                "reason": "ingest",
            }
        )
        await self.summarise.add(
            "summarise",
            summarise.model_dump(mode="json", exclude_none=True),
            {"jobId": f"summarise.{document_id}.{pipeline_version}", **_STAGE_OPTS, **priority},
        )
        await self.embed.add(
            "embed",
            embed.model_dump(mode="json", exclude_none=True),
            {"jobId": f"embed.{document_id}.{EMBEDDING_VERSION}", **_STAGE_OPTS, **priority},
        )

    async def publish(self, user_id: str, event: dict[str, Any]) -> None:
        """Events are hints (/v1/sync is the truth), so a failed publish is logged, never raised."""
        try:
            await self.redis.publish(user_events_channel(user_id), json.dumps(event))
        except Exception as e:
            log.warning("event.publish_failed", error=type(e).__name__)

    async def close(self) -> None:
        await self.summarise.close()
        await self.embed.close()
        await self.redis.aclose()
