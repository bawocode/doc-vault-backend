import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'X-Request-Id';
const ACCEPTABLE = /^[A-Za-z0-9._-]{8,64}$/;

/** Accepts a sane client-supplied request id (for tracing from the app) or generates one. */
export function resolveRequestId(incoming: string | undefined): string {
  return incoming && ACCEPTABLE.test(incoming) ? incoming : randomUUID();
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    // Already assigned by the HTTP logger when it is installed; otherwise resolve here.
    const existing = (req as Request & { id?: unknown }).id;
    const id = typeof existing === 'string' ? existing : resolveRequestId(req.header(REQUEST_ID_HEADER));
    (req as Request & { id: string }).id = id;
    res.setHeader(REQUEST_ID_HEADER, id);
    next();
  }
}
