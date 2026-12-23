-- Sechura Work, 0045: the Airtable importer's bookkeeping (PRD C28, §11.4).
--
-- An import reads an Airtable base (or chosen tables) through the Web API
-- and writes it through the ordinary commands, as the monday importer does
-- (0029): configuration through change sets, records through createRecord,
-- links through updateRecord, comments through commentOnRecord. These two
-- tables are only what makes that resumable and idempotent: which Airtable
-- entity became which Sechura one. Each map row commits in the SAME
-- transaction as the record, comment or principal it names, so a re-run or a
-- `--resume` skips what is already there and never writes anything twice.
-- The customer's access token is never stored here (it comes from the
-- environment and stays in the importing process).

CREATE TABLE airtable_import (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  started_by    uuid NOT NULL REFERENCES principal(id),
  -- What was asked for: the base and table ids and the naming used (never a token).
  scope         jsonb NOT NULL,
  status        text NOT NULL CHECK (status IN ('running','done','failed')),
  -- The mapping report (field types → field kinds, parity gaps) and the counts.
  report        jsonb,
  counts        jsonb,
  failure       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  CONSTRAINT airtable_import_failure_iff_failed CHECK ((status = 'failed') = (failure IS NOT NULL))
);
CREATE INDEX airtable_import_ws_idx ON airtable_import (workspace_id, created_at DESC);

CREATE TABLE airtable_import_map (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  -- user → principal; record → record; comment → comment; links → the record whose links are set.
  kind          text NOT NULL CHECK (kind IN ('user','record','comment','links')),
  airtable_id   text NOT NULL CHECK (length(airtable_id) BETWEEN 1 AND 200),
  target_id     uuid NOT NULL,
  import_id     uuid NOT NULL REFERENCES airtable_import(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind, airtable_id)
);
CREATE INDEX airtable_import_map_target_idx ON airtable_import_map (target_id);
