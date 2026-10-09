import { Inject, Injectable, Logger } from '@nestjs/common';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../ai/ai.module.js';
import type { ChatModel } from '../ai/types.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { AnswerTurn } from './answer.prompt.js';
import { heuristicStandalone } from './query-heuristics.js';

export { heuristicStandalone, keyTerms } from './query-heuristics.js';

const SYSTEM = `Rewrite the user's last question as one standalone search query for their own documents.
Use the earlier conversation only to fill in what the last question leaves out (what "it" or "that" is).
Keep names, numbers and dates. Do not answer. Reply with the query only, on one line.`;

/**
 * Ask follow-ups (QUERY_REWRITE): the standalone query that retrieval searches with. The history still
 * goes to the answer model as before; this only changes what is looked up.
 */
@Injectable()
export class QueryRewriter {
  private readonly log = new Logger(QueryRewriter.name);

  constructor(
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async standalone(
    userId: string,
    question: string,
    history: AnswerTurn[],
  ): Promise<{ query: string; method: 'none' | 'heuristic' | 'model' }> {
    if (history.length === 0 || this.env.QUERY_REWRITE === 'off') return { query: question, method: 'none' };
    const fallback = heuristicStandalone(question, history);
    if (this.env.QUERY_REWRITE === 'heuristic') return { query: fallback, method: 'heuristic' };
    const t0 = Date.now();
    try {
      const turns = history.slice(-2).flatMap((t) => [
        { role: 'user' as const, content: t.question.slice(0, 300) },
        { role: 'assistant' as const, content: t.answer.slice(0, 400) },
      ]);
      const result = await this.model.complete(
        {
          task: 'rewrite',
          input: { question, history },
          system: SYSTEM,
          messages: [...turns, { role: 'user', content: `Last question: ${question}` }],
          maxOutputTokens: 48,
        },
        { purpose: 'rewrite', userId, timeoutMs: this.env.AI_REWRITE_TIMEOUT_MS },
      );
      const query = result.text
        .split('\n')[0]!
        .replace(/^["'\s]+|["'\s]+$/g, '')
        .slice(0, 200);
      const ok = query.length >= 3 && !/^(sorry|i can|i cannot|as an ai)/i.test(query);
      await this.usage.record(userId, {
        purpose: 'rewrite',
        provider: this.model.provider,
        model: result.model,
        outcome: ok ? 'ok' : 'invalid_output',
        usage: result.usage,
        latencyMs: result.latencyMs,
        costMicros: result.costMicros,
      });
      return ok ? { query, method: 'model' } : { query: fallback, method: 'heuristic' };
    } catch (e) {
      this.log.warn(
        `query rewrite fell back to the heuristic after ${Date.now() - t0} ms: ${(e as Error).message}`,
      );
      return { query: fallback, method: 'heuristic' };
    }
  }
}
