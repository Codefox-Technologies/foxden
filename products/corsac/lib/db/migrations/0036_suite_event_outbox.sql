-- 0036_suite_event_outbox: Corsac's outbox for the suite event feed.
--
-- A product writes an event here in the same transaction as the thing that
-- happened (today: a document completing); the worker pushes unposted rows to
-- Codefox Admin (`POST /api/events`, signed under this app's feed secret) and
-- stamps posted_at. Admin is never on a request path. Rows are only written
-- while Admin is connected, and posted rows are pruned after a day.
--
-- The row shape is dictated by @codefox/shared/contracts/suite-events-client.ts
-- (`SuiteEventOutboxStore`). This migration only adds the table.

create table if not exists suite_event_outbox (
  id          text primary key,
  event       jsonb not null,
  created_at  timestamptz not null default now(),
  posted_at   timestamptz,
  attempts    integer not null default 0,
  last_error  text
);

-- The producer's only hot query: FIFO over unposted rows.
create index if not exists suite_event_outbox_pending_idx
  on suite_event_outbox (created_at)
  where posted_at is null;
