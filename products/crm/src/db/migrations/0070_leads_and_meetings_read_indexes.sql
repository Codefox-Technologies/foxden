-- Two list reads that each scan a fast-growing table. One file because the
-- bundle owns one migration number; the two tables are unrelated.

-- 1. Composite index for the leads list's "last contacted" read.
--
-- lastContactedAtExpr (modules/leads/repository.ts) runs, per lead:
--   SELECT max(a.occurred_at) FROM activities a
--   WHERE a.contact_id = $1 AND a.occurred_at <= now() AND (a.kind IN (...) OR ...)
-- On activities_contact_idx (contact_id alone) that walks the contact's entire
-- activity history and heap-checks every row. With occurred_at in the index
-- Postgres takes the min/max path — a descending scan that stops at the first
-- row passing the kind filter — and `occurred_at <= now()` becomes a range
-- start. It is evaluated once per displayed row on every list render, and once
-- per lead in the whole filtered bucket when the Last Contacted header sorts.
--
-- Its contact_id prefix serves the contact_id-only lookups and the contacts
-- ON DELETE CASCADE that the single-column index covered, so that one is
-- dropped — the same swap 0011 made for deal_id.
--
-- Plain CREATE INDEX, not CONCURRENTLY: db-migrate.mjs runs each file inside a
-- transaction, which CONCURRENTLY cannot join. Unlike 0011, activities is no
-- longer small, so this holds a lock for the length of the build.
--
-- CREATE before DROP, and the order is load-bearing. Every lock a transaction
-- takes is held until it commits, so dropping first would take ACCESS EXCLUSIVE
-- on `activities` — which blocks READS as well as writes — and hold it for the
-- whole build. Creating first means the build runs under SHARE (writes wait,
-- reads do not), and the ACCESS EXCLUSIVE from the drop is taken at the end,
-- when there is nothing left to wait for.

CREATE INDEX activities_contact_occurred_idx ON activities (contact_id, occurred_at DESC);

DROP INDEX activities_contact_idx;

-- 2. Index the meetings report's window.
--
-- reporting/service.ts recentMeetings scans webhook_deliveries with
--   source = 'recall' AND received_at >= $1 AND received_at < $2
--   ORDER BY received_at DESC LIMIT 500
-- and the table had only (source, idempotency_key) and (status) — so every
-- Meetings tab render, every page of its own pager and every MCP list_meetings
-- sequentially scanned the shared webhook inbox and sorted it. That inbox also
-- takes every CloudTalk call event, so the scan grows with calls, not meetings.
--
-- (source, received_at): equality prefix + range, which also serves the ORDER BY
-- (the planner scans it backward for DESC) so the LIMIT can stop early. The
-- payload ILIKE search stays a filter on the rows the index already narrowed —
-- that one is not indexable and does not need to be.

CREATE INDEX IF NOT EXISTS webhook_deliveries_source_received_idx
  ON webhook_deliveries (source, received_at);
