-- Cape Calls — 0076: each client's outbound limits, set in Admin → Calling (full review, outbound I2).
--
-- The admission's bounds were fixed numbers — 2 live outbound calls a client, 100 dials in a rolling 24 h — and the
-- ledger's client budget USD 25 a day: a three-agent power team paused at once. They are now per client
-- (`lib/outbound/limits.ts`). No row is the defaults, which are PENDING FOUNDER CONFIRMATION:
--   live_calls          NULL = as many as agents are signed in (each agent is on one call at most);
--   dials_per_day       1,000 in a rolling 24 h;
--   budget_usd_per_day  USD 50 a UTC day (the ledger's client `spend` cap; each hold brings the scope row to it).
-- The ledger's caps stay its rows (RSV-2): a save in Admin → Calling writes the client's, and a new client row starts at
-- its limits. The rows still at the old defaults are brought to the new ones here: spend USD 25 → 50, and the client's
-- legs (3) uncapped at the ledger while its live calls follow the agents signed in — the admission's rule 10 and an
-- outside transfer's bound count those against the agents signed in at the moment, and the provider profile's cap binds.

CREATE TABLE outbound_limits (
  client_id text PRIMARY KEY REFERENCES clients (id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants (id),
  live_calls integer CHECK (live_calls IS NULL OR live_calls BETWEEN 1 AND 500),
  dials_per_day integer NOT NULL DEFAULT 1000 CHECK (dials_per_day BETWEEN 1 AND 100000),
  budget_usd_per_day numeric(10, 2) NOT NULL DEFAULT 50 CHECK (budget_usd_per_day BETWEEN 1 AND 10000),
  updated_by text NOT NULL REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

UPDATE reservation_scopes SET cap = 50 WHERE class = 'spend' AND scope_key LIKE 'client:%' AND cap = 25;
UPDATE reservation_scopes SET cap = NULL WHERE class = 'leg-concurrency' AND scope_key LIKE 'client:%' AND cap = 3;
