-- Library, 0046: a room previewed as a visitor (the rooms redesign, the owner's "Preview" of 3 Nov 2026;
-- lib/rooms/links.ts `previewRoomLink`). Additive: no row is rewritten.
--
-- A preview made from a room's head is not anyone's: it shows the room as someone who has just arrived sees it,
-- every step still to take, and records nothing, as a person's preview (0044) does. Its `invitee_id` is null.

ALTER TABLE room_previews ALTER COLUMN invitee_id DROP NOT NULL;
