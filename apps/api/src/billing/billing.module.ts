import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { PLAY_VERIFIER } from './billing.tokens.js';
import { FakePlayVerifier, GooglePlayVerifier, type PlayVerifier } from './play-verifier.js';

@Module({
  imports: [AuthModule],
  controllers: [BillingController],
  providers: [
    BillingService,
    {
      provide: PLAY_VERIFIER,
      inject: [ENV],
      useFactory: (env: Env): PlayVerifier =>
        env.BILLING_VERIFIER === 'google'
          ? GooglePlayVerifier.fromFile(env.PLAY_PACKAGE_NAME, env.PLAY_SERVICE_ACCOUNT_FILE!)
          : new FakePlayVerifier(),
    },
  ],
})
export class BillingModule {}
