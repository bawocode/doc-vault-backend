"""S3 access (boto3 runs in a thread; the worker's object traffic is a few large transfers per job)."""

import asyncio
import hashlib
from pathlib import Path
from typing import TYPE_CHECKING, Any

import boto3
from botocore.config import Config

from ..config import Settings

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client


def document_prefix(user_id: str, document_id: str) -> str:
    return f"u/{user_id}/d/{document_id}/"  # must match apps/api/src/storage/keys.ts


class Storage:
    def __init__(self, s: Settings) -> None:
        self.bucket = s.S3_BUCKET
        self.client: S3Client = boto3.client(
            "s3",
            endpoint_url=s.S3_ENDPOINT,
            region_name=s.S3_REGION,
            aws_access_key_id=s.S3_ACCESS_KEY_ID,
            aws_secret_access_key=s.S3_SECRET_ACCESS_KEY,
            config=Config(
                s3={"addressing_style": "path" if s.S3_FORCE_PATH_STYLE else "auto"},
                request_checksum_calculation="when_required",  # SeaweedFS rejects CRC32 trailers
                response_checksum_validation="when_required",
                retries={"max_attempts": 3, "mode": "standard"},
            ),
        )

    async def download(self, key: str, dest: Path) -> tuple[int, str]:
        """Streams an object to `dest`; returns (size, sha256 hex) computed while writing."""

        def run() -> tuple[int, str]:
            body = self.client.get_object(Bucket=self.bucket, Key=key)["Body"]
            digest, size = hashlib.sha256(), 0
            with dest.open("wb") as f:
                for chunk in body.iter_chunks(chunk_size=1024 * 1024):
                    digest.update(chunk)
                    size += len(chunk)
                    f.write(chunk)
            return size, digest.hexdigest()

        return await asyncio.to_thread(run)

    async def put_file(self, key: str, path: Path, content_type: str, encoding: str | None = None) -> None:
        extra: dict[str, Any] = {"ContentType": content_type}
        if encoding:
            extra["ContentEncoding"] = encoding
        await asyncio.to_thread(self.client.upload_file, str(path), self.bucket, key, ExtraArgs=extra)

    async def put_bytes(self, key: str, data: bytes, content_type: str, encoding: str | None = None) -> None:
        extra: dict[str, Any] = {"ContentType": content_type}
        if encoding:
            extra["ContentEncoding"] = encoding
        await asyncio.to_thread(self.client.put_object, Bucket=self.bucket, Key=key, Body=data, **extra)

    async def delete_keys(self, keys: list[str]) -> None:
        if keys:
            objects: Any = [{"Key": k} for k in keys]
            await asyncio.to_thread(
                self.client.delete_objects, Bucket=self.bucket, Delete={"Objects": objects, "Quiet": True}
            )
