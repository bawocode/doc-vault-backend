import { aiCalls, aiCost, aiDuration } from '../metrics/metrics.js';
import { Injectable, Logger } from '@nestjs/common';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { aiUsage } from '../db/schema/index.js';
import type { AiPurpose, Usage } from './types.js';

/** Writes one metering row per AI call (ADR-0009). Metering must never break the caller. */
@Injectable()
export class AiUsageService {
  private readonly log = new Logger(AiUsageService.name);
  constructor(private readonly db: DbService) {}

  async record(
    userId: string,
    call: {
      purpose: AiPurpose;
      provider: string;
      model: string;
      outcome: 'ok' | 'invalid_output' | 'error';
      usage?: Usage;
      latencyMs: number;
      costMicros?: number;
    },
  ): Promise<void> {
    aiCalls.inc({ purpose: call.purpose, provider: call.provider, outcome: call.outcome });
    if (call.latencyMs) aiDuration.observe({ purpose: call.purpose }, call.latencyMs / 1000);
    if (call.costMicros) aiCost.inc({ purpose: call.purpose }, call.costMicros);
    try {
      await this.db.withUserTx(userId, (tx) =>
        tx.insert(aiUsage).values({
          id: newId(),
          userId,
          purpose: call.purpose,
          provider: call.provider,
          model: call.model,
          outcome: call.outcome,
          inputTokens: call.usage?.inputTokens ?? 0,
          outputTokens: call.usage?.outputTokens ?? 0,
          cacheReadTokens: call.usage?.cacheReadTokens ?? 0,
          latencyMs: Math.round(call.latencyMs),
          costMicros: call.costMicros ?? 0,
        }),
      );
    } catch (e) {
      this.log.warn(`ai usage not recorded: ${(e as Error).message}`);
    }
  }
}
