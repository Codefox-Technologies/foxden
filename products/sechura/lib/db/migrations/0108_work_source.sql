-- Records made from something in another app of the suite: a support conversation in Culpeo (lib/suite/work-door.ts).
--
-- `(app, source_id, key)` is the once-key: `key` is the asking app's own for the record, so a request sent twice finds
-- the record made before. `told_done` is what that app was last told, so it hears when the record is finished, hears
-- when it is reopened, and is never told the same thing twice.
--
-- Ids only: what the person wrote is on the record. The row goes with its record (ON DELETE CASCADE).
--
-- Cost: one new, empty table.

CREATE TABLE work_source (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  app           text NOT NULL CHECK (app ~ '^[a-z]{1,40}$'),
  source_id     text NOT NULL CHECK (source_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  key           text NOT NULL CHECK (key ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  told_done     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, app, source_id, key)
);
CREATE INDEX work_source_record ON work_source (record_id);
ALTER TABLE work_source ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON work_source TO wl_app USING (true) WITH CHECK (true);
