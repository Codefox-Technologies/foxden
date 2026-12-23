-- Fennec, 0225: a contact's updated_at says when it last changed, every time, so "changed since" can be read.
--
-- Growth (the marketing app) mirrors Fennec's contacts a page at a time, in (updated_at, id) order, from where it
-- last read (modules/integrations/growth/service.ts). Until now only some writes set updated_at: an unsubscribe
-- (messaging/unsubscribe.ts) did not, nor did a do-not-call change made outside the edit form, so a cursor on it
-- would miss exactly the changes that matter to a mailing list. A trigger now stamps it on every insert and on every
-- update that changes the row and does not set the stamp itself, whoever writes it: an unsubscribe, an archive, a
-- do-not-call change, an import or a script.
--
-- The stamp is clock_timestamp(), the moment of the write, not now(), which is the moment the transaction began. The
-- reader holds its horizon back for transactions still open that have written something; a transaction that has not
-- written yet stamps a later time when it does. That is what lets the reader say that a contact changed while a page
-- is read is on a later page, never skipped.
--
-- What the trigger changes, and what it leaves alone:
--
-- - A stamp the writer set itself stands. An edit that sets updated_at, an import or the demo seed that writes a
--   contact's own history, a script: the trigger never overwrites it (on an update, the writer set it when it differs
--   from the row's; on an insert, when it is not the transaction's start, which is what the column's default gives).
--   The "updated" sort and the demo's history read exactly what was written. The reader (growth/service.ts) holds its
--   horizon two seconds back for an app's own "now" taken just before its statement; a stamp a writer chose further in
--   the past is outside the cursor's reach and is read by Growth's daily full read.
-- - Otherwise the stamp moves only when the row really changed, to the moment of the write. The comparison leaves out
--   three columns: updated_at itself; avatar_checked_at, the photo finder's own clock, which it writes without touching
--   updated_at when it finds nothing (contact-photos/service.ts), so a search that changed nothing is not a change; and
--   language_list, a stored generated column, which a BEFORE trigger sees as null (the planner refuses a whole-row
--   reference to NEW in a BEFORE trigger's WHEN for the same reason, so the test is in the function). A generated
--   column added later would only make a no-op update stamp the row: one row read again, never one missed.
-- - The rows are compared as text (a copy of each with those three blanked, through each column's own output
--   function), so a column of a type with no equality (json, point, xml) added later compares like any other, never
--   fails a write. A value that prints differently but compares equal (numeric 1.0 and 1.00) counts as a change: one
--   row read again.
--
-- What it costs: one row trigger per insert and update of a contact, copying the row and printing two copies of it
-- only when the writer did not set the stamp. The integration test prints the cost of an ordinary single-row update
-- and of a 20,000-row update before and after, on 200,000 contacts.
--
-- No existing row is rewritten. The index is the reader's keyset, built the way Fennec builds one on a large live
-- table (0069, 0070): a plain CREATE INDEX inside the runner's transaction, which CONCURRENTLY cannot join, under the
-- runner's own 30-second lock timeout. It is built first, under SHARE (reads go on, contact writes wait for the
-- build: well under a second on 200,000 contacts, as the integration test measures); the triggers come after it and
-- take their lock at the end, with nothing left to wait for.
--
-- To undo on a test database:
--   DROP TRIGGER contacts_stamp_updated_at_insert ON contacts; DROP TRIGGER contacts_stamp_updated_at_update ON contacts;
--   DROP FUNCTION contacts_stamp_updated_at(); DROP INDEX contacts_updated_at_id_idx;
--   DELETE FROM schema_migrations WHERE name = '0225_contacts_changed_since.sql';
CREATE INDEX contacts_updated_at_id_idx ON contacts (updated_at, id);

CREATE FUNCTION contacts_stamp_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was contacts;
  now_is contacts;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The writer set the stamp itself: it stands.
    IF NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
      RETURN NEW;
    END IF;
    was := OLD;
    now_is := NEW;
    was.updated_at := NULL; now_is.updated_at := NULL;
    was.avatar_checked_at := NULL; now_is.avatar_checked_at := NULL;
    was.language_list := NULL; now_is.language_list := NULL;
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

CREATE TRIGGER contacts_stamp_updated_at_insert
  BEFORE INSERT ON contacts
  FOR EACH ROW EXECUTE FUNCTION contacts_stamp_updated_at();

CREATE TRIGGER contacts_stamp_updated_at_update
  BEFORE UPDATE ON contacts
  FOR EACH ROW EXECUTE FUNCTION contacts_stamp_updated_at();
