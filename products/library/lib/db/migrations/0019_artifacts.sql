-- Library, 0019: artifacts and their sandbox (docs/2026-10-30-library-design.md §10, §16;
-- products/library/docs/artifacts.md).
--
-- An artifact's version is an ordinary version whose blob is its HTML entry file, so quotas, backups,
-- the sweeper and the trash's final removal treat it as they treat a file. What an artifact adds:
--
-- 1. `artifact_assets`: the other files a version uses (images, fonts, styles, scripts, video), by the
--    path the HTML names them with. Each is also a `blob_refs` row of the version, written in the
--    same transaction, so a space's quota counts them and the sweeper keeps their bytes.
-- 2. `artifact_meta`: what the save read from the HTML, once: its sections (`[data-section]`, or the
--    generator's `[data-sec]`), the reader fields it asks for (`[data-reader-field]`), and the
--    references it dropped because they name another origin (the author was told at save time).
--    `sandbox_flag` is set when a reader's browser saw the version try to leave its frame; a
--    flagged version is served with scripts switched off. Unlike the version, this row may change.
-- 3. `version_cuts`: what the generator said a version is for, when it said so over MCP: which cut
--    of an item it is (open or locked), who it is written for, and the page holding the other cut.
--    Rooms read it; nothing here acts on it.
-- 4. `frame_tokens`: the only way into an artifact's frame (`/_f/<token>`, `/r/_f/<token>`) and its
--    media (`/_m/<token>/<hash>`). The row holds the token's SHA-256 only. A frame token is spent by
--    its one use; a media token lasts until it expires and is re-checked on every request. Both are
--    bound to one page, one version (or, for an editor's preview, to a draft and the version whose
--    assets it uses), one audience and one origin (`base`). `audience` is `member` here; shares and
--    rooms add theirs, and until their code decides one, it is refused.

CREATE TABLE artifact_assets (
  organisation_id  text NOT NULL,
  version_id       text NOT NULL,
  path             text NOT NULL CHECK (length(path) BETWEEN 1 AND 500 AND path !~ '(^/|\.\./|^\.\.$|\\)'),
  blob_hash        text NOT NULL REFERENCES blobs(hash),
  content_type     text NOT NULL,
  size             bigint NOT NULL CHECK (size >= 0),
  PRIMARY KEY (version_id, path),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX artifact_assets_hash_idx ON artifact_assets (version_id, blob_hash);

CREATE TABLE artifact_meta (
  organisation_id     text NOT NULL,
  version_id          text PRIMARY KEY,
  sections            jsonb NOT NULL DEFAULT '[]',
  reader_fields       text[] NOT NULL DEFAULT '{}',
  dropped             jsonb NOT NULL DEFAULT '[]',
  sandbox_flag        text CHECK (sandbox_flag IN ('navigated')),
  sandbox_flagged_at  timestamptz,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT artifact_meta_flag_has_time CHECK ((sandbox_flag IS NULL) = (sandbox_flagged_at IS NULL))
);

CREATE TABLE version_cuts (
  organisation_id    text NOT NULL,
  version_id         text PRIMARY KEY,
  cut                text CHECK (cut IN ('open','locked')),
  audience           text CHECK (length(audience) BETWEEN 1 AND 200),
  other_cut_page_id  text,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  -- The other cut's page may go before this version does (the trash's final removal): then it is forgotten.
  FOREIGN KEY (organisation_id, other_cut_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (other_cut_page_id)
);

CREATE TABLE frame_tokens (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),   -- sha256 hex of the token
  organisation_id  text NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('frame','media')),
  page_id          text NOT NULL,
  version_id       text,                                          -- NULL only for a draft of a page with no version yet
  draft_html       text,                                          -- an editor's unsaved source (frame tokens only)
  audience         text NOT NULL CHECK (audience IN ('member','share','room')),
  user_id          text,                                          -- the member, for audience 'member'
  subject_id       text,                                          -- the share or the room's invitee, for theirs
  base             text NOT NULL CHECK (base IN ('app','rooms')),
  mode             text NOT NULL CHECK (mode IN ('scripts','static')),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  CONSTRAINT frame_tokens_audience_has_subject CHECK (CASE audience WHEN 'member' THEN user_id IS NOT NULL AND subject_id IS NULL ELSE subject_id IS NOT NULL AND user_id IS NULL END),
  CONSTRAINT frame_tokens_draft_is_a_frame CHECK (draft_html IS NULL OR (purpose = 'frame' AND audience = 'member')),
  CONSTRAINT frame_tokens_version_or_draft CHECK (version_id IS NOT NULL OR draft_html IS NOT NULL),
  CONSTRAINT frame_tokens_media_is_versioned CHECK (purpose = 'frame' OR version_id IS NOT NULL)
);
CREATE INDEX frame_tokens_expiry_idx ON frame_tokens (expires_at);
