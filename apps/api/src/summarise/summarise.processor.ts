import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { EXTRACTOR_VERSION } from '../intelligence/catalog.js';
import type { IngestSummarise } from '@docvault/contracts';
import { UnrecoverableError } from 'bullmq';
import { AiError } from '../ai/types.js';
import { EventsPublisher } from '../events/events.publisher.js';
import { ReadinessService } from '../jobs/processors/readiness.service.js';
import { QUEUES } from '../jobs/queues.js';
import { QueueService } from '../jobs/queue.service.js';
import type { JobAttempt } from '../jobs/worker.runner.js';
import { SummariseService } from './summarise.service.js';

/** Background re-tries after the job's own attempts are used up (ADR-0009, background-processing §1). */
const RETRY_DELAY_MS = 30 * 60_000;
const MAX_BACKGROUND_RETRIES = 6;

/**
 * `ingest-summarise` consumer. Transient AI errors use the job's retries (5, exponential). When they run
 * out — or the output stays invalid — the document is marked `failed_retrying`, becomes Ready anyway
 * (keyword-searchable, PROC-4/CARD-6), and a delayed background re-try is scheduled (up to 6).
 */
@Injectable()
export class SummariseProcessor {
  private readonly log = new Logger(SummariseProcessor.name);

  /** Document Intelligence runs after the summary (one model slot); best effort, the reaper backs it up. */
  private async queueExtraction(data: IngestSummarise): Promise<void> {
    if (!this.env.INTELLIGENCE_ENABLED) return;
    await this.queues.enqueueExtract(data.userId, data.documentId, EXTRACTOR_VERSION).catch(() => undefined);
  }

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly summaries: SummariseService,
    private readonly readiness: ReadinessService,
    private readonly events: EventsPublisher,
    private readonly queues: QueueService,
  ) {}

  async process(
    data: IngestSummarise,
    job: JobAttempt = { attempt: 1, maxAttempts: 1 },
  ): Promise<{ outcome: string; ready: boolean }> {
    try {
      const outcome = await this.summaries.summarise(data.userId, data.documentId, data.pipelineVersion);
      const ready = await this.readiness.evaluate(data.userId, data.documentId);
      if (outcome === 'done' && !ready) await this.events.publish(data.userId, { type: 'sync' });
      if (outcome === 'done') await this.queueExtraction(data);
      return { outcome, ready };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
      const last = !err.transient || job.attempt >= job.maxAttempts;
      if (!last) throw e; // BullMQ retries with backoff
      this.log.warn(`summary failed for a document (${err.kind}); continuing without it`);
      const marked = await this.summaries.markFailedRetrying(
        data.userId,
        data.documentId,
        err.kind.toUpperCase(),
      );
      if (marked) {
        await this.readiness.evaluate(data.userId, data.documentId);
        await this.queueExtraction(data); // facts don't need the summary
        await this.events.publish(data.userId, { type: 'sync' });
        const failures = await this.summaries.failureCount(data.userId, data.documentId);
        if (failures <= MAX_BACKGROUND_RETRIES) {
          await this.queues.queue(QUEUES.ingestSummarise).add(
            'summarise',
            { ...data, reason: 'retry' },
            {
              jobId: `summarise.${data.documentId}.${data.pipelineVersion}.r${failures}`,
              delay: RETRY_DELAY_MS,
              attempts: 5,
              backoff: { type: 'exponential', delay: 15_000 },
            },
          );
        }
      }
      throw new UnrecoverableError(`SUMMARY_${err.kind.toUpperCase()}`);
    }
  }
}
