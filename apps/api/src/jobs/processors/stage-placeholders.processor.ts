import { Inject, Injectable } from '@nestjs/common';
import type { IngestEmbed } from '@docvault/contracts';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { ReadinessService } from './readiness.service.js';

/**
 * `ingest-embed` consumer. The real work arrives in Stage 5 (embeddings); until it is enabled it
 * only re-evaluates readiness, so documents still reach Ready.
 */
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
