-- Fennec, 0226: a deal's updated_at says when it last changed, every time, so "changed since" can be read.
--
-- Growth (the marketing app) reads Fennec's deals a page at a time, in (updated_at, id) order, from where it last
-- read (dealsForGrowth in modules/integrations/growth/service.ts), to credit each won deal to the touches of its
-- people. It is 0225's technique for contacts, applied to deals. Most of Fennec's own deal writes set updated_at (a
-- stage move, an edit, an activity on the deal), but not every one: a delivery result, a partner conflict flagged at
-- conversion, a company merge moving deals to the company kept, a deleted company's SET NULL. A trigger now stamps
-- it on every insert and on every update that changes the row and does not set the stamp itself, whoever writes it.
-- And a deal's people are rows of deal_contacts: attaching or detaching one (or deleting the contact) stamps the deal,
-- since its people are part of what Growth reads.
--
-- The stamp is clock_timestamp(), the moment of the write, not now(), the moment the transaction began, for the
-- reason 0225 gives: the reader holds its horizon back for transactions still open that have written something, and
-- a transaction that has not written yet stamps a later time when it does, so a deal changed while a page is read is
-- on a later page, never skipped.
--
-- What the trigger changes, and what it leaves alone:
--
-- - A stamp the writer set itself stands, as in 0225 (on an update, when it differs from the row's; on an insert,
--   when it is not the transaction's start, which the column's default gives). An import's history, the demo seed
--   and an edit's own new Date() are kept as written.
-- - Otherwise the stamp moves only when the row really changed, to the moment of the write. The comparison leaves
--   out five columns: updated_at itself; last_activity_at, idle_days and warmth_score, which the nightly deal health
--   job (modules/deals/health.ts) writes on its own for every open deal, so a night's scoring is not a change (the
--   job stops setting updated_at in the same change, or its own stamp would stand and every open deal would change
--   every night); and is_test, which modules/test-records/service.ts sets without touching updated_at on purpose:
--   the board keeps a closed deal on screen for its window after updated_at, and flagging an old lost deal must not
--   bring it back. Growth reads a flag change in its daily full read, as it reads a company's flag, which no deal row
--   records. deals has no generated column; one added later would only make a no-op update stamp the row: one row
--   read again, never one missed.
-- - The rows are compared as text (a copy of each with those five blanked, through each column's own output
--   function), so a column of a type with no equality added later compares like any other, never fails a write.
-- - A row this stamps that nobody stamped before (a merged company's deals) moves on the "updated" sort, and a closed
--   one is back on the board for its window: the deal did change.
--
-- What it costs: one row trigger per insert and update of a deal, copying the row and printing two copies of it only
-- when the writer did not set the stamp; and on deal_contacts, one update of the deal per row attached or detached.
-- The integration test prints the cost of an ordinary single-row update and of a 5,000-row update before and after,
-- on 50,000 deals.
--
-- No existing row is rewritten. The index is the reader's keyset, built as 0225 builds contacts': a plain CREATE
-- INDEX inside the runner's transaction, under its 30-second lock timeout, first (under SHARE: reads go on, deal
-- writes wait for the build), and the triggers after it.
--
-- To undo on a test database:
--   DROP TRIGGER deal_contacts_stamp_deal_insert ON deal_contacts; DROP TRIGGER deal_contacts_stamp_deal_delete ON deal_contacts;
--   DROP FUNCTION deal_contacts_stamp_deal();
--   DROP TRIGGER deals_stamp_updated_at_insert ON deals; DROP TRIGGER deals_stamp_updated_at_update ON deals;
--   DROP FUNCTION deals_stamp_updated_at(); DROP INDEX deals_updated_at_id_idx;
--   DELETE FROM schema_migrations WHERE name = '0226_deals_changed_since.sql';
CREATE INDEX deals_updated_at_id_idx ON deals (updated_at, id);

CREATE FUNCTION deals_stamp_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was deals;
  now_is deals;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The writer set the stamp itself: it stands.
    IF NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
      RETURN NEW;
    END IF;
    was := OLD;
    now_is := NEW;
    was.updated_at := NULL; now_is.updated_at := NULL;
    was.last_activity_at := NULL; now_is.last_activity_at := NULL;
    was.idle_days := NULL; now_is.idle_days := NULL;
    was.warmth_score := NULL; now_is.warmth_score := NULL;
    was.is_test := NULL; now_is.is_test := NULL;
    -- Nothing changed: the stamp stays.
    IF was::text IS NOT DISTINCT FROM now_is::text THEN
      RETURN NEW;
    END IF;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;
  -- An insert: the column's default (the transaction's start) becomes the moment of the write; a stamp the writer gave
  -- stands.
  IF NEW.updated_at = now() THEN
    NEW.updated_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER deals_stamp_updated_at_insert
  BEFORE INSERT ON deals
  FOR EACH ROW EXECUTE FUNCTION deals_stamp_updated_at();

CREATE TRIGGER deals_stamp_updated_at_update
  BEFORE UPDATE ON deals
  FOR EACH ROW EXECUTE FUNCTION deals_stamp_updated_at();

-- A person attached to a deal or detached from it: the deal changed. The deal's own trigger takes this as a writer's
-- stamp. When the deal itself is being deleted (the rows go by its cascade), there is no row left to stamp.
CREATE FUNCTION deal_contacts_stamp_deal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE deals SET updated_at = clock_timestamp() WHERE id = OLD.deal_id;
  ELSE
    UPDATE deals SET updated_at = clock_timestamp() WHERE id = NEW.deal_id;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER deal_contacts_stamp_deal_insert
  AFTER INSERT ON deal_contacts
  FOR EACH ROW EXECUTE FUNCTION deal_contacts_stamp_deal();

CREATE TRIGGER deal_contacts_stamp_deal_delete
  AFTER DELETE ON deal_contacts
  FOR EACH ROW EXECUTE FUNCTION deal_contacts_stamp_deal();
