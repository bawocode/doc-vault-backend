import { Injectable, Logger } from '@nestjs/common';
import type { IngestEmbed } from '@docvault/contracts';
import { UnrecoverableError } from 'bullmq';
import { AiError } from '../ai/types.js';
import { EventsPublisher } from '../events/events.publisher.js';
import { ReadinessService } from '../jobs/processors/readiness.service.js';
import { QUEUES } from '../jobs/queues.js';
import { QueueService } from '../jobs/queue.service.js';
import type { JobAttempt } from '../jobs/worker.runner.js';
import { EmbedService } from './embed.service.js';

const RETRY_DELAY_MS = 30 * 60_000;
const MAX_BACKGROUND_RETRIES = 6;

/**
 * `ingest-embed` consumer (background-processing §1). Transient errors use the job's retries; after the
 * last one the document is Ready with `lexical_degraded` (keyword search only) and a background
 * re-embed is scheduled in 30 min (up to 6).
 */
@Injectable()
export class EmbedProcessor {
  private readonly log = new Logger(EmbedProcessor.name);

  constructor(
    private readonly embeds: EmbedService,
    private readonly readiness: ReadinessService,
    private readonly events: EventsPublisher,
    private readonly queues: QueueService,
  ) {}

  async process(
    data: IngestEmbed,
    job: JobAttempt = { attempt: 1, maxAttempts: 1 },
  ): Promise<{ outcome: string; ready: boolean }> {
    try {
      const outcome = await this.embeds.embedDocument(data.userId, data.documentId);
      const ready = await this.readiness.evaluate(data.userId, data.documentId);
      if (outcome === 'done' && !ready) await this.events.publish(data.userId, { type: 'sync' });
      return { outcome, ready };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
      if (err.transient && job.attempt < job.maxAttempts) throw e;
      this.log.warn(`embedding failed for a document (${err.kind}); keyword search only for now`);
      if (await this.embeds.markDegraded(data.userId, data.documentId, err.kind.toUpperCase())) {
        await this.readiness.evaluate(data.userId, data.documentId);
        await this.events.publish(data.userId, { type: 'sync' });
        const failures = await this.embeds.failureCount(data.userId, data.documentId);
        if (failures <= MAX_BACKGROUND_RETRIES) {
          await this.queues.queue(QUEUES.ingestEmbed).add(
            'embed',
            { ...data, reason: 'retry' },
            {
              jobId: `embed.${data.documentId}.${data.embeddingVersion}.r${failures}`,
              delay: RETRY_DELAY_MS,
              attempts: 5,
              backoff: { type: 'exponential', delay: 15_000 },
            },
          );
        }
      }
      throw new UnrecoverableError(`EMBED_${err.kind.toUpperCase()}`);
    }
  }
}
