import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { IntelligenceController } from './intelligence.controller.js';
import { IntelligenceReadService } from './intelligence.read.service.js';

@Module({
  imports: [JobsModule],
  controllers: [IntelligenceController],
  providers: [IntelligenceReadService],
})
export class IntelligenceModule {}
