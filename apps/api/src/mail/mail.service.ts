import { Inject, Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export const MAILER = Symbol('MAILER');

export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

/** SMTP transport (Mailpit locally; SES/Postmark in deployed envs — OQ-5). Never logs message bodies. */
@Injectable()
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.transport = nodemailer.createTransport(env.SMTP_URL);
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transport.sendMail({ from: this.env.MAIL_FROM, ...mail });
  }
}

export function signInCodeMail(to: string, code: string): OutgoingMail {
  // Plain, specific copy (HO-2 copy rules). The code is the subject's first word so it shows in
  // notification previews and iOS/Android one-time-code autofill can pick it up.
  return {
    to,
    subject: `${code} is your DocVault sign-in code`,
    text: `Your DocVault sign-in code is ${code}.\n\nIt expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
    html: `<p>Your DocVault sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>It expires in 10 minutes. If you didn't ask for it, you can ignore this email.</p>`,
  };
}
