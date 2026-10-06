import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { type AuthUser, CurrentUser, Public, requestMeta } from '../auth/auth.guard.js';
import { AppError } from '../common/error-envelope.filter.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { AccountService } from './account.service.js';
import { ExportService } from './export.service.js';
import {
  CreatedShareLinkDto,
  CreateShareLinkDto,
  DeleteAccountDto,
  DeletionReceiptDto,
  ExportDto,
  ExportListDto,
  ReauthTokenDto,
  ReauthVerifyDto,
  ShareLinkListDto,
} from './privacy.dto.js';
import { ShareService } from './share.service.js';

/** Privacy and your data (api-contract §Privacy, SCR-p39–41). */
@ApiTags('privacy')
@ApiBearerAuth()
@Controller('v1')
export class PrivacyController {
  constructor(
    private readonly shares: ShareService,
    private readonly exports: ExportService,
    private readonly account: AccountService,
  ) {}

  @RateLimit(LIMITS.shareCreate)
  @Post('documents/:id/share')
  @ApiCreatedResponse({ type: CreatedShareLinkDto })
  share(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateShareLinkDto) {
    return this.shares.create(u.id, id, dto.expiresInDays);
  }

  @Get('share-links')
  @ApiOkResponse({ type: ShareLinkListDto })
  async links(@CurrentUser() u: AuthUser): Promise<ShareLinkListDto> {
    return { items: await this.shares.list(u.id) };
  }

  @Delete('share-links/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  revoke(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.shares.revoke(u.id, id);
  }

  @RateLimit(LIMITS.exportStart)
  @Post('exports')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: ExportDto })
  startExport(@CurrentUser() u: AuthUser) {
    return this.exports.start(u.id);
  }

  @Get('exports')
  @ApiOkResponse({ type: ExportListDto })
  async listExports(@CurrentUser() u: AuthUser): Promise<ExportListDto> {
    return { items: await this.exports.list(u.id) };
  }

  @Get('exports/:id')
  @ApiOkResponse({ type: ExportDto })
  getExport(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.get(u.id, id);
  }

  @Post('exports/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ExportDto })
  cancelExport(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.cancel(u.id, id);
  }

  @Post('exports/:id/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ExportDto })
  resumeExport(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.exports.resume(u.id, id);
  }

  /** Re-authentication before delete-all: a code to the account's email. */
  @Post('auth/reauth/start')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ description: 'A code was emailed' })
  async reauthStart(@CurrentUser() u: AuthUser): Promise<Record<string, never>> {
    await this.account.startReauth(u.id);
    return {};
  }

  @Post('auth/reauth/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReauthTokenDto })
  reauthVerify(@CurrentUser() u: AuthUser, @Body() dto: ReauthVerifyDto, @Req() req: Request) {
    return this.account.verifyReauth(u.id, dto.code, requestMeta(req));
  }

  /** Delete all data and close the account (PRIV-4). Runs within minutes; the receipt follows by email. */
  @Post('account/delete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: DeletionReceiptDto })
  deleteAccount(@CurrentUser() u: AuthUser, @Body() dto: DeleteAccountDto, @Req() req: Request) {
    return this.account.deleteAccount(u.id, dto.reauthToken, requestMeta(req));
  }
}

/** The public end of a shared link (PRIV-5): no account, no API shape — a redirect to the file or a plain page. */
@ApiTags('privacy')
@Controller('s')
export class PublicShareController {
  constructor(
    private readonly shares: ShareService,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Get(':token')
  async open(@Param('token') token: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    try {
      await this.limiter.enforce({
        key: `share:ip:${createHash('sha256')
          .update(req.ip ?? 'unknown')
          .digest('hex')}`,
        max: 60,
        windowSeconds: 60,
      });
      res.redirect(302, await this.shares.resolve(token));
    } catch (e) {
      const limited = e instanceof AppError && e.getStatus() === 429;
      res
        .status(limited ? 429 : 404)
        .type('text/plain; charset=utf-8')
        .send(
          limited
            ? 'Too many requests. Try again in a minute.'
            : 'This link has expired or was turned off by its owner.',
        );
    }
  }
}
