CREATE TABLE "research_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"research_id" uuid NOT NULL,
	"title" text NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || coalesce(body, ''))) STORED,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_notes_title_len" CHECK (char_length("research_notes"."title") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE TABLE "research_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"question" text NOT NULL,
	"scope_type" text DEFAULT 'all' NOT NULL,
	"scope_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"conversation_id" uuid,
	"source_message_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"step" text DEFAULT 'decompose' NOT NULL,
	"sub_questions" jsonb,
	"passages" jsonb,
	"sections" jsonb,
	"synthesis" jsonb,
	"background" boolean DEFAULT false NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"eta_seconds" integer,
	"error_code" text,
	"report_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "research_runs_status" CHECK ("research_runs"."status" IN ('queued','decomposing','retrieving','writing','verifying','complete','failed','cancelled')),
	CONSTRAINT "research_runs_step" CHECK ("research_runs"."step" IN ('decompose','retrieve','write','verify')),
	CONSTRAINT "research_runs_scope_type" CHECK ("research_runs"."scope_type" IN ('all','category','document','documents')),
	CONSTRAINT "research_runs_question_len" CHECK (char_length("research_runs"."question") BETWEEN 1 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "research_sources" (
	"research_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"passages" integer NOT NULL,
	CONSTRAINT "research_sources_pk" PRIMARY KEY("research_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "research_notes" ADD CONSTRAINT "research_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_notes" ADD CONSTRAINT "research_notes_run_fk" FOREIGN KEY ("research_id") REFERENCES "public"."research_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_runs" ADD CONSTRAINT "research_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_sources" ADD CONSTRAINT "research_sources_run_fk" FOREIGN KEY ("research_id") REFERENCES "public"."research_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_sources" ADD CONSTRAINT "research_sources_document_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "research_notes_run" ON "research_notes" USING btree ("research_id");--> statement-breakpoint
CREATE INDEX "research_notes_user_created" ON "research_notes" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "research_notes_tsv" ON "research_notes" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "research_runs_user_created" ON "research_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "research_sources_document" ON "research_sources" USING btree ("document_id");