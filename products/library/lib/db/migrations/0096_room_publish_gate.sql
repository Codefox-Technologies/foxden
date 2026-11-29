-- Library, 0096: a draft room is a shut door, a custom front page waits for its owner, and what keeping up brings in
-- says so (the rooms security review, 16 Nov 2026). Additive: four columns, NULL for every row there is, so no room,
-- item or publication reads differently because of this migration, and no row is rewritten.
--
-- - `rooms.opens_on_publish`: TRUE for a room made from now on (lib/rooms/rooms.ts `createRoom`, lib/rooms/prepare.ts).
--   Such a room answers at no link, takes no invitation and no way in until a person publishes it (`published_at`,
--   `roomIsOut`). NULL is a room from before publishing was the one way out: it answers as it always did, because
--   links to it were sent to people outside long ago and must keep working. Nothing here marks an old room published.
-- - `rooms.front_draft_page_id`: an interactive page made as a published room's custom front page (designed with AI,
--   pasted, or copied from a layout) and not yet put in front of anyone. It is no item of the room: visitors keep the
--   front page they had until the room's manager uses it (lib/rooms/front-design.ts). Cleared when it is used or
--   discarded, and when its page is deleted for good.
-- - `room_items.by_keeping_up`, `room_publications.by_keeping_up`: TRUE for an item a view of a room that keeps up
--   brought in (lib/rooms/keeps-up.ts), and for its `added` publication. Nobody added it by hand: `added_by` and
--   `published_by` name whoever added the whole space or folder it came with, and this says it was not their act.

ALTER TABLE rooms
  ADD COLUMN opens_on_publish boolean,
  ADD COLUMN front_draft_page_id text,
  ADD CONSTRAINT rooms_front_draft_page_fkey FOREIGN KEY (organisation_id, front_draft_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (front_draft_page_id);

ALTER TABLE room_items ADD COLUMN by_keeping_up boolean;
ALTER TABLE room_publications ADD COLUMN by_keeping_up boolean;
