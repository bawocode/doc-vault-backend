CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"product_id" text NOT NULL,
	"purchase_token" text NOT NULL,
	"order_id" text,
	"state" text NOT NULL,
	"purchased_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchases_platform" CHECK ("purchases"."platform" IN ('google_play')),
	CONSTRAINT "purchases_state" CHECK ("purchases"."state" IN ('purchased','pending','refunded','revoked'))
);
--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchases_token" ON "purchases" USING btree ("platform","purchase_token");--> statement-breakpoint
CREATE INDEX "purchases_user" ON "purchases" USING btree ("user_id");