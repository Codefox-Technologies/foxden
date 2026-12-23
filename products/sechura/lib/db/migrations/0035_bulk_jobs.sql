-- Lane TP (gaps 1, 2, 5): a batch action too big to run in one request.
--
-- A batch over more than BULK_LIMITS.inline records (lib/core/records/bulk.ts)
-- runs on the job worker, as the person who asked, batch by batch: each batch
-- is one command transaction that writes its records through the record
-- commands and advances `next_idx` with them, so a retry resumes where the
-- last committed batch ended and never writes a record twice. Progress is
-- `next_idx` of `array_length(record_ids)`.
--
-- `undo_entry_id` is the requester's undo entry for the whole batch: each
-- batch folds its own entry into it, so the batch undoes as ONE step.
-- `skipped` keeps the refusals (first 500), by record id, for the person who
-- asked: ids they selected, never names. `created_count` is how many records a
-- duplicate batch has made so far, sub-items included: the cap counts records
-- written, not records selected (TP review TP-3).
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

CREATE TABLE bulk_job (
  id             uuid PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  board_id       uuid NOT NULL REFERENCES board(id),
  requested_by   uuid NOT NULL REFERENCES principal(id),
  op             jsonb NOT NULL CHECK (jsonb_typeof(op) = 'object'),
  label          text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  record_ids     uuid[] NOT NULL CHECK (cardinality(record_ids) BETWEEN 1 AND 1000),
  next_idx       integer NOT NULL DEFAULT 0 CHECK (next_idx >= 0),
  changed_count  integer NOT NULL DEFAULT 0 CHECK (changed_count >= 0),
  skipped        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(skipped) = 'array'),
  skipped_count  integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  created_count  integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  status         text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  failure        text,
  undo_entry_id  bigint REFERENCES undo_entry(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX bulk_job_requester_idx ON bulk_job (requested_by, created_at DESC);
