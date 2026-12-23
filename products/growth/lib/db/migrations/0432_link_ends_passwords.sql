-- When a short link ends, and its password (round A, the small wins, step 4). An end (at least a minute and at most
-- five years ahead when set), and where people go after it (a page of this Growth or an https address, at most one;
-- neither: "This link has ended"). A password for people outside, kept only as the suite's argon2id hash, never shown
-- again; when and by whom it was set; and the wrong tries today from every address together (100 close the form until
-- midnight UTC).
ALTER TABLE short_links
  ADD COLUMN ends_at timestamptz,
  ADD COLUMN after_end_page_id text REFERENCES pages(id) ON DELETE RESTRICT,
  ADD COLUMN after_end_destination text CONSTRAINT short_links_after_end_check
    CHECK (after_end_destination IS NULL OR (char_length(after_end_destination) <= 2000 AND after_end_destination ~ '^https://')),
  ADD COLUMN password_hash text,
  ADD COLUMN password_set_at timestamptz,
  ADD COLUMN password_set_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN password_misses integer NOT NULL DEFAULT 0,
  ADD COLUMN password_misses_on date,
  ADD CONSTRAINT short_links_after_end_one CHECK (after_end_page_id IS NULL OR after_end_destination IS NULL),
  ADD CONSTRAINT short_links_after_end_needs_end CHECK (ends_at IS NOT NULL OR (after_end_page_id IS NULL AND after_end_destination IS NULL)),
  ADD CONSTRAINT short_links_password_set CHECK ((password_hash IS NULL) = (password_set_at IS NULL));
