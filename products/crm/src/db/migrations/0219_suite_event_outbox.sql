-- The suite event feed's outbox. An event ("a lead was created", "a deal
-- changed stage") is written here in the same transaction as the change, and
-- the worker flushes pending rows to Admin and stamps `posted_at`. Posted rows
-- are pruned after a day by the flush loop.
CREATE TABLE IF NOT EXISTS suite_event_outbox (
  id text PRIMARY KEY,
  event jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);

CREATE INDEX IF NOT EXISTS suite_event_outbox_pending_idx
  ON suite_event_outbox (created_at)
  WHERE posted_at IS NULL;
