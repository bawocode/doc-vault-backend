import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Global, Inject, Logger, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { S3Client } from '@aws-sdk/client-s3';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
export const REDIS = Symbol('REDIS');
export const S3 = Symbol('S3');
/** Maintenance role pool (BYPASSRLS): reaper and other cross-user scans only — ADR-0007. */
export const MAINT_DB = Symbol('MAINT_DB');

export type Db = NodePgDatabase;

/** Each ROLE connects with its own database login role (ADR-0007). */
function databaseUrlFor(env: Env): string {
  if (env.ROLE === 'worker') return env.DATABASE_URL_WORKER ?? env.DATABASE_URL_APP;
  return env.DATABASE_URL_APP;
}

export function createS3Client(env: Env): S3Client {
  return new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    // SDK v3 defaults to adding CRC32 checksums. On presigned UploadPart/PUT URLs that checksum is
    // computed over an empty body at signing time, so every real upload fails with BadDigest.
    // Whole-file integrity is enforced by the worker's SHA-256 check instead (data-flows §1).
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // A partitioned S3 must fail fast, not hang requests (Stage 11 chaos test): 3 s to connect,
    // 6 s of socket inactivity (an error, not just a warning). Transfers keep the socket busy.
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 3_000,
      requestTimeout: 6_000,
      throwOnRequestTimeout: true,
    }),
    maxAttempts: 2,
    credentials:
      env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
        ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
        : undefined, // fall back to the platform credential chain (task role) in deployed envs
  });
}

const redisLogger = new Logger('Redis');
const pgLogger = new Logger('Postgres');

/**
 * An idle pooled client can error when the server ends its connection (failover, restart). Without a
 * listener `pg` emits an unhandled 'error' and the process dies; the pool replaces the client anyway.
 */
function guardPool(pool: Pool): Pool {
  pool.on('error', (err) => pgLogger.warn(`idle Postgres client error: ${err.message}`));
  return pool;
}

/**
 * General-purpose connection (health, pub/sub publish, rate limits, caches). It fails fast while
 * disconnected instead of queueing commands, so callers degrade rather than hang. BullMQ creates
 * its own connections with the blocking-friendly settings it requires.
 */
export function createRedis(env: Env): Redis {
  // commandTimeout: a partitioned Redis (connected, silent) fails a command in 2 s instead of hanging
  // the request (Stage 11 chaos test); callers fail open (rate limits) or answer 503 (sign-in codes).
  const redis = new Redis(env.REDIS_URL, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 2_000,
  });
  let lastLogged = 0;
  // Without a listener ioredis emits unhandled 'error' events on every reconnect attempt.
  redis.on('error', (err: Error) => {
    const now = Date.now();
    if (now - lastLogged > 10_000) {
      lastLogged = now;
      redisLogger.warn(`Redis connection error: ${err.message || err.name}`);
    }
  });
  return redis;
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ENV],
      useFactory: (env: Env) =>
        guardPool(
          new Pool({
            connectionString: databaseUrlFor(env),
            max: 10,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
            // Guards against runaway queries; long jobs set their own per-statement limits.
            statement_timeout: 15_000,
            application_name: `docvault-${env.ROLE}`,
          }),
        ),
    },
    { provide: DB, inject: [PG_POOL], useFactory: (pool: Pool): Db => drizzle(pool) },
    { provide: REDIS, inject: [ENV], useFactory: createRedis },
    { provide: S3, inject: [ENV], useFactory: createS3Client },
    {
      provide: MAINT_DB,
      inject: [ENV],
      useFactory: (env: Env): Db | null =>
        env.DATABASE_URL_MAINT
          ? drizzle(
              guardPool(
                new Pool({
                  connectionString: env.DATABASE_URL_MAINT,
                  max: 2,
                  application_name: `docvault-${env.ROLE}-maint`,
                }),
              ),
            )
          : null,
    },
  ],
  exports: [PG_POOL, DB, REDIS, S3, MAINT_DB],
})
export class InfraModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(S3) private readonly s3: S3Client,
  ) {}

  /**
   * Don't start serving before Redis is connected: the general connection fails fast instead of
   * queueing, so early requests would error. Bounded wait — if Redis stays down, boot continues and
   * /health/ready keeps reporting it, so the orchestrator holds traffic back.
   */
  async onModuleInit(): Promise<void> {
    if (this.redis.status === 'ready') return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.redis.off('ready', done);
        resolve();
      };
      const timer = setTimeout(() => {
        redisLogger.warn('Redis not ready after 10 s; starting anyway (readiness will report it)');
        done();
      }, 10_000);
      this.redis.once('ready', done);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    this.s3.destroy();
    // quit() waits for a reply that never comes when Redis is unreachable; disconnect() doesn't.
    const closeRedis =
      this.redis.status === 'ready' ? this.redis.quit() : Promise.resolve(this.redis.disconnect());
    await Promise.allSettled([this.pool.end(), closeRedis]);
  }
}
