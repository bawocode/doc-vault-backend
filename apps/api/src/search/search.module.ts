import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { FakeReranker, OpenAICompatibleReranker, RERANKER, type Reranker } from './rerank.js';
import { LexicalIndex, PostgresLexicalIndex } from './lexical-index.js';
import { RetrievalService } from './retrieval.service.js';
import { SearchController } from './search.controller.js';
import { VectorIndex } from './vector-index.js';

@Module({
  imports: [AiModule],
  controllers: [SearchController],
  providers: [
    { provide: LexicalIndex, useClass: PostgresLexicalIndex },
    VectorIndex,
    RetrievalService,
    {
      provide: RERANKER,
      inject: [ENV],
      useFactory: (env: Env): Reranker | null =>
        env.RERANK_PROVIDER === 'openai-compatible'
          ? new OpenAICompatibleReranker(env.RERANK_BASE_URL!, env.RERANK_MODEL!)
          : env.RERANK_PROVIDER === 'fake'
            ? new FakeReranker()
            : null,
    },
  ],
  exports: [RetrievalService, VectorIndex],
})
export class SearchModule {}
