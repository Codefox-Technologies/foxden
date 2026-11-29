-- Library, 0082: what waits for a person (H10; docs/proposals.md "Waiting for you", docs/notifications.md "The
-- summary of what waits"). Self-contained and additive: two nullable columns on each notice table and one table of
-- bookkeeping. No row is written here, so nothing an install already holds changes by upgrading.
--
-- `waiting_every`: how often a person is told what waits for them to review (suggestions, proposed pages, the
-- gardener's mark and merge suggestions), `daily`, `weekly` or `off`. On `notice_settings` it is the person's own
-- (NULL: their organisation's); on `notice_defaults` an admin's for everyone (NULL: weekly).
-- `waiting_overdue_days`: past this many days a waiting item is marked as waiting long (NULL: 7), an admin's.
--
-- Two partial indexes for the lane's look at who has something waiting, which starts from the spaces where something
-- does: open proposals (`proposals_open_idx`), and the gardener's comments (`comments_gardener_idx`, whose predicate is
-- lib/waiting/garden.ts `gardenerComment`'s first two clauses word for word, so the planner uses it).
--
-- `waiting_summaries`: one row per person, the lane's bookkeeping. `period` is the local date the last period they
-- were considered for began (a day, or a week's Monday), so a period is told at most once however many lanes run;
-- `next_at` is when to look at them again (the next period's hour), so the lane never reads everyone every five
-- minutes; `items` and `told_at` say what the last summary held, for metrics and tests.

ALTER TABLE notice_settings ADD COLUMN waiting_every text CHECK (waiting_every IN ('daily','weekly','off'));
ALTER TABLE notice_defaults
  ADD COLUMN waiting_every text CHECK (waiting_every IN ('daily','weekly','off')),
  ADD COLUMN waiting_overdue_days smallint CHECK (waiting_overdue_days BETWEEN 1 AND 365);

CREATE TABLE waiting_summaries (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  period              date,
  items               integer NOT NULL DEFAULT 0 CHECK (items >= 0),
  told_at             timestamptz,
  next_at             timestamptz NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX waiting_summaries_next_idx ON waiting_summaries (next_at);

CREATE INDEX proposals_open_idx ON proposals (page_id) WHERE status = 'open';
CREATE INDEX comments_gardener_idx ON comments (thread_id) WHERE idempotency_key LIKE 'garden:%' AND mcp_session_id LIKE 'brn\_%';
