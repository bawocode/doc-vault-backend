import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { Response } from 'express';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { Public } from '../auth/auth.guard.js';
import { PG_POOL, REDIS, S3 } from '../infra/infra.module.js';
import { runProbes } from './readiness.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(S3) private readonly s3: S3Client,
  ) {}

  /** Process is up. Never touches dependencies, so orchestrators don't restart on a DB blip. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Ready to serve: Postgres, Redis and object storage reachable. 503 names the failing component only. */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const result = await runProbes(
      {
        database: () => this.pool.query('select 1'),
        redis: () => this.redis.ping(),
        storage: () => this.s3.send(new HeadBucketCommand({ Bucket: this.env.S3_BUCKET })),
      },
      this.env.READINESS_TIMEOUT_MS,
    );
    res.status(result.ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: result.ready ? 'ready' : 'unavailable', checks: result.checks };
  }
}
