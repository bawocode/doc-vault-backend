import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { ResearchController } from './research.controller.js';
import { ResearchService } from './research.service.js';

@Module({ imports: [JobsModule], controllers: [ResearchController], providers: [ResearchService] })
export class ResearchModule {}
