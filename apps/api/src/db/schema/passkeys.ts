import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { bytea } from './types.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Passkeys (WebAuthn credentials, Stage 9). One row per credential; the user can hold several. */
export const passkeyCredentials = pgTable(
  'passkey_credentials',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The authenticator's credential id (raw bytes). Unique across all users. */
    credentialId: bytea('credential_id').notNull().unique(),
    /** COSE public key. */
    publicKey: bytea('public_key').notNull(),
    signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
    transports: text('transports')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** "Passkey on Pixel 8": shown in Profile › Sign-in methods. */
    label: text('label'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [check('passkey_label_len', sql`char_length(${t.label}) <= 80`)],
);
