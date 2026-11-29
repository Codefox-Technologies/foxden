-- Cape Calls — 0069: every copy of a wrap-up note follows the note's retention (full review: database I3).
--
-- 0067 moved the note out of the log so retention could clear it, but three copies stayed for good: the worklist item a
-- wrap-up closes (`worklist_items.done_note`), the callback booked on the call (`callbacks.note`), and the
-- `call.completed` body Cape keeps of what it sent Fennec (`note`, and the caller's number as `externalNumber`). Fennec's
-- body was cleared only when retention deleted a recording, so an unrecorded call kept both. `sweepNoteRetention` now
-- clears each on the note's clock (the call's start plus its tenant's retention days; a legal hold keeps them), and
-- finds its candidates through these indexes, as 0068's note index does.
--
-- A closed callback is history (0038), so its trigger refused the change. It now allows exactly one: the note going.
-- An open callback keeps its note; it is work an agent has still to do.

CREATE INDEX worklist_items_kept_note_idx ON worklist_items (created_at, id) WHERE done_note IS NOT NULL;
CREATE INDEX callbacks_kept_note_idx ON callbacks (created_at, id) WHERE note IS NOT NULL AND state = 'closed';
CREATE INDEX fennec_deliveries_kept_note_idx ON fennec_deliveries (created_at, id)
  WHERE event_type = 'call.completed' AND (body->>'note' IS NOT NULL OR body->>'externalNumber' IS NOT NULL);

CREATE OR REPLACE FUNCTION callbacks_provenance() RETURNS trigger AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.client_id, NEW.interaction_id, NEW.e164, NEW.purpose, NEW.created_by, NEW.created_at)
    IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.client_id, OLD.interaction_id, OLD.e164, OLD.purpose, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a callback''s provenance never changes';
  END IF;
  IF OLD.state = 'closed' THEN
    -- Retention (0069): the note may go, and nothing else may change.
    IF OLD.note IS NOT NULL AND NEW.note IS NULL AND (to_jsonb(NEW) - 'note') = (to_jsonb(OLD) - 'note') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a closed callback is history';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
