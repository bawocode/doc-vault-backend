"""Validate schemas against the 2020-12 meta-schema and every fixture against its schema.

Usage: python scripts/validate_fixtures.py   (needs `jsonschema`; Stage 0 moves this into CI)
"""
import copy
import json
import pathlib
import sys

from jsonschema import Draft202012Validator, FormatChecker

root = pathlib.Path(__file__).resolve().parent.parent
schemas = {p.name: json.loads(p.read_text()) for p in (root / "schemas").glob("*.json")}
for name, schema in schemas.items():
    Draft202012Validator.check_schema(schema)
    print(f"schema ok      {name}")

failures = 0
for case in json.loads((root / "fixtures" / "examples.json").read_text())["cases"]:
    schema = copy.deepcopy(schemas[case["schema"]])
    if "def" in case:
        schema = {**{k: v for k, v in schema.items() if k in ("$schema", "$defs")}, "$ref": f"#/$defs/{case['def']}"}
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    label = case["schema"] + (f"#{case['def']}" if "def" in case else "")
    for item in case.get("valid", []):
        errors = list(validator.iter_errors(item))
        if errors:
            failures += 1
            print(f"FAIL valid     {label}: {errors[0].message}")
    for item in case.get("invalid", []):
        item = {k: v for k, v in item.items() if k != "_why"}
        if validator.is_valid(item):
            failures += 1
            print(f"FAIL invalid   {label}: accepted {item}")
    print(f"fixtures ok    {label}" if not failures else "", end="\n" if not failures else "")

sys.exit(1 if failures else 0)
