-- Erasing a contact (the review's finding 16; the owner's ruling 16).
--
-- A speaker's words said before they were a contact (the studio's, `speaker_email`) go when that contact is erased, and
-- never because a contact with their address was removed otherwise: a stranger's unconfirmed sign-up with a speaker's
-- address is removed by the sign-ups' sweep, and must not take the speaker's words with it. So the trigger runs at the
-- end of the transaction and acts only when the transaction erased that very contact (its `contact.erased` entry).
DROP TRIGGER contacts_forget_speaker ON contacts;
DROP FUNCTION testimonials_forget_speaker();
CREATE FUNCTION testimonials_forget_speaker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_events WHERE action = 'contact.erased' AND target_type = 'contact' AND target_id = OLD.id) THEN
    DELETE FROM testimonials WHERE contact_id IS NULL AND lower(speaker_email) = OLD.normalized_email;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER contacts_forget_speaker AFTER DELETE ON contacts DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION testimonials_forget_speaker();

-- A testimonial that goes (erased with its contact) takes the bell's notices about it, which name the customer.
CREATE FUNCTION testimonials_forget_notices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM inbox_notices WHERE group_key = 'testimonial:' || OLD.id;
  RETURN OLD;
END
$$;
CREATE TRIGGER testimonials_forget_notices AFTER DELETE ON testimonials FOR EACH ROW EXECUTE FUNCTION testimonials_forget_notices();
