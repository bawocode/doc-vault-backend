# ADR-0012 · Local S3 emulator: SeaweedFS

**Status:** Accepted (2026-10-03, Stage 0) · Supersedes the "MinIO" mentions in Phase 2 docs (local/CI only)

## Context
The Phase 2 plan used MinIO for local and CI object storage. On 2026-10-03 the `minio/minio`
Docker Hub repository returned no tags (MinIO stopped publishing community images in late 2025).
Pinning an old unmaintained image would leave local dev and CI on an abandoned dependency.

## Decision
Use **SeaweedFS** (`chrislusf/seaweedfs`, Apache-2.0, actively published) in `infra/docker-compose.yml`
and in Testcontainers, with S3 credentials from `infra/seaweedfs/s3.json` and the bucket created
idempotently by the `storage-init` one-shot service. Production stays on AWS S3 (or another
S3-compatible store); application code only uses the AWS SDK S3 API, so the emulator is swappable.

## Consequences
- Multipart upload, ListParts and presigned URLs must work on SeaweedFS for the Stage 2 upload
  tests; the Stage 0 API smoke test exercises presign + multipart against it.
- Alternatives if SeaweedFS falls short: RustFS (Apache-2.0, MinIO-compatible) or LocalStack S3.
