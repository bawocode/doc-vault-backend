import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { AiError } from '../ai/types.js';
import { EventsPublisher } from '../events/events.publisher.js';
import type { JobAttempt } from '../jobs/worker.runner.js';
import { IntelligenceService } from './intelligence.service.js';

export interface IngestExtractPayload {
  v: 1;
  userId: string;
  documentId: string;
  extractorVersion: number;
  reason?: 'ingest' | 'retry' | 'backfill' | 'reextract';
}

/**
 * `ingest-extract` consumer. Transient AI errors use the job's retries; when they run out (or the
 * output stays invalid) the document is marked `failed` and the reaper resumes it later. Extraction
 * never holds a document back: it's already Ready and searchable.
 */
@Injectable()
export class IntelligenceProcessor {
  private readonly log = new Logger(IntelligenceProcessor.name);

  constructor(
    private readonly intel: IntelligenceService,
    private readonly events: EventsPublisher,
  ) {}

  async process(
    data: IngestExtractPayload,
    job: JobAttempt = { attempt: 1, maxAttempts: 1 },
  ): Promise<{ outcome: string }> {
    try {
      const outcome = await this.intel.extract(data.userId, data.documentId);
      if (outcome === 'done') await this.events.publish(data.userId, { type: 'sync' });
      return { outcome };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
      if (err.transient && job.attempt < job.maxAttempts) throw e;
      this.log.warn(`extraction failed for a document (${err.kind}); the reaper will try again later`);
      await this.intel.markFailed(data.userId, data.documentId, `EXTRACT_${err.kind.toUpperCase()}`);
      throw new UnrecoverableError(`EXTRACT_${err.kind.toUpperCase()}`);
    }
  }
}
