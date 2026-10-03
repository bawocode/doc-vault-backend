from typing import Literal

from pydantic import Field, RedisDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment contract. Validated at start-up; missing/invalid values stop the process."""

    model_config = SettingsConfigDict(env_file=None, extra="ignore", case_sensitive=True)

    REDIS_URL: RedisDsn
    QUEUE_PREFIX: str = "dv"  # must match apps/api/src/jobs/queues.ts
    WORKER_CONCURRENCY: int = Field(default=2, ge=1, le=64)
    # BullMQ lock: renewed every LOCK_DURATION_MS/2 while a job runs; a job whose lock expires
    # (worker died) is picked up by another worker's stalled-job check.
    LOCK_DURATION_MS: int = Field(default=60_000, ge=1_000)
    STALLED_INTERVAL_MS: int = Field(default=30_000, ge=1_000)
    MAX_STALLED_COUNT: int = Field(default=2, ge=0)
    LOG_LEVEL: Literal["debug", "info", "warning", "error"] = "info"
    LOG_FORMAT: Literal["json", "console"] = "json"
    HEARTBEAT_FILE: str = "/tmp/docvault-worker.heartbeat"  # noqa: S108 - container liveness file
    HEARTBEAT_INTERVAL_S: float = Field(default=10.0, gt=0)
