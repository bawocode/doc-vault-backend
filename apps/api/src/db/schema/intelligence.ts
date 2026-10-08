import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Document Intelligence (docs/plans/document-intelligence.md §2.1): typed facts extracted from a
 * document, each with the verbatim passage that states it (page + character offsets into the page
 * text the viewer highlights). Model output is a suggestion; the owner's confirm/edit/dismiss wins.
 */
export const documentFacts = pgTable(
  'document_facts',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').notNull(),
    kind: text('kind').notNull(),
    type: text('type').notNull(),
    label: text('label').notNull(),
    valueText: text('value_text').notNull(),
    valueDate: date('value_date'),
    valueNum: doublePrecision('value_num'),
    currency: text('currency'),
    unit: text('unit'),
    quote: text('quote').notNull(),
    page: integer('page').notNull(),
    charStart: integer('char_start').notNull(),
    charEnd: integer('char_end').notNull(),
    confidence: real('confidence').notNull(),
    needsReview: boolean('needs_review').notNull().default(false),
    status: text('status').notNull().default('suggested'),
    extractorVersion: integer('extractor_version').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'document_facts_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('document_facts_document').on(t.userId, t.documentId),
    // "Find anything": dates and amounts by type across the library.
    index('document_facts_date').on(t.userId, t.type, t.valueDate),
    index('document_facts_num').on(t.userId, t.type, t.valueNum),
    check(
      'document_facts_kind',
      sql`${t.kind} IN ('date_event','amount','party','identifier','place','term','obligation','review_item')`,
    ),
    check('document_facts_status', sql`${t.status} IN ('suggested','confirmed','edited','dismissed')`),
    check(
      'document_facts_offsets',
      sql`${t.page} >= 1 AND ${t.charStart} >= 0 AND ${t.charEnd} > ${t.charStart}`,
    ),
  ],
);

/** The brief per document: its catalogue type and the extractor that produced the facts. */
export const documentBriefs = pgTable(
  'document_briefs',
  {
    documentId: uuid('document_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    docType: text('doc_type').notNull(),
    extractorVersion: integer('extractor_version').notNull(),
    stats: jsonb('stats').$type<{
      extracted: number;
      dropped: Record<string, number>;
      model: string;
      latencyMs: number;
    }>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'document_briefs_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
  ],
);

/** People and organisations across the library, for "my agreement with John". */
export const entities = pgTable(
  'entities',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    normalised: text('normalised').notNull(),
    kind: text('kind').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('entities_user_normalised').on(t.userId, t.normalised),
    check('entities_kind', sql`${t.kind} IN ('person','organisation')`),
  ],
);

export const documentEntities = pgTable(
  'document_entities',
  {
    documentId: uuid('document_id').notNull(),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
  },
  (t) => [
    primaryKey({ name: 'document_entities_pk', columns: [t.documentId, t.entityId, t.role] }),
    foreignKey({
      name: 'document_entities_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('document_entities_entity').on(t.userId, t.entityId),
  ],
);

/**
 * Reminders (decision 2026-10-08: on the server, so they sync and survive reinstalls). The id is the
 * client's (offline-friendly upsert). `notify_at` is computed on the phone (local 09:00, lead days
 * before `due_date`) and the phone schedules the notification itself, from this synced list.
 */
export const reminders = pgTable(
  'reminders',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id'),
    factId: uuid('fact_id').references(() => documentFacts.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    dueDate: date('due_date').notNull(),
    leadDays: integer('lead_days').notNull().default(0),
    notifyAt: ts('notify_at').notNull(),
    status: text('status').notNull().default('active'),
    snoozedUntil: ts('snoozed_until'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'reminders_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('reminders_user_due').on(t.userId, t.dueDate),
    check('reminders_status', sql`${t.status} IN ('active','done','cancelled')`),
    check('reminders_lead', sql`${t.leadDays} BETWEEN 0 AND 400`),
    check('reminders_title_len', sql`char_length(${t.title}) BETWEEN 1 AND 200`),
  ],
);
