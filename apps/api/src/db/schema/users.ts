import { sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { bytea, citext } from './types.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: citext('email').notNull().unique(),
    displayName: text('display_name'),
    plan: text('plan').notNull().default('free'),
    storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' }).notNull().default(0),
    storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' }),
    settings: jsonb('settings').$type<UserSettings>().notNull().default({}),
    /** Set when delete-all starts (PRIV-4): signing in is refused while the purge runs. */
    deletingAt: ts('deleting_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('users_display_name_len', sql`char_length(${t.displayName}) <= 80`),
    check('users_storage_used_nonneg', sql`${t.storageUsedBytes} >= 0`),
    check('users_quota_positive', sql`${t.storageQuotaBytes} > 0`),
  ],
);

export interface UserSettings {
  /** showTitles: document titles in notification text (on by default, security-architecture §11). */
  notifications?: { documentReady?: boolean; researchFinished?: boolean; showTitles?: boolean };
}

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    email: citext('email'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [
    unique('auth_identities_provider_subject').on(t.provider, t.subject),
    index('auth_identities_user_idx').on(t.userId),
    check('auth_identities_provider', sql`${t.provider} IN ('email','apple','google','passkey')`),
  ],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: bytea('token_hash').notNull().unique(),
    deviceId: uuid('device_id'),
    authTime: ts('auth_time').notNull(),
    amr: text('amr')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
    replacedBy: uuid('replaced_by'),
  },
  (t) => [
    index('refresh_tokens_user_idx').on(t.userId),
    index('refresh_tokens_family_idx').on(t.familyId),
    check('refresh_tokens_hash_len', sql`octet_length(${t.tokenHash}) = 32`),
  ],
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey(),
    /** Client-generated install id. Unique per user only: a forged id can never touch another user's row. */
    installId: uuid('install_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    pushToken: text('push_token'),
    appVersion: text('app_version'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    unique('devices_user_install').on(t.userId, t.installId),
    check('devices_platform', sql`${t.platform} IN ('android','ios')`),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id'), // nulled by account purge; no FK so the audit trail survives
    action: text('action').notNull(),
    ipHash: bytea('ip_hash'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('audit_events_user_idx').on(t.userId, t.createdAt)],
);
