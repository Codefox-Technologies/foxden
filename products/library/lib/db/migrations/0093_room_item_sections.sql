-- Library, 0093: a room's list in sections (the rooms front page, 16 Nov 2026). Additive: one column, NULL for every
-- row there is, so no room's front page reads differently until its owner names a section.
--
-- `room_items.section`: the heading this item is listed under on the visitor's front page ("Commercials", "Security").
-- It is a heading, not an entity: items that share one (compared without case) are drawn together under it, in the
-- room's own order, the group standing where its first item stands. NULL is no heading. At most 80 characters,
-- which lib/rooms/front-page.ts holds; nothing here decides who may read an item.

ALTER TABLE room_items ADD COLUMN section text;
