-- Hand-written (ADR-0007): RLS, grants and triggers for Document Intelligence (2026-10-08).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_facts', 'document_briefs', 'entities', 'document_entities'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_intel_status CHECK (intel_status IN ('pending','done','failed','not_applicable'));
--> statement-breakpoint
-- Documents with no text to read (kept as a file) have nothing to extract.
UPDATE documents SET intel_status = 'not_applicable' WHERE index_status = 'not_applicable';
--> statement-breakpoint
CREATE TRIGGER document_facts_updated BEFORE UPDATE ON document_facts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER document_briefs_updated BEFORE UPDATE ON document_briefs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- The app reads everything and records the owner's confirm/edit/dismiss on facts.
GRANT SELECT ON document_facts, document_briefs, entities, document_entities TO docvault_app;
--> statement-breakpoint
GRANT UPDATE (status, value_text, value_date, value_num, needs_review) ON document_facts TO docvault_app;
--> statement-breakpoint
-- The extraction job writes facts, briefs and entities.
GRANT SELECT, INSERT, UPDATE, DELETE ON document_facts, document_briefs, entities, document_entities TO docvault_worker;
