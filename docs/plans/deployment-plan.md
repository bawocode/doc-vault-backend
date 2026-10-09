# Plan: Stage 12, from here to production (2026-10-09)

Status: **a plan for your approval. Nothing is provisioned and nothing that costs money is created without your go-ahead (working agreement).** This plan updates `docs/deployment-strategy.md` (Phase 2) with what has been built since: Document Intelligence, ads and Premium, and the measured model numbers. It also decides how the AI models are hosted.

Targets: **10,000 monthly active users (MAU) at launch, growing to 1,000,000.** All prices are list prices checked on 2026-10-09 (sources at the end), mostly for us-east-1. **London (eu-west-2) runs about 10–15 % higher.** Check prices again before signing anything.

---

## 1. What runs in production

| Unit | What it does | Sizing signal |
|---|---|---|
| `api` (NestJS, `ROLE=api`) | REST, SSE events, auth, search, Ask streaming | requests and SSE connections; stateless |
| `node-worker` (`ROLE=worker`) | summaries, extraction, embeddings jobs, exports, purge, reaper | queue depth; waits on the model, not CPU |
| `py-worker` (Python) | reads PDFs and Word files, OCR (Tesseract), layout, chunks | `ingest-read` depth and CPU; no internet access |
| `gotenberg` | Word to PDF | CPU; internal only |
| **model servers** (new) | the LLM (summaries, extraction, Ask, Research, drafts, query plans) and the embedding model | tokens per second; GPU |
| Postgres 16 + pgvector | everything, including vectors and full-text search, with row-level security | storage, CPU, connections |
| Redis-compatible store | BullMQ queues, rate limits, SSE fan-out (needs `noeviction`) | memory, operations |
| Object storage | original files, renditions, thumbnails, exports | bytes and egress |
| Mobile apps | Android (Play) now; iOS when its parts are wired | — |

## 2. Workload model (the numbers everything else is sized from)

Assumptions to confirm with real usage after launch. Measured values are marked.

| Per active user per month | Value | Basis |
|---|---|---|
| Documents uploaded | 8 ongoing + 40 once when joining (≈15 % of users join in a month at steady growth) → **≈14 documents** on average | assumption |
| Ask questions | 15 | assumption |
| Model tokens per document (summary + extraction) | **≈10k in / 1k out** | measured budgets: summary ≤ 8k input, extraction ≤ 3.5k input plus prompt |
| Model tokens per question | ≈6k in / 0.5k out | measured (Ask evals) |
| Search latency at a 600k-chunk library | p95 < 130 ms (semantic), 78 ms (keyword) | measured, Stage 11 |

| Per month | 10k MAU | 1M MAU |
|---|---|---|
| Documents processed | 140k (≈4.7k/day, peak ≈600/hour) | 14M (≈470k/day) |
| Questions | 150k | 15M |
| Model input tokens | ≈2.3 billion | ≈230 billion |
| Model output tokens | ≈215 million | ≈21.5 billion |
| New stored files | ≈200 GB | ≈20 TB |
| Chunks added (≈10 per document) | 1.4M | 140M |

## 3. Model hosting: the main decision

The app already speaks to any **OpenAI-compatible** model server (`AI_PROVIDER=openai-compatible`, `EMBED_PROVIDER=openai-compatible`). Production can therefore run the same open models you use locally, on GPUs, **without code changes**. The provider interface also allows a hosted API.

### Options at 10k MAU (model cost per month)

| Option | Cost / month | Privacy | Ops | Notes |
|---|---|---|---|---|
| **A. Self-hosted open models on 2 × NVIDIA L4** (AWS `g6.xlarge`, vLLM, Qwen3-8B FP8 + Qwen3-Embedding-0.6B) | **≈$1,175** on-demand, **≈$760** with a 1-year Savings Plan | Documents never leave your cloud account | Medium: GPU servers, model updates | Two GPUs give headroom and survive one failing. Average load is ≈25 %; peak-hour load is ≈75 %. |
| A′. Same, on Hetzner GEX44 (RTX 4000 Ada 20 GB, Germany) | ≈€370 (2 servers) + €160 setup | Leaves AWS, stays in the EU (GDPR) | Higher: bare metal, outside the private network | The cheapest GPUs. Traffic crosses the public internet (TLS), and there's no autoscaling. |
| B. Hosted small model (e.g. Gemini 2.5 Flash-Lite, $0.10/$0.40 per M tokens) | ≈$320 | Full text goes to the provider (no training on paid tiers; check retention terms) | None | The cheapest at this size. Quality on our gold sets isn't measured. |
| C. Hosted Claude Haiku 4.5 ($1/$5 per M tokens; batch 50 % off) | ≈$2,300–3,400 | Provider with zero-data-retention terms, or Bedrock inside AWS | None | The best quality per call; too expensive for every document at ad-supported prices. |

### Recommendation

**A (self-hosted on L4 GPUs) as the base, with C as a budget-capped fallback only.**

- **Privacy is the product.** "Your files are stored encrypted, only you can see them" is easiest to keep, and to prove, if documents never leave your own cloud account. It also keeps the Premium/ads business free of per-document API bills that grow with every upload.
- **It scales cheapest.** At 1M MAU self-hosting costs **≈$10–15k/month** for models. A hosted small model would cost ≈$32k, and Haiku ≈$340k (§6).
- **The fallback keeps the app working.**
  - If the GPUs are down or saturated, Ask (the interactive path) falls over to Claude Haiku 4.5 through **Amazon Bedrock**, so data stays inside AWS and isn't used for training. It has a monthly spending cap.
  - Background work (summaries, extraction) simply waits in the queue; the reaper already resumes it.
  - This needs one small code task: a Bedrock adapter behind the existing provider interface (§8).
- **Quality check before committing.** Run the existing gold sets (extraction, Ask, summaries) on Qwen3-8B against Qwen3-4B on a staging GPU, which costs a few dollars. Pick the smallest model that meets the bar; a 4B model is about twice as fast.

How the GPU tier scales:

| MAU | GPUs (base) | Burst |
|---|---|---|
| 10k | 2 × L4 | Bedrock fallback |
| 50k | 4–6 × L4, or 1 × L40S | add Spot GPUs in work hours |
| 250k | GPU node group autoscaled on queue depth (KEDA) | |
| 1M | ≈25–35 L4-equivalents (≈5–6 H100) on reserved + Spot capacity | |

**Re-ranker (measured 2026-10-09, `docs/evals/retrieval-qwen3-embedding-0.6b.md`).** bge-reranker-v2-m3 on top of hybrid search:
- Passage@3 rose from 94 % to 97 % on normal questions, and from 93 % to 100 % on follow-ups.
- On a laptop CPU it costs 4–6 s per search, so it stays **off on CPU servers** (the free test server), and **on in production**, served next to the LLM on the GPUs (`RERANK_PROVIDER=openai-compatible`; vLLM or TEI serve `/v1/rerank`).
- Confirm the latency on the staging GPU in the bake-off (target < 150 ms for 30 passages).

**Follow-up rewriting:** `QUERY_REWRITE=heuristic`. It beat the small Qwen3-4B rewrite (93 % against 87 % Passage@3; the model sometimes invented context). Try `model` again only with a larger model, measured with the same eval.

Interactive work (Ask, query plans, drafts) gets priority over background extraction through vLLM priority scheduling. Background extraction already runs at a lower queue priority, and backfills at the lowest.

## 4. Cloud and region

**Recommendation: AWS, region eu-west-2 (London).**

- Everything needed is managed in one account and one private network: Postgres with pgvector (RDS), Redis-compatible queues (ElastiCache Valkey), S3 with KMS, L4 GPUs (`g6`), Bedrock for the fallback, SES, WAF.
- London serves the UK and EU (UK GDPR / GDPR) and is ≈90–120 ms from Lagos, which is fine for this app.
- A US region is added at ≈250k MAU if US users dominate (§6).
- Confirm `g6` (L4) capacity in eu-west-2 when the account is created. If it's short, eu-west-1 (Ireland) is the fallback.

The alternative is GCP (Cloud Run, Cloud SQL, Memorystore, Cloud Run GPUs that scale to zero at ≈$0.67/h per L4). It needs less ops at the start, but has weaker private-network control for the Python worker, and BullMQ needs always-on workers anyway. Lower-ops platforms (Render, Fly + Neon + R2) are cheaper to start but don't host GPUs well, and leave the 1M path unclear.

## 5. Production setup at 10k MAU (AWS, eu-west-2)

| Component | Choice | Size | ≈ $ / month |
|---|---|---|---|
| Containers | ECS on Fargate, ARM (Graviton) | api 2 × (1 vCPU, 2 GB); node-worker 2 × (1, 2); py-worker 2–6 × (2, 4) autoscaled on `ingest-read` depth; gotenberg 1 × (1, 2) | 260–400 |
| Model servers | ECS on EC2 GPU capacity (`g6.xlarge`, 1 × L4), vLLM container; model weights in S3, cached on local disk | 2 instances, one per availability zone, behind an internal load balancer | 1,175 (760 with Savings Plan) |
| Database | RDS PostgreSQL 16, Multi-AZ, `db.r7g.large`, gp3 200 GB, PITR 7 days + 30-day snapshots, KMS | — | ≈415 |
| Queues / cache | ElastiCache Valkey, `cache.t4g.medium` primary + replica, `noeviction` | — | ≈76 |
| Files | S3 (SSE-KMS, block public access, lifecycle; Intelligent-Tiering after 30 days) + egress to phones | ≈1–3 TB in year one | ≈60–120 |
| Edge | ALB + ACM certificate + WAF managed rules; Route 53 | — | ≈60 |
| Network | private subnets in 2 AZs; NAT gateway (allow-listed egress: email, FCM, Google Play API, Bedrock); S3 gateway endpoint; interface endpoints (ECR, Secrets Manager, logs) | — | ≈150 |
| Secrets | Secrets Manager (JWT keys, database roles, Play service account, Firebase key) | — | ≈10 |
| Observability | CloudWatch logs (30-day retention) + Amazon Managed Prometheus/Grafana or Grafana Cloud free tier; alerts to email/Slack; Crashlytics for the apps | — | ≈60–100 |
| Email / push | SES (or Resend, already supported) / FCM | — | ≈5 |
| **Total** | | | **≈$2,300 on-demand; ≈$1,850 with Savings Plans (≈$0.19–0.23 per MAU)** |

Staging is the same shape at minimum size: single-AZ `db.t4g.medium`, one task each, and one Spot L4 that runs only in working hours. That's **≈$250–350/month**.

Cheaper start, if you prefer:
- one GPU plus the Bedrock fallback (−$590);
- Fargate Spot for the workers (−60 % on them);
- a single-AZ database for the first months (−$175; not recommended once real users arrive).

## 6. The road to 1M MAU

| Stage | When | What changes |
|---|---|---|
| 10k → 50k | Monitor | Raise the worker and GPU counts; add read replicas for search if database CPU stays above 60 %; CloudFront in front of downloads (signed URLs). |
| 50k → 250k | Before 100k | **Partition `chunks` (and facts) by user hash**: 64–256 partitions, each with its own HNSW and GIN indexes. Every search is per-user, so queries touch one partition; the existing exact-scan path stays for small libraries. Move to Redis cluster mode: BullMQ queue prefixes need `{hash-tag}`s, a small code change. Autoscale GPUs on queue depth (KEDA, or ECS target tracking on a custom metric). Consider EKS if GPU scheduling outgrows ECS. |
| 250k → 1M | Before 500k | **Shard by user**: users live in one of N Postgres clusters (Aurora PostgreSQL, or self-managed Citus), and a small directory maps user to shard. Add a second region (e.g. us-east-1) and pin each account to a home region for data residency. Run the GPU fleet on reserved baseline plus Spot, routing small jobs to a small model and Ask to a larger one. S3 Intelligent-Tiering for old files. |

Rough monthly cost at 1M MAU:

| Item | ≈ $ / month |
|---|---|
| Models (self-hosted) | 10–15k |
| Database shards | 8–15k |
| Files (≈300 TB) | 4–7k |
| Egress/CDN | ≈5k |
| Compute and the rest | 5–8k |
| **Total** | **≈$35–50k (≈$0.04–0.05 per MAU)** |

Hosted models instead would add ≈$32k (small model) to ≈$340k (Haiku) a month.

## 7. Steps from start to production

Each step lists its owner. **You** marks the steps that need your accounts, money or a legal signature; I never handle passwords, keys or payment details.

### Phase 0: decisions and accounts (week 1)
1. Approve this plan: cloud, region, model hosting, budget cap (§10). **You**
2. **You:**
   - create the AWS account (an Organization with `prod`, `staging` and `shared` accounts) and enable IAM Identity Center with MFA;
   - set AWS Budgets with alerts at 50/80/100 %;
   - request GPU quota for `g6` in eu-west-2.
3. **You:** a domain (e.g. `docvault.app`). Then I set DNS on Route 53: `api.`, the passkey `assetlinks.json` / `apple-app-site-association`, and email DKIM/SPF/DMARC.
4. **You:** Google Play Console (done?), Apple Developer Program (for iOS), Firebase project, AdMob, a Play service account (`docs/monetization-setup.md`).
5. **You, with a lawyer:**
   - privacy policy and terms (UK GDPR, GDPR, Nigeria NDPA 2023), and the Play Data safety / App Store privacy labels;
   - data processing agreements: AWS, Google (Firebase/AdMob), and the email provider.

### Phase 1: infrastructure as code (weeks 1–2), me
6. `infra/terraform/`:
   - state in S3 with locking;
   - modules for network, ECR, RDS, ElastiCache, S3+KMS, ECS cluster (Fargate + GPU capacity provider), ALB/ACM/WAF, Secrets Manager, IAM (least-privilege task roles; the Python worker gets no internet route), CloudWatch/alarms;
   - one variables file per environment.
7. CI: GitHub Actions with OIDC to AWS (no stored keys):
   - multi-arch images (ARM for Fargate, x86 for GPU hosts) tagged with the git SHA;
   - Trivy image scan;
   - SBOM.
8. A model-server image: vLLM + Qwen3 weights pulled from S3, with health checks and the OpenAI-compatible endpoint; the embedding server (Qwen3-Embedding-0.6B) on the same GPUs.

### Phase 2: code tasks before production (weeks 2–3), me
9. Bedrock adapter (fallback chat model with spending cap and circuit breaker), routed by priority: interactive first.
10. Production configuration checks:
    - real JWT keys;
    - `BILLING_VERIFIER=google`;
    - S3 without path style;
    - the SES or Resend mail transport;
    - OTEL exporter;
    - the `S3_PUBLIC_ENDPOINT` removal.
11. Play real-time developer notifications (Pub/Sub → refunds remove Premium).
12. Rate limits and quotas per plan (uploads/day, Ask/day) to cap cost per user.
13. Release build: real API URL, AdMob ids, `google-services.json`, R8/minify on, Play App Signing.

### Phase 3: staging (week 3–4), me, with your approval to spend
14. `terraform apply` staging; run migrations (`ROLE=migrate`); smoke tests (fake AI, then real models).
15. **Model bake-off** on the staging GPU:
    - run the gold-set evals (extraction, Ask, summaries) for Qwen3-4B against Qwen3-8B;
    - measure tokens/second and time per document at the 10k peak (≈600 documents/hour);
    - choose the model.
16. Load test (k6) at 2× the 10k-MAU peak: search, sync, uploads, Ask. Confirm the p95 budgets and the autoscaling triggers.
17. Security:
    - Claude Security scan of both repositories (needs your go-ahead on time/token cost);
    - fix findings;
    - check WAF rules, TLS, headers, and that the Python worker has no egress.
18. Backup and restore drill: restore RDS to a point in time, verify, and time it against RTO 2 h / RPO 5 min.
19. Runbook (`docs/runbook.md`):
    - deploy, roll back, scale;
    - rotate keys;
    - restore;
    - incidents (model down → Bedrock fallback; queue backlog; database CPU);
    - on-call contacts.

### Phase 4: production (week 5)
20. `terraform apply` production (Multi-AZ). Migrations; deploy images promoted from staging (same SHA) behind a manual approval gate.
21. Dashboards and alerts:
    - API 5xx and p95;
    - queue depth and age;
    - GPU utilisation and tokens/s;
    - database CPU/IOPS/connections;
    - Redis memory;
    - spend per day;
    - Crashlytics crash-free rate.
22. Status page and a support email.

### Phase 5: app release (weeks 5–6)
23. Android:
    - Play internal testing → closed testing (licence testers verify Premium and ads) → production staged rollout (5 % → 20 % → 100 %), watching crash-free sessions and API errors at each step.
    - The "All files access" declaration and the ads declaration go in Play Console.
24. iOS (when ready): wire AdMob/StoreKit/Crashlytics in the Xcode project; build on a macOS CI runner or an Apple-silicon Mac (this Intel Mac can't run the iOS simulator); TestFlight → App Store review.

### Phase 6: after launch (ongoing)
25. Review real usage against §2 every month and adjust the sizing.
26. Savings Plans once usage is steady (after ≈1 month).
27. A quarterly restore drill.
28. Model upgrades through `EXTRACTOR_VERSION` (the reaper re-extracts at the lowest priority).

**Rough timeline: ≈6 weeks to production for Android, provided accounts and legal documents are ready by week 3.**

## 8. Code changes this plan needs

| Change | Why | Size |
|---|---|---|
| Bedrock chat adapter + routing by priority and spending cap | fallback when GPUs are down or full | small |
| Play real-time developer notifications | refunds remove Premium | small |
| Per-plan quotas | cap cost per user | small |
| BullMQ hash-tag prefixes | Redis cluster mode (≥100k) | small |
| `chunks`/facts partitioning by user hash | Postgres at ≥100k MAU | medium |
| User-to-shard directory | Postgres at ≥500k MAU | large |
| Terraform, CI deploy pipeline, model-server image | everything above | medium |

## 9. Risks

| Risk | Mitigation |
|---|---|
| L4 capacity in eu-west-2 | quota request in week 1; eu-west-1 as the fallback; Bedrock fallback |
| Model quality on GPUs differs from local | bake-off on staging before launch; gold sets in CI |
| Cost runaway (abuse, bulk uploads) | per-plan quotas, rate limits, Budgets alerts, Bedrock spending cap |
| GPU outage | two GPUs in two availability zones; queue keeps work; Ask falls back |
| Data protection obligations | DPAs; UK/EU region; deletion and export already built; privacy policy reviewed |
| Single operator | runbook, infrastructure as code, alerts; a managed-services-first design |

## 10. Decisions needed from you

1. **Cloud and region:** AWS eu-west-2 (recommended) or another.
2. **Model hosting:** self-hosted L4 GPUs with a Bedrock fallback (recommended); hosted small model only; or Hetzner GPUs.
3. **Budget:** staging ≈$300/month from week 3; production ≈$1.9–2.3k/month at 10k MAU. Approve a monthly cap for alerts.
4. **Launch scope:** Android first (recommended), or wait for iOS.
5. **Domain name**, and who signs the legal documents.

### Decisions (2026-10-09, yours)

- **Cloud:** AWS, eu-west-2 (London).
- **Models:** self-hosted Qwen3 on L4 GPUs in your account, with Claude Haiku 4.5 on Amazon Bedrock as a budget-capped fallback for interactive requests.
- **Launch:** **Android and iOS together.**
- **Budget:** staging up to ≈$350/month may be created once you've set up the AWS account. Production needs a separate go-ahead.

#### What launching iOS at the same time adds

| Work | Owner | Notes |
|---|---|---|
| Apple Developer Program ($99/year), App Store Connect app, APNs key uploaded to Firebase | **You** | |
| **Sign in with Apple** | me | App Store guideline 4.8: required when Google sign-in is offered. The backend part exists since Stage 9 but waits for the Apple account. |
| AdMob + UMP consent, and App Tracking Transparency prompt for personalised ads | me | iOS SDKs in the Xcode project |
| StoreKit 2 "Remove ads" + **server verification of App Store transactions** (App Store Server API; `purchases.platform` gains `app_store`) | me | an App Store in-app product with the same price tier |
| Crashlytics (iOS), with the same "Send crash reports" setting | me | |
| iOS device features (folder import, reminders, background uploads) that are no-ops today | me | scoped with you; some are Android-only by design |
| A macOS build runner (GitHub-hosted macOS runner or Codemagic) | me, **your approval for the cost** | this Intel Mac can't run the iOS simulator; CI builds, tests and uploads to TestFlight |
| VoiceOver accessibility pass on a real iPhone | **You** (or a tester) | |
| App Store privacy labels, review notes, screenshots | **You** + me | |

**Timeline with iOS: ≈8–9 weeks to production**, instead of ≈6. The extra weeks run in parallel with staging, and App Store review time is on top.

## Sources (prices checked 2026-10-09)

- AWS g6.xlarge (L4) on-demand: [doit.com](https://www.doit.com/compute/spot/us-east-1/g6.4xlarge)
- Cloud Run GPU (L4) pricing: [gmicloud.ai](https://www.gmicloud.ai/en/blog/cloud-run-gpu-pricing-explained), [Google Cloud docs](https://docs.cloud.google.com/run/docs/configuring/services/gpu)
- Hetzner GEX44: [Hetzner press release](https://www.hetzner.com/de/pressroom/new-gpu-server/), [lowendbox](https://lowendbox.com/blog/need-a-cheap-gpu-server-hetzner-brings-them-back-with-some-controversy/)
- Modal L4: [computeprices.com](https://computeprices.com/providers/modal/gpus/l4)
- vLLM 8B throughput reference (A10): [TrueFoundry vLLM benchmark](https://www.truefoundry.com/blog/vllm-benchmark)
- Gemini 2.5 Flash-Lite pricing: [morphllm.com](https://www.morphllm.com/gemini-api-pricing)
- Claude Haiku 4.5 pricing and batch discount: [claudelog.com](https://www.claudelog.com/claude-pricing/)
- RDS db.r7g.large: [bytebase.com](https://www.bytebase.com/dbcost/rds/instance/db.r7g.large.md)
- Fargate pricing: [cloudburn.io](https://cloudburn.io/blog/aws-fargate-pricing)
- ElastiCache Valkey t4g.medium: [upstash.com](https://upstash.com/blog/aws-elasticache-pricing-explained-2026-full-cost-breakdown)
