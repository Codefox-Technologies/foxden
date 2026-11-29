-- 0044_mcp_call_events_started: the index the console's Assistants activity page reads.
--
-- The page lists every app's calls newest first, a page at a time (`pageActivity`, `src/lib/keyset.ts`), and counts
-- the last day's calls by tool. The table's other indexes all lead with `app`, so with no app chosen both reads
-- scanned the whole table: about 670,000 rows and a fifth of a second on the production server (12 Nov 2026), on
-- every load of the page. (started_at, id) is the page's own order, so a page is an index range of twenty rows.
--
-- Additive only: one index. Never edit an applied migration; add a new file instead.

CREATE INDEX IF NOT EXISTS mcp_call_events_started_idx ON mcp_call_events (started_at, id);
