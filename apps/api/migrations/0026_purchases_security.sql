-- Hand-written (ADR-0007): purchases are the owner's only. The unique token index still applies across
-- accounts, so a token already linked to another account can't be linked again (409 at the API).
ALTER TABLE purchases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE purchases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY owner ON purchases USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE TRIGGER purchases_updated BEFORE UPDATE ON purchases FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON purchases TO docvault_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON purchases TO docvault_maint;
--> statement-breakpoint
ALTER TABLE users ADD CONSTRAINT users_plan CHECK (plan IN ('free', 'premium'));
