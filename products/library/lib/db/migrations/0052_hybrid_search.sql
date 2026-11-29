-- Library, 0052: hybrid search (ruling D6, 6 Nov 2026: hybrid search at launch, on pgvector, configurable and
-- optional; design §13.1). Self-contained: it references organisations, spaces and pages, and nothing another
-- track of the build phase adds.
--
-- What is here succeeds on any Postgres, with or without pgvector, and rewrites no row and writes none (every
-- column it adds is unset and every table it makes is empty; lib/rooms/migration-0044.int.test.ts holds every
-- migration after 0043 to that):
--
-- 1. `search_settings`: hybrid search on or off for the organisation, an admin's switch. With no row, an organisation
--    made after this migration ran is on (a fresh install's), and one that existed when it ran is off, so an upgrade
--    never switches it on: lib/search/hybrid-settings.ts compares `organisations.created_at` with this file's
--    `schema_migrations.applied_at`.
-- 2. `spaces.hybrid_search`: a space's managers keep its pages out of the embedder; unset is on (nothing is
--    embedded while the organisation's switch is off).
-- 3. `page_embeddings`: which version of each page its vectors are from, with which model and how many sections, so
--    the extractor embeds only what changed (lib/search/embed.ts). `chunks` is 0, and `model` NULL, for a page with
--    nothing to embed (no text, or a credential-flagged version, which is never sent to a model).
-- 4. `search_embed_status`: per organisation, the model the embedder last answered with (through Admin's gateway
--    the product never names one, so a model Admin routes to later is seen here and every page is embedded again),
--    and its last refusal, a code-shaped word (never a vendor's text), for the settings screen.
--
-- What needs pgvector is made by `library_vector_search_schema()` (5), never by a bare statement: the vectors table
-- `page_chunks` and its HNSW index. This migration calls it once; `scripts/db-migrate.mjs` calls it again after every
-- run, so the table appears on the first migrate after the extension arrives (the suite's Postgres image,
-- packages/postgres) and nothing is edited. It answers what it did, in one word:
--   'ready'        the extension and the table are there (made now, or already);
--   'unavailable'  this server has no pgvector to install: hybrid search says so, and keyword search is unchanged;
--   'no-rights'    pgvector is installable but this login may not create it. pgvector is not a trusted extension
--                  (its control file sets no `trusted`), so CREATE EXTENSION needs a superuser. Every Library stack's
--                  migrate login is the database's owner, which the postgres image makes a superuser (POSTGRES_USER);
--                  #2203's runtime login `library_app` never runs this. A database whose owner is not a superuser
--                  (the suite database plan §7.5) has it created once by the superuser before ownership is handed
--                  over; this then answers 'ready'.
--
-- The vector length is fixed at 1024: a model that gives fewer is padded with zeros (which keeps cosine distance),
-- one that shortens on request is asked for 1024, and a longer one is refused by the embedder with words saying so.

-- ── 1. The organisation's switch ────────────────────────────────────────────────────────────────

CREATE TABLE search_settings (
  organisation_id  text PRIMARY KEY REFERENCES organisations (id) ON DELETE CASCADE,
  hybrid_on        boolean NOT NULL,
  updated_by       text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ── 2. A space's managers' switch ───────────────────────────────────────────────────────────────

ALTER TABLE spaces ADD COLUMN hybrid_search boolean;

-- ── 3. What each page's vectors are from ────────────────────────────────────────────────────────

CREATE TABLE page_embeddings (
  page_id          text PRIMARY KEY,
  organisation_id  text NOT NULL,
  version          integer NOT NULL,
  model            text,
  chunks           integer NOT NULL CHECK (chunks >= 0),
  -- A page the embedder refused at this version (its own input, never a vendor outage), code-shaped.
  error            text,
  embedded_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  CHECK ((chunks = 0) = (model IS NULL))
);

-- ── 4. The embedder's model and last refusal ─────────────────────────────────────────────────────────

CREATE TABLE search_embed_status (
  organisation_id  text PRIMARY KEY REFERENCES organisations (id) ON DELETE CASCADE,
  model            text,
  error            text,
  error_at         timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ── 5. The vectors, wherever pgvector is ────────────────────────────────────────────────────────

CREATE FUNCTION library_vector_search_schema() RETURNS text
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
  RETURN 'ready';
END
$$;

SELECT library_vector_search_schema();
