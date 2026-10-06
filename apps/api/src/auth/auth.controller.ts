import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AuthProvidersDto,
  EmailStartDto,
  EmailVerifyDto,
  OidcSignInDto,
  PasskeyDto,
  PasskeyListDto,
  PasskeyLoginDto,
  PasskeyLoginOptionsDto,
  PasskeyRegisterDto,
  RefreshDto,
  SessionDto,
} from './auth.dto.js';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { AuthMethods } from './auth.providers.js';
import { OidcVerifier, type OidcProvider } from './oidc.js';
import { PasskeyService } from './passkey.service.js';
import { type AuthUser, CurrentUser, Public, requestMeta } from './auth.guard.js';
import { AuthService, type Session } from './auth.service.js';

@ApiTags('auth')
@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly oidc: OidcVerifier,
    private readonly passkeys: PasskeyService,
    private readonly providers: AuthMethods,
  ) {}

  /** Which sign-in buttons to show: methods switched off on this server are left out. */
  @Public()
  @Get('providers')
  @ApiOkResponse({ type: AuthProvidersDto })
  methods(): AuthProvidersDto {
    return { methods: this.providers.methods() };
  }

  /** Native Google sign-in (Credential Manager). Creates the account, or links by verified email. */
  @Public()
  @Post('google')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionDto })
  google(@Body() body: OidcSignInDto, @Req() req: Request): Promise<SessionDto> {
    return this.oidcSignIn('google', body, req);
  }

  /** Sign in with Apple (needs the Apple Developer Program; off until configured). */
  @Public()
  @Post('apple')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionDto })
  apple(@Body() body: OidcSignInDto, @Req() req: Request): Promise<SessionDto> {
    return this.oidcSignIn('apple', body, req);
  }

  private async oidcSignIn(provider: OidcProvider, body: OidcSignInDto, req: Request): Promise<SessionDto> {
    const meta = requestMeta(req);
    await this.auth.limitNativeSignIn(meta);
    const identity = await this.oidc.verify(provider, body.idToken, body.nonce);
    return toDto(await this.auth.signInWithProvider(identity, body.device, meta));
  }

  @Public()
  @Post('passkey/login/options')
  @HttpCode(200)
  @ApiOkResponse({ type: PasskeyLoginOptionsDto })
  async passkeyLoginOptions(@Req() req: Request): Promise<PasskeyLoginOptionsDto> {
    const r = await this.passkeys.authenticationOptions(requestMeta(req));
    return { challengeId: r.challengeId, options: r.options as unknown as Record<string, unknown> };
  }

  @Public()
  @Post('passkey/login/verify')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionDto })
  async passkeyLogin(@Body() body: PasskeyLoginDto, @Req() req: Request): Promise<SessionDto> {
    const userId = await this.passkeys.authenticate(
      body.challengeId,
      body.response as unknown as AuthenticationResponseJSON,
    );
    return toDto(await this.auth.signInWithPasskey(userId, body.device, requestMeta(req)));
  }

  @Post('passkey/register/options')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOkResponse({ type: Object, description: 'PublicKeyCredentialCreationOptionsJSON' })
  async passkeyRegisterOptions(@CurrentUser() user: AuthUser): Promise<Record<string, unknown>> {
    return (await this.passkeys.registrationOptions(user.id)) as unknown as Record<string, unknown>;
  }

  @Post('passkey/register/verify')
  @HttpCode(201)
  @ApiBearerAuth()
  @ApiOkResponse({ type: PasskeyDto })
  passkeyRegister(
    @CurrentUser() user: AuthUser,
    @Body() body: PasskeyRegisterDto,
    @Req() req: Request,
  ): Promise<PasskeyDto> {
    return this.passkeys.register(
      user.id,
      body.response as unknown as RegistrationResponseJSON,
      body.label,
      requestMeta(req),
    );
  }

  @Get('passkeys')
  @ApiBearerAuth()
  @ApiOkResponse({ type: PasskeyListDto })
  async passkeyList(@CurrentUser() user: AuthUser): Promise<PasskeyListDto> {
    return { items: await this.passkeys.list(user.id) };
  }

  @Delete('passkeys/:id')
  @HttpCode(204)
  @ApiBearerAuth()
  async passkeyRemove(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.passkeys.remove(user.id, id, requestMeta(req));
  }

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
