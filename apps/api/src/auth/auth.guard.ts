import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../common/error-envelope.filter.js';
import { InvalidTokenError, TokenService } from './token.service.js';

export const IS_PUBLIC = 'docvault:isPublic';
/** Opt a route out of authentication. Everything else requires a valid access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export interface AuthUser {
  id: string;
  sessionId: string;
  authTime: number;
  /** Access-token expiry (epoch seconds): long-lived streams end here (GET /v1/events). */
  expiresAt: number;
}

type AuthedRequest = Request & { user?: AuthUser };

/** Global guard (deny by default). Verifies the Bearer access JWT and attaches `req.user`. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
    try {
      const claims = await this.tokens.verifyAccess(token);
      req.user = {
        id: claims.sub,
        sessionId: claims.sid,
        authTime: claims.authTime,
        expiresAt: claims.exp ?? 0,
      };
      return true;
    } catch (e) {
      const expired = e instanceof InvalidTokenError && e.expired;
      throw new AppError(
        401,
        expired ? 'TOKEN_EXPIRED' : 'UNAUTHENTICATED',
        expired ? 'Session expired.' : 'Please sign in.',
      );
    }
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
  return user;
});

export const requestMeta = (req: Request) => ({ ip: req.ip, userAgent: req.header('user-agent') });
