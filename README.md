# DocVault

A private, searchable document library for Android and iOS.
- Upload PDFs and Word files.
- Each one becomes a card with a summary and key points.
- Find documents by keyword or meaning.
- Ask questions and get answers with citations that open the exact page and passage.

**Status:** Phase 2 (planning) complete and awaiting approval. No application code yet. See [docs/BUILD_STATUS.md](docs/BUILD_STATUS.md).

## Start here

| Doc | Purpose |
|---|---|
| [docs/implementation-plan.md](docs/implementation-plan.md) | Staged plan, MVP cut, exit evidence |
| [docs/system-architecture.md](docs/system-architecture.md) | Components, module structure, conventions |
| [docs/data-flows.md](docs/data-flows.md) | Upload, processing, search, Ask, deletion, sync |
| [docs/database-design.md](docs/database-design.md) | Schema, RLS, retention; validated draft in `docs/database/` |
| [docs/api-contract.md](docs/api-contract.md) | REST + SSE surface; schemas in `packages/contracts/` |
| [docs/background-processing.md](docs/background-processing.md) | Queues, retries, idempotency, reaper |
| [docs/security-architecture.md](docs/security-architecture.md) | Threats, controls, deletion and retention |
| [docs/testing-strategy.md](docs/testing-strategy.md) · [docs/deployment-strategy.md](docs/deployment-strategy.md) | Quality gates; hosting and cost drivers |
| [docs/decisions/](docs/decisions/README.md) | ADRs |
| [docs/requirements.md](docs/requirements.md) · [docs/acceptance-criteria.md](docs/acceptance-criteria.md) | What we build, and how it is verified |
| [docs/open-questions.md](docs/open-questions.md) · [docs/risk-register.md](docs/risk-register.md) | Decisions and risks |
| [docs/architecture-review.md](docs/architecture-review.md) · [docs/user-journeys.md](docs/user-journeys.md) | Phase 1 analysis |
| [docs/source/](docs/source/README.md) | The architecture document and product design (sources of truth) |

Check the draft schema (needs Docker):
```bash
docs/database/validate.sh
```

Planned stack: Kotlin Multiplatform (mobile) · NestJS (API) · Python worker · PostgreSQL 16 + pgvector · Redis/BullMQ · S3-compatible storage.

Setup instructions will be added in Stage 0, once there is something to run.
