-- Record each archive part before its write. A crashed upload has no import row.
-- Export deletion records the same durable work in the statement retiring the job.
CREATE TABLE object_cleanup (
  storage_key text PRIMARY KEY,
  upload_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX object_cleanup_upload ON object_cleanup (upload_id);
