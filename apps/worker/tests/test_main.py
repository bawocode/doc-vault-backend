from types import SimpleNamespace
from typing import Any

import pytest
from bullmq import UnrecoverableError

from docvault_worker.read import pipeline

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


async def test_malformed_payload_fails_permanently_before_touching_anything() -> None:
    deps: Any = SimpleNamespace()  # any attribute access would raise: nothing may be called
    job = SimpleNamespace(id="1", data={**VALID, "text": "content must not travel"}, attemptsMade=0, opts={})
    with pytest.raises(UnrecoverableError, match="PAYLOAD_INVALID"):
        await pipeline.process(deps, job)
