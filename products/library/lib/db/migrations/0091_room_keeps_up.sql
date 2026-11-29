-- Library, 0091: rooms that keep up with their pages, and a space or a folder added to a room whole (the rooms
-- usability pass, 16 Nov 2026; lib/rooms/keeps-up.ts, lib/rooms/whole.ts; docs/rooms.md "Keeping up, and adding a
-- space or a folder whole"). Additive: one column on rooms and one on room_items, both unset for every row there is,
-- and one new table, empty. A room with `keeps_up` unset behaves exactly as it did.
--
-- - `rooms.keeps_up`: true, else NULL (as `held` and `open_link` are). The room's managers' choice, off until they
--   switch it on. While on, each item shows the newest saved version of its page that may leave, decided at every
--   view, and a space or folder added whole shows the pages in it at that view. Nothing here loosens what a room
--   may show: a page's space, its marks, its versions' flags and the gate are asked again at every view.
-- - `room_entries`: a space (`root_page_id` NULL) or a page with the pages under it, added whole. With `keeps_up`
--   off it is only a record of how its pages came in (they went in as ordinary pinned items at that moment). With it
--   on, the entry decides which pages show: those in it now, in the tree's order, at the entry's place in the room.
--   `gated` and `opens_after_step_id` are what a page that appears later starts with.
-- - `room_items.entry_id`: the entry a page came in with. No foreign key on purpose: an archive carries a room's
--   items and not its entries, and an item whose entry is not here is an ordinary item.

ALTER TABLE rooms ADD COLUMN keeps_up boolean CHECK (keeps_up IS NULL OR keeps_up);

CREATE TABLE room_entries (
  id                  text PRIMARY KEY,                             -- rwh_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  space_id            text NOT NULL,
  root_page_id        text,                                         -- NULL: the whole space
  position            integer NOT NULL,
  gated               boolean NOT NULL DEFAULT false,
  opens_after_step_id text,
  added_by            text NOT NULL,
  added_at            timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  removed_by          text,
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, root_page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, added_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, removed_by) REFERENCES users (organisation_id, id)
);
CREATE INDEX room_entries_room_idx ON room_entries (room_id, position) WHERE removed_at IS NULL;

ALTER TABLE room_items ADD COLUMN entry_id text;
-- One live item per page of an entry, so two views at once cannot bring the same page in twice.
CREATE UNIQUE INDEX room_items_entry_page_idx ON room_items (entry_id, page_id) WHERE entry_id IS NOT NULL AND removed_at IS NULL AND withdrawn_at IS NULL;
