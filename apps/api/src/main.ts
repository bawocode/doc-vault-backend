import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { EnvValidationError, loadEnv } from './config/env.js';
import { ErrorEnvelopeFilter } from './common/error-envelope.filter.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv(); // fail fast before any module initialises

  switch (env.ROLE) {
    case 'api': {
      const app = await NestFactory.create(AppModule, { bufferLogs: true });
      app.useLogger(app.get(Logger));
      app.useGlobalFilters(new ErrorEnvelopeFilter());
      app.enableShutdownHooks();
      app.getHttpAdapter().getInstance().disable('x-powered-by');
      await app.listen(env.PORT);
      return;
    }
    case 'worker': {
      const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
      app.useLogger(app.get(Logger));
      app.enableShutdownHooks();
      return;
    }
    case 'migrate':
      // Implemented in Stage 1 (drizzle migrations with the owner role).
      throw new Error('ROLE=migrate is not implemented until Stage 1');
  }
}

bootstrap().catch((err: unknown) => {
  // Config errors list variable names only; anything else goes to stderr for the platform logs.
  process.stderr.write(`${err instanceof EnvValidationError ? err.message : String(err)}\n`);
  process.exit(1);
});
