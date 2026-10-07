CREATE TABLE "highlights" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"page" integer NOT NULL,
	"start_offset" integer NOT NULL,
	"end_offset" integer NOT NULL,
	"text" text NOT NULL,
	"color" text DEFAULT 'yellow' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "highlights_range" CHECK ("highlights"."page" >= 1 AND "highlights"."start_offset" >= 0 AND "highlights"."end_offset" > "highlights"."start_offset"),
	CONSTRAINT "highlights_text_len" CHECK (char_length("highlights"."text") BETWEEN 1 AND 2000),
	CONSTRAINT "highlights_note_len" CHECK ("highlights"."note" IS NULL OR char_length("highlights"."note") <= 5000),
	CONSTRAINT "highlights_color" CHECK ("highlights"."color" IN ('yellow', 'green', 'blue', 'pink', 'purple'))
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "favourited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "highlights_document" ON "highlights" USING btree ("user_id","document_id","page");