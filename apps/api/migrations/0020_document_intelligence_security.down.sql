DROP TRIGGER IF EXISTS document_facts_updated ON document_facts;
DROP TRIGGER IF EXISTS document_briefs_updated ON document_briefs;
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_intel_status;
DROP POLICY IF EXISTS owner ON document_facts;
DROP POLICY IF EXISTS owner ON document_briefs;
DROP POLICY IF EXISTS owner ON entities;
DROP POLICY IF EXISTS owner ON document_entities;
REVOKE ALL ON document_facts, document_briefs, entities, document_entities FROM docvault_app, docvault_worker;
