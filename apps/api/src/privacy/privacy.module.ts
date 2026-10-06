import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { AccountService } from './account.service.js';
import { ExportService } from './export.service.js';
import { PrivacyController, PublicShareController } from './privacy.controller.js';
import { ShareService } from './share.service.js';

@Module({
  imports: [AuthModule, JobsModule, StorageModule],
  controllers: [PrivacyController, PublicShareController],
  providers: [ShareService, ExportService, AccountService],
})
export class PrivacyModule {}
