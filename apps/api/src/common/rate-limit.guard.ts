import { type CanActivate, type ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RateLimiter } from './rate-limiter.js';

export interface RouteLimit {
  /** Bucket name; shared by routes that should count together. */
  name: string;
  max: number;
  windowSeconds: number;
}

const ROUTE_LIMIT = 'docvault:routeLimit';

/**
 * Per-user limit on an authenticated route (SEC-5). Counts per signed-in user, so one account can't
 * flood search, uploads or the model, whatever its IP. Fails open when Redis is down (RateLimiter).
 */
export const RateLimit = (limit: RouteLimit) => SetMetadata(ROUTE_LIMIT, limit);

@Injectable()
export class UserRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const limit = this.reflector.getAllAndOverride<RouteLimit | undefined>(ROUTE_LIMIT, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!limit) return true;
    const user = ctx.switchToHttp().getRequest<Request & { user?: { id: string } }>().user;
    if (!user) return true; // public routes keep their own IP limits
    await this.limiter.enforce({
      key: `user:${user.id}:${limit.name}`,
      max: limit.max * this.env.RATE_LIMIT_MULTIPLIER,
      windowSeconds: limit.windowSeconds,
    });
    return true;
  }
}

/** Limits by route family (SEC-5). Generous for people, tight enough to stop scripted abuse. */
export const LIMITS = {
  search: { name: 'search', max: 300, windowSeconds: 60 }, // called per keystroke
  semantic: { name: 'semantic', max: 120, windowSeconds: 60 },
  uploadInitiate: { name: 'upload-initiate', max: 120, windowSeconds: 60 },
  ask: { name: 'ask', max: 20, windowSeconds: 60 },
  researchStart: { name: 'research-start', max: 5, windowSeconds: 60 },
  exportStart: { name: 'export-start', max: 10, windowSeconds: 3600 },
  shareCreate: { name: 'share-create', max: 60, windowSeconds: 3600 },
  pdf: { name: 'research-pdf', max: 20, windowSeconds: 60 },
  similar: { name: 'similar', max: 60, windowSeconds: 60 },
  devices: { name: 'devices', max: 60, windowSeconds: 60 },
  highlights: { name: 'highlights', max: 120, windowSeconds: 60 }, // colour and note edits
  draft: { name: 'draft', max: 10, windowSeconds: 60 }, // a model call per draft
  billing: { name: 'billing', max: 30, windowSeconds: 60 }, // purchase checks with the store
} satisfies Record<string, RouteLimit>;
