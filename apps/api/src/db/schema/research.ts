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
import type { StoredCitation, StoredSegment } from './ask.js';
import { documents } from './documents.js';
import { tsvector } from './types.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** One passage in a report's numbered set (`[n]` is shared by every section). */
export interface ResearchPassage {
  n: number;
  chunkId: string;
  documentId: string;
  page: number;
  pageTo: number;
  startOffset: number;
  endOffset: number;
  headingPath: string[];
  text: string;
  /** Sub-questions (0-based) whose retrieval found it. */
  for: number[];
}

/** A written part of the report: a section per sub-question, or the synthesis. */
export interface ResearchPart {
  heading: string;
  status: 'complete' | 'not_found';
  segments: StoredSegment[];
  citations: StoredCitation[];
}

export type ResearchStep = 'decompose' | 'retrieve' | 'write' | 'verify';

/**
 * Research runs (RES-1…4). Each step's output is saved before the next starts, so a failure keeps the
 * earlier steps and "Retry" resumes at the step that failed (RES-4).
 */
export const researchRuns = pgTable(
  'research_runs',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    scopeType: text('scope_type').notNull().default('all'),
    scopeIds: uuid('scope_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** "Go deeper" from an answer: where it came from. */
    conversationId: uuid('conversation_id'),
    sourceMessageId: uuid('source_message_id'),
    status: text('status').notNull().default('queued'),
    /** The step running now, or the one that failed. */
    step: text('step').$type<ResearchStep>().notNull().default('decompose'),
    subQuestions: jsonb('sub_questions').$type<string[]>(),
    passages: jsonb('passages').$type<ResearchPassage[]>(),
    sections: jsonb('sections').$type<ResearchPart[]>(),
    synthesis: jsonb('synthesis').$type<ResearchPart>(),
    /** "Continue in background" was used: notify when done (OQ-15). */
    background: boolean('background').notNull().default(false),
    attempt: integer('attempt').notNull().default(1),
    /** Rough seconds left, from how long finished steps took (RES-2). */
    etaSeconds: integer('eta_seconds'),
    errorCode: text('error_code'),
    /** Plain text of the finished report, for search once saved as a note. */
    reportText: text('report_text'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    index('research_runs_user_created').on(t.userId, t.createdAt.desc()),
    check(
      'research_runs_status',
      sql`${t.status} IN ('queued','decomposing','retrieving','writing','verifying','complete','failed','cancelled')`,
    ),
    check('research_runs_step', sql`${t.step} IN ('decompose','retrieve','write','verify')`),
    check('research_runs_scope_type', sql`${t.scopeType} IN ('all','category','document','documents')`),
    check('research_runs_question_len', sql`char_length(${t.question}) BETWEEN 1 AND 1000`),
  ],
);

/** Documents a report drew on: finds reports to scrub when a document is deleted (ASK-14 for research). */
export const researchSources = pgTable(
  'research_sources',
  {
    researchId: uuid('research_id').notNull(),
    documentId: uuid('document_id').notNull(),
    userId: uuid('user_id').notNull(),
    passages: integer('passages').notNull(),
  },
  (t) => [
    primaryKey({ name: 'research_sources_pk', columns: [t.researchId, t.documentId] }),
    foreignKey({
      name: 'research_sources_run_fk',
      columns: [t.researchId],
      foreignColumns: [researchRuns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'research_sources_document_fk',
      columns: [t.documentId],
      foreignColumns: [documents.id],
    }).onDelete('cascade'),
    index('research_sources_document').on(t.documentId),
  ],
);

/** "Save as Research note" (RES-5): a library entry for a finished report, searchable by its text. */
export const researchNotes = pgTable(
  'research_notes',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    researchId: uuid('research_id').notNull(),
    title: text('title').notNull(),
    tsv: tsvector('tsv').generatedAlwaysAs(sql`to_tsvector('english', title || ' ' || coalesce(body, ''))`),
    body: text('body'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'research_notes_run_fk',
      columns: [t.researchId],
      foreignColumns: [researchRuns.id],
    }).onDelete('cascade'),
    uniqueIndex('research_notes_run').on(t.researchId),
    index('research_notes_user_created').on(t.userId, t.createdAt.desc()),
    index('research_notes_tsv').using('gin', t.tsv),
    check('research_notes_title_len', sql`char_length(${t.title}) BETWEEN 1 AND 200`),
  ],
);
