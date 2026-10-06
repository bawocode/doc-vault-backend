import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { EnvValidationError, loadEnv } from './config/env.js';
import { configureApp } from './common/configure-app.js';
import { WorkerModule } from './worker.module.js';
import { Pool } from 'pg';
import { migrateUp } from './db/migrate.js';
import { startMetricsServer } from './metrics/metrics.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv(); // fail fast before any module initialises

  switch (env.ROLE) {
    case 'api': {
      const app = await NestFactory.create(AppModule, { bufferLogs: true });
      app.useLogger(app.get(Logger));
      configureApp(app, env);
      app.enableShutdownHooks();
      startMetricsServer(env.METRICS_PORT, env.METRICS_HOST);
      await app.listen(env.PORT);
      return;
    }
    case 'worker': {
      const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
      app.useLogger(app.get(Logger));
      app.enableShutdownHooks();
      startMetricsServer(env.METRICS_PORT, env.METRICS_HOST);
      return;
    }
    case 'migrate': {
      // Deploy step: apply pending migrations with the schema-owner role, then exit.
      if (!env.DATABASE_URL_OWNER) throw new Error('DATABASE_URL_OWNER is required for ROLE=migrate');
      const pool = new Pool({
        connectionString: env.DATABASE_URL_OWNER,
        max: 1,
        application_name: 'docvault-migrate',
      });
      try {
        const r = await migrateUp(pool);
        process.stdout.write(
          r.applied.length ? `applied: ${r.applied.join(', ')}\n` : 'migrations up to date\n',
        );
      } finally {
        await pool.end();
      }
      return;
    }
  }
}

bootstrap().catch((err: unknown) => {
  // Config errors list variable names only; anything else goes to stderr for the platform logs.
  process.stderr.write(`${err instanceof EnvValidationError ? err.message : String(err)}\n`);
  process.exit(1);
});
