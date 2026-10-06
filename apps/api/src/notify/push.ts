import { Inject, Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { importPKCS8, SignJWT } from 'jose';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export interface PushMessage {
  title: string;
  body: string;
  /** Opaque routing data for the app (kind, documentId, exportId). Never document content. */
  data: Record<string, string>;
}

/** `invalid_token`: the push service says this token will never work again; the caller forgets it. */
export type PushResult = 'sent' | 'invalid_token';

export const PUSH_SENDER = Symbol('PUSH_SENDER');

export interface PushSender {
  send(token: string, platform: 'android' | 'ios', message: PushMessage): Promise<PushResult>;
}

/** Development and tests (PUSH_PROVIDER=log): records the send, logs only that one happened. */
export class LogPushSender implements PushSender {
  private readonly log = new Logger('Push');
  readonly sent: { token: string; platform: string; message: PushMessage }[] = [];

  async send(token: string, platform: 'android' | 'ios', message: PushMessage): Promise<PushResult> {
    this.sent.push({ token, platform, message });
    this.log.log(`push (${message.data.kind ?? 'unknown'}) to one ${platform} device`);
    return 'sent';
  }
}

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

/**
 * Firebase Cloud Messaging HTTP v1 (PUSH_PROVIDER=fcm). Free; reaches Android directly and iOS through
 * the APNs key uploaded to Firebase. Authenticates with a service-account key read from a local file
 * (FCM_SERVICE_ACCOUNT_FILE) the operator places; the key never appears in config values or logs.
 */
export class FcmPushSender implements PushSender {
  private readonly account: ServiceAccount;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    accountJson: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.account = JSON.parse(accountJson) as ServiceAccount;
  }

  async send(token: string, platform: 'android' | 'ios', message: PushMessage): Promise<PushResult> {
    const res = await this.fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.account.project_id)}/messages:send`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data: message.data,
            ...(platform === 'android'
              ? { android: { priority: 'high', notification: { channel_id: 'documents' } } }
              : { apns: { payload: { aps: { sound: 'default' } } } }),
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.ok) return 'sent';
    const err = (await res.json().catch(() => null)) as {
      error?: { status?: string; details?: { errorCode?: string }[] };
    } | null;
    const codes = [err?.error?.status, ...(err?.error?.details ?? []).map((d) => d.errorCode)];
    if (res.status === 404 || codes.includes('UNREGISTERED') || codes.includes('INVALID_ARGUMENT'))
      return 'invalid_token';
    throw new Error(`push provider returned ${res.status}`);
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const tokenUri = this.account.token_uri ?? 'https://oauth2.googleapis.com/token';
    const iat = Math.floor(this.now() / 1000);
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.account.client_email)
      .setSubject(this.account.client_email)
      .setAudience(tokenUri)
      .setIssuedAt(iat)
      .setExpirationTime(iat + 3600)
      .sign(await importPKCS8(this.account.private_key, 'RS256'));
    const res = await this.fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`push auth returned ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
    return this.token.value;
  }
}

@Injectable()
export class PushSenderFactory {
  constructor(@Inject(ENV) private readonly env: Env) {}
  create(): PushSender {
    return this.env.PUSH_PROVIDER === 'fcm'
      ? new FcmPushSender(readFileSync(this.env.FCM_SERVICE_ACCOUNT_FILE!, 'utf8'))
      : new LogPushSender();
  }
}

export const pushSenderProvider = {
  provide: PUSH_SENDER,
  inject: [PushSenderFactory],
  useFactory: (f: PushSenderFactory): PushSender => f.create(),
};

/** Notification copy (OQ-15, security-architecture §11). Titles only when the user allows them. */
export const NotifyCopy = {
  documentsReady(titles: string[], showTitles: boolean): Pick<PushMessage, 'title' | 'body'> {
    const n = titles.length;
    if (!showTitles)
      return {
        title: n === 1 ? '1 document is ready' : `${n} documents are ready`,
        body: 'Open DocVault to see them.',
      };
    if (n === 1)
      return {
        title: `“${clip(titles[0]!)}” is ready`,
        body: 'Summary, key points and tags are ready to read.',
      };
    const shown = titles.slice(0, 3).map(clip);
    const more = n - shown.length;
    return {
      title: `${n} documents are ready`,
      body: shown.join(', ') + (more > 0 ? ` and ${more} more` : ''),
    };
  },
  exportReady: { title: 'Your export is ready', body: 'Download it from Profile › Privacy within 7 days.' },
  researchFinished(question: string, showTitles: boolean): Pick<PushMessage, 'title' | 'body'> {
    return {
      title: 'Your research report is ready',
      body: showTitles ? clip(question) : 'Open DocVault to read it.',
    };
  },
};

const clip = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);
