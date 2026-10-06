-- Hand-written (ADR-0007): RLS and grants for Research (Stage 10).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['research_runs', 'research_sources', 'research_notes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON research_runs, research_notes TO docvault_app;
--> statement-breakpoint
GRANT SELECT ON research_sources TO docvault_app;
--> statement-breakpoint
-- The research job writes each step's output and the sources; the purge scrubs citations (ASK-14).
GRANT SELECT, UPDATE ON research_runs TO docvault_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON research_sources TO docvault_worker;
--> statement-breakpoint
GRANT SELECT, UPDATE ON research_notes TO docvault_worker;
