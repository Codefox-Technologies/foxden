-- Sechura Work, 0049: the portable import from the admin page (lane IX, O-69; renumbered from a second 0045 so every number is unique, O-74).
--
-- An archive is uploaded to a spool file, checked by a job (a dry run that writes nothing to the
-- workspace), previewed, and imported by a second job. Neither job holds the archive's rows in
-- memory: the check streams every row out of the archive into the staging tables below, and the
-- closure check (every reference is a row the archive holds or an id it declares) runs in SQL over
-- them. The import then reads the staged rows back in batches. The staging tables are UNLOGGED:
-- they are scratch, rebuilt from the archive by a re-check, and emptied when an import ends.

CREATE TABLE portable_import (
  id             uuid PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  started_by     uuid NOT NULL REFERENCES principal(id),
  status         text NOT NULL CHECK (status IN ('uploaded','checking','checked','refused','importing','done','failed','discarded')),
  file_name      text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  archive_bytes  bigint NOT NULL CHECK (archive_bytes > 0),
  archive_sha256 text NOT NULL CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  -- The operator's mapping step (§7.2): { principalMap: { from: to }, createMissing: boolean }.
  options        jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The dry run's preview, the import's result, a refusal or failure (code, message, items).
  preview        jsonb,
  result         jsonb,
  failure        jsonb,
  -- Where a running job is: { phase, done, total }.
  progress       jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX portable_import_ws_idx ON portable_import (workspace_id, created_at DESC);

-- Every data row of the archive, as it was read (section: a data section's name, or `records:<type key>`).
CREATE UNLOGGED TABLE portable_stage (
  import_id  uuid NOT NULL REFERENCES portable_import(id) ON DELETE CASCADE,
  section    text NOT NULL,
  ord        bigint NOT NULL,
  depth      smallint NOT NULL DEFAULT 0,
  row        jsonb NOT NULL,
  PRIMARY KEY (import_id, section, ord)
);
CREATE INDEX portable_stage_depth_idx ON portable_stage (import_id, depth, section, ord) WHERE section LIKE 'records:%';

-- What the archive holds and declares, by kind: kept ids (record, comment, file …, event), declared
-- ids (configuration, principals, accounts) and `field` ids with their kind (`note`).
CREATE UNLOGGED TABLE portable_owned (
  import_id  uuid NOT NULL REFERENCES portable_import(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  id         text NOT NULL,
  note       text,
  PRIMARY KEY (import_id, kind, id)
);

-- References a row makes to something only the whole archive can answer for (a parent, a re-run's
-- original, a reply's thread): checked once every row is staged.
CREATE UNLOGGED TABLE portable_ref (
  import_id  uuid NOT NULL REFERENCES portable_import(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  id         text NOT NULL,
  at         text NOT NULL
);
CREATE INDEX portable_ref_idx ON portable_ref (import_id, kind, id);

-- Source event id → the id this install gave it (events get new ids, in source order).
CREATE UNLOGGED TABLE portable_event_map (
  import_id  uuid NOT NULL REFERENCES portable_import(id) ON DELETE CASCADE,
  src        bigint NOT NULL,
  dst        bigint NOT NULL,
  PRIMARY KEY (import_id, src)
);
