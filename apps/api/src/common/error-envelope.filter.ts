import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { REQUEST_ID_HEADER } from './request-id.middleware.js';

/** Error envelope from docs/api-contract.md §1: { error: { code, message, details?, requestId } }. */
export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

/** Application errors carry a stable machine code alongside the HTTP status. */
export class AppError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message, status);
  }
}

const DEFAULT_CODES: Partial<Record<number, string>> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT_STATE',
  413: 'FILE_TOO_LARGE',
  429: 'RATE_LIMITED',
  503: 'DEPENDENCY_UNAVAILABLE',
};

@Catch()
export class ErrorEnvelopeFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorEnvelopeFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const requestId = res.getHeader(REQUEST_ID_HEADER)?.toString();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: ErrorBody['error'];

    if (exception instanceof AppError) {
      status = exception.getStatus();
      body = { code: exception.code, message: exception.message, details: exception.details };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      body = { code: DEFAULT_CODES[status] ?? `HTTP_${status}`, message: this.safeMessage(exception) };
    } else if (isDependencyFailure(exception)) {
      // Redis/S3/database unreachable or timing out: a temporary condition the client may retry.
      this.logger.warn({ err: exception, path: req.path }, 'Dependency unavailable');
      status = HttpStatus.SERVICE_UNAVAILABLE;
      body = {
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'This is unavailable right now. Try again in a moment.',
      };
    } else {
      // Unknown errors: log the detail server-side, return nothing internal to the client.
      this.logger.error({ err: exception, path: req.path }, 'Unhandled error');
      body = { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' };
    }

    res.status(status).json({ error: { ...body, requestId } } satisfies ErrorBody);
  }

  private safeMessage(e: HttpException): string {
    const r = e.getResponse();
    if (typeof r === 'string') return r;
    if (r && typeof r === 'object' && 'message' in r) {
      const m = (r as { message: unknown }).message;
      return Array.isArray(m) ? m.join('; ') : String(m);
    }
    return e.message;
  }
}

/**
 * Network-level failures of a dependency (S3 SDK timeouts/connection errors, ioredis timeouts and
 * closed connections, Postgres connection loss). Logic errors are never matched.
 */
export function isDependencyFailure(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const err = e as Error & { code?: string; $metadata?: { httpStatusCode?: number } };
  if (['TimeoutError', 'MaxRetriesPerRequestError'].includes(err.name)) return true;
  if (
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'ENOTFOUND',
      'EPIPE',
      '57P01',
      '08006',
      '08001',
    ].includes(err.code ?? '')
  )
    return true;
  if (err.$metadata && err.$metadata.httpStatusCode === undefined) return true; // SDK call never got a response
  return /Command timed out|Connection is closed|socket hang up|timeout exceeded when trying to connect/i.test(
    err.message,
  );
}
