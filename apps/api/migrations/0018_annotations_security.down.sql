DROP TRIGGER IF EXISTS highlights_updated ON highlights;
DROP POLICY IF EXISTS owner ON highlights;
REVOKE ALL ON highlights FROM docvault_app, docvault_worker;
