-- A target is measured only against deals in its own currency, and Settings and
-- set_target both tell a rep selling in two currencies to set one in each. The
-- key did not carry currency, so the second REPLACED and re-denominated the first.
-- Same NULLS NOT DISTINCT: still one team target per period and currency.
--
-- The new key is a superset of the old one, so every existing row is already
-- unique under it: the CREATE cannot fail on existing data, and no row is
-- read or rewritten.
--
-- Rolling the image back below this needs the reverse, because the old code's
-- ON CONFLICT names the 3-column key. If a scope and period has gained a
-- second currency since, delete the extra rows first, or the CREATE fails.
-- The DELETE matters as much as the indexes: with this file still recorded, a
-- later roll forward skips it and every target save fails with 42P10.
--   CREATE UNIQUE INDEX sales_targets_owner_period_uq
--     ON sales_targets (owner_id, period, period_start) NULLS NOT DISTINCT;
--   DROP INDEX sales_targets_owner_period_currency_uq;
--   DELETE FROM schema_migrations WHERE name = '0089_sales_targets_currency_key.sql';
CREATE UNIQUE INDEX sales_targets_owner_period_currency_uq
  ON sales_targets (owner_id, period, period_start, currency) NULLS NOT DISTINCT;
DROP INDEX sales_targets_owner_period_uq;
