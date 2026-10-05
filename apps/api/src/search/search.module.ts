import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { LexicalIndex, PostgresLexicalIndex } from './lexical-index.js';
import { RetrievalService } from './retrieval.service.js';
import { SearchController } from './search.controller.js';
import { VectorIndex } from './vector-index.js';

@Module({
  imports: [AiModule],
  controllers: [SearchController],
  providers: [{ provide: LexicalIndex, useClass: PostgresLexicalIndex }, VectorIndex, RetrievalService],
  exports: [RetrievalService, VectorIndex],
})
export class SearchModule {}
