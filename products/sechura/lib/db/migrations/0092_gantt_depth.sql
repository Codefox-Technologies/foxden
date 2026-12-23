-- Sechura Work, 0092: gantt depth (lane PAR-GANTT; gaps-spec §12).
--
-- 1. `record_link.dep_type` and `record_link.lag_days`: a dependency's type (finish to start, start to
--    start, finish to finish, start to finish) and its lag in working days, negative allowed. Every edge
--    there is today is finish to start with no lag, which is what the defaults say, so no row changes.
--    Only a dependency field's edges ever hold anything else (lib/core/records/commands.ts); a plain
--    link's stay at the defaults. The CHECKs are added NOT VALID: the defaults meet them, so there is
--    nothing to scan, and every new or changed row is still checked.
-- 2. `board.schedule`: the board's scheduling settings (lib/core/schedule/settings.ts): auto-scheduling
--    on or off, the dates and dependency field it follows, the business calendar whose working days a
--    lag counts, and the tick box that keeps a record's dates fixed. Configuration, changed by
--    `update_board` (`set.schedule`) through change sets like the rest of the board. NULL (every board
--    until someone changes it): auto-scheduling off, lags counted on the workspace's default calendar,
--    else Monday to Friday.
-- 3. `timeline_baseline` and `timeline_baseline_item`: a board's saved baselines, each a snapshot of
--    every dated record's start and end on the timeline's fields when it was saved. Read only through
--    the reader's access (lib/core/schedule/baselines.ts): an item for a record they can't read is
--    never shown or counted. An item goes with its record (a permanent delete) and a baseline with its
--    board.
--
-- Cost: two columns with constant defaults and NOT VALID checks (catalogue only, whatever the size of
-- record_link), a nullable column on the small `board` table, and two new empty tables.

ALTER TABLE record_link ADD COLUMN dep_type text NOT NULL DEFAULT 'fs';
ALTER TABLE record_link ADD COLUMN lag_days integer NOT NULL DEFAULT 0;
ALTER TABLE record_link ADD CONSTRAINT record_link_dep_type_check CHECK (dep_type IN ('fs','ss','ff','sf')) NOT VALID;
ALTER TABLE record_link ADD CONSTRAINT record_link_lag_days_check CHECK (lag_days BETWEEN -999 AND 999) NOT VALID;

ALTER TABLE board ADD COLUMN schedule jsonb CHECK (schedule IS NULL OR jsonb_typeof(schedule) = 'object');

CREATE TABLE timeline_baseline (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  board_id        uuid NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  start_field_id  uuid NOT NULL REFERENCES field(id),
  end_field_id    uuid REFERENCES field(id),
  created_by      uuid NOT NULL REFERENCES principal(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX timeline_baseline_board_idx ON timeline_baseline (board_id, created_at DESC);

CREATE TABLE timeline_baseline_item (
  baseline_id  uuid NOT NULL REFERENCES timeline_baseline(id) ON DELETE CASCADE,
  record_id    uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  -- As the timeline writes them: YYYY-MM-DD for a date or date range, ISO for a date and time.
  start_value  text NOT NULL CHECK (length(start_value) <= 40),
  end_value    text CHECK (end_value IS NULL OR length(end_value) <= 40),
  PRIMARY KEY (baseline_id, record_id)
);
CREATE INDEX timeline_baseline_item_record_idx ON timeline_baseline_item (record_id);

ALTER TABLE timeline_baseline ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON timeline_baseline TO wl_app USING (true) WITH CHECK (true);
ALTER TABLE timeline_baseline_item ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON timeline_baseline_item TO wl_app USING (true) WITH CHECK (true);
