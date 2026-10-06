import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DbService } from '../../db/db.service.js';
import { documents } from '../../db/schema/index.js';
import { EventsPublisher } from '../../events/events.publisher.js';
import { QueueService } from '../queue.service.js';

/**
 * The ready rule (data-flows §5), applied atomically by whichever stage finishes last. Stages that
 * are switched off (SUMMARIES_ENABLED / EMBEDDINGS_ENABLED, both on by default since Stage 5) don't hold a document
 * back: text extraction alone makes it Ready and keyword-searchable.
 */
@Injectable()
export class ReadinessService {
  constructor(
    private readonly db: DbService,
    private readonly events: EventsPublisher,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async evaluate(userId: string, documentId: string): Promise<boolean> {
    const becameReady = await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
        .for('update');
      if (!d || d.status !== 'processing' || d.stage !== 'summarise') return false;
      const summaryOk =
        !this.env.SUMMARIES_ENABLED || d.summaryStatus === 'done' || d.summaryStatus === 'failed_retrying';
      const indexOk = this.env.EMBEDDINGS_ENABLED
        ? d.indexStatus === 'done' || d.indexStatus === 'lexical_degraded'
        : d.indexStatus === 'lexical' || d.indexStatus === 'done';
      if (!summaryOk || !indexOk) return false;
      await tx
        .update(documents)
        .set({ status: 'ready', stage: 'done', readyAt: new Date() })
        .where(eq(documents.id, documentId));
      return true;
    });
    if (becameReady) {
      await this.events.publish(userId, { type: 'sync' });
      // Best effort: a missed notification must never fail the pipeline stage that finished.
      await this.queues.notifyDocumentsReady(userId).catch(() => undefined);
    }
    return becameReady;
  }
}
