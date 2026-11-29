-- Calling targets (Bastian's review, 12 Oct): how many net-new outbound calls
-- a day and a week, for the team (NULL owner) or one rep, the same two grains
-- sales_targets has. A standing number rather than a dated row per period:
-- nobody sets a day's target every morning. 0 retires one.
CREATE TABLE call_targets (
  id text PRIMARY KEY,
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  period text NOT NULL CHECK (period IN ('day', 'week')),
  calls integer NOT NULL CHECK (calls >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One team target per period as well: NULLS NOT DISTINCT, as on sales_targets.
CREATE UNIQUE INDEX call_targets_owner_period_uq ON call_targets (owner_id, period) NULLS NOT DISTINCT;
