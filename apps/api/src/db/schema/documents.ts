import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  halfvec,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { categories } from './categories.js';
import { bytea, citext, regconfig, tsvector, xid8 } from './types.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const DOCUMENT_STATUSES = ['uploading', 'processing', 'ready', 'failed', 'deleting'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export const DOCUMENT_STAGES = ['upload', 'read', 'summarise', 'done'] as const;
export type DocumentStage = (typeof DOCUMENT_STAGES)[number];
export type FileType = 'pdf' | 'docx' | 'other';
export type SummaryStatus = 'pending' | 'done' | 'failed_retrying' | 'not_applicable';
export type IndexStatus = 'pending' | 'lexical' | 'done' | 'lexical_degraded' | 'not_applicable';
export type SuggestionState = 'none' | 'pending' | 'accepted' | 'skipped';

export interface KeyPoint {
  text: string;
  page?: number;
}

/** The card + lifecycle (database-design §3–4). `id` is the client-generated UUIDv7 (ADR-0008). */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sha256: bytea('sha256').notNull(),
    originalFilename: text('original_filename').notNull(),
    title: text('title').notNull(),
    titleSource: text('title_source').notNull().default('filename'),
    fileType: text('file_type').$type<FileType>().notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    pageCount: integer('page_count'),
    language: text('language'),
    ftsConfig: regconfig('fts_config')
      .notNull()
      .default(sql`'simple'::regconfig`),
    status: text('status').$type<DocumentStatus>().notNull(),
    stage: text('stage').$type<DocumentStage>().notNull(),
    failureStage: text('failure_stage').$type<'upload' | 'read'>(),
    failureCode: text('failure_code'),
    ocr: boolean('ocr').notNull().default(false),
    ocrPages: integer('ocr_pages').notNull().default(0),
    summary: text('summary'),
    keyPoints: jsonb('key_points').$type<KeyPoint[]>().notNull().default([]),
    docType: text('doc_type'),
    exampleQuestions: jsonb('example_questions').$type<string[]>().notNull().default([]),
    summaryStatus: text('summary_status').$type<SummaryStatus>().notNull().default('pending'),
    indexStatus: text('index_status').$type<IndexStatus>().notNull().default('pending'),
    userEdited: jsonb('user_edited')
      .$type<{ title?: boolean; summary?: boolean; keyPoints?: boolean; tags?: boolean }>()
      .notNull()
      .default({}),
    suggestionState: text('suggestion_state').$type<SuggestionState>().notNull().default('none'),
    suggestedCategoryId: uuid('suggested_category_id'),
    suggestedCategoryName: text('suggested_category_name'),
    docVector: halfvec('doc_vector', { dimensions: 1024 }),
    docVectorVersion: smallint('doc_vector_version'),
    blobKey: text('blob_key').notNull(),
    renditionKey: text('rendition_key'),
    layoutKey: text('layout_key'),
    thumbKeys: jsonb('thumb_keys').$type<{ s: string; m: string; l: string }>(),
    pipelineVersion: smallint('pipeline_version').notNull().default(1),
    titleTsv: tsvector('title_tsv').generatedAlwaysAs(sql`to_tsvector(fts_config, title)`),
    lastOpenedAt: ts('last_opened_at'),
    /** Marked as a favourite (shown in the Favourites tab); null = not a favourite. */
    favouritedAt: ts('favourited_at'),
    /** Document Intelligence extraction: pending → done | failed | not_applicable (resumed by the reaper). */
    intelStatus: text('intel_status').notNull().default('pending'),
    readyAt: ts('ready_at'),
    /** When a "documents ready" notification covered this document (OQ-15 batching); null = not yet. */
    readyNotifiedAt: ts('ready_notified_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    changeXid: xid8('change_xid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [
    unique('documents_id_user').on(t.id, t.userId),
    foreignKey({
      name: 'documents_suggested_category_fk',
      columns: [t.suggestedCategoryId, t.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('set null'), // column-list SET NULL is applied in the security migration
    // SHA-256 dedupe is per user (OQ-10); a document being deleted doesn't block re-upload.
    uniqueIndex('documents_user_sha256')
      .on(t.userId, t.sha256)
      .where(sql`status <> 'deleting'`),
    index('documents_feed').on(t.userId, t.createdAt.desc()),
    index('documents_sync').on(t.userId, t.changeXid),
    index('documents_title_tsv').using('gin', t.titleTsv),
    index('documents_inflight')
      .on(t.updatedAt)
      .where(sql`status IN ('uploading','processing','deleting')`),
    check('documents_sha256_len', sql`octet_length(${t.sha256}) = 32`),
    check('documents_filename_len', sql`char_length(${t.originalFilename}) <= 255`),
    check('documents_title_len', sql`char_length(${t.title}) BETWEEN 1 AND 200`),
    check('documents_title_source', sql`${t.titleSource} IN ('filename','ai','user')`),
    check('documents_file_type', sql`${t.fileType} IN ('pdf','docx','other')`),
    check('documents_size_positive', sql`${t.sizeBytes} > 0`),
    check('documents_page_count_positive', sql`${t.pageCount} > 0`),
    check('documents_status', sql`${t.status} IN ('uploading','processing','ready','failed','deleting')`),
    check('documents_stage', sql`${t.stage} IN ('upload','read','summarise','done')`),
    check('documents_failure_stage', sql`${t.failureStage} IN ('upload','read')`),
    check('documents_failed_has_stage', sql`(${t.status} = 'failed') = (${t.failureStage} IS NOT NULL)`),
    check('documents_summary_len', sql`char_length(${t.summary}) <= 400`),
    check('documents_key_points_array', sql`jsonb_typeof(${t.keyPoints}) = 'array'`),
    check('documents_example_questions_array', sql`jsonb_typeof(${t.exampleQuestions}) = 'array'`),
    check(
      'documents_summary_status',
      sql`${t.summaryStatus} IN ('pending','done','failed_retrying','not_applicable')`,
    ),
    check(
      'documents_index_status',
      sql`${t.indexStatus} IN ('pending','lexical','done','lexical_degraded','not_applicable')`,
    ),
    check('documents_suggestion_state', sql`${t.suggestionState} IN ('none','pending','accepted','skipped')`),
  ],
);

export const documentCategories = pgTable(
  'document_categories',
  {
    documentId: uuid('document_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'document_categories_pk', columns: [t.documentId, t.categoryId] }),
    foreignKey({
      name: 'document_categories_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'document_categories_category_fk',
      columns: [t.categoryId, t.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('cascade'),
    index('document_categories_category_idx').on(t.categoryId),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: citext('name').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('tags_user_name').on(t.userId, t.name),
    unique('tags_id_user').on(t.id, t.userId),
    check('tags_name_len', sql`char_length(${t.name}) BETWEEN 1 AND 40`),
  ],
);

export const documentTags = pgTable(
  'document_tags',
  {
    documentId: uuid('document_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    userId: uuid('user_id').notNull(),
    source: text('source').$type<'ai' | 'user'>().notNull(),
    confirmed: boolean('confirmed').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'document_tags_pk', columns: [t.documentId, t.tagId] }),
    foreignKey({
      name: 'document_tags_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'document_tags_tag_fk',
      columns: [t.tagId, t.userId],
      foreignColumns: [tags.id, tags.userId],
    }).onDelete('cascade'),
    index('document_tags_tag_idx').on(t.tagId),
    check('document_tags_source', sql`${t.source} IN ('ai','user')`),
    check('document_tags_user_confirmed', sql`${t.source} = 'ai' OR ${t.confirmed}`),
  ],
);

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').notNull(),
    documentId: uuid('document_id').notNull(),
    s3UploadId: text('s3_upload_id').notNull(),
    objectKey: text('object_key').notNull(),
    partSize: integer('part_size').notNull(),
    partCount: integer('part_count').notNull(),
    status: text('status').$type<'active' | 'completed' | 'aborted' | 'expired'>().notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    foreignKey({
      name: 'upload_sessions_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    uniqueIndex('upload_sessions_one_active')
      .on(t.documentId)
      .where(sql`status = 'active'`),
    index('upload_sessions_expiry')
      .on(t.expiresAt)
      .where(sql`status = 'active'`),
    check('upload_sessions_part_size', sql`${t.partSize} >= 5242880`),
    check('upload_sessions_part_count', sql`${t.partCount} BETWEEN 1 AND 10000`),
    check('upload_sessions_status', sql`${t.status} IN ('active','completed','aborted','expired')`),
  ],
);

export const documentPages = pgTable(
  'document_pages',
  {
    documentId: uuid('document_id').notNull(),
    pageNo: integer('page_no').notNull(),
    userId: uuid('user_id').notNull(),
    widthPt: real('width_pt').notNull(),
    heightPt: real('height_pt').notNull(),
    rotation: smallint('rotation').notNull().default(0),
    ocr: boolean('ocr').notNull().default(false),
    charCount: integer('char_count').notNull(),
    text: text('text').notNull(),
  },
  (t) => [
    primaryKey({ name: 'document_pages_pk', columns: [t.documentId, t.pageNo] }),
    foreignKey({
      name: 'document_pages_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    check('document_pages_page_no', sql`${t.pageNo} >= 1`),
    check('document_pages_rotation', sql`${t.rotation} IN (0,90,180,270)`),
  ],
);

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey(),
    documentId: uuid('document_id').notNull(),
    userId: uuid('user_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    pageFrom: integer('page_from').notNull(),
    startOffset: integer('start_offset').notNull(),
    pageTo: integer('page_to').notNull(),
    endOffset: integer('end_offset').notNull(),
    headingPath: text('heading_path')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    headingText: text('heading_text').notNull().default(''),
    text: text('text').notNull(),
    tokenCount: integer('token_count').notNull(),
    ftsConfig: regconfig('fts_config').notNull(),
    tsv: tsvector('tsv').generatedAlwaysAs(
      sql`setweight(to_tsvector(fts_config, heading_text), 'B') || setweight(to_tsvector(fts_config, text), 'C')`,
    ),
    embedding: halfvec('embedding', { dimensions: 1024 }), // filled in Stage 5; HNSW index added then
    embeddingVersion: smallint('embedding_version'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('chunks_document_ordinal').on(t.documentId, t.ordinal),
    foreignKey({
      name: 'chunks_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('chunks_user').on(t.userId),
    index('chunks_document').on(t.documentId),
    index('chunks_tsv').using('gin', t.tsv),
    check('chunks_pages_ordered', sql`${t.pageTo} >= ${t.pageFrom}`),
    check('chunks_token_count', sql`${t.tokenCount} > 0`),
    check('chunks_embedding_versioned', sql`(${t.embedding} IS NULL) = (${t.embeddingVersion} IS NULL)`),
  ],
);

/** Ingestion observability (stage, attempt, timing, sanitised error code). */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id'),
    queue: text('queue').notNull(),
    stage: text('stage').notNull(),
    attempt: integer('attempt').notNull().default(1),
    status: text('status').$type<'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'>().notNull(),
    bullJobId: text('bull_job_id'),
    errorCode: text('error_code'),
    errorDetail: text('error_detail'),
    queuedAt: ts('queued_at').notNull().defaultNow(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    durationMs: integer('duration_ms'),
  },
  (t) => [
    foreignKey({
      name: 'jobs_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('jobs_document_idx').on(t.documentId, t.queuedAt),
    check('jobs_status', sql`${t.status} IN ('queued','running','succeeded','failed','cancelled')`),
  ],
);
