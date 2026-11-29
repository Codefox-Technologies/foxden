-- Sales targets (brief §21-23). One table serves both grains: a NULL owner_id is
-- a team-level target, a set owner_id is that rep's target. period + period_start
-- identify the window (a month/quarter/year anchored at its first day). Money is
-- bigint cents (house rule).
CREATE TYPE target_period AS ENUM ('month', 'quarter', 'year');

CREATE TABLE sales_targets (
  id text PRIMARY KEY,
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  period target_period NOT NULL,
  period_start date NOT NULL,
  target_value_centimes bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One target per (rep-or-team, period, period_start). NULLS NOT DISTINCT (PG15+)
-- treats the NULL owner_id as a single value, so the one team target per period
-- is enforced too — and it is the conflict target for upserts.
CREATE UNIQUE INDEX sales_targets_owner_period_uq
  ON sales_targets (owner_id, period, period_start) NULLS NOT DISTINCT;
