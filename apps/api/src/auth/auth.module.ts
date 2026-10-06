import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditService } from '../audit/audit.service.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { MAILER, mailerProvider } from '../mail/mail.service.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { UserRateLimitGuard } from '../common/rate-limit.guard.js';
import { AuthService } from './auth.service.js';
import { OtpService } from './otp.service.js';
import { AuthMethods } from './auth.providers.js';
import { OidcVerifier } from './oidc.js';
import { PasskeyService } from './passkey.service.js';
import { TokenService } from './token.service.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    TokenService,
    RateLimiter,
    AuditService,
    OidcVerifier,
    PasskeyService,
    AuthMethods,
    mailerProvider,
    { provide: APP_GUARD, useClass: AuthGuard }, // deny by default; @Public() opts out
    { provide: APP_GUARD, useClass: UserRateLimitGuard }, // after AuthGuard: per-user route limits (SEC-5)
  ],
  exports: [TokenService, RateLimiter, AuditService, OtpService, MAILER],
})
export class AuthModule {}
