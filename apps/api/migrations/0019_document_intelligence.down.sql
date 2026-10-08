DROP TABLE IF EXISTS document_entities;
DROP TABLE IF EXISTS entities;
DROP TABLE IF EXISTS document_briefs;
DROP TABLE IF EXISTS document_facts;
ALTER TABLE documents DROP COLUMN IF EXISTS intel_status;
