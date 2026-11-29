-- Library, 0092: who can open a room an agent prepared, chosen before it is published (16 Nov 2026). Additive: one
-- column, unset for every row there is, so no room behaves differently until an agent says it.
--
-- `rooms.prepared_access`: on a held room (0068), the way in prepare_room's who_can_open asked for: named, domain or
-- open (0090's three). It is a note for the moment of publishing and nothing else: while the room is held it has no
-- link, `open_link` and `self_invite` stay unset, and every door stays shut as before. Publishing the room applies it
-- (lib/rooms/publish-prepared.ts), makes the room's link then, and clears the column.

ALTER TABLE rooms ADD COLUMN prepared_access text CHECK (prepared_access IN ('named', 'domain', 'open'));
