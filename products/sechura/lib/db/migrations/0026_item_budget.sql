-- Sechura Work — 0026: per-automation item budget (founder ruling 17, PRD ruling 71). Merge-P3-4.
--
-- One signed event can carry a 500-item list, and a for_each over it fans out to a node job per
-- item and step (VOC review R-2). Each automation may go through at most ITEM_BUDGET.items event-list
-- items a minute (lib/automations/engine/run.ts); over it, the for_each fails `rate_limited` before
-- any item acts.
--
-- A counter, not a count: one row per automation holding the current minute's total, taken under
-- that row's lock in the for_each's own transaction (a rollback gives the items back). No scan of
-- run_node snapshots on the hot path.
--
-- NULL trap (spine §2): no nullable column, so no CHECK can evaluate to NULL.

CREATE TABLE automation_item_budget (
  automation_id  uuid PRIMARY KEY REFERENCES automation(id),
  window_start   timestamptz NOT NULL,          -- the minute this total belongs to (date_trunc('minute'))
  used           integer NOT NULL CHECK (used >= 0)
);
