DROP POLICY IF EXISTS owner ON research_runs;
DROP POLICY IF EXISTS owner ON research_sources;
DROP POLICY IF EXISTS owner ON research_notes;
REVOKE ALL ON research_runs, research_sources, research_notes FROM docvault_app, docvault_worker;
