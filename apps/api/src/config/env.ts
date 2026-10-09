import { z } from 'zod';

/**
 * Environment contract for every ROLE. Parsed once at boot; the process exits with a readable
 * list of problems instead of failing later on first use (fail fast).
 */
const url = z.string().url();

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /**
     * Which deployment this is. `test` is the shared test server (production build, real models) where
     * the debug app's simulated purchase must work, so only the fake purchase verifier is allowed there.
     */
    DEPLOY_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),
    ROLE: z.enum(['api', 'worker', 'migrate']).default('api'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL_APP: url,
    DATABASE_URL_WORKER: url.optional(),
    DATABASE_URL_MAINT: url.optional(),
    DATABASE_URL_OWNER: url.optional(),

    REDIS_URL: url,

    S3_ENDPOINT: url.optional(), // unset = AWS default endpoint
    // Host the *phone* reaches S3 on, used only to sign URLs (SigV4 signs the host). Local dev:
    // the API talks to localhost, the Android emulator needs 10.0.2.2. Unset = S3_ENDPOINT.
    S3_PUBLIC_ENDPOINT: url.optional(),
    // Base of public links (share links: <PUBLIC_BASE_URL>/s/<token>). The API's own public address.
    PUBLIC_BASE_URL: url.default('http://localhost:3000'),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(3),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    READINESS_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
    // Express "trust proxy" hops, so req.ip is the client behind the load balancer (rate limits, audit).
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),

    // --- auth (ADR-0006)
    /** HMAC key for one-time codes and IP hashes. Secret; rotate by redeploying (codes live 10 min). */
    OTP_PEPPER: z.string().min(32, 'must be at least 32 characters'),
    /** JSON array of private Ed25519 JWKs, each with a `kid`. Optional outside production (ephemeral key). */
    JWT_PRIVATE_KEYS: z.string().optional(),
    JWT_ACTIVE_KID: z.string().optional(),
    ACCESS_TOKEN_TTL_S: z.coerce.number().int().min(60).max(3600).default(900),
    // Prometheus endpoint on an internal port; unset = no metrics server. Never expose it publicly.
    // Scales every per-user route limit (SEC-5). 1 in production; raised only for single-account load tests.
    RATE_LIMIT_MULTIPLIER: z.coerce.number().min(1).max(10_000).default(1),
    METRICS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    METRICS_HOST: z.string().default('127.0.0.1'),
    REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(60),
    // A rotated refresh token presented again within this many seconds is a retried request whose
    // response was lost, not theft (0 = strict reuse detection).
    REFRESH_REUSE_GRACE_S: z.coerce.number().int().min(0).max(120).default(30),

    // --- documents (OQ-11): server safety ceilings, never shown as product limits
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(200 * 1024 * 1024),

    // --- AI (ADR-0009). Only the deterministic fake exists until a provider is chosen (Stage 4 note).
    AI_PROVIDER: z.enum(['fake', 'openai-compatible']).default('fake'),
    // openai-compatible: a self-hosted open model (llama.cpp / vLLM / TGI / Ollama) or a compatible API.
    AI_BASE_URL: url.optional(),
    AI_MODEL: z.string().min(1).optional(),
    AI_API_KEY: z.string().min(1).optional(),
    AI_EXTRA_BODY: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (!v) return undefined;
        try {
          return JSON.parse(v) as Record<string, unknown>;
        } catch {
          ctx.addIssue({ code: 'custom', message: 'must be a JSON object' });
          return z.NEVER;
        }
      }),
    AI_SUMMARY_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
    // --- Ask (Stage 6)
    // Whole answer stream. A self-hosted CPU model needs minutes; hosted models, well under one.
    AI_ANSWER_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
    /**
     * Summaries and embeddings running at once, across all worker processes (BullMQ global
     * concurrency). Match the model's parallel slots: a self-hosted model with one slot wants 1;
     * more only queues requests inside the model server until they time out (bulk uploads).
     */
    SUMMARISE_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
    /** Document Intelligence extraction (plan §2.2): one model call per document, after its summary. */
    INTELLIGENCE_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    EXTRACT_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(1),
    AI_EXTRACT_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    /** "Find anything" model query plan: interactive, so short; the rules' results stand if it times out. */
    AI_PLAN_TIMEOUT_MS: z.coerce.number().int().positive().default(25_000),
    /** Draft email (an action the user waits for; the local CPU model needs about a minute). */
    AI_DRAFT_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    EMBED_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    // Passages given to the model (data-flows §8–10: top 10, plus earlier cited ones up to 14).
    ASK_TOP_K: z.coerce.number().int().min(1).max(20).default(10),
    ASK_MAX_PASSAGES: z.coerce.number().int().min(1).max(30).default(14),
    /**
     * Ask follow-ups: how the question becomes a standalone search query when there is history.
     * heuristic = add the previous question's key terms to short/pronoun follow-ups; model = a short
     * model call (falls back to heuristic on timeout or odd output); off = search the raw question.
     */
    QUERY_REWRITE: z.enum(['off', 'heuristic', 'model']).default('heuristic'),
    AI_REWRITE_TIMEOUT_MS: z.coerce.number().int().positive().default(6_000),
    /** Ask: put extracted facts that answer the question (and their passages) in front. */
    ASK_USE_FACTS: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /**
     * Re-ranking after hybrid fusion (OQ-14: on only where the eval shows lift within the latency
     * budget). openai-compatible = a /v1/rerank endpoint (llama.cpp --reranking, vLLM, TEI).
     */
    RERANK_PROVIDER: z.enum(['off', 'fake', 'openai-compatible']).default('off'),
    RERANK_BASE_URL: url.optional(),
    RERANK_MODEL: z.string().optional(),
    RERANK_CANDIDATES: z.coerce.number().int().min(2).max(100).default(30),
    RERANK_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
    // Cost guard (ADR-0009): questions per user per UTC day; over it, 429 QUOTA_EXCEEDED.
    ASK_DAILY_LIMIT: z.coerce.number().int().min(1).default(200),
    // Research (RES-1): passages per sub-question, cap on the union, and reports per user per day.
    RESEARCH_TOP_K: z.coerce.number().int().min(1).max(20).default(10),
    RESEARCH_MAX_PASSAGES: z.coerce.number().int().min(1).max(60).default(40),
    RESEARCH_DAILY_LIMIT: z.coerce.number().int().min(1).default(20),
    // Similar documents (OQ-20): cosine distance between document vectors above which a document isn't shown.
    SIMILAR_MAX_DISTANCE: z.coerce.number().min(0).max(2).default(0.45),
    // Report PDFs (RES-6) and DOCX conversion share one Gotenberg.
    GOTENBERG_URL: url.default('http://localhost:53000'),
    // Drop answer sentences that cite nothing (data-flows §8–10 strict mode).
    ASK_STRICT: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // --- embeddings (ADR-0009, Stage 5). Changing model or provider means bumping EMBEDDING_VERSION
    // and re-indexing (reindex.cli), so vectors from different models are never compared.
    EMBED_PROVIDER: z.enum(['fake', 'openai-compatible']).default('fake'),
    EMBED_BASE_URL: url.optional(),
    // Optional second server (same model) for search queries, so they never wait behind document batches.
    EMBED_QUERY_BASE_URL: url.optional(),
    EMBED_MODEL: z.string().min(1).optional(),
    EMBED_API_KEY: z.string().min(1).optional(),
    // Env files and secret stores carry the newline as a literal "\n"; the model needs a real one.
    EMBED_QUERY_PREFIX: z
      .string()
      .optional()
      .transform((v) => v?.replaceAll(String.raw`\n`, '\n')),
    EMBEDDING_VERSION: z.coerce.number().int().min(1).max(32_000).default(1),
    EMBED_BATCH: z.coerce.number().int().min(1).max(256).default(32),
    EMBED_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    // Cosine distance above which a semantic match is too weak to show. 0.62 for Qwen3-Embedding-0.6B:
    // keeps every correct match in the eval (max 0.58), drops most unanswerable queries. Re-tune per model.
    SEMANTIC_MAX_DISTANCE: z.coerce.number().min(0).max(2).default(0.62),
    // Below this many embedded chunks a user's vectors are scanned exactly (perfect recall); above it the
    // HNSW index is used. Set from the multi-tenant benchmark (ADR-0002).
    SEMANTIC_EXACT_SCAN_MAX: z.coerce.number().int().min(0).default(50_000),
    // HNSW candidate list per query (pgvector default 40). Higher = better recall, slower.
    SEMANTIC_EF_SEARCH: z.coerce.number().int().min(10).max(1000).default(100),

    // --- pipeline feature flags (Stage 5 turns embeddings on; until then readiness doesn't wait for them)
    SUMMARIES_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    EMBEDDINGS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // --- native sign-in (Stage 9). Comma-separated OAuth client ids; empty = that provider is off.
    GOOGLE_CLIENT_IDS: z.string().optional(),
    GOOGLE_JWKS_URL: url.default('https://www.googleapis.com/oauth2/v3/certs'),
    APPLE_CLIENT_IDS: z.string().optional(),
    APPLE_JWKS_URL: url.default('https://appleid.apple.com/auth/keys'),

    // Passkeys: the relying-party domain (serves assetlinks.json / apple-app-site-association) and the
    // allowed origins (https://<domain>, android:apk-key-hash:<sha256 of the signing cert>). Empty = off.
    PASSKEY_RP_ID: z.string().optional(),
    PASSKEY_RP_NAME: z.string().default('DocVault'),
    PASSKEY_ORIGINS: z.string().optional(),

    // App identities for /.well-known association files (empty = not served).
    ANDROID_PACKAGE: z.string().optional(),
    ANDROID_CERT_SHA256: z.string().optional(), // comma-separated AA:BB:… fingerprints
    APPLE_APP_IDS: z.string().optional(), // comma-separated TEAMID.bundle.id

    // --- push (Stage 9). `log` records sends locally; `fcm` needs a service-account key file.
    PUSH_PROVIDER: z.enum(['log', 'fcm']).default('log'),
    FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
    // OQ-15: first Ready in a batch opens a window; one notification covers everything ready by its end.
    NOTIFY_BATCH_MS: z.coerce.number().int().min(0).max(600_000).default(60_000),

    // --- mail (OQ-5: SMTP covers Mailpit locally and SES/Postmark SMTP; `resend` is the HTTP adapter)
    MAIL_TRANSPORT: z.enum(['smtp', 'resend']).default('smtp'),
    SMTP_URL: url.default('smtp://localhost:51025'),
    /** Premium: who checks Play purchases (fake = development and tests only). */
    BILLING_VERIFIER: z.enum(['fake', 'google']).default('fake'),
    PLAY_PACKAGE_NAME: z.string().default('app.docvault'),
    /** Service-account key file with Play Console "View financial data / Manage orders" access. */
    PLAY_SERVICE_ACCOUNT_FILE: z.string().optional(),
    PREMIUM_PRODUCT_ID: z.string().default('premium_lifetime'),
    MAIL_FROM: z.string().default('DocVault <no-reply@docvault.local>'),
    RESEND_API_KEY: z.string().optional(),
    RESEND_BASE_URL: url.default('https://api.resend.com'),
  })
  .superRefine((env, ctx) => {
    if (env.PUSH_PROVIDER === 'fcm' && !env.FCM_SERVICE_ACCOUNT_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['FCM_SERVICE_ACCOUNT_FILE'],
        message: 'required when PUSH_PROVIDER=fcm',
      });
    }
    if (env.BILLING_VERIFIER === 'google' && !env.PLAY_SERVICE_ACCOUNT_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['PLAY_SERVICE_ACCOUNT_FILE'],
        message: 'required when BILLING_VERIFIER=google',
      });
    }
    if (env.NODE_ENV === 'production' && env.BILLING_VERIFIER === 'fake' && env.DEPLOY_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['BILLING_VERIFIER'],
        message: 'the fake purchase verifier must not be used in production',
      });
    }
    if (env.RERANK_PROVIDER === 'openai-compatible' && (!env.RERANK_BASE_URL || !env.RERANK_MODEL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['RERANK_BASE_URL'],
        message: 'RERANK_BASE_URL and RERANK_MODEL are required for openai-compatible',
      });
    }
    if (env.MAIL_TRANSPORT === 'resend' && !env.RESEND_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['RESEND_API_KEY'],
        message: 'required when MAIL_TRANSPORT=resend',
      });
    }
    if (env.EMBED_PROVIDER === 'openai-compatible' && (!env.EMBED_BASE_URL || !env.EMBED_MODEL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMBED_BASE_URL'],
        message: 'EMBED_BASE_URL and EMBED_MODEL are required for openai-compatible',
      });
    }
    if (env.NODE_ENV === 'production' && env.EMBEDDINGS_ENABLED && env.EMBED_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['EMBED_PROVIDER'],
        message: 'the fake embedder must not be used in production',
      });
    }
    if (env.AI_PROVIDER === 'openai-compatible' && (!env.AI_BASE_URL || !env.AI_MODEL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_BASE_URL'],
        message: 'AI_BASE_URL and AI_MODEL are required for openai-compatible',
      });
    }
    if (env.NODE_ENV === 'production' && env.SUMMARIES_ENABLED && env.AI_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message:
          'the fake model must not write summaries in production (set a real provider or SUMMARIES_ENABLED=false)',
      });
    }
    if (env.NODE_ENV === 'production' && (!env.JWT_PRIVATE_KEYS || !env.JWT_ACTIVE_KID)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_PRIVATE_KEYS'],
        message: 'required in production (with JWT_ACTIVE_KID)',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    // Report variable names and problems only — never values (they may be secrets).
    throw new EnvValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return parsed.data;
}
