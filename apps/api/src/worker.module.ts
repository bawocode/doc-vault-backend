import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule } from './config/config.module.js';
import { loadEnv } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { InfraModule } from './infra/infra.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { PurgeProcessor } from './jobs/processors/purge.processor.js';
import { ReadinessService } from './jobs/processors/readiness.service.js';
import { ReaperService } from './jobs/processors/reaper.service.js';
import { EmbedProcessor, SummariseProcessor } from './jobs/processors/stage-placeholders.processor.js';
import { WorkerRunner } from './jobs/worker.runner.js';
import { loggerParams } from './logging.js';
import { StorageModule } from './storage/storage.module.js';

/** ROLE=worker: Node queue processors (purge, summarise, embed, maintenance). */
@Module({
  imports: [
    ConfigModule,
    InfraModule,
    DbModule,
    StorageModule,
    JobsModule,
    LoggerModule.forRootAsync({ useFactory: () => loggerParams(loadEnv()) }),
  ],
  providers: [
    PurgeProcessor,
    ReadinessService,
    SummariseProcessor,
    EmbedProcessor,
    ReaperService,
    WorkerRunner,
  ],
})
export class WorkerModule {}
