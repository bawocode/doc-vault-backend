import { Inject, Injectable, Logger } from '@nestjs/common';
import type { IngestEmbed, IngestSummarise } from '@docvault/contracts';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { ReadinessService } from './readiness.service.js';

/**
 * ingest-summarise / ingest-embed consumers. Their real work arrives in Stage 4 (summaries) and
 * Stage 5 (embeddings); until a stage is enabled it does nothing except re-evaluate readiness, so
 * documents still reach Ready after the read stage.
 */
@Injectable()
export class SummariseProcessor {
  private readonly log = new Logger(SummariseProcessor.name);
  constructor(
    private readonly readiness: ReadinessService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async process(data: IngestSummarise): Promise<{ ready: boolean }> {
    if (this.env.SUMMARIES_ENABLED)
      throw new Error('SUMMARIES_ENABLED but the summarise stage is not implemented (Stage 4)');
    return { ready: await this.readiness.evaluate(data.userId, data.documentId) };
  }
}

@Injectable()
export class EmbedProcessor {
  constructor(
    private readonly readiness: ReadinessService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async process(data: IngestEmbed): Promise<{ ready: boolean }> {
    if (this.env.EMBEDDINGS_ENABLED)
      throw new Error('EMBEDDINGS_ENABLED but the embed stage is not implemented (Stage 5)');
    return { ready: await this.readiness.evaluate(data.userId, data.documentId) };
  }
}
