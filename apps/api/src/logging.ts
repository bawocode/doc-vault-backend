import type { Params } from 'nestjs-pino';
import { REQUEST_ID_HEADER, resolveRequestId } from './common/request-id.middleware.js';
import type { Env } from './config/env.js';

/**
 * Structured JSON logs. Redaction is an allowlist-style safety net: headers that carry
 * credentials are removed outright (docs/security-architecture.md §9).
 */
export function loggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      // pino-http runs before Nest middleware, so the request id is assigned here (and echoed);
      // RequestIdMiddleware reuses it.
      genReqId: (req, res) => {
        const raw = req.headers['x-request-id'];
        const id = resolveRequestId(Array.isArray(raw) ? raw[0] : raw);
        res.setHeader(REQUEST_ID_HEADER, id);
        return id;
      },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        remove: true,
      },
      // Only method, route path and status — never query strings (search terms are user content).
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
      },
      autoLogging: { ignore: (req) => (req.url ?? '').startsWith('/health') },
      transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined,
    },
  };
}
