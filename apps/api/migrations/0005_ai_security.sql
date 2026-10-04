-- Hand-written (ADR-0007): RLS and grants for ai_usage (metering, no content — ADR-0009).
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON ai_usage USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
-- Append-only for the app and workers; the maintenance role prunes after 13 months.
GRANT SELECT, INSERT ON ai_usage TO docvault_app, docvault_worker;
GRANT SELECT, DELETE ON ai_usage TO docvault_maint;
