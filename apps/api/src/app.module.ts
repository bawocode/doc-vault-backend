import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './auth/auth.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { ConfigModule } from './config/config.module.js';
import { loadEnv } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health/health.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { loggerParams } from './logging.js';
import { UsersModule } from './users/users.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { StorageModule } from './storage/storage.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { SearchModule } from './search/search.module.js';
import { AnswersModule } from './answers/answers.module.js';
import { PrivacyModule } from './privacy/privacy.module.js';
import { NotifyModule } from './notify/notify.module.js';
import { ResearchModule } from './research/research.module.js';
import { HighlightsModule } from './highlights/highlights.module.js';
import { IntelligenceModule } from './intelligence/intelligence.module.js';
import { RemindersModule } from './reminders/reminders.module.js';
import { BillingModule } from './billing/billing.module.js';
import { SyncModule } from './sync/sync.module.js';

@Module({
  imports: [
    ConfigModule,
    InfraModule,
    DbModule,
    LoggerModule.forRootAsync({ useFactory: () => loggerParams(loadEnv()) }),
    StorageModule,
    JobsModule,
    AuthModule,
    UsersModule,
    CategoriesModule,
    UploadsModule,
    DocumentsModule,
    SyncModule,
    SearchModule,
    AnswersModule,
    PrivacyModule,
    NotifyModule,
    ResearchModule,
    HighlightsModule,
    IntelligenceModule,
    RemindersModule,
    BillingModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
