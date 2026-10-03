from types import SimpleNamespace

import pytest
from bullmq import UnrecoverableError

from docvault_worker.main import process_ingest_read

VALID = {
    "v": 1,
    "userId": "0192a3b4-0000-7000-8000-00000000000a",
    "documentId": "0192a3b4-0000-7000-8000-0000000000d1",
    "pipelineVersion": 1,
    "blobKey": "u/0192a3b4-0000-7000-8000-00000000000a/d/0192a3b4-0000-7000-8000-0000000000d1/original",
    "declaredFileType": "pdf",
    "sha256": "ab" * 32,
    "sizeBytes": 10,
}


async def test_malformed_payload_fails_permanently() -> None:
    with pytest.raises(UnrecoverableError, match="PAYLOAD_INVALID"):
        await process_ingest_read(
            SimpleNamespace(id="1", data={**VALID, "text": "content must not travel"}), "t"
        )


async def test_valid_payload_is_rejected_as_not_implemented_until_stage_2() -> None:
    # Honest stub: never reports success for work it didn't do.
    with pytest.raises(UnrecoverableError, match="NOT_IMPLEMENTED"):
        await process_ingest_read(SimpleNamespace(id="1", data=VALID), "t")
