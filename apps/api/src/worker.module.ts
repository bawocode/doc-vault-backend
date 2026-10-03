import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule } from './config/config.module.js';
import { loadEnv } from './config/env.js';
import { InfraModule } from './infra/infra.module.js';
import { loggerParams } from './logging.js';

/** ROLE=worker: Node queue processors are registered here from Stage 2 onwards. */
@Module({
  imports: [
    ConfigModule,
    InfraModule,
    LoggerModule.forRootAsync({ useFactory: () => loggerParams(loadEnv()) }),
  ],
})
export class WorkerModule {}
