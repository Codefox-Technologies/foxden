-- Composite index for the board's "latest activity per deal" read.
--
-- latestActivityTitles runs: SELECT DISTINCT ON (deal_id) ... WHERE deal_id IN (...)
-- ORDER BY deal_id, occurred_at DESC. A (deal_id, occurred_at DESC) index lets
-- Postgres take the first (newest) row per deal straight from the index.
--
-- Its deal_id prefix also serves every deal_id-only lookup the previous
-- single-column activities_deal_idx covered, so that index is now redundant and
-- is dropped. Small table (just went live), so a plain CREATE INDEX is fast.

DROP INDEX activities_deal_idx;

CREATE INDEX activities_deal_occurred_idx ON activities (deal_id, occurred_at DESC);
