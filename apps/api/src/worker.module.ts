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
import { AiModule } from './ai/ai.module.js';
import { EmbedProcessor } from './embed/embed.processor.js';
import { EmbedService } from './embed/embed.service.js';
import { SummariseProcessor } from './summarise/summarise.processor.js';
import { IntelligenceProcessor } from './intelligence/intelligence.processor.js';
import { IntelligenceService } from './intelligence/intelligence.service.js';
import { SummariseService } from './summarise/summarise.service.js';
import { ExportProcessor } from './privacy/export.processor.js';
import { AccountPurgeProcessor } from './privacy/account-purge.processor.js';
import { mailerProvider } from './mail/mail.service.js';
import { NotifyProcessor } from './notify/notify.processor.js';
import { ResearchProcessor } from './research/research.processor.js';
import { LexicalIndex, PostgresLexicalIndex } from './search/lexical-index.js';
import { RetrievalService } from './search/retrieval.service.js';
import { VectorIndex } from './search/vector-index.js';
import { PushSenderFactory, pushSenderProvider } from './notify/push.js';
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
    AiModule,
    LoggerModule.forRootAsync({ useFactory: () => loggerParams(loadEnv()) }),
  ],
  providers: [
    PurgeProcessor,
    ReadinessService,
    SummariseProcessor,
    IntelligenceService,
    IntelligenceProcessor,
    SummariseService,
    EmbedProcessor,
    EmbedService,
    ReaperService,
    ExportProcessor,
    AccountPurgeProcessor,
    mailerProvider,
    NotifyProcessor,
    ResearchProcessor,
    RetrievalService,
    VectorIndex,
    { provide: LexicalIndex, useClass: PostgresLexicalIndex },
    PushSenderFactory,
    pushSenderProvider,
    WorkerRunner,
  ],
})
export class WorkerModule {}
