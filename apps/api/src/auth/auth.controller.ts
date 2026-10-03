import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { EmailStartDto, EmailVerifyDto, RefreshDto, SessionDto } from './auth.dto.js';
import { type AuthUser, CurrentUser, Public, requestMeta } from './auth.guard.js';
import { AuthService, type Session } from './auth.service.js';

@ApiTags('auth')
@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Sends a sign-in code. Always 202, account or not (no enumeration). */
  @Public()
  @Post('email/start')
  @HttpCode(202)
  @ApiAcceptedResponse({ description: 'A code was sent if delivery is possible' })
  async start(@Body() body: EmailStartDto, @Req() req: Request): Promise<Record<string, never>> {
    await this.auth.startEmail(body.email, requestMeta(req));
    return {};
  }

  /** Signs in, or creates the account on first verify (SCR-p7). */
  @Public()
  @Post('email/verify')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionDto })
  async verify(@Body() body: EmailVerifyDto, @Req() req: Request): Promise<SessionDto> {
    return toDto(await this.auth.verifyEmail(body.email, body.code, body.device, requestMeta(req)));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionDto })
  async refresh(@Body() body: RefreshDto, @Req() req: Request): Promise<SessionDto> {
    return toDto(await this.auth.refresh(body.refreshToken, requestMeta(req)));
  }

  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth()
  async logout(@CurrentUser() user: AuthUser, @Body() body: RefreshDto, @Req() req: Request): Promise<void> {
    await this.auth.logout(user.id, body.refreshToken, requestMeta(req));
  }
}

function toDto(s: Session): SessionDto {
  return {
    accessToken: s.accessToken,
    accessTokenExpiresAt: s.accessTokenExpiresAt.toISOString(),
    refreshToken: s.refreshToken,
    user: { id: s.userId, email: s.email },
    isNewUser: s.isNewUser,
  };
}
