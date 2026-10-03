import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule } from './config/config.module.js';
import { loadEnv } from './config/env.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { HealthController } from './health/health.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { loggerParams } from './logging.js';

@Module({
  imports: [
    ConfigModule,
    InfraModule,
    LoggerModule.forRootAsync({ useFactory: () => loggerParams(loadEnv()) }),
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
