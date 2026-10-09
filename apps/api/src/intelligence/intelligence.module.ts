import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { IntelligenceController } from './intelligence.controller.js';
import { IntelligenceReadService } from './intelligence.read.service.js';
import { ActionsService } from './actions/actions.service.js';
import { FactSearchService } from './query/fact-search.service.js';

@Module({
  imports: [JobsModule, AiModule],
  controllers: [IntelligenceController],
  providers: [IntelligenceReadService, FactSearchService, ActionsService],
  exports: [FactSearchService],
})
export class IntelligenceModule {}
