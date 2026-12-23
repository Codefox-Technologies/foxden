-- A record's Pages: the Vulpes Library pages someone linked to it.
--
-- A row is a reference and nothing else: the page's ref as the suite read writes it (`page/pge_...`), who linked
-- it and when. No title, text or address of the page is ever stored here: each time the card is opened, Library
-- is asked as the person looking, so a page they may not read there shows them nothing of it, and a page that
-- moved, was renamed or was taken away is right the next time anyone looks (lib/suite/record-pages.ts).
--
-- The rows go with their record (ON DELETE CASCADE) and never travel in a workspace file or a template: a ref
-- names a page in the Library this install is connected to, which another install does not have.
--
-- Cost: one new, empty table.

CREATE TABLE record_page (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  page_ref      text NOT NULL CHECK (page_ref ~ '^page/pge_[0-9A-Za-z]{1,64}$'),
  added_by      uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT record_page_once UNIQUE (record_id, page_ref)
);
ALTER TABLE record_page ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON record_page TO wl_app USING (true) WITH CHECK (true);
