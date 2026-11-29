-- Cape Calls — 0033: Call back, and the do-not-call list's own rules (plan 03 P2).
--
--  1. `worklist_items.called_back_interaction_id`: the outbound call that returned a voicemail or missed call. Set by
--     the call-back decision (claim + dial, one `worklist.called_back` event); the item is done when that call's
--     wrap-up says so ("Mark the voicemail done"), never by the dial alone.
--  2. `suppression_entries` keeps its provenance (0029 made it undeletable): an entry's facts — the number, its
--     scope, where it came from, who added it and the call that holds the objection — never change after it is
--     written. Removal is the only change, made once: `removed_at` and `removed_by` from NULL to set, together.

ALTER TABLE worklist_items ADD COLUMN called_back_interaction_id text REFERENCES interactions(id) ON DELETE RESTRICT;
CREATE INDEX worklist_items_called_back_idx ON worklist_items (called_back_interaction_id) WHERE called_back_interaction_id IS NOT NULL;

CREATE FUNCTION suppression_entries_provenance() RETURNS trigger AS $$
BEGIN
  IF (NEW.id, NEW.version, NEW.tenant_id, NEW.scope, NEW.scope_id, NEW.e164, NEW.source, NEW.reason, NEW.added_by, NEW.interaction_id,
      NEW.effective_at, NEW.expires_at)
    IS DISTINCT FROM (OLD.id, OLD.version, OLD.tenant_id, OLD.scope, OLD.scope_id, OLD.e164, OLD.source, OLD.reason, OLD.added_by, OLD.interaction_id,
      OLD.effective_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'a suppression entry''s provenance never changes; only its removal is recorded';
  END IF;
  IF OLD.removed_at IS NOT NULL AND (NEW.removed_at, NEW.removed_by) IS DISTINCT FROM (OLD.removed_at, OLD.removed_by) THEN
    RAISE EXCEPTION 'a suppression entry is removed once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER suppression_entries_provenance_trg
  BEFORE UPDATE ON suppression_entries
  FOR EACH ROW EXECUTE FUNCTION suppression_entries_provenance();
