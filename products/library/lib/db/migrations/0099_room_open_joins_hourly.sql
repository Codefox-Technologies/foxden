-- Library, 0099: how many new people an open link lets in each hour is the room's own setting (product owner,
-- 17 Nov 2026: "raise it to 100 new people an hour, but make it a setting somewhere"). Additive: one column, NULL
-- for every row there is, and no row is rewritten.
--
-- - `rooms.open_joins_hourly`: the most newcomers the room's link lets in within an hour while anyone with the link
--   may open it (0090). NULL is the default, 100 (lib/rooms/open-link-limit.ts), which was 60 until now, so every
--   room there is lets in more an hour than it did and none lets in fewer. From 1 to 500: a link holds 500 people in
--   all (lib/rooms/invitees.ts `OPEN_LINK_PEOPLE`), so a larger number could never be reached.

ALTER TABLE rooms ADD COLUMN open_joins_hourly integer CHECK (open_joins_hourly BETWEEN 1 AND 500);
