import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { RemindersController } from './reminders.controller.js';
import { RemindersService } from './reminders.service.js';

@Module({ imports: [JobsModule], controllers: [RemindersController], providers: [RemindersService] })
export class RemindersModule {}
