-- 0037_suite_events: the router half of the suite event feed (docs/agents/events.md).
--
-- Products (Fennec, Arctic, Corsac) write an event to their own outbox and push batches to
-- POST /api/events, the same rail and the same per-app feed secret as the MCP audit rail
-- (0011). Admin keeps each event briefly, fans it out to the subscriptions an operator
-- configured, and delivers it signed. Admin is never on a product's request path: a product
-- whose push fails keeps its outbox and retries.
--
-- NO CONTENT, by contract: an event holds ids and a few enum-like facts (the schema is
-- strict in packages/shared/src/contracts/suite-events.ts), so a table of them is not a
-- second copy of a CRM. `event` is the envelope as received.
--
-- Idempotency is (product, event_id), the producer's own id, so a retried batch lands on
-- the same rows. Events are purged after seven days (src/modules/suite-events/service.ts
-- `purgeSuiteEvents`); this is a router's queue, not an archive.
--
-- A subscription's secret is AES-256-GCM under the `event_subscription` purpose
-- (src/common/crypto.ts), as llm_provider_keys stores a vendor key: Admin must sign with
-- it, so it cannot be a hash, and nothing reads it back to a page or a tool.
--
-- event_deliveries is both the work queue and the delivery log: one row per
-- (event, subscription), `attempts` counting tries, `next_attempt_at` set when the row is
-- claimed (FOR UPDATE SKIP LOCKED), so two Admin processes never send one twice.
--
-- Additive only: three new tables. Never edit an applied migration.

CREATE TABLE IF NOT EXISTS suite_events (
  id          text PRIMARY KEY,
  product     text NOT NULL,
  event_id    text NOT NULL,
  type        text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  event       jsonb NOT NULL,
  CONSTRAINT suite_events_product_event_uq UNIQUE (product, event_id)
);
CREATE INDEX IF NOT EXISTS suite_events_received_idx ON suite_events (received_at);

CREATE TABLE IF NOT EXISTS event_subscriptions (
  id               text PRIMARY KEY,
  name             text NOT NULL,
  url              text NOT NULL,
  secret_encrypted text NOT NULL,
  secret_version   integer NOT NULL,
  -- Empty means every type.
  types            text[] NOT NULL DEFAULT '{}',
  enabled          boolean NOT NULL DEFAULT true,
  created_by       text REFERENCES identities(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS event_deliveries (
  id              text PRIMARY KEY,
  subscription_id text NOT NULL REFERENCES event_subscriptions(id) ON DELETE CASCADE,
  suite_event_id  text NOT NULL REFERENCES suite_events(id) ON DELETE CASCADE,
  -- pending (due at next_attempt_at), delivered, dead (attempts spent or refused for good).
  status          text NOT NULL DEFAULT 'pending',
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status     integer,
  -- A short reason, never a response body.
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_deliveries_status_chk CHECK (status IN ('pending', 'delivered', 'dead')),
  CONSTRAINT event_deliveries_pair_uq UNIQUE (subscription_id, suite_event_id)
);
CREATE INDEX IF NOT EXISTS event_deliveries_due_idx ON event_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS event_deliveries_sub_idx ON event_deliveries (subscription_id, created_at DESC);
