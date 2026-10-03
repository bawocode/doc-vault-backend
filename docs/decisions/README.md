# Architecture Decision Records

Format: Context → Decision → Consequences → Alternatives considered.
Statuses: **Accepted**, **Proposed** (needs your approval or a spike result), **Superseded by ADR-x**.

| ADR | Title | Status |
|---|---|---|
| [0001](ADR-0001-kmp-compose-multiplatform.md) | Mobile: Kotlin Multiplatform + Compose Multiplatform UI | Accepted |
| [0002](ADR-0002-search-modes.md) | Two search modes: incremental list vs fused hybrid retrieval | Accepted |
| [0003](ADR-0003-highlight-geometry.md) | Server-computed page layout; shared overlay rendering for highlights and find | Accepted |
| [0004](ADR-0004-docx-pdf-rendition.md) | DOCX converted to a PDF rendition at ingest | Accepted |
| [0005](ADR-0005-queue-split.md) | Queue topology: Python for file processing, Node for AI and orchestration | Accepted (Stage 0 spike confirms the Python client) |
| [0006](ADR-0006-auth.md) | Passwordless in-house auth: email code → passkeys, Apple, Google | Accepted |
| [0007](ADR-0007-data-access-drizzle.md) | Drizzle ORM, SQL migrations, RLS via transaction-scoped settings | Accepted |
| [0008](ADR-0008-sync-protocol.md) | Delta sync with transaction-ID cursors and tombstones | Accepted |
| [0009](ADR-0009-ai-providers.md) | AI provider abstraction, model choices, cost guard | Accepted |
| [0010](ADR-0010-pdf-library.md) | PDF extraction library: pypdfium2 (licence) | Accepted |
| [0011](ADR-0011-mobile-sqlite-fts5.md) | Mobile SQLite driver with FTS5: bundled SQLite on Android | Accepted (spike result) |
| [0012](ADR-0012-local-s3-seaweedfs.md) | Local S3 emulator: SeaweedFS (MinIO images discontinued) | Accepted |
