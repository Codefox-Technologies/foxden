-- Fennec, 0227: a lead moving stage stamps its contact, so Growth reads the person's new lead stage.
--
-- Growth (the marketing app) mirrors Fennec's contacts a page at a time by updated_at (0225), and each contact now
-- carries the stage of their newest lead (contactsForGrowth in modules/integrations/growth/service.ts), which Growth's
-- segments and journeys read ("Lead stage is Discovery"). A lead is its own row, so its status changing left the
-- contact's stamp where it was, and the next page never carried the new stage. A trigger now stamps the contact when
-- one of their leads is made, deleted, moves stage, or moves to another contact (both contacts then), with
-- clock_timestamp() for 0225's reason: a contact changed while a page is read is on a later page, never skipped. The
-- contact's own trigger takes the stamp as a writer's and lets it stand.
--
-- An update that changes neither status nor contact_id (most of a lead's writes: its owner, notes, last touch) stamps
-- nothing: the WHEN clause leaves the trigger function out of them. No existing row is rewritten.
--
-- What it costs: on a lead's insert, delete, or status or contact change, one update of one contact row (two when it
-- moves between contacts). leads is a moderately busy table; its other writes pay only the WHEN test.
--
-- To undo on a test database:
--   DROP TRIGGER leads_stamp_contact_insert ON leads; DROP TRIGGER leads_stamp_contact_update ON leads;
--   DROP TRIGGER leads_stamp_contact_delete ON leads; DROP FUNCTION leads_stamp_contact();
--   DELETE FROM schema_migrations WHERE name = '0227_lead_stage_stamps_contact.sql';
CREATE FUNCTION leads_stamp_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.contact_id IS NOT NULL THEN
    UPDATE contacts SET updated_at = clock_timestamp() WHERE id = OLD.contact_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.contact_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id) THEN
    UPDATE contacts SET updated_at = clock_timestamp() WHERE id = NEW.contact_id;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER leads_stamp_contact_insert
  AFTER INSERT ON leads
  FOR EACH ROW EXECUTE FUNCTION leads_stamp_contact();

CREATE TRIGGER leads_stamp_contact_update
  AFTER UPDATE OF status, contact_id ON leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.contact_id IS DISTINCT FROM NEW.contact_id)
  EXECUTE FUNCTION leads_stamp_contact();

CREATE TRIGGER leads_stamp_contact_delete
  AFTER DELETE ON leads
  FOR EACH ROW EXECUTE FUNCTION leads_stamp_contact();
