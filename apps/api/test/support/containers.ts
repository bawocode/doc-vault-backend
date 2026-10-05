import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { migrateUp } from '../../src/db/migrate.js';
import { createS3Client } from '../../src/infra/infra.module.js';
import { loadEnv, type Env } from '../../src/config/env.js';

/** Same images as infra/docker-compose.yml so tests exercise what developers run. */
export const IMAGES = {
  postgres: 'pgvector/pgvector:pg16',
  redis: 'redis:7.4-alpine',
  seaweedfs: 'chrislusf/seaweedfs:4.48',
} as const;

const S3_CONFIG = fileURLToPath(new URL('../../../../infra/seaweedfs/s3.json', import.meta.url));
const PG_INIT_DIR = fileURLToPath(new URL('../../../../infra/postgres/init', import.meta.url));
export const TEST_BUCKET = 'docvault-test';

export interface TestInfra {
  postgres: StartedPostgreSqlContainer;
  redis: StartedRedisContainer;
  s3: StartedTestContainer;
  env: Env;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Create roles/extensions like infra/postgres/init and apply all migrations. */
  migrate?: boolean;
  /** Benchmarks: server settings (`-c name=value`) and /dev/shm size for parallel index builds. */
  postgres?: { settings?: Record<string, string>; shmBytes?: number };
}

/**
 * Runs the same bootstrap SQL docker-compose uses (roles, extensions) as superuser. psql
 * meta-commands like `\connect` are dropped: the container database is already `docvault`.
 */
export async function bootstrapRoles(superuserUri: string): Promise<void> {
  const client = new Client({ connectionString: superuserUri });
  await client.connect();
  try {
    for (const file of readdirSync(PG_INIT_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      const sql = readFileSync(`${PG_INIT_DIR}/${file}`, 'utf8')
        .split('\n')
        .filter((line) => !line.startsWith('\\'))
        .join('\n');
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
}

/** Connection URI for one of the local login roles defined in 02-roles.sql. */
export function roleUri(
  pg: StartedPostgreSqlContainer,
  role: 'docvault_owner' | 'docvault_api' | 'docvault_worker_login' | 'docvault_maint_login',
): string {
  const password = {
    docvault_owner: 'docvault_owner',
    docvault_api: 'docvault_api',
    docvault_worker_login: 'docvault_worker',
    docvault_maint_login: 'docvault_maint',
  }[role];
  return `postgres://${role}:${password}@${pg.getHost()}:${pg.getPort()}/docvault`;
}

export async function migrateDatabase(pg: StartedPostgreSqlContainer): Promise<void> {
  await bootstrapRoles(pg.getConnectionUri());
  const owner = new Pool({ connectionString: roleUri(pg, 'docvault_owner'), max: 1 });
  try {
    await migrateUp(owner);
  } finally {
    await owner.end();
  }
}

/**
 * The postgres image restarts the server once after initdb; a client that connects in that window
 * is cut off ("Connection terminated unexpectedly"), more often on a loaded machine. Wait until a few
 * consecutive connections succeed before the suite touches the database.
 */
export async function waitForStablePostgres(uri: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let streak = 0;
  while (streak < 3) {
    const client = new Client({ connectionString: uri });
    try {
      await client.connect();
      await client.query('select 1');
      streak++;
    } catch (e) {
      streak = 0;
      if (Date.now() > deadline) throw e;
    } finally {
      await client.end().catch(() => undefined);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

export async function startInfra(opts: StartOptions = {}): Promise<TestInfra> {
  const [postgres, redis, s3] = await Promise.all([
    (() => {
      let pg = new PostgreSqlContainer(IMAGES.postgres).withDatabase('docvault');
      const settings = Object.entries(opts.postgres?.settings ?? {});
      if (settings.length)
        pg = pg.withCommand(['postgres', ...settings.flatMap(([k, v]) => ['-c', `${k}=${v}`])]);
      if (opts.postgres?.shmBytes) pg = pg.withSharedMemorySize(opts.postgres.shmBytes);
      return pg.start();
    })(),
    new RedisContainer(IMAGES.redis)
      .withCommand(['redis-server', '--maxmemory-policy', 'noeviction'])
      .start(),
    new GenericContainer(IMAGES.seaweedfs)
      .withCommand(['server', '-dir=/data', '-s3', '-s3.port=8333', '-s3.config=/etc/seaweedfs/s3.json'])
      .withCopyFilesToContainer([{ source: S3_CONFIG, target: '/etc/seaweedfs/s3.json' }])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forHttp('/healthz', 8333).forStatusCode(200))
      .withStartupTimeout(120_000)
      .start(),
  ]);

  await waitForStablePostgres(postgres.getConnectionUri());
  if (opts.migrate) await migrateDatabase(postgres);

  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    // With migrations the app connects as the restricted RLS role, exactly as in production.
    DATABASE_URL_APP: opts.migrate ? roleUri(postgres, 'docvault_api') : postgres.getConnectionUri(),
    DATABASE_URL_OWNER: opts.migrate ? roleUri(postgres, 'docvault_owner') : undefined,
    DATABASE_URL_WORKER: opts.migrate ? roleUri(postgres, 'docvault_worker_login') : undefined,
    DATABASE_URL_MAINT: opts.migrate ? roleUri(postgres, 'docvault_maint_login') : undefined,
    OTP_PEPPER: 'test-pepper-0123456789abcdef0123456789',
    REDIS_URL: redis.getConnectionUrl(),
    S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
    S3_REGION: 'us-east-1',
    S3_BUCKET: TEST_BUCKET,
    S3_ACCESS_KEY_ID: 'docvault-local',
    S3_SECRET_ACCESS_KEY: 'docvault-local-secret',
    S3_FORCE_PATH_STYLE: 'true',
  });

  const client = createS3Client(env);
  await client.send(new CreateBucketCommand({ Bucket: TEST_BUCKET }));
  client.destroy();

  return {
    postgres,
    redis,
    s3,
    env,
    stop: async () => {
      await Promise.allSettled([postgres.stop(), redis.stop(), s3.stop()]);
    },
  };
}

/** Points process.env at the containers so modules that call loadEnv() see them. */
export function applyEnv(env: Env): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined)
      delete process.env[k]; // never write the string "undefined"
    else process.env[k] = typeof v === 'object' ? JSON.stringify(v) : String(v); // e.g. AI_EXTRA_BODY
  }
}
