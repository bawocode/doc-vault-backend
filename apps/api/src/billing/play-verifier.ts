import { readFileSync } from 'node:fs';
import { GoogleAccessToken, type ServiceAccount } from '../infra/google-auth.js';

/** What Google Play says about a one-time product purchase. */
export interface PlayPurchase {
  state: 'purchased' | 'pending' | 'cancelled';
  orderId: string | null;
  purchasedAt: Date | null;
  /** The account id the app attached to the purchase (BillingFlowParams.setObfuscatedAccountId). */
  obfuscatedAccountId: string | null;
  acknowledged: boolean;
}

export class PlayTokenInvalid extends Error {}

export interface PlayVerifier {
  readonly kind: 'google' | 'fake';
  verify(productId: string, token: string): Promise<PlayPurchase>;
  acknowledge(productId: string, token: string): Promise<void>;
}

/**
 * Google Play Developer API (purchases.products). Authenticates with a service-account key file the
 * operator places (PLAY_SERVICE_ACCOUNT_FILE) and grants access to in Play Console; the key never
 * appears in config values or logs.
 */
export class GooglePlayVerifier implements PlayVerifier {
  readonly kind = 'google' as const;
  private readonly auth: GoogleAccessToken;

  constructor(
    private readonly packageName: string,
    accountJson: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.auth = new GoogleAccessToken(
      JSON.parse(accountJson) as ServiceAccount,
      'https://www.googleapis.com/auth/androidpublisher',
      fetchImpl,
    );
  }

  static fromFile(packageName: string, path: string) {
    return new GooglePlayVerifier(packageName, readFileSync(path, 'utf8'));
  }

  private url(productId: string, token: string) {
    const p = encodeURIComponent;
    return `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${p(this.packageName)}/purchases/products/${p(productId)}/tokens/${p(token)}`;
  }

  async verify(productId: string, token: string): Promise<PlayPurchase> {
    const res = await this.fetchImpl(this.url(productId, token), {
      headers: { authorization: `Bearer ${await this.auth.get()}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 400 || res.status === 404 || res.status === 410)
      throw new PlayTokenInvalid(`play returned ${res.status}`);
    if (!res.ok) throw new Error(`play returned ${res.status}`);
    const b = (await res.json()) as {
      purchaseState?: number;
      orderId?: string;
      purchaseTimeMillis?: string;
      obfuscatedExternalAccountId?: string;
      acknowledgementState?: number;
    };
    return {
      state: b.purchaseState === 0 ? 'purchased' : b.purchaseState === 2 ? 'pending' : 'cancelled',
      orderId: b.orderId ?? null,
      purchasedAt: b.purchaseTimeMillis ? new Date(Number(b.purchaseTimeMillis)) : null,
      obfuscatedAccountId: b.obfuscatedExternalAccountId ?? null,
      acknowledged: b.acknowledgementState === 1,
    };
  }

  async acknowledge(productId: string, token: string): Promise<void> {
    const res = await this.fetchImpl(`${this.url(productId, token)}:acknowledge`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.auth.get()}`, 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`play acknowledge returned ${res.status}`);
  }
}

/**
 * Development and tests (BILLING_VERIFIER=fake): tokens read "fake:<purchased|pending|cancelled>:<account id>".
 * Refused in production by the env check.
 */
export class FakePlayVerifier implements PlayVerifier {
  readonly kind = 'fake' as const;
  readonly acknowledged = new Set<string>();

  async verify(_productId: string, token: string): Promise<PlayPurchase> {
    const m = /^fake:(purchased|pending|cancelled):(.*)$/.exec(token);
    if (!m) throw new PlayTokenInvalid('not a fake token');
    return {
      state: m[1] as PlayPurchase['state'],
      orderId: `GPA.fake-${token.length}`,
      purchasedAt: new Date(),
      obfuscatedAccountId: m[2] || null,
      acknowledged: this.acknowledged.has(token),
    };
  }

  async acknowledge(_productId: string, token: string): Promise<void> {
    this.acknowledged.add(token);
  }
}
