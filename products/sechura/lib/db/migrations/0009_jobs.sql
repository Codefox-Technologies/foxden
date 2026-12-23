-- Sechura — 0009: the background job outbox (spine §4, §8.16, §8.20) and
-- view exports run by the worker (PRD C8, lifting Phase 1's in-request cap).
--
-- job_outbox is the shared outbox's table (@codefox/shared/jobs/outbox.ts),
-- Pampas' shape plus `queue`: 'default' for imports, exports, notification
-- delivery and housekeeping; 'compute' for computed fields, leased by its own
-- worker loop so a slow default batch never delays it. Jobs are enqueued in
-- the SAME transaction as the write that causes them; the enqueue NOTIFYs
-- channel sechura_jobs at commit, which ends the worker's idle wait.

CREATE TABLE job_outbox (
  id                text PRIMARY KEY,
  kind              text NOT NULL,
  queue             text NOT NULL DEFAULT 'default',
  payload           jsonb NOT NULL DEFAULT '{}',
  run_at            timestamptz NOT NULL DEFAULT now(),
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','running','done','failed','dead')),
  attempts          integer NOT NULL DEFAULT 0,
  max_attempts      integer NOT NULL DEFAULT 5,
  idempotency_key   text UNIQUE,
  last_error        text,
  locked_at         timestamptz,
  locked_by         text,
  lease_generation  integer NOT NULL DEFAULT 0,
  lease_expires_at  timestamptz,
  done_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_outbox_due_idx ON job_outbox (queue, run_at) WHERE status IN ('pending','failed');
CREATE INDEX job_outbox_lease_idx ON job_outbox (lease_expires_at) WHERE status = 'running';
-- The purge's scans (done by done_at, dead by run_at).
CREATE INDEX job_outbox_done_idx ON job_outbox (done_at) WHERE status = 'done';
CREATE INDEX job_outbox_dead_idx ON job_outbox (run_at) WHERE status = 'dead';

-- One row per requested view export. The request validates and enqueues; the
-- worker builds the file AS the requester, with their access at run time, and
-- stores it in the object store. The download is a short-lived signed link,
-- re-checked against the requester's current access when it is used. Files
-- (and these rows) are purged 7 days after they finish.
CREATE TABLE export_job (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  board_id        uuid NOT NULL REFERENCES board(id),
  requested_by    uuid NOT NULL REFERENCES principal(id),
  -- Who the worker acts as: the requester through the same channel/credential.
  channel         text NOT NULL,
  credential_id   uuid,
  scope           text NOT NULL CHECK (scope IN ('read','readwrite')),
  view            jsonb NOT NULL,
  format          text NOT NULL CHECK (format IN ('csv','xlsx')),
  name            text CHECK (name IS NULL OR length(name) <= 200),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  file_name       text,
  content_type    text,
  storage_key     text,
  size_bytes      bigint,
  row_count       integer,
  failure         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  expires_at      timestamptz,
  CONSTRAINT export_job_done_has_file CHECK (status <> 'done' OR (storage_key IS NOT NULL AND file_name IS NOT NULL AND expires_at IS NOT NULL)),
  CONSTRAINT export_job_failure_iff_failed CHECK ((status = 'failed') = (failure IS NOT NULL))
);
CREATE INDEX export_job_requester_idx ON export_job (requested_by, created_at DESC);
CREATE INDEX export_job_finished_idx ON export_job (finished_at) WHERE finished_at IS NOT NULL;
