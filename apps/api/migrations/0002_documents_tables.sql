CREATE TABLE "chunks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"page_from" integer NOT NULL,
	"start_offset" integer NOT NULL,
	"page_to" integer NOT NULL,
	"end_offset" integer NOT NULL,
	"heading_path" text[] DEFAULT '{}'::text[] NOT NULL,
	"heading_text" text DEFAULT '' NOT NULL,
	"text" text NOT NULL,
	"token_count" integer NOT NULL,
	"fts_config" "regconfig" NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector(fts_config, heading_text), 'B') || setweight(to_tsvector(fts_config, text), 'C')) STORED,
	"embedding" halfvec(1024),
	"embedding_version" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chunks_document_ordinal" UNIQUE("document_id","ordinal"),
	CONSTRAINT "chunks_pages_ordered" CHECK ("chunks"."page_to" >= "chunks"."page_from"),
	CONSTRAINT "chunks_token_count" CHECK ("chunks"."token_count" > 0),
	CONSTRAINT "chunks_embedding_versioned" CHECK (("chunks"."embedding" IS NULL) = ("chunks"."embedding_version" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "document_categories" (
	"document_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_categories_pk" PRIMARY KEY("document_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "document_pages" (
	"document_id" uuid NOT NULL,
	"page_no" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"width_pt" real NOT NULL,
	"height_pt" real NOT NULL,
	"rotation" smallint DEFAULT 0 NOT NULL,
	"ocr" boolean DEFAULT false NOT NULL,
	"char_count" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "document_pages_pk" PRIMARY KEY("document_id","page_no"),
	CONSTRAINT "document_pages_page_no" CHECK ("document_pages"."page_no" >= 1),
	CONSTRAINT "document_pages_rotation" CHECK ("document_pages"."rotation" IN (0,90,180,270))
);
--> statement-breakpoint
CREATE TABLE "document_tags" (
	"document_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"confirmed" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_tags_pk" PRIMARY KEY("document_id","tag_id"),
	CONSTRAINT "document_tags_source" CHECK ("document_tags"."source" IN ('ai','user')),
	CONSTRAINT "document_tags_user_confirmed" CHECK ("document_tags"."source" = 'ai' OR "document_tags"."confirmed")
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sha256" "bytea" NOT NULL,
	"original_filename" text NOT NULL,
	"title" text NOT NULL,
	"title_source" text DEFAULT 'filename' NOT NULL,
	"file_type" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"page_count" integer,
	"language" text,
	"fts_config" "regconfig" DEFAULT 'simple'::regconfig NOT NULL,
	"status" text NOT NULL,
	"stage" text NOT NULL,
	"failure_stage" text,
	"failure_code" text,
	"ocr" boolean DEFAULT false NOT NULL,
	"ocr_pages" integer DEFAULT 0 NOT NULL,
	"summary" text,
	"key_points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doc_type" text,
	"example_questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary_status" text DEFAULT 'pending' NOT NULL,
	"index_status" text DEFAULT 'pending' NOT NULL,
	"user_edited" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"suggestion_state" text DEFAULT 'none' NOT NULL,
	"suggested_category_id" uuid,
	"suggested_category_name" text,
	"doc_vector" halfvec(1024),
	"doc_vector_version" smallint,
	"blob_key" text NOT NULL,
	"rendition_key" text,
	"layout_key" text,
	"thumb_keys" jsonb,
	"pipeline_version" smallint DEFAULT 1 NOT NULL,
	"title_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector(fts_config, title)) STORED,
	"last_opened_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"change_xid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "documents_id_user" UNIQUE("id","user_id"),
	CONSTRAINT "documents_sha256_len" CHECK (octet_length("documents"."sha256") = 32),
	CONSTRAINT "documents_filename_len" CHECK (char_length("documents"."original_filename") <= 255),
	CONSTRAINT "documents_title_len" CHECK (char_length("documents"."title") BETWEEN 1 AND 200),
	CONSTRAINT "documents_title_source" CHECK ("documents"."title_source" IN ('filename','ai','user')),
	CONSTRAINT "documents_file_type" CHECK ("documents"."file_type" IN ('pdf','docx','other')),
	CONSTRAINT "documents_size_positive" CHECK ("documents"."size_bytes" > 0),
	CONSTRAINT "documents_page_count_positive" CHECK ("documents"."page_count" > 0),
	CONSTRAINT "documents_status" CHECK ("documents"."status" IN ('uploading','processing','ready','failed','deleting')),
	CONSTRAINT "documents_stage" CHECK ("documents"."stage" IN ('upload','read','summarise','done')),
	CONSTRAINT "documents_failure_stage" CHECK ("documents"."failure_stage" IN ('upload','read')),
	CONSTRAINT "documents_failed_has_stage" CHECK (("documents"."status" = 'failed') = ("documents"."failure_stage" IS NOT NULL)),
	CONSTRAINT "documents_summary_len" CHECK (char_length("documents"."summary") <= 400),
	CONSTRAINT "documents_key_points_array" CHECK (jsonb_typeof("documents"."key_points") = 'array'),
	CONSTRAINT "documents_example_questions_array" CHECK (jsonb_typeof("documents"."example_questions") = 'array'),
	CONSTRAINT "documents_summary_status" CHECK ("documents"."summary_status" IN ('pending','done','failed_retrying','not_applicable')),
	CONSTRAINT "documents_index_status" CHECK ("documents"."index_status" IN ('pending','lexical','done','lexical_degraded','not_applicable')),
	CONSTRAINT "documents_suggestion_state" CHECK ("documents"."suggestion_state" IN ('none','pending','accepted','skipped'))
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid,
	"queue" text NOT NULL,
	"stage" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"bull_job_id" text,
	"error_code" text,
	"error_detail" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	CONSTRAINT "jobs_status" CHECK ("jobs"."status" IN ('queued','running','succeeded','failed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" "citext" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_user_name" UNIQUE("user_id","name"),
	CONSTRAINT "tags_id_user" UNIQUE("id","user_id"),
	CONSTRAINT "tags_name_len" CHECK (char_length("tags"."name") BETWEEN 1 AND 40)
);
--> statement-breakpoint
CREATE TABLE "upload_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"s3_upload_id" text NOT NULL,
	"object_key" text NOT NULL,
	"part_size" integer NOT NULL,
	"part_count" integer NOT NULL,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "upload_sessions_part_size" CHECK ("upload_sessions"."part_size" >= 5242880),
	CONSTRAINT "upload_sessions_part_count" CHECK ("upload_sessions"."part_count" BETWEEN 1 AND 10000),
	CONSTRAINT "upload_sessions_status" CHECK ("upload_sessions"."status" IN ('active','completed','aborted','expired'))
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_categories" ADD CONSTRAINT "document_categories_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_categories" ADD CONSTRAINT "document_categories_category_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "public"."categories"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_pages" ADD CONSTRAINT "document_pages_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_tags" ADD CONSTRAINT "document_tags_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_tags" ADD CONSTRAINT "document_tags_tag_fk" FOREIGN KEY ("tag_id","user_id") REFERENCES "public"."tags"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_suggested_category_fk" FOREIGN KEY ("suggested_category_id","user_id") REFERENCES "public"."categories"("id","user_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chunks_user" ON "chunks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "chunks_document" ON "chunks" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "chunks_tsv" ON "chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "document_categories_category_idx" ON "document_categories" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "document_tags_tag_idx" ON "document_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_user_sha256" ON "documents" USING btree ("user_id","sha256") WHERE status <> 'deleting';--> statement-breakpoint
CREATE INDEX "documents_feed" ON "documents" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "documents_sync" ON "documents" USING btree ("user_id","change_xid");--> statement-breakpoint
CREATE INDEX "documents_title_tsv" ON "documents" USING gin ("title_tsv");--> statement-breakpoint
CREATE INDEX "documents_inflight" ON "documents" USING btree ("updated_at") WHERE status IN ('uploading','processing','deleting');--> statement-breakpoint
CREATE INDEX "jobs_document_idx" ON "jobs" USING btree ("document_id","queued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "upload_sessions_one_active" ON "upload_sessions" USING btree ("document_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "upload_sessions_expiry" ON "upload_sessions" USING btree ("expires_at") WHERE status = 'active';