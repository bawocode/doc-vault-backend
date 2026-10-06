import { Module } from '@nestjs/common';
import { DevicesController } from './devices.controller.js';
import { WellKnownController } from './well-known.controller.js';

@Module({ controllers: [DevicesController, WellKnownController] })
export class NotifyModule {}
