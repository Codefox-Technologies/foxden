-- Social video (re-read L-R1): a part is written to the store under a name of its own, never held open in a database
-- transaction, then recorded in a short one. `part_keys` names each part's object by its number (an upload from
-- before keeps `videos/<id>/<n>`); `stray_keys` names the objects written for a video that are not one of its parts
-- (a part being written, or one a part sent again replaced) until they are deleted, so removing a video removes
-- every object it ever wrote and none is left in the store with no row to name it.
ALTER TABLE videos ADD COLUMN part_keys text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE videos ADD COLUMN stray_keys text[] NOT NULL DEFAULT '{}'::text[];
