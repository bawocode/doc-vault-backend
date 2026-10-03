import { Global, Module } from '@nestjs/common';
import { EventsPublisher } from '../events/events.publisher.js';
import { QueueService } from './queue.service.js';

@Global()
@Module({ providers: [QueueService, EventsPublisher], exports: [QueueService, EventsPublisher] })
export class JobsModule {}
