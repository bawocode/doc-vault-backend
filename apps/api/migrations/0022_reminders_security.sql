-- Hand-written (ADR-0007): reminders are the owner's only (decision 2026-10-08: on the server).
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY owner ON reminders USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE TRIGGER reminders_updated BEFORE UPDATE ON reminders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON reminders TO docvault_app;
--> statement-breakpoint
GRANT SELECT ON reminders TO docvault_worker;
