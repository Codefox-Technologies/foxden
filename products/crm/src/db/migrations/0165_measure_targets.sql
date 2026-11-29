-- A target can be any number the report engine counts (configuration plan,
-- Day 3 PR 5, REP-06). Until now a target was one of two things in code: won
-- revenue a month, quarter or year (sales_targets), or outreach calls a day or
-- a week (call_targets). A target now also names its measure: a report query
-- (modules/reporting/report-query.ts) whose dateRange says which date counts,
-- with the period the target is set for as its window.
--
--   measure        the query, stored as the engine parses it, its owner left
--                  out (the target's owner is whose records count) and its
--                  dateRange preset "all_time": the period replaces it, so the
--                  same measure set per day and per week is one measure.
--   target_value   the number to reach, in the measure's own units (major
--                  units of its currency for money).
--   measure_key    which measure, for the unique key: md5 of the jsonb, which
--                  Postgres writes in one canonical form. '' for a revenue target.
--
-- A revenue target is what it was (measure NULL, target_value_centimes, a
-- dated month, quarter or year), so target_progress and every card that reads
-- it do not move. A measure target may be standing (period_start NULL: every
-- day, every week) or dated, and the period gains day and week. The enum is
-- recreated (house rule: no ALTER TYPE ADD VALUE) via rename and swap;
-- sales_targets.period is the only column of the type.
--
-- call_targets is copied into measure targets (outreach calls: outbound calls
-- on the outreach side, the "Outreach calls" report preset), per owner, a day
-- or a week as set. The table stays, and set_call_target still writes it, for
-- one release, so the image before this one reads what it read.
--
-- To undo on a test database: DELETE FROM sales_targets WHERE measure IS NOT
-- NULL, then drop the three columns and swap the enum back; production rolls
-- back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TYPE target_period RENAME TO target_period_old;
CREATE TYPE target_period AS ENUM ('day', 'week', 'month', 'quarter', 'year');
ALTER TABLE sales_targets ALTER COLUMN period TYPE target_period USING (period::text::target_period);
DROP TYPE target_period_old;

ALTER TABLE sales_targets
  ADD COLUMN measure jsonb,
  ADD COLUMN target_value numeric CHECK (target_value >= 0),
  ADD COLUMN measure_key text GENERATED ALWAYS AS (COALESCE(md5(measure::text), '')) STORED,
  ALTER COLUMN period_start DROP NOT NULL,
  ALTER COLUMN target_value_centimes DROP NOT NULL;

-- A revenue target keeps every column it had; a measure target has its value.
ALTER TABLE sales_targets ADD CONSTRAINT sales_targets_kind_check CHECK (
  CASE WHEN measure IS NULL
    THEN target_value_centimes IS NOT NULL AND period_start IS NOT NULL AND period IN ('month', 'quarter', 'year')
    ELSE target_value IS NOT NULL END
);

-- One target per owner-or-team, period, window, currency and measure.
DROP INDEX sales_targets_owner_period_currency_uq;
CREATE UNIQUE INDEX sales_targets_owner_period_measure_uq
  ON sales_targets (owner_id, period, period_start, currency, measure_key) NULLS NOT DISTINCT;

INSERT INTO sales_targets (id, owner_id, period, period_start, currency, measure, target_value, created_at, updated_at)
SELECT 'tgt_' || substr(md5('call_target:' || id), 1, 21), owner_id, period::target_period, NULL, '',
  '{"object": "call", "measure": {"fn": "count"}, "filters": [{"field": "direction", "op": "is", "value": "outbound"}, {"field": "side", "op": "is", "value": "outreach"}], "dateRange": {"field": "startedAt", "preset": "all_time"}}'::jsonb,
  calls, created_at, updated_at
FROM call_targets
WHERE calls > 0
ON CONFLICT DO NOTHING;
