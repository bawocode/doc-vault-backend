import { Controller, Get, Inject, Logger, OnModuleDestroy, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Redis } from 'ioredis';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { userEventsChannel } from './events.publisher.js';

const HEARTBEAT_MS = 15_000;

/**
 * GET /v1/events — per-user Server-Sent Events (schemas/events.schema.json). One Redis subscriber per
 * API instance fans messages out to that user's open streams. Events are hints; clients sync on
 * `sync`. The stream ends when the access token expires so a revoked session can't listen on.
 */
@ApiTags('sync')
@ApiBearerAuth()
@Controller('v1/events')
export class EventsController implements OnModuleDestroy {
  private readonly log = new Logger(EventsController.name);
  private readonly subscriber: Redis;
  private readonly listeners = new Map<string, Set<Response>>();

  constructor(@Inject(ENV) env: Env) {
    this.subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });
    this.subscriber.on('error', () => undefined);
    this.subscriber.on('message', (channel: string, message: string) => {
      for (const res of this.listeners.get(channel) ?? []) this.write(res, message);
    });
  }

  @Get()
  @ApiOkResponse({
    description: 'text/event-stream; events per packages/contracts/schemas/events.schema.json',
  })
  async stream(@CurrentUser() user: AuthUser, @Req() req: Request, @Res() res: Response): Promise<void> {
    const channel = userEventsChannel(user.id);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    if (this.subscriber.status === 'wait') await this.subscriber.connect().catch(() => undefined);
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await this.subscriber
        .subscribe(channel)
        .catch((e: Error) => this.log.warn(`subscribe failed: ${e.message}`));
    }
    set.add(res);

    this.write(res, JSON.stringify({ type: 'sync' })); // catch up on anything missed while disconnected
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    const msLeft = user.expiresAt * 1000 - Date.now();
    const expiry = setTimeout(() => res.end(), Math.max(msLeft, 0));

    const cleanup = () => {
      clearInterval(heartbeat);
      clearTimeout(expiry);
      set!.delete(res);
      if (set!.size === 0) {
        this.listeners.delete(channel);
        void this.subscriber.unsubscribe(channel).catch(() => undefined);
      }
    };
    req.on('close', cleanup);
  }

  private write(res: Response, message: string): void {
    try {
      const { type } = JSON.parse(message) as { type: string };
      res.write(`event: ${type}\ndata: ${message}\n\n`);
    } catch {
      /* malformed message: drop */
    }
  }

  onModuleDestroy(): void {
    for (const set of this.listeners.values()) for (const res of set) res.end();
    this.subscriber.disconnect();
  }
}
