import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { type AuthUser, CurrentUser, requestMeta } from '../auth/auth.guard.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { BillingConfigDto, BillingStatusDto, VerifyPlayPurchaseDto } from './billing.dto.js';
import { BillingService } from './billing.service.js';

@ApiTags('billing')
@ApiBearerAuth()
@Controller('v1/billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  /** What the phone needs to sell Premium: the product id and the account key to attach. */
  @Get('config')
  @ApiOkResponse({ type: BillingConfigDto })
  config(@CurrentUser() u: AuthUser): Promise<BillingConfigDto> {
    return this.billing.config(u.id);
  }

  /** After a purchase (or a restore): the server checks it with Google Play and records Premium. Idempotent. */
  @RateLimit(LIMITS.billing)
  @Post('google-play/verify')
  @HttpCode(200)
  @ApiOkResponse({ type: BillingStatusDto })
  verify(
    @CurrentUser() u: AuthUser,
    @Body() dto: VerifyPlayPurchaseDto,
    @Req() req: Request,
  ): Promise<BillingStatusDto> {
    return this.billing.verifyGooglePlay(u.id, dto.productId, dto.purchaseToken, requestMeta(req));
  }
}
