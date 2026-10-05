import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** One stored citation (ask-stream `cite`), kept with the answer so it is never recomputed. */
export interface StoredCitation {
  index: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  page: number;
  quote: string;
  headingPath: string[];
  charRange: [number, number];
  /** Set when the cited document was deleted: title, page and quote are scrubbed (ASK-14). */
  deleted?: boolean;
}

/** Every passage the model was given, in `[n]` order, and whether the answer cited it. */
export interface StoredPassage {
  n: number;
  chunkId: string;
  documentId: string;
  cited: boolean;
}

/** The answer as the user saw it: text, chip positions and gap lines, in order. */
export type StoredSegment =
  { type: 'text'; text: string } | { type: 'cite'; index: number } | { type: 'gap'; text: string };

/** Ask history (database-design §2): conversations hold a fixed scope chosen when they start. */
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scopeType: text('scope_type').notNull(),
    scopeIds: uuid('scope_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    title: text('title'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('conversations_user_updated').on(t.userId, t.updatedAt.desc(), t.id.desc()),
    check('conversations_scope_type', sql`${t.scopeType} IN ('all','category','document','documents')`),
    check(
      'conversations_scope_ids',
      sql`(${t.scopeType} = 'all') = (cardinality(${t.scopeIds}) = 0) AND cardinality(${t.scopeIds}) <= 50`,
    ),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey(),
    conversationId: uuid('conversation_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    /** User messages: the client's id for idempotent retries (UNIQUE per user). */
    clientMessageId: uuid('client_message_id'),
    /** Assistant messages: the question they answer. */
    replyTo: uuid('reply_to'),
    status: text('status').notNull(),
    /** Question text, or the answer's plain text (markers removed). */
    content: text('content').notNull(),
    segments: jsonb('segments').$type<StoredSegment[]>(),
    citations: jsonb('citations').$type<StoredCitation[]>(),
    retrieved: jsonb('retrieved').$type<StoredPassage[]>(),
    basedOn: jsonb('based_on').$type<{ passages: number; documents: number }>(),
    checkedDocuments: jsonb('checked_documents').$type<{ id: string; title: string }[]>(),
    model: text('model'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'messages_conversation_fk',
      columns: [t.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete('cascade'),
    index('messages_conversation_created').on(t.conversationId, t.createdAt, t.id),
    uniqueIndex('messages_user_client_message').on(t.userId, t.clientMessageId),
    check('messages_role', sql`${t.role} IN ('user','assistant')`),
    check('messages_status', sql`${t.status} IN ('complete','not_found','partial','error')`),
    check(
      'messages_role_fields',
      sql`(${t.role} = 'user' AND ${t.clientMessageId} IS NOT NULL) OR (${t.role} = 'assistant' AND ${t.replyTo} IS NOT NULL)`,
    ),
  ],
);

/** Documents an answer used (cited or only shown): finds answers to scrub when a document is deleted. */
export const messageSources = pgTable(
  'message_sources',
  {
    messageId: uuid('message_id').notNull(),
    documentId: uuid('document_id').notNull(),
    userId: uuid('user_id').notNull(),
    cited: boolean('cited').notNull(),
  },
  (t) => [
    primaryKey({ name: 'message_sources_pk', columns: [t.messageId, t.documentId] }),
    foreignKey({
      name: 'message_sources_message_fk',
      columns: [t.messageId],
      foreignColumns: [messages.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'message_sources_document_fk',
      columns: [t.documentId],
      foreignColumns: [documents.id],
    }).onDelete('cascade'),
    index('message_sources_document').on(t.documentId),
  ],
);

/** Thumbs and "not helpful" (retained 90 days, database-design §3). */
export const feedback = pgTable(
  'feedback',
  {
    id: uuid('id').primaryKey(),
    messageId: uuid('message_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rating: text('rating').notNull(),
    citationIndex: integer('citation_index'),
    reason: text('reason'),
    chunkId: uuid('chunk_id'),
    documentId: uuid('document_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'feedback_message_fk',
      columns: [t.messageId],
      foreignColumns: [messages.id],
    }).onDelete('cascade'),
    index('feedback_document').on(t.documentId),
    index('feedback_created').on(t.createdAt),
    check('feedback_rating', sql`${t.rating} IN ('up','down')`),
    check('feedback_reason_len', sql`${t.reason} IS NULL OR char_length(${t.reason}) <= 500`),
  ],
);
