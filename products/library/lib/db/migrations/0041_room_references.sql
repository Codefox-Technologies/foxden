-- Library, 0041: rooms by reference (phase 4, design §11.1 and §14; products/library/docs/room-references.md).
-- Self-contained: it changes room_items and visit_items, and references nothing another phase 4 stream adds.
--
-- 1. A room item is now exactly one of two things: a Library page pinned to a version, as it always was, or a
--    reference to a document another product keeps. A reference is pinned to one immutable version, never "the
--    latest": a Fennec document version (where Fennec keeps its own documents) or a Corsac signed document's latest
--    sealed revision, each named with the SHA-256 it was pinned with and the title it had then. Nothing the reference
--    serves is stored here: every view asks the source, and the bytes it hands over are checked against the hash and
--    streamed, never written to the file store.
--    - `page_id` drops its NOT NULL. Every existing row has a page, so nothing moves; the CHECK below keeps a page item
--      a page item (no reference columns) and a reference a reference (no page, no pinned Library version, no
--      locked cut).
--    - `ref_type` is the outsider-delivery item it is asked as (`@codefox/shared/contracts/outsider-delivery`):
--      `document-version` for Fennec, which also names the version, and `signed-document` for Corsac, which does not.
-- 2. A visit keeps the hash it was shown (`visit_items.sha256`): for a reference, the pinned hash.

-- ── 1. References ───────────────────────────────────────────────────────────────────────────────

ALTER TABLE room_items
  ALTER COLUMN page_id DROP NOT NULL,
  ADD COLUMN ref_app text,
  ADD COLUMN ref_type text,
  ADD COLUMN ref_id text,
  ADD COLUMN ref_version_id text,
  ADD COLUMN ref_sha256 text,
  ADD COLUMN ref_title text,
  -- Wrapped in coalesce: a CHECK that comes out NULL passes, and a NULL in any of these columns would make it so.
  ADD CONSTRAINT room_items_page_or_reference CHECK (coalesce(
    (
      page_id IS NOT NULL
      AND ref_app IS NULL AND ref_type IS NULL AND ref_id IS NULL AND ref_version_id IS NULL AND ref_sha256 IS NULL AND ref_title IS NULL
    )
    OR (
      page_id IS NULL AND version_id IS NULL AND locked_page_id IS NULL AND locked_version_id IS NULL AND NOT is_home
      AND ref_id ~ '^[A-Za-z0-9_]{1,120}$'
      AND ref_sha256 ~ '^[a-f0-9]{64}$'
      AND length(ref_title) BETWEEN 1 AND 300
      AND (
        (ref_app = 'fennec' AND ref_type = 'document-version' AND ref_version_id ~ '^[A-Za-z0-9_]{1,120}$')
        OR (ref_app = 'corsac' AND ref_type = 'signed-document' AND ref_version_id IS NULL)
      )
    ),
    false
  ));

CREATE INDEX room_items_reference_idx ON room_items (organisation_id, ref_app, ref_id) WHERE ref_app IS NOT NULL;

-- ── 2. The hash a visit was shown ───────────────────────────────────────────────────────────────

ALTER TABLE visit_items
  ADD COLUMN sha256 text CHECK (sha256 ~ '^[a-f0-9]{64}$');
