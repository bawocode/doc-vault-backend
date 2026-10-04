REVOKE ALL ON ai_usage FROM docvault_app, docvault_worker, docvault_maint;
DROP POLICY IF EXISTS owner ON ai_usage;
ALTER TABLE ai_usage NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_usage DISABLE ROW LEVEL SECURITY;
