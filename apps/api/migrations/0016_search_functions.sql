-- Keyword search that can use its GIN indexes under RLS (Stage 11 load test).
-- The full-text match operator (@@) is not LEAKPROOF, so with row-level security on, Postgres must apply
-- the policy before the match and cannot use chunks_tsv / documents_title_tsv: every search scanned all
-- of the user's chunks. These functions run as docvault_auth (BYPASSRLS) and restrict to the caller
-- themselves: the user comes only from app_user_id() (the transaction's RLS context), never a parameter.
CREATE FUNCTION search_chunk_hits(p_cfg regconfig, p_query text)
RETURNS TABLE (document_id uuid, chunk_id uuid, rank real, phrase boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT c.document_id, c.id, ts_rank_cd(c.tsv, websearch_to_tsquery(p_cfg, p_query)),
         c.tsv @@ phraseto_tsquery(p_cfg, p_query)
  FROM chunks c
  WHERE app_user_id() IS NOT NULL AND c.user_id = app_user_id() AND c.fts_config = p_cfg
    AND numnode(websearch_to_tsquery(p_cfg, p_query)) > 0
    AND c.tsv @@ websearch_to_tsquery(p_cfg, p_query)
$$;

CREATE FUNCTION search_title_hits(p_cfg regconfig, p_query text)
RETURNS TABLE (document_id uuid, rank real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT d.id, ts_rank_cd(d.title_tsv, websearch_to_tsquery(p_cfg, p_query))
  FROM documents d
  WHERE app_user_id() IS NOT NULL AND d.user_id = app_user_id() AND d.fts_config = p_cfg
    AND numnode(websearch_to_tsquery(p_cfg, p_query)) > 0
    AND d.title_tsv @@ websearch_to_tsquery(p_cfg, p_query)
$$;

GRANT SELECT (id, document_id, user_id, fts_config, tsv) ON chunks TO docvault_auth;
GRANT SELECT (id, user_id, fts_config, title_tsv) ON documents TO docvault_auth;
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION search_chunk_hits(regconfig, text) OWNER TO docvault_auth;
ALTER FUNCTION search_title_hits(regconfig, text) OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION search_chunk_hits(regconfig, text), search_title_hits(regconfig, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_chunk_hits(regconfig, text), search_title_hits(regconfig, text) TO docvault_app, docvault_worker;
