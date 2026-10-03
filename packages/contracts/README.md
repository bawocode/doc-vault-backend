# @docvault/contracts

Shared, machine-readable contracts between the mobile app, the API / Node workers, and the Python worker.

| File | Contract | Consumers |
|---|---|---|
| `schemas/queue-payloads.schema.json` | BullMQ job data, one `$defs` entry per queue | API (TypeScript types generated), Python worker (pydantic generated) |
| `schemas/events.schema.json` | `GET /v1/events` SSE events | API, mobile (Kotlin DTOs) |
| `schemas/ask-stream.schema.json` | Ask answer SSE events | API, mobile |
| `openapi.json` *(Stage 1, generated)* | REST API | Mobile DTO contract tests |
| `fixtures/examples.json` | Golden valid and invalid examples | All contract tests |

**Rules**
- Payloads carry IDs only, never document content.
- Bump `v` for breaking payload changes; consumers must accept the current and previous `v` during a deploy window.
- Generated code is committed and checked for drift in CI.

**Check:**
```bash
python scripts/validate_fixtures.py
```
It needs `jsonschema`. Stage 0 wires it into CI.
