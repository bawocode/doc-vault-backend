from typing import Literal

from pydantic import Field, RedisDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class RuntimeSettings(BaseSettings):
    """Queue/runtime contract shared by every worker process. Validated at start-up."""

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


class Settings(RuntimeSettings):
    """The ingest-read worker: runtime plus the read stage's dependencies."""

    # Read stage (Stage 2). DATABASE_URL_WORKER logs in as a member of docvault_worker (RLS applies).
    DATABASE_URL_WORKER: str
    S3_ENDPOINT: str | None = None  # unset = AWS
    S3_REGION: str = "us-east-1"
    S3_BUCKET: str
    S3_ACCESS_KEY_ID: str | None = None
    S3_SECRET_ACCESS_KEY: str | None = None
    S3_FORCE_PATH_STYLE: bool = True
    GOTENBERG_URL: str = "http://localhost:53000"
    GOTENBERG_TIMEOUT_S: float = Field(default=120.0, gt=0)
    TESSERACT_CMD: str = "tesseract"  # local dev: scripts/tesseract-docker.sh
    OCR_LANGS: str = "eng"
    OCR_MIN_CHARS: int = Field(default=50, ge=0)  # ARCH p.3: pages with fewer chars are OCR'd
    OCR_DPI: int = Field(default=300, ge=72, le=600)
    OCR_PAGE_TIMEOUT_S: float = Field(default=30.0, gt=0)
    MAX_PAGES: int = Field(default=2000, ge=1)
    EXTRACT_TIMEOUT_S: float = Field(default=540.0, gt=0)  # under the 10 min job budget
    TEMP_DIR: str | None = None
