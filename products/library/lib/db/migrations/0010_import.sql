-- Library, 0010: the ways in (docs/2026-10-30-library-design.md §5.5, §8.6, Appendix A.3).
--
-- 1. `versions.source_commit`: the git commit a version was imported from (A.3: "each commit that
--    touched it, with its author, time and commit id, kept on the version for provenance"). Set when
--    the version is made and never changed after, like the rest of a version: its own trigger, so the
--    trigger 0001 and 0005 wrote is left alone.
-- 2. `pages.import_key`: where an imported page came from (a file's first path and commit in git, a
--    file of the client import plan), so running an importer again finds the page it made and adds
--    only what is new. Unique per organisation; NULL for every page not imported.
-- 3. `pages.client_meta`: what the client import plan knew about a piece of client material (§8.6):
--    its Fennec deal, its kind, its audience (`internal`, or `client`: a room may show only these),
--    whether it is confidential, its cut (`open` or `locked`: the two cuts of one deck, which a room
--    sends by NDA state in phase 2), and the page that is the same document in its other format.
--    A file page has no frontmatter to hold them, so they live here for docs and files alike; rooms
--    read `client_meta->>'cut'` and `client_meta->>'audience'`. NULL for everything else.

ALTER TABLE versions ADD COLUMN source_commit text;
ALTER TABLE versions
  ADD CONSTRAINT versions_source_commit_check CHECK (source_commit IS NULL OR source_commit ~ '^([0-9a-f]{40}|[0-9a-f]{64})$');

CREATE FUNCTION versions_source_commit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'a version''s source commit never changes (version %)', OLD.id;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER versions_source_commit_immutable_trg BEFORE UPDATE OF source_commit ON versions
  FOR EACH ROW WHEN (NEW.source_commit IS DISTINCT FROM OLD.source_commit)
  EXECUTE FUNCTION versions_source_commit_immutable();

ALTER TABLE pages ADD COLUMN import_key text;
CREATE UNIQUE INDEX pages_import_key_idx ON pages (organisation_id, import_key) WHERE import_key IS NOT NULL;

ALTER TABLE pages ADD COLUMN client_meta jsonb;
ALTER TABLE pages
  ADD CONSTRAINT pages_client_meta_check CHECK (
    client_meta IS NULL OR (
      jsonb_typeof(client_meta) = 'object'
      AND coalesce(client_meta->>'audience', 'internal') IN ('internal','client')
      AND coalesce(client_meta->>'cut', 'open') IN ('open','locked')));
