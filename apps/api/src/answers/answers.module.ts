import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { IntelligenceModule } from '../intelligence/intelligence.module.js';
import { SearchModule } from '../search/search.module.js';
import { AnswersService } from './answers.service.js';
import { ConversationsController } from './conversations.controller.js';
import { QueryRewriter } from './query-rewriter.js';

@Module({
  imports: [AiModule, SearchModule, IntelligenceModule],
  controllers: [ConversationsController],
  providers: [AnswersService, QueryRewriter],
})
export class AnswersModule {}
