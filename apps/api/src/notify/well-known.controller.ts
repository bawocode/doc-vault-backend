import { Controller, Get, Header, HttpStatus, Inject } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../auth/auth.guard.js';
import { AppError } from '../common/error-envelope.filter.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

const list = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const off = () => new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found.');

/**
 * Association files for the passkey relying-party domain (Stage 9): Android Digital Asset Links
 * (passkeys and share-link app links) and Apple's app-site-association (webcredentials). Served only
 * when the app identities are configured; the domain must point at this API.
 */
@ApiExcludeController()
@Controller('.well-known')
export class WellKnownController {
  constructor(@Inject(ENV) private readonly env: Env) {}

  @Public()
  @Get('assetlinks.json')
  @Header('cache-control', 'public, max-age=3600')
  assetLinks(): unknown[] {
    const certs = list(this.env.ANDROID_CERT_SHA256);
    if (!this.env.ANDROID_PACKAGE || certs.length === 0) throw off();
    return [
      {
        relation: [
          'delegate_permission/common.handle_all_urls',
          'delegate_permission/common.get_login_creds',
        ],
        target: {
          namespace: 'android_app',
          package_name: this.env.ANDROID_PACKAGE,
          sha256_cert_fingerprints: certs,
        },
      },
    ];
  }

  @Public()
  @Get('apple-app-site-association')
  @Header('content-type', 'application/json')
  @Header('cache-control', 'public, max-age=3600')
  appleAssociation(): unknown {
    const apps = list(this.env.APPLE_APP_IDS);
    if (apps.length === 0) throw off();
    return {
      webcredentials: { apps },
      applinks: { details: [{ appIDs: apps, components: [{ '/': '/s/*' }] }] },
    };
  }
}
