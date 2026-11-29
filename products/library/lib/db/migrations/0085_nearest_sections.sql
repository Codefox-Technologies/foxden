-- Library, 0085: the nearest sections by the index (H18's related pages, lib/search/related.ts). Adds one function
-- beside the vectors table; no row is written and no table changes.
--
-- A write's related pages read the organisation's sections nearest the page's one vector first, and only then apply
-- every access check, in the same statement. For a look of more than a couple of hundred sections the planner would
-- rather measure every section and sort them than walk the HNSW index: it cannot see that each vector is read out of
-- line, so it costs that at almost nothing (measured on 13,500 sections: a quarter of a second, against 25 ms for the
-- index). `library_nearest_sections` is that one step with no sort to choose, so it walks the index. Its own
-- `SET enable_sort = off` holds only while it runs, so the checks around it are planned as ever: set for the whole
-- statement instead, it bent the outer plan and lifted its cost past `jit_above_cost` (a second of compiling, measured).
--
-- It takes a `vector`, so it exists only where pgvector does: `library_vector_search_schema()` (0052) makes it beside
-- the vectors table. The function is replaced here with 0052's body and the new one, and run once;
-- `scripts/db-migrate.mjs` runs it after every migrate, as before, so a box that gains pgvector later gets both.

CREATE OR REPLACE FUNCTION library_vector_search_schema() RETURNS text
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
      RETURN 'unavailable';
    END IF;
    BEGIN
      CREATE EXTENSION vector;
    EXCEPTION WHEN insufficient_privilege THEN
      RETURN 'no-rights';
    END;
  END IF;
  -- Each section of a page's indexed version (lib/search/chunks.ts): where it sits, a short excerpt for a snippet,
  -- the hash of what was embedded (a section that did not change keeps its vector), the model, and the vector.
  -- Removed with its page; a purge removes a page's rows and the extractor embeds what the purge left.
  EXECUTE $ddl$
    CREATE TABLE IF NOT EXISTS page_chunks (
      page_id          text NOT NULL,
      organisation_id  text NOT NULL,
      ordinal          integer NOT NULL CHECK (ordinal >= 0),
      heading          text NOT NULL DEFAULT '',
      excerpt          text NOT NULL,
      text_hash        text NOT NULL,
      model            text NOT NULL,
      embedding        vector(1024) NOT NULL,
      PRIMARY KEY (page_id, ordinal),
      FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
    )
  $ddl$;
  EXECUTE 'CREATE INDEX IF NOT EXISTS page_chunks_embedding_idx ON page_chunks USING hnsw (embedding vector_cosine_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS page_chunks_model_idx ON page_chunks (organisation_id, model)';
  -- 0085: the `n` sections of the organisation's, under one model, nearest `near`, leaving out `leave_out`'s pages,
  -- nearest first, by the index. It checks no access: its caller does, around it, in the same statement.
  EXECUTE $ddl$
    CREATE OR REPLACE FUNCTION library_nearest_sections(org text, for_model text, near vector, leave_out text[], n integer)
    RETURNS TABLE (page_id text, distance double precision, excerpt text, heading text)
    LANGUAGE sql STABLE SET search_path = public SET enable_sort = off AS $fn$
      SELECT c.page_id, c.embedding <=> near, c.excerpt, c.heading
        FROM page_chunks c
       WHERE c.organisation_id = org AND c.model = for_model AND c.page_id <> ALL (leave_out)
       ORDER BY c.embedding <=> near
       LIMIT n
    $fn$
  $ddl$;
  RETURN 'ready';
END
$$;

SELECT library_vector_search_schema();
