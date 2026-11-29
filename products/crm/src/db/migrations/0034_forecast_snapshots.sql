-- Locked monthly forecast snapshots (brief §18). A nightly job freezes the
-- current forecast for each near-future month; the forecast-error report then
-- compares the forecast locked entering a month against that month's actual
-- closed-won. One row per (snapshot day, forecast month) — the unique index
-- makes the nightly job idempotent.
CREATE TABLE forecast_snapshots (
  id text PRIMARY KEY,
  snapshot_on date NOT NULL,
  forecast_month text NOT NULL,          -- YYYY-MM
  open_centimes bigint NOT NULL DEFAULT 0,
  standard_centimes bigint NOT NULL DEFAULT 0,
  claude_centimes bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT forecast_snapshots_day_month_uq UNIQUE (snapshot_on, forecast_month)
);
