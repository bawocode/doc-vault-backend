import { type INestApplication, ValidationPipe } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import type { Env } from '../config/env.js';
import { AppError, ErrorEnvelopeFilter } from './error-envelope.filter.js';

function flatten(errors: ValidationError[], parent = ''): { path: string; code: string }[] {
  return errors.flatMap((e) => {
    const path = parent ? `${parent}.${e.property}` : e.property;
    const own = Object.keys(e.constraints ?? {}).map((code) => ({ path, code }));
    return [...own, ...flatten(e.children ?? [], path)];
  });
}

/** Shared by main.ts and the integration tests so both run the exact same HTTP pipeline. */
export function configureApp(app: INestApplication, env: Env): void {
  app.useGlobalFilters(new ErrorEnvelopeFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      // Field paths and rule names only — never echo submitted values (they may be secrets/codes).
      exceptionFactory: (errors) =>
        new AppError(400, 'VALIDATION_FAILED', 'Some fields need attention.', { fields: flatten(errors) }),
    }),
  );
  const http = app.getHttpAdapter().getInstance() as {
    disable(k: string): void;
    set(k: string, v: unknown): void;
  };
  http.disable('x-powered-by');
  http.set('trust proxy', env.TRUST_PROXY);
}
