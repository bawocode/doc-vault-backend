import { Inject, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS } from '../infra/infra.module.js';

/** Channel per user; every API instance relays it to that user's SSE connections (ADR-0008). */
export const userEventsChannel = (userId: string) => `dv:user:${userId}:events`;

export type UserEvent =
  | { type: 'sync' }
  | {
      type: 'document.progress';
      documentId: string;
      stage: 'upload' | 'read' | 'summarise';
      detail?: string;
      pagesDone?: number;
      pagesTotal?: number;
      etaSeconds?: number;
    }
  | {
      type: 'research.progress';
      researchId: string;
      status:
        | 'queued'
        | 'decomposing'
        | 'retrieving'
        | 'writing'
        | 'verifying'
        | 'complete'
        | 'failed'
        | 'cancelled';
      subQuestions?: string[];
      passagesFound?: number;
      documentsUsed?: { id: string; title: string }[];
      etaSeconds?: number;
    };

/** Fire-and-forget: events are hints, /v1/sync is the source of truth, so a lost event is harmless. */
@Injectable()
export class EventsPublisher {
  private readonly log = new Logger(EventsPublisher.name);
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async publish(userId: string, event: UserEvent): Promise<void> {
    try {
      await this.redis.publish(userEventsChannel(userId), JSON.stringify(event));
    } catch (e) {
      this.log.warn(`event publish failed: ${(e as Error).message}`);
    }
  }
}
