-- Sechura Work — 0029: the monday.com importer's bookkeeping (PRD C28, §11.4).
--
-- An import fetches a monday workspace (or chosen boards) through the GraphQL
-- API and writes it through the ordinary commands: configuration through
-- change sets, items through createRecord, updates through commentOnRecord.
-- These two tables are only what makes that resumable and idempotent: which
-- monday entity became which Sechura one. Each map row commits in the SAME
-- transaction as the record, comment or principal it names, so a re-run or a
-- `--resume` skips what is already there and never writes anything twice.
-- The customer's API token is never stored here (it comes from the
-- environment and stays in the importing process).

CREATE TABLE monday_import (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  started_by    uuid NOT NULL REFERENCES principal(id),
  -- What was asked for: monday workspace / board ids and the naming used (never a token).
  scope         jsonb NOT NULL,
  status        text NOT NULL CHECK (status IN ('running','done','failed')),
  -- The mapping report (column types → field kinds, parity gaps) and the counts.
  report        jsonb,
  counts        jsonb,
  failure       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  CONSTRAINT monday_import_failure_iff_failed CHECK ((status = 'failed') = (failure IS NOT NULL))
);
CREATE INDEX monday_import_ws_idx ON monday_import (workspace_id, created_at DESC);

CREATE TABLE monday_import_map (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  -- user → principal; item → record; update / reply → comment; links → the item whose links are set.
  kind          text NOT NULL CHECK (kind IN ('user','item','update','reply','links')),
  monday_id     text NOT NULL CHECK (length(monday_id) BETWEEN 1 AND 200),
  target_id     uuid NOT NULL,
  import_id     uuid NOT NULL REFERENCES monday_import(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind, monday_id)
);
CREATE INDEX monday_import_map_target_idx ON monday_import_map (target_id);
