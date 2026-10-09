-- Test server: extensions need the superuser (pgvector is not a trusted extension).
\connect docvault
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS unaccent;
