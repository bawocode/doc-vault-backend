"""Contract test: the generated pydantic models agree with the shared golden fixtures."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from docvault_worker.contracts import generated

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures" / "examples.json"
cases = [c for c in json.loads(FIXTURES.read_text())["cases"] if c["schema"] == "queue-payloads.schema.json"]


@pytest.mark.parametrize("case", cases, ids=lambda c: c["def"])
def test_valid_payloads_parse(case: dict) -> None:
    model = getattr(generated, case["def"])
    for item in case["valid"]:
        model.model_validate(item)


@pytest.mark.parametrize("case", cases, ids=lambda c: c["def"])
def test_invalid_payloads_rejected(case: dict) -> None:
    model = getattr(generated, case["def"])
    for item in case["invalid"]:
        item = {k: v for k, v in item.items() if k != "_why"}
        with pytest.raises(ValidationError):
            model.model_validate(item)
