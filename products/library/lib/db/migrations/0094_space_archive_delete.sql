-- Library, 0094: a space can be archived, deleted and given a cleaner address (the spaces usability pass,
-- 16 Nov 2026; lib/spaces/lifecycle.ts, lib/spaces/slug.ts). Additive: five columns on spaces, all unset for every
-- row there is, and one new table, empty. A space with none of them set behaves exactly as it did.
--
-- - `archived_at`, `archived_by`: the space left everyone's sidebar and lists and is read only. Nothing in it is
--   lost: whoever could open it still can, by its address or from the Archived view, and its managers restore it.
-- - `deleted_at`, `deleted_by`: the space is gone for everyone (`readableSpace` leaves it out), and its managers
--   can bring it back for as long as a trashed page can be restored (`TRASH_DAYS`).
-- - `removed_at`: the sweeper removed its pages and files for good after that period. The row stays, unreadable
--   and without its address, record link or members, so the history of the rooms it held is kept, as a deleted
--   room's is (0044: a room is never hard deleted).
-- - A personal space is neither archived nor deleted: it goes with its person.
-- - `space_slug_aliases`: an address a space had before its managers changed it. It still opens the space.

ALTER TABLE spaces
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by text,
  ADD COLUMN deleted_at  timestamptz,
  ADD COLUMN deleted_by  text,
  ADD COLUMN removed_at  timestamptz,
  ADD CONSTRAINT spaces_personal_stays CHECK (kind <> 'personal' OR (archived_at IS NULL AND deleted_at IS NULL)),
  ADD CONSTRAINT spaces_removed_was_deleted CHECK (removed_at IS NULL OR deleted_at IS NOT NULL),
  ADD CONSTRAINT spaces_archived_by_fkey FOREIGN KEY (organisation_id, archived_by) REFERENCES users (organisation_id, id) ON DELETE SET NULL (archived_by),
  ADD CONSTRAINT spaces_deleted_by_fkey FOREIGN KEY (organisation_id, deleted_by) REFERENCES users (organisation_id, id) ON DELETE SET NULL (deleted_by);

-- What the sweeper reads each hour: the deleted spaces still waiting for their final removal.
CREATE INDEX spaces_deleted_idx ON spaces (deleted_at) WHERE deleted_at IS NOT NULL AND removed_at IS NULL;

CREATE TABLE space_slug_aliases (
  organisation_id text NOT NULL,
  slug            text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  space_id        text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, slug),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX space_slug_aliases_space_idx ON space_slug_aliases (space_id);
