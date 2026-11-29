-- Library, 0056: the changes feed (the agent build, release 3 §7 item 5; lib/changes/feed.ts, MCP's `changes`).
-- Additive: a new table, a sequence and three triggers. No row is rewritten and nothing earlier is copied in: the feed
-- starts from the first call that asks for it.
--
-- One row per change a reader may be told about: a version made (`created` for a page's first, `edited` after), and a
-- page renamed, moved (to another parent or another space), trashed or restored. Triggers on `versions` and `pages`
-- write them, so every path that changes a page (the screens, MCP, imports, mirrors, a revert, the trash) is in the
-- feed without remembering to be. A version names its own authors, channel and AI session; a page change names
-- whoever its transaction said it was (`library.change_by`, `library.change_via`, `library.change_session`, set
-- local by lib/changes/by.ts; how, unsaid, from who it was), and nobody when Library made it itself (a mirror's
-- sync, an import).
--
-- Why not the outbox's `library.version.created`: a job is leased once and deleted after it is done
-- (`LIBRARY_OUTBOX_RETENTION_DAYS`), and only versions make one; a rename, a move or a trash makes none.
-- Why not `created_at`: an import keeps its versions' old times, and now() is when a transaction began, so a long
-- save commits "in the past", behind a cursor that has already passed that time.
--
-- `pos` is the feed's order, given at commit: a deferred trigger takes a lock per organisation and numbers the
-- transaction's rows, and the lock is let go only once the commit is visible (Postgres ends a transaction in the
-- process array before it releases its locks). So the next transaction to number rows commits after this one, and a
-- reader that has seen `pos` N of an organisation has seen every row of it below N: two changes committed in the
-- same instant each get their own place, in the order they were made, and nothing is ever behind a cursor.

CREATE SEQUENCE page_changes_pos;

CREATE TABLE page_changes (
  seq             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organisation_id text NOT NULL,
  -- NULL only until its transaction commits.
  pos             bigint,
  page_id         text NOT NULL,
  -- Where the page was when it changed: a reader must be able to read it too.
  space_id        text NOT NULL,
  change          text NOT NULL CHECK (change IN ('created', 'edited', 'renamed', 'moved', 'trashed', 'restored')),
  version_id      text,
  version         integer,
  -- A version's authors; a page change's one actor, or none.
  actor_ids       text[] NOT NULL DEFAULT '{}',
  -- A version's channel; for a page change what its writer said (`editor`, `mcp`), or NULL.
  channel         text,
  mcp_session_id  text,
  -- A doc's characters, a file's or an artifact's bytes, now and in the version before; lines added and taken out
  -- (counted as a multiset, NULL past `200000` characters a side or for a file).
  size            bigint,
  size_before     bigint,
  lines_added     integer,
  lines_removed   integer,
  -- A move between spaces: the space it left.
  from_space_id   text,
  -- A rename's titles (`from`, `to`), a move's parents (`from_parent_id`, `to_parent_id`).
  detail          jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- A version's change has its version, and only a version's does (both sides are booleans, never NULL).
  CHECK ((change IN ('created', 'edited')) = (version_id IS NOT NULL AND version IS NOT NULL)),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  -- A version a purge or a move without its history deletes takes its row with it.
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX page_changes_feed_idx ON page_changes (organisation_id, pos) WHERE pos IS NOT NULL;
CREATE INDEX page_changes_page_idx ON page_changes (organisation_id, page_id);
CREATE INDEX page_changes_version_idx ON page_changes (organisation_id, version_id) WHERE version_id IS NOT NULL;

-- At commit: number this transaction's rows, after every transaction of the organisation that numbered before it.
CREATE FUNCTION page_changes_number() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(874233918, hashtext(NEW.organisation_id));
  UPDATE page_changes SET pos = nextval('page_changes_pos') WHERE seq = NEW.seq AND pos IS NULL;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER page_changes_number_trg AFTER INSERT ON page_changes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION page_changes_number();

-- A version made: the page's first is its creation. Its size beside the version before it, and the lines it added
-- and took out, so a reader knows how much changed before asking for the diff.
CREATE FUNCTION versions_change() RETURNS trigger AS $$
DECLARE
  at_space   text;
  had_before boolean := false;
  md_before  text;
  hash_before text;
  now_size   bigint;
  was_size   bigint;
  added      integer;
  removed    integer;
BEGIN
  SELECT space_id INTO at_space FROM pages WHERE id = NEW.page_id;
  SELECT true, v.markdown, v.blob_hash INTO had_before, md_before, hash_before
    FROM versions v WHERE v.page_id = NEW.page_id AND v.number < NEW.number ORDER BY v.number DESC LIMIT 1;
  had_before := coalesce(had_before, false);
  IF NEW.markdown IS NOT NULL THEN
    now_size := char_length(NEW.markdown);
  ELSIF NEW.blob_hash IS NOT NULL THEN
    SELECT size INTO now_size FROM blobs WHERE hash = NEW.blob_hash;
  END IF;
  IF md_before IS NOT NULL THEN
    was_size := char_length(md_before);
  ELSIF hash_before IS NOT NULL THEN
    SELECT size INTO was_size FROM blobs WHERE hash = hash_before;
  END IF;
  IF NEW.markdown IS NOT NULL AND (NOT had_before OR md_before IS NOT NULL)
     AND now_size <= 200000 AND coalesce(was_size, 0) <= 200000 THEN
    SELECT count(*) INTO added FROM (
      SELECT unnest(string_to_array(NEW.markdown, E'\n')) EXCEPT ALL SELECT unnest(string_to_array(coalesce(md_before, ''), E'\n'))) a;
    SELECT count(*) INTO removed FROM (
      SELECT unnest(string_to_array(coalesce(md_before, ''), E'\n')) EXCEPT ALL SELECT unnest(string_to_array(NEW.markdown, E'\n'))) r;
  END IF;
  INSERT INTO page_changes (organisation_id, page_id, space_id, change, version_id, version, actor_ids, channel, mcp_session_id,
                            size, size_before, lines_added, lines_removed)
  VALUES (NEW.organisation_id, NEW.page_id, at_space, CASE WHEN had_before THEN 'edited' ELSE 'created' END, NEW.id, NEW.number,
          NEW.author_ids, NEW.channel, NEW.mcp_session_id, now_size, CASE WHEN had_before THEN was_size END, added, removed);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER versions_change_trg AFTER INSERT ON versions
  FOR EACH ROW EXECUTE FUNCTION versions_change();

-- A page renamed, moved, trashed or restored, as whoever its transaction said it was.
CREATE FUNCTION pages_change() RETURNS trigger AS $$
DECLARE
  by_id  text := nullif(current_setting('library.change_by', true), '');
  via    text := nullif(current_setting('library.change_via', true), '');
  ses    text := nullif(current_setting('library.change_session', true), '');
  actors text[] := CASE WHEN by_id IS NULL THEN '{}'::text[] ELSE ARRAY[by_id] END;
BEGIN
  -- Unsaid, how is who acted: an agent identity acts over MCP, a person on screen.
  IF by_id IS NOT NULL AND via IS NULL THEN
    SELECT CASE WHEN kind = 'agent' THEN 'mcp' ELSE 'editor' END INTO via FROM users WHERE id = by_id;
  END IF;
  IF ROW(NEW.space_id, NEW.parent_id) IS DISTINCT FROM ROW(OLD.space_id, OLD.parent_id) THEN
    INSERT INTO page_changes (organisation_id, page_id, space_id, change, actor_ids, channel, mcp_session_id, from_space_id, detail)
    VALUES (NEW.organisation_id, NEW.id, NEW.space_id, 'moved', actors, via, ses,
            CASE WHEN NEW.space_id <> OLD.space_id THEN OLD.space_id END,
            jsonb_build_object('from_parent_id', OLD.parent_id, 'to_parent_id', NEW.parent_id));
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title THEN
    INSERT INTO page_changes (organisation_id, page_id, space_id, change, actor_ids, channel, mcp_session_id, detail)
    VALUES (NEW.organisation_id, NEW.id, NEW.space_id, 'renamed', actors, via, ses, jsonb_build_object('from', OLD.title, 'to', NEW.title));
  END IF;
  IF (OLD.trashed_at IS NULL) <> (NEW.trashed_at IS NULL) THEN
    INSERT INTO page_changes (organisation_id, page_id, space_id, change, actor_ids, channel, mcp_session_id)
    VALUES (NEW.organisation_id, NEW.id, NEW.space_id, CASE WHEN NEW.trashed_at IS NULL THEN 'restored' ELSE 'trashed' END, actors, via, ses);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER pages_change_trg AFTER UPDATE OF title, parent_id, space_id, trashed_at ON pages
  FOR EACH ROW EXECUTE FUNCTION pages_change();
