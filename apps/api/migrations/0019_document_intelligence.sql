CREATE TABLE "document_briefs" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"extractor_version" integer NOT NULL,
	"stats" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_entities" (
	"document_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "document_entities_pk" PRIMARY KEY("document_id","entity_id","role")
);
--> statement-breakpoint
CREATE TABLE "document_facts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"type" text NOT NULL,
	"label" text NOT NULL,
	"value_text" text NOT NULL,
	"value_date" date,
	"value_num" double precision,
	"currency" text,
	"unit" text,
	"quote" text NOT NULL,
	"page" integer NOT NULL,
	"char_start" integer NOT NULL,
	"char_end" integer NOT NULL,
	"confidence" real NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'suggested' NOT NULL,
	"extractor_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_facts_kind" CHECK ("document_facts"."kind" IN ('date_event','amount','party','identifier','term','obligation','review_item')),
	CONSTRAINT "document_facts_status" CHECK ("document_facts"."status" IN ('suggested','confirmed','edited','dismissed')),
	CONSTRAINT "document_facts_offsets" CHECK ("document_facts"."page" >= 1 AND "document_facts"."char_start" >= 0 AND "document_facts"."char_end" > "document_facts"."char_start")
);
--> statement-breakpoint
CREATE TABLE "entities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalised" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entities_kind" CHECK ("entities"."kind" IN ('person','organisation'))
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "intel_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_briefs" ADD CONSTRAINT "document_briefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_briefs" ADD CONSTRAINT "document_briefs_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_entities" ADD CONSTRAINT "document_entities_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_entities" ADD CONSTRAINT "document_entities_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_facts" ADD CONSTRAINT "document_facts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_facts" ADD CONSTRAINT "document_facts_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_entities_entity" ON "document_entities" USING btree ("user_id","entity_id");--> statement-breakpoint
CREATE INDEX "document_facts_document" ON "document_facts" USING btree ("user_id","document_id");--> statement-breakpoint
CREATE INDEX "document_facts_date" ON "document_facts" USING btree ("user_id","type","value_date");--> statement-breakpoint
CREATE INDEX "document_facts_num" ON "document_facts" USING btree ("user_id","type","value_num");--> statement-breakpoint
CREATE UNIQUE INDEX "entities_user_normalised" ON "entities" USING btree ("user_id","normalised");