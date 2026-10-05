DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversations', 'messages', 'message_sources', 'feedback'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS owner ON %I', t);
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON conversations, messages, message_sources, feedback FROM docvault_app, docvault_worker, docvault_maint;
