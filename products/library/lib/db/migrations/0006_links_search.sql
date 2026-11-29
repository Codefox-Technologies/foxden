-- Library, 0006: links and search (docs/2026-10-30-library-design.md §7.3, §7.4, §7.5, §13.1, §15.4).
--
-- 1. `links` learns what each link names, so it can be resolved now and again later: the space it
--    points into (`target_space_id`: the page's own space for `[[Page]]`, the named space for
--    `[[space-slug:Page]]`, NULL for a prefix that names no space, such as `fennec:`), the title it
--    names (`target_title`, NULL for a markdown link to a page's URL, which names the page by id) and
--    the heading after `#` (`target_anchor`). The writer is lib/links/write.ts, from each new version
--    (the write path's `indexVersion`), so only a page's latest version's links are live.
-- 2. A page created, renamed or restored claims the links waiting for its title or an alias in its
--    space (`pages_index_trg`): links nobody could resolve, and links to a page in the trash. Under
--    the space's links lock (an advisory lock, `LINKS_LOCK` in lib/links/write.ts), held alone here
--    and shared by a version's indexing, so a link written as a page appears is resolved by one or
--    the other.
-- 3. `page_search`: one row per page, the text search reads (§13.1), its `document` a weighted
--    tsvector (title and aliases A, tags and headings B, the body D) kept by Postgres. The trigger
--    makes the row with the page and keeps its copies of it; a doc's version fills its text in the version's
--    transaction (lib/search/index.ts), and a file's extracted text arrives through
--    `indexFileVersion`. A search right after a save finds what it saved.
-- 4. `versions.channel` gains `rename`: the versions a rename makes when it rewrites links (§7.3).
--
-- What a reader may see of any of it is decided at read time, through `readableSpace` (§7.5): an
-- index row is a fact about two pages, never something to show.

ALTER TABLE versions DROP CONSTRAINT versions_channel_check;
ALTER TABLE versions ADD CONSTRAINT versions_channel_check
  CHECK (channel IN ('editor','mcp','import','sync','restore','proposal','rename'));

-- ---------------------------------------------------------------------------------------------
-- Links

ALTER TABLE links ADD COLUMN target_space_id text;
ALTER TABLE links ADD COLUMN target_title text;
ALTER TABLE links ADD COLUMN target_anchor text;
ALTER TABLE links
  ADD CONSTRAINT links_target_space_fk FOREIGN KEY (organisation_id, target_space_id) REFERENCES spaces (organisation_id, id);

-- Replaced: a title is looked up within the space it names, never across the organisation.
DROP INDEX links_unresolved_idx;
CREATE INDEX links_title_idx ON links (organisation_id, target_space_id, lower(target_title)) WHERE target_title IS NOT NULL;

-- Lower-cased, for matching a title against a page's aliases with an index.
CREATE FUNCTION library_lower_all(text[]) RETURNS text[] AS $$
  SELECT coalesce(array_agg(lower(a)), '{}') FROM unnest($1) AS a
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;
CREATE INDEX pages_aliases_idx ON pages USING gin (library_lower_all(aliases)) WHERE aliases <> '{}';

-- ---------------------------------------------------------------------------------------------
-- Search

-- PL/pgSQL so they are never inlined: array_to_string is only stable, and a generated column wants
-- immutable all the way down. Each part is capped well under a tsvector's 1 MB limit (300,000
-- characters of the worst text make about 600 KB), so no doc, however strange, fails its save.
CREATE FUNCTION library_title_document(title text, aliases text[]) RETURNS tsvector AS $$
BEGIN
  RETURN setweight(to_tsvector('english', title), 'A')
      || setweight(to_tsvector('english', left(array_to_string(aliases, ' '), 10000)), 'A');
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;

CREATE FUNCTION library_search_document(title text, aliases text[], tags text[], headings text, body text) RETURNS tsvector AS $$
BEGIN
  RETURN library_title_document(title, aliases)
      || setweight(to_tsvector('english', left(array_to_string(tags, ' '), 2000)), 'B')
      || setweight(to_tsvector('english', left(headings, 20000)), 'B')
      || setweight(to_tsvector('english', left(body, 300000)), 'D');
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;

-- The page's own columns a search filters on (space, kind, whether it is in the trash, title,
-- aliases) are copies, kept by the trigger below, so a search never joins `pages` until it has its
-- best few: at 50,000 pages, that join was most of a common word's cost. The rest is the latest
-- version's: a doc's headings, frontmatter tags and text, or a file's extracted text. `changed_at`
-- starts as the page's creation and moves with each version indexed; `author_ids` is everyone who
-- wrote any version, as of the last one indexed. `unsearchable` is why a file's
-- text could not be read (W7's `file_texts.reason`), NULL otherwise. `title_document` is the title
-- and aliases alone, small enough to stay in the row, so telling a title match from a text match
-- never reads the whole `document`.
CREATE TABLE page_search (
  page_id          text PRIMARY KEY,
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  kind             text NOT NULL,
  trashed          boolean NOT NULL DEFAULT false,
  title            text NOT NULL,
  aliases          text[] NOT NULL DEFAULT '{}',
  version          integer,
  changed_at       timestamptz NOT NULL,
  author_ids       text[] NOT NULL DEFAULT '{}',
  tags             text[] NOT NULL DEFAULT '{}',
  headings         text NOT NULL DEFAULT '',
  body             text NOT NULL DEFAULT '',
  unsearchable     text,
  title_document   tsvector NOT NULL GENERATED ALWAYS AS (library_title_document(title, aliases)) STORED,
  document         tsvector NOT NULL GENERATED ALWAYS AS (library_search_document(title, aliases, tags, headings, body)) STORED,
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX page_search_document_idx ON page_search USING gin (document);
CREATE INDEX page_search_tags_idx ON page_search USING gin (tags) WHERE tags <> '{}';
CREATE INDEX page_search_unsearchable_idx ON page_search (organisation_id) WHERE unsearchable IS NOT NULL;

CREATE FUNCTION pages_index() RETURNS trigger AS $$
BEGIN
  INSERT INTO page_search (page_id, organisation_id, space_id, kind, trashed, title, aliases, changed_at)
  VALUES (NEW.id, NEW.organisation_id, NEW.space_id, NEW.kind, NEW.trashed_at IS NOT NULL, NEW.title, NEW.aliases, NEW.created_at)
  ON CONFLICT (page_id) DO UPDATE
    SET space_id = EXCLUDED.space_id, trashed = EXCLUDED.trashed, title = EXCLUDED.title, aliases = EXCLUDED.aliases;
  IF NEW.trashed_at IS NULL AND (TG_OP = 'INSERT' OR OLD.trashed_at IS NOT NULL
      OR ROW(NEW.title, NEW.aliases, NEW.space_id) IS DISTINCT FROM ROW(OLD.title, OLD.aliases, OLD.space_id)) THEN
    PERFORM pg_advisory_xact_lock(874233911, hashtext(NEW.space_id));
    UPDATE links l SET to_page_id = NEW.id
     WHERE l.organisation_id = NEW.organisation_id
       AND l.target_space_id = NEW.space_id
       AND l.target_title IS NOT NULL
       AND lower(l.target_title) = ANY (lower(NEW.title) || library_lower_all(NEW.aliases))
       AND l.to_page_id IS DISTINCT FROM NEW.id
       AND (l.to_page_id IS NULL OR EXISTS (SELECT 1 FROM pages t WHERE t.id = l.to_page_id AND t.trashed_at IS NOT NULL));
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER pages_index_trg AFTER INSERT OR UPDATE OF title, aliases, trashed_at, space_id ON pages
  FOR EACH ROW EXECUTE FUNCTION pages_index();

-- Every page there is already: its title now, and its latest version's markdown as written until
-- the page is next saved (lib/search/index.ts renders it to text then).
INSERT INTO page_search (page_id, organisation_id, space_id, kind, trashed, title, aliases, version, changed_at, author_ids, body)
SELECT p.id, p.organisation_id, p.space_id, p.kind, p.trashed_at IS NOT NULL, p.title, p.aliases, v.number, coalesce(v.created_at, p.created_at),
       (SELECT coalesce(array_agg(DISTINCT a), '{}') FROM versions w, unnest(w.author_ids) AS a WHERE w.page_id = p.id), coalesce(v.markdown, '')
  FROM pages p
  LEFT JOIN LATERAL (SELECT number, created_at, markdown FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true;
