CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid,
	"fact_id" uuid,
	"title" text NOT NULL,
	"due_date" date NOT NULL,
	"lead_days" integer DEFAULT 0 NOT NULL,
	"notify_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"snoozed_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminders_status" CHECK ("reminders"."status" IN ('active','done','cancelled')),
	CONSTRAINT "reminders_lead" CHECK ("reminders"."lead_days" BETWEEN 0 AND 400),
	CONSTRAINT "reminders_title_len" CHECK (char_length("reminders"."title") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_fact_id_document_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."document_facts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_document_fk" FOREIGN KEY ("document_id","user_id") REFERENCES "public"."documents"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reminders_user_due" ON "reminders" USING btree ("user_id","due_date");