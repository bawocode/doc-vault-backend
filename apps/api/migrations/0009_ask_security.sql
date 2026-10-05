-- Hand-written (ADR-0007): RLS and grants for Ask history (Stage 6).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversations', 'messages', 'message_sources', 'feedback'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversations, messages, message_sources TO docvault_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON feedback TO docvault_app;
--> statement-breakpoint
-- Workers scrub citations when a cited document is purged (ASK-14, data-flows §11).
GRANT SELECT, UPDATE ON messages TO docvault_worker;
--> statement-breakpoint
GRANT SELECT ON message_sources TO docvault_worker;
--> statement-breakpoint
-- Maintenance prunes feedback after 90 days (database-design §3).
GRANT SELECT, DELETE ON feedback TO docvault_maint;
