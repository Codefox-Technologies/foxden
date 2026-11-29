-- The nightly forecast lock wrote one row per (day, month) with USD and AED deal
-- values added together and no currency on the row. Deals are genuinely billed in
-- both and there is no rate between them, so any month whose pipeline mixed the
-- two froze an overstated forecast into an append-only table — and the
-- forecast-error report then measured a miss that was the blend, not anyone's
-- estimating. Being a snapshot, the wrong number outlives the fix.
--
-- The forecast is now computed and locked per currency, so the row carries the
-- currency it means and the uniqueness that makes the nightly job idempotent
-- widens to include it.
ALTER TABLE forecast_snapshots ADD COLUMN currency text NOT NULL DEFAULT 'USD';

ALTER TABLE forecast_snapshots DROP CONSTRAINT forecast_snapshots_day_month_uq;
ALTER TABLE forecast_snapshots
  ADD CONSTRAINT forecast_snapshots_day_month_currency_uq
  UNIQUE (snapshot_on, forecast_month, currency);

-- Every row that already exists is a pre-fix blend. There is no rate to convert
-- it with, so it is relabelled rather than repaired: 'MIXED' is a sentinel the
-- writer never produces again, and forecastError skips it instead of reporting a
-- miss nobody made.
UPDATE forecast_snapshots SET currency = 'MIXED';
