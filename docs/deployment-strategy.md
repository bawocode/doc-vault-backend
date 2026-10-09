# DocVault — Deployment Strategy

> **Superseded in part by `docs/plans/deployment-plan.md` (Stage 12, 2026-10-09):** model hosting, sizing for 10k → 1M users, costs and the step-by-step path to production.

Status: **Phase 2, for approval.** This is a recommendation, not a verified setup. **Nothing is provisioned, and nothing that costs money will be created without your explicit approval.** The hosting choice (OQ-19) is confirmed at Stage 12, though staging can come earlier if you want dogfooding after the MVP line.

## 1. Deployable units

| Unit | Image | Scales on | Notes |
|---|---|---|---|
| `api` | `apps/api` (Node 24, distroless) with `ROLE=api` | CPU and request rate; SSE connections are long-lived, so connection count is also a signal | Stateless; SSE fan-out via Redis pub/sub, so any instance can serve any user |
| `node-worker` | same image, `ROLE=worker` | Queue depth (summarise, embed, purge, export, research) | AI-rate-limited, not CPU-bound |
| `py-worker` | `apps/worker` (Python 3.12, Debian slim + PDFium + Tesseract) | `ingest-read` depth; CPU | Largest image; 2 vCPU / 4 GB per replica to start; no internet egress |
| `migrate` | API image, `ROLE=migrate` | One-off before each deploy | Owner database role |
| Mobile apps | Play Store, App Store | — | Released through TestFlight and Play internal testing first |

## 2. Recommended production hosting: AWS

The recommendation is AWS, chosen to fit ARCH's privacy and encryption requirements.

| Need | Service |
|---|---|
| Containers | ECS Fargate (3 services above), ALB with TLS (ACM), WAF basic rules |
| Postgres 16 + pgvector | RDS for PostgreSQL 16 (pgvector supported), Multi-AZ in production, PITR, encrypted with KMS |
| Redis | ElastiCache for Redis (not serverless: BullMQ needs persistent connections and `noeviction`) |
| Object storage | S3 with SSE-KMS, block public access, lifecycle rules, VPC endpoint |
| Secrets | Secrets Manager → ECS task secrets |
| Egress control | Private subnets; NAT with allow-listed destinations (AI providers, email, APNs/FCM) for the Node worker and API; **Python worker has no NAT route** (S3 via VPC endpoint) |
| Observability | OpenTelemetry Collector sidecar → CloudWatch / AMP or a vendor of your choice |
| Infrastructure as code | Terraform in `infra/terraform/` (modules per environment) |
| Email | SES (or Postmark) |

**Lower-ops alternative for beta:**
- Render or Fly for containers, Neon or Supabase Postgres (pgvector available), Cloudflare R2, and a managed Redis that supports BullMQ (not Upstash: per-command pricing doesn't suit BullMQ polling).
- Cheaper and faster to start.
- Weaker private networking and egress control for the Python worker. Per-tenant keys are harder later.

## 3. Environments

| Env | Data | AI | Scale |
|---|---|---|---|
| local | Synthetic fixtures | Fake (or your keys) | docker-compose |
| staging | Synthetic plus dogfood accounts (team members' consented documents) | Real, budget-capped | Minimal: 1× each service, single-AZ database |
| production | Real users | Real, ZDR | Multi-AZ database, ≥2 API, autoscaled workers |

## 4. Configuration (`.env.example`, created in Stage 0)

| Group | Variables (placeholders) |
|---|---|
| Core | `ROLE`, `NODE_ENV`, `PORT`, `PUBLIC_BASE_URL`, `LOG_LEVEL` |
| Database | `DATABASE_URL` (per role: `DATABASE_URL_APP`, `DATABASE_URL_WORKER`, `DATABASE_URL_MAINT`, `DATABASE_URL_OWNER`) |
| Redis | `REDIS_URL` |
| Storage | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` |
| Auth | `JWT_PRIVATE_KEYS` (JWK set), `JWT_ACTIVE_KID`, `OTP_PEPPER`, `REFRESH_TTL_DAYS` |
| AI | `AI_PROVIDER` (`fake` \| `anthropic`), `ANTHROPIC_API_KEY`, `MODEL_SUMMARISE`, `MODEL_ANSWER`, `EMBED_PROVIDER` (`fake` \| `openai`), `OPENAI_API_KEY`, `EMBED_MODEL`, `EMBED_DIMS=1024`, `EMBED_VERSION`, `RERANK_ENABLED=false`, `STRICT_MODE=true` |
| Limits | `MAX_UPLOAD_BYTES`, `MAX_PAGES`, `ASK_DAILY_LIMIT`, `RESEARCH_DAILY_LIMIT` |
| Email / push | `MAIL_TRANSPORT` (`smtp` for Mailpit \| `ses`), `MAIL_FROM`, `APNS_*`, `FCM_*` (Stage 9) |
| Observability | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` |

## 5. Release process

1. CI is green on main, then images are built and tagged with the git SHA, then pushed to a registry.
2. Deploy to staging:
   - run `migrate` (expand-only migrations);
   - roll the API and workers;
   - smoke e2e (fake AI) plus a live smoke test (1 upload, 1 ask).
3. Promote the same image to production with your approval (manual gate).
4. Rolling deploy with health-check gating; automatic rollback on failed readiness.
5. Mobile:
   - Fastlane lanes build signed artefacts;
   - upload to TestFlight and Play internal testing;
   - store submission is manual, after the release checklist.

**Migration rule:** application version N must run against schema N and N+1 (expand → deploy → contract).

## 6. Backups and recovery

| Item | Target |
|---|---|
| RDS backups | PITR 7 days plus daily snapshots retained 30 days (matches the OQ-9 default) |
| S3 | No versioning (delete is real). Durability relies on S3's 11 nines. Accepting this trade-off is part of OQ-9. |
| RPO / RTO | RPO 5 min (PITR); RTO 2 h for v1 |
| Restore drill | Before launch, then quarterly, documented in the operations runbook (Stage 12) |

## 7. Cost drivers (estimates to validate; no resources created)

| Driver | Scales with | Notes |
|---|---|---|
| **LLM: summaries** | Uploaded documents | Haiku-class (`claude-haiku-4-5`: $1 / $5 per M input / output tokens). About 9k in and 0.6k out ≈ **$0.012 per document**, once per unique file per user. |
| **LLM: Ask** | Questions | Sonnet-class (`claude-sonnet-5-5`: $2 / $10 per M). About 6k in and 0.5k out ≈ **$0.017 per question**, before prompt-cache savings. |
| **LLM: Research** | Research runs | About 40k in and 4k out ≈ **$0.12 per run** (rough; measured in Stage 10) |
| **Embeddings** | Chunk tokens | About 50k tokens per 100-page document. The per-token price must be confirmed from the provider's current price list; it is a small fraction of summary cost at published small-model rates. |
| Compute | Python worker CPU (OCR) + Gotenberg sidecar (DOCX → PDF, ADR-0013) | Scale to zero is not practical on Fargate; minimum 1 replica |
| Database | Chunks × vectors | halfvec(1024) ≈ 2 KB per chunk plus text and index. 5k documents ≈ 600k chunks ≈ 1.5–2.5 GB per heavy user including HNSW. |
| Storage and egress | Originals plus renditions plus thumbnails; downloads to devices | 30-day device cache reduces repeat egress |
| Fixed | NAT gateways, ALB, Multi-AZ RDS, ElastiCache | Dominates at small scale. Staging single-AZ to save. |

AI prices are from the current Claude API reference (cached 2026-09-25). Recheck before budgeting.
