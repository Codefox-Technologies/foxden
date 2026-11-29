-- Library, 0020: PDFs made by the renderer, where each came from, and the organisation's brand
-- (docs/2026-10-30-library-design.md §10; products/library/docs/renderer.md).
--
-- 1. `versions.channel` gains `render`: a PDF the renderer made is a new version of a file page beside
--    its source ("<title>.pdf"), and says so in its history.
-- 2. `renders`: one row per PDF asked for, from the moment it is asked (`queued`) until it is made
--    (`done`, naming the PDF's version) or refused (`failed`, with why). It is the PDF's provenance: the
--    source page and version, whether the source held a credential then (the PDF stays flagged if so,
--    whatever its own scan finds), the options it was printed with, which renderer build and browser
--    made it, who asked and when. The source may be removed from the trash later: its ids are then
--    forgotten, and the title and number it had are kept, so the PDF still says what it was made from.
-- 3. `brands`: the organisation's own name, logo, accent and paper size, which its PDFs wear (and, in
--    phase 2's rooms, a room's default look). Never Codefox's: an organisation with none set prints in
--    Library's own look. The logo's bytes are here, not in the file store: one small image per
--    organisation, capped by LIBRARY_BRAND_LOGO_KB, dumped and restored with the database.

ALTER TABLE versions DROP CONSTRAINT versions_channel_check;
ALTER TABLE versions ADD CONSTRAINT versions_channel_check
  CHECK (channel IN ('editor','mcp','import','sync','restore','proposal','rename','render'));

CREATE TABLE renders (
  id                 text PRIMARY KEY,
  organisation_id    text NOT NULL REFERENCES organisations(id),
  source_page_id     text,
  source_version_id  text,
  source_version     integer NOT NULL CHECK (source_version >= 1),
  source_title       text NOT NULL,
  source_kind        text NOT NULL CHECK (source_kind IN ('doc','artifact')),
  source_flagged     boolean NOT NULL DEFAULT false,
  output_page_id     text,
  output_version_id  text UNIQUE,
  status             text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','failed')),
  error              text CHECK (error IN ('deadline','out-of-memory','crashed','too-many-pages','too-large','unreachable','refused','gone','over-quota')),
  message            text,
  options            jsonb NOT NULL DEFAULT '{}',
  renderer           jsonb,
  pages              integer CHECK (pages >= 0),
  requested_by       text NOT NULL,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  FOREIGN KEY (organisation_id, requested_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, source_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (source_page_id),
  FOREIGN KEY (organisation_id, source_version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (source_version_id),
  FOREIGN KEY (organisation_id, output_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (output_page_id),
  FOREIGN KEY (organisation_id, output_version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT renders_done_has_output CHECK ((status = 'done') = (output_version_id IS NOT NULL)),
  CONSTRAINT renders_failed_has_error CHECK ((status = 'failed') = (error IS NOT NULL)),
  CONSTRAINT renders_finished_has_time CHECK ((status = 'queued') = (finished_at IS NULL))
);
CREATE INDEX renders_source_idx ON renders (source_page_id, requested_at DESC);
CREATE INDEX renders_output_page_idx ON renders (output_page_id);
-- What /api/ops/metrics reads every minute: the renders waiting, and those that failed, by when.
CREATE INDEX renders_queued_idx ON renders (requested_at) WHERE status = 'queued';
CREATE INDEX renders_failed_idx ON renders (finished_at) WHERE status = 'failed';

CREATE TABLE brands (
  organisation_id  text PRIMARY KEY REFERENCES organisations(id),
  name             text CHECK (length(name) BETWEEN 1 AND 120),
  accent           text CHECK (accent ~ '^#[0-9a-f]{6}$'),
  paper            text NOT NULL DEFAULT 'A4' CHECK (paper IN ('A4','Letter')),
  logo             bytea,
  logo_type        text CHECK (logo_type IN ('image/png','image/jpeg','image/webp')),
  logo_sha256      text CHECK (logo_sha256 ~ '^[0-9a-f]{64}$'),
  updated_by       text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id),
  CONSTRAINT brands_logo_whole CHECK ((logo IS NULL) = (logo_type IS NULL) AND (logo IS NULL) = (logo_sha256 IS NULL))
);
