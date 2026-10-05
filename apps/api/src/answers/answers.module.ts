import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { SearchModule } from '../search/search.module.js';
import { AnswersService } from './answers.service.js';
import { ConversationsController } from './conversations.controller.js';

@Module({
  imports: [AiModule, SearchModule],
  controllers: [ConversationsController],
  providers: [AnswersService],
})
export class AnswersModule {}
