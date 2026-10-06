import { type INestApplication, ValidationPipe } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import type { Env } from '../config/env.js';
import { AppError, ErrorEnvelopeFilter } from './error-envelope.filter.js';
import { httpDuration, httpRequests, routeLabel } from '../metrics/metrics.js';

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
  // Security headers for a JSON API (OWASP API8): nothing here is ever framed, sniffed or cached by
  // intermediaries; HSTS takes effect once served over HTTPS. Routes that need other caching set it.
  (
    http as unknown as {
      use(fn: (req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => void): void;
    }
  ).use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Request metrics: latency and status by route template, labelled once the route is known.
  type Req = { method: string; baseUrl?: string; route?: { path?: unknown } };
  type Res = { statusCode: number; on(event: 'finish', fn: () => void): void };
  (http as unknown as { use(fn: (req: Req, res: Res, next: () => void) => void): void }).use(
    (req, res, next) => {
      const end = httpDuration.startTimer();
      res.on('finish', () => {
        const route = routeLabel(req);
        end({ method: req.method, route });
        httpRequests.inc({ method: req.method, route, status: `${Math.floor(res.statusCode / 100)}xx` });
      });
      next();
    },
  );
  http.set('trust proxy', env.TRUST_PROXY);
}
