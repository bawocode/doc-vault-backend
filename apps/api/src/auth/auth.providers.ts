import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { OidcVerifier } from './oidc.js';

/** Which sign-in methods this server offers (the app hides the others). */
@Injectable()
export class AuthMethods {
  constructor(
    private readonly oidc: OidcVerifier,
    @Inject(ENV) private readonly env: Env,
  ) {}

  methods(): string[] {
    return [
      'email',
      ...(this.env.PASSKEY_RP_ID && this.env.PASSKEY_ORIGINS ? ['passkey'] : []),
      ...(this.oidc.enabled('google') ? ['google'] : []),
      ...(this.oidc.enabled('apple') ? ['apple'] : []),
    ];
  }
}
