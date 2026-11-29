-- Library, 0047: a stable key for a page (build phase release 1, item 1; design §6.5). Self-contained: one column on
-- pages, its check and its index; no table, and no row changes.
--
-- `pages.key`: a caller's own address for a page, so a tool that writes the same document every run finds it again
-- wherever a person has moved it inside its space and whatever they have retitled it. NULL is a page with no key,
-- which every existing page is: nothing is keyed until a caller or a person keys it. Lower case, 1 to 100
-- characters of a-z 0-9 . _ : / -, which the check holds; NULL passes it on purpose (no key).
--
-- Unique within a space among live pages only: a trashed page keeps its key but frees it, so a keyed save while it
-- is in the trash makes a new page, and its restore comes back without the key if a live page took it meanwhile.
-- A move to another space drops it (a key is its space's name for a page). It is not `import_key`, which is
-- organisation-wide and belongs to the importers.

ALTER TABLE pages
  ADD COLUMN key text CHECK (key IS NULL OR key ~ '^[a-z0-9._:/-]{1,100}$');
CREATE UNIQUE INDEX pages_space_key_live_idx ON pages (space_id, key) WHERE key IS NOT NULL AND trashed_at IS NULL;
