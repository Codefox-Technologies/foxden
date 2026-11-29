-- Library, 0005: files (docs/2026-10-30-library-design.md §5.1, §5.3, §5.4, §12, §15.3).
--
-- 1. A file version's own facts. `file_name` is the name it was uploaded under, for display and the
--    download only (the store's key is the hash). `purged_at` marks a file version an admin purged
--    (§5.3): its hash and name are gone, and the row stays so the history keeps its numbers. Both are
--    content, so the immutability trigger now holds them with the text and the hash: they change only
--    in a purge.
-- 2. `blob_refs` may be held by a page as well as a version: an image dropped into a doc is stored
--    and referenced by the doc page at once, before any version holds the link to it, and it stays
--    referenced while the page exists (its old versions still show it). Exactly one referrer.
-- 3. `file_texts`: each file version's extracted text and whether it was read at all, written by the
--    extractor (lib/files/extract.ts). `not-scanned` always says why, and the text is kept only for a
--    file that was read. The text holds a marker wherever a credential was (credentials.ts), so the
--    search index never holds the value. No row yet means extraction has not run.
-- 4. `transfer_links`: a short-lived, single-use link to upload or download one file (§12), bound to
--    the person, the page and the version. The row holds only the token's digest, like
--    `password_links`; using it stamps `used_at`, once.

ALTER TABLE versions ADD COLUMN file_name text;
ALTER TABLE versions ADD COLUMN purged_at timestamptz;
ALTER TABLE versions DROP CONSTRAINT versions_text_or_blob;
ALTER TABLE versions
  ADD CONSTRAINT versions_text_or_blob CHECK (
    CASE WHEN purged_at IS NULL THEN (markdown IS NULL) <> (blob_hash IS NULL)
         ELSE markdown IS NULL AND blob_hash IS NULL AND file_name IS NULL END),
  ADD CONSTRAINT versions_file_name_is_a_file CHECK (file_name IS NULL OR blob_hash IS NOT NULL);

CREATE OR REPLACE FUNCTION versions_immutable() RETURNS trigger AS $$
DECLARE
  purging boolean := current_setting('library.purge', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF purging THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'versions are never deleted outside a purge (version %)', OLD.id;
  END IF;
  IF ROW(NEW.id, NEW.organisation_id, NEW.page_id, NEW.number, NEW.author_ids, NEW.channel,
         NEW.mcp_session_id, NEW.note, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.organisation_id, OLD.page_id, OLD.number, OLD.author_ids, OLD.channel,
         OLD.mcp_session_id, OLD.note, OLD.created_at) THEN
    RAISE EXCEPTION 'versions are immutable: only the name and the credential flag change (version %)', OLD.id;
  END IF;
  IF NOT purging AND ROW(NEW.markdown, NEW.blob_hash, NEW.file_name, NEW.purged_at)
                     IS DISTINCT FROM ROW(OLD.markdown, OLD.blob_hash, OLD.file_name, OLD.purged_at) THEN
    RAISE EXCEPTION 'a version''s content changes only in a purge (version %)', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------------------------
ALTER TABLE blob_refs DROP CONSTRAINT blob_refs_pkey;
ALTER TABLE blob_refs ALTER COLUMN version_id DROP NOT NULL;
ALTER TABLE blob_refs ADD COLUMN page_id text;
ALTER TABLE blob_refs
  ADD CONSTRAINT blob_refs_page_fk FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT blob_refs_one_referrer CHECK ((version_id IS NULL) <> (page_id IS NULL));
CREATE UNIQUE INDEX blob_refs_version_hash_idx ON blob_refs (version_id, hash) WHERE version_id IS NOT NULL;
CREATE UNIQUE INDEX blob_refs_page_hash_idx ON blob_refs (page_id, hash) WHERE page_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE file_texts (
  organisation_id  text NOT NULL,
  version_id       text PRIMARY KEY,
  status           text NOT NULL CHECK (status IN ('scanned','not-scanned')),
  reason           text CHECK (reason IN ('too-large','no-text-layer','unsupported-type','failed')),
  text             text,
  extracted_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT file_texts_reason_iff_not_scanned CHECK ((status = 'not-scanned') = (reason IS NOT NULL)),
  CONSTRAINT file_texts_text_iff_scanned CHECK ((status = 'scanned') = (text IS NOT NULL))
);
CREATE INDEX file_texts_org_idx ON file_texts (organisation_id);

-- ---------------------------------------------------------------------------------------------
CREATE TABLE transfer_links (
  id               text PRIMARY KEY,                             -- sha256 hex of the token
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  page_id          text NOT NULL,
  direction        text NOT NULL CHECK (direction IN ('upload','download')),
  version          integer,                                      -- download: the version; upload: the base it replaces (NULL: none yet)
  file_name        text,                                         -- upload: the name the new version takes
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT transfer_links_download_names_version CHECK (direction = 'upload' OR version IS NOT NULL)
);
CREATE INDEX transfer_links_expiry_idx ON transfer_links (expires_at);
