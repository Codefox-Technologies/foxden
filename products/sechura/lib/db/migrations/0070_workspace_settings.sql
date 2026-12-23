-- Lane CFG-WORKSPACE: the workspace's own settings, a board's face and the rail's folders.
--
-- Every value here was a constant in code (lib/ui/board-look.ts, the rail's alphabetical order, the
-- Monday week, the GBP default for a money column, the 30-day public link). Each column's default
-- reproduces exactly what the code did, so nothing a person sees changes until somebody changes it:
--
--   workspace.week_start         the day a week starts on everywhere (calendars, date pickers, My time,
--                                workload and dispatch weeks, the weekly digest). 'mon' was the code's.
--   workspace.currency           what a new money column, and a template's money column, are counted in.
--                                'GBP' was the code's. Existing columns keep their own currency.
--   workspace.link_expiry_days   how long a new public link works unless its maker picks a date. 30 was
--                                the code's (lib/public/links.ts).
--   board.look                   a board's colour and icon, chosen on the board. NULL: derived as before
--                                (the colour from the board's id, the icon from its name and its type's).
--   board_folder, board.folder_id, board.rail_position
--                                the rail's folders and the order boards stand in. NULL: no folder, and
--                                alphabetical, as before.
--
-- The timezone and locale were already columns (0001). Working hours are the default business calendar
-- (business_calendar.is_default, 0021): no new column.
--
-- Cost: every ADD COLUMN here has a constant default or none, so Postgres records it in the catalogue
-- without rewriting a row (11+); board and workspace are small tables whatever the record count, and no
-- record table is touched. The folder foreign key validates against an all-NULL column. Constant time
-- on a 100k-record board.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

ALTER TABLE workspace
  ADD COLUMN week_start text NOT NULL DEFAULT 'mon' CHECK (week_start IN ('sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat')),
  ADD COLUMN currency text NOT NULL DEFAULT 'GBP' CHECK (currency ~ '^[A-Z]{3}$'),
  ADD COLUMN link_expiry_days integer NOT NULL DEFAULT 30 CHECK (link_expiry_days BETWEEN 1 AND 366);

CREATE TABLE board_folder (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  position      integer NOT NULL DEFAULT 0,
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
ALTER TABLE board_folder ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON board_folder TO wl_app USING (true) WITH CHECK (true);

ALTER TABLE board
  ADD COLUMN look jsonb CHECK (look IS NULL OR jsonb_typeof(look) = 'object'),
  ADD COLUMN folder_id uuid REFERENCES board_folder(id),
  ADD COLUMN rail_position integer;
CREATE INDEX board_folder_idx ON board (folder_id) WHERE folder_id IS NOT NULL;
