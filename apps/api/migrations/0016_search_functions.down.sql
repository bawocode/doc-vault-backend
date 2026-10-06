DROP FUNCTION IF EXISTS search_chunk_hits(regconfig, text);
DROP FUNCTION IF EXISTS search_title_hits(regconfig, text);
REVOKE SELECT (id, document_id, user_id, fts_config, tsv) ON chunks FROM docvault_auth;
REVOKE SELECT (id, user_id, fts_config, title_tsv) ON documents FROM docvault_auth;
