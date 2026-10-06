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

/** Re-authentication before deleting everything (PRIV-4). */
export function confirmDeletionCodeMail(to: string, code: string): OutgoingMail {
  return {
    to,
    subject: `${code} is your code to delete your DocVault account`,
    text: `Someone (we hope you) asked to delete your DocVault account and all its documents.\n\nYour code is ${code}. It expires in 10 minutes.\n\nIf this wasn't you, don't share the code, and sign in to check your account.`,
    html: `<p>Someone (we hope you) asked to delete your DocVault account and all its documents.</p><p>Your code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>It expires in 10 minutes. If this wasn't you, don't share the code, and sign in to check your account.</p>`,
  };
}

/** Sent when the account purge finishes (PRIV-4, SCR-p41). Mentions the 30-day backup window (OQ-9). */
export function deletionReceiptMail(to: string, reference: string, documents: number): OutgoingMail {
  const what = documents === 1 ? '1 document' : `${documents} documents`;
  return {
    to,
    subject: `Your DocVault account has been deleted (${reference})`,
    text: `Your DocVault account and all its data have been deleted: ${what}, their summaries, tags and categories, your Ask conversations and any shared links.\n\nReference: ${reference}\n\nCopies in our encrypted backups are removed within 30 days. Original files elsewhere (Files, email, other apps) were not touched.\n\nThis is the last email you'll get from us.`,
    html: `<p>Your DocVault account and all its data have been deleted: ${what}, their summaries, tags and categories, your Ask conversations and any shared links.</p><p><strong>Reference: ${reference}</strong></p><p>Copies in our encrypted backups are removed within 30 days. Original files elsewhere (Files, email, other apps) were not touched.</p><p>This is the last email you'll get from us.</p>`,
  };
}
