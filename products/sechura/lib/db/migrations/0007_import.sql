-- Work layer — 0007: CSV/XLSX import into a board (PRD C8).
--
-- An import is an upload (parsed once, before any transaction, into
-- import_row), a mapping + dry run, then batches that write through the
-- record commands. Each batch commits its rows' record ids and the job's
-- next_row in the SAME transaction as the records, so a retried or
-- concurrently delivered batch resumes where the last commit left off and
-- never writes a row twice.

CREATE TABLE import_job (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  board_id         uuid NOT NULL REFERENCES board(id),
  requested_by     uuid NOT NULL REFERENCES principal(id),
  -- A client retrying the same upload gets the same import back.
  idempotency_key  text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200),
  file_name        text NOT NULL,
  format           text NOT NULL CHECK (format IN ('csv','xlsx')),
  headers          jsonb NOT NULL,
  row_count        integer NOT NULL CHECK (row_count >= 0),
  -- ImportMapping ({columns: ["title" | {field} | null]}), set by the dry run.
  mapping          jsonb,
  -- The last dry run's summary: {valid, invalid, errors[≤500]}.
  dry_run          jsonb,
  status           text NOT NULL DEFAULT 'uploaded'
                   CHECK (status IN ('uploaded','ready','running','done','failed')),
  next_row         integer NOT NULL DEFAULT 0,
  created_count    integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  failed_count     integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  failure          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CONSTRAINT import_job_next_row_bounds CHECK (next_row >= 0 AND next_row <= row_count),
  CONSTRAINT import_job_counts CHECK (created_count + failed_count <= next_row),
  CONSTRAINT import_job_mapping_before_run CHECK (status IN ('uploaded','failed') OR mapping IS NOT NULL),
  CONSTRAINT import_job_failure_iff_failed CHECK ((status = 'failed') = (failure IS NOT NULL))
);
CREATE UNIQUE INDEX import_job_idempotency_uq ON import_job (requested_by, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX import_job_board_idx ON import_job (board_id, created_at DESC);

-- One row per data row of the file. `record_id` is set in the batch that
-- created it; `error` holds that row's problems ({column, message}[]).
CREATE TABLE import_row (
  import_id   uuid NOT NULL REFERENCES import_job(id) ON DELETE CASCADE,
  idx         integer NOT NULL CHECK (idx >= 0),
  line        integer NOT NULL CHECK (line >= 1),
  cells       jsonb NOT NULL,
  record_id   uuid,
  error       jsonb,
  PRIMARY KEY (import_id, idx),
  CONSTRAINT import_row_outcome CHECK (record_id IS NULL OR error IS NULL)
);
