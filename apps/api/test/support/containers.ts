import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { fileURLToPath } from 'node:url';
import { createS3Client } from '../../src/infra/infra.module.js';
import { loadEnv, type Env } from '../../src/config/env.js';

/** Same images as infra/docker-compose.yml so tests exercise what developers run. */
export const IMAGES = {
  postgres: 'pgvector/pgvector:pg16',
  redis: 'redis:7.4-alpine',
  seaweedfs: 'chrislusf/seaweedfs:4.48',
} as const;

const S3_CONFIG = fileURLToPath(new URL('../../../../infra/seaweedfs/s3.json', import.meta.url));
export const TEST_BUCKET = 'docvault-test';

export interface TestInfra {
  postgres: StartedPostgreSqlContainer;
  redis: StartedRedisContainer;
  s3: StartedTestContainer;
  env: Env;
  stop(): Promise<void>;
}

export async function startInfra(): Promise<TestInfra> {
  const [postgres, redis, s3] = await Promise.all([
    new PostgreSqlContainer(IMAGES.postgres).withDatabase('docvault').start(),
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

  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    DATABASE_URL_APP: postgres.getConnectionUri(),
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
  for (const [k, v] of Object.entries(env)) process.env[k] = String(v);
}
