# DocVault — Build Status

Last updated: 2026-10-03

Statuses: Not started · In progress · Blocked · Implemented, awaiting verification · Verified · Complete

| Phase / Stage | Status | Notes |
|---|---|---|
| Phase 1 — Discovery | **Complete** | Reviewed; ★ decisions made 2026-10-03 |
| Phase 2 — Planning | **Implemented, awaiting your approval** | Deliverables below |
| Stage 0 — Foundation and spikes | Not started | Prerequisites met (Docker running, Xcode selected). Waiting on plan approval. |
| Stages 1–12 | Not started | See `implementation-plan.md` |

## Phase 2 record

**Completed**
- System architecture.
- 12 data flows.
- Database design with an executable draft schema.
- API contract.
- JSON Schemas for queue payloads, the events stream and the Ask stream, with fixtures.
- Background processing.
- Security architecture.
- Testing strategy.
- Deployment strategy.
- ADRs 0001–0011.
- Final implementation plan.

**Verification actually executed**

| Check | Command | Result |
|---|---|---|
| Draft schema applies and 11 behavioural assertions hold (RLS isolation, cross-user write rejection, composite-FK isolation, per-user dedupe, nesting depth, sync cursor and tombstones, column-list SET NULL, definer lookups under FORCE RLS, hybrid query, maintenance cross-user read, account-purge zero residue) | `docs/database/validate.sh` (pgvector/pgvector:pg16, pgvector 0.8.7) | **All 11 passed** |
| Contract schemas are valid JSON Schema 2020-12; all valid fixtures accepted; all 7 negative fixtures rejected | `python packages/contracts/scripts/validate_fixtures.py` (jsonschema, scratch venv) | **Passed** |

**Bug found and fixed while drafting:** with FORCE RLS, `SECURITY DEFINER` auth lookups owned by the schema owner would return nothing. They are now owned by a dedicated `docvault_auth` role that bypasses RLS. Assertion 8 covers it.

**Not verified (design only):** everything else in Phase 2 is a design document. No application code exists yet.

**Decisions still open** (none block Stage 0):
- **OQ-23 / ADR-0010:** PDF library licence. Recommendation: pypdfium2. Needed before Stage 2.
- **OQ-24 / ADR-0011:** Android FTS5. Resolved by the Stage 0 spike.
- OQ-9 (backup copy), OQ-5, OQ-15, OQ-16, OQ-19, OQ-20: needed at later stages, as listed in `open-questions.md`.

**Next actions**
1. You approve the plan (and ADR-0010 if convenient).
2. I start Stage 0 on branch `stage-0-foundation`.

## Phase 1 record

Completed 2026-10-03:
- Read the full architecture doc (13 pp) and the Product Design export (55 pp).
- Created the repository.

Deliverables:
- requirements.md
- user-journeys.md
- architecture-review.md
- risk-register.md
- open-questions.md
- acceptance-criteria.md

Limitations: no Figma file was available; prototypes P1–P6 were read but not clicked through; the landscape spec text is truncated in the export (OQ-17).
