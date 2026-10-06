import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { bytea } from './types.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Shared links (PRIV-5, SEC-3): the only public way to a document. The token is shown once and stored
 * as a SHA-256 hash, so a database leak exposes no working link. Expires and can be revoked.
 */
export const shareLinks = pgTable(
  'share_links',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').notNull(),
    tokenHash: bytea('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: ts('last_used_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'share_links_document_fk',
      columns: [t.documentId],
      foreignColumns: [documents.id],
    }).onDelete('cascade'),
    uniqueIndex('share_links_token_hash').on(t.tokenHash),
    index('share_links_user_created').on(t.userId, t.createdAt.desc()),
    index('share_links_document').on(t.documentId),
  ],
);

/** Checkpoint for resuming an export after a crash: everything needed to append the next file. */
export interface ExportCheckpoint {
  /** Index into the export's ordered file list of the next file to write. */
  nextFile: number;
  /** Bytes of the ZIP written so far (start offset of the next local header). */
  offset: number;
  multipartUploadId: string;
  parts: { partNumber: number; etag: string }[];
  /** Central-directory records for the files already written. */
  entries: { name: string; crc32: number; size: number; offset: number; dosTime: number; dosDate: number }[];
}

/** Export everything (PRIV-2): one ZIP per run, a link valid 7 days. */
export const exportsTable = pgTable(
  'exports',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    phase: text('phase').notNull().default('queued'),
    filesDone: integer('files_done').notNull().default(0),
    filesTotal: integer('files_total').notNull().default(0),
    bytesDone: bigint('bytes_done', { mode: 'number' }).notNull().default(0),
    bytesTotal: bigint('bytes_total', { mode: 'number' }).notNull().default(0),
    objectKey: text('object_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    checkpoint: jsonb('checkpoint').$type<ExportCheckpoint>(),
    errorCode: text('error_code'),
    expiresAt: ts('expires_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    index('exports_user_created').on(t.userId, t.createdAt.desc()),
    // One active export per user (api-contract §Privacy).
    uniqueIndex('exports_one_active')
      .on(t.userId)
      .where(sql`${t.status} IN ('queued','running')`),
    check('exports_status', sql`${t.status} IN ('queued','running','ready','failed','cancelled','expired')`),
    check('exports_phase', sql`${t.phase} IN ('queued','collecting','packaging','finishing','done')`),
  ],
);

/**
 * Anonymised receipt of an account deletion (PRIV-4): survives the purge, holds no personal data —
 * the email is an HMAC (so support can confirm a deletion the user asks about), never the address.
 */
export const deletionReceipts = pgTable(
  'deletion_receipts',
  {
    reference: text('reference').primaryKey(),
    emailHash: bytea('email_hash').notNull(),
    documentsDeleted: integer('documents_deleted').notNull().default(0),
    bytesDeleted: bigint('bytes_deleted', { mode: 'number' }).notNull().default(0),
    requestedAt: ts('requested_at').notNull(),
    completedAt: ts('completed_at'),
  },
  (t) => [index('deletion_receipts_email_hash').on(t.emailHash)],
);
