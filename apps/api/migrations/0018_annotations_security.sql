-- Hand-written (ADR-0007): RLS and grants for highlights (owner only, like every user table).
ALTER TABLE highlights ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE highlights FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY owner ON highlights USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE TRIGGER highlights_updated BEFORE UPDATE ON highlights FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON highlights TO docvault_app;
--> statement-breakpoint
-- The export job reads them; purges remove them through the document and user cascades.
GRANT SELECT ON highlights TO docvault_worker;
