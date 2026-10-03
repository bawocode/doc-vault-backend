import { Module } from '@nestjs/common';
import { EventsController } from '../events/events.controller.js';
import { SyncController } from './sync.controller.js';

@Module({ controllers: [SyncController, EventsController] })
export class SyncModule {}
